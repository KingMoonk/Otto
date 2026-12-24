import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { AppStore } from '../electron/store';
import { SafetyEngine } from '../electron/safety';
import { CollabEngine } from '../electron/collabEngine';
import { ToolEngine } from '../electron/toolEngine';
import { AgentRunner } from '../electron/agentRunner';
import type { CollabRoomState, SafetyAuditEntry } from '../shared/types';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-track3-'));
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

const waitFor = async (cond: () => boolean, ms = 5000) => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 15));
  }
};

describe('Track 3: CollabEngine lightweight cursors, coalesced stream, and WS keepalive', () => {
  it('broadcasts peer_cursor instead of full room_state and updates peer cursors both ways', async () => {
    const wsDir = path.join(tmpRoot, 'collab-ws');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'app.ts'), 'export const x = 1;\n');

    const store = new AppStore(path.join(tmpRoot, 'collab-store'));
    const safety = new SafetyEngine(store);
    const hostStates: CollabRoomState[] = [];
    const guestStates: CollabRoomState[] = [];

    const mk = (sink: CollabRoomState[]) =>
      new CollabEngine({
        getConfig: () => ({ ...store.getConfig(), workspacePath: wsDir }),
        safety,
        runOttoPrompt: async () => ({ content: '' }),
        onStateChanged: (st) => sink.push(st),
        onFileSync: () => {},
        onAwareness: () => {},
        onSpiderCommand: () => {},
        pingIntervalMs: 0,
      });

    const host = mk(hostStates);
    const guest = mk(guestStates);
    const hosted = await host.startHosting({ port: 0, defaultGuestRole: 'editor', displayName: 'Host' });
    expect(hosted.ok).toBe(true);

    // Spy guest receives raw wire frames so we can assert cursor moves do NOT trigger full room_state broadcasts.
    const spyFrames: Array<{ type: string; [k: string]: unknown }> = [];
    const spyWs = new WebSocket(`ws://127.0.0.1:${hosted.state.port}`);
    let spyWelcomed = false;
    spyWs.on('open', () => {
      spyWs.send(JSON.stringify({ type: 'hello', token: hosted.state.token, name: 'Spy' }));
    });
    spyWs.on('message', (buf) => {
      const parsed = JSON.parse(buf.toString('utf8')) as { type: string };
      if (parsed.type === 'welcome') spyWelcomed = true;
      spyFrames.push(parsed);
    });
    await waitFor(() => spyWelcomed);

    const joined = await guest.joinRoom({
      inviteOrHost: `127.0.0.1:${hosted.state.port}`,
      token: hosted.state.token,
      displayName: 'Guest',
    });
    expect(joined.ok).toBe(true);
    await waitFor(
      () =>
        host.getState().peers.length === 3 &&
        spyFrames.some(
          (f) => f.type === 'room_state' && Array.isArray((f.state as CollabRoomState | undefined)?.peers) && (f.state as CollabRoomState).peers.length === 3
        )
    );

    const frameStart = spyFrames.length;
    host.sendCursorUpdate({ fileRel: 'app.ts', line: 12, col: 4, selStartLine: 12, selStartCol: 1, selEndLine: 12, selEndCol: 4 });
    guest.sendCursorUpdate({ fileRel: 'app.ts', line: 27, col: 9 });

    await waitFor(() => {
      const peerHost = guest.getState().peers.find((p) => p.role === 'host');
      const peerGuest = host.getState().peers.find((p) => p.name === 'Guest');
      return peerHost?.cursorLine === 12 && peerHost?.activeFileRel === 'app.ts' && peerGuest?.cursorLine === 27 && peerGuest?.cursorCol === 9;
    });

    const newFrames = spyFrames.slice(frameStart);
    expect(newFrames.some((f) => f.type === 'peer_cursor')).toBe(true);
    expect(newFrames.some((f) => f.type === 'room_state')).toBe(false);

    // Allow scheduled state emit to flush on host & guest
    await waitFor(() => {
      const lastGuest = guestStates[guestStates.length - 1];
      const hostPeer = lastGuest?.peers.find((p) => p.role === 'host');
      return hostPeer?.cursorLine === 12 && hostPeer?.cursorCol === 4;
    });

    spyWs.close();
    await guest.dispose();
    await host.dispose();
  });

  it('coalesces rapid streaming token emissions and caps host streamContent at 200k chars', async () => {
    const wsDir = path.join(tmpRoot, 'stream-ws');
    fs.mkdirSync(wsDir, { recursive: true });
    const store = new AppStore(path.join(tmpRoot, 'stream-store'));
    const safety = new SafetyEngine(store);

    let hostEmitCount = 0;
    let guestEmitCount = 0;
    let peakHostStreamLen = 0;

    const host = new CollabEngine({
      getConfig: () => ({ ...store.getConfig(), workspacePath: wsDir }),
      safety,
      runOttoPrompt: async (params) => {
        // Burst 60 tokens synchronously (exceeding 200k total to verify host cap too)
        for (let i = 0; i < 60; i++) {
          params.onToken('a'.repeat(4000));
          params.onThinking('t');
        }
        peakHostStreamLen = host.getState().streamContent.length;
        await new Promise((r) => setTimeout(r, 15));
        return { content: 'final reply', thinking: 'done', model: 'test-model' };
      },
      onStateChanged: () => {
        hostEmitCount++;
      },
      onFileSync: () => {},
      onAwareness: () => {},
      onSpiderCommand: () => {},
      pingIntervalMs: 0,
    });
    const guest = new CollabEngine({
      getConfig: () => ({ ...store.getConfig(), workspacePath: wsDir }),
      safety,
      runOttoPrompt: async () => ({ content: '' }),
      onStateChanged: () => {
        guestEmitCount++;
      },
      onFileSync: () => {},
      onAwareness: () => {},
      onSpiderCommand: () => {},
      pingIntervalMs: 0,
    });

    const hosted = await host.startHosting({ port: 0, defaultGuestRole: 'codriver' });
    expect(hosted.ok).toBe(true);
    const joined = await guest.joinRoom({
      inviteOrHost: `127.0.0.1:${hosted.state.port}`,
      token: hosted.state.token,
      displayName: 'CoDriver',
    });
    expect(joined.ok).toBe(true);

    hostEmitCount = 0;
    guestEmitCount = 0;
    host.sendOttoPrompt({ prompt: 'stream test' });

    await waitFor(() =>
      guest.getState().messages.some((m) => m.kind === 'otto_reply' && m.content === 'final reply')
    );

    expect(peakHostStreamLen).toBe(200_000);
    // 120 token/thinking callbacks should coalesce well below 20 emissions instead of firing 120+ times
    expect(hostEmitCount).toBeLessThan(20);
    expect(guestEmitCount).toBeLessThan(20);

    await guest.dispose();
    await host.dispose();
  });

  it('evicts a dead peer that stops responding to WebSocket pings', async () => {
    const wsDir = path.join(tmpRoot, 'ping-ws');
    fs.mkdirSync(wsDir, { recursive: true });
    const store = new AppStore(path.join(tmpRoot, 'ping-store'));
    const safety = new SafetyEngine(store);

    const host = new CollabEngine({
      getConfig: () => ({ ...store.getConfig(), workspacePath: wsDir }),
      safety,
      runOttoPrompt: async () => ({ content: '' }),
      onStateChanged: () => {},
      onFileSync: () => {},
      onAwareness: () => {},
      onSpiderCommand: () => {},
      pingIntervalMs: 70,
    });

    const hosted = await host.startHosting({ port: 0, defaultGuestRole: 'editor' });
    expect(hosted.ok).toBe(true);

    // Connect a silent socket that does NOT auto-reply to ping frames
    const silent = new WebSocket(`ws://127.0.0.1:${hosted.state.port}`, { autoPong: false });
    silent.on('open', () => {
      silent.send(JSON.stringify({ type: 'hello', token: hosted.state.token, name: 'SilentPeer' }));
    });
    await waitFor(() => host.getState().peers.some((p) => p.name === 'SilentPeer'));

    // After 2 heartbeat ticks (~140ms) with no pong, host terminates and removes SilentPeer
    await waitFor(() => !host.getState().peers.some((p) => p.name === 'SilentPeer'), 3000);

    silent.terminate();
    await host.dispose();
  });
});

