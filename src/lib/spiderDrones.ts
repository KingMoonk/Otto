/**
 * Otto's drones: tiny brushed-metal quadcopters the spider launches from its back. They hover near a
 * target, rattle off short machine-gun bursts that chip text and walls, and some of them finish by
 * dive-bombing a target and exploding.
 *
 * Also the blast maths shared by drone kamikazes, tunnel bursts and slams: which things in a blast
 * radius get hit, how hard, and which way they fly.
 *
 * Pure data + logic (no DOM, no canvas): the spider overlay steps drones and turns their events into
 * effects; the overlay draws them.
 */

export const MAX_DRONES = 4;

export type DronePhase = 'launch' | 'seek' | 'strafe' | 'windup' | 'dive' | 'return' | 'gone';

export interface SpiderDrone {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Body roll (rad), from sideways acceleration. */
  tilt: number;
  phase: DronePhase;
  phaseAge: number;
  age: number;
  /** Where it is shooting / diving at. */
  targetX: number;
  targetY: number;
  /** Hover station it holds while strafing (offset from the target). */
  stationDX: number;
  stationDY: number;
  /** Rounds left in the current burst, and time to the next round / next burst. */
  burstLeft: number;
  nextShotIn: number;
  burstsLeft: number;
  /** Decided at launch: finishes with a dive-bomb instead of flying home. */
  kamikaze: boolean;
  /** Muzzle flash timer (s). */
  muzzle: number;
  /** Rotor spin phase (rad). */
  rotor: number;
  seed: number;
}

