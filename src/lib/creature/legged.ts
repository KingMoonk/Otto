/**
 * Anything that walks. Two weights, hips and chest, are joined by a spine and
 * held up by whichever feet are on the ground. Walking, landing, staggering
 * and dangling from your cursor all come out of that.
 */
import { type Body, calm, type Eyes, GRAVITY, type Intent, type Mass, type Pose, POSE_KEYS, type Turns, type Wall } from "./body"
import { Chain, type ChainSpec } from "./chain"
import { Gaze, type GazeSpec } from "./gaze"
import { Leg, type LegSpec, solve } from "./leg"
import {
  add,
  at,
  clamp,
  dist,
  dot,
  drift,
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
  spin,
  Spring,
  sub,
  TAU,
  tipFrame,
  turn,
  turnFrame,
  type V3,
  withY,
  wrap,
} from "./math"

/** How the legs take turns at some speed. In between, gaits blend. */
export interface Gait {
  speed: number
  /** Strides per second, and the share of each that a foot is on the ground. */
  hz: number
  duty: number
  /** When in the stride each leg touches down. */
  phase: readonly number[]
  /** How high feet are lifted, in leg lengths, and how much the body bobs. */
  lift: number
  bob: number
  /** Spine rounding and stretching with each stride. */
  flex?: number
}

export interface EarSpec extends ChainSpec {
  at: V3
  /** Which way it points when pricked, and when laid back. */
  up: V3
  back: V3
  droop?: number
}

export interface LeggedSpec {
  /** From hip to shoulder. */
  len: number
  /** Thickness and standing height of hips and chest. */
  girth: readonly [number, number]
  stand: readonly [number, number]
  /** Who holds up whom: both on their own legs, or one part carrying the other. */
  carry?: "hips" | "chest"
  legs: readonly LegSpec[]
  /** Forelimbs that do not reach the ground, with where they rest. */
  arms?: { spec: LegSpec; rest: V3; up?: V3 }
  gaits: readonly Gait[]
  /** Gets around by hopping. */
  hop?: { near: number; far: number; low: number; high: number; load: number; rest: readonly [number, number] }
  accel: number
  /** Fastest turn, radians per second. */
  turn: number
  /** Shoulder blades and hips sliding along with the feet. */
  slide: number
  /** Sideways wave of the spine while walking, and rocking from foot to foot. */
  weave?: number
  waddle?: number
  /** How firmly the legs hold the body, in Hz. */
  spring?: number
  neck: GazeSpec & {
    at: V3
    len: number
    pitch: number
    /** How much the neck tips along with the body. */
    follow: number
  }
  skull: { r: number; nose: number }
  tail?: ChainSpec & { at: V3; pitch: number; r: number; curl?: number; ground?: number }
  /** Pairs of ears, or anything else soft on the head. */
  ears?: readonly EarSpec[]
  /** How much gravity counts: less than 1 is floaty. */
  weight?: number
  /** Share of its weight that open wings carry. */
  glide?: number
}

/** How much easier a curled up body turns than a stretched one. */
const TUCKED = 0.42

/** Height of a running animal compared to a standing one. */
const RUN_LOW = 0.92

const GAIT_ZERO: Gait = { speed: 0, hz: 1, duty: 0.7, phase: [], lift: 0.1, bob: 0 }

export class Legged implements Body {
  want: Intent = calm()
  state: Body["state"] = "walk"
  readonly hips: Mass
  readonly chest: Mass
  hipsF: Frame
  chestF: Frame
  yaw: number
  private yawV = 0
  readonly roll = new Spring(0, 1.9, 0.75)
  readonly now: Record<keyof Pose, Spring>

  readonly legs: Leg[]
  readonly arms: Leg[]
  /** Position in the stride, 0…1. */
  clock = 0
  gait: Gait = GAIT_ZERO
  private striding = false
  private readonly stride = new Spring(0, 3, 1)

  readonly gaze: Gaze
  headF: Frame
  head: V3
  neck: V3
  private headO: V3
  private headV: V3 = [0, 0, 0]
  private lastV: V3 = [0, 0, 0]
  private readonly earUp = new Spring(0, 4, 0.8)
  readonly wing = new Spring(0, 3.2, 0.7)
  flap = 0
  readonly tail: Chain | null
  readonly ears: Chain[]
  private readonly tailLift = new Spring(0, 1.8, 0.8)
  private readonly tailCurl = new Spring(0, 1.6, 0.8)
  private readonly tailWag = new Spring(0, 3, 0.9)
  private readonly tailSide = new Spring(0, 1.4, 0.9)
  private wagAt = 0

  time = 0
  breath = 0
  effort = 0
  landed = 1
  ground = 0
  span: readonly [number, number] = [-1e4, 1e4]
  readonly size: { half: number; tall: number }
  onStep: Body["onStep"] = () => {}
  onLand: Body["onLand"] = () => {}

  private leapAt = 0
  private leapV = 0
  private hopRest = 0
  private hopLoad = 0
  private readonly squat = new Spring(0, 6, 0.8)
  private hold: { on: 0 | 1; to: V3 } | null = null
  /** Head over heels: how far round it is, how far it wants to go, and the swing it took off with. */
  private flip: { a: number; to: number; swing: number } | null = null
  private readonly tuck = new Spring(0, 7, 0.9)
  private wall: (Wall & { t: number; s: number; from: V3; out: V3; turns?: Turns }) | null = null

