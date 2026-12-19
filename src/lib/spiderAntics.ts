/**
 * Otto's small antics: the laser channel it chews into text, cursor hunting, the desk scene (papers,
 * scanner drones, a burning computer), fluttering dropped sheets and static zaps on fresh letters.
 *
 * Pure data + logic (no DOM, no canvas) so it can be unit tested. The spider overlay and the fire
 * canvas step these and draw them. Nothing here touches real app state: every effect is a drawing.
 */

export type Rng = () => number;

// =====================================================================================
// Laser channel: the beam eats a groove bite by bite instead of painting one round hole.
// =====================================================================================

/** Seconds between bites while the beam holds on something it can eat. */
export const CHANNEL_BITE_INTERVAL = 0.045;
/** Deepest a channel gets (px into the surface). */
export const CHANNEL_MAX_DEPTH = 22;
/** Depth each bite adds while the beam dwells on one spot. */
export const CHANNEL_DEPTH_STEP = 1.7;
/** A hit that jumps further than this (px) in one step starts a new channel. */
export const CHANNEL_JUMP = 16;
/** Most bites one step may add when bridging a fast sweep. */
export const CHANNEL_MAX_BRIDGE = 4;

export interface ChannelState {
  active: boolean;
  /** Last surface hit point. */
  lastX: number;
  lastY: number;
  /** Surface normal at the last hit (points out of the material). */
  nx: number;
  ny: number;
  /** How far into the material the channel head is. */
  depth: number;
  /** Time banked toward the next bite. */
  accum: number;
  /** Where the last bite landed (for bridging gaps along a sweep). */
  lastBiteX: number;
  lastBiteY: number;
  bites: number;
}

export interface BiteSpot {
  x: number;
  y: number;
  r: number;
  depth: number;
}

export function createChannel(): ChannelState {
  return { active: false, lastX: 0, lastY: 0, nx: 0, ny: -1, depth: 0, accum: 0, lastBiteX: 0, lastBiteY: 0, bites: 0 };
}

export function resetChannel(ch: ChannelState): void {
  ch.active = false;
  ch.depth = 0;
  ch.accum = 0;
  ch.bites = 0;
}

/**
 * Advance the channel with this frame's beam hit. Pushes new bites into `out` and returns how many.
 * Dwelling digs deeper (the head moves into the material along -normal); sweeping trails a groove at
 * a shallow depth, bridging the gap so it stays one continuous channel.
 */
export function advanceChannel(
  ch: ChannelState,
  hitX: number,
  hitY: number,
  nx: number,
  ny: number,
  dt: number,
  rng: Rng,
  out: BiteSpot[]
): number {
  const moved = ch.active ? Math.hypot(hitX - ch.lastX, hitY - ch.lastY) : Infinity;
  if (!ch.active || moved > CHANNEL_JUMP || nx !== ch.nx || ny !== ch.ny) {
    ch.active = true;
    ch.depth = 0;
    ch.accum = CHANNEL_BITE_INTERVAL; // first bite lands at once
    ch.nx = nx;
    ch.ny = ny;
    ch.lastBiteX = hitX;
    ch.lastBiteY = hitY;
  }
  const sweepSpeed = dt > 0 && Number.isFinite(moved) ? moved / dt : 0;
  ch.lastX = hitX;
  ch.lastY = hitY;
  ch.accum += dt;
  let added = 0;
  while (ch.accum >= CHANNEL_BITE_INTERVAL && added < CHANNEL_MAX_BRIDGE) {
    ch.accum -= CHANNEL_BITE_INTERVAL;
    // Dwelling digs in; a quick sweep only scores a shallow groove.
    const dwell = 1 - Math.min(1, sweepSpeed / 140);
    ch.depth = Math.min(CHANNEL_MAX_DEPTH, ch.depth * (0.75 + 0.25 * dwell) + CHANNEL_DEPTH_STEP * (0.35 + dwell));
    const tx = -ny;
    const ty = nx;
    const along = (rng() - 0.5) * 2.4;
    const r = 2.6 + rng() * 2.0 + ch.depth * 0.07;
    const bx = hitX - nx * ch.depth * 0.55 + tx * along;
    const by = hitY - ny * ch.depth * 0.55 + ty * along;
    // Bridge a sweep: drop bites along the way so the groove has no gaps.
    const gap = Math.hypot(bx - ch.lastBiteX, by - ch.lastBiteY);
    const fill = Math.min(CHANNEL_MAX_BRIDGE - added - 1, Math.floor(gap / (r * 1.1)));
    for (let k = 1; k <= fill; k++) {
      const f = k / (fill + 1);
      out.push({
        x: ch.lastBiteX + (bx - ch.lastBiteX) * f,
        y: ch.lastBiteY + (by - ch.lastBiteY) * f,
        r: r * 0.92,
        depth: ch.depth,
      });
      added++;
    }
    out.push({ x: bx, y: by, r, depth: ch.depth });
    added++;
    ch.lastBiteX = bx;
    ch.lastBiteY = by;
    ch.bites++;
  }
  if (ch.accum > CHANNEL_BITE_INTERVAL) ch.accum = CHANNEL_BITE_INTERVAL;
  return added;
}

