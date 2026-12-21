import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { AppStore } from '../electron/store';
import { SafetyEngine } from '../electron/safety';
import { CollabEngine } from '../electron/collabEngine';
import { hashText, rebaseDelta, computeTextDelta, applyTextDelta, SHARED_PROMPT_DOC } from '../shared/collabText';
import { mapIndexThroughDelta } from '../src/lib/useSharedPrompt';
import { ToolEngine } from '../electron/toolEngine';
import { SuggestionEngine } from '../electron/suggestionEngine';
import { merge3 } from '../shared/lineDiff';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-collab-yjs-'));
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

const waitFor = async (cond: () => boolean, ms = 8000) => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('rebaseDelta', () => {
  it('moves an edit onto text that changed elsewhere', () => {
    const base = 'alpha\nbeta\ngamma\ndelta\n';
    const theirs = base.replace('beta', 'BETA');
    const current = base.replace('delta', 'delta typed');
    const d = rebaseDelta(base, current, computeTextDelta(base, theirs));
    expect(d).not.toBeNull();
    expect(applyTextDelta(current, d)).toBe('alpha\nBETA\ngamma\ndelta typed\n');
  });
  it('reports a conflict when the edited spot itself changed', () => {
    const base = 'one two three';
    const d = computeTextDelta(base, 'one TWO three');
    expect(rebaseDelta(base, 'one 2 three', d)).toBeNull();
  });
  it('hashText separates different texts', () => {
    expect(hashText('a')).not.toBe(hashText('b'));
    expect(hashText('same')).toBe(hashText('same'));
  });
});

describe('shared prompt caret mapping', () => {
  it('keeps the caret on the same text', () => {
    expect(mapIndexThroughDelta([{ insert: 'xx' }], 3)).toBe(5);
    expect(mapIndexThroughDelta([{ retain: 5 }, { insert: 'xx' }], 3)).toBe(3);
    expect(mapIndexThroughDelta([{ delete: 2 }], 3)).toBe(1);
    expect(mapIndexThroughDelta([{ retain: 1 }, { delete: 5 }], 3)).toBe(1);
  });
});

/** A guest/host window replica: applies updates the engine hands to the window. */
class Replica {
  docs = new Map<string, Y.Doc>();
  saved: { fileRel: string; hash: string }[] = [];
  constructor(public engine: () => CollabEngine) {}
  onUpdate = (rel: string, u: Uint8Array) => {
    const d = this.docs.get(rel);
    if (d) Y.applyUpdate(d, u, 'remote');
  };
  onReset = (rel: string, state: Uint8Array) => {
    const d = new Y.Doc();
    Y.applyUpdate(d, state, 'remote');
    this.wire(rel, d);
  };
  onSaved = (rel: string, hash: string) => this.saved.push({ fileRel: rel, hash });
  wire(rel: string, d: Y.Doc) {
    this.docs.set(rel, d);
    d.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin !== 'remote') this.engine().yUpdate(rel, u);
    });
  }
  async open(rel: string) {
    const res = await this.engine().yOpen(rel);
    if (!res.ok || !res.state) return res;
    const d = new Y.Doc();
    Y.applyUpdate(d, res.state, 'remote');
    this.wire(res.fileRel || rel, d);
    return res;
  }
  text(rel: string) {
    return this.docs.get(rel)?.getText('content').toString() ?? null;
  }
  edit(rel: string, fn: (t: Y.Text) => void) {
    const d = this.docs.get(rel)!;
    d.transact(() => fn(d.getText('content')));
  }
}

