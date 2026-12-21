import type { ActiveFileContext, AgentConfig } from '../shared/types';
import { estimateTokens } from './codebaseIndex';
import type { OllamaChatMessage, OllamaToolSchema } from './ollama';
import type { TraceMessage } from './traceRecorder';

export const READ_ONLY_GUIDE_TOOLS = new Set([
  'read_file',
  'read_symbol',
  'list_directory',
  'search_files',
  'repo_map',
  'symbol_lookup',
  'file_outline',
  'find_references',
  'multi_read_files',
  'file_stat_tree',
  'graph_query',
  'graph_add_memory',
  'git_status',
  'git_diff',
  'git_log',
  'git_blame_lines',
  'run_diagnostics',
  'port_inspector',
  'process_list',
  'env_inspect',
  'csv_inspect',
  'regex_test',
  'hash_encode',
  'memory_recall',
  'memory_update_core',
  'system_info',
  'calculate',
  'note_search',
  'note_save',
  'rename_assistant',
  'tool_search',
  'ask_user_question',
  'app_switch_mode',
  'app_set_agent_mode',
  'app_set_theme',
  'app_set_model',
  'app_open_panel',
  'app_open_file',
  'spider_choreograph',
  'set_timer',
  'list_timers',
  'cancel_timer',
  'render_visual_chart',
  'map_geocode',
  'send_notification',
  'take_screenshot',
  'spawn_ottobot',
  'message_ottobot',
  'list_ottobots',
  'wait_for_ottobots',
  'stop_ottobot',
  'rsi_inspect',
  'rsi_propose_upgrade',
  'rsi_run_macro',
  'horizon_update_plan',
]);

/** Tools that coordinate Ottobots and boards: steps spent on them earn the step-limit extension. */
export const AGENT_COORDINATION_TOOLS = new Set([
  'spawn_ottobot',
  'message_ottobot',
  'stop_ottobot',
  'send_agent_message',
  'message_board',
]);

export const PAIR_DIFF_TOOLS = new Set([...READ_ONLY_GUIDE_TOOLS, 'propose_edit', 'write_file']);

/** Tools that change workspace files; a successful one bumps the anti-loop mutation epoch. */
export const FILE_MUTATING_TOOLS = new Set([
  'replace_symbol',
  'edit_file',
  'write_file',
  'patch_json',
  'delete_file',
  'create_directory',
  'create_document',
]);

/**
 * Tools whose answer changes with time (they wait for or report on work running elsewhere), so the
 * same call again is not a loop. Still capped, for a model that polls forever.
 */
export const POLLING_TOOLS = new Set(['wait_for_ottobots', 'list_ottobots', 'check_process', 'process_list']);
export const POLLING_REPEAT_LIMIT = 8;

/** JSON.stringify with sorted object keys so `{a,b}` and `{b,a}` produce the same loop signature. */
export function stableStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  const norm = (v: unknown): unknown => {
    if (!v || typeof v !== 'object') return v;
    if (seen.has(v as object)) return '[circular]';
    seen.add(v as object);
    if (Array.isArray(v)) return v.map(norm);
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      out[k] = norm((v as Record<string, unknown>)[k]);
    }
    return out;
  };
  return JSON.stringify(norm(value)) ?? '';
}

/** Rough token count of a message list (content + serialized tool-call args). */
export function estimateMessagesTokens(messages: OllamaChatMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += estimateTokens(m.content || '') + 4;
    if (m.images && m.images.length > 0) total += 1200 * m.images.length;
    if (m.tool_calls && m.tool_calls.length > 0) {
      total += estimateTokens(JSON.stringify(m.tool_calls));
    }
  }
  return total;
}

