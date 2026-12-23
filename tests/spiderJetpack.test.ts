import { afterEach, describe, expect, it, vi } from 'vitest';
import { SPIDER_LEG_SPECS } from '../src/components/OmniMechMascot';
import {
  cancelJet,
  createJet,
  jetActive,
  jetKinematic,
  jetPose,
  startJetRun,
  stepJet,
  type JetFx,
  type JetPointer,
  type LetterHit,
} from '../src/components/spiderJetpackAntic';
import type { AnticsHost, AnticsPhys, AnticsPlatform } from '../src/components/spiderAnticsController';
import { CURSOR_SHAPES, cursorShapeFor, distanceOutside, outlinePoint, pushOutside } from '../src/lib/cursorShape';
import { flattenBackgrounds, parseComputedColor } from '../src/lib/solidBackground';
import {
  FLIGHT_SECONDS,
  LEGS,
  LETTER_GAP,
  LETTER_GAP_MIN,
  MASCOT_SCALE,
  createFlight,
  createRide,
  farEnough,
  isEdible,
  kneeOf,
  legsHolding,
  letterSpots,
  rideMood,
  ridingLegs,
  stepFlight,
  stepRide,
  throwVelocity,
  toMascotSpace,
  type Ride,
  type Vec,
} from '../src/lib/spiderJetpack';
import { parseSpiderSlashCommand } from '../src/lib/spiderSlash';

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const line = (left: number, top: number, width: number) => ({ left, right: left + width, top, bottom: top + 16 });
const ARROW = CURSOR_SHAPES.arrow;
const FRAME = 1 / 60;

describe('finding letters', () => {
  it('wants the next letter well away from the last one, and not beside any other', () => {
    const eaten = [{ x: 100, y: 100 }, { x: 400, y: 100 }];
    expect(farEnough(400 + LETTER_GAP - 1, 100, eaten)).toBe(false);
    expect(farEnough(400 + LETTER_GAP + 1, 100, eaten)).toBe(true);
    // Far from the last one, but right beside the first.
    expect(farEnough(120, 100, eaten)).toBe(false);
  });

  it('never offers a letter near the one before it, even when text is scarce', () => {
    const lines = [line(100, 200, 260), line(100, 230, 260)];
    for (let seed = 0; seed < 30; seed++) {
      const rng = seeded(seed);
      const eaten: Vec[] = [];
      for (let n = 0; n < 5; n++) {
        const from = eaten[eaten.length - 1] ?? { x: 200, y: 190 };
        const [spot] = letterSpots(lines, from, eaten, rng);
        if (!spot) break;
        if (n > 0) expect(Math.hypot(spot.x - from.x, spot.y - from.y)).toBeGreaterThanOrEqual(LETTER_GAP_MIN);
        eaten.push({ x: spot.x, y: spot.y });
      }
      expect(eaten.length).toBeGreaterThan(1);
    }
  });

  it('gives up when nothing is far enough away', () => {
    expect(letterSpots([line(100, 200, 60)], { x: 130, y: 190 }, [{ x: 130, y: 208 }], seeded(1))).toEqual([]);
    expect(letterSpots([], { x: 0, y: 0 }, [], seeded(1))).toEqual([]);
  });

  it('eats letters, digits and code, not spaces or box drawing', () => {
    for (const g of ['a', 'Z', '7', 'é', '{', ';', '=']) expect(isEdible(g)).toBe(true);
    for (const g of [' ', '', '─', 'ab', '.']) expect(isEdible(g)).toBe(false);
  });
});

function flyTo(cursor: (t: number) => Vec, seed: number) {
  const rng = seeded(seed);
  const f = createFlight(900, 600, rng);
  let result = 'flying';
  while (result === 'flying' || result === 'missed') result = stepFlight(f, cursor(f.t), FRAME, rng);
  return { result, misses: f.misses, t: f.t };
}

