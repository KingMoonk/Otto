import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BoardStore, extractMentions, normalizeBoardName } from '../electron/agentBoards';
import { AgentComms, loadAttachments, MAX_PEER_HOPS } from '../electron/agentComms';
import type { RabbitManager } from '../electron/rabbitManager';
import type { AgentConfig } from '../shared/types';
import { dropUnknownPanels } from '../shared/defaults';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'otto-comms-'));
const config = { assistantName: 'Otto', assistantNickname: 'Otto', workspacePath: '.' } as AgentConfig;

/** A stand-in Ottobot manager that records deliveries. */
function fakeRabbits() {
  const bots = [
    { id: 'rabbit-a', name: 'Cotton', role: 'tester', status: 'idle' },
    { id: 'rabbit-b', name: 'Scout', role: 'reader', status: 'idle' },
  ];
  const peer: { to: string; text: string; wake: boolean; hop: number; boardName?: string }[] = [];
  const lead: { from: string; text: string }[] = [];
  const rm = {
    list: () => bots,
    get: (q: string) => bots.find((b) => b.id === q.toLowerCase() || b.name.toLowerCase() === q.toLowerCase()),
    deliverToLead: (from: { id: string }, text: string) => lead.push({ from: from.id, text }),
    deliverPeerMessage: (_c: AgentConfig, id: string, m: { text: string; wake: boolean; hop: number; boardName?: string }) => {
      peer.push({ to: id, text: m.text, wake: m.wake, hop: m.hop, boardName: m.boardName });
      return `delivered to ${id}`;
    },
  };
  return { rm: rm as unknown as RabbitManager, peer, lead };
}

const caller = (id: string, name: string, hop = 0) => ({ id, name, hop, roots: [], recentMedia: [], isLead: id === 'otto' });

describe('board names and mentions', () => {
  it('normalizes names', () => {
    expect(normalizeBoardName('#Front End!')).toBe('front-end');
    expect(normalizeBoardName('  ')).toBe('');
  });
  it('finds mentions by name or id, and @all', () => {
    const c = [
      { id: 'otto', name: 'Otto' },
      { id: 'rabbit-a', name: 'Cotton' },
    ];
    expect(extractMentions('hey @cotton, check this', c)).toEqual(['rabbit-a']);
    expect(extractMentions('@otto and @rabbit-a.', c)).toEqual(['otto', 'rabbit-a']);
    expect(extractMentions('@all look', c)).toEqual(['otto', 'rabbit-a']);
    expect(extractMentions('email me@x', c)).toEqual([]);
  });
});

describe('BoardStore', () => {
  it('joins, posts, digests unread posts once, and leaves', () => {
    const store = new BoardStore(tmp());
    const { board } = store.create({ name: 'frontend', topic: 'UI work', createdBy: 'user' });
    expect(board?.name).toBe('frontend');
    store.join('frontend', 'rabbit-a', 'Cotton');
    store.post({ board: 'frontend', authorId: 'rabbit-a', authorName: 'Cotton', text: 'my own post' });
    expect(store.takeUnreadDigest('rabbit-a').count).toBe(0);
    store.post({ board: '#frontend', authorId: 'otto', authorName: 'Otto', text: 'button is fixed' });
    const d = store.takeUnreadDigest('rabbit-a');
    expect(d.count).toBe(1);
    expect(d.text).toContain('Otto [otto]: button is fixed');
    expect(store.takeUnreadDigest('rabbit-a').count).toBe(0);
    expect(store.leave('frontend', 'rabbit-a').board).toBeTruthy();
    expect(store.membershipOf('rabbit-a')).toBe('');
  });
  it('persists to disk', () => {
    const dir = tmp();
    new BoardStore(dir).create({ name: 'ops', createdBy: 'otto' });
    expect(new BoardStore(dir).get('ops')?.name).toBe('ops');
  });
});

