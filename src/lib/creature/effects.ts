/** Light, dust and shadow around the animal, on a plain 2D canvas. */
import { inSmallSteps } from "../motionStyle"
import type { Chute } from "./cloth"
import { clamp, dot as along, norm, type V3 } from "./math"
import type { Fx, Mind, Mote } from "./mind"

interface Bit {
  kind: Fx
  x: number
  y: number
  vx: number
  vy: number
  age: number
  life: number
  r: number
}

type C2 = CanvasRenderingContext2D

const LIFE: Record<Fx, number> = { spark: 0.6, burst: 0.8, dust: 0.55, print: 1.5, ring: 0.7, fire: 0.42, smoke: 1.1, bubble: 1.9, ink: 1.5, balloon: 3.2 }

/** A soft dot of light, drawn once per colour. */
const dots = new Map<string, HTMLCanvasElement>()
function dot(color: string) {
  let c = dots.get(color)
  if (!c) {
    c = document.createElement("canvas")
    c.width = c.height = 64
    const x = c.getContext("2d")!
    const g = x.createRadialGradient(32, 32, 0, 32, 32, 32)
    g.addColorStop(0, color)
    g.addColorStop(0.25, `${color}99`)
    g.addColorStop(1, `${color}00`)
    x.fillStyle = g
    x.fillRect(0, 0, 64, 64)
    dots.set(color, c)
  }
  return c
}

export class Effects {
  private bits: Bit[] = []
  constructor(public tint: string) {}

  add(kind: Fx, p: V3, amount = 1, dir: V3 = [0, 0, 0]) {
    const put = (vx: number, vy: number, r: number, life = 1) => {
      if (this.bits.length < 220) this.bits.push({ kind, x: p[0], y: p[1], vx, vy, age: 0, life: LIFE[kind] * life, r })
    }
    const any = (a: number, b: number) => a + Math.random() * (b - a)
    switch (kind) {
      case "burst":
        for (let i = 0; i < 16 * amount; i++) {
          const a = any(0, Math.PI * 2)
          const v = any(20, 90) * amount
          put(Math.cos(a) * v, Math.sin(a) * v + 30, any(0.5, 1.2), any(0.6, 1.2))
        }
        break
      case "dust":
        for (let i = 0; i < 2 + amount * 6; i++) put(any(-1, 1) * 36 * amount, any(2, 16), any(0.8, 2) * (0.6 + amount * 0.5), any(0.7, 1.2))
        break
      case "fire":
        for (let i = 0; i < 2; i++) put(dir[0] * any(70, 125), dir[1] * 90 + any(-12, 16), any(1.2, 2.6) * amount, any(0.7, 1.2))
        break
      case "ink":
        put(dir[0] * any(4, 40), any(-10, 26), any(2, 5.5), any(0.7, 1.3))
        break
      case "bubble":
        put(any(-6, 8), any(10, 22), any(0.6, 1.5), any(0.7, 1.2))
        break
      case "balloon":
        put(any(-8, 8), 34, 1)
        break
      case "smoke":
        put(any(-3, 3), any(7, 12), any(1.2, 2))
        break
      case "spark":
        put(any(-4, 4), any(-4, 4), any(0.5, 0.9) * amount)
        break
      default:
        put(0, 0, amount)
    }
  }

  get busy() {
    return this.bits.length > 0
  }
  /** Fire, ink and the like: worth every picture, even in stop-motion. */
  get vivid() {
    return this.bits.some((b) => b.kind === "fire" || b.kind === "ink" || b.kind === "burst")
  }

  step(dt: number) {
    inSmallSteps(dt, (h) => this.move(h))
  }
  private move(dt: number) {
    for (const b of this.bits) {
      b.age += dt
      const drag = Math.exp(-(b.kind === "burst" ? 2.4 : b.kind === "ink" || b.kind === "dust" ? 4 : b.kind === "fire" ? 2 : 0.4) * dt)
      b.vx *= drag
      b.vy = b.vy * drag + (b.kind === "burst" ? -110 : b.kind === "fire" ? 40 : b.kind === "bubble" ? 6 : b.kind === "balloon" ? 30 : 0) * dt
      b.x += (b.vx + (b.kind === "bubble" ? Math.sin(b.age * 6 + b.r * 9) * 5 : 0)) * dt
      b.y += b.vy * dt
    }
    this.bits = this.bits.filter((b) => b.age < b.life)
  }

