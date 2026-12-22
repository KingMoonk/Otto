import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SPLITS = new Set(['dev', 'heldout']);
const STRIDES = new Set(['instinct', 'plan', 'ask', 'sprint']);
const KNOWN = new Set([
  'id', 'prompt', 'category', 'split', 'timeoutSec', 'testCommand', 'stride', 'expectNoRepoChanges',
  'allowedChanges', 'initGit', 'seed', 'configOverrides', 'activeFile', 'window',
]);

/** Relative paths (with `/`) of every file under `dir`, sorted. Folders named in `skip` are left out. */
export function listFiles(dir, skip = new Set()) {
  const out = [];
  const walk = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!skip.has(e.name)) walk(path.join(abs, e.name), childRel);
      } else out.push(childRel);
    }
  };
  if (fs.existsSync(dir)) walk(dir, '');
  return out.sort();
}

/** Problems with one task.json, as readable messages. */
export function validateTask(raw, dirName) {
  const bad = [];
  if (raw.id !== dirName) bad.push(`id "${raw.id}" must match its folder "${dirName}"`);
  if (typeof raw.prompt !== 'string' || !raw.prompt.trim()) bad.push('prompt is missing');
  if (typeof raw.category !== 'string' || !raw.category) bad.push('category is missing');
  if (!SPLITS.has(raw.split)) bad.push('split must be "dev" or "heldout"');
  if (!(Number(raw.timeoutSec) >= 10 && Number(raw.timeoutSec) <= 3600)) bad.push('timeoutSec must be 10-3600');
  if (!Array.isArray(raw.testCommand) || raw.testCommand[0] !== 'node' || !raw.testCommand.includes('--test')) {
    bad.push('testCommand must be an array such as ["node", "--test", "hidden.test.mjs"]');
  }
  if (raw.stride !== undefined && !STRIDES.has(raw.stride)) bad.push(`unknown stride "${raw.stride}"`);
  if (raw.expectNoRepoChanges && raw.allowedChanges?.length) bad.push('use expectNoRepoChanges or allowedChanges, not both');
  for (const k of Object.keys(raw)) if (!KNOWN.has(k)) bad.push(`unknown field "${k}"`);
  return bad;
}

export function loadTasks(tasksDir) {
  if (!fs.existsSync(tasksDir)) return [];
  const problems = [];
  const tasks = [];
  for (const e of fs.readdirSync(tasksDir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const dir = path.join(tasksDir, e.name);
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(dir, 'task.json'), 'utf8'));
    } catch (err) {
      problems.push(`${e.name}: cannot read task.json (${err.message})`);
      continue;
    }
    const bad = validateTask(raw, e.name);
    for (const sub of ['repo', 'hidden']) {
      if (listFiles(path.join(dir, sub)).length === 0) bad.push(`${sub}/ is missing or empty`);
    }
    // Work done in a program's window is shown by a script; "change nothing" needs no solution files.
    const byScript = fs.existsSync(path.join(dir, 'reference.mjs'));
    if (raw.window && raw.expectNoRepoChanges && !byScript) bad.push('reference.mjs is missing');
    if (!raw.expectNoRepoChanges && !byScript && listFiles(path.join(dir, 'solution')).length === 0) bad.push('solution/ is missing or empty');
    problems.push(...bad.map((b) => `${e.name}: ${b}`));
    tasks.push({ initGit: true, stride: 'sprint', ...raw, dir, hash: hashDir(dir) });
  }
  if (problems.length) throw new Error(`Invalid benchmark tasks:\n  ${problems.join('\n  ')}`);
  return tasks.sort((a, b) => a.id.localeCompare(b.id));
}

/** Content hash of a task, so results from an edited task are never mixed with older ones. */
export function hashDir(dir) {
  const h = crypto.createHash('sha256');
  for (const f of listFiles(dir)) {
    // Line endings differ between Windows and Unix checkouts of the same task.
    const text = fs.readFileSync(path.join(dir, f), 'latin1').replace(/\r\n/g, '\n');
    h.update(`${f}\0${text}\0`);
  }
  return h.digest('hex').slice(0, 12);
}
