import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RabbitManager } from '../electron/rabbitManager';

const bot = (id: string, name: string, parentSessionId?: string) => ({
  id,
  name,
  role: 'Helper',
  task: 't',
  model: 'm',
  status: 'completed',
  createdBy: 'lead',
  ...(parentSessionId ? { parentSessionId } : {}),
  createdAt: 1,
  updatedAt: 1,
  unreadCount: 0,
  messages: [],
});

function manager(rabbits: unknown[], leadReports: unknown[] = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-bots-'));
  fs.writeFileSync(path.join(dir, 'rabbits.json'), JSON.stringify({ rabbits, leadReports }));
  const none = {} as never;
  return new RabbitManager(dir, none, none, none, none, () => {}, () => {});
}

describe('Ottobots belong to the chat that spawned them', () => {
  it("the lead of a chat sees only that chat's Ottobots and their reports", () => {
    const rm = manager(
      [bot('r-a', 'Ada', 'chat-1'), bot('r-b', 'Bo', 'chat-2')],
      [{ id: 'rep1', rabbitId: 'r-b', rabbitName: 'Bo', rabbitRole: 'Helper', summary: 'done', timestamp: 1, read: false }]
    );
    rm.setLeadSession('chat-1');
    expect(rm.listForLead().map((r) => r.name)).toEqual(['Ada']);
    expect(rm.hasUnreadLeadReports()).toBe(false);
    expect(rm.formatUnreadLeadInbox()).toBe('');
    rm.setLeadSession('chat-2');
    expect(rm.listForLead().map((r) => r.name)).toEqual(['Bo']);
    expect(rm.hasUnreadLeadReports()).toBe(true);
    // A new chat starts with no Ottobots.
    rm.setLeadSession('chat-3');
    expect(rm.listForLead()).toEqual([]);
  });

  it('older Ottobots join the chat whose messages name them', () => {
    const rm = manager([bot('r-old', 'Cotton'), bot('r-lost', 'Pip')]);
    rm.adoptOrphans([
      { id: 'chat-x', messages: [{ content: 'hi' }] },
      { id: 'chat-y', messages: [{ toolCalls: [{ result: 'Spawned background Ottobot "Cotton" (id=r-old)' }] }] },
    ]);
    const byName = Object.fromEntries(rm.list().map((r) => [r.name, r.parentSessionId]));
    expect(byName).toEqual({ Cotton: 'chat-y', Pip: undefined });
  });
});
