/**
 * Line diffs and three-way merge for reviewing Otto's suggested edits.
 *
 * A hunk replaces base lines [baseStart, baseEnd) with `newLines`. Line endings are kept on each
 * line (split keeps the trailing "\n" / "\r\n"), so joining lines gives back the exact text.
 */

export interface LineHunk {
  baseStart: number;
  baseEnd: number;
  oldLines: string[];
  newLines: string[];
}

/** Splits text into lines that keep their line ending; '' gives []. */
export function splitLinesKeepEnds(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
}

/**
 * Myers O((N+M)·D) shortest edit script over lines, after trimming the common head and tail.
 * Above `maxCost` changed lines it falls back to one hunk for the whole changed middle (bounds memory).
 */
export function diffLines(baseText: string, nextText: string, maxCost = 1200): LineHunk[] {
  const a = splitLinesKeepEnds(baseText);
  const b = splitLinesKeepEnds(nextText);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tailA = a.length;
  let tailB = b.length;
  while (tailA > head && tailB > head && a[tailA - 1] === b[tailB - 1]) {
    tailA--;
    tailB--;
  }
  if (head === tailA && head === tailB) return [];
  const A = a.slice(head, tailA);
  const B = b.slice(head, tailB);
  const ops = myers(A, B, maxCost);
  if (!ops) {
    return [{ baseStart: head, baseEnd: tailA, oldLines: A, newLines: B }];
  }
  // ops: sequence of 'e' (equal), 'd' (delete from A), 'i' (insert from B)
  const hunks: LineHunk[] = [];
  let ia = 0;
  let ib = 0;
  let cur: LineHunk | null = null;
  for (const op of ops) {
    if (op === 'e') {
      if (cur) {
        hunks.push(cur);
        cur = null;
      }
      ia++;
      ib++;
      continue;
    }
    if (!cur) cur = { baseStart: head + ia, baseEnd: head + ia, oldLines: [], newLines: [] };
    if (op === 'd') {
      cur.oldLines.push(A[ia]);
      cur.baseEnd++;
      ia++;
    } else {
      cur.newLines.push(B[ib]);
      ib++;
    }
  }
  if (cur) hunks.push(cur);
  return hunks;
}

function myers(a: string[], b: string[], maxCost: number): ('e' | 'd' | 'i')[] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, maxCost);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) x = v[offset + k + 1];
      else x = v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        return backtrack(trace, a, b, d, offset);
      }
    }
  }
  return null;
}

function backtrack(trace: Int32Array[], a: string[], b: string[], dEnd: number, offset: number): ('e' | 'd' | 'i')[] {
  const ops: ('e' | 'd' | 'i')[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = dEnd; d > 0; d--) {
    const v = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? k + 1 : k - 1;
    const prevX = v[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push('e');
      x--;
      y--;
    }
    if (x === prevX) {
      ops.push('i');
      y--;
    } else {
      ops.push('d');
      x--;
    }
  }
  while (x > 0 && y > 0) {
    ops.push('e');
    x--;
    y--;
  }
  return ops.reverse();
}

/** Applies a subset of hunks (all from diffLines(base, …)) to base. */
export function applyHunks(baseText: string, hunks: LineHunk[]): string {
  const lines = splitLinesKeepEnds(baseText);
  // Pure inserts at a line go before a change that starts on that line
  const sorted = [...hunks].sort((x, y) => x.baseStart - y.baseStart || x.baseEnd - y.baseEnd);
  const out: string[] = [];
  let pos = 0;
  for (const h of sorted) {
    if (h.baseStart < pos) continue; // overlapping input: skip
    for (let i = pos; i < h.baseStart; i++) out.push(lines[i]);
    out.push(...h.newLines);
    pos = h.baseEnd;
  }
  for (let i = pos; i < lines.length; i++) out.push(lines[i]);
  return fixJoin(out);
}

/** Joins lines; if a line without an ending got followed by more lines, give it one. */
function fixJoin(lines: string[]): string {
  let out = '';
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    out += l;
    if (i < lines.length - 1 && !l.endsWith('\n')) out += l.includes('\r') ? '\r\n' : '\n';
  }
  return out;
}

const overlaps = (x: LineHunk, y: LineHunk): boolean => {
  // Two inserts at the same spot, or ranges that share a base line, touch the same text
  if (x.baseStart === x.baseEnd && y.baseStart === y.baseEnd) return x.baseStart === y.baseStart;
  if (x.baseStart === x.baseEnd) return x.baseStart > y.baseStart && x.baseStart < y.baseEnd;
  if (y.baseStart === y.baseEnd) return y.baseStart > x.baseStart && y.baseStart < x.baseEnd;
  return x.baseStart < y.baseEnd && y.baseStart < x.baseEnd;
};

const sameChange = (x: LineHunk, y: LineHunk) =>
  x.baseStart === y.baseStart &&
  x.baseEnd === y.baseEnd &&
  x.newLines.length === y.newLines.length &&
  x.newLines.every((l, i) => l === y.newLines[i]);

/**
 * Three-way merge: changes in `theirs` (relative to `base`) are applied onto `ours`, which may
 * have moved on. A change of theirs that touches lines ours also changed is a conflict: ours
 * wins there and the change is counted in `conflicts`.
 */
export function merge3(base: string, ours: string, theirs: string): { text: string; conflicts: number; applied: number } {
  if (ours === base) return { text: theirs, conflicts: 0, applied: diffLines(base, theirs).length };
  const mine = diffLines(base, ours);
  const their = diffLines(base, theirs);
  const keep: LineHunk[] = [...mine];
  let conflicts = 0;
  let applied = 0;
  for (const t of their) {
    const clash = mine.find((o) => overlaps(o, t));
    if (!clash) {
      keep.push(t);
      applied++;
    } else if (sameChange(clash, t)) {
      applied++;
    } else {
      conflicts++;
    }
  }
  // Inserts from both sides at one spot were treated as a conflict above, so ranges in `keep`
  // never overlap; same-spot pure inserts from different sides can't both be here.
  return { text: applyHunks(base, keep), conflicts, applied };
}