export interface DroneWorld {
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** Where drones fly home to (the spider's back). */
  homeX: number;
  homeY: number;
  /** A fresh target for gunfire or a dive (null keeps the current one). */
  pickTarget: (d: SpiderDrone) => { x: number; y: number } | null;
}

/** What a drone did this step (the overlay turns it into effects). */
export type DroneEvent = 'none' | 'shot' | 'explode' | 'docked';

let nextDroneId = 1;

export interface SpawnDroneOptions {
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  /** 0..1 chance it will kamikaze (default 0.35). */
  kamikazeChance?: number;
  rng?: () => number;
}

export function createDrone(o: SpawnDroneOptions): SpiderDrone {
  const rng = o.rng ?? Math.random;
  const side = rng() < 0.5 ? -1 : 1;
  return {
    id: nextDroneId++,
    x: o.x,
    y: o.y,
    vx: side * (40 + rng() * 80),
    vy: -220 - rng() * 90,
    tilt: 0,
    phase: 'launch',
    phaseAge: 0,
    age: 0,
    targetX: o.targetX,
    targetY: o.targetY,
    stationDX: side * (55 + rng() * 45),
    stationDY: -(36 + rng() * 40),
    burstLeft: 0,
    nextShotIn: 0.25 + rng() * 0.3,
    burstsLeft: 2 + Math.floor(rng() * 3),
    kamikaze: rng() < (o.kamikazeChance ?? 0.35),
    muzzle: 0,
    rotor: rng() * Math.PI * 2,
    seed: rng() * 1000,
  };
}

/** Seconds between rounds in a burst, rounds per burst, pause between bursts. */
export const DRONE_FIRE_INTERVAL = 0.075;
export const DRONE_BURST_ROUNDS = 7;
export const DRONE_BURST_PAUSE = 0.55;
/** Dive-bomb: wind-up time, acceleration, top speed, how close counts as a hit, and give-up time. */
export const DRONE_WINDUP_S = 0.45;
export const DRONE_DIVE_ACCEL = 1500;
export const DRONE_DIVE_MAX_SPEED = 640;
export const DRONE_HIT_RADIUS = 9;
export const DRONE_DIVE_TIMEOUT_S = 1.8;
/** Total time out before it heads home no matter what. */
export const DRONE_MAX_SORTIE_S = 16;

/** Steer toward (tx, ty) with a critically damped spring, capped acceleration. */
function steer(d: SpiderDrone, tx: number, ty: number, dt: number, stiffness: number, maxAccel: number): void {
  const k = stiffness;
  const c = 2 * Math.sqrt(k);
  let ax = (tx - d.x) * k - d.vx * c;
  let ay = (ty - d.y) * k - d.vy * c;
  const m = Math.hypot(ax, ay);
  if (m > maxAccel) {
    ax = (ax / m) * maxAccel;
    ay = (ay / m) * maxAccel;
  }
  d.vx += ax * dt;
  d.vy += ay * dt;
  d.tilt += (Math.max(-0.6, Math.min(0.6, ax / 900)) - d.tilt) * Math.min(1, dt * 10);
}

function setPhase(d: SpiderDrone, phase: DronePhase): void {
  d.phase = phase;
  d.phaseAge = 0;
}

/**
 * Advance a drone one step. Returns 'shot' when it fires a round (aim from the muzzle at its
 * target), 'explode' when a dive-bomb arrives (at the drone's position), 'docked' when it is home.
 */
export function stepDrone(d: SpiderDrone, dt: number, w: DroneWorld, rng: () => number = Math.random): DroneEvent {
  if (d.phase === 'gone') return 'none';
  d.age += dt;
  d.phaseAge += dt;
  d.rotor += dt * 70;
  d.muzzle = Math.max(0, d.muzzle - dt);
  let ev: DroneEvent = 'none';

  if (d.age > DRONE_MAX_SORTIE_S && d.phase !== 'dive' && d.phase !== 'windup' && d.phase !== 'return') {
    setPhase(d, 'return');
  }

  switch (d.phase) {
    case 'launch': {
      // Thrown up off the spider's back, rotors catch it.
      d.vy += 520 * dt;
      d.vx *= Math.pow(0.96, dt * 60);
      if (d.phaseAge > 0.32) setPhase(d, 'seek');
      break;
    }
    case 'seek':
    case 'strafe': {
      const bob = Math.sin(d.age * 5.2 + d.seed) * 4;
      const sx = d.targetX + d.stationDX;
      const sy = d.targetY + d.stationDY + bob;
      steer(d, sx, sy, dt, d.phase === 'seek' ? 14 : 22, 1200);
      if (d.phase === 'seek' && Math.hypot(sx - d.x, sy - d.y) < 26) {
        setPhase(d, 'strafe');
        d.burstLeft = DRONE_BURST_ROUNDS;
        d.nextShotIn = 0.12;
      } else if (d.phase === 'seek' && d.phaseAge > 2.2) {
        // Close enough: open fire on the way in.
        setPhase(d, 'strafe');
        d.burstLeft = DRONE_BURST_ROUNDS;
      }
      if (d.phase === 'strafe') {
        d.nextShotIn -= dt;
        if (d.nextShotIn <= 0) {
          if (d.burstLeft > 0) {
            d.burstLeft--;
            d.nextShotIn = DRONE_FIRE_INTERVAL * (0.8 + rng() * 0.4);
            d.muzzle = 0.045;
            // Recoil kicks it back off the target a touch.
            const ax = d.targetX - d.x;
            const ay = d.targetY - d.y;
            const m = Math.hypot(ax, ay) || 1;
            d.vx -= (ax / m) * 14;
            d.vy -= (ay / m) * 14;
            ev = 'shot';
          } else {
            d.burstsLeft--;
            if (d.burstsLeft <= 0) {
              // A kamikaze dives on the very thing it has been shooting.
              setPhase(d, d.kamikaze ? 'windup' : 'return');
            } else {
              d.burstLeft = DRONE_BURST_ROUNDS;
              d.nextShotIn = DRONE_BURST_PAUSE * (0.8 + rng() * 0.6);
              // Strafe: swap sides or pick a new mark between bursts.
              if (rng() < 0.45) {
                const t = w.pickTarget(d);
                if (t) {
                  d.targetX = t.x;
                  d.targetY = t.y;
                  setPhase(d, 'seek');
                }
              } else {
                d.stationDX = -d.stationDX * (0.8 + rng() * 0.4);
              }
            }
          }
        }
      }
      break;
    }
    case 'windup': {
      // Pull up, hang for a beat (eye goes red), then commit.
      steer(d, d.x, d.targetY - 70, dt, 10, 900);
      if (d.phaseAge >= DRONE_WINDUP_S) setPhase(d, 'dive');
      break;
    }
    case 'dive': {
      const dx = d.targetX - d.x;
      const dy = d.targetY - d.y;
      const dist = Math.hypot(dx, dy) || 1;
      d.vx += (dx / dist) * DRONE_DIVE_ACCEL * dt;
      d.vy += (dy / dist) * DRONE_DIVE_ACCEL * dt;
      // Bleed off sideways drift so it homes in.
      const along = (d.vx * dx + d.vy * dy) / dist;
      const sideX = d.vx - (dx / dist) * along;
      const sideY = d.vy - (dy / dist) * along;
      d.vx -= sideX * Math.min(1, dt * 6);
      d.vy -= sideY * Math.min(1, dt * 6);
      const sp = Math.hypot(d.vx, d.vy);
      if (sp > DRONE_DIVE_MAX_SPEED) {
        d.vx = (d.vx / sp) * DRONE_DIVE_MAX_SPEED;
        d.vy = (d.vy / sp) * DRONE_DIVE_MAX_SPEED;
      }
      d.tilt = Math.atan2(d.vy, d.vx) * 0.25;
      // Arrives (or would pass the target this step), or ran out of time.
      if (dist <= DRONE_HIT_RADIUS + sp * dt || d.phaseAge > DRONE_DIVE_TIMEOUT_S) {
        d.x = dist <= DRONE_HIT_RADIUS + sp * dt ? d.targetX : d.x;
        d.y = dist <= DRONE_HIT_RADIUS + sp * dt ? d.targetY : d.y;
        setPhase(d, 'gone');
        return 'explode';
      }
      break;
    }
    case 'return': {
      steer(d, w.homeX, w.homeY - 10, dt, 16, 1400);
      if (Math.hypot(w.homeX - d.x, w.homeY - 10 - d.y) < 14 || d.phaseAge > 4) {
        setPhase(d, 'gone');
        return 'docked';
      }
      break;
    }
  }

  d.x += d.vx * dt;
  d.y += d.vy * dt;
  // Keep inside the play area (a dive is allowed to hit the edge: it explodes there).
  if (d.x < w.left + 6) {
    d.x = w.left + 6;
    d.vx = Math.abs(d.vx) * 0.4;
  } else if (d.x > w.right - 6) {
    d.x = w.right - 6;
    d.vx = -Math.abs(d.vx) * 0.4;
  }
  if (d.y < w.top + 6) {
    d.y = w.top + 6;
    d.vy = Math.abs(d.vy) * 0.4;
  } else if (d.y > w.bottom - 6) {
    d.y = w.bottom - 6;
    d.vy = -Math.abs(d.vy) * 0.4;
  }
  return ev;
}

// ---------------------------------------------------------------------------------------------
// Hitscan: bullets against axis-aligned rects (text lines, ledges, dividers).
// ---------------------------------------------------------------------------------------------

export type DroneRectKind = 'text' | 'divider' | 'ledge';

export interface DroneRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  kind: DroneRectKind;
}

