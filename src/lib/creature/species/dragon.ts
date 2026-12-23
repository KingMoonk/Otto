import type { Species } from "."
import { crest, eyes, fan, limb, reptileHead, spike, tail, trunk, wing } from "../anatomy"
import { Legged, type LeggedSpec } from "../legged"
import { at, clamp, lerp, mix, mul, norm, sub } from "../math"
import { curve } from "../model"

const spec: LeggedSpec = {
  len: 13,
  girth: [3, 3.8],
  stand: [12.8, 13.6],
  legs: [
    { on: 0, at: [-0.4, -0.6, 2], bones: [5.6, 5.8, 4], r: [2.5, 1.5, 0.95, 1], bend: 1, sprawl: 0.08, fold: 1.25, home: [-1.1, 0.5], paw: 0 },
    { on: 1, at: [0.4, -1.8, 2.1], bones: [5.6, 6.3, 2.6], r: [2, 1.3, 0.92, 1], bend: -1, sprawl: 0.08, fold: 0.5, home: [0.7, 0.3], paw: 0 },
  ],
  gaits: [
    { speed: 22, hz: 1.35, duty: 0.66, phase: [0, 0.5, 0.25, 0.75], lift: 0.18, bob: 0.3 },
    { speed: 56, hz: 2.2, duty: 0.5, phase: [0, 0.5, 0.5, 0], lift: 0.26, bob: 0.8 },
    { speed: 150, hz: 2.8, duty: 0.33, phase: [0, 0.12, 0.52, 0.64], lift: 0.34, bob: 1.2, flex: 0.22 },
  ],
  accel: 420,
  turn: 5.6,
  slide: 0.15,
  glide: 0.66,
  neck: { at: [2, 1.6, 0], len: 8.4, pitch: 0.98, follow: 0.3, hz: 2.6, yaw: 1.5 },
  skull: { r: 2.7, nose: 4 },
  tail: { n: 10, len: 25, hz: [3.6, 1.8], drag: 7, gravity: 110, at: [-2.4, 0.5, 0], pitch: -0.1, r: 1.5, curl: 0.8 },
}

const SCALE = 1
const UNDER = 2
const HORN = 3
const SKIN = 4
const TOOTH = 5
const EMBER = 6
const BONE = 7

export const dragon: Species = {
  id: "dragon",
  kind: "Dragon",
  name: "Cinder",
  accent: "#86a4ff",
  size: 1.2,
  coats: [
    { base: "#8c3a2c", gloss: 0.5 },
    { base: "#3f63c8", back: "#1b2a6b", backing: 0.9, belly: "#e8c78e", bellying: 1, mark: "#16235c", pattern: "scales", size: 0.55, marking: 0.5, gloss: 0.45 },
    { base: "#e3c08a", mark: "#a97f4f", pattern: "bands", size: 0.9, marking: 0.35, gloss: 0.35 },
    { base: "#e9dcc0", back: "#b9a27c", gloss: 0.5 },
    { base: "#e0784a", back: "#f0a060", belly: "#c4543c", gloss: 0.25 },
    { base: "#f6efdc", gloss: 0.6 },
    { base: "#ffb14a", glow: 0 },
    { base: "#2f4aa3", back: "#1b2a6b", gloss: 0.4 },
  ],
  make: (x, yaw) => new Legged(spec, x, yaw),
  draw(m, body, s) {
    const b = body as Legged
    // Fire builds up in the chest before it comes out.
    const heat = clamp(b.puff.x)
    m.glow(EMBER, heat * 1.6)
    m.glow(0, clamp(b.jaw.x) * heat * 2.5)
    trunk(m, b, SCALE, [
      [-0.2, 2.3, 0.1],
      [0.06, 3],
      [0.46, 3.1, 0.3],
      [0.84, 3.9, 0.5],
      [1.12, 3.1, 0.1],
    ])
    if (heat > 0.02) m.paint(at(b.chest.p, b.chestF, 1.6, -2.6), 1.8 * heat, at(b.chest.p, b.chestF, 3.4, 0.4), 1.4 * heat, EMBER, { k: 1.2 })
    const throat = curve(b.neck, mul(norm(sub(b.head, b.neck)), 7), b.head, mul(b.headF.f, 6.5), [0, 0.3, 0.62, 0.94])
    m.tube([at(b.chest.p, b.chestF, 0.8, 0.6), ...throat], (t) => lerp(3, 1.75, clamp(t * 1.05)), SCALE, { up: b.chestF.u, k: 1.4 })
    for (const leg of b.legs) {
      limb(m, b, leg, SCALE)
      fan(m, b, leg, SCALE, { n: 3, len: 2.1, r: 0.52, spread: 1.2, claw: 0.8, clawCoat: HORN })
    }
    for (const side of [1, -1] as const) wing(m, b, side, { root: [0.2, 2.2, 1.9], arm: [5.4, 6], fingers: [10.5, 10.8, 9.6, 7.6], r: 0.72, bone: BONE, skin: SKIN })
    tail(m, b, SCALE, (t) => lerp(2.3, 0.32, clamp(t) ** 0.75))
    if (b.tail) {
      const { p } = b.tail
      const [end, way] = [p[p.length - 1], norm(sub(p[p.length - 1], p[p.length - 2]))]
      const root = mix(p[p.length - 2], end, 0.6)
      m.cone(root, 0.4, [root[0] + way[0] * 1.6, root[1] + way[1] * 1.6, root[2] + way[2] * 1.6], 1.35, SKIN, { k: 0.3, thin: [b.hipsF.r, 0.3], up: b.hipsF.u })
      m.cone([root[0] + way[0] * 1.6, root[1] + way[1] * 1.6, root[2] + way[2] * 1.6], 1.35, [root[0] + way[0] * 4.4, root[1] + way[1] * 4.4, root[2] + way[2] * 4.4], 0.12, SKIN, { k: 0.2, thin: [b.hipsF.r, 0.3], up: b.hipsF.u })
    }
    for (const [i, c] of crest(b, -0.1, 1.05, 6, 2.9).entries()) spike(m, c, 1.1 + Math.sin((i / 5) * Math.PI) * 0.4, HORN, 0.7)
    for (const [i, k] of [1, 2].entries()) spike(m, { p: at(throat[k], b.headF, -1.5, 0.9), up: norm(mix(b.headF.u, mul(b.chestF.f, -1), 0.6)), way: b.headF.u }, 1.15 - i * 0.1, HORN, 0)
    reptileHead(m, b, {
      coat: SCALE,
      under: UNDER,
      skull: 2.7,
      snout: { len: 3.9, r: [1.85, 1.15], drop: 0.35, dip: 0.3 },
      jaw: { len: 5.3, r: [1.25, 0.8] },
      brow: { at: [1.9, 1.65, 1.35], len: 2.6, r: 0.66, coat: SCALE },
      nostril: 1,
      teeth: { n: 3, size: 0.75, coat: TOOTH },
      horns: [
        { at: [-1, 1.8, 1.3], dir: [-0.93, 0.32, 0.18], len: 5.6, r: 0.78, coat: HORN, bend: 0.3 },
        { at: [-1.1, -0.4, 2], dir: [-0.85, -0.05, 0.52], len: 2.6, r: 0.52, coat: HORN, bend: 0.1 },
      ],
    })
    eyes(m, b, { at: [1.15, 0.72, 1.6], r: 1.12, splay: 0.78, iris: "#ffd04a", ring: 0.96, pupil: 0.6, slit: 0.3, white: "#241c0e", lid: "#2c479f" }, s.wide)
  },
}
