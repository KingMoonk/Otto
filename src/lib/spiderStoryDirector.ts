import type { SpiderEmotion } from '../../shared/types';

export interface GaitLegMeta {
  side: -1 | 1;
  index: number; // 0 = front, 1 = mid-front, 2 = mid-back, 3 = rear
  restFootX: number;
  restFootY: number;
}

export interface LivePlantedFoot {
  wx: number;
  wy: number;
  startWx: number;
  startWy: number;
  targetWx: number;
  targetWy: number;
  stepProgress: number; // 0..1 (1 = firmly planted)
  lastLiftAt: number;
  /** Slight per-leg individuality so legs never move like cloned stamps */
  jitterSeed: number;
}

export type GaitMode = 'idle' | 'creep' | 'trot' | 'sprint';

export interface AdaptiveGaitParams {
  specs: GaitLegMeta[];
  planted: LivePlantedFoot[];
  desiredWorldPoints: { x: number; y: number }[];
  speed: number;
  dt: number;
  now: number;
  /** Spider-local downward unit vector (used to lift stepping feet perpendicular to surface!) */
  downX: number;
  downY: number;
  /** Spider-local forward/right tangent vector */
  rightX: number;
  rightY: number;
  /** Shared timestamp of the most recent leg lift-off across all 8 legs */
  lastAnyLiftAtRef: { value: number };
  /** Whether Otto is creeping/stalking a story target */
  stalking?: boolean;
}

export interface AdaptiveGaitStepResult {
  mode: GaitMode;
  airborneCount: number;
  landedIndices: number[];
}

/**
 * Biological alternating tetrapod group (0 or 1):
 *   Group 0 = L0, R1, L2, R3  (diagonal support polygon!)
 *   Group 1 = R0, L1, R2, L3
 * Fixes the unnatural 4-left / 4-right synchronized bunching!
 */
export function getTetrapodGroup(side: -1 | 1, index: number): 0 | 1 {
  return ((index + (side === 1 ? 1 : 0)) % 2) as 0 | 1;
}

/**
 * Biological back-to-front metachronal ripple wave rank (0..7):
 *   L3 (0) -> R3 (1) -> L2 (2) -> R2 (3) -> L1 (4) -> R1 (5) -> L0 (6) -> R0 (7)
 */
export function getMetachronalRank(side: -1 | 1, index: number): number {
  return (3 - index) * 2 + (side === 1 ? 1 : 0);
}

/**
 * Smooth Disney Slow-In / Slow-Out cubic ease for natural, organic leg travel.
 */
function smoothStep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

/**
 * AAA Situation-Aware 8-Leg Procedural Spider Gait Coordinator (GDC / Rain World / Lucas the Spider):
 * - Slow / Stalking (`creep`): Metachronal back-to-front ripple wave (max 2 legs airborne, staggered >= 46ms,
 *   NEVER lifts adjacent same-side legs together!) — eerie, lifelike, hyper-readable arachnid creep.
 * - Cruising (`trot`): Diagonal Alternating Tetrapod (L0,R1,L2,R3 vs R0,L1,R2,L3) with micro-stagger
 *   (>= 22ms between leg lifts) so legs ripple organically rather than snapping in rigid 3+3 blocks.
 * - Sprinting (`sprint`): High-cadence staggered tetrapod with crisp touchdown settle.
 * - Idle (`idle`): Subtle individual foot re-seating when slightly stretched so the body feels alive.
 */
