import type { AgentConfig, ModelMemoryState, OllamaStatus } from '../shared/types';
import { modelsMatch } from './ollama';

export interface ModelMemoryLogger {
  info: (scope: string, message: string, details?: unknown) => void;
  warn?: (scope: string, message: string, details?: unknown) => void;
}

export interface ModelMemoryDeps {
  getConfig: () => AgentConfig;
  getOllamaStatus: (baseUrl: string) => Promise<OllamaStatus>;
  unloadModel: (baseUrl: string, model: string) => Promise<{ ok: boolean; error?: string }>;
  warmModel: (
    baseUrl: string,
    model: string,
    opts: { keepAlive: string; numCtx?: number; numGpu?: number }
  ) => Promise<{ ok: boolean; error?: string }>;
  ensureVramHeadroomFor?: (baseUrl: string, targetModel: string) => Promise<void>;
  isBusy: () => boolean;
  unloadIdleVoice?: (maxIdleMs: number) => boolean;
  onStateChange?: (state: ModelMemoryState) => void;
  logger?: ModelMemoryLogger;
  now?: () => number;
}

const DEFAULT_IDLE_MINUTES = 2;
const BACKGROUND_GRACE_MS = 45_000;
const VOICE_IDLE_MS = 3 * 60_000;
const WARM_THROTTLE_MS = 20_000;
const TICK_INTERVAL_MS = 15_000;

/**
 * Formats an Ollama `keep_alive` string aligned with Otto's idle unload setting, with a small
 * safety buffer so Ollama's own timer backs up ModelMemoryManager if the app exits unexpectedly.
 */
export function resolveOllamaKeepAlive(idleUnloadMinutes?: number): string {
  if (idleUnloadMinutes === 0) return '5m';
  const mins = typeof idleUnloadMinutes === 'number' && idleUnloadMinutes > 0
    ? idleUnloadMinutes
    : DEFAULT_IDLE_MINUTES;
  return `${Math.max(2, Math.round(mins) + 1)}m`;
}

/**
 * Adaptive VRAM & RAM Lifecycle Manager for local Ollama models:
 * - Automatically unloads idle models from VRAM/RAM after a configurable grace period (default 2m)
 *   so Otto uses zero passive GPU memory when you aren't querying the model.
 * - Uses a shorter grace period (45s) when Otto is minimized or unfocused so GPU VRAM returns
 *   quickly to games, engines, or other apps (never unloads while an agent/Ottobot/fine-tune runs).
 * - Quietly pre-warms an unloaded active model the moment you start typing a prompt so it's
 *   already warm in VRAM by the time you press Enter.
 * - Also stops the persistent Faster-Whisper Python worker after 3 minutes of voice inactivity.
 */
export class ModelMemoryManager {
  private lastActivityAt: number;
  private windowFocused = true;
  private windowMinimized = false;
  private unfocusedSince: number | null = null;

  private warmingModel: string | null = null;
  private lastWarmAttemptAt = 0;
  private lastWarmModel = '';
  private lastUnloadedAt = 0;
  private lastUnloadedModels: string[] = [];

  private timer: NodeJS.Timeout | null = null;
  private tickInFlight = false;

