/**
 * The rules and physics of Otto's jetpack, with no drawing and no DOM.
 *
 * Otto eats five letters, each well away from the one before it, to fill the tank. A full tank is one
 * boost: he flies at the cursor with his legs out, grabs it, and hangs on. Moving the mouse hard pulls
 * his legs off one at a time. Each leg slips by chance, sooner the more load it carries, and grabs hold
 * again when things calm down, so a shake may or may not throw him.
 *
 * He is good at none of this, on purpose. He aims late and a little off, overshoots, lands with half
 * his feet, and misses some of his grabs. He should look like he is trying hard.
 *
 * Positions are CSS px, times are seconds, angles are degrees (0 = upright, 90 = head to the right).
 */

import { distanceOutside, outlinePoint, pushOutside, type CursorShape } from './cursorShape';

export interface Vec {
  x: number;
  y: number;
}

export type Rng = () => number;

// ------------------------------------------------------------------------------------------------
// Finding letters
// ------------------------------------------------------------------------------------------------

/** Letters that fill the tank for one boost. */
export const LETTERS_PER_BOOST = 5;
/** Each letter must be at least this far from the one eaten just before it. */
export const LETTER_GAP = 150;
/** The gap used when the window has too little text for LETTER_GAP. Never less than this. */
export const LETTER_GAP_MIN = 90;
/** And no letter may sit right beside any other letter in this tank. */
export const LETTER_SPREAD = 48;
/** How far Otto will travel for one letter. */
export const LETTER_REACH = 760;

