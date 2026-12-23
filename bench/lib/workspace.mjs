import { execFile, execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listFiles } from './tasks.mjs';

/** Folders that tools create on their own; they are not edits to the project. */
const NOT_PROJECT = new Set(['.git', 'node_modules', '.simpleagent', '.otto', '__pycache__']);

export function makeTempDir(label) {
  return fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), `otto-bench-${label}-`));
}

/**
 * The run folder's path ends up in the model's prompt, so it is the same every time; a random name would
 * make a repeated run differ from the first. Only one benchmark can use it at once.
 */
export function claimRunDir(dir = path.join(fs.realpathSync(os.tmpdir()), 'otto-bench-run')) {
  const owner = path.join(dir, 'pid');
  if (fs.existsSync(dir)) {
    const pid = fs.existsSync(owner) ? Number(fs.readFileSync(owner, 'utf8')) : 0;
    if (pid && isAlive(pid) && !startedAfter(pid, fs.statSync(owner).mtimeMs)) throw new Error(`Another benchmark is running (process ${pid}). If not, delete ${dir}`);
    if (!removeTempDir(dir)) throw new Error(`Could not clear ${dir}; a program from an earlier run may still be using it.`);
  }
  fs.mkdirSync(dir);
  fs.writeFileSync(owner, String(process.pid));
  return dir;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** The system gives numbers of ended processes to new ones: one that is younger than the lock did not write it. */
function startedAfter(pid, time) {
  try {
    const out =
      process.platform === 'win32'
        ? execFileSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString('o')`], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
        : execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
    return Date.parse(out.trim()) > time + 2000;
  } catch {
    return false; // unknown: keep the lock
  }
}

/** Deletes a benchmark temp folder, and nothing else. */
export function removeTempDir(dir) {
  if (!path.basename(dir).startsWith('otto-bench-')) throw new Error(`Not a benchmark folder: ${dir}`);
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    return true;
  } catch {
    return false; // Windows still has a file open; the caller reports the leftover.
  }
}

export function copyInto(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  if (fs.existsSync(src)) fs.cpSync(src, dst, { recursive: true, force: true });
}

/** Environment for the agent and tests: own home folder, no inherited credentials. */
export function isolatedEnv(home, extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/token|secret|passw|api_?key|credential|^(aws|azure|gh|github|npm_config|claude|anthropic|openai|orca|otto)_/i.test(k)) continue;
    if (/^(node_options|vitest.*|ollama_host|home|userprofile|homedrive|homepath|electron_run_as_node)$/i.test(k)) continue;
    env[k] = v;
  }
  return {
    ...env, HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'), NO_COLOR: '1', ...extra,
  };
}

export function run(cmd, args, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    const started = performance.now();
    const child = spawn(cmd, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const finish = (code, spawnError = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, spawnError, wallMs: Math.round(performance.now() - started) });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      void killTree(child.pid).then(() => setTimeout(() => finish(null), 2000));
    }, timeoutMs);
    child.stdout.on('data', (d) => (stdout = (stdout + d).slice(-400_000)));
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-100_000)));
    child.on('error', (err) => finish(null, err.message));
    child.on('close', (code) => finish(code));
    // A program the agent left running can hold the pipes open after Otto itself exits.
    child.on('exit', (code) => setTimeout(() => finish(code), 3000));
  });
}

function killTree(pid) {
  return new Promise((resolve) => {
    if (!pid) return resolve();
    if (process.platform === 'win32') {
      // taskkill can fail with "Call cancelled" on a busy PC, and a program left running keeps its folder locked.
      const helper = fileURLToPath(new URL('../../build/otto-helper.exe', import.meta.url));
      execFile(helper, ['stop', String(pid)], { windowsHide: true, timeout: 15_000 }, (failed) => {
        if (!failed) return resolve();
        execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 15_000 }, (refused) => {
          try {
            if (refused) process.kill(pid);
          } catch {
            // already gone
          }
          resolve();
        });
      });
      return;
    }
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // already gone
    }
    resolve();
  });
}

export async function initGit(dir, env) {
  const git = (...args) => run('git', args, { cwd: dir, env, timeoutMs: 60_000 });
  const steps = [
    ['init', '-q', '-b', 'main'], ['config', 'user.name', 'Bench'], ['config', 'user.email', 'bench@example.invalid'],
    ['config', 'core.autocrlf', 'false'], ['add', '-A'], ['commit', '-q', '-m', 'start'],
  ];
  for (const s of steps) {
    const r = await git(...s);
    if (r.code !== 0) throw new Error(`git ${s[0]} failed: ${r.stderr || r.spawnError || 'timed out'}`);
  }
}

export function snapshot(dir) {
  const out = new Map();
  for (const f of listFiles(dir, NOT_PROJECT)) {
    try {
      out.set(f, crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex'));
    } catch {
      out.set(f, 'unreadable');
    }
  }
  return out;
}

/** Compared by content, not through git: the agent can commit, or rewrite the repository's history. */
export function changedFiles(before, after) {
  const all = new Set([...before.keys(), ...after.keys()]);
  return [...all].filter((f) => before.get(f) !== after.get(f)).sort();
}
