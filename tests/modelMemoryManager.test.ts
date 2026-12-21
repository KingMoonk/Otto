import { describe, expect, it, vi } from 'vitest';
import { createDefaultConfig } from '../shared/defaults';
import type { AgentConfig, OllamaStatus } from '../shared/types';
import { ModelMemoryManager, resolveOllamaKeepAlive } from '../electron/modelMemoryManager';

function makeHarness(opts?: {
  idleUnloadMinutes?: number;
  unloadOnBackground?: boolean;
  prewarmOnType?: boolean;
  runningModels?: string[];
  installedModels?: string[];
  busy?: boolean;
}) {
  let nowMs = 1_000_000;
  let busy = opts?.busy ?? false;
  const running = new Set(opts?.runningModels ?? ['qwen3.5:9b']);
  const installed = new Set(opts?.installedModels ?? ['qwen3.5:9b', 'qwen3.5:4b']);
  const cfg: AgentConfig = createDefaultConfig('C:\\tmp\\ws');
  cfg.activeModel = 'qwen3.5:9b';
  if (opts?.idleUnloadMinutes !== undefined) cfg.intelligence.idleUnloadMinutes = opts.idleUnloadMinutes;
  if (opts?.unloadOnBackground !== undefined) cfg.intelligence.unloadOnBackground = opts.unloadOnBackground;
  if (opts?.prewarmOnType !== undefined) cfg.intelligence.prewarmOnType = opts.prewarmOnType;

  const unloadedCalls: string[] = [];
  const warmCalls: { model: string; keepAlive: string }[] = [];
  const voiceIdleChecks: number[] = [];

  const getOllamaStatus = vi.fn(async (): Promise<OllamaStatus> => ({
    online: true,
    baseUrl: cfg.ollamaBaseUrl,
    installedModels: [...installed].map((name) => ({ name, model: name, size: 5e9, digest: 'd', modified_at: '' })),
    runningModels: [...running].map((name) => ({ name, size: 5e9, size_vram: 5e9 })),
  }));
  const unloadModel = vi.fn(async (_u: string, model: string) => {
    unloadedCalls.push(model);
    running.delete(model);
    return { ok: true };
  });
  const warmModel = vi.fn(async (_u: string, model: string, o: { keepAlive: string }) => {
    warmCalls.push({ model, keepAlive: o.keepAlive });
    running.add(model);
    return { ok: true };
  });

  const mgr = new ModelMemoryManager({
    getConfig: () => cfg,
    getOllamaStatus,
    unloadModel,
    warmModel,
    isBusy: () => busy,
    unloadIdleVoice: (ms) => {
      voiceIdleChecks.push(ms);
      return false;
    },
    now: () => nowMs,
  });

  return {
    mgr,
    cfg,
    running,
    unloadedCalls,
    warmCalls,
    voiceIdleChecks,
    advance: (ms: number) => {
      nowMs += ms;
    },
    setBusy: (b: boolean) => {
      busy = b;
    },
  };
}

