/**
 * Getting through a divider. They are solid, so whoever wants to be on the other side has to make a
 * way, and all of them know a different one. How the holes look is in holes.ts; here is who does
 * what, where they stand while they do it, and how they get through before it closes.
 */
import { face, go, hold, launch, takeoff, until, with_, you } from "./behaviours"
import { lob, type Surface } from "./land"
import { add, clamp, dist, lerp, mad, mul, smooth, span, TAU, type V3 } from "./math"
import type { Act, Chip, Mind, Want } from "./mind"
import { reach } from "./otto"
import { POSES } from "./poses"
import { between, type Hole, middle, type Slab } from "./walls"

/** What is being worked on, and from where. */
interface Job {
  h: Hole
  /** Middle of the future hole, the way through, and the way along the divider. */
  p: V3
  d: V3
  e: V3
  /** Which way it faces. */
  dir: 1 | -1
  /** The wall is in front of it, under its feet, or above its head. */
  where: "ahead" | "below" | "above"
  /** Takes this much longer, or less with practice. */
  slow: number
}

/** A place in the hole: `a` units further through, `b` from one end (-1) to the other (1). */
const on = (j: Job, a: number, b: number, z = 3): V3 => add(mad(mad(j.p, j.d, a), j.e, b * j.h.half), [0, 0, z])
/** Opens it that far. The floor only gives way at the very end. */
const open = (j: Job, k: number) => (j.h.open = Math.max(j.h.open, clamp(k) * (j.where === "below" ? 0.68 : 1)))

/** Standing in front of it, over it or hanging under it, and looking at what it does. */
const at_ = (j: Job, w: Want = {}): Want => ({
  yaw: face(j.dir, j.where === "ahead" ? 0.16 : 0.4),
  pose: j.where === "below" ? with_(POSES.bow, { chest: 0.55 }) : POSES.stand,
  gaze: j.p,
  ears: 0.6,
  tense: 0.9,
  ...w,
})
const work = (m: Mind, j: Job, s: number, w: (t: number, k: number) => Want | void): Act => hold(m, s * j.slow, (t, k) => at_(j, w(t, k) ?? {}))
/** Now and then, `hz` times a second. */
const beat = (m: Mind, t: number, hz: number) => t % (1 / hz) < m.dt
const paws = (m: Mind, to: (i: 0 | 1) => V3 | null) => {
  for (const i of [0, 1] as const) m.body.paw(i, to(i), 1.3)
}
/** Bits fly back towards whoever makes them. */
const bits = (m: Mind, j: Job, kind: Chip, b: number, n = 0.5, through = -1) => m.fx(kind, on(j, through * 2, b, 0), n, add(mul(j.d, through), [0, 0.4, 0]))
const wrecked = (m: Mind, j: Job, kind: Chip, n = 1.6) => {
  for (const b of [-0.6, 0, 0.6]) bits(m, j, kind, b, n, 1)
  bits(m, j, kind, 0, n * 0.6, -1)
}

type Way = {
  make: (m: Mind, j: Job) => Act
  /** How it goes through, where the ground goes on behind the wall. */
  go?: "walk" | "run" | "slide" | "leap"
  want?: Want
}

