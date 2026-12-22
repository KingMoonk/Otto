import type { InputAction } from './windowInput';

/**
 * "Test every feature before saying it works", enforced. In the e2e runs every model, 4B to 9B,
 * built features it never exercised (drag-to-throw, the typing box, task list) and then reported
 * them as working. The request is split into the interactive features it asks for; each needs the
 * matching kind of input sent with interact_process before the agent may finish.
 */
/** `press`: a left click or a left drag, either one (painting with the mouse). */
export type ActionKind = 'click' | 'press' | 'rightclick' | 'drag' | 'key' | 'text';

export interface FeatureCheck {
  /** The feature in the user's words, e.g. "drag and release to throw it". */
  label: string;
  /** Input needed to exercise it, with how many actions of that kind. */
  needs: Partial<Record<ActionKind, number>>;
}

const SETUP = /\b(launch|install|venv|virtual env|folder|directory|package\.json|npm|pip|close it|confirm|check that|make sure|set ?up|create (?:a |the )?(?:file|project)|saved? in localstorage only)\b/i;
const RIGHT = /\bright[- ]?(?:mouse|click|button|drag)\b/i;
const DRAG = /\b(drag|dragging|throw|fling|swipe|slider)\b/i;
const PAINT = /\b(paint|paints|painting|draw|draws|drawing|sketch)\b/i;
const CLICK = /\b(click|clicks|clicking|tap|button|buttons|left mouse|tick|ticks|check off|delete|remove|select|toggle)\b/i;
const KEY = /\b(press|presses|pressing|key|keys|keyboard|arrow|arrows|space ?bar|hotkey|shortcut)\b/i;
const TEXT = /\b(type|types|typing|entry|input box|text box|text field|textbox)\b|\badd\b[^.]*\b(tasks?|items?|todos?|notes?)\b|\b(tasks?|items?|todos?|notes?)\b[^.]*\(\s*add\b/i;

/** "Start / Pause / Reset buttons" -> 3, "(add, tick off, delete)" -> 3, otherwise 1. */
function listSize(clause: string): number {
  const slash = clause.split('/').length;
  if (slash > 1) return Math.min(5, slash);
  const paren = /\(([^)]*)\)/.exec(clause);
  if (paren) {
    const items = paren[1].split(/,|\bor\b/).map((x) => x.trim()).filter(Boolean);
    if (items.length > 1 && CLICK.test(paren[1])) return Math.min(5, items.length);
  }
  return 1;
}

export function extractFeatureChecks(prompt: string): FeatureCheck[] {
  const text = prompt.replace(/\s+/g, ' ');
  // Split into clauses on sentence ends, semicolons and commas outside parentheses.
  const clauses: string[] = [];
  let cur = '';
  let depth = 0;
  for (const ch of text) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && (ch === '.' || ch === ';' || ch === ',' || ch === ':')) {
      clauses.push(cur);
      cur = '';
    } else cur += ch;
  }
  clauses.push(cur);
  const out: FeatureCheck[] = [];
  let textNeeds = 0;
  for (const raw of clauses) {
    const clause = raw.trim().replace(/^(and|then|also)\s+/i, '');
    if (clause.length < 4 || SETUP.test(clause)) continue;
    const needs: Partial<Record<ActionKind, number>> = {};
    const right = RIGHT.test(clause);
    if (right) needs.rightclick = 1;
    if (DRAG.test(clause) && !right) needs.drag = 1;
    else if (PAINT.test(clause) && !right) needs.press = 1;
    if (KEY.test(clause)) needs.key = Math.max(1, Math.min(4, keysNamed(clause).length));
    // Typing is tested once or twice in total, however many clauses mention it.
    if (TEXT.test(clause) && textNeeds < 2) {
      needs.text = 1;
      textNeeds++;
    }
    if (CLICK.test(clause.replace(RIGHT, '')) && !needs.drag && !needs.press) needs.click = listSize(clause);
    if (Object.keys(needs).length === 0) continue;
    out.push({ label: clause.length > 70 ? `${clause.slice(0, 67)}...` : clause, needs });
  }
  return out.slice(0, 8);
}

/** How many actions of each kind a batch of interact_process input contains. */
export function countActionKinds(actions: InputAction[]): Partial<Record<ActionKind, number>> {
  const n: Partial<Record<ActionKind, number>> = {};
  const add = (k: ActionKind) => (n[k] = (n[k] || 0) + 1);
  for (const [i, a] of actions.entries()) {
    if (a.t === 'click') {
      // A click right before typing focuses the text box: it does not test a button.
      if (!a.right && actions[i + 1]?.t === 'text') continue;
      if (a.right) add('rightclick');
      else {
        add('click');
        add('press');
      }
    } else if (a.t === 'drag') {
      if (a.right) add('rightclick');
      else {
        add('drag');
        add('press');
      }
    } else if (a.t === 'key') add('key');
    else if (a.t === 'text' || a.t === 'fill') add('text');
  }
  return n;
}

