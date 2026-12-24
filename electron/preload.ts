import { contextBridge, ipcRenderer } from 'electron';
import type { ChatChanges } from '../shared/chatChanges';
import type { ArenaPresetId, ArenaProgressEvent, ArenaRunRequest } from '../shared/modelArena';
import type {
  ActiveFileContext,
  AgentAwarenessEvent,
  AgentStrideMode,
  AgentConfig,
  AgentPack,
  AgentTimerRecord,
  AgentToolDef,
  AgentUiActionEvent,
  ChatImageAttachment,
  ChatMessage,
  ChatSession,
  CheckpointRecord,
  CodeCopilotMode,
  CodeDiagnostic,
  CollabFileSyncEvent,
  EditSuggestion,
  CollabRoomState,
  ContextBudgetBreakdown,
  CoreMemoryBlock,
  DiagnosticLogEntry,
  FileEntry,
  GitStatusSummary,
  GraphNode,
  KnowledgeGraph,
  LayoutNode,
  LiveFileEditEvent,
  MCPServerConfig,
  MemoryState,
  ModelMemoryState,
  OllamaStatus,
  PanelId,
  PendingApproval,
  PendingUserQuestion,
  PlaybookRule,
  ProjectInfo,
  ProposedEdit,
  PullProgressEvent,
  RabbitLeadReport,
  RabbitRecord,
  RecentWorkArea,
  AgentBoard,
  RabbitStreamEvent,
  RepoMapStats,
  RsiConsolidationReport,
  RsiDashboardState,
  RsiShadowEvalReport,
  SafetyAuditEntry,
  ScriptRunStatus,
  ShellOutputEvent,
  SpiderCommandPayload,
  SystemMetrics,
  TailscaleStatusInfo,
  ToolCallRecord,
  TraceDatasetStats,
  TrainingExampleQuery,
  TrainingExampleSummary,
  TrainingTraceRecordView,
  FineTuneState,
  UserQuestionResponse,
  UpdateState,
  VoiceCapabilities,
  WorkspaceIdeState,
} from '../shared/types';

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api = {
  // Window controls & detachable panels
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowMaximize: () => ipcRenderer.invoke('window:maximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowSetAlwaysOnTop: (flag: boolean) => ipcRenderer.invoke('window:alwaysOnTop', flag),
  detachPanel: (panelId: PanelId, bounds?: { x?: number; y?: number }) =>
    ipcRenderer.invoke('window:detachPanel', panelId, bounds),
  dockPanelBack: (panelId: PanelId) => ipcRenderer.invoke('window:dockPanelBack', panelId),
  toggleVoiceHud: (forceOpen?: boolean) => ipcRenderer.invoke('window:toggleVoiceHud', forceOpen),
  hideVoiceHud: () => ipcRenderer.invoke('window:hideVoiceHud'),

  // Config & layout
  getConfig: (): Promise<AgentConfig> => ipcRenderer.invoke('config:get'),
  saveConfig: (cfg: AgentConfig): Promise<AgentConfig> => ipcRenderer.invoke('config:save', cfg),
  getLayout: (): Promise<LayoutNode> => ipcRenderer.invoke('layout:get'),
  saveLayout: (layout: LayoutNode): Promise<LayoutNode> => ipcRenderer.invoke('layout:save', layout),
  getIdeState: (): Promise<WorkspaceIdeState> => ipcRenderer.invoke('ide:getState'),
  saveIdeState: (state: WorkspaceIdeState): Promise<WorkspaceIdeState> =>
    ipcRenderer.invoke('ide:saveState', state),
  appFactoryReset: (opts?: {
    clearOllamaModels?: boolean;
    relaunchWindow?: boolean;
  }): Promise<{
    ok: boolean;
    clearedEntries: string[];
    deletedModels: string[];
    failedModels: string[];
    error?: string;
  }> => ipcRenderer.invoke('app:factoryReset', opts),

  // Ollama & Hardware
  ollamaStatus: (): Promise<OllamaStatus> => ipcRenderer.invoke('ollama:status'),
  ollamaStart: (): Promise<{ started: boolean; message: string }> =>
    ipcRenderer.invoke('ollama:start'),
  ollamaPull: (model: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('ollama:pull', model),
  ollamaCancelPull: (model: string): Promise<boolean> =>
    ipcRenderer.invoke('ollama:cancelPull', model),
  ollamaDelete: (model: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('ollama:delete', model),
  ollamaUnload: (model: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('ollama:unload', model),
  ollamaUnloadAll: (): Promise<{ unloaded: string[] }> =>
    ipcRenderer.invoke('ollama:unloadAll'),
  ollamaWarmActive: (
    reason?: 'typing' | 'focus' | 'manual'
  ): Promise<{ action: string; model?: string }> =>
    ipcRenderer.invoke('ollama:warm', reason),
  getModelMemoryState: (): Promise<ModelMemoryState> =>
    ipcRenderer.invoke('ollama:memoryState'),
  arenaRun: (req: ArenaRunRequest): Promise<ArenaProgressEvent> =>
    ipcRenderer.invoke('arena:run', req),
  arenaAbort: (): Promise<void> => ipcRenderer.invoke('arena:abort'),
  arenaPickWinner: (model: string, presetId: ArenaPresetId): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('arena:pickWinner', model, presetId),
  ollamaFimComplete: (payload: {
    prefix: string;
    suffix: string;
    model?: string;
  }): Promise<{ completion: string; model: string }> =>
    ipcRenderer.invoke('ollama:fimComplete', payload),
  systemMetrics: (): Promise<SystemMetrics> => ipcRenderer.invoke('system:metrics'),
  /** Opens an http(s)/mailto link in the system browser (anything else is ignored by main). */
  openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke('shell:openExternal', url),

  // Diagnostic Logs
  getLogs: (): Promise<DiagnosticLogEntry[]> => ipcRenderer.invoke('logs:get'),
  clearLogs: (): Promise<void> => ipcRenderer.invoke('logs:clear'),
  getLogPath: (): Promise<string> => ipcRenderer.invoke('logs:path'),

  // Chat & Agent Runner
  getSessions: (): Promise<ChatSession[]> => ipcRenderer.invoke('sessions:get'),
  saveChats: (changes: ChatChanges[]): Promise<void> => ipcRenderer.invoke('sessions:apply', changes),
  agentSend: (payload: {
    sessionId: string;
    history: ChatMessage[];
    userPrompt: string;
    attachments?: { path: string; name: string; content?: string }[];
    images?: ChatImageAttachment[];
    isVoice?: boolean;
    useCloud?: boolean;
    copilotMode?: CodeCopilotMode;
    strideMode?: AgentStrideMode;
    activeFile?: ActiveFileContext;
    collabRemote?: boolean;
  }): Promise<ChatMessage> => ipcRenderer.invoke('agent:send', payload),
  agentAbort: (): Promise<void> => ipcRenderer.invoke('agent:abort'),
  agentSteer: (text: string): Promise<boolean> => ipcRenderer.invoke('agent:steer', text),
  ollamaShow: (model: string): Promise<{ ok: boolean; capabilities: string[]; contextLength?: number; error?: string }> =>
    ipcRenderer.invoke('ollama:show', model),
  suggestionsList: (): Promise<EditSuggestion[]> => ipcRenderer.invoke('suggestions:list'),
  suggestionsAccept: (
    id: string,
    version: number,
    hunks: number[] | 'all'
  ): Promise<{ ok: boolean; error?: string; conflicts?: number }> =>
    ipcRenderer.invoke('suggestions:accept', id, version, hunks),
  suggestionsReject: (id: string, version: number, hunks: number[] | 'all'): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('suggestions:reject', id, version, hunks),
  onSuggestionsChanged: (cb: (list: EditSuggestion[]) => void) => subscribe('suggestions:changed', cb),
  resolveApproval: (
    approvalId: string,
    decision: { approved: boolean; allowForSession?: boolean }
  ): Promise<void> => ipcRenderer.invoke('agent:resolveApproval', approvalId, decision),
  resolveQuestion: (questionId: string, response: UserQuestionResponse): Promise<void> =>
    ipcRenderer.invoke('agent:resolveQuestion', questionId, response),
  timersList: (): Promise<AgentTimerRecord[]> => ipcRenderer.invoke('timers:list'),
  spiderChat: (payload: {
    prompt: string;
    history?: { role: 'user' | 'assistant'; content: string }[];
    contextHint?: string;
  }): Promise<{ ok: boolean; reply: string; model: string; error?: string }> =>
    ipcRenderer.invoke('spider:chat', payload),

  // Tools & Tool Studio
  getTools: (): Promise<AgentToolDef[]> => ipcRenderer.invoke('tools:getAll'),
  saveCustomTool: (tool: AgentToolDef): Promise<AgentToolDef[]> =>
    ipcRenderer.invoke('tools:saveCustom', tool),
  deleteCustomTool: (id: string): Promise<AgentToolDef[]> =>
    ipcRenderer.invoke('tools:deleteCustom', id),
  setBuiltinEnabled: (name: string, enabled: boolean): Promise<AgentToolDef[]> =>
    ipcRenderer.invoke('tools:setBuiltinEnabled', name, enabled),
  testCustomTool: (
    tool: AgentToolDef,
    args: Record<string, unknown>
  ): Promise<{ ok: boolean; output: string; durationMs: number }> =>
    ipcRenderer.invoke('tools:testCustom', tool, args),
  generateTool: (payload: {
    prompt: string;
    existingTool?: AgentToolDef;
    chatHistory?: { role: 'user' | 'assistant'; content: string }[];
  }): Promise<{ tool?: Partial<AgentToolDef>; rawReply: string; error?: string }> =>
    ipcRenderer.invoke('tools:generate', payload),

  // Filesystem & Chat Worktrees
  pickWorkspaceFolder: (): Promise<string | null> => ipcRenderer.invoke('fs:pickWorkspace'),
  createChatWorktree: (label?: string): Promise<{ path: string; name: string; worktreesRoot: string }> =>
    ipcRenderer.invoke('workspace:createChatWorktree', label),
  createGitWorktree: (
    repoPath: string,
    label?: string
  ): Promise<{ ok: boolean; path?: string; name?: string; branch?: string; sourceRepo?: string; error?: string }> =>
    ipcRenderer.invoke('workspace:createGitWorktree', repoPath, label),
  mergeGitWorktree: (
    sourceRepo: string,
    worktreePath: string,
    branch: string
  ): Promise<{ ok: boolean; mergedCommits?: boolean; message: string }> =>
    ipcRenderer.invoke('workspace:mergeGitWorktree', sourceRepo, worktreePath, branch),
  discardGitWorktree: (
    sourceRepo: string,
    worktreePath: string,
    branch: string
  ): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke('workspace:discardGitWorktree', sourceRepo, worktreePath, branch),
  pruneScratchWorktree: (folderPath?: string): Promise<{ removed: string[] }> =>
    ipcRenderer.invoke('workspace:pruneScratch', folderPath),
  promoteScratchWorktree: (
    scratchPath: string
  ): Promise<{ ok: boolean; cancelled?: boolean; destination?: string; copiedFiles: number; error?: string }> =>
    ipcRenderer.invoke('workspace:promoteScratch', scratchPath),
  listRecentWorkAreas: (): Promise<RecentWorkArea[]> => ipcRenderer.invoke('workspace:listRecent'),
  listFiles: (dirPath?: string, depth?: number): Promise<FileEntry[]> =>
    ipcRenderer.invoke('fs:list', dirPath, depth),
  readFile: (filePath: string): Promise<{ ok: boolean; content: string; error?: string }> =>
    ipcRenderer.invoke('fs:read', filePath),
  writeFile: (filePath: string, content: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('fs:write', filePath, content),
  openInExplorer: (targetPath: string): Promise<void> =>
    ipcRenderer.invoke('fs:openInExplorer', targetPath),
  createFile: (
    targetPath: string,
    initialContent?: string
  ): Promise<{ ok: boolean; path?: string; error?: string }> =>
    ipcRenderer.invoke('fs:createFile', targetPath, initialContent),
  createFolder: (targetPath: string): Promise<{ ok: boolean; path?: string; error?: string }> =>
    ipcRenderer.invoke('fs:createFolder', targetPath),
  renamePath: (
    oldPath: string,
    newName: string
  ): Promise<{ ok: boolean; path?: string; error?: string }> =>
    ipcRenderer.invoke('fs:rename', oldPath, newName),
  deletePath: (targetPath: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('fs:delete', targetPath),

  // Graphify Knowledge Graph
  getGraph: (): Promise<KnowledgeGraph> => ipcRenderer.invoke('graph:get'),
  indexWorkspace: (): Promise<KnowledgeGraph> => ipcRenderer.invoke('graph:index'),
  addGraphMemory: (params: {
    label: string;
    summary: string;
    tags?: string[];
    type?: GraphNode['type'];
    relatedTo?: string;
  }): Promise<{ node: GraphNode; graph: KnowledgeGraph }> =>
    ipcRenderer.invoke('graph:addMemory', params),
  deleteGraphNode: (nodeId: string): Promise<KnowledgeGraph> =>
    ipcRenderer.invoke('graph:deleteNode', nodeId),
  queryGraph: (query: string, topK?: number) => ipcRenderer.invoke('graph:query', query, topK),

  // Embedded Shell & Safety /commands
  shellStart: (sessionId: string): Promise<string> => ipcRenderer.invoke('shell:start', sessionId),
  shellExec: (sessionId: string, command: string): Promise<{ handledSlash?: boolean; output?: string; action?: string }> =>
    ipcRenderer.invoke('shell:exec', sessionId, command),
  shellInterrupt: (sessionId: string): Promise<void> =>
    ipcRenderer.invoke('shell:interrupt', sessionId),
  shellWriteRaw: (sessionId: string, data: string): Promise<void> =>
    ipcRenderer.invoke('shell:writeRaw', sessionId, data),
  slashCommand: (
    input: string
  ): Promise<{ handled: boolean; output: string; action?: string; payload?: Record<string, unknown> }> =>
    ipcRenderer.invoke('safety:slash', input),
  getAuditLogs: (): Promise<SafetyAuditEntry[]> => ipcRenderer.invoke('safety:auditGet'),
  clearAuditLogs: (): Promise<void> => ipcRenderer.invoke('safety:auditClear'),

  // MCP Servers
  mcpConnect: (server: MCPServerConfig) => ipcRenderer.invoke('mcp:connect', server),
  mcpDisconnect: (serverId: string) => ipcRenderer.invoke('mcp:disconnect', serverId),

  // Voice Pipeline
  voiceCapabilities: (): Promise<VoiceCapabilities> => ipcRenderer.invoke('voice:capabilities'),
  voiceInstallWhisper: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('voice:installWhisper'),
  voiceInstallNeuralTts: (
    backend: 'kokoro' | 'piper' | 'edge-tts'
  ): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('voice:installNeuralTts', backend),
  /** Rejects with the engine's message when speech-to-text fails (the main process returns it as a value). */
  voiceTranscribe: async (wavBase64: string): Promise<{ text: string; engine: string; latencyMs: number }> => {
    const res = (await ipcRenderer.invoke('voice:transcribe', wavBase64)) as {
      text: string;
      engine: string;
      latencyMs: number;
      error?: string;
    };
    if (res.error) throw new Error(res.error);
    return res;
  },
  voiceSpeak: (text: string, voiceName?: string, rate?: number): Promise<void> =>
    ipcRenderer.invoke('voice:speak', text, voiceName, rate),
  voiceStopSpeaking: (): Promise<void> => ipcRenderer.invoke('voice:stopSpeaking'),

  // Project, Git & Script Runner (Code Mode IDE)
  getProjectInfo: (activeFilePath?: string): Promise<ProjectInfo> =>
    ipcRenderer.invoke('project:info', activeFilePath),
  switchWorkspace: (folderPath: string): Promise<ProjectInfo> =>
    ipcRenderer.invoke('project:switchWorkspace', folderPath),
  getGitStatus: (): Promise<GitStatusSummary> => ipcRenderer.invoke('project:gitStatus'),
  getGitDiff: (filePath?: string, staged?: boolean): Promise<string> =>
    ipcRenderer.invoke('project:gitDiff', filePath, staged),
  gitStage: (relPaths: string[]): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('project:gitStage', relPaths),
  gitUnstage: (relPaths: string[]): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('project:gitUnstage', relPaths),
  gitCommit: (message: string): Promise<{ ok: boolean; output: string }> =>
    ipcRenderer.invoke('project:gitCommit', message),
  gitGenerateCommitMsg: (): Promise<{ ok: boolean; message: string; error?: string }> =>
    ipcRenderer.invoke('project:gitGenerateCommitMsg'),
  scriptStart: (command: string): Promise<ScriptRunStatus> =>
    ipcRenderer.invoke('script:start', command),
  scriptStop: (): Promise<ScriptRunStatus> => ipcRenderer.invoke('script:stop'),
  scriptStatus: (): Promise<ScriptRunStatus> => ipcRenderer.invoke('script:status'),

  // Frontier Codebase Indexer (PageRank RepoMap + BM25 Symbol Search)
  codeIndexRebuild: (): Promise<RepoMapStats> => ipcRenderer.invoke('codeIndex:rebuild'),
  codeIndexStats: (): Promise<RepoMapStats> => ipcRenderer.invoke('codeIndex:stats'),
  codeIndexRepoMap: (opts?: { focusQuery?: string; activeFileRel?: string; tokenBudget?: number }) =>
    ipcRenderer.invoke('codeIndex:repoMap', opts),
  codeIndexSearch: (query: string, topK?: number) =>
    ipcRenderer.invoke('codeIndex:search', query, topK),

  // 4-Tier Hierarchical Memory System
  memoryGet: (): Promise<MemoryState> => ipcRenderer.invoke('memory:get'),
  memoryUpdateCore: (key: CoreMemoryBlock['key'], content: string): Promise<MemoryState> =>
    ipcRenderer.invoke('memory:updateCore', key, content),
  memoryAddEpisode: (params: {
    title: string;
    summary: string;
    facts?: string[];
    filesTouched?: string[];
    tags?: string[];
    importance?: number;
  }) => ipcRenderer.invoke('memory:addEpisode', params),
  memoryDeleteEpisode: (episodeId: string): Promise<MemoryState> =>
    ipcRenderer.invoke('memory:deleteEpisode', episodeId),
  memoryClearRolling: (): Promise<MemoryState> => ipcRenderer.invoke('memory:clearRolling'),
  memoryCompactNow: (history: ChatMessage[], opts?: { sessionId?: string; focus?: string }) =>
    ipcRenderer.invoke('memory:compactNow', history, opts),

  // Checkpoints / Time-Travel Undo
  checkpointsList: (): Promise<CheckpointRecord[]> => ipcRenderer.invoke('checkpoints:list'),
  checkpointsCapture: (
    targetPaths: string[],
    label: string,
    source: 'propose_edit' | 'manual'
  ): Promise<CheckpointRecord> =>
    ipcRenderer.invoke('checkpoints:capture', targetPaths, label, source),
  checkpointsRestore: (
    checkpointId: string
  ): Promise<{ ok: boolean; restoredPaths: string[]; error?: string }> =>
    ipcRenderer.invoke('checkpoints:restore', checkpointId),
  checkpointsClear: (): Promise<void> => ipcRenderer.invoke('checkpoints:clear'),
  checkpointsRestoreSince: (
    since: number
  ): Promise<{ ok: boolean; restoredPaths: string[]; count: number; turnIds: string[]; error?: string }> =>
    ipcRenderer.invoke('checkpoints:restoreSince', since),

  // Local LSP / Compiler Diagnostics ("Problems")
  diagnosticsGet: (): Promise<CodeDiagnostic[]> => ipcRenderer.invoke('diagnostics:get'),
  diagnosticsRun: (activeFilePath?: string): Promise<CodeDiagnostic[]> =>
    ipcRenderer.invoke('diagnostics:run', activeFilePath),

  // Vision / Screenshot Capture
  captureScreen: (): Promise<{ ok: boolean; image?: ChatImageAttachment; error?: string }> =>
    ipcRenderer.invoke('vision:captureScreen'),

  // Encrypted Secrets & Shareable Agent Packs
  setCloudApiKey: (apiKey: string): Promise<{ ok: boolean; hasApiKey: boolean }> =>
    ipcRenderer.invoke('secrets:setCloudKey', apiKey),
  exportAgentPack: (): Promise<{ ok: boolean; path?: string }> =>
    ipcRenderer.invoke('packs:export'),
  importAgentPackFile: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('packs:importFile'),
  applyAgentPack: (pack: AgentPack): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('packs:apply', pack),

  // Message boards and the agent directory
  boardsList: (): Promise<AgentBoard[]> => ipcRenderer.invoke('boards:list'),
  boardsCreate: (name: string, topic?: string): Promise<{ ok: boolean; board?: AgentBoard; error?: string }> =>
    ipcRenderer.invoke('boards:create', name, topic),
  boardsDelete: (boardId: string): Promise<boolean> => ipcRenderer.invoke('boards:delete', boardId),
  boardsAddMember: (boardId: string, agentId: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('boards:addMember', boardId, agentId),
  boardsRemoveMember: (boardId: string, agentId: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('boards:removeMember', boardId, agentId),
  boardsPost: (boardId: string, text: string, images?: ChatImageAttachment[]): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke('boards:post', boardId, text, images),
  agentDirectory: (): Promise<{ id: string; name: string }[]> => ipcRenderer.invoke('boards:directory'),
  onBoardsUpdated: (cb: (boards: AgentBoard[]) => void) => subscribe('sync:boards', cb),

  // Rabbit Subagents (Under Lead Jack Rabbit)
  rabbitsList: (): Promise<RabbitRecord[]> => ipcRenderer.invoke('rabbits:list'),
  rabbitsReports: (): Promise<RabbitLeadReport[]> => ipcRenderer.invoke('rabbits:reports'),
  rabbitSpawn: (payload: {
    name?: string;
    role: string;
    task: string;
    model?: string;
    createdBy?: 'lead' | 'user';
    copilotMode?: CodeCopilotMode;
    images?: ChatImageAttachment[];
    attachments?: { path: string; name: string }[];
    waitForResult?: boolean;
    parentSessionId?: string;
  }): Promise<{ rabbit: RabbitRecord; reply?: string }> =>
    ipcRenderer.invoke('rabbits:spawn', payload),
  rabbitSendMessage: (payload: {
    rabbitId: string;
    sender?: 'lead' | 'user';
    content: string;
    images?: ChatImageAttachment[];
    attachments?: { path: string; name: string }[];
    modelOverride?: string;
    waitForResult?: boolean;
  }): Promise<{ ok: boolean; rabbit?: RabbitRecord; reply?: string; error?: string }> =>
    ipcRenderer.invoke('rabbits:sendMessage', payload),
  rabbitStop: (rabbitId: string): Promise<{ ok: boolean; message: string }> =>
    ipcRenderer.invoke('rabbits:stop', rabbitId),
  rabbitDelete: (rabbitId: string): Promise<RabbitRecord[]> =>
    ipcRenderer.invoke('rabbits:delete', rabbitId),
  rabbitMarkRead: (rabbitId: string): Promise<RabbitRecord[]> =>
    ipcRenderer.invoke('rabbits:markRead', rabbitId),
  rabbitForwardToLead: (
    rabbitId: string,
    summary?: string,
    images?: ChatImageAttachment[]
  ): Promise<RabbitLeadReport | null> =>
    ipcRenderer.invoke('rabbits:forwardToLead', rabbitId, summary, images),
  rabbitsClearFinished: (): Promise<RabbitRecord[]> => ipcRenderer.invoke('rabbits:clearFinished'),

  // Reflexion Playbook Rules, Adaptive RSI Journal & Fine-Tune Training Traces
  playbookList: (): Promise<PlaybookRule[]> => ipcRenderer.invoke('playbook:list'),
  playbookAdd: (rule: string): Promise<PlaybookRule[]> => ipcRenderer.invoke('playbook:add', rule),
  playbookDelete: (ruleId: string): Promise<PlaybookRule[]> =>
    ipcRenderer.invoke('playbook:delete', ruleId),
  rsiDashboard: (): Promise<RsiDashboardState> => ipcRenderer.invoke('rsi:dashboard'),
  rsiPromoteRule: (ruleId: string): Promise<RsiDashboardState> =>
    ipcRenderer.invoke('rsi:promoteRule', ruleId),
  rsiRejectRule: (ruleId: string): Promise<RsiDashboardState> =>
    ipcRenderer.invoke('rsi:rejectRule', ruleId),
  rsiSetMacroStatus: (macroId: string, status: 'live' | 'archived'): Promise<RsiDashboardState> =>
    ipcRenderer.invoke('rsi:setMacroStatus', macroId, status),
  rsiRunShadowEval: (
    autoPromote?: boolean
  ): Promise<{ report: RsiShadowEvalReport; dashboard: RsiDashboardState }> =>
    ipcRenderer.invoke('rsi:runShadowEval', autoPromote),
  rsiRunConsolidation: (
    respectGpuIdle?: boolean
  ): Promise<{
    report: RsiConsolidationReport;
    dashboard: RsiDashboardState;
    traceStats: TraceDatasetStats;
  }> => ipcRenderer.invoke('rsi:runConsolidation', respectGpuIdle),
  rsiExportDpo: (): Promise<{ ok: boolean; count: number; filePath?: string; error?: string }> =>
    ipcRenderer.invoke('rsi:exportDpo'),
  tracesStats: (): Promise<TraceDatasetStats> => ipcRenderer.invoke('traces:stats'),
  tracesRecordLike: (payload: {
    userPrompt: string;
    assistantReply: string;
    model?: string;
    turnId?: string;
    source?: 'user_thumbs_up' | 'accepted_diff';
  }): Promise<TraceDatasetStats> => ipcRenderer.invoke('traces:recordLike', payload),
  tracesExport: (): Promise<{ ok: boolean; count: number; error?: string }> =>
    ipcRenderer.invoke('traces:export'),
  tracesClear: (): Promise<TraceDatasetStats> => ipcRenderer.invoke('traces:clear'),
  tracesList: (q: TrainingExampleQuery): Promise<{ total: number; good: number; items: TrainingExampleSummary[] }> =>
    ipcRenderer.invoke('traces:list', q),
  tracesGet: (id: string): Promise<TrainingTraceRecordView | null> => ipcRenderer.invoke('traces:get', id),
  tracesSetExcluded: (ids: string[], excluded: boolean): Promise<boolean> =>
    ipcRenderer.invoke('traces:setExcluded', ids, excluded),
  tracesDelete: (ids: string[]): Promise<TraceDatasetStats> => ipcRenderer.invoke('traces:delete', ids),
  /** Tell fine-tuning what happened to a turn: its answer was redone (regenerate), accepted or rejected. */
  tracesFeedback: (turnId: string, kind: 'accepted' | 'rejected' | 'redone'): Promise<boolean> =>
    ipcRenderer.invoke('traces:feedback', turnId, kind),
  finetuneState: (): Promise<FineTuneState> => ipcRenderer.invoke('finetune:state'),
  finetunePresets: (): Promise<{ id: string; label: string; size: string; note: string }[]> =>
    ipcRenderer.invoke('finetune:presets'),
  finetuneResolveBase: (input: string): Promise<import('../shared/fineTune').ResolvedBase> =>
    ipcRenderer.invoke('finetune:resolveBase', input),
  finetuneCheck: (): Promise<FineTuneState> => ipcRenderer.invoke('finetune:check'),
  finetuneSetup: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('finetune:setup'),
  finetuneTrain: (opts: { baseModel?: string; epochs?: number }): Promise<boolean> =>
    ipcRenderer.invoke('finetune:train', opts),
  finetuneCancel: (): Promise<void> => ipcRenderer.invoke('finetune:cancel'),
  finetuneUse: (tag: string): Promise<void> => ipcRenderer.invoke('finetune:use', tag),
  finetuneUndoSwitch: (): Promise<void> => ipcRenderer.invoke('finetune:undoSwitch'),
  finetuneDismissSwitch: (): Promise<void> => ipcRenderer.invoke('finetune:dismissSwitch'),
  finetuneDeleteRun: (runId: string): Promise<void> => ipcRenderer.invoke('finetune:deleteRun', runId),
  onFinetuneState: (cb: (st: FineTuneState) => void) => subscribe('finetune:state', cb),

  // Tailscale Multiplayer Live Collab (Desktop-to-Desktop)
  collabTailscaleStatus: (): Promise<TailscaleStatusInfo> =>
    ipcRenderer.invoke('collab:tailscaleStatus'),
  collabGetState: (): Promise<CollabRoomState> => ipcRenderer.invoke('collab:getState'),
  collabStartHosting: (opts?: {
    displayName?: string;
    port?: number;
    defaultGuestRole?: 'editor' | 'viewer' | 'codriver';
    roomName?: string;
  }): Promise<{ ok: boolean; state: CollabRoomState; error?: string }> =>
    ipcRenderer.invoke('collab:startHosting', opts),
  collabJoinRoom: (params: {
    inviteOrHost: string;
    token?: string;
    displayName?: string;
  }): Promise<{ ok: boolean; state: CollabRoomState; error?: string }> =>
    ipcRenderer.invoke('collab:joinRoom', params),
  collabLeaveOrStop: (): Promise<CollabRoomState> => ipcRenderer.invoke('collab:leaveOrStop'),
  collabSetPeerRole: (
    peerId: string,
    role: 'viewer' | 'editor' | 'codriver'
  ): Promise<CollabRoomState> => ipcRenderer.invoke('collab:setPeerRole', peerId, role),
  collabKickPeer: (peerId: string): Promise<CollabRoomState> =>
    ipcRenderer.invoke('collab:kickPeer', peerId),
  collabSetEditsPaused: (paused: boolean): Promise<CollabRoomState> =>
    ipcRenderer.invoke('collab:setEditsPaused', paused),
  collabSetPromptMode: (mode: 'shared' | 'individual'): Promise<CollabRoomState> =>
    ipcRenderer.invoke('collab:setPromptMode', mode),
  collabYOpen: (
    fileRel: string
  ): Promise<{ ok: boolean; fileRel?: string; state?: Uint8Array; error?: string }> =>
    ipcRenderer.invoke('collab:yOpen', fileRel),
  collabYUpdate: (fileRel: string, update: Uint8Array): void => ipcRenderer.send('collab:yUpdate', fileRel, update),
  collabYClose: (fileRel: string): void => ipcRenderer.send('collab:yClose', fileRel),
  collabYSave: (fileRel: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('collab:ySave', fileRel),
  collabOpenRemoteFile: (
    fileRel: string
  ): Promise<{ ok: boolean; content: string; revision: number; error?: string }> =>
    ipcRenderer.invoke('collab:openRemoteFile', fileRel),
  collabSendFileEdit: (fileRel: string, content: string, save?: boolean): Promise<void> =>
    ipcRenderer.invoke('collab:sendFileEdit', fileRel, content, save),
  collabSendCursor: (payload: {
    fileRel?: string;
    line: number;
    col: number;
    selStartLine?: number;
    selStartCol?: number;
    selEndLine?: number;
    selEndCol?: number;
  }): Promise<void> => ipcRenderer.invoke('collab:sendCursor', payload),
  collabSendTeamChat: (content: string): Promise<void> =>
    ipcRenderer.invoke('collab:sendTeamChat', content),
  collabSendOttoPrompt: (params: {
    prompt: string;
    copilotMode?: CodeCopilotMode;
    activeFileRel?: string;
  }): Promise<void> => ipcRenderer.invoke('collab:sendOttoPrompt', params),
  collabBroadcastSpider: (command: SpiderCommandPayload): Promise<void> =>
    ipcRenderer.invoke('collab:broadcastSpider', command),

  // Events
  onAgentToken: (cb: (ev: { sessionId: string; token: string }) => void) =>
    subscribe('agent:token', cb),
  onAgentThinking: (cb: (ev: { sessionId: string; chunk: string }) => void) =>
    subscribe('agent:thinking', cb),
  onAgentTool: (cb: (ev: { sessionId: string; record: ToolCallRecord }) => void) =>
    subscribe('agent:tool', cb),
  onAgentGraph: (cb: (ev: { sessionId: string; nodes: string[] }) => void) =>
    subscribe('agent:graph', cb),
  onAgentStatus: (cb: (ev: { sessionId: string; status: string }) => void) =>
    subscribe('agent:status', cb),
  onAgentReset: (cb: (ev: { sessionId: string; reason: string }) => void) =>
    subscribe('agent:reset', cb),
  onAgentBudget: (cb: (ev: { sessionId: string; budget: ContextBudgetBreakdown }) => void) =>
    subscribe('agent:budget', cb),
  onAgentTasks: (cb: (ev: { sessionId: string; tasks: import('../shared/agentChain').AgentTask[] }) => void) =>
    subscribe('agent:tasks', cb),
  onAgentAwareness: (cb: (ev: AgentAwarenessEvent) => void) => subscribe('agent:awareness', cb),
  onProposedEdit: (cb: (edit: ProposedEdit) => void) => subscribe('agent:proposedEdit', cb),
  onScriptStatus: (cb: (status: ScriptRunStatus) => void) => subscribe('script:status', cb),
  onMemoryUpdated: (cb: (mem: MemoryState) => void) => subscribe('sync:memory', cb),
  onRepoStatsUpdated: (cb: (stats: RepoMapStats) => void) => subscribe('sync:repoStats', cb),
  onLogEntry: (cb: (entry: DiagnosticLogEntry) => void) => subscribe('logs:entry', cb),
  onCheckpointsUpdated: (cb: (list: CheckpointRecord[]) => void) =>
    subscribe('sync:checkpoints', cb),
  onDiagnosticsUpdated: (cb: (list: CodeDiagnostic[]) => void) =>
    subscribe('sync:diagnostics', cb),
  onFileTreeChanged: (cb: (ev: { workspacePath: string }) => void) => subscribe('fs:treeChanged', cb),
  onLiveFileEdit: (cb: (ev: LiveFileEditEvent) => void) => subscribe('fs:liveEdit', cb),
  onApprovalRequest: (cb: (req: PendingApproval) => void) =>
    subscribe('agent:approvalRequest', cb),
  onApprovalResolved: (cb: (ev: { id: string }) => void) =>
    subscribe('agent:approvalResolved', cb),
  onQuestionRequest: (cb: (q: PendingUserQuestion) => void) =>
    subscribe('agent:questionRequest', cb),
  onQuestionResolved: (cb: (ev: { id: string }) => void) =>
    subscribe('agent:questionResolved', cb),
  onUiAction: (cb: (ev: AgentUiActionEvent) => void) => subscribe('agent:uiAction', cb),
  onTimersUpdated: (cb: (timers: AgentTimerRecord[]) => void) => subscribe('sync:timers', cb),
  updaterState: (): Promise<UpdateState> => ipcRenderer.invoke('updater:state'),
  updaterCheck: (): Promise<UpdateState> => ipcRenderer.invoke('updater:check'),
  updaterApply: (): Promise<{ ok: boolean; openedBrowser?: boolean; error?: string }> =>
    ipcRenderer.invoke('updater:apply'),
  updaterInstall: (): Promise<boolean> => ipcRenderer.invoke('updater:install'),
  updaterRemoveLegacy: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('updater:removeLegacy'),
  onUpdaterState: (cb: (s: UpdateState) => void) => subscribe('updater:state', cb),
  onPullProgress: (cb: (ev: PullProgressEvent) => void) => subscribe('ollama:pullProgress', cb),
  onModelMemoryState: (cb: (st: ModelMemoryState) => void) => subscribe('ollama:memoryState', cb),
  onArenaProgress: (cb: (ev: ArenaProgressEvent) => void) => subscribe('arena:progress', cb),
  onShellOutput: (cb: (ev: ShellOutputEvent) => void) => subscribe('shell:output', cb),
  /** Tell main which files in this window have unsaved edits (used to warn before closing Otto). */
  setUnsavedFiles: (names: string[]): Promise<void> => ipcRenderer.invoke('app:setUnsavedFiles', names),
  /** Main asks this window to save everything before quitting; reply with saveAllDone. */
  onSaveAllRequest: (cb: (requestId: string) => void) => subscribe('app:saveAllRequest', cb),
  saveAllDone: (requestId: string, ok: boolean): Promise<void> =>
    ipcRenderer.invoke('app:saveAllDone', requestId, ok),
  onVoiceHotkey: (cb: (ev: { source: string }) => void) => subscribe('voice:hotkey', cb),
  onVoiceInstallLog: (cb: (log: string) => void) => subscribe('voice:installLog', cb),
  onConfigUpdated: (cb: (cfg: AgentConfig) => void) => subscribe('sync:config', cb),
  onGraphUpdated: (cb: (graph: KnowledgeGraph) => void) => subscribe('sync:graph', cb),
  onChatsChanged: (cb: (changes: ChatChanges) => void) => subscribe('sync:chats', cb),
  onPanelDocked: (cb: (panelId: PanelId) => void) => subscribe('sync:panelDocked', cb),
  onRabbitsUpdated: (cb: (rabbits: RabbitRecord[]) => void) => subscribe('sync:rabbits', cb),
  onRabbitStream: (cb: (ev: RabbitStreamEvent) => void) => subscribe('rabbit:stream', cb),
  onRabbitLeadReport: (cb: (report: RabbitLeadReport) => void) => subscribe('rabbit:leadReport', cb),
  onCollabState: (cb: (state: CollabRoomState) => void) => subscribe('collab:state', cb),
  onCollabFileSync: (cb: (ev: CollabFileSyncEvent) => void) => subscribe('collab:fileSync', cb),
  onCollabYUpdate: (cb: (ev: { fileRel: string; update: Uint8Array }) => void) =>
    subscribe('collab:yUpdate', cb),
  onCollabYReset: (cb: (ev: { fileRel: string; state: Uint8Array }) => void) => subscribe('collab:yReset', cb),
  onCollabYSaved: (cb: (ev: { fileRel: string; hash: string }) => void) => subscribe('collab:ySaved', cb),
};

contextBridge.exposeInMainWorld('simpleAgent', api);

export type SimpleAgentAPI = typeof api;
