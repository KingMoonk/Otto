import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { CheckpointEngine } from '../electron/checkpointEngine';
import { DiagnosticsEngine } from '../electron/diagnosticsEngine';
import { RabbitManager } from '../electron/rabbitManager';
import { VoiceEngine } from '../electron/voiceEngine';
import { AppStore } from '../electron/store';
import { summarizeTurnChanges } from '../shared/turnChanges';
import type { CodeDiagnostic } from '../shared/types';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-wave4-'));
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

describe('Wave 4: CheckpointEngine external blobs, renderer stripping, and workspace-scoped restoreSince', () => {
  it('stores snapshot blobs outside checkpoints.json, strips heavy blobs for renderer, and restores cleanly across reloads', () => {
    const dataDir = path.join(tmpRoot, 'ckpt-data');
    const wsA = path.join(tmpRoot, 'ws-a');
    const wsB = path.join(tmpRoot, 'ws-b');
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });

    const smallFile = path.join(wsA, 'small.txt');
    const largeFile = path.join(wsA, 'large.txt');
    const otherWsFile = path.join(wsB, 'keep.txt');
    fs.writeFileSync(smallFile, 'v0-small', 'utf8');
    const largeV0 = 'L'.repeat(140_000);
    fs.writeFileSync(largeFile, largeV0, 'utf8');
    fs.writeFileSync(otherWsFile, 'wsB-original', 'utf8');

    const eng = new CheckpointEngine(dataDir);
    const t0 = Date.now() - 1000;
    const c1 = eng.captureBeforeEdit(wsA, [smallFile, largeFile], 'first edit', 'edit_file', 'turn-1');
    fs.writeFileSync(smallFile, 'v1-small', 'utf8');
    fs.writeFileSync(largeFile, 'v1-large', 'utf8');

    eng.captureBeforeEdit(wsA, [smallFile], 'second edit', 'edit_file', 'turn-2');
    fs.writeFileSync(smallFile, 'v2-small', 'utf8');

    eng.captureBeforeEdit(wsB, [otherWsFile], 'other ws edit', 'edit_file', 'turn-b');
    fs.writeFileSync(otherWsFile, 'wsB-edited', 'utf8');

    // Index file checkpoints.json must stay tiny (no 140 KB blob inlined)
    const indexRaw = fs.readFileSync(path.join(dataDir, 'checkpoints.json'), 'utf8');
    expect(indexRaw.length).toBeLessThan(4000);
    expect(fs.existsSync(path.join(dataDir, 'checkpoints', `${c1.id}.json`))).toBe(true);

    // Renderer copy strips >120 KB beforeContent and marks previewOmitted, while keeping <=120 KB UTF-8 previews
    const forRenderer = eng.listForRenderer();
    const r1 = forRenderer.find((r) => r.id === c1.id)!;
    const rSmall = r1.files.find((f) => f.relativePath === 'small.txt')!;
    const rLarge = r1.files.find((f) => f.relativePath === 'large.txt')!;
    expect(rSmall.beforeContent).toBe('v0-small');
    expect(rSmall.previewOmitted).toBeUndefined();
    expect(rLarge.beforeContent).toBe('');
    expect(rLarge.previewOmitted).toBe(true);

    // summarizeTurnChanges recognizes previewOmitted as non-previewable
    const summary = summarizeTurnChanges(forRenderer, t0);
    expect(summary?.files.find((f) => f.path === 'small.txt')?.beforeContent).toBe('v0-small');
    expect(summary?.files.find((f) => f.path === 'large.txt')?.beforeContent).toBeUndefined();

    // Reloading from disk hydrates full blobs and workspace-scoped restoreSince leaves wsB untouched
    const reloaded = new CheckpointEngine(dataDir);
    const res = reloaded.restoreSince(t0, wsA);
    expect(res.ok).toBe(true);
    expect(res.count).toBe(2);
    expect(fs.readFileSync(smallFile, 'utf8')).toBe('v0-small');
    expect(fs.readFileSync(largeFile, 'utf8')).toBe(largeV0);
    expect(fs.readFileSync(otherWsFile, 'utf8')).toBe('wsB-edited');

    // Clear wipes both index and external blob directory
    reloaded.clear();
    expect(reloaded.list()).toEqual([]);
    expect(fs.readdirSync(path.join(dataDir, 'checkpoints'))).toEqual([]);
  });

  it('loads legacy inline checkpoints.json without external blob files seamlessly', () => {
    const dataDir = path.join(tmpRoot, 'ckpt-legacy');
    const ws = path.join(tmpRoot, 'ws-legacy');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(ws, { recursive: true });
    const f = path.join(ws, 'old.txt');
    fs.writeFileSync(f, 'after', 'utf8');
    fs.writeFileSync(
      path.join(dataDir, 'checkpoints.json'),
      JSON.stringify([
        {
          id: 'ckpt-legacy-1',
          label: 'legacy',
          source: 'edit_file',
          timestamp: Date.now(),
          files: [{ filePath: f, relativePath: 'old.txt', existed: true, beforeContent: 'before' }],
        },
      ]),
      'utf8'
    );
    const eng = new CheckpointEngine(dataDir);
    expect(eng.restore('ckpt-legacy-1').ok).toBe(true);
    expect(fs.readFileSync(f, 'utf8')).toBe('before');
  });
});

