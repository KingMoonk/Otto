/**
 * A soft body on eight arms. Each arm is a rope of muscle: its sucker holds on to
 * one spot of the ground until the body has moved too far, then it lets go and
 * reaches for the next. The bag on top wobbles along behind.
 */
import { type Body, calm, GRAVITY, type Intent, type Mass } from "./body"
import { Gaze, type GazeSpec } from "./gaze"
import { add, clamp, dist, ease, frac, type Frame, frame, len, lerp, mad, mix, mul, norm, smooth, Spring, sub, TAU, type V3, withY, wrap } from "./math"
import { Rope } from "./rope"

export interface OctopodSpec {
  /** Segments per arm, how long one is, and which joint holds on to the ground. */
  n: number
  seg: number
  grip: number
  /** Thickness of an arm, 0 at the body … 1 at the tip. */
  r: (t: number) => number
  tall: number
  girth: number
  /** How far the arms spread: along the ledge, and across it. */
  home: readonly [number, number]
  mantle: number
  speed: number
  accel: number
  gaze: GazeSpec
}

export interface Arm {
  rope: Rope
  angle: number
  foot: V3
  down: boolean
  from: V3
  t: number
  since: number
  task: { to: V3; w: number } | null
}

export class Octopod implements Body {
  want: Intent = calm()
  state: Body["state"] = "walk"
  yaw: number
  private readonly turn: Spring
  headF: Frame
  readonly gaze: Gaze
  readonly core: Mass
  /** The bag behind the eyes. */
  readonly bag: Mass
  readonly arms: Arm[]
  private readonly stand = new Spring(1, 2.4, 0.8)
  private readonly gather = new Spring(0, 1.8, 0.9)
  time = 0
  breath = 0
  effort = 0
  landed = 1
  ground = 0
  span: readonly [number, number] = [-1e4, 1e4]
  readonly size: { half: number; tall: number }
  onStep: Body["onStep"] = () => {}
  onLand: Body["onLand"] = () => {}
  private hold: V3 | null = null
  private air = 0
  /** Seconds since enough arms were holding on. */
  private loose = 0

  constructor(
    readonly spec: OctopodSpec,
    x: number,
    yaw = 0.35,
  ) {
    this.yaw = this.want.yaw = yaw
    this.turn = new Spring(yaw, 1.8, 0.9)
    this.gaze = new Gaze(spec.gaze, yaw)
    this.headF = frame(yaw)
    this.core = { p: [x, spec.tall, 0], v: [0, 0, 0] }
    this.bag = { p: [x - 1, spec.tall + spec.mantle, 0], v: [0, 0, 0] }
    this.arms = Array.from({ length: 8 }, (_, i) => {
      const angle = ((i + 0.5) / 8) * TAU
      const out: V3 = [Math.cos(angle), -0.3, Math.sin(angle)]
      return { rope: new Rope(spec.n, spec.seg, this.core.p, norm(out)), angle, foot: [0, 0, 0], down: true, from: [0, 0, 0], t: 1, since: 1, task: null }
    })
    for (const a of this.arms) a.foot = this.home(a)
    this.size = { half: spec.home[0] + 3, tall: spec.tall + spec.mantle * 1.8 }
    this.front = spec.home[0] + 1
    for (let i = 0; i < 90; i++) this.step(1 / 120, 0)
  }

  readonly front: number
  r(i: number) {
    return this.spec.r(i / this.spec.n)
  }
  get at() {
    return this.core.p
  }
  get v() {
    return this.core.v
  }
  get head(): V3 {
    return add(this.core.p, [Math.cos(this.turn.x) * 0.9, 1.5, Math.sin(this.turn.x) * 0.9])
  }
  get nose(): V3 {
    return mad(this.head, this.headF.f, 2.6)
  }
  get eyes() {
    return this.gaze.eyes
  }
  get settled() {
    return this.state === "walk" && this.landed > 0.3 && len(this.core.v) < 5 && this.arms.every((a) => a.down || a.task)
  }

  /** Eight arms and no bones: any way up is the right way up. */
  readonly upright = 1
  readonly flips = false
  private wall: { t: number; s: number; from: V3; out: V3 } | null = null
  get bracing() {
    return !!this.wall
  }
  brace(_: unknown, out: V3, s: number) {
    if (this.state === "leap") this.wall = { t: 0, s, from: this.core.v, out }
  }
  waft(v: V3) {
    this.push(v)
  }

