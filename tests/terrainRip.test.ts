import { describe, expect, it } from 'vitest';
import {
  createRipChunk,
  ripFinished,
  ropeTension,
  stepRipChunk,
  strainRip,
  tearRip,
  relaxRip,
  moundTarget,
  neckIntegrity,
  wireSnapThresholds,
  wiresHolding,
  RIP_TEAR_TENSION,
  WIRE_SNAP_GAP_S,
  type RipDebris,
} from '../src/lib/terrainRip';

const env = { surfaceBelow: () => null, floorY: 600, left: 0, right: 800, top: 0 };

describe('terrain rips', () => {
  it('ground chunk is a mound on the material side of the surface', () => {
    const c = createRipChunk({ surface: 'ledge', x: 100, y: 200, inwardX: 0, inwardY: 1, radius: 16 });
    // Every vertex sits on or below the surface line (inward = +y), with a little jitter.
    expect(c.verts.every((v) => v.y >= -1)).toBe(true);
    expect(Math.max(...c.verts.map((v) => v.y))).toBeGreaterThan(10);
  });

  it('text chunk wraps the exact character box', () => {
    const c = createRipChunk({
      surface: 'text',
      x: 55,
      y: 110,
      inwardX: 0,
      inwardY: -1,
      glyph: 'x',
      glyphRect: { left: 50, top: 102, right: 60, bottom: 118 },
    });
    expect(c.glyphBox).toEqual({ left: -5, top: -8, right: 5, bottom: 8 });
    expect(c.size).toBeGreaterThan(5);
  });

  it('tension builds, tears at 1, and the torn chunk falls, crumbles and heals', () => {
    const c = createRipChunk({ surface: 'divider', x: 300, y: 300, inwardX: 1, inwardY: 0, radius: 14, healSeconds: 1 });
    expect(strainRip(c, 0.5, -1, 0)).toBe(false);
    expect(c.x).toBeLessThan(300); // lifts toward the pull
    expect(strainRip(c, 1, -1, 0)).toBe(true);
    const debris: RipDebris[] = [];
    tearRip(c, -1, 0, 200, (d) => debris.push(d));
    expect(c.stage).toBe('torn');
    expect(debris.length).toBeGreaterThan(5);
    let steps = 0;
    while (!ripFinished(c) && steps < 2000) {
      stepRipChunk(c, 1 / 60, env, null, (d) => debris.push(d));
      steps++;
    }
    expect(ripFinished(c)).toBe(true);
    expect(c.y).toBeLessThanOrEqual(601);
  });

  it('a held rope keeps the chunk within reach', () => {
    const c = createRipChunk({ surface: 'ceiling', x: 100, y: 50, inwardX: 0, inwardY: -1, radius: 12 });
    strainRip(c, 1, 0, 1);
    tearRip(c, 0, 1, 50, () => undefined);
    for (let i = 0; i < 120; i++) stepRipChunk(c, 1 / 60, env, { x: 100, y: 150, len: 40 }, () => undefined);
    expect(Math.hypot(c.x - 100, c.y - 150)).toBeLessThan(60);
    expect(c.attached).toBe(true);
  });

  it('relaxing an untorn chunk leaves no hole', () => {
    const c = createRipChunk({ surface: 'ledge', x: 0, y: 0, inwardX: 0, inwardY: 1 });
    strainRip(c, 0.4, 0, -1);
    relaxRip(c);
    expect(ripFinished(c)).toBe(true);
  });

  it('wire snap thresholds ascend over the end of the pull and the last one is the tear', () => {
    expect(wireSnapThresholds(0)).toEqual([]);
    expect(wireSnapThresholds(1)).toEqual([RIP_TEAR_TENSION]);
    for (let n = 2; n <= 6; n++) {
      const t = wireSnapThresholds(n);
      expect(t.length).toBe(n);
      expect(t[n - 1]).toBe(RIP_TEAR_TENSION);
      expect(t[0]).toBeGreaterThan(0.7);
      for (let i = 1; i < n; i++) expect(t[i]).toBeGreaterThan(t[i - 1]);
    }
  });

  it('the mound rises with tension, gradually, while its dirt neck gives way', () => {
    for (let t = 0; t < 1; t += 0.05) {
      expect(moundTarget(t + 0.05)).toBeGreaterThanOrEqual(moundTarget(t));
      expect(neckIntegrity(t + 0.05)).toBeLessThanOrEqual(neckIntegrity(t));
    }
    expect(neckIntegrity(0.3)).toBe(1);
    expect(neckIntegrity(0.95)).toBe(0);

    const c = createRipChunk({ surface: 'ledge', x: 100, y: 200, inwardX: 0, inwardY: 1, radius: 16 });
    const debris: RipDebris[] = [];
    // One frame at high tension only moves it part of the way (granular, not a jump).
    strainRip(c, 0.7, 0, -1, 1 / 60, (d) => debris.push(d));
    expect(c.mound).toBeGreaterThan(0);
    expect(c.mound).toBeLessThan(moundTarget(0.7) * 0.2);
    let lastLift = 200 - c.y;
    for (let i = 0; i < 120; i++) {
      strainRip(c, 0.7, 0, -1, 1 / 60, (d) => debris.push(d));
      expect(200 - c.y).toBeGreaterThanOrEqual(lastLift - 1.5); // allow the wobble
      lastLift = 200 - c.y;
    }
    expect(c.mound).toBeCloseTo(moundTarget(0.7), 2);
    expect(200 - c.y).toBeGreaterThan(5); // tugged up (y decreases) out of the ledge
    expect(debris.length).toBeGreaterThan(3); // crumbs trickle off
    expect(debris.some((d) => d.kind === 'pebble' || d.kind === 'dust' || d.kind === 'pcb')).toBe(true);
  });

  it('wires snap strand by strand, in threshold order, and the clump only breaks away after the last', () => {
    const c = createRipChunk({ surface: 'divider', x: 300, y: 300, inwardX: 1, inwardY: 0, radius: 14, wireCount: 4 });
    expect(c.wires.length).toBe(4);
    const order = [...c.wires].sort((a, b) => a.snapAt - b.snapAt);
    const snappedOrder: number[] = [];
    const snapTimes: number[] = [];
    const debris: RipDebris[] = [];
    let torn = false;
    let time = 0;
    for (let i = 0; i < 600 && !torn; i++) {
      const before = wiresHolding(c);
      torn = strainRip(c, 1, -1, 0, 1 / 60, (d) => debris.push(d));
      time += 1 / 60;
      const after = wiresHolding(c);
      expect(before - after).toBeLessThanOrEqual(1); // never two at once
      if (after < before) {
        snapTimes.push(time);
        snappedOrder.push(c.wires.findIndex((w) => w.snapped && w.snapAge === 0));
      }
    }
    expect(torn).toBe(true);
    expect(wiresHolding(c)).toBe(0);
    expect(snappedOrder.map((i) => c.wires[i])).toEqual(order);
    for (let i = 1; i < snapTimes.length; i++) expect(snapTimes[i] - snapTimes[i - 1]).toBeGreaterThanOrEqual(WIRE_SNAP_GAP_S - 1e-9);
    expect(debris.some((d) => d.kind === 'spark')).toBe(true);
  });

  it('wires hold the clump below their thresholds', () => {
    const c = createRipChunk({ surface: 'wall', x: 4, y: 300, inwardX: -1, inwardY: 0, radius: 14, wireCount: 3 });
    for (let i = 0; i < 120; i++) expect(strainRip(c, 0.75, 1, 0, 1 / 60)).toBe(false);
    expect(wiresHolding(c)).toBe(3);
  });

  it('an instant rip snaps every wire at once', () => {
    const c = createRipChunk({ surface: 'ledge', x: 0, y: 0, inwardX: 0, inwardY: 1, radius: 12, wireCount: 3 });
    tearRip(c, 0, -1, 200, () => undefined);
    expect(wiresHolding(c)).toBe(0);
    expect(c.stage).toBe('torn');
  });

  it('text never gets wires', () => {
    const c = createRipChunk({
      surface: 'text',
      x: 55,
      y: 110,
      inwardX: 0,
      inwardY: -1,
      glyph: 'x',
      glyphRect: { left: 50, top: 102, right: 60, bottom: 118 },
      wireCount: 4,
    });
    expect(c.wires.length).toBe(0);
  });

  it('rope tension maps stretch to 0..1', () => {
    expect(ropeTension(100, 100, 0.4)).toBe(0);
    expect(ropeTension(120, 100, 0.4)).toBeCloseTo(0.5);
    expect(ropeTension(200, 100, 0.4)).toBe(1);
  });
});
