import { createCalmGate, getCalmLevel } from '../lib/calm';
import { inSmallSteps, motionFrameDelayMs } from '../lib/motionStyle';
import React, { useEffect, useRef } from 'react';
import { shortRandomId } from '../../shared/randomId';
import type { SpiderEmotion } from '../../shared/types';

export type OmniMechState =
  | 'idle'
  | 'walking'
  | 'running'
  | 'thinking'
  | 'working'
  | 'asking'
  | 'sleeping'
  | 'grabbed'
  | 'flying'
  | 'fire'
  | 'desk';

export interface SpiderFootTarget {
  /** Local SVG coordinates relative to viewBox (center = 50, 56) */
  x: number;
  y: number;
  /** Which way the knee bends (default: the leg's own side, right for feet below the body). */
  bend?: -1 | 1;
}

export interface SpiderKinematics {
  speed: number;
  lookX: number;
  lookY: number;
  impact: number;
  angle: number;
}

export interface SpiderBraceState {
  /** 0..1 anticipatory brace as spider approaches a surface while falling/flying */
  anticipation: number;
  /** 0..1 spring-damped shock compression on touchdown / wall impact */
  impactShock: number;
  /** Direction toward approaching/impacted surface in spider-local SVG space (-1..1) */
  impactDirX: number;
  impactDirY: number;
  /** Smooth curious head-tilt angle in degrees (-14..+14) */
  curiousTilt: number;
  /** 0..1 curious inspection intensity (slow head tilt, optical focus, front-leg probe) */
  curiosity: number;
  /** -1 | 0 | 1 which front leg is gently probing/investigating a ledge or divider */
  probeSide: -1 | 0 | 1;
  /** 0..1 active web grapple pose (reaches front leg toward anchor & tucks rear legs!) */
  grappleActive?: number;
  /** Local SVG unit vector toward silk anchor while swinging/pulling */
  grappleDirX?: number;
  grappleDirY?: number;
  /** Live expressive android eye emotion */
  emotion?: SpiderEmotion;
  /** 0..1 compact armored sphere tuck (sleeping / tuck-roll / fast tumble) */
  ballTuck?: number;
  /** 0..1 anticipation squash crouch right before vaulting or launching a web */
  crouch?: number;
  /** 0..1 sliding titanium mandible aperture + emitter core charge-up */
  jawOpen?: number;
  /** 0..1 jumping-spider visor-wipe & front-leg grooming micro-animation */
  grooming?: number;
  /** 0..1 live metallic rim-light reflection intensity from nearby fire/breach/shield */
  rimGlow?: number;
  /** Rim-light hue ('cyan' for nanites/shield/holo, 'amber' for fire/molten breach) */
  rimColor?: 'cyan' | 'amber';
  /** 0..1 subtle holographic visor headlamp & targeting reticle intensity */
  scanCone?: number;
  /** 0..1 urgent forward-leaning sprint posture (e.g. hurrying through a closing divider breach!) */
  sprinting?: number;
  /** Feet-driven organic vertical suspension offset (SVG units) from 8 live planted feet */
  feetBobY?: number;
  /** Feet-driven terrain slope pitch/roll tilt (deg) from left vs right planted feet */
  feetSlopeTiltDeg?: number;
  /** Feet-driven lateral weight shift (SVG units) toward the active support polygon */
  feetWeightShiftX?: number;
}

interface OmniMechMascotProps {
  /** Visual & behavioral state of Otto's machined brushed-metal android-alien spider */
  state?: OmniMechState;
  /** Rendered pixel width/height (default 44) */
  size?: number;
  /** Disable frame animation (static avatars or reduced motion) */
  animate?: boolean;
  /** Real-time movement speed (px/sec) for fallback gait when terrain IK ref isn't passed */
  moveSpeed?: number;
  /** Direction spider is facing/looking (-1 left .. +1 right) */
  lookX?: number;
  /** Vertical look vector (-1 up .. +1 down) */
  lookY?: number;
  /** Brief squash impact (0..1) on wall/ledge bounce */
  bounceImpact?: number;
  /** Real-time procedural ragdoll / wall-climb rotation angle in degrees */
  bodyAngleDeg?: number;
  /** Optional 8-element real-time terrain-colliding foot target ref (local SVG space) */
  footTargetsRef?: React.MutableRefObject<SpiderFootTarget[] | null>;
  /** Optional live 60fps brace-for-impact, emotion & articulation ref */
  braceRef?: React.MutableRefObject<SpiderBraceState>;
  /** Optional live 60fps kinematics ref (avoids React state re-renders while moving) */
  kinematicsRef?: React.MutableRefObject<SpiderKinematics>;
  /** When true, only the painted spider body & 8 legs capture pointer events */
  tightHitbox?: boolean;
  className?: string;
}

interface LegSpec {
  side: -1 | 1;
  index: number; // 0 = front, 1 = mid-front, 2 = mid-back, 3 = rear
  hipX: number;
  hipY: number;
  restFootX: number;
  restFootY: number;
  femurLen: number;
  tibiaLen: number;
  phase: number;
  depth: 'back' | 'front';
}

// Wide, clean, ultra-readable 8-leg arachnid stance solved via 2-bone analytical IK
export const SPIDER_LEG_SPECS: LegSpec[] = [
  // Back 4 outer legs (wide sweeping stride)
  { side: -1, index: 3, hipX: 35, hipY: 46, restFootX: -12, restFootY: 88, femurLen: 34, tibiaLen: 42, phase: 0.0, depth: 'back' },
  { side: 1, index: 3, hipX: 65, hipY: 46, restFootX: 112, restFootY: 88, femurLen: 34, tibiaLen: 42, phase: Math.PI, depth: 'back' },
  { side: -1, index: 2, hipX: 34, hipY: 50, restFootX: 2, restFootY: 92, femurLen: 30, tibiaLen: 38, phase: Math.PI * 0.65, depth: 'back' },
  { side: 1, index: 2, hipX: 66, hipY: 50, restFootX: 98, restFootY: 92, femurLen: 30, tibiaLen: 38, phase: Math.PI * 1.65, depth: 'back' },
  // Front 4 precision manipulator spider legs
  { side: -1, index: 1, hipX: 36, hipY: 54, restFootX: 16, restFootY: 94, femurLen: 27, tibiaLen: 34, phase: Math.PI * 1.25, depth: 'front' },
  { side: 1, index: 1, hipX: 64, hipY: 54, restFootX: 84, restFootY: 94, femurLen: 27, tibiaLen: 34, phase: Math.PI * 0.25, depth: 'front' },
  { side: -1, index: 0, hipX: 40, hipY: 57, restFootX: 30, restFootY: 95, femurLen: 23, tibiaLen: 29, phase: Math.PI * 1.8, depth: 'front' },
  { side: 1, index: 0, hipX: 60, hipY: 57, restFootX: 70, restFootY: 95, femurLen: 23, tibiaLen: 29, phase: Math.PI * 0.8, depth: 'front' },
];

/** Exact Law-of-Cosines 2-Bone Analytical IK Solver */
function solveTwoBoneIK(
  hx: number,
  hy: number,
  fx: number,
  fy: number,
  L1: number,
  L2: number,
  side: -1 | 1
): { kx: number; ky: number; fx: number; fy: number } {
  let dx = fx - hx;
  let dy = fy - hy;
  let d = Math.hypot(dx, dy);
  const maxReach = (L1 + L2) * 0.985;
  const minReach = Math.abs(L1 - L2) + 3;
  if (d < 0.001) {
    dx = side;
    dy = 1;
    d = 1;
  }
  if (d > maxReach) {
    const scale = maxReach / d;
    dx *= scale;
    dy *= scale;
    fx = hx + dx;
    fy = hy + dy;
    d = maxReach;
  } else if (d < minReach) {
    const scale = minReach / d;
    dx *= scale;
    dy *= scale;
    fx = hx + dx;
    fy = hy + dy;
    d = minReach;
  }

  const cosA = Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)));
  const a = Math.acos(cosA);
  const baseAngle = Math.atan2(dy, dx);
  const kneeAngle = side === -1 ? baseAngle + a : baseAngle - a;
  return {
    kx: hx + Math.cos(kneeAngle) * L1,
    ky: hy + Math.sin(kneeAngle) * L1,
    fx,
    fy,
  };
}

