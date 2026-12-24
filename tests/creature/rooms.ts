/** Two rooms and a wall: what the tests about dividers share. */
import { BASE, FLOOR, type Land } from "../../src/lib/creature/land"
import { Mind, type World } from "../../src/lib/creature/mind"
import { reach } from "../../src/lib/creature/otto"
import { SPECIES } from "../../src/lib/creature/species"
import { openAt, type Slab } from "../../src/lib/creature/walls"

export const DT = 1 / 120
export const V: Slab = { id: 901, upright: true, at: 350, lo: -40, hi: 600, thick: 5 }
export const H: Slab = { id: 902, upright: false, at: 220, lo: 352, hi: 700, thick: 5 }
/** The chat on the left, and two panels on top of each other on the right. */
export const WINDOW: Land = {
  room: [0, 700],
  top: 460,
  slabs: [V, H],
  surfaces: [
    { id: FLOOR, x0: 14, x1: 336, y: 60, kind: "floor" },
    { id: BASE, x0: 0, x1: 700, y: 3, kind: "floor" },
    { id: H.id, x0: H.lo, x1: H.hi, y: 222, kind: "floor", slab: H },
    { id: 1, x0: 20, x1: 200, y: 110, kind: "text" },
    { id: 2, x0: 380, x1: 560, y: 90, kind: "text" },
    { id: 3, x0: 380, x1: 600, y: 300, kind: "text" },
  ],
  sides: [
    { x: 0, y0: -1e4, y1: 1e4, blocks: -1 },
    { x: 700, y0: -1e4, y1: 1e4, blocks: 1 },
    { x: 347.5, y0: V.lo, y1: V.hi, blocks: 1, slab: V },
    { x: 352.5, y0: V.lo, y1: V.hi, blocks: -1, slab: V },
  ],
}
export const world = (more: Partial<World> = {}): World => ({ ground: 60, land: WINDOW, cursor: null, caret: null, agent: "idle", read: () => "word", ...more })
export const animals = SPECIES.map((s) => [s.id, s] as const)

export function wake(id: string, x: number, y: number) {
  const body = SPECIES.find((s) => s.id === id)!.make(x, 0.35)
  body.move([0, y, 0])
  const m = new Mind(id, body, 5)
  for (let t = 0; t < 0.6; t += DT) m.step(DT, world())
  return m
}

/** Lets it live, and counts the times it went through a wall where there was no hole. */
export function watch(m: Mind, seconds: number, done: () => boolean) {
  let slips = 0
  let holes = 0
  let by: string | undefined
  for (let t = 0; t < seconds && !done(); t += DT) {
    const was = m.body.at
    const had = m.holes.length
    m.step(DT, world())
    if (m.holes.length > had) {
      holes++
      by = m.holes[m.holes.length - 1].by
    }
    const { at } = m.body
    if (was[0] < V.at !== at[0] < V.at && !openAt(m.holes, V, at[1])) slips++
    if (at[0] > V.at + 2 && was[0] > V.at + 2 && was[1] < H.at !== at[1] < H.at && !openAt(m.holes, H, at[0])) slips++
    if (m.broken) throw new Error(`broke during ${m.act?.name}`)
  }
  return { slips, holes, by }
}

export function send(m: Mind, on: number, x: number) {
  const to = { on: WINDOW.surfaces.find((s) => s.id === on)!, x }
  ;(m as unknown as { begin(b: object): void }).begin({ name: "test", prio: 2, run: (m: Mind) => reach(m, to) })
}
