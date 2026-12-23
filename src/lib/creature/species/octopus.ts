import type { Species } from "."
import { eyes } from "../anatomy"
import { at, clamp, lerp, mix, norm, type V3 } from "../math"
import { linear } from "../model"
import { Octopod, type OctopodSpec } from "../octopod"

const spec: OctopodSpec = {
  n: 7,
  seg: 2,
  grip: 5,
  r: (t) => lerp(1.35, 0.22, t ** 0.8),
  tall: 6.6,
  girth: 3.1,
  home: [7.6, 5.6],
  mantle: 3.7,
  speed: 95,
  accel: 380,
  gaze: { hz: 2.6, yaw: 0.9 },
}

const SKIN = 1
const ARM = 2
const SUCKER = 3
const BUMP = 4

/** Its colour is its mood: deep red at rest, pale when startled. */
const CALM: readonly [V3, V3] = [linear("#a34a3d"), linear("#6b2233")]
const PALE: readonly [V3, V3] = [linear("#e0c3b4"), linear("#b98c8a")]

export const octopus: Species = {
  id: "octopus",
  kind: "Octopus",
  name: "Inky",
  accent: "#e08ad6",
  size: 1.42,
  coats: [
    { base: "#4a1a24", gloss: 0.3 },
    { base: "#a34a3d", back: "#6b2233", backing: 0.85, belly: "#dba48c", bellying: 0.6, mark: "#e0a07c", pattern: "mottle", size: 0.55, marking: 0.4, gloss: 0.22, relief: "skin", grain: 1.1, depth: 1 },
    { base: "#a34a3d", back: "#6b2233", backing: 0.85, belly: "#ecc7b2", bellying: 1, crisp: 0.5, mark: "#e0a07c", pattern: "mottle", size: 0.6, marking: 0.3, gloss: 0.22, relief: "skin", grain: 1.3, depth: 0.8 },
    { base: "#f3dccb", gloss: 0.2 },
    { base: "#8a3a3a", gloss: 0.2 },
  ],
  make: (x, yaw) => new Octopod(spec, x, yaw),
  draw(m, body, s) {
    const b = body as Octopod
    const flash = clamp(b.gaze.puff.x)
    for (const coat of [SKIN, ARM]) m.tint(coat, mix(CALM[0], PALE[0], flash), mix(CALM[1], PALE[1], flash))
    const { p: c } = b.core
    const bag = b.bag.p
    const lean = norm([bag[0] - c[0], bag[1] - c[1], bag[2] - c[2]])
    const up = norm(mix([0, 1, 0], [-b.headF.f[0], 0, -b.headF.f[2]], 0.4))
    const swell = 1 + Math.sin(b.breath * 6.28) * 0.035
    // Bag, head, and the web that ties the arms together.
    m.cone(mix(c, bag, 0.35), 2.9, bag, spec.mantle * swell, SKIN, { k: 1.8, up, u: [0, 4] })
    m.cone(bag, spec.mantle * swell * 0.96, [bag[0] + lean[0] * 2, bag[1] + lean[1] * 2, bag[2] + lean[2] * 2], 2.3 * swell, SKIN, { k: 1.6, up, u: [4, 7] })
    m.ball([c[0], c[1] - 0.1, c[2]], spec.girth, SKIN, { k: 1.8, up: [0, 1, 0] })
    for (const a of b.arms) {
      const outward = norm([Math.cos(a.angle) * 0.7, 1, Math.sin(a.angle) * 0.7])
      m.tube(a.rope.p, (t) => spec.r(t), ARM, { up: outward, k: 0.6, soft: (t) => (t < 0.1 ? 2.2 : 0.5) })
    }
    const f = b.headF
    for (const side of [1, -1]) {
      m.ball(at(b.head, f, 0.5, 1.15, side * 1.75), 1.4, SKIN, { k: 1, up: f.u })
      m.cone(at(b.head, f, 0.3, 2.5, side * 1.8), 0.36, at(b.head, f, -0.1, 3.3 + s.wide * 0.4, side * 2.1), 0.12, BUMP, { k: 0.4 })
      m.paint(at(b.head, f, 1.4, 0.1, side * 2.2), 0.3, at(b.head, f, 0.4, -0.1, side * 2.8), 0.3, SUCKER, { k: 0.4 })
    }
    eyes(m, b, { at: [0.95, 1.35, 2.05], r: 1.16, splay: 0.85, iris: "#e8c06a", ring: 0.96, pupil: 0.72, slit: -0.32, white: "#24150f", lid: "#7d2f38" }, s.wide)
  },
}
