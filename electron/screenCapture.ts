import { pngSize } from './toolHelpers';

type Runtime = Partial<Pick<typeof import('electron'), 'desktopCapturer' | 'screen'>>;

/** Longest side of the picture: enough to read a window's text without flooding a small model. */
const MAX_SIDE = 1280;

/** One whole screen as a PNG: number `wanted` (1, 2, ...), or the main one. */
export async function captureScreen(rt: Runtime | null, wanted?: unknown): Promise<{ base64: string; text: string } | { problem: string }> {
  if (!rt?.desktopCapturer?.getSources) return { problem: 'Screenshots need the Otto app window (not available here).' };
  const sources = await rt.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: MAX_SIDE, height: MAX_SIDE } });
  if (sources.length === 0) return { problem: 'Unable to capture the screen.' };

  // Left to right, so "screen 2" is the same one every time.
  const displays = [...(rt.screen?.getAllDisplays?.() ?? [])].sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
  const order = (s: (typeof sources)[number]) => {
    const i = displays.findIndex((d) => String(d.id) === s.display_id);
    return i < 0 ? displays.length : i;
  };
  const screens = [...sources].sort((a, b) => order(a) - order(b));

  let index = 0;
  if (wanted === undefined || wanted === null || wanted === '') {
    const main = String(rt.screen?.getPrimaryDisplay?.().id ?? '');
    index = Math.max(0, screens.findIndex((s) => s.display_id === main));
  } else {
    index = Math.round(Number(wanted)) - 1;
    if (!screens[index]) return { problem: `There is no screen ${String(wanted)}: this PC has ${screens.length} (numbered from 1, left to right).` };
  }

  const shot = screens[index];
  if (shot.thumbnail.isEmpty()) return { problem: 'Unable to capture the screen.' };
  const base64 = shot.thumbnail.toPNG().toString('base64');
  const size = pngSize(base64);
  const which = screens.length > 1 ? `screen ${index + 1} of ${screens.length} (screen=1 to ${screens.length} picks another)` : 'the screen';
  return { base64, text: `Captured ${which}${size ? `, ${size.w}x${size.h} pixels` : ''}, attached as an image.` };
}
