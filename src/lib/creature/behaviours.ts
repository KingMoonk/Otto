/** Everything an animal can decide to do. */
import type { Pose } from "./body"
import { dart, dream, FLOOR, KICK, lob, type Plan, sink, type Surface } from "./land"
import { add, clamp, dist, drift, lerp, mad, smooth, span, TAU, type V3 } from "./math"
import { cross, walled } from "./breach"
import type { Act, Lift, Mind, Want } from "./mind"
import { POSES } from "./poses"
import { between } from "./walls"

export interface Behaviour {
  name: string
  /** Higher ones interrupt lower ones: 0 pastime, 1 a job, 2 a reflex. */
  prio?: 0 | 1 | 2
  /** How tempting it is right now, about 0…1. Without it, only a cue starts it. */
  score?: (m: Mind) => number
  /** What something else must score to pull it away from this. */
  keep?: number
  /** Seconds before it can want this again. */
  cool?: number
  only?: readonly string[]
  not?: readonly string[]
  run: (m: Mind) => Act
}

export const PAWS = ["lizard", "wolf", "fox", "cat", "dragon", "panda", "bunny"]
export const FURRY = ["wolf", "fox", "cat", "panda", "bunny"]
export const UPRIGHT = ["owl", "penguin"]

// ------------------------------------------------------------------ the basics

type Say = Want | ((t: number, k: number) => Want)

export function* hold(m: Mind, s: number, w: Say): Act {
  for (let t = 0; t < s; t += m.dt) yield typeof w === "function" ? w(t, t / s) : w
}
export function* until(m: Mind, done: () => boolean, most: number, w: Say): Act {
  for (let t = 0; t < most && !done(); t += m.dt) yield typeof w === "function" ? w(t, t / most) : w
}

export const face = (dir: number, open = 0.25) => (dir >= 0 ? open : Math.PI - open)
export const dirOf = (m: Mind) => (Math.cos(m.body.yaw) >= 0 ? 1 : -1)
export const you = (m: Mind): V3 => add(m.body.head, [0, 4, 130])
const inside = (m: Mind, x: number) => clamp(x, m.body.span[0] + 2, m.body.span[1] - 2)
/** Curves of a pose blended in, for small movements on top of a posture. */
export const with_ = (p: Pose, o: Partial<Pose>): Pose => ({ ...p, ...o })

/** Gets there on foot, slowing down at the end. */
export function* go(m: Mind, x: number | (() => number), pace: 0 | 1 | 2, w: Say = {}, near = 4): Act {
  const at = () => inside(m, typeof x === "function" ? x() : x)
  const b = m.body
  const v = b.paces[pace]
  const most = 1.5 + (Math.abs(at() - b.at[0]) / v) * 2.2
  for (let t = 0; t < most; t += m.dt) {
    const d = at() - b.at[0]
    if (Math.abs(d) < near) return
    const want = typeof w === "function" ? w(t, t / most) : w
    const vx = Math.sign(d) * Math.min(v, b.paces[0] * 0.7 + Math.abs(d) * 3.2)
    yield { gaze: [at() + Math.sign(d) * 40, b.head[1] - 6, 10], ...want, vx, yaw: face(d, 0.2) }
  }
}

/** Crouches, jumps onto a spot, and waits until it is down again. */
export function* leap(m: Mind, to: V3, high = 6, w: Want = {}): Act {
  const b = m.body
  const dir = to[0] >= b.at[0] ? 1 : -1
  yield* hold(m, 0.16, { ...w, pose: POSES.crouch, yaw: face(dir, 0.2), tense: 1 })
  const top = 62 * m.temper.spring
  const rise = clamp(to[1] - b.at[1] + high, 5, Math.max(9, top))
  const g = b.pull * (w.wings === 0 ? 1 : b.float)
  const vy = Math.sqrt(2 * g * rise)
  const time = vy / g + Math.sqrt((2 * Math.max(0.5, b.at[1] + rise - Math.max(to[1], m.world.ground + 6))) / g)
  const most = 90 + 190 * m.temper.spring
  b.leap([clamp((inside(m, to[0]) - b.at[0]) / time, -most, most), vy, 0])
  yield* until(m, () => b.state !== "leap", 2.5, { ears: -0.3, wings: 1, ...w, tense: 1, yaw: face(dir, 0.2) })
  yield* hold(m, 0.14, { tense: 1, yaw: face(dir, 0.25), pose: with_(POSES.crouch, { hips: 0.8, chest: 0.7 }) })
}

/** Up for joy, on the spot. */
export function* hop(m: Mind, high: number, w: Want = {}): Act {
  const b = m.body
  yield* leap(m, [b.at[0] + dirOf(m) * 3, b.at[1], 0], high, w)
}

/** The posture an animal sleeps in. Birds and lizards do not curl up like cats. */
function bed(id: string): Pose {
  if (UPRIGHT.includes(id)) return with_(POSES.sit, { hips: 0.3, chest: 0.72, neck: -0.55 })
  if (["trex", "frog", "axolotl"].includes(id)) return with_(POSES.lie, { chest: 0, neck: -0.35 })
  return POSES.curl
}

/** Left the ground, and means to come down on `on`. */
export function launch(m: Mind, v: V3, on: Surface | null, turns?: Parameters<Mind["body"]["leap"]>[1]) {
  m.body.leap(v, turns)
  m.aim = on
}

/** Whether its legs are up to this. */
export const can = (p: Mind["powers"], v: V3) => Math.abs(v[0]) <= p.most * 1.1 && v[1] <= Math.sqrt(2 * p.g * p.top) * 1.05

/** Gets off the ground with whatever it has for that, and says what it was. */
export function* takeoff(m: Mind, to: V3, dir: number): Generator<Want, Lift["by"], void> {
  const b = m.body
  const by = m.id === "spider" ? "thread" : b.float <= 0.6 ? "wings" : "balloon"
  if (by === "balloon") {
    // Puffs it up first.
    m.lift = { by, full: 0 }
    yield* hold(m, 1.1, (t, k) => {
      if (m.lift) m.lift.full = clamp(k * 0.85 + 0.15 * Math.sin(t * 11))
      return { yaw: face(dir, 0.6), puff: 0.5 + 0.5 * Math.sin(t * 11), jaw: 0.12, gaze: add(b.head, [0, 26, 10]), pose: UPRIGHT.includes(m.id) ? POSES.stand : POSES.sit, tense: 0.6 }
    })
  } else yield* hold(m, 0.4, { yaw: face(dir, 0.3), pose: POSES.crouch, gaze: to, tense: 1 })
  b.grab(b.at)
  m.lift = { by, full: 1 }
  return by
}

/**
 * Crosses the window where no jump would do: on its own wings, on a strand of silk,
 * or hanging from a balloon. It is carried, not placed, so it swings and can be knocked off.
 */
export function* travel(m: Mind, to: V3, on: Surface | null = null): Act {
  const b = m.body
  // Not even by air: first a way through the wall.
  if (walled(m, to) && !(yield* cross(m, to))) return
  const { land } = m.world
  const dir = to[0] >= b.at[0] ? 1 : -1
  const by = yield* takeoff(m, to, dir)
  const from = b.at
  // The divider above is the ceiling, and what stands between two panels is flown around.
  let roof = (land?.top ?? 1e4) - m.rest
  let hook = 1e4
  for (const s of land?.slabs ?? []) {
    if (s.upright || s.at < Math.max(from[1], to[1]) || s.hi < Math.min(from[0], to[0]) || s.lo > Math.max(from[0], to[0])) continue
    roof = Math.min(roof, s.at - b.size.tall * 0.5)
    hook = Math.min(hook, s.at)
  }
  const high = Math.max(from[1], to[1])
  const free = (y: number) => !between(land, from, [from[0], y, 0], m.holes) && !between(land, [from[0], y, 0], [to[0], y, 0], m.holes) && !between(land, [to[0], y, 0], to, m.holes)
  const most = Math.min(roof, high + (by === "balloon" ? 34 : 24))
  const peak = [most, (most + high) / 2, high + 1].find(free)
  const up = Math.max(0, (peak ?? high) - from[1])
  const pace = by === "balloon" ? 72 : 125
  const time = clamp((up + Math.abs(to[0] - from[0]) + Math.max(0, (peak ?? high) - to[1]) * 0.5) / pace, 1.2, 9)
  // How far it hangs below where it is being taken: a snake hangs a long way.
  let sag = 0
  yield* hold(m, time, (t, k) => {
    // Up first, then across, then in to land.
    const x = lerp(from[0], to[0], smooth(peak === undefined ? k : clamp((k - 0.12) / 0.8)))
    const y = peak === undefined ? lerp(from[1], to[1] + 4, smooth(k)) : k < 0.55 ? lerp(from[1], peak, smooth(k / 0.55)) : lerp(peak, Math.min(roof, to[1] + 4 + m.rest * 0.5 + sag), smooth((k - 0.55) / 0.45))
    const sway = Math.sin(t * (by === "wings" ? 5 : 2.2)) * (1 - k) * (by === "thread" ? 7 : by === "balloon" ? 4 : 1.5)
    const spot: V3 = [x + sway, Math.min(roof, y + (by === "wings" ? Math.sin(t * 13) * 1.6 : 0)), 0]
    b.drag(spot)
    sag += (clamp(spot[1] - b.at[1], 0, 40) - sag) * 0.02
    if (by === "thread") m.thread = [x, hook, 0]
    return {
      yaw: face(dir, by === "wings" ? 0.25 : 0.55),
      gaze: k > 0.6 ? to : t % 3 < 1.9 ? add(b.at, [dir * 60, -20, 20]) : you(m),
      tense: by === "balloon" ? 0.3 : 0.7,
      wings: by === "wings" ? 0.5 + 0.5 * Math.sin(t * 13) : 0,
      ears: 0.4,
      tilt: 0.15 * Math.sin(t * 1.7),
      tail: { wag: 0.3, hz: 1, lift: 0.2 },
    }
  })
  if (by === "balloon") m.fx("balloon", add(b.at, [0, 30, 0]))
  m.lift = m.thread = null
  b.drop([0, 0, 0])
  m.aim = on
  // Already over it, so that is what its feet will find.
  if (on && b.at[1] > on.y + m.rest * 0.4 && b.at[0] > on.x0 && b.at[0] < on.x1) m.on = on
  yield* until(m, () => b.state !== "leap", 4, { yaw: face(dir, 0.3), gaze: to, wings: by === "wings" ? 1 : 0, tense: 0.8 })
  yield* hold(m, 0.15, { pose: with_(POSES.crouch, { hips: 0.8, chest: 0.7 }), tense: 1 })
}