describe('flying at the cursor', () => {
  const spots = Array.from({ length: 80 }, (_, i) => ({ x: 60 + ((i * 397) % 1500), y: 80 + ((i * 211) % 850) }));

  it('always reaches a cursor that stays put, but often not on the first pass', () => {
    const flights = spots.map((s, i) => flyTo(() => s, i));
    expect(flights.every((f) => f.result === 'caught')).toBe(true);
    const clean = flights.filter((f) => f.misses === 0).length / flights.length;
    expect(clean).toBeGreaterThan(0.4);
    expect(clean).toBeLessThan(0.9);
  });

  it('can be outrun until the fuel is gone', () => {
    const flights = spots.map((_, i) => flyTo((t) => ({ x: 900 + Math.sin(t * 3.2) * 400, y: 450 + Math.cos(t * 3.2) * 250 }), i));
    const empty = flights.filter((f) => f.result === 'empty');
    expect(empty.length).toBeGreaterThan(flights.length / 2);
    for (const f of empty) expect(f.t).toBeCloseTo(FLIGHT_SECONDS, 1);
  });
});

describe('the cursor as something solid', () => {
  it('knows inside from outside, and which way is out', () => {
    expect(distanceOutside(ARROW, 4, 10).d).toBeLessThan(0);
    const left = distanceOutside(ARROW, -5, 8);
    expect(left.d).toBeCloseTo(5);
    expect(left.nx).toBeCloseTo(-1);
    for (const s of Object.values(CURSOR_SHAPES)) {
      expect(distanceOutside(s, s.middle.x, s.middle.y).d).toBeLessThan(0);
      for (let a = 0; a < 360; a += 15) {
        const rad = (a * Math.PI) / 180;
        const p = outlinePoint(s, Math.cos(rad), Math.sin(rad));
        expect(Math.abs(distanceOutside(s, p.x, p.y).d)).toBeLessThan(0.01);
        const out = pushOutside(s, p, 2);
        expect(distanceOutside(s, out.x, out.y).d).toBeGreaterThan(1.5);
      }
    }
  });

  it('picks the outline from the cursor the page is showing', () => {
    expect(cursorShapeFor('default', false)).toBe('arrow');
    expect(cursorShapeFor('auto', false)).toBe('arrow');
    expect(cursorShapeFor('auto', true)).toBe('text');
    expect(cursorShapeFor('text', false)).toBe('text');
    expect(cursorShapeFor('pointer', true)).toBe('hand');
    expect(cursorShapeFor('col-resize', false)).toBe('round');
  });
});

/** A ride that has settled in: he landed under a cursor at rest and found his feet. */
function settled(start: Vec, seed: number, shape = ARROW): { r: Ride; rng: () => number } {
  const rng = seeded(seed);
  const r = createRide(start, shape, { x: start.x + 4, y: start.y + 28, vx: 150, vy: -200, angle: 10 }, rng);
  for (let i = 0; i < 60; i++) stepRide(r, start, shape, FRAME, FRAME, rng);
  return { r, rng };
}

function thrownShare(path: (t: number) => Vec, seconds: number, rides = 40, fps = 60): number {
  let thrown = 0;
  for (let seed = 0; seed < rides; seed++) {
    const { r, rng } = settled(path(0), seed * 7919 + 13);
    r.stay = Infinity;
    for (let t = 0; t < seconds; t += 1 / fps) {
      // A 125 Hz mouse, whole pixels.
      const q = path(Math.floor(t * 125) / 125);
      if (stepRide(r, { x: Math.round(q.x), y: Math.round(q.y) }, ARROW, 1 / fps, 1 / fps, rng) === 'thrown') {
        thrown++;
        break;
      }
    }
  }
  return thrown / rides;
}

const shake = (hz: number, px: number) => (t: number) => ({ x: 500 + Math.sin(t * 2 * Math.PI * hz) * px, y: 400 });
/** Point-to-point moves the way a hand makes them, with a pause after each. */
const moves = (px: number, seconds: number) => (t: number) => {
  const n = Math.floor(t / (seconds + 0.6));
  const u = Math.min(1, (t - n * (seconds + 0.6)) / seconds);
  const k = u * u * u * (10 - 15 * u + 6 * u * u);
  return { x: 500 + (n % 2 ? 1 - k : k) * px, y: 400 };
};

