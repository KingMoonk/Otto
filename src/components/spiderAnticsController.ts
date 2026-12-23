/**
 * Runs Otto's antics on top of the roaming spider: web-zips between chat lines, dangling from the
 * ceiling on a thread, cursor hunting, desk scenes (scanner drones, perp checks, a burning computer,
 * leaving with a bundle of papers), static zaps on typed letters, the jetpack (spiderJetpackAntic),
 * and maintenance mode on the input box while the model works.
 *
 * The overlay owns the spider's physics; this module is handed the physics object each frame and
 * either nudges it (targets, speed caps, look direction) or, during a scripted move, drives it
 * outright (kinematic). Everything here is drawn on the overlay's silk canvas (pointer-events none):
 * no real text, caret, input, pointer or app state is ever changed.
 */

import type { SpiderEmotion } from '../../shared/types';
import {
  createFlutterPaper,
  createHunt,
  lightningPoints,
  pickDeskEvent,
  shouldZap,
  stepFlutterPaper,
  stepHunt,
  type CursorHunt,
  type DeskEvent,
  type DocKind,
  type FlutterPaper,
} from '../lib/spiderAntics';
import {
  BAY_H,
  layoutMaintenance,
  nextRepairTask,
  panelLiftFrac,
  stepPanel,
  type BoxRect,
  type MaintenanceLayout,
  type RepairKind,
  type RepairTask,
} from '../lib/spiderMaintenance';
import {
  clampXToPlatform,
  findFloorSupport,
  findMatchingLivePlatform,
} from '../lib/spiderSurface';
import type { TypedGlyph } from '../lib/caretRect';
import type { ClipBand, FireSourceRequest } from './VolumetricFireCanvas';
import { HeatWarpLayer, type HeatSpot } from './spiderHeatWarp';
import {
  drawBay,
  drawBolt,
  drawCoverPanel,
  drawDocument,
  drawExtinguisher,
  drawHandTool,
  drawFakeCursor,
  drawThread,
} from './spiderAnticsDraw';
import {
  cancelJet,
  createJet,
  drawJet,
  dropGaps,
  fillTank,
  jetActive,
  jetAirborne,
  jetKinematic,
  jetPose,
  jetSummary,
  jetVisible,
  pickJet,
  startJetRun,
  stepJet,
  wrapUpRide,
  type JetFx,
  type JetState,
  type LetterHit,
} from './spiderJetpackAntic';

export type AnticsSurface = 'air' | 'floor' | 'leftWall' | 'rightWall' | 'ceiling' | 'web' | 'ragdoll';

export interface AnticsPlatform {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  kind: 'panel' | 'text' | 'ledge';
}

/** The parts of the overlay's spider physics this module reads and writes. */
export interface AnticsPhys {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  angVel: number;
  surface: AnticsSurface;
  currentPlatform: AnticsPlatform | null;
  lookX: number;
  lookY: number;
  moveSpeed: number;
  targetX: number;
  targetY: number;
  deskUntil: number;
  lastPointerX: number;
  lastPointerY: number;
  nextDecisionAt: number;
  curiousUntil: number;
  lastActivityAt: number;
  fallStartY: number;
  fallCatchAttempted: boolean;
  grabbed: boolean;
  sleeping: boolean;
  fireUntil: number;
}

export interface AnticsHost {
  p: AnticsPhys;
  ceilingY: number;
  foot: number;
  platforms(): AnticsPlatform[];
  /** Reduced motion / animations off. */
  calm(): boolean;
  /** The model is streaming or running tools (or the dev override is on). */
  working(): boolean;
  /** A web, rip or excavation the overlay is in the middle of (maintenance waits for it). */
  othersBusy(): boolean;
  /** Stop mischief that can stop at once (laser, /spider routine) and leave the desk. */
  interrupt(force: boolean): void;
  healSeconds(): number;
  pushFire(r: FireSourceRequest): void;
  pushDouse(x: number, y: number, r: number): void;
  droneSprite(): HTMLCanvasElement | null;
  emote(e: SpiderEmotion, ms: number): void;
  crouch(ms: number): void;
  /** Unbreached divider crossings along a quadratic web-zip path (x0,y0)->(cx,cy)->(x1,y1). */
  dividerCrossings?(x0: number, y0: number, cx: number, cy: number, x1: number, y1: number): { x: number; y: number }[];
  /** Laser a hole through the divider at (x, y): opens after ~burnMs and heals at spiderHealSeconds. */
  burnHole?(x: number, y: number, burnMs: number): void;
  /** A box-sized explosion (the drone blast, scaled down), kept inside `clip`. Visual only. */
  blastSmall?(x: number, y: number, r: number, clip: ClipBand): void;
  /** The letter painted at (x, y), if there is one. */
  charAt?(x: number, y: number): LetterHit | null;
  /** Throw the spider: it tumbles and bounces around the pane it is over. */
  fling?(vx: number, vy: number, spin: number): void;
}

/** Seconds spent lasering each divider hole before the zip flies through it. */
const BURN_S = 0.8;

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  kind: 'hot' | 'blue' | 'foam' | 'rivet' | 'slag' | 'ember';
  rot: number;
  spin: number;
}

interface Zap {
  g: TypedGlyph;
  age: number;
  life: number;
  fromX: number;
  fromY: number;
  charged: boolean;
  seed: number;
}

interface Arc {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  age: number;
  life: number;
  seed: number;
}

interface FloorPaper {
  fp: FlutterPaper;
  kind: DocKind;
  seed: number;
  floorY: number;
  floorAt: number;
  settleAge: number;
}

interface Move {
  kind: 'zip' | 'dangle' | 'maint' | 'scene';
  t: number;
  dur: number;
  windup: number;
  x0: number;
  y0: number;
  cx: number;
  cy: number;
  x1: number;
  y1: number;
  angle0: number;
  flip: number;
  plat: AnticsPlatform | null;
  anchorX: number;
  anchorY: number;
  /** Dangle: thread length, and how long it hangs at the bottom. */
  len: number;
  hold: number;
  then: 'none' | 'maint';
  /** Zip: divider holes burned on the way (checked once, at the end of the windup). */
  burnChecked?: boolean;
  holes?: { x: number; y: number }[];
  holeIdx?: number;
  /** performance.now() when the burn started / ends (0 once done). Wall-clock: the overlay's laser
   *  pose can pause the kinematic clock. */
  burnStart?: number;
  burnUntil?: number;
}

interface DeskScene {
  ev: DeskEvent;
  t: number;
  dir: number;
  seed: number;
  doc: DocKind;
  ignited: boolean;
  deskX: number;
  deskY: number;
  /** Paper position (world) this frame. */
  px: number;
  py: number;
  dx: number;
  dy: number;
  lastDouse: number;
  confirmed: boolean;
  inMaint: boolean;
}

interface MaintDrone {
  x: number;
  y: number;
  vx: number;
  vy: number;
  seed: number;
}

type MaintPhase = 'off' | 'travel' | 'open' | 'work' | 'close' | 'leave';

interface Maint {
  phase: MaintPhase;
  el: Element | null;
  box: BoxRect | null;
  layout: MaintenanceLayout | null;
  t: number;
  frame: number;
  panelIdx: number;
  task: RepairTask | null;
  taskT: number;
  prevKind: RepairKind | null;
  lastBoxRead: number;
  drones: MaintDrone[];
  welder: number;
  welderSwapAt: number;
  nextArcAt: number;
  lastDeskAt: number;
  waitSince: number;
  /** Knocked out of the box mid-job: the phase to pick back up after zipping back in. */
  resume: MaintPhase | null;
  /** Bay whose plate Otto is putting back on (its part is fixed), or null. */
  seal: number | null;
  /** Bay that just blew: fix it next. */
  urgent: number | null;
  /** When a closed plate may next blow open (performance.now ms). */
  nextBlowAt: number;
  /** Per-bay heat 0..1 (warp, glow, smoke and fire out of the hole). */
  heat: number[];
  /** Which side of the job Otto stands on (+1 = job to its right). */
  side: number;
  /** Tool in Otto's hands this frame, and where its tip touches. */
  tool: ToolKind | null;
  tipX: number;
  tipY: number;
  /** Body lean into the job (deg). */
  lean: number;
}

export type ToolKind = 'screwdriver' | 'wrench' | 'torch' | 'probe' | 'pliers';

export interface AnticsState {
  move: Move | null;
  hunt: CursorHunt | null;
  /** Speed cap the floor walker must respect (Infinity = none). */
  huntCap: number;
  lookAt: { x: number; y: number } | null;
  lastHuntAt: number;
  lastZipAt: number;
  lastDangleAt: number;
  zaps: Zap[];
  lastZapAt: number;
  arcs: Arc[];
  particles: Particle[];
  papers: FloorPaper[];
  carry: { count: number; nextAt: number; until: number } | null;
  desk: DeskScene | null;
  deskSessionSeen: number;
  lastComputerFireAt: number;
  lastLeaveAt: number;
  maint: Maint;
  pointer: { x: number; y: number; t: number; speed: number; movedAt: number; inside: boolean; down: boolean };
  jet: JetState;
  cocoon: { x: number; y: number; age: number } | null;
  scratch: number[];
  t: number;
  heatWarp: HeatWarpLayer;
  /** The overlay root the heat shimmer divs live in (learned from the silk canvas). */
  heatParent: HTMLElement | null;
}

const MAX_PARTICLES = 320;
const MAX_PAPERS = 24;

export function createAntics(): AnticsState {
  const now = performance.now();
  return {
    move: null,
    hunt: null,
    huntCap: Infinity,
    lookAt: null,
    lastHuntAt: now - 20_000,
    lastZipAt: 0,
    lastDangleAt: 0,
    zaps: [],
    lastZapAt: 0,
    arcs: [],
    particles: [],
    papers: [],
    carry: null,
    desk: null,
    deskSessionSeen: 0,
    lastComputerFireAt: now - 30_000,
    lastLeaveAt: now - 20_000,
    maint: {
      phase: 'off',
      el: null,
      box: null,
      layout: null,
      t: 0,
      frame: 0,
      panelIdx: 0,
      task: null,
      taskT: 0,
      prevKind: null,
      lastBoxRead: 0,
      drones: [],
      welder: 0,
      welderSwapAt: 0,
      nextArcAt: 0,
      lastDeskAt: 0,
      waitSince: 0,
      resume: null,
      seal: null,
      urgent: null,
      nextBlowAt: 0,
      heat: [],
      side: 1,
      tool: null,
      tipX: 0,
      tipY: 0,
      lean: 0,
    },
    pointer: { x: 0, y: 0, t: 0, speed: 0, movedAt: -1e9, inside: false, down: false },
    jet: createJet(now),
    cocoon: null,
    scratch: [],
    t: 0,
    heatWarp: new HeatWarpLayer(),
    heatParent: null,
  };
}

/** Remove the heat-shimmer DOM (overlay unmount). */
export function disposeAntics(s: AnticsState): void {
  cancelJet(s.jet);
  s.heatWarp.dispose();
}

/** Full-rate pointer speed tracking (passive; the real pointer is only ever read). */
export function attachPointerTracker(s: AnticsState): () => void {
  const onMove = (e: MouseEvent) => {
    const ptr = s.pointer;
    const now = performance.now();
    const dt = Math.max(1, now - ptr.t);
    const inst = (Math.hypot(e.clientX - ptr.x, e.clientY - ptr.y) / dt) * 1000;
    ptr.speed = dt > 200 ? inst * 0.3 : ptr.speed * 0.55 + inst * 0.45;
    ptr.x = e.clientX;
    ptr.y = e.clientY;
    ptr.t = now;
    ptr.movedAt = now;
    ptr.inside = true;
    ptr.down = e.buttons !== 0;
  };
  const onButton = (e: MouseEvent) => {
    s.pointer.down = e.buttons !== 0;
  };
  const onLeave = () => {
    s.pointer.inside = false;
  };
  const onTextMoved = () => dropGaps(s.jet);
  const root = document.documentElement;
  window.addEventListener('mousemove', onMove, { passive: true });
  window.addEventListener('mousedown', onButton, { passive: true, capture: true });
  window.addEventListener('mouseup', onButton, { passive: true, capture: true });
  root.addEventListener('mouseleave', onLeave);
  window.addEventListener('resize', onTextMoved);
  document.addEventListener('scroll', onTextMoved, { passive: true, capture: true });
  return () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mousedown', onButton, { capture: true });
    window.removeEventListener('mouseup', onButton, { capture: true });
    root.removeEventListener('mouseleave', onLeave);
    window.removeEventListener('resize', onTextMoved);
    document.removeEventListener('scroll', onTextMoved, { capture: true });
  };
}