/** Removes <tool_call>/<function_call> blocks (already executed) from user-visible reply text. */
export function stripToolCallMarkup(text: string): string {
  return text
    .replace(/<(tool_call|function_call)>[\s\S]*?<\/\1>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The note the model sees when the user steers mid-turn. It decides how the message fits; the
 * cases can combine (e.g. answer a side question AND change the in-flight work).
 */
export function buildSteerMessage(steers: string[]): string {
  const body = steers.length === 1 ? steers[0] : steers.map((s, i) => `${i + 1}. ${s}`).join('\n');
  return [
    '[USER STEER: sent while you were working on the task above]',
    body,
    '',
    'Work out what this message asks for, then do all of it that applies, in this order:',
    '1. If it asks a side question, answer it first, in a line or two.',
    '2. If it adds to, narrows or corrects the task, update your plan, keep the work already done that still fits, and continue from where you are. Do not redo finished steps.',
    '3. If it clearly replaces the task, drop the old plan and do the new one. Mention in one line what you stopped.',
    'Any of these can combine. If it only says to stop, stop and summarise where things stand. Do not quote this note.',
  ].join('\n');
}

/**
 * Extracts real call -> result -> answer trajectories for fine-tuning traces, excluding harness nudges.
 */
export function buildTraceTrajectory(
  turnMessages: OllamaChatMessage[],
  schemas: OllamaToolSchema[]
): { trajectory?: TraceMessage[]; tools?: unknown[] } {
  const trajectory: TraceMessage[] = [];
  const used = new Set<string>();
  for (const m of turnMessages) {
    if (m.role === 'assistant' && m.tool_calls && m.tool_calls.length > 0) {
      trajectory.push({
        role: 'assistant',
        content: m.content || '',
        tool_calls: m.tool_calls.map((c) => {
          used.add(c.function.name);
          let args: Record<string, unknown> = {};
          if (typeof c.function.arguments === 'string') {
            try {
              args = JSON.parse(c.function.arguments) as Record<string, unknown>;
            } catch {
              args = { raw: c.function.arguments };
            }
          } else if (c.function.arguments) {
            args = c.function.arguments;
          }
          return { type: 'function' as const, function: { name: c.function.name, arguments: args } };
        }),
      });
    } else if (m.role === 'tool' && trajectory.length > 0) {
      trajectory.push({ role: 'tool', content: m.content || '' });
    }
  }
  if (trajectory.length === 0) return {};
  const tools = schemas.filter((t) => used.has(t.function?.name));
  return { trajectory, tools: tools.length > 0 ? tools : undefined };
}

/** Dual-model routing selector (fast vs smart local model when enabled). */
export function chooseTurnModel(config: AgentConfig, userPrompt: string, isVoice: boolean): string {
  if (!config.intelligence.dualModelRouting) return config.activeModel;
  const lower = userPrompt.toLowerCase();
  const needsSmart =
    !isVoice &&
    (userPrompt.length > 140 ||
      /(code|refactor|debug|architect|build|create|tool|script|analyze|fix|implement|explain|diff|trace)/i.test(
        lower
      ));
  return needsSmart
    ? config.intelligence.smartModel || config.activeModel
    : config.intelligence.fastModel || config.activeModel;
}

/** Formats the active editor file (and selection window if any) within a token budget. */
export function formatActiveFileContext(activeFile: ActiveFileContext, maxTokens: number): string {
  const lines = activeFile.content.split(/\r?\n/);
  const maxChars = Math.max(1200, Math.round(maxTokens * 3.5));

  if (activeFile.selection && activeFile.selection.text.trim()) {
    const selStart = Math.max(1, activeFile.selection.startLine);
    const selEnd = Math.min(lines.length, activeFile.selection.endLine);
    const ctxStart = Math.max(1, selStart - 25);
    const ctxEnd = Math.min(lines.length, selEnd + 25);
    const numbered = lines
      .slice(ctxStart - 1, ctxEnd)
      .map((l, i) => `${ctxStart + i}${ctxStart + i >= selStart && ctxStart + i <= selEnd ? '*' : ' '}: ${l}`)
      .join('\n')
      .slice(0, maxChars);

    return `[ACTIVE FILE IN CODE CANVAS: ${activeFile.relativePath} (${activeFile.language}, ${lines.length} lines)]\nUser selected lines ${selStart}-${selEnd} (marked with *):\n\`\`\`${activeFile.language}\n${numbered}\n\`\`\``;
  }

  const numbered = lines
    .slice(0, 220)
    .map((l, i) => `${i + 1}: ${l}`)
    .join('\n')
    .slice(0, maxChars);
  const truncatedNote =
    lines.length > 220 || numbered.length >= maxChars
      ? `\n...(file truncated to fit token budget — use read_file with startLine/endLine for other sections)`
      : '';

  return `[ACTIVE FILE IN CODE CANVAS: ${activeFile.relativePath} (${activeFile.language}, ${lines.length} lines)]\n\`\`\`${activeFile.language}\n${numbered}\n\`\`\`${truncatedNote}`;
}

/** Fallback extractor for models that emit `<tool_call>` tags or fenced/bare JSON instead of native tool_calls. */
export function extractFallbackToolCalls(
  text: string,
  validToolNames: Set<string>
): { name: string; arguments: Record<string, unknown> }[] {
  const found: { name: string; arguments: Record<string, unknown> }[] = [];
  const patterns = [
    /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi,
    /```(?:json|tool_call)?\s*(\{[\s\S]*?"name"\s*:\s*"[^"]+"[\s\S]*?\})\s*```/gi,
  ];
  const tryPush = (rawJson: string) => {
    try {
      const parsed = JSON.parse(rawJson) as {
        name?: string;
        arguments?: Record<string, unknown> | string;
        args?: Record<string, unknown> | string;
        parameters?: Record<string, unknown> | string;
      };
      if (parsed.name && validToolNames.has(parsed.name)) {
        let rawArgs = parsed.arguments ?? parsed.args ?? parsed.parameters ?? {};
        if (typeof rawArgs === 'string') {
          try {
            rawArgs = JSON.parse(rawArgs) as Record<string, unknown>;
          } catch {
            rawArgs = {};
          }
        }
        found.push({
          name: parsed.name,
          arguments: (rawArgs && typeof rawArgs === 'object' ? rawArgs : {}) as Record<string, unknown>,
        });
      }
    } catch {
      // ignore invalid JSON block
    }
  };

  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      tryPush(m[1]);
    }
  }

  if (found.length === 0) {
    const trimmed = text.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}') && trimmed.includes('"name"')) {
      tryPush(trimmed);
    }
  }

  return found;
}

/** Up to two tool names closest to a misspelled one (edit distance, plus shared-word bonus). */
export function closestToolNames(name: string, known: string[]): string[] {
  const a = name.toLowerCase();
  const dist = (x: string, y: string) => {
    const row = Array.from({ length: y.length + 1 }, (_, j) => j);
    for (let i = 1; i <= x.length; i++) {
      let prev = row[0];
      row[0] = i;
      for (let j = 1; j <= y.length; j++) {
        const tmp = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (x[i - 1] === y[j - 1] ? 0 : 1));
        prev = tmp;
      }
    }
    return row[y.length];
  };
  const words = new Set(a.split(/[_\-.]+/).filter(Boolean));
  return known
    .map((k) => {
      const shared = k.toLowerCase().split(/[_\-.]+/).filter((w) => words.has(w)).length;
      return { k, score: dist(a, k.toLowerCase()) - shared * 2 };
    })
    .filter((x) => x.score <= Math.max(3, Math.floor(a.length / 2)))
    .sort((x, y) => x.score - y.score)
    .slice(0, 2)
    .map((x) => x.k);
}
