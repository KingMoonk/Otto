import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('../electron/envProbe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../electron/envProbe')>();
  return {
    ...actual,
    probeEnv: async () => ({ platform: process.platform, shell: 'test', otherPythons: [] }),
  };
});

import { AppStore } from '../electron/store';
import { SafetyEngine } from '../electron/safety';
import { ToolEngine } from '../electron/toolEngine';
import { DiagnosticsEngine } from '../electron/diagnosticsEngine';
import { CodebaseIndexEngine } from '../electron/codebaseIndex';
import { HierarchicalMemoryEngine } from '../electron/memoryEngine';
import { GraphifyEngine } from '../electron/graphify';
import { ProjectRunner } from '../electron/projectRunner';
import { AgentRunner, estimateMessagesTokens } from '../electron/agentRunner';
import { compressToolOutput, spillToolOutputToFile } from '../electron/toolOutputCompressor';
import { compactTurnMessagesIfNeeded } from '../electron/horizonLedger';
import { preExecuteParallelReadBatch } from '../electron/agentToolBatch';
import { createFinishGateCounters, evaluateFinishGate } from '../electron/agentFinishGate';
import { mimeTypeFor, startScopedStaticServer, summarizeRuntimeCheck } from '../electron/webRuntimeCheck';
import type { OllamaChatMessage } from '../electron/ollama';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-eval-'));
afterAll(() => {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Windows Defender or child process may briefly hold a handle during teardown
  }
});

describe('KV-cache–friendly chunked context compaction', () => {
  it('leaves messages untouched (append-only) below high-water mark, then compacts in one pass above it', () => {
    const msgs: OllamaChatMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'task' },
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'a.ts' } } }] },
      { role: 'tool', tool_name: 'read_file', content: 'x'.repeat(2000) },
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'b.ts' } } }] },
      { role: 'tool', tool_name: 'read_file', content: 'y'.repeat(2000) },
      { role: 'assistant', content: 'thinking' },
    ];

    // With generous numCtx (8192), prefix is NOT mutated at all -> Ollama reuses KV cache.
    const untouched = compactTurnMessagesIfNeeded(msgs, {
      numCtx: 8192,
      estimateTokensFn: estimateMessagesTokens,
    });
    expect(untouched.compacted).toBe(false);
    expect(untouched.messages).toBe(msgs);

    // With tight numCtx (1200), triggers one chunky compaction pass and folds the old read output.
    const compacted = compactTurnMessagesIfNeeded(msgs, {
      numCtx: 1200,
      estimateTokensFn: estimateMessagesTokens,
    });
    expect(compacted.compacted).toBe(true);
    expect(compacted.foldedCount).toBeGreaterThan(0);
    expect(compacted.messages[3].content).toContain('[Aged read_file output');
  });
});

describe('parallel read-only tool batching', () => {
  it('runs pure read batches concurrently and skips mutating or strict-mode batches', async () => {
    const store = new AppStore(path.join(tmpRoot, 'batch-store'));
    const cfg = store.getConfig();
    const map = new Map(store.getAllTools().map((t) => [t.name, t]));
    const started: string[] = [];
    let active = 0;
    let maxConcurrent = 0;

    const batch = preExecuteParallelReadBatch({
      calls: [
        { name: 'read_file', arguments: { path: 'a.ts' } },
        { name: 'read_file', arguments: { path: 'b.ts' } },
        { name: 'search_files', arguments: { query: 'foo' } },
      ],
      hooksOn: false,
      config: cfg,
      fullToolMap: map,
      mutationEpoch: 0,
      seenToolSignatures: new Map(),
      stableStringify: (v) => JSON.stringify(v),
      execute: async (def, args) => {
        started.push(`${def.name}:${String(args.path || args.query)}`);
        active += 1;
        maxConcurrent = Math.max(maxConcurrent, active);
        await new Promise((r) => setTimeout(r, 25));
        active -= 1;
        return { status: 'completed', result: 'ok', durationMs: 25 };
      },
    });
    expect(batch.size).toBe(3);
    await Promise.all(batch.values());
    expect(maxConcurrent).toBe(3);

    // Mixed read + write must NOT pre-execute in parallel
    const mixed = preExecuteParallelReadBatch({
      calls: [
        { name: 'read_file', arguments: { path: 'a.ts' } },
        { name: 'write_file', arguments: { path: 'b.ts', content: 'hi' } },
      ],
      hooksOn: false,
      config: cfg,
      fullToolMap: map,
      mutationEpoch: 0,
      seenToolSignatures: new Map(),
      stableStringify: (v) => JSON.stringify(v),
      execute: async () => ({ status: 'completed', result: 'ok', durationMs: 1 }),
    });
    expect(mixed.size).toBe(0);
  });
});

