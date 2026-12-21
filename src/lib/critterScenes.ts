/**
 * Procedural orb choreography & smooth fade-envelope scheduler for Otto's chatbox spider.
 *
 * Design principles:
 * - Calm by default: going idle settles quietly into `rest` (3 softly breathing orbs under the
 *   spider) rather than immediately launching into frantic routines when the box is empty.
 * - Occasional, tasteful performances: after a natural quiet dwell (12–28s), one procedural
 *   orb scene smoothly fades in, plays for ~5.5–8s with per-run randomized harmonics, and smoothly
 *   fades back out into calm `rest`.
 * - Zero violent/clunky routines (no punching/boxing/sparring/burning paper) — pure luminous orbs,
 *   silky trails, constellations, light-prisms, Lissajous ribbons, and curious firefly interplay.
 */

export type CritterState = 'idle' | 'typing' | 'thinking' | 'working' | 'asking';

export type CritterScene =
  | 'rest'
  | 'juggle'
  | 'orbit'
  | 'constellation'
  | 'prism'
  | 'lissajous'
  | 'firefly'
  | 'perch'
  | 'embers'
  | 'workSync'
  | 'question';

export const IDLE_SHOW_SCENES: readonly CritterScene[] = [
  'juggle',
  'orbit',
  'constellation',
  'prism',
  'lissajous',
  'firefly',
];

export interface ProceduralSeed {
  /** Random direction flip (-1 or +1) so scenes feel organic and never canned. */
  dir: -1 | 1;
  /** Phase offset in radians. */
  phase: number;
  /** Subtle speed multiplier (0.86..1.16). */
  speed: number;
  /** Tilt / geometry flavor angle in radians. */
  tilt: number;
  /** Secondary harmonic selector (0..1). */
  flavor: number;
  /** Which orb leads (0, 1, or 2) in leader-based scenes like firefly/prism. */
  lead: 0 | 1 | 2;
}

export interface OrbTarget {
  x: number;
  y: number;
  /** Depth hint (-1 back .. +1 front) for subtle 3D scale/brightness modulation. */
  z: number;
  /** Subtle pulse brightness boost (0..1). */
  glow: number;
}

export interface SpiderPose {
  x: number;
  y: number;
  rot: number;
  face: -1 | 1;
}

export function smoothstep(u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  return u * u * (3 - 2 * u);
}

/**
 * Smooth 0 -> 1 -> 0 fade envelope for a timed scene.
 * For open-ended/continuous scenes (`duration <= 0`), fades smoothly 0 -> 1 over `fadeIn` seconds.
 */
export function sceneFadeEnvelope(
  elapsedSec: number,
  durationSec: number,
  fadeInSec = 0.75,
  fadeOutSec = 0.9
): number {
  if (elapsedSec <= 0) return 0;
  const fin = smoothstep(elapsedSec / Math.max(0.05, fadeInSec));
  if (durationSec <= 0) return fin;
  const remain = durationSec - elapsedSec;
  if (remain <= 0) return 0;
  const fout = smoothstep(remain / Math.max(0.05, fadeOutSec));
  return Math.min(fin, fout);
}

export function makeProceduralSeed(rnd: () => number = Math.random): ProceduralSeed {
  return {
    dir: rnd() < 0.5 ? -1 : 1,
    phase: rnd() * Math.PI * 2,
    speed: 0.88 + rnd() * 0.26,
    tilt: (rnd() - 0.5) * 0.7,
    flavor: rnd(),
    lead: (Math.floor(rnd() * 3) % 3) as 0 | 1 | 2,
  };
}

/** Natural calm dwell in `rest` (ms) before an idle micro-animation fades in. */
export function nextIdleRestDurationMs(rnd: () => number = Math.random, initial = false): number {
  // Entering idle (e.g. box just cleared) always rests peacefully first before doing anything playful.
  return initial ? Math.round(11_000 + rnd() * 10_000) : Math.round(15_000 + rnd() * 14_000);
}