export function stepAdaptiveSpiderGait(params: AdaptiveGaitParams): AdaptiveGaitStepResult {
  const {
    specs,
    planted,
    desiredWorldPoints,
    speed,
    dt,
    now,
    downX,
    downY,
    lastAnyLiftAtRef,
    stalking = false,
  } = params;

  const mode: GaitMode =
    speed < 10
      ? 'idle'
      : stalking || speed < 68
        ? 'creep'
        : speed < 155
          ? 'trot'
          : 'sprint';

  const maxAirborne = mode === 'idle' ? 1 : mode === 'creep' ? 2 : mode === 'trot' ? 3 : 4;
  const minGlobalStaggerMs =
    mode === 'idle' ? 110 : mode === 'creep' ? 48 : mode === 'trot' ? 22 : 12;
  const baseThreshold =
    mode === 'idle' ? 7.2 : mode === 'creep' ? 7.6 : mode === 'trot' ? 9.2 : 10.6;
  const arcHeight =
    mode === 'idle' ? 3.8 : mode === 'creep' ? 7.2 : mode === 'trot' ? 6.6 : 5.8;
  const baseStepRate =
    mode === 'idle'
      ? 5.2
      : mode === 'creep'
        ? 5.4 + speed * 0.032
        : mode === 'trot'
          ? 7.2 + speed * 0.042
          : 10.5 + speed * 0.045;

  // 1. Advance currently stepping legs with Disney slow-in/slow-out + subtle touchdown settle
  let airborneCount = 0;
  const landedIndices: number[] = [];

  for (let i = 0; i < specs.length; i++) {
    const pf = planted[i];
    const target = desiredWorldPoints[i];
    if (!pf || !target) continue;

    if (pf.stepProgress < 1) {
      const rate = Math.max(4.5, Math.min(16.5, baseStepRate * (0.92 + pf.jitterSeed * 0.16)));
      const prevP = pf.stepProgress;
      pf.stepProgress = Math.min(1, pf.stepProgress + dt * rate);
      const t = pf.stepProgress;
      const eased = smoothStep(t);
      // Slight subtle anticipation hover in first 15%, high graceful parabolic arc, crisp touchdown
      const lift = Math.sin(Math.pow(t, 0.88) * Math.PI) * arcHeight;
      pf.wx = pf.startWx + (pf.targetWx - pf.startWx) * eased - downX * lift;
      pf.wy = pf.startWy + (pf.targetWy - pf.startWy) * eased - downY * lift;

      if (prevP < 1 && pf.stepProgress >= 1) {
        pf.wx = pf.targetWx;
        pf.wy = pf.targetWy;
        landedIndices.push(i);
      } else {
        airborneCount++;
      }
    }
  }

  // 2. Rank candidate legs that want to step (stretch + biological wave priority!)
  const candidates: { idx: number; score: number; dist: number }[] = [];
  for (let i = 0; i < specs.length; i++) {
    const pf = planted[i];
    const spec = specs[i];
    const target = desiredWorldPoints[i];
    if (!pf || !spec || !target) continue;
    if (pf.stepProgress < 1) continue;

    const dist = Math.hypot(target.x - pf.wx, target.y - pf.wy);
    // Emergency snap if body teleported/jumped far away
    if (dist > 38) {
      pf.wx = target.x;
      pf.wy = target.y;
      continue;
    }

    const legThreshold = baseThreshold * (0.88 + pf.jitterSeed * 0.24);
    if (dist < legThreshold) continue;

    // Never lift an adjacent same-side leg while its neighbor is still early/mid swing!
    const adjacentSameSideAirborne = specs.some((other, oi) => {
      if (oi === i) return false;
      if (other.side !== spec.side) return false;
      if (Math.abs(other.index - spec.index) !== 1) return false;
      return planted[oi] && planted[oi].stepProgress < 0.78;
    });
    if (adjacentSameSideAirborne && dist < legThreshold * 2.15) continue;

    // Opposite-tetrapod stability check (allows slight natural overlap > 62% progress for fluid motion)
    const myTetrapod = getTetrapodGroup(spec.side, spec.index);
    const oppositeEarlySwing = specs.some((other, oi) => {
      if (oi === i) return false;
      const otherTetrapod = getTetrapodGroup(other.side, other.index);
      if (otherTetrapod === myTetrapod) return false;
      return planted[oi] && planted[oi].stepProgress < (mode === 'creep' ? 0.52 : 0.64);
    });
    if (oppositeEarlySwing && dist < legThreshold * 2.35) continue;

    // Priority score: stretched legs first, biased by back-to-front metachronal wave in creep mode!
    const waveBias = mode === 'creep' ? (7 - getMetachronalRank(spec.side, spec.index)) * 1.15 : 0;
    const cooldownBonus = Math.min(3, (now - pf.lastLiftAt) / 220);
    candidates.push({ idx: i, score: dist + waveBias + cooldownBonus, dist });
  }

  candidates.sort((a, b) => b.score - a.score);

  // 3. Trigger at most 1 new lift-off per stagger window so legs ripple one-by-one (never rigid 3+3 blocks!)
  for (let c = 0; c < candidates.length && airborneCount < maxAirborne; c++) {
    const cand = candidates[c];
    const emergency = cand.dist > baseThreshold * 2.25;
    if (!emergency && now - lastAnyLiftAtRef.value < minGlobalStaggerMs) {
      break;
    }
    const pf = planted[cand.idx];
    const target = desiredWorldPoints[cand.idx];
    pf.startWx = pf.wx;
    pf.startWy = pf.wy;
    pf.targetWx = target.x;
    pf.targetWy = target.y;
    pf.stepProgress = 0;
    pf.lastLiftAt = now;
    lastAnyLiftAtRef.value = now;
    airborneCount++;
    // Stagger one initiation per frame unless emergency stretch
    if (!emergency) break;
  }

  return { mode, airborneCount, landedIndices };
}