describe('webRuntimeCheck helpers', () => {
  it('serves workspace files, blocks traversal, tracks 404s, and formats runtime observations', async () => {
    const dir = path.join(tmpRoot, 'web-srv');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), '<h1>Hi</h1>');
    expect(mimeTypeFor('app.mjs')).toContain('javascript');

    const srv = await startScopedStaticServer(dir);
    try {
      const ok = await fetch(`http://127.0.0.1:${srv.port}/index.html`);
      expect(ok.status).toBe(200);
      expect(await ok.text()).toBe('<h1>Hi</h1>');

      const miss = await fetch(`http://127.0.0.1:${srv.port}/nope.js`);
      expect(miss.status).toBe(404);
      expect(srv.missingAssets.has('nope.js')).toBe(true);

      const escape = await fetch(`http://127.0.0.1:${srv.port}/..%2f..%2fetc%2fpasswd`);
      expect(escape.status).toBe(403);
    } finally {
      await srv.close();
    }

    expect(
      summarizeRuntimeCheck({
        page: 'index.html',
        consoleErrors: ['Uncaught TypeError: Cannot read properties of null'],
        uncaughtErrors: [],
        missingAssets: ['app.js'],
        hasVisibleContent: false,
      }).join('\n')
    ).toMatch(/Uncaught TypeError.*app\.js/s);

    expect(
      summarizeRuntimeCheck({
        page: 'blank.html',
        consoleErrors: [],
        uncaughtErrors: [],
        missingAssets: [],
        hasVisibleContent: false,
      })[0]
    ).toMatch(/rendered completely blank/);
  });
});