const WAYS: Record<string, Way> = {
  /** Sticky feet: gets hold of a corner and peels the divider off like tape. */
  lizard: {
    *make(m, j) {
      yield* work(m, j, 0.6, (t) => {
        paws(m, (i) => on(j, -1, 0.75 + 0.12 * Math.sin(t * 16 + i * 3)))
        return { gaze: on(j, 0, 0.9), headTo: on(j, -2, 0.7) }
      })
      yield* work(m, j, 1.1, (t, k) => {
        // It gives way in jerks.
        const pull = smooth(k) + Math.sin(k * 20) * 0.025
        open(j, pull)
        j.h.work = k
        const b = lerp(0.9, -0.8, pull)
        paws(m, (i) => on(j, -3 - 3 * Math.sin(k * Math.PI), b + 0.14 * i))
        if (beat(m, t, 9)) bits(m, j, "strip", b, 0.25)
        return { gaze: on(j, 0, b), headTo: on(j, -5 - 2 * Math.sin(k * 9), b), jaw: 0.25, tense: 1, pose: with_(j.where === "below" ? POSES.bow : POSES.crouch, { hips: 0.8, stretch: 0.94 }), tail: { wag: 0.5, hz: 3, lift: 0.3 } }
      })
    },
    go: "walk",
  },
  /** Its head turns all the way round, so why not use it as a drill. */
  owl: {
    *make(m, j) {
      const b = m.body
      yield* work(m, j, 0.45, (_, k) => ({ headTo: on(j, -4 + 2 * k, 0), lids: 0.6, wings: k, puff: 0.4 }))
      yield* work(m, j, 1.7, (t, k) => {
        const a = t * lerp(7, 26, k)
        j.h.work = a
        open(j, span(k, 0.2, 1))
        if (beat(m, t, 20)) bits(m, j, "shaving", Math.sin(a) * 0.4 * k, 0.35)
        return { headTo: add(on(j, -2.5 + 0.4 * Math.sin(t * 40), 0), [0, Math.sin(a) * 1.2, Math.cos(a) * 1.2]), gaze: add(b.head, [Math.cos(a) * 40 * j.dir, 0, Math.sin(a) * 40]), tilt: 0.8 * Math.sin(a), wings: 0.7 + 0.3 * Math.sin(t * 24), tense: 1, lids: 0.7 }
      })
      // Dizzy.
      yield* work(m, j, 0.4, (t) => ({ tilt: 0.5 * Math.sin(t * 9), lids: 0.5 }))
    },
    go: "leap",
    want: { wings: 1 },
  },
  /** One long note, and the wall cannot take it. */
  wolf: {
    *make(m, j) {
      yield* work(m, j, 0.55, (_, k) => ({ pose: with_(POSES.sit, { neck: -0.2 - 0.4 * k }), puff: k, lids: 0.6, ears: -0.4 }))
      yield* work(m, j, 1.5, (t, k) => {
        j.h.work = smooth(k)
        if (beat(m, t, 6)) m.fx("ring", mad(m.body.nose, j.d, 2 + 8 * ((t * 6) % 3)), 0.3 + 0.25 * k)
        if (k > 0.3 && beat(m, t, 12)) bits(m, j, "glass", Math.sin(t * 31) * 0.8, 0.2)
        return { pose: with_(POSES.sit, { neck: 0.55 }), gaze: add(j.p, [0, 22, 0]), jaw: 0.75 + 0.15 * Math.sin(t * 34), lids: 0.12, ears: -0.8, puff: 0.6, tilt: 0.05 * Math.sin(t * 30) }
      })
      open(j, 1)
      wrecked(m, j, "glass", 2)
      m.fx("ring", j.p, 1)
      yield* work(m, j, 0.35, () => ({ ears: 1, tilt: 0.35, jaw: 0.1 }))
    },
    go: "run",
  },
  /** Listens, wiggles, and dives through nose first as if it was snow. */
  fox: {
    *make(m, j) {
      yield* work(m, j, 0.9, (t) => ({ tilt: t < 0.45 ? 0.55 : -0.55, ears: 1, headTo: on(j, -3, 0.1), pose: POSES.crouch }))
      yield* work(m, j, 0.5, (t, k) => {
        j.h.work = k
        // One paw to see how thick it is.
        m.body.paw(0, on(j, -1 + Math.sin(t * 26), 0.15), 1.2)
        if (beat(m, t, 9)) bits(m, j, "paper", 0.1, 0.2)
        return { pose: with_(POSES.crouch, { bend: Math.sin(t * 24) * 0.16 }), ears: 0.9 }
      })
      m.body.paw(0, null)
      yield* work(m, j, 0.45, (t) => ({ pose: with_(POSES.crouch, { bend: Math.sin(t * 28) * 0.2, chest: 0.3 }), ears: -0.3 }))
      open(j, 1)
      wrecked(m, j, "paper", 1.8)
    },
    go: "leap",
    want: { ears: -0.8, pitch: -0.2 },
  },
  /** Three swipes, and the divider hangs there like the curtain it always wanted to be. */
  cat: {
    *make(m, j) {
      yield* work(m, j, 0.5, (t) => ({ pose: with_(POSES.crouch, { bend: Math.sin(t * 22) * 0.14 }), tail: { wag: 0.7, hz: 2.4 }, lids: 0.8 }))
      for (let i = 0; i < 3; i++) {
        const paw = (i % 2) as 0 | 1
        yield* work(m, j, 0.24, (_, k) => {
          const b = lerp(0.95, -0.9, k * k)
          m.body.paw(paw, on(j, -0.5 + i * 0.6, b), 1.8)
          j.h.work = (i + k * k) / 3
          return { pose: j.where === "ahead" ? with_(POSES.rear, { chest: 1.05 - 0.4 * k }) : at_(j).pose, gaze: on(j, 0, b), ears: -0.6, tense: 1 }
        })
        bits(m, j, "strip", -0.7, 0.8)
        m.body.paw(paw, null)
        open(j, 0.3 * (i + 1))
        yield* work(m, j, 0.16, () => ({ ears: 0.4 }))
      }
      // Meant to do that.
      yield* work(m, j, 0.45, (_, k) => (open(j, 0.9 + 0.1 * k), { gaze: k < 0.6 ? you(m) : j.p, lids: 0.6, tail: { lift: 0.9, wag: 0.3, hz: 1 } }))
    },
    go: "walk",
    want: { pose: { ...POSES.crouch, hips: 0.85, chest: 0.7 }, tail: { lift: 0.8 } },
  },
  /** The arms are no help. The head is. */
  trex: {
    *make(m, j) {
      const b = m.body
      yield* work(m, j, 0.7, (t) => (paws(m, (i) => add(b.nose, [j.dir * 3, Math.sin(t * 24 + i * 2) * 1.4 - 2, i ? -2 : 2])), { jaw: 0.2, ears: 0.4 }))
      paws(m, () => null)
      for (let i = 0; i < 3; i++) {
        yield* work(m, j, 0.34, () => ({ headTo: on(j, -12, 0.45), pose: with_(POSES.stand, { neck: 0.5, chest: 1.05 }), tense: 1 }))
        yield* work(m, j, 0.1, () => ({ headTo: on(j, -1, 0.1), pose: with_(POSES.stand, { neck: -0.2, chest: 0.85 }), tense: 1, lids: 0.2 }))
        j.h.work = (i + 1) / 3
        open(j, [0.22, 0.5, 1][i])
        if (i < 2) bits(m, j, "brick", 0.1, 0.9)
        else wrecked(m, j, "brick", 1.6)
        m.fx("dust", j.p, 0.6 + i * 0.3)
        b.push([-j.dir * 14, 6, 0])
      }
      yield* work(m, j, 0.45, (t) => ({ gaze: you(m), jaw: 0.6, tilt: 0.3 * Math.sin(t * 14), puff: 0.5 }))
    },
    go: "run",
    want: { jaw: 0.5 },
  },
  /** Melts it. */
  dragon: {
    *make(m, j) {
      const b = m.body
      yield* work(m, j, 0.5, (_, k) => ({ pose: with_(POSES.sit, { neck: 0.3 }), puff: k, lids: 0.6, jaw: 0.05 }))
      yield* work(m, j, 1.7, (t, k) => {
        const to = on(j, 0, 0.7 * Math.sin(t * 4.2))
        const way = add(to, [-b.nose[0], -b.nose[1], 0])
        const far = Math.max(1, Math.hypot(way[0], way[1]))
        if (beat(m, t, 60)) m.fx("fire", b.nose, 0.8, [way[0] / far, way[1] / far, 0])
        j.h.work = span(k, 0, 0.5)
        open(j, span(k, 0.35, 1))
        if (k > 0.3 && beat(m, t, 14)) bits(m, j, "goo", -0.4 + 0.5 * Math.sin(t * 17), 0.3)
        if (beat(m, t, 7)) m.fx("smoke", on(j, 0, 0.9), 0.8)
        return { gaze: to, headTo: j.where === "above" ? null : on(j, -13, 0.25), jaw: 0.8, lids: 0.7, tense: 1, puff: 1 - k, wings: 0.4 }
      })
      yield* work(m, j, 0.35, () => (m.dice.chance(0.2) && m.fx("smoke", b.nose, 0.6), { jaw: 0.1, lids: 0.6, puff: 0.3 }))
    },
    go: "walk",
  },
  /** Everybody else sees a wall. It sees a zip. */
  snake: {
    *make(m, j) {
      yield* work(m, j, 0.7, (t) => ({ headTo: on(j, -5, -0.75), gaze: on(j, 0, -0.8), tongue: Math.max(0, Math.sin(t * 22)), pose: POSES.rear }))
      yield* work(m, j, 1.5, (t, k) => {
        const b = lerp(-0.85, 0.9, smooth(k))
        j.h.work = 1
        open(j, smooth(k))
        if (beat(m, t, 16)) m.fx("spark", on(j, 0, b), 0.6)
        return { headTo: on(j, -3.5, b), gaze: on(j, 0, b), jaw: 0.35, tense: 1, pose: POSES.rear }
      })
      yield* work(m, j, 0.3, () => ({ gaze: you(m), tongue: 0.7, lids: 0.7 }))
    },
    go: "walk",
  },
  /** Trapdoors run in the family. */
  spider: {
    *make(m, j) {
      yield* work(m, j, 1.3, (t, k) => {
        // Round and round with a thread, until the lid is cut out.
        const a = k * TAU * 2
        j.h.work = k
        paws(m, (i) => on(j, Math.cos(a + i * 0.6) * 2, Math.sin(a + i * 0.6) * 0.95))
        if (beat(m, t, 12)) m.fx("spark", on(j, 0, Math.sin(a) * 0.95), 0.45)
        return { gaze: on(j, 0, Math.sin(a) * 0.9), tilt: 0.25 * Math.sin(a) }
      })
      yield* work(m, j, 0.7, (_, k) => {
        open(j, smooth(k))
        paws(m, (i) => on(j, -3 - 7 * smooth(k), lerp(-0.8, 0.7, smooth(k)) + i * 0.12))
        return { tense: 1, pose: with_(POSES.stand, { hips: 0.75 }) }
      })
      yield* work(m, j, 0.35, (t) => (m.body.paw(0, add(m.body.head, [j.dir * 5, 3 + Math.sin(t * 24) * 2, 4]), 1), { gaze: you(m) }))
    },
    go: "walk",
  },
  /** Three helpings. */
  frog: {
    *make(m, j) {
      const helpings = [0.52, -0.52, 0]
      for (const [i, b] of helpings.entries()) {
        const to = on(j, 0, b)
        yield* work(m, j, 0.32, () => ({ gaze: to, pose: j.where === "below" ? at_(j).pose : POSES.crouch, lids: 1 }))
        yield* work(m, j, 0.13, () => ({ gaze: to, tongue: 1, tongueTo: to, jaw: 1, tense: 1 }))
        j.h.work = i + 1
        open(j, (i + 1) / 3)
        bits(m, j, "strip", b, 0.7)
        yield* work(m, j, 0.42, (t, k) => ({ tongue: Math.max(0, 1 - k * 4), tongueTo: to, jaw: k > 0.3 ? 0.14 * Math.abs(Math.sin(t * 20)) : 0.4, lids: k > 0.5 && k < 0.8 ? 0 : 1, puff: k > 0.4 ? 0.7 : 0 }))
      }
      m.fx("bubble", m.body.nose, 1)
    },
    go: "leap",
  },
  /** Paints a tunnel on it and walks in. Nobody has told it that this does not work. */
  octopus: {
    *make(m, j) {
      yield* work(m, j, 0.4, (_, k) => ({ puff: k, tilt: 0.3, gaze: j.p }))
      yield* work(m, j, 1.7, (t, k) => {
        const [a, r] = [t * 9, 0.25 + 0.65 * k]
        j.h.work = k
        open(j, span(k, 0.1, 1))
        paws(m, (i) => on(j, Math.cos(a + i * Math.PI) * 5 * r, Math.sin(a + i * Math.PI) * r))
        if (beat(m, t, 18)) m.fx("ink", on(j, 0, Math.sin(a) * r), 0.5, [j.dir * 0.2, 0, 0])
        return { gaze: on(j, 0, Math.sin(a) * r), tilt: 0.3 * Math.sin(t * 5), lids: 0.85 }
      })
      paws(m, () => null)
      // Steps back: a masterpiece.
      yield* work(m, j, 0.5, () => ({ tilt: -0.45, lids: 0.6 }))
    },
    go: "walk",
  },
  /** Blows a bubble around it. Inside, there is no wall. */
  axolotl: {
    *make(m, j) {
      yield* work(m, j, 0.4, (_, k) => ({ puff: k, lids: 0.8 }))
      yield* work(m, j, 1.8, (t, k) => {
        // In three breaths.
        const breath = (Math.floor(k * 3) + smooth((k * 3) % 1)) / 3
        j.h.work = breath
        open(j, breath)
        if (beat(m, t, 11)) m.fx("bubble", on(j, -1, Math.sin(t * 23) * k), 0.7)
        return { headTo: j.where === "ahead" ? on(j, -6 - 5 * k, 0) : null, jaw: 0.25, puff: 1 - ((k * 3) % 1), lids: 0.6, tail: { wag: 0.5, hz: 1.5 } }
      })
      yield* work(m, j, 0.3, () => ({ gaze: you(m), jaw: 0.3 }))
    },
    go: "walk",
    want: { tail: { wag: 0.7, hz: 2 } },
  },
  /** Breathes on it until it is ice, and then there is only one way to go. */
  penguin: {
    *make(m, j) {
      yield* work(m, j, 1.4, (t, k) => {
        j.h.work = smooth(k)
        if (beat(m, t, 22)) m.fx("smoke", mad(m.body.nose, j.d, 2), 0.5)
        if (beat(m, t, 9)) m.fx("ice", on(j, -1, Math.sin(t * 19) * k), 0.15, [0, -0.2, 0])
        return { headTo: on(j, -5, 0.5 * Math.sin(t * 4)), jaw: 0.4, puff: 0.6, wings: 0.3 }
      })
      // Knocks. Sounds right.
      yield* work(m, j, 0.5, (t) => ({ headTo: on(j, -1.5 - 2 * Math.abs(Math.sin(t * 13)), 0.3), tense: 1, wings: 0.5 }))
      open(j, 1)
      wrecked(m, j, "ice", 1.8)
    },
    go: "slide",
    want: { wings: 0.4 },
  },
  /** If you look at it long enough, everything is bamboo. */
  panda: {
    *make(m, j) {
      yield* work(m, j, 0.7, (_, k) => ((j.h.work = smooth(k)), { pose: j.where === "ahead" ? POSES.sit : at_(j).pose, tilt: 0.3, lids: 0.8 }))
      yield* work(m, j, 2, (t, k) => {
        const b = 0.75 * k * (Math.floor(k * 8) % 2 ? 1 : -1)
        open(j, smooth(k))
        paws(m, (i) => on(j, -1.5, b + (i ? 0.16 : -0.16)))
        if (beat(m, t, 10)) bits(m, j, "leaf", b, 0.45)
        return { pose: j.where === "ahead" ? POSES.sit : at_(j).pose, headTo: on(j, -3.2, b), jaw: 0.3 + 0.3 * Math.sin(t * 24), lids: 0.4 }
      })
      paws(m, () => null)
      yield* work(m, j, 0.45, (t) => ({ jaw: 0.12 * Math.abs(Math.sin(t * 20)), lids: 0.2, gaze: you(m), puff: 0.5 }))
    },
    go: "walk",
  },
  /** A wall is only a field that stands up. */
  bunny: {
    *make(m, j) {
      yield* work(m, j, 0.35, () => ({ ears: 1, headTo: on(j, -3, -0.2) }))
      yield* work(m, j, 1.7, (t, k) => {
        j.h.work = k
        open(j, smooth(k))
        paws(m, (i) => {
          const w = t * 24 + i * Math.PI
          return on(j, -1.5 - Math.cos(w) * 2.6, -0.2 + Math.sin(w) * 0.35)
        })
        if (beat(m, t, 18)) bits(m, j, "dirt", -0.3 + 0.5 * Math.sin(t * 13), 0.5)
        return { headTo: on(j, -4, 0), ears: -0.8, tense: 1, lids: 0.6, pose: with_(POSES.bow, { chest: 0.6 }), tail: { wag: 1, hz: 5 } }
      })
      paws(m, () => null)
      yield* work(m, j, 0.35, () => ({ ears: 1, tilt: 0.3 }))
    },
    go: "leap",
    want: { ears: -0.6 },
  },
}