describe('Wave 4: DiagnosticsEngine per-workspace cache, non-TS preservation, and strict serialization', () => {
  it('preserves tsc diagnostics across unrelated file edits and isolates other workspaces', async () => {
    const wsA = path.join(tmpRoot, 'diag-a');
    const wsB = path.join(tmpRoot, 'diag-b');
    fs.mkdirSync(wsA, { recursive: true });
    fs.mkdirSync(wsB, { recursive: true });
    fs.writeFileSync(path.join(wsA, 'tsconfig.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(wsA, 'app.ts'), 'const x: number = "oops";\n', 'utf8');
    fs.writeFileSync(path.join(wsA, 'README.md'), '# hello\n', 'utf8');
    fs.writeFileSync(path.join(wsA, 'bad.json'), '{bad', 'utf8');
    fs.writeFileSync(path.join(wsB, 'other.json'), '{"ok":true}', 'utf8');

    const eng = new DiagnosticsEngine();
    vi.spyOn(eng as unknown as { execQuiet: () => Promise<string> }, 'execQuiet').mockResolvedValue(
      `app.ts(1,7): error TS2322: Type 'string' is not assignable to type 'number'.\n`
    );

    const tsDiags = await eng.runWorkspaceCheck(wsA, path.join(wsA, 'app.ts'));
    expect(tsDiags.some((d) => d.source === 'tsc' && d.code === 'TS2322')).toBe(true);

    // Checking a JSON file adds its JSON diagnostic WITHOUT wiping the live TS error
    const afterBadJson = await eng.runWorkspaceCheck(wsA, path.join(wsA, 'bad.json'));
    expect(afterBadJson.some((d) => d.source === 'tsc' && d.code === 'TS2322')).toBe(true);
    expect(afterBadJson.some((d) => d.source === 'json')).toBe(true);

    // Fixing bad.json clears the JSON error while keeping the live TS error
    fs.writeFileSync(path.join(wsA, 'bad.json'), '{"fixed":true}', 'utf8');
    const afterFixedJson = await eng.runWorkspaceCheck(wsA, path.join(wsA, 'bad.json'));
    expect(afterFixedJson.some((d) => d.source === 'json')).toBe(false);
    expect(afterFixedJson.some((d) => d.source === 'tsc' && d.code === 'TS2322')).toBe(true);

    // Editing README.md keeps the TS error intact
    const afterMd = await eng.runWorkspaceCheck(wsA, path.join(wsA, 'README.md'));
    expect(afterMd.some((d) => d.source === 'tsc' && d.code === 'TS2322')).toBe(true);

    // Checking an isolated worktree wsB never clobbers wsA's diagnostics
    expect(await eng.runWorkspaceCheck(wsB, path.join(wsB, 'other.json'))).toEqual([]);
    expect(eng.getLatest(wsA).some((d) => d.code === 'TS2322')).toBe(true);
    expect(eng.getLatest(wsB)).toEqual([]);

    // Non-existent workspace returns [] instead of stale results
    expect(await eng.runWorkspaceCheck(path.join(tmpRoot, 'does-not-exist'))).toEqual([]);
  });

  it('serializes 3+ concurrent runWorkspaceCheck calls strictly one at a time', async () => {
    const ws = path.join(tmpRoot, 'diag-conc');
    fs.mkdirSync(ws, { recursive: true });
    const eng = new DiagnosticsEngine();
    let active = 0;
    let maxActive = 0;

    vi.spyOn(
      eng as unknown as { executeWorkspaceCheck: (w: string) => Promise<CodeDiagnostic[]> },
      'executeWorkspaceCheck'
    ).mockImplementation(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 25));
      active -= 1;
      return [];
    });

    await Promise.all([
      eng.runWorkspaceCheck(ws),
      eng.runWorkspaceCheck(ws),
      eng.runWorkspaceCheck(ws),
    ]);
    expect(maxActive).toBe(1);
  });
});