  constructor(private readonly deps: ModelMemoryDeps) {
    this.lastActivityAt = this.now();
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, TICK_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  markActivity(): void {
    this.lastActivityAt = this.now();
  }

  setWindowState(next: { focused?: boolean; minimized?: boolean }): void {
    const prevAway = this.windowMinimized || !this.windowFocused;
    if (typeof next.focused === 'boolean') this.windowFocused = next.focused;
    if (typeof next.minimized === 'boolean') this.windowMinimized = next.minimized;
    const nowAway = this.windowMinimized || !this.windowFocused;
    if (nowAway && !prevAway) {
      this.unfocusedSince = this.now();
    } else if (!nowAway) {
      this.unfocusedSince = null;
      this.lastActivityAt = this.now();
    }
  }

  getIdleMinutes(cfg: AgentConfig): number {
    const v = cfg.intelligence.idleUnloadMinutes;
    if (typeof v === 'number' && Number.isFinite(v)) {
      return v <= 0 ? 0 : Math.max(0.5, Math.min(60, v));
    }
    return DEFAULT_IDLE_MINUTES;
  }

  getState(): ModelMemoryState {
    const cfg = this.deps.getConfig();
    const idleMin = this.getIdleMinutes(cfg);
    return {
      warming: Boolean(this.warmingModel),
      warmingModel: this.warmingModel,
      lastUnloadedAt: this.lastUnloadedAt,
      lastUnloadedModels: [...this.lastUnloadedModels],
      idleUnloadMinutes: idleMin,
    };
  }

  private emitState(): void {
    this.deps.onStateChange?.(this.getState());
  }

  /**
   * Periodic check: frees idle Faster-Whisper workers and unloads idle Ollama models from VRAM/RAM.
   */
  async tick(): Promise<{ unloaded: string[]; skipped?: string }> {
    if (this.tickInFlight) return { unloaded: [], skipped: 'in_flight' };
    this.tickInFlight = true;
    try {
      // Stop idle voice STT worker regardless of Ollama state so Python doesn't pin GPU/RAM forever.
      try {
        if (this.deps.unloadIdleVoice?.(VOICE_IDLE_MS)) {
          this.deps.logger?.info('memory', 'Stopped idle Faster-Whisper voice worker to free RAM/VRAM');
        }
      } catch {
        // ignore voice cleanup errors
      }

      const cfg = this.deps.getConfig();
      const idleMin = this.getIdleMinutes(cfg);
      if (idleMin <= 0) return { unloaded: [], skipped: 'disabled' };

      if (this.deps.isBusy()) {
        this.lastActivityAt = this.now();
        return { unloaded: [], skipped: 'busy' };
      }
      if (this.warmingModel) {
        return { unloaded: [], skipped: 'warming' };
      }

      const now = this.now();
      const focusedLimitMs = idleMin * 60_000;
      const idleMs = now - this.lastActivityAt;
      const bgEnabled = cfg.intelligence.unloadOnBackground !== false;
      const isAway = this.windowMinimized || !this.windowFocused;
      const bgGraceMs = Math.min(focusedLimitMs, BACKGROUND_GRACE_MS);

      const shouldUnloadFocused = idleMs >= focusedLimitMs;
      const shouldUnloadBackground =
        bgEnabled &&
        isAway &&
        this.unfocusedSince !== null &&
        idleMs >= bgGraceMs &&
        now - this.unfocusedSince >= bgGraceMs;

      if (!shouldUnloadFocused && !shouldUnloadBackground) {
        return { unloaded: [], skipped: 'active' };
      }

      const status = await this.deps.getOllamaStatus(cfg.ollamaBaseUrl);
      if (!status.online || status.runningModels.length === 0) {
        return { unloaded: [], skipped: 'none_loaded' };
      }

      // Re-check busy after async status fetch so a turn that just started isn't interrupted.
      if (this.deps.isBusy() || this.warmingModel) {
        this.lastActivityAt = this.now();
        return { unloaded: [], skipped: 'busy' };
      }

      const unloaded: string[] = [];
      for (const rm of status.runningModels) {
        if (this.deps.isBusy() || this.warmingModel) {
          this.lastActivityAt = this.now();
          break;
        }
        const res = await this.deps.unloadModel(cfg.ollamaBaseUrl, rm.name);
        if (res.ok) unloaded.push(rm.name);
      }

      if (unloaded.length > 0) {
        this.lastUnloadedAt = this.now();
        this.lastUnloadedModels = unloaded;
        this.lastWarmAttemptAt = 0; // allow immediate re-warm once user types again
        const reason = shouldUnloadBackground && !shouldUnloadFocused ? 'window in background' : `${Math.round(idleMs / 1000)}s idle`;
        this.deps.logger?.info(
          'ollama:vram',
          `Auto-unloaded ${unloaded.length} idle model(s) (${unloaded.join(', ')}) — ${reason}`
        );
        this.emitState();
      }
      return { unloaded };
    } catch {
      return { unloaded: [], skipped: 'error' };
    } finally {
      this.tickInFlight = false;
    }
  }

  /**
   * Immediately unloads all currently loaded Ollama models from VRAM/RAM.
   */
  async unloadAllNow(): Promise<{ unloaded: string[] }> {
    const cfg = this.deps.getConfig();
    const status = await this.deps.getOllamaStatus(cfg.ollamaBaseUrl);
    if (!status.online || status.runningModels.length === 0) return { unloaded: [] };
    const unloaded: string[] = [];
    for (const rm of status.runningModels) {
      const res = await this.deps.unloadModel(cfg.ollamaBaseUrl, rm.name);
      if (res.ok) unloaded.push(rm.name);
    }
    if (unloaded.length > 0) {
      this.lastUnloadedAt = this.now();
      this.lastUnloadedModels = unloaded;
      this.lastWarmAttemptAt = 0;
      this.emitState();
    }
    return { unloaded };
  }

  /**
   * Quietly preloads the active Ollama model into VRAM when the user starts typing after idle
   * (or when requested manually). Zero-op if already loaded, busy, offline, or disabled.
   */
  async warmActiveModel(
    reason: 'typing' | 'focus' | 'manual' = 'typing'
  ): Promise<{ action: 'warmed' | 'already_loaded' | 'disabled' | 'busy' | 'throttled' | 'unavailable' | 'error'; model?: string }> {
    this.markActivity();
    const cfg = this.deps.getConfig();
    if (reason === 'typing' && cfg.intelligence.prewarmOnType === false) {
      return { action: 'disabled' };
    }
    if (this.deps.isBusy() || this.warmingModel) {
      return { action: 'busy', model: this.warmingModel || cfg.activeModel };
    }

    const target = (
      cfg.intelligence.dualModelRouting && cfg.intelligence.fastModel
        ? cfg.intelligence.fastModel
        : cfg.activeModel || ''
    ).trim();
    if (!target) return { action: 'unavailable' };

    const now = this.now();
    if (
      reason !== 'manual' &&
      this.lastWarmModel.toLowerCase() === target.toLowerCase() &&
      now - this.lastWarmAttemptAt < WARM_THROTTLE_MS
    ) {
      return { action: 'throttled', model: target };
    }

    const status = await this.deps.getOllamaStatus(cfg.ollamaBaseUrl);
    if (!status.online) return { action: 'unavailable' };

    const alreadyLoaded = status.runningModels.find((rm) => modelsMatch(rm.name, target));
    if (alreadyLoaded) {
      this.lastWarmModel = alreadyLoaded.name;
      this.lastWarmAttemptAt = this.now();
      return { action: 'already_loaded', model: alreadyLoaded.name };
    }

    const installed = status.installedModels.find((m) => modelsMatch(m.name, target));
    if (!installed) return { action: 'unavailable', model: target };

    if (this.deps.isBusy() || this.warmingModel) {
      return { action: 'busy', model: installed.name };
    }

    this.warmingModel = installed.name;
    this.lastWarmModel = installed.name;
    this.lastWarmAttemptAt = this.now();
    this.emitState();
    this.deps.logger?.info('ollama:vram', `Pre-warming "${installed.name}" (${reason}) so it is ready when you send`);

    try {
      await this.deps.ensureVramHeadroomFor?.(cfg.ollamaBaseUrl, installed.name);
      const res = await this.deps.warmModel(cfg.ollamaBaseUrl, installed.name, {
        keepAlive: resolveOllamaKeepAlive(cfg.intelligence.idleUnloadMinutes),
        numCtx: cfg.numCtx,
        numGpu: cfg.numGpu,
      });
      this.lastActivityAt = this.now();
      return { action: res.ok ? 'warmed' : 'error', model: installed.name };
    } catch {
      return { action: 'error', model: installed.name };
    } finally {
      this.warmingModel = null;
      this.emitState();
    }
  }
}
