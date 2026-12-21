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

  it('clears orphaned guest-Collab dirty buffers while preserving local edits and merges mixed-slash handoff tabs', async () => {
    const prevWindow = (globalThis as unknown as { window?: unknown }).window;
    (globalThis as unknown as { window: unknown }).window = {};
    try {
      const {
        clearCollabDirtyBuffers,
        dirtyBufferCache,
        dirtyKey,
        mergeHydratedTabs,
        publishCodeIdeUnsaved,
      } = await import('../src/panels/codeIde/codeIdeState');
      const { getUnsavedNamesForTest } = await import('../src/lib/unsavedRegistry');

      dirtyBufferCache.clear();
      dirtyBufferCache.set(dirtyKey('C:\\repo\\local.ts'), {
        path: 'C:\\repo\\local.ts',
        relativePath: 'local.ts',
        name: 'local.ts',
        content: 'local edit',
        savedContent: 'orig',
        collab: false,
      });
      dirtyBufferCache.set(dirtyKey('remote/shared.ts'), {
        path: 'remote/shared.ts',
        relativePath: 'shared.ts',
        name: 'shared.ts',
        content: 'remote edit',
        savedContent: 'orig',
        collab: true,
      });
      publishCodeIdeUnsaved();
      expect(getUnsavedNamesForTest()).toEqual(['local.ts', 'shared.ts']);

      clearCollabDirtyBuffers();
      expect(getUnsavedNamesForTest()).toEqual(['local.ts']);
      expect(dirtyBufferCache.size).toBe(1);
      dirtyBufferCache.clear();
      publishCodeIdeUnsaved();

      const merged = mergeHydratedTabs(
        [
          {
            path: 'C:\\repo/src/foo.ts',
            relativePath: 'src/foo.ts',
            name: 'foo.ts',
            content: 'edited handoff',
            savedContent: 'orig',
          },
        ],
        [
          {
            path: 'C:\\repo\\src\\foo.ts',
            relativePath: 'src/foo.ts',
            name: 'foo.ts',
            content: 'orig',
            savedContent: 'orig',
          },
          {
            path: 'C:\\repo\\src\\bar.ts',
            relativePath: 'src/bar.ts',
            name: 'bar.ts',
            content: 'bar',
            savedContent: 'bar',
          },
        ],
        'C:\\repo/src/foo.ts',
        'C:\\repo\\src\\bar.ts'
      );
      expect(merged.tabs.map((t) => t.name)).toEqual(['foo.ts', 'bar.ts']);
      expect(merged.tabs[0].content).toBe('edited handoff');
      expect(merged.tabs.some((t) => t.path === merged.activeFilePath)).toBe(true);
      expect(merged.activeFilePath).toBe('C:\\repo/src/foo.ts');
    } finally {
      (globalThis as unknown as { window?: unknown }).window = prevWindow;
    }
  });
});
