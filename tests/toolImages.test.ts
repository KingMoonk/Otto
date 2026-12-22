import { describe, expect, it } from 'vitest';
import { readMcpResult } from '../electron/mcpClient';
import { pickWindow } from '../electron/processManager';
import { captureScreen } from '../electron/screenCapture';

/** The first bytes of a PNG, which carry its size. */
function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(40);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

describe('readMcpResult', () => {
  it('hands pictures over as pictures, not as text', () => {
    const r = readMcpResult({ content: [{ type: 'text', text: 'done' }, { type: 'image', data: 'QUJD', mimeType: 'image/png' }] });
    expect(r).toEqual({ text: 'done\n[Image attached]', images: [{ base64: 'QUJD', mimeType: 'image/png' }] });
  });
  it('keeps base64 it cannot show out of the text', () => {
    const data = 'QUJD'.repeat(50);
    const r = readMcpResult({
      content: [
        { type: 'image', data, mimeType: 'image/svg+xml' },
        { type: 'audio', data, mimeType: 'audio/wav' },
        { type: 'resource', resource: { uri: 'file:///a.bin', blob: data } },
        { type: 'resource', resource: { uri: 'file:///a.txt', text: 'hello' } },
      ],
    });
    expect(r.images).toEqual([]);
    expect(r.text).not.toContain('QUJD');
    expect(r.text).toContain('file:///a.txt:\nhello');
  });
  it('shows two pictures at most and passes errors on', () => {
    const pic = { type: 'image', data: 'QUJD', mimeType: 'image/jpeg' };
    const r = readMcpResult({ isError: true, content: [pic, pic, pic] });
    expect(r.images).toHaveLength(2);
    expect(r.text).toMatch(/^The tool reported an error:/);
    expect(r.text).toContain('only the first 2');
  });
});

describe('captureScreen', () => {
  const source = (id: number, w: number, h: number) => ({ display_id: String(id), thumbnail: { isEmpty: () => false, toPNG: () => png(w, h) } });
  const runtime = (ids: number[]) =>
    ({
      desktopCapturer: { getSources: async () => [source(7, 720, 1280), source(3, 1280, 800)].filter((s) => ids.includes(Number(s.display_id))) },
      screen: {
        getAllDisplays: () => [{ id: 7, bounds: { x: 1920, y: 0 } }, { id: 3, bounds: { x: 0, y: 0 } }],
        getPrimaryDisplay: () => ({ id: 3 }),
      },
    }) as unknown as Parameters<typeof captureScreen>[0];

  it('takes the main screen and reports its real size', async () => {
    expect(await captureScreen(runtime([3, 7]))).toMatchObject({ text: expect.stringMatching(/screen 1 of 2 .*1280x800/) });
    expect(await captureScreen(runtime([3]))).toMatchObject({ text: 'Captured the screen, 1280x800 pixels, attached as an image.' });
  });
  it('takes the screen asked for, counted left to right', async () => {
    expect(await captureScreen(runtime([3, 7]), 2)).toMatchObject({ text: expect.stringMatching(/screen 2 of 2 .*720x1280/) });
    expect(await captureScreen(runtime([3, 7]), 5)).toEqual({ problem: expect.stringMatching(/no screen 5.*has 2/) });
    expect(await captureScreen(null)).toHaveProperty('problem');
  });
});

describe('pickWindow', () => {
  const wins = [{ pid: 1, processName: 'app', title: 'My App' }, { pid: 1, processName: 'app', title: 'Save file' }];
  it('finds a window by title, or takes the main one', () => {
    expect(pickWindow(wins, '')).toBe(wins[0]);
    expect(pickWindow(wins, 'save')).toBe(wins[1]);
    expect(pickWindow(wins, 'Print')).toBeUndefined();
  });
});
