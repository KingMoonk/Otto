import React, { useEffect, useRef } from 'react';
import { OmniMechMascot, type OmniMechState } from './OmniMechMascot';

/**
 * The little spider in a composer, plus its three "wavy dots" that it spawns and commands.
 * The dots live on a canvas over the whole composer box (the box must be `position: relative`):
 *   idle     - rotates between a breathing wave, juggling, orbiting moons and a drone patrol
 *   typing   - the dots perch on the spider's back
 *   thinking - magma embers circling the spider
 *   working  - drones fly gun runs along the box edge (tracers + sparks) or sweep a scan beam
 *   asking   - the dots bounce in a question-mark arc
 */
export type CritterState = 'idle' | 'typing' | 'thinking' | 'working' | 'asking';

type Scene = 'wave' | 'juggle' | 'orbit' | 'patrol' | 'perch' | 'embers' | 'gunrun' | 'scan' | 'question';

const IDLE_SCENES: Scene[] = ['wave', 'juggle', 'orbit', 'patrol'];
const WORK_SCENES: Scene[] = ['gunrun', 'scan', 'gunrun'];
const DRONE_SCENES = new Set<Scene>(['patrol', 'gunrun', 'scan']);

interface Dot {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** 0 = glowing dot, 1 = drone */
  drone: number;
  nextShot: number;
  flash: number;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  hot: boolean;
}

interface Tracer {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  life: number;
}

const MAX_SPARKS = 70;
const MAX_TRACERS = 12;

function sceneFor(state: CritterState, prev: Scene, rnd: () => number): Scene {
  if (state === 'typing') return 'perch';
  if (state === 'thinking') return 'embers';
  if (state === 'asking') return 'question';
  const pool = state === 'working' ? WORK_SCENES : IDLE_SCENES;
  let next = pool[Math.floor(rnd() * pool.length)];
  if (next === prev && pool.length > 1) next = pool[(pool.indexOf(next) + 1) % pool.length];
  return next;
}

function motionOff(): boolean {
  return (
    document.documentElement.getAttribute('data-animations') === 'off' ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  );
}

