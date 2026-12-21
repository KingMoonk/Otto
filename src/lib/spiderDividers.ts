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

export interface HorizontalDividerSpan {
  /** Horizontal panel divider centerline y */
  y: number;
  left: number;
  right: number;
}

export interface BreachRecord {
  x: number;
  y: number;
  maxHalfHeight: number;
  openedAt: number;
  sealingAt: number;
  expiresAt: number;
  orientation?: 'vertical' | 'horizontal';
}

/**
 * True ONLY when a burned breach hole is visibly wide open at `(pos, along)`.
 * Tighter than the old threshold so a sealing or shifted hole never lets the spider
 * silently walk through a solid-looking wall later.
 */
export function isBreachPassableAt(params: {
  breaches: readonly BreachRecord[];
  orientation: 'vertical' | 'horizontal';
  wallPos: number;
  along: number;
  nowPerf: number;
}): boolean {
  const { breaches, orientation, wallPos, along, nowPerf } = params;
  for (let i = 0; i < breaches.length; i++) {
    const b = breaches[i];
    const bOrient = b.orientation || 'vertical';
    if (bOrient !== orientation) continue;
    const pos = bOrient === 'vertical' ? b.x : b.y;
    const center = bOrient === 'vertical' ? b.y : b.x;
    if (Math.abs(pos - wallPos) > 10) continue;
    if (nowPerf < b.openedAt || nowPerf >= b.expiresAt) continue;
    const closeFrac =
      nowPerf > b.sealingAt
        ? Math.max(0, (b.expiresAt - nowPerf) / Math.max(120, b.expiresAt - b.sealingAt))
        : 1;
    // Once a breach has sealed past ~72% closed, it looks solid — stop letting Otto pass through.
    if (closeFrac < 0.72) continue;
    const curHalf = b.maxHalfHeight * closeFrac;
    if (curHalf >= 11 && Math.abs(along - center) <= curHalf - 2) {
      return true;
    }
  }
  return false;
}

/** Drop breaches whose wall moved or vanished after a UI resize/layout change. */
export function pruneOrphanedBreaches<T extends BreachRecord>(
  breaches: T[],
  verticalDividers: readonly SolidDividerSpan[],
  horizontalDividers: readonly HorizontalDividerSpan[]
): T[] {
  return breaches.filter((b) => {
    const orient = b.orientation || 'vertical';
    if (orient === 'horizontal') {
      return horizontalDividers.some(
        (d) => Math.abs(d.y - b.y) <= 12 && b.x >= d.left - 8 && b.x <= d.right + 8
      );
    }
    return verticalDividers.some(
      (d) => Math.abs(d.x - b.x) <= 12 && b.y >= d.top - 8 && b.y <= d.bottom + 8
    );
  });
}

/** True if the straight segment (x1,y1)->(x2,y2) crosses an unbreached horizontal panel divider. */
export function segmentCrossesHorizontalDivider(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  dividers: readonly HorizontalDividerSpan[],
  isOpenAt?: (divY: number, x: number) => boolean
): boolean {
  const dy = y2 - y1;
  if (Math.abs(dy) < 1) return false;
  for (let i = 0; i < dividers.length; i++) {
    const d = dividers[i];
    if ((y1 < d.y - 3 && y2 > d.y) || (y1 > d.y + 3 && y2 < d.y)) {
      const t = (d.y - y1) / dy;
      const hx = x1 + (x2 - x1) * Math.max(0, Math.min(1, t));
      if (hx >= d.left - 4 && hx <= d.right + 4) {
        if (!isOpenAt || !isOpenAt(d.y, hx)) return true;
      }
    }
  }
  return false;
}

/**
 * Keeps a body of `radius` out of every unbreached horizontal panel divider (e.g. Code <-> Terminal,
 * Chat <-> Shell) during swinging, reeling, air, or ragdoll movement.
 */
export function resolveHorizontalDividerPenetration(params: {
  x: number;
  prevX?: number;
  y: number;
  prevY: number;
  radius: number;
  dividers: readonly HorizontalDividerSpan[];
  isOpenAt?: (divY: number, x: number) => boolean;
}): { y: number; blocked: boolean; side: -1 | 1; div: HorizontalDividerSpan | null } {
  const { x, prevX, prevY, radius, dividers, isOpenAt } = params;
  let y = params.y;
  let blocked = false;
  let side: -1 | 1 = -1;
  let hitDiv: HorizontalDividerSpan | null = null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { y, blocked, side, div: null };
  for (let i = 0; i < dividers.length; i++) {
    const d = dividers[i];
    if (x < d.left - 4 || x > d.right + 4) continue;
    const prevInSpan =
      prevX === undefined || !Number.isFinite(prevX) || (prevX >= d.left - 4 && prevX <= d.right + 4);
    const sameSideAsPrev = !prevInSpan || (prevY < d.y) === (y < d.y);
    const overlapping = Math.abs(y - d.y) < radius;
    if (!overlapping && sameSideAsPrev) continue;
    if (isOpenAt && isOpenAt(d.y, x)) continue;
    const s: -1 | 1 = !prevInSpan
      ? y <= d.y
        ? -1
        : 1
      : prevY < d.y
        ? -1
        : prevY > d.y
          ? 1
          : y <= d.y
            ? -1
            : 1;
    y = d.y + s * radius;
    blocked = true;
    side = s;
    hitDiv = d;
  }
  return { y, blocked, side, div: hitDiv };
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