describe('Wave 4: RabbitManager compat retry preserves tools & stopAll skips idle save', () => {
  it('preserves tools and num_ctx when retrying after "does not support think" and executes the tool call', async () => {
    const dataDir = path.join(tmpRoot, 'rabbit-data');
    const ws = path.join(tmpRoot, 'rabbit-ws');
    fs.mkdirSync(ws, { recursive: true });
    const store = new AppStore(path.join(tmpRoot, 'rabbit-store'));
    const cfg = {
      ...store.getConfig(),
      workspacePath: ws,
      enableThinking: true,
      activeModel: 'qwen2.5-coder:7b',
      numCtx: 16384,
      intelligence: { ...store.getConfig().intelligence, graphRagEnabled: false },
    };

    const seenCalls: Array<{ think?: boolean; hasTools: boolean; numCtx?: number }> = [];
    let callIdx = 0;
    const fakeOllama = {
      getStatus: async () => ({ online: true, installedModels: [{ name: 'qwen2.5-coder:7b' }] }),
      streamChat: async (opts: { think?: boolean; tools?: unknown[]; options?: { num_ctx?: number } }) => {
        seenCalls.push({
          think: opts.think,
          hasTools: Boolean(opts.tools && opts.tools.length > 0),
          numCtx: opts.options?.num_ctx,
        });
        callIdx += 1;
        if (callIdx === 1) {
          throw new Error('registry.ollama.ai/library/qwen2.5-coder:7b does not support think');
        }
        if (callIdx === 2) {
          return {
            content: '',
            thinking: '',
            toolCalls: [{ name: 'report_to_lead', arguments: { summary: 'done with tools' } }],
          };
        }
        return { content: 'All finished.', thinking: '', toolCalls: [] };
      },
    };
    const fakeToolEngine = {
      getActiveTools: () => [{ name: 'read_file', description: 'r', parameters: { type: 'object', properties: {} } }],
      executeTool: async () => ({ status: 'completed', result: 'ok', durationMs: 1 }),
    };
    const stub = {
      ready: async () => {},
      buildRepoMap: () => ({ text: '' }),
      retrieveContext: () => ({ contextBlock: '' }),
    } as never;
    const reports: Array<{ summary: string }> = [];

    const rm = new RabbitManager(
      dataDir,
      fakeOllama as never,
      fakeToolEngine as never,
      stub,
      stub,
      () => {},
      () => {},
      (rep) => reports.push(rep)
    );
    const res = await rm.spawnRabbit({
      config: cfg,
      name: 'CoderBot',
      role: 'Coder',
      task: 'check repo',
      model: 'qwen2.5-coder:7b',
      createdBy: 'lead',
      waitForResult: true,
    });

    expect(seenCalls[0]).toEqual({ think: true, hasTools: true, numCtx: 16384 });
    // Retry after "does not support think" MUST keep hasTools: true and full numCtx!
    expect(seenCalls[1]).toEqual({ think: undefined, hasTools: true, numCtx: 16384 });
    expect(res.rabbit.status).toBe('completed');
    expect(reports.some((r) => r.summary.includes('done with tools'))).toBe(true);
  });

  it('stopAll skips disk save when no Ottobot is working', () => {
    const dataDir = path.join(tmpRoot, 'rabbit-stop');
    fs.mkdirSync(dataDir, { recursive: true });
    const stub = {} as never;
    const rm = new RabbitManager(dataDir, stub, stub, stub, stub, () => {}, () => {}, () => {});
    const rabbitsFile = path.join(dataDir, 'rabbits.json');
    expect(fs.existsSync(rabbitsFile)).toBe(false);
    rm.stopAll();
    expect(fs.existsSync(rabbitsFile)).toBe(false);
  });
});

describe('Wave 4: VoiceEngine TTS barge-in cancellation', () => {
  it('increments ttsSeq and kills active synthesis process on stopSpeaking()', () => {
    const ve = new VoiceEngine(path.join(tmpRoot, 'voice-data'));
    const fakeSynth = { kill: vi.fn() };
    const fakePlay = { kill: vi.fn() };
    (ve as unknown as { ttsSynthProc: unknown; ttsProc: unknown }).ttsSynthProc = fakeSynth;
    (ve as unknown as { ttsSynthProc: unknown; ttsProc: unknown }).ttsProc = fakePlay;

    const beforeSeq = (ve as unknown as { ttsSeq: number }).ttsSeq;
    ve.stopSpeaking();
    expect((ve as unknown as { ttsSeq: number }).ttsSeq).toBe(beforeSeq + 1);
    expect(fakeSynth.kill).toHaveBeenCalledTimes(1);
    expect(fakePlay.kill).toHaveBeenCalledTimes(1);
    expect((ve as unknown as { ttsSynthProc: unknown }).ttsSynthProc).toBeNull();
    expect((ve as unknown as { ttsProc: unknown }).ttsProc).toBeNull();
  });
});
