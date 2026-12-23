/** Turns a posed body into the soft shapes the renderer draws. */
import { add, clamp, cross, dot, type Frame, mad, mul, norm, sub, type V3 } from "./math"

export const MAX_PARTS = 128
export const MAX_COATS = 14
const PART = 24
const COAT = 24

/** You look slightly down at the animal… */
const TILT = 0.2
const [COS, SIN] = [Math.cos(TILT), Math.sin(TILT)]
/** A direction from the world to the screen: x right, y up on the screen, z towards you. */
export const view = (p: V3): V3 => [p[0], p[1] * COS - p[2] * SIN, p[1] * SIN + p[2] * COS]

/**
 * …but the ledge it walks on is a line. So the tilt only sets in above the
 * ground: every foot, near or far, is drawn standing exactly on the edge.
 * Heights are measured from the ground.
 */
export const place = (p: V3): V3 => {
  const lean = clamp((p[1] - 2) / 8)
  return [p[0], p[1] - p[2] * SIN * lean, p[1] * SIN + p[2] * COS]
}

export const PATTERNS = ["none", "stripes", "spots", "scales", "bands", "feathers", "mottle", "rosettes"] as const
export type Pattern = (typeof PATTERNS)[number]

export const RELIEFS = ["smooth", "fur", "feathers", "scales", "skin"] as const
export type Relief = (typeof RELIEFS)[number]

/** Fur, scales or skin. Colours are hex. */
export interface Coat {
  base: string
  /** Darker along the back. */
  back?: string
  backing?: number
  /** Lighter underneath. */
  belly?: string
  bellying?: number
  mark?: string
  pattern?: Pattern
  /** Marks per unit of length, and how strongly they show. */
  size?: number
  marking?: number
  /** Length of the fur in px, 0 for bare skin. */
  fur?: number
  gloss?: number
  /** What the surface feels like. Worked out from the rest when left out. */
  relief?: Relief
  /** Hairs, feathers or scales per unit of length, and how deep they are. */
  grain?: number
  depth?: number
  /** How sharply the belly colour begins, 0 soft … 1 a clean line. */
  crisp?: number
  /** Shines by itself. */
  glow?: number
}

export interface Shape {
  /** How softly it melts into its neighbours. */
  k?: number
  /** Flattened along this direction to this share of its thickness. */
  thin?: readonly [V3, number]
  /** Which way is the back of the animal, for shading back and belly. */
  up?: V3
  /** Position along the body at both ends, so that patterns run on from part to part. */
  u?: readonly [number, number]
}

export interface Eye {
  p: V3
  r: number
  frame: Frame
  /** Turn of the eyeball: yaw towards the outside, and pitch. */
  look: readonly [number, number]
  /** 1 open, 0 shut. */
  open: number
  iris: string
  /** Size of the iris and of the pupil, as a share of the eye. */
  ring: number
  pupil: number
  /** 1 round, less is a slit; negative lies sideways. */
  slit: number
  white: string
  lid: string
}

/** sRGB hex to linear light. */
export function linear(hex: string): V3 {
  const n = Number.parseInt(hex.slice(1), 16)
  return [n >> 16, (n >> 8) & 255, n & 255].map((c) => (c / 255) ** 2.2) as unknown as V3
}

const KIND = { solid: 0, sheet: 1, paint: 2 }

export class Model {
  readonly parts = new Float32Array(MAX_PARTS * PART)
  readonly coats = new Float32Array(MAX_COATS * COAT)
  readonly eyes = new Float32Array(2 * 20)
  n = 0
  eyeCount = 0
  /** Everything is drawn relative to this point on the ground. */
  origin: V3 = [0, 0, 0]
  min: [number, number] = [0, 0]
  max: [number, number] = [0, 0]

  constructor(coats: readonly Coat[]) {
    for (const [i, c] of coats.entries()) {
      const o = i * COAT
      this.coats.set([...linear(c.base), c.gloss ?? 0.1], o)
      this.coats.set([...linear(c.back ?? c.base), c.back ? (c.backing ?? 1) : 0], o + 4)
      this.coats.set([...linear(c.belly ?? c.base), c.belly ? (c.bellying ?? 1) : 0], o + 8)
      this.coats.set([...linear(c.mark ?? c.base), c.glow ?? 0], o + 12)
      this.coats.set([PATTERNS.indexOf(c.pattern ?? "none"), c.size ?? 0.3, c.marking ?? 1, c.fur ?? 0], o + 16)
      const relief = c.relief ?? (c.fur ? "fur" : c.pattern === "scales" ? "scales" : (c.gloss ?? 0.1) > 0.55 ? "smooth" : "skin")
      const grain = { smooth: 1, fur: 1, feathers: 0.8, scales: 0.9, skin: 1.3 }[relief]
      this.coats.set([RELIEFS.indexOf(relief), c.grain ?? grain, c.depth ?? 1, c.crisp ?? 0], o + 20)
    }
  }

  /** Changes how brightly a coat shines, for fire in the belly and the like. */
  glow(coat: number, v: number) {
    this.coats[coat * COAT + 15] = v
  }
  /** Recolours a coat, for animals that can. */
  tint(coat: number, base: V3, back: V3) {
    this.coats.set(base, coat * COAT)
    this.coats.set(back, coat * COAT + 4)
  }

