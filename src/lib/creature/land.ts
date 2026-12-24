/** The page as a place: what can be stood on, and what can be run into. */
import { type Dice, type V3 } from "./math"
import { inTheWay, type Slab } from "./walls"

export interface Surface {
  /** Stays the same while the thing on the page does. FLOOR is the edge of the input box, BASE the bottom of the window. */
  id: number
  x0: number
  x1: number
  y: number
  kind: "floor" | "text" | "box"
  /** The top of a divider: nobody falls through it, whatever they are aiming for. */
  slab?: Slab
}

/** The side of something. `blocks` is the direction of travel that it stops. */
export interface Side {
  x: number
  y0: number
  y1: number
  blocks: 1 | -1
  /** The face of a divider. */
  slab?: Slab
}

export interface Land {
  room: readonly [number, number]
  /** Highest point an animal may be. */
  top: number
  surfaces: readonly Surface[]
  sides: readonly Side[]
  /** Dividers between panels. Solid from every side. */
  slabs?: readonly Slab[]
}

export const FLOOR = 0
/** The bottom of the window, for whoever misses the input box. Only there when the box does not fill it. */
export const BASE = -1
export const floorOf = (l: Land) => l.surfaces.find((s) => s.id === FLOOR)!

// ------------------------------------------------------------------- ballistics

export interface Shot {
  v: V3
  air: number
}

/** The throw that lands on `to`, passing `clear` above the higher end. */
export function lob(from: V3, to: V3, clear: number, g: number): Shot {
  const rise = Math.max(from[1], to[1]) + clear - from[1]
  const vy = Math.sqrt(2 * g * Math.max(1, rise))
  const air = (vy + Math.sqrt(Math.max(0, vy * vy - 2 * g * (to[1] - from[1])))) / g
  return { v: [(to[0] - from[0]) / air, vy, 0], air }
}

/** The throw that gets to `to` at a given speed across. */
export function dart(from: V3, to: V3, vx: number, g: number): Shot {
  const air = Math.max(0.05, Math.abs(to[0] - from[0]) / vx)
  return { v: [(to[0] - from[0]) / air, (to[1] - from[1]) / air + (g * air) / 2, 0], air }
}

// ------------------------------------------------------------------ making it up

export interface Powers {
  /** Height of its middle when standing, and the highest and widest it can jump. */
  rest: number
  top: number
  most: number
  g: number
  /** Distance of its middle from a wall it has its feet on. */
  reach: number
  /** Can go head over heels, and can kick off a wall. */
  flips: boolean
  walls: boolean
}

export interface Hop {
  to: V3
  shot: Shot
  /** Times head over heels on the way. Positive is backwards. */
  n: number
  side?: Side
  on?: Surface
}

export interface Plan {
  start: number
  hops: Hop[]
  /** What kind of thing this is, for remembering how it went last time. */
  name: string
}

/** Pushing off for good takes this long, and sinks in this far at a given speed. */
export const KICK = 0.1
export const sink = (vx: number) => (Math.abs(vx) * KICK) / 4

/**
 * Thinks up a way through the room: a few random ideas of where to jump, kick
 * and turn over, thrown away unless physics and its own strength allow them.
 * No sequence is written down anywhere.
 */
export function dream(land: Land, on: Surface, span: readonly [number, number], p: Powers, dice: Dice, wild: number): Plan | null {
  const start = dice.range(span[0], span[1])
  let at: V3 = [start, on.y + p.rest, 0]
  let away = 0
  const hops: Hop[] = []
  const name: string[] = []
  for (let depth = 0; depth < 4; depth++) {
    const last = hops.at(-1)
    const top = p.top * (last ? 0.85 : 1)
    const vmax = Math.sqrt(2 * p.g * top)
    let hop: Hop | null = null
    if (p.walls && depth < 3 && dice.chance(wild * (depth ? 0.4 : 0.75))) {
      const near = land.sides.filter((s) => {
        const d = (s.x - at[0]) * s.blocks
        return d > p.reach + 9 && d < p.most * 0.5 && (!away || s.blocks === away) && s.y1 > at[1] + 4 && s.y0 < at[1] + top
      })
      if (near.length) {
        const s = dice.pick(near)
        const y = dice.range(Math.max(at[1] + 4, s.y0 + 3), Math.min(at[1] + top * 0.85, s.y1 - 2, land.top - p.rest))
        const to: V3 = [s.x - s.blocks * p.reach, y, 0]
        const shot = dart(at, to, p.most * dice.range(0.6, 0.95), p.g)
        // It has to be able to, and it should not arrive on the way down.
        if (y > at[1] && shot.v[1] > 0 && shot.v[1] <= vmax && shot.v[1] - p.g * shot.air > -60) hop = { to, shot, n: 0, side: s }
      }
    }
    if (!hop) {
      const free = land.surfaces.filter((s) => s.y + p.rest < at[1] + top - 3 && s.x1 - s.x0 > p.reach * 1.2)
      if (!free.length) return null
      const s = dice.pick(free)
      const edge = Math.min((s.x1 - s.x0) / 2, p.reach * 0.7)
      const x = dice.range(s.x0 + edge, s.x1 - edge)
      const to: V3 = [x, s.y + p.rest, 0]
      if (away && (x - at[0]) * away < 6) return null
      const high = Math.max(to[1] - at[1], 0)
      const shot = lob(at, to, dice.range(4, Math.max(5, top - high)), p.g)
      if (Math.abs(shot.v[0]) > p.most || shot.v[1] > vmax * 1.01) return null
      hop = { to, shot, n: 0, on: s }
    }
    // Head over heels, if there is time for it.
    if (p.flips && hop.on && dice.chance(wild * 0.7)) {
      const most = Math.floor(hop.shot.air / 0.35)
      if (most > 0) {
        const back = last ? dice.chance(0.85) : dice.chance(0.5)
        hop.n = (back ? 1 : -1) * (most > 1 && dice.chance(0.35) ? 2 : 1)
      }
    }
    // Not through a divider.
    if (inTheWay(land, at, hop.shot.v, hop.shot.air, p.g)) return null
    name.push(`${hop.n > 0 ? "back" : hop.n < 0 ? "front" : ""}${Math.abs(hop.n) > 1 ? "2" : ""}${hop.side ? "wall" : hop.on!.y > on.y + 6 ? "up" : hop.on!.y < on.y - 6 ? "down" : "level"}`)
    hops.push(hop)
    if (hop.on) return { start, hops, name: name.join(">") }
    away = -hop.side!.blocks
    at = hop.to
  }
  return null
}
