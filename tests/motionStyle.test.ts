import { describe, expect, it } from 'vitest';
import { inSmallSteps, motionFrameDelayMs } from '../src/lib/motionStyle';

describe('motionStyle stop-motion cadence', () => {
  it('runs crisp animated-on-3s timings in stop-motion mode and keeps dragging smooth at 60fps', () => {
    expect(motionFrameDelayMs({ tier: 'lively', calmLevel: 0, stopMotion: true })).toBe(58);
    expect(motionFrameDelayMs({ tier: 'idle', calmLevel: 0, stopMotion: true })).toBe(100);
    expect(motionFrameDelayMs({ tier: 'sleep', calmLevel: 0, stopMotion: true })).toBe(220);
    expect(motionFrameDelayMs({ tier: 'portrait', calmLevel: 0, stopMotion: true })).toBe(110);
    expect(motionFrameDelayMs({ tier: 'portraitActive', calmLevel: 0, stopMotion: true })).toBe(68);
    expect(motionFrameDelayMs({ tier: 'lively', calmLevel: 0, dragging: true, stopMotion: true })).toBe(0);
    expect(motionFrameDelayMs({ tier: 'idle', calmLevel: 2, dragging: true, stopMotion: true })).toBe(0);
  });

  it('scales down further under calm levels 1 and 2 in stop-motion mode', () => {
    expect(motionFrameDelayMs({ tier: 'lively', calmLevel: 1, stopMotion: true })).toBeGreaterThan(
      motionFrameDelayMs({ tier: 'lively', calmLevel: 0, stopMotion: true })
    );
    expect(motionFrameDelayMs({ tier: 'lively', calmLevel: 2, stopMotion: true })).toBeGreaterThan(
      motionFrameDelayMs({ tier: 'lively', calmLevel: 1, stopMotion: true })
    );
    expect(motionFrameDelayMs({ tier: 'idle', calmLevel: 2, stopMotion: true })).toBeGreaterThanOrEqual(240);
  });

  it('preserves full 60fps lively timing when switched to smooth mode', () => {
    expect(motionFrameDelayMs({ tier: 'lively', calmLevel: 0, stopMotion: false })).toBe(0);
    expect(motionFrameDelayMs({ tier: 'idle', calmLevel: 0, stopMotion: false })).toBe(34);
    expect(motionFrameDelayMs({ tier: 'portrait', calmLevel: 0, stopMotion: false })).toBe(48);
  });

  it('never slows down powers, but still lets them rest with the calm levels', () => {
    for (const tier of ['lively', 'idle'] as const) {
      expect(motionFrameDelayMs({ tier, calmLevel: 0, power: true, stopMotion: true })).toBe(motionFrameDelayMs({ tier, calmLevel: 0, stopMotion: false }));
    }
    expect(motionFrameDelayMs({ tier: 'lively', calmLevel: 0, power: true, stopMotion: true })).toBe(0);
    expect(motionFrameDelayMs({ tier: 'lively', calmLevel: 2, power: true, stopMotion: true })).toBe(110);
  });

  it("keeps the spider's antenna spring settling at every frame rate", () => {
    for (const dt of [0.016, 0.034, 0.066, 0.1, 0.12, 0.3]) {
      let x = 1;
      let v = 0;
      for (let i = 0; i < 60; i++) {
        inSmallSteps(dt, (h) => {
          v += (-x * 165 - v * 14) * h;
          x += v * h;
        });
        expect(Math.abs(x)).toBeLessThan(1.5);
      }
      expect(Math.abs(x)).toBeLessThan(0.02);
    }
  });
});
