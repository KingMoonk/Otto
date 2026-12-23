import { buildEditMissRecoveryHint } from './toolCallRepair';

/**
 * Resilient snippet matching, indentation preservation, partial-line widening, duplicate
 * definition detection, and generation-loop guards for `edit_file` / `write_file`.
 * Extracted from `toolEngine.ts` so edit mechanics can be reasoned about and tested in isolation.
 */

/**
 * When `findFuzzySnippetMatch` falls back to `line-trimmed` mode because a small local model
 * emitted `target` (and `replacement`) at the wrong indentation level, preserve the file's real
 * indentation so splicing `replacement` never causes Python IndentationErrors or flattened blocks.
 */
export function reindentReplacementForFuzzyMatch(
  matched: string,
  target: string,
  replacement: string
): string {
  if (!replacement) return replacement;
  const firstNonEmpty = (s: string) => s.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
  const lead = (l: string) => /^[ \t]*/.exec(l)?.[0] ?? '';
  const matchedIndent = lead(firstNonEmpty(matched));
  const targetIndent = lead(firstNonEmpty(target));
  if (matchedIndent === targetIndent) return replacement;
  const replFirst = firstNonEmpty(replacement);
  if (!replFirst) return replacement;
  const replIndent = lead(replFirst);
  // If the model already indented replacement to match the file, leave it alone.
  if (replIndent === matchedIndent) return replacement;

  const eol = replacement.includes('\r\n') ? '\r\n' : '\n';
  const lines = replacement.split(/\r?\n/);

  if (matchedIndent.startsWith(targetIndent)) {
    const add = matchedIndent.slice(targetIndent.length);
    return lines.map((l) => (l.trim().length > 0 ? add + l : l)).join(eol);
  }
  if (targetIndent.startsWith(matchedIndent)) {
    const strip = targetIndent.slice(matchedIndent.length);
    return lines
      .map((l) => (l.trim().length > 0 && l.startsWith(strip) ? l.slice(strip.length) : l))
      .join(eol);
  }
  return lines
    .map((l) => {
      if (l.trim().length === 0) return l;
      if (targetIndent && l.startsWith(targetIndent)) return matchedIndent + l.slice(targetIndent.length);
      return matchedIndent + l;
    })
    .join(eol);
}

/**
 * read_file shows lines as "12: code", and small models copy the numbers into their edit. Takes them
 * off when every line has one and they count up by one, so real text such as "1: one" in the middle
 * of other lines is left alone. Null when there is nothing to take off.
 */
export function withoutLineNumbers(text: string): string | null {
  const lines = text.split(/\r?\n/);
  while (lines.length > 0 && !lines[lines.length - 1].trim()) lines.pop();
  let previous: number | null = null;
  const out: string[] = [];
  for (const line of lines) {
    const m = /^\s*(\d+):(?: (.*)|)$/.exec(line);
    if (!m || (previous !== null && Number(m[1]) !== previous + 1)) return null;
    previous = Number(m[1]);
    out.push(m[2] ?? '');
  }
  return out.length > 0 ? out.join('\n') : null;
}

/**
 * Finds what an edit means to replace. When the target only matches without its copied line numbers,
 * the replacement loses them too.
 */
export function locateEdit(
  source: string,
  target: string,
  replacement: string,
  hintLine?: number
): { match: NonNullable<ReturnType<typeof findFuzzySnippetMatch>>; target: string; replacement: string } | null {
  const match = findFuzzySnippetMatch(source, target, hintLine);
  if (match) return { match, target, replacement };
  const plain = withoutLineNumbers(target);
  if (!plain?.trim()) return null;
  const first = Number(/\d+/.exec(target)?.[0]);
  const again = findFuzzySnippetMatch(source, plain, hintLine ?? first);
  if (!again) return null;
  // The new text may have more or fewer lines, so its numbers need not count up neatly.
  const lines = replacement.split('\n');
  const numbered = lines.filter((l) => l.trim()).every((l) => /^\s*\d+:(?: |\r?$)/.test(l));
  return { match: again, target: plain, replacement: numbered ? lines.map((l) => l.replace(/^\s*\d+: ?/, '')).join('\n') : replacement };
}