  constructor(
    readonly spec: LeggedSpec,
    x: number,
    yaw = 0.35,
  ) {
    const s = spec
    this.yaw = this.want.yaw = yaw
    this.gaze = new Gaze(s.neck, yaw)
    const rise = clamp((s.stand[1] - s.stand[0]) / s.len, -0.95, 0.95)
    const flat = Math.sqrt(1 - rise * rise) * (s.len / 2)
    const f = frame(yaw)
    this.hips = { p: at([x, s.stand[0], 0], f, -flat, 0), v: [0, 0, 0] }
    this.chest = { p: at([x, s.stand[1], 0], f, flat, 0), v: [0, 0, 0] }
    this.now = Object.fromEntries(POSE_KEYS.map((k) => [k, new Spring(this.want.pose[k], 3, 0.85)])) as typeof this.now
    this.hipsF = this.chestF = frame(yaw, Math.asin(rise))
    this.headF = frame(yaw)
    const make = (l: LegSpec, i: number, side: 1 | -1) => new Leg(l, side, i, [0, 0, 0])
    this.legs = s.legs.flatMap((l, i) => [make(l, i * 2, 1), make(l, i * 2 + 1, -1)])
    this.arms = s.arms ? [make(s.arms.spec, 0, 1), make(s.arms.spec, 1, -1)] : []
    this.neck = at(this.chest.p, this.chestF, ...s.neck.at)
    this.headO = mul(frame(yaw, s.neck.pitch).f, s.neck.len)
    this.head = add(this.neck, this.headO)
    this.tail = s.tail ? new Chain(s.tail, this.hips.p, mul(this.hipsF.f, -1)) : null
    this.ears = (s.ears ?? []).flatMap((e) => [new Chain(e, this.head, [0, 1, 0]), new Chain(e, this.head, [0, 1, 0])])
    this.size = { half: s.len / 2 + s.neck.len * 0.8 + s.skull.r + s.skull.nose, tall: s.stand[1] + s.neck.len + s.skull.r * 2 }
    for (const leg of this.legs) {
      this.setJoint(leg)
      leg.foot = this.home(leg)
    }
    this.travel = Math.min(
      ...this.legs.map((l) => {
        const [high, side] = [(l.joint[1] - l.spec.r[3]) * RUN_LOW, l.spec.home[1]]
        return 1.9 * Math.sqrt(Math.max((l.reach * 0.3) ** 2, (l.reach * 0.975) ** 2 - high * high - side * side))
      }),
    )
    // A few still moments, so that nothing swings into place on the first frame.
    for (let i = 0; i < 90; i++) this.step(1 / 120, 0)
    this.front = Math.hypot(this.nose[0] - this.chest.p[0], this.nose[2] - this.chest.p[2])
  }

  readonly front: number
  get at(): V3 {
    return mix(this.hips.p, this.chest.p, 0.5)
  }
  get v(): V3 {
    return mul(add(this.hips.v, this.chest.v), 0.5)
  }
  get nose(): V3 {
    const { r, nose } = this.spec.skull
    return at(this.head, this.headF, r * 0.8 + nose, -r * 0.35)
  }
  get eyes(): Eyes {
    return this.gaze.eyes
  }
  get jaw() {
    return this.gaze.jaw
  }
  get puff() {
    return this.gaze.puff
  }
  get tongue() {
    return this.gaze.tongue
  }
  get settled() {
    return this.state === "walk" && this.landed > 0.25 && len(this.v) < 6 && this.legs.every((l) => l.down)
  }
  /** 1 is upright, -1 is on its back. */
  get upright() {
    return Math.cos(this.roll.x) * Math.cos(this.flip?.a ?? 0)
  }
  readonly flips = true
  get bracing() {
    return !!this.wall
  }
  /** How far the feet are tipped along with the body: somersaulting, or standing on a wall. */
  get over() {
    return this.flip ? this.flip.a : this.wall ? (Math.cos(this.yaw) > 0 === this.wall.side > 0 ? 1.2 : -1.2) : 0
  }

  // ---------------------------------------------------------------- outside

  leap(v: V3, turns?: Turns) {
    if (this.state === "held") return
    this.level()
    this.wall = null
    if (turns?.n) {
      const d = sub(this.chest.p, this.hips.p)
      const a = Math.asin(clamp(d[1] / Math.max(1e-3, len(d)), -1, 1))
      const to = TAU * turns.n
      // Judged for a body half tucked in, which leaves room to correct both ways.
      this.flip = { a, to, swing: ((to - a) / Math.max(0.12, turns.air)) * lerp(1, TUCKED, 0.5) * (1 + (turns.miss ?? 0)) }
    }
    this.state = "leap"
    this.leapAt = this.time
    this.leapV = v[1]
    this.landed = 0
    // The front leaves first: that is what tips the body into its arc.
    this.chest.v = [v[0], v[1] * 1.06, v[2]]
    this.hips.v = [v[0], v[1] * 0.94, v[2]]
  }

  brace(wall: Wall, out: V3, s: number, turns?: Turns) {
    if (this.state !== "leap") return
    this.level()
    this.wall = { ...wall, t: 0, s, from: this.v, out, turns }
  }

  waft(v: V3) {
    this.chest.v = add(this.chest.v, v)
    this.hips.v = add(this.hips.v, v)
  }

  /** Stops turning. Whatever way up it is now, that is how it goes on. */
  private level() {
    if (!this.flip) return
    if (Math.cos(this.flip.a) < 0) {
      this.yaw = wrap(this.yaw + Math.PI)
      this.roll.set(wrap(this.roll.x + Math.PI))
    }
    this.flip = null
    this.yawV = 0
  }

  get paces() {
    const g = this.spec.gaits
    return [g[0].speed, g[1].speed, g[2].speed] as const
  }
  get pull() {
    return GRAVITY * (this.spec.weight ?? 1)
  }
  get float() {
    return 1 - (this.spec.glide ?? 0) * 0.85
  }

  paw(i: 0 | 1 | 2, to: V3 | null, w = 1): boolean {
    const near = Math.cos(this.yaw) >= 0 ? 0 : 1
    const list = i === 2 ? this.legs.filter((l) => l.spec.on === 0).slice(0, 2) : this.arms.length ? this.arms : this.spec.legs.length > 1 ? this.legs.filter((l) => l.spec.on === 1).slice(0, 2) : []
    const leg = list[(i % 2) ^ near]
    if (!leg) return false
    if (!to && leg.task) leg.lead(this.home(leg), 0.16, 1)
    leg.task = to && { to, w }
    return true
  }

  push(v: V3) {
    this.chest.v = add(this.chest.v, v)
    this.hips.v = add(this.hips.v, mul(v, 0.6))
  }

