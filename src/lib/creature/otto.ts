/**
 * What the animals do because they live in Otto: they work where Otto works, take
 * the news about tests and saved files personally, and get around a window with
 * more in it than one chat. Same rules as everywhere else in here: a behaviour
 * only says what it wants, and the body has to do it.
 */
import { BEHAVIOURS, type Behaviour, can, dirOf, everyone, face, FURRY, go, hold, hop, launch, leap, PAWS, SIGNATURE, travel, type Trick, until, UPRIGHT, with_, you } from "./behaviours"
import { BASE, FLOOR, lob, type Surface } from "./land"
import { add, clamp, drift, lerp, smooth, TAU, type V3 } from "./math"
import { behind, cross, walled } from "./breach"
import type { Act, Mind, Task, Want } from "./mind"
import type { Order } from "./orders"
import { POSES } from "./poses"

const named = (name: string) => everyone.find((b) => b.name === name)!

// ------------------------------------------------------------------ getting there

export interface Place {
  on: Surface
  x: number
}

/** The best spot to stand for having something in front of its nose. */
export function placeNear(m: Mind, at: V3): Place | null {
  const { land } = m.world
  if (!land) return null
  let best: Place | null = null
  let top = 90
  for (const s of land.surfaces) {
    if (s.id === BASE || s.x1 - s.x0 < m.body.size.half) continue
    const edge = Math.min((s.x1 - s.x0) / 2, m.body.size.half * 0.6)
    const x = clamp(at[0], s.x0 + edge, s.x1 - edge)
    // Standing a little low is better than standing in the way.
    const dy = s.y - at[1]
    const far = Math.abs(x - at[0]) * 0.6 + (dy > 3 ? dy * 1.8 : -dy)
    if (far < top) [best, top] = [{ on: s, x }, far]
  }
  return best
}

/** Walks if it can, jumps if it must, and takes the balloon when neither will do. */
export function* reach(m: Mind, to: Place, pace: 0 | 1 | 2 = 1, fly = true): Act {
  const b = m.body
  const spot: V3 = [to.x, to.on.y + m.rest, 0]
  // A divider in between takes some work, which is not worth it for a quick look.
  if (walled(m, spot)) {
    if (!fly) return
    // The steps on the way there are not errands of their own.
    const mine = m.errand ? null : (m.errand = { on: to.on.id, x: to.x, until: m.t + 45 })
    const ok = yield* cross(m, spot)
    if (mine) m.errand = null
    if (!ok) return
  }
  if (m.on?.id === to.on.id) return yield* go(m, to.x, pace, { ears: 0.7 })
  const p = m.powers
  const shot = lob(b.at, spot, 6, p.g)
  if (can(p, shot.v)) {
    const dir = spot[0] >= b.at[0] ? 1 : -1
    yield* hold(m, 0.3, { yaw: face(dir, 0.2), pose: POSES.crouch, gaze: spot, ears: 0.9, tense: 1 })
    launch(m, lob(b.at, spot, 6, p.g).v, to.on)
    yield* until(m, () => b.state !== "leap", 3, { yaw: face(dir, 0.2), gaze: spot, tense: 1, ears: -0.4 })
    return yield* hold(m, 0.12, { pose: with_(POSES.crouch, { hips: 0.8, chest: 0.7 }), tense: 1 })
  }
  if (fly) yield* travel(m, spot, to.on)
}

// ---------------------------------------------------------------- working with Otto

/** Both front feet on the keys. */
function* type(m: Mind, s: number, at?: V3 | null): Act {
  const b = m.body
  const d = at && Math.abs(at[0] - b.at[0]) > 6 ? Math.sign(at[0] - b.at[0]) : dirOf(m)
  yield* hold(m, s, (t) => {
    // Bursts, with a pause to think in between.
    const busy = drift(t * 0.9, 5) > -0.35
    for (const i of [0, 1] as const) {
      const up = busy ? Math.max(0, Math.sin(t * 21 + i * Math.PI)) : 0
      b.paw(i, [b.nose[0] + d * (1 + i), m.world.ground + 0.9 + up * 2.3, i ? -2 : 2.6], 1)
      if (up > 0.02 && up < 0.16 && m.dice.chance(0.35)) m.fx("print", [b.nose[0] + d * (1 + i), m.world.ground, 0], 0.7)
    }
    return {
      pose: with_(PAWS.includes(m.id) ? POSES.sit : POSES.stand, { chest: 0.8 }),
      yaw: face(d, 0.5),
      gaze: busy ? [b.nose[0] + d * 4, m.world.ground - 3, 6] : you(m),
      tilt: busy ? 0.05 * Math.sin(t * 5) : 0.3,
      ears: 0.7,
      tense: 0.9,
      tail: { wag: 0.25, hz: 1.8, lift: 0.3 },
    }
  })
  for (const i of [0, 1] as const) b.paw(i, null)
}