describe('hanging on', () => {
  it('ordinary mouse use never throws him', () => {
    for (const fps of [60, 144]) {
      expect(thrownShare(moves(300, 0.35), 6, 10, fps)).toBe(0);
      expect(thrownShare(moves(700, 0.45), 6, 10, fps)).toBe(0);
      expect(thrownShare(shake(2, 60), 3, 10, fps)).toBe(0);
    }
  });

  it('a firm shake may or may not, and a furious one does', () => {
    const firm = thrownShare(shake(4, 120), 3);
    expect(firm).toBeGreaterThan(0.12);
    expect(firm).toBeLessThan(0.85);
    expect(thrownShare(shake(6, 200), 2)).toBeGreaterThan(0.9);
  });

  it('a dropped frame does not count as a faster mouse', () => {
    const { r, rng } = settled({ x: 500, y: 400 }, 3);
    let peak = 0;
    for (let i = 1, x = 500; i < 60; i++) {
      // 500 px/s all along, but every tenth frame takes 100 ms (and the body's own step is capped).
      const real = i % 10 === 0 ? 0.1 : FRAME;
      x += 500 * real;
      stepRide(r, { x, y: 400 }, ARROW, Math.min(0.034, real), real, rng);
      if (i > 15) peak = Math.max(peak, r.load);
    }
    expect(peak).toBeLessThan(0.15);
  });

  it('lands with only some of his feet, then finds the rest', () => {
    const rng = seeded(4);
    const r = createRide({ x: 500, y: 400 }, ARROW, { x: 504, y: 428, vx: 0, vy: 0, angle: 0 }, rng);
    expect(legsHolding(r)).toBeLessThanOrEqual(5);
    expect(legsHolding(r)).toBeGreaterThanOrEqual(3);
    let most = 0;
    for (let i = 0; i < 180; i++) {
      expect(stepRide(r, { x: 500, y: 400 }, ARROW, FRAME, FRAME, rng)).toBe('holding');
      most = Math.max(most, legsHolding(r));
    }
    expect(most).toBeGreaterThanOrEqual(7);
  });

  it('keeps his body out of the cursor, his feet on its edge, and his legs around it', () => {
    for (const shape of Object.values(CURSOR_SHAPES)) {
      let legs = 0;
      let cutting = 0;
      let planted = 0;
      let astray = 0;
      for (let seed = 0; seed < 4; seed++) {
        const { r, rng } = settled({ x: 500, y: 400 }, seed, shape);
        for (let i = 0; i < 200; i++) {
          stepRide(r, { x: 500 + Math.sin(i / 14) * 70, y: 400 + Math.sin(i / 9) * 25 }, shape, FRAME, FRAME, rng);
          expect(distanceOutside(shape, r.x - r.cx, r.y - r.cy).d).toBeGreaterThan(6.5);
          const rad = (r.angle * Math.PI) / 180;
          ridingLegs(r).forEach((foot, k) => {
            const leg = LEGS[k];
            const hip = {
              x: r.x + leg.hipX * Math.cos(rad) - leg.hipY * Math.sin(rad),
              y: r.y + leg.hipX * Math.sin(rad) + leg.hipY * Math.cos(rad),
            };
            const knee = kneeOf(hip, foot, leg, foot.bend!);
            let deepest = 0;
            for (let u = 0; u <= 1; u += 0.2) {
              const thigh = distanceOutside(shape, hip.x + (knee.x - hip.x) * u - r.cx, hip.y + (knee.y - hip.y) * u - r.cy).d;
              const shin = u > 0.85 ? 0 : distanceOutside(shape, knee.x + (foot.x - knee.x) * u - r.cx, knee.y + (foot.y - knee.y) * u - r.cy).d;
              deepest = Math.max(deepest, -thigh, -shin);
            }
            legs++;
            if (deepest > 1.2) cutting++;
            if (r.legs[k].state !== 'hold') return;
            planted++;
            if (Math.abs(distanceOutside(shape, foot.x - r.cx, foot.y - r.cy).d) > 2.7) astray++;
          });
        }
      }
      expect(cutting / legs).toBeLessThan(0.05);
      expect(astray / planted).toBeLessThan(0.05);
      expect(planted / legs).toBeGreaterThan(0.45);
    }
  });

  it('shows how he feels, and hops off by himself in the end', () => {
    const { r, rng } = settled({ x: 500, y: 400 }, 8);
    r.stay = 20;
    let result = 'holding';
    const moods = new Set<string>();
    while (result === 'holding' && r.t < 40) {
      result = stepRide(r, { x: 500, y: 400 }, ARROW, FRAME, FRAME, rng);
      moods.add(rideMood(r));
    }
    expect(result).toBe('bored');
    expect(r.t).toBeCloseTo(20, 0);
    expect(moods).toContain('content');
    expect(moods).toContain('sleepy');
  });

  it('leaves with the speed he had, within reason', () => {
    const { r } = settled({ x: 500, y: 400 }, 1);
    r.vx = 9000;
    r.vy = 0;
    const v = throwVelocity(r);
    expect(Math.hypot(v.vx, v.vy)).toBeCloseTo(1550);
    expect(Math.abs(v.spin)).toBeLessThanOrEqual(560);
  });
});

