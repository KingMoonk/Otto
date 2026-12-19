/**
 * Terrain rips: a spider's web grips a spot (a single character of text, or a patch of
 * wall / divider / ceiling / ledge "ground"), tension builds as the spider pulls, and once
 * it is high enough the spot tears out as one connected chunk.
 *
 * - The chunk bulges and cracks while straining, then tears free and is dragged by the rope.
 * - The seam it leaves is a cavity (the "dirt" is really gone) that heals back over time.
 * - Ground chunks shed little dirt crumbs while they move; text chunks shed glyph-colored crumbs.
 * - Ground can hide wiring: while the web is taut the ground is tugged up as a mound, its dirt neck
 *   crumbles away, and the buried wires are the last thing holding it, snapping one strand at a time.
 *
 * Pure data + physics (no DOM, no canvas): the spider overlay steps it, the effects canvas draws it.
 */

export type RipSurface = 'text' | 'divider' | 'wall' | 'ceiling' | 'ledge' | 'floor';

export interface RipPoint {
  x: number;
  y: number;
}

export interface RipSpeck {
  x: number;
  y: number;
  r: number;
  color: string;
}

export type RipDebrisKind = 'dirt' | 'pebble' | 'dust' | 'spark' | 'pcb';

export interface RipDebris {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  /** What it is (default dirt): pebbles are heavier, dust becomes a smoke puff, sparks glow. */
  kind?: RipDebrisKind;
}

/** A wire buried in the ground under a rip: holds the mound to the wall until it snaps. */
export interface RipWire {
  /** Buried end, relative to the chunk's origin (stays in the seam). */
  ax: number;
  ay: number;
  /** End held by the chunk, in chunk-local coordinates. */
  bx: number;
  by: number;
  color: string;
  width: number;
  /** Tension at which it snaps (ascending across a chunk's wires; the last one is the tear). */
  snapAt: number;
  snapped: boolean;
  /** Seconds since it snapped (recoil, spark flash). */
  snapAge: number;
}

export interface RipChunk {
  id: number;
  surface: RipSurface;
  /** Where the web grips, at the moment it attached (also the cavity center). */
  originX: number;
  originY: number;
  /** Unit vector pointing INTO the material (away from the open side the spider is on). */
  inwardX: number;
  inwardY: number;
  /** Chunk outline, relative to the grip point, unrotated. */
  verts: RipPoint[];
  /** Cavity outline relative to the origin (slightly larger and rougher than the chunk). */
  cavityVerts: RipPoint[];
  /** Approximate radius of the chunk (px). */
  size: number;
  stage: 'straining' | 'torn' | 'loose' | 'crumbling' | 'gone';
  /** 0..1 how close to tearing. */
  tension: number;
  /** Grip point position (world) and motion. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  spin: number;
  /** True while a rope still holds the grip point. */
  attached: boolean;
  age: number;
  tornAge: number;
  restAge: number;
  crumble: number;
  /** Cavity healing clock (s). The cavity only starts healing once the chunk is torn out. */
  cavityAge: number;
  cavityLife: number;
  /** Colors / content sampled from the real UI. */
  bgColor: string;
  surfaceColor: string;
  soilColors: string[];
  specks: RipSpeck[];
  /** Text chunks: the character(s) and how to draw them, relative to the grip point. */
  glyph?: string;
  font?: string;
  textColor?: string;
  glyphX?: number;
  glyphY?: number;
  /** For text: the exact character box relative to the origin (the cavity hides exactly this). */
  glyphBox?: { left: number; top: number; right: number; bottom: number };
  /** Straining wobble seed. */
  seed: number;
  /** Set once it tore out (a relaxed, never-torn chunk leaves no hole). */
  wasTorn: boolean;
  /** Debris still to shed (keeps the total bounded). */
  debrisLeft: number;
  /** Fractional debris accumulator. */
  debrisAccum: number;
  /** Ground: buried wires (empty for text and for plain dirt). */
  wires: RipWire[];
  /** 0..1 how far the mound has been tugged up (eases toward the tension, so it rises slowly). */
  mound: number;
  /** 0..1 how intact the dirt neck between the mound and the seam still is. */
  neck: number;
  /** Seconds since the last wire snapped (wires go one at a time). */
  sinceSnap: number;
  /** Short jolt after a wire snaps (decays). */
  snapKick: number;
}

