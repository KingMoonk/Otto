import { createCalmGate } from '../lib/calm';
import React, { useEffect, useRef } from 'react';
import { OmniMechMascot, type OmniMechState } from './OmniMechMascot';

/**
 * The little spider in a composer, plus its three drones. Everything stays close to the spider:
 * the drones never sweep across the box. The canvas covers the box plus a strip of headroom above
 * it, so juggling and climbing can rise over the box edge.
 *   idle     - rotates between: dots in a line under it, juggling overhead, orbiting moons, climbing
 *              the drones like steps, boxing them like speed bags, a sparring match, scanning a page
 *   typing   - the drones perch on the spider's back
 *   thinking - magma embers circling the spider
 *   working  - paperwork: the spider hands pages down one at a time to the drones under it, which
 *              web each page in place, scan it and burn it to ash; or sparring
 *   asking   - the drones bounce in a question-mark arc
 */
export type CritterState = 'idle' | 'typing' | 'thinking' | 'working' | 'asking';

type Scene = 'wave' | 'juggle' | 'orbit' | 'steps' | 'boxing' | 'spar' | 'scandoc' | 'perch' | 'embers' | 'question';

const IDLE_SCENES: Scene[] = ['wave', 'juggle', 'steps', 'boxing', 'orbit', 'spar', 'scandoc'];
const WORK_SCENES: Scene[] = ['scandoc', 'spar', 'scandoc'];
/** Scenes where the dots look like little drones (rotors and a shell). */
const DRONE_SCENES = new Set<Scene>(['steps', 'boxing', 'spar', 'scandoc']);
/** Room above the composer box the canvas reaches into, in CSS pixels. */
export const CRITTER_HEADROOM = 30;

interface Dot {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** 0 = glowing dot, 1 = drone */
  drone: number;
  flash: number;
  /** Extra downward dip while the spider stands on it (steps). */
  dip: number;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  hot: boolean;
  /** Grey ash that drifts down slowly instead of a hot spark. */
  ash?: boolean;
}

/** The spider's own pose, applied as a transform on its element. */
interface Pose {
  x: number;
  y: number;
  rot: number;
  face: number;
}

const MAX_SPARKS = 90;
/** One page of the paperwork scene, in seconds: hand-off, webbing, scan, check, burn, pause. */
const DOC_CYCLE = 4.2;
const DOC = { handEnd: 0.9, webStart: 0.95, webEach: 0.17, scanStart: 1.75, scanEnd: 2.7, checkEnd: 3.0, burnEnd: 3.7 };
/** Which drone throws each of the four web strands (relative to the drone receiving the page). */
const WEB_FROM = [0, 1, 2, 0];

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

