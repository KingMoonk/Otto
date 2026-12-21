import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TraceRecorder, isTrainableWith } from '../electron/traceRecorder';
import { SuggestionEngine } from '../electron/suggestionEngine';
import { evalCaseFromRow } from '../shared/fineTune';

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-fb-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function turn(rec: TraceRecorder, turnId: string, prompt: string, reply: string, source: 'compile_clean' | 'failed_turn' = 'compile_clean') {
  rec.recordTrace({ source, turnId, model: 'm', systemPrompt: 'sys', userPrompt: prompt, assistantReply: reply });
}

describe('learning from what the user did with a turn', () => {
  it('feedback overrides the recorded source', () => {
    expect(isTrainableWith('compile_clean')).toBe(true);
    expect(isTrainableWith('compile_clean', 'rejected')).toBe(false);
    expect(isTrainableWith('compile_clean', 'redone')).toBe(false);
    expect(isTrainableWith('failed_turn', 'accepted')).toBe(true);
  });

  it('rejected and regenerated turns leave the training set; accepted failed turns join it', () => {
    const rec = new TraceRecorder(tmp());
    turn(rec, 't1', 'rename the helper function', 'Renamed it everywhere, done.');
    turn(rec, 't2', 'add a test for parsing', 'Added the test file and it passes.');
    turn(rec, 't3', 'fix the build error please', 'Fixed the import and it builds.', 'failed_turn');
    expect(rec.countTrainable()).toBe(2);
    rec.recordFeedback('t1', 'rejected');
    rec.recordFeedback('t2', 'redone');
    rec.recordFeedback('t3', 'accepted');
    expect(rec.countTrainable()).toBe(1);
    const list = rec.listExamples({});
    expect(list.items.find((i) => i.prompt.startsWith('rename'))?.feedback).toBe('rejected');
    expect(rec.listExamples({ filter: 'failed' }).total).toBe(2);
    const out = path.join(tmp(), 'train.jsonl');
    expect(rec.buildTrainingSet(out)).toBe(1);
    expect(fs.readFileSync(out, 'utf8')).toContain('fix the build error');
  });

  it('pairs a weak answer with a later good answer to the same request only', () => {
    const rec = new TraceRecorder(tmp());
    turn(rec, 'a1', 'Explain the cache layer', 'It is probably a cache of some sort.');
    turn(rec, 'b1', 'Unrelated request here', 'Some unrelated good answer here.');
    turn(rec, 'a2', 'explain   the cache layer', 'The cache layer keeps parsed files keyed by mtime.');
    rec.recordFeedback('a1', 'redone');
    const out = path.join(tmp(), 'pairs.jsonl');
    expect(rec.buildPreferenceSet(out)).toBe(1);
    const pair = JSON.parse(fs.readFileSync(out, 'utf8').trim());
    expect(pair.chosen.at(-1).content).toContain('keyed by mtime');
    expect(pair.rejected.at(-1).content).toContain('probably');
  });

  it('still pairs answers recorded in the same millisecond, in the right order', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    try {
      const rec = new TraceRecorder(tmp());
      turn(rec, 'good', 'Explain the cache layer', 'The cache layer keeps parsed files keyed by mtime.');
      turn(rec, 'bad', 'Explain the cache layer', 'It is probably a cache of some sort.');
      rec.recordFeedback('bad', 'redone');
      const out = path.join(tmp(), 'pairs.jsonl');
      expect(rec.buildPreferenceSet(out)).toBe(0);
      turn(rec, 'better', 'Explain the cache layer', 'It caches parsed files.');
      expect(rec.buildPreferenceSet(out)).toBe(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('keeps the real system prompt up to 4000 characters', () => {
    const rec = new TraceRecorder(tmp());
    rec.recordTrace({ source: 'compile_clean', model: 'm', systemPrompt: 'x'.repeat(5000), userPrompt: 'do the thing', assistantReply: 'Did the thing properly.' });
    const ex = rec.listExamples({}).items[0];
    expect(rec.getExample(ex.id)?.messages[0].content.length).toBe(4000);
  });
});

describe('review-mode verdicts', () => {
  const sug = (eng: SuggestionEngine, turnId: string) =>
    eng.suggest({ filePath: '/w/a.ts', relativePath: 'a.ts', base: 'a\nb\n', proposed: 'a\nB\n', author: 'Otto', turnId })!;

  it('reports accepted turns', async () => {
    const verdicts: [string[], string][] = [];
    const eng = new SuggestionEngine(() => {}, (ids, v) => verdicts.push([ids, v]));
    const s = sug(eng, 'turn-1');
    await eng.accept(s.id, s.version, 'all', async () => ({ ok: true }));
    expect(verdicts).toEqual([[['turn-1'], 'accepted']]);
  });

  it('reports a turn as rejected only when everything was turned down', () => {
    const verdicts: [string[], string][] = [];
    const eng = new SuggestionEngine(() => {}, (ids, v) => verdicts.push([ids, v]));
    const s = sug(eng, 'turn-2');
    eng.reject(s.id, s.version, 'all');
    expect(verdicts).toEqual([[['turn-2'], 'rejected']]);
  });
});

describe('tool-choice check cases', () => {
  it('reads the first tool the good answer used, or null for a direct answer', () => {
    const c = evalCaseFromRow({
      messages: [
        { role: 'system', content: 's' },
        { role: 'user', content: 'open it' },
        { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file' } }] },
        { role: 'tool', content: 'x' },
        { role: 'assistant', content: 'done' },
      ],
      tools: [{}],
    });
    expect(c?.expectedTool).toBe('read_file');
    expect(c?.prompt.map((m) => m.role)).toEqual(['system', 'user']);
    expect(evalCaseFromRow({ messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }] })?.expectedTool).toBeNull();
    expect(evalCaseFromRow({ messages: [{ role: 'user', content: 'hi' }] })).toBeNull();
  });
});
