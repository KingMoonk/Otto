import { describe, expect, it } from 'vitest';
import { goalStatusLine, newGoal, nextGoalStep, parseGoalArgs, resumeGoal } from '../shared/goal';

const reply = (id: string, content: string, toolCalls = 2, aborted = false) => ({ id, content, toolCalls, aborted });

describe('/goal', () => {
  it('parses its arguments', () => {
    expect(parseGoalArgs('')).toEqual({ kind: 'status' });
    expect(parseGoalArgs('stop')).toEqual({ kind: 'stop' });
    expect(parseGoalArgs('resume')).toEqual({ kind: 'resume' });
    expect(parseGoalArgs('make the tests pass')).toEqual({ kind: 'set', text: 'make the tests pass' });
  });

  it('keeps going until Otto marks the goal done', () => {
    let g = newGoal('make snake playable', 's1', 0);
    const s1 = nextGoalStep(g, reply('a', 'Wrote snake.py and started it.'), 1000);
    expect(s1.action).toBe('continue');
    if (s1.action !== 'continue') return;
    g = s1.goal;
    expect(s1.prompt).toContain('make snake playable');
    const s2 = nextGoalStep(g, reply('b', 'Played it: the snake moves and grows.\nGOAL: DONE — tested arrows and eating'), 2000);
    expect(s2.action).toBe('finish');
    if (s2.action === 'finish') {
      expect(s2.goal.status).toBe('done');
      expect(s2.message).toContain('tested arrows and eating');
    }
  });

  it('does not accept DONE when the final code was never tested', () => {
    const g = newGoal('x', 's1', 0);
    const s = nextGoalStep(g, reply('a', 'GOAL: DONE — works\n\n_The code was changed after its last test run, so the final version has not been run or tested._'), 1);
    expect(s.action).toBe('continue');
    if (s.action === 'continue') expect(s.prompt).toContain('Run and test the final version');
  });

  it('stops when blocked, stalled, out of turns, or stopped by the user', () => {
    expect(nextGoalStep(newGoal('x', 's', 0), reply('a', 'GOAL: BLOCKED — need the API key'), 1)).toMatchObject({ action: 'finish', goal: { status: 'blocked', note: 'need the API key' } });
    let g = newGoal('x', 's', 0);
    for (const id of ['a', 'b']) {
      const s = nextGoalStep(g, reply(id, 'thinking about it', 0), 1);
      expect(s.action).toBe('continue');
      if (s.action === 'continue') g = s.goal;
    }
    expect(nextGoalStep(g, reply('c', 'still thinking', 0), 1)).toMatchObject({ action: 'finish', goal: { status: 'stalled' } });
    const last = { ...newGoal('x', 's', 0), turns: 19 };
    expect(nextGoalStep(last, reply('z', 'did a step'), 1)).toMatchObject({ action: 'finish', goal: { status: 'limit' } });
    expect(nextGoalStep(newGoal('x', 's', 0), reply('q', '', 0, true), 1)).toMatchObject({ action: 'finish', goal: { status: 'stopped' } });
  });

  it('never judges the same reply twice, and resumes with a fresh budget', () => {
    const g = { ...newGoal('x', 's', 0), lastHandledId: 'a' };
    expect(nextGoalStep(g, reply('a', 'GOAL: DONE'), 1)).toEqual({ action: 'none' });
    const r = resumeGoal({ ...g, status: 'limit', turns: 20 }, 5);
    expect(r).toMatchObject({ status: 'active', turns: 0, startedAt: 5 });
    expect(goalStatusLine(r, 5)).toContain('working');
  });
});

describe('/goal marker notes', () => {
  it('drops Markdown bold, backticks, and bullets around the evidence', () => {
    const s = nextGoalStep(newGoal('x', 's', 0), reply('a', '**GOAL: DONE — prints count 5**'), 1);
    expect(s).toMatchObject({ action: 'finish', goal: { status: 'done', note: 'prints count 5' } });

    const s2 = nextGoalStep(newGoal('x', 's', 0), reply('b', '`GOAL: DONE — all 9 tests pass`'), 2);
    expect(s2).toMatchObject({ action: 'finish', goal: { status: 'done', note: 'all 9 tests pass' } });

    const s3 = nextGoalStep(newGoal('x', 's', 0), reply('c', '- `GOAL: BLOCKED — need token`'), 3);
    expect(s3).toMatchObject({ action: 'finish', goal: { status: 'blocked', note: 'need token' } });

    // Regression: leading uppercase letters, digits, and uppercase identifiers must NOT be stripped
    const s4 = nextGoalStep(newGoal('x', 's', 0), reply('d', 'GOAL: DONE — All 9 tests pass'), 4);
    expect(s4).toMatchObject({ action: 'finish', goal: { status: 'done', note: 'All 9 tests pass' } });
    const s5 = nextGoalStep(newGoal('x', 's', 0), reply('e', 'GOAL: DONE — 12 tests passed'), 5);
    expect(s5).toMatchObject({ action: 'finish', goal: { status: 'done', note: '12 tests passed' } });
    const s6 = nextGoalStep(newGoal('x', 's', 0), reply('f', 'GOAL: BLOCKED — API_KEY needed'), 6);
    expect(s6).toMatchObject({ action: 'finish', goal: { status: 'blocked', note: 'API_KEY needed' } });
  });
});
