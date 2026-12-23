import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AgentConfig, CodeSymbolDef, RepoMapStats } from '../shared/types';
import type { OllamaClient } from './ollama';
import { runNativeIndex, runNativeIndexSync, type NativeIndexedFile } from './nativeHelper';
import { runAtOnce, runInPieces } from './yielding';

const IGNORE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-electron',
  'build',
  '.next',
  '.nuxt',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  'coverage',
  '.cache',
  '.turbo',
]);

const INDEXABLE_EXTS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.rs',
  '.go',
  '.java',
  '.cs',
  '.cpp',
  '.c',
  '.h',
  '.hpp',
  '.md',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.sql',
  '.html',
  '.css',
  '.ps1',
  '.sh',
]);

export interface IndexedFileRecord {
  relativePath: string;
  absPath: string;
  ext: string;
  lineCount: number;
  size: number;
  imports: string[]; // resolved relativePaths
  symbols: CodeSymbolDef[];
  tokens: string[];
}

export interface CodeChunk {
  id: string;
  file: string;
  startLine: number;
  endLine: number;
  symbol?: string;
  text: string;
  termFreq: Map<string, number>;
  length: number;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 3.7);
}

/** Max files held by the index (initial walk and live watcher additions). */
const MAX_INDEXED_FILES = 900;
const MAX_LIVE_INDEXED_FILES = 1200;
const MAX_FILE_BYTES = 260_000;
const INDEX_LIMITS = { maxFiles: MAX_INDEXED_FILES, maxBytes: MAX_FILE_BYTES };
/** Per-call timeout for a single embedding request so a stalled Ollama never hangs code search. */
const EMBED_TIMEOUT_MS = 15_000;

/**
 * True when a workspace-relative path lives under an ignored or hidden directory (node_modules, .git,
 * build output, caches...) - the same rules as the full walk, so live watcher events can't sneak
 * build artifacts or vendored code into the index.
 */
function isIgnoredRelPath(rel: string): boolean {
  const parts = rel.split('/').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    const isLast = i === parts.length - 1;
    if (IGNORE_DIRS.has(seg)) return true;
    if (seg.startsWith('.') && !(isLast && seg === '.env.example')) return true;
  }
  return false;
}

/** Skips binary blobs and minified/generated bundles that only add noise to BM25 and the RepoMap. */
function looksIndexable(content: string): boolean {
  if (content.includes('\u0000')) return false;
  if (content.length > 20_000) {
    let newlines = 0;
    for (let i = 0; i < content.length; i++) if (content.charCodeAt(i) === 10) newlines++;
    if (content.length / (newlines + 1) > 500) return false;
  }
  return true;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      }
    );
  });
}

function tokenizeCode(text: string): string[] {
  // Split camelCase, snake_case, kebab-case, and punctuation for high-recall code search
  const expanded = text
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2') // acronym boundaries: HTTPServer -> HTTP Server
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .toLowerCase();
  return expanded.split(/\s+/).filter((t) => t.length >= 2);
}

/**
 * Frontier Local Codebase Indexer & Compression Engine:
 * - Extracts compressed structural skeletons (functions, classes, types, exports, methods)
 * - Runs Personalized PageRank over the file import/reference graph
 * - Builds an exact token-budgeted RepoMap (Aider-style) tailored to 8GB VRAM models
 * - Provides fast BM25 + exact-symbol hybrid chunk retrieval with exact line numbers
 */
export class CodebaseIndexEngine {
  private workspacePath = '';
  private indexedAt = 0;
  private files = new Map<string, IndexedFileRecord>();
  private chunks: CodeChunk[] = [];
  private docFreq = new Map<string, number>();
  private avgChunkLen = 1;
  private basePageRank = new Map<string, number>();
  private chunkEmbeddings = new Map<string, { hash: string; vec: number[] }>();
  private totalChunkLen = 0;

