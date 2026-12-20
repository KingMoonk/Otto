import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  clipboard: { readText: () => '', writeText: () => {} },
}));

import { repairToolCallArguments, tryParseLenientJson, extractFallbackToolCallsRobust } from '../electron/toolCallRepair';
import { compressToolOutput } from '../electron/toolOutputCompressor';
import { detectStreamingCodeDump } from '../electron/codeDumpGuard';
import { OllamaClient, ThinkTagSplitter, linkAbortWithTimeout } from '../electron/ollama';
import {
  applyExtendedSandboxPolicy,
  clampLineRange,
  compileMathExpression,
  isPathInsideRoots,
  runRegexWithTimeout,
} from '../electron/toolEngine';
import { estimateMessagesTokens, stableStringify, stripToolCallMarkup } from '../electron/agentRunner';
import { buildAstPrefetchBlock, parseTsAstSummary } from '../electron/astPrefetch';
import type { AgentConfig, AgentToolDef } from '../shared/types';
import vm from 'node:vm';

const def = (props: AgentToolDef['parameters']['properties'], required: string[] = []): AgentToolDef => ({
  id: 't',
  name: 't',
  description: 'test tool',
  category: 'custom',
  builtin: true,
  enabled: true,
  defaultPolicy: 'allow',
  parameters: { type: 'object', properties: props, required },
});

describe('toolCallRepair', () => {
  it('parses JSON with literal newlines inside string values (multi-line write_file content)', () => {
    const raw = '{"name":"write_file","arguments":{"path":"a.js","content":"line1\n\tline2\n"}}';
    const parsed = tryParseLenientJson(raw) as { arguments: { content: string } };
    expect(parsed.arguments.content).toBe('line1\n\tline2\n');
    const calls = extractFallbackToolCallsRobust(`<tool_call>${raw}</tool_call>`, new Set(['write_file']));
    expect(calls).toHaveLength(1);
    expect(calls[0].arguments.path).toBe('a.js');
  });

  it('does not steal a value that belongs to another declared parameter', () => {
    const d = def({
      query: { type: 'string', description: '' },
      pattern: { type: 'string', description: '' },
    });
    const res = repairToolCallArguments(d, { pattern: '*.ts' });
    expect(res.args.pattern).toBe('*.ts');
    expect(res.args.query).toBeUndefined();
  });

  it('never coerces an empty string into the number 0', () => {
    const d = def({ startLine: { type: 'number', description: '' } });
    expect(repairToolCallArguments(d, { startLine: '' }).args.startLine).toBe('');
    expect(repairToolCallArguments(d, { startLine: ' 12 ' }).args.startLine).toBe(12);
  });
});

describe('compressToolOutput', () => {
  it('keeps the final summary tail and symbol markers within budget', () => {
    const noise = Array.from({ length: 4000 }, (_, i) => `noise line ${i} error in module ${i}`).join('\n');
    const log = `${noise}\n ✓ suite A\nTests: 3 failed, 10 passed\nDONE-MARKER`;
    const t0 = Date.now();
    const out = compressToolOutput('run_tests', log, 900);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(out.length).toBeLessThanOrEqual(900);
    expect(out).toContain('DONE-MARKER');
    expect(out).toContain('Tests: 3 failed');
  });

  it('matches symbol-only signal lines like ✗ that \\b used to miss', () => {
    const log = `${'ok\n'.repeat(200)}  ✗ renders header\n${'ok\n'.repeat(200)}end`;
    expect(compressToolOutput('run_shell', log, 400)).toContain('✗ renders header');
  });
});

describe('codeDumpGuard', () => {
  it('does not treat a closing fence as a new language-less code block', () => {
    const prose = Array.from({ length: 10 }, (_, i) => `Step ${i}: the function foo(bar) handles case ${i}.`).join('\n');
    const text = `Run this first:\n\`\`\`bash\nnpm install\n\`\`\`\n${prose}`;
    expect(detectStreamingCodeDump(text).shouldIntercept).toBe(false);
  });
});

