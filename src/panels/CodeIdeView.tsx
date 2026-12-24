import { markCalmProgress, markCalmWorking } from '../lib/calm';
import ErrorFixBar from '../components/ErrorFixBar';
import { IsolationHintBar } from '../components/IsolationHintBar';
import { errorLine, errorText } from '../../shared/errorHelp';
import { OllamaOfflineBar } from '../components/OllamaOfflineBar';
import LiveTurnClock from '../components/LiveTurnClock';
import { CONTINUE_PROMPT, shouldAutoContinue } from '../../shared/autoContinue';
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { GoalBar } from '../components/GoalBar';
import { renderSafeMarkdown } from '../lib/markdown';
import {
  AlertTriangle,
  BookOpen,
  Brain,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Compass,
  Cpu,
  Eye,
  GitPullRequest,
  EyeOff,
  FileCode2,
  FilePlus,
  Flame,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitCompare,
  Layers,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Network,
  Pencil,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  Sparkles,
  Square,
  Terminal as TerminalIcon,
  Trash2,
  Users,
  Wrench,
  X,
  XCircle,
  Zap,
  GripVertical,
} from 'lucide-react';
import type {
  ChatImageAttachment,
  ChatMessage,
  CodeCopilotMode,
  CodeSymbolDef,
  CollabFileSyncEvent,
  CollabPeer,
  EditSuggestion,
  FileEntry,
  GitStatusSummary,
  LiveFileEditEvent,
  ProjectInfo,
  ProposedEdit,
} from '../../shared/types';
import { useApp } from '../context/AppContext';
import { parseSpiderSlashCommand } from '../lib/spiderSlash';
import { getApi } from '../lib/ipc';
import {
  CAN_FLOAT,
  DOCK_LABEL,
  clampEdge,
  createDefaultDock,
  dropTargetAt,
  loadDock,
  movePanel,
  panelsOn,
  saveDock,
  type DockEdge,
  type DockPanelId,
  type DockPlace,
  type DockState,
} from '../lib/dockLayout';
import {
  CodeMirrorCanvas,
  detectLanguageFromPath,
  parseGoToLineQuery,
  rankQuickOpenMatches,
  remapPathPrefix,
  type CodeCursorInfo,
  type CodeSelectionInfo,
} from '../components/CodeMirrorCanvas';
import { MemoryInspectorDrawer } from '../components/MemoryInspectorDrawer';
import { AskUserQuestionCard } from '../components/AskUserQuestionCard';
import { TaskList } from '../components/AgentWorkChain';
import { findSlash, slashSuggestions as getSlashSuggestions } from '../../shared/slashCommands';
import { runSlash, type SlashHost } from '../lib/slashRunner';
import type { AgentStrideMode } from '../../shared/types';
import type { AgentTask } from '../../shared/agentChain';
import { MascotMark } from '../components/MascotMark';
import { ComposerCritter } from '../components/ComposerCritter';
import {
  MentionPicker,
  resolvePinnedMentions,
  type PinnedMention,
} from '../components/MentionPicker';
import { GraphifyPanel } from './GraphifyPanel';
import { ShellPanel } from './ShellPanel';
import { setUnsavedSource } from '../lib/unsavedRegistry';
import {
  closeAllCollabDocs,
  closeCollabDoc,
  getCollabDoc,
  getCollabDocsEpoch,
  openCollabDoc,
  setCollabText,
  subscribeCollabDocs,
} from '../lib/collabDocs';
import { hashText } from '../../shared/collabText';
import { useDismiss } from '../lib/useDismiss';
import { useStayAtEnd } from '../lib/useStayAtEnd';
import { findFiles } from '../lib/panelHelpers';
import { FileMatchNote } from '../components/FileMatchNote';
import { useSharedPrompt } from '../lib/useSharedPrompt';
import { SuggestionReview } from '../components/SuggestionReview';
import {
  EMPTY_PEERS,
  dirtyBufferCache,
  dirtyKey,
  getFileColorClass,
  mergeHydratedTabs,
  publishCodeIdeUnsaved,
  setOnDirtyCacheSaved,
  sharedRelOf,
  type OpenTabFile,
} from './codeIde/codeIdeState';
import { GitSidebarView } from './codeIde/GitSidebarView';
import { QuickOpenModal } from './codeIde/QuickOpenModal';

const BUBBLE_STREAM_FLUSH_MS = 40;

/**
 * Pub/sub for completed Code bubble turns when the originating `CodeIdeView` unmounted mid-turn
 * (e.g. user switched Code -> Chat -> Code). Appends only the finished message so steers survive.
 */
const bubbleSyncListeners = new Set<
  (wsNorm: string, finishedMsg: ChatMessage, unconsumedSteers?: string[]) => void
>();
const notifyBubbleMessageFinished = (
  wsNorm: string,
  finishedMsg: ChatMessage,
  unconsumedSteers?: string[]
) => {
  for (const fn of bubbleSyncListeners) fn(wsNorm, finishedMsg, unconsumedSteers);
};

/** Tracks which normalized workspace path currently owns local entries in `dirtyBufferCache`. */
let lastDirtyCacheWorkspace = '';

const isPathInWorkspace = (filePath: string, workspaceNorm: string): boolean => {
  if (!workspaceNorm) return false;
  const norm = dirtyKey(filePath);
  return norm === workspaceNorm || norm.startsWith(`${workspaceNorm}/`);
};

const MODE_META: Record<
  CodeCopilotMode,
  { label: string; desc: string; icon: React.ReactNode; activeCls: string }
> = {
  guide: {
    label: 'Guide',
    desc: 'Read-only — explains code, traces symbols & guides without editing files',
    icon: <Compass className="w-3 h-3" />,
    activeCls: 'bg-zinc-200 text-zinc-950 border-zinc-200',
  },
  pair: {
    label: 'Diff',
    desc: 'Proposes surgical diffs in Code Canvas for 1-click Accept/Reject before writing',
    icon: <GitCompare className="w-3 h-3" />,
    activeCls: 'bg-zinc-200 text-zinc-950 border-zinc-200',
  },
  agent: {
    label: 'Live Edit',
    desc: 'Streams edits live into the Code Canvas in real time (with automatic 1-click Undo)',
    icon: <Zap className="w-3 h-3" />,
    activeCls: 'bg-zinc-200 text-zinc-950 border-zinc-200',
  },
};

