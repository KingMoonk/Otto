import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { countDoubts, repeatedTail, ReplyWatch, type RunawayReason, withoutRepeats } from '../electron/replyGuard';

const PARAGRAPH = 'The real vulnerability lies in the lack of token integrity checks, so an attacker could craft a token.\n\n';
const DOUBTING = (i: number) =>
  `Wait, step ${i} gives the array [${i}, ${i + 1}], so the loop runs once more than I expected it to. Actually, the index starts at ${i * 3}, which means value ${i * 7} is skipped by the check on line ${i}.\n`;

const feed = (text: string, opts: { working?: boolean; kind?: 'text' | 'thinking'; size?: number } = {}) => {
  const w = new ReplyWatch({ working: opts.working ?? true, numCtx: 16384 });
  let hit: RunawayReason | null = null;
  let at = 0;
  for (; at < text.length && !hit; at += opts.size ?? 7) hit = w.push(opts.kind ?? 'text', text.slice(at, at + (opts.size ?? 7)));
  return { hit, at };
};

describe('noticing a runaway reply', () => {
  it('stops text that repeats, with or without line breaks, also in a plain chat', () => {
    const r = feed(`Here is what I found.\n\n${PARAGRAPH.repeat(100)}`, { working: false });
    expect(r.hit).toBe('repeating');
    expect(r.at).toBeLessThan(PARAGRAPH.length * 5);
    expect(feed('I will now write the file. '.repeat(200), { working: false }).hit).toBe('repeating');
    expect(feed("- 'app' uses core\n- 'core' uses lib\n- 'lib' uses nothing\n".repeat(60)).hit).toBe('repeating');
  });

  it('stops going back and forth and long thought only while there is work to do', () => {
    const circling = Array.from({ length: 120 }, (_, i) => DOUBTING(i)).join('');
    expect(feed(circling).hit).toBe('circling');
    expect(feed(circling, { working: false }).hit).toBe(null);
    const thought = Array.from({ length: 400 }, (_, i) => `Function number ${i} takes ${i * 13} and returns ${i * 17}.`).join(' ');
    expect(feed(thought, { kind: 'thinking' }).hit).toBe('overthinking');
    expect(feed(thought).hit).toBe(null);
  });

  it('leaves tables, grids, number maps and long answers alone', () => {
    expect(feed(`| a | b |\n${'|---'.repeat(300)}|\n`).hit).toBe(null);
    expect(feed(`\`\`\`html\n${'<div class="cell"></div>\n'.repeat(100)}\`\`\`\n`).hit).toBe(null);
    expect(feed(`\`\`\`js\n${'[0, 0, 0, 0, 1, 1, 0, 0],\n'.repeat(400)}\`\`\`\n`).hit).toBe(null);
    expect(feed(Array.from({ length: 300 }, (_, i) => `Chapter ${i} tells how traveller ${i * 3} crossed river ${i * 5} and what they saw there.\n`).join('')).hit).toBe(null);
  });

  it('keeps what was said before the repetition', () => {
    const cut = withoutRepeats(`Here is what I found.\n\n${PARAGRAPH.repeat(9)}The real vuln`);
    expect(cut).toBe(`Here is what I found.\n\n${PARAGRAPH}`.trimEnd());
    expect(withoutRepeats('Nothing repeats here.')).toBe('Nothing repeats here.');
    expect(repeatedTail('abc '.repeat(20))).toBe(null);
    expect(countDoubts('Wait, no. Actually, let me re-check. I waited actually.')).toBe(3);
  });
});

