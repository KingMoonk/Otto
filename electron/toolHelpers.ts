import path from 'node:path';
import vm from 'node:vm';
import type { AgentConfig } from '../shared/types';
import type { SafetyEvaluation } from './safety';
import { getDefaultSpillDir } from './toolOutputCompressor';
import { looksLikeQuestion } from './questionDetect';

type ElectronRuntime = typeof import('electron');

/** Lazy Electron API accessor so packaged Otto CLI (`ELECTRON_RUN_AS_NODE=1`) never crashes on top-level `import 'electron'`. */
export function getElectronRuntime(): Partial<ElectronRuntime> | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('electron') as unknown;
    return mod && typeof mod === 'object' ? (mod as Partial<ElectronRuntime>) : null;
  } catch {
    return null;
  }
}

/**
 * PowerShell writes errors as CLIXML (`#< CLIXML <Objs ...>`) when its stderr is piped. Turn that
 * into the plain error lines a model (and a person) can read.
 */
export function cleanPowerShellErrors(stderr: string): string {
  if (!stderr.includes('#< CLIXML')) return stderr;
  const parts = [...stderr.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map((m) => m[1]);
  if (parts.length === 0) return stderr.replace(/#< CLIXML\s*/g, '');
  return parts
    .join('')
    .replace(/_x000D__x000A_/g, '\n')
    .replace(/_x000[DA]_/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .trim();
}

/** For `node --test src/x.mjs`: says that the "1 test passed" is no test at all. */
export function noTestsHint(files: string[]): string {
  if (files.length === 0) return '';
  const names = files.slice(0, 3).join(', ');
  return `This ran NO tests: ${names} ${files.length > 1 ? 'have' : 'has'} none, and Node counts merely loading a file as a passed test. It proves nothing about the code. Run \`node --test\` without a file name to run the project's tests, or name a test file.`;
}

/** A one-line nudge for the failures small models get stuck on (pip builds, timeouts, GUIs). */
export function shellFailureHint(command: string, exitCode: number, output: string, timeoutSec: number): string {
  if (exitCode === 124) {
    if (
      /\b(python|py|node|npm\s+(start|run\s+dev)|electron|npx\s+electron)\b/i.test(command) &&
      !/\b(pip|install|test|build)\b/i.test(command)
    ) {
      return 'The command kept running until it was stopped: it is probably a program that stays open (GUI, game, server). Launch it with start_process instead.';
    }
    return `Timed out after ${timeoutSec}s. If it was still working (a big install), run it again with a larger timeoutSec.`;
  }
  if (exitCode === 0) return '';
  if (
    /No matching distribution found for|Failed (to )?build|Getting requirements to build wheel did not run successfully|error: Microsoft Visual C\+\+/i.test(
      output
    )
  ) {
    const pkg =
      output.match(/No matching distribution found for ([\w.\-]+)/)?.[1] ||
      output.match(/Failed (?:to )?build ([\w.\-]+)/)?.[1] ||
      '';
    const fork = /^pygame$/i.test(pkg) || /pygame/i.test(command) ? ' For pygame use pygame-ce (same `import pygame`).' : '';
    return `pip found no ready-made build${pkg ? ` of ${pkg}` : ''} for this Python version.${fork} Or create the venv with an older Python via the py launcher (see [ENVIRONMENT]).`;
  }
  if (/is not recognized as (the name of )?a cmdlet|is not recognized as an internal or external command|CommandNotFoundException/i.test(output)) {
    return 'That program is not on PATH. Check the name, or call it by full path (for a venv: .venv\\Scripts\\python.exe).';
  }
  if (/running scripts is disabled on this system/i.test(output)) {
    return 'Script execution is blocked: skip Activate.ps1 and call the venv python directly (.venv\\Scripts\\python.exe).';
  }
  return '';
}

/** Tools that act on the app window (panels, theme, spider, clipboard, screen). Hidden in the terminal CLI. */
export const APP_WINDOW_TOOLS = new Set([
  'app_switch_mode',
  'app_set_theme',
  'app_open_panel',
  'app_open_file',
  'spider_choreograph',
  'clipboard_read',
  'clipboard_write',
  'send_notification',
  'open_url_or_app',
  'take_screenshot',
]);

/** Tools a guest's Otto runs on the collab host's files (the host re-checks every call). */
export const COLLAB_REMOTE_TOOLS = new Set([
  'read_file',
  'multi_read_files',
  'list_directory',
  'search_files',
  'file_outline',
  'write_file',
  'edit_file',
]);

/** Tools that never touch this machine's project or shell, so they stay usable in remote mode. */
export const COLLAB_LOCAL_SAFE_TOOLS = new Set([
  'web_search',
  'web_fetch',
  'calculate',
  'tool_search',
  'memory_recall',
  'note_search',
  'note_save',
]);

/** Hard cap for whole-file reads by read_file / multi_read_files (prevents multi-GB sync reads). */
export const MAX_READ_FILE_BYTES = 8 * 1024 * 1024;

/**
 * Normalizes model-supplied 1-based line bounds (which may be strings, NaN, 0, negative or
 * reversed) into a safe inclusive range. `defaultSpan` lines are returned when no end is given.
 */
export function clampLineRange(
  rawStart: unknown,
  rawEnd: unknown,
  totalLines: number,
  defaultSpan: number
): { start: number; end: number } {
  const toInt = (v: unknown): number | null => {
    if (v === undefined || v === null || v === '') return null;
    const n = Math.floor(Number(v));
    return Number.isFinite(n) ? n : null;
  };
  const s = toInt(rawStart);
  const start = Math.max(1, s ?? 1);
  const e = toInt(rawEnd);
  let end = e !== null && e >= start ? e : start + defaultSpan - 1;
  end = Math.min(totalLines, end);
  return { start, end };
}

export function countOccurrences(haystack: string, needle: string, fromIndex: number): number {
  if (!needle) return 0;
  let count = 0;
  let idx = haystack.indexOf(needle, fromIndex);
  while (idx >= 0) {
    count++;
    idx = haystack.indexOf(needle, idx + needle.length);
  }
  return count;
}

/** fetch() with a hard timeout that also honours the agent turn's cancel signal. */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)),
    timeoutMs
  );
  const onAbort = () => controller.abort(new Error('Request cancelled by user'));
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted && controller.signal.reason instanceof Error) {
      throw controller.signal.reason;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/** Reads a response body as text but stops after `maxBytes` (a huge download can't OOM main). */
export async function readBodyCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let received = 0;
  let out = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      out += decoder.decode(value, { stream: true });
      if (received >= maxBytes) {
        out += `\n...[response truncated at ${maxBytes} bytes]`;
        break;
      }
    }
    out += decoder.decode();
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore
    }
  }
  return out;
}

