/** Otto benchmark. See bench/README.md. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ottoCommand, removeTempDir, runAttempt } from './lib/agent.mjs';
import { checkTask } from './lib/grade.mjs';
import { report } from './lib/stats.mjs';
import { loadTasks } from './lib/tasks.mjs';
import { claimRunDir } from './lib/workspace.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Kept apart, so that a score always means the same set of tasks. */
const SUITES = { coding: 'tasks', window: 'window-tasks' };

export function parseArgs(argv) {
  const o = { mode: 'run', suites: [], tasksDir: '', visible: false, models: [], seeds: 3, split: 'dev', off: [], variants: [], tasks: [], url: 'http://127.0.0.1:11434', out: '', numCtx: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === 'check' || a === 'run' || a === 'report') o.mode = a;
    else if (a === '--model') o.models.push(next());
    else if (a === '--seeds') o.seeds = Number(next());
    else if (a === '--task') o.tasks.push(next());
    else if (a === '--off') o.off.push(next());
    else if (a === '--variant') {
      const v = next();
      const eq = v.indexOf('=');
      if (eq < 1) throw new Error('--variant looks like name={"intelligence":{"graphTopK":3}}');
      o.variants.push({ name: v.slice(0, eq), overrides: JSON.parse(v.slice(eq + 1)) });
    } else if (a === '--heldout') o.split = 'heldout';
    else if (a === '--url') o.url = next();
    else if (a === '--ctx') o.numCtx = Number(next());
    else if (a === '--out') o.out = next();
    else if (a === '--visible') o.visible = true;
    else if (a === '--suite') {
      const v = next();
      if (!(v in SUITES)) throw new Error(`--suite is one of: ${Object.keys(SUITES).join(', ')}`);
      o.suites.push(v);
    } else if (a === '--tasks-dir') o.tasksDir = path.resolve(next());
    else throw new Error(`Unknown option ${a}`);
  }
  if (!Number.isInteger(o.seeds) || o.seeds < 1) throw new Error('--seeds must be a whole number above 0');
  if (o.suites.length > 1) throw new Error('Run one --suite at a time.');
  return o;
}

/** The tasks asked for: `check` looks at every suite, a run at the coding tasks unless told otherwise. */
export function selectTasks(o, platform = process.platform) {
  const suites = o.suites.length ? o.suites : o.mode === 'check' ? Object.keys(SUITES) : ['coding'];
  const all = o.tasksDir ? loadTasks(o.tasksDir) : suites.flatMap((s) => loadTasks(path.join(HERE, SUITES[s])));
  const usable = all.filter((t) => !t.window || platform === 'win32');
  return { tasks: usable, skipped: all.length - usable.length };
}

/** A misspelled or already-off setting changes nothing, which would look like a useless feature. */
export function armsFor({ off, variants }, defaults) {
  const arms = [{ name: 'baseline', overrides: {} }];
  for (const flag of off) {
    if (!(flag in defaults)) throw new Error(`Unknown setting "${flag}". Switches: ${Object.keys(defaults).filter((k) => defaults[k] === true).join(', ')}`);
    if (defaults[flag] !== true) throw new Error(`"${flag}" is not on by default, so turning it off tests nothing. Use --variant.`);
    arms.push({ name: `${flag} off`, overrides: { intelligence: { [flag]: false } } });
  }
  for (const v of variants) {
    for (const k of Object.keys(v.overrides.intelligence ?? {})) if (!(k in defaults)) throw new Error(`Unknown setting "${k}" in variant "${v.name}"`);
    arms.push(v);
  }
  if (new Set(arms.map((a) => a.name)).size !== arms.length) throw new Error('Two variants share a name.');
  return arms;
}

/** Model by model (loading one is slow); within a task and seed the arm order alternates to cancel drift. */
export function planRuns(models, seeds, tasks, arms) {
  const plan = [];
  for (const model of models) {
    for (let seed = 1; seed <= seeds; seed++) {
      tasks.forEach((task, t) => {
        const order = (seed + t) % 2 ? arms : [...arms].reverse();
        for (const arm of order) plan.push({ model, seed, task, arm });
      });
    }
  }
  return plan;
}

const resultKey = (r) => [r.build, r.task, r.taskHash, r.model, r.modelDigest, r.seed, r.arm, r.armConfig, r.numCtx, ...(r.visible ? ['visible'] : [])].join('|');

function readResults(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return []; // the last line can be cut short if a run was interrupted
    }
  });
}

function buildId() {
  const git = (...a) => execFileSync('git', a, { cwd: HERE, encoding: 'utf8', windowsHide: true }).trim();
  try {
    return `${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain', '--', '../electron', '../shared', '../native') ? '-modified' : ''}`;
  } catch {
    return 'unknown';
  }
}

