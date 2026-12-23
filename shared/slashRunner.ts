import type {
  AgentConfig,
  AgentStrideMode,
  AppViewMode,
  ChatMessage,
  CheckpointRecord,
  ContextBudgetBreakdown,
  KnowledgeGraph,
  MemoryState,
} from './types';
import { MASCOTS, OTTO_MASCOT, findMascot, pickMascot } from './mascots';
import { findSlash, parseAutoCompactArg, slashHelpText, type SlashScope } from './slashCommands';
import { parseGoalArgs, type GoalCommand } from './goal';

/** What the slash runner needs from the main process: IPC in the app, direct calls in the CLI. */
export interface SlashApi {
  indexWorkspace: () => Promise<KnowledgeGraph>;
  queryGraph: (query: string, topK?: number) => Promise<unknown>;
  getGraph: () => Promise<KnowledgeGraph>;
  slashCommand: (input: string) => Promise<{ handled: boolean; output: string; action?: string; payload?: Record<string, unknown> } | null | undefined>;
  ollamaPull: (model: string) => Promise<unknown>;
  memoryCompactNow: (history: ChatMessage[], opts?: { sessionId?: string; focus?: string }) => Promise<unknown>;
}

/** What a chat surface (Chat panel or Code mode's chat) gives the slash runner to act on. */
export interface SlashHost {
  scope: Exclude<SlashScope, 'shell'>;
  api: SlashApi;
  config: AgentConfig | null;
  updateConfig: (updater: (prev: AgentConfig) => AgentConfig) => Promise<void>;
  sessionId: string;
  messages: ChatMessage[];
  lastBudget: ContextBudgetBreakdown | null;
  memoryState: MemoryState | null;
  checkpoints: CheckpointRecord[];
  newChat: () => void | Promise<void>;
  clearChat: () => void;
  stop: () => void | Promise<void>;
  /** Sends a normal prompt to the agent, optionally in a given Stride mode. */
  send: (prompt: string, stride?: AgentStrideMode) => void;
  setViewMode: (mode: AppViewMode) => void;
  openSettings: () => void;
  restoreCheckpoint: (id: string) => Promise<{ ok: boolean; restoredPaths: string[]; error?: string }>;
  /** Runs `/btw` and `/spider` the way the surface already does. */
  sideChat?: (question: string) => void;
  spider?: (args: string) => boolean;
  /** `/goal`: set, show, stop or resume the goal Otto keeps working on; returns the note to show. */
  goal?: (cmd: GoalCommand) => string;
  /** Saves or copies the chat as Markdown; returns the note to show. Default: the clipboard. */
  exportMarkdown?: (md: string) => Promise<string>;
}

export interface SlashResult {
  /** False: not a command here, send the text to the agent as typed. */
  handled: boolean;
  /** Text to show as a note in the chat. */
  output?: string;
}

const pct = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : '–');

