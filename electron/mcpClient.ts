import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { MCPServerConfig, ToolParameterSchema } from '../shared/types';
import { killProcessTree } from './shellManager';

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

interface ActiveStdioServer {
  config: MCPServerConfig;
  proc: ChildProcessWithoutNullStreams;
  buffer: string;
  stderrTail: string;
  nextId: number;
  pending: Map<number, PendingRpc>;
}

interface ActiveHttpServer {
  config: MCPServerConfig;
  sessionId?: string;
}

/** First connect can be slow (`npx -y` downloads the package), so the handshake gets a generous budget. */
const INIT_TIMEOUT_MS = 90_000;
const LIST_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 180_000;
const HTTP_TIMEOUT_MS = 60_000;
/** A server that streams a never-ending line must not grow main-process memory without bound. */
const MAX_STDOUT_BUFFER = 32 * 1024 * 1024;

/**
 * Quotes one argument for `cmd.exe /s /c` (used for `shell: true` on Windows, which `npx`/`.cmd` shims
 * need). Node does not quote args in shell mode, so a path like `C:\My Project` would split into two args
 * and `&`/`|` in an arg would be interpreted by cmd.
 */
export function quoteWindowsShellArg(arg: string): string {
  if (arg === '') return '""';
  if (/^[A-Za-z0-9_\-.:\\/@=+,]+$/.test(arg)) return arg;
  const escaped = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1');
  return `"${escaped}"`;
}

export interface McpResult {
  text: string;
  images: { base64: string; mimeType: string }[];
}

/** The model sees at most two images per tool call. */
const MAX_MCP_IMAGES = 2;
const MAX_MCP_IMAGE_CHARS = 12 * 1024 * 1024;

/** Splits a tools/call result into text and pictures. Base64 never goes into the text: it fills the context with noise. */
export function readMcpResult(res: unknown): McpResult {
  if (!res || typeof res !== 'object') return { text: String(res ?? ''), images: [] };
  const obj = res as { isError?: boolean; content?: Record<string, unknown>[] };
  if (!Array.isArray(obj.content)) return { text: JSON.stringify(res, null, 2), images: [] };
  const images: McpResult['images'] = [];
  const parts = obj.content.map((c) => {
    if (c.type === 'text') return String(c.text || '');
    if (c.type === 'image') {
      const base64 = String(c.data || '');
      const mimeType = String(c.mimeType || '');
      if (!/^image\/(png|jpe?g)$/i.test(mimeType)) return `[Image not shown: ${mimeType || 'unknown type'} is not supported]`;
      if (!base64 || base64.length > MAX_MCP_IMAGE_CHARS) return `[Image not shown: it is ${base64 ? 'too large' : 'empty'}]`;
      if (images.length >= MAX_MCP_IMAGES) return `[Image not shown: only the first ${MAX_MCP_IMAGES} are]`;
      images.push({ base64, mimeType });
      return '[Image attached]';
    }
    if (c.type === 'audio') return `[Audio not shown: ${String(c.mimeType || 'unknown type')}]`;
    const file = c.type === 'resource' ? (c.resource as { uri?: string; text?: string; blob?: string } | undefined) : undefined;
    if (file?.blob) return `[Binary file not shown: ${file.uri || 'unnamed'}]`;
    if (typeof file?.text === 'string') return `${file.uri ? `${file.uri}:\n` : ''}${file.text}`;
    return JSON.stringify(c);
  });
  return { text: `${obj.isError ? 'The tool reported an error:\n' : ''}${parts.join('\n')}`, images };
}

/** Extracts the JSON-RPC response for `id` from either a JSON body or a `text/event-stream` body. */
export function parseMcpHttpBody(contentType: string, body: string, id: number): {
  result?: unknown;
  error?: { message?: string };
} | null {
  const candidates: string[] = [];
  if (/text\/event-stream/i.test(contentType)) {
    for (const block of body.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trimStart())
        .join('\n');
      if (data) candidates.push(data);
    }
  } else if (body.trim()) {
    candidates.push(body);
  }
  let fallback: { result?: unknown; error?: { message?: string } } | null = null;
  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c) as unknown;
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const msg of list) {
        if (!msg || typeof msg !== 'object') continue;
        const rec = msg as { id?: unknown; result?: unknown; error?: { message?: string } };
        if (rec.id === id) return rec;
        // Lenient servers that do not echo the id: accept the first response-shaped message.
        if (!fallback && ('result' in rec || 'error' in rec)) fallback = rec;
      }
    } catch {
      // ignore non-JSON event
    }
  }
  return fallback;
}

