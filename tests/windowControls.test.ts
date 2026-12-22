import { describe, expect, it } from 'vitest';
import { chooseControls, describeControls, parseControls } from '../electron/windowControls';

const OUT = [
  '2a.1\ttext\tTask\t\t\t16 99 34 18',
  '2a.2\ttext box\tTask\tmilk\tfocused\t49 98 178 22',
  '2a.3\tbutton\tFar below\t\toffscreen\t16 3187 75 22',
  '2a.4\tbutton\tClear\t\tdisabled\t591 98 49 22',
  '2a.5\ttext\tNothing yet\t\t\t16 153 76 18',
  '2a.6\tcheckbox\tDone\t\ton\t451 100 14 14',
].join('\r\n');

describe('window controls', () => {
  it('numbers controls first, then texts, and drops repeated labels', () => {
    const all = parseControls(OUT);
    expect(all).toHaveLength(6);
    expect(all[1]).toEqual({ id: '2a.2', role: 'text box', name: 'Task', value: 'milk', state: ['focused'], x: 138, y: 109 });
    const { shown, left } = chooseControls(all);
    const text = describeControls('App', shown, left);
    expect(text.split('\n').slice(2)).toEqual([
      '#1 text box "Task" = "milk" (focused)',
      '#2 button "Clear" (disabled)',
      '#3 checkbox "Done" (on)',
      '#4 button "Far below" (out of view, scrolled to when clicked)',
      'Texts: #5 "Nothing yet"',
    ]);
    expect(shown[4].name).toBe('Nothing yet');
  });
  it('adds page text that has no element, without a number', () => {
    const { shown, left } = chooseControls(parseControls('page\tpage text\tClicks: 0\t\t\t0 0 0 0\n'.concat(OUT)));
    const lines = describeControls('App', shown, left).split('\n');
    expect(lines).toContain('Other text on the page: "Clicks: 0"');
    expect(lines).toContain('#1 text box "Task" = "milk" (focused)');
  });
  it('shows nothing for a program whose controls have no names', () => {
    const { shown } = chooseControls(parseControls('2a.9\tbutton\t\t\t\t1 2 3 4'));
    expect(shown).toEqual([]);
    expect(describeControls('Game', shown, 0)).toBe('');
    expect(parseControls('')).toEqual([]);
  });
  it('keeps a huge list short and says so', () => {
    const many = parseControls(Array.from({ length: 200 }, (_, i) => `2a.${i}\tlink\tLink ${i}\t\t\t1 ${i} 3 4`).join('\n'));
    const { shown, left } = chooseControls(many);
    expect(shown).toHaveLength(40);
    expect(describeControls('Page', shown, left)).toMatch(/160 more not listed/);
  });
});
