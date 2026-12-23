import type { Species } from "."
import { eyes, fan, limb, tongue, trunk } from "../anatomy"
import { Legged, type LeggedSpec } from "../legged"
import { at, clamp, mix, tipFrame } from "../math"

const spec: LeggedSpec = {
  len: 7.6,
  girth: [3.4, 4],
  stand: [4.6, 7.2],
  legs: [
    { on: 0, at: [-0.6, -0.3, 2.4], bones: [6.4, 6.6, 4.4], r: [2.3, 1.5, 0.85, 0.8], bend: 1, sprawl: 0.5, fold: 1.2, home: [2.6, 3], paw: 0, flat: 1 },
    { on: 1, at: [0.4, -1.6, 2.5], bones: [3.2, 3.6, 1.1], r: [1.4, 0.95, 0.75, 0.7], bend: -1, sprawl: 0.55, fold: 0.4, home: [1.4, 1.5], paw: 0 },
  ],
  gaits: [
    { speed: 16, hz: 1.4, duty: 0.6, phase: [0, 0.5, 0.5, 0], lift: 0.12, bob: 0 },
    { speed: 60, hz: 2, duty: 0.45, phase: [0, 0, 0.5, 0.5], lift: 0.2, bob: 0 },
    { speed: 150, hz: 2.4, duty: 0.3, phase: [0, 0, 0.5, 0.5], lift: 0.3, bob: 0 },
  ],
  hop: { near: 9, far: 62, low: 4, high: 17, load: 0.12, rest: [0.5, 0.16] },
  accel: 420,
  turn: 6,
  slide: 0.06,
  neck: { at: [1.8, 1.2, 0], len: 3, pitch: 0.35, follow: 0.55, hz: 3, yaw: 0.6 },
  skull: { r: 3.6, nose: 1.4 },
}

const SKIN = 1
const UNDER = 2
const TOE = 3
const TONGUE = 4
const SPOT = 5

export const frog: Species = {
  id: "frog",
  kind: "Frog",
  name: "Bog",
  accent: "#56d8a8",
  size: 1.5,
  coats: [
    { base: "#8a2f3c", gloss: 0.6 },
    { base: "#2fa56b", back: "#14705a", backing: 0.7, belly: "#e6e3a8", bellying: 1, mark: "#0d4a42", pattern: "spots", size: 0.34, marking: 0.75, gloss: 0.62 },
    { base: "#ebe6b2", gloss: 0.5 },
    { base: "#f0964a", gloss: 0.6 },
    { base: "#ef7f8e", gloss: 0.7 },
    { base: "#f0964a", gloss: 0.5 },
  ],
  make: (x, yaw) => new Legged(spec, x, yaw),
  draw(m, body, s) {
    const b = body as Legged
    trunk(m, b, SKIN, [
      [-0.2, 2.4, 0.2],
      [0.15, 3.3, 0.1],
      [0.6, 3.9, 0.3],
      [1.1, 3.7, 0.2],
    ], { narrow: 1, k: 1.4, breath: 0.05 })
    for (const leg of b.legs) {
      limb(m, b, leg, SKIN, { k: 1.4, thin: 0.9 })
      fan(m, b, leg, SKIN, { n: leg.spec.on ? 3 : 4, len: leg.spec.on ? 1.9 : 3, r: 0.36, spread: leg.spec.on ? 1.5 : 1.2, out: leg.spec.on ? 0.3 : 0.5 })
      m.paint(leg.foot, 0.7, at(leg.foot, b.chestF, 2.2, 0), 1.6, TOE, { k: 0.8 })
    }
    const { head: p, headF: f } = b
    const open = clamp(b.jaw.x)
    // A wide, flat head with the eyes sitting on top.
    for (const side of [1, -1]) m.cone(at(p, f, -1.4, -0.2, side * 1.5), 2.7, at(p, f, 1.7, -0.5, side * 0.9), 1.75, SKIN, { k: 1.8, up: f.u, u: [0, 4] })
    const jf = tipFrame(f, -open * 0.55)
    const hinge = at(p, f, -1.4, -1.5)
    if (open > 0.05) for (const side of [1, -1]) m.cone(at(hinge, jf, 1, 0.35, side), 1.5, at(hinge, jf, 3.9, 0.35, side * 0.6), 1, 0, { k: 0.2 })
    for (const side of [1, -1]) m.cone(at(hinge, jf, 0, 0, side * 1.4), 2, at(hinge, jf, 3.6, 0.05, side * 0.85), 1.2, UNDER, { k: 0.5, up: f.u })
    // Throat, always quivering a little, and a balloon when it sings.
    const sac = 1.7 + clamp(b.puff.x, 0, 1.1) * 2.4 + Math.sin(b.time * 17) * 0.12
    m.ball(at(hinge, f, 1.9 + b.puff.x * 0.8, -0.9 - b.puff.x * 1.3), sac, UNDER, { k: 0.9, up: f.u })
    for (const side of [1, -1]) {
      m.ball(at(p, f, 0.5, 2.1, side * 2), 1.75, SKIN, { k: 0.8, up: f.u })
      m.paint(at(p, f, -1.6, 0.4, side * 3.6), 0.5, at(p, f, -4.5, 0.6, side * 3.9), 0.35, SPOT, { k: 0.35 })
    }
    if (b.tongue.x > 0.03) {
      const from = at(hinge, jf, 3.4, 0.9)
      tongue(m, from, b.want.tongueTo ?? mix(from, at(from, f, 22, 4), 1), b.tongue.x, 0.62, TONGUE, f)
    }
    eyes(m, b, { at: [0.75, 2.45, 2.25], r: 1.55, splay: 0.85, iris: "#f3b53c", ring: 0.95, pupil: 0.66, slit: -0.4, white: "#241c0c", lid: "#2a8f63" }, s.wide)
  },
}
