import { getApi, hasElectronBridge } from './ipc';

/**
 * Per-window registry of editors holding unsaved edits. Main uses the reported file names to warn
 * before Otto closes, and can ask this window to save everything ("Save all and quit").
 */
export interface UnsavedSource {
  /** Display names of files with unsaved edits (empty = nothing unsaved). */
  names: string[];
  /** Saves every unsaved file of this source; resolves false if any write failed. */
  save: () => Promise<boolean>;
}

const sources = new Map<string, UnsavedSource>();
let lastReported = '';
let handlerInstalled = false;

function report(): void {
  if (!hasElectronBridge()) return;
  const names: string[] = [];
  for (const s of sources.values()) names.push(...s.names);
  const key = names.join('\u0000');
  if (key === lastReported) return;
  lastReported = key;
  void getApi()
    .setUnsavedFiles(names)
    .catch(() => {
      lastReported = '';
    });
}

function installSaveAllHandler(): void {
  if (handlerInstalled || !hasElectronBridge()) return;
  handlerInstalled = true;
  const api = getApi();
  api.onSaveAllRequest((requestId) => {
    void (async () => {
      let ok = true;
      for (const s of Array.from(sources.values())) {
        if (s.names.length === 0) continue;
        try {
          ok = (await s.save()) && ok;
        } catch {
          ok = false;
        }
      }
      await api.saveAllDone(requestId, ok).catch(() => undefined);
    })();
  });
}

/** Register or update a source. Pass an empty names list (or call clearUnsavedSource) when clean. */
export function setUnsavedSource(id: string, source: UnsavedSource): void {
  installSaveAllHandler();
  if (source.names.length === 0) sources.delete(id);
  else sources.set(id, source);
  report();
}

export function clearUnsavedSource(id: string): void {
  if (!sources.delete(id)) return;
  report();
}

/** Test hook: names currently registered across all sources. */
export function getUnsavedNamesForTest(): string[] {
  const names: string[] = [];
  for (const s of sources.values()) names.push(...s.names);
  return names;
}

/**
 * Prompts the user before discarding unsaved edits when switching workspaces outside CodeIdeView
 * (e.g. Command Palette, Settings, or switching sessions). Returns true if clean or confirmed.
 */
export function confirmDiscardUnsavedChanges(actionLabel = 'switch workspaces'): boolean {
  const names = getUnsavedNamesForTest();
  if (names.length === 0) return true;
  if (typeof window === 'undefined' || typeof window.confirm !== 'function') return true;
  const preview = names.slice(0, 5).join(', ') + (names.length > 5 ? ` (+${names.length - 5} more)` : '');
  return window.confirm(
    `You have ${names.length} unsaved file${names.length === 1 ? '' : 's'} (${preview}). Discard unsaved changes and ${actionLabel}?`
  );
}