const MATH_MEMBERS = new Set(Object.getOwnPropertyNames(Math));

/**
 * Validates a `calculate` expression and rewrites bare math names (`sqrt`, `PI`) to `Math.x`.
 * Every identifier must be a real `Math` member, so property chains like
 * `this.constructor.constructor(...)` (a classic node:vm sandbox escape to `process`) are rejected.
 */
export function compileMathExpression(
  expr: string
): { ok: true; code: string } | { ok: false; error: string } {
  if (!expr) return { ok: false, error: 'Empty math expression.' };
  if (expr.length > 400) return { ok: false, error: 'Math expression too long.' };
  if (!/^[0-9+\-*/().,%\s^a-zA-Z_]+$/.test(expr)) {
    return { ok: false, error: 'Invalid characters in math expression.' };
  }
  let bad: string | null = null;
  const code = expr
    .replace(/\^/g, '**')
    .replace(/\bMath\s*\.\s*/g, '')
    .replace(/[A-Za-z_][A-Za-z0-9_]*/g, (id: string, offset: number, whole: string) => {
      if (/^e\d*$/i.test(id) && offset > 0 && /[0-9]/.test(whole[offset - 1])) return id;
      if (MATH_MEMBERS.has(id)) return `Math.${id}`;
      if (bad === null) bad = id;
      return id;
    });
  if (bad !== null) {
    return {
      ok: false,
      error: `Unsupported identifier "${bad}" in math expression. Use numbers, operators and Math functions (sqrt, sin, PI, ...).`,
    };
  }
  if (/(?<![0-9]|\bMath)\.(?![0-9])/.test(code)) {
    return { ok: false, error: 'Property access is not allowed in math expressions.' };
  }
  return { ok: true, code: `(${code})` };
}

