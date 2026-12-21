import { describe, expect, it } from 'vitest';
import {
  extractSolidDividers,
  isBreachPassableAt,
  pruneOrphanedBreaches,
  resolveDividerPenetration,
  resolveHorizontalDividerPenetration,
  segmentCrossesHorizontalDivider,
  segmentCrossesSolidDivider,
} from '../src/lib/spiderDividers';

const walls = [
  { x: 4, top: 44, bottom: 796, nx: 1 as const, isDivider: false },
  { x: 598, top: 200, bottom: 796, nx: -1 as const, isDivider: true },
  { x: 602, top: 200, bottom: 796, nx: 1 as const, isDivider: true },
];
const dividers = extractSolidDividers(walls); // [{ x: 600, top: 200, bottom: 796 }]

describe('spider divider enforcement', () => {
  it('lets a body that passed over the divider top land on the far side instead of yanking it back', () => {
    // Last frame: above the divider's top end, on the left. This frame: dropped into the span on the right.
    const r = resolveDividerPenetration({ x: 630, prevX: 590, y: 210, prevY: 180, radius: 12, dividers });
    expect(r.blocked).toBe(false);
    expect(r.x).toBe(630);
  });

  it('still pushes a body that drops into the slab from above out to the side it is on', () => {
    const r = resolveDividerPenetration({ x: 604, prevX: 596, y: 210, prevY: 180, radius: 12, dividers });
    expect(r.blocked).toBe(true);
    expect(r.side).toBe(1);
    expect(r.x).toBe(612);
  });

  it('keeps the old behavior when prevY is omitted or inside the span (no tunnelling through)', () => {
    expect(resolveDividerPenetration({ x: 630, prevX: 590, y: 500, radius: 12, dividers }).x).toBe(588);
    expect(resolveDividerPenetration({ x: 630, prevX: 590, y: 500, prevY: 498, radius: 12, dividers }).x).toBe(588);
  });

  it('passes through only where the breach is open', () => {
    const open = (divX: number, y: number) => divX === 600 && Math.abs(y - 500) < 20;
    expect(resolveDividerPenetration({ x: 603, prevX: 586, y: 505, prevY: 505, radius: 12, dividers, isOpenAt: open }).blocked).toBe(
      false
    );
    // Same move a little lower, outside the hole: blocked.
    expect(resolveDividerPenetration({ x: 603, prevX: 586, y: 560, prevY: 560, radius: 12, dividers, isOpenAt: open }).blocked).toBe(
      true
    );
  });

  it('never throws or moves a non-finite position (NaN guards handle those)', () => {
    const r = resolveDividerPenetration({ x: Number.NaN, prevX: 590, y: 500, radius: 12, dividers });
    expect(r.blocked).toBe(false);
    expect(Number.isNaN(r.x)).toBe(true);
  });

  it('treats an anchor on the far face of a divider as crossing it (silk through the slab)', () => {
    // Far face sits at x=602, just past the centerline.
    expect(segmentCrossesSolidDivider(540, 500, 602, 430, dividers)).toBe(true);
    // Near face (x=598) is reachable without crossing.
    expect(segmentCrossesSolidDivider(540, 500, 598, 430, dividers)).toBe(false);
    // Above the divider's top end there is nothing to cross.
    expect(segmentCrossesSolidDivider(540, 120, 680, 110, dividers)).toBe(false);
  });

  it('blocks web swings and reeling through horizontal panel dividers unless breached', () => {
    const hDivs = [{ y: 500, left: 260, right: 1200 }];
    // Silk shot upward from Terminal (y=620) into Code Editor (y=300) crosses the horizontal divider
    expect(segmentCrossesHorizontalDivider(500, 620, 500, 300, hDivs)).toBe(true);
    // Reeling upward into the horizontal divider is blocked below it
    const blocked = resolveHorizontalDividerPenetration({
      x: 500,
      prevX: 500,
      y: 492,
      prevY: 530,
      radius: 12,
      dividers: hDivs,
    });
    expect(blocked.blocked).toBe(true);
    expect(blocked.side).toBe(1);
    expect(blocked.y).toBe(512);

    // Passing through a burned hole in the horizontal divider succeeds
    const open = (divY: number, x: number) => divY === 500 && Math.abs(x - 500) <= 14;
    expect(segmentCrossesHorizontalDivider(500, 620, 500, 300, hDivs, open)).toBe(false);
    expect(
      resolveHorizontalDividerPenetration({
        x: 500,
        prevX: 500,
        y: 492,
        prevY: 530,
        radius: 12,
        dividers: hDivs,
        isOpenAt: open,
      }).blocked
    ).toBe(false);
  });

  it('stops allowing wall passage once a burned hole begins sealing or its divider moves', () => {
    const breaches = [
      { x: 600, y: 400, maxHalfHeight: 18, openedAt: 1000, sealingAt: 2000, expiresAt: 3000, orientation: 'vertical' as const },
    ];
    // Wide open right after burn completes
    expect(isBreachPassableAt({ breaches, orientation: 'vertical', wallPos: 600, along: 400, nowPerf: 1500 })).toBe(true);
    // Outside hole height: blocked
    expect(isBreachPassableAt({ breaches, orientation: 'vertical', wallPos: 600, along: 425, nowPerf: 1500 })).toBe(false);
    // Past 72% closed while sealing (now=2400 -> closeFrac=0.60): solid again!
    expect(isBreachPassableAt({ breaches, orientation: 'vertical', wallPos: 600, along: 400, nowPerf: 2400 })).toBe(false);
    // When UI moves the divider from x=600 to x=480, the old breach is pruned
    expect(pruneOrphanedBreaches(breaches, [{ x: 480, top: 44, bottom: 800 }], [])).toEqual([]);
    expect(pruneOrphanedBreaches(breaches, [{ x: 602, top: 44, bottom: 800 }], [])).toHaveLength(1);
  });
});
