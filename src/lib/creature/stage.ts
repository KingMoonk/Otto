/**
 * Puts one animal on the edge of the chat box and keeps it alive: feeds it what
 * it can see, lets you pick it up, and draws it. Two canvases follow it around;
 * neither takes any clicks.
 *
 * From Perch, fitted to Otto's window: the chat box can move, change or be
 * missing, there are several panels to climb around in, and the bottom of the
 * window catches whoever misses the box.
 */
import { getCalmLevel } from "../calm"
import { PANELS, readDividers } from "../dividerScan"
import { motionFrameDelayMs } from "../motionStyle"
import { Effects } from "./effects"
import { BASE, FLOOR, type Land } from "./land"
import type { V3 } from "./math"
import { type Memory, Mind, type News, type Task, type World } from "./mind"
import { Model } from "./model"
import type { Order } from "./orders"
import { Renderer } from "./render"
import { idOf, scan, sidesOf, type Spot, wordAt } from "./scan"
import { type Species, speciesOf } from "./species"
import { type Hole, middle, type Slab } from "./walls"

const STEP = 1 / 120
/** Size on screen compared to the drawing board. */
const SCALE = 1.12
/** The window onto the animal, and the strip for light and dust, in CSS pixels. */
const VIEW = { w: 264, h: 216 }
const DOWN = 16

const calm = matchMedia("(prefers-reduced-motion: reduce)")
const still = () => calm.matches || document.documentElement.dataset.animations === "off"
/** What it lives on: any of these. */
const HOME = "[data-otto-composer]"
/** Your click goes to these, even with an animal in front of them. */
const CONTROLS = "button,a[href],input,textarea,select,label,summary,[role=button],[role=tab],[role=option],[role=menuitem],[role=separator],[role=switch]"
/** Where nobody is picked up. */
const OVERLAYS = "[role=dialog],[aria-modal=true],[role=menu],[role=listbox]"

export interface Hooks {
  agent: () => World["agent"]
  /** What Otto is working on, with its place in the window in CSS pixels. */
  task: () => { kind: Task["kind"]; x?: number; y?: number } | null
}
interface Edge {
  left: number
  top: number
  width: number
}

/** What a divider is read from, and where that was, to notice when it is dragged. */
interface Bar {
  el: Element
  x: number
  y: number
  w: number
  h: number
}
const barOf = (el: Element): Bar => {
  const r = el.getBoundingClientRect()
  return { el, x: r.left, y: r.top, w: r.width, h: r.height }
}
const sameBar = (a: Bar, b: Bar) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.w - b.w) < 0.5 && Math.abs(a.h - b.h) < 0.5
/** The first colour behind this place that is not see-through, with everything in front of it mixed in. */
function backdrop(x: number, y: number, fallback = "#0b0e14") {
  const layers: string[] = []
  for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) {
    const color = getComputedStyle(el).backgroundColor
    const a = /rgba?\([^)]*[,/]\s*([\d.]+%?)\)$/.exec(color)
    const see = color === "transparent" ? 0 : color.startsWith("rgba") || color.includes("/") ? Number.parseFloat(a?.[1] ?? "1") : 1
    if (see > 0) layers.push(color)
    if (see >= 1) break
  }
  const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true })
  if (!c) return fallback
  c.canvas.width = c.canvas.height = 1
  for (const color of [fallback, ...layers.reverse()]) {
    c.fillStyle = color
    c.fillRect(0, 0, 1, 1)
  }
  const [r, g, b] = c.getImageData(0, 0, 1, 1).data
  return `rgb(${r},${g},${b})`
}

let lives = Math.floor(Math.random() * 1e6)