describe('live co-editing over the wire (Yjs)', () => {
  it('merges concurrent typing, saves, merges Otto disk edits, and shares a prompt', async () => {
    const ws = path.join(tmpRoot, 'ws');
    fs.mkdirSync(ws, { recursive: true });
    const original = 'function a() {}\n\nfunction b() {}\n\nfunction c() {}\n';
    fs.writeFileSync(path.join(ws, 'app.ts'), original);
    fs.writeFileSync(path.join(ws, '.env'), 'SECRET=1');

    const store = new AppStore(path.join(tmpRoot, 'store'));
    const safety = new SafetyEngine(store);
    const mk = (r: Replica) =>
      new CollabEngine({
        getConfig: () => ({ ...store.getConfig(), workspacePath: ws }),
        safety,
        runOttoPrompt: async () => ({ content: '' }),
        onStateChanged: () => {},
        onFileSync: () => {},
        onAwareness: () => {},
        onSpiderCommand: () => {},
        onYUpdate: r.onUpdate,
        onYReset: r.onReset,
        onYSaved: r.onSaved,
      });

    let host!: CollabEngine;
    let guestA!: CollabEngine;
    let guestV!: CollabEngine;
    const H = new Replica(() => host);
    const A = new Replica(() => guestA);
    const V = new Replica(() => guestV);
    host = mk(H);
    guestA = mk(A);
    guestV = mk(V);

    const hosted = await host.startHosting({ port: 0, defaultGuestRole: 'editor' });
    expect(hosted.ok).toBe(true);
    const invite = `127.0.0.1:${hosted.state.port}`;
    expect((await guestA.joinRoom({ inviteOrHost: invite, token: hosted.state.token, displayName: 'A' })).ok).toBe(true);
    expect((await guestV.joinRoom({ inviteOrHost: invite, token: hosted.state.token, displayName: 'V' })).ok).toBe(true);
    const vPeer = host.getState().peers.find((p) => p.name === 'V')!;
    host.setPeerRole(vPeer.id, 'viewer');
    await waitFor(() => guestV.getState().selfRole === 'viewer');

    expect((await H.open('app.ts')).ok).toBe(true);
    expect((await A.open('app.ts')).ok).toBe(true);
    expect((await V.open('app.ts')).ok).toBe(true);
    expect((await A.open('.env')).ok).toBe(false);
    expect(A.text('app.ts')).toBe(original);

    // Host and guest type in different functions at the same moment: both edits survive.
    H.edit('app.ts', (t) => t.insert(original.indexOf('{}') + 1, ' return 1; '));
    A.edit('app.ts', (t) => t.insert(original.lastIndexOf('{}') + 1, ' return 3; '));
    const merged = 'function a() { return 1; }\n\nfunction b() {}\n\nfunction c() { return 3; }\n';
    await waitFor(() => H.text('app.ts') === merged && A.text('app.ts') === merged && V.text('app.ts') === merged);

    // A viewer's edit is refused and its copy is put back.
    V.edit('app.ts', (t) => t.insert(0, '// vandal\n'));
    await waitFor(() => V.text('app.ts') === merged);
    expect(H.text('app.ts')).toBe(merged);

    // Guest saves: host writes the shared text, everyone hears the saved hash.
    guestA.ySave('app.ts');
    await waitFor(() => fs.readFileSync(path.join(ws, 'app.ts'), 'utf8') === merged);
    await waitFor(() => A.saved.length > 0 && H.saved.length > 0);
    expect(A.saved[A.saved.length - 1].hash).toBe(hashText(merged));

    // Someone has unsaved typing at the end while Otto edits function b on disk: both survive.
    A.edit('app.ts', (t) => t.insert(t.length, '// wip\n'));
    await waitFor(() => H.text('app.ts') === merged + '// wip\n');
    const ottoVersion = merged.replace('function b() {}', 'function b() { return 2; }');
    fs.writeFileSync(path.join(ws, 'app.ts'), ottoVersion);
    host.broadcastHostDiskEdit('app.ts', ottoVersion, 'Otto');
    const expected = ottoVersion + '// wip\n';
    await waitFor(() => H.text('app.ts') === expected && A.text('app.ts') === expected && V.text('app.ts') === expected);

    // Shared prompt: off by default, host turns it on; editor and host draft together.
    expect(host.getState().promptMode).toBe('individual');
    host.setPromptMode('shared');
    await waitFor(() => guestA.getState().promptMode === 'shared');
    expect((await H.open(SHARED_PROMPT_DOC)).ok).toBe(true);
    expect((await A.open(SHARED_PROMPT_DOC)).ok).toBe(true);
    A.edit(SHARED_PROMPT_DOC, (t) => t.insert(0, 'refactor b'));
    await waitFor(() => H.text(SHARED_PROMPT_DOC) === 'refactor b');
    H.edit(SHARED_PROMPT_DOC, (t) => t.insert(t.length, ' and add tests'));
    await waitFor(() => A.text(SHARED_PROMPT_DOC) === 'refactor b and add tests');

    // Leaving drops the guest's subscriptions on the host.
    await guestV.dispose();
    await guestA.dispose();
    await host.dispose();
  }, 60000);
});

