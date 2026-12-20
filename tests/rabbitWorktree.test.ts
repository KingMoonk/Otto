import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRabbitWorktree, finishRabbitWorktree } from '../electron/rabbitWorktree';

function repo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-wt-'));
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, windowsHide: true });
  g('init', '-q');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  g('-c', 'core.autocrlf=false', 'add', '.');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'gc.auto=0', 'commit', '-q', '-m', 'a');
  return dir;
}

describe('Ottobot worktrees', () => {
  it('removes a worktree with no changes', async () => {
    const ws = repo();
    try {
      const wt = await createRabbitWorktree(ws, 'Scout', 'rabbit-x-abc');
      if ('error' in wt) throw new Error(wt.error);
      expect(fs.existsSync(path.join(wt.path, 'a.txt'))).toBe(true);
      const fin = await finishRabbitWorktree(ws, wt, 'Scout');
      expect(fin.removed).toBe(true);
      expect(fs.existsSync(wt.path)).toBe(false);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  }, 60_000);

  it('keeps and commits a worktree with changes, without touching the main checkout', async () => {
    const ws = repo();
    try {
      const wt = await createRabbitWorktree(ws, 'Builder', 'rabbit-y-def');
      if ('error' in wt) throw new Error(wt.error);
      fs.writeFileSync(path.join(wt.path, 'a.txt'), 'two\n');
      const fin = await finishRabbitWorktree(ws, wt, 'Builder');
      expect(fin.removed).toBe(false);
      expect(fin.note).toContain(wt.branch);
      expect(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8')).toBe('one\n');
      expect(execFileSync('git', ['status', '--porcelain'], { cwd: ws, windowsHide: true }).toString().trim()).toBe('');
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  }, 60_000);

  it('refuses a folder that is not a git repo', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-nogit-'));
    try {
      const wt = await createRabbitWorktree(dir, 'X', 'id1');
      expect('error' in wt).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
