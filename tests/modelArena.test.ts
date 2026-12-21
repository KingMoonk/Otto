import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createDefaultConfig } from '../shared/defaults';
import { evaluateArenaResult } from '../shared/modelArena';
import { ModelArenaRunner } from '../electron/modelArena';
import { HarnessRsiEngine } from '../electron/harnessRsi';

describe('Local Model Arena', () => {
  it('auto-grades coding, tool-calling, reasoning, and speed-format presets accurately', () => {
    expect(
      evaluateArenaResult(
        'coding',
        '```ts\nclass LRUCache<K,V> { map = new Map<K,V>(); get(k:K){} set(k:K,v:V){} }\n```',
        []
      ).passed
    ).toBe(true);
    expect(evaluateArenaResult('coding', 'Use a hash table.', []).passed).toBe(false);

    expect(
      evaluateArenaResult('tools', '', [
        { name: 'read_file', arguments: { path: 'package.json' } },
        { name: 'search_files', arguments: { query: '11434' } },
      ]).passed
    ).toBe(true);
    expect(evaluateArenaResult('tools', 'I would read package.json.', []).passed).toBe(false);

    expect(
      evaluateArenaResult('reasoning', 'Final Answer: Ada wrote Router, Ben wrote Auth, Cam wrote Cache.', []).passed
    ).toBe(true);
    expect(
      evaluateArenaResult(
        'speed',
        '- Halves KV memory footprint for longer context.\n- Keeps more layers resident on GPU.\n- Reduces CPU offload stalls during coding.',
        []
      ).passed
    ).toBe(true);
    expect(evaluateArenaResult('speed', 'Here are three bullets:\n- One\n- Two\n- Three', []).passed).toBe(false);
  });

  it('runs selected models sequentially, unloads VRAM between runs, and records winner into RSI', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-arena-'));
    try {
      const rsi = new HarnessRsiEngine(dir);
      const cfg = createDefaultConfig(dir);
      const loaded = new Set<string>(['old-model:8b']);
      const events: string[] = [];

      const runner = new ModelArenaRunner({
        getConfig: () => cfg,
        getOllamaStatus: async () => ({
          online: true,
          baseUrl: cfg.ollamaBaseUrl,
          installedModels: [
            { name: 'qwen3.5:4b', model: 'qwen3.5:4b', size: 3.3e9, digest: 'a', modified_at: '' },
            { name: 'qwen3.5:9b', model: 'qwen3.5:9b', size: 6.6e9, digest: 'b', modified_at: '' },
          ],
          runningModels: [...loaded].map((name) => ({ name, size: 4e9, size_vram: 4e9 })),
        }),
        unloadModel: vi.fn(async (_u, m) => {
          events.push(`unload:${m}`);
          loaded.delete(m);
          return { ok: true };
        }),
        streamChat: vi.fn(async (p) => {
          events.push(`run:${p.model}`);
          loaded.add(p.model);
          p.onToken?.('Final Answer: Ada=Router, Ben=Auth, Cam=Cache');
          return {
            content: 'Final Answer: Ada=Router, Ben=Auth, Cam=Cache',
            thinking: '',
            toolCalls: [],
            evalCount: 24,
            evalDurationMs: 400,
            loadDurationMs: 1200,
            tokensPerSec: 60.0,
          };
        }),
        harnessRsi: rsi,
      });

      const out = await runner.run({
        models: ['qwen3.5:4b', 'qwen3.5:9b'],
        presetId: 'reasoning',
      });

      expect(out.status).toBe('done');
      expect(out.results).toHaveLength(2);
      expect(out.results[0].tokensPerSec).toBe(60.0);
      expect(out.results[0].checkPassed).toBe(true);
      expect(out.results[1].checkPassed).toBe(true);
      // Old model unloaded before first run, and first model unloaded before second run
      expect(events.indexOf('unload:old-model:8b')).toBeLessThan(events.indexOf('run:qwen3.5:4b'));
      expect(events.indexOf('unload:qwen3.5:4b')).toBeLessThan(events.indexOf('run:qwen3.5:9b'));

      runner.recordWinner('qwen3.5:9b', 'reasoning');
      const matrix = rsi.loadState(dir).modelMatrix;
      const winnerEntry = matrix.find((e) => e.model === 'qwen3.5:9b' && e.taskClass === 'planning');
      expect(winnerEntry?.userAccepted).toBeGreaterThanOrEqual(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
