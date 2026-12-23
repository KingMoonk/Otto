/** The flat colour behind an element, with see-through layers mixed the way the browser shows them. */

type Rgba = [number, number, number, number];

/** Parse a computed `rgb(...)`, `rgba(...)` or `color(srgb ...)`. Null for anything else. */
export function parseComputedColor(value: string): Rgba | null {
  const rgb = value.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%)?)?\s*\)$/i);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), alphaOf(rgb[4], rgb[5])];
  const srgb = value.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+)(%)?)?\s*\)$/i);
  if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255, alphaOf(srgb[4], srgb[5])];
  return null;
}

function alphaOf(value: string | undefined, percent: string | undefined): number {
  if (value === undefined) return 1;
  return Math.max(0, Math.min(1, percent ? Number(value) / 100 : Number(value)));
}

/** Mix background colours, front layer first, over `base`. Stops at the first solid one. */
export function flattenBackgrounds(layers: readonly string[], base = '#0b0f18'): string {
  const seen: Rgba[] = [];
  let solid: Rgba | null = null;
  for (const layer of layers) {
    const c = parseComputedColor(layer);
    if (!c || c[3] <= 0) continue;
    if (c[3] >= 0.995) {
      solid = c;
      break;
    }
    seen.push(c);
  }
  if (!solid && seen.length === 0) return base;
  let out = solid ?? hexToRgba(base);
  for (let i = seen.length - 1; i >= 0; i--) {
    const [r, g, b, a] = seen[i];
    out = [r * a + out[0] * (1 - a), g * a + out[1] * (1 - a), b * a + out[2] * (1 - a), 1];
  }
  return `rgb(${Math.round(out[0])}, ${Math.round(out[1])}, ${Math.round(out[2])})`;
}

function hexToRgba(hex: string): Rgba {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
}

let probe: CanvasRenderingContext2D | null = null;

/** Any colour the browser understands (Tailwind's `oklch(...)` too), as something we can parse. */
function toRgbText(value: string): string {
  if (parseComputedColor(value)) return value;
  if (!probe) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    probe = canvas.getContext('2d', { willReadFrequently: true });
  }
  if (!probe) return value;
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = '#000';
  probe.fillStyle = value;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}

/** The colour that hides something painted at (x, y). Reads the page, changes nothing. */
export function solidBackgroundAt(x: number, y: number): string {
  const layers: string[] = [];
  for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) {
    layers.push(toRgbText(window.getComputedStyle(el).backgroundColor));
  }
  return flattenBackgrounds(layers);
}
