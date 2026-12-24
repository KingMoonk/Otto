import fs from 'node:fs';
import type { ChatSession } from '../shared/types';
import { applyChats, diffChats, type ChatChanges } from '../shared/chatChanges';
import { sleepSync, writeJsonAtomic } from './store';

/** A lock this old was left behind by a program that stopped; a save takes far less. */
const STALE_LOCK_MS = 5000;
const LOCK_WAIT_MS = 7000;

/** Runs `fn` while no other Otto process (the app, or `otto` in a terminal) changes `filePath`. */
export function withFileLock<T>(filePath: string, fn: () => T): T {
  const lock = `${filePath}.lock`;
  const mine = `${process.pid}-${Date.now()}-${Math.random()}`;
  const giveUp = Date.now() + LOCK_WAIT_MS;
  let held = false;
  while (!held) {
    try {
      fs.writeFileSync(lock, mine, { flag: 'wx' });
      held = true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      // Windows answers EPERM/EBUSY while the other side is just deleting the lock.
      if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EBUSY') break;
      // Saving without the lock is better than losing the message.
      if (Date.now() > giveUp) break;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > STALE_LOCK_MS) fs.unlinkSync(lock);
      } catch {
        // released meanwhile
      }
      sleepSync(5);
    }
  }
  try {
    return fn();
  } finally {
    if (held) {
      try {
        if (fs.readFileSync(lock, 'utf8') === mine) fs.unlinkSync(lock);
      } catch {
        // taken over, or removed with the folder
      }
    }
  }
}

type ReadResult = { state: 'ok'; chats: ChatSession[] } | { state: 'missing' | 'broken' };

/**
 * The file with all chats. Everything that changes it goes through `apply`, which reads what is there
 * now, puts the changes in and writes it back, all under a lock.
 */
export class ChatFile {
  /** What the file held when this process last read or wrote it. */
  private known: { key: string; chats: ChatSession[] } | null = null;
  /** Called with what another process changed. */
  onChangedElsewhere: ((changes: ChatChanges) => void) | null = null;

  constructor(private filePath: string) {}

  /** The chats as they are now. The caller gets its own copy. */
  read(): ChatSession[] {
    try {
      return structuredClone(this.current());
    } catch (err) {
      if (this.known) return structuredClone(this.known.chats);
      throw err;
    }
  }

  apply(batches: ChatChanges[]): ChatSession[] {
    return withFileLock(this.filePath, () => {
      const before = this.current();
      const after = structuredClone(batches).reduce(applyChats, before);
      // A lost or damaged file is written again even when these changes alone would not alter it.
      if (after !== before || this.key() !== this.known?.key) this.write(after);
      return after;
    });
  }

  replace(chats: ChatSession[]): void {
    withFileLock(this.filePath, () => this.write(structuredClone(chats)));
  }

  /** Looks for changes by another process; a glance at the file's date when there are none. */
  check(): void {
    this.current();
  }

  forget(): void {
    this.known = null;
  }

  private key(): string {
    try {
      const st = fs.statSync(this.filePath);
      return `${st.mtimeMs}:${st.size}:${st.ino}`;
    } catch {
      return 'missing';
    }
  }

  private write(chats: ChatSession[]): void {
    // Compact JSON: chats carry base64 images and long transcripts; pretty-printing bloats every save.
    writeJsonAtomic(this.filePath, chats, false, true);
    this.known = { key: this.key(), chats };
  }

  private current(): ChatSession[] {
    const key = this.key();
    if (this.known?.key === key) return this.known.chats;
    const res = this.readFile();
    // Gone or damaged while running: what this process knows is the best copy left.
    if (res.state !== 'ok') return this.known?.chats ?? [];
    const before = this.known?.chats;
    this.known = { key, chats: res.chats };
    const changes = before && diffChats(before, res.chats);
    if (changes) this.onChangedElsewhere?.(changes);
    return res.chats;
  }

  private readFile(): ReadResult {
    let raw = '';
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      if (attempt) sleepSync(20 * attempt);
      try {
        raw = fs.readFileSync(this.filePath, 'utf8');
        lastErr = null;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'missing' };
        lastErr = err;
        continue;
      }
      if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
      if (!raw.trim()) continue;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (!Array.isArray(parsed)) break;
        const chats = parsed.filter((s) => s && typeof s === 'object' && typeof s.id === 'string');
        return { state: 'ok', chats: chats.map((s) => (Array.isArray(s.messages) ? s : { ...s, messages: [] })) };
      } catch {
        // Half written by a fallback save: look again before calling it damaged.
      }
    }
    // Not readable at all (another program holds it): an empty list here would be saved over every chat.
    if (lastErr) throw lastErr;
    if (raw.trim()) {
      try {
        fs.copyFileSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
      } catch {
        // ignore
      }
    }
    return { state: 'broken' };
  }
}
