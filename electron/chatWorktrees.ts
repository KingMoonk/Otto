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
 * - Packaged install: `<execDir>/otto_worktrees` when writable (e.g. `%LOCALAPPDATA%\Programs\Otto\otto_worktrees`),
 *   falling back to `~/Otto/otto_worktrees` on read-only installs (macOS `.app` bundles / `Program Files`).
 */
export function resolveOttoWorktreesRoot(opts?: {
  isPackaged?: boolean;
  appPath?: string;
  execPath?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
}): string {
  const isPackaged = opts?.isPackaged ?? false;
  const homeDir = opts?.homeDir ?? os.homedir();
  const platform = opts?.platform ?? process.platform;

  const candidates: string[] = [];
  if (!isPackaged && opts?.appPath) {
    candidates.push(path.join(path.resolve(opts.appPath), OTTO_WORKTREES_DIR_NAME));
  } else if (isPackaged && opts?.execPath && platform !== 'darwin') {
    const execDir = path.dirname(path.resolve(opts.execPath));
    const lower = execDir.toLowerCase();
    // Skip system-protected Program Files directories that aren't user-writable
    if (!lower.includes('\\program files\\') && !lower.includes('\\program files (x86)\\')) {
      candidates.push(path.join(execDir, OTTO_WORKTREES_DIR_NAME));
    }
  }
  candidates.push(path.join(homeDir, 'Otto', OTTO_WORKTREES_DIR_NAME));

  for (const candidate of candidates) {
    if (isWritableDir(candidate)) return candidate;
  }
  const fallback = candidates[candidates.length - 1];
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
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
  worktreesRoot: string;
  limit?: number;
}): RecentWorkArea[] {
  const limit = params.limit ?? 10;
  const seen = new Set<string>();
  const out: RecentWorkArea[] = [];

  const consider = (rawPath: string | undefined) => {
    if (!rawPath || out.length >= limit) return;
    const resolved = path.resolve(rawPath);
    if (isInsideOttoWorktrees(resolved, params.worktreesRoot)) return;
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