/** Features not yet covered by the input sent so far (actions assigned to features in order). */
export function untestedFeatures(features: FeatureCheck[], sent: Partial<Record<ActionKind, number>>): FeatureCheck[] {
  const left = { ...sent };
  const missing: FeatureCheck[] = [];
  for (const f of features) {
    const ok = (Object.entries(f.needs) as [ActionKind, number][]).every(([k, c]) => (left[k] || 0) >= c);
    if (ok) for (const [k, c] of Object.entries(f.needs) as [ActionKind, number][]) left[k] = (left[k] || 0) - c;
    else missing.push(f);
  }
  return missing;
}

const EXAMPLE: Record<ActionKind, string> = {
  click: '"click X Y"',
  press: '"click X Y" or "drag X1 Y1 X2 Y2"',
  rightclick: '"rightclick X Y" or "rightdrag X1 Y1 X2 Y2"',
  drag: '"drag X1 Y1 X2 Y2"',
  key: '"key c"',
  text: 'click the text box, then "type hello world"',
};

/** The keys a feature names: "pressing C" -> c, "keys 1-4" -> 1 2 3 4, "space bar" -> space. */
export function keysNamed(label: string): string[] {
  const range = /\bkeys?\s+(\d)\s*(?:-|to)\s*(\d)\b/i.exec(label);
  if (range) {
    const out: string[] = [];
    for (let k = Number(range[1]); k <= Number(range[2]) && out.length < 9; k++) out.push(String(k));
    return out;
  }
  if (/\bspace ?bar\b|\bspace\b/i.test(label)) return ['space'];
  if (/\barrow/i.test(label)) return ['left', 'right'];
  const one = /\b(?:press(?:es|ing)?|key|hit(?:ting)?)\s+(?:the\s+)?['"]?([A-Za-z0-9])['"]?(?:\s+key)?\b/i.exec(label);
  if (one) return [one[1].toLowerCase()];
  return [];
}

export function describeNeeds(f: FeatureCheck): string {
  return (Object.entries(f.needs) as [ActionKind, number][])
    .map(([k, c]) => {
      if (k === 'key') {
        const keys = keysNamed(f.label);
        if (keys.length) return keys.map((x) => `"key ${x}"`).join(', ');
        return '"key <the key it names>"';
      }
      return `${c > 1 ? `${c}x ` : ''}${EXAMPLE[k]}`;
    })
    .join(' + ');
}

export function buildFeatureTestNudge(missing: FeatureCheck[], programRunning: boolean): string {
  const list = missing.map((f) => `- "${f.label}": ${describeNeeds(f)}`).join('\n');
  return (
    '[HARNESS] You have not tested these requested features yet, so you cannot say they work:\n' +
    `${list}\n` +
    (programRunning ? '' : 'The program is not running: start it again with start_process first. ') +
    'Test each one with interact_process (several actions per call is fine), using coordinates from the latest screenshot, and compare the screenshot you get back with what the feature should do. ' +
    'If a feature does not visibly work, fix the code, restart the program and test it again. Close the program with stop_process only after that. ' +
    'If you truly cannot test one, say so plainly in your answer instead of claiming it works.'
  );
}

export function untestedNote(missing: FeatureCheck[]): string {
  if (missing.length === 0) return '';
  return `\n\n_Not tested with real input, so these may not work: ${missing.map((f) => `"${f.label}"`).join(', ')}._`;
}

const FAIL_RE =
  /\b(didn'?t|did not|doesn'?t|does not|isn'?t|is not|wasn'?t|was not|won'?t|aren'?t|weren'?t)\s+(work|working|respond|responding|move|moving|throw|thrown|spawn|spawned|clear|cleared|appear|appearing|change|changed|register|show|showing|update|updating|react|start|tick|ticking|fall|falling|paint|painted|highlight|highlighted)\b|\b(nothing happened|no effect|not working|did nothing|still sitting|failed to (work|respond|throw|spawn|clear|register|update))\b/i;

/**
 * A sentence where the model itself saw a feature fail while testing ("the drag didn't throw it").
 * Hypotheticals ("if it doesn't work...") are skipped. Returns the sentence, or ''.
 */
export function observedFailure(text: string): string {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/);
  for (const raw of sentences) {
    const s = raw.trim();
    if (s.length < 8 || /^(if|in case|unless|make sure|to check|check whether|verify)\b/i.test(s)) continue;
    if (FAIL_RE.test(s)) return s.length > 200 ? `${s.slice(0, 197)}...` : s;
  }
  return '';
}

export function buildObservedFailureNudge(sentence: string): string {
  return (
    `[HARNESS] While testing you wrote: "${sentence}". That feature is not working yet, so do not report it as working. ` +
    'Fix the code, restart the program, and test that feature again with interact_process. ' +
    'If you cannot fix it, say plainly in your final answer that it does not work.'
  );
}
