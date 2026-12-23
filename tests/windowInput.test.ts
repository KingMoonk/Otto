import { describe, expect, it } from 'vitest';
import { inputReport, keyToVk, parseInputActions, readInputResult, resolveNumbers, textGoesNowhere } from '../electron/windowInput';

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

describe('scrolling', () => {
  const one = (step: unknown) => parseInputActions([step]).actions[0];
  it('reads a position, a direction and an amount', () => {
    expect(one('scroll 400 300 down 3')).toEqual({ t: 'scroll', x: 400, y: 300, dx: 0, dy: 3 });
    expect(one('scroll up 5')).toEqual({ t: 'scroll', dx: 0, dy: -5 });
    expect(one('scroll 400 300 right')).toEqual({ t: 'scroll', x: 400, y: 300, dx: 3, dy: 0 });
    expect(one('scroll_down 2')).toEqual({ t: 'scroll', dx: 0, dy: 2 });
  });
  it('reads the object forms other agents use, in notches or pixels', () => {
    expect(one({ type: 'scroll', x: 5, y: 6, direction: 'down', amount: 4 })).toEqual({ t: 'scroll', x: 5, y: 6, dx: 0, dy: 4 });
    expect(one({ type: 'scroll', x: 5, y: 6, scroll_x: 0, scroll_y: -300 })).toEqual({ t: 'scroll', x: 5, y: 6, dx: 0, dy: -3 });
  });
  it('says so when there is no direction', () => {
    expect(parseInputActions(['scroll 400 300']).problems[0]).toMatch(/how to scroll/);
  });
});

describe('key combinations', () => {
  const keys = (step: unknown) => parseInputActions([step]);
  it('holds the modifiers', () => {
    expect(keys('key ctrl+s').actions).toEqual([{ t: 'key', vk: 0x53, mods: 1, name: 'ctrl+s' }]);
    expect(keys('press Ctrl+Shift+Z').actions).toEqual([{ t: 'key', vk: 0x5a, mods: 3, name: 'ctrl+shift+z' }]);
    expect(keys({ type: 'hotkey', keys: ['alt', 'f4'] }).actions).toEqual([{ t: 'key', vk: 0x73, mods: 4, name: 'alt+f4' }]);
    expect(keys('key ctrl++').actions).toEqual([{ t: 'key', vk: 0xbb, mods: 1, name: 'ctrl+plus' }]);
    expect(keys('key shift+right*3').actions).toHaveLength(3);
  });
  it('refuses the ones that leave the program', () => {
    for (const k of ['alt+tab', 'win+r', 'ctrl+esc', 'ctrl+shift+esc', 'alt+shift+tab']) {
      expect(keys(`key ${k}`)).toMatchObject({ actions: [], problems: [expect.stringMatching(/not sent/)] });
    }
    expect(keys('key ctrl+tab').actions).toHaveLength(1);
  });
  it('types symbols that have no key name', () => {
    expect(keys('key +').actions).toEqual([{ t: 'text', text: '+' }]);
    expect(keys('key ArrowLeft').actions).toMatchObject([{ vk: 0x25 }]);
    expect(keys('key page down').actions).toMatchObject([{ vk: 0x22 }]);
  });
});

describe('what was really sent', () => {
  const { actions } = parseInputActions(['click 10 20', 'key ctrl+s', 'type hello']);
  it('names the steps that were not carried out, and why', () => {
    const r = readInputResult('OK 1 real the window closed\r\n', actions.length);
    expect(r).toEqual({ ok: true, done: 1, posted: false, why: 'the window closed' });
    const text = inputReport('App', actions, r);
    expect(text).toMatch(/^Sent 1 of 3 action\(s\) to "App", then stopped: the window closed\./);
    expect(text).toContain('NOT done: "key ctrl+s", "type hello"');
  });
  it('is plain when everything went through', () => {
    expect(inputReport('App', actions, readInputResult('OK 3 real \n', 3))).toBe('Sent 3 action(s) to "App".');
    expect(inputReport('App', actions, readInputResult('OK 3 post \n', 3))).toMatch(/does not prove a bug/);
  });
  it('never reports success without the helper saying so', () => {
    expect(readInputResult('NOWINDOW', 3)).toMatchObject({ ok: false, done: 0 });
    expect(readInputResult('', 3, 'boom')).toMatchObject({ ok: false, why: 'boom' });
    expect(readInputResult('OK 1 real', 3).why).toMatch(/stopped early/);
  });
  it('says when the list was too long', () => {
    const r = parseInputActions(Array.from({ length: 45 }, () => 'key a'));
    expect(r.actions).toHaveLength(40);
    expect(r.problems[0]).toMatch(/first 40 of 45/);
  });
});