describe('his legs', () => {
  it('are the mascot’s legs', () => {
    expect(LEGS.length).toBe(SPIDER_LEG_SPECS.length);
    LEGS.forEach((leg, i) => {
      const spec = SPIDER_LEG_SPECS[i];
      expect([leg.side, leg.index]).toEqual([spec.side, spec.index]);
      expect(leg.hipX).toBeCloseTo((spec.hipX - 50) * MASCOT_SCALE);
      expect(leg.hipY).toBeCloseTo((spec.hipY - 56) * MASCOT_SCALE);
      expect(leg.femur).toBeCloseTo(spec.femurLen * MASCOT_SCALE);
      expect(leg.tibia).toBeCloseTo(spec.tibiaLen * MASCOT_SCALE);
    });
  });

  it('go where the page says, however he is turned', () => {
    const [up] = toMascotSpace([{ x: 100, y: 80 }], 100, 100, 0);
    expect(up.x).toBeCloseTo(50);
    expect(up.y).toBeCloseTo(56 - 20 / MASCOT_SCALE);
    // Head to the right: a point above him is now on his left.
    const [turned] = toMascotSpace([{ x: 100, y: 80 }], 100, 100, 90);
    expect(turned.x).toBeCloseTo(50 - 20 / MASCOT_SCALE);
    expect(turned.y).toBeCloseTo(56);
  });
});

describe('covering an eaten letter', () => {
  it('mixes see-through backgrounds into the colour on screen', () => {
    expect(parseComputedColor('rgba(10, 20, 30, 0.5)')).toEqual([10, 20, 30, 0.5]);
    expect(parseComputedColor('rgb(10 20 30 / 50%)')).toEqual([10, 20, 30, 0.5]);
    expect(parseComputedColor('oklch(0.5 0.1 200)')).toBeNull();
    expect(flattenBackgrounds(['rgba(0, 0, 0, 0)', 'rgb(1, 2, 3)', 'rgb(200, 200, 200)'])).toBe('rgb(1, 2, 3)');
    expect(flattenBackgrounds(['rgba(255, 255, 255, 0.5)', 'rgb(0, 0, 0)'])).toBe('rgb(128, 128, 128)');
    expect(flattenBackgrounds(['transparent'], '#010203')).toBe('#010203');
  });
});