function maintActive(s: AnticsState): boolean {
  const ph = s.maint.phase;
  return ph === 'open' || ph === 'work' || ph === 'close' || ph === 'leave';
}

/**
 * While Otto works inside the input box, clicks must go through it to the box's controls. On the
 * cursor he is under every click, so they must go through him there too.
 */
export function anticsClickThrough(s: AnticsState): boolean {
  return maintActive(s) || jetAirborne(s.jet);
}

/** Flying or riding the cursor: in front of the panes, so dividers and the window's edge don't stop him. */
export function anticsAboveLayout(s: AnticsState): boolean {
  return jetAirborne(s.jet);
}

/** Leg and jaw pose the jetpack wants this frame, or null. */
export function anticsPose(s: AnticsState, p: AnticsPhys): ReturnType<typeof jetPose> {
  return jetPose(s.jet, p);
}

/** `/spider jetpack`: eat five letters now and fly at the cursor. */
export function startJetpack(s: AnticsState): boolean {
  if (maintActive(s) || s.maint.phase === 'travel') return false;
  s.hunt = null;
  s.huntCap = Infinity;
  startJetRun(s.jet);
  return true;
}

function jetFx(s: AnticsState, host: AnticsHost): JetFx {
  return {
    spawn: (x, y, vx, vy, life, size, kind) => spawn(s, x, y, vx, vy, life, size, kind),
    burst: (x, y, n, kind, speed, up) => burst(s, x, y, n, kind, speed, up),
    zipTo: (x, line) =>
      startZip(s, host.p, x, line.top - host.foot, line, { windup: 0.16, flip: Math.random() < 0.5, ceilingY: host.ceilingY }),
  };
}

/** True while antics drive the spider: the overlay's own decision-making should stand back. */
export function anticsOwnsSpider(s: AnticsState): boolean {
  return !!s.move || !!s.hunt || jetActive(s.jet) || maintActive(s) || s.maint.phase === 'travel';
}

export function anticsBusy(s: AnticsState): boolean {
  return (
    !!s.move ||
    !!s.hunt ||
    s.zaps.length > 0 ||
    s.arcs.length > 0 ||
    s.particles.length > 0 ||
    s.papers.length > 0 ||
    !!s.carry ||
    !!s.desk ||
    s.maint.phase !== 'off' ||
    !!s.cocoon ||
    jetVisible(s.jet)
  );
}

function rand(a: number, b: number): number {
  return a + Math.random() * (b - a);
}

function spawn(s: AnticsState, x: number, y: number, vx: number, vy: number, life: number, size: number, kind: Particle['kind']): void {
  if (s.particles.length >= MAX_PARTICLES) return;
  s.particles.push({ x, y, vx, vy, age: 0, life, size, kind, rot: Math.random() * 6, spin: rand(-12, 12) });
}

function burst(s: AnticsState, x: number, y: number, n: number, kind: Particle['kind'], speed: number, up = 60): void {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = speed * (0.3 + Math.random() * 0.7);
    spawn(s, x, y, Math.cos(a) * sp, Math.sin(a) * sp - up, rand(0.25, 0.6), rand(0.8, 1.6), kind);
  }
}

function smooth(k: number): number {
  const c = Math.max(0, Math.min(1, k));
  return c * c * (3 - 2 * c);
}

