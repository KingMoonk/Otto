import type { Species } from "."
import { eyes, face, limb, muzzleHead, neck, tail, trunk } from "../anatomy"
import { Legged, type LeggedSpec } from "../legged"
import { at, clamp, lerp } from "../math"

const spec: LeggedSpec = {
  len: 14,
  girth: [2.8, 3],
  stand: [13, 12.6],
  legs: [
    { on: 0, at: [-0.4, -0.5, 1.6], bones: [5.4, 5.6, 4], r: [2.2, 1.15, 0.78, 0.86], bend: 1, sprawl: 0, fold: 1.25, home: [-1.5, 0], paw: 1.5 },
    { on: 1, at: [0.4, -1.4, 1.5], bones: [5, 5.9, 2.3], r: [1.6, 1, 0.78, 0.86], bend: -1, sprawl: 0, fold: 0.5, home: [0.5, -0.2], paw: 1.5 },
  ],
  gaits: [
    { speed: 24, hz: 1.45, duty: 0.67, phase: [0, 0.5, 0.25, 0.75], lift: 0.17, bob: 0.25 },
    { speed: 58, hz: 2.4, duty: 0.52, phase: [0, 0.5, 0.5, 0], lift: 0.24, bob: 0.6 },
    { speed: 170, hz: 3.3, duty: 0.3, phase: [0, 0.1, 0.52, 0.62], lift: 0.34, bob: 1, flex: 0.34 },
  ],
  accel: 520,
  turn: 7.5,
  slide: 0.24,
  neck: { at: [1.2, 1.1, 0], len: 5, pitch: 0.66, follow: 0.35, hz: 3.4, yaw: 1.5 },
  skull: { r: 3, nose: 1.9 },
  tail: { n: 10, len: 20, hz: [4, 2], drag: 5, gravity: 60, at: [-2.4, 1, 0], pitch: 0.35, r: 0.95, curl: 0.5 },
  ears: [{ n: 2, len: 3.9, hz: [10, 8], drag: 14, gravity: 40, at: [-0.4, 2, 1.65], up: [0.12, 0.93, 0.34], back: [-0.7, 0.15, 0.75] }],
}

const FUR = 1
const PALE = 2
const NOSE = 3
const INNER = 4
const RINGS = 5
const DARK = 6

export const cat: Species = {
  id: "cat",
  kind: "Cat",
  name: "Hex",
  accent: "#b8a2f5",
  size: 1.32,
  coats: [
    { base: "#8a3340", gloss: 0.5 },
    { base: "#79727c", back: "#3a363f", backing: 0.75, belly: "#cfc8cc", bellying: 0.85, mark: "#201d25", pattern: "stripes", size: 0.36, marking: 0.85, fur: 0.4 },
    { base: "#dcd5d6", fur: 0.4 },
    { base: "#b5626b", gloss: 0.6 },
    { base: "#c89a98", fur: 0.2 },
    { base: "#77707a", back: "#4a4550", mark: "#1d1a22", pattern: "bands", size: 0.3, marking: 0.9, fur: 0.45 },
    { base: "#29252e", fur: 0.3 },
  ],
  make: (x, yaw) => new Legged(spec, x, yaw),
  draw(m, body, s) {
    const b = body as Legged
    // An angry cat is a round cat.
    const fluff = 1 + clamp(b.puff.x) * 0.22
    trunk(m, b, FUR, [
      [-0.16, 2.3 * fluff, 0.1],
      [0.06, 2.9 * fluff],
      [0.45, 2.75 * fluff, 0.35],
      [0.82, 3.05 * fluff, 0.3],
      [1.1, 2.5, 0.1],
    ])
    neck(m, b, FUR, 2.4, 2.2)
    m.cone(at(b.chest.p, b.chestF, 2, -0.8), 1.9, at(b.head, b.headF, -0.4, -1.9), 1.3, PALE, { k: 1.4, up: b.chestF.u, u: [0, 5] })
    for (const leg of b.legs) {
      limb(m, b, leg, FUR)
      m.paint(leg.foot, 1.3, at(leg.foot, b.chestF, 1.2, 0), 1.1, PALE, { k: 0.5 })
    }
    tail(m, b, (t) => (t > 0.9 ? DARK : RINGS), (t) => lerp(1.12, 0.8, t) * lerp(1, 1.9, clamp(b.puff.x) * Math.sin(Math.min(1, t * 1.2 + 0.1) * Math.PI)))
    muzzleHead(m, b, {
      coat: FUR,
      skull: 3,
      snout: { len: 1.5, r: [1.65, 1.15], drop: 0.95, coat: PALE, k: 1 },
      jaw: { len: 2.9, r: [1, 0.75], coat: PALE },
      nose: { r: 0.42, coat: NOSE },
      cheek: { at: [0.2, -0.8, 1.7], r: 1.45, back: 1.4, coat: FUR },
      ear: { r: [1.65, 0.22], thin: 0.45, coat: FUR, inner: INNER },
    })
    const f = b.headF
    for (const side of [1, -1]) {
      m.paint(at(b.head, f, 1.2, 0.2, side * 2.9), 0.28, at(b.head, f, -0.8, -0.3, side * 3.1), 0.2, DARK, { k: 0.25 })
      m.paint(at(b.head, f, 1.6, 2.2, side * 0.75), 0.28, at(b.head, f, -0.6, 3, side * 0.9), 0.25, DARK, { k: 0.25 })
    }
    eyes(m, b, { at: face(3, 0.62, 0.16, 0.76), r: 1.16, splay: 0.42, iris: "#b6cf3e", ring: 0.96, pupil: 0.66, slit: 0.28, white: "#20200f", lid: "#4b4650" }, s.wide)
  },
}
