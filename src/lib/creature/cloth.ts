/** A parachute: a sheet of points that only knows its own size, the air, and the lines it hangs on. */
import type { Body } from "./body"
import { add, clamp, cross, dot, drift, ease, len, mad, mix, mul, norm, sub, type V3 } from "./math"

const NX = 11
const NZ = 6
const at = (i: number, k: number) => k * NX + i

export class Chute {
  readonly p: V3[]
  private readonly q: V3[]
  private readonly ties: { a: number; b: number; l: number; k: number }[] = []
  /** Points with a line to the animal. */
  readonly lines: number[] = []
  readonly wide: number
  private readonly deep: number
  private readonly line: number
  /** 0 a bundle, 1 full of air. */
  open = 0
  age = 0
  /** Seconds since touching down. */
  over = -1
  hook: V3

  constructor(
    body: Body,
    private readonly seed = 1,
  ) {
    const size = clamp(body.size.tall * 1.5 + body.size.half * 0.5, 38, 54)
    this.wide = size
    this.deep = size * 0.62
    this.line = size * 0.85
    this.hook = Chute.hookOf(body)
    // It comes out of the bag crumpled, right above the shoulders.
    this.p = Array.from({ length: NX * NZ }, (_, n) => {
      const [i, k] = [n % NX, Math.floor(n / NX)]
      const [u, w] = [i / (NX - 1) - 0.5, k / (NZ - 1) - 0.5]
      return add(this.hook, [u * size * 0.22 + drift(n * 3.1, 1), 4 + (0.5 - Math.abs(u)) * 5 + drift(n * 1.7, 2), w * size * 0.2])
    })
    const v = body.v
    this.q = this.p.map((x) => mad(x, v, -1 / 120))
    const [dx, dz] = [size / (NX - 1), this.deep / (NZ - 1)]
    const tie = (a: number, b: number, l: number, k: number) => this.ties.push({ a, b, l, k })
    for (let k = 0; k < NZ; k++) {
      for (let i = 0; i < NX; i++) {
        if (i < NX - 1) tie(at(i, k), at(i + 1, k), dx, 1)
        if (k < NZ - 1) tie(at(i, k), at(i, k + 1), dz, 1)
        if (i < NX - 1 && k < NZ - 1) {
          tie(at(i, k), at(i + 1, k + 1), Math.hypot(dx, dz), 0.4)
          tie(at(i + 1, k), at(i, k + 1), Math.hypot(dx, dz), 0.4)
        }
        // Cloth does not like sharp folds.
        if (i < NX - 2) tie(at(i, k), at(i + 2, k), dx * 2, 0.12)
        if (k < NZ - 2) tie(at(i, k), at(i, k + 2), dz * 2, 0.12)
        const rim = i === 0 || i === NX - 1 || k === 0 || k === NZ - 1
        if (rim && (i % 5 === 0 || (i === 0 && k % 2 === 1))) this.lines.push(at(i, k))
      }
    }
  }

  static hookOf(b: Body): V3 {
    return mix(b.at, b.head, 0.25)
  }

  get gone() {
    return this.over > 2.6
  }
  get alpha() {
    return this.over < 0 ? 1 : 1 - clamp((this.over - 1.7) / 0.9)
  }
  get middle(): V3 {
    return mul(
      this.p.reduce((s, x) => add(s, x), [0, 0, 0] as V3),
      1 / this.p.length,
    )
  }

