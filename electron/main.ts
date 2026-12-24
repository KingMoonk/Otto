import { policyFor } from './commandLock';
import { keepUserSafetyChoices } from '../shared/safetyPresets';
import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  powerMonitor,
  screen,
  session,
  shell,
  Tray,
  webContents,
} from 'electron';
import { setupUpdater } from './updater';
import { listWorkspaceFiles } from './listFiles';
import { watchWorkspace, type WorkspaceWatcher } from './workspaceWatcher';
import { revealWhenReady } from './windowShow';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type {
  ActiveFileContext,
  AgentStrideMode,
  AgentConfig,
  AgentPack,
  AgentToolDef,
  ChatImageAttachment,
  ChatMessage,
  ChatSession,
  CodeCopilotMode,
  CollabRoomState,
  CoreMemoryBlock,
  FileEntry,
  GraphNode,
  LayoutNode,
  MCPServerConfig,
  MemoryState,
  PanelId,
  TrainingExampleQuery,
  UserQuestionResponse,
  WorkspaceIdeState,
} from '../shared/types';
import { buildSafetyPreset } from '../shared/defaults';
import {
  createChatWorktreeDir,
  createGitChatWorktree,
  discardGitChatWorktree,
  listRecentWorkAreas,
  mergeGitChatWorktree,
  promoteScratchWorktree,
  pruneEmptyScratchWorktrees,
  removeScratchWorktreeIfEmpty,
  isInsideOttoWorktrees,
  legacyOttoWorktreesRoot,
  resolveOttoWorktreesRoot,
} from './chatWorktrees';
import { AppStore } from './store';
import { isChatChanges, type ChatChanges } from '../shared/chatChanges';
import { modelsMatch, OllamaClient } from './ollama';
import { ModelMemoryManager } from './modelMemoryManager';
import { ModelArenaRunner } from './modelArena';
import { SafetyEngine } from './safety';
import { GraphifyEngine } from './graphify';
import { ShellManager } from './shellManager';
import { MCPManager } from './mcpClient';
import { ToolEngine } from './toolEngine';
import { SuggestionEngine } from './suggestionEngine';
import { merge3 } from '../shared/lineDiff';
import { AgentRunner } from './agentRunner';
import { VoiceEngine } from './voiceEngine';
import { CodebaseIndexEngine } from './codebaseIndex';
import { HierarchicalMemoryEngine } from './memoryEngine';
import { ProjectRunner } from './projectRunner';
import { DiagnosticLogger } from './logger';
import { CheckpointEngine } from './checkpointEngine';
import { DiagnosticsEngine } from './diagnosticsEngine';
import { HooksEngine } from './hooksEngine';
import { loadAgentDefs } from './agentDefs';
import { sessionContextFor } from '../shared/sessionTree';
import { SecretsStore } from './secrets';
import { CloudFallbackClient } from './cloudClient';
import { RabbitManager } from './rabbitManager';
import { AgentComms } from './agentComms';
import { createMainSlash } from './mainSlash';
import { USER_AGENT_ID } from './agentBoards';
import { getRuleStatus, ReflexionEngine } from './reflexionEngine';
import { TraceRecorder } from './traceRecorder';
import { BASE_MODEL_PRESETS, FineTuner, resolveTrainableBase } from './fineTuner';
import { RsiJournal } from './rsiJournal';
import { HarnessRsiEngine } from './harnessRsi';
import type { CollabEngine } from './collabEngine';

/** Windows taskbar identity: the same id as electron-builder's appId, so packaged and source runs group as Otto. */
const APP_USER_MODEL_ID = 'com.otto.desktop';
// One instance only: check the lock BEFORE initializing ~/.simpleagent stores/engines so a second
// launch focuses the first window immediately instead of reading/rewriting rabbits.json or racing files.
if (process.platform === 'win32') app.setAppUserModelId(APP_USER_MODEL_ID);
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.exit(0);
}

const isDev = Boolean(process.env.VITE_DEV_SERVER_URL);
const DEV_URL = process.env.VITE_DEV_SERVER_URL || 'http://127.0.0.1:5173';

let mainWindow: BrowserWindow | null = null;
let voiceHudWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
const detachedWindows = new Map<PanelId, BrowserWindow>();

const store = new AppStore();
const logger = new DiagnosticLogger(store.dataDir);
const ollama = new OllamaClient();
ollama.setLogger(logger);
logger.onEntry((entry) => broadcast('logs:entry', entry));
const safety = new SafetyEngine(store);
const graphify = new GraphifyEngine(store);
const shellManager = new ShellManager();
const mcpManager = new MCPManager();
const voiceEngine = new VoiceEngine(store.dataDir);
const codeIndex = new CodebaseIndexEngine();
const memoryEngine = new HierarchicalMemoryEngine(store.dataDir, ollama);
const projectRunner = new ProjectRunner(store.dataDir);
const checkpointEngine = new CheckpointEngine(store.dataDir);
const diagnosticsEngine = new DiagnosticsEngine();
const secretsStore = new SecretsStore(store.dataDir);
const cloudClient = new CloudFallbackClient();
let workspaceWatcher: WorkspaceWatcher | null = null;

async function stopWorkspaceWatcher(): Promise<void> {
  if (!workspaceWatcher) return;
  const w = workspaceWatcher;
  workspaceWatcher = null;
  try {
    await w.close();
  } catch {
    // ignore
  }
}

function startWorkspaceWatcher(workspacePath: string): void {
  if (workspaceWatcher) {
    void workspaceWatcher.close();
    workspaceWatcher = null;
  }
  if (!workspacePath || !fs.existsSync(workspacePath)) return;
  try {
    workspaceWatcher = watchWorkspace(
      workspacePath,
      ({ files, removed, tree }) => {
        void codeIndex.applyChanges([...removed, ...files]).then((stats) => stats && broadcast('sync:repoStats', stats));
        for (const filePath of files) void shareDiskEdit(workspacePath, filePath);
        if (tree) treeChanged(workspacePath);
      },
      (err) => logger.warn('watcher', `Stopped watching ${workspacePath}`, err)
    );
    logger.info('watcher', `Watching ${workspacePath}`);
  } catch (err) {
    logger.warn('watcher', 'Failed to start workspace watcher', err);
  }
}

/** Shows a file saved by someone else in open editor tabs and to guests. */
async function shareDiskEdit(workspacePath: string, filePath: string): Promise<void> {
  try {
    if ((await fs.promises.stat(filePath)).size > 300_000) return;
    const fullContent = await fs.promises.readFile(filePath, 'utf8');
    if (fullContent.includes('\u0000')) return; // not text
    const rel = path.relative(workspacePath, filePath).replace(/\\/g, '/');
    broadcast('fs:liveEdit', {
      filePath,
      relativePath: rel,
      action: 'external',
      startLine: 1,
      endLine: Math.min(20, fullContent.split(/\r?\n/).length),
      fullContent,
      timestamp: Date.now(),
    });
    collabEngineInstance?.broadcastHostDiskEdit(rel, fullContent, 'Host');
  } catch {
    // gone again, or unreadable
  }
}

let treeTimer: NodeJS.Timeout | null = null;
/**
 * Files and folders appeared or disappeared (the agent's tools, its shell commands, the user's own
 * tools): tell the file explorer, batched so a scaffold of 50 files is one refresh.
 */
function treeChanged(workspacePath: string): void {
  if (treeTimer) return;
  treeTimer = setTimeout(() => {
    treeTimer = null;
    broadcast('fs:treeChanged', { workspacePath });
    collabEngineInstance?.refreshWorkspaceTree();
  }, 400);
}

/** Reads a project into the graph and the code index, then watches it. The app stays responsive. */
async function openWorkspaceIndexes(workspacePath: string, rebuildGraph = true): Promise<void> {
  // First, so nothing that changes during the scan is missed.
  startWorkspaceWatcher(workspacePath);
  try {
    const stats = await codeIndex.indexWorkspaceInBackground(workspacePath);
    if (stats.workspacePath === workspacePath) broadcast('sync:repoStats', stats);
    const graph = rebuildGraph ? await graphify.indexWorkspaceInBackground(workspacePath) : null;
    if (graph) broadcast('sync:graph', graph);
  } catch (err) {
    logger.warn('index', 'Reading the project failed', err);
  }
}

/**
 * Copy of the memory state without per-episode embedding vectors. Those can total megabytes and the
 * renderer never uses them, yet every `sync:memory` broadcast serialized them to every window.
 */
function toRendererMemory<T extends MemoryState | null | undefined>(st: T): T {
  if (!st || !Array.isArray(st.episodes)) return st;
  return {
    ...st,
    episodes: st.episodes.map((ep) => {
      if (!ep || typeof ep !== 'object' || !('embedding' in ep)) return ep;
      const { embedding: _embedding, ...rest } = ep;
      return rest;
    }),
  };
}

function withRendererMemory<T>(res: T): T {
  if (res && typeof res === 'object' && 'state' in (res as Record<string, unknown>)) {
    const r = res as unknown as { state: MemoryState };
    return { ...(res as object), state: toRendererMemory(r.state) } as T;
  }
  return res;
}

function broadcast(channel: string, payload: unknown, except?: Electron.WebContents): void {
  const data = channel === 'sync:memory' ? toRendererMemory(payload as MemoryState) : payload;
  const all = [mainWindow, voiceHudWindow, ...Array.from(detachedWindows.values())];
  for (const win of all) {
    if (win && !win.isDestroyed() && win.webContents !== except) {
      try {
        win.webContents.send(channel, data);
      } catch {
        // window torn down mid-send
      }
    }
  }
}

const toolEngine = new ToolEngine(
  store,
  safety,
  graphify,
  shellManager,
  ollama,
  mcpManager,
  codeIndex,
  memoryEngine,
  projectRunner,
  checkpointEngine,
  (approvalReq) => {
    broadcast('agent:approvalRequest', approvalReq);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  },
  (mirrorText) => {
    broadcast('shell:output', { sessionId: 'main-shell', data: mirrorText, stream: 'system' });
  },
  (proposedEdit) => {
    broadcast('agent:proposedEdit', proposedEdit);
  },
  (awarenessEv) => {
    broadcast('agent:awareness', awarenessEv);
  },
  (updatedCfg) => {
    broadcast('sync:config', updatedCfg);
  },
  () => {
    broadcast('sync:checkpoints', checkpointEngine.listForRenderer());
  },
  (liveEditEv) => {
    broadcast('fs:liveEdit', liveEditEv);
    collabEngineInstance?.broadcastHostDiskEdit(
      liveEditEv.relativePath,
      liveEditEv.fullContent,
      store.getConfig().assistantNickname || 'Otto'
    );
  }
);

const agentRunner = new AgentRunner(
  ollama,
  graphify,
  toolEngine,
  codeIndex,
  memoryEngine,
  projectRunner,
  diagnosticsEngine,
  cloudClient,
  secretsStore,
  logger
);

const rabbitManager = new RabbitManager(
  store.dataDir,
  ollama,
  toolEngine,
  codeIndex,
  graphify,
  (rabbits) => broadcast('sync:rabbits', rabbits),
  (streamEv) => broadcast('rabbit:stream', streamEv),
  (report) => broadcast('rabbit:leadReport', report),
  logger
);
rabbitManager.setDiagnostics(diagnosticsEngine);
const reflexionEngine = new ReflexionEngine(store.dataDir);
const traceRecorder = new TraceRecorder(store.dataDir);
const fineTuner = new FineTuner({
  dataDir: store.dataDir,
  // Packaged: resources/finetune-kit; dev: the repo's scripts/finetune-jack.
  kitDirs: [path.join(process.resourcesPath || '', 'finetune-kit'), path.join(app.getAppPath(), 'scripts', 'finetune-jack')],
  traces: traceRecorder,
  ollama,
  getConfig: () => store.getConfig(),
  saveConfig: (cfg) => {
    const next = store.saveConfig(cfg);
    broadcast('sync:config', next);
  },
  isAgentBusy: () => agentRunner.isBusy(),
  power: {
    getSystemIdleTime: () => powerMonitor.getSystemIdleTime(),
    isOnBatteryPower: () => powerMonitor.isOnBatteryPower(),
  },
  onState: (st) => broadcast('finetune:state', st),
  log: (msg) => logger.info('finetune', msg),
});
const rsiJournal = new RsiJournal(store.dataDir);
const harnessRsi = new HarnessRsiEngine(store.dataDir);

const IDLE_COLLAB_STATE: CollabRoomState = {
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
};