/** How open a bite is (0..1): snaps open, holds, then knits shut over the last 40% of its life. */
export function biteOpenFrac(age: number, life: number): number {
  if (life <= 0) return 0;
  const grow = Math.min(1, age / 0.09);
  const p = age / life;
  const heal = p < 0.6 ? 0 : Math.min(1, (p - 0.6) / 0.4);
  return Math.max(0, grow * (1 - heal * heal * (3 - 2 * heal)));
}

/** Heat of a bite's molten rim (1 white-hot .. 0 cold). */
export function biteHeat(age: number): number {
  return Math.max(0, Math.exp(-age * 1.6) - 0.02);
}

// =====================================================================================
// Fluttering paper sheets (dropped from a bundle, or blown off the desk).
// =====================================================================================

export interface FlutterPaper {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  spin: number;
  /** Oscillation phase of the falling-leaf sway. */
  phase: number;
  /** 0 = graceful glide, 1 = tumbling chaos. */
  chaos: number;
  settled: boolean;
  age: number;
}

export const PAPER_GRAVITY = 330;
export const PAPER_DRAG = 4.2;

export function createFlutterPaper(x: number, y: number, rng: Rng, chaos = rng() < 0.25 ? 0.6 + rng() * 0.4 : rng() * 0.3): FlutterPaper {
  return {
    x,
    y,
    vx: (rng() - 0.5) * 60 + (chaos > 0.5 ? (rng() - 0.5) * 160 : 0),
    vy: -20 - rng() * 40,
    rot: (rng() - 0.5) * 0.6,
    spin: (rng() - 0.5) * (2 + chaos * 14),
    phase: rng() * Math.PI * 2,
    chaos,
    settled: false,
    age: 0,
  };
}

/**
 * Falling-leaf motion: a slow, swaying glide (the sheet slides toward the side it tilts to and
 * gains a little lift at the bottom of each swing). Chaotic sheets tumble and get gusted around.
 * Lands on `floorY`.
 */
export function stepFlutterPaper(p: FlutterPaper, dt: number, floorY: number, rng: Rng): void {
  p.age += dt;
  if (p.settled) return;
  p.phase += dt * (2.4 + p.chaos * 2.6);
  const sway = Math.sin(p.phase);
  // Sideways glide follows the tilt; drag pulls toward it.
  const glide = sway * (70 + p.chaos * 60);
  p.vx += (glide - p.vx) * Math.min(1, dt * 2.2);
  if (p.chaos > 0.5 && rng() < dt * 1.5) p.vx += (rng() - 0.5) * 260 * p.chaos; // gust
  // Gravity against strong air drag, with lift as it planes through the bottom of a swing.
  const lift = Math.abs(Math.cos(p.phase)) * 120 * (1 - p.chaos * 0.6);
  p.vy += (PAPER_GRAVITY - lift - p.vy * PAPER_DRAG) * dt;
  p.x += p.vx * dt;
  p.y += p.vy * dt;
  if (p.chaos > 0.5) {
    p.rot += p.spin * dt;
  } else {
    const target = sway * 0.75;
    p.rot += (target - p.rot) * Math.min(1, dt * 4);
  }
  if (p.y >= floorY) {
    p.y = floorY;
    p.vx = 0;
    p.vy = 0;
    p.settled = true;
    // Lands flat-ish (a sheet lies on whatever side it fell).
    p.rot = Math.round(p.rot / Math.PI) * Math.PI + (rng() - 0.5) * 0.25;
  }
}

// =====================================================================================
// Desk scene events.
// =====================================================================================

export type DeskEvent = 'digitize' | 'checkPerp' | 'computerFire' | 'leaveWithPapers';

