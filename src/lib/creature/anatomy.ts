/** Building blocks for dressing a skeleton: trunk, limbs, tail and heads. */
import type { Body, Intent } from "./body"
import type { Leg } from "./leg"
import type { Legged } from "./legged"
import { at, clamp, type Frame, frame, lerp, mad, mix, mul, norm, smooth, sub, TAU, tipFrame, turn, turnFrame, type V3 } from "./math"
import { curve, type Model, type Shape } from "./model"

/** The trunk along the spine: position (0 hips, 1 shoulders), radius, and how far it hangs below the spine. */
export type Rib = readonly [t: number, r: number, drop?: number]

export function trunk(m: Model, b: Legged, coat: number, ribs: readonly Rib[], o: { narrow?: number; k?: number; breath?: number } = {}) {
  const { hips: H, chest: C, hipsF: h, chestF: c, spec } = b
  const reach = spec.len
  const ts = ribs.map((r) => r[0])
  const line = curve(H.p, mul(h.f, reach), C.p, mul(c.f, reach), ts)
  const air = Math.sin(b.breath * TAU) * (o.breath ?? 0.035) * (1 + b.effort)
  const ups = ts.map((t) => norm(mix(h.u, c.u, clamp(t))))
  const points = line.map((p, i) => mad(p, ups[i], -(ribs[i][2] ?? 0)))
  const size = (i: number) => ribs[i][1] * (1 + air * Math.max(0, 1 - Math.abs(ts[i] - 0.68) * 2.6))
  for (let i = 0; i + 1 < ribs.length; i++) {
    const up = norm(mix(ups[i], ups[i + 1], 0.5))
    const side = norm(mix(h.r, c.r, clamp((ts[i] + ts[i + 1]) / 2)))
    m.cone(points[i], size(i), points[i + 1], size(i + 1), coat, {
      k: o.k ?? 1.6,
      thin: [side, o.narrow ?? 0.82],
      up,
      u: [ts[i] * spec.len, ts[i + 1] * spec.len],
    })
  }
  return points
}

/** The direction the toes point in, given how far the foot is tipped. */
export function toes(b: Legged, leg: Leg): V3 {
  const f = tipFrame(frame(b.yaw + (leg.spec.on ? 0.5 : -0.5) * b.bend), b.over)
  if (leg.down) return f.f
  return norm(turn(f, Math.cos(leg.toes), Math.sin(leg.toes)))
}

export function limb(m: Model, b: Legged, leg: Leg, coat: number, o: { paw?: number; k?: number; thin?: number } = {}) {
  const { r, bones, paw } = leg.spec
  const f = leg.spec.on ? b.chestF : b.hipsF
  // The outside of a leg has the colour of the back, the inside that of the belly.
  const up = norm(mad(mul(f.r, leg.side * 0.8), f.u, 0.6))
  const [a, c] = [bones[0], bones[0] + bones[1]]
  m.cone(leg.joint, r[0], leg.knee, r[1], coat, { k: o.k ?? 2.2, thin: [f.r, o.thin ?? 0.78], u: [0, a], up })
  m.cone(leg.knee, r[1], leg.hock, r[2], coat, { k: 0.9, u: [a, c], up })
  m.cone(leg.hock, r[2], leg.foot, r[3] * 0.92, o.paw ?? coat, { k: 0.6, u: [c, c + bones[2]], up })
  if (!paw) return
  const way = toes(b, leg)
  const tip = mad(leg.foot, way, paw)
  m.cone(mad(leg.foot, way, -r[3] * 0.25), r[3], [tip[0], Math.max(tip[1], b.ground + r[3] * 0.82), tip[2]], r[3] * 0.8, o.paw ?? coat, { k: 0.5 })
}

