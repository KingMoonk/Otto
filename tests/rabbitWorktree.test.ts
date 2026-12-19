import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRabbitWorktree, finishRabbitWorktree } from '../electron/rabbitWorktree';

function repo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-wt-'));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir });
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  g('add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'a');
  return dir;
}

describe('Ottobot worktrees', () => {
  it('removes a worktree with no changes', async () => {
    const ws = repo();
    const wt = await createRabbitWorktree(ws, 'Scout', 'rabbit-x-abc');
    if ('error' in wt) throw new Error(wt.error);
    expect(fs.existsSync(path.join(wt.path, 'a.txt'))).toBe(true);
    const fin = await finishRabbitWorktree(ws, wt, 'Scout');
    expect(fin.removed).toBe(true);
    expect(fs.existsSync(wt.path)).toBe(false);
    fs.rmSync(ws, { recursive: true, force: true });
  }, 30_000);

  it('keeps and commits a worktree with changes, without touching the main checkout', async () => {
    const ws = repo();
    const wt = await createRabbitWorktree(ws, 'Builder', 'rabbit-y-def');
    if ('error' in wt) throw new Error(wt.error);
    fs.writeFileSync(path.join(wt.path, 'a.txt'), 'two\n');
    const fin = await finishRabbitWorktree(ws, wt, 'Builder');
    expect(fin.removed).toBe(false);
    expect(fin.note).toContain(wt.branch);
    expect(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8')).toBe('one\n');
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: ws }).toString().trim()).toBe('');
    fs.rmSync(ws, { recursive: true, force: true });
  }, 30_000);

  it('refuses a folder that is not a git repo', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-nogit-'));
    const wt = await createRabbitWorktree(dir, 'X', 'id1');
    expect('error' in wt).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
