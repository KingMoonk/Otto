import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TraceRecorder } from '../electron/traceRecorder';
import { FineTuner } from '../electron/fineTuner';

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-ft-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function seed(rec: TraceRecorder, n: number, source: 'compile_clean' | 'failed_turn' = 'compile_clean', prefix = 'task') {
  for (let i = 0; i < n; i++) {
    rec.recordTrace({
      source,
      model: 'qwen3.5:9b',
      systemPrompt: 'sys',
      userPrompt: `${prefix} number ${i}`,
      assistantReply: `Done with ${prefix} ${i}, all good.`,
    });
  }
}

describe('training examples database', () => {
  it('lists, filters, excludes, deletes and builds a de-duplicated training set', () => {
    const rec = new TraceRecorder(tmp());
    seed(rec, 5);
    seed(rec, 2, 'failed_turn', 'bad');
    seed(rec, 1, 'compile_clean', 'task'); // duplicate request of "task number 0"

    const all = rec.listExamples({});
    expect(all.total).toBe(8);
    expect(all.good).toBe(6);
    expect(rec.listExamples({ filter: 'failed' }).total).toBe(2);
    expect(rec.listExamples({ search: 'number 3' }).total).toBe(1);

    const target = all.items.find((i) => i.prompt === 'task number 3')!;
    rec.setExcluded([target.id], true);
    expect(rec.listExamples({ filter: 'excluded' }).total).toBe(1);
    expect(rec.countTrainable()).toBe(5);

    const out = path.join(tmp(), 'train.jsonl');
    // 6 good - 1 excluded - 1 duplicate request = 4
    expect(rec.buildTrainingSet(out)).toBe(4);
    const lines = fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.every((l) => Array.isArray(l.messages))).toBe(true);

    rec.deleteExamples([target.id]);
    expect(rec.listExamples({}).total).toBe(7);
    expect(rec.getExample(target.id)).toBeNull();
  });
});

describe('Auto Train gating', () => {
  function make(opts: { idle: number; battery?: boolean; busy?: boolean; enabled?: boolean; examples?: number; preview?: boolean }) {
    const dataDir = tmp();
    const traces = new TraceRecorder(dataDir);
    seed(traces, opts.examples ?? 60);
    // Pretend the venv is set up.
    const venv = path.join(dataDir, 'finetune', '.venv');
    fs.mkdirSync(path.join(venv, 'Scripts'), { recursive: true });
    fs.mkdirSync(path.join(venv, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(venv, 'Scripts', 'python.exe'), '');
    fs.writeFileSync(path.join(venv, 'bin', 'python'), '');
    fs.writeFileSync(path.join(venv, '.otto-ready'), 'x');
    const config = {
      activeModel: 'qwen3.5:9b',
      ollamaBaseUrl: 'http://127.0.0.1:1',
      previewFeatures: { training: opts.preview ?? true },
      intelligence: { autoTrain: { enabled: opts.enabled ?? true, idleMinutes: 20, minNewExamples: 50 } },
    };
    const ft = new FineTuner({
      dataDir,
      kitDirs: [],
      traces,
      ollama: {} as never,
      getConfig: () => config as never,
      saveConfig: () => undefined,
      isAgentBusy: () => Boolean(opts.busy),
      power: { getSystemIdleTime: () => opts.idle, isOnBatteryPower: () => Boolean(opts.battery) },
      onState: () => undefined,
      log: () => undefined,
    });
    const train = vi.spyOn(ft, 'train').mockResolvedValue({ ok: true });
    return { ft, train };
  }
  const tick = (ft: FineTuner) => (ft as unknown as { tick: () => Promise<void> }).tick();

  it('starts when idle long enough, plugged in, not chatting, with enough new examples', async () => {
    const { ft, train } = make({ idle: 25 * 60 });
    await tick(ft);
    expect(train).toHaveBeenCalledWith(expect.objectContaining({ auto: true }));
  });
  it('waits while the user is active, on battery, mid-turn, disabled, short on examples, or with the preview switched off', async () => {
    for (const o of [
      { idle: 60 },
      { idle: 25 * 60, battery: true },
      { idle: 25 * 60, busy: true },
      { idle: 25 * 60, enabled: false },
      { idle: 25 * 60, preview: false },
      { idle: 25 * 60, examples: 10 },
    ]) {
      const { ft, train } = make(o);
      await tick(ft);
      expect(train, JSON.stringify(o)).not.toHaveBeenCalled();
    }
  });
});
