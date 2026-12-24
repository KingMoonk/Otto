/** Turns what is on the page into ground: lines of text, bubbles, cards and buttons. */
import { FLOOR, type Side, type Surface } from "./land"

/** In CSS pixels, y downwards. */
export interface Spot {
  id: number
  kind: Surface["kind"]
  x0: number
  x1: number
  y: number
  y1: number
  /** What it belongs to, to notice when that moves. */
  el: Element
  top: number
  words?: Text[]
}

const SOLID = "[data-solid],pre,table,img,button,[role=tab]"
/** Lines of text belong to one of these, however many spans they are made of. */
const BLOCK = "p,li,pre,h1,h2,h3,h4,h5,td,th,button,blockquote,label,summary,.cm-line,[role=tab],[data-solid]"
/** Not ground: what floats on top, what is typed into, and what only decorates. */
const SKIP = "header,textarea,input,select,svg,canvas,video,iframe,script,style,[aria-hidden=true],[role=dialog],[data-spider-ui],[data-otto-decor],[data-otto-composer],.cm-gutters,.xterm"
const ids = new WeakMap<object, number>()
let next = FLOOR + 1
/** The same line of the same paragraph keeps its number for as long as it exists. */
export function idOf(o: object, line: number) {
  let id = ids.get(o)
  if (!id) ids.set(o, (id = next++))
  return id * 1000 + line
}

export interface Clip {
  x0: number
  x1: number
  y0: number
  y1: number
}

/**
 * Everything inside `clip` that an animal could stand on. Goes down the page and
 * turns back wherever nothing can be seen, so a long chat costs no more than the
 * part of it on screen, and lists that scroll end where their box ends.
 */
export function scan(root: Element, clip: Clip): Spot[] {
  const out: Spot[] = []
  const range = document.createRange()
  const lines = new Map<Element, Spot[]>()
  let elements = 2600
  let texts = 700

  const letters = (text: Text, block: Element, c: Clip) => {
    const mine = lines.get(block) ?? lines.set(block, []).get(block)!
    range.selectNodeContents(text)
    for (const r of range.getClientRects()) {
      if (r.width < 2 || r.bottom <= c.y0 || r.top >= c.y1 || r.right <= c.x0 || r.left >= c.x1) continue
      // Feet rest on the letters, not on the empty space above them.
      const y = r.top + r.height * 0.24
      if (y < c.y0 || y > c.y1) continue
      const [x0, x1] = [Math.max(c.x0, r.left), Math.min(c.x1, r.right)]
      const line = mine.find((l) => Math.abs(l.y - y) < 7)
      if (line) {
        line.x0 = Math.min(line.x0, x0)
        line.x1 = Math.max(line.x1, x1)
        if (line.words!.at(-1) !== text) line.words!.push(text)
      } else mine.push({ id: 0, kind: "text", x0, x1, y, y1: r.bottom, el: block, top: 0, words: [text] })
    }
  }

  const visit = (el: Element, c: Clip, block: Element) => {
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (elements <= 0) return
      if (n.nodeType === Node.TEXT_NODE) {
        if (texts > 0 && (n as Text).data.trim()) texts--, letters(n as Text, block, c)
        continue
      }
      if (!(n instanceof HTMLElement)) continue
      elements--
      if (n.matches(SKIP)) continue
      const r = n.getBoundingClientRect()
      if (r.width < 2 || r.bottom <= c.y0 || r.top >= c.y1 || r.right <= c.x0 || r.left >= c.x1) continue
      const look = getComputedStyle(n)
      if (look.visibility === "hidden" || Number(look.opacity) < 0.1) continue
      const inner = look.overflowY === "visible" ? c : { x0: Math.max(c.x0, r.left), x1: Math.min(c.x1, r.right), y0: Math.max(c.y0, r.top), y1: Math.min(c.y1, r.bottom) }
      if (r.width > 40 && r.height > 15 && r.top > c.y0 && n.matches(SOLID)) out.push({ id: idOf(n, 999), kind: "box", x0: Math.max(c.x0, r.left), x1: Math.min(c.x1, r.right), y: r.top, y1: Math.min(c.y1, r.bottom), el: n, top: r.top })
      visit(n, inner, n.matches(BLOCK) ? n : block)
    }
  }
  visit(root, clip, root)

  for (const [block, mine] of lines) {
    const top = block.getBoundingClientRect().top
    for (const l of mine) out.push({ ...l, top, id: idOf(block, Math.round((l.y - top) / 6)) })
  }
  // Two edges on top of each other are one edge.
  const boxes = out.filter((s) => s.kind === "box")
  return out.filter((s) => s.kind === "box" || !boxes.some((b) => s.y - b.y > -2 && s.y - b.y < 16 && s.x0 > b.x0 - 2 && s.x1 < b.x1 + 2))
}

/** The sides of solid things, as walls for somebody next to them. */
export function sidesOf(spots: readonly Spot[]): (Omit<Side, "y0" | "y1"> & { top: number; bottom: number })[] {
  return spots
    .filter((s) => s.kind === "box" && s.y1 - s.y > 24)
    .flatMap((s) => [
      { x: s.x0, top: s.y, bottom: s.y1, blocks: 1 as const },
      { x: s.x1, top: s.y, bottom: s.y1, blocks: -1 as const },
    ])
}

/** The word at a place on a line, as a piece of the document. */
export function wordAt(spot: Spot, x: number): Range | null {
  const range = document.createRange()
  for (const text of spot.words ?? []) {
    if (!text.isConnected) continue
    range.selectNodeContents(text)
    const on = [...range.getClientRects()].some((r) => x >= r.left && x <= r.right && Math.abs(r.top + r.height * 0.24 - spot.y) < 7)
    if (!on) continue
    for (const m of text.data.matchAll(/[\p{L}\p{N}_'’-]+|[^\s\p{L}\p{N}]+/gu)) {
      range.setStart(text, m.index)
      range.setEnd(text, m.index + m[0].length)
      for (const r of range.getClientRects()) if (x >= r.left - 2 && x <= r.right + 2 && Math.abs(r.top + r.height * 0.24 - spot.y) < 7) return range
    }
  }
  return null
}