export interface FeetBodyDynamics {
  /** Smooth vertical body suspension offset (SVG units, negative = lifted, positive = dipped) */
  bobY: number;
  /** Terrain-following organic pitch/roll tilt in degrees derived from left vs right planted feet */
  slopeTiltDeg: number;
  /** Subtle lateral weight shift toward the planted support polygon (SVG units) */
  weightShiftX: number;
}

/**
 * Computes organic pelvis/body suspension from the 8 live planted feet (Rain World / GDC method):
 * instead of dragging legs under a rigid sprite card, the body tilts across uneven text ledges,
 * dips with stride weight transfer, and shifts toward whichever feet are planted!
 */
export function computeFeetDrivenBodyDynamics(params: {
  specs: GaitLegMeta[];
  localTargets: { x: number; y: number }[];
  planted: LivePlantedFoot[];
  now: number;
}): FeetBodyDynamics {
  const { specs, localTargets, planted, now } = params;
  if (localTargets.length !== specs.length) {
    return { bobY: 0, slopeTiltDeg: 0, weightShiftX: 0 };
  }

  let leftSumY = 0;
  let leftN = 0;
  let rightSumY = 0;
  let rightN = 0;
  let totalDevY = 0;
  let plantedCount = 0;
  let plantedCenterX = 0;

  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const loc = localTargets[i];
    const pf = planted[i];
    const isPlanted = !pf || pf.stepProgress >= 0.85;
    if (isPlanted) {
      plantedCount++;
      plantedCenterX += loc.x - 50;
      const devY = loc.y - spec.restFootY;
      totalDevY += devY;
      if (spec.side === -1) {
        leftSumY += loc.y;
        leftN++;
      } else {
        rightSumY += loc.y;
        rightN++;
      }
    }
  }

  const avgDevY = plantedCount > 0 ? totalDevY / plantedCount : 0;
  const slopeDiff = leftN > 0 && rightN > 0 ? rightSumY / rightN - leftSumY / leftN : 0;
  const slopeTiltDeg = Math.max(-14, Math.min(14, slopeDiff * 0.58));

  // Subtle living breath + stride dip when fewer feet support weight
  const airborneRatio = (specs.length - plantedCount) / specs.length;
  const breath = Math.sin(now * 0.0028) * 1.15;
  const bobY = Math.max(-5.5, Math.min(6.0, avgDevY * 0.28 + airborneRatio * 2.2 + breath));
  const weightShiftX =
    plantedCount > 0 ? Math.max(-3.2, Math.min(3.2, (plantedCenterX / plantedCount) * 0.09)) : 0;

  return { bobY, slopeTiltDeg, weightShiftX };
}