// Lazy-load CollabEngine (ws + yjs + lib0, ~400 ms on cold start) only when Collab is actually used.
let collabModule: typeof import('./collabEngine') | null = null;
let collabEngineInstance: CollabEngine | null = null;
let collabPromptWaitAbort: AbortController | null = null;
let collabPromptRunningTurn = false;
function loadCollabModule(): typeof import('./collabEngine') {
  if (!collabModule) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    collabModule = require('./collabEngine') as typeof import('./collabEngine');
  }
  return collabModule;
}
function getCollabEngine(): CollabEngine {
  if (collabEngineInstance) return collabEngineInstance;
  const { CollabEngine: Ctor } = loadCollabModule();
  collabEngineInstance = new Ctor({
    getConfig: () => store.getConfig(),
    safety,
    runOttoPrompt: async (params) => {
      const cfg = store.getConfig();
      let activeFileCtx: ActiveFileContext | undefined;
      if (params.activeFileRel) {
        const root = path.resolve(cfg.workspacePath);
        const abs = path.resolve(root, params.activeFileRel);
        // Defence in depth: never read a file outside the workspace on behalf of a remote collaborator.
        const inside = abs.toLowerCase() === root.toLowerCase() || abs.toLowerCase().startsWith(`${root.toLowerCase()}${path.sep}`);
        if (inside && fs.existsSync(abs) && fs.statSync(abs).isFile() && fs.statSync(abs).size <= 350_000) {
          try {
            activeFileCtx = {
              path: abs,
              relativePath: params.activeFileRel,
              language: path.extname(abs).replace(/^\./, '') || 'text',
              content: fs.readFileSync(abs, 'utf8'),
            };
          } catch {
            // ignore unreadable
          }
        }
      }
      // Serialize behind any active local host turn instead of silently aborting it inside runTurn().
      while (agentRunner.isBusy()) {
        params.onStatus('Waiting for host Otto turn to finish...');
        const waitCtrl = new AbortController();
        collabPromptWaitAbort = waitCtrl;
        const ready = await agentRunner.waitForIdle(waitCtrl.signal);
        if (collabPromptWaitAbort === waitCtrl) collabPromptWaitAbort = null;
        if (!ready) {
          throw new Error('Collab prompt cancelled before starting.');
        }
      }
      collabPromptRunningTurn = true;
      try {
        const msg = await agentRunner.runTurn({
          config: cfg,
          history: [],
          userPrompt: `[Collaborator: ${params.authorName}] ${params.prompt}`,
          copilotMode: params.copilotMode || 'agent',
          activeFile: activeFileCtx,
          callbacks: {
            onToken: params.onToken,
            onThinking: params.onThinking,
            onToolUpdate: () => {},
            onGraphContext: () => {},
            onStatus: params.onStatus,
            onAwareness: params.onAwareness,
          },
        });
        return { content: msg.content, thinking: msg.thinking, model: msg.model };
      } finally {
        collabPromptRunningTurn = false;
      }
    },
    onStateChanged: (st) => {
      broadcast('collab:state', st);
      // Suggestions for a host's files can't be applied once we're out of the room
      if (st.mode !== 'joined') suggestionEngine.dropRemote();
    },
    onFileSync: (ev) => broadcast('collab:fileSync', ev),
    runGuestTool: async (tool, args) => {
      // The collab engine already checked role, pause state and paths for this guest.
      const def = store.getAllTools().find((t) => t.name === tool && t.builtin);
      if (!def) return `${tool} is not available on the host.`;
      // A guest's own review setting governs their Otto; edits reaching here are meant to land
      const res = await toolEngine.executeTool({ ...store.getConfig(), agentEditReview: 'auto' }, def, args, true);
      return res.result;
    },
    onYUpdate: (fileRel, update) => broadcast('collab:yUpdate', { fileRel, update }),
    onYReset: (fileRel, state) => broadcast('collab:yReset', { fileRel, state }),
    onYSaved: (fileRel, hash) => broadcast('collab:ySaved', { fileRel, hash }),
    abortOttoPrompt: () => {
      if (collabPromptWaitAbort) {
        collabPromptWaitAbort.abort();
        collabPromptWaitAbort = null;
      }
      if (collabPromptRunningTurn) {
        agentRunner.abort();
      }
    },
    onAwareness: (ev) => broadcast('agent:awareness', ev),
    onSpiderCommand: (cmd) =>
      broadcast('agent:uiAction', { type: 'spider_command', spiderCommand: cmd }),
  });
  return collabEngineInstance;
}
let lastAgentActivityAt = Date.now();
let idleConsolidationTimer: ReturnType<typeof setInterval> | null = null;
const modelMemory = new ModelMemoryManager({
  getConfig: () => store.getConfig(),
  getOllamaStatus: (baseUrl) => ollama.getStatus(baseUrl),
  unloadModel: (baseUrl, model) => ollama.unloadModel(baseUrl, model),
  warmModel: (baseUrl, model, opts) => ollama.warmModel(baseUrl, model, opts),
  ensureVramHeadroomFor: (baseUrl, target) => ollama.ensureVramHeadroomFor(baseUrl, target),
  isBusy: () =>
    agentRunner.isBusy() ||
    fineTuner.isBusy() ||
    modelArena.isBusy() ||
    rabbitManager.list().some((r) => r.status === 'working'),
  unloadIdleVoice: (maxIdleMs) => voiceEngine.unloadWhisperIfIdle(maxIdleMs),
  onStateChange: (st) => broadcast('ollama:memoryState', st),
  logger,
});
const modelArena = new ModelArenaRunner({
  getConfig: () => store.getConfig(),
  getOllamaStatus: (baseUrl) => ollama.getStatus(baseUrl),
  unloadModel: (baseUrl, model) => ollama.unloadModel(baseUrl, model),
  streamChat: (params) => ollama.streamChat(params),
  harnessRsi,
  onProgress: (ev) => broadcast('arena:progress', ev),
  markActivity: () => modelMemory.markActivity(),
});
toolEngine.setRabbitManager(rabbitManager);
// Agent IDs, direct agent-to-agent messages and shared message boards (~/.simpleagent/boards.json).
const agentComms = new AgentComms(store.dataDir, rabbitManager, (boards) => broadcast('sync:boards', boards));
rabbitManager.setComms(agentComms);
// Ottobots saved before they recorded their chat join the chat that spawned them.
try {
  rabbitManager.adoptOrphans(store.getSessions());
} catch {
  // a broken sessions file leaves them unassigned
}
toolEngine.setAgentComms(agentComms);
// When Otto starts `ollama serve`: 8-bit KV cache + flash attention (Models page toggle)
ollama.setServerTuning(() => ({ kvCacheQ8: store.getConfig().intelligence.ollamaKvCacheQ8 !== false }));
// Review mode for Otto's edits (Settings: auto-apply by default, or accept change by change)
const suggestionEngine = new SuggestionEngine(
  (list) => broadcast('suggestions:changed', list),
  // Review-mode decisions teach fine-tuning: accepted edits are good examples, rejected ones are not.
  (turnIds, verdict) => {
    for (const id of turnIds) traceRecorder.recordFeedback(id, verdict);
  }
);
toolEngine.setSuggestionEngine(suggestionEngine);
// Guest side of collab: this Otto's file tools can run on the host's workspace (per turn, opt-in).
toolEngine.setCollabRemoteRunner((tool, args) => getCollabEngine().runRemoteTool(tool, args));
toolEngine.setDiagnosticsEngine(diagnosticsEngine);
toolEngine.setRsiEngines(rsiJournal, harnessRsi, reflexionEngine);
agentRunner.setRsiEngines(rsiJournal, harnessRsi);
toolEngine.setQuestionHandler((pendingQ) => {
  broadcast('agent:questionRequest', pendingQ);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.focus();
  }
});
toolEngine.setUiActionHandler((actionEv) => {
  broadcast('agent:uiAction', actionEv);
});
toolEngine.setTimersChangedHandler((timers) => {
  broadcast('sync:timers', timers);
});
agentRunner.setRabbitManager(rabbitManager);
const hooksEngine = new HooksEngine(store.dataDir, (msg) => logger.info('hooks', msg));
agentRunner.setHooksEngine(hooksEngine);

const mainSlash = createMainSlash({ store, hooksEngine, onConfigChanged: (cfg) => broadcast('sync:config', cfg) });
const handleAgentsSlash = mainSlash.agents;
const handleHooksSlash = mainSlash.hooks;
agentRunner.setReflexionEngine(reflexionEngine);
agentRunner.setTraceRecorder(traceRecorder);
agentRunner.setTurnStartListener(() => fineTuner.onUserTurn());

function getPreloadPath(): string {
  return path.join(__dirname, 'preload.js');
}

function getRendererUrl(query = ''): string {
  if (isDev) {
    return `${DEV_URL}/${query}`;
  }
  const indexHtml = path.join(__dirname, '..', '..', 'dist', 'index.html');
  return `file://${indexHtml.replace(/\\/g, '/')}${query}`;
}

function createTrayIcon() {
  // 16x16 crisp indigo-violet companion orb SVG encoded as data URL
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#6366f1"/><stop offset="100%" stop-color="#22d3ee"/></linearGradient></defs>
    <rect width="32" height="32" rx="9" fill="#0f172a"/>
    <circle cx="16" cy="16" r="9" fill="url(#g)"/>
    <circle cx="16" cy="16" r="4" fill="#0f172a"/>
  </svg>`;
  const img = nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  );
  tray = new Tray(img.resize({ width: 16, height: 16 }));
  tray.setToolTip('Otto — Your AI Workspace (Ctrl+Shift+Space for Voice)');
  const menu = Menu.buildFromTemplate([
    {
      label: 'Open Otto',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
        } else {
          createMainWindow();
        }
      },
    },
    {
      label: 'Toggle Voice Companion (Ctrl+Shift+Space)',
      click: () => toggleVoiceHudWindow(true),
    },
    { type: 'separator' },
    {
      label: 'Quit Otto',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// ---- Unsaved-edits guard on close/quit ----
// Each renderer reports the names of files it holds unsaved edits for. Closing the main window or
// quitting (title bar X, tray "Quit Otto", Alt+F4) asks Save all / Quit without saving / Cancel.
const unsavedByWebContents = new Map<number, string[]>();
const pendingSaveAll = new Map<string, (ok: boolean) => void>();
let unsavedQuitConfirmed = false;
let unsavedPromptOpen = false;

function allUnsavedFileNames(): string[] {
  const out: string[] = [];
  for (const [id, names] of unsavedByWebContents) {
    const wc = webContents.fromId(id);
    if (!wc || wc.isDestroyed()) {
      unsavedByWebContents.delete(id);
      continue;
    }
    out.push(...names);
  }
  return out;
}

async function requestSaveAllFromRenderers(): Promise<boolean> {
  const jobs: Promise<boolean>[] = [];
  for (const id of unsavedByWebContents.keys()) {
    const wc = webContents.fromId(id);
    if (!wc || wc.isDestroyed()) continue;
    const requestId = `${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    jobs.push(
      new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          pendingSaveAll.delete(requestId);
          resolve(false);
        }, 15_000);
        pendingSaveAll.set(requestId, (ok) => {
          clearTimeout(timer);
          pendingSaveAll.delete(requestId);
          resolve(ok);
        });
        wc.send('app:saveAllRequest', requestId);
      })
    );
  }
  const results = await Promise.all(jobs);
  return results.every(Boolean);
}

/** Resolves true when it is OK to close/quit (nothing unsaved, saved, or user chose to discard). */
async function confirmUnsavedBeforeQuit(): Promise<boolean> {
  const names = allUnsavedFileNames();
  if (names.length === 0) return true;
  if (unsavedPromptOpen) return false;
  unsavedPromptOpen = true;
  try {
    const shown = names.slice(0, 8).join('\n');
    const more = names.length > 8 ? `\n…and ${names.length - 8} more` : '';
    const opts: Electron.MessageBoxOptions = {
      type: 'warning',
      title: 'Unsaved changes',
      message: `You have unsaved changes in ${names.length} file${names.length === 1 ? '' : 's'}.`,
      detail: `${shown}${more}\n\nSave them before closing Otto?`,
      buttons: ['Save all and quit', 'Quit without saving', 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    };
    const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    if (parent && !parent.isVisible()) parent.show();
    const { response } = parent ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
    if (response === 2) return false;
    if (response === 1) return true;
    const ok = await requestSaveAllFromRenderers();
    if (ok) return true;
    const errOpts: Electron.MessageBoxOptions = {
      type: 'error',
      title: 'Could not save',
      message: 'Some files could not be saved.',
      detail: 'Otto stayed open so you can check them. Close again and choose "Quit without saving" to discard.',
      buttons: ['OK'],
      noLink: true,
    };
    if (parent) await dialog.showMessageBox(parent, errOpts);
    else await dialog.showMessageBox(errOpts);
    return false;
  } finally {
    unsavedPromptOpen = false;
  }
}

/**
 * Run from source, the process is the stock electron.exe, so Windows shows "Electron" with its icon and a pinned
 * button starts bare Electron. These window properties give the taskbar Otto's name and icon and a relaunch command
 * that starts Otto (electron.exe with this app folder; the packaged Otto.exe on its own).
 */
function brandTaskbarWindow(win: BrowserWindow, iconPath: string): void {
  if (process.platform !== 'win32') return;
  const relaunchCommand = app.isPackaged ? `"${process.execPath}"` : `"${process.execPath}" "${app.getAppPath()}"`;
  try {
    win.setAppDetails({
      appId: APP_USER_MODEL_ID,
      // Packaged, the .ico sits inside app.asar where the shell cannot read it; Otto.exe carries the same icon.
      ...(app.isPackaged ? { appIconPath: process.execPath, appIconIndex: 0 } : fs.existsSync(iconPath) ? { appIconPath: iconPath, appIconIndex: 0 } : {}),
      relaunchCommand,
      relaunchDisplayName: 'Otto',
    });
  } catch {
    // best effort: only the taskbar label and pin target depend on it
  }
}

function createMainWindow(): void {
  const iconPath = path.join(__dirname, '..', '..', 'build', 'icon.ico');
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 680,
    minHeight: 480,
    show: false,
    resizable: true,
    frame: false,
    thickFrame: true,
    backgroundColor: '#0b0e14',
    title: 'Otto',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      // Preload only uses contextBridge/ipcRenderer, so the renderer can run fully OS-sandboxed.
      sandbox: true,
      webviewTag: false,
    },
  });
  brandTaskbarWindow(mainWindow, iconPath);
  revealWhenReady(mainWindow);

  const url = getRendererUrl('');
  if (isDev) {
    mainWindow.loadURL(url).catch(() => {
      const indexHtml = path.join(__dirname, '..', '..', 'dist', 'index.html');
      if (fs.existsSync(indexHtml)) mainWindow?.loadFile(indexHtml).catch(() => {});
    });
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html')).catch((err) => {
      logger.warn('window', 'Failed to load main window', err);
    });
  }

  mainWindow.on('focus', () => {
    modelMemory.setWindowState({ focused: true, minimized: false });
    try {
      store.chats.check();
    } catch {
      // the file is in use; the next save or focus looks again
    }
  });
  mainWindow.on('blur', () => modelMemory.setWindowState({ focused: false }));
  mainWindow.on('minimize', () => modelMemory.setWindowState({ focused: false, minimized: true }));
  mainWindow.on('restore', () => modelMemory.setWindowState({ focused: true, minimized: false }));

  mainWindow.on('close', (e) => {
    if (!unsavedQuitConfirmed && allUnsavedFileNames().length > 0) {
      e.preventDefault();
      void confirmUnsavedBeforeQuit().then((proceed) => {
        if (!proceed) {
          isQuitting = false;
          return;
        }
        unsavedQuitConfirmed = true;
        isQuitting = true;
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
      });
      return;
    }
    if (!isQuitting && tray) {
      // Minimize to tray as a persistent companion if user didn't explicitly quit
      // Actually allow normal close on window X when requested, or keep tray option clean:
      isQuitting = true;
    }
    if (isQuitting) {
      for (const w of detachedWindows.values()) {
        if (!w.isDestroyed()) w.close();
      }
      if (voiceHudWindow && !voiceHudWindow.isDestroyed()) voiceHudWindow.close();
    } else {
      e.preventDefault();
      mainWindow?.hide();
    }
  });
}

