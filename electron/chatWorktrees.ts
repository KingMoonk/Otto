import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChatSession, RecentWorkArea } from '../shared/types';

export const OTTO_WORKTREES_DIR_NAME = 'otto_worktrees';

function isWritableDir(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.otto-probe-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the `<ottoRoot>/otto_worktrees` directory where fresh new chats get isolated
 * scratch folders so new chats never accidentally pollute the previous repo/workspace.
 *
 * - Dev checkout (`!isPackaged`): `<appPath>/otto_worktrees` (ignored by `.gitignore`).
 * - Packaged install: `~/Otto/otto_worktrees`. Never inside the install folder: an update or an
 *   uninstall deletes everything in there, including the files a chat made.
 */
export function resolveOttoWorktreesRoot(opts?: {
  isPackaged?: boolean;
  appPath?: string;
  homeDir?: string;
}): string {
  const isPackaged = opts?.isPackaged ?? false;
  const homeDir = opts?.homeDir ?? os.homedir();

  const candidates: string[] = [];
  if (!isPackaged && opts?.appPath) {
    candidates.push(path.join(path.resolve(opts.appPath), OTTO_WORKTREES_DIR_NAME));
  }
  candidates.push(path.join(homeDir, 'Otto', OTTO_WORKTREES_DIR_NAME));

  for (const candidate of candidates) {
    if (isWritableDir(candidate)) return candidate;
  }
  const fallback = candidates[candidates.length - 1];
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

/**
 * `<execDir>/otto_worktrees`, where installed versions up to 1.1.0 kept chat folders, or null when
 * there is none. Chats still point there, so it stays usable; the installer (build/installer.nsh)
 * carries it across updates. New folders are never made in it.
 */
export function legacyOttoWorktreesRoot(opts: { isPackaged: boolean; execPath: string }): string | null {
  if (!opts.isPackaged) return null;
  const dir = path.join(path.dirname(path.resolve(opts.execPath)), OTTO_WORKTREES_DIR_NAME);
  try {
    return fs.statSync(dir).isDirectory() ? dir : null;
  } catch {
    return null;
  }
}

function slugifyLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28);
}

/** Creates a brand-new unique worktree subfolder inside `otto_worktrees`. */
export function createChatWorktreeDir(params: {
  worktreesRoot: string;
  label?: string;
  now?: Date;
}): { path: string; name: string; worktreesRoot: string } {
  const root = path.resolve(params.worktreesRoot);
  fs.mkdirSync(root, { recursive: true });

  const d = params.now ?? new Date();
  const stamp = [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
    '-',
    String(d.getHours()).padStart(2, '0'),
    String(d.getMinutes()).padStart(2, '0'),
  ].join('');
  const slug = params.label ? slugifyLabel(params.label) : '';
  const suffix = crypto.randomBytes(2).toString('hex');
  const baseName = slug ? `${slug}-${suffix}` : `chat-${stamp}-${suffix}`;

  let folderName = baseName;
  let fullPath = path.join(root, folderName);
  let attempt = 1;
  while (fs.existsSync(fullPath)) {
    folderName = `${baseName}-${attempt++}`;
    fullPath = path.join(root, folderName);
  }
  fs.mkdirSync(fullPath, { recursive: true });
  return { path: fullPath, name: folderName, worktreesRoot: root };
}

/** True when `folderPath` lives inside `otto_worktrees`. */
export function isInsideOttoWorktrees(folderPath: string, worktreesRoot: string): boolean {
  if (!folderPath || !worktreesRoot) return false;
  const norm = (p: string) => path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const target = norm(folderPath);
  const root = norm(worktreesRoot);
  return target === root || target.startsWith(`${root}/`);
}

/**
 * Collects unique, existing user project/repo folders (excluding temporary `otto_worktrees`
 * scratch folders) for the New Chat work-area picker, sorted most-recent first.
 */
