import { parseTaskItems } from '../shared/agentChain';
import { webSearch } from './webSearch';
import { findSymbolRanges, replaceSymbol } from './symbolEdit';
import { loadAgentDefs, type AgentDef } from './agentDefs';
import type { SuggestionEngine } from './suggestionEngine';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { clipboard, desktopCapturer, Notification, shell } from 'electron';
import type {
  AgentAwarenessEvent,
  ChatImageAttachment,
  AgentStrideMode,
  AgentConfig,
  AgentTimerRecord,
  AgentToolDef,
  AgentUiActionEvent,
  AppThemeId,
  AppViewMode,
  CodeCopilotMode,
  CoreMemoryBlock,
  LiveFileEditEvent,
  PanelId,
  PendingApproval,
  PendingUserQuestion,
  ProposedEdit,
  SpiderActionKind,
  SpiderActionStep,
  SpiderEmotion,
  ToolCallRecord,
  UserQuestionItem,
  UserQuestionResponse,
} from '../shared/types';
import { AppStore } from './store';
import { SafetyEngine, type SafetyEvaluation } from './safety';
import { GraphifyEngine } from './graphify';
import { ShellManager } from './shellManager';
import { OllamaClient } from './ollama';
import { MCPManager } from './mcpClient';
import { CodebaseIndexEngine } from './codebaseIndex';
import { HierarchicalMemoryEngine } from './memoryEngine';
import { ProjectRunner } from './projectRunner';
import { CheckpointEngine } from './checkpointEngine';
import type { DiagnosticsEngine } from './diagnosticsEngine';
import type { RabbitManager } from './rabbitManager';
import { looksLikeQuestion } from './questionDetect';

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

