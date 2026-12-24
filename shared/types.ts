export type AppViewMode = 'chat' | 'code';

export type CodeCopilotMode = 'guide' | 'pair' | 'agent';

export type AgentStrideMode = 'instinct' | 'plan' | 'ask' | 'sprint';

/** 'companion' takes its colours from the animal picked as companion (Settings > Appearance). */
export type AppThemeId = 'cyberpunk' | 'obsidian' | 'magma' | 'matrix' | 'nordic' | 'synthwave' | 'companion';

export interface UserQuestionOption {
  label: string;
  description?: string;
}

export interface UserQuestionItem {
  id: string;
  question: string;
  options: UserQuestionOption[];
  multiSelect?: boolean;
  allowCustom?: boolean;
}

export interface PendingUserQuestion {
  id: string;
  title: string;
  context?: string;
  questions: UserQuestionItem[];
  createdAt: number;
}

export interface UserQuestionResponse {
  cancelled?: boolean;
  answers: Record<string, string[]>;
}

export interface AgentTimerRecord {
  id: string;
  label: string;
  durationSec: number;
  createdAt: number;
  firesAt: number;
  completed?: boolean;
}

export type SpiderActionKind =
  | 'move_to'
  | 'inspect_text'
  | 'fire_laser'
  | 'tazer_laser'
  | 'breach_divider'
  | 'tunnel'
  | 'probe_outer_wall'
  | 'web_swing'
  | 'web_yank'
  | 'web_pull'
  | 'deploy_drones'
  | 'jetpack'
  | 'climb_wall'
  | 'ceiling_prowl'
  | 'spawn_desk'
  | 'backflip'
  | 'tuck_roll'
  | 'hop'
  | 'groom'
  | 'express'
  | 'sleep'
  | 'wake';

export type SpiderEmotion =
  | 'normal'
  | 'focused'
  | 'startled'
  | 'curious'
  | 'happy'
  | 'sleepy'
  | 'smug';

export interface SpiderActionStep {
  action: SpiderActionKind;
  /** Named UI region ('chat'|'code'|'shell'|'files'|'input'|'divider'|'left'|'right'|'center'|'top'|'bottom') or text/code snippet to locate */
  target?: string;
  /** Optional normalized viewport coordinates (0..1) */
  x?: number;
  y?: number;
  direction?: 'left' | 'right' | 'up' | 'down';
  emotion?: SpiderEmotion;
  /** Optional brief floating visor caption (<= 48 chars) */
  caption?: string;
  durationMs?: number;
  pauseAfterMs?: number;
}

export interface SpiderCommandPayload {
  id: string;
  source: 'chat' | 'code' | 'agent' | 'user';
  steps: SpiderActionStep[];
  interrupt?: boolean;
}

export interface AgentUiActionEvent {
  type:
    | 'switch_view'
    | 'open_file'
    | 'set_stride_mode'
    | 'set_theme'
    | 'open_panel'
    | 'open_settings'
    | 'continue_in_code'
    | 'attach_media'
    | 'spider_command';
  viewMode?: AppViewMode;
  filePath?: string;
  line?: number;
  strideMode?: AgentStrideMode;
  theme?: AppThemeId;
  panelId?: PanelId;
  settingsSection?: string;
  handoffSummary?: string;
  image?: ChatImageAttachment;
  spiderCommand?: SpiderCommandPayload;
}

export interface ActiveFileContext {
  path: string;
  relativePath: string;
  language: string;
  content: string;
  selection?: {
    startLine: number;
    endLine: number;
    text: string;
  };
}

export interface ContextBudgetBreakdown {
  system: number;
  coreMemory: number;
  repoMap: number;
  activeFile: number;
  retrievedMemory: number;
  history: number;
  total: number;
  maxBudget: number;
  compactedTurns: number;
  activeToolCount?: number;
  deferredToolCount?: number;
  toolSchemaTokensSaved?: number;
  /** Tokens spent on the active tool definitions. */
  tools?: number;
  /** Measured generation speed (tok/s) from Ollama's last step. */
  tokensPerSec?: number;
  /** Measured prompt prefill speed (tok/s) from Ollama's last step. */
  prefillTokensPerSec?: number;
  /** Model cold-load duration (ms) reported by Ollama, if loaded during this turn. */
  loadDurationMs?: number;
  /** True when tool schemas were automatically compacted for a ≤4B local model. */
  toolsCompactedForSmallModel?: boolean;
  /** Names of the active tools sent to the model on the last turn. */
  activeToolNames?: string[];
  /** Count of tools excluded by explicit deny safety rules. */
  deniedToolCount?: number;
  /** Project/folder guide files (e.g. AGENTS.md, .otto/rules.md) loaded into context. */
  loadedGuides?: string[];
  /** Knowledge-graph node labels injected on the last turn. */
  graphNodes?: string[];
  /** Effective Stride mode used on the last turn (plan | ask | sprint). */
  effectiveStride?: string;
  /** Whether byte-stable system prefix caching was enabled. */
  kvCacheStablePrefix?: boolean;
  /** True when proactive RepoMap injection was skipped for a ≤4.5B local model. */
  repoMapSkippedForSmallModel?: boolean;
}

export interface CoreMemoryBlock {
  key: 'project_identity' | 'user_preferences' | 'active_goal' | 'architecture_rules';
  label: string;
  content: string;
  updatedAt: number;
}

export interface EpisodicMemoryRecord {
  id: string;
  title: string;
  summary: string;
  facts: string[];
  filesTouched: string[];
  tags: string[];
  importance: number; // 1..10
  accessCount: number;
  createdAt: number;
  lastAccessedAt: number;
  embedding?: number[];
}

export interface MemoryState {
  workspacePath: string;
  coreBlocks: CoreMemoryBlock[];
  episodes: EpisodicMemoryRecord[];
  rollingSummary: string;
  compactedCount: number;
  /** Per-chat compaction: what was summarized, and up to which message. */
  sessions?: Record<string, SessionCompaction>;
}