export interface TextLine {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface LetterSpot<T extends TextLine> extends Vec {
  line: T;
}

/** True when (x, y) may be eaten next, given the letters already in the tank (oldest first). */
export function farEnough(x: number, y: number, eaten: readonly Vec[], gap = LETTER_GAP): boolean {
  for (let i = 0; i < eaten.length; i++) {
    const need = i === eaten.length - 1 ? gap : LETTER_SPREAD;
    if (Math.hypot(x - eaten[i].x, y - eaten[i].y) < need) return false;
  }
  return true;
}

/** Something worth eating: a letter, a digit, or a bit of code punctuation. */
export function isEdible(glyph: string): boolean {
  return /^[\p{L}\p{N}{}()[\]<>;=+*/&|!?#$%@]$/u.test(glyph);
}

/**
 * Spots on the visible text lines to try next, best first. The caller checks each one for a real
 * letter. Empty when nothing is far enough away.
 */
export function letterSpots<T extends TextLine>(
  lines: readonly T[],
  from: Vec,
  eaten: readonly Vec[],
  rng: Rng,
  max = 8
): LetterSpot<T>[] {
  const usable = lines.filter((l) => l.right - l.left >= 24);
  if (usable.length === 0) return [];
  for (const gap of [LETTER_GAP, LETTER_GAP_MIN]) {
    const found: { spot: LetterSpot<T>; score: number }[] = [];
    for (let i = 0; i < 60; i++) {
      const line = usable[Math.min(usable.length - 1, Math.floor(rng() * usable.length))];
      const x = line.left + 9 + rng() * (line.right - line.left - 18);
      const y = (line.top + line.bottom) / 2;
      const d = Math.hypot(x - from.x, y - from.y);
      if (d > LETTER_REACH || !farEnough(x, y, eaten, gap)) continue;
      // Mostly luck, with a mild taste for the closer ones.
      found.push({ spot: { x, y, line }, score: rng() + d / (LETTER_REACH * 1.6) });
    }
    if (found.length > 0) {
      found.sort((a, b) => a.score - b.score);
      return found.slice(0, max).map((f) => f.spot);
    }
  }
  return [];
}

// ------------------------------------------------------------------------------------------------
// Flying
// ------------------------------------------------------------------------------------------------

/** One boost lasts this long. A cursor that keeps running can outlast it. */
export const FLIGHT_SECONDS = 4.6;
/** He grabs the cursor once he passes this close. */
export const CATCH_RADIUS = 16;

const FLIGHT_TOP_SPEED = 1150;
/** He steers by where the cursor was this long ago. */
const REACTION_S = 0.13;

/**
 * A flight by someone doing his best. He reacts late, guesses where the cursor is heading, aims a bit
 * off, and can only push so hard, so he swings wide, overshoots, and comes round again slower.
 */
export interface Flight {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  t: number;
  /** What he saw: recent cursor positions, oldest first. */
  seen: { t: number; x: number; y: number }[];
  /** How far off his aim is, drifting. */
  aimX: number;
  aimY: number;
  /** How well he judges a moving cursor: 1 is right, below is late, above is too keen. */
  judge: number;
  /** Times he flew past it. Each one makes him slower and more careful. */
  misses: number;
  near: number;
  /** The jets cut out until this moment. */
  coughUntil: number;
  nextCough: number;
}

export function createFlight(x: number, y: number, rng: Rng): Flight {
  return {
    x,
    y,
    vx: (rng() - 0.5) * 160,
    vy: -430,
    angle: 0,
    t: 0,
    seen: [],
    aimX: (rng() - 0.5) * 170,
    aimY: (rng() - 0.5) * 170,
    judge: 0.5 + rng() * 0.75,
    misses: 0,
    near: Infinity,
    coughUntil: 0,
    nextCough: 0.5 + rng() * 1.1,
  };
}

/** Fuel left in this boost, 1 to 0. */
export function flightFuel(f: Flight): number {
  return Math.max(0, 1 - f.t / FLIGHT_SECONDS);
}

export function isCoughing(f: Flight): boolean {
  return f.t < f.coughUntil;
}

export function stepFlight(f: Flight, target: Vec, dt: number, rng: Rng): 'flying' | 'missed' | 'caught' | 'empty' {
  if (dt <= 0) return 'flying';
  f.t += dt;
  f.seen.push({ t: f.t, x: target.x, y: target.y });
  while (f.seen.length > 2 && f.seen[1].t <= f.t - REACTION_S) f.seen.shift();
  const old = f.seen[0];
  const later = f.seen[Math.min(f.seen.length - 1, 3)];
  const span = later.t - old.t;
  const cvx = span > 0 ? (later.x - old.x) / span : 0;
  const cvy = span > 0 ? (later.y - old.y) / span : 0;

  // His aim wanders, less so once he has missed and is being careful.
  const care = 1 + f.misses * 0.8;
  const sway = Math.exp(-2.2 * care * dt);
  const kick = Math.sqrt(1 - sway * sway) * (46 / care);
  f.aimX = f.aimX * sway + (rng() + rng() - 1) * 2.4 * kick;
  f.aimY = f.aimY * sway + (rng() + rng() - 1) * 2.4 * kick;

  const seenD = Math.hypot(old.x - f.x, old.y - f.y);
  const lead = Math.min(0.5, REACTION_S + seenD / 1400) * f.judge;
  const blur = Math.min(1, 0.22 + seenD / 260);
  const dx = old.x + cvx * lead + f.aimX * blur - f.x;
  const dy = old.y + cvy * lead + f.aimY * blur - f.y;
  const d = Math.hypot(dx, dy) || 1;
  const speed = Math.min(FLIGHT_TOP_SPEED * Math.min(1, 0.4 + f.t * 0.8), 330 / Math.sqrt(care) + (d * 4.6) / care + Math.hypot(cvx, cvy) * 0.5);

  if (f.t > f.nextCough) {
    f.coughUntil = f.t + 0.07 + rng() * 0.1;
    f.nextCough = f.t + 0.7 + rng() * 1.5;
  }
  const pushing = f.t > 0.15 && !isCoughing(f);
  if (pushing) {
    const push = 5.5 + care;
    let ax = ((dx / d) * speed - f.vx) * push;
    let ay = ((dy / d) * speed - f.vy) * push;
    const a = Math.hypot(ax, ay);
    const limit = 4300 + f.misses * 900;
    if (a > limit) {
      ax *= limit / a;
      ay *= limit / a;
    }
    f.vx += ax * dt;
    f.vy += ay * dt;
  } else {
    f.vy += (f.t > 0.15 ? 1000 : 300) * dt;
  }
  const x0 = f.x;
  const y0 = f.y;
  f.x += f.vx * dt;
  f.y += f.vy * dt;

  // He leans into the turn a beat late, and shivers when the jets cough.
  const heading = (Math.atan2(f.vx, -f.vy) * 180) / Math.PI;
  const lean = Math.max(-76, Math.min(76, heading * 0.6)) + Math.sin(f.t * 10.5) * 7 + (isCoughing(f) ? Math.sin(f.t * 60) * 10 : 0);
  f.angle += (lean - f.angle) * (1 - Math.exp(-8 * dt));

  const real = distanceToSegment(target, x0, y0, f.x, f.y);
  if (f.t > 0.15 && real <= CATCH_RADIUS) return 'caught';
  if (f.t >= FLIGHT_SECONDS) return 'empty';
  if (real < f.near) f.near = real;
  else if (f.near < 95 && real > f.near + 24) {
    f.misses++;
    f.near = Infinity;
    return 'missed';
  }
  return 'flying';
}

function distanceToSegment(p: Vec, x0: number, y0: number, x1: number, y1: number): number {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy;
  const u = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - x0) * dx + (p.y - y0) * dy) / len2)) : 0;
  return Math.hypot(p.x - (x0 + dx * u), p.y - (y0 + dy * u));
}