export function listRecentWorkAreas(params: {
  sessions: ChatSession[];
  allowedPaths: string[];
  currentWorkspace?: string;
  /** Every folder that holds scratch folders: the current one and, on older installs, the legacy one. */
  worktreesRoots: string[];
  limit?: number;
}): RecentWorkArea[] {
  const limit = params.limit ?? 10;
  const seen = new Set<string>();
  const out: RecentWorkArea[] = [];

  const consider = (rawPath: string | undefined) => {
    if (!rawPath || out.length >= limit) return;
    const resolved = path.resolve(rawPath);
    if (params.worktreesRoots.some((root) => isInsideOttoWorktrees(resolved, root))) return;
    const key = resolved.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (seen.has(key)) return;
    try {
      if (!fs.statSync(resolved).isDirectory()) return;
    } catch {
      return;
    }
    seen.add(key);
    const isGitRepo = fs.existsSync(path.join(resolved, '.git'));
    const name = path.basename(resolved) || resolved;
    out.push({ path: resolved, name, isGitRepo });
  };

  // 1. Current real workspace (if outside otto_worktrees)
  consider(params.currentWorkspace);

  // 2. Most recently active chat sessions with explicit repo/folder workspaces
  const sortedSessions = [...params.sessions].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  for (const s of sortedSessions) {
    if (s.workspacePath && s.workspaceKind !== 'scratch') {
      consider(s.workspacePath);
    }
  }

  // 3. Previously opened/allowed workspace paths from config
  for (const p of params.allowedPaths || []) {
    consider(p);
  }

  return out;
}

function runGit(cwd: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  try {
    const out = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: 20_000,
    });
    return { ok: true, stdout: out.trim(), stderr: '' };
  } catch (err) {
    const e = err as { stdout?: Buffer | string; stderr?: Buffer | string; message?: string };
    return {
      ok: false,
      stdout: String(e.stdout || '').trim(),
      stderr: String(e.stderr || e.message || 'git command failed').trim(),
    };
  }
}

/**
 * Creates a true isolated Git worktree inside `<ottoRoot>/otto_worktrees` on a fresh `otto/...`
 * branch so a chat can freely edit a git repo without touching the main checkout.
 */
export function createGitChatWorktree(params: {
  repoPath: string;
  worktreesRoot: string;
  label?: string;
}): {
  ok: boolean;
  path?: string;
  name?: string;
  branch?: string;
  sourceRepo?: string;
  error?: string;
} {
  const repo = path.resolve(params.repoPath);
  if (!fs.existsSync(path.join(repo, '.git'))) {
    return { ok: false, error: 'Selected folder is not a Git repository.' };
  }
  const headCheck = runGit(repo, ['rev-parse', '--verify', 'HEAD']);
  if (!headCheck.ok) {
    return { ok: false, error: 'Git repository has no commits yet (commit once before creating a worktree).' };
  }

  const root = path.resolve(params.worktreesRoot);
  fs.mkdirSync(root, { recursive: true });

  const repoSlug = slugifyLabel(path.basename(repo)) || 'repo';
  const labelSlug = params.label ? slugifyLabel(params.label) : '';
  const suffix = crypto.randomBytes(2).toString('hex');
  const folderName = `git-${repoSlug}-${labelSlug ? `${labelSlug}-` : ''}${suffix}`;
  const branch = `otto/${labelSlug || repoSlug}-${suffix}`;
  const wtPath = path.join(root, folderName);

  const add = runGit(repo, ['worktree', 'add', '-b', branch, wtPath, 'HEAD']);
  if (!add.ok) {
    return { ok: false, error: add.stderr || 'Failed to create Git worktree.' };
  }
  return { ok: true, path: wtPath, name: folderName, branch, sourceRepo: repo };
}

/**
 * Merge and discard delete `wt` recursively, so only accept a worktree Otto made: an `otto/` branch and
 * a linked worktree (its `.git` is a file) or a leftover `otto_worktrees/git-*` folder, never the source
 * repo or a folder containing it. Returns the reason to refuse, or null when it is safe.
 */
function unsafeWorktreeReason(sourceRepo: string, worktreePath: string, branch: string): string | null {
  if (!sourceRepo?.trim() || !worktreePath?.trim()) return 'Source repository or worktree path is missing.';
  const wt = path.resolve(worktreePath);
  if (isInsideOttoWorktrees(sourceRepo, wt)) return `${wt} is or contains the source repository, not a worktree.`;
  if (!branch?.startsWith('otto/')) return `"${branch}" is not a branch Otto created.`;
  if (!fs.existsSync(wt)) return null;
  const isLinked = fs.statSync(path.join(wt, '.git'), { throwIfNoEntry: false })?.isFile() ?? false;
  const isOttoFolder =
    path.basename(path.dirname(wt)).toLowerCase() === OTTO_WORKTREES_DIR_NAME && path.basename(wt).startsWith('git-');
  return isLinked || isOttoFolder ? null : `${wt} is not a worktree Otto created.`;
}

