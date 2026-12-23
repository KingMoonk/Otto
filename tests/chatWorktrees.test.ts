import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  OTTO_WORKTREES_DIR_NAME,
  createChatWorktreeDir,
  createGitChatWorktree,
  discardGitChatWorktree,
  isInsideOttoWorktrees,
  legacyOttoWorktreesRoot,
  listRecentWorkAreas,
  mergeGitChatWorktree,
  promoteScratchWorktree,
  pruneEmptyScratchWorktrees,
  removeScratchWorktreeIfEmpty,
  resolveOttoWorktreesRoot,
} from '../electron/chatWorktrees';
import type { ChatSession } from '../shared/types';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-chat-wt-'));
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

describe('chat worktrees & work-area picker', () => {
  it('resolves otto_worktrees inside Otto root for dev, and in the home folder for installs (updates wipe the install folder)', () => {
    const devApp = path.join(tmpRoot, 'dev-otto');
    fs.mkdirSync(devApp, { recursive: true });
    const devRoot = resolveOttoWorktreesRoot({ isPackaged: false, appPath: devApp, homeDir: tmpRoot });
    expect(devRoot).toBe(path.join(devApp, OTTO_WORKTREES_DIR_NAME));
    expect(fs.existsSync(devRoot)).toBe(true);

    const home = path.join(tmpRoot, 'home');
    fs.mkdirSync(home, { recursive: true });
    const root = resolveOttoWorktreesRoot({ isPackaged: true, appPath: devApp, homeDir: home });
    expect(root).toBe(path.join(home, 'Otto', OTTO_WORKTREES_DIR_NAME));
  });

  it('still finds the folder older installs kept inside the install folder, and never makes one there', () => {
    const install = path.join(tmpRoot, 'LocalAppData', 'Programs', 'Otto');
    fs.mkdirSync(install, { recursive: true });
    const execPath = path.join(install, 'Otto.exe');
    expect(legacyOttoWorktreesRoot({ isPackaged: true, execPath })).toBeNull();
    expect(fs.readdirSync(install)).toEqual([]);

    const legacy = path.join(install, OTTO_WORKTREES_DIR_NAME);
    const oldChat = createChatWorktreeDir({ worktreesRoot: legacy, label: 'old chat' }).path;
    expect(legacyOttoWorktreesRoot({ isPackaged: true, execPath })).toBe(legacy);
    expect(legacyOttoWorktreesRoot({ isPackaged: false, execPath })).toBeNull();

    // A chat folder from the old place is still scratch, not a project of the user's.
    const areas = listRecentWorkAreas({
      sessions: [],
      allowedPaths: [oldChat],
      worktreesRoots: [path.join(tmpRoot, 'elsewhere'), legacy],
    });
    expect(areas).toEqual([]);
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
      worktreesRoots: [worktreesRoot],
    });
    expect(list.map((r) => ({ name: r.name, isGitRepo: r.isGitRepo }))).toEqual([
      { name: 'my-git-repo', isGitRepo: true },
      { name: 'plain-folder', isGitRepo: false },
    ]);
  });

  it('prunes empty scratch folders safely and promotes populated scratch folders to a project dir', () => {
    const wtRoot = path.join(tmpRoot, 'prune-test', OTTO_WORKTREES_DIR_NAME);
    const emptyA = createChatWorktreeDir({ worktreesRoot: wtRoot, label: 'empty-a' }).path;
    const keepEmpty = createChatWorktreeDir({ worktreesRoot: wtRoot, label: 'keep-empty' }).path;
    const populated = createChatWorktreeDir({ worktreesRoot: wtRoot, label: 'real-app' }).path;
    fs.writeFileSync(path.join(populated, 'app.ts'), 'export const x = 42;\n', 'utf8');

    // Non-empty scratch is never removed by removeScratchWorktreeIfEmpty
    expect(removeScratchWorktreeIfEmpty({ folderPath: populated, worktreesRoot: wtRoot })).toBe(false);
    expect(fs.existsSync(populated)).toBe(true);

    // Pruning removes unreferenced emptyA, keeps referenced keepEmpty and non-empty populated
    const removed = pruneEmptyScratchWorktrees({ worktreesRoot: wtRoot, keepPaths: [keepEmpty] });
    expect(removed).toEqual([emptyA]);
    expect(fs.existsSync(emptyA)).toBe(false);
    expect(fs.existsSync(keepEmpty)).toBe(true);
    expect(fs.existsSync(populated)).toBe(true);

    // Promote copies files into a permanent destination folder
    const dest = path.join(tmpRoot, 'promoted-project');
    const promoted = promoteScratchWorktree({ scratchPath: populated, destinationDir: dest, worktreesRoot: wtRoot });
    expect(promoted.ok).toBe(true);
    expect(promoted.copiedFiles).toBe(1);
    expect(fs.readFileSync(path.join(dest, 'app.ts'), 'utf8')).toContain('export const x = 42');

    // Must refuse copying a scratch folder into a subdirectory of itself
    const nested = promoteScratchWorktree({
      scratchPath: populated,
      destinationDir: path.join(populated, 'sub'),
      worktreesRoot: wtRoot,
    });
    expect(nested.ok).toBe(false);
  });

  it('creates, merges back, and discards true isolated Git worktrees', () => {
    const wtRoot = path.join(tmpRoot, 'git-wt-root', OTTO_WORKTREES_DIR_NAME);
    const repo = path.join(tmpRoot, 'sample-git-repo');
    fs.mkdirSync(repo, { recursive: true });
    const git = (args: string[]) =>
      execFileSync('git', args, { cwd: repo, stdio: 'pipe', windowsHide: true });
    git(['init']);
    git(['config', 'user.name', 'Test']);
    git(['config', 'user.email', 'test@local']);
    fs.writeFileSync(path.join(repo, 'README.md'), '# Sample\n', 'utf8');
    git(['add', '-A']);
    git(['commit', '-m', 'init']);

    // Create + edit + merge back
    const created = createGitChatWorktree({ repoPath: repo, worktreesRoot: wtRoot, label: 'feature' });
    expect(created.ok).toBe(true);
    expect(created.path && fs.existsSync(created.path)).toBe(true);
    expect(created.branch).toMatch(/^otto\/feature-/);
    fs.writeFileSync(path.join(created.path!, 'hello.txt'), 'from worktree\n', 'utf8');

    const merged = mergeGitChatWorktree({
      sourceRepo: repo,
      worktreePath: created.path!,
      branch: created.branch!,
    });
    expect(merged.ok).toBe(true);
    expect(fs.readFileSync(path.join(repo, 'hello.txt'), 'utf8')).toContain('from worktree');
    expect(fs.existsSync(created.path!)).toBe(false);

    // Create + discard
    const created2 = createGitChatWorktree({ repoPath: repo, worktreesRoot: wtRoot, label: 'throwaway' });
    expect(created2.ok).toBe(true);
    const discarded = discardGitChatWorktree({
      sourceRepo: repo,
      worktreePath: created2.path!,
      branch: created2.branch!,
    });
    expect(discarded.ok).toBe(true);
    expect(fs.existsSync(created2.path!)).toBe(false);
  }, 60_000);
});
