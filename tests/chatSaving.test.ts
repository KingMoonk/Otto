import { afterAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { AppStore } from '../electron/store';
import { withFileLock } from '../electron/chatFile';
import { applyChats, ChatSaver, diffChats, isChatChanges, type ChatChanges } from '../shared/chatChanges';
import type { ChatMessage, ChatSession } from '../shared/types';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-chats-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
const folder = () => path.join(root, `d${(n += 1)}`);
const msg = (id: string, content = id): ChatMessage => ({ id, role: 'user', content, timestamp: 1 });
const chat = (id: string, msgs: string[] = [], extra: Partial<ChatSession> = {}): ChatSession => ({
  id, title: id, createdAt: 1, updatedAt: 1, model: 'm', messages: msgs.map((m) => msg(m)), ...extra,
});
const say = (chats: ChatSession[], id: string, text: string) =>
  chats.map((s) => (s.id === id ? { ...s, messages: [...s.messages, msg(text)] } : s));
const ids = (chats: ChatSession[]) => chats.map((s) => s.id);
const texts = (chats: ChatSession[], id: string) => chats.find((s) => s.id === id)?.messages.map((m) => m.id);

/** An open window: its own copy of the chats, saving through the store of the app. */
function openWindow(store: AppStore) {
  const win = { chats: [] as ChatSession[], saver: new ChatSaver(async (c) => void store.applyChats(c), 5) };
  win.chats = store.getSessions();
  win.saver.loaded(win.chats);
  return {
    get chats() { return win.chats; },
    set: (next: ChatSession[]) => { win.chats = next; return win.saver.save(next); },
    receive: (c: ChatChanges) => { win.chats = win.saver.receive(c, win.chats); },
  };
}

describe('saving chats from several places', () => {
  it('keeps a chat made in the terminal when the app saves', async () => {
    const dir = folder();
    const app = new AppStore(dir);
    app.saveSessions([chat('app')]);
    const win = openWindow(app);
    app.chats.onChangedElsewhere = win.receive;
    const terminal = new AppStore(dir);
    terminal.applyChats([diffChats([], [chat('term', ['hi'])])!]);
    await win.set(win.chats.map((s) => ({ ...s, title: 'renamed' })));
    expect(ids(terminal.getSessions()).sort()).toEqual(['app', 'term']);
    expect(terminal.getSessions().find((s) => s.id === 'app')?.title).toBe('renamed');
    // and the open window shows it
    expect(ids(win.chats).sort()).toEqual(['app', 'term']);
  });

  it('keeps both messages when one chat goes on in two places', async () => {
    const dir = folder();
    const app = new AppStore(dir);
    app.saveSessions([chat('a', ['1'])]);
    const one = openWindow(app);
    const two = openWindow(new AppStore(dir));
    await one.set(say(one.chats, 'a', 'one'));
    await two.set(say(two.chats, 'a', 'two'));
    await one.set(say(one.chats, 'a', 'three'));
    expect(texts(app.getSessions(), 'a')).toEqual(['1', 'one', 'two', 'three']);
  });

  it('does not erase chats when a window could not load them', async () => {
    const app = new AppStore(folder());
    app.saveSessions([chat('old1', ['x']), chat('old2')]);
    const saver = new ChatSaver(async (c) => void app.applyChats(c));
    saver.loaded([]);
    await saver.save([chat('new', ['hello'])]);
    expect(ids(app.getSessions())).toEqual(['new', 'old1', 'old2']);
    expect(texts(app.getSessions(), 'old1')).toEqual(['x']);
  });

  it('still deletes, clears, rewinds and drops fields', async () => {
    const app = new AppStore(folder());
    app.saveSessions([chat('a', ['1', '2', '3']), chat('b', ['1']), chat('c', [], { gitWorktreeBranch: 'x' })]);
    const win = openWindow(app);
    await win.set(win.chats.filter((s) => s.id !== 'b'));
    await win.set(win.chats.map((s) => (s.id === 'a' ? { ...s, messages: s.messages.slice(0, 1) } : s)));
    await win.set(win.chats.map((s) => (s.id === 'c' ? { ...s, gitWorktreeBranch: undefined } : s)));
    expect(ids(app.getSessions())).toEqual(['a', 'c']);
    expect(texts(app.getSessions(), 'a')).toEqual(['1']);
    expect(app.getSessions()[1]).not.toHaveProperty('gitWorktreeBranch');
    // a late message for a deleted chat does not bring it back
    app.applyChats([{ added: [], deleted: [], patched: [{ id: 'b', set: {}, unset: [], put: [msg('late')], removed: [] }] }]);
    expect(ids(app.getSessions())).toEqual(['a', 'c']);
  });

  it('sends a save that failed again, in order, without waiting for the next one', async () => {
    const app = new AppStore(folder());
    app.saveSessions([chat('a')]);
    let broken = true;
    const saver = new ChatSaver(async (c) => {
      if (broken) throw new Error('disk busy');
      app.applyChats(c);
    }, 5);
    let chats = app.getSessions();
    saver.loaded(chats);
    for (const t of ['1', '2']) {
      chats = say(chats, 'a', t);
      await expect(saver.save(chats)).rejects.toThrow('disk busy');
    }
    broken = false;
    await vi.waitFor(() => expect(texts(app.getSessions(), 'a')).toEqual(['1', '2']));
  });

  it('sends only the new message, not the whole history', () => {
    const before = [chat('a', Array.from({ length: 500 }, (_, i) => `m${i}`)), chat('b')];
    const c = diffChats(before, say(before, 'a', 'new'))!;
    expect(c.patched).toHaveLength(1);
    expect(c.patched[0].put.map((m) => m.id)).toEqual(['new']);
    expect(diffChats(before, structuredClone(before))).toBeNull();
  });

  it('gives the same list when changes arrive twice, and leaves other chats untouched', () => {
    const before = [chat('a', ['1']), chat('b')];
    const c = diffChats(before, [chat('n', ['x']), ...say(before, 'a', '2')])!;
    const once = applyChats(before, c);
    expect(once.find((s) => s.id === 'b')).toBe(before[1]);
    expect(applyChats(once, structuredClone(c))).toBe(once);
  });

  it('refuses changes of the wrong shape', () => {
    expect(isChatChanges({ added: [], patched: [], deleted: [] })).toBe(true);
    for (const bad of [null, [], {}, { added: [{}], patched: [], deleted: [] }, { added: [], patched: [{ id: 'a' }], deleted: [] }]) {
      expect(isChatChanges(bad)).toBe(false);
    }
  });
});

describe('the chat file', () => {
  it('writes every chat again when the file is damaged or deleted while the app is open', async () => {
    for (const harm of [(f: string) => fs.writeFileSync(f, '\0\0\0\0'), (f: string) => fs.rmSync(f)]) {
      const dir = folder();
      const app = new AppStore(dir);
      app.saveSessions([chat('a', ['1']), chat('b')]);
      const win = openWindow(app);
      harm(path.join(dir, 'sessions.json'));
      await win.set(say(win.chats, 'a', '2'));
      const fresh = new AppStore(dir).getSessions();
      expect(ids(fresh)).toEqual(['a', 'b']);
      expect(texts(fresh, 'a')).toEqual(['1', '2']);
    }
  });

  it('never replaces chats it cannot read', () => {
    const dir = folder();
    // A folder in its place cannot be read as a file, like a file another program holds.
    fs.mkdirSync(path.join(dir, 'sessions.json'), { recursive: true });
    const app = new AppStore(dir);
    expect(() => app.getSessions()).toThrow();
    expect(() => app.applyChats([{ added: [chat('a')], patched: [], deleted: [] }])).toThrow();
    expect(fs.existsSync(path.join(dir, 'sessions.json.lock'))).toBe(false);
  });

  it('hands out copies, so changing one does not change what is stored', () => {
    const app = new AppStore(folder());
    app.saveSessions([chat('a', ['1'])]);
    app.getSessions()[0].messages.push(msg('stray'));
    expect(texts(app.getSessions(), 'a')).toEqual(['1']);
  });

  it('waits for another program to finish, and takes over a lock left behind', async () => {
    const dir = folder();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'sessions.json');
    fs.writeFileSync(`${file}.lock`, 'other');
    const other = new Worker(
      `const fs=require('fs');const{workerData:f,parentPort:p}=require('worker_threads');p.postMessage('up');
       setTimeout(()=>{fs.writeFileSync(f,'done');fs.unlinkSync(f+'.lock')},150)`,
      { eval: true, workerData: file }
    );
    await new Promise((r) => other.once('message', r));
    expect(withFileLock(file, () => fs.readFileSync(file, 'utf8'))).toBe('done');
    await other.terminate();

    fs.writeFileSync(`${file}.lock`, 'crashed');
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(`${file}.lock`, old, old);
    const start = Date.now();
    expect(withFileLock(file, () => 1)).toBe(1);
    expect(Date.now() - start).toBeLessThan(1000);
    expect(fs.existsSync(`${file}.lock`)).toBe(false);
  });
});
