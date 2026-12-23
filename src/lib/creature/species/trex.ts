import type { Species } from "."
import { crest, eyes, fan, limb, neck, reptileHead, spike, tail, trunk } from "../anatomy"
import { Legged, type LeggedSpec } from "../legged"
import { at, clamp, lerp } from "../math"

const spec: LeggedSpec = {
  len: 10.5,
  girth: [4, 3.8],
  stand: [15.6, 17],
  carry: "hips",
  legs: [{ on: 0, at: [0.3, -0.8, 2.3], bones: [6.6, 6.6, 5], r: [3.2, 2, 1.15, 1.25], bend: 1, sprawl: 0, fold: 1.4, home: [1.7, 0.4], paw: 0 }],
  arms: { spec: { on: 1, at: [1.2, -2.2, 2.1], bones: [1.9, 1.8, 0.5], r: [0.85, 0.55, 0.42, 0.4], bend: -1, sprawl: 0.1, fold: 0.4, home: [0, 0], paw: 0 }, rest: [2.2, -1.9, 0.2], up: [2.6, 0.4, 1] },
  gaits: [
    { speed: 24, hz: 1.15, duty: 0.6, phase: [0, 0.5], lift: 0.22, bob: 0.55 },
    { speed: 62, hz: 1.9, duty: 0.48, phase: [0, 0.5], lift: 0.28, bob: 1 },
    { speed: 150, hz: 2.9, duty: 0.34, phase: [0, 0.5], lift: 0.34, bob: 1.2 },
  ],
  accel: 380,
  turn: 5,
  slide: 0.1,
  waddle: 0.05,
  neck: { at: [2, 1.2, 0], len: 5.2, pitch: 0.95, follow: 0.4, hz: 2.6, yaw: 1.2 },
  skull: { r: 3.5, nose: 6.4 },
  tail: { n: 9, len: 23, hz: [3.4, 1.7], drag: 8, gravity: 110, at: [-2.8, 0.2, 0], pitch: 0.02, r: 2.6, curl: 0.35 },
}

const SKIN = 1
const UNDER = 2
const TOOTH = 3
const CLAW = 4
const RIDGE = 5
const TONGUE = 6

export const trex: Species = {
  id: "trex",
  kind: "T. rex",
  name: "Rexford",
  accent: "#b9d957",
  size: 1.28,
  coats: [
    { base: "#7d2a30", gloss: 0.5 },
    { base: "#7c8a48", back: "#3f4a2a", backing: 0.9, belly: "#d8cf9c", bellying: 0.95, mark: "#2c3520", pattern: "stripes", size: 0.2, marking: 0.72, gloss: 0.22, relief: "scales", grain: 0.95 },
    { base: "#d3ca98", gloss: 0.2 },
    { base: "#f3ecd8", gloss: 0.6 },
    { base: "#2a271f", gloss: 0.5 },
    { base: "#a2482c", back: "#c9622f", gloss: 0.2 },
    { base: "#d8697a", gloss: 0.6 },
  ],
  make: (x, yaw) => new Legged(spec, x, yaw),
  draw(m, body, s) {
    const b = body as Legged
    trunk(m, b, SKIN, [
      [-0.3, 3, 0.1],
      [0.05, 4, 0.2],
      [0.5, 3.9, 0.5],
      [0.95, 3.7, 0.3],
      [1.25, 2.9, -0.2],
    ], { narrow: 0.82 })
    neck(m, b, SKIN, 3, 2.7)
    for (const leg of b.legs) {
      limb(m, b, leg, SKIN, { thin: 0.72 })
      fan(m, b, leg, SKIN, { n: 3, len: 3.1, r: 0.66, spread: 1.05, claw: 1, clawCoat: CLAW })
    }
    for (const arm of b.arms) {
      limb(m, b, arm, SKIN, { k: 0.8 })
      for (const k of [0.4, -0.4]) m.cone(arm.foot, 0.32, at(arm.foot, b.chestF, 0.9, -0.55, k), 0.09, CLAW, { k: 0.1 })
    }
    tail(m, b, SKIN, (t) => lerp(3.1, 0.35, clamp(t) ** 0.72))
    for (const [i, c] of crest(b, -0.1, 1.2, 6, 3.7).entries()) spike(m, c, 0.95 + (i % 2) * 0.2, RIDGE, 0.4, 0.55)
    reptileHead(m, b, {
      coat: SKIN,
      under: UNDER,
      skull: 3.3,
      snout: { len: 6, r: [2.75, 2], drop: 0.35, dip: 0.5 },
      jaw: { len: 7.4, r: [1.75, 1.15], drop: 0.25 },
      brow: { at: [1.9, 2.5, 1.55], len: 2.3, r: 0.8, coat: RIDGE },
      nostril: 1,
      teeth: { n: 4, size: 0.95, coat: TOOTH },
      tongue: { len: 3, r: 0.8, coat: TONGUE },
    })
    eyes(m, b, { at: [1.45, 1.25, 2.1], r: 1.12, splay: 0.8, iris: "#f0b429", ring: 0.92, pupil: 0.5, slit: 0.4, white: "#2d2412", lid: "#5f6b38" }, s.wide)
  },
}
