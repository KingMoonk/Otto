/** Small seeded generator, so the same results file always gives the same intervals. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** 95% Wilson interval for a rate measured on `n` independent units. */
export function wilson(rate, n, z = 1.96) {
  if (n === 0) return [0, 1];
  const d = 1 + (z * z) / n;
  const mid = (rate + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((rate * (1 - rate)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

/** Two-sided p-value for "the mean difference is zero", by flipping the sign of each task's difference. */
export function signFlipP(diffs, random = rng(1)) {
  const nonZero = diffs.filter((d) => d !== 0);
  if (nonZero.length === 0) return 1;
  const observed = Math.abs(nonZero.reduce((a, b) => a + b, 0));
  const exact = nonZero.length <= 16;
  const rounds = exact ? 2 ** nonZero.length : 20_000;
  let extreme = 0;
  for (let r = 0; r < rounds; r++) {
    let sum = 0;
    nonZero.forEach((d, i) => (sum += (exact ? (r >> i) & 1 : random() < 0.5) ? d : -d));
    if (Math.abs(sum) >= observed - 1e-9) extreme++;
  }
  return exact ? extreme / rounds : (extreme + 1) / (rounds + 1);
}

export function bootstrapMean(values, random = rng(2), rounds = 5000) {
  if (values.length === 0) return [0, 0];
  const means = [];
  for (let r = 0; r < rounds; r++) {
    let sum = 0;
    for (let i = 0; i < values.length; i++) sum += values[Math.floor(random() * values.length)];
    means.push(sum / values.length);
  }
  means.sort((a, b) => a - b);
  return [means[Math.floor(rounds * 0.025)], means[Math.ceil(rounds * 0.975) - 1]];
}

function byTask(rows, value) {
  const groups = new Map();
  for (const r of rows) groups.set(r.task, [...(groups.get(r.task) ?? []), value(r)]);
  return [...groups.values()].map(mean);
}

/**
 * Repeats of one task are not independent evidence, so each task counts once (its average over seeds).
 * Counting every run separately would make the intervals look far tighter than they are.
 */
export function summarizeArm(rows) {
  const valid = rows.filter((r) => r.status !== 'infra');
  const perTask = byTask(valid, (r) => (r.solved ? 1 : 0));
  const claimed = valid.filter((r) => r.claim === 'done');
  return {
    runs: valid.length,
    infra: rows.length - valid.length,
    tasks: perTask.length,
    solveRate: mean(perTask),
    solveInterval: wilson(mean(perTask), perTask.length),
    claimedDone: claimed.length,
    falseDone: claimed.filter((r) => !r.solved).length,
    noClaim: valid.filter((r) => r.claim === 'none').length,
    timeouts: valid.filter((r) => r.status === 'timeout').length,
    meanSeconds: mean(byTask(valid, (r) => r.wallMs / 1000)),
    meanPromptTokens: mean(byTask(valid, (r) => r.usage.promptTokens)),
    meanEvalTokens: mean(byTask(valid, (r) => r.usage.evalTokens)),
    meanModelCalls: mean(byTask(valid, (r) => r.usage.modelCalls)),
    meanToolErrors: mean(byTask(valid, (r) => r.tools.errors)),
  };
}

/** Compares arms on the task and seed pairs where both gave a valid result. */
export function comparePaired(baseRows, otherRows) {
  const key = (r) => `${r.task}|${r.seed}`;
  const base = new Map(baseRows.filter((r) => r.status !== 'infra').map((r) => [key(r), r]));
  const pairs = otherRows.filter((r) => r.status !== 'infra' && base.has(key(r))).map((r) => ({ task: r.task, a: base.get(key(r)), b: r }));
  const diffs = byTask(pairs, (p) => Number(p.b.solved) - Number(p.a.solved));
  const p = signFlipP(diffs);
  const interval = bootstrapMean(diffs);
  // If Otto sent the model exactly the same requests in both arms, the setting never did anything.
  const identical = pairs.filter((x) => x.a.inputHash === x.b.inputHash).length;
  let verdict = 'inconclusive';
  if (pairs.length === 0) verdict = 'no valid pairs';
  else if (identical === pairs.length) verdict = 'never took effect in these tasks';
  else if (p < 0.05) verdict = mean(diffs) > 0 ? 'better' : 'worse';
  return {
    pairs: pairs.length, tasks: diffs.length, identical, difference: mean(diffs), interval, p, verdict,
    gained: pairs.filter((x) => x.b.solved && !x.a.solved).length,
    lost: pairs.filter((x) => !x.b.solved && x.a.solved).length,
    secondsChange: mean(byTask(pairs, (x) => (x.b.wallMs - x.a.wallMs) / 1000)),
    promptTokenChange: mean(byTask(pairs, (x) => x.b.usage.promptTokens - x.a.usage.promptTokens)),
  };
}

export function report(rows) {
  const pct = (x) => `${Math.round(x * 100)}%`;
  const lines = [];
  for (const model of [...new Set(rows.map((r) => r.model))]) {
    const mine = rows.filter((r) => r.model === model);
    const arms = [...new Set(mine.map((r) => r.arm))].sort((a, b) => Number(b === 'baseline') - Number(a === 'baseline'));
    lines.push('', `## ${model}`);
    for (const arm of arms) {
      const s = summarizeArm(mine.filter((r) => r.arm === arm));
      lines.push(
        `${arm}: solved ${pct(s.solveRate)} (95% range ${pct(s.solveInterval[0])}-${pct(s.solveInterval[1])}, ${s.tasks} tasks, ${s.runs} runs)`,
        `  said done but was not: ${s.falseDone} of ${s.claimedDone}; no clear claim: ${s.noClaim}; timed out: ${s.timeouts}; setup failures left out: ${s.infra}`,
        `  per task: ${s.meanSeconds.toFixed(0)}s, ${Math.round(s.meanPromptTokens)} tokens read, ${Math.round(s.meanEvalTokens)} written, ${s.meanModelCalls.toFixed(1)} model calls, ${s.meanToolErrors.toFixed(1)} tool errors`
      );
    }
    for (const arm of arms.filter((a) => a !== 'baseline')) {
      const c = comparePaired(mine.filter((r) => r.arm === 'baseline'), mine.filter((r) => r.arm === arm));
      const signed = (x, d = 0) => `${x >= 0 ? '+' : ''}${x.toFixed(d)}`;
      lines.push(
        `${arm} vs baseline: ${c.verdict} (${signed(c.difference * 100)} points, 95% range ${signed(c.interval[0] * 100)} to ${signed(c.interval[1] * 100)}, p=${c.p.toFixed(3)}, ${c.pairs} pairs over ${c.tasks} tasks)`,
        `  newly solved ${c.gained}, newly failed ${c.lost}, identical model input in ${c.identical}; ${signed(c.secondsChange)}s and ${signed(c.promptTokenChange)} tokens read per task`
      );
    }
    if (arms.length > 2) lines.push(`Note: ${arms.length - 1} comparisons were made, so expect about ${((arms.length - 1) * 0.05).toFixed(2)} false "better/worse" by chance.`);
  }
  const slow = rows.filter((r) => r.spawnMs > 500).length;
  if (slow) lines.push('', `Timing warning: starting a program took over 0.5s in ${slow} of ${rows.length} runs, so this PC was overloaded. Do not trust the seconds.`);
  return lines.join('\n').trim();
}