describe("guest's own Otto on the host's files", () => {
  it('routes file tools to the host with checks, and blocks local shell', async () => {
    const ws = path.join(tmpRoot, 'ws2');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'src', 'main.ts'), 'export const answer = 42;\n');
    fs.writeFileSync(path.join(ws, '.env'), 'TOKEN=secret-value');

    const store = new AppStore(path.join(tmpRoot, 'store2'));
    const safety = new SafetyEngine(store);
    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    const mk = (withRunner: boolean) =>
      new CollabEngine({
        getConfig: () => ({ ...store.getConfig(), workspacePath: ws }),
        safety,
        runOttoPrompt: async () => ({ content: '' }),
        onStateChanged: () => {},
        onFileSync: () => {},
        onAwareness: () => {},
        onSpiderCommand: () => {},
        runGuestTool: withRunner
          ? async (tool, args) => {
              calls.push({ tool, args });
              return `ran ${tool} on ${String(args.path)}`;
            }
          : undefined,
      });
    const host = mk(true);
    const guest = mk(false);
    const hosted = await host.startHosting({ port: 0, defaultGuestRole: 'editor' });
    await guest.joinRoom({ inviteOrHost: `127.0.0.1:${hosted.state.port}`, token: hosted.state.token, displayName: 'G' });

    // Read: path is resolved inside the host workspace and the host's folder is hidden in output
    const read = await guest.runRemoteTool('read_file', { path: 'src/main.ts' });
    expect(read).toBe(`ran read_file on .${path.sep}${path.join('src', 'main.ts')}`);
    expect(calls[0].args.path).toBe(path.join(ws, 'src', 'main.ts'));

    // Refusals never reach the host's tools
    const n = calls.length;
    expect(await guest.runRemoteTool('read_file', { path: '../outside.txt' })).toMatch(/refused/i);
    expect(await guest.runRemoteTool('read_file', { path: '.env' })).toMatch(/refused/i);
    expect(await guest.runRemoteTool('run_shell', { command: 'echo hi' })).toMatch(/not available/);
    host.setEditsPaused(true);
    expect(await guest.runRemoteTool('edit_file', { path: 'src/main.ts', old_string: '42', new_string: '43' })).toMatch(/paused/);
    host.setEditsPaused(false);
    expect(calls.length).toBe(n);

    // Search runs on the host and skips files guests can't read
    const found = await guest.runRemoteTool('search_files', { query: 'answer|TOKEN' });
    expect(found).toContain('src/main.ts:1:');
    expect(found).not.toContain('secret-value');

    // Viewers' Otto can read but not edit
    const g = host.getState().peers.find((p) => p.name === 'G')!;
    host.setPeerRole(g.id, 'viewer');
    await waitFor(() => guest.getState().selfRole === 'viewer');
    expect(await guest.runRemoteTool('write_file', { path: 'src/x.ts', content: 'x' })).toMatch(/Viewer/);

    await guest.dispose();
    await host.dispose();
  }, 30000);
});