// =========================================================================
// Pixar / Disney 4-Act Micro-Storyline Director
// =========================================================================

export type StoryArcKind =
  | 'scholar_inspect'
  | 'acrobat_voyage'
  | 'mischievous_spark'
  | 'stream_watcher'
  | 'cozy_nest';

export type StoryAct = 'notice' | 'approach' | 'interact' | 'resolve';

export interface StoryTargetPoint {
  x: number;
  y: number;
  kind: 'text' | 'stream' | 'divider' | 'high_ledge' | 'cursor' | 'quiet_corner';
  label?: string;
}

export interface StoryDirective {
  arc: StoryArcKind;
  act: StoryAct;
  emotion: SpiderEmotion;
  /** True when the spider should creep slowly with metachronal wave gait */
  stalking: boolean;
  /** Optional look-at point for curious head tilt & eye focus */
  lookAt?: { x: number; y: number };
  /** Optional target destination to walk/climb/swing toward */
  moveTo?: { x: number; y: number };
  /** High-level physical beat to trigger once on entering an act */
  triggerBeat?:
    | 'curious_tilt'
    | 'anticipation_crouch'
    | 'front_leg_probe'
    | 'silk_swing'
    | 'mini_desk'
    | 'fire_mischief'
    | 'tazer_mischief'
    | 'flee_stream'
    | 'visor_groom'
    | 'cozy_sleep';
}

export interface StoryWorldContext {
  now: number;
  spiderX: number;
  spiderY: number;
  isStreaming: boolean;
  /** Bounding box of active streaming text bubble (if Ollama is currently streaming) */
  streamingBox: { left: number; top: number; right: number; bottom: number } | null;
  /** True if newly streamed text expanded directly into or within ~26px of Otto! */
  streamThreatClose: boolean;
  /** Nearest stable older text line safely above/away from streaming growth */
  stableOldTextTarget: { x: number; y: number } | null;
  /** Interesting text/code line to inspect */
  interestingTextTarget: { x: number; y: number } | null;
  /** High overhead ledge or wall for an acrobatic silk voyage */
  highVoyageTarget: { x: number; y: number } | null;
  /** Nearby solid divider for mischievous investigation */
  dividerTarget: { x: number; y: number } | null;
  /** Recent user mouse cursor position (if active in last 6s) */
  cursorTarget: { x: number; y: number } | null;
  /** Quiet corner ledge for cozy nap arc */
  quietCorner: { x: number; y: number };
  /** Normalized energy 0..1 */
  energy: number;
}

/**
 * Stateful Pixar/Disney 4-Act Micro-Storyline Director:
 * Orchestrates purposeful, expressive 12–24s character arcs (Notice -> Approach -> Interact -> Resolve)
 * and interrupts immediately with startled flee/watch stories when live streaming text approaches Otto!
 */
export class SpiderStoryDirector {
  public currentArc: StoryArcKind = 'scholar_inspect';
  public currentAct: StoryAct = 'notice';
  public target: StoryTargetPoint | null = null;
  private actStartedAt = 0;
  private actDurationMs = 1800;
  private beatEmittedForAct = false;
  private arcsCompletedSinceRest = 0;
  private lastArcKind: StoryArcKind | null = null;
  private lastFleeAt = 0;

  constructor(now = 0) {
    this.actStartedAt = now;
  }

  public startArc(arc: StoryArcKind, target: StoryTargetPoint, now: number): void {
    this.currentArc = arc;
    this.currentAct = 'notice';
    this.target = target;
    this.actStartedAt = now;
    this.beatEmittedForAct = false;
    this.actDurationMs =
      arc === 'stream_watcher'
        ? 900
        : arc === 'mischievous_spark'
          ? 1450
          : arc === 'acrobat_voyage'
            ? 1200
            : 1600;
  }

  private advanceAct(nextAct: StoryAct, durationMs: number, now: number): void {
    this.currentAct = nextAct;
    this.actStartedAt = now;
    this.actDurationMs = durationMs;
    this.beatEmittedForAct = false;
  }