describe('AgentComms', () => {
  it('routes direct messages to the lead and to Ottobots, with the hop count', () => {
    const { rm, peer, lead } = fakeRabbits();
    const comms = new AgentComms(tmp(), rm);
    expect(comms.handleTool(config, caller('rabbit-a', 'Cotton'), 'send_agent_message', { to: 'otto', message: 'done' })).toContain('Delivered');
    expect(lead).toEqual([{ from: 'rabbit-a', text: 'done' }]);
    comms.handleTool(config, caller('otto', 'Otto'), 'send_agent_message', { to: 'scout', message: 'look at x' });
    expect(peer[0]).toMatchObject({ to: 'rabbit-b', wake: true, hop: 1 });
    expect(comms.handleTool(config, caller('otto', 'Otto'), 'send_agent_message', { to: 'nobody', message: 'x' })).toContain('No agent');
  });

  it('stops waking agents past the hop limit', () => {
    const { rm, peer } = fakeRabbits();
    const comms = new AgentComms(tmp(), rm);
    comms.handleTool(config, caller('rabbit-a', 'Cotton', MAX_PEER_HOPS), 'send_agent_message', { to: 'scout', message: 'ping' });
    expect(peer[0].wake).toBe(false);
  });

  it('board posts wake @mentioned agents and joins the poster', () => {
    const { rm, peer } = fakeRabbits();
    const comms = new AgentComms(tmp(), rm);
    comms.handleTool(config, caller('otto', 'Otto'), 'message_board', { action: 'create', board: 'Research', topic: 'papers' });
    const out = comms.handleTool(config, caller('rabbit-a', 'Cotton'), 'message_board', { action: 'post', board: 'research', text: '@Scout read this' });
    expect(out).toContain('Posted to #research');
    expect(peer[0]).toMatchObject({ to: 'rabbit-b', boardName: 'research' });
    expect(comms.boards.get('research')?.members.map((m) => m.agentId).sort()).toEqual(['otto', 'rabbit-a']);
    expect(comms.handleTool(config, caller('rabbit-a', 'Cotton'), 'message_board', { action: 'join', board: 'research', agent: 'scout' })).toContain('Only the lead');
    expect(comms.handleTool(config, caller('otto', 'Otto'), 'message_board', { action: 'join', board: 'research', agent: 'scout' })).toContain('Scout joined');
    expect(comms.handleTool(config, caller('rabbit-b', 'Scout'), 'message_board', { action: 'read', board: 'research' })).toContain('@Scout read this');
    expect(comms.handleTool(config, caller('rabbit-b', 'Scout'), 'message_board', { action: 'leave', board: 'research' })).toContain('left #research');
  });
});

describe('attachments', () => {
  it('loads images, references other files, and refuses paths outside the workspace', () => {
    const ws = tmp();
    fs.writeFileSync(path.join(ws, 'shot.png'), Buffer.from([137, 80, 78, 71]));
    fs.writeFileSync(path.join(ws, 'notes.md'), '# hi');
    const res = loadAttachments(['shot.png', 'notes.md', path.join(os.tmpdir(), 'elsewhere.txt')], [ws]);
    expect(res.images).toHaveLength(1);
    expect(res.images[0].mimeType).toBe('image/png');
    expect(res.files.map((f) => f.name)).toEqual(['notes.md']);
    expect(res.errors[0]).toContain('inside the workspace');
  });
});

describe('dropUnknownPanels', () => {
  it('removes panels this build does not know', () => {
    const lay = { type: 'pane', id: 'p', tabs: ['chat', 'future'], activeTab: 'future' } as never;
    const out = dropUnknownPanels(lay, ['chat']) as { tabs: string[]; activeTab: string };
    expect(out.tabs).toEqual(['chat']);
    expect(out.activeTab).toBe('chat');
  });
});

describe('board defaults', () => {
  it('uses the board just created or used when a call leaves `board` out', () => {
    const { rm, peer } = fakeRabbits();
    const comms = new AgentComms(tmp(), rm);
    const lead = caller('otto', 'Otto');
    expect(comms.handleTool(config, lead, 'message_board', { action: 'create', topic: 'x' })).toContain('create needs `board`');
    expect(comms.handleTool(config, lead, 'message_board', { action: 'create', board: 'build', topic: 'x' })).toContain('#build');
    expect(comms.handleTool(config, lead, 'message_board', { action: 'create', name: 'other' })).toContain('#other');
    // "other" was used last; going back to build by name makes it the default again.
    expect(comms.handleTool(config, lead, 'message_board', { action: 'join', board: 'build', agent: 'Cotton' })).toContain('Cotton joined #build');
    expect(comms.handleTool(config, lead, 'message_board', { action: 'join', agent: 'Scout' })).toContain('Scout joined #build');
    expect(comms.handleTool(config, lead, 'message_board', { action: 'post', message: '@Cotton one fact please' })).not.toContain('needs');
    expect(peer.some((p) => p.to === 'rabbit-a' && p.wake)).toBe(true);
    expect(comms.handleTool(config, lead, 'message_board', { action: 'read' })).toContain('#build');
  });
});
