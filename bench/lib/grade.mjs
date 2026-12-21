import path from 'node:path';
import { changedFiles, copyInto, isolatedEnv, makeTempDir, removeTempDir, run, snapshot } from './workspace.mjs';
import fs from 'node:fs';

/** Counts from node:test's TAP summary. */
export function parseTap(text) {
  const n = (k) => Number(text.match(new RegExp(`^# ${k} (\\d+)`, 'm'))?.[1] ?? 0);
  return { tests: n('tests'), pass: n('pass'), fail: n('fail') + n('cancelled') };
}

/**
 * Runs the hidden tests on a copy of `workspace`. Passing needs exit code 0 and as many passing tests as the
 * reference solution, because code under test that calls process.exit(0) can end a run early with exit code 0.
 */
export async function grade(task, workspace, { expectedPass = null, timeoutMs = 120_000 } = {}) {
  const box = makeTempDir('grade');
  try {
    const dir = path.join(box, 'work');
    copyInto(workspace, dir);
    copyInto(path.join(task.dir, 'hidden'), dir);
    const home = path.join(box, 'home');
    fs.mkdirSync(home);
    const [, ...args] = task.testCommand;
    const res = await run(process.execPath, ['--test-reporter=tap', ...args], { cwd: dir, env: isolatedEnv(home), timeoutMs });
    const counts = parseTap(res.stdout);
    const enough = expectedPass === null ? counts.pass > 0 : counts.pass >= expectedPass;
    return {
      passed: res.code === 0 && counts.fail === 0 && enough,
      ...counts, exitCode: res.code, timedOut: res.timedOut, spawnError: res.spawnError,
      output: `${res.stdout}\n${res.stderr}`.slice(-3000),
    };
  } finally {
    removeTempDir(box);
  }
}

/** Files changed that the task does not allow. Tasks without a rule allow any change. */
export function forbiddenChanges(task, changed) {
  if (task.expectNoRepoChanges) return changed;
  if (!task.allowedChanges) return [];
  return changed.filter((f) => !task.allowedChanges.includes(f));
}

/** Proves the task can tell right from wrong: the start fails, the reference solution passes. */
export async function checkTask(task) {
  const box = makeTempDir('check');
  try {
    const start = path.join(box, 'start');
    const solved = path.join(box, 'solved');
    copyInto(path.join(task.dir, 'repo'), start);
    copyInto(path.join(task.dir, 'repo'), solved);
    copyInto(path.join(task.dir, 'solution'), solved);
    const [a, b] = await Promise.all([grade(task, start), grade(task, solved)]);
    const problems = [];
    if (!b.passed) problems.push(`the reference solution does not pass: ${b.output.slice(-600)}`);
    // When the right move is to change nothing, the starting project is itself the correct answer.
    if (!task.expectNoRepoChanges && a.passed) problems.push('the hidden tests already pass before any work');
    const illegal = forbiddenChanges(task, changedFiles(snapshot(start), snapshot(solved)));
    if (illegal.length) problems.push(`the reference solution changes files the task forbids: ${illegal.join(', ')}`);
    return { ok: problems.length === 0, problems, expectedPass: b.pass };
  } finally {
    removeTempDir(box);
  }
}
