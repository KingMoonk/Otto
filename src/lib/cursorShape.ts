/**
 * An invisible double of the mouse cursor: the outline of the picture on screen, used as something
 * solid for Otto to hold and bump into. The real cursor is never touched. Points are CSS px from the
 * hot spot (the pixel that clicks).
 */

import type { Vec } from './spiderJetpack';

export interface CursorShape {
  outline: readonly Vec[];
  /** The middle of the picture. */
  middle: Vec;
}

const shape = (points: readonly (readonly [number, number])[], middle: Vec): CursorShape => ({
  outline: points.map(([x, y]) => ({ x, y })),
  middle,
});

const ring = Array.from({ length: 10 }, (_, i) => {
  const a = (i / 10) * Math.PI * 2;
  return [Math.cos(a) * 7, Math.sin(a) * 7] as const;
});

export const CURSOR_SHAPES = {
  arrow: shape([[0, 0], [0, 16.5], [3.8, 13], [6.3, 19], [8.8, 18], [6.3, 12], [11.8, 11.8]], { x: 4.3, y: 10 }),
  text: shape([[-3.5, -8.5], [3.5, -8.5], [1.2, -6.5], [1.2, 6.5], [3.5, 8.5], [-3.5, 8.5], [-1.2, 6.5], [-1.2, -6.5]], { x: 0, y: 0 }),
  hand: shape([[-1.6, 0], [1.6, 0], [1.8, 6.5], [10.5, 9], [10.5, 15], [8, 21], [-1, 21], [-6, 14], [-5, 11.5], [-1.6, 13]], { x: 2, y: 12 }),
  round: shape(ring, { x: 0, y: 0 }),
} as const;

export type CursorShapeName = keyof typeof CURSOR_SHAPES;

/** Which outline matches a computed `cursor` style. `overText`: `auto` over selectable text shows a text bar. */
export function cursorShapeFor(style: string, overText: boolean): CursorShapeName {
  if (style === 'text' || style === 'vertical-text' || (style === 'auto' && overText)) return 'text';
  if (style === 'pointer' || style === 'grab' || style === 'grabbing') return 'hand';
  if (/resize|move|crosshair|not-allowed|no-drop|zoom|all-scroll|cell|wait/.test(style)) return 'round';
  return 'arrow';
}

/** Distance from the outline (negative inside) and the direction straight out of it. */
export function distanceOutside(s: CursorShape, x: number, y: number): { d: number; nx: number; ny: number } {
  const pts = s.outline;
  let best = Infinity;
  let bx = 0;
  let by = 0;
  let ex = 0;
  let ey = 0;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[j];
    const b = pts[i];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const u = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    const px = x - (a.x + dx * u);
    const py = y - (a.y + dy * u);
    const d2 = px * px + py * py;
    if (d2 < best) {
      best = d2;
      bx = px;
      by = py;
      ex = dx;
      ey = dy;
    }
    if (a.y > y !== b.y > y && x < a.x + ((y - a.y) / (b.y - a.y)) * dx) inside = !inside;
  }
  const d = Math.sqrt(best);
  if (d < 1e-6) {
    // Exactly on an edge: use the edge's own normal, pointing away from the middle.
    const len = Math.hypot(ex, ey) || 1;
    let nx = -ey / len;
    let ny = ex / len;
    if (nx * (x - s.middle.x) + ny * (y - s.middle.y) < 0) {
      nx = -nx;
      ny = -ny;
    }
    return { d: 0, nx, ny };
  }
  const sign = inside ? -1 : 1;
  return { d: d * sign, nx: (bx / d) * sign, ny: (by / d) * sign };
}

/** Where a line from the middle in direction (dx, dy) last leaves the outline. */
export function outlinePoint(s: CursorShape, dx: number, dy: number): Vec {
  const pts = s.outline;
  let far = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[j];
    const ex = pts[i].x - a.x;
    const ey = pts[i].y - a.y;
    const det = ex * dy - ey * dx;
    if (Math.abs(det) < 1e-9) continue;
    const ax = a.x - s.middle.x;
    const ay = a.y - s.middle.y;
    const along = (ex * ay - ey * ax) / det;
    const u = (dx * ay - dy * ax) / det;
    if (along > far && u >= 0 && u <= 1) far = along;
  }
  return { x: s.middle.x + dx * far, y: s.middle.y + dy * far };
}

/** Move a point out of the cursor until it is at least `gap` away. */
export function pushOutside(s: CursorShape, p: Vec, gap: number): Vec {
  let { x, y } = p;
  for (let i = 0; i < 3; i++) {
    const o = distanceOutside(s, x, y);
    if (o.d >= gap - 0.01) break;
    x += o.nx * (gap - o.d);
    y += o.ny * (gap - o.d);
  }
  return { x, y };
}