/** Toes fanned out from the foot. */
export function fan(m: Model, b: Legged, leg: Leg, coat: number, o: { n: number; len: number; r: number; spread: number; claw?: number; clawCoat?: number; out?: number }) {
  const f = tipFrame(frame(b.yaw + (leg.spec.on ? 0.5 : -0.5) * b.bend + (o.out ?? 0) * leg.side), b.over)
  const tip = leg.down ? 0 : leg.toes
  const low = b.ground + o.r * 0.8
  for (let i = 0; i < o.n; i++) {
    const a = (o.n > 1 ? i / (o.n - 1) - 0.5 : 0) * o.spread
    const way = norm(turn(f, Math.cos(a) * Math.cos(tip), Math.sin(tip), Math.sin(a)))
    const long = o.len * (1 - Math.abs(a / Math.max(0.1, o.spread)) * 0.35)
    const end = mad(leg.foot, way, long)
    const p: V3 = [end[0], Math.max(low, end[1]), end[2]]
    m.cone(leg.foot, o.r * 1.15, p, o.r * 0.8, coat, { k: 0.45 })
    if (o.claw) {
      const q = mad(p, way, o.claw)
      m.cone(p, o.r * 0.62, [q[0], Math.max(b.ground + 0.1, q[1] - o.claw * 0.25), q[2]], 0.08, o.clawCoat ?? coat, { k: 0.1 })
    }
  }
}

/** Points on the skin along the back, with the direction that sticks out there. */
export function crest(b: Legged, from: number, to: number, n: number, high: number): { p: V3; up: V3; way: V3 }[] {
  const { hips: H, chest: C, hipsF: h, chestF: c, spec } = b
  const ts = Array.from({ length: n }, (_, i) => lerp(from, to, n > 1 ? i / (n - 1) : 0))
  const line = curve(H.p, mul(h.f, spec.len), C.p, mul(c.f, spec.len), ts)
  return line.map((p, i) => {
    const t = clamp(ts[i])
    const up = norm(mix(h.u, c.u, t))
    return { p: mad(p, up, high), up, way: norm(mix(h.f, c.f, t)) }
  })
}

export function spike(m: Model, o: { p: V3; up: V3; way: V3 }, size: number, coat: number, lean = 0.55, thick = 0.42) {
  const tip = mad(mad(o.p, o.up, size), o.way, -size * lean)
  m.cone(mad(o.p, o.up, -size * 0.25), size * thick, tip, 0.1, coat, { k: 0.25, up: o.up, u: [0, size] })
}

export interface ReptileLook {
  coat: number
  under: number
  skull: number
  snout: { len: number; r: readonly [number, number]; drop: number; dip?: number }
  jaw: { len: number; r: readonly [number, number]; drop?: number }
  brow?: { at: V3; len: number; r: number; coat: number }
  nostril?: number
  teeth?: { n: number; size: number; coat: number }
  tongue?: { len: number; r: number; coat: number; fork?: boolean }
  horns?: { at: V3; dir: V3; len: number; r: number; coat: number; bend?: number }[]
}

