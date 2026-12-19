import { describe, expect, it } from 'vitest';
import { applyHunks, diffLines, merge3 } from '../shared/lineDiff';

const L = (...xs: string[]) => xs.map((x) => `${x}\n`).join('');

describe('line diff', () => {
  it('round-trips and finds separate hunks', () => {
    const a = L('a', 'b', 'c', 'd', 'e', 'f');
    const b = L('a', 'B', 'c', 'd', 'e', 'f', 'g');
    const h = diffLines(a, b);
    expect(h.length).toBe(2);
    expect(applyHunks(a, h)).toBe(b);
    expect(applyHunks(a, [h[0]])).toBe(L('a', 'B', 'c', 'd', 'e', 'f'));
    expect(applyHunks(a, [h[1]])).toBe(L('a', 'b', 'c', 'd', 'e', 'f', 'g'));
  });
  it('handles random edits exactly', () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % n);
    for (let t = 0; t < 200; t++) {
      const base = Array.from({ length: rnd(30) }, () => `l${rnd(8)}\n`);
      const next = [...base];
      for (let e = 0; e < rnd(6); e++) {
        const op = rnd(3);
        const i = rnd(next.length + 1);
        if (op === 0) next.splice(i, 0, `n${rnd(9)}\n`);
        else if (op === 1 && next.length) next.splice(Math.min(i, next.length - 1), 1);
        else if (next.length) next[Math.min(i, next.length - 1)] = `x${rnd(9)}\n`;
      }
      const a = base.join('');
      const b = next.join('');
      expect(applyHunks(a, diffLines(a, b))).toBe(b);
    }
  });
  it('keeps a last line without newline intact', () => {
    expect(applyHunks('a\nb', diffLines('a\nb', 'a\nb\nc'))).toBe('a\nb\nc');
  });
});

describe('three-way merge', () => {
  it('applies suggestions onto a file that changed elsewhere', () => {
    const base = L('one', 'two', 'three', 'four', 'five');
    const ours = L('one', 'two', 'three', 'four', 'five', 'six (typed by a person)');
    const theirs = L('ONE (otto)', 'two', 'three', 'four', 'five');
    const r = merge3(base, ours, theirs);
    expect(r.conflicts).toBe(0);
    expect(r.text).toBe(L('ONE (otto)', 'two', 'three', 'four', 'five', 'six (typed by a person)'));
  });
  it('keeps the person’s change on a conflict', () => {
    const base = L('one', 'two', 'three');
    const r = merge3(base, L('one', 'TWO person', 'three'), L('one', 'TWO otto', 'three'));
    expect(r.conflicts).toBe(1);
    expect(r.text).toBe(L('one', 'TWO person', 'three'));
  });
  it('treats the same change on both sides as agreed', () => {
    const base = L('a', 'b');
    const r = merge3(base, L('a', 'B'), L('a', 'B'));
    expect(r).toMatchObject({ conflicts: 0, text: L('a', 'B') });
  });
});