/** Off its perch and back to the input box. */
export function* down(m: Mind): Act {
  const b = m.body
  const floor = m.world.land?.surfaces.find((s) => s.id === FLOOR)
  if (!m.perched || !floor) return
  const [lo, hi] = [floor.x0 + b.size.half + 4, floor.x1 - b.size.half - 4]
  const dir = b.at[0] < (lo + hi) / 2 ? 1 : -1
  const to: V3 = [clamp(b.at[0] + dir * m.dice.range(14, 46), lo, hi), floor.y + m.rest, 0]
  if (walled(m, to) && (!(yield* cross(m, to)) || !m.perched)) return
  // Has a look first.
  yield* hold(m, m.dice.range(0.35, 0.8), { yaw: face(dir, 0.4), gaze: [to[0], floor.y, 6], pose: with_(POSES.crouch, { chest: 0.55, neck: -0.7 }), ears: 0.7 })
  const p = m.powers
  const shot = lob(b.at, to, Math.min(7, p.top), p.g)
  // Too far, or too high up from here: there are other ways.
  if (!can(p, shot.v)) return yield* travel(m, to, floor)
  launch(m, shot.v, floor)
  // From high up, the parachute takes over from here.
  yield* until(m, () => b.state !== "leap", 3, { yaw: face(dir, 0.3), gaze: to, tense: 1, ears: -0.3 })
  yield* hold(m, 0.15, { pose: with_(POSES.crouch, { hips: 0.8, chest: 0.7 }), tense: 1 })
}

/** Comes up with a few ideas and takes the one that promises the most. */
function idea(m: Mind, wild: number, worth: (p: Plan) => number): Plan | null {
  const { land } = m.world
  const on = m.on
  if (!land || !on) return null
  let best: Plan | null = null
  let top = 0
  for (let i = 0; i < 70; i++) {
    const p = dream(land, on, [m.body.span[0] + 3, m.body.span[1] - 3], m.powers, m.dice, wild)
    // Nobody walks across the room for a small hop.
    const w = p ? worth(p) * m.dice.range(0.75, 1.25) * (1 - clamp(Math.abs(p.start - m.body.at[0]) / 500)) : 0
    if (p && w > top) [best, top] = [p, w]
  }
  return best
}

/** Goes and does it. Physics decides how it ends; returns whether it landed the way it meant to. */
function* perform(m: Mind, plan: Plan, off: number): Generator<Want, boolean, void> {
  const b = m.body
  const p = m.powers
  const last = plan.hops.at(-1)!
  const first = plan.hops[0]
  yield* go(m, plan.start, plan.hops.length > 1 || last.n || Math.abs(plan.start - b.at[0]) > 45 ? 1 : 0, { ears: 0.7 }, 3)
  const dir = Math.sign(first.to[0] - b.at[0]) || dirOf(m)
  // Measures the distance with its eyes.
  const eye = last.n || first.side ? m.dice.range(0.35, 0.8) : 0.25
  yield* hold(m, eye, (t) => ({
    yaw: face(dir, 0.18),
    pose: with_(POSES.crouch, { bend: Math.sin(t * 22) * 0.12, chest: 0.5 }),
    gaze: t < eye * 0.6 ? first.to : last.to,
    ears: 0.9,
    tense: 1,
    tail: { wag: 0.4, hz: 2, lift: 0.2 },
  }))
  let from = b.at
  for (const [i, h] of plan.hops.entries()) {
    // Planned from there, thrown from here: every hop makes up for the one before it.
    const planned = i ? plan.hops[i - 1].to : ([plan.start, from[1], 0] as V3)
    const peak = planned[1] + h.shot.v[1] ** 2 / (2 * p.g)
    const shot = h.side ? dart(b.at, h.to, Math.max(60, Math.abs(h.shot.v[0])), p.g) : lob(b.at, h.to, Math.max(3, peak - Math.max(b.at[1], h.to[1])), p.g)
    const v: V3 = [clamp(shot.v[0], -p.most * 1.15, p.most * 1.15), shot.v[1], 0]
    const turns = h.n ? { n: h.n, air: shot.air, miss: off } : undefined
    const before = plan.hops[i - 1]
    if (before?.side) {
      b.brace({ x: before.side.x, side: before.side.blocks }, v, KICK, turns)
      m.fx("dust", [before.side.x, b.at[1], 0], 0.6)
      yield* until(m, () => !b.bracing, 0.4, { tense: 1, wings: -1, ears: -0.5, yaw: b.yaw })
      m.aim = h.on ?? last.on!
    } else launch(m, v, h.on ?? last.on!, turns)
    from = b.at
    const side = h.side
    const way = Math.sign(v[0]) || dir
    if (side) {
      const close = p.reach + sink(v[0])
      yield* until(m, () => (side.x - b.at[0]) * side.blocks <= close || b.state !== "leap", 1.5, { yaw: face(way, 0.12), pitch: 1.05, gaze: h.to, tense: 1, wings: -1, ears: -0.4 })
      if (b.state !== "leap") return false
      continue
    }
    let worst = 1
    let hard = 0
    yield* until(m, () => {
      if (b.at[1] - m.world.ground < m.rest * 1.35 && b.v[1] < 0) {
        worst = Math.min(worst, b.upright)
        hard = Math.max(hard, -b.v[1])
      }
      return b.state !== "leap"
    }, 2.6, { yaw: h.n ? b.yaw : face(way, 0.2), gaze: h.to, tense: 1, wings: -1, ears: -0.4, tail: { lift: 0.6 } })
    yield* hold(m, 0.12, { tense: 1, pose: with_(POSES.crouch, { hips: 0.7, chest: 0.6 }) })
    return worst > 0.55 && m.on?.id === last.on!.id && Math.abs(b.at[0] - h.to[0]) < 26
  }
  return false
}

/** Something about this word. */
function* react(m: Mind, word: string): Act {
  const b = m.body
  const w = word.toLowerCase()
  const dir = dirOf(m)
  const at: V3 = [b.nose[0], m.world.ground, 3]
  if (w.includes(m.id) || (m.id === "trex" && /dino|rex/.test(w))) {
    // That is me!
    yield* hold(m, 0.5, { gaze: at, ears: 1, tense: 1, pose: with_(POSES.stand, { chest: 0.7 }) })
    yield* hop(m, 8, { ears: 1, gaze: you(m) })
    yield* hold(m, 1.2, { gaze: you(m), yaw: face(dir, 0.95), pose: with_(POSES.stand, { chest: 1.12, neck: 0.25 }), ears: 1, puff: 0.5, tail: { lift: 1, wag: 0.8, hz: 2.6 } })
  } else if (/^(error|errors|fail|failed|fails|failure|bug|bugs|broken|crash|crashed|fatal|danger|warning|wrong|kill|killed)$/.test(w)) {
    // Smells wrong.
    yield* hold(m, 0.35, { headTo: at, tense: 1, ears: 0.8 })
    b.push([-dir * 45, 25, 0])
    yield* hold(m, 1.3, (t) => ({ gaze: at, puff: 1, ears: -1, tense: 1, jaw: 0.2 + 0.1 * Math.sin(t * 40), lids: 0.7, pose: with_(POSES.crouch, { hips: 0.95 }), tail: { lift: 0.8, wag: 0.3, hz: 4 } }))
    if (PAWS.includes(m.id)) yield* swat(m, at, 3)
  } else if (/^(ok|done|passed|pass|success|works|fixed|yes|great|good|nice|perfect|love|thanks|ready|happy)$/.test(w) || word === "!") {
    yield* hop(m, 7, { ears: 1, jaw: 0.3 })
    yield* hold(m, 0.8, { gaze: you(m), ears: 1, tail: { wag: 1, hz: 3, lift: 0.7 }, tilt: 0.2 })
  } else if (/^(fish|food|eat|egg|eggs|mouse|bird|bug|fly|honey|milk|meat|cheese|apple|cookie|cookies|lunch|dinner|bamboo|carrot|salmon)$/.test(w)) {
    yield* hold(m, 1.5, (t) => ({ headTo: add(at, [0, 1 + Math.abs(Math.sin(t * 8)) * 1.2, 0]), tongue: Math.max(0, Math.sin(t * 16)) * 0.8, jaw: 0.2, lids: 0.6, tail: { wag: 0.8, hz: 2.4 } }))
  } else if (/^(cat|cats|wolf|wolves|dragon|snake|snakes|spider|spiders|owl|fox|bear|dog|dogs|shark)$/.test(w)) {
    yield* hold(m, 0.9, { headTo: at, ears: 0.9, tense: 1, puff: 0.4 })
    yield* hold(m, 0.4, { gaze: [b.at[0] - dir * 60, b.at[1] + 5, 20], ears: 1, tense: 1, pose: POSES.cower })
    yield* hold(m, 0.7, { gaze: [b.at[0] + dir * 60, b.at[1] + 5, 20], ears: 1, tense: 1, pose: POSES.cower })
  } else if (word.includes("?")) {
    yield* hold(m, 1.6, (t) => ({ gaze: t < 0.8 ? at : you(m), tilt: t < 0.8 ? 0.6 : -0.6, ears: 1 }))
  } else if (/^[^\p{L}\p{N}]+$/u.test(word) || /\d/.test(word)) {
    // Prickly. Or is it alive?
    yield* swat(m, at, 2)
    yield* hold(m, 0.6, { gaze: at, tilt: 0.5, ears: 0.9 })
  } else if (word.length > 11) {
    // So long that it has to be read twice.
    yield* hold(m, 1.6, (t) => ({ gaze: [b.nose[0] + Math.sin(t * 4) * 12, m.world.ground, 5], lids: 0.75, tilt: 0.12, pose: with_(POSES.stand, { chest: 0.7, neck: -0.4 }) }))
  } else {
    yield* hold(m, m.dice.range(0.5, 1.2), (t) => ({ headTo: add(at, [0, 1 + Math.abs(Math.sin(t * 9)) * 0.9, 0]), ears: 0.7, tilt: 0.1 * Math.sin(t * 3) }))
  }
}

