import { describe, expect, it } from 'vitest';
import { summarizeTurnChanges } from '../shared/turnChanges';
import type { CheckpointRecord } from '../shared/types';

const cp = (id: string, ts: number, rel: string, existed: boolean, restored = false): CheckpointRecord => ({
  id,
  label: id,
  source: 'write_file',
  timestamp: ts,
  restored,
  files: [{ filePath: `/w/${rel}`, relativePath: rel, existed, beforeContent: '' }],
});

describe('summarizeTurnChanges', () => {
  it('lists created and changed files in the turn window', () => {
    const list = [cp('a', 5, 'old.js', true), cp('b', 15, 'app.js', false), cp('c', 16, 'app.js', true), cp('d', 18, 'style.css', true), cp('e', 30, 'later.js', true)];
    const res = summarizeTurnChanges(list, 10, 20)!;
    expect(res.files).toEqual([
      { path: 'app.js', created: true },
      { path: 'style.css', created: false },
    ]);
    expect(res.undoIds).toEqual(['d', 'c', 'b']);
    expect(res.undone).toBe(false);
  });
  it('knows when the turn was undone, and returns null with no edits', () => {
    expect(summarizeTurnChanges([cp('b', 15, 'a.js', false, true)], 10)!.undone).toBe(true);
    expect(summarizeTurnChanges([cp('a', 5, 'a.js', true)], 10)).toBeNull();
  });
});
