/**
 * What goes on inside the animal. It notices things, gets bored of them, has
 * needs that build up, and picks whatever seems best right now. Nothing here is
 * an animation: a behaviour only says what it wants, and the body has to do it.
 */
import { type Body, calm, type Intent } from "./body"
import type { Behaviour } from "./behaviours"
import { Chute } from "./cloth"
import { BASE, FLOOR, type Land, type Powers, type Surface } from "./land"
import { add, clamp, Dice, dist, drift, ease, lerp, mad, smooth, type V3 } from "./math"
import { ALL_BEHAVIOURS } from "./otto"
import type { Order } from "./orders"
import { type Hole, Keeper, openAt, tend } from "./walls"

export type Want = Partial<Omit<Intent, "tail">> & { tail?: Partial<Intent["tail"]> }
export type Act = Generator<Want, void, void>

export interface Temper {
  /** Stands its ground instead of running. */
  bold: number
  lively: number
  playful: number
  cuddly: number
  nosy: number
  /** Share of a good leap it can manage. */
  spring: number
}

/** What Otto is doing at the moment, and where on the page, if it can be seen. */
export interface Task {
  kind: "edit" | "read" | "search" | "shell" | "web" | "think"
  at: V3 | null
}
export type News = "sent" | "done" | "open" | "pass" | "fail" | "saved"

/** How it gets to places that no jump reaches. */
export interface Lift {
  by: "balloon" | "wings" | "thread"
  /** 0…1: how full the balloon is. */
  full: number
  /** The balloon has a ceiling above it and slides aside, -1…1. */
  lean?: number
}

/** What the animal can know about the app. Units are its own; y is up from the bottom of the window. */
export interface World {
  ground: number
  cursor: V3 | null
  /** Where text is being typed right now. */
  caret: V3 | null
  agent: "none" | "idle" | "busy" | "waiting"
  task?: Task | null
  /** Everything else on the page that can be stood on. */
  land?: Land
  /** The word at some place on a surface. Looking at it makes it light up. */
  read?: (id: number, x: number) => string
}

/** What it has learned, for as long as the app is installed. */
export interface Memory {
  /** For each kind of move: how often tried, and how often landed. */
  moves: Record<string, [tries: number, hits: number]>
  /** How well it knows your hand, 0…1. */
  bond: number
}

export type Fx = "spark" | "burst" | "dust" | "print" | "ring" | "fire" | "smoke" | "bubble" | "ink" | "balloon" | Chip
/** What comes off a wall when somebody works on it. */
export type Chip = "glass" | "paper" | "brick" | "ice" | "dirt" | "leaf" | "shaving" | "goo" | "strip"

/** Something small and bright to chase: a message on its way, or just a firefly. */
export interface Mote {
  kind: "message" | "fly"
  p: V3
  v: V3
  age: number
}

const TEMPERS: Record<string, Partial<Temper>> = {
  lizard: { bold: 0.7, lively: 1, playful: 0.9, nosy: 1.3, spring: 0.8 },
  owl: { bold: 0.8, lively: 0.55, playful: 0.6, nosy: 1.2, spring: 0.8 },
  wolf: { bold: 1.2, lively: 0.9, playful: 0.8, cuddly: 0.8 },
  fox: { bold: 0.5, lively: 1.1, playful: 1.2, nosy: 1.2 },
  cat: { bold: 0.7, lively: 0.7, playful: 1.2, cuddly: 1.2, nosy: 0.8, spring: 1.1 },
  trex: { bold: 1.6, lively: 0.9, playful: 0.8, nosy: 0.8, spring: 0.35 },
  dragon: { bold: 1.4, lively: 0.8, playful: 0.9, cuddly: 0.7, spring: 1 },
  snake: { bold: 0.9, lively: 0.6, playful: 0.6, cuddly: 0.7, spring: 0.4 },
  spider: { bold: 0.4, lively: 1.1, playful: 0.9, cuddly: 0.5, nosy: 1.1, spring: 0.9 },
  frog: { bold: 0.5, lively: 0.6, playful: 0.7, cuddly: 0.6, nosy: 0.7, spring: 1.1 },
  octopus: { bold: 0.4, lively: 0.7, playful: 0.9, cuddly: 0.8, nosy: 1.4, spring: 0.8 },
  axolotl: { bold: 0.8, lively: 0.7, playful: 0.8, cuddly: 1.3, nosy: 0.8, spring: 0.6 },
  penguin: { bold: 1, lively: 0.9, playful: 1, nosy: 1, spring: 0.3 },
  panda: { bold: 1.2, lively: 0.4, playful: 0.8, cuddly: 1.3, nosy: 0.6, spring: 0.3 },
  bunny: { bold: 0.3, lively: 1.1, playful: 1, cuddly: 1, nosy: 1, spring: 0.9 },
}
const TEMPER: Temper = { bold: 1, lively: 1, playful: 1, cuddly: 1, nosy: 1, spring: 1 }

