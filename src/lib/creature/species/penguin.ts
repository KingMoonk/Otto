import type { Species } from "."
import { eyes, face, fan, limb, trunk } from "../anatomy"
import { Legged, type LeggedSpec } from "../legged"
import { at, clamp, mix, norm, tipFrame, turn } from "../math"
import { curve } from "../model"

const spec: LeggedSpec = {
  len: 8.6,
  girth: [3.6, 3.5],
  stand: [5.2, 13.4],
  carry: "hips",
  legs: [{ on: 0, at: [0.3, -0.9, 1.6], bones: [2.2, 2.7, 1.7], r: [1.8, 1.3, 0.8, 0.7], bend: 1, sprawl: 0, fold: 1, home: [0.9, 0.2], paw: 0 }],
  arms: { spec: { on: 1, at: [0.2, 0.5, 2.9], bones: [3.6, 3.7, 0.8], r: [1.1, 1.1, 0.8, 0.5], bend: -1, sprawl: 0.4, fold: 0.2, home: [0, 0], paw: 0 }, rest: [-7.3, 0.9, 1.3], up: [-3.4, 5.6, 3.4] },
  gaits: [
    { speed: 14, hz: 1.45, duty: 0.6, phase: [0, 0.5], lift: 0.16, bob: 0.3 },
    { speed: 40, hz: 2.8, duty: 0.54, phase: [0, 0.5], lift: 0.2, bob: 0.5 },
    { speed: 80, hz: 4.2, duty: 0.46, phase: [0, 0.5], lift: 0.24, bob: 0.6 },
  ],
  accel: 260,
  turn: 5,
  slide: 0.05,
  waddle: 0.17,
  neck: { at: [1.9, 0.5, 0], len: 4.9, pitch: 1.3, follow: 0.12, hz: 3, yaw: 1.7 },
  skull: { r: 2.15, nose: 3.2 },
}

const PLUME = 1
const BREAST = 2
const HOOD = 3
const GOLD = 4
const FOOT = 5
const BILL = 6
const STRIPE = 7
const FLIPPER = 8
const DAWN = 9