export interface RipEnvironment {
  /** Top of the nearest walkable surface under (x, y), or null for none (falls to the floor). */
  surfaceBelow: (x: number, y: number) => number | null;
  floorY: number;
  left: number;
  right: number;
  top: number;
}

const SOIL_PALETTE = ['#2b2320', '#3a2f28', '#4a3b30', '#30343d', '#3f3f46', '#57483b'];
const PEBBLE_PALETTE = ['#57534e', '#6b7280', '#78716c', '#44403c'];
const PCB_PALETTE = ['#14532d', '#166534', '#1e3a2a', '#ca8a04'];
/** Insulated wire colors plus bare copper. */
export const WIRE_PALETTE = ['#dc2626', '#2563eb', '#eab308', '#16a34a', '#c2773a', '#e5e7eb'];

let nextRipId = 1;

function rand(a: number, b: number): number {
  return a + Math.random() * (b - a);
}

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

/** An irregular, roughly convex blob (a "mound") with `n` vertices around (0, 0). */
export function makeMoundPolygon(radius: number, n: number, elongX = 1, elongY = 1): RipPoint[] {
  const verts: RipPoint[] = [];
  const step = (Math.PI * 2) / n;
  for (let i = 0; i < n; i++) {
    const a = i * step + rand(-0.32, 0.32) * step;
    const r = radius * rand(0.72, 1.12);
    verts.push({ x: Math.cos(a) * r * elongX, y: Math.sin(a) * r * elongY });
  }
  return verts;
}

function normalize(x: number, y: number): RipPoint {
  const m = Math.hypot(x, y) || 1;
  return { x: x / m, y: y / m };
}

export interface CreateRipOptions {
  surface: RipSurface;
  x: number;
  y: number;
  /** Direction into the material (normalized here). */
  inwardX: number;
  inwardY: number;
  /** Chunk radius for ground (px). Text uses the glyph box. */
  radius?: number;
  bgColor?: string;
  surfaceColor?: string;
  glyph?: string;
  font?: string;
  textColor?: string;
  /** Exact character box (viewport coords) for text rips. */
  glyphRect?: { left: number; top: number; right: number; bottom: number };
  healSeconds?: number;
  /** Ground only: how many wires are buried in it (0 = plain dirt). */
  wireCount?: number;
}

/**
 * Tensions at which a chunk's wires snap: ascending, spread over the end of the pull, the last
 * one exactly at the tear tension (so the final strand is what lets the mound go).
 */
export function wireSnapThresholds(n: number, first = 0.8, rng: () => number = Math.random): number[] {
  if (n <= 0) return [];
  if (n === 1) return [RIP_TEAR_TENSION];
  const out: number[] = [];
  const stepT = (RIP_TEAR_TENSION - first) / (n - 1);
  for (let i = 0; i < n; i++) {
    const jitter = i === n - 1 ? 0 : (rng() - 0.5) * stepT * 0.5;
    out.push(Math.min(RIP_TEAR_TENSION, first + stepT * i + jitter));
  }
  return out;
}