  grab(p: V3) {
    this.level()
    this.wall = null
    this.state = "held"
    this.hold = { on: dist(p, this.chest.p) < dist(p, this.hips.p) + 3 ? 1 : 0, to: p }
    for (const l of this.legs) l.down = false
  }
  drag(to: V3) {
    if (this.hold) this.hold.to = to
  }
  drop(v: V3) {
    if (this.state !== "held") return
    this.hold = null
    this.state = "walk"
    this.leap(v)
    this.chest.v = this.hips.v = v
    this.leapV = 0
  }

  touch(x: number, y: number): number {
    const flat = (p: V3) => Math.hypot(p[0] - x, p[1] - y)
    const { hips: H, chest: C } = this
    const [dx, dy] = [C.p[0] - H.p[0], C.p[1] - H.p[1]]
    const t = clamp(((x - H.p[0]) * dx + (y - H.p[1]) * dy) / Math.max(1, dx * dx + dy * dy))
    const trunk = Math.hypot(H.p[0] + dx * t - x, H.p[1] + dy * t - y) - lerp(...this.spec.girth, t)
    return Math.min(trunk, flat(this.head) - this.spec.skull.r, flat(this.nose) - 1, flat(mix(this.neck, this.head, 0.5)) - this.spec.skull.r * 0.7)
  }

  move(by: V3) {
    this.ground += by[1]
    for (const m of [this.hips, this.chest]) m.p = add(m.p, by)
    for (const l of [...this.legs, ...this.arms]) {
      for (const k of ["foot", "from", "aim", "joint", "knee", "hock"] as const) l[k] = add(l[k], by)
    }
    this.head = add(this.head, by)
    this.neck = add(this.neck, by)
    this.tail?.shift(by)
    for (const e of this.ears) e.shift(by)
  }

  // ----------------------------------------------------------------- one step

  step(dt: number, ground: number) {
    this.time += dt
    this.landed += dt
    if (ground < this.ground - 1 && this.state === "walk") this.fall()
    this.ground = ground
    const { want: w, now } = this
    const quick = lerp(1.5, 4.4, w.tense)
    for (const k of POSE_KEYS) if (k !== "roll") now[k].to(w.pose[k], dt, quick)
    this.roll.toAngle(w.pose.roll, dt, lerp(1.3, 2.4, w.tense))

    this.steer(dt)
    this.forces(dt)
    this.join(dt)
    this.trunk()
    this.walk(dt)
    this.carry(dt)
  }

  private fall() {
    this.state = "leap"
    this.leapAt = this.time
    this.leapV = 0
    this.landed = 0
  }

  private steer(dt: number) {
    const { spec: s, want: w } = this
    const err = wrap(w.yaw - this.yaw)
    if (this.flip || this.wall) return
    const top = this.state === "walk" ? s.turn : this.state === "leap" ? s.turn * 0.5 : 0
    const goal = clamp(err * 7, -top, top)
    this.yawV += clamp((goal - this.yawV) * 16, -s.turn * 14, s.turn * 14) * dt
    this.yaw = wrap(this.yaw + this.yawV * dt)
  }

  private get sliding() {
    return this.now.slide.x > 0.4
  }

  /** The speed it is aiming for right now: nobody runs before having turned. */
  private get pace() {
    const { vx } = this.want
    if (!vx) return 0
    const off = Math.cos(wrap(this.yaw - (vx > 0 ? 0 : Math.PI)))
    // Small steps backwards are fine.
    if (off < -0.5 && Math.abs(vx) < 14) return vx
    return vx * clamp((off - 0.2) / 0.5)
  }

  private holds(on: 0 | 1) {
    return this.legs.some((l) => l.spec.on === on && l.down)
  }

  /** Goal height of hips (0) or chest (1) above the ground. */
  private tall(i: 0 | 1) {
    const { spec: s, now } = this
    const low = s.girth[i] * 0.92
    const share = Math.max(0, (i ? now.chest.x : now.hips.x) - this.squat.x)
    // Running animals stay lower, which gives their legs more room.
    const run = lerp(1, RUN_LOW, this.stride.x * span(Math.abs(this.v[0]), s.gaits[0].speed, s.gaits.at(-1)!.speed * 0.6))
    return low + (s.stand[i] - low) * share * run + this.bob(i)
  }

  private bob(i: 0 | 1) {
    const pair = this.legs.filter((l) => l.spec.on === i)
    const g = this.gait
    if (pair.length < 2 || !g.bob) return 0
    const [a, b] = [g.phase[pair[0].index], g.phase[pair[1].index]]
    const t = frac(this.clock - a)
    const together = span(Math.cos(TAU * (a - b)), -1, 1)
    return g.bob * this.stride.x * lerp(-Math.cos(2 * TAU * t), -Math.cos(TAU * (t - g.duty / 2)), together)
  }

  /** Seconds since hips and chest last had a foot under them. */
  private readonly aloft: [number, number] = [0, 0]

  /** In full stride, the push of one step carries the body to the next. */
  private carried(on: 0 | 1, dt: number) {
    this.aloft[on] = this.holds(on) ? 0 : this.aloft[on] + dt
    return this.aloft[on] === 0 || (this.striding && this.aloft[on] < 0.3)
  }

