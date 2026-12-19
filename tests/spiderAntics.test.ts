import { describe, expect, it } from 'vitest';
import {
  CHANNEL_MAX_DEPTH,
  CURSOR_SPRITES,
  HUNT_FREEZE_SPEED,
  advanceChannel,
  biteHeat,
  biteOpenFrac,
  createChannel,
  createFlutterPaper,
  createHunt,
  lightningPoints,
  mugshotFor,
  pickDeskEvent,
  shouldZap,
  stepFlutterPaper,
  stepHunt,
  warPlanRoute,
  type BiteSpot,
} from '../src/lib/spiderAntics';

function seq(values: number[]): () => number {
  let i = 0;
  return () => values[i++ % values.length];
}

describe('laser channel', () => {
  it('bites in steps and digs deeper while the beam dwells', () => {
    const ch = createChannel();
    const out: BiteSpot[] = [];
    const rng = seq([0.5]);
    for (let i = 0; i < 60; i++) advanceChannel(ch, 100, 200, 0, -1, 1 / 60, rng, out);
    expect(out.length).toBeGreaterThan(15);
    expect(out.length).toBeLessThan(30);
    // Later bites sit further into the material (normal points up, so deeper = larger y).
    expect(out[out.length - 1].y).toBeGreaterThan(out[0].y + 4);
    expect(out[out.length - 1].depth).toBeLessThanOrEqual(CHANNEL_MAX_DEPTH);
  });

  it('a sweep leaves a continuous shallow groove', () => {
    const ch = createChannel();
    const out: BiteSpot[] = [];
    const rng = seq([0.5]);
    for (let i = 0; i < 60; i++) advanceChannel(ch, 100 + i * 2, 200, 0, -1, 1 / 60, rng, out);
    const xs = out.map((b) => b.x).sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) expect(xs[i] - xs[i - 1]).toBeLessThan(8);
    expect(Math.max(...out.map((b) => b.depth))).toBeLessThan(8);
  });

  it('a jump starts a new channel at the surface', () => {
    const ch = createChannel();
    const out: BiteSpot[] = [];
    const rng = seq([0.5]);
    for (let i = 0; i < 40; i++) advanceChannel(ch, 100, 200, 0, -1, 1 / 60, rng, out);
    const deep = ch.depth;
    out.length = 0;
    advanceChannel(ch, 300, 200, 0, -1, 1 / 60, rng, out);
    expect(ch.depth).toBeLessThan(deep);
    expect(out.length).toBe(1);
  });

  it('bites open fast, then heal shut, and cool down', () => {
    expect(biteOpenFrac(0, 3)).toBe(0);
    expect(biteOpenFrac(0.2, 3)).toBe(1);
    expect(biteOpenFrac(3, 3)).toBeCloseTo(0, 5);
    expect(biteHeat(0)).toBeGreaterThan(0.9);
    expect(biteHeat(3)).toBe(0);
  });
});

describe('fluttering paper', () => {
  it('glides down slowly and lands on the floor', () => {
    const rng = seq([0.3, 0.7, 0.5, 0.1]);
    const p = createFlutterPaper(200, 100, rng, 0.1);
    let maxVy = 0;
    for (let i = 0; i < 60 * 20 && !p.settled; i++) {
      stepFlutterPaper(p, 1 / 60, 600, rng);
      maxVy = Math.max(maxVy, p.vy);
    }
    expect(p.settled).toBe(true);
    expect(p.y).toBe(600);
    expect(maxVy).toBeLessThan(120);
  });

  it('a chaotic sheet spins', () => {
    const rng = seq([0.4, 0.6]);
    const p = createFlutterPaper(200, 100, rng, 0.9);
    const r0 = p.rot;
    for (let i = 0; i < 30; i++) stepFlutterPaper(p, 1 / 60, 2000, rng);
    expect(Math.abs(p.rot - r0)).toBeGreaterThan(0.05);
  });
});