export interface SessionCompaction {
  summary: string;
  /** Id of the last message folded into the summary. */
  upToId: string;
  count: number;
  updatedAt: number;
}

export interface CodeSymbolDef {
  name: string;
  kind: 'function' | 'class' | 'interface' | 'type' | 'const' | 'method' | 'heading';
  file: string;
  line: number;
  signature: string;
  exported: boolean;
}

export interface RepoMapStats {
  workspacePath: string;
  totalFiles: number;
  totalSymbols: number;
  totalChunks: number;
  indexedAt: number;
  hasEmbeddings: boolean;
  topRankedFiles: { path: string; score: number; symbolCount: number }[];
}

/** One change inside an edit suggestion (line numbers are 0-based in the base text). */
export interface EditSuggestionHunk {
  index: number;
  baseStart: number;
  oldLines: string[];
  newLines: string[];
}

/** Otto's pending changes to one file, waiting for review (manual review mode). */
export interface EditSuggestion {
  id: string;
  filePath: string;
  relativePath: string;
  author: string;
  explanation: string;
  createdAt: number;
  updatedAt: number;
  /** Bumps on every change; accept/reject must name the version they were shown. */
  version: number;
  /** The file is on a collab host. */
  remote: boolean;
  added: number;
  removed: number;
  hunks: EditSuggestionHunk[];
}

export interface ProposedEdit {
  id: string;
  filePath: string;
  relativePath: string;
  target: string;
  replacement: string;
  explanation: string;
  status: 'pending' | 'applied' | 'rejected';
  createdAt: number;
}

export interface AgentAwarenessEvent {
  active: boolean;
  action: 'reading' | 'indexing' | 'searching' | 'editing' | 'proposing' | 'thinking' | 'idle';
  filePath?: string;
  relativePath?: string;
  startLine?: number;
  endLine?: number;
  label: string;
  timestamp: number;
}

export interface LiveFileEditEvent {
  filePath: string;
  relativePath: string;
  action: 'write_file' | 'edit_file' | 'external';
  startLine: number;
  endLine: number;
  oldSnippet?: string;
  newSnippet?: string;
  fullContent: string;
  timestamp: number;
}

export interface GitStatusSummary {
  isRepo: boolean;
  branch: string;
  files: Record<string, string>; // relativePath -> status code ('M', 'A', '??', 'D')
  stagedFiles?: string[];
  changedCount: number;
}

export interface WorkspaceIdeState {
  workspacePath: string;
  openTabPaths: string[];
  activeFilePath: string;
  copilotMode: CodeCopilotMode;
  bubbleMessages: ChatMessage[];
  updatedAt: number;
}

export interface PlaybookRule {
  id: string;
  rule: string;
  source: 'reflexion' | 'user_preference' | 'manual' | 'workspace_file';
  confidence: number;
  hitCount: number;
  createdAt: number;
  /** Adaptive RSI lifecycle: missing status on legacy rules defaults to 'live' */
  status?: 'live' | 'quarantine' | 'archived';
  /** Normalized error signature: tool + diagnostic code + normalized template */
  signature?: string;
  /** Scrubbed capped diff or successful edit arguments proving the fix */
  evidence?: string;
  /** Number of matching error episodes where this rule was evaluated */
  trials?: number;
  /** Number of matching error episodes that recovered cleanly with this rule */
  helpCount?: number;
  /** Number of matching error episodes that still failed while this rule was injected */
  failCount?: number;
  /** Timestamp of the most recent template match */
  lastMatchedAt?: number;
  updatedAt?: number;
}

export interface TraceDatasetStats {
  totalTraces: number;
  verifiedTurns: number;
  acceptedDiffs: number;
  likedReplies: number;
  compileCleanTurns?: number;
  failedTurns?: number;
  userAcceptedTurns?: number;
  dpoPairCount?: number;
  filePath: string;
  dpoFilePath?: string;
}

// ---- Adaptive RSI Journal & Harness Self-Tuning ----

export type RsiDepth = 'compact' | 'standard' | 'forensic';

export interface TrainingExampleQuery {
  offset?: number;
  limit?: number;
  search?: string;
  filter?: 'all' | 'trainable' | 'excluded' | 'failed' | 'tools';
}

export interface TrainingExampleSummary {
  id: string;
  timestamp: number;
  source: string;
  model: string;
  prompt: string;
  reply: string;
  toolCalls: number;
  tags: string[];
  excluded: boolean;
  trainable: boolean;
  /** What the user did with this turn later: accepted / rejected its edits, or asked again. */
  feedback?: 'accepted' | 'rejected' | 'redone';
}

/** A full training example as the Training tab shows it. */
export interface TrainingTraceRecordView {
  id: string;
  timestamp: number;
  source: string;
  model: string;
  score?: number;
  tags?: string[];
  tools?: unknown[];
  messages: {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string;
    tool_calls?: { type?: 'function'; function: { name: string; arguments: Record<string, unknown> } }[];
  }[];
}

export type FineTuneStage =
  | 'idle'
  | 'checking'
  | 'installing'
  | 'preparing'
  | 'training'
  | 'exporting'
  | 'importing'
  | 'testing'
  | 'done'
  | 'error'
  | 'cancelled';

export interface FineTuneCheck {
  id: 'gpu' | 'python' | 'ollama' | 'env';
  label: string;
  ok: boolean;
  detail: string;
}

export interface FineTuneRun {
  id: string;
  startedAt: number;
  finishedAt?: number;
  baseModel: string;
  tag: string;
  /** Version number among this user's tuned models (v1, v2, ...). */
  version?: number;
  epochs?: number;
  examples: number;
  auto: boolean;
  status: 'done' | 'error' | 'cancelled';
  /** Held-out loss before and after training (lower is better). */
  evalLossBefore?: number;
  evalLossAfter?: number;
  /** Preference pairs used in the DPO pass (0 or missing: no preference pass ran). */
  preferencePairs?: number;
  /** Model the tool-choice check compared against (the one active when training started). */
  comparedWith?: string;
  /** The tuned model answered a tool-use smoke test with a real tool call. */
  toolSmokeOk?: boolean;
  /** Share of held-out prompts where the tuned model picked the same tool as the recorded good answer (0..1). */
  toolAgreement?: number;
  /** Same check run on the model that was active before, for comparison. */
  toolAgreementBase?: number;
  /** Passed the quality gate (held-out loss improved and tool calling still works). */
  passedGate?: boolean;
  previousModel?: string;
  error?: string;
}

