import { describe, expect, it, vi, beforeEach } from 'vitest';

describe('auraPulse', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('rises fast on a pulse, then decays back to zero and stops', async () => {
    const frames: FrameRequestCallback[] = [];
    let now = 0;
    const styles: Record<string, string> = {};
    const el = { style: { setProperty: (k: string, v: string) => (styles[k] = v) } };
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', {
      hidden: false,
      documentElement: { dataset: {} },
      querySelectorAll: () => [el],
    });
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('performance', { now: () => now });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    const { pulseAura, auraEnergy } = await import('../src/lib/auraPulse');
    const step = (ms: number) => {
      now += ms;
      const cb = frames.shift();
      cb?.(now);
    };
    pulseAura(0.5);
    for (let i = 0; i < 6; i++) step(16);
    expect(auraEnergy()).toBeGreaterThan(0.3);
    expect(Number(styles['--aura-energy'])).toBeGreaterThan(0.3);
    for (let i = 0; i < 400 && frames.length; i++) step(16);
    expect(frames.length).toBe(0);
    expect(styles['--aura-energy']).toBe('0.000');
    vi.unstubAllGlobals();
  });

  it('does nothing when animations are off', async () => {
    const raf = vi.fn();
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { hidden: false, documentElement: { dataset: { animations: 'off' } }, querySelectorAll: () => [] });
    vi.stubGlobal('requestAnimationFrame', raf);
    const { pulseAura } = await import('../src/lib/auraPulse');
    pulseAura(1);
    expect(raf).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