/** A few careful blows with the paw. */
function* swat(m: Mind, at: V3, n: number): Act {
  const b = m.body
  for (let i = 0; i < n; i++) {
    yield* hold(m, 0.17, (_, k) => {
      b.paw(0, add(at, [0, lerp(6, 0.8, k * k), 0]), 1.3)
      return { gaze: at, ears: 0.6, tense: 1, pose: with_(POSES.stand, { chest: 0.85 }) }
    })
    m.fx("dust", [at[0], m.world.ground, 0], 0.2)
    b.paw(0, null)
    yield* hold(m, m.dice.range(0.08, 0.3), { gaze: at, ears: 0.9, tense: 1, tilt: 0.2 })
  }
}

/** Rubbed until it cannot sit still any more. */
function* rumpus(m: Mind): Act {
  const b = m.body
  const c = () => m.world.cursor ?? b.nose
  if (PAWS.includes(m.id) && m.dice.chance(0.6)) {
    // Gets hold of your hand, and nibbles.
    yield* hold(m, 1.5, (t) => {
      for (const i of [0, 1] as const) b.paw(i, add(c(), [i ? 1.6 : -1.6, -1 + Math.sin(t * 30 + i * 3) * 0.8, 2]), 1.3)
      return { headTo: add(c(), [0, 0.5, 0]), jaw: 0.35 + 0.3 * Math.sin(t * 24), gaze: c(), ears: -0.6, tense: 1, pose: POSES.sit, tail: { wag: 0.9, hz: 3.4 } }
    })
    for (const i of [0, 1] as const) b.paw(i, null)
  }
  // Has to run it off.
  for (let i = 0; i < 3; i++) {
    const [lo, hi] = b.span
    const right = i ? b.at[0] < (lo + hi) / 2 : m.dice.chance(0.5)
    yield* go(m, right ? hi - m.dice.range(4, 40) : lo + m.dice.range(4, 40), 2, { ears: -0.7, tense: 1, puff: 0.4, tail: { lift: 0.9, wag: 0.4, hz: 3 } }, 8)
  }
  yield* hop(m, 9, { ears: 1 })
  yield* hold(m, 1.1, { gaze: c(), pose: POSES.bow, ears: 1, jaw: 0.3, tail: { lift: 0.9, wag: 1, hz: 3.4 } })
  m.play *= 0.5
}

const tip = (m: Mind, a: number, u = 0): V3 => add(m.body.nose, [dirOf(m) * a, u, 0])
const scared = (m: Mind) => m.fear > 0.35

// ------------------------------------------------------------------ everybody