// ------------------------------------------------------------------------------------------------
// His legs
// ------------------------------------------------------------------------------------------------

/** Size of one mascot drawing unit on screen: a 44 px spider in a 148-unit-wide drawing. */
export const MASCOT_SCALE = 44 / 148;
export const LEG_COUNT = 8;

export interface LegBuild {
  side: -1 | 1;
  /** 0 = front pair, 3 = rear pair. */
  index: number;
  hipX: number;
  hipY: number;
  femur: number;
  tibia: number;
}

const build = (side: -1 | 1, index: number, hipX: number, hipY: number, femur: number, tibia: number): LegBuild => ({
  side,
  index,
  hipX: (hipX - 50) * MASCOT_SCALE,
  hipY: (hipY - 56) * MASCOT_SCALE,
  femur: femur * MASCOT_SCALE,
  tibia: tibia * MASCOT_SCALE,
});

/** The mascot's legs in px from the body centre, in the order of SPIDER_LEG_SPECS (a test keeps them equal). */
export const LEGS: readonly LegBuild[] = [
  build(-1, 3, 35, 46, 34, 42),
  build(1, 3, 65, 46, 34, 42),
  build(-1, 2, 34, 50, 30, 38),
  build(1, 2, 66, 50, 30, 38),
  build(-1, 1, 36, 54, 27, 34),
  build(1, 1, 64, 54, 27, 34),
  build(-1, 0, 40, 57, 23, 29),
  build(1, 0, 60, 57, 23, 29),
];

/** A foot in world px, and which way its knee bends (unset: the mascot decides). */
export interface FootPose extends Vec {
  bend?: -1 | 1;
}

/** The knee the mascot will draw for this hip, foot and bend. */
export function kneeOf(hip: Vec, foot: Vec, leg: LegBuild, bend: -1 | 1): Vec {
  const dx = foot.x - hip.x;
  const dy = foot.y - hip.y;
  const min = Math.abs(leg.femur - leg.tibia) + 0.9;
  const d = Math.max(min, Math.min((leg.femur + leg.tibia) * 0.985, Math.hypot(dx, dy)));
  const cos = Math.max(-1, Math.min(1, (leg.femur ** 2 + d * d - leg.tibia ** 2) / (2 * leg.femur * d)));
  const a = Math.atan2(dy, dx) + (bend === -1 ? Math.acos(cos) : -Math.acos(cos));
  return { x: hip.x + Math.cos(a) * leg.femur, y: hip.y + Math.sin(a) * leg.femur };
}

// ------------------------------------------------------------------------------------------------
// Hanging on to the cursor
// ------------------------------------------------------------------------------------------------

/** How far around the cursor each pair would like to reach: 0 = the side facing him, 180 = the far side. */
const WRAP_DEGREES: readonly number[] = [34, 78, 122, 162];

const GRAVITY = 1500;
/** His body is solid, and so is the cursor. */
const BODY_RADIUS = 7;
/** From the middle of his body to the cursor's edge: hanging at ease, and with every leg stretched. */
const REST_GAP = 7.6;
const MAX_GAP = 13;
const PULL = 420;
const PULL_DAMPING = 14;
const AIR_DRAG = 2.4;

/** How well he holds on. Tuned on simulated mice so ordinary use never throws him; see the tests. */
export const GRIP = {
  /** Load one leg can carry all day. */
  holds: 0.11,
  /** How fast an overloaded leg slips. */
  slip: 16,
  /** Tries per second to grab hold again, in calm air. */
  regrab: 11,
  /** The fewer legs are left, the harder they cling: this many "extra" legs share the load. */
  cling: 4.6,
  /** Load at which a loose leg can no longer catch the cursor. */
  outOfReach: 3.5,
  /** Even at rest, one try in this many (as a fraction) misses. */
  clumsy: 0.24,
};