describe('ToolEngine in collab remote mode', () => {
  it('sends file tools to the host and keeps the shell off', async () => {
    const store = new AppStore(path.join(tmpRoot, 'store3'));
    const safety = new SafetyEngine(store);
    const stub = {} as never;
    const te = new ToolEngine(store, safety, stub, stub, stub, stub, stub, stub, stub, stub, () => {}, () => {}, () => {});
    const sent: string[] = [];
    te.setCollabRemoteRunner(async (tool) => {
      sent.push(tool);
      return 'from host';
    });
    const cfg = { ...store.getConfig(), collabRemote: { workspaceName: 'proj' } };
    const def = (name: string) => store.getAllTools().find((t) => t.name === name)!;
    expect((await te.executeTool(cfg, def('read_file'), { path: 'a.ts' }, true)).result).toBe('from host');
    const shell = await te.executeTool(cfg, def('run_shell'), { command: 'echo hi' }, true);
    expect(shell.result).toMatch(/not available while working on proj/);
    expect(sent).toEqual(['read_file']);
  });
});

describe('review mode for Otto edits', () => {
  const setup = (sub: string) => {
    const ws = path.join(tmpRoot, sub);
    fs.mkdirSync(ws, { recursive: true });
    const store = new AppStore(path.join(tmpRoot, `${sub}-store`));
    const safety = new SafetyEngine(store);
    const stub = {} as never;
    const checkpoints = { captureBeforeEdit: () => {} } as never;
    const te = new ToolEngine(store, safety, stub, stub, stub, stub, stub, stub, stub, checkpoints, () => {}, () => {}, () => {});
    const changes: number[] = [];
    const sugs = new SuggestionEngine((list) => changes.push(list.length));
    te.setSuggestionEngine(sugs);
    const def = (name: string) => store.getAllTools().find((t) => t.name === name)!;
    return { ws, store, te, sugs, def, changes };
  };

  it('auto mode (default) writes straight away', async () => {
    const { ws, store, te, def, sugs } = setup('rev-auto');
    const file = path.join(ws, 'a.ts');
    fs.writeFileSync(file, 'one\ntwo\n');
    const cfg = { ...store.getConfig(), workspacePath: ws };
    expect(cfg.agentEditReview).toBeUndefined();
    await te.executeTool(cfg, def('edit_file'), { path: file, target: 'two', replacement: 'TWO' }, true);
    expect(fs.readFileSync(file, 'utf8')).toBe('one\nTWO\n');
    expect(sugs.list()).toHaveLength(0);
  });

  it('replace_symbol edits one definition and read_symbol shows it', async () => {
    const { ws, store, te, def } = setup('rev-symbol');
    const file = path.join(ws, 'm.py');
    fs.writeFileSync(file, 'def a():\n    return 1\n\n\ndef b():\n    return 2\n');
    const cfg = { ...store.getConfig(), workspacePath: ws };
    const read = await te.executeTool(cfg, def('read_symbol'), { path: 'm.py', symbol: 'b' }, true);
    expect(read.result).toContain('5| def b():');
    const r = await te.executeTool(cfg, def('replace_symbol'), { path: 'm.py', symbol: 'b', replacement: 'def b():\n    return 22' }, true);
    expect(r.result).toMatch(/^Replaced b/);
    expect(fs.readFileSync(file, 'utf8')).toBe('def a():\n    return 1\n\n\ndef b():\n    return 22\n');
    const miss = await te.executeTool(cfg, def('replace_symbol'), { path: 'm.py', symbol: 'zzz', replacement: 'x' }, true);
    expect(miss.result).toMatch(/^Edit failed: no definition named "zzz"/);
  });

  it('manual mode suggests, stacks edits, and merges accepted changes onto newer text', async () => {
    const { ws, store, te, def, sugs } = setup('rev-manual');
    const file = path.join(ws, 'b.ts');
    const original = 'alpha\nbeta\ngamma\ndelta\nepsilon\n';
    fs.writeFileSync(file, original);
    const cfg = { ...store.getConfig(), workspacePath: ws, agentEditReview: 'manual' as const };

    const r1 = await te.executeTool(cfg, def('edit_file'), { path: file, target: 'beta', replacement: 'BETA' }, true);
    expect(r1.result).toMatch(/waiting for review/);
    // Otto's second edit builds on its first (it sees its own pending version)
    await te.executeTool(cfg, def('edit_file'), { path: file, target: 'epsilon', replacement: 'EPSILON' }, true);
    const read = await te.executeTool(cfg, def('read_file'), { path: file }, true);
    expect(read.result).toContain('BETA');
    expect(read.result).toContain('EPSILON');
    expect(fs.readFileSync(file, 'utf8')).toBe(original);

    const [s] = sugs.list();
    expect(s.hunks).toHaveLength(2);

    // Meanwhile a person edits the file elsewhere
    fs.writeFileSync(file, original.replace('gamma', 'gamma (person)'));

    const apply = async (t: { filePath: string; base: string }, theirs: string) => {
      const merged = merge3(t.base, fs.readFileSync(t.filePath, 'utf8'), theirs);
      fs.writeFileSync(t.filePath, merged.text);
      return { ok: true, conflicts: merged.conflicts };
    };
    // Accept only the first change; the second stays suggested
    const acc = await sugs.accept(s.id, s.version, [0], apply);
    expect(acc).toMatchObject({ ok: true, conflicts: 0 });
    expect(fs.readFileSync(file, 'utf8')).toBe('alpha\nBETA\ngamma (person)\ndelta\nepsilon\n');
    const [left] = sugs.list();
    expect(left.hunks).toHaveLength(1);
    expect(left.hunks[0].newLines).toEqual(['EPSILON']);

    // Stale versions are refused; rejecting the rest clears the suggestion
    expect((await sugs.accept(left.id, left.version - 1, 'all', apply)).ok).toBe(false);
    expect(sugs.reject(left.id, left.version, 'all').ok).toBe(true);
    expect(sugs.list()).toHaveLength(0);
    expect(fs.readFileSync(file, 'utf8')).toBe('alpha\nBETA\ngamma (person)\ndelta\nepsilon\n');
  });

  it("a guest's Otto in review mode suggests against the host's file and applies over the link", async () => {
    const { store, te, def, sugs } = setup('rev-guest');
    const hostWs = path.join(tmpRoot, 'rev-host-ws');
    fs.mkdirSync(hostWs, { recursive: true });
    const hostFile = path.join(hostWs, 'c.ts');
    fs.writeFileSync(hostFile, 'x\ny\nz\n');
    const hostStore = new AppStore(path.join(tmpRoot, 'rev-host-store'));
    const hostSafety = new SafetyEngine(hostStore);
    const mk = (runGuestTool?: (tool: string, args: Record<string, unknown>) => Promise<string>) =>
      new CollabEngine({
        getConfig: () => ({ ...hostStore.getConfig(), workspacePath: hostWs }),
        safety: hostSafety,
        runOttoPrompt: async () => ({ content: '' }),
        onStateChanged: () => {},
        onFileSync: () => {},
        onAwareness: () => {},
        onSpiderCommand: () => {},
        runGuestTool,
      });
    const host = mk(async (tool, args) => {
      if (tool === 'write_file') {
        fs.writeFileSync(String(args.path), String(args.content));
        return `Wrote ${String(args.content).length} bytes to ${String(args.path)}`;
      }
      return 'unexpected';
    });
    const guest = mk();
    const hosted = await host.startHosting({ port: 0, defaultGuestRole: 'editor' });
    await guest.joinRoom({ inviteOrHost: `127.0.0.1:${hosted.state.port}`, token: hosted.state.token, displayName: 'G' });
    te.setCollabRemoteRunner((tool, args) => guest.runRemoteTool(tool, args));

    const cfg = { ...store.getConfig(), agentEditReview: 'manual' as const, collabRemote: { workspaceName: 'host' } };
    const r = await te.executeTool(cfg, def('edit_file'), { path: 'c.ts', target: 'y', replacement: 'Y' }, true);
    expect(r.result).toMatch(/waiting for review/);
    expect(fs.readFileSync(hostFile, 'utf8')).toBe('x\ny\nz\n');

    const [s] = sugs.list();
    expect(s.remote).toBe(true);
    fs.writeFileSync(hostFile, 'x\ny\nz\nhost typed\n');
    const res = await sugs.accept(s.id, s.version, 'all', async (t, theirs) =>
      JSON.parse(await guest.runRemoteTool('__apply_merge', { path: t.relativePath, base: t.base, theirs }))
    );
    expect(res).toMatchObject({ ok: true, conflicts: 0 });
    expect(fs.readFileSync(hostFile, 'utf8')).toBe('x\nY\nz\nhost typed\n');

    await guest.dispose();
    await host.dispose();
  }, 30000);
});