const JOBS: Record<Exclude<Task["kind"], "think">, (m: Mind, t: Task) => Act> = {
  *edit(m, t) {
    yield* type(m, m.dice.range(1.6, 3.4), t.at)
    if (m.dice.chance(0.35)) yield* hold(m, 0.8, { gaze: t.at ?? you(m), tilt: m.dice.range(-0.4, 0.4), ears: 0.9 })
  },
  *read(m) {
    // Reads the same line that Otto reads.
    const b = m.body
    const id = m.on?.id
    const [lo, hi] = b.span
    const dir = b.at[0] < (lo + hi) / 2 ? 1 : -1
    yield* go(m, b.at[0] + dir * m.dice.range(18, 52), 0, (t) => {
      if (id !== undefined && id !== FLOOR) m.world.read?.(id, b.nose[0])
      return { gaze: [b.nose[0] + dir * 5, m.world.ground, 5], pose: with_(POSES.stand, { chest: 0.72, neck: -0.4 }), lids: 0.85, ears: 0.6, tilt: 0.06 * Math.sin(t * 3) }
    })
    yield* hold(m, m.dice.range(0.4, 1), { gaze: m.dice.chance(0.4) ? you(m) : [b.nose[0] + dir * 8, m.world.ground, 5], ears: 0.8, tilt: 0.2 })
  },
  *search(m) {
    // Nose down, there and back, and then a look around from as high as it gets.
    const b = m.body
    for (let i = 0; i < 2; i++) {
      const [lo, hi] = b.span
      const far = m.dice.range(16, 44)
      const dir = b.at[0] + far > hi ? -1 : b.at[0] - far < lo ? 1 : i ? -dirOf(m) : dirOf(m)
      yield* go(m, b.at[0] + dir * far, 1, (t) => ({
        headTo: UPRIGHT.includes(m.id) ? null : [b.at[0] + dir * b.size.half, m.world.ground + 1.8 + Math.abs(Math.sin(t * 10)), 3 * Math.sin(t * 3)],
        ears: 0.8,
        tail: { lift: 0.6, wag: 0.4, hz: 2 },
      }))
    }
    yield* hold(m, 1.3, (t) => ({ pose: UPRIGHT.includes(m.id) ? POSES.stand : POSES.rear, gaze: add(b.head, [Math.sin(t * 3) * 90, 6, 40]), ears: 1, tense: 0.8 }))
  },
  *shell(m, t) {
    // Sits down in front of it and waits for something to come out.
    const b = m.body
    const d = t.at ? Math.sign(t.at[0] - b.at[0]) || 1 : dirOf(m)
    const s = m.dice.range(2, 4)
    yield* hold(m, s, (u) => ({
      pose: PAWS.includes(m.id) ? POSES.sit : POSES.stand,
      yaw: face(d, 0.6),
      gaze: add(t.at ?? b.at, [Math.sin(u * 2.6) * 20, -14 - 5 * Math.abs(Math.sin(u * 1.1)), 8]),
      ears: 0.9,
      tense: 0.6,
      tail: { wag: 0.5, hz: 1.2 + u / s, side: 0.4 },
    }))
  },
  *web(m) {
    // Listens to what is out there.
    const b = m.body
    const yaw = face(dirOf(m), 0.7)
    yield* hold(m, m.dice.range(1.8, 3), (t) => {
      if (t % 0.8 < m.dt) m.fx("ring", add(b.head, [0, 3, 0]), 0.7)
      return { pose: UPRIGHT.includes(m.id) ? with_(POSES.stand, { neck: 0.3 }) : POSES.rear, yaw, gaze: add(b.head, [Math.sin(t * 1.5) * 50, 80, 20]), ears: 1, tilt: 0.2 * Math.sin(t * 1.5), tense: 0.7 }
    })
  },
}

// ------------------------------------------------------------------ on request

