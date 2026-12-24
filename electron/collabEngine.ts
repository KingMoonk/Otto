import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import WebSocket, { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import {
  applyTextDelta,
  computeTextDelta,
  hashText,
  rebaseDelta,
  SHARED_PROMPT_DOC,
} from '../shared/collabText';
import { merge3 } from '../shared/lineDiff';
import type {
  AgentAwarenessEvent,
  AgentConfig,
  CodeCopilotMode,
  CollabChatEntry,
  CollabFileSyncEvent,
  CollabPeer,
  CollabPromptQueueItem,
  CollabRole,
  CollabRoomState,
  FileEntry,
  SpiderCommandPayload,
  TailscalePeerInfo,
  TailscaleStatusInfo,
} from '../shared/types';
import type { SafetyEngine } from './safety';
import { isPathWithinRoot, resolveRealPath } from './safety';

/** Largest file a guest can open. Only the first open sends the whole file; edits travel as deltas. */
export const MAX_COLLAB_FILE_BYTES = 8 * 1024 * 1024;
/** Total time a guest's search may spend matching its regex on the host's main thread. */
const GUEST_SEARCH_REGEX_BUDGET_MS = 1500;
/** Largest accepted WebSocket frame: one full file plus JSON escaping headroom. */
const MAX_WIRE_BYTES = 24 * 1024 * 1024;
/** Memory budget for cached open documents (host and guest each), evicted least-recently-used. */
const MAX_OPEN_DOC_BYTES = 96 * 1024 * 1024;
const GUEST_FILE_OPEN_TIMEOUT_MS = 30_000;
/** Subscriber id for the host's own window in the shared-doc fan-out. */
const HOST_RENDERER = '__host_renderer__';
/** Shared docs kept in memory with nobody subscribed before the oldest are dropped. */
const MAX_IDLE_YDOCS = 40;

export { applyTextDelta, computeTextDelta, hashText, rebaseDelta, SHARED_PROMPT_DOC };
export type { TextDelta } from '../shared/collabText';

const toB64 = (u: Uint8Array): string => Buffer.from(u).toString('base64');
const fromB64 = (s: unknown): Uint8Array | null => {
  if (typeof s !== 'string' || s.length > MAX_WIRE_BYTES) return null;
  try {
    return new Uint8Array(Buffer.from(s, 'base64'));
  } catch {
    return null;
  }
};
const MAX_GUESTS = 16;
const MAX_OPEN_DOCS = 200;
const MAX_QUEUED_PROMPTS = 20;
const MAX_QUEUED_PROMPTS_PER_AUTHOR = 3;
/** Per-connection flood guard: messages allowed per rolling window before the socket is dropped. */
const RATE_WINDOW_MS = 10_000;
const RATE_MAX_MESSAGES = 600;
const COPILOT_MODES = new Set(['guide', 'pair', 'agent']);

/** Directories a guest may never write into: files there run code on the host (git/husky hooks, VS Code tasks). */
const GUEST_WRITE_BLOCKED_SEGMENTS = new Set(['.git', '.husky', '.vscode', '.idea', 'node_modules']);
/** Secret-bearing files/dirs a guest may never read, beyond the host's blockedPathPatterns. */
const GUEST_READ_BLOCKED_SEGMENTS = new Set([
  '.git',
  '.ssh',
  '.aws',
  '.azure',
  '.gnupg',
  '.docker',
  '.kube',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.git-credentials',
  '.yarnrc',
  '.yarnrc.yml',
]);

/**
 * Host-side policy for a guest-supplied workspace-relative path. Returns an error string when blocked.
 * Exported for tests.
 */
export function checkGuestPathPolicy(rel: string, action: 'read' | 'write'): string | null {
  const segments = rel
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (segments.length === 0) return 'Invalid relative file path';
  for (const seg of segments) {
    // Windows alternate data streams / device names (`file.txt:evil`, `CON`, `nul.txt`).
    if (seg.includes(':')) return 'Invalid relative file path';
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/.test(seg)) return 'Invalid relative file path';
    if (GUEST_READ_BLOCKED_SEGMENTS.has(seg)) return 'This path is private to the host.';
    if (action === 'write' && GUEST_WRITE_BLOCKED_SEGMENTS.has(seg)) {
      return 'Guests cannot modify this folder on the host.';
    }
  }
  const base = segments[segments.length - 1];
  if (/^\.env($|\.)/.test(base) && base !== '.env.example') return 'This path is private to the host.';
  return null;
}

/** Parses one wire frame into an object message, or null (bad JSON, `null`, arrays, primitives). */
export function parseWireMessage(raw: unknown): { type: string; [key: string]: unknown } | null {
  let text: string;
  if (typeof raw === 'string') text = raw;
  else if (Buffer.isBuffer(raw)) text = raw.toString('utf8');
  else if (Array.isArray(raw)) text = Buffer.concat(raw as Buffer[]).toString('utf8');
  else if (raw instanceof ArrayBuffer) text = Buffer.from(raw).toString('utf8');
  else return null;
  if (text.length > MAX_WIRE_BYTES) return null;
  try {
    const msg = JSON.parse(text) as unknown;
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return null;
    const type = (msg as { type?: unknown }).type;
    if (typeof type !== 'string') return null;
    return msg as { type: string; [key: string]: unknown };
  } catch {
    return null;
  }
}

/** Validates a spider choreography payload from the network; returns a bounded copy or null. */
export function sanitizeSpiderCommand(cmd: unknown): SpiderCommandPayload | null {
  if (!cmd || typeof cmd !== 'object' || Array.isArray(cmd)) return null;
  const c = cmd as Partial<SpiderCommandPayload>;
  if (!Array.isArray(c.steps) || c.steps.length === 0 || c.steps.length > 24) return null;
  let size = 0;
  try {
    size = JSON.stringify(cmd).length;
  } catch {
    return null;
  }
  if (size > 16_000) return null;
  const steps = c.steps
    .filter((st) => st && typeof st === 'object' && !Array.isArray(st))
    .map((st) => {
      const copy = { ...(st as unknown as Record<string, unknown>) };
      if (typeof copy.caption === 'string') copy.caption = copy.caption.slice(0, 200);
      if (typeof copy.durationMs === 'number') {
        copy.durationMs = Math.max(0, Math.min(15_000, copy.durationMs || 0));
      }
      return copy as unknown as SpiderCommandPayload['steps'][number];
    });
  if (steps.length === 0) return null;
  return {
    id: typeof c.id === 'string' ? c.id.slice(0, 80) : `remote-${Date.now()}`,
    source: 'user',
    steps,
    interrupt: Boolean(c.interrupt),
  };
}

function sanitizeRelForDisplay(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const clean = v.replace(/\\/g, '/').replace(/^\/+/, '').slice(0, 400);
  if (!clean || clean.includes('..') || /^[a-zA-Z]:/.test(clean)) return undefined;
  return clean;
}

function finiteOr(v: unknown, fallback: number | undefined): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(10_000_000, Math.floor(v))) : fallback;
}

const PEER_COLORS = [
  '#22d3ee', // cyan (host)
  '#a78bfa', // violet
  '#34d399', // emerald
  '#fb923c', // orange
  '#f472b6', // pink
  '#facc15', // amber
  '#38bdf8', // sky
];

const IGNORE_TREE_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-electron',
  'release',
  'build',
  '.next',
  '__pycache__',
  '.venv',
  'venv',
  'target',
]);

export interface ParsedCollabInvite {
  host: string;
  port: number;
  token: string;
}

/**
 * Parses `otto-collab://100.64.47.115:4747#TOKEN`, `ws://host:port#TOKEN`,
 * or `host:port#TOKEN` cleanly.
 */
export function parseCollabInvite(input: string): ParsedCollabInvite | null {
  const trimmed = (input || '').trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/^(?:otto-collab|otto|wss?|https?):\/\//i, '');
  const hashIdx = cleaned.indexOf('#');
  const addrPart = hashIdx >= 0 ? cleaned.slice(0, hashIdx).trim() : cleaned.trim();
  const token = hashIdx >= 0 ? cleaned.slice(hashIdx + 1).trim() : '';
  if (!addrPart) return null;

  const cleanAddr = addrPart.replace(/\/+$/, '');
  const lastColon = cleanAddr.lastIndexOf(':');
  let host = cleanAddr;
  let port = 4747;
  if (lastColon > 0) {
    const maybePort = Number(cleanAddr.slice(lastColon + 1));
    if (Number.isInteger(maybePort) && maybePort >= 1024 && maybePort <= 65535) {
      host = cleanAddr.slice(0, lastColon);
      port = maybePort;
    }
  }
  host = host.replace(/^\[|\]$/g, '').trim();
  if (!host) return null;
  return { host, port, token };
}

function getLocalLanIp(): string {
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal && !info.address.startsWith('100.')) {
        return info.address;
      }
    }
  }
  return '127.0.0.1';
}

export function resolveTailscaleExe(
  platform: NodeJS.Platform = process.platform,
  existsFn: (p: string) => boolean = fs.existsSync
): string {
  const candidates =
    platform === 'win32'
      ? [
          'C:\\Program Files\\Tailscale\\tailscale.exe',
          'C:\\Program Files (x86)\\Tailscale\\tailscale.exe',
        ]
      : platform === 'darwin'
        ? [
            // macOS App Store & standalone .dmg install — rarely on a GUI Electron app's PATH
            '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
            '/opt/homebrew/bin/tailscale',
            '/usr/local/bin/tailscale',
          ]
        : ['/usr/bin/tailscale', '/usr/local/bin/tailscale'];
  for (const candidate of candidates) {
    if (existsFn(candidate)) return candidate;
  }
  return 'tailscale';
}

export async function detectTailscaleStatus(): Promise<TailscaleStatusInfo> {
  const lanIp = getLocalLanIp();
  const exe = resolveTailscaleExe();

  return new Promise((resolve) => {
    execFile(exe, ['status', '--json'], { timeout: 3500, windowsHide: true }, (err, stdout) => {
      if (err || !stdout.trim()) {
        resolve({
          installed: false,
          running: false,
          selfIp: '',
          dnsName: '',
          hostName: os.hostname(),
          lanIp,
          onlinePeers: [],
          error: err ? 'Tailscale CLI unavailable — LAN fallback ready' : undefined,
        });
        return;
      }

      try {
        const data = JSON.parse(stdout) as {
          BackendState?: string;
          TailscaleIPs?: string[];
          Self?: { HostName?: string; DNSName?: string; TailscaleIPs?: string[] };
          Peer?: Record<
            string,
            { HostName?: string; DNSName?: string; TailscaleIPs?: string[]; OS?: string; Online?: boolean }
          >;
        };
        const ips = data.TailscaleIPs || data.Self?.TailscaleIPs || [];
        const ipv4 = ips.find((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip)) || '';
        const dnsName = (data.Self?.DNSName || '').replace(/\.$/, '');
        const hostName = data.Self?.HostName || os.hostname();
        const running = data.BackendState === 'Running' && Boolean(ipv4);

        const peers: TailscalePeerInfo[] = [];
        if (data.Peer && typeof data.Peer === 'object') {
          for (const p of Object.values(data.Peer)) {
            const pip = (p.TailscaleIPs || []).find((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip)) || '';
            if (!pip) continue;
            peers.push({
              hostName: p.HostName || pip,
              dnsName: (p.DNSName || '').replace(/\.$/, ''),
              ip: pip,
              os: p.OS || 'unknown',
              online: Boolean(p.Online),
            });
          }
        }
        peers.sort((a, b) => Number(b.online) - Number(a.online) || a.hostName.localeCompare(b.hostName));

        resolve({
          installed: true,
          running,
          selfIp: ipv4,
          dnsName,
          hostName,
          lanIp,
          onlinePeers: peers.slice(0, 24),
        });
      } catch {
        resolve({
          installed: true,
          running: false,
          selfIp: '',
          dnsName: '',
          hostName: os.hostname(),
          lanIp,
          onlinePeers: [],
          error: 'Could not parse tailscale status JSON',
        });
      }
    });
  });
}