describe('the whole run', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stage() {
    const element = { closest: () => null, parentElement: null };
    vi.stubGlobal('document', { elementFromPoint: () => element });
    vi.stubGlobal('window', {
      innerWidth: 1200,
      innerHeight: 800,
      getComputedStyle: () => ({ backgroundColor: 'rgb(1, 2, 3)', cursor: 'default', userSelect: 'text' }),
    });
    const lines: AnticsPlatform[] = [150, 260, 370, 480, 590].map((top) => ({ ...line(100, top, 900), width: 900, height: 16, kind: 'text' as const }));
    const p = { x: 300, y: 150 - 11.6, vx: 0, vy: 0, angle: 0, angVel: 0, targetX: 300, targetY: 138, surface: 'floor', currentPlatform: lines[0], grabbed: false } as AnticsPhys;
    let flung = 0;
    const host = {
      p,
      ceilingY: 44,
      foot: 11.6,
      platforms: () => lines,
      calm: () => false,
      healSeconds: () => 6,
      emote: () => {},
      crouch: () => {},
      charAt: (x: number, y: number): LetterHit | null => {
        const l = lines.find((q) => y >= q.top && y <= q.bottom);
        if (!l) return null;
        const left = Math.floor(x / 8) * 8;
        return { glyph: 'abcdefgh'[(left / 8) % 8], rect: { left, right: left + 8, top: l.top, bottom: l.bottom }, font: '13px x', textColor: '#fff' };
      },
      fling: () => {
        flung++;
        p.surface = 'ragdoll';
      },
    } as unknown as AnticsHost;
    let zip: { x: number; line: AnticsPlatform; left: number } | null = null;
    const fx: JetFx = { spawn: () => {}, burst: () => {}, zipTo: (x, l) => (zip = { x, line: l, left: 0.5 }) };
    const ptr: JetPointer = { x: 700, y: 330, movedAt: 0, inside: true, down: false };
    const jet = createJet(0);
    let now = 1000;
    const tick = () => {
      now += 1000 / 60;
      stepJet(jet, host, ptr, fx, { moving: !!zip, idle: true }, FRAME, now);
      if (zip && (zip.left -= FRAME) <= 0) {
        p.x = zip.x;
        p.y = zip.line.top - host.foot;
        p.currentPlatform = zip.line;
        zip = null;
      }
      if (zip) return;
      if (jetKinematic(jet, host, ptr, fx, FRAME, now)) return;
      // The overlay's own walking, more or less.
      if (p.surface === 'floor' && jet.snack?.phase === 'walk') p.x += Math.sign(p.targetX - p.x) * Math.min(1.2, Math.abs(p.targetX - p.x));
    };
    return { jet, p, ptr, tick, flung: () => flung };
  }

  it('eats five letters far apart, takes off, and grabs the cursor', () => {
    const { jet, p, tick } = stage();
    startJetRun(jet);
    const eaten: Vec[] = [];
    let meals = 0;
    let chewing = false;
    for (let i = 0; i < 60 * 80 && !jet.ride; i++) {
      tick();
      if (jet.eaten.length > eaten.length) eaten.push(jet.eaten[jet.eaten.length - 1]);
      const now = jet.snack?.phase === 'eat';
      if (chewing && !now) meals++;
      chewing = now;
    }
    // Every meal counts: none may be chewed and then lost.
    expect(meals).toBe(5);
    expect(eaten.length).toBe(5);
    for (let i = 1; i < 5; i++) expect(Math.hypot(eaten[i].x - eaten[i - 1].x, eaten[i].y - eaten[i - 1].y)).toBeGreaterThanOrEqual(LETTER_GAP_MIN);
    expect(jet.ride).not.toBeNull();
    expect(jet.eaten).toEqual([]);
    expect(p.surface).toBe('web');
    expect(jetPose(jet, p)?.feet.length).toBe(8);
  });

  it('keeps the letters when he is interrupted, and lets go when the cursor leaves', () => {
    const { jet, p, ptr, tick } = stage();
    startJetRun(jet);
    while (jet.eaten.length < 2) tick();
    cancelJet(jet);
    expect(jetActive(jet)).toBe(false);
    expect(jet.eaten.length).toBe(2);
    startJetRun(jet);
    for (let i = 0; i < 60 * 60 && !jet.ride; i++) tick();
    expect(jet.ride).not.toBeNull();
    ptr.inside = false;
    for (let i = 0; i < 40; i++) tick();
    expect(jet.ride).toBeNull();
    expect(['air', 'ragdoll']).toContain(p.surface);
  });

  it('answers to /spider jetpack', () => {
    expect(parseSpiderSlashCommand('/spider jetpack')?.[0].action).toBe('jetpack');
  });
});
