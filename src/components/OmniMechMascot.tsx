import { createCalmGate } from '../lib/calm';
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
  /** 0..1 active Spider-Man web grapple pose (reaches front leg toward anchor & tucks rear legs!) */
  grappleActive?: number;
  /** Local SVG unit vector toward silk anchor while swinging/pulling */
  grappleDirX?: number;
  grappleDirY?: number;
  /** Live Wall-E / Eve expressive eye emotion */
  emotion?: SpiderEmotion;
  /** 0..1 compact Incredibles Omnidroid armored sphere tuck (sleeping / tuck-roll / fast tumble) */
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

/** Tapered machined titanium shin blade from knee to sharp magnetic grip tip */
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

/**
 * The mascot's rAF loop writes ~90 SVG attributes per frame. Most are unchanged frame-to-frame
 * (idle, sleeping, desk...), and every setAttribute invalidates style/paint for that node, so skip
 * writes whose value is identical to the last one this loop wrote.
 */
const lastWrittenAttrs = new WeakMap<Element, Map<string, string>>();
function setAttrCached(el: Element, name: string, value: string): void {
  let m = lastWrittenAttrs.get(el);
  if (!m) {
    m = new Map();
    lastWrittenAttrs.set(el, m);
  }
  if (m.get(name) === value) return;
  m.set(name, value);
  el.setAttribute(name, value);
}

/**
 * OmniMechMascot — AAA Brushed-Metal Android-Alien Spider Companion!
 *  - Pseudo-3D curved dome yaw, banking, dynamic brushed-chrome specular shifts & live cyan/amber rim lighting
 *  - Spring-damped secondary antennae inertia & anticipation/recoil chassis dynamics
 *  - Expressive morphing Wall-E/Eve android optics (focused, startled, curious, happy ^ ^, smug, organic blinks & saccades)
 *  - Mechanical sliding titanium mandible aperture with glowing plasma core charge-up
 *  - Compact Incredibles Omnidroid sphere tuck (sleeping / fast tumble / tuck-roll) & jumping-spider visor-wipe grooming
 *  - Subtle holographic visor headlamp scan cone & spawnable holographic mini-desk
 */
