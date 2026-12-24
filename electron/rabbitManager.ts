import { policyFor } from './commandLock';
import { errorLine } from '../shared/errorHelp';
import { describeToolStatus } from '../shared/liveStatus';
import { resolveSampling } from '../shared/modelProfiles';
import fs from 'node:fs';
import { canonicalToolName } from '../shared/defaults';
import { looksLikeQuestion } from './questionDetect';
import { endsWithUnkeptPromise, isHeadingOnly, repeatsEarlierStep } from './promiseNudge';
import { formatEnvBlock, probeEnv } from './envProbe';
import { buildRootGuide } from './projectGuide';
import { createRabbitWorktree, finishRabbitWorktree } from './rabbitWorktree';
import { buildCompressedToolBundle } from './toolSchemaRouter';
import { compressToolOutput } from './toolOutputCompressor';
import { ageOldToolResultsInMessages, compactTurnMessagesIfNeeded } from './horizonLedger';
import type { DiagnosticsEngine } from './diagnosticsEngine';
import path from 'node:path';
import type {
  AgentConfig,
  AgentToolDef,
  ChatImageAttachment,
  CodeCopilotMode,
  RabbitLeadReport,
  RabbitMessage,
  RabbitRecord,
  RabbitStreamEvent,
  ToolCallRecord,
} from '../shared/types';
import {
  modelsMatch,
  OllamaClient,
  type OllamaChatMessage,
  type OllamaToolSchema,
} from './ollama';
import type { ToolEngine } from './toolEngine';
import type { CodebaseIndexEngine } from './codebaseIndex';
import type { GraphifyEngine } from './graphify';
import type { DiagnosticLogger } from './logger';
import { extractFallbackToolCallsRobust, repairToolCallArguments } from './toolCallRepair';
import type { AgentComms } from './agentComms';
import { LEAD_AGENT_ID } from './agentBoards';

const STATE_CHANGING_TOOLS = new Set(['write_file', 'edit_file', 'multi_edit', 'apply_patch', 'run_shell', 'start_process', 'stop_process', 'delete_file', 'move_file']);

/** Tools every Ottobot keeps, even with an agent-definition allowlist. */
const COMMS_TOOLS = ['report_to_lead', 'send_agent_message', 'message_board'];

const RABBIT_DEFAULT_NAMES = [
  'Cotton',
  'Clover',
  'Scout',
  'Pip',
  'Thumper',
  'Hazel',
  'Bramble',
  'Dash',
  'Maple',
  'Pebble',
];

const LEAD_ONLY_TOOLS = new Set([
  'spawn_ottobot',
  'message_ottobot',
  'list_ottobots',
  'stop_ottobot',
  'wait_for_ottobots',
]);

const GUIDE_ONLY_TOOLS = new Set([
  'read_file',
  'list_directory',
  'search_files',
  'repo_map',
  'symbol_lookup',
  'graph_query',
  'git_status',
  'git_diff',
  'memory_recall',
  'system_info',
  'calculate',
  'report_to_lead',
  'send_agent_message',
  'message_board',
]);

/**
 * RabbitManager: Orchestrates named Ollama subagents ("Rabbits") under the lead agent (Jack Rabbit).
 * - Each Ottobot has its own persistent thread supporting text + media (images/screenshots) + tool calls.
 * - Supports bidirectional orchestration: Lead <-> Ottobot and User <-> Ottobot.
 * - Strictly non-recursive (Ottobots cannot spawn more Ottobots) and tuned for 8GB VRAM + 32GB RAM.
 */
const OWNED_FILE_TOOLS = new Set(['write_file', 'edit_file', 'multi_edit', 'replace_symbol', 'patch_json', 'delete_file', 'move_file']);

