import { describe, expect, it } from 'vitest';
import { baseCandidatesForOllama, estimateTrainVramGb, paramsFromName } from '../shared/fineTune';
import { resolveTrainableBase } from '../electron/fineTuner';

describe('base model mapping', () => {
  it('reads sizes from names', () => {
    expect(paramsFromName('qwen3:8b')).toBe(8);
    expect(paramsFromName('Qwen3.5-4B-Claude')).toBe(4);
    expect(paramsFromName('gemma3:270m')).toBeCloseTo(0.27);
    expect(paramsFromName('mistral:latest')).toBeUndefined();
  });

  it('maps Ollama tags to trainable repos', () => {
    expect(baseCandidatesForOllama('qwen3:8b')).toEqual(['unsloth/Qwen3-8B-bnb-4bit']);
    expect(baseCandidatesForOllama('qwen3:4b')).toEqual(['unsloth/Qwen3-4B-Instruct-2507-bnb-4bit']);
    expect(baseCandidatesForOllama('llama3.2:3b')).toEqual(['unsloth/Llama-3.2-3B-Instruct-bnb-4bit']);
    expect(baseCandidatesForOllama('otto-tuned:v3-qwen3-4b')).toEqual([]);
  });

  it('maps hf.co GGUF tags to the original upload, then the family', () => {
    expect(baseCandidatesForOllama('hf.co/Jackrong/Qwen3.5-4B-Claude-4.6-Opus-Reasoning-Distilled-GGUF:Q4_K_M')).toEqual([
      'Jackrong/Qwen3.5-4B-Claude-4.6-Opus-Reasoning-Distilled',
      'unsloth/Qwen3.5-4B',
    ]);
  });

  it('estimates VRAM', () => {
    expect(estimateTrainVramGb(4)).toBe(5.5);
  });
});

function fakeFetch(repos: Record<string, object>): typeof fetch {
  return (async (url: string) => {
    const repo = String(url).replace('https://huggingface.co/api/models/', '');
    const body = repos[repo];
    return { ok: Boolean(body), status: body ? 200 : 404, json: async () => body } as Response;
  }) as unknown as typeof fetch;
}

describe('resolveTrainableBase', () => {
  it('falls back to the family repo when the first candidate is GGUF only', async () => {
    const r = await resolveTrainableBase(
      'hf.co/someone/Qwen3-8B-Thing-GGUF:Q4_K_M',
      fakeFetch({
        'someone/Qwen3-8B-Thing': { siblings: [{ rfilename: 'model.Q4.gguf' }] },
        'unsloth/Qwen3-8B-bnb-4bit': { siblings: [{ rfilename: 'model.safetensors' }] },
      })
    );
    expect(r.ok).toBe(true);
    expect(r.repo).toBe('unsloth/Qwen3-8B-bnb-4bit');
    expect(r.paramsB).toBe(8);
  });

  it('rejects gated repos and tuned models', async () => {
    const gated = await resolveTrainableBase('meta-llama/Llama-3.1-8B', fakeFetch({ 'meta-llama/Llama-3.1-8B': { gated: 'manual', siblings: [] } }));
    expect(gated.ok).toBe(false);
    expect(gated.error).toMatch(/gated/);
    expect((await resolveTrainableBase('otto-tuned:v1-x', fakeFetch({}))).ok).toBe(false);
  });

  it('accepts a plain repo id', async () => {
    const r = await resolveTrainableBase('Qwen/Qwen3-1.7B', fakeFetch({ 'Qwen/Qwen3-1.7B': { siblings: [{ rfilename: 'model.safetensors' }], safetensors: { total: 1.7e9 } } }));
    expect(r).toMatchObject({ ok: true, repo: 'Qwen/Qwen3-1.7B', paramsB: 1.7 });
  });
});
