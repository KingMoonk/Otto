import { createCalmGate, getCalmLevel } from '../lib/calm';
import { inSmallSteps, motionFrameDelayMs } from '../lib/motionStyle';
import {
  baseSceneForState,
  computeOrbTarget,
  computeSpiderPose,
  makeProceduralSeed,
  nextIdleRestDurationMs,
  nextIdleShowDurationMs,
  pickNextIdleScene,
  sceneFadeEnvelope,
  type CritterScene,
  type CritterState,
  type ProceduralSeed,
} from '../lib/critterScenes';
import React, { useEffect, useRef } from 'react';
import { MascotMark } from './MascotMark';
import type { OmniMechState } from './OmniMechMascot';

export type { CritterState };

/** Room above the composer box the canvas reaches into, in CSS pixels. */
export const CRITTER_HEADROOM = 30;

interface TrailPt {
  x: number;
  y: number;
}

interface Orb {
  x: number;
  y: number;
  vx: number;
  vy: number;
  z: number;
  glow: number;
  trail: TrailPt[];
}

interface Mote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  r: number;
  color: string;
}

interface Pose {
  x: number;
  y: number;
  rot: number;
  face: -1 | 1;
}

const TRAIL_LEN = 12;
const MAX_MOTES = 64;

function motionOff(): boolean {
  return (
    document.documentElement.getAttribute('data-animations') === 'off' ||
    (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  );
}

/**
 * The little spider in the chatbox + its three luminous procedural orbs.
 *
 * Calm & tasteful by default:
 * - Going idle settles peacefully into `rest` (softly breathing orbs underneath) instead of
 *   immediately bursting into frantic routines when the box goes empty.
 * - After a natural 12–28s quiet rest, one procedural orb performance smoothly fades in
 *   (juggle, 3D orbital rings, star-constellation web, light-prism refraction, Lissajous ribbon,
 *   or curious firefly chase) and smoothly fades back out into calm rest.
 * - Typing, thinking, working, and asking each smoothly blend into tailored orb animations.
 */
export const ComposerCritter: React.FC<{ state: CritterState; size?: number; mechState?: OmniMechState }> = ({
  state,
  size = 20,
  mechState,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mascotRef = useRef<HTMLSpanElement>(null);
  const stateRef = useRef(state);
  const wakeRef = useRef<(() => void) | null>(null);
  stateRef.current = state;

  useEffect(() => {
    wakeRef.current?.();
  }, [state]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const mascot = mascotRef.current;
    if (!canvas || !mascot) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let sleepTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    let w = 0;
    let h = 0;
    let dpr = 1;
    /** Spider centre at rest (without its pose offset), and half its height. */
    let sx = 14;
    let sy = 14;
    let half = 10;
    let accent = '#22d3ee';
    let magma = '#f97316';
    let emerald = '#34d399';
    let geomDirty = true;
    let last = performance.now();

    let scene: CritterScene = baseSceneForState(stateRef.current);
    let sceneState: CritterState = stateRef.current;
    let sceneStart = last;
    let sceneDurationMs =
      scene === 'rest' ? nextIdleRestDurationMs(Math.random, true) : 0;
    let lastIdleShow: CritterScene | null = null;
    let seed: ProceduralSeed = makeProceduralSeed(Math.random);
    /** Smooth visual FX alpha (trails, constellations, prism beams, orbital tracks). */
    let fxAlpha = 0;

    const orbs: Orb[] = [0, 1, 2].map(() => ({
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      z: 0,
      glow: 0.2,
      trail: [],
    }));
    const motes: Mote[] = [];
    let spawned = false;
    const pose: Pose = { x: 0, y: 0, rot: 0, face: 1 };
    let applied = { x: 0, y: 0 };

    const readGeom = () => {
      geomDirty = false;
      const cr = canvas.getBoundingClientRect();
      const mr = mascot.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      if (Math.round(cr.width) !== w || Math.round(cr.height) !== h) {
        w = Math.round(cr.width);
        h = Math.round(cr.height);
        canvas.width = Math.max(1, Math.round(w * dpr));
        canvas.height = Math.max(1, Math.round(h * dpr));
      }
      sx = mr.left - cr.left + mr.width / 2 - applied.x;
      sy = mr.top - cr.top + mr.height / 2 - applied.y;
      half = Math.max(6, mr.height / 2);
      const cs = getComputedStyle(canvas);
      accent = cs.getPropertyValue('--sa-accent').trim() || accent;
      magma = cs.getPropertyValue('--sa-magma').trim() || magma;
      emerald = cs.getPropertyValue('--sa-emerald').trim() || emerald;
    };

    const addMote = (x: number, y: number, vx: number, vy: number, color: string, max = 0.65, r = 1.0) => {
      if (motes.length >= MAX_MOTES) motes.shift();
      motes.push({ x, y, vx, vy, life: max, max, r, color });
    };

    const clampInside = (o: Orb, pad: number) => {
      if (w <= pad * 2 || h <= pad * 2) return;
      if (o.x < pad) {
        o.x = pad;
        o.vx = Math.abs(o.vx) * 0.35;
      } else if (o.x > w - pad) {
        o.x = w - pad;
        o.vx = -Math.abs(o.vx) * 0.35;
      }
      if (o.y < pad) {
        o.y = pad;
        o.vy = Math.abs(o.vy) * 0.35;
      } else if (o.y > h - pad) {
        o.y = h - pad;
        o.vy = -Math.abs(o.vy) * 0.35;
      }
    };

    const startScene = (next: CritterScene, now: number, durMs: number) => {
      scene = next;
      sceneStart = now;
      sceneDurationMs = durMs;
      seed = makeProceduralSeed(Math.random);
      for (const o of orbs) {
        o.trail.length = 0;
      }
    };

    const drawOrb = (o: Orb, baseColor: string, alphaScale = 1) => {
      const depthScale = 0.84 + (o.z * 0.5 + 0.5) * 0.34;
      const r = 2.15 * depthScale;
      const coreAlpha = Math.max(0.25, Math.min(1, (0.68 + o.glow * 0.32) * alphaScale));

      // Layered concentric halos replace per-frame shadowBlur (identical luminous glow, zero Gaussian blur)
      ctx.fillStyle = baseColor;
      ctx.globalAlpha = coreAlpha * (0.11 + o.glow * 0.06);
      ctx.beginPath();
      ctx.arc(o.x, o.y, r * (2.8 + o.glow * 0.8), 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = coreAlpha * 0.28;
      ctx.beginPath();
      ctx.arc(o.x, o.y, r * 2.0, 0, Math.PI * 2);
      ctx.fill();

      // Main glowing sphere
      ctx.globalAlpha = coreAlpha;
      ctx.beginPath();
      ctx.arc(o.x, o.y, r, 0, Math.PI * 2);
      ctx.fill();

      // Specular bright inner pinpoint
      ctx.globalAlpha = coreAlpha * 0.85;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(o.x - r * 0.24, o.y - r * 0.24, r * 0.36, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    };

    const drawTrails = (color: string, alpha: number) => {
      if (alpha <= 0.02) return;
      ctx.save();
      ctx.lineCap = 'round';
      for (let i = 0; i < orbs.length; i++) {
        const tr = orbs[i].trail;
        if (tr.length < 3) continue;
        for (let k = 1; k < tr.length; k++) {
          const frac = k / tr.length;
          ctx.strokeStyle = color;
          ctx.globalAlpha = alpha * frac * frac * 0.42;
          ctx.lineWidth = 0.65 + frac * 1.45;
          ctx.beginPath();
          ctx.moveTo(tr[k - 1].x, tr[k - 1].y);
          ctx.lineTo(tr[k].x, tr[k].y);
          ctx.stroke();
        }
      }
      ctx.restore();
    };

    const drawSceneEffects = (t: number, ts: number, alpha: number, baseColor: string) => {
      if (alpha <= 0.02) return;
      ctx.save();

      if (scene === 'orbit' || scene === 'workSync') {
        // Subtle translucent orbital ellipses around the spider
        ctx.strokeStyle = baseColor;
        ctx.lineWidth = 0.65;
        const ringCount = scene === 'orbit' ? 3 : 1;
        for (let i = 0; i < ringCount; i++) {
          const planeTilt = scene === 'orbit' ? seed.tilt + (i - 1) * 0.48 : 0;
          const rx = scene === 'orbit' ? 16.5 + (i - 1) * 1.5 : 14.5 + Math.sin(t * 2.4) * 2.2;
          const ry = scene === 'orbit' ? 7.2 + Math.abs(seed.tilt) * 2.5 : 8.2;
          ctx.save();
          ctx.translate(sx, sy - (scene === 'orbit' ? 1 : 2));
          ctx.rotate(planeTilt);
          ctx.globalAlpha = alpha * (scene === 'workSync' ? 0.24 : 0.16);
          ctx.beginPath();
          ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }

      if (scene === 'constellation' || scene === 'workSync') {
        // Gossamer luminous filaments linking orbs & spider like a miniature neural star-web
        ctx.strokeStyle = baseColor;
        ctx.lineWidth = 0.7;
        for (let i = 0; i < 3; i++) {
          const a = orbs[i];
          const b = orbs[(i + 1) % 3];
          ctx.globalAlpha = alpha * (scene === 'constellation' ? 0.34 : 0.26);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();

          // Travelling luminous packet along each filament
          const u = ((ts * 0.75 * seed.speed + i * 0.33) % 1 + 1) % 1;
          const px = a.x + (b.x - a.x) * u;
          const py = a.y + (b.y - a.y) * u;
          ctx.globalAlpha = alpha * 0.72;
          ctx.fillStyle = '#e0f2fe';
          ctx.beginPath();
          ctx.arc(px, py, 1.05, 0, Math.PI * 2);
          ctx.fill();
        }
        // Subtle radial tether back to the spider core
        if (scene === 'constellation') {
          const cx = sx + applied.x;
          const cy = sy + applied.y;
          ctx.setLineDash([1.6, 2.2]);
          ctx.globalAlpha = alpha * 0.2;
          for (let i = 0; i < 3; i++) {
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(orbs[i].x, orbs[i].y);
            ctx.stroke();
          }
          ctx.setLineDash([]);
        }
      }

      if (scene === 'prism') {
        // Soft spider-to-orb laser beam refracting through all 3 orbs with spectral prism tints
        const cx = sx + applied.x;
        const cy = sy + applied.y - 1;
        const o0 = orbs[seed.lead];
        const o1 = orbs[(seed.lead + 1) % 3];
        const o2 = orbs[(seed.lead + 2) % 3];
        const beams: [{ x: number; y: number }, { x: number; y: number }, string][] = [
          [{ x: cx, y: cy }, o0, accent],
          [o0, o1, emerald],
          [o1, o2, '#a78bfa'],
          [o2, o0, '#38bdf8'],
        ];
        for (let b = 0; b < beams.length; b++) {
          const [p0, p1, col] = beams[b];
          const pulse = 0.55 + 0.45 * Math.sin(ts * 4.5 - b * 0.9);
          ctx.strokeStyle = col;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          // Soft outer bloom + crisp inner beam (replaces shadowBlur with identical visual glow)
          ctx.globalAlpha = alpha * 0.16 * pulse;
          ctx.lineWidth = b === 0 ? 3.2 : 2.6;
          ctx.stroke();
          ctx.globalAlpha = alpha * 0.48 * pulse;
          ctx.lineWidth = b === 0 ? 1.0 : 0.85;
          ctx.stroke();
        }
        // Expanding soft resonance ring around lead prism orb
        const ringU = (ts * 0.85) % 1;
        ctx.strokeStyle = accent;
        ctx.globalAlpha = alpha * (1 - ringU) * 0.42;
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.arc(o0.x, o0.y, 2.5 + ringU * 6.5, 0, Math.PI * 2);
        ctx.stroke();
      }

      if (scene === 'juggle' || scene === 'lissajous' || scene === 'firefly' || scene === 'workSync') {
        drawTrails(baseColor, alpha * (scene === 'workSync' ? 0.65 : 0.95));
      }

      ctx.restore();
    };

    // Maintenance hand-off: while the roaming spider has this box opened up for repairs, the box's own
    // spider steps out of sight and its orbs stand down so there are never two spiders in the box.
    let handedOff = false;
    let lastPoseTransform = '';
    const applyPose = (p: Pose) => {
      applied = { x: p.x, y: p.y };
      const nextTransform =
        p.x || p.y || p.rot || p.face !== 1
          ? `translate(${p.x.toFixed(2)}px, ${p.y.toFixed(2)}px) rotate(${p.rot.toFixed(1)}deg) scaleX(${p.face})`
          : '';
      if (nextTransform !== lastPoseTransform) {
        lastPoseTransform = nextTransform;
        mascot.style.transform = nextTransform;
      }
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
        raf = requestAnimationFrame(step);
      } else {
        sleepTimer = setTimeout(() => {
          sleepTimer = null;
          if (!disposed && !document.hidden && !raf) {
            raf = requestAnimationFrame(step);
          }
        }, delayMs);
      }
    };
    wakeRef.current = () => {
      if (disposed || document.hidden || motionOff()) return;
      if (sleepTimer !== null) {
        clearTimeout(sleepTimer);
        sleepTimer = null;
        if (!raf) {
          last = performance.now();
          raf = requestAnimationFrame(step);
        }
      }
    };

    const step = (now: number) => {
      raf = 0;
      if (disposed || document.hidden) return;
      const owner = (window as unknown as { __ottoMaintenanceBox?: Element | null }).__ottoMaintenanceBox;
      const away = !!owner && owner === canvas.offsetParent;
      if (away !== handedOff) {
        handedOff = away;
        mascot.style.transition = 'opacity 380ms ease, transform 380ms ease';
        mascot.style.opacity = away ? '0' : '';
        mascot.style.transform = away ? 'translateY(-6px) scale(0.8)' : '';
        lastPoseTransform = away ? 'translateY(-6px) scale(0.8)' : '';
        applied = { x: 0, y: 0 };
        if (away) ctx.clearRect(0, 0, canvas.width, canvas.height);
        else setTimeout(() => (mascot.style.transition = ''), 400);
      }
      if (away) {
        last = now;
        scheduleNext(120);
        return;
      }
      const calm = getCalmLevel();
      if (calmGate(now)) {
        scheduleNext(calm === 2 ? 110 : 28);
        return;
      }

      const dt = Math.min(0.12, Math.max(0.001, (now - last) / 1000));
      last = now;
      const t = now / 1000;
      if (geomDirty) {
        readGeom();
      }
      if (!spawned) {
        for (let i = 0; i < orbs.length; i++) {
          orbs[i].x = sx - 6 + i * 6;
          orbs[i].y = sy + half + 5;
        }
        spawned = true;
      }

      // Dev hooks for inspecting states/scenes: window.__ottoCritterState / window.__ottoCritterScene
      const st = ((window as unknown as { __ottoCritterState?: CritterState }).__ottoCritterState) || stateRef.current;
      const forced = (window as unknown as { __ottoCritterScene?: CritterScene }).__ottoCritterScene;

      if (forced && forced !== scene) {
        startScene(forced, now, 0);
        sceneState = st;
      } else if (!forced) {
        if (st !== sceneState) {
          sceneState = st;
          if (st === 'idle') {
            // Returning to idle (e.g. box emptied) ALWAYS enters calm `rest` first!
            startScene('rest', now, nextIdleRestDurationMs(Math.random, true));
          } else {
            startScene(baseSceneForState(st), now, 0);
          }
        } else if (st === 'idle' && sceneDurationMs > 0 && now - sceneStart >= sceneDurationMs) {
          if (scene === 'rest') {
            const nextShow = pickNextIdleScene(lastIdleShow, Math.random);
            lastIdleShow = nextShow;
            startScene(nextShow, now, nextIdleShowDurationMs(nextShow, Math.random));
          } else {
            startScene('rest', now, nextIdleRestDurationMs(Math.random, false));
          }
        }
      }

      const ts = (now - sceneStart) / 1000;
      const durSec = sceneDurationMs > 0 ? sceneDurationMs / 1000 : 0;
      const env = scene === 'rest' ? 0 : sceneFadeEnvelope(ts, durSec, 0.8, 0.95);
      const targetFx = scene === 'rest' || scene === 'perch' || scene === 'question' ? 0 : env;
      fxAlpha += (targetFx - fxAlpha) * Math.min(1, dt * 5.5);

      // Update orbs with critically damped spring physics so every transition glides organically
      const k = scene === 'rest' || scene === 'perch' ? 42 : 68;
      const damp = 2 * Math.sqrt(k) * 0.96;
      const baseColor =
        scene === 'embers' ? magma : scene === 'workSync' ? emerald : scene === 'question' ? '#fbbf24' : accent;

      for (let i = 0; i < orbs.length; i++) {
        const o = orbs[i];
        const tg = computeOrbTarget({ scene, i, t, ts, sx, sy, half, seed, env });
        inSmallSteps(dt, (h) => {
          o.vx += ((tg.x - o.x) * k - o.vx * damp) * h;
          o.vy += ((tg.y - o.y) * k - o.vy * damp) * h;
          o.x += o.vx * h;
          o.y += o.vy * h;
        });
        o.z += (tg.z - o.z) * Math.min(1, dt * 10);
        o.glow += (tg.glow - o.glow) * Math.min(1, dt * 8);
        clampInside(o, 3.5);

        if (fxAlpha > 0.05) {
          o.trail.push({ x: o.x, y: o.y });
          if (o.trail.length > TRAIL_LEN) o.trail.shift();
        } else if (o.trail.length > 0) {
          o.trail.shift();
        }

        // Delicate procedural motes (embers when thinking, stardust on firefly/constellation)
        if (scene === 'embers' && Math.random() < dt * 7 * env) {
          addMote(o.x, o.y, (Math.random() - 0.5) * 7, -10 - Math.random() * 14, magma, 0.65, 0.95);
        } else if (scene === 'firefly' && i === seed.lead && fxAlpha > 0.25 && Math.random() < dt * 10 * fxAlpha) {
          addMote(o.x, o.y, (Math.random() - 0.5) * 9, -4 - Math.random() * 7, accent, 0.55, 0.85);
        } else if (scene === 'constellation' && fxAlpha > 0.35 && Math.random() < dt * 3.5 * fxAlpha) {
          addMote(o.x, o.y, (Math.random() - 0.5) * 5, -3 - Math.random() * 5, '#e0f2fe', 0.75, 0.75);
        }
      }

      // Spider pose smoothly tracks the scene and fades gently back to neutral
      const leadDx = orbs[seed.lead].x - sx;
      const wantPose = computeSpiderPose({ scene, t, ts, seed, env, leadOrbDx: leadDx });
      const poseFollow = Math.min(1, dt * 7.5);
      pose.x += (wantPose.x - pose.x) * poseFollow;
      pose.y += (wantPose.y - pose.y) * poseFollow;
      pose.rot += (wantPose.rot - pose.rot) * poseFollow;
      pose.face = wantPose.face;
      applyPose(pose);

      // Step motes
      for (let i = motes.length - 1; i >= 0; i--) {
        const m = motes[i];
        m.life -= dt;
        if (m.life <= 0) {
          motes.splice(i, 1);
          continue;
        }
        m.x += m.vx * dt;
        m.y += m.vy * dt;
        m.vx *= Math.pow(0.96, dt * 60);
      }

      // Render
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      drawSceneEffects(t, ts, fxAlpha, baseColor);

      // Draw drifting stardust/ember motes
      for (let i = 0; i < motes.length; i++) {
        const m = motes[i];
        const a = Math.sin((m.life / m.max) * Math.PI) * 0.8;
        if (a <= 0.02) continue;
        ctx.fillStyle = m.color;
        ctx.globalAlpha = a;
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Sort orbs back-to-front by z so 3D orbits overlap cleanly
      const order = [0, 1, 2].sort((a, b) => orbs[a].z - orbs[b].z);
      for (let kIdx = 0; kIdx < order.length; kIdx++) {
        const idx = order[kIdx];
        const col =
          scene === 'prism' && fxAlpha > 0.25
            ? idx === seed.lead
              ? accent
              : idx === (seed.lead + 1) % 3
                ? emerald
                : '#a78bfa'
            : baseColor;
        drawOrb(orbs[idx], col, 1);
      }

      // During gentle calm `rest` (orbs oscillate <1px/s), pace via timer at ~28fps instead of spinning 60Hz VSync;
      // snap immediately to full 60fps whenever any scene, typing, thinking, working, or asking is active.
      const isCalmRest =
        scene === 'rest' &&
        st === 'idle' &&
        fxAlpha < 0.01 &&
        motes.length === 0 &&
        Math.abs(pose.x) < 0.08 &&
        Math.abs(pose.y) < 0.08 &&
        orbs.every((o) => Math.abs(o.vx) < 2 && Math.abs(o.vy) < 2 && o.trail.length === 0);
      scheduleNext(motionFrameDelayMs({ tier: isCalmRest ? 'idle' : 'lively', calmLevel: calm }));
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
      geomDirty = true;
      if (motionOff()) drawStatic();
    });
    ro.observe(canvas);
    ro.observe(mascot);
    const mo = new MutationObserver(() => {
      geomDirty = true;
      start();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-animations', 'class', 'style'] });

    const start = () => {
      cancelPending();
      if (motionOff()) {
        applyPose({ x: 0, y: 0, rot: 0, face: 1 });
        drawStatic();
        return;
      }
      last = performance.now();
      raf = requestAnimationFrame(step);
    };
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
      document.removeEventListener('visibilitychange', onVis);
      mascot.style.transform = '';
    };
  }, []);

  const mech: OmniMechState =
    mechState ?? (state === 'asking' ? 'asking' : state === 'thinking' ? 'thinking' : state === 'working' ? 'working' : 'idle');

  return (
    <>
      <span ref={mascotRef} className="inline-flex relative z-[11] will-change-transform">
        <MascotMark state={mech} size={size} animate />
      </span>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        data-otto-critter-canvas="true"
        data-otto-critter-state={state}
        className="absolute left-0 bottom-0 w-[112px] max-w-full pointer-events-none z-10"
        style={{ top: -CRITTER_HEADROOM, height: `calc(100% + ${CRITTER_HEADROOM}px)` }}
      />
    </>
  );
};
