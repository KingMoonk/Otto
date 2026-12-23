import type { Species } from "."
import { eyes, limb, muzzleHead, neck, trunk } from "../anatomy"
import { Legged, type LeggedSpec } from "../legged"
import { at } from "../math"

const spec: LeggedSpec = {
  len: 9.5,
  girth: [3.9, 3.1],
  stand: [7.4, 8.2],
  legs: [
    { on: 0, at: [0.3, -0.6, 2.2], bones: [5, 5.4, 4.6], r: [2.9, 1.5, 0.85, 0.9], bend: 1, sprawl: 0.12, fold: 1.1, home: [2.3, 0.6], paw: 1.2, flat: 1 },
    { on: 1, at: [0.4, -1.3, 1.5], bones: [3.2, 3.7, 1.2], r: [1.5, 0.95, 0.7, 0.75], bend: -1, sprawl: 0, fold: 0.4, home: [0.8, -0.2], paw: 1.1 },
  ],
  gaits: [
    { speed: 20, hz: 1.6, duty: 0.6, phase: [0, 0, 0.5, 0.5], lift: 0.16, bob: 0 },
    { speed: 70, hz: 2.4, duty: 0.45, phase: [0, 0, 0.5, 0.5], lift: 0.2, bob: 0 },
    { speed: 170, hz: 3, duty: 0.3, phase: [0, 0, 0.5, 0.5], lift: 0.3, bob: 0 },
  ],
  hop: { near: 8, far: 46, low: 2.6, high: 11, load: 0.09, rest: [0.2, 0.05] },
  accel: 420,
  turn: 8,
  slide: 0.1,
  neck: { at: [1.4, 1.3, 0], len: 4.6, pitch: 0.95, follow: 0.35, hz: 3.8, yaw: 1.3 },
  skull: { r: 2.9, nose: 2.2 },
  ears: [{ n: 4, len: 10.5, hz: [6, 2.6], drag: 7, gravity: 160, zeta: 0.3, at: [-0.9, 2.1, 0.95], up: [-0.22, 0.96, 0.2], back: [-0.93, 0.32, 0.22], droop: 0.12 }],
}

const FUR = 1
const PALE = 2
const NOSE = 3
const INNER = 4
const EAR = 5
const SCUT = 6

export const bunny: Species = {
  id: "bunny",
  kind: "Bunny",
  name: "Clover",
  accent: "#f6d3a8",
  size: 1.42,
  coats: [
    { base: "#8a3a40", gloss: 0.4 },
    { base: "#a98a68", back: "#6e543b", backing: 0.7, belly: "#e8dccb", bellying: 0.9, mark: "#4e3b2a", pattern: "mottle", size: 0.7, marking: 0.35, fur: 0.65 },
    { base: "#eadfce", fur: 0.6 },
    { base: "#a4636a", gloss: 0.5 },
    { base: "#d59e92", fur: 0.15 },
    { base: "#94775a", back: "#5a4330", fur: 0.35 },
    { base: "#f7f1e6", fur: 1.1 },
  ],
  make: (x, yaw) => new Legged(spec, x, yaw),
  draw(m, body, s) {
    const b = body as Legged
    trunk(m, b, FUR, [
      [-0.2, 3, 0.4],
      [0.08, 3.95, -0.1],
      [0.45, 3.9, -0.5],
      [0.85, 3.1, -0.1],
      [1.12, 2.5, 0],
    ], { narrow: 0.86 })
    neck(m, b, FUR, 2.5, 2.2)
    m.cone(at(b.chest.p, b.chestF, 1.6, -0.8), 2, at(b.head, b.headF, -0.6, -1.7), 1.4, PALE, { k: 1.4, up: b.chestF.u, u: [0, 5] })
    m.ball(at(b.hips.p, b.hipsF, -4, 1.2), 1.65, SCUT, { k: 0.7 })
    for (const leg of b.legs) limb(m, b, leg, FUR, { thin: leg.spec.on ? 0.85 : 0.7, k: 2.4 })
    muzzleHead(m, b, {
      coat: FUR,
      skull: 2.9,
      snout: { len: 1.6, r: [1.9, 1.3], drop: 0.6, coat: FUR },
      jaw: { len: 2.8, r: [1.1, 0.8], coat: PALE },
      nose: { r: 0.42, coat: NOSE },
      cheek: { at: [0.3, -0.9, 1.4], r: 1.6, back: 1, coat: PALE },
      ear: { r: [1.05, 0.5], thin: 0.5, coat: EAR, inner: INNER },
    })
    const f = b.headF
    for (const side of [1, -1]) m.paint(at(b.head, f, 1.1, 0.6, side * 2.2), 1.45, at(b.head, f, 0.2, 0.5, side * 2.4), 1.2, PALE, { k: 0.5 })
    eyes(m, b, { at: [0.95, 0.6, 1.95], r: 1.22, splay: 1.05, iris: "#4b2a17", ring: 0.98, pupil: 0.62, slit: 1, white: "#1d120b", lid: "#8a6e50" }, s.wide)
  },
}