describe('Track 3: AppStore cached compact audit log', () => {
  const mkEntry = (id: string): SafetyAuditEntry => ({
    id,
    timestamp: Date.now(),
    toolName: 'read_file',
    decision: 'allow',
    reason: 'allowed',
    argsPreview: '{"path":"a.ts"}',
  });

  it('caches audit logs, writes compact JSON, resists caller mutation, and refreshes on external write', () => {
    const dir = path.join(tmpRoot, 'audit-store');
    const store = new AppStore(dir);

    store.appendAudit(mkEntry('e1'));
    store.appendAudit(mkEntry('e2'));

    const auditPath = path.join(dir, 'safety-audit.json');
    const raw = fs.readFileSync(auditPath, 'utf8');
    expect(raw.includes('\n  ')).toBe(false);

    const firstRead = store.getAuditLogs();
    expect(firstRead.map((e) => e.id)).toEqual(['e2', 'e1']);

    // Mutating returned objects must not poison the in-memory cache
    firstRead[0].reason = 'tampered';
    expect(store.getAuditLogs()[0].reason).toBe('allowed');

    // External update on disk invalidates the mtime/size cache automatically
    const external = [mkEntry('ext-1'), mkEntry('ext-2'), mkEntry('ext-3')];
    fs.writeFileSync(auditPath, JSON.stringify(external), 'utf8');
    expect(store.getAuditLogs().map((e) => e.id)).toEqual(['ext-1', 'ext-2', 'ext-3']);

    // Clear resets both disk and cache
    store.clearAuditLogs();
    expect(store.getAuditLogs()).toEqual([]);
  });
});