  step(dt: number, body: Body, floor: number) {
    const { p, q } = this
    this.age += dt
    const flying = body.state === "leap" && this.over < 0
    if (!flying) this.over = Math.max(0, this.over) + dt
    this.hook = Chute.hookOf(body)
    const wind: V3 = [drift(this.age * 0.9, this.seed) * 26, 0, drift(this.age * 1.3, this.seed + 4) * 8]

    // What the air does: it lets cloth slip along itself, but not push through.
    const push: V3[] = p.map(() => [0, 0, 0])
    let flat = 0
    const ram = flying ? 1500 * clamp(-body.v[1] / SOFT, 0, 1.4) ** 2 : 0
    for (let k = 0; k < NZ - 1; k++) {
      for (let i = 0; i < NX - 1; i++) {
        const c = [at(i, k), at(i + 1, k), at(i + 1, k + 1), at(i, k + 1)]
        const n = cross(sub(p[c[3]], p[c[1]]), sub(p[c[2]], p[c[0]]))
        const area = len(n) / 2
        const up = norm(n)
        flat += Math.abs(n[1]) / 2
        const v = mul(c.reduce((s, x) => add(s, mul(sub(p[x], q[x]), 1 / dt)), [0, 0, 0] as V3), 0.25)
        const full = (this.wide * this.deep) / ((NX - 1) * (NZ - 1))
        const share = clamp(area / full, 0.15, 1.3)
        const slow = -dot(sub(v, wind), up) * ease(26 * share, dt)
        // Air caught inside presses outwards, which is what fills it.
        const out = Math.sign(dot(up, sub(mix(p[c[0]], p[c[2]], 0.5), this.hook))) || 1
        for (const x of c) push[x] = mad(push[x], up, (slow + out * ram * share * dt) * 0.25)
      }
    }
    this.open += (clamp((flat / (this.wide * this.deep)) * 1.5) - this.open) * ease(9, dt)

    const keep = Math.exp(-(flying ? 0.5 : 2.2) * dt)
    for (let i = 0; i < p.length; i++) {
      const now = p[i]
      const v = mad(mul(sub(now, q[i]), keep), push[i], dt)
      p[i] = [now[0] + v[0], now[1] + v[1] - (flying ? 160 : 420) * dt * dt, now[2] + v[2]]
      q[i] = now
    }
    for (let round = 0; round < 7; round++) {
      for (const t of this.ties) {
        const d = sub(p[t.b], p[t.a])
        const l = Math.max(1e-4, len(d))
        // Folds easily, stretches hardly.
        if (l < t.l && t.k === 1 && l > t.l * 0.35) continue
        if (l < t.l && t.k < 1 && t.k > 0.2) continue
        const fix = mul(d, ((l - t.l) / l) * 0.5 * t.k)
        p[t.a] = add(p[t.a], fix)
        p[t.b] = sub(p[t.b], fix)
      }
      if (flying) {
        for (const i of this.lines) {
          const d = sub(p[i], this.hook)
          const l = len(d)
          if (l > this.line) p[i] = mad(this.hook, d, this.line / l)
        }
      }
      if (!flying) {
        for (let i = 0; i < p.length; i++) {
          if (p[i][1] < floor + 0.4) p[i] = [p[i][0] + (q[i][0] - p[i][0]) * 0.3, floor + 0.4, p[i][2] + (q[i][2] - p[i][2]) * 0.3]
        }
      }
    }
    if (!flying) return
    // The lines pull the animal towards the middle of the sheet, as hard as the air holds that.
    const v = body.v
    const way = norm(sub(this.middle, this.hook))
    const down = Math.max(0, -v[1])
    const brake = Math.min(body.pull * (down / SOFT) ** 2 * this.open, 2600)
    const lift = Math.min(brake * dt, down * 0.5)
    body.waft([way[0] * lift * 0.55 - v[0] * ease(0.9 * this.open, dt), way[1] * lift, 0])
  }

  /** Every patch of cloth with the way it faces, back to front. */
  patches() {
    const out: { c: [V3, V3, V3, V3]; n: V3; stripe: number; z: number }[] = []
    for (let k = 0; k < NZ - 1; k++) {
      for (let i = 0; i < NX - 1; i++) {
        const c: [V3, V3, V3, V3] = [this.p[at(i, k)], this.p[at(i + 1, k)], this.p[at(i + 1, k + 1)], this.p[at(i, k + 1)]]
        out.push({ c, n: norm(cross(sub(c[3], c[1]), sub(c[2], c[0]))), stripe: i >> 1, z: c[0][2] + c[2][2] })
      }
    }
    return out.sort((a, b) => a.z - b.z)
  }
}

/** Speed of a soft landing. */
const SOFT = 62