/** The file a file-changing tool call touches, normalized, or '' for anything else. */
function fileKey(root: string, tool: string, args: Record<string, unknown>): string {
  if (!OWNED_FILE_TOOLS.has(tool)) return '';
  const p = args.path ?? args.file_path ?? args.filePath ?? args.source;
  if (typeof p !== 'string' || !p.trim()) return '';
  const abs = path.resolve(root || '.', p.trim());
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

export class RabbitManager {
  private rabbitsPath: string;
  private rabbits: RabbitRecord[] = [];
  private leadReports: RabbitLeadReport[] = [];
  private abortControllers = new Map<string, AbortController>();
  private activeTurnImages: ChatImageAttachment[] = [];
  private comms?: AgentComms;
  /** Reply-chain hop count of each Ottobot's current or last turn (0 = started by the user or lead). */
  private turnHop = new Map<string, number>();
  /** Peer messages that arrived mid-turn: run one more turn when the current one ends. */
  private pendingWake = new Map<string, { config: AgentConfig; hop: number }>();
  /**
   * Which Ottobot wrote each file (shared folder only). Two parallel Ottobots once both wrote tip.js:
   * the UI one replaced the other's splitTip() with page code and the tests could no longer import it.
   */
  private fileOwners = new Map<string, string>();
  /** What each working Ottobot is doing right now, in plain words ("Writing tip.js"). */
  private activity = new Map<string, string>();

  /** "TipCoder: writing tip.js · Clover: thinking", for the lead's status while it waits. */
  activitySummary(): string {
    return this.mine()
      .filter((r) => r.status === 'working')
      .map((r) => `${r.name}: ${(this.activity.get(r.id) || 'thinking').replace(/^\w/, (c) => c.toLowerCase())}`)
      .join(' · ');
  }
  private pendingLeadMedia: ChatImageAttachment[] = [];

  constructor(
    dataDir: string,
    private ollama: OllamaClient,
    private tools: ToolEngine,
    private codeIndex: CodebaseIndexEngine,
    private graphify: GraphifyEngine,
    private onRabbitsUpdated: (rabbits: RabbitRecord[]) => void,
    private onStreamEvent: (ev: RabbitStreamEvent) => void,
    private onLeadReport?: (report: RabbitLeadReport) => void,
    private logger?: DiagnosticLogger
  ) {
    this.rabbitsPath = path.join(dataDir, 'rabbits.json');
    this.load();
  }

  private diagnostics?: DiagnosticsEngine;

  setComms(comms: AgentComms): void {
    this.comms = comms;
  }

  setDiagnostics(diagnostics: DiagnosticsEngine): void {
    this.diagnostics = diagnostics;
  }

  getComms(): AgentComms | undefined {
    return this.comms;
  }

  /** A direct message to the lead (Otto) from another agent or a board mention. */
  deliverToLead(
    from: { id: string; name: string },
    text: string,
    images?: ChatImageAttachment[],
    files?: { path: string; name: string }[],
    boardName?: string
  ): RabbitLeadReport {
    const fileNote = files && files.length ? `\n(files: ${files.map((f) => f.path).join(', ')})` : '';
    const report: RabbitLeadReport = {
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind: 'message',
      rabbitId: from.id,
      rabbitName: from.name,
      rabbitRole: boardName ? `#${boardName}` : 'direct message',
      summary: `${text}${fileNote}`.slice(0, 1500),
      images: images && images.length > 0 ? images : undefined,
      timestamp: Date.now(),
      read: false,
    };
    this.leadReports = [report, ...this.leadReports].slice(0, 40);
    this.onLeadReport?.(report);
    this.emitAll();
    return report;
  }

  /**
   * Puts a message from another agent (or a board) into an Ottobot's thread. With `wake`, an idle
   * Ottobot runs a turn to answer; a busy one runs another turn when its current one ends.
   */
  deliverPeerMessage(
    config: AgentConfig,
    rabbitId: string,
    msg: {
      from: { id: string; name: string };
      text: string;
      images?: ChatImageAttachment[];
      files?: { path: string; name: string }[];
      boardName?: string;
      wake: boolean;
      hop: number;
    }
  ): string {
    const r = this.get(rabbitId);
    if (!r) return `Ottobot "${rabbitId}" not found.`;
    r.messages.push({
      id: `rm-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      sender: 'peer',
      fromId: msg.from.id,
      fromName: msg.from.name,
      ...(msg.boardName ? { boardName: msg.boardName } : {}),
      content: msg.text.trim(),
      images: msg.images && msg.images.length > 0 ? msg.images : undefined,
      attachments: msg.files && msg.files.length > 0 ? msg.files : undefined,
      timestamp: Date.now(),
    });
    r.unreadCount = (r.unreadCount || 0) + 1;
    r.updatedAt = Date.now();
    if (!msg.wake) {
      this.emitAll();
      return `Delivered to ${r.name} [${r.id}] (not woken: the reply-chain or wake limit was reached; it sees it on its next turn).`;
    }
    if (this.abortControllers.has(r.id)) {
      this.pendingWake.set(r.id, { config, hop: msg.hop });
      this.emitAll();
      return `Delivered to ${r.name} [${r.id}]; it is busy and will answer when its current turn ends.`;
    }
    r.status = 'working';
    this.turnHop.set(r.id, msg.hop);
    this.emitAll();
    void this.executeRabbitTurn(config, r).catch(() => {});
    return `Delivered to ${r.name} [${r.id}]; it is answering now.`;
  }

  /** Images from messages to the lead, for the lead's current turn (taken once). */
  takeLeadInboxMedia(): ChatImageAttachment[] {
    const out = this.pendingLeadMedia.slice(0, 3);
    this.pendingLeadMedia = [];
    return out;
  }

  /** Called by AgentRunner on each Lead turn so `includeRecentMedia` can forward images to Ottobots */
  setCurrentLeadMedia(images?: ChatImageAttachment[]): void {
    this.activeTurnImages = images ? [...images] : [];
  }

  getCurrentLeadMedia(): ChatImageAttachment[] {
    return [...this.activeTurnImages];
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.rabbitsPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.rabbitsPath, 'utf8')) as {
        rabbits?: RabbitRecord[];
        leadReports?: RabbitLeadReport[];
      };
      this.rabbits = (parsed.rabbits || []).map((r) => ({
        ...r,
        // Any rabbit mid-work before crash/exit resets cleanly to idle
        status: r.status === 'working' ? 'idle' : r.status,
      }));
      this.leadReports = parsed.leadReports || [];
    } catch {
      this.rabbits = [];
      this.leadReports = [];
    }
  }

  private save(): void {
    try {
      const tmp = `${this.rabbitsPath}.tmp`;
      // Keep last 24 rabbits and last 40 lead reports on disk
      const trimmed = this.rabbits.slice(0, 24);
      fs.writeFileSync(
        tmp,
        JSON.stringify({ rabbits: trimmed, leadReports: this.leadReports.slice(0, 40) }, null, 2),
        'utf8'
      );
      fs.renameSync(tmp, this.rabbitsPath);
    } catch {
      // ignore disk errors
    }
  }

  private emitAll(): void {
    this.save();
    this.onRabbitsUpdated(this.list());
  }

  list(): RabbitRecord[] {
    return this.rabbits.map((r) => ({ ...r, messages: [...r.messages] }));
  }

  /** The chat whose Otto is running a turn now: its Ottobots are the ones the lead sees. */
  private leadSessionId?: string;
  setLeadSession(sessionId: string | undefined): void {
    this.leadSessionId = sessionId || undefined;
  }

  /** Ottobots that belong to the running lead's chat (all of them when no chat is known). */
  private mine(): RabbitRecord[] {
    const sid = this.leadSessionId;
    return sid ? this.rabbits.filter((r) => r.parentSessionId === sid) : this.rabbits;
  }

  /** The lead's own Ottobots, for list_ottobots / wait_for_ottobots. */
  listForLead(): RabbitRecord[] {
    return this.mine().map((r) => ({ ...r, messages: [...r.messages] }));
  }

  /** Reports addressed to the running lead's chat. */
  private myReports(): RabbitLeadReport[] {
    const ids = new Set(this.mine().map((r) => r.id));
    return this.leadSessionId ? this.leadReports.filter((r) => ids.has(r.rabbitId)) : this.leadReports;
  }

  /**
   * Ottobots saved before they recorded their chat: give each the chat whose messages name its
   * id (the spawn result does). Ones no chat mentions stay unassigned and are not listed anywhere.
   */
  adoptOrphans(sessions: { id: string; messages: unknown[] }[]): void {
    let changed = false;
    for (const r of this.rabbits) {
      if (r.parentSessionId) continue;
      const owner = sessions.find((s) => JSON.stringify(s.messages).includes(r.id));
      if (owner) {
        r.parentSessionId = owner.id;
        changed = true;
      }
    }
    if (changed) this.save();
  }

  get(idOrName: string): RabbitRecord | undefined {
    const q = (idOrName || '').trim().toLowerCase();
    if (!q) return undefined;
    return this.rabbits.find(
      (r) => r.id.toLowerCase() === q || r.name.toLowerCase() === q
    );
  }

  getLeadReports(): RabbitLeadReport[] {
    return [...this.leadReports];
  }

  /** Formats unread/recent Rabbit reports for injection into Jack Rabbit's next turn */
  /** Whether an Ottobot report or message for the lead has not been shown to it yet. */
  hasUnreadLeadReports(): boolean {
    return this.myReports().some((r) => !r.read);
  }

  /**
   * Waits until an Ottobot sends the lead something (a question, a message, a turn's report), or the
   * Ottobot named (else every Ottobot) has nothing left to do, or the time runs out. The lead used to
   * have no way to hear back from a background Ottobot within its turn: an Ottobot's question sat
   * unread until the user's next message.
   */
  /**
   * A reason to refuse this file change, when a sibling Ottobot (same chat, same folder) wrote the
   * file: replacing or deleting it is never allowed, editing it only once that Ottobot is done.
   */
  private siblingOwnsFile(rabbit: RabbitRecord, root: string, tool: string, args: Record<string, unknown>): string {
    if (rabbit.worktree) return '';
    const key = fileKey(root, tool, args);
    const ownerId = key ? this.fileOwners.get(key) : undefined;
    if (!ownerId || ownerId === rabbit.id) return '';
    const owner = this.get(ownerId);
    if (!owner || owner.parentSessionId !== rabbit.parentSessionId) return '';
    const replaces = tool === 'write_file' || tool === 'delete_file' || tool === 'move_file';
    if (!replaces && owner.status !== 'working') return '';
    const file = String(args.path ?? args.file_path ?? args.filePath ?? args.source ?? '');
    return `${file} belongs to Ottobot "${owner.name}" (${owner.id}), which wrote it for its own task. Do not ${
      replaces ? 'replace or delete' : 'edit'
    } it: put your code in a different file, or ask ${owner.name} with send_agent_message (to="${owner.id}") to change it.`;
  }

  async waitForActivity(rabbitId: string | undefined, timeoutMs: number, signal?: AbortSignal): Promise<'message' | 'idle' | 'timeout' | 'aborted'> {
    const target = rabbitId ? this.get(rabbitId) : undefined;
    const busy = () =>
      (target ? [target] : this.mine()).some((r) => r.status === 'working' || this.pendingWake.has(r.id));
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (signal?.aborted) return 'aborted';
      if (this.hasUnreadLeadReports()) return 'message';
      if (!busy()) return 'idle';
      await new Promise((r) => setTimeout(r, 400));
    }
    return this.hasUnreadLeadReports() ? 'message' : 'timeout';
  }

  formatUnreadLeadInbox(): string {
    const unread = this.myReports().filter((r) => !r.read).slice(0, 6);
    if (unread.length === 0) return '';
    for (const item of unread) item.read = true;
    this.save();
    const lines = ['[INBOX: OTTOBOT REPORTS AND MESSAGES FOR YOU (OTTO). Answer an agent with send_agent_message(to=<id>).]'];
    for (const r of unread) {
      const img = r.images && r.images.length > 0 ? ` [+${r.images.length} image(s), attached to this turn]` : '';
      for (const i of r.images || []) if (this.pendingLeadMedia.length < 3) this.pendingLeadMedia.push(i);
      lines.push(
        r.kind === 'message'
          ? `• Message from ${r.rabbitName} [${r.rabbitId}] (${r.rabbitRole})${img}: ${r.summary}`
          : `• Ottobot "${r.rabbitName}" (${r.rabbitRole}, id=${r.rabbitId})${img}: ${r.summary}`
      );
    }
    const asker = unread.find((r) => looksLikeQuestion(r.summary));
    if (asker) {
      lines.push(
        `[${asker.rabbitName} is asking YOU (the lead) a question. You answer it: call send_agent_message(to="${asker.rabbitId}", message="<your answer>"), then wait_for_ottobots for its result. A question above is for you; do not end your turn with it unanswered.]`
      );
    }
    return lines.join('\n');
  }

  markRead(rabbitId: string): RabbitRecord[] {
    const r = this.get(rabbitId);
    if (r && r.unreadCount > 0) {
      r.unreadCount = 0;
      this.emitAll();
    }
    return this.list();
  }

  stop(idOrName: string): { ok: boolean; message: string } {
    const r = this.get(idOrName);
    if (!r) return { ok: false, message: `Ottobot "${idOrName}" not found.` };
    const ctrl = this.abortControllers.get(r.id);
    if (ctrl) {
      ctrl.abort();
      this.abortControllers.delete(r.id);
    }
    r.status = 'stopped';
    r.updatedAt = Date.now();
    this.emitAll();
    this.onStreamEvent({ rabbitId: r.id, type: 'done', status: 'Stopped' });
    return { ok: true, message: `Stopped Ottobot "${r.name}" (${r.id}).` };
  }

  delete(idOrName: string): RabbitRecord[] {
    const r = this.get(idOrName);
    if (r) {
      const ctrl = this.abortControllers.get(r.id);
      if (ctrl) {
        ctrl.abort();
        this.abortControllers.delete(r.id);
      }
      this.rabbits = this.rabbits.filter((x) => x.id !== r.id);
      this.leadReports = this.leadReports.filter((x) => x.rabbitId !== r.id);
      this.pendingWake.delete(r.id);
      this.comms?.boards.leaveAll(r.id);
      this.emitAll();
    }
    return this.list();
  }

  clearFinished(): RabbitRecord[] {
    this.rabbits = this.rabbits.filter((r) => r.status === 'working');
    this.emitAll();
    return this.list();
  }

  stopAll(): void {
    let changed = false;
    for (const [id, ctrl] of this.abortControllers.entries()) {
      try {
        ctrl.abort();
      } catch {
        // ignore
      }
      const r = this.get(id);
      if (r && r.status === 'working') {
        r.status = 'stopped';
        changed = true;
      }
    }
    this.abortControllers.clear();
    if (changed) this.save();
  }

  /** Aborts all running Ottobots and clears in-memory state without writing to disk (used by Factory Reset). */
  resetInMemory(): void {
    for (const ctrl of this.abortControllers.values()) {
      try {
        ctrl.abort();
      } catch {
        // ignore
      }
    }
    this.abortControllers.clear();
    this.rabbits = [];
    this.leadReports = [];
    this.pendingWake.clear();
    this.pendingLeadMedia = [];
    this.fileOwners.clear();
  }

  /** Forward an Ottobot's latest summary/message explicitly into Jack's Lead Inbox */
  forwardSummaryToLead(rabbitId: string, customSummary?: string, images?: ChatImageAttachment[]): RabbitLeadReport | null {
    const r = this.get(rabbitId);
    if (!r) return null;
    const lastRabbitMsg = [...r.messages].reverse().find((m) => m.sender === 'rabbit');
    const summary = (customSummary || r.lastReport || lastRabbitMsg?.content || '').trim().slice(0, 900);
    if (!summary) return null;
    const report: RabbitLeadReport = {
      id: `rep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      rabbitId: r.id,
      rabbitName: r.name,
      rabbitRole: r.role,
      summary,
      images: images && images.length > 0 ? images : lastRabbitMsg?.images,
      timestamp: Date.now(),
      read: false,
    };
    r.lastReport = summary;
    r.updatedAt = Date.now();
    this.leadReports = [report, ...this.leadReports].slice(0, 40);
    this.onLeadReport?.(report);
    this.emitAll();
    return report;
  }

  private pickNextRabbitName(requested?: string): string {
    const clean = (requested || '').trim().slice(0, 28);
    if (clean) return clean;
    const used = new Set(this.rabbits.map((r) => r.name.toLowerCase()));
    for (const candidate of RABBIT_DEFAULT_NAMES) {
      if (!used.has(candidate.toLowerCase())) return candidate;
    }
    return `Ottobot-${this.rabbits.length + 1}`;
  }

  private async resolveModelForRabbit(config: AgentConfig, requestedModel?: string): Promise<string> {
    const status = await this.ollama.getStatus(config.ollamaBaseUrl);
    if (!status.online || status.installedModels.length === 0) {
      return requestedModel || config.activeModel;
    }
    const nonEmbed = status.installedModels.filter((m) => !/embed/i.test(m.name));
    if (requestedModel) {
      const exact = nonEmbed.find((m) => modelsMatch(m.name, requestedModel));
      if (exact) return exact.name;
    }
    // Prefer the already-active model so Ollama doesn't thrash 8GB VRAM swapping models
    const activeExact = nonEmbed.find((m) => modelsMatch(m.name, config.activeModel));
    if (activeExact) return activeExact.name;
    return nonEmbed[0]?.name || status.installedModels[0].name;
  }

  async spawnRabbit(params: {
    config: AgentConfig;
    name?: string;
    role: string;
    task: string;
    model?: string;
    createdBy: 'lead' | 'user';
    copilotMode?: CodeCopilotMode;
    images?: ChatImageAttachment[];
    attachments?: { path: string; name: string }[];
    waitForResult?: boolean;
    agent?: RabbitRecord['agent'];
    isolate?: boolean;
    /** The chat it belongs to; defaults to the chat whose Otto is running. */
    parentSessionId?: string;
  }): Promise<{ rabbit: RabbitRecord; reply?: string }> {
    const chosenModel = await this.resolveModelForRabbit(params.config, params.model);
    const id = `rabbit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const name = this.pickNextRabbitName(params.name);
    const now = Date.now();

    const initialMsg: RabbitMessage = {
      id: `rm-${now}`,
      sender: params.createdBy === 'lead' ? 'lead' : 'user',
      content: params.task,
      images: params.images && params.images.length > 0 ? params.images : undefined,
      attachments: params.attachments && params.attachments.length > 0 ? params.attachments : undefined,
      timestamp: now,
    };

    const record: RabbitRecord = {
      id,
      name,
      role: (params.role || 'Specialist Ottobot').trim().slice(0, 48),
      task: params.task.trim(),
      model: chosenModel,
      status: 'working',
      createdBy: params.createdBy,
      ...(params.parentSessionId || this.leadSessionId ? { parentSessionId: params.parentSessionId || this.leadSessionId } : {}),
      createdAt: now,
      updatedAt: now,
      unreadCount: 1,
      copilotMode: params.copilotMode || 'agent',
      messages: [initialMsg],
      ...(params.agent ? { agent: params.agent } : {}),
      ...(params.isolate ? { isolate: true } : {}),
    };

    this.rabbits = [record, ...this.rabbits].slice(0, 24);
    this.turnHop.set(id, 0);
    this.emitAll();

    const runPromise = this.executeRabbitTurn(params.config, record);

    if (params.waitForResult) {
      const reply = await runPromise;
      return { rabbit: this.get(id) || record, reply };
    }

    // Background execution — catch unhandled rejections cleanly
    void runPromise.catch(() => {});
    return { rabbit: record };
  }

  async sendMessageToRabbit(params: {
    config: AgentConfig;
    rabbitId: string;
    sender: 'lead' | 'user';
    content: string;
    images?: ChatImageAttachment[];
    attachments?: { path: string; name: string }[];
    modelOverride?: string;
    waitForResult?: boolean;
  }): Promise<{ ok: boolean; rabbit?: RabbitRecord; reply?: string; error?: string }> {
    const r = this.get(params.rabbitId);
    if (!r) return { ok: false, error: `Ottobot "${params.rabbitId}" not found.` };

    if (params.modelOverride) {
      r.model = await this.resolveModelForRabbit(params.config, params.modelOverride);
    }

    const msg: RabbitMessage = {
      id: `rm-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      sender: params.sender,
      content: params.content.trim(),
      images: params.images && params.images.length > 0 ? params.images : undefined,
      attachments: params.attachments && params.attachments.length > 0 ? params.attachments : undefined,
      timestamp: Date.now(),
    };
    r.messages.push(msg);
    r.status = 'working';
    r.updatedAt = Date.now();
    this.turnHop.set(r.id, 0);
    this.emitAll();

    const runPromise = this.executeRabbitTurn(params.config, r);
    if (params.waitForResult !== false) {
      const reply = await runPromise;
      return { ok: true, rabbit: this.get(r.id) || r, reply };
    }
    void runPromise.catch(() => {});
    return { ok: true, rabbit: r };
  }

  /** True when another (newer) turn for the same Ottobot has replaced `controller`. */
  private isSuperseded(rabbitId: string, controller: AbortController): boolean {
    const current = this.abortControllers.get(rabbitId);
    return current !== undefined && current !== controller;
  }

  private async executeRabbitTurn(config: AgentConfig, rabbit: RabbitRecord): Promise<string> {
    // Cancel any existing turn on this same Ottobot
    const prevCtrl = this.abortControllers.get(rabbit.id);
    if (prevCtrl) prevCtrl.abort();
    const controller = new AbortController();
    this.abortControllers.set(rabbit.id, controller);

    const leadName = config.assistantName || 'Otto';
    const leadNick = config.assistantNickname || 'Otto';
    const model = rabbit.model || config.activeModel;
    const totalCtx = Math.min(config.numCtx || 8192, 16384);

    let toolConfig = config;
    try {
      this.onStreamEvent({ rabbitId: rabbit.id, type: 'status', status: `Preparing ${rabbit.name} (${model})...` });

      if (rabbit.isolate) {
        if (!rabbit.worktree || !fs.existsSync(rabbit.worktree.path)) {
          this.onStreamEvent({ rabbitId: rabbit.id, type: 'status', status: `Making a worktree for ${rabbit.name}...` });
          const wt = await createRabbitWorktree(config.workspacePath, rabbit.name, rabbit.id);
          if ('error' in wt) throw new Error(`${wt.error} (Spawn it without isolate to work in the main folder.)`);
          rabbit.worktree = wt;
        }
        toolConfig = { ...config, workspacePath: rabbit.worktree.path };
      }

      const boardDigest = this.comms ? this.comms.takeDigest(rabbit.id) : { text: '', images: [] as ChatImageAttachment[], count: 0 };
      await this.codeIndex.ready();
      const rm = this.codeIndex.buildRepoMap({
        focusQuery: rabbit.task,
        tokenBudget: Math.min(750, Math.round(totalCtx * 0.12)),
      });
      const graphHit = config.intelligence.graphRagEnabled
        ? this.graphify.retrieveContext(rabbit.task, 4, config.workspacePath)
        : { contextBlock: '' };

      const sysPrompt = [
        `You are "${rabbit.name}", a focused Ottobot subagent (role: ${rabbit.role}) operating under the lead agent ${leadName} (${leadNick}).`,
        `Original assignment: ${rabbit.task}`,
        rabbit.agent?.prompt ? `[YOUR AGENT DEFINITION: ${rabbit.agent.name}]\n${rabbit.agent.prompt}` : '',
        rabbit.worktree
          ? `You work in your own git worktree (${rabbit.worktree.path}, branch ${rabbit.worktree.branch}). Edit freely: the lead reviews and merges your branch.`
          : '',
        `Rules:
- Stay strictly focused on your assigned scope and produce crisp, verified results with exact file:line citations when touching code.
- You can receive text and images/screenshots from either ${leadNick} (Lead) or the User directly.
- Use read_file, symbol_lookup, search_files, repo_map, git_diff, and (if needed for your task) edit_file/write_file carefully.
- You may call report_to_lead(summary) to deliver structured progress or final findings back to ${leadNick}, and your final response is also reported automatically.
- Your agent ID is ${rabbit.id}. You can message other agents with send_agent_message (text plus images/files via attachPaths) and use shared message boards with message_board. When another agent or a board messages you, your final answer goes back to them automatically.
- If a file or folder your task names does not exist, say so to ${leadNick} (report_to_lead) instead of inventing it.
- Keep responses concise and directly actionable.`,
        // Ottobots follow the project's own guide too (smaller budget).
        buildRootGuide(config.workspacePath, Math.min(600, Math.round(totalCtx * 0.05))).text,
        this.comms ? this.comms.directoryText(config, rabbit.id) : '',
        boardDigest.text,
        rm.text,
        graphHit.contextBlock,
        formatEnvBlock(await probeEnv(), { processTools: this.tools.getActiveTools(config).some((t) => t.name === 'start_process') }),
      ]
        .filter(Boolean)
        .join('\n\n');

      const ollamaMessages: OllamaChatMessage[] = [{ role: 'system', content: sysPrompt }];
      for (const m of rabbit.messages.slice(-14)) {
        let body = m.content;
        if (m.attachments && m.attachments.length > 0) {
          const att = m.attachments
            .map((a) => {
              let txt = '';
              try {
                if (fs.existsSync(a.path)) txt = fs.readFileSync(a.path, 'utf8').slice(0, 2600);
              } catch {
                txt = '(unreadable)';
              }
              return `[Attached ${a.name}]\n\`\`\`\n${txt}\n\`\`\``;
            })
            .join('\n\n');
          body = `${att}\n\n${body}`;
        }
        const prefix =
          m.sender === 'lead'
            ? `[From Lead ${leadNick}]: `
            : m.sender === 'user'
              ? '[From User]: '
              : m.sender === 'peer'
                ? `[Message from ${m.fromName || 'an agent'} (${m.fromId || '?'})${m.boardName ? ` on board #${m.boardName}` : ''}]: `
                : '';
        // A board mention is answered by posting this turn's final text to the board as-is; one
        // Ottobot replied "the fact has been shared on the board" instead of the fact itself.
        const boardNote =
          m.sender === 'peer' && m.boardName && m === rabbit.messages[rabbit.messages.length - 1]
            ? `\n\n(Your final reply is posted to #${m.boardName} exactly as you write it. Put the actual answer in it, even if you gave it before; do not just say you shared it.)`
            : '';
        if (m.sender === 'rabbit' && m.toolCalls && m.toolCalls.length > 0) ollamaMessages.push(...ownToolHistory(m.toolCalls));
        ollamaMessages.push({
          role: m.sender === 'rabbit' ? 'assistant' : 'user',
          content: m.sender === 'rabbit' ? body.slice(0, 3200) : `${prefix}${body.slice(0, 3600)}${boardNote}`,
          images: m.images && m.images.length > 0 ? m.images.map((i) => i.base64) : undefined,
        });
      }
      // Images from new board posts ride on the newest incoming message.
      if (boardDigest.images.length > 0) {
        const last = [...ollamaMessages].reverse().find((m) => m.role === 'user');
        if (last) last.images = [...(last.images || []), ...boardDigest.images.map((i) => i.base64)].slice(0, 6);
      }
      // Who this turn answers: a peer message routes the final reply back to that agent or board.
      const trigger = [...rabbit.messages].reverse().find((m) => m.sender !== 'rabbit' && m.sender !== 'system');
      const turnHop = this.turnHop.get(rabbit.id) ?? 0;
      const repliedTo = new Set<string>();

      // Scope tools: never let Ottobots recursively spawn Ottobots!
      let activeTools = this.tools
        .getActiveTools(config)
        .filter((t) => !LEAD_ONLY_TOOLS.has(t.name));
      if (rabbit.copilotMode === 'guide') {
        activeTools = activeTools.filter((t) => GUIDE_ONLY_TOOLS.has(t.name));
      }
      // A definition's tool list is an allowlist (report_to_lead always stays available).
      if (rabbit.agent?.tools.length) {
        const allow = new Set([...rabbit.agent.tools, ...COMMS_TOOLS]);
        activeTools = activeTools.filter((t) => allow.has(t.name));
      }

      const toolMap = new Map<string, AgentToolDef>(activeTools.map((t) => [t.name, t]));
      // Route & compress tool schemas just like the lead agent so Ottobots don't waste 3-5K tokens
      // on irrelevant tools (Windows control, geocode, etc.) on every step.
      let ollamaTools: OllamaToolSchema[];
      if (activeTools.length > 14 && !rabbit.agent?.tools.length) {
        const mustKeep = new Set<string>(['report_to_lead', ...(this.comms ? COMMS_TOOLS : [])]);
        const bundle = buildCompressedToolBundle({
          allTools: activeTools,
          userPrompt: `${rabbit.role}: ${rabbit.task}`,
          copilotMode: rabbit.copilotMode === 'guide' ? 'guide' : 'agent',
          numCtx: totalCtx,
          hydratedNames: mustKeep,
          windowsControlEnabled: config.windowsControlEnabled !== false,
        });
        ollamaTools = bundle.ollamaSchemas;
      } else {
        ollamaTools = activeTools.map((t) => ({
          type: 'function',
          function: {
            name: t.name,
            description: t.description,
            parameters: t.parameters as unknown as Record<string, unknown>,
          },
        }));
      }

      const toolRecords: ToolCallRecord[] = [];
      let finalContent = '';
      let finalThinking = '';
      const maxSteps = rabbit.agent?.maxSteps ?? Math.min(10, Math.max(4, config.safety.maxToolStepsPerTurn || 8));
      let nativeToolsUnsupported = false;
      let thinkUnsupported = false;
      const seenSignatures = new Set<string>();
      let promiseNudges = 0;
      const stepTexts: string[] = [];
      let repeats = 0;

      const estimateMsgTokens = (msgs: OllamaChatMessage[]) =>
        msgs.reduce(
          (sum, m) =>
            sum +
            Math.ceil(((m.content?.length || 0) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0)) / 3.6) +
            (m.images?.length ? m.images.length * 1000 : 0),
          0
        );
      const stableSig = (name: string, args: Record<string, unknown>) =>
        `${name}:${JSON.stringify(args, Object.keys(args || {}).sort())}`;

      for (let step = 0; step < maxSteps; step++) {
        if (controller.signal.aborted) break;
        this.onStreamEvent({
          rabbitId: rabbit.id,
          type: 'status',
          status: step === 0 ? `${rabbit.name} working (${model})...` : `${rabbit.name} step ${step + 1}/${maxSteps}...`,
        });
        this.activity.set(rabbit.id, 'thinking');

        // KV-cache–friendly chunked compaction: keep ollamaMessages append-only until >72% of totalCtx,
        // then compact in place so subsequent steps keep reusing Ollama's KV prefix cache.
        if (step >= 1) {
          const comp = compactTurnMessagesIfNeeded(ollamaMessages, {
            numCtx: totalCtx,
            estimateTokensFn: estimateMsgTokens,
            highWaterRatio: 0.72,
          });
          if (comp.compacted) {
            ollamaMessages.splice(0, ollamaMessages.length, ...comp.messages);
          }
        }
        const stepMessages: OllamaChatMessage[] = ollamaMessages;

        const sampling = resolveSampling(config, model, !thinkUnsupported && Boolean(config.enableThinking));

        let res: {
          content: string;
          thinking: string;
          toolCalls: { name: string; arguments: Record<string, unknown> }[];
        };

        try {
          res = await this.ollama.streamChat({
            baseUrl: config.ollamaBaseUrl,
            model,
            messages: stepMessages,
            tools: ollamaTools.length > 0 && !nativeToolsUnsupported ? ollamaTools : undefined,
            think: thinkUnsupported ? undefined : Boolean(config.enableThinking),
            options: {
              ...sampling,
              num_ctx: totalCtx,
              num_gpu: config.numGpu,
            },
            signal: controller.signal,
            onToken: (token) => this.onStreamEvent({ rabbitId: rabbit.id, type: 'token', token }),
            onThinking: (chunk) => this.onStreamEvent({ rabbitId: rabbit.id, type: 'thinking', chunk }),
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const lowerMsg = msg.toLowerCase();
          if (
            !controller.signal.aborted &&
            (lowerMsg.includes('does not support think') || lowerMsg.includes('does not support tools'))
          ) {
            // Remember for the rest of this turn so every later step doesn't fail-then-retry.
            // Keep tools when only think is unsupported (and keep think when only tools are unsupported),
            // retrying once more if a model rejects both in separate responses.
            if (lowerMsg.includes('does not support think')) thinkUnsupported = true;
            if (lowerMsg.includes('does not support tools')) nativeToolsUnsupported = true;
            const callCompatRetry = () => {
              const retryThink = !thinkUnsupported && Boolean(config.enableThinking);
              return this.ollama.streamChat({
                baseUrl: config.ollamaBaseUrl,
                model,
                messages: stepMessages,
                tools: ollamaTools.length > 0 && !nativeToolsUnsupported ? ollamaTools : undefined,
                think: thinkUnsupported ? undefined : Boolean(config.enableThinking),
                options: {
                  ...resolveSampling(config, model, retryThink),
                  num_ctx: totalCtx,
                  num_gpu: config.numGpu,
                },
                signal: controller.signal,
                onToken: (token) => this.onStreamEvent({ rabbitId: rabbit.id, type: 'token', token }),
                onThinking: (chunk) => this.onStreamEvent({ rabbitId: rabbit.id, type: 'thinking', chunk }),
              });
            };
            try {
              res = await callCompatRetry();
            } catch (retryErr) {
              const rMsg = (retryErr instanceof Error ? retryErr.message : String(retryErr)).toLowerCase();
              const newlyThink = !thinkUnsupported && rMsg.includes('does not support think');
              const newlyTools = !nativeToolsUnsupported && rMsg.includes('does not support tools');
              if (!controller.signal.aborted && (newlyThink || newlyTools)) {
                if (newlyThink) thinkUnsupported = true;
                if (newlyTools) nativeToolsUnsupported = true;
                res = await callCompatRetry();
              } else {
                throw retryErr;
              }
            }
          } else if (!controller.signal.aborted && lowerMsg.includes('stopped responding')) {
            // Wedged Ollama runner (seen on 8GB cards when the lead and an Ottobot take turns on one
            // model): unload it so the retry gets a fresh runner, then try this step once more at a
            // smaller context, same as the lead's own recovery.
            const retryCtx = totalCtx > 8192 ? Math.max(8192, Math.floor(totalCtx / 2)) : totalCtx;
            this.logger?.warn('rabbit', `Ottobot "${rabbit.name}": Ollama stalled — retrying the step once at num_ctx=${retryCtx}`, msg);
            this.onStreamEvent({ rabbitId: rabbit.id, type: 'status', status: `${rabbit.name}: Ollama stopped responding, retrying...` });
            await this.ollama.unloadModel(config.ollamaBaseUrl, model);
            const retryMessages = ageOldToolResultsInMessages(stepMessages, { keepRecentTail: 2, minCharsToFold: 240 }).messages;
            res = await this.ollama.streamChat({
              baseUrl: config.ollamaBaseUrl,
              model,
              messages: retryMessages,
              tools: ollamaTools.length > 0 && !nativeToolsUnsupported ? ollamaTools : undefined,
              think: thinkUnsupported ? undefined : Boolean(config.enableThinking),
              options: {
                ...sampling,
                num_ctx: retryCtx,
                num_gpu: config.numGpu,
              },
              signal: controller.signal,
              onToken: (token) => this.onStreamEvent({ rabbitId: rabbit.id, type: 'token', token }),
              onThinking: (chunk) => this.onStreamEvent({ rabbitId: rabbit.id, type: 'thinking', chunk }),
            });
          } else {
            throw err;
          }
        }

        finalThinking += res.thinking;
        let calls = res.toolCalls.map((c) => ({ ...c, name: canonicalToolName(c.name) }));
        // Small models without (working) native tool calling emit <tool_call>/JSON in plain text
        if (calls.length === 0 && res.content && config.intelligence.jsonToolRepair !== false) {
          const allowed = new Set([...toolMap.keys(), 'report_to_lead']);
          for (const t of COMMS_TOOLS) if (this.comms) allowed.add(t);
          calls = extractFallbackToolCallsRobust(res.content, allowed);
        }
        if (
          calls.length === 0 &&
          promiseNudges < 2 &&
          step < maxSteps - 1 &&
          (endsWithUnkeptPromise(res.content.trim() ? res.content : res.thinking.slice(-600)) || isHeadingOnly(res.content))
        ) {
          // "I'll research a fact about Rust for you." and nothing else: that preamble would be
          // posted as the Ottobot's whole answer. Ask for the real answer or the real tool call.
          promiseNudges += 1;
          ollamaMessages.push({ role: 'assistant', content: res.content.slice(0, 600) });
          ollamaMessages.push({
            role: 'user',
            content:
              (isHeadingOnly(res.content) ? '[HARNESS] That reply is only a title, with nothing under it.' : '[HARNESS] You said what you would do but did not do it, and that sentence is not an answer.') + ' If you need a tool, call it now. If you can answer from what you know, write the full answer now (it is delivered as your reply).',
          });
          continue;
        }
        if (calls.length === 0) {
          finalContent = res.content.trim() ? res.content : finalContent;
          break;
        }

        ollamaMessages.push({
          role: 'assistant',
          content: res.content,
          tool_calls: calls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })),
        });

        for (const rawCall of calls) {
          const preDef = toolMap.get(rawCall.name);
          const repaired =
            preDef && config.intelligence.jsonToolRepair !== false
              ? repairToolCallArguments(preDef, rawCall.arguments)
              : null;
          const call = { name: rawCall.name, arguments: repaired ? repaired.args : rawCall.arguments };
          if (repaired && !repaired.ok && repaired.hint) {
            ollamaMessages.push({ role: 'tool', tool_name: call.name, content: repaired.hint });
            continue;
          }
          // Minimal anti-loop guard: identical call twice in one Ottobot turn is never useful
          const sig = stableSig(call.name, call.arguments);
          if (seenSignatures.has(sig) && call.name !== 'report_to_lead') {
            ollamaMessages.push({
              role: 'tool',
              tool_name: call.name,
              content: `[HARNESS ANTI-LOOP GUARD]: You already ran ${call.name} with identical arguments. Use the earlier result instead of repeating it.`,
            });
            continue;
          }
          seenSignatures.add(sig);
          const rec: ToolCallRecord = {
            id: `rtc-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            name: call.name,
            arguments: call.arguments,
            status: 'running',
            source: 'builtin',
          };
          toolRecords.push(rec);
          this.onStreamEvent({ rabbitId: rabbit.id, type: 'tool', record: { ...rec } });
          this.activity.set(rabbit.id, describeToolStatus(call.name, call.arguments));

          const ownerClash = this.siblingOwnsFile(rabbit, toolConfig.workspacePath, call.name, call.arguments);
          if (call.name === 'report_to_lead') {
            const summary = String(call.arguments.summary || '').trim();
            this.forwardSummaryToLead(rabbit.id, summary);
            rec.status = 'completed';
            rec.result = `Reported summary to Lead ${leadName}.`;
            repliedTo.add(LEAD_AGENT_ID);
          } else if ((call.name === 'send_agent_message' || call.name === 'message_board') && this.comms) {
            const recent = [...rabbit.messages].reverse().find((m) => m.images && m.images.length > 0)?.images || [];
            rec.result = this.comms.handleTool(
              config,
              {
                id: rabbit.id,
                name: rabbit.name,
                hop: turnHop,
                roots: [toolConfig.workspacePath, config.workspacePath],
                recentMedia: recent,
                isLead: false,
              },
              call.name,
              call.arguments
            );
            rec.status = 'completed';
            if (call.name === 'send_agent_message') {
              const to = String(call.arguments.to || '').toLowerCase();
              const target = to === 'lead' || to === LEAD_AGENT_ID ? LEAD_AGENT_ID : this.get(to)?.id;
              if (target) repliedTo.add(target);
            } else if (String(call.arguments.action || '') === 'post') {
              const b = this.comms.boards.get(String(call.arguments.board || ''));
              if (b) repliedTo.add(`#${b.name}`);
            }
          } else {
            const def = toolMap.get(call.name);
            if (!def) {
              rec.status = 'error';
              rec.result = `Tool "${call.name}" is unavailable to Ottobot subagents.`;
            } else if (ownerClash) {
              rec.status = 'error';
              rec.result = ownerClash;
            } else {
              const execRes = await this.tools.executeTool(
                toolConfig,
                def,
                call.arguments,
                false,
                controller.signal
              );
              const editFailed = execRes.status === 'completed' && execRes.result.startsWith('Edit failed:');
              rec.status = editFailed ? 'error' : execRes.status;
              rec.result = execRes.result;
              rec.durationMs = execRes.durationMs;
              if (rec.status !== 'error' && !rabbit.worktree) {
                const key = fileKey(toolConfig.workspacePath, call.name, call.arguments);
                if (key) {
                  this.fileOwners.set(key, rabbit.id);
                  const raw = String(call.arguments.path ?? call.arguments.file_path ?? call.arguments.filePath ?? call.arguments.source ?? '').trim();
                  const root = toolConfig.workspacePath || '.';
                  const rel = path.relative(root, path.resolve(root, raw)).replace(/\\/g, '/');
                  const owned = new Set(rabbit.ownedFiles ?? []);
                  const before = owned.size;
                  if (call.name === 'delete_file' || call.name === 'move_file') owned.delete(rel);
                  else if (rel) owned.add(rel);
                  if (owned.size !== before) {
                    rabbit.ownedFiles = [...owned].slice(-40);
                    this.onRabbitsUpdated(this.list());
                  }
                }
              }
              if (
                rec.status === 'completed' &&
                this.diagnostics &&
                (call.name === 'edit_file' || call.name === 'write_file' || call.name === 'replace_symbol') &&
                typeof call.arguments.path === 'string'
              ) {
                try {
                  const editedAbs = call.arguments.path;
                  const diags = await this.diagnostics.runWorkspaceCheck(toolConfig.workspacePath, editedAbs, policyFor(toolConfig));
                  const relevant = diags.filter(
                    (d) =>
                      d.severity === 'error' &&
                      (d.filePath.toLowerCase().endsWith(editedAbs.replace(/\//g, '\\').toLowerCase()) ||
                        d.relativePath.toLowerCase().endsWith(editedAbs.replace(/\\/g, '/').toLowerCase()))
                  );
                  if (relevant.length > 0) {
                    const summary = relevant
                      .slice(0, 6)
                      .map((d) => `- ${d.relativePath}:${d.line}:${d.col} [${d.code || d.source}] ${d.message}`)
                      .join('\n');
                    rec.result += `\n\n[AUTO-DIAGNOSTICS — ${relevant.length} error(s) detected after your edit. Fix them before finishing:]\n${summary}`;
                  }
                } catch {
                  // best-effort diagnostics
                }
              }
            }
          }

          this.onStreamEvent({ rabbitId: rabbit.id, type: 'tool', record: { ...rec } });
          ollamaMessages.push({
            role: 'tool',
            tool_name: call.name,
            content: compressToolOutput(call.name, rec.result || '', 4200),
          });
          // Something changed (a file, an install, a process), so running the same command again
          // is a real retry, not a loop.
          if (STATE_CHANGING_TOOLS.has(call.name) && rec.status !== 'error') {
            seenSignatures.clear();
            seenSignatures.add(sig);
          }
        }

        if (res.content.trim()) {
          if (repeatsEarlierStep(stepTexts, res.content)) {
            repeats += 1;
            if (repeats >= 2) {
              finalContent += `\n_${rabbit.name} kept repeating the same step without making progress, so it stopped here._\n`;
              break;
            }
          } else {
            finalContent += `${res.content}\n`;
            stepTexts.push(res.content);
          }
        }
        if (controller.signal.aborted) break;
      }

      // A newer message to this Ottobot aborted and replaced this turn: let the new turn own the
      // Ottobot's status/stream instead of flipping it to "stopped"/"done" underneath it.
      if (this.isSuperseded(rabbit.id, controller)) {
        return '(Ottobot turn superseded by a newer message)';
      }

      let replyText = finalContent.trim() || '(Ottobot completed tool steps)';
      if (rabbit.worktree) {
        const fin = await finishRabbitWorktree(config.workspacePath, rabbit.worktree, rabbit.name).catch(() => ({ removed: false, note: '' }));
        if (fin.removed) rabbit.worktree = undefined;
        if (fin.note) replyText += `\n\n${fin.note}`;
      }
      const replyMsg: RabbitMessage = {
        id: `rm-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        sender: 'rabbit',
        content: replyText,
        thinking: finalThinking.trim() || undefined,
        toolCalls: toolRecords.length > 0 ? toolRecords : undefined,
        model,
        timestamp: Date.now(),
      };
      rabbit.messages.push(replyMsg);
      rabbit.lastReport = replyText.slice(0, 500);
      rabbit.status = controller.signal.aborted ? 'stopped' : 'completed';
      rabbit.unreadCount = (rabbit.unreadCount || 0) + 1;
      rabbit.updatedAt = Date.now();

      // Deliver the answer to whoever asked: a board, another agent, or (by default) the lead's inbox.
      if (!controller.signal.aborted) {
        const comms = this.comms;
        const replyHop = turnHop + 1;
        if (comms && trigger?.sender === 'peer' && trigger.boardName) {
          if (!repliedTo.has(`#${trigger.boardName}`)) {
            comms.postAndNotify(config, { id: rabbit.id, name: rabbit.name }, trigger.boardName, replyText.slice(0, 1500), [], [], replyHop);
          }
          this.emitAll();
        } else if (comms && trigger?.sender === 'peer' && trigger.fromId && trigger.fromId !== LEAD_AGENT_ID) {
          if (!repliedTo.has(trigger.fromId) && trigger.fromId !== 'user') {
            comms.sendDirect(config, { id: rabbit.id, name: rabbit.name }, trigger.fromId, replyText.slice(0, 1500), {}, replyHop);
          }
          this.emitAll();
        } else {
          this.forwardSummaryToLead(rabbit.id, replyText.slice(0, 700));
        }
      } else {
        this.emitAll();
      }
      // Messages that arrived while this turn ran get their own turn now.
      const pending = this.pendingWake.get(rabbit.id);
      if (pending && !controller.signal.aborted) {
        this.pendingWake.delete(rabbit.id);
        this.turnHop.set(rabbit.id, pending.hop);
        rabbit.status = 'working';
        this.emitAll();
        setTimeout(() => void this.executeRabbitTurn(pending.config, rabbit).catch(() => {}), 0);
      }
      this.onStreamEvent({ rabbitId: rabbit.id, type: 'done', status: 'Completed' });
      return replyText;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (this.isSuperseded(rabbit.id, controller)) {
        return '(Ottobot turn superseded by a newer message)';
      }
      this.logger?.error('rabbit', `Ottobot "${rabbit.name}" failed`, errMsg);
      rabbit.status = controller.signal.aborted ? 'stopped' : 'error';
      rabbit.messages.push({
        id: `rm-err-${Date.now()}`,
        sender: 'system',
        content: controller.signal.aborted ? 'Ottobot stopped by user.' : `Error: ${errorLine(errMsg)}`,
        timestamp: Date.now(),
      });
      rabbit.updatedAt = Date.now();
      this.emitAll();
      this.onStreamEvent({ rabbitId: rabbit.id, type: 'done', status: 'Error' });
      return `Ottobot error: ${errMsg}`;
    } finally {
      if (this.abortControllers.get(rabbit.id) === controller) {
        this.abortControllers.delete(rabbit.id);
      }
    }
  }
}

/**
 * What an Ottobot did in an earlier turn, as real tool calls and results in its history. Its
 * history used to keep only its reply text, so one Ottobot that sent a poem to the lead could not
 * say what the poem was. (A text summary appended to its replies was copied into later replies.)
 */
export function ownToolHistory(
  calls: { name: string; arguments: Record<string, unknown>; result?: string; status?: string }[]
): OllamaChatMessage[] {
  const recent = calls.slice(-8);
  if (recent.length === 0) return [];
  const clip = (v: unknown): unknown => (typeof v === 'string' && v.length > 2000 ? `${v.slice(0, 2000)}…` : v);
  const out: OllamaChatMessage[] = [
    {
      role: 'assistant',
      content: '',
      tool_calls: recent.map((c) => ({
        function: { name: c.name, arguments: Object.fromEntries(Object.entries(c.arguments || {}).map(([k, v]) => [k, clip(v)])) },
      })),
    },
  ];
  for (const c of recent) {
    out.push({ role: 'tool', tool_name: c.name, content: `${c.status === 'error' ? '(failed) ' : ''}${(c.result || '').slice(0, 400)}` });
  }
  return out;
}