const ORDERS: Record<Order["kind"], (m: Mind, o: Order) => Act> = {
  *flip(m) {
    const b = m.body
    if (!b.flips) {
      yield* hop(m, 11, { ears: 1 })
      const from = b.yaw
      return yield* hold(m, 0.8, (_, k) => ({ yaw: from + TAU * k * dirOf(m), tense: 1 }))
    }
    const p = m.powers
    const dir = b.at[0] + 14 > b.span[1] ? -1 : b.at[0] - 14 < b.span[0] ? 1 : dirOf(m)
    yield* hold(m, 0.35, (t) => ({ yaw: face(dir, 0.18), pose: with_(POSES.crouch, { bend: Math.sin(t * 22) * 0.12 }), tense: 1, ears: 0.8 }))
    const shot = lob(b.at, [b.at[0] + dir * 9, b.at[1], 0], Math.min(p.top, 52), p.g)
    // Knows roughly how. The rest is luck.
    launch(m, shot.v, m.on, { n: m.dice.chance(0.7) ? 1 : -1, air: shot.air, miss: (m.dice.next() - 0.5) * 0.16 })
    yield* until(m, () => b.state !== "leap", 2.5, { yaw: b.yaw, tense: 1, wings: -1, ears: -0.4 })
    yield* hold(m, 0.9, { gaze: you(m), ears: 1, yaw: face(dirOf(m), 0.8), pose: with_(POSES.stand, { chest: 1.1 }), tail: { lift: 1, wag: 0.7, hz: 2.4 } })
  },
  *hop(m) {
    yield* hop(m, 12, { ears: 1, gaze: you(m) })
  },
  *groom(m) {
    yield* named(PAWS.includes(m.id) && m.id !== "dragon" ? "groom" : "shake").run(m)
  },
  *sleep(m) {
    m.quiet = 99
    m.interest = 0
    yield* named("sleep").run(m)
  },
  *wake(m) {
    m.energy = Math.max(m.energy, 0.7)
    yield* named("stretch").run(m)
  },
  *cheer(m) {
    yield* named("celebrate").run(m)
  },
  *fright(m) {
    m.body.push([-dirOf(m) * 40, 60, 0])
    yield* hold(m, 1.2, { gaze: m.world.cursor ?? you(m), puff: 1, ears: -1, tense: 1, pose: POSES.cower })
  },
  *curious(m, o) {
    yield* hold(m, o.s ?? 1.8, (t) => ({ gaze: m.world.cursor ?? you(m), tilt: 0.55 * Math.sign(Math.sin(t * 2.6)), ears: 1, yaw: face(dirOf(m), 0.8) }))
  },
  *yawn(m) {
    yield* named("yawn").run(m)
  },
  *proud(m, o) {
    yield* hold(m, o.s ?? 1.8, (t) => ({ gaze: you(m), yaw: face(dirOf(m), 0.85), pose: with_(POSES.stand, { chest: 1.14, neck: 0.28 }), lids: 0.6, puff: 0.5, tail: { lift: 1, wag: 0.4, hz: 1.4 }, tilt: 0.1 * Math.sin(t * 3) }))
  },
  *type(m, o) {
    yield* type(m, o.s ?? 3)
  },
  *own(m) {
    yield* m.dice.pick(SIGNATURE[m.id])(m)
  },
  *travel(m) {
    yield* wanderFar(m)
  },
  *breach(m) {
    const to = behind(m)
    if (to) {
      if (yield* cross(m, to)) m.visit = m.t + m.dice.range(10, 20)
    } else yield* ORDERS.own(m, { kind: "own" })
  },
  *read(m) {
    yield* named(m.perched ? "inspect" : "explore").run(m)
  },
}

/** Somewhere else entirely, by air. */
function* wanderFar(m: Mind): Act {
  const { land } = m.world
  const b = m.body
  const far = (land?.surfaces ?? []).filter((s) => {
    if (s.id === BASE || s.id === m.on?.id || s.x1 - s.x0 < b.size.half * 1.6) return false
    return Math.hypot((s.x0 + s.x1) / 2 - b.at[0], s.y - b.at[1]) > 90
  })
  if (!far.length) return yield* ORDERS.hop(m, { kind: "hop" })
  // Whichever it has not seen for the longest, out of a few that caught its eye.
  let on = m.dice.pick(far)
  for (let i = 0; i < 4; i++) {
    const s = m.dice.pick(far)
    if ((m.been.get(s.id) ?? -1e3) < (m.been.get(on.id) ?? -1e3)) on = s
  }
  const x = m.dice.range(lerp(on.x0, on.x1, 0.2), lerp(on.x0, on.x1, 0.8))
  yield* travel(m, [x, on.y + m.rest, 0], on)
}

// ------------------------------------------------------------------ the behaviours

