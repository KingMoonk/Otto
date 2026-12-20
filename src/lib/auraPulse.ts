/**
 * Live energy for the dotted auras (see "Live auras" in index.css).
 *
 * Streaming tokens and tool calls push energy in; it falls back toward zero on its own. The value is
 * written as --aura-energy on the aura elements only (not on :root), so a token restyles a few
 * small subtrees instead of the whole page. The loop runs only while there is energy to show.
 */
const AURA_SELECTOR =
  '.thinking-magma-aura, .action-emerald-aura, .agent-ask-aura, .awareness-glimmer-overlay, .awareness-magma-overlay';

/** Energy falls by this fraction per second (fast attack, smooth decay). */
const DECAY_PER_S = 2.6;
/** Skip writes smaller than this, so a steady state costs nothing. */
const EPSILON = 0.004;

let target = 0;
let shown = 0;
let lastWritten = -1;
let raf = 0;
let last = 0;

function motionOff(): boolean {
  if (typeof document === 'undefined') return true;
  if (document.documentElement.dataset.animations === 'off') return true;
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function write(v: number): void {
  const nodes = document.querySelectorAll<HTMLElement>(AURA_SELECTOR);
  const val = v.toFixed(3);
  nodes.forEach((n) => n.style.setProperty('--aura-energy', val));
  lastWritten = v;
}

function frame(now: number): void {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  target = Math.max(0, target - target * DECAY_PER_S * dt - 0.02 * dt);
  // Rise almost at once (snappy), settle smoothly.
  const k = target > shown ? Math.min(1, dt * 28) : Math.min(1, dt * 9);
  shown += (target - shown) * k;
  if (Math.abs(shown - lastWritten) > EPSILON) write(shown);
  if (shown < EPSILON && target < EPSILON) {
    if (lastWritten !== 0) write(0);
    raf = 0;
    return;
  }
  raf = requestAnimationFrame(frame);
}

/**
 * Push energy into the auras. Small amounts per token build a steady shimmer while text streams;
 * a large one (a tool call starting or finishing) gives a quick flash.
 */
export function pulseAura(amount: number): void {
  if (typeof window === 'undefined' || document.hidden || motionOff()) return;
  target = Math.min(1, target + amount);
  if (!raf) {
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }
}

/** For tests: the energy currently shown. */
export function auraEnergy(): number {
  return shown;
}
