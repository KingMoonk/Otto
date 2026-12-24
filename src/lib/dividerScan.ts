import type { HorizontalDividerSpan, SolidDividerSpan } from './spiderDividers';

/**
 * Finds the dividers between panels on the page. Otto's spider and the animals both build their walls
 * from this, so a divider that stops one of them stops all of them.
 */
export interface PanelRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface PageDividers {
  /** Between panels next to each other. `el` is what the divider was read from. */
  upright: (SolidDividerSpan & { el: Element })[];
  /** Between panels on top of each other. */
  flat: (HorizontalDividerSpan & { el: Element })[];
  /** Every visible panel, in window coordinates. */
  panels: PanelRect[];
}

export const PANELS = '[data-panel-wall], [data-dock-panel], .cm-editor, aside';

/** `ceilingY` is the bottom of the title bar; nothing above it counts. */
export function readDividers(ceilingY: number): PageDividers {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const xs: PageDividers['upright'] = [];
  const ys: PageDividers['flat'] = [];
  const panels: PanelRect[] = [];

  // Split handles (`role="separator"` in DockLayout and CodeIdeView).
  document.querySelectorAll<HTMLElement>('[role="separator"]').forEach((el) => {
    if (el.closest('[data-spider-ui="true"]')) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || r.bottom <= ceilingY || r.top >= vh) return;
    const orient = el.getAttribute('aria-orientation');
    const isVert = orient === 'vertical' || (orient !== 'horizontal' && r.height >= r.width * 2);
    if (isVert) {
      if (r.height < 60) return;
      const x = (r.left + r.right) * 0.5;
      if (x <= 28 || x >= vw - 28) return;
      // A splitter that begins just under a tab bar reaches up to the ceiling.
      const top = r.top <= ceilingY + 48 ? ceilingY : Math.max(ceilingY, r.top);
      xs.push({ x, top, bottom: Math.min(vh - 4, r.bottom), el });
    } else {
      if (r.width < 60) return;
      const y = (r.top + r.bottom) * 0.5;
      if (y <= ceilingY + 24 || y >= vh - 24) return;
      ys.push({ y, left: Math.max(4, r.left), right: Math.min(vw - 4, r.right), el });
    }
  });

  // The edges of the panels themselves, down to narrow sidebars.
  document.querySelectorAll<HTMLElement>(PANELS).forEach((el) => {
    if (el.closest('[data-spider-ui="true"]')) return;
    const r = el.getBoundingClientRect();
    if (r.width < 90 || r.height < 80 || r.bottom <= ceilingY || r.top >= vh) return;
    const cs = window.getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.1) return;
    const box: PanelRect = {
      left: Math.max(4, r.left),
      top: Math.max(ceilingY, r.top),
      right: Math.min(vw - 4, r.right),
      bottom: Math.min(vh - 4, r.bottom),
      width: r.width,
      height: r.height,
    };
    panels.push(box);
    if (box.height < 120) return;
    const top = box.top <= ceilingY + 48 ? ceilingY : box.top;
    if (box.left > 36 && box.left < vw - 36) xs.push({ x: box.left, top, bottom: box.bottom, el });
    if (box.right > 36 && box.right < vw - 36) xs.push({ x: box.right, top, bottom: box.bottom, el });
  });

  return { upright: mergeUpright(xs), flat: mergeFlat(ys), panels };
}

/** A handle and the panel edges on both sides of it are one divider. */
export function mergeUpright<T extends SolidDividerSpan>(raw: readonly T[]): T[] {
  const merged: (T & { count: number })[] = [];
  for (const d of raw) {
    const same = merged.find(
      (m) => Math.abs(m.x - d.x) <= 18 && Math.min(m.bottom, d.bottom) - Math.max(m.top, d.top) > 40
    );
    if (same) {
      same.x = (same.x * same.count + d.x) / (same.count + 1);
      same.top = Math.min(same.top, d.top);
      same.bottom = Math.max(same.bottom, d.bottom);
      same.count++;
    } else merged.push({ ...d, count: 1 });
  }
  return merged;
}

export function mergeFlat<T extends HorizontalDividerSpan>(raw: readonly T[]): T[] {
  const merged: T[] = [];
  for (const h of raw) {
    const same = merged.find(
      (m) => Math.abs(m.y - h.y) <= 14 && Math.min(m.right, h.right) - Math.max(m.left, h.left) > 40
    );
    if (same) {
      same.y = (same.y + h.y) * 0.5;
      same.left = Math.min(same.left, h.left);
      same.right = Math.max(same.right, h.right);
    } else merged.push({ ...h });
  }
  return merged;
}
