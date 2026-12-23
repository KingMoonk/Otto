import { describe, expect, it } from "vitest"
import { ANIMALS, animalOf, findMascot, pickMascot } from "../../shared/mascots"
import { createDefaultConfig } from "../../shared/defaults"
import { BASE, FLOOR, type Land } from "../../src/lib/creature/land"
import { finite } from "../../src/lib/creature/math"
import { Mind, type World } from "../../src/lib/creature/mind"
import { ordersOf } from "../../src/lib/creature/orders"
import { SPECIES } from "../../src/lib/creature/species"
import { MASCOT_VARIABLES, mascotColours } from "../../src/lib/mascotTheme"

const DT = 1 / 120
/** A window with the box in the middle, some panels around it, and a floor below. */
const WINDOW: Land = {
  room: [0, 700],
  top: 440,
  surfaces: [
    { id: FLOOR, x0: 220, x1: 480, y: 70, kind: "floor" },
    { id: BASE, x0: 0, x1: 700, y: 3, kind: "floor" },
    { id: 1, x0: 230, x1: 420, y: 108, kind: "text" },
    { id: 2, x0: 230, x1: 460, y: 160, kind: "text" },
    { id: 3, x0: 500, x1: 690, y: 330, kind: "text" },
    { id: 4, x0: 10, x1: 190, y: 250, kind: "box" },
  ],
  sides: [
    { x: 0, y0: -1e4, y1: 1e4, blocks: -1 },
    { x: 700, y0: -1e4, y1: 1e4, blocks: 1 },
  ],
}
const world = (more: Partial<World> = {}): World => ({ ground: 70, land: WINDOW, cursor: null, caret: null, agent: "idle", read: () => "word", ...more })
const animals = SPECIES.map((s) => [s.id, s] as const)

function wake(id: string, x = 350, y = 70, seed = 3) {
  const s = SPECIES.find((s) => s.id === id)!
  const body = s.make(x, 0.35)
  body.move([0, y, 0])
  return new Mind(id, body, seed)
}
function run(m: Mind, seconds: number, w: World, until?: () => boolean) {
  const seen = new Set<string>()
  for (let t = 0; t < seconds; t += DT) {
    m.step(DT, w)
    if (m.act) seen.add(m.act.name)
    if (m.broken || !finite(m.body.at)) throw new Error(`broke during ${m.act?.name}`)
    if (until?.()) break
  }
  return seen
}

describe("animals in Otto", { timeout: 60_000 }, () => {
  it.each(animals)("%s gets back to the chat box from the bottom of the window", (id) => {
    const m = wake(id, 80, 3)
    run(m, 1, world())
    expect(m.on?.id).toBe(BASE)
    run(m, 45, world(), () => m.on?.id === FLOOR && m.body.state === "walk")
    expect(m.on?.id).toBe(FLOOR)
  })

  it.each(animals)("%s goes to where Otto edits and keeps at it", (id) => {
    const m = wake(id)
    const task = { kind: "edit", at: [590, 338, 0] } as const
    const seen = run(m, 40, world({ agent: "busy", task: { ...task, at: [590, 338, 0] } }), () => m.on?.id === 3 && m.body.state === "walk")
    expect(seen).toContain("assist")
    expect(m.on?.id).toBe(3)
  })

  it.each(animals)("%s takes the news about tests and saved files", (id) => {
    for (const [news, act] of [["pass", "triumph"], ["fail", "ohno"], ["saved", "stamp"]] as const) {
      const m = wake(id)
      run(m, 1, world())
      m.cue(news)
      expect(run(m, 6, world())).toContain(act)
    }
    // In the middle of work as well, and without being called back to it halfway.
    const m = wake(id)
    const busy = world({ agent: "busy", task: { kind: "search", at: [340, 116, 0] } })
    run(m, 8, busy, () => m.act?.name === "assist" && !m.lift && m.body.state === "walk")
    m.cue("fail")
    run(m, 4, busy, () => m.act?.name === "ohno")
    let s = 0
    run(m, 4, busy, () => (s += DT) && m.act?.name !== "ohno")
    expect(s).toBeGreaterThan(1.8)
  })

  it.each(animals)("%s does what it is told", (id) => {
    const m = wake(id)
    run(m, 1, world())
    m.command(ordersOf([{ action: "backflip" }, { action: "express", emotion: "happy" }, { action: "fire_laser" }, { action: "jetpack" }]))
    expect(run(m, 60, world(), () => !m.orders.length && m.act?.name !== "orders")).toContain("orders")
    expect(m.orders).toHaveLength(0)
  })
})

describe("companion choice", () => {
  it("lists exactly the animals there are, with their names and colours", () => {
    expect(ANIMALS.map((a) => [a.id, a.name, a.accent]).sort()).toEqual(SPECIES.map((s) => [s.id, s.name, s.accent]).sort())
  })
  it("finds one by name, kind or id", () => {
    expect(findMascot("Ember")?.id).toBe("fox")
    expect(findMascot("t-rex")?.id).toBe("trex")
    expect(findMascot("OTTO")?.id).toBe("otto")
    expect(findMascot("unicorn")).toBeNull()
    expect(animalOf("otto")).toBeNull()
  })
  it("brings its colours, and takes them away again", () => {
    const c = createDefaultConfig("C:/work")
    const fox = pickMascot({ ...c, spiderEnabled: false }, "fox")
    expect(fox).toMatchObject({ mascot: "fox", theme: "companion", spiderEnabled: true })
    expect(pickMascot(fox, "otto")).toMatchObject({ mascot: "otto", theme: "cyberpunk" })
    expect(pickMascot({ ...fox, theme: "nordic" }, "otto").theme).toBe("nordic")
  })
  it("colours every variable, readably", () => {
    const light = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const contrast = (a: string, b: string) => (light(a) + 0.05) / (light(b) + 0.05)
    for (const a of ANIMALS) {
      const c = mascotColours(a.id)!
      expect(Object.keys(c)).toEqual(MASCOT_VARIABLES)
      expect(contrast(c["--sa-text"], c["--sa-surface-2"])).toBeGreaterThan(10)
      expect(contrast(c["--sa-text-muted"], c["--sa-surface-2"])).toBeGreaterThan(4.5)
      expect(contrast(c["--sa-accent"], c["--sa-surface-2"])).toBeGreaterThan(4.5)
    }
    expect(mascotColours("otto")).toBeNull()
  })
})

describe("picked up", () => {
  it.each(animals)("%s is not thrown about when lifted from the bottom of the window", (id) => {
    const m = wake(id, 80, 3)
    run(m, 1, world())
    const at = m.body.at
    m.grab(at)
    let fast = 0
    for (let i = 0; i < 60; i++) {
      m.drag([at[0], at[1] + 3 + i * 0.2, 0])
      m.step(DT, world())
      fast = Math.max(fast, Math.abs(m.body.v[1]))
    }
    expect(m.body.at[1]).toBeLessThan(45)
    expect(fast).toBeLessThan(400)
  })
})
