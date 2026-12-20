/**
 * Automatic calm: the spider, drones, auras and other decorative motion slow down on their own when
 * Otto is not actually working, when the window is hidden, or when the PC is short on resources
 * (graphics memory, RAM, or the window itself dropping frames). There is no switch for it; the
 * Settings "animations" option still turns motion off entirely.
 *
 *   0 lively: full frame rate (Otto is working, or you are using the app)
 *   1 calm:   about 30 fps, decorative CSS loops paused
 *   2 still:  about 8 fps (motion slows to a drift), every CSS loop paused
 */
export type CalmLevel = 0 | 1 | 2;

export interface CalmInputs {
  hidden: boolean;
  /** A turn or an Ottobot is running. */
  working: boolean;
  /** Ms since the model last produced output (text, thinking, a tool call); Infinity if never. */
  sinceProgressMs: number;
  /** Ms since the user last typed, clicked or moved the mouse in the window. */
  sinceInputMs: number;
  /** Ms since the last turn ended. */
  sinceWorkMs: number;
  strained: boolean;
}

/** How long Otto may be silent mid-turn before the scene stops acting busy (a stalled model). */
export const SILENT_MODEL_MS = 30_000;
const LIVELY_AFTER_ACTIVITY_MS = 30_000;
const STILL_AFTER_IDLE_MS = 180_000;

export function computeCalmLevel(i: CalmInputs): CalmLevel {
  if (i.hidden) return 2;
  const cap: CalmLevel = i.strained ? 1 : 0;
  if (i.working && i.sinceProgressMs < SILENT_MODEL_MS) return cap;
  const quiet = Math.min(i.sinceInputMs, i.working ? i.sinceProgressMs : i.sinceWorkMs);
  if (quiet < LIVELY_AFTER_ACTIVITY_MS) return cap;
  if (quiet < STILL_AFTER_IDLE_MS) return 1;
  return 2;
}

/** Short on resources: graphics memory or RAM nearly full, or the window dropping frames. */
export function isStrained(m: { vramUsedMB: number; vramTotalMB: number; ramUsedGB: number; ramTotalGB: number } | null, longFramesPer10s: number): boolean {
  if (longFramesPer10s >= 6) return true;
  if (!m) return false;
  const vram = m.vramTotalMB > 0 ? m.vramUsedMB / m.vramTotalMB : 0;
  const ram = m.ramTotalGB > 0 ? m.ramUsedGB / m.ramTotalGB : 0;
  return vram > 0.95 || ram > 0.92;
}

const MIN_FRAME_MS: Record<CalmLevel, number> = { 0: 0, 1: 31, 2: 120 };
let level: CalmLevel = 0;

export function getCalmLevel(): CalmLevel {
  return level;
}

export function setCalmLevel(next: CalmLevel): void {
  if (next === level) return;
  level = next;
  if (typeof document !== 'undefined') document.documentElement.dataset.calm = String(next);
}

/**
 * Per-loop frame gate. Call at the top of a requestAnimationFrame loop: when it returns true, skip
 * this frame (re-arm and return without touching the loop's clock, so the next dt grows and the
 * loop's own dt clamp makes motion drift slower instead of jumping).
 */
export function createCalmGate(): (now: number) => boolean {
  let lastRun = 0;
  return (now: number) => {
    const min = MIN_FRAME_MS[level];
    if (min > 0 && now - lastRun < min) return true;
    lastRun = now;
    return false;
  };
}

// ---- Activity signals: any part of the UI that runs the model reports here. ----
const workingSources = new Set<string>();
let lastProgressAt = 0;
let lastWorkEndAt = 0;
let poke: () => void = () => {};

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** A turn (chat, the Code bubble) or an Ottobot started or stopped running. */
export function markCalmWorking(source: string, on: boolean): void {
  const was = workingSources.size > 0;
  if (on) workingSources.add(source);
  else workingSources.delete(source);
  const is = workingSources.size > 0;
  if (!was && is) lastProgressAt = nowMs();
  if (was && !is) lastWorkEndAt = nowMs();
  if (was !== is) poke();
}

/** The model produced something (a token, thinking, a tool call). Cheap to call per token. */
export function markCalmProgress(): void {
  lastProgressAt = nowMs();
  if (level !== 0) poke();
}

export function calmActivity(): { working: boolean; lastProgressAt: number; lastWorkEndAt: number } {
  return { working: workingSources.size > 0, lastProgressAt, lastWorkEndAt };
}

export function setCalmPoke(fn: () => void): void {
  poke = fn;
}
