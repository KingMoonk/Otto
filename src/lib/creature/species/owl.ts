import type { Species } from "."
import { eyes, face, fan, limb, trunk, wing } from "../anatomy"
import { Legged, type LeggedSpec } from "../legged"
import { at, clamp, lerp, norm, turn } from "../math"

const spec: LeggedSpec = {
  len: 7.4,
  girth: [3, 3.7],
  stand: [7.4, 13.2],
  carry: "hips",
  legs: [{ on: 0, at: [0.5, -1.3, 1.7], bones: [2.8, 3.5, 2.7], r: [1.8, 1.3, 0.8, 0.7], bend: 1, sprawl: 0, fold: 1.2, home: [1.5, 0.1], paw: 0 }],
  gaits: [
    { speed: 14, hz: 1.4, duty: 0.6, phase: [0, 0.5], lift: 0.2, bob: 0 },
    { speed: 50, hz: 2, duty: 0.5, phase: [0, 0.5], lift: 0.2, bob: 0 },
    { speed: 140, hz: 2.4, duty: 0.4, phase: [0, 0.5], lift: 0.2, bob: 0 },
  ],
  hop: { near: 7, far: 60, low: 2, high: 20, load: 0.1, rest: [0.34, 0.12] },
  accel: 380,
  turn: 6,
  slide: 0,
  glide: 0.72,
  neck: { at: [1.6, 0.4, 0], len: 3.2, pitch: 1.2, follow: 0.15, hz: 4.2, yaw: 2.5, snap: true },
  skull: { r: 4, nose: 1 },
  ears: [{ n: 2, len: 3.7, hz: [9, 7], drag: 12, gravity: 30, at: [0.5, 2.7, 2.3], up: [0, 0.82, 0.55], back: [-0.5, 0.45, 0.7] }],
  tail: { n: 2, len: 5.6, hz: [7, 6], drag: 8, gravity: 40, at: [-2, 0.6, 0], pitch: 0.12, r: 1.2 },
}

const PLUME = 1
const BREAST = 2
const DISC = 3
const BEAK = 4
const WING = 5
const DARK = 6

export const owl: Species = {
  id: "owl",
  kind: "Owl",
  name: "Pip",
  accent: "#ee8d6b",
  size: 1.42,
  coats: [
    { base: "#7a2f38", gloss: 0.5 },
    { base: "#9a6a40", back: "#5a3c26", backing: 0.7, belly: "#e6cda3", bellying: 0.95, mark: "#3d281b", pattern: "feathers", size: 0.62, marking: 0.5, fur: 0.4, relief: "feathers" },
    { base: "#e2c79b", mark: "#6e4a2c", pattern: "feathers", size: 0.7, marking: 0.55, fur: 0.45, relief: "feathers" },
    { base: "#e9cfa4", fur: 0.3 },
    { base: "#4a4038", back: "#2e2823", gloss: 0.6 },
    { base: "#7a5233", back: "#4a3120", mark: "#d9b98a", pattern: "bands", size: 0.36, marking: 0.55, fur: 0.25, relief: "feathers" },
    { base: "#38261b", fur: 0.35 },
  ],
  make: (x, yaw) => new Legged(spec, x, yaw),
  draw(m, body, s) {
    const b = body as Legged
    const fluff = 1 + clamp(b.puff.x) * 0.2
    trunk(m, b, PLUME, [
      [-0.3, 2.2, -0.1],
      [0.02, 3.1 * fluff, 0],
      [0.5, 3.8 * fluff, 0.1],
      [1, 3.7 * fluff, 0],
      [1.3, 3, -0.1],
    ], { narrow: 0.98 })
    m.cone(at(b.hips.p, b.hipsF, 1, -1.2), 2.4 * fluff, at(b.chest.p, b.chestF, 0.6, -1.4), 2.8 * fluff, BREAST, { k: 1.2, up: norm(turn(b.chestF, 0, 1)), u: [0, 7] })
    for (const leg of b.legs) {
      limb(m, b, leg, BREAST, { k: 1.4, thin: 0.95 })
      fan(m, b, leg, DISC, { n: 3, len: 1.8, r: 0.4, spread: 1.3, claw: 0.7, clawCoat: BEAK })
    }
    for (const side of [1, -1] as const) wing(m, b, side, { root: [0.7, 0.5, 3], arm: [3.4, 3.2], fingers: [7.6, 8, 7.6, 6.6], r: 1.05, bone: PLUME, skin: WING, feather: 1.7 })
    if (b.tail) for (const k of [-0.9, 0, 0.9]) m.cone(at(b.tail.p[0], b.hipsF, 0, 0, k * 0.8), 1, at(b.tail.p[2], b.hipsF, 0, 0, k * 1.5), 0.75, WING, { k: 0.4, thin: [b.hipsF.u, 0.35], up: b.hipsF.u, u: [0, 5] })
    const { head: p, headF: f } = b
    const R = 4
    m.cone(at(p, f, -0.6, 0), R, at(p, f, 0.9, -0.1), R * 0.88, PLUME, { k: 1.4, up: f.u, u: [0, 4] })
    // The two discs that funnel sound to its ears.
    for (const side of [1, -1]) {
      const d = face(R, 0.5, 0.02, 0.7)
      m.ball(at(p, f, d[0], d[1], d[2] * side), 2.25, DISC, { k: 0.5, thin: [norm(turn(f, 1, 0.05, side * 0.42)), 0.42], up: f.u })
      m.paint(at(p, f, 3.6, 1.1, side * 0.35), 0.4, at(p, f, 1.9, 3.1, side * 2), 0.6, DARK, { k: 0.35 })
      const e = b.ears[side > 0 ? 0 : 1].p
      m.cone(e[0], 0.95, e[1], 0.7, DARK, { k: 0.6, up: f.u })
      m.cone(e[1], 0.7, e[2], 0.1, DARK, { k: 0.3, up: f.u })
    }
    const open = clamp(b.jaw.x)
    m.cone(at(p, f, 3.9, 0, 0), 0.62, at(p, f, 4.7, -1.5, 0), 0.16, BEAK, { k: 0.25, up: f.f })
    if (open > 0.05) m.cone(at(p, f, 3.7, -0.9), 0.45, at(p, f, 4.3 - open * 0.3, -1.6 - open * 1.1), 0.15, BEAK, { k: 0.15 })
    eyes(m, b, { at: face(R, 0.46, 0.06, 0.86), r: 1.34, splay: 0.3, iris: "#f39a2d", ring: 0.98, pupil: lerp(0.5, 0.56, s.wide), slit: 1, white: "#1c1208", lid: "#c39a68" }, s.wide)
  },
}
