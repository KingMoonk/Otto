import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import type {
  InstalledModel,
  OllamaStatus,
  PullProgressEvent,
  RunningModel,
  SystemMetrics,
} from '../shared/types';
import type { DiagnosticLogger } from './logger';
import { tryParseLenientJson } from './toolCallRepair';

export interface OllamaChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: string[];
  tool_calls?: {
    id?: string;
    function: {
      name: string;
      arguments: Record<string, unknown> | string;
    };
  }[];
  tool_name?: string;
}

export interface OllamaToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export function normalizeModelTag(name: string): string {
  const trimmed = (name || '').trim().toLowerCase();
  if (!trimmed) return '';
  return trimmed.includes(':') ? trimmed : `${trimmed}:latest`;
}

export function modelsMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  return normalizeModelTag(a) === normalizeModelTag(b);
}

/**
 * Native Node http/https streaming request with NO undici bodyTimeout.
 * Crucial for multi-GB `ollama pull` downloads and slow cold model loads on 8GB VRAM.
 */
export function streamHttpJsonLines(params: {
  url: string;
  method: 'POST' | 'GET' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  onRequestCreated?: (req: http.ClientRequest) => void;
  onLine: (line: string) => void;
  /**
   * Stall watchdog: give up when no byte arrives for this long (the first wait covers a cold model
   * load plus prompt processing). A wedged Ollama otherwise leaves the agent waiting forever.
   */
  stall?: { firstMs: number; idleMs: number };
}): Promise<{ statusCode: number; errorBody: string }> {
  return new Promise((resolve, reject) => {
    // Bail out BEFORE creating the request: destroying a request that has no 'error' listener yet
    // raises an unhandled 'error' event that crashes the Electron main process.
    if (params.signal?.aborted) {
      reject(new Error('Request cancelled by user'));
      return;
    }
    const parsed = new URL(params.url);
    const lib = parsed.protocol === 'https:' ? https : http;
    const payload = params.body !== undefined ? JSON.stringify(params.body) : undefined;

    let stallTimer: NodeJS.Timeout | null = null;
    const armStall = (ms: number) => {
      if (!params.stall) return;
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => {
        req.destroy(new Error(`Ollama stopped responding (no data for ${Math.round(ms / 1000)}s)`));
      }, ms);
    };
    const clearStall = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = null;
    };

    const req = lib.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: params.method,
        headers: payload
          ? {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
            }
          : undefined,
        timeout: 0,
      },
      (res) => {
        const statusCode = res.statusCode || 0;
        let buffer = '';
        let errorBody = '';

        res.setEncoding('utf8');
        armStall(params.stall?.idleMs ?? 0);
        res.on('data', (chunk: string) => {
          armStall(params.stall?.idleMs ?? 0);
          if (statusCode >= 400) {
            if (errorBody.length < 4000) errorBody += chunk;
            return;
          }
          buffer += chunk;
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed) params.onLine(trimmed);
          }
        });

        let ended = false;
        res.on('end', () => {
          ended = true;
          clearStall();
          if (statusCode < 400 && buffer.trim()) {
            params.onLine(buffer.trim());
          }
          resolve({ statusCode, errorBody });
        });

        res.on('error', (err) => {
          clearStall();
          reject(err);
        });
        // If the socket drops mid-stream (Ollama runner crash / OOM kill) without an 'end' or
        // 'error' event, never leave the agent turn awaiting forever.
        res.on('close', () => {
          clearStall();
          if (!ended) {
            reject(
              params.signal?.aborted
                ? new Error('Request cancelled by user')
                : res.errored
                  ? res.errored
                  : new Error('Ollama connection closed before the response completed (EOF)')
            );
          }
        });
      }
    );

    req.setTimeout(0);
    params.onRequestCreated?.(req);

    req.on('error', (err) => {
      clearStall();
      if (params.signal) params.signal.removeEventListener('abort', onAbort);
      reject(err);
    });

    const onAbort = () => {
      req.destroy(new Error('Request cancelled by user'));
    };
    if (params.signal) {
      params.signal.addEventListener('abort', onAbort, { once: true });
    }

    req.on('close', () => {
      if (params.signal) params.signal.removeEventListener('abort', onAbort);
    });

    armStall(params.stall?.firstMs ?? 0);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * Incremental splitter for inline `<think>...</think>` reasoning emitted in `message.content`
 * by models whose template does not use Ollama's native `thinking` field.
 * Handles tags split across stream chunks and text that precedes/follows a tag in one chunk.
 */
/**
 * Returns a signal that aborts when `parent` aborts OR after `timeoutMs`. Call `dispose()` when
 * done so the timer and parent listener are released.
 */
export function linkAbortWithTimeout(
  parent: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  if (parent) {
    if (parent.aborted) controller.abort();
    else parent.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onAbort);
    },
  };
}

export class ThinkTagSplitter {
  private inside = false;
  private carry = '';
  /** Any <think> or </think> seen yet. */
  private seenTag = false;
  /** Content emitted before any tag (may turn out to be thinking). */
  private emittedBeforeTag = '';