  private forces(dt: number) {
    const { spec: s, now, hips: H, chest: C, ground } = this
    const g = GRAVITY * (s.weight ?? 1)
    const v = this.v
    const accel: [V3, V3] = [
      [0, -g, 0],
      [0, -g, 0],
    ]
    const d = sub(C.p, H.p)
    const pitch = Math.asin(clamp(d[1] / Math.max(1e-3, len(d)), -1, 1))
    const base = Math.asin(clamp((s.stand[1] - s.stand[0]) / s.len, -0.98, 0.98))
    // Across the spine, in the direction that tips the chest up.
    const n: V3 = [-Math.sin(pitch) * Math.cos(this.yaw), Math.cos(pitch), -Math.sin(pitch) * Math.sin(this.yaw)]
    const tipping = dot(sub(C.v, H.v), n) / s.len
    /** Muscle that brings the spine to an angle: push for the chest, the opposite for the hips. */
    const tip = (goal: number, hz: number) => ((goal - pitch) * (TAU * hz) ** 2 - tipping * 1.7 * TAU * hz) * s.len
    if (this.state === "walk" && this.sliding) {
      // Belly down: nothing but a little friction.
      const ax = clamp((this.want.vx - v[0]) * 0.8, -s.accel, s.accel) * 0.5
      for (const i of [0, 1] as const) accel[i] = mad([ax, -g, -H.p[2] * 60 - v[2] * 12], n, tip(0.04, 3) * (i ? 0.5 : -0.5))
    } else if (this.state === "walk" && this.upright > 0.35) {
      const firm = Math.min(1, 0.15 + (2 * this.legs.filter((l) => l.down).length) / this.legs.length)
      const ax = clamp((this.pace - v[0]) * 9, -s.accel, s.accel) * firm
      const az = (-((H.p[2] + C.p[2]) / 2) * 80 - v[2] * 14) * firm
      const w = TAU * (s.spring ?? 4.6)
      const lift = (m: Mass, height: number, held: boolean) =>
        // Sitting up, the back can be upright but not longer than it is.
        held ? clamp((ground + Math.min(height, m === C ? H.p[1] - ground + s.len * now.stretch.x * 0.8 : height) - m.p[1]) * w * w - m.v[1] * 1.5 * w + g, 0, g * 7) - g : -g
      // Sitting on its bottom, the back holds itself up and the front paws are free.
      const seated = now.hips.x < 0.35 && now.chest.x > 0.6 && H.p[1] < ground + s.girth[0] * 1.5
      const [hh, hc] = [this.carried(0, dt), this.carried(1, dt) || seated]
      const up = s.carry === "hips" ? 1 : smooth(now.rear.x)
      if (s.carry === "chest") {
        accel[1] = [ax, lift(C, this.tall(1), hc), az]
        accel[0] = hc ? mad(accel[1], n, -tip(base + (1 - now.hips.x) * 0.6, 3)) : accel[0]
      } else {
        accel[0] = [ax, lift(H, this.tall(0), hh), az]
        accel[1] = [ax, lift(C, this.tall(1), hc), az]
        // Standing on the hind legs, the hips carry the chest.
        const goal = s.carry ? clamp(base + (now.chest.x - 1) * 1.1, -1.2, 1.4) : 1.02
        if (up > 0.01 && hh) accel[1] = mix(accel[1], mad(accel[0], n, tip(goal, s.carry ? 3.4 : 2.2)), up)
      }
    } else if (this.wall) {
      // The legs take the speed out, and put it back in the other way.
      const { t, s: long, from, out, side } = this.wall
      const push = mul(sub(out, from), 1 / long)
      const a = tip(1.2 * (Math.cos(this.yaw) > 0 === side > 0 ? 1 : -1), 4) * 0.5
      accel[0] = mad(push, n, -a)
      accel[1] = mad(push, n, a)
      this.wall.t = t + dt
    } else if (this.state === "leap") {
      // In the air it can only turn itself: nose along the path, then feet first.
      const { pitch: wish } = this.want
      const a = this.flip ? 0 : tip(wish ?? clamp((s.carry ? base : 0) + Math.atan2(v[1], Math.abs(v[0]) + 60) * 0.6, -0.7, 1.4), wish === null ? 1.8 : 3) * 0.5
      const glide = 1 - clamp(this.wing.x) * (s.glide ?? 0)
      accel[0] = mad([0, -g * glide, -H.p[2] * 40 - H.v[2] * 8], n, -a)
      accel[1] = mad([0, -g * glide, -C.p[2] * 40 - C.v[2] * 8], n, a)
    }
    for (const [i, m] of [H, C].entries()) {
      m.v = mad(m.v, accel[i], dt)
      if (this.hold?.on === i) {
        const pull = mul(sub(this.hold.to, m.p), 22)
        const fast = len(pull)
        m.v = mix(m.v, fast > 1500 ? mul(pull, 1500 / fast) : pull, ease(45, dt))
      } else if (this.state === "held") m.v = mul(m.v, Math.exp(-2.2 * dt))
      m.p = mad(m.p, m.v, dt)
    }
    if (this.wall && this.wall.t >= this.wall.s) {
      const { out, turns } = this.wall
      this.leap(out, turns)
      this.chest.v = this.hips.v = out
      for (const l of this.legs) l.down = false
    }
    if (this.flip) this.tumble(dt, g)
    else this.tuck.to(0, dt)
  }

  /**
   * Nothing can be pushed against up here: the swing it took off with is all it
   * gets. Curling up spins it faster, stretching out slower, and that is how it
   * tries to come down on its feet.
   */
  private tumble(dt: number, g: number) {
    const f = this.flip!
    const { hips: H, chest: C, spec: s } = this
    const [c, v] = [mix(H.p, C.p, 0.5), mul(add(H.v, C.v), 0.5)]
    const drop = Math.max(0, c[1] - this.ground - (s.stand[0] + s.stand[1]) * 0.46)
    const left = (v[1] + Math.sqrt(v[1] * v[1] + 2 * g * drop)) / g
    const need = (f.to - f.a) / Math.max(0.04, left)
    this.tuck.to(clamp((1 - f.swing / need) / (1 - TUCKED)), dt)
    const w = f.swing / lerp(1, TUCKED, clamp(this.tuck.x))
    f.a += w * dt
    const F = frame(this.yaw)
    const d = mul(turn(F, Math.cos(f.a), Math.sin(f.a)), s.len / 2)
    const n = mul(turn(F, -Math.sin(f.a), Math.cos(f.a)), (s.len / 2) * w)
    H.p = sub(c, d)
    C.p = add(c, d)
    H.v = sub(v, n)
    C.v = add(v, n)
    // Everything attached goes round with it.
    const round = (p: V3) => add(c, spin(sub(p, c), F.r, w * dt))
    for (const l of [...this.legs, ...this.arms]) l.foot = round(l.foot)
    this.headO = spin(this.headO, F.r, w * dt)
    this.headV = spin(this.headV, F.r, w * dt)
    const hit = Math.min(H.p[1] - s.girth[0], C.p[1] - s.girth[1]) < this.ground
    if ((f.to - f.a) * Math.sign(f.to) < 0.28 || hit) {
      this.level()
      H.v = C.v = v
    }
  }