export const everyone: Behaviour[] = [
  {
    name: "look",
    keep: 0.2,
    score: (m) => 0.24 + m.arousal * 0.1,
    *run(m) {
      const tilt = m.dice.chance(0.4) ? m.dice.range(-0.4, 0.4) : 0
      const open = m.dice.range(0.2, 0.9)
      yield* hold(m, m.dice.range(1.2, 3.6), { yaw: face(m.dice.chance(0.75) ? dirOf(m) : -dirOf(m), open), tilt })
    },
  },
  {
    name: "wander",
    keep: 0.45,
    score: (m) => (m.world.agent === "none" ? 0.15 : 0.85) * m.curiosity * m.temper.lively,
    cool: 2,
    *run(m) {
      const [lo, hi] = m.body.span
      const far = m.dice.range(24, 110)
      const x = m.body.at[0]
      const dir = x + far > hi ? -1 : x - far < lo ? 1 : m.dice.chance(0.6) ? dirOf(m) : -dirOf(m)
      yield* go(m, x + dir * far, m.dice.chance(0.25 * m.temper.lively) ? 1 : 0)
      m.curiosity *= 0.55
    },
  },
  {
    name: "sniff",
    keep: 0.4,
    score: (m) => m.curiosity * 0.55 * m.temper.nosy,
    cool: 14,
    not: [...UPRIGHT, "octopus", "spider"],
    *run(m) {
      const dir = dirOf(m)
      const b = m.body
      const track = (t: number): Want => ({
        headTo: [b.at[0] + dir * b.size.half * 1.05, m.world.ground + 1.6 + Math.abs(Math.sin(t * 9)) * 0.8, 3 * Math.sin(t * 2.2)],
        tail: { lift: 0.5, wag: 0.3, hz: 1.4 },
        ears: 0.6,
      })
      yield* go(m, b.at[0] + dir * m.dice.range(16, 46), 0, track)
      yield* hold(m, m.dice.range(0.5, 1.4), (t) => ({ ...track(t), pose: with_(POSES.stand, { chest: 0.8, neck: -0.3 }) }))
      yield* hold(m, 0.7, { gaze: you(m), ears: 1, tilt: m.dice.range(-0.35, 0.35) })
      m.curiosity *= 0.6
    },
  },
  {
    name: "sit",
    keep: 0.5,
    score: (m) => 0.2 + (1 - m.energy) * 0.45 + (m.world.agent === "none" ? 0.25 : 0),
    cool: 7,
    *run(m) {
      const pose = m.dice.chance(m.energy) ? POSES.sit : POSES.lie
      const [yaw, side] = [face(dirOf(m), m.dice.range(0.3, 1)), m.dice.chance(0.5) ? 0.8 : 0]
      yield* hold(m, m.dice.range(4, 11), (t) => ({
        pose,
        yaw,
        tense: 0.3,
        tilt: 0.22 * smooth(drift(t * 0.7, 4)),
        tail: { side, wag: 0.08 + 0.2 * Math.max(0, drift(t, 8)), hz: 0.6, lift: 0 },
      }))
    },
  },
  {
    name: "sleep",
    keep: 0.9,
    score: (m) => {
      if (m.world.agent === "busy" || m.world.agent === "waiting" || m.interest > 0.2) return 0
      return m.quiet > (m.world.agent === "none" ? 9 : 55) ? 0.95 : m.energy < 0.12 ? 0.7 : 0
    },
    *run(m) {
      const { id, body: b } = m
      const dir = dirOf(m)
      // Dogs and cats turn around once before they lie down.
      if (FURRY.includes(id)) {
        const from = b.yaw
        yield* hold(m, 1.7, (_, k) => ({ yaw: from + dir * TAU * k, headTo: null, pose: with_(POSES.stand, { hips: 0.8, chest: 0.6, neck: -0.5 }), gaze: [b.at[0], 0, 0], tense: 0.4 }))
      }
      const pose = bed(id)
      const curl = pose === POSES.curl
      yield* hold(m, 1.6, (_, k) => ({ pose, lids: 1 - k * 0.8, gaze: null, tense: 0.2, tail: { side: curl ? 1 : 0.4, wag: 0, lift: 0 }, ears: -0.2 }))
      const quiet = () => m.interest > 0.4 || m.quiet < 0.4 || m.near < 1 || m.world.agent === "busy" || m.world.agent === "waiting"
      const start = m.t
      yield* until(m, () => quiet() || (m.energy > 0.98 && m.world.agent !== "none" && m.t - start > 30), 1e6, (t) => ({
        pose,
        lids: 0,
        gaze: null,
        tense: 0,
        // Dreams.
        ears: -0.2 + (drift(t * 0.5, 9) > 0.75 ? 0.7 : 0),
        tail: { side: curl ? 1 : 0.4, wag: drift(t * 0.31, 6) > 0.8 ? 0.4 : 0, hz: 2, lift: 0 },
      }))
      m.last.set("stretch", -1e3)
      m.itch = Math.max(m.itch, 0.5)
      yield* hold(m, 0.7, (_, k) => ({ pose, lids: k, tense: 0.4, ears: k }))
    },
  },
  {
    name: "stretch",
    keep: 0.8,
    // Best right after getting up.
    score: (m) => (m.since("sleep") < 1.5 ? 0.9 : m.since("sit") < 1 ? 0.35 : 0),
    cool: 25,
    *run(m) {
      const long = UPRIGHT.includes(m.id) ? with_(POSES.stand, { hips: 1.1, chest: 1.15, neck: 0.35 }) : POSES.bow
      yield* hold(m, 1.5, (_, k) => ({ pose: long, jaw: span(k, 0.25, 0.6) * (1 - span(k, 0.8, 1)), lids: 0.25, wings: smooth(k * 2), ears: -0.6, tongue: k > 0.35 && k < 0.8 ? 0.4 : 0, tail: { lift: 0.8, curl: 0.5 } }))
      if (UPRIGHT.includes(m.id)) return
      yield* hold(m, 0.9, { pose: with_(POSES.stand, { hips: 0.55, chest: 1.05, stretch: 1.12, hindF: -0.35, neck: 0.4 }), lids: 0.6 })
    },
  },
  {
    name: "yawn",
    keep: 0.7,
    score: (m) => (1 - m.energy) * 0.5 * (1 - m.arousal),
    cool: 40,
    *run(m) {
      yield* hold(m, 1.5, (_, k) => ({ jaw: Math.sin(smooth(k) * Math.PI) * 1.1, lids: 1 - Math.sin(k * Math.PI), tilt: k * 0.3, tongue: k > 0.3 && k < 0.7 ? 0.45 : 0, ears: -0.7, tense: 0.2 }))
    },
  },
  {
    name: "shake",
    keep: 0.9,
    score: (m) => (m.itch > 0.75 ? 0.45 : 0),
    cool: 18,
    *run(m) {
      const yaw = m.body.yaw
      m.itch *= 0.4
      yield* hold(m, 0.85, (t, k) => {
        const s = Math.sin(t * 46) * Math.sin(k * Math.PI)
        return { yaw: yaw + s * 0.14, tilt: s * 0.65, lids: 0.2, puff: 0.7, wings: 0.3, tense: 1, pose: with_(POSES.stand, { bend: s * 0.3, roll: s * 0.22 }), tail: { wag: 1, hz: 7 } }
      })
    },
  },
  {
    name: "groom",
    keep: 0.6,
    score: (m) => m.itch * 0.5,
    cool: 16,
    only: ["cat", "fox", "wolf", "panda", "bunny", "lizard"],
    *run(m) {
      const b = m.body
      const yaw = face(dirOf(m), 0.6)
      yield* hold(m, 0.6, { pose: POSES.sit, yaw })
      const rounds = 2 + Math.floor(m.dice.range(0, 3))
      for (let i = 0; i < rounds; i++) {
        // Lick the paw…
        yield* hold(m, 1, (t) => {
          const lick = Math.sin(t * 15)
          b.paw(0, add(b.nose, [0.6 * dirOf(m), -1.2 + lick * 0.3, 1.4]), 1)
          return { pose: POSES.sit, yaw, lids: 0.45, jaw: 0.2, tongue: 0.25 + 0.25 * lick, gaze: add(b.nose, [2 * dirOf(m), -4, 4]), tilt: 0.15 }
        })
        // …and wipe it over the ear.
        yield* hold(m, 0.75, (_, k) => {
          b.paw(0, add(b.head, [-1 * dirOf(m), lerp(3.4, -1.5, smooth(k)), 2.6]), 1)
          return { pose: POSES.sit, yaw, lids: 0.1, tilt: 0.4, ears: -0.6, gaze: add(b.nose, [4 * dirOf(m), -8, 4]) }
        })
      }
      m.itch *= 0.25
    },
  },
  {
    name: "scratch",
    keep: 0.75,
    score: (m) => (m.itch > 0.5 ? m.itch * 0.55 : 0),
    cool: 22,
    only: ["cat", "fox", "wolf", "bunny"],
    *run(m) {
      const b = m.body
      const yaw = face(dirOf(m), 0.35)
      yield* hold(m, 0.55, { pose: POSES.sit, yaw })
      yield* hold(m, m.dice.range(1.1, 2), (t) => {
        b.paw(2, add(b.head, [-2.2 * dirOf(m), -2.4 + Math.sin(t * 44) * 1.1, 2.8]), 1)
        return { pose: with_(POSES.sit, { roll: 0.16, bend: 0.4 }), yaw, tilt: 0.5 + Math.sin(t * 44) * 0.06, lids: 0.15, ears: -0.5, tense: 0.8 }
      })
      m.itch *= 0.2
    },
  },
  {
    name: "tailchase",
    keep: 0.7,
    score: (m) => (m.play > 0.7 ? m.play * 0.5 * m.energy : 0),
    cool: 60,
    only: ["wolf", "fox", "cat", "lizard", "dragon"],
    *run(m) {
      const b = m.body
      const dir = m.dice.chance(0.5) ? 1 : -1
      yield* hold(m, 0.7, { gaze: add(b.at, [-dirOf(m) * 25, 0, 6]), ears: 1, pose: with_(POSES.stand, { bend: dir * 0.7 }) })
      const from = b.yaw
      yield* hold(m, 2.2, (_, k) => ({ yaw: from + dir * k * TAU * 2.4, tense: 1, pose: with_(POSES.stand, { bend: dir * 0.9, chest: 0.85 }), tail: { side: -dir * 0.7, wag: 0.4, hz: 3 }, gaze: add(b.at, [-Math.cos(b.yaw) * 20, 0, -Math.sin(b.yaw) * 20]) }))
      // Dizzy.
      yield* hold(m, 1.3, (t, k) => ({ yaw: face(dirOf(m), 0.6), tilt: Math.sin(t * 6) * 0.45 * (1 - k), lids: 0.6, pose: with_(POSES.sit, { roll: Math.sin(t * 5) * 0.12 * (1 - k) }) }))
      m.play *= 0.4
    },
  },
  {
    name: "flop",
    keep: 0.6,
    score: (m) => (m.stroked > 2.2 ? 0.75 : m.play * 0.25) * m.temper.cuddly,
    cool: 40,
    only: ["cat", "fox", "wolf", "panda", "bunny"],
    *run(m) {
      const b = m.body
      yield* hold(m, 0.5, { pose: POSES.lie })
      yield* hold(m, m.dice.range(3, 6), (t) => {
        const c = m.world.cursor
        // Bats at whatever dangles above.
        if (c && m.near < 9) b.paw(Math.sin(t * 5) > 0 ? 0 : 1, [c[0], Math.min(c[1], b.at[1] + 9), 1], 0.8)
        return { pose: with_(POSES.back, { roll: Math.PI + Math.sin(t * 1.9) * 0.35 }), tense: 0.5, lids: m.near < 9 ? 1 : 0.5, jaw: 0.2, tail: { wag: 0.4, hz: 1.2 } }
      })
      for (const i of [0, 1] as const) b.paw(i, null)
      yield* hold(m, 0.8, { pose: POSES.lie, tense: 0.7 })
      m.play *= 0.6
    },
  },

  // -------------------------------------------------------------- you and your cursor

  {
    name: "read",
    prio: 1,
    keep: 0.7,
    // Someone is writing. What does it say?
    score: (m) => (m.world.caret && !m.perched ? 0.8 * m.temper.nosy : 0),
    cool: 3,
    *run(m) {
      const b = m.body
      const c = () => m.world.caret ?? last
      let last: V3 = m.world.caret ?? b.at
      const off = () => c()[0] - (b.size.half + 2) * Math.sign(c()[0] - b.at[0] || 1)
      while (m.untyped < 2.2) {
        if (m.world.caret) last = m.world.caret
        const x = inside(m, off())
        if (Math.abs(x - b.at[0]) > 14) {
          yield* go(m, off, 1, () => ({ ears: 0.8, gaze: add(c(), [0, 0, 6]) }), 6)
        }
        const dir = c()[0] >= b.at[0] ? 1 : -1
        // Leans over the edge and follows the words.
        yield {
          yaw: face(dir, 0.65),
          pose: with_(POSES.stand, { chest: 0.62, neck: -0.55, hips: 1.02 }),
          gaze: add(c(), [0, 0, 7]),
          ears: 0.9,
          tilt: m.untyped > 0.7 ? 0.35 : 0.06 * Math.sin(m.t * 3),
          tail: { lift: 0.6, wag: 0.25, hz: 1.2 },
          tense: 0.7,
        }
      }
      // Looks up: is that it?
      yield* hold(m, 1, { gaze: you(m), tilt: 0.3, ears: 1, yaw: face(dirOf(m), 0.9) })
      m.curiosity *= 0.6
    },
  },
  {
    name: "watch",
    keep: 0.4,
    score: (m) => (m.near < 130 ? m.interest * 0.7 * m.temper.nosy : 0),
    cool: 2.5,
    *run(m) {
      yield* until(m, () => m.interest < 0.15 || !m.world.cursor, m.dice.range(2, 6), (t) => {
        const c = m.world.cursor!
        const d = c[0] - m.body.at[0]
        const above = c[1] > m.body.at[1] + 30
        return { yaw: face(d, Math.abs(d) < 14 ? 1.1 : 0.35), gaze: add(c, [0, 0, 12]), ears: 1, tilt: m.still > 0.5 ? 0.3 * Math.sin(t * 1.3) : 0, pose: above && !UPRIGHT.includes(m.id) ? POSES.sit : POSES.stand }
      })
    },
  },
  {
    name: "stalk",
    keep: 0.65,
    score: (m) => {
      const c = m.world.cursor
      if (!c || m.near > 110 || m.near < 5 || c[1] - m.world.ground > 24 + 50 * m.temper.spring) return 0
      return (0.25 + m.interest) * (0.3 + m.play) * m.temper.playful * m.energy * 1.1
    },
    cool: 7,
    not: ["penguin", "panda", "axolotl"],
    *run(m) {
      const b = m.body
      const c = () => m.world.cursor ?? b.nose
      const reach = 22 + 40 * m.temper.spring
      const low: Want = { pose: POSES.crouch, ears: 0.9, tail: { wag: 0.5, hz: 1.6, lift: -0.2 }, tense: 0.9 }
      const eye = (): Want => ({ ...low, gaze: add(c(), [0, 0, 4]) })
      const gap = () => Math.abs(c()[0] - b.at[0]) - b.size.half
      if (gap() > reach) yield* until(m, () => gap() < reach || m.near > 150, 6, () => {
        const d = c()[0] - b.at[0]
        // Freezes whenever you move.
        const frozen = m.still < 0.12 && Math.hypot(...m.cursorV) > 60
        return { ...eye(), vx: frozen ? 0 : Math.sign(d) * b.paces[0] * 1.1, yaw: face(d, 0.18) }
      })
      if (!m.world.cursor || gap() > reach * 1.4) return
      // Hindquarters wiggle…
      yield* hold(m, m.dice.range(0.45, 1), (t) => ({ ...eye(), yaw: face(c()[0] - b.at[0], 0.18), pose: with_(POSES.crouch, { bend: Math.sin(t * 24) * 0.16 }), tense: 1 }))
      // …and go.
      yield* leap(m, [c()[0], c()[1] - 4, 0], 4, { ears: -0.4, gaze: c() })
      m.play *= 0.45
      if (m.near < 6) {
        m.interest *= 0.5
        yield* hold(m, 0.9, { gaze: you(m), ears: 1, tail: { lift: 1, wag: 0.8, hz: 2.4 }, pose: with_(POSES.stand, { chest: 1.08, neck: 0.2 }) })
      } else yield* hold(m, 0.9, (t) => ({ gaze: t < 0.45 ? add(b.nose, [6, -12, 5]) : add(b.nose, [-30, 0, 20]), ears: 0.7, tilt: 0.3 }))
    },
  },
  {
    name: "bat",
    keep: 0.6,
    score: (m) => {
      const c = m.world.cursor
      if (!c || Math.hypot(c[0] - m.body.nose[0], c[1] - m.body.nose[1]) > 11 || m.stroked > 0.8) return 0
      return 0.75 * m.temper.playful * (0.4 + m.play)
    },
    cool: 4,
    only: [...PAWS, "octopus", "spider"],
    *run(m) {
      const b = m.body
      for (let i = 0; i < 3; i++) {
        const c = m.world.cursor
        if (!c || Math.hypot(c[0] - b.at[0], c[1] - b.at[1]) > b.size.half + 14) return
        yield* hold(m, 0.22, (_, k) => {
          const p = m.world.cursor ?? c
          b.paw((i % 2) as 0 | 1, add(p, [0, lerp(3, -2, k), 2]), 1.4)
          return { gaze: p, ears: 0.8, tense: 1, yaw: face(p[0] - b.at[0], 0.35), pose: with_(POSES.sit, { chest: 1.05 }) }
        })
        b.paw((i % 2) as 0 | 1, null)
        yield* hold(m, m.dice.range(0.1, 0.35), { gaze: m.world.cursor, pose: POSES.sit, ears: 0.8, tense: 0.9 })
      }
      m.play *= 0.75
    },
  },
  {
    name: "petted",
    prio: 1,
    keep: 0.8,
    score: (m) => (m.stroked > 0.3 || m.rub.turns > 1 ? 0.95 : 0),
    *run(m) {
      const b = m.body
      const { rub } = m
      const t0 = m.temper
      // It takes a while to relax into it, less so with somebody it knows.
      let bliss = 0.35 * m.memory.bond
      let wild = 0
      let kick = 0
      const start = m.t
      while (m.stroked > 0.05 || m.near < 1.5) {
        const c = m.world.cursor
        const dt = m.dt
        const fast = clamp((rub.speed - 260) / 500)
        const against = clamp(-rub.with)
        const moving = clamp(rub.speed / 60)
        bliss = clamp(bliss + dt * (moving * (0.42 - fast * 0.5 - against * 0.3) * (0.6 + t0.cuddly * 0.5) - 0.04))
        wild = clamp(wild + dt * (fast * 0.75 * t0.playful - 0.22))
        m.affection = Math.max(0, m.affection - 0.05 * dt)
        m.memory.bond = clamp(m.memory.bond + dt * bliss * 0.004)
        // Too much of a good thing turns into a game.
        if (wild > 0.92) {
          m.onLearn()
          yield* rumpus(m)
          return
        }
        const dir = dirOf(m)
        const d = c ? clamp((c[0] - b.at[0]) / (b.size.half * 0.8), -1, 1) : 0
        // The hand has weight: fur and body go along with it, and under it the back gives way.
        if (b.state === "walk") b.push([m.cursorV[0] * 0.5 * dt * (0.4 + fast), 0, 0])
        const press = moving * (0.6 + 0.4 * Math.sin(m.t * 3.1))
        const purr = Math.sin(m.t * 150) * 0.012 * bliss
        // The right spot on the hindquarters makes a leg go by itself.
        kick = clamp(kick + dt * (rub.at === "rump" && rub.turns > 2 ? 1.6 : -2.5))
        if (kick > 0.45 && FURRY.includes(m.id)) b.paw(2, [b.at[0] - dir * b.size.half * 0.32, m.world.ground + 1.2 + Math.max(0, Math.sin(m.t * 42)) * 2.6, 3], 1.2)
        else b.paw(2, null)
        const low = bliss > 0.85 && !UPRIGHT.includes(m.id)
        const base = low ? POSES.lie : rub.at === "rump" ? with_(POSES.stand, { hips: 1.06, chest: 0.72 }) : POSES.stand
        yield {
          yaw: face(dir, 0.35 + 0.3 * bliss),
          pose: with_(base, {
            // Pushes back up into the palm.
            arch: 0.34 * press * (rub.at === "back" ? 1 : 0.3) + purr,
            roll: -d * dir * 0.16 * (0.5 + bliss),
            bend: d * 0.18 + purr * 2,
            neck: rub.at === "head" ? 0.45 : 0.15,
          }),
          // The head comes to the hand by itself.
          headTo: c && rub.at === "head" && !low ? add(c, [-dir * 1.5, -2.2 + Math.sin(m.t * 3.1) * 0.8, 1]) : null,
          lids: against > 0.5 ? 0.55 : lerp(0.75, 0.04, bliss),
          tilt: d * 0.45 + (rub.at === "head" ? 0.3 * Math.sin(m.t * 1.6) : 0),
          ears: against > 0.5 ? -0.9 : lerp(0.1, -0.4, bliss) + kick * 0.5,
          // Stroked the wrong way, everything stands on end.
          puff: Math.max(against * moving, 0.35 * bliss),
          jaw: kick > 0.5 ? 0.3 : 0,
          tongue: kick > 0.6 ? 0.35 : 0,
          tense: 0.15 + fast * 0.5 + against * 0.3,
          gaze: c && add(c, [0, 6, 10]),
          tail: { lift: rub.at === "rump" ? 1.1 : 0.6, curl: 0.4 + bliss * 0.3, wag: 0.2 + 0.5 * wild + kick * 0.4, hz: 0.7 + wild * 2.4 },
        }
        if (bliss > 0.6 && m.t % 0.9 < dt) m.fx("ring", add(b.at, [0, 1, 0]), 0.35)
        if (moving > 0.6 && c && m.dice.chance(dt * 7)) m.fx("spark", [c[0], c[1], 0], 0.55)
        if (bliss >= 1 && m.t - start > 5 && FURRY.includes(m.id)) break
      }
      b.paw(2, null)
      m.onLearn()
      if (bliss > 0.9) return
      // Already over?
      yield* hold(m, 0.5, { gaze: m.world.cursor ?? you(m), ears: 0.8, tilt: 0.3 })
      const c = m.world.cursor
      if (c && bliss > 0.35 && m.near < 45 && c[1] < b.head[1] + 22) {
        yield* go(m, () => (m.world.cursor ?? c)[0] - Math.sign(c[0] - b.at[0]) * b.size.half * 0.8, 0, { ears: 0.6, tail: { lift: 0.8, wag: 0.4, hz: 1.4 } })
        yield* hold(m, 1.4, (t) => {
          const p = m.world.cursor ?? c
          return { headTo: add(p, [0, -1.5 + Math.sin(t * 9) * 1.6, 0]), gaze: p, lids: 0.5, ears: 0.2, tilt: 0.35 * Math.sin(t * 4), yaw: face(p[0] - b.at[0], 0.3), tail: { lift: 0.8, wag: 0.4, hz: 1.4 } }
        })
      }
    },
  },
  {
    name: "greet",
    prio: 1,
    keep: 0.6,
    *run(m) {
      const b = m.body
      const c = m.world.cursor
      if (c && Math.abs(c[0] - b.at[0]) > 60) yield* go(m, c[0] - Math.sign(c[0] - b.at[0]) * 34, 1, { ears: 1, tail: { wag: 0.8, hz: 2.6, lift: 0.7 } })
      yield* hold(m, 1.5, (t) => {
        if (t > 0.4) b.paw(0, add(b.head, [dirOf(m) * 5, 1 + Math.sin(t * 13) * 1.8, 5]), 0.9)
        return { yaw: face(dirOf(m), 0.95), gaze: you(m), ears: 1, pose: PAWS.includes(m.id) ? POSES.sit : POSES.stand, tail: { wag: 0.9, hz: 2.8, lift: 0.6 }, tilt: 0.2 }
      })
    },
  },
  {
    name: "poked",
    prio: 2,
    *run(m) {
      if (m.pokes % 5 === 0) {
        // Enough of that.
        yield* hold(m, 1.6, { yaw: -Math.PI / 2 + 0.3 * dirOf(m), pose: POSES.sit, ears: -1, tail: { wag: 0.7, hz: 1.2 }, gaze: null })
        return yield* hold(m, 1.1, { gaze: you(m), lids: 0.45, ears: -0.5, pose: POSES.sit })
      }
      const mine = SIGNATURE[m.id]
      if (mine?.length) yield* mine[m.pokes % mine.length](m)
      else yield* hop(m, 8)
    },
  },
  {
    name: "startle",
    prio: 2,
    *run(m) {
      const b = m.body
      const c = m.world.cursor
      const away = c && c[0] > b.at[0] ? -1 : 1
      if (m.dice.chance(clamp(m.temper.bold - 0.35, 0.05, 0.95))) {
        // Not impressed, but it did jump.
        b.push([away * 40, 60, 0])
        return yield* hold(m, 1.2, () => ({ yaw: face(-away, 0.4), gaze: m.world.cursor, ears: -0.6, puff: 1, tense: 1, pose: with_(POSES.crouch, { hips: 0.9 }), tail: { lift: 0.9, wag: 0.3, hz: 4 } }))
      }
      yield* hold(m, 0.08, { tense: 1, puff: 1, ears: -1, pose: POSES.cower })
      let to = b.at[0] + away * m.dice.range(60, 120)
      if (to < b.span[0] || to > b.span[1]) to = b.at[0] - away * 90
      yield* go(m, to, 2, { ears: -1, tense: 1, puff: 0.6 })
      yield* until(m, () => !scared(m), 2.2, () => ({ pose: POSES.cower, ears: -0.9, tense: 0.9, yaw: face(-away, 0.4), gaze: m.world.cursor }))
      // Peeks.
      yield* hold(m, 0.9, () => ({ pose: with_(POSES.crouch, { chest: 0.8, neck: 0.2 }), ears: 0.6, gaze: m.world.cursor ?? you(m), tilt: 0.25 }))
    },
  },
  {
    name: "held",
    prio: 2,
    *run(m) {
      let used = 0
      while (m.held) {
        used += m.dt
        // Struggles first, then accepts its fate and looks around.
        const fight = Math.exp(-used / 1.6) + (drift(used * 1.3, 2) > 0.7 ? 0.5 : 0)
        yield { tense: clamp(fight), ears: -0.5 + used * 0.1, gaze: used > 1.2 && Math.sin(used) > 0 ? you(m) : [m.body.at[0], m.world.ground, 8], lids: 1, puff: fight * 0.7, tail: { wag: 0.4, hz: 1.5 } }
      }
    },
  },
  {
    name: "recover",
    prio: 2,
    *run(m) {
      m.last.delete("shake")
      yield* hold(m, 0.5, { pose: with_(POSES.crouch, { hips: 0.4, chest: 0.2 }), lids: 0.3, ears: -0.7 })
      yield* everyone.find((b) => b.name === "shake")!.run(m)
      yield* hold(m, 0.9, { gaze: m.world.cursor ?? you(m), ears: -0.4, tilt: 0.2, puff: 0.3 })
    },
  },

  // -------------------------------------------------------------- the page around it

  {
    name: "explore",
    keep: 0.96,
    // What is up there?
    score: (m) => {
      const { land, agent } = m.world
      if (!land || land.surfaces.length < 2 || agent === "waiting" || m.quiet < 1.5) return 0
      return m.curiosity * m.temper.nosy * (m.perched ? 0.75 : 0.95) * (0.4 + m.energy * 0.6) * (m.perchedFor > 24 ? 0.4 : 1)
    },
    cool: 5,
    *run(m) {
      const worth = (p: Plan) => {
        const on = p.hops.at(-1)!.on!
        if (on.id === m.on?.id || p.hops.at(-1)!.n) return 0
        const fresh = clamp((m.t - (m.been.get(on.id) ?? -200)) / 120)
        return (0.05 + fresh) * (on.id === FLOOR ? 0.25 : 1) * (on.y > m.world.ground ? 1 : 0.7)
      }
      // Too high for a jump? There may be a way over a wall.
      const plan = idea(m, 0.12, worth) ?? idea(m, 0.7, worth)
      m.curiosity *= 0.75
      if (!plan) return yield* hold(m, 1.2, { gaze: add(m.body.head, [dirOf(m) * 20, 70, 6]), ears: 0.8, tilt: 0.3 })
      const ok = yield* perform(m, plan, 0)
      m.learn(plan.name, ok)
      if (ok && m.perched) m.later(0, () => m.start("inspect"))
    },
  },
  {
    name: "inspect",
    keep: 0.62,
    // Walks along the line with its nose to the letters.
    score: (m) => (m.perched && m.on!.kind === "text" ? 0.35 + m.curiosity * 0.6 * m.temper.nosy : 0),
    cool: 6,
    *run(m) {
      const b = m.body
      const id = m.on?.id
      if (id === undefined) return
      const [lo, hi] = b.span
      let dir = b.at[0] < (lo + hi) / 2 ? 1 : -1
      const stops = 2 + Math.floor(m.dice.range(0, 3))
      let last = ""
      for (let i = 0; i < stops && m.on?.id === id; i++) {
        const from = b.at[0]
        const far = m.dice.range(9, 34)
        if (from + dir * far > b.span[1] || from + dir * far < b.span[0]) dir = -dir
        yield* go(m, from + dir * far, 0, (t) => {
          m.world.read?.(id, b.nose[0])
          return { headTo: [b.at[0] + dir * b.size.half * 1.02, m.world.ground + 1.7 + Math.abs(Math.sin(t * 8)) * 0.8, 3], ears: 0.6, tail: { lift: 0.4, wag: 0.25, hz: 1.4 } }
        })
        const word = m.world.read?.(id, b.nose[0]) ?? ""
        if (word && word !== last) yield* react(m, word)
        last = word
      }
      m.curiosity *= 0.55
      if (m.dice.chance(0.4)) yield* hold(m, 0.9, { gaze: you(m), ears: 0.9, tilt: 0.3 })
    },
  },
  {
    name: "parkour",
    keep: 0.95,
    // An idea is all it takes. Whether it works, it has to find out.
    score: (m) => {
      const { land, agent } = m.world
      if (!land || agent === "waiting" || agent === "none" || m.fear > 0.2) return 0
      return (0.15 + m.play * 0.85) * m.temper.playful * m.energy * (0.55 + 0.45 * m.arousal)
    },
    cool: 11,
    *run(m) {
      const plan = idea(m, 1, (p) => {
        const kicks = p.hops.filter((h) => h.side).length
        const n = p.hops.reduce((s, h) => s + Math.abs(h.n), 0)
        if (!kicks && !n) return 0
        const { tries, sure } = m.skill(p.name)
        // New things are exciting, things it can do are safe, and what it can almost do is the best.
        const fresh = 1 / (1 + tries * 0.6)
        const almost = tries > 0 && sure < 0.75 ? 0.5 : 0
        return (0.35 + kicks * 0.45 + n * 0.5) * (0.3 + fresh + almost) * lerp(sure, 1, 0.35 * m.temper.bold)
      })
      m.play *= 0.8
      if (!plan) return
      const b = m.body
      // Never been practised: the first swings are guesses.
      let off = 0
      for (let go_ = 0; go_ < 3; go_++) {
        const { sure } = m.skill(plan.name)
        const doubt = lerp(0.5, 0.05, sure)
        // After a miss it knows which way it was wrong.
        off = go_ ? off * m.dice.range(-0.25, 0.55) : (m.dice.next() + m.dice.next() - 1) * doubt * 1.6
        const ok = yield* perform(m, plan, off)
        const first = m.skill(plan.name).hits === 0
        m.learn(plan.name, ok)
        if (ok) {
          if (first && (plan.hops.length > 1 || plan.hops[0].n)) {
            // Did you see that?
            m.fx("burst", add(b.at, [0, 5, 0]), 0.6)
            yield* hop(m, 7, { ears: 1, gaze: you(m) })
          }
          yield* hold(m, 1, { gaze: you(m), yaw: face(dirOf(m), 0.85), ears: 1, pose: with_(POSES.stand, { chest: 1.1, neck: 0.2 }), puff: 0.4, tail: { lift: 1, wag: 0.7, hz: 2.4 } })
          m.play *= 0.55
          return
        }
        // Lies there for a moment. Then looks back at where it went wrong.
        yield* until(m, () => b.state === "walk", 2, { tense: 0.6 })
        yield* hold(m, 0.5, { pose: with_(POSES.crouch, { hips: 0.4, chest: 0.2 }), lids: 0.4, ears: -0.7 })
        if (m.id !== "snake") yield* everyone.find((x) => x.name === "shake")!.run(m)
        const wall = plan.hops[0].side
        yield* hold(m, 0.8, { gaze: wall ? [wall.x, b.at[1] + 25, 4] : [plan.start, m.world.ground, 4], ears: 0.4, tilt: 0.4 })
        const on = plan.hops.at(-1)!.on!
        // Only from where it began, and only as long as it feels like it.
        if (on.id !== m.on?.id || !m.dice.chance(0.35 + 0.5 * m.temper.bold * m.energy)) return
      }
    },
  },
  {
    name: "climb down",
    keep: 1.3,
    score: (m) => {
      // A nap up there is fine as well.
      if (!m.perched || m.act?.name === "sleep") return 0
      const called = m.world.caret || m.world.agent === "waiting" || (m.world.agent === "none" && m.energy < 0.3)
      return called ? 0.9 : clamp((m.perchedFor - 16) / 40) * 0.8
    },
    run: (m) => down(m),
  },
  {
    name: "parachute",
    prio: 2,
    *run(m) {
      const b = m.body
      const dir = dirOf(m)
      // Hangs there, paddles a little, and enjoys the view.
      yield* until(m, () => b.state !== "leap", 14, (t) => {
        const near = b.at[1] - m.world.ground < m.rest + 26
        return {
          yaw: face(dir, 0.45),
          pitch: near ? 0.1 : 0.42 + 0.12 * Math.sin(t * 2.3),
          gaze: near ? [b.at[0], m.world.ground, 6] : t % 4 < 2.4 ? [b.at[0] + dir * 40, b.at[1] - 40, 40] : you(m),
          tense: t < 0.4 ? 1 : near ? 0.8 : 0.3,
          ears: t < 0.5 ? -1 : 0.3,
          lids: 1,
          tilt: 0.2 * Math.sin(t * 1.4),
          wings: 0,
          tail: { wag: 0.3, hz: 0.8, lift: 0.2 },
          pose: with_(POSES.stand, { bend: 0.15 * Math.sin(t * 2.9) }),
        }
      })
      yield* hold(m, 0.3, { pose: with_(POSES.crouch, { hips: 0.7, chest: 0.6 }), tense: 0.9, yaw: face(dir, 0.4) })
      // The cloth comes down on top of it.
      const c = m.chute?.middle
      yield* hold(m, 0.9, { gaze: c ?? you(m), ears: 0.6, tilt: 0.35 })
      yield* everyone.find((x) => x.name === "shake")!.run(m)
      yield* hold(m, 0.8, { gaze: you(m), ears: 1, tail: { lift: 0.8, wag: 0.6, hz: 2.2 } })
    },
  },

  // -------------------------------------------------------------- the agent

  {
    name: "chase",
    prio: 1,
    keep: 0.85,
    score: (m) => (!m.mote ? 0 : m.mote.kind === "message" ? 1.2 : m.play * m.temper.playful * 0.9 * m.energy),
    *run(m) {
      const b = m.body
      let tries = 0
      if (m.perched) yield* down(m)
      while (m.mote && tries < 7) {
        const p = () => m.mote?.p ?? b.nose
        const reach = 14 + 22 * m.temper.spring
        yield* until(m, () => !m.mote || Math.abs(p()[0] - b.at[0]) < b.size.half + reach * 0.6, 4, () => {
          const d = p()[0] + (m.mote?.v[0] ?? 0) * 0.25 - b.at[0]
          return { vx: Math.sign(d) * b.paces[m.mote?.kind === "message" ? 2 : 1], yaw: face(d, 0.2), gaze: p(), ears: 0.9, tense: 1, jaw: 0.15 }
        })
        if (!m.mote) break
        tries++
        if (TONGUES.includes(m.id) && dist(b.nose, p()) < 46) {
          // Some have a quicker way.
          yield* hold(m, 0.2, () => ({ gaze: p(), headTo: null, tense: 1, yaw: face(p()[0] - b.at[0], 0.2) }))
          yield* hold(m, 0.13, () => ({ gaze: p(), tongue: 1, tongueTo: p(), jaw: 1, tense: 1 }))
          m.take()
          yield* hold(m, 0.5, (_, k) => ({ tongue: 1 - k * 3, jaw: 0.3, lids: k > 0.4 && k < 0.7 ? 0 : 1 }))
          break
        }
        if (m.id === "snake") {
          yield* hold(m, 0.35, () => ({ gaze: p(), pose: POSES.rear, tense: 1, yaw: face(p()[0] - b.at[0], 0.2) }))
          yield* until(m, () => !m.mote, 0.45, () => ({ gaze: p(), headTo: p(), jaw: 0.9, pose: POSES.rear, tense: 1 }))
          continue
        }
        const lead: V3 = m.mote ? mad(p(), m.mote.v, 0.2) : p()
        yield* leap(m, [lead[0], Math.max(m.world.ground + 5, lead[1] - 3), 0], 3, { gaze: p(), jaw: 0.4 })
      }
      if (m.carrying) yield* hold(m, 0.7, (t) => ({ puff: 0.6, pose: with_(POSES.stand, { chest: 1.1 }), ears: 1, tilt: Math.sin(t * 30) * 0.12, tail: { lift: 1, wag: 0.6, hz: 3 } }))
    },
  },
  {
    name: "work",
    prio: 1,
    keep: 0.55,
    // The agent is busy, and so is everybody else.
    score: (m) => (m.world.agent === "busy" && !m.mote ? 0.7 : 0),
    *run(m) {
      const b = m.body
      const [lo, hi] = b.span
      while (m.world.agent === "busy") {
        const what = m.dice.next()
        if (what < 0.5) {
          const far = m.dice.range(50, 130)
          const dir = b.at[0] + far > hi ? -1 : b.at[0] - far < lo ? 1 : m.dice.chance(0.5) ? 1 : -1
          yield* go(m, b.at[0] + dir * far, 1, { ears: 0.5, tail: { lift: 0.5, wag: 0.3, hz: 2 } })
        } else if (what < 0.75) {
          // Thinks it over: watches a spark circle its head.
          const yaw = face(dirOf(m), 0.7)
          yield* hold(m, m.dice.range(2, 4), (t) => {
            const a = t * 3.4
            const p = add(b.head, [Math.cos(a) * 9, 5 + Math.sin(a * 2) * 1.5, Math.sin(a) * 7])
            if (t % 0.05 < m.dt) m.fx("spark", p, 0.7)
            return { pose: POSES.sit, yaw, gaze: p, ears: 0.8, tense: 0.6, tail: { side: 0.6, wag: 0.2, hz: 1.4 } }
          })
        } else {
          // Types along.
          yield* hold(m, m.dice.range(1.4, 2.6), (t) => {
            const d = dirOf(m)
            for (const i of [0, 1] as const) {
              const up = Math.max(0, Math.sin(t * 19 + i * Math.PI))
              b.paw(i, [b.nose[0] + d * (1 + i), m.world.ground + 0.9 + up * 2.2, i ? -2 : 2.6], 1)
              if (up > 0.02 && up < 0.16 && m.dice.chance(0.3)) m.fx("print", [b.nose[0] + d * (1 + i), m.world.ground, 0], 0.7)
            }
            return { pose: PAWS.includes(m.id) ? with_(POSES.sit, { chest: 0.8 }) : with_(POSES.stand, { chest: 0.8 }), yaw: face(d, 0.5), gaze: [b.nose[0] + d * 3, m.world.ground - 4, 6], ears: 0.7, tense: 0.9 }
          })
          for (const i of [0, 1] as const) b.paw(i, null)
        }
        yield* hold(m, m.dice.range(0.2, 0.7), { ears: 0.6 })
      }
    },
  },
  {
    name: "beg",
    prio: 1,
    keep: 1,
    // The agent has a question for you.
    score: (m) => (m.world.agent === "waiting" ? 1 : 0),
    *run(m) {
      const b = m.body
      while (m.world.agent === "waiting") {
        yield* hop(m, 9, { gaze: you(m), ears: 1 })
        const yaw = face(dirOf(m), 1.05)
        const up = m.dice.chance(0.5) && !UPRIGHT.includes(m.id) ? POSES.rear : POSES.sit
        // Knocks on the glass.
        yield* hold(m, 1.3, (t) => {
          b.paw(0, add(b.head, [dirOf(m) * 2, -2, 6 + Math.max(0, Math.sin(t * 17)) * 3]), 1)
          return { yaw, gaze: you(m), pose: up, ears: 1, tense: 0.9, tail: { wag: 0.9, hz: 2.6, lift: 0.5 } }
        })
        b.paw(0, null)
        // Points at the card with its nose, then looks at you again.
        yield* hold(m, 1, { yaw, pose: POSES.sit, gaze: add(b.head, [6, 90, 20]), ears: 1 })
        yield* hold(m, m.dice.range(1.2, 2.6), (t) => ({ yaw, pose: POSES.sit, gaze: you(m), tilt: 0.38 * Math.sign(Math.sin(t * 2)), ears: 1, tail: { wag: 0.6, hz: 1.8 } }))
      }
    },
  },
  {
    name: "celebrate",
    prio: 1,
    keep: 1,
    *run(m) {
      const b = m.body
      m.fx("burst", add(b.at, [0, 6, 0]), 1.2)
      m.carrying = false
      yield* hop(m, 13, { gaze: you(m), ears: 1, jaw: 0.4 })
      if (m.dice.chance(0.6 * m.temper.lively)) {
        const from = b.yaw
        yield* hold(m, 0.75, (_, k) => ({ yaw: from + TAU * k * dirOf(m), tense: 1, tail: { lift: 0.9, wag: 0.8, hz: 3 } }))
        yield* hop(m, 9, { ears: 1, jaw: 0.3 })
      }
      // Come and see.
      yield* hold(m, 1.8, (t) => ({ pose: POSES.sit, yaw: face(dirOf(m), 0.8), gaze: t < 0.9 ? add(b.head, [0, 90, 20]) : you(m), ears: 1, tail: { wag: 0.9, hz: 2.6, lift: 0.4 } }))
    },
  },
]