/** Duration (ms) of one playful idle micro-scene before fading smoothly back to `rest`. */
export function nextIdleShowDurationMs(scene: CritterScene, rnd: () => number = Math.random): number {
  switch (scene) {
    case 'constellation':
    case 'prism':
      return Math.round(6800 + rnd() * 2400);
    case 'firefly':
      return Math.round(6200 + rnd() * 2200);
    default:
      return Math.round(5800 + rnd() * 2400);
  }
}

/** Pick the next idle performance without repeating the last one. */
export function pickNextIdleScene(lastShow: CritterScene | null, rnd: () => number = Math.random): CritterScene {
  const pool = IDLE_SHOW_SCENES;
  const idx = Math.floor(rnd() * pool.length);
  const picked = pool[idx];
  if (picked === lastShow && pool.length > 1) {
    return pool[(idx + 1) % pool.length];
  }
  return picked;
}

/** Determine the resting/base scene for an active `CritterState`. */
export function baseSceneForState(state: CritterState): CritterScene {
  switch (state) {
    case 'typing':
      return 'perch';
    case 'thinking':
      return 'embers';
    case 'working':
      return 'workSync';
    case 'asking':
      return 'question';
    case 'idle':
    default:
      return 'rest';
  }
}

/**
 * Compute procedural target position for orb `i` (0..2) in `scene`.
 * `env` (0..1) smoothly blends idle show scenes from/to the calm `rest` positions so transitions
 * glide seamlessly with zero pops.
 */