  /** The spine keeps its length, and the ledge keeps everyone on top. */
  private join(dt: number) {
    const { spec: s, hips: H, chest: C } = this
    const F = frame(this.yaw).f
    let d = sub(C.p, H.p)
    let along = Math.hypot(d[0], d[2]) * (d[0] * F[0] + d[2] * F[2] < 0 ? -1 : 1)
    if (along < 0 && !this.flip && Math.abs(d[1]) < s.len * 0.92) {
      // Tipped right over: the same body, described as facing the other way and upside down.
      this.yaw = wrap(this.yaw + Math.PI)
      this.roll.x = wrap(this.roll.x + Math.PI)
      along = -along
    }
    const face = frame(this.yaw).f
    const size = Math.max(1e-3, Math.hypot(along, d[1]))
    const want = s.len * this.now.stretch.x
    const goal: V3 = [(face[0] * along * want) / size, (d[1] * want) / size, (face[2] * along * want) / size]
    d = sub(goal, d)
    const [wh, wc] = this.hold ? (this.hold.on ? [1, 0] : [0, 1]) : [0.5, 0.5]
    for (const [m, k] of [
      [H, -wh],
      [C, wc],
    ] as const) {
      m.p = mad(m.p, d, k)
      m.v = mad(m.v, d, k / dt)
    }
    const [lo, hi] = this.span
    for (const [i, m] of [H, C].entries()) {
      const low = this.ground + s.girth[i] * 0.9
      if (m.p[1] < low && this.state !== "held") {
        m.p = withY(m.p, low)
        const bounce = m.v[1] < -140 ? -m.v[1] * 0.16 : Math.max(0, m.v[1])
        const rub = this.sliding ? 1 : this.state === "leap" || this.upright < 0.35 ? Math.exp(-5 * dt) : 1
        m.v = [m.v[0] * rub, bounce, m.v[2] * rub]
      }
      if (m.p[0] < lo || m.p[0] > hi) {
        const wall = m.p[0] < lo ? lo : hi
        const back = Math.sign(wall - m.p[0])
        m.p = [wall, m.p[1], m.p[2]]
        if (m.v[0] * back < 0) m.v = [this.state === "leap" ? -m.v[0] * 0.35 : 0, m.v[1], m.v[2]]
      }
    }
  }

  private trunk() {
    const { spec: s, now, hips: H, chest: C, gait: g } = this
    const d = sub(C.p, H.p)
    const pitch = this.flip ? 0 : Math.asin(clamp(d[1] / Math.max(1e-3, len(d)), -1, 1))
    const go = this.stride.x
    // A body lying on its back still bends around its own spine.
    const sway = Math.sin(TAU * this.clock)
    this.bend = now.bend.x + clamp(this.yawV * 0.13, -0.6, 0.6) + (s.weave ?? 0) * sway * go
    this.arch = now.arch.x + clamp(this.tuck.x) * 0.55 + (g.flex ?? 0) * go * Math.cos(TAU * (this.clock - 0.55))
    const spine = tipFrame(frame(this.yaw, pitch, this.roll.x + (s.waddle ?? 0) * sway * go), this.flip?.a ?? 0)
    this.hipsF = tipFrame(turnFrame(spine, -this.bend / 2), this.arch)
    this.chestF = tipFrame(turnFrame(spine, this.bend / 2), -this.arch)
  }
  bend = 0
  arch = 0

  // --------------------------------------------------------------------- legs

  private part(on: 0 | 1): [V3, Frame] {
    return on ? [this.chest.p, this.chestF] : [this.hips.p, this.hipsF]
  }
  private flat(on: 0 | 1) {
    return frame(this.yaw + (on ? 0.5 : -0.5) * this.bend)
  }

  private setJoint(leg: Leg) {
    const { on, at: j } = leg.spec
    const [p, f] = this.part(on)
    leg.joint = at(p, f, j[0], j[1], j[2] * leg.side)
  }

  /** Where the foot would stand if the body stopped here. */
  private home(leg: Leg): V3 {
    const { on, home, r } = leg.spec
    const { now } = this
    const f = home[0] + leg.reach * (on ? now.foreF.x : now.hindF.x)
    const out = home[1] + leg.reach * (on ? now.foreR.x : now.hindR.x)
    const p = at(leg.joint, this.flat(on), f, 0, out * leg.side)
    return [clamp(p[0], this.span[0] - 4, this.span[1] + 4), this.ground + r[3], p[2]]
  }

  /** The gait for this speed, blended from the nearest two. */
  private gaitAt(speed: number): Gait {
    const list = this.spec.gaits
    let i = list.findIndex((g) => g.speed >= speed)
    if (i < 0) i = list.length - 1
    if (i === 0) return list[0]
    const [a, b] = [list[i - 1], list[i]]
    const t = span(speed, a.speed, b.speed)
    const m = (k: "hz" | "duty" | "lift" | "bob") => lerp(a[k], b[k], t)
    return {
      speed,
      hz: m("hz"),
      duty: m("duty"),
      lift: m("lift"),
      bob: m("bob"),
      flex: lerp(a.flex ?? 0, b.flex ?? 0, t),
      phase: a.phase.map((p, k) => frac(p + (frac(b.phase[k] - p + 0.5) - 0.5) * smooth(t))),
    }
  }

  /** Furthest a foot can travel under the body in one step before its leg runs out. */
  private readonly travel: number

  /** Nobody can take longer steps than their legs allow: feet leave earlier, then quicker. */
  private withinReach(g: Gait, speed: number): Gait {
    if (speed * g.duty <= this.travel * g.hz) return g
    const hz = Math.min(g.hz * 1.35, Math.max(g.hz, (speed * 0.36) / this.travel))
    return { ...g, hz, duty: clamp((this.travel * hz) / speed, 0.24, g.duty) }
  }