async function checkAll(tasks) {
  const expected = new Map();
  let failed = 0;
  for (let i = 0; i < tasks.length; i += 4) {
    const batch = tasks.slice(i, i + 4);
    const results = await Promise.all(batch.map(checkTask));
    batch.forEach((t, j) => {
      const r = results[j];
      expected.set(t.id, r.expectedPass);
      if (!r.ok) failed++;
      console.log(`${r.ok ? 'ok  ' : 'BAD '} ${t.id}${r.ok ? ` (${r.expectedPass} hidden tests)` : `\n     ${r.problems.join('\n     ')}`}`);
    });
  }
  return { failed, expected };
}

export async function main(argv, { agent: agentOverride, build = buildId() } = {}) {
  const o = parseArgs(argv);
  if (o.mode === 'report') {
    console.log(report(readResults(o.out || path.join(HERE, 'results', 'latest.jsonl'))));
    return 0;
  }
  let { tasks, skipped } = selectTasks(o);
  if (skipped) console.log(`Left out ${skipped} window tasks: Otto uses program windows on Windows only.`);
  if (o.mode === 'check') {
    if (tasks.length === 0) {
      console.error('No tasks found.');
      return 1;
    }
    return (await checkAll(tasks)).failed ? 1 : 0;
  }
  tasks = tasks.filter((t) => t.split === o.split && (o.tasks.length === 0 || o.tasks.includes(t.id)));
  if (tasks.length === 0) throw new Error(`No ${o.split} tasks match.`);
  if (o.models.length === 0) throw new Error('Pass at least one --model, for example --model qwen3.5:4b');

  const require = createRequire(import.meta.url);
  const agent = agentOverride ?? ottoCommand();
  const defaults = agentOverride?.defaults ?? require('../dist-electron/shared/defaults.js').createDefaultConfig(HERE).intelligence;
  const arms = armsFor(o, defaults);

  const tags = await fetch(`${o.url}/api/tags`).then((r) => r.json()).catch(() => null);
  if (!tags) throw new Error(`Ollama is not reachable at ${o.url}. Start it first.`);
  const digest = (m) => tags.models?.find((x) => x.name === m || x.name === `${m}:latest`)?.digest?.slice(0, 12);
  for (const m of o.models) if (!digest(m)) throw new Error(`Model "${m}" is not installed.`);

  console.log('Checking that the tasks are fair...');
  const { failed, expected } = await checkAll(tasks);
  if (failed) throw new Error('Fix the tasks marked BAD first.');

  const out = path.resolve(o.out || path.join(HERE, 'results', 'latest.jsonl'));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const done = new Set(readResults(out).filter((r) => r.status !== 'infra' && !r.build.endsWith('-modified')).map(resultKey));
  const plan = planRuns(o.models, o.seeds, tasks, arms);
  const root = claimRunDir();
  const rows = [];
  let infraInARow = 0;
  try {
    for (const [i, p] of plan.entries()) {
      const meta = { build, runtime: agent.runtime, modelDigest: digest(p.model), arm: p.arm.name, armConfig: JSON.stringify(p.arm.overrides), numCtx: o.numCtx, ...(o.visible ? { visible: true } : {}) };
      if (done.has(resultKey({ ...meta, task: p.task.id, taskHash: p.task.hash, model: p.model, seed: p.seed }))) continue;
      process.stdout.write(`[${i + 1}/${plan.length}] ${p.model} ${p.task.id} seed ${p.seed} (${p.arm.name})... `);
      const row = await runAttempt({ task: p.task, root, upstream: o.url, model: p.model, seed: p.seed, overrides: p.arm.overrides, numCtx: o.numCtx, expectedPass: expected.get(p.task.id), agent, visible: o.visible });
      const full = { ...meta, ...row, at: new Date().toISOString() };
      rows.push(full);
      fs.appendFileSync(out, `${JSON.stringify(full)}\n`);
      console.log(`${row.status === 'infra' ? `SETUP FAILURE: ${row.error.slice(0, 200)}` : row.solved ? 'solved' : 'not solved'}${!row.solved && row.claim === 'done' ? ', but said DONE' : ''} (${(row.wallMs / 1000).toFixed(0)}s)`);
      infraInARow = row.status === 'infra' ? infraInARow + 1 : 0;
      if (infraInARow >= 3) throw new Error('Three setup failures in a row; stopping. Fix the cause and run again to continue.');
    }
  } finally {
    if (!removeTempDir(root)) console.error(`Could not delete ${root}; a program may still be using it.`);
  }
  const keys = new Set(plan.map((p) => resultKey({ build, task: p.task.id, taskHash: p.task.hash, model: p.model, modelDigest: digest(p.model), seed: p.seed, arm: p.arm.name, armConfig: JSON.stringify(p.arm.overrides), numCtx: o.numCtx, visible: o.visible })));
  // The newest result wins when a run was repeated.
  const latest = new Map(readResults(out).filter((r) => keys.has(resultKey(r))).map((r) => [resultKey(r), r]));
  console.log(`\n${report([...latest.values()])}\n\nResults: ${out}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err.message);
      process.exit(1);
    }
  );
}