function contextReport(host: SlashHost): string {
  const b = host.lastBudget;
  const auto = host.config?.intelligence.autoContextCompress !== false;
  const share = host.config?.intelligence.autoCompactPercent ?? 28;
  const lines: string[] = [];
  if (!b) {
    lines.push('No turn has run in this session yet, so there is nothing measured. Send a message, then try /context again.');
  } else {
    const rows: [string, number][] = [
      ['System prompt', b.system],
      ['Tool definitions', b.tools ?? 0],
      ['Core memory + summary', b.coreMemory],
      ['Repo map', b.repoMap],
      ['Open file + code context', b.activeFile],
      ['Recalled memories', b.retrievedMemory],
      ['Chat history + your message', b.history],
    ];
    const w = 30;
    lines.push(`Context: ~${b.total.toLocaleString()} of ${b.maxBudget.toLocaleString()} tokens (${pct(b.total, b.maxBudget)})`);
    const bar = Math.round(Math.min(1, b.total / Math.max(1, b.maxBudget)) * 30);
    lines.push(`[${'█'.repeat(bar)}${'░'.repeat(30 - bar)}]`);
    lines.push('');
    for (const [label, n] of rows) lines.push(`${label.padEnd(w)} ${String(n.toLocaleString()).padStart(7)}  ${pct(n, b.maxBudget).padStart(4)}`);
    if (b.activeToolCount !== undefined) {
      lines.push('');
      const extraBits: string[] = [];
      if (b.deniedToolCount && b.deniedToolCount > 0) extraBits.push(`${b.deniedToolCount} denied/hidden`);
      if (b.toolsCompactedForSmallModel) extraBits.push('compact ≤4B schemas active');
      lines.push(
        `Tools: ${b.activeToolCount} loaded, ${b.deferredToolCount ?? 0} available on demand${
          extraBits.length ? ` (${extraBits.join(', ')})` : ''
        }`
      );
      if (b.activeToolNames && b.activeToolNames.length > 0) {
        lines.push(`  Active: ${b.activeToolNames.join(', ')}`);
      }
    }
    if (b.loadedGuides && b.loadedGuides.length > 0) {
      lines.push(`Guides: ${b.loadedGuides.join(', ')}`);
    }
    if (b.graphNodes && b.graphNodes.length > 0) {
      lines.push(`Graph nodes: ${b.graphNodes.join(', ')}`);
    }
    const modeBits: string[] = [];
    if (b.effectiveStride) modeBits.push(`Stride: ${b.effectiveStride}`);
    if (b.kvCacheStablePrefix !== undefined) {
      modeBits.push(`KV prefix cache: ${b.kvCacheStablePrefix ? 'stable' : 'volatile'}`);
    }
    if (b.repoMapSkippedForSmallModel) modeBits.push('RepoMap skipped (≤4.5B model — call repo_map on demand)');
    if (modeBits.length > 0) lines.push(modeBits.join(' · '));
    if (b.tokensPerSec || b.prefillTokensPerSec || (b.loadDurationMs && b.loadDurationMs > 200)) {
      const perfBits: string[] = [];
      if (b.tokensPerSec) perfBits.push(`gen ${b.tokensPerSec} tok/s`);
      if (b.prefillTokensPerSec) perfBits.push(`prefill ${b.prefillTokensPerSec} tok/s`);
      if (b.loadDurationMs && b.loadDurationMs > 200) perfBits.push(`load ${(b.loadDurationMs / 1000).toFixed(2)}s`);
      lines.push(`Speed: ${perfBits.join(' · ')}`);
    }
  }
  lines.push('');
  lines.push(`Auto-compact: ${auto ? `on (history may use ${share}% of the context)` : 'off'}${b ? `, ${b.compactedTurns} message(s) summarized in this chat` : ''}`);
  lines.push('Tips: /compact [what to keep] summarizes now · /autocompact 40% gives history more room · /ctx 16k raises the window');
  return lines.join('\n');
}

/**
 * Runs a slash command typed into a chat surface. Commands the main process owns (model,
 * safety, graph...) go through IPC; anything that isn't a known command returns handled:false
 * so it reaches the agent unchanged.
 */
