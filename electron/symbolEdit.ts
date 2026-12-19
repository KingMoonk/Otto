/**
 * Finds a function, class, method, type or variable definition by name so it can be read or
 * replaced whole: small models get edits right far more often with "replace function X" than
 * with an exact-snippet search/replace.
 *
 * Brace languages (TS/JS/Go/Rust/Java/C#/C/C++/PHP/Swift/Kotlin) end at the matching `}` (or the
 * `;` of a one-line declaration); Python ends where indentation returns to the definition's level.
 * `Class.method` narrows the search to that class.
 */
export interface SymbolRange {
  /** 1-based, inclusive. */
  startLine: number;
  endLine: number;
  /** Character offsets of [startLine start, endLine end) in the source. */
  start: number;
  end: number;
  text: string;
}

const PY_EXT = /\.(py|pyw|pyi)$/i;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const NOT_METHOD = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'else', 'do', 'with', 'new', 'await', 'typeof']);

function defPatterns(name: string, python: boolean): RegExp[] {
  const n = escapeRe(name);
  if (python) return [new RegExp(`^(\\s*)(?:async\\s+)?(?:def|class)\\s+${n}\\b`)];
  return [
    new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?function\\s*\\*?\\s*${n}\\b`),
    new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?(?:class|interface|enum|struct|trait|record|object)\\s+${n}\\b`),
    new RegExp(`^\\s*(?:export\\s+)?(?:declare\\s+)?(?:const|let|var|type)\\s+${n}\\b`),
    // Go funcs and methods, Rust fns/impls, PHP/Kotlin/Swift funcs
    new RegExp(`^\\s*func\\s+(?:\\([^)]*\\)\\s*)?${n}\\b`),
    new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:async\\s+)?(?:unsafe\\s+)?(?:fn|impl(?:<[^>]*>)?)\\s+${n}\\b`),
    new RegExp(`^\\s*(?:(?:public|private|protected|internal|static|final|abstract|override|open|suspend)\\s+)*(?:fun|function)\\s+${n}\\b`),
    // Class members: `async name(`, `static get name(`, `name<T>(`, `name = (`, `name: Type = (`
    new RegExp(
      `^\\s*(?:@\\w+(?:\\([^)]*\\))?\\s+)*(?:(?:public|private|protected|static|async|get|set|override|readonly|abstract|virtual|final|internal)\\s+)*\\*?${n}\\s*(?:<[^>]*>)?\\s*(?:\\(|=\\s*(?:async\\s*)?\\(|:\\s*[^=;]+=)`
    ),
    // Java/C#/C/C++ typed methods: `public static int name(`
    new RegExp(`^\\s*(?:[\\w<>\\[\\],.?*&:]+\\s+)+\\**${n}\\s*\\(`),
  ];
}

function lineStarts(src: string): number[] {
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  return starts;
}

/** End offset (exclusive, at end of line) of a brace-language definition starting at `from`. */
function braceEnd(src: string, from: number): number | null {
  let depth = 0;
  let paren = 0;
  let sawBrace = false;
  let i = from;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      i = src.indexOf('\n', i);
      if (i < 0) return n;
      continue;
    }
    if (c === '/' && next === '*') {
      const e = src.indexOf('*/', i + 2);
      if (e < 0) return null;
      i = e + 2;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      i++;
      while (i < n && src[i] !== c) {
        if (src[i] === '\\') i++;
        else if (c !== '`' && src[i] === '\n') break;
        i++;
      }
      i++;
      continue;
    }
    if (c === '(' || c === '[') paren++;
    else if (c === ')' || c === ']') paren--;
    else if (c === '{') {
      depth++;
      sawBrace = true;
    } else if (c === '}') {
      depth--;
      if (sawBrace && depth === 0) {
        const eol = src.indexOf('\n', i);
        return eol < 0 ? n : eol;
      }
    } else if (c === ';' && depth === 0 && paren <= 0) {
      const eol = src.indexOf('\n', i);
      return eol < 0 ? n : eol;
    }
    i++;
  }
  return sawBrace ? null : n;
}

/** End offset of a Python def/class: last non-blank line indented deeper than the def. */
function pythonEnd(lines: string[], starts: number[], defLine: number, indent: number): number {
  let last = defLine;
  for (let i = defLine + 1; i < lines.length; i++) {
    const ln = lines[i];
    if (!ln.trim()) continue;
    const ind = ln.match(/^\s*/)![0].replace(/\t/g, '    ').length;
    if (ind <= indent) break;
    last = i;
  }
  return starts[last] + lines[last].replace(/\r$/, '').length;
}

export function findSymbolRanges(source: string, symbol: string, filePath: string): SymbolRange[] {
  const python = PY_EXT.test(filePath);
  const parts = symbol.trim().split(/\.|::/).filter(Boolean);
  if (parts.length === 0) return [];
  const starts = lineStarts(source);
  const lines = source.split('\n');

  let scopeStart = 0;
  let scopeEnd = lines.length - 1;
  // Narrow to the containing class for `Class.method`.
  for (const owner of parts.slice(0, -1)) {
    const outer = findIn(owner, scopeStart, scopeEnd);
    if (outer.length !== 1) return [];
    scopeStart = outer[0].startLine; // search inside (0-based next line)
    scopeEnd = outer[0].endLine - 1;
  }
  return findIn(parts[parts.length - 1], scopeStart, scopeEnd);

  function findIn(name: string, fromLine: number, toLine: number): SymbolRange[] {
    const pats = defPatterns(name, python);
    const out: SymbolRange[] = [];
    for (let i = fromLine; i <= toLine && i < lines.length; i++) {
      const ln = lines[i].replace(/\r$/, '');
      if (!pats.some((p) => p.test(ln))) continue;
      const first = ln.trim().match(/^(\w+)/)?.[1];
      if (first && NOT_METHOD.has(first) && first !== 'function') continue;
      const start = starts[i];
      let end: number | null;
      if (python) {
        const indent = ln.match(/^\s*/)![0].replace(/\t/g, '    ').length;
        end = pythonEnd(lines, starts, i, indent);
      } else {
        end = braceEnd(source, start);
      }
      if (end === null) continue;
      const text = source.slice(start, end).replace(/\r$/, '');
      const endLine = source.slice(0, end).split('\n').length;
      out.push({ startLine: i + 1, endLine, start, end: start + text.length, text });
      // Skip past this definition so nested same-name matches aren't double counted.
      i = endLine - 1;
    }
    return out;
  }
}

/** Replaces one definition. Keeps the file's line endings and the definition's indentation. */
export function replaceSymbol(
  source: string,
  range: SymbolRange,
  replacement: string
): { updated: string; newText: string } {
  const crlf = source.includes('\r\n');
  const oldIndent = range.text.match(/^[ \t]*/)![0];
  let body = replacement.replace(/\r\n/g, '\n').replace(/\s+$/, '');
  const newIndent = body.match(/^[ \t]*/)![0];
  // Model wrote the method flush-left: shift it to where the old one sat.
  if (oldIndent && !newIndent) {
    body = body
      .split('\n')
      .map((l) => (l.trim() ? oldIndent + l : l))
      .join('\n');
  }
  if (crlf) body = body.replace(/\n/g, '\r\n');
  return { updated: source.slice(0, range.start) + body + source.slice(range.end), newText: body };
}