  public pickNextArc(ctx: StoryWorldContext): void {
    const { now } = ctx;

    // Priority 1: Live Ollama streaming -> enter the interactive Stream Watcher story!
    if (ctx.isStreaming && ctx.streamingBox) {
      const lookX = (ctx.streamingBox.left + ctx.streamingBox.right) * 0.5;
      const lookY = ctx.streamingBox.bottom;
      const safePerch = ctx.stableOldTextTarget || {
        x: Math.max(80, ctx.streamingBox.left - 48),
        y: Math.max(96, ctx.streamingBox.top - 22),
      };
      this.startArc(
        'stream_watcher',
        { x: safePerch.x, y: safePerch.y, kind: 'stream', label: `${Math.round(lookX)},${Math.round(lookY)}` },
        now
      );
      return;
    }

    // Priority 2: Cozy Nest after 4-5 energetic story arcs or low energy
    if (this.arcsCompletedSinceRest >= 4 || ctx.energy < 0.25) {
      this.arcsCompletedSinceRest = 0;
      this.startArc('cozy_nest', { ...ctx.quietCorner, kind: 'quiet_corner' }, now);
      return;
    }

    // Priority 3: Build a varied weighted pool avoiding repeating the exact same story twice
    const options: { arc: StoryArcKind; target: StoryTargetPoint; weight: number }[] = [];

    if (ctx.interestingTextTarget) {
      options.push({
        arc: 'scholar_inspect',
        target: { ...ctx.interestingTextTarget, kind: 'text' },
        weight: this.lastArcKind === 'scholar_inspect' ? 1 : 4,
      });
    }
    if (ctx.highVoyageTarget) {
      options.push({
        arc: 'acrobat_voyage',
        target: { ...ctx.highVoyageTarget, kind: 'high_ledge' },
        weight: this.lastArcKind === 'acrobat_voyage' ? 1 : 3,
      });
    }
    if (ctx.dividerTarget || ctx.interestingTextTarget) {
      options.push({
        arc: 'mischievous_spark',
        target: ctx.dividerTarget
          ? { ...ctx.dividerTarget, kind: 'divider' }
          : { ...ctx.interestingTextTarget!, kind: 'text' },
        weight: this.lastArcKind === 'mischievous_spark' ? 0.5 : 2.2,
      });
    }
    if (ctx.cursorTarget) {
      options.push({
        arc: 'scholar_inspect',
        target: { ...ctx.cursorTarget, kind: 'cursor' },
        weight: 2.4,
      });
    }

    if (options.length === 0) {
      this.startArc('cozy_nest', { ...ctx.quietCorner, kind: 'quiet_corner' }, now);
      return;
    }

    const totalW = options.reduce((s, o) => s + o.weight, 0);
    let r = Math.random() * totalW;
    let picked = options[0];
    for (const opt of options) {
      r -= opt.weight;
      if (r <= 0) {
        picked = opt;
        break;
      }
    }
    this.startArc(picked.arc, picked.target, now);
  }

