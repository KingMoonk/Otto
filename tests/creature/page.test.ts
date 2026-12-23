import { describe, expect, it } from "vitest"
import type { Land } from "../../src/lib/creature/land"
import { finite } from "../../src/lib/creature/math"
import { Mind, type World } from "../../src/lib/creature/mind"
import { SPECIES } from "../../src/lib/creature/species"

const DT = 1 / 120

const PAGE: Land = {
  room: [-8, 262],
  top: 330,
  surfaces: [
    { id: 0, x0: 0, x1: 254, y: 60, kind: "floor" },
    { id: 1, x0: 4, x1: 190, y: 92, kind: "text" },
    { id: 2, x0: 4, x1: 230, y: 108, kind: "text" },
    { id: 3, x0: 4, x1: 120, y: 124, kind: "text" },
    { id: 4, x0: 110, x1: 250, y: 158, kind: "box" },
    { id: 5, x0: 4, x1: 210, y: 200, kind: "text" },
  ],
  sides: [
    { x: -8, y0: -1e4, y1: 1e4, blocks: -1 },
    { x: 262, y0: -1e4, y1: 1e4, blocks: 1 },
    { x: 110, y0: 134, y1: 158, blocks: 1 },
  ],
}
const WORDS = ["the", "error", "lizard", "?", "done", "fish", "cat", "1234", "extraordinarily"]

describe("on a page", { timeout: 60_000 }, () => {
  it.each(SPECIES.map((s) => [s.id, s] as const))("%s explores, tries things out and never gets stuck", (id, s) => {
    const body = s.make(120, 0.35)
    body.move([0, 60, 0])
    const m = new Mind(id, body, 11)
    const did = new Map<string, number>()
    let air = 0
    let high = 0
    for (let i = 0; i < 120 * 170; i++) {
      const world: World = { ground: 60, land: PAGE, cursor: null, caret: null, agent: "idle", read: (_, x) => WORDS[Math.abs(Math.floor(x / 9)) % WORDS.length] }
      if (i % 2400 === 0) m.play = 1
      // Somebody is around.
      m.quiet = Math.min(m.quiet, 20)
      const was = m.act?.name
      m.step(DT, world)
      if (m.act && m.act.name !== was) did.set(m.act.name, (did.get(m.act.name) ?? 0) + 1)
      if (!finite(body.at) || m.broken) throw new Error(`broke during ${m.act?.name}`)
      air = body.state === "leap" ? air + DT : 0
      if (air > 8) throw new Error(`never came down from ${m.act?.name}`)
      high = Math.max(high, m.high)
      expect(body.at[0]).toBeGreaterThan(-12)
      expect(body.at[0]).toBeLessThan(266)
      if (body.state === "walk") expect(body.at[1]).toBeGreaterThan(m.world.ground)
    }
    const moves = Object.entries(m.memory.moves).map(([k, [t, h]]) => `${k} ${h}/${t}`)
    console.log(`${id.padEnd(8)} high ${high.toFixed(0)} | ${[...did].map(([k, v]) => `${k} ${v}`).join(", ")} | ${moves.join("  ")}`)
    expect(high).toBeGreaterThan(20)
    expect(m.been.size).toBeGreaterThan(1)
    expect(moves.length).toBeGreaterThan(0)
  })

  const base = { ground: 60, land: PAGE, caret: null, agent: "idle" } as const
  const rubbed = (id: string, s: (typeof SPECIES)[number], seed: number) => {
    const body = s.make(120, 0.35)
    body.move([0, 60, 0])
    const m = new Mind(id, body, seed)
    for (let i = 0; i < 120; i++) m.step(DT, { ...base, cursor: null })
    let petted = 0
    for (let i = 0; i < 480; i++) {
      const x = body.at[0] + Math.sin(i * DT * 11) * body.size.half * 0.5
      // The hand stays on its skin.
      let y = body.at[1] + 14
      while (y > 60 && body.touch(x, y) > 0.8) y -= 0.5
      m.step(DT, { ...base, cursor: [x, y, 0] })
      if (m.act?.name === "petted") petted += DT
    }
    return { m, body, petted }
  }
  it.each(SPECIES.map((s) => [s.id, s] as const))("%s enjoys being rubbed back and forth, and opens a parachute when thrown high", (id, s) => {
    const { m, body, petted: first } = rubbed(id, s, 5)
    // One of them may have been in the middle of something when the hand came.
    const petted = (first + rubbed(id, s, 6).petted + rubbed(id, s, 7).petted) / 3
    expect(petted).toBeGreaterThan(2)
    m.grab(body.at)
    for (let i = 0; i < 120; i++) {
      m.drag([120, 60 + i * 2, 0])
      m.step(DT, { ...base, cursor: [120, 60 + i * 2, 0] })
    }
    m.drop([10, 60, 0])
    let chute = false
    let t = 0
    for (; t < 14 && (t < 0.5 || body.state === "leap"); t += DT) {
      m.step(DT, { ...base, cursor: null })
      chute ||= !!m.chute
    }
    console.log(`${id.padEnd(8)} petted ${petted.toFixed(1)}s, chute ${chute}, down after ${t.toFixed(1)}s`)
    expect(body.state).toBe("walk")
    expect(m.on?.id).toBe(0)
    // Those with real wings glide instead.
    expect(chute).toBe(body.float > 0.6)
  })
})