// ------------------------------------------------------------------ getting to it, and through it

const slabOf = (m: Mind, s: Slab) => m.world.land?.slabs?.find((x) => x.id === s.id)
const across = (m: Mind, s: Slab) => Math.sign(m.body.at[s.upright ? 0 : 1] - s.at)

function begin(m: Mind, slab: Slab, along: number, half: number, way: 1 | -1, where: Job["where"], dir: 1 | -1): Job {
  const h: Hole = { slab, by: m.id, at: along, half, way, work: 0, open: 0, heal: 0, age: 0, ready: 0, left: 0, seed: m.dice.range(0, 99), near: "#0b0e14", far: "#0b0e14", wall: "#475569" }
  m.onHole(h)
  m.holes = [...m.holes, h]
  const { hits } = m.skill("wall")
  return { h, p: middle(h), d: slab.upright ? [way, 0, 0] : [0, way, 0], e: slab.upright ? [0, 1, 0] : [1, 0, 0], dir, where, slow: lerp(1.15, 0.8, clamp(hits / 8)) }
}

/** Does its thing, and keeps the hole where the divider is. */
function* make(m: Mind, j: Job): Act {
  const way = WAYS[m.id] ?? WAYS.bunny
  for (const w of way.make(m, j)) {
    j.p = middle(j.h)
    yield w
  }
  paws(m, () => null)
  if (j.where === "below") {
    // Looks at you. Looks down. Oh.
    yield* hold(m, 0.35, { gaze: you(m), ears: 0.8, lids: 1, yaw: face(j.dir, 0.7) })
  }
  j.h.open = 1
}

