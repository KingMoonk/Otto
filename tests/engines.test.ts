import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CodebaseIndexEngine } from '../electron/codebaseIndex';
import { GraphifyEngine } from '../electron/graphify';
import { HarnessRsiEngine } from '../electron/harnessRsi';
import { HierarchicalMemoryEngine } from '../electron/memoryEngine';
import { OllamaClient } from '../electron/ollama';
import { ReflexionEngine } from '../electron/reflexionEngine';
import { RsiJournal } from '../electron/rsiJournal';
import { AppStore } from '../electron/store';
import { scrubSecretsForTraining, TraceRecorder } from '../electron/traceRecorder';

let tmpDir = '';

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-engines-'));
});

afterAll(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

function makeWorkspace(name: string, files: Record<string, string>): string {
  const ws = path.join(tmpDir, name);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(ws, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return ws;
}

function testConfig(store: AppStore, workspacePath: string) {
  const base = store.getConfig();
  return { ...base, workspacePath, intelligence: { ...base.intelligence, embedModel: '' } };
}

describe('scrubSecretsForTraining', () => {
  it('redacts JSON-quoted keys, URL credentials, JWTs and bearer tokens', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const out = scrubSecretsForTraining(
      `{"apiKey": "abcd1234efgh", "client_secret": "zzzzyyyyxxxx"} ` +
        `postgres://admin:hunter2pass@db.local:5432/app ` +
        `auth ${jwt} Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345`
    );
    expect(out).not.toContain('abcd1234efgh');
    expect(out).not.toContain('zzzzyyyyxxxx');
    expect(out).not.toContain('hunter2pass');
    expect(out).toContain('postgres://admin:[REDACTED_SECRET]@db.local');
    expect(out).not.toContain(jwt);
    expect(out).not.toContain('abcdefghijklmnopqrstuvwxyz012345');
  });

  it('leaves ordinary code untouched', () => {
    const code = 'const maxTokens = 4096; function tokenize(text: string) { return text; }';
    expect(scrubSecretsForTraining(code)).toBe(code);
  });
});

describe('TraceRecorder', () => {
  it('keeps cached/incremental stats identical to a fresh full parse', () => {
    const dir = path.join(tmpDir, 'traces');
    const tr = new TraceRecorder(dir);
    const sources = ['compile_clean', 'failed_turn', 'user_thumbs_up', 'accepted_diff', 'compile_clean'] as const;
    let last = tr.getStats();
    for (const source of sources) {
      last = tr.recordTrace({
        source,
        model: 'm',
        systemPrompt: 'sys',
        userPrompt: 'please fix the build',
        assistantReply: 'Fixed the build by updating imports.',
      });
    }
    const fresh = new TraceRecorder(dir).getStats();
    expect(last).toEqual(fresh);
    expect(fresh.totalTraces).toBe(5);
    expect(fresh.compileCleanTurns).toBe(2);
    expect(fresh.failedTurns).toBe(1);
    expect(fresh.userAcceptedTurns).toBe(2);
    expect(tr.clear().totalTraces).toBe(0);
  });
});

describe('CodebaseIndexEngine', () => {
  it('ignores watcher events for ignored dirs, minified bundles and binaries', () => {
    const ws = makeWorkspace('idx-ignore', {
      'src/a.ts': 'export function alpha() { return 1; }\n',
    });
    const idx = new CodebaseIndexEngine();
    expect(idx.indexWorkspace(ws).totalFiles).toBe(1);

    const nm = path.join(ws, 'node_modules', 'pkg', 'index.js');
    const cov = path.join(ws, 'coverage', 'lcov.js');
    const hidden = path.join(ws, '.cache', 'x.ts');
    for (const f of [nm, cov, hidden]) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, 'export const x = 1;\n', 'utf8');
      expect(idx.updateSingleFile(f)).toBeNull();
    }

    const minified = path.join(ws, 'src', 'bundle.js');
    fs.writeFileSync(minified, `var a=1;${'x=a+1;'.repeat(6000)}`, 'utf8');
    expect(idx.updateSingleFile(minified)).toBeNull();

    const binary = path.join(ws, 'src', 'blob.json');
    fs.writeFileSync(binary, `{"a":1}\u0000\u0000`, 'utf8');
    expect(idx.updateSingleFile(binary)).toBeNull();

    expect(idx.getStats().totalFiles).toBe(1);
  }, 15_000);

  it('keeps BM25 df consistent and PageRank normalized across incremental remove', () => {
    const ws = makeWorkspace('idx-remove', {
      'src/a.ts': "import { beta } from './b';\nexport function alpha() { return beta(); }\n",
      'src/b.ts': 'export function beta() { return uniquezebraterm; }\n',
      'src/c.ts': 'export function gamma() { return 3; }\n',
      'README.md': '# Readme\nSome docs\n',
    });
    const idx = new CodebaseIndexEngine();
    idx.indexWorkspace(ws);
    expect(idx.searchSymbolsAndCode('uniquezebraterm').chunks.length).toBe(1);

    const bPath = path.join(ws, 'src', 'b.ts');
    fs.rmSync(bPath);
    const stats = idx.removeSingleFile(bPath);
    expect(stats?.totalFiles).toBe(3);
    expect(idx.searchSymbolsAndCode('uniquezebraterm').chunks.length).toBe(0);

    // Reindexing from scratch must give the same ranking as the incremental path
    const fresh = new CodebaseIndexEngine();
    fresh.indexWorkspace(ws);
    const incremental = idx.searchSymbolsAndCode('alpha beta').chunks;
    const full = fresh.searchSymbolsAndCode('alpha beta').chunks;
    expect(incremental.map((c) => [c.file, c.score])).toEqual(full.map((c) => [c.file, c.score]));

    // PageRank scores (x100 in stats) sum to ~100 with no mass leaked to the deleted file
    const total = idx.getStats().topRankedFiles.reduce((s, f) => s + f.score, 0);
    expect(total).toBeGreaterThan(99);
    expect(total).toBeLessThan(101);
  }, 15_000);

  it('returns no hits for an empty query and still finds acronym-split identifiers', () => {
    const ws = makeWorkspace('idx-query', {
      'src/server.ts': 'export class HTTPServer {\n  listen() {}\n}\n',
    });
    const idx = new CodebaseIndexEngine();
    idx.indexWorkspace(ws);
    expect(idx.searchSymbolsAndCode('   ')).toEqual({ symbols: [], chunks: [] });
    expect(idx.searchSymbolsAndCode('server').chunks.length).toBeGreaterThan(0);
  }, 15_000);
});