export interface RideLeg {
  /** hold: planted. step: moving to a better spot. reach: loose, trying to grab. loose: waving about. */
  state: 'hold' | 'step' | 'reach' | 'loose';
  /** The foot now, and where the current move started and ends. All relative to the cursor's hot spot. */
  x: number;
  y: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  /** Progress of the current move, 0..1. */
  k: number;
  t: number;
  /** He notices a bad foothold only this long after getting it. */
  notice: number;
  bend: -1 | 1;
}

export type RideMood = 'thrilled' | 'scared' | 'braced' | 'content' | 'sleepy';

export interface Ride {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  angVel: number;
  legs: RideLeg[];
  /** What he is holding. */
  shape: CursorShape;
  /** Middle of the cursor from its hot spot; glides when the picture changes. */
  mid: Vec;
  /** Hot spot at the last step, and its smoothed velocity. */
  cx: number;
  cy: number;
  cvx: number;
  cvy: number;
  /** How hard the cursor is pulling: about 0.5 in a quick normal move, 2 and up in a real shake. */
  load: number;
  t: number;
  /** Seconds since anything pulled at him. */
  calm: number;
  /** He hops off by himself after this many seconds. */
  stay: number;
  /** Some days he holds on better than others (about 0.75 to 1.35). */
  strength: number;
  nextFidget: number;
}

export function createRide(
  cursor: Vec,
  shape: CursorShape,
  from: { x: number; y: number; vx: number; vy: number; angle: number },
  rng: Rng
): Ride {
  const ride: Ride = {
    x: from.x,
    y: from.y,
    // He hits the cursor at full speed and swings around it.
    vx: from.vx * 0.6,
    vy: from.vy * 0.6,
    angle: from.angle,
    angVel: 0,
    legs: [],
    shape,
    mid: { ...shape.middle },
    cx: cursor.x,
    cy: cursor.y,
    cvx: 0,
    cvy: 0,
    load: 0,
    t: 0,
    calm: 0,
    stay: 45 + rng() * 45,
    strength: 0.75 + rng() * 0.6,
    nextFidget: 2,
  };
  // Never a clean catch: some feet land, the rest have to scramble for it.
  const landed = 3 + Math.floor(rng() * 3);
  const order = LEGS.map((_, i) => i).sort(() => rng() - 0.5);
  LEGS.forEach((_, i) => {
    const foot = pushOutside(shape, { x: from.x - cursor.x, y: from.y - cursor.y }, 1);
    ride.legs.push({
      state: 'loose',
      x: foot.x,
      y: foot.y,
      fromX: foot.x,
      fromY: foot.y,
      toX: foot.x,
      toY: foot.y,
      k: 0,
      t: 0,
      notice: 0.1,
      bend: LEGS[i].side,
    });
  });
  for (const i of order.slice(0, landed)) {
    const spot = bestGrip(ride, i);
    if (spot) startMove(ride.legs[i], 'step', spot, rng);
    else ride.legs[i].state = 'hold';
  }
  return ride;
}

export function legsHolding(r: Ride): number {
  let n = 0;
  for (const leg of r.legs) if (leg.state === 'hold' || leg.state === 'step') n++;
  return n;
}

function hipOf(r: Ride, leg: LegBuild): Vec {
  const h = fromBody(r.x, r.y, r.angle, leg.hipX, leg.hipY);
  return { x: h.x - r.cx, y: h.y - r.cy };
}

/** How deep this leg would cut into the cursor (0 = clear of it). The very tip of the foot may touch. */
function overlap(shape: CursorShape, hip: Vec, knee: Vec, foot: Vec): number {
  let deepest = 0;
  for (let i = 1; i <= 8; i++) {
    const onShin = i > 4;
    const u = onShin ? (i - 4) / 4.6 : i / 4;
    const a = onShin ? knee : hip;
    const b = onShin ? foot : knee;
    const out = distanceOutside(shape, a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u);
    if (-out.d > deepest) deepest = -out.d;
  }
  return deepest;
}

/**
 * The best foothold for leg `i`: as far around the cursor as it can reach without its thigh or shin
 * cutting through. Relative to the hot spot. Null when the cursor is out of reach.
 */