  /** `sx` and `sy` turn units into canvas pixels, `k` is pixels per unit. */
  draw(c: C2, m: Mind, sx: (x: number) => number, sy: (y: number) => number, k: number) {
    const { body } = m
    const edge = Math.round(sy(m.world.ground))
    // The shadow lies on the face of the box, right under the feet.
    const up = Math.max(0, body.at[1] - m.world.ground - body.size.tall * 0.3)
    const near = clamp(1 - up / 60)
    const w = body.size.half * k * (0.95 + up * 0.012)
    c.save()
    c.beginPath()
    c.rect(0, edge, c.canvas.width, 12 * k)
    c.clip()
    c.translate(sx(body.at[0]), edge)
    c.scale(w / 32, (3.4 * k) / 32)
    c.globalAlpha = (m.perched ? 0.45 : 0.75) * near * near
    c.drawImage(dot("#000000"), -32, -32)
    if (m.charge > 0.02) {
      c.globalCompositeOperation = "lighter"
      c.globalAlpha = 0.4 * near * m.charge
      c.scale(1.5, 2)
      c.drawImage(dot(this.tint), -32, -32)
    }
    c.restore()

    if (m.thread) {
      c.strokeStyle = "rgba(235,235,245,.38)"
      c.lineWidth = Math.max(1, 0.35 * k)
      c.beginPath()
      c.moveTo(sx(body.at[0]), sy(body.at[1] + 2))
      c.lineTo(sx(m.thread[0]), 0)
      c.stroke()
    }

    if (m.lift?.by === "balloon") this.balloon(c, sx(body.at[0]), sy(body.at[1] + 4), sx(body.at[0] - clamp(body.v[0] / 9, -7, 7)), sy(body.at[1] + 12 + 22 * m.lift.full), m.lift.full, k)
    if (m.chute) this.canopy(m.chute, c, sx, sy, k)

    const glow = (color: string, x: number, y: number, r: number, a: number) => {
      c.globalAlpha = clamp(a)
      c.drawImage(dot(color), x - r, y - r, r * 2, r * 2)
    }
    c.save()
    for (const b of this.bits) {
      const t = b.age / b.life
      const [x, y] = [sx(b.x), sy(b.y)]
      const lit = b.kind !== "dust" && b.kind !== "ink" && b.kind !== "smoke" && b.kind !== "bubble" && b.kind !== "balloon"
      c.globalCompositeOperation = lit ? "lighter" : "source-over"
      switch (b.kind) {
        case "print": {
          const a = (1 - t) ** 2 * b.r
          c.globalAlpha = a
          c.fillStyle = this.tint
          c.fillRect(x - 2.6 * k, sy(b.y) - 0.5, 5.2 * k, Math.max(1, 0.7 * k))
          glow(this.tint, x, sy(b.y), 5 * k, a * 0.5)
          break
        }
        case "ring":
          c.globalAlpha = (1 - t) * 0.5
          c.strokeStyle = this.tint
          c.lineWidth = Math.max(1, 0.5 * k)
          c.beginPath()
          c.arc(x, y, (3 + t * 24 * b.r) * k, 0, Math.PI * 2)
          c.stroke()
          break
        case "fire":
          glow(t < 0.3 ? "#fff2b0" : t < 0.6 ? "#ffa63d" : "#e8432a", x, y, b.r * (1.4 + t * 2.6) * k, (1 - t) * 0.85)
          break
        case "balloon":
          c.globalAlpha = Math.min(1, (1 - t) * 2)
          this.balloon(c, x, y + 20 * k, x + Math.sin(b.age * 3) * 2 * k, y, 1, k)
          break
        case "ink":
          glow("#1d1428", x, y, b.r * (0.7 + t * 1.5) * k, (1 - t) * 0.9)
          break
        case "dust":
        case "smoke":
          glow("#b9b9c4", x, y, b.r * (0.8 + t * 1.6) * k, (1 - t) * 0.28)
          break
        case "bubble":
          c.globalAlpha = Math.min(1, (1 - t) * 4) * 0.65
          c.strokeStyle = "#dff2ff"
          c.lineWidth = Math.max(0.8, 0.28 * k)
          c.beginPath()
          c.arc(x, y, b.r * k, 0, Math.PI * 2)
          c.stroke()
          c.fillStyle = "#fff"
          c.fillRect(x - b.r * k * 0.5, y - b.r * k * 0.55, 0.45 * k, 0.45 * k)
          break
        default:
          glow(this.tint, x, y, b.r * 2.6 * k, 1 - t)
          glow("#ffffff", x, y, b.r * 0.9 * k, 1 - t)
      }
    }
    if (m.mote) this.mote(m.mote, glow, c, sx, sy, k)
    c.restore()
  }

