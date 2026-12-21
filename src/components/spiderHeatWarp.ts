/**
 * Heat shimmer over open maintenance holes: small click-through divs with an SVG displacement
 * backdrop-filter, so whatever is behind them (the box, the machinery drawn on the silk canvas)
 * really wobbles. One filter per spot so each hole's strength can differ. Purely visual.
 */

export interface HeatSpot {
  /** Area in viewport px. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 0..1 */
  strength: number;
  seed: number;
}

import { shortRandomId } from '../../shared/randomId';

const MAX_SPOTS = 8;
const NS = 'http://www.w3.org/2000/svg';

interface Slot {
  div: HTMLDivElement;
  turb: SVGFETurbulenceElement;
  disp: SVGFEDisplacementMapElement;
  shown: boolean;
}

export class HeatWarpLayer {
  private svg: SVGSVGElement | null = null;
  private slots: Slot[] = [];
  private parent: HTMLElement | null = null;
  private frame = 0;
  private uid = shortRandomId(4);

  /** `parent` is the overlay root; the divs sit just above the silk canvas, below Otto. */
  private ensure(parent: HTMLElement): void {
    if (this.parent === parent && this.svg) return;
    this.dispose();
    this.parent = parent;
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.position = 'absolute';
    svg.style.width = '0';
    svg.style.height = '0';
    const defs = document.createElementNS(NS, 'defs');
    svg.appendChild(defs);
    for (let i = 0; i < MAX_SPOTS; i++) {
      const id = `otto-heat-${this.uid}-${i}`;
      const f = document.createElementNS(NS, 'filter');
      f.setAttribute('id', id);
      f.setAttribute('x', '0');
      f.setAttribute('y', '0');
      f.setAttribute('width', '100%');
      f.setAttribute('height', '100%');
      f.setAttribute('color-interpolation-filters', 'sRGB');
      const turb = document.createElementNS(NS, 'feTurbulence') as SVGFETurbulenceElement;
      turb.setAttribute('type', 'fractalNoise');
      turb.setAttribute('baseFrequency', '0.05 0.14');
      turb.setAttribute('numOctaves', '2');
      turb.setAttribute('seed', String(3 + i * 7));
      turb.setAttribute('result', 'n');
      const disp = document.createElementNS(NS, 'feDisplacementMap') as SVGFEDisplacementMapElement;
      disp.setAttribute('in', 'SourceGraphic');
      disp.setAttribute('in2', 'n');
      disp.setAttribute('scale', '0');
      disp.setAttribute('xChannelSelector', 'R');
      disp.setAttribute('yChannelSelector', 'G');
      f.appendChild(turb);
      f.appendChild(disp);
      defs.appendChild(f);
      const div = document.createElement('div');
      div.setAttribute('data-otto-heat', 'true');
      div.style.cssText =
        'position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;display:none;z-index:111;' +
        // Strongest at the hole (bottom centre), fading out upward and to the sides.
        '-webkit-mask-image:radial-gradient(ellipse 60% 100% at 50% 100%, #000 35%, transparent 100%);' +
        'mask-image:radial-gradient(ellipse 60% 100% at 50% 100%, #000 35%, transparent 100%);';
      div.style.setProperty('backdrop-filter', `url(#${id})`);
      this.slots.push({ div, turb, disp, shown: false });
    }
    parent.appendChild(svg);
    // After the silk canvas (same z), so the machinery drawn there is warped too.
    for (const s of this.slots) parent.appendChild(s.div);
    this.svg = svg;
  }

  update(parent: HTMLElement | null, spots: HeatSpot[], t: number): void {
    if (!parent || spots.length === 0) {
      this.hide();
      return;
    }
    this.ensure(parent);
    // Filter attributes at ~30 Hz is plenty for a shimmer (and halves the filter re-rasters).
    const writeFilter = (this.frame++ & 1) === 0;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      const sp = spots[i];
      if (!sp || sp.strength < 0.03) {
        if (slot.shown) {
          slot.div.style.display = 'none';
          slot.shown = false;
        }
        continue;
      }
      const st = slot.div.style;
      st.left = `${Math.round(sp.x)}px`;
      st.top = `${Math.round(sp.y)}px`;
      st.width = `${Math.round(sp.w)}px`;
      st.height = `${Math.round(sp.h)}px`;
      if (!slot.shown) {
        st.display = 'block';
        slot.shown = true;
      }
      if (writeFilter) {
        // The noise field breathes and drifts, so the shimmer rolls instead of sitting still.
        const fx = 0.045 + 0.012 * Math.sin(t * 1.7 + sp.seed);
        const fy = 0.13 + 0.035 * Math.sin(t * 2.9 + sp.seed * 1.3);
        slot.turb.setAttribute('baseFrequency', `${fx.toFixed(4)} ${fy.toFixed(4)}`);
        const flick = 0.8 + 0.2 * Math.sin(t * 11 + sp.seed * 2.1);
        slot.disp.setAttribute('scale', (sp.strength * 7 * flick).toFixed(2));
      }
    }
  }

  hide(): void {
    for (const s of this.slots) {
      if (s.shown) {
        s.div.style.display = 'none';
        s.shown = false;
      }
    }
  }

  dispose(): void {
    for (const s of this.slots) s.div.remove();
    this.slots = [];
    this.svg?.remove();
    this.svg = null;
    this.parent = null;
  }
}
