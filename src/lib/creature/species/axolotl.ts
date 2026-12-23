import type { Species } from "."
import { eyes, face, fan, limb, neck, trunk } from "../anatomy"
import { Legged, type LeggedSpec } from "../legged"
import { at, clamp, lerp, tipFrame } from "../math"

const gill = (i: number) => ({
  n: 3,
  len: 5.2 - i * 0.5,
  hz: [3.4, 1.8] as const,
  drag: 6,
  gravity: 24,
  zeta: 0.3,
  at: [-1.9 - i * 0.5, 1.7 - i * 1.15, 2.2] as const,
  up: [-0.35 - i * 0.2, 0.85 - i * 0.42, 0.6 + i * 0.15] as const,
  back: [-0.95, 0.4 - i * 0.35, 0.3] as const,
})

const spec: LeggedSpec = {
  len: 12.5,
  girth: [2.6, 3.1],
  stand: [5.2, 6],
  legs: [
    { on: 0, at: [-0.2, -0.8, 1.9], bones: [3, 2.9, 1.2], r: [1.35, 0.95, 0.7, 0.68], bend: 1, sprawl: 0.65, fold: 0.6, home: [0.3, 2.4], paw: 0 },
    { on: 1, at: [0, -1.2, 2.1], bones: [3, 2.9, 1.1], r: [1.3, 0.92, 0.7, 0.68], bend: -1, sprawl: 0.65, fold: 0.5, home: [0.7, 2.4], paw: 0 },
  ],
  gaits: [
    { speed: 14, hz: 1.2, duty: 0.68, phase: [0, 0.5, 0.45, 0.95], lift: 0.18, bob: 0.2 },
    { speed: 46, hz: 2.5, duty: 0.55, phase: [0, 0.5, 0.5, 0], lift: 0.22, bob: 0.4 },
    { speed: 110, hz: 4, duty: 0.42, phase: [0, 0.5, 0.5, 0], lift: 0.26, bob: 0.5 },
  ],
  accel: 260,
  turn: 5,
  slide: 0.16,
  weave: 0.36,
  weight: 0.24,
  spring: 3.4,
  neck: { at: [2, 0.7, 0], len: 3.8, pitch: 0.2, follow: 0.5, hz: 2.4, yaw: 1 },
  skull: { r: 3.7, nose: 0.6 },
  tail: { n: 9, len: 17, hz: [2.8, 1.5], drag: 5, gravity: 30, at: [-2.2, 0.2, 0], pitch: 0.06, r: 1.6, curl: 0.2 },
  ears: [gill(0), gill(1), gill(2)],
}

const SKIN = 1
const UNDER = 2
const GILL = 3
const FIN = 4
const LIP = 5
const BLUSH = 6

export const axolotl: Species = {
  id: "axolotl",
  kind: "Axolotl",
  name: "Lottie",
  accent: "#fba3ba",
  size: 1.5,
  coats: [
    { base: "#a83f55", gloss: 0.6 },
    { base: "#f0b9b8", back: "#e59aa2", backing: 0.7, belly: "#fbe6de", bellying: 0.8, mark: "#d8808f", pattern: "spots", size: 0.5, marking: 0.35, gloss: 0.6 },
    { base: "#fbe3dc", gloss: 0.55 },
    { base: "#c93a58", back: "#e8647c", gloss: 0.4 },
    { base: "#f7cdcb", back: "#f3b3bb", gloss: 0.5 },
    { base: "#a4475a", gloss: 0.4 },
    { base: "#ee8d9b", gloss: 0.5 },
  ],
  make: (x, yaw) => new Legged(spec, x, yaw),
  draw(m, body, s) {
    const b = body as Legged
    trunk(m, b, SKIN, [
      [-0.16, 1.9],
      [0.08, 2.5],
      [0.5, 3, 0.2],
      [0.88, 2.9],
      [1.14, 2.5],
    ], { narrow: 0.95 })
    neck(m, b, SKIN, 2.5, 2.8)
    for (const leg of b.legs) {
      limb(m, b, leg, SKIN, { k: 1.2, thin: 1 })
      fan(m, b, leg, SKIN, { n: 4, len: 1.9, r: 0.32, spread: 1.7, out: 0.4 })
    }
    // A tail made for swimming: tall and thin, with a fin running along the back.
    if (b.tail) m.tube(b.tail.p, (t) => lerp(2.1, 0.5, clamp(t) ** 1.6), SKIN, { up: b.hipsF.u, thin: [b.hipsF.r, 0.34], soft: (t) => (t < 0.2 ? 1.4 : 0.5) })
    m.cone(at(b.hips.p, b.hipsF, -3, 1.7), 1.25, at(b.chest.p, b.chestF, -4.5, 2.4), 0.9, FIN, { k: 0.8, thin: [b.hipsF.r, 0.2], up: b.hipsF.u })
    const { head: p, headF: f } = b
    const R = 3.7
    for (const side of [1, -1]) m.cone(at(p, f, -1.3, 0, side * 1.3), 2.7, at(p, f, 1.5, -0.35, side * 1), 2.15, SKIN, { k: 1.8, up: f.u, u: [0, 4] })
    const open = clamp(b.jaw.x)
    const jf = tipFrame(f, -open * 0.45)
    const hinge = at(p, f, -0.6, -1.35)
    if (open > 0.05) m.cone(at(hinge, jf, 1, 0.3), 1.7, at(hinge, jf, 3, 0.3), 1.4, 0, { k: 0.2 })
    for (const side of [1, -1]) m.cone(at(hinge, jf, 0, 0, side), 1.9, at(hinge, jf, 2.6, -0.05, side * 0.75), 1.55, UNDER, { k: 0.5, up: f.u })
    // The famous smile.
    for (const side of [1, -1]) {
      const [a, c, d] = [face(R, 0.12, -0.3, 1.08), face(R, 0.7, -0.24, 1.03), face(R, 1.02, -0.02, 1.02)].map((q) => at(p, f, q[0], q[1], q[2] * side))
      m.paint(a, 0.12, c, 0.13, LIP, { k: 0.14 })
      m.paint(c, 0.13, d, 0.1, LIP, { k: 0.14 })
      const blush = face(R, 1.12, -0.1)
      m.paint(at(p, f, blush[0], blush[1], blush[2] * side), 0.5, at(p, f, blush[0] - 0.4, blush[1], blush[2] * side), 0.5, BLUSH, { k: 0.8 })
    }
    for (const g of b.ears) {
      m.tube(g.p, (t) => lerp(0.62, 0.3, t), GILL, { up: f.u, k: 0.4 })
      // Feathery fringe.
      for (let i = 1; i <= 3; i++) m.cone(g.p[i], 0.26, at(g.p[i], f, -0.95, -0.9 + i * 0.12, 0), 0.12, GILL, { k: 0.3 })
    }
    eyes(m, b, { at: face(R, 0.86, 0.24, 0.92), r: 0.72, splay: 0.8, iris: "#3a1c2c", ring: 0.98, pupil: 0.6, slit: 1, white: "#170a12", lid: "#e8a2a8" }, s.wide)
  },
}
