import { describe, expect, it } from 'vitest';
import { motionFrameDelayMs } from '../src/lib/motionStyle';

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
});