export class Mind {
  readonly temper: Temper
  readonly dice: Dice
  world: World = { ground: 0, cursor: null, caret: null, agent: "idle" }
  t = 0
  dt = 1 / 120

  // Needs, all 0…1.
  energy = 0.8
  curiosity = 0.5
  play = 0.4
  affection = 0.4
  itch = 0.2
  fear = 0
  arousal = 0.6

  /** How interesting the cursor is. Wears off when it does nothing new. */
  interest = 0
  /** How fast the cursor moves, and how far it is from the animal's skin. */
  cursorV: V3 = [0, 0, 0]
  near = 999
  /** Your hand on its fur: how much of it there has been, how fast, going which way, and where. */
  readonly rub = { sum: 0, speed: 0, with: 0, turns: 0, at: "back" as "head" | "back" | "rump" }
  private rubDir = 0
  private rubAt = -9
  /** Seconds the cursor has been stroking it, and since it last moved, was typed, or anything happened. */
  stroked = 0
  still = 99
  untyped = 99
  quiet = 0
  /** How brightly the message it carries burns. */
  charge = 0
  carrying = false
  mote: Mote | null = null
  /** A strand of silk it hangs from. */
  thread: V3 | null = null
  /** On its way through the air under its own steam. */
  lift: Lift | null = null
  /** Things it was told to do. */
  orders: Order[] = []

  /** What it is standing on. Without a page there is only the floor. */
  on: Surface | null = null
  /** In a planned leap: the one thing it means to land on. */
  aim: Surface | null = null
  chute: Chute | null = null
  /** Ways through dividers that it has made and that have not closed yet. */
  holes: Hole[] = []
  private readonly keeper = new Keeper()
  /** Went through a wall on purpose, and stays there until then. */
  visit = 0
  /** Where it was going when a wall came in between, and until when it still wants to. */
  errand: { on: number; x: number; until: number } | null = null
  /** At work on a wall: it may stand right at the edge of the box, and is not distracted easily. */
  brink = false
  /** When it was last on something. */
  readonly been = new Map<number, number>()
  memory: Memory = { moves: {}, bond: 0 }
  onLearn: () => void = () => {}
  /** Height of its middle when standing. */
  readonly rest: number
  private lastX = 0
  private bounds: readonly [number, number] = [0, 0]
  private wasOn = -1
  perchedFor = 0

  act: Behaviour | null = null
  private run: Act | null = null
  readonly last = new Map<string, number>()
  private think = 0
  private cues: { at: number; go: () => void }[] = []
  private hand = false
  private wasLeap = false
  private lastCursor: V3 | null = null
  private look: { at: V3 | null; until: number } = { at: null, until: 0 }
  private blink = 2
  private flyAt: number
  pokes = 0
  private readonly mine: readonly Behaviour[]

  fx: (kind: Fx, p: V3, amount?: number, dir?: V3) => void = () => {}
  /** A new hole wants to know what colour the panels around it are. */
  onHole: (h: Hole) => void = () => {}

  constructor(
    readonly id: string,
    readonly body: Body,
    seed = 1,
  ) {
    this.temper = { ...TEMPER, ...TEMPERS[id] }
    this.rest = body.at[1] - body.ground
    this.dice = new Dice(seed)
    this.flyAt = this.dice.range(25, 70)
    this.mine = ALL_BEHAVIOURS.filter((b) => !b.only || b.only.includes(id)).filter((b) => !b.not?.includes(id))
    body.onStep = (p, force) => {
      if (this.charge > 0.25) this.fx("print", [p[0], this.world.ground, 0], this.charge)
      if (force > 0.6 || (id === "trex" && force > 0.3)) this.fx("dust", p, force * 0.5)
    }
    body.onLand = (p, speed) => {
      if (speed > 90) this.fx("dust", p, clamp(speed / 320, 0.3, 1.2))
      if (speed > 420) this.later(0.1, () => this.start("recover"))
    }
  }