interface Spot {
  on: Surface
  x: number
}

/** Somewhere to stand with its nose against this wall. The bottom of a panel always reaches it. */
function foothold(m: Mind, s: Slab, to: V3): Spot | null {
  const { land } = m.world
  const b = m.body
  const d = Math.sign(s.at - b.at[0]) || 1
  let best: Spot | null = null
  let cost = 1e9
  for (const on of land?.surfaces ?? []) {
    const y = on.y + m.rest
    const edge = d > 0 ? Math.min(on.x1, s.at) : Math.max(on.x0, s.at)
    const gap = Math.abs(s.at - edge)
    if (gap > b.size.half * 0.8 + 4 || (edge - (d > 0 ? on.x0 : on.x1)) * d < b.size.half || y < s.lo || y > s.hi) continue
    const x = edge - d * Math.max(b.front + b.size.half * 0.25 + 2 - gap, b.size.half * 0.1)
    if (between(land, b.at, [x, y, 0], m.holes)) continue
    const c = Math.abs(on.y - b.at[1] + m.rest) + Math.abs(x - b.at[0]) * 0.5 + Math.abs(y - to[1]) * 0.35 + gap * 2
    if (c < cost) [best, cost] = [{ on, x }, c]
  }
  return best
}

/** Some hop rather than walk, and may still be in the middle of it. */
const landed = (m: Mind) => until(m, () => m.body.state !== "leap", 1, { tense: 0.6 })