export interface DroneRayHit {
  hit: boolean;
  x: number;
  y: number;
  dist: number;
  /** Surface normal at the hit (unit, axis-aligned). */
  nx: number;
  ny: number;
  kind: DroneRectKind | 'none';
  index: number;
}

export function makeRayHit(): DroneRayHit {
  return { hit: false, x: 0, y: 0, dist: 0, nx: 0, ny: 0, kind: 'none', index: -1 };
}

/**
 * Cast a ray from (ox, oy) along unit (dx, dy) against `rects`; writes the nearest hit into `out`
 * (reused, no allocation). Rects that contain the origin are skipped (the drone is never "inside").
 */
export function raycastRects(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  rects: readonly DroneRect[],
  maxDist: number,
  out: DroneRayHit
): boolean {
  out.hit = false;
  out.dist = maxDist;
  out.x = ox + dx * maxDist;
  out.y = oy + dy * maxDist;
  out.nx = -dx;
  out.ny = -dy;
  out.kind = 'none';
  out.index = -1;
  const invX = Math.abs(dx) > 1e-6 ? 1 / dx : 1e9;
  const invY = Math.abs(dy) > 1e-6 ? 1 / dy : 1e9;
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (ox >= r.left && ox <= r.right && oy >= r.top && oy <= r.bottom) continue;
    const tx1 = (r.left - ox) * invX;
    const tx2 = (r.right - ox) * invX;
    const ty1 = (r.top - oy) * invY;
    const ty2 = (r.bottom - oy) * invY;
    const tminX = Math.min(tx1, tx2);
    const tminY = Math.min(ty1, ty2);
    const tEnter = Math.max(tminX, tminY);
    const tExit = Math.min(Math.max(tx1, tx2), Math.max(ty1, ty2));
    if (tExit < tEnter || tEnter < 0 || tEnter >= out.dist) continue;
    out.hit = true;
    out.dist = tEnter;
    out.x = ox + dx * tEnter;
    out.y = oy + dy * tEnter;
    if (tminX > tminY) {
      out.nx = dx > 0 ? -1 : 1;
      out.ny = 0;
    } else {
      out.nx = 0;
      out.ny = dy > 0 ? -1 : 1;
    }
    out.kind = r.kind;
    out.index = i;
  }
  return out.hit;
}