  // ---------------------------------------------------------------- the outside

  /** Something happened in the app. */
  cue(what: News, from?: V3) {
    // In mid-air good news has to wait. Bad news makes it let go.
    if (this.lift && (what === "pass" || what === "saved")) return this.later(0.5, () => this.cue(what))
    this.quiet = 0
    if (what === "sent") {
      this.mote = { kind: "message", p: from ?? add(this.body.at, [40, 0, 0]), v: [this.dice.range(-90, -40), 190, 0], age: 0 }
      this.arousal = 1
    } else if (what === "done") {
      this.arousal = 1
      this.later(0.2, () => this.start("celebrate"))
    } else if (what === "pass" || what === "fail" || what === "saved") {
      this.arousal = 1
      const name = { pass: "triumph", fail: "ohno", saved: "stamp" }[what]
      // Ten files in a row are not ten occasions.
      if (this.since(name) > (what === "saved" ? 7 : 2.5)) this.later(0.15, () => this.start(name))
    } else {
      this.arousal = Math.max(this.arousal, 0.8)
      this.later(0.35, () => this.start("greet"))
    }
  }

  /** Somebody asked for a show. */
  command(orders: readonly Order[]) {
    if (!orders.length) return
    this.quiet = 0
    this.energy = Math.max(this.energy, 0.5)
    this.orders = [...orders]
    this.start("orders")
  }

  poke() {
    this.quiet = 0
    this.pokes++
    this.arousal = 1
    this.later(0.09, () => this.start("poked"))
  }

  grab(p: V3) {
    this.hand = true
    this.thread = this.lift = null
    this.quiet = 0
    this.stop()
    this.body.grab(p)
    this.start("held")
  }
  drag(p: V3) {
    this.body.drag(p)
  }
  drop(v: V3) {
    this.hand = false
    this.stop()
    this.body.drop(v)
    // Held right above something, it is put down there. Otherwise it is a long way down.
    const { land } = this.world
    const [x, y] = this.body.at
    const low = land?.surfaces.filter((s) => x > s.x0 && x < s.x1 && s.y < y && y - s.y < this.rest + 34).sort((a, b) => b.y - a.y)[0]
    const floor = land?.surfaces.find((s) => s.id === FLOOR)
    // Over the input box it goes all the way down to it, anywhere else to whatever comes first.
    this.aim = low ?? (floor && x > floor.x0 && x < floor.x1 && y > floor.y ? floor : null)
  }

  get powers(): Powers {
    const { spring } = this.temper
    const { body } = this
    return { rest: this.rest, top: 40 + 26 * spring, most: 110 + 190 * spring, g: body.pull, reach: this.rest * 0.72 + 2, flips: body.flips, walls: this.id !== "snake" }
  }
  get perched() {
    return !!this.on && this.on.id !== FLOOR
  }
  /** Too far from the input box to simply hop back. */
  get stranded() {
    return this.on?.id === BASE
  }
  /** How far below the floor is. */
  get high() {
    const { land, ground } = this.world
    return land ? ground - (land.surfaces.find((s) => s.id === FLOOR)?.y ?? ground) : 0
  }
  skill(name: string) {
    const [tries, hits] = this.memory.moves[name] ?? [0, 0]
    return { tries, hits, sure: (hits + 0.6) / (tries + 1.6) }
  }
  learn(name: string, hit: boolean) {
    const m = (this.memory.moves[name] ??= [0, 0])
    m[0]++
    if (hit) m[1]++
    this.onLearn()
  }

