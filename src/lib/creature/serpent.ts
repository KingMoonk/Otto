/**
 * A body without legs. The head leads and everything behind it flows along the
 * very same track, so a snake never slips sideways. Crossing its own track
 * stacks it up into a coil. In the air or in your hand it is simply a rope.
 */
import { type Body, calm, GRAVITY, type Intent } from "./body"
import { Gaze, type GazeSpec } from "./gaze"
import {
  add,
  clamp,
  cross,
  dist,
  ease,
  frac,
  type Frame,
  frame,
  len,
  lerp,
  mad,
  mix,
  mul,
  norm,
  smooth,
  span,
  Spring,
  sub,
  TAU,
  type V3,
  withY,
  wrap,
} from "./math"
import { Rope } from "./rope"

export interface SerpentSpec {
  /** Segments of the raised front and of the rest, and the length of one. */
  front: number
  back: number
  seg: number
  /** Thickness along the body, 0 behind the head … 1 at the tip of the tail. */
  r: (t: number) => number
  skull: { r: number; nose: number }
  /** Length of one wave of slithering, and how far it turns out of line. */
  wave: number
  swing: number
  speed: number
  accel: number
  /** Radius of the loops it lies down in. */
  coil: number
  gaze: GazeSpec
}

interface Track {
  x: number
  z: number
  /** Arched up a little here, as snakes do when they hurry. */
  lift: number
}

export class Serpent implements Body {
  want: Intent = calm()
  state: Body["state"] = "walk"
  yaw: number
  headF: Frame
  readonly gaze: Gaze
  readonly rope: Rope
  /** The whole body from behind the head to the tail. */
  readonly points: V3[]
  time = 0
  breath = 0
  effort = 0
  landed = 1
  ground = 0
  span: readonly [number, number] = [-1e4, 1e4]
  readonly size: { half: number; tall: number }
  onStep: Body["onStep"] = () => {}
  onLand: Body["onLand"] = () => {}

  /** The track, newest first, one mark every `MARK` px, and how far the leader is past the newest. */
  private track: Track[] = []
  private lead: { x: number; z: number; past: number }
  private speed = 0
  private phase = 0
  /** How far it has already gone round while coiling up. */
  private wound = 0
  private readonly rise = new Spring(0.45, 2, 0.8)
  private readonly reach = new Spring(0, 5.5, 0.75)
  private aim: V3 = [0, 0, 0]
  private hold: { i: number; to: V3 } | null = null
  private touched = 0

  constructor(
    readonly spec: SerpentSpec,
    x: number,
    yaw = 0.35,
  ) {
    this.yaw = this.want.yaw = yaw
    this.gaze = new Gaze(spec.gaze, yaw)
    this.headF = frame(yaw)
    const n = spec.front + spec.back
    const f = frame(yaw).f
    this.lead = { x: x + f[0] * spec.back * spec.seg * 0.36, z: 0, past: 0 }
    for (let i = 0; i < n * spec.seg * 1.2; i++) {
      const s = i * MARK
      this.track.push({ x: this.lead.x - (f[0] < 0 ? -1 : 1) * s * 0.93, z: Math.sin((s / spec.wave) * TAU) * 2.6 * span(s, 0, 8), lift: 0 })
    }
    this.rope = new Rope(n, spec.seg, [this.lead.x + spec.front * spec.seg * f[0], spec.r(0), 0], mul(f, -1))
    this.points = this.rope.p
    this.size = { half: spec.back * spec.seg * 0.45, tall: spec.front * spec.seg * 0.9 }
    for (let i = 0; i < 90; i++) this.step(1 / 120, 0)
    this.front = Math.abs(this.nose[0] - this.points[spec.front][0])
  }

  readonly front: number
  r(i: number) {
    return this.spec.r(i / this.rope.n)
  }
  get at(): V3 {
    return mix(this.points[this.spec.front], this.points[this.spec.front + (this.spec.back >> 1)], 0.5)
  }
  get v(): V3 {
    return this.vel
  }
  private vel: V3 = [0, 0, 0]
  get head(): V3 {
    return this.points[0]
  }
  get nose(): V3 {
    return mad(this.head, this.headF.f, this.spec.skull.r + this.spec.skull.nose)
  }
  get eyes() {
    return this.gaze.eyes
  }
  get settled() {
    return this.state === "walk" && this.landed > 0.3 && Math.abs(this.speed) < 3
  }