export function bestGrip(r: Ride, i: number): (Vec & { bend: -1 | 1 }) | null {
  const leg = LEGS[i];
  const hip = hipOf(r, leg);
  let dx = r.x - r.cx - r.mid.x;
  let dy = r.y - r.cy - r.mid.y;
  const d = Math.hypot(dx, dy);
  // Straight below when he is right on top of it and "his side" means nothing.
  dx = d > 1 ? dx / d : 0;
  dy = d > 1 ? dy / d : 1;
  const max = (leg.femur + leg.tibia) * 0.97;
  const min = Math.abs(leg.femur - leg.tibia) + 1;
  let fallback: (Vec & { bend: -1 | 1; cut: number }) | null = null;
  for (let deg = WRAP_DEGREES[leg.index]; deg > -24; deg -= 8) {
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad) * leg.side;
    const edge = outlinePoint(r.shape, dx * c + dy * s, dy * c - dx * s);
    const spot = pushOutside(r.shape, edge, 0.7);
    const reach = Math.hypot(spot.x - hip.x, spot.y - hip.y);
    if (reach > max || reach < min) continue;
    for (const bend of [outwardBend(r, leg, hip, spot), -outwardBend(r, leg, hip, spot)] as (-1 | 1)[]) {
      const cut = overlap(r.shape, hip, kneeOf(hip, spot, leg, bend), spot);
      if (cut < 0.45) return { x: spot.x, y: spot.y, bend };
      if (!fallback || cut < fallback.cut - 0.05) fallback = { x: spot.x, y: spot.y, bend, cut };
    }
  }
  return fallback && fallback.cut < 1.5 ? fallback : null;
}

/** The bend that puts the knee on the leg's own side of the body, away from the face. */
function outwardBend(r: Ride, leg: LegBuild, hip: Vec, foot: Vec): -1 | 1 {
  const rad = (r.angle * Math.PI) / 180;
  const a = kneeOf(hip, foot, leg, 1);
  const b = kneeOf(hip, foot, leg, -1);
  return ((a.x - b.x) * Math.cos(rad) + (a.y - b.y) * Math.sin(rad)) * leg.side > 0 ? 1 : -1;
}

/**
 * One frame of holding on. `cursor` is the hot spot. `dt` drives the body. `cursorDt` is the real time
 * since the last call, so a dropped frame doesn't look like a faster mouse.
 */
export function stepRide(
  r: Ride,
  cursor: Vec,
  shape: CursorShape,
  dt: number,
  cursorDt: number,
  rng: Rng
): 'holding' | 'thrown' | 'bored' {
  if (dt <= 0) return 'holding';
  r.t += dt;
  r.shape = shape;
  const glide = 1 - Math.exp(-9 * dt);
  r.mid.x += (shape.middle.x - r.mid.x) * glide;
  r.mid.y += (shape.middle.y - r.mid.y) * glide;

  // How hard is the cursor pulling? Changes of speed count most (a shake), plain speed a little (wind).
  const cdt = Math.max(dt, cursorDt);
  const rawVx = (cursor.x - r.cx) / cdt;
  const rawVy = (cursor.y - r.cy) / cdt;
  const kv = 1 - Math.exp(-cdt / 0.042);
  const oldVx = r.cvx;
  const oldVy = r.cvy;
  r.cvx += (rawVx - r.cvx) * kv;
  r.cvy += (rawVy - r.cvy) * kv;
  const accel = Math.hypot(r.cvx - oldVx, r.cvy - oldVy) / cdt;
  const speed = Math.hypot(r.cvx, r.cvy);
  const pull = accel / 30_000 + (speed / 4500) ** 2;
  r.load += (pull - r.load) * (1 - Math.exp(-cdt / 0.05));
  r.calm = r.load > 0.12 ? 0 : r.calm + dt;

  stepBody(r, cursor, dt);
  stepLegs(r, dt, rng);

  if (legsHolding(r) === 0) return 'thrown';
  // He waits for a quiet moment to hop off, but not forever.
  return r.t > r.stay && (r.calm > 1.5 || r.t > r.stay + 6) ? 'bored' : 'holding';
}