/** A one-line nudge for the failures small models get stuck on (pip builds, timeouts, GUIs). */
export function shellFailureHint(command: string, exitCode: number, output: string, timeoutSec: number): string {
  if (exitCode === 124) {
    if (/\b(python|py|node|npm\s+(start|run\s+dev)|electron|npx\s+electron)\b/i.test(command) && !/\b(pip|install|test|build)\b/i.test(command)) {
      return 'The command kept running until it was stopped: it is probably a program that stays open (GUI, game, server). Launch it with start_process instead.';
    }
    return `Timed out after ${timeoutSec}s. If it was still working (a big install), run it again with a larger timeoutSec.`;
  }
  if (exitCode === 0) return '';
  if (/No matching distribution found for|Failed (to )?build|Getting requirements to build wheel did not run successfully|error: Microsoft Visual C\+\+/i.test(output)) {
    const pkg = output.match(/No matching distribution found for ([\w.\-]+)/)?.[1] || output.match(/Failed (?:to )?build ([\w.\-]+)/)?.[1] || '';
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
import type { AgentComms } from './agentComms';
import { describeProcess, looksLikeGuiLaunch, ProcessManager, signatureChange, signatureDetailCells, withScriptInterpreter } from './processManager';
import { parseInputActions, sendWindowInput, warmWindowTools } from './windowInput';
import { makeGlobMatcher, SEARCH_SKIP_DIRS } from './globMatch';
import { checkLeadingCd, mapForeignRootedPath, stripRepeatedWorkspacePrefix } from './pathMapping';
import { LEAD_AGENT_ID } from './agentBoards';
import type { RsiJournal } from './rsiJournal';
import type { HarnessRsiEngine } from './harnessRsi';
import type { ReflexionEngine } from './reflexionEngine';
import {
  controlWindowsMediaVolume,
  launchWindowsApp,
  manageWindowsDesktop,
  openInWindowsBrowser,
  runWindowsPowerAction,
  runWindowsSystemSettings,
  type WindowsBrowserKind,
} from './windowsControl';
import { getRuleStatus } from './reflexionEngine';
import type { HorizonLedger } from './horizonLedger';
import { buildEditMissRecoveryHint } from './toolCallRepair';
import { rankToolsForQuery } from './toolSchemaRouter';

export interface ApprovalDecision {
  approved: boolean;
  allowForSession?: boolean;
}

/**
 * When `findFuzzySnippetMatch` falls back to `line-trimmed` mode because a small local model
 * emitted `target` (and `replacement`) at the wrong indentation level, preserve the file's real
 * indentation so splicing `replacement` never causes Python IndentationErrors or flattened blocks.
 */
export function reindentReplacementForFuzzyMatch(
  matched: string,
  target: string,
  replacement: string
): string {
  if (!replacement) return replacement;
  const firstNonEmpty = (s: string) => s.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
  const lead = (l: string) => (/^[ \t]*/.exec(l)?.[0] ?? '');
  const matchedIndent = lead(firstNonEmpty(matched));
  const targetIndent = lead(firstNonEmpty(target));
  if (matchedIndent === targetIndent) return replacement;
  const replFirst = firstNonEmpty(replacement);
  if (!replFirst) return replacement;
  const replIndent = lead(replFirst);
  // If the model already indented replacement to match the file, leave it alone.
  if (replIndent === matchedIndent) return replacement;

  const eol = replacement.includes('\r\n') ? '\r\n' : '\n';
  const lines = replacement.split(/\r?\n/);

  if (matchedIndent.startsWith(targetIndent)) {
    const add = matchedIndent.slice(targetIndent.length);
    return lines.map((l) => (l.trim().length > 0 ? add + l : l)).join(eol);
  }
  if (targetIndent.startsWith(matchedIndent)) {
    const strip = targetIndent.slice(matchedIndent.length);
    return lines
      .map((l) => (l.trim().length > 0 && l.startsWith(strip) ? l.slice(strip.length) : l))
      .join(eol);
  }
  return lines
    .map((l) => {
      if (l.trim().length === 0) return l;
      if (targetIndent && l.startsWith(targetIndent)) return matchedIndent + l.slice(targetIndent.length);
      return matchedIndent + l;
    })
    .join(eol);
}

/**
 * 3-tier resilient snippet matcher tailored for 4B-9B local models:
 * 1. Exact substring match (picking the occurrence closest to `hintLine` if supplied)
 * 2. Line-trimmed (indentation & CRLF tolerant) contiguous block match
 * 3. Collapsed-whitespace token match
 */
export function findFuzzySnippetMatch(
  source: string,
  target: string,
  hintLine?: number
): { start: number; end: number; matched: string; mode: 'exact' | 'line-trimmed' | 'whitespace' } | null {
  if (!target) return null;
  const validHint = typeof hintLine === 'number' && Number.isFinite(hintLine) && hintLine >= 1 ? Math.floor(hintLine) : null;

  // Tier 1: Exact match (disambiguated by hintLine when multiple occurrences exist)
  const exactIdx = source.indexOf(target);
  if (exactIdx >= 0) {
    let bestIdx = exactIdx;
    if (validHint !== null) {
      let bestDist = Infinity;
      let cursor = exactIdx;
      while (cursor >= 0) {
        const lineNum = source.slice(0, cursor).split(/\r?\n/).length;
        const dist = Math.abs(lineNum - validHint);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = cursor;
        }
        cursor = source.indexOf(target, cursor + Math.max(1, target.length));
      }
    }
    return {
      start: bestIdx,
      end: bestIdx + target.length,
      matched: target,
      mode: 'exact',
    };
  }

  // Tier 2: Line-trimmed match (tolerates leading/trailing indentation & \r\n vs \n)
  const srcLineMatches: { text: string; start: number; end: number }[] = [];
  const lineRe = /[^\r\n]*(?:\r?\n|$)/g;
  let lm: RegExpExecArray | null;
  while ((lm = lineRe.exec(source)) !== null) {
    if (lm[0].length === 0 && lm.index === source.length) break;
    srcLineMatches.push({
      text: lm[0].replace(/\r?\n$/, ''),
      start: lm.index,
      end: lm.index + lm[0].length,
    });
  }

  const targetLines = target.replace(/\r\n/g, '\n').split('\n');
  while (targetLines.length > 0 && targetLines[0].trim() === '') targetLines.shift();
  while (targetLines.length > 0 && targetLines[targetLines.length - 1].trim() === '') targetLines.pop();
  const trimmedTarget = targetLines.map((l) => l.trim());

  if (trimmedTarget.length > 0 && trimmedTarget.length <= srcLineMatches.length) {
    let bestLineIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i <= srcLineMatches.length - trimmedTarget.length; i++) {
      let ok = true;
      for (let j = 0; j < trimmedTarget.length; j++) {
        if (srcLineMatches[i + j].text.trim() !== trimmedTarget[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        if (validHint === null) {
          bestLineIdx = i;
          break;
        }
        const dist = Math.abs(i + 1 - validHint);
        if (dist < bestDist) {
          bestDist = dist;
          bestLineIdx = i;
        }
      }
    }
    if (bestLineIdx >= 0) {
      const start = srcLineMatches[bestLineIdx].start;
      const last = srcLineMatches[bestLineIdx + trimmedTarget.length - 1];
      const end = last.start + last.text.length;
      return {
        start,
        end,
        matched: source.slice(start, end),
        mode: 'line-trimmed',
      };
    }
  }

  // Tier 3: Collapsed whitespace regex match (for single-line/minor spacing differences)
  const collapsed = target.trim().replace(/\s+/g, ' ');
  if (collapsed.length >= 6 && collapsed.length <= 1600) {
    const escaped = collapsed
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/ /g, '\\s+');
    try {
      const re = new RegExp(escaped);
      const m = re.exec(source);
      if (m) {
        return {
          start: m.index,
          end: m.index + m[0].length,
          matched: m[0],
          mode: 'whitespace',
        };
      }
    } catch {
      // ignore regex edge case
    }
  }

  return null;
}

/** Hard cap for whole-file reads by read_file / multi_read_files (prevents multi-GB sync reads). */
const MAX_READ_FILE_BYTES = 8 * 1024 * 1024;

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

function countOccurrences(haystack: string, needle: string, fromIndex: number): number {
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
async function fetchWithTimeout(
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
async function readBodyCapped(res: Response, maxBytes: number): Promise<string> {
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
      // Exponent part of a numeric literal such as 1e5 / 2.5e-3 (not a real identifier)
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
  // After rewriting, a "." may only appear inside numbers or right after our own "Math" prefix.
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
  const safeFlags = Array.from(new Set((flags.includes('g') ? flags : `${flags}g`).replace(/[^dgimsuyv]/g, ''))).join('');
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

  const roots = [config.workspacePath, ...(safety.allowedPaths || [])];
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

/**
 * A target that stops mid-line, with a replacement that already carries the rest of that line
 * (or starts with the part of the line before the target), would duplicate that text: small
 * models do this all the time ("...our doubts" -> "...our doubts of today.",). Widen the match to
 * the whole line in exactly that case.
 */
export function widenPartialLineMatch(
  cur: string,
  start: number,
  end: number,
  replacement: string
): { start: number; end: number } {
  let s = start;
  let e = end;
  const lineStart = cur.lastIndexOf('\n', start - 1) + 1;
  const prefix = cur.slice(lineStart, start);
  if (prefix && replacement.startsWith(prefix)) s = lineStart;
  if (end > 0 && cur[end - 1] !== '\n') {
    let eol = cur.indexOf('\n', end);
    if (eol < 0) eol = cur.length;
    if (eol > end && cur[eol - 1] === '\r') eol--;
    const rest = cur.slice(end, eol);
    if (rest.trim() && replacement.endsWith(rest)) e = eol;
  }
  return { start: s, end: e };
}

/**
 * Top-level functions/classes an edit made appear twice. Small models often replace a few lines
 * inside a function with the whole function, nesting a second copy in the first.
 */
export function newlyDuplicatedDefinitions(before: string, after: string): string[] {
  const defs = (text: string) => {
    const m = new Map<string, number>();
    const re = /^(?:export\s+)?(?:async\s+)?(?:function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(|def\s+(\w+)\s*\(|class\s+([A-Za-z_$][\w$]*))/gm;
    for (const x of text.matchAll(re)) {
      const name = x[1] || x[2] || x[3];
      m.set(name, (m.get(name) || 0) + 1);
    }
    return m;
  };
  const a = defs(before);
  const out: string[] = [];
  for (const [name, n] of defs(after)) if (n >= 2 && n > (a.get(name) || 0)) out.push(name);
  return out;
}

/** Width and height of a base64 PNG, from its IHDR header. */
/**
 * Fullscreen takes over the user's whole screen (pygame can even switch the display resolution), and
 * Otto's screenshots and input target a normal window. One run made a ball game fullscreen unasked.
 */
export function fullscreenWarning(content: string): string {
  if (!/pygame\.FULLSCREEN|-fullscreen['"]?\s*,\s*(True|1|true)|\bfullscreen\s*:\s*true|\.setFullScreen\(\s*true/.test(content)) return '';
  return "\nNOTE: this opens full screen, which covers the user's whole screen (pygame may also change the display resolution) and is hard to test. Use a normal window unless the user asked for full screen.";
}

/**
 * An Ottobot's reply that asks the lead something: say so, and how to answer. One lead read Quill's
 * "which port should I use?" and wrote "Otto, tell it to use 8080" as its own final answer.
 */
export function ottobotQuestionNote(name: string, id: string, reply: string): string {
  if (!looksLikeQuestion(reply)) return '';
  return `\n\n[${name} is asking YOU (the lead) a question. You answer it: call send_agent_message(to="${id}", message="<your answer>"), then wait_for_ottobots for its result. Do not end your turn with the question unanswered.]`;
}

/** The message for a `cwd` argument that names no folder. */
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

/** A package.json whose start script calls npm start again loops forever (seen in an e2e run). */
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

/**
 * A model stuck in a repetition loop writes the same lines hundreds of times (one 9B run wrote a
 * 116 KB "typing tester" that was 470 copies of one sentence list). Spot that before it lands on
 * disk: a non-trivial line repeated 30+ times where repeated lines are most of the file.
 */
export function findGenerationLoop(content: string): { line: string; count: number; share: number } | null {
  const lines = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 100) return null;
  const counts = new Map<string, number>();
  for (const l of lines) if (l.length >= 15) counts.set(l, (counts.get(l) || 0) + 1);
  let top = '';
  let topCount = 0;
  let repeated = 0;
  for (const [l, c] of counts) {
    if (c >= 10) repeated += c;
    if (c > topCount) {
      top = l;
      topCount = c;
    }
  }
  const share = Math.round((repeated / lines.length) * 100);
  return topCount >= 30 && share >= 40 ? { line: top, count: topCount, share } : null;
}

/**
 * The edit_file replacement on a text: same matching rules as the tool (fuzzy snippet match,
 * keeps CRLF files CRLF). `{file}` in an error is replaced by the caller.
 */
export function computeSnippetEdit(
  cur: string,
  args: Record<string, unknown>
): { updated: string; startLine: number; endLine: number } | { error: string } {
  const target = String(args.target ?? '');
  if (!target) {
    return { error: 'empty `target`. Provide the exact existing lines to replace (or use write_file to rewrite the file).' };
  }
  let replacement = String(args.replacement ?? '');
  if (cur.includes('\r\n')) replacement = replacement.replace(/\r?\n/g, '\r\n');
  const hintLine = args.startLine !== undefined ? Number(args.startLine) : undefined;
  const match = findFuzzySnippetMatch(cur, target, hintLine);
  if (!match) {
    const hint = buildEditMissRecoveryHint(cur, target);
    return { error: `target snippet not found in {file}.${hint ? `\n\n${hint}` : ' Call read_file around the lines you want to edit first.'}` };
  }
  if (match.mode === 'line-trimmed') {
    replacement = reindentReplacementForFuzzyMatch(match.matched, target, replacement);
  }
  const span = widenPartialLineMatch(cur, match.start, match.end, replacement);
  const startLine = cur.slice(0, span.start).split(/\r?\n/).length;
  const endLine = startLine + Math.max(1, replacement.split(/\r?\n/).length) - 1;
  return { updated: cur.slice(0, span.start) + replacement + cur.slice(span.end), startLine, endLine };
}

/** read_file's numbered-lines view of a text the agent is shown instead of the file on disk. */
function formatFileForAgent(raw: string, args: Record<string, unknown>, rel: string, pending: boolean): string {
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
const COLLAB_LOCAL_SAFE_TOOLS = new Set([
  'web_search',
  'web_fetch',
  'calculate',
  'tool_search',
  'memory_recall',
  'note_search',
  'note_save',
]);

export class ToolEngine {
  private pendingApprovals = new Map<string, (decision: ApprovalDecision) => void>();
  private pendingQuestions = new Map<string, (resp: UserQuestionResponse) => void>();
  private timers = new Map<string, { record: AgentTimerRecord; handle: ReturnType<typeof setTimeout> }>();
  private sessionAllowedTools = new Set<string>();
  private rabbitManager?: RabbitManager;
  private agentComms?: AgentComms;
  /** Programs started with start_process. */
  readonly processes = new ProcessManager();
  /** The last write_file refused for shrinking a file to a sliver (repeating it goes through). */
  private refusedShrink = '';
  /** Images a tool produced (screenshots) for the model's next step; taken by the agent runner. */
  private toolImages: ChatImageAttachment[] = [];
  private diagnosticsEngine?: DiagnosticsEngine;
  private rsiJournal?: RsiJournal;
  private harnessRsi?: HarnessRsiEngine;
  private reflexion?: ReflexionEngine;
  private activeTurnId?: string;
  private activeHorizonLedger?: HorizonLedger;
  private onQuestionRequest?: (q: PendingUserQuestion) => void;
  private onUiAction?: (ev: AgentUiActionEvent) => void;
  private onTimersChanged?: (timers: AgentTimerRecord[]) => void;

  setRabbitManager(rm: RabbitManager): void {
    this.rabbitManager = rm;
  }

  setAgentComms(comms: AgentComms): void {
    this.agentComms = comms;
  }

  /** Images produced by the last tool calls (screenshots), for the agent runner to show the model. */
  takeToolImages(): ChatImageAttachment[] {
    const out = this.toolImages;
    this.toolImages = [];
    return out;
  }

  /** Captures a top-level window whose title contains `title` (app only; the CLI has no capturer). */
  /** Screenshot of a started program's window, queued for the model; returns a note for the tool result. */
  /** start_process: launch a program that keeps running, wait a little, report its state and windows. */
  /**
   * After a write inside a running program's folder: that program still runs the old code. One run
   * rewrote its app five times, each time saying the window was "still blank", without relaunching.
   */
  private staleProcessNote(file: string): string {
    const dir = path.resolve(file).toLowerCase();
    const running = this.processes
      .list()
      .filter((r) => r.exitCode === null && dir.startsWith(path.resolve(r.cwd).toLowerCase() + path.sep));
    if (running.length === 0) return '';
    const r0 = running[0];
    const ids = running.map((r) => r.id).join(', ');
    return `\n[${ids} is still running the code from before this change, so its window does not show it yet. To see the change: stop_process(id="${r0.id}"), then start_process(command=${JSON.stringify(r0.command)}) and look. Until then, do not describe how the window looks now.]`;
  }

  private async startManagedProcess(asked: string, cwd: string, waitSec: number): Promise<string> {
    const command = os.platform() === 'win32' ? withScriptInterpreter(asked, cwd, (p) => fs.existsSync(p)) : asked;
    this.onShellMirror(`\n[Agent -> start_process] $ ${command}\n`);
    const rec = this.processes.start(command, cwd);
    // While the program starts, get the window tools ready (their first use costs seconds).
    warmWindowTools([ProcessManager.captureTypes]);
    await this.processes.settle(rec.id, waitSec * 1000);
    let windows = await this.processes.windowsOf(rec.id);
    // GUIs often need a moment longer to show their window.
    if (rec.exitCode === null && windows.length === 0) {
      await this.processes.settle(rec.id, 3000);
      windows = await this.processes.windowsOf(rec.id);
    }
    const text = describeProcess(rec, windows);
    this.onShellMirror(`${text}\n`);
    return `${text}${rec.exitCode === null ? `\nNext: check_process(id="${rec.id}") to look again (screenshot=true to see the window), stop_process(id="${rec.id}") to close it.` : ''}`;
  }

  private async shootProcessWindow(
    procId: string,
    windows: { pid: number; title: string }[],
    /** Capture signature from before an input: say so when the input changed nothing on screen. */
    before = ''
  ): Promise<string> {
    const win = windows[0];
    if (!win) return '\n(No window screenshot available: the program has no open window.)';
    // The window's own pixels first: works when it is covered, and its scale matches interact_process coordinates.
    let { b64, uniform, sig } = await this.processes.captureWindowPng(win.pid);
    // A window that is still loading looks blank: give it up to ~6 more seconds before showing that.
    for (let i = 0; i < 3 && b64 && uniform >= 0.99 && signatureDetailCells(sig) <= 2; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const again = await this.processes.captureWindowPng(win.pid);
      if (!again.b64) break;
      ({ b64, uniform, sig } = again);
    }
    let shot: ChatImageAttachment | null = b64
      ? { id: `win-shot-${Date.now()}`, name: `${win.title.slice(0, 40)}.png`, base64: b64, mimeType: 'image/png' }
      : null;
    if (!shot) shot = await this.captureWindow(win.title);
    if (!shot) return '\n(No window screenshot available.)';
    this.toolImages.push(shot);
    // Debug/eval aid: keep a copy of what the model was shown.
    if (process.env.OTTO_TOOL_IMAGE_DIR) {
      try {
        fs.writeFileSync(path.join(process.env.OTTO_TOOL_IMAGE_DIR, `${procId}-${Date.now()}.png`), Buffer.from(shot.base64, 'base64'));
      } catch {
        // best effort
      }
    }
    this.onUiAction?.({ type: 'attach_media', image: shot });
    const blank =
      b64 && uniform >= 0.99 && signatureDetailCells(sig) <= 2
        ? ' NOTE: the window is almost entirely one flat colour, and stayed so for 6 more seconds. If the program should already show text, buttons or a scene, it did not render (a script error or a wrong file path): read the program output above for errors and fix the code.'
        : '';
    const unchanged =
      before && signatureChange(before, sig) === 0
        ? ' NOTE: the window looks exactly the same as before this input, so the input had no visible effect: the coordinates missed, the feature is broken, or (for typing) the text box was not focused. Do not count this feature as working.'
        : '';
    const size = pngSize(shot.base64);
    return `\nCaptured a screenshot of "${win.title}" (attached as an image${size ? `, ${size.w}x${size.h} pixels` : ''}; interact_process coordinates are pixels in it, counted from its top-left corner, title bar included).${blank}${unchanged}`;
  }

  private async captureWindow(title: string): Promise<ChatImageAttachment | null> {
    try {
      if (!desktopCapturer?.getSources) return null;
      const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1024, height: 768 } });
      const t = title.toLowerCase();
      const hit = sources.find((s) => s.name.toLowerCase() === t) || sources.find((s) => s.name.toLowerCase().includes(t));
      if (!hit || hit.thumbnail.isEmpty()) return null;
      return { id: `win-shot-${Date.now()}`, name: `${hit.name.slice(0, 40)}.png`, base64: hit.thumbnail.toPNG().toString('base64'), mimeType: 'image/png' };
    } catch {
      return null;
    }
  }

  setDiagnosticsEngine(de: DiagnosticsEngine): void {
    this.diagnosticsEngine = de;
  }

  setRsiEngines(rsiJournal: RsiJournal, harnessRsi: HarnessRsiEngine, reflexion: ReflexionEngine): void {
    this.rsiJournal = rsiJournal;
    this.harnessRsi = harnessRsi;
    this.reflexion = reflexion;
  }

  setActiveTurnContext(turnId?: string, ledger?: HorizonLedger): void {
    this.activeTurnId = turnId;
    this.activeHorizonLedger = ledger;
  }

  setQuestionHandler(cb: (q: PendingUserQuestion) => void): void {
    this.onQuestionRequest = cb;
  }

  setUiActionHandler(cb: (ev: AgentUiActionEvent) => void): void {
    this.onUiAction = cb;
  }

  setTimersChangedHandler(cb: (timers: AgentTimerRecord[]) => void): void {
    this.onTimersChanged = cb;
  }

  resolveQuestion(questionId: string, response: UserQuestionResponse): void {
    const resolver = this.pendingQuestions.get(questionId);
    if (resolver) {
      this.pendingQuestions.delete(questionId);
      resolver(response);
    }
  }

  listTimers(): AgentTimerRecord[] {
    return Array.from(this.timers.values()).map((t) => ({ ...t.record }));
  }

  clearAllTimers(): void {
    for (const t of this.timers.values()) clearTimeout(t.handle);
    this.timers.clear();
  }

  constructor(
    private store: AppStore,
    private safety: SafetyEngine,
    private graphify: GraphifyEngine,
    private shell: ShellManager,
    private ollama: OllamaClient,
    private mcp: MCPManager,
    private codeIndex: CodebaseIndexEngine,
    private memory: HierarchicalMemoryEngine,
    private projectRunner: ProjectRunner,
    private checkpoints: CheckpointEngine,
    private onApprovalRequest: (req: PendingApproval) => void,
    private onShellMirror: (text: string) => void,
    private onProposedEdit: (edit: ProposedEdit) => void,
    private onAwareness?: (ev: AgentAwarenessEvent) => void,
    private onConfigChanged?: (cfg: AgentConfig) => void,
    private onCheckpointCreated?: () => void,
    private onLiveFileEdit?: (ev: LiveFileEditEvent) => void
  ) {}

  private suggestions: SuggestionEngine | null = null;

  setSuggestionEngine(engine: SuggestionEngine | null): void {
    this.suggestions = engine;
  }

  /** read_symbol / replace_symbol: locate the definition, then reuse read/edit_file/write_file. */
  private async execSymbolTool(
    name: 'read_symbol' | 'replace_symbol',
    args: Record<string, unknown>,
    config: AgentConfig,
    signal?: AbortSignal
  ): Promise<string> {
    const relArg = String(args.path || '');
    const symbol = String(args.symbol || '').trim();
    if (!relArg || !symbol) return name === 'replace_symbol' ? 'Edit failed: path and symbol are required.' : 'path and symbol are required.';
    const fail = (msg: string) => (name === 'replace_symbol' ? `Edit failed: ${msg}` : msg);
    // Current text as Otto should see it: a pending review suggestion first, then disk (or the collab host).
    let source: string;
    if (config.collabRemote) {
      if (!this.collabRemoteRunner) return fail('not connected to the collab host.');
      const rel = relArg.replace(/\\/g, '/').replace(/^\.?\/+/, '');
      const pending = this.suggestions?.pendingTextFor(rel, true);
      if (pending !== undefined) source = pending;
      else {
        try {
          const res = JSON.parse(await this.collabRemoteRunner('__read_raw', { path: rel })) as { ok: boolean; exists?: boolean; content?: string; error?: string };
          if (!res.ok || !res.exists) return fail(`file not found: ${rel}`);
          source = res.content || '';
        } catch {
          return fail('the host could not read the file.');
        }
      }
    } else {
      const full = this.resolveSafePath(config, relArg);
      const pending = config.agentEditReview === 'manual' ? this.suggestions?.pendingTextFor(full) : undefined;
      if (pending !== undefined) source = pending;
      else {
        if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) return fail(`file not found: ${relArg}`);
        if (fs.statSync(full).size > MAX_READ_FILE_BYTES) return fail(`${relArg} is too large.`);
        source = fs.readFileSync(full, 'utf8');
      }
    }
    let ranges = findSymbolRanges(source, symbol, relArg);
    const lineHint = Number(args.line);
    if (ranges.length > 1 && Number.isFinite(lineHint)) {
      const hit = ranges.find((r) => lineHint >= r.startLine && lineHint <= r.endLine);
      if (hit) ranges = [hit];
    }
    if (ranges.length === 0) {
      return fail(`no definition named "${symbol}" found in ${relArg}. Call file_outline to see what the file defines.`);
    }
    if (ranges.length > 1) {
      return fail(`"${symbol}" is defined ${ranges.length} times in ${relArg} (lines ${ranges.map((r) => r.startLine).join(', ')}). Pass line to pick one.`);
    }
    const r = ranges[0];
    if (name === 'read_symbol') {
      const numbered = r.text
        .split('\n')
        .map((l, i) => `${String(r.startLine + i).padStart(5)}| ${l}`)
        .join('\n');
      return `${relArg} ${symbol} (lines ${r.startLine}-${r.endLine}):\n${numbered}`;
    }
    const replacement = String(args.replacement ?? '');
    if (!replacement.trim()) return fail('replacement is empty. To delete a definition use edit_file.');
    const { updated, newText } = replaceSymbol(source, r, replacement);
    const header = `Replaced ${symbol} (was lines ${r.startLine}-${r.endLine}).`;
    // Unique old text: an exact edit_file (precise live edit + diff). Otherwise rewrite the file.
    const unique = source.indexOf(r.text) === r.start && source.indexOf(r.text, r.start + 1) === -1;
    const res = unique
      ? await this.execBuiltin('edit_file', { path: relArg, target: r.text, replacement: newText, explanation: args.explanation }, config, signal)
      : await this.execBuiltin('write_file', { path: relArg, content: updated, explanation: args.explanation }, config, signal);
    return res.startsWith('Edit failed') ? res : `${header} ${res}`;
  }

  /** Agent definition files for this workspace (.otto/agents) and the user (~/.simpleagent/agents). */
  listAgentDefs(config: AgentConfig): AgentDef[] {
    return loadAgentDefs(config.workspacePath, this.store.dataDir);
  }

  /**
   * Review mode: turn a write_file / edit_file into a suggestion instead of touching the file.
   * `readCurrent` gives the file's text as Otto should see it (pending suggestion first).
   */
  private async suggestEdit(
    name: 'write_file' | 'edit_file',
    args: Record<string, unknown>,
    config: AgentConfig,
    target: { filePath: string; relativePath: string; remote: boolean },
    readCurrent: () => Promise<{ exists: boolean; text: string; error?: string }>
  ): Promise<string> {
    const engine = this.suggestions!;
    const disk = await readCurrent();
    if (disk.error) return `Edit failed: ${disk.error}`;
    const pending = engine.pendingTextFor(target.filePath, target.remote);
    const cur = pending ?? disk.text;
    let next: string;
    if (name === 'write_file') {
      next = String(args.content ?? '');
    } else {
      if (!disk.exists && pending === undefined) {
        return `Edit failed: file not found: ${target.relativePath}. Use write_file to create a new file.`;
      }
      const edit = computeSnippetEdit(cur, args);
      if ('error' in edit) return `Edit failed: ${edit.error.replace('{file}', target.relativePath)}`;
      next = edit.updated;
    }
    const sug = engine.suggest({
      filePath: target.filePath,
      relativePath: target.relativePath,
      base: disk.text,
      proposed: next,
      author: config.assistantNickname || 'Otto',
      explanation: typeof args.explanation === 'string' ? args.explanation : '',
      remote: target.remote,
      turnId: this.activeTurnId,
    });
    if (!sug) return `No change: ${target.relativePath} already has this content.`;
    return `Suggested edit to ${target.relativePath} (+${sug.added} -${sug.removed} lines, ${sug.hunks.length} change(s)) is waiting for review; the file is not changed until it is accepted. Later reads of this file show your suggested version.`;
  }

  /** Guest side of collab: runs a file tool on the host's workspace (set while joined). */
  private collabRemoteRunner: ((tool: string, args: Record<string, unknown>) => Promise<string>) | null = null;

  setCollabRemoteRunner(fn: ((tool: string, args: Record<string, unknown>) => Promise<string>) | null): void {
    this.collabRemoteRunner = fn;
  }

  resolveApproval(approvalId: string, decision: ApprovalDecision): void {
    const resolver = this.pendingApprovals.get(approvalId);
    if (resolver) {
      this.pendingApprovals.delete(approvalId);
      resolver(decision);
    }
  }

  getActiveTools(config: AgentConfig): AgentToolDef[] {
    const base = this.store.getAllTools().filter((t) => t.enabled);

    // Append discovered MCP tools from enabled connected servers
    const mcpTools: AgentToolDef[] = [];
    for (const srv of config.mcpServers) {
      if (!srv.enabled || srv.status !== 'connected' || !srv.discoveredTools) continue;
      for (const dt of srv.discoveredTools) {
        mcpTools.push({
          id: `mcp:${srv.id}:${dt.name}`,
          name: `mcp_${srv.id.replace(/[^a-zA-Z0-9]/g, '_')}_${dt.name}`,
          description: `[MCP: ${srv.name}] ${dt.description}`,
          category: 'mcp',
          builtin: false,
          enabled: true,
          defaultPolicy: 'ask',
          mcpServerId: srv.id,
          parameters: dt.inputSchema || { type: 'object', properties: {}, required: [] },
        });
      }
    }

    // Optional LangChain LangServe remote tool
    if (config.langchain.enabled && config.langchain.langServeUrl) {
      mcpTools.push({
        id: 'langchain_invoke',
        name: 'langchain_invoke',
        description: `Invoke the configured LangChain / LangServe runnable at ${config.langchain.langServeUrl}`,
        category: 'langchain',
        builtin: false,
        enabled: true,
        defaultPolicy: 'allow',
        parameters: {
          type: 'object',
          properties: {
            input: { type: 'string', description: 'Input prompt or payload for the LangChain chain' },
          },
          required: ['input'],
        },
      });
    }

    const all = [...base, ...mcpTools];
    return config.surface === 'cli' ? all.filter((t) => !APP_WINDOW_TOOLS.has(t.name)) : all;
  }

  async executeTool(
    config: AgentConfig,
    toolDef: AgentToolDef,
    args: Record<string, unknown>,
    skipSafety = false,
    signal?: AbortSignal
  ): Promise<{ status: ToolCallRecord['status']; result: string; durationMs: number }> {
    const start = Date.now();

    if (signal?.aborted) {
      return { status: 'denied', result: 'Turn was cancelled before this tool ran.', durationMs: 0 };
    }

    if (!skipSafety) {
      const evaluation = applyExtendedSandboxPolicy(
        config,
        toolDef.name,
        args,
        this.safety.evaluateTool(config, toolDef.name, args)
      );
      if (evaluation.decision === 'deny') {
        this.safety.recordAudit(toolDef.name, JSON.stringify(args).slice(0, 140), 'blocked', evaluation.reason);
        return {
          status: 'denied',
          result: `Blocked by Safety Policy: ${evaluation.reason}`,
          durationMs: Date.now() - start,
        };
      }

      if (
        evaluation.decision === 'ask' &&
        (evaluation.forceAsk || !this.sessionAllowedTools.has(toolDef.name))
      ) {
        const approvalId = `appr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const req: PendingApproval = {
          id: approvalId,
          toolName: toolDef.name,
          args,
          riskLevel: evaluation.riskLevel,
          reason: evaluation.reason,
          createdAt: Date.now(),
        };

        // Resolve as "denied" if the turn is cancelled while waiting, otherwise the agent loop
        // (and the IPC call behind it) would hang forever on an approval nobody will answer.
        const decision = await this.waitForResolution<ApprovalDecision>(
          this.pendingApprovals,
          approvalId,
          () => this.onApprovalRequest(req),
          { approved: false },
          signal
        );

        if (signal?.aborted) {
          return {
            status: 'denied',
            result: 'Turn was cancelled while waiting for approval.',
            durationMs: Date.now() - start,
          };
        }

        if (!decision.approved) {
          this.safety.recordAudit(
            toolDef.name,
            JSON.stringify(args).slice(0, 140),
            'asked_denied',
            'User denied execution'
          );
          return {
            status: 'denied',
            result: 'User denied permission for this tool call.',
            durationMs: Date.now() - start,
          };
        }

        // Out-of-sandbox approvals are always one-off: never upgrade them to a session-wide allow
        if (decision.allowForSession && !evaluation.forceAsk) {
          this.sessionAllowedTools.add(toolDef.name);
        }
        this.safety.recordAudit(
          toolDef.name,
          JSON.stringify(args).slice(0, 140),
          'asked_allowed',
          decision.allowForSession ? 'User approved for session' : 'User approved once'
        );
      } else {
        this.safety.recordAudit(
          toolDef.name,
          JSON.stringify(args).slice(0, 140),
          'allowed',
          evaluation.reason
        );
      }
    }

    try {
      let output: string;
      if (toolDef.category === 'mcp' && toolDef.mcpServerId) {
        const prefix = `mcp_${toolDef.mcpServerId.replace(/[^a-zA-Z0-9]/g, '_')}_`;
        const remoteName = toolDef.name.startsWith(prefix)
          ? toolDef.name.slice(prefix.length)
          : toolDef.name;
        output = await this.mcp.callTool(toolDef.mcpServerId, remoteName, args);
      } else if (toolDef.category === 'langchain') {
        output = await this.execLangServe(config, args, signal);
      } else if (!toolDef.builtin && toolDef.code) {
        output = await this.execCustomTool(toolDef, args, config);
      } else {
        output = await this.execBuiltin(toolDef.name, args, config, signal);
      }

      return {
        status: 'completed',
        result: String(output ?? '').slice(0, 18000),
        durationMs: Date.now() - start,
      };
    } catch (err) {
      return {
        status: 'error',
        result: `Tool error: ${err instanceof Error ? err.message : String(err)}`,
        durationMs: Date.now() - start,
      };
    }
  }

  async testCustomTool(
    toolDef: AgentToolDef,
    args: Record<string, unknown>,
    config: AgentConfig
  ): Promise<{ ok: boolean; output: string; durationMs: number }> {
    const start = Date.now();
    try {
      const output = await this.execCustomTool(toolDef, args, config);
      return { ok: true, output, durationMs: Date.now() - start };
    } catch (err) {
      return {
        ok: false,
        output: err instanceof Error ? err.stack || err.message : String(err),
        durationMs: Date.now() - start,
      };
    }
  }

  private resolveSafePath(config: AgentConfig, inputPath?: string): string {
    const p = inputPath && inputPath.trim() ? inputPath.trim() : config.workspacePath;
    if (os.platform() === 'win32') {
      const mapped = mapForeignRootedPath(p, config.workspacePath);
      if (mapped) return mapped;
    }
    if (path.isAbsolute(p)) return path.normalize(p);
    return path.resolve(config.workspacePath, stripRepeatedWorkspacePrefix(p, config.workspacePath, (x) => fs.existsSync(x)));
  }

  /**
   * Registers a resolver in `registry`, fires `announce`, and resolves with the user's answer —
   * or with `fallback` as soon as `signal` aborts (removing the stale resolver).
   */
  private waitForResolution<T>(
    registry: Map<string, (value: T) => void>,
    id: string,
    announce: () => void,
    fallback: T,
    signal?: AbortSignal
  ): Promise<T> {
    return new Promise<T>((resolve) => {
      let onAbort: (() => void) | undefined;
      const finish = (value: T) => {
        registry.delete(id);
        if (onAbort) signal?.removeEventListener('abort', onAbort);
        resolve(value);
      };
      registry.set(id, finish);
      if (signal) {
        if (signal.aborted) {
          finish(fallback);
          return;
        }
        onAbort = () => finish(fallback);
        signal.addEventListener('abort', onAbort, { once: true });
      }
      announce();
    });
  }

  private async execBuiltin(
    name: string,
    args: Record<string, unknown>,
    config: AgentConfig,
    signal?: AbortSignal
  ): Promise<string> {
    if (name === 'read_symbol' || name === 'replace_symbol') {
      return this.execSymbolTool(name, args, config, signal);
    }
    const review = config.agentEditReview === 'manual' && this.suggestions !== null;
    if (config.collabRemote) {
      const runner = this.collabRemoteRunner;
      if (review && runner && (name === 'write_file' || name === 'edit_file' || name === 'read_file')) {
        const rel = String(args.path || '').replace(/\\/g, '/').replace(/^\.?\/+/, '');
        if (name === 'read_file') {
          const pending = this.suggestions!.pendingTextFor(rel, true);
          if (pending !== undefined) return formatFileForAgent(pending, args, rel, true);
          return runner(name, args);
        }
        return this.suggestEdit(name, args, config, { filePath: rel, relativePath: rel, remote: true }, async () => {
          try {
            const res = JSON.parse(await runner('__read_raw', { path: rel })) as {
              ok: boolean;
              exists?: boolean;
              content?: string;
              error?: string;
            };
            return res.ok
              ? { exists: Boolean(res.exists), text: res.content || '' }
              : { exists: false, text: '', error: res.error || 'could not read the file on the host' };
          } catch {
            return { exists: false, text: '', error: 'the host could not read the file' };
          }
        });
      }
      if (COLLAB_REMOTE_TOOLS.has(name)) {
        if (!runner) return 'Not connected to the collab host any more.';
        return runner(name, args);
      }
      if (!COLLAB_LOCAL_SAFE_TOOLS.has(name)) {
        return `${name} is not available while working on ${config.collabRemote.workspaceName} over collab: only file tools (read, list, search, edit) reach the host. Ask the host to run commands or tests.`;
      }
    }
    if (review && (name === 'write_file' || name === 'edit_file')) {
      const full = this.resolveSafePath(config, String(args.path || ''));
      const rel = path.relative(config.workspacePath, full).replace(/\\/g, '/');
      return this.suggestEdit(name, args, config, { filePath: full, relativePath: rel, remote: false }, async () => {
        if (!fs.existsSync(full)) return { exists: false, text: '' };
        const st = fs.statSync(full);
        if (st.isDirectory()) return { exists: false, text: '', error: `${rel} is a directory.` };
        if (st.size > MAX_READ_FILE_BYTES) return { exists: false, text: '', error: `${rel} is too large to edit.` };
        return { exists: true, text: fs.readFileSync(full, 'utf8') };
      });
    }
    switch (name) {
      case 'read_file': {
        const full = this.resolveSafePath(config, String(args.path || ''));
        const pendingText = review ? this.suggestions!.pendingTextFor(full) : undefined;
        if (pendingText !== undefined) {
          return formatFileForAgent(pendingText, args, path.relative(config.workspacePath, full).replace(/\\/g, '/'), true);
        }
        if (!fs.existsSync(full)) return `File not found: ${full}`;
        const st = fs.statSync(full);
        if (st.isDirectory()) return `${full} is a directory — use list_directory instead.`;
        if (st.size > MAX_READ_FILE_BYTES) {
          return `File too large to read (${(st.size / 1024 / 1024).toFixed(1)} MB > ${MAX_READ_FILE_BYTES / 1024 / 1024} MB): ${full}. Use search_files or run_shell to inspect parts of it.`;
        }
        const raw = fs.readFileSync(full, 'utf8');
        const lines = raw.split(/\r?\n/);
        const { start, end } = clampLineRange(args.startLine, args.endLine, lines.length, 250);
        if (start > lines.length) {
          return `${full} has only ${lines.length} line(s); requested startLine ${start} is past the end of the file.`;
        }
        const rel = path.relative(config.workspacePath, full).replace(/\\/g, '/');
        this.onAwareness?.({
          active: true,
          action: 'reading',
          filePath: full,
          relativePath: rel,
          startLine: start,
          endLine: end,
          label: `Reading ${rel} (L${start}–L${end})`,
          timestamp: Date.now(),
        });
        const body = lines
          .slice(start - 1, end)
          .map((l, idx) => `${start + idx}: ${l}`)
          .join('\n');
        // Tell the model the file continues, otherwise small models assume they saw all of it
        return end < lines.length
          ? `${body}\n...(showing L${start}-L${end} of ${lines.length}; call read_file with startLine=${end + 1} to continue)`
          : body;
      }

      case 'write_file': {
        const full = this.resolveSafePath(config, String(args.path || ''));
        const rel = path.relative(config.workspacePath, full).replace(/\\/g, '/');
        const oldContent = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
        const newContent = String(args.content ?? '');
        // Replacing a real program with a few bytes is almost always a mistake (one run wrote its
        // "how to run" line into its own source file). Refuse once; the identical write again goes through.
        if (oldContent.length > 800 && newContent.length < oldContent.length * 0.25) {
          const key = `${full}\n${newContent}`;
          if (this.refusedShrink !== key) {
            this.refusedShrink = key;
            return `Edit failed: this would replace ${rel} (${oldContent.length} bytes, ${oldContent.split(/\r?\n/).length} lines) with only ${newContent.length} bytes, deleting almost all of it. Use edit_file to change part of it. If you really mean to replace the whole file with this, send the same write_file again.`;
          }
        }
        this.refusedShrink = '';
        const loop = findGenerationLoop(newContent);
        if (loop) {
          // "Edit failed:" so the agent loop does not count it as a change.
          return `Edit failed: ${rel} was NOT written. The content repeats the line ${JSON.stringify(loop.line.slice(0, 80))} ${loop.count} times (${loop.share}% of the file): the generation got stuck in a loop. Write the file again from scratch, short and without the repeated block (a list of 10-20 entries is plenty).`;
        }
        this.checkpoints.captureBeforeEdit(
          config.workspacePath,
          [full],
          `write_file ${rel}`,
          'write_file',
          this.activeTurnId
        );
        this.onCheckpointCreated?.();
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, newContent, 'utf8');
        const lineCount = newContent.split(/\r?\n/).length;
        this.onAwareness?.({
          active: true,
          action: 'editing',
          filePath: full,
          relativePath: rel,
          startLine: 1,
          endLine: Math.min(80, lineCount),
          label: `Writing ${rel} (${lineCount} lines)`,
          timestamp: Date.now(),
        });
        this.onLiveFileEdit?.({
          filePath: full,
          relativePath: rel,
          action: 'write_file',
          startLine: 1,
          endLine: lineCount,
          oldSnippet: oldContent,
          newSnippet: newContent,
          fullContent: newContent,
          timestamp: Date.now(),
        });
        return `Wrote ${newContent.length} bytes to ${full}${packageScriptWarning(rel, newContent)}${fullscreenWarning(newContent)}${this.staleProcessNote(full)}`;
      }

      case 'edit_file': {
        const full = this.resolveSafePath(config, String(args.path || ''));
        const rel = path.relative(config.workspacePath, full).replace(/\\/g, '/');
        // Must start with "Edit failed:" — the agent loop treats any other completed result as a
        // successful edit (marks the turn as edited, runs diagnostics, records RSI recoveries).
        if (!fs.existsSync(full)) {
          return `Edit failed: file not found: ${full}. Use write_file to create a new file.`;
        }
        if (fs.statSync(full).isDirectory()) return `Edit failed: ${full} is a directory.`;
        const cur = fs.readFileSync(full, 'utf8');
        const target = String(args.target ?? '');
        if (!target) {
          return `Edit failed: empty \`target\`. Provide the exact existing lines to replace (or use write_file to rewrite the file).`;
        }
        let replacement = String(args.replacement ?? '');
        // Keep the file's line-ending style: models always emit "\n", which would leave CRLF
        // files with mixed endings after every edit.
        if (cur.includes('\r\n')) {
          replacement = replacement.replace(/\r?\n/g, '\r\n');
        }
        const hintLine = args.startLine !== undefined ? Number(args.startLine) : undefined;
        const match = findFuzzySnippetMatch(cur, target, hintLine);
        if (!match) {
          const hint = buildEditMissRecoveryHint(cur, target);
          const lineCount = cur.split(/\r?\n/).length;
          // Small files: a full rewrite is more reliable for small models than another snippet guess.
          const small = lineCount <= 150 ? `\n\nThe file is small (${lineCount} lines): read_file it, then rewrite it in full with write_file if the snippet keeps missing.` : '';
          return `Edit failed: target snippet not found in ${full}. The file may have changed since you last read it.${hint ? `\n\n${hint}` : ' Call read_file around the lines you want to edit first.'}${small}`;
        }
        if (match.mode === 'line-trimmed') {
          replacement = reindentReplacementForFuzzyMatch(match.matched, target, replacement);
        }
        const otherOccurrences =
          match.mode === 'exact' ? countOccurrences(cur, target, match.end) : 0;
        this.checkpoints.captureBeforeEdit(
          config.workspacePath,
          [full],
          `edit_file ${rel}`,
          'edit_file',
          this.activeTurnId
        );
        this.onCheckpointCreated?.();
        const span = widenPartialLineMatch(cur, match.start, match.end, replacement);
        const startIdx = span.start;
        const startLine = cur.slice(0, startIdx).split(/\r?\n/).length;
        const endLine = startLine + Math.max(1, replacement.split(/\r?\n/).length) - 1;
        const updated = cur.slice(0, span.start) + replacement + cur.slice(span.end);
        fs.writeFileSync(full, updated, 'utf8');
        this.onAwareness?.({
          active: true,
          action: 'editing',
          filePath: full,
          relativePath: rel,
          startLine,
          endLine,
          label: `Editing ${rel} (L${startLine}–L${endLine})`,
          timestamp: Date.now(),
        });
        this.onLiveFileEdit?.({
          filePath: full,
          relativePath: rel,
          action: 'edit_file',
          startLine,
          endLine,
          oldSnippet: cur.slice(span.start, span.end),
          newSnippet: replacement,
          fullContent: updated,
          timestamp: Date.now(),
        });
        const dupes = newlyDuplicatedDefinitions(cur, updated);
        return `Successfully edited ${full} (${match.mode} match, lines ${startLine}-${endLine})${
          otherOccurrences > 0
            ? `. Note: the target also appears ${otherOccurrences} more time(s) later in the file; only the first occurrence was changed — include more surrounding lines if you meant another one.`
            : ''
        }${
          dupes.length
            ? `\nWARNING: after this edit ${dupes.map((d) => `\`${d}\``).join(', ')} is defined twice at the top level of ${rel}: the replacement probably repeated code around the target instead of replacing it. read_file the edited lines and remove the extra copy.`
            : ''
        }${this.staleProcessNote(full)}`;
      }

      case 'list_directory': {
        const root = this.resolveSafePath(config, String(args.path || ''));
        const maxDepth = Math.min(4, Math.max(1, Number(args.depth || 2)));
        const lines: string[] = [];
        const walk = (dir: string, depth: number, prefix: string) => {
          if (depth > maxDepth || lines.length > 200) return;
          let items: fs.Dirent[] = [];
          try {
            items = fs.readdirSync(dir, { withFileTypes: true });
          } catch {
            return;
          }
          items.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
          for (const it of items) {
            if (it.name === 'node_modules' || it.name === '.git' || it.name === 'dist') continue;
            lines.push(`${prefix}${it.isDirectory() ? '📁 ' : '📄 '}${it.name}`);
            if (it.isDirectory()) walk(path.join(dir, it.name), depth + 1, `${prefix}  `);
          }
        };
        walk(root, 1, '');
        return lines.length > 0 ? lines.join('\n') : '(empty directory)';
      }

      case 'search_files': {
        const query = String(args.query || '').trim();
        const glob = String(args.glob || '').trim();
        if (!query) return 'Missing search query.';
        const globOk = makeGlobMatcher(glob);
        const hits: string[] = [];
        const regex = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

        const scan = (dir: string, depth: number) => {
          if (depth > 5 || hits.length >= 60) return;
          let entries: fs.Dirent[] = [];
          try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
          } catch {
            return;
          }
          for (const e of entries) {
            if (SEARCH_SKIP_DIRS.has(e.name)) continue;
            const full = path.join(dir, e.name);
            if (e.isDirectory()) {
              scan(full, depth + 1);
            } else if (e.isFile()) {
              if (glob && !globOk(path.relative(config.workspacePath, full))) continue;
              try {
                const st = fs.statSync(full);
                if (st.size > 200_000) continue;
                const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
                for (let i = 0; i < lines.length; i++) {
                  if (regex.test(lines[i])) {
                    const rel = path.relative(config.workspacePath, full).replace(/\\/g, '/');
                    hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 140)}`);
                    if (hits.length >= 60) break;
                  }
                }
              } catch {
                // ignore unreadable
              }
            }
          }
        };
        scan(config.workspacePath, 0);
        return hits.length > 0 ? hits.join('\n') : `No matches found for "${query}".`;
      }

      case 'run_shell': {
        const cwd = args.cwd ? this.resolveSafePath(config, String(args.cwd)) : config.workspacePath;
        if (!fs.existsSync(cwd)) return `Exit code: 1\n[Otto did not run this] ${missingCwd(String(args.cwd), config.workspacePath)}`;
        const cdCheck = checkLeadingCd(String(args.command || '').trim(), cwd, config.workspacePath, (p) => fs.existsSync(p));
        if (cdCheck.error) return `Exit code: 1\n[Otto did not run this] ${cdCheck.error}`;
        const command = cdCheck.command;
        if (looksLikeGuiLaunch(command, cwd, (p) => fs.existsSync(p), (p) => fs.readFileSync(p, 'utf8'))) {
          // run_shell would block until its timeout and then kill the app: start it as a managed process.
          const started = await this.startManagedProcess(command, cwd, 8);
          return `[Otto ran this with start_process instead: it opens a program window and stays open, which run_shell cannot wait for.]\n${started}`;
        }
        this.onShellMirror(`\n[Agent -> run_shell] $ ${command}\n`);
        // Installs (pip, npm) routinely take minutes; the old fixed 30s killed them half way.
        const timeoutSec = Math.min(900, Math.max(5, Number(args.timeoutSec) || 120));
        const res = await this.shell.runOneShot(command, cwd, timeoutSec * 1000, signal);
        const combined = [
          res.stdout ? res.stdout.trim() : '',
          res.stderr ? `[stderr]\n${cleanPowerShellErrors(res.stderr.trim())}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        this.onShellMirror(`${combined || '(no output)'}\n[exit ${res.exitCode}]\n`);
        const hint = shellFailureHint(command, res.exitCode, combined, timeoutSec);
        return `Exit code: ${res.exitCode}\n${combined || '(no output)'}${hint ? `\n\n[HINT] ${hint}` : ''}`;
      }

      case 'start_process': {
        const cwd = args.cwd ? this.resolveSafePath(config, String(args.cwd)) : config.workspacePath;
        if (!fs.existsSync(cwd)) return `[Otto did not start this] ${missingCwd(String(args.cwd), config.workspacePath)}`;
        const cdCheck = checkLeadingCd(String(args.command || '').trim(), cwd, config.workspacePath, (p) => fs.existsSync(p));
        if (cdCheck.error) return `[Otto did not start this] ${cdCheck.error}`;
        const asked = cdCheck.command;
        if (!asked) return 'start_process needs `command`.';
        return this.startManagedProcess(asked, cwd, Math.min(30, Math.max(1, Number(args.waitSeconds) || 6)));
      }

      case 'check_process': {
        const id = String(args.id || '').trim();
        if (!id) {
          const all = this.processes.list();
          if (all.length === 0) return 'No programs were started with start_process in this session.';
          return all.map((p) => `${p.id}: ${p.exitCode === null ? 'running' : `exited (${p.exitCode})`} — ${p.command}`).join('\n');
        }
        const rec = this.processes.get(id);
        if (!rec) return `No process "${id}". Started: ${this.processes.list().map((p) => p.id).join(', ') || 'none'}.`;
        const windows = await this.processes.windowsOf(id);
        const shotNote = args.screenshot === true ? await this.shootProcessWindow(rec.id, windows) : '';
        return describeProcess(rec, windows) + shotNote;
      }

      case 'interact_process': {
        const id = String(args.id || '').trim();
        const rec = this.processes.get(id);
        if (!rec) return `No process "${id}". Started: ${this.processes.list().map((p) => p.id).join(', ') || 'none'}.`;
        if (rec.exitCode !== null) return describeProcess(rec, []);
        const { actions, problems } = parseInputActions(args.actions);
        if (actions.length === 0) {
          return `No usable actions.${problems.length ? ` ${problems.join('; ')}.` : ''} Send e.g. ["click 400 300", "drag 100 200 300 200", "rightclick 50 60", "key 2", "type hello", "wait 500"]. Coordinates are pixels in the check_process screenshot.`;
        }
        const windows = await this.processes.windowsOf(id);
        if (!windows[0]) {
          return `${describeProcess(rec, windows)}\nNo window was found to send input to${rec.exitCode === null ? ' (the program is still running: its window may still be opening, or the lookup was slow). Wait a moment and call interact_process again; the features are NOT tested yet' : ''}.`;
        }
        const before = (await this.processes.captureWindowPng(windows[0].pid)).sig;
        const sent = await sendWindowInput(windows[0].pid, actions);
        await this.processes.settle(id, 700);
        const after = await this.processes.windowsOf(id);
        const shotNote = await this.shootProcessWindow(rec.id, after, before);
        const head = sent.ok
          ? `Sent ${actions.length} action(s) to "${windows[0].title}".`
          : `Input failed: ${sent.detail}`;
        const warn = problems.length ? `\nSkipped: ${problems.join('; ')}` : '';
        return `${head}${warn}\n${describeProcess(this.processes.get(id) || rec, after)}${shotNote}\nCompare the screenshot with what the input should have done. If nothing changed, the feature is broken (or the coordinates missed): fix the code, restart the program and try again.`;
      }

      case 'stop_process': {
        const id = String(args.id || '').trim();
        if (id === 'all') {
          const n = this.processes.list().filter((p) => p.exitCode === null).length;
          this.processes.stopAll();
          return `Stopped ${n} running program(s).`;
        }
        const rec = this.processes.get(id);
        if (!rec) return `No process "${id}".`;
        if (rec.exitCode !== null)
          return `${id} had already exited (code ${rec.exitCode}); it is not running, so there is nothing to stop. To run the current code: start_process(command=${JSON.stringify(rec.command)}).`;
        this.processes.stop(id);
        await this.processes.settle(id, 3000);
        return `Stopped ${id} (${rec.command}). To run the current code: start_process(command=${JSON.stringify(rec.command)}).`;
      }

      case 'web_search': {
        const query = String(args.query || '').trim();
        const max = Math.min(8, Number(args.maxResults || 5));
        if (!query) return 'Missing search query.';
        return webSearch(query, max, (url, init) => fetchWithTimeout(url, init, 20_000, signal));
      }

      case 'web_fetch': {
        const url = String(args.url || '').trim();
        const maxChars = Math.min(12000, Math.max(200, Number(args.maxChars) || 4000));
        if (!/^https?:\/\//i.test(url)) return `web_fetch only supports http(s) URLs (got "${url.slice(0, 80)}").`;
        const res = await fetchWithTimeout(url, { headers: { 'User-Agent': 'SimpleAgent/1.0' } }, 25_000, signal);
        const raw = await readBodyCapped(res, 3_000_000);
        const cleaned = raw
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        return cleaned.slice(0, maxChars);
      }

      case 'graph_query': {
        const query = String(args.query || '');
        const topK = Number(args.topK || 6);
        const ctx = this.graphify.retrieveContext(query, topK, config.workspacePath);
        return ctx.contextBlock || 'No matching nodes in Graphify yet. Try indexing the workspace.';
      }

      case 'graph_add_memory': {
        const label = String(args.label || 'Untitled Memory');
        const summary = String(args.summary || '');
        const tags = Array.isArray(args.tags) ? args.tags.map(String) : [];
        const relatedTo = args.relatedTo ? String(args.relatedTo) : undefined;
        const { node } = this.graphify.addMemoryNode({ label, summary, tags, relatedTo, workspace: config.workspacePath });
        return `Stored Graphify memory node "${node.label}" (id: ${node.id}).`;
      }

      case 'clipboard_read':
        return clipboard.readText() || '(clipboard is empty)';

      case 'clipboard_write':
        clipboard.writeText(String(args.text || ''));
        return 'Copied text to system clipboard.';

      case 'system_info': {
        const [metrics, ollamaStatus] = await Promise.all([
          this.ollama.getSystemMetrics(),
          this.ollama.getStatus(config.ollamaBaseUrl),
        ]);
        return JSON.stringify(
          {
            gpu: metrics.gpuName,
            vram: `${metrics.vramUsedMB} / ${metrics.vramTotalMB} MB (${metrics.gpuUtilPercent}% util, ${metrics.gpuTempC}C)`,
            ram: `${metrics.ramUsedGB} / ${metrics.ramTotalGB} GB`,
            cpu: `${metrics.cpuModel} (${metrics.cpuCores} cores)`,
            ollamaOnline: ollamaStatus.online,
            installedModels: ollamaStatus.installedModels.map((m) => m.name),
            runningModels: ollamaStatus.runningModels.map((m) => m.name),
          },
          null,
          2
        );
      }

      case 'note_save': {
        const rec = this.store.saveNote(String(args.title || 'Untitled'), String(args.content || ''));
        return `Saved note "${rec.title}" (${rec.content.length} chars).`;
      }

      case 'note_search': {
        const q = String(args.query || '').toLowerCase();
        const notes = this.store.getNotes().filter(
          (n) => !q || n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q)
        );
        if (notes.length === 0) return 'No matching notes found.';
        return notes.map((n) => `## ${n.title}\n${n.content}`).join('\n\n---\n\n');
      }

      case 'calculate': {
        const expr = String(args.expression || '').trim();
        const compiled = compileMathExpression(expr);
        if (!compiled.ok) return compiled.error;
        // Fresh null-prototype context: `Math` here is the context's OWN intrinsic, so nothing
        // reachable from the expression leads back to the main-process realm.
        const result = vm.runInNewContext(compiled.code, Object.create(null), { timeout: 1000 });
        return `${expr} = ${String(result)}`;
      }

      case 'http_request': {
        const url = String(args.url || '');
        const method = String(args.method || 'GET').toUpperCase();
        const headers = (args.headers as Record<string, string>) || {};
        const body = args.body !== undefined ? String(args.body) : undefined;
        if (!/^https?:\/\//i.test(url)) return `http_request only supports http(s) URLs (got "${url.slice(0, 80)}").`;
        const res = await fetchWithTimeout(
          url,
          {
            method,
            headers,
            body: method === 'GET' || method === 'HEAD' ? undefined : body,
          },
          30_000,
          signal
        );
        const text = await readBodyCapped(res, 1_000_000);
        return `HTTP ${res.status} ${res.statusText}\n${text.slice(0, 6000)}`;
      }

      case 'repo_map': {
        const focus = String(args.focus || '');
        const tokenBudget = Math.min(2000, Math.max(300, Number(args.tokenBudget || 950)));
        this.onAwareness?.({
          active: true,
          action: 'indexing',
          label: focus ? `Scanning RepoMap for "${focus}"` : 'Scanning compressed RepoMap',
          timestamp: Date.now(),
        });
        const map = this.codeIndex.buildRepoMap({ focusQuery: focus, tokenBudget });
        return map.text || 'Codebase index is empty. Index the project first.';
      }

      case 'symbol_lookup': {
        const query = String(args.query || '').trim();
        const topK = Math.min(10, Math.max(1, Number(args.topK || 6)));
        if (!query) return 'Missing query for symbol_lookup.';
        const hits = await this.codeIndex.searchHybrid(config, this.ollama, query, topK);
        const firstChunk = hits.chunks[0];
        const firstSym = hits.symbols[0];
        if (firstChunk || firstSym) {
          const hitRel = firstChunk ? firstChunk.file : firstSym.file;
          const hitAbs = path.resolve(config.workspacePath, hitRel);
          const sLine = firstChunk ? firstChunk.startLine : firstSym.line;
          const eLine = firstChunk ? firstChunk.endLine : firstSym.line + 8;
          this.onAwareness?.({
            active: true,
            action: 'searching',
            filePath: hitAbs,
            relativePath: hitRel,
            startLine: sLine,
            endLine: eLine,
            label: `Inspecting "${query}" in ${hitRel}:L${sLine}`,
            timestamp: Date.now(),
          });
        }
        const sections: string[] = [];
        if (hits.symbols.length > 0) {
          sections.push(
            '[SYMBOL DEFINITIONS]\n' +
              hits.symbols
                .map((s) => `- ${s.file}:${s.line} (${s.kind}) ${s.signature}`)
                .join('\n')
          );
        }
        if (hits.chunks.length > 0) {
          sections.push(
            '[RANKED CODE CHUNKS]\n' +
              hits.chunks
                .map(
                  (c) =>
                    `--- ${c.file}:${c.startLine}-${c.endLine}${c.symbol ? ` (${c.symbol})` : ''} [score ${c.score}] ---\n${c.preview}`
                )
                .join('\n\n')
          );
        }
        return sections.join('\n\n') || `No symbols or code chunks matched "${query}".`;
      }

      case 'git_status': {
        const st = await this.projectRunner.getGitStatus(config.workspacePath);
        if (!st.isRepo) return 'Not a git repository.';
        const list = Object.entries(st.files)
          .map(([f, code]) => `${code.padEnd(3)} ${f}`)
          .join('\n');
        return `Branch: ${st.branch}\nChanged files (${st.changedCount}):\n${list || '(working tree clean)'}`;
      }

      case 'git_diff': {
        const rel = args.path ? String(args.path) : undefined;
        const staged = Boolean(args.staged);
        const diff = await this.projectRunner.getGitDiff(config.workspacePath, rel, staged);
        return diff.slice(0, 12000);
      }

      case 'memory_update_core': {
        const key = String(args.key || 'active_goal') as CoreMemoryBlock['key'];
        const content = String(args.content || '').trim();
        if (!content) return 'Empty content provided.';
        this.memory.updateCoreBlock(config.workspacePath, key, content);
        return `Updated Tier-1 Core Memory [${key}]: ${content}`;
      }

      case 'memory_recall': {
        const query = String(args.query || '').trim();
        const topK = Math.min(10, Number(args.topK || 5));
        const rec = await this.memory.recallEpisodes(config, query, topK, { bumpAccess: true });
        return rec.text || 'No matching episodic memories found yet.';
      }

      case 'propose_edit': {
        const full = this.resolveSafePath(config, String(args.path || ''));
        const rel = path.relative(config.workspacePath, full).replace(/\\/g, '/');
        const target = String(args.target ?? '');
        const replacement = String(args.replacement ?? '');
        const explanation = String(args.explanation || 'Proposed surgical code update');
        if (!fs.existsSync(full)) return `File not found: ${full}`;
        const cur = fs.readFileSync(full, 'utf8');
        if (!target || !cur.includes(target)) {
          return `propose_edit failed: exact target snippet not found in ${rel}. Read the file first with read_file to match exact lines.`;
        }
        const startIdx = cur.indexOf(target);
        const startLine = cur.slice(0, startIdx).split(/\r?\n/).length;
        const endLine = startLine + target.split(/\r?\n/).length - 1;
        this.onAwareness?.({
          active: true,
          action: 'proposing',
          filePath: full,
          relativePath: rel,
          startLine,
          endLine,
          label: `Proposing surgical diff in ${rel} (L${startLine}–L${endLine})`,
          timestamp: Date.now(),
        });
        const edit: ProposedEdit = {
          id: `edit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          filePath: full,
          relativePath: rel,
          target,
          replacement,
          explanation,
          status: 'pending',
          createdAt: Date.now(),
        };
        this.onProposedEdit(edit);
        return `Queued surgical diff proposal (${edit.id}) for ${rel} in Code Canvas for user review: "${explanation}".`;
      }

      case 'rename_assistant': {
        const rawName = String(args.name || '').trim();
        if (!rawName) return 'Missing new assistant name.';
        const rawNick = String(args.nickname || '').trim() || rawName.split(/\s+/)[0];
        const cur = this.store.getConfig();
        const updated: AgentConfig = {
          ...cur,
          assistantName: rawName.slice(0, 40),
          assistantNickname: rawNick.slice(0, 20),
        };
        this.store.saveConfig(updated);
        this.onConfigChanged?.(updated);
        return `Renamed assistant to "${updated.assistantName}" (nickname: "${updated.assistantNickname}"). UI updated immediately.`;
      }

      // ---- Agent messaging and message boards (the lead's side; Ottobots call AgentComms directly) ----
      case 'send_agent_message':
      case 'message_board': {
        if (!this.agentComms) return 'Agent messaging is not available.';
        const out = this.agentComms.handleTool(
          config,
          {
            id: LEAD_AGENT_ID,
            name: config.assistantNickname || config.assistantName || 'Otto',
            hop: 0,
            roots: [config.workspacePath],
            recentMedia: this.rabbitManager?.getCurrentLeadMedia() || [],
            isLead: true,
          },
          name,
          args
        );
        // The lead answered an Ottobot (or woke one on a board): it should hear back, not do the work itself.
        return /\b(it is answering now|it is busy and will answer|wakes?|woken)\b/i.test(out) && !/not woken/.test(out)
          ? `${out}\nNext: call wait_for_ottobots to get its reply; let it do the task you gave it.`
          : out;
      }

      // ---- Ottobot Subagent Orchestration Tools ----
      case 'spawn_ottobot': {
        if (!this.rabbitManager) return 'Ottobot subagent manager is not initialized.';
        const role = String(args.role || 'Specialist').trim();
        const task = String(args.task || '').trim();
        if (!task) return 'spawn_ottobot requires a clear `task` description.';
        const images = args.includeRecentMedia ? this.rabbitManager.getCurrentLeadMedia() : undefined;
        const waitForResult = args.waitForResult !== false;
        const agentName = typeof args.agent === 'string' ? args.agent.trim().toLowerCase() : '';
        const defs = agentName ? this.listAgentDefs(config) : [];
        const def = agentName ? defs.find((d) => d.name === agentName) : undefined;
        if (agentName && !def) {
          return `No agent named "${agentName}". Defined agents: ${defs.map((d) => d.name).join(', ') || 'none (add .otto/agents/<name>.md)'}.`;
        }
        const res = await this.rabbitManager.spawnRabbit({
          config,
          name: args.name ? String(args.name) : undefined,
          role: def ? def.name : role,
          task,
          model: args.model ? String(args.model) : def?.model,
          createdBy: 'lead',
          copilotMode: (args.copilotMode as CodeCopilotMode) || def?.mode || 'agent',
          images,
          waitForResult,
          agent: def ? { name: def.name, prompt: def.prompt, tools: def.tools, maxSteps: def.maxSteps } : undefined,
          isolate: args.isolate === true || def?.isolate === true,
        });
        if (waitForResult && res.reply) {
          return `Ottobot "${res.rabbit.name}" (${res.rabbit.id}, role: ${res.rabbit.role}, model: ${res.rabbit.model}) completed:\n\n${res.reply}${ottobotQuestionNote(res.rabbit.name, res.rabbit.id, res.reply)}`;
        }
        return `Spawned background Ottobot "${res.rabbit.name}" (id=${res.rabbit.id}, role=${res.rabbit.role}, model=${res.rabbit.model}). It works on its own: call wait_for_ottobots to hear from it (questions or its result) before you finish; message_ottobot or send_agent_message to steer it.`;
      }

      case 'message_ottobot': {
        if (!this.rabbitManager) return 'Ottobot subagent manager is not initialized.';
        const rabbitId = String(args.rabbitId || '').trim();
        const message = String(args.message || '').trim();
        if (!rabbitId || !message) return 'message_ottobot requires rabbitId and message.';
        const images = args.includeRecentMedia ? this.rabbitManager.getCurrentLeadMedia() : undefined;
        const waitForResult = args.waitForResult !== false;
        const res = await this.rabbitManager.sendMessageToRabbit({
          config,
          rabbitId,
          sender: 'lead',
          content: message,
          images,
          waitForResult,
        });
        if (!res.ok) return res.error || 'Failed to message Ottobot.';
        return res.reply
          ? `Reply from Ottobot "${res.rabbit?.name}" (${res.rabbit?.id}):\n\n${res.reply}${res.rabbit ? ottobotQuestionNote(res.rabbit.name, res.rabbit.id, res.reply) : ''}`
          : `Sent message to Ottobot "${res.rabbit?.name}" (${res.rabbit?.id}) in background.`;
      }

      case 'list_ottobots': {
        if (!this.rabbitManager) return 'No Ottobots active.';
        const list = this.rabbitManager.listForLead();
        if (list.length === 0) return 'No Ottobot subagents have been spawned yet.';
        return list
          .map(
            (r) =>
              `• ${r.name} [${r.id}] — role: ${r.role} | status: ${r.status} | model: ${r.model} | msgs: ${r.messages.length}${r.lastReport ? `\n  last: ${r.lastReport.slice(0, 180)}` : ''}`
          )
          .join('\n');
      }

      case 'wait_for_ottobots': {
        if (!this.rabbitManager) return 'No Ottobots active.';
        const id = args.rabbitId ? String(args.rabbitId).trim() : '';
        const bot = id ? this.rabbitManager.get(id) : undefined;
        if (id && !bot) return `No Ottobot "${id}". Call list_ottobots to see them.`;
        if (this.rabbitManager.listForLead().length === 0) return 'No Ottobots have been spawned yet.';
        const secs = Math.min(600, Math.max(5, Number(args.timeoutSec) || 120));
        const started = Date.now();
        const why = await this.rabbitManager.waitForActivity(bot?.id, secs * 1000, signal);
        const waited = Math.round((Date.now() - started) / 1000);
        const inbox = this.rabbitManager.formatUnreadLeadInbox();
        const status = (bot ? [bot] : this.rabbitManager.listForLead())
          .map((r) => `• ${r.name} [${r.id}]: ${r.status}${r.lastReport ? ` — last: ${r.lastReport.slice(0, 200)}` : ''}`)
          .join('\n');
        const head =
          why === 'message'
            ? `An Ottobot wrote to you after ${waited}s.`
            : why === 'idle'
              ? `${bot ? bot.name : 'All Ottobots'} finished after ${waited}s.`
              : why === 'aborted'
                ? 'Stopped waiting.'
                : `Still working after ${secs}s; call wait_for_ottobots again to keep waiting.`;
        return `${head}\n${inbox ? `${inbox}\n` : ''}Status:\n${status}`;
      }

      case 'stop_ottobot': {
        if (!this.rabbitManager) return 'Ottobot manager unavailable.';
        const res = this.rabbitManager.stop(String(args.rabbitId || ''));
        return res.message;
      }

      case 'report_to_lead': {
        return `Report noted: ${String(args.summary || '').slice(0, 300)}`;
      }

      // ---- Deferred Tool Search (Schema Hydration Meta-Tool) ----
      case 'tool_search': {
        const query = String(args.query || '').trim();
        const all = this.getActiveTools(config);
        const matches = rankToolsForQuery(all, query, 6, { explicit: true });
        if (matches.length === 0) {
          return `No deferred tools matched "${query}". Available categories: filesystem, shell, web, memory, system, mcp, custom.`;
        }
        return (
          `Hydrated ${matches.length} tool(s) into active schema for your next step:\n` +
          matches
            .map(
              (t) =>
                `- ${t.name}(${Object.entries(t.parameters.properties || {})
                  .map(([k, p]) => `${k}:${p.type}`)
                  .join(', ')}): ${t.description}`
            )
            .join('\n')
        );
      }

      // ---- Extended Code, Git, Diagnostics & Data Power Tools ----
      case 'file_outline': {
        const full = this.resolveSafePath(config, String(args.path || ''));
        if (!fs.existsSync(full)) return `File not found: ${full}`;
        const raw = fs.readFileSync(full, 'utf8');
        const lines = raw.split(/\r?\n/);
        const outline: string[] = [];
        const sigRe =
          /^\s*(export\s+)?(default\s+)?(async\s+)?(function|class|interface|type|enum|const|let|def|struct|impl|fn|pub\s+fn)\s+([A-Za-z0-9_]+)/;
        lines.forEach((ln, idx) => {
          if (sigRe.test(ln) || /^#{1,3}\s+/.test(ln)) {
            outline.push(`L${idx + 1}: ${ln.trim().slice(0, 120)}`);
          }
        });
        return outline.length > 0
          ? `Outline of ${path.relative(config.workspacePath, full)} (${lines.length} lines):\n${outline.slice(0, 80).join('\n')}`
          : `${path.relative(config.workspacePath, full)} (${lines.length} lines) — no top-level declarations detected.`;
      }

      case 'find_references': {
        const sym = String(args.symbol || '').trim();
        const maxHits = Math.min(40, Math.max(1, Number(args.maxHits || 25)));
        if (!sym) return 'Missing symbol name.';
        const skip = new Set(['node_modules', '.git', 'dist', 'dist-electron', '__pycache__', '.venv']);
        const hits: string[] = [];
        const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`\\b${escaped}\\b`);
        const scan = (dir: string, depth: number) => {
          if (depth > 5 || hits.length >= maxHits) return;
          let ents: fs.Dirent[] = [];
          try {
            ents = fs.readdirSync(dir, { withFileTypes: true });
          } catch {
            return;
          }
          for (const e of ents) {
            if (hits.length >= maxHits) break;
            if (skip.has(e.name)) continue;
            const full = path.join(dir, e.name);
            if (e.isDirectory()) scan(full, depth + 1);
            else {
              try {
                if (fs.statSync(full).size > 220_000) continue;
                const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
                const rel = path.relative(config.workspacePath, full).replace(/\\/g, '/');
                for (let i = 0; i < lines.length && hits.length < maxHits; i++) {
                  if (re.test(lines[i])) hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 120)}`);
                }
              } catch {
                // skip binary
              }
            }
          }
        };
        scan(config.workspacePath, 0);
        return hits.length > 0
          ? `References to "${sym}" (${hits.length}):\n${hits.join('\n')}`
          : `No references found for "${sym}".`;
      }

      case 'multi_read_files': {
        const list = Array.isArray(args.files) ? args.files.slice(0, 5) : [];
        if (list.length === 0) return 'Provide a `files` array of { path, startLine?, endLine? }.';
        const blocks: string[] = [];
        for (const item of list) {
          const rec = item as { path?: string; startLine?: number; endLine?: number };
          if (!rec?.path) continue;
          const full = this.resolveSafePath(config, String(rec.path));
          if (!fs.existsSync(full)) {
            blocks.push(`[${rec.path}] Not found`);
            continue;
          }
          const fst = fs.statSync(full);
          if (fst.isDirectory() || fst.size > MAX_READ_FILE_BYTES) {
            blocks.push(`[${rec.path}] ${fst.isDirectory() ? 'Is a directory' : 'Too large to read'}`);
            continue;
          }
          const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
          const { start: s, end: e } = clampLineRange(rec.startLine, rec.endLine, lines.length, 100);
          const rel = path.relative(config.workspacePath, full).replace(/\\/g, '/');
          blocks.push(
            `=== ${rel} (L${s}-L${e}/${lines.length}) ===\n` +
              lines
                .slice(s - 1, e)
                .map((l, i) => `${s + i}: ${l}`)
                .join('\n')
          );
        }
        return blocks.join('\n\n').slice(0, 14000);
      }

      case 'file_stat_tree': {
        const root = this.resolveSafePath(config, args.path ? String(args.path) : undefined);
        const topN = Math.min(30, Math.max(3, Number(args.topN || 15)));
        const skip = new Set(['node_modules', '.git', 'dist', 'dist-electron', '__pycache__', '.venv']);
        const stats: { rel: string; size: number; lines: number }[] = [];
        const extCount: Record<string, number> = {};
        const walk = (dir: string, depth: number) => {
          if (depth > 6 || stats.length > 1000) return;
          let ents: fs.Dirent[] = [];
          try {
            ents = fs.readdirSync(dir, { withFileTypes: true });
          } catch {
            return;
          }
          for (const e of ents) {
            if (skip.has(e.name)) continue;
            const full = path.join(dir, e.name);
            if (e.isDirectory()) walk(full, depth + 1);
            else {
              try {
                const st = fs.statSync(full);
                const ext = path.extname(e.name).toLowerCase() || '(none)';
                extCount[ext] = (extCount[ext] || 0) + 1;
                let lines = 0;
                if (st.size < 350_000) {
                  lines = fs.readFileSync(full, 'utf8').split(/\r?\n/).length;
                }
                stats.push({
                  rel: path.relative(config.workspacePath, full).replace(/\\/g, '/'),
                  size: st.size,
                  lines,
                });
              } catch {
                // ignore
              }
            }
          }
        };
        walk(root, 0);
        stats.sort((a, b) => b.size - a.size);
        const topExts = Object.entries(extCount)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([k, v]) => `${k}:${v}`)
          .join(', ');
        return (
          `Scanned ${stats.length} files (${topExts})\nLargest ${Math.min(topN, stats.length)} files:\n` +
          stats
            .slice(0, topN)
            .map((s) => `- ${s.rel} (${(s.size / 1024).toFixed(1)} KB, ${s.lines} lines)`)
            .join('\n')
        );
      }

      case 'patch_json': {
        const full = this.resolveSafePath(config, String(args.path || ''));
        const dotPath = String(args.dotPath || '').trim();
        if (!fs.existsSync(full)) return `JSON file not found: ${full}`;
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as Record<string, unknown>;
        const parts = dotPath.split('.').filter(Boolean);
        if (parts.length === 0) return 'Invalid dotPath.';
        if (args.value === undefined) {
          let cur: unknown = parsed;
          for (const p of parts) {
            if (cur && typeof cur === 'object' && p in (cur as Record<string, unknown>)) {
              cur = (cur as Record<string, unknown>)[p];
            } else {
              return `Key "${dotPath}" not found in ${full}`;
            }
          }
          return JSON.stringify(cur, null, 2);
        }
        if (parts.some((p) => p === '__proto__' || p === 'constructor' || p === 'prototype')) {
          return `Refusing to patch reserved key in dotPath "${dotPath}".`;
        }
        const rel = path.relative(config.workspacePath, full).replace(/\\/g, '/');
        let nextVal: unknown;
        if (typeof args.value === 'string') {
          try {
            nextVal = JSON.parse(args.value);
          } catch {
            nextVal = args.value;
          }
        } else {
          // Already-structured value (object/array/number/bool from native tool args): keep as-is
          // instead of stringifying it to "[object Object]".
          nextVal = args.value;
        }
        let targetObj: Record<string, unknown> = parsed;
        for (let i = 0; i < parts.length - 1; i++) {
          const p = parts[i];
          if (!targetObj[p] || typeof targetObj[p] !== 'object') targetObj[p] = {};
          targetObj = targetObj[p] as Record<string, unknown>;
        }
        this.checkpoints.captureBeforeEdit(
          config.workspacePath,
          [full],
          `patch_json ${rel}`,
          'edit_file',
          this.activeTurnId
        );
        this.onCheckpointCreated?.();
        targetObj[parts[parts.length - 1]] = nextVal;
        const formatted = `${JSON.stringify(parsed, null, 2)}\n`;
        fs.writeFileSync(full, formatted, 'utf8');
        this.onLiveFileEdit?.({
          filePath: full,
          relativePath: rel,
          action: 'write_file',
          startLine: 1,
          endLine: formatted.split('\n').length,
          fullContent: formatted,
          timestamp: Date.now(),
        });
        return `Updated "${dotPath}" in ${rel}.`;
      }

      case 'create_directory': {
        const full = this.resolveSafePath(config, String(args.path || ''));
        fs.mkdirSync(full, { recursive: true });
        return `Created directory: ${full}`;
      }

      case 'delete_file': {
        const full = this.resolveSafePath(config, String(args.path || ''));
        if (!fs.existsSync(full)) return `File not found: ${full}`;
        const rel = path.relative(config.workspacePath, full).replace(/\\/g, '/');
        if (fs.statSync(full).isDirectory()) return `${rel} is a directory — delete_file only removes files.`;
        this.checkpoints.captureBeforeEdit(
          config.workspacePath,
          [full],
          `delete_file ${rel}`,
          'edit_file',
          this.activeTurnId
        );
        this.onCheckpointCreated?.();
        fs.unlinkSync(full);
        return `Deleted ${rel} (Undo checkpoint saved).`;
      }

      case 'git_log': {
        const count = Math.min(30, Math.max(1, Number(args.count || 12)));
        const gitArgs = ['log', `-n`, String(count), '--pretty=format:%h | %ar | %an | %s'];
        if (args.path) gitArgs.push('--', String(args.path));
        return new Promise((resolve) => {
          execFile('git', gitArgs, { cwd: config.workspacePath, timeout: 5000, windowsHide: true }, (err, out, serr) => {
            resolve(err ? (serr || err.message) : (out.trim() || 'No commits found.'));
          });
        });
      }

      case 'git_blame_lines': {
        const rel = String(args.path || '').trim();
        const s = Math.max(1, Number(args.startLine || 1));
        const e = Math.max(s, Number(args.endLine || s + 15));
        return new Promise((resolve) => {
          execFile(
            'git',
            ['blame', '-L', `${s},${e}`, '--date=short', '--', rel],
            { cwd: config.workspacePath, timeout: 6000, windowsHide: true },
            (err, out, serr) => resolve(err ? (serr || err.message) : out.trim().slice(0, 6000))
          );
        });
      }

      case 'run_diagnostics': {
        if (!this.diagnosticsEngine) return 'Diagnostics engine unavailable.';
        const diags = await this.diagnosticsEngine.runWorkspaceCheck(
          config.workspacePath,
          args.path ? this.resolveSafePath(config, String(args.path)) : undefined
        );
        if (diags.length === 0) return '0 compiler/syntax diagnostics found — clean!';
        return (
          `Found ${diags.length} diagnostic(s):\n` +
          diags
            .slice(0, 25)
            .map((d) => `- ${d.relativePath}:${d.line}:${d.col} [${d.code || d.severity}] ${d.message}`)
            .join('\n')
        );
      }

      case 'run_tests': {
        // `filter` is interpolated into a shell command line: only allow test-name-ish characters
        // so a model (or prompt injection) cannot smuggle `; rm -rf` past run_shell's approval.
        const rawFilter = args.filter ? String(args.filter).trim() : '';
        if (rawFilter && !/^[\w./:@=*,\- ]{1,160}$/.test(rawFilter)) {
          return `run_tests filter contains unsupported characters. Use only letters, digits, spaces and . / : @ = * , - _ (or use run_shell for custom commands).`;
        }
        const filter = rawFilter ? ` ${rawFilter}` : '';
        const ws = config.workspacePath;
        const has = (f: string) => fs.existsSync(path.join(ws, f));
        let names: string[] = [];
        try {
          names = fs.readdirSync(ws);
        } catch {
          // unreadable workspace: fall through to the checks below
        }
        // A Python project has no package.json: one run sent `npm test` to a folder of pytest files.
        const pythonTests =
          has('pytest.ini') || has('pyproject.toml') || has('setup.cfg') || has('tox.ini') ||
          names.some((n) => /^test_.*\.py$|_test\.py$/i.test(n)) || has('tests');
        let cmd: string;
        if (has('Cargo.toml')) cmd = `cargo test${filter}`;
        else if (has('package.json')) cmd = filter ? `npm test --${filter}` : 'npm test';
        else if (pythonTests) {
          const venvPy = os.platform() === 'win32' ? '.venv\\Scripts\\python.exe' : '.venv/bin/python';
          const py = has(venvPy) ? (os.platform() === 'win32' ? `& "${venvPy}"` : venvPy) : 'python';
          cmd = `${py} -m pytest -q${rawFilter ? ` -k "${rawFilter}"` : ''}`;
        } else if (has('go.mod')) cmd = `go test ./...`;
        else {
          return 'run_tests found no test setup here (no package.json, Cargo.toml, go.mod or Python test files). Write the tests first, or run the right test command with run_shell.';
        }
        const out = await this.shell.runOneShot(cmd, config.workspacePath, 45000, signal);
        const combined = `${out.stdout}${out.stderr ? `\n${out.stderr}` : ''}`;
        return `Test command: ${cmd} (exit ${out.exitCode})\n${combined.slice(-5500)}`;
      }

      case 'port_inspector': {
        const port = args.port ? Number(args.port) : 0;
        const cmd =
          os.platform() === 'win32'
            ? port
              ? `netstat -ano | Select-String ":${port} "`
              : `netstat -ano | Select-String "LISTENING" | Select-Object -First 30`
            : port
              ? `lsof -i :${port}`
              : `ss -tulpn | head -n 30`;
        const out = await this.shell.runOneShot(cmd, config.workspacePath, 6000);
        const combined = `${out.stdout}${out.stderr ? `\n${out.stderr}` : ''}`;
        return combined.trim().slice(0, 4000) || 'No listening ports matched.';
      }

      case 'process_list': {
        const filter = String(args.filter || '').trim().replace(/['"`$]/g, '');
        const cmd =
          os.platform() === 'win32'
            ? filter
              ? `Get-Process | Where-Object { $_.ProcessName -like '*${filter}*' } | Select-Object Id, ProcessName, @{N='MemMB';E={[math]::Round($_.WorkingSet64/1MB,1)}} | Format-Table -AutoSize`
              : `Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 20 Id, ProcessName, @{N='MemMB';E={[math]::Round($_.WorkingSet64/1MB,1)}} | Format-Table -AutoSize`
            : `ps aux --sort=-%mem | head -n 20`;
        const out = await this.shell.runOneShot(cmd, config.workspacePath, 6000);
        const combined = `${out.stdout}${out.stderr ? `\n${out.stderr}` : ''}`;
        return combined.trim().slice(0, 4000) || 'No matching processes.';
      }

      case 'env_inspect': {
        const cmds = Array.isArray(args.checkCommands)
          ? (args.checkCommands as string[]).slice(0, 10)
          : ['node', 'npm', 'python', 'git', 'ollama'];
        const whichBin = os.platform() === 'win32' ? 'where' : 'which';
        const results: string[] = [];
        for (const c of cmds) {
          const clean = String(c).replace(/[^a-zA-Z0-9._-]/g, '');
          if (!clean) continue;
          const found = await new Promise<string>((resolve) => {
            execFile(whichBin, [clean], { timeout: 2500, windowsHide: true }, (err, out) =>
              resolve(err ? 'not found' : out.trim().split(/\r?\n/)[0])
            );
          });
          results.push(`• ${clean}: ${found}`);
        }
        const safeEnvKeys = Object.keys(process.env)
          .filter((k) => !/(KEY|TOKEN|SECRET|PASS|AUTH|CRED)/i.test(k))
          .slice(0, 30);
        return `CLI Runtimes:\n${results.join('\n')}\n\nNon-secret env keys (${safeEnvKeys.length}): ${safeEnvKeys.join(', ')}`;
      }

      case 'csv_inspect': {
        const full = this.resolveSafePath(config, String(args.path || ''));
        if (!fs.existsSync(full)) return `CSV file not found: ${full}`;
        const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/).filter(Boolean);
        const rows = Math.min(30, Math.max(1, Number(args.rows || 10)));
        return `File: ${path.relative(config.workspacePath, full)} (${lines.length} non-empty lines)\nHeader: ${lines[0] || ''}\nSample rows:\n${lines.slice(1, rows + 1).join('\n')}`;
      }

      case 'regex_test': {
        const pattern = String(args.pattern || '');
        const flags = String(args.flags || 'gm');
        let text = String(args.text || '');
        if (args.path) {
          const full = this.resolveSafePath(config, String(args.path));
          if (!fs.existsSync(full)) return `File not found: ${full}`;
          text = fs.readFileSync(full, 'utf8').slice(0, 120_000);
        }
        const matches = runRegexWithTimeout(pattern, flags, text, 30, 1500);
        return matches.length > 0
          ? `Regex /${pattern}/${flags} matched ${matches.length} time(s):\n${matches.join('\n')}`
          : `Regex /${pattern}/${flags} had 0 matches.`;
      }

      case 'hash_encode': {
        const op = String(args.op || 'sha256');
        const input = String(args.input || '');
        switch (op) {
          case 'sha256':
            return crypto.createHash('sha256').update(input).digest('hex');
          case 'md5':
            return crypto.createHash('md5').update(input).digest('hex');
          case 'base64_encode':
            return Buffer.from(input, 'utf8').toString('base64');
          case 'base64_decode':
            return Buffer.from(input, 'base64').toString('utf8');
          case 'uuid':
            return crypto.randomUUID();
          case 'json_format':
            return JSON.stringify(JSON.parse(input), null, 2);
          default:
            return `Unsupported op "${op}".`;
        }
      }

      // ---- Native Claude-Desktop-Style Interactive Ask User Question ----
      case 'ask_user_question': {
        const rawList = Array.isArray(args.questions) ? args.questions : [];
        if (rawList.length === 0) return 'ask_user_question requires at least one question in `questions`.';
        const items: UserQuestionItem[] = rawList.slice(0, 4).map((q, idx) => {
          const obj = (q || {}) as Record<string, unknown>;
          const rawOpts = Array.isArray(obj.options) ? obj.options : [];
          return {
            id: String(obj.id || `q${idx + 1}`),
            question: String(obj.question || 'Please choose an option:'),
            options: rawOpts.slice(0, 6).map((o) =>
              typeof o === 'string'
                ? { label: o }
                : {
                    label: String((o as Record<string, unknown>).label || 'Option'),
                    description: (o as Record<string, unknown>).description
                      ? String((o as Record<string, unknown>).description)
                      : undefined,
                  }
            ),
            multiSelect: Boolean(obj.multiSelect),
            allowCustom: obj.allowCustom !== false,
          };
        });
        if (!this.onQuestionRequest) {
          return 'Question UI bridge unavailable.';
        }
        const qId = `ask-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const pending: PendingUserQuestion = {
          id: qId,
          title: String(args.title || 'Quick Clarification'),
          questions: items,
          createdAt: Date.now(),
        };
        const resp = await this.waitForResolution<UserQuestionResponse>(
          this.pendingQuestions,
          qId,
          () => this.onQuestionRequest!(pending),
          { answers: {}, cancelled: true },
          signal
        );
        if (resp.cancelled) return 'User dismissed the question without answering.';
        const formatted = items
          .map((item) => {
            const ans = resp.answers[item.id] || [];
            return `• ${item.question} -> ${ans.length > 0 ? ans.join(', ') : '(no selection)'}`;
          })
          .join('\n');
        return `User answered:\n${formatted}`;
      }

      // ---- Agent-Native App Control Tools ----
      case 'app_switch_mode': {
        const mode = (String(args.mode || 'code') === 'chat' ? 'chat' : 'code') as AppViewMode;
        const filePath = args.filePath ? this.resolveSafePath(config, String(args.filePath)) : undefined;
        const line = args.line ? Number(args.line) : undefined;
        const handoffSummary = args.handoffSummary ? String(args.handoffSummary) : undefined;
        this.onUiAction?.({
          type: mode === 'code' ? 'continue_in_code' : 'switch_view',
          viewMode: mode,
          filePath,
          line,
          handoffSummary,
        });
        return `Switched Otto to ${mode.toUpperCase()} mode${filePath ? ` and opened ${path.basename(filePath)}` : ''}.`;
      }

      case 'app_set_agent_mode': {
        const rawMode = String(args.mode || 'instinct').toLowerCase();
        const normalized =
          rawMode === 'auto' ? 'instinct' : rawMode === 'agent' ? 'sprint' : rawMode;
        const valid: AgentStrideMode[] = ['instinct', 'plan', 'ask', 'sprint'];
        const mode = valid.includes(normalized as AgentStrideMode)
          ? (normalized as AgentStrideMode)
          : 'instinct';
        const cur = this.store.getConfig();
        const updated = this.store.saveConfig({ ...cur, strideMode: mode });
        this.onConfigChanged?.(updated);
        this.onUiAction?.({ type: 'set_stride_mode', strideMode: mode });
        return `Otto Stride mode switched to "${mode.toUpperCase()}".`;
      }

      case 'app_set_theme': {
        const rawTheme = String(args.theme || 'cyberpunk').toLowerCase();
        const valid: AppThemeId[] = ['cyberpunk', 'obsidian', 'magma', 'matrix', 'nordic', 'synthwave'];
        const theme = valid.includes(rawTheme as AppThemeId) ? (rawTheme as AppThemeId) : 'cyberpunk';
        const cur = this.store.getConfig();
        const updated = this.store.saveConfig({ ...cur, theme });
        this.onConfigChanged?.(updated);
        this.onUiAction?.({ type: 'set_theme', theme });
        return `Applied Otto theme "${theme}".`;
      }

      case 'app_set_model': {
        const cur = this.store.getConfig();
        const next: AgentConfig = {
          ...cur,
          activeModel: args.model ? String(args.model).trim() : cur.activeModel,
          numCtx: args.numCtx ? Math.max(2048, Math.min(131072, Number(args.numCtx))) : cur.numCtx,
          enableThinking:
            args.enableThinking !== undefined ? Boolean(args.enableThinking) : cur.enableThinking,
        };
        const saved = this.store.saveConfig(next);
        this.onConfigChanged?.(saved);
        return `Updated model config: model=${saved.activeModel}, numCtx=${saved.numCtx}, thinking=${saved.enableThinking}.`;
      }

      case 'app_open_panel': {
        const panel = String(args.panel || 'models').toLowerCase();
        if (panel === 'settings') {
          this.onUiAction?.({
            type: 'open_settings',
            settingsSection: args.settingsSection ? String(args.settingsSection) : 'general',
          });
          return 'Opened Otto Settings.';
        }
        this.onUiAction?.({ type: 'open_panel', panelId: panel as PanelId });
        return `Opened ${panel} panel.`;
      }

      case 'app_open_file': {
        const full = this.resolveSafePath(config, String(args.path || ''));
        if (!fs.existsSync(full)) return `File not found: ${full}`;
        this.onUiAction?.({
          type: 'open_file',
          viewMode: 'code',
          filePath: full,
          line: args.line ? Number(args.line) : undefined,
        });
        return `Opened ${path.relative(config.workspacePath, full)} in Code Canvas.`;
      }

      case 'spider_choreograph': {
        const VALID_ACTIONS = new Set<SpiderActionKind>([
          'move_to',
          'inspect_text',
          'fire_laser',
          'tazer_laser',
          'breach_divider',
          'tunnel',
          'probe_outer_wall',
          'web_swing',
          'web_yank',
          'web_pull',
          'deploy_drones',
          'climb_wall',
          'ceiling_prowl',
          'spawn_desk',
          'backflip',
          'tuck_roll',
          'hop',
          'groom',
          'express',
          'sleep',
          'wake',
        ]);
        const VALID_EMOTIONS = new Set<SpiderEmotion>([
          'normal',
          'focused',
          'startled',
          'curious',
          'happy',
          'sleepy',
          'smug',
        ]);
        const VALID_DIRS = new Set(['left', 'right', 'up', 'down']);

        const normalizeStep = (raw: Record<string, unknown>): SpiderActionStep | null => {
          const actRaw = String(raw.action || raw.type || '').trim().toLowerCase() as SpiderActionKind;
          if (!VALID_ACTIONS.has(actRaw)) return null;
          const step: SpiderActionStep = { action: actRaw };
          if (typeof raw.target === 'string' && raw.target.trim()) {
            step.target = raw.target.trim().slice(0, 80);
          }
          if (typeof raw.x === 'number' && Number.isFinite(raw.x)) {
            step.x = Math.max(0.03, Math.min(0.97, raw.x));
          }
          if (typeof raw.y === 'number' && Number.isFinite(raw.y)) {
            step.y = Math.max(0.08, Math.min(0.97, raw.y));
          }
          const dirRaw = typeof raw.direction === 'string' ? raw.direction.trim().toLowerCase() : '';
          if (VALID_DIRS.has(dirRaw)) {
            step.direction = dirRaw as 'left' | 'right' | 'up' | 'down';
          }
          const emoRaw = typeof raw.emotion === 'string' ? raw.emotion.trim().toLowerCase() as SpiderEmotion : undefined;
          if (emoRaw && VALID_EMOTIONS.has(emoRaw)) {
            step.emotion = emoRaw;
          }
          if (typeof raw.caption === 'string' && raw.caption.trim()) {
            step.caption = raw.caption.trim().slice(0, 48);
          }
          if (typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs)) {
            step.durationMs = Math.max(300, Math.min(10000, Math.round(raw.durationMs)));
          }
          if (typeof raw.pauseAfterMs === 'number' && Number.isFinite(raw.pauseAfterMs)) {
            step.pauseAfterMs = Math.max(100, Math.min(5000, Math.round(raw.pauseAfterMs)));
          }
          return step;
        };

        const rawSeq = Array.isArray(args.sequence)
          ? args.sequence
          : Array.isArray(args.steps)
            ? args.steps
            : null;
        const steps: SpiderActionStep[] = [];
        if (rawSeq && rawSeq.length > 0) {
          for (const item of rawSeq.slice(0, 8)) {
            if (item && typeof item === 'object') {
              const s = normalizeStep(item as Record<string, unknown>);
              if (s) steps.push(s);
            }
          }
        } else {
          const single = normalizeStep(args as Record<string, unknown>);
          if (single) steps.push(single);
        }

        if (steps.length === 0) {
          return 'Error: provide a valid `action` or a non-empty `sequence` array of spider steps.';
        }

        const cmdId = `spd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        this.onUiAction?.({
          type: 'spider_command',
          spiderCommand: {
            id: cmdId,
            source: 'agent',
            steps,
            interrupt: true,
          },
        });
        const summary = steps
          .map((s) => `${s.action}${s.target ? `(${s.target})` : s.emotion ? `(${s.emotion})` : ''}`)
          .join(' -> ');
        return `Dispatched spider choreography (${steps.length} step${steps.length > 1 ? 's' : ''}): ${summary}.`;
      }

      // ---- Homemade Deferred Superpower Tools (Timers, Docs, Charts, Maps, Notifications, Screenshot) ----
      case 'set_timer': {
        const label = String(args.label || 'Otto Timer').trim().slice(0, 60);
        const seconds = Math.max(1, Math.min(86400, Math.round(Number(args.seconds || 60))));
        const id = `tmr-${Date.now().toString(36)}`;
        const now = Date.now();
        const record: AgentTimerRecord = {
          id,
          label,
          durationSec: seconds,
          createdAt: now,
          firesAt: now + seconds * 1000,
          completed: false,
        };
        const handle = setTimeout(() => {
          record.completed = true;
          try {
            if (Notification.isSupported()) {
              new Notification({ title: `Timer Complete — ${label}`, body: `${seconds}s countdown finished.` }).show();
            }
          } catch {
            // ignore notification errors
          }
          this.timers.delete(id);
          this.onTimersChanged?.(this.listTimers());
        }, seconds * 1000);
        this.timers.set(id, { record, handle });
        this.onTimersChanged?.(this.listTimers());
        const mins = Math.floor(seconds / 60);
        const rem = seconds % 60;
        const pretty = mins > 0 ? `${mins}m ${rem}s` : `${seconds}s`;
        return `Timer "${label}" started for ${pretty} (id=${id}). Native desktop notification will fire on completion.`;
      }

      case 'list_timers': {
        const list = this.listTimers();
        if (list.length === 0) return 'No active timers.';
        const now = Date.now();
        return list
          .map((t) => {
            const left = Math.max(0, Math.round((t.firesAt - now) / 1000));
            return `• ${t.label} (${t.id}) — ${left}s remaining`;
          })
          .join('\n');
      }

      case 'cancel_timer': {
        const q = String(args.timerId || '').trim().toLowerCase();
        for (const [id, item] of this.timers.entries()) {
          if (id.toLowerCase() === q || item.record.label.toLowerCase().includes(q)) {
            clearTimeout(item.handle);
            this.timers.delete(id);
            this.onTimersChanged?.(this.listTimers());
            return `Cancelled timer "${item.record.label}" (${id}).`;
          }
        }
        return `No active timer matched "${args.timerId}".`;
      }

      case 'create_document': {
        const full = this.resolveSafePath(config, String(args.path || 'document.md'));
        const format = String(args.format || 'markdown').toLowerCase();
        const title = String(args.title || path.basename(full));
        const body = String(args.content || '');
        let outputText = body;
        if (format === 'html' && !/<html/i.test(body)) {
          outputText = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${title.replace(/</g, '&lt;')}</title>
<style>body{font-family:Inter,system-ui,sans-serif;background:#090c12;color:#e2e8f0;max-width:860px;margin:2rem auto;padding:0 1.5rem;line-height:1.6}h1,h2{color:#22d3ee}pre,code{background:#111827;padding:.2rem .4rem;border-radius:6px}</style>
</head>
<body><h1>${title.replace(/</g, '&lt;')}</h1>${body}</body>
</html>`;
        } else if (format === 'markdown' && title && !body.trim().startsWith('#')) {
          outputText = `# ${title}\n\n${body}`;
        }
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, outputText, 'utf8');
        const rel = path.relative(config.workspacePath, full).replace(/\\/g, '/');
        this.onLiveFileEdit?.({
          filePath: full,
          relativePath: rel,
          action: 'write_file',
          startLine: 1,
          endLine: outputText.split(/\r?\n/).length,
          fullContent: outputText,
          timestamp: Date.now(),
        });
        return `Created ${format.toUpperCase()} document at ${rel} (${outputText.length} bytes).`;
      }

      case 'render_visual_chart': {
        const title = String(args.title || 'Chart').replace(/[<>&]/g, '');
        const type = String(args.type || 'bar');
        const labels = Array.isArray(args.labels) ? args.labels.map(String).slice(0, 14) : [];
        const values = Array.isArray(args.values) ? args.values.map((v) => Number(v) || 0).slice(0, 14) : [];
        if (labels.length === 0 || values.length === 0) return 'Provide non-empty labels and values arrays.';
        const n = Math.min(labels.length, values.length);
        const maxVal = Math.max(1, ...values.slice(0, n));
        const W = 560;
        const H = 240;
        const padL = 44;
        const padB = 42;
        const padT = 36;
        const plotW = W - padL - 20;
        const plotH = H - padT - padB;

        let seriesSvg = '';
        if (type === 'line') {
          const pts = [];
          for (let i = 0; i < n; i++) {
            const x = padL + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
            const y = padT + plotH - (values[i] / maxVal) * plotH;
            pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
            seriesSvg += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="#34d399"/><text x="${x.toFixed(1)}" y="${(y - 8).toFixed(1)}" fill="#e2e8f0" font-size="10" text-anchor="middle">${values[i]}</text><text x="${x.toFixed(1)}" y="${H - 14}" fill="#94a3b8" font-size="10" text-anchor="middle">${labels[i].slice(0, 10)}</text>`;
          }
          seriesSvg = `<polyline fill="none" stroke="#22d3ee" stroke-width="2.5" points="${pts.join(' ')}"/>` + seriesSvg;
        } else {
          const slot = plotW / n;
          const barW = Math.max(12, Math.min(44, slot * 0.62));
          for (let i = 0; i < n; i++) {
            const bh = (values[i] / maxVal) * plotH;
            const x = padL + i * slot + (slot - barW) / 2;
            const y = padT + plotH - bh;
            seriesSvg += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, bh).toFixed(1)}" rx="4" fill="url(#cg)"/><text x="${(x + barW / 2).toFixed(1)}" y="${(y - 6).toFixed(1)}" fill="#e2e8f0" font-size="10" text-anchor="middle">${values[i]}</text><text x="${(x + barW / 2).toFixed(1)}" y="${H - 14}" fill="#94a3b8" font-size="10" text-anchor="middle">${labels[i].slice(0, 10)}</text>`;
          }
        }

        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs><linearGradient id="cg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#22d3ee"/><stop offset="100%" stop-color="#10b981"/></linearGradient></defs><rect width="${W}" height="${H}" rx="12" fill="#0b101b" stroke="#1e293b"/><text x="20" y="24" fill="#f8fafc" font-family="sans-serif" font-size="13" font-weight="600">${title}</text><line x1="${padL}" y1="${padT + plotH}" x2="${W - 18}" y2="${padT + plotH}" stroke="#334155"/>${seriesSvg}</svg>`;
        const dataUri = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
        return `Include this inline chart directly in your reply so the user sees it visually:\n\n![${title}](${dataUri})`;
      }

      case 'map_geocode': {
        const q = String(args.query || '').trim();
        if (!q) return 'Provide a place or address query.';
        const url = `https://nominatim.openstreetmap.org/search?format=json&limit=4&q=${encodeURIComponent(q)}`;
        const res = await fetchWithTimeout(url, { headers: { 'User-Agent': 'SimpleAgent/1.0' } }, 15_000, signal);
        if (!res.ok) return `OpenStreetMap geocoder returned HTTP ${res.status}.`;
        const data = (await res.json()) as { display_name: string; lat: string; lon: string; type?: string }[];
        if (!data || data.length === 0) return `No OpenStreetMap results for "${q}".`;
        return data
          .map(
            (r, i) =>
              `${i + 1}. ${r.display_name}\n   Coords: ${r.lat}, ${r.lon} | Map: https://www.openstreetmap.org/?mlat=${r.lat}&mlon=${r.lon}#map=14/${r.lat}/${r.lon}`
          )
          .join('\n');
      }

      case 'send_notification': {
        const title = String(args.title || 'Otto');
        const body = String(args.body || '');
        if (Notification.isSupported()) {
          new Notification({ title, body }).show();
          return `Sent desktop notification: "${title}".`;
        }
        return 'Desktop notifications not supported on this host.';
      }

      case 'open_url_or_app': {
        const target = String(args.target || '').trim();
        if (!target) return 'Provide a target URL or path.';
        if (/^https?:\/\//i.test(target)) {
          await shell.openExternal(target);
          return `Opened ${target} in default browser.`;
        }
        const resolved = this.resolveSafePath(config, target);
        if (fs.existsSync(resolved)) {
          shell.showItemInFolder(resolved);
          return `Revealed ${resolved} in Explorer.`;
        }
        return `Target not found: ${target}`;
      }

      case 'windows_browser_open': {
        return openInWindowsBrowser({
          url: args.url ? String(args.url) : undefined,
          youtubeQuery: args.youtubeQuery ? String(args.youtubeQuery) : undefined,
          searchQuery: args.searchQuery ? String(args.searchQuery) : undefined,
          browser: (args.browser ? String(args.browser).toLowerCase() : undefined) as WindowsBrowserKind | undefined,
          incognito: Boolean(args.incognito),
          preferredBrowser: (config.windowsPreferredBrowser || 'default') as WindowsBrowserKind,
        });
      }

      case 'windows_power_control': {
        const act = String(args.action || 'sleep').toLowerCase() as
          | 'sleep'
          | 'lock'
          | 'display_off'
          | 'hibernate'
          | 'restart'
          | 'shutdown'
          | 'cancel_shutdown';
        return runWindowsPowerAction(act);
      }

      case 'windows_launch_app': {
        return launchWindowsApp(String(args.app || ''), args.args ? String(args.args) : undefined);
      }

      case 'windows_media_volume': {
        const act = String(args.action || 'mute_toggle').toLowerCase() as
          | 'set_volume'
          | 'volume_up'
          | 'volume_down'
          | 'mute_toggle'
          | 'play_pause'
          | 'next_track'
          | 'prev_track';
        return controlWindowsMediaVolume(act, args.level !== undefined ? Number(args.level) : undefined);
      }

      case 'windows_window_manage': {
        const act = String(args.action || 'list').toLowerCase() as
          | 'list'
          | 'focus'
          | 'minimize'
          | 'maximize'
          | 'close'
          | 'minimize_all';
        return manageWindowsDesktop(act, args.titleQuery ? String(args.titleQuery) : undefined);
      }

      case 'windows_system_settings': {
        return runWindowsSystemSettings(String(args.page || 'home'));
      }

      case 'take_screenshot': {
        if (!desktopCapturer?.getSources) return 'Screenshots need the Otto app window (not available here).';
        const sources = await desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: { width: 1280, height: 720 },
        });
        const first = sources[0];
        if (!first) return 'Unable to capture screen.';
        const b64 = first.thumbnail.toPNG().toString('base64');
        const img = {
          id: `tool-shot-${Date.now()}`,
          name: 'desktop-screenshot.png',
          base64: b64,
          mimeType: 'image/png',
        };
        this.onUiAction?.({ type: 'attach_media', image: img });
        this.toolImages.push(img);
        // The image itself goes to the model as an image; base64 in the text was just noise to it.
        return 'Captured a desktop screenshot (1280x720), attached as an image.';
      }

      case 'rsi_inspect': {
        if (!this.rsiJournal || !this.harnessRsi || !this.reflexion) {
          return 'RSI engines are not initialized yet.';
        }
        const section = String(args.section || 'summary');
        const limit = Math.min(20, Math.max(1, Number(args.limit || 8)));
        const ws = config.workspacePath;
        const turns = this.rsiJournal.getTurnCards(ws, 50);
        const rules = this.reflexion.getRules(ws).filter((r) => r.source === 'reflexion');
        const state = this.harnessRsi.loadState(ws);

        if (section === 'rules') {
          const live = rules.filter((r) => getRuleStatus(r) === 'live').slice(0, limit);
          const quar = rules.filter((r) => getRuleStatus(r) === 'quarantine').slice(0, limit);
          return JSON.stringify(
            {
              live: live.map((r) => ({
                id: r.id,
                signature: r.signature,
                rule: r.rule,
                conf: r.confidence,
                helped: r.helpCount ?? 0,
                failed: r.failCount ?? 0,
              })),
              quarantine: quar.map((r) => ({
                id: r.id,
                signature: r.signature,
                rule: r.rule,
                evidence: r.evidence,
                conf: r.confidence,
              })),
            },
            null,
            2
          );
        }
        if (section === 'models') {
          return JSON.stringify(state.modelMatrix.slice(0, limit), null, 2);
        }
        if (section === 'router') {
          return JSON.stringify(
            {
              learnedToolBoosts: state.routerWeights.slice(0, limit),
              coEditEdges: state.coEditEdges.slice(0, limit),
              compressorPatterns: state.compressorPatterns.slice(0, limit),
            },
            null,
            2
          );
        }
        if (section === 'macros') {
          return JSON.stringify(state.macros.slice(0, limit), null, 2);
        }
        if (section === 'shadow') {
          return JSON.stringify(
            { lastReport: state.lastShadowReport, cases: state.shadowCases.slice(0, limit) },
            null,
            2
          );
        }
        if (section === 'hotspots') {
          const counts = new Map<string, number>();
          for (const t of turns) {
            for (const tpl of t.errorTemplates || []) {
              counts.set(tpl, (counts.get(tpl) || 0) + 1);
            }
          }
          const hotspots = Array.from(counts.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, limit)
            .map(([template, count]) => ({ template, count }));
          return JSON.stringify({ recentTurns: turns.length, hotspots }, null, 2);
        }

        const pred = this.rsiJournal.predictNextTurnDepth(ws);
        return JSON.stringify(
          {
            nextTurnDepth: pred.depth,
            recentAvgScore: pred.recentAvgScore,
            totalTurnsRecorded: turns.length,
            liveLessons: rules.filter((r) => getRuleStatus(r) === 'live').length,
            quarantineLessons: rules.filter((r) => getRuleStatus(r) === 'quarantine').length,
            learnedRouterWeights: state.routerWeights.length,
            coEditEdges: state.coEditEdges.length,
            workflowMacros: state.macros.map((m) => ({ id: m.id, name: m.name, status: m.status })),
            shadowCases: state.shadowCases.length,
            lastShadowReport: state.lastShadowReport?.summary,
            recentTurns: turns.slice(0, Math.min(5, limit)).map((t) => ({
              turnId: t.turnId,
              model: t.model,
              score: t.score,
              depth: t.depth,
              tag: t.traceTag,
              errors: t.errorTemplates,
            })),
          },
          null,
          2
        );
      }

      case 'rsi_propose_upgrade': {
        if (!this.harnessRsi || !this.reflexion) {
          return 'RSI engines are not initialized yet.';
        }
        const kind = String(args.kind || '');
        const title = String(args.title || '').trim();
        const detail = String(args.detail || '').trim();
        const ws = config.workspacePath;

        if (!title) return 'Provide a non-empty `title` for the proposed upgrade.';

        if (kind === 'lesson') {
          const toolName = String(args.toolName || 'edit_file');
          const res = this.reflexion.recordErrorRecovery(ws, toolName, title, undefined, detail);
          return res.rule
            ? `Proposed quarantined lesson (${res.rule.id}, status=${res.rule.status}): ${res.rule.rule}`
            : 'Lesson was too short to store.';
        }
        if (kind === 'router_boost') {
          const toolName = String(args.toolName || '').trim();
          const terms = Array.isArray(args.terms) ? args.terms.map(String) : [title];
          if (!toolName) return 'Specify `toolName` for router_boost.';
          this.harnessRsi.recordToolSearchSuccess(ws, {
            toolName,
            prompt: `${title} ${terms.join(' ')}`,
            mode: 'agent',
          });
          return `Recorded learned router boost for tool "${toolName}" with terms [${terms.slice(0, 6).join(', ')}].`;
        }
        if (kind === 'co_edit') {
          if (!detail) return 'Provide second file relative path in `detail` for co_edit.';
          const edges = this.harnessRsi.addCoEditLink(ws, title, detail, 2);
          this.graphify.mergeCoEditEdges(edges.slice(0, 10));
          return `Added co-edit Graphify edge: ${title} <-> ${detail}.`;
        }
        if (kind === 'compressor_pattern') {
          const created = this.harnessRsi.addCompressorPattern(ws, detail || title, title);
          return created
            ? `Added adaptive output compressor pattern "${created.pattern}" (${created.label}).`
            : 'Invalid or unsafe regex pattern — rejected.';
        }
        if (kind === 'macro') {
          const steps = Array.isArray(args.steps)
            ? (args.steps as { tool: string; argTemplate?: Record<string, string> }[]).map((s) => ({
                tool: String(s.tool || ''),
                argTemplate: s.argTemplate && typeof s.argTemplate === 'object' ? s.argTemplate : {},
              }))
            : [];
          const macro = this.harnessRsi.proposeMacro(ws, {
            name: title,
            description: detail || `Agent-proposed macro: ${title}`,
            steps,
          });
          return macro
            ? `Proposed quarantined workflow macro "${macro.name}" (${macro.id}) with ${macro.steps.length} steps. Promote it in Memory Inspector -> RSI to enable.`
            : 'Macro requires at least 2 valid steps.';
        }
        return `Unknown upgrade kind "${kind}".`;
      }

      case 'rsi_run_macro': {
        if (!this.harnessRsi) return 'RSI engine not initialized.';
        const ref = String(args.macroId || '').trim();
        const vars =
          args.vars && typeof args.vars === 'object'
            ? (args.vars as Record<string, unknown>)
            : {};
        const state = this.harnessRsi.loadState(config.workspacePath);
        const macro = state.macros.find(
          (m) => m.status === 'live' && (m.id === ref || m.name === ref)
        );
        if (!macro) {
          return `No promoted (live) macro found matching "${ref}". Inspect available macros via rsi_inspect(section="macros").`;
        }
        const activeTools = new Map(this.getActiveTools(config).map((t) => [t.name, t]));
        const outputs: string[] = [`[Macro ${macro.name} (${macro.steps.length} steps)]`];
        let allOk = true;
        for (let i = 0; i < macro.steps.length; i++) {
          const st = macro.steps[i];
          const tDef = activeTools.get(st.tool);
          if (!tDef || st.tool === 'rsi_run_macro') {
            allOk = false;
            outputs.push(`Step ${i + 1} (${st.tool}): unavailable`);
            break;
          }
          const resolvedArgs: Record<string, unknown> = {};
          for (const [k, rawVal] of Object.entries(st.argTemplate || {})) {
            const matchVar = typeof rawVal === 'string' ? rawVal.match(/^\{\{(\w+)\}\}$/) : null;
            if (matchVar && vars[matchVar[1]] !== undefined) {
              resolvedArgs[k] = vars[matchVar[1]];
            } else if (typeof rawVal === 'string') {
              resolvedArgs[k] = rawVal.replace(/\{\{(\w+)\}\}/g, (_, key) =>
                vars[key] !== undefined ? String(vars[key]) : ''
              );
            }
          }
          // Every step still executes through full SafetyEngine + approval checks!
          const stepRes = await this.executeTool(config, tDef, resolvedArgs);
          outputs.push(
            `Step ${i + 1} (${st.tool}) [${stepRes.status}]: ${stepRes.result.slice(0, 600)}`
          );
          if (stepRes.status !== 'completed') {
            allOk = false;
            break;
          }
        }
        this.harnessRsi.recordMacroRun(config.workspacePath, macro.id, allOk);
        return outputs.join('\n\n');
      }

      case 'horizon_update_plan': {
        const tasks = parseTaskItems(args.items);
        const items = tasks.map((t) => ({ label: t.label, done: t.status === 'done' }));
        const note = typeof args.note === 'string' ? args.note : undefined;
        if (this.activeHorizonLedger) {
          this.activeHorizonLedger.updateChecklist(items, note);
        }
        const done = tasks.filter((t) => t.status === 'done').length;
        const next = tasks.find((t) => t.status === 'in_progress') || tasks.find((t) => t.status === 'pending');
        return `Task list updated: ${done}/${tasks.length} done.${next ? ` Next: ${next.label}` : ' All done.'}`;
      }

      default:
        return `Unknown built-in tool "${name}".`;
    }
  }

  private async execLangServe(
    config: AgentConfig,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<string> {
    const res = await fetchWithTimeout(
      config.langchain.langServeUrl,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: args.input ?? args }),
      },
      120_000,
      signal
    );
    const text = await readBodyCapped(res, 1_000_000);
    if (!res.ok) throw new Error(`LangServe HTTP ${res.status}: ${text}`);
    return text.slice(0, 8000);
  }

  private async execCustomTool(
    toolDef: AgentToolDef,
    args: Record<string, unknown>,
    config: AgentConfig
  ): Promise<string> {
    const logs: string[] = [];
    const ctx = {
      workspacePath: config.workspacePath,
      fetch: globalThis.fetch.bind(globalThis),
      readFile: (p: string) => fs.readFileSync(this.resolveSafePath(config, p), 'utf8'),
      writeFile: (p: string, content: string) =>
        fs.writeFileSync(this.resolveSafePath(config, p), content, 'utf8'),
      listDir: (p = '') => fs.readdirSync(this.resolveSafePath(config, p)),
      queryGraph: (q: string) => this.graphify.retrieveContext(q, 5, config.workspacePath).contextBlock,
      addMemory: (label: string, summary: string) =>
        this.graphify.addMemoryNode({ label, summary, workspace: config.workspacePath }).node,
      log: (...items: unknown[]) => logs.push(items.map(String).join(' ')),
    };

    const wrapped = `(async (args, ctx) => {\n${toolDef.code || 'return "No code defined";'}\n})`;
    const sandbox = {
      console: {
        log: (...items: unknown[]) => logs.push(items.map(String).join(' ')),
        error: (...items: unknown[]) => logs.push('[ERR] ' + items.map(String).join(' ')),
      },
      JSON,
      Math,
      Date,
      URL,
      URLSearchParams,
      RegExp,
      Array,
      Object,
      String,
      Number,
      Boolean,
      Promise,
    };

    const script = new vm.Script(wrapped, { filename: `${toolDef.name}.tool.js` });
    const fn = script.runInNewContext(sandbox, { timeout: 2000 }) as (
      a: Record<string, unknown>,
      c: typeof ctx
    ) => Promise<unknown>;

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let result: unknown;
    try {
      result = await Promise.race([
        fn(args, ctx),
        new Promise((_, reject) => {
          timeoutHandle = setTimeout(() => reject(new Error('Custom tool timed out (15s)')), 15000);
        }),
      ]);
    } finally {
      // Clear the race timer so every custom-tool call doesn't leave a pending 15s timer behind
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }

    // JSON.stringify(undefined) returns undefined (tool with no `return`) — never pass that on
    const outStr =
      typeof result === 'string'
        ? result
        : result === undefined
          ? '(custom tool returned no value)'
          : (JSON.stringify(result, null, 2) ?? String(result));
    return logs.length > 0 ? `[logs]\n${logs.join('\n')}\n\n[output]\n${outStr}` : outStr;
  }
}
