import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../electron/envProbe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../electron/envProbe')>();
  return {
    ...actual,
    probeEnv: async () => ({ platform: process.platform, shell: 'test', otherPythons: [] }),
  };
});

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

describe('Ottobot recovers from a stalled Ollama', () => {
  it('unloads the model and retries the step once at a smaller context', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-bots-'));
    const calls: number[] = [];
    const unloads: string[] = [];
    const ollama = {
      streamChat: async (req: { options: { num_ctx: number } }) => {
        calls.push(req.options.num_ctx);
        if (calls.length === 1) throw new Error('Ollama stopped responding (no data for 180s)');
        return { content: 'Wrote index.html and style.css.', thinking: '', toolCalls: [] };
      },
      getStatus: async () => ({ online: false, installedModels: [] }),
      unloadModel: async (_url: string, model: string) => {
        unloads.push(model);
        return { ok: true };
      },
    };
    const tools = { getActiveTools: () => [] };
    const codeIndex = { ready: async () => {}, buildRepoMap: () => ({ text: '' }) };
    const graphify = { retrieveContext: () => ({ contextBlock: '' }) };
    const rm = new RabbitManager(dir, ollama as never, tools as never, codeIndex as never, graphify as never, () => {}, () => {});
    const config = {
      workspacePath: dir,
      activeModel: 'm',
      numCtx: 16384,
      ollamaBaseUrl: 'http://127.0.0.1:1',
      intelligence: { graphRagEnabled: false },
      safety: { maxToolStepsPerTurn: 6 },
    };
    const res = await rm.spawnRabbit({ config: config as never, role: 'Frontend', task: 'make the page', createdBy: 'lead', waitForResult: true });
    expect(unloads).toEqual(['m']);
    expect(calls).toEqual([16384, 8192]);
    expect(res.reply).toContain('index.html');
    expect(res.rabbit.status).toBe('completed');
  });
});

describe('parallel Ottobots do not overwrite each other', () => {
  it("refuses an Ottobot replacing a file a sibling wrote, and allows its own files", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-bots-'));
    const turns = new Map<string, number>();
    const plan: Record<string, { name: string; arguments: Record<string, unknown> }[]> = {
      Logic: [{ name: 'write_file', arguments: { path: 'tip.js', content: 'export function splitTip() {}' } }],
      Page: [
        { name: 'write_file', arguments: { path: 'tip.js', content: 'document.addEventListener()' } },
        { name: 'write_file', arguments: { path: 'app.js', content: 'document.addEventListener()' } },
      ],
    };
    const ollama = {
      getStatus: async () => ({ online: false, installedModels: [] }),
      streamChat: async (req: { messages: { content: string }[] }) => {
        const who = /You are "(\w+)"/.exec(req.messages[0].content)![1];
        const n = turns.get(who) || 0;
        turns.set(who, n + 1);
        const call = plan[who][n];
        return call ? { content: '', thinking: '', toolCalls: [call] } : { content: 'Done.', thinking: '', toolCalls: [] };
      },
    };
    const written: string[] = [];
    const tools = {
      getActiveTools: () => [{ name: 'write_file', description: 'w', parameters: { type: 'object', properties: {} } }],
      executeTool: async (_c: unknown, _d: unknown, args: { path: string }) => {
        written.push(args.path);
        return { status: 'completed', result: `wrote ${args.path}`, durationMs: 1 };
      },
    };
    const none = { ready: async () => {}, buildRepoMap: () => ({ text: '' }), retrieveContext: () => ({ contextBlock: '' }) };
    const rm = new RabbitManager(dir, ollama as never, tools as never, none as never, none as never, () => {}, () => {});
    rm.setLeadSession('chat-1');
    const config = {
      workspacePath: dir,
      activeModel: 'm',
      numCtx: 8192,
      ollamaBaseUrl: 'http://127.0.0.1:1',
      intelligence: { graphRagEnabled: false },
      safety: { maxToolStepsPerTurn: 6 },
    };
    await rm.spawnRabbit({ config: config as never, name: 'Logic', role: 'Logic', task: 'tip.js', createdBy: 'lead', waitForResult: true });
    const page = await rm.spawnRabbit({ config: config as never, name: 'Page', role: 'UI', task: 'page', createdBy: 'lead', waitForResult: true });
    expect(written).toEqual(['tip.js', 'app.js']);
    const refused = page.rabbit.messages.flatMap((m) => m.toolCalls || []).find((t) => t.status === 'error');
    expect(refused?.result).toMatch(/belongs to Ottobot "Logic"/);
  });

  it('runs post-edit diagnostics and compresses oversized tool output tails for Ottobots', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-bots-'));
    const seenToolMsgs: string[] = [];
    let step = 0;
    const ollama = {
      getStatus: async () => ({ online: false, installedModels: [] }),
      streamChat: async (req: { messages: { role: string; content: string }[] }) => {
        for (const m of req.messages) {
          if (m.role === 'tool' && !seenToolMsgs.includes(m.content)) seenToolMsgs.push(m.content);
        }
        step += 1;
        if (step === 1) {
          return { content: '', thinking: '', toolCalls: [{ name: 'write_file', arguments: { path: 'app.js', content: 'const x = ;' } }] };
        }
        if (step === 2) {
          return { content: '', thinking: '', toolCalls: [{ name: 'run_tests', arguments: {} }] };
        }
        return { content: 'Fixed and verified.', thinking: '', toolCalls: [] };
      },
    };
    const tools = {
      getActiveTools: () => [
        { name: 'write_file', description: 'w', parameters: { type: 'object', properties: {} } },
        { name: 'run_tests', description: 't', parameters: { type: 'object', properties: {} } },
      ],
      executeTool: async (_c: unknown, def: { name: string }) => {
        if (def.name === 'write_file') return { status: 'completed', result: 'Wrote app.js', durationMs: 1 };
        const noisy = Array.from({ length: 500 }, (_, i) => `ok line ${i} padding text here`).join('\n');
        return { status: 'completed', result: `${noisy}\nTests: 1 failed, 5 passed\nTAIL-VERDICT`, durationMs: 2 };
      },
    };
    const none = { ready: async () => {}, buildRepoMap: () => ({ text: '' }), retrieveContext: () => ({ contextBlock: '' }) };
    const rm = new RabbitManager(dir, ollama as never, tools as never, none as never, none as never, () => {}, () => {});
    rm.setDiagnostics({
      runWorkspaceCheck: async () => [
        { id: '1', filePath: path.join(dir, 'app.js'), relativePath: 'app.js', line: 1, col: 11, severity: 'error', code: 'SyntaxError', message: 'Unexpected token', source: 'node' },
      ],
    } as never);
    const config = {
      workspacePath: dir,
      activeModel: 'm',
      numCtx: 8192,
      ollamaBaseUrl: 'http://127.0.0.1:1',
      intelligence: { graphRagEnabled: false },
      safety: { maxToolStepsPerTurn: 6 },
    };
    await rm.spawnRabbit({ config: config as never, name: 'Checker', role: 'Dev', task: 'write app.js', createdBy: 'lead', waitForResult: true });
    expect(seenToolMsgs.some((m) => m.includes('[AUTO-DIAGNOSTICS') && m.includes('Unexpected token'))).toBe(true);
    expect(seenToolMsgs.some((m) => m.includes('TAIL-VERDICT'))).toBe(true);
  });
});
