import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type {
  AgentConfig,
  AgentToolDef,
  ChatSession,
  KnowledgeGraph,
  LayoutNode,
  SafetyAuditEntry,
  WorkspaceIdeState,
} from '../shared/types';
import { allPreviewsOn } from '../shared/featureStage';
import { BUILTIN_TOOLS, LEGACY_TOOL_NAMES, createDefaultConfig, getLayoutPreset } from '../shared/defaults';
import { animalOf } from '../shared/mascots';
import type { ChatChanges } from '../shared/chatChanges';
import { ChatFile } from './chatFile';

export interface NoteRecord {
  id: string;
  title: string;
  content: string;
  updatedAt: number;
}

export const sleepSync = (ms: number): void => {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // ignore
  }
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Reads a JSON file, tolerating a UTF-8 BOM (Notepad adds one when users hand-edit config.json, which
 * used to make JSON.parse fail and silently reset every setting). A file that still fails to parse is
 * copied aside as `<name>.corrupt-<time>` before the fallback is used, so the next save cannot destroy
 * the user's only copy.
 */
export function readJsonFile<T>(filePath: string, fallback: T): T {
  let raw: string;
  try {
    if (!fs.existsSync(filePath)) return fallback;
    raw = fs.readFileSync(filePath, 'utf8');
  } catch {
    return fallback;
  }
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
  if (!raw.trim()) return fallback;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || parsed === undefined) return fallback;
    // Reject a shape mismatch (e.g. `{}` where a list is expected) instead of crashing callers later.
    if (Array.isArray(fallback) !== Array.isArray(parsed) || typeof parsed !== typeof fallback) return fallback;
    return parsed as T;
  } catch {
    try {
      fs.copyFileSync(filePath, `${filePath}.corrupt-${Date.now()}`);
    } catch {
      // ignore
    }
    return fallback;
  }
}

let tmpSeq = 0;

/**
 * Atomic JSON write: unique temp file + rename. On Windows the rename intermittently fails with
 * EPERM/EBUSY while antivirus or the indexer holds the target, which used to throw out of every save
 * IPC; retry briefly, then fall back to an in-place write so the user's change is not lost.
 * `toDisk` waits until the data is really on the disk, so a power cut cannot leave an empty file.
 */
export function writeJsonAtomic(filePath: string, data: unknown, pretty = true, toDisk = false): void {
  const body = pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  tmpSeq = (tmpSeq + 1) % 1_000_000;
  const tmp = `${filePath}.${process.pid}.${tmpSeq}.tmp`;
  fs.writeFileSync(tmp, body, { encoding: 'utf8', flush: toDisk });
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      fs.renameSync(tmp, filePath);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') break;
      sleepSync(15 * (attempt + 1));
    }
  }
  try {
    fs.writeFileSync(filePath, body, 'utf8');
  } catch (err) {
    throw lastErr ?? err;
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
  }
}

export class AppStore {
  public readonly dataDir: string;
  /** Parsed+merged config keyed on the file's mtime/size; getConfig() runs on nearly every IPC call. */
  private configCache: { key: string; config: AgentConfig } | null = null;
  /** Safety audit log keyed on file mtime/size so frequent tool calls avoid sync disk read+parse. */
  private auditCache: { key: string; logs: SafetyAuditEntry[] } | null = null;
  private defaultWorkspace: string | null = null;
  private configPath: string;
  /** All chats, shared with the other Otto processes. */
  readonly chats: ChatFile;
  private toolsPath: string;
  private graphPath: string;
  private auditPath: string;
  private layoutPath: string;
  private notesPath: string;

  constructor(baseDir?: string) {
    this.dataDir = baseDir || path.join(os.homedir(), '.simpleagent');
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.configPath = path.join(this.dataDir, 'config.json');
    this.chats = new ChatFile(path.join(this.dataDir, 'sessions.json'));
    this.toolsPath = path.join(this.dataDir, 'custom-tools.json');
    this.graphPath = path.join(this.dataDir, 'graphify.json');
    this.auditPath = path.join(this.dataDir, 'safety-audit.json');
    this.layoutPath = path.join(this.dataDir, 'layout.json');
    this.notesPath = path.join(this.dataDir, 'notes.json');
  }

  private readJson<T>(filePath: string, fallback: T): T {
    return readJsonFile(filePath, fallback);
  }

