import type { Species } from "."
import { eyes, limb } from "../anatomy"
import { Legged, type LeggedSpec } from "../legged"
import type { LegSpec } from "../leg"
import { at, lerp, mix } from "../math"

const leg = (f: number, out: number, home: readonly [number, number], bones: LegSpec["bones"], thick: number): LegSpec => ({
  on: 1,
  at: [f, -0.4, out],
  bones,
  r: [0.95 * thick, 0.66 * thick, 0.46 * thick, 0.27],
  bend: 1,
  sprawl: 1,
  fold: -0.5,
  home,
  paw: 0,
})

const spec: LeggedSpec = {
  len: 6.6,
  girth: [3.4, 2.9],
  stand: [8, 7.8],
  carry: "chest",
  legs: [
    leg(1.7, 2, [7.4, 7], [6.8, 6, 4.6], 1.1),
    leg(0.7, 2.2, [3.4, 8], [6, 5.6, 4.4], 0.88),
    leg(-0.6, 2.2, [-3.4, 8], [6, 5.6, 4.4], 0.88),
    leg(-1.7, 1.7, [-8.8, 5.2], [6.8, 6.6, 4.8], 0.92),
  ],
  arms: { spec: { on: 1, at: [2.4, -1.5, 0.9], bones: [1.3, 1.2, 0.5], r: [0.6, 0.55, 0.62, 0.72], bend: 1, sprawl: 0, fold: 0.2, home: [0, 0], paw: 0 }, rest: [1.2, -1.7, 0.4], up: [2, 1.2, 0.8] },
  gaits: [
    { speed: 20, hz: 2.2, duty: 0.6, phase: [0, 0.5, 0.52, 0.02, 0.08, 0.58, 0.6, 0.1], lift: 0.16, bob: 0.12 },
    { speed: 80, hz: 4.6, duty: 0.52, phase: [0, 0.5, 0.52, 0.02, 0.06, 0.56, 0.58, 0.08], lift: 0.18, bob: 0.2 },
    { speed: 190, hz: 7.5, duty: 0.42, phase: [0, 0.5, 0.5, 0, 0.04, 0.54, 0.54, 0.04], lift: 0.2, bob: 0.25 },
  ],
  accel: 1100,
  turn: 10,
  slide: 0,
  spring: 6,
  neck: { at: [1, 0.35, 0], len: 0.9, pitch: 0.1, follow: 1, hz: 7, yaw: 0.5, snap: true },
  skull: { r: 2.5, nose: 0.6 },
}

const FUZZ = 1
const LEG = 2
const FANG = 3
const BEAD = 4
const MARK = 5
const BANDED = 6
const CREAM = 7

export const spider: Species = {
  id: "spider",
  kind: "Spider",
  name: "Webster",
  accent: "#f4697a",
  size: 1.3,
  coats: [
    { base: "#401a22", gloss: 0.6 },
    { base: "#2f2a33", back: "#1c181f", backing: 0.7, belly: "#574b52", mark: "#6b5a62", pattern: "mottle", size: 0.6, marking: 0.3, fur: 0.7 },
    { base: "#3b3038", back: "#2a2229", fur: 0.6 },
    { base: "#2a4a4c", back: "#4b8f88", gloss: 0.9 },
    { base: "#0c0a0d", gloss: 1 },
    { base: "#e2495a", back: "#ff7d72", fur: 0.6 },
    { base: "#2c2730", mark: "#b59f8f", pattern: "bands", size: 0.36, marking: 0.42, fur: 0.5 },
    { base: "#e6d6c0", fur: 0.6 },
  ],
  make: (x, yaw) => new Legged(spec, x, yaw),
  draw(m, body, s) {
    const b = body as Legged
    const { hips: H, chest: C, hipsF: h, chestF: c, head: p, headF: f } = b
    const air = Math.sin(b.breath * 6.28) * 0.05
    // Abdomen, waist, and one big head-and-shoulders.
    m.cone(at(H.p, h, 1, 0.2), 2.7, at(H.p, h, -2.2, 0.7), 3.3 + air, FUZZ, { k: 1, up: h.u, u: [0, 4] })
    m.cone(at(H.p, h, -2.2, 0.7), 3.2 + air, at(H.p, h, -4.2, -0.2), 1.5, FUZZ, { k: 1.2, up: h.u, u: [4, 7] })
    m.cone(H.p, 0.9, C.p, 1.1, FUZZ, { k: 0.8 })
    m.cone(at(C.p, c, -1.1, 0), 2.5, at(C.p, c, 0.9, 0.2), 2.75, FUZZ, { k: 1.1, up: c.u, u: [0, 3] })
    m.ball(at(p, f, 0.35, 0.2), 2.5, FUZZ, { k: 1.4, up: f.u })
    // A red chevron on the back.
    for (const side of [1, -1]) m.paint(at(H.p, h, -0.8, 3.6, 0), 0.6, at(H.p, h, -3, 3.4, side * 1.5), 0.45, MARK, { k: 0.35 })
    m.paint(at(H.p, h, -3.1, 3.8, 0), 0.75, at(H.p, h, -3.6, 3.4, 0), 0.5, MARK, { k: 0.35 })
    for (const l of b.legs) limb(m, b, l, BANDED, { k: 0.6, thin: 1 })
    for (const a of b.arms) {
      m.cone(a.joint, 0.6, a.knee, 0.55, LEG, { k: 0.4 })
      m.cone(a.knee, 0.55, a.foot, 0.78, LEG, { k: 0.3 })
      m.ball(a.foot, 0.7, MARK, { k: 0.3, up: f.u })
    }
    const open = b.jaw.x
    for (const side of [1, -1]) {
      const top = at(p, f, 1.7, -1.6, side * 0.6)
      m.cone(top, 0.75, at(top, f, 0.5 + open * 0.7, -1.7 + open * 0.4, side * (0.05 + open * 0.8)), 0.35, FANG, { k: 0.2, up: f.f })
      // Four more pairs of eyes are watching.
      m.ball(at(p, f, 1.2, 1.5, side * 2.15), 0.62, BEAD, { k: 0.1, up: f.u })
      m.ball(at(p, f, 0.3, 2, side * 1.75), 0.5, BEAD, { k: 0.1, up: f.u })
      m.ball(mix(at(p, f, 0.3, 2, side * 1.75), at(p, f, 1.2, 1.5, side * 2.15), 0.45), 0.24, BEAD, { k: 0.05, up: f.u })
      m.paint(at(p, f, 2, -1.3, side * 0.3), 0.5, at(p, f, 1.2, -1.2, side * 2), 0.6, CREAM, { k: 0.35 })
      m.paint(at(p, f, 1.9, 2, side * 0.5), 0.35, at(p, f, 0.9, 2.2, side * 1.9), 0.4, CREAM, { k: 0.3 })
      // Tufts over the brow.
      m.cone(at(p, f, 1.5, 2, side * 0.7), 0.3, at(p, f, 1.1, 3.3 + lerp(0, 0.4, s.wide), side * 1.2), 0.08, LEG, { k: 0.4 })
    }
    eyes(m, b, { at: [1.8, 0.5, 1.22], r: 1.55, splay: 0.22, iris: "#5a2a3c", ring: 0.98, pupil: 0.7, slit: 1, white: "#0b0a0d", lid: "#2c232b" }, s.wide)
  },
}