  /**
   * `retracted`: text already returned as content that was really thinking. Some GGUF chat
   * templates put the opening <think> in the prompt, so the reply starts mid-thought and the
   * first tag the stream shows is a lone </think>.
   */
  push(piece: string): { content: string; thinking: string; retracted?: string } {
    let text = this.carry + piece;
    this.carry = '';
    let content = '';
    let thinking = '';
    let retracted: string | undefined;
    while (text.length > 0) {
      if (!this.seenTag && !this.inside) {
        const close = text.indexOf('</think>');
        const open = text.indexOf('<think>');
        if (close >= 0 && (open < 0 || close < open)) {
          this.seenTag = true;
          retracted = this.emittedBeforeTag;
          this.emittedBeforeTag = '';
          thinking += content + text.slice(0, close);
          content = '';
          text = text.slice(close + '</think>'.length).replace(/^\s+/, '');
          continue;
        }
      }
      // A distilled model can close a thought it never opened again later in the same reply
      // ("…answer. </think> I see the issue…"): drop that stray closing tag instead of showing it.
      if (this.seenTag && !this.inside) {
        const stray = text.indexOf('</think>');
        const open = text.indexOf('<think>');
        if (stray >= 0 && (open < 0 || stray < open)) {
          content += text.slice(0, stray);
          text = text.slice(stray + '</think>'.length);
          continue;
        }
      }
      const tag = this.inside ? '</think>' : '<think>';
      const idx = text.indexOf(tag);
      if (idx >= 0) {
        this.seenTag = true;
        if (this.inside) thinking += text.slice(0, idx);
        else content += text.slice(0, idx);
        text = text.slice(idx + tag.length);
        this.inside = !this.inside;
        continue;
      }
      // Hold back a possible partial tag at the end of this chunk (e.g. "<thi" or "</thi")
      let hold = 0;
      const tags = !this.inside ? [tag, '</think>'] : [tag];
      for (let k = Math.min(8 - 1, text.length); k > 0 && !hold; k--) {
        if (tags.some((t) => k < t.length && t.startsWith(text.slice(-k)))) hold = k;
      }
      const emit = text.slice(0, text.length - hold);
      this.carry = text.slice(text.length - hold);
      if (this.inside) thinking += emit;
      else content += emit;
      break;
    }
    if (!this.seenTag) this.emittedBeforeTag += content;
    return retracted !== undefined ? { content, thinking, retracted } : { content, thinking };
  }

  flush(): { content: string; thinking: string } {
    const rest = this.carry;
    this.carry = '';
    return this.inside ? { content: '', thinking: rest } : { content: rest, thinking: '' };
  }
}

export function resolveOllamaCli(
  platform: NodeJS.Platform = process.platform,
  existsFn: (p: string) => boolean = fs.existsSync
): string {
  const candidates =
    platform === 'win32'
      ? [
          path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe'),
          'C:\\Program Files\\Ollama\\ollama.exe',
        ]
      : platform === 'darwin'
        ? [
            '/Applications/Ollama.app/Contents/Resources/ollama',
            '/opt/homebrew/bin/ollama',
            '/usr/local/bin/ollama',
          ]
        : ['/usr/local/bin/ollama', '/usr/bin/ollama'];
  for (const c of candidates) {
    if (c && existsFn(c)) return c;
  }
  return 'ollama';
}

export function isLoopbackOllamaUrl(baseUrl: string): boolean {
  try {
    const u = new URL((baseUrl || 'http://127.0.0.1:11434').trim());
    const host = u.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]' || host === '0.0.0.0';
  } catch {
    return true;
  }
}

/**
 * Whether a started `ollama serve` would answer at this address. It listens on 11434 unless
 * OLLAMA_HOST says otherwise; for any other port (a proxy, a tunnel) starting one does not help.
 */
export function ollamaServesAt(baseUrl: string, host = process.env.OLLAMA_HOST || ''): boolean {
  try {
    const port = new URL((baseUrl || 'http://127.0.0.1:11434').trim()).port || '80';
    return port === (/:(\d+)\/?$/.exec(host.trim())?.[1] ?? '11434');
  } catch {
    return true;
  }
}

export class OllamaClient {
  private pullRequests = new Map<string, http.ClientRequest>();
  private startingServerPromises = new Map<string, Promise<{ started: boolean; message: string }>>();
  private thinkUnsupportedModels = new Set<string>();
  private logger?: DiagnosticLogger;

  setLogger(logger: DiagnosticLogger): void {
    this.logger = logger;
  }