describe('Track 3: ToolEngine monotonic set_timer IDs', () => {
  it('assigns distinct IDs when multiple timers are created in the same millisecond', async () => {
    const ws = path.join(tmpRoot, 'timer-ws');
    fs.mkdirSync(ws, { recursive: true });
    const store = new AppStore(path.join(tmpRoot, 'timer-store'));
    const stub = {} as never;
    const te = new ToolEngine(
      store,
      new SafetyEngine(store),
      stub,
      stub,
      stub,
      stub,
      stub,
      stub,
      stub,
      stub,
      () => {},
      () => {},
      () => {}
    );
    const cfg = { ...store.getConfig(), workspacePath: ws };
    const def = store.getAllTools().find((t) => t.name === 'set_timer')!;

    const spy = vi.spyOn(Date, 'now').mockReturnValue(1_750_000_000_000);
    try {
      for (let i = 0; i < 5; i++) {
        await te.executeTool(cfg, def, { label: `T${i}`, seconds: 120 }, true);
      }
      const timers = te.listTimers();
      expect(timers).toHaveLength(5);
      const ids = new Set(timers.map((t) => t.id));
      expect(ids.size).toBe(5);
    } finally {
      spy.mockRestore();
      te.clearAllTimers();
    }
    expect(te.listTimers()).toHaveLength(0);
  });
});

describe('Track 3: AgentRunner.waitForIdle', () => {
  it('resolves immediately when idle, waits while busy, and cancels cleanly via AbortSignal', async () => {
    const stub = {} as never;
    const runner = new AgentRunner(stub, stub, stub, stub, stub, stub, stub, stub, stub, stub);

    expect(await runner.waitForIdle()).toBe(true);

    // Drive the real runTurn() finally block via a controlled runTurnInner stub
    let finishTurn!: (msg: { id: string; role: 'assistant'; content: string; timestamp: number }) => void;
    const innerSpy = vi.spyOn(runner as unknown as { runTurnInner: () => Promise<unknown> }, 'runTurnInner').mockImplementation(
      () =>
        new Promise((resolve) => {
          finishTurn = resolve;
        })
    );
    try {
      const turnPromise = runner.runTurn({
        config: {} as never,
        history: [],
        userPrompt: 'hello',
        callbacks: {
          onToken: () => {},
          onThinking: () => {},
          onToolUpdate: () => {},
          onGraphContext: () => {},
          onStatus: () => {},
        },
      });
      expect(runner.isBusy()).toBe(true);

      // Aborted wait resolves false without disturbing other waiters or the active turn
      const abortCtrl = new AbortController();
      const cancelledWait = runner.waitForIdle(abortCtrl.signal);
      const normalWait = runner.waitForIdle();
      abortCtrl.abort();
      expect(await cancelledWait).toBe(false);
      expect(runner.isBusy()).toBe(true);

      // Completing runTurn wakes the remaining waiter
      finishTurn({ id: 'm1', role: 'assistant', content: 'ok', timestamp: Date.now() });
      await turnPromise;
      expect(await normalWait).toBe(true);
      expect(runner.isBusy()).toBe(false);
    } finally {
      innerSpy.mockRestore();
    }
  });
});