  private writeJson(filePath: string, data: unknown, pretty = true): void {
    writeJsonAtomic(filePath, data, pretty);
    if (filePath === this.configPath) this.configCache = null;
    if (filePath === this.auditPath) this.auditCache = null;
  }

  private getSafeDefaultWorkspace(): string {
    const cwd = process.cwd();
    const lower = cwd.toLowerCase();
    const isInstallOrSysDir =
      lower.includes('program files') ||
      lower.includes('win-unpacked') ||
      lower.includes('\\windows\\system32') ||
      lower.includes('\\appdata\\local\\temp');
    if (!isInstallOrSysDir && fs.existsSync(cwd)) return cwd;
    const codeDir = path.join(os.homedir(), 'Code');
    if (fs.existsSync(codeDir)) return codeDir;
    return os.homedir();
  }

  private fileStatKey(filePath: string): string {
    try {
      const st = fs.statSync(filePath);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return 'missing';
    }
  }

  private configFileKey(): string {
    return this.fileStatKey(this.configPath);
  }

  getConfig(): AgentConfig {
    const key = this.configFileKey();
    if (this.configCache && this.configCache.key === key) {
      return structuredClone(this.configCache.config);
    }
    const merged = this.loadConfigFromDisk();
    this.configCache = { key: this.configFileKey(), config: merged };
    return structuredClone(merged);
  }