describe('ollama', () => {
  it('splits <think> tags across chunk boundaries and keeps text around them', () => {
    const sp = new ThinkTagSplitter();
    const pieces = ['Hi <thi', 'nk>secret plan</th', 'ink> answer'];
    let content = '';
    let thinking = '';
    for (const p of pieces) {
      const o = sp.push(p);
      content += o.content;
      thinking += o.thinking;
    }
    const f = sp.flush();
    content += f.content;
    thinking += f.thinking;
    expect(content).toBe('Hi  answer');
    expect(thinking).toBe('secret plan');
  });

  it('rejects (instead of crashing) when the signal is already aborted', async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(
      new OllamaClient().streamChat({
        baseUrl: 'http://127.0.0.1:9',
        model: 'x',
        messages: [],
        signal: ctrl.signal,
      })
    ).rejects.toThrow(/cancelled/i);
  });

  it('linkAbortWithTimeout aborts on timeout and on parent abort', async () => {
    const t = linkAbortWithTimeout(undefined, 10);
    await new Promise<void>((resolve) => {
      if (t.signal.aborted) return resolve();
      const safety = setTimeout(resolve, 1000);
      t.signal.addEventListener(
        'abort',
        () => {
          clearTimeout(safety);
          resolve();
        },
        { once: true }
      );
    });
    expect(t.signal.aborted).toBe(true);
    t.dispose();
    const parent = new AbortController();
    const l = linkAbortWithTimeout(parent.signal, 10_000);
    parent.abort();
    expect(l.signal.aborted).toBe(true);
    l.dispose();
  });
});

describe('toolEngine security helpers', () => {
  it('calculate rejects vm sandbox escapes but evaluates normal math', () => {
    expect(compileMathExpression('this.constructor.constructor(1)()').ok).toBe(false);
    expect(compileMathExpression('constructor').ok).toBe(false);
    expect(compileMathExpression('1..toString(36)').ok).toBe(false);
    expect(compileMathExpression('Math.PI.constructor').ok).toBe(false);
    const ok = compileMathExpression('sqrt(16) + 2^3 + 1e2 + Math.PI*0');
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(vm.runInNewContext(ok.code, Object.create(null))).toBe(112);
  });

  it('regex_test times out on catastrophic backtracking instead of freezing', () => {
    expect(runRegexWithTimeout('a(b)', 'g', 'ab ab', 30, 500)).toHaveLength(2);
    expect(() => runRegexWithTimeout('(a+)+$', '', `${'a'.repeat(40)}!`, 30, 150)).toThrow(/exceeded/);
  });

  it('clampLineRange tolerates NaN / reversed / string bounds', () => {
    expect(clampLineRange('abc', undefined, 100, 50)).toEqual({ start: 1, end: 50 });
    expect(clampLineRange('10', '5', 100, 20)).toEqual({ start: 10, end: 29 });
    expect(clampLineRange(0, 1000, 30, 20)).toEqual({ start: 1, end: 30 });
  });

  it('extends the workspace sandbox to delete_file / create_directory', () => {
    const ws = path.join(os.tmpdir(), 'otto-ws');
    const cfg = {
      workspacePath: ws,
      safety: { sandboxToWorkspace: true, allowedPaths: [], preset: 'balanced' },
    } as unknown as AgentConfig;
    const allow = { decision: 'allow' as const, riskLevel: 'low' as const, reason: 'ok' };
    expect(applyExtendedSandboxPolicy(cfg, 'delete_file', { path: 'src/a.ts' }, allow).decision).toBe('allow');
    const escaped = applyExtendedSandboxPolicy(cfg, 'delete_file', { path: '../../etc/passwd' }, allow);
    expect(escaped.decision).toBe('ask');
    expect(escaped.forceAsk).toBe(true);
    const strict = { ...cfg, safety: { ...cfg.safety, preset: 'strict' } } as unknown as AgentConfig;
    expect(applyExtendedSandboxPolicy(strict, 'create_directory', { path: '/tmp/x' }, allow).decision).toBe('deny');
    // Sibling dir sharing a name prefix is still outside
    expect(isPathInsideRoots(`${ws}-evil/x`, [ws])).toBe(false);
  });
});

