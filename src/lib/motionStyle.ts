import type { CalmLevel } from './calm';

export type MotionTier = 'lively' | 'idle' | 'sleep' | 'portrait' | 'portraitActive';

/**
 * True when Stop-motion ("animated on 3s") mode is active on `<html data-motion="stop-motion">`.
 * Defaults to true when the attribute hasn't been set yet (matches default config `stopMotion: true`).
 */
export function isStopMotion(): boolean {
  if (typeof document === 'undefined') return false;
  const v = document.documentElement?.getAttribute('data-motion');
  return v === 'stop-motion';
}

/**
 * Returns the timer delay in ms before scheduling the next animation frame.
 *
 * - In **Stop-motion** mode: renders on crisp handcrafted "animated on 3s" beats (~17 fps lively,
 *   10 fps idle, ~4.5 fps sleeping) while keeping active mouse dragging at full 60 fps (`0ms`).
 * - In **Smooth** mode: keeps full 60 fps lively while pacing idle/calm states off 60Hz VSync.
 */
export function motionFrameDelayMs(opts: {
  tier: MotionTier;
  calmLevel: CalmLevel;
  dragging?: boolean;
  stopMotion?: boolean;
}): number {
  const { tier, calmLevel, dragging = false } = opts;
  const stop = opts.stopMotion ?? isStopMotion();
  if (dragging) return 0;

  if (stop) {
    switch (tier) {
      case 'lively':
        return calmLevel === 2 ? 160 : calmLevel === 1 ? 76 : 58;
      case 'idle':
        return calmLevel === 2 ? 260 : calmLevel === 1 ? 130 : 100;
      case 'sleep':
        return calmLevel === 2 ? 280 : 220;
      case 'portraitActive':
        return calmLevel === 2 ? 450 : calmLevel === 1 ? 135 : 68;
      case 'portrait':
        return calmLevel === 2 ? 450 : calmLevel === 1 ? 165 : 110;
    }
  }

  switch (tier) {
    case 'lively':
      return calmLevel === 2 ? 110 : calmLevel === 1 ? 32 : 0;
    case 'idle':
      return calmLevel === 2 ? 120 : calmLevel === 1 ? 32 : 34;
    case 'sleep':
      return 110;
    case 'portraitActive':
      return calmLevel === 2 ? 400 : calmLevel === 1 ? 95 : 30;
    case 'portrait':
      return calmLevel === 2 ? 400 : calmLevel === 1 ? 95 : 48;
  }
}