export const CodeIdeView: React.FC = () => {
  const {
    config,
    updateConfig,
    ollamaStatus,
    turn,
    lastBudget,
    awareness,
    abortChat,
    proposedEdits,
    acceptProposedEdit,
    rejectProposedEdit,
    checkpoints,
    restoreCheckpoint,
    diagnostics,
    runDiagnostics,
    repoStats,
    rebuildCodeIndex,
    rebuildGraph,
    memoryState,
    refreshMemory,
    scriptStatus,
    pendingQuestion,
    resolveQuestion,
    pendingCodeHandoff,
    clearCodeHandoff,
    openSideChatSplit,
    dispatchSpiderCommand,
    sendChatMessage,
    notifyUserTyping,
    pickWorkspaceForActiveSession,
    setSessionWorkspace,
    externalTurnActive,
    setExternalTurnActive,
    collabState,
    setCollabModalOpen,
    setViewMode,
    openSettings,
    codeLayoutResetNonce,
    goal,
    goalCommand,
    registerGoalSender,
    goalTurnEnded,
  } = useApp();
  const api = getApi();

  // Tailscale Multiplayer Live Collab state
  const isCollabActive = collabState.mode !== 'off';
  const isCollabGuest = collabState.mode === 'joined';
  const isCollabReadOnly =
    isCollabGuest && (collabState.selfRole === 'viewer' || collabState.editsPaused);
  const canPromptCollabOtto = !isCollabGuest || collabState.selfRole === 'codriver';
  const [followPeerId, setFollowPeerId] = useState<string | null>(null);
  /** otto = host's Otto (queued), chat = team chat, mine = a guest's own Otto on the host's files */
  const [collabInputMode, setCollabInputMode] = useState<'otto' | 'chat' | 'mine'>('otto');
  const [remoteEditNotice, setRemoteEditNotice] = useState<{
    authorName: string;
    authorColor: string;
    fileRel: string;
  } | null>(null);
  const collabEditTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const collabCursorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remoteNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastRemoteContentRef = useRef<Map<string, string>>(new Map());
  /** Lower-cased workspace-relative paths of tabs currently bound to shared docs. */
  const boundKeysRef = useRef<Set<string>>(new Set());
  /** Bumps whenever a shared (live co-edited) doc is opened, replaced or closed. */
  const collabEpoch = useSyncExternalStore(subscribeCollabDocs, getCollabDocsEpoch);
  const prevCollabModeRef = useRef(collabState.mode);
  const collabStateRef = useRef(collabState);
  collabStateRef.current = collabState;

  // Dockable panels (Explorer, Otto, Terminal): edge, size and split, persisted.
  const [dock, setDock] = useState<DockState>(() => loadDock());
  useEffect(() => {
    saveDock(dock);
  }, [dock]);
  const dockRootRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef(dock);
  dockRef.current = dock;
  const [dockDrag, setDockDrag] = useState<{ id: DockPanelId; over: DockPlace | null } | null>(null);
  const lastLayoutResetNonceRef = useRef(codeLayoutResetNonce);
  useEffect(() => {
    if (codeLayoutResetNonce === lastLayoutResetNonceRef.current) return;
    lastLayoutResetNonceRef.current = codeLayoutResetNonce;
    const view = { width: window.innerWidth, height: window.innerHeight };
    const fresh = createDefaultDock();
    for (const e of ['left', 'right', 'top', 'bottom'] as DockEdge[]) {
      fresh.size[e] = clampEdge(e, fresh.size[e], view);
    }
    setDock(fresh);
    setDockDrag(null);
    setShowTerminal(true);
    setBottomTab('terminal');
    setLeftTab('files');
    setBubbleOpen(false);
  }, [codeLayoutResetNonce]);
  // Keep every edge inside the window when it shrinks.
  useEffect(() => {
    const onResize = () => {
      const view = { width: window.innerWidth, height: window.innerHeight };
      setDock((d) => {
        const size = { ...d.size };
        let changed = false;
        for (const e of ['left', 'right', 'top', 'bottom'] as DockEdge[]) {
          const c = clampEdge(e, size[e], view);
          if (c !== size[e]) {
            size[e] = c;
            changed = true;
          }
        }
        return changed ? { ...d, size } : d;
      });
    };
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const [showTerminal, setShowTerminal] = useState(true);
  const [bottomTab, setBottomTab] = useState<'terminal' | 'problems'>('terminal');
  const [checkingDiags, setCheckingDiags] = useState(false);
  const [bubbleImages, setBubbleImages] = useState<ChatImageAttachment[]>([]);

  // Follow Ollama Awareness mode (always ON by default so canvas tracks Ollama live!)
  const [followAwareness, setFollowAwareness] = useState(true);

  // Left sidebar view: Files | Graphify | Map | Git
  const [leftTab, setLeftTab] = useState<'files' | 'graphify' | 'symbols' | 'git'>('files');
  const [projectInfo, setProjectInfo] = useState<ProjectInfo | null>(null);
  const [gitStatus, setGitStatus] = useState<GitStatusSummary | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [folderSearch, setFolderSearch] = useState('');
  const [symbolHits, setSymbolHits] = useState<CodeSymbolDef[]>([]);

  // File Tree CRUD inline prompt + right-click context menu
  const [treeAction, setTreeAction] = useState<{
    mode: 'newFile' | 'newFolder' | 'rename';
    basePath: string;
    initialValue: string;
    /** Workspace-relative path of the entry being renamed (for remapping open tabs). */
    relPath?: string;
  } | null>(null);
  const [treeActionValue, setTreeActionValue] = useState('');
  const [treeMenu, setTreeMenu] = useState<{ x: number; y: number; entry: FileEntry } | null>(null);

  // Git Staging & AI Commit state
  const [commitMessage, setCommitMessage] = useState('');
  const [gitBusy, setGitBusy] = useState(false);
  const [gitNotice, setGitNotice] = useState('');
  const [selectedDiffFile, setSelectedDiffFile] = useState('');
  const [selectedDiffText, setSelectedDiffText] = useState('');

  // Bubble @-mention pinned context
  const [bubbleMentions, setBubbleMentions] = useState<PinnedMention[]>([]);
  const hydratedWorkspaceRef = useRef<string>('');
  /** Set only AFTER async getIdeState + readFile hydration finishes, guarding dirty-mirror & auto-save. */
  const hydratedCompleteWsRef = useRef<string>('');
  /** Bumped when hydration finishes so dirty-mirror & auto-save re-run for early-opened/handoff tabs. */
  const [hydrationTick, setHydrationTick] = useState(0);
  /** False until this mount has restored tabs, so the empty initial tab list can't wipe the dirty cache. */
  const dirtyCacheReadyRef = useRef(false);

  // Open Code Canvas tabs + Zed-grade editor ergonomics
  const [openTabs, setOpenTabs] = useState<OpenTabFile[]>([]);
  const [activeFilePath, setActiveFilePath] = useState<string>('');
  const activeFilePathRef = useRef(activeFilePath);
  activeFilePathRef.current = activeFilePath;
  const [selection, setSelection] = useState<CodeSelectionInfo | null>(null);
  const [cursorInfo, setCursorInfo] = useState<CodeCursorInfo>({
    line: 1,
    col: 1,
    totalLines: 1,
    selectionChars: 0,
  });
  const [jumpTarget, setJumpTarget] = useState<{ line: number; col?: number; nonce: number } | null>(
    null
  );
  const [saveError, setSaveError] = useState<string | null>(null);
  /** Otto's edits waiting for review (review mode), and whether an accept/reject is running. */
  const [suggestions, setSuggestions] = useState<EditSuggestion[]>([]);
  const [suggestionBusy, setSuggestionBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    void api.suggestionsList().then((list: EditSuggestion[]) => {
      if (alive) setSuggestions(list);
    });
    const unsub = api.onSuggestionsChanged((list: EditSuggestion[]) => setSuggestions(list));
    return () => {
      alive = false;
      unsub();
    };
  }, [api]);
  /** Bumped to hand keyboard focus back to the editor (e.g. after Quick Open). */
  const [editorFocusToken, setEditorFocusToken] = useState(0);
  const quickOpenListRef = useRef<HTMLDivElement>(null);
  const [wordWrap, setWordWrap] = useState<boolean>(
    () => localStorage.getItem('sa.code.wrap') === 'true'
  );
  const [showMinimap, setShowMinimap] = useState<boolean>(
    () => localStorage.getItem('sa.code.minimap') !== 'false'
  );
  const [fontSize, setFontSize] = useState<number>(() => {
    const saved = Number(localStorage.getItem('sa.code.fontSize'));
    return saved >= 10 && saved <= 22 ? saved : 13;
  });
  const [quickOpenMode, setQuickOpenMode] = useState<'files' | 'line' | null>(null);
  const [quickOpenQuery, setQuickOpenQuery] = useState('');
  const [quickOpenIdx, setQuickOpenIdx] = useState(0);

  useEffect(() => {
    localStorage.setItem('sa.code.wrap', String(wordWrap));
  }, [wordWrap]);
  useEffect(() => {
    localStorage.setItem('sa.code.minimap', String(showMinimap));
  }, [showMinimap]);
  useEffect(() => {
    localStorage.setItem('sa.code.fontSize', String(fontSize));
  }, [fontSize]);

  const displayedFiles = useMemo(
    () => (isCollabGuest ? collabState.files : files),
    [isCollabGuest, collabState.files, files]
  );

  // Flatten file tree for sub-millisecond Ctrl+P fuzzy Quick Open
  const flatWorkspaceFiles = useMemo(() => {
    const out: FileEntry[] = [];
    const walk = (list: FileEntry[]) => {
      for (const item of list) {
        if (item.isDirectory) {
          if (item.children) walk(item.children);
        } else {
          out.push(item);
        }
      }
    };
    walk(displayedFiles);
    return out;
  }, [displayedFiles]);

  const quickOpenMatches = useMemo(() => {
    if (quickOpenMode !== 'files') return [];
    return rankQuickOpenMatches(flatWorkspaceFiles, quickOpenQuery, 24);
  }, [flatWorkspaceFiles, quickOpenMode, quickOpenQuery]);

  // Keep the highlighted Quick Open row visible while arrowing through results
  useEffect(() => {
    if (quickOpenMode !== 'files') return;
    const row = quickOpenListRef.current?.querySelector<HTMLElement>(
      `[data-qo-idx="${quickOpenIdx}"]`
    );
    row?.scrollIntoView({ block: 'nearest' });
  }, [quickOpenIdx, quickOpenMode]);

  // Global Ctrl+P (Quick Open), Ctrl+G (Go to Line), Ctrl+=/Ctrl+-/Ctrl+0 (Font Zoom)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // CodeMirror already handled (and preventDefault-ed) its own Mod-p / Mod-g bindings
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setQuickOpenQuery('');
        setQuickOpenIdx(0);
        setQuickOpenMode('files');
      } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        if (!activeFilePathRef.current) return; // nothing to jump within
        setQuickOpenQuery('');
        setQuickOpenMode('line');
      } else if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        setFontSize((s) => Math.min(22, s + 1));
      } else if ((e.ctrlKey || e.metaKey) && e.key === '-') {
        e.preventDefault();
        setFontSize((s) => Math.max(10, s - 1));
      } else if ((e.ctrlKey || e.metaKey) && e.key === '0') {
        e.preventDefault();
        setFontSize(13);
      } else if (e.key === 'Escape' && quickOpenMode) {
        setQuickOpenMode(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [quickOpenMode]);

  // Top-right Play / Stop Script command
  const [runCommand, setRunCommand] = useState('');
  const runCommandRef = useRef(runCommand);
  runCommandRef.current = runCommand;
  /** Last auto-detected command; auto-detection never overrides a command the user typed/picked. */
  const autoRunCommandRef = useRef('');
  const applyDetectedRunCommand = useCallback((detected?: string) => {
    if (!detected) return;
    const cur = runCommandRef.current;
    if (!cur || cur === autoRunCommandRef.current) {
      autoRunCommandRef.current = detected;
      setRunCommand(detected);
    }
  }, []);
  const [showRunMenu, setShowRunMenu] = useState(false);
  const [codeMoreMenuOpen, setCodeMoreMenuOpen] = useState(false);
  const codeMoreMenuRef = useRef<HTMLDivElement>(null);
  const closeCodeMoreMenu = useCallback(() => setCodeMoreMenuOpen(false), []);
  useDismiss(codeMoreMenuOpen, closeCodeMoreMenu, codeMoreMenuRef);

  // Shift+Space Floating Copilot Chat Bubble (dedicated persistent transcript + Meta-Memory routing!)
  const [bubbleOpen, setBubbleOpen] = useState(false);
  const [copilotMode, setCopilotMode] = useState<CodeCopilotMode>('agent');
  const [liveEditHighlight, setLiveEditHighlight] = useState<{
    filePath: string;
    startLine: number;
    endLine: number;
    label: string;
    isAnimating: boolean;
  } | null>(null);
  const [bubbleInput, setBubbleInput] = useState('');
  const [bubbleMessages, setBubbleMessages] = useState<ChatMessage[]>([]);
  const [bubbleBusy, setBubbleBusy] = useState(false);
  const [bubbleStreamText, setBubbleStreamText] = useState('');
  const [bubbleStreamThinking, setBubbleStreamThinking] = useState('');
  useEffect(() => {
    markCalmWorking('code-bubble', bubbleBusy);
    return () => markCalmWorking('code-bubble', false);
  }, [bubbleBusy]);
  useEffect(() => {
    if (bubbleBusy) markCalmProgress();
  }, [bubbleBusy, bubbleStreamText.length, bubbleStreamThinking.length]);
  const [bubbleStreamStatus, setBubbleStreamStatus] = useState('');
  const [bubbleStreamTools, setBubbleStreamTools] = useState<
    { id: string; name: string; status: string }[]
  >([]);
  const [bubbleStreamTasks, setBubbleStreamTasks] = useState<AgentTask[]>([]);
  const [memoryDrawerOpen, setMemoryDrawerOpen] = useState(false);

  // Inline double-click rename state for the Code Assistant (default: Jack Rabbit (Jack))
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');

  const assistantName = config?.assistantName || 'Otto';
  const assistantNick = config?.assistantNickname || 'Otto';
  const assistantFullLabel =
    assistantNick && assistantNick.toLowerCase() !== assistantName.toLowerCase()
      ? `${assistantName} (${assistantNick})`
      : assistantName;

  const beginRename = (e: React.MouseEvent) => {
    e.stopPropagation();
    setNameDraft(assistantFullLabel);
    setEditingName(true);
  };

  const commitRename = () => {
    const raw = nameDraft.trim();
    setEditingName(false);
    if (!raw) return;
    const paren = raw.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
    const nextName = (paren ? paren[1] : raw).trim().slice(0, 40);
    const nextNick = (paren ? paren[2] : nextName.split(/\s+/)[0]).trim().slice(0, 20);
    if (!nextName) return;
    void updateConfig((c) => ({
      ...c,
      assistantName: nextName,
      assistantNickname: nextNick || nextName,
    }));
  };

  const bubbleSessionId = 'code-bubble-session';
  const { attach: attachBubbleFeed, toEnd: bubbleToEnd, moved: bubbleMoved, follow: followBubble } = useStayAtEnd();
  const bubbleInputRef = useRef<HTMLTextAreaElement>(null);

  /** A guest prompting their own Otto, which works on the host's files over the link. */
  const ownOttoMode = isCollabGuest && collabInputMode === 'mine';
  /** The composer goes to the room (host's Otto or team chat) rather than a local Otto. */
  const collabRouting = isCollabActive && !ownOttoMode;
  // Co-prompting: in a shared-prompt room everyone drafts the Otto prompt in one live box
  const isSharedPromptRoom = isCollabActive && collabState.promptMode === 'shared';
  const sharedPromptActive = isSharedPromptRoom && collabInputMode === 'otto';
  const sharedPrompt = useSharedPrompt(isSharedPromptRoom, bubbleInputRef);
  const composerText = sharedPromptActive ? sharedPrompt.text : bubbleInput;
  const codeSlashSuggestions = useMemo(
    () => (isCollabActive && !sharedPromptActive ? [] : getSlashSuggestions(composerText, 'code', 6)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [composerText]
  );
  const composerReadOnly = sharedPromptActive && (collabState.selfRole === 'viewer' || !sharedPrompt.ready);
  /** Who may send the composer's text right now (shared drafts are sent by host/Co-Drivers only). */
  const composerCanSend = !sharedPromptActive || canPromptCollabOtto;
  const setComposerText = (next: string) => {
    if (sharedPromptActive) {
      if (!composerReadOnly) sharedPrompt.setText(next);
    } else {
      setBubbleInput(next);
    }
  };
  const submitComposer = () => {
    if (!composerText.trim() || !composerCanSend) return;
    const txt = composerText;
    if (sharedPromptActive) sharedPrompt.clear();
    else setBubbleInput('');
    void sendBubblePrompt(txt);
  };
  const openTabsRef = useRef<OpenTabFile[]>(openTabs);
  openTabsRef.current = openTabs;

  // Mirror unsaved tabs into the module-level cache (survives unmount; drives the close/quit guard).
  useEffect(() => {
    if (isCollabGuest) dirtyCacheReadyRef.current = true;
    if (!dirtyCacheReadyRef.current) return;
    // Skip the transition render when entering/leaving guest Collab mode so local tabs aren't tagged collab.
    if (prevCollabModeRef.current !== collabState.mode) return;
    if (!isCollabGuest && hydratedCompleteWsRef.current !== (config?.workspacePath || '')) return;
    if (!isCollabGuest && config?.workspacePath) {
      lastDirtyCacheWorkspace = dirtyKey(config.workspacePath).replace(/\/+$/, '');
    }
    const modeCollab = Boolean(isCollabGuest);
    for (const [k, b] of Array.from(dirtyBufferCache.entries())) {
      if (b.collab === modeCollab || (!modeCollab && b.collab)) dirtyBufferCache.delete(k);
    }
    for (const t of openTabs) {
      if (t.content === t.savedContent) continue;
      dirtyBufferCache.set(dirtyKey(t.path), {
        path: t.path,
        relativePath: t.relativePath,
        name: t.name,
        content: t.content,
        savedContent: t.savedContent,
        collab: modeCollab,
      });
    }
    publishCodeIdeUnsaved();
  }, [openTabs, isCollabGuest, collabState.mode, config?.workspacePath, hydrationTick]);

  // "Save all and quit" may save while this view is mounted: reflect it in the tabs.
  useEffect(() => {
    setOnDirtyCacheSaved((saved) => {
      if (saved.length === 0) return;
      setOpenTabs((prev) =>
        prev.map((t) => {
          const hit = saved.find((x) => x.path === t.path);
          return hit && t.content === hit.content
            ? { ...t, savedContent: hit.content, diskContent: undefined }
            : t;
        })
      );
    });
    return () => {
      setOnDirtyCacheSaved(null);
    };
  }, []);
  const followAwarenessRef = useRef(followAwareness);
  followAwarenessRef.current = followAwareness;
  const assistantNickRef = useRef(assistantNick);
  assistantNickRef.current = assistantNick;
  const liveEditAnimRef = useRef<{
    timer: ReturnType<typeof setInterval> | null;
    lingerTimer: ReturnType<typeof setTimeout> | null;
    filePath: string;
    finalContent: string;
  } | null>(null);

  const flushLiveEditAnim = useCallback((applyFinal: boolean) => {
    const cur = liveEditAnimRef.current;
    if (!cur) return;
    if (cur.timer) clearInterval(cur.timer);
    if (cur.lingerTimer) clearTimeout(cur.lingerTimer);
    liveEditAnimRef.current = null;
    if (applyFinal) {
      const targetPath = cur.filePath.toLowerCase();
      const finalText = cur.finalContent;
      setOpenTabs((prev) =>
        prev.map((t) =>
          t.path.toLowerCase() === targetPath
            ? { ...t, content: finalText, savedContent: finalText }
            : t
        )
      );
    }
  }, []);

  useEffect(() => {
    return () => {
      const cur = liveEditAnimRef.current;
      if (cur?.timer) clearInterval(cur.timer);
      if (cur?.lingerTimer) clearTimeout(cur.lingerTimer);
      if (collabEditTimerRef.current) clearTimeout(collabEditTimerRef.current);
      if (collabCursorTimerRef.current) clearTimeout(collabCursorTimerRef.current);
      if (remoteNoticeTimerRef.current) clearTimeout(remoteNoticeTimerRef.current);
    };
  }, []);

  const activeTab = useMemo(
    () => openTabs.find((t) => t.path === activeFilePath) || null,
    [openTabs, activeFilePath]
  );
  const normPathKey = (p: string) => p.replace(/\\/g, '/').toLowerCase();
  const suggestionForTab = (tab: OpenTabFile | undefined): EditSuggestion | undefined => {
    if (!tab) return undefined;
    return suggestions.find((sg) =>
      sg.remote
        ? isCollabGuest && normPathKey(sg.relativePath) === normPathKey(tab.relativePath)
        : !isCollabGuest && normPathKey(sg.filePath) === normPathKey(tab.path)
    );
  };
  const activeSuggestion = suggestionForTab(activeTab ?? undefined);
  const reviewSuggestion = async (sg: EditSuggestion, accept: boolean, hunks: number[] | 'all') => {
    setSuggestionBusy(true);
    try {
      const res = accept
        ? await api.suggestionsAccept(sg.id, sg.version, hunks)
        : await api.suggestionsReject(sg.id, sg.version, hunks);
      if (!res.ok) setSaveError(res.error || 'Could not apply the suggestion.');
      else if ('conflicts' in res && res.conflicts) {
        setSaveError(
          `${res.conflicts} suggested change${res.conflicts === 1 ? ' was' : 's were'} skipped: the file was changed in the same place since ${sg.author} suggested it.`
        );
      } else setSaveError(null);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSuggestionBusy(false);
    }
  };
  const openSuggestionFile = (sg: EditSuggestion) => {
    const name = sg.relativePath.split('/').pop() || sg.relativePath;
    void openFile(sg.remote ? sg.relativePath : sg.filePath, sg.relativePath, name);
  };
  const visibleSuggestions = suggestions.filter((sg) => sg.remote === isCollabGuest);
  const reviewMode = config?.agentEditReview === 'manual';

  const pendingEditsForFile = useMemo(
    () =>
      proposedEdits.filter(
        (e) =>
          e.status === 'pending' &&
          (!activeTab || e.filePath.toLowerCase() === activeTab.path.toLowerCase())
      ),
    [proposedEdits, activeTab]
  );

  // Stable (memoized) editor props: fresh arrays every render made CodeMirror re-dispatch
  // diagnostics / remote cursors and redraw the minimap on every keystroke.
  const activeTabPath = activeTab?.path || '';
  const activeTabRel = activeTab?.relativePath || '';
  const activeFileDiagnostics = useMemo(
    () =>
      activeTabPath
        ? diagnostics.filter((d) => d.filePath.toLowerCase() === activeTabPath.toLowerCase())
        : [],
    [diagnostics, activeTabPath]
  );
  const activeFileRemotePeers = useMemo(() => {
    if (!isCollabActive || !activeTabRel) return EMPTY_PEERS;
    const rel = activeTabRel.replace(/\\/g, '/').toLowerCase();
    return collabState.peers.filter(
      (p) => !p.isSelf && p.activeFileRel?.replace(/\\/g, '/').toLowerCase() === rel
    );
  }, [isCollabActive, activeTabRel, collabState.peers]);
  const openTabPathsKey = openTabs.map((t) => t.path).join('\n');
  const getTabCollabDoc = useCallback((path: string) => {
    const tab = openTabsRef.current.find((t) => t.path === path);
    return tab ? getCollabDoc(tab.relativePath) || null : null;
  }, []);
  const openTabPaths = useMemo(
    () => (openTabPathsKey ? openTabPathsKey.split('\n') : []),
    [openTabPathsKey]
  );

  // Forget a stale jump target once every tab is closed, so reopening a file doesn't re-jump
  useEffect(() => {
    if (openTabs.length === 0) setJumpTarget(null);
  }, [openTabs.length]);

  // Stable loader: reads the active file & run command through refs so switching tabs or typing
  // in the Run box no longer re-lists the whole workspace tree + git status on every change.
  const loadWorkspaceData = useCallback(async () => {
    try {
      const [tree, info, git] = await Promise.all([
        api.listFiles(undefined, 4),
        api.getProjectInfo(activeFilePathRef.current || undefined),
        api.getGitStatus(),
      ]);
      setFiles(tree);
      setProjectInfo(info);
      setGitStatus(git);
      applyDetectedRunCommand(info.detectedRunCommand);
    } catch (err) {
      console.warn('[CodeIde] workspace refresh failed:', err);
    }
  }, [api, applyDetectedRunCommand]);

  // Reset editor tabs cleanly when entering/leaving Guest Collab mode so remote & local files never mix
  useEffect(() => {
    const prev = prevCollabModeRef.current;
    prevCollabModeRef.current = collabState.mode;
    if (prev !== 'joined' && collabState.mode === 'joined') {
      setOpenTabs([]);
      setActiveFilePath('');
      setFollowPeerId(null);
      setLeftTab('files');
      if (collabState.selfRole !== 'codriver' && collabState.promptMode !== 'shared') {
        setCollabInputMode('chat');
      }
    } else if (prev === 'joined' && collabState.mode === 'off') {
      setOpenTabs([]);
      setActiveFilePath('');
      setFollowPeerId(null);
      hydratedWorkspaceRef.current = '';
      hydratedCompleteWsRef.current = '';
      dirtyCacheReadyRef.current = false;
      for (const [k, b] of Array.from(dirtyBufferCache.entries())) {
        if (b.collab) dirtyBufferCache.delete(k);
      }
      publishCodeIdeUnsaved();
      void loadWorkspaceData();
    } else if (collabState.mode === 'off') {
      setFollowPeerId(null);
    }
  }, [collabState.mode, collabState.selfRole, loadWorkspaceData]);

  // If the host demotes this guest below Co-Driver, switch the composer to Team Chat automatically
  useEffect(() => {
    if (
      isCollabGuest &&
      collabState.selfRole !== 'codriver' &&
      collabState.promptMode !== 'shared' &&
      collabInputMode === 'otto'
    ) {
      setCollabInputMode('chat');
    }
  }, [isCollabGuest, collabState.selfRole, collabState.promptMode, collabInputMode]);

  // Clear followPeerId if that peer disconnects
  useEffect(() => {
    if (followPeerId && !collabState.peers.some((p) => p.id === followPeerId)) {
      setFollowPeerId(null);
    }
  }, [followPeerId, collabState.peers]);

  useEffect(() => {
    void loadWorkspaceData();
  }, [loadWorkspaceData, config?.workspacePath]);

  // New, deleted or renamed files on disk (Otto's tools, its commands, other programs) show up in
  // the explorer straight away instead of after a manual refresh.
  useEffect(() => {
    if (isCollabGuest) return;
    return api.onFileTreeChanged(() => void loadWorkspaceData());
  }, [api, loadWorkspaceData, isCollabGuest]);

  // Restore persisted per-workspace IDE state (open tabs, active file, mode, Shift+Space transcript!)
  useEffect(() => {
    const ws = config?.workspacePath || '';
    if (!ws || isCollabGuest || hydratedWorkspaceRef.current === ws) return;
    hydratedWorkspaceRef.current = ws;
    hydratedCompleteWsRef.current = '';
    dirtyCacheReadyRef.current = false;
    const wsNorm = dirtyKey(ws).replace(/\/+$/, '');
    // Switching workspaces: drop any dirty buffers cached for a previous repo so paths never collide
    if (lastDirtyCacheWorkspace && lastDirtyCacheWorkspace !== wsNorm) {
      dirtyBufferCache.clear();
      publishCodeIdeUnsaved();
    }
    lastDirtyCacheWorkspace = wsNorm;
    const isGuestNow = () => collabStateRef.current.mode === 'joined';
    // Clear stale tabs, messages, and retry state from any previous workspace before async hydration starts.
    setOpenTabs([]);
    setActiveFilePath('');
    setBubbleMessages([]);
    lastBubblePromptRef.current = null;
    void api.getIdeState().then(async (saved) => {
      if (hydratedWorkspaceRef.current !== ws || isGuestNow()) return;
      if (saved.copilotMode) setCopilotMode(saved.copilotMode);
      setBubbleMessages((prev) => {
        const savedList =
          Array.isArray(saved.bubbleMessages) && saved.bubbleMessages.length > 0
            ? saved.bubbleMessages
            : [];
        if (prev.length === 0) return savedList;
        // Preserve replies that completed via bubbleSyncListeners while getIdeState() was in flight.
        const merged = [...savedList];
        for (const m of prev) {
          if (!merged.some((x) => x.id === m.id)) merged.push(m);
        }
        return merged.slice(-40);
      });
      // Always reopen files that still hold unsaved edits from before this view was unmounted,
      // scoped strictly to the current workspace.
      const cachedDirty = Array.from(dirtyBufferCache.values()).filter(
        (b) => !b.collab && isPathInWorkspace(b.path, wsNorm)
      );
      const tabPaths = [...(saved.openTabPaths || []).slice(0, 12)];
      for (const b of cachedDirty) {
        if (!tabPaths.some((p) => dirtyKey(p) === dirtyKey(b.path))) tabPaths.push(b.path);
      }
      if (tabPaths.length === 0) {
        hydratedCompleteWsRef.current = ws;
        dirtyCacheReadyRef.current = true;
        setHydrationTick((n) => n + 1);
        // Preserve any tab opened early (e.g. pendingCodeHandoff / explorer click) while getIdeState() was in flight.
      } else {
        const restoredTabs: OpenTabFile[] = [];
        for (const p of tabPaths) {
          const res = await api.readFile(p);
          const rawCached = dirtyBufferCache.get(dirtyKey(p));
          const cached =
            rawCached && !rawCached.collab && isPathInWorkspace(rawCached.path, wsNorm)
              ? rawCached
              : undefined;
          const rel = p.toLowerCase().startsWith(ws.toLowerCase())
            ? p.slice(ws.length).replace(/^[/\\]+/, '').replace(/\\/g, '/')
            : p.split(/[/\\]/).slice(-2).join('/');
          if (cached) {
            // Keep the user's unsaved text; if the file changed on disk meanwhile, show the conflict bar.
            const disk = res.ok ? res.content : undefined;
            restoredTabs.push({
              path: p,
              relativePath: cached.relativePath || rel,
              name: cached.name || rel.split('/').pop() || rel,
              content: cached.content,
              savedContent: cached.savedContent,
              diskContent: disk !== undefined && disk !== cached.savedContent ? disk : undefined,
            });
          } else if (res.ok) {
            restoredTabs.push({
              path: p,
              relativePath: rel,
              name: rel.split('/').pop() || rel,
              content: res.content,
              savedContent: res.content,
            });
          }
        }
        // Workspace switched again while we were reading files: don't restore stale tabs
        if (hydratedWorkspaceRef.current !== ws || isGuestNow()) return;
        hydratedCompleteWsRef.current = ws;
        dirtyCacheReadyRef.current = true;
        if (restoredTabs.length > 0) {
          const mergedRes = mergeHydratedTabs(
            openTabsRef.current,
            restoredTabs,
            activeFilePathRef.current,
            saved.activeFilePath
          );
          setOpenTabs(mergedRes.tabs);
          setActiveFilePath(mergedRes.activeFilePath);
        }
        setHydrationTick((n) => n + 1);
      }
    }).catch(() => {
      if (hydratedWorkspaceRef.current !== ws || isGuestNow()) return;
      hydratedCompleteWsRef.current = ws;
      dirtyCacheReadyRef.current = true;
      setHydrationTick((n) => n + 1);
    });
  }, [api, config?.workspacePath, isCollabGuest]);

  // Debounced auto-save of per-workspace IDE state
  useEffect(() => {
    const ws = config?.workspacePath || '';
    if (!ws || isCollabGuest || hydratedCompleteWsRef.current !== ws) return;
    const t = setTimeout(() => {
      void api.saveIdeState({
        workspacePath: ws,
        openTabPaths: openTabs.map((x) => x.path),
        activeFilePath,
        copilotMode,
        bubbleMessages: bubbleMessages.slice(-60),
        updatedAt: Date.now(),
      });
    }, 450);
    return () => clearTimeout(t);
  }, [api, config?.workspacePath, isCollabGuest, openTabs, activeFilePath, copilotMode, bubbleMessages, hydrationTick]);

  // Close file tree right-click menu on outside click
  useEffect(() => {
    if (!treeMenu) return;
    const dismiss = () => setTreeMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTreeMenu(null);
    };
    window.addEventListener('click', dismiss);
    window.addEventListener('blur', dismiss);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', dismiss);
      window.removeEventListener('blur', dismiss);
      window.removeEventListener('keydown', onKey);
    };
  }, [treeMenu]);

  const bubbleMentionMatch = useMemo(() => {
    const m = bubbleInput.match(/(?:^|\s)@([^\s]*)$/);
    return m ? m[1] : null;
  }, [bubbleInput]);

  const submitTreeAction = async () => {
    if (!treeAction) return;
    const val = treeActionValue.trim();
    const act = treeAction;
    setTreeAction(null);
    setTreeActionValue('');
    if (!val) return;
    if (act.mode === 'newFile') {
      const target = act.basePath ? `${act.basePath}\\${val}` : val;
      const res = await api.createFile(target, '');
      if (res.ok && res.path) {
        await loadWorkspaceData();
        const ws = config?.workspacePath || '';
        const rel = res.path.toLowerCase().startsWith(ws.toLowerCase())
          ? res.path.slice(ws.length).replace(/^[/\\]+/, '').replace(/\\/g, '/')
          : val;
        void openFile(res.path, rel, rel.split('/').pop() || val);
      }
    } else if (act.mode === 'newFolder') {
      const target = act.basePath ? `${act.basePath}\\${val}` : val;
      const res = await api.createFolder(target);
      if (res.ok) await loadWorkspaceData();
    } else if (act.mode === 'rename') {
      const res = await api.renamePath(act.basePath, val);
      if (res.ok && res.path) {
        const newBase = res.path;
        const oldRel = act.relPath || '';
        const newRel = oldRel ? oldRel.replace(/[^/]+$/, val) : '';
        // Remap the renamed file AND every open tab inside a renamed folder
        setOpenTabs((prev) =>
          prev.map((t) => {
            const nextPath = remapPathPrefix(t.path, act.basePath, newBase);
            if (!nextPath) return t;
            const nextRel =
              oldRel && newRel
                ? remapPathPrefix(t.relativePath, oldRel, newRel) ||
                  t.relativePath.replace(/[^/]+$/, val)
                : t.relativePath.replace(/[^/]+$/, val);
            return {
              ...t,
              path: nextPath,
              relativePath: nextRel,
              name: nextRel.split('/').pop() || t.name,
            };
          })
        );
        const remappedActive = remapPathPrefix(activeFilePathRef.current, act.basePath, newBase);
        if (remappedActive) setActiveFilePath(remappedActive);
        setExpandedDirs((prev) => {
          if (!prev[act.basePath]) return prev;
          const next = { ...prev, [newBase]: true };
          delete next[act.basePath];
          return next;
        });
        await loadWorkspaceData();
      }
    }
  };

  const handleDeleteEntry = async (entry: FileEntry) => {
    const affected = openTabsRef.current.filter((t) => remapPathPrefix(t.path, entry.path, entry.path));
    const dirtyCount = affected.filter((t) => t.content !== t.savedContent).length;
    const what = entry.isDirectory ? `folder "${entry.name}" and everything in it` : `"${entry.name}"`;
    const warn = dirtyCount > 0 ? `\n\n${dirtyCount} open tab(s) with unsaved changes will be closed.` : '';
    if (!window.confirm(`Delete ${what}?${warn}`)) return;
    const res = await api.deletePath(entry.path);
    if (res.ok) {
      // Close the file's tab, or every tab inside a deleted folder
      for (const t of affected) closeTab(t.path, { force: true });
      await loadWorkspaceData();
    } else {
      window.alert(`Could not delete ${entry.name}: ${res.error || 'unknown error'}`);
    }
  };

  useEffect(() => {
    if (!activeFilePath) return;
    let cancelled = false;
    void api
      .getProjectInfo(activeFilePath)
      .then((info) => {
        if (cancelled) return;
        setProjectInfo(info);
        applyDetectedRunCommand(info.detectedRunCommand);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeFilePath, api, applyDetectedRunCommand]);

  // Global Shift+Space toggle for the floating Code Copilot Chat Bubble (works even outside CodeMirror)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // CodeMirror's own Shift-Space / Escape bindings already ran (and preventDefault-ed);
      // toggling again here would instantly undo them (bubble flickered open→closed).
      if (e.defaultPrevented || e.isComposing) return;
      if (e.shiftKey && e.code === 'Space' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        const isFormField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
        // Inside normal text inputs (like search box or bubble textarea), allow Shift+Space
        if (isFormField && e.target !== bubbleInputRef.current) return;
        // In the bubble textarea only close when it is empty, so typing "I am" with Shift held
        // never slams the bubble shut mid-sentence
        const bubbleEl = bubbleInputRef.current;
        if (bubbleEl && e.target === bubbleEl && bubbleEl.value.trim()) return;
        e.preventDefault();
        setBubbleOpen((v) => !v);
      } else if (e.key === 'Escape' && bubbleOpen && dockRef.current.place.otto === 'float') {
        setBubbleOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [bubbleOpen]);

  // Focus bubble textarea immediately when opened with Shift+Space
  useEffect(() => {
    if (!bubbleOpen) return;
    const t = setTimeout(() => bubbleInputRef.current?.focus(), 40);
    return () => clearTimeout(t);
  }, [bubbleOpen]);

  // Batch incoming token/thinking chunks (~40ms) instead of calling setState on every single token.
  const bubbleStreamBufRef = useRef<{ text: string; thinking: string }>({ text: '', thinking: '' });
  const bubbleStreamFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearBubbleStreamBuffer = useCallback(() => {
    if (bubbleStreamFlushTimerRef.current) {
      clearTimeout(bubbleStreamFlushTimerRef.current);
      bubbleStreamFlushTimerRef.current = null;
    }
    bubbleStreamBufRef.current.text = '';
    bubbleStreamBufRef.current.thinking = '';
  }, []);

  // Subscribe to bubble-specific streaming events so closing/reopening never loses live output!
  useEffect(() => {
    let mounted = true;
    const flushBubbleStream = () => {
      if (bubbleStreamFlushTimerRef.current) {
        clearTimeout(bubbleStreamFlushTimerRef.current);
        bubbleStreamFlushTimerRef.current = null;
      }
      if (!mounted) return;
      const buf = bubbleStreamBufRef.current;
      const pendingText = buf.text;
      const pendingThinking = buf.thinking;
      if (!pendingText && !pendingThinking) return;
      buf.text = '';
      buf.thinking = '';
      if (pendingText) setBubbleStreamText((prev) => prev + pendingText);
      if (pendingThinking) setBubbleStreamThinking((prev) => prev + pendingThinking);
    };
    const scheduleBubbleFlush = () => {
      if (bubbleStreamFlushTimerRef.current) return;
      bubbleStreamFlushTimerRef.current = setTimeout(flushBubbleStream, BUBBLE_STREAM_FLUSH_MS);
    };

    const unsubs = [
      api.onAgentToken(({ sessionId, token }) => {
        if (sessionId === bubbleSessionId && token) {
          bubbleStreamBufRef.current.text += token;
          scheduleBubbleFlush();
        }
      }),
      api.onAgentReset(({ sessionId, reason }) => {
        if (sessionId === bubbleSessionId) {
          bubbleStreamBufRef.current.text = '';
          setBubbleStreamText('');
          if (reason) setBubbleStreamStatus(reason);
        }
      }),
      api.onAgentThinking(({ sessionId, chunk }) => {
        if (sessionId === bubbleSessionId && chunk) {
          bubbleStreamBufRef.current.thinking += chunk;
          scheduleBubbleFlush();
        }
      }),
      api.onAgentStatus(({ sessionId, status }) => {
        if (sessionId === bubbleSessionId) {
          setBubbleStreamStatus(status);
        }
      }),
      api.onAgentTasks(({ sessionId, tasks }) => {
        if (sessionId === bubbleSessionId) setBubbleStreamTasks(tasks);
      }),
      api.onAgentTool(({ sessionId, record }) => {
        if (sessionId === bubbleSessionId) {
          flushBubbleStream();
          setBubbleStreamTools((prev) => {
            const idx = prev.findIndex((t) => t.id === record.id);
            const item = { id: record.id, name: record.name, status: record.status };
            return idx >= 0 ? prev.map((x, i) => (i === idx ? item : x)) : [...prev, item];
          });
        }
      }),
    ];
    return () => {
      mounted = false;
      clearBubbleStreamBuffer();
      unsubs.forEach((u) => u());
    };
  }, [api, clearBubbleStreamBuffer]);

  // Opening the chat and sending a message go to the newest; otherwise whoever reads further up stays there.
  const newestBubble = bubbleMessages[bubbleMessages.length - 1];
  const sentId = newestBubble?.role === 'user' ? newestBubble.id : null;
  useEffect(() => {
    if (bubbleOpen || sentId) bubbleToEnd();
  }, [bubbleOpen, sentId, bubbleToEnd]);
  useEffect(() => {
    followBubble();
  }, [
    followBubble,
    bubbleMessages.length,
    bubbleStreamText,
    bubbleStreamThinking,
    bubbleOpen,
    pendingQuestion?.id,
    collabState.messages.length,
    collabState.streamContent,
    collabState.streamThinking,
  ]);

  // Live BM25 Symbol Search when typing in folder searcher
  useEffect(() => {
    if (!folderSearch.trim()) {
      setSymbolHits([]);
      return;
    }
    const t = setTimeout(() => {
      void api
        .codeIndexSearch(folderSearch.trim(), 18)
        .then((res: { symbols: CodeSymbolDef[] }) => setSymbolHits(res.symbols || []));
    }, 150);
    return () => clearTimeout(t);
  }, [api, folderSearch]);

  const openFile = useCallback(
    async (
      absPath: string,
      relativePath: string,
      name: string,
      opts?: { line?: number; forceReload?: boolean }
    ) => {
      const curCollab = collabStateRef.current;
      const guestMode = curCollab.mode === 'joined';
      const normRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
      const targetKey = guestMode ? normRel : absPath;

      const existing = openTabsRef.current.find((t) =>
        guestMode
          ? t.relativePath.toLowerCase() === normRel.toLowerCase()
          : t.path.toLowerCase() === absPath.toLowerCase()
      );
      if (existing && !opts?.forceReload) {
        setActiveFilePath(existing.path);
        if (opts?.line) setJumpTarget({ line: opts.line, nonce: Date.now() });
        if (curCollab.mode !== 'off') {
          void api.collabSendCursor({
            fileRel: existing.relativePath,
            line: opts?.line || 1,
            col: 1,
          });
        }
        return;
      }

      let content = '';
      if (guestMode) {
        const shared = await openCollabDoc(normRel);
        if (shared.entry) {
          content = shared.entry.text.toString();
        } else {
          content = `// Unable to open remote file ${normRel}: ${shared.error || 'access denied'}`;
        }
      } else {
        const res = await api.readFile(absPath);
        content = res.ok ? res.content : `// Unable to read ${relativePath}: ${res.error}`;
      }

      if (existing) {
        setOpenTabs((prev) =>
          prev.map((t) =>
            t.path.toLowerCase() === existing.path.toLowerCase()
              ? { ...t, content, savedContent: content, diskContent: undefined }
              : t
          )
        );
        setActiveFilePath(existing.path);
      } else {
        const newTab: OpenTabFile = {
          path: targetKey,
          relativePath: normRel,
          name,
          content,
          savedContent: content,
        };
        setOpenTabs((prev) => [...prev, newTab]);
        setActiveFilePath(targetKey);
      }
      if (opts?.line) setJumpTarget({ line: opts.line, nonce: Date.now() });
      if (curCollab.mode !== 'off') {
        void api.collabSendCursor({
          fileRel: normRel,
          line: opts?.line || 1,
          col: 1,
        });
      }
    },
    [api]
  );

  // REAL-TIME MULTIPLAYER FILE SYNC (Host <-> Guest live edits & saves)
  useEffect(() => {
    const unsub = api.onCollabFileSync((ev: CollabFileSyncEvent) => {
      const normRel = ev.fileRel.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
      lastRemoteContentRef.current.set(normRel, ev.content);

      const existing = openTabsRef.current.find(
        (t) => t.relativePath.replace(/\\/g, '/').toLowerCase() === normRel
      );
      if (existing && getCollabDoc(normRel)) {
        // Live co-edited: the text arrives through the shared doc; only note a save.
        if (ev.saved) {
          setOpenTabs((prev) =>
            prev.map((t) =>
              t.relativePath.replace(/\\/g, '/').toLowerCase() === normRel && t.content === ev.content
                ? { ...t, savedContent: ev.content }
                : t
            )
          );
        }
      } else if (existing) {
        setOpenTabs((prev) =>
          prev.map((t) =>
            t.relativePath.replace(/\\/g, '/').toLowerCase() === normRel
              ? {
                  ...t,
                  content: ev.content,
                  savedContent: ev.saved ? ev.content : t.savedContent,
                }
              : t
          )
        );
      }
      if (ev.authorId !== collabStateRef.current.selfPeerId) {
        setRemoteEditNotice({
          authorName: ev.authorName,
          authorColor: ev.authorColor,
          fileRel: ev.fileRel,
        });
        if (remoteNoticeTimerRef.current) clearTimeout(remoteNoticeTimerRef.current);
        remoteNoticeTimerRef.current = setTimeout(() => setRemoteEditNotice(null), 2400);
      }
    });
    return () => unsub();
  }, [api]);

  // LIVE CO-EDITING (Yjs): every open tab in the shared workspace is bound to a shared doc, so
  // everyone's typing merges character by character instead of whole-file last-writer-wins.
  useEffect(() => {
    if (collabState.mode === 'off') {
      closeAllCollabDocs();
      boundKeysRef.current.clear();
      return;
    }
    const wanted = new Map<string, OpenTabFile>();
    for (const t of openTabs) {
      const rel = sharedRelOf(t);
      if (rel) wanted.set(rel.toLowerCase(), t);
    }
    let cancelled = false;
    for (const [key, tab] of wanted) {
      if (getCollabDoc(key)) continue;
      void openCollabDoc(sharedRelOf(tab) || key).then(({ entry }) => {
        if (!entry || cancelled) return;
        const cur = openTabsRef.current.find((t) => sharedRelOf(t)?.toLowerCase() === key);
        if (!cur) return;
        if (collabStateRef.current.mode === 'hosting' && cur.content !== cur.savedContent) {
          // Host had unsaved edits before sharing: share them rather than dropping them.
          setCollabText(entry, cur.content);
        } else if (cur.content !== entry.text.toString()) {
          const text = entry.text.toString();
          setOpenTabs((prev) => prev.map((t) => (t.path === cur.path ? { ...t, content: text } : t)));
        }
      });
    }
    // Tabs that were closed stop receiving updates
    for (const key of Array.from(boundKeysRef.current)) {
      if (!wanted.has(key)) {
        closeCollabDoc(key);
        boundKeysRef.current.delete(key);
      }
    }
    for (const key of wanted.keys()) boundKeysRef.current.add(key);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collabState.mode, openTabPathsKey]);

  // Keep background tabs' text in step with their shared docs (the visible one updates via the editor)
  useEffect(() => {
    if (collabState.mode === 'off') return;
    const pending = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      const keys = new Set(pending);
      pending.clear();
      setOpenTabs((prev) =>
        prev.map((t) => {
          const rel = sharedRelOf(t);
          if (!rel || !keys.has(rel.toLowerCase())) return t;
          const entry = getCollabDoc(rel);
          if (!entry) return t;
          const text = entry.text.toString();
          return text === t.content ? t : { ...t, content: text };
        })
      );
    };
    const offs: Array<() => void> = [];
    for (const t of openTabsRef.current) {
      const rel = sharedRelOf(t);
      const entry = rel ? getCollabDoc(rel) : undefined;
      if (!rel || !entry) continue;
      const key = rel.toLowerCase();
      const onChange = () => {
        pending.add(key);
        if (!timer) timer = setTimeout(flush, 60);
      };
      entry.text.observe(onChange);
      offs.push(() => entry.text.unobserve(onChange));
    }
    return () => {
      for (const off of offs) off();
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collabState.mode, collabEpoch, openTabPathsKey]);

  // A shared doc was saved on the host: tabs showing exactly that text are no longer unsaved
  useEffect(() => {
    const unsub = api.onCollabYSaved(({ fileRel, hash }) => {
      const key = fileRel.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
      setOpenTabs((prev) =>
        prev.map((t) => {
          if (sharedRelOf(t)?.toLowerCase() !== key) return t;
          const text = getCollabDoc(key)?.text.toString() ?? t.content;
          return hashText(text) === hash
            ? { ...t, content: text, savedContent: text, diskContent: undefined }
            : t;
        })
      );
    });
    return () => unsub();
  }, [api]);

  // FOLLOW COLLABORATOR: automatically swap file & jump to line as followed peer navigates
  const followedPeer = useMemo(
    () => (followPeerId ? collabState.peers.find((p) => p.id === followPeerId) || null : null),
    [followPeerId, collabState.peers]
  );
  useEffect(() => {
    if (!followedPeer || !followedPeer.activeFileRel) return;
    const rel = followedPeer.activeFileRel.replace(/\\/g, '/').replace(/^\/+/, '');
    const name = rel.split('/').pop() || rel;
    const ws = config?.workspacePath || '';
    const targetPath = isCollabGuest
      ? rel
      : ws
        ? `${ws.replace(/[\\/]+$/, '')}\\${rel.replace(/\//g, '\\')}`
        : rel;
    void openFile(targetPath, rel, name, { line: followedPeer.cursorLine || 1 });
  }, [
    followedPeer?.id,
    followedPeer?.activeFileRel,
    followedPeer?.cursorLine,
    config?.workspacePath,
    isCollabGuest,
    openFile,
  ]);

  // REAL-TIME LIVE FILE EDIT STREAMING + EXTERNAL HOT-RELOAD:
  // Streams Jack's edit_file / write_file changes visibly into CodeMirror with lingering green dotted
  // awareness highlights, and silently hot-reloads clean open tabs when files change on disk.
  useEffect(() => {
    const unsub = api.onLiveFileEdit((ev: LiveFileEditEvent) => {
      const lowerPath = ev.filePath.toLowerCase();
      const existing = openTabsRef.current.find((t) => t.path.toLowerCase() === lowerPath);

      if (ev.action === 'external') {
        // Skip chokidar echo while our own live-edit animation is streaming onto this file
        if (liveEditAnimRef.current?.filePath.toLowerCase() === lowerPath) return;
        if (!existing) return;
        setOpenTabs((prev) =>
          prev.map((t) => {
            if (t.path.toLowerCase() !== lowerPath) return t;
            if (t.content === ev.fullContent) {
              // Disk now matches the editor (e.g. our own save echo): just clear any conflict
              return { ...t, savedContent: ev.fullContent, diskContent: undefined };
            }
            if (t.content === t.savedContent) {
              // Clean tab: silently hot-reload (and share it when the tab is live co-edited)
              const shared =
                collabStateRef.current.mode === 'hosting' ? getCollabDoc(t.relativePath) : undefined;
              if (shared) queueMicrotask(() => setCollabText(shared, ev.fullContent));
              return { ...t, content: ev.fullContent, savedContent: ev.fullContent, diskContent: undefined };
            }
            // Dirty tab: never clobber unsaved edits, but flag the conflict so the user can choose
            if (t.savedContent === ev.fullContent) {
              return t.diskContent === undefined ? t : { ...t, diskContent: undefined };
            }
            return { ...t, diskContent: ev.fullContent };
          })
        );
        void api.getGitStatus().then(setGitStatus);
        return;
      }

      // AI live edit (`edit_file` or `write_file`): flush any prior animation cleanly
      flushLiveEditAnim(true);

      const rel = ev.relativePath || ev.filePath.split(/[/\\]/).slice(-2).join('/');
      const name = rel.split(/[/\\]/).pop() || rel;

      if (existing && collabStateRef.current.mode === 'hosting' && getCollabDoc(existing.relativePath)) {
        // Live co-edited tab: the edit was merged into the shared doc (keeping everyone's unsaved
        // typing) and arrives through it; just point at what changed.
        if (followAwarenessRef.current) {
          setActiveFilePath(existing.path);
          setJumpTarget({ line: Math.max(1, ev.startLine), nonce: Date.now() });
        }
        setLiveEditHighlight({
          filePath: existing.path,
          startLine: Math.max(1, ev.startLine),
          endLine: Math.max(1, ev.endLine),
          label: `${assistantNickRef.current || 'Otto'} edited ${rel} (L${ev.startLine}–L${ev.endLine})`,
          isAnimating: false,
        });
        return;
      }

      // Determine starting content before this edit so we stream ONLY the changed hunk live
      let beforeContent = existing ? existing.content : ev.action === 'write_file' ? ev.oldSnippet || '' : '';
      if (!existing && ev.action === 'edit_file') {
        if (ev.newSnippet && ev.fullContent.includes(ev.newSnippet)) {
          beforeContent = ev.fullContent.replace(ev.newSnippet, ev.oldSnippet || '');
        } else {
          beforeContent = ev.fullContent;
        }
      }

      // Open tab if not already open, starting at beforeContent so the edit visibly streams in
      const tabPath = existing ? existing.path : ev.filePath;
      if (!existing) {
        const newTab: OpenTabFile = {
          path: tabPath,
          relativePath: rel,
          name,
          content: beforeContent,
          savedContent: beforeContent,
        };
        setOpenTabs((prev) => [...prev, newTab]);
      }

      if (followAwarenessRef.current) {
        setActiveFilePath(tabPath);
        setJumpTarget({ line: Math.max(1, ev.startLine), nonce: Date.now() });
      }

      // Compute common prefix & suffix so unchanged lines stay rock-steady while edited text streams live
      let prefixLen = 0;
      const minLen = Math.min(beforeContent.length, ev.fullContent.length);
      while (prefixLen < minLen && beforeContent.charCodeAt(prefixLen) === ev.fullContent.charCodeAt(prefixLen)) {
        prefixLen++;
      }
      let beforeEnd = beforeContent.length;
      let afterEnd = ev.fullContent.length;
      while (
        beforeEnd > prefixLen &&
        afterEnd > prefixLen &&
        beforeContent.charCodeAt(beforeEnd - 1) === ev.fullContent.charCodeAt(afterEnd - 1)
      ) {
        beforeEnd--;
        afterEnd--;
      }

      const prefix = beforeContent.slice(0, prefixLen);
      const suffix = beforeContent.slice(beforeEnd);
      const inserted = ev.fullContent.slice(prefixLen, afterEnd);
      const nick = assistantNickRef.current || 'Otto';

      // Pure deletion or empty diff: apply immediately and highlight the edited line range
      if (inserted.length === 0) {
        setOpenTabs((prev) =>
          prev.map((t) =>
            t.path.toLowerCase() === lowerPath
              ? { ...t, content: ev.fullContent, savedContent: ev.fullContent }
              : t
          )
        );
        setLiveEditHighlight({
          filePath: tabPath,
          startLine: Math.max(1, ev.startLine),
          endLine: Math.max(1, ev.endLine),
          label: `${nick} edited ${rel} (L${ev.startLine}–L${ev.endLine})`,
          isAnimating: false,
        });
        const lingerTimer = setTimeout(() => {
          setLiveEditHighlight((cur) => (cur?.filePath.toLowerCase() === lowerPath ? null : cur));
          liveEditAnimRef.current = null;
        }, 2800);
        liveEditAnimRef.current = {
          timer: null,
          lingerTimer,
          filePath: tabPath,
          finalContent: ev.fullContent,
        };
        void api.getGitStatus().then(setGitStatus);
        if (ev.action === 'write_file') void api.listFiles(undefined, 4).then(setFiles);
        return;
      }

      // Stream the inserted/replacement text smoothly across ~22–38 frames (~650ms–1150ms)
      const totalSteps = Math.max(14, Math.min(38, Math.ceil(inserted.length / 18)));
      let step = 0;

      const timer = setInterval(() => {
        step += 1;
        const done = step >= totalSteps;
        const partialInserted = done
          ? inserted
          : inserted.slice(0, Math.max(1, Math.ceil((inserted.length * step) / totalSteps)));
        const nextDoc = done ? ev.fullContent : `${prefix}${partialInserted}${suffix}`;
        const curEndLine = Math.max(
          ev.startLine,
          ev.startLine + partialInserted.split(/\r?\n/).length - 1
        );

        setOpenTabs((prev) =>
          prev.map((t) =>
            t.path.toLowerCase() === lowerPath
              ? {
                  ...t,
                  content: nextDoc,
                  savedContent: done ? ev.fullContent : t.savedContent,
                }
              : t
          )
        );

        setLiveEditHighlight({
          filePath: tabPath,
          startLine: Math.max(1, ev.startLine),
          endLine: done ? Math.max(ev.startLine, ev.endLine) : curEndLine,
          label: done
            ? `${nick} edited ${rel} (L${ev.startLine}–L${ev.endLine})`
            : `${nick} editing ${rel} (L${ev.startLine}–L${curEndLine})`,
          isAnimating: !done,
        });

        if (done) {
          clearInterval(timer);
          void api.getGitStatus().then(setGitStatus);
          if (ev.action === 'write_file') void api.listFiles(undefined, 4).then(setFiles);
          const lingerTimer = setTimeout(() => {
            setLiveEditHighlight((cur) => (cur?.filePath.toLowerCase() === lowerPath ? null : cur));
            if (liveEditAnimRef.current?.filePath.toLowerCase() === lowerPath) {
              liveEditAnimRef.current = null;
            }
          }, 2800);
          if (liveEditAnimRef.current) {
            liveEditAnimRef.current.timer = null;
            liveEditAnimRef.current.lingerTimer = lingerTimer;
          }
        }
      }, 28);

      liveEditAnimRef.current = {
        timer,
        lingerTimer: null,
        filePath: tabPath,
        finalContent: ev.fullContent,
      };
    });

    return () => unsub();
  }, [api, flushLiveEditAnim]);

  // REAL-TIME FOLLOW OLLAMA AWARENESS:
  // Whenever Ollama reads, searches, or proposes on ANY file, automatically swap the Code Canvas
  // to follow its awareness & action space! (Edits themselves are streamed via api.onLiveFileEdit above.)
  useEffect(() => {
    if (!followAwareness || !awareness?.active || !awareness.filePath) return;
    // Let liveEditAnimRef handle active live-edit streaming without clobbering mid-animation
    if (
      awareness.action === 'editing' &&
      liveEditAnimRef.current?.filePath.toLowerCase() === awareness.filePath.toLowerCase()
    ) {
      return;
    }
    const rel =
      awareness.relativePath ||
      awareness.filePath.split(/[/\\]/).slice(-2).join('/');
    const name = rel.split(/[/\\]/).pop() || rel;
    const shouldReload = awareness.action === 'editing';

    void openFile(awareness.filePath, rel, name, {
      line: awareness.startLine,
      forceReload: shouldReload,
    });

    if (shouldReload) {
      void api.getGitStatus().then(setGitStatus);
    }
  }, [api, awareness, followAwareness, openFile]);

  // SEAMLESS CHAT -> CODE HANDOFF (from "Continue in Code →" button or agent `app_switch_mode` / `app_open_file` tool)
  useEffect(() => {
    if (!pendingCodeHandoff) return;
    const { filePath, line, summary } = pendingCodeHandoff;
    clearCodeHandoff();
    if (filePath) {
      const ws = config?.workspacePath || '';
      const absPath = /^[a-zA-Z]:[\\/]|^\//.test(filePath)
        ? filePath
        : ws
          ? `${ws.replace(/[\\/]+$/, '')}\\${filePath.replace(/^[\\/]+/, '')}`
          : filePath;
      const rel = ws && absPath.toLowerCase().startsWith(ws.toLowerCase())
        ? absPath.slice(ws.length).replace(/^[/\\]+/, '').replace(/\\/g, '/')
        : filePath.replace(/\\/g, '/');
      const name = rel.split('/').pop() || rel;
      void openFile(absPath, rel, name, { line });
    }
    if (summary) {
      setBubbleMessages((prev) => [
        ...prev,
        {
          id: `handoff-${Date.now()}`,
          role: 'assistant',
          content: `**Continued from Chat Mode:**\n\n${summary}`,
          timestamp: Date.now(),
          model: 'Chat → Code Handoff',
        },
      ]);
      setBubbleOpen(true);
    }
  }, [pendingCodeHandoff, clearCodeHandoff, config?.workspacePath, openFile]);

  const closeTab = (pathToClose: string, opts?: { force?: boolean }) => {
    const tabs = openTabsRef.current;
    const idx = tabs.findIndex((t) => t.path === pathToClose);
    if (idx < 0) return;
    const tab = tabs[idx];
    if (
      !opts?.force &&
      tab.content !== tab.savedContent &&
      !window.confirm(`"${tab.name}" has unsaved changes. Close it and discard them?`)
    ) {
      return;
    }
    const next = tabs.filter((t) => t.path !== pathToClose);
    openTabsRef.current = next;
    setOpenTabs((prev) => prev.filter((t) => t.path !== pathToClose));
    if (activeFilePathRef.current === pathToClose) {
      // Activate the neighbour (like VS Code/Zed) rather than jumping to the last tab
      const nextActive = next[Math.min(idx, next.length - 1)]?.path || '';
      activeFilePathRef.current = nextActive;
      setActiveFilePath(nextActive);
    }
  };

  /**
   * Saves a tab. `content` (from the editor's live document on Ctrl+S) wins over React state, so
   * keystrokes typed just before Ctrl+S are never dropped. Write failures keep the tab dirty and
   * surface an error instead of silently claiming success.
   */
  const handleSaveActive = async (override?: { content: string; path: string }) => {
    const tab = override
      ? openTabsRef.current.find((t) => t.path === override.path)
      : activeTab;
    if (!tab) return;
    const content = override ? override.content : tab.content;
    const markSaved = () =>
      setOpenTabs((prev) =>
        prev.map((t) =>
          t.path === tab.path ? { ...t, savedContent: content, diskContent: undefined } : t
        )
      );
    const sharedDoc = isCollabActive ? getCollabDoc(tab.relativePath) : undefined;
    if (sharedDoc) {
      if (isCollabReadOnly) return;
      // Live co-edited: the host writes the shared text (everyone's edits) to disk.
      const res = await api.collabYSave(tab.relativePath);
      if (!res.ok) {
        setSaveError(`Could not save ${tab.name}: ${res.error || 'save failed'}`);
        return;
      }
      setSaveError(null);
      const text = sharedDoc.text.toString();
      setOpenTabs((prev) =>
        prev.map((t) =>
          t.path === tab.path ? { ...t, content: text, savedContent: text, diskContent: undefined } : t
        )
      );
      if (!isCollabGuest) {
        void api.getGitStatus().then(setGitStatus);
        void rebuildCodeIndex();
        void runDiagnostics(tab.path);
      }
      return;
    }
    if (isCollabGuest) {
      if (isCollabReadOnly) return;
      if (collabEditTimerRef.current) {
        clearTimeout(collabEditTimerRef.current);
        collabEditTimerRef.current = null;
      }
      try {
        await api.collabSendFileEdit(tab.relativePath, content, true);
        markSaved();
        setSaveError(null);
      } catch (err) {
        setSaveError(`Save failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }
    let res: { ok: boolean; error?: string };
    try {
      res = await api.writeFile(tab.path, content);
    } catch (err) {
      res = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (!res.ok) {
      setSaveError(`Could not save ${tab.name}: ${res.error || 'write failed'}`);
      return;
    }
    setSaveError(null);
    markSaved();
    if (collabState.mode === 'hosting') {
      if (collabEditTimerRef.current) {
        clearTimeout(collabEditTimerRef.current);
        collabEditTimerRef.current = null;
      }
      void api.collabSendFileEdit(tab.relativePath, content, true);
    }
    void api.getGitStatus().then(setGitStatus);
    void rebuildCodeIndex();
    void runDiagnostics(tab.path);
  };

  const handleUndoLastCheckpoint = async () => {
    const latest = checkpoints.find((c) => !c.restored);
    if (!latest) return;
    const res = await restoreCheckpoint(latest.id);
    if (res.ok) {
      for (const restoredPath of res.restoredPaths) {
        const fresh = await api.readFile(restoredPath);
        if (fresh.ok) {
          setOpenTabs((prev) =>
            prev.map((t) =>
              t.path.toLowerCase() === restoredPath.toLowerCase()
                ? { ...t, content: fresh.content, savedContent: fresh.content }
                : t
            )
          );
        }
      }
      void api.getGitStatus().then(setGitStatus);
    }
  };

  const handleCaptureBubbleScreen = async () => {
    const res = await api.captureScreen();
    if (res.ok && res.image) {
      setBubbleImages((prev) => [...prev.slice(-2), res.image!]);
    }
  };

  const handleBubblePaste = (e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData.items || []);
    const imgItem = items.find((it) => it.type.startsWith('image/'));
    if (!imgItem) return;
    const file = imgItem.getAsFile();
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      if (base64) {
        setBubbleImages((prev) => [
          ...prev.slice(-2),
          {
            id: `paste-${Date.now()}`,
            name: file.name || 'pasted-image.png',
            base64,
            mimeType: file.type || 'image/png',
          },
        ]);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleAcceptPatch = async (edit: ProposedEdit) => {
    const ok = await acceptProposedEdit(edit.id);
    if (ok) {
      const fresh = await api.readFile(edit.filePath);
      if (fresh.ok) {
        setOpenTabs((prev) =>
          prev.map((t) =>
            t.path.toLowerCase() === edit.filePath.toLowerCase()
              ? { ...t, content: fresh.content, savedContent: fresh.content }
              : t
          )
        );
      }
      void api.getGitStatus().then(setGitStatus);
      // Record pair-mode diff acceptance as a verified `accepted_diff` + `user_accepted` RSI late label
      const lastAssistant = [...bubbleMessages].reverse().find((m) => m.role === 'assistant');
      void api.tracesRecordLike({
        source: 'accepted_diff',
        turnId: lastAssistant?.turnId,
        model: lastAssistant?.model || config?.activeModel,
        userPrompt: `Apply surgical edit to ${edit.relativePath}: ${edit.explanation}`,
        assistantReply: `--- target ---\n${edit.target}\n+++ replacement +++\n${edit.replacement}`,
      });
    }
  };

  const handlePlayOrStop = async () => {
    if (scriptStatus.running) {
      await api.scriptStop();
      return;
    }
    const cmd = runCommand.trim() || projectInfo?.detectedRunCommand || '';
    if (!cmd) return;
    setShowTerminal(true);
    await api.scriptStart(cmd);
  };

  /** Switching projects closes every tab: confirm first when any has unsaved edits. */
  const confirmDiscardDirtyTabs = (): boolean => {
    const dirty = openTabsRef.current.filter((t) => t.content !== t.savedContent);
    if (dirty.length === 0) return true;
    return window.confirm(
      `${dirty.length} open file(s) have unsaved changes (${dirty
        .slice(0, 3)
        .map((t) => t.name)
        .join(', ')}${dirty.length > 3 ? ', …' : ''}). Switch project and discard them?`
    );
  };

  const handlePickProject = async () => {
    await pickWorkspaceForActiveSession();
  };

  const handleSwitchRecentProject = async (folder: string) => {
    try {
      await setSessionWorkspace(folder, 'folder');
    } catch (err) {
      setSaveError(errorText(err) || `Could not open ${folder}`);
    }
  };

  /**
   * Sends a turn from the Shift+Space Chat Bubble.
   * Keeps its own persistent transcript AND automatically routes discoveries into the 4-Tier Meta-Memory DB!
   */
  // /goal in Code mode: the goal driver sends its next turn through this assistant.
  const sendBubblePromptRef = useRef<(p: string, autoContinue?: boolean) => void>(() => {});
  const streamingActiveRef = useRef(turn.active);
  streamingActiveRef.current = turn.active;
  const externalTurnActiveRef = useRef(externalTurnActive);
  externalTurnActiveRef.current = externalTurnActive;
  const bubbleBusyRef = useRef(bubbleBusy);
  bubbleBusyRef.current = bubbleBusy;
  const goalRef = useRef(goal);
  goalRef.current = goal;
  const mountedRef = useRef(true);
  const activeWsNormRef = useRef('');
  activeWsNormRef.current = dirtyKey(config?.workspacePath || '');
  const autoContinueTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const isCodeTurnBusy = bubbleBusy || externalTurnActive;
  const [bubbleBusyNotice, setBubbleBusyNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!turn.active && !isCodeTurnBusy) setBubbleBusyNotice(null);
  }, [turn.active, isCodeTurnBusy]);

  useEffect(() => {
    mountedRef.current = true;
    const onBubbleFinished = (
      wsNorm: string,
      finishedMsg: ChatMessage,
      unconsumedSteers?: string[]
    ) => {
      if (wsNorm && activeWsNormRef.current === wsNorm) {
        bubbleBusyRef.current = false;
        externalTurnActiveRef.current = false;
        setBubbleMessages((prev) =>
          prev.some((m) => m.id === finishedMsg.id) ? prev : [...prev, finishedMsg]
        );
        if (unconsumedSteers?.length) {
          const steerText = unconsumedSteers.join('\n\n');
          if (autoContinueTimerRef.current) clearTimeout(autoContinueTimerRef.current);
          autoContinueTimerRef.current = setTimeout(() => {
            autoContinueTimerRef.current = null;
            if (mountedRef.current && activeWsNormRef.current === wsNorm) {
              sendBubblePromptRef.current?.(steerText, false);
            }
          }, 0);
        }
      }
    };
    bubbleSyncListeners.add(onBubbleFinished);
    return () => {
      mountedRef.current = false;
      bubbleSyncListeners.delete(onBubbleFinished);
      if (autoContinueTimerRef.current) {
        clearTimeout(autoContinueTimerRef.current);
        autoContinueTimerRef.current = null;
      }
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);
  /** Unfinished turns continued automatically since the user's last own message. */
  const autoContinueCountRef = useRef(0);
  const bubbleStartedAtRef = useRef(Date.now());
  /** The prompt of a turn that failed, for the error's "Try again". */
  const lastBubblePromptRef = useRef<{ text: string; mode?: CodeCopilotMode; stride?: AgentStrideMode } | null>(null);
  useEffect(() => {
    registerGoalSender('code', (prompt) => sendBubblePromptRef.current(prompt));
    return () => registerGoalSender('code', null);
  }, [registerGoalSender]);
  const sendBubblePrompt = async (promptText: string, modeOverride?: CodeCopilotMode, strideOverride?: AgentStrideMode, autoContinue = false) => {
    const trimmed = promptText.trim();
    if (!trimmed) return;
    if (!autoContinue) autoContinueCountRef.current = 0;

    // Slash commands from the shared list (/btw and /spider keep their own handling below).
    const slashHit = findSlash(trimmed, 'code');
    if (slashHit && slashHit.def.name !== 'btw' && slashHit.def.name !== 'spider') {
      const sendsPrompt =
        slashHit.def.name === 'init' ||
        (['plan', 'ask', 'sprint', 'instinct'].includes(slashHit.def.name) && Boolean(slashHit.args.trim()));
      const codeBusyNow = bubbleBusyRef.current || externalTurnActiveRef.current;
      if (sendsPrompt && (streamingActiveRef.current || codeBusyNow)) {
        if (!autoContinue && !sharedPromptActive) setBubbleInput(trimmed);
        setBubbleBusyNotice(
          streamingActiveRef.current
            ? 'Chat is currently running — wait for it to finish or click Stop before running this command.'
            : 'Otto is currently busy — wait for the active turn to finish or click Stop before running this command.'
        );
        return;
      }
      setBubbleInput('');
      const note = (output?: string) => {
        const now = Date.now();
        setBubbleMessages((prev) => [
          ...prev,
          { id: `cb-slash-u-${now}`, role: 'user', content: trimmed, timestamp: now - 1 },
          ...(output
            ? [{ id: `cb-slash-${now}`, role: 'assistant' as const, content: `\`\`\`text\n${output}\n\`\`\``, timestamp: now, model: 'Slash command' }]
            : []),
        ]);
      };
      const host: SlashHost = {
        scope: 'code',
        config,
        updateConfig: (fn) => updateConfig(fn),
        sessionId: bubbleSessionId,
        messages: bubbleMessages,
        lastBudget,
        memoryState,
        checkpoints,
        newChat: () => {
          setBubbleMessages([]);
          lastBubblePromptRef.current = null;
        },
        clearChat: () => {
          setBubbleMessages([]);
          lastBubblePromptRef.current = null;
        },
        stop: abortChat,
        send: (prompt, stride) => {
          if (streamingActiveRef.current || bubbleBusyRef.current || externalTurnActiveRef.current) {
            if (!autoContinue && !sharedPromptActive) setBubbleInput(trimmed);
            setBubbleBusyNotice('Otto is currently busy — wait for the active turn to finish or click Stop first.');
            return;
          }
          void sendBubblePrompt(prompt, modeOverride, stride);
        },
        setViewMode,
        openSettings: () => openSettings(),
        restoreCheckpoint,
        goal: (cmd) => goalCommand(cmd, 'code'),
      };
      try {
        const res = await runSlash(trimmed, host);
        if (res.handled) {
          if (res.output) note(res.output);
          return;
        }
      } catch (err) {
        note(`Command failed: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
    }

    // `/spider <cmd>` -> choreograph Otto's spider companion directly inside Code Mode!
    const spiderSteps = parseSpiderSlashCommand(trimmed);
    if (spiderSteps) {
      setBubbleInput('');
      setBubbleOpen(false);
      dispatchSpiderCommand(spiderSteps, 'code');
      return;
    }

    // `/btw` or `/btw <question>` opens a split Side Chat panel cleanly!
    const btwMatch = trimmed.match(/^\/btw(?:\s+([\s\S]+))?$/i);
    if (btwMatch) {
      const sideQuestion = (btwMatch[1] || '').trim();
      if (sideQuestion && (streamingActiveRef.current || bubbleBusyRef.current || externalTurnActiveRef.current)) {
        if (!autoContinue && !sharedPromptActive) setBubbleInput(trimmed);
        setBubbleBusyNotice('Otto is currently busy — wait for the active turn to finish or click Stop before sending a /btw question.');
        return;
      }
      setBubbleOpen(false);
      await openSideChatSplit('right');
      if (sideQuestion) {
        await sendChatMessage(sideQuestion, { strideMode: 'ask' });
      }
      return;
    }

    // Tailscale Multiplayer Room routing: Team Chat OR FIFO shared Ollama GPU queue
    // (a guest's own Otto skips this and runs locally, working on the host's files)
    const ownOttoOnHost = isCollabGuest && collabInputMode === 'mine';
    if (isCollabActive && !ownOttoOnHost) {
      bubbleToEnd();
      const chatSlash = trimmed.match(/^\/chat\s+([\s\S]+)$/i);
      if (chatSlash || collabInputMode === 'chat' || !canPromptCollabOtto) {
        const msg = chatSlash ? chatSlash[1].trim() : trimmed;
        if (msg) await api.collabSendTeamChat(msg);
        return;
      }
      await api.collabSendOttoPrompt({
        prompt: trimmed,
        copilotMode: modeOverride || copilotMode,
        activeFileRel: activeTab?.relativePath,
      });
      return;
    }

    if (bubbleBusyRef.current || externalTurnActiveRef.current) {
      // Steer the running Code turn (even after switching Code -> Chat -> Code) instead of dropping the message.
      setBubbleInput('');
      const steered = await getApi().agentSteer(trimmed).catch(() => false);
      const now = Date.now();
      setBubbleMessages((prev) => [
        ...prev,
        steered
          ? { id: `cb-steer-${now}`, role: 'user', content: trimmed, timestamp: now, steer: true }
          : { id: `cb-steer-${now}`, role: 'assistant', content: 'That turn had just finished, so the message was not delivered. Send it again.', timestamp: now, model: 'Otto' },
      ]);
      return;
    }

    if (streamingActiveRef.current) {
      // Do not silently clobber an active Chat turn on the shared main-process agentRunner.
      if (!autoContinue && !sharedPromptActive) setBubbleInput(trimmed);
      setBubbleBusyNotice('Chat is currently running — wait for it to finish or click Stop before prompting in Code.');
      return;
    }

    // Reserve turn lock synchronously before any await (e.g. resolvePinnedMentions) so double-clicks cannot overlap.
    bubbleBusyRef.current = true;
    externalTurnActiveRef.current = true;
    setBubbleBusy(true);
    setExternalTurnActive(true);

    const modeToUse = modeOverride || copilotMode;

    const attachedImgs = [...bubbleImages];
    const mentions = [...bubbleMentions];
    setBubbleImages([]);
    setBubbleMentions([]);
    let mentionCtx = '';
    try {
      mentionCtx =
        mentions.length > 0
          ? await resolvePinnedMentions(mentions, config?.workspacePath || '')
          : '';
    } catch {
      mentionCtx = '';
    }
    const promptWithMentions = mentionCtx ? `${mentionCtx}\n\n${trimmed}` : trimmed;
    const userMsg: ChatMessage = {
      id: `cb-u-${Date.now()}`,
      role: 'user',
      content: trimmed,
      images: attachedImgs.length > 0 ? attachedImgs : undefined,
      timestamp: Date.now(),
    };
    const turnWsNorm = dirtyKey(config?.workspacePath || '');
    const nextHistory = [...bubbleMessages, userMsg];
    setBubbleMessages(nextHistory);
    setBubbleBusyNotice(null);
    bubbleStartedAtRef.current = Date.now();
    // Flush userMsg right away (without waiting for the 450ms debounce) so switching away mid-turn never drops it.
    if (!isCollabGuest && turnWsNorm) {
      void api
        .getIdeState()
        .then((st) => {
          if (dirtyKey(st.workspacePath || '') !== turnWsNorm) return;
          const base = Array.isArray(st.bubbleMessages) && st.bubbleMessages.length > 0 ? st.bubbleMessages : bubbleMessages;
          const merged = base.some((m) => m.id === userMsg.id) ? base : [...base, userMsg];
          return api.saveIdeState({ ...st, bubbleMessages: merged.slice(-40) });
        })
        .catch(() => {});
    }
    clearBubbleStreamBuffer();
    setBubbleStreamText('');
    setBubbleStreamThinking('');
    setBubbleStreamTools([]);
    setBubbleStreamTasks([]);
    setBubbleStreamStatus('Routing Meta-Memory & RepoMap...');

    const activeFileCtx = activeTab
      ? {
          path: activeTab.path,
          relativePath: activeTab.relativePath,
          language: detectLanguageFromPath(activeTab.path),
          content: activeTab.content,
          selection: selection || undefined,
        }
      : undefined;

    const persistDetachedReply = (
      finishedMsg: ChatMessage,
      fallbackHistory: ChatMessage[],
      unconsumedSteers?: string[]
    ) => {
      notifyBubbleMessageFinished(turnWsNorm, finishedMsg, unconsumedSteers);
      if (!isCollabGuest) {
        void api
          .getIdeState()
          .then((st) => {
            // Never overwrite a different workspace's saved IDE state if workspace changed mid-turn.
            if (dirtyKey(st.workspacePath || '') !== turnWsNorm) return;
            const base =
              Array.isArray(st.bubbleMessages) && st.bubbleMessages.length > 0
                ? [...st.bubbleMessages]
                : [...fallbackHistory];
            if (!base.some((m) => m.id === userMsg.id)) base.push(userMsg);
            const merged = base.some((m) => m.id === finishedMsg.id)
              ? base
              : [...base, finishedMsg];
            return api.saveIdeState({ ...st, bubbleMessages: merged.slice(-40) });
          })
          .catch(() => {});
      }
    };

    try {
      const reply = await api.agentSend({
        sessionId: bubbleSessionId,
        history: bubbleMessages,
        userPrompt: promptWithMentions,
        images: attachedImgs.length > 0 ? attachedImgs : undefined,
        copilotMode: modeToUse,
        strideMode: strideOverride || config?.strideMode || 'instinct',
        activeFile: activeFileCtx,
        collabRemote: ownOttoOnHost || undefined,
      });
      if (mountedRef.current && activeWsNormRef.current === turnWsNorm) {
        setBubbleMessages((prev) => (prev.some((m) => m.id === reply.id) ? prev : [...prev, reply]));
      } else {
        persistDetachedReply(reply, nextHistory, reply.unconsumedSteers);
      }
      if (mountedRef.current && activeWsNormRef.current === turnWsNorm) {
        if (reply.error) {
          lastBubblePromptRef.current = { text: trimmed, mode: modeOverride, stride: strideOverride };
        } else {
          lastBubblePromptRef.current = null;
        }
      }
      // Late steers that arrived after the final step go out as the next Code turn (matching ChatPanel).
      if (reply.unconsumedSteers?.length && mountedRef.current && activeWsNormRef.current === turnWsNorm) {
        const steerText = reply.unconsumedSteers.join('\n\n');
        if (autoContinueTimerRef.current) clearTimeout(autoContinueTimerRef.current);
        autoContinueTimerRef.current = setTimeout(() => {
          autoContinueTimerRef.current = null;
          if (mountedRef.current && activeWsNormRef.current === turnWsNorm) {
            sendBubblePromptRef.current?.(steerText, false);
          }
        }, 0);
      } else {
        const n = autoContinueCountRef.current;
        const curGoal = goalRef.current;
        if (
          mountedRef.current &&
          activeWsNormRef.current === turnWsNorm &&
          shouldAutoContinue(reply, n, Boolean(curGoal && curGoal.status === 'active' && curGoal.sessionId === bubbleSessionId))
        ) {
          autoContinueCountRef.current = n + 1;
          if (autoContinueTimerRef.current) clearTimeout(autoContinueTimerRef.current);
          autoContinueTimerRef.current = setTimeout(() => {
            autoContinueTimerRef.current = null;
            if (mountedRef.current && activeWsNormRef.current === turnWsNorm) {
              sendBubblePromptRef.current?.(CONTINUE_PROMPT, true);
            }
          }, 800);
        }
      }
      goalTurnEnded(bubbleSessionId, reply, false);

      // Intelligent Meta-Memory Routing: automatically archive meaningful coding answers into Tier-3 DB!
      if (reply.content.length > 90 && !reply.content.startsWith('**Error')) {
        void api
          .memoryAddEpisode({
            title: `${activeTab ? activeTab.name + ': ' : ''}${trimmed.slice(0, 52)}`,
            summary: reply.content.replace(/```[\s\S]*?```/g, '[code]').replace(/\s+/g, ' ').slice(0, 360),
            filesTouched: activeTab ? [activeTab.relativePath] : [],
            tags: ['code-bubble', modeToUse],
            importance: reply.toolCalls && reply.toolCalls.length > 0 ? 7 : 6,
          })
          .then(() => void refreshMemory());
      }
    } catch (err) {
      const cleanErr = errorText(err);
      const errMsg: ChatMessage = {
        id: `cb-err-${Date.now()}`,
        role: 'assistant',
        content: errorLine(cleanErr),
        error: cleanErr,
        timestamp: Date.now(),
      };
      if (mountedRef.current && activeWsNormRef.current === turnWsNorm) {
        setBubbleMessages((prev) => (prev.some((m) => m.id === errMsg.id) ? prev : [...prev, errMsg]));
        lastBubblePromptRef.current = { text: trimmed, mode: modeOverride, stride: strideOverride };
      } else {
        persistDetachedReply(errMsg, nextHistory);
      }
      goalTurnEnded(bubbleSessionId, { id: `cb-err-goal-${Date.now()}`, role: 'assistant', content: cleanErr, timestamp: Date.now() }, true);
    } finally {
      clearBubbleStreamBuffer();
      bubbleBusyRef.current = false;
      externalTurnActiveRef.current = false;
      setExternalTurnActive(false);
      if (mountedRef.current) {
        setBubbleBusy(false);
        setBubbleStreamText('');
        setBubbleStreamThinking('');
        setBubbleStreamTools([]);
        setBubbleStreamTasks([]);
        setBubbleStreamStatus('');
      }
    }
  };
  sendBubblePromptRef.current = (p: string, autoContinue?: boolean) => void sendBubblePrompt(p, undefined, undefined, autoContinue);

  // Resize a whole docked edge (its width, or its height for top/bottom).
  const startEdgeResize = (edge: DockEdge) => (e: React.MouseEvent) => {
    const column = edge === 'left' || edge === 'right';
    const invert = edge === 'right' || edge === 'bottom';
    const initial = dockRef.current.size[edge];
    startDrag(column ? 'x' : 'y', initial, invert, 0, 100000, (v) =>
      setDock((d) => ({ ...d, size: { ...d.size, [edge]: clampEdge(edge, v, { width: window.innerWidth, height: window.innerHeight }) } }))
    )(e);
  };

  // Resize two neighbouring panels on the same edge (moves their share, not the edge).
  const startSplitResize = (a: DockPanelId, b: DockPanelId, column: boolean) => (e: React.MouseEvent) => {
    const elA = document.querySelector<HTMLElement>(`[data-dock-panel="${a}"]`);
    const elB = document.querySelector<HTMLElement>(`[data-dock-panel="${b}"]`);
    if (!elA || !elB) return;
    const pa = column ? elA.getBoundingClientRect().height : elA.getBoundingClientRect().width;
    const pb = column ? elB.getBoundingClientRect().height : elB.getBoundingClientRect().width;
    const wsum = dockRef.current.weight[a] + dockRef.current.weight[b];
    const total = pa + pb;
    startDrag(column ? 'y' : 'x', pa, false, 60, Math.max(60, total - 60), (va) =>
      setDock((d) => ({ ...d, weight: { ...d.weight, [a]: (wsum * va) / total, [b]: (wsum * (total - va)) / total } }))
    )(e);
  };

  // Drag a panel by its grip to another edge (or, for Otto, the middle to float).
  const beginDockDrag = (id: DockPanelId) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, select, textarea, a, [role="tab"]')) return;
    dragCleanupRef.current?.();
    const sx = e.clientX;
    const sy = e.clientY;
    let started = false;
    let over: DockPlace | null = null;
    const onMove = (ev: PointerEvent) => {
      if (!started) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
        started = true;
        document.body.style.cursor = 'grabbing';
        document.body.style.userSelect = 'none';
      }
      const r = dockRootRef.current?.getBoundingClientRect();
      over = r ? dropTargetAt(ev.clientX, ev.clientY, r, id) : null;
      setDockDrag({ id, over });
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('blur', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      dragCleanupRef.current = null;
    };
    const onUp = () => {
      cleanup();
      if (started && over) {
        const target = over;
        setDock((d) => movePanel(d, id, target));
        if (id === 'otto') setBubbleOpen(true);
        if (id === 'terminal') setShowTerminal(true);
      }
      setDockDrag(null);
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('blur', onUp);
  };

  // Drag-resize helper for moveable dividers
  const startDrag = (
    axis: 'x' | 'y',
    initialVal: number,
    invert: boolean,
    min: number,
    max: number,
    setter: (v: number) => void
  ) => {
    return (e: React.MouseEvent) => {
      e.preventDefault();
      dragCleanupRef.current?.();
      const startPos = axis === 'x' ? e.clientX : e.clientY;
      document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize';
      document.body.style.userSelect = 'none';
      const onMove = (ev: MouseEvent) => {
        const cur = axis === 'x' ? ev.clientX : ev.clientY;
        const delta = (cur - startPos) * (invert ? -1 : 1);
        setter(Math.max(min, Math.min(max, initialVal + delta)));
      };
      const cleanup = () => {
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        window.removeEventListener('blur', onUp);
        dragCleanupRef.current = null;
      };
      const onUp = () => cleanup();
      dragCleanupRef.current = cleanup;
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      // Releasing the mouse outside the window never fires mouseup: end the drag on blur
      window.addEventListener('blur', onUp);
    };
  };

  const foundFiles = useMemo(() => findFiles(displayedFiles, folderSearch), [displayedFiles, folderSearch]);

  const renderTree = (items: FileEntry[], depth = 0): React.ReactNode =>
    items.map((item) => {
      const isOpen = expandedDirs[item.path] || Boolean(folderSearch.trim());
      const isSelected = activeFilePath === item.path;
      const isAwareFile =
        (Boolean(awareness?.active && awareness.filePath) &&
          awareness!.filePath!.toLowerCase() === item.path.toLowerCase()) ||
        (Boolean(liveEditHighlight) &&
          liveEditHighlight!.filePath.toLowerCase() === item.path.toLowerCase());
      const gitBadge = gitStatus?.files[item.relativePath];

      return (
        <div key={item.path} role="none">
          <div
            role="treeitem"
            tabIndex={0}
            aria-level={depth + 1}
            aria-selected={isSelected}
            aria-expanded={item.isDirectory ? isOpen : undefined}
            onContextMenu={(e) => {
              if (isCollabGuest) return;
              e.preventDefault();
              e.stopPropagation();
              setTreeMenu({ x: e.clientX, y: e.clientY, entry: item });
            }}
            onClick={() => {
              if (item.isDirectory) {
                setExpandedDirs((prev) => ({ ...prev, [item.path]: !prev[item.path] }));
              } else {
                void openFile(item.path, item.relativePath, item.name);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.currentTarget.click();
              } else if (item.isDirectory && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
                e.preventDefault();
                const open = e.key === 'ArrowRight';
                setExpandedDirs((prev) => ({ ...prev, [item.path]: open }));
              } else if ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu') {
                if (isCollabGuest) return;
                e.preventDefault();
                const r = e.currentTarget.getBoundingClientRect();
                setTreeMenu({ x: r.left + 24, y: r.bottom, entry: item });
              }
            }}
            style={{ paddingLeft: `${depth * 13 + 8}px` }}
            className={`group flex items-center justify-between gap-1.5 py-1 pr-2 rounded-md cursor-pointer text-xs transition outline-none focus-visible:ring-1 focus-visible:ring-cyan-500/70 ${
              isAwareFile
                ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/40 font-medium'
                : isSelected
                  ? 'bg-cyan-500/18 text-white font-medium'
                  : 'text-slate-300 hover:bg-slate-800/70'
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              {item.isDirectory ? (
                <>
                  {isOpen ? (
                    <ChevronDown className="w-3 h-3 text-slate-500 shrink-0" />
                  ) : (
                    <ChevronRight className="w-3 h-3 text-slate-500 shrink-0" />
                  )}
                  {isOpen ? (
                    <FolderOpen className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  ) : (
                    <Folder className="w-3.5 h-3.5 text-sky-400/80 shrink-0" />
                  )}
                </>
              ) : (
                <>
                  <span className="w-3 shrink-0 flex items-center justify-center">
                    {isAwareFile && (
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                    )}
                  </span>
                  <FileCode2 className={`w-3.5 h-3.5 shrink-0 ${getFileColorClass(item.name)}`} />
                </>
              )}
              <span className="truncate">{item.name}</span>
            </div>

            {gitBadge && (
              <span
                className={`text-[10px] font-mono font-semibold shrink-0 ${
                  gitBadge.includes('?')
                    ? 'text-emerald-400'
                    : gitBadge.includes('D')
                      ? 'text-rose-400'
                      : 'text-amber-300'
                }`}
              >
                {gitBadge === '??' ? 'U' : gitBadge}
              </span>
            )}
          </div>
          {item.isDirectory && isOpen && item.children && renderTree(item.children, depth + 1)}
        </div>
      );
    });

  // Memoized tree: the IDE re-renders on every keystroke (tab content), which used to rebuild the
  // entire file tree each time. Only rebuild when something the tree shows actually changes.
  const awarenessTreePath = awareness?.active ? awareness.filePath || '' : '';
  const liveEditTreePath = liveEditHighlight?.filePath || '';
  const fileTreeNodes = useMemo(
    () => (foundFiles.tree.length > 0 ? renderTree(foundFiles.tree) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      foundFiles,
      expandedDirs,
      folderSearch,
      activeFilePath,
      awarenessTreePath,
      liveEditTreePath,
      gitStatus,
      isCollabGuest,
      openFile,
    ]
  );

  // Active awareness lines for the currently visible file in CodeMirror
  const activeAwarenessLines = useMemo(() => {
    if (!activeTab) return null;
    if (
      liveEditHighlight &&
      liveEditHighlight.filePath.toLowerCase() === activeTab.path.toLowerCase()
    ) {
      return {
        startLine: liveEditHighlight.startLine,
        endLine: liveEditHighlight.endLine,
      };
    }
    if (!awareness?.active) return null;
    if (
      awareness.filePath &&
      awareness.filePath.toLowerCase() === activeTab.path.toLowerCase() &&
      awareness.startLine
    ) {
      return {
        startLine: awareness.startLine,
        endLine: awareness.endLine || awareness.startLine + 24,
      };
    }
    return null;
  }, [awareness, liveEditHighlight, activeTab]);

  const showMagmaThinking = Boolean(
    (isCodeTurnBusy && bubbleStreamThinking && !bubbleStreamText) ||
      (awareness?.active && awareness.action === 'thinking')
  );
  const showGreenGlimmer = Boolean(!showMagmaThinking && (awareness?.active || liveEditHighlight));
  const beaconLabel =
    liveEditHighlight?.label ||
    (awareness?.active ? awareness.label : showMagmaThinking ? `${assistantNick} thinking...` : '');

  const budgetPct = lastBudget
    ? Math.min(100, Math.round((lastBudget.total / Math.max(1, lastBudget.maxBudget)) * 100))
    : 0;


  // ---- Dockable panels ----
  const ottoDocked = dock.place.otto !== 'float';
  const explorerBody = (
    <>
      <div
        onPointerDown={beginDockDrag('explorer')}
        title="Drag to an edge to move the Explorer"
        className="h-5 shrink-0 px-2 flex items-center gap-1 text-[10px] uppercase tracking-wider text-zinc-500 bg-[#0b101a] border-b border-slate-800/80 cursor-grab select-none"
      >
        <GripVertical className="w-3 h-3" />
        Explorer
      </div>
        <div className="p-2.5 border-b border-slate-800/80 bg-[#0f1523] space-y-2 shrink-0">
          {isCollabGuest ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                  Remote Workspace
                </span>
                <button
                  onClick={() => setCollabModalOpen(true)}
                  className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/35 transition"
                >
                  {collabState.peers.length} live
                </button>
              </div>
              <div className="flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#161922] border border-emerald-500/30 text-xs text-zinc-100">
                <span className="flex items-center gap-1.5 min-w-0">
                  <FolderOpen className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="truncate font-medium">
                    {collabState.workspaceName || collabState.roomName}
                  </span>
                </span>
                <span className="text-[10px] font-mono text-zinc-400 capitalize shrink-0">
                  {collabState.selfRole}
                </span>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Select Your Project
                </span>
                {gitStatus?.isRepo && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-emerald-300 border border-slate-700">
                    <GitBranch className="w-2.5 h-2.5" />
                    {gitStatus.branch}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => void handlePickProject()}
                  className="flex-1 min-w-0 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#161922] hover:bg-zinc-800 border border-zinc-800 text-zinc-200 text-xs font-medium transition"
                  title={config?.workspacePath}
                >
                  <FolderOpen className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                  <span className="truncate">{projectInfo?.name || 'Choose Project...'}</span>
                </button>
                <button
                  onClick={() => {
                    void loadWorkspaceData();
                    void rebuildCodeIndex();
                    void rebuildGraph();
                  }}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition shrink-0"
                  title="Refresh tree, PageRank RepoMap & Graphify"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>

              {projectInfo && projectInfo.recentProjects.length > 1 && (
                <select
                  aria-label="Project folder"
                  value={config?.workspacePath || ''}
                  onChange={(e) => {
                    if (e.target.value) void handleSwitchRecentProject(e.target.value);
                  }}
                  className="w-full px-2 py-1 rounded-md bg-[#090d16] border border-slate-800 text-[11px] text-slate-300 truncate focus:outline-none focus:border-sky-500"
                >
                  {projectInfo.recentProjects.map((p) => (
                    <option key={p} value={p}>
                      Recent: {p.split(/[/\\]/).pop()} ({p})
                    </option>
                  ))}
                </select>
              )}
            </>
          )}

          {/* Folder Searcher Input Box right above File Tree */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              aria-label="Search folders, files and symbols"
              value={folderSearch}
              onChange={(e) => setFolderSearch(e.target.value)}
              placeholder="Search folders, files, symbols..."
              className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-[#080c14] border border-slate-800 focus:border-cyan-500/70 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
            {folderSearch && (
              <button
                onClick={() => setFolderSearch('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Explorer / Graphify / RepoMap / Git Switch */}
          <div className="grid grid-cols-4 gap-0.5 bg-[#080b12] p-0.5 rounded-lg border border-slate-800/80 text-[10px]">
            <button
              onClick={() => setLeftTab('files')}
              className={`py-1 rounded-md font-medium flex items-center justify-center gap-1 transition ${
                leftTab === 'files'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-200'
              }`}
            >
              <Folder className="w-3 h-3" />
              Files
            </button>
            <button
              onClick={() => setLeftTab('graphify')}
              className={`py-1 rounded-md font-medium flex items-center justify-center gap-1 transition ${
                leftTab === 'graphify'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-200'
              }`}
            >
              <Network className="w-3 h-3" />
              Graph
            </button>
            <button
              onClick={() => setLeftTab('symbols')}
              className={`py-1 rounded-md font-medium flex items-center justify-center gap-1 transition ${
                leftTab === 'symbols'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-200'
              }`}
            >
              <Layers className="w-3 h-3" />
              Map
            </button>
            <button
              onClick={() => {
                setLeftTab('git');
                void api.getGitStatus().then(setGitStatus);
              }}
              className={`py-1 rounded-md font-medium flex items-center justify-center gap-1 transition ${
                leftTab === 'git'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-200'
              }`}
            >
              <GitBranch className="w-3 h-3" />
              Git{gitStatus && gitStatus.changedCount > 0 ? ` (${gitStatus.changedCount})` : ''}
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {leftTab === 'files' ? (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              {!isCollabGuest && (
                <div className="px-2 py-1 border-b border-zinc-800/70 flex items-center justify-between text-[10px] text-zinc-500 shrink-0">
                  <span>Right-click for actions</span>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => {
                        setTreeAction({ mode: 'newFile', basePath: config?.workspacePath || '', initialValue: '' });
                        setTreeActionValue('');
                      }}
                      className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 transition"
                      title="New File in workspace"
                    >
                      <FilePlus className="w-3 h-3" />
                    </button>
                    <button
                      onClick={() => {
                        setTreeAction({ mode: 'newFolder', basePath: config?.workspacePath || '', initialValue: '' });
                        setTreeActionValue('');
                      }}
                      className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 transition"
                      title="New Folder in workspace"
                    >
                      <FolderPlus className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              )}
              {treeAction && !isCollabGuest && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitTreeAction();
                  }}
                  className="p-1.5 border-b border-zinc-800 bg-[#0a0e16] flex items-center gap-1 shrink-0"
                >
                  <input
                    aria-label={treeAction.mode === 'newFile' ? 'New file' : treeAction.mode === 'newFolder' ? 'New folder' : 'New name'}
                    autoFocus
                    value={treeActionValue}
                    onChange={(e) => setTreeActionValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setTreeAction(null);
                    }}
                    placeholder={
                      treeAction.mode === 'newFile'
                        ? 'path/newFile.ts'
                        : treeAction.mode === 'newFolder'
                          ? 'folder-name'
                          : 'New name...'
                    }
                    className="flex-1 min-w-0 px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-xs text-zinc-100 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="px-2 py-1 rounded bg-zinc-200 text-zinc-950 text-[10px] font-medium"
                  >
                    OK
                  </button>
                </form>
              )}
              <div className="flex-1 min-h-0 overflow-y-auto p-1.5">
                {displayedFiles.length === 0 ? (
                  <div className="text-xs text-slate-500 text-center py-8 px-3">
                    {isCollabGuest
                      ? 'Syncing files from Host workspace...'
                      : config?.workspacePath
                        ? 'This folder is empty. Ask Otto to build something here, or create a file with the buttons above.'
                        : 'Select a project folder above to browse files and index into RepoMap & Graphify.'}
                  </div>
                ) : (
                  <>
                    <div role="tree" aria-label="Workspace files">
                      {fileTreeNodes}
                    </div>
                    <FileMatchNote query={folderSearch} found={foundFiles} onClear={() => setFolderSearch('')} />
                  </>
                )}
              </div>
            </div>
          ) : leftTab === 'graphify' ? (
            <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
              <GraphifyPanel />
            </div>
          ) : leftTab === 'git' ? (
            <GitSidebarView
              gitStatus={gitStatus}
              setGitStatus={setGitStatus}
              gitBusy={gitBusy}
              setGitBusy={setGitBusy}
              commitMessage={commitMessage}
              setCommitMessage={setCommitMessage}
              gitNotice={gitNotice}
              setGitNotice={setGitNotice}
              selectedDiffFile={selectedDiffFile}
              setSelectedDiffFile={setSelectedDiffFile}
              selectedDiffText={selectedDiffText}
              setSelectedDiffText={setSelectedDiffText}
              workspacePath={config?.workspacePath}
              onOpenFile={(abs, rel, name) => void openFile(abs, rel, name)}
            />
          ) : (
            <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-2 text-xs">
              {folderSearch.trim() && symbolHits.length > 0 ? (
                <>
                  <div className="text-[10px] uppercase tracking-wider text-cyan-400 px-1">
                    Matching Symbols ({symbolHits.length})
                  </div>
                  {symbolHits.map((sym, i) => (
                    <button
                      key={`${sym.file}:${sym.line}:${i}`}
                      onClick={() => {
                        const abs = `${config?.workspacePath}\\${sym.file.replace(/\//g, '\\')}`;
                        void openFile(abs, sym.file, sym.file.split('/').pop() || sym.file, {
                          line: sym.line,
                        });
                      }}
                      className="w-full text-left p-2 rounded-lg bg-[#111726] hover:bg-slate-800 border border-slate-800/80 transition"
                    >
                      <div className="font-mono text-cyan-300 truncate">{sym.name}</div>
                      <div className="text-[10px] text-slate-400 font-mono truncate">
                        {sym.file}:{sym.line} • {sym.kind}
                      </div>
                    </button>
                  ))}
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between px-1">
                    <span className="text-[10px] uppercase tracking-wider text-slate-400">
                      PageRank Key Files ({repoStats?.totalSymbols || 0} syms)
                    </span>
                    <button
                      onClick={() => setMemoryDrawerOpen(true)}
                      className="text-[10px] text-cyan-400 hover:underline"
                    >
                      Inspect Map
                    </button>
                  </div>
                  {(repoStats?.topRankedFiles || []).map((rf) => (
                    <button
                      key={rf.path}
                      onClick={() => {
                        const abs = `${config?.workspacePath}\\${rf.path.replace(/\//g, '\\')}`;
                        void openFile(abs, rf.path, rf.path.split('/').pop() || rf.path);
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg bg-[#111726] hover:bg-slate-800 border border-slate-800/70 flex items-center justify-between gap-2 transition"
                    >
                      <span className="font-mono text-[11px] text-slate-200 truncate">
                        {rf.path}
                      </span>
                      <span className="text-[10px] font-mono text-cyan-400 shrink-0">
                        {rf.symbolCount}s
                      </span>
                    </button>
                  ))}
                </>
              )}
            </div>
          )}
        </div>
    </>
  );
  const terminalBody = (
    <>
              <div onPointerDown={beginDockDrag('terminal')} title="Drag to an edge to move the terminal" className="h-7 shrink-0 px-2.5 bg-[#0d1016] border-b border-zinc-800/80 flex items-center justify-between text-[11px] cursor-grab">
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setBottomTab('terminal')}
                    className={`px-2 py-0.5 rounded font-medium flex items-center gap-1 transition ${
                      bottomTab === 'terminal'
                        ? 'bg-zinc-800 text-zinc-100'
                        : 'text-zinc-500 hover:text-zinc-200'
                    }`}
                  >
                    <TerminalIcon className="w-3 h-3" />
                    Terminal
                  </button>
                  <button
                    onClick={() => setBottomTab('problems')}
                    className={`px-2 py-0.5 rounded font-medium flex items-center gap-1 transition ${
                      bottomTab === 'problems'
                        ? 'bg-zinc-800 text-zinc-100'
                        : 'text-zinc-500 hover:text-zinc-200'
                    }`}
                  >
                    <AlertTriangle
                      className={`w-3 h-3 ${diagnostics.length > 0 ? 'text-amber-400' : 'text-zinc-500'}`}
                    />
                    Problems ({diagnostics.length})
                  </button>
                </div>
                {bottomTab === 'problems' && (
                  <button
                    onClick={async () => {
                      setCheckingDiags(true);
                      try {
                        await runDiagnostics(activeTab?.path);
                      } finally {
                        setCheckingDiags(false);
                      }
                    }}
                    disabled={checkingDiags}
                    className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[10px] flex items-center gap-1"
                  >
                    {checkingDiags ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3 h-3" />
                    )}
                    Run Typecheck
                  </button>
                )}
              </div>

              {bottomTab === 'terminal' ? (
                <ShellPanel />
              ) : (
                <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1 text-xs font-mono">
                  {diagnostics.length === 0 ? (
                    <div className="text-zinc-500 font-sans text-xs py-4 text-center">
                      No compiler problems detected. Click &quot;Run Typecheck&quot; or press Ctrl+S to check.
                    </div>
                  ) : (
                    diagnostics.map((d) => (
                      <div
                        key={d.id}
                        onClick={() =>
                          void openFile(
                            d.filePath,
                            d.relativePath,
                            d.relativePath.split('/').pop() || d.relativePath,
                            { line: d.line }
                          )
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-[#11141c] hover:bg-zinc-800/80 border border-zinc-800/80 flex items-center justify-between gap-2 cursor-pointer transition"
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          <span
                            className={`text-[10px] uppercase font-semibold shrink-0 ${
                              d.severity === 'error' ? 'text-rose-400' : 'text-amber-300'
                            }`}
                          >
                            {d.code || d.severity}
                          </span>
                          <span className="text-zinc-200 truncate">{d.message}</span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-[10px] text-zinc-500">
                            {d.relativePath}:{d.line}
                          </span>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setCopilotMode('pair');
                              setBubbleOpen(true);
                              void sendBubblePrompt(
                                `Fix this ${d.source} ${d.severity} in ${d.relativePath} at line ${d.line}: "${d.message}". Inspect the lines and propose a surgical diff via propose_edit.`,
                                'pair'
                              );
                            }}
                            className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-sans text-[10px]"
                          >
                            Ask {assistantNick}
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
    </>
  );
  const ottoBody = (
            <div
              className={`${ottoDocked ? 'h-full w-full min-h-0 bg-[var(--sa-panel)]' : 'absolute bottom-8 right-4 z-40 w-[440px] max-w-[calc(100%-2rem)] max-h-[calc(100%-3.5rem)] rounded-2xl bg-[var(--sa-panel)]/96 backdrop-blur-2xl shadow-2xl shadow-black/75'} flex flex-col overflow-x-hidden overflow-y-auto ${
                showMagmaThinking
                  ? 'thinking-magma-aura'
                  : isCodeTurnBusy
                    ? 'action-emerald-aura'
                    : 'border border-[var(--sa-border-strong)]'
              }`}
            >
              {/* Bubble Header with Live 8-Legged OmniMech */}
              <div onPointerDown={beginDockDrag('otto')} title="Drag to an edge to dock Otto, or to the middle to float it" className="sticky top-0 z-10 px-3 py-1.5 border-b border-[var(--sa-border)] bg-[var(--sa-surface)] flex items-center justify-between gap-2 shrink-0 cursor-grab">
                <div className="flex items-center gap-2 min-w-0">
                  <MascotMark
                    state={
                      pendingQuestion
                        ? 'asking'
                        : showMagmaThinking
                          ? 'thinking'
                          : isCodeTurnBusy || awareness?.active
                            ? 'working'
                            : 'idle'
                    }
                    size={26}
                    animate
                  />
                  {editingName ? (
                    <input
                      aria-label="Assistant name"
                      autoFocus
                      value={nameDraft}
                      onChange={(e) => setNameDraft(e.target.value)}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) commitRename();
                        if (e.key === 'Escape') setEditingName(false);
                      }}
                      placeholder="Otto"
                      className="w-40 px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-600 text-xs text-white focus:outline-none"
                    />
                  ) : (
                    <span
                      onDoubleClick={beginRename}
                      title="Double-click to rename (or ask the model to rename itself)"
                      className="text-xs font-medium text-zinc-100 truncate cursor-text hover:underline decoration-dotted underline-offset-2"
                    >
                      {assistantFullLabel}
                    </span>
                  )}
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-400 border border-zinc-800">
                    {isCollabActive ? `Collab · ${collabState.peers.length}` : 'Meta-Memory'}
                  </span>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => setMemoryDrawerOpen(true)}
                    className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 transition"
                    title="Inspect 4-Tier Meta-Memory DB & RepoMap"
                  >
                    <Brain className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => setBubbleOpen(false)}
                    className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-white transition"
                    title="Minimize Bubble & keep coding (Shift+Space or Esc — transcript & memory preserved)"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Compact Mode + Model + Context Bar */}
              <div className="px-3 py-2 border-b border-slate-800/80 bg-[#0f1626]/90 space-y-1.5 shrink-0">
                <div className="flex items-center gap-1">
                  {(['guide', 'pair', 'agent'] as CodeCopilotMode[]).map((m) => {
                    const meta = MODE_META[m];
                    const active = copilotMode === m;
                    return (
                      <button
                        key={m}
                        onClick={() => setCopilotMode(m)}
                        title={meta.desc}
                        className={`flex-1 py-1 px-1.5 rounded-lg border text-[11px] font-medium flex items-center justify-center gap-1 transition ${
                          active
                            ? meta.activeCls
                            : 'bg-[#090d16] border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {meta.icon}
                        {meta.label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-1.5">
                  <Cpu className="w-3 h-3 text-violet-400 shrink-0" />
                  <select
                    aria-label="Model"
                    value={
                      ollamaStatus.installedModels.find(
                        (m) =>
                          (m.name.includes(':') ? m.name : `${m.name}:latest`).toLowerCase() ===
                          ((config?.activeModel || '').includes(':')
                            ? (config?.activeModel || '')
                            : `${config?.activeModel || ''}:latest`
                          ).toLowerCase()
                      )?.name ||
                      config?.activeModel ||
                      'qwen3.5:9b'
                    }
                    onChange={(e) =>
                      void updateConfig((c) => ({ ...c, activeModel: e.target.value }))
                    }
                    className="flex-1 min-w-0 bg-[#080c14] border border-slate-800 rounded-md px-1.5 py-0.5 text-[11px] font-mono text-slate-200 focus:outline-none focus:border-violet-500"
                  >
                    {!ollamaStatus.installedModels.some(
                      (m) =>
                        (m.name.includes(':') ? m.name : `${m.name}:latest`).toLowerCase() ===
                        ((config?.activeModel || '').includes(':')
                          ? (config?.activeModel || '')
                          : `${config?.activeModel || ''}:latest`
                        ).toLowerCase()
                    ) && (
                      <option value={config?.activeModel || 'qwen3.5:9b'}>
                        {config?.activeModel || 'qwen3.5:9b'}
                        {ollamaStatus?.online === true ? ' (not installed)' : ''}
                      </option>
                    )}
                    {ollamaStatus.installedModels.map((m) => (
                      <option key={m.name} value={m.name}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Context size"
                    value={config?.numCtx || 8192}
                    onChange={(e) =>
                      void updateConfig((c) => ({ ...c, numCtx: Number(e.target.value) }))
                    }
                    className="bg-[#080c14] border border-slate-800 rounded-md px-1.5 py-0.5 text-[11px] font-mono text-cyan-300 focus:outline-none"
                    title="Swap Ollama context window (num_ctx)"
                  >
                    <option value={2048}>2K</option>
                    <option value={4096}>4K</option>
                    <option value={8192}>8K</option>
                    <option value={12288}>12K</option>
                    <option value={16384}>16K</option>
                    <option value={32768}>32K</option>
                    <option value={65536}>64K</option>
                    <option value={131072}>128K</option>
                  </select>
                  <button
                    onClick={() =>
                      void updateConfig((c) => ({ ...c, enableThinking: !c.enableThinking }))
                    }
                    className={`px-1.5 py-0.5 rounded-md border text-[10px] font-medium transition shrink-0 ${
                      config?.enableThinking
                        ? 'bg-zinc-200 border-zinc-200 text-zinc-950'
                        : 'bg-[#080c14] border-slate-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                    title="Toggle thinking mode on Qwen 3.5 / DeepSeek (OFF = fast direct answers)"
                  >
                    Think
                  </button>
                  <button
                    onClick={() => setMemoryDrawerOpen(true)}
                    className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-400 hover:text-cyan-300 shrink-0"
                    title="Last turn token budget"
                  >
                    {budgetPct}% ctx
                  </button>
                </div>
              </div>

              <OllamaOfflineBar />

              {/* Shared GPU Prompt Queue Status Banner (Multiplayer) */}
              {isCollabActive && (collabState.activePrompt || collabState.promptQueue.length > 0) && (
                <div className="px-3 py-1.5 bg-emerald-950/35 border-b border-emerald-500/25 flex items-center justify-between gap-2 text-[10px] shrink-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Loader2 className="w-3 h-3 text-emerald-400 animate-spin shrink-0" />
                    <span className="text-emerald-200 truncate">
                      {collabState.activePrompt
                        ? `${collabState.activePrompt.authorName} is prompting ${assistantNick}...`
                        : 'Preparing next queued prompt...'}
                    </span>
                  </div>
                  {collabState.promptQueue.length > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-200 font-mono shrink-0">
                      +{collabState.promptQueue.length} queued
                    </span>
                  )}
                </div>
              )}

              {bubbleBusyNotice && (
                <div
                  role="status"
                  className="px-3 py-1.5 bg-amber-500/12 border-b border-amber-500/30 flex items-center justify-between gap-2 text-[11px] text-amber-200 shrink-0"
                >
                  <span className="min-w-0 break-words">{bubbleBusyNotice}</span>
                  <button
                    type="button"
                    onClick={() => setBubbleBusyNotice(null)}
                    className="p-0.5 rounded hover:bg-amber-500/20 text-amber-300 shrink-0"
                    aria-label="Dismiss busy notice"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}

              {/* Dedicated Persistent Bubble Transcript (Local OR Shared Multiplayer Room) */}
              <div
                ref={attachBubbleFeed}
                onScroll={bubbleMoved}
                className={`flex-1 ${ottoDocked ? 'min-h-0' : 'min-h-[160px] max-h-[340px]'} overflow-y-auto p-3 space-y-2.5 select-text`}
              >
                {collabRouting ? (
                  <>
                    {collabState.messages.length === 0 && !collabState.activePrompt ? (
                      <div className="space-y-2 py-2 text-center">
                        <p className="text-[11px] text-slate-400 leading-relaxed">
                          Connected to <span className="text-emerald-300 font-medium">{collabState.roomName}</span>. Use{' '}
                          <span className="text-zinc-200 font-medium">Prompt Otto</span> to co-prompt Host&apos;s Ollama GPU (FIFO queue) or{' '}
                          <span className="text-sky-300 font-medium">Team Chat</span> to talk with teammates.
                        </p>
                      </div>
                    ) : (
                      collabState.messages.map((entry) => {
                        if (entry.kind === 'system') {
                          return (
                            <div
                              key={entry.id}
                              className="text-center text-[10px] text-zinc-500 font-mono py-0.5"
                            >
                              {entry.content}
                            </div>
                          );
                        }
                        if (entry.kind === 'team_chat') {
                          const isMe = entry.authorId === collabState.selfPeerId;
                          return (
                            <div
                              key={entry.id}
                              className={`rounded-xl px-2.5 py-2 text-xs space-y-0.5 border ${
                                isMe
                                  ? 'bg-sky-500/15 border-sky-500/30 text-sky-50 ml-6'
                                  : 'bg-[#121928] border-slate-800 text-slate-200 mr-4'
                              }`}
                            >
                              <div className="flex items-center gap-1.5 text-[10px]">
                                <span
                                  className="w-2 h-2 rounded-full shrink-0"
                                  style={{ backgroundColor: entry.authorColor }}
                                />
                                <span className="font-semibold text-zinc-200">{entry.authorName}</span>
                                <span className="text-zinc-500">team</span>
                              </div>
                              <div className="whitespace-pre-wrap leading-relaxed">{entry.content}</div>
                            </div>
                          );
                        }
                        if (entry.kind === 'otto_prompt') {
                          return (
                            <div
                              key={entry.id}
                              className="rounded-xl px-2.5 py-2 text-xs space-y-1 bg-emerald-600/20 border border-emerald-500/35 text-emerald-50 ml-4"
                            >
                              <div className="flex items-center gap-1.5 text-[10px]">
                                <span
                                  className="w-2 h-2 rounded-full shrink-0"
                                  style={{ backgroundColor: entry.authorColor }}
                                />
                                <span className="font-semibold text-emerald-200">
                                  {entry.authorName} → {assistantNick}
                                </span>
                              </div>
                              <div className="whitespace-pre-wrap leading-relaxed">{entry.content}</div>
                            </div>
                          );
                        }
                        return (
                          <div
                            key={entry.id}
                            className="rounded-xl p-2.5 text-xs space-y-1.5 bg-[#131b2c] border border-slate-800 text-slate-200"
                          >
                            <div className="flex items-center justify-between text-[10px] text-zinc-400">
                              <span className="font-semibold text-emerald-300">{entry.authorName}</span>
                              {entry.model && <span className="font-mono text-zinc-500">{entry.model}</span>}
                            </div>
                            <div
                              className="md-body text-xs"
                              dangerouslySetInnerHTML={{
                                __html: renderSafeMarkdown(entry.content || ''),
                              }}
                            />
                          </div>
                        );
                      })
                    )}

                    {(collabState.activePrompt || collabState.streamContent || collabState.streamThinking) && (
                      <div
                        className={`rounded-xl p-2.5 space-y-1.5 text-xs ${
                          collabState.streamThinking && !collabState.streamContent
                            ? 'thinking-magma-aura bg-[#180b07]'
                            : 'action-emerald-aura bg-[#0b1915]'
                        }`}
                      >
                        <div className="flex items-center gap-2 text-[11px]">
                          <MascotMark
                            state={
                              collabState.streamThinking && !collabState.streamContent
                                ? 'thinking'
                                : 'working'
                            }
                            size={24}
                            animate
                          />
                          <span
                            className={
                              collabState.streamThinking && !collabState.streamContent
                                ? 'text-glimmer-magma font-medium'
                                : 'text-glimmer-active font-medium'
                            }
                          >
                            {collabState.streamStatus ||
                              (collabState.activePrompt
                                ? `Answering ${collabState.activePrompt.authorName}...`
                                : 'Working...')}
                          </span>
                        </div>
                        {collabState.streamThinking && (
                          <div className="rounded-lg bg-black/40 border border-orange-500/25 p-2 text-[10px] font-mono text-orange-100/85 whitespace-pre-wrap max-h-28 overflow-y-auto">
                            {collabState.streamThinking}
                          </div>
                        )}
                        {collabState.streamContent && (
                          <div
                            className="md-body text-xs"
                            dangerouslySetInnerHTML={{
                              __html: renderSafeMarkdown(collabState.streamContent, { cache: false }),
                            }}
                          />
                        )}
                      </div>
                    )}

                    {pendingQuestion && (
                      <AskUserQuestionCard
                        compact
                        question={pendingQuestion}
                        onRespond={(r) => void resolveQuestion(r)}
                      />
                    )}
                  </>
                ) : bubbleMessages.length === 0 && !isCodeTurnBusy ? (
                  <div className="space-y-2 py-1">
                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      <span className="text-emerald-300 font-medium">
                        {MODE_META[copilotMode].label}:
                      </span>{' '}
                      {MODE_META[copilotMode].desc}. Close anytime with{' '}
                      <kbd className="px-1 rounded bg-slate-800 text-emerald-300 font-mono text-[10px]">
                        Shift+Space
                      </kbd>{' '}
                      or <kbd className="px-1 rounded bg-slate-800 text-slate-300 font-mono text-[10px]">Esc</kbd> — every insight routes to your Meta-Memory DB.
                    </p>
                    <div className="grid grid-cols-1 gap-1">
                      {[
                        activeTab
                          ? `Walk me through ${activeTab.name} and trace what calls it.`
                          : 'Tour this repo using RepoMap and open the main entry file.',
                        'Review my current git diff and spot subtle bugs.',
                        'Find where the main state or configuration is managed.',
                      ].map((q) => (
                        <button
                          key={q}
                          onClick={() => void sendBubblePrompt(q)}
                          className="text-left px-2.5 py-1.5 rounded-lg bg-[#131c2e] hover:bg-[#1a263f] border border-slate-800 text-[11px] text-slate-300 transition"
                        >
                          {q}
                        </button>
                      ))}
                    </div>
                    {pendingQuestion && (
                      <AskUserQuestionCard
                        compact
                        question={pendingQuestion}
                        onRespond={(r) => void resolveQuestion(r)}
                      />
                    )}
                  </div>
                ) : (
                  <>
                    {bubbleMessages.map((m, mi) => (
                      <div
                        key={m.id}
                        className={`rounded-xl p-2.5 text-xs space-y-1.5 ${
                          m.role === 'user'
                            ? 'bg-emerald-600/25 border border-emerald-500/35 text-emerald-50 ml-5'
                            : 'bg-[#131b2c] border border-slate-800 text-slate-200'
                        }`}
                      >
                        {m.role === 'assistant' && m.tasks && m.tasks.length > 0 && <TaskList tasks={m.tasks} live={false} />}
                        {m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0 && (
                          <div className="flex flex-wrap gap-1 pb-1 border-b border-slate-800/80">
                            {m.toolCalls.map((tc) => (
                              <span
                                key={tc.id}
                                className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/40 border border-slate-800 text-emerald-300"
                              >
                                {tc.status === 'completed' ? (
                                  <CheckCircle2 className="w-2.5 h-2.5 text-emerald-400" />
                                ) : (
                                  <XCircle className="w-2.5 h-2.5 text-rose-400" />
                                )}
                                {tc.name}
                              </span>
                            ))}
                          </div>
                        )}
                        {m.role === 'user' ? (
                          <div className="whitespace-pre-wrap leading-relaxed">{m.content}</div>
                        ) : m.error ? (
                          <ErrorFixBar
                            compact
                            raw={m.error}
                            onNewChat={() => {
                              setBubbleMessages([]);
                              lastBubblePromptRef.current = null;
                            }}
                            onRetry={(() => {
                              if (mi !== bubbleMessages.length - 1 || isCodeTurnBusy || turn.active) {
                                return undefined;
                              }
                              const fallbackUser = bubbleMessages
                                .slice(0, mi)
                                .reverse()
                                .find((x) => x.role === 'user' && x.content.trim().length > 0);
                              const retrySource =
                                lastBubblePromptRef.current ||
                                (fallbackUser ? { text: fallbackUser.content } : null);
                              if (!retrySource) return undefined;
                              return () => {
                                void sendBubblePrompt(
                                  retrySource.text,
                                  'mode' in retrySource ? retrySource.mode : undefined,
                                  'stride' in retrySource ? retrySource.stride : undefined
                                );
                              };
                            })()}
                          />
                        ) : (
                          <div
                            className="md-body text-xs"
                            dangerouslySetInnerHTML={{
                              __html: renderSafeMarkdown(m.content || ''),
                            }}
                          />
                        )}
                        {m.role === 'assistant' && <IsolationHintBar toolCalls={m.toolCalls} compact />}
                        {m.role === 'assistant' &&
                          m.unfinished &&
                          mi === bubbleMessages.length - 1 &&
                          !isCodeTurnBusy &&
                          !turn.active && (
                          <button
                            type="button"
                            onClick={() => void sendBubblePrompt(CONTINUE_PROMPT)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold bg-sky-500/15 border border-sky-400/40 text-sky-200 hover:bg-sky-500/25 transition"
                            title="Otto ran out of steps for this turn: let it keep going"
                          >
                            <Play className="w-3 h-3" /> Continue
                          </button>
                        )}
                      </div>
                    ))}

                    {isCodeTurnBusy && (
                      <div
                        className={`rounded-xl p-2.5 space-y-1.5 text-xs ${
                          bubbleStreamThinking && !bubbleStreamText
                            ? 'thinking-magma-aura bg-[#180b07]'
                            : 'action-emerald-aura bg-[#0b1915]'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
                          <MascotMark
                            state={bubbleStreamThinking && !bubbleStreamText ? 'thinking' : 'working'}
                            size={24}
                            animate
                          />
                          <span
                            className={
                              bubbleStreamThinking && !bubbleStreamText
                                ? 'text-glimmer-magma font-medium'
                                : 'text-glimmer-active font-medium'
                            }
                          >
                            {bubbleStreamStatus || 'Thinking...'}
                          </span>
                          <LiveTurnClock
                            compact
                            startedAt={bubbleStartedAtRef.current}
                            activity={`${bubbleStreamStatus}|${bubbleStreamText.length}|${bubbleStreamThinking.length}|${bubbleStreamTools.length}`}
                            toolRunning={bubbleStreamTools.some((t) => t.status === 'running')}
                          />
                        </div>
                        {bubbleStreamThinking && (
                          <div className="rounded-lg bg-black/40 border border-orange-500/25 p-2 text-[10px] font-mono text-orange-100/85 whitespace-pre-wrap max-h-28 overflow-y-auto">
                            {bubbleStreamThinking}
                          </div>
                        )}
                        {bubbleStreamTasks.length > 0 && <TaskList tasks={bubbleStreamTasks} live />}
                        {bubbleStreamTools.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {bubbleStreamTools.map((tc) => (
                              <span
                                key={tc.id}
                                className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/40 border border-emerald-500/30 text-emerald-300"
                              >
                                <Wrench className="w-2.5 h-2.5" />
                                {tc.name}
                              </span>
                            ))}
                          </div>
                        )}
                        {bubbleStreamText && (
                          <div
                            className="md-body text-xs"
                            dangerouslySetInnerHTML={{
                              __html: renderSafeMarkdown(bubbleStreamText, { cache: false }),
                            }}
                          />
                        )}
                      </div>
                    )}

                    {/* Native Ask User Question inside Code Mode Shift+Space Bubble */}
                    {pendingQuestion && (
                      <AskUserQuestionCard
                        compact
                        question={pendingQuestion}
                        onRespond={(r) => void resolveQuestion(r)}
                      />
                    )}
                  </>
                )}
              </div>

              {/* Bubble Prompt Input */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  submitComposer();
                }}
                className="p-2 border-t border-slate-800/90 bg-[#0a0f19] shrink-0 space-y-1"
              >
                <GoalBar
                  goal={goal}
                  sessionId={bubbleSessionId}
                  onCommand={(cmd) => {
                    const out = goalCommand(cmd, 'code');
                    const now = Date.now();
                    setBubbleMessages((prev) => [...prev, { id: `cb-goal-${now}`, role: 'assistant', content: `\`\`\`text\n${out}\n\`\`\``, timestamp: now, model: 'Slash command' }]);
                    return out;
                  }}
                />
                <MentionPicker
                  query={bubbleMentionMatch}
                  files={displayedFiles}
                  onSelect={(item) => {
                    setBubbleMentions((prev) =>
                      prev.some((x) => x.id === item.id) ? prev : [...prev, item]
                    );
                    setBubbleInput((prev) => prev.replace(/(^|\s)@[^\s]*$/, '$1'));
                    bubbleInputRef.current?.focus();
                  }}
                  onClose={() => setBubbleInput((prev) => prev.replace(/(^|\s)@[^\s]*$/, '$1'))}
                />
                {bubbleMentions.length > 0 && (
                  <div className="flex flex-wrap gap-1 px-1 pb-0.5">
                    {bubbleMentions.map((m) => (
                      <span
                        key={m.id}
                        className="inline-flex items-center gap-1 text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-200 border border-zinc-700"
                      >
                        @{m.kind}: {m.label.replace(/^@\w+\s*/, '')}
                        <button
                          type="button"
                          onClick={() =>
                            setBubbleMentions((prev) => prev.filter((x) => x.id !== m.id))
                          }
                          className="hover:text-rose-300"
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex items-center justify-between text-[10px] text-slate-500 px-1">
                  <span className="truncate font-mono text-sky-300/90">
                    {activeTab
                      ? `Context: ${activeTab.name}${selection ? ` (L${selection.startLine}–${selection.endLine})` : ''}`
                      : 'Context: Whole RepoMap'}
                  </span>
                  <span>{ottoDocked ? '@ to pin' : '@ to pin • Esc to code'}</span>
                </div>
                {bubbleImages.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 px-1 pb-1">
                    {bubbleImages.map((img) => (
                      <div key={img.id} className="relative group">
                        <img
                          src={`data:${img.mimeType};base64,${img.base64}`}
                          alt={img.name}
                          className="h-10 w-16 object-cover rounded-md border border-zinc-700"
                        />
                        <button
                          type="button"
                          onClick={() => setBubbleImages((prev) => prev.filter((x) => x.id !== img.id))}
                          className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-zinc-900 border border-zinc-700 text-zinc-300 hover:text-rose-300 flex items-center justify-center"
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                {codeSlashSuggestions.length > 0 && (
                  <div className="rounded-xl bg-[#131b2c] border border-slate-700/90 p-1 space-y-0.5 max-h-48 overflow-y-auto">
                    {codeSlashSuggestions.map((c) => (
                      <button
                        key={c.name}
                        type="button"
                        onClick={() => {
                          setComposerText(`/${c.name}${c.args ? ' ' : ''}`);
                          bubbleInputRef.current?.focus();
                        }}
                        className="w-full px-2 py-1 rounded-lg hover:bg-indigo-500/20 text-left flex items-center justify-between gap-2 text-[11px]"
                      >
                        <span className="font-mono text-cyan-300 shrink-0">/{c.name}{c.args ? ` ${c.args}` : ''}</span>
                        <span className="text-slate-400 truncate">{c.description}</span>
                      </button>
                    ))}
                  </div>
                )}
                {/* Clean 2-Row Bubble Composer (No input overlay effects + OmniMech left of cursor!) */}
                <div data-otto-composer="true" className="relative rounded-xl bg-[var(--sa-surface)] border border-[var(--sa-border-strong)] focus-within:border-[var(--sa-accent)]/60 transition flex flex-col overflow-hidden">
                  <div className="flex items-start gap-1.5 pl-2 pr-3 pt-2 pb-1">
                    <div className="pt-0.5 shrink-0 flex items-center">
                      <ComposerCritter
                        state={
                          pendingQuestion
                            ? 'asking'
                            : showMagmaThinking
                              ? 'thinking'
                              : bubbleBusy
                                ? 'working'
                                : composerText.trim()
                                  ? 'typing'
                                  : 'idle'
                        }
                        size={20}
                      />
                    </div>
                    <textarea
                      aria-label={`Message ${assistantNick}`}
                      ref={bubbleInputRef}
                      rows={2}
                      value={composerText}
                      readOnly={composerReadOnly}
                      onPaste={handleBubblePaste}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setComposerText(nextVal);
                        if (!isCollabGuest || ownOttoMode) notifyUserTyping(nextVal);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Tab' && !e.shiftKey && codeSlashSuggestions.length > 0) {
                          e.preventDefault();
                          const c = codeSlashSuggestions[0];
                          setComposerText(`/${c.name}${c.args ? ' ' : ''}`);
                          return;
                        }
                        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          submitComposer();
                        } else if (e.key === 'Escape' && dockRef.current.place.otto === 'float') {
                          e.preventDefault();
                          setBubbleOpen(false);
                        }
                      }}
                      placeholder={
                        ownOttoMode
                          ? `Ask your own ${assistantNick} (runs on your machine, edits ${collabState.workspaceName || 'the host'}'s files live)...`
                          : isCollabActive
                          ? sharedPromptActive
                            ? canPromptCollabOtto
                              ? `Shared prompt: everyone types here live. Enter sends it to ${assistantNick}...`
                              : `Shared prompt: draft with the team; a Co-Driver or the host sends it...`
                            : collabInputMode === 'chat' || !canPromptCollabOtto
                            ? `Message teammates in ${collabState.roomName}...`
                            : collabState.activePrompt
                              ? `Queue next prompt for ${assistantNick} (FIFO)...`
                              : `Prompt ${assistantNick} together (runs on Host GPU)...`
                          : copilotMode === 'guide'
                            ? `Ask ${assistantNick}... (read-only guide)`
                            : copilotMode === 'pair'
                              ? `Ask ${assistantNick} for a surgical diff patch...`
                              : `Ask ${assistantNick} to edit or explain... (streams live in canvas)`
                      }
                      className={`${bubbleBusy || showMagmaThinking ? 'caret-magma' : 'caret-ready'} flex-1 min-w-0 bg-transparent text-xs text-slate-100 placeholder:text-slate-500 resize-none focus:outline-none py-0 leading-relaxed`}
                    />
                  </div>
                  <div className="px-2 pb-1.5 pt-0.5 flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <button
                        type="button"
                        onClick={() => void handleCaptureBubbleScreen()}
                        className="p-1.5 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-zinc-100 shrink-0 transition"
                        title="Capture desktop screenshot for Vision models (or Ctrl+V paste image)"
                      >
                        <Camera className="w-3.5 h-3.5" />
                      </button>
                      {isCollabActive && (
                        <div className="inline-flex items-center rounded-lg bg-zinc-900/90 border border-zinc-800 p-0.5 text-[10px]">
                          <button
                            type="button"
                            disabled={!canPromptCollabOtto && !isSharedPromptRoom}
                            onClick={() => setCollabInputMode('otto')}
                            className={`px-1.5 py-0.5 rounded-md font-medium transition disabled:opacity-35 ${
                              collabInputMode === 'otto' && (canPromptCollabOtto || isSharedPromptRoom)
                                ? 'bg-emerald-500/25 text-emerald-200'
                                : 'text-zinc-400 hover:text-zinc-200'
                            }`}
                            title={
                              isSharedPromptRoom
                                ? canPromptCollabOtto
                                  ? `Shared prompt: draft together, then send to ${assistantNick}`
                                  : 'Shared prompt: draft together; the host or a Co-Driver sends it'
                                : canPromptCollabOtto
                                  ? `Prompt ${assistantNick} on Host's Ollama GPU`
                                  : 'Only Co-Drivers can prompt the host\'s Otto — ask the host to promote you'
                            }
                          >
                            {isSharedPromptRoom ? 'Shared prompt' : `Prompt ${assistantNick}`}
                          </button>
                          <button
                            type="button"
                            onClick={() => setCollabInputMode('chat')}
                            className={`px-1.5 py-0.5 rounded-md font-medium transition ${
                              collabInputMode === 'chat' ||
                              (collabInputMode === 'otto' && !canPromptCollabOtto && !isSharedPromptRoom)
                                ? 'bg-sky-500/25 text-sky-200'
                                : 'text-zinc-400 hover:text-zinc-200'
                            }`}
                            title="Send a direct Team Chat message (no GPU call)"
                          >
                            Team Chat
                          </button>
                          {isCollabGuest && (
                            <button
                              type="button"
                              onClick={() => setCollabInputMode('mine')}
                              className={`px-1.5 py-0.5 rounded-md font-medium transition ${
                                collabInputMode === 'mine'
                                  ? 'bg-violet-500/25 text-violet-200'
                                  : 'text-zinc-400 hover:text-zinc-200'
                              }`}
                              title={
                                collabState.selfRole === 'viewer'
                                  ? `Your own ${assistantNick} on your GPU: can read the host's files (Viewers can't edit)`
                                  : `Your own ${assistantNick} on your GPU: reads and edits the host's files live (no shell or tests)`
                              }
                            >
                              My {assistantNick}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                    {!collabRouting && (isCodeTurnBusy || turn.active) ? (
                      <button
                        type="button"
                        onClick={() => void abortChat()}
                        aria-label="Stop generation"
                        title="Stop"
                        className="p-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white shrink-0"
                      >
                        <Square className="w-3.5 h-3.5 fill-current" />
                      </button>
                    ) : (
                      <button
                        type="submit"
                        disabled={!composerText.trim() || !composerCanSend}
                        title={composerCanSend ? undefined : 'Only the host or a Co-Driver can send the shared prompt'}
                        aria-label="Send message"
                        className="p-1.5 rounded-lg bg-[var(--sa-accent)] hover:brightness-110 disabled:opacity-30 text-zinc-950 shrink-0"
                      >
                        <Send className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </form>
            </div>
  );

  const visibleDockPanel = (id: DockPanelId) => (id === 'terminal' ? showTerminal : id === 'otto' ? bubbleOpen : true);
  const dockBody = (id: DockPanelId) => (id === 'explorer' ? explorerBody : id === 'terminal' ? terminalBody : ottoBody);

  const renderEdge = (edge: DockEdge) => {
    const ids = panelsOn(dock, edge, visibleDockPanel);
    if (ids.length === 0) return null;
    const column = edge === 'left' || edge === 'right';
    const size = dock.size[edge];
    const edgeDivider = (
      <div
        role="separator"
        aria-orientation={column ? 'vertical' : 'horizontal'}
        onMouseDown={startEdgeResize(edge)}
        className={`${column ? 'w-1 cursor-col-resize' : 'h-1 cursor-row-resize'} shrink-0 bg-zinc-800/60 hover:bg-indigo-500/50 transition`}
        title="Drag to resize"
      />
    );
    const box = (
      <div
        data-dock-edge={edge}
        style={column ? { width: `${size}px` } : { height: `${size}px` }}
        className={`shrink-0 flex ${column ? 'flex-col' : 'flex-row'} min-w-0 min-h-0 overflow-hidden bg-[#0d121c]`}
      >
        {ids.map((id, i) => (
          <React.Fragment key={id}>
            {i > 0 && (
              <div
                role="separator"
                aria-orientation={column ? 'horizontal' : 'vertical'}
                onMouseDown={startSplitResize(ids[i - 1], id, column)}
                className={`${column ? 'h-1 cursor-row-resize' : 'w-1 cursor-col-resize'} shrink-0 bg-zinc-800/70 hover:bg-indigo-500/50 transition`}
                title="Drag to resize"
              />
            )}
            <div data-dock-panel={id} data-panel-id={id === 'explorer' ? 'files' : id === 'terminal' ? 'shell' : 'otto'} style={{ flex: `${dock.weight[id]} 1 0px` }} className="min-w-0 min-h-0 flex flex-col overflow-hidden">
              {dockBody(id)}
            </div>
          </React.Fragment>
        ))}
      </div>
    );
    return edge === 'left' || edge === 'top' ? (
      <>
        {box}
        {edgeDivider}
      </>
    ) : (
      <>
        {edgeDivider}
        {box}
      </>
    );
  };

  return (
    <div ref={dockRootRef} className="flex-1 min-h-0 flex bg-[#090c12] overflow-hidden select-none relative">
      {renderEdge('left')}


      {/* FULL-WIDTH STREAMLINED CODE CANVAS + TOP-RIGHT PLAY/STOP + BOTTOM TERMINAL */}
      <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden bg-[#0a0e17] relative">
        {/* Top Bar: Open File Tabs + Follow Awareness + Meta-Memory + Play/Stop Script */}
        <div className="h-10 shrink-0 bg-[#0d121c] border-b border-slate-800/90 px-2 flex items-center justify-between gap-2">
          {/* Open File Tabs */}
          <div className={`flex items-center gap-1 min-w-0 ${openTabs.length ? 'overflow-x-auto' : 'overflow-hidden'}`} role="tablist" aria-label="Open files">
            {openTabs.length === 0 ? (
              <span className="text-xs text-slate-500 px-2 truncate">
                Open a file or press <kbd className="px-1 py-0.5 rounded bg-slate-800 text-zinc-300 font-mono text-[10px]">Shift+Space</kbd> to summon {assistantNick}
              </span>
            ) : (
              openTabs.map((t) => {
                const isActive = t.path === activeFilePath;
                const isDirty = t.content !== t.savedContent;
                const isOllamaHere =
                  (Boolean(awareness?.active && awareness.filePath) &&
                    awareness!.filePath!.toLowerCase() === t.path.toLowerCase()) ||
                  (Boolean(liveEditHighlight) &&
                    liveEditHighlight!.filePath.toLowerCase() === t.path.toLowerCase());
                return (
                  <div
                    key={t.path}
                    role="tab"
                    tabIndex={isActive ? 0 : -1}
                    aria-selected={isActive}
                    title={t.relativePath}
                    onClick={() => setActiveFilePath(t.path)}
                    onMouseDown={(e) => {
                      // Middle-click closes the tab (prevent the autoscroll cursor)
                      if (e.button === 1) e.preventDefault();
                    }}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        closeTab(t.path);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setActiveFilePath(t.path);
                      } else if (e.key === 'Delete') {
                        e.preventDefault();
                        closeTab(t.path);
                      }
                    }}
                    className={`group flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs cursor-pointer shrink-0 border transition outline-none focus-visible:ring-1 focus-visible:ring-cyan-500/70 ${
                      isOllamaHere
                        ? 'bg-emerald-500/18 text-emerald-100 border-emerald-500/50 shadow-sm shadow-emerald-500/20'
                        : isActive
                          ? 'bg-[#141c2d] text-white border-slate-700'
                          : 'text-slate-400 border-transparent hover:bg-slate-800/60 hover:text-slate-200'
                    }`}
                  >
                    {isOllamaHere ? (
                      <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                    ) : (
                      <FileCode2 className={`w-3.5 h-3.5 ${getFileColorClass(t.name)}`} />
                    )}
                    <span className="max-w-[180px] truncate">{t.name}</span>
                    {isDirty && (
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400" title="Unsaved changes" />
                    )}
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.stopPropagation();
                        closeTab(t.path);
                      }}
                      aria-label={`Close ${t.name}${isDirty ? ' (unsaved changes)' : ''}`}
                      title="Close (middle-click)"
                      className={`${isActive ? 'opacity-60' : 'opacity-0'} group-hover:opacity-100 group-focus-visible:opacity-100 hover:text-rose-400 rounded p-0.5`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* Clean Top-Right Controls: Conditional Save, Play/Stop Script, Terminal & Single More Menu */}
          <div className="flex items-center gap-1.5 shrink-0 relative">
            {activeTab && activeTab.content !== activeTab.savedContent && !isCollabReadOnly && (
              <button
                onClick={() => void handleSaveActive()}
                className="px-2 py-1 rounded-md bg-indigo-600/80 hover:bg-indigo-500 text-white text-[11px] font-medium flex items-center gap-1 transition"
                title="Save file (Ctrl+S)"
              >
                <Save className="w-3 h-3" />
                Save
              </button>
            )}

            {/* Run Command Picker + Play / Stop Script Button */}
            <div className="flex items-center bg-[#080c14] border border-slate-700/80 rounded-lg overflow-hidden">
              <input
                aria-label="Run script"
                value={runCommand}
                onChange={(e) => setRunCommand(e.target.value)}
                placeholder="Run script..."
                className="w-28 sm:w-40 px-2 py-1 bg-transparent text-[11px] font-mono text-slate-200 placeholder:text-slate-600 focus:outline-none"
                title="Command executed by the Play button"
              />
              {projectInfo && Object.keys(projectInfo.npmScripts).length > 0 && (
                <button
                  onClick={() => setShowRunMenu((v) => !v)}
                  className="px-1 py-1 text-slate-400 hover:text-white hover:bg-slate-800"
                  title="Pick npm script from package.json"
                >
                  <ChevronDown className="w-3 h-3" />
                </button>
              )}
              <button
                onClick={() => void handlePlayOrStop()}
                disabled={!scriptStatus.running && !runCommand.trim()}
                className={`px-2.5 py-1 text-xs font-semibold flex items-center gap-1 transition ${
                  scriptStatus.running
                    ? 'bg-rose-600 hover:bg-rose-500 text-white animate-pulse'
                    : 'bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white'
                }`}
                title={scriptStatus.running ? 'Stop running script' : 'Run script in bottom terminal'}
              >
                {scriptStatus.running ? (
                  <>
                    <Square className="w-3 h-3 fill-current" />
                    Stop
                  </>
                ) : (
                  <>
                    <Play className="w-3 h-3 fill-current" />
                    Play
                  </>
                )}
              </button>
            </div>

            {showRunMenu && projectInfo && (
              <div
                className="absolute right-16 top-9 z-50 w-56 py-1 rounded-lg bg-[#141b2b] border border-slate-700 shadow-2xl"
                onMouseLeave={() => setShowRunMenu(false)}
              >
                <div className="px-2.5 py-1 text-[10px] uppercase text-slate-500">
                  package.json scripts
                </div>
                {Object.entries(projectInfo.npmScripts).map(([name, cmd]) => (
                  <button
                    key={name}
                    onClick={() => {
                      setRunCommand(`npm run ${name}`);
                      setShowRunMenu(false);
                    }}
                    className="w-full px-2.5 py-1.5 text-left text-xs hover:bg-indigo-500/20 flex items-center justify-between gap-2"
                  >
                    <span className="font-mono text-emerald-300">npm run {name}</span>
                    <span className="text-[10px] text-slate-500 truncate max-w-[90px]">{cmd}</span>
                  </button>
                ))}
              </div>
            )}

            <button
              onClick={() => setShowTerminal((v) => !v)}
              className={`p-1.5 rounded-md border text-xs transition ${
                showTerminal
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                  : 'bg-slate-800/70 text-slate-400 border-slate-800 hover:text-white'
              }`}
              title="Toggle bottom terminal"
            >
              <TerminalIcon className="w-3.5 h-3.5" />
            </button>

            <div ref={codeMoreMenuRef} className="contents">
            <span className="relative inline-flex">
            <button
              onClick={() => setCodeMoreMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={codeMoreMenuOpen}
              className={`p-1.5 rounded-md border text-xs transition ${
                codeMoreMenuOpen
                  ? 'bg-zinc-800 text-white border-zinc-600'
                  : 'bg-[#151821] text-zinc-400 border-zinc-800 hover:text-white'
              }`}
              title="Code options (Edit Mode, Follow AI, Otto's edits review, Meta-Memory, Undo Edit)"
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>
            {visibleSuggestions.length > 0 && (
              <span
                className="absolute -top-1 -right-1 min-w-[14px] h-[14px] px-0.5 rounded-full bg-violet-500 text-[9px] font-bold text-white flex items-center justify-center pointer-events-none"
                aria-label={`${visibleSuggestions.length} files with suggested edits`}
              >
                {visibleSuggestions.length}
              </span>
            )}
            </span>

            {codeMoreMenuOpen && (
              <div
                className="absolute right-0 top-9 z-50 w-56 py-1 rounded-xl bg-[#111520] border border-zinc-700/90 shadow-2xl"
                onMouseLeave={() => setCodeMoreMenuOpen(false)}
              >
                <button
                  onClick={() => {
                    setCopilotMode((prev) =>
                      prev === 'agent' ? 'pair' : prev === 'pair' ? 'guide' : 'agent'
                    );
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/10 flex items-center justify-between gap-2 transition"
                >
                  <span className="flex items-center gap-2">
                    {MODE_META[copilotMode].icon}
                    <span>Mode</span>
                  </span>
                  <span className="text-[10px] font-mono text-emerald-300">
                    {MODE_META[copilotMode].label}
                  </span>
                </button>
                <button
                  onClick={() =>
                    void updateConfig((c) => ({
                      ...c,
                      agentEditReview: c.agentEditReview === 'manual' ? 'auto' : 'manual',
                    }))
                  }
                  className="w-full px-3 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/10 flex items-center justify-between gap-2 transition"
                  title={
                    reviewMode
                      ? `${assistantNick}'s edits wait for you to accept or reject each change`
                      : `${assistantNick}'s edits are applied right away (you can still undo them)`
                  }
                >
                  <span className="flex items-center gap-2">
                    <GitPullRequest className={`w-3.5 h-3.5 ${reviewMode ? 'text-violet-300' : 'text-zinc-500'}`} />
                    <span>{assistantNick}'s edits</span>
                  </span>
                  <span className="text-[10px] font-mono text-zinc-400">{reviewMode ? 'REVIEW' : 'AUTO'}</span>
                </button>
                {visibleSuggestions.length > 0 && (
                  <div className="px-2 py-1 space-y-0.5">
                    {visibleSuggestions.map((sg) => (
                      <button
                        key={sg.id}
                        onClick={() => {
                          setCodeMoreMenuOpen(false);
                          openSuggestionFile(sg);
                        }}
                        className="w-full px-1.5 py-1 rounded text-left text-[11px] text-violet-200 hover:bg-violet-500/15 flex items-center justify-between gap-2"
                      >
                        <span className="truncate">{sg.relativePath}</span>
                        <span className="font-mono text-[10px] shrink-0">
                          <span className="text-emerald-400">+{sg.added}</span>{' '}
                          <span className="text-rose-400">-{sg.removed}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                <button
                  onClick={() => setFollowAwareness((v) => !v)}
                  className="w-full px-3 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/10 flex items-center justify-between gap-2 transition"
                >
                  <span className="flex items-center gap-2">
                    {followAwareness ? <Eye className="w-3.5 h-3.5 text-emerald-400" /> : <EyeOff className="w-3.5 h-3.5 text-zinc-500" />}
                    <span>Follow AI Live</span>
                  </span>
                  <span className="text-[10px] font-mono text-zinc-400">
                    {followAwareness ? 'ON' : 'OFF'}
                  </span>
                </button>
                <button
                  onClick={() => {
                    setCodeMoreMenuOpen(false);
                    setMemoryDrawerOpen(true);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs text-zinc-200 hover:bg-white/10 flex items-center justify-between gap-2 transition"
                >
                  <span className="flex items-center gap-2">
                    <Brain className="w-3.5 h-3.5 text-zinc-400" />
                    <span>Meta-Memory DB</span>
                  </span>
                  <span className="text-[10px] font-mono text-zinc-500">
                    {memoryState?.episodes.length || 0}
                  </span>
                </button>
                {checkpoints.some((c) => !c.restored) && (
                  <>
                    <div className="my-1 border-t border-zinc-800" />
                    <button
                      onClick={() => {
                        setCodeMoreMenuOpen(false);
                        void handleUndoLastCheckpoint();
                      }}
                      className="w-full px-3 py-1.5 text-left text-xs text-amber-200 hover:bg-amber-500/15 flex items-center gap-2 transition"
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-amber-300" />
                      <span>Undo Last AI Edit</span>
                    </button>
                  </>
                )}
              </div>
            )}
            </div>
          </div>
        </div>

        {/* Tailscale Multiplayer Presence & Follow-Collaborator Strip */}
        {isCollabActive && (
          <div className="h-8 shrink-0 px-2.5 bg-[#0b131e] border-b border-emerald-500/25 flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1.5 min-w-0 overflow-x-auto thin-scrollbar">
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 font-mono text-[10px] shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                {collabState.mode === 'hosting' ? 'HOST' : 'LIVE'}
              </span>
              {collabState.editsPaused && (
                <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300 text-[10px] font-medium shrink-0">
                  Edits Paused
                </span>
              )}
              {isCollabReadOnly && !collabState.editsPaused && (
                <span className="px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-zinc-300 text-[10px] shrink-0">
                  View Only
                </span>
              )}
              {collabState.peers.map((peer) => {
                const isFollowing = followPeerId === peer.id;
                const fileBase = peer.activeFileRel
                  ? peer.activeFileRel.split('/').pop()
                  : undefined;
                return (
                  <button
                    key={peer.id}
                    type="button"
                    disabled={peer.isSelf}
                    onClick={() =>
                      !peer.isSelf &&
                      setFollowPeerId((cur) => (cur === peer.id ? null : peer.id))
                    }
                    title={
                      peer.isSelf
                        ? `${peer.name} (You • ${peer.role})`
                        : isFollowing
                          ? `Following ${peer.name} — click to stop following`
                          : `Click to follow ${peer.name}${fileBase ? ` (${fileBase})` : ''}`
                    }
                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10px] transition shrink-0 ${
                      isFollowing
                        ? 'bg-cyan-500/20 border-cyan-400/60 text-cyan-100'
                        : peer.isSelf
                          ? 'bg-zinc-900/70 border-zinc-800 text-zinc-400 cursor-default'
                          : 'bg-zinc-900/80 border-zinc-800 text-zinc-200 hover:border-zinc-600'
                    }`}
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: peer.color }}
                    />
                    <span className="font-medium truncate max-w-[90px]">
                      {peer.name}
                      {peer.isSelf ? ' (You)' : ''}
                    </span>
                    {!peer.isSelf && fileBase && (
                      <span className="font-mono text-[9px] text-zinc-500 truncate max-w-[80px]">
                        {fileBase}
                      </span>
                    )}
                    {isFollowing && (
                      <span className="text-[9px] font-mono text-cyan-300">FOLLOW</span>
                    )}
                  </button>
                );
              })}
              {remoteEditNotice && (
                <span className="inline-flex items-center gap-1 text-[10px] text-zinc-400 font-mono shrink-0 ml-1">
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: remoteEditNotice.authorColor }}
                  />
                  {remoteEditNotice.authorName} synced {remoteEditNotice.fileRel.split('/').pop()}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setCollabModalOpen(true)}
              className="px-2 py-0.5 rounded-md bg-zinc-800/80 hover:bg-zinc-700 text-zinc-200 text-[10px] font-medium flex items-center gap-1 shrink-0 transition"
              title="Open Tailscale Live Collab Room Controls"
            >
              <Users className="w-3 h-3 text-emerald-400" />
              Room
            </button>
          </div>
        )}

        {/* Surgical Diff Proposals Banner */}
        {pendingEditsForFile.length > 0 && (
          <div className="px-3 py-2 bg-[#111829] border-b border-emerald-500/35 space-y-2 shrink-0 max-h-56 overflow-y-auto">
            {pendingEditsForFile.map((edit) => (
              <div
                key={edit.id}
                className="rounded-xl bg-[#0a0f1c] border border-emerald-500/40 p-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <GitCompare className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="font-mono text-emerald-200 truncate">{edit.relativePath}</span>
                    <span className="text-slate-400 truncate">— {edit.explanation}</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => rejectProposedEdit(edit.id)}
                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-rose-500/25 text-slate-300 hover:text-rose-200 text-[11px]"
                    >
                      Reject
                    </button>
                    <button
                      onClick={() => void handleAcceptPatch(edit)}
                      className="px-2.5 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold flex items-center gap-1"
                    >
                      <Check className="w-3 h-3" />
                      Accept Patch
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                  <pre className="p-2 rounded bg-rose-950/30 border border-rose-500/25 text-rose-200 overflow-x-auto max-h-24 m-0">
                    {edit.target}
                  </pre>
                  <pre className="p-2 rounded bg-emerald-950/30 border border-emerald-500/25 text-emerald-200 overflow-x-auto max-h-24 m-0">
                    {edit.replacement}
                  </pre>
                </div>
              </div>
            ))}
          </div>
        )}

        {renderEdge('top')}
        {/* CODE CANVAS AREA WITH REACTIVE EMERALD ACTION & MAGMA THINKING GLIMMER */}
        <div
          data-panel-wall="code-canvas"
          className="flex-1 min-h-0 relative flex flex-col overflow-hidden"
        >
          {/* Situational Magma-Flow Flames Dotted Overlay while Thinking/Planning */}
          {showMagmaThinking && (
            <div className="awareness-magma-overlay absolute inset-0 z-10 transition-opacity duration-300" />
          )}

          {/* Green Dotted Awareness Background Glimmer Overlay while Reading/Editing */}
          {showGreenGlimmer && (
            <div className="awareness-glimmer-overlay absolute inset-0 z-10 transition-opacity duration-300" />
          )}

          {/* Live Awareness Beacon Pill at Top-Center of Canvas */}
          {beaconLabel && (
            <div
              className={`absolute top-2.5 left-1/2 -translate-x-1/2 z-30 pointer-events-none flex items-center gap-2 px-3 py-1 rounded-full backdrop-blur-md shadow-xl text-xs ${
                showMagmaThinking
                  ? 'bg-[#1a0a06]/92 border border-orange-400/55 shadow-orange-950/60 text-orange-200'
                  : 'bg-[#081913]/92 border border-emerald-400/50 shadow-emerald-950/60 text-emerald-200'
              }`}
            >
              {showMagmaThinking ? (
                <Flame className="w-3.5 h-3.5 text-orange-400 animate-pulse" />
              ) : liveEditHighlight && !liveEditHighlight.isAnimating ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              ) : (
                <Radio className="w-3.5 h-3.5 text-emerald-400 animate-pulse" />
              )}
              <span
                className={`font-mono text-[11px] ${
                  showMagmaThinking ? 'text-glimmer-magma' : 'text-glimmer-active'
                }`}
              >
                {beaconLabel}
              </span>
            </div>
          )}

          {/* Floating Ask User Question Overlay when Bubble is Closed */}
          {pendingQuestion && !bubbleOpen && (
            <div className="absolute bottom-14 left-4 right-4 max-w-lg z-40">
              <AskUserQuestionCard
                compact
                question={pendingQuestion}
                onRespond={(r) => void resolveQuestion(r)}
              />
            </div>
          )}

          {activeTab ? (
            <>
              {/* Zed-Style Sticky Breadcrumb & Active Symbol Bar */}
              <div className="h-7 shrink-0 px-3 bg-[var(--sa-panel)] border-b border-[var(--sa-border)] flex items-center justify-between gap-2 text-[11px] z-20">
                <div className="flex items-center gap-1 min-w-0 font-mono text-zinc-400 truncate">
                  {activeTab.relativePath.split('/').map((seg, i, arr) => (
                    <React.Fragment key={`${seg}-${i}`}>
                      {i > 0 && <ChevronRight className="w-3 h-3 text-zinc-600 shrink-0" />}
                      <span
                        className={
                          i === arr.length - 1
                            ? 'text-zinc-100 font-medium truncate'
                            : 'text-zinc-500 truncate'
                        }
                      >
                        {seg}
                      </span>
                    </React.Fragment>
                  ))}
                  {cursorInfo.activeSymbol && (
                    <>
                      <ChevronRight className="w-3 h-3 text-zinc-600 shrink-0" />
                      <span className="text-cyan-300 font-medium truncate">
                        {cursorInfo.activeSymbol}
                      </span>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-1 shrink-0 text-[10px] font-mono">
                  <button
                    onClick={() => {
                      setQuickOpenQuery('');
                      setQuickOpenIdx(0);
                      setQuickOpenMode('files');
                    }}
                    className="px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/10 text-zinc-400 hover:text-zinc-100 transition"
                    title="Quick Open File (Ctrl+P)"
                  >
                    Ctrl+P
                  </button>
                  <button
                    onClick={() => setWordWrap((w) => !w)}
                    className={`px-1.5 py-0.5 rounded transition ${
                      wordWrap
                        ? 'bg-cyan-500/15 text-cyan-300'
                        : 'text-zinc-500 hover:text-zinc-200'
                    }`}
                    title="Toggle Word Wrap"
                  >
                    Wrap
                  </button>
                  <button
                    onClick={() => setShowMinimap((m) => !m)}
                    className={`px-1.5 py-0.5 rounded transition ${
                      showMinimap
                        ? 'bg-cyan-500/15 text-cyan-300'
                        : 'text-zinc-500 hover:text-zinc-200'
                    }`}
                    title="Toggle GPU Canvas Minimap"
                  >
                    Map
                  </button>
                  <div className="flex items-center rounded bg-white/5 border border-white/5">
                    <button
                      onClick={() => setFontSize((s) => Math.max(10, s - 1))}
                      className="px-1 text-zinc-400 hover:text-white"
                      title="Decrease Font Size (Ctrl+-)"
                    >
                      −
                    </button>
                    <span className="px-1 text-zinc-400 tabular-nums">{fontSize}px</span>
                    <button
                      onClick={() => setFontSize((s) => Math.min(22, s + 1))}
                      className="px-1 text-zinc-400 hover:text-white"
                      title="Increase Font Size (Ctrl+=)"
                    >
                      +
                    </button>
                  </div>
                </div>
              </div>

              {/* External change vs unsaved edits conflict + save failure notices */}
              {(activeTab.diskContent !== undefined || saveError) && (
                <div
                  role="alert"
                  className="shrink-0 px-3 py-1 bg-amber-500/10 border-b border-amber-500/30 flex items-center justify-between gap-2 text-[11px] text-amber-200 z-20"
                >
                  <span className="flex items-center gap-1.5 min-w-0">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span className="truncate">
                      {activeTab.diskContent !== undefined
                        ? `${activeTab.name} changed on disk while you have unsaved edits.`
                        : saveError}
                    </span>
                  </span>
                  <span className="flex items-center gap-1 shrink-0">
                    {activeTab.diskContent !== undefined ? (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            const path = activeTab.path;
                            setOpenTabs((prev) =>
                              prev.map((t) =>
                                t.path === path && t.diskContent !== undefined
                                  ? { ...t, content: t.diskContent, savedContent: t.diskContent, diskContent: undefined }
                                  : t
                              )
                            );
                          }}
                          className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/35 text-amber-100 transition"
                          title="Discard your unsaved edits and load the version on disk"
                        >
                          Reload from disk
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const path = activeTab.path;
                            setOpenTabs((prev) =>
                              prev.map((t) =>
                                t.path === path && t.diskContent !== undefined
                                  ? { ...t, savedContent: t.diskContent, diskContent: undefined }
                                  : t
                              )
                            );
                          }}
                          className="px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 text-zinc-200 transition"
                          title="Keep your edits (saving will overwrite the disk version)"
                        >
                          Keep mine
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setSaveError(null)}
                        className="p-0.5 rounded hover:bg-white/10 text-amber-200"
                        aria-label="Dismiss save error"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </span>
                </div>
              )}

              {/* Selection Floating Quick-Action Strip */}
              {selection && (
                <div className="absolute top-2.5 right-4 z-30 flex items-center gap-1 px-2 py-1 rounded-xl bg-[#131b2e]/95 backdrop-blur-md border border-emerald-500/40 shadow-2xl text-[11px]">
                  <span className="text-emerald-300 font-mono mr-1">
                    L{selection.startLine}–{selection.endLine}
                  </span>
                  <button
                    onClick={() => {
                      setBubbleOpen(true);
                      void sendBubblePrompt(
                        `Explain lines ${selection.startLine}-${selection.endLine} in ${activeTab.relativePath} and how they fit into the project architecture.`,
                        'guide'
                      );
                    }}
                    className="px-2 py-0.5 rounded-md bg-emerald-500/20 hover:bg-emerald-500/35 text-emerald-100 transition"
                  >
                    Explain
                  </button>
                  <button
                    onClick={() => {
                      setBubbleOpen(true);
                      void sendBubblePrompt(
                        `Review lines ${selection.startLine}-${selection.endLine} in ${activeTab.relativePath} for subtle bugs or edge cases.`,
                        'guide'
                      );
                    }}
                    className="px-2 py-0.5 rounded-md bg-amber-500/20 hover:bg-amber-500/35 text-amber-100 transition"
                  >
                    Find Bugs
                  </button>
                  <button
                    onClick={() => {
                      setCopilotMode('pair');
                      setBubbleOpen(true);
                      void sendBubblePrompt(
                        `Propose a surgical diff for lines ${selection.startLine}-${selection.endLine} in ${activeTab.relativePath} using propose_edit.`,
                        'pair'
                      );
                    }}
                    className="px-2 py-0.5 rounded-md bg-cyan-500/25 hover:bg-cyan-500/40 text-cyan-100 transition"
                  >
                    Propose Diff
                  </button>
                </div>
              )}

              {activeSuggestion && (
                <SuggestionReview
                  suggestion={activeSuggestion}
                  busy={suggestionBusy}
                  onAccept={(h) => void reviewSuggestion(activeSuggestion, true, h)}
                  onReject={(h) => void reviewSuggestion(activeSuggestion, false, h)}
                  onJumpToLine={(line) => setJumpTarget({ line, nonce: Date.now() })}
                />
              )}

              <div className="flex-1 min-h-0 select-text relative z-0">
                <CodeMirrorCanvas
                  filePath={activeTab.path}
                  value={activeTab.content}
                  onChange={(val) => {
                    // User typed inside this file: immediately yield control from any active AI animation
                    if (
                      liveEditAnimRef.current?.filePath.toLowerCase() ===
                      activeTab.path.toLowerCase()
                    ) {
                      flushLiveEditAnim(false);
                      setLiveEditHighlight(null);
                    }
                    setOpenTabs((prev) =>
                      prev.map((t) => (t.path === activeTab.path ? { ...t, content: val } : t))
                    );
                    if (isCollabActive && !isCollabReadOnly && !getCollabDoc(activeTab.relativePath)) {
                      const relKey = activeTab.relativePath.replace(/\\/g, '/').toLowerCase();
                      if (lastRemoteContentRef.current.get(relKey) === val) {
                        lastRemoteContentRef.current.delete(relKey);
                      } else {
                        const relPath = activeTab.relativePath;
                        if (collabEditTimerRef.current) clearTimeout(collabEditTimerRef.current);
                        collabEditTimerRef.current = setTimeout(() => {
                          void api.collabSendFileEdit(relPath, val, false);
                        }, 110);
                      }
                    }
                  }}
                  onSave={(content, path) => void handleSaveActive({ content, path })}
                  openPaths={openTabPaths}
                  onSelectionChange={(sel) => {
                    setSelection(sel);
                    if (isCollabActive && activeTab) {
                      const relPath = activeTab.relativePath;
                      const line = sel ? sel.endLine : cursorInfo.line;
                      if (collabCursorTimerRef.current) clearTimeout(collabCursorTimerRef.current);
                      collabCursorTimerRef.current = setTimeout(() => {
                        void api.collabSendCursor({
                          fileRel: relPath,
                          line,
                          col: cursorInfo.col,
                          selStartLine: sel?.startLine,
                          selEndLine: sel?.endLine,
                        });
                      }, 75);
                    }
                  }}
                  onCursorChange={(info) => {
                    setCursorInfo(info);
                    if (isCollabActive && activeTab) {
                      const relPath = activeTab.relativePath;
                      if (collabCursorTimerRef.current) clearTimeout(collabCursorTimerRef.current);
                      collabCursorTimerRef.current = setTimeout(() => {
                        void api.collabSendCursor({
                          fileRel: relPath,
                          line: info.line,
                          col: info.col,
                        });
                      }, 75);
                    }
                  }}
                  onToggleCopilotBubble={() => setBubbleOpen((v) => !v)}
                  onQuickOpen={() => {
                    setQuickOpenQuery('');
                    setQuickOpenIdx(0);
                    setQuickOpenMode('files');
                  }}
                  onGoToLine={() => {
                    setQuickOpenQuery('');
                    setQuickOpenMode('line');
                  }}
                  jumpToLine={jumpTarget}
                  focusToken={editorFocusToken}
                  awarenessLines={activeAwarenessLines}
                  diagnostics={activeFileDiagnostics}
                  pendingEdit={pendingEditsForFile[0] || null}
                  fimEnabled={config?.intelligence.fimEnabled !== false && !isCollabReadOnly}
                  wordWrap={wordWrap}
                  fontSize={fontSize}
                  showMinimap={showMinimap}
                  remotePeers={activeFileRemotePeers}
                  readOnly={isCollabReadOnly}
                  getCollabDoc={isCollabActive ? getTabCollabDoc : undefined}
                  collabEpoch={collabEpoch}
                />
              </div>

              {/* Clean Canvas Footer Status Bar (Zed/VSCode-Grade Telemetry) */}
              <div className="h-6 shrink-0 px-3 bg-[var(--sa-panel)] border-t border-[var(--sa-border)] flex items-center justify-between text-[10px] font-mono text-zinc-400 z-20">
                <div className="flex items-center gap-3 truncate">
                  <span className="text-zinc-200 truncate">{activeTab.relativePath}</span>
                  <span className="uppercase text-cyan-400">
                    {detectLanguageFromPath(activeTab.path)}
                  </span>
                  <span className="text-zinc-500 hidden sm:inline">
                    Shift+Space: {assistantNick}
                  </span>
                </div>
                <div className="flex items-center gap-3 shrink-0 tabular-nums">
                  <button
                    onClick={() => {
                      setQuickOpenQuery('');
                      setQuickOpenMode('line');
                    }}
                    className="hover:text-cyan-300 transition"
                    title="Go to Line (Ctrl+G)"
                  >
                    Ln {cursorInfo.line}, Col {cursorInfo.col}
                    {cursorInfo.selectionChars > 0 ? ` (${cursorInfo.selectionChars} sel)` : ''}
                  </button>
                  <span className="hidden md:inline text-zinc-500">Spaces: 2</span>
                  <span className="hidden md:inline text-zinc-500">UTF-8</span>
                  <button
                    onClick={() =>
                      void updateConfig((c) => ({
                        ...c,
                        intelligence: {
                          ...c.intelligence,
                          fimEnabled: c.intelligence.fimEnabled === false,
                        },
                      }))
                    }
                    className={`px-1.5 py-0.2 rounded transition ${
                      config?.intelligence.fimEnabled !== false
                        ? 'text-emerald-300 bg-emerald-500/10'
                        : 'text-zinc-500 hover:text-zinc-300'
                    }`}
                    title="Toggle local Ollama FIM inline ghost-text autocomplete (Tab to accept)"
                  >
                    FIM: {config?.intelligence.fimEnabled !== false ? 'On (Tab)' : 'Off'}
                  </button>
                  <span>{cursorInfo.totalLines} lines</span>
                </div>
              </div>
            </>
          ) : (
            <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center justify-center-safe p-8 text-center relative z-20 sa-cyber-grid">
              <div className="mb-3 p-2.5 rounded-3xl bg-[var(--sa-surface)]/85 border border-[var(--sa-border)] shadow-[0_0_36px_-8px_var(--sa-glow)] flex items-center justify-center">
                <MascotMark
                  state={
                    pendingQuestion
                      ? 'asking'
                      : showMagmaThinking
                        ? 'thinking'
                        : bubbleBusy || awareness?.active
                          ? 'working'
                          : 'idle'
                  }
                  size={76}
                  animate
                />
              </div>
              <h2 className="text-sm font-semibold text-white">Otto Code</h2>
              <p className="text-xs text-zinc-400 max-w-md mt-1 leading-relaxed">
                Press <kbd className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-200 font-mono">Shift + Space</kbd> anytime to open <span className="text-zinc-200 font-medium">{assistantFullLabel}</span>. Close anytime — your transcript stays intact, routes into the 4-Tier Meta-Memory DB, and the canvas follows {assistantNick}&apos;s live green-glimmer awareness across files.
              </p>
              <div className="flex flex-wrap justify-center gap-2 mt-4">
                <button
                  onClick={() => void handlePickProject()}
                  className="px-3 py-1.5 rounded-lg bg-sky-600/85 hover:bg-sky-500 text-white text-xs font-medium flex items-center gap-1.5"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  Select Project Folder
                </button>
                <button
                  onClick={() => {
                    setBubbleOpen(true);
                    void sendBubblePrompt(
                      'Give me an architectural tour of this codebase using the compressed RepoMap and read the main entry point file so I can follow along in the canvas.',
                      'guide'
                    );
                  }}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600/85 hover:bg-emerald-500 text-white text-xs font-medium flex items-center gap-1.5"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  Guided Live Code Tour
                </button>
              </div>
            </div>
          )}

          {/* FLOATING BOTTOM-RIGHT TRIGGER PILL WITH LIVE 8-LEGGED OMNIMECH (when Bubble is closed) */}
          {!bubbleOpen && (
            <div
              onClick={() => {
                if (!editingName) setBubbleOpen(true);
              }}
              className={`absolute bottom-9 right-4 z-30 pl-2 pr-3 py-1 rounded-full backdrop-blur-xl shadow-xl flex items-center gap-2 text-xs font-medium cursor-pointer transition ${
                showMagmaThinking
                  ? 'thinking-magma-aura bg-[#1a0b07]/95 text-orange-100'
                  : isCodeTurnBusy || awareness?.active
                    ? 'action-emerald-aura bg-[#0a1914]/95 text-emerald-100'
                    : 'composer-idle-breathe bg-[var(--sa-panel)]/95 text-zinc-200 hover:border-[var(--sa-border-strong)]'
              }`}
              title={`Click or press Shift+Space to talk to ${assistantFullLabel} • Double-click name to rename`}
            >
              <MascotMark
                state={
                  pendingQuestion
                    ? 'asking'
                    : showMagmaThinking
                      ? 'thinking'
                      : isCodeTurnBusy || awareness?.active
                        ? 'working'
                        : 'idle'
                }
                size={28}
                animate
              />
              {editingName ? (
                <input
                  aria-label="Assistant name"
                  autoFocus
                  value={nameDraft}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) commitRename();
                    if (e.key === 'Escape') setEditingName(false);
                  }}
                  placeholder="Name (Nickname)"
                  className="w-36 px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-600 text-xs text-white focus:outline-none"
                />
              ) : (
                <span
                  onDoubleClick={beginRename}
                  title="Double-click to rename assistant (or ask Ollama to change its name)"
                  className={`hover:underline decoration-dotted underline-offset-2 ${
                    showMagmaThinking
                      ? 'text-glimmer-magma'
                      : isCodeTurnBusy
                        ? 'text-glimmer-active'
                        : ''
                  }`}
                >
                  {isCodeTurnBusy ? bubbleStreamStatus || `${assistantNick} working...` : assistantFullLabel}
                </span>
              )}
              {bubbleMessages.length > 0 && !isCodeTurnBusy && !editingName && (
                <span className="px-1.5 py-0.2 rounded-full bg-white/10 text-zinc-300 text-[10px] font-mono">
                  {bubbleMessages.length}
                </span>
              )}
              <kbd className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--sa-bg)] text-zinc-400 border border-[var(--sa-border)] font-mono">
                Shift+Space
              </kbd>
            </div>
          )}

          {/* Otto floats over the editor unless docked to an edge */}
          {bubbleOpen && dock.place.otto === 'float' && ottoBody}
        </div>

        {renderEdge('bottom')}
      </main>
      {renderEdge('right')}

      {/* Drop targets while a panel is being dragged */}
      {dockDrag && (
        <div className="absolute inset-0 z-[90] pointer-events-none">
          {(['left', 'right', 'top', 'bottom'] as DockEdge[]).map((e) => (
            <div
              key={e}
              className={`absolute rounded-lg border-2 border-dashed transition ${
                dockDrag.over === e ? 'border-cyan-300 bg-cyan-400/20' : 'border-cyan-500/30 bg-cyan-500/5'
              } ${e === 'left' ? 'left-1 top-1 bottom-1 w-20' : e === 'right' ? 'right-1 top-1 bottom-1 w-20' : e === 'top' ? 'top-1 left-24 right-24 h-16' : 'bottom-1 left-24 right-24 h-16'}`}
            />
          ))}
          {CAN_FLOAT[dockDrag.id] && (
            <div
              className={`absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 px-4 py-2 rounded-xl border-2 border-dashed text-xs ${
                dockDrag.over === 'float' ? 'border-cyan-300 bg-cyan-400/20 text-cyan-100' : 'border-cyan-500/30 bg-black/40 text-cyan-300/80'
              }`}
            >
              Float over the editor
            </div>
          )}
          <div className="absolute left-1/2 top-3 -translate-x-1/2 px-3 py-1 rounded-full bg-black/70 text-[11px] text-cyan-100">
            Moving {DOCK_LABEL[dockDrag.id]}: drop on an edge{CAN_FLOAT[dockDrag.id] ? ' or in the middle' : ''}
          </div>
        </div>
      )}

      {treeMenu && (
        <div
          role="menu"
          style={{
            // Keep the menu inside the window near the right/bottom edges
            left: `${Math.max(4, Math.min(treeMenu.x, window.innerWidth - 184))}px`,
            top: `${Math.max(4, Math.min(treeMenu.y, window.innerHeight - (treeMenu.entry.isDirectory ? 150 : 84)))}px`,
          }}
          className="fixed z-50 w-44 py-1 rounded-xl bg-[#141720] border border-zinc-700/80 shadow-2xl text-xs text-zinc-200"
        >
          {treeMenu.entry.isDirectory && (
            <>
              <button
                onClick={() => {
                  setTreeAction({ mode: 'newFile', basePath: treeMenu.entry.path, initialValue: '' });
                  setTreeActionValue('');
                  setTreeMenu(null);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-zinc-800 flex items-center gap-2"
              >
                <Plus className="w-3.5 h-3.5 text-zinc-400" />
                New File Here
              </button>
              <button
                onClick={() => {
                  setTreeAction({ mode: 'newFolder', basePath: treeMenu.entry.path, initialValue: '' });
                  setTreeActionValue('');
                  setTreeMenu(null);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-zinc-800 flex items-center gap-2"
              >
                <FolderPlus className="w-3.5 h-3.5 text-zinc-400" />
                New Folder Here
              </button>
            </>
          )}
          <button
            onClick={() => {
              setTreeAction({
                mode: 'rename',
                basePath: treeMenu.entry.path,
                initialValue: treeMenu.entry.name,
                relPath: treeMenu.entry.relativePath.replace(/\\/g, '/'),
              });
              setTreeActionValue(treeMenu.entry.name);
              setTreeMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-zinc-800 flex items-center gap-2"
          >
            <Pencil className="w-3.5 h-3.5 text-zinc-400" />
            Rename
          </button>
          <button
            onClick={() => {
              const target = treeMenu.entry;
              setTreeMenu(null);
              void handleDeleteEntry(target);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-rose-500/20 text-rose-300 flex items-center gap-2"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete
          </button>
        </div>
      )}

      {/* Zed-Style Fuzzy Quick Open (Ctrl+P) & Go-to-Line (Ctrl+G) Modal */}
      <QuickOpenModal
        mode={quickOpenMode}
        query={quickOpenQuery}
        setQuery={setQuickOpenQuery}
        selectedIdx={quickOpenIdx}
        setSelectedIdx={setQuickOpenIdx}
        matches={quickOpenMatches}
        totalLines={cursorInfo.totalLines}
        listRef={quickOpenListRef}
        onClose={() => setQuickOpenMode(null)}
        onJumpToLine={(target) => setJumpTarget({ ...target, nonce: Date.now() })}
        onOpenFile={(hit) => void openFile(hit.path, hit.relativePath, hit.name)}
        onFocusEditor={() => setEditorFocusToken((n) => n + 1)}
      />

      <MemoryInspectorDrawer
        open={memoryDrawerOpen}
        onClose={() => setMemoryDrawerOpen(false)}
        activeFileRel={activeTab?.relativePath}
      />
    </div>
  );
};