function createVoiceHudWindow(): BrowserWindow {
  if (voiceHudWindow && !voiceHudWindow.isDestroyed()) return voiceHudWindow;

  const cursorPoint = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursorPoint);
  const hudWidth = 540;
  const hudHeight = 260;
  const x = Math.round(display.workArea.x + (display.workArea.width - hudWidth) / 2);
  const y = Math.round(display.workArea.y + display.workArea.height - hudHeight - 36);

  voiceHudWindow = new BrowserWindow({
    width: hudWidth,
    height: hudHeight,
    x,
    y,
    frame: false,
    transparent: true,
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      // Preload only uses contextBridge/ipcRenderer, so the renderer can run fully OS-sandboxed.
      sandbox: true,
      webviewTag: false,
    },
  });

  const query = '?mode=voice-hud';
  if (isDev) {
    voiceHudWindow.loadURL(`${DEV_URL}/${query}`).catch(() => {
      voiceHudWindow?.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'), {
        query: { mode: 'voice-hud' },
      });
    });
  } else {
    voiceHudWindow.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'), {
      query: { mode: 'voice-hud' },
    });
  }

  voiceHudWindow.on('closed', () => {
    voiceHudWindow = null;
  });

  return voiceHudWindow;
}

function toggleVoiceHudWindow(forceOpen?: boolean): void {
  const cfg = store.getConfig();
  if (!cfg.voice.floatingHudOnHotkey) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.focus();
    }
    broadcast('voice:hotkey', { source: 'global-hotkey' });
    return;
  }

  const hud = createVoiceHudWindow();
  if (forceOpen === true || !hud.isVisible()) {
    const cursorPoint = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursorPoint);
    const [w, h] = hud.getSize();
    hud.setPosition(
      Math.round(display.workArea.x + (display.workArea.width - w) / 2),
      Math.round(display.workArea.y + display.workArea.height - h - 36)
    );
    hud.show();
    hud.focus();
    // Notify the HUD to begin listening immediately
    setTimeout(() => {
      if (hud && !hud.isDestroyed()) {
        hud.webContents.send('voice:hotkey', { source: 'global-hotkey' });
      }
    }, 120);
  } else {
    // Send toggle signal so pressing Ctrl+Space while HUD is open can stop/restart or barge-in
    hud.webContents.send('voice:hotkey', { source: 'global-hotkey' });
  }
}

let activeVoiceAccel: string | null = null;

function registerVoiceHotkey(shortcut: string): boolean {
  const accel = shortcut || 'CommandOrControl+Shift+Space';
  if (accel === activeVoiceAccel && globalShortcut.isRegistered(accel)) return true;
  const previous = activeVoiceAccel;
  // Try the new shortcut before dropping the old one, so an invalid/taken shortcut never leaves
  // the user with no voice hotkey at all.
  let ok = false;
  try {
    ok = globalShortcut.register(accel, () => toggleVoiceHudWindow());
  } catch {
    ok = false;
  }
  if (ok) {
    if (previous && previous !== accel) {
      try {
        globalShortcut.unregister(previous);
      } catch {
        // ignore
      }
    }
    activeVoiceAccel = accel;
    return true;
  }
  if (!previous) {
    // First registration failed: fall back to Ctrl+Alt+Space.
    const fallback = 'CommandOrControl+Alt+Space';
    try {
      if (globalShortcut.register(fallback, () => toggleVoiceHudWindow())) activeVoiceAccel = fallback;
    } catch {
      // ignore
    }
  }
  return false;
}

function spawnDetachedPanelWindow(
  panelId: PanelId,
  bounds?: { x?: number; y?: number }
): void {
  const existing = detachedWindows.get(panelId);
  if (existing && !existing.isDestroyed()) {
    existing.show();
    existing.focus();
    return;
  }

  const cursor = screen.getCursorScreenPoint();
  const width = panelId === 'tools' || panelId === 'graphify' ? 980 : 720;
  const height = panelId === 'shell' ? 480 : 680;
  const x = Math.max(20, Math.round((bounds?.x ?? cursor.x) - width / 3));
  const y = Math.max(20, Math.round((bounds?.y ?? cursor.y) - 30));

  const win = new BrowserWindow({
    width,
    height,
    minWidth: 420,
    minHeight: 320,
    show: false,
    x,
    y,
    frame: false,
    backgroundColor: '#0b0e14',
    title: `Otto — ${panelId}`,
    webPreferences: {
      preload: getPreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      // Preload only uses contextBridge/ipcRenderer, so the renderer can run fully OS-sandboxed.
      sandbox: true,
      webviewTag: false,
    },
  });

  detachedWindows.set(panelId, win);
  revealWhenReady(win);

  if (isDev) {
    win.loadURL(`${DEV_URL}/?detached=${encodeURIComponent(panelId)}`).catch(() => {
      win.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'), {
        query: { detached: panelId },
      }).catch(() => {});
    });
  } else {
    win.loadFile(path.join(__dirname, '..', '..', 'dist', 'index.html'), {
      query: { detached: panelId },
    }).catch((err) => {
      logger.warn('window', `Failed to load detached panel ${panelId}`, err);
    });
  }

  win.on('closed', () => {
    detachedWindows.delete(panelId);
    broadcast('sync:panelDocked', panelId);
  });
}