describe('HierarchicalMemoryEngine', () => {
  it('redacts secrets in episodes and preserves a corrupt memory file instead of overwriting it', async () => {
    const store = new AppStore(path.join(tmpDir, 'mem-store'));
    const memDir = path.join(tmpDir, 'mem-db');
    const mem = new HierarchicalMemoryEngine(memDir, new OllamaClient());
    const ws = makeWorkspace('mem-ws', { 'a.ts': 'export const a = 1;\n' });
    const cfg = testConfig(store, ws);

    const { episode } = await mem.addEpisode(cfg, {
      title: 'Remember deploy key',
      summary: 'The key is sk-abcdefghijklmnopqrstuvwx for prod',
      importance: Number.NaN,
    });
    expect(episode.summary).not.toContain('sk-abcdefghijklmnop');
    expect(episode.importance).toBe(6);

    const recall = await mem.recallEpisodes(cfg, 'deploy key', 3);
    expect(recall.episodes[0]?.id).toBe(episode.id);

    const files = fs.readdirSync(path.join(memDir, 'memory')).filter((f) => f.endsWith('.json'));
    expect(files.length).toBe(1);
    const memFile = path.join(memDir, 'memory', files[0]);
    fs.writeFileSync(memFile, '{"workspacePath": "trunc', 'utf8');
    const reset = mem.getState(ws);
    expect(reset.episodes.length).toBe(0);
    const backups = fs.readdirSync(path.join(memDir, 'memory')).filter((f) => f.includes('.corrupt-'));
    expect(backups.length).toBe(1);
  });
});

describe('ReflexionEngine', () => {
  it('returns the matching rule on re-capture and never lets a preference promote a quarantined lesson', () => {
    const ws = makeWorkspace('rx-ws', { 'a.ts': 'export const a = 1;\n' });
    const rx = new ReflexionEngine(path.join(tmpDir, 'rx'));
    rx.addRule(ws, 'Always use pnpm instead of npm for every install', 'reflexion', 6, { status: 'quarantine' });
    rx.addRule(ws, 'Manual rule that sorts first in the list', 'manual', 9);

    const pref = rx.extractUserRuleIfAny(ws, 'Always use pnpm instead of npm for every install in this repo');
    expect(pref?.source).toBe('user_preference');
    const lesson = rx.getRules(ws).find((r) => r.source === 'reflexion');
    expect(lesson?.status).toBe('quarantine');

    const again = rx.extractUserRuleIfAny(ws, 'Always use pnpm instead of npm for every install in this repo');
    expect(again?.id).toBe(pref?.id);
  });
});

