import { describe, expect, it } from 'vitest';
import { explainError, pickSmallerModel } from '../shared/errorHelp';

describe('errors in plain words', () => {
  it('names the problem and the fixes', () => {
    expect(explainError("Error invoking remote method 'agent:send': Error: Ollama stopped responding (no data for 180s)")).toMatchObject({
      kind: 'stalled',
      fixes: ['free_and_retry', 'smaller_model', 'new_chat'],
    });
    expect(explainError('connect ECONNREFUSED 127.0.0.1:11434').kind).toBe('offline');
    expect(explainError('model "qwen3.5:9b" not found, try pulling it first')).toMatchObject({ kind: 'missing_model', model: 'qwen3.5:9b', fixes: ['pull_model', 'pick_model'] });
    expect(explainError('CUDA error: out of memory').kind).toBe('out_of_memory');
    expect(explainError('registry.ollama.ai/library/gemma does not support tools').kind).toBe('no_tools');
    expect(explainError('weird thing')).toMatchObject({ kind: 'unknown', detail: 'weird thing', fixes: ['retry'] });
  });

  it('picks the largest model that is clearly smaller', () => {
    const installed = [
      { name: 'big:14b', size: 9e9 },
      { name: 'mid:9b', size: 6e9 },
      { name: 'mid2:8b', size: 5.8e9 },
      { name: 'small:4b', size: 3e9 },
      { name: 'nomic-embed-text', size: 3e8 },
    ];
    expect(pickSmallerModel('mid:9b', installed)).toBe('small:4b');
    expect(pickSmallerModel('big:14b', installed)).toBe('mid:9b');
    expect(pickSmallerModel('small:4b', installed)).toBeUndefined();
  });
});
