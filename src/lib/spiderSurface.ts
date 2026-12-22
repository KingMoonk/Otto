/**
 * Strict walkable-surface & visibility rules for Otto's roaming spider.
 *
 * Guarantees Otto can ONLY stand/walk on real visible UI geometry (outer walls,
 * panel dividers, ground/floor, ceiling, rendered text, code lines, visible
 * buttons/bordered inputs, and panel/form ledges) — NEVER on empty black
 * background space, hidden hover bars, scrolled-out elements, or transparent
 * empty input interiors.
 */

export interface SurfaceRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  kind: 'panel' | 'text' | 'ledge';
  /** Optional scroll container that owns this text/UI platform (for zero-reflow scroll sync). */
  scrollContainer?: unknown;
  /** Visible vertical clip bounds from the owning scroll container(s). */
  clipTop?: number;
  clipBottom?: number;
}

export interface ClipBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Intersect a raw DOM rect with ancestor overflow clip bounds and the viewport.
 * Returns `null` if the element is clipped out of view or its top walkable edge
 * is hidden behind a scroll container's top/bottom boundary.
 */
export function intersectClipBounds(
  rect: { left: number; top: number; right: number; bottom: number },
  clip: ClipBounds,
  viewport: { width: number; height: number; ceilingY: number },
  minW = 12,
  minH = 6
): ClipBounds | null {
  const boundLeft = Math.max(4, clip.left);
  const boundTop = Math.max(viewport.ceilingY + 2, clip.top);
  const boundRight = Math.min(viewport.width - 4, clip.right);
  const boundBottom = Math.min(viewport.height - 4, clip.bottom);

  if (boundRight - boundLeft < minW || boundBottom - boundTop < minH) return null;

  // If the walkable top edge itself is scrolled above or below the clip window,
  // standing on it would look like floating over/under a header or composer.
  if (rect.top < boundTop - 2 || rect.top > boundBottom - 4) return null;
  if (rect.bottom < boundTop + minH) return null;

  const left = Math.max(boundLeft, rect.left);
  const right = Math.min(boundRight, rect.right);
  const top = Math.max(boundTop, rect.top);
  const bottom = Math.min(boundBottom, rect.bottom);

  if (right - left < minW || bottom - top < minH) return null;
  return { left, top, right, bottom };
}

/** True when a computed CSS color string is visibly non-transparent. */
export function hasVisibleColor(color: string | null | undefined): boolean {
  if (!color) return false;
  const c = color.trim().toLowerCase();
  if (!c || c === 'transparent' || c === 'none') return false;
  // rgba(r, g, b, a) or hsla(...)
  const rgba = c.match(/^rgba?\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)$/);
  if (rgba) return parseFloat(rgba[1]) > 0.04;
  // Modern CSS Color 4 slash alpha: rgb(... / 0), oklab(... / 0), oklch(... / 0.0)
  const slash = c.match(/\/\s*([0-9.]+)(%?)\s*\)$/);
  if (slash) {
    const val = parseFloat(slash[1]);
    return slash[2] === '%' ? val > 4 : val > 0.04;
  }
  return true;
}

/** True when an element has a visible top border (>= 0.5px, non-none style, non-transparent color). */
export function hasVisibleBorder(
  borderWidth: string | null | undefined,
  borderStyle: string | null | undefined,
  borderColor: string | null | undefined
): boolean {
  const w = parseFloat(borderWidth || '0');
  if (!Number.isFinite(w) || w < 0.5) return false;
  const st = (borderStyle || '').trim().toLowerCase();
  if (!st || st === 'none' || st === 'hidden') return false;
  return hasVisibleColor(borderColor);
}

/**
 * Decide whether an interactive UI control (`BUTTON`, `INPUT`, `TEXTAREA`) is a
 * real visible object Otto can stand on (vs. an invisible hover button or a
 * borderless transparent empty `<textarea>` interior).
 */
export function isWalkableUiControl(info: {
  tagName: string;
  inputType?: string;
  width: number;
  height: number;
  opacity: number;
  hasText: boolean;
  hasIcon: boolean;
  hasVisibleBg: boolean;
  hasVisibleBorder: boolean;
}): boolean {
  if (info.opacity < 0.15) return false;
  if (info.width < 20 || info.height < 12) return false;

  const tag = info.tagName.toUpperCase();
  if (tag === 'BUTTON') {
    if (info.width > 320 || info.height > 64) return false;
    return info.hasText || info.hasIcon || info.hasVisibleBg || info.hasVisibleBorder;
  }

  if (tag === 'INPUT' || tag === 'TEXTAREA') {
    const t = (info.inputType || '').toLowerCase();
    if (t === 'hidden' || t === 'file' || t === 'checkbox' || t === 'radio') return false;
    // Borderless transparent inputs/textareas (e.g. the flush chat textarea inside a bordered form)
    // must NOT create floating platforms in the middle of the box; only visibly boxed inputs do.
    return info.hasVisibleBg || info.hasVisibleBorder;
  }

  return false;
}

/**
 * Find the closest real walkable floor platform directly under `(x, footY)`.
 * Never matches `'panel'` container rects — ONLY `'text'` and `'ledge'` surfaces.
 */
