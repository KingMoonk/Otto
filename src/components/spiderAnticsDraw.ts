/**
 * Canvas drawing for Otto's antics and maintenance mode (papers, mugshots, war maps, the fake
 * cursor, lightning, the extinguisher, machinery behind the input box's cover panels).
 * Every function draws in world (CSS px) space and leaves the context state as it found it.
 */

import { CURSOR_SPRITES, mugshotFor, seeded01, warPlanRoute, type DocKind } from '../lib/spiderAntics';
import { BAY_H, weldSeamColor, type Bay, type CoverPanel, type MachinePart } from '../lib/spiderMaintenance';

/** A thin silk thread with a little sag. */
export function drawThread(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, sag = 0, alpha = 1): void {
  ctx.save();
  ctx.globalAlpha = alpha * 0.85;
  ctx.strokeStyle = '#E6FAFF';
  ctx.lineWidth = 0.9;
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.quadraticCurveTo((x0 + x1) / 2, (y0 + y1) / 2 + sag, x1, y1);
  ctx.stroke();
  ctx.globalAlpha = alpha * 0.3;
  ctx.strokeStyle = '#38E0FF';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

/** Lightning through a flat [x,y,...] point list: wide glow, then a white-hot core. */
export function drawBolt(ctx: CanvasRenderingContext2D, pts: number[], alpha: number, color = '#7DF9FF'): void {
  if (pts.length < 4 || alpha <= 0.02) return;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
  ctx.globalAlpha = alpha * 0.4;
  ctx.strokeStyle = color;
  ctx.lineWidth = 3.2;
  ctx.stroke();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = '#F4FEFF';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.restore();
}

function drawSprite(ctx: CanvasRenderingContext2D, rows: string[], x: number, y: number, px: number, ink: string, fill: string): void {
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    for (let c = 0; c < row.length; c++) {
      const ch = row.charCodeAt(c);
      if (ch === 46) continue; // '.'
      ctx.fillStyle = ch === 35 ? ink : fill; // '#'
      ctx.fillRect(x + c * px, y + r * px, px, px);
    }
  }
}