describe('agentRunner helpers', () => {
  it('stableStringify is key-order independent', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe(stableStringify({ a: { c: 3, d: 2 }, b: 1 }));
  });

  it('strips executed tool-call markup from reply text', () => {
    expect(stripToolCallMarkup('Doing it.\n<tool_call>{"name":"x"}</tool_call>\nDone')).toBe('Doing it.\n\nDone');
  });

  it('estimates message tokens including tool-call payloads', () => {
    const n = estimateMessagesTokens([
      { role: 'user', content: 'hello world' },
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'a' } } }] },
    ]);
    expect(n).toBeGreaterThan(8);
  });
});

describe('astPrefetch', () => {
  it('resolves ESM ".js" specifiers to .ts files and captures exported arrow consts only at top level', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-ast-'));
    fs.writeFileSync(
      path.join(dir, 'util.ts'),
      'export const addAll = (xs: number[]): number => { function inner() {} return 0; };\nexport interface Opts { a: number }\n'
    );
    const appPath = path.join(dir, 'app.ts');
    const appSrc = "import { addAll, type Opts } from './util.js';\nexport function run(o: Opts) { return addAll([o.a]); }\n";
    fs.writeFileSync(appPath, appSrc);
    const summary = parseTsAstSummary(path.join(dir, 'util.ts'), fs.readFileSync(path.join(dir, 'util.ts'), 'utf8'));
    expect(summary.exports.map((e) => e.name)).toEqual(['addAll', 'Opts']);
    const block = buildAstPrefetchBlock({
      workspacePath: dir,
      activeFile: { path: appPath, relativePath: 'app.ts', language: 'typescript', content: appSrc },
      userPrompt: 'fix addAll',
    });
    expect(block.text).toContain('addAll');
    expect(block.prefetchedFiles).toContain('util.ts');
  });
});

describe('ThinkTagSplitter with a lone closing tag', () => {
  it('moves text streamed before a lone </think> into thinking', () => {
    const sp = new ThinkTagSplitter();
    const a = sp.push('Let me plan this. ');
    expect(a.content).toBe('Let me plan this. ');
    const b = sp.push('Step one.</thi');
    const c = sp.push('nk>\n\nHere is the answer.');
    const all = [b, c];
    // Everything already sent as answer text is handed back as thinking.
    expect(all.find((x) => x.retracted !== undefined)?.retracted).toBe('Let me plan this. Step one.');
    expect(c.content + sp.flush().content).toBe('Here is the answer.');
  });

  it('leaves normal <think>...</think> streams alone', () => {
    const sp = new ThinkTagSplitter();
    const out = sp.push('<think>hmm</think>Answer');
    expect(out).toEqual({ content: 'Answer', thinking: 'hmm' });
    expect(sp.push(' more </think> text').retracted).toBeUndefined();
  });
});

describe('estimateMessagesTokens with screenshots', () => {
  it('counts attached images', () => {
    const plain = estimateMessagesTokens([{ role: 'user', content: 'look' }]);
    const withShot = estimateMessagesTokens([{ role: 'user', content: 'look', images: ['AAAA'] }]);
    expect(withShot - plain).toBe(1200);
  });
});

describe('ThinkTagSplitter stray closing tags', () => {
  it('drops a second </think> the model never opened', async () => {
    const { ThinkTagSplitter } = await import('../electron/ollama');
    const sp = new ThinkTagSplitter();
    let content = '';
    for (const piece of ['plan</think>\n\nAnswer one. ', 'more thought </thi', 'nk>\n\nI see the issue.']) content += sp.push(piece).content;
    content += sp.flush().content;
    expect(content).not.toContain('</think>');
    expect(content).toContain('Answer one.');
    expect(content).toContain('I see the issue.');
  });
});