export class Stage {
  mind: Mind
  private sp: Species
  private model: Model
  private renderer: Renderer | null = null
  private readonly fx: Effects
  private readonly c2: CanvasRenderingContext2D
  private raf = 0
  private nap = 0 as unknown as ReturnType<typeof setTimeout>
  private last = 0
  private owed = 0
  private running = false
  private pointer: { x: number; y: number } | null = null
  private down: { x: number; y: number; id: number } | null = null
  private path: { x: number; y: number; t: number }[] = []
  private caret: { x: number; y: number; at: number } | null = null
  private stained = false
  private seen = false
  /** How finely it is drawn, and how long pictures take to appear while it is lively. */
  private fine = 2
  private pace = 16
  /** Average cost of one frame, for keeping an eye on it. */
  ms = 0
  private readonly off = new AbortController()
  /** What there is to climb on, and whether that may have changed. */
  private spots: Spot[] = []
  private stale = true
  /** The dividers, in CSS pixels, and what they were read from. */
  private walls: { upright: { id: number; x: number; top: number; bottom: number; thick: number }[]; flat: { id: number; y: number; left: number; right: number; thick: number }[] } = { upright: [], flat: [] }
  private bars: Bar[] = []
  private scanned = 0
  private readonly eyes = new MutationObserver((records) => {
    for (let i = 0; i < records.length; i++) {
      const t = records[i].target
      const el = t.nodeType === 1 ? (t as Element) : t.parentElement
      if (
        el &&
        (el === document.documentElement ||
          el === document.body ||
          el.closest("[data-spider-ui],[data-otto-decor],[data-otto-composer]"))
      ) {
        continue
      }
      this.stale = true
      return
    }
  })
  private lastGlTransform = ""
  private lastFxTransform = ""
  private word: Range | null = null
  /** The box it lives on, and its top edge as of this frame. */
  private host: HTMLElement | null = null
  private box: Edge | null = null
  private sought = -1e4
  /** It lives on another box now, which may be behind a wall. */
  private moved = false
  /** What one look around costs, so that a full page is looked at less often. */
  private cost = 0
  private task: Task | null = null
  private asked = 0
  private away = 0