function* ahead(m: Mind, s: Slab, to: V3): Act {
  const b = m.body
  const spot = foothold(m, s, to)
  if (!spot) return
  m.brink = true
  yield* reach(m, spot)
  yield* landed(m)
  // Next to the ledge it had in mind is fine too, if that is about as high.
  const there = () => b.state === "walk" && !!m.on && Math.abs(m.on.y - spot.on.y) < 10
  if (!there()) return
  const d = -across(m, s) as 1 | -1
  // As close as it gets: the wall itself, or the end of the ledge, says when to stop.
  // Getting no nearer is what counts: hopping against it, a rabbit never stands still.
  let stuck = 0
  let near = 1e9
  // An octopus takes its time.
  const walk = 3 + (1.6 * Math.abs(spot.x - b.at[0])) / b.paces[0]
  yield* until(m, () => {
    const left = (spot.x - b.at[0]) * d
    if (left < near - 1) [near, stuck] = [left, 0]
    else stuck += m.dt
    return stuck > 0.45 || (spot.x + d * 2 - b.at[0]) * d < 0
  }, walk, { vx: d * b.paces[0], yaw: face(d, 0.16), gaze: [s.at, b.head[1], 3], ears: 0.8 })
  yield* landed(m)
  const now = slabOf(m, s)
  if (!now || !there() || Math.abs(b.at[0] - now.at) > b.size.half * 2.4 + 14) return
  const half = Math.max(12, b.size.tall * 0.6 + 2)
  const j = begin(m, now, m.world.ground + half * 0.92, half, d, "ahead", d)
  yield* make(m, j)
  const way = WAYS[m.id] ?? WAYS.bunny
  const gone = () => (b.at[0] - j.h.slab.at) * d > b.size.half * 0.75 + 3
  const on = m.on
  // Does the ground go on behind it?
  const same = !!on && (d > 0 ? on.x1 : on.x0) * d > (j.h.slab.at + d * b.size.half * 1.6) * d
  const w: Want = { ears: 0.4, tense: 0.9, ...way.want }
  if (same && way.go !== "leap") {
    const pace = way.go === "run" || way.go === "slide" ? 2 : 1
    const goal = () => j.h.slab.at + d * (b.size.half * 1.3 + 8)
    const slide = way.go === "slide"
    if (slide) b.push([d * 90, 0, 0])
    yield* go(m, goal, pace, slide ? { ...w, pose: with_(POSES.stand, { slide: 1, hips: 0.1, chest: 0.1 }) } : w, 4)
  }
  if (!gone()) {
    // Over the edge and through.
    yield* hold(m, 0.16, { ...w, pose: POSES.crouch, yaw: face(d, 0.15), tense: 1 })
    launch(m, lob(b.at, [j.h.slab.at + d * (b.size.half * 1.5 + 6), b.at[1], 0], Math.min(14, j.h.at + half - b.at[1] - 3), b.pull * b.float).v, null)
    yield* until(m, () => b.state !== "leap" || gone(), 1.5, { ...w, yaw: face(d, 0.12), tense: 1 })
  }
  j.h.left ||= 0.01
  m.brink = false
  yield* until(m, () => b.state !== "leap", 6, { ...w, yaw: face(d, 0.2), tense: 1 })
}