  /** Finds out what is under its feet, and what it would come down on. */
  private footing(world: World, dt: number): World {
    const { land } = world
    if (!land) return world
    const { body } = this
    this.holes = tend(this.holes, land, dt)
    const floor = land.surfaces.find((s) => s.id === FLOOR)!
    const base = land.surfaces.find((s) => s.id === BASE) ?? floor
    if (this.on) {
      // The page moved: what stands on it moves along.
      const now = land.surfaces.find((s) => s.id === this.on!.id)
      if (now && now.id !== FLOOR && body.state === "walk" && now.y !== this.on.y) body.move([0, now.y - this.on.y, 0])
      this.on = now ?? null
    }
    if (this.aim) this.aim = land.surfaces.find((s) => s.id === this.aim!.id) ?? floor
    const [x, y] = body.at
    // A divider carries everyone, except where there is a hole in it.
    const over = (s: Surface, by: number) => x > s.x0 - by && x < s.x1 + by && !(s.slab && openAt(this.holes, s.slab, x))
    const flying = body.state !== "walk"
    if (body.state === "held") this.on = null
    else if (flying || !this.on || (this.on.id !== base.id && !over(this.on, 2))) {
      const still = this.on
      let best = base
      for (const s of land.surfaces) {
        if (s.y <= best.y || !over(s, 2) || (flying && this.aim && !s.slab && s.id !== this.aim.id && !(s.id === still?.id && body.v[1] > 24))) continue
        const above = s.slab ? y > s.y : s === still && flying ? y > s.y + this.rest * 0.4 : y - this.rest * 0.8 >= s.y && body.v[1] <= 5
        if (above) best = s
      }
      this.on = best
    }
    if (!flying) {
      this.aim = null
      this.been.set(this.on?.id ?? 0, this.t)
    }
    this.perchedFor = this.perched ? this.perchedFor + dt : 0

    // Bumping into the side of something.
    if (body.state === "leap" && !body.bracing && this.act?.name !== "parkour") {
      const r = body.size.half * 0.4
      for (const s of land.sides) {
        // Dividers look after themselves, and have holes.
        if (s.slab || y > s.y1 || y < s.y0 || body.v[0] * s.blocks <= 0) continue
        const [was, now] = [(s.x - this.lastX) * s.blocks - r, (s.x - x) * s.blocks - r]
        if (was < 0 || now > 0) continue
        body.waft([-body.v[0] * 1.35, 0, 0])
        this.fx("dust", [s.x, y, 0], 0.4)
      }
    }
    this.lastX = x

    // Nobody is moved by force: whoever stands past the edge may walk back.
    // In the air there is the box underneath, or only the bottom of the window.
    const s = this.on ?? (y > floor.y - 2 && over(floor, 2) ? floor : base)
    const half = body.size.half
    const [lo, hi] = flying || !this.on ? [land.room[0] + 4, land.room[1] - 4] : s.id === FLOOR && !this.brink ? [s.x0 + half * 0.8 + 6, s.x1 - half * 0.8 - 6] : [s.x0, s.x1].map((v, i) => v + (i ? -1 : 1) * Math.min((s.x1 - s.x0) / 2 - 1, half * (this.brink ? 0.1 : 0.5)))
    if (flying) this.bounds = [lo, hi]
    else {
      const [a, b] = this.wasOn === s.id ? this.bounds : [-1e4, 1e4]
      this.bounds = [Math.min(lo, Math.max(a, x - half * 0.7)), Math.max(hi, Math.min(b, x + half * 0.7))]
    }
    this.wasOn = flying ? -1 : s.id
    body.span = this.solid(this.bounds, dt)
    return { ...world, ground: s.y }
  }

  /** Dividers stop it, however it moves. Only your hand carries it over them. */
  private solid(room: readonly [number, number], dt: number): readonly [number, number] {
    const { body, keeper } = this
    const slabs = this.world.land?.slabs
    if (!slabs?.length || this.hand) {
      keeper.release()
      return room
    }
    // It keeps its nose out of the wall, and most of its tail. With its feet on it, it is as close as its legs are short.
    const c = Math.cos(body.yaw)
    const back = body.size.half * 0.45
    const near = this.act?.name === "parkour" && body.state === "leap" ? Math.min(back, this.powers.reach - 1) : 1e3
    const gap = (toward: number) => Math.min(near, lerp(back, Math.max(back, body.front + 0.5), smooth(toward * 1.6)))
    return keeper.clip(room, slabs, this.holes, body.at, body.size.half, [gap(-c), gap(c)], dt)
  }

  /** Bumps its head on a divider above. Flying, it does not sink through the one below either. */
  private bonk(was: number) {
    const { body } = this
    const slabs = this.world.land?.slabs
    if (!slabs?.length || this.hand || body.state === "walk") return
    const up = body.size.tall * 0.4
    const under = slabs.find((s) => !s.upright && body.at[0] > s.lo - 4 && body.at[0] < s.hi + 4 && was >= s.at && body.at[1] < s.at + this.rest * 0.4 && !openAt(this.holes, s, body.at[0]))
    if (under && body.state === "held") return body.move([0, under.at + this.rest * 0.4 - body.at[1], 0])
    const hit = this.keeper.ceiling(slabs, this.holes, was, body.at, up)
    if (!hit) return
    if (body.state === "leap" && body.v[1] > 60) this.fx("dust", [body.at[0], hit.at, 0], 0.4)
    if (body.v[1] > 0) body.waft([0, -body.v[1] * 1.2, 0])
    body.move([0, hit.at - up - body.at[1], 0])
  }

