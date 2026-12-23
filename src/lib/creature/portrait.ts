/** Pictures of animals that are not on stage: for menus and for the taskbar. */
import { getCalmLevel } from "../calm"
import { motionFrameDelayMs } from "../motionStyle"
import { type Body, calm, type Intent } from "./body"
import { add, lerp } from "./math"
import { Model } from "./model"
import { Renderer } from "./render"
import { type Species, speciesOf } from "./species"

const SIZE = 384
let shared: { canvas: OffscreenCanvas; renderer: Renderer } | null = null
let users = 0
let closing = 0 as unknown as ReturnType<typeof setTimeout>

/** One drawing desk for all pictures, cleared away when nobody needs it. */
export async function desk<T>(use: (d: { canvas: OffscreenCanvas; renderer: Renderer }) => Promise<T> | T): Promise<T | null> {
  clearTimeout(closing)
  users++
  try {
    if (!shared || shared.renderer.gl.isContextLost()) {
      const canvas = new OffscreenCanvas(SIZE, SIZE)
      shared = { canvas, renderer: new Renderer(canvas) }
    }
    const d = shared
    while (!d.renderer.ready()) await new Promise((r) => setTimeout(r, 30))
    return await use(d)
  } catch (e) {
    console.warn("No picture:", e)
    return null
  } finally {
    if (!--users) {
      closing = setTimeout(() => {
        shared?.renderer.dispose()
        shared = null
      }, 20_000)
    }
  }
}

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

/** Draws into a box of `w` × `h` pixels whose middle shows the point (x, y), `zoom` pixels per unit. */
export function snap(
  d: { canvas: OffscreenCanvas; renderer: Renderer },
  c: Context,
  sp: Species,
  model: Model,
  body: Body,
  view: { x: number; y: number; zoom: number; w: number; h: number },
  glow = 0,
) {
  // Exactly twice as fine: then every pixel is the average of four, with nothing skipped.
  const ss = 2
  model.begin([body.at[0], 0, 0])
  sp.draw(model, body, { wide: 0 })
  d.renderer.clear()
  const z = view.zoom * ss
  d.renderer.creature(model, { x: (view.w * ss) / 2 - view.x * z, y: (view.h * ss) / 2 - view.y * z, zoom: z }, { tint: sp.accent, body: glow * 0.55, eyes: glow * 0.8 })
  c.imageSmoothingQuality = "high"
  c.drawImage(d.canvas, 0, SIZE - view.h * ss, view.w * ss, view.h * ss, 0, 0, view.w, view.h)
}

export type Mood = "idle" | "thinking" | "working" | "asking"
export interface PortraitOptions {
  /** Moves. Without it the picture is drawn once. */
  live?: boolean
  mood?: () => Mood
  /** All of the animal instead of head and shoulders on a disc. */
  whole?: boolean
  /** No pictures on this computer. */
  onFail?: () => void
}

/** Pictures that do not move are only ever drawn once. */
const album = new Map<string, OffscreenCanvas>()

function pose(mood: Mood, t: number, body: Body): Intent {
  const c: Intent = { ...calm(), yaw: 0.8, ears: 0.5, tense: 0.4 }
  const { head } = body
  if (mood === "thinking") {
    // Up there somewhere is the answer.
    c.gaze = add(head, [30 + Math.sin(t * 0.9) * 40, 46, 60])
    c.tilt = 0.28 * Math.sin(t * 0.8)
    c.ears = 0.3 + 0.4 * Math.sin(t * 1.7)
    c.lids = 0.8
  } else if (mood === "working") {
    c.gaze = add(head, [30 + Math.sin(t * 3.4) * 26, -30, 50])
    c.tilt = 0.08 * Math.sin(t * 6.8)
    c.ears = 0.8
    c.tense = 0.9
  } else if (mood === "asking") {
    c.yaw = 1.15
    c.gaze = add(head, [0, 2, 130])
    c.tilt = 0.4 * Math.sign(Math.sin(t * 1.3))
    c.ears = 1
    c.tense = 0.7
  } else {
    c.gaze = add(head, [Math.sin(t * 0.7) * 60 + Math.sin(t * 0.31) * 40, 8, 110])
    c.tilt = Math.sin(t * 0.9) * 0.18
  }
  if (t % 3.1 > 2.98) c.lids = 0
  return c
}

/** Keeps a portrait on a canvas. Returns how to stop. */
const reducedMotion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null
const motionDisabled = () => Boolean(reducedMotion?.matches) || document.documentElement.dataset.animations === "off"