/** Lizards, dinosaurs, dragons: a wedge of a head with a proper jaw. Returns the tip of the snout. */
export function reptileHead(m: Model, b: HeadOf, o: ReptileLook): V3 {
  const { head: p, headF: f } = b
  const R = o.skull
  const up = f.u
  const s = o.snout
  const open = clamp(b.jaw.x, -0.1, 1.2)
  // The upper half tips up a little as the jaw drops.
  const uf = tipFrame(f, open * 0.16)
  m.cone(at(p, f, -R * 0.35, 0), R * 0.96, at(p, f, R * 0.3, 0), R * 0.94, o.coat, { k: 1.4, up, u: [0, R] })
  const root = at(p, uf, R * 0.5, -s.drop)
  const tip = at(p, uf, R * 0.5 + s.len, -s.drop - (s.dip ?? s.len * 0.12))
  m.cone(root, s.r[0], tip, s.r[1], o.coat, { k: 1.2, up, u: [R, R + s.len] })
  const jf = tipFrame(f, -open * 0.6 - 0.05)
  const hinge = at(p, f, 0, -s.drop - s.r[0] * 0.5 - (o.jaw.drop ?? 0))
  if (open > 0.05) m.cone(at(hinge, jf, R * 0.4, 0.3), s.r[0] * 0.55, at(hinge, jf, o.jaw.len * 0.9, 0.35), s.r[1] * 0.6, MOUTH, { k: 0 })
  m.cone(hinge, o.jaw.r[0], at(hinge, jf, o.jaw.len, 0), o.jaw.r[1], o.under, { k: 0.35, up })
  if (o.brow) {
    const w = o.brow
    for (const side of [1, -1]) {
      const a = at(p, uf, w.at[0], w.at[1], w.at[2] * side)
      m.cone(a, w.r, at(a, uf, -w.len, w.len * 0.14, side * w.len * 0.12), w.r * 0.6, w.coat, { k: 0.5, up })
    }
  }
  if (o.nostril) for (const side of [1, -1]) m.paint(at(tip, uf, s.r[1] * 0.45, s.r[1] * 0.55, side * s.r[1] * 0.5), 0.12, at(tip, uf, s.r[1] * 0.2, s.r[1] * 0.75, side * s.r[1] * 0.55), 0.2, MOUTH, { k: 0.25 })
  if (o.teeth && open > 0.02) {
    const t = o.teeth
    for (const side of [1, -1]) {
      for (let i = 0; i < t.n; i++) {
        const k = 0.35 + (0.62 * i) / Math.max(1, t.n - 1)
        const r = lerp(s.r[0], s.r[1], k)
        const q = at(root, uf, s.len * k, -r * 0.62 - s.len * 0.12 * k, side * r * 0.62)
        m.cone(q, t.size * 0.42, at(q, uf, -0.1, -t.size * (i % 2 ? 0.75 : 1)), 0.08, t.coat, { k: 0 })
      }
    }
  }
  for (const h of o.horns ?? []) {
    for (const side of [1, -1]) {
      const a = at(p, uf, h.at[0], h.at[1], h.at[2] * side)
      const d = turn(uf, h.dir[0], h.dir[1], h.dir[2] * side)
      const c = mad(a, d, h.len * 0.55)
      m.cone(a, h.r, c, h.r * 0.68, h.coat, { k: 0.3, up, u: [0, h.len * 0.55] })
      m.cone(c, h.r * 0.68, mad(mad(c, d, h.len * 0.45), uf.u, h.len * (h.bend ?? 0.2)), 0.12, h.coat, { k: 0.1, up, u: [h.len * 0.55, h.len] })
    }
  }
  if (o.tongue && b.tongue.x > 0.03) {
    const from = at(hinge, jf, o.jaw.len * 0.7, 0.35)
    tongue(m, from, b.want.tongueTo ?? at(from, f, o.tongue.len, -o.tongue.len * 0.18 + Math.sin(b.time * 38) * 0.5), b.tongue.x, o.tongue.r, o.tongue.coat, f, o.tongue.fork)
  }
  return tip
}

export function tongue(m: Model, from: V3, to: V3, out: number, r: number, coat: number, f: Frame, fork = false) {
  const end = mix(from, to, clamp(out, 0, 1.05))
  const mid = mad(mix(from, end, 0.5), f.u, out * 0.35)
  m.cone(from, r * 0.8, mid, r * 0.7, coat, { k: 0.2 })
  if (!fork) return m.cone(mid, r * 0.7, end, r * 1.05, coat, { k: 0.2 })
  m.cone(mid, r * 0.7, end, r * 0.6, coat, { k: 0.2 })
  for (const side of [1, -1]) m.cone(end, r * 0.55, at(end, f, 1.1, 0.15, side * 0.75), r * 0.25, coat, { k: 0.1 })
}

export interface WingLook {
  /** Shoulder on the chest, and the two arm bones. */
  root: V3
  arm: readonly [number, number]
  fingers: readonly number[]
  r: number
  bone: number
  skin: number
  /** Feathers instead of a membrane: how wide they are. */
  feather?: number
}