  private walk(dt: number) {
    const { spec: s, want: w, legs } = this
    const v = this.v
    const speed = Math.abs(v[0])
    const pace = Math.abs(this.pace)
    const walking = this.state === "walk"
    this.gait = this.withinReach(this.gaitAt(Math.max(speed, pace * 0.6)), Math.max(speed, pace * 0.6))
    const g = this.gait
    const moving = walking && !s.hop && !this.sliding && (pace > 1.5 || speed > 9)
    if (moving && !this.striding) {
      // Start with whichever leg has been left furthest behind.
      const dir = Math.sign(w.vx || v[0])
      const last = legs.reduce((a, b) => ((this.home(b)[0] - b.foot[0]) * dir > (this.home(a)[0] - a.foot[0]) * dir ? b : a))
      this.clock = frac(g.phase[last.index] + g.duty)
    }
    this.striding = moving
    this.stride.to(moving ? 1 : 0, dt)
    if (moving) this.clock = frac(this.clock + g.hz * dt)
    if (s.hop) this.hop(dt)
    this.squat.to(this.hopLoad > 0 ? 0.42 : 0, dt)

    const swing = (1 - g.duty) / g.hz
    const stance = g.duty / g.hz
    let touched = 0
    for (const leg of legs) {
      this.setJoint(leg)
      leg.since += dt
      const { on, r } = leg.spec
      const low = this.ground + r[3]
      const home = this.home(leg)
      // Shoulders and hips slide along after their feet.
      const flat = this.flat(on)
      const trail = clamp(dot(sub(leg.foot, home), flat.f) * s.slide, -0.2 * leg.reach, 0.2 * leg.reach)
      if (walking) leg.joint = mad(leg.joint, flat.f, trail)

      // Hanging in the air by itself, it can still use its paws.
      if (leg.task && (walking || this.state === "held")) this.reach(leg, dt)
      else if (!walking || this.sliding || this.upright < 0.35 || (on === 1 && this.now.rear.x > 0.35)) {
        if (this.loose(leg, home, dt)) touched++
      } else if (leg.down) {
        leg.foot = withY(leg.foot, low)
        const far = dist(leg.joint, leg.foot) > leg.reach * 0.985
        const height = g.lift * leg.reach
        if (moving) {
          const t = frac(this.clock - g.phase[leg.index])
          if ((t >= g.duty && t < g.duty + (1 - g.duty) * 0.6 && leg.since > 0.05) || (far && leg.since > 0.06)) leg.lead(home, swing, height)
        } else {
          const off = Math.hypot(leg.foot[0] - home[0], leg.foot[2] - home[2])
          if ((off > leg.reach * 0.17 || far) && this.mayLift(leg)) {
            leg.lead(home, lerp(0.24, 0.12, w.tense), leg.reach * clamp(off / leg.reach, 0.08, 0.3) * 0.7)
          }
        }
      } else {
        // Aim for where the body will be halfway through the next stance.
        const lead = moving ? stance / 2 : 0.05
        const goal: V3 = [clamp(home[0] + v[0] * lead, this.span[0] - 4, this.span[1] + 4), low, home[2] + v[2] * lead]
        if (leg.t < 0.85) leg.aim = mix(leg.aim, goal, ease(26, dt))
        leg.t = Math.min(1, leg.t + dt / leg.dur)
        const t = leg.t
        const ahead = lerp(t, smooth(t), 0.8)
        const p = mix(leg.from, withY(leg.aim, low), ahead)
        leg.foot = withY(p, p[1] + Math.sin(Math.PI * t ** 0.85) * leg.lift)
        leg.toes = t < 0.35 ? -1.1 * smooth(t / 0.35) : lerp(-1.1, 0.35, smooth((t - 0.35) / 0.5)) * (1 - span(t, 0.9, 1))
        this.leash(leg)
        if (t >= 1 && leg.foot[1] <= low + 0.4) {
          leg.foot = withY(leg.foot, low)
          leg.plant()
          leg.toes = 0
          this.onStep(leg.foot, clamp(speed / 160 + 0.15))
        }
      }
      this.bendLeg(leg)
    }
    if (touched && this.state === "leap") this.touchdown()
    for (const arm of this.arms) this.holdArm(arm, dt)
  }

  private touchdown() {
    const fast = -this.v[1]
    this.state = "walk"
    this.landed = 0
    this.hopRest = 0
    this.effort = clamp(this.effort + 0.04)
    // Whatever is still in the air reaches for the ground next.
    for (const l of this.legs) if (!l.down) l.lead(this.home(l), 0.09, 0)
    this.onLand(withY(this.at, this.ground), fast)
  }

  private mayLift(leg: Leg) {
    const up = this.legs.filter((l) => !l.down)
    if (up.length >= Math.max(1, this.legs.length / 2)) return false
    // Never both legs of a pair, and never two neighbours on one side.
    return !up.some((l) => l.index === (leg.index ^ 1) || (l.side === leg.side && Math.abs(l.index - leg.index) === 2))
  }

  /** A foot can be no further away than its leg is long. */
  private leash(leg: Leg, most = 0.99) {
    const d = sub(leg.foot, leg.joint)
    const l = len(d)
    if (l > leg.reach * most) leg.foot = mad(leg.joint, d, (leg.reach * most) / l)
  }