/**
 * Lightweight, standards-compliant Model Context Protocol (MCP) JSON-RPC 2.0 client
 * supporting both stdio subprocess MCP servers and HTTP JSON-RPC MCP endpoints.
 */
export class MCPManager {
  private stdioServers = new Map<string, ActiveStdioServer>();
  private httpServers = new Map<string, ActiveHttpServer>();
  private httpRpcSeq = 1;

  async connect(
    server: MCPServerConfig
  ): Promise<{
    ok: boolean;
    tools: { name: string; description: string; inputSchema?: ToolParameterSchema }[];
    error?: string;
  }> {
    this.disconnect(server.id);

    if (server.transport === 'http') {
      if (!server.url) return { ok: false, tools: [], error: 'Missing HTTP URL' };
      if (!/^https?:\/\//i.test(server.url)) {
        return { ok: false, tools: [], error: 'MCP HTTP URL must start with http:// or https://' };
      }
      const active: ActiveHttpServer = { config: server };
      try {
        await this.httpRpc(active, 'initialize', {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'SimpleAgent', version: '1.0.0' },
        });
        await this.httpNotify(active, 'notifications/initialized');
        const listRes = (await this.httpRpc(active, 'tools/list', {})) as {
          tools?: { name: string; description?: string; inputSchema?: ToolParameterSchema }[];
        };
        this.httpServers.set(server.id, active);
        const tools = (listRes?.tools || []).map((t) => ({
          name: t.name,
          description: t.description || `MCP tool from ${server.name}`,
          inputSchema: t.inputSchema,
        }));
        return { ok: true, tools };
      } catch (err) {
        return {
          ok: false,
          tools: [],
          error: err instanceof Error ? err.message : 'HTTP MCP connection failed',
        };
      }
    }

    // stdio transport
    if (!server.command) {
      return { ok: false, tools: [], error: 'Missing stdio command' };
    }

