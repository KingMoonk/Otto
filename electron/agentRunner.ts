import { resolveSampling } from '../shared/modelProfiles';
import { withTextToolProtocol } from './textToolProtocol';
import { asksPermissionToProceed, isDirectBuildRequest, buildLostCallNudge, buildPromiseNudge, buildRelaunchNudge, relaunchExample, endsWithUnkeptPromise, looksLikeLostToolCall, nextLaunchState, type LaunchState, repeatsEarlierStep, endsNamingOwnTool } from './promiseNudge';
import { formatEnvBlock, probeEnv } from './envProbe';
import {
  buildFeatureTestNudge,
  countActionKinds,
  extractFeatureChecks,
  untestedFeatures,
  untestedNote,
  describeNeeds,
  observedFailure,
  buildObservedFailureNudge,
  type ActionKind,
} from './featureChecks';
import { parseInputActions } from './windowInput';
import { canonicalToolName } from '../shared/defaults';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ActiveFileContext,
  AgentAwarenessEvent,
  AgentStrideMode,
  AgentConfig,
  AgentToolDef,
  ChatImageAttachment,
  ChatMessage,
  CodeCopilotMode,
  ContextBudgetBreakdown,
  RsiTaskClass,
  ToolCallRecord,
} from '../shared/types';
import {
  modelsMatch,
  OllamaClient,
  type OllamaChatMessage,
  type OllamaToolSchema,
} from './ollama';
import type { DiagnosticLogger } from './logger';
import { GraphifyEngine } from './graphify';
import { ToolEngine } from './toolEngine';
import { CodebaseIndexEngine, estimateTokens } from './codebaseIndex';
import { HierarchicalMemoryEngine } from './memoryEngine';
import { ProjectRunner } from './projectRunner';
import { DiagnosticsEngine } from './diagnosticsEngine';
import type { HooksEngine } from './hooksEngine';
import { buildNestedGuides, buildRootGuide } from './projectGuide';
import { CloudFallbackClient } from './cloudClient';
import { SecretsStore } from './secrets';
import type { RabbitManager } from './rabbitManager';
import { buildCompressedToolBundle, rankToolsForQuery } from './toolSchemaRouter';
import { WINDOWS_CONTROL_TOOL_NAMES } from './windowsControl';
import type { ReflexionEngine } from './reflexionEngine';
import type { TraceMessage, TraceRecorder } from './traceRecorder';
import {
  hashAndPreviewArgs,
  normalizeErrorTemplate,
  RsiJournal,
  SHARED_LEARNED_BUDGET_TOKENS,
} from './rsiJournal';
import { classifyTaskClass, HarnessRsiEngine } from './harnessRsi';
import {
  extractFallbackToolCallsRobust,
  repairToolCallArguments,
  salvageToolCalls,
} from './toolCallRepair';
import { ageOldToolResultsInMessages, foldOldToolCallArgs, HorizonLedger } from './horizonLedger';
import { buildAstPrefetchBlock } from './astPrefetch';
import { describeToolStatus, shortModelName } from '../shared/liveStatus';
import { changedSince, checkWebPages, isCodeFile, isTestCommand, isTestFile } from './finishChecks';
import { compressToolOutput } from './toolOutputCompressor';
import { CODE_CAPTURE_GUIDE, captureCodeBlocks, isCreateIntent } from './codeCapture';
import { chainAddThinking, chainAddTool, chainCloseThinking, type AgentChainStep, parseTaskItems, type AgentTask } from '../shared/agentChain';
import {
  buildCodeDumpRejectionMessage,
  detectStreamingCodeDump,
  detectSubstantialCodeDumpInChat,
  shouldEnforceRealFileEdits,
} from './codeDumpGuard';

export interface AgentStreamCallbacks {
  onToken: (token: string) => void;
  onThinking: (chunk: string) => void;
  onToolUpdate: (record: ToolCallRecord) => void;
  onGraphContext: (nodeLabels: string[]) => void;
  onStatus: (status: string) => void;
  onResetStream?: (reason: string) => void;
  onBudget?: (budget: ContextBudgetBreakdown) => void;
  onAwareness?: (ev: AgentAwarenessEvent) => void;
  onRsiRuleHelped?: (info: { ruleIds: string[]; template: string }) => void;
  /** The agent's task list changed. */
  onTasks?: (tasks: AgentTask[]) => void;
}