  leap(v: V3) {
    this.wall = null
    if (this.state === "held") return
    this.state = "leap"
    this.air = 0
    this.landed = 0
    this.core.v = v
    for (const a of this.arms) a.down = false
  }
  push(v: V3) {
    this.core.v = add(this.core.v, v)
  }
  grab(at: V3) {
    this.wall = null
    this.state = "held"
    this.hold = at
    for (const a of this.arms) a.down = false
  }
  drag(to: V3) {
    if (this.hold) this.hold = to
  }
  drop(v: V3) {
    if (this.state !== "held") return
    this.hold = null
    this.state = "walk"
    this.leap(v)
  }
  touch(x: number, y: number) {
    const near = (p: V3, r: number) => Math.hypot(p[0] - x, p[1] - y) - r
    let d = Math.min(near(this.core.p, this.spec.girth), near(this.bag.p, this.spec.mantle))
    for (const a of this.arms) for (const [i, p] of a.rope.p.entries()) d = Math.min(d, near(p, this.r(i)))
    return d
  }
  move(by: V3) {
    this.ground += by[1]
    for (const m of [this.core, this.bag]) m.p = add(m.p, by)
    for (const a of this.arms) {
      a.rope.shift(by)
      a.foot = add(a.foot, by)
      a.from = add(a.from, by)
    }
  }
  get paces() {
    const top = this.spec.speed
    return [top * 0.22, top * 0.5, top * 0.95] as const
  }
  readonly pull = GRAVITY * 0.62
  readonly float = 1

  paw(i: 0 | 1 | 2, to: V3 | null, w = 1) {
    // The two arms next to the face, on the side it is looking.
    const goal = this.turn.x + (i ? -0.5 : 0.5)
    const arm = [...this.arms].sort((a, b) => Math.abs(wrap(a.angle - goal)) - Math.abs(wrap(b.angle - goal)))[i]
    for (const a of this.arms) if (a !== arm && a.task && i === 0) a.task = null
    arm.task = to && { to, w }
    return true
  }

  private home(a: Arm): V3 {
    const { spec: s, core } = this
    const near = lerp(1, 0.55, clamp(this.gather.x))
    const x = core.p[0] + Math.cos(a.angle) * s.home[0] * near + clamp(core.v[0] * 0.07, -3, 3)
    return [clamp(x, this.span[0] - 6, this.span[1] + 6), this.ground + this.r(s.grip), core.p[2] + Math.sin(a.angle) * s.home[1] * near]
  }

  step(dt: number, ground: number) {
    const { spec: s, want: w, core, bag } = this
    this.time += dt
    this.landed += dt
    if (ground < this.ground - 1 && this.state === "walk") this.leap(core.v)
    this.ground = ground
    this.turn.toAngle(w.yaw, dt)
    this.yaw = wrap(this.turn.x)
    this.stand.to(clamp(w.pose.hips * 0.5 + w.pose.chest * 0.5 + w.pose.rear * 0.5, 0, 1.4), dt)
    this.gather.to(w.pose.bend > 1 ? 1 : 0, dt)

    const g = GRAVITY * 0.62
    const firm = this.arms.filter((a) => a.down).length
    let a: V3 = [0, -g, 0]
    this.loose = firm > 2 ? 0 : this.loose + dt
    if (this.state === "walk" && this.loose < 0.25) {
      const f = TAU * 3.4
      const high = lerp(s.girth * 0.85, s.tall, this.stand.x) + Math.sin(this.breath * TAU) * 0.12
      const pace = Math.sign(w.vx) * Math.min(Math.abs(w.vx), s.speed)
      a = [
        clamp((pace - core.v[0]) * 7, -s.accel, s.accel),
        clamp((ground + high - core.p[1]) * f * f - core.v[1] * 1.3 * f + g, 0, g * 6) - g,
        -core.p[2] * 60 - core.v[2] * 13,
      ]
    } else if (this.state === "held" && this.hold) {
      const pull = mul(sub(this.hold, core.p), 20)
      const fast = len(pull)
      core.v = mix(core.v, fast > 1400 ? mul(pull, 1400 / fast) : pull, ease(40, dt))
      a = [0, 0, 0]
    } else {
      this.air += dt
      if (this.wall) {
        const { t, s: long, from, out } = this.wall
        a = mul(sub(out, from), 1 / long)
        this.wall.t = t + dt
        if (this.wall.t >= long) this.leap(out)
      } else a = [0, core.v[1] < 0 ? -g * 0.62 : -g, -core.p[2] * 30 - core.v[2] * 6]
    }
    core.v = mad(core.v, a, dt)
    core.p = mad(core.p, core.v, dt)
    const low = ground + s.girth * 0.8
    if (core.p[1] < low && this.state !== "held") {
      core.p = withY(core.p, low)
      core.v = withY(core.v, Math.max(0, -core.v[1] * 0.12))
    }
    const [lo, hi] = this.span
    if (core.p[0] < lo || core.p[0] > hi) {
      core.p = [clamp(core.p[0], lo, hi), core.p[1], core.p[2]]
      core.v = [this.state === "leap" ? -core.v[0] * 0.4 : 0, core.v[1], core.v[2]]
    }
    if (this.state === "leap" && !this.wall && this.air > 0.08 && core.v[1] <= 5 && core.p[1] < ground + s.tall * 1.05) {
      this.onLand(withY(core.p, ground), -core.v[1])
      this.state = "walk"
      this.landed = 0
      for (const arm of this.arms) this.reach(arm)
    }

    // The bag: soft, heavy, always a moment late.
    const back = frame(this.turn.x)
    const rest = add(core.p, [-back.f[0] * s.mantle * 0.6, s.mantle * lerp(0.62, 1.12, clamp(this.stand.x)), -back.f[2] * s.mantle * 0.6])
    const air = this.state === "leap" ? mul(norm(core.v), s.mantle * 0.5) : ([0, 0, 0] as V3)
    const k = TAU * 2.6
    const goal = add(rest, air)
    bag.v = mad(bag.v, mad(mul(sub(goal, bag.p), k * k), sub(bag.v, core.v), -0.55 * k), dt)
    bag.p = mad(bag.p, bag.v, dt)
    const off = sub(bag.p, core.p)
    const far = len(off)
    if (far > s.mantle * 1.9) bag.p = mad(core.p, off, (s.mantle * 1.9) / far)
    if (bag.p[1] < ground + s.mantle * 0.8) bag.p = withY(bag.p, ground + s.mantle * 0.8)

    for (const [i, arm] of this.arms.entries()) this.haul(arm, i, dt)
    this.effort = clamp(this.effort + ((Math.abs(core.v[0]) / s.speed) ** 2 * 0.2 - 0.09) * dt)
    this.breath = frac(this.breath + lerp(0.3, 1.8, Math.max(this.effort, w.tense * 0.3)) * dt)
    this.headF = this.gaze.step(dt, w, this.turn.x, this.head, 0)
  }