export const OmniMechMascot: React.FC<OmniMechMascotProps> = ({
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
  tightHitbox = false,
  className = '',
}) => {
  const uidRef = useRef(`om-mtl-${shortRandomId(4)}`);
  const rootGroupRef = useRef<SVGGElement>(null);
  const bodyGroupRef = useRef<SVGGElement>(null);
  const faceGroupRef = useRef<SVGGElement>(null);
  const chromeHighlightRef = useRef<SVGPathElement>(null);
  const rimLightRef = useRef<SVGPathElement>(null);
  const scanConeGroupRef = useRef<SVGGElement>(null);

  // Expressive Eyes & Sculpted Eyelids
  const eyesGroupRef = useRef<SVGGElement>(null);
  const leftEyeGroupRef = useRef<SVGGElement>(null);
  const rightEyeGroupRef = useRef<SVGGElement>(null);
  const leftPupilRef = useRef<SVGCircleElement>(null);
  const rightPupilRef = useRef<SVGCircleElement>(null);
  const leftLidTopRef = useRef<SVGRectElement>(null);
  const rightLidTopRef = useRef<SVGRectElement>(null);
  const leftLidBotRef = useRef<SVGEllipseElement>(null);
  const rightLidBotRef = useRef<SVGEllipseElement>(null);

  // Sliding Titanium Mandibles & Emitter Core
  const leftJawRef = useRef<SVGPolygonElement>(null);
  const rightJawRef = useRef<SVGPolygonElement>(null);
  const jawCoreRef = useRef<SVGEllipseElement>(null);
  const jawCoreHotRef = useRef<SVGEllipseElement>(null);

  // Spring-Damped Sensory Antennae Fins
  const leftFinRef = useRef<SVGPathElement>(null);
  const rightFinRef = useRef<SVGPathElement>(null);

  // Holographic Mini-Desk & Sleeping Zzzs
  const deskGroupRef = useRef<SVGGElement>(null);
  const deskLine1Ref = useRef<SVGLineElement>(null);
  const deskLine2Ref = useRef<SVGLineElement>(null);
  const deskLine3Ref = useRef<SVGLineElement>(null);
  const shadowRef = useRef<SVGEllipseElement>(null);
  const z1Ref = useRef<SVGTextElement>(null);
  const z2Ref = useRef<SVGTextElement>(null);
  const z3Ref = useRef<SVGTextElement>(null);

  // 8 Titanium 2-Bone IK Legs
  const femurRefs = useRef<(SVGLineElement | null)[]>([]);
  const femurSpecRefs = useRef<(SVGLineElement | null)[]>([]);
  const tibiaRefs = useRef<(SVGPolygonElement | null)[]>([]);
  const jointRefs = useRef<(SVGCircleElement | null)[]>([]);

  const stateRef = useRef(state);
  const speedRef = useRef(moveSpeed);
  const lookXRef = useRef(lookX);
  const lookYRef = useRef(lookY);
  const bounceRef = useRef(bounceImpact);
  const angleRef = useRef(bodyAngleDeg);

  stateRef.current = state;
  speedRef.current = moveSpeed;
  lookXRef.current = lookX;
  lookYRef.current = lookY;
  bounceRef.current = bounceImpact;
  angleRef.current = bodyAngleDeg;

  const opt = OPTIC_PALETTE[state];
  const isSleeping = state === 'sleeping';
  const isDesk = state === 'desk';
  const uid = uidRef.current;

  useEffect(() => {
    if (!animate) return;
    if (document.documentElement.getAttribute('data-animations') === 'off') return;

    let rafId = 0;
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

    const calmGate = createCalmGate();
    const tick = (now: number) => {
      if (calmGate(now)) {
        rafId = requestAnimationFrame(tick);
        return;
      }
      const dt = Math.min(0.033, Math.max(0.004, (now - prevMs) / 1000));
      prevMs = now;
      const elapsed = (now - startMs) / 1000;

      const curState = stateRef.current;
      const spd = speedRef.current;
      const lx = lookXRef.current;
      const ly = lookYRef.current;
      const impact = bounceRef.current;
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

      // Resolve active Wall-E / Eve eye expression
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

      // Smooth pseudo-3D yaw turning toward look direction
      const targetYaw = Math.max(-1, Math.min(1, lx));
      smoothYaw += (targetYaw - smoothYaw) * Math.min(1, dt * 11);

      // Compact Incredibles Omnidroid sphere tuck (sleeping or fast tumble/roll, snapped open by impact anticipation!)
      const rawTuck =
        brace?.ballTuck !== undefined
          ? brace.ballTuck
          : curState === 'sleeping'
            ? 0.72
            : 0;
      const targetTuck = rawTuck * (1 - Math.min(1, anticipation * 1.4));
      smoothTuck += (targetTuck - smoothTuck) * Math.min(1, dt * 10);

      // Sliding titanium mandible aperture (opens for plasma fire, charge-up, or web grapple!)
      const targetJaw =
        brace?.jawOpen !== undefined
          ? Math.max(brace.jawOpen, curState === 'fire' ? 1 : 0)
          : curState === 'fire'
            ? 1
            : grappleActive > 0.2
              ? 0.55
              : 0;
      smoothJaw += (targetJaw - smoothJaw) * Math.min(1, dt * 16);

      // Organic jumping-spider micro-saccades (quick realistic eye darts scanning code/text)
      if (elapsed >= nextSaccadeAt) {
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

        const animZ = (el: SVGTextElement | null, offset: number) => {
          if (!el) return;
          const p = (elapsed * 0.34 + offset) % 1;
          const zx = 68 + p * 18 + Math.sin(p * Math.PI * 2) * 3.5;
          const zy = 28 - p * 32;
          const op = p < 0.2 ? p / 0.2 : p > 0.72 ? (1 - p) / 0.28 : 1;
          const sc = 0.7 + p * 0.55;
          setAttrCached(el, 'transform', `translate(${zx.toFixed(1)}, ${zy.toFixed(1)}) scale(${sc.toFixed(2)})`);
          setAttrCached(el, 'opacity', Math.max(0, Math.min(1, op)).toFixed(2));
        };
        animZ(z1Ref.current, 0);
        animZ(z2Ref.current, 0.33);
        animZ(z3Ref.current, 0.66);
      } else if (curState === 'desk') {
        bodyY = 4 + Math.sin(elapsed * 3.6) * 1.0;
        bodyRot = Math.sin(elapsed * 1.8) * 2.0;
        eyeX = Math.sin(elapsed * 4.5) * 3.2 + saccadeX * 0.4;
        eyeY = 2.6 + Math.sin(elapsed * 6.5) * 0.5;
        finTargetL = Math.sin(elapsed * 5.2) * 4.5;
        finTargetR = -finTargetL;

        if (deskLine1Ref.current) {
          setAttrCached(deskLine1Ref.current, 'x2', (56 + Math.sin(elapsed * 6.5) * 6).toFixed(1));
        }
        if (deskLine2Ref.current) {
          setAttrCached(deskLine2Ref.current, 'x2', (53 + Math.cos(elapsed * 8.0) * 7).toFixed(1));
        }
        if (deskLine3Ref.current) {
          setAttrCached(deskLine3Ref.current, 'x2', (58 + Math.sin(elapsed * 9.5 + 1) * 5).toFixed(1));
        }
      } else if (curState === 'fire') {
        // Strong plasma recoil thrust pushing chassis slightly backward with micro-vibration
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
        bodyRot = Math.sin(elapsed * 10) * 5.2;
        finTargetL = -16;
        finTargetR = 16;
      } else if (curState === 'walking' || curState === 'running') {
        const fast = curState === 'running' || spd > 130 || sprinting > 0.4;
        const freq = fast ? 12.5 : 5.4;
        // Urgent sprint drops chassis low & pitches forward aggressively!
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
        // Organic double-blink
        const blink = elapsed % 5.6;
        if ((blink > 5.32 && blink < 5.42) || (blink > 5.48 && blink < 5.56)) {
          eyeScaleY = 0.07;
        }
      }

      // Feet-driven organic body suspension (body rides on its 8 planted feet — Rain World / GDC method!)
      if (curState !== 'grabbed' && curState !== 'flying' && curState !== 'sleeping') {
        const fBob = brace?.feetBobY ?? 0;
        const fTilt = brace?.feetSlopeTiltDeg ?? 0;
        const fShiftX = brace?.feetWeightShiftX ?? 0;
        bodyY += fBob;
        bodyRot += fTilt;
        bodyX += fShiftX;
      }

      // Anticipation crouch squash right before swinging / vaulting / backflipping!
      if (crouch > 0.02) {
        bodyY += crouch * 9.5;
        scaleX *= 1 + crouch * 0.18;
        scaleY *= 1 - crouch * 0.18;
        finTargetL -= crouch * 14;
        finTargetR += crouch * 14;
      }

      // Cute grooming head-wiggle when wiping its obsidian visor
      if (grooming > 0.1) {
        bodyRot += Math.sin(elapsed * 11) * 4.5 * grooming;
        bodyY += 1.5 * grooming;
      }

      // ---- PREDICTIVE BRACE FOR IMPACT & SHOCK ABSORPTION ----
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

      // ---- SECONDARY SPRING-DAMPED ANTENNAE INERTIA ----
      const rotAccel = (bodyRot - prevBodyRot) / Math.max(0.008, dt);
      prevBodyRot = bodyRot;
      const inertiaKick = Math.max(-22, Math.min(22, -rotAccel * 0.14));
      const finStiff = 165;
      const finDamp = 14;
      leftFinVel += ((finTargetL + inertiaKick - leftFinPos) * finStiff - leftFinVel * finDamp) * dt;
      leftFinPos += leftFinVel * dt;
      rightFinVel += ((finTargetR + inertiaKick - rightFinPos) * finStiff - rightFinVel * finDamp) * dt;
      rightFinPos += rightFinVel * dt;

      // ---- APPLY TRANSFORMS (Root + Chassis + Pseudo-3D Curved Dome Face + Chrome Specular Shift) ----
      const extAngle = angleRef.current || 0;
      if (rootGroupRef.current) {
        setAttrCached(rootGroupRef.current, 
          'transform',
          `translate(50 56) rotate(${extAngle.toFixed(1)}) scale(${scaleX.toFixed(3)} ${scaleY.toFixed(3)}) translate(-50 -56)`
        );
      }
      if (bodyGroupRef.current) {
        setAttrCached(bodyGroupRef.current, 
          'transform',
          `translate(${bodyX.toFixed(1)}, ${bodyY.toFixed(1)}) rotate(${bodyRot.toFixed(1)} 50 48)`
        );
      }

      // Pseudo-3D yaw foreshortening across the curved titanium dome
      const faceShiftX = smoothYaw * 4.4;
      const faceScaleX = 1 - Math.abs(smoothYaw) * 0.085;
      if (faceGroupRef.current) {
        setAttrCached(faceGroupRef.current, 
          'transform',
          `translate(${faceShiftX.toFixed(2)}, 0) translate(50 48) scale(${faceScaleX.toFixed(3)} 1) translate(-50 -48)`
        );
      }

      // Shift top brushed-chrome reflection specular band dynamically with yaw + rotation!
      if (chromeHighlightRef.current) {
        const specShift = Math.max(-6, Math.min(6, -smoothYaw * 3.8 + Math.sin((extAngle * Math.PI) / 180) * 3.2));
        setAttrCached(chromeHighlightRef.current, 'transform', `translate(${specShift.toFixed(1)}, 0)`);
      }

      // Live Reactive Rim Lighting (amber near fire/molten breaches, cyan near shield/holo/nanites)
      if (rimLightRef.current) {
        const glowAmt = Math.max(0, Math.min(1, rimGlow));
        setAttrCached(rimLightRef.current, 'opacity', (glowAmt * 0.65).toFixed(2));
        setAttrCached(rimLightRef.current, 'stroke', rimColor === 'amber' ? '#FF9E3D' : '#5CEEFF');
      }

      // Subtle Holographic Visor Headlamp / Scan Cone
      if (scanConeGroupRef.current) {
        const coneOp = Math.max(0, Math.min(1, scanCone));
        setAttrCached(scanConeGroupRef.current, 'opacity', coneOp.toFixed(2));
        if (coneOp > 0.02) {
          const coneAngle = Math.atan2(ly || 0.2, lx || 0.01) * (180 / Math.PI) - 90;
          const clampedCone = Math.max(-55, Math.min(55, smoothYaw * 42 + (coneAngle * 0.15)));
          setAttrCached(scanConeGroupRef.current, 'transform', `rotate(${clampedCone.toFixed(1)} 50 46)`);
        }
      }

      // ---- EXPRESSIVE WALL-E / EVE MORPHING ANDROID EYES ----
      if (eyesGroupRef.current) {
        setAttrCached(eyesGroupRef.current, 
          'transform',
          `translate(${(eyeX * 0.72).toFixed(1)}, ${eyeY.toFixed(1)}) translate(50 46) scale(${eyeScaleX.toFixed(2)} ${eyeScaleY.toFixed(2)}) translate(-50 -46)`
        );
      }

      // Per-eye scale, pupil dilation & sculpted eyelid morphs for every emotion!
      let lScale = 1;
      let rScale = 1;
      let pupilR = 2.2;
      let lTopY = 36.2; // hidden above eye by default
      let rTopY = 36.2;
      let lTopRot = 0;
      let rTopRot = 0;
      let lBotY = 56.5; // hidden below eye by default
      let rBotY = 56.5;

      if (emotion === 'startled') {
        lScale = 1.22;
        rScale = 1.22;
        pupilR = 1.25; // contracted startled micro-pupils!
      } else if (emotion === 'focused') {
        lScale = 1.04;
        rScale = 1.04;
        pupilR = 2.0;
        lTopY = 40.3;
        rTopY = 40.3;
        lTopRot = 14; // intense inward-angled determined brow!
        rTopRot = -14;
      } else if (emotion === 'curious') {
        // Asymmetric Wall-E curious expression (one eye slightly raised & wider, other gently intrigued)
        const dir = curiousTilt >= 0 ? 1 : -1;
        lScale = dir > 0 ? 1.12 : 0.92;
        rScale = dir > 0 ? 0.92 : 1.12;
        pupilR = 2.35;
        lTopY = dir > 0 ? 37.2 : 39.8;
        rTopY = dir > 0 ? 39.8 : 37.2;
        lTopRot = dir > 0 ? -7 : 8;
        rTopRot = dir > 0 ? -8 : 7;
      } else if (emotion === 'happy') {
        // Joyful ^ ^ curved crescent arcs carved by rising lower cheek lids!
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

      if (leftEyeGroupRef.current) {
        setAttrCached(leftEyeGroupRef.current, 
          'transform',
          `translate(41.5 46.5) scale(${lScale.toFixed(2)}) translate(-41.5 -46.5)`
        );
      }
      if (rightEyeGroupRef.current) {
        setAttrCached(rightEyeGroupRef.current, 
          'transform',
          `translate(58.5 46.5) scale(${rScale.toFixed(2)}) translate(-58.5 -46.5)`
        );
      }
      if (leftPupilRef.current) setAttrCached(leftPupilRef.current, 'r', pupilR.toFixed(2));
      if (rightPupilRef.current) setAttrCached(rightPupilRef.current, 'r', pupilR.toFixed(2));
      if (leftLidTopRef.current) {
        setAttrCached(leftLidTopRef.current, 'y', lTopY.toFixed(1));
        setAttrCached(leftLidTopRef.current, 'transform', `rotate(${lTopRot.toFixed(1)} 41.5 42)`);
      }
      if (rightLidTopRef.current) {
        setAttrCached(rightLidTopRef.current, 'y', rTopY.toFixed(1));
        setAttrCached(rightLidTopRef.current, 'transform', `rotate(${rTopRot.toFixed(1)} 58.5 42)`);
      }
      if (leftLidBotRef.current) setAttrCached(leftLidBotRef.current, 'cy', lBotY.toFixed(1));
      if (rightLidBotRef.current) setAttrCached(rightLidBotRef.current, 'cy', rBotY.toFixed(1));

      // ---- SLIDING TITANIUM MANDIBLE APERTURE + PLASMA EMITTER CORE ----
      const jawSlide = smoothJaw * 4.8;
      if (leftJawRef.current) {
        setAttrCached(leftJawRef.current, 'transform', `translate(${(-jawSlide).toFixed(2)}, ${(smoothJaw * 0.9).toFixed(2)})`);
      }
      if (rightJawRef.current) {
        setAttrCached(rightJawRef.current, 'transform', `translate(${jawSlide.toFixed(2)}, ${(smoothJaw * 0.9).toFixed(2)})`);
      }
      if (jawCoreRef.current && jawCoreHotRef.current) {
        const pulse = 0.85 + Math.sin(elapsed * 32) * 0.15;
        setAttrCached(jawCoreRef.current, 'rx', (1.2 + smoothJaw * 5.8 * pulse).toFixed(2));
        setAttrCached(jawCoreRef.current, 'ry', (0.7 + smoothJaw * 2.9 * pulse).toFixed(2));
        setAttrCached(jawCoreRef.current, 'opacity', (0.35 + smoothJaw * 0.65).toFixed(2));
        setAttrCached(jawCoreHotRef.current, 'rx', (smoothJaw * 3.1 * pulse).toFixed(2));
        setAttrCached(jawCoreHotRef.current, 'ry', (smoothJaw * 1.45 * pulse).toFixed(2));
        setAttrCached(jawCoreHotRef.current, 'opacity', smoothJaw.toFixed(2));
      }

      // ---- SPRING-DAMPED ANTENNAE WITH PSEUDO-3D YAW PARALLAX ----
      if (leftFinRef.current) {
        const fScaleL = 1 - Math.max(0, smoothYaw) * 0.16;
        setAttrCached(leftFinRef.current, 
          'transform',
          `translate(${(smoothYaw * 1.4).toFixed(1)} 0) rotate(${leftFinPos.toFixed(1)} 36 30) scale(${fScaleL.toFixed(2)} 1)`
        );
      }
      if (rightFinRef.current) {
        const fScaleR = 1 - Math.max(0, -smoothYaw) * 0.16;
        setAttrCached(rightFinRef.current, 
          'transform',
          `translate(${(smoothYaw * 1.4).toFixed(1)} 0) rotate(${rightFinPos.toFixed(1)} 64 30) scale(${fScaleR.toFixed(2)} 1)`
        );
      }

      if (deskGroupRef.current) {
        const hover = Math.sin(elapsed * 3.2) * 1.1;
        setAttrCached(deskGroupRef.current, 'transform', `translate(0, ${hover.toFixed(1)})`);
      }
      if (shadowRef.current) {
        const lift = curState === 'grabbed' || curState === 'flying' ? 0 : Math.max(0.42, 1 + bodyY / 42);
        const tuckShrink = 1 - smoothTuck * 0.38;
        setAttrCached(shadowRef.current, 'rx', (40 * lift * tuckShrink).toFixed(1));
        setAttrCached(shadowRef.current, 'opacity', (0.34 * lift).toFixed(2));
      }

      // ---- SOLVE EXACT 2-BONE ANALYTICAL IK FOR ALL 8 TITANIUM LEGS ----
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
        const fLine = femurRefs.current[i];
        const fSpec = femurSpecRefs.current[i];
        const tPoly = tibiaRefs.current[i];
        const jDot = jointRefs.current[i];
        if (!fLine || !tPoly) continue;

        const parallaxX = leg.depth === 'front' ? smoothYaw * 2.2 : -smoothYaw * 1.8;
        const hx = leg.hipX + bodyX + parallaxX;
        const hy = leg.hipY + bodyY;
        let targetFx = leg.restFootX;
        let targetFy = leg.restFootY;

        if (curState === 'desk' && (leg.index === 0 || leg.index === 1)) {
          // Typing rapidly on the spawned holographic mini-desk keyboard
          const keyTap = Math.max(0, Math.sin(elapsed * 18 + leg.phase * 2.5)) * 5.0;
          targetFx = leg.index === 0 ? 50 + leg.side * 9 : 50 + leg.side * 16;
          targetFy = 82 - keyTap;
        } else if (smoothTuck > 0.25 && curState !== 'grabbed') {
          // COMPACT INCREDIBLES OMNIDROID ARMORED SPHERE TUCK!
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
        } else if (curState === 'flying') {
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

          // Jumping-spider idle grooming: lifts both front manipulators to wipe its glossy obsidian visor!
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
        } else {
          const dirSign = lx < -0.15 ? -1 : 1;
          const ang = elapsed * walkSpeed * dirSign + leg.phase;
          const stride = curState === 'idle' ? 2.2 : 8.5;
          const lift = curState === 'idle' ? 1.6 : 7.5;
          targetFx = leg.restFootX + Math.cos(ang) * stride * leg.side;
          targetFy = leg.restFootY - Math.max(0, Math.sin(ang)) * lift;
        }

        const solved = solveTwoBoneIK(hx, hy, targetFx, targetFy, leg.femurLen, leg.tibiaLen, leg.side);

        setAttrCached(fLine, 'x1', hx.toFixed(1));
        setAttrCached(fLine, 'y1', hy.toFixed(1));
        setAttrCached(fLine, 'x2', solved.kx.toFixed(1));
        setAttrCached(fLine, 'y2', solved.ky.toFixed(1));
        if (fSpec) {
          setAttrCached(fSpec, 'x1', hx.toFixed(1));
          setAttrCached(fSpec, 'y1', (hy - 0.8).toFixed(1));
          setAttrCached(fSpec, 'x2', solved.kx.toFixed(1));
          setAttrCached(fSpec, 'y2', (solved.ky - 0.8).toFixed(1));
        }

        const bladeHalfW = leg.depth === 'front' ? 2.5 : 1.9;
        setAttrCached(tPoly, 
          'points',
          buildTaperedShin(solved.kx, solved.ky, solved.fx, solved.fy, bladeHalfW)
        );

        if (jDot) {
          setAttrCached(jDot, 'cx', solved.kx.toFixed(1));
          setAttrCached(jDot, 'cy', solved.ky.toFixed(1));
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [animate, footTargetsRef, braceRef]);

  const hitStyle: React.CSSProperties | undefined = tightHitbox
    ? { pointerEvents: 'visiblePainted' }
    : undefined;

  const renderLegLayer = (depth: 'back' | 'front') => (
    <g strokeLinecap="round" strokeLinejoin="round" style={hitStyle}>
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
              ref={(el) => {
                femurRefs.current[i] = el;
              }}
              x1={leg.hipX}
              y1={leg.hipY}
              x2={init.kx}
              y2={init.ky}
              stroke={depth === 'front' ? `url(#${uid}-legMetal)` : '#475569'}
              strokeWidth={w}
            />
            <line
              ref={(el) => {
                femurSpecRefs.current[i] = el;
              }}
              x1={leg.hipX}
              y1={leg.hipY - 0.8}
              x2={init.kx}
              y2={init.ky - 0.8}
              stroke="rgba(255,255,255,0.62)"
              strokeWidth="0.9"
            />
            <polygon
              ref={(el) => {
                tibiaRefs.current[i] = el;
              }}
              points={buildTaperedShin(init.kx, init.ky, init.fx, init.fy, bladeHalfW)}
              fill={depth === 'front' ? `url(#${uid}-chrome)` : `url(#${uid}-darkSteel)`}
              stroke={RIM_INK}
              strokeWidth="1.2"
              strokeLinejoin="round"
            />
            <circle
              ref={(el) => {
                jointRefs.current[i] = el;
              }}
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

        <linearGradient id={`${uid}-scanBeam`} x1="50%" y1="0%" x2="50%" y2="100%">
          <stop offset="0%" stopColor="rgba(0, 229, 255, 0.34)" />
          <stop offset="65%" stopColor="rgba(0, 229, 255, 0.09)" />
          <stop offset="100%" stopColor="rgba(0, 229, 255, 0)" />
        </linearGradient>

        <clipPath id={`${uid}-visorClip`}>
          <path d="M 30 37.5 Q 50 34.5 70 37.5 L 67 54.5 Q 50 56.5 33 54.5 Z" />
        </clipPath>

        <filter id={`${uid}-opticGlow`} x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="1.9" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      <g ref={rootGroupRef}>
        <ellipse
          ref={shadowRef}
          cx="50"
          cy="95"
          rx="40"
          ry="4.0"
          fill="#000000"
          opacity="0.34"
          style={{ pointerEvents: 'none' }}
        />

        {/* Sleek Holographic Visor Headlamp / Radar Scan Cone */}
        <g ref={scanConeGroupRef} opacity="0" style={{ pointerEvents: 'none' }}>
          <polygon points="43,48 57,48 72,88 28,88" fill={`url(#${uid}-scanBeam)`} />
          <path
            d="M 35 74 Q 50 80 65 74"
            fill="none"
            stroke="rgba(103, 247, 255, 0.34)"
            strokeWidth="0.75"
            strokeDasharray="2.5 3"
          />
        </g>

        {/* Back 4 Wide-Stance Titanium IK Spider Legs */}
        {renderLegLayer('back')}

        {/* Machined Brushed-Titanium Android-Alien Carapace */}
        <g ref={bodyGroupRef} style={hitStyle}>
          {/* Spring-Damped Swept-Back Titanium Sensor Fins */}
          <path
            ref={leftFinRef}
            d="M 38 30 L 23 13 L 33 23 L 43 27 Z"
            fill={`url(#${uid}-chrome)`}
            stroke={RIM_INK}
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <path
            ref={rightFinRef}
            d="M 62 30 L 77 13 L 67 23 L 57 27 Z"
            fill={`url(#${uid}-chrome)`}
            stroke={RIM_INK}
            strokeWidth="1.6"
            strokeLinejoin="round"
          />

          {/* Sculpted Hex-Dome Metallic Chassis */}
          <path
            d="M 32 27 L 68 27 L 77 41 L 73 60 L 59 68 L 41 68 L 27 60 L 23 41 Z"
            fill={`url(#${uid}-chrome)`}
            stroke={RIM_INK}
            strokeWidth="2.0"
            strokeLinejoin="round"
          />

          {/* Dynamic Environmental Rim-Light Highlight (Fire Amber / Nanite Cyan!) */}
          <path
            ref={rimLightRef}
            d="M 32 27 L 68 27 L 77 41 L 73 60 L 59 68 L 41 68 L 27 60 L 23 41 Z"
            fill="none"
            stroke="#5CEEFF"
            strokeWidth="1.5"
            opacity="0"
            style={{ pointerEvents: 'none' }}
          />

          {/* Gunmetal Armored Side & Chin Plates */}
          <path
            d="M 27 60 L 41 68 L 59 68 L 73 60 L 68 56 L 32 56 Z"
            fill={`url(#${uid}-darkSteel)`}
            opacity="0.88"
          />

          {/* Dynamic Shifted Chrome Top Bevel Reflection */}
          <path
            ref={chromeHighlightRef}
            d="M 35 29 L 65 29 L 62 32.5 L 38 32.5 Z"
            fill="rgba(255,255,255,0.86)"
          />

          {/* Fine Machined Panel Micro-Seams */}
          <path
            d="M 26 42 L 32 43 M 74 42 L 68 43 M 43 28 L 45 34 M 57 28 L 55 34"
            stroke="rgba(15,23,42,0.55)"
            strokeWidth="1.1"
            strokeLinecap="round"
          />

          {/* Pseudo-3D Yaw-Shifted Curved Visor, Morphing Optics & Sliding Mandible Aperture */}
          <g ref={faceGroupRef}>
            {/* Curved Glossy Obsidian Android Visor */}
            <path
              d="M 30 37.5 Q 50 34.5 70 37.5 L 67 54.5 Q 50 56.5 33 54.5 Z"
              fill={`url(#${uid}-visor)`}
              stroke="#334155"
              strokeWidth="1.1"
              strokeLinejoin="round"
            />
            <path
              d="M 33 39.5 Q 50 37 66 39.5"
              fill="none"
              stroke="rgba(255,255,255,0.22)"
              strokeWidth="1.1"
              strokeLinecap="round"
            />

            {/* Expressive Wall-E / Eve Morphing Android Optics (Clipped Cleanly Inside Curved Visor) */}
            <g clipPath={`url(#${uid}-visorClip)`}>
              <g ref={eyesGroupRef} filter={`url(#${uid}-opticGlow)`}>
                {/* Left Optical Lens */}
                <g ref={leftEyeGroupRef}>
                  <ellipse
                    cx="41.5"
                    cy="46.5"
                    rx="5.2"
                    ry="4.4"
                    fill="rgba(0,229,255,0.18)"
                    stroke={opt.eye}
                    strokeWidth="1.7"
                  />
                  <circle ref={leftPupilRef} cx="41.5" cy="46.5" r="2.2" fill={opt.eye} />
                  <circle cx="40.3" cy="45.2" r="0.9" fill="#FFFFFF" />
                </g>

                {/* Right Optical Lens */}
                <g ref={rightEyeGroupRef}>
                  <ellipse
                    cx="58.5"
                    cy="46.5"
                    rx="5.2"
                    ry="4.4"
                    fill="rgba(0,229,255,0.18)"
                    stroke={opt.eye}
                    strokeWidth="1.7"
                  />
                  <circle ref={rightPupilRef} cx="58.5" cy="46.5" r="2.2" fill={opt.eye} />
                  <circle cx="57.3" cy="45.2" r="0.9" fill="#FFFFFF" />
                </g>

                {/* Sculpted Obsidian Eyelid Masks (Focused / Curious / Sleepy / Happy ^ ^ Arcs!) */}
                <rect
                  ref={leftLidTopRef}
                  x="33.5"
                  y="36.2"
                  width="16"
                  height="6.2"
                  rx="1.5"
                  fill="#04070E"
                />
                <rect
                  ref={rightLidTopRef}
                  x="50.5"
                  y="36.2"
                  width="16"
                  height="6.2"
                  rx="1.5"
                  fill="#04070E"
                />
                <ellipse ref={leftLidBotRef} cx="41.5" cy="56.5" rx="6.8" ry="4.4" fill="#04070E" />
                <ellipse ref={rightLidBotRef} cx="58.5" cy="56.5" rx="6.8" ry="4.4" fill="#04070E" />
              </g>
            </g>

            {/* Sliding Titanium Mandible Aperture + Glowing Plasma Emitter Core */}
            <g>
              <polygon
                points="42.5,58 57.5,58 55.8,64 44.2,64"
                fill="#03060C"
                stroke="#334155"
                strokeWidth="0.8"
              />
              {/* Incandescent Plasma Charge-Up Core Revealed as Mandibles Split Apart */}
              <g filter={`url(#${uid}-opticGlow)`}>
                <ellipse ref={jawCoreRef} cx="50" cy="61" rx="1.6" ry="0.9" fill={opt.eye} opacity="0.55" />
                <ellipse ref={jawCoreHotRef} cx="50" cy="61" rx="0" ry="0" fill="#FFFCE6" opacity="0" />
              </g>
              {/* Left & Right Articulated Titanium Mandible Plates */}
              <polygon
                ref={leftJawRef}
                points="42.5,58.2 49.6,58.2 49.6,63.6 44.2,63.6"
                fill={`url(#${uid}-darkSteel)`}
                stroke={RIM_INK}
                strokeWidth="0.85"
                strokeLinejoin="round"
              />
              <polygon
                ref={rightJawRef}
                points="50.4,58.2 57.5,58.2 55.8,63.6 50.4,63.6"
                fill={`url(#${uid}-darkSteel)`}
                stroke={RIM_INK}
                strokeWidth="0.85"
                strokeLinejoin="round"
              />
            </g>
          </g>
        </g>

        {/* Front 4 Precision Titanium IK Spider Legs */}
        {renderLegLayer('front')}

        {/* Spawnable Holographic Mini-Desk & Computer */}
        {isDesk && (
          <g ref={deskGroupRef} style={{ pointerEvents: 'none' }}>
            <polygon
              points="26,84 74,84 80,90 20,90"
              fill={`url(#${uid}-darkSteel)`}
              stroke="#38BDF8"
              strokeWidth="1.1"
              opacity="0.95"
            />
            <line x1="26" y1="90" x2="24" y2="96" stroke="#64748B" strokeWidth="1.8" />
            <line x1="74" y1="90" x2="76" y2="96" stroke="#64748B" strokeWidth="1.8" />
            <polygon points="36,85.5 64,85.5 66,88.5 34,88.5" fill="rgba(0,229,255,0.28)" stroke="#00E5FF" strokeWidth="0.7" />
            <rect
              x="36"
              y="66"
              width="28"
              height="17"
              rx="2.5"
              fill="rgba(4, 14, 28, 0.92)"
              stroke="#00E5FF"
              strokeWidth="1.3"
              filter={`url(#${uid}-opticGlow)`}
            />
            <line ref={deskLine1Ref} x1="40" y1="70.5" x2="58" y2="70.5" stroke="#00E5FF" strokeWidth="1.5" strokeLinecap="round" />
            <line ref={deskLine2Ref} x1="40" y1="74.5" x2="54" y2="74.5" stroke="#34D399" strokeWidth="1.5" strokeLinecap="round" />
            <line ref={deskLine3Ref} x1="40" y1="78.5" x2="59" y2="78.5" stroke="#38BDF8" strokeWidth="1.5" strokeLinecap="round" />
          </g>
        )}
      </g>

      {/* Crisp Floating White Zzzs While Sleeping */}
      {isSleeping && (
        <g
          fill="#FFFFFF"
          stroke={RIM_INK}
          strokeWidth="1.8"
          paintOrder="stroke"
          fontFamily="'Inter', system-ui, sans-serif"
          fontWeight="800"
          fontSize="13"
          style={{ pointerEvents: 'none' }}
        >
          <text ref={z1Ref} x="0" y="0" opacity="0">
            Z
          </text>
          <text ref={z2Ref} x="0" y="0" opacity="0">
            z
          </text>
          <text ref={z3Ref} x="0" y="0" opacity="0">
            z
          </text>
        </g>
      )}
    </svg>
  );
};
