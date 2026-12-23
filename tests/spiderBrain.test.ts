import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SpiderBrain } from '../src/lib/spiderBrain';
import { parseSpiderSlashCommand } from '../src/lib/spiderSlash';

const STORAGE_KEY = 'otto.spider.skills.v1';

describe('SpiderBrain skill persistence & legacy migration', () => {
  const store = new Map<string, string>();
  const origLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    store.clear();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: origLocalStorage,
    });
  });

  it('migrates legacy spiderman_swing skill stats into web_swing without losing mastery', () => {
    store.set(
      STORAGE_KEY,
      JSON.stringify({
        spiderman_swing: { uses: 14, mastery: 0.72, avgReward: 0.88, lastUsedAt: 123456 },
      })
    );
    const brain = new SpiderBrain();
    const skill = brain.getSkills().web_swing;
    expect(skill.uses).toBe(14);
    expect(skill.mastery).toBeCloseTo(0.72, 4);
    expect(skill.avgReward).toBeCloseTo(0.88, 4);
    expect(skill.lastUsedAt).toBe(123456);

    brain.recordSkillOutcome('web_swing', 0.9);
    const saved = JSON.parse(store.get(STORAGE_KEY) || '{}') as Record<string, { uses: number }>;
    expect(saved.web_swing.uses).toBe(15);
    expect(saved.spiderman_swing).toBeUndefined();
  });

  it('prefers web_swing over legacy spiderman_swing when both are present', () => {
    store.set(
      STORAGE_KEY,
      JSON.stringify({
        spiderman_swing: { uses: 3, mastery: 0.3, avgReward: 0.5, lastUsedAt: 10 },
        web_swing: { uses: 9, mastery: 0.61, avgReward: 0.82, lastUsedAt: 99 },
      })
    );
    const brain = new SpiderBrain();
    expect(brain.getSkills().web_swing.uses).toBe(9);
    expect(brain.getSkills().web_swing.mastery).toBeCloseTo(0.61, 4);
  });

  it('uses original non-trademarked copy in /spider slash commands', () => {
    const steps = parseSpiderSlashCommand('/spider roll');
    expect(steps).toEqual([{ action: 'tuck_roll', caption: 'Sphere roll!' }]);
  });
});