  readonly upright = 1
  readonly flips = false
  readonly bracing = false
  brace(_: unknown, out: V3) {
    if (this.state === "leap") this.leap(out)
  }
  waft(v: V3) {
    const { q, n } = this.rope
    for (let i = 0; i <= n; i++) q[i] = mad(q[i], v, -1 / 120)
  }

  leap(v: V3) {
    if (this.state === "held") return
    this.state = "leap"
    this.touched = 0
    this.landed = 0
    const { p, q, n } = this.rope
    // The front is thrown forward, the rest is pulled along.
    for (let i = 0; i <= n; i++) q[i] = mad(p[i], v, -(1.14 - (i / n) * 0.3) / 120)
  }
  push(v: V3) {
    if (len(v) > 60) this.leap([v[0], v[1] + 60, v[2]])
    else this.speed += v[0] * Math.cos(this.yaw)
  }
  grab(at: V3) {
    let best = 0
    for (let i = 0; i <= this.rope.n; i++) if (dist(this.points[i], at) < dist(this.points[best], at)) best = i
    this.state = "held"
    this.hold = { i: best, to: at }
  }
  drag(to: V3) {
    if (this.hold) this.hold.to = to
  }
  drop(v: V3) {
    if (this.state !== "held") return
    this.hold = null
    this.state = "leap"
    this.touched = 0
    this.landed = 0
    const { p, q, n } = this.rope
    for (let i = 0; i <= n; i++) q[i] = mix(q[i], mad(p[i], v, -1 / 120), 0.5)
  }
  touch(x: number, y: number) {
    let d = Math.hypot(this.head[0] - x, this.head[1] - y) - this.spec.skull.r
    for (let i = 1; i <= this.rope.n; i++) d = Math.min(d, Math.hypot(this.points[i][0] - x, this.points[i][1] - y) - this.r(i))
    return d
  }
  move(by: V3) {
    this.ground += by[1]
    this.rope.shift(by)
    for (const t of this.track) {
      t.x += by[0]
      t.z += by[2]
    }
    this.lead.x += by[0]
    this.lead.z += by[2]
  }
  paw() {
    return false
  }
  get paces() {
    const top = this.spec.speed
    return [top * 0.3, top * 0.6, top] as const
  }
  readonly pull = GRAVITY
  readonly float = 1

  step(dt: number, ground: number) {
    this.time += dt
    // Lies on the ledge and rides along when that goes up.
    if (ground > this.ground && this.state === "walk") this.rope.shift([0, ground - this.ground, 0])
    this.landed += dt
    if (ground < this.ground - 1 && this.state === "walk") {
      this.state = "leap"
      this.touched = 0
    }
    this.ground = ground
    const before = this.at
    if (this.state === "walk") this.crawl(dt)
    else this.fall(dt)
    this.vel = mix(this.vel, mul(sub(this.at, before), 1 / dt), ease(20, dt))
    this.effort = clamp(this.effort + ((Math.abs(this.speed) / this.spec.speed) ** 2 * 0.2 - 0.08) * dt)
    this.breath = frac(this.breath + lerp(0.22, 1.6, this.effort) * dt)
    const [a, b] = [this.points[1], this.points[0]]
    const way = sub(b, a)
    const facing = Math.hypot(way[0], way[2]) > 0.5 && this.state !== "walk" ? Math.atan2(way[2], way[0]) : this.yaw
    this.headF = this.gaze.step(dt, this.want, facing, this.head, 0)
  }

  // ------------------------------------------------------------- on the ground