const OTTO: Behaviour[] = [
  {
    name: "assist",
    prio: 1,
    keep: 0.6,
    // Otto is at work over there. That needs supervision.
    score: (m) => {
      const { agent, task } = m.world
      return agent === "busy" && !m.mote && task && task.kind !== "think" ? 1.05 : 0
    },
    *run(m) {
      const b = m.body
      let flew = -99
      while (m.world.agent === "busy") {
        const t = m.world.task
        if (!t || t.kind === "think") return
        const spot = t.at && placeNear(m, t.at)
        if (spot && (spot.on.id !== m.on?.id || Math.abs(spot.x - b.at[0]) > 34)) {
          // Tools change quickly. It does not take off again for every one of them.
          const rested = m.t - flew > 9
          yield* reach(m, spot, 1, rested)
          if (rested) flew = m.t
        }
        const now = m.world.task
        if (now && now.kind !== "think") yield* JOBS[now.kind](m, now)
        yield* hold(m, m.dice.range(0.15, 0.5), { ears: 0.6, gaze: now?.at ?? null })
      }
    },
  },
  {
    name: "triumph",
    prio: 1,
    keep: 1.35,
    // Tests pass.
    *run(m) {
      const b = m.body
      m.fx("burst", add(b.at, [0, 8, 0]), 1.1)
      yield* hop(m, 14, { gaze: you(m), ears: 1, jaw: 0.4 })
      if (b.flips && m.dice.chance(0.5 * m.temper.lively)) yield* ORDERS.flip(m, { kind: "flip" })
      else {
        const from = b.yaw
        yield* hold(m, 0.7, (_, k) => ({ yaw: from + TAU * k * dirOf(m), tense: 1, tail: { lift: 1, wag: 0.8, hz: 3 } }))
      }
      yield* hold(m, 1.1, (t) => ({ gaze: you(m), yaw: face(dirOf(m), 0.9), pose: with_(POSES.stand, { chest: 1.12, neck: 0.25 }), wings: 0.5 + 0.5 * Math.sin(t * 12), puff: 0.5, ears: 1, jaw: 0.25, tail: { lift: 1, wag: 1, hz: 3 } }))
    },
  },
  {
    name: "ohno",
    prio: 1,
    keep: 1.35,
    // Something failed. It hides its face, peeks, and pulls itself together.
    *run(m) {
      const b = m.body
      const at = m.world.task?.at ?? null
      const d = at ? Math.sign(at[0] - b.at[0]) || dirOf(m) : dirOf(m)
      b.push([-d * 30, 42, 0])
      yield* hold(m, 0.45, { yaw: face(d, 0.4), gaze: at ?? you(m), ears: -1, puff: 0.9, tense: 1, pose: POSES.cower })
      const hides = PAWS.includes(m.id)
      yield* hold(m, 1.5, (_, k) => {
        const peek = k > 0.6
        if (hides) for (const i of [0, 1] as const) b.paw(i, add(b.head, [d * 2.4, peek && !i ? -2.4 : 0.6, i ? -2 : 3]), 1.1)
        return { pose: hides ? with_(POSES.sit, { chest: 0.8 }) : POSES.cower, yaw: face(d, 0.7), lids: peek ? 0.7 : 0, ears: -0.9, tilt: peek ? 0.3 : 0, gaze: at ?? you(m), wings: hides ? 0 : 0.6, tense: 0.5 }
      })
      for (const i of [0, 1] as const) b.paw(i, null)
      if (m.id !== "snake") yield* named("shake").run(m)
      // Again, then.
      yield* hold(m, 1, { pose: with_(POSES.stand, { chest: 1.08, neck: 0.1 }), yaw: face(d, 0.35), gaze: at ?? add(b.nose, [d * 40, 0, 6]), ears: 0.9, lids: 0.8, tense: 1, puff: 0.3 })
    },
  },
  {
    name: "stamp",
    prio: 1,
    keep: 1.35,
    // A file was saved: signed and sealed.
    *run(m) {
      const b = m.body
      const d = dirOf(m)
      const at: V3 = [b.nose[0] + d * 1.5, m.world.ground, 3]
      yield* hold(m, 0.32, (_, k) => {
        b.paw(0, add(at, [0, lerp(2, 9, smooth(k)), 0]), 1.2)
        return { gaze: at, ears: 0.8, tense: 0.9, pose: with_(POSES.stand, { chest: 1.05 }) }
      })
      yield* hold(m, 0.12, (_, k) => {
        b.paw(0, add(at, [0, lerp(9, 0.8, k * k), 0]), 1.5)
        return { gaze: at, tense: 1, pose: with_(POSES.stand, { chest: 0.82 }) }
      })
      m.fx("print", at, 1)
      m.fx("ring", at, 0.45)
      m.fx("dust", at, 0.35)
      b.paw(0, null)
      yield* hold(m, 0.9, { gaze: you(m), ears: 0.9, tilt: 0.25, lids: 0.75, tail: { lift: 0.8, wag: 0.5, hz: 1.8 } })
    },
  },
  {
    name: "orders",
    prio: 1,
    keep: 1.35,
    // A rough landing may come in between, but it does not forget.
    score: (m) => (m.orders.length ? 2 : 0),
    *run(m) {
      for (let o = m.orders.shift(); o; o = m.orders.shift()) {
        yield* ORDERS[o.kind](m, o)
        yield* hold(m, 0.25, { ears: 0.6 })
      }
    },
  },
  {
    name: "go home",
    keep: 1.3,
    cool: 3,
    // Missed the box and landed at the bottom of the window.
    score: (m) => (m.stranded && m.t > m.visit && m.act?.name !== "sleep" ? 0.75 + clamp(m.perchedFor / 8) * 0.5 : 0),
    *run(m) {
      yield* hold(m, m.dice.range(0.8, 1.8), (t) => ({ gaze: t < 0.7 ? you(m) : add(m.body.head, [Math.sin(t * 2) * 50, 60, 20]), tilt: 0.3, ears: 0.8 }))
      const { land } = m.world
      const floor = land?.surfaces.find((s) => s.id === FLOOR)
      if (!floor) return
      const half = m.body.size.half
      yield* reach(m, { on: floor, x: clamp(m.body.at[0], floor.x0 + half + 6, floor.x1 - half - 6) })
    },
  },
  {
    name: "roam",
    keep: 0.97,
    cool: 50,
    // There is a whole window out there.
    score: (m) => {
      const { land, agent } = m.world
      if (!land || agent !== "idle" || m.quiet < 6 || m.fear > 0.1) return 0
      return m.curiosity * m.temper.nosy * m.energy * 0.85
    },
    *run(m) {
      m.curiosity *= 0.5
      yield* wanderFar(m)
      if (m.perched) m.later(0.2, () => m.start("inspect"))
    },
  },
  {
    name: "carry on",
    prio: 1,
    keep: 0.8,
    cool: 0.4,
    // The way through the wall ended in a fall. It still knows where it was going.
    score: (m) => (m.errand && m.t < m.errand.until ? 1.02 : 0),
    *run(m) {
      const e = m.errand
      const on = e && m.world.land?.surfaces.find((s) => s.id === e.on)
      m.errand = null
      if (on) yield* reach(m, { on, x: clamp(e.x, on.x0, on.x1) })
    },
  },
  {
    name: "next door",
    keep: 0.97,
    cool: 80,
    // What is behind that wall?
    score: (m) => {
      const { land, agent } = m.world
      if (!land?.slabs?.length || agent !== "idle" || m.quiet < 8 || m.fear > 0.1) return 0
      return (m.curiosity * m.temper.nosy * 0.5 + m.play * m.temper.playful * 0.4) * m.energy
    },
    *run(m) {
      const to = behind(m)
      if (!to) return
      m.curiosity *= 0.5
      if (!(yield* cross(m, to))) return
      m.visit = m.t + m.dice.range(10, 20)
      yield* hold(m, 1.2, (t) => ({ gaze: t < 0.5 ? you(m) : add(m.body.head, [dirOf(m) * 60, 30, 20]), ears: 1, tilt: 0.3 }))
    },
  },
  {
    name: "doze off",
    keep: 0.5,
    cool: 90,
    // Nods, catches itself, and pretends that nothing happened.
    score: (m) => (1 - m.energy) * 0.6 * (1 - m.arousal) * (m.quiet > 12 ? 1 : 0),
    *run(m) {
      const pose = UPRIGHT.includes(m.id) ? POSES.stand : POSES.sit
      for (let i = 0; i < 2; i++) {
        yield* hold(m, 2.2, (_, k) => ({ pose: with_(pose, { neck: -0.7 * smooth(k), roll: 0.12 * k }), lids: 1 - k * 0.95, gaze: null, tense: 0.15, ears: -0.3 * k, tilt: 0.3 * k }))
        yield* hold(m, 0.5, { pose, lids: 1, ears: 1, tense: 1, gaze: you(m) })
      }
      m.energy = clamp(m.energy + 0.06)
    },
  },
  {
    name: "chase light",
    keep: 0.55,
    cool: 45,
    only: [...FURRY, "lizard", "frog"],
    // A reflection only it can see.
    score: (m) => m.play * 0.5 * m.temper.playful * m.energy * (m.world.agent === "idle" ? 1 : 0),
    *run(m) {
      const b = m.body
      let spot: V3 = [b.nose[0] + dirOf(m) * 14, m.world.ground + 1, 4]
      for (let i = 0; i < 4; i++) {
        const [lo, hi] = b.span
        const next: V3 = [clamp(spot[0] + m.dice.range(18, 44) * (m.dice.chance(0.5) ? 1 : -1), lo, hi), m.world.ground + 1, 4]
        const was = spot
        yield* hold(m, 0.35, (t, k) => {
          spot = [lerp(was[0], next[0], smooth(k)), next[1], next[2]]
          if (t % 0.05 < m.dt) m.fx("spark", spot, 0.8)
          return { gaze: spot, ears: 1, tense: 1, pose: POSES.crouch }
        })
        spot = next
        yield* leap(m, [spot[0], b.at[1], 0], 7, { gaze: spot })
        m.fx("spark", spot, 1)
      }
      yield* hold(m, 1, { gaze: [b.nose[0], m.world.ground, 4], tilt: 0.45, ears: 0.8 })
      m.play *= 0.5
    },
  },
]