/** A sheet of paper with a cursor mugshot or a war plan on it, optionally burning from the bottom. */
export function drawDocument(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  rot: number,
  kind: DocKind,
  seed: number,
  burn = 0,
  alpha = 1
): void {
  if (alpha <= 0.02 || burn >= 1) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.globalAlpha = alpha;
  const left = -w / 2;
  const top = -h / 2;
  // Burning eats the sheet from the bottom up along a ragged, glowing edge.
  const burnY = top + h * (1 - burn);
  if (burn > 0) {
    ctx.beginPath();
    ctx.moveTo(left - 1, top - 1);
    ctx.lineTo(left + w + 1, top - 1);
    const steps = 6;
    for (let i = steps; i >= 0; i--) {
      const fx = left + (w * i) / steps;
      ctx.lineTo(fx, burnY + (seeded01(seed, i + Math.floor(burn * 20)) - 0.5) * 3);
    }
    ctx.closePath();
    ctx.clip();
  }
  ctx.fillStyle = '#EDE6D2';
  ctx.fillRect(left, top, w, h);
  ctx.strokeStyle = 'rgba(80, 70, 50, 0.6)';
  ctx.lineWidth = 0.5;
  ctx.strokeRect(left + 0.25, top + 0.25, w - 0.5, h - 0.5);
  const px = Math.max(0.5, Math.min(w / 14, h / 20));
  if (kind === 'mugshot') {
    const m = mugshotFor(seed);
    // Height chart lines behind the perp.
    ctx.strokeStyle = 'rgba(90, 90, 110, 0.35)';
    for (let i = 1; i < 5; i++) {
      ctx.beginPath();
      ctx.moveTo(left + 1, top + (h * 0.72 * i) / 5);
      ctx.lineTo(left + w - 1, top + (h * 0.72 * i) / 5);
      ctx.stroke();
    }
    const rows = CURSOR_SPRITES[m.sprite];
    const sw = Math.max(...rows.map((r) => r.length)) * px;
    const sx = left + (w - sw) / 2;
    const sy = top + h * 0.08;
    drawSprite(ctx, rows, sx, sy, px, '#111', '#fafafa');
    if (m.mark === 'brows') {
      ctx.fillStyle = '#111';
      ctx.fillRect(sx + px * 2, sy + px * 4, px * 2, px * 0.7);
      ctx.fillRect(sx + px * 5, sy + px * 5, px * 2, px * 0.7);
    } else if (m.mark === 'patch') {
      ctx.fillStyle = '#111';
      ctx.fillRect(sx + px * 2, sy + px * 5, px * 2, px * 1.6);
      ctx.fillRect(sx, sy + px * 4.6, sw * 0.6, px * 0.4);
    }
    // Booking placard.
    ctx.fillStyle = '#1f2937';
    ctx.fillRect(left + w * 0.15, top + h * 0.78, w * 0.7, h * 0.15);
    if (h > 20) {
      ctx.fillStyle = '#e5e7eb';
      ctx.font = `${Math.max(3, h * 0.11).toFixed(1)}px monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(m.tag, 0, top + h * 0.855);
    }
  } else {
    // War plan: a blue-grey map, terrain blobs, then the red attack route on the cursor's lair.
    ctx.fillStyle = '#c9d6dc';
    ctx.fillRect(left + 1, top + 1, w - 2, h - 2);
    ctx.fillStyle = '#a7bfa3';
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.arc(left + seeded01(seed, 200 + i) * w, top + seeded01(seed, 210 + i) * h, (0.12 + seeded01(seed, 220 + i) * 0.14) * w, 0, Math.PI * 2);
      ctx.fill();
    }
    const route = warPlanRoute(seed);
    ctx.strokeStyle = '#DC2626';
    ctx.lineWidth = Math.max(0.8, w * 0.05);
    ctx.setLineDash([w * 0.08, w * 0.05]);
    ctx.beginPath();
    for (let i = 0; i < route.pts.length; i++) {
      const p = route.pts[i];
      const mx = left + p.x * w;
      const my = top + p.y * h;
      if (i === 0) ctx.moveTo(mx, my);
      else ctx.lineTo(mx, my);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    // Arrowhead into a tiny cursor icon, circled.
    const tx = left + route.target.x * w;
    const ty = top + route.target.y * h;
    drawSprite(ctx, CURSOR_SPRITES.arrow, tx - px * 1.5, ty - px * 3, px * 0.5, '#111', '#fff');
    ctx.strokeStyle = '#DC2626';
    ctx.lineWidth = Math.max(0.6, w * 0.035);
    ctx.beginPath();
    ctx.arc(tx, ty, w * 0.14, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(tx - w * 0.1, ty - w * 0.1);
    ctx.lineTo(tx + w * 0.1, ty + w * 0.1);
    ctx.moveTo(tx + w * 0.1, ty - w * 0.1);
    ctx.lineTo(tx - w * 0.1, ty + w * 0.1);
    ctx.stroke();
  }
  if (burn > 0) {
    // Charred band and glowing ember line along the burn edge.
    ctx.fillStyle = 'rgba(40, 24, 12, 0.85)';
    ctx.fillRect(left, burnY - 2.2, w, 3);
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = '#FF8A2A';
    ctx.fillRect(left, burnY - 0.6, w, 1.2);
  }
  ctx.restore();
}

/** The fake copy of the mouse pointer (a drawn arrow), squirming while webbed. */
export function drawFakeCursor(ctx: CanvasRenderingContext2D, x: number, y: number, rot: number, struggle: number, alpha = 1): void {
  if (alpha <= 0.02) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.globalAlpha = alpha;
  // Crisp offset shadow under pointer (avoids Canvas shadowBlur Gaussian pass)
  ctx.beginPath();
  ctx.moveTo(1, 1);
  ctx.lineTo(1, 17);
  ctx.lineTo(5, 13.4);
  ctx.lineTo(7.6, 19);
  ctx.lineTo(9.8, 18);
  ctx.lineTo(7.3, 12.6);
  ctx.lineTo(12.2, 12.4);
  ctx.closePath();
  ctx.fillStyle = 'rgba(0,0,0,0.36)';
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 16);
  ctx.lineTo(4, 12.4);
  ctx.lineTo(6.6, 18);
  ctx.lineTo(8.8, 17);
  ctx.lineTo(6.3, 11.6);
  ctx.lineTo(11.2, 11.4);
  ctx.closePath();
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1;
  ctx.stroke();
  if (struggle > 0.2) {
    // Motion ticks: it's trying to get away.
    ctx.strokeStyle = `rgba(255,255,255,${(0.6 * struggle).toFixed(2)})`;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(13, 4);
    ctx.lineTo(17, 2);
    ctx.moveTo(13, 8);
    ctx.lineTo(18, 8);
    ctx.stroke();
  }
  ctx.restore();
}

/** A red extinguisher held at (x, y), nozzle pointing along dir (+1 right / -1 left). */
export function drawExtinguisher(ctx: CanvasRenderingContext2D, x: number, y: number, dir: number, alpha = 1): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(dir, 1);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = '#DC2626';
  ctx.strokeStyle = '#7F1D1D';
  ctx.lineWidth = 0.7;
  ctx.beginPath();
  ctx.roundRect(-3, -6, 6, 12, 2.2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.fillRect(-1.8, -4.6, 1, 8);
  ctx.fillStyle = '#e5e7eb';
  ctx.fillRect(-3, -1, 6, 2);
  ctx.fillStyle = '#1f2937';
  ctx.fillRect(-1.2, -8, 2.4, 2.2);
  ctx.strokeStyle = '#111827';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(0, -7.5);
  ctx.quadraticCurveTo(6, -9, 8, -6);
  ctx.stroke();
  ctx.restore();
}

/** Gear with teeth; a broken gear has a missing tooth and a crack (welded shut as weld goes 0..1). */
export function drawGear(ctx: CanvasRenderingContext2D, x: number, y: number, part: MachinePart, angle: number): void {
  const r = part.size;
  const teeth = Math.max(7, Math.round(r * 1.1));
  const missing = part.broken && part.weld < 1 ? Math.floor(seeded01(part.seed, 3) * teeth) : -1;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.beginPath();
  for (let i = 0; i < teeth; i++) {
    const a0 = (i / teeth) * Math.PI * 2;
    const a1 = ((i + 0.5) / teeth) * Math.PI * 2;
    const outer = i === missing ? r * 0.78 : r;
    ctx.lineTo(Math.cos(a0) * outer, Math.sin(a0) * outer);
    ctx.lineTo(Math.cos(a0 + 0.12) * outer, Math.sin(a0 + 0.12) * outer);
    ctx.lineTo(Math.cos(a1) * r * 0.78, Math.sin(a1) * r * 0.78);
    ctx.lineTo(Math.cos(a1 + 0.12) * r * 0.78, Math.sin(a1 + 0.12) * r * 0.78);
  }
  ctx.closePath();
  const g = ctx.createLinearGradient(-r, -r, r, r);
  g.addColorStop(0, '#CBD5E1');
  g.addColorStop(0.5, '#64748B');
  g.addColorStop(1, '#334155');
  ctx.fillStyle = g;
  ctx.fill();
  ctx.strokeStyle = '#1E293B';
  ctx.lineWidth = 0.7;
  ctx.stroke();
  ctx.fillStyle = '#0F172A';
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.28, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#94A3B8';
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.12, 0, Math.PI * 2);
  ctx.fill();
  if (part.broken || part.weldAge < 3) {
    // The crack, and the weld bead laid over it so far.
    const ca = seeded01(part.seed, 4) * Math.PI * 2;
    const cx0 = Math.cos(ca) * r * 0.3;
    const cy0 = Math.sin(ca) * r * 0.3;
    const cx1 = Math.cos(ca + 0.25) * r * 0.95;
    const cy1 = Math.sin(ca + 0.25) * r * 0.95;
    if (part.broken) {
      ctx.strokeStyle = '#020617';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(cx0, cy0);
      ctx.lineTo((cx0 + cx1) / 2 + 1, (cy0 + cy1) / 2 - 1);
      ctx.lineTo(cx1, cy1);
      ctx.stroke();
    }
    const wk = part.broken ? part.weld : 1;
    if (wk > 0) {
      ctx.strokeStyle = weldSeamColor(part.weldAge);
      ctx.lineWidth = 1.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx0, cy0);
      ctx.lineTo(cx0 + (cx1 - cx0) * wk, cy0 + (cy1 - cy0) * wk);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** A little engine block with two pistons pumping (a broken one stalls and smokes a little). */
export function drawEngine(ctx: CanvasRenderingContext2D, x: number, y: number, part: MachinePart, t: number): void {
  const s = part.size;
  const stalled = part.broken && part.weld < 1;
  const ph = stalled ? Math.sin(t * 40) * 0.05 : t * 9 + part.phase;
  ctx.save();
  ctx.translate(x, y);
  // Cylinders with pistons rising and falling out of phase.
  for (let i = 0; i < 2; i++) {
    const px = -s * 0.45 + i * s * 0.55;
    const lift = Math.sin(ph + i * Math.PI) * s * 0.18;
    ctx.fillStyle = '#475569';
    ctx.fillRect(px, -s * 0.75, s * 0.38, s * 0.6);
    ctx.fillStyle = '#CBD5E1';
    ctx.fillRect(px + 1, -s * 0.85 + lift, s * 0.38 - 2, s * 0.3);
    ctx.fillStyle = '#94A3B8';
    ctx.fillRect(px + s * 0.15, -s * 0.55 + lift, 1.2, s * 0.4);
  }
  // Block, cooling fins.
  const g = ctx.createLinearGradient(0, -s * 0.2, 0, s * 0.6);
  g.addColorStop(0, '#64748B');
  g.addColorStop(1, '#1E293B');
  ctx.fillStyle = g;
  ctx.fillRect(-s * 0.6, -s * 0.2, s * 1.2, s * 0.75);
  ctx.strokeStyle = '#0F172A';
  ctx.lineWidth = 0.6;
  for (let i = 1; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(-s * 0.6 + (s * 1.2 * i) / 4, -s * 0.15);
    ctx.lineTo(-s * 0.6 + (s * 1.2 * i) / 4, s * 0.5);
    ctx.stroke();
  }
  // Status lamp.
  ctx.fillStyle = stalled ? (Math.sin(t * 12) > 0 ? '#EF4444' : '#7F1D1D') : '#22C55E';
  ctx.fillRect(s * 0.38, -s * 0.12, 2, 2);
  if (part.broken || part.weldAge < 3) {
    const wk = part.broken ? part.weld : 1;
    ctx.strokeStyle = part.broken ? '#020617' : weldSeamColor(part.weldAge);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-s * 0.5, s * 0.1);
    ctx.lineTo(-s * 0.2, s * 0.3);
    ctx.lineTo(s * 0.05, s * 0.15);
    ctx.stroke();
    if (part.broken && wk > 0) {
      ctx.strokeStyle = weldSeamColor(part.weldAge);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(-s * 0.5, s * 0.1);
      ctx.lineTo(-s * 0.5 + s * 0.55 * wk, s * 0.1 + s * 0.1 * wk);
      ctx.stroke();
    }
  }
  ctx.restore();
}

const LOOM_COLORS = ['#EF4444', '#F59E0B', '#22C55E', '#3B82F6', '#E5E7EB'];

/** A wiring loom: coloured wires between two terminal blocks; a broken one hangs loose (part.weld = bent back). */
export function drawLoom(ctx: CanvasRenderingContext2D, x: number, y: number, part: MachinePart, t: number): void {
  const s = part.size;
  const x0 = x - s * 0.7;
  const x1 = x + s * 0.7;
  const k = part.broken ? part.weld : 1;
  ctx.save();
  ctx.lineWidth = 0.7;
  for (let i = 0; i < LOOM_COLORS.length; i++) {
    const oy = (i - 2) * 0.8;
    ctx.strokeStyle = LOOM_COLORS[i];
    ctx.beginPath();
    ctx.moveTo(x0, y + oy);
    if (i === 1 && k < 1) {
      // The broken wire droops and twitches, its bare end exposed; pliers walk it back home.
      const lx = x1 - 3 + Math.sin(t * 5 + part.phase) * 1.5 * (1 - k);
      const ly = y + s * 0.6 + Math.sin(t * 7) * 0.8 * (1 - k);
      const ex = lx + (x1 - lx) * k;
      const ey = ly + (y + oy - ly) * k;
      ctx.quadraticCurveTo(x, y + s * 0.5 * (1 - k), ex, ey);
      ctx.stroke();
      if (k < 0.97) {
        ctx.fillStyle = '#FDE68A';
        ctx.fillRect(ex - 0.6, ey - 0.6, 1.2, 1.2);
      }
      continue;
    }
    ctx.bezierCurveTo(x0 + s * 0.4, y + oy + 1.5, x1 - s * 0.4, y + oy - 1.5, x1, y + oy);
    ctx.stroke();
  }
  ctx.fillStyle = '#334155';
  ctx.fillRect(x0 - 1.6, y - 2.6, 1.6, 5.2);
  ctx.fillRect(x1, y - 2.6, 1.6, 5.2);
  ctx.restore();
}

/** A fixture: a bracket with a bolt head (a broken one hangs off one bolt at an angle). */
export function drawFixture(ctx: CanvasRenderingContext2D, x: number, y: number, part: MachinePart): void {
  const s = part.size;
  const hang = part.broken ? 1 - part.weld : 0;
  ctx.save();
  ctx.translate(x - s * 0.3, y - s * 0.4);
  ctx.rotate(hang * 0.55);
  ctx.fillStyle = '#64748B';
  ctx.fillRect(-1, 0, s * 0.35, s * 1.1);
  ctx.fillRect(-1, s * 0.85, s, s * 0.3);
  ctx.fillStyle = '#CBD5E1';
  ctx.beginPath();
  ctx.arc(0.8, 1.5, 1.4, 0, Math.PI * 2);
  ctx.fill();
  if (hang < 0.1) {
    ctx.beginPath();
    ctx.arc(s * 0.75, s, 0.9, 0, Math.PI * 2);
    ctx.fill();
  }
  if (part.weldAge < 3) {
    ctx.fillStyle = weldSeamColor(part.weldAge);
    ctx.fillRect(-1, s * 0.82, s * 0.4, 1.4);
  }
  ctx.restore();
}

/** An open hole behind a plate: a small dark recess with its one mechanism. */
export function drawBay(ctx: CanvasRenderingContext2D, bx: number, by: number, bay: Bay, t: number, open: number): void {
  ctx.save();
  ctx.globalAlpha *= Math.min(1, open);
  ctx.fillStyle = 'rgba(4, 7, 13, 0.95)';
  ctx.beginPath();
  ctx.roundRect(bx, by, bay.w, BAY_H, 1.5);
  ctx.fill();
  ctx.strokeStyle = 'rgba(71, 85, 105, 0.8)';
  ctx.lineWidth = 0.6;
  ctx.stroke();
  ctx.beginPath();
  ctx.roundRect(bx, by, bay.w, BAY_H, 1.5);
  ctx.clip();
  for (let i = 0; i < bay.parts.length; i++) {
    const p = bay.parts[i];
    const px = bx + p.dx;
    const py = by + p.dy;
    if (p.kind === 'gear') {
      const jam = p.broken && p.weld < 1;
      drawGear(ctx, px, py, p, jam ? p.phase + Math.sin(t * 30) * 0.03 : p.phase + t * p.spin);
    } else if (p.kind === 'engine') drawEngine(ctx, px, py + 1.5, p, t);
    else if (p.kind === 'loom') drawLoom(ctx, px, py, p, t);
    else drawFixture(ctx, px, py, p);
  }
  ctx.restore();
}

/** A small riveted steel plate. */
export function drawCoverPanel(ctx: CanvasRenderingContext2D, cx: number, cy: number, w: number, rot: number, panel: CoverPanel, alpha = 1): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.globalAlpha *= alpha;
  const left = -w / 2;
  const top = -BAY_H / 2;
  const g = ctx.createLinearGradient(left, top, left + w, top + BAY_H);
  g.addColorStop(0, '#7C8BA1');
  g.addColorStop(0.5, '#556377');
  g.addColorStop(1, '#3E4A5C');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.roundRect(left, top, w, BAY_H, 1.2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.9)';
  ctx.lineWidth = 0.6;
  ctx.stroke();
  // Brushed sheen.
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 0.4;
  ctx.beginPath();
  ctx.moveTo(left + 1.5, top + 1);
  ctx.lineTo(left + w - 1.5, top + 1);
  ctx.stroke();
  for (let i = 0; i < panel.rivets.length; i++) {
    const r = panel.rivets[i];
    const rx = left + r.dx;
    const ry = top + r.dy;
    if (r.state === 'out') {
      ctx.fillStyle = '#0B1120';
      ctx.beginPath();
      ctx.arc(rx, ry, 0.6, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.fillStyle = '#D5DCE6';
    ctx.beginPath();
    ctx.arc(rx, ry, 1.05, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 0.4;
    ctx.beginPath();
    ctx.moveTo(rx - Math.cos(r.turn) * 0.9, ry - Math.sin(r.turn) * 0.9);
    ctx.lineTo(rx + Math.cos(r.turn) * 0.9, ry + Math.sin(r.turn) * 0.9);
    ctx.stroke();
  }
  ctx.restore();
}

export type HandTool = 'screwdriver' | 'wrench' | 'torch' | 'probe' | 'pliers';

/**
 * A tool held in Otto's front leg: the limb from the body (sx, sy) to the hand (hx, hy), and the tool
 * from the hand to its tip (tx, ty) touching the part. Weld glow and torch flame sit at the tip.
 */
export function drawHandTool(
  ctx: CanvasRenderingContext2D,
  tool: HandTool,
  sx: number,
  sy: number,
  hx: number,
  hy: number,
  tx: number,
  ty: number,
  t: number
): void {
  ctx.save();
  ctx.lineCap = 'round';
  // Pedipalp: a jointed limb reaching out to the grip.
  const mx = (sx + hx) / 2;
  const my = Math.min(sy, hy) - 2.5;
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.lineTo(mx, my);
  ctx.lineTo(hx, hy);
  ctx.stroke();
  ctx.strokeStyle = '#94A3B8';
  ctx.lineWidth = 0.6;
  ctx.stroke();
  ctx.fillStyle = '#CBD5E1';
  ctx.beginPath();
  ctx.arc(mx, my, 0.8, 0, Math.PI * 2);
  ctx.fill();

  const dx = tx - hx;
  const dy = ty - hy;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  // Handle, then shaft.
  const handleLen = Math.min(4, len * 0.4);
  const hex = hx + ux * handleLen;
  const hey = hy + uy * handleLen;
  const handleColor = tool === 'screwdriver' ? '#F59E0B' : tool === 'probe' ? '#DC2626' : tool === 'torch' ? '#1F2937' : '#B91C1C';
  ctx.strokeStyle = handleColor;
  ctx.lineWidth = 2.1;
  ctx.beginPath();
  ctx.moveTo(hx, hy);
  ctx.lineTo(hex, hey);
  ctx.stroke();
  switch (tool) {
    case 'screwdriver': {
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 0.7;
      ctx.beginPath();
      ctx.moveTo(hex, hey);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      // A twist mark on the handle shows it turning.
      const a = t * 14;
      ctx.strokeStyle = 'rgba(0,0,0,0.5)';
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(hx + ux * 2 - uy * Math.cos(a), hy + uy * 2 + ux * Math.cos(a));
      ctx.lineTo(hx + ux * 2 + uy * Math.cos(a), hy + uy * 2 - ux * Math.cos(a));
      ctx.stroke();
      break;
    }
    case 'wrench': {
      // The wrench works back and forth around the bolt.
      const a = Math.atan2(uy, ux) + Math.sin(t * 7) * 0.35;
      const sxw = tx - Math.cos(a) * (len - handleLen);
      const syw = ty - Math.sin(a) * (len - handleLen);
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(sxw, syw);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.arc(tx, ty, 1.6, a + 0.9, a + Math.PI * 2 - 0.9);
      ctx.stroke();
      break;
    }
    case 'pliers': {
      const open = 0.35 + Math.sin(t * 6) * 0.25;
      const nx = -uy;
      const ny = ux;
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 0.8;
      for (const sgn of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(hex, hey);
        ctx.lineTo(tx - ux * 2 + nx * sgn * open * 2, ty - uy * 2 + ny * sgn * open * 2);
        ctx.lineTo(tx + nx * sgn * open * 0.8, ty + ny * sgn * open * 0.8);
        ctx.stroke();
      }
      break;
    }
    case 'probe': {
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(hex, hey);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      // Lead trailing back from the probe.
      ctx.strokeStyle = 'rgba(220, 38, 38, 0.8)';
      ctx.lineWidth = 0.5;
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.quadraticCurveTo(hx - ux * 6, hy + 6, sx - ux * 4, sy + 3);
      ctx.stroke();
      break;
    }
    case 'torch': {
      ctx.strokeStyle = '#B45309';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hex, hey);
      ctx.lineTo(tx - ux * 2, ty - uy * 2);
      ctx.stroke();
      // Flame cone into the seam, and the weld pool's glow.
      const flick = 0.8 + 0.2 * Math.sin(t * 53) * Math.sin(t * 31);
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = `rgba(120, 190, 255, ${(0.75 * flick).toFixed(3)})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(tx - ux * 2, ty - uy * 2);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.fillStyle = `rgba(200, 230, 255, ${(0.18 * flick).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(tx, ty, 6 * flick, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(255, 246, 220, ${(0.95 * flick).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(tx, ty, 1.3 * flick, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
  }
  ctx.restore();
}
