/**
 * The ordered "work chain" of an agent turn: thinking segments and tool calls in the order they
 * happened, so the chat can show Otto's reasoning and actions as one timeline.
 */
import type { ToolCallRecord } from './types';

export type AgentChainStep =
  | {
      kind: 'thinking';
      text: string;
      /** When this thinking segment started / stopped (ms since epoch). */
      startedAt?: number;
      endedAt?: number;
    }
  | { kind: 'tool'; id: string; startedAt?: number };

/** One entry in the agent's visible task list. */
export interface AgentTask {
  label: string;
  status: 'pending' | 'in_progress' | 'done';
}

/** Reads a task-list tool call's `items` (strings, {label, done}, or {label|content|step, status}). */
export function parseTaskItems(raw: unknown): AgentTask[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentTask[] = [];
  for (const it of raw) {
    if (typeof it === 'string') {
      if (it.trim()) out.push({ label: it.trim().slice(0, 140), status: 'pending' });
      continue;
    }
    if (!it || typeof it !== 'object') continue;
    const o = it as Record<string, unknown>;
    const label = String(o.label ?? o.content ?? o.step ?? o.task ?? o.title ?? '').trim();
    if (!label) continue;
    const st = String(o.status ?? '').toLowerCase().replace(/[\s-]+/g, '_');
    const status: AgentTask['status'] =
      o.done === true || st === 'done' || st === 'completed' || st === 'complete'
        ? 'done'
        : st === 'in_progress' || st === 'active' || st === 'doing' || st === 'working'
          ? 'in_progress'
          : 'pending';
    out.push({ label: label.slice(0, 140), status });
  }
  return out.slice(0, 20);
}

/** Adds streamed thinking text: extends the open thinking step or starts a new one. */
export function chainAddThinking(chain: AgentChainStep[], text: string, now = Date.now()): AgentChainStep[] {
  if (!text) return chain;
  const last = chain[chain.length - 1];
  if (last && last.kind === 'thinking' && last.endedAt === undefined) {
    return [...chain.slice(0, -1), { ...last, text: last.text + text }];
  }
  return [...chain, { kind: 'thinking', text, startedAt: now }];
}

/** Adds a tool call the first time it is seen (later status updates keep its place). */
export function chainAddTool(chain: AgentChainStep[], id: string, now = Date.now()): AgentChainStep[] {
  if (!id || chain.some((s) => s.kind === 'tool' && s.id === id)) return chain;
  return [...chainCloseThinking(chain, now), { kind: 'tool', id, startedAt: now }];
}

/** Text of the answer has come: the thinking before it is over, unless it is only blank lines. */
export function chainAddAnswer(chain: AgentChainStep[], text: string, now = Date.now()): AgentChainStep[] {
  return text.trim() ? chainCloseThinking(chain, now) : chain;
}

/** Marks the open thinking step finished. */
export function chainCloseThinking(chain: AgentChainStep[], now = Date.now()): AgentChainStep[] {
  const last = chain[chain.length - 1];
  if (last && last.kind === 'thinking' && last.endedAt === undefined) {
    return [...chain.slice(0, -1), { ...last, endedAt: now }];
  }
  return chain;
}

/**
 * A chain for messages saved before chains were recorded: all thinking first, then the tools.
 * Tool calls missing from a recorded chain are appended so none are lost.
 */
export function resolveChain(
  chain: AgentChainStep[] | undefined,
  thinking: string | undefined,
  toolCalls: ToolCallRecord[] | undefined
): AgentChainStep[] {
  const calls = toolCalls || [];
  if (chain && chain.length) {
    const seen = new Set(chain.filter((s) => s.kind === 'tool').map((s) => (s as { id: string }).id));
    return [...chain, ...calls.filter((c) => !seen.has(c.id)).map((c): AgentChainStep => ({ kind: 'tool', id: c.id }))];
  }
  const out: AgentChainStep[] = [];
  if (thinking && thinking.trim()) out.push({ kind: 'thinking', text: thinking });
  for (const c of calls) out.push({ kind: 'tool', id: c.id });
  return out;
}

export type ToolFamily = 'read' | 'edit' | 'run' | 'web' | 'search' | 'memory' | 'agent' | 'app' | 'other';

