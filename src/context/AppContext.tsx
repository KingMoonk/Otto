import { useCalmController } from '../lib/useCalmController';
import { MASCOT_VARIABLES, mascotColours } from '../lib/mascotTheme';
import { markCalmProgress, markCalmWorking } from '../lib/calm';
import { explainError } from '../../shared/errorHelp';
import { CONTINUE_PROMPT, shouldAutoContinue } from '../../shared/autoContinue';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ChatSaver } from '../../shared/chatChanges';
import { buildReportForParent, removeSessionKeepChildren } from '../../shared/sessionTree';
import { shortRandomId } from '../../shared/randomId';
import type {
  ActiveFileContext,
  AgentAwarenessEvent,
  AgentStrideMode,
  AgentConfig,
  AgentTimerRecord,
  AgentToolDef,
  AppThemeId,
  AppViewMode,
  ChatImageAttachment,
  ChatMessage,
  ChatSession,
  CheckpointRecord,
  CodeCopilotMode,
  CodeDiagnostic,
  CollabRoomState,
  ContextBudgetBreakdown,
  DiagnosticLogEntry,
  KnowledgeGraph,
  LayoutNode,
  LayoutPresetName,
  MemoryState,
  ModelMemoryState,
  OllamaStatus,
  PanelId,
  PendingApproval,
  PendingUserQuestion,
  ProposedEdit,
  PullProgressEvent,
  RabbitLeadReport,
  RabbitRecord,
  RecentWorkArea,
  RepoMapStats,
  SafetyAuditEntry,
  ScriptRunStatus,
  SpiderActionStep,
  SpiderCommandPayload,
  SystemMetrics,
  ToolCallRecord,
  UserQuestionResponse,
  VoiceCapabilities,
} from '../../shared/types';
import { chainAddAnswer, chainAddThinking, chainAddTool, type AgentChainStep } from '../../shared/agentChain';
import { findSlash } from '../../shared/slashCommands';
import { dropUnknownPanels, getLayoutPreset, withoutPanels, withSessionsPane } from '../../shared/layoutDefaults';
import { PREVIEW_FEATURES, isPreviewOn, switchedOffPreview } from '../../shared/featureStage';
import { resetDock } from '../lib/dockLayout';
import { PANEL_CATALOG } from '../../shared/types';
import { addPanelToPrimaryPane, parseWindowRole, reconcileFailedWorkspaceSwitch } from '../lib/windowSession';
import { setWakeWordLevel } from '../lib/wakeWordMeter';
import { getApi } from '../lib/ipc';
import {
  confirmDiscardUnsavedChanges,
  discardAllUnsavedChanges,
  notifyCollabSessionEnded,
} from '../lib/unsavedRegistry';
import { pulseAura } from '../lib/auraPulse';
import { CODE_BUBBLE_SESSION, goalKickoffPrompt, goalContinuePrompt, goalStatusLine, newGoal, nextGoalStep, resumeGoal, type GoalCommand, type GoalState } from '../../shared/goal';
import {
  AlwaysOnWakeWordListener,
  extractWakeWordCommand,
  playWakeChime,
  speakViaWebSpeech,
} from '../lib/voiceClient';

export interface WakeWordState {
  status: 'off' | 'listening' | 'armed' | 'transcribing' | 'executing' | 'error';
  level: number;
  lastHeard: string;
  lastCommand: string;
  error?: string;
}

export interface AttachedFile {
  path: string;
  name: string;
  content?: string;
}

export interface StreamingTurnState {
  active: boolean;
  sessionId: string;
  content: string;
  thinking: string;
  status: string;
  toolCalls: ToolCallRecord[];
  graphNodes: string[];
  /** Thinking segments and tool calls in order (the chat's live work chain). */
  chain: AgentChainStep[];
  startedAt: number;
  /** The agent's live task list, once it writes one. */
  tasks?: import('../../shared/agentChain').AgentTask[];
}

export interface RabbitStreamState {
  content: string;
  thinking: string;
  status: string;
  toolCalls: ToolCallRecord[];
}

/**
 * What is being written right now. It changes some 25 times a second while a reply comes in and is
 * therefore kept out of useApp(): everything that uses it is drawn again each time.
 */
interface LiveText {
  streaming: StreamingTurnState;
  rabbitStreams: Record<string, RabbitStreamState>;
}

/** The running chat turn without its text: only changes when something happens, not with every word. */
export interface RunningTurn extends Pick<StreamingTurnState, 'active' | 'sessionId' | 'toolCalls'> {
  /** Thinking has come in, but nothing of the answer yet. */
  onlyThinking: boolean;
}

interface AppContextValue {
  viewMode: AppViewMode;
  setViewMode: (mode: AppViewMode) => void;
  commandPaletteOpen: boolean;
  setCommandPaletteOpen: (open: boolean) => void;
  settingsOpen: boolean;
  settingsSection: string;
  settingsFocusNonce: number;
  openSettings: (section?: string) => void;
  closeSettings: () => void;
  setSettingsLocked: (locked: boolean) => void;
  appNotice: string | null;
  dismissAppNotice: () => void;
  docsOpen: boolean;
  openDocs: () => void;
  closeDocs: () => void;
  pendingQuestion: PendingUserQuestion | null;
  resolveQuestion: (response: UserQuestionResponse) => Promise<void>;
  activeTimers: AgentTimerRecord[];
  pendingCodeHandoff: {
    summary?: string;
    filePath?: string;
    line?: number;
    nonce: number;
  } | null;
  clearCodeHandoff: () => void;
  continueInCodeMode: (opts?: { summary?: string; filePath?: string; line?: number }) => void;
  spiderCommand: SpiderCommandPayload | null;
  dispatchSpiderCommand: (steps: SpiderActionStep[], source?: SpiderCommandPayload['source']) => void;
  clearSpiderCommand: () => void;
  collabModalOpen: boolean;
  setCollabModalOpen: (open: boolean) => void;
  collabState: CollabRoomState;

  config: AgentConfig | null;
  updateConfig: (updater: AgentConfig | ((prev: AgentConfig) => AgentConfig)) => Promise<void>;
  layout: LayoutNode;
  /**
   * Replace the dock layout. Accepts a value or an updater (so rapid calls such as split-resize drags
   * never work from a stale tree). Pass { persist: false } for transient updates (mid-drag) and persist
   * once at the end, instead of writing layout.json on every mousemove.
   */
  setLayout: (
    next: LayoutNode | ((prev: LayoutNode) => LayoutNode),
    opts?: { persist?: boolean }
  ) => void;
  /** Set when the initial load of config/layout/sessions from the main process failed. */
  bootError: string | null;
  applyLayoutPreset: (preset: LayoutPresetName) => void;
  /** Incremented whenever the user requests a Code-mode dock/panel layout reset. */
  codeLayoutResetNonce: number;
  /** Resets the panels and layout to defaults for the active view mode (Chat or Code). */
  resetActiveModeLayout: () => void;
  focusPanel: (panelId: PanelId) => void;
  openSideChatSplit: (side?: 'left' | 'right' | 'bottom') => Promise<void>;
  detachedPanels: PanelId[];
  detachPanel: (panelId: PanelId, bounds?: { x?: number; y?: number }) => Promise<void>;

  ollamaStatus: OllamaStatus;
  refreshOllama: () => Promise<void>;
  modelMemoryState: ModelMemoryState;
  /** Called as the user types in a chat composer so an idle-unloaded model quietly pre-warms. */
  notifyUserTyping: (draftText?: string) => void;
  metrics: SystemMetrics | null;
  pullProgress: Record<string, PullProgressEvent>;
  startModelPull: (model: string) => Promise<{ ok: boolean; error?: string }>;
  dismissPullProgress: (model: string) => void;
  logs: DiagnosticLogEntry[];
  clearLogs: () => Promise<void>;

  sessions: ChatSession[];
  activeSessionId: string;
  setActiveSessionId: (id: string) => void;
  /** New chat; top-level chats get a fresh scratch subfolder under otto_worktrees unless workspacePath is supplied. */
  createNewSession: (opts?: {
    parentId?: string;
    title?: string;
    brief?: string;
    workspacePath?: string;
    workspaceKind?: 'scratch' | 'folder';
  }) => Promise<string>;
  /** Recent user repos/folders (excluding otto_worktrees scratch dirs) for the New Chat work-area picker. */
  recentWorkAreas: RecentWorkArea[];
  refreshRecentWorkAreas: () => Promise<void>;
  /** Assign a repo/folder (or scratch folder) as the active chat session's work area and switch Otto to it. */
  setSessionWorkspace: (folderPath: string, kind?: 'scratch' | 'folder') => Promise<boolean>;
  /** Create a fresh otto_worktrees scratch subfolder for the active chat session. */
  startScratchWorkspaceForActiveSession: () => Promise<void>;
  /** Open the OS folder picker and bind the chosen repo/folder to the active chat session. */
  pickWorkspaceForActiveSession: () => Promise<string | null>;
  /** Create an isolated Git branch worktree from a git repository for the active chat session. */
  createGitWorktreeForActiveSession: (repoPath: string) => Promise<{ ok: boolean; error?: string; branch?: string }>;
  /** Commit & merge the active chat's isolated Git worktree back into its source repository. */
  mergeActiveGitWorktree: () => Promise<{ ok: boolean; message: string }>;
  /** Discard the active chat's isolated Git worktree and return to its source repository. */
  discardActiveGitWorktree: () => Promise<{ ok: boolean; message: string }>;
  /** Copy a scratch worktree into a chosen permanent project folder and switch to it. */
  promoteActiveScratchWorkspace: () => Promise<{ ok: boolean; cancelled?: boolean; destination?: string; copiedFiles: number; error?: string }>;
  renameSession: (id: string, title: string) => Promise<void>;
  /** Post a sub-session's latest result into its parent chat. */
  reportToParent: (childId: string) => Promise<boolean>;
  deleteSession: (id: string) => Promise<void>;
  /** Adds a slash command and its result to the active chat as a note (not sent to the agent). */
  appendChatNote: (command: string, output?: string) => void;
  /** Empties the active chat's messages. */
  clearActiveChat: () => void;
  /** Drops this message and everything after it from the active chat. */
  truncateChatAt: (messageId: string) => void;
  /** Starts a new chat with the messages before this one. */
  forkChatAt: (messageId: string) => Promise<void>;
  /** The running chat turn. Its text is in useLiveText(). */
  turn: RunningTurn;
  /** True while another surface (e.g. Code mode's assistant bubble) owns the shared agent turn. */
  externalTurnActive: boolean;
  setExternalTurnActive: (active: boolean) => void;
  lastBudget: ContextBudgetBreakdown | null;
  awareness: AgentAwarenessEvent | null;
  sendChatMessage: (
    prompt: string,
    opts?: {
      isVoice?: boolean;
      useCloud?: boolean;
      images?: ChatImageAttachment[];
      extraAttachments?: AttachedFile[];
      copilotMode?: CodeCopilotMode;
      strideMode?: AgentStrideMode;
      activeFile?: ActiveFileContext;
    }
  ) => Promise<ChatMessage | null>;
  abortChat: () => Promise<void>;
  /** The goal Otto keeps working on (`/goal`), if any. */
  goal: GoalState | null;
  /** Runs a parsed `/goal` command (in Chat, or Code mode's assistant); returns the note to show. */
  goalCommand: (cmd: GoalCommand, surface?: 'chat' | 'code') => string;
  /** Code mode sends its own turns: it registers how, and reports each finished turn here. */
  registerGoalSender: (surface: 'code', send: ((prompt: string) => void) | null) => void;
  goalTurnEnded: (sessionId: string, msg: ChatMessage, failed: boolean) => void;
  /** Feed a message into the running turn. False when nothing is running. */
  steerChat: (text: string) => Promise<boolean>;

  proposedEdits: ProposedEdit[];
  acceptProposedEdit: (editId: string) => Promise<boolean>;
  rejectProposedEdit: (editId: string) => void;

  checkpoints: CheckpointRecord[];
  restoreCheckpoint: (checkpointId: string) => Promise<{ ok: boolean; restoredPaths: string[]; error?: string }>;
  diagnostics: CodeDiagnostic[];
  runDiagnostics: (activeFilePath?: string) => Promise<CodeDiagnostic[]>;
  onboardingOpen: boolean;
  setOnboardingOpen: (open: boolean) => void;

  memoryState: MemoryState | null;
  refreshMemory: () => Promise<void>;
  repoStats: RepoMapStats | null;
  rebuildCodeIndex: () => Promise<void>;
  scriptStatus: ScriptRunStatus;

  attachedFiles: AttachedFile[];
  attachFileToChat: (file: AttachedFile) => void;
  removeAttachment: (path: string) => void;

  tools: AgentToolDef[];
  refreshTools: () => Promise<void>;

  graph: KnowledgeGraph;
  refreshGraph: () => Promise<void>;
  rebuildGraph: () => Promise<void>;

  pendingApproval: PendingApproval | null;
  /** Number of approval requests waiting (including the one shown). */
  pendingApprovalCount: number;
  resolveApproval: (approved: boolean, allowForSession?: boolean, alwaysAllowRule?: string) => Promise<void>;
  auditLogs: SafetyAuditEntry[];
  refreshAuditLogs: () => Promise<void>;

  voiceCaps: VoiceCapabilities | null;
  refreshVoiceCaps: () => Promise<void>;
  wakeWordState: WakeWordState;
  shellLines: { id: string; text: string; stream: 'stdout' | 'stderr' | 'system' }[];
  appendShellLine: (text: string, stream?: 'stdout' | 'stderr' | 'system') => void;
  clearShellLines: () => void;

  // Rabbit Subagents (Orchestrated Under Lead Jack Rabbit)
  rabbits: RabbitRecord[];
  rabbitReports: RabbitLeadReport[];
  activeThreadId: 'lead' | string;
  selectThread: (threadId: 'lead' | string, switchToChat?: boolean) => void;
  cycleThread: (dir: -1 | 1) => void;
  spawnRabbit: (payload: {
    name?: string;
    role: string;
    task: string;
    model?: string;
    copilotMode?: CodeCopilotMode;
    images?: ChatImageAttachment[];
    attachments?: { path: string; name: string }[];
    openImmediately?: boolean;
  }) => Promise<RabbitRecord>;
  sendRabbitMessage: (payload: {
    rabbitId: string;
    content: string;
    images?: ChatImageAttachment[];
    attachments?: { path: string; name: string }[];
    modelOverride?: string;
  }) => Promise<void>;
  stopRabbit: (rabbitId: string) => Promise<void>;
  deleteRabbit: (rabbitId: string) => Promise<void>;
  forwardRabbitToLead: (rabbitId: string, summary?: string) => Promise<void>;
  clearFinishedRabbits: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);
const LiveTextContext = createContext<LiveText | null>(null);

function findPanelInLayout(node: LayoutNode, panelId: PanelId): boolean {
  if (node.type === 'pane') return node.tabs.includes(panelId);
  return node.children.some((c) => findPanelInLayout(c, panelId));
}