  private loadConfigFromDisk(): AgentConfig {
    if (this.defaultWorkspace === null) this.defaultWorkspace = this.getSafeDefaultWorkspace();
    const fallbackWorkspace = this.defaultWorkspace;
    const defaults = createDefaultConfig(fallbackWorkspace);
    const savedRaw = this.readJson<Record<string, unknown>>(this.configPath, {});
    // Drop nested sections with the wrong shape (hand edits / older versions) so spreads cannot inject
    // string characters as keys or crash later on `.map` of a non-array.
    const saved = { ...savedRaw } as Partial<AgentConfig>;
    for (const k of ['safety', 'intelligence', 'voice', 'cloud', 'langchain', 'updates', 'previewFeatures'] as const) {
      if (k in saved && !isPlainObject(saved[k])) delete saved[k];
    }
    for (const k of ['mcpServers', 'connectors'] as const) {
      if (k in saved && !Array.isArray(saved[k])) delete saved[k];
    }
    if (saved.safety) {
      const sf = { ...saved.safety } as Record<string, unknown>;
      for (const k of ['allowedPaths', 'blockedPathPatterns', 'allowedShellPrefixes', 'blockedShellPatterns', 'alwaysAllowed']) {
        if (k in sf && !Array.isArray(sf[k])) delete sf[k];
      }
      if ('toolPolicies' in sf && !isPlainObject(sf.toolPolicies)) delete sf.toolPolicies;
      saved.safety = sf as unknown as AgentConfig['safety'];
    }
    if (typeof saved.workspacePath !== 'string' || !saved.workspacePath || !fs.existsSync(saved.workspacePath)) {
      delete saved.workspacePath;
    }

    // Seamless one-time migration from pre-rebrand legacy defaults ("Jack Rabbit" / "Jack" / "You are SimpleAgent") -> "Otto"
    let migrated = false;
    let assistantName = saved.assistantName || defaults.assistantName;
    let assistantNickname = saved.assistantNickname || defaults.assistantNickname;
    let systemPrompt = saved.systemPrompt || defaults.systemPrompt;
    let wakeWordPhrase = saved.voice?.wakeWordPhrase ?? defaults.voice.wakeWordPhrase;

    if (assistantName === 'Jack Rabbit') {
      assistantName = 'Otto';
      migrated = true;
    }
    if (assistantNickname === 'Jack') {
      assistantNickname = 'Otto';
      migrated = true;
    }
    if (/^\s*You are (SimpleAgent|Jack Rabbit)\b/i.test(systemPrompt)) {
      systemPrompt = systemPrompt.replace(/^\s*You are (SimpleAgent|Jack Rabbit)\b/i, 'You are Otto');
      migrated = true;
    }
    if (wakeWordPhrase && wakeWordPhrase.trim().toLowerCase() === 'hey jack') {
      wakeWordPhrase = 'hey otto';
      migrated = true;
    }

    const merged: AgentConfig = {
      ...defaults,
      ...saved,
      assistantName,
      assistantNickname,
      systemPrompt,
      enableThinking: saved.enableThinking !== undefined ? saved.enableThinking : defaults.enableThinking,
      onboardingCompleted:
        saved.onboardingCompleted !== undefined ? saved.onboardingCompleted : defaults.onboardingCompleted,
      theme: saved.theme || defaults.theme || 'cyberpunk',
      strideMode: (() => {
        const raw = String(
          saved.strideMode || (saved as Record<string, unknown>).composerMode || defaults.strideMode || 'instinct'
        );
        if (raw === 'auto') return 'instinct' as const;
        if (raw === 'agent') return 'sprint' as const;
        if (raw === 'instinct' || raw === 'plan' || raw === 'ask' || raw === 'sprint') return raw;
        return 'instinct' as const;
      })(),
      uiDensity: saved.uiDensity || defaults.uiDensity || 'comfortable',
      animationsEnabled:
        saved.animationsEnabled !== undefined ? saved.animationsEnabled : defaults.animationsEnabled,
      spiderEnabled:
        saved.spiderEnabled !== undefined ? saved.spiderEnabled : defaults.spiderEnabled,
      mascot: animalOf(saved.mascot)?.id ?? 'otto',
      spiderHealSeconds:
        typeof saved.spiderHealSeconds === 'number' && saved.spiderHealSeconds >= 0.8 && saved.spiderHealSeconds <= 8
          ? saved.spiderHealSeconds
          : defaults.spiderHealSeconds ?? 2.5,
      spiderModel: saved.spiderModel ?? defaults.spiderModel ?? '',
      safety: {
        ...defaults.safety,
        ...(saved.safety || {}),
        // Ensure newly added built-in tools inherit their default lenient policies
        toolPolicies: {
          ...defaults.safety.toolPolicies,
          ...(saved.safety?.toolPolicies || {}),
        },
      },
      intelligence: { ...defaults.intelligence, ...(saved.intelligence || {}) },
      voice: { ...defaults.voice, ...(saved.voice || {}), wakeWordPhrase },
      cloud: { ...defaults.cloud, ...(saved.cloud || {}) },
      langchain: { ...defaults.langchain, ...(saved.langchain || {}) },
      updates: {
        autoCheck: true,
        autoUpdate: false,
        branch: '',
        sourceRepoPath: '',
        ...(defaults.updates || {}),
        ...(saved.updates || {}),
      },
      mcpServers: saved.mcpServers ?? defaults.mcpServers,
      connectors: saved.connectors ?? defaults.connectors,
    };
    delete merged.collabRemote;

    // Renamed tools (Rabbit -> Ottobot): carry saved per-tool policies over to the new names.
    for (const [oldName, newName] of Object.entries(LEGACY_TOOL_NAMES)) {
      const pol = merged.safety.toolPolicies as Record<string, unknown>;
      if (oldName in pol) {
        if (!(newName in (saved.safety?.toolPolicies || {}))) pol[newName] = pol[oldName];
        delete pol[oldName];
        migrated = true;
      }
    }

    // One-time: in-workspace file writes no longer need approval each time (outside the workspace still asks).
    if (!merged.safety.writesAllowedByDefault) {
      if (merged.safety.preset !== 'strict') {
        for (const t of ['write_file', 'edit_file', 'create_directory']) {
          if (merged.safety.toolPolicies[t] === 'ask') merged.safety.toolPolicies[t] = 'allow';
        }
      }
      merged.safety.writesAllowedByDefault = true;
      migrated = true;
    }
    // One-time: sleep / shutdown / restart ask first (a coding prompt once could load the power tool).
    if (!merged.safety.powerConfirmDefaulted) {
      merged.windowsControlConfirmPower = true;
      merged.safety.powerConfirmDefaulted = true;
      migrated = true;
    }

    // One-time: these features had no switch before, so nobody who already uses Otto loses one.
    if (!saved.previewFeatures && Object.keys(savedRaw).length > 0) {
      merged.previewFeatures = allPreviewsOn();
      migrated = true;
    }

    if (migrated && fs.existsSync(this.configPath)) {
      try {
        this.writeJson(this.configPath, merged);
      } catch {
        // ignore disk write errors during migration
      }
    }

    return merged;
  }