/** The body: a weight on springy legs, hanging from a solid cursor that moves. */
function stepBody(r: Ride, cursor: Vec, dt: number): void {
  const x0 = r.cx;
  const y0 = r.cy;
  const n = Math.max(1, Math.ceil(dt / 0.006), Math.min(12, Math.ceil(Math.hypot(cursor.x - x0, cursor.y - y0) / 9)));
  const h = dt / n;
  const cvx = (cursor.x - x0) / dt;
  const cvy = (cursor.y - y0) / dt;
  // With fewer legs on he hangs looser and lower.
  const grip = 0.55 + 0.45 * (legsHolding(r) / LEG_COUNT);
  const rest = REST_GAP + (1 - grip) * 7;
  for (let i = 1; i <= n; i++) {
    r.cx = x0 + ((cursor.x - x0) * i) / n;
    r.cy = y0 + ((cursor.y - y0) * i) / n;
    const pull = distanceOutside(r.shape, r.x - r.cx, r.y - r.cy);
    const along = (r.vx - cvx) * pull.nx + (r.vy - cvy) * pull.ny;
    const f = ((pull.d - rest) * PULL + along * PULL_DAMPING) * grip;
    r.vx -= (pull.nx * f + r.vx * AIR_DRAG) * h;
    r.vy -= (pull.ny * f + r.vy * AIR_DRAG - GRAVITY) * h;
    r.x += r.vx * h;
    r.y += r.vy * h;
    // Legs only stretch so far, and then the cursor drags him along. The other way he bumps into it.
    const out = distanceOutside(r.shape, r.x - r.cx, r.y - r.cy);
    const gap = Math.max(BODY_RADIUS, Math.min(MAX_GAP, out.d));
    if (gap !== out.d) {
      r.x += out.nx * (gap - out.d);
      r.y += out.ny * (gap - out.d);
      const way = gap > out.d ? 1 : -1;
      stopAgainst(r, out.nx * way, out.ny * way, cvx, cvy, way === 1 ? 0.25 : 0);
    }
    // His head points at the cursor he is hanging from, a little late and a little too far.
    const facing = (Math.atan2(r.cx + r.mid.x - r.x, r.y - r.cy - r.mid.y) * 180) / Math.PI;
    const turn = ((((facing - r.angle) % 360) + 540) % 360) - 180;
    r.angVel += (turn * 230 - r.angVel * 12.5) * h;
    r.angle += r.angVel * h;
  }
  r.angle = ((((r.angle + 180) % 360) + 360) % 360) - 180;
}

/** Take away the part of his speed (relative to the cursor) that runs against direction (nx, ny). */
function stopAgainst(r: Ride, nx: number, ny: number, cvx: number, cvy: number, bounce: number): void {
  const against = (r.vx - cvx) * nx + (r.vy - cvy) * ny;
  if (against >= 0) return;
  r.vx -= nx * against * (1 + bounce);
  r.vy -= ny * against * (1 + bounce);
}

const STEP_S = 0.1;
const REACH_S = 0.13;

