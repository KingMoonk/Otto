import { describe, expect, it } from 'vitest';
import { keyToVk, parseInputActions } from '../electron/windowInput';

describe('parseInputActions', () => {
  it('reads the string forms models send', () => {
    const { actions, problems } = parseInputActions([
      'click 400 300',
      'rightclick 10 20',
      'drag 100 200 300 200',
      'rightdrag 1,2,3,4',
      'key 2',
      'type hello world',
      'wait 300',
    ]);
    expect(problems).toEqual([]);
    expect(actions).toEqual([
      { t: 'click', x: 400, y: 300, right: false, double: false },
      { t: 'click', x: 10, y: 20, right: true, double: false },
      { t: 'drag', x: 100, y: 200, x2: 300, y2: 200, right: false },
      { t: 'drag', x: 1, y: 2, x2: 3, y2: 4, right: true },
      { t: 'key', vk: 0x32, name: '2' },
      { t: 'text', text: 'hello world' },
      { t: 'wait', ms: 300 },
    ]);
  });
  it('reads object forms and reports bad steps', () => {
    const { actions, problems } = parseInputActions([
      { type: 'click', x: 5, y: 6, button: 'right' },
      { action: 'drag', from: [1, 2], to: [3, 4] },
      { type: 'key', key: 'enter' },
      { type: 'click' },
      'fly 1 2',
    ]);
    expect(actions).toHaveLength(3);
    expect(actions[0]).toMatchObject({ t: 'click', right: true });
    expect(actions[1]).toMatchObject({ t: 'drag', x: 1, y: 2, x2: 3, y2: 4 });
    expect(problems).toHaveLength(2);
  });
  it('maps key names', () => {
    expect(keyToVk('a')).toBe(0x41);
    expect(keyToVk('Esc')).toBe(0x1b);
    expect(keyToVk('f5')).toBe(0x74);
    expect(keyToVk('nope')).toBeNull();
  });
});

describe('keyToVk spellings', () => {
  it('accepts codes and library names', () => {
    expect(keyToVk('49')).toBe(0x31);
    expect(keyToVk('32')).toBe(0x20);
    expect(keyToVk('K_1')).toBe(0x31);
    expect(keyToVk('pygame.K_SPACE')).toBe(0x20);
    expect(keyToVk('<Return>')).toBe(0x0d);
  });
});

describe('step-wise drags and waits', () => {
  it('turns "click A B" + "drag C D" + "release" into one drag', () => {
    const { actions, problems } = parseInputActions(['click 750 300', 'drag 300 500', 'release']);
    expect(actions).toEqual([{ t: 'drag', x: 750, y: 300, x2: 300, y2: 500, right: false }]);
    expect(problems).toEqual([]);
  });
  it('handles mousedown / move / mouseup', () => {
    const { actions } = parseInputActions(['mousedown 10 20', 'move 40 50', 'mouseup']);
    expect(actions).toEqual([{ t: 'drag', x: 10, y: 20, x2: 40, y2: 50, right: false }]);
  });
  it('reads small waits as seconds', () => {
    expect(parseInputActions(['wait 1']).actions).toEqual([{ t: 'wait', ms: 1000 }]);
    expect(parseInputActions(['wait 300']).actions).toEqual([{ t: 'wait', ms: 300 }]);
  });
});

describe('key repeats', () => {
  it('"key left*3" presses left three times; "key x" is still the x key', () => {
    const r = parseInputActions(['key left*3', 'key x', 'key r']);
    expect(r.problems).toEqual([]);
    expect(r.actions.map((a) => (a as { name: string }).name)).toEqual(['left', 'left', 'left', 'x', 'r']);
  });
});