  begin(origin: V3) {
    this.n = this.eyeCount = 0
    this.origin = origin
    this.min = [1e9, 1e9]
    this.max = [-1e9, -1e9]
  }

  private grow(p: V3, r: number) {
    for (const i of [0, 1] as const) {
      this.min[i] = Math.min(this.min[i], p[i] - r)
      this.max[i] = Math.max(this.max[i], p[i] + r)
    }
  }

  private put(kind: number, a: V3, ra: number, b: V3, rb: number, coat: number, o: Shape, extra?: V3) {
    if (this.n >= MAX_PARTS) return
    const at = this.n++ * PART
    const A = place(sub(a, this.origin))
    let B = place(sub(b, this.origin))
    // A shape needs some length to have a direction.
    if (Math.abs(A[0] - B[0]) + Math.abs(A[1] - B[1]) + Math.abs(A[2] - B[2]) < 0.02) B = [B[0] + 0.02, B[1], B[2]]
    const N = o.thin ? view(o.thin[0]) : ([0, 0, 1] as V3)
    const squash = o.thin ? 1 / o.thin[1] - 1 : 0
    const up = o.up ? view(o.up) : ([0, 0, 0] as V3)
    const [u0, u1] = o.u ?? [0, 0]
    const ba = sub(B, A)
    const q = mad(ba, N, dot(ba, N) * squash)
    this.parts.set([...A, ra, ...B, rb, ...N, squash, o.k ?? 0, coat, kind, u0, ...up, u1], at)
    if (extra) this.parts.set([...place(sub(extra, this.origin)), 0], at + 20)
    else this.parts.set([...q, 1 / Math.max(1e-6, dot(q, q))], at + 20)
    if (kind === KIND.paint) return
    this.grow(A, ra)
    this.grow(B, rb)
    if (extra) this.grow(place(sub(extra, this.origin)), ra)
  }

  /** A rounded cone from one ball to another. */
  cone(a: V3, ra: number, b: V3, rb: number, coat: number, o: Shape = {}) {
    this.put(KIND.solid, a, ra, b, rb, coat, o)
  }
  ball(p: V3, r: number, coat: number, o: Shape = {}) {
    this.put(KIND.solid, p, r, p, r, coat, o)
  }
  /** Colours the skin inside the shape without adding anything. `k` softens its edge. */
  paint(a: V3, ra: number, b: V3, rb: number, coat: number, o: Shape = {}) {
    this.put(KIND.paint, a, ra, b, rb, coat, o)
  }
  /** A thin sheet between three points, for wings and fins. */
  sheet(a: V3, b: V3, c: V3, thick: number, coat: number, o: Shape = {}) {
    this.put(KIND.sheet, a, thick, b, thick, coat, o, c)
  }
  /** A row of cones through a list of points. */
  tube(points: readonly V3[], r: (t: number) => number, coat: number | ((t: number) => number), o: Shape & { from?: number; to?: number; soft?: (t: number) => number } = {}) {
    const n = points.length - 1
    let up = o.up
    let far = o.from ?? 0
    for (let i = 0; i < n; i++) {
      const [a, b] = [points[i], points[i + 1]]
      const [t0, t1] = [i / n, (i + 1) / n]
      const d = sub(b, a)
      const step = Math.sqrt(dot(d, d))
      const way = norm(d)
      if (up) up = norm(mad(up, way, -dot(up, way)), up)
      const u: [number, number] = [far, far + step]
      far += step
      this.cone(a, r(t0), b, r(t1), typeof coat === "number" ? coat : coat((t0 + t1) / 2), { ...o, up, u, k: o.soft?.(t0) ?? o.k })
    }
  }

  eye(e: Eye) {
    if (this.eyeCount >= 2) return
    const at = this.eyeCount++ * 20
    const { f, u, r } = e.frame
    const [yaw, pitch] = e.look
    const cp = Math.cos(pitch)
    const gaze = norm(add(add(mul(f, Math.cos(yaw) * cp), mul(r, Math.sin(yaw) * cp)), mul(u, Math.sin(pitch))))
    const p = place(sub(e.p, this.origin))
    const top = view(norm(sub(u, mul(gaze, dot(u, gaze) * 0))))
    this.eyes.set([...p, e.r, ...view(gaze), clamp(e.open), ...top, e.slit, ...linear(e.iris), e.ring, ...linear(e.lid), e.pupil], at)
    this.whites[this.eyeCount - 1] = linear(e.white)
    this.grow(p, e.r)
  }
  readonly whites: V3[] = [
    [1, 1, 1],
    [1, 1, 1],
  ]
}

/** Points along the smooth curve that leaves `a` along `ta` and reaches `b` along `tb`. */
export function curve(a: V3, ta: V3, b: V3, tb: V3, steps: readonly number[]): V3[] {
  return steps.map((t) => {
    if (t < 0) return mad(a, ta, t)
    if (t > 1) return mad(b, tb, t - 1)
    const [t2, t3] = [t * t, t * t * t]
    const [h0, h1, h2, h3] = [2 * t3 - 3 * t2 + 1, t3 - 2 * t2 + t, -2 * t3 + 3 * t2, t3 - t2]
    return add(add(mul(a, h0), mul(ta, h1)), add(mul(b, h2), mul(tb, h3)))
  })
}

export const sideOf = (f: V3, u: V3) => norm(cross(f, u))
