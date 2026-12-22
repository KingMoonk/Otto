import { describe, expect, it } from 'vitest';
import {
  clampXToPlatform,
  findFloorSupport,
  findMatchingLivePlatform,
  hasVisibleBorder,
  hasVisibleColor,
  intersectClipBounds,
  isWalkableUiControl,
  pickSupportedTunnelTarget,
  shiftPlatformsOnScroll,
  type SurfaceRect,
} from '../src/lib/spiderSurface';

const VIEWPORT = { width: 1440, height: 900, ceilingY: 44 };

describe('spider walkable surface visibility & no-empty-space physics helpers', () => {
  it('rejects elements scrolled above or below a scroll container clip window', () => {
    const scrollClip = { left: 236, top: 108, right: 1072, bottom: 768 };

    // Scrolled above the chat scroll viewport (behind the header bar) -> rejected
    expect(
      intersectClipBounds({ left: 305, top: 44, right: 454, bottom: 60 }, scrollClip, VIEWPORT)
    ).toBeNull();

    // Scrolled below the chat scroll viewport (behind the composer form) -> rejected
    expect(
      intersectClipBounds({ left: 305, top: 774, right: 620, bottom: 794 }, scrollClip, VIEWPORT)
    ).toBeNull();

    // Clipped off to the right past the viewport -> rejected
    expect(
      intersectClipBounds({ left: 1456, top: 78, right: 1537, bottom: 99 }, { left: 0, top: 44, right: 1440, bottom: 900 }, VIEWPORT)
    ).toBeNull();

    // Fully inside visible scroll viewport -> kept and clamped cleanly
    expect(
      intersectClipBounds({ left: 305, top: 300, right: 640, bottom: 320 }, scrollClip, VIEWPORT)
    ).toEqual({ left: 305, top: 300, right: 640, bottom: 320 });
  });

  it('rejects invisible hover buttons and borderless transparent textarea interiors', () => {
    // Opacity-0 hover button in chat bubble -> rejected
    expect(
      isWalkableUiControl({
        tagName: 'BUTTON',
        width: 59,
        height: 19,
        opacity: 0,
        hasText: true,
        hasIcon: true,
        hasVisibleBg: false,
        hasVisibleBorder: false,
      })
    ).toBe(false);

    // Transparent borderless chat <textarea> interior -> rejected (no phantom mid-box floor)
    expect(
      isWalkableUiControl({
        tagName: 'TEXTAREA',
        width: 759,
        height: 48,
        opacity: 1,
        hasText: false,
        hasIcon: false,
        hasVisibleBg: false,
        hasVisibleBorder: false,
      })
    ).toBe(false);

    // Hidden file input -> rejected
    expect(
      isWalkableUiControl({
        tagName: 'INPUT',
        inputType: 'file',
        width: 120,
        height: 24,
        opacity: 1,
        hasText: false,
        hasIcon: false,
        hasVisibleBg: true,
        hasVisibleBorder: true,
      })
    ).toBe(false);

    // Visibly bordered search input -> allowed
    expect(
      isWalkableUiControl({
        tagName: 'INPUT',
        inputType: 'text',
        width: 180,
        height: 28,
        opacity: 1,
        hasText: false,
        hasIcon: false,
        hasVisibleBg: false,
        hasVisibleBorder: true,
      })
    ).toBe(true);

    // Visible icon/text button -> allowed
    expect(
      isWalkableUiControl({
        tagName: 'BUTTON',
        width: 84,
        height: 26,
        opacity: 1,
        hasText: true,
        hasIcon: false,
        hasVisibleBg: false,
        hasVisibleBorder: false,
      })
    ).toBe(true);
  });

  it('detects visible colors and borders accurately including modern CSS Color 4 slash alpha', () => {
    expect(hasVisibleColor('transparent')).toBe(false);
    expect(hasVisibleColor('rgba(0, 0, 0, 0)')).toBe(false);
    expect(hasVisibleColor('oklab(0.2 0 0 / 0)')).toBe(false);
    expect(hasVisibleColor('rgb(21, 24, 33)')).toBe(true);
    expect(hasVisibleColor('oklab(0.797 -0.11 -0.07 / 0.15)')).toBe(true);

    expect(hasVisibleBorder('0px', 'solid', 'rgb(100, 100, 100)')).toBe(false);
    expect(hasVisibleBorder('1px', 'none', 'rgb(100, 100, 100)')).toBe(false);
    expect(hasVisibleBorder('1px', 'solid', 'rgba(0, 0, 0, 0)')).toBe(false);
    expect(hasVisibleBorder('1px', 'solid', 'rgba(34, 211, 238, 0.25)')).toBe(true);
  });

  it('findFloorSupport ignores panel background boxes and empty gaps, picking closest real ledge/text', () => {
    const platforms: SurfaceRect[] = [
      { left: 236, top: 44, right: 1072, bottom: 895, width: 836, height: 851, kind: 'panel' },
      { left: 300, top: 300, right: 520, bottom: 320, width: 220, height: 20, kind: 'text' },
      { left: 0, top: 896, right: 1440, bottom: 924, width: 1440, height: 28, kind: 'ledge' },
    ];

    // Middle of empty black chat background -> NO support!
    expect(findFloorSupport(600, 500, platforms)).toBeNull();
    // To the right of the text line -> NO support!
    expect(findFloorSupport(600, 300, platforms)).toBeNull();
    // On the panel top rect -> ignored because kind === 'panel'!
    expect(findFloorSupport(600, 44, platforms)).toBeNull();
    // Directly on the text line -> supported!
    expect(findFloorSupport(400, 302, platforms)?.kind).toBe('text');
    // Directly on the bottom window floor -> supported!
    expect(findFloorSupport(600, 896, platforms)?.kind).toBe('ledge');
  });

  it('shifts scrolled text platforms cleanly without reflow and drops platforms that scroll out of view', () => {
    const scroller = { id: 'chat-scroll' };
    const other = { id: 'sidebar-scroll' };
    const lineNearTop: SurfaceRect = {
      left: 300,
      top: 120,
      right: 600,
      bottom: 140,
      width: 300,
      height: 20,
      kind: 'text',
      scrollContainer: scroller,
      clipTop: 108,
      clipBottom: 768,
    };
    const lineMid: SurfaceRect = {
      left: 300,
      top: 300,
      right: 600,
      bottom: 320,
      width: 300,
      height: 20,
      kind: 'text',
      scrollContainer: scroller,
      clipTop: 108,
      clipBottom: 768,
    };
    const sidebarItem: SurfaceRect = {
      left: 20,
      top: 200,
      right: 180,
      bottom: 220,
      width: 160,
      height: 20,
      kind: 'text',
      scrollContainer: other,
      clipTop: 60,
      clipBottom: 880,
    };

    // Scrolling down by 40px pushes lineNearTop to y=80 (< clipTop 108) -> removed!
    const res = shiftPlatformsOnScroll([lineNearTop, lineMid, sidebarItem], scroller, 40);
    expect(res.removed.has(lineNearTop)).toBe(true);
    expect(res.next).toHaveLength(2);
    expect(lineMid.top).toBe(260);
    expect(sidebarItem.top).toBe(200);
  });

  it('clamps desk/windup horizontal steps to the supporting platform and re-verifies live platforms after flight', () => {
    const narrowWord: SurfaceRect = { left: 400, top: 300, right: 440, bottom: 318, width: 40, height: 18, kind: 'text' };
    expect(clampXToPlatform(370, narrowWord, 5)).toBe(405);
    expect(clampXToPlatform(470, narrowWord, 5)).toBe(435);

    // After a zip flight, if the target text line vanished from livePlatforms, matching returns null
    expect(findMatchingLivePlatform(narrowWord, [], 420)).toBeNull();
    expect(findMatchingLivePlatform(narrowWord, [narrowWord], 420)).toBe(narrowWord);
  });

  it('pickSupportedTunnelTarget never emerges in empty black chat background', () => {
    const floor: SurfaceRect = { left: 0, top: 896, right: 1440, bottom: 924, width: 1440, height: 28, kind: 'ledge' };
    const panelOnly: SurfaceRect = { left: 236, top: 44, right: 1072, bottom: 895, width: 836, height: 851, kind: 'panel' };

    // Empty chat window with only the bottom floor -> tunnel lands strictly on the bottom floor!
    const dest = pickSupportedTunnelTarget({
      platforms: [panelOnly, floor],
      dividers: [{ x: 233 }],
      originX: 500,
      originY: 884,
      vw: 1440,
      vh: 900,
      ceilingY: 44,
      footOffset: 11.6,
      rng: () => 0.5,
    });
    expect(Math.abs(dest.y - (896 - 11.6))).toBeLessThan(0.01);
  });
});