/** A wing that really folds: elbow back, wrist forward, fingers along the flank. */
export function wing(m: Model, b: Legged, side: 1 | -1, o: WingLook) {
  const open = clamp(b.wing.x, 0, 1.1)
  const t = smooth(open)
  const beat = open * Math.sin(TAU * b.flap) * (b.state === "walk" ? 0.12 : 0.55) - open * 0.05
  const f = b.chestF
  const [c, s] = [Math.cos(beat), Math.sin(beat)]
  const way = (shut: V3, wide: V3) => {
    const d = mix(shut, wide, t)
    return norm(turn(f, d[0], d[1] * c - d[2] * s, (d[2] * c + d[1] * s) * side))
  }
  const S = at(b.chest.p, f, o.root[0], o.root[1], o.root[2] * side)
  const E = mad(S, way([-0.82, 0.3, 0.3], [-0.35, 0.78, 0.5]), o.arm[0])
  const W = mad(E, way([0.72, -0.05, 0.22], [0.3, 0.85, 0.42]), o.arm[1])
  const n = o.fingers.length
  const tips = o.fingers.map((l, i) => {
    const k = n > 1 ? i / (n - 1) : 0
    return mad(W, way([-0.97, 0.1 - k * 0.42, 0.06], mix([-0.15, 0.92, 0.38], [-0.98, -0.12, 0.2], k)), l * lerp(0.86, 1, t))
  })
  const flat = norm(turn(f, 0, lerp(0.15, -0.35, t), side))
  if (o.feather) {
    const w = o.feather
    m.cone(S, o.r * 1.5, E, o.r * 1.3, o.bone, { k: 1.2, thin: [flat, 0.6], up: f.u, u: [0, 3] })
    m.cone(E, o.r * 1.3, W, o.r * 1.1, o.bone, { k: 0.9, thin: [flat, 0.6], up: f.u, u: [3, 6] })
    for (const [i, tip] of tips.entries()) m.cone(mix(W, E, (i / n) * 0.75), w * 0.75, tip, w * 0.42, o.skin, { k: 0.35, thin: [flat, 0.3], up: norm(turn(f, 0.2, 1, side * 0.4)), u: [0, 6] })
    return
  }
  m.cone(S, o.r * 1.5, E, o.r, o.bone, { k: 0.7, up: f.u })
  m.cone(E, o.r, W, o.r * 0.8, o.bone, { k: 0.4, up: f.u })
  for (const [i, tip] of tips.entries()) {
    m.cone(W, o.r * 0.62, tip, 0.14, o.bone, { k: 0.25, up: f.u })
    const next = tips[i + 1]
    if (next) m.sheet(W, tip, next, 0.12, o.skin, { k: 0.15, up: flat })
  }
  m.sheet(W, tips[n - 1], E, 0.12, o.skin, { k: 0.15, up: flat })
}

export function tail(m: Model, b: Legged, coat: number | ((t: number) => number), r: (t: number) => number, o: Shape & { soft?: (t: number) => number } = {}) {
  if (!b.tail) return
  m.tube(b.tail.p, r, coat, { up: b.hipsF.u, from: 0, soft: (t) => lerp(1.8, 0.35, clamp(t * 2.5)), ...o })
}

export function neck(m: Model, b: Legged, coat: number, r0: number, r1: number, o: Shape = {}) {
  m.cone(b.neck, r0, mad(b.head, b.headF.f, -b.spec.skull.r * 0.25), r1, coat, { k: 1.8, up: b.chestF.u, u: [b.spec.len, b.spec.len + b.spec.neck.len], ...o })
}

/** A spot on the face of a round skull: angle outwards, angle up, and depth (1 is on the skin). */
export const face = (R: number, out: number, up: number, depth = 1): V3 => {
  const d = R * 0.9 * depth
  return [R * 0.35 + d * Math.cos(out) * Math.cos(up), d * Math.sin(up) - R * 0.06, d * Math.sin(out) * Math.cos(up)]
}

/** What a head needs to know about the body it sits on. */
export interface HeadOf {
  head: V3
  headF: Frame
  jaw: { x: number }
  tongue: { x: number }
  want: Intent
  time: number
}

export interface EyeLook {
  /** Position on the skull: forward, up, outwards. */
  at: V3
  r: number
  /** How far each eye points away from straight ahead, in radians. */
  splay: number
  iris: string
  ring?: number
  pupil?: number
  slit?: number
  white?: string
  lid: string
}

/** Both eyes. `wide` is how excited the animal is: pupils grow with it. */
export function eyes(m: Model, b: Pick<Body, "head" | "headF" | "eyes">, e: EyeLook, wide = 0) {
  const { yaw, pitch, lids } = b.eyes
  const roll = b.headF
  for (const side of [1, -1]) {
    const out = turnFrame(roll, e.splay * side)
    m.eye({
      p: at(b.head, b.headF, e.at[0], e.at[1], e.at[2] * side),
      r: e.r,
      frame: out,
      look: [yaw * 0.75, pitch * 0.8],
      open: lids,
      iris: e.iris,
      ring: e.ring ?? 0.8,
      pupil: (e.pupil ?? 0.42) * (0.85 + wide * 0.55),
      slit: Math.sign(e.slit ?? 1) * lerp(Math.abs(e.slit ?? 1), 1, wide * 0.7),
      white: e.white ?? "#efe9dc",
      lid: e.lid,
    })
  }
}

