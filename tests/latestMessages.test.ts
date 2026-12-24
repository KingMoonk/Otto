import { describe, expect, it } from 'vitest';
import { LATEST, latestFrom } from '../src/lib/useLatestMessages';

describe('the latest messages of a chat', () => {
  it('shows a short chat whole', () => {
    for (const n of [0, 1, LATEST, LATEST + 19]) expect(latestFrom(n)).toBe(0);
  });

  it('never shows fewer than it should, nor many more, however long the chat is', () => {
    for (let n = LATEST; n < 1000; n++) {
      const shown = n - latestFrom(n);
      expect(shown).toBeGreaterThanOrEqual(LATEST);
      expect(shown).toBeLessThan(LATEST + 20);
    }
  });

  it('lets messages go in groups, not one with every new message', () => {
    const starts = new Set(Array.from({ length: 100 }, (_, i) => latestFrom(100 + i)));
    expect(starts.size).toBeLessThanOrEqual(6);
  });
});