function stepLegs(r: Ride, dt: number, rng: Rng): void {
  let stepping = 0;
  for (const leg of r.legs) if (leg.state === 'step') stepping++;
  // The first moment is free, so the grab itself can't fail.
  const settled = r.t > 0.6;

  if (r.calm > 2 && r.t > r.nextFidget) {
    // Getting comfortable: shuffle one foot. Now and then it slides off and he has to find the cursor again.
    r.nextFidget = r.t + 0.8 + rng() * 2.6;
    const i = Math.min(LEG_COUNT - 1, Math.floor(rng() * LEG_COUNT));
    const leg = r.legs[i];
    if (leg.state === 'hold') {
      const spot = bestGrip(r, i);
      if (rng() < 0.22 && legsHolding(r) > 4) letSlip(leg);
      else if (spot) startMove(leg, 'step', { ...spot, x: spot.x + (rng() - 0.5) * 4, y: spot.y + (rng() - 0.5) * 4 }, rng);
    }
  }

  r.legs.forEach((leg, i) => {
    leg.t += dt;
    if (leg.state === 'hold' || leg.state === 'step') {
      const over = r.load / (r.strength * (legsHolding(r) + GRIP.cling)) - GRIP.holds;
      if (settled && over > 0 && rng() < 1 - Math.exp(-GRIP.slip * over * dt)) {
        letSlip(leg);
        return;
      }
    }
    if (leg.state === 'step') {
      moveFoot(r, leg, i, dt / STEP_S);
      if (leg.k >= 1) {
        leg.state = 'hold';
        leg.t = 0;
      }
    } else if (leg.state === 'hold') {
      // Pressed into the cursor, or pulled off it: that he feels at once.
      const hip = hipOf(r, LEGS[i]);
      const stretch = Math.hypot(leg.x - hip.x, leg.y - hip.y) / (LEGS[i].femur + LEGS[i].tibia);
      const hurts = stretch > 1.03 || cutOf(r, leg, i) > 0.9;
      if (!hurts && (leg.t < leg.notice || stepping >= 3)) return;
      // Is this still a good spot? If the body swung around or the picture changed, move the foot.
      leg.t = 0;
      leg.notice = 0.05 + rng() * 0.13;
      // Shuffling about never costs him his last two feet. Only the mouse can do that.
      const spare = legsHolding(r) > 2;
      const spot = bestGrip(r, i);
      if (!spot) {
        if (hurts && spare) letSlip(leg);
        return;
      }
      const off = Math.abs(distanceOutside(r.shape, leg.x, leg.y).d - 0.7) > 1.6;
      if (off || Math.hypot(spot.x - leg.x, spot.y - leg.y) > (hurts ? 1 : 4)) {
        // Right around the other side is not a step: he has to let go and grab again.
        const across = distanceOutside(r.shape, (leg.x + spot.x) / 2, (leg.y + spot.y) / 2).d < -2.5;
        if (across && spare) letSlip(leg);
        else startMove(leg, 'step', spot, rng);
        stepping++;
      } else {
        leg.bend = spot.bend;
      }
    } else if (leg.state === 'loose') {
      flail(r, leg, i, dt);
      const chance = GRIP.regrab * r.strength * Math.max(0.05, 1 - r.load / GRIP.outOfReach);
      if (leg.t > 0.14 && rng() < 1 - Math.exp(-chance * dt)) {
        const spot = bestGrip(r, i);
        if (spot) startMove(leg, 'reach', spot, rng);
      }
    } else {
      moveFoot(r, leg, i, dt / REACH_S);
      if (leg.k < 1) return;
      // A swipe at the cursor. The wilder the ride, the more of them miss.
      const miss = Math.min(0.92, GRIP.clumsy + r.load / (GRIP.outOfReach * r.strength));
      if (rng() < miss) letSlip(leg);
      else {
        leg.state = 'hold';
        leg.t = 0;
      }
    }
  });
}

/** How deep leg `i` cuts into the cursor right now, with the better of its two knee positions. */
function cutOf(r: Ride, leg: RideLeg, i: number): number {
  const hip = hipOf(r, LEGS[i]);
  const cut = (bend: -1 | 1) => overlap(r.shape, hip, kneeOf(hip, leg, LEGS[i], bend), leg);
  const now = cut(leg.bend);
  if (now < 0.3) return now;
  // Change knees only when it clearly helps, so they don't flicker.
  const other = cut(leg.bend === 1 ? -1 : 1);
  if (now > other + 0.6) {
    leg.bend = leg.bend === 1 ? -1 : 1;
    return other;
  }
  return now;
}

function letSlip(leg: RideLeg): void {
  leg.state = 'loose';
  leg.t = 0;
}

function startMove(leg: RideLeg, state: 'step' | 'reach', to: Vec & { bend: -1 | 1 }, rng: Rng): void {
  leg.state = state;
  leg.fromX = leg.x;
  leg.fromY = leg.y;
  // Close to where he meant to put it.
  leg.toX = to.x + (rng() - 0.5) * 2.2;
  leg.toY = to.y + (rng() - 0.5) * 2.2;
  leg.bend = to.bend;
  leg.k = 0;
  leg.t = 0;
}

/** Slide a foot along its move, lifting it over the cursor's edge instead of through it. */
function moveFoot(r: Ride, leg: RideLeg, i: number, dk: number): void {
  leg.k = Math.min(1, leg.k + dk);
  const u = leg.k * leg.k * (3 - 2 * leg.k);
  const at = { x: leg.fromX + (leg.toX - leg.fromX) * u, y: leg.fromY + (leg.toY - leg.fromY) * u };
  const foot = pushOutside(r.shape, at, 0.7 + Math.sin(leg.k * Math.PI) * 2.6);
  leg.x = foot.x;
  leg.y = foot.y;
  if (leg.k < 1) slideOff(r, leg, i);
}

