import { describe, expect, it } from 'vitest';
import {
  DRONE_BURST_ROUNDS,
  blastFalloff,
  blastLaunch,
  createDrone,
  makeRayHit,
  raycastRects,
  selectBlastVictims,
  stepDrone,
  type DroneRect,
  type DroneWorld,
} from '../src/lib/spiderDrones';

/** Deterministic rng for repeatable drone runs. */
function seq(values: number[]): () => number {
  let i = 0;
  return () => values[i++ % values.length];
}

const world = (homeX = 100, homeY = 500): DroneWorld => ({
  left: 0,
  right: 1000,
  top: 40,
  bottom: 700,
  homeX,
  homeY,
  pickTarget: () => null,
});

describe('blast radius selection', () => {
  it('falloff is full at the center, zero at and beyond the edge, and never increases outward', () => {
    expect(blastFalloff(0, 40)).toBe(1);
    expect(blastFalloff(40, 40)).toBe(0);
    expect(blastFalloff(55, 40)).toBe(0);
    let prev = 1;
    for (let d = 0; d <= 40; d += 2) {
      const f = blastFalloff(d, 40);
      expect(f).toBeLessThanOrEqual(prev);
      prev = f;
    }
  });

  it('picks only things inside the radius, nearest first, capped', () => {
    const items = [
      { x: 130, y: 100, id: 'far-in' },
      { x: 104, y: 100, id: 'near' },
      { x: 200, y: 100, id: 'outside' },
      { x: 100, y: 120, id: 'mid' },
    ];
    const v = selectBlastVictims(items, 100, 100, 40, 10);
    expect(v.map((x) => x.item.id)).toEqual(['near', 'mid', 'far-in']);
    expect(v[0].falloff).toBeGreaterThan(v[2].falloff);
    expect(selectBlastVictims(items, 100, 100, 40, 2).map((x) => x.item.id)).toEqual(['near', 'mid']);
  });

  it('skips victims packed closer than the spacing, and points straight up at the center', () => {
    const items = [
      { x: 100, y: 100 },
      { x: 102, y: 100 },
      { x: 112, y: 100 },
    ];
    const v = selectBlastVictims(items, 100, 100, 40, 10, 6);
    expect(v.length).toBe(2);
    expect(v[0].dirX).toBe(0);
    expect(v[0].dirY).toBe(-1);
  });

  it('throws things outward and upward, harder near the center', () => {
    const near = blastLaunch({ dirX: 1, dirY: 0, falloff: 1 }, 300);
    const far = blastLaunch({ dirX: 1, dirY: 0, falloff: 0.1 }, 300);
    expect(near.vx).toBeGreaterThan(far.vx);
    expect(near.vx).toBeGreaterThan(0);
    expect(near.vy).toBeLessThan(0);
  });
});

describe('drone hitscan', () => {
  const rects: DroneRect[] = [
    { left: 200, top: 90, right: 260, bottom: 110, kind: 'text' },
    { left: 150, top: 0, right: 154, bottom: 400, kind: 'divider' },
    { left: 0, top: 0, right: 40, bottom: 400, kind: 'text' }, // contains the origin below: ignored
  ];

  it('hits the nearest rect on the way and reports its face normal', () => {
    const hit = makeRayHit();
    expect(raycastRects(20, 100, 1, 0, rects, 500, hit)).toBe(true);
    expect(hit.kind).toBe('divider');
    expect(hit.x).toBeCloseTo(150);
    expect(hit.nx).toBe(-1);
    expect(hit.ny).toBe(0);
  });

  it('misses cleanly and reuses the result object', () => {
    const hit = makeRayHit();
    raycastRects(300, 300, 0, 1, rects, 100, hit);
    expect(hit.hit).toBe(false);
    expect(hit.y).toBeCloseTo(400);
    raycastRects(230, 300, 0, -1, rects, 500, hit);
    expect(hit.hit).toBe(true);
    expect(hit.kind).toBe('text');
    expect(hit.y).toBeCloseTo(110);
    expect(hit.ny).toBe(1);
  });
});

describe('drones', () => {
  it('a kamikaze drone shoots its bursts, then dives onto the target and explodes there', () => {
    const d = createDrone({ x: 100, y: 500, targetX: 400, targetY: 300, kamikazeChance: 1, rng: seq([0.3, 0.5, 0.2, 0.4]) });
    expect(d.kamikaze).toBe(true);
    let shots = 0;
    let exploded = false;
    for (let i = 0; i < 60 * 20 && !exploded; i++) {
      const ev = stepDrone(d, 1 / 60, world(), () => 0.5);
      if (ev === 'shot') shots++;
      if (ev === 'explode') exploded = true;
    }
    expect(exploded).toBe(true);
    expect(shots).toBeGreaterThanOrEqual(DRONE_BURST_ROUNDS);
    expect(Math.hypot(d.x - 400, d.y - 300)).toBeLessThan(20);
    expect(d.phase).toBe('gone');
  });

  it('a regular drone flies home after its bursts and docks', () => {
    const d = createDrone({ x: 100, y: 500, targetX: 500, targetY: 200, kamikazeChance: 0, rng: () => 0.5 });
    const events: string[] = [];
    for (let i = 0; i < 60 * 20 && d.phase !== 'gone'; i++) {
      const ev = stepDrone(d, 1 / 60, world(), () => 0.9);
      if (ev !== 'none') events.push(ev);
    }
    expect(events).not.toContain('explode');
    expect(events[events.length - 1]).toBe('docked');
    expect(events.filter((e) => e === 'shot').length).toBeGreaterThan(0);
  });

  it('stays inside the play area', () => {
    const d = createDrone({ x: 10, y: 50, targetX: -500, targetY: -500, kamikazeChance: 0, rng: () => 0.1 });
    for (let i = 0; i < 300; i++) {
      stepDrone(d, 1 / 60, world(), () => 0.5);
      expect(d.x).toBeGreaterThanOrEqual(0);
      expect(d.y).toBeGreaterThanOrEqual(40);
    }
  });
});