/** Tapered machined titanium shin blade from knee to sharp magnetic grip tip (SVG string for static icons) */
function buildTaperedShin(kx: number, ky: number, fx: number, fy: number, halfWidth: number): string {
  const dx = fx - kx;
  const dy = fy - ky;
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * halfWidth;
  const ny = (dx / len) * halfWidth;
  const midX = kx + dx * 0.28;
  const midY = ky + dy * 0.28;
  return `${(kx + nx * 0.85).toFixed(1)},${(ky + ny * 0.85).toFixed(1)} ${(midX + nx).toFixed(1)},${(
    midY + ny
  ).toFixed(1)} ${fx.toFixed(1)},${fy.toFixed(1)} ${(midX - nx).toFixed(1)},${(midY - ny).toFixed(1)} ${(
    kx - nx * 0.85
  ).toFixed(1)},${(ky - ny * 0.85).toFixed(1)}`;
}

function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16) || 0;
  const g = parseInt(h.slice(2, 4), 16) || 229;
  const b = parseInt(h.slice(4, 6), 16) || 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

const OPTIC_PALETTE: Record<OmniMechState, { eye: string; ring: string }> = {
  idle: { eye: '#00E5FF', ring: '#7DF9FF' },
  walking: { eye: '#00E5FF', ring: '#7DF9FF' },
  running: { eye: '#38F2FF', ring: '#FFFFFF' },
  thinking: { eye: '#FF7A1A', ring: '#FFD166' },
  working: { eye: '#00F58A', ring: '#A7F3D0' },
  asking: { eye: '#FFD60A', ring: '#FFF3B0' },
  sleeping: { eye: '#38BDF8', ring: '#7DD3FC' },
  grabbed: { eye: '#22D3EE', ring: '#FFFFFF' },
  flying: { eye: '#38F2FF', ring: '#FEF08A' },
  fire: { eye: '#7DF9FF', ring: '#FFF6A3' },
  desk: { eye: '#00E5FF', ring: '#67F7FF' },
};

const RIM_INK = '#080C14';
const DEG_TO_RAD = Math.PI / 180;
/** Extra viewBox units around the 148x148 square so outstretched rotated legs/Zzzs never clip. */
const CANVAS_PAD_VB = 24;

interface MascotGradients {
  eyeColor: string;
  chromeBody: CanvasGradient;
  chromeLeg: CanvasGradient;
  darkSteelBody: CanvasGradient;
  darkSteelLeg: CanvasGradient;
  legMetal: CanvasGradient;
  visor: CanvasGradient;
  scanBeam: CanvasGradient;
  shadowGrad: CanvasGradient;
  eyeGlow: CanvasGradient;
}

function createMascotGradients(ctx: CanvasRenderingContext2D, eyeColor: string): MascotGradients {
  const chromeBody = ctx.createLinearGradient(31, 27, 69, 68);
  chromeBody.addColorStop(0, '#FFFFFF');
  chromeBody.addColorStop(0.22, '#E2E8F0');
  chromeBody.addColorStop(0.48, '#94A3B8');
  chromeBody.addColorStop(0.68, '#CBD5E1');
  chromeBody.addColorStop(0.88, '#475569');
  chromeBody.addColorStop(1, '#1E293B');

  const chromeLeg = ctx.createLinearGradient(15, 45, 85, 96);
  chromeLeg.addColorStop(0, '#FFFFFF');
  chromeLeg.addColorStop(0.22, '#E2E8F0');
  chromeLeg.addColorStop(0.48, '#94A3B8');
  chromeLeg.addColorStop(0.68, '#CBD5E1');
  chromeLeg.addColorStop(0.88, '#475569');
  chromeLeg.addColorStop(1, '#1E293B');

  const darkSteelBody = ctx.createLinearGradient(27, 56, 73, 68);
  darkSteelBody.addColorStop(0, '#94A3B8');
  darkSteelBody.addColorStop(0.45, '#475569');
  darkSteelBody.addColorStop(1, '#0F172A');

  const darkSteelLeg = ctx.createLinearGradient(-10, 46, 110, 94);
  darkSteelLeg.addColorStop(0, '#94A3B8');
  darkSteelLeg.addColorStop(0.45, '#475569');
  darkSteelLeg.addColorStop(1, '#0F172A');

  const legMetal = ctx.createLinearGradient(20, 48, 80, 95);
  legMetal.addColorStop(0, '#F1F5F9');
  legMetal.addColorStop(0.5, '#94A3B8');
  legMetal.addColorStop(1, '#334155');

  const visor = ctx.createLinearGradient(50, 34.5, 50, 56.5);
  visor.addColorStop(0, '#172033');
  visor.addColorStop(0.28, '#050810');
  visor.addColorStop(1, '#020408');

  const scanBeam = ctx.createLinearGradient(50, 48, 50, 88);
  scanBeam.addColorStop(0, 'rgba(0, 229, 255, 0.34)');
  scanBeam.addColorStop(0.65, 'rgba(0, 229, 255, 0.09)');
  scanBeam.addColorStop(1, 'rgba(0, 229, 255, 0)');

  const shadowGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  shadowGrad.addColorStop(0, 'rgba(0,0,0,0.72)');
  shadowGrad.addColorStop(0.55, 'rgba(0,0,0,0.34)');
  shadowGrad.addColorStop(1, 'rgba(0,0,0,0)');

  const eyeGlow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  eyeGlow.addColorStop(0, hexToRgba(eyeColor, 0.62));
  eyeGlow.addColorStop(0.55, hexToRgba(eyeColor, 0.22));
  eyeGlow.addColorStop(1, hexToRgba(eyeColor, 0));

  return {
    eyeColor,
    chromeBody,
    chromeLeg,
    darkSteelBody,
    darkSteelLeg,
    legMetal,
    visor,
    scanBeam,
    shadowGrad,
    eyeGlow,
  };
}

function traceHexChassis(ctx: CanvasRenderingContext2D): void {
  ctx.beginPath();
  ctx.moveTo(32, 27);
  ctx.lineTo(68, 27);
  ctx.lineTo(77, 41);
  ctx.lineTo(73, 60);
  ctx.lineTo(59, 68);
  ctx.lineTo(41, 68);
  ctx.lineTo(27, 60);
  ctx.lineTo(23, 41);
  ctx.closePath();
}

function traceVisor(ctx: CanvasRenderingContext2D): void {
  ctx.beginPath();
  ctx.moveTo(30, 37.5);
  ctx.quadraticCurveTo(50, 34.5, 70, 37.5);
  ctx.lineTo(67, 54.5);
  ctx.quadraticCurveTo(50, 56.5, 33, 54.5);
  ctx.closePath();
}

/**
 * OmniMechMascot — Brushed-Metal Android-Alien Spider Companion!
 *  - Pseudo-3D curved dome yaw, banking, dynamic brushed-chrome specular shifts & live cyan/amber rim lighting
 *  - Spring-damped secondary antennae inertia & anticipation/recoil chassis dynamics
 *  - Expressive morphing android optics (focused, startled, curious, happy ^ ^, smug, organic blinks & saccades)
 *  - Mechanical sliding titanium mandible aperture with glowing plasma core charge-up
 *  - Compact armored sphere tuck (sleeping / fast tumble / tuck-roll) & jumping-spider visor-wipe grooming
 *  - Subtle holographic visor headlamp scan cone & spawnable holographic mini-desk
 *
 * Performance note: animated instances render to a compact high-DPI 2D <canvas> (~0.01 MP) with zero
 * per-frame DOM/SVG mutations and zero software Gaussian filters; static icons (`animate={false}`) render
 * a lightweight zero-rAF SVG.
 */
