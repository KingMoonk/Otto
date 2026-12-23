import { createCalmGate, getCalmLevel } from '../lib/calm';
import { motionFrameDelayMs } from '../lib/motionStyle';
import React, { useEffect, useRef } from 'react';
import { cavityHealFrac, chunkToWorld, type RipChunk, type RipDebris } from '../lib/terrainRip';
import { advanceChannel, biteHeat, biteOpenFrac, createChannel, resetChannel, type BiteSpot } from '../lib/spiderAntics';

export interface FireDomainBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface FireObstacleRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  kind?: 'divider' | 'text';
  /** Live sampled DOM content & computed styling for authentic text/code/UI cell-fracture */
  text?: string;
  font?: string;
  textColor?: string;
  bgColor?: string;
  borderColor?: string;
}

export interface FractureImpulse {
  x: number;
  y: number;
  pullDirX: number;
  pullDirY: number;
  material: 'divider' | 'text' | 'wall';
  /** Compact localized radius (default ~9px for small web-yank rips) */
  radius?: number;
  /** Number of polygonal shards to rip out */
  shardCount?: number;
  /** Number of granular rubble / pixel / spark grains */
  grainCount?: number;
}

export type ExcavationMethod = 'dig' | 'burn' | 'tazer';

export interface DividerBreachVisual {
  id: number;
  x: number;
  y: number;
  maxHalfHeight: number;
  /** 0..1 aperture opening fraction (0 = closed, 1 = full pass-through hole) */
  openFrac: number;
  /** 1..0 remaining open lifetime before sealing shut */
  remainingFrac: number;
  stage: 'burning' | 'open' | 'sealing';
  method?: ExcavationMethod;
  bgColor: string;
}

export interface TunnelVisual {
  id: number;
  method: ExcavationMethod;
  entryX: number;
  entryY: number;
  ctrl1X: number;
  ctrl1Y: number;
  ctrl2X: number;
  ctrl2Y: number;
  exitX: number;
  exitY: number;
  /** 0..1 how far Otto has carved along the underground tunnel */
  progress: number;
  /** 0..1 entry borehole open fraction */
  entryOpen: number;
  /** 0..1 exit borehole open fraction */
  exitOpen: number;
  /** 0..1 healing fraction (0 = fresh, 1 = fully healed) */
  healFrac: number;
  /** Live moving burrow head coordinates */
  headX: number;
  headY: number;
  stage: 'digging_entry' | 'diving' | 'tunneling' | 'emerging' | 'healing';
  bgColor: string;
}

export interface FireEmitterState {
  active: boolean;
  /** 'flame' = AAA FBM blue/amber plasma flamethrower; 'tazer' = destructive chain-lightning electrocution beam */
  beamMode?: 'flame' | 'tazer';
  /** Exact world-space mouth coordinates */
  x: number;
  y: number;
  /** Normalized live sweeping plasma/flamethrower direction */
  dirX: number;
  dirY: number;
  /** Configurable self-heal duration in seconds (default 2.5s) */
  healSeconds?: number;
  /** Viewport / panel domain bounding box */
  domain: FireDomainBox | null;
  /** Live DOM panel dividers, chat text blocks & CodeMirror code lines */
  obstacles: FireObstacleRect[];
  /** Imperative localized fracture bursts triggered by Otto's Web-Yank rips */
  pendingImpulses?: FractureImpulse[];
  /** Active temporary laser/claw-dug pass-through holes in solid panel dividers */
  breaches?: DividerBreachVisual[];
  /** Active subterranean tunnels excavated across floors, dividers, panels & tabs */
  tunnels?: TunnelVisual[];
  /** Web-gripped chunks of text / ground being torn out (owned and stepped by the spider overlay). */
  rips?: RipChunk[];
  /** Crumbs shed by torn chunks, waiting to become falling grains. */
  pendingDebris?: RipDebris[];
  /** Explosions (drone kamikazes) and dust bursts (tunnel bursts, slams) waiting to be spawned. */
  pendingBlasts?: BlastRequest[];
  /** Small lasting fires (a burning sheet, a burning computer): flames, smoke and ash for a while. */
  pendingFires?: FireSourceRequest[];
  /** Extinguisher sprays: put out lasting fires in the radius and choke nearby flames to smoke. */
  pendingDouses?: { x: number; y: number; r: number }[];
  /** Wakes the fire canvas immediately when sleeping idle (0ms latency). */
  wake?: () => void;
}

/**
 * Keep an effect inside a band of a box: drawn clipped to the rect (bottom corners rounded) and
 * fading out toward the band's top edge; particles that leave it die.
 */
export interface ClipBand {
  l: number;
  t: number;
  r: number;
  b: number;
  /** Bottom corner radius. */
  rr: number;
}

function clipToBand(ctx: CanvasRenderingContext2D, c: ClipBand): void {
  ctx.beginPath();
  ctx.roundRect(c.l, c.t, c.r - c.l, c.b - c.t, [0, 0, c.rr, c.rr]);
  ctx.clip();
}

/** 0..1 fade for a particle approaching the top of its band. */
function bandFade(c: ClipBand | undefined, y: number): number {
  if (!c) return 1;
  return Math.max(0, Math.min(1, (y - c.t) / 14));
}

function outsideBand(c: ClipBand, x: number, y: number): boolean {
  return y < c.t - 4 || y > c.b + 6 || x < c.l - 6 || x > c.r + 6;
}

/** A small fire that burns in place for a while (nothing real burns: it is only drawn). */
export interface FireSourceRequest {
  x: number;
  y: number;
  /** Width of the burning area (px). */
  w: number;
  seconds: number;
  /** 0..1 how big the flames get. */
  intensity: number;
  /** Shed grey ash flakes (burning paper). */
  ash?: boolean;
  /** Smoke only, no flames (a puff out of a hot hole). */
  smokeOnly?: boolean;
  /** Size / speed scale for the puffs (default 1; ~0.5 for box-sized effects). */
  scale?: number;
  clip?: ClipBand;
}

interface FireSource {
  x: number;
  y: number;
  w: number;
  age: number;
  life: number;
  intensity: number;
  ash: boolean;
  acc: number;
  smokeOnly: boolean;
  scale: number;
  clip?: ClipBand;
}

/** One bite of the laser channel: an opening in the surface with a molten rim that heals shut. */
interface ChannelBite {
  x: number;
  y: number;
  r: number;
  nx: number;
  ny: number;
  age: number;
  life: number;
  bg: string;
}

/** An explosion for the fire sim: a turbulent fireball, plume and cooling smoke (or a dust-only burst). */
export interface BlastRequest {
  x: number;
  y: number;
  /** Blast radius (px). */
  radius: number;
  /** false = no fire: a burst of dirt and dust only. */
  fire: boolean;
  /** Text/divider spots inside the blast to fracture (cavities heal at the usual rate). */
  fractures?: { x: number; y: number; material: 'divider' | 'text' | 'wall' }[];
  /** Box-sized blast: fewer, slower, smaller billows and embers. */
  small?: boolean;
  clip?: ClipBand;
}

interface VolumetricFireCanvasProps {
  emitterRef: React.MutableRefObject<FireEmitterState>;
}

interface FlamePuff {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  maxRadius: number;
  age: number;
  life: number;
  heat: number;
  seed: number;
  spin: number;
  rot: number;
  variant: number;
  stretchBias: number;
  /** 'blast' = explosion fireball: billowing, cooling from white-hot to soot. */
  kind: 'flame' | 'smoke' | 'blast';
  /** Buoyancy / turbulence scale (small box effects rise gently). */
  scale?: number;
  clip?: ClipBand;
}

/** A live explosion: flash, shockwave ring and a scorch mark that fades with the heal time. */
interface BlastFx {
  x: number;
  y: number;
  radius: number;
  age: number;
  life: number;
  fire: boolean;
  seed: number;
  clip?: ClipBand;
}

interface SampledVisual {
  glyph: string;
  font: string;
  textColor: string;
  bgColor: string;
  borderColor: string;
  isVerticalDivider: boolean;
}

/** Cell-Fractured Irregular Polygonal Shard displaying real sliced glyphs or UI borders */
interface FractureShard {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  spin: number;
  age: number;
  life: number;
  /** Local polygon vertices relative to (0, 0) */
  verts: { x: number; y: number }[];
  material: 'divider' | 'text' | 'wall';
  glyph: string;
  font: string;
  textColor: string;
  bgColor: string;
  borderColor: string;
  glyphOffsetX: number;
  glyphOffsetY: number;
  isVerticalDivider: boolean;
  heat: number;
  settled: boolean;
}

/** Color-Matched Granular UI Pixel Crumbs + Fine Velocity-Streaked Incandescent Sparks */
interface GranularVoxel {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rot: number;
  spin: number;
  age: number;
  life: number;
  color: string;
  kind: 'pixel' | 'dust' | 'sparkBlue' | 'sparkHot' | 'dirt' | 'slag' | 'ash';
  settled: boolean;
  clip?: ClipBand;
}

/** Self-Healing Voronoi Cell-Fracture Cavity (blends with real panel bgColor to chip out live UI!) */
interface FractureZone {
  x: number;
  y: number;
  nx: number;
  ny: number;
  radius: number;
  age: number;
  life: number;
  seed: number;
  material: 'divider' | 'text' | 'wall';
  bgColor: string;
  accentColor: string;
  cracks: { x1: number; y1: number; x2: number; y2: number; x3: number; y3: number }[];
  cells: { cx: number; cy: number; verts: { x: number; y: number }[]; phase: number }[];
}

interface RayHit {
  x: number;
  y: number;
  nx: number;
  ny: number;
  dist: number;
  material: 'divider' | 'text' | 'wall';
  obstacle: FireObstacleRect | null;
}

interface ProceduralVfxAtlas {
  smokeClouds: HTMLCanvasElement[];
  smokeGlowCyan: HTMLCanvasElement;
  smokeGlowWarm: HTMLCanvasElement;
  flameDeepBlue: HTMLCanvasElement[];
  flameCyanBody: HTMLCanvasElement[];
  flameWarmCore: HTMLCanvasElement[];
  flameWhiteHeart: HTMLCanvasElement;
  fireball: HTMLCanvasElement[];
}

// ============================================================================
// PROCEDURAL MULTI-OCTAVE FBM NOISE SPRITE GENERATOR (PRE-BAKED ONCE AT MOUNT)
// Eliminates flat circles completely -> authentic AAA turbulent fire & 3D smoke
// ============================================================================

