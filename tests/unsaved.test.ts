import { describe, expect, it, vi } from 'vitest';

describe('unsaved-edits registry (close/quit guard)', () => {
  it('reports file names to main, dedupes reports, and saves all sources on request', async () => {
    const reported: string[][] = [];
    let saveAllCb: ((id: string) => void) | null = null;
    const done = vi.fn().mockResolvedValue(undefined);
    const prevWindow = (globalThis as unknown as { window?: unknown }).window;
    (globalThis as unknown as { window: unknown }).window = {
      simpleAgent: {
        setUnsavedFiles: vi.fn(async (names: string[]) => {
          reported.push(names);
        }),
        onSaveAllRequest: (cb: (id: string) => void) => {
          saveAllCb = cb;
          return () => undefined;
        },
        saveAllDone: done,
      },
    };
    try {
      const { setUnsavedSource, clearUnsavedSource, getUnsavedNamesForTest } = await import(
        '../src/lib/unsavedRegistry'
      );

      const saveA = vi.fn().mockResolvedValue(true);
      const saveB = vi.fn().mockResolvedValue(false);
      setUnsavedSource('code-ide', { names: ['src/a.ts', 'src/b.ts'], save: saveA });
      setUnsavedSource('code-ide', { names: ['src/a.ts', 'src/b.ts'], save: saveA }); // no duplicate report
      setUnsavedSource('files-panel', { names: ['notes.md'], save: saveB });
      expect(getUnsavedNamesForTest()).toEqual(['src/a.ts', 'src/b.ts', 'notes.md']);
      expect(reported).toEqual([['src/a.ts', 'src/b.ts'], ['src/a.ts', 'src/b.ts', 'notes.md']]);

      saveAllCb!('req-1');
      await vi.waitFor(() => expect(done).toHaveBeenCalled(), { timeout: 5000 });
      expect(saveA).toHaveBeenCalledTimes(1);
      expect(saveB).toHaveBeenCalledTimes(1);
      expect(done).toHaveBeenCalledWith('req-1', false); // one source failed -> main keeps Otto open

      clearUnsavedSource('files-panel');
      setUnsavedSource('code-ide', { names: [], save: saveA });
      expect(getUnsavedNamesForTest()).toEqual([]);
      expect(reported[reported.length - 1]).toEqual([]);
    } finally {
      (globalThis as unknown as { window?: unknown }).window = prevWindow;
    }
  }, 15_000);
});
