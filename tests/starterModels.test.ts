import { describe, expect, it } from 'vitest';
import { recommendStarterModel } from '../shared/starterModels';

describe('recommendStarterModel', () => {
  it('picks the 8B on an 8 GB card and the 4B on smaller ones', () => {
    expect(recommendStarterModel(8192).tag).toBe('ministral-3:8b');
    expect(recommendStarterModel(6144).tag).toBe('qwen3.5:4b');
    expect(recommendStarterModel(2048).tag).toBe('qwen3.5:4b');
  });
  it('picks the small one without a GPU', () => {
    expect(recommendStarterModel(0).tag).toBe('qwen3.5:4b');
  });
});
