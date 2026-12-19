/**
 * Solid panel dividers for Otto's spider: it can't walk or swing through a divider between
 * panels unless its laser has breached it.
 */

export interface WallEntry {
  x: number;
  top: number;
  bottom: number;
  nx: -1 | 1;
  isDivider: boolean;
}

export interface SolidDividerSpan {
  /** Divider centerline x (walls sit at x - 2 and x + 2) */
  x: number;
  top: number;
  bottom: number;
}

/** Collapse paired divider wall faces into one solid span per divider. */
export function extractSolidDividers(walls: WallEntry[]): SolidDividerSpan[] {
  const out: SolidDividerSpan[] = [];
  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    if (w.isDivider && w.nx === 1) {
      out.push({ x: w.x - 2, top: w.top, bottom: w.bottom });
    }
  }
  return out;
}

/** True if a wall face's outward side is where the spider is (so it can grab that face without crossing). */
export function isOnWallFaceSide(x: number, wall: WallEntry, slack = 2): boolean {
  return (x - wall.x) * wall.nx >= -slack;
}

/** True if the straight segment (x1,y1)->(x2,y2) crosses an unbreached solid divider. */
export function segmentCrossesSolidDivider(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  dividers: SolidDividerSpan[],
  isOpenAt?: (divX: number, y: number) => boolean
): boolean {
  const dx = x2 - x1;
  if (Math.abs(dx) < 1) return false;
  for (let i = 0; i < dividers.length; i++) {
    const d = dividers[i];
    // Past the centerline counts: an anchor on the divider's far face is on the other side.
    if ((x1 < d.x - 3 && x2 > d.x) || (x1 > d.x + 3 && x2 < d.x)) {
      const t = (d.x - x1) / dx;
      const hy = y1 + (y2 - y1) * Math.max(0, Math.min(1, t));
      if (hy >= d.top - 4 && hy <= d.bottom + 4) {
        if (!isOpenAt || !isOpenAt(d.x, hy)) return true;
      }
    }
  }
  return false;
}

/**
 * Keeps a body of `radius` out of every unbreached divider. `prevX` is where the body was last
 * frame (known to be legal), which decides the side it belongs on. A body found inside a divider
 * (spawned there, or a breach sealed around it) is pushed out to the side it was nearest.
 *
 * `prevY` (optional) is last frame's y. When the body was above/below the divider's span last
 * frame it legally passed over the divider's end, so it is only pushed out of the slab (to the
 * side it is on now) instead of being yanked back across to where it started.
 */
export function resolveDividerPenetration(params: {
  x: number;
  prevX: number;
  y: number;
  prevY?: number;
  radius: number;
  dividers: SolidDividerSpan[];
  isOpenAt?: (divX: number, y: number) => boolean;
}): { x: number; blocked: boolean; side: -1 | 1 } {
  const { prevX, prevY, y, radius, dividers, isOpenAt } = params;
  let x = params.x;
  let blocked = false;
  let side: -1 | 1 = -1;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { x, blocked, side };
  for (let i = 0; i < dividers.length; i++) {
    const d = dividers[i];
    if (y < d.top - 4 || y > d.bottom + 4) continue;
    const prevInSpan =
      prevY === undefined || !Number.isFinite(prevY) || (prevY >= d.top - 4 && prevY <= d.bottom + 4);
    const sameSideAsPrev = !prevInSpan || (prevX < d.x) === (x < d.x);
    const overlapping = Math.abs(x - d.x) < radius;
    if (!overlapping && sameSideAsPrev) continue;
    if (isOpenAt && isOpenAt(d.x, y)) continue;
    const s: -1 | 1 = !prevInSpan
      ? x <= d.x
        ? -1
        : 1
      : prevX < d.x
        ? -1
        : prevX > d.x
          ? 1
          : x <= d.x
            ? -1
            : 1;
    x = d.x + s * radius;
    blocked = true;
    side = s;
  }
  return { x, blocked, side };
}