/**
 * Commits any uncommitted changes in a chat's Git worktree, merges the branch cleanly back into
 * the source repo's current branch, and cleans up the worktree and temp branch on success.
 */
export function mergeGitChatWorktree(params: {
  sourceRepo: string;
  worktreePath: string;
  branch: string;
  commitMessage?: string;
}): { ok: boolean; mergedCommits?: boolean; message: string } {
  const unsafe = unsafeWorktreeReason(params.sourceRepo, params.worktreePath, params.branch);
  if (unsafe) return { ok: false, message: `Merge refused: ${unsafe}` };
  const repo = path.resolve(params.sourceRepo);
  const wt = path.resolve(params.worktreePath);
  if (!fs.existsSync(repo) || !fs.existsSync(wt)) {
    return { ok: false, message: 'Source repository or worktree folder no longer exists.' };
  }

  // The worktree is deleted after the merge, so stop unless everything in it is known to be on the branch.
  const head = runGit(wt, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (!head.ok || head.stdout !== params.branch) {
    return {
      ok: false,
      message: `The worktree is on "${head.stdout || 'an unknown branch'}" instead of ${params.branch}, so merging would leave work behind. Switch it back first.`,
    };
  }

  // Auto-commit dirty changes inside the worktree so nothing is left behind
  const st = runGit(wt, ['status', '--porcelain']);
  if (!st.ok) return { ok: false, message: `Could not check the worktree for changes: ${st.stderr}` };
  if (st.stdout.trim().length > 0) {
    const addRes = runGit(wt, ['add', '-A']);
    if (!addRes.ok) return { ok: false, message: `Could not stage worktree changes: ${addRes.stderr}` };
    const msg = params.commitMessage || `otto: worktree changes from ${params.branch}`;
    const commitRes = runGit(wt, [
      '-c', 'user.name=Otto',
      '-c', 'user.email=otto@local',
      'commit', '-m', msg,
    ]);
    if (!commitRes.ok) return { ok: false, message: `Could not commit worktree changes: ${commitRes.stderr}` };
  }

  const mergeRes = runGit(repo, [
    '-c', 'user.name=Otto',
    '-c', 'user.email=otto@local',
    'merge', '--no-ff', params.branch, '-m', `Merge ${params.branch} into workspace`,
  ]);
  if (!mergeRes.ok) {
    runGit(repo, ['merge', '--abort']);
    return {
      ok: false,
      message: `Merge conflict or dirty checkout in ${path.basename(repo)} — aborted cleanly so your worktree is untouched. (${mergeRes.stderr})`,
    };
  }

  const removeRes = runGit(repo, ['worktree', 'remove', '--force', wt]);
  if (!removeRes.ok && fs.existsSync(wt)) {
    try {
      fs.rmSync(wt, { recursive: true, force: true });
    } catch {
      // handled below
    }
    runGit(repo, ['worktree', 'prune']);
  }
  runGit(repo, ['branch', '-d', params.branch]);
  const leftover = fs.existsSync(wt);
  return {
    ok: true,
    mergedCommits: true,
    message: leftover
      ? `Merged ${params.branch} into ${path.basename(repo)}, though ${path.basename(wt)} is still held open by another process and can be removed once closed.`
      : `Merged ${params.branch} into ${path.basename(repo)} and cleaned up worktree.`,
  };
}

/** Removes an isolated chat Git worktree and deletes its temporary `otto/...` branch. */
export function discardGitChatWorktree(params: {
  sourceRepo: string;
  worktreePath: string;
  branch: string;
}): { ok: boolean; message: string } {
  const unsafe = unsafeWorktreeReason(params.sourceRepo, params.worktreePath, params.branch);
  if (unsafe) return { ok: false, message: `Discard refused: ${unsafe}` };
  const repo = path.resolve(params.sourceRepo);
  const wt = path.resolve(params.worktreePath);
  let lastErr = '';
  if (fs.existsSync(repo)) {
    const rem = runGit(repo, ['worktree', 'remove', '--force', wt]);
    if (!rem.ok && rem.stderr) lastErr = rem.stderr;
  }
  if (fs.existsSync(wt)) {
    try {
      fs.rmSync(wt, { recursive: true, force: true });
      if (fs.existsSync(repo)) runGit(repo, ['worktree', 'prune']);
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err);
    }
  }
  if (fs.existsSync(repo) && params.branch) {
    runGit(repo, ['branch', '-D', params.branch]);
  }
  if (fs.existsSync(wt)) {
    return {
      // The branch is gone and files are partly deleted, so the chat must leave this folder either way.
      ok: true,
      message: `Discarded ${params.branch}, but folder ${path.basename(wt)} could not be fully removed (${lastErr || 'files may be in use'}). Delete it once it is closed.`,
    };
  }
  return { ok: true, message: `Discarded worktree ${params.branch || path.basename(wt)}.` };
}