/**
 * Runs a model-supplied regex in an isolated vm context with a hard timeout so catastrophic
 * backtracking (ReDoS) cannot freeze the Electron main process.
 */
export function runRegexWithTimeout(
  pattern: string,
  flags: string,
  text: string,
  maxMatches: number,
  timeoutMs: number
): string[] {
  const safeFlags = Array.from(
    new Set((flags.includes('g') ? flags : `${flags}g`).replace(/[^dgimsuyv]/g, ''))
  ).join('');
  const sandbox = Object.create(null) as Record<string, unknown>;
  sandbox.pattern = pattern;
  sandbox.flags = safeFlags;
  sandbox.text = text;
  sandbox.maxMatches = maxMatches;
  let out: string;
  try {
    out = vm.runInNewContext(
      `(() => {
        const re = new RegExp(pattern, flags);
        const found = [];
        let m;
        while ((m = re.exec(text)) !== null && found.length < maxMatches) {
          found.push('@' + m.index + ': ' + JSON.stringify(m[0]) + (m.length > 1 ? ' groups=' + JSON.stringify(Array.prototype.slice.call(m, 1)) : ''));
          if (m[0].length === 0) re.lastIndex++;
        }
        return found.join('\\u0000');
      })()`,
      sandbox,
      { timeout: timeoutMs }
    ) as string;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/timed out/i.test(msg)) {
      throw new Error(
        `Regex evaluation exceeded ${timeoutMs}ms (catastrophic backtracking?) — simplify the pattern.`
      );
    }
    throw new Error(msg);
  }
  return out ? out.split('\u0000') : [];
}

/** Mutating tools whose target path is NOT checked by SafetyEngine (it only covers read/write/edit/list). */
const SANDBOXED_MUTATING_PATH_TOOLS = new Set(['delete_file', 'create_directory', 'patch_json', 'create_document']);
/** Read tools that bypass SafetyEngine's strict-mode read sandbox. */
const SANDBOXED_READ_PATH_TOOLS = new Set([
  'file_outline',
  'csv_inspect',
  'regex_test',
  'multi_read_files',
  'file_stat_tree',
]);

export function isPathInsideRoots(resolved: string, roots: string[]): boolean {
  const target = path.resolve(resolved).toLowerCase();
  return roots
    .filter(Boolean)
    .map((r) => path.resolve(r).toLowerCase())
    .some((root) => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep));
}

/**
 * Extends SafetyEngine's workspace sandbox to path-bearing tools it does not inspect, so e.g.
 * `delete_file("C:/Windows/...")` or `../../` traversal cannot silently escape the workspace
 * when the sandbox is enabled. Writes outside the roots need an explicit one-off approval
 * (denied outright in strict mode); reads are only restricted in strict mode (mirrors read_file).
 */