describe('HarnessRsiEngine', () => {
  it('persists new model entries after the model matrix is full', () => {
    const ws = makeWorkspace('hrsi-ws', { 'a.ts': 'export const a = 1;\n' });
    const hrsi = new HarnessRsiEngine(path.join(tmpDir, 'hrsi'));
    const outcome = (model: string, score = 0.8) =>
      hrsi.recordModelTurnOutcome(ws, {
        model,
        taskClass: 'general',
        score,
        toolSteps: 2,
        compileClean: true,
        failedTurn: false,
        codeDumpRejections: 0,
        editFailures: 0,
        toolRepairs: 0,
      });
    for (let i = 0; i < 82; i++) outcome(`old-model-${i}`);
    outcome('brand-new:7b', 0.9);
    outcome('brand-new:7b', Number.NaN);
    const entry = hrsi.loadState(ws).modelMatrix.find((m) => m.model === 'brand-new:7b');
    expect(entry?.turns).toBe(2);
    expect(Number.isFinite(entry?.avgScore)).toBe(true);
  });
});

describe('RsiJournal', () => {
  it('rotates the append-only events log instead of growing forever', () => {
    const dir = path.join(tmpDir, 'journal-rot');
    const journal = new RsiJournal(dir);
    const ws = 'C:/fake/ws';
    const eventsPath = journal.getEventsPath(ws);
    fs.writeFileSync(eventsPath, 'x'.repeat(8 * 1024 * 1024), 'utf8');
    journal.appendEvent(ws, { turnId: 't1', kind: 'tool_call', toolName: 'read_file' } as never);
    expect(fs.existsSync(eventsPath.replace(/\.jsonl$/, '.1.jsonl'))).toBe(true);
    expect(fs.statSync(eventsPath).size).toBeLessThan(4096);
  });
});

describe('GraphifyEngine', () => {
  it('skips comment "headings" in non-markdown files and drops dangling edges on reindex', () => {
    const ws = makeWorkspace('graph-ws', {
      'tool.py': '# Utility helpers for things\ndef run_task():\n    pass\n',
      'notes.md': '# Project Notes\nbody\n',
    });
    const store = new AppStore(path.join(tmpDir, 'graph-store'));
    const g = new GraphifyEngine(store);
    let graph = g.indexWorkspace(ws);
    const pySyms = graph.nodes.filter((n) => n.type === 'symbol' && n.path === 'tool.py').map((n) => n.label);
    expect(pySyms).toEqual(['run_task']);
    expect(graph.nodes.some((n) => n.type === 'symbol' && n.label === 'Project Notes')).toBe(true);

    const { node } = g.addMemoryNode({ label: 'py tool note', summary: 'token="supersecretvalue"', relatedTo: 'tool.py' });
    expect(node.summary).not.toContain('supersecretvalue');
    fs.rmSync(path.join(ws, 'tool.py'));
    graph = g.indexWorkspace(ws);
    const ids = new Set(graph.nodes.map((n) => n.id));
    expect(graph.edges.every((e) => ids.has(e.source) && ids.has(e.target))).toBe(true);
  });

  it('never leaks unrelated files or another workspace graph into a fresh task prompt', () => {
    const gameWs = makeWorkspace('graph-game-ws', {
      'ea-store-page-draft.md': '# Early Access store page and roadmap: draft\n## Store page text\nGame blurb.\n',
      'nvidia-dlss-release-checklist.md': '# NVIDIA DLSS Release Checklist\n## Open the Host / Join menu\nVerify frames.\n',
      'README.md': '# Game Project\nLine 10 grade notes.\n',
    });
    const todoWs = makeWorkspace('graph-todo-ws', {});
    const store = new AppStore(path.join(tmpDir, 'graph-scope-store'));
    const g = new GraphifyEngine(store);
    g.indexWorkspace(gameWs);

    const todoPrompt =
      'Make a small to-do list web page in this folder: index.html, style.css and app.js. Tasks can be added, ticked off and deleted, and they are saved in localStorage. Open it in the browser when it works.';

    // Different workspace must receive zero file/symbol nodes from gameWs
    expect(g.retrieveContext(todoPrompt, 6, todoWs).nodes).toEqual([]);
    // Even inside the same workspace, generic words ("page", "list", "open") must not match store-page / checklist
    expect(g.retrieveContext(todoPrompt, 6, gameWs).nodes).toEqual([]);
    // A genuinely relevant query in gameWs still finds the right file
    const relevant = g.retrieveContext('update nvidia dlss release checklist', 6, gameWs);
    expect(relevant.nodes.some((n) => n.label === 'nvidia-dlss-release-checklist.md')).toBe(true);
  });
});
