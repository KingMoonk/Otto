import { describe, expect, it } from "vitest"
import { Chute } from "../../src/lib/creature/cloth"
import { dream, type Land, lob, dart, type Plan } from "../../src/lib/creature/land"
import { Dice, finite, len, sub } from "../../src/lib/creature/math"
import { SPECIES } from "../../src/lib/creature/species"

const DT = 1 / 120

describe("throws", () => {
  it("arrive where they should", () => {
    const go = (v: readonly number[], t: number) => [10 + v[0] * t, 20 + v[1] * t - 490 * t * t]
    for (const to of [[60, 40, 0], [-30, 5, 0], [12, 20, 0]] as const) {
      const a = lob([10, 20, 0], to, 8, 980)
      expect(go(a.v, a.air)[0]).toBeCloseTo(to[0], 4)
      expect(go(a.v, a.air)[1]).toBeCloseTo(to[1], 4)
      const b = dart([10, 20, 0], to, 150, 980)
      expect(go(b.v, b.air)[1]).toBeCloseTo(to[1], 4)
    }
  })
  it("come up with many different routes, all within its strength", () => {
    const land: Land = {
      room: [0, 260],
      top: 300,
      surfaces: [
        { id: 0, x0: 0, x1: 260, y: 40, kind: "floor" },
        { id: 1, x0: 20, x1: 160, y: 70, kind: "text" },
        { id: 2, x0: 120, x1: 250, y: 100, kind: "box" },
      ],
      sides: [
        { x: 0, y0: -1e4, y1: 1e4, blocks: -1 },
        { x: 260, y0: -1e4, y1: 1e4, blocks: 1 },
        { x: 120, y0: 60, y1: 100, blocks: 1 },
      ],
    }
    const p = { rest: 10, top: 60, most: 280, g: 980, reach: 10, flips: true, walls: true }
    const dice = new Dice(3)
    const names = new Map<string, Plan>()
    for (let i = 0; i < 4000; i++) {
      const plan = dream(land, land.surfaces[0], [16, 244], p, dice, 1)
      if (!plan) continue
      names.set(plan.name, plan)
      for (const h of plan.hops) expect(Math.abs(h.shot.v[0])).toBeLessThanOrEqual(281)
      expect(plan.hops.at(-1)!.on).toBeTruthy()
    }
    console.log(names.size, [...names.keys()].slice(0, 24).join("  "))
    expect(names.size).toBeGreaterThan(10)
  })
})

describe("parachute", () => {
  it.each(SPECIES.map((s) => [s.id, s] as const))("%s comes down gently, and the cloth holds together", (_, s) => {
    const b = s.make(100, 0.3)
    b.move([0, 300, 0])
    b.leap([20, 0, 0])
    let c: Chute | null = null
    let hit = 0
    let t = 0
    b.onLand = (_p, v) => (hit = v)
    for (; t < 14 && b.state === "leap"; t += DT) {
      b.step(DT, 0)
      if (!c && b.v[1] < -120) c = new Chute(b)
      c?.step(DT, b, 0)
      if (c) expect(c.p.every(finite)).toBe(true)
    }
    expect(b.state).toBe("walk")
    expect(hit).toBeLessThan(120)
    for (let i = 0; i < 200; i++) {
      b.step(DT, 0)
      c!.step(DT, b, 0)
    }
    expect(Math.min(...c!.p.map((p) => p[1]))).toBeGreaterThan(0)
    expect(len(sub(c!.p[0], c!.p[10]))).toBeLessThan(c!.wide * 1.15)
    console.log(`${s.id.padEnd(8)} ${t.toFixed(1)}s, landed at ${hit.toFixed(0)}`)
  })
})

describe("somersaults", () => {
  it("lands on its feet when it judges the swing right, and not when it is far off", () => {
    for (const s of SPECIES) {
      const b = s.make(0, 0.2)
      if (!("flip" in b)) continue
      const land = (miss: number) => {
        const x = s.make(0, 0.2)
        const { v, air } = lob(x.at, [x.at[0] + 10, x.at[1], 0], 60, x.pull)
        x.want = { ...x.want, wings: 0, tense: 1 }
        x.leap(v, { n: 1, air, miss })
        let worst = 1
        for (let i = 0; i < 400 && x.state === "leap"; i++) {
          x.step(DT, 0)
          if (x.v[1] < 0 && x.at[1] < x.size.tall * 0.7) worst = Math.min(worst, x.upright)
        }
        expect(x.state).toBe("walk")
        for (let i = 0; i < 240; i++) x.step(DT, 0)
        expect(x.upright).toBeGreaterThan(0.95)
        return worst
      }
      const [good, bad] = [land(0), land(-0.6)]
      console.log(`${s.id.padEnd(8)} good ${good.toFixed(2)} bad ${bad.toFixed(2)}`)
      expect(good).toBeGreaterThan(0.6)
      // Open wings buy enough time to finish even a weak one.
      if (s.make(0, 0).float > 0.9) expect(bad).toBeLessThan(0.5)
    }
  })
})