  constructor(
    private readonly glCanvas: HTMLCanvasElement,
    private readonly fxCanvas: HTMLCanvasElement,
    animal: string,
    private readonly hooks: Hooks,
  ) {
    this.sp = speciesOf(animal)
    this.model = new Model(this.sp.coats)
    this.fx = new Effects(this.sp.accent)
    this.c2 = fxCanvas.getContext("2d")!
    this.look(true)
    this.mind = this.wake(null)
    this.light()
    const on = { signal: this.off.signal }
    glCanvas.addEventListener("webglcontextlost", (e) => (e.preventDefault(), (this.renderer = null)), on)
    glCanvas.addEventListener("webglcontextrestored", () => this.light(), on)
    window.addEventListener("pointermove", (e) => this.move(e), { ...on, capture: true, passive: true })
    window.addEventListener("pointerdown", (e) => this.press(e), { ...on, capture: true })
    window.addEventListener("pointerup", (e) => this.release(e), { ...on, capture: true })
    window.addEventListener("pointercancel", (e) => this.release(e), { ...on, capture: true })
    document.documentElement.addEventListener("pointerleave", () => !this.down && (this.pointer = null), on)
    window.addEventListener("resize", () => still() && this.still(), on)
    // The system setting can change while it is out.
    calm.addEventListener("change", () => {
      if (!this.running) return
      this.pause()
      this.start()
    }, on)
    window.addEventListener("blur", () => (this.away = performance.now()), on)
    window.addEventListener("focus", () => {
      // Back after a while? It noticed.
      if (this.away && performance.now() - this.away > 180_000 && this.running) this.cue("open")
      this.away = 0
    }, on)
    document.addEventListener("visibilitychange", () => {
      if (!this.running || still()) return
      if (document.hidden) {
        cancelAnimationFrame(this.raf)
        this.raf = 0
        clearTimeout(this.nap)
        this.napping = false
      } else if (!this.raf && !this.napping) {
        this.last = performance.now()
        this.raf = requestAnimationFrame(this.frame)
      }
    }, on)
    for (const e of ["scroll", "resize", "transitionend", "animationend"]) window.addEventListener(e, () => (this.stale = true), { ...on, capture: true, passive: true })
    this.eyes.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "open", "data-state"] })
  }

  private light() {
    try {
      this.renderer = new Renderer(this.glCanvas)
    } catch (e) {
      console.warn("The animal stays home:", e)
    }
  }

  /** Whether it can be drawn at all. */
  get ok() {
    return !!this.renderer
  }
  private get unit() {
    return this.sp.size * SCALE
  }
  private get edge() {
    return this.box
  }
  /** Finds the box it lives on. Without one, the bottom of the window has to do. */
  private look(now = false) {
    const t = performance.now()
    const usable = (el: HTMLElement) => {
      const r = el.getBoundingClientRect()
      return el.isConnected && r.width > 120 && r.top > 60 && r.top < innerHeight - 8 && r.left < innerWidth - 60 && r.right > 60
    }
    if (now || t - this.sought > 400 || !this.host?.isConnected) {
      this.sought = t
      const all = [...document.querySelectorAll<HTMLElement>(HOME)].filter(usable)
      const typing = all.find((el) => el.contains(document.activeElement))
      const next = typing ?? (this.host && all.includes(this.host) ? this.host : (all.sort((a, b) => b.offsetWidth - a.offsetWidth)[0] ?? null))
      if (next !== this.host) {
        this.stale = true
        this.moved = true
      }
      this.host = next
    }
    const r = this.host?.getBoundingClientRect()
    this.box = r?.width ? { left: r.left, top: r.top, width: r.width } : { left: 0, top: innerHeight - 6, width: innerWidth }
  }
  private world(x: number, y: number): V3 {
    return [x / this.unit, (innerHeight - y) / this.unit, 0]
  }

  private wake(at: V3 | null) {
    const r = this.edge
    const wide = (r?.width ?? 400) / this.unit
    const ground = (innerHeight - (r?.top ?? innerHeight - 90)) / this.unit
    const left = (r?.left ?? 0) / this.unit
    const x = at ? at[0] : left + wide * 0.72
    const body = this.sp.make(x, x > left + wide / 2 ? Math.PI - 0.4 : 0.4)
    body.move([0, ground + (at ? 16 : 0), 0])
    const mind = new Mind(this.sp.id, body, lives++)
    mind.fx = (kind, p, amount, dir) => this.fx.add(kind, p, amount, dir)
    mind.onHole = (h) => this.colour(h)
    if (at) body.leap([0, 30, 0])
    const key = `otto.life.${this.sp.id}`
    try {
      const old = JSON.parse(localStorage.getItem(key) ?? "null") as Memory | null
      if (old?.moves) mind.memory = { moves: old.moves, bond: old.bond ?? 0 }
    } catch {
      // It starts over, then.
    }
    mind.onLearn = () => {
      try {
        localStorage.setItem(key, JSON.stringify(mind.memory))
      } catch {
        // Full or not allowed: it will have to learn that again.
      }
    }
    return mind
  }

  /** The panels show through a hole, so it has to know what they look like. */
  private colour(h: Hole) {
    const [x, y] = middle(h)
    const [px, py] = [x * this.unit, innerHeight - y * this.unit]
    const by = (d: number) => (h.slab.upright ? backdrop(px + d, py) : backdrop(px, py - d))
    h.near = by(-16 * h.way)
    h.far = by(16 * h.way)
    // What is left of the divider moves about, so it has to stand out more than the divider did.
    const wall = (by(0).match(/\d+/g) ?? [71, 85, 105]).map(Number)
    const dark = wall[0] + wall[1] + wall[2] < 330
    h.wall = `rgb(${[124, 138, 165].map((light, i) => (dark ? Math.round(wall[i] * 0.45 + light * 0.55) : wall[i])).join()})`
  }

  /** Reads the dividers, the same way Otto's spider does. */
  private measure(above: number) {
    const page = readDividers(above)
    // Down to the bottom of the window if it ends just above it: nobody squeezes through below.
    const end = (y: number) => (y > innerHeight - 48 ? innerHeight + 40 : y)
    const thick = (el: Element, i: "width" | "height") => (el.getAttribute("role") === "separator" ? Math.max(4, el.getBoundingClientRect()[i]) : 4)
    this.walls = {
      upright: page.upright.map((d) => ({ id: idOf(d.el, d.el.getAttribute("role") === "separator" ? 997 : 995 + (Math.abs(d.x - d.el.getBoundingClientRect().left) < 20 ? 0 : 1)), x: d.x, top: d.top <= above + 2 ? -40 : d.top, bottom: end(d.bottom), thick: thick(d.el, "width") })),
      flat: page.flat.map((d) => ({ id: idOf(d.el, 998), y: d.y, left: d.left, right: d.right, thick: thick(d.el, "height") })),
    }
    this.bars = [...document.querySelectorAll('[role="separator"]')].map(barOf)
    if (!this.bars.length) this.bars = [...document.querySelectorAll(PANELS)].map(barOf)
  }

  /** Looks at the page again when something on it moved. */
  private survey(now: number): Land {
    const r = this.edge!
    const k = this.unit
    const above = (document.querySelector("header")?.getBoundingClientRect().bottom ?? 0) + 6
    const on = this.spots.find((s) => s.id === (this.mind.on?.id ?? FLOOR))
    // Whatever it stands on is watched all the time, the rest now and then.
    const moved = on ? !on.el.isConnected || on.el.getBoundingClientRect().top !== on.top : false
    // Dividers can be dragged at any moment, and take whoever stands next to them along.
    if (this.bars.some((b) => !b.el.isConnected || !sameBar(b, barOf(b.el)))) this.measure(above)
    const pause = Math.max(this.mind.perched || this.mind.body.state === "leap" ? 110 : 380, this.cost * 40)
    if ((moved && now - this.scanned > 30) || (this.stale && now - this.scanned > pause)) {
      const t = performance.now()
      this.spots = scan(document.getElementById("root") ?? document.body, { x0: 4, x1: innerWidth - 4, y0: above, y1: innerHeight - 6 })
      this.measure(above)
      this.cost += (performance.now() - t - this.cost) * 0.4
      this.stale = false
      this.scanned = now
    }
    const up = (y: number) => (innerHeight - y) / k
    const across = (x: number) => x / k
    const room: [number, number] = [0, across(innerWidth)]
    const top = up(above)
    const right = r.left + r.width
    // Nothing right at the edge of the box, where the feet would not know which is which.
    const close = (s: Spot) => s.x1 > r.left && s.x0 < right && Math.abs(r.top - s.y) < 14
    const slabs: Slab[] = [
      ...this.walls.upright.map((d) => ({ id: d.id, upright: true, at: across(d.x), lo: up(d.bottom), hi: up(d.top), thick: d.thick / k })),
      ...this.walls.flat.map((d) => ({ id: d.id, upright: false, at: up(d.y), lo: across(d.left), hi: across(d.right), thick: d.thick / k })),
    ]
    const flat = slabs.filter((s) => !s.upright)
    // Nor where it would hit its head on the divider above, or stand in the one below.
    const low = (s: Spot) => flat.some((f) => f.lo < across(s.x1) && f.hi > across(s.x0) && f.at - up(s.y) > -8 && f.at - up(s.y) < this.mind.rest * 1.4)
    const surfaces = this.spots.filter((s) => up(s.y) + this.mind.rest * 1.4 < top && !close(s) && !low(s)).map((s) => ({ id: s.id, kind: s.kind, x0: across(s.x0), x1: across(s.x1), y: up(s.y) }))
    const sides = sidesOf(this.spots).map((s) => ({ x: across(s.x), y0: up(s.bottom), y1: up(s.top), blocks: s.blocks }))
    const tops = flat.map((s) => ({ id: s.id, kind: "floor" as const, x0: s.lo, x1: s.hi, y: s.at + s.thick / 2, slab: s }))
    // Something to kick off from, like any other wall.
    const faces = slabs.filter((s) => s.upright).flatMap((s) => [
      { x: s.at - s.thick / 2, y0: s.lo, y1: s.hi, blocks: 1 as const, slab: s },
      { x: s.at + s.thick / 2, y0: s.lo, y1: s.hi, blocks: -1 as const, slab: s },
    ])
    const base = this.host ? [{ id: BASE, kind: "floor" as const, x0: 0, x1: room[1], y: up(innerHeight - 5) }] : []
    return {
      room,
      top,
      surfaces: [{ id: FLOOR, kind: "floor", x0: across(r.left), x1: across(right), y: up(r.top) }, ...base, ...tops, ...surfaces],
      sides: [{ x: room[0], y0: -1e4, y1: 1e4, blocks: -1 }, { x: room[1], y0: -1e4, y1: 1e4, blocks: 1 }, ...faces, ...sides],
      slabs,
    }
  }

  /** Which word is at this place, for somebody who puts a nose to it. */
  private readonly read = (id: number, x: number) => {
    const spot = this.spots.find((s) => s.id === id)
    this.word = spot ? wordAt(spot, x * this.unit) : null
    const shine = CSS.highlights
    if (this.word) shine?.set("otto-word", new Highlight(this.word))
    return this.word?.toString() ?? ""
  }

  /** Another animal takes its place. */
  swap(animal: string) {
    if (animal === this.sp.id) return
    const k = this.unit
    const old = this.mind.body.at
    const px = old[0] * k
    this.fx.tint = speciesOf(animal).accent
    this.sp = speciesOf(animal)
    this.model = new Model(this.sp.coats)
    this.down = null
    this.mind = this.wake([px / this.unit, 0, 0])
    this.fx.add("burst", this.mind.body.at, 1)
    if (still()) this.still()
  }

  // ---------------------------------------------------------------- what it notices

  typed(x: number, y: number) {
    this.caret = { x, y, at: performance.now() }
    this.rouse()
  }
  command(orders: readonly Order[]) {
    this.mind.command(orders)
    this.rouse()
  }
  cue(what: News, from?: { x: number; y: number }) {
    this.mind.cue(what, from && this.world(from.x, from.y))
    this.rouse()
  }

  private hit(e: PointerEvent) {
    if (still() || (e.target as Element).closest?.(OVERLAYS)) return false
    if ((e.target as Element).closest?.(CONTROLS)) return false
    const [x, y] = this.world(e.clientX, e.clientY)
    return this.mind.body.touch(x, y) < 1.6
  }
  private move(e: PointerEvent) {
    this.pointer = { x: e.clientX, y: e.clientY }
    if (this.down) {
      const far = Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y)
      this.path = [...this.path.filter((p) => e.timeStamp - p.t < 90), { x: e.clientX, y: e.clientY, t: e.timeStamp }]
      if (!this.mind.held && far > 5) this.mind.grab(this.world(this.down.x, this.down.y))
      if (this.mind.held) this.mind.drag(this.world(e.clientX, e.clientY))
    }
    const over = !!this.down || (this.running && this.hit(e))
    document.documentElement.classList.toggle("over-animal", over)
    document.documentElement.classList.toggle("holding-animal", this.mind.held)
    this.rouse()
  }
  private press(e: PointerEvent) {
    if (e.button !== 0 || !this.running || !this.hit(e)) return
    // The page underneath must not notice: no lost focus, no text selected.
    e.preventDefault()
    e.stopPropagation()
    const stop = (c: Event) => (c.preventDefault(), c.stopPropagation())
    window.addEventListener("mousedown", stop, { capture: true, once: true })
    window.addEventListener("click", stop, { capture: true, once: true })
    setTimeout(() => window.removeEventListener("mousedown", stop, true), 60)
    window.addEventListener("pointerup", () => setTimeout(() => window.removeEventListener("click", stop, true), 60), { once: true })
    this.down = { x: e.clientX, y: e.clientY, id: e.pointerId }
    this.path = []
  }
  private release(e: PointerEvent) {
    if (!this.down || e.pointerId !== this.down.id) return
    this.down = null
    document.documentElement.classList.remove("holding-animal")
    if (!this.mind.held) {
      if (e.type === "pointerup") this.mind.poke()
      return
    }
    const p = this.path.filter((q) => e.timeStamp - q.t < 90)
    const [a, b] = [p[0], p.at(-1)]
    const s = a && b && b.t > a.t ? 1000 / (b.t - a.t) / this.unit : 0
    const v: [number, number] = s ? [(b!.x - a.x) * s, (a.y - b!.y) * s] : [0, 0]
    const k = Math.min(1, 620 / Math.max(1, Math.hypot(...v)))
    this.mind.drop([v[0] * k, v[1] * k, 0])
  }

  // ------------------------------------------------------------------- the loop

  start() {
    if (this.running) return
    this.running = true
    this.last = performance.now()
    if (still()) this.still()
    else if (!document.hidden) this.raf = requestAnimationFrame(this.frame)
  }
  pause() {
    this.running = false
    cancelAnimationFrame(this.raf)
    this.raf = 0
    clearTimeout(this.nap)
    this.napping = false
  }
  /** Something happened, so do not wait out the slow beat of a sleeper. */
  private rouse() {
    if (!this.napping || this.roused || !this.running || document.hidden || still()) return
    this.roused = true
    clearTimeout(this.nap)
    this.napping = false
    if (!this.raf) this.raf = requestAnimationFrame(this.frame)
  }
  private get lively() {
    const { act, body, mote, held } = this.mind
    return held || !!mote || this.fx.busy || this.mind.holes.length > 0 || !["look", "sit", "sleep", "watch"].includes(act?.name ?? "") || Math.hypot(body.v[0], body.v[1]) > 8
  }
  private napping = false
  private wasNapping = false
  private roused = false

  private readonly frame = (now: number) => {
    this.raf = 0
    if (!this.running || document.hidden || still()) return
    this.wasNapping = this.napping
    this.roused = false
    this.napping = false
    const t0 = performance.now()
    // A slow graphics chip gets fewer dots rather than a stutter.
    const gap = now - this.last
    if (gap < 60 && !this.wasNapping) this.pace += (gap - this.pace) * 0.03
    if (this.pace > 22 && this.fine > 1) {
      this.fine -= 0.5
      this.pace = 16
    }
    this.look()
    // Long enough for the slowest beat (280 ms asleep), or sleepers would live in slow motion.
    this.owed += Math.min(0.32, Math.max(0, (now - this.last) / 1000))
    this.last = now
    const n = Math.floor(this.owed / STEP)
    this.owed -= n * STEP
    if (this.edge) {
      if (n) this.live(n)
      this.draw()
    }
    this.ms += (performance.now() - t0 - this.ms) * 0.05
    const { act, body, mote, held } = this.mind
    const calmLevel = getCalmLevel()
    const sleeping = act?.name === "sleep" && Math.abs(body.v[0]) < 1 && !mote && !this.fx.busy
    const tier = sleeping ? "sleep" : this.lively ? "lively" : "idle"
    const delayMs = motionFrameDelayMs({ tier, calmLevel, dragging: held, power: this.fx.vivid || !!this.mind.chute || this.mind.holes.length > 0 })
    if (delayMs > 0) {
      this.napping = true
      this.nap = setTimeout(() => {
        if (!this.running || document.hidden || still() || this.raf) return
        this.raf = requestAnimationFrame(this.frame)
      }, delayMs)
    } else {
      this.raf = requestAnimationFrame(this.frame)
    }
  }

  private live(n: number) {
    const { mind } = this
    const r = this.edge!
    const k = this.unit
    const ground = (innerHeight - r.top) / k
    // The window changed size: that is not an earthquake.
    const jump = ground - mind.world.ground
    if (this.moved && mind.world.ground) mind.on = null
    else if (mind.world.ground && Math.abs(jump) > 50 && !mind.perched && mind.body.state === "walk") mind.body.move([0, jump, 0])
    this.moved = false
    const c = this.caret && performance.now() - this.caret.at < 700 ? this.world(this.caret.x, this.caret.y) : null
    const now = performance.now()
    if (now - this.asked > 300) {
      this.asked = now
      const t = this.hooks.task()
      this.task = t && { kind: t.kind, at: t.x !== undefined && t.y !== undefined ? this.world(t.x, t.y) : null }
    }
    const land = this.survey(now)
    const world: World = {
      ground,
      land,
      read: this.read,
      cursor: this.pointer && this.world(this.pointer.x, this.pointer.y),
      caret: c && [c[0], c[1], 8],
      agent: this.hooks.agent(),
      task: this.task,
    }
    for (let i = 0; i < n; i++) mind.step(STEP, world)
    this.fx.floor = mind.world.ground
    this.fx.step(n * STEP)
    if (this.word && mind.act?.name !== "inspect") {
      CSS.highlights?.delete("otto-word")
      this.word = null
    }
    if (mind.broken) this.mind = this.wake([(r.left + r.width / 2) / k, 0, 0])
  }

  /** For people who prefer no motion: it sits there, that is all. */
  private still() {
    this.look(true)
    const r = this.edge
    if (!r) return
    this.mind = this.wake(null)
    const { body } = this.mind
    const ground = (innerHeight - r.top) / this.unit
    this.mind.world = { ...this.mind.world, ground }
    for (let i = 0; i < 60; i++) body.step(STEP, ground)
    const paint = () => {
      if (!this.running) return
      if (this.renderer?.ready()) this.draw()
      else setTimeout(paint, 60)
    }
    paint()
  }

  private draw() {
    const { mind, model, renderer, glCanvas: g, fxCanvas: f, c2: c } = this
    const { body } = mind
    const r = this.edge!
    const k = this.unit
    const dpr = devicePixelRatio
    const ground = body.ground
    const page = (y: number) => innerHeight - y * k

    // The graphics chip needs a moment the first time. No shadow without an animal.
    if (!renderer?.ready()) return
    if (!this.seen) {
      this.seen = true
      if (!still()) {
        this.fx.add("burst", body.at, 0.8)
        mind.cue("open")
      }
    }

    // Light and shadow: when only the ground shadow/glow under feet is visible, use a compact positioned
    // canvas instead of clearing & compositing a full-screen 1440x800+ texture every frame (pixel-identical!).
    const wideFx = this.fx.busy || !!mind.thread || !!mind.lift || !!mind.chute || !!mind.mote || mind.holes.length > 0
    let fxLeft = 0
    let fxTop = 0
    let w: number
    let h: number
    if (wideFx) {
      w = Math.round(innerWidth * dpr)
      h = Math.round((mind.holes.length ? innerHeight : Math.min(innerHeight, Math.max(r.top + DOWN, page(ground) + DOWN))) * dpr)
    } else {
      const boxW = Math.max(180, Math.ceil(body.size.half * k * 4.8))
      const boxH = Math.max(40, Math.ceil(14 * k) + 8)
      fxLeft = Math.round(body.at[0] * k - boxW / 2)
      fxTop = Math.round(page(mind.world.ground) - 4)
      w = Math.round(boxW * dpr)
      h = Math.round(boxH * dpr)
    }
    if (f.width !== w || f.height !== h) {
      ;[f.width, f.height] = [w, h]
      f.style.width = `${w / dpr}px`
      f.style.height = `${h / dpr}px`
      this.stained = false
    }
    const nextFxTransform = wideFx ? "" : `translate3d(${fxLeft}px, ${fxTop}px, 0)`
    if (nextFxTransform !== this.lastFxTransform) {
      this.lastFxTransform = nextFxTransform
      f.style.transform = nextFxTransform
    }
    if (this.stained) c.clearRect(0, 0, w, h)
    this.stained = true
    this.fx.draw(
      c,
      mind,
      (x) => (x * k - fxLeft) * dpr,
      (y) => (page(y) - fxTop) * dpr,
      k * dpr,
    )

    // The animal.
    const ss = Math.min(this.fine, dpr >= 1.5 ? 1.5 : 2)
    const px = dpr * ss
    const [gw, gh] = [Math.round(VIEW.w * px), Math.round(VIEW.h * px)]
    if (g.width !== gw || g.height !== gh) {
      ;[g.width, g.height] = [gw, gh]
      g.style.width = `${gw / px}px`
      g.style.height = `${gh / px}px`
    }
    const left = Math.round(body.at[0] * k - VIEW.w / 2)
    // On its feet the picture stays put; only a leap takes it along.
    const lift = Math.max(0, (body.at[1] - ground) * k - 60)
    const bottom = Math.round(page(ground) - lift) + 40
    const nextGlTransform = `translate3d(${left}px, ${bottom - VIEW.h}px, 0)`
    if (nextGlTransform !== this.lastGlTransform) {
      this.lastGlTransform = nextGlTransform
      g.style.transform = nextGlTransform
    }
    model.begin([body.at[0], ground, 0])
    this.sp.draw(model, body, { wide: Math.min(1, mind.fear + (mind.act?.name === "chase" ? 0.4 : 0)) })
    renderer.clear()
    renderer.creature(
      model,
      { x: -left * px, y: (bottom - innerHeight) * px, zoom: k * px },
      { tint: this.sp.accent, body: mind.charge * 0.55, eyes: mind.charge * 0.8 },
    )
  }

  dispose() {
    this.pause()
    this.off.abort()
    this.eyes.disconnect()
    this.renderer?.dispose()
    CSS.highlights?.delete("otto-word")
    document.documentElement.classList.remove("over-animal", "holding-animal")
  }
}