/** Where along a divider that lies flat, seen from where it is and where it is going. */
function along(m: Mind, s: Slab, to: V3, y: number): number | null {
  const b = m.body
  const room = b.size.half + 14
  const [lo, hi] = [s.lo + room, s.hi - room]
  if (lo > hi) return null
  const t = clamp((s.at - b.at[1]) / (to[1] - b.at[1] || 1))
  const tries = [to[0], lerp(b.at[0], to[0], t), b.at[0], lerp(lo, hi, 0.25), (lo + hi) / 2, lerp(lo, hi, 0.75)].map((x) => clamp(x, lo, hi))
  // Not straight into another divider.
  const free = (x: number) => !(m.world.land?.slabs ?? []).some((o) => o.upright && Math.abs(o.at - x) < room && s.at > o.lo - 6 && s.at < o.hi + 6)
  return tries.find((x) => free(x) && !between(m.world.land, b.at, [x, y, 0], m.holes)) ?? null
}

function* below(m: Mind, s: Slab, to: V3): Act {
  const b = m.body
  const on = m.world.land?.surfaces.find((x) => x.slab?.id === s.id)
  const x = on && along(m, s, to, on.y + m.rest)
  if (!on || x === null || x === undefined) return
  yield* reach(m, { on, x })
  yield* landed(m)
  if (m.on?.id !== on.id || b.state !== "walk") return
  const now = slabOf(m, s)
  if (!now) return
  m.brink = true
  const dir = Math.cos(b.yaw) >= 0 ? 1 : -1
  const j = begin(m, now, b.at[0], Math.max(13, b.size.half * 0.85), -1, "below", dir)
  yield* make(m, j)
  yield* until(m, () => b.state !== "walk", 1, { gaze: j.p, ears: -0.6, tense: 1, lids: 1 })
  const y = b.at[1]
  yield* until(m, () => b.at[1] < Math.min(y, j.h.slab.at) - b.size.tall * 0.6 || b.state === "walk", 2, { gaze: to, ears: -0.6, tense: 1, wings: 0 })
  j.h.left ||= 0.01
  yield* until(m, () => b.state !== "leap", 6, { gaze: to, ears: -0.4, tense: 1 })
}

