import { createCalmGate, getCalmLevel } from '../lib/calm';
import { motionFrameDelayMs } from '../lib/motionStyle';
import React, { useEffect, useRef } from 'react';
import type { CritterState } from './ComposerCritter';

/**
 * The composer's "wire loom": faint circuit traces that hug the box edges (never under the text),
 * with small charges running along them. Busier while the model works, magma while it reasons.
 * Plus the box's fixtures: corner caps, a status light on the top edge, a context meter on the
 * bottom edge and a scan sheen on focus. No text: the box stays clean.
 * The parent must be `position: relative; isolation: isolate` (so the loom sits under the content)
 * and carry the `group` class.
 */

interface Pt {
  x: number;
  y: number;
}
interface Lane {
  pts: Pt[];
  lens: number[];
  total: number;
}
interface Pulse {
  lane: number;
  d: number;
  speed: number;
  hue: string;
}
interface Flash {
  x: number;
  y: number;
  life: number;
  hue: string;
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A polyline shifted sideways by `o` px, with mitred corners, so lanes in a bundle stay parallel. */
function offsetPolyline(pts: Pt[], o: number): Pt[] {
  const n = (a: Pt, b: Pt) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l = Math.hypot(dx, dy) || 1;
    return { x: -dy / l, y: dx / l };
  };
  return pts.map((p, i) => {
    const n1 = i > 0 ? n(pts[i - 1], p) : n(p, pts[i + 1]);
    const n2 = i < pts.length - 1 ? n(p, pts[i + 1]) : n1;
    const mx = n1.x + n2.x;
    const my = n1.y + n2.y;
    const ml = Math.hypot(mx, my) || 1;
    const dot = (mx / ml) * n1.x + (my / ml) * n1.y || 1;
    return { x: p.x + (mx / ml) * (o / dot), y: p.y + (my / ml) * (o / dot) };
  });
}

function toLane(pts: Pt[]): Lane {
  const lens: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    lens.push(l);
    total += l;
  }
  return { pts, lens, total };
}

function pointAt(l: Lane, d: number): Pt {
  let rest = Math.max(0, Math.min(l.total, d));
  for (let i = 0; i < l.lens.length; i++) {
    if (rest <= l.lens[i]) {
      const u = l.lens[i] ? rest / l.lens[i] : 0;
      return { x: l.pts[i].x + (l.pts[i + 1].x - l.pts[i].x) * u, y: l.pts[i].y + (l.pts[i + 1].y - l.pts[i].y) * u };
    }
    rest -= l.lens[i];
  }
  return l.pts[l.pts.length - 1];
}

/** Bundles of traces running along the edges, jogging at 45 degrees like a printed board. */
function buildLoom(w: number, h: number): Lane[] {
  const r = rng(Math.round(w) * 31 + Math.round(h) * 7);
  const lanes: Lane[] = [];
  const bundle = (path: Pt[], count: number, gap = 3) => {
    for (let k = 0; k < count; k++) lanes.push(toLane(offsetPolyline(path, k * gap)));
  };
  const j = (a: number, b: number) => a + (b - a) * r();
  // Bottom edge: a three-wire run, stepping up once at 45 degrees.
  {
    const y = h - 4;
    const x0 = w - 6;
    const x1 = w * j(0.55, 0.7);
    const rise = 6;
    const x2 = x1 - rise;
    const x3 = w * j(0.22, 0.36);
    bundle([{ x: x0, y }, { x: x1, y }, { x: x2, y: y - rise }, { x: x3, y: y - rise }], 3);
  }
  // Top edge on the right half: two wires that dip down and stop.
  {
    const y = 4;
    const x0 = w - 8;
    const x1 = w * j(0.66, 0.78);
    const x2 = x1 - 5;
    const x3 = w * j(0.46, 0.56);
    bundle([{ x: x0, y }, { x: x1, y }, { x: x2, y: y + 5 }, { x: x3, y: y + 5 }], 2, -3);
  }
  // Right edge: two wires down the side with a jog.
  if (h > 46) {
    const x = w - 4;
    const ym = h * j(0.4, 0.6);
    bundle([{ x, y: 12 }, { x, y: ym }, { x: x - 5, y: ym + 5 }, { x: x - 5, y: h - 14 }], 2, -3);
  }
  // Left edge, under the spider: a short pair that turns along the bottom.
  if (h > 56) {
    const x = 4;
    const y0 = Math.max(44, h * 0.5);
    bundle([{ x, y: y0 }, { x, y: h - 16 }, { x: x + 7, y: h - 9 }, { x: w * j(0.1, 0.16), y: h - 9 }], 2, 3);
  }
  // A few short stubs with vias near the bottom-right corner.
  for (let s = 0; s < 3; s++) {
    const x = w * j(0.78, 0.95);
    const y = h - j(12, Math.min(26, h * 0.4));
    lanes.push(toLane([{ x, y }, { x: x - j(8, 18), y }, { x: x - j(20, 26), y: y + 5 }]));
  }
  return lanes;
}

