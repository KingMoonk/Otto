import { describe, expect, it } from "vitest"
import { dist, finite } from "../../src/lib/creature/math"
import { Legged } from "../../src/lib/creature/legged"
import { Model, place } from "../../src/lib/creature/model"
import type { Octopod } from "../../src/lib/creature/octopod"
import type { Serpent } from "../../src/lib/creature/serpent"
import { SPECIES } from "../../src/lib/creature/species"

const DT = 1 / 120
const legged = SPECIES.filter((s) => s.make(0, 0.35) instanceof Legged)

describe.each(legged.map((s) => [s.id, s] as const))("%s", (_, species) => {
  it("stands with every foot drawn exactly on the ground line", () => {
    const b = species.make(0, 0.35) as Legged
    for (let i = 0; i < 240; i++) b.step(DT, 0)
    for (const leg of b.legs) {
      expect(leg.down).toBe(true)
      // Bottom of the foot on the screen, whether the leg is near or far.
      expect(Math.abs(place(leg.foot)[1] - leg.spec.r[3])).toBeLessThan(0.05)
    }
  })

  it("never slides a planted foot or drops its body while walking", () => {
    for (const gait of (species.make(0, 0) as Legged).spec.gaits) {
      const b = species.make(0, 0.1) as Legged
      b.want = { ...b.want, vx: gait.speed, yaw: 0.1 }
      let planted = 0
      const from = b.at[0]
      for (let i = 0; i < 480; i++) {
        const before = b.legs.map((l) => ({ down: l.down, foot: l.foot }))
        b.step(DT, 0)
        for (const [k, leg] of b.legs.entries()) {
          expect(finite(leg.foot) && finite(leg.knee) && finite(leg.hock)).toBe(true)
          expect(leg.foot[1]).toBeGreaterThan(leg.spec.r[3] - 0.01)
          if (before[k].down && leg.down) expect(dist(before[k].foot, leg.foot)).toBeLessThan(0.02)
          planted += leg.down ? 1 : 0
        }
        if (i > 120 && !b.spec.hop) expect(b.chest.p[1]).toBeGreaterThan(b.spec.stand[1] * 0.68)
      }
      expect(planted).toBeGreaterThan(0)
      expect(b.at[0] - from).toBeGreaterThan(gait.speed * 4 * 0.45)
    }
  })

  it("fits into the renderer", () => {
    const m = new Model(species.coats)
    const b = species.make(0, 0.35)
    b.want = { ...b.want, jaw: 1, wings: 1, puff: 1, tongue: 1 }
    for (let i = 0; i < 120; i++) b.step(DT, 0)
    m.begin([0, 0, 0])
    species.draw(m, b, { wide: 1 })
    expect(m.n).toBeLessThan(128)
    expect(m.parts.every(Number.isFinite)).toBe(true)
  })
})

describe("octopus", () => {
  it("holds on with its suckers while it crawls", () => {
    for (const speed of [15, 50, 90]) {
      const b = SPECIES.find((s) => s.id === "octopus")!.make(0, 0.35) as Octopod
      b.want = { ...b.want, vx: speed }
      for (let i = 0; i < 480; i++) {
        const before = b.arms.map((a) => ({ down: a.down, foot: a.foot }))
        b.step(DT, 0)
        for (const [k, a] of b.arms.entries()) {
          expect(a.rope.p.every(finite)).toBe(true)
          if (before[k].down && a.down) expect(dist(before[k].foot, a.foot)).toBeLessThan(0.02)
          if (a.down) expect(Math.abs(place(a.rope.p[b.spec.grip])[1] - b.r(b.spec.grip))).toBeLessThan(0.05)
        }
      }
      expect(b.at[0]).toBeGreaterThan(speed * 4 * 0.6)
      expect(b.at[1]).toBeGreaterThan(b.spec.tall * 0.6)
    }
  })
})

describe("snake", () => {
  it("flows along its own track and lies on the ground", () => {
    const b = SPECIES.find((s) => s.id === "snake")!.make(0, 0.35) as Serpent
    b.want = { ...b.want, vx: 40 }
    for (let i = 0; i < 480; i++) {
      b.step(DT, 0)
      for (const [k, p] of b.points.entries()) {
        expect(finite(p)).toBe(true)
        expect(p[1]).toBeGreaterThan(b.r(k) * 0.9)
      }
    }
    expect(b.at[0]).toBeGreaterThan(60)
  })
})