export function computeOrbTarget(params: {
  scene: CritterScene;
  i: number;
  t: number;
  ts: number;
  sx: number;
  sy: number;
  half: number;
  seed: ProceduralSeed;
  env: number;
}): OrbTarget {
  const { scene, i, t, ts, sx, sy, half, seed, env } = params;
  const ph = i * ((Math.PI * 2) / 3);

  // Calm resting trio directly underneath the spider
  const restX = sx - 6 + i * 6;
  const restY = sy + half + 5 + Math.sin(t * 1.45 - i * 0.75) * 1.1;
  if (scene === 'rest') {
    return { x: restX, y: restY, z: 0, glow: 0.15 + 0.12 * Math.sin(t * 1.45 - i * 0.75) };
  }

  let raw: OrbTarget;
  const st = ts * seed.speed;

  switch (scene) {
    case 'juggle': {
      // Silky overhead fountain / cascade arc into the headroom above the composer
      const a = st * 2.55 * seed.dir + ph + seed.phase;
      const base = sy - half + 2;
      const peak = Math.max(8, Math.min(21, base - 4));
      const rx = 8.5 + seed.flavor * 3;
      raw = {
        x: sx + Math.cos(a) * rx,
        y: base - Math.abs(Math.sin(a)) * peak,
        z: Math.sin(a * 0.5) * 0.45,
        glow: 0.35 + Math.abs(Math.sin(a)) * 0.5,
      };
      break;
    }

    case 'orbit': {
      // 3D tilted planetary / atomic rings around the spider (each orb on a distinct tilted plane)
      const a = st * 1.85 * seed.dir + ph + seed.phase;
      const rx = 16.5 + (i - 1) * 1.5;
      const ry = 7.2 + Math.abs(seed.tilt) * 2.5;
      const planeTilt = seed.tilt + (i - 1) * 0.48;
      const lx = Math.cos(a) * rx;
      const ly = Math.sin(a) * ry;
      const cosT = Math.cos(planeTilt);
      const sinT = Math.sin(planeTilt);
      raw = {
        x: sx + lx * cosT - ly * sinT,
        y: sy - 1 + lx * sinT + ly * cosT,
        z: Math.sin(a),
        glow: 0.3 + (Math.sin(a) * 0.5 + 0.5) * 0.55,
      };
      break;
    }

    case 'constellation': {
      // Orbs float smoothly out to a rotating procedural constellation triangle above/around Otto
      const baseAngle = -Math.PI * 0.5 + ph + seed.tilt * 0.6 + Math.sin(st * 0.55) * 0.35 * seed.dir;
      const rad = 16 + (i === seed.lead ? 4 : 0) + Math.sin(st * 1.3 + ph) * 1.6;
      const cx = sx + Math.cos(baseAngle) * rad * 1.18;
      const cy = sy - 5 + Math.sin(baseAngle) * rad * 0.78;
      raw = {
        x: cx,
        y: cy,
        z: Math.sin(st * 0.9 + ph) * 0.35,
        glow: 0.45 + 0.45 * (0.5 + 0.5 * Math.sin(st * 2.4 + ph)),
      };
      break;
    }

    case 'prism': {
      // Sleek light-prism triangle positioned cleanly above/beside the spider for refraction beams
      const sweep = Math.sin(st * 0.7) * 0.22 * seed.dir;
      const verts = [
        { a: -Math.PI * 0.5 + sweep, rx: 14, ry: 17 },
        { a: 0.22 + sweep, rx: 19, ry: 10 },
        { a: Math.PI - 0.22 + sweep, rx: 19, ry: 10 },
      ];
      const v = verts[(i + seed.lead) % 3];
      const pulse = Math.max(0, Math.sin(st * 2.8 - i * 1.05));
      raw = {
        x: sx + Math.cos(v.a) * v.rx,
        y: sy - 3 + Math.sin(v.a) * v.ry + Math.sin(st * 1.8 + ph) * 1.0,
        z: 0.15,
        glow: 0.35 + pulse * 0.65,
      };
      break;
    }

    case 'lissajous': {
      // Hypnotic procedural figure-8 / harmonic ribbon wave overhead
      const freqX = seed.flavor < 0.5 ? 1.55 : 2.1;
      const freqY = seed.flavor < 0.5 ? 3.1 : 1.4;
      const a = st * 1.25 * seed.dir + ph * 0.65 + seed.phase;
      raw = {
        x: sx + Math.sin(a * freqX) * 17,
        y: sy - 5 + Math.sin(a * freqY + 0.6) * 11,
        z: Math.cos(a * freqX) * 0.65,
        glow: 0.4 + 0.45 * Math.abs(Math.cos(a)),
      };
      break;
    }

    case 'firefly': {
      // One curious lead orb loops playfully near the spider's visor while the other two softly hover below
      if (i === seed.lead) {
        const a = st * 1.9 * seed.dir + seed.phase;
        const swoop = Math.sin(st * 0.95);
        raw = {
          x: sx + Math.sin(a) * (12 + swoop * 4),
          y: sy - half - 4 - Math.abs(Math.cos(a * 0.7)) * 9 + Math.sin(a * 2) * 2.5,
          z: Math.cos(a) * 0.7,
          glow: 0.65 + 0.35 * Math.sin(st * 5.2),
        };
      } else {
        const side = (i + 1) % 3 === seed.lead ? -1 : 1;
        raw = {
          x: sx + side * 6.5 + Math.sin(st * 1.4 + i) * 1.5,
          y: sy + half + 4.5 + Math.sin(st * 2.1 + ph) * 1.6,
          z: -0.1,
          glow: 0.25 + 0.15 * Math.sin(st * 2 + i),
        };
      }
      break;
    }

    case 'perch': {
      // Calm, attentive typing hover — tight subtle halo near the spider
      return {
        x: sx - 5 + i * 5,
        y: sy - half + 2.5 + Math.sin(t * 2.2 + ph) * 0.8,
        z: 0,
        glow: 0.32 + 0.15 * Math.sin(t * 2.8 + ph),
      };
    }

    case 'embers': {
      // Warm rising magma helix during model thinking
      const a = t * 1.05 + ph;
      const lift = ((t * 0.32 + i / 3) % 1);
      return {
        x: sx + Math.cos(a) * (12.5 - lift * 2.5),
        y: sy + 5 - lift * 18 + Math.sin(a * 2) * 1.5,
        z: Math.sin(a),
        glow: 0.5 + 0.45 * Math.sin(lift * Math.PI),
      };
    }

    case 'workSync': {
      // Sleek synchronized quantum-orbit with data-pulse harmonic while Otto is running tools
      const a = t * 2.15 + ph;
      const breathe = 14.5 + Math.sin(t * 2.4) * 2.2;
      return {
        x: sx + Math.cos(a) * breathe,
        y: sy - 2 + Math.sin(a) * 8.2,
        z: Math.sin(a),
        glow: 0.55 + 0.4 * (0.5 + 0.5 * Math.sin(t * 4.5 + ph)),
      };
    }

    case 'question': {
      const pts = [
        { x: -3.5, y: -10 },
        { x: 4.5, y: -4.5 },
        { x: 0, y: 4 },
      ];
      const bob = Math.sin(t * 3.1 + i * 0.7) * 1.6;
      return {
        x: sx + 15 + pts[i].x,
        y: sy + pts[i].y - bob,
        z: 0.2,
        glow: 0.5 + 0.35 * Math.sin(t * 3.4 + i),
      };
    }
  }

  // Idle performances smoothly blend from calm rest -> scene -> calm rest via `env`
  return {
    x: restX + (raw.x - restX) * env,
    y: restY + (raw.y - restY) * env,
    z: raw.z * env,
    glow: 0.18 + (raw.glow - 0.18) * env,
  };
}

