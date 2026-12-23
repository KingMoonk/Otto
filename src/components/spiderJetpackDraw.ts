/** Canvas drawing for Otto's jetpack: the pack, its flames, the letters he eats and the holes they leave. */

export interface GlyphArt {
  glyph: string;
  font: string;
  color: string;
}

const PIPS = 5;

/**
 * The pack on his back: two slim thruster tubes, drawn behind the body so they show past his
 * shoulders. `show` 0..1 slides them out, `fuel` 0..5 fills the light line along each tube, `thrust`
 * 0..1 is the flame.
 */
export function drawJetpack(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  o: { show: number; fuel: number; thrust: number; t: number }
): void {
  if (o.show <= 0.02) return;
  const full = Math.max(0, Math.min(1, o.fuel / PIPS));
  const light = full >= 1 ? '#FDE047' : '#5CE9FF';
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((angle * Math.PI) / 180);
  ctx.globalAlpha = Math.min(1, o.show * 1.6);
  // A thin yoke between the tubes.
  ctx.strokeStyle = '#64748B';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(-8 * o.show, -5);
  ctx.quadraticCurveTo(0, -9, 8 * o.show, -5);
  ctx.stroke();
  for (const side of [-1, 1]) {
    ctx.save();
    // Swept back: noses in, nozzles out.
    ctx.translate(side * (4 + 5 * o.show), -4);
    ctx.rotate(-side * 0.13);
    ctx.scale(1, 0.45 + 0.55 * o.show);
    if (o.thrust > 0.02) drawFlame(ctx, 0, 11.6, o.thrust, o.t + side * 3.1);

    // Fin on the outside edge.
    ctx.fillStyle = '#475569';
    ctx.beginPath();
    ctx.moveTo(side * 1.2, 3.5);
    ctx.lineTo(side * 3.6, 9.6);
    ctx.lineTo(side * 1.2, 8.4);
    ctx.closePath();
    ctx.fill();

    // The tube: a needle nose, a long thin barrel, a narrow nozzle.
    const metal = ctx.createLinearGradient(-1.7, 0, 1.7, 0);
    metal.addColorStop(0, '#64748B');
    metal.addColorStop(0.38, '#F8FAFC');
    metal.addColorStop(1, '#334155');
    ctx.fillStyle = metal;
    ctx.beginPath();
    ctx.moveTo(0, -12);
    ctx.quadraticCurveTo(1.6, -8.5, 1.6, -5);
    ctx.lineTo(1.6, 8.6);
    ctx.lineTo(1.05, 9.6);
    ctx.lineTo(1.6, 11.6);
    ctx.lineTo(-1.6, 11.6);
    ctx.lineTo(-1.05, 9.6);
    ctx.lineTo(-1.6, 8.6);
    ctx.lineTo(-1.6, -5);
    ctx.quadraticCurveTo(-1.6, -8.5, 0, -12);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(15,23,42,0.55)';
    ctx.lineWidth = 0.4;
    ctx.stroke();

    // Fuel: a line of light filling up from the nozzle.
    ctx.lineCap = 'round';
    ctx.lineWidth = 0.9;
    ctx.strokeStyle = 'rgba(15,23,42,0.75)';
    ctx.beginPath();
    ctx.moveTo(side * 0.5, 7.4);
    ctx.lineTo(side * 0.5, -5);
    ctx.stroke();
    if (full > 0) {
      ctx.strokeStyle = light;
      ctx.shadowColor = light;
      ctx.shadowBlur = 3;
      ctx.beginPath();
      ctx.moveTo(side * 0.5, 7.4);
      ctx.lineTo(side * 0.5, 7.4 - 12.4 * full);
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}

/** A long thin jet: a white-blue needle inside an orange plume. */
function drawFlame(ctx: CanvasRenderingContext2D, x: number, y: number, thrust: number, t: number): void {
  const flicker = 0.8 + 0.2 * Math.sin(t * 61) * Math.sin(t * 37 + 1.3);
  const len = (6 + 24 * thrust) * flicker;
  const w = 1.35 + 0.75 * thrust;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const layers: [number, number, string, string][] = [
    [1, 1, 'rgba(255,120,30,0.7)', 'rgba(255,60,10,0)'],
    [0.7, 0.62, 'rgba(255,214,102,0.95)', 'rgba(255,150,40,0)'],
    [0.45, 0.42, 'rgba(224,251,255,1)', 'rgba(92,233,255,0)'],
  ];
  for (const [kl, kw, from, to] of layers) {
    const g = ctx.createLinearGradient(0, y, 0, y + len * kl);
    g.addColorStop(0, from);
    g.addColorStop(1, to);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x - w * kw, y);
    ctx.quadraticCurveTo(x - w * kw * 1.15, y + len * kl * 0.4, x + Math.sin(t * 29) * 0.9, y + len * kl);
    ctx.quadraticCurveTo(x + w * kw * 1.15, y + len * kl * 0.4, x + w * kw, y);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/** Covers a letter that has been eaten. `cover` fades from 1 to 0 as it grows back. */
export function drawLetterGap(
  ctx: CanvasRenderingContext2D,
  rect: { left: number; top: number; right: number; bottom: number },
  background: string,
  cover: number
): void {
  if (cover <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = Math.min(1, cover);
  ctx.fillStyle = background;
  // A hair wider than the letter, so no edge of it shows.
  ctx.fillRect(rect.left - 0.4, rect.top, rect.right - rect.left + 0.8, rect.bottom - rect.top);
  ctx.restore();
}

/** The letter in his jaws. Each bite takes a round piece out of it; after the last there is nothing left. */
export function drawMorsel(
  ctx: CanvasRenderingContext2D,
  art: GlyphArt,
  x: number,
  y: number,
  rot: number,
  scale: number,
  bites: number
): void {
  if (scale <= 0.02 || bites >= 4) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(scale, scale);
  if (bites > 0) {
    // Everything except the bites: an outer box with circles cut out of it.
    ctx.beginPath();
    ctx.rect(-14, -14, 28, 28);
    const spots = [
      [4.5, -3.5],
      [-3.5, -4],
      [2, 3.5],
    ];
    for (let i = 0; i < Math.min(bites, spots.length); i++) {
      ctx.moveTo(spots[i][0] + 4.4, spots[i][1]);
      ctx.arc(spots[i][0], spots[i][1], 4.4, 0, Math.PI * 2);
    }
    ctx.clip('evenodd');
  }
  ctx.font = art.font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = '#7DF9FF';
  ctx.shadowBlur = 5;
  ctx.fillStyle = art.color;
  ctx.fillText(art.glyph, 0, 0);
  ctx.restore();
}

/** The letters eaten so far, in five little slots over his head. */
export function drawTankLetters(ctx: CanvasRenderingContext2D, x: number, y: number, letters: readonly string[], alpha: number, t: number): void {
  if (alpha <= 0.02) return;
  const slot = 10;
  const w = slot * PIPS + 4;
  const left = Math.max(4, Math.min(window.innerWidth - w - 4, x - w / 2));
  const full = letters.length >= PIPS;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = 'rgba(7,12,22,0.86)';
  ctx.strokeStyle = full ? `rgba(253,224,71,${(0.6 + 0.4 * Math.sin(t * 14)).toFixed(2)})` : 'rgba(56,224,255,0.45)';
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.roundRect(left, y - 7, w, 14, 4);
  ctx.fill();
  ctx.stroke();
  ctx.font = '600 9px ui-monospace, Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < PIPS; i++) {
    const cx = left + 2 + slot * (i + 0.5);
    if (i < letters.length) {
      ctx.fillStyle = full ? '#FDE047' : '#A5F3FC';
      ctx.fillText(letters[i], cx, y + 0.5);
    } else {
      ctx.fillStyle = 'rgba(148,163,184,0.4)';
      ctx.fillRect(cx - 2.5, y + 3.5, 5, 0.9);
    }
  }
  ctx.restore();
}
