import type { Species } from "."
import { eyes, face, reptileHead } from "../anatomy"
import { at, clamp, lerp, smooth } from "../math"
import { Serpent, type SerpentSpec, ups } from "../serpent"

const spec: SerpentSpec = {
  front: 7,
  back: 25,
  seg: 2,
  r: (t) => lerp(1.2, 1.85, smooth(t * 4)) * lerp(1, 0.14, smooth((t - 0.45) / 0.55)),
  skull: { r: 1.9, nose: 2.6 },
  wave: 17,
  swing: 1.1,
  speed: 90,
  accel: 320,
  coil: 5.4,
  gaze: { hz: 3, yaw: 1.7 },
}

const SKIN = 1
const UNDER = 2
const TONGUE = 3
const MASK = 4

export const snake: Species = {
  id: "snake",
  kind: "Snake",
  name: "Noodle",
  accent: "#ecc95f",
  size: 1.42,
  coats: [
    { base: "#c9808a", gloss: 0.5 },
    { base: "#d9a63c", back: "#a8691f", backing: 0.75, belly: "#f4e7bd", bellying: 1, mark: "#4d2c14", pattern: "rosettes", size: 0.17, marking: 0.92, gloss: 0.4, relief: "scales", grain: 1.1 },
    { base: "#efe0b0", gloss: 0.3, relief: "scales" },
    { base: "#2a1a22", gloss: 0.5 },
    { base: "#4d2c14", gloss: 0.5 },
  ],
  make: (x, yaw) => new Serpent(spec, x, yaw),
  draw(m, body, s) {
    const b = body as Serpent
    const p = b.points
    const up = ups(p)
    for (let i = p.length - 2; i >= 0; i--) {
      const r = (k: number) => b.r(k) * (1 + (i === 9 ? 0.03 : 0) * Math.sin(b.breath * 6.28))
      m.cone(p[i], r(i), p[i + 1], r(i + 1), SKIN, { k: 0.5, up: up[i], u: [i * spec.seg, (i + 1) * spec.seg] })
    }
    const f = b.headF
    reptileHead(m, { ...parts(b), headF: f }, {
      coat: SKIN,
      under: UNDER,
      skull: 1.95,
      snout: { len: 2.7, r: [1.65, 0.95], drop: 0.12, dip: 0.35 },
      jaw: { len: 4, r: [1.1, 0.72], drop: -0.1 },
      brow: { at: [1.3, 1, 1.15], len: 1.9, r: 0.45, coat: SKIN },
      nostril: 1,
      tongue: { len: 4.8, r: 0.24, coat: TONGUE, fork: true },
    })
    for (const side of [1, -1]) {
      const e = face(1.95, 1.05, 0.1)
      m.paint(at(b.head, f, e[0] + 1.6, e[1] - 0.2, side * e[2] * 0.7), 0.24, at(b.head, f, -1.9, -0.2, side * 1.75), 0.45, MASK, { k: 0.25 })
    }
    eyes(m, b, { at: face(1.95, 0.95, 0.3, 0.86), r: 0.82, splay: 0.85, iris: "#f2cf55", ring: 0.96, pupil: 0.66, slit: 0.26, white: "#2b1a0c", lid: "#a8691f" }, s.wide)
  },
}

/** The bits of a body that a reptile's head needs. */
const parts = (b: Serpent) => ({ head: b.head, jaw: { x: clamp(b.gaze.jaw.x, 0, 1.2) }, tongue: b.gaze.tongue, want: b.want, time: b.time })