function activatePanelInLayout(node: LayoutNode, panelId: PanelId): LayoutNode {
  if (node.type === 'pane') {
    if (node.tabs.includes(panelId)) {
      return { ...node, activeTab: panelId };
    }
    return node;
  }
  return { ...node, children: node.children.map((c) => activatePanelInLayout(c, panelId)) };
}

const IDLE_STREAMING: StreamingTurnState = {
  active: false,
  sessionId: '',
  content: '',
  thinking: '',
  status: 'Ready',
  toolCalls: [],
  graphNodes: [],
  chain: [],
  startedAt: 0,
};

/** Max terminal lines kept in memory (previously slice(-450) + the new line). */
const SHELL_LINE_CAP = 451;

/** How often buffered stream tokens are committed to React state (ms). */
const STREAM_FLUSH_MS = 40;

function describeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^Error:\s*/i, '');
}

function layoutHasActivePanel(node: LayoutNode, panelId: PanelId): boolean {
  if (node.type === 'pane') return node.activeTab === panelId;
  return node.children.some((c) => layoutHasActivePanel(c, panelId));
}

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const api = getApi();
  const windowRole = useMemo(() => parseWindowRole(window.location.search), []);
  const [viewMode, setViewMode] = useState<AppViewMode>('chat');
  const [commandPaletteOpen, setCommandPaletteOpenState] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsLockedRef = useRef(false);
  const setSettingsLocked = useCallback((locked: boolean) => {
    settingsLockedRef.current = locked;
  }, []);
  const [settingsSection, setSettingsSection] = useState('general');
  const [settingsFocusNonce, setSettingsFocusNonce] = useState(0);
  const [appNotice, setAppNotice] = useState<string | null>(null);
  const appNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [docsOpen, setDocsOpen] = useState(false);
  const [activeTimers, setActiveTimers] = useState<AgentTimerRecord[]>([]);
  const [pendingCodeHandoff, setPendingCodeHandoff] = useState<{
    summary?: string;
    filePath?: string;
    line?: number;
    nonce: number;
  } | null>(null);
  const [wakeWordState, setWakeWordState] = useState<WakeWordState>({
    status: 'off',
    level: 0,
    lastHeard: '',
    lastCommand: '',
  });
  const wakeBusyRef = useRef(false);
  const wakeCooldownUntilRef = useRef(0);
  const wakeArmedUntilRef = useRef(0);
  const wakeArmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [config, setConfig] = useState<AgentConfig | null>(null);
  const [layout, setLayoutState] = useState<LayoutNode>(() => getLayoutPreset('companion'));
  const [codeLayoutResetNonce, setCodeLayoutResetNonce] = useState(0);
  const [detachedPanels, setDetachedPanels] = useState<PanelId[]>([]);
  const [lastBudget, setLastBudget] = useState<ContextBudgetBreakdown | null>(null);
  const [awareness, setAwareness] = useState<AgentAwarenessEvent | null>(null);
  const [proposedEdits, setProposedEdits] = useState<ProposedEdit[]>([]);
  const [checkpoints, setCheckpoints] = useState<CheckpointRecord[]>([]);
  const [diagnostics, setDiagnostics] = useState<CodeDiagnostic[]>([]);
  const [onboardingOpen, setOnboardingOpenState] = useState(false);
  const [spiderCommand, setSpiderCommand] = useState<SpiderCommandPayload | null>(null);
  const [collabModalOpen, setCollabModalOpenState] = useState(false);
  const [collabState, setCollabState] = useState<CollabRoomState>({
    mode: 'off',
    roomId: '',
    roomName: '',
    hostAddress: '',
    port: 4747,
    token: '',
    inviteCode: '',
    selfPeerId: '',
    selfName: '',
    selfRole: 'host',
    defaultGuestRole: 'editor',
    editsPaused: false,
    promptMode: 'individual',
    workspaceName: '',
    peers: [],
    messages: [],
    promptQueue: [],
    activePrompt: null,
    streamContent: '',
    streamThinking: '',
    streamStatus: '',
    files: [],
  });
  const collabModeRef = useRef<CollabRoomState['mode']>('off');
  collabModeRef.current = collabState.mode;

  const dispatchSpiderCommand = useCallback(
    (steps: SpiderActionStep[], source: SpiderCommandPayload['source'] = 'user') => {
      if (!steps || steps.length === 0) return;
      const cmd: SpiderCommandPayload = {
        id: `spd-${Date.now().toString(36)}-${shortRandomId(3)}`,
        source,
        steps: steps.slice(0, 8),
        interrupt: true,
      };
      setSpiderCommand(cmd);
      if (collabModeRef.current !== 'off') {
        void getApi().collabBroadcastSpider(cmd);
      }
    },
    []
  );
  const clearSpiderCommand = useCallback(() => setSpiderCommand(null), []);

  useEffect(() => {
    const api = getApi();
    const applyCollabState = (st: CollabRoomState) => {
      setCollabState(st);
      if (st.mode !== 'joined') notifyCollabSessionEnded();
    };
    void api.collabGetState().then(applyCollabState).catch(() => {});
    const unsub = api.onCollabState(applyCollabState);
    return () => unsub();
  }, []);
  const [memoryState, setMemoryState] = useState<MemoryState | null>(null);
  const [repoStats, setRepoStats] = useState<RepoMapStats | null>(null);
  const [scriptStatus, setScriptStatus] = useState<ScriptRunStatus>({ running: false, command: '' });
  const [ollamaStatus, setOllamaStatus] = useState<OllamaStatus>({
    online: false,
    baseUrl: 'http://127.0.0.1:11434',
    installedModels: [],
    runningModels: [],
  });
  const [modelMemoryState, setModelMemoryState] = useState<ModelMemoryState>({
    warming: false,
    warmingModel: null,
    lastUnloadedAt: 0,
    lastUnloadedModels: [],
    idleUnloadMinutes: 2,
  });
  const typingWarmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypingWarmCallRef = useRef(0);
  const [metrics, setMetrics] = useState<SystemMetrics | null>(null);
  const [pullProgress, setPullProgress] = useState<Record<string, PullProgressEvent>>({});
  const [logs, setLogs] = useState<DiagnosticLogEntry[]>([]);

  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionIdState] = useState<string>('');
  const [recentWorkAreas, setRecentWorkAreas] = useState<RecentWorkArea[]>([]);
  const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([]);
  const [tools, setTools] = useState<AgentToolDef[]>([]);
  const [graph, setGraph] = useState<KnowledgeGraph>({
    workspacePath: '',
    indexedAt: 0,
    nodes: [],
    edges: [],
  });
  // Approval / question requests are queued: parallel Ottobots can ask at the same time, and replacing a
  // pending request with a newer one would leave the first tool call waiting forever.
  const [approvalQueue, setApprovalQueue] = useState<PendingApproval[]>([]);
  const pendingApproval = approvalQueue[0] ?? null;
  const pendingApprovalRef = useRef<PendingApproval | null>(null);
  pendingApprovalRef.current = pendingApproval;
  const [questionQueue, setQuestionQueue] = useState<PendingUserQuestion[]>([]);
  const pendingQuestion = questionQueue[0] ?? null;
  const resolvedRequestIdsRef = useRef<Set<string>>(new Set());
  const logQueueRef = useRef<DiagnosticLogEntry[]>([]);
  const logFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [auditLogs, setAuditLogs] = useState<SafetyAuditEntry[]>([]);
  const [voiceCaps, setVoiceCaps] = useState<VoiceCapabilities | null>(null);
  const [shellLines, setShellLines] = useState<
    { id: string; text: string; stream: 'stdout' | 'stderr' | 'system' }[]
  >([]);
  const [rabbits, setRabbits] = useState<RabbitRecord[]>([]);
  const [rabbitStreams, setRabbitStreams] = useState<Record<string, RabbitStreamState>>({});
  const [rabbitReports, setRabbitReports] = useState<RabbitLeadReport[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<'lead' | string>('lead');
  // Ottobots belong to the chat that spawned them: each chat lists only its own.
  const sessionRabbits = useMemo(() => rabbits.filter((r) => r.parentSessionId === activeSessionId), [rabbits, activeSessionId]);
  const rabbitsRef = useRef<RabbitRecord[]>(sessionRabbits);
  rabbitsRef.current = sessionRabbits;
  // Switching chats leaves an Ottobot thread that belongs to the previous chat.
  useEffect(() => {
    if (activeThreadId !== 'lead' && rabbits.some((r) => r.id === activeThreadId) && !sessionRabbits.some((r) => r.id === activeThreadId)) {
      setActiveThreadId('lead');
    }
  }, [activeThreadId, rabbits, sessionRabbits]);
  const activeThreadRef = useRef<'lead' | string>(activeThreadId);
  activeThreadRef.current = activeThreadId;

  const [streaming, setStreamingState] = useState<StreamingTurnState>(IDLE_STREAMING);
  const streamingRef = useRef(streaming);
  streamingRef.current = streaming;
  const setStreaming = useCallback(
    (next: StreamingTurnState | ((prev: StreamingTurnState) => StreamingTurnState)) => {
      if (typeof next === 'function') {
        setStreamingState((prev) => {
          const resolved = next(prev);
          streamingRef.current = resolved;
          return resolved;
        });
      } else {
        streamingRef.current = next;
        setStreamingState(next);
      }
    },
    []
  );
  const [externalTurnActive, setExternalTurnActiveState] = useState(false);
  const externalTurnActiveRef = useRef(false);
  const setExternalTurnActive = useCallback((active: boolean) => {
    externalTurnActiveRef.current = active;
    setExternalTurnActiveState(active);
  }, []);
  // Monotonic id of the chat turn that currently owns `streaming`, so an older turn finishing late
  // (e.g. a wake-word command sent mid-turn) can't wipe the live state of a newer one.
  const turnSeqRef = useRef(0);

  // Token batching: agent/rabbit tokens arrive one IPC message per token. Committing each one to state
  // re-rendered every useApp() consumer (the whole shell) per token. Buffer and flush ~25x/s instead.
  const agentTokenBufRef = useRef<Map<string, { content: string; thinking: string }>>(new Map());
  const rabbitTokenBufRef = useRef<Map<string, { content: string; thinking: string }>>(new Map());
  const streamFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sessionsRef = useRef<ChatSession[]>(sessions);
  sessionsRef.current = sessions;
  const chatSaverRef = useRef<ChatSaver | null>(null);
  chatSaverRef.current ??= new ChatSaver((changes) => api.saveChats(changes));
  /** Sends what changed in the chats since the last save; other windows and `otto` may have added more. */
  const saveChats = useCallback((next: ChatSession[]) => chatSaverRef.current!.save(next), []);
  const activeSessionRef = useRef<string>(activeSessionId);
  activeSessionRef.current = activeSessionId;
  const configRef = useRef<AgentConfig | null>(config);
  configRef.current = config;

  const refreshOllama = useCallback(async () => {
    const st = await api.ollamaStatus();
    setOllamaStatus(st);
  }, [api]);

  const startModelPull = useCallback(
    async (model: string): Promise<{ ok: boolean; error?: string }> => {
      const tag = model.trim();
      if (!tag) return { ok: false, error: 'Empty model tag' };
      setPullProgress((prev) => ({
        ...prev,
        [tag]: { model: tag, status: 'Starting download...', percent: 0, done: false },
      }));
      const res = await api.ollamaPull(tag);
      await refreshOllama();
      return res;
    },
    [api, refreshOllama]
  );

  const dismissPullProgress = useCallback((model: string) => {
    setPullProgress((prev) => {
      const next = { ...prev };
      delete next[model];
      return next;
    });
  }, []);

  const clearLogs = useCallback(async () => {
    await api.clearLogs();
    setLogs([]);
  }, [api]);

  const refreshTools = useCallback(async () => {
    const t = await api.getTools();
    setTools(t);
  }, [api]);

  const refreshGraph = useCallback(async () => {
    const g = await api.getGraph();
    setGraph(g);
  }, [api]);

  const rebuildGraph = useCallback(async () => {
    const g = await api.indexWorkspace();
    setGraph(g);
  }, [api]);

  const refreshAuditLogs = useCallback(async () => {
    const logs = await api.getAuditLogs();
    setAuditLogs(logs);
  }, [api]);

  const voiceCapsLoadedRef = useRef(false);
  const refreshVoiceCaps = useCallback(async () => {
    voiceCapsLoadedRef.current = true;
    const caps = await api.voiceCapabilities();
    setVoiceCaps(caps);
  }, [api]);

  // Load voice capabilities lazily on the first time the Voice panel becomes visible (or detached Voice
  // window opens) so normal startup avoids spawning 3 OS subprocesses (python + where + powershell).
  useEffect(() => {
    if (voiceCapsLoadedRef.current) return;
    const params = new URLSearchParams(window.location.search);
    const detachedVoice = params.get('detached') === 'voice';
    if (!detachedVoice && !layoutHasActivePanel(layout, 'voice')) return;
    void refreshVoiceCaps().catch(() => {});
  }, [layout, refreshVoiceCaps]);

  const refreshMemory = useCallback(async () => {
    const m = await api.memoryGet();
    setMemoryState(m);
  }, [api]);

  const rebuildCodeIndex = useCallback(async () => {
    const stats = await api.codeIndexRebuild();
    setRepoStats(stats);
  }, [api]);

  const acceptProposedEdit = useCallback(
    async (editId: string): Promise<boolean> => {
      const targetEdit = proposedEdits.find((e) => e.id === editId);
      if (!targetEdit) return false;
      const readRes = await api.readFile(targetEdit.filePath);
      if (!readRes.ok || !readRes.content.includes(targetEdit.target)) return false;
      // Auto-snapshot before applying patch for 1-click Time-Travel Undo!
      await api.checkpointsCapture(
        [targetEdit.filePath],
        `Accept patch: ${targetEdit.relativePath}`,
        'propose_edit'
      );
      const updated = readRes.content.replace(targetEdit.target, targetEdit.replacement);
      const writeRes = await api.writeFile(targetEdit.filePath, updated);
      if (!writeRes.ok) return false;
      setProposedEdits((prev) =>
        prev.map((e) => (e.id === editId ? { ...e, status: 'applied' } : e))
      );
      void api.codeIndexRebuild().then(setRepoStats);
      return true;
    },
    [api, proposedEdits]
  );

  const restoreCheckpoint = useCallback(
    async (checkpointId: string) => {
      const res = await api.checkpointsRestore(checkpointId);
      if (res.ok) {
        void api.codeIndexRebuild().then(setRepoStats);
      }
      return res;
    },
    [api]
  );

  const runDiagnostics = useCallback(
    async (activeFilePath?: string) => {
      const list = await api.diagnosticsRun(activeFilePath);
      setDiagnostics(list);
      return list;
    },
    [api]
  );

  const rejectProposedEdit = useCallback((editId: string) => {
    setProposedEdits((prev) =>
      prev.map((e) => (e.id === editId ? { ...e, status: 'rejected' } : e))
    );
  }, []);

  // Terminal output arrives as many small chunks; copying the 450-line buffer and re-rendering the
  // whole shell per chunk was expensive. Queue lines (local + IPC, in arrival order) and commit once
  // per animation frame, keeping the same cap.
  const shellQueueRef = useRef<{ id: string; text: string; stream: 'stdout' | 'stderr' | 'system' }[]>([]);
  const shellFlushRafRef = useRef<number | null>(null);
  const enqueueShellLine = useCallback((text: string, stream: 'stdout' | 'stderr' | 'system') => {
    const q = shellQueueRef.current;
    q.push({ id: `${Date.now()}-${shortRandomId(3)}`, text, stream });
    if (q.length > SHELL_LINE_CAP) q.splice(0, q.length - SHELL_LINE_CAP);
    if (shellFlushRafRef.current !== null) return;
    shellFlushRafRef.current = requestAnimationFrame(() => {
      shellFlushRafRef.current = null;
      const batch = shellQueueRef.current;
      if (batch.length === 0) return;
      shellQueueRef.current = [];
      setShellLines((prev) => [...prev, ...batch].slice(-SHELL_LINE_CAP));
    });
  }, []);
  useEffect(
    () => () => {
      if (shellFlushRafRef.current !== null) cancelAnimationFrame(shellFlushRafRef.current);
    },
    []
  );

  const appendShellLine = useCallback(
    (text: string, stream: 'stdout' | 'stderr' | 'system' = 'stdout') => enqueueShellLine(text, stream),
    [enqueueShellLine]
  );

  const clearShellLines = useCallback(() => {
    shellQueueRef.current = [];
    setShellLines([]);
  }, []);

  const showAppNotice = useCallback((text: string) => {
    setAppNotice(text);
    if (appNoticeTimerRef.current) clearTimeout(appNoticeTimerRef.current);
    appNoticeTimerRef.current = setTimeout(() => {
      appNoticeTimerRef.current = null;
      setAppNotice(null);
    }, 6500);
  }, []);
  const dismissAppNotice = useCallback(() => {
    if (appNoticeTimerRef.current) {
      clearTimeout(appNoticeTimerRef.current);
      appNoticeTimerRef.current = null;
    }
    setAppNotice(null);
  }, []);
  useEffect(() => () => {
    if (appNoticeTimerRef.current) clearTimeout(appNoticeTimerRef.current);
  }, []);

  const setCommandPaletteOpen = useCallback((open: boolean) => {
    if (open) {
      if (settingsLockedRef.current || pendingApprovalRef.current) return;
      setSettingsOpen(false);
      setDocsOpen(false);
      setCollabModalOpenState(false);
      setOnboardingOpenState(false);
    }
    setCommandPaletteOpenState(open);
  }, []);

  const setCollabModalOpen = useCallback((open: boolean) => {
    if (open) {
      if (settingsLockedRef.current || pendingApprovalRef.current) return;
      setCommandPaletteOpenState(false);
      setSettingsOpen(false);
      setDocsOpen(false);
      setOnboardingOpenState(false);
    }
    setCollabModalOpenState(open);
  }, []);

  const setOnboardingOpen = useCallback((open: boolean) => {
    if (open) {
      if (settingsLockedRef.current) return;
      setCommandPaletteOpenState(false);
      setSettingsOpen(false);
      setDocsOpen(false);
      setCollabModalOpenState(false);
    }
    setOnboardingOpenState(open);
  }, []);

  const openSettings = useCallback((section = 'general') => {
    if (pendingApprovalRef.current) return;
    setCommandPaletteOpenState(false);
    setDocsOpen(false);
    setCollabModalOpenState(false);
    setOnboardingOpenState(false);
    setSettingsSection(section);
    setSettingsFocusNonce((n) => n + 1);
    setSettingsOpen(true);
  }, []);
  const closeSettings = useCallback(() => {
    if (settingsLockedRef.current) return;
    setSettingsOpen(false);
  }, []);
  const openDocs = useCallback(() => {
    if (settingsLockedRef.current || pendingApprovalRef.current) return;
    setCommandPaletteOpenState(false);
    setSettingsOpen(false);
    setCollabModalOpenState(false);
    setOnboardingOpenState(false);
    setDocsOpen(true);
  }, []);
  const closeDocs = useCallback(() => setDocsOpen(false), []);

  const resolveQuestion = useCallback(
    async (response: UserQuestionResponse) => {
      if (!pendingQuestion) return;
      const qId = pendingQuestion.id;
      if (resolvedRequestIdsRef.current.has(qId)) return; // double-click / double-submit guard
      resolvedRequestIdsRef.current.add(qId);
      setQuestionQueue((prev) => prev.filter((q) => q.id !== qId));
      try {
        await api.resolveQuestion(qId, response);
      } catch (err) {
        console.error('[Otto] Failed to deliver answer to agent:', err);
      }
    },
    [api, pendingQuestion]
  );

  const clearCodeHandoff = useCallback(() => setPendingCodeHandoff(null), []);

  const continueInCodeMode = useCallback(
    (opts?: { summary?: string; filePath?: string; line?: number }) => {
      setPendingCodeHandoff({
        summary: opts?.summary,
        filePath: opts?.filePath,
        line: opts?.line,
        nonce: Date.now(),
      });
      setViewMode('code');
    },
    []
  );

  // Automatic calm: the scene settles when the model isn't producing anything, when idle, or under load.
  useCalmController(metrics);
  const anyRabbitWorking = rabbits.some((r) => r.status === 'working');
  useEffect(() => markCalmWorking('chat', streaming.active), [streaming.active]);
  useEffect(() => markCalmWorking('ottobots', anyRabbitWorking), [anyRabbitWorking]);
  const streamProgressKey = `${streaming.content.length}|${streaming.thinking.length}|${streaming.toolCalls.length}|${streaming.chain.length}`;
  useEffect(() => {
    if (streaming.active) markCalmProgress();
  }, [streamProgressKey, streaming.active]);
  useEffect(() => {
    if (anyRabbitWorking) markCalmProgress();
  }, [rabbitStreams, anyRabbitWorking]);

  // Apply live Theme, Density, Font Family & Text Size CSS attributes onto <html>
  useEffect(() => {
    const colours = config?.theme === 'companion' ? mascotColours(config.mascot) : null;
    // Otto's own spider wears the default colours.
    const theme: AppThemeId = config?.theme === 'companion' && !colours ? 'cyberpunk' : config?.theme || 'cyberpunk';
    const root = document.documentElement;
    root.setAttribute('data-theme', theme);
    for (const name of MASCOT_VARIABLES) {
      if (colours) root.style.setProperty(name, colours[name]);
      else root.style.removeProperty(name);
    }
    root.setAttribute('data-density', config?.uiDensity || 'comfortable');
    root.setAttribute(
      'data-animations',
      config?.animationsEnabled === false ? 'off' : 'on'
    );
    root.setAttribute(
      'data-motion',
      config?.stopMotion === false ? 'smooth' : 'stop-motion'
    );

    const uiFontMap: Record<string, string> = {
      inter: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
      system: "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
      segoe: "'Segoe UI Variable', 'Segoe UI', Tahoma, sans-serif",
      mono: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      serif: "'Georgia', 'Cambria', 'Times New Roman', serif",
    };
    const codeFontMap: Record<string, string> = {
      jetbrains: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      cascadia: "'Cascadia Code', 'Cascadia Mono', Consolas, monospace",
      fira: "'Fira Code', 'Cascadia Code', Consolas, monospace",
      consolas: "Consolas, 'Courier New', monospace",
    };
    const basePx = Math.max(12, Math.min(18, Math.round(config?.uiFontSize ?? 14)));
    root.style.setProperty('--sa-font-ui', uiFontMap[config?.uiFontFamily || 'inter'] || uiFontMap.inter);
    root.style.setProperty(
      '--sa-font-code',
      codeFontMap[config?.codeFontFamily || 'jetbrains'] || codeFontMap.jetbrains
    );
    root.style.setProperty('--sa-font-size', `${basePx}px`);
    window.dispatchEvent(new Event('otto:typography-changed'));
  }, [
    config?.theme,
    config?.mascot,
    config?.uiDensity,
    config?.animationsEnabled,
    config?.stopMotion,
    config?.uiFontFamily,
    config?.codeFontFamily,
    config?.uiFontSize,
  ]);

  // Global Ctrl+, (Settings) and F1 (Field Manual & Docs) shortcuts — main window only, never over ApprovalModal or active factory reset.
  useEffect(() => {
    if (!windowRole.isMain) return;
    const onKey = (e: KeyboardEvent) => {
      if (pendingApprovalRef.current || settingsLockedRef.current) return;
      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        setSettingsOpen((wasOpen) => {
          if (wasOpen) return false;
          setCommandPaletteOpenState(false);
          setDocsOpen(false);
          setCollabModalOpenState(false);
          setOnboardingOpenState(false);
          return true;
        });
      } else if (e.key === 'F1') {
        e.preventDefault();
        setDocsOpen((wasOpen) => {
          if (wasOpen) return false;
          setCommandPaletteOpenState(false);
          setSettingsOpen(false);
          setCollabModalOpenState(false);
          setOnboardingOpenState(false);
          return true;
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [windowRole.isMain]);

  const selectThread = useCallback(
    (threadId: 'lead' | string, switchToChat = true) => {
      setActiveThreadId(threadId);
      if (threadId !== 'lead') {
        void api.rabbitMarkRead(threadId);
      }
      if (switchToChat) {
        setViewMode('chat');
        setLayoutState((prev) => {
          const next = findPanelInLayout(prev, 'chat')
            ? activatePanelInLayout(prev, 'chat')
            : addPanelToPrimaryPane(prev, 'chat');
          void api.saveLayout(next);
          return next;
        });
      }
    },
    [api]
  );

  const cycleThread = useCallback(
    (dir: -1 | 1) => {
      const order: ('lead' | string)[] = ['lead', ...rabbitsRef.current.map((r) => r.id)];
      if (order.length <= 1) return;
      const idx = Math.max(0, order.indexOf(activeThreadRef.current));
      const next = order[(idx + dir + order.length) % order.length];
      selectThread(next, true);
    },
    [selectThread]
  );

  const spawnRabbit = useCallback(
    async (payload: {
      name?: string;
      role: string;
      task: string;
      model?: string;
      copilotMode?: CodeCopilotMode;
      images?: ChatImageAttachment[];
      attachments?: { path: string; name: string }[];
      openImmediately?: boolean;
    }): Promise<RabbitRecord> => {
      const res = await api.rabbitSpawn({
        name: payload.name,
        role: payload.role,
        task: payload.task,
        model: payload.model,
        createdBy: 'user',
        parentSessionId: activeSessionRef.current || undefined,
        copilotMode: payload.copilotMode,
        images: payload.images,
        attachments: payload.attachments,
        waitForResult: false,
      });
      if (payload.openImmediately) {
        selectThread(res.rabbit.id, true);
      }
      return res.rabbit;
    },
    [api, selectThread]
  );

  const sendRabbitMessage = useCallback(
    async (payload: {
      rabbitId: string;
      content: string;
      images?: ChatImageAttachment[];
      attachments?: { path: string; name: string }[];
      modelOverride?: string;
    }) => {
      await api.rabbitSendMessage({
        rabbitId: payload.rabbitId,
        sender: 'user',
        content: payload.content,
        images: payload.images,
        attachments: payload.attachments,
        modelOverride: payload.modelOverride,
        waitForResult: false,
      });
    },
    [api]
  );

  const stopRabbit = useCallback(
    async (rabbitId: string) => {
      await api.rabbitStop(rabbitId);
    },
    [api]
  );

  const deleteRabbit = useCallback(
    async (rabbitId: string) => {
      await api.rabbitDelete(rabbitId);
      if (activeThreadRef.current === rabbitId) {
        setActiveThreadId('lead');
      }
    },
    [api]
  );

  const forwardRabbitToLead = useCallback(
    async (rabbitId: string, summary?: string) => {
      await api.rabbitForwardToLead(rabbitId, summary);
    },
    [api]
  );

  const clearFinishedRabbits = useCallback(async () => {
    await api.rabbitsClearFinished();
  }, [api]);

  // Initial hydration (Split Stage 1 instant local reads <15ms from Stage 2 slow subprocess/network probes
  // so the UI NEVER renders stale fallback layout/config and suddenly swaps 10–20s later!)
  useEffect(() => {
    let mounted = true;

    // Each optional read falls back on failure so one broken store (e.g. a corrupt graph file) can't
    // leave the whole app stuck on "Loading view..." forever.
    const soft = <T,>(label: string, p: Promise<T>, fallback: T): Promise<T> =>
      p.catch((err) => {
        console.warn(`[Otto] Initial load of ${label} failed:`, err);
        return fallback;
      });

    // Stage 1a: Critical shell reads (<15ms) unblock <DockLayout /> and <ChatPanel /> immediately
    // without waiting for secondary panels (graph, audit log, checkpoints, memory, rabbits).
    (async () => {
      try {
        const [cfg, savedLayout, savedSessions] = await Promise.all([
          api.getConfig(),
          soft('layout', api.getLayout(), getLayoutPreset('companion')),
          soft('sessions', api.getSessions(), [] as ChatSession[]),
        ]);
        if (!mounted) return;
        configRef.current = cfg;
        setConfig(cfg);
        setBootError(null);
        {
          let lay = dropUnknownPanels(savedLayout || getLayoutPreset('companion'), Object.keys(PANEL_CATALOG));
          // One-time: existing layouts gain the Sessions pane on the far left (closable like any pane).
          if (!localStorage.getItem('otto.sessionsPaneAdded')) {
            localStorage.setItem('otto.sessionsPaneAdded', '1');
            const withSessions = withSessionsPane(lay);
            if (withSessions !== lay) {
              lay = withSessions;
              void api.saveLayout(lay);
            }
          }
          setLayoutState(lay);
        }
        chatSaverRef.current!.loaded(savedSessions);
        sessionsRef.current = savedSessions;
        setSessions(savedSessions);
        const firstSession = savedSessions[0];
        activeSessionRef.current = firstSession?.id || '';
        setActiveSessionIdState(firstSession?.id || '');
        // Only the main window aligns the backend workspace to the first session on startup;
        // opening the Voice HUD or popping out a floating panel must never hijack the active workspace.
        if (
          windowRole.isMain &&
          firstSession?.workspacePath &&
          cfg.workspacePath &&
          firstSession.workspacePath.toLowerCase() !== cfg.workspacePath.toLowerCase()
        ) {
          void api.switchWorkspace(firstSession.workspacePath).catch((err) => {
            if (!mounted) return;
            const liveWs = configRef.current?.workspacePath || cfg.workspacePath;
            const reconciled = reconcileFailedWorkspaceSwitch(sessionsRef.current, firstSession.id, liveWs);
            if (reconciled !== sessionsRef.current) {
              sessionsRef.current = reconciled;
              setSessions(reconciled);
              void saveChats(reconciled).catch(() => {});
            }
            showAppNotice(`Could not open "${firstSession.workspacePath}" (${describeError(err)}) — using "${liveWs}".`);
          });
        }
      } catch (err) {
        console.error('[Otto] Failed to load configuration:', err);
        if (mounted) setBootError(describeError(err));
      }
    })();

    // Stage 1b: Secondary local stores hydrate in parallel without delaying first workspace paint.
    void Promise.all([
      soft('tools', api.getTools(), [] as AgentToolDef[]),
      soft('graph', api.getGraph(), { workspacePath: '', indexedAt: 0, nodes: [], edges: [] } as KnowledgeGraph),
      soft('audit log', api.getAuditLogs(), [] as SafetyAuditEntry[]),
      soft('memory', api.memoryGet(), null as MemoryState | null),
      soft('code index stats', api.codeIndexStats(), null as RepoMapStats | null),
      soft('script status', api.scriptStatus(), { running: false, command: '' } as ScriptRunStatus),
      soft('logs', api.getLogs(), [] as DiagnosticLogEntry[]),
      soft('checkpoints', api.checkpointsList(), [] as CheckpointRecord[]),
      soft('diagnostics', api.diagnosticsGet(), [] as CodeDiagnostic[]),
      soft('rabbits', api.rabbitsList(), [] as RabbitRecord[]),
      soft('rabbit reports', api.rabbitsReports(), [] as RabbitLeadReport[]),
      soft('timers', api.timersList(), [] as AgentTimerRecord[]),
    ]).then(
      ([
        allTools,
        savedGraph,
        logs,
        mem,
        rStats,
        sStatus,
        initLogs,
        initCkpts,
        initDiags,
        initRabbits,
        initReports,
        initTimers,
      ]) => {
        if (!mounted) return;
        setTools(allTools);
        setGraph(savedGraph);
        setAuditLogs(logs);
        setMemoryState(mem);
        setRepoStats(rStats);
        setScriptStatus(sStatus);
        setLogs(initLogs);
        setCheckpoints(initCkpts);
        setDiagnostics(initDiags);
        setRabbits(initRabbits);
        setRabbitReports(initReports);
        setActiveTimers(initTimers);
      }
    );

    // Stage 2: Non-blocking external probes (Ollama HTTP, GPU/RAM nvidia-smi).
    // Voice capabilities spawn 3 subprocesses (python + where + powershell, ~6 s on Windows) and are
    // only displayed in VoicePanel, so they load lazily when Voice becomes visible instead of on boot.
    void api
      .ollamaStatus()
      .then((status) => {
        if (!mounted) return;
        setOllamaStatus(status);
        if (
          windowRole.isMain &&
          configRef.current &&
          !configRef.current.onboardingCompleted &&
          status.installedModels.length === 0
        ) {
          setOnboardingOpen(true);
        }
      })
      .catch(() => {});
    void api
      .systemMetrics()
      .then((sys) => {
        if (mounted) setMetrics(sys);
      })
      .catch(() => {});

    // Status poll: only run in the main window (or a detached Models panel), skip while hidden/occluded
    // so nvidia-smi does not wake the GPU every 6 s in the background, and refresh once on return.
    let lastOllamaJson = '';
    let lastMetricsJson = '';
    let pollInFlight = false;
    const runStatusPoll = async () => {
      if (pollInFlight || document.hidden) return;
      pollInFlight = true;
      try {
        const [st, sys] = await Promise.all([
          api.ollamaStatus().catch(() => null),
          api.systemMetrics().catch(() => null),
        ]);
        if (!mounted) return;
        if (st) {
          const json = JSON.stringify(st);
          if (json !== lastOllamaJson) {
            lastOllamaJson = json;
            setOllamaStatus(st);
          }
        }
        if (sys) {
          const mJson = JSON.stringify(sys);
          if (mJson !== lastMetricsJson) {
            lastMetricsJson = mJson;
            setMetrics(sys);
          }
        }
      } finally {
        pollInFlight = false;
      }
    };
    const poll = windowRole.shouldPollMetrics ? setInterval(() => void runStatusPoll(), 6000) : null;
    const onVisibilityChange = () => {
      if (windowRole.shouldPollMetrics && !document.hidden) void runStatusPoll();
    };
    if (windowRole.shouldPollMetrics) {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    const scheduleStreamFlush = () => {
      if (streamFlushTimerRef.current) return;
      streamFlushTimerRef.current = setTimeout(() => {
        streamFlushTimerRef.current = null;
        if (!mounted) return;
        const agentBuf = agentTokenBufRef.current;
        if (agentBuf.size > 0) {
          const pending = new Map(agentBuf);
          agentBuf.clear();
          setStreaming((prev) => {
            const b = prev.active ? pending.get(prev.sessionId) : undefined;
            if (!b || (!b.content && !b.thinking)) return prev;
            return {
              ...prev,
              content: b.content ? prev.content + b.content : prev.content,
              thinking: b.thinking ? prev.thinking + b.thinking : prev.thinking,
              chain: chainAddAnswer(chainAddThinking(prev.chain, b.thinking), b.content),
            };
          });
        }
        const rabbitBuf = rabbitTokenBufRef.current;
        if (rabbitBuf.size > 0) {
          const pending = new Map(rabbitBuf);
          rabbitBuf.clear();
          setRabbitStreams((prev) => {
            let next = prev;
            pending.forEach((b, rabbitId) => {
              if (!b.content && !b.thinking) return;
              const cur = next[rabbitId] || {
                content: '',
                thinking: '',
                status: 'Working...',
                toolCalls: [],
              };
              if (next === prev) next = { ...prev };
              next[rabbitId] = {
                ...cur,
                content: cur.content + b.content,
                thinking: cur.thinking + b.thinking,
              };
            });
            return next;
          });
        }
      }, STREAM_FLUSH_MS);
    };

    const bufferAgentChunk = (sessionId: string, field: 'content' | 'thinking', text: string) => {
      if (!text) return;
      const buf = agentTokenBufRef.current;
      const cur = buf.get(sessionId) || { content: '', thinking: '' };
      cur[field] += text;
      buf.set(sessionId, cur);
      scheduleStreamFlush();
    };

    const bufferRabbitChunk = (rabbitId: string, field: 'content' | 'thinking', text: string) => {
      if (!text) return;
      const buf = rabbitTokenBufRef.current;
      const cur = buf.get(rabbitId) || { content: '', thinking: '' };
      cur[field] += text;
      buf.set(rabbitId, cur);
      scheduleStreamFlush();
    };

    const unsubs = [
      api.onConfigUpdated((nextCfg) => {
        const prevCfg = configRef.current;
        configRef.current = nextCfg;
        setConfig(nextCfg);
        const toolsAffected =
          !prevCfg ||
          prevCfg.windowsControlEnabled !== nextCfg.windowsControlEnabled ||
          prevCfg.workspacePath !== nextCfg.workspacePath ||
          JSON.stringify(prevCfg.mcpServers) !== JSON.stringify(nextCfg.mcpServers) ||
          JSON.stringify(prevCfg.langchain) !== JSON.stringify(nextCfg.langchain);
        if (toolsAffected) {
          void api.getTools().then(setTools);
        }
      }),
      api.onLogEntry((entry) => {
        logQueueRef.current.push(entry);
        if (!logFlushTimerRef.current) {
          logFlushTimerRef.current = setTimeout(() => {
            logFlushTimerRef.current = null;
            const batch = logQueueRef.current.splice(0);
            if (batch.length === 0) return;
            batch.reverse();
            setLogs((prev) => [...batch, ...prev].slice(0, 300));
          }, 100);
        }
      }),
      api.onCheckpointsUpdated((list) => setCheckpoints(list)),
      api.onDiagnosticsUpdated((list) => setDiagnostics(list)),
      api.onRabbitsUpdated((list) => {
        setRabbits(list);
        if (
          activeThreadRef.current !== 'lead' &&
          !list.some((r) => r.id === activeThreadRef.current)
        ) {
          setActiveThreadId('lead');
        }
      }),
      api.onRabbitLeadReport((rep) => {
        setRabbitReports((prev) => [rep, ...prev.slice(0, 39)]);
        // An Ottobot wrote to Otto directly (a question, an answer, a finished job): wake an idle lead.
        // Gate to the main app window so hidden Voice HUD (?mode=voice-hud) / detached windows never duplicate turns.
        const params =
          typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
        const isMainWindow = !params || (!params.get('mode') && !params.get('detached'));
        if (rep.kind === 'message' && isMainWindow) wakeLeadRef.current(rep);
      }),
      api.onRabbitStream((ev) => {
        if (ev.type === 'token') {
          if (ev.token) bufferRabbitChunk(ev.rabbitId, 'content', ev.token);
          return;
        }
        if (ev.type === 'thinking') {
          if (ev.chunk) bufferRabbitChunk(ev.rabbitId, 'thinking', ev.chunk);
          return;
        }
        if (ev.type === 'done') rabbitTokenBufRef.current.delete(ev.rabbitId);
        setRabbitStreams((prev) => {
          const cur = prev[ev.rabbitId] || {
            content: '',
            thinking: '',
            status: 'Working...',
            toolCalls: [],
          };
          if (ev.type === 'done') {
            if (!(ev.rabbitId in prev)) return prev;
            const next = { ...prev };
            delete next[ev.rabbitId];
            return next;
          }
          if (ev.type === 'status' && ev.status) {
            return { ...prev, [ev.rabbitId]: { ...cur, status: ev.status } };
          }
          if (ev.type === 'tool' && ev.record) {
            const idx = cur.toolCalls.findIndex((t) => t.id === ev.record!.id);
            const nextCalls =
              idx >= 0
                ? cur.toolCalls.map((t, i) => (i === idx ? ev.record! : t))
                : [...cur.toolCalls, ev.record!];
            return { ...prev, [ev.rabbitId]: { ...cur, toolCalls: nextCalls } };
          }
          return prev;
        });
      }),
      api.onGraphUpdated((g) => setGraph(g)),
      api.onChatsChanged((changes) => {
        const s = chatSaverRef.current!.receive(changes, sessionsRef.current);
        if (s === sessionsRef.current) return;
        sessionsRef.current = s;
        setSessions(s);
        if (s.length === 0) {
          activeSessionRef.current = '';
          setActiveSessionIdState('');
        } else if (!s.some((sess) => sess.id === activeSessionRef.current)) {
          activeSessionRef.current = s[0].id;
          setActiveSessionIdState(s[0].id);
        }
      }),
      api.onPanelDocked((pid) => {
        setDetachedPanels((prev) => prev.filter((p) => p !== pid));
      }),
      api.onPullProgress((ev) => {
        setPullProgress((prev) => ({ ...prev, [ev.model]: ev }));
        if (ev.done) {
          void api.ollamaStatus().then(setOllamaStatus);
        }
      }),
      api.onModelMemoryState((st) => {
        setModelMemoryState(st);
        if (!st.warming) {
          void api.ollamaStatus().then(setOllamaStatus).catch(() => {});
        }
      }),
      api.onApprovalRequest((req) => {
        if (resolvedRequestIdsRef.current.has(req.id)) return;
        setApprovalQueue((prev) => (prev.some((a) => a.id === req.id) ? prev : [...prev, req]));
      }),
      api.onApprovalResolved
        ? api.onApprovalResolved(({ id }) => {
            resolvedRequestIdsRef.current.add(id);
            setApprovalQueue((prev) => (prev.some((a) => a.id === id) ? prev.filter((a) => a.id !== id) : prev));
          })
        : () => {},
      api.onQuestionRequest((q) => {
        if (resolvedRequestIdsRef.current.has(q.id)) return;
        setQuestionQueue((prev) => (prev.some((x) => x.id === q.id) ? prev : [...prev, q]));
      }),
      api.onQuestionResolved
        ? api.onQuestionResolved(({ id }) => {
            resolvedRequestIdsRef.current.add(id);
            setQuestionQueue((prev) => (prev.some((x) => x.id === id) ? prev.filter((x) => x.id !== id) : prev));
          })
        : () => {},
      api.onTimersUpdated((list) => setActiveTimers(list)),
      api.onUiAction((ev) => {
        if (ev.type === 'switch_view' && ev.viewMode) {
          setViewMode(ev.viewMode);
        } else if (ev.type === 'continue_in_code' || ev.type === 'open_file') {
          setPendingCodeHandoff({
            summary: ev.handoffSummary,
            filePath: ev.filePath,
            line: ev.line,
            nonce: Date.now(),
          });
          setViewMode('code');
        } else if (ev.type === 'open_settings') {
          setSettingsSection(ev.settingsSection || 'general');
          setSettingsFocusNonce((n) => n + 1);
          setSettingsOpen(true);
        } else if (ev.type === 'open_panel' && ev.panelId) {
          if (switchedOffPreview(configRef.current, ev.panelId)) {
            setSettingsSection('preview');
            setSettingsFocusNonce((n) => n + 1);
            setSettingsOpen(true);
            return;
          }
          setViewMode('chat');
          setLayoutState((prev) => {
            const next = findPanelInLayout(prev, ev.panelId!)
              ? activatePanelInLayout(prev, ev.panelId!)
              : addPanelToPrimaryPane(prev, ev.panelId!);
            void api.saveLayout(next);
            return next;
          });
        } else if (ev.type === 'spider_command' && ev.spiderCommand) {
          setSpiderCommand(ev.spiderCommand);
        }
      }),
      api.onShellOutput((ev) => enqueueShellLine(ev.data, ev.stream)),
      api.onAgentToken(({ sessionId, token }) => {
        bufferAgentChunk(sessionId, 'content', token);
        // Each token makes the live aura's mail glint a little brighter.
        pulseAura(0.05);
      }),
      api.onAgentReset(({ sessionId, reason }) => {
        // Tokens buffered before the reset belong to the discarded draft.
        const buffered = agentTokenBufRef.current.get(sessionId);
        if (buffered) buffered.content = '';
        setStreaming((prev) =>
          prev.active && prev.sessionId === sessionId
            ? { ...prev, content: '', status: reason || 'Redirecting to real file edit...' }
            : prev
        );
      }),
      api.onAgentTasks(({ sessionId, tasks }) => {
        setStreaming((prev) => (prev.active && prev.sessionId === sessionId ? { ...prev, tasks } : prev));
      }),
      api.onAgentThinking(({ sessionId, chunk }) => {
        bufferAgentChunk(sessionId, 'thinking', chunk);
        pulseAura(0.035);
      }),
      api.onAgentTool(({ sessionId, record }) => {
        // A tool starting or finishing: a quick flash across the mail.
        pulseAura(0.45);
        // Thinking still waiting in the flush buffer happened before this call: place it first.
        const buffered = agentTokenBufRef.current.get(sessionId);
        const pendingThinking = buffered?.thinking || '';
        if (buffered) buffered.thinking = '';
        setStreaming((prev) => {
          if (!prev.active || prev.sessionId !== sessionId) return prev;
          const idx = prev.toolCalls.findIndex((t) => t.id === record.id);
          const nextCalls =
            idx >= 0
              ? prev.toolCalls.map((t, i) => (i === idx ? record : t))
              : [...prev.toolCalls, record];
          const chain = chainAddTool(chainAddThinking(prev.chain, pendingThinking), record.id);
          return {
            ...prev,
            thinking: pendingThinking ? prev.thinking + pendingThinking : prev.thinking,
            toolCalls: nextCalls,
            chain,
          };
        });
      }),
      api.onAgentGraph(({ sessionId, nodes }) => {
        setStreaming((prev) =>
          prev.active && prev.sessionId === sessionId ? { ...prev, graphNodes: nodes } : prev
        );
      }),
      api.onAgentStatus(({ sessionId, status }) => {
        setStreaming((prev) =>
          prev.active && prev.sessionId === sessionId ? { ...prev, status } : prev
        );
      }),
      api.onAgentBudget(({ budget }) => setLastBudget(budget)),
      api.onAgentAwareness((ev) => setAwareness(ev)),
      api.onProposedEdit((edit) => setProposedEdits((prev) => [edit, ...prev].slice(0, 20))),
      api.onScriptStatus((st) => setScriptStatus(st)),
      api.onMemoryUpdated((mem) => setMemoryState(mem)),
      api.onRepoStatsUpdated((st) => setRepoStats(st)),
    ];

    const onGlobalKey = (e: KeyboardEvent) => {
      if (!windowRole.isMain || pendingApprovalRef.current || settingsLockedRef.current) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpenState((wasOpen) => {
          if (wasOpen) return false;
          setSettingsOpen(false);
          setDocsOpen(false);
          setCollabModalOpenState(false);
          setOnboardingOpenState(false);
          return true;
        });
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        setViewMode((m) => (m === 'chat' ? 'code' : 'chat'));
      }
    };
    window.addEventListener('keydown', onGlobalKey);

    return () => {
      mounted = false;
      if (poll) clearInterval(poll);
      if (windowRole.shouldPollMetrics) {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      if (streamFlushTimerRef.current) {
        clearTimeout(streamFlushTimerRef.current);
        streamFlushTimerRef.current = null;
      }
      if (logFlushTimerRef.current) {
        clearTimeout(logFlushTimerRef.current);
        logFlushTimerRef.current = null;
      }
      logQueueRef.current = [];
      if (wakeTimerRef.current) {
        clearTimeout(wakeTimerRef.current);
        wakeTimerRef.current = null;
      }
      agentTokenBufRef.current.clear();
      rabbitTokenBufRef.current.clear();
      window.removeEventListener('keydown', onGlobalKey);
      unsubs.forEach((u) => u());
    };
  }, [api, enqueueShellLine]);

  const configSaveGenRef = useRef(0);
  const updateConfig = useCallback(
    async (updater: AgentConfig | ((prev: AgentConfig) => AgentConfig)) => {
      const cur = configRef.current;
      if (!cur) return;
      const next = typeof updater === 'function' ? updater(cur) : updater;
      configRef.current = next;
      setConfig(next);
      const gen = ++configSaveGenRef.current;
      const saved = await api.saveConfig(next);
      // A newer edit started while this save was in flight: keep the newer local config instead of
      // snapping back to this older saved copy (which dropped fast typing/toggles).
      if (gen !== configSaveGenRef.current) return;
      configRef.current = saved;
      setConfig(saved);
    },
    [api]
  );

  const setLayout = useCallback(
    (next: LayoutNode | ((prev: LayoutNode) => LayoutNode), opts?: { persist?: boolean }) => {
      const persist = opts?.persist !== false;
      setLayoutState((prev) => {
        const resolved = typeof next === 'function' ? next(prev) : next;
        if (persist) {
          // Deferred so the IPC write never runs inside React's (possibly double-invoked) updater.
          queueMicrotask(() => void api.saveLayout(resolved).catch(() => {}));
        }
        return resolved;
      });
    },
    [api]
  );

  const applyLayoutPreset = useCallback(
    (preset: LayoutPresetName) => {
      const next = getLayoutPreset(preset);
      setLayout(next);
    },
    [setLayout]
  );

  const resetActiveModeLayout = useCallback(() => {
    if (viewMode === 'code') {
      resetDock();
      setCodeLayoutResetNonce((n) => n + 1);
      return;
    }
    applyLayoutPreset('companion');
  }, [viewMode, applyLayoutPreset]);

  const focusPanel = useCallback(
    (panelId: PanelId) => {
      // A link to a feature that is switched off leads to its switch.
      if (switchedOffPreview(configRef.current, panelId)) return openSettings('preview');
      // Detached floating windows do not render DockLayout; open or focus the target panel window instead.
      if (windowRole.detachedPanel) {
        if (windowRole.detachedPanel !== panelId) {
          void api.detachPanel(panelId).catch(() => {});
        }
        return;
      }
      setLayoutState((prev) => {
        const next = findPanelInLayout(prev, panelId)
          ? activatePanelInLayout(prev, panelId)
          : addPanelToPrimaryPane(prev, panelId);
        void api.saveLayout(next);
        return next;
      });
    },
    [api, openSettings, windowRole.detachedPanel]
  );

  // Switching a preview feature off closes its panel.
  const closedPreviewPanels = config
    ? PREVIEW_FEATURES.filter((f) => f.panel && !isPreviewOn(config, f.id)).map((f) => f.panel as string).join()
    : '';
  useEffect(() => {
    if (!closedPreviewPanels) return;
    setLayoutState((prev) => {
      const next = withoutPanels(prev, closedPreviewPanels.split(','));
      if (next !== prev) void api.saveLayout(next);
      return next;
    });
  }, [api, closedPreviewPanels]);

  const openSideChatSplit = useCallback(
    async (side: 'left' | 'right' | 'bottom' = 'right') => {
      setViewMode('chat');
      const countChatPanes = (n: LayoutNode): number =>
        n.type === 'pane'
          ? n.tabs.includes('chat')
            ? 1
            : 0
          : n.children.reduce((acc, c) => acc + countChatPanes(c), 0);

      setLayoutState((prev) => {
        // If a side chat pane already exists, focus it cleanly instead of infinite nesting
        if (countChatPanes(prev) >= 2) {
          const focused = activatePanelInLayout(prev, 'chat');
          void api.saveLayout(focused);
          return focused;
        }
        const sidePane: LayoutNode = {
          type: 'pane',
          id: `pane-side-chat-${Date.now()}`,
          tabs: ['chat'],
          activeTab: 'chat',
        };
        const direction = side === 'bottom' ? 'vertical' : 'horizontal';
        const children = side === 'left' ? [sidePane, prev] : [prev, sidePane];
        const sizes = side === 'left' ? [34, 66] : side === 'bottom' ? [62, 38] : [64, 36];
        const next: LayoutNode = {
          type: 'split',
          id: `split-side-chat-${Date.now()}`,
          direction,
          sizes,
          children,
        };
        void api.saveLayout(next);
        return next;
      });

      // Spawn a fresh side chat session connected to Lead Otto's shared 4-Tier Meta-Memory
      const model = configRef.current?.activeModel || 'qwen3.5:9b';
      const curActive = sessionsRef.current.find((s) => s.id === activeSessionRef.current);
      const sideSession: ChatSession = {
        id: `session-side-${Date.now()}`,
        title: `Side Chat ${sessionsRef.current.length + 1}`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        model,
        messages: [],
        ...(curActive?.workspacePath ? { workspacePath: curActive.workspacePath } : {}),
        ...(curActive?.workspaceKind ? { workspaceKind: curActive.workspaceKind } : {}),
        ...(curActive?.workspaceKind === 'git-worktree' && curActive.gitWorktreeBranch
          ? { gitWorktreeBranch: curActive.gitWorktreeBranch }
          : {}),
        ...(curActive?.workspaceKind === 'git-worktree' && curActive.gitSourceRepo
          ? { gitSourceRepo: curActive.gitSourceRepo }
          : {}),
      };
      const updated = [sideSession, ...sessionsRef.current];
      sessionsRef.current = updated;
      activeSessionRef.current = sideSession.id;
      setSessions(updated);
      setActiveSessionIdState(sideSession.id);
      setActiveThreadId('lead');
      await saveChats(updated);
    },
    [api]
  );

  const detachPanel = useCallback(
    async (panelId: PanelId, bounds?: { x?: number; y?: number }) => {
      setDetachedPanels((prev) => (prev.includes(panelId) ? prev : [...prev, panelId]));
      await api.detachPanel(panelId, bounds);
    },
    [api]
  );

  const refreshRecentWorkAreas = useCallback(async () => {
    try {
      const list = await api.listRecentWorkAreas();
      setRecentWorkAreas(list);
    } catch {
      // ignore
    }
  }, [api]);

  const notifyUserTyping = useCallback(
    (draftText?: string) => {
      const text = (draftText ?? '').trim();
      // Only pre-warm for real prompts (skip empty text or slash commands like /help)
      if (text.length < 2 || text.startsWith('/')) return;
      if (streamingRef.current.active) return;
      if (configRef.current?.intelligence.prewarmOnType === false) return;
      const now = Date.now();
      if (now - lastTypingWarmCallRef.current < 8_000) return;
      if (typingWarmTimerRef.current) clearTimeout(typingWarmTimerRef.current);
      typingWarmTimerRef.current = setTimeout(() => {
        typingWarmTimerRef.current = null;
        if (streamingRef.current.active) return;
        lastTypingWarmCallRef.current = Date.now();
        void api.ollamaWarmActive('typing').catch(() => {});
      }, 350);
    },
    [api]
  );

  useEffect(() => {
    void api.getModelMemoryState().then(setModelMemoryState).catch(() => {});
    return () => {
      if (typingWarmTimerRef.current) clearTimeout(typingWarmTimerRef.current);
    };
  }, [api]);

  useEffect(() => {
    void refreshRecentWorkAreas();
  }, [config?.workspacePath, refreshRecentWorkAreas]);

  const setActiveSessionId = useCallback(
    (id: string) => {
      const target = sessionsRef.current.find((s) => s.id === id);
      const curWs = (configRef.current?.workspacePath || '').replace(/\\/g, '/').toLowerCase();
      const targetWs = (target?.workspacePath || '').replace(/\\/g, '/').toLowerCase();
      if (target?.workspacePath && targetWs !== curWs) {
        if (!confirmDiscardUnsavedChanges('switch to that chat session’s workspace')) return;
      }
      activeSessionRef.current = id;
      setActiveSessionIdState(id);
      if (target?.workspacePath && targetWs !== curWs) {
        void api
          .switchWorkspace(target.workspacePath)
          .then(() => discardAllUnsavedChanges())
          .catch((err) => {
            const liveWs = configRef.current?.workspacePath || '';
            const reconciled = reconcileFailedWorkspaceSwitch(sessionsRef.current, id, liveWs);
            if (reconciled !== sessionsRef.current) {
              sessionsRef.current = reconciled;
              setSessions(reconciled);
              void saveChats(reconciled).catch(() => {});
            }
            showAppNotice(
              liveWs
                ? `Could not open "${target.workspacePath}" (${describeError(err)}) — staying in "${liveWs}".`
                : `Could not open "${target.workspacePath}" (${describeError(err)}).`
            );
          });
      }
    },
    [api, saveChats, showAppNotice]
  );

  const setSessionWorkspace = useCallback(
    async (folderPath: string, kind: 'scratch' | 'folder' = 'folder'): Promise<boolean> => {
      const curWs = (configRef.current?.workspacePath || '').replace(/\\/g, '/').toLowerCase();
      const nextWs = (folderPath || '').replace(/\\/g, '/').toLowerCase();
      if (nextWs && nextWs !== curWs && !confirmDiscardUnsavedChanges('switch workspaces')) {
        return false;
      }
      await api.switchWorkspace(folderPath);
      if (nextWs && nextWs !== curWs) discardAllUnsavedChanges();
      const curId = activeSessionRef.current || sessionsRef.current[0]?.id;
      if (curId) {
        const updated = sessionsRef.current.map((s) =>
          s.id === curId
            ? {
                ...s,
                workspacePath: folderPath,
                workspaceKind: kind,
                gitWorktreeBranch: undefined,
                gitSourceRepo: undefined,
                updatedAt: Date.now(),
              }
            : s
        );
        sessionsRef.current = updated;
        setSessions(updated);
        await saveChats(updated);
      }
      void refreshRecentWorkAreas();
      return true;
    },
    [api, refreshRecentWorkAreas]
  );

  const startScratchWorkspaceForActiveSession = useCallback(async () => {
    if (!confirmDiscardUnsavedChanges('start a fresh scratch workspace')) return;
    const curId = activeSessionRef.current || sessionsRef.current[0]?.id;
    const cur = sessionsRef.current.find((s) => s.id === curId);
    const prevScratch = cur?.workspaceKind === 'scratch' ? cur.workspacePath : undefined;
    const created = await api.createChatWorktree(cur?.title);
    discardAllUnsavedChanges();
    if (prevScratch && prevScratch !== created.path) {
      void api.pruneScratchWorktree(prevScratch).catch(() => {});
    }
    if (curId) {
      const updated = sessionsRef.current.map((s) =>
        s.id === curId
          ? {
              ...s,
              workspacePath: created.path,
              workspaceKind: 'scratch' as const,
              gitWorktreeBranch: undefined,
              gitSourceRepo: undefined,
              updatedAt: Date.now(),
            }
          : s
      );
      sessionsRef.current = updated;
      setSessions(updated);
      await saveChats(updated);
    }
    void refreshRecentWorkAreas();
  }, [api, refreshRecentWorkAreas]);

  const pickWorkspaceForActiveSession = useCallback(async (): Promise<string | null> => {
    if (!confirmDiscardUnsavedChanges('switch workspaces')) return null;
    const curWs = (configRef.current?.workspacePath || '').replace(/\\/g, '/').toLowerCase();
    const chosen = await api.pickWorkspaceFolder();
    if (!chosen) return null;
    if (chosen.replace(/\\/g, '/').toLowerCase() !== curWs) {
      discardAllUnsavedChanges();
    }
    const curId = activeSessionRef.current || sessionsRef.current[0]?.id;
    if (curId) {
      const updated = sessionsRef.current.map((s) =>
        s.id === curId
          ? {
              ...s,
              workspacePath: chosen,
              workspaceKind: 'folder' as const,
              gitWorktreeBranch: undefined,
              gitSourceRepo: undefined,
              updatedAt: Date.now(),
            }
          : s
      );
      sessionsRef.current = updated;
      setSessions(updated);
      await saveChats(updated);
    }
    void refreshRecentWorkAreas();
    return chosen;
  }, [api, refreshRecentWorkAreas]);

  const createGitWorktreeForActiveSession = useCallback(
    async (repoPath: string): Promise<{ ok: boolean; error?: string; branch?: string }> => {
      if (!confirmDiscardUnsavedChanges('switch to a new Git worktree')) {
        return { ok: false, error: 'Cancelled to preserve unsaved changes.' };
      }
      const curId = activeSessionRef.current || sessionsRef.current[0]?.id;
      const cur = sessionsRef.current.find((s) => s.id === curId);
      const res = await api.createGitWorktree(repoPath, cur?.title);
      if (!res.ok || !res.path) return { ok: false, error: res.error || 'Could not create Git worktree' };
      discardAllUnsavedChanges();
      if (curId) {
        const updated = sessionsRef.current.map((s) =>
          s.id === curId
            ? {
                ...s,
                workspacePath: res.path,
                workspaceKind: 'git-worktree' as const,
                gitWorktreeBranch: res.branch,
                gitSourceRepo: res.sourceRepo || repoPath,
                updatedAt: Date.now(),
              }
            : s
        );
        sessionsRef.current = updated;
        setSessions(updated);
        await saveChats(updated);
      }
      void refreshRecentWorkAreas();
      return { ok: true, branch: res.branch };
    },
    [api, refreshRecentWorkAreas]
  );

  const mergeActiveGitWorktree = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    const curId = activeSessionRef.current || sessionsRef.current[0]?.id;
    const cur = sessionsRef.current.find((s) => s.id === curId);
    if (!cur || cur.workspaceKind !== 'git-worktree' || !cur.workspacePath || !cur.gitSourceRepo || !cur.gitWorktreeBranch) {
      return { ok: false, message: 'Active chat is not on an isolated Git worktree.' };
    }
    if (!confirmDiscardUnsavedChanges('merge this Git worktree and return to the source repo')) {
      return { ok: false, message: 'Cancelled to preserve unsaved changes.' };
    }
    const res = await api.mergeGitWorktree(cur.gitSourceRepo, cur.workspacePath, cur.gitWorktreeBranch);
    if (res.ok && curId) {
      discardAllUnsavedChanges();
      const removedNorm = cur.workspacePath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      const updated = sessionsRef.current.map((s) => {
        const sNorm = (s.workspacePath || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        const sameWorktree = s.id === curId || (s.workspaceKind === 'git-worktree' && sNorm === removedNorm);
        return sameWorktree
          ? {
              ...s,
              workspacePath: cur.gitSourceRepo,
              workspaceKind: 'folder' as const,
              gitWorktreeBranch: undefined,
              gitSourceRepo: undefined,
              updatedAt: Date.now(),
            }
          : s;
      });
      sessionsRef.current = updated;
      setSessions(updated);
      await saveChats(updated);
      void refreshRecentWorkAreas();
    }
    return res;
  }, [api, refreshRecentWorkAreas]);

  const discardActiveGitWorktree = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    const curId = activeSessionRef.current || sessionsRef.current[0]?.id;
    const cur = sessionsRef.current.find((s) => s.id === curId);
    if (!cur || cur.workspaceKind !== 'git-worktree' || !cur.workspacePath || !cur.gitSourceRepo || !cur.gitWorktreeBranch) {
      return { ok: false, message: 'Active chat is not on an isolated Git worktree.' };
    }
    if (!confirmDiscardUnsavedChanges('discard this Git worktree and return to the source repo')) {
      return { ok: false, message: 'Cancelled to preserve unsaved changes.' };
    }
    const res = await api.discardGitWorktree(cur.gitSourceRepo, cur.workspacePath, cur.gitWorktreeBranch);
    if (res.ok && curId) {
      discardAllUnsavedChanges();
      const removedNorm = cur.workspacePath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      const updated = sessionsRef.current.map((s) => {
        const sNorm = (s.workspacePath || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        const sameWorktree = s.id === curId || (s.workspaceKind === 'git-worktree' && sNorm === removedNorm);
        return sameWorktree
          ? {
              ...s,
              workspacePath: cur.gitSourceRepo,
              workspaceKind: 'folder' as const,
              gitWorktreeBranch: undefined,
              gitSourceRepo: undefined,
              updatedAt: Date.now(),
            }
          : s;
      });
      sessionsRef.current = updated;
      setSessions(updated);
      await saveChats(updated);
      void refreshRecentWorkAreas();
    }
    return res;
  }, [api, refreshRecentWorkAreas]);

  const promoteActiveScratchWorkspace = useCallback(async () => {
    if (!confirmDiscardUnsavedChanges('move this scratch workspace to a project folder')) {
      return { ok: false, cancelled: true, copiedFiles: 0 };
    }
    const curId = activeSessionRef.current || sessionsRef.current[0]?.id;
    const cur = sessionsRef.current.find((s) => s.id === curId);
    const scratchPath = cur?.workspacePath || configRef.current?.workspacePath || '';
    const res = await api.promoteScratchWorktree(scratchPath);
    if (res.ok && res.destination && curId) {
      discardAllUnsavedChanges();
      const updated = sessionsRef.current.map((s) =>
        s.id === curId
          ? {
              ...s,
              workspacePath: res.destination,
              workspaceKind: 'folder' as const,
              updatedAt: Date.now(),
            }
          : s
      );
      sessionsRef.current = updated;
      setSessions(updated);
      await saveChats(updated);
      void refreshRecentWorkAreas();
    }
    return res;
  }, [api, refreshRecentWorkAreas]);

  const createNewSession = useCallback(
    async (opts?: {
      parentId?: string;
      title?: string;
      brief?: string;
      workspacePath?: string;
      workspaceKind?: 'scratch' | 'folder';
    }) => {
      const model = configRef.current?.activeModel || 'qwen3.5:9b';
      const parent = opts?.parentId ? sessionsRef.current.find((s) => s.id === opts.parentId) : undefined;
      const curWsNorm = (configRef.current?.workspacePath || '').replace(/\\/g, '/').toLowerCase();
      const targetWsGuess = parent
        ? (opts?.workspacePath || parent.workspacePath || configRef.current?.workspacePath || '')
        : (opts?.workspacePath || '');
      const willSwitchWorkspace =
        !parent && !opts?.workspacePath
          ? true
          : Boolean(targetWsGuess && targetWsGuess.replace(/\\/g, '/').toLowerCase() !== curWsNorm);
      if (willSwitchWorkspace && !confirmDiscardUnsavedChanges('start a new chat in a different workspace')) {
        return '';
      }
      const brief = opts?.brief?.trim() || undefined;
      const siblings = parent ? sessionsRef.current.filter((s) => s.parentId === parent.id).length : 0;

      // Top-level new chats automatically get an isolated subfolder under <ottoRoot>/otto_worktrees
      // unless a specific repo/folder was chosen; sub-sessions inherit their parent's workspace.
      let workspacePath = opts?.workspacePath;
      let workspaceKind: 'scratch' | 'folder' | 'git-worktree' | undefined = opts?.workspaceKind;
      let gitWorktreeBranch: string | undefined;
      let gitSourceRepo: string | undefined;
      if (parent) {
        workspacePath = workspacePath || parent.workspacePath || configRef.current?.workspacePath;
        workspaceKind = workspaceKind || parent.workspaceKind;
        if (workspaceKind === 'git-worktree') {
          gitWorktreeBranch = parent.gitWorktreeBranch;
          gitSourceRepo = parent.gitSourceRepo;
        }
        if (willSwitchWorkspace && workspacePath) {
          try {
            await api.switchWorkspace(workspacePath);
            discardAllUnsavedChanges();
          } catch {
            // ignore if unavailable
          }
        }
      } else if (workspacePath) {
        workspaceKind = workspaceKind || 'folder';
        try {
          await api.switchWorkspace(workspacePath);
          if (willSwitchWorkspace) discardAllUnsavedChanges();
        } catch {
          // ignore if unavailable
        }
      } else {
        try {
          const created = await api.createChatWorktree(opts?.title || brief);
          workspacePath = created.path;
          workspaceKind = 'scratch';
          discardAllUnsavedChanges();
        } catch {
          workspacePath = configRef.current?.workspacePath;
        }
      }

      const next: ChatSession = {
        id: `session-${Date.now()}-${shortRandomId(3)}`,
        title:
          opts?.title?.trim() ||
          (brief ? brief.replace(/\s+/g, ' ').slice(0, 42) : parent ? `${parent.title.slice(0, 30)} · sub ${siblings + 1}` : `Session ${sessionsRef.current.length + 1}`),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        model,
        messages: [],
        ...(workspacePath ? { workspacePath } : {}),
        ...(workspaceKind ? { workspaceKind } : {}),
        ...(gitWorktreeBranch ? { gitWorktreeBranch } : {}),
        ...(gitSourceRepo ? { gitSourceRepo } : {}),
        ...(parent ? { parentId: parent.id } : {}),
        ...(brief ? { brief } : {}),
      };
      const updated = [next, ...sessionsRef.current];
      sessionsRef.current = updated;
      activeSessionRef.current = next.id;
      setSessions(updated);
      setActiveSessionIdState(next.id);
      await saveChats(updated);
      void refreshRecentWorkAreas();
      return next.id;
    },
    [api, refreshRecentWorkAreas]
  );

  const renameSession = useCallback(
    async (id: string, title: string) => {
      const t = title.trim().slice(0, 80);
      if (!t) return;
      const updated = sessionsRef.current.map((s) => (s.id === id ? { ...s, title: t } : s));
      sessionsRef.current = updated;
      setSessions(updated);
      await saveChats(updated);
    },
    [api]
  );

  const reportToParent = useCallback(
    async (childId: string) => {
      const child = sessionsRef.current.find((s) => s.id === childId);
      if (!child?.parentId) return false;
      const parent = sessionsRef.current.find((s) => s.id === child.parentId);
      if (!parent) return false;
      const now = Date.now();
      const note: ChatMessage = {
        id: `msg-report-${now}`,
        role: 'assistant',
        content: buildReportForParent(child),
        timestamp: now,
        model: 'Sub-session report',
      };
      const updated = sessionsRef.current.map((s) =>
        s.id === parent.id
          ? { ...s, updatedAt: now, messages: [...s.messages, note] }
          : s.id === child.id
            ? { ...s, reportedAt: now }
            : s
      );
      sessionsRef.current = updated;
      setSessions(updated);
      await saveChats(updated);
      return true;
    },
    [api]
  );

  const appendChatNote = useCallback(
    (command: string, output?: string) => {
      const curId = activeSessionRef.current || sessionsRef.current[0]?.id;
      if (!curId) return;
      const now = Date.now();
      const notes: ChatMessage[] = [{ id: `msg-u-slash-${now}`, role: 'user', content: command, timestamp: now - 1 }];
      if (output) {
        notes.push({ id: `msg-slash-${now}`, role: 'assistant', content: `\`\`\`text\n${output}\n\`\`\``, timestamp: now, model: 'Slash command' });
      }
      const next = sessionsRef.current.map((s) => (s.id === curId ? { ...s, updatedAt: now, messages: [...s.messages, ...notes] } : s));
      sessionsRef.current = next;
      setSessions(next);
      void saveChats(next).catch(() => {});
    },
    [api]
  );

  const clearActiveChat = useCallback(() => {
    const curId = activeSessionRef.current || sessionsRef.current[0]?.id;
    if (!curId) return;
    const next = sessionsRef.current.map((s) => (s.id === curId ? { ...s, updatedAt: Date.now(), messages: [] } : s));
    sessionsRef.current = next;
    setSessions(next);
    void saveChats(next).catch(() => {});
  }, [api]);

  const truncateChatAt = useCallback(
    (messageId: string) => {
      const curId = activeSessionRef.current || sessionsRef.current[0]?.id;
      const next = sessionsRef.current.map((s) => {
        if (s.id !== curId) return s;
        const idx = s.messages.findIndex((m) => m.id === messageId);
        return idx < 0 ? s : { ...s, updatedAt: Date.now(), messages: s.messages.slice(0, idx) };
      });
      sessionsRef.current = next;
      setSessions(next);
      void saveChats(next).catch(() => {});
    },
    [api]
  );

  const forkChatAt = useCallback(
    async (messageId: string) => {
      const curId = activeSessionRef.current || sessionsRef.current[0]?.id;
      const src = sessionsRef.current.find((s) => s.id === curId);
      if (!src) return;
      const idx = src.messages.findIndex((m) => m.id === messageId);
      const fork: ChatSession = {
        id: `session-${Date.now()}`,
        title: `${src.title} (fork)`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        model: src.model,
        messages: idx < 0 ? [...src.messages] : src.messages.slice(0, idx),
        ...(src.workspacePath ? { workspacePath: src.workspacePath } : {}),
        ...(src.workspaceKind ? { workspaceKind: src.workspaceKind } : {}),
        ...(src.workspaceKind === 'git-worktree' && src.gitWorktreeBranch
          ? { gitWorktreeBranch: src.gitWorktreeBranch }
          : {}),
        ...(src.workspaceKind === 'git-worktree' && src.gitSourceRepo
          ? { gitSourceRepo: src.gitSourceRepo }
          : {}),
      };
      const next = [fork, ...sessionsRef.current];
      sessionsRef.current = next;
      setSessions(next);
      activeSessionRef.current = fork.id;
      setActiveSessionIdState(fork.id);
      await saveChats(next);
    },
    [api]
  );

  const deleteSession = useCallback(
    async (id: string) => {
      // Sub-sessions survive: they move up to the deleted chat's parent.
      const filtered = removeSessionKeepChildren(sessionsRef.current, id);
      const deletingActive = activeSessionRef.current === id;
      if (deletingActive) {
        const curWs = (configRef.current?.workspacePath || '').replace(/\\/g, '/').toLowerCase();
        const nextWs = (filtered[0]?.workspacePath || '').replace(/\\/g, '/').toLowerCase();
        const willSwitch = filtered.length === 0 || (Boolean(nextWs) && nextWs !== curWs);
        if (willSwitch && !confirmDiscardUnsavedChanges('delete this session and switch workspaces')) {
          return;
        }
      }
      if (streamingRef.current.active && streamingRef.current.sessionId === id) {
        void api.agentAbort().catch(() => {});
      }
      const doomed = sessionsRef.current.find((s) => s.id === id);
      if (doomed?.workspaceKind === 'scratch' && doomed.workspacePath) {
        void api.pruneScratchWorktree(doomed.workspacePath).catch(() => {});
      }
      if (filtered.length === 0) {
        let workspacePath: string | undefined;
        let workspaceKind: 'scratch' | 'folder' | undefined;
        try {
          const created = await api.createChatWorktree('Companion Session');
          workspacePath = created.path;
          workspaceKind = 'scratch';
          if (deletingActive) discardAllUnsavedChanges();
        } catch {
          workspacePath = configRef.current?.workspacePath;
        }
        const fresh: ChatSession = {
          id: `session-${Date.now()}`,
          title: 'Companion Session',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          model: configRef.current?.activeModel || 'qwen3.5:9b',
          messages: [],
          ...(workspacePath ? { workspacePath } : {}),
          ...(workspaceKind ? { workspaceKind } : {}),
        };
        sessionsRef.current = [fresh];
        activeSessionRef.current = fresh.id;
        setSessions([fresh]);
        setActiveSessionIdState(fresh.id);
        await saveChats([fresh]);
        void refreshRecentWorkAreas();
        return;
      }
      sessionsRef.current = filtered;
      setSessions(filtered);
      if (deletingActive) {
        const nextSession = filtered[0];
        activeSessionRef.current = nextSession.id;
        setActiveSessionIdState(nextSession.id);
        const curWs = (configRef.current?.workspacePath || '').replace(/\\/g, '/').toLowerCase();
        const nextWs = (nextSession.workspacePath || '').replace(/\\/g, '/').toLowerCase();
        if (nextSession.workspacePath && nextWs !== curWs) {
          void api
            .switchWorkspace(nextSession.workspacePath)
            .then(() => discardAllUnsavedChanges())
            .catch(() => {});
        }
      }
      await saveChats(filtered);
    },
    [api, refreshRecentWorkAreas]
  );

  const attachedFilesRef = useRef<AttachedFile[]>(attachedFiles);
  attachedFilesRef.current = attachedFiles;

  const attachFileToChat = useCallback((file: AttachedFile) => {
    setAttachedFiles((prev) => (prev.some((f) => f.path === file.path) ? prev : [...prev, file]));
  }, []);

  const removeAttachment = useCallback((filePath: string) => {
    setAttachedFiles((prev) => prev.filter((f) => f.path !== filePath));
  }, []);

  /** Unfinished turns continued automatically, per chat, since the user's last own message. */
  const autoContinuesRef = useRef(new Map<string, number>());
  const sendChatMessage = useCallback(
    async (
      prompt: string,
      opts?: {
        isVoice?: boolean;
        useCloud?: boolean;
        images?: ChatImageAttachment[];
        extraAttachments?: AttachedFile[];
        copilotMode?: CodeCopilotMode;
        strideMode?: AgentStrideMode;
        activeFile?: ActiveFileContext;
        /** Sent by the app itself to continue an unfinished turn. */
        autoContinue?: boolean;
      }
    ): Promise<ChatMessage | null> => {
      const trimmed = prompt.trim();
      if (!trimmed) return null;

      // Commit a sessions array to state *and* the ref immediately, so back-to-back sends (or a send
      // racing an agent reply) never build on a stale list and drop each other's messages.
      const commitSessions = (next: ChatSession[]) => {
        sessionsRef.current = next;
        setSessions(next);
        void saveChats(next).catch((err) => console.error('[Otto] Failed to save sessions:', err));
      };

      // Main-process slash commands (model, safety...) typed anywhere that calls sendChatMessage.
      // Unknown "/..." text (e.g. a pasted path) is sent to the agent as written.
      if (findSlash(trimmed, 'chat')?.def.main) {
        let slashRes: Awaited<ReturnType<typeof api.slashCommand>> | null = null;
        try {
          slashRes = await api.slashCommand(trimmed);
        } catch (err) {
          console.warn('[Otto] Slash command failed, sending as a normal prompt:', err);
        }
        if (slashRes?.handled) {
          const curId = activeSessionRef.current || sessionsRef.current[0]?.id;
          const now = Date.now();
          const userMsg: ChatMessage = {
            id: `msg-u-slash-${now}`,
            role: 'user',
            content: trimmed,
            timestamp: now - 1,
          };
          const sysMsg: ChatMessage = {
            id: `msg-slash-${now}`,
            role: 'assistant',
            content: `\`\`\`\n${slashRes.output || 'Done.'}\n\`\`\``,
            timestamp: now,
            model: 'Slash command',
          };
          commitSessions(
            sessionsRef.current.map((s) =>
              s.id === curId
                ? { ...s, updatedAt: now, messages: [...s.messages, userMsg, sysMsg] }
                : s
            )
          );
          if (slashRes.action === 'pull_model' && slashRes.payload?.model) {
            void api.ollamaPull(String(slashRes.payload.model)).catch(() => {});
          } else if (slashRes.action === 'graph_cmd' && slashRes.payload?.sub === 'rebuild') {
            void rebuildGraph().catch(() => {});
          }
          return sysMsg;
        }
      }

      // Prevent silently clobbering an already-running turn (e.g. from another chat, Code bubble, quick prompt, or wake word).
      if (streamingRef.current.active || externalTurnActiveRef.current) {
        return null;
      }

      let curSession =
        sessionsRef.current.find((s) => s.id === activeSessionRef.current) ||
        sessionsRef.current[0];
      if (!curSession) {
        // No sessions yet (fresh install or failed load): create one instead of silently dropping
        // the user's message.
        curSession = {
          id: `session-${Date.now()}`,
          title: 'Companion Session',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          model: configRef.current?.activeModel || 'qwen3.5:9b',
          messages: [],
        };
        sessionsRef.current = [curSession, ...sessionsRef.current];
        activeSessionRef.current = curSession.id;
        setActiveSessionId(curSession.id);
      }
      const sessionId = curSession.id;
      const history = curSession.messages;
      if (!opts?.autoContinue) autoContinuesRef.current.delete(sessionId);

      const allAttachments = [...attachedFilesRef.current, ...(opts?.extraAttachments || [])];
      const userMsg: ChatMessage = {
        id: `msg-u-${Date.now()}`,
        role: 'user',
        content: trimmed,
        timestamp: Date.now(),
        attachments: allAttachments.map((a) => ({ path: a.path, name: a.name })),
        images: opts?.images,
        voiceOrigin: opts?.isVoice,
      };

      commitSessions(
        sessionsRef.current.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                title: s.messages.length === 0 ? trimmed.slice(0, 42) : s.title,
                updatedAt: Date.now(),
                messages: [...s.messages, userMsg],
              }
            : s
        )
      );
      setAttachedFiles([]);

      const turnId = ++turnSeqRef.current;
      agentTokenBufRef.current.delete(sessionId);
      setStreaming({
        ...IDLE_STREAMING,
        active: true,
        sessionId,
        status: 'Connecting to Ollama...',
        startedAt: Date.now(),
      });

      const appendToSession = (msg: ChatMessage) =>
        commitSessions(
          sessionsRef.current.map((s) =>
            s.id === sessionId
              ? { ...s, updatedAt: Date.now(), messages: [...s.messages.filter((m) => m.id !== msg.id), msg] }
              : s
          )
        );

      try {
        const assistantMsg = await api.agentSend({
          sessionId,
          history,
          userPrompt: trimmed,
          attachments: allAttachments,
          images: opts?.images,
          isVoice: opts?.isVoice,
          useCloud: opts?.useCloud,
          copilotMode: opts?.copilotMode,
          strideMode: opts?.strideMode || configRef.current?.strideMode || 'instinct',
          activeFile: opts?.activeFile,
        });
        appendToSession(assistantMsg);
        void refreshAuditLogs().catch(() => {});
        // Steers that arrived after the turn could use them go out as the next message (only if still on the same chat).
        if (assistantMsg.unconsumedSteers?.length) {
          const text = assistantMsg.unconsumedSteers.join('\n\n');
          const stride = opts?.strideMode;
          setTimeout(() => {
            if (activeSessionRef.current === sessionId) {
              void sendChatRef.current?.(text, { strideMode: stride });
            }
          }, 0);
        }
        const g = goalRef.current;
        const n = autoContinuesRef.current.get(sessionId) || 0;
        if (!assistantMsg.unconsumedSteers?.length && shouldAutoContinue(assistantMsg, n, Boolean(g && g.status === 'active' && g.sessionId === sessionId))) {
          autoContinuesRef.current.set(sessionId, n + 1);
          const resend = { strideMode: opts?.strideMode, copilotMode: opts?.copilotMode, autoContinue: true };
          setTimeout(() => {
            if (activeSessionRef.current === sessionId) void sendChatRef.current?.(CONTINUE_PROMPT, resend);
          }, 800);
        }
        goalAfterTurnRef.current(sessionId, assistantMsg, false);
        return assistantMsg;
      } catch (err) {
        const raw = describeError(err);
        const help = explainError(raw);
        const errMsg: ChatMessage = {
          id: `msg-err-${Date.now()}`,
          role: 'assistant',
          content: `**${help.title}.** ${help.kind === 'unknown' ? raw : help.detail}`,
          error: raw,
          timestamp: Date.now(),
          model: configRef.current?.activeModel,
        };
        appendToSession(errMsg);
        goalAfterTurnRef.current(sessionId, errMsg, true);
        return errMsg;
      } finally {
        agentTokenBufRef.current.delete(sessionId);
        // Only clear the live turn if a newer turn hasn't taken over the streaming state meanwhile.
        if (turnSeqRef.current === turnId) {
          setStreaming(IDLE_STREAMING);
        }
      }
    },
    [api, rebuildGraph, refreshAuditLogs]
  );

  const sendChatRef = useRef(sendChatMessage);
  sendChatRef.current = sendChatMessage;

  // ---- /goal: keep working across turns until Otto checks the goal is met ----
  const [goal, setGoalState] = useState<GoalState | null>(null);
  const goalRef = useRef<GoalState | null>(null);
  const setGoal = useCallback((g: GoalState | null) => {
    goalRef.current = g;
    setGoalState(g);
  }, []);
  const goalAfterTurnRef = useRef<(sessionId: string, msg: ChatMessage, failed: boolean) => void>(() => {});
  goalAfterTurnRef.current = (sessionId, msg, failed) => {
    const g = goalRef.current;
    if (!g || g.status !== 'active' || g.sessionId !== sessionId) return;
    const step = nextGoalStep(g, { id: msg.id, content: msg.content, toolCalls: msg.toolCalls?.length || 0, aborted: failed });
    if (step.action === 'none') return;
    setGoal(step.goal);
    if (step.action !== 'continue') return;
    // After this turn's cleanup, so the next goal turn starts from an idle chat.
    setTimeout(() => {
      const cur = goalRef.current;
      if (!cur || cur.status !== 'active') return;
      sendGoalPrompt(cur, step.prompt);
    }, 800);
  };
  const goalSendersRef = useRef<{ code?: (prompt: string) => void }>({});
  /** Sends a goal turn where the goal lives: Code mode's own sender, or this chat. */
  const sendGoalPrompt = (g: GoalState, prompt: string) => {
    if (g.surface === 'code') {
      const send = goalSendersRef.current.code;
      if (!send) {
        setGoal({ ...g, status: 'stopped', note: 'Code mode was closed, so the goal is paused. Open it and send /goal resume.' });
        return;
      }
      send(prompt);
      return;
    }
    if (activeSessionRef.current !== g.sessionId) {
      setGoal({ ...g, status: 'stopped', note: 'you switched to another chat, so the goal is paused. Go back and send /goal resume.' });
      return;
    }
    void sendChatRef.current?.(prompt);
  };
  const registerGoalSender = useCallback((surface: 'code', send: ((prompt: string) => void) | null) => {
    if (send) goalSendersRef.current[surface] = send;
    else delete goalSendersRef.current[surface];
  }, []);
  const goalTurnEnded = useCallback((sessionId: string, msg: ChatMessage, failed: boolean) => {
    goalAfterTurnRef.current(sessionId, msg, failed);
  }, []);
  const goalCommand = useCallback(
    (cmd: GoalCommand, surface: 'chat' | 'code' = 'chat'): string => {
      const g = goalRef.current;
      const sessionHere = surface === 'code' ? CODE_BUBBLE_SESSION : activeSessionRef.current;
      if (cmd.kind === 'status') return goalStatusLine(g);
      if (cmd.kind === 'stop') {
        if (!g || g.status !== 'active') return 'No goal is running.';
        setGoal({ ...g, status: 'stopped', note: 'stopped by you' });
        if (streamingRef.current.active || externalTurnActiveRef.current) void api.agentAbort();
        return 'Goal stopped. /goal resume picks it up again.';
      }
      if (streamingRef.current.active || externalTurnActiveRef.current) {
        return 'Otto is busy with a turn. Try /goal again when it finishes, or /stop first.';
      }
      if (cmd.kind === 'resume') {
        if (!g) return 'No goal to resume. Use /goal <what you want done>.';
        const next = resumeGoal({ ...g, sessionId: sessionHere, surface });
        setGoal(next);
        setTimeout(() => sendGoalPrompt(next, goalContinuePrompt(next)), 0);
        return `Resuming goal: ${next.text}`;
      }
      const next = newGoal(cmd.text, sessionHere, Date.now(), surface);
      setGoal(next);
      setTimeout(() => sendGoalPrompt(next, goalKickoffPrompt(next)), 0);
      return `Goal set: ${next.text}\nOtto keeps working until it checks the goal is met (up to ${next.maxTurns} turns or ${Math.round(next.maxMs / 60000)} minutes). /goal stop stops it.`;
    },
    [api, setGoal]
  );

  // ---- Ottobot -> Otto wake-ups ----
  // A busy lead reads Ottobot messages between its steps; an idle one used to leave them unread until
  // the user's next message, so an Ottobot's question went nowhere. Batch what arrives within ~1.5s
  // into one turn, and cap wake-ups (6 per 10 minutes) so two agents cannot keep each other going.
  const pendingWakeRef = useRef<RabbitLeadReport[]>([]);
  const wakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wakeTimesRef = useRef<number[]>([]);
  const fireLeadWake = useCallback(async () => {
    wakeTimerRef.current = null;
    if (streamingRef.current.active || externalTurnActiveRef.current) {
      // Mid-turn: wait until the running Chat or Code turn ends so the wake-up isn't dropped.
      wakeTimerRef.current = setTimeout(() => void fireLeadWake(), 3000);
      return;
    }
    const queued = pendingWakeRef.current.splice(0);
    if (queued.length === 0) return;
    // Only what Otto has not read yet: a turn that was running may have answered it already.
    const stored = await api.rabbitsReports().catch(() => [] as RabbitLeadReport[]);
    const unread = new Set(stored.filter((r) => !r.read).map((r) => r.id));
    const batch = queued.filter((r) => unread.has(r.id));
    if (batch.length === 0) return;
    if (streamingRef.current.active || externalTurnActiveRef.current) {
      pendingWakeRef.current.unshift(...batch);
      wakeTimerRef.current = setTimeout(() => void fireLeadWake(), 3000);
      return;
    }
    const now = Date.now();
    wakeTimesRef.current = wakeTimesRef.current.filter((t) => now - t < 10 * 60_000);
    if (wakeTimesRef.current.length >= 6) return;
    wakeTimesRef.current.push(now);
    const text = batch.map((r) => `[Message from Ottobot ${r.rabbitName}] ${r.summary}`).join('\n\n');
    void sendChatRef.current?.(text);
  }, [api]);
  const wakeLeadRef = useRef<(rep: RabbitLeadReport) => void>(() => {});
  const rabbitsAllRef = useRef<RabbitRecord[]>([]);
  rabbitsAllRef.current = rabbits;
  wakeLeadRef.current = (rep: RabbitLeadReport) => {
    // Only the chat that owns this Ottobot is woken; another chat's Otto reads it on its next turn.
    const owner = rabbitsAllRef.current.find((r) => r.id === rep.rabbitId)?.parentSessionId;
    if (owner !== activeSessionRef.current) return;
    pendingWakeRef.current.push(rep);
    if (!wakeTimerRef.current) wakeTimerRef.current = setTimeout(() => void fireLeadWake(), 1500);
  };

  const abortChat = useCallback(async () => {
    const g = goalRef.current;
    if (g && g.status === 'active') setGoal({ ...g, status: 'stopped', note: 'you stopped the turn, so the goal is paused. Send /goal resume to go on.' });
    await api.agentAbort();
  }, [api, setGoal]);

  const steerChat = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return false;
      const accepted = await api.agentSteer(trimmed).catch(() => false);
      if (!accepted) return false;
      const sid = streamingRef.current.sessionId || activeSessionRef.current;
      const now = Date.now();
      const msg: ChatMessage = { id: `msg-u-steer-${now}`, role: 'user', content: trimmed, timestamp: now, steer: true };
      const next = sessionsRef.current.map((s) => (s.id === sid ? { ...s, updatedAt: now, messages: [...s.messages, msg] } : s));
      sessionsRef.current = next;
      setSessions(next);
      void saveChats(next).catch(() => {});
      return true;
    },
    [api]
  );

  // Always-On Wake Word Listener ("Hey Otto...") — runs in main window when toggled ON
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const isMainWindow = !params.get('mode') && !params.get('detached');
    if (!isMainWindow || !config?.voice.wakeWordEnabled) {
      if (wakeArmTimerRef.current) {
        clearTimeout(wakeArmTimerRef.current);
        wakeArmTimerRef.current = null;
      }
      wakeArmedUntilRef.current = 0;
      setWakeWordState((prev) =>
        prev.status === 'off' ? prev : { ...prev, status: 'off', level: 0, error: undefined }
      );
      return;
    }

    let cancelled = false;
    let lastLevelAt = 0;
    const listener = new AlwaysOnWakeWordListener();
    setWakeWordState((prev) => ({ ...prev, status: 'listening', error: undefined }));

    const runWakeCommand = async (commandText: string) => {
      const cmd = commandText.trim();
      if (!cmd) return;
      wakeBusyRef.current = true;
      wakeArmedUntilRef.current = 0;
      if (wakeArmTimerRef.current) {
        clearTimeout(wakeArmTimerRef.current);
        wakeArmTimerRef.current = null;
      }
      setWakeWordState((prev) => ({
        ...prev,
        status: 'executing',
        lastCommand: cmd,
        level: 0,
      }));
      dispatchSpiderCommand(
        [{ action: 'express', emotion: 'happy', caption: cmd.slice(0, 38) }],
        'user'
      );

      try {
        const reply = await sendChatMessage(cmd, { isVoice: true });
        const vCfg = configRef.current?.voice;
        if (reply?.content && vCfg?.autoSpeakResponses) {
          const cleanSpeech = reply.content
            .replace(/```[\s\S]*?```/g, ' code block ')
            .replace(/`([^`]+)`/g, '$1')
            .replace(/[*#_~>[\]]+/g, '')
            .replace(/https?:\/\/\S+/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 380);
          if (cleanSpeech) {
            if (vCfg.ttsEngine === 'web-speech') {
              await speakViaWebSpeech(
                cleanSpeech,
                vCfg.ttsRate,
                vCfg.ttsPitch,
                vCfg.ttsVoice || undefined
              );
            } else {
              await api.voiceSpeak(cleanSpeech, vCfg.ttsVoice || undefined, vCfg.ttsRate);
            }
          }
        }
      } finally {
        wakeCooldownUntilRef.current = Date.now() + 650;
        wakeBusyRef.current = false;
        setWakeWordLevel(0);
        if (!cancelled) {
          setWakeWordState((prev) => ({ ...prev, status: 'listening', level: 0 }));
        }
      }
    };

    void listener.start({
      getThreshold: () => configRef.current?.voice.vadThreshold ?? 0.018,
      getSilenceMs: () => Math.min(1150, configRef.current?.voice.vadSilenceMs ?? 1000),
      isPaused: () => wakeBusyRef.current || Date.now() < wakeCooldownUntilRef.current,
      onLevel: (lvl) => {
        // Publish live mic level to the dedicated wakeWordMeter store so ~8 Hz audio sampling
        // never re-renders AppContext or the rest of the shell.
        const now = performance.now();
        if (cancelled || now - lastLevelAt < 120) return;
        lastLevelAt = now;
        setWakeWordLevel(lvl);
      },
      onUtterance: (wavBase64) => {
        if (cancelled || wakeBusyRef.current) return;
        wakeBusyRef.current = true;
        setWakeWordLevel(0);
        setWakeWordState((prev) => ({ ...prev, status: 'transcribing', level: 0 }));

        void (async () => {
          try {
            const res = await api.voiceTranscribe(wavBase64);
            const text = (res.text || '').trim();
            if (cancelled) return;
            if (!text) {
              wakeBusyRef.current = false;
              setWakeWordState((prev) => ({
                ...prev,
                status: Date.now() < wakeArmedUntilRef.current ? 'armed' : 'listening',
              }));
              return;
            }

            setWakeWordState((prev) => ({ ...prev, lastHeard: text }));
            const phrase = configRef.current?.voice.wakeWordPhrase || 'hey otto';
            const hit = extractWakeWordCommand(text, phrase);

            if (hit.matched) {
              playWakeChime('wake');
              if (hit.command.length >= 2) {
                await runWakeCommand(hit.command);
                return;
              }
              // Bare wake phrase ("Hey Otto") -> arm for 8 seconds to capture the follow-up command!
              wakeArmedUntilRef.current = Date.now() + 8500;
              wakeBusyRef.current = false;
              setWakeWordState((prev) => ({ ...prev, status: 'armed', level: 0 }));
              dispatchSpiderCommand(
                [{ action: 'express', emotion: 'curious', caption: 'Listening...' }],
                'user'
              );
              if (wakeArmTimerRef.current) clearTimeout(wakeArmTimerRef.current);
              wakeArmTimerRef.current = setTimeout(() => {
                if (!cancelled && Date.now() >= wakeArmedUntilRef.current) {
                  wakeArmedUntilRef.current = 0;
                  setWakeWordState((prev) =>
                    prev.status === 'armed' ? { ...prev, status: 'listening' } : prev
                  );
                }
              }, 8600);
              return;
            }

            // If armed from a bare "Hey Otto", treat this utterance as the command!
            if (Date.now() < wakeArmedUntilRef.current && text.length >= 2) {
              await runWakeCommand(text);
              return;
            }

            wakeBusyRef.current = false;
            setWakeWordState((prev) => ({ ...prev, status: 'listening' }));
          } catch (err) {
            wakeBusyRef.current = false;
            if (!cancelled) {
              setWakeWordState((prev) => ({
                ...prev,
                status: 'listening',
                error: err instanceof Error ? err.message : 'Transcription error',
              }));
            }
          }
        })();
      },
      onError: (msg) => {
        if (!cancelled) {
          setWakeWordState((prev) => ({ ...prev, status: 'error', error: msg, level: 0 }));
        }
      },
    });

    return () => {
      cancelled = true;
      if (wakeArmTimerRef.current) {
        clearTimeout(wakeArmTimerRef.current);
        wakeArmTimerRef.current = null;
      }
      wakeBusyRef.current = false;
      wakeArmedUntilRef.current = 0;
      setWakeWordLevel(0);
      listener.stop();
    };
  }, [api, config?.voice.wakeWordEnabled, dispatchSpiderCommand, sendChatMessage]);

  const resolveApproval = useCallback(
    async (approved: boolean, allowForSession = false, alwaysAllowRule?: string) => {
      if (!pendingApproval) return;
      const id = pendingApproval.id;
      if (resolvedRequestIdsRef.current.has(id)) return; // double-click & cross-window guard
      resolvedRequestIdsRef.current.add(id);
      setApprovalQueue((prev) => prev.filter((a) => a.id !== id));
      if (approved && alwaysAllowRule) {
        await updateConfig((c) => ({
          ...c,
          safety: {
            ...c.safety,
            alwaysAllowed: Array.from(new Set([...(c.safety.alwaysAllowed ?? []), alwaysAllowRule])),
          },
        })).catch(() => null);
      }
      try {
        await api.resolveApproval(id, { approved, allowForSession });
      } catch (err) {
        console.error('[Otto] Failed to deliver approval decision:', err);
      }
      void refreshAuditLogs().catch(() => {});
    },
    [api, pendingApproval, refreshAuditLogs, updateConfig]
  );

  const onlyThinking = Boolean(streaming.thinking) && !streaming.content;
  const turn = useMemo<RunningTurn>(
    () => ({ active: streaming.active, sessionId: streaming.sessionId, toolCalls: streaming.toolCalls, onlyThinking }),
    [streaming.active, streaming.sessionId, streaming.toolCalls, onlyThinking]
  );
  const liveText = useMemo<LiveText>(() => ({ streaming, rabbitStreams }), [streaming, rabbitStreams]);

  const contextValue = useMemo<AppContextValue>(
    () => ({
      viewMode,
      setViewMode,
      commandPaletteOpen,
      setCommandPaletteOpen,
      settingsOpen,
      settingsSection,
      settingsFocusNonce,
      openSettings,
      closeSettings,
      setSettingsLocked,
      appNotice,
      dismissAppNotice,
      docsOpen,
      openDocs,
      closeDocs,
      pendingQuestion,
      resolveQuestion,
      activeTimers,
      pendingCodeHandoff,
      clearCodeHandoff,
      continueInCodeMode,
      spiderCommand,
      dispatchSpiderCommand,
      clearSpiderCommand,
      collabModalOpen,
      setCollabModalOpen,
      collabState,
      config,
      updateConfig,
      layout,
      setLayout,
      bootError,
      applyLayoutPreset,
      codeLayoutResetNonce,
      resetActiveModeLayout,
      focusPanel,
      openSideChatSplit,
      detachedPanels,
      detachPanel,
      ollamaStatus,
      refreshOllama,
      modelMemoryState,
      notifyUserTyping,
      metrics,
      pullProgress,
      startModelPull,
      dismissPullProgress,
      logs,
      clearLogs,
      sessions,
      activeSessionId,
      setActiveSessionId,
      createNewSession,
      recentWorkAreas,
      refreshRecentWorkAreas,
      setSessionWorkspace,
      startScratchWorkspaceForActiveSession,
      pickWorkspaceForActiveSession,
      createGitWorktreeForActiveSession,
      mergeActiveGitWorktree,
      discardActiveGitWorktree,
      promoteActiveScratchWorkspace,
      renameSession,
      reportToParent,
      appendChatNote,
      clearActiveChat,
      truncateChatAt,
      forkChatAt,
      deleteSession,
      turn,
      externalTurnActive,
      setExternalTurnActive,
      lastBudget,
      awareness,
      sendChatMessage,
      abortChat,
      goal,
      goalCommand,
      registerGoalSender,
      goalTurnEnded,
      steerChat,
      proposedEdits,
      acceptProposedEdit,
      rejectProposedEdit,
      checkpoints,
      restoreCheckpoint,
      diagnostics,
      runDiagnostics,
      onboardingOpen,
      setOnboardingOpen,
      memoryState,
      refreshMemory,
      repoStats,
      rebuildCodeIndex,
      scriptStatus,
      attachedFiles,
      attachFileToChat,
      removeAttachment,
      tools,
      refreshTools,
      graph,
      refreshGraph,
      rebuildGraph,
      pendingApproval,
      pendingApprovalCount: approvalQueue.length,
      resolveApproval,
      auditLogs,
      refreshAuditLogs,
      voiceCaps,
      refreshVoiceCaps,
      wakeWordState,
      shellLines,
      appendShellLine,
      clearShellLines,
      rabbits: sessionRabbits,
      rabbitReports,
      activeThreadId,
      selectThread,
      cycleThread,
      spawnRabbit,
      sendRabbitMessage,
      stopRabbit,
      deleteRabbit,
      forwardRabbitToLead,
      clearFinishedRabbits,
    }),
    [
      viewMode,
      commandPaletteOpen,
      setCommandPaletteOpen,
      settingsOpen,
      settingsSection,
      settingsFocusNonce,
      openSettings,
      closeSettings,
      setSettingsLocked,
      appNotice,
      dismissAppNotice,
      docsOpen,
      openDocs,
      closeDocs,
      pendingQuestion,
      resolveQuestion,
      activeTimers,
      pendingCodeHandoff,
      clearCodeHandoff,
      continueInCodeMode,
      spiderCommand,
      dispatchSpiderCommand,
      clearSpiderCommand,
      collabModalOpen,
      setCollabModalOpen,
      collabState,
      config,
      updateConfig,
      layout,
      setLayout,
      bootError,
      applyLayoutPreset,
      codeLayoutResetNonce,
      resetActiveModeLayout,
      focusPanel,
      openSideChatSplit,
      detachedPanels,
      detachPanel,
      ollamaStatus,
      refreshOllama,
      modelMemoryState,
      notifyUserTyping,
      metrics,
      pullProgress,
      startModelPull,
      dismissPullProgress,
      logs,
      clearLogs,
      sessions,
      activeSessionId,
      setActiveSessionId,
      createNewSession,
      recentWorkAreas,
      refreshRecentWorkAreas,
      setSessionWorkspace,
      startScratchWorkspaceForActiveSession,
      pickWorkspaceForActiveSession,
      createGitWorktreeForActiveSession,
      mergeActiveGitWorktree,
      discardActiveGitWorktree,
      promoteActiveScratchWorkspace,
      renameSession,
      reportToParent,
      appendChatNote,
      clearActiveChat,
      truncateChatAt,
      forkChatAt,
      deleteSession,
      turn,
      externalTurnActive,
      setExternalTurnActive,
      lastBudget,
      awareness,
      sendChatMessage,
      abortChat,
      goal,
      goalCommand,
      registerGoalSender,
      goalTurnEnded,
      steerChat,
      proposedEdits,
      acceptProposedEdit,
      rejectProposedEdit,
      checkpoints,
      restoreCheckpoint,
      diagnostics,
      runDiagnostics,
      onboardingOpen,
      memoryState,
      refreshMemory,
      repoStats,
      rebuildCodeIndex,
      scriptStatus,
      attachedFiles,
      attachFileToChat,
      removeAttachment,
      tools,
      refreshTools,
      graph,
      refreshGraph,
      rebuildGraph,
      pendingApproval,
      approvalQueue.length,
      resolveApproval,
      auditLogs,
      refreshAuditLogs,
      voiceCaps,
      refreshVoiceCaps,
      wakeWordState,
      shellLines,
      appendShellLine,
      clearShellLines,
      sessionRabbits,
      rabbitReports,
      activeThreadId,
      selectThread,
      cycleThread,
      spawnRabbit,
      sendRabbitMessage,
      stopRabbit,
      deleteRabbit,
      forwardRabbitToLead,
      clearFinishedRabbits,
    ]
  );

  return (
    <AppContext.Provider value={contextValue}>
      <LiveTextContext.Provider value={liveText}>{children}</LiveTextContext.Provider>
    </AppContext.Provider>
  );
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}

/** The text of the running turns, for the few places that show it. See LiveText. */
export function useLiveText(): LiveText {
  const live = useContext(LiveTextContext);
  if (!live) throw new Error('useLiveText must be used inside AppProvider');
  return live;
}
