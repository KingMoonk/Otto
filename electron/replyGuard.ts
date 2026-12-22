/**
 * Notices when a model's reply has run away: it repeats itself, or argues with itself without acting.
 * Small models do this until the context is full, and the turn then ended in the middle of a sentence.
 *
 * Measured on the saved benchmark runs: no solved run had a reply over 2,300 tokens, while a third of
 * the unsolved ones had one of 3,000 to 12,000.
 */

export type RunawayReason = 'repeating' | 'circling' | 'overthinking' | 'cut-off';

/** One long line said this often in one reply is a loop. */
const SAME_LINE_LIMIT = 4;
const LONG_LINE = 60;
/** "Wait, ... Actually, ..." is normal a few times; this often, in this much text, it is going in circles. */
const DOUBTS_LIMIT = 12;
const DOUBTS_MIN_CHARS = 8000;
const CHARS_PER_TOKEN = 3.5;
const CHECK_EVERY = 200;

const DOUBT = /(?:^|[.!?:)\n]\s*)(?:but )?(?:wait|actually|hmm+|hold on|no, that'?s)\b|\blet me (?:re-?(?:read|check|think|trace|consider)|think (?:about|again)|trace)\b/gi;

/** The repeated block at the end of the text, when the text ends in at least three copies of it. */
export function repeatedTail(text: string, minTotal = 600): string | null {
  const needle = text.slice(-120);
  if (needle.length < 120) return null;
  const before = text.lastIndexOf(needle, text.length - needle.length - 1);
  if (before < 0) return null;
  const period = text.length - needle.length - before;
  const copies = Math.max(3, Math.ceil(minTotal / period));
  const span = period * copies;
  if (span > text.length) return null;
  const tail = text.slice(-span);
  if (tail.slice(period) !== tail.slice(0, -period)) return null;
  const block = tail.slice(0, period);
  // Rules, tables and maps of numbers repeat on purpose.
  return /[a-z]{3}/i.test(block) ? block : null;
}

export class ReplyWatch {
  text = '';
  thinking = '';
  private lines = new Map<string, number>();
  private partial = { text: '', thinking: '' };
  private unchecked = 0;
  private inFence = false;
  private found: RunawayReason | null = null;

  /**
   * `working`: the model has tools and a job to do, so long thought without acting is a fault.
   * In a plain chat a long answer can be exactly what was asked for: only repetition counts there.
   */
  constructor(private readonly opts: { working: boolean; numCtx: number }) {}

  /** The text so far turned out to be thinking. */
  retract(): void {
    this.thinking += this.text;
    this.text = '';
    this.partial.text = '';
    this.inFence = false;
  }

  push(kind: 'text' | 'thinking', chunk: string): RunawayReason | null {
    if (this.found) return this.found;
    this[kind] += chunk;
    this.unchecked += chunk.length;
    const parts = (this.partial[kind] + chunk).split('\n');
    this.partial[kind] = parts.pop() ?? '';
    for (const line of parts) if (this.repeatsLine(line.trim())) return (this.found = 'repeating');
    if (this.unchecked < CHECK_EVERY) return null;
    this.unchecked = 0;
    return (this.found = this.check(kind));
  }

  private repeatsLine(line: string): boolean {
    if (line.startsWith('```')) this.inFence = !this.inFence;
    if (this.inFence || line.length < LONG_LINE || !/[a-z]{3}/i.test(line)) return false;
    const n = (this.lines.get(line) ?? 0) + 1;
    this.lines.set(line, n);
    return n >= SAME_LINE_LIMIT;
  }

  private check(kind: 'text' | 'thinking'): RunawayReason | null {
    // Code may repeat a line many times on purpose, such as the cells of a grid.
    if (repeatedTail(this[kind], this.inFence ? 6000 : 600)) return 'repeating';
    if (!this.opts.working) return null;
    const all = this.thinking.length + this.text.length;
    if (all >= DOUBTS_MIN_CHARS && countDoubts(this.thinking) + countDoubts(this.text) >= DOUBTS_LIMIT) return 'circling';
    // One stretch of thought may not use up more than a quarter of the context.
    if (this.thinking.length > (this.opts.numCtx / 4) * CHARS_PER_TOKEN) return 'overthinking';
    return null;
  }
}

export function countDoubts(text: string): number {
  return text.match(DOUBT)?.length ?? 0;
}

/** The text up to where it started to repeat itself. */
export function withoutRepeats(text: string): string {
  const block = repeatedTail(text);
  if (block) {
    const p = block.length;
    let end = text.length;
    while (end >= 2 * p && text.slice(end - 2 * p, end - p) === text.slice(end - p, end)) end -= p;
    // The last copy usually stops in the middle: end on a whole sentence or line.
    const whole = Math.max(...['.', '!', '?', '\n'].map((c) => text.lastIndexOf(c, end - 1)));
    return text.slice(0, whole >= end - p ? whole + 1 : end).trimEnd();
  }
  const seen = new Map<string, number[]>();
  let at = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.length >= LONG_LINE) {
      const places = seen.get(line) ?? [];
      places.push(at);
      seen.set(line, places);
      if (places.length >= SAME_LINE_LIMIT) return text.slice(0, places[1]).trimEnd();
    }
    at += raw.length + 1;
  }
  return text;
}

export function buildRunawayNudge(why: RunawayReason): string {
  const what = {
    repeating: 'Your last reply repeated the same text over and over, so it was stopped.',
    circling: 'Your last reply went back and forth without doing anything, so it was stopped.',
    overthinking: 'Your last reply thought for too long without doing anything, so it was stopped.',
    'cut-off': 'Your last reply was too long and was cut off before you did anything.',
  }[why];
  return (
    `[HARNESS] ${what} Do not continue that analysis. Take one small step now with a tool call: ` +
    'to find out what a piece of code does, run it and print the values instead of working it out in your head; ' +
    'if you know the fix, make the edit. If the work is finished, say so in a few sentences.'
  );
}

/** What the user reads when a turn ends on a reply that ran away. */
export function runawayNote(why: RunawayReason, worked: boolean): string {
  const what =
    why === 'repeating'
      ? 'Otto stopped this reply because the model kept repeating itself.'
      : why === 'cut-off'
        ? "This reply was cut off because the model's context was full."
        : 'Otto stopped this reply because the model kept thinking without getting further.';
  return worked ? `${what} The work may be unfinished.` : what;
}

export function emptyAnswer(stopped: boolean, worked: boolean): string {
  if (stopped) return '(Stopped before an answer)';
  return worked
    ? '(The model ended without writing an answer. Check the steps above before relying on the result.)'
    : '(The model returned an empty answer. Try again or pick another model.)';
}
