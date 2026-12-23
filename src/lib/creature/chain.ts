/** Tails, ears, tongues: segments with muscle, weight and inertia. */
import { cross, dot, lerp, mad, mix, mul, norm, spin, sub, TAU, type V3 } from "./math"

export interface ChainSpec {
  /** Number of segments and their combined length. */
  n: number
  len: number
  /** How firmly muscles hold the shape at the root and at the tip, in Hz. */
  hz: readonly [number, number]
  /** Air resistance: higher settles sooner. */
  drag: number
  gravity: number
  /** How much it remembers its own shape, rather than just following the segment before. */
  memory?: number
  /** How well muscles stop it from swinging on, 0 loose … 1 firm. */
  zeta?: number
}

export interface ChainPose {
  root: V3
  /** Which way the first segment leaves the body, and which way is up there. */
  dir: V3
  up: V3
  /** Bend per segment towards `up` and to the side, by position 0…1 along the chain. */
  curl: (t: number) => number
  sway: (t: number) => number
  /** Lowest height for the middle of the chain at that position. */
  floor?: (t: number) => number
}

export class Chain {
  readonly p: V3[]
  private readonly q: V3[]
  /** Where each point was meant to be last step. */
  private readonly g: V3[]
  readonly seg: number

  constructor(
    readonly spec: ChainSpec,
    root: V3,
    dir: V3,
  ) {
    this.seg = spec.len / spec.n
    this.p = Array.from({ length: spec.n + 1 }, (_, i) => mad(root, dir, i * this.seg))
    this.q = [...this.p]
    this.g = [...this.p]
  }

  /** Puts the chain somewhere else without it noticing. */
  shift(by: V3) {
    for (const list of [this.p, this.q, this.g]) for (let i = 0; i < list.length; i++) list[i] = mad(list[i], by, 1)
  }

  step(dt: number, o: ChainPose) {
    const { n, hz, drag, gravity } = this.spec
    this.p[0] = this.q[0] = o.root
    let d = o.dir
    let u = o.up
    // The shape the muscles have in mind, laid out from the root.
    let idea = o.root
    let ideaD = o.dir
    let ideaU = o.up
    const keep = Math.exp(-drag * dt)
    const { memory = 0.7, zeta = 0.42 } = this.spec
    const bend = (d: V3, u: V3, t: number) => spin(spin(d, norm(cross(d, u)), o.curl(t)), u, o.sway(t))
    for (let i = 1; i <= n; i++) {
      const t = i / n
      const from = this.p[i - 1]
      const rest = bend(d, u, t)
      ideaD = bend(ideaD, ideaU, t)
      ideaU = norm(mad(ideaU, ideaD, -dot(ideaU, ideaD)), ideaU)
      idea = mad(idea, ideaD, this.seg)
      const w = TAU * lerp(hz[0], hz[1], t)
      const now = this.p[i]
      const v = mul(sub(now, this.q[i]), keep / dt)
      const goal = mix(mad(from, rest, this.seg), idea, memory * (1 - t * 0.5))
      // Pulled towards the goal, and slowed down compared to how the goal itself is moving.
      const drift = sub(mul(sub(goal, this.g[i]), 1 / dt), v)
      this.g[i] = goal
      const pull = mad(mul(sub(goal, now), w * w), drift, 2 * zeta * w * (1 - t * 0.35))
      let next = mad(now, mad(v, [pull[0], pull[1] - gravity, pull[2]], dt), dt)
      const low = o.floor?.(t)
      if (low !== undefined && next[1] < low) {
        // Lying on the ground also means rubbing along it.
        next = [lerp(next[0], now[0], 0.12), low, lerp(next[2], now[2], 0.12)]
      }
      const way = norm(sub(next, from), rest)
      this.q[i] = now
      this.p[i] = mad(from, way, this.seg)
      d = way
      u = norm(mad(u, way, -dot(u, way)), u)
    }
  }
}