  /**
   * Evaluates the current Pixar story beat (~4-10x/sec or on demand) and returns
   * the expressive directive for Otto's eyes, gait, curiosity tilt, and physical actions.
   */
  public tick(ctx: StoryWorldContext): StoryDirective {
    const { now } = ctx;

    // Immediate Startled Interrupt: Newly streamed text is expanding directly into Otto!
    if (ctx.streamThreatClose && now - this.lastFleeAt > 1700) {
      this.lastFleeAt = now;
      const safe = ctx.stableOldTextTarget || ctx.quietCorner;
      this.currentArc = 'stream_watcher';
      this.currentAct = 'approach';
      this.target = { x: safe.x, y: safe.y, kind: 'stream' };
      this.actStartedAt = now;
      this.actDurationMs = 2400;
      this.beatEmittedForAct = true;
      return {
        arc: 'stream_watcher',
        act: 'approach',
        emotion: 'startled',
        stalking: false,
        lookAt: ctx.streamingBox
          ? { x: (ctx.streamingBox.left + ctx.streamingBox.right) * 0.5, y: ctx.streamingBox.bottom }
          : undefined,
        moveTo: safe,
        triggerBeat: 'flee_stream',
      };
    }

    // If streaming starts while we're in a calm arc, smoothly pivot into Stream Watcher!
    if (ctx.isStreaming && ctx.streamingBox && this.currentArc !== 'stream_watcher') {
      this.pickNextArc(ctx);
    }

    if (!this.target) {
      this.pickNextArc(ctx);
    }

    const elapsed = now - this.actStartedAt;
    const distToTarget = this.target
      ? Math.hypot(this.target.x - ctx.spiderX, this.target.y - ctx.spiderY)
      : 0;

    // Act transitions
    if (this.currentAct === 'notice' && elapsed >= this.actDurationMs) {
      this.advanceAct('approach', this.currentArc === 'acrobat_voyage' ? 1800 : 4800, now);
    } else if (
      this.currentAct === 'approach' &&
      (distToTarget < 34 || elapsed >= this.actDurationMs)
    ) {
      const interactDur =
        this.currentArc === 'stream_watcher'
          ? 5200
          : this.currentArc === 'cozy_nest'
            ? 8500
            : this.currentArc === 'mischievous_spark'
              ? 2800
              : 3800;
      this.advanceAct('interact', interactDur, now);
    } else if (this.currentAct === 'interact') {
      // Keep watching live streaming text as long as Ollama is actively streaming!
      const stayWatching = this.currentArc === 'stream_watcher' && ctx.isStreaming;
      if (!stayWatching && elapsed >= this.actDurationMs) {
        this.advanceAct('resolve', 2100, now);
      }
    } else if (this.currentAct === 'resolve' && elapsed >= this.actDurationMs) {
      this.lastArcKind = this.currentArc;
      if (this.currentArc !== 'cozy_nest') this.arcsCompletedSinceRest++;
      this.pickNextArc(ctx);
    }

    const shouldEmit = !this.beatEmittedForAct;
    if (shouldEmit) this.beatEmittedForAct = true;

    const tgt = this.target!;
    const streamLook =
      ctx.streamingBox
        ? { x: (ctx.streamingBox.left + ctx.streamingBox.right) * 0.5, y: ctx.streamingBox.bottom }
        : { x: tgt.x, y: tgt.y };

    // Return rich, readable Disney/Pixar directive per Arc + Act
    switch (this.currentArc) {
      case 'scholar_inspect':
        if (this.currentAct === 'notice') {
          return {
            arc: this.currentArc,
            act: 'notice',
            emotion: 'curious',
            stalking: true,
            lookAt: { x: tgt.x, y: tgt.y },
            triggerBeat: shouldEmit ? 'curious_tilt' : undefined,
          };
        }
        if (this.currentAct === 'approach') {
          return {
            arc: this.currentArc,
            act: 'approach',
            emotion: 'curious',
            stalking: true,
            lookAt: { x: tgt.x, y: tgt.y },
            moveTo: { x: tgt.x, y: tgt.y },
          };
        }
        if (this.currentAct === 'interact') {
          return {
            arc: this.currentArc,
            act: 'interact',
            emotion: 'focused',
            stalking: true,
            lookAt: { x: tgt.x, y: tgt.y },
            triggerBeat: shouldEmit
              ? Math.random() < 0.34
                ? 'mini_desk'
                : 'front_leg_probe'
              : undefined,
          };
        }
        return {
          arc: this.currentArc,
          act: 'resolve',
          emotion: 'happy',
          stalking: false,
          triggerBeat: shouldEmit ? 'visor_groom' : undefined,
        };

      case 'acrobat_voyage':
        if (this.currentAct === 'notice') {
          return {
            arc: this.currentArc,
            act: 'notice',
            emotion: 'curious',
            stalking: true,
            lookAt: { x: tgt.x, y: tgt.y },
            triggerBeat: shouldEmit ? 'anticipation_crouch' : undefined,
          };
        }
        if (this.currentAct === 'approach') {
          return {
            arc: this.currentArc,
            act: 'approach',
            emotion: 'focused',
            stalking: false,
            lookAt: { x: tgt.x, y: tgt.y },
            triggerBeat: shouldEmit ? 'silk_swing' : undefined,
          };
        }
        if (this.currentAct === 'interact') {
          return {
            arc: this.currentArc,
            act: 'interact',
            emotion: 'happy',
            stalking: false,
            lookAt: { x: tgt.x, y: tgt.y },
          };
        }
        return {
          arc: this.currentArc,
          act: 'resolve',
          emotion: 'smug',
          stalking: false,
          triggerBeat: shouldEmit ? 'visor_groom' : undefined,
        };

      case 'mischievous_spark':
        if (this.currentAct === 'notice') {
          return {
            arc: this.currentArc,
            act: 'notice',
            emotion: 'smug',
            stalking: true,
            lookAt: { x: tgt.x, y: tgt.y },
            triggerBeat: shouldEmit ? 'curious_tilt' : undefined,
          };
        }
        if (this.currentAct === 'approach') {
          return {
            arc: this.currentArc,
            act: 'approach',
            emotion: 'smug',
            stalking: true,
            lookAt: { x: tgt.x, y: tgt.y },
            moveTo: { x: tgt.x, y: tgt.y },
          };
        }
        if (this.currentAct === 'interact') {
          return {
            arc: this.currentArc,
            act: 'interact',
            emotion: 'focused',
            stalking: false,
            lookAt: { x: tgt.x, y: tgt.y },
            triggerBeat: shouldEmit
              ? Math.random() < 0.45
                ? 'tazer_mischief'
                : 'fire_mischief'
              : undefined,
          };
        }
        return {
          arc: this.currentArc,
          act: 'resolve',
          emotion: 'smug',
          stalking: false,
          moveTo: ctx.stableOldTextTarget || ctx.quietCorner,
        };

      case 'stream_watcher':
        if (this.currentAct === 'notice') {
          return {
            arc: this.currentArc,
            act: 'notice',
            emotion: 'startled',
            stalking: false,
            lookAt: streamLook,
            triggerBeat: shouldEmit ? 'curious_tilt' : undefined,
          };
        }
        if (this.currentAct === 'approach') {
          return {
            arc: this.currentArc,
            act: 'approach',
            emotion: 'curious',
            stalking: false,
            lookAt: streamLook,
            moveTo: { x: tgt.x, y: tgt.y },
          };
        }
        if (this.currentAct === 'interact') {
          return {
            arc: this.currentArc,
            act: 'interact',
            emotion: 'curious',
            stalking: true,
            lookAt: streamLook,
            triggerBeat: shouldEmit ? 'front_leg_probe' : undefined,
          };
        }
        return {
          arc: this.currentArc,
          act: 'resolve',
          emotion: 'happy',
          stalking: true,
          lookAt: streamLook,
          moveTo: ctx.interestingTextTarget || undefined,
        };

      case 'cozy_nest':
      default:
        if (this.currentAct === 'notice') {
          return {
            arc: 'cozy_nest',
            act: 'notice',
            emotion: 'sleepy',
            stalking: true,
            lookAt: { x: tgt.x, y: tgt.y },
          };
        }
        if (this.currentAct === 'approach') {
          return {
            arc: 'cozy_nest',
            act: 'approach',
            emotion: 'sleepy',
            stalking: true,
            moveTo: { x: tgt.x, y: tgt.y },
          };
        }
        if (this.currentAct === 'interact') {
          return {
            arc: 'cozy_nest',
            act: 'interact',
            emotion: 'sleepy',
            stalking: true,
            triggerBeat: shouldEmit ? 'cozy_sleep' : undefined,
          };
        }
        return {
          arc: 'cozy_nest',
          act: 'resolve',
          emotion: 'curious',
          stalking: false,
          triggerBeat: shouldEmit ? 'visor_groom' : undefined,
        };
    }
  }
}