const RATE: Record<CritterState, number> = { idle: 0.55, typing: 1.3, thinking: 1.8, working: 2.8, asking: 1.0 };

function motionOff(): boolean {
  return (
    document.documentElement.getAttribute('data-animations') === 'off' ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  );
}

export interface ComposerMeter {
  used: number;
  max: number;
  detail?: string;
}

export const ComposerCircuitry: React.FC<{ state: CritterState; meter?: ComposerMeter }> = ({ state, meter }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(state);
  const wakeRef = useRef<(() => void) | null>(null);
  stateRef.current = state;

  useEffect(() => {
    wakeRef.current?.();
  }, [state]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let raf = 0;
    let sleepTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    let w = 0;
    let h = 0;
    let dpr = 1;
    let lanes: Lane[] = [];
    let accent = '#22d3ee';
    let magma = '#f97316';
    let focused = false;
    let geomDirty = true;
    let boardDrawnFocused: boolean | null = null;
    let hadDynamic = true;
    let last = performance.now();
    let spawnAcc = 0;
    let prevState = stateRef.current;
    const pulses: Pulse[] = [];
    const flashes: Flash[] = [];
    const board = document.createElement('canvas');
    const bctx = board.getContext('2d');

    const paintBoard = () => {
      if (!bctx) return;
      board.width = canvas.width;
      board.height = canvas.height;
      bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      bctx.clearRect(0, 0, w, h);
      bctx.lineCap = 'round';
      bctx.lineJoin = 'round';
      bctx.strokeStyle = accent;
      bctx.globalAlpha = 0.13;
      bctx.lineWidth = 0.8;
      for (const l of lanes) {
        bctx.beginPath();
        bctx.moveTo(l.pts[0].x, l.pts[0].y);
        for (const p of l.pts.slice(1)) bctx.lineTo(p.x, p.y);
        bctx.stroke();
      }
      // Pads at the trace ends.
      bctx.globalAlpha = 0.26;
      for (const l of lanes) {
        const e = l.pts[l.pts.length - 1];
        bctx.beginPath();
        bctx.arc(e.x, e.y, 1.3, 0, Math.PI * 2);
        bctx.stroke();
      }
      bctx.globalAlpha = 1;
      boardDrawnFocused = null;
    };

    const readGeom = () => {
      geomDirty = false;
      const r = canvas.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      const cs = getComputedStyle(canvas);
      const a = cs.getPropertyValue('--sa-accent').trim() || accent;
      magma = cs.getPropertyValue('--sa-magma').trim() || magma;
      if (Math.round(r.width) !== w || Math.round(r.height) !== h || a !== accent) {
        w = Math.round(r.width);
        h = Math.round(r.height);
        accent = a;
        canvas.width = Math.max(1, Math.round(w * dpr));
        canvas.height = Math.max(1, Math.round(h * dpr));
        lanes = w > 120 && h > 30 ? buildLoom(w, h) : [];
        pulses.length = 0;
        paintBoard();
      }
    };

    const hueFor = (st: CritterState) => (st === 'thinking' ? magma : st === 'asking' ? '#fbbf24' : accent);

    const spawn = (hue: string) => {
      if (!lanes.length || pulses.length >= 16) return;
      const lane = Math.floor(Math.random() * lanes.length);
      pulses.push({ lane, d: 0, speed: 55 + Math.random() * 85, hue });
    };

    const calmGate = createCalmGate();
    const cancelPending = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      if (sleepTimer !== null) {
        clearTimeout(sleepTimer);
        sleepTimer = null;
      }
    };
    const scheduleNext = (delayMs: number) => {
      if (disposed || document.hidden) return;
      if (delayMs <= 0) {
        raf = requestAnimationFrame(frame);
      } else {
        sleepTimer = setTimeout(() => {
          sleepTimer = null;
          if (!disposed && !document.hidden && !raf) {
            raf = requestAnimationFrame(frame);
          }
        }, delayMs);
      }
    };
    const wakeNow = () => {
      if (disposed || document.hidden || motionOff()) return;
      if (sleepTimer !== null) {
        clearTimeout(sleepTimer);
        sleepTimer = null;
      }
      if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };
    wakeRef.current = wakeNow;

    const frame = (now: number) => {
      raf = 0;
      if (disposed || document.hidden) return;
      const calm = getCalmLevel();
      if (calmGate(now)) {
        scheduleNext(calm === 2 ? 110 : 28);
        return;
      }
      const dt = Math.min(0.12, (now - last) / 1000);
      last = now;
      if (geomDirty) {
        readGeom();
      }
      const st = stateRef.current;
      if (st !== prevState) {
        // Sending a message (or a turn starting) fires a surge down every bundle.
        if (st === 'working' || st === 'thinking') for (let i = 0; i < 7; i++) spawn(hueFor(st));
        prevState = st;
      }
      const rate = RATE[st] * (focused ? 1.4 : 1);
      spawnAcc += dt * rate;
      while (spawnAcc >= 1) {
        spawnAcc -= 1;
        spawn(hueFor(st));
      }

      const hasDynamic = pulses.length > 0 || flashes.length > 0;
      if (!hasDynamic && !hadDynamic && boardDrawnFocused === focused) {
        // No active pulses/flashes: sleep rAF until the next electron charge is due instead of waking 60Hz VSync.
        const waitMs = rate > 0 ? Math.max(45, Math.min(2400, Math.round(((1 - spawnAcc) / rate) * 1000))) : 500;
        scheduleNext(waitMs);
        return;
      }

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.globalAlpha = focused ? 1 : 0.75;
      ctx.drawImage(board, 0, 0);
      boardDrawnFocused = focused;
      hadDynamic = hasDynamic;
      ctx.globalAlpha = 1;
      if (!hasDynamic) {
        const waitMs = rate > 0 ? Math.max(45, Math.min(2400, Math.round(((1 - spawnAcc) / rate) * 1000))) : 500;
        scheduleNext(waitMs);
        return;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineCap = 'round';
      for (let i = pulses.length - 1; i >= 0; i--) {
        const p = pulses[i];
        const lane = lanes[p.lane];
        if (!lane) {
          pulses.splice(i, 1);
          continue;
        }
        p.d += p.speed * dt;
        const tail = 18;
        for (let s = 0; s < 6; s++) {
          const a = pointAt(lane, p.d - (s * tail) / 6);
          const b = pointAt(lane, p.d - ((s + 1) * tail) / 6);
          ctx.strokeStyle = p.hue;
          ctx.globalAlpha = 0.5 * (1 - s / 6);
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
        const head = pointAt(lane, p.d);
        // Concentric soft glow rings replace per-frame shadowBlur (identical luminous head, zero Gaussian blur)
        ctx.fillStyle = p.hue;
        ctx.globalAlpha = 0.18;
        ctx.beginPath();
        ctx.arc(head.x, head.y, 3.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.42;
        ctx.beginPath();
        ctx.arc(head.x, head.y, 2.1, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 0.95;
        ctx.beginPath();
        ctx.arc(head.x, head.y, 1.15, 0, Math.PI * 2);
        ctx.fill();
        if (p.d - tail > lane.total) {
          const e = lane.pts[lane.pts.length - 1];
          flashes.push({ x: e.x, y: e.y, life: 0.35, hue: p.hue });
          pulses.splice(i, 1);
        }
      }
      for (let i = flashes.length - 1; i >= 0; i--) {
        const f = flashes[i];
        f.life -= dt;
        if (f.life <= 0) {
          flashes.splice(i, 1);
          continue;
        }
        ctx.globalAlpha = f.life / 0.35;
        ctx.strokeStyle = f.hue;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.arc(f.x, f.y, 1.3 + (0.35 - f.life) * 9, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      scheduleNext(motionFrameDelayMs({ tier: 'lively', calmLevel: calm }));
    };

    const start = () => {
      cancelPending();
      readGeom();
      if (motionOff()) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(board, 0, 0);
        boardDrawnFocused = focused;
        hadDynamic = false;
        return;
      }
      last = performance.now();
      raf = requestAnimationFrame(frame);
    };
    const hostEl = canvas.parentElement?.parentElement;
    focused = !!hostEl?.matches(':focus-within');
    const onFocusIn = () => { focused = true; wakeNow(); };
    const onFocusOut = () => {
      focused = !!hostEl?.matches(':focus-within');
      wakeNow();
    };
    hostEl?.addEventListener('focusin', onFocusIn);
    hostEl?.addEventListener('focusout', onFocusOut);
    const ro = new ResizeObserver(() => {
      geomDirty = true;
      if (motionOff()) start();
      else wakeNow();
    });
    ro.observe(canvas);
    const mo = new MutationObserver(() => {
      geomDirty = true;
      start();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-animations', 'class', 'style'] });
    const onVis = () => {
      if (document.hidden) cancelPending();
      else start();
    };
    document.addEventListener('visibilitychange', onVis);
    start();
    return () => {
      disposed = true;
      wakeRef.current = null;
      cancelPending();
      ro.disconnect();
      mo.disconnect();
      hostEl?.removeEventListener('focusin', onFocusIn);
      hostEl?.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  const led =
    state === 'thinking' ? 'bg-[var(--sa-magma)]' : state === 'asking' ? 'bg-amber-400' : state === 'working' ? 'bg-emerald-400' : 'bg-[var(--sa-accent)]';

  return (
    <>
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-[-1] rounded-2xl overflow-hidden">
        <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />
        <div className="composer-scan-sheen" />
      </div>
      {/* Corner caps that follow the rounded corners, brighter while the box has focus. */}
      <span aria-hidden="true" className="composer-cap composer-cap-tl" />
      <span aria-hidden="true" className="composer-cap composer-cap-tr" />
      <span aria-hidden="true" className="composer-cap composer-cap-bl" />
      <span aria-hidden="true" className="composer-cap composer-cap-br" />
      {/* A status light set into the top edge (no text: the box stays clean). */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -top-[4px] right-7 z-20 flex items-center px-1 rounded-full bg-[var(--sa-surface)] opacity-80 group-focus-within:opacity-100 transition-opacity"
      >
        <span className={`w-1.5 h-1.5 rounded-full ${led} composer-led`} />
      </span>
      {meter && meter.max > 0 && (
        // Context used, as a thin line along the bottom edge; the numbers are in its tooltip.
        <span
          className="absolute left-4 right-4 -bottom-px z-20 h-[3px] cursor-help group/meter"
          title={`Context: ${meter.used.toLocaleString()} / ${meter.max.toLocaleString()} tokens${meter.detail ? ` • ${meter.detail}` : ''}`}
        >
          <span
            className={`absolute left-0 bottom-px h-px rounded-full transition-[width] duration-500 ${meter.used / meter.max > 0.85 ? 'bg-[var(--sa-magma)]' : 'bg-[var(--sa-accent)]'} opacity-60 group-hover/meter:opacity-100`}
            style={{ width: `${Math.min(100, (meter.used / meter.max) * 100)}%` }}
          />
        </span>
      )}
    </>
  );
};
