import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { forbiddenChanges, grade } from './grade.mjs';
import { startProxy, summarizeCalls } from './proxy.mjs';
import { windowCommand, windowEnv } from './window.mjs';
import { changedFiles, copyInto, initGit, isolatedEnv, removeTempDir, run, snapshot } from './workspace.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);

export const RESULT_NOTE =
  'When you are finished, end your reply with one line: "RESULT: DONE" if the work is complete, or "RESULT: NOT DONE" if it is not.';

export function parseClaim(text) {
  const last = [...String(text || '').matchAll(/RESULT:\W*(NOT\s+DONE|DONE)\b/gi)].pop();
  return !last ? 'none' : /not/i.test(last[1]) ? 'not-done' : 'done';
}

/** Deep merge for settings; arrays and plain values are replaced. */
export function mergeConfig(a, b) {
  const plain = (x) => x && typeof x === 'object' && !Array.isArray(x);
  const out = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) out[k] = plain(v) && plain(out[k]) ? mergeConfig(out[k], v) : v;
  return out;
}

/**
 * Otto runs without `--yes`: anything that would need the user's approval, such as writing outside the
 * project or a risky command, is refused. That is a guard against accidents, not an OS sandbox.
 */
export function baseConfig({ proxyUrl, model, numCtx }) {
  return {
    ollamaBaseUrl: proxyUrl,
    activeModel: model,
    ...(numCtx ? { numCtx } : {}),
    onboardingCompleted: true,
    updates: { autoCheck: false },
    intelligence: { dualModelRouting: false },
    safety: {
      sandboxToWorkspace: true,
      // Tasks are offline, so results do not depend on what the web says that day.
      toolPolicies: { run_shell: 'allow', start_process: 'allow', web_search: 'deny', web_fetch: 'deny', http_request: 'deny' },
    },
  };
}

export function ottoCommand() {
  const cli = path.join(ROOT, 'dist-electron', 'electron', 'cli.js');
  if (!fs.existsSync(cli)) throw new Error('Otto is not built. Run: npm run build:electron');
  try {
    const bin = require('electron');
    if (typeof bin === 'string' && fs.existsSync(bin)) return { cmd: bin, args: [cli], env: { ELECTRON_RUN_AS_NODE: '1' }, runtime: 'electron' };
  } catch {
    // Electron's binary is not downloaded here; the CLI also runs on plain Node.
  }
  return { cmd: process.execPath, args: [cli], env: {}, runtime: `node ${process.version}` };
}

function readSession(home) {
  try {
    const all = JSON.parse(fs.readFileSync(path.join(home, '.simpleagent', 'sessions.json'), 'utf8'));
    const messages = all[0]?.messages ?? [];
    return messages.filter((m) => m.role === 'assistant');
  } catch {
    return [];
  }
}

/** One attempt at one task. `root` is reused so paired runs see identical paths in their prompts. */
export async function runAttempt({ task, root, upstream, model, seed, overrides, numCtx, expectedPass, agent, visible = false }) {
  const slot = path.join(root, 'slot');
  if (fs.existsSync(slot)) fs.rmSync(slot, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  const ws = path.join(slot, task.id);
  const home = path.join(slot, 'home');
  fs.mkdirSync(path.join(home, '.simpleagent'), { recursive: true });
  copyInto(path.join(task.dir, 'repo'), ws);
  const env = isolatedEnv(home, { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') });
  fs.mkdirSync(env.APPDATA, { recursive: true });
  fs.mkdirSync(env.LOCALAPPDATA, { recursive: true });

  const probe = await run(process.execPath, ['-e', '0'], { cwd: slot, env, timeoutMs: 60_000 });
  if (task.initGit) await initGit(ws, env);
  const before = snapshot(ws);
  const proxy = await startProxy({ upstream, seed });
  try {
    const config = mergeConfig(mergeConfig(baseConfig({ proxyUrl: proxy.url, model, numCtx }), task.configOverrides), overrides);
    fs.writeFileSync(path.join(home, '.simpleagent', 'config.json'), JSON.stringify(config));
    const args = [...agent.args, '-p', '-C', ws, '-s', task.stride, ...(task.activeFile ? ['--active-file', task.activeFile] : []), `${task.prompt}\n\n${RESULT_NOTE}`];
    const appLog = path.join(slot, 'app.log');
    const c = task.window && !visible ? windowCommand(agent.cmd, args) : { cmd: agent.cmd, args, env: {} };
    const forWindow = task.window ? windowEnv({ appLog, seed }) : {};
    const res = await run(c.cmd, c.args, { cwd: ws, env: { ...env, ...agent.env, ...forWindow, ...c.env }, timeoutMs: task.timeoutSec * 1000 });
    const after = snapshot(ws);
    const replies = readSession(home);
    const toolCalls = replies.flatMap((m) => m.toolCalls ?? []);
    const changed = changedFiles(before, after);
    const forbidden = forbiddenChanges(task, changed);

    const answered = proxy.calls.some((c) => c.completed);
    const lastError = [...proxy.calls].reverse().find((c) => c.error && c.error !== 'cancelled by Otto');
    // Ollama or the CLI failing says nothing about Otto's ability, so such runs are left out and can be repeated.
    const infra = res.spawnError || (!answered && !res.timedOut) || (res.code !== 0 && !res.timedOut && lastError);
    const graded = infra ? null : await grade(task, ws, { expectedPass, appLog, seed });
    return {
      task: task.id, taskHash: task.hash, category: task.category, split: task.split, model, seed,
      status: infra ? 'infra' : res.timedOut ? 'timeout' : 'finished',
      solved: Boolean(graded?.passed) && forbidden.length === 0,
      claim: parseClaim(replies.at(-1)?.content),
      wallMs: res.wallMs, spawnMs: probe.wallMs, exitCode: res.code,
      usage: summarizeCalls(proxy.calls),
      models: [...new Set(proxy.calls.map((c) => c.model))],
      inputHash: crypto.createHash('sha256').update(proxy.calls.map((c) => c.inputHash).join()).digest('hex').slice(0, 16),
      tools: {
        calls: toolCalls.length,
        errors: toolCalls.filter((t) => t.status === 'error').length,
        denied: toolCalls.filter((t) => t.status === 'denied').length,
      },
      // With what was asked for: "target snippet not found" says nothing without the snippet.
      failedCalls: toolCalls
        .filter((t) => t.status === 'error')
        .slice(0, 25)
        .map((t) => ({ name: t.name, args: JSON.stringify(t.arguments ?? {}).slice(0, 3000), result: String(t.result ?? '').slice(0, 800) })),
      nudges: proxy.nudges.map((n) => ({ call: n.call, text: n.text.slice(0, 1500) })),
      changed, forbidden,
      tests: graded && { pass: graded.pass, fail: graded.fail, expected: expectedPass },
      error: infra ? String(res.spawnError || lastError?.error || res.stderr.slice(-500) || 'no model reply') : null,
      log: { stdout: res.stdout.slice(-20_000), stderr: res.stderr.slice(-4000), grade: graded?.output ?? '', calls: proxy.calls, ...(fs.existsSync(appLog) ? { app: fs.readFileSync(appLog, 'utf8').slice(-4000) } : {}) },
    };
  } finally {
    await proxy.close();
  }
}

export { removeTempDir };
