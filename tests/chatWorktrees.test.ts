import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  OTTO_WORKTREES_DIR_NAME,
  createChatWorktreeDir,
  isInsideOttoWorktrees,
  listRecentWorkAreas,
  resolveOttoWorktreesRoot,
} from '../electron/chatWorktrees';
import type { ChatSession } from '../shared/types';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-chat-wt-'));
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

describe('chat worktrees & work-area picker', () => {
  it('resolves otto_worktrees inside Otto root for dev & writable packaged installs, with safe fallback', () => {
    const devApp = path.join(tmpRoot, 'dev-otto');
    fs.mkdirSync(devApp, { recursive: true });
    const devRoot = resolveOttoWorktreesRoot({ isPackaged: false, appPath: devApp, homeDir: tmpRoot });
    expect(devRoot).toBe(path.join(devApp, OTTO_WORKTREES_DIR_NAME));
    expect(fs.existsSync(devRoot)).toBe(true);

    const winPkg = path.join(tmpRoot, 'LocalAppData', 'Programs', 'Otto');
    fs.mkdirSync(winPkg, { recursive: true });
    const winRoot = resolveOttoWorktreesRoot({
      isPackaged: true,
      execPath: path.join(winPkg, 'Otto.exe'),
      homeDir: tmpRoot,
      platform: 'win32',
    });
    expect(winRoot).toBe(path.join(winPkg, OTTO_WORKTREES_DIR_NAME));

    // macOS packaged .app bundle is read-only -> falls back to ~/Otto/otto_worktrees
    const macHome = path.join(tmpRoot, 'mac-home');
    fs.mkdirSync(macHome, { recursive: true });
    const macRoot = resolveOttoWorktreesRoot({
      isPackaged: true,
      execPath: '/Applications/Otto.app/Contents/MacOS/Otto',
      homeDir: macHome,
      platform: 'darwin',
    });
    expect(macRoot).toBe(path.join(macHome, 'Otto', OTTO_WORKTREES_DIR_NAME));
  });

  it('creates unique worktree subfolders inside otto_worktrees and detects containment', () => {
    const root = path.join(tmpRoot, 'root-a', OTTO_WORKTREES_DIR_NAME);
    const a = createChatWorktreeDir({ worktreesRoot: root, label: 'Build Todo App!' });
    const b = createChatWorktreeDir({ worktreesRoot: root });
    expect(fs.statSync(a.path).isDirectory()).toBe(true);
    expect(fs.statSync(b.path).isDirectory()).toBe(true);
    expect(a.path).not.toBe(b.path);
    expect(a.name).toMatch(/^build-todo-app-[0-9a-f]{4}$/);
    expect(b.name).toMatch(/^chat-\d{8}-\d{4}-[0-9a-f]{4}$/);
    expect(isInsideOttoWorktrees(a.path, root)).toBe(true);
    expect(isInsideOttoWorktrees(tmpRoot, root)).toBe(false);
  });

  it('lists unique existing recent repos/folders while excluding scratch otto_worktrees folders', () => {
    const worktreesRoot = path.join(tmpRoot, 'wt-list', OTTO_WORKTREES_DIR_NAME);
    const scratch = createChatWorktreeDir({ worktreesRoot, label: 'scratch' }).path;
    const repoA = path.join(tmpRoot, 'my-git-repo');
    const folderB = path.join(tmpRoot, 'plain-folder');
    const deleted = path.join(tmpRoot, 'gone-folder');
    fs.mkdirSync(path.join(repoA, '.git'), { recursive: true });
    fs.mkdirSync(folderB, { recursive: true });

    const sessions: ChatSession[] = [
      { id: 's1', title: 'Scratch', createdAt: 1, updatedAt: 300, model: 'm', messages: [], workspacePath: scratch, workspaceKind: 'scratch' },
      { id: 's2', title: 'Repo', createdAt: 1, updatedAt: 200, model: 'm', messages: [], workspacePath: repoA, workspaceKind: 'folder' },
    ];

    const list = listRecentWorkAreas({
      sessions,
      allowedPaths: [scratch, folderB, deleted, repoA],
      currentWorkspace: scratch,
      worktreesRoot,
    });
    expect(list.map((r) => ({ name: r.name, isGitRepo: r.isGitRepo }))).toEqual([
      { name: 'my-git-repo', isGitRepo: true },
      { name: 'plain-folder', isGitRepo: false },
    ]);
  });
});
