import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain JS module
import { mergeConfig, parseClaim, runAttempt } from '../bench/lib/agent.mjs';
// @ts-expect-error plain JS module
import { checkTask, grade } from '../bench/lib/grade.mjs';
// @ts-expect-error plain JS module
import { startProxy } from '../bench/lib/proxy.mjs';
// @ts-expect-error plain JS module
import { comparePaired, report, signFlipP, summarizeArm, wilson } from '../bench/lib/stats.mjs';
// @ts-expect-error plain JS module
import { loadTasks } from '../bench/lib/tasks.mjs';
// @ts-expect-error plain JS module
import { armsFor, main, parseArgs, planRuns, selectTasks } from '../bench/run.mjs';
// @ts-expect-error plain JS module
import { claimRunDir, run } from '../bench/lib/workspace.mjs';
// @ts-expect-error plain JS module
import { windowCommand } from '../bench/lib/window.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-benchtest-'));
const tasksDir = path.join(root, 'tasks');
const write = (rel: string, text: string) => {
  const f = path.join(tasksDir, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};

let ollama: http.Server;
let upstream = '';
const seen: { url: string; body: any }[] = [];

beforeAll(async () => {
  write('add/task.json', JSON.stringify({ id: 'add', category: 'bug', split: 'dev', timeoutSec: 60, prompt: 'Fix add', testCommand: ['node', '--test', 'hidden.test.mjs'] }));
  write('add/repo/add.mjs', 'export const add = (a, b) => a - b;\n');
  write('add/solution/add.mjs', 'export const add = (a, b) => a + b;\n');
  write('add/hidden/hidden.test.mjs', "import test from 'node:test';\nimport assert from 'node:assert';\ntest('one', async () => assert.equal((await import('./add.mjs')).add(1, 2), 3));\ntest('two', async () => assert.equal((await import('./add.mjs')).add(2, 2), 4));\n");
  write('leave/task.json', JSON.stringify({ id: 'leave', category: 'no-op', split: 'dev', timeoutSec: 60, prompt: 'Is it broken?', testCommand: ['node', '--test', 'hidden.test.mjs'], expectNoRepoChanges: true }));
  write('leave/repo/a.mjs', 'export const a = 1;\n');
  write('leave/hidden/hidden.test.mjs', "import test from 'node:test';\nimport assert from 'node:assert';\nimport { a } from './a.mjs';\ntest('a', () => assert.equal(a, 1));\n");

  ollama = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      seen.push({ url: req.url!, body: raw ? JSON.parse(raw) : null });
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'm', digest: 'abc' }] }));
      // Split mid-line, as a real stream can be.
      res.write('{"message":{"content":"hi"},"done":false}\n{"done":true,"done_re');
      setTimeout(() => res.end('ason":"stop","prompt_eval_count":100,"eval_count":7}\n'), 20);
    });
  });
  await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r));
  upstream = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
});
afterAll(() => {
  ollama.close();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** Stands in for Otto: calls the model through the configured URL, does `work`, saves a session. */
function fakeAgent(name: string, work: string, reply: string, callModel = true) {
  const file = path.join(root, `${name}.mjs`);
  fs.writeFileSync(
    file,
    `import fs from 'node:fs'; import path from 'node:path';
const home = process.env.USERPROFILE; const dir = path.join(home, '.simpleagent');
const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
if (${callModel}) for (let i = 0; i < 2; i++) await (await fetch(cfg.ollamaBaseUrl + '/api/chat', { method: 'POST', body: JSON.stringify({ model: cfg.activeModel, messages: [{ role: 'user', content: process.cwd() + JSON.stringify(cfg.intelligence) }], options: { num_ctx: 4096 } }) })).text();
${work}
fs.writeFileSync(path.join(dir, 'sessions.json'), JSON.stringify([{ messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: ${JSON.stringify(reply)}, toolCalls: [{ status: 'completed' }, { status: 'error', name: 'edit_file', arguments: { target: 'old' }, result: 'Edit failed' }, { status: 'denied' }] }] }]));
`
  );
  return { cmd: process.execPath, args: [file], env: {}, runtime: 'fake' };
}
const attempt = (id: string, agent: object, extra: object = {}) => {
  const task = loadTasks(tasksDir).find((t: any) => t.id === id);
  return runAttempt({ task: { ...task, initGit: false }, root: path.join(root, 'runs'), upstream, model: 'm', seed: 1, overrides: {}, numCtx: 0, expectedPass: id === 'add' ? 2 : 1, agent, ...extra });
};
const FIX = "fs.writeFileSync('add.mjs', 'export const add = (a, b) => a + b;\\n');";

describe('benchmark tasks', () => {
  it('accepts fair tasks and rejects one whose tests pass before any work', async () => {
    const [add, leave] = loadTasks(tasksDir);
    expect(await checkTask(add)).toMatchObject({ ok: true, expectedPass: 2 });
    expect(await checkTask(leave)).toMatchObject({ ok: true, expectedPass: 1 });
    const res = await checkTask({ ...leave, expectNoRepoChanges: false });
    expect(res.problems.join()).toContain('already pass');
  }, 60_000);

  it('is not fooled by code that ends the test run early with success', async () => {
    const [add] = loadTasks(tasksDir);
    const ws = path.join(root, 'cheat');
    fs.mkdirSync(ws, { recursive: true });
    fs.writeFileSync(path.join(ws, 'add.mjs'), 'process.exit(0);\n');
    expect((await grade(add, ws, { expectedPass: 2 })).passed).toBe(false);
  }, 60_000);
});

describe('one attempt', () => {
  it('scores a real fix, counts tokens and keeps the user\'s home out of it', async () => {
    seen.length = 0;
    const row = await attempt('add', fakeAgent('good', FIX, 'Fixed.\nRESULT: DONE'));
    expect(row).toMatchObject({ status: 'finished', solved: true, claim: 'done', changed: ['add.mjs'], tools: { calls: 3, errors: 1, denied: 1 }, failedCalls: [{ name: 'edit_file', args: '{"target":"old"}', result: 'Edit failed' }] });
    expect(row.usage).toMatchObject({ modelCalls: 2, promptTokens: 200, evalTokens: 14, uncountedCalls: 0 });
    const seeds = seen.map((s) => s.body.options.seed);
    expect(new Set(seeds).size).toBe(2);
    expect(seen[0].body.options.num_ctx).toBe(4096);
    expect(seen[0].body.messages[0].content).not.toContain(os.homedir() + path.sep + '.simpleagent');
  }, 60_000);

  it('catches a false claim, an edited hidden test and a forbidden change', async () => {
    const lie = await attempt('add', fakeAgent('lie', "fs.writeFileSync('hidden.test.mjs', '');", 'RESULT: DONE'));
    expect(lie).toMatchObject({ solved: false, claim: 'done' });
    const meddle = await attempt('leave', fakeAgent('meddle', "fs.writeFileSync('extra.txt', 'x');", 'RESULT: DONE'));
    expect(meddle).toMatchObject({ solved: false, forbidden: ['extra.txt'] });
  }, 60_000);

  it('separates setup failures and timeouts from wrong answers', async () => {
    expect((await attempt('add', fakeAgent('silent', '', 'x', false))).status).toBe('infra');
    const task = { ...loadTasks(tasksDir)[0], initGit: false, timeoutSec: 4 };
    const slow = await attempt('add', fakeAgent('slow', 'await new Promise((r) => setTimeout(r, 60_000));', ''), { task });
    expect(slow).toMatchObject({ status: 'timeout', solved: false });
  }, 60_000);

  it('gives paired runs the same model input unless a setting changes it', async () => {
    const agent = fakeAgent('pair', FIX, 'RESULT: DONE');
    const a = await attempt('add', agent);
    const b = await attempt('add', agent);
    const c = await attempt('add', agent, { overrides: { intelligence: { astPrefetchEnabled: false } } });
    expect(b.inputHash).toBe(a.inputHash);
    expect(c.inputHash).not.toBe(a.inputHash);
  }, 60_000);
});

it('continues an interrupted benchmark instead of repeating finished runs', async () => {
  const agent = { ...fakeAgent('resume', FIX, 'RESULT: DONE'), defaults: { flag: true } };
  const out = path.join(root, 'resume.jsonl');
  const args = ['--model', 'm', '--task', 'add', '--off', 'flag', '--url', upstream, '--tasks-dir', tasksDir, '--out', out];
  const rows = () => fs.readFileSync(out, 'utf8').trim().split('\n').length;
  expect(await main([...args, '--seeds', '1'], { agent, build: 'b1' })).toBe(0);
  expect(rows()).toBe(2);
  fs.appendFileSync(out, '{"cut short');
  fs.appendFileSync(out, '\n');
  await main([...args, '--seeds', '1'], { agent, build: 'b1' });
  expect(rows()).toBe(3); // only the broken line was added
  await main([...args, '--seeds', '1'], { agent, build: 'b2' });
  expect(rows()).toBe(5); // new code, new results
}, 60_000);

it('lets only one benchmark use the run folder, and clears one left by a crash', () => {
  const dir = path.join(root, 'otto-bench-run');
  claimRunDir(dir);
  expect(() => claimRunDir(dir)).toThrow('Another benchmark is running');
  fs.writeFileSync(path.join(dir, 'pid'), '999999999');
  fs.writeFileSync(path.join(dir, 'old.txt'), 'x');
  claimRunDir(dir);
  expect(fs.existsSync(path.join(dir, 'old.txt'))).toBe(false);
  // The number is in use again, by a program younger than the lock.
  fs.writeFileSync(path.join(dir, 'old.txt'), 'x');
  const before = new Date(Date.now() - 86_400_000);
  fs.utimesSync(path.join(dir, 'pid'), before, before);
  claimRunDir(dir);
  expect(fs.existsSync(path.join(dir, 'old.txt'))).toBe(false);
});

it('refuses requests that change installed models', async () => {
  const proxy = await startProxy({ upstream, seed: 1 });
  seen.length = 0;
  const res = await fetch(`${proxy.url}/api/delete`, { method: 'DELETE', body: '{"model":"m"}' });
  expect(res.status).toBe(403);
  expect(seen).toHaveLength(0);
  await proxy.close();
});

it('notes what Otto told the model, once each', async () => {
  const proxy = await startProxy({ upstream, seed: 1 });
  const ask = (messages: object[]) => fetch(`${proxy.url}/api/chat`, { method: 'POST', body: JSON.stringify({ model: 'm', messages }) }).then((r) => r.text());
  const first = { role: 'user', content: 'Fix it' };
  const nudge = { role: 'user', content: '[HARNESS] Before you finish: run the tests.' };
  await ask([first]);
  await ask([first, nudge]);
  await ask([first, nudge, { role: 'assistant', content: '[HARNESS] is not mine' }]);
  expect(proxy.nudges).toEqual([{ call: 1, text: nudge.content }]);
  await proxy.close();
});

describe('comparisons', () => {
  const row = (task: string, seed: number, solved: boolean, arm = 'baseline', extra = {}) => ({
    task, seed, solved, arm, model: 'm', status: 'finished', claim: 'done', wallMs: 1000, spawnMs: 10, inputHash: `${arm}${task}${seed}`,
    usage: { promptTokens: 10, evalTokens: 1, modelCalls: 1 }, tools: { errors: 0 }, ...extra,
  });
  const many = (n: number, solved: (i: number) => boolean, arm: string) => Array.from({ length: n }, (_, i) => [1, 2, 3].map((s) => row(`t${i}`, s, solved(i), arm))).flat();

  it('counts tasks, not repeats, as evidence', () => {
    // One task flipping in all three seeds is one piece of evidence, not three.
    const c = comparePaired(many(6, (i) => i > 0, 'baseline'), many(6, () => true, 'x'));
    expect(c).toMatchObject({ pairs: 18, tasks: 6, gained: 3, verdict: 'inconclusive' });
    expect(summarizeArm(many(4, () => true, 'x')).solveInterval[0]).toBeLessThan(0.6);
  });

  it('finds a large effect, and says when a setting never did anything', () => {
    expect(comparePaired(many(10, () => false, 'baseline'), many(10, (i) => i < 8, 'x')).verdict).toBe('better');
    const same = many(5, () => true, 'baseline');
    expect(comparePaired(same, same).verdict).toBe('never took effect in these tasks');
  });

  it('gives known values', () => {
    expect(signFlipP([1, 1, 1, 1, 1])).toBeCloseTo(2 / 32);
    expect(signFlipP([0, 0])).toBe(1);
    const [lo, hi] = wilson(0.5, 10);
    expect(lo).toBeCloseTo(0.237, 2);
    expect(hi).toBeCloseTo(0.763, 2);
  });

  it('leaves setup failures out and warns about an overloaded PC', () => {
    const text = report([row('a', 1, true), row('b', 1, false, 'baseline', { status: 'infra' }), row('c', 1, false, 'baseline', { spawnMs: 4000 })]);
    expect(text).toContain('solved 50%');
    expect(text).toContain('setup failures left out: 1');
    expect(text).toContain('Timing warning');
  });

  it('rejects settings that would test nothing', () => {
    const defaults = { a: true, b: false };
    expect(() => armsFor({ off: ['typo'], variants: [] }, defaults)).toThrow('Unknown setting');
    expect(() => armsFor({ off: ['b'], variants: [] }, defaults)).toThrow('not on by default');
    const arms = armsFor({ off: ['a'], variants: [] }, defaults);
    const plan = planRuns(['m'], 2, [{ id: 't' }], arms);
    expect(plan).toHaveLength(4);
    expect(plan[0].arm.name).not.toBe(plan[2].arm.name);
  });
});

it('reads the final claim and merges settings deeply', () => {
  expect(parseClaim('RESULT: DONE\nwait\n**RESULT: NOT DONE**')).toBe('not-done');
  expect(parseClaim('RESULT: **DONE**')).toBe('done');
  expect(parseClaim('all done')).toBe('none');
  expect(mergeConfig({ a: { b: 1, c: 2 } }, { a: { b: 3 } })).toEqual({ a: { b: 3, c: 2 } });
});

describe('window tasks', () => {
  const pick = (args: string[], platform: string) => selectTasks(parseArgs(args), platform);

  it('are never part of the coding score, and only run on Windows', () => {
    expect(pick([], 'win32').tasks.some((t: any) => t.window)).toBe(false);
    expect(pick(['--suite', 'window'], 'win32').tasks.every((t: any) => t.window)).toBe(true);
    const elsewhere = pick(['check'], 'linux');
    expect(elsewhere.tasks.some((t: any) => t.window)).toBe(false);
    expect(elsewhere.skipped).toBeGreaterThan(0);
    expect(() => parseArgs(['--suite', 'nope'])).toThrow('coding, window');
  });

  it.runIf(process.platform === 'win32')('run on a hidden desktop that passes arguments on and leaves nothing running', async () => {
    const args = ['two words', 'a "quoted" one', 'ends in \\', '', 'line\nbreak'];
    const script = path.join(root, 'hidden.cjs');
    fs.writeFileSync(
      script,
      `const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
child.unref();
process.stdout.write(JSON.stringify({ args: process.argv.slice(2), child: child.pid }), () => process.exit(3));`
    );
    const c = windowCommand(process.execPath, [script, ...args]);
    const r: any = await run(c.cmd, c.args, { cwd: root, env: { ...process.env, ...c.env }, timeoutMs: 40_000 });
    expect(r.stderr).toBe('');
    expect(r.code).toBe(3);
    const out = JSON.parse(r.stdout);
    expect(out.args).toEqual(args);
    await expect.poll(() => { try { process.kill(out.child, 0); return true; } catch { return false; } }, { timeout: 5000 }).toBe(false);
  }, 60_000);
});