export function findFloorSupport<T extends SurfaceRect>(
  x: number,
  footY: number,
  platforms: readonly T[],
  tolerance = 9
): T | null {
  let best: T | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < platforms.length; i++) {
    const pl = platforms[i];
    if (pl.kind === 'panel') continue;
    if (x < pl.left + 1 || x > pl.right - 1) continue;
    const d = Math.abs(footY - pl.top);
    if (d <= tolerance && d < bestDist) {
      bestDist = d;
      best = pl;
    }
  }
  return best;
}

/**
 * Check whether a previously captured platform still exists at approximately the
 * same position in the live platform list (used after async zip/reel arrivals).
 */
export function findMatchingLivePlatform<T extends SurfaceRect>(
  captured: Pick<SurfaceRect, 'left' | 'right' | 'top' | 'kind'> | null | undefined,
  livePlatforms: readonly T[],
  x: number,
  tolY = 12
): T | null {
  if (!captured || captured.kind === 'panel') return null;
  let best: T | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < livePlatforms.length; i++) {
    const pl = livePlatforms[i];
    if (pl.kind === 'panel') continue;
    if (x < pl.left + 1 || x > pl.right - 1) continue;
    const dy = Math.abs(pl.top - captured.top);
    if (dy <= tolY && dy < bestDist) {
      bestDist = dy;
      best = pl;
    }
  }
  return best;
}

/**
 * Clamp a scripted horizontal step onto the supporting platform so desk/windup
 * motions never step off a narrow word into mid-air while holding `vy = 0`.
 */
export function clampXToPlatform(
  x: number,
  plat: Pick<SurfaceRect, 'left' | 'right'> | null | undefined,
  margin = 4
): number {
  if (!plat) return x;
  const lo = Math.min(plat.right - 1, plat.left + margin);
  const hi = Math.max(plat.left + 1, plat.right - margin);
  if (lo >= hi) return (plat.left + plat.right) * 0.5;
  return Math.max(lo, Math.min(hi, x));
}

/**
 * Zero-reflow scroll update: shift text/UI platforms belonging to `scrollContainer`
 * by `-deltaY` and immediately prune any that scrolled past the container's visible
 * clip bounds so Otto never stands on scrolled-away ghost lines.
 */
export function shiftPlatformsOnScroll<T extends SurfaceRect>(
  platforms: readonly T[],
  scrollContainer: unknown,
  deltaY: number
): { next: T[]; removed: Set<T> } {
  const next: T[] = [];
  const removed = new Set<T>();
  for (let i = 0; i < platforms.length; i++) {
    const pl = platforms[i];
    if (pl.scrollContainer !== scrollContainer) {
      next.push(pl);
      continue;
    }
    const newTop = pl.top - deltaY;
    const newBottom = pl.bottom - deltaY;
    const minY = pl.clipTop ?? 0;
    const maxY = pl.clipBottom ?? Infinity;
    if (newTop < minY - 2 || newTop > maxY - 4 || newBottom < minY + 6) {
      removed.add(pl);
      continue;
    }
    pl.top = newTop;
    pl.bottom = newBottom;
    next.push(pl);
  }
  return { next, removed };
}

/**
 * Choose a valid subterranean tunnel destination strictly on a real walkable
 * platform (text, code, button, ledge, or bottom window floor) — NEVER in the
 * middle of empty black background space.
 */
export function pickSupportedTunnelTarget<T extends SurfaceRect>(params: {
  platforms: readonly T[];
  dividers: readonly { x: number }[];
  originX: number;
  originY: number;
  vw: number;
  vh: number;
  ceilingY: number;
  footOffset: number;
  rng?: () => number;
}): { x: number; y: number } {
  const {
    platforms,
    dividers,
    originX,
    originY,
    vw,
    vh,
    ceilingY,
    footOffset,
    rng = Math.random,
  } = params;

  const candidates: { x: number; y: number; score: number }[] = [];
  for (let i = 0; i < platforms.length && i < 80; i++) {
    const pl = platforms[i];
    if (pl.kind === 'panel') continue;
    const w = pl.right - pl.left;
    if (w < 30) continue;
    const px = pl.left + Math.min(w * 0.5, 16) + rng() * Math.max(1, w - 32);
    const py = pl.top - footOffset;
    if (py < ceilingY + 26 || py > vh - footOffset - 2) continue;
    const d = Math.hypot(px - originX, py - originY);
    if (d < 120 || d > 720) continue;
    const crossesDiv = dividers.some(
      (div) => (originX < div.x && px > div.x) || (originX > div.x && px < div.x)
    );
    candidates.push({
      x: Math.max(36, Math.min(vw - 36, px)),
      y: py,
      score: (crossesDiv ? 78 : 26) + (pl.kind === 'text' ? 18 : 0) + rng() * 35,
    });
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.score - a.score);
    const pick = candidates[Math.floor(rng() * Math.min(4, candidates.length))];
    return { x: pick.x, y: pick.y };
  }

  // Fallback: always land cleanly on the solid bottom window floor, never mid-air!
  const dir = originX < vw * 0.5 ? 1 : -1;
  return {
    x: Math.max(48, Math.min(vw - 48, originX + dir * (180 + rng() * 180))),
    y: vh - 4 - footOffset,
  };
}