describe('steps that name a control', () => {
  const shown = [
    { id: '2a.1', role: 'button', name: 'Save', value: '', state: [], x: 10, y: 20 },
    { id: '2a.2', role: 'text box', name: 'Task', value: 'milk', state: [], x: 30, y: 40 },
  ];
  it('reads numbers and names', () => {
    const { actions, problems } = parseInputActions(['click #2', 'rightclick #1', 'click "Save"', 'click Add task', 'click button "Save"', 'scroll #2 down 4', { type: 'click', target: 1 }]);
    expect(problems).toEqual([]);
    expect(actions.map((a) => ('on' in a ? a.on : null))).toEqual([
      { number: 2, name: '' }, { number: 1, name: '' }, { name: 'Save' }, { name: 'Add task' }, { name: 'Save' }, { number: 2, name: '' }, { number: 1, name: '' },
    ]);
    expect(actions[5]).toMatchObject({ t: 'scroll', dy: 4 });
    // Coordinates stay coordinates, and half of a position is not a name.
    expect(parseInputActions(['click 400 300']).actions[0]).toMatchObject({ x: 400, y: 300 });
    expect(parseInputActions(['click 400,']).problems).toHaveLength(1);
  });
  it('fills in what a number stands for, or says it does not exist', () => {
    const { actions } = parseInputActions(['click #2']);
    expect(resolveNumbers(actions, shown)).toBeNull();
    expect(actions[0]).toMatchObject({ on: { number: 2, id: '2a.2', role: 'text box', name: 'Task' } });
    expect(resolveNumbers(parseInputActions(['click #9']).actions, shown)?.problem).toMatch(/no #9 .*up to #2/);
    expect(resolveNumbers(parseInputActions(['click #1']).actions, [])?.problem).toMatch(/use coordinates/);
    const text = inputReport('App', actions, readInputResult('OK 0 real button "Task" is disabled', 1));
    expect(text).toContain('"click #2 (Task)"');
  });
});

describe('fill', () => {
  const one = (step: unknown) => parseInputActions([step]).actions[0];
  it('takes a control or a position, then the text as written', () => {
    expect(one('fill #1 Grace Hopper')).toEqual({ t: 'fill', on: { number: 1, name: '' }, text: 'Grace Hopper' });
    expect(one('fill "Your name" Ada: 2')).toEqual({ t: 'fill', on: { name: 'Your name' }, text: 'Ada: 2' });
    expect(one('fill 100 70 42')).toEqual({ t: 'fill', x: 100, y: 70, text: '42' });
    expect(one('fill #2 = 5')).toMatchObject({ text: '5' });
    expect(one('fill #2')).toMatchObject({ text: '' });
    expect(one({ type: 'fill', target: 'Task', text: 'milk' })).toEqual({ t: 'fill', on: { name: 'Task' }, text: 'milk' });
  });
  it('understands "type" with a box', () => {
    const ada = { t: 'fill', on: { number: 1, name: '' }, text: 'Ada Lovelace' };
    for (const step of [
      'type text in #1: Ada Lovelace', 'type in #1: Ada Lovelace', 'type into #1 Ada Lovelace', 'type #1: Ada Lovelace', 'type Ada Lovelace in #1',
      'type "Ada Lovelace" into the text box #1', 'type text into field #1: "Ada Lovelace"', 'type_text into #1: Ada Lovelace',
      { type: 'type', target: '#1', text: 'Ada Lovelace' }, { action: 'type', control: 1, text: 'Ada Lovelace' },
    ]) expect(one(step), JSON.stringify(step)).toEqual(ada);
    expect(one('type "a@b.org" in "Email"')).toEqual({ t: 'fill', on: { name: 'Email' }, text: 'a@b.org' });
    expect(one('type in "Email": a@b.org')).toEqual({ t: 'fill', on: { name: 'Email' }, text: 'a@b.org' });
    expect(parseInputActions([{ type: 'type', x: 5, y: 6, text: 'hi' }]).actions).toMatchObject([{ t: 'click', x: 5, y: 6 }, { t: 'text', text: 'hi' }]);
  });
  it('still types everything else as written', () => {
    for (const text of ['hello world', 'text', 'log in to the site', 'in 5 minutes', '#1', '#1 fan', 'say "hi" in "x"', '10', 'color: #123', 'text in the box'])
      expect(one(`type ${text}`), text).toEqual({ t: 'text', text });
  });
  it('asks which box when none is named', () => {
    expect(parseInputActions(['fill hello']).problems[0]).toMatch(/which text box/);
  });
});

it('does not let typed text disappear into a checkbox', () => {
  const c = (role: string, name: string, value = '') => ({ id: name, role, name, value, state: [], x: 1, y: 1 });
  const shown = [c('checkbox', 'Check spelling'), c('checkbox', 'Save automatically'), c('text box', 'Minutes', '5'), c('button', 'OK'), c('radio button', 'Yearly')];
  const lost = (steps: string[], list = shown) => {
    const { actions } = parseInputActions(steps);
    expect(resolveNumbers(actions, shown)).toBeNull();
    return textGoesNowhere(actions, list);
  };
  expect(lost(['click #2', 'type 10', 'click #4'])).toMatch(/"type 10" .*checkbox #2 \(Save automatically\).*"fill #3 10".*#3 "Minutes" \(now "5"\)/);
  expect(lost(['click #5', 'wait 200', 'type 10'])).toMatch(/radio button/);
  expect(lost(['click Save automatically', 'type 10'])).toMatch(/takes no text/);
  expect(lost(['click #2', 'type 10'], [])).toMatch(/Click the place for the text first/);
  // The keyboard may be somewhere else by then.
  for (const steps of [['click #3', 'type 10'], ['click #4', 'type 10'], ['click #2', 'key tab', 'type 10'], ['click #2', 'fill #3 10'], ['click 5 5', 'type 10'], ['type 10']])
    expect(lost(steps), steps.join()).toBeNull();
});