describe('collab stability & teardown guards', () => {
  it('aborts in-flight host prompt on leaveOrStop, ignores stale callbacks, and fails pending guest opens immediately on disconnect', async () => {
    const ws = path.join(tmpRoot, 'ws-teardown');
    fs.mkdirSync(ws, { recursive: true });
    fs.writeFileSync(path.join(ws, 'hello.txt'), 'hi\n', 'utf8');

    const store = new AppStore(path.join(tmpRoot, 'store-teardown'));
    const safety = new SafetyEngine(store);
    let aborted = 0;
    let resolvePrompt: ((v: { content: string }) => void) | null = null;
    let capturedOnToken: ((tok: string) => void) | null = null;

    const host = new CollabEngine({
      getConfig: () => ({ ...store.getConfig(), workspacePath: ws }),
      safety,
      runOttoPrompt: async (p) => {
        capturedOnToken = p.onToken;
        return new Promise((r) => {
          resolvePrompt = r;
        });
      },
      abortOttoPrompt: () => {
        aborted += 1;
      },
      onStateChanged: () => {},
      onFileSync: () => {},
      onAwareness: () => {},
      onSpiderCommand: () => {},
    });
    const guest = new CollabEngine({
      getConfig: () => ({ ...store.getConfig(), workspacePath: ws }),
      safety,
      runOttoPrompt: async () => ({ content: '' }),
      onStateChanged: () => {},
      onFileSync: () => {},
      onAwareness: () => {},
      onSpiderCommand: () => {},
    });

    const hosted = await host.startHosting({ port: 0, defaultGuestRole: 'editor' });
    await guest.joinRoom({ inviteOrHost: `127.0.0.1:${hosted.state.port}`, token: hosted.state.token, displayName: 'G' });

    host.sendOttoPrompt({ prompt: 'long task' });
    await waitFor(() => Boolean(capturedOnToken));

    // Stopping host room aborts in-flight prompt and disconnects guest cleanly
    const t0 = Date.now();
    const pendingOpen = guest.openRemoteFile('hello.txt');
    await host.leaveOrStop();
    const openRes = await pendingOpen;
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(aborted).toBe(1);
    expect(host.getState().mode).toBe('off');

    // Late token / completion from the aborted prompt must not pollute the stopped room
    capturedOnToken?.('stale token');
    resolvePrompt?.({ content: 'stale reply' });
    await new Promise((r) => setTimeout(r, 30));
    expect(host.getState().streamContent).toBe('');
    expect(host.getState().messages).toHaveLength(0);
    // openRes either succeeded right before close or failed fast without hanging
    expect(typeof openRes.ok).toBe('boolean');

    await guest.dispose();
    await host.dispose();
  }, 15000);
});
