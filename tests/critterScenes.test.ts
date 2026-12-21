import { describe, expect, it } from 'vitest';
import {
  IDLE_SHOW_SCENES,
  baseSceneForState,
  computeOrbTarget,
  computeSpiderPose,
  makeProceduralSeed,
  nextIdleRestDurationMs,
  pickNextIdleScene,
  sceneFadeEnvelope,
} from '../src/lib/critterScenes';

describe('ComposerCritter procedural orb choreography', () => {
  it('starts idle peacefully in rest with a multi-second quiet dwell instead of auto-playing immediately', () => {
    expect(baseSceneForState('idle')).toBe('rest');
    expect(baseSceneForState('typing')).toBe('perch');
    expect(baseSceneForState('thinking')).toBe('embers');
    expect(baseSceneForState('working')).toBe('workSync');
    expect(baseSceneForState('asking')).toBe('question');

    // Initial dwell after going idle is always >= 11s
    expect(nextIdleRestDurationMs(() => 0, true)).toBeGreaterThanOrEqual(11_000);
    expect(nextIdleRestDurationMs(() => 0, false)).toBeGreaterThanOrEqual(15_000);
  });

  it('fades timed scenes smoothly 0 -> 1 -> 0 and blends orbs seamlessly from/to rest', () => {
    expect(sceneFadeEnvelope(0, 6, 0.8, 0.95)).toBe(0);
    expect(sceneFadeEnvelope(0.4, 6, 0.8, 0.95)).toBeCloseTo(0.5, 2);
    expect(sceneFadeEnvelope(3.0, 6, 0.8, 0.95)).toBe(1);
    expect(sceneFadeEnvelope(5.525, 6, 0.8, 0.95)).toBeCloseTo(0.5, 2);
    expect(sceneFadeEnvelope(6.0, 6, 0.8, 0.95)).toBe(0);

    const seed = makeProceduralSeed(() => 0.35);
    const restPt = computeOrbTarget({ scene: 'rest', i: 1, t: 10, ts: 0, sx: 20, sy: 40, half: 10, seed, env: 0 });
    const fadedIn = computeOrbTarget({ scene: 'constellation', i: 1, t: 10, ts: 0, sx: 20, sy: 40, half: 10, seed, env: 0 });
    // At env = 0, every idle show scene sits identically on the calm rest position (zero pop)
    expect(fadedIn.x).toBeCloseTo(restPt.x, 4);
    expect(fadedIn.y).toBeCloseTo(restPt.y, 4);

    // At env = 0, spider pose is completely neutral
    const neutralPose = computeSpiderPose({ scene: 'prism', t: 10, ts: 0, seed, env: 0 });
    expect(neutralPose.x).toBe(0);
    expect(neutralPose.y).toBe(0);
    expect(neutralPose.rot).toBe(0);
  });

  it('rotates through only sleek orb scenes without repeating back-to-back', () => {
    for (const s of IDLE_SHOW_SCENES) {
      expect(['juggle', 'orbit', 'constellation', 'prism', 'lissajous', 'firefly']).toContain(s);
      const next = pickNextIdleScene(s, () => IDLE_SHOW_SCENES.indexOf(s) / IDLE_SHOW_SCENES.length);
      expect(next).not.toBe(s);
    }
  });
});