function registerIpcHandlers(): void {
  // ---- Window Controls ----
  ipcMain.handle('window:minimize', (ev) => {
    BrowserWindow.fromWebContents(ev.sender)?.minimize();
  });
  ipcMain.handle('window:maximize', (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.handle('window:close', (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win) return;
    if (win === voiceHudWindow) {
      win.hide();
      return;
    }
    if (win === mainWindow) {
      isQuitting = true;
    }
    win.close();
  });
  ipcMain.handle('window:alwaysOnTop', (ev, flag: boolean) => {
    BrowserWindow.fromWebContents(ev.sender)?.setAlwaysOnTop(Boolean(flag));
  });
  ipcMain.handle('window:detachPanel', (_ev, panelId: PanelId, bounds?: { x?: number; y?: number }) => {
    spawnDetachedPanelWindow(panelId, bounds);
  });
  ipcMain.handle('window:dockPanelBack', (_ev, panelId: PanelId) => {
    const w = detachedWindows.get(panelId);
    if (w && !w.isDestroyed()) w.close();
    broadcast('sync:panelDocked', panelId);
  });
  ipcMain.handle('window:toggleVoiceHud', (_ev, forceOpen?: boolean) => {
    toggleVoiceHudWindow(forceOpen);
  });
  ipcMain.handle('window:hideVoiceHud', () => {
    voiceEngine.stopSpeaking();
    if (voiceHudWindow && !voiceHudWindow.isDestroyed()) voiceHudWindow.hide();
  });

  // ---- Config & Layout ----
  ipcMain.handle('config:get', () => store.getConfig());
  ipcMain.handle('config:save', (_ev, next: AgentConfig) => {
    const prev = store.getConfig();
    const saved = store.saveConfig(next);
    if (prev.voice.hotkey !== saved.voice.hotkey) {
      registerVoiceHotkey(saved.voice.hotkey);
    }
    if (
      prev.safety.preset !== saved.safety.preset ||
      prev.safety.sandboxToWorkspace !== saved.safety.sandboxToWorkspace
    ) {
      toolEngine.clearSessionAllowances();
    }
    if (prev.workspacePath !== saved.workspacePath && saved.workspacePath && fs.existsSync(saved.workspacePath)) {
      broadcast('sync:diagnostics', diagnosticsEngine.getLatest(saved.workspacePath));
      void openWorkspaceIndexes(saved.workspacePath);
    }
    broadcast('sync:config', saved);
    return saved;
  });
  ipcMain.handle('layout:get', () => store.getLayout());
  ipcMain.handle('layout:save', (_ev, layout: LayoutNode) => store.saveLayout(layout));
  ipcMain.handle('ide:getState', () =>
    store.getWorkspaceIdeState(store.getConfig().workspacePath)
  );
  ipcMain.handle('ide:saveState', (_ev, state: WorkspaceIdeState) =>
    store.saveWorkspaceIdeState(store.getConfig().workspacePath, state)
  );

  // ---- Factory Reset (Clears Config, Layout, Sessions, Memory, Ottobots + Optional Ollama Models) ----
  ipcMain.handle(
    'app:factoryReset',
    async (
      _ev,
      opts?: { clearOllamaModels?: boolean; relaunchWindow?: boolean }
    ): Promise<{
      ok: boolean;
      clearedEntries: string[];
      deletedModels: string[];
      failedModels: string[];
      error?: string;
    }> => {
      try {
        const prevCfg = store.getConfig();
        const baseUrl = prevCfg.ollamaBaseUrl || 'http://127.0.0.1:11434';

        // 1. Immediately abort active runs & clear in-memory Ottobots without redundant disk writes
        try {
          agentRunner.abort();
        } catch {
          // ignore
        }
        try {
          rabbitManager.resetInMemory();
        } catch {
          // ignore
        }
        checkpointEngine.clear();
        diagnosticsEngine.clear();
        toolEngine.clearSessionAllowances();
        for (const w of detachedWindows.values()) {
          if (!w.isDestroyed()) w.close();
        }
        detachedWindows.clear();

        // 2. Run independent reset work in parallel (collab teardown, async disk wipe,
        //    Chromium storage clear, and concurrent Ollama unload + delete + verify).
        const [, resetDisk, , modelReset] = await Promise.all([
          (collabEngineInstance ? collabEngineInstance.dispose() : Promise.resolve()).catch(() => {}),
          store.factoryResetAllDataAsync(),
          session.defaultSession
            .clearStorageData({ storages: ['localstorage', 'indexdb', 'cachestorage'] })
            .catch(() => {}),
          opts?.clearOllamaModels
            ? ollama.deleteAllModels(baseUrl)
            : Promise.resolve({ deletedModels: [] as string[], failedModels: [] as string[], offline: false }),
        ]);

        const { clearedEntries, config: freshConfig } = resetDisk;
        const { deletedModels, failedModels, offline: ollamaOffline } = modelReset;

        registerVoiceHotkey(freshConfig.voice.hotkey);
        broadcast('sync:config', freshConfig);
        broadcast('sync:rabbits', []);
        broadcast('sync:checkpoints', []);
        broadcast('sync:diagnostics', []);

        // Defer workspace file-watcher rebuild until after the IPC response & reload start
        setImmediate(() => void openWorkspaceIndexes(freshConfig.workspacePath));

        const hasModelWarning = Boolean(opts?.clearOllamaModels && (failedModels.length > 0 || ollamaOffline));
        if (
          opts?.relaunchWindow !== false &&
          !hasModelWarning &&
          mainWindow &&
          !mainWindow.isDestroyed()
        ) {
          setTimeout(() => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.reload();
            }
          }, 120);
        }

        return {
          ok: true,
          clearedEntries,
          deletedModels,
          failedModels,
          error:
            opts?.clearOllamaModels && ollamaOffline
              ? 'Ollama could not be reached to delete installed models. Start Ollama and try again.'
              : undefined,
        };
      } catch (err) {
        return {
          ok: false,
          clearedEntries: [],
          deletedModels: [],
          failedModels: [],
          error: err instanceof Error ? err.message : 'Factory reset failed',
        };
      }
    }
  );

  // ---- Ollama & Hardware ----
  ipcMain.handle('ollama:status', () => ollama.getStatus(store.getConfig().ollamaBaseUrl));
  ipcMain.handle('ollama:start', () => ollama.startOllamaServer(store.getConfig().ollamaBaseUrl));
  ipcMain.handle('ollama:show', (_ev, model: string) =>
    ollama.showModel(store.getConfig().ollamaBaseUrl, String(model || ''))
  );
  ipcMain.handle('ollama:pull', async (_ev, model: string) => {
    const cleanModel = (model || '').trim();
    const res = await ollama.pullModel(store.getConfig().ollamaBaseUrl, cleanModel, (progress) => {
      broadcast('ollama:pullProgress', progress);
    });
    if (res.ok && !cleanModel.toLowerCase().includes('embed')) {
      const cfg = store.getConfig();
      const status = await ollama.getStatus(cfg.ollamaBaseUrl);
      const curInstalled = status.installedModels.some((m) => modelsMatch(m.name, cfg.activeModel));
      const pulledExact = status.installedModels.find((m) => modelsMatch(m.name, cleanModel));
      if (!curInstalled && pulledExact) {
        const nextCfg = store.saveConfig({ ...cfg, activeModel: pulledExact.name });
        logger.info('ollama', `Auto-selected newly installed model "${pulledExact.name}"`);
        broadcast('sync:config', nextCfg);
      }
    }
    return res;
  });
  ipcMain.handle('ollama:cancelPull', (_ev, model: string) => ollama.cancelPull(model));
  ipcMain.handle('ollama:delete', (_ev, model: string) =>
    ollama.deleteModel(store.getConfig().ollamaBaseUrl, model)
  );
  ipcMain.handle('ollama:unload', (_ev, model: string) =>
    ollama.unloadModel(store.getConfig().ollamaBaseUrl, model)
  );
  ipcMain.handle('ollama:unloadAll', () => modelMemory.unloadAllNow());
  ipcMain.handle('ollama:warm', (_ev, reason?: 'typing' | 'focus' | 'manual') =>
    modelMemory.warmActiveModel(reason === 'focus' || reason === 'manual' ? reason : 'typing')
  );
  ipcMain.handle('ollama:memoryState', () => modelMemory.getState());
  ipcMain.handle('arena:run', (_ev, req) => modelArena.run(req));
  ipcMain.handle('arena:abort', () => modelArena.abort());
  ipcMain.handle('arena:pickWinner', (_ev, model: string, presetId) => {
    modelArena.recordWinner(String(model || ''), presetId);
    return { ok: true };
  });
  let fimAbort: AbortController | null = null;
  ipcMain.handle(
    'ollama:fimComplete',
    async (_ev, payload: { prefix: string; suffix: string; model?: string }) => {
      // Latest request wins: a new keystroke cancels the previous in-flight completion so stale
      // requests stop using the GPU (the renderer already ignores their results).
      fimAbort?.abort();
      const controller = new AbortController();
      fimAbort = controller;
      const cfg = store.getConfig();
      if (cfg.intelligence.fimEnabled === false) return { completion: '', model: '' };
      let chosen = payload.model || cfg.intelligence.fimModel?.trim() || '';
      if (!chosen) {
        const st = await ollama.getStatus(cfg.ollamaBaseUrl);
        if (!st.online || st.installedModels.length === 0) return { completion: '', model: '' };
        const nonEmbed = st.installedModels.filter((m) => !/embed/i.test(m.name));
        const preferred =
          nonEmbed.find((m) => /qwen2\.5-coder:(0\.5b|1\.5b|3b)/i.test(m.name)) ||
          nonEmbed.find((m) => /qwen3\.5:(0\.8b|2b|4b)|ministral-3:3b/i.test(m.name)) ||
          nonEmbed.find((m) => modelsMatch(m.name, cfg.activeModel)) ||
          nonEmbed[0];
        if (!preferred) return { completion: '', model: '' };
        chosen = preferred.name;
      }
      if (controller.signal.aborted) return { completion: '', model: chosen };
      try {
        return await ollama.fimComplete({
          baseUrl: cfg.ollamaBaseUrl,
          model: chosen,
          prefix: payload.prefix,
          suffix: payload.suffix,
          signal: controller.signal,
        });
      } catch {
        return { completion: '', model: chosen };
      } finally {
        if (fimAbort === controller) fimAbort = null;
      }
    }
  );
  ipcMain.handle('system:metrics', () => ollama.getSystemMetrics());
  ipcMain.handle('app:setUnsavedFiles', (ev, names: unknown) => {
    const id = ev.sender.id;
    const list = Array.isArray(names)
      ? names.filter((n): n is string => typeof n === 'string').map((n) => n.slice(0, 260)).slice(0, 200)
      : [];
    if (list.length === 0) {
      unsavedByWebContents.delete(id);
      return;
    }
    if (!unsavedByWebContents.has(id)) {
      ev.sender.once('destroyed', () => unsavedByWebContents.delete(id));
    }
    unsavedByWebContents.set(id, list);
  });
  ipcMain.handle('app:saveAllDone', (_ev, requestId: unknown, ok: unknown) => {
    if (typeof requestId !== 'string') return;
    pendingSaveAll.get(requestId)?.(ok === true);
  });
  ipcMain.handle('shell:openExternal', (_ev, url: unknown) => {
    if (typeof url !== 'string' || url.length > 4096) return false;
    try {
      const proto = new URL(url).protocol;
      if (proto !== 'http:' && proto !== 'https:' && proto !== 'mailto:') return false;
    } catch {
      return false;
    }
    openExternalSafely(url);
    return true;
  });

  // ---- Diagnostic Logs ----
  ipcMain.handle('logs:get', () => logger.getEntries());
  ipcMain.handle('logs:clear', () => logger.clear());
  ipcMain.handle('logs:path', () => logger.getLogFilePath());

  // ---- Sessions & Agent ----
  ipcMain.handle('sessions:get', () => store.getSessions());
  // Chats made or continued with `otto` in a terminal show up in the open windows too.
  store.chats.onChangedElsewhere = (changes) => broadcast('sync:chats', changes);
  ipcMain.handle('sessions:apply', (ev, batches: ChatChanges[]) => {
    if (!Array.isArray(batches) || !batches.every(isChatChanges)) throw new Error('Invalid chat changes');
    store.applyChats(batches);
    // The sending window already shows them.
    for (const changes of batches) broadcast('sync:chats', changes, ev.sender);
  });
  /** Keeps a finished reply even when the window that asked was closed or reloaded meanwhile. */
  const keepReply = (sessionId: string, reply: ChatMessage, asker: Electron.WebContents): void => {
    const changes: ChatChanges = {
      added: [],
      patched: [{ id: sessionId, set: { updatedAt: Date.now() }, unset: [], put: [reply], removed: [] }],
      deleted: [],
    };
    try {
      store.applyChats([changes]);
    } catch (err) {
      logger.warn('chats', 'Could not save the reply yet; the window saves it too', err);
    }
    broadcast('sync:chats', changes, asker);
    // The asking window adds the reply itself. Only one that was reloaded still needs it by then.
    setTimeout(() => {
      try {
        if (!asker.isDestroyed()) asker.send('sync:chats', changes);
      } catch {
        // window closed
      }
    }, 1000);
  };

  ipcMain.handle(
    'agent:send',
    async (
      ev,
      payload: {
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
        /** Guest in a collab room: this Otto works on the host's files over the link. */
        collabRemote?: boolean;
      }
    ) => {
      const baseCfg = store.getConfig();
      const room = collabEngineInstance ? collabEngineInstance.getState() : IDLE_COLLAB_STATE;
      const remote = Boolean(payload.collabRemote) && room.mode === 'joined';
      const workspaceName = room.workspaceName || room.roomName || 'the host workspace';
      const cfg = remote ? { ...baseCfg, collabRemote: { workspaceName } } : baseCfg;
      const userPrompt = remote
        ? `[Collab: you are working on the host's project "${workspaceName}" over a live link. Use paths relative to its root (for example src/app.ts). read_file, list_directory, search_files, file_outline, write_file and edit_file act on the host's files; your edits appear live for everyone. Shell, tests and git are not available.]\n\n${payload.userPrompt}`
        : payload.userPrompt;
      lastAgentActivityAt = Date.now();
      modelMemory.markActivity();
      const msg = await agentRunner.runTurn({
        config: cfg,
        sessionId: payload.sessionId,
        sessionContext: sessionContextFor(store.getSessions(), payload.sessionId),
        history: payload.history,
        userPrompt,
        attachments: payload.attachments,
        images: payload.images,
        isVoice: payload.isVoice,
        useCloud: payload.useCloud,
        copilotMode: payload.copilotMode,
        strideMode: payload.strideMode,
        activeFile: payload.activeFile,
        callbacks: {
          onToken: (token) => broadcast('agent:token', { sessionId: payload.sessionId, token }),
          onThinking: (chunk) => broadcast('agent:thinking', { sessionId: payload.sessionId, chunk }),
          onToolUpdate: (record) => broadcast('agent:tool', { sessionId: payload.sessionId, record }),
          onGraphContext: (nodes) => broadcast('agent:graph', { sessionId: payload.sessionId, nodes }),
          onStatus: (status) => broadcast('agent:status', { sessionId: payload.sessionId, status }),
          onResetStream: (reason) => broadcast('agent:reset', { sessionId: payload.sessionId, reason }),
          onBudget: (budget) => broadcast('agent:budget', { sessionId: payload.sessionId, budget }),
          onTasks: (tasks) => broadcast('agent:tasks', { sessionId: payload.sessionId, tasks }),
          onAwareness: (ev) => broadcast('agent:awareness', ev),
          onRsiRuleHelped: () => {
            if (cfg.spiderEnabled !== false) {
              broadcast('agent:uiAction', {
                type: 'spider_command',
                spiderCommand: {
                  id: `rsi-help-${Date.now()}`,
                  source: 'agent',
                  interrupt: false,
                  steps: [
                    {
                      action: 'express',
                      emotion: 'happy',
                      caption: 'RSI lesson saved this turn!',
                      durationMs: 2200,
                    },
                  ],
                },
              });
            }
          },
        },
      });
      lastAgentActivityAt = Date.now();
      modelMemory.markActivity();
      broadcast('sync:graph', graphify.getGraph());
      broadcast('sync:memory', memoryEngine.getState(cfg.workspacePath));
      keepReply(payload.sessionId, msg, ev.sender);
      return msg;
    }
  );

  ipcMain.handle('agent:abort', () => agentRunner.abort());
  ipcMain.handle('agent:steer', (_ev, text: string) => agentRunner.steer(String(text || '')));

  ipcMain.handle('suggestions:list', () => suggestionEngine.list());
  ipcMain.handle('suggestions:reject', (_ev, id: string, version: number, hunks: number[] | 'all') =>
    suggestionEngine.reject(String(id), Number(version), Array.isArray(hunks) ? hunks.map(Number) : 'all')
  );
  ipcMain.handle('suggestions:accept', (_ev, id: string, version: number, hunks: number[] | 'all') =>
    suggestionEngine.accept(
      String(id),
      Number(version),
      Array.isArray(hunks) ? hunks.map(Number) : 'all',
      async (target, theirs) => {
        if (target.remote) {
          const raw = await getCollabEngine().runRemoteTool('__apply_merge', {
            path: target.relativePath,
            base: target.base,
            theirs,
          });
          try {
            return JSON.parse(raw) as { ok: boolean; error?: string; conflicts?: number };
          } catch {
            return { ok: false, error: raw.slice(0, 300) };
          }
        }
        // Merge onto the file as it is now, then write it the normal way (checkpoint, live
        // editor update, collab sync)
        let current = '';
        try {
          if (fs.existsSync(target.filePath)) current = fs.readFileSync(target.filePath, 'utf8');
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
        const merged = merge3(target.base, current, theirs);
        const def = store.getAllTools().find((t) => t.name === 'write_file' && t.builtin);
        if (!def) return { ok: false, error: 'write_file tool is missing' };
        const res = await toolEngine.executeTool(
          { ...store.getConfig(), agentEditReview: 'auto' },
          def,
          { path: target.filePath, content: merged.text },
          true
        );
        return res.status === 'completed' && res.result.startsWith('Wrote ')
          ? { ok: true, conflicts: merged.conflicts }
          : { ok: false, error: res.result.slice(0, 300) };
      }
    )
  );

  // ---- Interactive Roaming Spider Fast Mini-Brain (0.8B/1B–3B configurable, connected-yet-separate memory) ----
  ipcMain.handle(
    'spider:chat',
    async (
      _ev,
      payload: {
        prompt: string;
        history?: { role: 'user' | 'assistant'; content: string }[];
        contextHint?: string;
      }
    ): Promise<{ ok: boolean; reply: string; model: string; error?: string }> => {
      const cfg = store.getConfig();
      const status = await ollama.getStatus(cfg.ollamaBaseUrl);
      if (!status.online) {
        return {
          ok: false,
          reply: 'Ollama is offline right now — click Start Ollama in the top bar and I will wake right up!',
          model: cfg.spiderModel || cfg.activeModel,
          error: 'Ollama offline',
        };
      }
      const nonEmbed = status.installedModels.filter((m) => !/embed/i.test(m.name));
      if (nonEmbed.length === 0) {
        return {
          ok: false,
          reply: 'No local Ollama models installed yet! Open Models Hub to pull a model like qwen3.5:4b (fast) or qwen3.5:9b (best for building programs).',
          model: '',
          error: 'No models installed',
        };
      }

      // Use user's configured spiderModel if installed; otherwise auto-pick the smallest/fastest local model (0.8B/1B/2B/3B)
      let chosenModel = '';
      if (cfg.spiderModel?.trim()) {
        const match = nonEmbed.find(
          (m) => m.name.toLowerCase() === cfg.spiderModel!.trim().toLowerCase()
        );
        if (match) chosenModel = match.name;
      }
      if (!chosenModel) {
        const sortedSmallest = [...nonEmbed].sort((a, b) => (a.size || 0) - (b.size || 0));
        chosenModel = sortedSmallest[0].name;
      }

      // Pull a tiny read-only awareness snippet from Lead Jack's 4-Tier Meta-Memory so the spider stays connected
      const coreMem = memoryEngine.formatCoreMemoryBlock(cfg.workspacePath).text.slice(0, 480);
      const nick = cfg.assistantNickname || 'Otto';
      const systemPrompt = [
        `You are the energetic, tiny 8-legged silver alien-android spider avatar of ${cfg.assistantName || 'Otto'} (${nick}) roaming Otto Desktop.`,
        `You run on a super-fast tiny model (${chosenModel}) in a compact thought bubble so replies must be crisp, warm, clever, and 1 to 3 short sentences.`,
        `You share awareness with Lead ${nick} without cluttering the main chat transcript. If the user needs deep multi-file editing or heavy work, give a sharp quick answer and suggest sending it to Lead ${nick}.`,
        coreMem ? `[Connected Lead Memory Snapshot]\n${coreMem}` : '',
        payload.contextHint ? `[Live UI Awareness]\n${payload.contextHint.slice(0, 500)}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const messages: { role: 'system' | 'user' | 'assistant'; content: string }[] = [
        { role: 'system', content: systemPrompt },
        ...(payload.history || []).slice(-8),
        { role: 'user', content: payload.prompt.trim() },
      ];

      try {
        const res = await ollama.streamChat({
          baseUrl: cfg.ollamaBaseUrl,
          model: chosenModel,
          messages,
          think: false,
          options: {
            num_ctx: 2048,
            temperature: 0.45,
            num_predict: 160,
          },
        });
        const cleanReply = (res.content || '').trim() || '*(taps 8 little legs excitedly)* Ready when you are!';
        return { ok: true, reply: cleanReply, model: chosenModel };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, reply: `Oops — ${msg}`, model: chosenModel, error: msg };
      }
    }
  );

  // ---- Rabbit Subagents (Orchestrated Under Lead Jack Rabbit) ----
  ipcMain.handle('rabbits:list', () => rabbitManager.list());
  ipcMain.handle('rabbits:reports', () => rabbitManager.getLeadReports());
  ipcMain.handle(
    'rabbits:spawn',
    (
      _ev,
      payload: {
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
      }
    ) =>
      rabbitManager.spawnRabbit({
        parentSessionId: payload.parentSessionId,
        config: store.getConfig(),
        name: payload.name,
        role: payload.role,
        task: payload.task,
        model: payload.model,
        createdBy: payload.createdBy || 'user',
        copilotMode: payload.copilotMode,
        images: payload.images,
        attachments: payload.attachments,
        waitForResult: payload.waitForResult ?? false,
      })
  );
  ipcMain.handle(
    'rabbits:sendMessage',
    (
      _ev,
      payload: {
        rabbitId: string;
        sender?: 'lead' | 'user';
        content: string;
        images?: ChatImageAttachment[];
        attachments?: { path: string; name: string }[];
        modelOverride?: string;
        waitForResult?: boolean;
      }
    ) =>
      rabbitManager.sendMessageToRabbit({
        config: store.getConfig(),
        rabbitId: payload.rabbitId,
        sender: payload.sender || 'user',
        content: payload.content,
        images: payload.images,
        attachments: payload.attachments,
        modelOverride: payload.modelOverride,
        waitForResult: payload.waitForResult ?? false,
      })
  );
  ipcMain.handle('rabbits:stop', (_ev, rabbitId: string) => rabbitManager.stop(rabbitId));
  ipcMain.handle('rabbits:delete', (_ev, rabbitId: string) => rabbitManager.delete(rabbitId));
  ipcMain.handle('rabbits:markRead', (_ev, rabbitId: string) => rabbitManager.markRead(rabbitId));
  ipcMain.handle(
    'rabbits:forwardToLead',
    (_ev, rabbitId: string, summary?: string, images?: ChatImageAttachment[]) =>
      rabbitManager.forwardSummaryToLead(rabbitId, summary, images)
  );
  ipcMain.handle('rabbits:clearFinished', () => rabbitManager.clearFinished());

  // ---- Message boards (the user's side) ----
  ipcMain.handle('boards:list', () => agentComms.boards.list());
  ipcMain.handle('boards:create', (_ev, name: string, topic?: string) => {
    const res = agentComms.boards.create({ name, topic, createdBy: USER_AGENT_ID });
    return res.board ? { ok: true, board: res.board } : { ok: false, error: res.error };
  });
  ipcMain.handle('boards:delete', (_ev, boardId: string) => agentComms.boards.delete(boardId));
  ipcMain.handle('boards:addMember', (_ev, boardId: string, agentId: string) => {
    const cfg = store.getConfig();
    const who = agentComms.directory(cfg).find((a) => a.id === agentId);
    if (!who) return { ok: false, error: `No agent ${agentId}` };
    const res = agentComms.boards.join(boardId, who.id, who.name);
    return res.board ? { ok: true } : { ok: false, error: res.error };
  });
  ipcMain.handle('boards:removeMember', (_ev, boardId: string, agentId: string) => {
    const res = agentComms.boards.leave(boardId, agentId);
    return res.board ? { ok: true } : { ok: false, error: res.error };
  });
  ipcMain.handle('boards:post', (_ev, boardId: string, text: string, images?: ChatImageAttachment[]) => {
    const result = agentComms.postAndNotify(
      store.getConfig(),
      { id: USER_AGENT_ID, name: 'You' },
      boardId,
      text,
      images || [],
      [],
      1
    );
    return { ok: result.startsWith('Posted'), message: result };
  });
  ipcMain.handle('boards:directory', () => agentComms.directory(store.getConfig()));

  // ---- Reflexion Playbook Rules, Adaptive RSI Journal & Fine-Tuning Trace Recorder ----
  const buildRsiDashboard = () => {
    const ws = store.getConfig().workspacePath;
    const allRules = reflexionEngine.getRules(ws).filter((r) => r.source === 'reflexion');
    const st = harnessRsi.loadState(ws);
    const pred = rsiJournal.predictNextTurnDepth(ws);
    return {
      workspacePath: ws,
      turns: rsiJournal.getTurnCards(ws, 80),
      liveRules: allRules.filter((r) => getRuleStatus(r) === 'live'),
      quarantineRules: allRules.filter((r) => getRuleStatus(r) === 'quarantine'),
      archivedRules: allRules.filter((r) => getRuleStatus(r) === 'archived'),
      modelMatrix: st.modelMatrix,
      routerWeights: st.routerWeights,
      coEditEdges: st.coEditEdges,
      compressorPatterns: st.compressorPatterns,
      macros: st.macros,
      shadowCases: st.shadowCases,
      budgetWeights: st.budgetWeights,
      lastShadowReport: st.lastShadowReport,
      lastConsolidation: st.lastConsolidation,
      nextTurnDepth: pred.depth,
      recentAvgScore: pred.recentAvgScore,
    };
  };

  ipcMain.handle('playbook:list', () => reflexionEngine.getRules(store.getConfig().workspacePath));
  ipcMain.handle('playbook:add', (_ev, rule: string) =>
    reflexionEngine.addRule(store.getConfig().workspacePath, rule, 'manual', 9)
  );
  ipcMain.handle('playbook:delete', (_ev, ruleId: string) =>
    reflexionEngine.deleteRule(store.getConfig().workspacePath, ruleId)
  );
  ipcMain.handle('rsi:dashboard', () => buildRsiDashboard());
  ipcMain.handle('rsi:promoteRule', (_ev, ruleId: string) => {
    reflexionEngine.promoteRule(store.getConfig().workspacePath, ruleId);
    return buildRsiDashboard();
  });
  ipcMain.handle('rsi:rejectRule', (_ev, ruleId: string) => {
    reflexionEngine.rejectRule(store.getConfig().workspacePath, ruleId, true);
    return buildRsiDashboard();
  });
  ipcMain.handle('rsi:setMacroStatus', (_ev, macroId: string, status: 'live' | 'archived') => {
    harnessRsi.setMacroStatus(store.getConfig().workspacePath, macroId, status);
    return buildRsiDashboard();
  });
  ipcMain.handle('rsi:runShadowEval', (_ev, autoPromote = false) => {
    const report = harnessRsi.runShadowEvaluation(store.getConfig().workspacePath, reflexionEngine, {
      autoPromote: Boolean(autoPromote),
    });
    return { report, dashboard: buildRsiDashboard() };
  });
  ipcMain.handle('rsi:runConsolidation', async (_ev, respectGpuIdle = false) => {
    const metrics = respectGpuIdle ? await ollama.getSystemMetrics().catch(() => null) : null;
    const report = harnessRsi.runConsolidation(
      store.getConfig().workspacePath,
      reflexionEngine,
      traceRecorder,
      {
        gpuUtilPercent: metrics?.gpuUtilPercent ?? 0,
        respectGpuIdle: Boolean(respectGpuIdle),
      }
    );
    return { report, dashboard: buildRsiDashboard(), traceStats: traceRecorder.getStats() };
  });
  ipcMain.handle('rsi:exportDpo', async () => {
    const res = await dialog.showSaveDialog({
      title: 'Export Otto DPO Preference Pairs (JSONL)',
      defaultPath: 'otto-dpo-pairs.jsonl',
      filters: [{ name: 'JSON Lines Dataset', extensions: ['jsonl'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, count: 0 };
    return traceRecorder.exportDpoPairs(res.filePath);
  });

  ipcMain.handle('traces:stats', () => traceRecorder.getStats());
  ipcMain.handle(
    'traces:recordLike',
    (
      _ev,
      payload: {
        userPrompt: string;
        assistantReply: string;
        model?: string;
        turnId?: string;
        source?: 'user_thumbs_up' | 'accepted_diff';
      }
    ) => {
      const cfg = store.getConfig();
      if (cfg.intelligence.rsiJournalEnabled !== false) {
        rsiJournal.applyLateLabel(cfg.workspacePath, { turnId: payload.turnId }, 'user_accepted');
      }
      // Marks the full recorded turn (with its tool steps) as approved too.
      if (payload.turnId) traceRecorder.recordFeedback(payload.turnId, 'accepted');
      return traceRecorder.recordTrace({
        source: payload.source || 'user_thumbs_up',
        turnId: payload.turnId,
        model: payload.model || cfg.activeModel,
        systemPrompt: cfg.systemPrompt,
        userPrompt: payload.userPrompt,
        assistantReply: payload.assistantReply,
        tags: [payload.source === 'accepted_diff' ? 'pair-accepted-diff' : 'user-curated', 'user_accepted'],
      });
    }
  );
  ipcMain.handle('traces:export', async () => {
    const res = await dialog.showSaveDialog({
      title: 'Export Otto Training Traces (JSONL)',
      defaultPath: 'otto-dataset.jsonl',
      filters: [{ name: 'JSON Lines Dataset', extensions: ['jsonl'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false, count: 0 };
    return traceRecorder.exportToFile(res.filePath);
  });
  ipcMain.handle('traces:clear', () => traceRecorder.clear());
  // ---- In-app fine-tuning (Training tab) ----
  ipcMain.handle('traces:list', (_ev, q: TrainingExampleQuery) => traceRecorder.listExamples(q || {}));
  ipcMain.handle('traces:get', (_ev, id: string) => traceRecorder.getExample(String(id || '')));
  ipcMain.handle('traces:setExcluded', (_ev, ids: string[], excluded: boolean) => {
    traceRecorder.setExcluded(Array.isArray(ids) ? ids.map(String) : [], Boolean(excluded));
    return true;
  });
  ipcMain.handle('traces:feedback', (_ev, turnId: string, kind: string) => {
    if (kind !== 'accepted' && kind !== 'rejected' && kind !== 'redone') return false;
    traceRecorder.recordFeedback(String(turnId || ''), kind);
    return true;
  });
  ipcMain.handle('traces:delete', (_ev, ids: string[]) =>
    traceRecorder.deleteExamples(Array.isArray(ids) ? ids.map(String) : [])
  );
  ipcMain.handle('finetune:state', () => fineTuner.getState());
  ipcMain.handle('finetune:presets', () => BASE_MODEL_PRESETS);
  ipcMain.handle('finetune:resolveBase', (_ev, input: string) => resolveTrainableBase(String(input || '')));
  ipcMain.handle('finetune:check', () => fineTuner.check());
  ipcMain.handle('finetune:setup', () => fineTuner.setup());
  ipcMain.handle('finetune:train', (_ev, opts: { baseModel?: string; epochs?: number }) => {
    void fineTuner.train({ baseModel: opts?.baseModel, epochs: opts?.epochs, auto: false });
    return true;
  });
  ipcMain.handle('finetune:cancel', () => fineTuner.cancel());
  ipcMain.handle('finetune:use', (_ev, tag: string) => fineTuner.useModel(String(tag || '')));
  ipcMain.handle('finetune:undoSwitch', () => fineTuner.undoSwitch());
  ipcMain.handle('finetune:dismissSwitch', () => fineTuner.dismissSwitch());
  ipcMain.handle('finetune:deleteRun', (_ev, runId: string) => fineTuner.deleteRun(String(runId || '')));
  ipcMain.handle(
    'agent:resolveApproval',
    (_ev, id: string, decision: { approved: boolean; allowForSession?: boolean }) => {
      toolEngine.resolveApproval(id, decision);
      broadcast('agent:approvalResolved', { id });
    }
  );
  ipcMain.handle('agent:resolveQuestion', (_ev, questionId: string, response: UserQuestionResponse) => {
    toolEngine.resolveQuestion(questionId, response);
    broadcast('agent:questionResolved', { id: questionId });
  });
  ipcMain.handle('timers:list', () => toolEngine.listTimers());

  // ---- Tools & Tool Studio ----
  ipcMain.handle('tools:getAll', () => {
    const cfg = store.getConfig();
    const base = store.getAllTools();
    const mcpExtras = toolEngine.getActiveTools(cfg).filter((t) => t.category === 'mcp' || t.category === 'langchain');
    return [...base, ...mcpExtras];
  });
  ipcMain.handle('tools:saveCustom', (_ev, tool: AgentToolDef) => {
    const list = store.getCustomTools();
    const idx = list.findIndex((t) => t.id === tool.id || t.name === tool.name);
    const record: AgentToolDef = {
      ...tool,
      builtin: false,
      category: 'custom',
      updatedAt: Date.now(),
      createdAt: tool.createdAt || Date.now(),
    };
    if (idx >= 0) list[idx] = record;
    else list.unshift(record);
    store.saveCustomTools(list);
    return store.getAllTools();
  });
  ipcMain.handle('tools:deleteCustom', (_ev, id: string) => {
    const next = store.getCustomTools().filter((t) => t.id !== id);
    store.saveCustomTools(next);
    return store.getAllTools();
  });
  ipcMain.handle('tools:setBuiltinEnabled', (_ev, name: string, enabled: boolean) => {
    store.setBuiltinEnabled(name, enabled);
    return store.getAllTools();
  });
  ipcMain.handle('tools:testCustom', (_ev, tool: AgentToolDef, args: Record<string, unknown>) =>
    toolEngine.testCustomTool(tool, args, store.getConfig())
  );
  ipcMain.handle(
    'tools:generate',
    (
      _ev,
      payload: {
        prompt: string;
        existingTool?: AgentToolDef;
        chatHistory?: { role: 'user' | 'assistant'; content: string }[];
      }
    ) =>
      agentRunner.generateToolFromPrompt({
        config: store.getConfig(),
        prompt: payload.prompt,
        existingTool: payload.existingTool,
        chatHistory: payload.chatHistory,
      })
  );

  const getChatWorktreesRoot = () =>
    resolveOttoWorktreesRoot({
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
    });
  /** The current root first, then the one inside the install folder if an older version left it. */
  const getAllChatWorktreesRoots = () => {
    const legacy = legacyOttoWorktreesRoot({ isPackaged: app.isPackaged, execPath: process.execPath });
    return legacy ? [getChatWorktreesRoot(), legacy] : [getChatWorktreesRoot()];
  };
  const chatWorktreesRootOf = (folderPath: string) => {
    const roots = getAllChatWorktreesRoots();
    return roots.find((root) => isInsideOttoWorktrees(folderPath, root)) ?? roots[0];
  };

  const applyActiveWorkspace = (folderPath: string): AgentConfig => {
    const resolved = path.resolve(folderPath);
    const cfg = store.getConfig();
    const next: AgentConfig = {
      ...cfg,
      workspacePath: resolved,
      safety: {
        ...cfg.safety,
        allowedPaths: Array.from(new Set([resolved, ...cfg.safety.allowedPaths])),
      },
    };
    store.saveConfig(next);
    broadcast('sync:config', next);
    broadcast('sync:memory', memoryEngine.getState(resolved));
    broadcast('sync:diagnostics', diagnosticsEngine.getLatest(resolved));
    void openWorkspaceIndexes(resolved);
    return next;
  };

  // ---- Filesystem & Chat Worktrees ----
  ipcMain.handle('workspace:createChatWorktree', (_ev, label?: string) => {
    const worktreesRoot = getChatWorktreesRoot();
    const created = createChatWorktreeDir({ worktreesRoot, label });
    applyActiveWorkspace(created.path);
    return created;
  });
  ipcMain.handle('workspace:listRecent', () => {
    const cfg = store.getConfig();
    return listRecentWorkAreas({
      sessions: store.getSessions(),
      allowedPaths: cfg.safety.allowedPaths,
      currentWorkspace: cfg.workspacePath,
      worktreesRoots: getAllChatWorktreesRoots(),
    });
  });
  ipcMain.handle('workspace:createGitWorktree', (_ev, repoPath: string, label?: string) => {
    const res = createGitChatWorktree({
      repoPath: String(repoPath || ''),
      worktreesRoot: getChatWorktreesRoot(),
      label: typeof label === 'string' ? label : undefined,
    });
    if (res.ok && res.path) {
      applyActiveWorkspace(res.path);
    }
    return res;
  });
  ipcMain.handle(
    'workspace:mergeGitWorktree',
    async (_ev, sourceRepo: string, worktreePath: string, branch: string) => {
      const repo = String(sourceRepo || '');
      const wt = String(worktreePath || '');
      // Release watcher & shell handles on the worktree before git removes the directory on Windows.
      await stopWorkspaceWatcher();
      await shellManager.relocateSessionsIn(wt, repo);
      const res = mergeGitChatWorktree({
        sourceRepo: repo,
        worktreePath: wt,
        branch: String(branch || ''),
      });
      if (res.ok && repo && fs.existsSync(repo)) {
        applyActiveWorkspace(repo);
      } else {
        startWorkspaceWatcher(store.getConfig().workspacePath);
      }
      return res;
    }
  );
  ipcMain.handle(
    'workspace:discardGitWorktree',
    async (_ev, sourceRepo: string, worktreePath: string, branch: string) => {
      const repo = String(sourceRepo || '');
      const wt = String(worktreePath || '');
      await stopWorkspaceWatcher();
      await shellManager.relocateSessionsIn(wt, repo);
      const res = discardGitChatWorktree({
        sourceRepo: repo,
        worktreePath: wt,
        branch: String(branch || ''),
      });
      if (res.ok && repo && fs.existsSync(repo)) {
        applyActiveWorkspace(repo);
      } else {
        startWorkspaceWatcher(store.getConfig().workspacePath);
      }
      return res;
    }
  );
  ipcMain.handle('workspace:pruneScratch', (_ev, folderPath?: string) => {
    if (folderPath) {
      const worktreesRoot = chatWorktreesRootOf(folderPath);
      return { removed: removeScratchWorktreeIfEmpty({ folderPath, worktreesRoot }) ? [folderPath] : [] };
    }
    const keepPaths = [
      store.getConfig().workspacePath,
      ...store.getSessions().map((s) => s.workspacePath || '').filter(Boolean),
    ];
    const removed = getAllChatWorktreesRoots().flatMap((worktreesRoot) =>
      pruneEmptyScratchWorktrees({ worktreesRoot, keepPaths })
    );
    return { removed };
  });
  ipcMain.handle('workspace:promoteScratch', async (_ev, scratchPath: string) => {
    const dialogOpts: Electron.OpenDialogOptions = {
      title: 'Choose Project Folder to Promote Scratch Worktree Into',
      properties: ['openDirectory', 'createDirectory'],
    };
    const result =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);
    if (result.canceled || !result.filePaths[0]) {
      return { ok: false, cancelled: true, copiedFiles: 0 };
    }
    const res = promoteScratchWorktree({
      scratchPath: String(scratchPath || ''),
      destinationDir: result.filePaths[0],
      worktreesRoot: chatWorktreesRootOf(String(scratchPath || '')),
    });
    if (res.ok && res.destination) {
      applyActiveWorkspace(res.destination);
    }
    return res;
  });
  ipcMain.handle('fs:pickWorkspace', async () => {
    // Open next to the current project. Without a defaultPath Windows falls back to Desktop,
    // which fails ("Location is not available") when the profile has no Desktop folder.
    const current = store.getConfig().workspacePath;
    const start = [current, current ? path.dirname(current) : '', os.homedir()].find((d) => {
      try {
        return Boolean(d) && fs.statSync(d).isDirectory();
      } catch {
        return false;
      }
    });
    const res = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: 'Select Otto Workspace Folder',
      ...(start ? { defaultPath: start } : {}),
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const chosen = res.filePaths[0];
    applyActiveWorkspace(chosen);
    return chosen;
  });
  ipcMain.handle('fs:list', (_ev, dirPath?: string, depth = 2) => {
    const root = dirPath || store.getConfig().workspacePath;
    return listWorkspaceFiles(root, root, depth);
  });
  ipcMain.handle('fs:read', (_ev, filePath: string) => {
    try {
      const stat = fs.statSync(filePath);
      const MAX_EDITOR_READ_BYTES = 15 * 1024 * 1024;
      if (stat.size > MAX_EDITOR_READ_BYTES) {
        return {
          ok: false,
          content: '',
          error: `File is too large to open in the editor (${(stat.size / (1024 * 1024)).toFixed(1)} MB; limit 15 MB).`,
        };
      }
      const content = fs.readFileSync(filePath, 'utf8');
      return { ok: true, content };
    } catch (err) {
      return { ok: false, content: '', error: err instanceof Error ? err.message : 'Read error' };
    }
  });
  ipcMain.handle('fs:write', (_ev, filePath: string, content: string) => {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, content, 'utf8');
      const ws = path.resolve(store.getConfig().workspacePath);
      const abs = path.resolve(filePath);
      if (abs.toLowerCase() === ws.toLowerCase() || abs.toLowerCase().startsWith(`${ws.toLowerCase()}${path.sep}`)) {
        const rel = path.relative(ws, abs).replace(/\\/g, '/');
        collabEngineInstance?.broadcastHostDiskEdit(rel, content, 'Host');
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Write error' };
    }
  });
  ipcMain.handle('fs:openInExplorer', (_ev, targetPath: string) => {
    shell.showItemInFolder(targetPath);
  });
  const isInsideWorkspace = (root: string, target: string): boolean => {
    const r = path.resolve(root).toLowerCase();
    const t = path.resolve(target).toLowerCase();
    return t === r || t.startsWith(`${r}${path.sep}`);
  };
  ipcMain.handle('fs:createFile', (_ev, targetPath: string, initialContent = '') => {
    try {
      const root = path.resolve(store.getConfig().workspacePath);
      const resolved = path.isAbsolute(targetPath) ? path.resolve(targetPath) : path.resolve(root, targetPath);
      if (!isInsideWorkspace(root, resolved)) {
        return { ok: false, error: 'Path is outside the active workspace.' };
      }
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      if (!fs.existsSync(resolved)) {
        fs.writeFileSync(resolved, initialContent, 'utf8');
      }
      return { ok: true, path: resolved };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Create file failed' };
    }
  });
  ipcMain.handle('fs:createFolder', (_ev, targetPath: string) => {
    try {
      const root = path.resolve(store.getConfig().workspacePath);
      const resolved = path.isAbsolute(targetPath) ? path.resolve(targetPath) : path.resolve(root, targetPath);
      if (!isInsideWorkspace(root, resolved)) {
        return { ok: false, error: 'Path is outside the active workspace.' };
      }
      fs.mkdirSync(resolved, { recursive: true });
      return { ok: true, path: resolved };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Create folder failed' };
    }
  });
  ipcMain.handle('fs:rename', (_ev, oldPath: string, newName: string) => {
    try {
      const root = path.resolve(store.getConfig().workspacePath);
      const src = path.resolve(oldPath);
      const dst = path.resolve(path.dirname(src), newName.trim());
      if (!isInsideWorkspace(root, src) || !isInsideWorkspace(root, dst)) {
        return { ok: false, error: 'Cannot rename outside workspace.' };
      }
      fs.renameSync(src, dst);
      return { ok: true, path: dst };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Rename failed' };
    }
  });
  ipcMain.handle('fs:delete', (_ev, targetPath: string) => {
    try {
      const root = path.resolve(store.getConfig().workspacePath);
      const resolved = path.resolve(targetPath);
      if (
        !isInsideWorkspace(root, resolved) ||
        resolved.toLowerCase() === root.toLowerCase()
      ) {
        return { ok: false, error: 'Cannot delete workspace root or outside workspace.' };
      }
      fs.rmSync(resolved, { recursive: true, force: true });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Delete failed' };
    }
  });

  // ---- Graphify ----
  ipcMain.handle('graph:get', () => graphify.getGraph());
  ipcMain.handle('graph:index', async () => {
    const g = await graphify.indexWorkspaceInBackground(store.getConfig().workspacePath);
    if (g) broadcast('sync:graph', g);
    return g ?? graphify.getGraph();
  });
  ipcMain.handle(
    'graph:addMemory',
    (
      _ev,
      params: {
        label: string;
        summary: string;
        tags?: string[];
        type?: GraphNode['type'];
        relatedTo?: string;
      }
    ) => {
      const res = graphify.addMemoryNode({ ...params, workspace: store.getConfig().workspacePath });
      broadcast('sync:graph', res.graph);
      return res;
    }
  );
  ipcMain.handle('graph:deleteNode', (_ev, nodeId: string) => {
    const g = graphify.deleteNode(nodeId);
    broadcast('sync:graph', g);
    return g;
  });
  ipcMain.handle('graph:query', (_ev, query: string, topK = 6) =>
    graphify.retrieveContext(query, topK, store.getConfig().workspacePath)
  );

  // ---- Embedded Shell & /commands ----
  ipcMain.handle('shell:start', (_ev, sessionId: string) => {
    const cwd = store.getConfig().workspacePath;
    return shellManager.createSession(sessionId, cwd, (out) => {
      broadcast('shell:output', out);
    });
  });
  ipcMain.handle('shell:exec', async (_ev, sessionId: string, command: string) => {
    const trimmed = command.trim();
    if (trimmed.startsWith('/')) {
      const res = handleHooksSlash(trimmed) ?? handleAgentsSlash(trimmed) ?? safety.handleSlashCommand(trimmed, (updated) => {
        toolEngine.clearSessionAllowances();
        broadcast('sync:config', updated);
      });
      if (res.handled) {
        if (res.output) {
          broadcast('shell:output', {
            sessionId,
            data: `\n$ ${trimmed}\n${res.output}\n`,
            stream: 'system',
          });
        }
        if (res.action === 'pull_model' && res.payload?.model) {
          const modelTag = String(res.payload.model);
          void ollama.pullModel(store.getConfig().ollamaBaseUrl, modelTag, (ev) => {
            broadcast('ollama:pullProgress', ev);
            if (ev.done) {
              broadcast('shell:output', {
                sessionId,
                data: ev.error
                  ? `[Ollama] Pull failed: ${ev.error}\n`
                  : `[Ollama] Model "${modelTag}" installed successfully!\n`,
                stream: 'system',
              });
            }
          });
        } else if (res.action === 'graph_cmd') {
          const sub = String(res.payload?.sub || 'stats');
          if (sub === 'rebuild') {
            const g = (await graphify.indexWorkspaceInBackground(store.getConfig().workspacePath)) ?? graphify.getGraph();
            broadcast('sync:graph', g);
            broadcast('shell:output', {
              sessionId,
              data: `[Graphify] Indexed ${g.nodes.length} nodes and ${g.edges.length} edges.\n`,
              stream: 'system',
            });
          } else if (sub === 'search') {
            const q = String(res.payload?.query || '');
            const hit = graphify.retrieveContext(q, 5, store.getConfig().workspacePath);
            broadcast('shell:output', {
              sessionId,
              data: `${hit.contextBlock || 'No matches.'}\n`,
              stream: 'system',
            });
          } else {
            const g = graphify.getGraph();
            broadcast('shell:output', {
              sessionId,
              data: `[Graphify] Nodes: ${g.nodes.length} | Edges: ${g.edges.length} | Workspace: ${g.workspacePath}\n`,
              stream: 'system',
            });
          }
        } else if (res.action === 'toggle_voice_hud') {
          toggleVoiceHudWindow(true);
        }
        return { handledSlash: true, output: res.output, action: res.action };
      }
    }

    const cwd = store.getConfig().workspacePath;
    broadcast('shell:output', { sessionId, data: `\n> ${command}\n`, stream: 'system' });
    shellManager.writeCommand(sessionId, command, cwd, (out) => {
      broadcast('shell:output', out);
    });
    return { handledSlash: false };
  });
  ipcMain.handle('shell:interrupt', (_ev, sessionId: string) => {
    shellManager.interrupt(sessionId);
  });
  ipcMain.handle('shell:writeRaw', (_ev, sessionId: string, data: string) => {
    const cwd = store.getConfig().workspacePath;
    shellManager.writeRaw(sessionId, data, cwd, (out) => {
      broadcast('shell:output', out);
    });
  });
  ipcMain.handle('safety:slash', (_ev, input: string) => {
    const res =
      handleHooksSlash(input) ??
      handleAgentsSlash(input) ??
      safety.handleSlashCommand(input, (updated) => {
        toolEngine.clearSessionAllowances();
        broadcast('sync:config', updated);
      });
    if (res.handled && res.action === 'toggle_voice_hud') {
      toggleVoiceHudWindow(true);
    }
    return res;
  });
  ipcMain.handle('safety:auditGet', () => store.getAuditLogs());
  ipcMain.handle('safety:auditClear', () => store.clearAuditLogs());

  // ---- MCP Servers ----
  ipcMain.handle('mcp:connect', async (_ev, server: MCPServerConfig) => {
    const res = await mcpManager.connect(server);
    const cfg = store.getConfig();
    const updatedServers = cfg.mcpServers.map((s) =>
      s.id === server.id
        ? {
            ...s,
            status: res.ok ? ('connected' as const) : ('error' as const),
            lastError: res.error,
            discoveredTools: res.tools,
          }
        : s
    );
    const saved = store.saveConfig({ ...cfg, mcpServers: updatedServers });
    broadcast('sync:config', saved);
    return res;
  });
  ipcMain.handle('mcp:disconnect', (_ev, serverId: string) => {
    mcpManager.disconnect(serverId);
    const cfg = store.getConfig();
    const updatedServers = cfg.mcpServers.map((s) =>
      s.id === serverId ? { ...s, status: 'disconnected' as const, lastError: undefined } : s
    );
    const saved = store.saveConfig({ ...cfg, mcpServers: updatedServers });
    broadcast('sync:config', saved);
    return { ok: true };
  });

  // ---- Voice Pipeline ----
  ipcMain.handle('voice:capabilities', () => voiceEngine.detectCapabilities());
  ipcMain.handle('voice:installWhisper', () =>
    voiceEngine.installFasterWhisper((log) => broadcast('voice:installLog', log))
  );
  ipcMain.handle('voice:installNeuralTts', (_ev, backend: 'kokoro' | 'piper' | 'edge-tts') =>
    voiceEngine.installNeuralTts(backend, (log) => broadcast('voice:installLog', log))
  );
  ipcMain.handle('voice:transcribe', async (_ev, wavBase64: string) => {
    try {
      return await voiceEngine.transcribeWav(wavBase64, store.getConfig().voice);
    } catch (err) {
      // Returned, not thrown: a thrown error is printed by Electron as a handler failure on every try.
      const error = err instanceof Error ? err.message : String(err);
      logger.warn('voice', 'transcription failed', error);
      return { text: '', engine: 'none', latencyMs: 0, error };
    }
  });
  ipcMain.handle('voice:speak', (_ev, text: string, voiceName?: string, rate?: number) => {
    const v = store.getConfig().voice;
    return voiceEngine.speakWithEngine(text, {
      ...v,
      ttsVoice: voiceName ?? v.ttsVoice,
      ttsRate: rate ?? v.ttsRate,
    });
  });
  ipcMain.handle('voice:stopSpeaking', () => voiceEngine.stopSpeaking());

  // ---- Project, Git & Script Runner (Code Mode IDE) ----
  ipcMain.handle('project:info', (_ev, activeFilePath?: string) =>
    projectRunner.getProjectInfo(store.getConfig().workspacePath, activeFilePath)
  );
  ipcMain.handle('project:switchWorkspace', (_ev, folderPath: string) => {
    // A stale "recent project" (deleted/unmounted) used to become the workspace and get whitelisted.
    try {
      if (typeof folderPath !== 'string' || !folderPath.trim() || !fs.statSync(folderPath).isDirectory()) {
        throw new Error('not a directory');
      }
    } catch {
      throw new Error(`Workspace folder not found: ${String(folderPath)}`);
    }
    folderPath = path.resolve(folderPath);
    applyActiveWorkspace(folderPath);
    return projectRunner.getProjectInfo(folderPath);
  });
  ipcMain.handle('project:gitStatus', () =>
    projectRunner.getGitStatus(store.getConfig().workspacePath)
  );
  ipcMain.handle('project:gitDiff', (_ev, filePath?: string, staged?: boolean) =>
    projectRunner.getGitDiff(store.getConfig().workspacePath, filePath, staged)
  );
  ipcMain.handle('project:gitStage', (_ev, relPaths: string[]) =>
    projectRunner.gitStage(store.getConfig().workspacePath, relPaths)
  );
  ipcMain.handle('project:gitUnstage', (_ev, relPaths: string[]) =>
    projectRunner.gitUnstage(store.getConfig().workspacePath, relPaths)
  );
  ipcMain.handle('project:gitCommit', (_ev, message: string) =>
    projectRunner.gitCommit(store.getConfig().workspacePath, message)
  );
  ipcMain.handle('project:gitGenerateCommitMsg', async () => {
    const cfg = store.getConfig();
    const diffStaged = await projectRunner.getGitDiff(cfg.workspacePath, undefined, true);
    const diffUnstaged = await projectRunner.getGitDiff(cfg.workspacePath, undefined, false);
    const diffText =
      diffStaged && !diffStaged.startsWith('(No git diff') ? diffStaged : diffUnstaged;
    if (!diffText || diffText.startsWith('(No git diff')) {
      return { ok: false, message: '', error: 'No git diff found to summarize.' };
    }
    try {
      const res = await ollama.streamChat({
        baseUrl: cfg.ollamaBaseUrl,
        model: cfg.activeModel,
        think: false,
        messages: [
          {
            role: 'system',
            content:
              'Write a single concise Conventional Commit message (max 72 chars, e.g. "feat: add inline autocomplete") describing the git diff. Output ONLY the commit message line with no quotes, markdown, or explanation.',
          },
          { role: 'user', content: diffText.slice(0, 6000) },
        ],
        options: { temperature: 0.2, num_ctx: Math.min(cfg.numCtx, 8192), num_gpu: cfg.numGpu },
      });
      const msg = res.content.trim().split(/\r?\n/)[0].replace(/^["'`]+|["'`]+$/g, '').slice(0, 90);
      return { ok: Boolean(msg), message: msg };
    } catch (err) {
      return { ok: false, message: '', error: err instanceof Error ? err.message : 'Failed to generate message' };
    }
  });
  ipcMain.handle('script:start', (_ev, command: string) =>
    projectRunner.startScript(
      command,
      store.getConfig().workspacePath,
      (data, stream) => broadcast('shell:output', { sessionId: 'main-shell', data, stream }),
      (st) => broadcast('script:status', st)
    )
  );
  ipcMain.handle('script:stop', () =>
    projectRunner.stopScript((st) => broadcast('script:status', st))
  );
  ipcMain.handle('script:status', () => projectRunner.getScriptStatus());

  // ---- Frontier Codebase Indexer (RepoMap + Symbol Search) ----
  ipcMain.handle('codeIndex:rebuild', async () => {
    broadcast('agent:awareness', {
      active: true,
      action: 'indexing',
      label: 'Indexing codebase into PageRank RepoMap & BM25 chunks...',
      timestamp: Date.now(),
    });
    const stats = await codeIndex.indexWorkspaceInBackground(store.getConfig().workspacePath);
    broadcast('sync:repoStats', stats);
    setTimeout(() => {
      broadcast('agent:awareness', {
        active: false,
        action: 'idle',
        label: 'Idle',
        timestamp: Date.now(),
      });
    }, 900);
    return stats;
  });
  ipcMain.handle('codeIndex:stats', () => codeIndex.getStats());
  ipcMain.handle(
    'codeIndex:repoMap',
    (_ev, opts?: { focusQuery?: string; activeFileRel?: string; tokenBudget?: number }) =>
      codeIndex.buildRepoMap(opts || {})
  );
  ipcMain.handle('codeIndex:search', (_ev, query: string, topK = 8) =>
    codeIndex.searchHybrid(store.getConfig(), ollama, query, topK)
  );

  // ---- 4-Tier Hierarchical Memory ----
  ipcMain.handle('memory:get', () =>
    toRendererMemory(memoryEngine.getState(store.getConfig().workspacePath))
  );
  ipcMain.handle('memory:updateCore', (_ev, key: CoreMemoryBlock['key'], content: string) => {
    const st = memoryEngine.updateCoreBlock(store.getConfig().workspacePath, key, content);
    broadcast('sync:memory', st);
    return toRendererMemory(st);
  });
  ipcMain.handle(
    'memory:addEpisode',
    async (
      _ev,
      params: {
        title: string;
        summary: string;
        facts?: string[];
        filesTouched?: string[];
        tags?: string[];
        importance?: number;
      }
    ) => {
      const res = await memoryEngine.addEpisode(store.getConfig(), params);
      broadcast('sync:memory', res.state);
      return withRendererMemory(res);
    }
  );
  ipcMain.handle('memory:deleteEpisode', (_ev, episodeId: string) => {
    const st = memoryEngine.deleteEpisode(store.getConfig().workspacePath, episodeId);
    broadcast('sync:memory', st);
    return toRendererMemory(st);
  });
  ipcMain.handle('memory:clearRolling', () => {
    const st = memoryEngine.clearRollingSummary(store.getConfig().workspacePath);
    broadcast('sync:memory', st);
    return toRendererMemory(st);
  });
  ipcMain.handle('memory:compactNow', async (_ev, history: ChatMessage[], opts?: { sessionId?: string; focus?: string }) => {
    const cfg = store.getConfig();
    const res = await memoryEngine.compactHistoryIfNeeded({
      config: cfg,
      history,
      historyTokenBudget: Math.max(600, Math.round(cfg.numCtx * 0.15)),
      force: true,
      sessionId: typeof opts?.sessionId === 'string' ? opts.sessionId : undefined,
      focus: typeof opts?.focus === 'string' ? opts.focus : undefined,
    });
    broadcast('sync:memory', res.state);
    return withRendererMemory(res);
  });
  // ---- Checkpoints & Time-Travel Undo ----
  ipcMain.handle('checkpoints:list', () => checkpointEngine.listForRenderer());
  ipcMain.handle(
    'checkpoints:capture',
    (_ev, targetPaths: string[], label: string, source: 'propose_edit' | 'manual') => {
      const rec = checkpointEngine.captureBeforeEdit(
        store.getConfig().workspacePath,
        targetPaths,
        label,
        source
      );
      broadcast('sync:checkpoints', checkpointEngine.listForRenderer());
      return rec;
    }
  );
  ipcMain.handle('checkpoints:restore', (_ev, checkpointId: string) => {
    const res = checkpointEngine.restore(checkpointId);
    if (res.ok) {
      const cfg = store.getConfig();
      if (cfg.intelligence.rsiJournalEnabled !== false) {
        rsiJournal.applyLateLabel(
          cfg.workspacePath,
          { turnId: res.turnId, restoredFilePaths: res.restoredPaths },
          'checkpoint_restored'
        );
      }
    }
    broadcast('sync:checkpoints', checkpointEngine.listForRenderer());
    return res;
  });
  ipcMain.handle('checkpoints:restoreSince', (_ev, since: number) => {
    const cfg = store.getConfig();
    const res = checkpointEngine.restoreSince(Number(since) || 0, cfg.workspacePath);
    if (res.ok && res.count > 0 && cfg.intelligence.rsiJournalEnabled !== false) {
      for (const turnId of res.turnIds) {
        rsiJournal.applyLateLabel(cfg.workspacePath, { turnId, restoredFilePaths: res.restoredPaths }, 'checkpoint_restored');
      }
    }
    broadcast('sync:checkpoints', checkpointEngine.listForRenderer());
    return res;
  });
  ipcMain.handle('checkpoints:clear', () => {
    checkpointEngine.clear();
    broadcast('sync:checkpoints', []);
  });

  // ---- Local LSP / Compiler Diagnostics ("Problems") ----
  ipcMain.handle('diagnostics:get', () => diagnosticsEngine.getLatest(store.getConfig().workspacePath));
  ipcMain.handle('diagnostics:run', async (_ev, activeFilePath?: string) => {
    const list = await diagnosticsEngine.runWorkspaceCheck(
      store.getConfig().workspacePath,
      activeFilePath,
      policyFor(store.getConfig())
    );
    broadcast('sync:diagnostics', list);
    return list;
  });

  // ---- Vision / Screenshot Capture ----
  ipcMain.handle('vision:captureScreen', async () => {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1280, height: 720 },
    });
    const first = sources[0];
    if (!first) return { ok: false, error: 'No screen source available' };
    const pngBuffer = first.thumbnail.toPNG();
    return {
      ok: true,
      image: {
        id: `shot-${Date.now()}`,
        name: `screenshot-${new Date().toLocaleTimeString().replace(/[:\s]/g, '-')}.png`,
        base64: pngBuffer.toString('base64'),
        mimeType: 'image/png',
      } as ChatImageAttachment,
    };
  });

  // ---- Encrypted Secrets (safeStorage) ----
  ipcMain.handle('secrets:setCloudKey', (_ev, apiKey: string) => {
    secretsStore.setSecret('cloud_api_key', apiKey);
    const cfg = store.getConfig();
    const saved = store.saveConfig({
      ...cfg,
      cloud: { ...cfg.cloud, hasApiKey: secretsStore.hasSecret('cloud_api_key') },
    });
    broadcast('sync:config', saved);
    return { ok: true, hasApiKey: saved.cloud.hasApiKey };
  });

  // ---- Shareable .simpleagent.json Agent Packs ----
  ipcMain.handle('packs:export', async () => {
    const cfg = store.getConfig();
    const pack: AgentPack = {
      formatVersion: 1,
      id: `pack-${Date.now()}`,
      name: `${cfg.assistantName} Pack`,
      description: `Exported Otto bundle (${cfg.activeModel})`,
      assistantName: cfg.assistantName,
      assistantNickname: cfg.assistantNickname,
      systemPrompt: cfg.systemPrompt,
      recommendedModel: cfg.activeModel,
      safetyPreset: cfg.safety.preset,
      customTools: store.getCustomTools(),
      mcpServers: cfg.mcpServers.map(({ status: _s, lastError: _e, discoveredTools: _d, ...rest }) => rest),
    };
    const res = await dialog.showSaveDialog({
      title: 'Export Otto Pack',
      defaultPath: `${cfg.assistantName.toLowerCase().replace(/\s+/g, '-')}.otto.json`,
      filters: [{ name: 'Otto Pack', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) return { ok: false };
    fs.writeFileSync(res.filePath, JSON.stringify(pack, null, 2), 'utf8');
    return { ok: true, path: res.filePath };
  });

  ipcMain.handle('packs:importFile', async () => {
    const res = await dialog.showOpenDialog({
      title: 'Import Otto Pack',
      filters: [{ name: 'Otto Pack', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return { ok: false };
    try {
      const pack = JSON.parse(fs.readFileSync(res.filePaths[0], 'utf8')) as AgentPack;
      return applyAgentPack(pack);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Invalid pack JSON' };
    }
  });

  ipcMain.handle('packs:apply', (_ev, pack: AgentPack) => applyAgentPack(pack));

  // ---- Tailscale Multiplayer Live Collab (Desktop-to-Desktop) ----
  ipcMain.handle('collab:tailscaleStatus', () => loadCollabModule().detectTailscaleStatus());
  ipcMain.handle('collab:getState', () => (collabEngineInstance ? collabEngineInstance.getState() : IDLE_COLLAB_STATE));
  ipcMain.handle(
    'collab:startHosting',
    (
      _ev,
      opts?: {
        displayName?: string;
        port?: number;
        defaultGuestRole?: 'editor' | 'viewer' | 'codriver';
        roomName?: string;
      }
    ) => getCollabEngine().startHosting(opts)
  );
  ipcMain.handle(
    'collab:joinRoom',
    (_ev, params: { inviteOrHost: string; token?: string; displayName?: string }) =>
      getCollabEngine().joinRoom(params)
  );
  ipcMain.handle('collab:leaveOrStop', () => (collabEngineInstance ? collabEngineInstance.leaveOrStop() : IDLE_COLLAB_STATE));
  ipcMain.handle('collab:setPeerRole', (_ev, peerId: string, role: 'viewer' | 'editor' | 'codriver') =>
    getCollabEngine().setPeerRole(peerId, role)
  );
  ipcMain.handle('collab:kickPeer', (_ev, peerId: string) => getCollabEngine().kickPeer(peerId));
  ipcMain.handle('collab:setEditsPaused', (_ev, paused: boolean) =>
    getCollabEngine().setEditsPaused(paused)
  );
  ipcMain.handle('collab:setPromptMode', (_ev, mode: 'shared' | 'individual') =>
    getCollabEngine().setPromptMode(mode === 'shared' ? 'shared' : 'individual')
  );
  ipcMain.handle('collab:yOpen', (_ev, fileRel: string) => getCollabEngine().yOpen(String(fileRel || '')));
  ipcMain.on('collab:yUpdate', (_ev, fileRel: string, update: Uint8Array) => {
    if (typeof fileRel === 'string' && update instanceof Uint8Array) getCollabEngine().yUpdate(fileRel, update);
  });
  ipcMain.on('collab:yClose', (_ev, fileRel: string) => {
    if (typeof fileRel === 'string') collabEngineInstance?.yClose(fileRel);
  });
  ipcMain.handle('collab:ySave', (_ev, fileRel: string) => getCollabEngine().ySave(String(fileRel || '')));
  ipcMain.handle('collab:openRemoteFile', (_ev, fileRel: string) =>
    getCollabEngine().openRemoteFile(fileRel)
  );
  ipcMain.handle('collab:sendFileEdit', (_ev, fileRel: string, content: string, save = false) =>
    getCollabEngine().sendFileEdit(fileRel, content, save)
  );
  ipcMain.handle(
    'collab:sendCursor',
    (
      _ev,
      payload: {
        fileRel?: string;
        line: number;
        col: number;
        selStartLine?: number;
        selStartCol?: number;
        selEndLine?: number;
        selEndCol?: number;
      }
    ) => getCollabEngine().sendCursorUpdate(payload)
  );
  ipcMain.handle('collab:sendTeamChat', (_ev, content: string) =>
    getCollabEngine().sendTeamChat(content)
  );
  ipcMain.handle(
    'collab:sendOttoPrompt',
    (_ev, params: { prompt: string; copilotMode?: CodeCopilotMode; activeFileRel?: string }) =>
      getCollabEngine().sendOttoPrompt(params)
  );
  ipcMain.handle('collab:broadcastSpider', (_ev, command) =>
    collabEngineInstance ? collabEngineInstance.broadcastSpiderCommand(command) : undefined
  );
}

function applyAgentPack(pack: AgentPack): { ok: boolean; error?: string } {
  try {
    const cfg = store.getConfig();
    const existingCustom = store.getCustomTools();
    const mergedTools = [...existingCustom];
    for (const t of pack.customTools || []) {
      const idx = mergedTools.findIndex((x) => x.name === t.name);
      if (idx >= 0) mergedTools[idx] = { ...t, builtin: false, category: 'custom' };
      else mergedTools.push({ ...t, builtin: false, category: 'custom' });
    }
    store.saveCustomTools(mergedTools);

    const nextCfg: AgentConfig = {
      ...cfg,
      assistantName: pack.assistantName || cfg.assistantName,
      assistantNickname: pack.assistantNickname || cfg.assistantNickname,
      systemPrompt: pack.systemPrompt || cfg.systemPrompt,
      safety: pack.safetyPreset
        ? { ...buildSafetyPreset(pack.safetyPreset, cfg.workspacePath), ...keepUserSafetyChoices(cfg.safety) }
        : cfg.safety,
      mcpServers:
        pack.mcpServers && pack.mcpServers.length > 0
          ? [
              ...cfg.mcpServers,
              ...pack.mcpServers
                .filter((ms) => !cfg.mcpServers.some((e) => e.name === ms.name))
                .map((ms) => ({ ...ms, status: 'disconnected' as const })),
            ]
          : cfg.mcpServers,
    };
    const saved = store.saveConfig(nextCfg);
    broadcast('sync:config', saved);
    logger.info('packs', `Applied Agent Pack "${pack.name}"`);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to apply pack' };
  }
}

/** True if `url` is the app's own renderer (dev server origin or the packaged dist/index.html). */
function isAppUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (isDev && u.origin === new URL(DEV_URL).origin) return true;
    if (u.protocol === 'file:') {
      const distIndex = path.resolve(__dirname, '..', '..', 'dist', 'index.html').toLowerCase();
      let p = decodeURIComponent(u.pathname);
      if (process.platform === 'win32') p = p.replace(/^\/+/, '');
      return path.resolve(p).toLowerCase() === distIndex;
    }
  } catch {
    // unparsable URL
  }
  return false;
}

function openExternalSafely(url: string): void {
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:') {
      void shell.openExternal(u.toString()).catch(() => undefined);
    }
  } catch {
    // ignore
  }
}

// Every window shares the privileged preload bridge (fs, shell, agent). A clicked markdown link in a
// model reply used to navigate the window itself to that site — handing the page the full IPC API —
// and `target=_blank` links spawned new windows with the same preload. Keep windows on the app's own
// pages; send web links to the system browser instead.
app.on('web-contents-created', (_ev, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
    openExternalSafely(url);
  });
  contents.on('will-redirect', (event, url) => {
    if (isAppUrl(url)) return;
    event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    } else if (app.isReady()) {
      createMainWindow();
    }
  });
}