/** Deletes a scratch folder inside `otto_worktrees` ONLY if it is completely empty. */
export function removeScratchWorktreeIfEmpty(params: {
  folderPath: string;
  worktreesRoot: string;
}): boolean {
  if (!params.folderPath || !isInsideOttoWorktrees(params.folderPath, params.worktreesRoot)) {
    return false;
  }
  const resolved = path.resolve(params.folderPath);
  const root = path.resolve(params.worktreesRoot);
  if (resolved.toLowerCase() === root.toLowerCase()) return false;
  try {
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return false;
    const entries = fs.readdirSync(resolved);
    if (entries.length > 0) return false;
    fs.rmdirSync(resolved);
    return true;
  } catch {
    return false;
  }
}

/** Prunes empty unreferenced scratch folders inside `otto_worktrees`. */
export function pruneEmptyScratchWorktrees(params: {
  worktreesRoot: string;
  keepPaths?: string[];
}): string[] {
  const root = path.resolve(params.worktreesRoot);
  if (!fs.existsSync(root)) return [];
  const keep = new Set(
    (params.keepPaths || []).map((p) => path.resolve(p).replace(/\\/g, '/').toLowerCase())
  );
  const removed: string[] = [];
  try {
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      if (ent.name.startsWith('git-')) continue; // leave git worktrees alone
      const full = path.join(root, ent.name);
      if (keep.has(full.replace(/\\/g, '/').toLowerCase())) continue;
      if (removeScratchWorktreeIfEmpty({ folderPath: full, worktreesRoot: root })) {
        removed.push(full);
      }
    }
  } catch {
    // ignore
  }
  return removed;
}

/** Copies all contents of a scratch worktree into a permanent project destination folder. */
export function promoteScratchWorktree(params: {
  scratchPath: string;
  destinationDir: string;
  worktreesRoot: string;
}): { ok: boolean; destination?: string; copiedFiles: number; error?: string } {
  if (!isInsideOttoWorktrees(params.scratchPath, params.worktreesRoot)) {
    return { ok: false, copiedFiles: 0, error: 'Current work area is not a scratch worktree.' };
  }
  const src = path.resolve(params.scratchPath);
  const dst = path.resolve(params.destinationDir);
  const srcLower = src.toLowerCase();
  const dstLower = dst.toLowerCase();
  const srcPrefix = srcLower.endsWith(path.sep) ? srcLower : `${srcLower}${path.sep}`;
  if (srcLower === dstLower || dstLower.startsWith(srcPrefix)) {
    return { ok: false, copiedFiles: 0, error: 'Choose a destination outside the scratch folder.' };
  }
  try {
    fs.mkdirSync(dst, { recursive: true });
    let copied = 0;
    const entries = fs.readdirSync(src);
    for (const name of entries) {
      fs.cpSync(path.join(src, name), path.join(dst, name), { recursive: true, force: true });
      copied += 1;
    }
    return { ok: true, destination: dst, copiedFiles: copied };
  } catch (err) {
    return { ok: false, copiedFiles: 0, error: err instanceof Error ? err.message : String(err) };
  }
}
