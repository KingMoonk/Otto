import { describe, expect, it } from "vitest"
import { finite, type V3 } from "../../src/lib/creature/math"
import { Mind, type World } from "../../src/lib/creature/mind"
import { SPECIES } from "../../src/lib/creature/species"

const DT = 1 / 120

describe.each(SPECIES.map((s) => [s.id, s] as const))("%s", (id, s) => {
  it("lives through a busy day without breaking", () => {
    const body = s.make(120, 0.35)
    body.span = [16, 270]
    body.move([0, 40, 0])
    const m = new Mind(id, body, 7)
    const did = new Map<string, number>()
    let air = 0
    let longest = 0
    let ground = 40
    let out = 0
    const start = performance.now()
    for (let i = 0; i < 120 * 150; i++) {
      const t = i * DT
      const phase = t % 50
      // Text box growing by a line and shrinking again.
      if (Math.abs(phase - 12) < DT) ground = 54
      if (Math.abs(phase - 20) < DT) ground = 40
      const agent: World["agent"] = t < 100 ? (phase < 20 ? "idle" : phase < 36 ? "busy" : phase < 42 ? "waiting" : "idle") : "none"
      const cursor: V3 | null = phase < 34 && t < 100 ? [140 + 130 * Math.sin(t * 0.8), ground + 14 + 20 * Math.sin(t * 2.3), 0] : null
      const caret: V3 | null = phase > 10 && phase < 18 ? [30 + (phase - 10) * 20, ground - 8, 8] : null
      if (Math.abs(phase - 20) < DT / 2 && t < 100) m.cue("sent", [270, ground - 10, 0])
      if (Math.abs(phase - 42) < DT / 2 && t < 100) m.cue("done")
      if (Math.abs(phase - 46) < DT / 2 && t < 100) m.poke()
      if (Math.abs(phase - 5) < DT / 2 && t < 100) m.grab(body.at)
      if (phase > 5 && phase < 6.5 && m.held) m.drag([140 + 60 * Math.sin(t * 3), ground + 70, 0])
      if (Math.abs(phase - 6.5) < DT / 2 && t < 100) m.drop([160, 120, 0])
      m.step(DT, { ground, cursor, caret, agent })
      if (m.act) did.set(m.act.name, (did.get(m.act.name) ?? 0) + DT)
      if (!finite(body.at) || !finite(body.nose) || m.broken) throw new Error(`broke at ${t.toFixed(2)} during ${m.act?.name}`)
      air = body.state === "leap" ? air + DT : 0
      longest = Math.max(longest, air)
      if (body.at[0] < 5 || body.at[0] > 281) out++
      if (body.state === "walk") expect(body.at[1]).toBeGreaterThan(ground)
    }
    console.log(`${id.padEnd(8)} ${((performance.now() - start) / 18000 * 1000).toFixed(0)}us ${[...did].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(", ")}`)
    expect(out).toBe(0)
    expect(longest).toBeLessThan(3.5)
    for (const must of ["read", "chase", "work", "beg", "celebrate", "held", "sleep"]) expect([...did.keys()]).toContain(must)
    expect(did.size).toBeGreaterThan(11)
    expect(m.act?.name).toBe("sleep")
  })
})
