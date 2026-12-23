import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Bridge to Otto's compiled Rust helper (`otto-helper.exe`, built from `native/otto-helper`)
 * and optional system `rg` (ripgrep).
 *
 * Every function returns `null` if the native binary isn't present or fails, so callers fall
 * back seamlessly to the existing PowerShell / JavaScript implementations with zero breakage.
 */

let cachedHelperPath: string | null | undefined;
let cachedRgPath: string | null | undefined;

export function resetNativeHelperCache(): void {
  cachedHelperPath = undefined;
  cachedRgPath = undefined;
}

/** Locate the bundled or locally compiled `otto-helper` executable, or null if absent. */
export function findNativeHelper(): string | null {
  if (cachedHelperPath !== undefined) return cachedHelperPath;
  const binName = os.platform() === 'win32' ? 'otto-helper.exe' : 'otto-helper';
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, binName) : '',
    path.join(__dirname, '..', '..', 'build', binName),
    path.join(__dirname, '..', 'build', binName),
    path.join(process.cwd(), 'build', binName),
  ].filter(Boolean);

  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        cachedHelperPath = p;
        return p;
      }
    } catch {
      // try next
    }
  }
  cachedHelperPath = null;
  return null;
}

/** Detect system `rg` (ripgrep) on PATH once per process. */
export function findRipgrep(): Promise<string | null> {
  if (cachedRgPath !== undefined) return Promise.resolve(cachedRgPath);
  const bin = os.platform() === 'win32' ? 'rg.exe' : 'rg';
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { windowsHide: true, timeout: 3000 }, (err) => {
      cachedRgPath = err ? null : bin;
      resolve(cachedRgPath);
    });
  });
}

function execHelper(
  helperPath: string,
  args: string[],
  opts?: { timeoutMs?: number; maxBuffer?: number; signal?: AbortSignal }
): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(
        helperPath,
        args,
        {
          windowsHide: true,
          timeout: opts?.timeoutMs ?? 20_000,
          maxBuffer: opts?.maxBuffer ?? 32 * 1024 * 1024,
          signal: opts?.signal,
        },
        (err, stdout) => {
          if (err) {
            resolve(null);
            return;
          }
          resolve(String(stdout || ''));
        }
      );
    } catch {
      resolve(null);
    }
  });
}

/** Native Win32 process-tree window enumeration (`pid\tprocessName\ttitle` lines). */
export async function runNativeWindows(pids: number[]): Promise<string | null> {
  if (os.platform() !== 'win32' || pids.length === 0) return null;
  const helper = findNativeHelper();
  if (!helper) return null;
  return execHelper(
    helper,
    ['windows', ...pids.map((n) => String(Math.floor(n)))],
    { timeoutMs: 10_000 }
  );
}

