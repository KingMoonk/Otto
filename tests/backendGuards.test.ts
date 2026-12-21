import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createGitChatWorktree, discardGitChatWorktree, mergeGitChatWorktree } from '../electron/chatWorktrees';
import { CollabEngine } from '../electron/collabEngine';
import { checkWebPages } from '../electron/finishChecks';
import { GraphifyEngine } from '../electron/graphify';
import { HooksEngine } from '../electron/hooksEngine';
import { ShellManager, translateChainForPowerShell } from '../electron/shellManager';
import type { AppStore } from '../electron/store';

const isWin = os.platform() === 'win32';
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-guards-'));
afterAll(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const dir = (name: string) => {
  const d = path.join(base, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
};

describe.runIf(isWin)('PowerShell commands', () => {
  it('reports a failed step in a 3-step chain', async () => {
    const sh = new ShellManager();
    const run = (c: string) => sh.runOneShot(c, base, 25_000);
    const [first, middle, last, ok, recovered] = await Promise.all([
      run('cmd /c exit 3 && echo b && echo c'),
      run('echo a && cmd /c exit 3 && echo c'),
      run('echo a && echo b && cmd /c exit 3'),
      run('echo a && echo b && echo c'),
      run('echo a && cmd /c exit 3 || echo fallback'),
    ]);
    expect([first.exitCode, middle.exitCode, last.exitCode]).toEqual([1, 1, 1]);
    expect(ok.exitCode).toBe(0);
    expect(recovered.exitCode).toBe(0);
    expect(recovered.stdout).toContain('fallback');
  }, 40_000);

  it('never adds exit to interactive terminal commands', () => {
    expect(translateChainForPowerShell('a && b && c')).not.toMatch(/\bexit\b/);
  });

  it('keeps curly quotes inside a single-quoted string', async () => {
    const { psSingleQuoteEscape } = await import('../electron/psQuote');
    const text = 'it\u2019s; Write-Output INJECTED; \u2018x\u2019 \u201Ay\u201B \'z\'';
    const script = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output '${psSingleQuoteEscape(text)}'`;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' });
    expect(out.trim()).toBe(text);
  }, 30_000);
});

describe('chat worktree deletion', () => {
  const makeRepo = (name: string) => {
    const repo = dir(name);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe', windowsHide: true });
    git('init');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@local');
    fs.writeFileSync(path.join(repo, 'precious.txt'), 'x');
    git('add', '-A');
    git('commit', '-m', 'init');
    return repo;
  };

  it('refuses the source repo, its parent, and folders Otto did not create', () => {
    const repo = makeRepo('holder/repo');
    const plain = dir('plain');
    fs.writeFileSync(path.join(plain, 'keep.txt'), 'x');
    for (const target of [repo, path.dirname(repo), plain]) {
      expect(discardGitChatWorktree({ sourceRepo: repo, worktreePath: target, branch: 'otto/x' }).ok).toBe(false);
      expect(mergeGitChatWorktree({ sourceRepo: repo, worktreePath: target, branch: 'otto/x' }).ok).toBe(false);
    }
    expect(fs.existsSync(path.join(repo, 'precious.txt'))).toBe(true);
    expect(fs.existsSync(path.join(plain, 'keep.txt'))).toBe(true);
  }, 30_000);

  it('does not merge and delete a worktree that is on another branch', () => {
    const repo = makeRepo('repo2');
    const wt = createGitChatWorktree({ repoPath: repo, worktreesRoot: path.join(base, 'otto_worktrees') });
    execFileSync('git', ['checkout', '--detach'], { cwd: wt.path!, stdio: 'pipe' });
    fs.writeFileSync(path.join(wt.path!, 'work.txt'), 'unsaved');
    const res = mergeGitChatWorktree({ sourceRepo: repo, worktreePath: wt.path!, branch: wt.branch! });
    expect(res.ok).toBe(false);
    expect(fs.existsSync(path.join(wt.path!, 'work.txt'))).toBe(true);
  }, 30_000);
});

it('blocks the tool when a PreToolUse matcher is invalid', async () => {
  const d = dir('hooks');
  fs.writeFileSync(path.join(d, 'hooks.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'run_shell(', command: 'exit 0' }] } }));
  expect((await new HooksEngine(d).run('PreToolUse', { tool: 'run_shell' }, d)).block).toContain('invalid matcher');
});

it('stops a slow guest regex instead of freezing the host', () => {
  const ws = dir('collab');
  fs.writeFileSync(path.join(ws, 'a.txt'), `${'a'.repeat(40)}!\nanswer = 42\n`);
  const engine = new CollabEngine({ getConfig: () => ({ workspacePath: ws }) } as never);
  const host = engine as unknown as {
    hostSearchForGuest(a: { query: string }): string;
    isPathAllowedForGuest: () => { ok: boolean };
  };
  host.isPathAllowedForGuest = () => ({ ok: true });
  const started = Date.now();
  expect(host.hostSearchForGuest({ query: '((a+))+$' })).toContain('too slow');
  expect(Date.now() - started).toBeLessThan(5000);
  expect(host.hostSearchForGuest({ query: 'ANSWER|TOKEN' })).toContain('a.txt:2: answer = 42');
  expect(host.hostSearchForGuest({ query: 'answer = (' })).toContain('No matches');
}, 60_000);

it('graphs source files in a repo full of file types it skips', () => {
  const ws = dir('graph');
  for (let i = 0; i < 260; i++) fs.writeFileSync(path.join(dir('graph/a'), `F${i}.java`), 'class F {}\n');
  for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(dir('graph/src'), `m${i}.ts`), `export function fn${i}() {}\n`);
  let graph: unknown = { nodes: [], edges: [], workspacePath: '' };
  const store = { getGraph: () => graph, saveGraph: (g: unknown) => (graph = g) };
  const out = new GraphifyEngine(store as unknown as AppStore).indexWorkspace(ws);
  expect(out.nodes.filter((n) => /\.ts$/.test(n.label)).length).toBe(20);
});

it('resolves root-relative assets from the page folder and public/', () => {
  const root = dir('site');
  const page = path.join(dir('site/web'), 'index.html');
  fs.writeFileSync(path.join(dir('site/web/src'), 'main.js'), 'export {};\n');
  fs.writeFileSync(path.join(dir('site/web/public'), 'app.css'), 'body{}\n');
  fs.writeFileSync(page, '<link rel="stylesheet" href="/app.css"><script type="module" src="/src/main.js"></script><script src="/gone.js"></script>');
  const issues = checkWebPages(root, [page, 'web/index.html']).join('\n');
  expect(issues).toContain('gone.js');
  expect(issues).not.toContain('app.css');
  expect(issues).not.toContain('main.js');
});
