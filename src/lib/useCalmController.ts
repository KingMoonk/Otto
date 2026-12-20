import { useEffect, useRef } from 'react';
import type { SystemMetrics } from '../../shared/types';
import { calmActivity, computeCalmLevel, isStrained, setCalmLevel, setCalmPoke } from './calm';

/**
 * Drives the automatic calm level from what is really happening: whether a turn or an Ottobot is
 * running and still producing output (markCalmWorking / markCalmProgress), the user's own activity,
 * window visibility, and system load (VRAM/RAM from the status poll, plus long frames here).
 */
export function useCalmController(metrics: SystemMetrics | null): void {
  const metricsRef = useRef(metrics);
  metricsRef.current = metrics;

  useEffect(() => {
    let lastInput = performance.now();
    let longFrames: number[] = [];
    const update = () => {
      const now = performance.now();
      longFrames = longFrames.filter((t) => now - t < 10_000);
      const act = calmActivity();
      setCalmLevel(
        computeCalmLevel({
          hidden: document.hidden,
          working: act.working,
          sinceProgressMs: now - act.lastProgressAt,
          sinceInputMs: now - lastInput,
          sinceWorkMs: act.lastWorkEndAt ? now - act.lastWorkEndAt : Infinity,
          strained: isStrained(metricsRef.current, longFrames.length),
        })
      );
    };
    let pokeQueued = false;
    setCalmPoke(() => {
      if (pokeQueued) return;
      pokeQueued = true;
      queueMicrotask(() => {
        pokeQueued = false;
        update();
      });
    });
    update();

    let lastInputUpdate = 0;
    const onInput = () => {
      const now = performance.now();
      lastInput = now;
      // Waking up should feel instant, but pointermove fires constantly: re-evaluate at most 4x a second.
      if (now - lastInputUpdate > 250) {
        lastInputUpdate = now;
        update();
      }
    };
    const events = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const;
    events.forEach((e) => window.addEventListener(e, onInput, { passive: true, capture: true }));
    document.addEventListener('visibilitychange', update);

    // Frames this window could not draw in time (main thread busy, or the GPU busy with the model).
    let observer: PerformanceObserver | null = null;
    const onEntries = (list: PerformanceObserverEntryList) => {
      for (const entry of list.getEntries()) if (entry.duration > 80) longFrames.push(performance.now());
    };
    for (const type of ['long-animation-frame', 'longtask']) {
      try {
        observer = new PerformanceObserver(onEntries);
        observer.observe({ type, buffered: false });
        break;
      } catch {
        observer?.disconnect();
        observer = null;
      }
    }

    const timer = setInterval(update, 2000);
    return () => {
      clearInterval(timer);
      setCalmPoke(() => {});
      events.forEach((e) => window.removeEventListener(e, onInput, { capture: true }));
      document.removeEventListener('visibilitychange', update);
      observer?.disconnect();
    };
  }, []);
}
