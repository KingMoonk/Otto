import type { CollabPeer } from '../../../shared/types';
import { getApi } from '../../lib/ipc';
import { registerCollabEndCleanup, setUnsavedSource } from '../../lib/unsavedRegistry';
import { getCollabDoc } from '../../lib/collabDocs';

export interface OpenTabFile {
  path: string;
  relativePath: string;
  name: string;
  content: string;
  savedContent: string;
  /** Newer on-disk content that arrived while this tab had unsaved edits (conflict). */
  diskContent?: string;
}

/**
 * Unsaved editor buffers, kept at module level so they survive CodeIdeView unmounting (switching
 * to Chat keeps unsaved edits intact) and back the close/quit "Save all and quit" guard.
 */
export interface CachedDirtyBuffer {
  path: string;
  relativePath: string;
  name: string;
  content: string;
  savedContent: string;
  collab: boolean;
}

export const dirtyBufferCache = new Map<string, CachedDirtyBuffer>();
let onDirtyCacheSaved: ((saved: { path: string; content: string }[]) => void) | null = null;

export function setOnDirtyCacheSaved(
  fn: ((saved: { path: string; content: string }[]) => void) | null
): void {
  onDirtyCacheSaved = fn;
}

export const dirtyKey = (p: string) => p.replace(/\\/g, '/').toLowerCase();

export function publishCodeIdeUnsaved(): void {
  setUnsavedSource('code-ide', {
    names: Array.from(dirtyBufferCache.values()).map((b) => b.relativePath || b.name),
    save: saveCachedDirtyBuffers,
    discard: () => {
      dirtyBufferCache.clear();
    },
  });
}

/** Purges guest-Collab dirty entries (e.g. when leaving/losing a room while CodeIdeView is unmounted). */
export function clearCollabDirtyBuffers(): void {
  let removed = false;
  for (const [k, b] of Array.from(dirtyBufferCache.entries())) {
    if (b.collab) {
      dirtyBufferCache.delete(k);
      removed = true;
    }
  }
  if (removed) publishCodeIdeUnsaved();
}
registerCollabEndCleanup(clearCollabDirtyBuffers);

/**
 * Merges early-opened / handoff tabs (`prevTabs`) with asynchronously restored tabs (`restoredTabs`).
 * On normalized-path (`dirtyKey`) collisions, preserves `prevTabs`'s tab (keeping in-flight edits)
 * and resolves `activeFilePath` to the exact `path` present in the merged list so mixed-slash
 * handoff paths never blank `activeTab`.
 */
export function mergeHydratedTabs(
  prevTabs: OpenTabFile[],
  restoredTabs: OpenTabFile[],
  prevActivePath: string,
  savedActivePath?: string
): { tabs: OpenTabFile[]; activeFilePath: string } {
  const prevByKey = new Map(prevTabs.map((t) => [dirtyKey(t.path), t]));
  const merged: OpenTabFile[] = [];
  const seen = new Set<string>();
  for (const r of restoredTabs) {
    const k = dirtyKey(r.path);
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push(prevByKey.get(k) ?? r);
  }
  for (const p of prevTabs) {
    const k = dirtyKey(p.path);
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push(p);
  }

  let activeFilePath = '';
  if (prevActivePath) {
    const hit = merged.find((t) => dirtyKey(t.path) === dirtyKey(prevActivePath));
    activeFilePath = hit ? hit.path : prevActivePath;
  } else if (merged.length > 0) {
    const savedHit = savedActivePath
      ? merged.find((t) => dirtyKey(t.path) === dirtyKey(savedActivePath))
      : undefined;
    activeFilePath = savedHit ? savedHit.path : merged[0].path;
  }
  return { tabs: merged, activeFilePath };
}

async function saveCachedDirtyBuffers(): Promise<boolean> {
  const api = getApi();
  let ok = true;
  const saved: { path: string; content: string }[] = [];
  for (const b of Array.from(dirtyBufferCache.values())) {
    try {
      if (b.collab) {
        if (getCollabDoc(b.relativePath)) {
          const res = await api.collabYSave(b.relativePath);
          if (!res.ok) {
            ok = false;
            continue;
          }
        } else {
          await api.collabSendFileEdit(b.relativePath, b.content, true);
        }
      } else {
        const res = await api.writeFile(b.path, b.content);
        if (!res.ok) {
          ok = false;
          continue;
        }
      }
      saved.push({ path: b.path, content: b.content });
      dirtyBufferCache.delete(dirtyKey(b.path));
    } catch {
      ok = false;
    }
  }
  onDirtyCacheSaved?.(saved);
  publishCodeIdeUnsaved();
  return ok;
}

export const EMPTY_PEERS: CollabPeer[] = [];

/** Workspace-relative path a tab is shared under in a collab room, or null for files outside it. */
export function sharedRelOf(t: { relativePath: string }): string | null {
  const rel = t.relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!rel || rel.startsWith('..') || /^[a-zA-Z]:/.test(rel)) return null;
  return rel;
}

export function getFileColorClass(_name: string): string {
  return 'text-zinc-400';
}