/** A leg in the air slides off the cursor: bring the foot back to his own side until the leg is clear. */
function slideOff(r: Ride, leg: RideLeg, i: number): void {
  const b = LEGS[i];
  const own = fromBody(r.x, r.y, r.angle, b.side * (b.femur + b.tibia) * 0.8, 2 + b.index * 2);
  for (let n = 0; n < 5 && cutOf(r, leg, i) > 0.5; n++) {
    const foot = pushOutside(r.shape, { x: leg.x + (own.x - r.cx - leg.x) * 0.3, y: leg.y + (own.y - r.cy - leg.y) * 0.3 }, 1);
    leg.x = foot.x;
    leg.y = foot.y;
  }
}

/** A loose leg trails behind the body's movement and paddles for something to hold. */
function flail(r: Ride, leg: RideLeg, i: number, dt: number): void {
  const b = LEGS[i];
  const a = r.t * (13 + b.index * 2.3) + i * 1.7;
  const want = fromBody(r.x, r.y, r.angle, b.side * (15 + Math.sin(a) * 4), -3 + b.index * 3.5 + Math.cos(a * 1.3) * 7);
  const k = 1 - Math.exp(-13 * dt);
  const drag = 0.012;
  const at = {
    x: leg.x + (want.x - r.cx - (r.vx - r.cvx) * drag - leg.x) * k,
    y: leg.y + (want.y - r.cy - (r.vy - r.cvy) * drag - leg.y) * k,
  };
  const foot = pushOutside(r.shape, at, 1);
  leg.x = foot.x;
  leg.y = foot.y;
  slideOff(r, leg, i);
}

export function rideMood(r: Ride): RideMood {
  const holding = legsHolding(r);
  if (r.t > 1 && (r.load > 0.75 || holding <= 4)) return 'scared';
  if (r.t < 2) return 'thrilled';
  if (r.calm < 1.2) return 'braced';
  return r.calm > 14 ? 'sleepy' : 'content';
}

/** Speed and spin he leaves with when he is thrown. */
export function throwVelocity(r: Ride, cap = 1550): { vx: number; vy: number; spin: number } {
  const sp = Math.hypot(r.vx, r.vy);
  const k = sp > cap ? cap / sp : 1;
  const vx = r.vx * k;
  const vy = r.vy * k;
  return { vx, vy, spin: Math.max(-560, Math.min(560, vx * 0.8 || 160)) };
}

// ------------------------------------------------------------------------------------------------
// Leg poses (world px)
// ------------------------------------------------------------------------------------------------

function fromBody(x: number, y: number, angle: number, lx: number, ly: number): Vec {
  const rad = (angle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: x + lx * c - ly * s, y: y + lx * s + ly * c };
}

/** All eight legs flung out like a star, trembling in the wind. `spread` 0..1 opens them. */
export function splayedLegs(x: number, y: number, angle: number, t: number, spread: number): FootPose[] {
  return LEGS.map(({ side, index, femur, tibia }, i) => {
    // Front legs reach up past his face, rear legs trail below. Each one drifts on its own.
    const deg = [-58, -20, 16, 50][index] + Math.sin(t * 5.3 + i * 1.9) * 6;
    const reach = (femur + tibia) * (0.5 + 0.42 * spread) + Math.sin(t * 7.1 + i * 2.7) * 1.1;
    const shiver = Math.sin(t * 41 + i * 2.1) * 4.5 * spread;
    const rad = ((deg + shiver) * Math.PI) / 180;
    return fromBody(x, y, angle, side * (4 + Math.cos(rad) * reach), Math.sin(rad) * reach - 1);
  });
}

/** His feet around the cursor, with each knee on the side that keeps the leg out of it. */
export function ridingLegs(r: Ride): FootPose[] {
  return r.legs.map((leg) => ({ x: r.cx + leg.x, y: r.cy + leg.y, bend: leg.bend }));
}

/** World px to the mascot's own drawing units, whose body centre is (50, 56). */
export function toMascotSpace(feet: readonly FootPose[], x: number, y: number, angle: number): FootPose[] {
  const rad = (angle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return feet.map((f) => {
    const dx = f.x - x;
    const dy = f.y - y;
    return { x: 50 + (dx * c + dy * s) / MASCOT_SCALE, y: 56 + (-dx * s + dy * c) / MASCOT_SCALE, bend: f.bend };
  });
}
