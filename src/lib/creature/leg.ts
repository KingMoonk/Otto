/** Limbs: three bones solved from the joint to a foot that stays where it is put. */
import { clamp, cross, dot, len, mad, mix, mul, norm, sub, type V3 } from "./math"

export interface LegSpec {
  /** 0 hangs from the hips, 1 from the chest. */
  on: 0 | 1
  /** The joint inside that part: forward, up, outwards. */
  at: V3
  bones: readonly [number, number, number]
  /** Thickness at joint, knee, hock and foot. */
  r: readonly [number, number, number, number]
  /** 1 bends forwards like a knee, -1 backwards like an elbow. */
  bend: 1 | -1
  /** 0 stands over its feet, 1 sprawls like a lizard. */
  sprawl: number
  /** How much the last bone folds away as the leg gets shorter. */
  fold: number
  /** Where the foot likes to be under the joint: forward, outwards. */
  home: readonly [number, number]
  paw: number
  /** 1 walks on the whole foot like a bear, 0 on the toes like a cat. */
  flat?: number
}

export interface Bend {
  knee: V3
  hock: V3
}

/**
 * Bends a limb so that it reaches from `joint` to `foot`. The hinge is the axis
 * the knee turns around, which keeps it from ever snapping to the other side.
 */
export function solve(o: {
  joint: V3
  foot: V3
  bones: LegSpec["bones"]
  hinge: V3
  fold: number
  /** Lay the last bone along `heel` instead, 0…1. */
  flat: number
  heel: V3
  /** Knees do not go through the ground; they swing out to this side. */
  floor: number
  out: V3
}): Bend {
  const [a, b, c] = o.bones
  const up = sub(o.joint, o.foot)
  const reach = Math.max(len(up), 1e-3)
  const dir = mul(up, 1 / reach)
  const ahead = norm(cross(dir, o.hinge))
  const tilt = o.fold * (1 - clamp(reach / (a + b + c))) ** 0.75
  let shank = mad(mul(dir, Math.cos(tilt)), ahead, -Math.sin(tilt))
  if (o.flat > 0) shank = norm(mix(shank, o.heel, o.flat))
  let hock = mad(o.foot, shank, c)
  if (hock[1] < o.floor) hock = [hock[0], o.floor, hock[2]]

  const down = sub(hock, o.joint)
  let d = Math.max(len(down), 1e-3)
  const h = mul(down, 1 / d)
  // A leg that is a touch too short stretches, rather than letting go of its foot.
  const s = Math.max(1, d / ((a + b) * 0.9995))
  const [A, B] = [a * s, b * s]
  d = Math.max(d, Math.abs(A - B) + 1e-3)
  const along = (A * A + d * d - B * B) / (2 * d)
  const off = Math.sqrt(Math.max(0, A * A - along * along))
  const mid = mad(o.joint, h, along)
  const e1 = norm(cross(o.hinge, h))
  let knee = mad(mid, e1, off)
  if (knee[1] < o.floor && off > 1e-3) {
    // Swing the knee around the line from joint to hock until it clears the ground.
    const e2 = cross(h, e1)
    const tall = Math.hypot(e1[1], e2[1])
    if (tall > 1e-3) {
      const peak = Math.atan2(e2[1], e1[1])
      const swing = Math.acos(clamp((o.floor - mid[1]) / (off * tall), -1, 1))
      const spot = (angle: number) => mad(mad(mid, e1, off * Math.cos(angle)), e2, off * Math.sin(angle))
      const [k1, k2] = [spot(peak + swing), spot(peak - swing)]
      knee = dot(sub(k1, mid), o.out) > dot(sub(k2, mid), o.out) ? k1 : k2
    }
  }
  return { knee, hock }
}

/** One leg of a living creature. */
export class Leg {
  readonly reach: number
  /** Joint, knee, hock and foot of the current step. */
  joint: V3 = [0, 0, 0]
  knee: V3 = [0, 0, 0]
  hock: V3 = [0, 0, 0]
  vel: V3 = [0, 0, 0]
  /** Standing on the ground. */
  down = true
  /** A step in progress: where from, where to, how far along. */
  from: V3 = [0, 0, 0]
  aim: V3 = [0, 0, 0]
  t = 1
  dur = 0.2
  lift = 0
  /** Seconds since it was last lifted or put down. */
  since = 1
  /** Toes up (positive) or down. */
  toes = 0
  /** Taken away from walking to do something else. */
  task: { to: V3; w: number } | null = null

  constructor(
    readonly spec: LegSpec,
    readonly side: 1 | -1,
    readonly index: number,
    public foot: V3,
  ) {
    this.reach = spec.bones[0] + spec.bones[1] + spec.bones[2]
  }

  lead(aim: V3, dur: number, lift: number) {
    this.down = false
    this.from = this.foot
    this.aim = aim
    this.t = 0
    this.dur = dur
    this.lift = lift
    this.since = 0
  }

  plant() {
    this.down = true
    this.t = 1
    this.since = 0
    this.vel = [0, 0, 0]
  }
}
