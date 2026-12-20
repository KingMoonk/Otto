import { describe, expect, it } from 'vitest';
import { computeCalmLevel, createCalmGate, isStrained, setCalmLevel } from '../src/lib/calm';

const base = { hidden: false, working: false, sinceProgressMs: Infinity, sinceInputMs: 999_999, sinceWorkMs: 999_999, strained: false };

describe('automatic calm', () => {
  it('is lively while the model is producing output, calm when it goes silent', () => {
    expect(computeCalmLevel({ ...base, working: true, sinceProgressMs: 2000 })).toBe(0);
    expect(computeCalmLevel({ ...base, working: true, sinceProgressMs: 60_000 })).toBe(1);
    expect(computeCalmLevel({ ...base, working: true, sinceProgressMs: 400_000 })).toBe(2);
  });
  it('wakes up when the user is active and settles when idle', () => {
    expect(computeCalmLevel({ ...base, sinceInputMs: 1000 })).toBe(0);
    expect(computeCalmLevel({ ...base, sinceInputMs: 60_000 })).toBe(1);
    expect(computeCalmLevel(base)).toBe(2);
    expect(computeCalmLevel({ ...base, hidden: true, working: true, sinceProgressMs: 0 })).toBe(2);
  });
  it('never goes full speed when the PC is strained', () => {
    expect(computeCalmLevel({ ...base, working: true, sinceProgressMs: 0, strained: true })).toBe(1);
    expect(isStrained({ vramUsedMB: 7900, vramTotalMB: 8192, ramUsedGB: 10, ramTotalGB: 32 }, 0)).toBe(true);
    expect(isStrained({ vramUsedMB: 4000, vramTotalMB: 8192, ramUsedGB: 10, ramTotalGB: 32 }, 0)).toBe(false);
    expect(isStrained(null, 8)).toBe(true);
  });
  it('gates frames by level', () => {
    const gate = createCalmGate();
    setCalmLevel(2);
    expect(gate(1000)).toBe(false);
    expect(gate(1050)).toBe(true);
    expect(gate(1130)).toBe(false);
    setCalmLevel(0);
    expect(gate(1131)).toBe(false);
  });
});
