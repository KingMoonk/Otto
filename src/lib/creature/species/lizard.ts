import type { Species } from "."
import { crest, eyes, fan, limb, neck, reptileHead, spike, tail, trunk } from "../anatomy"
import { Legged, type LeggedSpec } from "../legged"
import { at, clamp, lerp } from "../math"

const spec: LeggedSpec = {
  len: 13.5,
  girth: [2.7, 3.1],
  stand: [7.2, 8.4],
  legs: [
    { on: 0, at: [-0.2, -0.5, 1.7], bones: [4.8, 4.6, 2.4], r: [1.9, 1.15, 0.75, 0.7], bend: 1, sprawl: 0.72, fold: 0.9, home: [0.4, 3.9], paw: 0 },
    { on: 1, at: [-0.2, -0.9, 1.9], bones: [4.3, 4.2, 1.7], r: [1.6, 1, 0.7, 0.68], bend: -1, sprawl: 0.72, fold: 0.6, home: [0.8, 3.7], paw: 0 },
  ],
  gaits: [
    { speed: 18, hz: 1.5, duty: 0.68, phase: [0, 0.5, 0.45, 0.95], lift: 0.16, bob: 0.2 },
    { speed: 64, hz: 3.1, duty: 0.52, phase: [0, 0.5, 0.5, 0], lift: 0.2, bob: 0.4 },
    { speed: 190, hz: 5.6, duty: 0.4, phase: [0, 0.5, 0.5, 0], lift: 0.24, bob: 0.5 },
  ],
  accel: 900,
  turn: 9,
  slide: 0.18,
  weave: 0.34,
  spring: 5.4,
  neck: { at: [2, 1, 0], len: 4.6, pitch: 0.62, follow: 0.4, hz: 3.8, yaw: 1.35, snap: true },
  skull: { r: 2.7, nose: 3.6 },
  tail: { n: 11, len: 25, hz: [4.2, 2], drag: 9, gravity: 130, at: [-2.2, 0.1, 0], pitch: -0.02, r: 1.7, curl: 0.55 },
}

const SKIN = 1
const UNDER = 2
const SPINE = 3
const FAN = 4
const TONGUE = 5
const RING = 6

export const lizard: Species = {
  id: "lizard",
  kind: "Lizard",
  name: "Ziggy",
  accent: "#86d072",
  size: 1.5,
  coats: [
    { base: "#7a2b34", gloss: 0.5 },
    { base: "#5fae49", back: "#2f7a3c", backing: 0.85, belly: "#d9e08f", bellying: 0.9, mark: "#1f5a37", pattern: "bands", size: 0.24, marking: 0.55, gloss: 0.32, relief: "scales", grain: 1.15 },
    { base: "#cfdb86", gloss: 0.3 },
    { base: "#f0a340", back: "#ffd071", gloss: 0.3 },
    { base: "#f07a3c", back: "#ffb050", belly: "#e2503c", gloss: 0.25 },
    { base: "#e8677a", gloss: 0.6 },
    { base: "#b9d873", gloss: 0.3 },
  ],
  make: (x, yaw) => new Legged(spec, x, yaw),
  draw(m, body, s) {
    const b = body as Legged
    trunk(m, b, SKIN, [
      [-0.16, 2, 0.1],
      [0.08, 2.6],
      [0.5, 3, 0.35],
      [0.86, 2.9, 0.1],
      [1.12, 2.3],
    ], { narrow: 0.95 })
    neck(m, b, SKIN, 2.3, 2.1)
    for (const leg of b.legs) {
      limb(m, b, leg, SKIN, { thin: 0.95, k: 1.5 })
      fan(m, b, leg, SKIN, { n: 4, len: leg.spec.on ? 2.7 : 3.4, r: 0.32, spread: 1.6, out: 0.4 })
    }
    tail(m, b, SKIN, (t) => lerp(1.95, 0.22, clamp(t) ** 0.8), { up: b.hipsF.u })
    for (const [i, c] of crest(b, -0.12, 1.12, 10, 2.55).entries()) spike(m, c, 0.75 + Math.sin((i / 9) ** 1.4 * Math.PI) * 0.75, SPINE, 0.8, 0.45)
    for (const k of [0, 0.4, 0.8]) spike(m, { p: at(b.head, b.headF, -1.3 - k * 2.6, 2.1 - k * 1.5), up: b.headF.u, way: b.headF.f }, 1.25, SPINE, 0.8, 0.45)
    // The throat fan drops open when it wants to impress someone.
    const f = b.headF
    const fanOut = clamp(b.puff.x, 0, 1.2)
    m.cone(at(b.head, f, 1.2, -2), 0.7 + fanOut * 0.6, at(b.head, f, -1.6 - fanOut, -2.7 - fanOut * 2.6), 0.9 + fanOut * 1.7, FAN, { k: 0.8, thin: [f.r, 0.45 - fanOut * 0.2], up: f.u, u: [0, 3] })
    reptileHead(m, b, {
      coat: SKIN,
      under: UNDER,
      skull: 2.7,
      snout: { len: 3.5, r: [1.95, 1.05], drop: 0.35 },
      jaw: { len: 5.1, r: [1.35, 0.72] },
      brow: { at: [1.7, 1.75, 1.35], len: 2.4, r: 0.62, coat: SKIN },
      nostril: 1,
      tongue: { len: 4.6, r: 0.42, coat: TONGUE, fork: true },
    })
    for (const side of [1, -1]) m.paint(at(b.head, f, 0.9, 0.55, side * 2), 1.5, at(b.head, f, -0.5, 0.3, side * 2.2), 0.9, RING, { k: 0.5 })
    eyes(m, b, { at: [0.85, 0.75, 1.62], r: 1.34, splay: 0.95, iris: "#f2b632", ring: 0.94, pupil: 0.62, slit: 0.34, white: "#2a2413", lid: "#4d9440" }, s.wide)
  },
}
