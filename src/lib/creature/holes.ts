/**
 * What the ways through a divider look like. Everything is drawn on its side: `x` leads through the
 * wall, `y` runs along it, in the units of the animals. One hole fits standing and lying dividers.
 */
import { clamp, lerp, smooth, span, TAU } from "./math"
import type { Hole } from "./walls"

type C2 = CanvasRenderingContext2D
type P = readonly [number, number]

/** Half as long as it is right now. */
const now = (h: Hole) => h.half * h.open * (1 - smooth(h.heal))
/** The same luck every time, for this hole. */
const luck = (h: Hole, i: number) => {
  const v = Math.sin(h.seed * 12.9898 + i * 78.233) * 43758.5453
  return v - Math.floor(v)
}

function trace(c: C2, points: readonly P[], close = true) {
  c.beginPath()
  points.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)))
  if (close) c.closePath()
}
function line(c: C2, points: readonly P[], color: string, w: number) {
  c.strokeStyle = color
  c.lineWidth = w
  trace(c, points, false)
  c.stroke()
}
/** The panels show through: what is in front of the wall on one side, what is behind it on the other. */
function clear(c: C2, h: Hole, path: () => void, y = 0) {
  c.save()
  c.translate(0, y)
  path()
  c.clip()
  c.fillStyle = h.near
  c.fillRect(-60, -90, 60, 180)
  c.fillStyle = h.far
  c.fillRect(0, -90, 60, 180)
  c.restore()
}
const lens = (c: C2, w: number, H: number) => () => {
  c.beginPath()
  c.moveTo(0, -H)
  c.quadraticCurveTo(w * 2, 0, 0, H)
  c.quadraticCurveTo(-w * 2, 0, 0, -H)
  c.closePath()
}
const oval = (c: C2, w: number, H: number) => () => {
  c.beginPath()
  c.ellipse(0, 0, w, Math.max(0.01, H), 0, 0, TAU)
}
/** An outline with teeth: every second point further out. */
function ragged(h: Hole, w: number, H: number, n: number, rough: number): P[] {
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * TAU
    const r = (i % 2 ? 1 : 1 - rough) * lerp(0.9, 1.08, luck(h, i))
    return [Math.sin(a) * w * r, Math.cos(a) * H * r] as P
  })
}

type Look = (c: C2, h: Hole, H: number, w: number, t: number, tint: string) => void