/** Why an edit found nothing to replace, and what to do next. */
export function explainMissedEdit(source: string, target: string, replacement: string, file: string): string {
  const wanted = (withoutLineNumbers(replacement) ?? replacement).trim();
  // Only for text long enough not to be there by chance.
  const there = wanted.length >= 20 && !target.includes(wanted) ? findFuzzySnippetMatch(source, wanted) : null;
  if (there) {
    const line = source.slice(0, there.start).split('\n').length;
    return `target snippet not found in ${file}, but your replacement text is already there at line ${line}. This edit was probably made before: do not repeat it. If you meant another place, copy the lines there from read_file.`;
  }
  const hint = buildEditMissRecoveryHint(source, target);
  return `target snippet not found in ${file}.\n\n${hint || 'Call read_file around the lines you want to edit first.'}`;
}

/**
 * 3-tier resilient snippet matcher tailored for 4B-9B local models:
 * 1. Exact substring match (picking the occurrence closest to `hintLine` if supplied)
 * 2. Line-trimmed (indentation & CRLF tolerant) contiguous block match
 * 3. Collapsed-whitespace token match
 */
export function findFuzzySnippetMatch(
  source: string,
  target: string,
  hintLine?: number
): { start: number; end: number; matched: string; mode: 'exact' | 'line-trimmed' | 'whitespace' } | null {
  if (!target) return null;
  const validHint =
    typeof hintLine === 'number' && Number.isFinite(hintLine) && hintLine >= 1 ? Math.floor(hintLine) : null;

  // Tier 1: Exact match (disambiguated by hintLine when multiple occurrences exist)
  const exactIdx = source.indexOf(target);
  if (exactIdx >= 0) {
    let bestIdx = exactIdx;
    if (validHint !== null) {
      let bestDist = Infinity;
      let cursor = exactIdx;
      while (cursor >= 0) {
        const lineNum = source.slice(0, cursor).split(/\r?\n/).length;
        const dist = Math.abs(lineNum - validHint);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = cursor;
        }
        cursor = source.indexOf(target, cursor + Math.max(1, target.length));
      }
    }
    return {
      start: bestIdx,
      end: bestIdx + target.length,
      matched: target,
      mode: 'exact',
    };
  }

  // Tier 2: Line-trimmed match (tolerates leading/trailing indentation & \r\n vs \n)
  const srcLineMatches: { text: string; start: number; end: number }[] = [];
  const lineRe = /[^\r\n]*(?:\r?\n|$)/g;
  let lm: RegExpExecArray | null;
  while ((lm = lineRe.exec(source)) !== null) {
    if (lm[0].length === 0 && lm.index === source.length) break;
    srcLineMatches.push({
      text: lm[0].replace(/\r?\n$/, ''),
      start: lm.index,
      end: lm.index + lm[0].length,
    });
  }

  const targetLines = target.replace(/\r\n/g, '\n').split('\n');
  while (targetLines.length > 0 && targetLines[0].trim() === '') targetLines.shift();
  while (targetLines.length > 0 && targetLines[targetLines.length - 1].trim() === '') targetLines.pop();
  const trimmedTarget = targetLines.map((l) => l.trim());

  if (trimmedTarget.length > 0 && trimmedTarget.length <= srcLineMatches.length) {
    let bestLineIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i <= srcLineMatches.length - trimmedTarget.length; i++) {
      let ok = true;
      for (let j = 0; j < trimmedTarget.length; j++) {
        if (srcLineMatches[i + j].text.trim() !== trimmedTarget[j]) {
          ok = false;
          break;
        }
      }
      if (ok) {
        if (validHint === null) {
          bestLineIdx = i;
          break;
        }
        const dist = Math.abs(i + 1 - validHint);
        if (dist < bestDist) {
          bestDist = dist;
          bestLineIdx = i;
        }
      }
    }
    if (bestLineIdx >= 0) {
      const start = srcLineMatches[bestLineIdx].start;
      const last = srcLineMatches[bestLineIdx + trimmedTarget.length - 1];
      const end = last.start + last.text.length;
      return {
        start,
        end,
        matched: source.slice(start, end),
        mode: 'line-trimmed',
      };
    }
  }

  // Tier 3: Collapsed whitespace regex match (for single-line/minor spacing differences)
  const collapsed = target.trim().replace(/\s+/g, ' ');
  if (collapsed.length >= 6 && collapsed.length <= 1600) {
    const escaped = collapsed
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/ /g, '\\s+');
    try {
      const re = new RegExp(escaped);
      const m = re.exec(source);
      if (m) {
        return {
          start: m.index,
          end: m.index + m[0].length,
          matched: m[0],
          mode: 'whitespace',
        };
      }
    } catch {
      // ignore regex edge case
    }
  }

  return null;
}

