#!/usr/bin/env node
/**
 * Verifies every model tag in `shared/models.ts` against the live Ollama & Hugging Face
 * container manifest registries so stale or renamed tags are caught automatically.
 *
 * Usage:
 *   npm run check:models
 *   node scripts/check-model-catalog.mjs --concurrency 12
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modelsFile = path.resolve(__dirname, '..', 'shared', 'models.ts');
const src = fs.readFileSync(modelsFile, 'utf8');

const tags = [];
const tagRe = /\btag:\s*'([^']+)'/g;
let m;
while ((m = tagRe.exec(src)) !== null) {
  tags.push(m[1].trim());
}

const uniqueTags = Array.from(new Set(tags));
if (uniqueTags.length === 0) {
  console.error('No model tags found in shared/models.ts');
  process.exit(1);
}

const args = process.argv.slice(2);
const concIdx = args.indexOf('--concurrency');
const concurrency = Math.max(1, Math.min(20, Number(concIdx >= 0 ? args[concIdx + 1] : 10) || 10));

async function fetchManifest(url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetch(url, {
        headers: { Accept: 'application/vnd.docker.distribution.manifest.v2+json' },
        signal: AbortSignal.timeout(12_000),
      });
      if (r.ok) {
        const j = await r.json();
        const bytes = (j.layers || []).reduce((acc, l) => acc + (l.size || 0), 0);
        return { ok: true, gb: Number((bytes / 1e9).toFixed(2)) };
      }
      if (r.status === 404 || r.status === 401 || r.status === 403) {
        return { ok: false, code: r.status };
      }
      // Retry transient 429/5xx once
      await new Promise((res) => setTimeout(res, 1200));
    } catch (err) {
      if (attempt === 1) return { ok: false, err: err instanceof Error ? err.message : String(err) };
      await new Promise((res) => setTimeout(res, 1200));
    }
  }
  return { ok: false, err: 'Retries exhausted' };
}

async function checkTag(tag) {
  if (/^hf\.co\//i.test(tag)) {
    const stripped = tag.replace(/^hf\.co\//i, '');
    const [repo, quant = 'Q4_K_M'] = stripped.split(':');
    const url = `https://huggingface.co/v2/${repo.toLowerCase()}/manifests/${quant}`;
    return { tag, ...(await fetchManifest(url)) };
  }
  const [repoPart, ver = 'latest'] = tag.split(':');
  const repoPath = repoPart.includes('/') ? repoPart.toLowerCase() : `library/${repoPart.toLowerCase()}`;
  const url = `https://registry.ollama.ai/v2/${repoPath}/manifests/${ver}`;
  return { tag, ...(await fetchManifest(url)) };
}

async function main() {
  console.log(`Checking ${uniqueTags.length} curated model tags (concurrency=${concurrency})...`);
  const results = new Array(uniqueTags.length);
  let cursor = 0;

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= uniqueTags.length) break;
      results[idx] = await checkTag(uniqueTags[idx]);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  const ok = results.filter((r) => r.ok);
  const bad = results.filter((r) => !r.ok);
  console.log(`Verified: ${ok.length}/${uniqueTags.length} tags live.`);
  if (bad.length > 0) {
    console.error(`\nBroken or unreachable model tags (${bad.length}):`);
    for (const b of bad) {
      console.error(`  FAIL  ${b.tag}  (${b.code ?? b.err})`);
    }
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Catalog check error:', err);
  process.exit(1);
});
