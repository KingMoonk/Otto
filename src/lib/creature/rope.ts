/** Points held together at fixed distances, for bodies without bones. */
import { len, mad, mix, mul, sub, type V3, withY } from "./math"

export class Rope {
  readonly p: V3[]
  /** Where each point was one step ago. */
  readonly q: V3[]

  constructor(
    readonly n: number,
    readonly seg: number,
    root: V3,
    dir: V3,
  ) {
    this.p = Array.from({ length: n + 1 }, (_, i) => mad(root, dir, i * seg))
    this.q = [...this.p]
  }

  shift(by: V3) {
    for (const list of [this.p, this.q]) for (let i = 0; i < list.length; i++) list[i] = mad(list[i], by, 1)
  }

  velocity(i: number, dt: number) {
    return mul(sub(this.p[i], this.q[i]), 1 / dt)
  }

  /** Moves every point along by its own momentum plus whatever pushes it. */
  drive(dt: number, drag: number, force: (i: number) => V3) {
    const keep = Math.exp(-drag * dt)
    for (let i = 0; i <= this.n; i++) {
      const now = this.p[i]
      this.p[i] = mad(mad(now, sub(now, this.q[i]), keep), force(i), dt * dt)
      this.q[i] = now
    }
  }

  /** Brings the points back to their distances. Pinned points do not give way. */
  settle(rounds: number, pins: ReadonlyMap<number, V3>, floor?: (i: number) => number) {
    const { p, seg } = this
    for (let k = 0; k < rounds; k++) {
      for (const [i, at] of pins) p[i] = at
      for (let i = 0; i < this.n; i++) {
        const d = sub(p[i + 1], p[i])
        const l = Math.max(1e-4, len(d))
        const fix = mul(d, (l - seg) / l)
        const [a, b] = [pins.has(i), pins.has(i + 1)]
        if (!a) p[i] = mad(p[i], fix, b ? 1 : 0.5)
        if (!b) p[i + 1] = mad(p[i + 1], fix, a ? -1 : -0.5)
      }
      if (floor) {
        for (let i = 0; i <= this.n; i++) {
          const low = floor(i)
          if (p[i][1] >= low) continue
          // Lying down also means rubbing along the ground.
          p[i] = withY(mix(p[i], this.q[i], 0.12), low)
        }
      }
    }
  }
}