export const OmniMechMascot: React.FC<OmniMechMascotProps> = React.memo(({
  state = 'idle',
  size = 44,
  animate = true,
  moveSpeed = 0,
  lookX = 0,
  lookY = 0,
  bounceImpact = 0,
  bodyAngleDeg = 0,
  footTargetsRef,
  braceRef,
  kinematicsRef,
  tightHitbox = false,
  className = '',
}) => {
  const uidRef = useRef(`om-mtl-${shortRandomId(4)}`);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const staticRepaintRef = useRef<(() => void) | null>(null);

  const stateRef = useRef(state);
  const speedRef = useRef(moveSpeed);
  const lookXRef = useRef(lookX);
  const lookYRef = useRef(lookY);
  const bounceRef = useRef(bounceImpact);
  const angleRef = useRef(bodyAngleDeg);
  const sizeRef = useRef(size);

  stateRef.current = state;
  speedRef.current = moveSpeed;
  lookXRef.current = lookX;
  lookYRef.current = lookY;
  bounceRef.current = bounceImpact;
  angleRef.current = bodyAngleDeg;
  sizeRef.current = size;

  const opt = OPTIC_PALETTE[state];
  const uid = uidRef.current;

  useEffect(() => {
    if (!animate) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let sleepTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    const startMs = performance.now();
    let prevMs = startMs;

    // Smooth internal secondary-motion spring & yaw states (zero React re-renders!)
    let smoothYaw = 0;
    let prevBodyRot = 0;
    let leftFinPos = 0;
    let leftFinVel = 0;
    let rightFinPos = 0;
    let rightFinVel = 0;
    let smoothJaw = 0;
    let smoothTuck = 0;
    let saccadeX = 0;
    let saccadeY = 0;
    let nextSaccadeAt = 0.8;

    // Reusable per-leg solved buffers (zero per-frame array allocations)
    const legHx = new Float32Array(SPIDER_LEG_SPECS.length);
    const legHy = new Float32Array(SPIDER_LEG_SPECS.length);
    const legKx = new Float32Array(SPIDER_LEG_SPECS.length);
    const legKy = new Float32Array(SPIDER_LEG_SPECS.length);
    const legFx = new Float32Array(SPIDER_LEG_SPECS.length);
    const legFy = new Float32Array(SPIDER_LEG_SPECS.length);

    let sizedW = 0;
    let sizedH = 0;
    let sizedDpr = 0;
    let padCss = 0;
    let vbScale = 1;
    let grads: MascotGradients | null = null;

    const ensureCanvasSize = () => {
      const sz = sizeRef.current;
      // Supersample at >=2x so thin 1px titanium legs & eye glints stay razor-sharp even on 100% DPI screens (~0.014 MP).
      const dpr = Math.max(2, Math.min(3, window.devicePixelRatio || 1));
      vbScale = sz / 148;
      padCss = Math.ceil(CANVAS_PAD_VB * vbScale);
      const cssW = sz + padCss * 2;
      const cssH = sz + padCss * 2;
      const pxW = Math.max(1, Math.round(cssW * dpr));
      const pxH = Math.max(1, Math.round(cssH * dpr));
      if (pxW !== sizedW || pxH !== sizedH || dpr !== sizedDpr) {
        canvas.width = pxW;
        canvas.height = pxH;
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;
        canvas.style.left = `${-padCss}px`;
        canvas.style.top = `${-padCss}px`;
        sizedW = pxW;
        sizedH = pxH;
        sizedDpr = dpr;
      }
    };

    const drawLegLayer = (depth: 'back' | 'front', g: MascotGradients, eyeColor: string) => {
      const isFront = depth === 'front';
      const femurW = isFront ? 4.4 : 3.4;
      const bladeHalfW = isFront ? 2.5 : 1.9;
      const jointR = isFront ? 2.6 : 2.1;

      ctx.save();
      if (!isFront) ctx.globalAlpha = 0.82;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      for (let i = 0; i < SPIDER_LEG_SPECS.length; i++) {
        const leg = SPIDER_LEG_SPECS[i];
        if (leg.depth !== depth) continue;
        const hx = legHx[i];
        const hy = legHy[i];
        const kx = legKx[i];
        const ky = legKy[i];
        const fx = legFx[i];
        const fy = legFy[i];

        // Femur strut
        ctx.beginPath();
        ctx.moveTo(hx, hy);
        ctx.lineTo(kx, ky);
        ctx.strokeStyle = isFront ? g.legMetal : '#475569';
        ctx.lineWidth = femurW;
        ctx.stroke();

        // Brushed specular highlight along femur
        ctx.beginPath();
        ctx.moveTo(hx, hy - 0.8);
        ctx.lineTo(kx, ky - 0.8);
        ctx.strokeStyle = 'rgba(255,255,255,0.62)';
        ctx.lineWidth = 0.9;
        ctx.stroke();

        // Tapered titanium shin blade
        const dx = fx - kx;
        const dy = fy - ky;
        const len = Math.hypot(dx, dy) || 1;
        const nx = (-dy / len) * bladeHalfW;
        const ny = (dx / len) * bladeHalfW;
        const midX = kx + dx * 0.28;
        const midY = ky + dy * 0.28;
        ctx.beginPath();
        ctx.moveTo(kx + nx * 0.85, ky + ny * 0.85);
        ctx.lineTo(midX + nx, midY + ny);
        ctx.lineTo(fx, fy);
        ctx.lineTo(midX - nx, midY - ny);
        ctx.lineTo(kx - nx * 0.85, ky - ny * 0.85);
        ctx.closePath();
        ctx.fillStyle = isFront ? g.chromeLeg : g.darkSteelLeg;
        ctx.fill();
        ctx.strokeStyle = RIM_INK;
        ctx.lineWidth = 1.2;
        ctx.stroke();

        // Luminous titanium knee joint
        ctx.beginPath();
        ctx.arc(kx, ky, jointR, 0, Math.PI * 2);
        ctx.fillStyle = eyeColor;
        ctx.fill();
        ctx.strokeStyle = RIM_INK;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
      ctx.restore();
    };

    const drawSingleEye = (
      cx: number,
      cy: number,
      scale: number,
      pupilR: number,
      g: MascotGradients,
      eyeColor: string
    ) => {
      ctx.save();
      if (Math.abs(scale - 1) > 0.005) {
        ctx.translate(cx, cy);
        ctx.scale(scale, scale);
        ctx.translate(-cx, -cy);
      }

      // Soft radial optical glow halo (matches SVG radialGradient with zero Gaussian blur cost)
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(8.6, 7.2);
      ctx.fillStyle = g.eyeGlow;
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Optical lens ring
      ctx.beginPath();
      ctx.ellipse(cx, cy, 5.2, 4.4, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0,229,255,0.22)';
      ctx.fill();
      ctx.strokeStyle = eyeColor;
      ctx.lineWidth = 1.7;
      ctx.stroke();

      // Pupil
      ctx.beginPath();
      ctx.arc(cx, cy, pupilR, 0, Math.PI * 2);
      ctx.fillStyle = eyeColor;
      ctx.fill();

      // Crisp specular glint
      ctx.beginPath();
      ctx.arc(cx - 1.2, cy - 1.3, 0.9, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();

      ctx.restore();
    };

    const calmGate = createCalmGate();

    const renderFrame = (now: number, isStaticSnap: boolean) => {
      ensureCanvasSize();
      const curState = stateRef.current;
      const pal = OPTIC_PALETTE[curState];
      if (!grads || grads.eyeColor !== pal.eye) {
        grads = createMascotGradients(ctx, pal.eye);
      }

      const dt = isStaticSnap ? 0.016 : Math.min(0.11, Math.max(0.004, (now - prevMs) / 1000));
      prevMs = now;
      const elapsed = isStaticSnap ? 0 : (now - startMs) / 1000;

      const kin = kinematicsRef?.current;
      const spd = kin ? kin.speed : speedRef.current;
      const impact = kin ? kin.impact : bounceRef.current;
      const lx = kin ? kin.lookX : lookXRef.current;
      const ly = kin ? kin.lookY : lookYRef.current;
      const extFeet = footTargetsRef?.current || null;
      const brace = braceRef?.current;

      const anticipation = brace ? brace.anticipation : 0;
      const shock = brace ? Math.max(impact, brace.impactShock) : impact;
      const impX = brace ? brace.impactDirX : 0;
      const impY = brace ? brace.impactDirY : 1;
      const curiousTilt = brace ? brace.curiousTilt : 0;
      const curiosity = brace ? brace.curiosity : 0;
      const probeSide = brace ? brace.probeSide : 0;
      const grappleActive = brace?.grappleActive || 0;
      const grappleDirX = brace?.grappleDirX || 0;
      const grappleDirY = brace?.grappleDirY || -1;
      const crouch = brace?.crouch || 0;
      const grooming = brace?.grooming || 0;
      const rimGlow = brace?.rimGlow || (curState === 'fire' ? 0.92 : 0);
      const rimColor = brace?.rimColor || (curState === 'fire' ? 'amber' : 'cyan');
      const scanCone = brace?.scanCone || 0;
      const sprinting = brace?.sprinting || (curState === 'running' ? 0.85 : 0);

      const emotion: SpiderEmotion =
        brace?.emotion && brace.emotion !== 'normal'
          ? brace.emotion
          : curState === 'sleeping'
            ? 'sleepy'
            : curState === 'grabbed'
              ? 'startled'
              : curState === 'fire' || curState === 'working' || sprinting > 0.5
                ? 'focused'
                : curiosity > 0.35 || curState === 'thinking' || curState === 'asking'
                  ? 'curious'
                  : 'normal';

      const targetYaw = Math.max(-1, Math.min(1, lx));
      smoothYaw += (targetYaw - smoothYaw) * Math.min(1, dt * 11);

      const rawTuck =
        brace?.ballTuck !== undefined
          ? brace.ballTuck
          : curState === 'sleeping'
            ? 0.72
            : 0;
      const targetTuck = rawTuck * (1 - Math.min(1, anticipation * 1.4));
      smoothTuck += (targetTuck - smoothTuck) * Math.min(1, dt * 10);

      const targetJaw =
        brace?.jawOpen !== undefined
          ? Math.max(brace.jawOpen, curState === 'fire' ? 1 : 0)
          : curState === 'fire'
            ? 1
            : grappleActive > 0.2
              ? 0.55
              : 0;
      smoothJaw += (targetJaw - smoothJaw) * Math.min(1, dt * 16);

      if (!isStaticSnap && elapsed >= nextSaccadeAt) {
        nextSaccadeAt = elapsed + 0.55 + Math.random() * 1.65;
        if (curState === 'idle' || curState === 'working' || curState === 'thinking' || curState === 'desk') {
          saccadeX = (Math.random() - 0.5) * 3.2;
          saccadeY = (Math.random() - 0.5) * 1.6;
        } else {
          saccadeX = 0;
          saccadeY = 0;
        }
      }

      let bodyX = 0;
      let bodyY = 0;
      let bodyRot = 0;
      let eyeX = smoothYaw * 3.4 + saccadeX * 0.45;
      let eyeY = ly * 2.0 + saccadeY * 0.45;
      let eyeScaleX = 1;
      let eyeScaleY = 1;
      let scaleX = 1;
      let scaleY = 1;
      let finTargetL = Math.sin(elapsed * 1.8) * 2.6;
      let finTargetR = -finTargetL;

      if (curState === 'sleeping') {
        bodyY = 18 + Math.sin(elapsed * 1.25) * 1.1;
        bodyRot = -2 + Math.sin(elapsed * 1.25) * 0.9;
        finTargetL = -18;
        finTargetR = 18;
      } else if (curState === 'desk') {
        bodyY = 4 + Math.sin(elapsed * 3.6) * 1.0;
        bodyRot = Math.sin(elapsed * 1.8) * 2.0;
        eyeX = Math.sin(elapsed * 4.5) * 3.2 + saccadeX * 0.4;
        eyeY = 2.6 + Math.sin(elapsed * 6.5) * 0.5;
        finTargetL = Math.sin(elapsed * 5.2) * 4.5;
        finTargetR = -finTargetL;
      } else if (curState === 'fire') {
        bodyY = 2.2 + Math.sin(elapsed * 28) * 1.1;
        bodyX = -lx * 3.2 + Math.cos(elapsed * 32) * 0.75;
        bodyRot = -lx * 7.5 + Math.sin(elapsed * 24) * 1.9;
        finTargetL = -20 + Math.sin(elapsed * 24) * 4;
        finTargetR = 20 - Math.sin(elapsed * 24) * 4;
      } else if (curState === 'grabbed') {
        bodyY = -2 + Math.sin(elapsed * 9.5) * 1.2;
        bodyRot = Math.sin(elapsed * 7.2) * 7.0;
        eyeX = Math.sin(elapsed * 6.0) * 3.0;
        eyeY = 1.6;
        finTargetL = 12 + Math.sin(elapsed * 15) * 10;
        finTargetR = -12 - Math.sin(elapsed * 15) * 10;
      } else if (curState === 'flying') {
        bodyY = -1;
        bodyRot = extFeet ? 0 : Math.sin(elapsed * 10) * 5.2;
        finTargetL = -16;
        finTargetR = 16;
      } else if (curState === 'walking' || curState === 'running') {
        const fast = curState === 'running' || spd > 130 || sprinting > 0.4;
        const freq = fast ? 12.5 : 5.4;
        bodyY = (fast ? 3.5 * Math.max(0.5, sprinting) : 0) + Math.sin(elapsed * freq) * (fast ? 1.9 : 1.05);
        bodyX = fast ? smoothYaw * 2.4 : 0;
        bodyRot = smoothYaw * (fast ? 9.5 : 3.2) + curiousTilt * 0.35 + Math.sin(elapsed * freq * 0.5) * 1.3;
        finTargetL = (fast ? -12 : 0) + Math.sin(elapsed * freq) * (fast ? 7 : 3.4);
        finTargetR = (fast ? 12 : 0) - Math.sin(elapsed * freq) * (fast ? 7 : 3.4);
        if (elapsed % 6.2 > 6.06) eyeScaleY = 0.1;
      } else if (curState === 'thinking') {
        bodyY = -3 + Math.sin(elapsed * 3.0) * 1.8;
        bodyRot = Math.sin(elapsed * 1.7) * 5.5 + curiousTilt * 0.5;
        eyeX = Math.sin(elapsed * 3.2) * 3.8 + saccadeX * 0.5;
        eyeY = -1.0 + Math.cos(elapsed * 2.1) * 1.0;
      } else if (curState === 'working') {
        bodyY = 1 + Math.sin(elapsed * 8.5) * 1.3;
        bodyRot = Math.sin(elapsed * 4.2) * 2.6;
        eyeX = Math.sin(elapsed * 5.2) * 3.0 + saccadeX * 0.5;
        eyeY = 1.2;
      } else {
        const breath = Math.sin(elapsed * 1.85);
        bodyY = breath * 1.35 + curiosity * 1.2;
        bodyRot = curiousTilt + Math.sin(elapsed * 0.95) * 1.6 + smoothYaw * 2.8;
        finTargetL = Math.sin(elapsed * 1.5) * 2.6 + curiousTilt * 0.5;
        finTargetR = -Math.sin(elapsed * 1.5) * 2.6 + curiousTilt * 0.5;
        if (Math.abs(lx) < 0.08 && Math.abs(ly) < 0.08) {
          eyeX = Math.sin(elapsed * 0.75) * 2.8 + saccadeX * 0.7;
          eyeY = Math.cos(elapsed * 1.1) * 0.9 + saccadeY * 0.6;
        }
        const blink = elapsed % 5.6;
        if ((blink > 5.32 && blink < 5.42) || (blink > 5.48 && blink < 5.56)) {
          eyeScaleY = 0.07;
        }
      }

      if (curState !== 'grabbed' && curState !== 'flying' && curState !== 'sleeping') {
        bodyY += brace?.feetBobY ?? 0;
        bodyRot += brace?.feetSlopeTiltDeg ?? 0;
        bodyX += brace?.feetWeightShiftX ?? 0;
      }

      if (crouch > 0.02) {
        bodyY += crouch * 9.5;
        scaleX *= 1 + crouch * 0.18;
        scaleY *= 1 - crouch * 0.18;
        finTargetL -= crouch * 14;
        finTargetR += crouch * 14;
      }

      if (grooming > 0.1) {
        bodyRot += Math.sin(elapsed * 11) * 4.5 * grooming;
        bodyY += 1.5 * grooming;
      }

      if (anticipation > 0.02 && curState !== 'grabbed' && curState !== 'sleeping') {
        bodyX -= impX * anticipation * 4.8;
        bodyY -= impY * anticipation * 5.2;
        bodyRot += impX * anticipation * 13;
        finTargetL = -16 - anticipation * 14;
        finTargetR = 16 + anticipation * 14;
        eyeX = impX * 4.2;
        eyeY = impY * 2.5;
        eyeScaleX = 1 + anticipation * 0.14;
        eyeScaleY = Math.min(eyeScaleY, 1 - anticipation * 0.56);
      }

      if (shock > 0.02) {
        bodyX += impX * shock * 5.2;
        bodyY += impY * shock * 12.5;
        scaleX *= 1 + shock * 0.24;
        scaleY *= 1 - shock * 0.22;
        finTargetL = -18 - shock * 14;
        finTargetR = 18 + shock * 14;
        eyeScaleX = 1 + shock * 0.18;
        eyeScaleY = Math.min(eyeScaleY, Math.max(0.12, 1 - shock * 0.85));
        eyeX = impX * 3.2;
        eyeY = impY * 2.0;
      }

      // Secondary spring-damped antennae inertia
      const rotAccel = (bodyRot - prevBodyRot) / Math.max(0.008, dt);
      prevBodyRot = bodyRot;
      const inertiaKick = Math.max(-22, Math.min(22, -rotAccel * 0.14));
      inSmallSteps(dt, (h) => {
        leftFinVel += ((finTargetL + inertiaKick - leftFinPos) * 165 - leftFinVel * 14) * h;
        leftFinPos += leftFinVel * h;
        rightFinVel += ((finTargetR + inertiaKick - rightFinPos) * 165 - rightFinVel * 14) * h;
        rightFinPos += rightFinVel * h;
      });

      const extAngle = (kin ? kin.angle : angleRef.current) || 0;
      const faceShiftX = smoothYaw * 4.4;
      const faceScaleX = 1 - Math.abs(smoothYaw) * 0.085;

      // Solve 2-bone IK for all 8 titanium legs into flat typed buffers
      const walkSpeed =
        curState === 'grabbed'
          ? 20
          : curState === 'running' || sprinting > 0.4
            ? 16
            : curState === 'working'
              ? 12
              : curState === 'walking'
                ? Math.max(8, Math.min(15, spd * 0.075))
                : 3.4;

      for (let i = 0; i < SPIDER_LEG_SPECS.length; i++) {
        const leg = SPIDER_LEG_SPECS[i];
        const parallaxX = leg.depth === 'front' ? smoothYaw * 2.2 : -smoothYaw * 1.8;
        const hx = leg.hipX + bodyX + parallaxX;
        const hy = leg.hipY + bodyY;
        let targetFx = leg.restFootX;
        let targetFy = leg.restFootY;

        if (curState === 'desk' && (leg.index === 0 || leg.index === 1)) {
          const keyTap = Math.max(0, Math.sin(elapsed * 18 + leg.phase * 2.5)) * 5.0;
          targetFx = leg.index === 0 ? 50 + leg.side * 9 : 50 + leg.side * 16;
          targetFy = 82 - keyTap;
        } else if (smoothTuck > 0.25 && curState !== 'grabbed') {
          const tuckAng = (leg.side === -1 ? Math.PI : 0) + (leg.index - 1.5) * 0.34 * -leg.side;
          const tuckR = 24 - leg.index * 1.4;
          const tuckedX = 50 + bodyX + Math.cos(tuckAng) * tuckR;
          const tuckedY = 56 + bodyY + Math.sin(tuckAng) * (tuckR * 0.85) + 12;
          const baseFx = extFeet && extFeet[i] ? extFeet[i].x : leg.restFootX;
          const baseFy = extFeet && extFeet[i] ? extFeet[i].y : leg.restFootY;
          targetFx = baseFx + (tuckedX - baseFx) * smoothTuck;
          targetFy = baseFy + (tuckedY - baseFy) * smoothTuck;
        } else if (curState === 'grabbed') {
          targetFx = leg.hipX + leg.side * 22 + Math.sin(elapsed * 14 + leg.phase) * 7.5;
          targetFy = leg.hipY + 38 + Math.cos(elapsed * 12 + leg.phase) * 4.5;
        } else if (curState === 'flying' && !extFeet) {
          if (grappleActive > 0.1) {
            const leadSide: -1 | 1 = grappleDirX >= 0 ? 1 : -1;
            if (leg.index === 0 && leg.side === leadSide) {
              targetFx = leg.hipX + grappleDirX * 42;
              targetFy = leg.hipY + grappleDirY * 42;
            } else {
              targetFx = leg.hipX + leg.side * 18 - grappleDirX * 10 + Math.sin(elapsed * 10 + leg.phase) * 3;
              targetFy = leg.hipY + 26 - grappleDirY * 6 + Math.cos(elapsed * 9 + leg.phase) * 3;
            }
          } else if (anticipation > 0.05) {
            const reach = 24 + anticipation * 18;
            const splay = 1 + anticipation * 0.28;
            targetFx =
              leg.hipX +
              (leg.restFootX - leg.hipX) * splay * (1 - Math.abs(impX) * 0.35) +
              impX * reach;
            targetFy =
              leg.hipY +
              (leg.restFootY - leg.hipY) * (0.7 + anticipation * 0.3) +
              impY * (anticipation * 14);
          } else {
            targetFx = leg.hipX + leg.side * 22 - lx * 9 + Math.sin(elapsed * 12 + leg.phase) * 4;
            targetFy = leg.hipY + 26 - ly * 7 + Math.cos(elapsed * 10 + leg.phase) * 4;
          }
        } else if (extFeet && extFeet[i]) {
          targetFx = extFeet[i].x;
          targetFy = extFeet[i].y;

          if (grooming > 0.1 && leg.index === 0) {
            const wipe = Math.sin(elapsed * 12 + (leg.side === 1 ? Math.PI : 0));
            const groomX = 50 + leg.side * (8 + wipe * 3.8) + faceShiftX;
            const groomY = 47 + bodyY + Math.cos(elapsed * 12) * 3.2;
            targetFx = targetFx + (groomX - targetFx) * grooming;
            targetFy = targetFy + (groomY - targetFy) * grooming;
          } else if (curiosity > 0.3 && probeSide !== 0 && leg.index === 0 && leg.side === probeSide) {
            const probeWave = Math.sin(elapsed * 3.8);
            targetFx += probeSide * (7 + probeWave * 4.5);
            targetFy -= 10 + Math.max(0, probeWave) * 7;
          }
        } else if (!isStaticSnap) {
          const dirSign = lx < -0.15 ? -1 : 1;
          const ang = elapsed * walkSpeed * dirSign + leg.phase;
          const stride = curState === 'idle' ? 2.2 : 8.5;
          const lift = curState === 'idle' ? 1.6 : 7.5;
          targetFx = leg.restFootX + Math.cos(ang) * stride * leg.side;
          targetFy = leg.restFootY - Math.max(0, Math.sin(ang)) * lift;
        }

        const bend = extFeet?.[i]?.bend ?? leg.side;
        const solved = solveTwoBoneIK(hx, hy, targetFx, targetFy, leg.femurLen, leg.tibiaLen, bend);
        legHx[i] = hx;
        legHy[i] = hy;
        legKx[i] = solved.kx;
        legKy[i] = solved.ky;
        legFx[i] = solved.fx;
        legFy[i] = solved.fy;
      }

      // ---- BEGIN HIGH-DPI CANVAS 2D RENDER (exact viewBox="-24 -12 148 122" mapping) ----
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, sizedW, sizedH);
      ctx.setTransform(sizedDpr, 0, 0, sizedDpr, 0, 0);
      ctx.translate(padCss, padCss);
      ctx.scale(vbScale, vbScale);
      ctx.translate(24, 25);

      // Root group transform
      ctx.save();
      ctx.translate(50, 56);
      if (extAngle !== 0) ctx.rotate(extAngle * DEG_TO_RAD);
      if (scaleX !== 1 || scaleY !== 1) ctx.scale(scaleX, scaleY);
      ctx.translate(-50, -56);

      // 1. Soft radial ground shadow
      const lift = curState === 'grabbed' || curState === 'flying' ? 0 : Math.max(0.42, 1 + bodyY / 42);
      const shadowAlpha = 0.34 * lift;
      if (shadowAlpha > 0.01) {
        const shadowRx = 40 * lift * (1 - smoothTuck * 0.38);
        ctx.save();
        ctx.globalAlpha = shadowAlpha;
        ctx.translate(50, 95);
        ctx.scale(shadowRx, 6.5);
        ctx.fillStyle = grads.shadowGrad;
        ctx.beginPath();
        ctx.arc(0, 0, 1, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 2. Holographic visor headlamp / radar scan cone
      const coneOp = Math.max(0, Math.min(1, scanCone));
      if (coneOp >= 0.01) {
        const coneAngle = Math.atan2(ly || 0.2, lx || 0.01) * (180 / Math.PI) - 90;
        const clampedCone = Math.max(-55, Math.min(55, smoothYaw * 42 + coneAngle * 0.15));
        ctx.save();
        ctx.globalAlpha = coneOp;
        ctx.translate(50, 46);
        ctx.rotate(clampedCone * DEG_TO_RAD);
        ctx.translate(-50, -46);
        ctx.beginPath();
        ctx.moveTo(43, 48);
        ctx.lineTo(57, 48);
        ctx.lineTo(72, 88);
        ctx.lineTo(28, 88);
        ctx.closePath();
        ctx.fillStyle = grads.scanBeam;
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(35, 74);
        ctx.quadraticCurveTo(50, 80, 65, 74);
        ctx.strokeStyle = 'rgba(103, 247, 255, 0.34)';
        ctx.lineWidth = 0.75;
        ctx.setLineDash([2.5, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }

      // 3. Back 4 wide-stance titanium IK legs
      drawLegLayer('back', grads, pal.eye);

      // 4. Machined Brushed-Titanium Android-Alien Carapace
      ctx.save();
      ctx.translate(bodyX, bodyY);
      ctx.translate(50, 48);
      if (bodyRot !== 0) ctx.rotate(bodyRot * DEG_TO_RAD);
      ctx.translate(-50, -48);

      // 4a. Spring-damped swept-back titanium sensor fins
      const fScaleL = 1 - Math.max(0, smoothYaw) * 0.16;
      ctx.save();
      ctx.translate(smoothYaw * 1.4, 0);
      ctx.translate(36, 30);
      ctx.rotate(leftFinPos * DEG_TO_RAD);
      ctx.translate(-36, -30);
      ctx.scale(fScaleL, 1);
      ctx.beginPath();
      ctx.moveTo(38, 30);
      ctx.lineTo(23, 13);
      ctx.lineTo(33, 23);
      ctx.lineTo(43, 27);
      ctx.closePath();
      ctx.fillStyle = grads.chromeBody;
      ctx.fill();
      ctx.strokeStyle = RIM_INK;
      ctx.lineWidth = 1.6;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();

      const fScaleR = 1 - Math.max(0, -smoothYaw) * 0.16;
      ctx.save();
      ctx.translate(smoothYaw * 1.4, 0);
      ctx.translate(64, 30);
      ctx.rotate(rightFinPos * DEG_TO_RAD);
      ctx.translate(-64, -30);
      ctx.scale(fScaleR, 1);
      ctx.beginPath();
      ctx.moveTo(62, 30);
      ctx.lineTo(77, 13);
      ctx.lineTo(67, 23);
      ctx.lineTo(57, 27);
      ctx.closePath();
      ctx.fillStyle = grads.chromeBody;
      ctx.fill();
      ctx.strokeStyle = RIM_INK;
      ctx.lineWidth = 1.6;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();

      // 4b. Sculpted Hex-Dome Metallic Chassis
      traceHexChassis(ctx);
      ctx.fillStyle = grads.chromeBody;
      ctx.fill();
      ctx.strokeStyle = RIM_INK;
      ctx.lineWidth = 2.0;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // 4c. Dynamic Environmental Rim-Light Highlight
      const glowAmt = Math.max(0, Math.min(1, rimGlow));
      if (glowAmt > 0.01) {
        ctx.save();
        ctx.globalAlpha = glowAmt * 0.65;
        traceHexChassis(ctx);
        ctx.strokeStyle = rimColor === 'amber' ? '#FF9E3D' : '#5CEEFF';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }

      // 4d. Gunmetal Armored Side & Chin Plates
      ctx.save();
      ctx.globalAlpha = 0.88;
      ctx.beginPath();
      ctx.moveTo(27, 60);
      ctx.lineTo(41, 68);
      ctx.lineTo(59, 68);
      ctx.lineTo(73, 60);
      ctx.lineTo(68, 56);
      ctx.lineTo(32, 56);
      ctx.closePath();
      ctx.fillStyle = grads.darkSteelBody;
      ctx.fill();
      ctx.restore();

      // 4e. Dynamic Shifted Chrome Top Bevel Reflection
      const specShift = Math.max(-6, Math.min(6, -smoothYaw * 3.8 + Math.sin(extAngle * DEG_TO_RAD) * 3.2));
      ctx.save();
      ctx.translate(specShift, 0);
      ctx.beginPath();
      ctx.moveTo(35, 29);
      ctx.lineTo(65, 29);
      ctx.lineTo(62, 32.5);
      ctx.lineTo(38, 32.5);
      ctx.closePath();
      ctx.fillStyle = 'rgba(255,255,255,0.86)';
      ctx.fill();
      ctx.restore();

      // 4f. Fine Machined Panel Micro-Seams
      ctx.beginPath();
      ctx.moveTo(26, 42);
      ctx.lineTo(32, 43);
      ctx.moveTo(74, 42);
      ctx.lineTo(68, 43);
      ctx.moveTo(43, 28);
      ctx.lineTo(45, 34);
      ctx.moveTo(57, 28);
      ctx.lineTo(55, 34);
      ctx.strokeStyle = 'rgba(15,23,42,0.55)';
      ctx.lineWidth = 1.1;
      ctx.lineCap = 'round';
      ctx.stroke();

      // 4g. Pseudo-3D Yaw-Shifted Curved Visor, Morphing Optics & Sliding Mandible Aperture
      ctx.save();
      ctx.translate(faceShiftX, 0);
      ctx.translate(50, 48);
      ctx.scale(faceScaleX, 1);
      ctx.translate(-50, -48);

      // Curved Glossy Obsidian Visor
      traceVisor(ctx);
      ctx.fillStyle = grads.visor;
      ctx.fill();
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 1.1;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Top visor glass highlight
      ctx.beginPath();
      ctx.moveTo(33, 39.5);
      ctx.quadraticCurveTo(50, 37, 66, 39.5);
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1.1;
      ctx.lineCap = 'round';
      ctx.stroke();

      // Expressive Morphing Android Optics (clipped inside curved visor)
      ctx.save();
      traceVisor(ctx);
      ctx.clip();

      ctx.translate(eyeX * 0.72, eyeY);
      ctx.translate(50, 46);
      ctx.scale(eyeScaleX, eyeScaleY);
      ctx.translate(-50, -46);

      let lScale = 1;
      let rScale = 1;
      let pupilR = 2.2;
      let lTopY = 36.2;
      let rTopY = 36.2;
      let lTopRot = 0;
      let rTopRot = 0;
      let lBotY = 56.5;
      let rBotY = 56.5;

      if (emotion === 'startled') {
        lScale = 1.22;
        rScale = 1.22;
        pupilR = 1.25;
      } else if (emotion === 'focused') {
        lScale = 1.04;
        rScale = 1.04;
        pupilR = 2.0;
        lTopY = 40.3;
        rTopY = 40.3;
        lTopRot = 14;
        rTopRot = -14;
      } else if (emotion === 'curious') {
        const dir = curiousTilt >= 0 ? 1 : -1;
        lScale = dir > 0 ? 1.12 : 0.92;
        rScale = dir > 0 ? 0.92 : 1.12;
        pupilR = 2.35;
        lTopY = dir > 0 ? 37.2 : 39.8;
        rTopY = dir > 0 ? 39.8 : 37.2;
        lTopRot = dir > 0 ? -7 : 8;
        rTopRot = dir > 0 ? -8 : 7;
      } else if (emotion === 'happy') {
        lScale = 1.1;
        rScale = 1.1;
        pupilR = 2.4;
        lBotY = 49.6;
        rBotY = 49.6;
      } else if (emotion === 'smug') {
        lTopY = 40.4;
        rTopY = 39.4;
        lTopRot = 7;
        rTopRot = -10;
        pupilR = 2.0;
      } else if (emotion === 'sleepy') {
        lTopY = 42.6;
        rTopY = 42.6;
        lBotY = 50.2;
        rBotY = 50.2;
      }

      drawSingleEye(41.5, 46.5, lScale, pupilR, grads, pal.eye);
      drawSingleEye(58.5, 46.5, rScale, pupilR, grads, pal.eye);

      // Sculpted obsidian eyelids
      ctx.fillStyle = '#04070E';
      if (lTopY > 36.3 || lTopRot !== 0) {
        ctx.save();
        ctx.translate(41.5, 42);
        if (lTopRot !== 0) ctx.rotate(lTopRot * DEG_TO_RAD);
        ctx.translate(-41.5, -42);
        ctx.beginPath();
        ctx.roundRect(33.5, lTopY, 16, 6.2, 1.5);
        ctx.fill();
        ctx.restore();
      }
      if (rTopY > 36.3 || rTopRot !== 0) {
        ctx.save();
        ctx.translate(58.5, 42);
        if (rTopRot !== 0) ctx.rotate(rTopRot * DEG_TO_RAD);
        ctx.translate(-58.5, -42);
        ctx.beginPath();
        ctx.roundRect(50.5, rTopY, 16, 6.2, 1.5);
        ctx.fill();
        ctx.restore();
      }
      if (lBotY < 56.4) {
        ctx.beginPath();
        ctx.ellipse(41.5, lBotY, 6.8, 4.4, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (rBotY < 56.4) {
        ctx.beginPath();
        ctx.ellipse(58.5, rBotY, 6.8, 4.4, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore(); // end visor clip

      // Sliding Titanium Mandible Aperture + Glowing Plasma Core
      ctx.beginPath();
      ctx.moveTo(42.5, 58);
      ctx.lineTo(57.5, 58);
      ctx.lineTo(55.8, 64);
      ctx.lineTo(44.2, 64);
      ctx.closePath();
      ctx.fillStyle = '#03060C';
      ctx.fill();
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 0.8;
      ctx.stroke();

      if (smoothJaw >= 0.01) {
        const pulse = 0.85 + Math.sin(elapsed * 32) * 0.15;
        const jRx = 1.2 + smoothJaw * 5.8 * pulse;
        const jRy = 0.7 + smoothJaw * 2.9 * pulse;
        // Soft radial glow around emitter core
        ctx.save();
        ctx.globalAlpha = 0.65 * smoothJaw;
        ctx.translate(50, 61);
        ctx.scale(jRx * 1.9, jRy * 2.1);
        ctx.fillStyle = grads.eyeGlow;
        ctx.beginPath();
        ctx.arc(0, 0, 1, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        ctx.save();
        ctx.globalAlpha = 0.35 + smoothJaw * 0.65;
        ctx.fillStyle = pal.eye;
        ctx.beginPath();
        ctx.ellipse(50, 61, jRx, jRy, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = smoothJaw;
        ctx.fillStyle = '#FFFCE6';
        ctx.beginPath();
        ctx.ellipse(50, 61, smoothJaw * 3.1 * pulse, smoothJaw * 1.45 * pulse, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      const jawSlide = smoothJaw * 4.8;
      const jawDrop = smoothJaw * 0.9;
      ctx.fillStyle = grads.darkSteelBody;
      ctx.strokeStyle = RIM_INK;
      ctx.lineWidth = 0.85;
      ctx.lineJoin = 'round';

      ctx.save();
      ctx.translate(-jawSlide, jawDrop);
      ctx.beginPath();
      ctx.moveTo(42.5, 58.2);
      ctx.lineTo(49.6, 58.2);
      ctx.lineTo(49.6, 63.6);
      ctx.lineTo(44.2, 63.6);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.translate(jawSlide, jawDrop);
      ctx.beginPath();
      ctx.moveTo(50.4, 58.2);
      ctx.lineTo(57.5, 58.2);
      ctx.lineTo(55.8, 63.6);
      ctx.lineTo(50.4, 63.6);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      ctx.restore(); // end faceGroup
      ctx.restore(); // end bodyGroup

      // 5. Front 4 precision titanium IK spider legs
      drawLegLayer('front', grads, pal.eye);

      // 6. Spawnable Holographic Mini-Desk & Computer
      if (curState === 'desk') {
        const hover = Math.sin(elapsed * 3.2) * 1.1;
        ctx.save();
        ctx.translate(0, hover);
        ctx.save();
        ctx.globalAlpha = 0.95;
        ctx.beginPath();
        ctx.moveTo(26, 84);
        ctx.lineTo(74, 84);
        ctx.lineTo(80, 90);
        ctx.lineTo(20, 90);
        ctx.closePath();
        ctx.fillStyle = grads.darkSteelBody;
        ctx.fill();
        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 1.1;
        ctx.stroke();
        ctx.restore();

        ctx.beginPath();
        ctx.moveTo(26, 90);
        ctx.lineTo(24, 96);
        ctx.moveTo(74, 90);
        ctx.lineTo(76, 96);
        ctx.strokeStyle = '#64748B';
        ctx.lineWidth = 1.8;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(36, 85.5);
        ctx.lineTo(64, 85.5);
        ctx.lineTo(66, 88.5);
        ctx.lineTo(34, 88.5);
        ctx.closePath();
        ctx.fillStyle = 'rgba(0,229,255,0.28)';
        ctx.fill();
        ctx.strokeStyle = '#00E5FF';
        ctx.lineWidth = 0.7;
        ctx.stroke();

        // Soft holographic bezel glow + crisp screen
        ctx.beginPath();
        ctx.roundRect(36, 66, 28, 17, 2.5);
        ctx.strokeStyle = 'rgba(0, 229, 255, 0.24)';
        ctx.lineWidth = 4.2;
        ctx.stroke();
        ctx.fillStyle = 'rgba(4, 14, 28, 0.92)';
        ctx.fill();
        ctx.strokeStyle = '#00E5FF';
        ctx.lineWidth = 1.3;
        ctx.stroke();

        ctx.lineCap = 'round';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(40, 70.5);
        ctx.lineTo(56 + Math.sin(elapsed * 6.5) * 6, 70.5);
        ctx.strokeStyle = '#00E5FF';
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(40, 74.5);
        ctx.lineTo(53 + Math.cos(elapsed * 8.0) * 7, 74.5);
        ctx.strokeStyle = '#34D399';
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(40, 78.5);
        ctx.lineTo(58 + Math.sin(elapsed * 9.5 + 1) * 5, 78.5);
        ctx.strokeStyle = '#38BDF8';
        ctx.stroke();
        ctx.restore();
      }

      ctx.restore(); // end rootGroup

      // 7. Crisp Floating White Zzzs While Sleeping
      if (curState === 'sleeping') {
        const glyphs: [string, number][] = [
          ['Z', 0],
          ['z', 0.33],
          ['z', 0.66],
        ];
        ctx.save();
        ctx.font = "800 13px 'Inter', system-ui, sans-serif";
        ctx.lineWidth = 1.8;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = RIM_INK;
        ctx.fillStyle = '#FFFFFF';
        for (let zi = 0; zi < glyphs.length; zi++) {
          const [ch, offset] = glyphs[zi];
          const p = (elapsed * 0.34 + offset) % 1;
          const zx = 68 + p * 18 + Math.sin(p * Math.PI * 2) * 3.5;
          const zy = 28 - p * 32;
          const op = Math.max(0, Math.min(1, p < 0.2 ? p / 0.2 : p > 0.72 ? (1 - p) / 0.28 : 1));
          const sc = 0.7 + p * 0.55;
          if (op <= 0.02) continue;
          ctx.save();
          ctx.globalAlpha = op;
          ctx.translate(zx, zy);
          ctx.scale(sc, sc);
          ctx.strokeText(ch, 0, 0);
          ctx.fillText(ch, 0, 0);
          ctx.restore();
        }
        ctx.restore();
      }
    };

    const scheduleNext = (delayMs: number) => {
      if (disposed || document.hidden) return;
      if (delayMs <= 0) {
        rafId = requestAnimationFrame(tick);
      } else {
        sleepTimer = setTimeout(() => {
          sleepTimer = null;
          if (!disposed && !document.hidden && !rafId) {
            rafId = requestAnimationFrame(tick);
          }
        }, delayMs);
      }
    };

    const tick = (now: number) => {
      rafId = 0;
      if (disposed) return;
      if (document.documentElement.getAttribute('data-animations') === 'off') {
        renderFrame(now, true);
        return;
      }
      if (document.hidden) return;
      const calm = getCalmLevel();
      if (calmGate(now)) {
        scheduleNext(calm === 2 ? 110 : 28);
        return;
      }

      renderFrame(now, false);

      const curState = stateRef.current;
      const kin = kinematicsRef?.current;
      const spd = kin ? kin.speed : speedRef.current;
      const impact = kin ? kin.impact : bounceRef.current;
      const brace = braceRef?.current;
      const isCalmStationary =
        (curState === 'idle' || curState === 'sleeping') &&
        spd < 2 &&
        impact < 0.02 &&
        (!brace ||
          (brace.anticipation < 0.02 &&
            brace.impactShock < 0.02 &&
            (brace.grooming || 0) < 0.02 &&
            (brace.grappleActive || 0) < 0.02 &&
            (brace.jawOpen || 0) < 0.02 &&
            (brace.scanCone || 0) < 0.02 &&
            (brace.rimGlow || 0) < 0.02));
      const tier = curState === 'sleeping' ? 'sleep' : isCalmStationary ? 'idle' : 'lively';
      const power =
        curState === 'fire' ||
        curState === 'flying' ||
        impact >= 0.02 ||
        (!!brace && (brace.impactShock >= 0.02 || (brace.grappleActive || 0) >= 0.02 || (brace.jawOpen || 0) >= 0.02 || (brace.rimGlow || 0) >= 0.02));
      const nextDelay = motionFrameDelayMs({ tier, calmLevel: calm, dragging: curState === 'grabbed', power });
      scheduleNext(nextDelay);
    };

    const cancelPending = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (sleepTimer !== null) {
        clearTimeout(sleepTimer);
        sleepTimer = null;
      }
    };

    const startLoop = () => {
      if (disposed || rafId || sleepTimer !== null) return;
      if (document.documentElement.getAttribute('data-animations') === 'off') {
        renderFrame(performance.now(), true);
        return;
      }
      if (document.hidden) return;
      prevMs = performance.now();
      rafId = requestAnimationFrame(tick);
    };

    const onVis = () => {
      if (document.hidden) {
        cancelPending();
      } else {
        startLoop();
      }
    };
    const mo = new MutationObserver(() => {
      if (document.documentElement.getAttribute('data-animations') === 'off') {
        cancelPending();
        renderFrame(performance.now(), true);
      } else {
        startLoop();
      }
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-animations'] });
    document.addEventListener('visibilitychange', onVis);
    staticRepaintRef.current = () => {
      if (disposed) return;
      if (document.documentElement.getAttribute('data-animations') === 'off') {
        renderFrame(performance.now(), true);
      } else if (sleepTimer !== null) {
        // State changed (e.g., idle -> walking/thinking): wake immediately with 0ms latency.
        cancelPending();
        startLoop();
      }
    };
    startLoop();

    return () => {
      disposed = true;
      staticRepaintRef.current = null;
      cancelPending();
      mo.disconnect();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [animate, size, footTargetsRef, braceRef, kinematicsRef]);

  useEffect(() => {
    if (animate) staticRepaintRef.current?.();
  }, [animate, state]);

  if (animate) {
    return (
      <span
        data-otto-decor="true"
        role="img"
        aria-label={`Otto Machined Titanium Spider (${state})`}
        style={{
          width: `${size}px`,
          height: `${size}px`,
          pointerEvents: tightHitbox ? 'none' : undefined,
        }}
        className={`relative inline-block shrink-0 select-none overflow-visible ${className}`}
      >
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="absolute pointer-events-none block"
        />
        {tightHitbox && (
          <span
            aria-hidden="true"
            style={{
              left: '14%',
              top: '16%',
              width: '72%',
              height: '72%',
              pointerEvents: 'auto',
            }}
            className="absolute rounded-full"
          />
        )}
      </span>
    );
  }

  // Static zero-rAF SVG path for icons (Titlebar, chat avatars, non-animated badges)
  const renderStaticLegLayer = (depth: 'back' | 'front') => (
    <g strokeLinecap="round" strokeLinejoin="round">
      {SPIDER_LEG_SPECS.map((leg, i) => {
        if (leg.depth !== depth) return null;
        const init = solveTwoBoneIK(
          leg.hipX,
          leg.hipY,
          leg.restFootX,
          leg.restFootY,
          leg.femurLen,
          leg.tibiaLen,
          leg.side
        );
        const w = depth === 'front' ? 4.4 : 3.4;
        const bladeHalfW = depth === 'front' ? 2.5 : 1.9;
        return (
          <g key={`mtl-leg-${i}`} opacity={depth === 'back' ? 0.82 : 1}>
            <line
              x1={leg.hipX}
              y1={leg.hipY}
              x2={init.kx}
              y2={init.ky}
              stroke={depth === 'front' ? `url(#${uid}-legMetal)` : '#475569'}
              strokeWidth={w}
            />
            <line
              x1={leg.hipX}
              y1={leg.hipY - 0.8}
              x2={init.kx}
              y2={init.ky - 0.8}
              stroke="rgba(255,255,255,0.62)"
              strokeWidth="0.9"
            />
            <polygon
              points={buildTaperedShin(init.kx, init.ky, init.fx, init.fy, bladeHalfW)}
              fill={depth === 'front' ? `url(#${uid}-chrome)` : `url(#${uid}-darkSteel)`}
              stroke={RIM_INK}
              strokeWidth="1.2"
              strokeLinejoin="round"
            />
            <circle
              cx={init.kx}
              cy={init.ky}
              r={depth === 'front' ? 2.6 : 2.1}
              fill={opt.eye}
              stroke={RIM_INK}
              strokeWidth="1.1"
            />
          </g>
        );
      })}
    </g>
  );

  return (
    <svg
      width={size}
      height={size}
      viewBox="-24 -12 148 122"
      data-otto-decor="true"
      style={tightHitbox ? { pointerEvents: 'none' } : undefined}
      className={`shrink-0 overflow-visible select-none ${className}`}
      aria-label={`Otto Machined Titanium Spider (${state})`}
    >
      <defs>
        <linearGradient id={`${uid}-chrome`} x1="15%" y1="0%" x2="85%" y2="100%">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="22%" stopColor="#E2E8F0" />
          <stop offset="48%" stopColor="#94A3B8" />
          <stop offset="68%" stopColor="#CBD5E1" />
          <stop offset="88%" stopColor="#475569" />
          <stop offset="100%" stopColor="#1E293B" />
        </linearGradient>

        <linearGradient id={`${uid}-darkSteel`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#94A3B8" />
          <stop offset="45%" stopColor="#475569" />
          <stop offset="100%" stopColor="#0F172A" />
        </linearGradient>

        <linearGradient id={`${uid}-legMetal`} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#F1F5F9" />
          <stop offset="50%" stopColor="#94A3B8" />
          <stop offset="100%" stopColor="#334155" />
        </linearGradient>

        <linearGradient id={`${uid}-visor`} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor="#172033" />
          <stop offset="28%" stopColor="#050810" />
          <stop offset="100%" stopColor="#020408" />
        </linearGradient>

        <clipPath id={`${uid}-visorClip`}>
          <path d="M 30 37.5 Q 50 34.5 70 37.5 L 67 54.5 Q 50 56.5 33 54.5 Z" />
        </clipPath>

        <radialGradient id={`${uid}-shadowGrad`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="rgba(0,0,0,0.72)" />
          <stop offset="55%" stopColor="rgba(0,0,0,0.34)" />
          <stop offset="100%" stopColor="rgba(0,0,0,0)" />
        </radialGradient>

        <radialGradient id={`${uid}-eyeGlow`} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={opt.eye} stopOpacity="0.62" />
          <stop offset="55%" stopColor={opt.eye} stopOpacity="0.22" />
          <stop offset="100%" stopColor={opt.eye} stopOpacity="0" />
        </radialGradient>
      </defs>

      <g>
        <ellipse cx="50" cy="95" rx="40" ry="6.5" fill={`url(#${uid}-shadowGrad)`} opacity="0.34" />
        {renderStaticLegLayer('back')}
        <g>
          <path d="M 38 30 L 23 13 L 33 23 L 43 27 Z" fill={`url(#${uid}-chrome)`} stroke={RIM_INK} strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M 62 30 L 77 13 L 67 23 L 57 27 Z" fill={`url(#${uid}-chrome)`} stroke={RIM_INK} strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M 32 27 L 68 27 L 77 41 L 73 60 L 59 68 L 41 68 L 27 60 L 23 41 Z" fill={`url(#${uid}-chrome)`} stroke={RIM_INK} strokeWidth="2.0" strokeLinejoin="round" />
          <path d="M 27 60 L 41 68 L 59 68 L 73 60 L 68 56 L 32 56 Z" fill={`url(#${uid}-darkSteel)`} opacity="0.88" />
          <path d="M 35 29 L 65 29 L 62 32.5 L 38 32.5 Z" fill="rgba(255,255,255,0.86)" />
          <path d="M 26 42 L 32 43 M 74 42 L 68 43 M 43 28 L 45 34 M 57 28 L 55 34" stroke="rgba(15,23,42,0.55)" strokeWidth="1.1" strokeLinecap="round" />
          <g>
            <path d="M 30 37.5 Q 50 34.5 70 37.5 L 67 54.5 Q 50 56.5 33 54.5 Z" fill={`url(#${uid}-visor)`} stroke="#334155" strokeWidth="1.1" strokeLinejoin="round" />
            <path d="M 33 39.5 Q 50 37 66 39.5" fill="none" stroke="rgba(255,255,255,0.22)" strokeWidth="1.1" strokeLinecap="round" />
            <g clipPath={`url(#${uid}-visorClip)`}>
              <ellipse cx="41.5" cy="46.5" rx="8.6" ry="7.2" fill={`url(#${uid}-eyeGlow)`} />
              <ellipse cx="41.5" cy="46.5" rx="5.2" ry="4.4" fill="rgba(0,229,255,0.22)" stroke={opt.eye} strokeWidth="1.7" />
              <circle cx="41.5" cy="46.5" r="2.2" fill={opt.eye} />
              <circle cx="40.3" cy="45.2" r="0.9" fill="#FFFFFF" />
              <ellipse cx="58.5" cy="46.5" rx="8.6" ry="7.2" fill={`url(#${uid}-eyeGlow)`} />
              <ellipse cx="58.5" cy="46.5" rx="5.2" ry="4.4" fill="rgba(0,229,255,0.22)" stroke={opt.eye} strokeWidth="1.7" />
              <circle cx="58.5" cy="46.5" r="2.2" fill={opt.eye} />
              <circle cx="57.3" cy="45.2" r="0.9" fill="#FFFFFF" />
            </g>
            <polygon points="42.5,58 57.5,58 55.8,64 44.2,64" fill="#03060C" stroke="#334155" strokeWidth="0.8" />
            <polygon points="42.5,58.2 49.6,58.2 49.6,63.6 44.2,63.6" fill={`url(#${uid}-darkSteel)`} stroke={RIM_INK} strokeWidth="0.85" strokeLinejoin="round" />
            <polygon points="50.4,58.2 57.5,58.2 55.8,63.6 50.4,63.6" fill={`url(#${uid}-darkSteel)`} stroke={RIM_INK} strokeWidth="0.85" strokeLinejoin="round" />
          </g>
        </g>
        {renderStaticLegLayer('front')}
      </g>
    </svg>
  );
});
