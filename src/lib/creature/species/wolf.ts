import type { Species } from "."
import { eyes, limb, muzzleHead, neck, tail, trunk } from "../anatomy"
import { Legged, type LeggedSpec } from "../legged"
import { at, mix } from "../math"

const spec: LeggedSpec = {
  len: 17,
  girth: [3.4, 4.2],
  stand: [17, 17.4],
  legs: [
    { on: 0, at: [-0.5, -0.4, 1.9], bones: [6.8, 7.2, 5.4], r: [2.7, 1.45, 0.92, 1], bend: 1, sprawl: 0, fold: 1.25, home: [-1.9, 0.2], paw: 2.1 },
    { on: 1, at: [0.4, -1.9, 1.9], bones: [6.5, 8, 3.2], r: [2.1, 1.25, 0.92, 1], bend: -1, sprawl: 0, fold: 0.5, home: [0.6, 0], paw: 2.1 },
  ],
  gaits: [
    { speed: 26, hz: 1.3, duty: 0.66, phase: [0, 0.5, 0.25, 0.75], lift: 0.15, bob: 0.3 },
    { speed: 66, hz: 2.1, duty: 0.5, phase: [0, 0.5, 0.5, 0], lift: 0.24, bob: 0.9 },
    { speed: 165, hz: 2.7, duty: 0.32, phase: [0, 0.12, 0.52, 0.64], lift: 0.32, bob: 1.2, flex: 0.24 },
  ],
  accel: 420,
  turn: 5.4,
  slide: 0.17,
  neck: { at: [1.6, 1.4, 0], len: 7.4, pitch: 0.55, follow: 0.35, hz: 2.8, yaw: 1.4 },
  skull: { r: 3.4, nose: 5.4 },
  tail: { n: 8, len: 16, hz: [3.6, 2.1], drag: 9, gravity: 140, at: [-2.9, 1, 0], pitch: -0.75, r: 2, curl: 0.3 },
  ears: [{ n: 2, len: 4.6, hz: [9, 7], drag: 14, gravity: 50, at: [-0.9, 2.4, 1.8], up: [0.08, 0.95, 0.28], back: [-0.85, 0.35, 0.45] }],
}

const FUR = 1
const PALE = 2
const NOSE = 3
const EAR = 4
const INNER = 5
const MANE = 6
const BRUSH = 7
const SOCK = 8

export const wolf: Species = {
  id: "wolf",
  kind: "Wolf",
  name: "Fenn",
  accent: "#a3b9e6",
  size: 1.12,
  coats: [
    { base: "#7d2f38", gloss: 0.5 },
    { base: "#737a87", back: "#23262e", backing: 1, belly: "#dfe2e6", bellying: 0.95, mark: "#5b616d", pattern: "mottle", size: 0.4, marking: 0.35, fur: 0.7 },
    { base: "#e3e6ea", back: "#c2c8d1", fur: 0.8 },
    { base: "#17181d", gloss: 0.8 },
    { base: "#4a4f5a", back: "#353943", fur: 0.4 },
    { base: "#cbb4ac", fur: 0.3 },
    { base: "#8a909c", back: "#30343d", backing: 0.9, belly: "#e6e8eb", fur: 1.25 },
    { base: "#7a818d", back: "#262a33", backing: 0.95, belly: "#c9ced6", fur: 1.2 },
    { base: "#a9aeb8", fur: 0.4 },
  ],
  make: (x, yaw) => new Legged(spec, x, yaw),
  draw(m, body, s) {
    const b = body as Legged
    trunk(m, b, FUR, [
      [-0.16, 2.7, 0.2],
      [0.06, 3.5],
      [0.44, 3.2, 0],
      [0.8, 4.4, 0.7],
      [1.08, 3.7, 0.2],
    ])
    neck(m, b, MANE, 3.7, 2.9)
    // Ruff around the neck and a pale chest.
    const ruff = mix(b.neck, b.head, 0.3)
    m.cone(ruff, 3.5, at(b.head, b.headF, -1.6, -1), 3, MANE, { k: 1.6, up: b.chestF.u, u: [0, 6] })
    m.cone(at(b.chest.p, b.chestF, 2.6, -1.2), 2.6, at(b.head, b.headF, -0.6, -2.3), 1.8, PALE, { k: 1.7, up: b.chestF.u, u: [0, 6] })
    for (const leg of b.legs) {
      limb(m, b, leg, FUR)
      m.paint(leg.foot, 1.7, leg.hock, 0.9, SOCK, { k: 1.1 })
    }
    tail(m, b, (t) => (t > 0.86 ? EAR : BRUSH), (t) => 0.95 + Math.sin(Math.min(1, t * 1.1) ** 0.75 * Math.PI) * 1.55)
    muzzleHead(m, b, {
      coat: FUR,
      skull: 3.4,
      snout: { len: 5, r: [2.05, 1.15], drop: 0.85, coat: FUR },
      jaw: { len: 5.6, r: [1.3, 0.8], coat: PALE },
      nose: { r: 0.85, coat: NOSE },
      cheek: { at: [-0.2, -1.2, 1.9], r: 2, back: 2.8, coat: PALE },
      ear: { r: [1.75, 0.28], thin: 0.5, coat: EAR, inner: INNER },
    })
    for (const side of [1, -1]) {
      m.paint(at(b.head, b.headF, 2.4, -1.9, side * 1.5), 1.35, at(b.head, b.headF, 6.6, -1.9, side * 0.7), 0.95, PALE, { k: 0.6 })
      m.paint(at(b.head, b.headF, 2.2, 2.1, side * 1.3), 0.5, at(b.head, b.headF, 1.2, 2.6, side * 1.7), 0.4, PALE, { k: 0.4 })
    }
    eyes(m, b, { at: [2.05, 0.75, 1.75], r: 1.12, splay: 0.55, iris: "#e8b64a", ring: 0.9, pupil: 0.42, slit: 1, white: "#1d1a16", lid: "#4a4f5a" }, s.wide)
  },
}