  /** Too high to just fall. */
  private fall(dt: number) {
    const { body } = this
    const ground = this.world.ground
    if (!this.chute && body.state === "leap" && !body.bracing && body.float > 0.6 && body.v[1] < -115 && body.at[1] - this.rest - ground > 70 && this.act?.name !== "parkour") {
      this.chute = new Chute(body, this.dice.range(0, 99))
      this.fx("dust", body.at, 0.5)
      this.start("parachute")
    }
    this.chute?.step(dt, body, ground)
    if (this.chute?.gone) this.chute = null
  }
  get held() {
    return this.hand
  }

  // ----------------------------------------------------------------- the inside

  /** Nobody reacts instantly. */
  later(s: number, go: () => void) {
    this.cues.push({ at: this.t + s * this.dice.range(0.85, 1.3), go })
  }

  start(name: string) {
    const b = this.mine.find((x) => x.name === name)
    if (!b || (this.hand && name !== "held") || (this.act && (this.act.prio ?? 0) > (b.prio ?? 0))) return
    this.begin(b)
  }
  private begin(b: Behaviour) {
    this.stop()
    this.act = b
    this.run = b.run(this)
  }
  stop() {
    this.run?.return()
    if (this.act) this.last.set(this.act.name, this.t)
    this.act = this.run = null
    for (const i of [0, 1, 2] as const) this.body.paw(i, null)
    this.brink = false
    // Called away in the middle of it: what it began closes again.
    for (const h of this.holes) if (!h.left) h.left = 0.01
    if (this.thread || this.lift) {
      if (this.lift?.by === "balloon") this.fx("burst", add(this.body.at, [0, 24, 0]), 0.5)
      this.thread = this.lift = null
      this.body.drop([0, 0, 0])
    }
  }

  since(name: string) {
    return this.t - (this.last.get(name) ?? -1e3)
  }

  private sense(world: World, dt: number) {
    this.world = this.footing(world, dt)
    const { cursor } = world
    const v: V3 = cursor && this.lastCursor ? [(cursor[0] - this.lastCursor[0]) / dt, (cursor[1] - this.lastCursor[1]) / dt, 0] : [0, 0, 0]
    this.lastCursor = cursor
    const k = ease(14, dt)
    this.cursorV = [lerp(this.cursorV[0], v[0], k), lerp(this.cursorV[1], v[1], k), 0]
    const speed = Math.hypot(this.cursorV[0], this.cursorV[1])
    this.near = cursor ? this.body.touch(cursor[0], cursor[1]) : 999
    this.still = speed > 4 ? 0 : this.still + dt
    this.untyped = world.caret ? 0 : this.untyped + dt
    const close = clamp(1 - this.near / 120)
    this.interest = clamp(this.interest + (clamp(speed / 260) * close * 1.6 - 0.16) * dt)
    if (speed > 4 && close > 0) this.quiet = 0
    if (world.caret) this.quiet = 0
    this.quiet += dt

    const touching = this.near < 3 && !this.hand
    const { rub, body } = this
    if (touching && Math.abs(this.cursorV[0]) > 14) {
      const dir = Math.sign(this.cursorV[0])
      // Back and forth, back and forth.
      if (dir !== this.rubDir) {
        rub.turns = this.t - this.rubAt < 0.9 ? rub.turns + 1 : 0
        this.rubAt = this.t
        this.rubDir = dir
      }
      // Fur lies from head to tail.
      rub.with = lerp(rub.with, -dir * Math.sign(Math.cos(body.yaw)), ease(9, dt))
    }
    if (this.t - this.rubAt > 1) rub.turns = 0
    if (touching && cursor) {
      const along = (cursor[0] - body.at[0]) * Math.sign(Math.cos(body.yaw))
      const head = Math.hypot(cursor[0] - body.head[0], cursor[1] - body.head[1]) < body.size.half * 0.45
      rub.at = head ? "head" : along < -body.size.half * 0.18 ? "rump" : "back"
    }
    rub.speed = lerp(rub.speed, touching ? speed : 0, ease(5, dt))
    rub.sum = touching ? rub.sum + speed * dt : Math.max(0, rub.sum - 40 * dt)
    // A fast hand is fine once it is clear that it means well.
    const stroking = touching && speed < (rub.turns > 1 || this.stroked > 0.3 ? 1400 : 230) && this.still < 0.9
    this.stroked = stroking ? this.stroked + dt : Math.max(0, this.stroked - dt * 1.6)
    // Something big coming at you fast.
    if (cursor && this.near < 24 && speed > 620 && !this.hand && this.still === 0 && this.stroked < 0.12 && rub.turns < 1 && !this.chute) {
      const at = (this.body.at[0] - cursor[0]) * this.cursorV[0] + (this.body.at[1] - cursor[1]) * this.cursorV[1]
      if (at > 0 && this.fear < 0.5) {
        this.fear = 1
        this.later(0.11, () => this.start("startle"))
      }
    }
  }