export const ComposerCritter: React.FC<{ state: CritterState; size?: number; mechState?: OmniMechState }> = ({
  state,
  size = 20,
  mechState,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mascotRef = useRef<HTMLSpanElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const canvas = canvasRef.current;
    const mascot = mascotRef.current;
    if (!canvas || !mascot) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let w = 0;
    let h = 0;
    let dpr = 1;
    let sx = 14;
    let sy = 14;
    let accent = '#22d3ee';
    let magma = '#f97316';
    let lastGeom = 0;
    let last = performance.now();
    let scene: Scene = 'wave';
    let sceneState: CritterState = stateRef.current;
    let sceneUntil = 0;
    let sceneStart = last;
    const dots: Dot[] = [0, 1, 2].map(() => ({ x: 0, y: 0, vx: 0, vy: 0, drone: 0, nextShot: 0, flash: 0 }));
    const sparks: Spark[] = [];
    const tracers: Tracer[] = [];
    let spawned = false;

    const readGeom = () => {
      const cr = canvas.getBoundingClientRect();
      const mr = mascot.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      if (Math.round(cr.width) !== w || Math.round(cr.height) !== h) {
        w = Math.round(cr.width);
        h = Math.round(cr.height);
        canvas.width = Math.max(1, Math.round(w * dpr));
        canvas.height = Math.max(1, Math.round(h * dpr));
      }
      sx = mr.left - cr.left + mr.width / 2;
      sy = mr.top - cr.top + mr.height / 2;
      const cs = getComputedStyle(canvas);
      accent = cs.getPropertyValue('--sa-accent').trim() || accent;
      magma = cs.getPropertyValue('--sa-magma').trim() || magma;
    };

    const addSpark = (x: number, y: number, vx: number, vy: number, hot: boolean, max = 0.35) => {
      if (sparks.length >= MAX_SPARKS) sparks.shift();
      sparks.push({ x, y, vx, vy, life: max, max, hot });
    };

    /** The composer box is a solid wall: keep a body inside it and bounce it off the edge. */
    const collide = (b: { x: number; y: number; vx: number; vy: number }, r: number, bounce: number) => {
      if (b.x < r) {
        b.x = r;
        b.vx = Math.abs(b.vx) * bounce;
      } else if (b.x > w - r) {
        b.x = w - r;
        b.vx = -Math.abs(b.vx) * bounce;
      }
      if (b.y < r) {
        b.y = r;
        b.vy = Math.abs(b.vy) * bounce;
      } else if (b.y > h - r) {
        b.y = h - r;
        b.vy = -Math.abs(b.vy) * bounce;
      }
    };

    /** A point on the box edge, inset a little, `u` in 0..1 around the perimeter. */
    const perimeter = (u: number, inset: number) => {
      const iw = w - inset * 2;
      const ih = h - inset * 2;
      const total = 2 * (iw + ih);
      let d = (((u % 1) + 1) % 1) * total;
      if (d < iw) return { x: inset + d, y: inset };
      d -= iw;
      if (d < ih) return { x: w - inset, y: inset + d };
      d -= ih;
      if (d < iw) return { x: w - inset - d, y: h - inset };
      d -= iw;
      return { x: inset, y: h - inset - d };
    };

    const target = (i: number, t: number): { x: number; y: number } => {
      const ph = i * ((Math.PI * 2) / 3);
      switch (scene) {
        case 'wave':
          return { x: sx + 15 + i * 6, y: sy + 5 + Math.sin(t * 3.2 - i * 0.8) * 2.6 };
        case 'juggle': {
          // Arcs from the spider's front legs up toward (not past) the box top.
          const a = t * 2.6 + ph;
          const peak = Math.max(6, sy - 6);
          return { x: sx + 13 + Math.cos(a) * 7, y: sy + 4 - Math.abs(Math.sin(a)) * peak };
        }
        case 'orbit': {
          const a = t * 1.7 + ph;
          return { x: sx + Math.cos(a) * 15, y: sy + Math.sin(a) * 7 };
        }
        case 'patrol': {
          const sweep = (Math.sin(t * 0.55 - i * 0.35) + 1) / 2;
          return { x: 10 + sweep * Math.max(20, w - 20), y: 6 + i * 3 + Math.sin(t * 4 + ph) * 1.5 };
        }
        case 'perch':
          return { x: sx - 4 + i * 4, y: sy - 6 + Math.sin(t * 2 + ph) * 0.6 };
        case 'embers': {
          const a = t * 0.9 + ph;
          return { x: sx + Math.cos(a) * 12, y: sy - 2 + Math.sin(a) * 9 };
        }
        case 'gunrun':
          return perimeter(t * 0.085 + i / 3, 7);
        case 'scan': {
          const sweep = (Math.sin(t * 0.9) + 1) / 2;
          return { x: 24 + sweep * Math.max(10, w - 48), y: 10 + i * Math.max(6, (h - 20) / 2) };
        }
        case 'question': {
          // Three points down a "?" curve, bouncing.
          const pts = [
            { x: -3, y: -9 },
            { x: 4, y: -4 },
            { x: 0, y: 4 },
          ];
          const b = Math.abs(Math.sin(t * 4 + i * 0.6)) * 2;
          return { x: sx + 16 + pts[i].x, y: sy + pts[i].y - b };
        }
      }
    };

    const drawDrone = (d: Dot, t: number, i: number) => {
      const r = 2.2 + d.drone * 0.6;
      const glow = scene === 'embers' ? magma : accent;
      // Rotors
      if (d.drone > 0.05) {
        ctx.globalAlpha = d.drone;
        ctx.strokeStyle = 'rgba(203,213,225,0.85)';
        ctx.lineWidth = 0.8;
        const spin = t * 60 + i;
        const arm = 4.2 * d.drone;
        for (const side of [-1, 1]) {
          const ax = d.x + side * arm;
          const ay = d.y - 1.6;
          const blade = 2.4 * Math.abs(Math.cos(spin));
          ctx.beginPath();
          ctx.moveTo(d.x, d.y);
          ctx.lineTo(ax, ay);
          ctx.moveTo(ax - blade, ay);
          ctx.lineTo(ax + blade, ay);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
      // Body: glowing core, metal shell when a drone
      ctx.shadowColor = glow;
      ctx.shadowBlur = 6;
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(d.x, d.y, r * (1 - d.drone * 0.35), 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      if (d.drone > 0.05) {
        ctx.globalAlpha = d.drone;
        ctx.strokeStyle = 'rgba(226,232,240,0.9)';
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.arc(d.x, d.y, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      if (d.flash > 0) {
        ctx.fillStyle = `rgba(253,224,71,${Math.min(1, d.flash * 8)})`;
        ctx.beginPath();
        ctx.arc(d.x, d.y + 2.6, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    // Maintenance hand-off: while the roaming spider has this box opened up for repairs, the box's own
    // spider steps out of sight and its dots stand down, so there are never two spiders in the box.
    let handedOff = false;
    const step = (now: number) => {
      const owner = (window as unknown as { __ottoMaintenanceBox?: Element | null }).__ottoMaintenanceBox;
      const away = !!owner && owner === canvas.offsetParent;
      if (away !== handedOff) {
        handedOff = away;
        mascot.style.transition = 'opacity 380ms ease, transform 380ms ease';
        mascot.style.opacity = away ? '0' : '';
        mascot.style.transform = away ? 'translateY(-6px) scale(0.8)' : '';
        if (away) ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
      if (away) {
        last = now;
        raf = requestAnimationFrame(step);
        return;
      }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const t = now / 1000;
      if (now - lastGeom > 400) {
        readGeom();
        lastGeom = now;
      }
      if (!spawned) {
        for (const d of dots) {
          d.x = sx;
          d.y = sy;
        }
        spawned = true;
      }
      // Dev override for checking each state: window.__ottoCritterState = 'working' (etc.)
      const st = ((window as unknown as { __ottoCritterState?: CritterState }).__ottoCritterState) || stateRef.current;
      if (st !== sceneState || now > sceneUntil) {
        const prev = scene;
        scene = sceneFor(st, scene, Math.random);
        sceneState = st;
        sceneStart = now;
        sceneUntil = now + (st === 'idle' ? 6500 + Math.random() * 4000 : st === 'working' ? 5000 + Math.random() * 3000 : 1e9);
        // New idle routine: call the dots home first so they visibly "re-spawn" from the spider.
        if (prev !== scene && st === 'idle') {
          for (const d of dots) {
            d.vx += (sx - d.x) * 2;
            d.vy += (sy - d.y) * 2;
          }
        }
      }
      const ramp = Math.min(1, (now - sceneStart) / 600);

      // Move: critically-damped spring toward each dot's target.
      const k = scene === 'gunrun' || scene === 'patrol' ? 60 : 90;
      const damp = 2 * Math.sqrt(k);
      for (let i = 0; i < dots.length; i++) {
        const d = dots[i];
        const tg = target(i, t);
        d.vx += ((tg.x - d.x) * k - d.vx * damp) * dt;
        d.vy += ((tg.y - d.y) * k - d.vy * damp) * dt;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        collide(d, 4.5, 0.45);
        const wantDrone = DRONE_SCENES.has(scene) ? 1 : 0;
        d.drone += (wantDrone - d.drone) * Math.min(1, dt * 5);
        d.flash = Math.max(0, d.flash - dt);

        if (scene === 'gunrun' && ramp >= 1 && now > d.nextShot) {
          d.nextShot = now + 90 + Math.random() * 260;
          // Fire at a nearby spot on the box edge, outward from the drone.
          const edge = perimeter(t * 0.085 + i / 3 + 0.04 + Math.random() * 0.05, 1);
          if (tracers.length >= MAX_TRACERS) tracers.shift();
          tracers.push({ x1: d.x, y1: d.y, x2: edge.x, y2: edge.y, life: 0.09 });
          d.flash = 0.12;
          for (let s = 0; s < 3; s++) {
            addSpark(edge.x, edge.y, (Math.random() - 0.5) * 90, (Math.random() - 0.5) * 90, true, 0.25 + Math.random() * 0.2);
          }
        }
        if (scene === 'embers' && Math.random() < dt * 9) {
          addSpark(d.x, d.y, (Math.random() - 0.5) * 8, -12 - Math.random() * 14, true, 0.6);
        }
      }

      // Particles
      for (let i = sparks.length - 1; i >= 0; i--) {
        const p = sparks[i];
        p.life -= dt;
        if (p.life <= 0) {
          sparks.splice(i, 1);
          continue;
        }
        p.vy += (p.hot && scene !== 'embers' ? 120 : 0) * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        collide(p, 1, 0.35);
      }
      for (let i = tracers.length - 1; i >= 0; i--) {
        tracers[i].life -= dt;
        if (tracers[i].life <= 0) tracers.splice(i, 1);
      }

      // Draw
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (scene === 'scan' && ramp > 0.5) {
        const a = dots[0];
        const b = dots[2];
        const grad = ctx.createLinearGradient(a.x - 10, 0, a.x + 10, 0);
        grad.addColorStop(0, 'rgba(34,211,238,0)');
        grad.addColorStop(0.5, 'rgba(34,211,238,0.22)');
        grad.addColorStop(1, 'rgba(34,211,238,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(a.x - 10, Math.min(a.y, b.y), 20, Math.abs(b.y - a.y));
      }
      for (const tr of tracers) {
        ctx.strokeStyle = `rgba(253,224,71,${Math.min(1, tr.life * 12)})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(tr.x1, tr.y1);
        ctx.lineTo(tr.x2, tr.y2);
        ctx.stroke();
      }
      for (const p of sparks) {
        const a = p.life / p.max;
        ctx.fillStyle = scene === 'embers' ? `rgba(251,146,60,${a})` : `rgba(253,${180 + Math.round(60 * a)},90,${a})`;
        ctx.fillRect(p.x - 0.75, p.y - 0.75, 1.5, 1.5);
      }
      for (let i = 0; i < dots.length; i++) drawDrone(dots[i], t, i);

      raf = requestAnimationFrame(step);
    };

    const drawStatic = () => {
      readGeom();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = stateRef.current === 'thinking' ? magma : accent;
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.arc(sx + 15 + i * 6, sy + 5, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    const ro = new ResizeObserver(() => {
      lastGeom = 0;
      if (motionOff()) drawStatic();
    });
    ro.observe(canvas);

    const start = () => {
      cancelAnimationFrame(raf);
      if (motionOff()) {
        drawStatic();
        return;
      }
      last = performance.now();
      raf = requestAnimationFrame(step);
    };
    const onVis = () => {
      if (document.hidden) cancelAnimationFrame(raf);
      else start();
    };
    document.addEventListener('visibilitychange', onVis);
    start();
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  const mech: OmniMechState =
    mechState ?? (state === 'asking' ? 'asking' : state === 'thinking' ? 'thinking' : state === 'working' ? 'working' : 'idle');

  return (
    <>
      <span ref={mascotRef} className="inline-flex">
        <OmniMechMascot state={mech} size={size} animate />
      </span>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        data-otto-critter-canvas="true"
        data-otto-critter-state={state}
        className="absolute inset-0 w-full h-full pointer-events-none z-10"
      />
    </>
  );
};
