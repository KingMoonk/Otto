import { runNativeControls } from './nativeHelper';

/** A button, field or text in a program's window, read the way a screen reader does. */
export interface WindowControl {
  id: string;
  role: string;
  name: string;
  value: string;
  /** disabled, focused, on, off, selected, offscreen */
  state: string[];
  /** Centre, in screenshot pixels. */
  x: number;
  y: number;
}

/** What a step points at instead of coordinates. */
export interface ControlRef {
  /** Its number in the last list shown to the model. */
  number?: number;
  id?: string;
  role?: string;
  name: string;
}

const MAX_CONTROLS = 40;
const MAX_TEXTS = 25;
/** Text of a page that has no element of its own: it can be read, but not clicked. */
const PAGE_TEXT = 'page text';

export function parseControls(out: string): WindowControl[] {
  const all: WindowControl[] = [];
  for (const line of out.split(/\r?\n/)) {
    const [id, role, name, value, state, place] = line.split('\t');
    if (!place) continue;
    const [x, y, w, h] = place.split(' ').map(Number);
    all.push({ id, role, name, value, state: state ? state.split(',') : [], x: Math.round(x + w / 2), y: Math.round(y + h / 2) });
  }
  return all;
}

/**
 * The controls worth showing, in the order they are numbered. Empty when the program has none that
 * Windows can see (games, most of tkinter): numbering a few nameless boxes would only mislead.
 */
export function chooseControls(all: WindowControl[]): { shown: WindowControl[]; left: number } {
  const visibleFirst = (list: WindowControl[]) => {
    const off = (c: WindowControl) => c.state.includes('offscreen');
    return [...list.filter((c) => !off(c)), ...list.filter(off)];
  };
  const controls = all.filter((c) => c.role !== 'text' && c.role !== PAGE_TEXT);
  const labels = new Set(controls.map((c) => c.name.toLowerCase()));
  // A field's label repeats the field's own name.
  const texts = all.filter((c) => c.role === 'text' && c.name && !labels.has(c.name.toLowerCase()));
  // Headings far down a page are only noise while there are visible ones.
  const everywhere = all.filter((c) => c.role === PAGE_TEXT);
  const inView = everywhere.filter((c) => !c.state.includes('offscreen'));
  const page = inView.length ? inView : everywhere;
  if (![...controls, ...texts, ...page].some((c) => c.name)) return { shown: [], left: 0 };
  // Page text last, so that it never shifts the numbers.
  const shown = [
    ...visibleFirst(controls).slice(0, MAX_CONTROLS),
    ...visibleFirst(texts).slice(0, MAX_TEXTS),
    ...visibleFirst(page).slice(0, MAX_TEXTS),
  ];
  return { shown, left: controls.length + texts.length + page.length - shown.length };
}

/** The list as the model reads it. */
export function describeControls(title: string, shown: WindowControl[], left: number): string {
  if (shown.length === 0) return '';
  const lines: string[] = [];
  const texts: string[] = [];
  const page: string[] = [];
  for (const [i, c] of shown.entries()) {
    if (c.role === PAGE_TEXT) {
      page.push(`"${c.name}"`);
      continue;
    }
    if (c.role === 'text') {
      texts.push(`#${i + 1} "${c.name}"`);
      continue;
    }
    const states = c.state.map((s) => (s === 'offscreen' ? 'out of view, scrolled to when clicked' : s));
    lines.push(
      `#${i + 1} ${c.role} ${c.name ? `"${c.name}"` : `without a name at ${c.x} ${c.y}`}${c.value ? ` = "${c.value}"` : ''}${states.length ? ` (${states.join(', ')})` : ''}`
    );
  }
  const box = shown.findIndex((c) => c.role === 'text box' && !c.state.includes('disabled')) + 1;
  return [
    `\nControls in "${title}" (interact_process can click them by number, e.g. "click #1"${box ? `, and write in a text box: "fill #${box} new text"` : ''}):`,
    ...lines,
    texts.length ? `Texts: ${texts.join(', ')}` : '',
    page.length ? `Other text on the page: ${page.join(', ')}` : '',
    left > 0 ? `(${left} more not listed)` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Reads a window's controls; empty when there are none or the native helper is missing. */
export async function readControls(pid: number, hwnd = 0): Promise<WindowControl[]> {
  return parseControls((await runNativeControls(pid, hwnd)) || '');
}
