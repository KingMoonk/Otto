import { type Species } from "."
import { eyes, limb, muzzleHead, neck, tail, trunk } from "../anatomy"
import { Legged, type LeggedSpec } from "../legged"
import { at } from "../math"

const spec: LeggedSpec = {
  len: 15,
  girth: [3.1, 3.5],
  stand: [14, 13.8],
  legs: [
    { on: 0, at: [-0.4, -0.5, 1.8], bones: [5.8, 6.1, 4.4], r: [2.3, 1.3, 0.78, 0.82], bend: 1, sprawl: 0, fold: 1.25, home: [-1.6, 0.2], paw: 1.8 },
    { on: 1, at: [0.4, -1.5, 1.7], bones: [5.5, 6.4, 2.6], r: [1.7, 1.1, 0.78, 0.82], bend: -1, sprawl: 0, fold: 0.5, home: [0.5, 0], paw: 1.8 },
  ],
  gaits: [
    { speed: 24, hz: 1.55, duty: 0.66, phase: [0, 0.5, 0.25, 0.75], lift: 0.16, bob: 0.3 },
    { speed: 58, hz: 2.5, duty: 0.5, phase: [0, 0.5, 0.5, 0], lift: 0.26, bob: 0.8 },
    { speed: 150, hz: 3.1, duty: 0.32, phase: [0, 0.12, 0.52, 0.64], lift: 0.34, bob: 1, flex: 0.26 },
  ],
  accel: 420,
  turn: 6.5,
  slide: 0.16,
  neck: { at: [1.3, 1.5, 0], len: 6.2, pitch: 0.8, follow: 0.35, hz: 3.2, yaw: 1.45 },
  skull: { r: 3, nose: 4.6 },
  tail: { n: 8, len: 17, hz: [4.2, 2.4], drag: 9, gravity: 120, at: [-2.6, 1.2, 0], pitch: -0.3, r: 2.2, curl: 0.5 },
  ears: [{ n: 2, len: 5, hz: [9, 7], drag: 14, gravity: 50, at: [-0.7, 2, 1.7], up: [0.05, 0.95, 0.32], back: [-0.85, 0.35, 0.45] }],
}

export const fox: Species = {
  id: "fox",
  kind: "Fox",
  name: "Ember",
  accent: "#f8a04e",
  size: 1.2,
  coats: [
    { base: "#8a2f33", gloss: 0.5 },
    { base: "#d9702c", back: "#a8481c", backing: 0.7, belly: "#f3e6d4", fur: 0.7 },
    { base: "#f5ece0", fur: 0.8 },
    { base: "#2b2022", back: "#1c1618", fur: 0.35 },
    { base: "#1a1416", gloss: 0.8 },
    { base: "#e9b9a0", fur: 0.3 },
    { base: "#d06a2a", back: "#7d3a1c", backing: 0.8, belly: "#e9b88a", fur: 1.1 },
    { base: "#f7efe4", fur: 1.1 },
  ],
  make: (x, yaw) => new Legged(spec, x, yaw),
  draw(m, body, s) {
    const b = body as Legged
    trunk(m, b, 1, [
      [-0.18, 2.5, 0.2],
      [0.05, 3.3],
      [0.42, 2.9, 0.1],
      [0.8, 3.7, 0.5],
      [1.08, 3.1, 0.2],
    ])
    neck(m, b, 1, 2.9, 2.3)
    // The white bib runs from the chin down to the chest.
    m.cone(at(b.chest.p, b.chestF, 2.4, -0.6), 2.4, at(b.head, b.headF, -0.2, -1.9), 1.7, 2, { k: 1.6, up: b.chestF.u, u: [0, 6] })
    for (const leg of b.legs) {
      limb(m, b, leg, 1, { paw: 3 })
      m.paint(leg.foot, 1.9, [leg.hock[0], leg.hock[1] + 0.8, leg.hock[2]], 1.4, 3, { k: 0.7 })
    }
    tail(m, b, (t) => (t > 0.78 ? 7 : 6), (t) => 0.9 + Math.sin(Math.min(1, t * 1.12) ** 0.8 * Math.PI) * 1.9)
    muzzleHead(m, b, {
      coat: 1,
      skull: 3,
      snout: { len: 4.4, r: [1.85, 0.85], drop: 0.75, coat: 1 },
      jaw: { len: 5, r: [1.1, 0.6], coat: 2 },
      nose: { r: 0.72, coat: 4 },
      cheek: { at: [0.1, -1.2, 1.6], r: 1.7, back: 2.4, coat: 2 },
      ear: { r: [2.05, 0.3], thin: 0.5, coat: 3, inner: 5 },
    })
    for (const side of [1, -1]) m.paint(at(b.head, b.headF, 2.2, -1.9, side * 1.3), 1.3, at(b.head, b.headF, 6, -1.7, side * 0.6), 0.8, 2, { k: 0.5 })
    eyes(m, b, { at: [1.75, 0.55, 1.75], r: 1.2, splay: 0.62, iris: "#b8701c", ring: 0.92, pupil: 0.6, slit: 0.85, lid: "#8a3f1c" }, s.wide)
  },
}