export interface FineTuneState {
  stage: FineTuneStage;
  message: string;
  /** 0..1 within the current stage when known. */
  progress?: number;
  step?: number;
  totalSteps?: number;
  runId?: string;
  auto?: boolean;
  logTail: string[];
  checks: FineTuneCheck[];
  envReady: boolean;
  runs: FineTuneRun[];
  trainableTotal: number;
  trainableNew: number;
  /** Set after an auto-switch, until the user dismisses or undoes it. */
  switchedTo?: { tag: string; from: string; runId: string };
}

export interface AutoTrainConfig {
  enabled: boolean;
  /** Minutes of no keyboard/mouse input before an auto run may start. */
  idleMinutes: number;
  /** New trainable examples since the last run needed to start one. */
  minNewExamples: number;
  /** Laptops: only train on mains power. */
  requireAcPower: boolean;
  /** Switch Otto to the new model when it passes the quality gate. */
  autoSwitch: boolean;
  baseModel: string;
  epochs: number;
  /**
   * After the normal pass, a short preference (DPO) pass on answers the user turned down or
   * redid, paired with the better answer to the same request. Runs only with enough pairs.
   */
  preferencePass?: boolean;
}

export type RsiTraceTag = 'compile_clean' | 'failed_turn' | 'user_accepted';

export type RsiTaskClass =
  | 'surgical_edit'
  | 'multi_file_refactor'
  | 'debug_error'
  | 'shell_ops'
  | 'planning'
  | 'general';

export interface RsiEvent {
  id: string;
  turnId: string;
  timestamp: number;
  model: string;
  strideMode: AgentStrideMode | 'chat';
  kind:
    | 'tool_call'
    | 'diagnostic_error'
    | 'error_recovery'
    | 'code_dump_reject'
    | 'repeated_tool_block'
    | 'stuck_escalation'
    | 'tool_repair'
    | 'compression_miss'
    | 'critic_verdict'
    | 'horizon_nudge'
    | 'rule_injected';
  toolName?: string;
  ok?: boolean;
  diagCode?: string;
  errorTemplate?: string;
  fileBasename?: string;
  argsHash?: string;
  argsPreview?: string;
  errorBody?: string;
  verdict?: 'pass' | 'warning';
  ruleIds?: string[];
  detail?: string;
}

export interface RsiTurnCard {
  turnId: string;
  timestamp: number;
  model: string;
  strideMode: AgentStrideMode | 'chat';
  taskClass: RsiTaskClass;
  score: number; // 0..1
  depth: RsiDepth;
  traceTag: RsiTraceTag;
  promptPreview: string;
  filesTouched: string[];
  filesRead?: string[];
  toolsUsed: string[];
  toolSteps: number;
  editedAnyFile: boolean;
  hadUnresolvedDiagError: boolean;
  diagErrorCount: number;
  recoveredCount: number;
  codeDumpRejections: number;
  repeatedToolBlocks: number;
  stuckEscalated: boolean;
  toolRepairs: number;
  errorTemplates: string[];
  injectedRuleIds: string[];
  userAccepted?: boolean;
  checkpointRestored?: boolean;
  evidenceSummary?: string;
}

export interface RsiModelScoreEntry {
  model: string;
  taskClass: RsiTaskClass;
  turns: number;
  compileClean: number;
  failedTurns: number;
  userAccepted: number;
  codeDumpRejections: number;
  editFailures: number;
  toolRepairs: number;
  avgScore: number;
  avgSteps: number;
  updatedAt: number;
}

export interface RsiRouterWeight {
  toolName: string;
  terms: string[];
  fileExts: string[];
  modes: string[];
  hits: number;
  unusedPrehydrations: number;
  score: number;
  updatedAt: number;
}

export interface RsiCoEditEdge {
  fileA: string;
  fileB: string;
  weight: number;
  lastSeenAt: number;
}

export interface RsiCompressorPattern {
  id: string;
  pattern: string;
  label: string;
  hits: number;
  createdAt: number;
}

export interface RsiWorkflowMacroStep {
  tool: string;
  argTemplate: Record<string, string>;
}