// ------------------------------------------------------------- more of what they are known for

function* dig(m: Mind): Act {
  const b = m.body
  const d = dirOf(m)
  yield* hold(m, m.dice.range(1.4, 2.4), (t) => {
    for (const i of [0, 1] as const) {
      const w = t * 17 + i * Math.PI
      b.paw(i, [b.nose[0] + d * (1 - Math.cos(w) * 2.4), m.world.ground + 0.8 + Math.max(0, Math.sin(w)) * 2, i ? -2 : 2.4], 1.2)
    }
    if (t % 0.11 < m.dt) m.fx("dust", [b.nose[0] - d * 4, m.world.ground, 0], 0.45)
    return { headTo: [b.at[0] + d * b.size.half, m.world.ground + 2.4, 1], pose: with_(POSES.bow, { chest: 0.45 }), tense: 1, ears: 0.4, tail: { lift: 0.9, wag: 0.7, hz: 3 } }
  })
  for (const i of [0, 1] as const) b.paw(i, null)
  yield* hold(m, 0.9, { gaze: [b.nose[0], m.world.ground, 4], tilt: 0.5, ears: 1 })
}
function* tiptoe(m: Mind): Act {
  const b = m.body
  for (let i = 0; i < 4; i++) {
    const [lo, hi] = b.span
    const dir = b.at[0] + 18 > hi ? -1 : b.at[0] - 18 < lo ? 1 : dirOf(m)
    yield* go(m, b.at[0] + dir * m.dice.range(8, 16), 0, { pose: with_(POSES.crouch, { hips: 0.75, chest: 0.6 }), ears: 0.9, tense: 0.9 })
    yield* hold(m, m.dice.range(0.3, 0.7), { pose: POSES.crouch, gaze: m.dice.chance(0.5) ? you(m) : null, ears: 1, tense: 1 })
  }
}
function* loaf(m: Mind): Act {
  yield* hold(m, m.dice.range(5, 9), (t) => ({ pose: with_(POSES.lie, { foreF: 0.05, hindF: 0.2, arch: 0.18 }), yaw: face(dirOf(m), 0.6), lids: 0.25 + 0.2 * drift(t * 0.4, 3), gaze: null, tense: 0.1, ears: 0.1, tail: { side: 1, wag: 0.05, hz: 0.4 } }))
}
function* tinyArms(m: Mind): Act {
  const b = m.body
  const d = dirOf(m)
  const goal = (t: number): V3 => add(b.nose, [d * 5, 5 + Math.sin(t * 2), 3])
  // So close.
  yield* hold(m, 2.2, (t) => {
    for (const i of [0, 1] as const) b.paw(i, add(goal(t), [0, Math.sin(t * 26 + i * 2) * 1.5, 0]), 1.3)
    return { gaze: goal(t), pose: with_(POSES.stand, { chest: 1.12, neck: 0.2 }), jaw: 0.2, tense: 1, ears: 0.5 }
  })
  for (const i of [0, 1] as const) b.paw(i, null)
  yield* hold(m, 1.1, { gaze: [b.nose[0], m.world.ground, 6], pose: with_(POSES.stand, { chest: 0.75, neck: -0.4 }), lids: 0.55, tense: 0.2 })
}
function* stomp(m: Mind): Act {
  const b = m.body
  for (let i = 0; i < 3; i++) {
    yield* hop(m, 4, { tense: 1, ears: 0.3 })
    m.fx("dust", [b.at[0], m.world.ground, 0], 1)
    m.fx("ring", [b.at[0], m.world.ground, 0], 0.8)
  }
  yield* hold(m, 0.8, { gaze: you(m), jaw: 0.4, puff: 0.6 })
}
function* smokeRings(m: Mind): Act {
  const b = m.body
  for (let i = 0; i < 3; i++) {
    yield* hold(m, 0.7, (t, k) => {
      if (k > 0.45 && k < 0.45 + m.dt / 0.7) m.fx("ring", b.nose, 0.4 + i * 0.12)
      if (t % 0.14 < m.dt) m.fx("smoke", b.nose, 0.5)
      return { yaw: face(dirOf(m), 0.7), pose: POSES.sit, jaw: k > 0.4 ? 0.3 : 0.05, gaze: add(b.nose, [dirOf(m) * 20, 24, 10]), lids: 0.6, puff: 1 - k }
    })
  }
}
function* sway(m: Mind): Act {
  // Somebody somewhere is playing the flute.
  yield* hold(m, 3.6, (t) => ({ yaw: face(dirOf(m), 0.8) + Math.sin(t * 2.2) * 0.35, pose: with_(POSES.rear, { bend: Math.sin(t * 2.2) * 0.4 }), gaze: you(m), tilt: Math.sin(t * 2.2 + 0.6) * 0.4, lids: 0.7, tongue: Math.max(0, Math.sin(t * 9)) * (Math.sin(t) > 0.4 ? 0.8 : 0) }))
}
function* preen(m: Mind): Act {
  const b = m.body
  const d = dirOf(m)
  yield* hold(m, 2.4, (t) => ({ headTo: add(b.at, [-d * 2, 1 + Math.sin(t * 12) * 0.9, 5]), wings: 0.35, puff: 0.6, lids: 0.3, tilt: 0.4, yaw: face(d, 0.9), tense: 0.3 }))
  yield* named("shake").run(m)
}
function* allAround(m: Mind): Act {
  // An owl can look over its own back, and wants you to know it.
  const b = m.body
  const d = dirOf(m)
  yield* hold(m, 2.6, (_, k) => {
    const a = face(d, 0.4) + d * smooth(k < 0.5 ? k * 2 : 2 - k * 2) * 2.9
    return { yaw: face(d, 0.4), gaze: add(b.head, [Math.cos(a) * 60, 2, Math.sin(a) * 60]), tense: 0.7 }
  })
  yield* hold(m, 0.8, { gaze: you(m), lids: 0.5, tilt: 0.3 })
}
function* sunbathe(m: Mind): Act {
  yield* hold(m, m.dice.range(4, 7), (t) => ({ pose: with_(POSES.lie, { hindR: 0.35, foreR: 0.25 }), yaw: face(dirOf(m), 0.5), gaze: add(m.body.head, [dirOf(m) * 20, 60, 10]), lids: 0.12, puff: 0.2 + 0.2 * Math.sin(t), tense: 0.1, tail: { wag: 0.1, hz: 0.3 } }))
}
function* drum(m: Mind): Act {
  const b = m.body
  const d = dirOf(m)
  yield* hold(m, 2, (t) => {
    for (const i of [0, 1] as const) {
      const w = Math.sin(t * 15 + i * Math.PI)
      b.paw(i, [b.nose[0] + d * 2, m.world.ground + 0.8 + Math.max(0, w) * 3.4, i ? -3 : 3.4], 1.2)
      if (w > 0 && w < 0.13) m.fx("print", [b.nose[0] + d * 2, m.world.ground, 0], 0.5)
    }
    return { gaze: you(m), yaw: face(d, 0.7), tense: 1, pose: with_(POSES.stand, { chest: 0.95 + 0.06 * Math.sin(t * 15) }) }
  })
  for (const i of [0, 1] as const) b.paw(i, null)
}
function* flySnack(m: Mind): Act {
  const b = m.body
  const d = dirOf(m)
  const fly = (t: number): V3 => add(b.nose, [d * (15 + 4 * Math.sin(t * 5)), 9 + 3 * Math.sin(t * 7.3), 4])
  yield* hold(m, 1.6, (t) => {
    if (t % 0.06 < m.dt) m.fx("spark", fly(t), 0.6)
    return { gaze: fly(t), ears: 0.5, tense: 0.9, yaw: face(d, 0.35), pose: POSES.crouch }
  })
  const at = fly(1.6)
  yield* hold(m, 0.13, { gaze: at, tongue: 1, tongueTo: at, jaw: 1, tense: 1 })
  m.fx("burst", at, 0.3)
  yield* hold(m, 0.9, (t, k) => ({ tongue: Math.max(0, 1 - k * 4), jaw: k > 0.3 ? 0.12 * Math.abs(Math.sin(t * 16)) : 0.3, lids: k > 0.35 && k < 0.6 ? 0 : 0.8, puff: k > 0.5 ? 0.5 : 0, gaze: you(m) }))
}
function* juggle(m: Mind): Act {
  const b = m.body
  yield* hold(m, 3.4, (t) => {
    const ball = (i: number): V3 => {
      const a = t * 4.6 + (i * TAU) / 3
      return add(b.head, [Math.cos(a) * 12, 7 + Math.max(0, Math.sin(a)) * 15, 5])
    }
    if (t % 0.045 < m.dt) for (const i of [0, 1, 2]) m.fx("spark", ball(i), 1)
    b.paw(0, add(b.head, [10, 3 + 3 * Math.sin(t * 9), 6]), 1)
    b.paw(1, add(b.head, [-10, 3 - 3 * Math.sin(t * 9), 6]), 1)
    return { gaze: ball(0), yaw: face(dirOf(m), 1), tense: 0.7, puff: 0.3 }
  })
  for (const i of [0, 1] as const) b.paw(i, null)
}
function* wave(m: Mind): Act {
  const b = m.body
  const d = dirOf(m)
  yield* hold(m, 1.9, (t) => {
    b.paw(0, add(b.head, [d * 5, 1 + Math.sin(t * 11) * 2.4, 5]), 1)
    return { gaze: you(m), yaw: face(d, 0.95), jaw: 0.25, tilt: 0.25 * Math.sin(t * 5.5), puff: 0.4 + 0.3 * Math.sin(t * 5.5), tail: { wag: 0.6, hz: 1.6 } }
  })
  b.paw(0, null)
}
function* pebble(m: Mind): Act {
  // It found a very good pebble, and it is for you.
  const b = m.body
  const c = m.world.cursor
  const to = c ? c[0] - Math.sign(c[0] - b.at[0]) * (b.size.half + 6) : b.at[0] + dirOf(m) * 30
  const shine = (t: number) => t % 0.12 < m.dt && m.fx("spark", add(b.nose, [dirOf(m), -0.6, 1]), 1)
  yield* hold(m, 0.6, { headTo: [b.at[0] + dirOf(m) * b.size.half, m.world.ground + 1.5, 2], jaw: 0.3 })
  yield* go(m, to, 0, (t): Want => (shine(t), { gaze: m.world.cursor ?? you(m), wings: 0.4, jaw: 0.15 }))
  yield* hold(m, 0.9, (t) => (shine(t), { pose: with_(POSES.stand, { chest: 0.7, neck: -0.5 }), gaze: [b.nose[0], m.world.ground, 4], jaw: 0.2 }))
  m.fx("ring", [b.nose[0], m.world.ground, 0], 0.4)
  yield* hold(m, 1.4, (t) => ({ gaze: you(m), wings: 0.5 + 0.4 * Math.sin(t * 14), tilt: 0.3, yaw: face(dirOf(m), 0.95) }))
}
function* sneeze(m: Mind): Act {
  const b = m.body
  const d = dirOf(m)
  yield* hold(m, 1.1, (_, k) => ({ pose: with_(POSES.sit, { neck: 0.1 + 0.4 * k }), lids: 1 - k * 0.8, jaw: 0.35 * k, tilt: 0.1, ears: -0.3 * k, tense: k }))
  b.push([-d * 34, 30, 0])
  m.fx("dust", b.nose, 0.8)
  yield* hold(m, 0.35, { pose: with_(POSES.sit, { neck: -0.6 }), lids: 0, jaw: 0.6, ears: -1, tense: 1 })
  // Who was that?
  yield* hold(m, 1.4, (t) => ({ pose: POSES.sit, gaze: t < 0.6 ? add(b.head, [-d * 50, 0, 20]) : you(m), ears: 1, tense: 0.8 }))
}
function* thump(m: Mind): Act {
  const b = m.body
  const d = dirOf(m)
  for (let i = 0; i < 3; i++) {
    yield* hold(m, 0.16, (_, k) => {
      b.paw(2, [b.at[0] - d * b.size.half * 0.35, m.world.ground + 1 + 5 * Math.sin(k * Math.PI), 3], 1.4)
      return { ears: 1, tense: 1, pose: with_(POSES.stand, { neck: 0.2 }), gaze: you(m) }
    })
    b.paw(2, null)
    m.fx("dust", [b.at[0] - d * b.size.half * 0.35, m.world.ground, 0], 0.4)
    m.fx("ring", [b.at[0] - d * b.size.half * 0.35, m.world.ground, 0], 0.4)
    yield* hold(m, 0.28, { ears: 1, tense: 1, gaze: you(m), pose: with_(POSES.stand, { neck: 0.2 }) })
  }
}

const MORE: Record<string, readonly Trick[]> = {
  lizard: [sunbathe],
  owl: [preen, allAround],
  wolf: [dig, tiptoe],
  fox: [tiptoe, dig],
  cat: [loaf, tiptoe],
  trex: [tinyArms, stomp],
  dragon: [smokeRings, stomp],
  snake: [sway],
  spider: [drum],
  frog: [flySnack],
  octopus: [juggle],
  axolotl: [wave],
  penguin: [pebble],
  panda: [sneeze],
  bunny: [thump, dig],
}
for (const [id, tricks] of Object.entries(MORE)) SIGNATURE[id] = [...SIGNATURE[id], ...tricks]

export const ALL_BEHAVIOURS: readonly Behaviour[] = [...BEHAVIOURS, ...OTTO]
