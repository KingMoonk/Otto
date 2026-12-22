import { testOutcome } from '../../shared/testOutcome';
import type { AgentAwarenessEvent, SpiderEmotion, ToolCallRecord } from '../../shared/types';

/**
 * Ties Otto's spider to what the agent is actually doing: which file and line it is reading or
 * editing, when it runs commands or searches, and how each tool call turned out.
 */
export type SpiderWorkKind = 'read' | 'edit' | 'search' | 'shell' | 'web' | 'think';

export interface SpiderWorkFocus {
  kind: SpiderWorkKind;
  /** Workspace-relative path, when the work is about one file. */
  file?: string;
  line?: number;
  /** Short text for the visor (max ~40 chars). */
  caption: string;
}

const READ_TOOLS = new Set(['read_file', 'read_symbol', 'symbol_lookup', 'file_outline', 'multi_read_files', 'find_references', 'git_diff', 'git_blame_lines', 'git_log']);
const EDIT_TOOLS = new Set(['write_file', 'edit_file', 'replace_symbol', 'propose_edit', 'patch_json']);
const SEARCH_TOOLS = new Set(['search_files', 'repo_map', 'graph_query', 'list_directory', 'file_stat_tree', 'tool_search', 'memory_recall', 'note_search']);
const SHELL_TOOLS = new Set(['run_shell', 'run_tests', 'run_diagnostics', 'git_status', 'process_list', 'port_inspector']);
const WEB_TOOLS = new Set(['web_search', 'web_fetch', 'http_request']);

function baseName(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || p;
}

function clip(s: string, n = 40): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function pathArg(args: Record<string, unknown> | undefined): string | undefined {
  if (!args) return undefined;
  const v = args.path ?? args.file ?? args.filePath ?? args.relativePath;
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function lineArg(args: Record<string, unknown> | undefined): number | undefined {
  if (!args) return undefined;
  const v = Number(args.line ?? args.startLine ?? args.start_line);
  return Number.isFinite(v) && v > 0 ? Math.round(v) : undefined;
}

/** What the spider should be doing right now. Awareness (exact file/line) wins over the tool guess. */
export function describeWork(
  awareness: AgentAwarenessEvent | null | undefined,
  running: Pick<ToolCallRecord, 'name' | 'arguments' | 'status'> | null | undefined
): SpiderWorkFocus | null {
  if (awareness?.active && awareness.action !== 'idle') {
    const file = awareness.relativePath || awareness.filePath;
    const where = file ? `${baseName(file)}${awareness.startLine ? `:${awareness.startLine}` : ''}` : '';
    switch (awareness.action) {
      case 'editing':
      case 'proposing':
        return { kind: 'edit', file, line: awareness.startLine, caption: clip(`editing ${where || 'code'}`) };
      case 'reading':
        return { kind: 'read', file, line: awareness.startLine, caption: clip(`reading ${where || 'code'}`) };
      case 'searching':
      case 'indexing':
        return { kind: 'search', file, caption: clip(awareness.label || 'searching the project') };
      case 'thinking':
        return { kind: 'think', caption: 'thinking…' };
    }
  }
  if (!running || running.status !== 'running') return null;
  const name = running.name;
  const file = pathArg(running.arguments);
  const line = lineArg(running.arguments);
  const where = file ? `${baseName(file)}${line ? `:${line}` : ''}` : '';
  if (EDIT_TOOLS.has(name)) return { kind: 'edit', file, line, caption: clip(`editing ${where || 'code'}`) };
  if (READ_TOOLS.has(name)) return { kind: 'read', file, line, caption: clip(`reading ${where || 'code'}`) };
  if (SEARCH_TOOLS.has(name)) {
    const q = running.arguments?.query ?? running.arguments?.pattern;
    return { kind: 'search', caption: clip(typeof q === 'string' && q ? `searching "${q}"` : 'searching the project') };
  }
  if (SHELL_TOOLS.has(name)) {
    const cmd = running.arguments?.command;
    return {
      kind: 'shell',
      caption: clip(name === 'run_tests' ? 'running tests…' : typeof cmd === 'string' && cmd ? `$ ${cmd}` : 'running a command'),
    };
  }
  if (WEB_TOOLS.has(name)) return { kind: 'web', caption: 'searching the web…' };
  return { kind: 'think', caption: clip(name.replace(/_/g, ' ')) };
}

export interface SpiderWorkReaction {
  emotion: SpiderEmotion;
  caption: string;
  /** A little celebratory hop. */
  hop: boolean;
}

/** How the spider reacts when a tool call finishes. Null = nothing worth reacting to. */
export function reactToToolResult(rec: Pick<ToolCallRecord, 'name' | 'status' | 'result' | 'arguments'>): SpiderWorkReaction | null {
  const result = rec.result || '';
  const isTests = rec.name === 'run_tests' || (rec.name === 'run_shell' && /\b(test|vitest|jest|pytest|cargo test|go test)\b/i.test(String(rec.arguments?.command ?? '')));
  if (isTests && rec.status !== 'running') {
    const outcome = rec.status === 'error' ? 'failed' : testOutcome(result);
    if (outcome === 'failed') return { emotion: 'startled', caption: 'tests failing', hop: false };
    // Never celebrate a run that timed out or ran no tests.
    return outcome === 'passed' ? { emotion: 'happy', caption: 'tests pass ✓', hop: true } : null;
  }
  if (rec.status === 'error') {
    return { emotion: 'startled', caption: clip(`${rec.name.replace(/_/g, ' ')} failed`), hop: false };
  }
  if (rec.status === 'completed' && EDIT_TOOLS.has(rec.name) && rec.name !== 'propose_edit') {
    const file = pathArg(rec.arguments);
    return { emotion: 'smug', caption: clip(`saved ${file ? baseName(file) : 'file'}`), hop: false };
  }
  return null;
}

/** The newest tool call that is still running, if any. */
export function latestRunningTool<T extends Pick<ToolCallRecord, 'status'>>(calls: T[] | undefined): T | null {
  if (!calls) return null;
  for (let i = calls.length - 1; i >= 0; i--) if (calls[i].status === 'running') return calls[i];
  return null;
}