  private needs(dt: number) {
    const { temper: T, world: w } = this
    const speed = Math.abs(this.body.v[0])
    const asleep = this.act?.name === "sleep"
    this.energy = clamp(this.energy + (asleep ? 0.03 : -0.0035 - speed * 0.00006) * dt)
    this.curiosity = clamp(this.curiosity + (0.045 * T.nosy - speed * 0.0012) * dt)
    this.play = clamp(this.play + 0.022 * T.playful * dt)
    this.affection = clamp(this.affection + 0.012 * T.cuddly * dt)
    this.itch = clamp(this.itch + 0.014 * dt)
    this.fear *= Math.exp(-dt / 2.5)
    const awake = w.agent === "none" ? 0.2 : w.agent === "idle" ? 0.45 : 0.75
    this.arousal += (awake - this.arousal) * ease(0.12, dt)
    const lit = this.carrying && w.agent !== "none" ? 0.75 + 0.25 * Math.sin(this.t * 2.4) : 0
    this.charge += (lit - this.charge) * ease(lit > this.charge ? 5 : 1.4, dt)
    if (w.agent === "busy" && !this.mote) this.carrying = true
    // Whatever it carries, it carries on the floor.
    if (w.agent === "none" || (w.agent === "idle" && !this.mote && this.quiet > 2.5)) this.carrying = false
  }

  private get floor() {
    return this.world.ground - this.high
  }
  private get hall(): readonly [number, number] {
    const { land } = this.world
    const floor = land?.surfaces.find((s) => s.id === FLOOR)
    // What drifts by stays over the input box, where it can be caught.
    return land && floor ? [Math.max(land.room[0] + 12, floor.x0), Math.min(land.room[1] - 12, floor.x1)] : this.body.span
  }

  private drive(dt: number) {
    const { mote: m, world: w } = this
    if (!m) {
      // Every now and then something drifts by.
      if (w.agent === "none" || this.quiet > 40) return
      this.flyAt -= dt
      if (this.flyAt > 0) return
      this.flyAt = this.dice.range(50, 140)
      const left = this.dice.chance(0.5)
      const [lo, hi] = this.hall
      this.mote = { kind: "fly", p: [left ? lo - 10 : hi + 10, this.floor + 30, 0], v: [left ? 20 : -20, 0, 0], age: 0 }
      return
    }
    m.age += dt
    const [lo, hi] = this.hall
    if (m.kind === "fly") {
      const goal: V3 = [lerp(lo, hi, 0.5 + 0.55 * drift(m.age * 0.35, 3)), this.floor + 19 + 13 * drift(m.age * 0.9, 5), 0]
      m.v = mad(m.v, [(goal[0] - m.p[0]) * 3 - m.v[0] * 2.6, (goal[1] - m.p[1]) * 9 - m.v[1] * 3, 0], dt)
      if (m.age > 16) m.v = add(m.v, [0, 260 * dt, 0])
      if (m.age > 19) this.mote = null
    } else {
      // A message bounces along until it has been caught, and gives up after a while.
      m.v = [m.v[0] * Math.exp(-0.25 * dt), m.v[1] - 420 * dt, 0]
      if (m.p[1] < this.floor + 3 && m.v[1] < 0) m.v = [m.v[0], Math.max(95, -m.v[1] * 0.72), 0]
      if ((m.p[0] < lo && m.v[0] < 0) || (m.p[0] > hi && m.v[0] > 0)) m.v = [-m.v[0], m.v[1], 0]
      if (m.age > 7) this.take()
    }
    m.p = mad(m.p, m.v, dt)
    if (this.mote && Math.min(this.body.touch(m.p[0], m.p[1]), dist(m.p, this.body.nose) - 2) < 1.5 && m.age > 0.45 && this.act?.name === "chase") this.take()
  }