function smooth01(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** How far the mound wants to be tugged up at a given tension (0..1, slow at first). */
export function moundTarget(tension: number): number {
  return smooth01(0.04, 0.9, tension);
}

/** How intact the dirt neck is at a given tension: it crumbles away before the wires go. */
export function neckIntegrity(tension: number): number {
  return 1 - smooth01(0.6, 0.86, tension);
}

/** Lift of a ground mound (px) for its current mound fraction. */
export function moundLift(chunk: Pick<RipChunk, 'mound' | 'size'>): number {
  return chunk.mound * Math.min(chunk.size * 1.15, 24);
}

export function createRipChunk(o: CreateRipOptions): RipChunk {
  const inward = normalize(o.inwardX, o.inwardY);
  const isText = o.surface === 'text';
  let verts: RipPoint[];
  let cavityVerts: RipPoint[];
  let size: number;
  let glyphX: number | undefined;
  let glyphY: number | undefined;
  let glyphBox: RipChunk['glyphBox'];

  if (isText && o.glyphRect) {
    // Tight ragged plate around the exact character box, grip at (o.x, o.y).
    const r = o.glyphRect;
    const pad = 1.6;
    const l = r.left - pad - o.x;
    const t = r.top - pad - o.y;
    const rr = r.right + pad - o.x;
    const b = r.bottom + pad - o.y;
    const jag = () => rand(-1.1, 1.1);
    verts = [
      { x: l + jag(), y: t + jag() },
      { x: (l + rr) / 2 + jag(), y: t - rand(0, 1.4) },
      { x: rr + jag(), y: t + jag() },
      { x: rr + rand(0, 1.2), y: (t + b) / 2 + jag() },
      { x: rr + jag(), y: b + jag() },
      { x: (l + rr) / 2 + jag(), y: b + rand(0, 1.4) },
      { x: l + jag(), y: b + jag() },
      { x: l - rand(0, 1.2), y: (t + b) / 2 + jag() },
    ];
    cavityVerts = verts.map((v) => ({ x: v.x * 1.06 + jag() * 0.4, y: v.y * 1.06 + jag() * 0.4 }));
    size = Math.max(rr - l, b - t) * 0.5;
    glyphX = (r.left + r.right) / 2 - o.x;
    glyphY = (r.top + r.bottom) / 2 - o.y;
    glyphBox = { left: r.left - o.x, top: r.top - o.y, right: r.right - o.x, bottom: r.bottom - o.y };
  } else {
    // A mound of ground: centered a little INTO the material, elongated along the surface.
    size = Math.max(8, Math.min(30, o.radius ?? 15));
    const n = 11 + Math.floor(Math.random() * 4);
    const along = o.surface === 'divider' || o.surface === 'wall' ? 'y' : 'x';
    // Dividers and the window edge are thin lines (nothing visible behind the outer edge): lens chunk.
    const blob = makeMoundPolygon(size, n, along === 'x' ? 1.25 : 0.85, along === 'x' ? 0.85 : 1.25);
    if (o.surface === 'divider' || o.surface === 'wall') {
      // A divider is thin: the chunk is a lens straddling the divider line.
      const cx = inward.x * size * 0.15;
      const cy = inward.y * size * 0.15;
      verts = blob.map((v) => ({ x: v.x + cx, y: v.y + cy }));
    } else {
      // A mound: flat face along the surface (where the web grips), dome reaching into the material.
      const cx = inward.x * size * 0.55;
      const cy = inward.y * size * 0.55;
      verts = blob.map((v) => {
        const x = v.x + cx;
        const y = v.y + cy;
        const d = x * inward.x + y * inward.y;
        return d < 0 ? { x: x - inward.x * d + rand(-0.6, 0.6), y: y - inward.y * d + rand(-0.6, 0.6) } : { x, y };
      });
    }
    cavityVerts = verts.map((v) => ({ x: v.x * 1.08 + rand(-1.4, 1.4), y: v.y * 1.08 + rand(-1.4, 1.4) }));
  }

  const specks: RipSpeck[] = [];
  if (!isText) {
    const count = Math.round(size * 1.6);
    for (let i = 0; i < count; i++) {
      const v = verts[Math.floor(Math.random() * verts.length)];
      const k = Math.sqrt(Math.random()) * 0.85;
      specks.push({
        x: v.x * k + rand(-1, 1),
        y: v.y * k + rand(-1, 1),
        r: rand(0.5, 1.5),
        color: SOIL_PALETTE[Math.floor(Math.random() * SOIL_PALETTE.length)],
      });
    }
  }

  if (!isText) {
    // Rocks and scraps of circuit board mixed into the dirt.
    const extra = Math.round(size * 0.35);
    for (let i = 0; i < extra; i++) {
      const v = verts[Math.floor(Math.random() * verts.length)];
      const k = Math.sqrt(Math.random()) * 0.7;
      const pcb = Math.random() < 0.35;
      specks.push({
        x: v.x * k,
        y: v.y * k,
        r: pcb ? rand(0.8, 1.3) : rand(1.4, 2.3),
        color: pcb ? pick(PCB_PALETTE) : pick(PEBBLE_PALETTE),
      });
    }
  }

  const wires: RipWire[] = [];
  const nWires = isText ? 0 : Math.max(0, Math.min(6, Math.round(o.wireCount ?? 0)));
  if (nWires > 0) {
    const thresholds = wireSnapThresholds(nWires);
    // Which strand gets which threshold is shuffled, so they don't go left to right.
    for (let i = thresholds.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = thresholds[i];
      thresholds[i] = thresholds[j];
      thresholds[j] = t;
    }
    const tx = -inward.y;
    const ty = inward.x;
    for (let i = 0; i < nWires; i++) {
      // Spread across the seam; buried end deep in the wall, held end low in the mound.
      const s = ((i + 0.5) / nWires - 0.5) * 1.3 * size + rand(-2, 2);
      const depth = size * rand(0.45, 1.0);
      const hold = size * rand(0.2, 0.45);
      wires.push({
        ax: tx * s * 1.1 + inward.x * depth,
        ay: ty * s * 1.1 + inward.y * depth,
        bx: tx * s * 0.6 + inward.x * hold,
        by: ty * s * 0.6 + inward.y * hold,
        color: pick(WIRE_PALETTE),
        width: rand(0.9, 1.6),
        snapAt: thresholds[i],
        snapped: false,
        snapAge: 0,
      });
    }
  }

  const heal = Math.max(1, Math.min(12, o.healSeconds ?? 2.5));
  return {
    id: nextRipId++,
    surface: o.surface,
    originX: o.x,
    originY: o.y,
    inwardX: inward.x,
    inwardY: inward.y,
    verts,
    cavityVerts,
    size,
    stage: 'straining',
    tension: 0,
    x: o.x,
    y: o.y,
    vx: 0,
    vy: 0,
    rot: 0,
    spin: 0,
    attached: true,
    age: 0,
    tornAge: 0,
    restAge: 0,
    crumble: 0,
    cavityAge: 0,
    // Bigger holes take longer to grow back.
    cavityLife: heal * (isText ? 2.2 : 1.6 + size / 18),
    bgColor: o.bgColor || '#0b0f18',
    surfaceColor: o.surfaceColor || (isText ? o.textColor || '#cbd5e1' : '#334155'),
    soilColors: SOIL_PALETTE,
    specks,
    glyph: o.glyph,
    font: o.font,
    textColor: o.textColor,
    glyphX,
    glyphY,
    glyphBox,
    seed: Math.random() * 1000,
    wasTorn: false,
    debrisLeft: isText ? 14 : Math.round(26 + size * 2.2 + (nWires > 0 ? 40 : 0)),
    debrisAccum: 0,
    wires,
    mound: 0,
    neck: 1,
    sinceSnap: 99,
    snapKick: 0,
  };
}

/** Tension needed to tear (as a stretch ratio of the rope, 0..1 scale used by `setRipTension`). */
export const RIP_TEAR_TENSION = 1;

/**
 * While straining: the chunk lifts toward the pull and wobbles. Ground is tugged up slowly as a
 * mound (its dirt neck crumbling away, with crumbs, pebbles and dust trickling off); any buried
 * wires then snap one strand at a time. Returns true when it should tear: tension reached 1 and
 * every wire has snapped.
 *
 * `dt` (s) eases the mound up gradually; without it the mound jumps to its target.
 */
export function strainRip(
  chunk: RipChunk,
  tension: number,
  pullDirX: number,
  pullDirY: number,
  dt = 0,
  emit?: (d: RipDebris) => void
): boolean {
  if (chunk.stage !== 'straining') return false;
  chunk.tension = Math.max(0, Math.min(1, tension));
  const t = chunk.tension;
  const wob = Math.sin(chunk.age * 46 + chunk.seed) * t * 0.8;
  if (chunk.surface === 'text') {
    const lift = t * t * Math.min(5, chunk.size * 0.3);
    chunk.x = chunk.originX + pullDirX * lift + -pullDirY * wob;
    chunk.y = chunk.originY + pullDirY * lift + pullDirX * wob;
    chunk.rot = Math.sin(chunk.age * 31 + chunk.seed) * t * 0.05;
    return t >= RIP_TEAR_TENSION;
  }

  chunk.sinceSnap += dt;
  chunk.snapKick = Math.max(0, chunk.snapKick - dt * 6);
  const prevMound = chunk.mound;
  const target = moundTarget(t);
  // Granular: the mound creeps toward where the tension wants it instead of jumping (given time).
  chunk.mound = dt > 0 ? prevMound + (target - prevMound) * Math.min(1, dt * 2.6) : target;
  const prevNeck = chunk.neck;
  chunk.neck = neckIntegrity(t);

  // Up out of the surface, leaning toward the pull.
  const pd = normalize(pullDirX, pullDirY);
  const ld = normalize(-chunk.inwardX * 0.65 + pd.x * 0.35, -chunk.inwardY * 0.65 + pd.y * 0.35);
  const lift = moundLift(chunk) + chunk.snapKick * 3;
  const shake = wob * (1 + chunk.snapKick * 2);
  chunk.x = chunk.originX + ld.x * lift - ld.y * shake;
  chunk.y = chunk.originY + ld.y * lift + ld.x * shake;
  chunk.rot = Math.sin(chunk.age * 31 + chunk.seed) * t * 0.06 + (pd.x * ld.y - pd.y * ld.x) * chunk.mound * 0.12;

  if (emit && dt > 0) {
    // Crumbs trickle off the rising mound; faster while it moves and while the neck breaks up.
    const rise = Math.max(0, chunk.mound - prevMound) / dt;
    const crumble = Math.max(0, prevNeck - chunk.neck) / dt;
    const rate = (t > 0.1 ? 4 : 0) + rise * 40 + crumble * 70;
    chunk.debrisAccum += rate * dt;
    while (chunk.debrisAccum >= 1 && chunk.debrisLeft > 0) {
      chunk.debrisAccum -= 1;
      chunk.debrisLeft--;
      emit(moundCrumb(chunk, ld));
    }
  }

  // Wires: the next strand goes once the tension passes its threshold, at most one at a time.
  let held = 0;
  let next: RipWire | null = null;
  for (let i = 0; i < chunk.wires.length; i++) {
    const w = chunk.wires[i];
    if (w.snapped) {
      w.snapAge += dt;
      continue;
    }
    held++;
    if (w.snapAt <= t && (!next || w.snapAt < next.snapAt)) next = w;
  }
  if (next && chunk.sinceSnap >= WIRE_SNAP_GAP_S) {
    snapWire(chunk, next, emit);
    held--;
  }
  return t >= RIP_TEAR_TENSION && held === 0;
}

/** Minimum time between two wires snapping (they go strand by strand, never all at once). */
export const WIRE_SNAP_GAP_S = 0.14;

/** A crumb falling off the flank of a rising mound. */
function moundCrumb(chunk: RipChunk, ld: RipPoint): RipDebris {
  const side = Math.random() < 0.5 ? -1 : 1;
  const tx = -ld.y * side;
  const ty = ld.x * side;
  const along = Math.random() * moundLift(chunk);
  const roll = Math.random();
  const kind: RipDebrisKind = roll < 0.62 ? 'dirt' : roll < 0.78 ? 'pebble' : roll < 0.94 ? 'dust' : 'pcb';
  return {
    x: chunk.originX + ld.x * along + tx * chunk.size * rand(0.5, 1.0),
    y: chunk.originY + ld.y * along + ty * chunk.size * rand(0.5, 1.0),
    vx: tx * rand(8, 40),
    vy: ty * rand(8, 40) + rand(-10, 20),
    size: kind === 'pebble' ? rand(1.8, 3) : kind === 'dust' ? rand(4, 7) : rand(0.8, 1.8),
    color:
      kind === 'pebble'
        ? pick(PEBBLE_PALETTE)
        : kind === 'pcb'
          ? pick(PCB_PALETTE)
          : kind === 'dust'
            ? '#57534e'
            : pick(chunk.soilColors),
    kind,
  };
}

/** Snap one wire: a spray of sparks and a fleck of copper where it parted. */
function snapWire(chunk: RipChunk, w: RipWire, emit?: (d: RipDebris) => void): void {
  w.snapped = true;
  w.snapAge = 0;
  chunk.sinceSnap = 0;
  chunk.snapKick = 1;
  if (!emit) return;
  const b = chunkToWorld(chunk, { x: w.bx, y: w.by });
  const mx = (chunk.originX + w.ax + b.x) / 2;
  const my = (chunk.originY + w.ay + b.y) / 2;
  for (let i = 0; i < 9; i++) {
    const ang = Math.random() * Math.PI * 2;
    const sp = rand(70, 220);
    emit({
      x: mx,
      y: my,
      vx: Math.cos(ang) * sp,
      vy: Math.sin(ang) * sp - 40,
      size: rand(0.9, 1.6),
      color: i % 3 === 0 ? '#7DF9FF' : '#FFC26B',
      kind: 'spark',
    });
  }
  emit({ x: mx, y: my, vx: rand(-40, 40), vy: rand(-80, -20), size: 1.2, color: '#c2773a', kind: 'pcb' });
}

/** Wires still holding a chunk to its seam. */
export function wiresHolding(chunk: RipChunk): number {
  let n = 0;
  for (let i = 0; i < chunk.wires.length; i++) if (!chunk.wires[i].snapped) n++;
  return n;
}

/** Let go while still straining: the chunk settles back into place (nothing tears). */
export function relaxRip(chunk: RipChunk): void {
  if (chunk.stage === 'straining') chunk.stage = 'gone';
}

/** Tear the chunk out along the pull direction. Emits a burst of seam debris. */
export function tearRip(
  chunk: RipChunk,
  pullDirX: number,
  pullDirY: number,
  speed: number,
  emit: (d: RipDebris) => void
): void {
  if (chunk.stage !== 'straining') return;
  const pd = normalize(pullDirX, pullDirY);
  // Anything still holding goes at once (an instant rip, e.g. an anchor torn out by a fall).
  for (let i = 0; i < chunk.wires.length; i++) if (!chunk.wires[i].snapped) snapWire(chunk, chunk.wires[i], emit);
  chunk.neck = 0;
  chunk.stage = 'torn';
  chunk.wasTorn = true;
  chunk.tension = 1;
  chunk.vx = pd.x * speed;
  chunk.vy = pd.y * speed - 40;
  chunk.spin = rand(-4, 4) + pd.x * 2.5;
  // Burst of crumbs breaking off along the seam.
  const n = chunk.surface === 'text' ? 8 : 16;
  for (let i = 0; i < n && chunk.debrisLeft > 0; i++) {
    const v = chunk.cavityVerts[Math.floor(Math.random() * chunk.cavityVerts.length)];
    const a = Math.atan2(pd.y, pd.x) + rand(-1.2, 1.2);
    const s = rand(40, 150);
    // Ground breaks away as dirt with the odd pebble and a puff of dust.
    const roll = chunk.surface === 'text' ? 0 : Math.random();
    const kind: RipDebrisKind = roll < 0.7 ? 'dirt' : roll < 0.85 ? 'pebble' : 'dust';
    emit({
      x: chunk.originX + v.x,
      y: chunk.originY + v.y,
      vx: Math.cos(a) * s,
      vy: Math.sin(a) * s - rand(10, 60),
      size: kind === 'pebble' ? rand(1.8, 3.2) : kind === 'dust' ? rand(5, 9) : rand(1, 2.4),
      color: kind === 'pebble' ? pick(PEBBLE_PALETTE) : kind === 'dust' ? '#57534e' : debrisColor(chunk),
      kind,
    });
    chunk.debrisLeft--;
  }
}

function debrisColor(chunk: RipChunk): string {
  if (chunk.surface === 'text') return Math.random() < 0.6 ? chunk.textColor || '#cbd5e1' : chunk.bgColor;
  return Math.random() < 0.18 ? chunk.surfaceColor : chunk.soilColors[Math.floor(Math.random() * chunk.soilColors.length)];
}

/** World position of a chunk-local point. */
export function chunkToWorld(chunk: RipChunk, p: RipPoint): RipPoint {
  const c = Math.cos(chunk.rot);
  const s = Math.sin(chunk.rot);
  return { x: chunk.x + p.x * c - p.y * s, y: chunk.y + p.x * s + p.y * c };
}

/** Lowest point of the chunk's outline (world y) — used for ground contact. */
function lowestPoint(chunk: RipChunk): RipPoint {
  let best = chunkToWorld(chunk, chunk.verts[0]);
  for (let i = 1; i < chunk.verts.length; i++) {
    const w = chunkToWorld(chunk, chunk.verts[i]);
    if (w.y > best.y) best = w;
  }
  return best;
}

/** A rope holding a torn chunk: fixed to (x, y) with length `len` (one-sided, like real silk). */
export interface RipRope {
  x: number;
  y: number;
  len: number;
}

/**
 * Advance a chunk one step. With a `rope`, the chunk swings / drags behind the rope's other end;
 * without one it flies, lands, lies still for a moment and crumbles away.
 */
export function stepRipChunk(
  chunk: RipChunk,
  dt: number,
  env: RipEnvironment,
  rope: RipRope | null,
  emit: (d: RipDebris) => void
): void {
  chunk.age += dt;
  if (chunk.wasTorn) {
    chunk.cavityAge += dt;
    for (let i = 0; i < chunk.wires.length; i++) chunk.wires[i].snapAge += dt;
  }
  if (chunk.stage === 'gone' || chunk.stage === 'straining') return;

  const prevX = chunk.x;
  const prevY = chunk.y;

  if (chunk.stage === 'crumbling') {
    chunk.crumble += dt / 0.9;
    shed(chunk, dt, 40, emit);
    if (chunk.crumble >= 1) chunk.stage = 'gone';
    return;
  }

  chunk.tornAge += dt;
  chunk.attached = Boolean(rope);
  chunk.vy += 1100 * dt;
  chunk.vx *= Math.pow(0.995, dt * 60);
  if (rope) {
    // Taut rope: pull the grip point back onto the rope's reach and kill outward speed.
    const dx = chunk.x - rope.x;
    const dy = chunk.y - rope.y;
    const d = Math.hypot(dx, dy) || 1;
    if (d > rope.len) {
      const nx = dx / d;
      const ny = dy / d;
      const over = d - rope.len;
      chunk.vx -= nx * over * 90 * dt;
      chunk.vy -= ny * over * 90 * dt;
      const radial = chunk.vx * nx + chunk.vy * ny;
      if (radial > 0) {
        chunk.vx -= nx * radial * 0.6;
        chunk.vy -= ny * radial * 0.6;
      }
    }
  }
  chunk.x += chunk.vx * dt;
  chunk.y += chunk.vy * dt;
  chunk.rot += chunk.spin * dt;
  chunk.spin *= Math.pow(0.985, dt * 60);

  // Walls / ceiling of the play area.
  if (chunk.x < env.left + 4) {
    chunk.x = env.left + 4;
    chunk.vx = Math.abs(chunk.vx) * 0.4;
  } else if (chunk.x > env.right - 4) {
    chunk.x = env.right - 4;
    chunk.vx = -Math.abs(chunk.vx) * 0.4;
  }
  if (chunk.y < env.top + 2) {
    chunk.y = env.top + 2;
    chunk.vy = Math.abs(chunk.vy) * 0.3;
  }

  // Ground contact on the chunk's lowest point.
  const low = lowestPoint(chunk);
  const below = env.surfaceBelow(low.x, low.y - Math.max(4, chunk.vy * dt + 2));
  const groundY = below ?? env.floorY;
  let grounded = false;
  if (low.y >= groundY && chunk.vy >= 0) {
    chunk.y -= low.y - groundY;
    grounded = true;
    if (chunk.vy > 160) {
      chunk.vy = -chunk.vy * 0.22;
      chunk.spin = -chunk.spin * 0.5 + chunk.vx * 0.01;
      // Impact knocks a handful of crumbs off.
      for (let i = 0; i < 5 && chunk.debrisLeft > 0; i++) {
        emit({ x: low.x + rand(-4, 4), y: groundY - 1, vx: rand(-90, 90), vy: rand(-140, -40), size: rand(0.9, 2), color: debrisColor(chunk) });
        chunk.debrisLeft--;
      }
    } else {
      chunk.vy = 0;
      chunk.vx *= Math.pow(rope ? 0.9 : 0.8, dt * 60);
      chunk.spin *= Math.pow(0.8, dt * 60);
      // Rock back toward lying flat.
      chunk.rot += (Math.round(chunk.rot / (Math.PI / 2)) * (Math.PI / 2) - chunk.rot) * Math.min(1, dt * 3);
    }
  }

  // Crumbs fall off while it moves (more when dragged along the ground).
  const speed = Math.hypot(chunk.x - prevX, chunk.y - prevY) / Math.max(dt, 1e-4);
  const rate = (chunk.surface === 'text' ? 3 : 8) + speed * (grounded ? 0.12 : 0.05);
  shed(chunk, dt, rate, emit);

  if (!rope) {
    chunk.stage = 'loose';
    if (grounded && speed < 12) chunk.restAge += dt;
    else chunk.restAge = 0;
    // Lies still for a moment, then crumbles away (or simply after a while).
    if (chunk.restAge > 1.1 || chunk.tornAge > 7) chunk.stage = 'crumbling';
  }
}

function shed(chunk: RipChunk, dt: number, rate: number, emit: (d: RipDebris) => void): void {
  if (chunk.debrisLeft <= 0) return;
  chunk.debrisAccum += rate * dt;
  while (chunk.debrisAccum >= 1 && chunk.debrisLeft > 0) {
    chunk.debrisAccum -= 1;
    chunk.debrisLeft--;
    // Crumbs come off the lower edge and fall.
    const v = chunk.verts[Math.floor(Math.random() * chunk.verts.length)];
    const w = chunkToWorld(chunk, v);
    const low = lowestPoint(chunk);
    const x = w.x * 0.6 + low.x * 0.4;
    const y = Math.max(w.y, low.y - 2);
    emit({
      x,
      y,
      vx: chunk.vx * 0.5 + rand(-25, 25),
      vy: Math.max(chunk.vy * 0.4, 0) + rand(5, 40),
      size: rand(0.8, 2.1),
      color: debrisColor(chunk),
    });
  }
}

/** 0..1 how far the cavity has healed (0 = fresh hole). */
export function cavityHealFrac(chunk: RipChunk): number {
  if (!chunk.wasTorn) return 0;
  const start = 0.35;
  const p = chunk.cavityAge / chunk.cavityLife;
  return p <= start ? 0 : Math.min(1, (p - start) / (1 - start));
}

/** True when the chunk is gone and its cavity healed, so it can be dropped. */
export function ripFinished(chunk: RipChunk): boolean {
  return chunk.stage === 'gone' && (!chunk.wasTorn || chunk.cavityAge >= chunk.cavityLife);
}

/**
 * Tension of a rope from 0 (slack) to 1 (tears), from its current length vs rest length.
 * `give` is the stretch ratio at which it tears (e.g. 0.35 = 35% over rest length).
 */
export function ropeTension(len: number, restLen: number, give: number): number {
  if (restLen <= 0) return 0;
  return Math.max(0, Math.min(1, (len / restLen - 1) / give));
}
