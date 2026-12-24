import { useSyncExternalStore } from 'react';

/**
 * High-frequency live microphone input level (0..1) for the Always-On Wake Word meter.
 * Kept outside AppContext so ~8 Hz mic level updates only re-render the tiny Settings > Voice
 * meter bar instead of the entire application shell.
 */
let currentLevel = 0;
const listeners = new Set<() => void>();

export function setWakeWordLevel(next: number): void {
  const clamped = Number.isFinite(next) ? Math.max(0, Math.min(1, next)) : 0;
  if (clamped === currentLevel) return;
  if (clamped > 0 && currentLevel > 0 && Math.abs(clamped - currentLevel) <= 0.025) return;
  currentLevel = clamped;
  for (const listener of listeners) listener();
}

export function getWakeWordLevel(): number {
  return currentLevel;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useWakeWordLevel(): number {
  return useSyncExternalStore(subscribe, getWakeWordLevel, getWakeWordLevel);
}
