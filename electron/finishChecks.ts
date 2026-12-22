import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import type { TestOutcome } from '../shared/testOutcome';

/**
 * Checks the harness runs itself before the agent may say it is done. In one e2e run two Ottobots
 * built a web page whose tests passed, but index.html loaded tip.js as a plain <script> while tip.js
 * used `export`: the page threw on load and nobody ever opened it. These checks need no browser and
 * no model, so they run in the CLI too.
 */

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.venv', 'venv', '__pycache__', '.next', 'coverage', 'release']);
const WEB_EXT = /\.(html?|m?js|css)$/i;
const CODE_EXT = /\.(py|m?[jt]sx?|cjs|go|rs|java|kt|cs|rb|php|c|cc|cpp|h|hpp|swift)$/i;

/** Files under `root` (relative, forward slashes) changed at or after `sinceMs`. Bounded walk. */
export function changedSince(root: string, sinceMs: number, maxDepth = 4, maxFiles = 3000): string[] {
  const out: string[] = [];
  let seen = 0;
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || seen > maxFiles) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (++seen > maxFiles) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(full, depth + 1);
      } else if (e.isFile()) {
        try {
          if (fs.statSync(full).mtimeMs >= sinceMs) out.push(path.relative(root, full).split(path.sep).join('/'));
        } catch {
          // vanished
        }
      }
    }
  };
  if (root && fs.existsSync(root)) walk(root, 0);
  return out;
}

export function isTestFile(rel: string): boolean {
  const base = rel.split('/').pop() || rel;
  return (
    /^test_.+\.(py|m?js|ts)$/i.test(base) ||
    /.+_test\.(py|go)$/i.test(base) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/i.test(base) ||
    /(^|\/)tests?\/.+\.(py|m?[jt]sx?)$/i.test(rel)
  );
}

export function isCodeFile(rel: string): boolean {
  return CODE_EXT.test(rel);
}

/** A shell command that runs a test suite or a test file. */
export function isTestCommand(cmd: string): boolean {
  return /\b(pytest|unittest|vitest|jest|mocha|go test|cargo test|dotnet test|npm (run )?test|pnpm (run )?test|yarn test|node --test)\b|\btest[_\-\w]*\.(m?js|py|ts)\b|\b\w+_test\.py\b/i.test(cmd);
}

/** When the newest code file among `files` was changed (0: none). */
export function lastCodeChangeIn(root: string, files: string[]): number {
  return Math.max(
    0,
    ...files.filter(isCodeFile).map((f) => {
      try {
        return fs.statSync(path.join(root, f)).mtimeMs;
      } catch {
        return 0;
      }
    })
  );
}

/**
 * What the record says about the tests when a turn that changed code ends, if it is bad news. A clean
 * pass gets no line: in 26 of 28 false "done" claims the last test run had passed, so it proves little.
 */
export function testRecordNote(inp: { root: string; turnStartedAt: number; lastTestRunAt: number; lastOutcome: TestOutcome }): string {
  const changedAt = lastCodeChangeIn(inp.root, changedSince(inp.root, inp.turnStartedAt));
  if (changedAt === 0) return '';
  if (inp.lastTestRunAt === 0) {
    return changedSince(inp.root, 0).some(isTestFile) ? "This project has tests, but they were not run after the changes." : '';
  }
  if (changedAt > inp.lastTestRunAt) return 'The code was changed after the tests last ran.';
  return inp.lastOutcome === 'failed' ? 'The last test run failed.' : '';
}