  async getStatus(baseUrl: string): Promise<OllamaStatus> {
    const cleanUrl = (baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    // The timeout must also cover reading the bodies (a wedged server can send headers then stall)
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    try {
      const [verRes, tagsRes, psRes] = await Promise.all([
        fetch(`${cleanUrl}/api/version`, { signal: controller.signal }).catch(() => null),
        fetch(`${cleanUrl}/api/tags`, { signal: controller.signal }),
        fetch(`${cleanUrl}/api/ps`, { signal: controller.signal }).catch(() => null),
      ]);

      if (!tagsRes.ok) {
        return {
          online: false,
          baseUrl: cleanUrl,
          installedModels: [],
          runningModels: [],
          error: `HTTP ${tagsRes.status}`,
        };
      }

      const verData =
        verRes && verRes.ok
          ? ((await verRes.json().catch(() => ({}))) as { version?: string })
          : {};
      const tagsData = (await tagsRes.json()) as { models?: InstalledModel[] };
      const psData =
        psRes && psRes.ok
          ? ((await psRes.json().catch(() => ({}))) as { models?: RunningModel[] })
          : {};

      return {
        online: true,
        baseUrl: cleanUrl,
        version: verData.version,
        installedModels: tagsData.models || [],
        runningModels: psData.models || [],
      };
    } catch (err) {
      return {
        online: false,
        baseUrl: cleanUrl,
        installedModels: [],
        runningModels: [],
        error: err instanceof Error ? err.message : 'Unable to reach Ollama server',
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Extra environment for `ollama serve` when Otto starts it: flash attention + 8-bit KV cache
   * roughly halve context memory, so bigger contexts fit on an 8GB card. A user's own env wins.
   */
  private serverTuning: () => { kvCacheQ8: boolean } = () => ({ kvCacheQ8: true });

  setServerTuning(provider: () => { kvCacheQ8: boolean }): void {
    this.serverTuning = provider;
  }

  private get serverTuningEnv(): Record<string, string> {
    const env: Record<string, string> = {};
    if (this.serverTuning().kvCacheQ8) {
      if (!process.env.OLLAMA_FLASH_ATTENTION) env.OLLAMA_FLASH_ATTENTION = '1';
      if (!process.env.OLLAMA_KV_CACHE_TYPE) env.OLLAMA_KV_CACHE_TYPE = 'q8_0';
    }
    return env;
  }

  private resolveModelsDirEnv(): Record<string, string | undefined> {
    const env: Record<string, string | undefined> = { ...process.env };
    if (!env.OLLAMA_MODELS) {
      try {
        const defaultModels = path.join(os.homedir(), '.ollama', 'models');
        if (fs.existsSync(defaultModels)) {
          const real = fs.realpathSync(defaultModels);
          if (real.toLowerCase() !== defaultModels.toLowerCase()) {
            env.OLLAMA_MODELS = real;
            this.logger?.info('ollama', `Resolved junction ~/.ollama/models -> ${real} for OLLAMA_MODELS`);
          }
        }
      } catch {
        // ignore
      }
    }
    return env;
  }

  async startOllamaServer(baseUrl = 'http://127.0.0.1:11434'): Promise<{ started: boolean; message: string }> {
    const cleanUrl = (baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const inFlight = this.startingServerPromises.get(cleanUrl);
    if (inFlight) return inFlight;

    const task = this.startOllamaServerInternal(cleanUrl).finally(() => {
      if (this.startingServerPromises.get(cleanUrl) === task) {
        this.startingServerPromises.delete(cleanUrl);
      }
    });
    this.startingServerPromises.set(cleanUrl, task);
    return task;
  }

  private async startOllamaServerInternal(baseUrl: string): Promise<{ started: boolean; message: string }> {
    const cur = await this.getStatus(baseUrl);
    if (cur.online) {
      return { started: true, message: `Ollama v${cur.version || ''} is already running.` };
    }

    if (!isLoopbackOllamaUrl(baseUrl)) {
      const message = `Remote Ollama server at ${baseUrl} is unreachable. Start Ollama on that host or switch Ollama URL back to http://127.0.0.1:11434.`;
      this.logger?.warn('ollama', message);
      return { started: false, message };
    }

    if (!ollamaServesAt(baseUrl)) {
      const message = `Nothing answers at ${baseUrl}, and Ollama does not listen on that port. Start what should be there, or switch the Ollama URL back to http://127.0.0.1:11434.`;
      this.logger?.warn('ollama', message);
      return { started: false, message };
    }

    this.logger?.info('ollama', 'Starting `ollama serve` in background...');
    // spawn() reports ENOENT (Ollama not installed / not on PATH) asynchronously via an 'error'
    // event, NOT a throw. Without a listener that event crashes the Electron main process.
    let spawnError: string | null = null;
    try {
      const env = { ...this.resolveModelsDirEnv(), ...this.serverTuningEnv };
      // On Windows a detached `ollama serve` has no console at all, so every helper it starts on a
      // model load (llama-server, --list-devices, gpu-discover) opens its own console window: bursts
      // of three terminals flashing and stealing focus. Not detached, with windowsHide, it gets a
      // console with no window that its helpers share. It then stops when Otto exits.
      const isWin = process.platform === 'win32';
      const child = spawn(resolveOllamaCli(), ['serve'], { detached: !isWin, stdio: 'ignore', windowsHide: true, env });
      child.on('error', (err) => {
        spawnError = err instanceof Error ? err.message : String(err);
        this.logger?.error('ollama', 'Failed to spawn ollama serve', spawnError);
      });
      child.unref();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to spawn ollama serve';
      this.logger?.error('ollama', 'Failed to spawn ollama serve', msg);
      return { started: false, message: msg };
    }

    // Wait up to 18 seconds for Ollama HTTP server + GPU discovery to finish
    for (let i = 0; i < 36; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (spawnError) {
        return {
          started: false,
          message: `Could not launch \`ollama serve\` (${spawnError}). Check that Ollama is installed and on PATH.`,
        };
      }
      const check = await this.getStatus(baseUrl);
      if (check.online) {
        this.logger?.info('ollama', `Ollama server online (v${check.version || 'unknown'})`);
        return { started: true, message: `Ollama v${check.version || ''} started and ready.` };
      }
    }

    this.logger?.warn('ollama', 'Launched ollama serve, but API did not respond within 18s.');
    return {
      started: false,
      message: 'Launched `ollama serve`, but server did not respond within 18 seconds. Check if Ollama is installed.',
    };
  }

  async pullModel(
    baseUrl: string,
    model: string,
    onProgress: (ev: PullProgressEvent) => void
  ): Promise<{ ok: boolean; error?: string }> {
    const cleanModel = model.trim();
    const cleanUrl = (baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    if (!cleanModel) return { ok: false, error: 'Model name is empty' };

    // Cancel existing pull of the same model if any
    this.cancelPull(cleanModel);

    // Ensure Ollama server is up first
    const st = await this.getStatus(cleanUrl);
    if (!st.online) {
      onProgress({ model: cleanModel, status: 'Starting Ollama server...', percent: 0, done: false });
      const boot = await this.startOllamaServer(cleanUrl);
      if (!boot.started) {
        this.logger?.error('ollama:pull', `Cannot pull "${cleanModel}": ${boot.message}`);
        onProgress({ model: cleanModel, status: 'error', error: boot.message, done: true });
        return { ok: false, error: boot.message };
      }
    }

    this.logger?.info('ollama:pull', `Starting pull for "${cleanModel}" via ${cleanUrl}/api/pull`);
    onProgress({ model: cleanModel, status: 'Connecting to Ollama registry...', percent: 0, done: false });

    let lastEmitAt = 0;
    let lastStatus = '';
    let lastBytes = 0;
    let lastBytesAt = Date.now();
    let streamError: string | null = null;
    let sawSuccess = false;
    let activeReq: http.ClientRequest | null = null;

    try {
      const { statusCode, errorBody } = await streamHttpJsonLines({
        url: `${cleanUrl}/api/pull`,
        method: 'POST',
        body: { model: cleanModel, stream: true },
        onRequestCreated: (req) => {
          activeReq = req;
          this.pullRequests.set(cleanModel, req);
        },
        onLine: (line) => {
          try {
            const parsed = JSON.parse(line) as {
              status?: string;
              completed?: number;
              total?: number;
              error?: string;
            };

            if (parsed.error) {
              streamError = parsed.error;
              this.logger?.error('ollama:pull', `Pull failed for "${cleanModel}"`, parsed.error);
              onProgress({ model: cleanModel, status: 'error', error: parsed.error, done: true });
              return;
            }

            const status = parsed.status || 'pulling';
            if (status === 'success') sawSuccess = true;

            const now = Date.now();
            const statusChanged = status !== lastStatus;
            if (!statusChanged && now - lastEmitAt < 180 && status !== 'success') {
              return; // Throttle high-frequency download chunks so UI never freezes!
            }

            let speedMBps: number | undefined;
            if (typeof parsed.completed === 'number') {
              const dtSec = (now - lastBytesAt) / 1000;
              if (dtSec >= 0.4 && parsed.completed >= lastBytes) {
                speedMBps = Number(((parsed.completed - lastBytes) / (1024 * 1024) / dtSec).toFixed(1));
                lastBytes = parsed.completed;
                lastBytesAt = now;
              }
            }

            const percent =
              parsed.total && parsed.total > 0 && typeof parsed.completed === 'number'
                ? Math.min(100, Math.round((parsed.completed / parsed.total) * 100))
                : status === 'success'
                  ? 100
                  : undefined;

            lastEmitAt = now;
            lastStatus = status;

            onProgress({
              model: cleanModel,
              status,
              completed: parsed.completed,
              total: parsed.total,
              percent,
              speedMBps,
              done: status === 'success',
            });
          } catch {
            // ignore partial JSON
          }
        },
      });

      if (statusCode >= 400) {
        const msg = errorBody || `HTTP ${statusCode}`;
        this.logger?.error('ollama:pull', `HTTP ${statusCode} pulling "${cleanModel}"`, msg);
        onProgress({ model: cleanModel, status: 'error', error: msg, done: true });
        return { ok: false, error: msg };
      }

      if (streamError) {
        return { ok: false, error: streamError };
      }

      if (!sawSuccess) {
        const msg = `Pull stream for "${cleanModel}" ended before completion.`;
        this.logger?.error('ollama:pull', msg);
        onProgress({ model: cleanModel, status: 'error', error: msg, done: true });
        return { ok: false, error: msg };
      }

      this.logger?.info(
        'ollama:pull',
        `Pull finished for "${cleanModel}" (sawSuccess=${sawSuccess})`
      );
      onProgress({ model: cleanModel, status: 'success', percent: 100, done: true });
      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Pull cancelled or failed';
      this.logger?.error('ollama:pull', `Exception pulling "${cleanModel}"`, message);
      onProgress({ model: cleanModel, status: 'error', error: message, done: true });
      return { ok: false, error: message };
    } finally {
      if (activeReq && this.pullRequests.get(cleanModel) === activeReq) {
        this.pullRequests.delete(cleanModel);
      }
    }
  }

  cancelPull(model: string): boolean {
    const req = this.pullRequests.get(model);
    if (!req) return false;
    this.logger?.info('ollama:pull', `Cancelled pull for "${model}"`);
    try {
      req.destroy(new Error('Cancelled by user'));
    } catch {
      // ignore
    }
    this.pullRequests.delete(model);
    return true;
  }

  /** What an installed model can do, from Ollama itself (`/api/show`). */
  async showModel(
    baseUrl: string,
    model: string
  ): Promise<{ ok: boolean; capabilities: string[]; contextLength?: number; error?: string }> {
    const cleanUrl = (baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch(`${cleanUrl}/api/show`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model }),
        signal: controller.signal,
      });
      if (!res.ok) return { ok: false, capabilities: [], error: `HTTP ${res.status}` };
      const data = (await res.json()) as { capabilities?: unknown; model_info?: Record<string, unknown> };
      const caps = Array.isArray(data.capabilities) ? data.capabilities.filter((c): c is string => typeof c === 'string') : [];
      let contextLength: number | undefined;
      for (const [k, v] of Object.entries(data.model_info || {})) {
        if (k.endsWith('.context_length') && typeof v === 'number') contextLength = v;
      }
      return { ok: true, capabilities: caps, contextLength };
    } catch (err) {
      return { ok: false, capabilities: [], error: err instanceof Error ? err.message : String(err) };
    } finally {
      clearTimeout(timeout);
    }
  }

  private deleteModelViaCli(model: string): Promise<{ ok: boolean; error?: string }> {
    return new Promise((resolve) => {
      execFile(
        resolveOllamaCli(),
        ['rm', model],
        { timeout: 15_000, windowsHide: true, env: this.resolveModelsDirEnv() },
        (err, _stdout, stderr) => {
          if (!err) {
            resolve({ ok: true });
            return;
          }
          resolve({ ok: false, error: (stderr || err.message || 'ollama rm failed').trim() });
        }
      );
    });
  }

  async deleteModel(baseUrl: string, model: string): Promise<{ ok: boolean; error?: string }> {
    const cleanUrl = (baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    this.logger?.info('ollama', `Deleting model "${model}"`);

    const tryHttpDelete = async (tag: string): Promise<{ ok: boolean; status?: number; error?: string }> => {
      try {
        const res = await fetch(`${cleanUrl}/api/delete`, {
          method: 'DELETE',
          signal: AbortSignal.timeout(15_000),
          headers: { 'Content-Type': 'application/json' },
          // Send both `model` and legacy `name` for broad Ollama server compatibility
          body: JSON.stringify({ model: tag, name: tag }),
        });
        if (res.ok) return { ok: true, status: res.status };
        const errTxt = await res.text().catch(() => `HTTP ${res.status}`);
        return { ok: false, status: res.status, error: errTxt };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Delete failed' };
      }
    };

    const first = await tryHttpDelete(model);
    if (first.ok) return { ok: true };

    // Retry alternate tag form if server rejected `:latest` vs bare name
    const altTag = model.endsWith(':latest')
      ? model.slice(0, -':latest'.length)
      : !model.includes(':')
        ? `${model}:latest`
        : '';
    if (altTag) {
      const retry = await tryHttpDelete(altTag);
      if (retry.ok) return { ok: true };
    }

    // Fallback to `ollama rm <model>` CLI (handles Windows blob locks / odd tag formats)
    const cliRes = await this.deleteModelViaCli(model);
    if (cliRes.ok) return { ok: true };

    const finalErr = first.error || cliRes.error || 'Delete failed';
    this.logger?.error('ollama', `Failed to delete "${model}"`, finalErr);
    return { ok: false, error: finalErr };
  }

  /**
   * Unloads all VRAM-resident models first (so Windows releases GGUF mmap handles), deletes
   * installed models concurrently, then verifies via `/api/tags` and retries any stragglers once.
   */
  async deleteAllModels(baseUrl: string): Promise<{
    deletedModels: string[];
    failedModels: string[];
    offline: boolean;
  }> {
    let st = await this.getStatus(baseUrl);
    if (!st.online) {
      await this.startOllamaServer(baseUrl);
      st = await this.getStatus(baseUrl);
    }
    if (!st.online) {
      return { deletedModels: [], failedModels: [], offline: true };
    }
    if (st.installedModels.length === 0) {
      return { deletedModels: [], failedModels: [], offline: false };
    }

    // 1. Unload any active VRAM models in parallel so Windows doesn't block blob deletion
    if (st.runningModels.length > 0) {
      await Promise.allSettled(
        st.runningModels.map((r) => this.unloadModel(baseUrl, r.name))
      );
      if (process.platform === 'win32') {
        await new Promise((r) => setTimeout(r, 250));
      }
    }

    // 2. Delete concurrently in bounded waves (much faster than sequential 1-by-1 deletes)
    const runPool = async (names: string[], concurrency = 4): Promise<void> => {
      let cursor = 0;
      const worker = async () => {
        while (cursor < names.length) {
          const idx = cursor++;
          await this.deleteModel(baseUrl, names[idx]);
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(concurrency, names.length) }, () => worker())
      );
    };

    const initialNames = st.installedModels.map((m) => m.name);
    await runPool(initialNames, 4);

    // 3. Verify against live `/api/tags` and retry any remaining stragglers once
    let after = await this.getStatus(baseUrl);
    if (after.online && after.installedModels.length > 0) {
      const remaining = after.installedModels.map((m) => m.name);
      await runPool(remaining, 2);
      after = await this.getStatus(baseUrl);
    }

    const stillInstalled = new Set(
      (after.online ? after.installedModels : []).map((m) => normalizeModelTag(m.name))
    );
    const deletedModels = initialNames.filter((n) => !stillInstalled.has(normalizeModelTag(n)));
    const failedModels = initialNames.filter((n) => stillInstalled.has(normalizeModelTag(n)));
    return { deletedModels, failedModels, offline: false };
  }

  async unloadModel(baseUrl: string, model: string): Promise<{ ok: boolean; error?: string }> {
    const cleanUrl = (baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    this.logger?.info('ollama:vram', `Unloading model "${model}" from VRAM (keep_alive: 0)`);
    try {
      const res = await fetch(`${cleanUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Never let a wedged server block turn pre-flight (ensureVramHeadroomFor awaits this)
        signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({ model, prompt: '', keep_alive: 0, stream: false }),
      });
      if (!res.ok) {
        return { ok: false, error: `HTTP ${res.status}` };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Unload failed' };
    }
  }

  /**
   * Zero-token preload: asks Ollama to load weights + KV cache into VRAM before the user hits Enter.
   */
  async warmModel(
    baseUrl: string,
    model: string,
    opts?: { keepAlive?: string; numCtx?: number; numGpu?: number }
  ): Promise<{ ok: boolean; error?: string }> {
    const cleanUrl = (baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const options: Record<string, unknown> = {};
    if (opts?.numCtx) options.num_ctx = opts.numCtx;
    if (opts?.numGpu !== undefined) options.num_gpu = opts.numGpu;
    try {
      const res = await fetch(`${cleanUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(45_000),
        body: JSON.stringify({
          model,
          prompt: '',
          keep_alive: opts?.keepAlive || '3m',
          stream: false,
          ...(Object.keys(options).length > 0 ? { options } : {}),
        }),
      });
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Pre-warm failed' };
    }
  }

  /**
   * 8GB VRAM Coordinator: unloads other large chat models before loading a different one
   * so two 7B-9B models never fight for VRAM and force slow CPU offload.
   */
  async ensureVramHeadroomFor(baseUrl: string, targetModel: string): Promise<void> {
    try {
      const st = await this.getStatus(baseUrl);
      if (!st.online || st.runningModels.length === 0) return;
      for (const rm of st.runningModels) {
        if (modelsMatch(rm.name, targetModel)) continue;
        // Only unload non-embedding models occupying >1.5GB VRAM
        if (!/embed/i.test(rm.name) && (rm.size_vram || 0) > 1.5 * 1024 ** 3) {
          await this.unloadModel(baseUrl, rm.name);
        }
      }
    } catch {
      // best-effort VRAM optimization
    }
  }

  /**
   * Native Ollama Fill-in-the-Middle (FIM) inline autocomplete using `/api/generate` (`suffix`).
   */
  async fimComplete(params: {
    baseUrl: string;
    model: string;
    prefix: string;
    suffix: string;
    signal?: AbortSignal;
  }): Promise<{ completion: string; model: string }> {
    const cleanUrl = (params.baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const prefixTrim = params.prefix.slice(-2200);
    const suffixTrim = params.suffix.slice(0, 900);
    try {
      const res = await fetch(`${cleanUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: params.signal,
        body: JSON.stringify({
          model: params.model,
          prompt: prefixTrim,
          suffix: suffixTrim,
          stream: false,
          keep_alive: '3m',
          options: {
            temperature: 0.15,
            num_predict: 84,
            num_ctx: 4096,
            stop: ['\n\n\n', '<|file_sep|>', '<|endoftext|>', '<|fim_pad|>', '```'],
          },
        }),
      });
      if (!res.ok) return { completion: '', model: params.model };
      const data = (await res.json()) as { response?: string };
      let text = (data.response || '').replace(/^\r?\n$/, '');
      // Strip accidental markdown fence wrappers if a non-FIM model was used
      text = text.replace(/^```[a-z]*\r?\n?/i, '').replace(/\r?\n?```$/i, '');
      return { completion: text, model: params.model };
    } catch {
      return { completion: '', model: params.model };
    }
  }

  async embed(
    baseUrl: string,
    model: string,
    input: string,
    opts?: { forceCpu?: boolean; signal?: AbortSignal; timeoutMs?: number }
  ): Promise<number[] | null> {
    const cleanUrl = (baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    // Embeddings run inside turn pre-flight (episodic recall / hybrid code search): a stalled
    // Ollama must not hang them. Default 20s, overridable, and linked to the caller's signal.
    const linked = linkAbortWithTimeout(opts?.signal, opts?.timeoutMs ?? 20_000);
    try {
      const body: Record<string, unknown> = { model, input, keep_alive: '2m' };
      if (opts?.forceCpu) {
        body.options = { num_gpu: 0 };
      }
      const res = await fetch(`${cleanUrl}/api/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: linked.signal,
        body: JSON.stringify(body),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { embeddings?: number[][] };
      return data.embeddings?.[0] ?? null;
    } catch {
      return null;
    } finally {
      linked.dispose();
    }
  }

  async streamChat(params: {
    baseUrl: string;
    model: string;
    messages: OllamaChatMessage[];
    tools?: OllamaToolSchema[];
    think?: boolean;
    format?: 'json' | Record<string, unknown>;
    keepAlive?: string | number;
    options?: Record<string, unknown>;
    signal?: AbortSignal;
    onToken?: (token: string) => void;
    onThinking?: (chunk: string) => void;
    /** Text already sent through onToken turned out to be thinking: clear it from the answer. */
    onRetractContent?: () => void;
  }): Promise<{
    content: string;
    thinking: string;
    toolCalls: { name: string; arguments: Record<string, unknown> }[];
    /** Ollama's done_reason (stop, length, ...) and the number of tokens generated. */
    doneReason?: string;
    evalCount?: number;
    /** Tokens Ollama counted in the prompt: the real context use, where the runner can only estimate. */
    promptEvalCount?: number;
    /** Exact generation duration (ms) reported by Ollama (`eval_duration`). */
    evalDurationMs?: number;
    /** Exact prompt prefill duration (ms) reported by Ollama (`prompt_eval_duration`). */
    promptEvalDurationMs?: number;
    /** Model load duration (ms) reported by Ollama (`load_duration`). */
    loadDurationMs?: number;
    /** Calculated generation speed in tokens/sec from Ollama's `eval_count / eval_duration`. */
    tokensPerSec?: number;
  }> {
    const cleanUrl = (params.baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const modelKey = (params.model || '').trim().toLowerCase().replace(/:latest$/, '');
    const body: Record<string, unknown> = {
      model: params.model,
      messages: params.messages,
      stream: true,
      options: params.options || {},
    };
    if (params.think !== undefined && !this.thinkUnsupportedModels.has(modelKey)) {
      body.think = params.think;
    }
    if (params.format !== undefined) {
      body.format = params.format;
    }
    if (params.keepAlive !== undefined) {
      body.keep_alive = params.keepAlive;
    }
    if (params.tools && params.tools.length > 0) {
      body.tools = params.tools;
    }

    const startMs = Date.now();
    this.logger?.info('ollama:chat', `POST /api/chat model="${params.model}"`, {
      num_ctx: params.options?.num_ctx,
      messages: params.messages.length,
      tools: params.tools?.length || 0,
    });

    let content = '';
    let thinking = '';
    const thinkSplitter = new ThinkTagSplitter();
    let streamError: string | null = null;
    const toolCalls: { name: string; arguments: Record<string, unknown> }[] = [];
    let doneReason: string | undefined;
    let evalCount: number | undefined;
    let promptEvalCount: number | undefined;
    let evalDurationMs: number | undefined;
    let promptEvalDurationMs: number | undefined;
    let loadDurationMs: number | undefined;
    // OTTO_DEBUG_STREAM_DIR=<folder> keeps every raw /api/chat stream, to debug lost tool calls.
    const debugDir = process.env.OTTO_DEBUG_STREAM_DIR;
    const rawLines: string[] | null = debugDir ? [] : null;

    const { statusCode, errorBody } = await streamHttpJsonLines({
      url: `${cleanUrl}/api/chat`,
      method: 'POST',
      body,
      signal: params.signal,
      stall: { firstMs: 600_000, idleMs: 180_000 },
      onLine: (line) => {
        rawLines?.push(line);
        try {
          const chunk = JSON.parse(line) as {
            done?: boolean;
            done_reason?: string;
            eval_count?: number;
            eval_duration?: number;
            prompt_eval_count?: number;
            prompt_eval_duration?: number;
            load_duration?: number;
            message?: {
              content?: string;
              thinking?: string;
              tool_calls?: {
                function: { name: string; arguments: Record<string, unknown> | string };
              }[];
            };
            error?: string;
          };

          if (chunk.error) {
            streamError = chunk.error;
            return;
          }
          if (chunk.done) {
            doneReason = chunk.done_reason;
            evalCount = chunk.eval_count;
            promptEvalCount = chunk.prompt_eval_count;
            if (typeof chunk.eval_duration === 'number' && chunk.eval_duration > 0) {
              evalDurationMs = Math.round(chunk.eval_duration / 1e6);
            }
            if (typeof chunk.prompt_eval_duration === 'number' && chunk.prompt_eval_duration >= 0) {
              promptEvalDurationMs = Math.round(chunk.prompt_eval_duration / 1e6);
            }
            if (typeof chunk.load_duration === 'number' && chunk.load_duration >= 0) {
              loadDurationMs = Math.round(chunk.load_duration / 1e6);
            }
          }

          if (chunk.message?.thinking) {
            thinking += chunk.message.thinking;
            params.onThinking?.(chunk.message.thinking);
          }

          if (chunk.message?.content) {
            const out = thinkSplitter.push(chunk.message.content);
            if (out.retracted !== undefined) {
              content = content.slice(out.retracted.length);
              if (out.retracted) {
                thinking += out.retracted;
                params.onThinking?.(out.retracted);
              }
              params.onRetractContent?.();
            }
            if (out.thinking) {
              thinking += out.thinking;
              params.onThinking?.(out.thinking);
            }
            if (out.content) {
              content += out.content;
              params.onToken?.(out.content);
            }
          }

          if (chunk.message?.tool_calls && chunk.message.tool_calls.length > 0) {
            for (const tc of chunk.message.tool_calls) {
              if (!tc?.function?.name) continue;
              let parsedArgs: Record<string, unknown> = {};
              if (typeof tc.function.arguments === 'string') {
                // Lenient parse: small models often put literal newlines inside string args
                const lenient = tryParseLenientJson(tc.function.arguments);
                parsedArgs =
                  lenient && typeof lenient === 'object' && !Array.isArray(lenient)
                    ? (lenient as Record<string, unknown>)
                    : { raw: tc.function.arguments };
              } else if (tc.function.arguments && typeof tc.function.arguments === 'object') {
                parsedArgs = tc.function.arguments;
              }
              toolCalls.push({ name: tc.function.name, arguments: parsedArgs });
            }
          }
        } catch {
          // ignore non-JSON lines
        }
      },
    });

    const tailOut = thinkSplitter.flush();
    if (tailOut.thinking) {
      thinking += tailOut.thinking;
      params.onThinking?.(tailOut.thinking);
    }
    if (tailOut.content) {
      content += tailOut.content;
      params.onToken?.(tailOut.content);
    }

    if (statusCode >= 400) {
      let readable = errorBody;
      try {
        const parsedErr = JSON.parse(errorBody) as { error?: string };
        if (parsedErr.error) readable = parsedErr.error;
      } catch {
        // raw errorBody
      }
      // Ollama rejects `think: false` / `think: true` with HTTP 400 on non-thinking models:
      // remember the model and retry once cleanly without the `think` field.
      if (body.think !== undefined && /does not support think/i.test(readable)) {
        this.thinkUnsupportedModels.add(modelKey);
        this.logger?.info('ollama:chat', `Model "${params.model}" does not support think parameter — retrying without it`);
        return this.streamChat({ ...params, think: undefined });
      }
      const errMsg = `Ollama chat error (${statusCode}): ${readable || 'Unknown error'}`;
      this.logger?.error('ollama:chat', errMsg, { model: params.model, num_ctx: params.options?.num_ctx });
      throw new Error(errMsg);
    }

    if (streamError) {
      this.logger?.error('ollama:chat', `Ollama stream error: ${streamError}`, { model: params.model });
      throw new Error(`Ollama stream error: ${streamError}`);
    }

    this.logger?.info(
      'ollama:chat',
      `Completed model="${params.model}" in ${Date.now() - startMs}ms (chars=${content.length}, toolCalls=${toolCalls.length}, done=${doneReason ?? '?'}, tokens=${evalCount ?? '?'})`
    );
    if (rawLines && debugDir) {
      try {
        fs.mkdirSync(debugDir, { recursive: true });
        fs.writeFileSync(path.join(debugDir, `chat-${startMs}.jsonl`), rawLines.join('\n'), 'utf8');
      } catch {
        // debugging aid only
      }
    }

    const tokensPerSec =
      evalCount && evalDurationMs && evalDurationMs > 0
        ? Number(((evalCount / evalDurationMs) * 1000).toFixed(1))
        : undefined;

    return {
      content,
      thinking,
      toolCalls,
      doneReason,
      evalCount,
      promptEvalCount,
      evalDurationMs,
      promptEvalDurationMs,
      loadDurationMs,
      tokensPerSec,
    };
  }

  /**
   * Native Ollama Grammar-Constrained Structured JSON Generation (`format: jsonSchema`).
   * Mathematically guarantees valid JSON matching `schema` even on 1.5B-8B local models!
   */
  async structuredGenerate<T>(params: {
    baseUrl: string;
    model: string;
    system: string;
    prompt: string;
    schema: Record<string, unknown>;
    numCtx?: number;
    numGpu?: number;
    keepAlive?: string | number;
    signal?: AbortSignal;
    /** Hard cap for the whole generation (default 90s) so a stalled server can't hang callers. */
    timeoutMs?: number;
  }): Promise<T | null> {
    const linked = linkAbortWithTimeout(params.signal, params.timeoutMs ?? 90_000);
    try {
      const res = await this.streamChat({
        baseUrl: params.baseUrl,
        model: params.model,
        think: false,
        format: params.schema,
        keepAlive: params.keepAlive,
        messages: [
          { role: 'system', content: params.system },
          { role: 'user', content: params.prompt },
        ],
        options: {
          temperature: 0.15,
          num_ctx: params.numCtx || 4096,
          num_gpu: params.numGpu ?? 99,
        },
        signal: linked.signal,
      });
      return JSON.parse(res.content.trim()) as T;
    } catch {
      return null;
    } finally {
      linked.dispose();
    }
  }

  private nvidiaSmiUnavailable = false;
  private metricsInFlight: Promise<SystemMetrics> | null = null;

  async getSystemMetrics(): Promise<SystemMetrics> {
    if (this.metricsInFlight) return this.metricsInFlight;
    const totalMemGB = Number((os.totalmem() / 1024 ** 3).toFixed(1));
    const usedMemGB = Number(((os.totalmem() - os.freemem()) / 1024 ** 3).toFixed(1));
    const cpus = os.cpus();

    const base: SystemMetrics = {
      gpuName: 'Detecting GPU...',
      vramTotalMB: 8192,
      vramUsedMB: 0,
      gpuUtilPercent: 0,
      gpuTempC: 0,
      ramTotalGB: totalMemGB,
      ramUsedGB: usedMemGB,
      cpuModel: cpus[0]?.model?.trim() || 'CPU',
      cpuCores: cpus.length,
      platform: `${os.platform()} ${os.release()}`,
    };

    if (this.nvidiaSmiUnavailable) {
      return { ...base, gpuName: 'NVIDIA GPU (nvidia-smi unavailable)' };
    }

    const req = new Promise<SystemMetrics>((resolve) => {
      execFile(
        'nvidia-smi',
        [
          '--query-gpu=name,memory.total,memory.used,utilization.gpu,temperature.gpu',
          '--format=csv,noheader,nounits',
        ],
        { timeout: 2500, windowsHide: true },
        (err, stdout) => {
          if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
            this.nvidiaSmiUnavailable = true;
          }
          if (err || !stdout.trim()) {
            resolve({ ...base, gpuName: 'NVIDIA GPU (nvidia-smi unavailable)' });
            return;
          }
          const firstLine = stdout.trim().split(/\r?\n/)[0];
          const parts = firstLine.split(',').map((s) => s.trim());
          resolve({
            ...base,
            gpuName: parts[0] || base.gpuName,
            vramTotalMB: Number(parts[1]) || 8192,
            vramUsedMB: Number(parts[2]) || 0,
            gpuUtilPercent: Number(parts[3]) || 0,
            gpuTempC: Number(parts[4]) || 0,
          });
        }
      );
    }).finally(() => {
      if (this.metricsInFlight === req) this.metricsInFlight = null;
    });
    this.metricsInFlight = req;
    return req;
  }
}