/** Desk events Otto may run during a desk session. Null = just type. Reduced motion: never. */
export function pickDeskEvent(
  rng: Rng,
  opts: { calm: boolean; sinceComputerFireMs: number; sinceLeaveMs: number }
): DeskEvent | null {
  if (opts.calm) return null;
  const options: [DeskEvent, number][] = [
    ['digitize', 0.36],
    ['checkPerp', 0.3],
  ];
  if (opts.sinceComputerFireMs > 45_000) options.push(['computerFire', 0.16]);
  if (opts.sinceLeaveMs > 30_000) options.push(['leaveWithPapers', 0.22]);
  let total = 0;
  for (const [, w] of options) total += w;
  let r = rng() * total;
  for (const [ev, w] of options) {
    r -= w;
    if (r <= 0) return ev;
  }
  return options[options.length - 1][0];
}

export type DocKind = 'mugshot' | 'warplan';

/** Pixel art for cursor "mugshots": '#' outline, 'o' fill, '.' empty. */
export const CURSOR_SPRITES: Record<'arrow' | 'hand' | 'beam', string[]> = {
  arrow: [
    '#..........',
    '##.........',
    '#o#........',
    '#oo#.......',
    '#ooo#......',
    '#oooo#.....',
    '#ooooo#....',
    '#oooooo#...',
    '#ooooooo#..',
    '#oooooooo#.',
    '#ooooo#####',
    '#oo#oo#....',
    '#o#.#oo#...',
    '##..#oo#...',
    '#....#oo#..',
    '.....####..',
  ],
  hand: [
    '....##.....',
    '...#oo#....',
    '...#oo#....',
    '...#oo###..',
    '...#oo#oo##',
    '.###oo#oo#o#',
    '#oo#oooooo#o#',
    '#ooooooooooo#',
    '.#ooooooooo#.',
    '..#oooooooo#.',
    '..#ooooooo#..',
    '...#oooooo#..',
    '...#######...',
  ],
  beam: [
    '###.###',
    '...#...',
    '...#...',
    '...#...',
    '...#...',
    '...#...',
    '...#...',
    '...#...',
    '...#...',
    '###.###',
  ],
};

