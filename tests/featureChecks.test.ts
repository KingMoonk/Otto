import { describe, it, expect } from 'vitest';
import { extractFeatureChecks, countActionKinds, untestedFeatures, buildFeatureTestNudge, untestedNote, observedFailure, keysNamed, describeNeeds } from '../electron/featureChecks';
import { parseInputActions } from '../electron/windowInput';

const BALLS =
  'Build an interactive physics sandbox in Python in this folder: bouncing balls with gravity. Click to spawn a ball, drag and release to throw it, balls bounce off the walls and off each other, and pressing C clears the screen. Use a GUI window (pygame or tkinter). Set up a venv if you need packages, install what it needs, then launch it, check that the window opens and looks right, and close it once you\'ve confirmed it works.';
const POMO =
  'Build a small interactive Electron desktop app in this folder: a Pomodoro focus timer. It needs a circular progress ring, Start / Pause / Reset buttons, a 25-minute work and 5-minute break cycle, and a simple task list (add, tick off, delete) saved in localStorage. Create package.json, main.js, index.html, renderer code and styles, install electron with npm, then launch the app.';

describe('extractFeatureChecks', () => {
  it('finds the interactive features of a request and ignores setup steps', () => {
    expect(extractFeatureChecks(BALLS).map((f) => f.needs)).toEqual([{ click: 1 }, { drag: 1 }, { key: 1 }]);
    expect(extractFeatureChecks(POMO).map((f) => f.needs)).toEqual([{ click: 3 }, { text: 1, click: 3 }]);
    expect(extractFeatureChecks('Explain what this function does.')).toEqual([]);
  });
});

describe('untestedFeatures', () => {
  const features = extractFeatureChecks(BALLS);
  it('needs the right kind of input for each feature', () => {
    const clicksOnly = countActionKinds(parseInputActions(['click 400 300', 'click 450 320']).actions);
    expect(untestedFeatures(features, clicksOnly).map((f) => f.label)).toEqual(['drag and release to throw it', 'pressing C clears the screen']);
    const all = countActionKinds(parseInputActions(['click 400 300', 'drag 100 200 500 150', 'key c']).actions);
    expect(untestedFeatures(features, all)).toEqual([]);
  });
  it('a drag alone does not count as the click feature', () => {
    const dragOnly = countActionKinds(parseInputActions(['drag 100 200 500 150', 'key c']).actions);
    expect(untestedFeatures(features, dragOnly).map((f) => f.label)).toEqual(['Click to spawn a ball']);
  });
  it('builds a nudge and a final note naming what is untested', () => {
    const missing = untestedFeatures(features, {});
    expect(buildFeatureTestNudge(missing, false)).toContain('start it again with start_process');
    expect(buildFeatureTestNudge(missing, true)).toContain('"drag X1 Y1 X2 Y2"');
    expect(untestedNote(missing)).toContain('Not tested with real input');
    expect(untestedNote([])).toBe('');
  });
});

describe('observedFailure', () => {
  it('catches the model admitting a feature failed', () => {
    expect(observedFailure("Looking at the screenshot, I can see the blue ball is still sitting there - the drag didn't throw it.")).toContain("didn't throw");
    expect(observedFailure('I typed a wrong letter but nothing happened.')).toContain('nothing happened');
  });
  it('ignores success and hypotheticals', () => {
    expect(observedFailure('The game did not crash and the balls bounce correctly.')).toBe('');
    expect(observedFailure("If the drag doesn't work, I will fix the code.")).toBe('');
    expect(observedFailure('All three features work!')).toBe('');
  });
});

describe('painting and named keys', () => {
  const SAND =
    'Build an interactive falling sand simulation in Python with a GUI window. Left mouse paints sand, right mouse paints walls, keys 1-4 switch material (sand, water, wall, eraser), and sand piles up and water flows sideways.';
  it('accepts clicks or drags for painting, and needs each named key', () => {
    const f = extractFeatureChecks(SAND);
    expect(f.map((x) => x.needs)).toEqual([{ press: 1 }, { rightclick: 1 }, { key: 4 }]);
    const sent = countActionKinds(parseInputActions(['click 100 100', 'rightclick 50 50', 'key 1', 'key 2', 'key 3', 'key 4']).actions);
    expect(untestedFeatures(f, sent)).toEqual([]);
  });
  it('names the keys in the examples', () => {
    expect(keysNamed('pressing C clears the screen')).toEqual(['c']);
    expect(keysNamed('keys 1-4 switch material')).toEqual(['1', '2', '3', '4']);
    expect(describeNeeds({ label: 'pressing C clears the screen', needs: { key: 1 } })).toBe('"key c"');
  });
});

describe('focus clicks', () => {
  it('does not count the click that focuses a text box as a button test', () => {
    const typing = 'Build a typing tester. Let me type it in an entry box, highlight mistakes in red as I type. A Restart button picks a new sentence.';
    const checks = extractFeatureChecks(typing);
    const sent = countActionKinds(parseInputActions(['click 365 380', 'type hello world']).actions);
    expect(untestedFeatures(checks, sent).map((f) => f.label)).toContain('A Restart button picks a new sentence');
    const more = countActionKinds(parseInputActions(['click 365 380', 'type hello world', 'type more', 'click 300 450']).actions);
    expect(untestedFeatures(checks, more)).toEqual([]);
  });
});