// ---------------------------------------------------------------------------------------------
// Blasts: what gets hit, how hard, which way it flies.
// ---------------------------------------------------------------------------------------------

/** 1 at the center of a blast, falling smoothly to 0 at its edge (0 outside). */
export function blastFalloff(dist: number, radius: number): number {
  if (radius <= 0 || dist >= radius) return 0;
  const k = 1 - dist / radius;
  return k * k * (3 - 2 * k);
}

export interface BlastVictim<T> {
  item: T;
  dist: number;
  /** 0..1 strength at this distance. */
  falloff: number;
  /** Unit direction from the blast center out to the victim (straight up when at the center). */
  dirX: number;
  dirY: number;
}

/**
 * Everything within `radius` of (cx, cy), nearest first, at most `max`. Items closer than
 * `minSpacing` to an already-chosen one are skipped (one victim per spot).
 */
export function selectBlastVictims<T extends { x: number; y: number }>(
  items: readonly T[],
  cx: number,
  cy: number,
  radius: number,
  max: number,
  minSpacing = 0
): BlastVictim<T>[] {
  const inside: BlastVictim<T>[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const dx = it.x - cx;
    const dy = it.y - cy;
    const dist = Math.hypot(dx, dy);
    if (dist >= radius) continue;
    inside.push({
      item: it,
      dist,
      falloff: blastFalloff(dist, radius),
      dirX: dist > 1e-3 ? dx / dist : 0,
      dirY: dist > 1e-3 ? dy / dist : -1,
    });
  }
  inside.sort((a, b) => a.dist - b.dist);
  const out: BlastVictim<T>[] = [];
  for (let i = 0; i < inside.length && out.length < max; i++) {
    const v = inside[i];
    if (minSpacing > 0) {
      let tooClose = false;
      for (let j = 0; j < out.length; j++) {
        if (Math.hypot(out[j].item.x - v.item.x, out[j].item.y - v.item.y) < minSpacing) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
    }
    out.push(v);
  }
  return out;
}

/**
 * Launch velocity for something thrown by a blast: outward, stronger near the center, with an
 * upward kick (explosions throw things up more than sideways).
 */
export function blastLaunch(v: { dirX: number; dirY: number; falloff: number }, power: number): { vx: number; vy: number } {
  const speed = power * (0.3 + 0.7 * v.falloff);
  return { vx: v.dirX * speed, vy: v.dirY * speed - speed * 0.45 };
}