/** Up there it hangs from whatever it flies with. */
function* carry(m: Mind, to: V3, pace: number, w: Want, hang: { sag: number }): Act {
  const b = m.body
  const from = b.at
  const s = clamp(dist(from, to) / pace, 0.35, 8)
  yield* hold(m, s, (t, k) => {
    const p = add(from, [(to[0] - from[0]) * smooth(k), (to[1] - from[1]) * smooth(k), 0])
    // A snake hangs a long way below where it is held.
    hang.sag = clamp(hang.sag + (p[1] - b.at[1]) * 2.2 * m.dt, 0, 40)
    b.drag(add(p, [0, hang.sag + Math.sin(t * 4) * 0.5, 0]))
    if (m.thread) m.thread = [p[0], m.thread[1], 0]
    return { wings: m.lift?.by === "wings" ? 0.5 + 0.5 * Math.sin(t * 13) : 0, ...w }
  })
}

function* above(m: Mind, s: Slab, to: V3): Act {
  const b = m.body
  const under = () => (slabOf(m, s) ?? s).at - Math.max(b.size.tall * 0.62, m.rest + 3)
  const x = along(m, s, to, under())
  if (x === null) return
  const hang = { sag: 0 }
  m.brink = true
  const dir = x >= b.at[0] ? 1 : -1
  const by = yield* takeoff(m, [x, under(), 0], dir)
  const fly = by === "balloon" ? 72 : 125
  if (by === "thread") m.thread = [x, s.at, 0]
  yield* carry(m, [x, under(), 0], fly, { yaw: face(dir, 0.4), gaze: [x, s.at, 4], tense: 0.6 }, hang)
  const now = slabOf(m, s)
  if (!now || !m.lift) return
  if (by === "balloon") yield* hold(m, 0.4, (_, k) => (m.lift && (m.lift.lean = -dir * smooth(k)), b.drag([x, under() + hang.sag, 0]), { gaze: [x, now.at, 4], yaw: face(dir, 0.5) }))
  const j = begin(m, now, x, Math.max(13, b.size.half * 0.85), 1, "above", dir)
  const act = make(m, j)
  for (const w of act) {
    // Hangs there and works.
    if (!m.lift) return
    b.drag([j.h.at, under() + hang.sag + Math.sin(m.t * 3) * 0.6, 0])
    yield { wings: m.lift.by === "wings" ? 0.5 + 0.5 * Math.sin(m.t * 26) : 0, ...w }
  }
  const top = () => j.h.slab.at + m.rest + 8
  if (by === "thread") m.thread = [x, 1e4, 0]
  yield* carry(m, [x, top(), 0], fly, { yaw: face(dir, 0.4), gaze: [x, top() + 60, 10], tense: 1, ears: -0.3 }, hang)
  // However heavy the rest of it is, all of it has to be up there.
  if (b.at[1] < j.h.slab.at + 1) yield* until(m, () => b.at[1] > j.h.slab.at + m.rest * 0.5 + 2, 1.5, () => (b.drag([x, top() + (hang.sag = Math.min(60, hang.sag + 30 * m.dt)), 0]), { tense: 1 }))
  // And to the side, so that it does not come straight back down.
  const step = j.h.half + b.size.half * 0.6
  const side = [Math.sign(to[0] - x) || dir, -(Math.sign(to[0] - x) || dir)].find((d) => {
    const at: V3 = [x + d * step, top(), 0]
    return at[0] > j.h.slab.lo + 4 && at[0] < j.h.slab.hi - 4 && !between(m.world.land, b.at, at, m.holes)
  })
  if (m.lift) m.lift.lean = 0
  if (side) yield* carry(m, [x + side * step, top(), 0], 60, { yaw: face(side, 0.35), tense: 0.8 }, hang)
  j.h.left ||= 0.01
  if (by === "balloon") m.fx("balloon", add(b.at, [0, 30, 0]))
  m.lift = m.thread = null
  b.drop([0, 0, 0])
  m.aim = m.world.land?.surfaces.find((x) => x.slab?.id === s.id) ?? null
  yield* until(m, () => b.state !== "leap", 4, { yaw: face(dir, 0.3), tense: 0.8, wings: by === "wings" ? 1 : 0 })
}