  saveConfig(next: AgentConfig): AgentConfig {
    if (!isPlainObject(next)) throw new Error('Invalid config payload');
    // Per-turn runtime flags never belong on disk
    const { collabRemote: _runtimeOnly, ...persisted } = next;
    void _runtimeOnly;
    this.writeJson(this.configPath, persisted);
    return persisted;
  }

  getSessions(): ChatSession[] {
    const list = this.chats.read();
    if (list.length > 0) return list;
    const cfg = this.getConfig();
    const initial: ChatSession = {
      id: `session-${Date.now()}`,
      title: 'Companion Session',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      model: cfg.activeModel,
      messages: [],
    };
    return structuredClone(this.applyChats([{ added: [initial], patched: [], deleted: [] }]));
  }

  /** Puts changed chats into the file and leaves everything else in it alone. */
  applyChats(batches: ChatChanges[]): ChatSession[] {
    return this.chats.apply(batches);
  }

  /** Replaces every chat. To save changes, use `applyChats`: another window may have added chats since. */
  saveSessions(sessions: ChatSession[]): ChatSession[] {
    if (!Array.isArray(sessions)) throw new Error('Invalid sessions payload');
    this.chats.replace(sessions);
    return sessions;
  }

  getCustomTools(): AgentToolDef[] {
    return this.readJson<AgentToolDef[]>(this.toolsPath, []);
  }

  saveCustomTools(tools: AgentToolDef[]): AgentToolDef[] {
    if (!Array.isArray(tools)) throw new Error('Invalid tools payload');
    this.writeJson(this.toolsPath, tools);
    return tools;
  }

  getAllTools(): AgentToolDef[] {
    const custom = this.getCustomTools();
    const enabledOverrides = this.readJson<Record<string, boolean>>(
      path.join(this.dataDir, 'builtin-enabled.json'),
      {}
    );
    const builtins = BUILTIN_TOOLS.map((t) => ({
      ...t,
      enabled:
        enabledOverrides[t.name] ??
        enabledOverrides[Object.keys(LEGACY_TOOL_NAMES).find((k) => LEGACY_TOOL_NAMES[k] === t.name) ?? ''] ??
        t.enabled,
    }));
    return [...builtins, ...custom];
  }

  setBuiltinEnabled(name: string, enabled: boolean): void {
    const p = path.join(this.dataDir, 'builtin-enabled.json');
    const cur = this.readJson<Record<string, boolean>>(p, {});
    cur[name] = enabled;
    this.writeJson(p, cur);
  }

  getGraph(): KnowledgeGraph {
    const cfg = this.getConfig();
    return this.readJson<KnowledgeGraph>(this.graphPath, {
      workspacePath: cfg.workspacePath,
      indexedAt: 0,
      nodes: [],
      edges: [],
    });
  }

  saveGraph(graph: KnowledgeGraph): KnowledgeGraph {
    this.writeJson(this.graphPath, graph, false);
    return graph;
  }

  getAuditLogs(): SafetyAuditEntry[] {
    const key = this.fileStatKey(this.auditPath);
    if (this.auditCache && this.auditCache.key === key) {
      return this.auditCache.logs.map((entry) => ({ ...entry }));
    }
    const logs = this.readJson<SafetyAuditEntry[]>(this.auditPath, []);
    this.auditCache = { key, logs };
    return logs.map((entry) => ({ ...entry }));
  }

  appendAudit(entry: SafetyAuditEntry): SafetyAuditEntry[] {
    const logs = this.getAuditLogs();
    const next = [entry, ...logs].slice(0, 300);
    this.writeJson(this.auditPath, next, false);
    this.auditCache = { key: this.fileStatKey(this.auditPath), logs: next };
    return next.map((item) => ({ ...item }));
  }

  clearAuditLogs(): void {
    this.writeJson(this.auditPath, [], false);
    this.auditCache = { key: this.fileStatKey(this.auditPath), logs: [] };
  }

  getLayout(): LayoutNode {
    const layout = this.readJson<LayoutNode>(this.layoutPath, getLayoutPreset('companion'));
    return isPlainObject(layout) && typeof (layout as { type?: unknown }).type === 'string'
      ? layout
      : getLayoutPreset('companion');
  }

  saveLayout(layout: LayoutNode): LayoutNode {
    if (!isPlainObject(layout)) throw new Error('Invalid layout payload');
    this.writeJson(this.layoutPath, layout);
    return layout;
  }

  getNotes(): NoteRecord[] {
    return this.readJson<NoteRecord[]>(this.notesPath, []);
  }