  /** Legs that carry nothing: in a leap, on its back, or dangling. Returns true on touching the ground. */
  private loose(leg: Leg, home: V3, dt: number): boolean {
    const { on, home: h, r } = leg.spec
    const low = this.ground + r[3]
    const [, f] = this.part(on)
    const L = leg.reach
    const age = this.time - this.leapAt
    const v = this.v
    if (this.state === "leap" && leg.down && on === 0 && age < 0.1 && this.leapV > 0) {
      // Pushing off until the leg runs out.
      if (dist(leg.joint, leg.foot) < L * 0.985) return false
    }
    if (leg.down) {
      leg.down = false
      leg.since = 0
    }
    let goal: V3
    let hz = 4.5
    let sag = 0.2
    if (this.state === "held") {
      const kick = (0.25 + this.want.tense * 0.6) * Math.sin(this.time * (5 + this.want.tense * 9) + leg.index * 1.9)
      goal = add(leg.joint, [f.f[0] * L * (0.12 + kick * 0.3), -L * (0.82 - Math.abs(kick) * 0.2), f.r[2] * leg.side * 1.5])
      hz = 2.2
      sag = 0.6
    } else if (this.state === "leap") {
      const t = this.leapV > 0 ? clamp((this.leapV - v[1]) / (2 * this.leapV)) : 0.8
      const [a, b] = on ? [span(t, 0.25, 0.6), [0.2, -0.5, 0.42, -0.86]] : [span(t, 0.3, 0.75), [-0.62, -0.7, 0.34, -0.8]]
      const s = smooth(a)
      goal = at(leg.joint, f, lerp(b[0], b[2], s) * L + h[0] * s, lerp(b[1], b[3], s) * L, h[1] * leg.side)
      hz = 5.5
      if (this.wall) {
        // All fours flat against it.
        goal = [this.wall.x - this.wall.side * r[3], leg.joint[1] + L * (on ? 0.12 : -0.22), leg.joint[2] + h[1] * leg.side]
        hz = 13
      } else if (this.flip && this.upright < 0.75) goal = mix(goal, at(leg.joint, f, 0.12 * L, -0.42 * L, h[1] * leg.side), clamp(this.tuck.x * 1.3))
      else if (v[1] < 20) {
        // Coming down: reach for the spot it is about to stand on.
        const near = 1 - span(leg.joint[1] - low, L * 0.95, L * 1.5)
        goal = mix(goal, [home[0] + v[0] * 0.035, Math.max(low, leg.joint[1] - L * 0.97), home[2]], near)
        hz = lerp(hz, 12, near)
      }
    } else if (this.sliding) {
      goal = at(leg.joint, f, (on ? 0.5 : -0.8) * L, -0.3 * L, h[1] * leg.side + 1.2)
      goal = [goal[0], Math.max(goal[1], low + 0.6), goal[2]]
      hz = 3
    } else {
      // On its back, or up on its hind legs with the paws held in front.
      const wave = Math.sin(this.time * 3.1 + leg.index * 1.7) * 0.1 * (0.3 + this.want.tense)
      const upright = this.upright > 0.35
      goal = upright
        ? at(leg.joint, this.flat(1), L * (0.34 + wave), -L * 0.42, leg.side * 0.6)
        : at(leg.joint, f, L * (0.12 + wave), -L * (0.55 + wave), leg.side * L * 0.16)
      hz = 3
    }
    const w = TAU * hz
    const a = mad(mul(sub(goal, leg.foot), w * w), sub(leg.vel, v), -0.9 * w)
    leg.vel = mad(leg.vel, [a[0], a[1] - GRAVITY * sag, a[2]], dt)
    leg.foot = mad(leg.foot, leg.vel, dt)
    leg.toes = lerp(leg.toes, this.state === "leap" && v[1] < 0 ? 0.2 : -0.7, ease(10, dt))
    this.leash(leg)
    if (this.wall && (leg.foot[0] - (this.wall.x - this.wall.side * r[3])) * this.wall.side > 0) leg.foot = [this.wall.x - this.wall.side * r[3], leg.foot[1], leg.foot[2]]
    if (leg.foot[1] < low) {
      leg.foot = withY(leg.foot, low)
      if (leg.vel[1] < 0) leg.vel = withY(leg.vel, 0)
    }
    if (this.state !== "leap" || this.wall || age < 0.06 || leg.since < 0.05 || v[1] > 20 || this.upright < 0.35) return false
    if (leg.joint[1] - low > L * 0.93) return false
    // Close enough to stand on.
    if (leg.foot[1] > low + 1.2) return false
    leg.foot = withY(leg.foot, low)
    leg.toes = 0
    leg.plant()
    return true
  }

  /** Scratching, tapping, washing: the foot goes where the task says. */
  private reach(leg: Leg, dt: number) {
    const task = leg.task!
    leg.down = false
    const w = TAU * 7
    const a = mad(mul(sub(task.to, leg.foot), w * w * task.w), leg.vel, -1.5 * w)
    leg.vel = mad(leg.vel, a, dt)
    leg.foot = mad(leg.foot, leg.vel, dt)
    leg.toes = lerp(leg.toes, -0.3, ease(8, dt))
    this.leash(leg)
    leg.foot = withY(leg.foot, Math.max(leg.foot[1], this.ground + leg.spec.r[3]))
  }

  private bendLeg(leg: Leg) {
    const { on, bend, sprawl, bones, fold, r } = leg.spec
    const [, f] = this.part(on)
    const { side } = leg
    const hinge = norm(mad(mul(f.r, bend * (1 - sprawl)), f.f, -side * sprawl), f.r)
    const flat = Math.max(leg.spec.flat ?? 0, on === 0 && this.state === "walk" ? this.now.flat.x : 0) * (leg.down ? 1 : 0.4)
    const yawF = this.flat(on)
    const { knee, hock } = solve({
      joint: leg.joint,
      foot: leg.foot,
      bones,
      hinge,
      fold,
      flat,
      heel: norm(turn(yawF, -0.95, 0.3)),
      floor: this.ground + r[2] * 0.9,
      out: mul(f.r, side),
    })
    leg.knee = knee
    leg.hock = hock
  }

  private holdArm(arm: Leg, dt: number) {
    const [p, f] = this.part(1)
    const { at: j } = arm.spec
    arm.joint = at(p, f, j[0], j[1], j[2] * arm.side)
    const { rest: low, up = low } = this.spec.arms!
    const rest = mix(low, up, clamp(this.wing.x))
    const wave = drift(this.time * 2.2, arm.index + 3) * 0.6
    const goal = arm.task ? mix(at(arm.joint, f, rest[0], rest[1], rest[2] * arm.side), arm.task.to, arm.task.w) : at(arm.joint, f, rest[0], rest[1] + wave, rest[2] * arm.side)
    const w = TAU * 5
    arm.vel = mad(arm.vel, mad(mul(sub(goal, arm.foot), w * w), sub(arm.vel, this.v), -0.8 * w), dt)
    arm.foot = mad(arm.foot, arm.vel, dt)
    this.leash(arm)
    this.bendLeg(arm)
  }