function hash2D(ix: number, iy: number, seed: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function valueNoise2D(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2D(ix, iy, seed);
  const b = hash2D(ix + 1, iy, seed);
  const c = hash2D(ix, iy + 1, seed);
  const d = hash2D(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm2D(x: number, y: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise2D(x * freq, y * freq, seed + o * 31) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.04;
  }
  return sum / norm;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Bake a 128x128 turbulent, domain-warped flame-tongue sprite with licking curled tip & soft edges */
function bakeFlameTongueSprite(
  size: number,
  seed: number,
  palette: 'deepBlue' | 'cyanBody' | 'warmCore' | 'whiteHeart'
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  if (!g) return c;
  const img = g.createImageData(size, size);
  const d = img.data;

  for (let py = 0; py < size; py++) {
    const ny = (py / (size - 1)) * 2 - 1; // -1 = top tip, +1 = bottom root
    for (let px = 0; px < size; px++) {
      const nx = (px / (size - 1)) * 2 - 1;

      // Vertical teardrop / tapered flame tongue profile: fuller rounded root, tapering upward to licking tip
      const upness = Math.max(0, Math.min(1, (0.82 - ny) / 1.68)); // 0 at bottom, 1 at top tip
      const widthScale =
        palette === 'whiteHeart'
          ? 0.52 - upness * 0.26
          : 0.72 - Math.pow(upness, 1.35) * 0.52;

      // Domain-warped FBM turbulence — intensifies toward the licking upper tip!
      const warpAmt = (0.18 + upness * 0.62) * (palette === 'whiteHeart' ? 0.45 : 1.0);
      const wx = (fbm2D(nx * 2.8 + 4.1, ny * 3.1 + 1.7, seed + 11, 4) - 0.5) * warpAmt;
      const wy = (fbm2D(nx * 2.9 - 2.3, ny * 2.6 + 6.4, seed + 29, 4) - 0.5) * warpAmt * 0.72;

      const sx = (nx + wx) / Math.max(0.14, widthScale);
      const sy = (ny - 0.14 + wy) / 0.84;
      const dist = Math.hypot(sx, sy);

      // High-frequency licking filament detail inside the flame body
      const detail = fbm2D((nx + wx * 1.4) * 5.2, (ny + wy * 1.4) * 4.4, seed + 73, 4);
      const ridge = 1 - Math.abs(detail * 2 - 1); // crisp wispy fire filaments

      let density = smoothstep(1.05, 0.16, dist) * (0.58 + ridge * 0.58);
      // Soft vignette so zero pixels ever touch the canvas boundary
      const edgeMask = smoothstep(1.0, 0.72, Math.max(Math.abs(nx), Math.abs(ny)));
      density *= edgeMask;

      // Sharpen curling flame tongues slightly while preserving silky feathered edges
      density = Math.max(0, Math.min(1, Math.pow(density, 1.18)));

      const idx = (py * size + px) * 4;
      if (density <= 0.008) {
        d[idx + 3] = 0;
        continue;
      }

      // Heat decreases gently toward outer edges and tips for natural temperature gradients
      const heat = Math.max(0, Math.min(1, density * (1.15 - upness * 0.36)));
      let r = 0;
      let gr = 0;
      let b = 0;
      let a = density;

      if (palette === 'deepBlue') {
        // Rich sapphire -> electric cobalt -> crisp cyan filament highlights
        r = 6 + heat * 36;
        gr = 38 + Math.pow(heat, 1.15) * 168;
        b = 165 + heat * 90;
        a = smoothstep(0.03, 0.85, density) * 0.86;
      } else if (palette === 'cyanBody') {
        // Electric plasma cyan -> luminous aqua-white core
        r = 18 + Math.pow(heat, 1.7) * 218;
        gr = 155 + heat * 100;
        b = 245 + heat * 10;
        a = smoothstep(0.05, 0.82, density) * 0.9;
      } else if (palette === 'warmCore') {
        // Superheated crimson-orange -> blazing amber -> molten yellow-white heart
        r = 215 + heat * 40;
        gr = 32 + Math.pow(heat, 1.35) * 205;
        b = Math.pow(heat, 2.8) * 185;
        a = smoothstep(0.08, 0.86, density) * 0.88;
      } else {
        // Incandescent white-cyan ignition heart
        r = 190 + heat * 65;
        gr = 238 + heat * 17;
        b = 255;
        a = smoothstep(0.04, 0.78, density) * 0.96;
      }

      d[idx] = clampByte(r);
      d[idx + 1] = clampByte(gr);
      d[idx + 2] = clampByte(b);
      d[idx + 3] = clampByte(a * 255);
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** Bake a 128x128 silky 3D-shaded FBM volumetric smoke cloud sprite (zero circle outlines!) */
function bakeSmokeCloudSprite(size: number, seed: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  if (!g) return c;
  const img = g.createImageData(size, size);
  const d = img.data;

  for (let py = 0; py < size; py++) {
    const ny = (py / (size - 1)) * 2 - 1;
    for (let px = 0; px < size; px++) {
      const nx = (px / (size - 1)) * 2 - 1;
      const r = Math.hypot(nx, ny);
      if (r >= 0.99) continue;

      const wx = (fbm2D(nx * 2.2 + 3.1, ny * 2.2 - 1.4, seed + 5, 4) - 0.5) * 0.48;
      const wy = (fbm2D(nx * 2.2 - 4.7, ny * 2.2 + 2.8, seed + 17, 4) - 0.5) * 0.48;
      const n = fbm2D((nx + wx) * 2.8 + 1.2, (ny + wy) * 2.8 + 1.2, seed + 41, 4);
      const nUp = fbm2D((nx + wx) * 2.8 + 1.2, (ny + wy - 0.14) * 2.8 + 1.2, seed + 41, 4);

      const radial = smoothstep(0.96, 0.14, r + (n - 0.5) * 0.42);
      const alpha = radial * (0.42 + n * 0.68) * smoothstep(0.99, 0.72, r);
      if (alpha <= 0.008) continue;

      // Subtle directional volumetric self-shadowing across billow ridges
      const bevel = Math.max(-0.5, Math.min(0.5, (n - nUp) * 2.6));
      const shade = 0.5 + bevel * 0.55 - ny * 0.12;
      const cr = 10 + shade * 24;
      const cg = 15 + shade * 30;
      const cb = 24 + shade * 40;

      const idx = (py * size + px) * 4;
      d[idx] = clampByte(cr);
      d[idx + 1] = clampByte(cg);
      d[idx + 2] = clampByte(cb);
      d[idx + 3] = clampByte(Math.min(1, alpha) * 210);
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** Bake soft FBM backlit smoke-scattering glow sprite */
function bakeSmokeBacklightSprite(size: number, rCol: number, gCol: number, bCol: number, seed: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  if (!g) return c;
  const img = g.createImageData(size, size);
  const d = img.data;

  for (let py = 0; py < size; py++) {
    const ny = (py / (size - 1)) * 2 - 1;
    for (let px = 0; px < size; px++) {
      const nx = (px / (size - 1)) * 2 - 1;
      const dist = Math.hypot(nx, ny);
      if (dist >= 0.98) continue;
      const n = fbm2D(nx * 2.6 + 2.1, ny * 2.6 - 1.8, seed, 3);
      const a = smoothstep(0.96, 0.05, dist) * (0.55 + n * 0.55) * 0.65;
      const idx = (py * size + px) * 4;
      d[idx] = rCol;
      d[idx + 1] = gCol;
      d[idx + 2] = bCol;
      d[idx + 3] = clampByte(a * 255);
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

function createProceduralVfxAtlas(): ProceduralVfxAtlas {
  return {
    smokeClouds: [bakeSmokeCloudSprite(112, 101), bakeSmokeCloudSprite(112, 211)],
    smokeGlowCyan: bakeSmokeBacklightSprite(96, 40, 215, 255, 307),
    smokeGlowWarm: bakeSmokeBacklightSprite(96, 255, 106, 36, 409),
    flameDeepBlue: [
      bakeFlameTongueSprite(112, 503, 'deepBlue'),
      bakeFlameTongueSprite(112, 619, 'deepBlue'),
    ],
    flameCyanBody: [
      bakeFlameTongueSprite(112, 709, 'cyanBody'),
      bakeFlameTongueSprite(112, 823, 'cyanBody'),
    ],
    flameWarmCore: [
      bakeFlameTongueSprite(96, 911, 'warmCore'),
      bakeFlameTongueSprite(96, 1021, 'warmCore'),
    ],
    flameWhiteHeart: bakeFlameTongueSprite(80, 1103, 'whiteHeart'),
    fireball: [bakeFireballSprite(88, 1201), bakeFireballSprite(88, 1307)],
  };
}

/** Bake a round, billowing explosion fireball: white-yellow core through orange to a dark red fringe. */
function bakeFireballSprite(size: number, seed: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  if (!g) return c;
  const img = g.createImageData(size, size);
  const d = img.data;
  for (let py = 0; py < size; py++) {
    const ny = (py / (size - 1)) * 2 - 1;
    for (let px = 0; px < size; px++) {
      const nx = (px / (size - 1)) * 2 - 1;
      const r = Math.hypot(nx, ny);
      if (r >= 0.99) continue;
      const wx = (fbm2D(nx * 2.4 + 1.3, ny * 2.4 - 2.2, seed + 3, 4) - 0.5) * 0.5;
      const wy = (fbm2D(nx * 2.4 - 3.1, ny * 2.4 + 0.7, seed + 19, 4) - 0.5) * 0.5;
      const n = fbm2D((nx + wx) * 3.1, (ny + wy) * 3.1, seed + 47, 4);
      const density = smoothstep(0.98, 0.2, r + (n - 0.5) * 0.55) * smoothstep(0.99, 0.75, r);
      if (density <= 0.01) continue;
      // Billow cores run hotter than the fringe.
      const heat = Math.max(0, Math.min(1, density * (1.25 - r * 0.6) * (0.7 + n * 0.6)));
      const idx = (py * size + px) * 4;
      d[idx] = clampByte(150 + heat * 105);
      d[idx + 1] = clampByte(28 + Math.pow(heat, 1.25) * 200);
      d[idx + 2] = clampByte(Math.pow(heat, 3) * 150);
      d[idx + 3] = clampByte(Math.min(1, density * 1.15) * 235);
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

// ============================================================================
// REAL DOM TEXT / CODE / DIVIDER VISUAL SAMPLING & VORONOI CELL FRACTURE
// ============================================================================

/** Sample the actual character(s), font, text color, background color & border at (x, y) */
function sampleObstacleVisual(
  ob: FireObstacleRect | null,
  x: number,
  _y: number,
  material: 'divider' | 'text' | 'wall'
): SampledVisual {
  if (!ob) {
    return {
      glyph: '',
      font: '500 12px monospace',
      textColor: material === 'divider' ? '#475569' : '#94a3b8',
      bgColor: '#090d16',
      borderColor: '#334155',
      isVerticalDivider: material === 'divider',
    };
  }

  const width = Math.max(1, ob.right - ob.left);
  const height = Math.max(1, ob.bottom - ob.top);
  const isVerticalDivider = ob.kind === 'divider' || height > width * 2.2;

  let glyph = '';
  if (ob.text && ob.text.length > 0 && material === 'text') {
    const frac = Math.max(0, Math.min(0.99, (x - ob.left) / width));
    const idx = Math.floor(frac * ob.text.length);
    const slice = ob.text.slice(Math.max(0, idx - 1), Math.min(ob.text.length, idx + 2)).trim();
    glyph = slice || ob.text[idx] || ob.text.trim().slice(0, 2);
  }

  return {
    glyph,
    font: ob.font || '500 12px ui-monospace, SFMono-Regular, Menlo, monospace',
    textColor: ob.textColor || (material === 'divider' ? '#64748b' : '#e2e8f0'),
    bgColor: ob.bgColor || '#0a0e17',
    borderColor: ob.borderColor || '#334155',
    isVerticalDivider,
  };
}

/** Find the closest sampled DOM obstacle around an imperative impulse point (e.g., Web-Yank) */
function findNearestObstacle(
  obstacles: FireObstacleRect[],
  x: number,
  y: number
): FireObstacleRect | null {
  let best: FireObstacleRect | null = null;
  let bestDist = 42;
  for (let i = 0; i < obstacles.length; i++) {
    const ob = obstacles[i];
    const cx = Math.max(ob.left, Math.min(ob.right, x));
    const cy = Math.max(ob.top, Math.min(ob.bottom, y));
    const d = Math.hypot(x - cx, y - cy);
    if (d < bestDist) {
      bestDist = d;
      best = ob;
    }
  }
  return best;
}

/** Generate a crisp irregular convex Voronoi cell polygon (4–6 sides) */
function makeCellPolygon(radius: number, sides = 5): { x: number; y: number }[] {
  const verts: { x: number; y: number }[] = [];
  const step = (Math.PI * 2) / sides;
  for (let i = 0; i < sides; i++) {
    const ang = i * step + (Math.random() - 0.5) * step * 0.44;
    const r = radius * (0.56 + Math.random() * 0.56);
    verts.push({ x: Math.cos(ang) * r, y: Math.sin(ang) * r });
  }
  return verts;
}

/** Build a cell-fractured cavity zone matching the real underlying panel bgColor & UI accent */
function createFractureZone(
  x: number,
  y: number,
  nx: number,
  ny: number,
  material: 'divider' | 'text' | 'wall',
  visual: SampledVisual,
  healSeconds = 2.5,
  radiusOverride?: number
): FractureZone {
  const radius =
    radiusOverride ?? (material === 'divider' ? 7.5 + Math.random() * 4 : 6 + Math.random() * 4);
  const crackCount = radiusOverride && radiusOverride <= 8 ? 3 : 4 + Math.floor(Math.random() * 3);
  const cracks: FractureZone['cracks'] = [];
  for (let i = 0; i < crackCount; i++) {
    const a1 = (i / crackCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.48;
    const len1 = radius * (0.62 + Math.random() * 0.62);
    const x1 = Math.cos(a1) * (radius * 0.18);
    const y1 = Math.sin(a1) * (radius * 0.18);
    const x2 = Math.cos(a1) * len1;
    const y2 = Math.sin(a1) * len1;
    const a2 = a1 + (Math.random() - 0.5) * 0.85;
    const len2 = radius * (0.4 + Math.random() * 0.48);
    cracks.push({
      x1,
      y1,
      x2,
      y2,
      x3: x2 + Math.cos(a2) * len2,
      y3: y2 + Math.sin(a2) * len2,
    });
  }

  const cellCount = 4 + Math.floor(Math.random() * 3);
  const cells: FractureZone['cells'] = [];
  for (let i = 0; i < cellCount; i++) {
    const ang = (i / cellCount) * Math.PI * 2 + Math.random() * 0.5;
    const d = i === 0 ? 0 : radius * (0.26 + Math.random() * 0.34);
    cells.push({
      cx: Math.cos(ang) * d,
      cy: Math.sin(ang) * d,
      verts: makeCellPolygon(radius * (i === 0 ? 0.5 : 0.32 + Math.random() * 0.14), 5),
      phase: Math.random() * Math.PI * 2,
    });
  }

  return {
    x,
    y,
    nx,
    ny,
    radius,
    age: 0,
    life: Math.max(1.0, Math.min(7.0, healSeconds)) * (0.88 + Math.random() * 0.24),
    seed: Math.random() * 100,
    material,
    bgColor: visual.bgColor,
    accentColor: material === 'text' ? visual.textColor : visual.borderColor,
    cracks,
    cells,
  };
}

/** Raycast Otto's sweeping plasma beam against live DOM panel dividers, chat text, code lines & outer walls */
function raycastBeam(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  dom: FireDomainBox,
  obstacles: FireObstacleRect[],
  maxDist = 520
): RayHit {
  let bestT = maxDist;
  let nx = -dx;
  let ny = -dy;
  let material: RayHit['material'] = 'wall';
  let hitObstacle: FireObstacleRect | null = null;

  if (dx < -0.0001) {
    const t = (dom.left + 2 - ox) / dx;
    if (t > 4 && t < bestT) {
      bestT = t;
      nx = 1;
      ny = 0;
      material = 'wall';
      hitObstacle = null;
    }
  } else if (dx > 0.0001) {
    const t = (dom.right - 2 - ox) / dx;
    if (t > 4 && t < bestT) {
      bestT = t;
      nx = -1;
      ny = 0;
      material = 'wall';
      hitObstacle = null;
    }
  }
  if (dy < -0.0001) {
    const t = (dom.top + 2 - oy) / dy;
    if (t > 4 && t < bestT) {
      bestT = t;
      nx = 0;
      ny = 1;
      material = 'wall';
      hitObstacle = null;
    }
  } else if (dy > 0.0001) {
    const t = (dom.bottom - 2 - oy) / dy;
    if (t > 4 && t < bestT) {
      bestT = t;
      nx = 0;
      ny = -1;
      material = 'wall';
      hitObstacle = null;
    }
  }

  for (let i = 0; i < obstacles.length; i++) {
    const ob = obstacles[i];
    if (ox >= ob.left - 8 && ox <= ob.right + 8 && oy >= ob.top - 16 && oy <= ob.bottom + 8) {
      continue;
    }
    const invX = Math.abs(dx) > 0.0001 ? 1 / dx : 1e9;
    const invY = Math.abs(dy) > 0.0001 ? 1 / dy : 1e9;
    const tx1 = (ob.left - ox) * invX;
    const tx2 = (ob.right - ox) * invX;
    const tminX = Math.min(tx1, tx2);
    const tmaxX = Math.max(tx1, tx2);

    const ty1 = (ob.top - oy) * invY;
    const ty2 = (ob.bottom - oy) * invY;
    const tminY = Math.min(ty1, ty2);
    const tmaxY = Math.max(ty1, ty2);

    const tEnter = Math.max(tminX, tminY);
    const tExit = Math.min(tmaxX, tmaxY);
    if (tExit >= Math.max(10, tEnter) && tEnter > 10 && tEnter < bestT) {
      bestT = tEnter;
      if (tminX > tminY) {
        nx = dx > 0 ? -1 : 1;
        ny = 0;
      } else {
        nx = 0;
        ny = dy > 0 ? -1 : 1;
      }
      material = ob.kind === 'divider' ? 'divider' : 'text';
      hitObstacle = ob;
    }
  }

  return {
    x: ox + dx * bestT,
    y: oy + dy * bestT,
    nx,
    ny,
    dist: bestT,
    material,
    obstacle: hitObstacle,
  };
}

/**
 * AAA Procedural FBM Volumetric Fire + Authentic Live-DOM Text/Code/UI Cell-Fracture Engine!
 *
 * - Pre-baked 4-octave domain-warped FBM flame tongues & silky 3D backlit smoke clouds (zero flat circles!)
 * - Velocity-aligned stretching & symmetric thermal curl buoyancy
 * - Real DOM visual sampling: fractured Voronoi shards literally clip & carry the real text glyphs, syntax colors,
 *   and 1px UI divider lines directly under the laser / web-yank impact point!
 * - Cavity erasure masks blend seamlessly with panel bgColor and nanite self-heal cleanly over `healSeconds`!
 */
// ============================================================================
// WEB-RIP CHUNKS: torn-out mounds of ground / single characters, and the seams they leave
// ============================================================================

function tracePoly(ctx: CanvasRenderingContext2D, verts: { x: number; y: number }[], scale = 1): void {
  ctx.beginPath();
  for (let i = 0; i < verts.length; i++) {
    const v = verts[i];
    if (i === 0) ctx.moveTo(v.x * scale, v.y * scale);
    else ctx.lineTo(v.x * scale, v.y * scale);
  }
  ctx.closePath();
}

/** Deterministic 0..1 noise from a seed (stable crack patterns frame to frame). */
function seeded(seed: number, i: number): number {
  const v = Math.sin(seed * 12.9898 + i * 78.233) * 43758.5453;
  return v - Math.floor(v);
}

/** The hole a rip leaves: the content is gone (panel background / dark pit) until it heals. */
function drawRipCavity(ctx: CanvasRenderingContext2D, r: RipChunk): void {
  const isText = r.surface === 'text';
  const heal = cavityHealFrac(r);
  const scale = 1 - heal * 0.97;
  if (scale <= 0.04) return;
  ctx.save();
  ctx.translate(r.originX, r.originY);

  // While straining: hairline cracks spread out from the seam as tension builds.
  if (!r.wasTorn) {
    const t = r.tension;
    if (t > 0.08) {
      ctx.beginPath();
      const n = isText ? 3 : 6;
      for (let i = 0; i < n; i++) {
        const v = r.cavityVerts[Math.floor(seeded(r.seed, i) * r.cavityVerts.length)];
        const a = Math.atan2(v.y, v.x) + (seeded(r.seed, i + 9) - 0.5) * 0.9;
        const len = r.size * (0.25 + seeded(r.seed, i + 17) * 0.6) * t;
        const mx = v.x + Math.cos(a) * len * 0.55;
        const my = v.y + Math.sin(a) * len * 0.55;
        ctx.moveTo(v.x, v.y);
        ctx.lineTo(mx, my);
        ctx.lineTo(mx + Math.cos(a + 0.5) * len * 0.45, my + Math.sin(a + 0.5) * len * 0.45);
      }
      ctx.strokeStyle = 'rgba(15, 18, 26, 0.9)';
      ctx.lineWidth = 0.9;
      ctx.globalAlpha = Math.min(1, t * 1.4);
      ctx.stroke();
    }
    // The real content under the chunk is covered; the chunk copy is drawn (displaced) on top.
    ctx.globalAlpha = 1;
    if (isText && r.glyphBox) {
      const b = r.glyphBox;
      ctx.fillStyle = r.bgColor;
      ctx.fillRect(b.left - 0.5, b.top - 0.5, b.right - b.left + 1, b.bottom - b.top + 1);
    } else {
      tracePoly(ctx, r.verts);
      ctx.fillStyle = r.bgColor;
      ctx.fill();
      if (r.mound > 0.08) {
        // The mound is lifting out: a pit opens underneath it (wires show once the dirt neck goes).
        ctx.fillStyle = 'rgba(8, 6, 5, 0.9)';
        ctx.globalAlpha = Math.min(1, r.mound * 1.4);
        ctx.fill();
        ctx.strokeStyle = '#4a3b30';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
    // A dark gap opens along the seam just before it tears.
    if (t > 0.45) {
      tracePoly(ctx, r.cavityVerts);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
      ctx.lineWidth = 0.6 + (t - 0.45) * 2.2;
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  // Torn: the seam is an empty pit that shrinks closed as it heals.
  if (isText && r.glyphBox && heal === 0) {
    const b = r.glyphBox;
    ctx.fillStyle = r.bgColor;
    ctx.fillRect(b.left - 0.5, b.top - 0.5, b.right - b.left + 1, b.bottom - b.top + 1);
  }
  tracePoly(ctx, r.cavityVerts, scale);
  ctx.fillStyle = r.bgColor;
  ctx.globalAlpha = 1;
  ctx.fill();
  if (!isText) {
    // Depth: darker toward the inside of the material, with an exposed soil rim.
    const g = ctx.createRadialGradient(r.inwardX * r.size * 0.5, r.inwardY * r.size * 0.5, 0, 0, 0, r.size * 1.3 * scale);
    g.addColorStop(0, 'rgba(0, 0, 0, 0.78)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0.35)');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = '#4a3b30';
    ctx.lineWidth = 1.6 * scale;
    ctx.globalAlpha = 0.85 * (1 - heal);
    ctx.stroke();
    // A few loose grains stuck to the seam wall.
    for (let i = 0; i < 7; i++) {
      const v = r.cavityVerts[Math.floor(seeded(r.seed, i + 40) * r.cavityVerts.length)];
      ctx.fillStyle = r.soilColors[i % r.soilColors.length];
      ctx.fillRect(v.x * scale * 0.9 - 0.8, v.y * scale * 0.9 - 0.8, 1.6, 1.6);
    }
  } else {
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
    ctx.lineWidth = 0.8;
    ctx.globalAlpha = 0.8 * (1 - heal);
    ctx.stroke();
  }
  if (heal > 0) {
    // Healing: the same cyan stitch as the other self-healing damage.
    tracePoly(ctx, r.cavityVerts, scale);
    ctx.strokeStyle = '#5CEEFF';
    ctx.lineWidth = 0.9;
    ctx.globalAlpha = 0.55 * (1 - heal * 0.6);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * The dirt neck of a mound being tugged up: a column of soil from the seam to the lifted clump,
 * narrowing and breaking up as the neck crumbles (until only the wires hold it).
 */
function drawRipNeck(ctx: CanvasRenderingContext2D, r: RipChunk): void {
  if (r.surface === 'text' || r.stage !== 'straining' || r.mound < 0.03 || r.neck < 0.03) return;
  const tx = -r.inwardY;
  const ty = r.inwardX;
  const base = r.size * 1.05;
  const top = r.size * (0.55 + 0.35 * r.neck);
  const ox = r.originX;
  const oy = r.originY;
  // The clump sits a little into its own polygon; meet it at its grip point.
  const cx = r.x + r.inwardX * r.size * 0.3;
  const cy = r.y + r.inwardY * r.size * 0.3;
  // Neck pinches in the middle as it fails.
  const pinch = 1 - (1 - r.neck) * 0.75;
  const mx = (ox + cx) / 2;
  const my = (oy + cy) / 2;
  const mid = ((base + top) / 2) * pinch;
  const j = (i: number) => (seeded(r.seed, i) - 0.5) * 2.2 * (1.2 - r.neck);
  ctx.save();
  ctx.globalAlpha = Math.min(1, r.neck * 1.6);
  ctx.beginPath();
  ctx.moveTo(ox - tx * base, oy - ty * base);
  ctx.quadraticCurveTo(mx - tx * (mid + 2) + j(1), my - ty * (mid + 2) + j(2), cx - tx * top, cy - ty * top);
  ctx.lineTo(cx + tx * top, cy + ty * top);
  ctx.quadraticCurveTo(mx + tx * (mid + 2) + j(3), my + ty * (mid + 2) + j(4), ox + tx * base, oy + ty * base);
  ctx.closePath();
  const g = ctx.createLinearGradient(ox, oy, cx, cy);
  g.addColorStop(0, '#241d19');
  g.addColorStop(1, '#4a3d33');
  ctx.fillStyle = g;
  ctx.fill();
  ctx.clip();
  // Grains and stones in the neck (stable pattern from the chunk's specks).
  const n = Math.min(r.specks.length, 26);
  for (let i = 0; i < n; i++) {
    const sp = r.specks[i];
    const u = seeded(r.seed, i + 60);
    const s = (seeded(r.seed, i + 90) - 0.5) * 2;
    const px = ox + (cx - ox) * u + tx * s * base * 0.8;
    const py = oy + (cy - oy) * u + ty * s * base * 0.8;
    ctx.fillStyle = sp.color;
    ctx.fillRect(px - sp.r * 0.5, py - sp.r * 0.5, sp.r, sp.r);
  }
  ctx.restore();
}

/** The torn-out piece itself: a dirt mound (with the strip of surface it came from) or a letter plate. */
function drawRipChunk(ctx: CanvasRenderingContext2D, r: RipChunk, tSec: number): void {
  if (r.stage === 'gone') return;
  const shrink = r.stage === 'crumbling' ? Math.max(0, 1 - r.crumble) : 1;
  if (shrink <= 0.03) return;
  ctx.save();
  ctx.translate(r.x, r.y);
  ctx.rotate(r.rot);
  ctx.scale(shrink, shrink);
  ctx.globalAlpha = r.stage === 'crumbling' ? 0.4 + 0.6 * shrink : 1;

  if (r.surface === 'text') {
    tracePoly(ctx, r.verts);
    ctx.fillStyle = r.bgColor;
    ctx.fill();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.lineWidth = 0.7;
    ctx.stroke();
    if (r.glyph) {
      ctx.save();
      tracePoly(ctx, r.verts);
      ctx.clip();
      ctx.font = r.font || '500 12px monospace';
      ctx.fillStyle = r.textColor || '#e2e8f0';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(r.glyph, r.glyphX ?? 0, (r.glyphY ?? 0) + 0.5);
      ctx.restore();
    }
  } else if (!r.wasTorn && r.mound <= 0.12) {
    // Still in place, lifting: looks like the surface it is part of, outlined by the opening seam.
    tracePoly(ctx, r.verts);
    ctx.fillStyle = r.bgColor;
    ctx.fill();
    ctx.save();
    ctx.clip();
    const tx0 = -r.inwardY;
    const ty0 = r.inwardX;
    ctx.beginPath();
    ctx.moveTo(-tx0 * r.size * 2, -ty0 * r.size * 2);
    ctx.lineTo(tx0 * r.size * 2, ty0 * r.size * 2);
    ctx.strokeStyle = r.surfaceColor;
    ctx.lineWidth = r.surface === 'divider' ? 2.2 : 1.6;
    ctx.stroke();
    ctx.restore();
    tracePoly(ctx, r.verts);
    ctx.strokeStyle = `rgba(74, 59, 48, ${0.3 + r.tension * 0.7})`;
    ctx.lineWidth = 0.8 + r.tension;
    ctx.stroke();
  } else {
    // Soil body, darker toward the deep side.
    tracePoly(ctx, r.verts);
    const deepX = r.inwardX * r.size;
    const deepY = r.inwardY * r.size;
    const g = ctx.createLinearGradient(0, 0, deepX, deepY);
    g.addColorStop(0, '#4a3d33');
    g.addColorStop(1, '#241d19');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.save();
    ctx.clip();
    for (let i = 0; i < r.specks.length; i++) {
      const sp = r.specks[i];
      ctx.fillStyle = sp.color;
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, sp.r, 0, Math.PI * 2);
      ctx.fill();
    }
    // The strip of real surface (divider / ledge / ceiling / wall line) torn out with the dirt.
    const tx = -r.inwardY;
    const ty = r.inwardX;
    ctx.beginPath();
    ctx.moveTo(-tx * r.size * 2, -ty * r.size * 2);
    ctx.lineTo(tx * r.size * 2, ty * r.size * 2);
    ctx.strokeStyle = r.surfaceColor;
    ctx.lineWidth = r.surface === 'divider' ? 2.2 : 2.6;
    ctx.stroke();
    // A thin band of the panel background on the open side of that line.
    ctx.beginPath();
    ctx.moveTo(-tx * r.size * 2 - r.inwardX * 2.4, -ty * r.size * 2 - r.inwardY * 2.4);
    ctx.lineTo(tx * r.size * 2 - r.inwardX * 2.4, ty * r.size * 2 - r.inwardY * 2.4);
    ctx.strokeStyle = r.bgColor;
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.restore();
    tracePoly(ctx, r.verts);
    ctx.strokeStyle = 'rgba(12, 10, 9, 0.9)';
    ctx.lineWidth = 0.9;
    ctx.stroke();
  }

  // Strain shimmer at the grip point while the web pulls.
  if (r.attached && r.stage !== 'loose' && r.stage !== 'crumbling') {
    ctx.beginPath();
    ctx.arc(0, 0, 1.6 + Math.sin(tSec * 30) * 0.4, 0, Math.PI * 2);
    ctx.fillStyle = '#E0FBFF';
    ctx.globalAlpha = 0.85;
    ctx.fill();
  }
  ctx.restore();
}

export const VolumetricFireCanvas: React.FC<VolumetricFireCanvasProps> = React.memo(({ emitterRef }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Pre-bake procedural FBM sprites once (~4ms total, 0ms per frame afterwards!)
    const atlas = createProceduralVfxAtlas();

    const puffs: FlamePuff[] = [];
    const shards: FractureShard[] = [];
    const grains: GranularVoxel[] = [];
    const zones: FractureZone[] = [];
    const blasts: BlastFx[] = [];
    // The laser channel: bites chewed into text and ledges, bite by bite.
    const bites: ChannelBite[] = [];
    const MAX_BITES = 240;
    const channel = createChannel();
    const biteScratch: BiteSpot[] = [];
    const fires: FireSource[] = [];
    // Most recent explosion: lights nearby smoke from inside while it burns.
    let blastLightX = 0;
    let blastLightY = 0;
    let blastLight = 0;
    const deflections: {
      x: number;
      y: number;
      nx: number;
      ny: number;
      age: number;
      life: number;
      intensity: number;
    }[] = [];

    let activeDomain: FireDomainBox | null = null;
    let activeObstacles: FireObstacleRect[] = [];
    let mouthOriginX = 0;
    let mouthOriginY = 0;
    let lastImpactX = 0;
    let lastImpactY = 0;
    let impactActive = false;

    let flameAccum = 0;
    let shardAccum = 0;
    let grainAccum = 0;
    let zoneAccum = 0;
    let chainSparkAccum = 0;
    let tunnelDebrisAccum = 0;

    interface ElectricChainNode {
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      obstacle: FireObstacleRect;
      hop: number;
    }

    /** Compute a real conductive chain-lightning cascade jumping from hit text/divider to nearby text/code/UI! */
    const computeElectricChain = (hit: RayHit, obstacles: FireObstacleRect[]): ElectricChainNode[] => {
      const chain: ElectricChainNode[] = [];
      const visited = new Set<number>();
      let curX = hit.x;
      let curY = hit.y;
      if (hit.obstacle) {
        const hitIdx = obstacles.indexOf(hit.obstacle);
        if (hitIdx >= 0) visited.add(hitIdx);
      }

      const maxHops = 4;
      for (let hop = 0; hop < maxHops; hop++) {
        let bestIdx = -1;
        let bestDist = hop === 0 ? 165 : 135;
        let bestPtX = 0;
        let bestPtY = 0;

        for (let i = 0; i < obstacles.length; i++) {
          if (visited.has(i)) continue;
          const ob = obstacles[i];
          // Clamp nearest point inside the target text/code/divider rect so lightning jumps naturally between words!
          const px = Math.max(ob.left + 4, Math.min(ob.right - 4, curX));
          const py = Math.max(ob.top + 2, Math.min(ob.bottom - 2, curY));
          const d = Math.hypot(px - curX, py - curY);
          if (d >= 14 && d < bestDist) {
            bestDist = d;
            bestIdx = i;
            // Slightly bias along the text line so electricity visibly crawls across words & syntax!
            const spanX = Math.max(0, ob.right - ob.left - 8);
            bestPtX = ob.kind === 'text' ? ob.left + 4 + Math.min(spanX, Math.max(0, px - ob.left + (Math.random() - 0.5) * 28)) : px;
            bestPtY = (ob.top + ob.bottom) * 0.5;
          }
        }

        if (bestIdx < 0) break;
        visited.add(bestIdx);
        const targetOb = obstacles[bestIdx];
        chain.push({
          fromX: curX,
          fromY: curY,
          toX: bestPtX,
          toY: bestPtY,
          obstacle: targetOb,
          hop,
        });
        // Occasionally branch from an earlier hot node for branching forked chain-lightning!
        if (hop >= 1 && Math.random() < 0.34) {
          curX = chain[Math.max(0, hop - 1)].toX;
          curY = chain[Math.max(0, hop - 1)].toY;
        } else {
          curX = bestPtX;
          curY = bestPtY;
        }
      }
      return chain;
    };

    /** Render a sharp fractal midpoint-displaced Tesla lightning arc with wide electric corona + hot white core */
    const drawLightningBolt = (
      c: CanvasRenderingContext2D,
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      jitter: number,
      thickness: number,
      alpha: number,
      seed: number,
      withBranches = true
    ) => {
      const dist = Math.hypot(x2 - x1, y2 - y1);
      const steps = Math.max(4, Math.min(18, Math.floor(dist / 13)));
      const dx = x2 - x1;
      const dy = y2 - y1;
      const nx = dist > 0.1 ? -dy / dist : 0;
      const ny = dist > 0.1 ? dx / dist : 1;

      const pts: { x: number; y: number }[] = [{ x: x1, y: y1 }];
      for (let s = 1; s < steps; s++) {
        const f = s / steps;
        const env = Math.sin(f * Math.PI);
        const h1 = hash2D(s, Math.floor(seed * 17), 911) - 0.5;
        const h2 = hash2D(s + 31, Math.floor(seed * 29), 419) - 0.5;
        const disp = (h1 * 1.45 + h2 * 0.7) * jitter * env;
        pts.push({
          x: x1 + dx * f + nx * disp,
          y: y1 + dy * f + ny * disp,
        });
      }
      pts.push({ x: x2, y: y2 });

      const strokePts = (w: number, col: string, a: number) => {
        c.beginPath();
        c.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) c.lineTo(pts[i].x, pts[i].y);
        c.strokeStyle = col;
        c.lineWidth = w;
        c.lineCap = 'round';
        c.lineJoin = 'miter';
        c.globalAlpha = a * alpha;
        c.stroke();
      };

      // Sleek electric indigo-violet outer corona -> electric cyan plasma bolt -> crisp white filament core
      strokePts(thickness * 3.0, '#4F46E5', 0.24);
      strokePts(thickness * 1.65, '#00E5FF', 0.74);
      strokePts(thickness * 0.72, '#F0FDFF', 0.96);

      // Tiny forked micro-streamers snapping off the main arc!
      if (withBranches && pts.length > 4) {
        const branchCount = Math.min(2, Math.floor(pts.length / 4));
        for (let b = 0; b < branchCount; b++) {
          const idx = 1 + Math.floor(hash2D(b + 7, Math.floor(seed * 19), 733) * (pts.length - 3));
          const origin = pts[idx];
          const baseAng = Math.atan2(dy, dx) + (hash2D(b, Math.floor(seed * 23), 557) - 0.5) * 1.9;
          const bLen = Math.min(22, dist * 0.22) * (0.45 + hash2D(b + 3, Math.floor(seed * 13), 271) * 0.6);
          const midX = origin.x + Math.cos(baseAng) * bLen * 0.55 + (hash2D(b, idx, 101) - 0.5) * 6;
          const midY = origin.y + Math.sin(baseAng) * bLen * 0.55 + (hash2D(idx, b, 203) - 0.5) * 6;
          const endX = origin.x + Math.cos(baseAng) * bLen;
          const endY = origin.y + Math.sin(baseAng) * bLen;
          c.beginPath();
          c.moveTo(origin.x, origin.y);
          c.lineTo(midX, midY);
          c.lineTo(endX, endY);
          c.strokeStyle = '#38BDF8';
          c.lineWidth = thickness * 0.85;
          c.globalAlpha = 0.52 * alpha;
          c.stroke();
          c.strokeStyle = '#E0FEFF';
          c.lineWidth = thickness * 0.38;
          c.globalAlpha = 0.78 * alpha;
          c.stroke();
        }
      }
    };

    /** Stroke one wire segment: dark sheath outline, insulation color, a highlight while it's straining. */
    const strokeWire = (
      x1: number,
      y1: number,
      cxp: number,
      cyp: number,
      x2: number,
      y2: number,
      color: string,
      width: number,
      strain: number
    ) => {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.quadraticCurveTo(cxp, cyp, x2, y2);
      ctx.strokeStyle = 'rgba(5, 5, 6, 0.85)';
      ctx.lineWidth = width + 0.9;
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = width * (1 - strain * 0.3);
      ctx.stroke();
      if (strain > 0.2) {
        ctx.strokeStyle = `rgba(255, 236, 170, ${(strain * 0.55).toFixed(2)})`;
        ctx.lineWidth = 0.5;
        ctx.stroke();
      }
    };

    /**
     * Wires ripped out of the ground with a mound: taut strands from deep in the seam to the clump
     * (glowing and arcing as they strain), snapping one by one into recoiling, sparking stubs.
     */
    const drawRipWires = (r: RipChunk, tSec: number) => {
      if (r.wires.length === 0) return;
      const heal = cavityHealFrac(r);
      const scale = 1 - heal * 0.97;
      if (scale <= 0.05 && (r.stage === 'gone' || r.stage === 'crumbling')) return;
      const chunkAlive = r.stage !== 'gone';
      const chunkShrink = r.stage === 'crumbling' ? Math.max(0, 1 - r.crumble) : 1;
      ctx.save();
      ctx.lineCap = 'round';
      for (let i = 0; i < r.wires.length; i++) {
        const w = r.wires[i];
        ctx.globalAlpha = r.stage === 'crumbling' ? 0.4 + 0.6 * chunkShrink : 1;
        const ax = r.originX + w.ax * scale;
        const ay = r.originY + w.ay * scale;
        const b = chunkToWorld(r, { x: w.bx, y: w.by });
        const dx = b.x - ax;
        const dy = b.y - ay;
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        if (!w.snapped) {
          if (!chunkAlive) continue;
          // Slack sag fades out as the strand pulls tight.
          const strain = Math.max(0, Math.min(1, 1 - (w.snapAt - r.tension) / 0.25));
          const sag = Math.max(0, 5 - len * 0.12) * (1 - strain);
          const hum = strain > 0.6 ? Math.sin(tSec * 90 + i * 2.1) * strain * 0.8 : 0;
          strokeWire(ax, ay, (ax + b.x) / 2 - uy * hum, (ay + b.y) / 2 + sag + ux * hum, b.x, b.y, w.color, w.width, strain);
          // Live current: arcs jump off a straining strand to the dirt and the clump.
          if (strain > 0.45 && Math.random() < 0.08 + strain * 0.18) {
            const f = Math.random();
            const sx = ax + dx * f;
            const sy = ay + dy * f;
            const ang = Math.random() * Math.PI * 2;
            const reach = 5 + Math.random() * 9;
            drawLightningBolt(ctx, sx, sy, sx + Math.cos(ang) * reach, sy + Math.sin(ang) * reach, 3, 0.45, 0.85, tSec * 31 + i, false);
          }
          continue;
        }
        // Snapped: two stubs recoil and droop, copper showing at the break.
        const a = w.snapAge;
        const recoil = Math.exp(-a * 5);
        const curl = Math.sin(a * 22 + i) * recoil * 0.9;
        const stubLen = Math.min(len * 0.5, 11) * (0.5 + 0.5 * recoil) + 3;
        const drawStub = (sx: number, sy: number, dirX: number, dirY: number, sScale: number) => {
          const L = stubLen * sScale;
          const cA = Math.cos(curl);
          const sA = Math.sin(curl);
          const rx = dirX * cA - dirY * sA;
          const ry = dirX * sA + dirY * cA;
          const ex = sx + rx * L;
          const ey = sy + ry * L + (1 - recoil) * L * 0.45; // droops under its own weight
          strokeWire(sx, sy, sx + rx * L * 0.6, sy + ry * L * 0.6, ex, ey, w.color, w.width, 0);
          ctx.fillStyle = '#e7a05c';
          ctx.fillRect(ex - 0.8, ey - 0.8, 1.6, 1.6);
          return { ex, ey };
        };
        const ta = scale > 0.05 ? drawStub(ax, ay, ux, uy, scale) : null;
        const tb = chunkAlive && chunkShrink > 0.05 ? drawStub(b.x, b.y, -ux, -uy, chunkShrink) : null;
        // The break flashes and arcs for a moment; the live end in the wall keeps spitting now and then.
        if (a < 0.2 && ta && tb) {
          const k = 1 - a / 0.2;
          drawLightningBolt(ctx, ta.ex, ta.ey, tb.ex, tb.ey, 5, 0.7, k, tSec * 47 + i, true);
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          const gl = ctx.createRadialGradient(ta.ex, ta.ey, 0, ta.ex, ta.ey, 14);
          gl.addColorStop(0, `rgba(255, 244, 200, ${(0.8 * k).toFixed(2)})`);
          gl.addColorStop(0.4, `rgba(125, 249, 255, ${(0.35 * k).toFixed(2)})`);
          gl.addColorStop(1, 'rgba(0, 0, 0, 0)');
          ctx.fillStyle = gl;
          ctx.fillRect(ta.ex - 14, ta.ey - 14, 28, 28);
          ctx.restore();
        } else if (ta && heal < 0.5 && Math.random() < 0.025) {
          const ang = Math.random() * Math.PI * 2;
          drawLightningBolt(ctx, ta.ex, ta.ey, ta.ex + Math.cos(ang) * 7, ta.ey + Math.sin(ang) * 7, 2.5, 0.4, 0.8, tSec * 13 + i, false);
        }
      }
      ctx.restore();
    };

    let sizedDpr = 0;
    // True while the canvas still shows pixels from an earlier frame (idle frames clear once, hide, and sleep).
    let canvasDirty = false;
    let canvasVisible = false;
    let needsResize = true;
    canvas.style.display = 'none';

    const ensureSized = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (needsResize || canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr) || dpr !== sizedDpr) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        sizedDpr = dpr;
        needsResize = false;
        canvasDirty = false; // resizing the backing store cleared it
      }
    };
    const onResize = () => {
      needsResize = true;
      if (canvasVisible) ensureSized();
    };
    window.addEventListener('resize', onResize);

    let rafId = 0;
    let paceTimer: ReturnType<typeof setTimeout> | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    let lastTs = performance.now();

    const cancelActiveFrame = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (paceTimer !== null) {
        clearTimeout(paceTimer);
        paceTimer = null;
      }
    };

    const scheduleTick = () => {
      if (disposed || rafId || paceTimer !== null) return;
      // This only runs while there is fire, a beam or something broken. Smoke and sparks appear per picture,
      // so fewer pictures would mean a thin effect, trailing behind the spider.
      const delayMs = motionFrameDelayMs({ tier: 'lively', calmLevel: getCalmLevel(), power: true });
      if (delayMs <= 0) {
        rafId = requestAnimationFrame(tick);
      } else {
        paceTimer = setTimeout(() => {
          paceTimer = null;
          if (!disposed && !rafId) rafId = requestAnimationFrame(tick);
        }, delayMs);
      }
    };

    const hasPendingEmitterWork = (em: FireEmitterState): boolean =>
      em.active ||
      Boolean(em.pendingImpulses && em.pendingImpulses.length > 0) ||
      Boolean(em.pendingDebris && em.pendingDebris.length > 0) ||
      Boolean(em.pendingBlasts && em.pendingBlasts.length > 0) ||
      Boolean(em.pendingFires && em.pendingFires.length > 0) ||
      Boolean(em.pendingDouses && em.pendingDouses.length > 0) ||
      Boolean(em.breaches && em.breaches.length > 0) ||
      Boolean(em.tunnels && em.tunnels.length > 0) ||
      Boolean(em.rips && em.rips.length > 0);

    const scheduleIdlePoll = () => {
      if (disposed || rafId || idleTimer !== null) return;
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (disposed || rafId) return;
        if (hasPendingEmitterWork(emitterRef.current)) {
          lastTs = performance.now();
          rafId = requestAnimationFrame(tick);
        } else {
          scheduleIdlePoll();
        }
      }, 140);
    };

    const wake = () => {
      if (disposed || rafId || paceTimer !== null) return;
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      lastTs = performance.now();
      rafId = requestAnimationFrame(tick);
    };
    emitterRef.current.wake = wake;

    const spawnDestructionAndFire = (
      em: FireEmitterState,
      dom: FireDomainBox,
      hit: RayHit,
      chainNodes: ElectricChainNode[],
      dt: number
    ) => {
      const isTazer = em.beamMode === 'tazer';
      const normalAngle = Math.atan2(hit.ny, hit.nx);
      const visual = sampleObstacleVisual(hit.obstacle, hit.x, hit.y, hit.material);

      // 1. Sleek AAA Turbulent Licking Fire Plumes (flame mode) OR Subtle Ionized Ozone Wisps (tazer mode!)
      if (!isTazer) {
        flameAccum += dt * 66;
        while (flameAccum >= 1 && puffs.length < 170) {
          flameAccum -= 1;
          const spread = (Math.random() - 0.5) * 0.21;
          const cosS = Math.cos(spread);
          const sinS = Math.sin(spread);
          const dx = em.dirX * cosS - em.dirY * sinS;
          const dy = em.dirX * sinS + em.dirY * cosS;
          const jetSpd = 95 + Math.random() * 98;

          puffs.push({
            x: em.x + dx * 2.5 + (Math.random() - 0.5) * 1.8,
            y: em.y + dy * 2.5 + (Math.random() - 0.5) * 1.8,
            vx: dx * jetSpd,
            vy: dy * jetSpd - 24,
            radius: 3.2 + Math.random() * 2.6,
            maxRadius: 12 + Math.random() * 10,
            age: 0,
            life: 0.34 + Math.random() * 0.28,
            heat: 1.0,
            seed: Math.random() * 100,
            spin: (Math.random() - 0.5) * 2.2,
            rot: (Math.random() - 0.5) * 0.35,
            variant: Math.random() < 0.5 ? 0 : 1,
            stretchBias: 1.12 + Math.random() * 0.44,
            kind: 'flame',
          });

          if (Math.random() < 0.62) {
            const splashAng = normalAngle + (Math.random() - 0.5) * 1.3;
            const splashSpd = 28 + Math.random() * 64;
            puffs.push({
              x: hit.x + hit.nx * 1.8 + (Math.random() - 0.5) * 3,
              y: hit.y + hit.ny * 1.8 + (Math.random() - 0.5) * 3,
              vx: Math.cos(splashAng) * splashSpd,
              vy: Math.sin(splashAng) * splashSpd - 32,
              radius: 3.6 + Math.random() * 3.0,
              maxRadius: 14 + Math.random() * 11,
              age: 0,
              life: 0.35 + Math.random() * 0.32,
              heat: 1.0,
              seed: Math.random() * 100,
              spin: (Math.random() - 0.5) * 2.4,
              rot: (Math.random() - 0.5) * 0.42,
              variant: Math.random() < 0.5 ? 0 : 1,
              stretchBias: 1.15 + Math.random() * 0.48,
              kind: 'flame',
            });
          }

          if (Math.random() < 0.34) {
            const fromHit = Math.random() < 0.72;
            const sx = fromHit ? hit.x + hit.nx * 4 : em.x + dx * Math.min(30, hit.dist * 0.42);
            const sy = fromHit ? hit.y + hit.ny * 4 - 3 : em.y + dy * Math.min(30, hit.dist * 0.42) - 3;
            puffs.push({
              x: sx + (Math.random() - 0.5) * 5,
              y: sy + (Math.random() - 0.5) * 5,
              vx: (fromHit ? hit.nx * 22 : dx * 16) + (Math.random() - 0.5) * 30,
              vy: (fromHit ? hit.ny * 16 : dy * 14) - 42 - Math.random() * 28,
              radius: 6 + Math.random() * 3.5,
              maxRadius: 20 + Math.random() * 14,
              age: 0,
              life: 1.05 + Math.random() * 0.75,
              heat: 0.5,
              seed: Math.random() * 100,
              spin: (Math.random() - 0.5) * 1.2,
              rot: Math.random() * Math.PI * 2,
              variant: Math.random() < 0.5 ? 0 : 1,
              stretchBias: 1.0,
              kind: 'smoke',
            });
          }
        }
      } else {
        // Subtle ionized electric ozone smoke rising from electrocuted primary + chained text nodes!
        flameAccum += dt * 13;
        while (flameAccum >= 1 && puffs.length < 150) {
          flameAccum -= 1;
          const pickChain =
            chainNodes.length > 0 && Math.random() < 0.55
              ? chainNodes[Math.floor(Math.random() * chainNodes.length)]
              : null;
          const sx = pickChain ? pickChain.toX : hit.x;
          const sy = pickChain ? pickChain.toY : hit.y;
          puffs.push({
            x: sx + (Math.random() - 0.5) * 7,
            y: sy + (Math.random() - 0.5) * 4,
            vx: (Math.random() - 0.5) * 26,
            vy: -30 - Math.random() * 24,
            radius: 4.5 + Math.random() * 2.8,
            maxRadius: 13 + Math.random() * 9,
            age: 0,
            life: 0.75 + Math.random() * 0.55,
            heat: 0.32,
            seed: Math.random() * 100,
            spin: (Math.random() - 0.5) * 1.3,
            rot: Math.random() * Math.PI * 2,
            variant: Math.random() < 0.5 ? 0 : 1,
            stretchBias: 1.0,
            kind: 'smoke',
          });
        }
      }

      // 2. REAL LIVE-DOM CELL-FRACTURED SHARDS (outer app wall is reinforced & refuses to shatter!)
      if (hit.material !== 'wall') {
        shardAccum += dt * 24;
        while (shardAccum >= 1 && shards.length < 78) {
          shardAccum -= 1;
          const sideFlip = hit.material === 'divider' && Math.random() < 0.42 ? Math.PI : 0;
          const ejectAng = normalAngle + sideFlip + (Math.random() - 0.5) * 1.35;
          const ejectSpd = 68 + Math.random() * 145;
          const shardX = hit.x + (Math.random() - 0.5) * 6;
          const shardY = hit.y + (Math.random() - 0.5) * 4;
          const shardVis = sampleObstacleVisual(hit.obstacle, shardX, shardY, hit.material);
          const r = hit.material === 'text' ? 3.2 + Math.random() * 2.2 : 3.0 + Math.random() * 2.6;

          shards.push({
            x: shardX,
            y: shardY,
            vx: Math.cos(ejectAng) * ejectSpd,
            vy: Math.sin(ejectAng) * ejectSpd - 92 - Math.random() * 72,
            rot: (Math.random() - 0.5) * 0.45,
            spin: (Math.random() - 0.5) * 12,
            age: 0,
            life: 1.55 + Math.random() * 1.05,
            verts: makeCellPolygon(r, 4 + Math.floor(Math.random() * 3)),
            material: hit.material,
            glyph: shardVis.glyph,
            font: shardVis.font,
            textColor: shardVis.textColor,
            bgColor: shardVis.bgColor,
            borderColor: shardVis.borderColor,
            glyphOffsetX: (Math.random() - 0.5) * 3.5,
            glyphOffsetY: (Math.random() - 0.5) * 2.5,
            isVerticalDivider: shardVis.isVerticalDivider,
            heat: 0.78 + Math.random() * 0.22,
            settled: false,
          });
        }
      } else {
        // Impenetrable reinforced outer app boundary: emit energy-shield deflection ripples & ricochets!
        const existingDef = deflections.find((d) => Math.hypot(d.x - hit.x, d.y - hit.y) < 28);
        if (existingDef) {
          existingDef.x = existingDef.x * 0.65 + hit.x * 0.35;
          existingDef.y = existingDef.y * 0.65 + hit.y * 0.35;
          existingDef.age = Math.max(0, existingDef.age * 0.3);
          existingDef.intensity = Math.min(1.2, existingDef.intensity + dt * 4.5);
        } else if (deflections.length < 8) {
          deflections.push({
            x: hit.x,
            y: hit.y,
            nx: hit.nx,
            ny: hit.ny,
            age: 0,
            life: 0.85,
            intensity: 0.95,
          });
        }
      }

      // 3. COLOR-MATCHED GRANULAR PIXEL CRUMBS + FINE VELOCITY-STREAKED SPARKS
      grainAccum += dt * 125;
      while (grainAccum >= 1 && grains.length < 260) {
        grainAccum -= 1;
        const roll = Math.random();
        const sideFlip = hit.material === 'divider' && Math.random() < 0.45 ? Math.PI : 0;
        const ang = normalAngle + sideFlip + (Math.random() - 0.5) * 1.8;

        if (roll < 0.48) {
          // Real UI pixel crumbs matching the exact shattered text/syntax/border color!
          const spd = 45 + Math.random() * 175;
          const useAccent = Math.random() < 0.62;
          const crumbColor = useAccent
            ? hit.material === 'text'
              ? visual.textColor
              : visual.borderColor
            : '#334155';
          grains.push({
            x: hit.x + (Math.random() - 0.5) * 10,
            y: hit.y + (Math.random() - 0.5) * 8,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd - 48 - Math.random() * 62,
            size: 1.3 + Math.random() * 1.7,
            rot: Math.random() * Math.PI,
            spin: (Math.random() - 0.5) * 11,
            age: 0,
            life: 1.15 + Math.random() * 1.1,
            color: crumbColor,
            kind: useAccent ? 'pixel' : 'dust',
            settled: false,
          });
        } else if (roll < 0.74) {
          // Crisp Cyan-White Plasma Micro-Spark Streak
          const fromHit = Math.random() < 0.72;
          const eAng = fromHit ? ang : Math.atan2(em.dirY, em.dirX) + (Math.random() - 0.5) * 0.48;
          const spd = fromHit ? 110 + Math.random() * 265 : 135 + Math.random() * 185;
          grains.push({
            x: fromHit ? hit.x + hit.nx * 2 : em.x + em.dirX * 5,
            y: fromHit ? hit.y + hit.ny * 2 : em.y + em.dirY * 5,
            vx: Math.cos(eAng) * spd,
            vy: Math.sin(eAng) * spd - 55,
            size: 1.1 + Math.random() * 0.9,
            rot: 0,
            spin: 0,
            age: 0,
            life: 0.48 + Math.random() * 0.65,
            color: '#7DF9FF',
            kind: 'sparkBlue',
            settled: false,
          });
        } else {
          // Incandescent Gold-Amber Micro-Spark Streak
          const fromHit = Math.random() < 0.78;
          const eAng = fromHit ? ang : Math.atan2(em.dirY, em.dirX) + (Math.random() - 0.5) * 0.45;
          const spd = fromHit ? 115 + Math.random() * 280 : 120 + Math.random() * 175;
          grains.push({
            x: fromHit ? hit.x + hit.nx * 2 : em.x + em.dirX * 5,
            y: fromHit ? hit.y + hit.ny * 2 : em.y + em.dirY * 5,
            vx: Math.cos(eAng) * spd,
            vy: Math.sin(eAng) * spd - 62,
            size: 1.1 + Math.random() * 0.95,
            rot: 0,
            spin: 0,
            age: 0,
            life: 0.52 + Math.random() * 0.68,
            color: '#FF9E3D',
            kind: 'sparkHot',
            settled: false,
          });
        }
      }

      // 4. Carve Self-Healing Voronoi Cavity directly into the hit text/code/divider (NOT impenetrable outer wall!)
      if (hit.material !== 'wall') {
        zoneAccum += dt * 15;
        if (zoneAccum >= 1 && zones.length < 38) {
          zoneAccum = 0;
          const zx = Math.max(dom.left, Math.min(dom.right, Math.round(hit.x / 4) * 4));
          const zy = Math.max(dom.top, Math.min(dom.bottom, Math.round(hit.y / 4) * 4));
          const existing = zones.find((z) => Math.hypot(z.x - zx, z.y - zy) < 12);
          if (existing) {
            existing.age = Math.max(0, existing.age - 0.45);
            existing.radius = Math.min(13.5, existing.radius + 0.8);
          } else {
            zones.push(
              createFractureZone(zx, zy, hit.nx, hit.ny, hit.material, visual, em.healSeconds ?? 2.5)
            );
          }
        }
      }
      // 4a. LASER CHANNEL: the flame beam eats a groove into text and ledges bite by bite, spitting
      // molten slag, crumbs of the material and slivers of the letters it chews through.
      if (!isTazer && hit.material !== 'wall') {
        biteScratch.length = 0;
        const nb = advanceChannel(channel, hit.x, hit.y, hit.nx, hit.ny, dt, Math.random, biteScratch);
        const life0 = Math.max(1.2, Math.min(7, em.healSeconds ?? 2.5));
        for (let bi = 0; bi < nb; bi++) {
          const b = biteScratch[bi];
          if (bites.length >= MAX_BITES) bites.shift();
          bites.push({
            x: b.x,
            y: b.y,
            r: b.r,
            nx: hit.nx,
            ny: hit.ny,
            age: 0,
            life: life0 * (1 + Math.random() * 0.25) + b.depth * 0.03,
            bg: visual.bgColor,
          });
          for (let k = 0; k < 2 && grains.length < 300; k++) {
            const a = normalAngle + (Math.random() - 0.5) * 1.7;
            const spd = 40 + Math.random() * 130;
            grains.push({
              x: b.x + hit.nx * b.r,
              y: b.y + hit.ny * b.r,
              vx: Math.cos(a) * spd,
              vy: Math.sin(a) * spd - 70,
              size: 1.4 + Math.random() * 1.5,
              rot: Math.random() * Math.PI,
              spin: (Math.random() - 0.5) * 6,
              age: 0,
              life: 1.8 + Math.random() * 1.4,
              color: '#FFB347',
              kind: 'slag',
              settled: false,
            });
          }
          if (grains.length < 300) {
            const a = normalAngle + (Math.random() - 0.5) * 2;
            const spd = 30 + Math.random() * 90;
            grains.push({
              x: b.x,
              y: b.y,
              vx: Math.cos(a) * spd,
              vy: Math.sin(a) * spd - 40,
              size: 1.2 + Math.random() * 1.3,
              rot: Math.random() * Math.PI,
              spin: (Math.random() - 0.5) * 10,
              age: 0,
              life: 1.4 + Math.random() * 1.2,
              color: hit.material === 'text' ? visual.textColor : visual.borderColor,
              kind: 'pixel',
              settled: false,
            });
          }
          if (hit.material === 'text' && shards.length < 90 && Math.random() < 0.3) {
            const fv = sampleObstacleVisual(hit.obstacle, b.x, b.y, 'text');
            const ch = fv.glyph.charAt(Math.min(1, fv.glyph.length - 1)) || fv.glyph;
            const a = normalAngle + (Math.random() - 0.5) * 1.4;
            const spd = 60 + Math.random() * 120;
            shards.push({
              x: b.x,
              y: b.y,
              vx: Math.cos(a) * spd,
              vy: Math.sin(a) * spd - 80,
              rot: (Math.random() - 0.5) * 0.6,
              spin: (Math.random() - 0.5) * 16,
              age: 0,
              life: 1.3 + Math.random() * 0.9,
              verts: makeCellPolygon(2.4 + Math.random() * 1.4, 4 + Math.floor(Math.random() * 2)),
              material: 'text',
              glyph: ch,
              font: fv.font,
              textColor: fv.textColor,
              bgColor: fv.bgColor,
              borderColor: fv.borderColor,
              glyphOffsetX: (Math.random() - 0.5) * 2,
              glyphOffsetY: (Math.random() - 0.5) * 2,
              isVerticalDivider: false,
              heat: 0.9,
              settled: false,
            });
          }
        }
      } else if (!isTazer) {
        resetChannel(channel);
      }

      // 4b. CHAIN-LIGHTNING ELECTROCUTION DESTRUCTION ON EVERY CHAINED TEXT / CODE / DIVIDER NODE!
      if (isTazer && chainNodes.length > 0) {
        chainSparkAccum += dt * 28;
        while (chainSparkAccum >= 1) {
          chainSparkAccum -= 1;
          const cn = chainNodes[Math.floor(Math.random() * chainNodes.length)];
          const mat: 'divider' | 'text' = cn.obstacle.kind === 'divider' ? 'divider' : 'text';
          const cVis = sampleObstacleVisual(cn.obstacle, cn.toX, cn.toY, mat);

          // Blast real sliced text glyphs & border shards straight off chained nodes!
          if (shards.length < 90 && Math.random() < 0.48) {
            const ang = -Math.PI * 0.5 + (Math.random() - 0.5) * 2.2;
            const spd = 65 + Math.random() * 130;
            shards.push({
              x: cn.toX + (Math.random() - 0.5) * 8,
              y: cn.toY + (Math.random() - 0.5) * 5,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd - 52,
              rot: (Math.random() - 0.5) * 0.45,
              spin: (Math.random() - 0.5) * 14,
              age: 0,
              life: 1.0 + Math.random() * 0.7,
              verts: makeCellPolygon(2.8 + Math.random() * 2.0, 4 + Math.floor(Math.random() * 3)),
              material: mat,
              glyph: cVis.glyph,
              font: cVis.font,
              textColor: cVis.textColor,
              bgColor: cVis.bgColor,
              borderColor: cVis.borderColor,
              glyphOffsetX: (Math.random() - 0.5) * 2.5,
              glyphOffsetY: (Math.random() - 0.5) * 2,
              isVerticalDivider: cVis.isVerticalDivider,
              heat: 0.25,
              settled: false,
            });
          }

          // High-voltage cyan-white electric spark bursts + color-matched text pixel crumbs on chained text!
          for (let sp = 0; sp < 2 && grains.length < 280; sp++) {
            const ang = Math.random() * Math.PI * 2;
            const spd = 70 + Math.random() * 175;
            const isPixel = sp === 0;
            grains.push({
              x: cn.toX + (Math.random() - 0.5) * 10,
              y: cn.toY + (Math.random() - 0.5) * 6,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd - 42,
              size: isPixel ? 1.2 + Math.random() * 1.1 : 0.9 + Math.random() * 0.7,
              rot: Math.random() * Math.PI,
              spin: (Math.random() - 0.5) * 13,
              age: 0,
              life: isPixel ? 0.75 + Math.random() * 0.6 : 0.3 + Math.random() * 0.36,
              color: isPixel ? (mat === 'text' ? cVis.textColor : cVis.borderColor) : '#7DF9FF',
              kind: isPixel ? 'pixel' : 'sparkBlue',
              settled: false,
            });
          }

          // Carve localized electrocuted Voronoi cavity into chained text/code/divider!
          if (zones.length < 30 && Math.random() < 0.3) {
            const zx = Math.round(cn.toX / 4) * 4;
            const zy = Math.round(cn.toY / 4) * 4;
            const existing = zones.find((z) => Math.hypot(z.x - zx, z.y - zy) < 12);
            if (!existing) {
              zones.push(
                createFractureZone(zx, zy, 0, -1, mat, cVis, em.healSeconds ?? 2.5, 4.8 + Math.random() * 2.8)
              );
            }
          }
        }
      }
    };

    const calmGate = createCalmGate();
    const tick = (now: number) => {
      rafId = 0;
      if (disposed) return;
      // Re-arm first so an exception in one frame can never silently kill the effect loop.
      scheduleTick();
      if (calmGate(now)) return;
      // rAF timestamps can precede the effect's performance.now() on the first frame: never step backwards.
      const dt = Math.max(0, Math.min(0.033, (now - lastTs) / 1000));
      lastTs = now;
      const em = emitterRef.current;

      const dom =
        (em.active && em.domain) ||
        activeDomain || {
          left: 4,
          top: 44,
          right: window.innerWidth - 4,
          bottom: window.innerHeight - 4,
          width: window.innerWidth - 8,
          height: window.innerHeight - 48,
        };

      let currentHit: RayHit | null = null;
      let currentChain: ElectricChainNode[] = [];
      if (em.active && em.domain) {
        activeDomain = em.domain;
        activeObstacles = em.obstacles;
        mouthOriginX = em.x;
        mouthOriginY = em.y;
        currentHit = raycastBeam(em.x, em.y, em.dirX, em.dirY, em.domain, em.obstacles, 520);
        if (em.beamMode === 'tazer') {
          currentChain = computeElectricChain(currentHit, em.obstacles);
        }
        lastImpactX = currentHit.x;
        lastImpactY = currentHit.y;
        impactActive = true;
        spawnDestructionAndFire(em, em.domain, currentHit, currentChain, dt);
      } else {
        impactActive = false;
        if (channel.active) resetChannel(channel);
      }

      // Process localized Web-Yank fracture impulses using REAL live DOM styling/text!
      if (em.pendingImpulses && em.pendingImpulses.length > 0) {
        if (em.domain) activeDomain = em.domain;
        if (em.obstacles && em.obstacles.length > 0) activeObstacles = em.obstacles;
        const healSec = em.healSeconds ?? 2.5;
        while (em.pendingImpulses.length > 0) {
          const imp = em.pendingImpulses.shift()!;
          const rad = Math.min(9, (imp.radius ?? 9) * 0.72);
          const pullAngle = Math.atan2(imp.pullDirY, imp.pullDirX);
          const hitOb = findNearestObstacle(activeObstacles, imp.x, imp.y);
          const vis = sampleObstacleVisual(hitOb, imp.x, imp.y, imp.material);

          // Bounded: past the cap a new chip deepens the nearest cavity instead of adding one.
          if (zones.length < 64) {
            zones.push(
              createFractureZone(imp.x, imp.y, imp.pullDirX, imp.pullDirY, imp.material, vis, healSec, rad)
            );
          } else {
            let near = zones[0];
            for (let zi = 1; zi < zones.length; zi++) {
              if (Math.hypot(zones[zi].x - imp.x, zones[zi].y - imp.y) < Math.hypot(near.x - imp.x, near.y - imp.y)) near = zones[zi];
            }
            near.age = Math.max(0, near.age - 0.3);
          }
          const sCount = Math.max(4, Math.round((imp.shardCount ?? 7) * 0.72));
          for (let k = 0; k < sCount && shards.length < 90; k++) {
            const ang = pullAngle + (Math.random() - 0.5) * 1.0;
            const spd = 75 + Math.random() * 135;
            const sx = imp.x + (Math.random() - 0.5) * 5;
            const sy = imp.y + (Math.random() - 0.5) * 4;
            const shardVis = sampleObstacleVisual(hitOb, sx, sy, imp.material);
            shards.push({
              x: sx,
              y: sy,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd - 52 - Math.random() * 42,
              rot: (Math.random() - 0.5) * 0.4,
              spin: (Math.random() - 0.5) * 13,
              age: 0,
              life: 1.0 + Math.random() * 0.7,
              verts: makeCellPolygon(2.8 + Math.random() * 2.0, 4 + Math.floor(Math.random() * 3)),
              material: imp.material,
              glyph: shardVis.glyph,
              font: shardVis.font,
              textColor: shardVis.textColor,
              bgColor: shardVis.bgColor,
              borderColor: shardVis.borderColor,
              glyphOffsetX: (Math.random() - 0.5) * 3,
              glyphOffsetY: (Math.random() - 0.5) * 2,
              isVerticalDivider: shardVis.isVerticalDivider,
              heat: 0.18,
              settled: false,
            });
          }
          const gCount = imp.grainCount ?? 26;
          for (let k = 0; k < gCount && grains.length < 440; k++) {
            const ang = pullAngle + (Math.random() - 0.5) * 1.5;
            const spd = 55 + Math.random() * 185;
            const kind: GranularVoxel['kind'] =
              k < gCount * 0.45
                ? 'pixel'
                : k < gCount * 0.72
                  ? 'dust'
                  : k < gCount * 0.88
                    ? 'sparkBlue'
                    : 'sparkHot';
            grains.push({
              x: imp.x + (Math.random() - 0.5) * 7,
              y: imp.y + (Math.random() - 0.5) * 6,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd - 48 - Math.random() * 45,
              size: kind === 'pixel' || kind === 'dust' ? 1.4 + Math.random() * 1.6 : 1.2 + Math.random() * 0.8,
              rot: Math.random() * Math.PI,
              spin: (Math.random() - 0.5) * 12,
              age: 0,
              life: 0.75 + Math.random() * 0.85,
              color:
                kind === 'pixel'
                  ? imp.material === 'text'
                    ? vis.textColor
                    : vis.borderColor
                  : kind === 'dust'
                    ? '#334155'
                    : kind === 'sparkBlue'
                      ? '#7DF9FF'
                      : '#FF9E3D',
              kind,
              settled: false,
            });
          }
        }
      }

      // Crumbs shed by torn web-rip chunks fall as dirt grains (they settle on text and floors).
      if (em.pendingDebris && em.pendingDebris.length > 0) {
        for (let di = 0; di < em.pendingDebris.length; di++) {
          const d = em.pendingDebris[di];
          if (d.kind === 'dust') {
            // A little cloud of dust rolling off the clump.
            if (puffs.length >= 150) continue;
            puffs.push({
              x: d.x,
              y: d.y,
              vx: d.vx * 0.5,
              vy: d.vy * 0.3 - 14,
              radius: d.size,
              maxRadius: d.size * 2.6 + 6,
              age: 0,
              life: 0.9 + Math.random() * 0.8,
              heat: 0,
              seed: Math.random() * 100,
              spin: (Math.random() - 0.5) * 1.2,
              rot: Math.random() * Math.PI * 2,
              variant: Math.random() < 0.5 ? 0 : 1,
              stretchBias: 1,
              kind: 'smoke',
            });
            continue;
          }
          if (grains.length >= 520) continue;
          const spark = d.kind === 'spark';
          grains.push({
            x: d.x,
            y: d.y,
            vx: d.vx,
            vy: d.vy,
            size: d.size,
            rot: Math.random() * Math.PI,
            spin: (Math.random() - 0.5) * (d.kind === 'pebble' ? 6 : 10),
            age: 0,
            life: spark ? 0.3 + Math.random() * 0.35 : 1.6 + Math.random() * 1.4,
            color: d.color,
            kind: spark ? (d.color === '#7DF9FF' ? 'sparkBlue' : 'sparkHot') : 'dirt',
            settled: false,
          });
        }
        em.pendingDebris.length = 0;
      }

      // Explosions: a turbulent fireball and plume that cools into smoke, embers, flying shards,
      // fractured text and divider cavities (healing at the usual rate) — or just dirt and dust.
      if (em.pendingBlasts && em.pendingBlasts.length > 0) {
        const healSec = em.healSeconds ?? 2.5;
        if (em.domain) activeDomain = em.domain;
        if (em.obstacles && em.obstacles.length > 0) activeObstacles = em.obstacles;
        for (let bi = 0; bi < em.pendingBlasts.length; bi++) {
          const b = em.pendingBlasts[bi];
          const R = Math.max(b.small ? 6 : 10, b.radius);
          const sm = b.small ? 0.35 : 1;
          const bClip = b.clip;
          const nPuffs = puffs.length;
          const nGrains = grains.length;
          if (blasts.length < 6) {
            blasts.push({ x: b.x, y: b.y, radius: R, age: 0, life: Math.max(1.2, healSec * 1.1), fire: b.fire, seed: Math.random() * 100, clip: bClip });
          }
          if (b.fire) {
            blastLightX = b.x;
            blastLightY = b.y;
            blastLight = 1;
            // Fireball: billows thrown outward, dragged to a stop, then rising as they cool.
            for (let k = 0; k < (b.small ? 9 : 22) && puffs.length < 190; k++) {
              const ang = Math.random() * Math.PI * 2;
              const spd = (70 + Math.random() * 230 * (R / 46)) * sm;
              const off = Math.random() * R * 0.25;
              puffs.push({
                x: b.x + Math.cos(ang) * off,
                y: b.y + Math.sin(ang) * off,
                vx: Math.cos(ang) * spd,
                vy: Math.sin(ang) * spd - 50,
                radius: 4 + Math.random() * 4,
                maxRadius: R * (0.38 + Math.random() * 0.34),
                age: 0,
                life: 0.6 + Math.random() * 0.55,
                heat: 1,
                seed: Math.random() * 100,
                spin: (Math.random() - 0.5) * 3,
                rot: Math.random() * Math.PI * 2,
                variant: Math.random() < 0.5 ? 0 : 1,
                stretchBias: 1,
                kind: 'blast',
              });
            }
          }
          // Plume of smoke (sooty after fire, dusty without).
          for (let k = 0; k < (b.small ? 4 : b.fire ? 11 : 8) && puffs.length < 200; k++) {
            const ang = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
            const spd = (30 + Math.random() * 90) * sm;
            puffs.push({
              x: b.x + (Math.random() - 0.5) * R * 0.5,
              y: b.y + (Math.random() - 0.5) * R * 0.3,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd,
              radius: 6 + Math.random() * 5,
              maxRadius: R * (0.55 + Math.random() * 0.45),
              age: 0,
              life: (b.fire ? 2.0 : 1.4) + Math.random() * 1.2,
              heat: b.fire ? 0.55 : 0,
              seed: Math.random() * 100,
              spin: (Math.random() - 0.5) * 1,
              rot: Math.random() * Math.PI * 2,
              variant: Math.random() < 0.5 ? 0 : 1,
              stretchBias: 1,
              kind: 'smoke',
            });
          }
          // Embers / grit.
          const dirtPalette = ['#2b2320', '#3a2f28', '#4a3b30', '#57534e', '#44403c'];
          for (let k = 0; k < (b.fire ? 46 : 34) && grains.length < 560; k++) {
            const ang = Math.random() * Math.PI * 2;
            const ember = b.fire && k % 3 !== 0;
            if (b.small && k > 20) break;
            const spd = ((ember ? 160 : 90) + Math.random() * (ember ? 320 : 220)) * (b.small ? 0.4 : 1);
            grains.push({
              x: b.x + (Math.random() - 0.5) * 6,
              y: b.y + (Math.random() - 0.5) * 6,
              vx: Math.cos(ang) * spd,
              vy: Math.sin(ang) * spd - 90,
              size: ember ? 1 + Math.random() * 1 : 1.2 + Math.random() * 2,
              rot: Math.random() * Math.PI,
              spin: (Math.random() - 0.5) * 12,
              age: 0,
              life: ember ? 0.45 + Math.random() * 0.7 : 1.2 + Math.random() * 1.2,
              color: ember ? '#FF9E3D' : dirtPalette[Math.floor(Math.random() * dirtPalette.length)],
              kind: ember ? 'sparkHot' : 'dirt',
              settled: false,
            });
          }
          if (b.small || bClip) {
            // Box-sized: gentle rise, kept inside the box band.
            for (let q = nPuffs; q < puffs.length; q++) {
              puffs[q].scale = sm;
              puffs[q].clip = bClip;
              if (b.small) puffs[q].maxRadius *= 0.6;
            }
            for (let q = nGrains; q < grains.length; q++) grains[q].clip = bClip;
          }
          // Fractured spots: cavities + shards carrying the real glyphs/borders, flung outward.
          const fr = b.fractures || [];
          for (let fi = 0; fi < fr.length && fi < 8; fi++) {
            const f = fr[fi];
            const hitOb = findNearestObstacle(activeObstacles, f.x, f.y);
            const vis = sampleObstacleVisual(hitOb, f.x, f.y, f.material);
            const dx = f.x - b.x;
            const dy = f.y - b.y;
            const dist = Math.hypot(dx, dy) || 1;
            const k = Math.max(0, 1 - dist / R);
            if (zones.length < 64) {
              zones.push(createFractureZone(f.x, f.y, dx / dist, dy / dist, f.material, vis, healSec, 6 + k * 6));
            }
            for (let s = 0; s < 3 && shards.length < 96; s++) {
              const ang = Math.atan2(dy, dx) + (Math.random() - 0.5) * 1.1;
              const spd = 120 + k * 260 + Math.random() * 80;
              const sv = sampleObstacleVisual(hitOb, f.x, f.y, f.material);
              shards.push({
                x: f.x + (Math.random() - 0.5) * 5,
                y: f.y + (Math.random() - 0.5) * 4,
                vx: Math.cos(ang) * spd,
                vy: Math.sin(ang) * spd - 110,
                rot: Math.random(),
                spin: (Math.random() - 0.5) * 16,
                age: 0,
                life: 1.1 + Math.random() * 0.8,
                verts: makeCellPolygon(2.8 + Math.random() * 2.4, 4 + Math.floor(Math.random() * 3)),
                material: f.material,
                glyph: sv.glyph,
                font: sv.font,
                textColor: sv.textColor,
                bgColor: sv.bgColor,
                borderColor: sv.borderColor,
                glyphOffsetX: (Math.random() - 0.5) * 3,
                glyphOffsetY: (Math.random() - 0.5) * 2,
                isVerticalDivider: sv.isVerticalDivider,
                heat: b.fire ? 0.9 : 0.1,
                settled: false,
              });
            }
          }
        }
        em.pendingBlasts.length = 0;
      }

      // Lasting little fires (burning paper, a burning computer) and extinguisher sprays.
      if (em.pendingFires && em.pendingFires.length > 0) {
        for (let fi = 0; fi < em.pendingFires.length && fires.length < 8; fi++) {
          const f = em.pendingFires[fi];
          fires.push({
            x: f.x,
            y: f.y,
            w: f.w,
            age: 0,
            life: f.seconds,
            intensity: f.intensity,
            ash: !!f.ash,
            acc: 0,
            smokeOnly: !!f.smokeOnly,
            scale: f.scale ?? 1,
            clip: f.clip,
          });
        }
        em.pendingFires.length = 0;
      }
      if (em.pendingDouses && em.pendingDouses.length > 0) {
        for (let di = 0; di < em.pendingDouses.length; di++) {
          const d = em.pendingDouses[di];
          for (let fi = fires.length - 1; fi >= 0; fi--) {
            const f = fires[fi];
            if (Math.hypot(f.x - d.x, f.y - d.y) <= d.r + f.w * 0.5) {
              // Smothered: dies down over a short moment instead of popping off.
              f.life = Math.min(f.life, f.age + 0.6);
            }
          }
          for (let pi = 0; pi < puffs.length; pi++) {
            const pt = puffs[pi];
            if (pt.kind === 'flame' && Math.hypot(pt.x - d.x, pt.y - d.y) <= d.r) {
              pt.kind = 'smoke';
              pt.heat = 0.2;
              pt.life = Math.max(pt.age + 0.6, pt.life);
            }
          }
        }
        em.pendingDouses.length = 0;
      }
      for (let fi = fires.length - 1; fi >= 0; fi--) {
        const f = fires[fi];
        f.age += dt;
        if (f.age >= f.life) {
          fires.splice(fi, 1);
          continue;
        }
        // Flames ramp up, hold, then die down.
        const k = Math.min(1, f.age / 0.5) * Math.min(1, (f.life - f.age) / 0.6) * f.intensity;
        f.acc += dt * (14 + 30 * k);
        while (f.acc >= 1) {
          f.acc -= 1;
          const fx = f.x + (Math.random() - 0.5) * f.w;
          const fs = f.scale;
          const np = puffs.length;
          if (!f.smokeOnly && puffs.length < 190 && Math.random() < 0.3 + 0.7 * k) {
            puffs.push({
              x: fx,
              y: f.y - 1,
              vx: (Math.random() - 0.5) * 18,
              vy: -30 - Math.random() * 40 * k,
              radius: 2.2 + Math.random() * 2,
              maxRadius: (6 + Math.random() * 7 * (0.4 + k)) * fs,
              age: 0,
              life: 0.3 + Math.random() * 0.25,
              heat: 1,
              seed: Math.random() * 100,
              spin: (Math.random() - 0.5) * 2,
              rot: (Math.random() - 0.5) * 0.3,
              variant: Math.random() < 0.5 ? 0 : 1,
              stretchBias: 1.2 + Math.random() * 0.4,
              kind: 'flame',
            });
          }
          if (puffs.length < 190 && Math.random() < (f.smokeOnly ? 0.7 : 0.28)) {
            puffs.push({
              x: fx,
              y: f.y - 8 * fs,
              vx: (Math.random() - 0.5) * 20 * fs,
              vy: (-40 - Math.random() * 30) * fs,
              radius: (4 + Math.random() * 3) * fs,
              maxRadius: (14 + Math.random() * 12) * fs,
              age: 0,
              life: 1.1 + Math.random() * 0.9,
              heat: 0.45,
              seed: Math.random() * 100,
              spin: (Math.random() - 0.5) * 1.2,
              rot: Math.random() * Math.PI * 2,
              variant: Math.random() < 0.5 ? 0 : 1,
              stretchBias: 1,
              kind: 'smoke',
            });
          }
          if (fs !== 1 || f.clip) {
            for (let q = np; q < puffs.length; q++) {
              puffs[q].scale = fs;
              puffs[q].clip = f.clip;
            }
          }
          if (f.ash && grains.length < 300 && Math.random() < 0.35) {
            grains.push({
              x: fx,
              y: f.y - 2,
              vx: (Math.random() - 0.5) * 40,
              vy: -50 - Math.random() * 60,
              size: 1.4 + Math.random() * 1.8,
              rot: Math.random() * Math.PI,
              spin: (Math.random() - 0.5) * 8,
              age: 0,
              life: 1.6 + Math.random() * 1.6,
              color: Math.random() < 0.3 ? '#FF8A3D' : Math.random() < 0.5 ? '#3f3f46' : '#71717a',
              kind: 'ash',
              settled: false,
            });
          }
        }
      }
      const activeRips = em.rips || [];

      const activeBreaches = em.breaches || [];
      const activeTunnels = em.tunnels || [];

      // Emit continuous excavated dirt clods, dust, embers or electric sparks from active subterranean tunnels!
      if (activeTunnels.length > 0) {
        tunnelDebrisAccum += dt * 42;
        while (tunnelDebrisAccum >= 1) {
          tunnelDebrisAccum -= 1;
          for (let ti = 0; ti < activeTunnels.length; ti++) {
            const tun = activeTunnels[ti];
            if (tun.stage === 'healing') continue;
            const emitX =
              tun.stage === 'digging_entry' || tun.stage === 'diving'
                ? tun.entryX
                : tun.stage === 'emerging'
                  ? tun.exitX
                  : tun.headX;
            const emitY =
              tun.stage === 'digging_entry' || tun.stage === 'diving'
                ? tun.entryY
                : tun.stage === 'emerging'
                  ? tun.exitY
                  : tun.headY;

            // Excavated "dirt" & dark UI clods pushed upward/backward out of the borehole or burrow head
            if (grains.length < 280) {
              const burstN = tun.stage === 'emerging' ? 3 : tun.stage === 'digging_entry' ? 2 : 1;
              for (let b = 0; b < burstN; b++) {
                const ang = -Math.PI * 0.5 + (Math.random() - 0.5) * 1.9;
                const spd = (tun.stage === 'emerging' ? 95 : 55) + Math.random() * 115;
                const isSpark =
                  (tun.method === 'burn' && Math.random() < 0.45) ||
                  (tun.method === 'tazer' && Math.random() < 0.55);
                const dirtPalette = ['#1e293b', '#334155', '#475569', '#292524', '#3f3f46'];
                grains.push({
                  x: emitX + (Math.random() - 0.5) * 8,
                  y: emitY + (Math.random() - 0.5) * 5,
                  vx: Math.cos(ang) * spd,
                  vy: Math.sin(ang) * spd - 35,
                  size: isSpark ? 0.95 + Math.random() * 0.7 : 1.5 + Math.random() * 1.9,
                  rot: Math.random() * Math.PI,
                  spin: (Math.random() - 0.5) * 12,
                  age: 0,
                  life: isSpark ? 0.32 + Math.random() * 0.32 : 0.65 + Math.random() * 0.65,
                  color: isSpark
                    ? tun.method === 'tazer'
                      ? '#7DF9FF'
                      : '#FF9E3D'
                    : dirtPalette[Math.floor(Math.random() * dirtPalette.length)],
                  kind: isSpark
                    ? tun.method === 'tazer'
                      ? 'sparkBlue'
                      : 'sparkHot'
                    : b === 0
                      ? 'pixel'
                      : 'dust',
                  settled: false,
                });
              }
            }

            // Subtle excavated dust/smoke puffs for digging or thermal boring
            if (puffs.length < 150 && Math.random() < (tun.method === 'burn' ? 0.28 : 0.16)) {
              puffs.push({
                x: emitX + (Math.random() - 0.5) * 6,
                y: emitY - 2,
                vx: (Math.random() - 0.5) * 24,
                vy: -26 - Math.random() * 20,
                radius: 4.5 + Math.random() * 2.5,
                maxRadius: 12 + Math.random() * 8,
                age: 0,
                life: 0.65 + Math.random() * 0.45,
                heat: tun.method === 'burn' ? 0.48 : 0.18,
                seed: Math.random() * 100,
                spin: (Math.random() - 0.5) * 1.3,
                rot: Math.random() * Math.PI * 2,
                variant: Math.random() < 0.5 ? 0 : 1,
                stretchBias: 1.0,
                kind: 'smoke',
              });
            }
          }
        }
      }

      if (
        puffs.length === 0 &&
        shards.length === 0 &&
        grains.length === 0 &&
        zones.length === 0 &&
        deflections.length === 0 &&
        activeBreaches.length === 0 &&
        activeTunnels.length === 0 &&
        activeRips.length === 0 &&
        blasts.length === 0 &&
        bites.length === 0 &&
        fires.length === 0 &&
        !currentHit
      ) {
        // Idle: wipe once, hide the full-screen canvas layer so Chromium stops compositing 2.6MP of empty pixels,
        // and sleep the 60fps rAF loop until new work wakes it!
        if (canvasDirty) {
          ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
          canvasDirty = false;
        }
        if (canvasVisible) {
          canvas.style.display = 'none';
          canvasVisible = false;
        }
        cancelActiveFrame();
        scheduleIdlePoll();
        return;
      }

      if (!canvasVisible) {
        ensureSized();
        canvas.style.display = 'block';
        canvasVisible = true;
      } else if (needsResize || Math.min(2, window.devicePixelRatio || 1) !== sizedDpr) {
        ensureSized();
      }

      const tSec = now * 0.001;

      // ---- 1. STEP AAA BUOYANT TURBULENT FIRE & SMOKE ----
      for (let i = puffs.length - 1; i >= 0; i--) {
        const pt = puffs[i];
        pt.age += dt;
        if (pt.age >= pt.life) {
          puffs.splice(i, 1);
          continue;
        }
        const progress = pt.age / pt.life;
        // Fireball gas cools exponentially (white-hot -> orange -> red -> soot); the rest fades linearly.
        pt.heat =
          pt.kind === 'blast'
            ? Math.max(0, Math.exp(-pt.age * 3.4) - 0.03)
            : Math.max(0, 1 - progress * (pt.kind === 'smoke' ? 1.55 : 1.06));
        pt.rot += pt.spin * dt;

        if (pt.kind === 'flame') {
          const grow = Math.sin(Math.min(1, progress * 1.22) * Math.PI * 0.76);
          pt.radius = 3.2 + (pt.maxRadius - 3.2) * grow * (1 - progress * 0.3);
        } else if (pt.kind === 'blast') {
          // Expands fast, keeps billowing slowly.
          const e = Math.min(1, progress * 2.6);
          pt.radius = 4 + (pt.maxRadius - 4) * (1 - Math.pow(1 - e, 3)) * (1 + progress * 0.35);
        } else {
          pt.radius = 6 + (pt.maxRadius - 6) * Math.pow(progress, 0.55);
        }

        // True symmetric upward buoyancy + zero-mean curl turbulence
        // A fireball is thrown out, stopped by drag, then rises harder the hotter it still is.
        const ps = pt.scale ?? 1;
        const buoyancy = (pt.kind === 'smoke' ? -150 : pt.kind === 'blast' ? -120 - 200 * pt.heat : -285) * ps;
        const curlX =
          (Math.sin(pt.y * 0.046 - tSec * 6.8 + pt.seed) * (pt.kind === 'smoke' ? 78 : 138) +
            Math.cos(pt.x * 0.032 + tSec * 4.4 + pt.seed * 1.7) * 42) *
          ps;
        const curlY = Math.cos(pt.x * 0.036 + tSec * 5.2 + pt.seed) * 34 * ps;

        pt.vx += curlX * dt;
        pt.vy += (buoyancy + curlY) * dt;
        pt.vx *= Math.pow(pt.kind === 'smoke' ? 0.915 : pt.kind === 'blast' ? 0.87 : 0.89, dt * 60);
        pt.vy *= Math.pow(pt.kind === 'blast' ? 0.9 : 0.955, dt * 60);
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
        if (pt.clip && outsideBand(pt.clip, pt.x, pt.y)) {
          puffs.splice(i, 1);
          continue;
        }

        const pad = pt.radius * 0.35;
        if (pt.x < dom.left + pad) {
          pt.x = dom.left + pad;
          pt.vx = Math.abs(pt.vx) * 0.45;
        } else if (pt.x > dom.right - pad) {
          pt.x = dom.right - pad;
          pt.vx = -Math.abs(pt.vx) * 0.45;
        }
        if (pt.y < dom.top + pad) {
          pt.y = dom.top + pad;
          const spreadDir = pt.vx > 8 ? 1 : pt.vx < -8 ? -1 : pt.seed % 2 > 1 ? 1 : -1;
          pt.vx += spreadDir * Math.abs(pt.vy) * 0.46;
          pt.vy = Math.abs(pt.vy) * 0.16;
        } else if (pt.y > dom.bottom - pad) {
          pt.y = dom.bottom - pad;
          pt.vy = -Math.abs(pt.vy) * 0.35;
        }
      }

      // ---- 2. STEP CELL-FRACTURED REAL-UI SHARDS ----
      for (let i = shards.length - 1; i >= 0; i--) {
        const sh = shards[i];
        sh.age += dt;
        if (sh.age >= sh.life) {
          shards.splice(i, 1);
          continue;
        }
        sh.heat = Math.max(0, sh.heat - dt * 1.85);
        if (!sh.settled) {
          sh.vy += 1020 * dt;
          sh.vx *= Math.pow(0.992, dt * 60);
          sh.x += sh.vx * dt;
          sh.y += sh.vy * dt;
          sh.rot += sh.spin * dt;

          if (sh.x < dom.left + 4) {
            sh.x = dom.left + 4;
            sh.vx = Math.abs(sh.vx) * 0.5;
            sh.spin *= -0.7;
          } else if (sh.x > dom.right - 4) {
            sh.x = dom.right - 4;
            sh.vx = -Math.abs(sh.vx) * 0.5;
            sh.spin *= -0.7;
          }
          if (sh.y < dom.top + 4) {
            sh.y = dom.top + 4;
            sh.vy = Math.abs(sh.vy) * 0.4;
          } else if (sh.y > dom.bottom - 4) {
            sh.y = dom.bottom - 4;
            if (Math.abs(sh.vy) > 75) {
              sh.vy = -Math.abs(sh.vy) * 0.36;
              sh.vx *= 0.72;
              sh.spin *= 0.52;
            } else {
              sh.vy = 0;
              sh.vx *= 0.5;
              sh.spin = 0;
              sh.settled = true;
            }
          }

          if (!sh.settled && sh.vy > 0) {
            for (let oi = 0; oi < activeObstacles.length; oi++) {
              const ob = activeObstacles[oi];
              if (ob.kind === 'divider') continue;
              if (sh.x >= ob.left && sh.x <= ob.right && sh.y + 4 >= ob.top && sh.y - 4 <= ob.top + 8) {
                sh.y = ob.top - 4;
                if (Math.abs(sh.vy) > 85) {
                  sh.vy = -Math.abs(sh.vy) * 0.34;
                  sh.vx *= 0.74;
                } else {
                  sh.vy = 0;
                  sh.vx *= 0.55;
                  sh.spin = 0;
                  sh.settled = true;
                }
                break;
              }
            }
          }
        }
      }

      // ---- 3. STEP GRANULAR PIXEL CRUMBS & VELOCITY-STREAKED SPARKS ----
      for (let i = grains.length - 1; i >= 0; i--) {
        const g = grains[i];
        g.age += dt;
        if (g.age >= g.life || (g.clip && outsideBand(g.clip, g.x, g.y))) {
          grains.splice(i, 1);
          continue;
        }

        if (!g.settled) {
          const isSpark = g.kind === 'sparkBlue' || g.kind === 'sparkHot';
          const isAsh = g.kind === 'ash';
          const grav = isSpark ? (g.kind === 'sparkHot' ? 520 : 280) : isAsh ? 55 : 940;
          g.vy += grav * dt;
          if (isSpark) {
            g.vx += Math.sin(g.y * 0.06 + tSec * 10 + g.size * 9) * 48 * dt;
          } else if (isAsh) {
            // Ash flakes ride the heat up, then drift and sway down.
            g.vx += Math.sin(tSec * 3 + g.size * 7 + g.y * 0.04) * 60 * dt;
            g.vx *= Math.pow(0.95, dt * 60);
            g.vy *= Math.pow(0.95, dt * 60);
          }
          g.vx *= Math.pow(isSpark ? 0.982 : 0.988, dt * 60);
          g.vy *= Math.pow(0.99, dt * 60);
          g.x += g.vx * dt;
          g.y += g.vy * dt;
          g.rot += g.spin * dt;

          const half = g.size * 0.5;
          if (g.x < dom.left + half) {
            g.x = dom.left + half;
            g.vx = Math.abs(g.vx) * 0.52;
          } else if (g.x > dom.right - half) {
            g.x = dom.right - half;
            g.vx = -Math.abs(g.vx) * 0.52;
          }
          if (g.y < dom.top + half) {
            g.y = dom.top + half;
            g.vy = Math.abs(g.vy) * 0.42;
          } else if (g.y > dom.bottom - half) {
            g.y = dom.bottom - half;
            if (Math.abs(g.vy) > 60) {
              g.vy = -Math.abs(g.vy) * (isSpark ? 0.54 : 0.28);
              g.vx *= 0.72;
            } else {
              g.vy = 0;
              g.vx *= 0.5;
              g.spin = 0;
              if (!isSpark) g.settled = true;
            }
          }

          if (!g.settled && g.vy > 0) {
            for (let oi = 0; oi < activeObstacles.length; oi++) {
              const ob = activeObstacles[oi];
              if (ob.kind === 'divider') continue;
              if (g.x >= ob.left && g.x <= ob.right && g.y + half >= ob.top && g.y - half <= ob.top + 8) {
                g.y = ob.top - half;
                if (Math.abs(g.vy) > 65) {
                  g.vy = -Math.abs(g.vy) * (isSpark ? 0.48 : 0.3);
                  g.vx *= 0.72;
                } else {
                  g.vy = 0;
                  g.vx *= 0.5;
                  if (!isSpark) g.settled = true;
                }
                break;
              }
            }
          }
        }
      }

      // ---- 4. STEP SELF-HEALING CELL-FRACTURE CAVITIES & OUTER-WALL DEFLECTION SHIELDS ----
      for (let i = blasts.length - 1; i >= 0; i--) {
        blasts[i].age += dt;
        if (blasts[i].age >= blasts[i].life) blasts.splice(i, 1);
      }
      blastLight = Math.max(0, blastLight - dt * 1.3);
      for (let i = bites.length - 1; i >= 0; i--) {
        bites[i].age += dt;
        if (bites[i].age >= bites[i].life) bites.splice(i, 1);
      }
      for (let i = zones.length - 1; i >= 0; i--) {
        zones[i].age += dt;
        if (zones[i].age >= zones[i].life) {
          zones.splice(i, 1);
        }
      }
      for (let i = deflections.length - 1; i >= 0; i--) {
        deflections[i].age += dt;
        if (deflections[i].age >= deflections[i].life) {
          deflections.splice(i, 1);
        }
      }

      // =========================================================================
      // RENDER AAA VOLUMETRIC FIRE + REAL LIVE-DOM CELL-FRACTURE DESTRUCTION
      // =========================================================================
      ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      canvasDirty = true;
      // Rip seams are drawn unclipped (a ceiling rip bites into the title bar above the play area).
      for (let i = 0; i < activeRips.length; i++) drawRipCavity(ctx, activeRips[i]);
      ctx.save();
      ctx.beginPath();
      ctx.rect(dom.left, dom.top, dom.width, dom.height);
      ctx.clip();

      // ---- PASS -1: Blast scorch marks (soot on the surface, fading with the heal time) ----
      for (let i = 0; i < blasts.length; i++) {
        const b = blasts[i];
        const k = 1 - b.age / b.life;
        if (k <= 0.02) continue;
        const rr = b.radius * (b.fire ? 0.9 : 0.7);
        if (b.clip) {
          ctx.save();
          clipToBand(ctx, b.clip);
        }
        const sg = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, rr);
        sg.addColorStop(0, b.fire ? 'rgba(6, 4, 3, 0.62)' : 'rgba(40, 32, 26, 0.38)');
        sg.addColorStop(0.55, b.fire ? 'rgba(18, 12, 8, 0.32)' : 'rgba(40, 32, 26, 0.16)');
        sg.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.globalAlpha = k;
        ctx.fillStyle = sg;
        ctx.fillRect(b.x - rr, b.y - rr, rr * 2, rr * 2);
        // Embers glowing in the scorch for a moment.
        if (b.fire && b.age < 1.2) {
          const ek = 1 - b.age / 1.2;
          for (let e = 0; e < 7; e++) {
            const a = seeded(b.seed, e) * Math.PI * 2;
            const d = seeded(b.seed, e + 11) * rr * 0.6;
            ctx.fillStyle = `rgba(255, ${Math.round(90 + 80 * ek)}, 40, ${(0.7 * ek).toFixed(2)})`;
            ctx.fillRect(b.x + Math.cos(a) * d - 0.8, b.y + Math.sin(a) * d - 0.8, 1.6, 1.6);
          }
        }
        if (b.clip) ctx.restore();
      }
      ctx.globalAlpha = 1;

      // ---- PASS 0: Live UI Cavity Erasure Masks + Hairline Voronoi Cracks + Nanite Stitch-Heal ----
      for (let i = 0; i < zones.length; i++) {
        const z = zones[i];
        const p = z.age / z.life;
        const healStart = 0.32;
        const healK = p > healStart ? (p - healStart) / (1 - healStart) : 0;
        const scale = 1 - healK * 0.94;
        if (scale <= 0.05) continue;

        ctx.save();
        ctx.translate(z.x, z.y);

        // 0a. Hairline branching stress cracks radiating into the panel/code surface
        ctx.beginPath();
        for (let ci = 0; ci < z.cracks.length; ci++) {
          const c = z.cracks[ci];
          ctx.moveTo(c.x1 * scale, c.y1 * scale);
          ctx.lineTo(c.x2 * scale, c.y2 * scale);
          ctx.lineTo(c.x3 * scale, c.y3 * scale);
        }
        ctx.strokeStyle =
          healK > 0.14
            ? 'rgba(56, 224, 255, 0.55)'
            : p < 0.12
              ? 'rgba(255, 140, 66, 0.62)'
              : 'rgba(100, 116, 139, 0.42)';
        ctx.lineWidth = healK > 0.14 ? 0.85 : 0.9;
        ctx.globalAlpha = (1 - healK * 0.78) * 0.85;
        ctx.stroke();

        // 0b. Panel-Matched Voronoi Cavity Polygons (visually chips real letters & divider lines out!)
        for (let ci = 0; ci < z.cells.length; ci++) {
          const cell = z.cells[ci];
          const cellScale = Math.max(0, scale - ci * 0.055 * healK);
          if (cellScale <= 0.06) continue;
          ctx.beginPath();
          for (let vi = 0; vi < cell.verts.length; vi++) {
            const vx = (cell.cx + cell.verts[vi].x) * cellScale;
            const vy = (cell.cy + cell.verts[vi].y) * cellScale;
            if (vi === 0) ctx.moveTo(vx, vy);
            else ctx.lineTo(vx, vy);
          }
          ctx.closePath();

          // Fill cavity with actual underlying panel bgColor so text/borders appear genuinely missing!
          ctx.globalAlpha = (1 - healK * 0.35) * 0.96;
          ctx.fillStyle = z.bgColor;
          ctx.fill();

          if (healK < 0.14) {
            // Subtle scorched hairline cut rim (cools rapidly from warm plasma -> dark recessed edge)
            const cool = p / 0.14;
            ctx.globalAlpha = 0.75 * (1 - cool * 0.35);
            ctx.strokeStyle = cool < 0.45 ? 'rgba(255, 130, 52, 0.65)' : 'rgba(15, 23, 42, 0.85)';
            ctx.lineWidth = 0.8;
            ctx.stroke();
          } else {
            // Crisp cyan nanite facet stitching as the UI self-heals!
            const pulse = 0.42 + Math.sin(tSec * 22 + cell.phase) * 0.3;
            ctx.globalAlpha = (1 - healK * 0.55) * pulse;
            ctx.strokeStyle = '#5CEEFF';
            ctx.lineWidth = 0.85;
            ctx.stroke();
          }
        }
        ctx.restore();
      }

      // ---- PASS 0.4: LASER CHANNEL (molten rim, eaten-out cavity, inner shadow, glow; heals shut) ----
      if (bites.length > 0) {
        // Rims first, cavities on top: overlapping bites merge into one groove with a molten lip.
        for (let i = 0; i < bites.length; i++) {
          const b = bites[i];
          const open = biteOpenFrac(b.age, b.life);
          if (open < 0.04) continue;
          const heat = biteHeat(b.age);
          const healing = b.age / b.life > 0.6;
          ctx.globalAlpha = healing ? 0.55 * open : 0.9;
          ctx.fillStyle = healing
            ? '#5CEEFF'
            : heat > 0.55
              ? '#FFD27A'
              : heat > 0.25
                ? '#F26B1D'
                : heat > 0.08
                  ? '#7A2E12'
                  : '#1c1410';
          ctx.beginPath();
          ctx.arc(b.x, b.y, b.r * open + (healing ? 0.9 : 1.5), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
        for (let i = 0; i < bites.length; i++) {
          const b = bites[i];
          const open = biteOpenFrac(b.age, b.life);
          if (open < 0.04) continue;
          ctx.fillStyle = b.bg;
          ctx.beginPath();
          ctx.arc(b.x, b.y, b.r * open, 0, Math.PI * 2);
          ctx.fill();
        }
        // Depth: the far wall of the groove sits in shadow.
        ctx.fillStyle = '#000';
        for (let i = 0; i < bites.length; i++) {
          const b = bites[i];
          const open = biteOpenFrac(b.age, b.life);
          if (open < 0.2) continue;
          ctx.globalAlpha = 0.32 * open;
          ctx.beginPath();
          ctx.arc(b.x - b.nx * b.r * 0.35, b.y - b.ny * b.r * 0.35, b.r * open * 0.62, 0, Math.PI * 2);
          ctx.fill();
        }
        // Glowing slag pooled in fresh bites.
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < bites.length; i++) {
          const b = bites[i];
          const heat = biteHeat(b.age);
          if (heat < 0.12) continue;
          const open = biteOpenFrac(b.age, b.life);
          const gs = b.r * (2.2 + heat * 1.6);
          ctx.globalAlpha = heat * 0.55 * open;
          ctx.drawImage(atlas.smokeGlowWarm, b.x - gs * 0.5, b.y - gs * 0.5, gs, gs);
          ctx.globalAlpha = heat * 0.8 * open;
          ctx.fillStyle = heat > 0.6 ? '#FFF1C1' : '#FF9A3C';
          ctx.fillRect(b.x - b.nx * b.r * 0.5 - 1, b.y - b.ny * b.r * 0.5 - 1, 2, 2);
        }
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
      }

      // ---- PASS 0.45: SUBTERRANEAN EXCAVATION TUNNELS, BOREHOLES & PUSHED DIRT MOUNDS ----
      const evalTunnelCubic = (tun: TunnelVisual, u: number): { x: number; y: number } => {
        const omt = 1 - u;
        return {
          x:
            omt * omt * omt * tun.entryX +
            3 * omt * omt * u * tun.ctrl1X +
            3 * omt * u * u * tun.ctrl2X +
            u * u * u * tun.exitX,
          y:
            omt * omt * omt * tun.entryY +
            3 * omt * omt * u * tun.ctrl1Y +
            3 * omt * u * u * tun.ctrl2Y +
            u * u * u * tun.exitY,
        };
      };

      const drawBorehole = (
        cx: number,
        cy: number,
        openK: number,
        healK: number,
        method: ExcavationMethod,
        seed: number,
        bgColor: string
      ) => {
        const eff = openK * (1 - healK * 0.92);
        if (eff <= 0.06) return;
        const rx = 11.5 * eff;
        const ry = 6.2 * eff;

        ctx.save();
        ctx.translate(cx, cy);

        // 1. Hairline surface cracks radiating from the borehole rim
        ctx.beginPath();
        for (let ci = 0; ci < 5; ci++) {
          const a = (ci / 5) * Math.PI * 2 + seed * 0.7;
          const r1 = rx * 0.9;
          const r2 = rx * (1.45 + (hash2D(ci, seed, 31) - 0.5) * 0.45);
          ctx.moveTo(Math.cos(a) * r1, Math.sin(a) * ry * 0.9);
          ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * (ry * 1.45));
        }
        ctx.strokeStyle =
          healK > 0.25
            ? 'rgba(92, 238, 255, 0.55)'
            : method === 'burn'
              ? 'rgba(255, 138, 52, 0.5)'
              : method === 'tazer'
                ? 'rgba(56, 232, 255, 0.52)'
                : 'rgba(100, 116, 139, 0.48)';
        ctx.lineWidth = 0.75;
        ctx.globalAlpha = (1 - healK * 0.7) * 0.85;
        ctx.stroke();

        // 2. Excavated "dirt" & chipped UI rubble mounds pushed aside around the crater rim!
        const moundCount = method === 'dig' ? 8 : 5;
        for (let m = 0; m < moundCount; m++) {
          const ang = (m / moundCount) * Math.PI * 2 + seed * 1.1;
          const distM = rx * (1.02 + hash2D(m, seed, 97) * 0.28);
          const mx = Math.cos(ang) * distM;
          const my = Math.sin(ang) * (ry * 1.05 + 1.5);
          const mr = (method === 'dig' ? 2.4 : 1.7) * eff * (0.75 + hash2D(m + 3, seed, 53) * 0.6);
          ctx.beginPath();
          ctx.ellipse(mx, my, mr * 1.25, mr * 0.78, ang * 0.3, 0, Math.PI * 2);
          ctx.globalAlpha = (1 - healK * 0.85) * 0.9;
          ctx.fillStyle =
            healK > 0.4
              ? 'rgba(56, 224, 255, 0.45)'
              : m % 2 === 0
                ? '#1e293b'
                : '#334155';
          ctx.fill();
          ctx.strokeStyle =
            method === 'burn' && healK < 0.3
              ? 'rgba(255, 130, 52, 0.45)'
              : method === 'tazer' && healK < 0.3
                ? 'rgba(92, 238, 255, 0.5)'
                : 'rgba(148, 163, 184, 0.34)';
          ctx.lineWidth = 0.55;
          ctx.stroke();
        }

        // 3. Recessed 3D borehole mouth (jagged organic ellipse + deep shadow pit)
        ctx.beginPath();
        const segs = 16;
        for (let s = 0; s <= segs; s++) {
          const a = (s / segs) * Math.PI * 2;
          const j = 1 + Math.sin(a * 5 + seed) * 0.08 + Math.cos(a * 3 - seed) * 0.06;
          const px = Math.cos(a) * rx * j;
          const py = Math.sin(a) * ry * j;
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();

        const pitGrad = ctx.createRadialGradient(0, -ry * 0.2, 0.5, 0, 0, rx * 1.15);
        pitGrad.addColorStop(0, '#02050a');
        pitGrad.addColorStop(0.68, bgColor || '#070b13');
        pitGrad.addColorStop(
          1,
          healK > 0.25
            ? 'rgba(56, 232, 255, 0.42)'
            : method === 'burn'
              ? 'rgba(255, 120, 40, 0.52)'
              : method === 'tazer'
                ? 'rgba(56, 232, 255, 0.55)'
                : 'rgba(71, 85, 105, 0.65)'
        );
        ctx.globalAlpha = 0.96 * (1 - healK * 0.35);
        ctx.fillStyle = pitGrad;
        ctx.fill();

        // Crisp rim highlight (molten amber / ionized electric / excavated bevel -> cyan nanite heal)
        const pulse = 0.62 + Math.sin(tSec * (healK > 0.25 ? 24 : 12) + seed) * 0.38;
        ctx.strokeStyle =
          healK > 0.25
            ? `rgba(92, 238, 255, ${(0.5 + pulse * 0.42).toFixed(2)})`
            : method === 'burn'
              ? `rgba(255, 142, 56, ${(0.6 + pulse * 0.32).toFixed(2)})`
              : method === 'tazer'
                ? `rgba(56, 232, 255, ${(0.65 + pulse * 0.32).toFixed(2)})`
                : 'rgba(148, 163, 184, 0.55)';
        ctx.lineWidth = healK > 0.25 ? 1.05 : 1.15;
        ctx.stroke();

        // Nanite stitch-bars when healing shut
        if (healK > 0.25) {
          ctx.beginPath();
          for (let k = -1; k <= 1; k++) {
            const bx = k * rx * 0.42;
            ctx.moveTo(bx, -ry * 0.72);
            ctx.lineTo(bx, ry * 0.72);
          }
          ctx.strokeStyle = 'rgba(125, 249, 255, 0.45)';
          ctx.lineWidth = 0.7;
          ctx.stroke();
        }
        ctx.restore();
      };

      for (let ti = 0; ti < activeTunnels.length; ti++) {
        const tun = activeTunnels[ti];
        const healK = tun.healFrac;
        const fade = Math.max(0, 1 - healK);
        if (fade <= 0.03) continue;

        // Draw carved subterranean tunnel channel from entry up to tun.progress
        if (tun.progress > 0.02) {
          const steps = Math.max(8, Math.min(28, Math.round(tun.progress * 26)));
          const pts: { x: number; y: number }[] = [];
          for (let s = 0; s <= steps; s++) {
            pts.push(evalTunnelCubic(tun, (s / steps) * tun.progress));
          }

          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';

          // Outer disturbed-earth shadow halo (sleek subterranean trench)
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let s = 1; s < pts.length; s++) ctx.lineTo(pts[s].x, pts[s].y);
          ctx.strokeStyle = 'rgba(2, 6, 14, 0.62)';
          ctx.lineWidth = (11.5 - healK * 7.5);
          ctx.globalAlpha = fade * 0.75;
          ctx.stroke();

          // Fractured subterranean tunnel sidewall edges (dashed x-ray cutaway)
          ctx.strokeStyle =
            healK > 0.25
              ? 'rgba(92, 238, 255, 0.55)'
              : tun.method === 'burn'
                ? 'rgba(255, 130, 52, 0.46)'
                : tun.method === 'tazer'
                  ? 'rgba(56, 232, 255, 0.5)'
                  : 'rgba(100, 116, 139, 0.42)';
          ctx.lineWidth = Math.max(1.2, 6.2 - healK * 4.2);
          ctx.setLineDash([4, 3]);
          ctx.globalAlpha = fade * 0.62;
          ctx.stroke();
          ctx.setLineDash([]);

          // Inner recessed burrow core
          ctx.strokeStyle = tun.bgColor || '#050912';
          ctx.lineWidth = Math.max(1.0, 4.5 - healK * 3.5);
          ctx.globalAlpha = fade * 0.72;
          ctx.stroke();

          // Live crackling electric arcs inside electro-bored tunnels!
          if (tun.method === 'tazer' && healK < 0.35 && pts.length >= 3) {
            ctx.globalCompositeOperation = 'lighter';
            const fSeed = Math.floor(now / 42) + tun.id * 19;
            const segIdx = Math.max(0, pts.length - 5);
            drawLightningBolt(
              ctx,
              pts[segIdx].x,
              pts[segIdx].y,
              pts[pts.length - 1].x,
              pts[pts.length - 1].y,
              4.5,
              0.62,
              fade * 0.75,
              fSeed,
              false
            );
          }

          // Subtle moving underground burrow-head shimmer so you can watch Otto tunneling below!
          if (tun.stage === 'tunneling') {
            ctx.globalCompositeOperation = 'lighter';
            const headGlow = ctx.createRadialGradient(
              tun.headX,
              tun.headY,
              1,
              tun.headX,
              tun.headY,
              13
            );
            if (tun.method === 'burn') {
              headGlow.addColorStop(0, 'rgba(255, 224, 160, 0.85)');
              headGlow.addColorStop(0.5, 'rgba(255, 115, 36, 0.42)');
              headGlow.addColorStop(1, 'rgba(0, 180, 255, 0)');
            } else {
              headGlow.addColorStop(0, 'rgba(210, 252, 255, 0.82)');
              headGlow.addColorStop(0.5, 'rgba(0, 229, 255, 0.38)');
              headGlow.addColorStop(1, 'rgba(56, 189, 248, 0)');
            }
            ctx.globalAlpha = 0.9;
            ctx.fillStyle = headGlow;
            ctx.beginPath();
            ctx.arc(tun.headX, tun.headY, 13, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }

        // Entry & exit boreholes with pushed dirt mounds
        drawBorehole(tun.entryX, tun.entryY, tun.entryOpen, healK, tun.method, tun.id * 7 + 3, tun.bgColor);
        if (tun.exitOpen > 0.04) {
          drawBorehole(tun.exitX, tun.exitY, tun.exitOpen, healK, tun.method, tun.id * 11 + 5, tun.bgColor);
        }
      }

      // ---- PASS 0.5: UPGRADED 3D BEVELED DIVIDER BREACH PORTALS (Dig / Burn / Tazer -> Nanite Seal!) ----
      for (let i = 0; i < activeBreaches.length; i++) {
        const b = activeBreaches[i];
        const method = b.method || 'burn';
        const halfH = b.maxHalfHeight * Math.max(0.08, b.openFrac);
        const halfW = 6.2 + b.openFrac * 3.2;
        if (halfH < 2.2) continue;

        ctx.save();
        ctx.translate(b.x, b.y);

        // Chipped rubble/dirt flecks pushed off either side of the divider breach
        const sealing = b.stage === 'sealing' || b.remainingFrac < 0.42;
        if (!sealing) {
          for (let r = 0; r < 4; r++) {
            const side = r % 2 === 0 ? -1 : 1;
            const ry = (r < 2 ? -1 : 1) * halfH * 0.72;
            const rx = side * (halfW + 1.8);
            ctx.beginPath();
            ctx.arc(rx, ry, 1.55, 0, Math.PI * 2);
            ctx.fillStyle = '#334155';
            ctx.globalAlpha = 0.78;
            ctx.fill();
          }
        }

        // Organic chipped pass-through tunnel opening cleanly erasing the vertical divider seam
        ctx.beginPath();
        const segs = 18;
        for (let s = 0; s <= segs; s++) {
          const ang = (s / segs) * Math.PI * 2;
          const jitter = 1 + Math.sin(ang * 5 + b.id * 1.7) * 0.09 + Math.cos(ang * 3 - b.id) * 0.06;
          const px = Math.cos(ang) * halfW * jitter;
          const py = Math.sin(ang) * halfH * jitter;
          if (s === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();

        // Deep 3D recessed cutaway core
        ctx.fillStyle = b.bgColor || '#070b13';
        ctx.globalAlpha = 0.98;
        ctx.fill();

        const innerGrad = ctx.createRadialGradient(-1, 0, 1, 0, 0, halfH * 1.15);
        if (sealing) {
          innerGrad.addColorStop(0, 'rgba(4, 12, 24, 0.25)');
          innerGrad.addColorStop(0.7, 'rgba(0, 229, 255, 0.22)');
          innerGrad.addColorStop(1, 'rgba(103, 247, 255, 0.62)');
        } else if (method === 'tazer') {
          innerGrad.addColorStop(0, 'rgba(5, 10, 24, 0.18)');
          innerGrad.addColorStop(0.68, 'rgba(56, 232, 255, 0.25)');
          innerGrad.addColorStop(1, 'rgba(129, 140, 248, 0.72)');
        } else if (method === 'dig') {
          innerGrad.addColorStop(0, 'rgba(2, 5, 10, 0.45)');
          innerGrad.addColorStop(0.72, 'rgba(51, 65, 85, 0.35)');
          innerGrad.addColorStop(1, 'rgba(148, 163, 184, 0.6)');
        } else {
          innerGrad.addColorStop(0, 'rgba(8, 12, 22, 0.14)');
          innerGrad.addColorStop(0.72, 'rgba(255, 110, 32, 0.22)');
          innerGrad.addColorStop(1, 'rgba(255, 192, 92, 0.68)');
        }
        ctx.fillStyle = innerGrad;
        ctx.fill();

        const pulse = 0.65 + Math.sin(tSec * (sealing ? 26 : 12) + b.id) * 0.35;
        ctx.strokeStyle = sealing
          ? `rgba(92, 238, 255, ${(0.55 + pulse * 0.45).toFixed(2)})`
          : method === 'tazer'
            ? `rgba(56, 232, 255, ${(0.65 + pulse * 0.3).toFixed(2)})`
            : method === 'dig'
              ? 'rgba(148, 163, 184, 0.65)'
              : `rgba(255, 138, 52, ${(0.62 + pulse * 0.32).toFixed(2)})`;
        ctx.lineWidth = sealing ? 1.3 : 1.45;
        ctx.stroke();

        // Subtle miniature tazer crackle across the open electric breach
        if (!sealing && method === 'tazer' && Math.random() < 0.6) {
          ctx.globalCompositeOperation = 'lighter';
          drawLightningBolt(
            ctx,
            0,
            -halfH * 0.75,
            0,
            halfH * 0.75,
            3.2,
            0.55,
            0.75,
            Math.floor(now / 45) + b.id,
            false
          );
        }

        // Urgent closing nanite stitch-bars zipping inward from top & bottom of the breach!
        if (sealing) {
          ctx.beginPath();
          const barCount = 5;
          for (let k = 0; k < barCount; k++) {
            const f = (k + 0.5) / barCount;
            const by = -halfH + f * halfH * 2;
            const bw = halfW * Math.sqrt(Math.max(0.05, 1 - Math.pow(by / Math.max(1, halfH), 2)));
            ctx.moveTo(-bw * 0.85, by);
            ctx.lineTo(bw * 0.85, by);
          }
          ctx.strokeStyle = 'rgba(125, 249, 255, 0.48)';
          ctx.lineWidth = 0.8;
          ctx.stroke();
        }
        ctx.restore();
      }

      // ---- PASS 0.6: REINFORCED OUTER-APP-WALL HEX DEFLECTION SHIELD RIPPLES ----
      for (let i = 0; i < deflections.length; i++) {
        const df = deflections[i];
        const p = df.age / df.life;
        const fade = (1 - p) * Math.min(1, df.intensity);
        if (fade <= 0.02) continue;

        ctx.save();
        ctx.translate(df.x, df.y);
        ctx.globalCompositeOperation = 'lighter';

        // Sleek expanding hexagonal energy-shield cells showing the outer hull is reinforced & unbreakable!
        const maxR = 17 + p * 22;
        const hexR = 5.5;
        const dxStep = hexR * 1.5;
        const dyStep = hexR * Math.sqrt(3);
        ctx.lineWidth = 0.85;

        for (let gx = -3; gx <= 3; gx++) {
          for (let gy = -3; gy <= 3; gy++) {
            const hx = gx * dxStep;
            const hy = gy * dyStep + (gx % 2 !== 0 ? dyStep * 0.5 : 0);
            // Keep cells on the interior side / along the outer boundary wall
            const inwardDot = hx * df.nx + hy * df.ny;
            if (inwardDot < -hexR * 0.6) continue;
            const dist = Math.hypot(hx, hy);
            if (dist > maxR) continue;
            const cellAlpha = (1 - dist / maxR) * fade * 0.62;
            if (cellAlpha <= 0.03) continue;

            ctx.beginPath();
            for (let s = 0; s < 6; s++) {
              const a = (s / 6) * Math.PI * 2;
              const vx = hx + Math.cos(a) * (hexR * 0.88);
              const vy = hy + Math.sin(a) * (hexR * 0.88);
              if (s === 0) ctx.moveTo(vx, vy);
              else ctx.lineTo(vx, vy);
            }
            ctx.closePath();
            ctx.strokeStyle = `rgba(92, 232, 255, ${cellAlpha.toFixed(2)})`;
            ctx.stroke();
            if (dist < maxR * 0.45) {
              ctx.fillStyle = `rgba(56, 189, 248, ${(cellAlpha * 0.35).toFixed(2)})`;
              ctx.fill();
            }
          }
        }

        // Crisp barrier shockwave arc bouncing off the impenetrable outer frame
        ctx.beginPath();
        const baseAng = Math.atan2(df.ny, df.nx);
        ctx.arc(0, 0, 7 + p * 24, baseAng - Math.PI * 0.45, baseAng + Math.PI * 0.45);
        ctx.strokeStyle = `rgba(186, 248, 255, ${(fade * 0.76).toFixed(2)})`;
        ctx.lineWidth = 1.25;
        ctx.stroke();

        ctx.restore();
      }

      // ---- PASS 1: Silky 3D-Shaded FBM Volumetric Smoke Clouds with Internal Fire Backlight ----
      for (let i = 0; i < puffs.length; i++) {
        const pt = puffs[i];
        if (pt.kind === 'blast') {
          // Cooling fireball gas turns to soot.
          const soot = (1 - pt.heat) * (1 - pt.age / pt.life) * 0.6;
          if (soot > 0.02) {
            const ds = pt.radius * 2.1;
            ctx.save();
            if (pt.clip) clipToBand(ctx, pt.clip);
            ctx.translate(pt.x, pt.y);
            ctx.rotate(pt.rot);
            ctx.globalAlpha = soot;
            ctx.drawImage(atlas.smokeClouds[pt.variant], -ds * 0.5, -ds * 0.5, ds, ds);
            ctx.restore();
          }
          continue;
        }
        if (pt.kind !== 'smoke') continue;
        const p = pt.age / pt.life;
        const alpha = (p < 0.16 ? (p / 0.16) * 0.44 : (1 - p) * 0.44) * bandFade(pt.clip, pt.y);
        if (alpha <= 0.015) continue;

        const dMouth = Math.hypot(mouthOriginX - pt.x, mouthOriginY - pt.y);
        const dHit = impactActive ? Math.hypot(lastImpactX - pt.x, lastImpactY - pt.y) : Infinity;
        const srcX = dHit < dMouth ? lastImpactX : mouthOriginX;
        const srcY = dHit < dMouth ? lastImpactY : mouthOriginY;
        const lDist = Math.min(dMouth, dHit) || 1;
        let proximity = Math.max(0, 1 - lDist / 180);
        if (blastLight > 0.02) {
          // Lit from inside by a recent explosion.
          proximity = Math.max(proximity, blastLight * Math.max(0, 1 - Math.hypot(blastLightX - pt.x, blastLightY - pt.y) / 140));
        }

        const drawSize = pt.radius * 1.85;
        const half = drawSize * 0.5;
        const sprite = atlas.smokeClouds[pt.variant];

        ctx.save();
        if (pt.clip) clipToBand(ctx, pt.clip);
        ctx.translate(pt.x, pt.y);
        ctx.rotate(pt.rot);
        ctx.globalAlpha = alpha;
        ctx.drawImage(sprite, -half, -half, drawSize, drawSize);
        ctx.restore();

        // Volumetric internal light scattering on the fire-facing underside of the smoke cloud
        if (proximity > 0.05 && !pt.clip) {
          const lx = ((srcX - pt.x) / lDist) * pt.radius * 0.24;
          const ly = ((srcY - pt.y) / lDist) * pt.radius * 0.24;
          const glowSize = drawSize * 0.82;
          const glowHalf = glowSize * 0.5;
          ctx.save();
          ctx.globalCompositeOperation = 'screen';
          ctx.globalAlpha = alpha * proximity * 0.45;
          ctx.drawImage(atlas.smokeGlowCyan, pt.x + lx - glowHalf, pt.y + ly - glowHalf, glowSize, glowSize);
          ctx.globalAlpha = alpha * proximity * 0.24;
          ctx.drawImage(
            atlas.smokeGlowWarm,
            pt.x + lx * 0.7 - glowHalf * 0.85,
            pt.y + ly * 0.7 - glowHalf * 0.85,
            glowSize * 0.85,
            glowSize * 0.85
          );
          ctx.restore();
        }
      }

      // ---- PASS 2: Sleek AAA Domain-Warped FBM Licking Flame Tongues (Velocity-Aligned & Stretched!) ----
      // 2a. Deep Cobalt / Royal Blue Outer Flame Mantle (normal/screen body for rich contrast)
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < puffs.length; i++) {
        const pt = puffs[i];
        if (pt.kind !== 'flame') continue;
        const alpha = Math.min(1, pt.heat * 1.25) * bandFade(pt.clip, pt.y);
        if (alpha <= 0.025) continue;

        const speed = Math.hypot(pt.vx, pt.vy);
        // Align flame tongue cleanly along rising velocity vector (tip points in direction of travel)
        const velAngle = speed > 18 ? Math.atan2(pt.vy, pt.vx) + Math.PI / 2 : 0;
        const wobble = Math.sin(tSec * 14 + pt.seed) * 0.1;
        const stretchY = Math.min(1.8, pt.stretchBias + speed * 0.0018);
        const w = pt.radius * 1.55;
        const h = pt.radius * 1.8 * stretchY;

        ctx.save();
        if (pt.clip) clipToBand(ctx, pt.clip);
        ctx.translate(pt.x, pt.y);
        ctx.rotate(velAngle + wobble);
        ctx.globalAlpha = alpha * 0.76;
        ctx.drawImage(atlas.flameDeepBlue[pt.variant], -w * 0.5, -h * 0.62, w, h);

        // Luminous electric cyan inner flame filaments
        if (pt.heat > 0.22) {
          const cyanK = Math.min(1, (pt.heat - 0.22) / 0.78);
          const cw = w * (0.74 + cyanK * 0.14);
          const ch = h * (0.78 + cyanK * 0.14);
          ctx.globalAlpha = cyanK * 0.72;
          ctx.drawImage(atlas.flameCyanBody[1 - pt.variant], -cw * 0.5, -ch * 0.58, cw, ch);
        }
        ctx.restore();
      }
      ctx.restore();

      // ---- PASS 3: Additive Superheated Plasma Core Tongues + Focused Cutting Beam ----
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      // Explosion fireballs: hot billows glow orange-white, dimming to red as the gas cools.
      for (let i = 0; i < puffs.length; i++) {
        const pt = puffs[i];
        if (pt.kind !== 'blast' || pt.heat < 0.04) continue;
        const ds = pt.radius * 2;
        ctx.save();
        if (pt.clip) clipToBand(ctx, pt.clip);
        ctx.translate(pt.x, pt.y);
        ctx.rotate(pt.rot);
        ctx.globalAlpha = Math.min(1, pt.heat * 1.3);
        ctx.drawImage(atlas.fireball[pt.variant], -ds * 0.5, -ds * 0.5, ds, ds);
        if (pt.heat > 0.55) {
          const hk = (pt.heat - 0.55) / 0.45;
          const hs = ds * (0.35 + hk * 0.3);
          ctx.globalAlpha = hk * 0.85;
          ctx.drawImage(atlas.flameWarmCore[pt.variant], -hs * 0.5, -hs * 0.5, hs, hs);
          ctx.globalAlpha = hk * 0.6;
          ctx.drawImage(atlas.flameWhiteHeart, -hs * 0.3, -hs * 0.3, hs * 0.6, hs * 0.6);
        }
        ctx.restore();
      }
      // Blast flash and shockwave ring.
      for (let i = 0; i < blasts.length; i++) {
        const b = blasts[i];
        if (b.clip) {
          if (b.age >= 0.34) continue;
          ctx.save();
          clipToBand(ctx, b.clip);
        }
        if (b.fire && b.age < 0.16) {
          const k = 1 - b.age / 0.16;
          const fr = b.radius * (1.2 + (1 - k) * 0.6);
          const fg = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, fr);
          fg.addColorStop(0, `rgba(255, 250, 225, ${(0.95 * k).toFixed(2)})`);
          fg.addColorStop(0.35, `rgba(255, 180, 80, ${(0.55 * k).toFixed(2)})`);
          fg.addColorStop(1, 'rgba(255, 90, 20, 0)');
          ctx.globalAlpha = 1;
          ctx.fillStyle = fg;
          ctx.fillRect(b.x - fr, b.y - fr, fr * 2, fr * 2);
        }
        if (b.age < 0.34) {
          const k = b.age / 0.34;
          ctx.beginPath();
          ctx.arc(b.x, b.y, b.radius * (0.3 + k * 1.3), 0, Math.PI * 2);
          ctx.strokeStyle = b.fire ? 'rgba(255, 214, 160, 1)' : 'rgba(190, 170, 150, 1)';
          ctx.lineWidth = 2.4 * (1 - k) + 0.4;
          ctx.globalAlpha = (1 - k) * (b.fire ? 0.55 : 0.3);
          ctx.stroke();
        }
        if (b.clip) ctx.restore();
      }
      ctx.globalAlpha = 1;

      for (let i = 0; i < puffs.length; i++) {
        const pt = puffs[i];
        if (pt.kind !== 'flame' || pt.heat < 0.36) continue;
        const hotK = ((pt.heat - 0.36) / 0.64) * bandFade(pt.clip, pt.y);
        const speed = Math.hypot(pt.vx, pt.vy);
        const velAngle = speed > 18 ? Math.atan2(pt.vy, pt.vx) + Math.PI / 2 : 0;
        const stretchY = Math.min(1.65, pt.stretchBias * 0.9 + speed * 0.0016);

        ctx.save();
        if (pt.clip) clipToBand(ctx, pt.clip);
        ctx.translate(pt.x, pt.y);
        ctx.rotate(velAngle);

        // Molten amber-gold core tongue inside the blue plasma flame
        const ww = pt.radius * (0.95 * hotK + 0.3);
        const wh = pt.radius * (1.12 * hotK + 0.35) * stretchY;
        ctx.globalAlpha = hotK * 0.62;
        ctx.drawImage(atlas.flameWarmCore[pt.variant], -ww * 0.5, -wh * 0.54, ww, wh);

        // White-cyan ignition heart right at the hottest flame root
        if (pt.heat > 0.68) {
          const coreK = (pt.heat - 0.68) / 0.32;
          const hw = pt.radius * (0.64 * coreK + 0.2);
          const hh = pt.radius * (0.76 * coreK + 0.24) * stretchY;
          ctx.globalAlpha = coreK * 0.8;
          ctx.drawImage(atlas.flameWhiteHeart, -hw * 0.5, -hh * 0.5, hw, hh);
        }
        ctx.restore();
      }

      // Focused Sweeping Plasma Cutting Beam OR Sleek High-Voltage Chain-Lightning Tazer Laser!
      if (em.active && currentHit) {
        const pulse = 0.9 + Math.sin(tSec * 52) * 0.1;
        if (em.beamMode === 'tazer') {
          // 1. Primary high-voltage Tesla laser arc from Otto's open mandibles -> hit target
          const flickerSeed = Math.floor(now / 36);
          drawLightningBolt(ctx, em.x, em.y, currentHit.x, currentHit.y, 11, 1.15, 0.95, flickerSeed, true);
          drawLightningBolt(ctx, em.x, em.y, currentHit.x, currentHit.y, 7, 0.68, 0.65, flickerSeed + 17, false);

          // Sleek mouth Tesla coil discharge flare
          const mTazer = ctx.createRadialGradient(em.x, em.y, 0.8, em.x, em.y, 17);
          mTazer.addColorStop(0, 'rgba(240, 253, 255, 0.88)');
          mTazer.addColorStop(0.38, 'rgba(0, 229, 255, 0.48)');
          mTazer.addColorStop(0.72, 'rgba(99, 102, 241, 0.2)');
          mTazer.addColorStop(1, 'rgba(79, 70, 229, 0)');
          ctx.globalAlpha = 1;
          ctx.fillStyle = mTazer;
          ctx.beginPath();
          ctx.arc(em.x, em.y, 17, 0, Math.PI * 2);
          ctx.fill();

          // Concentrated electrocution impact flare
          const iTazer = ctx.createRadialGradient(
            currentHit.x,
            currentHit.y,
            0.8,
            currentHit.x,
            currentHit.y,
            23 * pulse
          );
          iTazer.addColorStop(0, 'rgba(255, 255, 255, 0.94)');
          iTazer.addColorStop(0.32, 'rgba(56, 232, 255, 0.56)');
          iTazer.addColorStop(0.68, 'rgba(99, 102, 241, 0.24)');
          iTazer.addColorStop(1, 'rgba(79, 70, 229, 0)');
          ctx.fillStyle = iTazer;
          ctx.beginPath();
          ctx.arc(currentHit.x, currentHit.y, 23 * pulse, 0, Math.PI * 2);
          ctx.fill();

          // 2. CHAIN-LIGHTNING CASCADE jumping from text to nearby text, code lines & dividers!
          for (let ci = 0; ci < currentChain.length; ci++) {
            const cn = currentChain[ci];
            const hopDecay = Math.max(0.42, 1 - cn.hop * 0.14);
            drawLightningBolt(
              ctx,
              cn.fromX,
              cn.fromY,
              cn.toX,
              cn.toY,
              9.5 * hopDecay,
              0.92 * hopDecay,
              hopDecay * 0.92,
              flickerSeed + ci * 13 + 7,
              ci < 2
            );

            // Crawling electric corona dancing across the electrocuted text line / divider!
            const ob = cn.obstacle;
            const crawlL = Math.max(ob.left, cn.toX - 26);
            const crawlR = Math.min(ob.right, cn.toX + 26);
            if (ob.kind === 'text' && crawlR - crawlL > 12) {
              const midY = (ob.top + ob.bottom) * 0.5;
              drawLightningBolt(
                ctx,
                crawlL,
                midY,
                crawlR,
                midY,
                3.8,
                0.56 * hopDecay,
                0.68 * hopDecay,
                flickerSeed + ci * 29,
                false
              );
            }

            // Crisp ionized node flash where lightning jumps into each text line
            const nodeGlow = ctx.createRadialGradient(cn.toX, cn.toY, 0.6, cn.toX, cn.toY, 11 * hopDecay);
            nodeGlow.addColorStop(0, `rgba(240, 253, 255, ${(0.82 * hopDecay).toFixed(2)})`);
            nodeGlow.addColorStop(0.45, `rgba(0, 229, 255, ${(0.38 * hopDecay).toFixed(2)})`);
            nodeGlow.addColorStop(1, 'rgba(99, 102, 241, 0)');
            ctx.globalAlpha = 1;
            ctx.fillStyle = nodeGlow;
            ctx.beginPath();
            ctx.arc(cn.toX, cn.toY, 11 * hopDecay, 0, Math.PI * 2);
            ctx.fill();
          }
        } else {
          const segs = Math.max(6, Math.min(24, Math.floor(currentHit.dist / 16)));
          const perpX = -em.dirY;
          const perpY = em.dirX;

          const strokePlasmaRibbon = (width: number, color: string, alpha: number, amp: number, freq: number) => {
            ctx.beginPath();
            ctx.moveTo(em.x, em.y);
            for (let s = 1; s < segs; s++) {
              const f = s / segs;
              const env = Math.sin(f * Math.PI);
              const wave =
                (Math.sin(f * freq - tSec * 44) * 0.72 + Math.cos(f * freq * 1.9 + tSec * 61) * 0.28) *
                amp *
                env;
              ctx.lineTo(
                em.x + (currentHit!.x - em.x) * f + perpX * wave,
                em.y + (currentHit!.y - em.y) * f + perpY * wave
              );
            }
            ctx.lineTo(currentHit!.x, currentHit!.y);
            ctx.strokeStyle = color;
            ctx.lineWidth = width * pulse;
            ctx.lineCap = 'round';
            ctx.globalAlpha = alpha;
            ctx.stroke();
          };

          strokePlasmaRibbon(5.8, '#006CFF', 0.24, 2.2, 16);
          strokePlasmaRibbon(2.9, '#00E5FF', 0.64, 1.4, 21);
          strokePlasmaRibbon(1.45, '#FF7A29', 0.48, 0.9, 26);
          strokePlasmaRibbon(0.85, '#FFFDF2', 0.96, 0.38, 30);

          // Sleek mouth ignition flare
          const mGlow = ctx.createRadialGradient(em.x, em.y, 0.8, em.x, em.y, 16);
          mGlow.addColorStop(0, 'rgba(255, 254, 240, 0.82)');
          mGlow.addColorStop(0.35, 'rgba(0, 229, 255, 0.4)');
          mGlow.addColorStop(1, 'rgba(0, 100, 255, 0)');
          ctx.globalAlpha = 1;
          ctx.fillStyle = mGlow;
          ctx.beginPath();
          ctx.arc(em.x, em.y, 16, 0, Math.PI * 2);
          ctx.fill();

          // Crisp concentrated plasma impact flare
          const iGlow = ctx.createRadialGradient(
            currentHit.x,
            currentHit.y,
            0.8,
            currentHit.x,
            currentHit.y,
            24 * pulse
          );
          iGlow.addColorStop(0, 'rgba(255, 254, 242, 0.92)');
          iGlow.addColorStop(0.24, 'rgba(255, 138, 56, 0.48)');
          iGlow.addColorStop(0.58, 'rgba(0, 224, 255, 0.28)');
          iGlow.addColorStop(1, 'rgba(0, 75, 255, 0)');
          ctx.fillStyle = iGlow;
          ctx.beginPath();
          ctx.arc(currentHit.x, currentHit.y, 24 * pulse, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();

      // ---- PASS 4: Authentic Live-DOM Cell-Fractured Shards (Real Sliced Text Glyphs & UI Borders!) ----
      for (let i = 0; i < shards.length; i++) {
        const sh = shards[i];
        const p = sh.age / sh.life;
        const fade = p > 0.72 ? (1 - p) / 0.28 : 1;
        if (fade <= 0.02) continue;
        const healDissolve = p > 0.74;

        ctx.save();
        ctx.translate(sh.x, sh.y);
        ctx.rotate(sh.rot);
        ctx.globalAlpha = fade * 0.96;

        ctx.beginPath();
        for (let vi = 0; vi < sh.verts.length; vi++) {
          const v = sh.verts[vi];
          if (vi === 0) ctx.moveTo(v.x, v.y);
          else ctx.lineTo(v.x, v.y);
        }
        ctx.closePath();

        if (healDissolve) {
          // Delicate cyan nanite dematerialization
          ctx.fillStyle = 'rgba(0, 229, 255, 0.18)';
          ctx.fill();
          ctx.strokeStyle = 'rgba(125, 249, 255, 0.85)';
          ctx.lineWidth = 0.75;
          ctx.stroke();
        } else {
          // Base chip matches real panel/UI background
          ctx.fillStyle = sh.bgColor;
          ctx.fill();

          // Clip strictly inside the fractured Voronoi polygon to draw the ACTUAL broken UI content!
          ctx.save();
          ctx.clip();

          if (sh.material === 'text' && sh.glyph) {
            // Render the REAL sliced code/chat character(s) in their exact computed font & syntax color!
            ctx.font = sh.font;
            ctx.fillStyle = sh.textColor;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(sh.glyph, sh.glyphOffsetX, sh.glyphOffsetY);
          } else if (sh.material === 'divider') {
            // Render the ACTUAL crisp 1.5px UI divider seam slicing across the fractured chunk!
            ctx.strokeStyle = sh.borderColor;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            if (sh.isVerticalDivider) {
              ctx.moveTo(0, -10);
              ctx.lineTo(0, 10);
            } else {
              ctx.moveTo(-10, 0);
              ctx.lineTo(10, 0);
            }
            ctx.stroke();
          } else {
            // Subtle chamfer highlight on wall shards
            ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
            ctx.fillRect(-8, -8, 16, 4);
          }

          // Subtle 3D tumbling specular sheen across the fractured facet
          const sheen = Math.max(0, Math.sin(sh.rot * 2)) * 0.14;
          if (sheen > 0.02) {
            ctx.fillStyle = `rgba(226, 244, 255, ${sheen.toFixed(2)})`;
            ctx.fillRect(-10, -10, 20, 20);
          }
          ctx.restore();

          // Delicate 0.65px fractured edge bevel (brief warm cut glint -> subtle dark slate seam; NO chunky orange borders!)
          ctx.strokeStyle =
            sh.heat > 0.35
              ? `rgba(255, 168, 92, ${(sh.heat * 0.62).toFixed(2)})`
              : 'rgba(148, 163, 184, 0.28)';
          ctx.lineWidth = 0.68;
          ctx.stroke();
        }
        ctx.restore();
      }

      // ---- PASS 5: Color-Matched Granular UI Pixel Crumbs + Fine Velocity-Streaked Micro-Sparks ----
      for (let i = 0; i < grains.length; i++) {
        const g = grains[i];
        const p = g.age / g.life;
        const fade = p > 0.68 ? (1 - p) / 0.32 : 1;
        if (fade <= 0.02) continue;

        if (g.kind === 'slag') {
          // Molten droplet: white-orange, cooling to a dark grey bead.
          const cool = Math.min(1, g.age / 1.1);
          const s = g.size;
          ctx.globalAlpha = fade;
          ctx.fillStyle = cool < 0.25 ? '#FFE3A1' : cool < 0.55 ? '#FF8A2A' : cool < 0.85 ? '#9A3A16' : '#3b3633';
          ctx.fillRect(g.x - s * 0.5, g.y - s * 0.5, s, s);
          if (cool < 0.55) {
            ctx.globalCompositeOperation = 'lighter';
            ctx.globalAlpha = fade * (0.55 - cool) * 0.9;
            ctx.fillStyle = '#FF7A1A';
            ctx.fillRect(g.x - s, g.y - s, s * 2, s * 2);
            ctx.globalCompositeOperation = 'source-over';
          }
          ctx.globalAlpha = 1;
        } else if (g.kind === 'ash') {
          ctx.save();
          ctx.translate(g.x, g.y);
          ctx.rotate(g.rot);
          ctx.globalAlpha = fade * 0.85;
          ctx.fillStyle = g.color;
          ctx.fillRect(-g.size * 0.5, -g.size * 0.25, g.size, g.size * 0.5);
          ctx.restore();
        } else if (g.kind === 'pixel' || g.kind === 'dust' || g.kind === 'dirt') {
          ctx.save();
          ctx.translate(g.x, g.y);
          ctx.rotate(g.rot);
          const s = g.size;
          const h = s * 0.5;
          ctx.globalAlpha = fade * (g.kind === 'dust' ? 0.68 : 0.92);
          ctx.fillStyle = p > 0.74 && g.kind !== 'dirt' ? '#5CEEFF' : g.color;
          ctx.fillRect(-h, -h, s, s);
          ctx.restore();
        } else {
          // Fine incandescent velocity-streaked spark (sleek AAA motion blur streak + pinpoint bright head)
          const trailDt = 0.018;
          const tx = g.x - g.vx * trailDt;
          const ty = g.y - g.vy * trailDt;
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(g.x, g.y);
          ctx.strokeStyle = g.kind === 'sparkBlue' ? '#00D9FF' : '#FF7B24';
          ctx.lineWidth = g.size * 1.05;
          ctx.globalAlpha = fade * 0.65;
          ctx.stroke();

          ctx.beginPath();
          ctx.moveTo(tx + (g.x - tx) * 0.45, ty + (g.y - ty) * 0.45);
          ctx.lineTo(g.x, g.y);
          ctx.strokeStyle = g.kind === 'sparkBlue' ? '#E8FDFF' : '#FFF4C2';
          ctx.lineWidth = Math.max(0.6, g.size * 0.54);
          ctx.globalAlpha = fade * 0.94;
          ctx.stroke();
          ctx.restore();
        }
      }

      ctx.restore();
      for (let i = 0; i < activeRips.length; i++) {
        drawRipNeck(ctx, activeRips[i]);
        drawRipWires(activeRips[i], tSec);
      }
      for (let i = 0; i < activeRips.length; i++) drawRipChunk(ctx, activeRips[i], tSec);
    };

    if (hasPendingEmitterWork(emitterRef.current)) {
      rafId = requestAnimationFrame(tick);
    } else {
      scheduleIdlePoll();
    }
    return () => {
      disposed = true;
      cancelActiveFrame();
      if (idleTimer !== null) clearTimeout(idleTimer);
      if (emitterRef.current.wake === wake) emitterRef.current.wake = undefined;
      window.removeEventListener('resize', onResize);
    };
  }, [emitterRef]);

  return (
    <canvas
      ref={canvasRef}
      className="fixed inset-0 pointer-events-none z-[113]"
      aria-hidden="true"
    />
  );
});