/** Subtle, graceful procedural spider pose matching the active scene and fade envelope `env`. */
export function computeSpiderPose(params: {
  scene: CritterScene;
  t: number;
  ts: number;
  seed: ProceduralSeed;
  env: number;
  leadOrbDx?: number;
}): SpiderPose {
  const { scene, t, ts, seed, env, leadOrbDx = 0 } = params;
  const st = ts * seed.speed;

  switch (scene) {
    case 'rest':
      return { x: 0, y: Math.sin(t * 1.45) * 0.45, rot: 0, face: 1 };
    case 'juggle':
      return {
        x: 0,
        y: -Math.abs(Math.sin(st * 5.1)) * 1.4 * env,
        rot: Math.sin(st * 2.55 * seed.dir) * 5.5 * env,
        face: 1,
      };
    case 'orbit':
      return {
        x: 0,
        y: Math.sin(st * 1.85) * 1.1 * env,
        rot: Math.cos(st * 1.85 * seed.dir) * 4 * env,
        face: 1,
      };
    case 'constellation':
      return {
        x: 0,
        y: (-1.4 + Math.sin(st * 1.4) * 0.7) * env,
        rot: Math.sin(st * 0.8 * seed.dir) * 4.5 * env,
        face: 1,
      };
    case 'prism':
      return {
        x: 0,
        y: env === 0 ? 0 : -0.9 * env,
        rot: env === 0 ? 0 : (-6 * seed.dir + Math.sin(st * 1.4) * 2.5) * env,
        face: 1,
      };
    case 'lissajous':
      return {
        x: Math.sin(st * 1.25 * seed.dir) * 1.6 * env,
        y: Math.sin(st * 2.5) * 0.9 * env,
        rot: Math.sin(st * 1.25 * seed.dir) * 6.5 * env,
        face: 1,
      };
    case 'firefly': {
      // Spider tilts curiously to watch the playful lead orb and gives a soft little hop
      const tilt = Math.max(-11, Math.min(11, leadOrbDx * 0.65)) * env;
      const hop = Math.max(0, Math.sin(st * 2.4)) * 1.6 * env;
      return {
        x: Math.max(-2.2, Math.min(2.2, leadOrbDx * 0.14)) * env,
        y: -hop,
        rot: tilt,
        face: 1,
      };
    }
    case 'workSync':
      return {
        x: 0,
        y: Math.sin(t * 2.6) * 0.9,
        rot: Math.sin(t * 1.6) * 3.5,
        face: 1,
      };
    case 'embers':
      return {
        x: 0,
        y: Math.sin(t * 1.8) * 0.8,
        rot: Math.sin(t * 1.1) * 2.5,
        face: 1,
      };
    default:
      return { x: 0, y: Math.sin(t * 1.6) * 0.4, rot: 0, face: 1 };
  }
}