  private hop(dt: number) {
    const h = this.spec.hop!
    if (this.state !== "walk" || this.upright < 0.6) {
      this.hopRest = this.hopLoad = 0
      return
    }
    this.hopRest += dt
    const pace = this.pace
    const far = span(Math.abs(pace), 4, this.spec.gaits.at(-1)!.speed)
    if (Math.abs(pace) < 2 || this.hopRest < lerp(h.rest[0], h.rest[1], far) || this.legs.filter((l) => l.down).length < 2) {
      this.hopLoad = 0
      return
    }
    this.hopLoad += dt
    if (this.hopLoad < h.load * lerp(1.2, 0.7, far)) return
    const g = GRAVITY * (this.spec.weight ?? 1)
    const vy = Math.sqrt(2 * g * lerp(h.low, h.high, far))
    this.hopLoad = 0
    this.leap([(Math.sign(pace) * lerp(h.near, h.far, far) * g) / (2 * vy), vy, 0])
  }

  // ------------------------------------------------- head, tail and the rest

  private carry(dt: number) {
    const { spec: s, want: w, now } = this
    const top = s.gaits.at(-1)!.speed
    this.effort = clamp(this.effort + ((Math.abs(this.v[0]) / top) ** 2 * 0.22 - 0.09) * dt)
    this.breath = frac(this.breath + lerp(0.28, 2.6, Math.max(this.effort, w.tense * 0.25)) * dt)

    const chestYaw = this.yaw + this.bend / 2
    this.headF = this.gaze.step(dt, this.flip ? { ...w, gaze: null } : w, chestYaw, this.head, this.roll.x * 0.8)
    const over = this.flip?.a ?? 0
    const side = frame(this.yaw).r
    if (over) this.headF = { f: spin(this.headF.f, side, over), u: spin(this.headF.u, side, over), r: spin(this.headF.r, side, over) }

    // The skull rides on the neck with its own inertia, so it stays level while the body bobs.
    this.neck = at(this.chest.p, this.chestF, ...s.neck.at)
    const lean = over ? 0 : Math.asin(clamp(this.chestF.f[1], -1, 1))
    const tip = s.neck.pitch + now.neck.x + lean * s.neck.follow
    const aside = chestYaw + clamp(wrap(this.gaze.yaw.x - chestYaw), -1.3, 1.3) * 0.5
    let goal = mul(frame(aside, tip).f, s.neck.len)
    if (over) goal = spin(goal, side, over)
    else if (this.upright < 0.35) goal = mul(this.chestF.f, s.neck.len)
    if (w.headTo) {
      const need = sub(w.headTo, add(this.neck, sub(this.nose, this.head)))
      const l = len(need)
      goal = mul(need, Math.min(1, (s.neck.len * 1.12) / Math.max(1e-3, l)))
    }
    goal = withY(goal, goal[1] - this.bob(1) * 0.8)
    const jolt = mul(sub(this.chest.v, this.lastV), 1 / dt)
    this.lastV = this.chest.v
    const push = mul(jolt, -0.35 * Math.min(1, 2600 / Math.max(1, len(jolt))))
    const k = TAU * (s.neck.hz * 1.5)
    this.headV = mad(this.headV, mad(mad(mul(sub(goal, this.headO), k * k), this.headV, -1.5 * k), push, 1), dt)
    this.headO = mad(this.headO, this.headV, dt)
    const l = len(this.headO)
    const fit = clamp(l, s.neck.len * 0.72, s.neck.len * 1.15)
    if (l !== fit) this.headO = mul(this.headO, fit / Math.max(1e-3, l))
    this.head = add(this.neck, this.headO)
    const low = this.ground + s.skull.r * 0.9
    if (this.head[1] < low) {
      this.head = withY(this.head, low)
      this.headO = sub(this.head, this.neck)
    }

    const loose = this.state !== "walk"
    this.wing.to(w.wings < 0 ? 0 : Math.max(w.wings, loose && (s.glide || s.arms) ? (this.state === "leap" ? 1 : 0.7) : 0), dt)
    this.flap = frac(this.flap + (this.state === "leap" ? 7 : loose ? 5 : 2.4) * dt)

    if (this.tail) this.swish(dt)
    if (this.ears.length) this.prick(dt)
  }

  private swish(dt: number) {
    const t = this.spec.tail!
    const { tail: w } = this.want
    const [lift, curl, wag] = [this.tailLift.to(w.lift, dt), this.tailCurl.to(w.curl, dt), this.tailWag.to(w.wag, dt)]
    this.wagAt = frac(this.wagAt + w.hz * dt)
    const root = at(this.hips.p, this.hipsF, ...t.at)
    const dir = turn(this.hipsF, -Math.cos(t.pitch + lift), Math.sin(t.pitch + lift))
    const up = turn(this.hipsF, Math.sin(t.pitch + lift), Math.cos(t.pitch + lift))
    const idle = drift(this.time * 0.8, 5) * 0.12
    // Curling up brings the tail around as well.
    const side = this.tailSide.to(w.side + this.now.bend.x * 1.1, dt)
    this.tail!.step(dt, {
      root,
      dir,
      up,
      curl: (u) => ((t.curl ?? 0) + curl) / t.n + drift(this.time * 0.6 + u * 1.5, 9) * 0.05,
      sway: (u) => (wag * Math.sin(TAU * (this.wagAt - u * 0.35)) * (1.4 - u) + idle) / (t.n * 0.45) + side / t.n,
      floor: (u) => this.ground + t.r * (1 - u * 0.4) * (t.ground ?? 1),
    })
  }

  private prick(dt: number) {
    const up = this.earUp.to(this.want.ears, dt)
    for (const [i, ear] of this.ears.entries()) {
      const e = this.spec.ears![i >> 1]
      const side = i & 1 ? -1 : 1
      const root = at(this.head, this.headF, e.at[0], e.at[1], e.at[2] * side)
      // A twitch now and then, each ear on its own.
      const twitch = Math.max(0, Math.sin(this.time * 1.7 + i * 2.6) * Math.sin(this.time * 0.61 + i * 4.1) - 0.86) * 5
      const back = clamp(-up) + twitch * 0.35
      const f = mix(e.up, e.back, clamp(back + (1 - clamp(up)) * 0.12))
      const dir = norm(turn(this.headF, f[0], f[1], f[2] * side))
      const droop = (e.droop ?? 0) * (1 - clamp(up) * 0.7) * (side > 0 ? 1 : 0.55)
      ear.step(dt, { root, dir, up: turn(this.headF, 0.9, -0.3, 0), curl: (t) => -droop * t, sway: () => 0 })
    }
  }
}