    try {
      const isWin = process.platform === 'win32';
      const args = (server.args || []).map((a) => String(a));
      const proc = isWin
        ? spawn([server.command, ...args].map(quoteWindowsShellArg).join(' '), [], {
            env: { ...process.env, ...(server.env || {}) },
            shell: true,
            windowsHide: true,
          })
        : spawn(server.command, args, {
            env: { ...process.env, ...(server.env || {}) },
            windowsHide: true,
            detached: true,
          });

      const active: ActiveStdioServer = {
        config: server,
        proc,
        buffer: '',
        stderrTail: '',
        nextId: 1,
        pending: new Map(),
      };

      const failAll = (reason: string) => {
        const tail = active.stderrTail.trim().split(/\r?\n/).slice(-3).join(' | ');
        for (const p of active.pending.values()) {
          clearTimeout(p.timer);
          p.reject(new Error(tail ? `${reason}: ${tail.slice(0, 400)}` : reason));
        }
        active.pending.clear();
        if (this.stdioServers.get(server.id) === active) this.stdioServers.delete(server.id);
      };

      proc.stdout.on('data', (chunk: Buffer) => {
        active.buffer += chunk.toString('utf8');
        if (active.buffer.length > MAX_STDOUT_BUFFER) active.buffer = '';
        const lines = active.buffer.split(/\r?\n/);
        active.buffer = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('{')) continue;
          try {
            const msg = JSON.parse(trimmed) as {
              id?: number | string;
              method?: string;
              result?: unknown;
              error?: { message?: string };
            };
            if (!msg || typeof msg !== 'object') continue;
            if (typeof msg.method === 'string') {
              // Server -> client request (ping, roots/list, ...): answer so the server does not stall.
              if (msg.id !== undefined && msg.id !== null) {
                const reply =
                  msg.method === 'ping'
                    ? { jsonrpc: '2.0', id: msg.id, result: {} }
                    : { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } };
                this.writeStdin(active, reply);
              }
              continue;
            }
            if (typeof msg.id === 'number' && active.pending.has(msg.id)) {
              const p = active.pending.get(msg.id)!;
              clearTimeout(p.timer);
              active.pending.delete(msg.id);
              if (msg.error) p.reject(new Error(msg.error.message || 'MCP error'));
              else p.resolve(msg.result);
            }
          } catch {
            // ignore non-JSON stdout banner lines
          }
        }
      });

      // stderr must be drained: a chatty server otherwise fills the pipe and blocks forever.
      proc.stderr.on('data', (chunk: Buffer) => {
        active.stderrTail = (active.stderrTail + chunk.toString('utf8')).slice(-4000);
      });
      proc.stdin.on('error', () => {
        // ignore EPIPE when the server has died; exit handler rejects pending calls
      });
      proc.on('error', (err) => failAll(`MCP server failed to start (${err.message})`));
      proc.on('exit', (code) => failAll(`MCP server exited (code ${code ?? 'null'})`));

      this.stdioServers.set(server.id, active);

      await this.stdioRpc(
        active,
        'initialize',
        {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'SimpleAgent', version: '1.0.0' },
        },
        INIT_TIMEOUT_MS
      );

      // Send initialized notification
      this.writeStdin(active, { jsonrpc: '2.0', method: 'notifications/initialized' });

      const listRes = (await this.stdioRpc(active, 'tools/list', {}, LIST_TIMEOUT_MS)) as {
        tools?: { name: string; description?: string; inputSchema?: ToolParameterSchema }[];
      };

      const tools = (listRes?.tools || []).map((t) => ({
        name: t.name,
        description: t.description || `MCP tool from ${server.name}`,
        inputSchema: t.inputSchema,
      }));

      return { ok: true, tools };
    } catch (err) {
      this.disconnect(server.id);
      return {
        ok: false,
        tools: [],
        error: err instanceof Error ? err.message : 'Failed to start MCP server',
      };
    }
  }

  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>
  ): Promise<McpResult> {
    const http = this.httpServers.get(serverId);
    if (http) {
      const res = await this.httpRpc(http, 'tools/call', {
        name: toolName,
        arguments: args,
      });
      return readMcpResult(res);
    }

    const active = this.stdioServers.get(serverId);
    if (!active) {
      throw new Error(`MCP server "${serverId}" is not connected.`);
    }
    const res = await this.stdioRpc(
      active,
      'tools/call',
      {
        name: toolName,
        arguments: args,
      },
      CALL_TIMEOUT_MS
    );
    return readMcpResult(res);
  }

  disconnect(serverId: string): void {
    this.httpServers.delete(serverId);
    const active = this.stdioServers.get(serverId);
    if (active) {
      this.stdioServers.delete(serverId);
      for (const p of active.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('MCP server disconnected'));
      }
      active.pending.clear();
      // With shell:true on Windows the direct child is cmd.exe; kill the tree so node/npx die too.
      killProcessTree(active.proc);
    }
  }

  disconnectAll(): void {
    for (const id of Array.from(this.stdioServers.keys())) {
      this.disconnect(id);
    }
    this.httpServers.clear();
  }

  private writeStdin(active: ActiveStdioServer, payload: unknown): void {
    try {
      active.proc.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch {
      // ignore closed pipe
    }
  }

  private stdioRpc(
    active: ActiveStdioServer,
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 15000
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (active.proc.exitCode !== null || active.proc.killed) {
        reject(new Error('MCP server is not running'));
        return;
      }
      const id = active.nextId++;
      const timer = setTimeout(() => {
        active.pending.delete(id);
        reject(new Error(`MCP RPC "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      active.pending.set(id, { resolve, reject, timer });
      this.writeStdin(active, { jsonrpc: '2.0', id, method, params });
    });
  }

  private httpHeaders(active: ActiveHttpServer): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      // Streamable-HTTP MCP servers reject requests that do not accept both encodings.
      Accept: 'application/json, text/event-stream',
    };
    if (active.sessionId) headers['Mcp-Session-Id'] = active.sessionId;
    return headers;
  }

  private async httpNotify(active: ActiveHttpServer, method: string): Promise<void> {
    if (!active.config.url) return;
    try {
      await fetch(active.config.url, {
        method: 'POST',
        headers: this.httpHeaders(active),
        body: JSON.stringify({ jsonrpc: '2.0', method }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      // notifications are best-effort
    }
  }

  private async httpRpc(
    active: ActiveHttpServer,
    method: string,
    params: Record<string, unknown>
  ): Promise<unknown> {
    const url = active.config.url;
    if (!url) throw new Error('Missing HTTP URL');
    const id = this.httpRpcSeq++;
    const res = await fetch(url, {
      method: 'POST',
      headers: this.httpHeaders(active),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      signal: AbortSignal.timeout(method === 'tools/call' ? CALL_TIMEOUT_MS : HTTP_TIMEOUT_MS),
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) active.sessionId = sid;
    const text = await res.text();
    if (!res.ok) throw new Error(`MCP HTTP ${res.status}: ${text.slice(0, 500)}`);
    const data = parseMcpHttpBody(res.headers.get('content-type') || '', text, id);
    if (!data) throw new Error('MCP HTTP response did not contain a JSON-RPC result');
    if (data.error) throw new Error(data.error.message || 'MCP HTTP error');
    return data.result;
  }

}