/** Defines or asserts something, so running it checks something. */
export const HAS_CHECKS = /\bnode:test\b|\bassert\b|(?<![.\w$])(?:test|it|describe|expect)\s*\(/;

/**
 * Files that `node --test` was pointed at although they hold no tests. Node loads such a file, finds
 * nothing to run and reports "1 test passed", which models take as proof (6 of 16 false "done" claims).
 * Empty when at least one file has tests, or when Node was left to find the tests itself.
 */
export function filesWithoutTests(command: string, root: string): string[] {
  const found: string[] = [];
  let dir = root;
  for (const part of command.split(/[;&|\n]+/)) {
    const words = (part.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) => w.replace(/^["']|["']$/g, ''));
    if (/^(cd|set-location|pushd)$/i.test(words[0] || '')) {
      dir = path.resolve(dir, words.slice(1).join(' '));
      continue;
    }
    if (!/(^|[\\/])node(\.exe)?$/i.test(words[0] || '') || !words.includes('--test')) continue;
    for (const word of words.slice(1).filter((w) => /\.[cm]?[jt]sx?$/i.test(w) && !w.startsWith('-'))) {
      const file = path.resolve(dir, word);
      let files = [file];
      if (word.includes('*')) {
        const name = new RegExp(`^${path.basename(file).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
        try {
          files = fs.readdirSync(path.dirname(file)).filter((f) => name.test(f)).map((f) => path.join(path.dirname(file), f));
        } catch {
          files = [];
        }
      }
      for (const f of files) {
        try {
          if (isTestFile(path.relative(root, f).split(path.sep).join('/')) || HAS_CHECKS.test(fs.readFileSync(f, 'utf8'))) return [];
          found.push(path.relative(root, f).split(path.sep).join('/'));
        } catch {
          return []; // not there: Node says so itself
        }
      }
    }
  }
  return found;
}

const ATTR = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(tag)?.[1];
const isLocal = (u: string) => !/^(https?:|\/\/|data:|blob:|mailto:|#|javascript:)/i.test(u);
/** Top-level ES module syntax, which a classic <script> cannot load. */
const MODULE_SYNTAX = /^\s*(export\s+(default\s+)?(function|class|const|let|var|async|\{|\*)|import\s+[\w{*'"])/m;

function stripComments(js: string): string {
  return js.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

/** Problems in the web pages of a project, worded for the model. Empty when nothing is wrong. */
export function checkWebPages(root: string, changed: string[]): string[] {
  if (!changed.some((f) => WEB_EXT.test(f))) return [];
  const pages = new Set(changed.filter((f) => /\.html?$/i.test(f)));
  // A changed script or stylesheet: check every page in the folder, since one of them loads it.
  if (changed.some((f) => /\.(m?js|css)$/i.test(f))) {
    for (const f of changedSince(root, 0, 2, 600)) if (/\.html?$/i.test(f)) pages.add(f);
  }
  const issues: string[] = [];
  for (const page of [...pages].slice(0, 8)) {
    const pagePath = path.join(root, page);
    let html: string;
    try {
      html = fs.readFileSync(pagePath, 'utf8');
    } catch {
      continue;
    }
    const dir = path.dirname(pagePath);
    const ids = new Set([...html.matchAll(/\bid\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]));
    const scripts: { code: string; name: string; baseDir: string; module: boolean }[] = [];

    const isRegularFile = (p: string): boolean => {
      try {
        return fs.statSync(p).isFile();
      } catch {
        return false;
      }
    };
    // `/x` is relative to the web root: the page's folder, the project, or a Vite-style public/ folder.
    const resolveAsset = (ref: string): string => {
      const clean = ref.split(/[?#]/)[0];
      if (!clean.startsWith('/')) return path.resolve(dir, clean);
      const rel = clean.replace(/^\/+/, '');
      const candidates = [dir, root, path.join(dir, 'public'), path.join(root, 'public')].map((b) => path.resolve(b, rel));
      return candidates.find(isRegularFile) ?? candidates[0];
    };

    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)) {
      const tag = m[1];
      const isModule = /\btype\s*=\s*["']module["']/i.test(tag);
      const src = ATTR(`<${tag}>`, 'src');
      if (src) {
        if (!isLocal(src)) continue;
        const file = resolveAsset(src);
        if (!isRegularFile(file)) {
          issues.push(`${page} loads "${src}", which does not exist.`);
          continue;
        }
        scripts.push({
          code: fs.readFileSync(file, 'utf8'),
          name: path.relative(root, file).split(path.sep).join('/'),
          baseDir: path.dirname(file),
          module: isModule,
        });
      } else if (m[2].trim()) {
        scripts.push({ code: m[2], name: `${page} (inline script)`, baseDir: dir, module: isModule });
      }
    }
    for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
      if (!/\brel\s*=\s*["']stylesheet["']/i.test(m[0])) continue;
      const href = ATTR(m[0], 'href');
      if (href && isLocal(href) && !isRegularFile(resolveAsset(href))) {
        issues.push(`${page} links the stylesheet "${href}", which does not exist.`);
      }
    }

    for (const s of scripts) {
      const code = stripComments(s.code);
      if (!s.module && MODULE_SYNTAX.test(code)) {
        issues.push(
          `${s.name} uses import/export, but ${page} loads it with a plain <script>, so the browser throws a SyntaxError and none of it runs. Load it with <script type="module">, or drop the export and attach what the page needs to window.`
        );
        continue;
      }
      if (s.module) {
        // Verify relative ES module imports resolve to real files (browsers require explicit extensions).
        const importRe = /(?:^|[\s;])(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["'](\.\.?\/[^"'?#]+)["']|\bimport\(\s*["'](\.\.?\/[^"'?#]+)["']\s*\)/gm;
        for (const im of code.matchAll(importRe)) {
          const spec = im[1] || im[2];
          if (!spec) continue;
          const target = path.resolve(s.baseDir, spec);
          if (fs.existsSync(target) && fs.statSync(target).isFile()) continue;
          if (fs.existsSync(`${target}.js`)) {
            issues.push(`${s.name} imports "${spec}", which browsers reject without the file extension — change it to "${spec}.js".`);
          } else if (fs.existsSync(`${target}.mjs`)) {
            issues.push(`${s.name} imports "${spec}", which browsers reject without the file extension — change it to "${spec}.mjs".`);
          } else {
            issues.push(`${s.name} imports "${spec}", which does not exist.`);
          }
        }
      } else {
        try {
          new vm.Script(s.code, { filename: s.name });
        } catch (err) {
          issues.push(`${s.name} has a JavaScript syntax error, so none of it runs in ${page}: ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
      }
      // Elements the code looks up by id that the page does not have (and the code does not create).
      const wanted = new Set<string>();
      for (const m of code.matchAll(/getElementById\(\s*["'`]([\w-]+)["'`]\s*\)/g)) wanted.add(m[1]);
      for (const m of code.matchAll(/querySelector\(\s*["'`]#([\w-]+)["'`]\s*\)/g)) wanted.add(m[1]);
      const created = new Set([...code.matchAll(/\bid\s*[=:]\s*["'`]([\w-]+)["'`]|id=\\?["']([\w-]+)/g)].map((m) => m[1] || m[2]));
      const missing = [...wanted].filter((id) => !ids.has(id) && !created.has(id));
      if (missing.length) {
        issues.push(
          `${s.name} looks up ${missing.map((id) => `#${id}`).join(', ')}, but ${page} has no element with ${missing.length > 1 ? 'those ids' : 'that id'}: the lookup returns null and the code using it throws.`
        );
      }
    }
  }
  return [...new Set(issues)].slice(0, 6);
}