function easeInOut(u: number): number {
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

/** Cancel scripted moves and hunts (e.g. the spider was grabbed). Drops a carried bundle all at once. */
export function cancelAntics(s: AnticsState, p: AnticsPhys): void {
  s.move = null;
  s.hunt = null;
  s.huntCap = Infinity;
  s.lookAt = null;
  cancelJet(s.jet);
  if (s.desk && s.desk.ev === 'computerFire') s.desk = null;
  if (s.carry) {
    for (let i = 0; i < s.carry.count; i++) dropPaper(s, p, 0.7 + Math.random() * 0.3);
    s.carry = null;
  }
  if (s.maint.phase === 'travel') s.maint.phase = 'off';
  if (maintActive(s)) {
    // Grabbed mid-repair: it will come back to finish (or close up) when released.
    s.maint.phase = 'off';
    s.maint.layout = null;
    setMaintBox(null);
  }
}

function setMaintBox(el: Element | null): void {
  (window as unknown as { __ottoMaintenanceBox?: Element | null }).__ottoMaintenanceBox = el;
}

// ------------------------------------------------------------------------------------------------
// Picking antics (called where the overlay picks its next autonomous skill)
// ------------------------------------------------------------------------------------------------

/**
 * Maybe start an antic. Returns 'handled' if one started, a skill id to bias the overlay's own
 * choice toward climbing (walls / ceiling), or null to let the overlay choose.
 */
export function pickAntic(s: AnticsState, host: AnticsHost, now: number): 'handled' | 'wall_stalk' | 'ceiling_prowl' | null {
  if (host.calm()) return null;
  const p = host.p;
  if (p.surface === 'ceiling') {
    if (now - s.lastDangleAt > 10_000 && Math.random() < 0.45 && startDangle(s, host, now)) return 'handled';
    return null;
  }
  if (p.surface === 'leftWall' || p.surface === 'rightWall') return Math.random() < 0.35 ? 'ceiling_prowl' : null;
  if (p.surface !== 'floor') return null;
  const ptr = s.pointer;
  if (pickJet(s.jet, host, ptr, jetFx(s, host), now)) return 'handled';
  if (
    now - s.lastHuntAt > 38_000 &&
    now - ptr.movedAt < 5000 &&
    Math.hypot(ptr.x - p.x, ptr.y - p.y) < 900 &&
    Math.random() < 0.16
  ) {
    s.hunt = createHunt(p.x, ptr.x, Math.random);
    s.lastHuntAt = now;
    host.emote('focused', 1400);
    return 'handled';
  }
  if (p.currentPlatform?.kind === 'text' && now - s.lastZipAt > 6000 && Math.random() < 0.32 && startLineZip(s, host, now)) {
    return 'handled';
  }
  if (Math.random() < 0.16) return 'wall_stalk';
  return null;
}

function startZip(
  s: AnticsState,
  p: AnticsPhys,
  x1: number,
  y1: number,
  plat: AnticsPlatform | null,
  opts: { windup: number; flip: boolean; ceilingY: number; then?: 'none' | 'maint' }
): void {
  const dist = Math.hypot(x1 - p.x, y1 - p.y);
  const lift = 40 + dist * 0.22;
  const cx = (p.x + x1) / 2;
  const cy = Math.max(opts.ceilingY + 16, Math.min(p.y, y1) - lift);
  s.move = {
    kind: 'zip',
    t: 0,
    dur: Math.min(1.5, 0.42 + dist / 950),
    windup: opts.windup,
    x0: p.x,
    y0: p.y,
    cx,
    cy,
    x1,
    y1,
    angle0: p.angle,
    flip: opts.flip ? (x1 >= p.x ? 1 : -1) : 0,
    plat,
    anchorX: x1,
    anchorY: Math.max(opts.ceilingY, cy - 30),
    len: 0,
    hold: 0,
    then: opts.then || 'none',
  };
}

/** Web-zip to another chat line up or down (with a flip, usually). */
function startLineZip(s: AnticsState, host: AnticsHost, now: number): boolean {
  const p = host.p;
  const footY = p.y + host.foot;
  const cur = p.currentPlatform;
  const options = host.platforms().filter((pl) => {
    if (pl.kind !== 'text' || pl === cur || pl.width < 28 || pl.top < host.ceilingY + 40) return false;
    const dy = pl.top - footY;
    const cx = Math.max(pl.left + 8, Math.min(pl.right - 8, p.x));
    return Math.abs(dy) >= 24 && Math.abs(dy) <= 230 && Math.abs(cx - p.x) < 300;
  });
  if (options.length === 0) return false;
  const pl = options[Math.floor(Math.random() * options.length)];
  const x1 = Math.max(pl.left + 8, Math.min(pl.right - 8, p.x + rand(-140, 140)));
  startZip(s, p, x1, pl.top - host.foot, pl, { windup: 0.14, flip: Math.random() < 0.65, ceilingY: host.ceilingY });
  s.lastZipAt = now;
  return true;
}

function startDangle(s: AnticsState, host: AnticsHost, now: number): boolean {
  const p = host.p;
  const maxLen = window.innerHeight - p.y - 90;
  if (maxLen < 60) return false;
  s.move = {
    kind: 'dangle',
    t: 0,
    dur: 0,
    windup: 0,
    x0: p.x,
    y0: p.y,
    cx: 0,
    cy: 0,
    x1: p.x,
    y1: p.y,
    angle0: p.angle,
    flip: 0,
    plat: null,
    anchorX: p.x,
    anchorY: host.ceilingY,
    len: Math.min(maxLen, rand(70, 190)),
    hold: rand(1.8, 3.6),
    then: 'none',
  };
  s.lastDangleAt = now;
  return true;
}

// ------------------------------------------------------------------------------------------------
// Per-frame update (call every frame, grabbed or not)
// ------------------------------------------------------------------------------------------------

export function stepAntics(s: AnticsState, host: AnticsHost, dt: number, now: number): void {
  const p = host.p;
  s.t += dt;
  s.lookAt = null;
  const ptr = s.pointer;
  if (now - ptr.t > 90) ptr.speed *= Math.pow(0.82, dt * 60);

  if (p.grabbed) {
    if (s.move || s.hunt || s.carry || jetActive(s.jet) || maintActive(s) || s.maint.phase === 'travel') cancelAntics(s, p);
  }

  stepHuntAntic(s, host, dt, now);
  stepJet(s.jet, host, ptr, jetFx(s, host), { moving: !!s.move, idle: s.maint.phase === 'off' && !s.desk }, dt, now);
  if (s.jet.lookAt && !s.move) s.lookAt = s.jet.lookAt;
  stepDesk(s, host, dt, now);
  stepCarry(s, host, now);
  stepMaint(s, host, dt, now);
  stepPapers(s, host, dt, now);
  stepParticles(s, dt);
  for (let i = s.zaps.length - 1; i >= 0; i--) {
    const z = s.zaps[i];
    z.age += dt;
    if (z.age >= z.life) s.zaps.splice(i, 1);
    else if (z.age > 0.12 && z.age - dt <= 0.12) burst(s, z.g.x + z.g.w / 2, z.g.y + z.g.h / 2, 9, Math.random() < 0.5 ? 'blue' : 'hot', 130, 30);
  }
  for (let i = s.arcs.length - 1; i >= 0; i--) {
    s.arcs[i].age += dt;
    if (s.arcs[i].age >= s.arcs[i].life) s.arcs.splice(i, 1);
  }
  if (s.cocoon) {
    s.cocoon.age += dt;
    s.cocoon.x = p.x;
    s.cocoon.y = p.y - 10;
    if (s.cocoon.age > 1.8) s.cocoon = null;
  }
}

function stepHuntAntic(s: AnticsState, host: AnticsHost, dt: number, now: number): void {
  const h = s.hunt;
  if (!h) {
    s.huntCap = Infinity;
    return;
  }
  const p = host.p;
  const committed = h.phase === 'shoot' || h.phase === 'tug' || h.phase === 'reel';
  if (host.calm() || p.sleeping || (!committed && p.surface !== 'floor') || s.maint.phase !== 'off') {
    s.hunt = null;
    s.huntCap = Infinity;
    return;
  }
  const out = stepHunt(h, { sx: p.x, sy: p.y, px: s.pointer.x, py: s.pointer.y, pointerSpeed: s.pointer.speed }, dt, Math.random);
  p.targetX = Math.max(30, Math.min(window.innerWidth - 30, out.targetX));
  p.targetY = p.y;
  p.curiousUntil = 0;
  p.nextDecisionAt = Date.now() + 1500;
  p.lastActivityAt = Date.now();
  s.huntCap = out.speedCap;
  if (out.crouch) host.crouch(140);
  s.lookAt = { x: p.x + out.lookX, y: p.y + out.lookY };
  if (out.event === 'shoot') host.emote('focused', 1600);
  if (out.event === 'hit' && h.fake) burst(s, h.fake.x, h.fake.y, 6, 'blue', 90, 10);
  if (out.event === 'caught') {
    host.emote('smug', 1800);
    s.cocoon = { x: p.x, y: p.y - 10, age: 0 };
  }
  if (h.phase === 'done') {
    s.hunt = null;
    s.huntCap = Infinity;
    p.nextDecisionAt = Date.now() + 2200;
  }
}

/** Static zap: called from the overlay's input listener with the just-typed character. */
export function zapTypedGlyph(s: AnticsState, host: AnticsHost, now: number, measure: () => TypedGlyph | null): void {
  if (!shouldZap(now, s.lastZapAt, Math.random, host.calm())) return;
  const g = measure();
  if (!g) return;
  s.lastZapAt = now;
  const p = host.p;
  const cx = g.x + g.w / 2;
  const cy = g.y + g.h / 2;
  const near = !p.grabbed && Math.hypot(p.x - cx, p.y - cy) < 560;
  s.zaps.push({
    g,
    age: 0,
    life: 0.55,
    fromX: near ? p.x : cx + rand(-30, 30),
    fromY: near ? p.y - 4 : cy - rand(38, 60),
    charged: !near,
    seed: Math.floor(Math.random() * 1e6),
  });
  if (near) host.emote('smug', 900);
}

// ------------------------------------------------------------------------------------------------
// Desk scenes
// ------------------------------------------------------------------------------------------------

function startDeskScene(s: AnticsState, host: AnticsHost, ev: DeskEvent, delay: number, inMaint: boolean): void {
  const p = host.p;
  s.desk = {
    ev,
    t: -delay,
    dir: p.lookX >= 0 ? 1 : -1,
    seed: Math.floor(Math.random() * 1e6),
    doc: Math.random() < 0.6 ? 'mugshot' : 'warplan',
    ignited: false,
    deskX: p.x,
    deskY: p.y,
    px: p.x,
    py: p.y + 5,
    dx: p.x,
    dy: p.y - 60,
    lastDouse: 0,
    confirmed: false,
    inMaint,
  };
  if (ev === 'checkPerp') s.desk.doc = 'mugshot';
}

function stepDesk(s: AnticsState, host: AnticsHost, dt: number, now: number): void {
  const p = host.p;
  const atDesk = now < p.deskUntil && p.surface === 'floor';
  // A fresh desk session: maybe run a scene in it.
  if (!s.desk && atDesk && p.deskUntil !== s.deskSessionSeen && s.maint.phase === 'off') {
    s.deskSessionSeen = p.deskUntil;
    if (Math.random() < 0.8) {
      const ev = pickDeskEvent(Math.random, {
        calm: host.calm(),
        sinceComputerFireMs: now - s.lastComputerFireAt,
        sinceLeaveMs: now - s.lastLeaveAt,
      });
      if (ev) startDeskScene(s, host, ev, rand(0.5, 1.4), false);
    }
  }
  const d = s.desk;
  if (!d) return;
  if (p.grabbed || host.calm()) {
    s.desk = null;
    return;
  }
  d.t += dt;
  if (d.t < 0) return;
  // Scenes other than the fire run at the desk: if Otto has left it, the scene is over.
  if (d.ev !== 'computerFire' && d.ev !== 'leaveWithPapers' && !atDesk) {
    s.desk = null;
    return;
  }
  const handX = p.x + d.dir * 9;
  const handY = p.y + 2;
  const monX = p.x;
  const monY = p.y + 5;
  switch (d.ev) {
    case 'leaveWithPapers': {
      p.deskUntil = 0;
      s.carry = { count: 5 + Math.floor(Math.random() * 5), nextAt: now + 700, until: now + 15_000 };
      const w = window.innerWidth;
      p.targetX = p.x > w / 2 ? rand(60, w * 0.3) : rand(w * 0.7, w - 60);
      p.targetY = p.y;
      p.nextDecisionAt = Date.now() + 9000;
      s.lastLeaveAt = now;
      s.desk = null;
      return;
    }
    case 'digitize': {
      p.deskUntil = Math.max(p.deskUntil, now + 800);
      const t = d.t;
      // Hand the sheet up to a drone, which holds it in a tractor beam, scans it, and it burns away.
      const hoverX = handX + d.dir * 4;
      const hoverY = p.y - 34;
      if (t < 0.5) {
        const k = smooth(t / 0.5);
        d.px = monX + (handX - monX) * k;
        d.py = monY + (handY - monY) * k;
      } else if (t < 1.2) {
        d.px = handX;
        d.py = handY;
      } else if (t < 1.6) {
        const k = smooth((t - 1.2) / 0.4);
        d.px = handX + (hoverX - handX) * k;
        d.py = handY + (hoverY + 14 - handY) * k;
      } else {
        d.px = hoverX + Math.sin(t * 3) * 0.6;
        d.py = hoverY + 14 + Math.sin(t * 2.3) * 0.8;
      }
      if (t < 1.1) {
        const k = smooth(t / 1.1);
        const startX = p.x - d.dir * 40;
        d.dx = startX + (hoverX - startX) * k;
        d.dy = p.y - 70 + (hoverY - (p.y - 70)) * k;
      } else if (t < 3.6) {
        d.dx = hoverX + Math.sin(t * 2.1) * 1.2;
        d.dy = hoverY + Math.sin(t * 3.1) * 1.4;
      } else {
        const k = smooth((t - 3.6) / 0.9);
        d.dx = hoverX + d.dir * 30 * k;
        d.dy = hoverY - 60 * k;
      }
      if (t >= 2.9 && !d.ignited) {
        d.ignited = true;
        host.pushFire({ x: d.px, y: d.py + 6, w: 7, seconds: 1.7, intensity: 0.5, ash: true });
      }
      if (d.ignited && Math.random() < dt * 30) {
        const burnY = d.py + 6 - 12 * Math.min(1, (t - 2.9) / 1.5);
        spawn(s, d.px + rand(-4, 4), burnY, rand(-15, 15), rand(-50, -20), rand(0.5, 1.1), rand(0.8, 1.6), 'ember');
      }
      s.lookAt = t < 1.6 ? { x: d.px, y: d.py } : { x: d.dx, y: d.dy };
      if (t > 4.6) s.desk = null;
      return;
    }
    case 'checkPerp': {
      p.deskUntil = Math.max(p.deskUntil, now + 800);
      const t = d.t;
      const readX = p.x + d.dir * 14;
      const readY = p.y - 6;
      const k = t < 0.5 ? smooth(t / 0.5) : t > 3.9 ? 1 - smooth((t - 3.9) / 0.5) : 1;
      d.px = monX + (readX - monX) * k;
      d.py = monY + (readY - monY) * k;
      const lookingAtPerp = (t > 1.6 && t < 2.4) || (t > 2.9 && t < 3.8);
      s.lookAt = lookingAtPerp ? { x: s.pointer.x, y: s.pointer.y } : { x: d.px, y: d.py };
      if (t > 2.9 && !d.confirmed) {
        d.confirmed = true;
        host.emote('focused', 1100);
      }
      if (t > 4.5) s.desk = null;
      return;
    }
    case 'computerFire': {
      const t = d.t;
      if (!s.move || s.move.kind !== 'scene') {
        if (t > 0.05) {
          // Interrupted (grabbed, or something else took over).
          s.desk = null;
          return;
        }
        // Start: the monitor catches fire, Otto jumps back from its desk.
        d.deskX = p.x;
        d.deskY = p.y;
        p.deskUntil = 0;
        s.move = { ...blankMove('scene'), x0: p.x, y0: p.y };
        host.pushFire({ x: monX, y: monY - 1, w: 9, seconds: 7, intensity: 1 });
        host.emote('startled', 1000);
        s.lastComputerFireAt = now;
      }
      const liveSupport = d.inMaint
        ? null
        : findFloorSupport(d.deskX, d.deskY + host.foot, host.platforms(), 12);
      if (!d.inMaint && !liveSupport) {
        // The text/ledge beneath the desk vanished or scrolled away: never hover in mid-air.
        s.move = null;
        s.desk = null;
        p.surface = 'air';
        p.currentPlatform = null;
        p.fallStartY = p.y;
        p.fallCatchAttempted = false;
        return;
      }
      const rawBackX = d.deskX - d.dir * 26;
      const rawSprayX = d.deskX - d.dir * 17;
      const backX = liveSupport ? clampXToPlatform(rawBackX, liveSupport, 5) : rawBackX;
      const sprayX = liveSupport ? clampXToPlatform(rawSprayX, liveSupport, 5) : rawSprayX;
      let x = d.deskX;
      let yOff = 0;
      if (t < 0.45) {
        const k = smooth(t / 0.45);
        x = d.deskX + (backX - d.deskX) * k;
        yOff = -Math.sin(k * Math.PI) * 9;
      } else if (t < 1.4) x = backX;
      else if (t < 1.8) x = backX + (sprayX - backX) * smooth((t - 1.4) / 0.4);
      else if (t < 4.4) x = sprayX;
      else if (t < 5.2) x = sprayX + (d.deskX - sprayX) * smooth((t - 4.4) / 0.8);
      p.vx = (x - p.x) / Math.max(dt, 1e-3);
      p.x = x;
      p.y = d.deskY + yOff;
      p.moveSpeed = Math.min(80, Math.abs(p.vx));
      p.surface = 'floor';
      if (liveSupport) p.currentPlatform = liveSupport;
      p.angle = 0;
      p.lastActivityAt = Date.now();
      s.lookAt = { x: d.deskX, y: d.deskY };
      if (t >= 1.8 && t < 4.2) {
        // Extinguisher spray: a widening cone of white particles onto the fire.
        const nx = p.x + d.dir * 8;
        const ny = p.y - 4;
        for (let i = 0; i < 3; i++) {
          const a = Math.atan2(d.deskY + 2 - ny, d.deskX - nx) + rand(-0.32, 0.32);
          const sp = rand(110, 190);
          spawn(s, nx, ny, Math.cos(a) * sp, Math.sin(a) * sp, rand(0.6, 1.2), rand(1.5, 2.8), 'foam');
        }
        if (t - d.lastDouse > 0.25) {
          d.lastDouse = t;
          host.pushDouse(d.deskX, d.deskY + 2, 18);
        }
      }
      if (t >= 5.2) {
        s.move = null;
        s.desk = null;
        p.vx = 0;
        p.moveSpeed = 0;
        // Back to work at a (slightly singed) desk.
        p.deskUntil = now + 2600;
        s.deskSessionSeen = p.deskUntil;
      }
      return;
    }
  }
}

function blankMove(kind: Move['kind']): Move {
  return {
    kind,
    t: 0,
    dur: 0,
    windup: 0,
    x0: 0,
    y0: 0,
    cx: 0,
    cy: 0,
    x1: 0,
    y1: 0,
    angle0: 0,
    flip: 0,
    plat: null,
    anchorX: 0,
    anchorY: 0,
    len: 0,
    hold: 0,
    then: 'none',
  };
}

// ------------------------------------------------------------------------------------------------
// Carrying a bundle, dropping sheets
// ------------------------------------------------------------------------------------------------

function dropPaper(s: AnticsState, p: AnticsPhys, chaos?: number): void {
  if (s.papers.length >= MAX_PAPERS) s.papers.shift();
  const dir = p.vx >= 0 ? 1 : -1;
  const fp = createFlutterPaper(p.x - dir * 5, p.y - 12, Math.random, chaos);
  fp.vx += -dir * 30 + p.vx * 0.3;
  s.papers.push({
    fp,
    kind: Math.random() < 0.55 ? 'mugshot' : 'warplan',
    seed: Math.floor(Math.random() * 1e6),
    floorY: window.innerHeight - 4,
    floorAt: 0,
    settleAge: 0,
  });
}

function stepCarry(s: AnticsState, host: AnticsHost, now: number): void {
  const c = s.carry;
  if (!c) return;
  const p = host.p;
  if (now >= c.nextAt && c.count > 0) {
    dropPaper(s, p);
    c.count--;
    // Mostly one at a time; now and then two peel off together.
    if (c.count > 0 && Math.random() < 0.2) {
      dropPaper(s, p);
      c.count--;
    }
    c.nextAt = now + rand(420, 1300);
  }
  if (c.count <= 0 || now > c.until) {
    for (let i = 0; i < c.count; i++) dropPaper(s, p, 0.8);
    s.carry = null;
  }
}

function floorUnder(host: AnticsHost, x: number, y: number): number {
  let best = window.innerHeight - 4;
  const plats = host.platforms();
  for (let i = 0; i < plats.length; i++) {
    const pl = plats[i];
    if (pl.kind === 'panel') continue;
    if (x >= pl.left && x <= pl.right && pl.top >= y - 2 && pl.top < best) best = pl.top;
  }
  return best;
}

function stepPapers(s: AnticsState, host: AnticsHost, dt: number, now: number): void {
  const heal = Math.max(2, host.healSeconds());
  for (let i = s.papers.length - 1; i >= 0; i--) {
    const pp = s.papers[i];
    if (!pp.fp.settled && now - pp.floorAt > 250) {
      pp.floorAt = now;
      pp.floorY = floorUnder(host, pp.fp.x, pp.fp.y) - 2;
    }
    stepFlutterPaper(pp.fp, dt, pp.floorY, Math.random);
    if (pp.fp.x < -40 || pp.fp.x > window.innerWidth + 40) {
      s.papers.splice(i, 1);
      continue;
    }
    if (pp.fp.settled) {
      pp.settleAge += dt;
      if (pp.settleAge > heal + 0.6) s.papers.splice(i, 1);
    }
  }
}

function stepParticles(s: AnticsState, dt: number): void {
  const ps = s.particles;
  for (let i = ps.length - 1; i >= 0; i--) {
    const q = ps[i];
    q.age += dt;
    if (q.age >= q.life) {
      ps.splice(i, 1);
      continue;
    }
    if (q.kind === 'foam') {
      q.vx *= Math.pow(0.9, dt * 60);
      q.vy = q.vy * Math.pow(0.9, dt * 60) + 25 * dt;
      q.size += dt * 5;
    } else if (q.kind === 'ember') {
      q.vy -= 10 * dt;
      q.vx += Math.sin(q.age * 9 + q.rot) * 40 * dt;
    } else {
      const g = q.kind === 'blue' ? 260 : q.kind === 'hot' ? 520 : 900;
      q.vy += g * dt;
      q.vx *= Math.pow(0.985, dt * 60);
    }
    q.x += q.vx * dt;
    q.y += q.vy * dt;
    q.rot += q.spin * dt;
  }
}

// ------------------------------------------------------------------------------------------------
// Maintenance mode
// ------------------------------------------------------------------------------------------------

let busyCache: { at: number; el: Element | null } = { at: -1e9, el: null };

/**
 * The input box whose model is mid-turn right now: its own critter reports 'thinking' or 'working'
 * (streaming, reasoning or running tools). Null when every visible box is idle. Cached for 250ms.
 */
function findBusyBox(now: number): Element | null {
  if (now - busyCache.at < 250) return busyCache.el;
  let el: Element | null = null;
  document.querySelectorAll<HTMLCanvasElement>('canvas[data-otto-critter-canvas]').forEach((c) => {
    const st = c.getAttribute('data-otto-critter-state');
    if (el || (st !== 'working' && st !== 'thinking')) return;
    const box = c.offsetParent;
    if (box && readBox(box)) el = box;
  });
  busyCache = { at: now, el };
  return el;
}

/** The input box to service: the one whose own critter says it's working, else the focused one. */
function findWorkBox(): Element | null {
  const canvases = document.querySelectorAll<HTMLCanvasElement>('canvas[data-otto-critter-canvas]');
  let best: Element | null = null;
  let bestScore = -1;
  canvases.forEach((c) => {
    const box = c.offsetParent;
    if (!box) return;
    const r = box.getBoundingClientRect();
    if (r.width < 160 || r.height < 24 || r.bottom < 60 || r.top > window.innerHeight - 10) return;
    const st = c.getAttribute('data-otto-critter-state');
    let score = 1;
    if (st === 'working' || st === 'thinking') score += 4;
    if (box.contains(document.activeElement)) score += 2;
    if (score > bestScore) {
      bestScore = score;
      best = box;
    }
  });
  return best;
}

function readBox(el: Element): BoxRect | null {
  if (!el.isConnected) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 120 || r.height < 20) return null;
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

/** How far above the box's inner bottom edge the plates sit (centre), and where Otto's feet go. */
const PLATE_LIFT = 13;
const FLOOR_INSET = 3;

/** Centre of a plate's hole: in the empty stretch of the box's bottom row, inside the box. */
function bayHome(box: BoxRect, layout: MaintenanceLayout, i: number): { x: number; y: number } {
  const b = layout.bays[i];
  return { x: box.left + b.dx + b.w / 2, y: box.bottom - PLATE_LIFT };
}

/** The empty middle of the box's bottom row: right of the mode/attach/mic buttons, left of Send. */
function plateLane(box: BoxRect): { from: number; to: number } {
  const w = box.right - box.left;
  let from = 176;
  let to = w - 62;
  if (to - from < 70) {
    from = Math.max(40, w * 0.3);
    to = w - 48;
  }
  return { from, to };
}

/** Where Otto stands inside the box (its feet on the inner bottom edge). */
function maintFloorY(box: BoxRect, foot: number): number {
  return box.bottom - FLOOR_INSET - foot;
}

/** How far to the side of a job Otto stands (its hand reaches the rest). */
const STAND = 11;

function startMaintTravel(s: AnticsState, host: AnticsHost, el: Element, box: BoxRect, now: number): void {
  const m = s.maint;
  const p = host.p;
  m.el = el;
  m.box = box;
  m.layout = layoutMaintenance(box, Math.floor(Math.random() * 1e6), plateLane(box));
  m.phase = 'travel';
  m.resume = null;
  m.seal = null;
  m.urgent = null;
  m.heat = [];
  m.nextBlowAt = 0;
  m.t = 0;
  m.frame = 0;
  m.task = null;
  m.prevKind = null;
  m.lastDeskAt = now;
  m.tool = null;
  m.lean = 0;
  s.hunt = null;
  s.huntCap = Infinity;
  if (s.carry) {
    for (let i = 0; i < s.carry.count; i++) dropPaper(s, p, 0.8);
    s.carry = null;
  }
  if (s.desk?.ev === 'computerFire') host.pushDouse(s.desk.deskX, s.desk.deskY, 30);
  s.desk = null;
  const home = bayHome(box, m.layout, 0);
  m.side = 1;
  const x1 = Math.max(box.left + 24, Math.min(box.right - 24, home.x - STAND));
  const y1 = maintFloorY(box, host.foot);
  // Smooth hand-off: brake and turn first (windup), then shoot the line and zip over.
  startZip(s, p, x1, y1, null, { windup: 0.38, flip: Math.random() < 0.3, ceilingY: host.ceilingY, then: 'maint' });
  host.emote('focused', 1400);
}

function maintArrive(s: AnticsState, host: AnticsHost): void {
  const m = s.maint;
  const p = host.p;
  if (m.phase !== 'travel' || !m.box || !m.layout || !m.el) return;
  s.move = { ...blankMove('maint') };
  if (m.resume) {
    // Back in after being knocked out: carry on where the job left off.
    m.phase = m.resume;
    m.resume = null;
    return;
  }
  m.phase = 'open';
  m.t = 0;
  m.panelIdx = 0;
  // Two little helper drones: one lights the job, one holds parts steady.
  m.drones = [];
  for (let i = 0; i < 2; i++) {
    m.drones.push({ x: p.x, y: p.y - 6, vx: rand(-40, 40), vy: rand(-110, -70), seed: Math.random() * 100 });
  }
  setMaintBox(m.el);
}

/** Where a plate's next rivet is (world), or the plate centre if no rivet is being worked. */
function rivetWorld(box: BoxRect, layout: MaintenanceLayout, i: number): { x: number; y: number } {
  const panel = layout.panels[i];
  const bay = layout.bays[i];
  const home = bayHome(box, layout, i);
  const r = panel.rivets[Math.max(0, Math.min(panel.rivets.length - 1, panel.rivetIdx))];
  if (!r || panel.state === 'lifting' || panel.state === 'returning' || panel.state === 'off') return home;
  return { x: home.x - bay.w / 2 + r.dx, y: home.y - BAY_H / 2 + r.dy };
}

/** Pick which side of a job to stand on, with hysteresis so Otto doesn't flip-flop. */
function standFor(m: Maint, p: AnticsPhys, jobX: number, box: BoxRect): number {
  const want = p.x <= jobX ? 1 : -1;
  if (want !== m.side && Math.abs(p.x - (jobX - m.side * STAND)) > 26) m.side = want;
  let x = jobX - m.side * STAND;
  if (x < box.left + 14 || x > box.right - 14) {
    m.side = -m.side;
    x = jobX - m.side * STAND;
  }
  return x;
}

function stepMaint(s: AnticsState, host: AnticsHost, dt: number, now: number): void {
  const m = s.maint;
  const p = host.p;
  // Working = a box's model is mid-turn (or the dev override is on). Nothing else turns this on.
  const busyEl = findBusyBox(now);
  const working = !!busyEl || host.working();
  m.tool = null;
  if (m.phase !== 'open' && m.phase !== 'work' && m.phase !== 'close') s.heatWarp.hide();

  // Reduced motion / animations off: no maintenance show at all.
  if (host.calm()) {
    if (m.phase !== 'off') {
      m.phase = 'off';
      m.layout = null;
      m.drones = [];
      if (s.move?.kind === 'maint') s.move = null;
      setMaintBox(null);
    }
    return;
  }
  m.t += dt;

  if (m.phase === 'off') {
    if (!working || p.grabbed) return;
    if (jetAirborne(s.jet)) {
      // Off the cursor first.
      wrapUpRide(s.jet);
      return;
    }
    if (host.othersBusy()) {
      if (!m.waitSince) m.waitSince = now;
      // Let a web or rip in progress finish, but don't wait forever on a stuck task.
      if (now - m.waitSince < 6000) {
        host.interrupt(false);
        return;
      }
      host.interrupt(true);
    }
    m.waitSince = 0;
    const el = busyEl || findWorkBox();
    const box = el ? readBox(el) : null;
    if (!el || !box) return;
    host.interrupt(false);
    s.move = null;
    cancelJet(s.jet);
    startMaintTravel(s, host, el, box, now);
    return;
  }

  if (m.phase === 'travel') {
    if (!working) {
      // The turn ended before Otto got there: just land and carry on.
      m.phase = 'off';
      m.resume = null;
      m.layout = null;
      m.drones = [];
      setMaintBox(null);
      if (s.move) s.move.then = 'none';
      return;
    }
    if (!s.move || s.move.kind !== 'zip') m.phase = 'off';
    return;
  }

  // Re-read the box: it can move (resize, layout) or disappear (panel hidden).
  if (now - m.lastBoxRead > 350 && m.el) {
    m.lastBoxRead = now;
    const box = readBox(m.el);
    if (!box || (m.el as HTMLElement).offsetParent === null) {
      m.phase = 'leave';
      m.t = 0;
    } else {
      m.box = box;
    }
  }
  const box = m.box;
  const layout = m.layout;
  if (!box || !layout) {
    m.phase = 'off';
    s.move = null;
    setMaintBox(null);
    return;
  }
  // Knocked out of the box (dragged, box moved, pane resized)? Zip back in, lasering any divider.
  if (m.phase !== 'leave' && s.move?.kind === 'maint' && !p.grabbed) {
    const fy = maintFloorY(box, host.foot);
    if (p.x < box.left - 4 || p.x > box.right + 4 || Math.abs(p.y - fy) > 30) {
      const x1 = Math.max(box.left + 24, Math.min(box.right - 24, p.x));
      m.resume = m.phase;
      m.phase = 'travel';
      m.tool = null;
      startZip(s, p, x1, fy, null, { windup: 0.2, flip: false, ceilingY: host.ceilingY, then: 'maint' });
      return;
    }
  }
  p.lastActivityAt = Date.now();
  p.sleeping = false;
  if (m.phase !== 'leave') m.frame = Math.min(1, m.frame + dt * 2.4);

  const panels = layout.panels;
  let goalX = p.x;
  let tool: ToolKind | null = null;
  let tip: { x: number; y: number } | null = null;

  if (m.phase === 'open' && !working) {
    m.phase = 'close';
    m.t = 0;
    m.panelIdx = panels.length - 1;
  } else if (m.phase === 'close' && working) {
    m.panelIdx = panels.findIndex((pn) => pn.state !== 'off');
    m.phase = m.panelIdx < 0 ? 'work' : 'open';
    if (m.panelIdx < 0) m.panelIdx = panels.length;
  }

  if (m.phase === 'open') {
    if (m.panelIdx >= panels.length) {
      m.phase = 'work';
      m.task = null;
    } else {
      const c = rivetWorld(box, layout, m.panelIdx);
      goalX = standFor(m, p, c.x, box);
      tool = panels[m.panelIdx].state === 'lifting' ? null : 'screwdriver';
      tip = c;
    }
  } else if (m.phase === 'close') {
    while (m.panelIdx >= 0 && panels[m.panelIdx].state === 'on') m.panelIdx--;
    if (m.panelIdx < 0) {
      m.phase = 'leave';
      m.t = 0;
    } else {
      const c = rivetWorld(box, layout, m.panelIdx);
      goalX = standFor(m, p, c.x, box);
      tool = panels[m.panelIdx].state === 'riveting' ? 'screwdriver' : null;
      tip = c;
    }
  }

  if (m.phase === 'work') {
    if (!working) {
      m.phase = 'close';
      m.t = 0;
      m.panelIdx = panels.length - 1;
      m.task = null;
      if (s.desk) {
        if (s.desk.ev === 'computerFire') host.pushDouse(s.desk.deskX, s.desk.deskY, 30);
        s.desk = null;
      }
      s.move = { ...blankMove('maint') };
      p.deskUntil = 0;
    } else {
      if (!m.nextBlowAt) m.nextBlowAt = now + rand(15_000, 30_000);
      if (now >= m.nextBlowAt && !s.desk) {
        // Now and then a plate that was fixed and closed blows open again.
        const cands: number[] = [];
        for (let i = 0; i < panels.length; i++) {
          const pt = layout.bays[i].parts[0];
          if (panels[i].state === 'on' && i !== m.seal && pt && !pt.broken) cands.push(i);
        }
        if (cands.length > 0) blowPlate(s, host, box, layout, cands[Math.floor(Math.random() * cands.length)], now);
        else m.nextBlowAt = now + 3000;
      }
      const sp = m.seal !== null ? panels[m.seal] : null;
      if (m.seal !== null && (!sp || sp.state === 'on')) m.seal = null;
      if (m.seal !== null && sp) {
        // Fixed: plate back on and screwed down.
        if (s.move?.kind !== 'maint') s.move = { ...blankMove('maint') };
        const c = rivetWorld(box, layout, m.seal);
        goalX = standFor(m, p, c.x, box);
        tool = sp.state === 'riveting' ? 'screwdriver' : null;
        tip = c;
      } else {
        const job = stepRepairs(s, host, box, layout, dt, now);
        goalX = job.x;
        tool = job.tool;
        tip = job.tip;
      }
    }
  }

  const atJob = Math.abs(p.x - goalX) < 3;
  // Tools come out when Otto reaches the spot; it leans into the work.
  if (tip && atJob && tool) {
    m.tool = tool;
    m.tipX = tip.x;
    m.tipY = tip.y;
  }
  const leanTarget = tip && atJob && (tool || (m.phase === 'work' && m.task?.kind === 'inspect')) ? m.side * 17 : 0;
  m.lean += (leanTarget - m.lean) * Math.min(1, dt * 8);
  if (tip && atJob) {
    s.lookAt = { x: tip.x, y: tip.y };
    host.crouch(60);
  }

  // Plates: only the one Otto is at gets unscrewed. At turn end everything goes back at once and
  // quickly (the drones seat the far plates while Otto screws the near one), so Otto leaves promptly.
  const opening = m.phase === 'open' || m.phase === 'work';
  const closing = m.phase === 'close';
  const sealing = m.phase === 'work' ? m.seal : null;
  if (closing && m.t > 3) {
    for (const pn of panels) {
      pn.state = 'on';
      pn.t = 0;
      pn.rivetIdx = 0;
      for (const r of pn.rivets) r.state = 'in';
    }
  }
  for (let i = 0; i < panels.length; i++) {
    const panel = panels[i];
    const home = bayHome(box, layout, i);
    const worked = closing || (i === m.panelIdx && atJob && m.phase === 'open') || (i === sealing && atJob);
    if (panel.pop !== undefined) {
      panel.pop += dt;
      if (panel.pop > 1) panel.pop = undefined;
    }
    const ev = stepPanel(panel, opening && i !== sealing, worked, closing ? dt * 2.2 : dt);
    if (ev === 'rivetOut' || ev === 'rivetIn') {
      const r = panel.rivets[panel.rivetIdx - 1];
      const rx = home.x - layout.bays[i].w / 2 + (r?.dx ?? 0);
      const ry = home.y - BAY_H / 2 + (r?.dy ?? 0);
      if (ev === 'rivetOut') {
        // The rivet pops out and tinkles away.
        spawn(s, rx, ry, rand(-50, 50), rand(-130, -80), 0.9, 1.4, 'rivet');
        burst(s, rx, ry, 3, 'hot', 50, 10);
      } else {
        burst(s, rx, ry, 2, 'hot', 40, 6);
      }
    }
    if (ev === 'lifted' && i === m.panelIdx && m.phase === 'open') m.panelIdx++;
    if (ev === 'closed' && i === m.panelIdx) m.panelIdx--;
    if (ev === 'closed' && i === sealing) {
      m.seal = null;
      burst(s, home.x, home.y, 3, 'hot', 45, 8);
    }
  }

  stepHeat(s, host, box, layout, dt, now);

  // Screwdriver tip: a fleck now and then as it bites.
  if (m.tool === 'screwdriver' && Math.random() < dt * 3) burst(s, m.tipX, m.tipY, 1, 'hot', 30, 5);

  if (s.move?.kind === 'maint') s.move.x1 = Math.max(box.left + 10, Math.min(box.right - 10, goalX));

  stepMaintDrones(s, p, box, dt, now);

  if (m.phase === 'leave') {
    m.frame = Math.max(0, m.frame - dt * 2);
    if (m.t > 0.25) setMaintBox(null);
    if (m.t > 0.8) {
      m.phase = 'off';
      m.layout = null;
      m.drones = [];
      m.lean = 0;
      if (s.move?.kind === 'maint') s.move = null;
      if (!p.grabbed) {
        p.surface = 'air';
        p.vy = -170;
        p.vx = rand(-110, 110);
        p.fallStartY = p.y;
        p.fallCatchAttempted = false;
        p.nextDecisionAt = Date.now() + 1400;
        host.emote('happy', 1500);
      }
    }
  }
}

/** Where box-sized fire, smoke and blasts are kept: the bottom band of the box, under the text. */
function maintClip(box: BoxRect): ClipBand {
  return { l: box.left + 1, t: box.bottom - 42, r: box.right - 1, b: box.bottom - 1, rr: 13 };
}

/** A closed, fixed plate blows open: small blast, rivets and plate flying, the part broken again. */
function blowPlate(s: AnticsState, host: AnticsHost, box: BoxRect, layout: MaintenanceLayout, bi: number, now: number): void {
  const m = s.maint;
  const panel = layout.panels[bi];
  const bay = layout.bays[bi];
  const part = bay.parts[0];
  const home = bayHome(box, layout, bi);
  for (const r of panel.rivets) {
    r.state = 'out';
    spawn(s, home.x - bay.w / 2 + r.dx, home.y - BAY_H / 2 + r.dy, rand(-110, 110), rand(-170, -90), 1.0, 1.4, 'rivet');
  }
  panel.state = 'lifting';
  panel.t = 0;
  panel.rivetIdx = panel.rivets.length;
  panel.pop = 0;
  panel.popSpin = Math.random() < 0.5 ? -1 : 1;
  if (part) {
    part.broken = true;
    part.weld = 0;
    part.weldAge = 99;
  }
  m.heat[bi] = 1;
  burst(s, home.x, home.y, 16, 'hot', 160, 50);
  burst(s, home.x, home.y, 5, 'slag', 90, 40);
  burst(s, home.x, home.y, 6, 'ember', 70, 30);
  host.blastSmall?.(home.x, home.y, 15, maintClip(box));
  m.urgent = bi;
  // Drop whatever Otto was doing at the box (not a desk scene) and go fix it.
  if (m.task && m.task.kind !== 'desk') {
    m.task = null;
    m.taskT = 0;
  }
  if (Math.abs(host.p.x - home.x) < 40) host.crouch(260);
  host.emote('startled', 900);
  m.nextBlowAt = now + rand(15_000, 30_000);
}

/**
 * Heat behind open plates: rises toward hot (broken parts) and dies as the repair goes in; drives
 * the shimmer over the hole and puffs of smoke (and now and then flame) out of it.
 */
function stepHeat(s: AnticsState, host: AnticsHost, box: BoxRect, layout: MaintenanceLayout, dt: number, now: number): void {
  const m = s.maint;
  const spots: HeatSpot[] = [];
  const clip = maintClip(box);
  for (let i = 0; i < layout.bays.length; i++) {
    const panel = layout.panels[i];
    const part = layout.bays[i].parts[0];
    const open = panel.state === 'off' || panel.state === 'lifting' || panel.state === 'returning';
    const target = open && part && part.broken && m.phase !== 'close' ? 1 - part.weld * 0.9 : 0;
    const h0 = m.heat[i] ?? 0;
    // Heats up over a second or two; cools as fast as the repair goes in.
    const h = h0 + (target - h0) * Math.min(1, dt * (target > h0 ? 0.9 : 2.2));
    m.heat[i] = h;
    if (h < 0.03 || !open) continue;
    const home = bayHome(box, layout, i);
    spots.push({ x: home.x - 14, y: home.y + BAY_H / 2 - 36, w: 28, h: 36, strength: h, seed: i * 2.7 + 1 });
    // Puffs out of the hole: mostly smoke, sometimes a lick of flame.
    if (h > 0.15 && Math.random() < dt * (0.25 + h * 0.85)) {
      const flame = Math.random() < 0.38 * h;
      host.pushFire({
        x: home.x + rand(-2, 2),
        y: home.y + 1,
        w: 7,
        seconds: rand(0.45, 1.0) * (0.5 + h * 0.6),
        intensity: 0.3 + 0.5 * h,
        smokeOnly: !flame,
        scale: 0.45,
        clip,
      });
    }
  }
  s.heatWarp.update(s.heatParent, spots, now * 0.001);
}

function partWorld(box: BoxRect, layout: MaintenanceLayout, bi: number, pi: number): { x: number; y: number } {
  const b = layout.bays[bi];
  const part = b.parts[pi] || b.parts[0];
  return { x: box.left + b.dx + (part ? part.dx : b.w / 2), y: box.bottom - PLATE_LIFT - BAY_H / 2 + (part ? part.dy : BAY_H / 2) };
}

/** The bare end of a loom's broken wire (matches drawLoom). */
function looseTip(box: BoxRect, layout: MaintenanceLayout, bi: number, pi: number, t: number): { x: number; y: number } {
  const b = layout.bays[bi];
  const part = b.parts[pi];
  const base = partWorld(box, layout, bi, pi);
  if (!part || part.kind !== 'loom') return base;
  const k = part.broken ? part.weld : 1;
  const ex = base.x + part.size * 0.7 - 3 + Math.sin(t * 5 + part.phase) * 1.5 * (1 - k);
  const ey = base.y + part.size * 0.6 + Math.sin(t * 7) * 0.8 * (1 - k);
  return { x: ex + (base.x + part.size * 0.7 - ex) * k, y: ey + (base.y - 1.6 - ey) * k };
}

/** Run the current repair job; returns where Otto stands, the tool it uses and where the tip goes. */
function stepRepairs(
  s: AnticsState,
  host: AnticsHost,
  box: BoxRect,
  layout: MaintenanceLayout,
  dt: number,
  now: number
): { x: number; tool: ToolKind | null; tip: { x: number; y: number } | null } {
  const m = s.maint;
  const p = host.p;
  const t = now * 0.001;
  // Welded seams cool; loose wires sputter on their own now and then (only where the plate is off).
  for (let bi = 0; bi < layout.bays.length; bi++) {
    const b = layout.bays[bi];
    for (let pi = 0; pi < b.parts.length; pi++) {
      const part = b.parts[pi];
      part.weldAge += dt;
      if (part.kind === 'loom' && part.broken && part.weld < 0.05 && Math.random() < dt * 0.8) {
        const tip = looseTip(box, layout, bi, pi, t);
        s.arcs.push({ x0: tip.x, y0: tip.y, x1: tip.x + rand(-3, 3), y1: tip.y + rand(-4, 2), age: 0, life: 0.06, seed: Math.floor(Math.random() * 1e6) });
        burst(s, tip.x, tip.y, 1, 'blue', 50, 6);
      }
    }
  }

  if (!m.task || m.taskT >= m.task.seconds) {
    if (m.task) {
      const done = m.task;
      finishTask(s, layout, done);
      m.prevKind = done.kind;
      m.task = null;
      const part = layout.bays[done.bay]?.parts[done.part];
      // The spot is good now (fixed, or checked and fine): put its plate back on.
      if (done.kind !== 'desk' && part && !part.broken && layout.panels[done.bay]?.state === 'off') {
        m.seal = done.bay;
        return { x: p.x, tool: null, tip: null };
      }
    }
    const isOpen = (bi: number) => layout.panels[bi]?.state === 'off';
    const ub = m.urgent;
    m.urgent = null;
    const upart = ub !== null ? layout.bays[ub]?.parts[0] : null;
    if (ub !== null && upart && upart.broken && isOpen(ub)) {
      // A plate just blew: straight there.
      m.task = { kind: upart.kind === 'loom' ? 'bend' : 'weld', bay: ub, part: 0, seconds: rand(2.6, 3.8) };
    } else {
      m.task = nextRepairTask(layout, m.prevKind, Math.random, now - m.lastDeskAt, isOpen);
    }
    m.taskT = 0;
    if (m.task.kind === 'desk') {
      m.lastDeskAt = now;
      const ev: DeskEvent =
        now - s.lastComputerFireAt > 40_000 && Math.random() < 0.35 ? 'computerFire' : Math.random() < 0.5 ? 'digitize' : 'checkPerp';
      p.deskUntil = now + m.task.seconds * 1000;
      s.deskSessionSeen = p.deskUntil;
      if (ev === 'computerFire') {
        s.move = null;
        m.task.seconds = 6;
      }
      startDeskScene(s, host, ev, 0.2, true);
    }
  }
  const task = m.task;
  if (task.kind === 'desk') {
    m.taskT += dt;
    // The desk scene drives Otto; when it's done, back to the box.
    if (!s.desk && now >= p.deskUntil) m.taskT = task.seconds;
    if (!s.move && !s.desk) s.move = { ...blankMove('maint') };
    return { x: p.x, tool: null, tip: null };
  }
  if (s.move?.kind !== 'maint') s.move = { ...blankMove('maint') };
  const part = layout.bays[task.bay]?.parts[task.part];
  if (!part) {
    m.taskT = task.seconds;
    return { x: p.x, tool: null, tip: null };
  }
  const center = partWorld(box, layout, task.bay, task.part);
  const x = standFor(m, p, center.x, box);
  const arrived = Math.abs(p.x - x) < 3;
  const k = Math.min(1, m.taskT / task.seconds);
  let tool: ToolKind | null = null;
  let tip = center;
  switch (task.kind) {
    case 'weld':
      tool = 'torch';
      // The torch tip rides along the crack as the bead goes down.
      tip = { x: center.x - m.side * (1.5 - k * 3), y: center.y - 0.5 + Math.sin(t * 9) * 0.4 };
      break;
    case 'probe':
      tool = 'probe';
      tip = looseTip(box, layout, task.bay, task.part, t);
      break;
    case 'bend':
      tool = 'pliers';
      tip = looseTip(box, layout, task.bay, task.part, t);
      break;
    case 'tighten':
      tool = 'wrench';
      break;
    case 'inspect':
      tool = null;
      break;
  }
  if (!arrived) return { x, tool, tip };
  m.taskT += dt;
  switch (task.kind) {
    case 'weld':
      if (part.broken) {
        part.weld = k;
        part.weldAge = 0;
      }
      // Sparks shower from where the torch touches; now and then a drop of slag.
      if (Math.random() < dt * 34) {
        const a = -Math.PI / 2 + rand(-1.4, 1.4);
        const sp = rand(35, 110);
        spawn(s, tip.x, tip.y, Math.cos(a) * sp, Math.sin(a) * sp, rand(0.2, 0.5), rand(0.6, 1.1), 'hot');
      }
      if (Math.random() < dt * 2.5) spawn(s, tip.x, tip.y, rand(-12, 12), rand(-20, 5), 0.8, 1.2, 'slag');
      break;
    case 'probe':
      if (part.broken) part.weld = Math.min(0.04, k * 0.04); // probing doesn't move the wire
      if (now > m.nextArcAt) {
        m.nextArcAt = now + rand(160, 520);
        const term = { x: center.x + part.size * 0.7, y: center.y };
        s.arcs.push({ x0: tip.x, y0: tip.y, x1: term.x, y1: term.y, age: 0, life: rand(0.06, 0.12), seed: Math.floor(Math.random() * 1e6) });
        burst(s, tip.x, tip.y, 2, 'blue', 60, 8);
      }
      break;
    case 'bend':
      // Pliers walk the loose wire back to its terminal.
      if (part.broken) part.weld = k;
      if (k > 0.96 && Math.random() < dt * 8) burst(s, tip.x, tip.y, 1, 'blue', 40, 4);
      break;
    case 'tighten':
      if (part.broken) part.weld = k;
      if (Math.random() < dt * 1.5) burst(s, tip.x, tip.y, 1, 'hot', 40, 6);
      break;
    case 'inspect':
      break;
  }
  return { x, tool, tip };
}

function finishTask(s: AnticsState, layout: MaintenanceLayout, task: RepairTask): void {
  const part = layout.bays[task.bay]?.parts[task.part];
  if (!part || !part.broken) return;
  const fixes =
    (task.kind === 'weld' && part.kind !== 'loom') ||
    (task.kind === 'bend' && part.kind === 'loom') ||
    (task.kind === 'tighten' && (part.kind === 'fixture' || part.kind === 'gear'));
  if (fixes) {
    part.broken = false;
    part.weld = 1;
    part.weldAge = task.kind === 'weld' ? 0 : 99;
  } else {
    part.weld = 0;
  }
  void s;
}

function stepMaintDrones(s: AnticsState, p: AnticsPhys, box: BoxRect, dt: number, now: number): void {
  const m = s.maint;
  const n = m.drones.length;
  if (n === 0) return;
  const t = now * 0.001;
  const job = m.tool ? { x: m.tipX, y: m.tipY } : null;
  const holding = !!job && (m.tool === 'torch' || m.tool === 'wrench');
  for (let i = 0; i < n; i++) {
    const d = m.drones[i];
    let tx: number;
    let ty: number;
    if (m.phase === 'leave') {
      tx = p.x - m.side * 4;
      ty = p.y - 10;
    } else if (i === 0 && job) {
      // Lamp drone: hangs just above the job, lighting it.
      tx = job.x + m.side * 7 + Math.sin(t * 1.7 + d.seed) * 1.5;
      ty = job.y - 17 + Math.sin(t * 2.3 + d.seed) * 1.2;
    } else if (i === 1 && holding) {
      // Holder drone: on the far side of the part, holding it steady.
      tx = job!.x + m.side * 13;
      ty = job!.y - 9 + Math.sin(t * 3 + d.seed) * 0.6;
    } else {
      // Waiting: bobbing just behind Otto, low in the box.
      tx = p.x - m.side * (16 + i * 11) + Math.sin(t * 1.3 + d.seed) * 3;
      ty = p.y - 8 - i * 2 + Math.cos(t * 1.7 + d.seed) * 1.5;
    }
    // Drones stay inside the box.
    tx = Math.max(box.left + 8, Math.min(box.right - 8, tx));
    ty = Math.max(box.top + 8, Math.min(box.bottom - 6, ty));
    const kk = 34;
    const damp = 2 * Math.sqrt(kk);
    d.vx += ((tx - d.x) * kk - d.vx * damp) * dt;
    d.vy += ((ty - d.y) * kk - d.vy * damp) * dt;
    d.x += d.vx * dt;
    d.y += d.vy * dt;
  }
  // The holder adds a second, smaller weld now and then.
  if (holding && m.tool === 'torch' && n > 1 && Math.random() < dt * 6) {
    spawn(s, m.tipX + m.side * 2, m.tipY + 1, rand(-30, 30), rand(-60, -20), 0.3, 0.7, 'hot');
  }
}

// ------------------------------------------------------------------------------------------------
// Kinematic driving (call in place of the overlay's surface state machine; returns true if it drove)
// ------------------------------------------------------------------------------------------------

/** Mid-flight through divider holes Otto just lasered (the overlay's divider clamp lets it pass). */
export function anticsPassingHoles(s: AnticsState): boolean {
  const mv = s.move;
  return !!mv && mv.kind === 'zip' && !!mv.holes && !mv.burnUntil;
}

export function anticsKinematic(s: AnticsState, host: AnticsHost, dt: number, now: number): boolean {
  const mv = s.move;
  if (!mv) return jetKinematic(s.jet, host, s.pointer, jetFx(s, host), dt, now);
  const p = host.p;
  mv.t += dt;
  if (mv.kind === 'scene') return true; // the desk scene positions Otto itself
  if (mv.kind === 'zip') {
    if (mv.t >= mv.windup && !mv.burnChecked) {
      // A divider in the way? Laser a hole through it first (one at a time), then fly through.
      mv.burnChecked = true;
      const holes = host.dividerCrossings ? host.dividerCrossings(mv.x0, mv.y0, mv.cx, mv.cy, mv.x1, mv.y1) : [];
      if (holes.length > 0 && host.burnHole) {
        mv.holes = holes.slice(0, 4);
        mv.holeIdx = 0;
        mv.burnStart = now;
        mv.burnUntil = now + mv.holes.length * BURN_S * 1000 + 60;
        host.burnHole(mv.holes[0].x, mv.holes[0].y, BURN_S * 1000);
        host.emote('focused', 1600);
      }
    }
    if (mv.holes && mv.burnUntil && mv.burnStart !== undefined) {
      if (now >= mv.burnUntil) {
        // Holes are open: fly now.
        mv.burnUntil = 0;
        mv.windup = mv.t;
        return true;
      }
      // Burning: stand still, beam on the current hole.
      const idx = Math.min(mv.holes.length - 1, Math.floor((now - mv.burnStart) / (BURN_S * 1000)));
      if (idx !== mv.holeIdx && host.burnHole) {
        mv.holeIdx = idx;
        host.burnHole(mv.holes[idx].x, mv.holes[idx].y, BURN_S * 1000);
      }
      p.vx = 0;
      p.vy = 0;
      p.moveSpeed = 0;
      s.lookAt = mv.holes[idx];
      host.crouch(120);
      return true;
    }
    if (mv.t < mv.windup) {
      // Brake, turn toward the target, shoot the line — staying strictly on the supporting platform.
      const nextX = p.x + p.vx * dt;
      p.x = p.surface === 'floor' && p.currentPlatform ? clampXToPlatform(nextX, p.currentPlatform, 2) : nextX;
      p.vx *= Math.pow(0.82, dt * 60);
      p.vy = 0;
      p.moveSpeed = Math.abs(p.vx);
      s.lookAt = { x: mv.x1, y: mv.y1 };
      host.crouch(120);
      // The flight starts from wherever the braking left Otto (no jump).
      mv.x0 = p.x;
      mv.y0 = p.y;
      mv.cx = (p.x + mv.x1) / 2;
      return true;
    }
    const u = Math.min(1, (mv.t - mv.windup) / mv.dur);
    const e = easeInOut(u);
    const a = (1 - e) * (1 - e);
    const b = 2 * (1 - e) * e;
    const c = e * e;
    const nx = a * mv.x0 + b * mv.cx + c * mv.x1;
    const ny = a * mv.y0 + b * mv.cy + c * mv.y1;
    p.vx = (nx - p.x) / Math.max(dt, 1e-3);
    p.vy = (ny - p.y) / Math.max(dt, 1e-3);
    p.x = nx;
    p.y = ny;
    if (!mv.holes) {
      // A line under load is never a perfect arc: he swings a little to and fro on the way.
      const sway = Math.sin(u * Math.PI) * Math.sin(u * 7.5 + mv.x0) * 5;
      const sp = Math.hypot(p.vx, p.vy) || 1;
      p.x += (-p.vy / sp) * sway;
      p.y += (p.vx / sp) * sway;
    }
    p.surface = 'web';
    p.moveSpeed = Math.min(400, Math.hypot(p.vx, p.vy));
    const base = mv.angle0 + (0 - mv.angle0) * smooth(u * 1.4);
    p.angle = base + mv.flip * 360 * smooth((u - 0.2) / 0.6);
    p.angVel = 0;
    p.lastActivityAt = Date.now();
    if (u >= 1) {
      p.x = mv.x1;
      p.y = mv.y1;
      p.vx = 0;
      p.vy = 0;
      p.angle = 0;
      if (mv.then === 'maint') {
        p.surface = 'floor';
        p.currentPlatform = null;
      } else {
        // Re-verify the landing platform is still visibly there (e.g. chat wasn't scrolled or cleared mid-flight).
        const livePlats = host.platforms();
        const liveLand =
          findMatchingLivePlatform(mv.plat, livePlats, mv.x1, 14) ||
          findFloorSupport(mv.x1, mv.y1 + host.foot, livePlats, 12);
        if (liveLand) {
          p.y = liveLand.top - host.foot;
          p.surface = 'floor';
          p.currentPlatform = liveLand;
        } else {
          p.surface = 'air';
          p.currentPlatform = null;
        }
      }
      p.targetX = p.x;
      p.targetY = p.y;
      p.fallStartY = p.y;
      p.fallCatchAttempted = false;
      host.crouch(110);
      s.move = null;
      if (mv.then !== 'maint' && p.surface === 'floor') {
        // Lands with a stumble, some worse than others.
        const dir = mv.x1 >= mv.x0 ? 1 : -1;
        p.vx = dir * rand(0, 55);
        p.angle = dir * rand(-4, 15);
      }
      if (mv.then === 'maint') maintArrive(s, host);
      else if (Math.random() < 0.3) p.nextDecisionAt = Date.now() + 500; // sometimes chain another
    }
    return true;
  }
  if (mv.kind === 'dangle') {
    const down = 0.9;
    const up = 1.1;
    const t = mv.t;
    let len: number;
    if (t < down) len = mv.len * smooth(t / down);
    else if (t < down + mv.hold) len = mv.len + Math.sin((t - down) * 3.2) * 3;
    else len = mv.len * (1 - smooth((t - down - mv.hold) / up));
    const swayAmt = Math.min(1, t / down) * (t > down + mv.hold ? Math.max(0, 1 - (t - down - mv.hold) / up) : 1);
    const sway = Math.sin(t * 2.2) * swayAmt;
    p.x = mv.anchorX + sway * len * 0.08;
    p.y = host.ceilingY + host.foot + len;
    p.vx = 0;
    p.vy = 0;
    p.angle = 180 + sway * 9;
    p.surface = 'web';
    p.moveSpeed = 0;
    if (t > down && t < down + mv.hold) s.lookAt = { x: s.pointer.x, y: s.pointer.y };
    if (t >= down + mv.hold + up) {
      p.y = host.ceilingY + host.foot;
      p.x = mv.anchorX;
      p.surface = 'ceiling';
      p.angle = 180;
      p.targetX = p.x;
      s.move = null;
    }
    return true;
  }
  // Maintenance: stand on the box's top edge and walk between bays.
  const box = s.maint.box;
  if (!box) {
    s.move = null;
    return false;
  }
  const dx = mv.x1 - p.x;
  const desired = Math.abs(dx) > 2 ? Math.sign(dx) * Math.min(75, Math.max(18, Math.abs(dx) * 3)) : 0;
  p.vx += (desired - p.vx) * Math.min(1, dt * 9);
  p.x += p.vx * dt;
  p.y = maintFloorY(box, host.foot);
  p.vy = 0;
  p.surface = 'floor';
  p.currentPlatform = null;
  p.angle += (s.maint.lean - p.angle) * Math.min(1, dt * 10);
  p.moveSpeed = Math.abs(p.vx);
  return true;
}

/** Point the visor at whatever the current antic is looking at (call after the surface update). */
export function applyAnticsLook(s: AnticsState, p: AnticsPhys): void {
  const la = s.lookAt;
  if (!la) return;
  const dx = la.x - p.x;
  const dy = la.y - p.y;
  const rad = (p.angle * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const norm = Math.max(40, Math.min(240, Math.hypot(dx, dy)));
  p.lookX = Math.max(-1, Math.min(1, (dx * ux + dy * uy) / norm));
  p.lookY = Math.max(-1, Math.min(1, (dx * -uy + dy * ux) / norm));
}

// ------------------------------------------------------------------------------------------------
// Drawing
// ------------------------------------------------------------------------------------------------

export function drawAntics(s: AnticsState, ctx: CanvasRenderingContext2D, host: AnticsHost, now: number): void {
  const p = host.p;
  const t = now * 0.001;
  const m = s.maint;
  if (!s.heatParent) s.heatParent = ctx.canvas.parentElement;

  if (m.box && m.layout && m.phase !== 'off' && m.phase !== 'travel') drawMaintenance(s, ctx, host, t);

  drawJet(s.jet, ctx, host, now);

  // Dangling / zipping thread.
  const mv = s.move;
  if (mv?.kind === 'dangle') drawThread(ctx, mv.anchorX, mv.anchorY, p.x, p.y - 6, 0);
  else if (mv?.kind === 'zip') {
    const k = mv.windup > 0 ? Math.min(1, mv.t / mv.windup) : 1;
    const ax = p.x + (mv.x1 - p.x) * k;
    const ay = p.y + (mv.y1 + host.foot - p.y) * k;
    drawThread(ctx, p.x, p.y - 3, ax, ay, 0);
    if (k >= 1) {
      ctx.fillStyle = '#E0FBFF';
      ctx.beginPath();
      ctx.arc(mv.x1, mv.y1 + host.foot, 1.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawDeskScene(s, ctx, host, t);

  // Carried bundle on Otto's back.
  if (s.carry && s.carry.count > 0) {
    ctx.save();
    ctx.translate(p.x, p.y - 11);
    ctx.rotate((p.angle * Math.PI) / 180 + Math.sin(t * 9) * 0.05);
    const n = Math.min(6, s.carry.count);
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = i % 2 ? '#E7DFC8' : '#F2ECDB';
      ctx.fillRect(-6 + i * 0.4, -i * 1.1, 12, 2.2);
      ctx.strokeStyle = 'rgba(90,80,60,0.5)';
      ctx.lineWidth = 0.4;
      ctx.strokeRect(-6 + i * 0.4, -i * 1.1, 12, 2.2);
    }
    // Strap of silk.
    ctx.strokeStyle = 'rgba(230,250,255,0.8)';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(-2, 2);
    ctx.lineTo(-2, -n * 1.1);
    ctx.stroke();
    ctx.restore();
  }

  // Dropped sheets fluttering down / lying around until they fade.
  const heal = Math.max(2, host.healSeconds());
  for (let i = 0; i < s.papers.length; i++) {
    const pp = s.papers[i];
    const fade = pp.fp.settled ? Math.max(0, Math.min(1, (heal + 0.6 - pp.settleAge) / 0.6)) : 1;
    // Foreshortening as the sheet tilts through its swing.
    const squash = 0.55 + 0.45 * Math.abs(Math.cos(pp.fp.phase * 0.5));
    ctx.save();
    ctx.translate(pp.fp.x, pp.fp.y);
    ctx.scale(1, pp.fp.settled ? 0.5 : squash);
    drawDocument(ctx, 0, 0, 9, 12, pp.fp.rot, pp.kind, pp.seed, 0, fade);
    ctx.restore();
  }

  // Cursor hunt: the web and the captured fake pointer.
  const h = s.hunt;
  if (h && h.fake && (h.phase === 'shoot' || h.phase === 'tug' || h.phase === 'reel')) {
    drawThread(ctx, p.x, p.y - 2, h.webX, h.webY, h.phase === 'shoot' ? 0 : 2);
    drawFakeCursor(ctx, h.fake.x, h.fake.y, h.fake.rot, h.fake.struggle);
  }
  if (s.cocoon) {
    const c = s.cocoon;
    const a = Math.max(0, Math.min(1, (1.8 - c.age) / 0.5));
    ctx.save();
    ctx.globalAlpha = a;
    ctx.translate(c.x + 9, c.y + 2);
    ctx.rotate(0.5);
    ctx.fillStyle = '#F1F5F9';
    ctx.beginPath();
    ctx.ellipse(0, 0, 3.5, 6, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(148,163,184,0.9)';
    ctx.lineWidth = 0.5;
    for (let i = -2; i <= 2; i++) {
      ctx.beginPath();
      ctx.moveTo(-3.5, i * 2.2);
      ctx.lineTo(3.5, i * 2.2 + 1.2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Static zaps on typed letters.
  for (let i = 0; i < s.zaps.length; i++) drawZap(s, ctx, s.zaps[i]);

  // Probe arcs.
  for (let i = 0; i < s.arcs.length; i++) {
    const a = s.arcs[i];
    lightningPoints(a.x0, a.y0, a.x1, a.y1, a.seed, Math.floor(a.age * 60), 3, s.scratch);
    drawBolt(ctx, s.scratch, 1 - a.age / a.life);
  }

  drawParticles(s, ctx);
}

function drawZap(s: AnticsState, ctx: CanvasRenderingContext2D, z: Zap): void {
  const g = z.g;
  const cx = g.x + g.w / 2;
  const cy = g.y + g.h / 2;
  const k = z.age / z.life;
  if (z.charged && z.age < 0.16) {
    // A charge gathers in the air before it jumps.
    const r = 2 + (z.age / 0.16) * 4;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = 'rgba(125, 249, 255, 0.35)';
    ctx.beginPath();
    ctx.arc(z.fromX, z.fromY, r * 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#E0FFFF';
    ctx.beginPath();
    ctx.arc(z.fromX, z.fromY, r * 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  const frame = Math.floor(z.age * 40);
  if (z.age > 0.1 && z.age < 0.32 && frame % 3 !== 2) {
    lightningPoints(z.fromX, z.fromY, cx, cy, z.seed, frame, 4, s.scratch);
    drawBolt(ctx, s.scratch, 1);
  }
  if (z.age > 0.1) {
    // The glyph jolts: cover the real one with its background, draw a shaken, flickering copy.
    const shake = (1 - k) * 1.6;
    const ox = ((frame * 7919) % 7) / 3 - 1;
    const oy = ((frame * 104729) % 5) / 2 - 1;
    ctx.save();
    ctx.fillStyle = g.bg;
    ctx.fillRect(g.x - 0.5, g.y, g.w + 0.4, g.h);
    ctx.font = g.font;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    if (k < 0.7) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = 'rgba(0, 229, 255, 0.5)';
      ctx.fillText(g.ch, cx + ox * shake * 1.5, cy + oy * shake);
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.fillStyle = frame % 2 === 0 && k < 0.6 ? '#E6FFFF' : g.color;
    ctx.fillText(g.ch, cx + ox * shake, cy + oy * shake * 0.7);
    ctx.restore();
  }
}

function drawParticles(s: AnticsState, ctx: CanvasRenderingContext2D): void {
  const ps = s.particles;
  if (ps.length === 0) return;
  ctx.save();
  for (let i = 0; i < ps.length; i++) {
    const q = ps[i];
    const k = q.age / q.life;
    const a = 1 - k;
    switch (q.kind) {
      case 'foam':
        ctx.globalAlpha = 0.55 * a;
        ctx.fillStyle = '#F8FAFC';
        ctx.beginPath();
        ctx.arc(q.x, q.y, q.size, 0, Math.PI * 2);
        ctx.fill();
        break;
      case 'rivet':
        ctx.globalAlpha = Math.min(1, a * 3);
        ctx.fillStyle = '#CBD5E1';
        ctx.fillRect(q.x - 1, q.y - 1, 2, 2);
        ctx.fillStyle = '#475569';
        ctx.fillRect(q.x - 0.5 + Math.cos(q.rot), q.y - 0.5 + Math.sin(q.rot), 1, 1);
        break;
      case 'slag': {
        const cool = Math.min(1, q.age / 0.8);
        ctx.globalAlpha = a;
        ctx.fillStyle = cool < 0.3 ? '#FFE3A1' : cool < 0.7 ? '#FF8A2A' : '#7A3A2A';
        ctx.fillRect(q.x - 0.9, q.y - 0.9, 1.8, 1.8);
        break;
      }
      case 'ember':
        ctx.globalAlpha = a;
        ctx.fillStyle = k < 0.5 ? '#FFB347' : '#52525B';
        ctx.fillRect(q.x - q.size * 0.5, q.y - q.size * 0.3, q.size, q.size * 0.6);
        break;
      default: {
        ctx.globalAlpha = a;
        ctx.strokeStyle = q.kind === 'blue' ? '#9FF6FF' : '#FFD27A';
        ctx.lineWidth = q.size;
        ctx.beginPath();
        ctx.moveTo(q.x, q.y);
        ctx.lineTo(q.x - q.vx * 0.02, q.y - q.vy * 0.02);
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

function drawDrone(ctx: CanvasRenderingContext2D, sprite: HTMLCanvasElement | null, x: number, y: number, tilt: number, scale = 1): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = 'rgba(0, 229, 255, 0.18)';
  ctx.beginPath();
  ctx.ellipse(0, 5, 9 * scale, 3 * scale, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
  if (sprite) ctx.drawImage(sprite, -12 * scale, -7.2 * scale, 24 * scale, 14.4 * scale);
  else {
    ctx.fillStyle = '#94A3B8';
    ctx.fillRect(-6, -2, 12, 4);
  }
  ctx.restore();
}

function drawDeskScene(s: AnticsState, ctx: CanvasRenderingContext2D, host: AnticsHost, t: number): void {
  const d = s.desk;
  if (!d || d.t < 0) return;
  const p = host.p;
  if (d.ev === 'digitize') {
    const burn = d.ignited ? Math.min(1, (d.t - 2.9) / 1.5) : 0;
    const sprite = host.droneSprite();
    drawDrone(ctx, sprite, d.dx, d.dy, Math.sin(t * 2) * 0.08, 0.9);
    if (d.t > 1.2 && burn < 1) {
      // Tractor beam holding the sheet under the drone.
      ctx.save();
      ctx.globalAlpha = 0.16;
      ctx.fillStyle = '#22D3EE';
      ctx.beginPath();
      ctx.moveTo(d.dx - 3, d.dy + 4);
      ctx.lineTo(d.dx + 3, d.dy + 4);
      ctx.lineTo(d.px + 6, d.py + 7);
      ctx.lineTo(d.px - 6, d.py + 7);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    drawDocument(ctx, d.px, d.py, 9, 12, Math.sin(t * 2.5) * 0.06, d.doc, d.seed, burn);
    if (d.t > 1.7 && d.t < 2.95) {
      // Red scan laser sweeping the sheet.
      const sy = d.py - 6 + 12 * ((d.t * 1.6) % 1);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.28;
      ctx.fillStyle = '#EF4444';
      ctx.beginPath();
      ctx.moveTo(d.dx, d.dy + 3);
      ctx.lineTo(d.px + 5.5, sy);
      ctx.lineTo(d.px - 5.5, sy);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 0.95;
      ctx.strokeStyle = '#FF5A5A';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(d.px - 5.5, sy);
      ctx.lineTo(d.px + 5.5, sy);
      ctx.stroke();
      ctx.restore();
    }
  } else if (d.ev === 'checkPerp') {
    const big = d.t > 0.4 && d.t < 4.1;
    drawDocument(ctx, d.px, d.py, big ? 16 : 9, big ? 21 : 12, d.dir * -0.12, 'mugshot', d.seed);
    const lookingAtPerp = (d.t > 1.6 && d.t < 2.4) || (d.t > 2.9 && d.t < 3.8);
    if (lookingAtPerp) {
      // Visor sight line to the real pointer, and a reticle on it ("that's the one").
      const ptr = s.pointer;
      ctx.save();
      ctx.strokeStyle = 'rgba(0, 229, 255, 0.35)';
      ctx.setLineDash([3, 4]);
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - 4);
      ctx.lineTo(ptr.x, ptr.y);
      ctx.stroke();
      ctx.setLineDash([]);
      const r = 9 + Math.sin(t * 10) * 1.5;
      ctx.strokeStyle = d.t > 2.9 ? '#EF4444' : '#22D3EE';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(ptr.x + 3, ptr.y + 6, r, 0, Math.PI * 2);
      ctx.moveTo(ptr.x + 3 - r - 3, ptr.y + 6);
      ctx.lineTo(ptr.x + 3 - r + 3, ptr.y + 6);
      ctx.moveTo(ptr.x + 3 + r - 3, ptr.y + 6);
      ctx.lineTo(ptr.x + 3 + r + 3, ptr.y + 6);
      ctx.stroke();
      ctx.restore();
    }
  } else if (d.ev === 'computerFire') {
    // The desk stays where it was while Otto deals with the fire.
    const k = 0.44;
    const left = d.deskX + (26 - 50) * k;
    const right = d.deskX + (74 - 50) * k;
    const top = d.deskY + (84 - 56) * k;
    ctx.save();
    ctx.fillStyle = '#1E293B';
    ctx.strokeStyle = '#38BDF8';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(left, top);
    ctx.lineTo(right, top);
    ctx.lineTo(right + 2.6, top + 2.6);
    ctx.lineTo(left - 2.6, top + 2.6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = '#64748B';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(left, top + 2.6);
    ctx.lineTo(left - 1, top + 5.3);
    ctx.moveTo(right, top + 2.6);
    ctx.lineTo(right + 1, top + 5.3);
    ctx.stroke();
    const mx = d.deskX + (36 - 50) * k;
    const my = d.deskY + (66 - 56) * k;
    ctx.fillStyle = '#0B0F14';
    ctx.fillRect(mx, my, 28 * k, 17 * k);
    ctx.strokeStyle = '#334155';
    ctx.strokeRect(mx, my, 28 * k, 17 * k);
    // Scorched, flickering screen.
    if (Math.sin(t * 23) > 0.2) {
      ctx.fillStyle = 'rgba(255, 120, 40, 0.35)';
      ctx.fillRect(mx + 1, my + 1, 28 * k - 2, 17 * k - 2);
    }
    ctx.restore();
    if (d.t > 1.2 && d.t < 4.5) {
      const a = d.t < 1.4 ? (d.t - 1.2) / 0.2 : d.t > 4.3 ? (4.5 - d.t) / 0.2 : 1;
      drawExtinguisher(ctx, p.x + d.dir * 3, p.y - 3, d.dir, a);
    }
  }
}

function drawMaintenance(s: AnticsState, ctx: CanvasRenderingContext2D, host: AnticsHost, t: number): void {
  const m = s.maint;
  const box = m.box!;
  const layout = m.layout!;
  const p = host.p;
  // Everything lives inside the box's frame.
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(box.left + 1, box.top + 1, box.right - box.left - 2, box.bottom - box.top - 2, 14);
  ctx.clip();
  ctx.save();
  ctx.globalAlpha = m.frame;
  // Open holes (only where a plate is off or coming off).
  for (let i = 0; i < layout.bays.length; i++) {
    const bay = layout.bays[i];
    const panel = layout.panels[i];
    if (panel.state === 'off' || panel.state === 'lifting' || panel.state === 'returning') {
      drawBay(ctx, box.left + bay.dx, box.bottom - PLATE_LIFT - BAY_H / 2, bay, t, 1);
      const h = m.heat[i] ?? 0;
      if (h > 0.04) {
        // Glowing from inside, flickering.
        const home = bayHome(box, layout, i);
        const fl = 0.8 + 0.2 * Math.sin(t * 13 + i * 3.1) * Math.sin(t * 7.3 + i);
        const rr = 9 + h * 5;
        const g = ctx.createRadialGradient(home.x, home.y + 2, 0, home.x, home.y + 2, rr);
        g.addColorStop(0, `rgba(255, 170, 70, ${(0.55 * h * fl).toFixed(3)})`);
        g.addColorStop(0.5, `rgba(255, 90, 30, ${(0.22 * h * fl).toFixed(3)})`);
        g.addColorStop(1, 'rgba(255, 60, 20, 0)');
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = g;
        ctx.fillRect(home.x - rr, home.y + 2 - rr, rr * 2, rr * 2);
        ctx.restore();
      }
    }
  }
  // Plates: on, lifting off in place, hung on a short thread or set down beside the hole.
  for (let i = 0; i < layout.bays.length; i++) {
    const bay = layout.bays[i];
    const panel = layout.panels[i];
    const home = bayHome(box, layout, i);
    const lift = panelLiftFrac(panel);
    const rx = home.x + panel.restDX;
    const ry = home.y + panel.restDY;
    const x = home.x + (rx - home.x) * lift;
    let y = home.y + (ry - home.y) * lift - Math.sin(lift * Math.PI) * 5;
    let rot = panel.restRot * lift;
    if (panel.pop !== undefined) {
      // Blown off: a hop and a full spin before it lands beside the hole.
      const k = Math.min(1, panel.pop / 0.55);
      y -= Math.sin(k * Math.PI) * 13;
      rot += (panel.popSpin ?? 1) * Math.PI * 2 * (k * k * (3 - 2 * k));
    }
    if (panel.hung && lift > 0.4) drawThread(ctx, rx, ry - BAY_H / 2 - 9, x, y - BAY_H / 2 + 1, 0, Math.min(1, (lift - 0.4) * 2.5));
    drawCoverPanel(ctx, x, y, bay.w, rot, panel);
  }
  ctx.restore();

  // Helper drones (small), the lamp's light on the job, the holder's grip.
  const sprite = host.droneSprite();
  const leaveK = m.phase === 'leave' ? Math.max(0, 1 - m.t / 0.6) : 1;
  const d0 = m.drones[0];
  if (d0 && m.tool && leaveK > 0.5) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = 'rgba(180, 240, 255, 0.07)';
    ctx.beginPath();
    ctx.moveTo(d0.x - 1.5, d0.y + 2);
    ctx.lineTo(d0.x + 1.5, d0.y + 2);
    ctx.lineTo(m.tipX + 7, m.tipY + 4);
    ctx.lineTo(m.tipX - 7, m.tipY + 4);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  const d1 = m.drones[1];
  if (d1 && (m.tool === 'torch' || m.tool === 'wrench')) {
    ctx.save();
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.55)';
    ctx.lineWidth = 0.6;
    ctx.setLineDash([1.2, 1.4]);
    ctx.beginPath();
    ctx.moveTo(d1.x, d1.y + 2);
    ctx.lineTo(m.tipX + m.side * 3, m.tipY);
    ctx.stroke();
    ctx.restore();
  }
  for (let i = 0; i < m.drones.length; i++) {
    const d = m.drones[i];
    drawDrone(ctx, sprite, d.x, d.y, Math.max(-0.4, Math.min(0.4, d.vx * 0.004)), 0.5 * leaveK + 0.02);
  }

  // Otto's tool, held out in a front leg, tip on the part.
  if (m.tool) {
    const rad = (p.angle * Math.PI) / 180;
    const ox = m.side * 6;
    const oy = 5;
    const hx = p.x + ox * Math.cos(rad) - oy * Math.sin(rad);
    const hy = p.y + ox * Math.sin(rad) + oy * Math.cos(rad);
    drawHandTool(ctx, m.tool, p.x + m.side * 2 * Math.cos(rad), p.y + 2, hx, hy, m.tipX, m.tipY, t);
  }
  if (m.phase === 'work' && m.task?.kind === 'inspect') {
    const wp = partWorld(box, layout, m.task.bay, m.task.part);
    if (Math.abs(p.x - (wp.x - m.side * STAND)) < 4) {
      // Close look: a small visor glow sweeping the part.
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = 'rgba(0, 229, 255, 0.1)';
      ctx.beginPath();
      ctx.moveTo(p.x + m.side * 3, p.y - 2);
      ctx.lineTo(wp.x - 4, wp.y - 4 + Math.sin(t * 4) * 3);
      ctx.lineTo(wp.x + 4, wp.y + 4 + Math.sin(t * 4) * 3);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }
  ctx.restore();
}

// ------------------------------------------------------------------------------------------------
// Dev hooks (window.__ottoSpider in dev builds): force an antic to check it visually.
// ------------------------------------------------------------------------------------------------

export type DebugAntic = 'hunt' | 'zip' | 'dangle' | 'jetpack' | 'jetpackNow' | DeskEvent;

export function debugAntic(s: AnticsState, host: AnticsHost, kind: DebugAntic): boolean {
  const p = host.p;
  const now = performance.now();
  switch (kind) {
    case 'hunt':
      if (p.surface !== 'floor') return false;
      s.hunt = createHunt(p.x, s.pointer.x, Math.random);
      s.lastHuntAt = now;
      return true;
    case 'zip':
      return p.surface === 'floor' && startLineZip(s, host, now);
    case 'dangle':
      return p.surface === 'ceiling' && startDangle(s, host, now);
    case 'jetpackNow':
      fillTank(s.jet);
      return startJetpack(s);
    case 'jetpack':
      return startJetpack(s);
    default:
      if (p.surface !== 'floor') return false;
      p.deskUntil = now + 8000;
      s.deskSessionSeen = p.deskUntil;
      startDeskScene(s, host, kind, 0.2, false);
      return true;
  }
}

/** Dev: blow a closed plate open now (maintenance 'work' phase only). */
export function debugBlow(s: AnticsState, host: AnticsHost): boolean {
  const m = s.maint;
  if (m.phase !== 'work' || !m.box || !m.layout) return false;
  const cands: number[] = [];
  m.layout.panels.forEach((pn, i) => pn.state === 'on' && i !== m.seal && cands.push(i));
  if (cands.length === 0) return false;
  blowPlate(s, host, m.box, m.layout, cands[Math.floor(Math.random() * cands.length)], performance.now());
  return true;
}

export function debugAnticsSummary(s: AnticsState, p?: AnticsPhys): Record<string, unknown> {
  return {
    goalX: s.move ? Math.round(s.move.x1) : null,
    sleeping: p?.sleeping,
    desk: p ? Math.round(p.deskUntil - performance.now()) : null,
    fire: p ? Math.round(p.fireUntil - performance.now()) : null,
    box: s.maint.box,
    move: s.move?.kind ?? null,
    moveT: s.move ? +s.move.t.toFixed(2) : null,
    windup: s.move ? +s.move.windup.toFixed(2) : null,
    holes: s.move?.holes?.length ?? 0,
    hunt: s.hunt?.phase ?? null,
    maint: s.maint.phase,
    task: s.maint.task?.kind ?? null,
    panels: s.maint.layout?.panels.map((p) => p.state) ?? null,
    heat: s.maint.heat.map((h) => +h.toFixed(2)),
    seal: s.maint.seal,
    broken: s.maint.layout?.bays.map((b) => (b.parts[0]?.broken ? 1 : 0)) ?? null,
    nextBlowIn: s.maint.nextBlowAt ? Math.round(s.maint.nextBlowAt - performance.now()) : null,
    deskEv: s.desk?.ev ?? null,
    carry: s.carry?.count ?? 0,
    papers: s.papers.length,
    particles: s.particles.length,
    zaps: s.zaps.length,
    jet: jetSummary(s.jet),
  };
}