export async function runSlash(input: string, host: SlashHost): Promise<SlashResult> {
  const hit = findSlash(input, host.scope);
  if (!hit) return { handled: false };
  const { def, args } = hit;
  const api = host.api;

  if (def.name === 'graph') {
    const [sub, ...rest] = args.split(/\s+/);
    if (sub === 'rebuild') {
      const g = await api.indexWorkspace();
      return { handled: true, output: `Knowledge graph rebuilt: ${g.nodes.length} nodes, ${g.edges.length} links.` };
    }
    if (sub === 'search' && rest.length) {
      const r = (await api.queryGraph(rest.join(' '), 6)) as { contextBlock?: string };
      return { handled: true, output: r?.contextBlock || 'No matches in the knowledge graph.' };
    }
    const g = await api.getGraph();
    const byType = new Map<string, number>();
    for (const n of g.nodes) byType.set(n.type, (byType.get(n.type) || 0) + 1);
    return {
      handled: true,
      output: [`Knowledge graph: ${g.nodes.length} nodes, ${g.edges.length} links`, ...[...byType].map(([t, n]) => `  ${t}: ${n}`), '', 'Use /graph rebuild or /graph search <words>.'].join('\n'),
    };
  }

  if (def.main) {
    const res = await api.slashCommand(input.trim());
    if (!res?.handled) return { handled: false };
    if (res.action === 'pull_model' && res.payload?.model) void api.ollamaPull(String(res.payload.model)).catch(() => {});
    return { handled: true, output: res.output || 'Done.' };
  }

  switch (def.name) {
    case 'help':
      return { handled: true, output: `Slash commands\n\n${slashHelpText(host.scope)}` };

    case 'new':
      await host.newChat();
      return { handled: true };

    case 'clear':
      host.clearChat();
      return { handled: true };

    case 'stop':
      await host.stop();
      return { handled: true, output: 'Stopped.' };

    case 'goal':
      if (!host.goal) return { handled: true, output: '/goal works in a chat with Otto.' };
      return { handled: true, output: host.goal(parseGoalArgs(args)) };

    case 'btw':
      if (!host.sideChat) return { handled: false };
      host.sideChat(args);
      return { handled: true };

    case 'spider':
      if (!host.spider) return { handled: false };
      return { handled: host.spider(args) };

    case 'companion': {
      const now = findMascot(host.config?.mascot ?? 'otto') ?? OTTO_MASCOT;
      const list = `Pick one with /companion <name>:\n${MASCOTS.map((m) => `• ${m.name} (${m.kind}): ${m.habit}`).join('\n')}`;
      const a = args.trim().toLowerCase();
      if (!a) return { handled: true, output: `${now.name} (${now.kind}) keeps you company. ${list}` };
      if (a === 'on' || a === 'off') {
        await host.updateConfig((c) => ({ ...c, spiderEnabled: a === 'on' }));
        return { handled: true, output: a === 'on' ? `${now.name} is back.` : `${now.name} went home. /companion on brings them back.` };
      }
      const next = findMascot(a);
      if (!next) return { handled: true, output: `No companion called "${args.trim()}". ${list}` };
      await host.updateConfig((c) => pickMascot(c, next.id));
      return { handled: true, output: `${next.name} (${next.kind}) is here. ${next.habit}.` };
    }

    case 'context':
      return { handled: true, output: contextReport(host) };

    case 'compact': {
      const convo = host.messages.filter((m) => m.role === 'user' || m.role === 'assistant');
      if (convo.length < 3) return { handled: true, output: 'Nothing to compact yet: this chat is still short.' };
      const res = await api.memoryCompactNow(convo, { sessionId: host.sessionId, focus: args || undefined });
      const n = (res as { compactedNow?: number })?.compactedNow ?? 0;
      return {
        handled: true,
        output: n > 0
          ? `Summarized ${n} older message(s)${args ? `, keeping: ${args}` : ''}. The agent now sees the summary plus the latest messages.`
          : 'Nothing new to summarize since the last compact.',
      };
    }

    case 'autocompact': {
      const p = parseAutoCompactArg(args);
      if (p.error) return { handled: true, output: p.error };
      if (p.enabled === undefined) {
        const on = host.config?.intelligence.autoContextCompress !== false;
        return {
          handled: true,
          output: `Auto-compact is ${on ? 'on' : 'off'} (history may use ${host.config?.intelligence.autoCompactPercent ?? 28}% of the context). Use /autocompact on, off, or 10-70%.`,
        };
      }
      await host.updateConfig((c) => ({
        ...c,
        intelligence: {
          ...c.intelligence,
          autoContextCompress: p.enabled!,
          ...(p.percent !== undefined ? { autoCompactPercent: p.percent } : {}),
        },
      }));
      return {
        handled: true,
        output: p.enabled
          ? `Auto-compact on${p.percent !== undefined ? `: history may use ${p.percent}% of the context before older messages are summarized` : ''}.`
          : 'Auto-compact off. Long chats may push older messages out of the context; use /compact to summarize by hand.',
      };
    }

    case 'thinking': {
      const a = args.toLowerCase();
      const next = a === 'on' ? true : a === 'off' ? false : !host.config?.enableThinking;
      await host.updateConfig((c) => ({ ...c, enableThinking: next }));
      return { handled: true, output: `Thinking ${next ? 'on' : 'off'}.` };
    }

    case 'memory': {
      const st = host.memoryState;
      if (!st) return { handled: true, output: 'Memory is not loaded yet.' };
      const core = st.coreBlocks.filter((b) => b.content.trim()).map((b) => `• ${b.label}: ${b.content.trim()}`);
      return {
        handled: true,
        output: [
          core.length ? 'Core memory' : 'Core memory is empty.',
          ...core,
          '',
          `${st.episodes.length} saved memories for this workspace. Ask "remember ..." to add one.`,
        ].join('\n'),
      };
    }

    case 'tasks': {
      const last = [...host.messages].reverse().find((m) => m.role === 'assistant' && m.tasks && m.tasks.length);
      if (!last?.tasks) return { handled: true, output: 'No task list in this chat yet.' };
      const mark = { done: '[x]', in_progress: '[~]', pending: '[ ]' } as const;
      return { handled: true, output: last.tasks.map((t) => `${mark[t.status]} ${t.label}`).join('\n') };
    }

    case 'undo': {
      const cp = host.checkpoints[0];
      if (!cp) return { handled: true, output: 'No edit checkpoints to restore.' };
      const res = await host.restoreCheckpoint(cp.id);
      return {
        handled: true,
        output: res.ok
          ? `Restored ${res.restoredPaths.length} file(s) from before "${cp.label}".`
          : `Couldn't restore: ${res.error || 'unknown error'}`,
      };
    }

    case 'export': {
      const md = host.messages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .map((m) => `**${m.role === 'user' ? 'You' : 'Otto'}:**\n\n${m.content}`)
        .join('\n\n---\n\n');
      if (host.exportMarkdown) return { handled: true, output: await host.exportMarkdown(md) };
      try {
        await navigator.clipboard.writeText(md);
        return { handled: true, output: `Copied ${host.messages.length} messages as Markdown.` };
      } catch {
        return { handled: true, output: "Couldn't reach the clipboard." };
      }
    }

    case 'plan':
    case 'ask':
    case 'sprint':
    case 'instinct': {
      const stride = def.name as AgentStrideMode;
      if (args) {
        host.send(args, stride);
        return { handled: true };
      }
      await host.updateConfig((c) => ({ ...c, strideMode: stride }));
      return { handled: true, output: `Stride mode: ${stride[0].toUpperCase()}${stride.slice(1)}.` };
    }

    case 'init':
      host.send(
        'Explore this project (repo_map, list_directory, read the main config and entry files), then write an AGENTS.md at the workspace root for future agent sessions: what the project is, how to install, run, test and build it, the folder layout, code conventions you can see, and gotchas. Keep it under 80 lines and only include facts you verified in the files.',
        'sprint'
      );
      return { handled: true };

    case 'mode': {
      const m = args.toLowerCase();
      if (m !== 'chat' && m !== 'code') return { handled: true, output: 'Use /mode chat or /mode code.' };
      host.setViewMode(m);
      return { handled: true };
    }

    case 'settings':
      host.openSettings();
      return { handled: true };

    case 'status': {
      const c = host.config;
      if (!c) return { handled: true, output: 'Config not loaded yet.' };
      return {
        handled: true,
        output: [
          `Model:      ${c.activeModel || '(none)'}`,
          `Context:    ${c.numCtx.toLocaleString()} tokens${host.lastBudget ? ` (last turn used ~${host.lastBudget.total.toLocaleString()})` : ''}`,
          `Stride:     ${c.strideMode || 'instinct'}`,
          `Thinking:   ${c.enableThinking ? 'on' : 'off'}`,
          `Compact:    ${c.intelligence.autoContextCompress !== false ? `auto at ${c.intelligence.autoCompactPercent ?? 28}%` : 'manual'}`,
          `Safety:     ${c.safety.preset}${c.safety.sandboxToWorkspace ? ' (sandboxed)' : ''}`,
          `Workspace:  ${c.workspacePath || '(none)'}`,
        ].join('\n'),
      };
    }

    default:
      return { handled: false };
  }
}
