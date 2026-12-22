import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { makeGlobMatcher, SEARCH_SKIP_DIRS } from './globMatch';
import { runFastSearch } from './nativeHelper';

/**
 * What `search_files` does. The query is looked for as written, then as a pattern, then in file names.
 * In the benchmark 34 of 37 searches found nothing: "chunk|flattenDepth" was searched as those exact
 * characters, and "\.test\.mjs" was meant for file names, which were not searched at all.
 */

const MAX_HITS = 60;
const MAX_NAMES = 30;
const MAX_BYTES = 200_000;
const SLOW_MS = 5000;

/**
 * The file filter as plain `*` patterns, the only kind the native search knows: ".ts", "ts" and
 * "*.{ts,tsx}" are what models send. `src/**` + `/*.ts` also has to match files directly in src.
 */
export function plainGlobs(glob: string): string[] {
  const out = new Set<string>();
  const expand = (g: string): string[] => {
    const m = /^([^{]*)\{([^{}]*)\}(.*)$/.exec(g);
    return m ? m[2].split(',').flatMap((part) => expand(m[1] + part.trim() + m[3])) : [g];
  };
  for (const part of glob.split(/,(?![^{]*\})/)) {
    for (let g of expand(part.trim().replace(/\\/g, '/').replace(/^\.\//, ''))) {
      if (!g) continue;
      if (/^\*{1,2}(\/\*)?$/.test(g)) return []; // everything
      if (/^\.?[\w-]+$/.test(g) && (g.startsWith('.') || g.length <= 5)) g = `*.${g.replace(/^\./, '')}`;
      g = g.replace(/^(\*\*\/)+/, '');
      out.add(g);
      if (g.includes('**/')) out.add(g.replace(/\*\*\//g, ''));
    }
  }
  return [...out];
}

function isPattern(query: string): boolean {
  if (!/[\\|*+?^$()[\]{}.]/.test(query)) return false;
  try {
    new RegExp(query);
    return true;
  } catch {
    return false;
  }
}

/** Indexes of the lines that match. A badly written pattern can take forever, so it gets a time limit. */
function matching(lines: string[], query: string, pattern: boolean, timeout: number): number[] {
  if (!pattern) {
    const needle = query.toLowerCase();
    return lines.flatMap((l, i) => (l.toLowerCase().includes(needle) ? [i] : []));
  }
  const box = Object.assign(Object.create(null) as Record<string, unknown>, { text: lines.join('\n'), query });
  return JSON.parse(
    String(vm.runInNewContext(`{ const re = new RegExp(query, 'i'); JSON.stringify(text.split('\\n').flatMap((l, i) => (re.test(l) ? [i] : []))); }`, box, { timeout: Math.max(1, timeout) }))
  ) as number[];
}

/** Without ripgrep and the native helper. */
function slowSearch(root: string, query: string, globs: string[], mode: 'text' | 'regex' | 'files', pattern: boolean, max: number): string[] {
  const wanted = globs.map(makeGlobMatcher);
  const files: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 8 || files.length >= 20_000) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (SEARCH_SKIP_DIRS.has(e.name)) continue;
      const rel = path.relative(root, path.join(dir, e.name)).replace(/\\/g, '/');
      if (e.isDirectory()) walk(path.join(dir, e.name), depth + 1);
      else if (e.isFile() && (wanted.length === 0 || wanted.some((ok) => ok(rel)))) files.push(rel);
    }
  };
  walk(root, 0);
  const end = Date.now() + SLOW_MS;
  const hits: string[] = [];
  try {
    if (mode === 'files') return (query ? matching(files, query, pattern, SLOW_MS).map((i) => files[i]) : files).slice(0, max);
    for (const rel of files) {
      if (hits.length >= max || Date.now() > end) break;
      const full = path.join(root, rel);
      let text = '';
      try {
        if (fs.statSync(full).size > MAX_BYTES) continue;
        text = fs.readFileSync(full, 'utf8');
      } catch {
        continue; // unreadable
      }
      if (text.slice(0, 4096).includes('\0')) continue;
      const lines = text.split(/\r?\n/);
      for (const i of matching(lines, query, pattern, end - Date.now())) hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 140)}`);
    }
  } catch {
    // The pattern took too long: what was found so far.
  }
  return hits.slice(0, max);
}

async function search(root: string, query: string, globs: string[], mode: 'text' | 'regex' | 'files', max: number, signal?: AbortSignal, pattern = mode === 'regex'): Promise<string[]> {
  const fast = await runFastSearch({ root, query, globs, mode, pattern, maxHits: max, maxBytes: MAX_BYTES, signal });
  return fast ?? (signal?.aborted ? [] : slowSearch(root, query, globs, mode, pattern, max));
}

export async function searchWorkspace(root: string, query: string, glob: string, signal?: AbortSignal): Promise<string> {
  const globs = plainGlobs(glob);
  const pattern = isPattern(query);
  let hits = await search(root, query, globs, 'text', MAX_HITS, signal);
  if (hits.length === 0 && pattern) hits = await search(root, query, globs, 'regex', MAX_HITS, signal);
  if (hits.length > 0) return hits.join('\n');

  // "*.test.mjs" is not a pattern but a file filter; "urlQuery.test" and "\.test\.mjs$" are parts of names.
  let names = query.includes('*') ? await search(root, '', plainGlobs(query), 'files', MAX_NAMES, signal) : [];
  if (names.length === 0) names = await search(root, query, globs, 'files', MAX_NAMES, signal, false);
  if (names.length === 0 && pattern) names = await search(root, query, globs, 'files', MAX_NAMES, signal, true);
  if (names.length > 0) return `No file contains "${query}", but these file names match:\n${names.join('\n')}`;
  return `No matches found for "${query}", neither in the text nor in the names of files${glob ? ` (only looked at ${glob})` : ''}.`;
}