export interface RsiWorkflowMacro {
  id: string;
  name: string;
  description: string;
  status: 'quarantine' | 'live' | 'archived';
  steps: RsiWorkflowMacroStep[];
  occurrences: number;
  successCount: number;
  failCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface RsiShadowCase {
  id: string;
  createdAt: number;
  errorTemplate: string;
  toolName: string;
  fileRel?: string;
  promptPreview: string;
  errorSnippet: string;
  fixEvidence: string;
  model: string;
  lastPassed?: boolean;
  lastRunAt?: number;
}

export interface RsiShadowEvalReport {
  timestamp: number;
  casesEvaluated: number;
  matchedByRules: number;
  repairedCleanly: number;
  passRate: number;
  promotedRuleIds: string[];
  flaggedRuleIds: string[];
  summary: string;
}

export interface RsiBudgetWeights {
  astPrefetch: number; // multiplier 0.6..1.5
  repoMap: number; // multiplier 0.6..1.5
  history: number; // multiplier 0.7..1.4
  updatedAt: number;
}

export interface RsiConsolidationReport {
  timestamp: number;
  skippedReason?: string;
  rulesDecayed: number;
  rulesArchived: number;
  duplicatesMerged: number;
  dpoPairsExported: number;
  shadowPassRate?: number;
  summary: string;
}

export interface RsiDashboardState {
  workspacePath: string;
  turns: RsiTurnCard[];
  liveRules: PlaybookRule[];
  quarantineRules: PlaybookRule[];
  archivedRules: PlaybookRule[];
  modelMatrix: RsiModelScoreEntry[];
  routerWeights: RsiRouterWeight[];
  coEditEdges: RsiCoEditEdge[];
  compressorPatterns: RsiCompressorPattern[];
  macros: RsiWorkflowMacro[];
  shadowCases: RsiShadowCase[];
  budgetWeights: Record<string, RsiBudgetWeights>;
  lastShadowReport?: RsiShadowEvalReport;
  lastConsolidation?: RsiConsolidationReport;
  nextTurnDepth: RsiDepth;
  recentAvgScore: number;
}

// ---- Rabbits (Ollama Subagents Orchestrated Under Lead Jack Rabbit) ----

export type RabbitStatus = 'idle' | 'working' | 'completed' | 'error' | 'stopped';

export interface RabbitMessage {
  id: string;
  sender: 'lead' | 'user' | 'rabbit' | 'system' | 'peer';
  /** For 'peer' messages: the agent (or board) it came from. */
  fromId?: string;
  fromName?: string;
  /** Set when the message came from a message board post. */
  boardName?: string;
  content: string;
  thinking?: string;
  images?: ChatImageAttachment[];
  attachments?: { path: string; name: string }[];
  toolCalls?: ToolCallRecord[];
  model?: string;
  timestamp: number;
}

export interface RabbitRecord {
  id: string;
  name: string;
  role: string;
  task: string;
  model: string;
  status: RabbitStatus;
  createdBy: 'lead' | 'user';
  /** The chat that spawned it: it belongs to that chat's Otto and is listed only there. */
  parentSessionId?: string;
  createdAt: number;
  updatedAt: number;
  lastReport?: string;
  unreadCount: number;
  copilotMode?: CodeCopilotMode;
  messages: RabbitMessage[];
  /** Set when spawned from a definition file (.otto/agents/<name>.md). */
  agent?: { name: string; prompt: string; tools: string[]; maxSteps?: number };
  /** Work in its own git worktree so edits never touch the main checkout. */
  isolate?: boolean;
  worktree?: { path: string; branch: string; base: string };
  /** Files this Ottobot wrote (relative to the project); siblings may not replace them. */
  ownedFiles?: string[];
}

export interface RabbitStreamEvent {
  rabbitId: string;
  type: 'token' | 'thinking' | 'status' | 'tool' | 'done';
  token?: string;
  chunk?: string;
  status?: string;
  record?: ToolCallRecord;
}

export interface AgentBoardMember {
  agentId: string;
  name: string;
  joinedAt: number;
  /** Posts newer than this are unread for the member. */
  lastReadAt: number;
}

export interface AgentBoardPost {
  id: string;
  boardId: string;
  authorId: string;
  authorName: string;
  text: string;
  images?: ChatImageAttachment[];
  files?: { path: string; name: string }[];
  timestamp: number;
}

/** A shared message board agents (Otto, Ottobots) and the user join, post to and leave. */
export interface AgentBoard {
  id: string;
  /** Normalized slug shown as #name. */
  name: string;
  topic: string;
  createdBy: string;
  createdAt: number;
  members: AgentBoardMember[];
  posts: AgentBoardPost[];
}

export interface RabbitLeadReport {
  id: string;
  /** 'message' = a direct message to Otto from another agent; default is a report. */
  kind?: 'report' | 'message';
  rabbitId: string;
  rabbitName: string;
  rabbitRole: string;
  summary: string;
  images?: ChatImageAttachment[];
  timestamp: number;
  read: boolean;
}

export interface ScriptRunStatus {
  running: boolean;
  command: string;
  pid?: number;
  exitCode?: number | null;
  startedAt?: number;
}

export interface ProjectInfo {
  workspacePath: string;
  name: string;
  recentProjects: string[];
  npmScripts: Record<string, string>;
  detectedRunCommand: string;
}

export type PanelId =
  | 'chat'
  | 'models'
  | 'shell'
  | 'tools'
  | 'files'
  | 'graphify'
  | 'permissions'
  | 'voice'
  | 'training'
  | 'sessions'
  | 'boards';

export interface PanelMeta {
  id: PanelId;
  title: string;
  shortTitle: string;
  description: string;
  icon: string;
  accent: string;
}

export const PANEL_CATALOG: Record<PanelId, PanelMeta> = {
  chat: {
    id: 'chat',
    title: 'Chat',
    shortTitle: 'Chat',
    description: 'Persistent Ollama agent companion with tool calls, memory & streaming',
    icon: 'MessageSquare',
    accent: 'indigo',
  },
  models: {
    id: 'models',
    title: 'Models',
    shortTitle: 'Models',
    description: 'Curated 8GB-VRAM-tuned Ollama models & one-click installer',
    icon: 'Cpu',
    accent: 'violet',
  },
  shell: {
    id: 'shell',
    title: 'Terminal',
    shortTitle: 'Terminal',
    description: 'Interactive terminal with /safety & agent slash commands',
    icon: 'Terminal',
    accent: 'emerald',
  },
  tools: {
    id: 'tools',
    title: 'Tools',
    shortTitle: 'Tools',
    description: 'Built-in tool suite, prompt-to-tool generator & live side-by-side canvas',
    icon: 'Wrench',
    accent: 'amber',
  },
  files: {
    id: 'files',
    title: 'Files',
    shortTitle: 'Files',
    description: 'Workspace explorer, quick editor & context attachment',
    icon: 'FolderTree',
    accent: 'sky',
  },
  graphify: {
    id: 'graphify',
    title: 'Graphify',
    shortTitle: 'Graphify',
    description: 'Visual knowledge graph, workspace indexing & GraphRAG intelligence amplification',
    icon: 'Network',
    accent: 'fuchsia',
  },
  permissions: {
    id: 'permissions',
    title: 'Permissions',
    shortTitle: 'Permissions',
    description: 'Safety guardrails, system prompt, MCP plugins, LangChain & connectors',
    icon: 'Shield',
    accent: 'rose',
  },
  sessions: {
    id: 'sessions',
    title: 'Sessions',
    shortTitle: 'Sessions',
    description: 'All your chats as a tree: add sub-sessions with + for sub-tasks, report results back',
    icon: 'ListTree',
    accent: 'cyan',
  },
  boards: {
    id: 'boards',
    title: 'Boards',
    shortTitle: 'Boards',
    description: 'Shared boards Otto, Ottobots and you join, post to and leave; @name wakes an Ottobot',
    icon: 'MessagesSquare',
    accent: 'teal',
  },
  training: {
    id: 'training',
    title: 'Training',
    shortTitle: 'Training',
    description: 'Fine-tune a local model on your own Otto history, with Auto Train while idle',
    icon: 'GraduationCap',
    accent: 'emerald',
  },
  voice: {
    id: 'voice',
    title: 'Voice',
    shortTitle: 'Voice',
    description: 'Real-time Ctrl+Shift+Space Whisper/Speech-to-Ollama-to-TTS voice companion',
    icon: 'Mic',
    accent: 'cyan',
  },
};

// ---- Dynamic Resizable Split-Pane Layout ----

export type SplitDirection = 'horizontal' | 'vertical';

export interface SplitNode {
  type: 'split';
  id: string;
  direction: SplitDirection;
  sizes: number[]; // percentages summing to 100
  children: LayoutNode[];
}

export interface PaneNode {
  type: 'pane';
  id: string;
  tabs: PanelId[];
  activeTab: PanelId;
}

export type LayoutNode = SplitNode | PaneNode;

export type LayoutPresetName = 'companion' | 'workbench' | 'tool-studio' | 'graph-explorer';

// ---- Ollama & Hardware ----

export interface CuratedModel {
  id: string;
  name: string;
  tag: string;
  family: string;
  sizeGB: number;
  vramGB: number;
  contextMax: number;
  recommendedCtx8GB: number;
  tokensPerSec4060: string;
  capabilities: ('chat' | 'code' | 'tools' | 'reasoning' | 'vision' | 'embed' | 'fast' | 'uncensored')[];
  badge: string;
  description: string;
  fitRating: 'optimal' | 'tight' | 'offload';
  /** stable = vendor release on ollama.com; experimental = community fine-tune, merge or prune. */
  stability?: 'stable' | 'experimental';
  /** Where the weights come from: Ollama library, an ollama.com user namespace, or Hugging Face GGUF. */
  source?: 'library' | 'community' | 'huggingface';
  /** Honest risk note shown on the card (license, untested tool calling, short context...). */
  caveat?: string;
}

export interface InstalledModel {
  name: string;
  model: string;
  size: number;
  digest: string;
  modified_at: string;
  details?: {
    format?: string;
    family?: string;
    parameter_size?: string;
    quantization_level?: string;
  };
}

export interface RunningModel {
  name: string;
  model: string;
  size: number;
  size_vram: number;
  expires_at: string;
}

export interface OllamaStatus {
  online: boolean;
  baseUrl: string;
  version?: string;
  installedModels: InstalledModel[];
  runningModels: RunningModel[];
  error?: string;
}

export interface SystemMetrics {
  gpuName: string;
  vramTotalMB: number;
  vramUsedMB: number;
  gpuUtilPercent: number;
  gpuTempC: number;
  ramTotalGB: number;
  ramUsedGB: number;
  cpuModel: string;
  cpuCores: number;
  platform: string;
}

export interface PullProgressEvent {
  model: string;
  status: string;
  completed?: number;
  total?: number;
  percent?: number;
  speedMBps?: number;
  done?: boolean;
  error?: string;
}

export interface DiagnosticLogEntry {
  id: string;
  timestamp: number;
  level: 'info' | 'warn' | 'error';
  scope: string;
  message: string;
  details?: string;
}

// ---- Chat & Agent Harness ----

export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCallRecord {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  status: 'pending_approval' | 'running' | 'completed' | 'denied' | 'error';
  result?: string;
  durationMs?: number;
  source?: 'builtin' | 'custom' | 'mcp' | 'langchain';
}

export interface ChatImageAttachment {
  id: string;
  name: string;
  base64: string; // raw base64 without data: prefix for Ollama /api/chat `images`
  mimeType: string;
}

export interface CheckpointFileSnapshot {
  filePath: string;
  relativePath: string;
  existed: boolean;
  beforeContent: string;
  /** How `beforeContent` is encoded; absent means utf8 (older checkpoints). Binary files use base64. */
  encoding?: 'utf8' | 'base64';
  /** File was too large to snapshot; restore leaves it untouched instead of truncating it. */
  skipped?: boolean;
  /** True on lightweight IPC copies when a large or binary snapshot was omitted from renderer payloads. */
  previewOmitted?: boolean;
}

export interface CheckpointRecord {
  id: string;
  label: string;
  source: 'edit_file' | 'write_file' | 'propose_edit' | 'manual';
  timestamp: number;
  files: CheckpointFileSnapshot[];
  restored?: boolean;
  turnId?: string;
  /** Normalized workspace root where this checkpoint was captured. */
  workspacePath?: string;
}

export interface CodeDiagnostic {
  id: string;
  filePath: string;
  relativePath: string;
  line: number;
  col: number;
  severity: 'error' | 'warning' | 'info';
  code?: string;
  message: string;
  source: string;
}

export interface CloudFallbackConfig {
  enabled: boolean;
  provider: 'openai' | 'anthropic' | 'gemini' | 'openrouter' | 'custom';
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  autoEscalateOnFailure: boolean;
}

export interface AgentPack {
  formatVersion: 1;
  id: string;
  name: string;
  description: string;
  author?: string;
  assistantName?: string;
  assistantNickname?: string;
  systemPrompt: string;
  recommendedModel?: string;
  safetyPreset?: SafetyPreset;
  customTools: AgentToolDef[];
  mcpServers: Omit<MCPServerConfig, 'status' | 'lastError' | 'discoveredTools'>[];
}

export interface ChatMessage {
  id: string;
  turnId?: string;
  /** A user message sent while the agent was working, fed into that running turn. */
  steer?: boolean;
  /** Steers that arrived too late for the turn; the app sends them as the next message. */
  unconsumedSteers?: string[];
  role: MessageRole;
  content: string;
  thinking?: string;
  timestamp: number;
  model?: string;
  toolCalls?: ToolCallRecord[];
  /** Thinking and tool calls in the order they happened (newer messages only). */
  chain?: import('./agentChain').AgentChainStep[];
  /** The agent's task list for this turn, as last updated. */
  tasks?: import('./agentChain').AgentTask[];
  /** How the turn ran: plan and ask are read-only (a plan reply offers "Approve & build"). */
  stride?: 'plan' | 'ask' | 'sprint';
  graphContextNodes?: string[];
  attachments?: { path: string; name: string; preview?: string }[];
  images?: ChatImageAttachment[];
  voiceOrigin?: boolean;
  usedCloud?: boolean;
  /**
   * The turn stopped at its tool step limit mid-work. `progressed`: it was still changing files or
   * running Ottobots, so the app continues it on its own (a few times); otherwise it offers Continue.
   */
  unfinished?: { progressed: boolean };
  /** The raw error when the turn failed: the app explains it and offers fixes. */
  error?: string;
}

export interface RecentWorkArea {
  path: string;
  name: string;
  isGitRepo: boolean;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  model: string;
  messages: ChatMessage[];
  summary?: string;
  /** Dedicated work area folder for this chat (scratch subfolder in otto_worktrees, isolated git worktree, or user-picked repo/folder). */
  workspacePath?: string;
  /** Whether this chat uses an isolated scratch subfolder, an isolated git branch worktree, or a chosen repo/folder. */
  workspaceKind?: 'scratch' | 'folder' | 'git-worktree';
  /** Branch name when `workspaceKind === 'git-worktree'`. */
  gitWorktreeBranch?: string;
  /** Source git repository path when `workspaceKind === 'git-worktree'`. */
  gitSourceRepo?: string;
  /** Set on a sub-session: the chat that handed off this sub-task. */
  parentId?: string;
  /** The sub-task the parent gave this sub-session. */
  brief?: string;
  /** When this sub-session last reported its result back to the parent. */
  reportedAt?: number;
}

// ---- Tools & Tool Studio ----

export type PermissionPolicy = 'allow' | 'ask' | 'deny';

export interface ToolParameterSchema {
  type: 'object';
  properties: Record<
    string,
    {
      type: 'string' | 'number' | 'boolean' | 'array' | 'object';
      description: string;
      enum?: string[];
      default?: unknown;
    }
  >;
  required?: string[];
}

export interface AgentToolDef {
  id: string;
  name: string;
  description: string;
  category: 'filesystem' | 'shell' | 'web' | 'graph' | 'system' | 'memory' | 'custom' | 'mcp' | 'langchain';
  builtin: boolean;
  enabled: boolean;
  defaultPolicy: PermissionPolicy;
  parameters: ToolParameterSchema;
  /** JavaScript async function body receiving `(args, ctx)` for custom tools */
  code?: string;
  mcpServerId?: string;
  createdAt?: number;
  updatedAt?: number;
}

// ---- Safety & Permissions ----

export type SafetyPreset = 'strict' | 'balanced' | 'autonomous';

export interface SafetyAuditEntry {
  id: string;
  timestamp: number;
  action: string;
  target: string;
  decision: 'allowed' | 'asked_allowed' | 'asked_denied' | 'blocked';
  reason: string;
}

export interface PendingApproval {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  riskLevel: 'low' | 'medium' | 'high';
  reason: string;
  createdAt: number;
}

export interface SafetyConfig {
  preset: SafetyPreset;
  sandboxToWorkspace: boolean;
  allowedPaths: string[];
  blockedPathPatterns: string[];
  allowedShellPrefixes: string[];
  blockedShellPatterns: string[];
  toolPolicies: Record<string, PermissionPolicy>;
  requireApprovalForWrite: boolean;
  /** Set once in-workspace file writes were switched to allowed by default (one-time migration). */
  writesAllowedByDefault?: boolean;
  /** Set once sleep/shutdown/restart were switched to ask first by default (one-time migration). */
  powerConfirmDefaulted?: boolean;
  requireApprovalForShell: boolean;
  requireApprovalForNetwork: boolean;
  /** Run one-line code (`python -c`, `node -e`, ...) without asking. Default on; off asks every time. */
  allowInlineCode?: boolean;
  /** Names of environment variables holding secrets that Otto's commands may see. All others are hidden. */
  commandSecrets?: string[];
  /** Windows only: commands may write only to the project folder. Default off. */
  lockCommands?: boolean;
  maxToolStepsPerTurn: number;
  /**
   * Actions the user chose "Always allow" for: tool names, or `shell:<command start>` for commands.
   * Kept when the preset changes. Blocked paths/commands and hard-to-undo commands still apply.
   */
  alwaysAllowed?: string[];
}

// ---- Graphify Knowledge Graph ----

export type GraphNodeType = 'file' | 'symbol' | 'concept' | 'memory' | 'tool' | 'entity';

export interface GraphNode {
  id: string;
  label: string;
  type: GraphNodeType;
  summary: string;
  path?: string;
  tags: string[];
  weight: number;
  x?: number;
  y?: number;
  createdAt: number;
  updatedAt: number;
  /** Workspace a memory/concept node was learned in (lower-cased path); unset on older nodes. */
  workspace?: string;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  relation: 'imports' | 'defines' | 'references' | 'relates_to' | 'remembers' | 'uses' | 'co_edit';
  weight: number;
}

export interface KnowledgeGraph {
  workspacePath: string;
  indexedAt: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

// ---- MCP Plugins & Connectors & LangChain ----

export interface MCPServerConfig {
  id: string;
  name: string;
  description: string;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  enabled: boolean;
  status?: 'disconnected' | 'connecting' | 'connected' | 'error';
  lastError?: string;
  discoveredTools?: { name: string; description: string; inputSchema?: ToolParameterSchema }[];
}

export interface ConnectorConfig {
  id: string;
  name: string;
  type: 'webhook' | 'rest_api' | 'obsidian_vault' | 'git_repo' | 'langchain_serve';
  enabled: boolean;
  endpoint?: string;
  localPath?: string;
  headers?: Record<string, string>;
  description: string;
}

export interface LangChainConfig {
  enabled: boolean;
  langServeUrl: string;
  chainMode: 'none' | 'react_agent' | 'graphrag_chain' | 'plan_execute' | 'langserve_remote';
  enableLangSmithTracing: boolean;
  langSmithProject: string;
  langSmithApiKey: string;
  memoryStrategy: 'buffer_window' | 'summary_graph' | 'token_budget';
}

// ---- Intelligence Modulation (8GB VRAM / RTX 4060 Tuning) ----

export interface IntelligenceConfig {
  /** Local fine-tuning: auto-train while idle (default off). */
  autoTrain?: AutoTrainConfig;
  /** Use each model family's recommended sampling instead of the global temperature (default on). */
  useModelProfiles?: boolean;
  /** When Otto starts Ollama: 8-bit KV cache + flash attention, about half the context memory (default on). */
  ollamaKvCacheQ8?: boolean;
  graphRagEnabled: boolean;
  graphTopK: number;
  planActVerify: boolean;
  jsonToolRepair: boolean;
  autoContextCompress: boolean;
  /** Share of the context window (10-70%) chat history may use before older messages are summarized. Default 28. */
  autoCompactPercent?: number;
  contextCompressThresholdTokens: number;
  injectWorkspaceTree: boolean;
  dualModelRouting: boolean;
  fastModel: string;
  smartModel: string;
  embedModel: string;
  extractEpisodicMemory: boolean;
  fimEnabled?: boolean;
  fimModel?: string;
  pinEmbeddingsToCpu?: boolean;
  reflexionEnabled?: boolean;
  astPrefetchEnabled?: boolean;
  /** Numbered buttons and fields of a program's window, for clicking them by number. */
  windowControlList?: boolean;
  /**
   * Before finishing, ask for a check of every requirement in the request that was not tested. Off: in the
   * benchmark a 4B took 2 to 3 times as long with it and solved no more tasks.
   */
  requirementCheckGate?: boolean;
  /** Stop a reply that repeats itself or goes in circles, and ask for the next step instead. On when unset. */
  replyGuard?: boolean;
  kvCacheStablePrefix?: boolean;
  compressToolOutputs?: boolean;
  stuckStepEscalation?: boolean;
  escalationModel?: string;
  criticVerifyEnabled?: boolean;
  recordTrainingTraces?: boolean;
  rsiJournalEnabled?: boolean;
  rsiJudgeOnFailure?: boolean;
  rsiSelfTuningEnabled?: boolean;
  rsiHorizonLedgerEnabled?: boolean;
  rsiIdleConsolidationEnabled?: boolean;
  /** Minutes of idle time before auto-unloading Ollama models from VRAM/RAM (0 = off, default 2). */
  idleUnloadMinutes?: number;
  /** Unload sooner (~45s) when Otto is minimized or unfocused and no agent is running (default true). */
  unloadOnBackground?: boolean;
  /** Quietly pre-warm an unloaded active model as soon as you start typing a prompt (default true). */
  prewarmOnType?: boolean;
}

export interface ModelMemoryState {
  warming: boolean;
  warmingModel: string | null;
  lastUnloadedAt: number;
  lastUnloadedModels: string[];
  idleUnloadMinutes: number;
}

// ---- Voice Pipeline ----

export interface VoiceConfig {
  hotkey: string;
  sttEngine: 'auto' | 'faster-whisper' | 'whisper-cli' | 'windows-speech' | 'web-speech';
  whisperModel: 'tiny.en' | 'base.en' | 'small.en' | 'distil-small.en';
  whisperDevice: 'cuda' | 'cpu' | 'auto';
  ttsEngine: 'auto' | 'windows-sapi' | 'web-speech' | 'piper' | 'kokoro' | 'edge-tts';
  ttsVoice: string;
  ttsRate: number;
  ttsPitch: number;
  autoSpeakResponses: boolean;
  vadSilenceMs: number;
  vadThreshold: number;
  conciseVoicePrompt: boolean;
  floatingHudOnHotkey: boolean;
  wakeWordEnabled?: boolean;
  wakeWordPhrase?: string;
}

// ---- Complete Persisted App Config ----

export interface AgentConfig {
  /** Set only on the in-memory config of a terminal (CLI) run: hides tools that need the app window. Never saved. */
  surface?: 'app' | 'cli';
  /**
   * Runtime only (never saved): this turn's Otto works on a collab host's files over the live link.
   * File tools go to the host; tools that would touch this machine's project or shell are off.
   */
  collabRemote?: { workspaceName: string };
  /**
   * How Otto's file edits land: 'auto' (default) writes them straight away; 'manual' turns them
   * into suggestions you accept or reject change by change.
   */
  agentEditReview?: 'auto' | 'manual';
  assistantName: string;
  assistantNickname: string;
  enableThinking: boolean;
  onboardingCompleted: boolean;
  theme?: AppThemeId;
  strideMode?: AgentStrideMode;
  uiDensity?: 'compact' | 'comfortable';
  uiFontFamily?: 'inter' | 'system' | 'segoe' | 'mono' | 'serif';
  codeFontFamily?: 'jetbrains' | 'cascadia' | 'fira' | 'consolas';
  uiFontSize?: number; // Base UI/text size in px (12 - 18, default 14)
  animationsEnabled?: boolean;
  /** Crisp "animated on 3s" stop-motion cadence (~17fps lively, 10fps idle; smooth while dragging). Default true. */
  stopMotion?: boolean;
  spiderEnabled?: boolean;
  /** Who keeps you company: 'otto' (the robot spider, default) or an animal id from shared/mascots.ts. */
  mascot?: string;
  /** Early features the user switched on (Settings > Preview features). Missing means off. */
  previewFeatures?: Partial<Record<'training' | 'boards' | 'modelComparison' | 'collaboration', boolean>>;
  /** @deprecated The multi-spider swarm was removed; old saved configs may still carry it. */
  spiderCount?: number;
  spiderHealSeconds?: number; // Self-healing duration (1.0 - 6.0s, default 2.5s) for Otto Spider's laser & web-yank cell fractures
  spiderModel?: string;
  windowsControlEnabled?: boolean; // Master toggle for Windows-level OS control tools (sleep, browser tabs, apps, media, windows)
  windowsControlConfirmPower?: boolean;
  /** Project hook files the user trusted: lower-cased absolute path -> hash of the trusted contents. */
  trustedHooks?: Record<string, string>; // When true, asks for confirmation before Sleep / Shutdown / Restart
  windowsPreferredBrowser?: 'default' | 'brave' | 'chrome' | 'edge' | 'firefox';
  ollamaBaseUrl: string;
  activeModel: string;
  workspacePath: string;
  systemPrompt: string;
  temperature: number;
  topP: number;
  numCtx: number;
  numGpu: number;
  repeatPenalty: number;
  safety: SafetyConfig;
  intelligence: IntelligenceConfig;
  voice: VoiceConfig;
  cloud: CloudFallbackConfig;
  mcpServers: MCPServerConfig[];
  connectors: ConnectorConfig[];
  langchain: LangChainConfig;
  updates?: UpdateConfig;
}

// ---- File System ----

export interface FileEntry {
  name: string;
  path: string;
  relativePath: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: number;
  children?: FileEntry[];
}

// ---- Shell ----

export interface ShellOutputEvent {
  sessionId: string;
  data: string;
  stream: 'stdout' | 'stderr' | 'system';
}

// ---- Voice Status ----

export interface VoiceCapabilities {
  hasPython: boolean;
  hasFasterWhisper: boolean;
  hasWhisperCli: boolean;
  hasWindowsSpeech: boolean;
  hasCuda: boolean;
  hasKokoro?: boolean;
  hasPiper?: boolean;
  hasEdgeTts?: boolean;
  windowsVoices: string[];
  pythonPath?: string;
}

// ---- Tailscale Multiplayer Live Collab (Otto Desktop-to-Desktop) ----

export type CollabRole = 'host' | 'codriver' | 'editor' | 'viewer';

export interface TailscalePeerInfo {
  hostName: string;
  dnsName: string;
  ip: string;
  os: string;
  online: boolean;
}

export interface TailscaleStatusInfo {
  installed: boolean;
  running: boolean;
  selfIp: string;
  dnsName: string;
  hostName: string;
  lanIp: string;
  onlinePeers: TailscalePeerInfo[];
  error?: string;
}

export interface CollabPeer {
  id: string;
  name: string;
  color: string;
  role: CollabRole;
  activeFileRel?: string;
  cursorLine?: number;
  cursorCol?: number;
  selectionStartLine?: number;
  selectionStartCol?: number;
  selectionEndLine?: number;
  selectionEndCol?: number;
  joinedAt: number;
  isSelf?: boolean;
}

export interface CollabChatEntry {
  id: string;
  authorId: string;
  authorName: string;
  authorColor: string;
  kind: 'team_chat' | 'otto_prompt' | 'otto_reply' | 'system';
  content: string;
  thinking?: string;
  model?: string;
  timestamp: number;
}

export interface CollabPromptQueueItem {
  id: string;
  authorId: string;
  authorName: string;
  authorColor: string;
  prompt: string;
  copilotMode?: CodeCopilotMode;
  activeFileRel?: string;
  queuedAt: number;
}

export interface CollabRoomState {
  mode: 'off' | 'hosting' | 'joined';
  roomId: string;
  roomName: string;
  hostAddress: string;
  dnsAddress?: string;
  port: number;
  token: string;
  inviteCode: string;
  dnsInviteCode?: string;
  selfPeerId: string;
  selfName: string;
  selfRole: CollabRole;
  defaultGuestRole: 'editor' | 'viewer' | 'codriver';
  editsPaused: boolean;
  /**
   * 'shared': everyone drafts one prompt together (live), host/Co-Drivers send it to the host's Otto.
   * 'individual': each person has their own prompt box; only the code is shared.
   */
  promptMode: 'shared' | 'individual';
  workspaceName: string;
  peers: CollabPeer[];
  messages: CollabChatEntry[];
  promptQueue: CollabPromptQueueItem[];
  activePrompt: CollabPromptQueueItem | null;
  streamContent: string;
  streamThinking: string;
  streamStatus: string;
  files: FileEntry[];
  error?: string;
}

export interface CollabFileSyncEvent {
  fileRel: string;
  content: string;
  revision: number;
  authorId: string;
  authorName: string;
  authorColor: string;
  saved?: boolean;
}

/** User preferences for GitHub branch update checks and automatic updates. */
export interface UpdateConfig {
  /** Check GitHub main/master automatically on startup and periodically. */
  autoCheck: boolean;
  /** Automatically pull/build/install (or apply downloaded release) when behind GitHub. */
  autoUpdate: boolean;
  /** Optional GitHub branch override (empty = auto-detect master/main). */
  branch?: string;
  /** Optional local Otto git checkout path used to pull & rebuild when no GitHub Release exists. */
  sourceRepoPath?: string;
}

/** Background updater state (GitHub main/master branch + GitHub Releases). */
export interface UpdateState {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'updating' | 'ready' | 'none' | 'error';
  version?: string;
  percent?: number;
  currentCommit?: string;
  latestCommit?: string;
  latestCommitMessage?: string;
  latestCommitDate?: string;
  aheadBy?: number;
  branch?: string;
  repo?: string;
  compareUrl?: string;
  /** True when Otto can apply the update in-app (downloaded release or local git checkout). */
  canAutoApply?: boolean;
  progressText?: string;
  error?: string;
  lastCheckedAt?: number;
  /** An older all-users copy in Program Files, which shows up as a second Otto in search. */
  legacyInstall?: string;
}
