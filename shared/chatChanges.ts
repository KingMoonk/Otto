import type { ChatMessage, ChatSession } from './types';

/**
 * Several windows and the `otto` command share one file of chats. Each of them holds its own copy, so
 * saving a whole copy erased whatever the others had added since. They send what they changed instead,
 * and the store puts that into the chats as they are now.
 */
export interface ChatPatch {
  id: string;
  /** Changed fields other than the messages. */
  set: Partial<Omit<ChatSession, 'id' | 'messages'>>;
  /** Fields that no longer have a value. */
  unset: string[];
  /** New or edited messages. */
  put: ChatMessage[];
  /** Ids of messages taken out (clear, rewind). */
  removed: string[];
}

export interface ChatChanges {
  added: ChatSession[];
  patched: ChatPatch[];
  deleted: string[];
}

/** Same value? Copies that crossed to another window are equal without being the same object. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function fieldsOf(s: ChatSession): Record<string, unknown> {
  const { id: _id, messages: _messages, ...fields } = s;
  void _id;
  void _messages;
  return fields;
}

function diffChat(before: ChatSession, after: ChatSession): ChatPatch | null {
  const was = fieldsOf(before);
  const now = fieldsOf(after);
  const set: Record<string, unknown> = {};
  const unset: string[] = [];
  for (const key of new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (same(was[key], now[key])) continue;
    if (now[key] === undefined) unset.push(key);
    else set[key] = now[key];
  }
  let put: ChatMessage[] = [];
  let removed: string[] = [];
  if (before.messages !== after.messages) {
    const old = new Map(before.messages.map((m) => [m.id, m]));
    const kept = new Set(after.messages.map((m) => m.id));
    put = after.messages.filter((m) => !same(old.get(m.id), m));
    removed = before.messages.filter((m) => !kept.has(m.id)).map((m) => m.id);
  }
  if (!Object.keys(set).length && !unset.length && !put.length && !removed.length) return null;
  return { id: after.id, set: set as ChatPatch['set'], unset, put, removed };
}

/** What has to change in `before` to get `after`, or null when nothing does. */
export function diffChats(before: ChatSession[], after: ChatSession[]): ChatChanges | null {
  if (before === after) return null;
  const old = new Map(before.map((s) => [s.id, s]));
  const kept = new Set(after.map((s) => s.id));
  const added: ChatSession[] = [];
  const patched: ChatPatch[] = [];
  for (const s of after) {
    const was = old.get(s.id);
    if (!was) added.push(s);
    else if (was !== s) {
      const patch = diffChat(was, s);
      if (patch) patched.push(patch);
    }
  }
  const deleted = before.filter((s) => !kept.has(s.id)).map((s) => s.id);
  return added.length || patched.length || deleted.length ? { added, patched, deleted } : null;
}

function patchChat(chat: ChatSession, patch: ChatPatch): ChatSession {
  const gone = new Set(patch.removed);
  const put = new Map(patch.put.filter((m) => !gone.has(m.id)).map((m) => [m.id, m]));
  const messages: ChatMessage[] = [];
  let changed = false;
  for (const m of chat.messages) {
    if (gone.has(m.id)) {
      changed = true;
      continue;
    }
    const next = put.get(m.id);
    put.delete(m.id);
    if (next && !same(m, next)) {
      messages.push(next);
      changed = true;
    } else messages.push(m);
  }
  if (put.size) {
    messages.push(...put.values());
    changed = true;
  }

  const fields = fieldsOf(chat);
  for (const [key, value] of Object.entries(patch.set)) {
    // The later of two times, so a chat used in two places does not look older than it is.
    const next = key === 'updatedAt' ? Math.max(Number(value) || 0, chat.updatedAt || 0) : value;
    if (same(fields[key], next)) continue;
    fields[key] = next;
    changed = true;
  }
  for (const key of patch.unset) {
    if (fields[key] === undefined) continue;
    delete fields[key];
    changed = true;
  }
  if (!changed) return chat;
  return { ...(fields as Omit<ChatSession, 'id' | 'messages'>), id: chat.id, messages };
}

/**
 * Puts changes into a list of chats. Applying the same changes twice gives the same list, and chats
 * that did not change stay the same objects. Changes to a chat that was deleted are left out.
 */
export function applyChats(chats: ChatSession[], changes: ChatChanges): ChatSession[] {
  const deleted = new Set(changes.deleted);
  const patches = new Map(changes.patched.map((p) => [p.id, p]));
  const known = new Set(chats.map((s) => s.id));
  // A chat that is already here (sent twice, or made in two places) is filled in, not replaced.
  for (const s of changes.added) {
    if (known.has(s.id)) {
      patches.set(s.id, { id: s.id, set: fieldsOf(s) as ChatPatch['set'], unset: [], put: s.messages, removed: [] });
    }
  }
  const next = chats
    .filter((s) => !deleted.has(s.id))
    .map((s) => {
      const patch = patches.get(s.id);
      return patch ? patchChat(s, patch) : s;
    });
  const added = changes.added.filter((s) => !known.has(s.id) && !deleted.has(s.id));
  if (!added.length && next.length === chats.length && next.every((s, i) => s === chats[i])) return chats;
  return [...added, ...next];
}

/** Changes from outside are checked before they reach the file. */
export function isChatChanges(v: unknown): v is ChatChanges {
  const c = v as ChatChanges | null;
  const chat = (s: ChatSession) => Boolean(s) && typeof s.id === 'string' && Array.isArray(s.messages);
  return (
    Boolean(c) &&
    Array.isArray(c!.added) &&
    c!.added.every(chat) &&
    Array.isArray(c!.deleted) &&
    Array.isArray(c!.patched) &&
    c!.patched.every(
      (p) =>
        Boolean(p) &&
        typeof p.id === 'string' &&
        Boolean(p.set) &&
        typeof p.set === 'object' &&
        Array.isArray(p.unset) &&
        Array.isArray(p.put) &&
        Array.isArray(p.removed)
    )
  );
}

/** One window's side of saving: remembers what it last saved and sends only what differs from that. */
export class ChatSaver {
  private saved: ChatSession[] = [];
  /** Changes that could not be written yet; they go out again with the next save or after a short wait. */
  private unsent: ChatChanges[] = [];
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private send: (changes: ChatChanges[]) => Promise<unknown>,
    private retryMs = 2000
  ) {}

  /** The chats as they were read from disk. */
  loaded(chats: ChatSession[]): void {
    this.saved = chats;
  }

  save(chats: ChatSession[]): Promise<void> {
    const changes = diffChats(this.saved, chats);
    this.saved = chats;
    return this.flush(changes ? [changes] : []);
  }

  /** Changes made in another window or in the terminal. Returns this window's chats with them in. */
  receive(changes: ChatChanges, chats: ChatSession[]): ChatSession[] {
    const inSync = this.saved === chats;
    this.saved = applyChats(this.saved, changes);
    return inSync ? this.saved : applyChats(chats, changes);
  }

  private async flush(fresh: ChatChanges[]): Promise<void> {
    const batch = [...this.unsent, ...fresh];
    if (!batch.length) return;
    this.unsent = [];
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    try {
      await this.send(batch);
    } catch (err) {
      this.unsent = [...batch, ...this.unsent];
      this.retry ??= setTimeout(() => {
        this.retry = null;
        void this.flush([]).catch(() => {});
      }, this.retryMs);
      throw err;
    }
  }
}
