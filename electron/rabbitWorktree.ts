import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

/**
 * Optional git worktree isolation for Ottobots: the Ottobot edits its own checkout on its own
 * branch, so it can't trample the files the user (or the lead) is working on.
 *
 *   <workspace>/.otto/worktrees/<name>   on branch   otto/<name>
 *
 * When the Ottobot finishes: no changes -> the worktree and branch are removed; changes -> they
 * are committed on the branch and the worktree is kept, and the report says how to merge it.
 * Note: the worktree starts from the last commit, so uncommitted edits in the main checkout are
 * not in it.
 */
export interface RabbitWorktree {
  path: string;
  branch: string;
  base: string;
}

function git(cwd: string, args: string[], timeoutMs = 30_000): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: `${stdout || ''}${err ? stderr || err.message : ''}`.trim() });
    });
  });
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'ottobot';
}

export async function createRabbitWorktree(workspace: string, rabbitName: string, id: string): Promise<RabbitWorktree | { error: string }> {
  if (!workspace || !fs.existsSync(workspace)) return { error: 'No workspace folder is open.' };
  const probe = await git(workspace, ['rev-parse', '--show-toplevel', '--git-common-dir', 'HEAD']);
  let gitCommonDir = '';
  let headSha = '';
  if (probe.ok) {
    const lines = probe.out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    gitCommonDir = lines[1] || '';
    headSha = lines[2] || '';
  } else {
    if (/not a git repository/i.test(probe.out)) {
      return { error: 'The workspace is not a git repository, so the Ottobot cannot get its own worktree.' };
    }
    const top = await git(workspace, ['rev-parse', '--show-toplevel']);
    if (!top.ok) return { error: 'The workspace is not a git repository, so the Ottobot cannot get its own worktree.' };
    return { error: 'The repository has no commits yet, so a worktree cannot be made.' };
  }
  if (!headSha) return { error: 'The repository has no commits yet, so a worktree cannot be made.' };

  const name = `${slug(rabbitName)}-${id.slice(-3)}`;
  const wtPath = path.join(workspace, '.otto', 'worktrees', name);
  const branch = `otto/${name}`;
  fs.mkdirSync(path.dirname(wtPath), { recursive: true });

  // Keep the worktrees folder out of the user's `git status`.
  if (gitCommonDir) {
    try {
      const exclude = path.resolve(workspace, gitCommonDir, 'info', 'exclude');
      const cur = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
      if (!cur.includes('.otto/worktrees')) {
        fs.mkdirSync(path.dirname(exclude), { recursive: true });
        fs.appendFileSync(exclude, `${cur && !cur.endsWith('\n') ? '\n' : ''}.otto/worktrees/\n`);
      }
    } catch {
      /* not critical */
    }
  }

  const add = await git(workspace, ['worktree', 'add', '-b', branch, wtPath, 'HEAD'], 60_000);
  if (!add.ok) return { error: `git worktree add failed: ${add.out.slice(0, 300)}` };
  return { path: wtPath, branch, base: headSha };
}

/** Commit or clean up an Ottobot's worktree. Returns a line for the Ottobot's report. */
export async function finishRabbitWorktree(workspace: string, wt: RabbitWorktree, rabbitName: string): Promise<{ removed: boolean; note: string }> {
  if (!fs.existsSync(wt.path)) return { removed: true, note: '' };
  const status = await git(wt.path, ['status', '--porcelain']);
  if (status.ok && status.out) {
    await git(wt.path, ['add', '-A']);
    await git(wt.path, ['-c', 'user.name=Otto Ottobot', '-c', 'user.email=ottobot@otto.local', 'commit', '-q', '-m', `Ottobot ${rabbitName}: work in progress`]);
  }
  const ahead = await git(wt.path, ['rev-list', '--count', `${wt.base}..HEAD`]);
  if (ahead.ok && ahead.out === '0') {
    await git(workspace, ['worktree', 'remove', '--force', wt.path]);
    await git(workspace, ['branch', '-D', wt.branch]);
    return { removed: true, note: '' };
  }
  const stat = await git(workspace, ['diff', '--shortstat', `${wt.base}...${wt.branch}`]);
  return {
    removed: false,
    note: `[Worktree] Changes are on branch ${wt.branch} (${stat.out || 'committed'}), in ${wt.path}. Review, then merge with: git merge ${wt.branch}`,
  };
}
