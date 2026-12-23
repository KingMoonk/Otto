import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentConfig } from '../shared/types';
import { withoutSecrets } from './commandEnv';
import { findNativeHelper } from './nativeHelper';
import { posixLock, tooBroad, tryPosixLock } from './posixLock';

/**
 * Runs the model's commands so that the system itself lets them write only to the project folder (see
 * native/otto-helper/src/lock.rs for Windows, posixLock.ts for macOS and Linux). If the lock is on but cannot be applied, the command does not run.
 *
 * Not covered: reading files, the network, files hard-linked into the project from elsewhere (pnpm's
 * store), and whatever the user later runs from the project themselves.
 */

/** What a command started for the model may see and change. */
export interface CommandPolicy {
  allowedSecrets?: string[];
  workspace?: string;
  lock?: boolean;
}

export function policyFor(config: AgentConfig): CommandPolicy {
  return { allowedSecrets: config.safety.commandSecrets, workspace: config.workspacePath, lock: config.safety.lockCommands === true };
}

let dataDir = path.join(os.homedir(), '.simpleagent');
let folders: Set<string> | null = null;
const inProgress = new Map<string, Promise<void>>();

/** Where the list of locked folders and their caches live. */
export function setLockDataDir(dir: string): void {
  if (dir === dataDir) return;
  dataDir = dir;
  folders = null;
}

const isWin = os.platform() === 'win32';
// Linux can have both /a and /A.
const keyOf = (dir: string) => (os.platform() === 'linux' ? path.resolve(dir) : path.resolve(dir).toLowerCase());
const listFile = () => path.join(dataDir, 'locked-folders.json');

function lockedFolders(): Set<string> {
  if (!folders) {
    try {
      folders = new Set(JSON.parse(fs.readFileSync(listFile(), 'utf8')) as string[]);
    } catch {
      folders = new Set();
    }
  }
  return folders;
}

function saveFolders(): void {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(listFile(), JSON.stringify([...lockedFolders()]));
}

function helper(args: string[], timeout: number): Promise<void> {
  const exe = findNativeHelper();
  if (!exe) return Promise.reject(new Error('Otto\'s helper program is missing. Reinstall Otto'));
  return new Promise((resolve, reject) => {
    execFile(exe, args, { windowsHide: true, timeout }, (err, _out, stderr) => {
      if (err) reject(new Error(String(stderr).replace(/^otto-lock:\s*/, '').trim() || err.message));
      else resolve();
    });
  });
}

/** One private temp and download-cache folder per project, as the usual ones are outside the lock. */
function privateDir(workspace: string): string {
  return path.join(dataDir, 'command-lock', crypto.createHash('sha256').update(keyOf(workspace)).digest('hex').slice(0, 16));
}

/**
 * Call before starting commands. On Windows, turning the lock on marks the project folder once, which
 * takes a few seconds in a big project; turning it off removes the mark.
 */
export async function prepareCommands(policy: CommandPolicy): Promise<void> {
  if (!policy.workspace) {
    if (policy.lock) throw new Error('Commands are locked to the project folder, but no project is open.');
    return;
  }
  const { workspace } = policy;
  const key = keyOf(workspace);
  const running = inProgress.get(key);
  if (running) await running.catch(() => undefined);
  if (Boolean(policy.lock) === lockedFolders().has(key)) return;
  const work = (async () => {
    if (policy.lock) {
      const dir = privateDir(workspace);
      fs.mkdirSync(path.join(dir, 'tmp'), { recursive: true });
      if (isWin) {
        await helper(['mark', '--never', dataDir, workspace], 10 * 60_000);
        await helper(['mark', dir], 60_000);
      } else {
        const broad = tooBroad(workspace, [dataDir]);
        if (broad) throw new Error(broad);
        await tryPosixLock({ write: [workspace, dir], protect: [path.join(workspace, '.git')] });
      }
      lockedFolders().add(key);
    } else {
      if (isWin && fs.existsSync(workspace)) await helper(['unlock', workspace], 10 * 60_000);
      lockedFolders().delete(key);
    }
    saveFolders();
  })();
  inProgress.set(key, work);
  try {
    await work;
  } catch (err) {
    // Without the lock the old mark does no harm to the command itself, so only locking must succeed.
    if (policy.lock) throw new Error(`Otto did not run this: commands are locked to the project folder, and the lock failed. ${(err as Error).message}.`);
  } finally {
    inProgress.delete(key);
  }
}