/**
 * A target that stops mid-line, with a replacement that already carries the rest of that line
 * (or starts with the part of the line before the target), would duplicate that text.
 * Widen the match to the whole line in exactly that case.
 */
export function widenPartialLineMatch(
  cur: string,
  start: number,
  end: number,
  replacement: string
): { start: number; end: number } {
  let s = start;
  let e = end;
  const lineStart = cur.lastIndexOf('\n', start - 1) + 1;
  const prefix = cur.slice(lineStart, start);
  if (prefix && replacement.startsWith(prefix)) s = lineStart;
  if (end > 0 && cur[end - 1] !== '\n') {
    let eol = cur.indexOf('\n', end);
    if (eol < 0) eol = cur.length;
    if (eol > end && cur[eol - 1] === '\r') eol--;
    const rest = cur.slice(end, eol);
    if (rest.trim() && replacement.endsWith(rest)) e = eol;
  }
  return { start: s, end: e };
}

/**
 * Top-level functions/classes an edit made appear twice. Small models often replace a few lines
 * inside a function with the whole function, nesting a second copy in the first.
 */
export function newlyDuplicatedDefinitions(before: string, after: string): string[] {
  const defs = (text: string) => {
    const m = new Map<string, number>();
    const re =
      /^(?:export\s+)?(?:async\s+)?(?:function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(|def\s+(\w+)\s*\(|class\s+([A-Za-z_$][\w$]*))/gm;
    for (const x of text.matchAll(re)) {
      const name = x[1] || x[2] || x[3];
      m.set(name, (m.get(name) || 0) + 1);
    }
    return m;
  };
  const a = defs(before);
  const out: string[] = [];
  for (const [name, n] of defs(after)) if (n >= 2 && n > (a.get(name) || 0)) out.push(name);
  return out;
}

/**
 * A model stuck in a repetition loop writes the same lines hundreds of times.
 * Spot that before it lands on disk: a non-trivial line repeated 30+ times where repeated lines
 * are most of the file.
 */
export function findGenerationLoop(content: string): { line: string; count: number; share: number } | null {
  const lines = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 100) return null;
  const counts = new Map<string, number>();
  for (const l of lines) if (l.length >= 15) counts.set(l, (counts.get(l) || 0) + 1);
  let top = '';
  let topCount = 0;
  let repeated = 0;
  for (const [l, c] of counts) {
    if (c >= 10) repeated += c;
    if (c > topCount) {
      top = l;
      topCount = c;
    }
  }
  const share = Math.round((repeated / lines.length) * 100);
  return topCount >= 30 && share >= 40 ? { line: top, count: topCount, share } : null;
}

/**
 * The edit_file replacement on a text: same matching rules as the tool (fuzzy snippet match,
 * indentation preservation, keeps CRLF files CRLF). `{file}` in an error is replaced by the caller.
 */
export function computeSnippetEdit(
  cur: string,
  args: Record<string, unknown>
): { updated: string; startLine: number; endLine: number } | { error: string } {
  const target = String(args.target ?? '');
  if (!target) {
    return { error: 'empty `target`. Provide the exact existing lines to replace (or use write_file to rewrite the file).' };
  }
  const hintLine = args.startLine !== undefined ? Number(args.startLine) : undefined;
  const found = locateEdit(cur, target, String(args.replacement ?? ''), hintLine);
  if (!found) return { error: explainMissedEdit(cur, target, String(args.replacement ?? ''), '{file}') };
  const { match } = found;
  let { replacement } = found;
  if (cur.includes('\r\n')) replacement = replacement.replace(/\r?\n/g, '\r\n');
  if (match.mode === 'line-trimmed') {
    replacement = reindentReplacementForFuzzyMatch(match.matched, found.target, replacement);
  }
  const span = widenPartialLineMatch(cur, match.start, match.end, replacement);
  const startLine = cur.slice(0, span.start).split(/\r?\n/).length;
  const endLine = startLine + Math.max(1, replacement.split(/\r?\n/).length) - 1;
  return { updated: cur.slice(0, span.start) + replacement + cur.slice(span.end), startLine, endLine };
}
