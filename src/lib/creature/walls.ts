/**
 * Dividers between panels are solid, for the animals as for Otto's spider, and by the same rules.
 * The only way across is a hole that somebody made, for as long as it stays open.
 */
import { type HorizontalDividerSpan, segmentCrossesHorizontalDivider, segmentCrossesSolidDivider, type SolidDividerSpan } from "../spiderDividers"
import type { Land } from "./land"
import { clamp, type V3 } from "./math"

/** A divider in the units of the animals, y up. */
export interface Slab {
  id: number
  /** Stands between two panels side by side, or lies between two on top of each other. */
  upright: boolean
  /** Its x if it stands, its y if it lies, and where it begins and ends. */
  at: number
  lo: number
  hi: number
  thick: number
}

export interface Hole {
  slab: Slab
  /** Which animal made it: everyone has their own way. */
  by: string
  /** Middle of it along the slab, and half its length. */
  at: number
  half: number
  /** Going right or up is 1, left or down is -1. */
  way: 1 | -1
  /** 0…1: how far the work has come, how far it is open, and how far it has closed again. */
  work: number
  open: number
  heal: number
  age: number
  /** Seconds it has been ready, and seconds since it was used or given up. */
  ready: number
  left: number
  seed: number
  /** Colours of the panels before and behind it, and of the divider itself. */
  near: string
  far: string
  wall: string
}

/** Stays open this long when nobody comes through, and closes this quickly. */
export const WAITS = 7
const HEALS = 1.5

export const passable = (h: Hole) => h.open >= 0.72 && h.heal < 0.28

/** Whether something can go through this slab at that place. */
export const openAt = (holes: readonly Hole[], slab: Slab, along: number) => holes.some((h) => h.slab.id === slab.id && passable(h) && Math.abs(along - h.at) <= h.half)

/** Where a hole is on the page. */
export const middle = (h: Hole): V3 => (h.slab.upright ? [h.slab.at, h.at, 0] : [h.at, h.slab.at, 0])

function crosses(s: Slab, a: V3, b: V3, holes: readonly Hole[]) {
  if (s.upright) {
    const d: SolidDividerSpan = { x: s.at, top: s.lo, bottom: s.hi }
    return segmentCrossesSolidDivider(a[0], a[1], b[0], b[1], [d], (_, y) => openAt(holes, s, y))
  }
  const d: HorizontalDividerSpan = { y: s.at, left: s.lo, right: s.hi }
  return segmentCrossesHorizontalDivider(a[0], a[1], b[0], b[1], [d], (_, x) => openAt(holes, s, x))
}

/** The first slab in the way from one place to another. */
export function between(land: Land | undefined, a: V3, b: V3, holes: readonly Hole[] = []): Slab | null {
  let first: Slab | null = null
  let near = 9
  for (const s of land?.slabs ?? []) {
    if (!crosses(s, a, b, holes)) continue
    const i = s.upright ? 0 : 1
    const t = (s.at - a[i]) / (b[i] - a[i])
    if (t < near) [first, near] = [s, t]
  }
  return first
}

/** The same for something thrown. */
export function inTheWay(land: Land, from: V3, v: V3, air: number, g: number): boolean {
  if (!land.slabs?.length) return false
  let a = from
  for (let i = 1; i <= 8; i++) {
    const t = (air * i) / 8
    const b: V3 = [from[0] + v[0] * t, from[1] + v[1] * t - (g * t * t) / 2, 0]
    if (between(land, a, b)) return true
    a = b
  }
  return false
}

/** Holes get older, close behind whoever used them, and go along when their divider is moved. */
export function tend(holes: Hole[], land: Land | undefined, dt: number): Hole[] {
  if (!holes.length) return holes
  return holes.filter((h) => {
    const now = land?.slabs?.find((s) => s.id === h.slab.id)
    // The divider is gone, or the panel was made so small that this part of it no longer exists.
    if (!now || h.at < now.lo || h.at > now.hi) return false
    h.slab = now
    h.age += dt
    if (h.open >= 0.99) h.ready += dt
    if (h.ready > WAITS && !h.left) h.left = dt
    if (h.left) {
      h.left += dt
      if (h.left > 0.25) h.heal = clamp(h.heal + dt / HEALS)
    }
    return h.heal < 1
  })
}

interface Hold {
  side: 1 | -1
  gap: number
  at: number
}

/** Remembers which side of every wall the body is on, and keeps it there. */
export class Keeper {
  private readonly held = new Map<number, Hold>()

  /** In a hand there are no walls: it is put down wherever you like. */
  release() {
    this.held.clear()
  }

  /**
   * How far left and right the body may go. `gap` is how much room it wants to a wall
   * on its left and on its right.
   */
  clip([lo, hi]: readonly [number, number], slabs: readonly Slab[], holes: readonly Hole[], at: V3, half: number, gap: readonly [number, number], dt: number): readonly [number, number] {
    const [x, y] = at
    for (const s of slabs) {
      if (!s.upright) continue
      if (y < s.lo - 4 || y > s.hi + 4) {
        this.held.delete(s.id)
        continue
      }
      const off = Math.abs(x - s.at)
      const live = x < s.at ? -1 : 1
      const loose = off - half * 0.5
      let h = this.held.get(s.id)
      // New, or the whole window was rearranged: whichever side it finds itself on.
      if (!h || Math.abs(h.at - s.at) > 30) this.held.set(s.id, (h = { side: live, gap: loose, at: s.at }))
      h.at = s.at
      const want = gap[h.side < 0 ? 1 : 0]
      if (openAt(holes, s, y)) {
        h.side = live
        h.gap = Math.min(want, loose)
        continue
      }
      // Nobody is moved by force: whoever stands too close is eased out.
      h.gap = h.gap > want ? want : Math.min(want, h.gap + 70 * dt)
      if (h.side < 0) hi = Math.min(hi, s.at - h.gap)
      else lo = Math.max(lo, s.at + h.gap)
    }
    if (lo > hi) lo = hi = (lo + hi) / 2
    return [lo, hi]
  }

  /** The slab right above that the body just bumped its head on, coming from `was`. */
  ceiling(slabs: readonly Slab[], holes: readonly Hole[], was: number, at: V3, up: number): Slab | null {
    for (const s of slabs) if (!s.upright && at[0] > s.lo - 4 && at[0] < s.hi + 4 && was < s.at && at[1] + up > s.at && !openAt(holes, s, at[0])) return s
    return null
  }
}