describe('AgentRunner deterministic multi-step turn evals', () => {
  type Reply = { content: string; thinking?: string; toolCalls?: { name: string; arguments: Record<string, unknown> }[] };
  type Live = { onToken?: (t: string) => void; onThinking?: (t: string) => void };

  function makeHarness(
    sub: string,
    script: (step: number, messages: OllamaChatMessage[], live: Live) => Reply | Promise<Reply>
  ) {
    const ws = path.join(tmpRoot, `ws-${sub}`);
    fs.mkdirSync(ws, { recursive: true });
    const store = new AppStore(path.join(tmpRoot, `store-${sub}`));
    const cfg = {
      ...store.getConfig(),
      workspacePath: ws,
      activeModel: 'test-model:8b',
      numCtx: 8192,
      strideMode: 'sprint' as const,
      enableThinking: false,
      intelligence: {
        ...store.getConfig().intelligence,
        graphRagEnabled: false,
        reflexionEnabled: false,
        rsiSelfTuningEnabled: false,
      },
      safety: {
        ...store.getConfig().safety,
        preset: 'autonomous' as const,
        maxToolStepsPerTurn: 10,
      },
    };
    const safety = new SafetyEngine(store);
    const checkpoints = { captureBeforeEdit: () => {} } as never;
    const diagnostics = new DiagnosticsEngine();
    const graphify = new GraphifyEngine(store);
    const codeIndex = new CodebaseIndexEngine();
    const projectRunner = new ProjectRunner(store.dataDir);
    let stepNum = 0;
    const recordedPrompts: OllamaChatMessage[][] = [];
    const recordedToolNames: string[][] = [];
    const ollama = {
      getStatus: async () => ({ online: true, installedModels: [{ name: 'test-model:8b', size: 4_000_000_000 }] }),
      ensureVramHeadroomFor: async () => ({ unloaded: [] }),
      unloadModel: async () => ({ ok: true }),
      modelSupportsVision: async () => false,
      listEmbeddingModels: async () => [],
      streamChat: async (req: Live & { messages: OllamaChatMessage[]; tools?: { function: { name: string } }[] }) => {
        recordedPrompts.push(req.messages.map((m) => ({ ...m })));
        recordedToolNames.push((req.tools || []).map((t) => t.function.name));
        const out = await script(stepNum++, req.messages, req);
        return { content: out.content, thinking: out.thinking || '', toolCalls: out.toolCalls || [] };
      },
    } as never;
    const memory = new HierarchicalMemoryEngine(store.dataDir, ollama);
    const stub = {} as never;
    const te = new ToolEngine(
      store,
      safety,
      graphify,
      stub,
      ollama,
      stub,
      codeIndex,
      memory,
      projectRunner,
      checkpoints,
      () => {},
      () => {},
      () => {}
    );
    te.setDiagnosticsEngine(diagnostics);
    const runner = new AgentRunner(ollama, graphify, te, codeIndex, memory, projectRunner, diagnostics);
    return { ws, cfg, runner, recordedPrompts, recordedToolNames };
  }

  it('catches a JS syntax error after write_file via post-edit diagnostics and lets the model self-heal', async () => {
    const { ws, cfg, runner, recordedPrompts } = makeHarness('diag-heal', (step, msgs) => {
      if (step === 0) {
        return {
          content: '',
          toolCalls: [{ name: 'write_file', arguments: { path: 'calc.js', content: 'function add(a, b) { return a + ; }\n' } }],
        };
      }
      if (step === 1) {
        // Verify AUTO-DIAGNOSTICS error was injected into the tool result
        expect(msgs.some((m) => m.role === 'tool' && m.content.includes('[AUTO-DIAGNOSTICS'))).toBe(true);
        return {
          content: '',
          toolCalls: [{ name: 'write_file', arguments: { path: 'calc.js', content: 'function add(a, b) { return a + b; }\n' } }],
        };
      }
      return { content: 'Fixed calc.js and verified syntax is clean.' };
    });

    const result = await runner.runTurn({
      config: cfg,
      history: [],
      userPrompt: 'Create calc.js with an add function',
      copilotMode: 'agent',
      callbacks: {
        onToken: () => {},
        onThinking: () => {},
        onToolUpdate: () => {},
        onGraphContext: () => {},
        onStatus: () => {},
      },
    });

    expect(result.content).toContain('Fixed calc.js');
    expect(fs.readFileSync(path.join(ws, 'calc.js'), 'utf8')).toContain('return a + b');
    // KV-cache stability check: step 1 and step 2 share the exact same prefix messages 0..3
    expect(recordedPrompts.length).toBe(3);
    expect(recordedPrompts[2][0].content).toBe(recordedPrompts[1][0].content);
    expect(recordedPrompts[2][1].content).toBe(recordedPrompts[1][1].content);
  }, 20_000);

  it('counts only the thinking as thinking, and says when the answer is being written', async () => {
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const { cfg, runner } = makeHarness('thinking-ends', async (_step, _msgs, live) => {
      live.onThinking?.('What is asked? ');
      live.onThinking?.('A greeting.');
      live.onToken?.('\n');
      live.onToken?.('Hello');
      await pause(400);
      live.onToken?.(' there.');
      return { content: 'Hello there.', thinking: 'What is asked? A greeting.' };
    });
    const said: string[] = [];
    const result = await runner.runTurn({
      config: cfg,
      history: [],
      userPrompt: 'Say hello',
      copilotMode: 'agent',
      callbacks: {
        onToken: (t) => said.push(t),
        onThinking: () => {},
        onToolUpdate: () => {},
        onGraphContext: () => {},
        onStatus: (s) => said.push(`[${s}]`),
      },
    });

    const step = result.chain?.[0];
    expect(step).toMatchObject({ kind: 'thinking', text: 'What is asked? A greeting.' });
    if (step?.kind !== 'thinking') return;
    expect(step.endedAt! - step.startedAt!).toBeLessThan(300);
    expect(said.filter((s) => s === '[Writing...]')).toHaveLength(1);
    expect(said.indexOf('[Writing...]')).toBe(said.indexOf('Hello') - 1);
  }, 20_000);

  it('catches a broken web page (export in plain <script>) in the finish gate and nudges a fix', async () => {
    const { ws, cfg, runner } = makeHarness('web-gate', (step, msgs) => {
      if (step === 0) {
        return {
          content: '',
          toolCalls: [
            { name: 'write_file', arguments: { path: 'tip.js', content: 'export function splitTip(t) { return t; }\n' } },
            { name: 'write_file', arguments: { path: 'index.html', content: '<html><body><script src="tip.js"></script></body></html>' } },
          ],
        };
      }
      if (step === 1) {
        // Model tries to finish prematurely with broken plain <script>
        return { content: 'All done! Open index.html.' };
      }
      if (step === 2) {
        // Finish gate should have nudged with the exact module error
        expect(msgs.some((m) => m.role === 'user' && m.content.includes('plain <script>'))).toBe(true);
        return {
          content: '',
          toolCalls: [
            { name: 'write_file', arguments: { path: 'index.html', content: '<html><body><script type="module" src="tip.js"></script></body></html>' } },
          ],
        };
      }
      return { content: 'Fixed index.html to load tip.js as a module.' };
    });

    const result = await runner.runTurn({
      config: cfg,
      history: [],
      userPrompt: 'Build a tiny tip splitter web page with index.html and tip.js',
      copilotMode: 'agent',
      callbacks: {
        onToken: () => {},
        onThinking: () => {},
        onToolUpdate: () => {},
        onGraphContext: () => {},
        onStatus: () => {},
      },
    });

    expect(result.content).toContain('module');
    expect(fs.readFileSync(path.join(ws, 'index.html'), 'utf8')).toContain('type="module"');
  }, 20_000);

  it('evaluates finish-gate priorities cleanly in isolation (crashed, unanswered Ottobot, open process)', async () => {
    const base = {
      counters: createFinishGateCounters(),
      step: 1,
      maxSteps: 10,
      budgetCap: 20,
      stepModel: 'test:8b',
      userPrompt: 'build and close the app when done',
      replyContent: 'Done!',
      hasTools: true,
      workspacePath: '',
      turnStartedAt: Date.now(),
      lastTestRunAt: 0,
      launchState: 'none' as const,
      sawProgram: false,
      lookedAtProgram: false,
      openBotQuestion: '',
      failureSeen: '',
      failureEpoch: -1,
      codeEpoch: 0,
      epochAtLaunch: -1,
      featureChecks: [],
      sentKinds: {},
      openProcessIds: [] as string[],
      hadUnresolvedDiagError: false,
      editedAnyFile: false,
    };

    const crashed = await evaluateFinishGate({ ...base, launchState: 'crashed' });
    expect(crashed.action).toBe('nudge');
    if (crashed.action === 'nudge') expect(crashed.reason).toBe('crashed_relaunch');

    const botQ = await evaluateFinishGate({ ...base, counters: createFinishGateCounters(), openBotQuestion: 'Clover' });
    expect(botQ.action).toBe('nudge');
    if (botQ.action === 'nudge') expect(botQ.reason).toBe('unanswered_ottobot_question');

    const stillOpen = await evaluateFinishGate({ ...base, counters: createFinishGateCounters(), openProcessIds: ['p1'] });
    expect(stillOpen.action).toBe('nudge');
    if (stillOpen.action === 'nudge') expect(stillOpen.reason).toBe('program_still_open');

    const ok = await evaluateFinishGate({ ...base, counters: createFinishGateCounters() });
    expect(ok.action).toBe('allow');
  });

  it('finishes a simple memory save cleanly without Horizon Ledger noise or false promise nudges', async () => {
    const { cfg, runner, recordedPrompts } = makeHarness('memory-save', (step) => {
      if (step === 0) {
        return {
          content: '',
          toolCalls: [
            {
              name: 'memory_update_core',
              arguments: { block: 'user_preferences', content: 'When asked to open YouTube, go to the homepage.' },
            },
          ],
        };
      }
      return {
        thinking: 'The memory is saved. I do not need memory_recall or note_search.',
        content:
          "Got it — I've saved your preference using memory_update_core. From now on, I'll remember to open the YouTube home page whenever you ask.",
      };
    });

    const result = await runner.runTurn({
      config: cfg,
      history: [],
      userPrompt: 'Save that as a memory',
      copilotMode: 'agent',
      callbacks: {
        onToken: () => {},
        onThinking: () => {},
        onToolUpdate: () => {},
        onGraphContext: () => {},
        onStatus: () => {},
      },
    });

    // Must complete in exactly 2 model calls (tool call + confirmation) with ZERO false nudges
    expect(recordedPrompts.length).toBe(2);
    // Must NOT inject confusing [HORIZON LEDGER — Step 2/10] on a simple 1-step memory request
    expect(recordedPrompts[1].some((m) => m.content.includes('HORIZON LEDGER'))).toBe(false);
    expect(result.content).toContain('YouTube home page');
  }, 20_000);

  it('keeps system prefix byte-identical across Stride mode shifts and strips denied tools from schemas', async () => {
    const { cfg, runner, recordedPrompts, recordedToolNames } = makeHarness('kv-prefix-deny', () => ({
      content: 'Done inspecting.',
    }));
    const denyCfg = {
      ...cfg,
      safety: {
        ...cfg.safety,
        toolPolicies: {
          ...cfg.safety.toolPolicies,
          run_shell: 'deny' as const,
        },
      },
    };
    const budgets: unknown[] = [];
    const cbs = {
      onToken: () => {},
      onThinking: () => {},
      onToolUpdate: () => {},
      onGraphContext: () => {},
      onStatus: () => {},
      onBudget: (b: unknown) => budgets.push(b),
    };

    await runner.runTurn({ config: denyCfg, history: [], userPrompt: 'Explain how this works', strideMode: 'ask', callbacks: cbs });
    await runner.runTurn({ config: denyCfg, history: [], userPrompt: 'Build a hello script', strideMode: 'sprint', callbacks: cbs });

    // System prompt (messages[0]) must stay byte-identical across Ask -> Sprint mode shifts for KV cache reuse
    expect(recordedPrompts[0][0].role).toBe('system');
    expect(recordedPrompts[1][0].role).toBe('system');
    expect(recordedPrompts[0][0].content).toBe(recordedPrompts[1][0].content);
    // Stride guidance must be appended into the volatile user turn instead
    expect(recordedPrompts[0][1].content).toContain('[STRIDE MODE: ASK');
    expect(recordedPrompts[1][1].content).toContain('[STRIDE MODE: SPRINT');
    // Explicitly denied tool must NOT be sent in tool schemas
    expect(recordedToolNames[1]).not.toContain('run_shell');
    expect((budgets[1] as { deniedToolCount?: number; kvCacheStablePrefix?: boolean }).deniedToolCount).toBeGreaterThanOrEqual(1);
    expect((budgets[1] as { kvCacheStablePrefix?: boolean }).kvCacheStablePrefix).toBe(true);
  }, 20_000);

  it('spills oversized non-file outputs to disk and advertises the spill path in compressed output', () => {
    const dir = path.join(tmpRoot, 'spill-test');
    const raw = Array.from({ length: 200 }, (_, i) => `line ${i}: verbose test runner output`).join('\n');
    expect(spillToolOutputToFile(dir, 'read_file', raw)).toBeNull();
    const spillPath = spillToolOutputToFile(dir, 'run_tests', raw);
    expect(spillPath).toBeTruthy();
    expect(fs.readFileSync(spillPath!, 'utf8')).toBe(raw);
    const out = compressToolOutput('run_tests', raw, 500, undefined, spillPath);
    expect(out).toContain(spillPath!);
    expect(out).toContain('read_file with startLine/endLine');
  });
});