  saveNote(title: string, content: string): NoteRecord {
    const notes = this.getNotes();
    const idx = notes.findIndex((n) => n.title.toLowerCase() === title.toLowerCase());
    const rec: NoteRecord = {
      id: idx >= 0 ? notes[idx].id : `note-${Date.now()}`,
      title,
      content,
      updatedAt: Date.now(),
    };
    if (idx >= 0) notes[idx] = rec;
    else notes.unshift(rec);
    this.writeJson(this.notesPath, notes);
    return rec;
  }

  private getIdeStateFile(workspacePath: string): string {
    const dir = path.join(this.dataDir, 'ide-state');
    fs.mkdirSync(dir, { recursive: true });
    const hash = crypto
      .createHash('sha1')
      .update((workspacePath || 'default').toLowerCase())
      .digest('hex')
      .slice(0, 12);
    return path.join(dir, `ws-${hash}.json`);
  }

  getWorkspaceIdeState(workspacePath: string): WorkspaceIdeState {
    const fallback: WorkspaceIdeState = {
      workspacePath,
      openTabPaths: [],
      activeFilePath: '',
      copilotMode: 'agent',
      bubbleMessages: [],
      updatedAt: 0,
    };
    return this.readJson<WorkspaceIdeState>(this.getIdeStateFile(workspacePath), fallback);
  }

  saveWorkspaceIdeState(workspacePath: string, state: WorkspaceIdeState): WorkspaceIdeState {
    const clean: WorkspaceIdeState = {
      ...state,
      workspacePath,
      openTabPaths: (state.openTabPaths || []).slice(0, 24),
      bubbleMessages: (state.bubbleMessages || []).slice(-60),
      updatedAt: Date.now(),
    };
    this.writeJson(this.getIdeStateFile(workspacePath), clean);
    return clean;
  }

  /**
   * Factory-resets all persisted Otto state inside `~/.simpleagent` (config, layout, sessions,
   * rabbits, memory, playbooks, RSI journal, checkpoints, graphify, ide-state, audit logs)
   * and writes fresh factory defaults.
   */
  factoryResetAllData(): {
    clearedEntries: string[];
    config: AgentConfig;
    layout: LayoutNode;
  } {
    const clearedEntries: string[] = [];
    if (fs.existsSync(this.dataDir)) {
      const entries = fs.readdirSync(this.dataDir);
      for (const name of entries) {
        const full = path.join(this.dataDir, name);
        try {
          fs.rmSync(full, { recursive: true, force: true });
          clearedEntries.push(name);
        } catch {
          // ignore locked log handles
        }
      }
    }
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.configCache = null;
    this.auditCache = null;
    const freshConfig = createDefaultConfig(this.getSafeDefaultWorkspace());
    const freshLayout = getLayoutPreset('companion');
    this.writeJson(this.configPath, freshConfig);
    this.writeJson(this.layoutPath, freshLayout);
    this.chats.replace([]);
    return {
      clearedEntries,
      config: freshConfig,
      layout: freshLayout,
    };
  }

  /**
   * Non-blocking parallel factory reset of `~/.simpleagent` so large checkpoint/trace folders
   * never freeze Electron's main thread during reset.
   */
  async factoryResetAllDataAsync(): Promise<{
    clearedEntries: string[];
    config: AgentConfig;
    layout: LayoutNode;
  }> {
    const clearedEntries: string[] = [];
    if (fs.existsSync(this.dataDir)) {
      const entries = await fs.promises.readdir(this.dataDir).catch(() => [] as string[]);
      await Promise.allSettled(
        entries.map(async (name) => {
          const full = path.join(this.dataDir, name);
          try {
            await fs.promises.rm(full, { recursive: true, force: true });
            clearedEntries.push(name);
          } catch {
            // ignore locked log handles
          }
        })
      );
    }
    await fs.promises.mkdir(this.dataDir, { recursive: true });
    this.configCache = null;
    this.auditCache = null;
    const freshConfig = createDefaultConfig(this.getSafeDefaultWorkspace());
    const freshLayout = getLayoutPreset('companion');
    this.writeJson(this.configPath, freshConfig);
    this.writeJson(this.layoutPath, freshLayout);
    this.chats.replace([]);
    return {
      clearedEntries,
      config: freshConfig,
      layout: freshLayout,
    };
  }
}