  private reach(a: Arm) {
    a.down = false
    a.from = a.rope.p[this.spec.grip]
    a.t = 0
    a.since = 0
  }

  private haul(a: Arm, i: number, dt: number) {
    const { spec: s, core, ground } = this
    const { rope } = a
    const out: V3 = [Math.cos(a.angle), 0, Math.sin(a.angle)]
    const root = add(core.p, [out[0] * s.girth * 0.55, -s.girth * 0.3, out[2] * s.girth * 0.5])
    const pins = new Map<number, V3>([[0, root]])
    a.since += dt
    const free = !!a.task || this.state !== "walk"
    if (free) a.down = false
    else {
      const home = this.home(a)
      if (a.down) {
        a.foot = withY(a.foot, home[1])
        const off = dist(a.foot, home)
        const next = [this.arms[(i + 1) % 8], this.arms[(i + 7) % 8]]
        const lifted = this.arms.filter((x) => !x.down).length
        const taut = dist(root, a.foot) > s.grip * s.seg * 0.97
        if (taut || (off > lerp(3, 4.4, clamp(Math.abs(core.v[0]) / 40)) && lifted < 5 && next.every((x) => x.down))) this.reach(a)
      } else if (a.t >= 1) this.reach(a)
      if (!a.down) {
        a.t = Math.min(1, a.t + dt / lerp(0.3, 0.13, clamp(Math.abs(core.v[0]) / s.speed)))
        const aim = home
        a.foot = withY(mix(a.from, aim, smooth(a.t)), lerp(a.from[1], aim[1], a.t) + Math.sin(a.t * Math.PI) * 2.2)
        if (a.t >= 1) {
          a.foot = withY(a.foot, home[1])
          a.down = true
          a.since = 0
          this.onStep(a.foot, 0.2)
        }
      }
      pins.set(s.grip, a.foot)
    }

    const L = s.seg
    const fast = len(core.v)
    const stream = this.state === "leap" && core.v[1] > -20 ? norm(mad(mul(core.v, -1 / Math.max(1, fast)), out, 0.28)) : norm([out[0], this.state === "held" ? -1.5 : -0.35, out[2]])
    rope.drive(dt, 5, (j) => {
      const p = rope.p[j]
      const t = j / s.n
      if (a.task) {
        // Reaching out: the tip goes to the target and the rest follows in a bow.
        const goal = mad(mix(root, a.task.to, t), [0, 1, 0], Math.sin(t * Math.PI) * 2)
        return mad(mul(sub(goal, p), 500 * a.task.w), sub(p, rope.q[j]), -14 / dt)
      }
      if (free) {
        const curl = Math.sin(this.time * 3.2 + i * 1.3 - t * 4) * t * 2.4
        const goal = add(mad(root, stream, j * L), [curl, curl * 0.4, 0])
        return mad(mul(sub(goal, p), this.state === "held" ? 90 : 260), sub(p, rope.q[j]), -6 / dt)
      }
      if (j < s.grip) return [out[0] * 160, 330 * Math.sin((j / s.grip) * Math.PI), out[2] * 160]
      // Past the sucker the tip is free to curl and feel around.
      const k = j - s.grip
      const curl = 0.5 + 0.35 * Math.sin(this.time * 1.4 + i * 2.1) + this.gather.x * 0.4
      const goal = add(a.foot, [out[0] * k * L * 0.85, k * k * L * 0.32 * curl, out[2] * k * L * 0.85 + Math.sin(this.time * 1.1 + i) * k * 0.4])
      return mad(mul(sub(goal, p), 420), sub(p, rope.q[j]), -14 / dt)
    })
    rope.settle(6, pins, (j) => ground + this.r(j))
    if (pins.has(s.grip)) rope.p[s.grip] = a.foot
  }
}