export function drawPortrait(el: HTMLCanvasElement, animal: string, o: PortraitOptions = {}): () => void {
  let on = true
  let rafId = 0
  let timerId: ReturnType<typeof setTimeout> | null = null
  let wakeWaiter: (() => void) | null = null
  const clearScheduled = () => {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    if (timerId !== null) {
      clearTimeout(timerId)
      timerId = null
    }
    if (wakeWaiter) {
      const fn = wakeWaiter
      wakeWaiter = null
      fn()
    }
  }
  const waitMs = (ms: number) =>
    new Promise<void>((resolve) => {
      if (!on) return resolve()
      wakeWaiter = resolve
      timerId = setTimeout(() => {
        timerId = null
        wakeWaiter = null
        resolve()
      }, ms)
    })
  const waitRaf = () =>
    new Promise<number>((resolve) => {
      if (!on) return resolve(performance.now())
      wakeWaiter = () => resolve(performance.now())
      rafId = requestAnimationFrame((ts) => {
        rafId = 0
        wakeWaiter = null
        resolve(ts)
      })
    })
  const waitUntilActive = () =>
    new Promise<void>((resolve) => {
      if (!on || (!document.hidden && !motionDisabled())) return resolve()
      const done = () => {
        if (on && (document.hidden || motionDisabled())) return
        cleanup()
        resolve()
      }
      const mo = new MutationObserver(done)
      const cleanup = () => {
        document.removeEventListener("visibilitychange", done)
        mo.disconnect()
        if (wakeWaiter === abort) wakeWaiter = null
      }
      const abort = () => {
        cleanup()
        resolve()
      }
      wakeWaiter = abort
      document.addEventListener("visibilitychange", done)
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-animations"] })
    })

  // The element may still be scaling in, so ask for its layout size.
  const px = Math.min(SIZE / 2, Math.round(el.offsetWidth * devicePixelRatio) || 40)
  const sp = speciesOf(animal)
  const c = el.getContext("2d")!
  const startStill = !o.live || motionDisabled()
  const page = `${animal} ${px} ${o.whole ? 1 : 0} ${o.mood?.() ?? "idle"}`
  const known = startStill && album.get(page)
  if (known) {
    el.width = el.height = px
    c.drawImage(known, 0, 0)
    return () => {}
  }
  void desk(async (d) => {
    const body = sp.make(0, 0.55)
    const model = new Model(sp.coats)
    const tall = Math.max(12, Math.min(19, body.size.tall * 0.86))
    const near = { x: lerp(body.at[0], body.nose[0], 0.72), y: lerp(body.at[1], body.head[1], 0.8), zoom: px / tall }
    const span = Math.max(body.size.half * 2.5, body.size.tall * 1.35)
    const view = o.whole ? { x: body.at[0], y: Math.min(span * 0.44, body.size.tall * 0.52), zoom: px / span } : near
    const draw = () => {
      if (el.width !== px) el.width = el.height = px
      c.clearRect(0, 0, px, px)
      c.save()
      if (!o.whole) {
        c.beginPath()
        c.arc(px / 2, px / 2, px / 2 - 0.5, 0, Math.PI * 2)
        c.fillStyle = `${sp.accent}26`
        c.fill()
        c.clip()
      }
      snap(d, c, sp, model, body, { ...view, w: px, h: px })
      c.restore()
    }
    const mood = () => o.mood?.() ?? "idle"
    if (!o.live) {
      body.want = pose(mood(), 1, body)
      for (let i = 0; i < 90; i++) body.step(1 / 120, 0)
      if (!on) return true
      draw()
      const copy = new OffscreenCanvas(px, px)
      copy.getContext("2d")!.drawImage(el, 0, 0)
      if (album.size > 60) album.clear()
      album.set(page, copy)
      return true
    }
    // Paint one crisp initial pose right away (also serves as the still frame when animations are off).
    body.want = pose(mood(), 1, body)
    for (let i = 0; i < 45; i++) body.step(1 / 120, 0)
    if (!on) return true
    if (el.checkVisibility()) draw()

    let last = performance.now()
    const from = last
    while (on) {
      if (document.hidden || motionDisabled()) {
        await waitUntilActive()
        last = performance.now()
        if (!on) break
      }
      if (!el.checkVisibility()) {
        await waitMs(250)
        last = performance.now()
        continue
      }
      // Timer-pace between draws instead of waking 60Hz VSync only to discard frames.
      const level = getCalmLevel()
      const m = mood()
      const gap = motionFrameDelayMs({ tier: m === "idle" ? "portrait" : "portraitActive", calmLevel: level })
      await waitMs(gap)
      if (!on || document.hidden || motionDisabled()) continue
      const now = await waitRaf()
      if (!on || document.hidden || motionDisabled() || !el.checkVisibility()) {
        last = now
        continue
      }
      if (d.renderer.gl.isContextLost()) throw new Error("context lost")
      body.want = pose(mood(), (now - from) / 1000, body)
      for (let n = Math.min(20, Math.round((now - last) / 8.33)); n > 0; n--) body.step(1 / 120, 0)
      last = now
      if (on) draw()
    }
    return true
  }).then((ok) => {
    if (!ok && on) o.onFail?.()
  })
  return () => {
    on = false
    clearScheduled()
  }
}