let fineTunerStartTimer: NodeJS.Timeout | null = null;

app.whenReady().then(() => {
  if (!gotSingleInstanceLock) return;
  // Commercial CSP security headers on production renderer loads
  if (!isDev) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self' data: blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; connect-src 'self' http://127.0.0.1:* http://localhost:* https:;",
          ],
        },
      });
    });
  }

  registerIpcHandlers();
  setupUpdater(broadcast, logger, () => store.getConfig());
  // Open the window first; tray SVG decoding, global hotkey registration, and Auto Train dataset
  // scanning do not need to delay the first paint.
  createMainWindow();
  setImmediate(() => {
    if (isQuitting) return;
    createTrayIcon();
    registerVoiceHotkey(store.getConfig().voice.hotkey);
  });
  fineTunerStartTimer = setTimeout(() => {
    fineTunerStartTimer = null;
    if (!isQuitting) fineTuner.start();
  }, 1500);
  fineTunerStartTimer.unref();

  // Quietly ensure Ollama is running in the background so Models & Chat are ready immediately
  void ollama.getStatus(store.getConfig().ollamaBaseUrl).then((st) => {
    if (!st.online) {
      void ollama.startOllamaServer(store.getConfig().ollamaBaseUrl);
    }
  });

  // Read the project once the window is up, so the first screen has the processor to itself.
  let startupIndexDone = false;
  const runStartupIndex = () => {
    if (startupIndexDone) return;
    startupIndexDone = true;
    const ws = store.getConfig().workspacePath;
    const g = graphify.getGraph();
    const graphMatchesWs =
      Boolean(g.workspacePath) &&
      path.resolve(g.workspacePath).toLowerCase() === path.resolve(ws).toLowerCase();
    void openWorkspaceIndexes(ws, g.nodes.length === 0 || !graphMatchesWs);
  };
  mainWindow?.webContents.once('did-finish-load', () => setTimeout(runStartupIndex, 400));
  setTimeout(runStartupIndex, 8000);

  modelMemory.start();

  // Idle-Time RSI Consolidation ("Sleep Cycle"): runs quietly every 15 min when idle > 10 min & GPU util <= 25%
  idleConsolidationTimer = setInterval(async () => {
    const cfg = store.getConfig();
    if (cfg.intelligence.rsiIdleConsolidationEnabled === false) return;
    if (Date.now() - lastAgentActivityAt < 10 * 60 * 1000) return;
    try {
      const metrics = await ollama.getSystemMetrics();
      const report = harnessRsi.runConsolidation(
        cfg.workspacePath,
        reflexionEngine,
        traceRecorder,
        { gpuUtilPercent: metrics.gpuUtilPercent, respectGpuIdle: true }
      );
      if (!report.skippedReason && (report.rulesDecayed > 0 || report.dpoPairsExported > 0)) {
        logger.info('rsi', report.summary);
        if (cfg.spiderEnabled !== false) {
          broadcast('agent:uiAction', {
            type: 'spider_command',
            spiderCommand: {
              id: `rsi-sleep-${Date.now()}`,
              source: 'agent',
              interrupt: false,
              steps: [
                {
                  action: 'spawn_desk',
                  caption: `RSI sleep: ${report.dpoPairsExported} DPO`,
                  durationMs: 4000,
                },
              ],
            },
          });
        }
      }
    } catch {
      // ignore idle consolidation errors
    }
  }, 15 * 60 * 1000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

// Log instead of silently dying (or showing Electron's raw crash dialog) on a stray async error.
process.on('unhandledRejection', (reason) => {
  try {
    logger.error('process', 'Unhandled promise rejection', reason);
  } catch {
    // ignore
  }
});
process.on('uncaughtException', (err) => {
  try {
    logger.error('process', 'Uncaught exception', err);
  } catch {
    // ignore
  }
});

app.on('will-quit', () => {
  if (!gotSingleInstanceLock) return;
  globalShortcut.unregisterAll();
  modelMemory.stop();
  if (fineTunerStartTimer) {
    clearTimeout(fineTunerStartTimer);
    fineTunerStartTimer = null;
  }
  fineTuner.stop();
  if (idleConsolidationTimer) {
    clearInterval(idleConsolidationTimer);
    idleConsolidationTimer = null;
  }
  if (workspaceWatcher) void workspaceWatcher.close().catch(() => undefined);
  if (collabEngineInstance) void collabEngineInstance.dispose();
  rabbitManager.stopAll();
  toolEngine.processes.stopAll();
  toolEngine.clearAllTimers();
  shellManager.killAll();
  projectRunner.stopScript();
  mcpManager.disconnectAll();
  voiceEngine.dispose();
  if (tray) {
    tray.destroy();
    tray = null;
  }
});

app.on('before-quit', (e) => {
  // Tray "Quit Otto" / app.quit(): same unsaved-edits check as closing the window.
  if (unsavedQuitConfirmed || allUnsavedFileNames().length === 0) return;
  e.preventDefault();
  void confirmUnsavedBeforeQuit().then((proceed) => {
    if (!proceed) {
      isQuitting = false;
      return;
    }
    unsavedQuitConfirmed = true;
    isQuitting = true;
    app.quit();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