const FAMILY: Record<string, ToolFamily> = {
  read_file: 'read',
  multi_read_files: 'read',
  list_directory: 'read',
  file_outline: 'read',
  file_stat_tree: 'read',
  csv_inspect: 'read',
  repo_map: 'read',
  write_file: 'edit',
  edit_file: 'edit',
  propose_edit: 'edit',
  patch_json: 'edit',
  delete_file: 'edit',
  create_directory: 'edit',
  create_document: 'edit',
  run_shell: 'run',
  start_process: 'run',
  check_process: 'run',
  interact_process: 'run',
  stop_process: 'run',
  run_tests: 'run',
  run_diagnostics: 'run',
  process_list: 'run',
  port_inspector: 'run',
  git_status: 'run',
  git_diff: 'run',
  git_log: 'run',
  git_blame_lines: 'run',
  web_search: 'web',
  web_fetch: 'web',
  http_request: 'web',
  search_files: 'search',
  symbol_lookup: 'search',
  find_references: 'search',
  tool_search: 'search',
  regex_test: 'search',
  graph_query: 'memory',
  graph_add_memory: 'memory',
  memory_recall: 'memory',
  memory_update_core: 'memory',
  note_save: 'memory',
  note_search: 'memory',
  spawn_ottobot: 'agent',
  message_ottobot: 'agent',
  list_ottobots: 'agent',
  stop_ottobot: 'agent',
  report_to_lead: 'agent',
  send_agent_message: 'agent',
  message_board: 'agent',
  horizon_update_plan: 'agent',
  ask_user_question: 'agent',
  take_screenshot: 'app',
};

export function toolFamily(name: string): ToolFamily {
  if (FAMILY[name]) return FAMILY[name];
  if (/^(app|windows)_/.test(name)) return 'app';
  return 'other';
}

/** The one-line "what" of a tool call: the file, query, command or URL it worked on. */
export function toolSubject(tc: Pick<ToolCallRecord, 'name' | 'arguments'>): string {
  const a = tc.arguments || {};
  const str = (k: string) => (typeof a[k] === 'string' ? (a[k] as string) : '');
  if (tc.name === 'interact_process') {
    const acts = Array.isArray(a.actions)
      ? (a.actions as unknown[]).map((x) => String(x).trim()).filter(Boolean)
      : [];
    const win = str('window').trim();
    const preview = acts.slice(0, 3).join(' · ') + (acts.length > 3 ? ` (+${acts.length - 3})` : '');
    const out = [preview, win ? `[${win}]` : ''].filter(Boolean).join(' ') || str('id');
    return out.replace(/\s+/g, ' ').trim().slice(0, 140);
  }
  if (tc.name === 'check_process' || tc.name === 'stop_process') {
    const id = str('id').trim();
    const win = str('window').trim();
    const out = [id, win ? `"${win}"` : '', a.screenshot === true ? 'screenshot' : ''].filter(Boolean).join(' · ');
    return out.slice(0, 140);
  }
  if (tc.name === 'take_screenshot') {
    const scr = a.screen !== undefined && a.screen !== null && String(a.screen).trim() !== '' ? `screen ${String(a.screen).trim()}` : 'screen';
    return scr;
  }
  if (Array.isArray(a.paths)) return (a.paths as unknown[]).map(String).slice(0, 3).join(', ');
  const v =
    str('path') ||
    str('filePath') ||
    str('file') ||
    str('query') ||
    str('pattern') ||
    str('command') ||
    str('url') ||
    str('symbol') ||
    str('name') ||
    str('question') ||
    str('task') ||
    str('message');
  return v.replace(/\s+/g, ' ').trim().slice(0, 140);
}

const VERB: Record<ToolFamily, [string, string]> = {
  read: ['read', 'reads'],
  edit: ['edit', 'edits'],
  run: ['command', 'commands'],
  web: ['web lookup', 'web lookups'],
  search: ['search', 'searches'],
  memory: ['memory step', 'memory steps'],
  agent: ['agent step', 'agent steps'],
  app: ['app action', 'app actions'],
  other: ['tool call', 'tool calls'],
};

/** Short summary of a turn's work: "Thought 2x · 3 reads · 1 edit". */
export function summarizeChain(steps: AgentChainStep[], toolCalls: ToolCallRecord[]): string[] {
  const byId = new Map(toolCalls.map((t) => [t.id, t]));
  const thoughts = steps.filter((s) => s.kind === 'thinking').length;
  const counts = new Map<ToolFamily, number>();
  for (const s of steps) {
    if (s.kind !== 'tool') continue;
    const t = byId.get(s.id);
    if (!t) continue;
    const f = toolFamily(t.name);
    counts.set(f, (counts.get(f) || 0) + 1);
  }
  const parts: string[] = [];
  if (thoughts) parts.push(thoughts === 1 ? 'Thought' : `Thought ${thoughts}x`);
  for (const [f, n] of counts) parts.push(`${n} ${VERB[f][n === 1 ? 0 : 1]}`);
  return parts;
}

/** Parses web_search output ("1. Title\n   URL: ...\n   snippet") into results. */
export function parseSearchResults(text: string): { title: string; url: string; snippet: string }[] {
  const out: { title: string; url: string; snippet: string }[] = [];
  for (const block of (text || '').split(/\n\s*\n/)) {
    const m = /^\s*\d+\.\s+(.+)\n\s*URL:\s*(\S+)(?:\n\s*([\s\S]*))?$/.exec(block.trim());
    if (m) out.push({ title: m[1].trim(), url: m[2].trim(), snippet: (m[3] || '').replace(/\s+/g, ' ').trim() });
  }
  return out;
}