/** Native Win32 PrintWindow screenshot + uniformity + 48x36 hex signature. */
export async function runNativeCapture(
  pid: number,
  hwnd = 0
): Promise<{ b64: string; uniform: number; sig: string } | null> {
  if (os.platform() !== 'win32') return null;
  const helper = findNativeHelper();
  if (!helper) return null;
  const out = await execHelper(helper, ['capture', String(Math.floor(pid)), String(Math.floor(hwnd))], {
    timeoutMs: 15_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (out === null) return null;
  const trimmed = out.trim();
  if (!trimmed) return { b64: '', uniform: 0, sig: '' };
  const lines = trimmed.split(/\r?\n/);
  let uniform = 0;
  let sig = '';
  const rest: string[] = [];
  for (const l of lines) {
    if (l.startsWith('U:')) uniform = Number(l.slice(2)) || 0;
    else if (l.startsWith('S:')) sig = l.slice(2).trim();
    else rest.push(l);
  }
  const b64 = rest.join('').trim();
  return /^[A-Za-z0-9+/=]{200,}$/.test(b64) ? { b64, uniform, sig } : { b64: '', uniform: 0, sig: '' };
}

/**
 * Native Win32 SendInput / PostMessageW action runner. Null only when nothing was sent: a run that
 * broke off half-way must not be repeated through the PowerShell fallback.
 */
export async function runNativeInput(
  pid: number,
  b64Actions: string,
  opts: { hwnd?: number; mode?: string; timeoutMs?: number } = {}
): Promise<string | null> {
  if (os.platform() !== 'win32') return null;
  const helper = findNativeHelper();
  if (!helper) return null;
  const args = ['input', String(Math.floor(pid)), b64Actions, opts.mode ?? '', String(Math.floor(opts.hwnd ?? 0))];
  return new Promise((resolve) => {
    execFile(helper, args, { windowsHide: true, timeout: opts.timeoutMs ?? 60_000 }, (err, stdout) => {
      if (!err) return resolve(String(stdout || ''));
      // Could not start (a text code like ENOENT), or refused the list before sending anything (exit 1).
      const code = (err as { code?: string | number }).code;
      if (typeof code === 'string' || code === 1) return resolve(null);
      resolve(err.killed ? 'the input took too long and was stopped part-way' : 'the input helper stopped part-way');
    });
  });
}

/** The controls of a window through UI Automation, one tab-separated line each. No PowerShell fallback. */
export async function runNativeControls(pid: number, hwnd = 0): Promise<string | null> {
  if (os.platform() !== 'win32') return null;
  const helper = findNativeHelper();
  if (!helper) return null;
  return execHelper(helper, ['controls', String(Math.floor(pid)), String(Math.floor(hwnd))], { timeoutMs: 10_000 });
}

/** Native Win32 OS control subcommands (`key`, `list-windows`, `window`, `minimize-all`). */
export async function runNativeOs(args: string[]): Promise<string | null> {
  if (os.platform() !== 'win32') return null;
  const helper = findNativeHelper();
  if (!helper) return null;
  return execHelper(helper, ['os', ...args], { timeoutMs: 10_000 });
}

/**
 * Native Win32 Toolhelp32 child-PID lookup (`orphans <parentPid> [sinceFileTimeUtc]`).
 * Returns `null` if the native helper is unavailable so callers can fall back to PowerShell CIM.
 */
export async function runNativeOrphans(
  parentPid: number,
  sinceFileTimeUtc?: string
): Promise<number[] | null> {
  if (os.platform() !== 'win32') return null;
  const helper = findNativeHelper();
  if (!helper) return null;
  const args = ['orphans', String(Math.floor(parentPid))];
  if (sinceFileTimeUtc) args.push(sinceFileTimeUtc);
  const out = await execHelper(helper, args, { timeoutMs: 5_000 });
  if (out === null) return null;
  return out
    .split(/\s+/)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
}

export interface NativeIndexedFile {
  relativePath: string;
  lineCount: number;
  size: number;
  symbols: Array<{ kind: string; name: string; line: number; signature: string }>;
}

interface NativeIndexOptions {
  maxFiles?: number;
  maxBytes?: number;
}

function nativeIndexArgs(root: string, opts?: NativeIndexOptions): string[] {
  return ['index', root, '--max-files', String(opts?.maxFiles ?? 900), '--max-bytes', String(opts?.maxBytes ?? 260_000)];
}

function parseNativeIndex(out: string): NativeIndexedFile[] {
  const files: NativeIndexedFile[] = [];
  let current: NativeIndexedFile | null = null;
  for (const line of out.split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith('F\t')) {
      const [, rel, lc, sz] = line.split('\t');
      if (!rel) continue;
      current = {
        relativePath: rel,
        lineCount: Number(lc) || 1,
        size: Number(sz) || 0,
        symbols: [],
      };
      files.push(current);
    } else if (line.startsWith('S\t') && current) {
      const parts = line.split('\t');
      if (parts.length >= 4) {
        current.symbols.push({
          kind: parts[1] || 'function',
          name: parts[2],
          line: Number(parts[3]) || 1,
          signature: parts.slice(4).join('\t'),
        });
      }
    }
  }
  return files;
}

/** Multi-threaded Rust workspace scanner + symbol extractor. `null` if the native binary isn't present. */
export async function runNativeIndex(root: string, opts?: NativeIndexOptions): Promise<NativeIndexedFile[] | null> {
  const helper = findNativeHelper();
  if (!helper) return null;
  const out = await execHelper(helper, nativeIndexArgs(root, opts), { timeoutMs: 60_000, maxBuffer: 16 * 1024 * 1024 });
  return out === null ? null : parseNativeIndex(out);
}

/** The same, but the whole app waits for it: only for the command line. */
export function runNativeIndexSync(root: string, opts?: NativeIndexOptions): NativeIndexedFile[] | null {
  const helper = findNativeHelper();
  if (!helper) return null;
  try {
    return parseNativeIndex(
      execFileSync(helper, nativeIndexArgs(root, opts), { windowsHide: true, timeout: 15_000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' })
    );
  } catch {
    return null;
  }
}

/**
 * Fast native workspace search: prefers system `rg` (ripgrep) if installed, then Otto's
 * multi-threaded Rust `otto-helper search`. Returns `null` if neither is available so the
 * caller can fall back to the JS walker.
 */
export async function runFastSearch(opts: {
  root: string;
  query: string;
  glob?: string;
  /** Plain `*` patterns; a file has to match one of them. */
  globs?: string[];
  /** `files` looks at names and returns paths; the others return `path:line: text`. */
  mode?: 'text' | 'regex' | 'files';
  /** The query is a pattern (always so in `regex` mode). */
  pattern?: boolean;
  maxHits?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}): Promise<string[] | null> {
  const maxHits = opts.maxHits ?? 60;
  const maxBytes = opts.maxBytes ?? 512_000;
  const mode = opts.mode ?? 'text';
  const pattern = mode === 'regex' || (opts.pattern ?? false);
  const globs = [...(opts.globs ?? []), ...(opts.glob ? [opts.glob] : [])];

  // 1. Try ripgrep (`rg`) if installed on PATH
  const rg = mode === 'files' ? null : await findRipgrep();
  if (rg) {
    const rgArgs = [
      '--no-heading',
      '--line-number',
      '--color=never',
      '--ignore-case',
      ...(pattern ? [] : ['--fixed-strings']),
      `--max-filesize=${maxBytes}`,
      // The last filter that fits a file wins, so the folders to leave out come after the wanted ones.
      ...globs.map((g) => `--glob=${g}`),
      '--glob=!node_modules/**',
      '--glob=!.git/**',
      '--glob=!dist/**',
      '--glob=!dist-electron/**',
      '--glob=!release/**',
      '--glob=!target/**',
    ];
    rgArgs.push('--', opts.query, '.');

    const rgHits = await new Promise<string[] | null>((resolve) => {
      execFile(
        rg,
        rgArgs,
        { cwd: opts.root, windowsHide: true, timeout: 15_000, maxBuffer: 4 * 1024 * 1024, signal: opts.signal },
        (err, stdout) => {
          // rg exits 0 on matches, 1 on no matches, 2 on error
          const code = (err as { code?: number } | null)?.code;
          if (err && code !== 1) {
            resolve(null);
            return;
          }
          const lines = String(stdout || '')
            .split(/\r?\n/)
            .filter(Boolean)
            .slice(0, maxHits)
            .map((line) => {
              const m = /^([^:]+):(\d+):(.*)$/.exec(line);
              if (!m) return line.slice(0, 180);
              const rel = m[1].replace(/^\.[/\\]/, '').replace(/\\/g, '/');
              return `${rel}:${m[2]}: ${m[3].trim().slice(0, 140)}`;
            });
          resolve(lines);
        }
      );
    });
    if (rgHits !== null) return rgHits;
  }

  // 2. Try bundled multi-threaded Rust `otto-helper search`
  const helper = findNativeHelper();
  if (!helper) return null;
  const helperArgs = ['search', opts.root, opts.query, '--max', String(maxHits), '--max-bytes', String(maxBytes)];
  if (pattern) helperArgs.push('--regex');
  if (mode === 'files') helperArgs.push('--files');
  for (const g of globs) helperArgs.push('--glob', g);
  const out = await execHelper(helper, helperArgs, { timeoutMs: 15_000, maxBuffer: 4 * 1024 * 1024, signal: opts.signal });
  if (out === null) return null;
  return out
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter(Boolean)
    .slice(0, maxHits);
}