  private crawl(dt: number) {
    const { spec: s, want: w, lead } = this
    const total = (s.front + s.back) * s.seg
    const curl = w.pose.bend > 1
    if (!curl) this.wound = 0
    const coiling = curl && this.wound < total * 0.9
    let goal = Math.abs(w.vx)
    if (coiling) goal = Math.max(goal, s.speed * 0.32)
    // It cannot turn on the spot: to face the other way it has to go there.
    const off = wrap((w.vx ? (w.vx > 0 ? 0 : Math.PI) : w.yaw) - this.yaw)
    if (!coiling && !w.vx && Math.abs(off) > 1.2 && !curl) goal = s.speed * 0.22
    this.speed += clamp((goal - this.speed) * 8, -s.accel, s.accel) * dt
    if (this.speed > 0.4) {
      if (coiling) this.yaw = wrap(this.yaw + (this.speed / s.coil) * dt)
      else {
        // Towards where it wants to go, and back to the middle of the ledge.
        const middle = clamp(-lead.z * 0.09, -0.5, 0.5) * Math.sign(Math.cos(this.yaw) || 1)
        const most = (this.speed / (s.coil * 0.8)) * dt
        this.yaw = wrap(this.yaw + clamp(off + (Math.abs(off) < 0.8 ? middle : 0), -most, most))
      }
      const go = this.speed * dt
      if (coiling) this.wound += go
      this.phase += (go / s.wave) * TAU
      const swing = coiling ? 0 : Math.cos(this.phase) * s.swing
      const [x, z] = [lead.x + Math.cos(this.yaw + swing) * go, lead.z + Math.sin(this.yaw + swing) * go]
      lead.past += go
      ;[lead.x, lead.z] = [clamp(x, this.span[0], this.span[1]), clamp(z, -9, 9)]
      while (lead.past >= MARK) {
        lead.past -= MARK
        const hurry = coiling ? 0 : span(this.speed, 14, s.speed)
        this.track.unshift({ x: lead.x, z: lead.z, lift: (1 - Math.cos(this.phase * 2)) * 0.5 * hurry * 1.8 })
        if (this.track.length > (total / MARK) * 1.25) this.track.pop()
      }
    }

    // The front rises off the ground, more or less upright.
    const up = this.rise.to(clamp(w.pose.chest * 0.42 + w.pose.rear * 0.58) * (this.speed > 14 ? 0.35 : 1) * (coiling ? 0.5 : 1), dt)
    this.lay(dt, up)
  }