/** Who catches things with the tongue. */
const TONGUES = ["frog"]

// ------------------------------------------------------------------ each its own

export type Trick = (m: Mind) => Act

function* pushups(m: Mind): Act {
  const yaw = face(dirOf(m), 0.35)
  yield* hold(m, 2.1, (t) => ({ yaw, tense: 1, gaze: you(m), puff: 0.9, pose: with_(POSES.stand, { chest: 0.72 + 0.5 * Math.sin(t * 14), hips: 0.86 + 0.12 * Math.sin(t * 14) }), tail: { lift: 0.4 } }))
  yield* hold(m, 0.6, { gaze: you(m), tilt: 0.35, yaw: face(dirOf(m), 0.8) })
}
function* flick(m: Mind): Act {
  for (let i = 0; i < 3; i++) yield* hold(m, 0.34, (t) => ({ tongue: Math.max(0, Math.sin(t * 28)) * 0.9, tense: 0.6 }))
}
function* dash(m: Mind): Act {
  // Run, freeze, run, freeze.
  for (let i = 0; i < 3; i++) {
    const [lo, hi] = m.body.span
    const far = m.dice.range(28, 60)
    const dir = m.body.at[0] + far > hi ? -1 : m.body.at[0] - far < lo ? 1 : dirOf(m)
    yield* go(m, m.body.at[0] + dir * far, 2, { tense: 1 })
    yield* hold(m, m.dice.range(0.35, 1), { tense: 1, ears: 1, pose: with_(POSES.stand, { chest: 1.12, neck: 0.25 }), gaze: m.dice.chance(0.5) ? you(m) : tip(m, 40, 10) })
  }
}
function* bob(m: Mind): Act {
  const b = m.body
  const from = b.head
  // Works out how far away you are.
  yield* hold(m, 1.7, (t) => ({ yaw: face(dirOf(m), 1.1), gaze: you(m), headTo: add(from, [Math.sin(t * 5.4) * 3.2, Math.cos(t * 10.8) * 1.4, 3]), tilt: Math.sin(t * 5.4) * 0.5, tense: 0.9 }))
  yield* hold(m, 0.9, { gaze: you(m), tilt: 0.95, yaw: face(dirOf(m), 1.1) })
}
function* fly(m: Mind): Act {
  const b = m.body
  const [lo, hi] = b.span
  const x = b.at[0] - lo > hi - b.at[0] ? m.dice.range(lo, b.at[0] - 40) : m.dice.range(b.at[0] + 40, hi)
  yield* hold(m, 0.5, (t) => ({ yaw: face(x - b.at[0], 0.25), wings: Math.sin(t * 6), pose: with_(POSES.crouch, { hips: 0.7 }), gaze: [x, m.world.ground + 6, 0] }))
  yield* leap(m, [x, b.at[1], 0], 34, { wings: 1, gaze: [x, m.world.ground, 0] })
  yield* hold(m, 0.6, (_, k) => ({ wings: 1 - k, pose: POSES.stand, ears: 0.7 }))
}
function* howl(m: Mind): Act {
  const b = m.body
  const yaw = face(dirOf(m), 0.4)
  yield* hold(m, 0.6, { pose: POSES.sit, yaw, ears: 0.6 })
  yield* hold(m, 2.4, (t, k) => {
    if (k > 0.2 && k < 0.85 && t % 0.4 < m.dt) m.fx("ring", b.nose, 0.8)
    const on = smooth(k * 5) * (1 - span(k, 0.88, 1))
    return { pose: with_(POSES.sit, { neck: 0.05 + 0.75 * on, chest: 1.1 }), yaw, gaze: add(b.head, [dirOf(m) * 22, 90, 0]), jaw: 0.55 * on, lids: 1 - on * 0.9, ears: -0.8 * on, tense: 0.5 }
  })
  yield* hold(m, 1, { pose: POSES.sit, yaw, ears: 1, tilt: 0.3, gaze: tip(m, 60, 12) })
}
function* mousing(m: Mind): Act {
  const b = m.body
  const dir = b.at[0] + 40 > b.span[1] ? -1 : 1
  const spot: V3 = [b.at[0] + dir * m.dice.range(24, 36), m.world.ground, 2]
  yield* hold(m, 1.3, (t) => ({ yaw: face(dir, 0.3), gaze: spot, tilt: Math.sin(t * 5) * 0.55, ears: 1, pose: with_(POSES.crouch, { chest: 0.85, hips: 0.95 }), tense: 0.9 }))
  yield* leap(m, [spot[0], b.at[1], 0], 30, { gaze: spot, tail: { lift: 0.8 } })
  yield* hold(m, 0.8, (t) => ({ headTo: [b.at[0] + dir * b.size.half, m.world.ground + 1.2 + Math.abs(Math.sin(t * 14)), 1], pose: with_(POSES.bow, { chest: 0.4 }), tense: 1, tail: { lift: 0.8, wag: 0.5, hz: 3 } }))
  yield* hold(m, 0.8, { gaze: you(m), ears: 0.8, tilt: 0.25 })
}
function* knead(m: Mind): Act {
  const b = m.body
  yield* hold(m, 2.6, (t) => {
    const d = dirOf(m)
    for (const i of [0, 1] as const) b.paw(i, [b.at[0] + d * (b.size.half * 0.55 + i), m.world.ground + 0.9 + Math.max(0, Math.sin(t * 7 + i * Math.PI)) * 2, i ? -1.8 : 1.8], 1)
    return { pose: with_(POSES.stand, { chest: 0.72, hips: 0.6 }), lids: 0.25, puff: 0.3, tense: 0.3, gaze: [b.at[0] + d * 14, m.world.ground, 4], tail: { lift: 0.9, curl: 0.5, wag: 0.3 } }
  })
}
function* roar(m: Mind): Act {
  const b = m.body
  const yaw = face(dirOf(m), 0.5)
  yield* hold(m, 0.55, { yaw, pose: with_(POSES.stand, { chest: 0.7, hips: 0.8, neck: -0.3 }), puff: 0.6, tense: 1 })
  yield* hold(m, 1.4, (t, k) => {
    if (t % 0.2 < m.dt && k < 0.8) m.fx("ring", b.nose, 1.2, [dirOf(m), 0, 0])
    const s = Math.sin(t * 60) * (1 - k)
    return { yaw: yaw + s * 0.05, pose: with_(POSES.stand, { chest: 1.12, neck: 0.25 }), jaw: 1.25 * (1 - span(k, 0.85, 1)), tilt: s * 0.12, lids: 0.7, puff: 1, tense: 1, tail: { lift: 0.5, wag: 0.4, hz: 3 }, gaze: tip(m, 60, 14) }
  })
}
function* fire(m: Mind): Act {
  const b = m.body
  const d = dirOf(m)
  const yaw = face(d, 0.3)
  yield* hold(m, 0.8, (_, k) => ({ yaw, puff: k, pose: with_(POSES.stand, { chest: 1.05, neck: 0.45 }), wings: smooth(k), gaze: tip(m, 30, 20), tense: 0.8 }))
  yield* hold(m, 1, (t, k) => {
    if (t % 0.016 < m.dt) m.fx("fire", b.nose, 1 - k * 0.5, b.headF.f)
    return { yaw, puff: 1 - k, jaw: 1, wings: 1, pose: with_(POSES.stand, { chest: 0.95, neck: 0.1 }), gaze: tip(m, 40, -2 + 10 * Math.sin(t * 4)), tense: 1 }
  })
  yield* hold(m, 1.1, (t) => {
    if (t % 0.12 < m.dt) m.fx("smoke", b.nose, 0.6)
    return { yaw, lids: 0.6, gaze: b.nose, tilt: 0.15 }
  })
}
function* periscope(m: Mind): Act {
  yield* hold(m, 2.6, (t) => ({ yaw: face(dirOf(m), 0.8), pose: POSES.rear, gaze: add(you(m), [Math.sin(t * 1.7) * 60, 0, 0]), tongue: Math.max(0, Math.sin(t * 13)) * (Math.sin(t * 2) > 0 ? 0.9 : 0), tilt: Math.sin(t * 1.7) * 0.25 }))
}
function* semaphore(m: Mind): Act {
  const b = m.body
  const from = b.at
  // The dance of the jumping spider.
  yield* hold(m, 2.6, (t) => {
    const beat = Math.sin(t * 9)
    for (const i of [0, 1] as const) b.paw(i, add(b.nose, [dirOf(m) * 2.5, 5 + (i ? -beat : beat) * 3.4, i ? -4 : 5]), 1)
    return { yaw: face(dirOf(m), 1), gaze: you(m), vx: Math.sin(t * 4.5) * 24 + (from[0] - b.at[0]) * 0.8, tense: 1, pose: with_(POSES.stand, { chest: 1 + beat * 0.12 }) }
  })
}
function* abseil(m: Mind): Act {
  const b = m.body
  const top: V3 = [b.at[0], m.world.ground + 74, 0]
  yield* hold(m, 0.35, { pose: POSES.crouch, gaze: top, tense: 1 })
  const from = b.at
  b.grab(b.at)
  m.thread = top
  const up = m.dice.range(34, 52)
  const line = (h: number, t: number) => b.drag([from[0] + Math.sin(t * 2.1) * h * 0.09, from[1] + h, 0])
  yield* hold(m, 2, (t, k) => (line(up * smooth(k), t), { tense: 0.7, gaze: top }))
  yield* hold(m, m.dice.range(1.5, 3), (t) => (line(up, t + 2), { tense: 0.25, gaze: you(m), yaw: 1.2 }))
  yield* hold(m, 1.6, (t, k) => (line(up * (1 - smooth(k)) + 1, t + 4), { tense: 0.5, gaze: [b.at[0], m.world.ground, 0] }))
  m.thread = null
  b.drop([0, 0, 0])
  yield* until(m, () => b.state !== "leap", 1, {})
}
function* croak(m: Mind): Act {
  for (let i = 0; i < 3; i++) {
    yield* hold(m, 0.55, (_, k) => {
      if (k < 0.02) m.fx("ring", m.body.nose, 0.5)
      return { puff: Math.sin(k * Math.PI) * 1.3, pose: with_(POSES.stand, { chest: 1.08 }), lids: 0.75, tense: 0.6 }
    })
    yield* hold(m, 0.2, {})
  }
}
function* blush(m: Mind): Act {
  yield* hold(m, 2.4, (t) => ({ puff: 0.5 + 0.5 * Math.sin(t * 5), yaw: face(dirOf(m), 0.9), gaze: you(m), pose: with_(POSES.stand, { rear: 0.5 }), tilt: Math.sin(t * 2.5) * 0.2 }))
}
function* ink(m: Mind): Act {
  const b = m.body
  const d = b.at[0] > (b.span[0] + b.span[1]) / 2 ? -1 : 1
  for (let i = 0; i < 14; i++) m.fx("ink", add(b.at, [-d * 2, -2, 0]), 1, [-d, 0.2, 0])
  yield* leap(m, [b.at[0] + d * 70, b.at[1], 0], 18, { puff: 1 })
  yield* hold(m, 1.4, (_, k) => ({ puff: 1 - k, pose: POSES.cower, gaze: tip(m, -40, 0) }))
}
function* feel(m: Mind): Act {
  const b = m.body
  const goal = (t: number): V3 => m.world.cursor && m.near < 22 ? m.world.cursor : add(b.head, [dirOf(m) * 12 + Math.sin(t * 2) * 3, 4 + Math.sin(t * 3.1) * 4, 6])
  yield* hold(m, 2.4, (t) => {
    b.paw(0, goal(t), 0.8)
    return { gaze: goal(t), tilt: 0.2, tense: 0.6 }
  })
}
function* float(m: Mind): Act {
  const b = m.body
  const d = b.at[0] > (b.span[0] + b.span[1]) / 2 ? -1 : 1
  for (let i = 0; i < 4; i++) m.fx("bubble", b.nose, 1)
  yield* leap(m, [b.at[0] + d * 44, b.at[1], 0], 26, { jaw: 0.25, puff: 1, tail: { wag: 0.9, hz: 1.8 } })
  yield* hold(m, 0.9, { gaze: you(m), jaw: 0.2, yaw: face(d, 0.9), puff: 0.4 })
}
function* bubbles(m: Mind): Act {
  yield* hold(m, 1.8, (t) => {
    if (t % 0.22 < m.dt) m.fx("bubble", m.body.nose, 0.8)
    return { gaze: add(m.body.nose, [6, 30, 12]), jaw: 0.25, puff: 0.5 + 0.5 * Math.sin(t * 6), yaw: face(dirOf(m), 0.6) }
  })
}
function* slide(m: Mind): Act {
  const b = m.body
  const d = b.at[0] > (b.span[0] + b.span[1]) / 2 ? -1 : 1
  yield* go(m, b.at[0] + d * 46, 2, { wings: 0.8, tense: 1 })
  // Down on the belly.
  const v = Math.max(70, Math.abs(b.v[0]))
  b.push([d * v, 40, 0])
  yield* until(m, () => Math.abs(b.v[0]) < 9, 2.6, (t) => {
    if (t > 0.15 && t % 0.07 < m.dt) m.fx("dust", [b.at[0] - d * 6, m.world.ground, 0], 0.25)
    return { yaw: face(d, 0.15), pose: with_(POSES.lie, { slide: 1, neck: 0.5 }), wings: 0.6, tense: 0.8, vx: 0, gaze: tip(m, 50, 5) }
  })
  yield* hold(m, 0.9, { yaw: face(d, 0.9), gaze: you(m), wings: 0.5 })
}
function* flap(m: Mind): Act {
  yield* hold(m, 1.7, (t) => ({ yaw: face(dirOf(m), 0.8), wings: 0.6 + 0.4 * Math.sin(t * 17), pose: with_(POSES.stand, { hips: 1.06, chest: 1.08, neck: 0.4 }), gaze: add(m.body.head, [0, 60, 20]), jaw: 0.6 * Math.max(0, Math.sin(t * 9)), tense: 0.9 }))
}
function* munch(m: Mind): Act {
  const b = m.body
  const yaw = face(dirOf(m), 0.8)
  yield* hold(m, 0.6, { pose: POSES.sit, yaw })
  yield* hold(m, m.dice.range(3, 5.5), (t) => {
    const lift = smooth(Math.sin(t * 1.6) + 0.6)
    b.paw(0, add(b.nose, [dirOf(m) * 0.6, lerp(-7, -1, lift), 1.6]), 1)
    b.paw(1, add(b.nose, [dirOf(m) * 1.2, lerp(-7.4, -1.6, lift), -1.2]), 1)
    return { pose: with_(POSES.sit, { chest: 0.95 }), yaw, jaw: lift > 0.5 ? 0.2 + 0.2 * Math.sin(t * 15) : 0.08 * Math.sin(t * 12), lids: 0.75, tilt: 0.12 * Math.sin(t * 2), tense: 0.3 }
  })
}
function* tumble(m: Mind): Act {
  const b = m.body
  yield* hold(m, 0.4, { pose: POSES.lie })
  yield* hold(m, 1.7, (_, k) => ({ pose: with_(POSES.back, { roll: smooth(k) * TAU }), tense: 0.7, yaw: b.yaw }))
  yield* hold(m, 1, { pose: POSES.sit, gaze: you(m), tilt: 0.3 })
}
function* binky(m: Mind): Act {
  const b = m.body
  for (let i = 0; i < 2; i++) {
    const d = b.at[0] + 24 > b.span[1] ? -1 : b.at[0] - 24 < b.span[0] ? 1 : dirOf(m)
    yield* leap(m, [b.at[0] + d * 14, b.at[1], 0], 17, { pose: with_(POSES.stand, { bend: i ? 0.7 : -0.7, roll: i ? 0.5 : -0.5 }), ears: -0.5 })
  }
}
function* periscopeBunny(m: Mind): Act {
  yield* hold(m, 2.2, (t) => ({ pose: POSES.rear, yaw: face(dirOf(m), 0.7), ears: 1, gaze: Math.sin(t * 1.8) > 0 ? you(m) : tip(m, 60, 16), tilt: 0.05 * Math.sin(t * 24), tense: 0.8 }))
}

export const SIGNATURE: Record<string, readonly Trick[]> = {
  lizard: [pushups, dash, flick],
  owl: [bob, fly],
  wolf: [howl],
  fox: [mousing],
  cat: [knead, (m) => hop(m, 16, { puff: 1, ears: -0.8, tail: { lift: 1 } })],
  trex: [roar],
  dragon: [fire, fly],
  snake: [periscope, flick],
  spider: [semaphore, abseil],
  frog: [croak, (m) => hop(m, 22)],
  octopus: [blush, ink, feel],
  axolotl: [float, bubbles],
  penguin: [flap, slide],
  panda: [tumble, munch],
  bunny: [binky, periscopeBunny],
}

/** Left alone, everyone does what they are known for from time to time. */
const own: Behaviour = {
  name: "own",
  keep: 0.8,
  score: (m) => (m.world.agent === "none" ? 0 : 0.2 + 0.4 * m.arousal * m.energy),
  cool: 13,
  *run(m) {
    yield* m.dice.pick(SIGNATURE[m.id])(m)
  },
}

export const BEHAVIOURS: readonly Behaviour[] = [...everyone, own]