  /** Caught it. A message lights the animal up from inside. */
  take() {
    const m = this.mote
    if (!m) return
    this.mote = null
    this.fx("burst", m.p, m.kind === "message" ? 1 : 0.5)
    this.play = Math.max(0, this.play - 0.4)
    if (m.kind === "message") {
      this.carrying = true
      this.charge = 1
    }
  }

  private choose() {
    let best: Behaviour | null = null
    // Half a hole is of no use to anybody: at a wall it finishes what it began.
    let top = this.act ? Math.max(this.act.keep ?? 0.5, this.brink ? 1.6 : 0) : 0.05
    for (const b of this.mine) {
      if (b === this.act || !b.score || (this.act && (b.prio ?? 0) < (this.act.prio ?? 0))) continue
      if (this.since(b.name) < (b.cool ?? 0)) continue
      // A little randomness, so that the same moment never plays out the same way.
      const s = b.score(this) * this.dice.range(0.7, 1.25)
      if (s > top) [best, top] = [b, s]
    }
    if (best) this.begin(best)
  }

  step(dt: number, world: World) {
    this.dt = dt
    this.t += dt
    const { body, dice } = this
    this.sense(world, dt)
    this.needs(dt)
    this.drive(dt)
    for (const c of this.cues.filter((c) => c.at <= this.t)) {
      this.cues.splice(this.cues.indexOf(c), 1)
      c.go()
    }

    const aloft = () => body.state === "leap"
    const leaping = aloft()
    if (this.wasLeap && !leaping && !this.act) this.think = 0
    this.wasLeap = leaping
    this.think -= dt
    if (this.think <= 0 && !this.hand && !leaping && !this.thread && !this.lift && !this.body.bracing) {
      this.think = dice.range(0.12, 0.3)
      this.choose()
    }
    const r = this.run?.next()
    if (r?.done) this.stop()
    // Off the ground only just now: from here on the edge it stood on no longer holds it back.
    if (!leaping && aloft() && world.land) body.span = this.solid([world.land.room[0] + 4, world.land.room[1] - 4], 0)
    const want: Want = r && !r.done ? r.value : {}

    // Underneath it all: breathing, blinking, looking around, a tail that shows the mood.
    if (this.t > this.look.until) {
      this.look.until = this.t + dice.range(0.7, 3.2) / this.temper.lively
      const h = body.head
      const ahead = Math.cos(body.yaw) >= 0 ? 1 : -1
      const pick = dice.next()
      this.look.at =
        pick < 0.3
          ? [h[0] + dice.range(-30, 30), h[1] + 6, 120]
          : pick < 0.45
            ? [h[0] + dice.range(-40, 40), h[1] + 60, 30]
            : [h[0] + ahead * 80, h[1] + dice.range(-22, 14), dice.range(-20, 50)]
    }
    const curious = world.cursor && this.interest > 0.25 && this.near < 160
    const gaze = curious ? add(world.cursor!, [0, 0, 14]) : this.look.at
    this.blink -= dt
    if (this.blink < -0.13) this.blink = dice.chance(0.2) ? 0.12 : dice.range(1.6, 6)
    const drowsy = clamp(0.45 + this.energy + this.arousal, 0.4, 1)
    const happy = clamp(this.arousal * 0.6 + this.stroked * 0.4)
    const base = calm()
    const intent: Intent = {
      ...base,
      yaw: body.yaw,
      gaze,
      tense: this.arousal,
      ears: curious ? 0.8 : 0.15 + 0.4 * drift(this.t * 0.6, 2),
      ...want,
      tail: { ...base.tail, wag: 0.12 + happy * 0.3, hz: 0.5 + happy * 1.6, lift: happy * 0.3, ...want.tail },
    }
    intent.lids = this.blink < 0 ? 0 : (want.lids ?? 1) * drowsy
    body.want = intent
    const was = body.at[1]
    body.step(dt, this.world.ground)
    this.bonk(was)
    this.fall(dt)
    // Numbers gone bad would leave the ledge empty for good.
    if (!Number.isFinite(body.at[0] + body.at[1])) this.broken = true
  }
  broken = false
}
