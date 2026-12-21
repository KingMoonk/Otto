#!/usr/bin/env node
/**
 * Repeatable live Ollama local-model eval harness.
 * Usage:
 *   npm run eval:models
 *   node scripts/eval-local-models.mjs --models qwen3.5:4b,qwen3.5:9b --ctx 8192
 */

const args = process.argv.slice(2);
function getArg(flag, fallback = '') {
  const idx = args.indexOf(flag);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
}

const baseUrl = (getArg('--url', process.env.OLLAMA_HOST || 'http://127.0.0.1:11434')).replace(/\/+$/, '');
const numCtx = Number(getArg('--ctx', '8192')) || 8192;
const requestedModels = getArg('--models', '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a file from the workspace.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_files',
      description: 'Search text across project files.',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
  },
];

const TASKS = [
  {
    id: 'coding',
    system: 'Reply with clean working TypeScript only.',
    prompt: 'Write a TypeScript class `LRUCache<K, V>` with `get(k)` and `set(k, v)` using `Map` in O(1) time.',
    check: (res) => /\bclass\s+LRUCache\b/.test(res.content) && /\bMap\b/.test(res.content) && /\bget\s*\(/.test(res.content),
  },
  {
    id: 'tools',
    system: 'Use the provided tools instead of guessing.',
    prompt: 'Inspect package.json and search the repo for port 11434.',
    tools: TOOLS,
    check: (res) =>
      (res.toolCalls || []).some(
        (tc) =>
          (tc.function?.name === 'read_file' && String(tc.function?.arguments?.path || '').includes('package.json')) ||
          (tc.function?.name === 'search_files' && String(tc.function?.arguments?.query || '').includes('11434'))
      ),
  },
  {
    id: 'reasoning',
    system: 'Solve carefully and end with "Final Answer:".',
    prompt: 'Ada, Ben, Cam each wrote one module (Auth, Cache, Router). Ada did not write Auth or Cache. Ben did not write Cache. Who wrote each?',
    check: (res) => {
      const t = (res.content || '').toLowerCase();
      return /ada[^.\n]*router/.test(t) && /ben[^.\n]*auth/.test(t) && /cam[^.\n]*cache/.test(t);
    },
  },
  {
    id: 'format',
    system: 'Follow formatting rules strictly.',
    prompt: 'Explain KV-cache quantization in EXACTLY 3 bullet lines starting with "- ", each 12 words or fewer, no intro or outro.',
    check: (res) => {
      const lines = (res.content || '').trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const bullets = lines.filter((l) => /^[-*•]\s+/.test(l));
      const maxW = bullets.reduce((m, b) => Math.max(m, b.replace(/^[-*•]\s+/, '').split(/\s+/).length), 0);
      return lines.length === 3 && bullets.length === 3 && maxW <= 12;
    },
  },
];

async function unloadAll() {
  try {
    const ps = await fetch(`${baseUrl}/api/ps`).then((r) => r.json());
    for (const m of ps.models || []) {
      await fetch(`${baseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: m.name, prompt: '', keep_alive: 0, stream: false }),
      }).catch(() => {});
    }
  } catch {
    // ignore
  }
}

async function runTask(model, task) {
  const started = Date.now();
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      stream: false,
      think: false,
      keep_alive: '1m',
      messages: [
        { role: 'system', content: task.system },
        { role: 'user', content: task.prompt },
      ],
      ...(task.tools ? { tools: task.tools } : {}),
      options: { temperature: 0.3, num_ctx: numCtx },
    }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const content = data.message?.content || '';
  const toolCalls = data.message?.tool_calls || [];
  const tokPerSec = data.eval_count && data.eval_duration > 0
    ? Number(((data.eval_count / data.eval_duration) * 1e9).toFixed(1))
    : 0;
  return {
    passed: task.check({ content, toolCalls }),
    tokPerSec,
    totalMs: Date.now() - started,
  };
}

async function main() {
  let models = requestedModels;
  if (models.length === 0) {
    const tags = await fetch(`${baseUrl}/api/tags`).then((r) => r.json());
    models = (tags.models || [])
      .map((m) => m.name)
      .filter((n) => !/embed/i.test(n))
      .slice(0, 6);
  }
  if (models.length === 0) {
    console.error('No installed Ollama chat models found.');
    process.exit(1);
  }

  console.log(`\nOtto Live Local-Model Eval (${models.length} model(s), ctx=${numCtx})\n`);
  const rows = [];
  for (const model of models) {
    await unloadAll();
    const row = { model, scores: {}, speeds: [] };
    for (const task of TASKS) {
      process.stdout.write(`  Testing ${model} [${task.id}]... `);
      try {
        const out = await runTask(model, task);
        row.scores[task.id] = out.passed ? 'PASS' : 'FAIL';
        if (out.tokPerSec > 0) row.speeds.push(out.tokPerSec);
        console.log(`${row.scores[task.id]} (${out.tokPerSec} tok/s)`);
      } catch (err) {
        row.scores[task.id] = 'ERR';
        console.log(`ERR (${err.message})`);
      }
    }
    row.avgTokSec = row.speeds.length
      ? Number((row.speeds.reduce((a, b) => a + b, 0) / row.speeds.length).toFixed(1))
      : 0;
    rows.push(row);
  }
  await unloadAll();

  console.log('\n=== SUMMARY ===');
  console.table(
    rows.map((r) => ({
      Model: r.model,
      'Avg tok/s': r.avgTokSec,
      Coding: r.scores.coding,
      Tools: r.scores.tools,
      Reasoning: r.scores.reasoning,
      Format: r.scores.format,
    }))
  );
}

main().catch((err) => {
  console.error('Eval failed:', err.message);
  process.exit(1);
});