  private spot(s: number): Track {
    const k = Math.max(0, (s - this.lead.past) / MARK)
    const i = Math.min(this.track.length - 2, Math.floor(k))
    const t = Math.min(1, k - i)
    const [a, b] = [this.track[i], this.track[i + 1]]
    return { x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t), lift: lerp(a.lift, b.lift, t) }
  }

  private lay(dt: number, up: number) {
    const { spec: s, rope, ground } = this
    const { p, q, n, seg } = rope
    const pull = ease(this.landed < 0.6 ? 14 : 60, dt)
    const goal: V3[] = []
    for (let i = n; i >= s.front; i--) {
      const t = this.spot((i - s.front) * seg)
      const r = this.r(i)
      let y = r + t.lift
      // Whatever lies underneath, nearer to the tail, holds this part up.
      for (let j = i + 3; j <= n; j++) {
        const both = (r + this.r(j)) * 0.92
        const d = Math.hypot(goal[j][0] - t.x, goal[j][2] - t.z)
        if (d < both) y = Math.max(y, goal[j][1] - ground + Math.sqrt(both * both - d * d) * 0.92)
      }
      goal[i] = [t.x, ground + y, t.z]
    }
    for (let i = n; i >= s.front; i--) {
      q[i] = p[i]
      p[i] = [lerp(p[i][0], goal[i][0], pull), lerp(p[i][1], goal[i][1], pull * 0.5), lerp(p[i][2], goal[i][2], pull)]
    }

    // The raised front: an S that leaves the ground, leans back, and brings the head forward again.
    const root = p[s.front]
    const face = frame(this.yaw + clamp(wrap(this.gaze.yaw.x - this.yaw), -1.6, 1.6) * 0.45).f
    const target = this.want.headTo
    if (target) this.aim = target
    const strike = this.reach.to(target ? 1 : 0, dt)
    const w = TAU * lerp(2.6, 5.5, this.want.tense)
    let from = root
    const breathe = Math.sin(this.breath * TAU) * 0.05 + Math.sin(this.time * 1.3) * 0.05 * (1 - this.want.tense)
    for (let i = s.front - 1; i >= 0; i--) {
      const t = 1 - i / s.front
      const tilt = up * (lerp(0.5, 2.05, smooth(t * 1.7)) - 1.75 * smooth((t - 0.5) * 2)) + 0.06 + breathe * t
      const rest = mad(from, [face[0] * Math.cos(tilt), Math.sin(tilt), face[2] * Math.cos(tilt)], seg)
      const v = mul(sub(p[i], q[i]), 1 / dt)
      q[i] = p[i]
      const a = mad(mul(sub(rest, p[i]), w * w), v, -1.5 * w)
      p[i] = mad(p[i], mad(v, a, dt), dt)
      const low = ground + this.r(i) * 0.95
      if (p[i][1] < low) p[i] = withY(p[i], low)
      p[i] = mad(from, norm(sub(p[i], from), face), seg)
      from = rest
      from = p[i]
    }
    if (strike > 0.01) {
      const most = s.front * seg * 0.985
      const nose = this.spec.skull.r + this.spec.skull.nose
      const d = sub(mad(this.aim, this.headF.f, -nose), root)
      const tip = mix(p[0], mad(root, d, Math.min(1, most / Math.max(1e-3, len(d)))), clamp(strike, 0, 1.05))
      for (let k = 0; k < 4; k++) {
        p[0] = tip
        for (let i = 1; i < s.front; i++) p[i] = mad(p[i - 1], norm(sub(p[i], p[i - 1])), seg)
        for (let i = s.front - 1; i >= 0; i--) p[i] = mad(p[i + 1], norm(sub(p[i], p[i + 1])), seg)
      }
    }
  }

  // --------------------------------------------------- in the air or in a hand

  private fall(dt: number) {
    const { spec: s, rope, ground } = this
    const { p, n } = rope
    const pins = new Map<number, V3>()
    if (this.hold) {
      const { i, to } = this.hold
      const d = sub(to, p[i])
      const far = len(d)
      pins.set(i, mad(p[i], d, Math.min(1, (1400 * dt) / Math.max(1e-3, far)) * ease(40, dt)))
    }
    const wriggle = this.state === "held" ? 260 + this.want.tense * 420 : 120
    rope.drive(dt, this.state === "held" ? 2.4 : 0.4, (i) => {
      const t = i / n
      // It tries to bring its head up, and the rest of it writhes.
      const lift = this.state === "held" ? GRAVITY * 1.5 * Math.max(0, 1 - t * 4) : 0
      const wave = Math.sin(this.time * 6 - t * 9) * wriggle * (0.3 + t)
      return [wave * 0.6, lift - GRAVITY, wave * 0.8 - p[i][2] * 26]
    })
    let ground_ = 0
    rope.settle(9, pins, (i) => ground + this.r(i) * 0.95)
    const [lo, hi] = this.span
    for (let i = 0; i <= n; i++) {
      if (p[i][0] < lo - 6) p[i] = [lo - 6, p[i][1], p[i][2]]
      if (p[i][0] > hi + 6) p[i] = [hi + 6, p[i][1], p[i][2]]
      if (p[i][1] < ground + this.r(i) + 0.6) ground_++
    }
    if (this.hold || ground_ < n * 0.6) return
    if (!this.touched) this.onLand(withY(this.at, ground), Math.max(0, -this.vel[1]))
    this.touched += dt
    if (this.touched < 0.12) return
    // Down again: from here on it follows the track it is lying on.
    this.state = "walk"
    this.landed = 0
    this.wound = 0
    this.speed = 0
    const root = p[s.front]
    this.lead = { x: root[0], z: clamp(root[2], -9, 9), past: 0 }
    this.track = []
    for (let i = s.front; i < n; i++) {
      const [a, b] = [p[i], p[i + 1]]
      const steps = Math.round(s.seg / MARK)
      for (let k = 0; k < steps; k++) this.track.push({ x: lerp(a[0], b[0], k / steps), z: lerp(a[2], b[2], k / steps), lift: 0 })
    }
    const [y, z] = [p[n - 1], p[n]]
    const d = norm(sub(z, y), [1, 0, 0])
    for (let k = 0; k < (s.front * s.seg) / MARK + 4; k++) this.track.push({ x: z[0] + d[0] * k * MARK, z: clamp(z[2] + d[2] * k * MARK, -9, 9), lift: 0 })
    const ahead = sub(root, p[s.front + 1])
    this.yaw = Math.atan2(ahead[2], ahead[0])
  }
}

const MARK = 0.5

/** Which way is up along a tube of points. */
export function ups(points: readonly V3[]): V3[] {
  return points.map((_, i) => {
    const way = norm(sub(points[Math.min(points.length - 1, i + 1)], points[Math.max(0, i - 1)]), [1, 0, 0])
    const side = cross(way, [0, 1, 0])
    return norm(add(cross(side, way), [0, 0.001, 0]))
  })
}