/** What is in the way first, on whichever route has the fewest walls: straight, or around a corner. */
function next(m: Mind, to: V3): Slab | null {
  const { land } = m.world
  const { at } = m.body
  let best: Slab | null = null
  let least = 99
  for (const bend of [null, [to[0], at[1], 0], [at[0], to[1], 0]] as (V3 | null)[]) {
    const stops = bend ? [at, bend, to] : [at, to]
    let first: Slab | null = null
    let n = 0
    for (let i = 1; i < stops.length; i++) {
      for (const s of land?.slabs ?? []) {
        if (!between({ ...land!, slabs: [s] }, stops[i - 1], stops[i], m.holes)) continue
        n++
      }
      first ??= between(land, stops[i - 1], stops[i], m.holes)
    }
    // Through the side is easier than through the floor or the ceiling.
    const cost = n + (first && !first.upright ? 0.4 : 0)
    if (cost < least) [best, least] = [first, cost]
  }
  return best
}

/**
 * Makes its way until nothing solid is left between it and `to`. Returns whether it got there;
 * getting stuck is allowed, and so is changing its mind.
 */
export function* cross(m: Mind, to: V3): Generator<Want, boolean, void> {
  const b = m.body
  let missed = 0
  for (let i = 0; i < 5; i++) {
    if (!between(m.world.land, b.at, to, m.holes)) return true
    const s = next(m, to)
    // Around the corner there is nothing in the way at all.
    if (!s) return true
    const side = across(m, s)
    yield* s.upright ? ahead(m, s, to) : b.at[1] > s.at ? below(m, s, to) : above(m, s, to)
    m.brink = false
    const now = slabOf(m, s)
    const ok = !!now && across(m, now) !== side
    m.learn("wall", ok)
    // Slipped off on the way there? Once more, then it has had enough.
    if (!ok && ++missed > 1) break
  }
  if (!between(m.world.land, b.at, to, m.holes)) return true
  // No way. Has a look at it instead.
  yield* hold(m, 0.8, { gaze: to, tilt: 0.4, ears: 0.6 })
  return false
}

/** Whether a wall is in the way. */
export const walled = (m: Mind, to: V3) => !!between(m.world.land, m.body.at, to, m.holes)

/** The nearest divider, and a place right behind it. */
export function behind(m: Mind): V3 | null {
  const { at, size } = m.body
  let best: V3 | null = null
  let near = 1e9
  for (const s of m.world.land?.slabs ?? []) {
    const [i, k] = s.upright ? [0, 1] : [1, 0]
    if (at[k] < s.lo || at[k] > s.hi) continue
    const far = Math.abs(at[i] - s.at) * (s.upright ? 1 : 1.6)
    if (far >= near) continue
    const d = at[i] < s.at ? 1 : -1
    near = far
    best = s.upright ? [s.at + d * (size.half * 2 + 12), at[1], 0] : [at[0], s.at + d * (m.rest + 10), 0]
  }
  return best
}