  /** On a string from (x, y), with its middle at (bx, by). */
  private balloon(c: C2, x: number, y: number, bx: number, by: number, full: number, k: number) {
    const r = (2 + 7.5 * full) * k
    c.save()
    c.strokeStyle = "rgba(235,235,245,.55)"
    c.lineWidth = Math.max(0.8, 0.3 * k)
    c.beginPath()
    c.moveTo(x, y)
    c.quadraticCurveTo((x + bx) / 2 + 1.5 * k, (y + by + r) / 2, bx, by + r * 1.15)
    c.stroke()
    const g = c.createRadialGradient(bx - r * 0.35, by - r * 0.45, r * 0.05, bx, by, r * 1.25)
    g.addColorStop(0, "#ffffff")
    g.addColorStop(0.25, this.tint)
    g.addColorStop(1, `${this.tint}b0`)
    c.fillStyle = g
    c.beginPath()
    c.ellipse(bx, by, r * 0.92, r * 1.12, 0, 0, Math.PI * 2)
    c.moveTo(bx - r * 0.16, by + r * 1.28)
    c.lineTo(bx, by + r * 1.06)
    c.lineTo(bx + r * 0.16, by + r * 1.28)
    c.fill()
    c.restore()
  }

  private canopy(chute: Chute, c: C2, sx: (x: number) => number, sy: (y: number) => number, k: number) {
    const at = (p: V3) => [sx(p[0]), sy(p[1] - p[2] * 0.3)] as const
    c.save()
    c.globalAlpha = chute.alpha
    c.lineJoin = "round"
    if (chute.over < 0) {
      c.strokeStyle = "rgba(228,228,236,.5)"
      c.lineWidth = Math.max(0.6, 0.22 * k)
      c.beginPath()
      for (const i of chute.lines) {
        c.moveTo(...at(chute.p[i]))
        c.lineTo(...at(chute.hook))
      }
      c.stroke()
    }
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(this.tint.slice(i, i + 2), 16))
    const sun = norm([-0.35, 0.8, 0.5])
    c.lineWidth = Math.max(0.6, 0.25 * k)
    for (const q of chute.patches()) {
      const d = along(q.n, sun)
      const l = 0.42 + 0.58 * Math.abs(d)
      const [R, G, B] = q.stripe % 2 ? [242, 238, 230] : [r, g, b]
      c.fillStyle = c.strokeStyle = `rgb(${R * l},${G * l},${B * l})`
      c.beginPath()
      q.c.forEach((p, i) => (i ? c.lineTo(...at(p)) : c.moveTo(...at(p))))
      c.closePath()
      c.fill()
      c.stroke()
    }
    c.restore()
  }

  private mote(m: Mote, glow: (color: string, x: number, y: number, r: number, a: number) => void, c: C2, sx: (x: number) => number, sy: (y: number) => number, k: number) {
    const fly = m.kind === "fly"
    const pulse = fly ? 0.35 + 0.65 * Math.max(0, Math.sin(m.age * 4.2)) : 0.85 + 0.15 * Math.sin(m.age * 20)
    c.globalCompositeOperation = "lighter"
    const [x, y] = [sx(m.p[0]), sy(m.p[1])]
    glow(fly ? "#d9ef7a" : this.tint, x, y, (fly ? 5 : 8) * k, pulse * 0.8)
    glow("#ffffff", x, y, (fly ? 1.3 : 2.6) * k, pulse)
  }
}