/** Small deterministic hash -> 0..1. */
export function seeded01(seed: number, i: number): number {
  let n = Math.imul((seed | 0) + 0x9e3779b9, 374761393) ^ Math.imul(i + 17, 668265263);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

export interface Mugshot {
  sprite: keyof typeof CURSOR_SPRITES;
  /** Booking number shown under the picture. */
  tag: string;
  /** Mean eyebrows, an eye patch, or nothing. */
  mark: 'brows' | 'patch' | 'none';
}

export function mugshotFor(seed: number): Mugshot {
  const s = seeded01(seed, 1);
  const sprite: Mugshot['sprite'] = s < 0.6 ? 'arrow' : s < 0.85 ? 'hand' : 'beam';
  const m = seeded01(seed, 2);
  const mark: Mugshot['mark'] = sprite === 'beam' ? 'none' : m < 0.45 ? 'brows' : m < 0.7 ? 'patch' : 'none';
  const num = Math.floor(seeded01(seed, 3) * 9000) + 1000;
  return { sprite, tag: `#${num}`, mark };
}

/**
 * A war plan: a route from a corner of the map to the cursor's lair, through a few waypoints.
 * Coordinates are in a unit map (0..1 on both axes).
 */
export function warPlanRoute(seed: number): { pts: { x: number; y: number }[]; target: { x: number; y: number } } {
  const target = { x: 0.6 + seeded01(seed, 10) * 0.3, y: 0.2 + seeded01(seed, 11) * 0.5 };
  const start = { x: 0.08 + seeded01(seed, 12) * 0.12, y: 0.75 + seeded01(seed, 13) * 0.17 };
  const pts = [start];
  const legs = 2 + Math.floor(seeded01(seed, 14) * 3);
  for (let i = 1; i <= legs; i++) {
    const f = i / (legs + 1);
    pts.push({
      x: start.x + (target.x - start.x) * f + (seeded01(seed, 20 + i) - 0.5) * 0.22,
      y: start.y + (target.y - start.y) * f + (seeded01(seed, 40 + i) - 0.5) * 0.3,
    });
  }
  pts.push(target);
  for (const p of pts) {
    p.x = Math.max(0.05, Math.min(0.95, p.x));
    p.y = Math.max(0.05, Math.min(0.95, p.y));
  }
  return { pts, target };
}

// =====================================================================================
// Cursor hunting: stalk the real pointer, then web a fake copy of it and reel it in.
// =====================================================================================

export type HuntPhase = 'stalk' | 'freeze' | 'aim' | 'shoot' | 'tug' | 'reel' | 'done';

/** Pointer speed (px/s) above which Otto freezes mid-stalk, like prey-watching. */
export const HUNT_FREEZE_SPEED = 900;
/** Pointer speed (px/s) that counts as "sitting still" for the pounce. */
export const HUNT_STILL_SPEED = 140;
export const HUNT_STRIKE_RANGE = 280;
export const HUNT_WEB_SPEED = 950;
export const HUNT_MAX_SECONDS = 16;

export interface FakeCursor {
  x: number;
  y: number;
  rot: number;
  /** 0..1 how hard it is squirming. */
  struggle: number;
}

export interface CursorHunt {
  phase: HuntPhase;
  age: number;
  phaseAge: number;
  /** Stalk rhythm: creeping or paused, and how long the current beat lasts. */
  creeping: boolean;
  beatLeft: number;
  /** How long the pointer has been nearly still. */
  stillFor: number;
  /** Web tip while shooting (from the spider toward the fake). */
  webX: number;
  webY: number;
  fake: FakeCursor | null;
  /** Side Otto keeps the pointer on (it creeps up from that side). */
  side: -1 | 1;
}

export interface HuntInput {
  sx: number;
  sy: number;
  px: number;
  py: number;
  pointerSpeed: number;
}

export interface HuntOutput {
  /** Where to walk (x); speedCap 0 = hold still. */
  targetX: number;
  speedCap: number;
  crouch: boolean;
  /** Visor look direction (world space, unnormalised). */
  lookX: number;
  lookY: number;
  event: 'none' | 'shoot' | 'hit' | 'caught' | 'done';
}

export function createHunt(sx: number, px: number, rng: Rng): CursorHunt {
  return {
    phase: 'stalk',
    age: 0,
    phaseAge: 0,
    creeping: true,
    beatLeft: 0.5 + rng() * 0.6,
    stillFor: 0,
    webX: 0,
    webY: 0,
    fake: null,
    side: sx <= px ? -1 : 1,
  };
}

function setPhase(h: CursorHunt, phase: HuntPhase): void {
  h.phase = phase;
  h.phaseAge = 0;
}

export function stepHunt(h: CursorHunt, inp: HuntInput, dt: number, rng: Rng): HuntOutput {
  h.age += dt;
  h.phaseAge += dt;
  const out: HuntOutput = {
    targetX: inp.sx,
    speedCap: 0,
    crouch: true,
    lookX: inp.px - inp.sx,
    lookY: inp.py - inp.sy,
    event: 'none',
  };
  if (h.phase === 'done') {
    out.crouch = false;
    return out;
  }
  h.stillFor = inp.pointerSpeed < HUNT_STILL_SPEED ? h.stillFor + dt : 0;
  const dist = Math.hypot(inp.px - inp.sx, inp.py - inp.sy);

  if (h.phase !== 'tug' && h.phase !== 'reel' && h.phase !== 'shoot' && h.age > HUNT_MAX_SECONDS) {
    setPhase(h, 'done');
    out.event = 'done';
    out.crouch = false;
    return out;
  }

  switch (h.phase) {
    case 'stalk': {
      if (inp.pointerSpeed > HUNT_FREEZE_SPEED) {
        setPhase(h, 'freeze');
        h.beatLeft = 0.45 + rng() * 0.5;
        break;
      }
      h.beatLeft -= dt;
      if (h.beatLeft <= 0) {
        h.creeping = !h.creeping;
        h.beatLeft = h.creeping ? 0.5 + rng() * 0.7 : 0.3 + rng() * 0.6;
      }
      // Keep a striking distance on its own side of the pointer.
      h.side = inp.sx <= inp.px ? -1 : 1;
      out.targetX = inp.px + h.side * 150;
      out.speedCap = h.creeping ? 36 : 0;
      if (dist <= HUNT_STRIKE_RANGE && h.stillFor > 0.5 && h.age > 1.6) {
        setPhase(h, 'aim');
      }
      break;
    }
    case 'freeze': {
      out.speedCap = 0;
      h.beatLeft -= dt;
      if (h.beatLeft <= 0 && inp.pointerSpeed < HUNT_FREEZE_SPEED) {
        setPhase(h, 'stalk');
        h.creeping = false;
        h.beatLeft = 0.25;
      }
      break;
    }
    case 'aim': {
      out.speedCap = 0;
      if (inp.pointerSpeed > HUNT_FREEZE_SPEED) {
        setPhase(h, 'freeze');
        h.beatLeft = 0.5;
      } else if (h.phaseAge > 0.4) {
        setPhase(h, 'shoot');
        h.webX = inp.sx;
        h.webY = inp.sy;
        // The copy is taken where the pointer is now; the real pointer is never touched.
        h.fake = { x: inp.px, y: inp.py, rot: 0, struggle: 0 };
        out.event = 'shoot';
      }
      break;
    }
    case 'shoot': {
      out.speedCap = 0;
      const f = h.fake!;
      const dx = f.x - h.webX;
      const dy = f.y - h.webY;
      const d = Math.hypot(dx, dy) || 1;
      const stepLen = HUNT_WEB_SPEED * dt;
      if (stepLen >= d) {
        h.webX = f.x;
        h.webY = f.y;
        setPhase(h, 'tug');
        out.event = 'hit';
      } else {
        h.webX += (dx / d) * stepLen;
        h.webY += (dy / d) * stepLen;
      }
      out.lookX = f.x - inp.sx;
      out.lookY = f.y - inp.sy;
      break;
    }
    case 'tug': {
      out.speedCap = 0;
      const f = h.fake!;
      f.struggle = Math.min(1, f.struggle + dt * 3);
      // Squirm: short jerks away from the spider.
      const awayX = Math.sign(f.x - inp.sx) || 1;
      f.x += (rng() - 0.5) * 3.2 + awayX * Math.sin(h.phaseAge * 31) * 0.9;
      f.y += (rng() - 0.5) * 2.4;
      f.rot = Math.sin(h.phaseAge * 26) * 0.45;
      h.webX = f.x;
      h.webY = f.y;
      out.lookX = f.x - inp.sx;
      out.lookY = f.y - inp.sy;
      if (h.phaseAge > 0.9) setPhase(h, 'reel');
      break;
    }
    case 'reel': {
      out.speedCap = 0;
      out.crouch = false;
      const f = h.fake!;
      const dx = inp.sx - f.x;
      const dy = inp.sy - 6 - f.y;
      const d = Math.hypot(dx, dy) || 1;
      // Reeling speeds up; it still kicks now and then.
      const spd = Math.min(820, 160 + h.phaseAge * 900);
      const stepLen = Math.min(d, spd * dt);
      f.x += (dx / d) * stepLen;
      f.y += (dy / d) * stepLen + Math.sin(h.phaseAge * 22) * 0.8;
      f.rot += (Math.sin(h.phaseAge * 18) * 0.5 - f.rot) * Math.min(1, dt * 8) + dt * 2;
      f.struggle = Math.max(0, f.struggle - dt * 0.8);
      h.webX = f.x;
      h.webY = f.y;
      out.lookX = f.x - inp.sx;
      out.lookY = f.y - inp.sy;
      if (d < 10) {
        setPhase(h, 'done');
        out.event = 'caught';
      }
      break;
    }
  }
  return out;
}

// =====================================================================================
// Static zap on a freshly typed letter.
// =====================================================================================

export const ZAP_MIN_GAP_MS = 6_000;
export const ZAP_CHANCE = 0.2;

/** Rarely: at most one zap per ZAP_MIN_GAP_MS, and only ZAP_CHANCE of keystrokes after that. */
export function shouldZap(nowMs: number, lastZapMs: number, rng: Rng, calm: boolean): boolean {
  if (calm) return false;
  if (nowMs - lastZapMs < ZAP_MIN_GAP_MS) return false;
  return rng() < ZAP_CHANCE;
}

/**
 * Jagged lightning polyline between two points into `out` as [x0,y0,x1,y1,...]. Midpoint
 * displacement, deterministic for a seed + flicker frame. Endpoints are exact.
 */
export function lightningPoints(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  seed: number,
  frame: number,
  depth: number,
  out: number[]
): number[] {
  out.length = 0;
  const n = 1 << depth;
  out.push(x0, y0);
  for (let i = 1; i < n; i++) out.push(0, 0);
  out.push(x1, y1);
  const len = Math.hypot(x1 - x0, y1 - y0) || 1;
  const nx = -(y1 - y0) / len;
  const ny = (x1 - x0) / len;
  let stepN = n;
  let amp = len * 0.22;
  let k = 0;
  while (stepN > 1) {
    const half = stepN >> 1;
    for (let i = half; i < n; i += stepN) {
      const ax = out[(i - half) * 2];
      const ay = out[(i - half) * 2 + 1];
      const bx = out[(i + half) * 2];
      const by = out[(i + half) * 2 + 1];
      const off = (seeded01(seed + frame * 131, k++) - 0.5) * 2 * amp;
      out[i * 2] = (ax + bx) / 2 + nx * off;
      out[i * 2 + 1] = (ay + by) / 2 + ny * off;
    }
    stepN = half;
    amp *= 0.55;
  }
  return out;
}