const LOOKS: Record<string, Look> = {
  /** Peeled back from the top, curling up. */
  lizard(c, h, H, w) {
    if (H < 0.5) return
    const [top, end] = [h.half, h.half - 2 * H]
    clear(c, h, () => (c.beginPath(), c.rect(-w - 0.6, end, 2 * w + 1.2, top - end)))
    line(c, [[-w, top], [w, top]], h.wall, 0.6)
    // The strip itself, rolled up like tape.
    const long = top - end
    const r = 2 + long * 0.07
    const roll: P[] = []
    for (let i = 0; i <= 26; i++) {
      const a = (i / 26) * TAU * (0.4 + long / 26)
      const q = r * (1 - (i / 26) * 0.62)
      roll.push([-r - w * 0.2 + Math.cos(a) * q, end + 0.4 + Math.sin(a) * q])
    }
    line(c, roll, "#e8dfc8", 2 * w * 0.62)
    line(c, roll, h.wall, 2 * w * 0.34)
  },

  /** Round, with the thread of the drill still in it. */
  owl(c, h, H, w) {
    if (H < 0.5) return
    clear(c, h, oval(c, w + 2.6, H))
    c.save()
    oval(c, w + 2.6, H)()
    c.clip()
    for (let i = 0; i < 7; i++) {
      const y = (((i + h.work * 0.4) / 7) % 1) * 2 * H - H
      line(c, [[-w - 3, y - 2], [w + 3, y + 2]], i % 2 ? "#8a673f66" : "#d9b27c55", 0.8)
    }
    c.restore()
    c.strokeStyle = "#b98d58"
    c.lineWidth = 1
    oval(c, w + 2.6, H)()
    c.stroke()
  },

  /** Cracks first, then a hole with splinters all around. */
  wolf(c, h, H, w) {
    const crack = h.work * (1 - h.heal)
    c.globalAlpha = 0.85 * (1 - h.open * 0.5)
    for (let i = 0; i < 9; i++) {
      const y = (luck(h, i) * 2 - 1) * h.half * 0.9
      const d = luck(h, i + 20) > 0.5 ? 1 : -1
      const long = crack * lerp(4, 11, luck(h, i + 40))
      line(c, [[0, y], [d * long * 0.4, y + long * 0.3], [d * long * 0.6, y - long * 0.1], [d * long, y + long * 0.4 * (luck(h, i + 60) - 0.3)]], "#d6ecff", 0.45)
    }
    c.globalAlpha = 1
    if (H < 0.5) return
    const edge = ragged(h, w + 3.4, H, 18, 0.32)
    clear(c, h, () => trace(c, edge))
    trace(c, edge)
    c.strokeStyle = "#cfe8ff"
    c.lineWidth = 0.55
    c.stroke()
    // Splinters that are still stuck.
    for (let i = 1; i < 18; i += 4) {
      const [x, y] = edge[i]
      trace(c, [[x, y], [x * 0.25, y * 0.72], [x * 0.8, y * 0.86]])
      c.fillStyle = "#cfe8ff55"
      c.fill()
    }
  },

  /** Torn paper, with the flaps pointing the way it went. */
  fox(c, h, H, w) {
    if (H < 0.5) {
      if (h.work > 0) line(c, [[-0.6, -1.5 * h.work], [0.3, 0], [-0.5, 1.6 * h.work]], "#efe8da", 0.6)
      return
    }
    const edge = ragged(h, w + 2.2, H, 14, 0.2)
    clear(c, h, () => trace(c, edge))
    for (let i = 0; i < 14; i++) {
      const [a, b] = [edge[i], edge[(i + 1) % 14]]
      const [mx, my] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
      const flap = lerp(3, 6.5, luck(h, i + 9)) * h.open * (1 - h.heal)
      trace(c, [a, [mx * 0.7 + flap, my * 0.9], b])
      c.fillStyle = i % 2 ? "#efe8da" : "#d5ccba"
      c.fill()
    }
  },

  /** Cut to ribbons, and swaying. */
  cat(c, h, H, w, t) {
    const heal = 1 - h.heal
    if (H > 0.5) clear(c, h, () => (c.beginPath(), c.rect(-w - 1.5, -H, 2 * w + 3, 2 * H)))
    // Four strips are left of it, hanging from the top.
    if (h.open > 0.02) {
      for (let i = 0; i < 4; i++) {
        const s = i - 1.5
        const apart = s * 3.1 * h.open * heal
        const long = 2 * h.half * lerp(1, lerp(0.62, 0.86, luck(h, i)), h.open * heal)
        const sway = Math.sin(t * 3.1 + i * 1.4) * 1.5 * h.open * heal
        const p: P[] = []
        for (let k = 0; k <= 8; k++) {
          const u = k / 8
          p.push([s * w * 0.42 + (apart + sway * u) * u, h.half - long * u])
        }
        line(c, p, i % 2 ? h.wall : "#b9c2d3", Math.max(0.9, w * 0.62))
      }
    }
    // The marks of the claws, white for a moment and never quite gone.
    const cut = h.work * 3
    for (let i = 0; i < 3; i++) {
      const k = clamp(cut - i)
      const fade = 1 - 0.65 * span(cut - i, 1, 1.9)
      if (k <= 0) continue
      c.globalAlpha = fade * heal
      const x = (i - 1) * (w + 2.4)
      line(c, [[x - 1.8, h.half * 0.95], [x + 1.8, lerp(h.half * 0.95, -h.half * 0.9, k)]], "#ffffff", 0.7)
      c.globalAlpha = 1
    }
  },

  /** Bricks. It was bricks all along. */
  trex(c, h, H, w) {
    const heal = 1 - h.heal
    const show = h.work * heal
    if (show > 0) {
      const [rows, high] = [Math.ceil((h.half * 2) / 4.4), 4.4]
      for (let i = -1; i <= rows; i++) {
        const y = -h.half + i * high
        const mid = y + high / 2
        if (Math.abs(mid) < H || Math.abs(mid) > h.half * 1.12) continue
        c.globalAlpha = Math.min(1, show * 2.4)
        const off = i & 1 ? 1.6 : -1.6
        for (const [k, x] of [-4.4 + off, off].entries()) {
          c.fillStyle = ["#a65a41", "#b96a4d", "#8d4a36"][Math.floor(luck(h, i * 3 + k + 5) * 3)]
          c.fillRect(x - w * 0.2, y + 0.35, 4, high - 0.7)
        }
      }
      c.globalAlpha = 1
    }
    if (H < 0.5) return
    // A stepped edge, one brick at a time.
    const step = (y: number, i: number) => (w + 2.2) * (i & 1 ? 1 : 0.6) * (Math.abs(y) > H * 0.8 ? 0.7 : 1)
    const edge: P[] = []
    const n = Math.max(2, Math.round((2 * H) / 4.4))
    for (let i = 0; i < n; i++) for (const y of [i, i + 1]) edge.push([step((y / n) * 2 * H - H, i), (y / n) * 2 * H - H])
    for (let i = n - 1; i >= 0; i--) for (const y of [i + 1, i]) edge.push([-step((y / n) * 2 * H - H, i + 1), (y / n) * 2 * H - H])
    clear(c, h, () => trace(c, edge))
  },

  /** Molten, dripping, and slowly cooling down. */
  dragon(c, h, H, w, t) {
    const hot = h.work * (1 - h.heal) * (1 - span(h.left, 0.3, 1.6) * 0.6)
    if (H > 0.5) clear(c, h, lens(c, w + 1.6, H))
    if (hot <= 0) return
    c.globalCompositeOperation = "lighter"
    const reach = Math.max(H, h.half * h.work * 0.8)
    for (const [wide, color, a] of [[5.5, "#ff4a12", 0.22], [2.6, "#ff8a2a", 0.55], [1.1, "#ffe08a", 0.9]] as const) {
      c.globalAlpha = a * hot * (0.88 + 0.12 * Math.sin(t * 13))
      c.strokeStyle = color
      c.lineWidth = wide
      if (H > 0.5) lens(c, w + 1.6, H)()
      else trace(c, [[0, -reach], [0, reach]], false)
      c.stroke()
    }
    c.globalCompositeOperation = "source-over"
    // Drops that hang from the upper edge, grow and let go.
    if (H > 2) {
      for (let i = 0; i < 4; i++) {
        const k = (t * 0.7 + luck(h, i)) % 1
        const x = (i - 1.5) * (w + 1) * 0.55
        const y = H * (0.86 - Math.abs(i - 1.5) * 0.12)
        c.globalAlpha = hot
        line(c, [[x, y], [x, y - 1 - k * 5]], "#ff9d3c", 0.9)
        c.fillStyle = "#ffd27a"
        c.beginPath()
        c.arc(x, y - 1 - k * 5, 0.9, 0, TAU)
        c.fill()
      }
    }
    c.globalAlpha = 1
  },

  /** A zip. Of course it was a zip. */
  snake(c, h, _H, w) {
    const heal = smooth(h.heal)
    const up = h.open * (1 - heal)
    const show = Math.min(1, h.work * 3) * (1 - span(h.heal, 0.85, 1))
    if (show <= 0) return
    const [a, b] = [-h.half, lerp(-h.half, h.half * 0.94, up)]
    const wide = (y: number) => (b - a < 0.5 ? 0 : Math.sin(span(y, a, b) * Math.PI) ** 0.8 * (w + 2.6) * Math.min(1, up * 1.6))
    const side = (d: 1 | -1) => Array.from({ length: 25 }, (_, i) => lerp(-h.half, h.half, i / 24)).map((y) => [d * (0.35 + wide(y)), y] as P)
    if (b - a > 0.5) clear(c, h, () => trace(c, [...side(1), ...side(-1).reverse()]))
    c.globalAlpha = show
    for (const d of [1, -1] as const) {
      const tape = side(d)
      line(c, tape.map(([x, y]) => [x + d * 1.3, y] as P), h.wall, 2.2)
      // Teeth, one from each side in turn.
      for (let i = 0; i < 24; i++) {
        const y = lerp(-h.half, h.half, (i + (d > 0 ? 0.25 : 0.75)) / 24)
        c.fillStyle = i % 2 ? "#e8d9a0" : "#c9b46a"
        c.fillRect(d * (0.35 + wide(y)) - (d > 0 ? 1.1 : 0.3), y - 0.3, 1.4, 0.62)
      }
    }
    // The slider, with its little tag.
    c.fillStyle = "#f2e3a8"
    c.fillRect(-1.7, b - 1, 3.4, 2.8)
    line(c, [[0, b - 0.6], [-1.6, b - 4.2]], "#f2e3a8", 0.9)
    c.globalAlpha = 1
  },

  /** A round lid on a hinge of silk. */
  spider(c, h, H, w) {
    const swing = smooth(h.open * (1 - smooth(h.heal)))
    if (h.work > 0) {
      // The thread, as far as it has gone round.
      const n = Math.ceil(40 * h.work)
      line(c, Array.from({ length: n + 1 }, (_, i) => [Math.sin((i / 20) * TAU) * (w + 1), Math.cos((i / 20) * TAU) * h.half * 0.97] as P), `rgba(235,235,245,${0.75 * (1 - h.heal)})`, 0.4)
    }
    if (H < 0.4) return
    clear(c, h, oval(c, w + 1, h.half * Math.min(1, swing * 3)))
    // The lid, seen from the side.
    c.save()
    c.translate(-w * 0.6, h.half * 0.96)
    c.rotate(-swing * 1.9)
    c.beginPath()
    c.ellipse(0, -h.half * 0.96, w * 0.95, h.half * 0.96, 0, 0, TAU)
    c.fillStyle = h.wall
    c.fill()
    c.strokeStyle = "rgba(235,235,245,.7)"
    c.lineWidth = 0.5
    c.stroke()
    for (let i = 1; i < 6; i++) line(c, [[-w * 0.8, -h.half * 0.32 * i], [w * 0.8, -h.half * 0.32 * i]], "rgba(235,235,245,.22)", 0.3)
    c.restore()
    for (let i = -1; i <= 1; i++) line(c, [[-w * 0.6 + i, h.half * 1.03], [-w * 0.6 - i * 0.6, h.half * 0.9]], "rgba(245,245,250,.8)", 0.35)
  },

  /** Three bites. */
  frog(c, h, _H, w) {
    const r = h.half * 0.46 * (1 - smooth(h.heal))
    const bites = [0.52, -0.52, 0].slice(0, Math.floor(h.work))
    for (const b of bites) {
      const y = b * h.half * 1.08
      const edge = Array.from({ length: 48 }, (_, i) => {
        const a = (i / 48) * TAU
        const q = 1 - 0.16 * Math.abs(Math.sin(a * 4))
        return [Math.cos(a) * (w + 3.4) * q, y + Math.sin(a) * r * q] as P
      })
      // The filling shows where the teeth went in.
      trace(c, edge)
      c.strokeStyle = "#7de0b4"
      c.lineWidth = 1.5
      c.stroke()
    }
    for (const b of bites) clear(c, h, oval(c, w + 2.6, r * 0.94), b * h.half * 1.08)
  },

  /** A tunnel, painted on. */
  octopus(c, h, H, w, t) {
    if (H < 0.4) return
    const W = lerp(w, w + 6.5, h.open)
    const blot = Array.from({ length: 30 }, (_, i) => {
      const a = (i / 30) * TAU
      const q = 1 + 0.07 * Math.sin(a * 5 + h.seed) + 0.04 * Math.sin(a * 9 - t * 1.5)
      return [Math.cos(a) * W * q, Math.sin(a) * H * q] as P
    })
    trace(c, blot)
    c.fillStyle = "#1c0f2e"
    c.fill()
    c.strokeStyle = "#9a63cf"
    c.lineWidth = 0.9
    c.stroke()
    c.save()
    trace(c, blot)
    c.clip()
    // It goes in a long way.
    for (let i = 1; i < 5; i++) {
      const k = (i / 5 + t * 0.12) % 1
      c.globalAlpha = 0.8 * Math.sin(k * Math.PI)
      c.strokeStyle = "#b07be0"
      c.lineWidth = 0.6
      oval(c, W * (1 - k), H * (1 - k))()
      c.stroke()
    }
    c.restore()
    c.globalAlpha = 1
    // Wet paint.
    for (let i = 0; i < 4; i++) {
      const x = (i - 1.5) * W * 0.42
      const long = lerp(2, 7, luck(h, i)) * span(h.age, 0.8, 3) * (1 - h.heal)
      line(c, [[x, -H * 0.86], [x, -H * 0.86 - long]], "#7a45ad", 1.1)
    }
  },

  /** Inside the bubble there is no wall, only a few buds of one. */
  axolotl(c, h, H, w, t) {
    if (H < 0.4) return
    const [W, wob] = [H * 0.82, 0.03 * Math.sin(t * 5)]
    clear(c, h, () => (c.beginPath(), c.rect(-w - 0.8, -H * 0.97, 2 * w + 1.6, H * 1.94)))
    const popped = span(h.heal, 0, 0.12)
    if (popped < 1) {
      c.globalAlpha = 1 - popped
      const g = c.createRadialGradient(-W * 0.3, H * 0.35, H * 0.1, 0, 0, H * 1.05)
      g.addColorStop(0, "rgba(255,255,255,.04)")
      g.addColorStop(0.78, "rgba(190,225,255,.08)")
      g.addColorStop(0.92, "rgba(251,163,186,.34)")
      g.addColorStop(1, "rgba(190,240,255,.6)")
      c.fillStyle = g
      oval(c, W * (1 + wob + popped * 0.3), H * (1 - wob + popped * 0.3))()
      c.fill()
      c.strokeStyle = "rgba(235,248,255,.75)"
      c.lineWidth = 0.4
      c.stroke()
      c.strokeStyle = "rgba(255,255,255,.8)"
      c.lineWidth = 0.9
      c.beginPath()
      c.ellipse(0, 0, W * 0.78, H * 0.8, 0, 1.9, 2.6)
      c.stroke()
      c.globalAlpha = 1
    }
    // It grows back, as everything about an axolotl does.
    if (h.heal > 0) {
      c.globalAlpha = 1 - span(h.heal, 0.8, 1)
      for (const d of [1, -1]) {
        c.fillStyle = "#fba3ba"
        c.beginPath()
        c.ellipse(0, d * H, w * 1.1, 1.9, 0, 0, TAU)
        c.fill()
        for (const s of [-1, 0, 1]) line(c, [[s * w * 0.6, d * H], [s * (w + 1.4), d * (H - 2.6)]], "#ffc9d6", 0.6)
      }
      c.globalAlpha = 1
    }
  },

  /** Frozen through, then in pieces. */
  penguin(c, h, H, w) {
    const cold = h.work * (1 - h.heal)
    if (cold > 0) {
      c.globalAlpha = cold
      const reach = h.half * h.work * 1.08
      line(c, [[0, -reach], [0, reach]], "#bfe9ff", 2 * w)
      line(c, [[-w * 0.4, -reach], [-w * 0.4, reach]], "#ffffff", 0.7)
      // Ferns of frost.
      for (let i = 0; i < 12; i++) {
        const y = ((i + luck(h, i) * 0.8) / 12) * 2 * reach - reach
        const d = i % 2 ? 1 : -1
        const long = lerp(2.5, 7, luck(h, i + 30)) * h.work
        const tip: P = [d * (w + long), y + long * 0.5]
        line(c, [[d * w, y], tip], "#d8f3ff", 0.4)
        for (const k of [0.4, 0.7]) line(c, [[d * (w + long * k), y + long * 0.5 * k], [d * (w + long * (k + 0.12)), y + long * 0.5 * k - 1.6]], "#d8f3ff", 0.3)
      }
      c.globalAlpha = 1
    }
    if (H < 0.5) return
    const edge = ragged(h, w + 2.8, H, 16, 0.24)
    clear(c, h, () => trace(c, edge))
    trace(c, edge)
    c.strokeStyle = "#e6f8ff"
    c.lineWidth = 0.7
    c.stroke()
    // Icicles at the top.
    for (let i = 0; i < 4; i++) {
      const x = (i - 1.5) * (w + 2) * 0.42
      const y = H * (0.92 - Math.abs(i - 1.5) * 0.1)
      trace(c, [[x - 0.8, y], [x + 0.8, y], [x, y - lerp(3, 7, luck(h, i + 3))]])
      c.fillStyle = "#d8f3ffcc"
      c.fill()
    }
  },

  /** Bamboo, and less of it all the time. */
  panda(c, h, H, w) {
    const green = h.work * (1 - span(h.heal, 0.75, 1))
    if (H > 0.4) clear(c, h, () => (c.beginPath(), c.rect(-w - 1.2, -H, 2 * w + 2.4, 2 * H)))
    if (green <= 0) return
    c.globalAlpha = green
    const node = 6.2
    for (const d of [1, -1]) {
      const [a, b] = [H, h.half * 1.15]
      if (b - a < 0.4) continue
      c.fillStyle = "#6fae45"
      c.fillRect(-w - 0.5, Math.min(d * a, d * b), 2 * w + 1, b - a)
      c.fillStyle = "#a9d873"
      c.fillRect(-w * 0.5, Math.min(d * a, d * b), w * 0.5, b - a)
      for (let y = Math.ceil(a / node) * node; y < b; y += node) line(c, [[-w - 1, d * y], [w + 1, d * y]], "#4d8230", 0.9)
      // Tooth marks where it has been.
      if (H > 0.4) {
        c.fillStyle = h.near
        for (const x of [-w * 0.6, w * 0.6]) {
          c.beginPath()
          c.arc(x, d * a, w * 0.62, 0, TAU)
          c.fill()
        }
      }
      // A leaf or two.
      for (const s of [1, -1]) {
        const y = d * lerp(a, b, 0.72)
        c.fillStyle = s > 0 ? "#7cc45a" : "#5f9f40"
        c.beginPath()
        c.moveTo(s * w, y)
        c.quadraticCurveTo(s * (w + 5), y + 2.6, s * (w + 8), y - 1.4)
        c.quadraticCurveTo(s * (w + 4), y - 1.2, s * w, y)
        c.fill()
      }
    }
    c.globalAlpha = 1
  },

  /** The front door of a burrow. */
  bunny(c, h, H, w, t) {
    if (H < 0.4) return
    const edge = ragged(h, w + 3, H, 20, 0.1)
    trace(c, edge.map(([x, y]) => [x * 1.35, y * 1.1] as P))
    c.fillStyle = "#6b4a2e"
    c.fill()
    clear(c, h, () => trace(c, edge))
    for (let i = 0; i < 20; i += 2) {
      c.fillStyle = i % 4 ? "#8a6240" : "#573a22"
      c.beginPath()
      c.arc(edge[i][0] * 1.18, edge[i][1] * 1.05, lerp(0.7, 1.5, luck(h, i)), 0, TAU)
      c.fill()
    }
    // Grass moves in quickly.
    const grown = span(h.age, 1.1, 2.4) * (1 - h.heal)
    for (let i = 0; i < 9; i++) {
      const a = (i / 8 - 0.5) * 2.4
      const [x, y] = [Math.sin(a) * (w + 3) * 1.3, Math.cos(a) * H * 1.08]
      const lean = Math.sin(t * 2 + i) * 0.7
      line(c, [[x, y], [x + a * 1.2 + lean, y + lerp(2, 4.2, luck(h, i + 50)) * grown]], i % 2 ? "#7cc45a" : "#5f9f40", 0.6)
    }
    if (grown > 0.6) {
      const y = H * 1.08 + 4.6 * grown
      line(c, [[0, H * 1.05], [0.3, y]], "#5f9f40", 0.5)
      for (let i = 0; i < 5; i++) {
        c.fillStyle = "#f6d3e6"
        c.beginPath()
        c.arc(0.3 + Math.cos((i / 5) * TAU) * 1.1, y + Math.sin((i / 5) * TAU) * 1.1, 0.8, 0, TAU)
        c.fill()
      }
      c.fillStyle = "#ffd75e"
      c.beginPath()
      c.arc(0.3, y, 0.7, 0, TAU)
      c.fill()
    }
  },
}

export const HAS_LOOK = Object.keys(LOOKS)

/** `sx` and `sy` turn units into canvas pixels, `k` is pixels per unit. */
export function drawHole(c: C2, h: Hole, sx: (x: number) => number, sy: (y: number) => number, k: number, t: number, tint: string) {
  const { slab: s, way } = h
  c.save()
  if (s.upright) c.setTransform(way * k, 0, 0, -k, sx(s.at), sy(h.at))
  else c.setTransform(0, -way * k, k, 0, sx(h.at), sy(s.at))
  c.lineCap = "round"
  c.lineJoin = "round"
  ;(LOOKS[h.by] ?? LOOKS.bunny)(c, h, now(h), s.thick / 2, t, tint)
  c.restore()
}
