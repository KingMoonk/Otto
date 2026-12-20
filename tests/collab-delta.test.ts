import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AppStore } from '../electron/store';
import { SafetyEngine } from '../electron/safety';
import { applyTextDelta, CollabEngine, computeTextDelta } from '../electron/collabEngine';
import type { CollabFileSyncEvent } from '../shared/types';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-collab-delta-'));
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

const waitFor = async (cond: () => boolean, ms = 8000) => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('collab text deltas', () => {
  it('round-trips typing, deleting, pasting and replacing', () => {
    const cases: [string, string][] = [
      ['hello world', 'hello brave world'],
      ['hello world', 'hello'],
      ['', 'all new'],
      ['abc', ''],
      ['aaaa', 'aaaaa'],
      ['line1\nline2\n', 'line1\nLINE2\nline3\n'],
      ['same', 'same'],
    ];
    for (const [a, b] of cases) {
      const d = computeTextDelta(a, b);
      expect(applyTextDelta(a, d)).toBe(b);
    }
    expect(computeTextDelta('x'.repeat(100000), 'x'.repeat(50000) + 'Y' + 'x'.repeat(50000)).insert).toBe('Y');
  });

  it('rejects deltas that do not fit', () => {
    expect(applyTextDelta('abc', { from: 2, to: 9, insert: '' })).toBeNull();
    expect(applyTextDelta('abc', { from: -1, to: 1, insert: '' })).toBeNull();
    expect(applyTextDelta('abc', { from: 2, to: 1, insert: '' })).toBeNull();
    expect(applyTextDelta('abc', null)).toBeNull();
    expect(applyTextDelta('abc', { from: 1.5, to: 2, insert: '' })).toBeNull();
  });
});

describe('collab large files over the wire', () => {
  it('opens a 3MB file, syncs small deltas both ways, and recovers from a conflict', async () => {
    const ws = path.join(tmpRoot, 'ws');
    fs.mkdirSync(ws, { recursive: true });
    const big = Array.from({ length: 60000 }, (_, i) => `const line${i} = ${i}; // padding padding padding\n`).join('');
    expect(big.length).toBeGreaterThan(3_000_000);
    fs.writeFileSync(path.join(ws, 'big.ts'), big);
    fs.writeFileSync(path.join(ws, 'blob.bin'), Buffer.from([1, 2, 0, 3]));
    fs.writeFileSync(path.join(ws, 'huge.txt'), Buffer.alloc(9 * 1024 * 1024, 97));

    const store = new AppStore(path.join(tmpRoot, 'store'));
    const safety = new SafetyEngine(store);
    const mk = (onFileSync: (ev: CollabFileSyncEvent) => void) =>
      new CollabEngine({
        getConfig: () => ({ ...store.getConfig(), workspacePath: ws }),
        safety,
        runOttoPrompt: async () => ({ content: '' }),
        onStateChanged: () => {},
        onFileSync,
        onAwareness: () => {},
        onSpiderCommand: () => {},
      });

    let hostSeen = '';
    const aSeen: string[] = [];
    const bSeen: string[] = [];
    const host = mk((ev) => (hostSeen = ev.content));
    const guestA = mk((ev) => aSeen.push(ev.content));
    const guestB = mk((ev) => bSeen.push(ev.content));

    const hosted = await host.startHosting({ port: 0, defaultGuestRole: 'codriver' });
    expect(hosted.ok).toBe(true);
    const invite = `127.0.0.1:${hosted.state.port}`;
    expect((await guestA.joinRoom({ inviteOrHost: invite, token: hosted.state.token, displayName: 'A' })).ok).toBe(true);
    expect((await guestB.joinRoom({ inviteOrHost: invite, token: hosted.state.token, displayName: 'B' })).ok).toBe(true);

    const openA = await guestA.openRemoteFile('big.ts');
    const openB = await guestB.openRemoteFile('big.ts');
    expect(openA.ok).toBe(true);
    expect(openA.content).toBe(big);
    expect(openB.ok).toBe(true);

    expect((await guestA.openRemoteFile('blob.bin')).error).toMatch(/Binary/);
    expect((await guestA.openRemoteFile('huge.txt')).error).toMatch(/too large/);

    // A types in the middle of the 3MB file: host and B both end up with the exact text.
    const edited = big.replace('const line30000 = 30000;', 'const line30000 = 42;');
    guestA.sendFileEdit('big.ts', edited);
    await waitFor(() => hostSeen === edited && bSeen[bSeen.length - 1] === edited);

    // Host (or Otto) edits: guests apply the delta.
    const edited2 = edited + '// host appended\n';
    host.sendFileEdit('big.ts', edited2);
    await waitFor(() => aSeen[aSeen.length - 1] === edited2 && bSeen[bSeen.length - 1] === edited2);

    // Conflict: A and B both edit from the same revision at once. One edit wins (no merge yet);
    // what matters is that nobody is left on divergent text.
    guestA.sendFileEdit('big.ts', edited2.replace('line5 = 5', 'line5 = 555'));
    guestB.sendFileEdit('big.ts', edited2.replace('line7 = 7', 'line7 = 777'));
    await waitFor(() => hostSeen !== edited2);
    await new Promise((r) => setTimeout(r, 300));
    // Host is the source of truth; at minimum the guests must not be left on divergent text
    // after a further edit round-trips.
    const settled = hostSeen + '// settle\n';
    host.sendFileEdit('big.ts', settled);
    await waitFor(
      () => aSeen[aSeen.length - 1] === settled && bSeen[bSeen.length - 1] === settled
    );

    await guestA.dispose();
    await guestB.dispose();
    await host.dispose();
  }, 60000);
});