export interface Launch {
  exe: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

/** The command to really start. Call `prepareCommands` first. */
export function launchFor(exe: string, args: string[], env: NodeJS.ProcessEnv, policy: CommandPolicy, keepOpen = false): Launch {
  const clean = withoutSecrets(env, policy.allowedSecrets);
  if (!policy.lock) return { exe, args, env: clean };
  const { workspace } = policy;
  const lock = isWin ? findNativeHelper() : 'system';
  if (!workspace || !lock || !lockedFolders().has(keyOf(workspace))) throw new Error('Otto did not run this: the lock on commands is not ready.');
  const dir = privateDir(workspace);
  const cache = (name: string) => path.join(dir, name);
  const own: Record<string, string> = {
    TEMP: cache('tmp'), TMP: cache('tmp'), ...(isWin ? {} : { TMPDIR: cache('tmp') }),
    npm_config_cache: cache('npm'), YARN_CACHE_FOLDER: cache('yarn'), PIP_CACHE_DIR: cache('pip'), UV_CACHE_DIR: cache('uv'),
    CARGO_HOME: cache('cargo'), GOCACHE: cache('go-build'), GOMODCACHE: cache('go-mod'), NUGET_PACKAGES: cache('nuget'), electron_config_cache: cache('electron'),
  };
  // Windows ignores case in names, so a user's NPM_CONFIG_CACHE would win over npm_config_cache.
  const ownNames = new Set(Object.keys(own).map((n) => n.toUpperCase()));
  for (const name of Object.keys(clean)) if (ownNames.has(name.toUpperCase())) delete clean[name];
  const git = path.join(workspace, '.git');
  if (!isWin) return { ...posixLock({ write: [workspace, dir], protect: [git] }, exe, args), env: { ...clean, ...own } };
  return {
    exe: lock,
    args: ['lock', ...(keepOpen ? ['--keep-open'] : []), '--write', workspace, '--write', dir, '--never', dataDir, '--protect', git, '--', exe, ...args],
    env: { ...clean, ...own },
  };
}

/**
 * Git reads Otto does by itself. A repository made by a locked command can carry settings that start
 * programs, so in a locked project these run locked too, with nothing to write to.
 */
export function gitLaunch(args: string[], workspace: string): { exe: string; args: string[] } {
  if (!lockedFolders().has(keyOf(workspace))) return { exe: 'git', args };
  if (!isWin) return posixLock({ write: [], protect: [workspace] }, 'git', args);
  const lock = findNativeHelper();
  if (!lock) return { exe: 'git', args };
  return { exe: lock, args: ['lock', '--protect', path.join(workspace, '.git'), '--', 'git', ...args] };
}

const DENIED = /access (to the path .{0,300} )?is denied|permission denied|operation not permitted|read-only file system|\bEPERM\b|\bEACCES\b|\bEROFS\b|UnauthorizedAccess|PermissionError|\[WinError 5\]/i;

/** Explains a refusal by the lock, so the model does not keep trying. */
export function lockHint(output: string, policy: CommandPolicy): string {
  if (!policy.lock || !DENIED.test(output)) return '';
  // Without a name, macOS puts the file in the shared temp folder whatever TMPDIR says.
  const temp = /\bmktemp\b/.test(output) ? ' For temporary files use mktemp "$TMPDIR/name.XXXXXX".' : '';
  return 'Commands are locked to the project folder: they cannot write anywhere else, install globally, or change .git (so no commits). Do the work inside the project. If it cannot be done there, say so and let the user do that step or turn off "Lock commands to the project folder" under Permissions.' + temp;
}
