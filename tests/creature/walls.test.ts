import { describe, expect, it } from "vitest"
import { mergeFlat, mergeUpright } from "../../src/lib/dividerScan"
import { HAS_LOOK } from "../../src/lib/creature/holes"
import { ordersOf } from "../../src/lib/creature/orders"
import { between, type Hole, Keeper, passable, tend, WAITS } from "../../src/lib/creature/walls"
import { animals, DT, H, send, V, wake, watch, WINDOW, world } from "./rooms"

const hole = (more: Partial<Hole> = {}): Hole => ({ slab: V, by: "fox", at: 80, half: 20, way: 1, work: 1, open: 1, heal: 0, age: 0, ready: 0, left: 0, seed: 1, near: "", far: "", wall: "", ...more })

describe("dividers are walls for the animals", { timeout: 60_000 }, () => {
  it.each(animals)("%s gets to work as soon as it stands at the wall, whichever ledge that is", (id) => {
    // Two floors nearly level with each other, and a bit of text: whoever hops lands on any of them.
    const [floor, ...rest] = WINDOW.surfaces
    const land = { ...WINDOW, surfaces: [{ ...floor, x0: 0, x1: 700, y: 4 }, ...rest, { id: 9, x0: 369, x1: 380, y: 13, kind: "text" as const }] }
    for (const x of [250, 302, 372, 396]) {
      const m = wake(id, x, 4)
      m.stop()
      m.command([{ kind: "breach" }])
      const left = m.body.at[0] < V.at
      let hole = 0
      for (let t = 0; t < 20 && m.act?.name !== "own" && m.body.at[0] < V.at === left; t += DT) {
        m.step(DT, world({ land, ground: 4 }))
        if (!hole && m.holes.length) hole = t
      }
      expect(m.body.at[0] < V.at).toBe(!left)
      expect(m.holes).toHaveLength(1)
      // An octopus takes its time.
      expect(hole).toBeLessThan(id === "octopus" ? 6 : 3)
    }
  })

  it.each(animals)("%s makes a hole of its own to get to the panel next door", (id) => {
    const m = wake(id, 150, 60)
    send(m, 2, 470)
    const seen = watch(m, 45, () => m.body.at[0] > V.at + 20 && m.body.state === "walk")
    expect(m.body.at[0]).toBeGreaterThan(V.at)
    expect(seen.slips).toBe(0)
    expect(seen.holes).toBeGreaterThan(0)
    expect(seen.by).toBe(id)
    expect(HAS_LOOK).toContain(id)
  })

  it.each(animals)("%s is stopped by a closed divider, however hard it is thrown", (id) => {
    const m = wake(id, 250, 60)
    m.grab(m.body.at)
    m.step(DT, world())
    m.drop([520, 160, 0])
    const { slips } = watch(m, 2.5, () => m.holes.length > 0)
    expect(slips).toBe(0)
    expect(m.body.at[0]).toBeLessThan(V.at)
  })

  it("breaks through when told to, and stays there for a while", () => {
    const m = wake("fox", 250, 60)
    m.command([{ kind: "breach" }])
    watch(m, 40, () => m.body.at[0] > V.at && !m.orders.length && m.act?.name !== "orders")
    expect(m.body.at[0]).toBeGreaterThan(V.at)
    expect(m.visit).toBeGreaterThan(m.t + 5)
    watch(m, 6, () => false)
    expect(m.body.at[0]).toBeGreaterThan(V.at)
    expect(ordersOf([{ action: "breach_divider" }]).map((o) => o.kind)).toEqual(["breach"])
  })
})

describe("holes", () => {
  it("let through only what fits, and only while they are open", () => {
    expect(between(WINDOW, [300, 80, 0], [400, 80, 0])?.id).toBe(V.id)
    expect(between(WINDOW, [300, 80, 0], [400, 80, 0], [hole()])).toBeNull()
    expect(between(WINDOW, [300, 140, 0], [400, 140, 0], [hole()])?.id).toBe(V.id)
    expect(passable(hole({ open: 0.5 }))).toBe(false)
    expect(passable(hole({ heal: 0.5 }))).toBe(false)
  })

  it("close behind whoever used them, and when nobody comes", () => {
    const age = (h: Hole, seconds: number) => {
      let holes = [h]
      for (let t = 0; t < seconds; t += DT) holes = tend(holes, WINDOW, DT)
      return holes
    }
    expect(age(hole({ left: 0.01 }), 1)).toHaveLength(1)
    expect(age(hole({ left: 0.01 }), 2)).toHaveLength(0)
    expect(age(hole(), WAITS - 1)[0].heal).toBe(0)
    expect(age(hole(), WAITS + 2)).toHaveLength(0)
  })

  it("move with their divider and go when it does", () => {
    const moved = { ...V, at: 300 }
    expect(tend([hole()], { ...WINDOW, slabs: [moved] }, DT)[0].slab.at).toBe(300)
    expect(tend([hole()], { ...WINDOW, slabs: [H] }, DT)).toHaveLength(0)
  })

  it("take whoever stands at a wall along when it is dragged", () => {
    const keeper = new Keeper()
    const clip = (at: number, x: number) => keeper.clip([0, 700], [{ ...V, at }], [], [x, 60, 0], 10, [12, 12], DT)
    expect(clip(350, 320)[1]).toBeLessThanOrEqual(350)
    let hi = 700
    for (let at = 350; at > 280; at -= 1) hi = clip(at, Math.min(320, hi))[1]
    expect(hi).toBeLessThan(281)
  })
})

describe("finding the dividers", () => {
  it("sees a handle and the panels beside it as one", () => {
    const found = mergeUpright([
      { x: 300, top: 40, bottom: 800 },
      { x: 297, top: 60, bottom: 780 },
      { x: 303, top: 40, bottom: 790 },
      { x: 600, top: 40, bottom: 800 },
    ])
    expect(found.map((d) => Math.round(d.x))).toEqual([300, 600])
    expect(found[0]).toMatchObject({ top: 40, bottom: 800 })
  })

  it("keeps dividers apart that only share a line", () => {
    expect(mergeUpright([{ x: 300, top: 40, bottom: 300 }, { x: 300, top: 320, bottom: 800 }])).toHaveLength(2)
    expect(mergeFlat([{ y: 200, left: 0, right: 300 }, { y: 206, left: 10, right: 320 }, { y: 200, left: 400, right: 700 }])).toHaveLength(2)
  })
})
