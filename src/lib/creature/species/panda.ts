import type { Species } from "."
import { eyes, face, limb, muzzleHead, neck, trunk } from "../anatomy"
import { Legged, type LeggedSpec } from "../legged"
import { at } from "../math"

const spec: LeggedSpec = {
  len: 13,
  girth: [4.7, 4.9],
  stand: [11.6, 12.2],
  legs: [
    { on: 0, at: [0, -0.8, 2.6], bones: [5, 5, 3], r: [3.1, 2.4, 1.8, 1.7], bend: 1, sprawl: 0.05, fold: 0.7, home: [0.2, 0.3], paw: 1.9, flat: 0.8 },
    { on: 1, at: [0.6, -1.8, 2.6], bones: [5, 5.2, 2.2], r: [2.7, 2.1, 1.7, 1.7], bend: -1, sprawl: 0.05, fold: 0.4, home: [0.8, -0.2], paw: 1.8 },
  ],
  gaits: [
    { speed: 18, hz: 1.05, duty: 0.7, phase: [0, 0.5, 0.25, 0.75], lift: 0.16, bob: 0.4 },
    { speed: 44, hz: 1.8, duty: 0.56, phase: [0, 0.5, 0.4, 0.9], lift: 0.22, bob: 0.9 },
    { speed: 110, hz: 2.5, duty: 0.38, phase: [0, 0.14, 0.52, 0.66], lift: 0.3, bob: 1.4, flex: 0.2 },
  ],
  accel: 300,
  turn: 4.2,
  slide: 0.15,
  waddle: 0.1,
  neck: { at: [1.8, 1.4, 0], len: 5.4, pitch: 0.42, follow: 0.4, hz: 2.4, yaw: 1.2 },
  skull: { r: 4.2, nose: 2.6 },
  ears: [{ n: 1, len: 1.4, hz: [10, 9], drag: 14, gravity: 20, at: [-0.7, 3.4, 2.6], up: [0, 0.8, 0.5], back: [-0.5, 0.6, 0.6] }],
}

const WHITE = 1
const BLACK = 2
const NOSE = 3

export const panda: Species = {
  id: "panda",
  kind: "Panda",
  name: "Bao",
  accent: "#dfe3ea",
  size: 1.22,
  coats: [
    { base: "#7d2f38", gloss: 0.5 },
    { base: "#ece8df", belly: "#cfc8bb", bellying: 0.7, fur: 0.75 },
    { base: "#26252b", back: "#1a191e", fur: 0.75 },
    { base: "#141318", gloss: 0.8 },
  ],
  make: (x, yaw) => new Legged(spec, x, yaw),
  draw(m, body, s) {
    const b = body as Legged
    trunk(m, b, WHITE, [
      [-0.22, 3.6, 0.3],
      [0.05, 4.7, 0.2],
      [0.45, 5.1, 0.7],
      [0.85, 4.8, 0.4],
      [1.12, 3.9, 0.1],
    ], { narrow: 0.9 })
    neck(m, b, WHITE, 3.8, 3.4)
    // The black band across the shoulders.
    m.paint(at(b.chest.p, b.chestF, 0.8, 4.2), 2.3, at(b.chest.p, b.chestF, 0.8, -4), 2.6, BLACK, { k: 0.7 })
    for (const side of [1, -1]) m.paint(at(b.chest.p, b.chestF, 0.9, 1.8, side * 4), 2.2, at(b.chest.p, b.chestF, 0.6, -2, side * 4), 3, BLACK, { k: 0.7 })
    for (const leg of b.legs) limb(m, b, leg, BLACK, { thin: 0.9 })
    m.ball(at(b.hips.p, b.hipsF, -4.6, 0.8), 1.5, WHITE, { k: 1.2 })
    for (const ear of b.ears) m.ball(ear.p[1], 1.5, BLACK, { k: 0.5, thin: [b.headF.f, 0.6] })
    muzzleHead(m, b, {
      coat: WHITE,
      skull: 4.2,
      snout: { len: 1.9, r: [2.3, 1.55], drop: 1.3, coat: WHITE },
      jaw: { len: 3.8, r: [1.6, 1.1], coat: WHITE },
      nose: { r: 0.72, coat: NOSE },
      cheek: { at: [-0.2, -1.1, 2.4], r: 2.4, back: 0.8, coat: WHITE },
    })
    const f = b.headF
    for (const side of [1, -1]) {
      const [a, c] = [face(4.2, 0.55, 0.2), face(4.2, 0.85, -0.18)]
      m.paint(at(b.head, f, a[0], a[1], a[2] * side), 1.45, at(b.head, f, c[0], c[1], c[2] * side), 1.35, BLACK, { k: 0.4 })
    }
    eyes(m, b, { at: face(4.2, 0.6, 0.12, 0.84), r: 1, splay: 0.45, iris: "#3a2213", ring: 0.95, pupil: 0.62, slit: 1, white: "#17120e", lid: "#2a292f" }, s.wide)
  },
}