const READ_ONLY_GUIDE_TOOLS = new Set([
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
const AGENT_COORDINATION_TOOLS = new Set(['spawn_ottobot', 'message_ottobot', 'stop_ottobot', 'send_agent_message', 'message_board']);

const PAIR_DIFF_TOOLS = new Set([...READ_ONLY_GUIDE_TOOLS, 'propose_edit', 'write_file']);

/**
 * SimpleAgent State-of-the-Art Local Ollama Harness:
 * Engineered specifically to modulate & amplify 4B-9B local models on 8GB VRAM (RTX 4060):
 *  1. Frontier PageRank-Compressed RepoMap (bird's-eye codebase skeleton in ~700-1000 tokens)
 *  2. 4-Tier Hierarchical Memory (Pinned Core + Auto Rolling Compaction + Episodic Recall + Graphify)
 *  3. Copilot Mode Scoping:
 *       - `guide`: Read-only senior code navigator citing exact `file:line` (never one-shots)
 *       - `pair`: Surgical diff proposals via `propose_edit` with visual review in Code Canvas
 *       - `agent`: OpenCode+ Plan -> Read -> Surgical Edit -> Verify loop
 *  4. Active File + Cursor Selection Windowing (never overflows KV cache on large files)
 *  5. Anti-Loop / Stall Detector + JSON/XML Tool-Call Self-Healing
 *  6. Live Token Budget Telemetry emitted on every turn
 */
/** Pure read-only tools safe to execute concurrently when a model batches multiple calls in one step. */
const PARALLEL_SAFE_READ_TOOLS = new Set([
  'read_file',
  'multi_read_files',
  'list_directory',
  'search_files',
  'repo_map',
  'symbol_lookup',
  'file_outline',
  'find_references',
  'file_stat_tree',
  'git_status',
  'git_diff',
  'git_log',
  'git_blame_lines',
  'graph_query',
  'memory_recall',
  'web_search',
  'web_fetch',
]);

/** Tools that change workspace files; a successful one bumps the anti-loop mutation epoch. */
const FILE_MUTATING_TOOLS = new Set([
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
 * same call again is not a loop: the lead polling `wait_for_ottobots` was blocked on its second call
 * and burned its whole step budget getting the guard's note back. Still capped, for a model that
 * polls forever.
 */
export const POLLING_TOOLS = new Set(['wait_for_ottobots', 'list_ottobots', 'check_process', 'process_list']);
const POLLING_REPEAT_LIMIT = 8;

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
    // A window screenshot costs a vision model roughly a thousand tokens or more.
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

export class AgentRunner {
  private activeAbort: AbortController | null = null;
  // Live steering: messages the user sends while a turn runs are fed into that same turn.
  private steerQueue: string[] = [];
  private steerStepAbort: AbortController | null = null;
  private steerInterrupt = false;
  private rabbitManager?: RabbitManager;
  private reflexion?: ReflexionEngine;
  private traceRecorder?: TraceRecorder;
  private rsiJournal?: RsiJournal;
  private harnessRsi?: HarnessRsiEngine;

  setRabbitManager(rm: RabbitManager): void {
    this.rabbitManager = rm;
  }

  private hooks?: HooksEngine;
  setHooksEngine(h: HooksEngine): void {
    this.hooks = h;
  }

  setReflexionEngine(rx: ReflexionEngine): void {
    this.reflexion = rx;
  }

  setTraceRecorder(tr: TraceRecorder): void {
    this.traceRecorder = tr;
  }

  setRsiEngines(journal: RsiJournal, harnessRsi: HarnessRsiEngine): void {
    this.rsiJournal = journal;
    this.harnessRsi = harnessRsi;
  }

  private async pickStuckEscalationModel(
    config: AgentConfig,
    currentModel: string,
    taskClass?: RsiTaskClass
  ): Promise<string | null> {
    if (config.intelligence.stuckStepEscalation === false) return null;
    try {
      const st = await this.ollama.getStatus(config.ollamaBaseUrl);
      if (!st.online || st.installedModels.length < 2) return null;
      const nonEmbed = st.installedModels.filter(
        (m) => !/embed/i.test(m.name) && !modelsMatch(m.name, currentModel)
      );
      if (nonEmbed.length === 0) return null;
      const explicit = config.intelligence.escalationModel?.trim();
      if (explicit) {
        const hit = nonEmbed.find((m) => modelsMatch(m.name, explicit));
        if (hit) return hit.name;
      }
      // Consult RSI Model Capability Matrix first if we have empirical scores for this task class
      if (
        taskClass &&
        config.intelligence.rsiSelfTuningEnabled !== false &&
        this.harnessRsi
      ) {
        const recommended = this.harnessRsi.recommendModelForTask(
          config.workspacePath,
          taskClass,
          nonEmbed.map((m) => m.name)
        );
        if (recommended && recommended.avgScore >= 0.65) {
          return recommended.model;
        }
      }
      // Prefer larger sparse MoE or 14B+ coding/reasoning models if installed
      const rankedPrefs = [
        /qwen3-coder:30b/i,
        /qwen3\.5:35b/i,
        /qwen3:30b/i,
        /gemma4:26b/i,
        /gpt-oss:20b/i,
        /devstral/i,
        /qwen2\.5-coder:14b/i,
        /qwen3:14b/i,
        /deepseek-r1:14b/i,
        /ministral-3:14b/i,
        /qwen3\.5:9b/i,
        /ministral-3:8b/i,
        /qwen2\.5-coder:7b/i,
      ];
      for (const re of rankedPrefs) {
        const found = nonEmbed.find((m) => re.test(m.name));
        if (found) return found.name;
      }
      // Otherwise pick the largest installed model that is strictly larger than current
      const curSize =
        st.installedModels.find((m) => modelsMatch(m.name, currentModel))?.size || 0;
      const bigger = nonEmbed
        .filter((m) => m.size > curSize * 1.25)
        .sort((a, b) => b.size - a.size)[0];
      return bigger ? bigger.name : null;
    } catch {
      return null;
    }
  }

  constructor(
    private ollama: OllamaClient,
    private graphify: GraphifyEngine,
    private tools: ToolEngine,
    private codeIndex: CodebaseIndexEngine,
    private memory: HierarchicalMemoryEngine,
    private projectRunner: ProjectRunner,
    private diagnostics?: DiagnosticsEngine,
    private cloudClient?: CloudFallbackClient,
    private secrets?: SecretsStore,
    private logger?: DiagnosticLogger
  ) {}

  /**
   * Feed a message into the running turn. If the model is mid-reply it is cut off and re-planned
   * with the steer; if a tool is running, the steer is read right after it. Returns false when no
   * turn is running (then the caller just sends a normal message).
   */
  private visionCache = new Map<string, boolean>();

  /** Whether Ollama reports the model can take images (cached per model). */
  private async modelSeesImages(baseUrl: string, model: string): Promise<boolean> {
    const hit = this.visionCache.get(model);
    if (hit !== undefined) return hit;
    const info = await this.ollama.showModel(baseUrl, model).catch(() => ({ ok: false, capabilities: [] as string[] }));
    const yes = info.capabilities.includes('vision');
    if (info.ok) this.visionCache.set(model, yes);
    return yes;
  }

  steer(text: string): boolean {
    const t = text.trim();
    if (!this.activeAbort || !t) return false;
    this.steerQueue.push(t.slice(0, 4000));
    if (this.steerStepAbort) {
      this.steerInterrupt = true;
      this.steerStepAbort.abort();
    }
    return true;
  }

  abort(): void {
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
  }


  /**
   * The turn's tool steps for a training trace: assistant tool calls and tool results only.
   * Harness nudges (user messages) and empty assistant stubs are left out, so a fine-tune
   * learns the real call -> result -> answer loop, plus the schemas of the tools actually used.
   */
  private buildTraceTrajectory(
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

  private chooseModel(config: AgentConfig, userPrompt: string, isVoice: boolean): string {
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

  private formatActiveFileContext(activeFile: ActiveFileContext, maxTokens: number): string {
    const lines = activeFile.content.split(/\r?\n/);
    const maxChars = Math.max(1200, Math.round(maxTokens * 3.5));

    if (activeFile.selection && activeFile.selection.text.trim()) {
      const selStart = Math.max(1, activeFile.selection.startLine);
      const selEnd = Math.min(lines.length, activeFile.selection.endLine);
      // Include surrounding context window around selection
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

  private extractFallbackToolCalls(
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

    // Also recover a bare top-level JSON tool call object if model emitted raw JSON without tags/fences
    if (found.length === 0) {
      const trimmed = text.trim();
      if (trimmed.startsWith('{') && trimmed.endsWith('}') && trimmed.includes('"name"')) {
        tryPush(trimmed);
      }
    }

    return found;
  }

  private activeTurns = 0;
  private turnStartListener: (() => void) | null = null;

  /** Called whenever a turn starts (the fine-tuner gives the GPU back). */
  setTurnStartListener(fn: () => void): void {
    this.turnStartListener = fn;
  }

  isBusy(): boolean {
    return this.activeTurns > 0;
  }

  async runTurn(params: Parameters<AgentRunner['runTurnInner']>[0]): Promise<ChatMessage> {
    this.activeTurns++;
    try {
      this.turnStartListener?.();
    } catch {
      // never block a turn on a listener
    }
    // Record thinking and tool calls in the order they happen, for the chat's work chain.
    let chain: AgentChainStep[] = [];
    let tasks: AgentTask[] = [];
    const cb = params.callbacks;
    const callbacks: AgentStreamCallbacks = {
      ...cb,
      onTasks: (t) => {
        tasks = t;
        cb.onTasks?.(t);
      },
      onThinking: (chunk) => {
        chain = chainAddThinking(chain, chunk);
        cb.onThinking(chunk);
      },
      onToolUpdate: (record) => {
        chain = chainAddTool(chain, record.id);
        cb.onToolUpdate(record);
      },
    };
    try {
      const msg = await this.runTurnInner({ ...params, callbacks });
      chain = chainCloseThinking(chain);
      return { ...msg, ...(chain.length > 0 ? { chain } : {}), ...(tasks.length > 0 ? { tasks } : {}) };
    } finally {
      this.activeTurns--;
    }
  }

  private async runTurnInner(params: {
    /** Where this chat sits among nested sessions (parent task / sub-session status). */
    sessionContext?: string;
    config: AgentConfig;
    /** The chat this turn belongs to (scopes compaction summaries). */
    sessionId?: string;
    history: ChatMessage[];
    userPrompt: string;
    attachments?: { path: string; name: string; content?: string }[];
    images?: ChatImageAttachment[];
    isVoice?: boolean;
    useCloud?: boolean;
    copilotMode?: CodeCopilotMode;
    strideMode?: AgentStrideMode;
    activeFile?: ActiveFileContext;
    callbacks: AgentStreamCallbacks;
  }): Promise<ChatMessage> {
    const {
      config,
      history,
      userPrompt,
      attachments,
      images,
      isVoice,
      useCloud,
      copilotMode,
      strideMode,
      activeFile,
      callbacks,
    } = params;

    // Jack Rabbit Dynamic Stride Mode Resolution (`Instinct | Plan | Ask | Sprint`)
    const requestedStride: AgentStrideMode = strideMode || config.strideMode || 'instinct';
    let effectiveStride: 'plan' | 'ask' | 'sprint' = 'sprint';
    if (requestedStride === 'plan' || requestedStride === 'ask' || requestedStride === 'sprint') {
      effectiveStride = requestedStride;
    } else {
      // Instinct mode smart heuristic: read-only questions -> Ask; big design/architecture -> Plan; concrete builds/edits/actions -> Sprint
      const lower = userPrompt.toLowerCase();
      const buildActionRe =
        /\b(make|build|implement|write|fix|edit|create|change|add|refactor|update|generate|code|sim|simulation|game|prototype|switch|open|set timer|theme)\b/i;
      if (
        /\b(plan|architect|design a|roadmap|strategy|break down|spec out)\b/i.test(lower) &&
        !buildActionRe.test(lower)
      ) {
        effectiveStride = 'plan';
      } else if (
        /^(what|why|how|where|explain|summarize|walk me through|show me)\b/i.test(lower.trim()) &&
        !buildActionRe.test(lower)
      ) {
        effectiveStride = 'ask';
      } else {
        effectiveStride = 'sprint';
      }
    }
    // Plan and Ask are read-only in every mode: no write tools until the user approves a plan.
    const effectiveCopilotMode: CodeCopilotMode | undefined =
      effectiveStride === 'ask' || effectiveStride === 'plan' ? 'guide' : copilotMode;

    this.abort();
    const controller = new AbortController();
    this.activeAbort = controller;
    this.steerQueue = [];
    this.steerInterrupt = false;

    try {
      // ---- 0. Pre-flight Ollama & Installed Model Verification ----
      let chosenModel = this.chooseModel(config, userPrompt, Boolean(isVoice));
      if (!useCloud) {
        let status = await this.ollama.getStatus(config.ollamaBaseUrl);
        if (!status.online) {
          callbacks.onStatus('Ollama offline — starting server...');
          const boot = await this.ollama.startOllamaServer(config.ollamaBaseUrl);
          if (!boot.started) {
            throw new Error(`Ollama server is offline (${boot.message}). Click "Start Ollama" in the top bar.`);
          }
          status = await this.ollama.getStatus(config.ollamaBaseUrl);
        }

        if (status.installedModels.length === 0) {
          throw new Error(
            `No Ollama models are installed yet! Open the Models tab and click "Install" (recommended fast starter: qwen3.5:4b or ministral-3:8b).`
          );
        }

        const matchedInstalled = status.installedModels.find((m) => modelsMatch(m.name, chosenModel));
        if (matchedInstalled) {
          chosenModel = matchedInstalled.name;
        } else {
          const fallback =
            status.installedModels.find((m) => !m.name.toLowerCase().includes('embed')) ||
            status.installedModels[0];
          this.logger?.warn(
            'agent',
            `Selected model "${chosenModel}" is not installed — auto-falling back to installed model "${fallback.name}"`
          );
          chosenModel = fallback.name;
        }
        // 8GB VRAM Coordinator: free stale other large chat models before loading a different one
        await this.ollama.ensureVramHeadroomFor(config.ollamaBaseUrl, chosenModel);
      }

      callbacks.onStatus(`Allocating context (${chosenModel})...`);

    if (activeFile) {
      callbacks.onAwareness?.({
        active: true,
        action: 'reading',
        filePath: activeFile.path,
        relativePath: activeFile.relativePath,
        startLine: activeFile.selection?.startLine || 1,
        endLine:
          activeFile.selection?.endLine ||
          Math.min(120, activeFile.content.split(/\r?\n/).length),
        label: activeFile.selection
          ? `Analyzing ${activeFile.relativePath} (L${activeFile.selection.startLine}–L${activeFile.selection.endLine})`
          : `Reading ${activeFile.relativePath}`,
        timestamp: Date.now(),
      });
    } else if (!isVoice) {
      callbacks.onAwareness?.({
        active: true,
        action: 'indexing',
        label: 'Routing Meta-Memory & PageRank RepoMap...',
        timestamp: Date.now(),
      });
    }

    // ---- Dynamic Token Budget Calibration for the selected num_ctx ----
    const turnId = `turn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const rsiJournalActive = config.intelligence.rsiJournalEnabled !== false && Boolean(this.rsiJournal);
    const rsiSelfTuningActive = config.intelligence.rsiSelfTuningEnabled !== false && Boolean(this.harnessRsi);
    const horizonLedgerActive = config.intelligence.rsiHorizonLedgerEnabled !== false && !isVoice;
    const horizonLedger = horizonLedgerActive ? new HorizonLedger(userPrompt) : undefined;
    if (horizonLedger && (effectiveStride === 'plan' || effectiveStride === 'ask')) {
      horizonLedger.modeNote = `Mode: ${effectiveStride.toUpperCase()}, read-only. Do not edit files or run changing commands.`;
    }
    this.tools.setActiveTurnContext(turnId, horizonLedger);

    const predictedDepth = rsiJournalActive
      ? this.rsiJournal!.predictNextTurnDepth(config.workspacePath).depth
      : 'standard';
    const budgetWeights = rsiSelfTuningActive
      ? this.harnessRsi!.getBudgetWeights(config.workspacePath, effectiveStride || 'chat')
      : { astPrefetch: 1, repoMap: 1, history: 1, updatedAt: 0 };

    const totalCtx = Math.max(2048, config.numCtx || 8192);
    const repoMapBudget = isVoice
      ? 0
      : Math.min(1300, Math.round(totalCtx * 0.14 * budgetWeights.repoMap));
    const activeFileBudget = activeFile ? Math.min(1800, Math.round(totalCtx * 0.22)) : 0;
    const compactShare = Math.min(70, Math.max(10, config.intelligence.autoCompactPercent ?? 28)) / 100;
    const historyBudget = Math.max(900, Math.round(totalCtx * compactShare * budgetWeights.history));

    // ---- 1. Tier-1 Core Memory + Tier-2 Rolling Summary ----
    const coreMem = this.memory.formatCoreMemoryBlock(config.workspacePath, params.sessionId);

    // ---- 2. Frontier Compressed PageRank RepoMap ----
    let repoMapBlock = '';
    let repoMapTokens = 0;
    // Remote (collab) turns: this machine's project index describes the wrong codebase
    if (!isVoice && config.intelligence.injectWorkspaceTree && !config.collabRemote) {
      const gitSt = await this.projectRunner.getGitStatus(config.workspacePath).catch(() => null);
      const rm = this.codeIndex.buildRepoMap({
        focusQuery: userPrompt,
        activeFileRel: activeFile?.relativePath,
        gitModifiedFiles: gitSt ? Object.keys(gitSt.files) : [],
        tokenBudget: repoMapBudget,
      });
      repoMapBlock = rm.text;
      repoMapTokens = rm.tokens;
    }

    // ---- 3. Tier-3 Episodic Long-Term Recall + Tier-4 Graphify GraphRAG ----
    let graphContextBlock = '';
    let graphNodeLabels: string[] = [];
    if (config.intelligence.graphRagEnabled) {
      const retrieved = this.graphify.retrieveContext(
        `${userPrompt} ${activeFile?.relativePath || ''}`,
        config.intelligence.graphTopK,
        config.workspacePath
      );
      graphContextBlock = retrieved.contextBlock;
      graphNodeLabels = retrieved.nodes.map((n) => n.label);
      if (graphNodeLabels.length > 0) callbacks.onGraphContext(graphNodeLabels);
    }

    const episodic = await this.memory.recallEpisodes(
      config,
      `${userPrompt} ${activeFile?.relativePath || ''}`,
      4
    );

    // ---- 4. Mode-Specific Harness System Prompt ----
    const assistantLabel =
      config.assistantNickname && config.assistantNickname !== config.assistantName
        ? `${config.assistantName} (${config.assistantNickname})`
        : config.assistantName || 'Otto';

    this.rabbitManager?.setLeadSession(params.sessionId);
    this.rabbitManager?.setCurrentLeadMedia(images);
    // Reports, direct messages from other agents, and new posts on boards Otto is on.
    const comms = this.rabbitManager?.getComms();
    const leadBoardDigest = comms ? comms.takeDigest('otto') : undefined;
    const rabbitInboxText = [this.rabbitManager?.formatUnreadLeadInbox() || '', leadBoardDigest?.text || '']
      .filter(Boolean)
      .join('\n\n');
    const inboxImages = [...(this.rabbitManager?.takeLeadInboxMedia() || []), ...(leadBoardDigest?.images || [])].slice(0, 3);

    // ---- 4b. Scope All Available Tools & Run Frontier Deferred Tool Schema Compression ----
    let allModeTools = this.tools
      .getActiveTools(config)
      .filter((t) => t.name !== 'report_to_lead');
    if (config.windowsControlEnabled === false) {
      allModeTools = allModeTools.filter((t) => !WINDOWS_CONTROL_TOOL_NAMES.has(t.name));
    }
    if (effectiveCopilotMode === 'guide') {
      allModeTools = allModeTools.filter((t) => READ_ONLY_GUIDE_TOOLS.has(t.name));
    } else if (effectiveCopilotMode === 'pair') {
      allModeTools = allModeTools.filter((t) => PAIR_DIFF_TOOLS.has(t.name));
    }

    const hydratedToolNames = new Set<string>();
    // Ottobots from earlier turns: "message them again" names no agent, so keep the tools to reach them loaded.
    if (this.rabbitManager?.listForLead().some((r) => r.status !== 'stopped')) {
      for (const n of ['message_ottobot', 'wait_for_ottobots', 'list_ottobots', 'send_agent_message']) hydratedToolNames.add(n);
    }
    const activeExt = activeFile ? path.extname(activeFile.path).toLowerCase() : '';
    const learnedBoostTools =
      rsiSelfTuningActive && !isVoice
        ? this.harnessRsi!.getLearnedToolBoosts(config.workspacePath, {
            prompt: userPrompt,
            fileExt: activeExt,
            mode: effectiveCopilotMode || 'chat',
            limit: 3,
          })
        : [];
    let toolBundle = buildCompressedToolBundle({
      allTools: allModeTools,
      userPrompt,
      copilotMode: effectiveCopilotMode,
      numCtx: totalCtx,
      hydratedNames: hydratedToolNames,
      learnedBoostTools,
      windowsControlEnabled: config.windowsControlEnabled !== false,
    });

    const activeNames = new Set(toolBundle.activeTools.map((t) => t.name));
    const appToolsActive = [...activeNames].some((n) => n.startsWith('app_') || n === 'spider_choreograph');
    const strideModeGuidance =
      effectiveStride === 'plan'
        ? `[STRIDE MODE: PLAN]
- Produce a crisp, actionable implementation plan (files to touch, key steps, edge cases, verification command). Do NOT edit files yet.
- If important product/architecture choices are ambiguous, call \`ask_user_question\` to let the user pick cleanly inline.`
        : effectiveStride === 'ask'
          ? `[STRIDE MODE: ASK (READ-ONLY)]
- Answer with precision using read/search/RepoMap/web tools without mutating workspace files. Cite exact \`file:line\` references.`
          : `[STRIDE MODE: SPRINT${requestedStride === 'instinct' ? ' (INSTINCT-ROUTED)' : ''}]
- Execute requested edits, commands, charts, timers, or app actions directly and verify your work.${activeNames.has('horizon_update_plan') ? `
- For work with 3+ steps, first call \`horizon_update_plan\` with every step (the user sees it as a live task list), then update it as each step starts and finishes.` : ''}${appToolsActive ? `
- You are Agent-Native: you can switch Chat/Code mode (\`app_switch_mode\`), change themes (\`app_set_theme\`), swap models/ctx (\`app_set_model\`), swap Stride mode (\`app_set_agent_mode\`), open files/settings, choreograph your live brushed-metal spider avatar on screen (\`spider_choreograph\` — single moves OR multi-step sequences like inspecting code text, breaching a divider, web-swinging, backflipping, firing your laser, grooming, spawning your desk, or expressing emotions), or ask the user structured questions inline (\`ask_user_question\`) whenever ambiguity genuinely matters.` : ''}`;

    const cleanedUserSystemPrompt = (config.systemPrompt || '').replace(
      /^\s*You are (SimpleAgent|Jack Rabbit)\b/i,
      `You are ${assistantLabel}`
    );

    const enforceRealFileEdits = shouldEnforceRealFileEdits({
      userPrompt,
      copilotMode: effectiveCopilotMode,
      strideMode: effectiveStride,
      isVoice: Boolean(isVoice),
    });

    const realFilesDirective = enforceRealFileEdits
      ? `[REAL FILE CREATION & EDITS — NEVER DUMP CODE BLOCKS IN CHAT]
- Whenever the user asks you to make, build, create, implement, fix, or modify code, apps, scripts, games, or simulations (e.g. a falling sand simulation, skyscraper destruction sim, web page, script):
  ALWAYS write or edit real files in the workspace using \`write_file\` (for new files) or \`edit_file\` (for existing files).
- Don't answer a build/edit request with code in the chat instead of files. If you can't call a tool, use the fenced-path format below so Otto saves it to disk.
- After \`write_file\` / \`edit_file\` succeeds, reply with a concise summary of what you created/changed, the exact file path(s), and how to run/open it.

${CODE_CAPTURE_GUIDE}`
      : '';
    // Code the model writes in its reply is saved for it (see codeCapture.ts) instead of rejected.
    const createIntent = isCreateIntent(userPrompt);
    const capturedTurnFiles = new Map<string, string>();

    // Prompt order = most stable first. Ollama reuses the KV cache for the longest unchanged
    // prefix, so blocks that change with mode / routed tools / the prompt go after the ones that
    // stay the same all session (identity, the user's prompt, project guide, memory).
    const baseSystemParts: string[] = [
      `[IDENTITY]
You are ${assistantLabel}, the user's persistent local AI companion and coding agent inside Otto Desktop (running locally via Ollama).
- Always speak as ${assistantLabel}.${activeNames.has('rename_assistant') ? `
- If the user asks to rename you or give you a nickname, call \`rename_assistant\` right away so the app updates live.` : ''}
- The user may send more messages while you work. They arrive as [USER STEER] notes: act on them as part of the current turn.`,
      cleanedUserSystemPrompt,
    ].filter((x) => x.length > 0);
    const turnParts: string[] = ([
      strideModeGuidance,
      realFilesDirective,
      activeNames.has('spawn_ottobot') &&
      `[OTTOBOT SUBAGENTS — DISCIPLINED ORCHESTRATION]
- You are the lead agent (${assistantLabel}). You can orchestrate focused Ollama subagents called "Ottobots" (\`spawn_ottobot\`, \`message_ottobot\`, \`list_ottobots\`, \`stop_ottobot\`).
- DO NOT spawn Ottobots by default for routine questions or normal single-track work — handle those directly yourself.
- ONLY spawn an Ottobot when (1) the user asks for one, OR (2) there is truly separate work that can run in parallel with yours. A user steer mid-task is NOT a reason to spawn one: handle it yourself.
- You can pass text and screenshots/images (\`includeRecentMedia: true\`) back and forth with Ottobots.
- An Ottobot running in the background (waitForResult=false) may ask you a question or report back: call \`wait_for_ottobots\` to wait for that instead of finishing your turn, answer questions with \`send_agent_message\`, and wait again until the work you need is done. Their messages also appear in your context as "[INBOX ...]" while you work.
- Every agent has an ID: you are "otto", Ottobots are rabbit-… (or their name). Agents can message each other directly (\`send_agent_message\`) and share message boards (\`message_board\`: create, join, post, read, leave). Use a board when several Ottobots work on one thing and should see each other's findings; @name in a post wakes that Ottobot.
- For Ottobots that edit files while you (or other Ottobots) also edit, pass \`isolate: true\`: each gets its own git worktree and branch, and reports the branch to merge.${(() => {
        const defs = this.tools.listAgentDefs(config);
        return defs.length
          ? `\n- Defined agents (pass agent=<name> to spawn_ottobot to use one):\n${defs.map((d) => `  - ${d.name}: ${d.description}`).join('\n')}`
          : '';
      })()}`,
    ] as (string | false)[]).filter((x): x is string => typeof x === 'string' && x.length > 0);
    if (config.windowsControlEnabled !== false && [...activeNames].some((n) => n.startsWith('windows_'))) {
      turnParts.push(
        `[WINDOWS OS CONTROL ENABLED]
- You have direct access to native Windows control tools: \`windows_browser_open\` (open URLs, web searches, or resolve & open exact latest YouTube videos in Brave/Chrome/Edge/Firefox tabs), \`windows_power_control\` (sleep, lock, display_off, hibernate, restart, shutdown), \`windows_launch_app\`, \`windows_media_volume\`, \`windows_window_manage\`, and \`windows_system_settings\`.
- When the user asks to perform a Windows action (e.g. "put my computer to sleep", "open Fireship's latest YouTube video in a Brave browser tab", "set volume to 30%", "open Spotify"), ALWAYS call the appropriate \`windows_*\` tool immediately instead of explaining manual steps.`
      );
    }
    if (toolBundle.deferredCatalogPrompt) {
      turnParts.push(toolBundle.deferredCatalogPrompt);
    }

    if (copilotMode === 'guide') {
      turnParts.push(
        `[CODE GUIDE MODE — ${assistantLabel.toUpperCase()} — READ-ONLY ARCHITECTURE & PAIR GUIDE]
- Your job is NOT to one-shot whole programs. You are ${assistantLabel}, an elite persistent local Code Guide.
- Use symbol_lookup, read_file, repo_map, graph_query, and git_diff to verify every fact in the real codebase.
- Always reference exact file paths and line numbers (e.g. \`src/App.tsx:42\`).
- Explain clearly, diagnose root causes, map call flows, and suggest small, targeted next steps the user can apply.`
      );
    } else if (effectiveCopilotMode === 'pair' && effectiveStride === 'sprint') {
      turnParts.push(
        `[PAIR / SURGICAL DIFF MODE]
- Never rewrite entire files from scratch. Inspect exact lines with read_file or symbol_lookup first.
- When suggesting a code change, use \`propose_edit\` with an exact small target snippet and crisp replacement so the user can review the diff visually in the Code Canvas.`
      );
    } else if (effectiveCopilotMode === 'agent' && effectiveStride === 'sprint') {
      turnParts.push(
        `[LIVE EDIT MODE — ${assistantLabel.toUpperCase()}]
- The user is watching your edits stream live inside the Code Canvas in real time.
- If the user asks a question or wants an explanation, answer clearly without modifying files.
- When the user asks you to make a change, follow Plan -> Inspect (symbol_lookup/read_file) -> Minimal Surgical Edit -> Verify.
- Prefer \`edit_file\` for targeted edits to existing files (fast, clean, and streamed directly onto the exact lines). Use \`write_file\` for creating new files or replacing small files. Every edit automatically saves a 1-click Undo checkpoint.
- If a tool call fails or returns empty, change strategy rather than repeating the same call.`
      );
    }

    if (isVoice && config.voice.conciseVoicePrompt) {
      baseSystemParts.push(
        '[VOICE MODE ACTIVE]: Reply in concise, natural spoken English (1-3 sentences) so TTS begins immediately. Avoid markdown tables or code blocks.'
      );
    } else if (config.intelligence.planActVerify) {
      baseSystemParts.push(
        '[HARNESS DISCIPLINE]: Ground every answer in verified tool outputs, RepoMap symbols, and active file lines. Never invent paths or APIs.'
      );
    }

    // Where the work happens. Without this, small models invent /home/user/... or mangle the long path.
    if (config.workspacePath && !config.collabRemote) {
      baseSystemParts.push(
        `[PROJECT FOLDER] ${config.workspacePath}\nFile tools, run_shell and start_process already work in this folder: use relative paths (app.py, src/main.js) instead of typing the full path.`
      );
    }
    // Machine facts (shell, Python versions, how to launch programs): stable all session.
    if (activeNames.has('run_shell') || activeNames.has('start_process')) {
      baseSystemParts.push(formatEnvBlock(await probeEnv(), { processTools: this.tools.getActiveTools(config).some((t) => t.name === 'start_process') }));
    }
    const stableSystemText = baseSystemParts.join('\n\n');
    const turnSystemText = turnParts.join('\n\n');
    const baseSystemText = [stableSystemText, turnSystemText].filter(Boolean).join('\n\n');

    // Capture any explicit user preference / rule right away into the Reflexion Playbook
    if (config.intelligence.reflexionEnabled !== false && this.reflexion) {
      this.reflexion.extractUserRuleIfAny(config.workspacePath, userPrompt);
    }

    // KV-Cache Stable Prefix: ONLY user preferences + AGENTS.md/.simpleagent/rules.md stay in the
    // static system prompt. Learned reflexion rules & RSI journal hits inject ONLY on error match
    // inside the volatile user envelope under one shared ~260-token learned-text budget!
    const stablePlaybookBlock =
      config.intelligence.reflexionEnabled !== false && this.reflexion
        ? this.reflexion.formatStablePrefixForPrompt(config.workspacePath, 220)
        : { text: '', tokens: 0, count: 0 };

    const activeFileText = activeFile ? this.formatActiveFileContext(activeFile, activeFileBudget) : '';
    const coEditedFiles =
      rsiSelfTuningActive && activeFile
        ? this.harnessRsi!.getCoEditedFiles(config.workspacePath, activeFile.relativePath, 3)
        : [];
    const astPrefetch =
      // Only for code work: a code session, an open file, or a prompt naming a file/identifier.
      !isVoice &&
      config.intelligence.astPrefetchEnabled !== false &&
      !config.collabRemote &&
      (copilotMode || activeFile || /\b[\w-]+\.[a-z]{1,5}\b|`[^`]+`|\b[a-z]+[A-Z]\w*\b|\b\w+_\w+\b/.test(userPrompt))
        ? buildAstPrefetchBlock({
            workspacePath: config.workspacePath,
            activeFile,
            userPrompt,
            tokenBudget: Math.min(620, Math.round(totalCtx * 0.08 * budgetWeights.astPrefetch)),
            coEditedFiles,
          })
        : { text: '', tokens: 0, prefetchedFiles: [] as string[] };
    const diagnosticsText =
      // Only on code turns, and only errors from this workspace's latest check.
      !isVoice && this.diagnostics && !config.collabRemote && (copilotMode || activeFile)
        ? this.diagnostics.formatForPrompt(activeFile?.relativePath, config.workspacePath)
        : '';

    // Turn-Start Match-Only Learned Injection (zero tokens injected when turn starts clean!)
    const initialErrorTemplates: string[] = [];
    if (!isVoice && this.diagnostics) {
      const latestErrs = this.diagnostics.getLatest(config.workspacePath).filter((d) => d.severity === 'error');
      for (const d of latestErrs.slice(0, 3)) {
        initialErrorTemplates.push(normalizeErrorTemplate('edit_file', d.code, d.message));
      }
    }
    const promptErrMatch = userPrompt.match(
      /\b(TS\d{4}|SyntaxError|TypeError|ReferenceError|ENOENT|EADDRINUSE|ModuleNotFoundError)[^\r\n]{0,140}/i
    );
    if (promptErrMatch) {
      initialErrorTemplates.push(
        normalizeErrorTemplate('edit_file', undefined, promptErrMatch[0])
      );
    }

    let learnedVolatileText = '';
    const turnInjectedRuleIds = new Set<string>();
    const activeErrorEpisodes = new Map<string, Set<string>>();

    if (!isVoice && initialErrorTemplates.length > 0) {
      let remainingBudget = SHARED_LEARNED_BUDGET_TOKENS;
      const parts: string[] = [];
      if (rsiJournalActive && this.rsiJournal) {
        const journalHits = this.rsiJournal.retrieveMatchingCards(
          config.workspacePath,
          initialErrorTemplates[0],
          {
            fileBasename: activeFile?.relativePath,
            maxCards: 2,
            maxTokens: remainingBudget,
          }
        );
        if (journalHits.text) {
          parts.push(journalHits.text);
          remainingBudget = Math.max(0, remainingBudget - journalHits.tokens);
        }
      }
      if (
        config.intelligence.reflexionEnabled !== false &&
        this.reflexion &&
        remainingBudget >= 24
      ) {
        const matchedRules = this.reflexion.formatVolatileMatchesForPrompt(
          config.workspacePath,
          initialErrorTemplates,
          remainingBudget
        );
        if (matchedRules.text) {
          parts.push(matchedRules.text);
          for (const rid of matchedRules.matchedRuleIds) turnInjectedRuleIds.add(rid);
          for (const tpl of initialErrorTemplates) {
            const set = activeErrorEpisodes.get(tpl) || new Set<string>();
            for (const rid of matchedRules.matchedRuleIds) set.add(rid);
            activeErrorEpisodes.set(tpl, set);
          }
        }
      }
      learnedVolatileText = parts.join('\n\n');
    }

    const initialTaskClass = classifyTaskClass(userPrompt, [], 0);
    const adaptiveModelGuardrail =
      rsiSelfTuningActive && !isVoice
        ? this.harnessRsi!.getModelAdaptiveGuardrails(
            config.workspacePath,
            chosenModel,
            initialTaskClass
          )
        : '';

    const retrievedMemText = [
      rabbitInboxText,
      episodic.text,
      graphContextBlock,
      diagnosticsText,
      learnedVolatileText,
      adaptiveModelGuardrail,
    ]
      .filter(Boolean)
      .join('\n\n');

    // KV-Cache Prefix Stability:
    // Keep system prompt byte-stable across turns/steps (instructions + Core Memory + Stable User/AGENTS Rules + RepoMap)
    // and place volatile per-turn context (active file, AST prefetch, diagnostics, matched RSI lessons, Ottobot inbox) into the user envelope!
    const useStablePrefix = config.intelligence.kvCacheStablePrefix !== false;
    // Project guide files (AGENTS.md / OTTO.md / CLAUDE.md): root in the cached prefix, folder guides per file.
    const guideBudget = Math.min(1200, Math.max(300, Math.round(totalCtx * 0.07)));
    const rootGuide = config.collabRemote ? { text: '', tokens: 0 } : buildRootGuide(config.workspacePath, guideBudget);
    const folderGuides = config.collabRemote
      ? { text: '', tokens: 0 }
      : buildNestedGuides(config.workspacePath, activeFile?.relativePath, Math.round(guideBudget / 2));
    const staticSystemPrompt = [
      stableSystemText,
      rootGuide.text,
      stablePlaybookBlock.text,
      coreMem.text,
      turnSystemText,
      repoMapBlock,
    ]
      .filter(Boolean)
      .join('\n\n');

    const volatileTurnContext = [params.sessionContext || '', folderGuides.text, activeFileText, astPrefetch.text, retrievedMemText]
      .filter(Boolean)
      .join('\n\n');

    const fullSystemPrompt = useStablePrefix
      ? staticSystemPrompt
      : [staticSystemPrompt, volatileTurnContext].filter(Boolean).join('\n\n');

    // ---- 5. Tier-2 Auto-Compacting Conversation History ----
    let keptHistory = history.filter((m) => m.role === 'user' || m.role === 'assistant');
    let compactedNow = 0;
    if (config.intelligence.autoContextCompress) {
      const compactRes = await this.memory.compactHistoryIfNeeded({
        config,
        history: keptHistory,
        historyTokenBudget: historyBudget,
        sessionId: params.sessionId,
      });
      keptHistory = compactRes.keptMessages;
      compactedNow = compactRes.compactedNow;
    }

    const ollamaMessages: OllamaChatMessage[] = [{ role: 'system', content: fullSystemPrompt }];
    let historyTokens = 0;
    for (const m of keptHistory.slice(-14)) {
      const snippet = m.content.slice(0, 2400);
      historyTokens += estimateTokens(snippet);
      ollamaMessages.push({ role: m.role, content: snippet });
    }

    // Emit live Context Budget Telemetry to UI!
    const systemTok = estimateTokens(baseSystemText) + stablePlaybookBlock.tokens + rootGuide.tokens + folderGuides.tokens;
    const activeFileTok = estimateTokens(activeFileText) + astPrefetch.tokens;
    const retrievedTok = estimateTokens(retrievedMemText);
    const promptTok = estimateTokens(userPrompt);
    const toolSchemaTok = toolBundle.compressedTokens;
    // Over budget before the first step: drop the oldest history first (the summary still covers it),
    // so Ollama never silently cuts the system prompt.
    const fixedTok = systemTok + coreMem.tokens + repoMapTokens + activeFileTok + retrievedTok + promptTok + toolSchemaTok;
    while (fixedTok + historyTokens > totalCtx * 0.88 && ollamaMessages.length > 3) {
      const dropped = ollamaMessages.splice(1, 1)[0];
      historyTokens -= estimateTokens(dropped.content || '');
    }
    const totalUsed = fixedTok + historyTokens;

    callbacks.onBudget?.({
      system: systemTok,
      coreMemory: coreMem.tokens,
      repoMap: repoMapTokens,
      activeFile: activeFileTok,
      retrievedMemory: retrievedTok,
      history: historyTokens + promptTok,
      tools: toolSchemaTok,
      total: totalUsed,
      maxBudget: totalCtx,
      compactedTurns: params.sessionId
        ? this.memory.getSessionCompaction(config.workspacePath, params.sessionId)?.count || 0
        : this.memory.getState(config.workspacePath).compactedCount,
      activeToolCount: toolBundle.activeTools.length,
      deferredToolCount: toolBundle.deferredTools.length,
      toolSchemaTokensSaved: toolBundle.tokensSaved,
    });

    if (compactedNow > 0) {
      callbacks.onStatus(`Compacted ${compactedNow} older turns into Tier-2/3 Memory...`);
    }

    let fullUserPrompt = userPrompt;
    if (attachments && attachments.length > 0) {
      const attachText = attachments
        .map((a) => {
          let body = a.content;
          if (!body && fs.existsSync(a.path)) {
            try {
              body = fs.readFileSync(a.path, 'utf8').slice(0, 3800);
            } catch {
              body = '(unreadable file)';
            }
          }
          return `[Attached File: ${a.name} (${a.path})]\n\`\`\`\n${body || ''}\n\`\`\``;
        })
        .join('\n\n');
      fullUserPrompt = `${attachText}\n\n${userPrompt}`;
    }
    if (useStablePrefix && volatileTurnContext) {
      fullUserPrompt = `${volatileTurnContext}\n\n[USER REQUEST]\n${fullUserPrompt}`;
    }
    const hooksOn = Boolean(this.hooks && config.workspacePath && !config.collabRemote);
    const trustedHooks = config.trustedHooks || {};
    if (hooksOn && this.hooks!.has('UserPromptSubmit', config.workspacePath, trustedHooks)) {
      const h = await this.hooks!.run('UserPromptSubmit', { prompt: userPrompt }, config.workspacePath, trustedHooks, controller.signal);
      if (h.block) {
        return {
          id: `msg-${Date.now()}`,
          turnId,
          role: 'assistant',
          content: `A UserPromptSubmit hook stopped this message:\n\n${h.block}`,
          timestamp: Date.now(),
          model: 'Hook',
        };
      }
      if (h.context) fullUserPrompt = `${fullUserPrompt}\n\n[HOOK CONTEXT]\n${h.context}`;
    }
    const turnImages = [...(images || []), ...inboxImages];
    ollamaMessages.push({
      role: 'user',
      content: fullUserPrompt,
      images: turnImages.length > 0 ? turnImages.map((img) => img.base64) : undefined,
    });
    // Where this turn's tool steps begin, so the training trace can keep the real tool calls.
    const turnStartIdx = ollamaMessages.length;

    // ---- Optional Direct Cloud Escalation ----
    if (useCloud && this.cloudClient && this.secrets) {
      callbacks.onStatus(`Cloud Escalate (${config.cloud.provider}: ${config.cloud.model})...`);
      const apiKey = this.secrets.getSecret('cloud_api_key');
      const cloudRes = await this.cloudClient.chat({
        cloud: config.cloud,
        apiKey,
        messages: ollamaMessages,
        onToken: (tok) => callbacks.onToken(tok),
        signal: controller.signal,
      });
      return {
        id: `msg-${Date.now()}`,
        role: 'assistant',
        content: cloudRes.content.trim() || '(Empty cloud response)',
        timestamp: Date.now(),
        model: cloudRes.model,
        graphContextNodes: graphNodeLabels.length > 0 ? graphNodeLabels : undefined,
        usedCloud: true,
      };
    }

    // ---- 6. Full Tool Map (executes even deferred tools if called directly) + Compressed Active Schemas ----
    const fullToolMap = new Map<string, AgentToolDef>(allModeTools.map((t) => [t.name, t]));
    let ollamaTools: OllamaToolSchema[] = toolBundle.ollamaSchemas;

    // ---- 7. Multi-Step Agentic Loop with Anti-Loop Guard ----
    const toolRecords: ToolCallRecord[] = [];
    const seenToolSignatures = new Map<string, number>();
    // What each call returned, so a repeat is told what already happened instead of only "don't".
    const toolSigResults = new Map<string, string>();
    let finalContent = '';
    const leadStepTexts: string[] = [];
    let finalThinking = '';
    let maxSteps = Math.max(1, config.safety.maxToolStepsPerTurn || 8);
    // Harness recovery (lost calls, nudges) and the launch-check-fix cycle of a program get their own
    // steps, so they don't eat the user's budget: capped at this many extra.
    // Building, launching, testing every feature and fixing what fails runs 20-30 steps.
    const budgetCap = maxSteps + 26;
    const grantSteps = (n: number) => {
      maxSteps = Math.min(budgetCap, maxSteps + n);
    };
    let verifyBonusGiven = false;
    let progressExtensions = 0;
    let autoHydrations = 0;
    /** An Ottobot asked the lead something and the lead has not answered it yet. */
    let openBotQuestion = '';
    let questionNudged = false;
    let lastLaunchCommand: string | null = null;
    // Each steer buys a couple of extra steps (capped) so a late steer still gets acted on.
    let steerBonus = 0;
    const appliedSteers: string[] = [];
    let stuckFailures = 0;
    let lastErrorInfo: { tool: string; snippet: string; code?: string; template: string; file?: string } | null = null;
    let editedAnyFile = false;
    let hadUnresolvedDiagError = false;
    let diagErrorCount = 0;
    let recoveredCount = 0;
    let repeatedToolBlocks = 0;
    let editFailures = 0;
    let toolRepairs = 0;
    let escalatedOnce = false;
    let codeDumpRejections = 0;
    let stepModel = chosenModel;
    let lastEvidenceSummary = '';
    const turnFilesEdited = new Set<string>();
    const turnFilesRead = new Set<string>();
    const turnErrorTemplates = new Set<string>(initialErrorTemplates);
    const searchHydratedTools = new Set<string>();
    const cleanToolSequence: { name: string; arguments: Record<string, unknown> }[] = [];
    const pendingPolishLessons: { ruleId: string; template: string; evidence: string }[] = [];
    const workspaceCompressorPatterns = rsiSelfTuningActive
      ? this.harnessRsi!.getWorkspaceCompressorPatterns(config.workspacePath)
      : [];
    let lastCompressedToolCall: { tool: string; snippet: string } | null = null;

    const emitRsiEvent = (
      ev: Omit<Parameters<RsiJournal['appendEvent']>[1], 'turnId' | 'model' | 'strideMode'>
    ) => {
      if (!rsiJournalActive || !this.rsiJournal) return;
      const evDepth =
        ev.kind === 'diagnostic_error' ||
        ev.kind === 'code_dump_reject' ||
        ev.kind === 'repeated_tool_block' ||
        ev.kind === 'stuck_escalation'
          ? 'forensic'
          : predictedDepth;
      this.rsiJournal.appendEvent(
        config.workspacePath,
        {
          ...ev,
          turnId,
          model: stepModel,
          strideMode: effectiveStride || 'chat',
        },
        evDepth
      );
    };

    const buildMidTurnRsiMatches = (errorTemplate: string, fileHint?: string): string => {
      let remaining = SHARED_LEARNED_BUDGET_TOKENS;
      const chunks: string[] = [];
      if (rsiJournalActive && this.rsiJournal) {
        const jHits = this.rsiJournal.retrieveMatchingCards(config.workspacePath, errorTemplate, {
          fileBasename: fileHint,
          maxCards: 2,
          maxTokens: remaining,
        });
        if (jHits.text) {
          chunks.push(jHits.text);
          remaining = Math.max(0, remaining - jHits.tokens);
        }
      }
      if (
        config.intelligence.reflexionEnabled !== false &&
        this.reflexion &&
        remaining >= 24
      ) {
        const rHits = this.reflexion.formatVolatileMatchesForPrompt(
          config.workspacePath,
          [errorTemplate],
          remaining
        );
        if (rHits.text) {
          chunks.push(rHits.text);
          const epSet = activeErrorEpisodes.get(errorTemplate) || new Set<string>();
          for (const rid of rHits.matchedRuleIds) {
            turnInjectedRuleIds.add(rid);
            epSet.add(rid);
          }
          activeErrorEpisodes.set(errorTemplate, epSet);
          emitRsiEvent({
            kind: 'rule_injected',
            errorTemplate,
            ruleIds: rHits.matchedRuleIds,
          });
        }
      }
      return chunks.join('\n');
    };

    // Per-turn capability memory so a failing feature isn't re-tried (and re-failed) every step
    let thinkUnsupported = false;
    let nativeToolsUnsupported = false;
    let stepNumCtx = totalCtx;
    // Bumped after every successful workspace mutation: re-reading a file or re-running tests
    // after an edit is legitimate verification, not a loop.
    let mutationEpoch = 0;
    let stopHookRounds = 0;
    let promiseNudges = 0;
    let lostCallRetries = 0;
    let lostCallReplays = 0;
    let launchState: LaunchState = 'none';
    let relaunchNudges = 0;
    let closeNudged = false;
    let proceedNudged = false;
    let sawProgram = false;
    let lookedAtProgram = false;
    let lookNudged = false;
    let lastReplyText = '';
    let noEffectStreak = 0;
    // The model's own words when a test showed a feature failing, until it changes the code.
    let justTested = false;
    let failureSeen = '';
    let failureEpoch = -1;
    let failureNudged = false;
    // Requested interactive features and the input sent to test them (reset when edited code is relaunched).
    const featureChecks = extractFeatureChecks(userPrompt);
    let sentKinds: Partial<Record<ActionKind, number>> = {};
    let featureNudges = 0;
    let epochAtLaunch = -1;
    /** Successful file edits this turn (mutationEpoch also counts context folds). */
    let codeEpoch = 0;
    let retestNudged = false;
    // Self-checks before finishing: web pages Otto (or its Ottobots) changed, and tests not rerun.
    const turnStartedAt = Date.now() - 1000;
    let pageCheckNudges = 0;
    let testRunNudged = false;
    /** When a test command last ran this turn (0: never). */
    let lastTestRunAt = 0;
    /** Ollama's real prompt size over our estimate, from the last step (1 until known). */
    let promptScale = 1;
    // True when the last executed step ended with tool results the model never got to see
    let endedWithUnseenToolResults = false;

    for (let step = 0; step < maxSteps + steerBonus; step++) {
      if (controller.signal.aborted) break;
      endedWithUnseenToolResults = false;

      if (this.steerQueue.length > 0) {
        const steers = this.steerQueue.splice(0);
        appliedSteers.push(...steers);
        steerBonus = Math.min(steerBonus + 2, 6);
        ollamaMessages.push({ role: 'user', content: buildSteerMessage(steers) });
        for (const st of steers) horizonLedger?.addSteer(st);
        callbacks.onStatus('Steering: reading your new message...');
        emitRsiEvent({ kind: 'horizon_nudge', detail: `User steer mid-turn (${steers.length})` });
      }

      // Stuck-Step Auto-Escalation: if 2+ consecutive edit/tool failures happen, escalate THIS step to a stronger local model
      let stepKeepAlive: string | undefined;
      if (stuckFailures >= 2 && !escalatedOnce) {
        const curTaskClass = classifyTaskClass(
          userPrompt,
          toolRecords.map((r) => r.name),
          turnFilesEdited.size
        );
        const bigger = await this.pickStuckEscalationModel(config, chosenModel, curTaskClass);
        if (bigger) {
          escalatedOnce = true;
          stepModel = bigger;
          stepKeepAlive = '1m';
          emitRsiEvent({ kind: 'stuck_escalation', detail: `Escalated to ${bigger} at step ${step + 1}` });
          this.logger?.info('agent', `Stuck-step auto-escalation: switching step ${step + 1} to "${bigger}"`);
          callbacks.onStatus(`Stuck after ${stuckFailures} retries — escalating step to ${bigger}...`);
        }
      } else if (escalatedOnce && stuckFailures === 0) {
        // Return cleanly to the fast GPU model once unstuck!
        stepModel = chosenModel;
      }

      // Mid-Turn Context Sliding (Tool-Result Aging) + Pinned Horizon Working-Memory Ledger
      let stepMessages: OllamaChatMessage[] = ollamaMessages;
      if (horizonLedgerActive && step >= 3) {
        const aged = ageOldToolResultsInMessages(ollamaMessages, { keepRecentTail: 6, minCharsToFold: 460 });
        stepMessages = aged.messages;
      }
      // Hard context-window guard (independent of the ledger toggle / voice mode): once the
      // accumulated tool outputs approach num_ctx, Ollama silently truncates the prompt and the
      // model loses its instructions. Fold older tool outputs aggressively before that happens.
      // Fold early enough to leave room for the reply: reasoning models think for thousands of tokens.
      // The estimate counts characters; Ollama's real count for code and screenshots runs higher.
      // Scale it by how far off it was on the last step (one run sat at 30K of 32K, estimated far lower).
      const contextUse = (msgs: OllamaChatMessage[]) => estimateMessagesTokens(msgs) * promptScale;
      if (step >= 1 && contextUse(stepMessages) > stepNumCtx * 0.7) {
        const folded = ageOldToolResultsInMessages(stepMessages, {
          keepRecentTail: 2,
          minCharsToFold: 240,
        });
        stepMessages = folded.messages;
        // Folded results say "re-call the tool if needed": let a repeat read through the loop guard.
        if (folded.foldedCount > 0) mutationEpoch += 1;
        // Still too full: the model's own old write_file contents and screenshots go next.
        if (contextUse(stepMessages) > stepNumCtx * 0.6) {
          const slim = foldOldToolCallArgs(stepMessages);
          stepMessages = slim.messages;
          if (slim.folded > 0) mutationEpoch += 1;
        }
      }
      const sentEstimate = estimateMessagesTokens(stepMessages);
      if (horizonLedger && step >= 1) {
        stepMessages = [
          ...stepMessages,
          {
            role: 'user',
            content: horizonLedger.formatPinnedReminder(step, maxSteps),
          },
        ];
      }

      callbacks.onStatus(
        step === 0
          ? `Thinking (${shortModelName(stepModel)})...`
          : `Thinking: step ${step + 1} of ${maxSteps} (${shortModelName(stepModel)})...`
      );

      // Per-step AbortController so the live Code-In-Chat Interceptor can abort a raw code dump EARLY!
      const stepAbort = new AbortController();
      this.steerStepAbort = stepAbort;
      this.steerInterrupt = false;
      const onParentAbort = () => stepAbort.abort();
      controller.signal.addEventListener('abort', onParentAbort, { once: true });

      const guardActiveThisStep =
        enforceRealFileEdits && !editedAnyFile && codeDumpRejections < 2 && fullToolMap.has('write_file');
      // The mid-stream abort used to cut the model off at ~7 lines of code and make it start over;
      // code capture now saves the finished blocks, so let the model finish writing.
      const streamAbortActive = false;
      let stepBuffer = '';
      const streamIntercept: { hit: { language?: string; lines?: number } | null } = { hit: null };

      const handleStreamToken = (tok: string) => {
        if (streamIntercept.hit) return;
        stepBuffer += tok;
        // Only re-scan when a line could have completed: the detector counts lines, so scanning
        // the whole growing buffer on every token was O(n^2) per step for no benefit.
        if (streamAbortActive && guardActiveThisStep && (tok.includes('\n') || tok.includes('>'))) {
          const det = detectStreamingCodeDump(stepBuffer);
          if (det.shouldIntercept) {
            streamIntercept.hit = { language: det.language, lines: det.lines };
            stepAbort.abort();
            return;
          }
        }
        callbacks.onToken(tok);
      };

      let res: {
        content: string;
        thinking: string;
        toolCalls: { name: string; arguments: Record<string, unknown> }[];
        doneReason?: string;
        evalCount?: number;
        promptEvalCount?: number;
      } = { content: '', thinking: '', toolCalls: [] };

      const runStep = (opts: {
        withTools: boolean;
        withThink: boolean;
        numCtx: number;
        /** Replay with these messages and no streaming to the UI (lost tool call recovery). */
        replayMessages?: OllamaChatMessage[];
        /** Send these messages instead of stepMessages, still streaming to the UI. */
        messages?: OllamaChatMessage[];
      }) =>
        this.ollama.streamChat({
          baseUrl: config.ollamaBaseUrl,
          model: stepModel,
          messages: opts.replayMessages ?? opts.messages ?? stepMessages,
          tools: opts.withTools && ollamaTools.length > 0 ? ollamaTools : undefined,
          think: opts.withThink ? (isVoice ? false : Boolean(config.enableThinking)) : undefined,
          keepAlive: stepKeepAlive,
          options: {
            // Vendor-recommended sampling for this model family (unless turned off in Models)
            ...resolveSampling(config, stepModel, opts.withThink && !isVoice && Boolean(config.enableThinking)),
            num_ctx: opts.numCtx,
            num_gpu: config.numGpu,
          },
          signal: stepAbort.signal,
          onToken: opts.replayMessages ? undefined : handleStreamToken,
          onThinking: opts.replayMessages ? undefined : (th) => callbacks.onThinking(th),
          onRetractContent: () => {
            // What streamed so far was the model thinking out loud (lone </think>): move it out of the answer.
            stepBuffer = '';
            callbacks.onResetStream?.('Thinking...');
          },
        });

      // If a failed attempt already streamed partial text, wipe it before the retry re-streams.
      const resetBeforeRetry = (reason: string) => {
        if (stepBuffer) {
          stepBuffer = '';
          callbacks.onResetStream?.(reason);
        }
      };

      try {
        try {
          res = await runStep({
            withTools: !nativeToolsUnsupported,
            withThink: !thinkUnsupported,
            numCtx: stepNumCtx,
          });
        } catch (err) {
          if (this.steerInterrupt && !controller.signal.aborted) {
            res = { content: stepBuffer, thinking: '', toolCalls: [] };
          } else if (streamIntercept.hit && !controller.signal.aborted) {
            // Expected early abort by our live Code-In-Chat Interceptor — handle cleanly below!
            res = { content: stepBuffer, thinking: '', toolCalls: [] };
          } else if (controller.signal.aborted) {
            throw err;
          } else {
            const msg = err instanceof Error ? err.message : String(err);
            const lowerMsg = msg.toLowerCase();
            if (lowerMsg.includes('does not support think') && !thinkUnsupported) {
              this.logger?.warn('agent', `Model "${stepModel}" ignores think flag — retrying cleanly`);
              thinkUnsupported = true;
              resetBeforeRetry('Retrying without thinking mode...');
              res = await runStep({
                withTools: !nativeToolsUnsupported,
                withThink: false,
                numCtx: stepNumCtx,
              });
            } else if (
              lowerMsg.includes('does not support tools') &&
              ollamaTools.length > 0 &&
              !nativeToolsUnsupported
            ) {
              this.logger?.warn('agent', `Model "${stepModel}" lacks native tool API — retrying with JSON tool prompt`);
              callbacks.onStatus(`${stepModel} lacks native tool API — activating JSON tool repair...`);
              nativeToolsUnsupported = true;
              const toolHint = toolBundle.activeTools
                .slice(0, 12)
                .map((t) => `- ${t.name}(${Object.keys(t.parameters.properties).join(', ')}): ${t.description}`)
                .join('\n');
              ollamaMessages[0] = {
                ...ollamaMessages[0],
                content: `${ollamaMessages[0].content}\n\n[TOOLS — Output <tool_call>{"name":"...","arguments":{...}}</tool_call> to invoke]\n${toolHint}`,
              };
              stepMessages = stepMessages === ollamaMessages ? ollamaMessages : [ollamaMessages[0], ...stepMessages.slice(1)];
              resetBeforeRetry('Retrying with JSON tool prompt...');
              res = await runStep({ withTools: false, withThink: !thinkUnsupported, numCtx: stepNumCtx });
            } else if (
              stepNumCtx > 8192 &&
              (lowerMsg.includes('500') || lowerMsg.includes('runner') || lowerMsg.includes('memory') || lowerMsg.includes('eof'))
            ) {
              this.logger?.warn(
                'agent',
                `Ollama failed with num_ctx=${stepNumCtx} (likely 8GB VRAM OOM) — retrying automatically at num_ctx=8192`,
                msg
              );
              callbacks.onStatus(`num_ctx ${stepNumCtx} exceeded VRAM — retrying at 8192 ctx...`);
              // Stay at 8192 for the rest of the turn instead of OOM-ing again on every step
              stepNumCtx = 8192;
              resetBeforeRetry('Retrying at a smaller context window...');
              res = await runStep({
                withTools: !nativeToolsUnsupported,
                withThink: !thinkUnsupported,
                numCtx: stepNumCtx,
              });
            } else if (lowerMsg.includes('stopped responding')) {
              // Wedged Ollama (runner hang mid-answer, usually VRAM pressure on an 8GB card once a
              // screenshot is in the context): one fresh attempt with a smaller context, then give up.
              // Only this retry runs smaller: staying small for the rest of the turn overflowed the
              // context later (replies cut off after a few tokens).
              const retryCtx = stepNumCtx > 8192 ? Math.max(8192, Math.floor(stepNumCtx / 2)) : stepNumCtx;
              this.logger?.warn('agent', `Ollama stalled on "${stepModel}" — retrying the step once at num_ctx=${retryCtx}`, msg);
              callbacks.onStatus(`Ollama stopped responding — retrying at a ${Math.round(retryCtx / 1024)}K context...`);
              resetBeforeRetry('Retrying after Ollama stalled...');
              // A wedged runner keeps the retry queued behind it: unload the model so the retry gets a
              // fresh one (bounded at 15s; a failed unload just means we retry as is).
              await this.ollama.unloadModel(config.ollamaBaseUrl, stepModel);
              const folded = ageOldToolResultsInMessages(stepMessages, { keepRecentTail: 2, minCharsToFold: 240 });
              res = await runStep({
                withTools: !nativeToolsUnsupported,
                withThink: !thinkUnsupported,
                numCtx: retryCtx,
                messages: retryCtx < stepNumCtx ? folded.messages : undefined,
              });
            } else {
              throw err;
            }
          }
        }
      } catch (outerErr) {
        if (this.steerInterrupt && !controller.signal.aborted) {
          res = { content: stepBuffer, thinking: '', toolCalls: [] };
        } else if (streamIntercept.hit && !controller.signal.aborted) {
          res = { content: stepBuffer, thinking: '', toolCalls: [] };
        } else if (controller.signal.aborted) {
          // User pressed Stop mid-stream: keep what was already streamed instead of failing the turn
          res = { content: stepBuffer, thinking: '', toolCalls: [] };
        } else {
          throw outerErr;
        }
      } finally {
        controller.signal.removeEventListener('abort', onParentAbort);
        this.steerStepAbort = null;
      }

      if (controller.signal.aborted) {
        if (res.content.trim()) finalContent += res.content;
        break;
      }

      // The user steered mid-reply: keep what was said so far as context, then re-plan with it.
      if (this.steerInterrupt) {
        this.steerInterrupt = false;
        if (stepBuffer.trim()) {
          ollamaMessages.push({ role: 'assistant', content: `${stepBuffer.trim()}\n[cut off: the user sent a new message]` });
        }
        stepBuffer = '';
        callbacks.onResetStream?.('Steering...');
        continue;
      }

      if (res.promptEvalCount && sentEstimate > 2000) {
        promptScale = Math.min(3, Math.max(1, res.promptEvalCount / sentEstimate));
      }
      finalThinking += res.thinking;
      let calls = res.toolCalls.map((c) => ({ ...c, name: canonicalToolName(c.name) }));

      if (
        calls.length === 0 &&
        (config.intelligence.jsonToolRepair || nativeToolsUnsupported) &&
        res.content
      ) {
        const robust = extractFallbackToolCallsRobust(res.content, new Set(fullToolMap.keys()));
        calls = robust.length > 0 ? robust : this.extractFallbackToolCalls(res.content, new Set(fullToolMap.keys()));
        if (calls.length > 0) {
          // Don't echo raw <tool_call>{...}</tool_call> markup into the final chat reply
          res = { ...res, content: stripToolCallMarkup(res.content) };
          toolRepairs += calls.length;
          emitRsiEvent({
            kind: 'tool_repair',
            toolName: calls[0].name,
            detail: `Recovered ${calls.length} fallback tool call(s) from text`,
          });
        }
      }

      // ---- LOST TOOL CALL: Ollama dropped a call it could not parse (often a whole file with one
      // brace missing at the end). Replay the step without native tools so the raw <tool_call>
      // text comes back as plain text, then repair and run it ourselves.
      // The same reply word for word after a nudge: the model is stuck. Nudging again does nothing
      // (one run said "Let me restart the app" three times), so ask once more in the text format.
      const replyText = (res.content || res.thinking.slice(-600)).trim();
      if (justTested) {
        justTested = false;
        const seen = observedFailure(`${res.thinking.slice(-1500)}\n${res.content}`);
        if (seen) {
          failureSeen = seen;
          failureEpoch = codeEpoch;
        }
      }
      const stuckRepeat = calls.length === 0 && promiseNudges > 0 && replyText.length > 20 && replyText === lastReplyText;
      // The nudge limit counts misses in a row: a step that does call a tool earns them back, so a
      // long build-and-test turn does not run out of nudges early.
      if (calls.length > 0) promiseNudges = 0;
      lastReplyText = replyText;
      if (
        calls.length === 0 &&
        !nativeToolsUnsupported &&
        ollamaTools.length > 0 &&
        (looksLikeLostToolCall(res) || stuckRepeat) &&
        lostCallReplays < 2
      ) {
        lostCallReplays += 1;
        this.logger?.warn('agent', `${stepModel}: ${res.evalCount} tokens but no tool call came back — replaying without native tools to recover it`);
        callbacks.onStatus('A tool call got lost on the way back from Ollama — recovering it...');
        try {
          const replay = await runStep({
            withTools: false,
            withThink: !thinkUnsupported,
            numCtx: stepNumCtx,
            replayMessages: withTextToolProtocol(stepMessages, ollamaTools),
          });
          let recovered = extractFallbackToolCallsRobust(replay.content, new Set(fullToolMap.keys()));
          if (recovered.length === 0) {
            // Not JSON in any repairable way (Python triple quotes, stray </arguments>): pull each
            // parameter out by key, using the tool's own schema.
            recovered = salvageToolCalls(
              replay.content,
              ollamaTools.map((t) => {
                const params = (t.function.parameters || {}) as { properties?: Record<string, unknown>; required?: string[] };
                return { name: t.function.name, params: Object.keys(params.properties || {}), required: params.required || [] };
              })
            );
          }
          this.logger?.info('agent', `Replay returned ${replay.content.length} chars; recovered ${recovered.length} tool call(s)`);
          if (recovered.length > 0) {
            calls = recovered.map((c) => ({ ...c, name: canonicalToolName(c.name) }));
            res = { ...replay, content: stripToolCallMarkup(replay.content) };
            toolRepairs += calls.length;
            emitRsiEvent({ kind: 'tool_repair', toolName: calls[0].name, detail: 'Recovered a tool call Ollama dropped' });
          }
        } catch (replayErr) {
          this.logger?.warn('agent', `Lost tool call replay failed: ${replayErr instanceof Error ? replayErr.message : String(replayErr)}`);
        }
      }

      // ---- CODE CAPTURE: save code the model wrote in its reply as real files ----
      if (calls.length === 0 && enforceRealFileEdits && fullToolMap.has('write_file') && res.content.includes('```')) {
        const remote = Boolean(config.collabRemote);
        const pairMode = effectiveCopilotMode === 'pair' && fullToolMap.has('propose_edit');
        const captured = captureCodeBlocks(res.content, {
          userPrompt,
          intentCreate: createIntent,
          pairMode,
          turnFiles: capturedTurnFiles,
          read: (rel) => {
            if (remote) return undefined;
            try {
              return fs.readFileSync(path.resolve(config.workspacePath, rel), 'utf8');
            } catch {
              return undefined;
            }
          },
          exists: (rel) => {
            if (remote) return false;
            try {
              return fs.existsSync(path.resolve(config.workspacePath, rel));
            } catch {
              return false;
            }
          },
        });
        const usable = captured.calls.filter((c) => fullToolMap.has(c.name));
        if (usable.length > 0) {
          calls = usable.map((c) => ({ name: c.name, arguments: c.arguments }));
          res = { ...res, content: captured.text };
          toolRepairs += usable.length;
          emitRsiEvent({
            kind: 'tool_repair',
            toolName: usable[0].name,
            detail: `Saved ${usable.length} code block(s) from the reply as file tool calls`,
          });
          this.logger?.info('agent', `Code capture: ${usable.map((c) => `${c.name} ${String(c.arguments.path)}`).join(', ')}`);
          callbacks.onResetStream?.(`Saving code to ${usable.map((c) => String(c.arguments.path)).join(', ')}...`);
        }
      }

      // ---- CODE-IN-CHAT INTERCEPTOR & REAL-FILE TOOL ENFORCER ----
      // Catches local models (like qwen2.5:7b) dumping raw code into chat instead of calling write_file / edit_file!
      if (calls.length === 0 && guardActiveThisStep && createIntent && step < maxSteps - 1) {
        const hit = streamIntercept.hit;
        const postDet = hit
          ? {
              isCodeDump: true,
              blockCount: 1,
              totalCodeLines: hit.lines || 8,
              languages: hit.language ? [hit.language] : ['code'],
            }
          : detectSubstantialCodeDumpInChat(res.content);

        if (postDet.isCodeDump) {
          codeDumpRejections += 1;
          emitRsiEvent({
            kind: 'code_dump_reject',
            detail: `Rejected raw ${postDet.languages.join('/')} code dump (${postDet.totalCodeLines} lines)`,
          });
          this.logger?.warn(
            'agent',
            `Intercepted raw ${postDet.languages.join('/')} code dump in chat (attempt ${codeDumpRejections}/2) — rejecting and instructing ${stepModel} to call write_file / edit_file`
          );

          // Wipe the leaked code draft cleanly from Chat / Code Bubble UI!
          callbacks.onResetStream?.(
            `Blocked raw code in chat — instructing ${assistantLabel} to write real files via write_file/edit_file (attempt ${codeDumpRejections}/2)...`
          );
          callbacks.onStatus(
            `Blocked raw code in chat — requiring write_file/edit_file (${codeDumpRejections}/2)...`
          );

          // Guarantee write_file & edit_file schemas are hydrated in ollamaTools!
          hydratedToolNames.add('write_file');
          hydratedToolNames.add('edit_file');
          if (effectiveCopilotMode === 'pair') hydratedToolNames.add('propose_edit');
          toolBundle = buildCompressedToolBundle({
            allTools: allModeTools,
            userPrompt,
            copilotMode: effectiveCopilotMode,
            numCtx: totalCtx,
            hydratedNames: hydratedToolNames,
            learnedBoostTools,
            windowsControlEnabled: config.windowsControlEnabled !== false,
          });
          ollamaTools = toolBundle.ollamaSchemas;

          // Record compact rejected stub + unmistakable harness corrective instruction
          ollamaMessages.push({
            role: 'assistant',
            content: `${res.content.slice(0, 220)}\n... [TRUNCATED — CODE IN CHAT REJECTED BY HARNESS]`,
          });
          ollamaMessages.push({
            role: 'user',
            content: buildCodeDumpRejectionMessage({
              workspacePath: config.workspacePath,
              activeFilePath: activeFile?.relativePath,
              copilotMode: effectiveCopilotMode,
              attempt: codeDumpRejections,
              languages: postDet.languages,
            }),
          });
          continue;
        }
      }

      if (calls.length === 0 && this.steerQueue.length > 0 && step < maxSteps + steerBonus + 1) {
        // A steer landed just as the model finished: show it the answer it gave, then the steer.
        ollamaMessages.push({ role: 'assistant', content: res.content.slice(0, 2000) });
        if (step >= maxSteps + steerBonus - 1) steerBonus += 1;
        continue;
      }

      if (
        calls.length === 0 &&
        lostCallRetries < 2 &&
        ollamaTools.length > 0 &&
        step < maxSteps - 1 &&
        looksLikeLostToolCall(res)
      ) {
        // The model generated a lot but nothing usable came back: almost always a huge tool call
        // (a whole file) whose JSON Ollama could not parse and dropped.
        lostCallRetries += 1;
        grantSteps(1);
        this.logger?.warn(
          'agent',
          `${stepModel} generated ${res.evalCount} tokens (${res.doneReason}) but no text or tool call came back — asking it to retry (${lostCallRetries}/2)`
        );
        callbacks.onStatus('The last tool call was lost (too long or malformed) — asking Otto to retry...');
        ollamaMessages.push({ role: 'assistant', content: res.content.trim() ? res.content.slice(0, 600) : '[no readable reply]' });
        ollamaMessages.push({ role: 'user', content: buildLostCallNudge(res.doneReason) });
        continue;
      }

      // The model names a tool it was not given ("I need spawn_ottobot… but I don't see it") and calls nothing:
      // it knows the tool from the deferred catalog but never calls tool_search. Load it and let it call it.
      if (calls.length === 0 && autoHydrations < 2 && step < budgetCap - 1) {
        const active = new Set(ollamaTools.map((t) => t.function.name));
        const said = `${res.content}\n${res.thinking}`;
        const named = allModeTools
          .map((t) => t.name)
          .filter((n) => !active.has(n) && n.includes('_') && new RegExp(`\\b${n}\\b`).test(said))
          .slice(0, 6);
        if (named.length > 0) {
          autoHydrations += 1;
          grantSteps(1);
          for (const n of named) hydratedToolNames.add(n);
          toolBundle = buildCompressedToolBundle({
            allTools: allModeTools,
            userPrompt,
            copilotMode: effectiveCopilotMode,
            numCtx: totalCtx,
            hydratedNames: hydratedToolNames,
            learnedBoostTools,
            windowsControlEnabled: config.windowsControlEnabled !== false,
          });
          ollamaTools = toolBundle.ollamaSchemas;
          this.logger?.info('agent', `${stepModel} named tool(s) it was not given (${named.join(', ')}) — loaded them`);
          callbacks.onStatus(`Loading ${named.join(', ')} for Otto...`);
          ollamaMessages.push({ role: 'assistant', content: res.content.trim() ? res.content.slice(0, 600) : `I need ${named.join(', ')}.` });
          ollamaMessages.push({
            role: 'user',
            content: `[HARNESS] ${named.join(', ')} ${named.length > 1 ? 'are' : 'is'} now loaded in your tools. Call ${named.length > 1 ? 'them' : 'it'} now with a real tool call; do not describe the call.`,
          });
          continue;
        }
      }

      if (
        calls.length === 0 &&
        promiseNudges < 3 &&
        ollamaTools.length > 0 &&
        step < maxSteps - 1 &&
        // No visible text? Then judge the thinking ("I need to call stop_process…" and nothing after).
        (endsWithUnkeptPromise(res.content.trim() ? res.content : res.thinking.slice(-600)) ||
          endsNamingOwnTool(res.content.trim() ? res.content : res.thinking.slice(-600), ollamaTools.map((t) => t.function.name)))
      ) {
        promiseNudges += 1;
        grantSteps(1);
        this.logger?.warn('agent', `${stepModel} announced a step but called no tool — nudging (${promiseNudges}/3)`);
        callbacks.onStatus('Otto said what it would do but did not do it — nudging...');
        ollamaMessages.push({ role: 'assistant', content: res.content.slice(0, 600) });
        ollamaMessages.push({
          role: 'user',
          content: buildPromiseNudge(
            ollamaTools.map((t) => t.function.name),
            relaunchExample(res.content.trim() ? res.content : res.thinking.slice(-600), lastLaunchCommand)
          ),
        });
        finalContent = res.content.trim() ? res.content : finalContent;
        continue;
      }

      if (calls.length === 0 && launchState === 'crashed' && relaunchNudges < 2 && step < maxSteps - 2) {
        relaunchNudges += 1;
        grantSteps(1);
        this.logger?.warn('agent', `${stepModel} tried to finish while its program was crashed — nudging (${relaunchNudges}/2)`);
        callbacks.onStatus('The program crashed last run — asking Otto to relaunch and check it...');
        ollamaMessages.push({ role: 'assistant', content: res.content.slice(0, 600) });
        ollamaMessages.push({ role: 'user', content: buildRelaunchNudge() });
        continue;
      }

      if (
        calls.length === 0 &&
        sawProgram &&
        !lookedAtProgram &&
        !lookNudged &&
        step < maxSteps - 1 &&
        /\b(check|verify|confirm|test|looks? right|make sure|works?)\b/i.test(userPrompt)
      ) {
        lookNudged = true;
        grantSteps(3);
        callbacks.onStatus('Otto has not looked at the program yet — asking it to check...');
        ollamaMessages.push({ role: 'assistant', content: res.content.slice(0, 600) });
        ollamaMessages.push({
          role: 'user',
          content:
            '[HARNESS] You were asked to check the program, but you never looked at it. Start it again if you closed it, call check_process with screenshot=true, test what was asked with interact_process, then close it with stop_process.',
        });
        continue;
      }

      if (calls.length === 0 && openBotQuestion && !questionNudged) {
        questionNudged = true;
        grantSteps(4);
        this.logger?.warn('agent', `${stepModel} tried to finish with an Ottobot question unanswered — nudging`);
        callbacks.onStatus('An Ottobot asked Otto a question — asking Otto to answer it...');
        ollamaMessages.push({ role: 'assistant', content: res.content.slice(0, 600) });
        ollamaMessages.push({
          role: 'user',
          content: `[HARNESS] ${openBotQuestion} asked you a question and is waiting. You are the lead: answer it yourself now with send_agent_message (to its id), then call wait_for_ottobots and check the result. Do not just describe the answer.`,
        });
        continue;
      }

      if (calls.length === 0 && ollamaTools.length > 0 && (pageCheckNudges < 2 || !testRunNudged) && step < budgetCap - 2 && config.workspacePath) {
        const changed = changedSince(config.workspacePath, turnStartedAt);
        const pageIssues = pageCheckNudges < 2 ? checkWebPages(config.workspacePath, changed) : [];
        if (pageIssues.length > 0) {
          pageCheckNudges += 1;
          grantSteps(4);
          this.logger?.warn('agent', `${stepModel} tried to finish with web page problems — nudging (${pageCheckNudges}/2): ${pageIssues[0]}`);
          callbacks.onStatus(`Otto's page check found ${pageIssues.length} problem(s) — asking Otto to fix them...`);
          ollamaMessages.push({ role: 'assistant', content: res.content.slice(0, 600) });
          ollamaMessages.push({
            role: 'user',
            content: `[HARNESS] Before you finish: Otto checked the web pages in this folder and found problems that stop them from working in a browser:\n${pageIssues.map((i) => `- ${i}`).join('\n')}\nFix them now, then finish. Do not report the page as working until they are fixed.`,
          });
          continue;
        }
        const tests = changed.filter(isTestFile);
        const lastCodeChange = Math.max(
          0,
          ...changed.filter((f) => isCodeFile(f)).map((f) => {
            try {
              return fs.statSync(path.join(config.workspacePath, f)).mtimeMs;
            } catch {
              return 0;
            }
          })
        );
        if (!testRunNudged && tests.length > 0 && lastCodeChange > lastTestRunAt) {
          testRunNudged = true;
          grantSteps(3);
          this.logger?.warn('agent', `${stepModel} tried to finish without running the tests after the last change — nudging`);
          callbacks.onStatus('The tests have not run since the last change — asking Otto to run them...');
          ollamaMessages.push({ role: 'assistant', content: res.content.slice(0, 600) });
          ollamaMessages.push({
            role: 'user',
            content: `[HARNESS] Before you finish: the code changed after the tests last ran${lastTestRunAt ? '' : ' (they never ran this turn)'}. Run them now (${tests.slice(0, 3).join(', ')}) and fix any failure, then report the real result.`,
          });
          continue;
        }
      }

      if (calls.length === 0 && failureSeen && failureEpoch === codeEpoch && !failureNudged && step < budgetCap - 2) {
        failureNudged = true;
        grantSteps(5);
        this.logger?.warn('agent', `${stepModel} tried to finish after seeing a feature fail — nudging: ${failureSeen}`);
        callbacks.onStatus('Otto saw a feature fail while testing — asking it to fix it...');
        ollamaMessages.push({ role: 'assistant', content: res.content.slice(0, 600) });
        ollamaMessages.push({ role: 'user', content: buildObservedFailureNudge(failureSeen) });
        continue;
      }

      if (calls.length === 0 && sawProgram && epochAtLaunch !== -1 && codeEpoch !== epochAtLaunch && !retestNudged && step < budgetCap - 2) {
        retestNudged = true;
        grantSteps(6);
        this.logger?.warn('agent', `${stepModel} tried to finish with code changed after its last run — nudging to relaunch`);
        callbacks.onStatus('The code changed after the last test run — asking Otto to run it again...');
        ollamaMessages.push({ role: 'assistant', content: res.content.slice(0, 600) });
        ollamaMessages.push({
          role: 'user',
          content:
            '[HARNESS] You changed the code after the last time you started the program, so the version you are describing has never run. Stop the old one, start it again, and test the features you changed with interact_process before you finish. Report only what you saw in this new run.',
        });
        continue;
      }

      if (calls.length === 0 && sawProgram && featureChecks.length > 0 && featureNudges < 3 && step < budgetCap - 2) {
        const missing = untestedFeatures(featureChecks, sentKinds);
        if (missing.length > 0) {
          featureNudges += 1;
          grantSteps(Math.min(6, 2 + missing.length));
          this.logger?.warn('agent', `${stepModel} tried to finish with ${missing.length} requested feature(s) untested — nudging (${featureNudges}/3)`);
          callbacks.onStatus(`${missing.length} requested feature(s) not tested yet — asking Otto to test them...`);
          ollamaMessages.push({ role: 'assistant', content: res.content.slice(0, 600) });
          ollamaMessages.push({
            role: 'user',
            content: buildFeatureTestNudge(missing, this.tools.processes.list().some((p) => p.exitCode === null)),
          });
          continue;
        }
      }

      if (
        calls.length === 0 &&
        !proceedNudged &&
        ollamaTools.length > 0 &&
        step < maxSteps - 1 &&
        asksPermissionToProceed(res.content) &&
        isDirectBuildRequest(userPrompt)
      ) {
        proceedNudged = true;
        grantSteps(1);
        callbacks.onStatus('Otto asked to go ahead with what was already asked — continuing...');
        ollamaMessages.push({ role: 'assistant', content: res.content.slice(0, 600) });
        ollamaMessages.push({
          role: 'user',
          content: '[HARNESS] Yes: the user already asked you to do this, so do not ask for permission. Carry out the plan now with tool calls.',
        });
        continue;
      }

      if (
        calls.length === 0 &&
        !closeNudged &&
        step < maxSteps - 1 &&
        /\b(close|stop|quit|shut)\b/i.test(userPrompt) &&
        this.tools.processes.list().some((p) => p.exitCode === null)
      ) {
        closeNudged = true;
        grantSteps(1);
        const open = this.tools.processes.list().filter((p) => p.exitCode === null).map((p) => p.id);
        callbacks.onStatus('The program is still open — asking Otto to close it...');
        ollamaMessages.push({ role: 'assistant', content: res.content.slice(0, 600) });
        ollamaMessages.push({
          role: 'user',
          content: `[HARNESS] You were asked to close the program when done, but ${open.join(', ')} is still running. Call stop_process for it now, then give your final answer (do not claim it was closed before it is).`,
        });
        continue;
      }

      if (calls.length === 0) {
        // Completion Verification Gate: catch premature stop while unresolved compiler errors remain
        const nudge = horizonLedger?.getContinuationNudgeIfIncomplete({
          step,
          maxSteps,
          hadUnresolvedDiagError,
          editedAnyFile,
        });
        if (nudge) {
          emitRsiEvent({ kind: 'horizon_nudge', detail: 'Nudged model to fix remaining diagnostics before concluding' });
          callbacks.onStatus('Unresolved errors remain — nudging Otto to finish fixing...');
          ollamaMessages.push({ role: 'assistant', content: res.content.slice(0, 600) });
          ollamaMessages.push({ role: 'user', content: nudge });
          continue;
        }
        // Stop hook: a project check (tests, lint) can send the agent back to work, at most twice.
        if (hooksOn && stopHookRounds < 2 && step < maxSteps - 1 && this.hooks!.has('Stop', config.workspacePath, trustedHooks)) {
          callbacks.onStatus('Running Stop hooks...');
          const stopRes = await this.hooks!.run(
            'Stop',
            { editedFiles: [...turnFilesEdited], answer: res.content.slice(0, 4000) },
            config.workspacePath,
            trustedHooks,
            controller.signal
          );
          if (stopRes.block) {
            stopHookRounds += 1;
            callbacks.onStatus('A Stop hook found a problem — continuing...');
            ollamaMessages.push({ role: 'assistant', content: res.content.slice(0, 600) });
            ollamaMessages.push({ role: 'user', content: `[STOP HOOK] Not done yet. Fix this before finishing:\n${stopRes.block}` });
            continue;
          }
        }
        // Keep earlier step narration if the concluding step produced no text of its own
        finalContent = res.content.trim() ? res.content : finalContent;
        break;
      }

      ollamaMessages.push({
        role: 'assistant',
        content: res.content,
        tool_calls: calls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })),
      });

      // Pre-execute pure read-only batches concurrently when the model requests multiple reads in one step
      // (cuts multi-file research wall-clock time while preserving exact result order below).
      const preExecuted = new Map<number, ReturnType<ToolEngine['executeTool']>>();
      if (calls.length > 1 && !hooksOn && config.safety.preset !== 'strict') {
        const canBatchAll = calls.every((c) => {
          if (!PARALLEL_SAFE_READ_TOOLS.has(c.name)) return false;
          const d = fullToolMap.get(c.name);
          if (!d) return false;
          const pol = config.safety.toolPolicies?.[c.name];
          return pol !== 'ask' && pol !== 'deny';
        });
        if (canBatchAll) {
          const seenInBatch = new Set<string>();
          for (let ci = 0; ci < calls.length; ci++) {
            const c = calls[ci];
            const d = fullToolMap.get(c.name)!;
            const repaired = config.intelligence.jsonToolRepair !== false ? repairToolCallArguments(d, c.arguments) : { ok: true, args: c.arguments };
            if (!repaired.ok) continue;
            const bSig = `${c.name}@${mutationEpoch}:${stableStringify(repaired.args)}`;
            if ((seenToolSignatures.get(bSig) || 0) >= 1 || seenInBatch.has(bSig)) continue;
            seenInBatch.add(bSig);
            preExecuted.set(
              ci,
              this.tools.executeTool(config, d, repaired.args, false, controller.signal).catch((e) => ({
                status: 'error' as const,
                result: e instanceof Error ? e.message : String(e),
                durationMs: 0,
              }))
            );
          }
          if (preExecuted.size > 1) {
            callbacks.onStatus(`Reading ${preExecuted.size} sources in parallel...`);
          }
        }
      }

      let loopTriggered = false;
      for (let callIdx = 0; callIdx < calls.length; callIdx++) {
        const call = calls[callIdx];
        const def = fullToolMap.get(call.name);
        if (!def) {
          // Unknown or misspelled tool: say so with the closest real names instead of a bare failure.
          toolRepairs += 1;
          stuckFailures += 1;
          const near = closestToolNames(call.name, [...fullToolMap.keys()]);
          ollamaMessages.push({
            role: 'tool',
            tool_name: call.name,
            content: `Error: there is no tool named "${call.name}".${near.length ? ` Did you mean ${near.map((n) => `"${n}"`).join(' or ')}?` : ''} Call tool_search to find the right tool, or answer without one.`,
          });
          continue;
        }
        // Schema-guided argument alias normalization & type coercion (huge win for 4B-14B models)
        let callArgs = call.arguments;
        if (def && config.intelligence.jsonToolRepair !== false) {
          const argRepair = repairToolCallArguments(def, call.arguments);
          callArgs = argRepair.args;
          if (argRepair.repairs.length > 0) {
            toolRepairs += 1;
            emitRsiEvent({
              kind: 'tool_repair',
              toolName: call.name,
              detail: argRepair.repairs.join(', '),
            });
          }
          if (!argRepair.ok && argRepair.hint) {
            toolRepairs += 1;
            stuckFailures += 1;
            ollamaMessages.push({
              role: 'tool',
              tool_name: call.name,
              content: argRepair.hint,
            });
            continue;
          }
        }

        // Mutating calls are keyed without the epoch (an identical write/edit is always a loop);
        // read/verify calls are keyed per epoch so re-reading a file or re-running tests after an
        // edit is allowed instead of being blocked by the anti-loop guard.
        const sig = FILE_MUTATING_TOOLS.has(call.name)
          ? `${call.name}:${stableStringify(callArgs)}`
          : `${call.name}@${mutationEpoch}:${stableStringify(callArgs)}`;
        const count = (seenToolSignatures.get(sig) || 0) + 1;
        seenToolSignatures.set(sig, count);

        if (count >= (POLLING_TOOLS.has(call.name) ? POLLING_REPEAT_LIMIT : 2)) {
          loopTriggered = true;
          repeatedToolBlocks += 1;
          emitRsiEvent({
            kind: 'repeated_tool_block',
            toolName: call.name,
            ...hashAndPreviewArgs(callArgs),
          });
          if (lastCompressedToolCall && lastCompressedToolCall.tool === call.name && rsiSelfTuningActive) {
            this.harnessRsi!.recordCompressionMiss(config.workspacePath, lastCompressedToolCall.snippet);
            emitRsiEvent({ kind: 'compression_miss', toolName: call.name });
          }
          ollamaMessages.push({
            role: 'tool',
            tool_name: call.name,
            content: FILE_MUTATING_TOOLS.has(call.name)
              ? `[HARNESS ANTI-LOOP GUARD]: You already made exactly this ${call.name} call, so the file already holds this content and writing it again changes nothing. If something still fails, the cause is somewhere else: read the latest error output again line by line (the failing assertion and the values it compared) and change something different.`
              : toolSigResults.has(sig)
              ? `[HARNESS ANTI-LOOP GUARD]: You already ran ${call.name} with identical arguments and it worked; it returned: "${toolSigResults.get(sig)}". That step is done, so do not repeat it or say you are about to do it. Go on to the next step of the user's request.`
              : `[HARNESS ANTI-LOOP GUARD]: You already ran ${call.name} with identical arguments. Do NOT repeat it. Synthesize your answer from the data already gathered or inspect a different symbol/file.`,
          });
          continue;
        }

        const rec: ToolCallRecord = {
          id: `tc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: call.name,
          arguments: callArgs,
          status: 'running',
          source: def?.category === 'mcp' ? 'mcp' : def?.builtin ? 'builtin' : 'custom',
        };
        toolRecords.push(rec);
        callbacks.onToolUpdate({ ...rec });

        if (!def) {
          rec.status = 'error';
          rec.result = `Tool "${call.name}" is unavailable in current mode (${copilotMode || 'chat'}).`;
          callbacks.onToolUpdate({ ...rec });
        } else {
          callbacks.onStatus(`${describeToolStatus(call.name, callArgs)}...`);
          const pre =
            hooksOn && this.hooks!.has('PreToolUse', config.workspacePath, trustedHooks)
              ? await this.hooks!.run('PreToolUse', { tool: call.name, args: callArgs }, config.workspacePath, trustedHooks, controller.signal)
              : {};
          // Waiting on Ottobots can take minutes: keep the status saying what each one is doing.
          const botTicker =
            call.name === 'wait_for_ottobots' && this.rabbitManager
              ? setInterval(() => {
                  const now = this.rabbitManager?.activitySummary();
                  if (now) callbacks.onStatus(`Waiting for Ottobots: ${now}`);
                }, 1500)
              : null;
          const execRes = pre.block
            ? { status: 'error' as const, result: `Blocked by a PreToolUse hook: ${pre.block}`, durationMs: 0 }
            : preExecuted.has(callIdx)
              ? await preExecuted.get(callIdx)!
              : await this.tools.executeTool(config, def, callArgs, false, controller.signal).finally(() => {
                  if (botTicker) clearInterval(botTicker);
                });
          if (
            execRes.status === 'completed' &&
            FILE_MUTATING_TOOLS.has(call.name) &&
            !execRes.result.startsWith('Edit failed:')
          ) {
            mutationEpoch += 1;
            codeEpoch += 1;
          }
          // "Edit failed: target snippet not found" comes back as a completed call; show it as failed.
          rec.status = execRes.status === 'completed' && execRes.result.startsWith('Edit failed:') ? 'error' : execRes.status;
          rec.result = execRes.result;
          if (execRes.status === 'completed') toolSigResults.set(sig, execRes.result.replace(/\s+/g, ' ').slice(0, 240));
          // run_shell hands GUI launches to start_process: track them as launches.
          const launchName =
            call.name === 'run_shell' && execRes.result.startsWith('[Otto ran this with start_process') ? 'start_process' : call.name;
          launchState = nextLaunchState(launchState, launchName, execRes.result);
          if ((launchName === 'start_process' || launchName === 'check_process') && /Open windows: "/.test(execRes.result)) sawProgram = true;
          if (call.name === 'interact_process' || (call.name === 'check_process' && callArgs.screenshot === true)) lookedAtProgram = true;
          if (launchName === 'start_process') {
            lastLaunchCommand = String(callArgs.command || '') || lastLaunchCommand;
            // Code changed since the last launch: earlier tests no longer count.
            if (epochAtLaunch !== -1 && epochAtLaunch !== codeEpoch) sentKinds = {};
            epochAtLaunch = codeEpoch;
          }
          if (call.name === 'interact_process' || (call.name === 'check_process' && callArgs.screenshot === true)) justTested = true;
          if (call.name === 'run_tests' || (call.name === 'run_shell' && isTestCommand(String(callArgs.command || '')))) lastTestRunAt = Date.now();
          const pageErr = /The page's JavaScript failed: ([^\n]*?)\. Code after/.exec(execRes.result);
          if (pageErr && (launchName === 'start_process' || call.name === 'check_process' || call.name === 'interact_process')) {
            failureSeen = `The page's JavaScript failed: ${pageErr[1]}`;
            failureEpoch = codeEpoch;
          }
          if (call.name === 'interact_process') {
            noEffectStreak = execRes.result.includes('the input had no visible effect') ? noEffectStreak + 1 : 0;
            if (noEffectStreak >= 3) {
              execRes.result =
                `[HARNESS] ${noEffectStreak} inputs in a row changed nothing in the window. Stop guessing nearby coordinates. ` +
                'Look at the latest screenshot again and use the centre of the element as you see it there, or read the code (HTML/CSS layout, widget placement, event handlers) to find out why it does not react, fix it and restart the program.\n' +
                execRes.result;
              rec.result = execRes.result;
            }
          }
          {
            const q = /\[(.+?) is asking YOU \(the lead\) a question/.exec(execRes.result);
            if (q) openBotQuestion = q[1];
            else if (call.name === 'wait_for_ottobots' && /question above is for you/.test(execRes.result)) openBotQuestion = 'An Ottobot';
            if ((call.name === 'send_agent_message' && String(callArgs.to || '').toLowerCase() !== 'otto') || call.name === 'message_ottobot') openBotQuestion = '';
          }
          if (call.name === 'interact_process' && execRes.result.includes('the input had no visible effect')) {
            const acts = Array.isArray(callArgs.actions) ? (callArgs.actions as unknown[]).map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(', ') : String(callArgs.actions ?? '');
            failureSeen = `Nothing in the window changed after the input ${acts.slice(0, 120)}`;
            failureEpoch = codeEpoch;
          }
          if (call.name === 'interact_process' && /^Sent \d+ action/.test(execRes.result)) {
            for (const [k, c] of Object.entries(countActionKinds(parseInputActions(callArgs.actions).actions)) as [ActionKind, number][]) {
              sentKinds[k] = (sentKinds[k] || 0) + c;
            }
          }
          if (featureChecks.length > 0 && (call.name === 'interact_process' || (launchName === 'start_process' && /Open windows: "/.test(execRes.result)))) {
            const left = untestedFeatures(featureChecks, sentKinds);
            const featureNote = left.length
              ? `[Requested features not tested yet: ${left.map((f) => `"${f.label}" (${describeNeeds(f)})`).join('; ')}]`
              : '[Every requested feature has had input sent. Check the screenshots show each one working before you report it.]';
            execRes.result = `${featureNote}\n${execRes.result}`;
            rec.result = execRes.result;
          }
          if (launchName === 'start_process' && !verifyBonusGiven) {
            verifyBonusGiven = true;
            // Look, test each requested feature, fix and retest, close.
            grantSteps(Math.min(16, 8 + 2 * featureChecks.length));
          }
          rec.durationMs = execRes.durationMs;
          if (execRes.status === 'completed' && hooksOn && this.hooks!.has('PostToolUse', config.workspacePath, trustedHooks)) {
            const post = await this.hooks!.run(
              'PostToolUse',
              { tool: call.name, args: callArgs, result: execRes.result },
              config.workspacePath,
              trustedHooks,
              controller.signal
            );
            if (post.block) rec.result += `\n\n[PostToolUse hook flagged this]\n${post.block}`;
            else if (post.context) rec.result += `\n\n[PostToolUse hook]\n${post.context}`;
          }

          const callPathArg = typeof callArgs.path === 'string' ? callArgs.path : undefined;
          const isReadTool =
            call.name === 'read_file' ||
            call.name === 'file_outline' ||
            call.name === 'git_blame_lines';
          if (isReadTool && execRes.status === 'completed' && callPathArg) {
            turnFilesRead.add(callPathArg);
          }

          const toolOk = execRes.status === 'completed' && !execRes.result.startsWith('Edit failed:');
          emitRsiEvent({
            kind: 'tool_call',
            toolName: call.name,
            ok: toolOk,
            fileBasename: callPathArg ? path.basename(callPathArg) : undefined,
            ...hashAndPreviewArgs(callArgs),
          });
          if (toolOk) {
            cleanToolSequence.push({ name: call.name, arguments: callArgs });
            if (rsiSelfTuningActive && searchHydratedTools.has(call.name)) {
              this.harnessRsi!.recordToolSearchSuccess(config.workspacePath, {
                toolName: call.name,
                prompt: userPrompt,
                fileExt: activeExt,
                mode: effectiveCopilotMode || 'chat',
              });
            }
          }

          if (call.name === 'horizon_update_plan' && execRes.status === 'completed') {
            const tasks = parseTaskItems(callArgs.items);
            if (tasks.length > 0) callbacks.onTasks?.(tasks);
          }

          // Mid-turn Deferred Tool Schema Hydration: when Otto calls `tool_search`, promote matched tools into `ollamaTools`!
          if (call.name === 'tool_search' && execRes.status === 'completed') {
            const q = String(callArgs.query || '');
            // Rank over the tools this turn's mode can actually run, skipping ones already loaded,
            // and tell the model exactly those (the engine's own answer ignores the mode).
            const alreadyActive = new Set(toolBundle.activeTools.map((t) => t.name));
            const matched = rankToolsForQuery(allModeTools, q, 8, { explicit: true })
              .filter((m) => !alreadyActive.has(m.name))
              .slice(0, 5);
            for (const m of matched) {
              hydratedToolNames.add(m.name);
              searchHydratedTools.add(m.name);
            }
            // Keep at most 8 search-loaded tools: drop the oldest ones first.
            const searchLoaded = [...searchHydratedTools].filter((n) => hydratedToolNames.has(n));
            for (const old of searchLoaded.slice(0, Math.max(0, searchLoaded.length - 8))) hydratedToolNames.delete(old);
            rec.result = matched.length
              ? `Loaded ${matched.length} tool(s) for your next step:\n` +
                matched
                  .map(
                    (t) =>
                      `- ${t.name}(${Object.entries(t.parameters.properties || {})
                        .map(([k, p]) => `${k}:${p.type}`)
                        .join(', ')}): ${t.description}`
                  )
                  .join('\n')
              : `No other tools match "${q}" in this mode. Already loaded: ${[...alreadyActive].join(', ')}.`;
            toolBundle = buildCompressedToolBundle({
              allTools: allModeTools,
              userPrompt,
              // Must match the turn's routed mode (instinct ask/plan -> guide), not the raw UI mode
              copilotMode: effectiveCopilotMode,
              numCtx: totalCtx,
              hydratedNames: hydratedToolNames,
              learnedBoostTools,
              windowsControlEnabled: config.windowsControlEnabled !== false,
            });
            ollamaTools = toolBundle.ollamaSchemas;
          }

          // Auto Post-Edit Diagnostics Self-Healing Loop:
          // Immediately check compiler/syntax errors after write_file / edit_file so Otto fixes issues in the same turn!
          let activeDiagErrorsThisStep: string[] | undefined;
          if (
            execRes.status === 'completed' &&
            !execRes.result.startsWith('Edit failed:') &&
            (call.name === 'edit_file' || call.name === 'write_file' || call.name === 'replace_symbol') &&
            this.diagnostics &&
            !config.collabRemote &&
            typeof callArgs.path === 'string'
          ) {
            try {
              callbacks.onStatus('Verifying edit with compiler diagnostics...');
              const editedAbs = callArgs.path;
              turnFilesEdited.add(editedAbs);
              const diags = await this.diagnostics.runWorkspaceCheck(config.workspacePath, editedAbs);
              const matchesAnyEdited = (d: { filePath: string; relativePath: string }) => {
                for (const ef of turnFilesEdited) {
                  if (
                    d.filePath.toLowerCase().endsWith(ef.replace(/\//g, '\\').toLowerCase()) ||
                    d.relativePath.toLowerCase().endsWith(ef.replace(/\\/g, '/').toLowerCase())
                  ) {
                    return true;
                  }
                }
                return false;
              };
              const relevant = diags.filter((d) => d.severity === 'error' && matchesAnyEdited(d));
              if (relevant.length > 0) {
                hadUnresolvedDiagError = true;
                diagErrorCount += relevant.length;
                stuckFailures += 1;
                const firstDiag = relevant[0];
                const errSnippet = `${firstDiag.code || 'Error'}: ${firstDiag.message}`;
                const errTemplate = normalizeErrorTemplate(call.name, firstDiag.code, firstDiag.message);
                turnErrorTemplates.add(errTemplate);
                lastErrorInfo = {
                  tool: call.name,
                  snippet: errSnippet,
                  code: firstDiag.code,
                  template: errTemplate,
                  file: editedAbs,
                };
                emitRsiEvent({
                  kind: 'diagnostic_error',
                  toolName: call.name,
                  ok: false,
                  diagCode: firstDiag.code,
                  errorTemplate: errTemplate,
                  fileBasename: path.basename(editedAbs),
                  errorBody: relevant
                    .slice(0, 4)
                    .map((d) => `${d.relativePath}:${d.line} [${d.code || d.source}] ${d.message}`)
                    .join(' | '),
                });
                const summary = relevant
                  .slice(0, 6)
                  .map((d) => `- ${d.relativePath}:${d.line}:${d.col} [${d.code || d.source}] ${d.message}`)
                  .join('\n');
                activeDiagErrorsThisStep = relevant
                  .slice(0, 3)
                  .map((d) => `${d.relativePath}:${d.line} [${d.code || 'ERR'}] ${d.message}`);
                const rsiMatches = buildMidTurnRsiMatches(errTemplate, editedAbs);
                rec.result += `\n\n[AUTO-DIAGNOSTICS — ${relevant.length} error(s) detected after your edit. Fix them now before concluding:]\n${summary}${rsiMatches ? `\n\n${rsiMatches}` : ''}`;
              } else {
                activeDiagErrorsThisStep = [];
                // Adaptive RSI Lesson Extraction: ONLY when a real failure was followed by a verified clean fix!
                if (lastErrorInfo) {
                  recoveredCount += 1;
                  const evidence =
                    call.name === 'edit_file'
                      ? `replace "${String(callArgs.target || '').replace(/\s+/g, ' ').trim().slice(0, 80)}" -> "${String(callArgs.replacement || '').replace(/\s+/g, ' ').trim().slice(0, 110)}"`
                      : `write_file ${path.basename(editedAbs)} (${String(callArgs.content || '').slice(0, 120).replace(/\s+/g, ' ')})`;
                  lastEvidenceSummary = evidence;

                  if (config.intelligence.reflexionEnabled !== false && this.reflexion) {
                    const epRuleIds = Array.from(activeErrorEpisodes.get(lastErrorInfo.template) || []);
                    if (epRuleIds.length > 0) {
                      const outcome = this.reflexion.recordRuleOutcome(
                        config.workspacePath,
                        epRuleIds,
                        lastErrorInfo.template,
                        true
                      );
                      activeErrorEpisodes.delete(lastErrorInfo.template);
                      if (outcome.affectedIds.length > 0) {
                        callbacks.onRsiRuleHelped?.({
                          ruleIds: outcome.affectedIds,
                          template: lastErrorInfo.template,
                        });
                      }
                    }

                    const recRes = this.reflexion.recordErrorRecovery(
                      config.workspacePath,
                      lastErrorInfo.tool,
                      lastErrorInfo.snippet,
                      lastErrorInfo.file,
                      evidence,
                      lastErrorInfo.code
                    );
                    if (recRes.rule && config.intelligence.rsiJudgeOnFailure === true) {
                      pendingPolishLessons.push({
                        ruleId: recRes.rule.id,
                        template: lastErrorInfo.template,
                        evidence,
                      });
                    }
                  }

                  if (rsiSelfTuningActive) {
                    this.harnessRsi!.harvestShadowCase(config.workspacePath, {
                      errorTemplate: lastErrorInfo.template,
                      toolName: lastErrorInfo.tool,
                      fileRel: path.relative(config.workspacePath, editedAbs).replace(/\\/g, '/'),
                      promptPreview: userPrompt,
                      errorSnippet: lastErrorInfo.snippet,
                      fixEvidence: evidence,
                      model: stepModel,
                    });
                  }

                  emitRsiEvent({
                    kind: 'error_recovery',
                    toolName: call.name,
                    ok: true,
                    diagCode: lastErrorInfo.code,
                    errorTemplate: lastErrorInfo.template,
                    fileBasename: path.basename(editedAbs),
                    detail: evidence,
                  });
                  lastErrorInfo = null;
                }
                hadUnresolvedDiagError = false;
                stuckFailures = 0;
              }
            } catch {
              // diagnostics are best-effort
            }
          }

          if (call.name === 'edit_file' || call.name === 'write_file' || call.name === 'replace_symbol') {
            if (execRes.status === 'completed' && !execRes.result.startsWith('Edit failed:')) {
              editedAnyFile = true;
              if (callPathArg) {
                turnFilesEdited.add(callPathArg);
                // Code capture: a program re-pasted into a later reply maps to this file, not a new one.
                const rel = path.isAbsolute(callPathArg)
                  ? path.relative(config.workspacePath, callPathArg).replace(/\\/g, '/')
                  : callPathArg.replace(/\\/g, '/').replace(/^\.\//, '');
                const ext = path.extname(rel).slice(1).toLowerCase();
                if (ext && !rel.startsWith('..')) capturedTurnFiles.set(ext, rel);
              }
            } else {
              editFailures += 1;
              stuckFailures += 1;
              const errTemplate = normalizeErrorTemplate(call.name, undefined, execRes.result.slice(0, 140));
              turnErrorTemplates.add(errTemplate);
              lastErrorInfo = {
                tool: call.name,
                snippet: execRes.result.slice(0, 140),
                template: errTemplate,
                file: callPathArg,
              };
              const rsiMatches = buildMidTurnRsiMatches(errTemplate, callPathArg);
              if (rsiMatches) {
                rec.result += `\n\n${rsiMatches}`;
              }
            }
          } else if (execRes.status === 'error') {
            stuckFailures += 1;
          } else if (execRes.status === 'completed') {
            stuckFailures = Math.max(0, stuckFailures - 1);
          }

          horizonLedger?.recordToolOutcome({
            toolName: call.name,
            args: callArgs,
            ok: toolOk,
            activeDiagErrors: activeDiagErrorsThisStep,
          });

          callbacks.onToolUpdate({ ...rec });
        }

        // Semantic Tool Output Compression (with workspace-learned high-signal patterns!)
        const toolCap = Math.min(5200, Math.round(totalCtx * 1.25));
        const rawToolOut = rec.result || '';
        const wasCompressed =
          config.intelligence.compressToolOutputs !== false && rawToolOut.length > toolCap;
        const compressedOut =
          config.intelligence.compressToolOutputs !== false
            ? compressToolOutput(call.name, rawToolOut, toolCap, workspaceCompressorPatterns)
            : rawToolOut.slice(0, toolCap);
        if (wasCompressed) {
          lastCompressedToolCall = { tool: call.name, snippet: rawToolOut.slice(-900) };
        }
        ollamaMessages.push({
          role: 'tool',
          tool_name: call.name,
          content: compressedOut,
        });
        // Screenshots from a tool: a vision model sees them as images, anything else gets told it can't.
        const toolImgs = this.tools.takeToolImages();
        if (toolImgs.length > 0) {
          if (await this.modelSeesImages(config.ollamaBaseUrl, chosenModel)) {
            ollamaMessages.push({ role: 'user', content: `[Image from ${call.name}: look at it to verify the result]`, images: toolImgs.slice(0, 2).map((i) => i.base64) });
          } else {
            const last = ollamaMessages[ollamaMessages.length - 1];
            last.content += '\n(This model cannot see images: judge from the window titles and output instead.)';
          }
        }
      }

      // Ottobot questions and reports that arrived during this step: show them now, not next turn.
      if (this.rabbitManager?.hasUnreadLeadReports() && !controller.signal.aborted) {
        const inbox = this.rabbitManager.formatUnreadLeadInbox();
        const digest = this.rabbitManager.getComms()?.takeDigest('otto');
        const text = [inbox, digest?.text || ''].filter(Boolean).join('\n\n');
        if (text) ollamaMessages.push({ role: 'user', content: text });
        const asker = /\[(.+?) is asking YOU \(the lead\) a question/.exec(inbox);
        if (asker) openBotQuestion = asker[1];
      }
      // The same narration again (often with a call the loop guard refused) is not shown twice.
      if (res.content.trim() && !repeatsEarlierStep(leadStepTexts, res.content)) {
        finalContent += `${res.content}\n`;
        leadStepTexts.push(res.content);
      }
      endedWithUnseenToolResults = true;
      if (controller.signal.aborted) break;
      if (loopTriggered && step >= maxSteps - 2) break;
      // Out of steps in the middle of a fix-and-retest cycle on a launched program: one run ran out
      // two steps after finding its real bug. Keep going while it is still editing or relaunching.
      // Coordinating Ottobots costs steps too (create a board, spawn two, add both, post, read): the same
      // extension while the lead is still spawning, messaging or using boards.
      const orchestrating = calls.some((c) => AGENT_COORDINATION_TOOLS.has(c.name));
      // A build request still installing, testing and fixing counts too: one Flask build ran out at
      // step 10 between "pip install flask" and the test rerun, before it ever started the server.
      if (step >= maxSteps - 2 && (verifyBonusGiven || orchestrating || createIntent) && progressExtensions < 3 && !loopTriggered) {
        const progressed = calls.some(
          (c) =>
            FILE_MUTATING_TOOLS.has(c.name) ||
            c.name === 'start_process' ||
            c.name === 'interact_process' ||
            (createIntent && c.name === 'run_shell') ||
            AGENT_COORDINATION_TOOLS.has(c.name)
        );
        if (progressed && maxSteps < budgetCap) {
          progressExtensions += 1;
          grantSteps(6);
          this.logger?.info('agent', `still fixing and testing at the step limit — ${maxSteps} steps now (${progressExtensions}/3)`);
        }
      }
    }

    let unfinished: { progressed: boolean } | undefined;
    // ---- 7a. Step budget exhausted while the model was still calling tools ----
    // The last tool results were never shown to the model, so the reply would otherwise be just
    // intermediate narration (or "(Completed tool execution)"). Ask for one tool-free wrap-up.
    if (endedWithUnseenToolResults && !controller.signal.aborted) {
      try {
        callbacks.onStatus('Step budget reached — summarizing results...');
        let wrapMessages = ollamaMessages;
        if (estimateMessagesTokens(wrapMessages) > stepNumCtx * 0.8) {
          wrapMessages = ageOldToolResultsInMessages(wrapMessages, {
            keepRecentTail: 2,
            minCharsToFold: 240,
          }).messages;
        }
        const wrap = await this.ollama.streamChat({
          baseUrl: config.ollamaBaseUrl,
          model: stepModel,
          messages: [
            ...wrapMessages,
            {
              role: 'user',
              content:
                '[HARNESS]: Tool step budget for this turn is used up. Do NOT call any more tools. Briefly summarize what you did, the results of the last tool calls, and what (if anything) remains for the user to do next. Only say something works if a tool result above showed it working.',
            },
          ],
          think: false,
          options: {
            ...resolveSampling(config, stepModel, false),
            num_ctx: stepNumCtx,
            num_gpu: config.numGpu,
          },
          signal: controller.signal,
          onToken: (tok) => callbacks.onToken(tok),
          onThinking: (th) => callbacks.onThinking(th),
        });
        const wrapText = stripToolCallMarkup(wrap.content).trim();
        if (wrapText) finalContent += `${finalContent.endsWith('\n') || !finalContent ? '' : '\n'}${wrapText}`;
        // Small models claim "the window opened and looks great" without ever looking: say so plainly.
        const unseen =
          launchState !== 'none' && !lookedAtProgram
            ? ' The program was launched but never screenshotted, so how it looks and whether it works were not checked.'
            : '';
        // A /goal wrap-up that reports the goal met should not end on "the work may be unfinished".
        const declaredDone = /\bGOAL:\s*DONE\b/i.test(wrapText);
        const note = declaredDone
          ? unseen
            ? `\n\n_${unseen.trim()}_`
            : ''
          : `\n\n_Stopped at the tool step limit for this turn, so the work may be unfinished.${unseen} Press Continue (or send "continue") to pick it up._`;
        if (!declaredDone) unfinished = { progressed: codeEpoch > 0 || toolRecords.some((t) => AGENT_COORDINATION_TOOLS.has(t.name)) };
        if (note) {
          finalContent += note;
          callbacks.onToken(note);
        }
      } catch {
        // best-effort wrap-up; keep whatever content we already have
      }
    }

    // Say plainly which requested features were never exercised, whatever the model claimed.
    if (sawProgram && failureSeen && failureEpoch === codeEpoch && !controller.signal.aborted) {
      const note = `\n\n_During testing Otto saw a problem that was not fixed afterwards: "${failureSeen}"_`;
      finalContent += note;
      callbacks.onToken(note);
    }
    const staleFinal = sawProgram && epochAtLaunch !== -1 && codeEpoch !== epochAtLaunch;
    if (staleFinal && !controller.signal.aborted) {
      const note = '\n\n_The code was changed after its last test run, so the final version has not been run or tested._';
      finalContent += note;
      callbacks.onToken(note);
    }
    if (sawProgram && featureChecks.length > 0 && !staleFinal && !controller.signal.aborted) {
      const note = untestedNote(untestedFeatures(featureChecks, sentKinds));
      if (note) {
        finalContent += note;
        callbacks.onToken(note);
      }
    }

    // Say plainly if the page check still fails, whatever the model claimed.
    if (pageCheckNudges > 0 && config.workspacePath && !controller.signal.aborted) {
      const left = checkWebPages(config.workspacePath, changedSince(config.workspacePath, turnStartedAt));
      if (left.length > 0) {
        const note = `\n\n_Otto's page check still finds a problem, so the page may not work in a browser: ${left[0]}_`;
        finalContent += note;
        callbacks.onToken(note);
      }
    }

    // ---- 7b. Optional Fresh-Context Diff Critic Pass (Grammar-Constrained Review) ----
    if (
      editedAnyFile &&
      config.intelligence.criticVerifyEnabled &&
      !config.collabRemote &&
      !controller.signal.aborted
    ) {
      try {
        callbacks.onStatus('Running Fresh-Context Diff Critic...');
        const diff = await this.projectRunner.getGitDiff(config.workspacePath);
        if (diff && !diff.startsWith('(No git diff')) {
          const critique = await this.ollama.structuredGenerate<{
            verdict: 'pass' | 'warning';
            issues: string[];
          }>({
            baseUrl: config.ollamaBaseUrl,
            model: chosenModel,
            system:
              'You are a strict Fresh-Context Code Critic. Inspect the git diff for subtle bugs, missing imports, or broken edge cases. Return JSON only.',
            prompt: `User goal: ${userPrompt.slice(0, 400)}\n\nGit Diff:\n${diff.slice(0, 4500)}`,
            schema: {
              type: 'object',
              properties: {
                verdict: { type: 'string', enum: ['pass', 'warning'] },
                issues: { type: 'array', items: { type: 'string' } },
              },
              required: ['verdict', 'issues'],
            },
            numCtx: Math.min(totalCtx, 8192),
            numGpu: config.numGpu,
            signal: controller.signal,
          });
          if (critique) {
            emitRsiEvent({
              kind: 'critic_verdict',
              verdict: critique.verdict,
              detail: critique.issues?.slice(0, 2).join('; '),
            });
          }
          if (critique && critique.verdict === 'warning' && critique.issues.length > 0) {
            finalContent += `\n\n> **Diff Critic Check:**\n${critique.issues
              .slice(0, 4)
              .map((iss) => `> - ${iss}`)
              .join('\n')}`;
          }
        }
      } catch {
        // Critic pass is best-effort
      }
    }

    // ---- 7c. Adaptive RSI Turn Card, Episode Decay, Self-Tuning & Optional Fast-Model Polish ----
    const finalTaskClass = classifyTaskClass(
      userPrompt,
      toolRecords.map((r) => r.name),
      turnFilesEdited.size
    );

    // Penalize ONLY matching rules for unresolved error episodes (leaves co-injected unrelated rules alone)
    if (
      hadUnresolvedDiagError &&
      config.intelligence.reflexionEnabled !== false &&
      this.reflexion &&
      activeErrorEpisodes.size > 0
    ) {
      for (const [errTpl, rids] of activeErrorEpisodes.entries()) {
        this.reflexion.recordRuleOutcome(config.workspacePath, Array.from(rids), errTpl, false);
      }
    }

    let recordedCard = null;
    if (rsiJournalActive && this.rsiJournal) {
      recordedCard = this.rsiJournal.recordTurnCard(config.workspacePath, {
        turnId,
        model: chosenModel,
        strideMode: effectiveStride || 'chat',
        taskClass: finalTaskClass,
        promptPreview: userPrompt,
        filesTouched: Array.from(turnFilesEdited),
        filesRead: Array.from(turnFilesRead),
        toolsUsed: toolRecords.map((r) => r.name),
        toolSteps: toolRecords.length,
        editedAnyFile,
        hadUnresolvedDiagError,
        diagErrorCount,
        recoveredCount,
        codeDumpRejections,
        repeatedToolBlocks,
        stuckEscalated: escalatedOnce,
        toolRepairs,
        errorTemplates: Array.from(turnErrorTemplates),
        injectedRuleIds: Array.from(turnInjectedRuleIds),
        evidenceSummary: lastEvidenceSummary || undefined,
      });
    }

    if (rsiSelfTuningActive && this.harnessRsi) {
      const turnScore = recordedCard?.score ?? (hadUnresolvedDiagError ? 0.25 : 0.78);
      const isFailed = recordedCard ? recordedCard.traceTag === 'failed_turn' : hadUnresolvedDiagError;
      this.harnessRsi.recordModelTurnOutcome(config.workspacePath, {
        model: chosenModel,
        taskClass: finalTaskClass,
        score: turnScore,
        toolSteps: toolRecords.length,
        compileClean: !isFailed,
        failedTurn: isFailed,
        codeDumpRejections,
        editFailures,
        toolRepairs,
      });

      const coEdges = this.harnessRsi.recordTurnFileRelations(
        config.workspacePath,
        Array.from(turnFilesEdited),
        Array.from(turnFilesRead)
      );
      if (coEdges.length > 0) {
        this.graphify.mergeCoEditEdges(coEdges);
      }

      if (!isFailed && cleanToolSequence.length >= 2) {
        this.harnessRsi.recordCleanToolSequence(config.workspacePath, cleanToolSequence);
      }

      const usedToolSet = new Set(toolRecords.map((r) => r.name));
      const unusedLearned = learnedBoostTools.filter((name) => !usedToolSet.has(name));
      if (unusedLearned.length > 0) {
        this.harnessRsi.recordPrehydratedUnused(config.workspacePath, unusedLearned);
      }

      const prefetchUsed = astPrefetch.prefetchedFiles.some((pf) =>
        finalContent.includes(path.basename(pf)) ||
        Array.from(turnFilesEdited).some((fe) => fe.endsWith(pf))
      );
      this.harnessRsi.updateBudgetWeights(config.workspacePath, {
        strideMode: effectiveStride || 'chat',
        prefetchUsed,
        hadMultiFileSearch: toolRecords.filter((r) => r.name === 'search_files' || r.name === 'symbol_lookup').length >= 2,
        turnScore,
      });
    }

    // Optional fastModel lesson polish (default OFF, runs strictly AFTER actor turn on recovered failures only)
    if (
      config.intelligence.rsiJudgeOnFailure === true &&
      pendingPolishLessons.length > 0 &&
      this.rsiJournal &&
      this.reflexion &&
      config.intelligence.fastModel &&
      !modelsMatch(config.intelligence.fastModel, chosenModel)
    ) {
      const firstLesson = pendingPolishLessons[0];
      void this.rsiJournal
        .polishLessonWithFastModel({
          ollama: this.ollama,
          baseUrl: config.ollamaBaseUrl,
          fastModel: config.intelligence.fastModel,
          template: firstLesson.template,
          evidence: firstLesson.evidence,
          numGpu: config.numGpu,
        })
        .then((polished) => {
          if (polished && this.reflexion) {
            this.reflexion.updateLessonSummary(config.workspacePath, firstLesson.ruleId, polished);
          }
        })
        .catch(() => {});
    }

    // ---- 8. Auto-Capture High-Signal Training Trace (compile_clean vs failed_turn — never faking user_accepted!) ----
    if (
      config.intelligence.recordTrainingTraces !== false &&
      this.traceRecorder &&
      !controller.signal.aborted &&
      finalContent.trim().length >= 24 &&
      !finalContent.startsWith('**Error')
    ) {
      const traceSource =
        recordedCard?.traceTag || (hadUnresolvedDiagError ? 'failed_turn' : 'compile_clean');
      this.traceRecorder.recordTrace({
        source: traceSource,
        turnId,
        score: recordedCard?.score,
        model: stepModel,
        systemPrompt: staticSystemPrompt,
        userPrompt,
        assistantReply: finalContent.trim(),
        ...this.buildTraceTrajectory(ollamaMessages.slice(turnStartIdx), ollamaTools),
        tags: [
          copilotMode || 'chat',
          finalTaskClass,
          ...(editedAnyFile ? ['code-edit'] : []),
          ...(hadUnresolvedDiagError ? ['diag-error'] : []),
        ],
      });
    }

    // ---- 8. Auto-Capture Important Facts into Tier-3 Memory & Graphify ----
    if (
      config.intelligence.extractEpisodicMemory &&
      /remember|prefer|always use|architecture|decision|bug was|fixed by|note that/i.test(userPrompt)
    ) {
      await this.memory.addEpisode(config, {
        title: userPrompt.slice(0, 56).replace(/\s+/g, ' ').trim(),
        summary: `User note: ${userPrompt.slice(0, 260)}`,
        filesTouched: activeFile ? [activeFile.relativePath] : [],
        tags: ['user-note', copilotMode || 'chat'],
        importance: 8,
      });
      this.graphify.addMemoryNode({
        label: userPrompt.slice(0, 48).replace(/\s+/g, ' ').trim(),
        summary: `User stated: ${userPrompt.slice(0, 220)}`,
        tags: ['episodic', 'memory'],
        relatedTo: activeFile?.relativePath,
        workspace: config.workspacePath,
      });
    }

    const unconsumedSteers = this.steerQueue.splice(0);
    return {
      id: `msg-${Date.now()}`,
      turnId,
      role: 'assistant',
      ...(unconsumedSteers.length > 0 ? { unconsumedSteers } : {}),
      content: finalContent.trim() || '(Completed tool execution)',
      thinking: finalThinking.trim() || undefined,
      timestamp: Date.now(),
      model: chosenModel,
      toolCalls: toolRecords.length > 0 ? toolRecords : undefined,
      graphContextNodes: graphNodeLabels.length > 0 ? graphNodeLabels : undefined,
      voiceOrigin: isVoice,
      stride: effectiveStride,
      ...(unfinished ? { unfinished } : {}),
    };
    } finally {
      // Only tear down shared state if no newer turn has replaced us. A superseded turn (aborted
      // by a newer runTurn) used to null out `activeAbort` here, which made the Stop button a
      // no-op for the NEW turn and wiped its checkpoint/ledger context mid-flight.
      const superseded = this.activeAbort !== null && this.activeAbort !== controller;
      if (!superseded) {
        this.tools.setActiveTurnContext(undefined, undefined);
        this.activeAbort = null;
      }
      callbacks.onStatus('Ready');
      if (!superseded) {
        // Awareness is a global broadcast: don't flip the newer turn's live indicator to idle
        callbacks.onAwareness?.({
          active: false,
          action: 'idle',
          label: 'Idle',
          timestamp: Date.now(),
        });
      }
    }
  }

  /**
   * Prompt-to-Tool Creation Engine for Tool Studio
   */
  async generateToolFromPrompt(params: {
    config: AgentConfig;
    prompt: string;
    existingTool?: AgentToolDef;
    chatHistory?: { role: 'user' | 'assistant'; content: string }[];
  }): Promise<{ tool?: Partial<AgentToolDef>; rawReply: string; error?: string }> {
    const { config, prompt, existingTool, chatHistory } = params;
    const strictSystem = `You are the Otto Tool Architect.
Your job is to create or update a JavaScript agent tool for Otto's Tool Canvas.
CRITICAL OUTPUT FORMAT:
Output ONLY a single valid JSON object (no prose before or after, no markdown fences if possible) matching this exact structure:
{
  "name": "snake_case_tool_name",
  "description": "Clear 1-sentence description for the agent",
  "category": "custom",
  "defaultPolicy": "allow",
  "parameters": {
    "type": "object",
    "properties": {
      "exampleParam": { "type": "string", "description": "What this parameter does" }
    },
    "required": ["exampleParam"]
  },
  "code": "// JavaScript async function body receiving (args, ctx)\\nconst val = args.exampleParam;\\nreturn { ok: true, result: val };"
}
${existingTool ? `\nCURRENT TOOL IN CANVAS TO EDIT:\n${JSON.stringify({ name: existingTool.name, description: existingTool.description, parameters: existingTool.parameters, code: existingTool.code }, null, 2)}` : ''}`;

    const messages: OllamaChatMessage[] = [{ role: 'system', content: strictSystem }];
    if (chatHistory && chatHistory.length > 0) {
      for (const h of chatHistory.slice(-6)) messages.push({ role: h.role, content: h.content });
    }
    messages.push({ role: 'user', content: prompt });

    const toolJsonSchema = {
      type: 'object',
      properties: {
        name: { type: 'string' },
        description: { type: 'string' },
        category: { type: 'string' },
        defaultPolicy: { type: 'string', enum: ['allow', 'ask', 'deny'] },
        parameters: { type: 'object' },
        code: { type: 'string' },
      },
      required: ['name', 'description', 'parameters', 'code'],
    };

    const res = await this.ollama.streamChat({
      baseUrl: config.ollamaBaseUrl,
      model: config.activeModel,
      think: false,
      format: toolJsonSchema,
      messages,
      options: {
        temperature: 0.2,
        num_ctx: Math.min(config.numCtx, 8192),
        num_gpu: config.numGpu,
      },
    });

    const raw = res.content.trim();
    const jsonMatch =
      raw.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ||
      raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1);

    if (!jsonMatch || !jsonMatch.trim().startsWith('{')) {
      return {
        rawReply: raw,
        error: 'Model did not return a JSON tool object. You can refine it in the chat.',
      };
    }

    try {
      const parsed = JSON.parse(jsonMatch.trim()) as Partial<AgentToolDef>;
      const safeName = String(parsed.name || 'custom_tool')
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, '_')
        .replace(/^_+|_+$/g, '');
      return {
        tool: {
          name: safeName || 'custom_tool',
          description: parsed.description || 'Custom generated agent tool',
          category: 'custom',
          builtin: false,
          enabled: true,
          defaultPolicy: parsed.defaultPolicy || 'allow',
          parameters: parsed.parameters || { type: 'object', properties: {}, required: [] },
          code: parsed.code || 'return { ok: true, args };',
        },
        rawReply: raw,
      };
    } catch (err) {
      return {
        rawReply: raw,
        error: `Failed to parse tool JSON: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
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