export interface MuzzleLook {
  coat: number
  skull: number
  /** Snout: how long, thickness at both ends, how far it sits below the middle, coat. */
  snout: { len: number; r: readonly [number, number]; drop: number; coat: number; k?: number }
  jaw: { len: number; r: readonly [number, number]; coat: number; drop?: number }
  nose: { r: number; coat: number }
  cheek?: { at: V3; r: number; back: number; coat: number }
  ear?: { r: readonly [number, number]; thin: number; coat: number; inner: number; tip?: number }
}

/** Dogs, cats, bears, rabbits: a round skull with a muzzle, a jaw that opens, and ears. */
export function muzzleHead(m: Model, b: Legged, o: MuzzleLook) {
  const { head: p, headF: f } = b
  const R = o.skull
  const up = f.u
  m.cone(at(p, f, -R * 0.22, 0), R, at(p, f, R * 0.35, -R * 0.06), R * 0.9, o.coat, { k: 1.5, up, u: [0, R] })
  const s = o.snout
  const root = at(p, f, R * 0.55, -s.drop)
  const tip = at(p, f, R * 0.55 + s.len, -s.drop - s.len * 0.1)
  m.cone(root, s.r[0], tip, s.r[1], s.coat, { k: s.k ?? 1.3, up, u: [R, R + s.len] })
  // The jaw swings from just under the cheekbone.
  const open = b.jaw.x * 0.62
  const jf = tipFrame(f, -open - 0.06)
  const hinge = at(p, f, R * 0.3, -s.drop - s.r[0] * 0.42 - (o.jaw.drop ?? 0))
  if (open > 0.04) m.cone(at(hinge, jf, R * 0.3, 0.25), s.r[0] * 0.5, at(hinge, jf, o.jaw.len * 0.92, 0.25), s.r[1] * 0.62, MOUTH, { k: 0 })
  m.cone(hinge, o.jaw.r[0], at(hinge, jf, o.jaw.len, 0), o.jaw.r[1], o.jaw.coat, { k: 0.45, up })
  m.ball(at(tip, f, s.r[1] * 0.62, s.r[1] * 0.5), o.nose.r, o.nose.coat, { k: 0.2 })
  if (o.cheek) {
    const c = o.cheek
    for (const side of [1, -1]) {
      const from = at(p, f, c.at[0], c.at[1], c.at[2] * side)
      m.cone(from, c.r, at(from, f, -c.back, -c.back * 0.35, side * c.back * 0.25), c.r * 0.35, c.coat, { k: 1.1, up, u: [0, c.back] })
    }
  }
  if (o.ear) for (const [i, ear] of b.ears.slice(0, 2).entries()) earFlap(m, b, ear.p, i ? -1 : 1, o.ear)
}

export function earFlap(m: Model, b: Legged, p: readonly V3[], side: 1 | -1, e: NonNullable<MuzzleLook["ear"]>) {
  const f = b.headF
  // The opening faces forwards and a little outwards.
  const open = norm(turn(f, 0.8, 0.1, side * 0.6))
  const n = p.length - 1
  for (let i = 0; i < n; i++) {
    const [r0, r1] = [lerp(e.r[0], e.r[1], i / n), lerp(e.r[0], e.r[1], (i + 1) / n)]
    m.cone(p[i], r0, p[i + 1], r1, e.tip !== undefined && i === n - 1 ? e.tip : e.coat, { k: i ? 0.5 : 0.9, thin: [open, e.thin], u: [i, i + 1] })
  }
  const way = sub(p[n], p[0])
  m.paint(mad(mad(p[0], way, 0.12), open, 0.55), e.r[0] * 0.62, mad(mad(p[0], way, 0.8), open, 0.45), e.r[1] * 0.4, e.inner, { k: 0.35, thin: [open, 0.7] })
}

/** Every species keeps the inside of its mouth in this slot. */
export const MOUTH = 0