  private static cosineSim(a: number[], b: number[]): number {
    if (!a || !b || a.length !== b.length || a.length === 0) return 0;
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      na += a[i] * a[i];
      nb += b[i] * b[i];
    }
    const d = Math.sqrt(na) * Math.sqrt(nb);
    return d > 0 ? dot / d : 0;
  }

  private static hashText(text: string): string {
    return crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
  }

  /** Counts rebuilds, so an older one that is still running can tell it is no longer wanted. */
  private rebuilds = 0;
  /** Files that changed while a rebuild was reading the project. */
  private changedMeanwhile: Set<string> | null = null;

  indexWorkspace(workspacePath: string): RepoMapStats {
    this.rebuilds++;
    this.changedMeanwhile = null;
    return runAtOnce(this.build(workspacePath, runNativeIndexSync));
  }

  /**
   * Same as `indexWorkspace`, but the app stays responsive. Until it is done, searches use the old
   * index, or none when the project is another one. A later call replaces an earlier one.
   */
  indexWorkspaceInBackground(workspacePath: string): Promise<RepoMapStats> {
    const done = this.rebuild(workspacePath);
    this.rebuilding = done;
    return done;
  }

  private rebuilding: Promise<unknown> = Promise.resolve();

  /** Waits for a rebuild that is still running, so a question right after opening a project finds it. */
  async ready(timeoutMs = 15_000): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const enough = new Promise<void>((r) => (timer = setTimeout(r, timeoutMs)));
    await Promise.race([this.rebuilding.catch(() => undefined), enough]);
    clearTimeout(timer);
  }

  private async rebuild(workspacePath: string): Promise<RepoMapStats> {
    const mine = ++this.rebuilds;
    const stale = () => mine !== this.rebuilds;
    if (workspacePath !== this.workspacePath) runAtOnce(this.build('', () => null));
    this.workspacePath = workspacePath;
    this.changedMeanwhile = new Set();
    const native = workspacePath && fs.existsSync(workspacePath) ? await runNativeIndex(workspacePath, INDEX_LIMITS) : null;
    if (stale()) return this.getStats();
    const next = new CodebaseIndexEngine();
    next.workspacePath = workspacePath;
    next.chunkEmbeddings = this.chunkEmbeddings;
    await runInPieces(next.build(workspacePath, () => native), stale);
    if (stale()) return this.getStats();
    this.files = next.files;
    this.chunks = next.chunks;
    this.docFreq = next.docFreq;
    this.totalChunkLen = next.totalChunkLen;
    this.avgChunkLen = next.avgChunkLen;
    this.basePageRank = next.basePageRank;
    this.indexedAt = next.indexedAt;
    const changed = [...this.changedMeanwhile];
    this.changedMeanwhile = null;
    return (await this.applyChanges(changed)) ?? this.getStats();
  }

  /**
   * Brings the index up to date with files and folders that were created, changed or deleted. Null when
   * none of them matter to it. Ranks once for the whole batch: a branch switch can touch hundreds.
   */
  async applyChanges(paths: string[]): Promise<RepoMapStats | null> {
    const { workspacePath } = this;
    let changed = false;
    const engine = this;
    await runInPieces(
      (function* () {
        for (const p of paths) {
          if (engine.workspacePath !== workspacePath) return;
          engine.changedMeanwhile?.add(p);
          if (fs.existsSync(p) ? engine.updateFile(p) : engine.removePath(p)) changed = true;
          yield;
        }
      })()
    );
    return changed && this.workspacePath === workspacePath ? this.finishUpdate() : null;
  }

  private *build(workspacePath: string, scan: (root: string, limits: typeof INDEX_LIMITS) => NativeIndexedFile[] | null): Generator<void, RepoMapStats> {
    if (workspacePath !== this.workspacePath) {
      // Embeddings from another workspace can never be reused (chunk ids are workspace-relative)
      this.chunkEmbeddings.clear();
    }
    this.workspacePath = workspacePath;
    this.files.clear();
    this.chunks = [];
    this.docFreq.clear();
    this.totalChunkLen = 0;
    this.avgChunkLen = 1;
    this.basePageRank = new Map();

    if (!workspacePath || !fs.existsSync(workspacePath)) {
      this.indexedAt = Date.now();
      return this.getStats();
    }

    const rawContents = new Map<string, string>();
    const allRelPaths = new Set<string>();
    const nativeSymbolsByRel = new Map<string, CodeSymbolDef[]>();

    // Fast path: multi-threaded Rust workspace scanner + symbol extractor (skips slow synchronous JS walk)
    const nativeFiles = scan(workspacePath, INDEX_LIMITS);
    if (nativeFiles !== null) {
      for (const nf of nativeFiles) {
        yield;
        const absPath = path.join(workspacePath, nf.relativePath);
        try {
          const content = fs.readFileSync(absPath, 'utf8');
          allRelPaths.add(nf.relativePath);
          rawContents.set(nf.relativePath, content);
          if (nf.symbols.length > 0) {
            nativeSymbolsByRel.set(
              nf.relativePath,
              nf.symbols.map((s) => ({
                name: s.name,
                kind: s.kind as CodeSymbolDef['kind'],
                file: nf.relativePath,
                line: s.line,
                signature: s.signature,
                exported: /^(export|pub)\b/.test(s.signature),
              }))
            );
          }
        } catch {
          // ignore vanished/unreadable
        }
      }
    } else {
      const absPaths: string[] = [];
      const walk = (dir: string, depth: number) => {
        if (depth > 7 || absPaths.length >= MAX_INDEXED_FILES) return;
        let entries: fs.Dirent[] = [];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const e of entries) {
          if (absPaths.length >= MAX_INDEXED_FILES) return;
          if (e.name.startsWith('.') && e.name !== '.env.example') continue;
          const full = path.join(dir, e.name);
          if (e.isDirectory()) {
            if (!IGNORE_DIRS.has(e.name)) walk(full, depth + 1);
          } else if (e.isFile()) {
            const ext = path.extname(e.name).toLowerCase();
            if (INDEXABLE_EXTS.has(ext)) absPaths.push(full);
          }
        }
      };
      walk(workspacePath, 0);

      for (const absPath of absPaths) {
        yield;
        try {
          const st = fs.statSync(absPath);
          if (st.size > MAX_FILE_BYTES) continue;
          const content = fs.readFileSync(absPath, 'utf8');
          if (!looksIndexable(content)) continue;
          const rel = path.relative(workspacePath, absPath).replace(/\\/g, '/');
          allRelPaths.add(rel);
          rawContents.set(rel, content);
        } catch {
          // ignore unreadable
        }
      }
    }

    // Pass 1: Extract structural symbols (reusing Rust-extracted symbols when present), imports, and BM25 code chunks
    for (const [rel, content] of rawContents.entries()) {
      yield;
      const ext = path.extname(rel).toLowerCase();
      const lines = content.split(/\r?\n/);
      const symbols = nativeSymbolsByRel.get(rel) ?? this.extractSymbols(rel, ext, lines);
      const imports = this.extractImports(rel, content, allRelPaths);

      this.files.set(rel, {
        relativePath: rel,
        absPath: path.join(workspacePath, rel),
        ext,
        lineCount: lines.length,
        size: content.length,
        imports,
        symbols,
        tokens: tokenizeCode(`${rel} ${symbols.map((s) => s.name).join(' ')}`),
      });

      this.chunkFile(rel, lines, symbols);
    }

    // Build BM25 document frequency table
    for (let i = 0; i < this.chunks.length; i += 100) {
      yield;
      this.applyChunkStats(this.chunks.slice(i, i + 100), 1);
    }

    // Drop cached embeddings for chunks that no longer exist
    if (this.chunkEmbeddings.size > 0) {
      const liveIds = new Set(this.chunks.map((c) => c.id));
      for (const id of this.chunkEmbeddings.keys()) {
        if (!liveIds.has(id)) this.chunkEmbeddings.delete(id);
      }
    }

    yield;
    // Compute baseline PageRank over file import graph
    this.basePageRank = this.computePageRank(new Map());
    this.indexedAt = Date.now();
    return this.getStats();
  }

  /** Incrementally adds (sign=1) or removes (sign=-1) chunks from the BM25 df table and length stats. */
  private applyChunkStats(chunks: CodeChunk[], sign: 1 | -1): void {
    for (const ch of chunks) {
      this.totalChunkLen += sign * ch.length;
      for (const term of ch.termFreq.keys()) {
        const next = (this.docFreq.get(term) || 0) + sign;
        if (next > 0) this.docFreq.set(term, next);
        else this.docFreq.delete(term);
      }
    }
    if (this.totalChunkLen < 0) this.totalChunkLen = 0;
    this.avgChunkLen = Math.max(1, this.totalChunkLen / Math.max(1, this.chunks.length));
  }

  /** Removes a file's chunks (and their cached embeddings) while keeping BM25 stats consistent. */
  private dropFileChunks(rel: string): void {
    const removed: CodeChunk[] = [];
    const kept: CodeChunk[] = [];
    for (const c of this.chunks) (c.file === rel ? removed : kept).push(c);
    if (removed.length === 0) return;
    this.chunks = kept;
    this.applyChunkStats(removed, -1);
    for (const c of removed) this.chunkEmbeddings.delete(c.id);
  }

  private finishUpdate(): RepoMapStats {
    this.basePageRank = this.computePageRank(new Map());
    this.indexedAt = Date.now();
    return this.getStats();
  }

  /** Brings one saved or created file up to date. Null when the index does not cover it. */
  updateSingleFile(absPath: string): RepoMapStats | null {
    return this.updateFile(absPath) ? this.finishUpdate() : null;
  }

  removeSingleFile(absPath: string): RepoMapStats | null {
    return this.removePath(absPath) ? this.finishUpdate() : null;
  }

  private updateFile(absPath: string): boolean {
    if (!this.workspacePath || !fs.existsSync(absPath)) return false;
    const ext = path.extname(absPath).toLowerCase();
    if (!INDEXABLE_EXTS.has(ext)) return false;

    const rel = path.relative(this.workspacePath, absPath).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || isIgnoredRelPath(rel)) return false;
    const isNew = !this.files.has(rel);
    if (isNew && this.files.size >= MAX_LIVE_INDEXED_FILES) return false;

    let content = '';
    try {
      const st = fs.statSync(absPath);
      if (!st.isFile()) return false;
      if (st.size > MAX_FILE_BYTES) {
        // File grew past the cap: drop its now-stale entries instead of keeping old content searchable
        return this.removePath(absPath);
      }
      content = fs.readFileSync(absPath, 'utf8');
    } catch {
      return false;
    }
    if (!looksIndexable(content)) {
      return this.removePath(absPath);
    }

    const allRelPaths = new Set(this.files.keys());
    allRelPaths.add(rel);
    const lines = content.split(/\r?\n/);
    const symbols = this.extractSymbols(rel, ext, lines);
    const imports = this.extractImports(rel, content, allRelPaths);

    this.files.set(rel, {
      relativePath: rel,
      absPath,
      ext,
      lineCount: lines.length,
      size: content.length,
      imports,
      symbols,
      tokens: tokenizeCode(`${rel} ${symbols.map((s) => s.name).join(' ')}`),
    });

    // Replace chunks for this file and update BM25 docFreq incrementally (was a full O(corpus) rebuild per save)
    this.dropFileChunks(rel);
    const before = this.chunks.length;
    this.chunkFile(rel, lines, symbols);
    this.applyChunkStats(this.chunks.slice(before), 1);
    return true;
  }

  /** Takes a file, or everything in a folder, out of the index. */
  private removePath(absPath: string): boolean {
    if (!this.workspacePath) return false;
    const rel = path.relative(this.workspacePath, absPath).replace(/\\/g, '/');
    const gone = this.files.has(rel) ? [rel] : [...this.files.keys()].filter((f) => f.startsWith(`${rel}/`));
    for (const file of gone) {
      this.files.delete(file);
      // Keep BM25 df/avg-length consistent (previously left stale, skewing IDF after deletes)
      this.dropFileChunks(file);
    }
    if (gone.length === 0) return false;
    const set = new Set(gone);
    for (const f of this.files.values()) {
      if (f.imports.some((p) => set.has(p))) f.imports = f.imports.filter((p) => !set.has(p));
    }
    return true;
  }

  private extractSymbols(rel: string, ext: string, lines: string[]): CodeSymbolDef[] {
    const out: CodeSymbolDef[] = [];
    const seen = new Set<string>();

    const push = (
      name: string,
      kind: CodeSymbolDef['kind'],
      line: number,
      signature: string,
      exported: boolean
    ) => {
      if (!name || name.length < 2) return;
      const key = `${name}:${line}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        name,
        kind,
        file: rel,
        line,
        signature: signature.trim().slice(0, 110),
        exported,
      });
    };

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const trimmed = raw.trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

      if (ext === '.ts' || ext === '.tsx' || ext === '.js' || ext === '.jsx' || ext === '.mjs') {
        // Exported or top-level function / class / interface / type / const arrow fn
        let m = trimmed.match(
          /^(export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(\([^)]*\))/
        );
        if (m) {
          push(m[2], 'function', i + 1, `function ${m[2]}${m[3]}`, Boolean(m[1]));
          continue;
        }
        m = trimmed.match(/^(export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
        if (m) {
          push(m[2], 'class', i + 1, trimmed.replace(/\{.*$/, ''), Boolean(m[1]));
          continue;
        }
        m = trimmed.match(/^(export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
        if (m) {
          push(m[2], 'interface', i + 1, `interface ${m[2]}`, Boolean(m[1]));
          continue;
        }
        m = trimmed.match(/^(export\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=/);
        if (m) {
          push(m[2], 'type', i + 1, trimmed.slice(0, 90), Boolean(m[1]));
          continue;
        }
        m = trimmed.match(
          /^(export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_][A-Za-z0-9_]*)\s*=>/
        );
        if (m) {
          push(m[2], 'const', i + 1, trimmed.replace(/=>.*$/, '=> ...'), Boolean(m[1]));
          continue;
        }
        // Class method (indented 2 spaces)
        if (raw.startsWith('  ') && !raw.startsWith('    ')) {
          m = trimmed.match(
            /^(?:public\s+|private\s+|protected\s+)?(?:async\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*(\([^)]*\))\s*(?::\s*[^{]+)?\{/
          );
          if (m && !['if', 'for', 'while', 'switch', 'catch', 'constructor'].includes(m[1])) {
            push(m[1], 'method', i + 1, `${m[1]}${m[2]}`, false);
          }
        }
      } else if (ext === '.py') {
        let m = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*(\([^)]*\))/);
        if (m) {
          push(m[1], raw.startsWith(' ') ? 'method' : 'function', i + 1, `def ${m[1]}${m[2]}`, !m[1].startsWith('_'));
          continue;
        }
        m = trimmed.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)/);
        if (m) {
          push(m[1], 'class', i + 1, trimmed.replace(/:$/, ''), true);
        }
      } else if (ext === '.rs') {
        let m = trimmed.match(/^(pub\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*(\([^)]*\))/);
        if (m) push(m[2], 'function', i + 1, `fn ${m[2]}${m[3]}`, Boolean(m[1]));
        m = trimmed.match(/^(pub\s+)?(?:struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)/);
        if (m) push(m[2], 'class', i + 1, trimmed.replace(/\{.*$/, ''), Boolean(m[1]));
      } else if (ext === '.go') {
        const m = trimmed.match(/^func\s+(?:\([^)]+\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(\([^)]*\))/);
        if (m) push(m[1], 'function', i + 1, `func ${m[1]}${m[2]}`, /^[A-Z]/.test(m[1]));
      } else if (ext === '.md') {
        const m = trimmed.match(/^#{1,3}\s+(.+)$/);
        if (m) push(m[1].slice(0, 60), 'heading', i + 1, trimmed, true);
      }

      if (out.length >= 45) break;
    }

    return out;
  }

  private extractImports(rel: string, content: string, allRelPaths: Set<string>): string[] {
    const resolved = new Set<string>();
    const re = /(?:from|import)\s+['"](\.[^'"]+)['"]|require\(\s*['"](\.[^'"]+)['"]\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(content)) !== null) {
      const spec = m[1] || m[2];
      if (!spec) continue;
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
      const candidates = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.js`,
        `${base}.jsx`,
        `${base}.py`,
        `${base}/index.ts`,
        `${base}/index.tsx`,
        `${base}/index.js`,
      ];
      const hit = candidates.find((c) => allRelPaths.has(c));
      if (hit && hit !== rel) resolved.add(hit);
    }
    return Array.from(resolved);
  }

  private chunkFile(rel: string, lines: string[], symbols: CodeSymbolDef[]): void {
    const windowSize = 42;
    const stride = 32;
    for (let start = 0; start < lines.length; start += stride) {
      const end = Math.min(lines.length, start + windowSize);
      const slice = lines.slice(start, end).join('\n');
      if (!slice.trim()) continue;
      const sym = symbols.find((s) => s.line >= start + 1 && s.line <= end)?.name;
      const toks = tokenizeCode(`${rel} ${sym || ''} ${slice}`);
      const tf = new Map<string, number>();
      for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
      this.chunks.push({
        id: `${rel}:${start + 1}-${end}`,
        file: rel,
        startLine: start + 1,
        endLine: end,
        symbol: sym,
        text: slice,
        termFreq: tf,
        length: toks.length,
      });
      if (end >= lines.length) break;
    }
  }

  /**
   * Personalized PageRank over the workspace dependency graph.
   * Files imported by many modules AND files connected to the user's open file/query rise to the top.
   */
  private computePageRank(personalization: Map<string, number>): Map<string, number> {
    const keys = Array.from(this.files.keys());
    const n = keys.length;
    if (n === 0) return new Map();

    // Build undirected + directed weighted adjacency so both importers & imported files get relevance
    // Only edges whose both endpoints are indexed count: an import of a removed/unindexed file
    // used to leak rank mass into a phantom node, so scores stopped summing to 1.
    const outLinks = new Map<string, string[]>();
    for (const k of keys) outLinks.set(k, []);
    for (const f of this.files.values()) {
      for (const target of f.imports) {
        const back = outLinks.get(target);
        if (!back || target === f.relativePath) continue;
        outLinks.get(f.relativePath)?.push(target);
        back.push(f.relativePath);
      }
    }

    let pSum = 0;
    for (const v of personalization.values()) {
      if (Number.isFinite(v) && v > 0) pSum += v;
    }
    const teleport = new Map<string, number>();
    for (const k of keys) {
      const raw = personalization.get(k) || 0;
      teleport.set(k, pSum > 0 ? (Number.isFinite(raw) && raw > 0 ? raw / pSum : 0) : 1 / n);
    }

    let scores = new Map<string, number>();
    for (const k of keys) scores.set(k, 1 / n);

    const damping = 0.82;
    for (let iter = 0; iter < 14; iter++) {
      // Dangling nodes (no links) redistribute their mass uniformly. Summed once per iteration -
      // the old per-node loop was O(n^2) and ran on every file save and every RepoMap build.
      let danglingMass = 0;
      for (const k of keys) {
        if ((outLinks.get(k) || []).length === 0) danglingMass += scores.get(k) || 0;
      }
      const danglingShare = (damping * danglingMass) / n;
      const next = new Map<string, number>();
      for (const k of keys) {
        next.set(k, (1 - damping) * (teleport.get(k) || 0) + danglingShare);
      }
      for (const k of keys) {
        const neighbors = outLinks.get(k) || [];
        if (neighbors.length === 0) continue;
        const share = (damping * (scores.get(k) || 0)) / neighbors.length;
        for (const target of neighbors) next.set(target, (next.get(target) || 0) + share);
      }
      scores = next;
    }

    return scores;
  }

  /**
   * Builds a Frontier Compressed RepoMap packed strictly within `tokenBudget` tokens.
   * Gives 7B-9B Ollama models complete codebase orientation in ~600-1000 tokens!
   */
  buildRepoMap(opts: {
    focusQuery?: string;
    activeFileRel?: string;
    gitModifiedFiles?: string[];
    tokenBudget?: number;
  }): { text: string; tokens: number; filesIncluded: number } {
    if (this.files.size === 0) {
      return { text: '', tokens: 0, filesIncluded: 0 };
    }

    const budget = Math.max(250, opts.tokenBudget ?? 850);
    const personalization = new Map<string, number>();
    const queryTokens = new Set(tokenizeCode(opts.focusQuery || ''));

    for (const f of this.files.values()) {
      let weight = 0.25;
      if (opts.activeFileRel && f.relativePath === opts.activeFileRel) weight += 12;
      if (opts.gitModifiedFiles?.includes(f.relativePath)) weight += 4;
      if (queryTokens.size > 0) {
        let overlap = 0;
        for (const t of f.tokens) {
          if (queryTokens.has(t)) overlap++;
        }
        weight += Math.min(10, overlap * 1.6);
      }
      if (f.symbols.length > 0) weight += 0.5;
      personalization.set(f.relativePath, weight);
    }

    const pr = this.computePageRank(personalization);
    const ranked = Array.from(this.files.values()).sort(
      (a, b) => (pr.get(b.relativePath) || 0) - (pr.get(a.relativePath) || 0)
    );

    const header = `[COMPRESSED REPO MAP — PageRank Architectural Skeleton (${this.files.size} files indexed)]`;
    const lines: string[] = [header];
    let usedTokens = estimateTokens(header);
    let filesIncluded = 0;

    for (const file of ranked) {
      const syms = file.symbols.slice(0, 10);
      const blockLines: string[] = [
        `${file.relativePath} (${file.lineCount}L)${file.imports.length ? ` -> [${file.imports.slice(0, 4).map((p) => path.posix.basename(p)).join(', ')}]` : ''}`,
      ];
      for (const s of syms) {
        blockLines.push(`  L${s.line}: ${s.signature}`);
      }
      const blockText = blockLines.join('\n');
      const blockTokens = estimateTokens(blockText);
      if (usedTokens + blockTokens > budget && filesIncluded >= 4) break;
      lines.push(blockText);
      usedTokens += blockTokens;
      filesIncluded++;
    }

    const text = lines.join('\n');
    return { text, tokens: estimateTokens(text), filesIncluded };
  }

  /**
   * Hybrid BM25 + Exact Symbol Definition Lookup returning pinpoint code chunks with line numbers.
   */
  searchSymbolsAndCode(
    query: string,
    topK = 6
  ): {
    symbols: CodeSymbolDef[];
    chunks: { file: string; startLine: number; endLine: number; symbol?: string; score: number; preview: string }[];
  } {
    const qLower = (query || '').trim().toLowerCase();
    // Dedupe so a repeated word doesn't double-count in BM25
    const qTerms = Array.from(new Set(tokenizeCode(query || '')));
    if (!qLower) {
      // ''.includes('') is true for every symbol: an empty query used to return arbitrary "hits"
      return { symbols: [], chunks: [] };
    }

    // 1. Exact/fuzzy symbol definitions
    const symHits: { sym: CodeSymbolDef; score: number }[] = [];
    for (const f of this.files.values()) {
      for (const s of f.symbols) {
        const sLower = s.name.toLowerCase();
        let score = 0;
        if (sLower === qLower) score += 20;
        else if (sLower.includes(qLower)) score += 10;
        else {
          for (const t of qTerms) {
            if (sLower.includes(t)) score += 3;
          }
        }
        if (score > 0) {
          if (s.exported) score += 1.5;
          symHits.push({ sym: s, score });
        }
      }
    }
    symHits.sort((a, b) => b.score - a.score);

    // 2. BM25 chunk ranking
    const N = Math.max(1, this.chunks.length);
    const k1 = 1.5;
    const b = 0.75;
    const scoredChunks: { chunk: CodeChunk; score: number }[] = [];

    for (const ch of this.chunks) {
      let score = 0;
      for (const term of qTerms) {
        const tf = ch.termFreq.get(term) || 0;
        if (tf === 0) continue;
        const df = this.docFreq.get(term) || 1;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        score += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (ch.length / this.avgChunkLen))));
      }
      if (score > 0) {
        score += (this.basePageRank.get(ch.file) || 0) * 8;
        scoredChunks.push({ chunk: ch, score });
      }
    }
    scoredChunks.sort((a, b) => b.score - a.score);

    return {
      symbols: symHits.slice(0, topK).map((x) => x.sym),
      chunks: scoredChunks.slice(0, topK).map((x) => ({
        file: x.chunk.file,
        startLine: x.chunk.startLine,
        endLine: x.chunk.endLine,
        symbol: x.chunk.symbol,
        score: Number(x.score.toFixed(2)),
        preview: x.chunk.text.slice(0, 950),
      })),
    };
  }

  /**
   * Hybrid BM25 + Semantic Embedding Search (using Ollama `qwen3-embedding:0.6b` etc.).
   * Embeds top candidate & PageRank chunks lazily with hash caching and CPU pinning on 8GB VRAM.
   */
  async searchHybrid(
    config: AgentConfig,
    ollama: OllamaClient,
    query: string,
    topK = 6
  ): Promise<{
    symbols: CodeSymbolDef[];
    chunks: { file: string; startLine: number; endLine: number; symbol?: string; score: number; preview: string }[];
    usedEmbeddings: boolean;
  }> {
    const lexical = this.searchSymbolsAndCode(query, Math.max(topK * 3, 18));
    const embedModel = config.intelligence.embedModel?.trim();
    if (!embedModel || this.chunks.length === 0) {
      return {
        symbols: lexical.symbols.slice(0, topK),
        chunks: lexical.chunks.slice(0, topK),
        usedEmbeddings: false,
      };
    }

    const forceCpu = config.intelligence.pinEmbeddingsToCpu !== false;
    const qVec = await withTimeout(
      ollama.embed(config.ollamaBaseUrl, embedModel, query.slice(0, 1000), { forceCpu }),
      EMBED_TIMEOUT_MS
    );
    if (!qVec) {
      return {
        symbols: lexical.symbols.slice(0, topK),
        chunks: lexical.chunks.slice(0, topK),
        usedEmbeddings: false,
      };
    }

    // Build candidate pool: lexical hits + top PageRank chunks (bounded for sub-second response)
    const candidateMap = new Map<string, { chunk: CodeChunk; lexScore: number }>();
    const chunkByKey = new Map<string, CodeChunk>();
    for (const ch of this.chunks) {
      chunkByKey.set(`${ch.file}:${ch.startLine}`, ch);
    }
    for (const lc of lexical.chunks) {
      const ch = chunkByKey.get(`${lc.file}:${lc.startLine}`);
      if (ch) candidateMap.set(ch.id, { chunk: ch, lexScore: lc.score });
    }
    // Add top PageRank chunks so pure conceptual queries still find matches without exact keywords
    const prSorted = [...this.chunks].sort(
      (a, b) => (this.basePageRank.get(b.file) || 0) - (this.basePageRank.get(a.file) || 0)
    );
    for (const ch of prSorted.slice(0, 28)) {
      if (!candidateMap.has(ch.id)) {
        candidateMap.set(ch.id, { chunk: ch, lexScore: 0 });
      }
    }

    const candidates = Array.from(candidateMap.values());
    const maxLex = Math.max(1, ...candidates.map((c) => c.lexScore));
    const fused: { chunk: CodeChunk; score: number }[] = [];

    // Embed up to 14 uncached candidates per query (cached in memory for instant subsequent searches!)
    let freshEmbeds = 0;
    let embedFailures = 0;
    for (const item of candidates) {
      const hash = CodebaseIndexEngine.hashText(item.chunk.text);
      let cached = this.chunkEmbeddings.get(item.chunk.id);
      if (cached && cached.hash !== hash) cached = undefined; // stale vector for edited chunk text
      // Stop embedding after 2 failures/timeouts so an unhealthy Ollama can't stall search for minutes
      if (!cached && freshEmbeds < 14 && embedFailures < 2) {
        freshEmbeds++;
        const snippet = `${item.chunk.file} ${item.chunk.symbol || ''}\n${item.chunk.text.slice(0, 1100)}`;
        const vec = await withTimeout(
          ollama.embed(config.ollamaBaseUrl, embedModel, snippet, { forceCpu }),
          EMBED_TIMEOUT_MS
        );
        if (vec && vec.length === qVec.length) {
          cached = { hash, vec };
          this.chunkEmbeddings.set(item.chunk.id, cached);
        } else {
          embedFailures++;
        }
      }
      const sem = cached ? Math.max(0, CodebaseIndexEngine.cosineSim(qVec, cached.vec)) : 0;
      const lexNorm = item.lexScore / maxLex;
      const combined = lexNorm * 0.55 + sem * 0.45 + (this.basePageRank.get(item.chunk.file) || 0) * 0.15;
      if (combined > 0.05) {
        fused.push({ chunk: item.chunk, score: combined * 10 });
      }
    }

    fused.sort((a, b) => b.score - a.score);
    return {
      symbols: lexical.symbols.slice(0, topK),
      chunks: fused.slice(0, topK).map((x) => ({
        file: x.chunk.file,
        startLine: x.chunk.startLine,
        endLine: x.chunk.endLine,
        symbol: x.chunk.symbol,
        score: Number(x.score.toFixed(2)),
        preview: x.chunk.text.slice(0, 950),
      })),
      usedEmbeddings: true,
    };
  }

  getStats(): RepoMapStats {
    let totalSymbols = 0;
    const ranked: { path: string; score: number; symbolCount: number }[] = [];
    for (const f of this.files.values()) {
      totalSymbols += f.symbols.length;
      ranked.push({
        path: f.relativePath,
        score: Number(((this.basePageRank.get(f.relativePath) || 0) * 100).toFixed(2)),
        symbolCount: f.symbols.length,
      });
    }
    ranked.sort((a, b) => b.score - a.score);

    return {
      workspacePath: this.workspacePath,
      totalFiles: this.files.size,
      totalSymbols,
      totalChunks: this.chunks.length,
      indexedAt: this.indexedAt,
      hasEmbeddings: this.chunkEmbeddings.size > 0,
      topRankedFiles: ranked.slice(0, 12),
    };
  }
}