const ease = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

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
    /** Spider centre at rest (without its pose offset), and half its height. */
    let sx = 14;
    let sy = 14;
    let half = 10;
    let accent = '#22d3ee';
    let magma = '#f97316';
    let lastGeom = 0;
    let last = performance.now();
    let scene: Scene = 'wave';
    let sceneState: CritterState = stateRef.current;
    let sceneUntil = 0;
    let sceneStart = last;
    const dots: Dot[] = [0, 1, 2].map(() => ({ x: 0, y: 0, vx: 0, vy: 0, drone: 0, flash: 0, dip: 0 }));
    const sparks: Spark[] = [];
    let spawned = false;
    const pose: Pose = { x: 0, y: 0, rot: 0, face: 1 };
    let applied = { x: 0, y: 0 };

    // Per-scene choreography state.
    let nextMove = 0;
    let moveTarget = 0;
    let moveStart = 0;
    let footX = 0;
    let attacker = -1;
    let attackAt = 0;
    let pageStart = 0;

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
      // The rect includes the pose transform; take it back out so targets don't chase the spider.
      sx = mr.left - cr.left + mr.width / 2 - applied.x;
      sy = mr.top - cr.top + mr.height / 2 - applied.y;
      half = Math.max(6, mr.height / 2);
      const cs = getComputedStyle(canvas);
      accent = cs.getPropertyValue('--sa-accent').trim() || accent;
      magma = cs.getPropertyValue('--sa-magma').trim() || magma;
    };

    const addSpark = (x: number, y: number, vx: number, vy: number, hot: boolean, max = 0.35) => {
      if (sparks.length >= MAX_SPARKS) sparks.shift();
      sparks.push({ x, y, vx, vy, life: max, max, hot });
    };
    const burst = (x: number, y: number, n: number, speed: number) => {
      for (let s = 0; s < n; s++) {
        const a = Math.random() * Math.PI * 2;
        addSpark(x, y, Math.cos(a) * speed * (0.4 + Math.random()), Math.sin(a) * speed * (0.4 + Math.random()), true, 0.2 + Math.random() * 0.2);
      }
    };

    /** Keep a body inside the canvas and bounce it off the edge. */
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

    // ---- Scene geometry -------------------------------------------------------------------------
    const stepPos = (k: number) => ({ x: sx + 13 + k * 11, y: sy + 7 - k * 7 });
    const bagAnchor = (k: number) => ({ x: sx + 17 + k * 9, y: sy - half - 9 });
    /** Paperwork: the drones hover in a row under the spider, the page rests under the drone it was handed to. */
    const station = (i: number) => ({ x: sx - 3 + i * 12, y: sy + half + 6 });
    const pageRest = (k: number) => {
      const st = station(k);
      return { x: st.x, y: st.y + 12 };
    };
    const docPhase = (ts: number) => {
      const c = Math.max(0, ts - pageStart);
      return { k: Math.floor(c / DOC_CYCLE) % 3, u: c % DOC_CYCLE };
    };

    const target = (i: number, t: number, ts: number): { x: number; y: number } => {
      const ph = i * ((Math.PI * 2) / 3);
      switch (scene) {
        case 'wave':
          // A little line of dots right under the spider.
          return { x: sx - 6 + i * 6, y: sy + half + 5 + Math.sin(t * 3.2 - i * 0.8) * 1.6 };
        case 'juggle': {
          // Arcs straight over the spider's head, into the headroom above the box.
          const a = t * 2.8 + ph;
          const base = sy - half + 2;
          const peak = Math.max(6, Math.min(20, base - 4));
          return { x: sx + Math.cos(a) * 8, y: base - Math.abs(Math.sin(a)) * peak };
        }
        case 'orbit': {
          const a = t * 1.7 + ph;
          return { x: sx + Math.cos(a) * 16, y: sy + Math.sin(a) * 7 };
        }
        case 'steps': {
          const p = stepPos(i);
          return { x: p.x, y: p.y + Math.sin(t * 3 + ph) * 0.5 };
        }
        case 'boxing': {
          // Speed bags hanging on short tethers.
          const a = bagAnchor(i);
          return { x: a.x, y: a.y + 13 };
        }
        case 'spar': {
          const a = t * 1.3 + ph;
          const o = { x: sx + Math.cos(a) * 19, y: sy + Math.sin(a) * 9 };
          if (i === attacker && ts < attackAt + 0.26 && ts > attackAt) {
            // Dart in at the spider.
            const u = (ts - attackAt) / 0.26;
            const k = Math.sin(u * Math.PI) * 0.75;
            return { x: o.x + (sx - o.x) * k, y: o.y + (sy - o.y) * k };
          }
          return o;
        }
        case 'scandoc': {
          const st = station(i);
          const { k, u } = docPhase(ts);
          let y = st.y + Math.sin(t * 4 + ph) * 0.6;
          // The receiving drone rises a touch to take the page; everyone backs off from the fire.
          if (i === k && u < DOC.handEnd) y -= Math.sin((u / DOC.handEnd) * Math.PI) * 2;
          if (u > DOC.checkEnd && u < DOC.burnEnd) y -= 2.5;
          return { x: st.x, y };
        }
        case 'perch':
          return { x: sx - 4 + i * 4, y: sy - half + 4 + Math.sin(t * 2 + ph) * 0.6 };
        case 'embers': {
          const a = t * 0.9 + ph;
          return { x: sx + Math.cos(a) * 13, y: sy - 2 + Math.sin(a) * 9 };
        }
        case 'question': {
          const pts = [
            { x: -3, y: -9 },
            { x: 4, y: -4 },
            { x: 0, y: 4 },
          ];
          const b = Math.abs(Math.sin(t * 4 + i * 0.6)) * 2;
          return { x: sx + 15 + pts[i].x, y: sy + pts[i].y - b };
        }
      }
    };

    /** Where the spider itself should be this frame, relative to its resting spot. */
    const choreograph = (now: number, ts: number, t: number): Pose => {
      switch (scene) {
        case 'juggle':
          return { x: 0, y: -Math.abs(Math.sin(t * 5.6)) * 1.2, rot: Math.sin(t * 2.8) * 4, face: 1 };
        case 'wave':
          return { x: 0, y: 0, rot: 0, face: 1 };
        case 'steps': {
          // Hop up the three drones, wave at the top, hop back down. One cycle every 6 s.
          const cyc = (ts - 0.9) % 6;
          if (ts < 0.9) return { x: 0, y: 0, rot: 0, face: 1 };
          const stand = (k: number) => {
            const p = stepPos(k);
            return { x: p.x - sx, y: p.y - 3 - half - sy };
          };
          const ground = { x: 0, y: 0 };
          const hops = [
            { at: 0, from: ground, to: stand(0), land: 0 },
            { at: 0.8, from: stand(0), to: stand(1), land: 1 },
            { at: 1.6, from: stand(1), to: stand(2), land: 2 },
            { at: 4.0, from: stand(2), to: ground, land: -1 },
          ];
          for (let n = hops.length - 1; n >= 0; n--) {
            const hp = hops[n];
            if (cyc < hp.at) continue;
            const u = (cyc - hp.at) / 0.42;
            if (u < 1) {
              const e = ease(u);
              const arc = Math.sin(u * Math.PI) * (hp.land < 0 ? 9 : 6);
              return { x: hp.from.x + (hp.to.x - hp.from.x) * e, y: hp.from.y + (hp.to.y - hp.from.y) * e - arc, rot: (hp.land < 0 ? -1 : 1) * Math.sin(u * Math.PI) * 10, face: hp.land < 0 ? -1 : 1 };
            }
            if (hp.land >= 0 && u < 1.5) dots[hp.land].dip = 2.2 * (1 - (u - 1) * 2);
            // At the top: a little victory bounce.
            const cheer = n === 2 && cyc > 2.2 ? Math.abs(Math.sin((cyc - 2.2) * 7)) * 1.6 : 0;
            return { x: hp.to.x, y: hp.to.y - cheer, rot: cheer * 3, face: 1 };
          }
          return { x: 0, y: 0, rot: 0, face: 1 };
        }
        case 'boxing': {
          // Shuffle to a bag, jab it, sometimes a one-two.
          if (ts > 0.6 && ts >= nextMove) {
            moveTarget = Math.random() < 0.55 ? Math.floor(Math.random() * 3) : moveTarget;
            moveStart = ts;
            nextMove = ts + 0.5 + Math.random() * 0.45;
          }
          const bag = dots[moveTarget];
          const want = Math.min(24, Math.max(0, bag.x - sx - 14));
          footX += (want - footX) * 0.12;
          const u = (ts - moveStart) / 0.16;
          let jab = 0;
          if (u > 0 && u < 2) {
            jab = Math.sin(Math.min(1, u / 2) * Math.PI) * 5;
            if (u >= 0.9 && u < 1.2 && bag.flash <= 0) {
              bag.vx += 150 + Math.random() * 60;
              bag.vy -= 40;
              bag.flash = 0.16;
              burst(bag.x - 3, bag.y, 4, 50);
            }
          }
          return { x: footX + jab, y: Math.abs(Math.sin(t * 9)) * -0.8, rot: jab * 1.6, face: 1 };
        }
        case 'spar': {
          if (ts > 0.8 && ts >= nextMove) {
            attacker = Math.floor(Math.random() * 3);
            attackAt = ts;
            nextMove = ts + 0.85 + Math.random() * 0.5;
          }
          if (attacker >= 0) {
            const d = dots[attacker];
            const face = d.x < sx ? -1 : 1;
            const since = ts - attackAt;
            // Duck the lunge, then counter-punch.
            if (since > 0.05 && since < 0.3) return { x: -face * 3, y: 2.5, rot: -face * 8, face };
            if (since >= 0.3 && since < 0.48) {
              if (d.flash <= 0) {
                const dx = d.x - sx;
                const dy = d.y - sy;
                const len = Math.hypot(dx, dy) || 1;
                d.vx += (dx / len) * 220;
                d.vy += (dy / len) * 220;
                d.flash = 0.18;
                burst(sx + face * 9, sy, 5, 60);
              }
              return { x: face * 4, y: -1, rot: face * 10, face };
            }
            return { x: 0, y: Math.abs(Math.sin(t * 7)) * -1, rot: 0, face };
          }
          return { x: 0, y: 0, rot: 0, face: 1 };
        }
        case 'scandoc': {
          const { k, u } = docPhase(ts);
          const dir = k === 0 ? -1 : 1;
          if (u < DOC.handEnd) {
            // Bend down and pass the page to drone k.
            const lean = Math.sin((u / DOC.handEnd) * Math.PI);
            const dx = (station(k).x - sx) * 0.3;
            return { x: dx * lean, y: 3 * lean, rot: 14 * dir * lean, face: dir };
          }
          if (u > DOC.checkEnd && u < DOC.burnEnd) {
            // A little hop back from the flames.
            const b = Math.sin(((u - DOC.checkEnd) / (DOC.burnEnd - DOC.checkEnd)) * Math.PI);
            return { x: 0, y: -2 * b, rot: -4 * b, face: 1 };
          }
          return { x: 0, y: Math.sin(t * 2) * 0.4, rot: 0, face: 1 };
        }
        default:
          return { x: 0, y: 0, rot: 0, face: 1 };
      }
    };

    const drawDrone = (d: Dot, t: number, i: number) => {
      const r = 2.2 + d.drone * 0.6;
      const glow = scene === 'embers' ? magma : accent;
      if (d.drone > 0.05) {
        // Rotors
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
      if (scene === 'steps' && d.drone > 0.5) {
        // A landing pad on top: the step the spider stands on.
        ctx.fillStyle = 'rgba(226,232,240,0.85)';
        ctx.fillRect(d.x - 5, d.y - 3.4, 10, 1.4);
        ctx.fillStyle = glow;
        ctx.globalAlpha = 0.55 + 0.45 * Math.abs(Math.sin(t * 4 + i));
        ctx.fillRect(d.x - 5, d.y - 2, 10, 0.6);
        ctx.globalAlpha = 1;
      }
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
        ctx.fillStyle = `rgba(253,224,71,${Math.min(1, d.flash * 7)})`;
        ctx.beginPath();
        ctx.arc(d.x, d.y, 3.4, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    /**
     * Paperwork, one page at a time: the spider hands a page down to one drone, the drones pin it with
     * four web strands, that drone scans it, a check mark shows, and the page burns up into ash.
     */
    const drawPage = (ts: number, ramp: number, t: number, dt: number) => {
      const { k, u } = docPhase(ts);
      if (ts < pageStart || u > DOC.burnEnd) return;
      const pw = 10;
      const phh = 12;
      const rest = pageRest(k);
      // Where the spider holds it: just under its body, wherever the pose has it.
      const hand = { x: sx + applied.x + (k === 0 ? -4 : 4), y: sy + applied.y + half * 0.7 };
      let px = rest.x;
      let py = rest.y;
      let alpha = ramp;
      if (u < DOC.handEnd) {
        const m = ease((u - 0.2) / (DOC.handEnd - 0.2));
        px = hand.x + (rest.x - hand.x) * m;
        py = hand.y + (rest.y - hand.y) * m;
        alpha *= Math.min(1, u / 0.2);
      }
      // Until it is webbed down the page flutters; each strand calms it.
      const webT = (j: number) => Math.max(0, Math.min(1, (u - DOC.webStart - j * DOC.webEach) / 0.12));
      let held = 0;
      for (let j = 0; j < 4; j++) held += webT(j);
      if (u >= DOC.handEnd * 0.8) {
        const flutter = 1 - held / 4;
        px += Math.sin(t * 11) * 1.3 * flutter;
        py += Math.sin(t * 7.3) * 0.6 * flutter;
      }
      const top = py - phh / 2;
      const bottom = py + phh / 2;
      const left = px - pw / 2;
      const burning = u > DOC.checkEnd;
      const burnP = burning ? Math.min(1, (u - DOC.checkEnd) / (DOC.burnEnd - DOC.checkEnd - 0.1)) : 0;
      const burnY = bottom - burnP * (phh + 2);

      ctx.globalAlpha = alpha;
      // Web strands: from the drones to the page corners, plus little ties across each corner.
      const corners = [
        { x: left, y: top },
        { x: left + pw, y: top },
        { x: left, y: bottom },
        { x: left + pw, y: bottom },
      ];
      ctx.strokeStyle = 'rgba(226,232,240,0.75)';
      ctx.lineWidth = 0.55;
      for (let j = 0; j < 4; j++) {
        const g = webT(j);
        if (g <= 0) continue;
        const c = corners[j];
        if (burning && c.y > burnY) continue; // this strand has burnt through
        const d = dots[(k + WEB_FROM[j]) % 3];
        const x0 = d.x;
        const y0 = d.y + 2;
        ctx.globalAlpha = alpha * (burning ? 1 - burnP * 0.7 : 1);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        // A slight sag in the silk.
        const mx = (x0 + c.x) / 2;
        const my = (y0 + c.y) / 2 + 1.2;
        ctx.quadraticCurveTo(mx, my, x0 + (c.x - x0) * g, y0 + (c.y - y0) * g);
        ctx.stroke();
        if (g >= 1) {
          const sx2 = j % 2 === 0 ? 1 : -1;
          const sy2 = j < 2 ? 1 : -1;
          ctx.beginPath();
          ctx.moveTo(c.x + sx2 * 3, c.y);
          ctx.lineTo(c.x, c.y + sy2 * 3);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = alpha;

      // The page itself, cut off at the burn line once it is on fire.
      ctx.save();
      if (burning) {
        ctx.beginPath();
        ctx.rect(left - 2, top - 2, pw + 4, Math.max(0, burnY - top + 2));
        ctx.clip();
      }
      ctx.fillStyle = 'rgba(226,232,240,0.92)';
      ctx.fillRect(left, top, pw, phh);
      ctx.fillStyle = 'rgba(148,163,184,0.9)';
      ctx.beginPath();
      ctx.moveTo(left + pw - 3, top);
      ctx.lineTo(left + pw, top + 3);
      ctx.lineTo(left + pw, top);
      ctx.fill();
      const scanP = Math.max(0, Math.min(1, (u - DOC.scanStart) / (DOC.scanEnd - DOC.scanStart)));
      const scanY = top + scanP * phh;
      for (let l = 0; l < 4; l++) {
        const ly = top + 2.5 + l * 2.4;
        ctx.fillStyle = scanP > 0 && ly < scanY ? accent : 'rgba(71,85,105,0.85)';
        ctx.fillRect(left + 1.5, ly, l === 3 ? 4 : 7, 0.9);
      }
      if (u > DOC.scanEnd && u < DOC.checkEnd + 0.25) {
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(px - 2.5, py + 0.5);
        ctx.lineTo(px - 0.5, py + 2.8);
        ctx.lineTo(px + 3, py - 2);
        ctx.stroke();
      }
      ctx.restore();

      if (u > DOC.scanStart && u < DOC.scanEnd) {
        // The receiving drone's beam sweeps down the page.
        const d = dots[k];
        const g = ctx.createLinearGradient(d.x, d.y, d.x, scanY);
        g.addColorStop(0, 'rgba(34,211,238,0.4)');
        g.addColorStop(1, 'rgba(34,211,238,0.06)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(d.x - 0.8, d.y + 2);
        ctx.lineTo(d.x + 0.8, d.y + 2);
        ctx.lineTo(left + pw, scanY);
        ctx.lineTo(left, scanY);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = accent;
        ctx.fillRect(left - 1, scanY - 0.5, pw + 2, 1);
      }

      if (burning && burnP < 1) {
        // A ragged glowing edge, flames licking up, embers and ash coming off it.
        ctx.strokeStyle = magma;
        ctx.shadowColor = magma;
        ctx.shadowBlur = 5;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        for (let x = 0; x <= pw; x += 2) {
          const y = burnY + Math.sin(t * 20 + x * 1.7) * 0.8;
          if (x === 0) ctx.moveTo(left + x, y);
          else ctx.lineTo(left + x, y);
        }
        ctx.stroke();
        ctx.fillStyle = 'rgba(253,186,116,0.85)';
        for (let f = 0; f < 3; f++) {
          const fx = left + 1.5 + f * 3.5 + Math.sin(t * 13 + f) * 0.6;
          const fh = 2 + Math.abs(Math.sin(t * 17 + f * 2.1)) * 2.5;
          ctx.beginPath();
          ctx.moveTo(fx - 1.2, burnY);
          ctx.quadraticCurveTo(fx, burnY - fh * 1.2, fx + 1.2, burnY);
          ctx.fill();
        }
        ctx.shadowBlur = 0;
        if (Math.random() < dt * 30) {
          addSpark(left + Math.random() * pw, burnY, (Math.random() - 0.5) * 10, -14 - Math.random() * 16, true, 0.35);
        }
        if (Math.random() < dt * 45) {
          const ax = left + Math.random() * pw;
          if (sparks.length >= MAX_SPARKS) sparks.shift();
          sparks.push({ x: ax, y: burnY + 0.5, vx: (Math.random() - 0.5) * 6, vy: 2 + Math.random() * 4, life: 1.4, max: 1.4, hot: false, ash: true });
        }
      }
      ctx.globalAlpha = 1;
    };

    // Maintenance hand-off: while the roaming spider has this box opened up for repairs, the box's own
    // spider steps out of sight and its dots stand down, so there are never two spiders in the box.
    let handedOff = false;
    const applyPose = (p: Pose) => {
      applied = { x: p.x, y: p.y };
      mascot.style.transform =
        p.x || p.y || p.rot || p.face !== 1
          ? `translate(${p.x.toFixed(2)}px, ${p.y.toFixed(2)}px) rotate(${p.rot.toFixed(1)}deg) scaleX(${p.face})`
          : '';
    };

    const calmGate = createCalmGate();
    const step = (now: number) => {
      const owner = (window as unknown as { __ottoMaintenanceBox?: Element | null }).__ottoMaintenanceBox;
      const away = !!owner && owner === canvas.offsetParent;
      if (away !== handedOff) {
        handedOff = away;
        mascot.style.transition = 'opacity 380ms ease, transform 380ms ease';
        mascot.style.opacity = away ? '0' : '';
        mascot.style.transform = away ? 'translateY(-6px) scale(0.8)' : '';
        applied = { x: 0, y: 0 };
        if (away) ctx.clearRect(0, 0, canvas.width, canvas.height);
        else setTimeout(() => (mascot.style.transition = ''), 400);
      }
      if (away) {
        last = now;
        raf = requestAnimationFrame(step);
        return;
      }
      if (calmGate(now)) {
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
      // Dev override for one scene: window.__ottoCritterScene = 'boxing' (etc.)
      const forced = (window as unknown as { __ottoCritterScene?: Scene }).__ottoCritterScene;
      if (st !== sceneState || now > sceneUntil || (forced && forced !== scene)) {
        const prev = scene;
        scene = forced || sceneFor(st, scene, Math.random);
        sceneState = st;
        sceneStart = now;
        sceneUntil = now + (st === 'idle' ? 7500 + Math.random() * 4000 : st === 'working' ? 6000 + Math.random() * 3000 : 1e9);
        // Paperwork runs one page per drone, so give it time for all three.
        if (scene === 'scandoc' && st !== 'asking' && st !== 'typing') sceneUntil = now + 300 + DOC_CYCLE * 3000;
        nextMove = 0;
        attacker = -1;
        footX = pose.x;
        pageStart = 0.3;
        // New routine: call the dots home first so they visibly "re-spawn" from the spider.
        if (prev !== scene) {
          for (const d of dots) {
            d.vx += (sx - d.x) * 2;
            d.vy += (sy - d.y) * 2;
          }
        }
      }
      const ts = (now - sceneStart) / 1000;
      const ramp = Math.min(1, ts / 0.6);

      // The spider's pose: steps and hops are placed exactly, other moves ease in.
      const want = choreograph(now, ts, t);
      const follow = scene === 'steps' ? 1 : Math.min(1, dt * 14);
      pose.x += (want.x - pose.x) * follow;
      pose.y += (want.y - pose.y) * follow;
      pose.rot += (want.rot - pose.rot) * Math.min(1, dt * 16);
      pose.face = want.face;
      applyPose(pose);

      // Drones: a damped spring toward each target (bags swing more loosely).
      const k = scene === 'boxing' ? 55 : scene === 'spar' ? 70 : 90;
      const damp = 2 * Math.sqrt(k) * (scene === 'boxing' ? 0.35 : 1);
      for (let i = 0; i < dots.length; i++) {
        const d = dots[i];
        const tg = target(i, t, ts);
        d.dip = Math.max(0, d.dip - dt * 6);
        const ty = tg.y + d.dip;
        d.vx += ((tg.x - d.x) * k - d.vx * damp) * dt;
        d.vy += ((ty - d.y) * k - d.vy * damp) * dt;
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        collide(d, 4.5, 0.45);
        const wantDrone = DRONE_SCENES.has(scene) ? 1 : 0;
        d.drone += (wantDrone - d.drone) * Math.min(1, dt * 5);
        d.flash = Math.max(0, d.flash - dt);
        if (scene === 'embers' && Math.random() < dt * 9) {
          addSpark(d.x, d.y, (Math.random() - 0.5) * 8, -12 - Math.random() * 14, true, 0.6);
        }
      }

      for (let i = sparks.length - 1; i >= 0; i--) {
        const p = sparks[i];
        p.life -= dt;
        if (p.life <= 0) {
          sparks.splice(i, 1);
          continue;
        }
        if (p.ash) {
          // Ash drifts and flutters down instead of falling like a spark.
          p.vy = Math.min(9, p.vy + 10 * dt);
          p.vx += Math.sin(t * 5 + i) * 18 * dt;
          p.vx *= 1 - Math.min(1, dt * 2);
        } else p.vy += (p.hot && scene !== 'embers' ? 120 : 0) * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        collide(p, 1, 0.35);
      }

      // Draw
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (scene === 'boxing') {
        // Tethers from a little bar over the spider.
        ctx.strokeStyle = 'rgba(148,163,184,0.55)';
        ctx.lineWidth = 0.7;
        const a0 = bagAnchor(0);
        const a2 = bagAnchor(2);
        ctx.globalAlpha = ramp;
        ctx.beginPath();
        ctx.moveTo(a0.x - 4, a0.y);
        ctx.lineTo(a2.x + 4, a2.y);
        for (let i = 0; i < 3; i++) {
          const a = bagAnchor(i);
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(dots[i].x, dots[i].y - 2);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      if (scene === 'scandoc') drawPage(ts, ramp, t, dt);
      for (const p of sparks) {
        const a = p.life / p.max;
        if (p.ash) {
          ctx.fillStyle = `rgba(120,113,108,${Math.min(1, a * 1.5) * 0.85})`;
          ctx.fillRect(p.x - 0.7, p.y - 0.5, 1.4, 1);
          continue;
        }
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
        ctx.arc(sx - 6 + i * 6, sy + half + 5, 2, 0, Math.PI * 2);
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
        applyPose({ x: 0, y: 0, rot: 0, face: 1 });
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
      mascot.style.transform = '';
    };
  }, []);

  const mech: OmniMechState =
    mechState ?? (state === 'asking' ? 'asking' : state === 'thinking' ? 'thinking' : state === 'working' ? 'working' : 'idle');

  return (
    <>
      <span ref={mascotRef} className="inline-flex relative z-[11] will-change-transform">
        <OmniMechMascot state={mech} size={size} animate />
      </span>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        data-otto-critter-canvas="true"
        data-otto-critter-state={state}
        className="absolute inset-x-0 bottom-0 w-full pointer-events-none z-10"
        style={{ top: -CRITTER_HEADROOM, height: `calc(100% + ${CRITTER_HEADROOM}px)` }}
      />
    </>
  );
};
