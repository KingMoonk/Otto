/**
 * Renderer side of live co-editing: one Yjs doc per shared file (and the shared prompt). The host's
 * main process holds the authoritative copy; this window keeps a replica, sends its own edits up
 * and applies everyone else's. CodeMirror binds to `text` through y-codemirror.next.
 */
import * as Y from 'yjs';
import { getApi } from './ipc';

export interface CollabDocEntry {
  /** Canonical workspace-relative path as the host knows it. */
  rel: string;
  doc: Y.Doc;
  text: Y.Text;
  undo: Y.UndoManager;
}

/** Origin for updates that came from the host, so they are not echoed back. */
const REMOTE = Symbol('collab-remote');

const keyOf = (rel: string) => rel.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();

const docs = new Map<string, CollabDocEntry>();
const opening = new Map<string, Promise<CollabDocEntry | null>>();
const listeners = new Set<() => void>();
let epoch = 0;
let wired = false;
let unsubs: Array<() => void> = [];

function bump(): void {
  epoch++;
  for (const l of Array.from(listeners)) l();
}

function makeEntry(rel: string, state: Uint8Array): CollabDocEntry {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state, REMOTE);
  const text = doc.getText('content');
  const undo = new Y.UndoManager(text);
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin === REMOTE) return;
    getApi().collabYUpdate(rel, update);
  });
  return { rel, doc, text, undo };
}

function wire(): void {
  if (wired) return;
  wired = true;
  const api = getApi();
  unsubs = [
    api.onCollabYUpdate(({ fileRel, update }) => {
      const entry = docs.get(keyOf(fileRel));
      if (!entry) return;
      try {
        Y.applyUpdate(entry.doc, update, REMOTE);
      } catch {
        // A broken update leaves this replica unknown: drop it so the next open reloads it.
        closeCollabDoc(fileRel);
      }
    }),
    api.onCollabYReset(({ fileRel, state }) => {
      const key = keyOf(fileRel);
      const old = docs.get(key);
      if (!old) return;
      docs.set(key, makeEntry(old.rel, state));
      old.undo.destroy();
      old.doc.destroy();
      bump();
    }),
  ];
}

/** Current epoch: changes whenever a doc is replaced, so editors rebind. */
export function getCollabDocsEpoch(): number {
  return epoch;
}

export function subscribeCollabDocs(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getCollabDoc(rel: string): CollabDocEntry | undefined {
  return docs.get(keyOf(rel));
}

/** Opens (or returns) the shared doc for a file; null with an error message when it can't be shared. */
export async function openCollabDoc(rel: string): Promise<{ entry: CollabDocEntry | null; error?: string }> {
  wire();
  const key = keyOf(rel);
  const have = docs.get(key);
  if (have) return { entry: have };
  let error: string | undefined;
  let pending = opening.get(key);
  if (!pending) {
    pending = getApi()
      .collabYOpen(rel)
      .then((res) => {
        if (!res.ok || !res.state) {
          error = res.error || 'Could not open shared file';
          return null;
        }
        const entry = makeEntry(res.fileRel || rel, res.state);
        docs.set(key, entry);
        bump();
        return entry;
      })
      .catch((err: unknown) => {
        error = err instanceof Error ? err.message : String(err);
        return null;
      })
      .finally(() => opening.delete(key));
    opening.set(key, pending);
  }
  const entry = await pending;
  return entry ? { entry } : { entry: null, error: error || 'Could not open shared file' };
}

export function closeCollabDoc(rel: string): void {
  const key = keyOf(rel);
  const entry = docs.get(key);
  if (!entry) return;
  docs.delete(key);
  getApi().collabYClose(entry.rel);
  entry.undo.destroy();
  entry.doc.destroy();
  bump();
}

/** Leaving the room: drop every replica (the host forgets our subscriptions on disconnect). */
export function closeAllCollabDocs(): void {
  if (docs.size === 0) return;
  for (const entry of docs.values()) {
    entry.undo.destroy();
    entry.doc.destroy();
  }
  docs.clear();
  bump();
}

/** Replaces a doc's whole text with `next` as one minimal edit (used to share an unsaved buffer). */
export function setCollabText(entry: CollabDocEntry, next: string): void {
  const cur = entry.text.toString();
  if (cur === next) return;
  let start = 0;
  const max = Math.min(cur.length, next.length);
  while (start < max && cur.charCodeAt(start) === next.charCodeAt(start)) start++;
  let endCur = cur.length;
  let endNext = next.length;
  while (endCur > start && endNext > start && cur.charCodeAt(endCur - 1) === next.charCodeAt(endNext - 1)) {
    endCur--;
    endNext--;
  }
  entry.doc.transact(() => {
    if (endCur > start) entry.text.delete(start, endCur - start);
    if (endNext > start) entry.text.insert(start, next.slice(start, endNext));
  });
}

/** For tests only. */
export function resetCollabDocsForTest(): void {
  for (const u of unsubs) u();
  unsubs = [];
  wired = false;
  docs.clear();
  opening.clear();
  listeners.clear();
  epoch = 0;
}