export function applyExtendedSandboxPolicy(
  config: AgentConfig,
  toolName: string,
  args: Record<string, unknown>,
  evaluation: SafetyEvaluation
): SafetyEvaluation & { forceAsk?: boolean } {
  if (evaluation.decision === 'deny') return evaluation;
  const safety = config.safety;
  if (!safety?.sandboxToWorkspace) return evaluation;
  const isWrite =
    SANDBOXED_MUTATING_PATH_TOOLS.has(toolName) &&
    !(toolName === 'patch_json' && args.value === undefined);
  const isStrictRead =
    !isWrite &&
    safety.preset === 'strict' &&
    (SANDBOXED_READ_PATH_TOOLS.has(toolName) || toolName === 'patch_json');
  if (!isWrite && !isStrictRead) return evaluation;

  const rawPaths: string[] = [];
  if (toolName === 'multi_read_files' && Array.isArray(args.files)) {
    for (const f of args.files) {
      const p = f && typeof f === 'object' ? (f as Record<string, unknown>).path : undefined;
      if (typeof p === 'string' && p.trim()) rawPaths.push(p.trim());
    }
  } else if (typeof args.path === 'string' && args.path.trim()) {
    rawPaths.push(args.path.trim());
  }
  if (rawPaths.length === 0) return evaluation;

  const roots = [
    config.workspacePath,
    ...(safety.allowedPaths || []),
    ...(isStrictRead ? [getDefaultSpillDir()] : []),
  ];
  const outside = rawPaths
    .map((p) => (path.isAbsolute(p) ? path.normalize(p) : path.resolve(config.workspacePath, p)))
    .find((abs) => !isPathInsideRoots(abs, roots));
  if (!outside) return evaluation;

  if (safety.preset === 'strict') {
    return {
      decision: 'deny',
      riskLevel: 'high',
      reason: `Path "${outside}" is outside the sandboxed workspace root.`,
    };
  }
  return {
    decision: 'ask',
    riskLevel: 'high',
    reason: `${toolName} targets "${outside}", which is outside the sandboxed workspace root.`,
    forceAsk: true,
  };
}

export function fullscreenWarning(content: string): string {
  if (!/pygame\.FULLSCREEN|-fullscreen['"]?\s*,\s*(True|1|true)|\bfullscreen\s*:\s*true|\.setFullScreen\(\s*true/.test(content)) return '';
  return "\nNOTE: this opens full screen, which covers the user's whole screen (pygame may also change the display resolution) and is hard to test. Use a normal window unless the user asked for full screen.";
}

export function ottobotQuestionNote(name: string, id: string, reply: string): string {
  if (!looksLikeQuestion(reply)) return '';
  return `\n\n[${name} is asking YOU (the lead) a question. You answer it: call send_agent_message(to="${id}", message="<your answer>"), then wait_for_ottobots for its result. Do not end your turn with the question unanswered.]`;
}

export function missingCwd(asked: string, workspace: string): string {
  return `The folder cwd="${asked}" does not exist. cwd is relative to the project folder (${workspace}), where commands already run: leave cwd out, or name a subfolder that exists.`;
}

export function pngSize(b64: string): { w: number; h: number } | null {
  try {
    const head = Buffer.from(b64.slice(0, 64), 'base64');
    if (head.length < 24 || head.toString('ascii', 12, 16) !== 'IHDR') return null;
    return { w: head.readUInt32BE(16), h: head.readUInt32BE(20) };
  } catch {
    return null;
  }
}

export function packageScriptWarning(rel: string, content: string): string {
  if (!/(^|\/)package\.json$/i.test(rel)) return '';
  try {
    const scripts = (JSON.parse(content) as { scripts?: Record<string, unknown> }).scripts || {};
    const start = String(scripts.start ?? '');
    if (/\bnpm\s+(run\s+)?start\b/.test(start)) {
      return '\nWARNING: the "start" script runs `npm start` again, so `npm start` will loop forever. Make it just "electron ." (or the real start command).';
    }
  } catch {
    return '\nWARNING: package.json is not valid JSON, so npm will refuse to run it.';
  }
  return '';
}

/** read_file's numbered-lines view of a text the agent is shown instead of the file on disk. */
export function formatFileForAgent(raw: string, args: Record<string, unknown>, rel: string, pending: boolean): string {
  const lines = raw.split(/\r?\n/);
  const { start, end } = clampLineRange(args.startLine, args.endLine, lines.length, 250);
  if (start > lines.length) {
    return `${rel} has only ${lines.length} line(s); requested startLine ${start} is past the end of the file.`;
  }
  const body = lines
    .slice(start - 1, end)
    .map((l, idx) => `${start + idx}: ${l}`)
    .join('\n');
  const note = pending ? `(${rel} with your suggested edits that are still waiting for review)\n` : '';
  return end < lines.length
    ? `${note}${body}\n...(showing L${start}-L${end} of ${lines.length}; call read_file with startLine=${end + 1} to continue)`
    : `${note}${body}`;
}