describe('ModelMemoryManager (idle unload + typing pre-warm)', () => {
  it('formats Ollama keep_alive cleanly from idleUnloadMinutes', () => {
    expect(resolveOllamaKeepAlive(2)).toBe('3m');
    expect(resolveOllamaKeepAlive(1)).toBe('2m');
    expect(resolveOllamaKeepAlive(5)).toBe('6m');
    expect(resolveOllamaKeepAlive(0)).toBe('5m');
  });

  it('auto-unloads idle models once focused idle time reaches idleUnloadMinutes', async () => {
    const h = makeHarness({ idleUnloadMinutes: 2, runningModels: ['qwen3.5:9b'] });
    h.advance(90_000);
    expect((await h.mgr.tick()).unloaded).toEqual([]);
    expect(h.running.has('qwen3.5:9b')).toBe(true);

    h.advance(35_000); // total 125s >= 120s
    const res = await h.mgr.tick();
    expect(res.unloaded).toEqual(['qwen3.5:9b']);
    expect(h.running.size).toBe(0);
    expect(h.voiceIdleChecks.length).toBe(2);
  });

  it('unloads faster (~45s) when window is in background or minimized, but not on brief Alt+Tab', async () => {
    const h = makeHarness({ idleUnloadMinutes: 5, unloadOnBackground: true, runningModels: ['qwen3.5:9b'] });
    h.mgr.setWindowState({ focused: false });
    h.advance(20_000);
    expect((await h.mgr.tick()).unloaded).toEqual([]);

    h.advance(30_000); // 50s unfocused & idle >= 45s
    const res = await h.mgr.tick();
    expect(res.unloaded).toEqual(['qwen3.5:9b']);
    expect(h.running.size).toBe(0);
  });

  it('never unloads while an agent turn, Ottobot, or fine-tune is running', async () => {
    const h = makeHarness({ idleUnloadMinutes: 1, runningModels: ['qwen3.5:9b'], busy: true });
    h.advance(10 * 60_000);
    const res = await h.mgr.tick();
    expect(res.skipped).toBe('busy');
    expect(h.unloadedCalls).toEqual([]);
    expect(h.running.has('qwen3.5:9b')).toBe(true);
  });

  it('stops unloading remaining models mid-tick if work starts between unloads', async () => {
    const h = makeHarness({ idleUnloadMinutes: 1, runningModels: ['qwen3.5:9b', 'qwen3.5:4b'] });
    let calls = 0;
    let clock = 1_000_000;
    const origRunning = ['qwen3.5:9b', 'qwen3.5:4b'];
    const mgr2 = new ModelMemoryManager({
      getConfig: () => h.cfg,
      getOllamaStatus: async () => ({
        online: true,
        baseUrl: h.cfg.ollamaBaseUrl,
        installedModels: [],
        runningModels: origRunning.map((name) => ({ name, size: 1e9, size_vram: 1e9 })),
      }),
      unloadModel: async (_u, name) => {
        calls += 1;
        return { ok: Boolean(name) };
      },
      warmModel: async () => ({ ok: true }),
      isBusy: () => calls > 0,
      now: () => clock,
    });
    clock += 5 * 60_000;
    const res = await mgr2.tick();
    expect(res.unloaded).toEqual(['qwen3.5:9b']);
    expect(calls).toBe(1);
  });

  it('pre-warms an unloaded active model when the user starts typing, and skips if already loaded', async () => {
    const h = makeHarness({ idleUnloadMinutes: 2, runningModels: [] });
    const first = await h.mgr.warmActiveModel('typing');
    expect(first).toEqual({ action: 'warmed', model: 'qwen3.5:9b' });
    expect(h.warmCalls).toEqual([{ model: 'qwen3.5:9b', keepAlive: '3m' }]);

    // Immediate second keystroke is throttled
    const second = await h.mgr.warmActiveModel('typing');
    expect(second.action).toBe('throttled');

    // After throttle window, model is already loaded so no redundant warm call
    h.advance(25_000);
    const third = await h.mgr.warmActiveModel('typing');
    expect(third).toEqual({ action: 'already_loaded', model: 'qwen3.5:9b' });
    expect(h.warmCalls).toHaveLength(1);
  });

  it('respects idleUnloadMinutes=0 and prewarmOnType=false', async () => {
    const h = makeHarness({ idleUnloadMinutes: 0, prewarmOnType: false, runningModels: ['qwen3.5:9b'] });
    h.advance(60 * 60_000);
    expect((await h.mgr.tick()).skipped).toBe('disabled');
    expect(h.running.has('qwen3.5:9b')).toBe(true);

    h.running.clear();
    expect((await h.mgr.warmActiveModel('typing')).action).toBe('disabled');
    expect(h.warmCalls).toEqual([]);
  });
});