/** Built like an emperor: slate back, a dark seam down the side, and gold behind the ears. */
export const penguin: Species = {
  id: "penguin",
  kind: "Penguin",
  name: "Waddles",
  accent: "#7accf2",
  size: 1.4,
  coats: [
    { base: "#8a4a4c", gloss: 0.3 },
    { base: "#1b2029", back: "#5d6c80", backing: 0.95, belly: "#ece9df", bellying: 1, crisp: 0.9, gloss: 0.05, relief: "feathers", grain: 1.5, depth: 0.42 },
    { base: "#ece9df", gloss: 0.04, relief: "fur", grain: 1.2, depth: 0.35 },
    { base: "#191c23", back: "#2b303a", gloss: 0.07, relief: "fur", grain: 1.1, depth: 0.7 },
    { base: "#eda62f", relief: "fur", fur: 0.5 },
    { base: "#2c2b30", gloss: 0.12, relief: "scales", grain: 1.5 },
    { base: "#24242a", gloss: 0.28, relief: "smooth" },
    { base: "#d9764a", gloss: 0.22, relief: "smooth" },
    { base: "#262c37", back: "#4b586b", backing: 0.9, belly: "#d5d4cd", bellying: 1, crisp: 0.8, gloss: 0.05, relief: "feathers", grain: 1.9, depth: 0.45 },
    { base: "#f0d795", fur: 0.5 },
  ],
  make: (x, yaw) => new Legged(spec, x, yaw),
  draw(m, body, s) {
    const b = body as Legged
    const [h, c] = [b.hipsF, b.chestF]
    trunk(m, b, PLUME, [
      [-0.36, 2, 0.2],
      [-0.06, 3.4, 0.3],
      [0.3, 4.05, 0.55],
      [0.68, 3.85, 0.4],
      [1, 3.1, 0.1],
      [1.22, 2.35, 0],
    ], { narrow: 0.98, k: 2 })
    // The neck runs into the shoulders without a seam.
    const throat = curve(at(b.chest.p, c, 1.2, 0.1), turn(c, 4.4, 0), at(b.head, b.headF, -0.7, -2.6), turn(b.headF, 0.6, 3), [0, 0.5, 1])
    m.tube(throat, (t) => 2.55 - t * 0.85, PLUME, { up: c.u, k: 1.8, from: 10 })
    const { head: p, headF: f } = b
    // Warm light where the gold runs out into the white breast.
    m.paint(at(b.chest.p, c, 3.1, -2.5), 1.5, at(b.chest.p, c, 1, -3.7), 1.2, DAWN, { k: 1.8 })

    for (const leg of b.legs) {
      limb(m, b, leg, BREAST, { k: 1.8 })
      fan(m, b, leg, FOOT, { n: 3, len: 2.5, r: 0.42, spread: 1, claw: 0.6, clawCoat: BILL })
      // Webbing between the toes.
      const way = norm(turn(tipFrame(c, 0), 1, 0))
      const flat: [number, number, number] = [Math.cos(b.yaw), leg.down ? 0 : way[1] * 0.4, Math.sin(b.yaw)]
      m.cone(leg.foot, 0.55, [leg.foot[0] + flat[0] * 1.6, leg.foot[1] + flat[1], leg.foot[2] + flat[2] * 1.6], 0.95, FOOT, { k: 0.4, thin: [[0, 1, 0], 0.32] })
    }
    for (const arm of b.arms) {
      const out = norm(turn(c, 0, 0.3, arm.side))
      const blade = { thin: [out, 0.26] as const, up: out }
      m.cone(arm.joint, 1.05, arm.knee, 1.3, FLIPPER, { ...blade, k: 1.1, u: [0, 3.6] })
      m.cone(arm.knee, 1.3, mix(arm.knee, arm.foot, 0.7), 0.98, FLIPPER, { ...blade, k: 0.5, u: [3.6, 6.2] })
      m.cone(mix(arm.knee, arm.foot, 0.7), 0.98, arm.foot, 0.42, FLIPPER, { ...blade, k: 0.4, u: [6.2, 7.4] })
    }
    for (const k of [-0.6, 0, 0.6]) m.cone(at(b.hips.p, h, -2.4, 0.9, k * 0.6), 0.85, at(b.hips.p, h, -5, 1.7, k * 1.3), 0.22, HOOD, { k: 0.5, thin: [h.u, 0.45], up: h.u, u: [0, 3] })

    // A small, sleek head: low forehead, long bill with a gentle droop.
    const R = 2.15
    m.cone(at(p, f, -0.5, -0.05), R * 0.97, at(p, f, 0.75, -0.2), R * 0.8, HOOD, { k: 1.3, up: f.u, u: [0, 2] })
    m.cone(at(p, f, -0.6, -1.2), R * 0.84, at(p, f, 0.4, -1), R * 0.74, HOOD, { k: 0.9, up: f.u, u: [0, 2] })
    for (const side of [1, -1]) {
      m.paint(at(p, f, -0.9, -0.7, side * 1.9), 0.72, at(p, f, -1.1, -2.1, side * 1.9), 0.85, GOLD, { k: 0.45 })
      m.paint(at(p, f, -1, -2.2, side * 1.8), 0.7, at(p, f, 0.4, -3.6, side * 1.2), 0.6, DAWN, { k: 0.9 })
    }
    const open = clamp(b.jaw.x)
    const jaw = tipFrame(f, -open * 0.45)
    m.cone(at(p, f, 1.8, -0.35), 0.62, at(p, f, 3.7, -0.5), 0.34, BILL, { k: 0.7, up: f.u })
    m.cone(at(p, f, 3.7, -0.5), 0.34, at(p, f, 5.2, -0.95), 0.13, BILL, { k: 0.3, up: f.u })
    const hinge = at(p, f, 1.7, -0.8)
    m.cone(hinge, 0.46, at(hinge, jaw, 3.1, -0.1), 0.14, BILL, { k: 0.2, up: f.u })
    for (const side of [1, -1]) m.paint(at(hinge, jaw, 0.5, 0, side * 0.42), 0.17, at(hinge, jaw, 2.4, -0.05, side * 0.22), 0.13, STRIPE, { k: 0.12 })
    eyes(m, b, { at: face(R, 0.95, 0.16, 0.8), r: 0.56, splay: 0.95, iris: "#4a2c18", ring: 0.98, pupil: 0.62, slit: 1, white: "#0e0b0a", lid: "#20232b" }, s.wide)
  },
}