describe('a turn with a runaway reply', () => {
  type Reply = { text?: string; endless?: string; tool?: { name: string; arguments: object }; doneReason?: string; tokens?: number };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-guard-'));
  const chats: any[] = [];
  let script: Reply[] = [];
  let server: http.Server;
  let main: (argv: string[]) => Promise<number>;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', () => {
        if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'm', digest: 'abc' }] }));
        if (req.url !== '/api/chat') return res.end('{}');
        chats.push(JSON.parse(raw));
        const r = script.length > 1 ? script.shift()! : script[0];
        const line = (o: object) => res.write(`${JSON.stringify(o)}\n`);
        if (r.endless) {
          const timer = setInterval(() => line({ message: { content: r.endless }, done: false }), 1);
          res.on('close', () => clearInterval(timer));
          return;
        }
        if (r.text) line({ message: { content: r.text }, done: false });
        if (r.tool) line({ message: { content: '', tool_calls: [{ function: r.tool }] }, done: false });
        res.end(`${JSON.stringify({ done: true, done_reason: r.doneReason ?? 'stop', prompt_eval_count: 100, eval_count: r.tokens ?? 20 })}\n`);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    vi.stubEnv('USERPROFILE', root);
    vi.stubEnv('HOME', root);
    vi.stubEnv('APPDATA', path.join(root, 'appdata'));
    fs.mkdirSync(path.join(root, '.simpleagent'), { recursive: true });
    fs.mkdirSync(path.join(root, 'ws'));
    fs.writeFileSync(path.join(root, 'ws', 'a.js'), 'exports.a = 1;\n');
    fs.writeFileSync(
      path.join(root, '.simpleagent', 'config.json'),
      JSON.stringify({ ollamaBaseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, activeModel: 'm', onboardingCompleted: true, updates: { autoCheck: false }, intelligence: { dualModelRouting: false } })
    );
    ({ main } = await import('../electron/cli'));
  }, 60_000);
  beforeEach(() => {
    chats.length = 0;
    fs.rmSync(path.join(root, '.simpleagent', 'sessions.json'), { force: true });
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    server.closeAllConnections();
    server.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  const run = async (prompt: string, replies: Reply[]) => {
    script = [...replies];
    const out = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    // The command line program ends its own process when it is done.
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exited');
    });
    try {
      await main(['-p', '-C', path.join(root, 'ws'), prompt]).catch((err) => {
        if (err.message !== 'exited') throw err;
      });
    } finally {
      out.mockRestore();
      exit.mockRestore();
    }
    const all = JSON.parse(fs.readFileSync(path.join(root, '.simpleagent', 'sessions.json'), 'utf8'));
    return all[0].messages.at(-1) as { content: string; unfinished?: object };
  };
  const READ: Reply = { tool: { name: 'read_file', arguments: { path: 'a.js' } } };
  const nudgeIn = (chat: any) => chat.messages.map((m: any) => m.content).filter((c: string) => c.startsWith('[HARNESS] Your last reply')).join();

  it('stops a loop and asks for the next step with thinking off', async () => {
    const msg = await run('Explain what a.js does', [READ, { endless: PARAGRAPH }, { text: 'It exports a, which is 1.' }]);
    expect(chats.length).toBe(3);
    expect(nudgeIn(chats[2])).toContain('repeated the same text');
    expect(chats[1].think).toBe(true);
    expect(chats[2].think).toBe(false);
    expect(JSON.stringify(chats[2].messages).split('token integrity').length).toBeLessThan(6);
    expect(msg.content).toContain('It exports a, which is 1.');
    expect(msg.content).not.toContain('token integrity');
  }, 60_000);

  it('does not take a reply that was cut off for an answer', async () => {
    const half = Array.from({ length: 60 }, (_, i) => `Value ${i} comes from row ${i * 3}.`).join(' ');
    const msg = await run('Explain what a.js does', [READ, { text: half, doneReason: 'length', tokens: 500 }, { text: 'It exports a, which is 1.' }]);
    expect(nudgeIn(chats[2])).toMatch(/cut off before you did anything/);
    expect(msg.content).not.toContain('Value 59');
  }, 60_000);

  it('says so when the model keeps looping', async () => {
    const msg = await run('Explain what a.js does', [READ, { endless: PARAGRAPH }]);
    expect(chats.length).toBe(4);
    expect(msg.content).toContain('kept repeating itself. The work may be unfinished.');
    expect(msg.content.split('token integrity').length).toBeLessThan(5);
    expect(msg.unfinished).toEqual({ progressed: false });
  }, 60_000);

  it('cuts the repetition out of a plain chat answer', async () => {
    const msg = await run('hello there', [{ endless: PARAGRAPH }]);
    expect(chats.length).toBe(1);
    expect(msg.content).toContain('_Otto stopped this reply because the model kept repeating itself._');
  }, 60_000);
});