describe('desk events', () => {
  it('never runs with reduced motion', () => {
    expect(pickDeskEvent(() => 0.5, { calm: true, sinceComputerFireMs: 1e9, sinceLeaveMs: 1e9 })).toBeNull();
  });
  it('keeps the computer fire on a long cooldown', () => {
    for (let r = 0; r < 1; r += 0.05) {
      expect(pickDeskEvent(() => r, { calm: false, sinceComputerFireMs: 1000, sinceLeaveMs: 1000 })).not.toBe('computerFire');
    }
  });
  it('can pick every event', () => {
    const seen = new Set<string>();
    for (let r = 0; r < 1; r += 0.01) {
      const ev = pickDeskEvent(() => r, { calm: false, sinceComputerFireMs: 1e9, sinceLeaveMs: 1e9 });
      if (ev) seen.add(ev);
    }
    expect([...seen].sort()).toEqual(['checkPerp', 'computerFire', 'digitize', 'leaveWithPapers']);
  });
});

describe('papers', () => {
  it('mugshots are deterministic and use a known sprite', () => {
    expect(mugshotFor(7)).toEqual(mugshotFor(7));
    for (let s = 0; s < 30; s++) expect(CURSOR_SPRITES[mugshotFor(s).sprite]).toBeTruthy();
  });
  it('war plan routes stay on the map and end at the target', () => {
    for (let s = 0; s < 20; s++) {
      const { pts, target } = warPlanRoute(s);
      expect(pts.length).toBeGreaterThanOrEqual(4);
      expect(pts[pts.length - 1]).toEqual(target);
      for (const p of pts) {
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.x).toBeLessThanOrEqual(1);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('cursor hunt', () => {
  const rng = seq([0.5, 0.2, 0.8]);
  it('creeps toward the pointer but stops short of it', () => {
    const h = createHunt(100, 600, rng);
    const o = stepHunt(h, { sx: 100, sy: 500, px: 600, py: 500, pointerSpeed: 0 }, 1 / 60, rng);
    expect(o.targetX).toBe(450);
    expect(o.speedCap).toBeGreaterThan(0);
    expect(o.speedCap).toBeLessThan(60);
    expect(o.crouch).toBe(true);
  });

  it('freezes when the pointer moves fast', () => {
    const h = createHunt(100, 600, rng);
    const o = stepHunt(h, { sx: 100, sy: 500, px: 600, py: 500, pointerSpeed: HUNT_FREEZE_SPEED + 100 }, 1 / 60, rng);
    expect(h.phase).toBe('freeze');
    const o2 = stepHunt(h, { sx: 100, sy: 500, px: 600, py: 500, pointerSpeed: 0 }, 1 / 60, rng);
    expect(o.speedCap).toBe(0);
    expect(o2.speedCap).toBe(0);
  });

  it('pounces on a still pointer in range: shoot, tug, reel, caught', () => {
    const h = createHunt(400, 600, rng);
    const events: string[] = [];
    for (let i = 0; i < 60 * 12 && h.phase !== 'done'; i++) {
      const o = stepHunt(h, { sx: 400, sy: 500, px: 600, py: 480, pointerSpeed: 0 }, 1 / 60, rng);
      if (o.event !== 'none') events.push(o.event);
    }
    expect(events).toEqual(['shoot', 'hit', 'caught']);
    expect(h.fake).not.toBeNull();
    expect(Math.hypot(h.fake!.x - 400, h.fake!.y - 494)).toBeLessThan(12);
  });

  it('gives up after a while', () => {
    const h = createHunt(100, 1600, rng);
    let done = false;
    for (let i = 0; i < 60 * 20; i++) {
      const o = stepHunt(h, { sx: 100, sy: 500, px: 1600, py: 100, pointerSpeed: 400 }, 1 / 60, rng);
      if (o.event === 'done') done = true;
    }
    expect(done).toBe(true);
  });
});

describe('zaps', () => {
  it('are rare and never in reduced motion', () => {
    expect(shouldZap(10_000, 0, () => 0, true)).toBe(false);
    expect(shouldZap(10_000, 9_000, () => 0, false)).toBe(false);
    expect(shouldZap(10_000, 0, () => 0, false)).toBe(true);
    expect(shouldZap(10_000, 0, () => 0.9, false)).toBe(false);
  });
  it('lightning keeps exact endpoints', () => {
    const out: number[] = [];
    lightningPoints(0, 0, 100, 0, 3, 1, 3, out);
    expect(out.length).toBe((8 + 1) * 2);
    expect(out.slice(0, 2)).toEqual([0, 0]);
    expect(out.slice(-2)).toEqual([100, 0]);
    expect(out.some((v, i) => i % 2 === 1 && v !== 0)).toBe(true);
  });
});