function listWorkspaceTreeSafe(rootDir: string, depth = 3, curDepth = 0, baseRoot = rootDir): FileEntry[] {
  if (curDepth > depth || !rootDir || !fs.existsSync(rootDir)) return [];
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: FileEntry[] = [];
  for (const e of entries) {
    if (e.name.startsWith('.') && e.name !== '.env.example') continue;
    if (e.isDirectory() && IGNORE_TREE_DIRS.has(e.name)) continue;
    const full = path.join(rootDir, e.name);
    const rel = path.relative(baseRoot, full).replace(/\\/g, '/');
    let size = 0;
    let modifiedAt = 0;
    try {
      const st = fs.statSync(full);
      size = st.size;
      modifiedAt = st.mtimeMs;
    } catch {
      continue;
    }
    if (e.isDirectory()) {
      out.push({
        name: e.name,
        path: rel,
        relativePath: rel,
        isDirectory: true,
        size: 0,
        modifiedAt,
        children: listWorkspaceTreeSafe(full, depth, curDepth + 1, baseRoot),
      });
    } else {
      out.push({
        name: e.name,
        path: rel,
        relativePath: rel,
        isDirectory: false,
        size,
        modifiedAt,
      });
    }
  }
  return out.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));
}

function timingSafeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a || '', 'utf8');
  const bufB = Buffer.from(b || '', 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

interface CollabCallbacks {
  getConfig: () => AgentConfig;
  safety: SafetyEngine;
  runOttoPrompt: (params: {
    prompt: string;
    authorName: string;
    copilotMode?: CodeCopilotMode;
    activeFileRel?: string;
    onToken: (tok: string) => void;
    onThinking: (chunk: string) => void;
    onStatus: (st: string) => void;
    onAwareness: (ev: AgentAwarenessEvent) => void;
  }) => Promise<{ content: string; thinking?: string; model?: string }>;
  onStateChanged: (state: CollabRoomState) => void;
  onFileSync: (ev: CollabFileSyncEvent) => void;
  onAwareness: (ev: AgentAwarenessEvent) => void;
  onSpiderCommand: (cmd: SpiderCommandPayload) => void;
  /**
   * Host: run one file tool from a guest's own Otto on this workspace. The engine has already
   * checked role, pause state and paths; this just executes it.
   */
  runGuestTool?: (tool: string, args: Record<string, unknown>, peer: CollabPeer) => Promise<string>;
  /** A shared-doc update from someone else, to apply in this machine's window. */
  onYUpdate?: (fileRel: string, update: Uint8Array) => void;
  /** This window's copy of a shared doc was refused/diverged: replace it with `state`. */
  onYReset?: (fileRel: string, state: Uint8Array) => void;
  /** A shared doc was saved to the host's disk; `hash` = hashText of the saved text. */
  onYSaved?: (fileRel: string, hash: string) => void;
  /** Optional abort hook called when host leaves/stops a room while an Otto prompt is running. */
  abortOttoPrompt?: () => void;
  /** Optional WebSocket ping/pong keepalive interval in ms (defaults to 20s; 0 disables). */
  pingIntervalMs?: number;
}

interface WireMessage {
  type: string;
  [key: string]: unknown;
}

function safeSend(ws: WebSocket | null | undefined, payload: string | WireMessage): boolean {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function createOffState(): CollabRoomState {
  return {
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
}

/** LRU doc cache bounded by count and total characters (stops memory growth from huge or many files). */
function setBoundedDoc(
  map: Map<string, { content: string; revision: number }>,
  rel: string,
  doc: { content: string; revision: number }
): void {
  map.delete(rel);
  map.set(rel, doc);
  let total = 0;
  for (const d of map.values()) total += d.content.length;
  while (map.size > 1 && (map.size > MAX_OPEN_DOCS || total > MAX_OPEN_DOC_BYTES)) {
    const oldest = map.keys().next().value;
    if (oldest === undefined || oldest === rel) break;
    total -= map.get(oldest)?.content.length ?? 0;
    map.delete(oldest);
  }
}

/**
 * Otto Live Collab — Tailscale Desktop-to-Desktop Multiplayer Engine:
 * - Host runs an authenticated WebSocket server reachable over Tailscale (100.x.y.z / MagicDNS) or LAN.
 * - Guests connect with an `otto-collab://host:port#token` invite code from another Otto desktop app.
 * - Real-time file sync, remote cursors/selections, shared team chat, FIFO GPU prompt queue for Otto,
 *   host-controlled roles (`viewer` | `editor` | `codriver`), and strict `SafetyEngine` workspace enforcement.
 */
export class CollabEngine {
  private state: CollabRoomState = createOffState();
  private wss: WebSocketServer | null = null;
  private hostClients = new Map<string, { ws: WebSocket; peer: CollabPeer; alive: boolean }>();
  private guestWs: WebSocket | null = null;
  private guestAlive = true;
  private stateEmitTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private openDocs = new Map<string, { content: string; revision: number }>();
  /** Guest mode: last known host content/revision of files this guest has open (delta base). */
  private guestDocs = new Map<string, { content: string; revision: number }>();
  /** Guest mode: author info for docs being re-fetched after a delta didn't fit. */
  private pendingResyncs = new Map<string, Omit<CollabFileSyncEvent, 'content' | 'revision'>>();
  /**
   * Host: authoritative Yjs doc per shared file (text in 'content'). `lastSaved` is the text on disk
   * as far as collab knows; agent/disk edits are merged relative to it instead of overwriting typing.
   */
  private yDocs = new Map<string, { doc: Y.Doc; subscribers: Set<string>; lastSaved: string | null }>();
  /** Guest: in-flight remote tool calls from this machine's Otto. */
  private pendingRemoteTools = new Map<string, (result: string) => void>();
  /** Guest: in-flight shared-doc opens. */
  private pendingYOpens = new Map<string, (res: { ok: boolean; state?: Uint8Array; error?: string }) => void>();
  private pendingFileOpens = new Map<
    string,
    { resolve: (res: { ok: boolean; content: string; revision: number; error?: string }) => void }
  >();
  private drainingQueue = false;
  private roomGeneration = 0;
  private colorIndex = 1;

  constructor(private cb: CollabCallbacks) {}

  getState(): CollabRoomState {
    return {
      ...this.state,
      peers: this.state.peers.map((p) => ({ ...p, isSelf: p.id === this.state.selfPeerId })),
      messages: [...this.state.messages],
      promptQueue: [...this.state.promptQueue],
      activePrompt: this.state.activePrompt ? { ...this.state.activePrompt } : null,
    };
  }

  private clearScheduledEmit(): void {
    if (this.stateEmitTimer) {
      clearTimeout(this.stateEmitTimer);
      this.stateEmitTimer = null;
    }
  }

  private emitState(): void {
    this.clearScheduledEmit();
    this.cb.onStateChanged(this.getState());
  }

  private scheduleEmitState(delayMs = 40): void {
    if (this.stateEmitTimer) return;
    this.stateEmitTimer = setTimeout(() => {
      this.stateEmitTimer = null;
      this.cb.onStateChanged(this.getState());
    }, delayMs);
    this.stateEmitTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private startHostHeartbeat(): void {
    this.stopHeartbeat();
    const interval = this.cb.pingIntervalMs ?? 20_000;
    if (interval <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      if (!this.wss || this.state.mode !== 'hosting') {
        this.stopHeartbeat();
        return;
      }
      for (const client of this.hostClients.values()) {
        if (!client.alive) {
          try {
            client.ws.terminate();
          } catch {
            // ignore
          }
          continue;
        }
        client.alive = false;
        try {
          if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.ping();
          } else {
            client.ws.terminate();
          }
        } catch {
          try {
            client.ws.terminate();
          } catch {
            // ignore
          }
        }
      }
    }, interval);
    this.heartbeatTimer.unref?.();
  }

  private startGuestHeartbeat(ws: WebSocket): void {
    this.stopHeartbeat();
    this.guestAlive = true;
    const interval = this.cb.pingIntervalMs ?? 20_000;
    if (interval <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      if (this.guestWs !== ws || this.state.mode !== 'joined') {
        this.stopHeartbeat();
        return;
      }
      if (!this.guestAlive) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
        return;
      }
      this.guestAlive = false;
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.ping();
        } else {
          ws.terminate();
        }
      } catch {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
    }, interval);
    this.heartbeatTimer.unref?.();
  }

  private safeResolveWorkspaceRel(relPath: string): { ok: boolean; absPath: string; rel: string; error?: string } {
    const cfg = this.cb.getConfig();
    const ws = path.resolve(cfg.workspacePath);
    const cleanRel = (relPath || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!cleanRel || cleanRel.includes('..')) {
      return { ok: false, absPath: '', rel: '', error: 'Invalid relative file path' };
    }
    const abs = path.resolve(ws, cleanRel);
    if (!isPathWithinRoot(ws, abs)) {
      return { ok: false, absPath: '', rel: '', error: 'Path escapes host workspace' };
    }
    // A symlink/junction inside the workspace must not let guests read or write outside it.
    if (!isPathWithinRoot(resolveRealPath(ws), resolveRealPath(abs))) {
      return { ok: false, absPath: '', rel: '', error: 'Path escapes host workspace' };
    }
    return { ok: true, absPath: abs, rel: path.relative(ws, abs).replace(/\\/g, '/') };
  }

  private isPathAllowedForGuest(action: 'read_file' | 'write_file', absPath: string): { ok: boolean; reason?: string } {
    const cfg = this.cb.getConfig();
    const rel = path.relative(path.resolve(cfg.workspacePath), absPath);
    const policyErr = checkGuestPathPolicy(rel, action === 'write_file' ? 'write' : 'read');
    if (policyErr) return { ok: false, reason: policyErr };
    const ev = this.cb.safety.evaluateTool(cfg, action, { path: absPath });
    if (ev.decision === 'deny') {
      return { ok: false, reason: ev.reason || 'Blocked by host safety rules' };
    }
    return { ok: true };
  }

  private broadcastToGuests(msg: WireMessage, excludePeerId?: string): void {
    if (!this.wss) return;
    const raw = JSON.stringify(msg);
    for (const [peerId, client] of this.hostClients.entries()) {
      if (peerId === excludePeerId) continue;
      safeSend(client.ws, raw);
    }
  }

  private setOpenDoc(rel: string, doc: { content: string; revision: number }): void {
    // Bounded: guests could otherwise grow host memory by editing endless distinct paths.
    setBoundedDoc(this.openDocs, rel, doc);
  }

  // ===========================================================================
  // SHARED DOCS (Yjs): real-time, merge-safe co-editing of files and the shared prompt
  // ===========================================================================

  /** Host: get or load the shared doc for a workspace-relative file (or the shared prompt). */
  private hostGetYDoc(
    rel: string
  ): { ok: true; entry: { doc: Y.Doc; subscribers: Set<string>; lastSaved: string | null } } | { ok: false; error: string } {
    const existing = this.yDocs.get(rel);
    if (existing) return { ok: true, entry: existing };
    let initial = '';
    let lastSaved: string | null = null;
    if (rel !== SHARED_PROMPT_DOC) {
      const resolved = this.safeResolveWorkspaceRel(rel);
      if (!resolved.ok) return { ok: false, error: resolved.error || 'Invalid path' };
      try {
        if (fs.existsSync(resolved.absPath)) {
          const st = fs.statSync(resolved.absPath);
          if (!st.isFile()) return { ok: false, error: 'Not a file' };
          if (st.size > MAX_COLLAB_FILE_BYTES) {
            const mb = (st.size / (1024 * 1024)).toFixed(1);
            return {
              ok: false,
              error: `File is too large to share live (${mb} MB, limit ${MAX_COLLAB_FILE_BYTES / (1024 * 1024)} MB)`,
            };
          }
          initial = fs.readFileSync(resolved.absPath, 'utf8');
          if (initial.includes('\u0000')) return { ok: false, error: 'Binary files cannot be opened in collab' };
          lastSaved = initial;
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Read error' };
      }
    }
    const doc = new Y.Doc();
    if (initial) doc.getText('content').insert(0, initial);
    doc.on('update', (update: Uint8Array, origin: unknown) => this.fanOutYUpdate(rel, update, origin));
    const entry = { doc, subscribers: new Set<string>(), lastSaved };
    this.yDocs.set(rel, entry);
    this.evictIdleYDocs();
    return { ok: true, entry };
  }

  private evictIdleYDocs(): void {
    const idle = Array.from(this.yDocs.entries()).filter(([, e]) => e.subscribers.size === 0);
    let excess = idle.length - MAX_IDLE_YDOCS;
    for (const [rel, e] of idle) {
      if (excess-- <= 0) break;
      e.doc.destroy();
      this.yDocs.delete(rel);
    }
  }

  /** Host: send a doc update to everyone subscribed except whoever made it. */
  private fanOutYUpdate(rel: string, update: Uint8Array, origin: unknown): void {
    const entry = this.yDocs.get(rel);
    if (!entry) return;
    let wire: string | null = null;
    for (const sub of entry.subscribers) {
      if (sub === origin) continue;
      if (sub === HOST_RENDERER) {
        this.cb.onYUpdate?.(rel, update);
        continue;
      }
      const client = this.hostClients.get(sub);
      if (!client) continue;
      wire ??= JSON.stringify({ type: 'ydoc_update', fileRel: rel, update: toB64(update) });
      safeSend(client.ws, wire);
    }
  }

  private notifyYSaved(rel: string, text: string): void {
    const entry = this.yDocs.get(rel);
    if (!entry) return;
    const hash = hashText(text);
    const wire = JSON.stringify({ type: 'ydoc_saved', fileRel: rel, hash });
    for (const sub of entry.subscribers) {
      if (sub === HOST_RENDERER) {
        this.cb.onYSaved?.(rel, hash);
      } else {
        safeSend(this.hostClients.get(sub)?.ws, wire);
      }
    }
  }

  /** Host: write a shared doc's current text to disk. */
  private hostSaveYDoc(rel: string): { ok: boolean; error?: string } {
    if (rel === SHARED_PROMPT_DOC) return { ok: false, error: 'Not a file' };
    const entry = this.yDocs.get(rel);
    const resolved = this.safeResolveWorkspaceRel(rel);
    if (!entry || !resolved.ok) return { ok: false, error: 'File is not open' };
    const text = entry.doc.getText('content').toString();
    try {
      fs.mkdirSync(path.dirname(resolved.absPath), { recursive: true });
      fs.writeFileSync(resolved.absPath, text, 'utf8');
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Save failed on host' };
    }
    entry.lastSaved = text;
    this.notifyYSaved(rel, text);
    return { ok: true };
  }

  /**
   * Host: merge an edit that landed on disk (Otto's tools) into the live shared doc. The edit is
   * computed against the last saved text and moved onto the current text, so people's unsaved
   * typing elsewhere in the file survives. Returns false when no shared doc is open for the file.
   */
  private mergeDiskEditIntoYDoc(rel: string, content: string): boolean {
    const entry = this.yDocs.get(rel);
    if (!entry || rel === SHARED_PROMPT_DOC) return false;
    const text = entry.doc.getText('content');
    const current = text.toString();
    const base = entry.lastSaved ?? '';
    entry.lastSaved = content;
    if (current === content) {
      this.notifyYSaved(rel, content);
      return true;
    }
    const d = computeTextDelta(base, content);
    const rebased = rebaseDelta(base, current, d) ?? computeTextDelta(current, content);
    entry.doc.transact(() => {
      if (rebased.to > rebased.from) text.delete(rebased.from, rebased.to - rebased.from);
      if (rebased.insert) text.insert(rebased.from, rebased.insert);
    }, 'disk');
    this.notifyYSaved(rel, content);
    return true;
  }

  /** Can this guest change this shared doc right now? */
  private guestMayEditYDoc(peer: CollabPeer, rel: string): { ok: boolean; reason?: string } {
    if (peer.role === 'viewer') return { ok: false, reason: 'You are in Viewer (read-only) mode.' };
    if (rel === SHARED_PROMPT_DOC) return { ok: true };
    if (this.state.editsPaused) return { ok: false, reason: 'Host has paused collaborative edits.' };
    const resolved = this.safeResolveWorkspaceRel(rel);
    if (!resolved.ok) return { ok: false, reason: resolved.error };
    const allowed = this.isPathAllowedForGuest('write_file', resolved.absPath);
    return allowed.ok ? { ok: true } : { ok: false, reason: allowed.reason || 'Blocked by host safety rules' };
  }

  /** Host: handle a guest's shared-doc message. Returns true when handled. */
  private handleGuestYMessage(peer: CollabPeer, ws: WebSocket, msg: WireMessage): boolean {
    const rel =
      msg.fileRel === SHARED_PROMPT_DOC
        ? SHARED_PROMPT_DOC
        : (() => {
            const r = this.safeResolveWorkspaceRel(String(msg.fileRel || ''));
            return r.ok ? r.rel : '';
          })();

    if (msg.type === 'ydoc_open') {
      const reqId = String(msg.reqId || '');
      const fail = (error: string) => safeSend(ws, { type: 'ydoc_state', reqId, ok: false, error });
      if (!rel) return fail('Invalid path'), true;
      if (rel !== SHARED_PROMPT_DOC) {
        const resolved = this.safeResolveWorkspaceRel(rel);
        const allowed = resolved.ok ? this.isPathAllowedForGuest('read_file', resolved.absPath) : { ok: false, reason: 'Invalid path' };
        if (!allowed.ok) return fail(allowed.reason || 'Blocked by host safety rules'), true;
      }
      const got = this.hostGetYDoc(rel);
      if (!got.ok) return fail(got.error), true;
      got.entry.subscribers.add(peer.id);
      safeSend(ws, { type: 'ydoc_state', reqId, ok: true, fileRel: rel, state: toB64(Y.encodeStateAsUpdate(got.entry.doc)) });
      return true;
    }

    if (msg.type === 'ydoc_close') {
      this.yDocs.get(rel)?.subscribers.delete(peer.id);
      this.evictIdleYDocs();
      return true;
    }

    if (msg.type === 'ydoc_update' || msg.type === 'ydoc_save') {
      const entry = rel ? this.yDocs.get(rel) : undefined;
      if (!entry || !entry.subscribers.has(peer.id)) return true;
      const may = this.guestMayEditYDoc(peer, rel);
      const resetGuest = (reason?: string) => {
        // CRDT updates can't be rejected piecemeal: put the guest's copy back to the host's state.
        safeSend(ws, { type: 'ydoc_reset', fileRel: rel, state: toB64(Y.encodeStateAsUpdate(entry.doc)) });
        if (reason) safeSend(ws, { type: 'error', message: reason });
      };
      if (msg.type === 'ydoc_update') {
        const update = fromB64(msg.update);
        if (!may.ok || !update) {
          resetGuest(may.reason);
          return true;
        }
        const curLen = entry.doc.getText('content').length;
        if (curLen + update.byteLength > MAX_COLLAB_FILE_BYTES) {
          resetGuest('File exceeds the live-share size limit.');
          return true;
        }
        // Validate against a scratch clone if update is sizable so an oversized compressed update cannot bloat the live doc
        if (update.byteLength > 64 * 1024) {
          const probe = new Y.Doc();
          try {
            Y.applyUpdate(probe, Y.encodeStateAsUpdate(entry.doc));
            Y.applyUpdate(probe, update);
            if (probe.getText('content').length > MAX_COLLAB_FILE_BYTES) {
              resetGuest('File exceeds the live-share size limit.');
              return true;
            }
          } catch {
            resetGuest('Your change could not be applied; your copy was refreshed.');
            return true;
          } finally {
            probe.destroy();
          }
        }
        try {
          Y.applyUpdate(entry.doc, update, peer.id);
        } catch {
          resetGuest('Your change could not be applied; your copy was refreshed.');
          return true;
        }
        return true;
      }
      if (!may.ok || rel === SHARED_PROMPT_DOC) {
        safeSend(ws, { type: 'error', message: may.reason || 'Cannot save this document' });
        return true;
      }
      const saved = this.hostSaveYDoc(rel);
      if (!saved.ok) safeSend(ws, { type: 'error', message: saved.error || 'Save failed on host' });
      else {
        const ev: CollabFileSyncEvent = {
          fileRel: rel,
          content: entry.doc.getText('content').toString(),
          revision: 0,
          authorId: peer.id,
          authorName: peer.name,
          authorColor: peer.color,
          saved: true,
        };
        this.cb.onFileSync(ev);
      }
      return true;
    }
    return false;
  }

  // ===========================================================================
  // GUEST'S OWN OTTO ON THE HOST'S FILES
  // ===========================================================================

  /** Host: check and run a guest agent's file tool. Always returns text for the model. */
  private async hostRunGuestTool(peer: CollabPeer, tool: string, args: Record<string, unknown>): Promise<string> {
    const writes = tool === 'write_file' || tool === 'edit_file' || tool === '__apply_merge';
    const reads = ['read_file', 'multi_read_files', 'list_directory', 'search_files', 'file_outline', '__read_raw'];
    if (!writes && !reads.includes(tool)) return `${tool} is not available over collab.`;
    if (writes && peer.role === 'viewer') return 'Edit refused: you are a Viewer in this room (read-only).';
    if (writes && this.state.editsPaused) return 'Edit refused: the host has paused edits.';

    const pathsToCheck: string[] = [];
    if (tool === 'multi_read_files') {
      const files = Array.isArray(args.files) ? args.files : [];
      for (const f of files) {
        const p = f && typeof f === 'object' ? (f as { path?: unknown }).path : undefined;
        pathsToCheck.push(typeof p === 'string' ? p : '');
      }
    } else if (tool !== 'search_files') {
      pathsToCheck.push(typeof args.path === 'string' ? args.path : '');
    }
    const clean: Record<string, unknown> = { ...args };
    for (const [i, p] of pathsToCheck.entries()) {
      const isRoot = tool === 'list_directory' && (!p.trim() || /^\.?\/?$/.test(p.trim()));
      let absPath: string;
      if (isRoot) {
        absPath = path.resolve(this.cb.getConfig().workspacePath);
      } else {
        const resolved = this.safeResolveWorkspaceRel(p);
        if (!resolved.ok) return `Path refused: ${resolved.error || 'outside the shared workspace'} (${p || 'empty path'})`;
        const allowed = this.isPathAllowedForGuest(writes ? 'write_file' : 'read_file', resolved.absPath);
        if (!allowed.ok) return `Path refused: ${allowed.reason || 'blocked by host safety rules'} (${p})`;
        absPath = resolved.absPath;
      }
      // Always hand the host's tools a path inside its workspace, never the guest's raw string
      if (tool === 'multi_read_files') {
        clean.files = (clean.files as Array<Record<string, unknown>>).map((f, j) => (j === i ? { ...f, path: absPath } : f));
      } else {
        clean.path = absPath;
      }
    }

    if (tool === 'search_files') return this.hostSearchForGuest(args);
    if (tool === '__read_raw') return this.hostReadRaw(String(clean.path));
    if (tool === '__apply_merge') {
      // A reviewed suggestion from the guest's Otto: merge it onto the file as it is now
      const read = JSON.parse(this.hostReadRaw(String(clean.path))) as { ok: boolean; content?: string; error?: string };
      if (!read.ok) return JSON.stringify({ ok: false, error: read.error });
      const base = typeof args.base === 'string' ? args.base : '';
      const theirs = typeof args.theirs === 'string' ? args.theirs : '';
      if (theirs.length > MAX_COLLAB_FILE_BYTES) return JSON.stringify({ ok: false, error: 'Change is too large' });
      const merged = merge3(base, read.content || '', theirs);
      if (!this.cb.runGuestTool) return JSON.stringify({ ok: false, error: 'The host cannot write files right now.' });
      try {
        const out = await this.cb.runGuestTool('write_file', { path: clean.path, content: merged.text }, peer);
        if (!/^Wrote /.test(out)) return JSON.stringify({ ok: false, error: out.slice(0, 300) });
      } catch (err) {
        return JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return JSON.stringify({ ok: true, conflicts: merged.conflicts });
    }
    if (!this.cb.runGuestTool) return 'The host cannot run tools right now.';
    try {
      const out = await this.cb.runGuestTool(tool, clean, peer);
      const ws = this.cb.getConfig().workspacePath;
      // Show workspace-relative paths only: the host's folder layout is none of the guest's business
      return ws ? out.split(ws).join('.') : out;
    } catch (err) {
      return `Tool error on host: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  /** Host: a file's exact text as JSON {ok, exists, content} (for suggestion review). */
  private hostReadRaw(absPath: string): string {
    try {
      if (!fs.existsSync(absPath)) return JSON.stringify({ ok: true, exists: false, content: '' });
      const st = fs.statSync(absPath);
      if (!st.isFile()) return JSON.stringify({ ok: false, error: 'Not a file' });
      if (st.size > MAX_COLLAB_FILE_BYTES) return JSON.stringify({ ok: false, error: 'File is too large' });
      const content = fs.readFileSync(absPath, 'utf8');
      if (content.includes('\u0000')) return JSON.stringify({ ok: false, error: 'Binary file' });
      return JSON.stringify({ ok: true, exists: true, content });
    } catch (err) {
      return JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'Read error' });
    }
  }

  /** Host: text search across files a guest may read (bounded). */
  private hostSearchForGuest(args: Record<string, unknown>): string {
    const query = String(args.query ?? args.pattern ?? '').trim();
    if (!query) return 'Provide a `query` to search for.';
    const ws = this.cb.getConfig().workspacePath;
    if (!ws) return 'Host has no workspace open.';
    // A guest's regex runs on the host's main thread. Spotting slow patterns by their shape misses many
    // (`((a+))+$`, `(a|a)+$`), so regexes run in a vm context under a time budget for the whole search.
    let regexOk = query.length <= 160;
    try {
      new RegExp(query, 'i');
    } catch {
      regexOk = false;
    }
    const needle = query.toLowerCase();
    const sandbox = vm.createContext(Object.assign(Object.create(null), { query, lines: '[]' }));
    const script = new vm.Script(
      `(() => { const re = new RegExp(query, 'i'); const out = []; JSON.parse(lines).forEach((l, i) => { if (out.length < 80 && re.test(l)) out.push(i); }); return out.join(','); })()`
    );
    let budgetMs = GUEST_SEARCH_REGEX_BUDGET_MS;
    let timedOut = false;
    const matchLines = (lines: string[]): number[] => {
      if (!regexOk) return lines.flatMap((l, i) => (l.toLowerCase().includes(needle) ? [i] : []));
      const started = performance.now();
      try {
        sandbox.lines = JSON.stringify(lines);
        const found = String(script.runInContext(sandbox, { timeout: Math.max(1, Math.ceil(budgetMs)) }));
        return found ? found.split(',').map(Number) : [];
      } catch {
        timedOut = true;
        return [];
      } finally {
        budgetMs -= performance.now() - started;
        if (budgetMs <= 0) timedOut = true;
      }
    };
    const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'release', 'out', '.next', 'coverage', '__pycache__', '.venv']);
    const hits: string[] = [];
    let scanned = 0;
    const walk = (dir: string, depth: number) => {
      if (depth > 12 || hits.length >= 80 || scanned > 4000 || timedOut) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (hits.length >= 80 || timedOut) return;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (!SKIP.has(e.name) && !e.name.startsWith('.')) walk(abs, depth + 1);
          continue;
        }
        if (!e.isFile() || !this.isPathAllowedForGuest('read_file', abs).ok) continue;
        try {
          if (fs.statSync(abs).size > 1024 * 1024) continue;
          const text = fs.readFileSync(abs, 'utf8');
          if (text.includes('\u0000')) continue;
          scanned++;
          const lines = text.split(/\r?\n/);
          const rel = path.relative(ws, abs).replace(/\\/g, '/');
          for (const i of matchLines(lines)) {
            if (hits.length < 80) hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
          }
        } catch {
          // unreadable file
        }
      }
    };
    walk(ws, 0);
    if (timedOut) hits.push('[Search stopped early: this regex is too slow. Use a simpler pattern or plain text.]');
    return hits.length ? hits.join('\n') : `No matches for "${query}".`;
  }

  /** Guest: run one of this machine's Otto's file tools on the host's workspace. */
  runRemoteTool(tool: string, args: Record<string, unknown>): Promise<string> {
    if (this.state.mode !== 'joined' || !this.guestWs || this.guestWs.readyState !== WebSocket.OPEN) {
      return Promise.resolve('Not connected to the collab host.');
    }
    const reqId = `at-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingRemoteTools.delete(reqId)) resolve('The host did not answer in time.');
      }, 60_000);
      this.pendingRemoteTools.set(reqId, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      if (!safeSend(this.guestWs, { type: 'agent_tool', reqId, tool, args })) {
        clearTimeout(timer);
        this.pendingRemoteTools.delete(reqId);
        resolve('Not connected to the collab host.');
      }
    });
  }

  /** Open a shared doc for this machine's window: returns its full Yjs state. */
  async yOpen(fileRel: string): Promise<{ ok: boolean; fileRel?: string; state?: Uint8Array; error?: string }> {
    const rel =
      fileRel === SHARED_PROMPT_DOC ? SHARED_PROMPT_DOC : (fileRel || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (this.state.mode === 'hosting') {
      const key = rel === SHARED_PROMPT_DOC ? rel : (() => {
        const r = this.safeResolveWorkspaceRel(rel);
        return r.ok ? r.rel : '';
      })();
      if (!key) return { ok: false, error: 'Invalid path' };
      const got = this.hostGetYDoc(key);
      if (!got.ok) return { ok: false, error: got.error };
      got.entry.subscribers.add(HOST_RENDERER);
      return { ok: true, fileRel: key, state: Y.encodeStateAsUpdate(got.entry.doc) };
    }
    if (this.state.mode !== 'joined' || !this.guestWs || this.guestWs.readyState !== WebSocket.OPEN) {
      return { ok: false, error: 'Not connected to a collab room' };
    }
    const reqId = `yo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingYOpens.delete(reqId)) resolve({ ok: false, error: 'Timed out loading remote file' });
      }, GUEST_FILE_OPEN_TIMEOUT_MS);
      this.pendingYOpens.set(reqId, (res) => {
        clearTimeout(timer);
        resolve({ ...res, fileRel: rel });
      });
      if (!safeSend(this.guestWs, { type: 'ydoc_open', reqId, fileRel: rel })) {
        clearTimeout(timer);
        this.pendingYOpens.delete(reqId);
        resolve({ ok: false, error: 'Not connected to a collab room' });
      }
    });
  }

  /** An edit made in this machine's window. */
  yUpdate(fileRel: string, update: Uint8Array): void {
    if (!(update instanceof Uint8Array) || update.byteLength === 0) return;
    if (this.state.mode === 'hosting') {
      const entry = this.yDocs.get(fileRel);
      if (!entry) return;
      try {
        Y.applyUpdate(entry.doc, update, HOST_RENDERER);
      } catch {
        this.cb.onYReset?.(fileRel, Y.encodeStateAsUpdate(entry.doc));
      }
      return;
    }
    if (this.state.mode === 'joined') {
      safeSend(this.guestWs, { type: 'ydoc_update', fileRel, update: toB64(update) });
    }
  }

  yClose(fileRel: string): void {
    if (this.state.mode === 'hosting') {
      this.yDocs.get(fileRel)?.subscribers.delete(HOST_RENDERER);
      this.evictIdleYDocs();
      return;
    }
    if (this.state.mode === 'joined') {
      safeSend(this.guestWs, { type: 'ydoc_close', fileRel });
    }
  }

  /** Save a shared doc to the host's disk (host directly, guest via the host). */
  ySave(fileRel: string): { ok: boolean; error?: string } {
    if (this.state.mode === 'hosting') return this.hostSaveYDoc(fileRel);
    if (this.state.mode === 'joined' && safeSend(this.guestWs, { type: 'ydoc_save', fileRel })) {
      return { ok: true };
    }
    return { ok: false, error: 'Not connected to a collab room' };
  }

  /** Host: switch the room between one shared prompt and individual prompt boxes. */
  setPromptMode(mode: 'shared' | 'individual'): CollabRoomState {
    if (this.state.mode !== 'hosting') return this.getState();
    const next = mode === 'shared' ? 'shared' : 'individual';
    if (this.state.promptMode !== next) {
      this.state.promptMode = next;
      this.appendSystemMessage(
        next === 'shared'
          ? 'Host turned on the shared prompt: everyone drafts one prompt together.'
          : 'Host switched to individual prompts.'
      );
      this.syncSnapshotToGuests();
      this.emitState();
    }
    return this.getState();
  }

  /** file_sync wire payload: a delta against the previous revision when there is one, else full content. */
  private buildFileSyncWire(
    ev: CollabFileSyncEvent,
    prev: { content: string; revision: number } | undefined
  ): WireMessage {
    if (prev && prev.revision === ev.revision - 1) {
      const { content, ...meta } = ev;
      return {
        type: 'file_sync',
        event: {
          ...meta,
          delta: computeTextDelta(prev.content, content),
          baseRevision: prev.revision,
          length: content.length,
        },
      };
    }
    return { type: 'file_sync', event: ev };
  }

  /** Guest: re-fetch a doc whose delta didn't apply, then hand the editor the full fresh content. */
  private requestGuestResync(fileRel: string, meta: Omit<CollabFileSyncEvent, 'content' | 'revision'>): void {
    this.guestDocs.delete(fileRel);
    if (!this.guestWs || this.guestWs.readyState !== WebSocket.OPEN) return;
    this.pendingResyncs.set(fileRel, meta);
    const reqId = `rs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    if (!safeSend(this.guestWs, { type: 'file_open', reqId, fileRel })) {
      this.pendingResyncs.delete(fileRel);
    }
  }

  private syncSnapshotToGuests(): void {
    const snap = this.getState();
    // Never leak room token back over general state broadcast
    this.broadcastToGuests({
      type: 'room_state',
      state: {
        ...snap,
        token: '',
        inviteCode: '',
        dnsInviteCode: '',
      },
    });
  }

  private appendSystemMessage(text: string): void {
    const entry: CollabChatEntry = {
      id: `sys-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      authorId: 'system',
      authorName: 'Room',
      authorColor: '#94a3b8',
      kind: 'system',
      content: text,
      timestamp: Date.now(),
    };
    this.state.messages = [...this.state.messages, entry].slice(-120);
  }

  // ===========================================================================
  // HOST MODE
  // ===========================================================================

  async startHosting(opts?: {
    displayName?: string;
    port?: number;
    defaultGuestRole?: 'editor' | 'viewer' | 'codriver';
    roomName?: string;
  }): Promise<{ ok: boolean; state: CollabRoomState; error?: string }> {
    await this.leaveOrStop();

    const cfg = this.cb.getConfig();
    const tsStatus = await detectTailscaleStatus();
    const rawPort = Number(opts?.port ?? 4747);
    const port = Number.isInteger(rawPort) ? Math.max(0, Math.min(65535, rawPort)) : 4747;
    const token = crypto.randomBytes(9).toString('base64url');
    const hostName = (opts?.displayName || tsStatus.hostName || 'Host').trim().slice(0, 28);
    const workspaceName = path.basename(cfg.workspacePath || 'Workspace') || 'Workspace';
    const selfPeerId = `host-${crypto.randomBytes(4).toString('hex')}`;

    try {
      const server = await new Promise<WebSocketServer>((resolve, reject) => {
        const s = new WebSocketServer({ host: '0.0.0.0', port, maxPayload: MAX_WIRE_BYTES });
        const onErr = (e: Error) => reject(e);
        s.once('error', onErr);
        s.once('listening', () => {
          s.off('error', onErr);
          resolve(s);
        });
      });

      this.wss = server;
      // A server 'error' after listening (e.g. network adapter reset) would otherwise be uncaught.
      server.on('error', (e) => {
        this.appendSystemMessage(`Collab server error: ${e.message}`);
        this.emitState();
      });
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port || 4747;
      const primaryIp = tsStatus.running && tsStatus.selfIp ? tsStatus.selfIp : tsStatus.lanIp;
      const hostAddress = `${primaryIp}:${boundPort}`;
      const dnsAddress = tsStatus.running && tsStatus.dnsName ? `${tsStatus.dnsName}:${boundPort}` : undefined;
      const hostPeer: CollabPeer = {
        id: selfPeerId,
        name: hostName,
        color: PEER_COLORS[0],
        role: 'host',
        joinedAt: Date.now(),
        isSelf: true,
      };

      this.state = {
        mode: 'hosting',
        roomId: `room-${crypto.randomBytes(4).toString('hex')}`,
        roomName: (opts?.roomName || `${workspaceName} Live`).slice(0, 48),
        hostAddress,
        dnsAddress,
        port: boundPort,
        token,
        inviteCode: `otto-collab://${hostAddress}#${token}`,
        dnsInviteCode: dnsAddress ? `otto-collab://${dnsAddress}#${token}` : undefined,
        selfPeerId,
        selfName: hostName,
        selfRole: 'host',
        defaultGuestRole: opts?.defaultGuestRole || 'editor',
        editsPaused: false,
        promptMode: 'individual',
        workspaceName,
        peers: [hostPeer],
        messages: [],
        promptQueue: [],
        activePrompt: null,
        streamContent: '',
        streamThinking: '',
        streamStatus: '',
        files: listWorkspaceTreeSafe(cfg.workspacePath, 3),
      };
      this.appendSystemMessage(
        `Hosting "${this.state.roomName}" on ${tsStatus.running ? `Tailscale (${hostAddress})` : `LAN (${hostAddress})`}. Share your invite code with collaborators.`
      );

      server.on('connection', (ws) => this.handleIncomingGuest(ws));
      this.startHostHeartbeat();
      this.emitState();
      return { ok: true, state: this.getState() };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state = { ...createOffState(), error: msg };
      this.emitState();
      return { ok: false, state: this.getState(), error: msg };
    }
  }

  private handleIncomingGuest(ws: WebSocket): void {
    let authedPeerId: string | null = null;
    // Socket-level errors (bad frames, oversize payload, resets) must never crash the host process.
    ws.on('error', () => {
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    });
    if (this.hostClients.size >= MAX_GUESTS) {
      ws.close(4005, 'Room is full');
      return;
    }
    const authTimeout = setTimeout(() => {
      if (!authedPeerId && ws.readyState === WebSocket.OPEN) {
        ws.close(4001, 'Auth timeout');
      }
    }, 6000);
    let windowStart = Date.now();
    let windowCount = 0;

    ws.on('pong', () => {
      if (!authedPeerId) return;
      const client = this.hostClients.get(authedPeerId);
      if (client) client.alive = true;
    });

    ws.on('message', (rawBuf) => {
      if (authedPeerId) {
        const client = this.hostClients.get(authedPeerId);
        if (client) client.alive = true;
      }
      const now = Date.now();
      if (now - windowStart > RATE_WINDOW_MS) {
        windowStart = now;
        windowCount = 0;
      }
      windowCount += 1;
      if (windowCount > RATE_MAX_MESSAGES) {
        ws.close(4008, 'Rate limit exceeded');
        return;
      }
      // Any non-object frame (e.g. the JSON text `null`) used to throw on `msg.type` and crash the
      // host's main process — reachable by anyone who can connect, before authentication.
      const msg = parseWireMessage(rawBuf);
      if (!msg) return;
      try {
        this.handleWireFromGuest(ws, msg, authedPeerId, (id) => {
          authedPeerId = id;
          clearTimeout(authTimeout);
        });
      } catch {
        // ignore a malformed message
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      if (!authedPeerId) return;
      const leaving = this.hostClients.get(authedPeerId);
      this.hostClients.delete(authedPeerId);
      for (const entry of this.yDocs.values()) entry.subscribers.delete(authedPeerId);
      this.state.peers = this.state.peers.filter((p) => p.id !== authedPeerId);
      // Drop the departed guest's queued prompts so they don't keep burning the host GPU.
      const leftId = authedPeerId;
      this.state.promptQueue = this.state.promptQueue.filter((q) => q.authorId !== leftId);
      if (leaving) {
        this.appendSystemMessage(`${leaving.peer.name} left the room.`);
      }
      this.syncSnapshotToGuests();
      this.emitState();
    });
  }

  private handleWireFromGuest(
    ws: WebSocket,
    msg: WireMessage,
    authedPeerId: string | null,
    onAuthed: (peerId: string) => void
  ): void {
    {
      if (!authedPeerId) {
        if (msg.type !== 'hello') {
          ws.close(4001, 'Expected hello handshake');
          return;
        }
        const providedToken = String(msg.token || '');
        if (!timingSafeTokenEquals(providedToken, this.state.token)) {
          safeSend(ws, { type: 'error', message: 'Invalid room invite token.' });
          ws.close(4001, 'Invalid token');
          return;
        }
        const peerId = `peer-${crypto.randomBytes(4).toString('hex')}`;
        const guestName = String(msg.name || 'Collaborator').trim().slice(0, 28) || 'Collaborator';
        const color = PEER_COLORS[this.colorIndex % PEER_COLORS.length];
        this.colorIndex += 1;

        const peer: CollabPeer = {
          id: peerId,
          name: guestName,
          color,
          role: this.state.defaultGuestRole,
          joinedAt: Date.now(),
        };
        onAuthed(peerId);
        this.hostClients.set(peerId, { ws, peer, alive: true });
        this.state.peers = [...this.state.peers, peer];
        this.appendSystemMessage(`${guestName} joined as ${peer.role}.`);

        // Send personalized welcome + full room snapshot
        safeSend(ws, {
          type: 'welcome',
          selfPeerId: peerId,
          selfRole: peer.role,
          state: {
            ...this.getState(),
            token: '',
            inviteCode: '',
            dnsInviteCode: '',
          },
        });
        this.syncSnapshotToGuests();
        this.emitState();
        return;
      }

      const client = this.hostClients.get(authedPeerId);
      if (!client) return;
      void this.handleGuestMessage(client.peer, ws, msg).catch(() => {
        // never let a guest message reject unhandled
      });
    }
  }

  private async handleGuestMessage(peer: CollabPeer, ws: WebSocket, msg: WireMessage): Promise<void> {
    if (msg.type.startsWith('ydoc_') && this.handleGuestYMessage(peer, ws, msg)) return;
    if (msg.type === 'agent_tool') {
      const reqId = String(msg.reqId || '');
      const tool = String(msg.tool || '');
      const args = msg.args && typeof msg.args === 'object' && !Array.isArray(msg.args) ? (msg.args as Record<string, unknown>) : {};
      const result = await this.hostRunGuestTool(peer, tool, args);
      safeSend(ws, { type: 'agent_tool_result', reqId, result });
      return;
    }
    if (msg.type === 'file_open') {
      const reqId = String(msg.reqId || '');
      const fileRel = String(msg.fileRel || '');
      const resolved = this.safeResolveWorkspaceRel(fileRel);
      if (!resolved.ok) {
        safeSend(ws, { type: 'file_open_res', reqId, ok: false, error: resolved.error });
        return;
      }
      const allowed = this.isPathAllowedForGuest('read_file', resolved.absPath);
      if (!allowed.ok) {
        safeSend(ws, { type: 'file_open_res', reqId, ok: false, error: allowed.reason });
        return;
      }
      const cached = this.openDocs.get(resolved.rel);
      if (cached) {
        this.setOpenDoc(resolved.rel, cached);
        safeSend(ws, {
          type: 'file_open_res',
          reqId,
          ok: true,
          fileRel: resolved.rel,
          content: cached.content,
          revision: cached.revision,
        });
        return;
      }
      try {
        if (!fs.existsSync(resolved.absPath)) {
          safeSend(ws, { type: 'file_open_res', reqId, ok: false, error: 'File not found' });
          return;
        }
        const st = fs.statSync(resolved.absPath);
        if (!st.isFile()) {
          safeSend(ws, { type: 'file_open_res', reqId, ok: false, error: 'Not a file' });
          return;
        }
        if (st.size > MAX_COLLAB_FILE_BYTES) {
          const mb = (st.size / (1024 * 1024)).toFixed(1);
          safeSend(ws, {
            type: 'file_open_res',
            reqId,
            ok: false,
            error: `File is too large to share live (${mb} MB, limit ${MAX_COLLAB_FILE_BYTES / (1024 * 1024)} MB)`,
          });
          return;
        }
        const content = fs.readFileSync(resolved.absPath, 'utf8');
        if (content.includes('\u0000')) {
          safeSend(ws, { type: 'file_open_res', reqId, ok: false, error: 'Binary files cannot be opened in collab' });
          return;
        }
        this.setOpenDoc(resolved.rel, { content, revision: 1 });
        safeSend(ws, {
          type: 'file_open_res',
          reqId,
          ok: true,
          fileRel: resolved.rel,
          content,
          revision: 1,
        });
      } catch (err) {
        safeSend(ws, {
          type: 'file_open_res',
          reqId,
          ok: false,
          error: err instanceof Error ? err.message : 'Read error',
        });
      }
      return;
    }

    if (msg.type === 'cursor_update') {
      const updated = this.state.peers.find((p) => p.id === peer.id);
      if (updated) {
        // The host UI's "follow peer" opens activeFileRel from disk, so it must stay inside the workspace.
        updated.activeFileRel =
          msg.fileRel === undefined ? updated.activeFileRel : sanitizeRelForDisplay(msg.fileRel);
        updated.cursorLine = finiteOr(msg.line, updated.cursorLine);
        updated.cursorCol = finiteOr(msg.col, updated.cursorCol);
        updated.selectionStartLine = finiteOr(msg.selStartLine, undefined);
        updated.selectionStartCol = finiteOr(msg.selStartCol, undefined);
        updated.selectionEndLine = finiteOr(msg.selEndLine, undefined);
        updated.selectionEndCol = finiteOr(msg.selEndCol, undefined);
        this.broadcastToGuests({
          type: 'peer_cursor',
          peerId: peer.id,
          fileRel: updated.activeFileRel ?? null,
          line: updated.cursorLine,
          col: updated.cursorCol,
          selStartLine: updated.selectionStartLine,
          selStartCol: updated.selectionStartCol,
          selEndLine: updated.selectionEndLine,
          selEndCol: updated.selectionEndCol,
        });
        this.scheduleEmitState(50);
      }
      return;
    }

    if (msg.type === 'file_edit' || msg.type === 'file_save') {
      if (peer.role === 'viewer' || this.state.editsPaused) {
        safeSend(ws, {
          type: 'error',
          message: this.state.editsPaused
            ? 'Host has paused collaborative edits.'
            : 'You are in Viewer (read-only) mode.',
        });
        return;
      }
      const fileRel = String(msg.fileRel || '');
      if (typeof msg.content !== 'string' && !msg.delta) return;
      const resolved = this.safeResolveWorkspaceRel(fileRel);
      if (!resolved.ok) return;
      const allowed = this.isPathAllowedForGuest('write_file', resolved.absPath);
      if (!allowed.ok) {
        safeSend(ws, { type: 'error', message: allowed.reason || 'Blocked by host safety rules' });
        return;
      }

      const prev = this.openDocs.get(resolved.rel);
      let content: string;
      if (typeof msg.content === 'string') {
        content = msg.content;
      } else {
        // Delta edit: only valid against the exact revision the guest based it on.
        const applied =
          prev && msg.baseRevision === prev.revision ? applyTextDelta(prev.content, msg.delta) : null;
        if (applied === null || (typeof msg.length === 'number' && applied.length !== msg.length)) {
          safeSend(ws, { type: 'edit_rejected', fileRel: resolved.rel });
          return;
        }
        content = applied;
      }
      if (content.length > MAX_COLLAB_FILE_BYTES) {
        safeSend(ws, { type: 'error', message: 'File is too large to share live.' });
        return;
      }
      const nextRev = (prev?.revision || 0) + 1;
      this.setOpenDoc(resolved.rel, { content, revision: nextRev });

      const shouldSave = msg.type === 'file_save';
      if (shouldSave) {
        try {
          fs.mkdirSync(path.dirname(resolved.absPath), { recursive: true });
          fs.writeFileSync(resolved.absPath, content, 'utf8');
        } catch (err) {
          safeSend(ws, {
            type: 'error',
            message: err instanceof Error ? err.message : 'Save failed on host',
          });
          return;
        }
      }

      const ev: CollabFileSyncEvent = {
        fileRel: resolved.rel,
        content,
        revision: nextRev,
        authorId: peer.id,
        authorName: peer.name,
        authorColor: peer.color,
        saved: shouldSave,
      };
      safeSend(ws, { type: 'edit_ack', fileRel: resolved.rel, revision: nextRev });
      this.broadcastToGuests(this.buildFileSyncWire(ev, prev), peer.id);
      this.cb.onFileSync(ev);
      return;
    }

    if (msg.type === 'chat_send') {
      const content = String(msg.content || '').trim().slice(0, 2000);
      if (!content) return;
      const entry: CollabChatEntry = {
        id: `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        authorId: peer.id,
        authorName: peer.name,
        authorColor: peer.color,
        kind: 'team_chat',
        content,
        timestamp: Date.now(),
      };
      this.state.messages = [...this.state.messages, entry].slice(-120);
      this.syncSnapshotToGuests();
      this.emitState();
      return;
    }

    if (msg.type === 'prompt_otto') {
      // Prompting runs tools on the host machine: only host-trusted Co-Drivers may do it.
      if (peer.role !== 'codriver') {
        safeSend(ws, { type: 'error', message: 'Only Co-Drivers can prompt the host\'s Otto. Ask the host to promote you.' });
        return;
      }
      const prompt = String(msg.prompt || '').trim().slice(0, 4000);
      if (!prompt) return;
      const mine = this.state.promptQueue.filter((q) => q.authorId === peer.id).length;
      if (this.state.promptQueue.length >= MAX_QUEUED_PROMPTS || mine >= MAX_QUEUED_PROMPTS_PER_AUTHOR) {
        safeSend(ws, { type: 'error', message: 'Otto prompt queue is full — try again shortly.' });
        return;
      }
      // activeFileRel is read from the host disk into the agent's context and its reply is streamed
      // back to guests; an unchecked `../../.ssh/id_rsa` here was a host file-exfiltration path.
      let activeFileRel: string | undefined;
      if (typeof msg.activeFileRel === 'string' && msg.activeFileRel.trim()) {
        const r = this.safeResolveWorkspaceRel(msg.activeFileRel);
        if (r.ok && this.isPathAllowedForGuest('read_file', r.absPath).ok) activeFileRel = r.rel;
      }
      this.enqueuePromptOnHost({
        authorId: peer.id,
        authorName: peer.name,
        authorColor: peer.color,
        prompt,
        copilotMode:
          typeof msg.copilotMode === 'string' && COPILOT_MODES.has(msg.copilotMode)
            ? (msg.copilotMode as CodeCopilotMode)
            : undefined,
        activeFileRel,
      });
      return;
    }

    if (msg.type === 'spider_command' && msg.command) {
      const cmd = sanitizeSpiderCommand(msg.command);
      if (!cmd) return;
      this.broadcastToGuests({ type: 'spider_command', command: cmd }, peer.id);
      this.cb.onSpiderCommand(cmd);
    }
  }

  private enqueuePromptOnHost(params: {
    authorId: string;
    authorName: string;
    authorColor: string;
    prompt: string;
    copilotMode?: CodeCopilotMode;
    activeFileRel?: string;
  }): void {
    const item: CollabPromptQueueItem = {
      id: `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      authorId: params.authorId,
      authorName: params.authorName,
      authorColor: params.authorColor,
      prompt: params.prompt,
      copilotMode: params.copilotMode,
      activeFileRel: params.activeFileRel,
      queuedAt: Date.now(),
    };
    const promptMsg: CollabChatEntry = {
      id: `pm-${item.id}`,
      authorId: params.authorId,
      authorName: params.authorName,
      authorColor: params.authorColor,
      kind: 'otto_prompt',
      content: params.prompt,
      timestamp: Date.now(),
    };
    this.state.messages = [...this.state.messages, promptMsg].slice(-120);
    this.state.promptQueue = [...this.state.promptQueue, item];
    this.syncSnapshotToGuests();
    this.emitState();
    void this.drainPromptQueue();
  }

  private async drainPromptQueue(): Promise<void> {
    if (this.drainingQueue || this.state.mode !== 'hosting') return;
    this.drainingQueue = true;
    const gen = this.roomGeneration;
    try {
      while (this.state.promptQueue.length > 0 && this.state.mode === 'hosting' && gen === this.roomGeneration) {
        const next = this.state.promptQueue.shift()!;
        this.state.activePrompt = next;
        this.state.streamContent = '';
        this.state.streamThinking = '';
        this.state.streamStatus = `Running prompt from ${next.authorName}...`;
        this.syncSnapshotToGuests();
        this.emitState();

        try {
          const res = await this.cb.runOttoPrompt({
            prompt: next.prompt,
            authorName: next.authorName,
            copilotMode: next.copilotMode,
            activeFileRel: next.activeFileRel,
            onToken: (tok) => {
              if (gen !== this.roomGeneration) return;
              this.state.streamContent = (this.state.streamContent + tok).slice(-200_000);
              this.broadcastToGuests({ type: 'stream_token', token: tok });
              this.scheduleEmitState(40);
            },
            onThinking: (chunk) => {
              if (gen !== this.roomGeneration) return;
              this.state.streamThinking = (this.state.streamThinking + chunk).slice(-200_000);
              this.broadcastToGuests({ type: 'stream_thinking', chunk });
              this.scheduleEmitState(40);
            },
            onStatus: (st) => {
              if (gen !== this.roomGeneration) return;
              this.state.streamStatus = st;
              this.broadcastToGuests({ type: 'stream_status', status: st });
              this.emitState();
            },
            onAwareness: (ev) => {
              if (gen !== this.roomGeneration) return;
              this.broadcastToGuests({ type: 'awareness', event: ev });
              this.cb.onAwareness(ev);
            },
          });

          if (gen !== this.roomGeneration) break;

          const replyEntry: CollabChatEntry = {
            id: `rep-${Date.now().toString(36)}`,
            authorId: 'otto',
            authorName: this.cb.getConfig().assistantNickname || 'Otto',
            authorColor: '#10b981',
            kind: 'otto_reply',
            content: res.content || this.state.streamContent || '(Done)',
            thinking: res.thinking || this.state.streamThinking || undefined,
            model: res.model,
            timestamp: Date.now(),
          };
          this.state.messages = [...this.state.messages, replyEntry].slice(-120);
        } catch (err) {
          if (gen !== this.roomGeneration) break;
          this.appendSystemMessage(
            `Otto prompt error: ${err instanceof Error ? err.message : String(err)}`
          );
        } finally {
          if (gen === this.roomGeneration) {
            this.state.activePrompt = null;
            this.state.streamContent = '';
            this.state.streamThinking = '';
            this.state.streamStatus = '';
            this.syncSnapshotToGuests();
            this.emitState();
          }
        }
      }
    } finally {
      this.drainingQueue = false;
      if (this.state.mode === 'hosting' && this.state.promptQueue.length > 0) {
        void this.drainPromptQueue();
      }
    }
  }

  // ---- Host Controls ----

  setPeerRole(peerId: string, role: 'viewer' | 'editor' | 'codriver'): CollabRoomState {
    if (this.state.mode !== 'hosting') return this.getState();
    const client = this.hostClients.get(peerId);
    const peer = this.state.peers.find((p) => p.id === peerId);
    if (peer && peer.role !== 'host') {
      peer.role = role;
      if (client) {
        client.peer.role = role;
        safeSend(client.ws, { type: 'role_changed', role });
      }
      this.appendSystemMessage(`${peer.name}'s role changed to ${role}.`);
      this.syncSnapshotToGuests();
      this.emitState();
    }
    return this.getState();
  }

  kickPeer(peerId: string): CollabRoomState {
    if (this.state.mode !== 'hosting') return this.getState();
    const client = this.hostClients.get(peerId);
    if (client) {
      try {
        if (client.ws.readyState === WebSocket.OPEN) {
          safeSend(client.ws, { type: 'kicked', message: 'You were removed by the host.' });
          client.ws.close(4003, 'Kicked by host');
        } else {
          client.ws.terminate();
        }
      } catch {
        // ignore closing errors
      }
      this.hostClients.delete(peerId);
    }
    for (const entry of this.yDocs.values()) {
      entry.subscribers.delete(peerId);
    }
    this.evictIdleYDocs();
    this.state.peers = this.state.peers.filter((p) => p.id !== peerId);
    this.syncSnapshotToGuests();
    this.emitState();
    return this.getState();
  }

  setEditsPaused(paused: boolean): CollabRoomState {
    if (this.state.mode !== 'hosting') return this.getState();
    this.state.editsPaused = Boolean(paused);
    this.appendSystemMessage(
      this.state.editsPaused ? 'Host paused guest edits.' : 'Host resumed guest edits.'
    );
    this.syncSnapshotToGuests();
    this.emitState();
    return this.getState();
  }

  refreshWorkspaceTree(): void {
    if (this.state.mode !== 'hosting') return;
    this.state.files = listWorkspaceTreeSafe(this.cb.getConfig().workspacePath, 3);
    this.syncSnapshotToGuests();
    this.emitState();
  }

  /** Called when Otto or Host modifies a file on disk so connected guests stay 100% live-synced! */
  broadcastHostDiskEdit(fileRel: string, content: string, authorName = 'Otto'): void {
    if (this.state.mode !== 'hosting') return;
    const cleanRel = fileRel.replace(/\\/g, '/').replace(/^\/+/, '');
    if (this.mergeDiskEditIntoYDoc(cleanRel, content)) return;
    const prev = this.openDocs.get(cleanRel);
    const nextRev = (prev?.revision || 0) + 1;
    this.setOpenDoc(cleanRel, { content, revision: nextRev });
    const ev: CollabFileSyncEvent = {
      fileRel: cleanRel,
      content,
      revision: nextRev,
      authorId: 'otto',
      authorName,
      authorColor: '#10b981',
      saved: true,
    };
    this.broadcastToGuests(this.buildFileSyncWire(ev, prev));
  }

  // ===========================================================================
  // GUEST MODE
  // ===========================================================================

  async joinRoom(params: {
    inviteOrHost: string;
    token?: string;
    displayName?: string;
  }): Promise<{ ok: boolean; state: CollabRoomState; error?: string }> {
    await this.leaveOrStop();

    const parsed = parseCollabInvite(params.inviteOrHost);
    if (!parsed) {
      return { ok: false, state: this.getState(), error: 'Invalid invite code or host address.' };
    }
    const token = (params.token || parsed.token || '').trim();
    if (!token) {
      return { ok: false, state: this.getState(), error: 'Room invite token is required.' };
    }
    const guestName = (params.displayName || os.hostname() || 'Collaborator').trim().slice(0, 28);
    const url = `ws://${parsed.host}:${parsed.port}`;

    return new Promise((resolve) => {
      let settled = false;
      const ws = new WebSocket(url, { handshakeTimeout: 5500, maxPayload: MAX_WIRE_BYTES });
      this.guestWs = ws;

      const finish = (ok: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        if (!ok) {
          this.state = { ...createOffState(), error };
          this.emitState();
        }
        resolve({ ok, state: this.getState(), error });
      };

      ws.once('open', () => {
        safeSend(ws, { type: 'hello', token, name: guestName });
      });

      ws.on('pong', () => {
        if (this.guestWs === ws) this.guestAlive = true;
      });

      ws.on('message', (rawBuf) => {
        if (this.guestWs === ws) this.guestAlive = true;
        const msg = parseWireMessage(rawBuf);
        if (!msg) return;
        try {
          handleHostMessage(msg);
        } catch {
          // a malformed host message must not crash this app
        }
      });

      const handleHostMessage = (msg: WireMessage): void => {
        if (this.guestWs !== ws) return;
        if (msg.type === 'welcome' && msg.state && typeof msg.state === 'object') {
          const remoteState = msg.state as CollabRoomState;
          this.state = {
            ...remoteState,
            mode: 'joined',
            hostAddress: `${parsed.host}:${parsed.port}`,
            port: parsed.port,
            selfPeerId: String(msg.selfPeerId || ''),
            selfName: guestName,
            selfRole: (msg.selfRole as CollabRole) || 'editor',
            error: undefined,
          };
          this.startGuestHeartbeat(ws);
          this.emitState();
          finish(true);
          return;
        }

        if (msg.type === 'room_state' && msg.state && typeof msg.state === 'object') {
          const remote = msg.state as CollabRoomState;
          if (!Array.isArray(remote.peers)) return;
          const selfPeer = remote.peers.find((p) => p && p.id === this.state.selfPeerId);
          this.state = {
            ...this.state,
            ...remote,
            mode: 'joined',
            hostAddress: this.state.hostAddress,
            selfPeerId: this.state.selfPeerId,
            selfName: this.state.selfName,
            selfRole: selfPeer?.role || this.state.selfRole,
          };
          this.emitState();
          return;
        }

        if (msg.type === 'peer_cursor' && typeof msg.peerId === 'string') {
          const target = this.state.peers.find((p) => p.id === msg.peerId);
          if (target) {
            target.activeFileRel =
              msg.fileRel === undefined
                ? target.activeFileRel
                : msg.fileRel === null || msg.fileRel === ''
                  ? undefined
                  : sanitizeRelForDisplay(msg.fileRel);
            target.cursorLine = finiteOr(msg.line, target.cursorLine);
            target.cursorCol = finiteOr(msg.col, target.cursorCol);
            target.selectionStartLine = finiteOr(msg.selStartLine, undefined);
            target.selectionStartCol = finiteOr(msg.selStartCol, undefined);
            target.selectionEndLine = finiteOr(msg.selEndLine, undefined);
            target.selectionEndCol = finiteOr(msg.selEndCol, undefined);
            this.scheduleEmitState(50);
          }
          return;
        }

        if (msg.type === 'role_changed' && typeof msg.role === 'string') {
          this.state.selfRole = msg.role as CollabRole;
          this.emitState();
          return;
        }

        if (msg.type === 'agent_tool_result') {
          const reqId = typeof msg.reqId === 'string' ? msg.reqId : '';
          const done = reqId ? this.pendingRemoteTools.get(reqId) : undefined;
          if (typeof done === 'function') {
            this.pendingRemoteTools.delete(reqId);
            done(typeof msg.result === 'string' ? msg.result : 'No result from host.');
          }
          return;
        }
        if (msg.type === 'ydoc_state') {
          const reqId = typeof msg.reqId === 'string' ? msg.reqId : '';
          const done = reqId ? this.pendingYOpens.get(reqId) : undefined;
          if (typeof done === 'function') {
            this.pendingYOpens.delete(reqId);
            const state = fromB64(msg.state);
            done(
              msg.ok && state
                ? { ok: true, state }
                : { ok: false, error: typeof msg.error === 'string' ? msg.error : 'Could not open file' }
            );
          }
          return;
        }
        if (msg.type === 'ydoc_update' && typeof msg.fileRel === 'string') {
          const update = fromB64(msg.update);
          if (update) this.cb.onYUpdate?.(msg.fileRel, update);
          return;
        }
        if (msg.type === 'ydoc_reset' && typeof msg.fileRel === 'string') {
          const state = fromB64(msg.state);
          if (state) this.cb.onYReset?.(msg.fileRel, state);
          return;
        }
        if (msg.type === 'ydoc_saved' && typeof msg.fileRel === 'string' && typeof msg.hash === 'string') {
          this.cb.onYSaved?.(msg.fileRel, msg.hash);
          return;
        }

        if (msg.type === 'edit_ack' && typeof msg.fileRel === 'string') {
          const doc = this.guestDocs.get(msg.fileRel);
          const rev = Number(msg.revision);
          if (doc && Number.isFinite(rev)) doc.revision = rev;
          return;
        }

        if (msg.type === 'edit_rejected' && typeof msg.fileRel === 'string') {
          // Our delta's base was stale (someone else edited first): fall back to one full copy.
          const doc = this.guestDocs.get(msg.fileRel);
          if (doc && this.guestWs && this.guestWs.readyState === WebSocket.OPEN) {
            this.guestDocs.delete(msg.fileRel);
            safeSend(this.guestWs, { type: 'file_edit', fileRel: msg.fileRel, content: doc.content });
          }
          return;
        }

        if (msg.type === 'file_open_res' && String(msg.reqId || '').startsWith('rs-')) {
          const fileRel = typeof msg.fileRel === 'string' ? msg.fileRel : '';
          const meta = this.pendingResyncs.get(fileRel);
          this.pendingResyncs.delete(fileRel);
          if (msg.ok && fileRel && typeof msg.content === 'string') {
            const revision = Number(msg.revision || 1);
            setBoundedDoc(this.guestDocs, fileRel, { content: msg.content, revision });
            if (meta) this.cb.onFileSync({ ...meta, fileRel, content: msg.content, revision });
          }
          return;
        }

        if (msg.type === 'file_open_res') {
          const reqId = String(msg.reqId || '');
          const pending = this.pendingFileOpens.get(reqId);
          if (pending) {
            this.pendingFileOpens.delete(reqId);
            pending.resolve({
              ok: Boolean(msg.ok),
              content: String(msg.content ?? ''),
              revision: Number(msg.revision || 1),
              error: typeof msg.error === 'string' ? msg.error : undefined,
            });
          }
          return;
        }

        if (msg.type === 'file_sync' && msg.event && typeof msg.event === 'object') {
          const raw = msg.event as Partial<CollabFileSyncEvent> & {
            delta?: unknown;
            baseRevision?: unknown;
            length?: unknown;
          };
          if (typeof raw.fileRel !== 'string') return;
          const revision = Number(raw.revision || 1);
          const meta = {
            fileRel: raw.fileRel,
            authorId: String(raw.authorId || ''),
            authorName: String(raw.authorName || 'Collaborator'),
            authorColor: String(raw.authorColor || '#10b981'),
            saved: Boolean(raw.saved),
          };
          if (typeof raw.content === 'string') {
            setBoundedDoc(this.guestDocs, raw.fileRel, { content: raw.content, revision });
            this.cb.onFileSync({ ...meta, content: raw.content, revision });
            return;
          }
          const doc = this.guestDocs.get(raw.fileRel);
          if (!doc) return; // not open here: nothing to update
          const applied = doc.revision === raw.baseRevision ? applyTextDelta(doc.content, raw.delta) : null;
          if (applied === null || (typeof raw.length === 'number' && applied.length !== raw.length)) {
            this.requestGuestResync(raw.fileRel, meta);
            return;
          }
          setBoundedDoc(this.guestDocs, raw.fileRel, { content: applied, revision });
          this.cb.onFileSync({ ...meta, content: applied, revision });
          return;
        }

        if (msg.type === 'stream_token') {
          this.state.streamContent = (this.state.streamContent + String(msg.token || '')).slice(-200_000);
          this.scheduleEmitState(40);
          return;
        }
        if (msg.type === 'stream_thinking') {
          this.state.streamThinking = (this.state.streamThinking + String(msg.chunk || '')).slice(-200_000);
          this.scheduleEmitState(40);
          return;
        }
        if (msg.type === 'stream_status') {
          this.state.streamStatus = String(msg.status || '');
          this.emitState();
          return;
        }
        if (msg.type === 'awareness' && msg.event) {
          this.cb.onAwareness(msg.event as AgentAwarenessEvent);
          return;
        }
        if (msg.type === 'spider_command' && msg.command) {
          const cmd = sanitizeSpiderCommand(msg.command);
          if (cmd) this.cb.onSpiderCommand(cmd);
          return;
        }
        if (msg.type === 'kicked') {
          const reason = String(msg.message || 'Removed by host');
          this.state = { ...createOffState(), error: reason };
          this.emitState();
          finish(false, reason);
          return;
        }
        if (msg.type === 'error') {
          const errMsg = String(msg.message || 'Collab error');
          if (!settled) {
            finish(false, errMsg);
          } else {
            this.state.error = errMsg;
            this.emitState();
          }
        }
      };

      // `.on` not `.once`: a second socket error with no listener would be an uncaught exception.
      ws.on('error', (err) => {
        finish(false, err.message || 'Could not connect to host');
      });

      ws.once('close', (code, reasonBuf) => {
        if (this.guestWs === ws) this.stopHeartbeat();
        const reason = reasonBuf?.toString('utf8') || '';
        const errText = reason || 'Disconnected from host';
        this.clearGuestPending(errText);
        if (!settled) {
          finish(false, reason || `Connection closed (${code})`);
        } else if (this.state.mode === 'joined') {
          this.state = { ...createOffState(), error: errText };
          this.emitState();
        }
        if (this.guestWs === ws) this.guestWs = null;
      });
    });
  }

  // ===========================================================================
  // SHARED ACTIONS (WORK FOR BOTH HOST AND GUEST)
  // ===========================================================================

  async openRemoteFile(
    fileRel: string
  ): Promise<{ ok: boolean; content: string; revision: number; error?: string }> {
    if (this.state.mode === 'hosting') {
      const resolved = this.safeResolveWorkspaceRel(fileRel);
      if (!resolved.ok) return { ok: false, content: '', revision: 0, error: resolved.error };
      const cached = this.openDocs.get(resolved.rel);
      if (cached) return { ok: true, content: cached.content, revision: cached.revision };
      try {
        const content = fs.readFileSync(resolved.absPath, 'utf8');
        this.openDocs.set(resolved.rel, { content, revision: 1 });
        return { ok: true, content, revision: 1 };
      } catch (err) {
        return { ok: false, content: '', revision: 0, error: err instanceof Error ? err.message : 'Read error' };
      }
    }

    if (this.state.mode !== 'joined' || !this.guestWs || this.guestWs.readyState !== WebSocket.OPEN) {
      return { ok: false, content: '', revision: 0, error: 'Not connected to a collab room' };
    }

    const reqId = `fo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingFileOpens.has(reqId)) {
          this.pendingFileOpens.delete(reqId);
          resolve({ ok: false, content: '', revision: 0, error: 'Timed out loading remote file' });
        }
      }, GUEST_FILE_OPEN_TIMEOUT_MS);
      this.pendingFileOpens.set(reqId, {
        resolve: (res) => {
          clearTimeout(timer);
          if (res.ok) {
            const rel = fileRel.replace(/\\/g, '/').replace(/^\/+/, '');
            setBoundedDoc(this.guestDocs, rel, { content: res.content, revision: res.revision });
          }
          resolve(res);
        },
      });
      if (!safeSend(this.guestWs, { type: 'file_open', reqId, fileRel })) {
        clearTimeout(timer);
        this.pendingFileOpens.delete(reqId);
        resolve({ ok: false, content: '', revision: 0, error: 'Not connected to a collab room' });
      }
    });
  }

  sendFileEdit(fileRel: string, content: string, save = false): void {
    const cleanRel = (fileRel || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanRel) return;

    if (this.state.mode === 'hosting') {
      const prev = this.openDocs.get(cleanRel);
      const nextRev = (prev?.revision || 0) + 1;
      this.setOpenDoc(cleanRel, { content, revision: nextRev });
      const ev: CollabFileSyncEvent = {
        fileRel: cleanRel,
        content,
        revision: nextRev,
        authorId: this.state.selfPeerId,
        authorName: this.state.selfName,
        authorColor: PEER_COLORS[0],
        saved: save,
      };
      this.broadcastToGuests(this.buildFileSyncWire(ev, prev));
      return;
    }

    if (this.state.mode === 'joined' && this.guestWs && this.guestWs.readyState === WebSocket.OPEN) {
      const base = this.guestDocs.get(cleanRel);
      const type = save ? 'file_save' : 'file_edit';
      const payload = base
        ? {
            type,
            fileRel: cleanRel,
            delta: computeTextDelta(base.content, content),
            baseRevision: base.revision,
            length: content.length,
          }
        : { type, fileRel: cleanRel, content };
      // Optimistic: the host's edit_ack confirms (or corrects) this revision.
      setBoundedDoc(this.guestDocs, cleanRel, { content, revision: (base?.revision ?? 0) + 1 });
      safeSend(this.guestWs, payload);
    }
  }

  sendCursorUpdate(payload: {
    fileRel?: string;
    line: number;
    col: number;
    selStartLine?: number;
    selStartCol?: number;
    selEndLine?: number;
    selEndCol?: number;
  }): void {
    if (this.state.mode === 'hosting') {
      const selfPeer = this.state.peers.find((p) => p.id === this.state.selfPeerId);
      if (selfPeer) {
        selfPeer.activeFileRel = payload.fileRel;
        selfPeer.cursorLine = payload.line;
        selfPeer.cursorCol = payload.col;
        selfPeer.selectionStartLine = payload.selStartLine;
        selfPeer.selectionStartCol = payload.selStartCol;
        selfPeer.selectionEndLine = payload.selEndLine;
        selfPeer.selectionEndCol = payload.selEndCol;
        this.broadcastToGuests({
          type: 'peer_cursor',
          peerId: this.state.selfPeerId,
          fileRel: selfPeer.activeFileRel ?? null,
          line: selfPeer.cursorLine,
          col: selfPeer.cursorCol,
          selStartLine: selfPeer.selectionStartLine,
          selStartCol: selfPeer.selectionStartCol,
          selEndLine: selfPeer.selectionEndLine,
          selEndCol: selfPeer.selectionEndCol,
        });
        this.scheduleEmitState(50);
      }
      return;
    }
    if (this.state.mode === 'joined') {
      safeSend(this.guestWs, { type: 'cursor_update', ...payload });
    }
  }

  sendTeamChat(content: string): void {
    const clean = (content || '').trim().slice(0, 2000);
    if (!clean) return;
    if (this.state.mode === 'hosting') {
      const entry: CollabChatEntry = {
        id: `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        authorId: this.state.selfPeerId,
        authorName: this.state.selfName,
        authorColor: PEER_COLORS[0],
        kind: 'team_chat',
        content: clean,
        timestamp: Date.now(),
      };
      this.state.messages = [...this.state.messages, entry].slice(-120);
      this.syncSnapshotToGuests();
      this.emitState();
      return;
    }
    if (this.state.mode === 'joined') {
      safeSend(this.guestWs, { type: 'chat_send', content: clean });
    }
  }

  sendOttoPrompt(params: { prompt: string; copilotMode?: CodeCopilotMode; activeFileRel?: string }): void {
    const clean = (params.prompt || '').trim().slice(0, 4000);
    if (!clean) return;
    if (this.state.mode === 'hosting') {
      this.enqueuePromptOnHost({
        authorId: this.state.selfPeerId,
        authorName: this.state.selfName,
        authorColor: PEER_COLORS[0],
        prompt: clean,
        copilotMode: params.copilotMode,
        activeFileRel: params.activeFileRel,
      });
      return;
    }
    if (this.state.mode === 'joined') {
      safeSend(this.guestWs, {
        type: 'prompt_otto',
        prompt: clean,
        copilotMode: params.copilotMode,
        activeFileRel: params.activeFileRel,
      });
    }
  }

  broadcastSpiderCommand(command: SpiderCommandPayload): void {
    if (this.state.mode === 'hosting') {
      this.broadcastToGuests({ type: 'spider_command', command });
    } else if (this.state.mode === 'joined') {
      safeSend(this.guestWs, { type: 'spider_command', command });
    }
  }

  private clearGuestPending(reason: string): void {
    this.guestDocs.clear();
    for (const done of this.pendingYOpens.values()) done({ ok: false, error: reason });
    this.pendingYOpens.clear();
    for (const done of this.pendingRemoteTools.values()) done(reason);
    this.pendingRemoteTools.clear();
    this.pendingResyncs.clear();
    for (const p of this.pendingFileOpens.values()) {
      p.resolve({ ok: false, content: '', revision: 0, error: reason });
    }
    this.pendingFileOpens.clear();
  }

  async leaveOrStop(): Promise<CollabRoomState> {
    this.roomGeneration += 1;
    this.stopHeartbeat();
    this.clearScheduledEmit();
    if (this.state.mode === 'hosting' && this.state.activePrompt) {
      try {
        this.cb.abortOttoPrompt?.();
      } catch {
        // ignore
      }
    }
    if (this.guestWs) {
      try {
        this.guestWs.close(1000, 'Left room');
      } catch {
        // ignore
      }
      this.guestWs = null;
    }
    if (this.wss) {
      for (const client of this.hostClients.values()) {
        try {
          client.ws.close(1000, 'Host ended session');
        } catch {
          // ignore
        }
      }
      this.hostClients.clear();
      const s = this.wss;
      this.wss = null;
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
    this.openDocs.clear();
    for (const entry of this.yDocs.values()) entry.doc.destroy();
    this.yDocs.clear();
    this.clearGuestPending('Left collab room');

    this.state = createOffState();
    this.emitState();
    return this.getState();
  }

  dispose(): Promise<void> {
    return this.leaveOrStop().then(
      () => undefined,
      () => undefined
    );
  }
}
