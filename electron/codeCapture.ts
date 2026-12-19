/**
 * Code capture: turn code the model wrote into its reply into real file tool calls.
 *
 * Small local models are much better at writing code in fenced blocks than at packing a whole
 * file into a JSON string argument (every newline and quote escaped). So instead of rejecting a
 * reply that "dumps code" and making the model regenerate it, the harness reads the blocks and
 * converts them into the same write_file / edit_file calls the model could have made, which then
 * run through the normal tool path (permissions, review mode, checkpoints, diagnostics).
 *
 * Recognised:
 *  - ```lang path/to/file.ext   (path in the fence info string; also path=..., file=..., title="...")
 *  - a label line right above the fence: **file.py**, `file.py`, ### file.py, File: file.py, file.py:
 *  - a first-line comment naming the file: # file.py, // file.ts, <!-- file.html -->
 *  - SEARCH/REPLACE edit blocks (Aider style) under a path line, fenced or not
 *  - a large unlabelled program on a "make/build/create ..." request: named from the request
 */

export interface CapturedCall {
  name: 'write_file' | 'edit_file' | 'propose_edit';
  arguments: Record<string, unknown>;
}

export interface CaptureOptions {
  userPrompt: string;
  /** True when the request asks to create or change code (not just to explain or show it). */
  intentCreate: boolean;
  /** Does this workspace-relative path already exist? */
  exists: (relPath: string) => boolean;
  /** Review/pair mode: edits become propose_edit. */
  pairMode?: boolean;
  /**
   * Files this turn already saved from unlabelled blocks, by language: a later rewrite of the
   * same program updates that file instead of creating name-2.
   */
  turnFiles?: Map<string, string>;
  /** Current contents of a file (to skip writes that change nothing). */
  read?: (relPath: string) => string | undefined;
}

export interface CaptureResult {
  calls: CapturedCall[];
  /** The reply with captured blocks replaced by short "saved to" notes. */
  text: string;
  /** Large code blocks left alone (no safe target): the caller may still reject the reply. */
  uncaptured: number;
}

const LANG_EXT: Record<string, string> = {
  python: 'py', py: 'py', javascript: 'js', js: 'js', jsx: 'jsx', typescript: 'ts', ts: 'ts', tsx: 'tsx',
  html: 'html', css: 'css', scss: 'scss', java: 'java', c: 'c', cpp: 'cpp', 'c++': 'cpp', cs: 'cs', csharp: 'cs',
  go: 'go', golang: 'go', rust: 'rs', rs: 'rs', ruby: 'rb', rb: 'rb', php: 'php', swift: 'swift', kotlin: 'kt',
  lua: 'lua', gdscript: 'gd', glsl: 'glsl', sql: 'sql', r: 'r', dart: 'dart', scala: 'scala', vue: 'vue',
  svelte: 'svelte', powershell: 'ps1', ps1: 'ps1', bat: 'bat', toml: 'toml', yaml: 'yaml', yml: 'yml', json: 'json',
};

/** Languages that are commands or data, not programs to save (unless explicitly labelled with a path). */
const NEVER_UNLABELLED = new Set(['bash', 'sh', 'shell', 'console', 'zsh', 'powershell', 'ps1', 'cmd', 'bat', 'text', 'txt', 'json', 'yaml', 'yml', 'toml', 'diff', 'markdown', 'md', 'output', 'log', 'sql', '']);

const UNLABELLED_MIN_LINES = 8;

const FILE_RE = /^(?:\.\/)?[\w@.-][\w@./-]*\.[A-Za-z0-9]{1,10}$/;

/** A safe workspace-relative file path, or null. */
export function cleanPath(raw: string | undefined): string | null {
  if (!raw) return null;
  let p = raw.trim().replace(/^["'`*_]+|["'`*_:]+$/g, '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!p || p.length > 160 || /\s/.test(p) || p.includes('..') || /^[a-zA-Z]:|^\//.test(p)) return null;
  if (!FILE_RE.test(p)) return null;
  // Things that look like files but are versions or numbers (e.g. "v1.2", "3.14")
  if (/^\d+(\.\d+)+$/.test(p) || /^v\d/.test(p)) return null;
  return p;
}

function nonEmptyLines(s: string): number {
  return s.split(/\r?\n/).filter((l) => l.trim()).length;
}

/** Path from the fence info string: "python sand.py", "py path=sand.py", 'js title="a.js"'. */
function pathFromInfo(info: string): string | null {
  const kv = /(?:path|file|filename|title)\s*=\s*["']?([^"'\s]+)/i.exec(info);
  if (kv) return cleanPath(kv[1]);
  const parts = info.trim().split(/\s+/);
  for (const part of parts.slice(parts.length > 1 ? 1 : 0)) {
    const p = cleanPath(part);
    if (p && p.includes('.')) return p;
  }
  return null;
}

/** Path from the last non-empty line before a fence: **a.py**, `a.py`, ### a.py, File: a.py, a.py: */
function pathFromLabel(before: string): string | null {
  const lines = before.split(/\r?\n/);
  for (let i = lines.length - 1, seen = 0; i >= 0 && seen < 2; i--) {
    const l = lines[i].trim();
    if (!l) continue;
    seen++;
    const m =
      /^(?:#{1,6}\s*)?(?:\d+[.)]\s*)?(?:(?:new\s+)?file(?:name)?\s*[:\-]\s*)?[*_`"']*([\w@./\\-]+\.[A-Za-z0-9]{1,10})[*_`"']*\s*:?\s*(?:\(.*\))?$/i.exec(l) ||
      /(?:save (?:this |it )?(?:as|to)|create|in|file)\s+[*_`"']*([\w@./\\-]+\.[A-Za-z0-9]{1,10})[*_`"']*\s*:?\s*$/i.exec(l);
    if (m) return cleanPath(m[1]);
    // "Here's the complete `snake.py` file:" — exactly one code-file name in the lead-in line.
    const names = [...l.matchAll(/[\w@./\\-]+\.([A-Za-z0-9]{1,10})\b/g)]
      .filter((x) => CODE_EXTS.has(x[1].toLowerCase()))
      .map((x) => cleanPath(x[0]))
      .filter((x): x is string => Boolean(x));
    const unique = [...new Set(names)];
    if (unique.length === 1 && /[:.]\s*$|\b(file|code|script|program|version)\b/i.test(l)) return unique[0];
    return null;
  }
  return null;
}

const CODE_EXTS = new Set(Object.values(LANG_EXT).concat(['h', 'hpp', 'mjs', 'cjs', 'htm', 'ini', 'cfg', 'env', 'md']));

/** Path from a first-line comment: "# sand.py", "// src/a.ts", "<!-- index.html -->", "/* a.css *\/". */
function pathFromFirstLine(body: string): string | null {
  const first = body.split(/\r?\n/, 1)[0].trim();
  const m = /^(?:#|\/\/|--|;|<!--|\/\*)\s*(?:file(?:name)?\s*:\s*)?([\w@./\\-]+\.[A-Za-z0-9]{1,10})\s*(?:-->|\*\/)?$/i.exec(first);
  return m ? cleanPath(m[1]) : null;
}

const STOP = new Set(
  'a an the in on of for to with and or using use make build create write code program script app application implement generate me please can you could would quick simple small basic new my our that this it some'.split(
    ' '
  )
);

/** File name from the request: "make a falling sand simulation in python" -> falling_sand_simulation.py */
export function nameFromPrompt(prompt: string, lang: string): string {
  const ext = LANG_EXT[lang.toLowerCase()] || 'txt';
  const langWords = new Set(Object.keys(LANG_EXT));
  // Name it after the thing asked for: first sentence, up to "in/with/using/that/...".
  const first = prompt.toLowerCase().split(/[.!?\n;:]/)[0] || '';
  const head = first.split(/\b(?:in|with|using|via|that|which|where|so|for|from|on|like|and)\b/)[0];
  const pick = (txt: string) =>
    (txt.match(/[a-z0-9]+/g) || []).filter((w) => !STOP.has(w) && !langWords.has(w) && w.length > 1);
  let words = pick(head);
  if (words.length === 0) words = pick(first);
  const stem = words.slice(0, 4);
  if (stem.length === 0) return ext === 'html' ? 'index.html' : `main.${ext}`;
  const sep = ext === 'py' || ext === 'rb' || ext === 'rs' || ext === 'gd' ? '_' : '-';
  return `${stem.join(sep)}.${ext}`;
}

/** A block much shorter than the existing file is a quoted excerpt, never a replacement. */
function isExcerptOf(existing: string | undefined, content: string): boolean {
  if (existing === undefined) return false;
  const have = nonEmptyLines(existing);
  return have >= 12 && nonEmptyLines(content) < have * 0.6;
}

function uniqueName(name: string, taken: (p: string) => boolean): string {
  if (!taken(name)) return name;
  const dot = name.lastIndexOf('.');
  for (let i = 2; i < 100; i++) {
    const n = `${name.slice(0, dot)}-${i}${name.slice(dot)}`;
    if (!taken(n)) return n;
  }
  return name;
}

const SR_RE = /<{5,9} ?SEARCH[^\n]*\r?\n([\s\S]*?)\r?\n?={5,9}\r?\n([\s\S]*?)\r?\n?>{5,9} ?REPLACE[^\n]*/g;

/** Does the request ask to build or change code (as opposed to explain or show it)? */
export function isCreateIntent(prompt: string): boolean {
  const q = (prompt || '').toLowerCase();
  if (/\b(in (the )?chat|show me|just show|paste|print (the )?code|explain|don'?t (create|write|edit|touch|make) (any )?files?|without (creating|writing|editing) files?)\b/.test(q)) {
    return /\b(save|create|write) (it |them )?(to|as|in) (a )?file/.test(q);
  }
  return /\b(make|build|create|write|implement|generate|code up|scaffold|add|fix|update|change|refactor|rewrite|port|convert|modify|edit)\b/.test(q);
}

/** Read the reply's code blocks and turn the safe ones into file tool calls. */
export function captureCodeBlocks(reply: string, opts: CaptureOptions): CaptureResult {
  const calls: CapturedCall[] = [];
  const planned = new Set<string>();
  const taken = (p: string) => planned.has(p) || opts.exists(p);
  let uncaptured = 0;
  let text = reply;

  // ---- 1. SEARCH/REPLACE edits (fenced or bare), each under a path line ----
  const srSpans: { start: number; end: number; note: string }[] = [];
  {
    let m: RegExpExecArray | null;
    let prevEnd = -1;
    let prevPath: string | null = null;
    let insideFence = false;
    SR_RE.lastIndex = 0;
    while ((m = SR_RE.exec(reply)) !== null) {
      const before = reply.slice(0, m.index);
      let start = m.index;
      let path: string | null = null;
      let continuation = false;
      // Another block right after the previous one: same file, same fence.
      if (prevPath && prevEnd >= 0 && !reply.slice(prevEnd, m.index).trim()) {
        path = prevPath;
        start = prevEnd;
        continuation = true;
      } else {
        // Enclosing fence: "```lang [path]\n" optionally followed by a path line inside it.
        const fenceOpen = /```([^\n]*)\r?\n(?:[ \t]*([^\n<]+?)[ \t]*\r?\n)?\s*$/.exec(before);
        insideFence = Boolean(fenceOpen);
        start = fenceOpen ? fenceOpen.index : m.index;
        const labelZone = reply.slice(Math.max(0, start - 300), start);
        path =
          (fenceOpen && (pathFromInfo(fenceOpen[1]) || cleanPath(fenceOpen[2]))) ||
          pathFromLabel(fenceOpen && !fenceOpen[2] ? labelZone : before.slice(-300));
        // A bare path line directly above the block (or its fence) belongs to it: drop it from the text.
        if (path) {
          const lineAbove = /(?:^|\n)([^\n]*)\r?\n\s*$/.exec(reply.slice(0, start));
          if (lineAbove && cleanPath(lineAbove[1].trim().replace(/^[#*`\s]+|[*`:\s]+$/g, '')) === path)
            start = lineAbove.index + (lineAbove[0].startsWith('\n') ? 1 : 0);
        }
      }
      let end = m.index + m[0].length;
      const after = /^\s*```/.exec(reply.slice(end));
      if (insideFence && after) end += after[0].length;
      prevEnd = end;
      prevPath = path;
      if (!path) {
        uncaptured++;
        continue;
      }
      const search = m[1];
      const replace = m[2];
      if (!search.trim() && !opts.exists(path)) {
        calls.push({ name: 'write_file', arguments: { path, content: replace.endsWith('\n') ? replace : `${replace}\n` } });
      } else {
        calls.push({
          name: opts.pairMode ? 'propose_edit' : 'edit_file',
          arguments: { path, target: search, replacement: replace, ...(opts.pairMode ? { explanation: 'Edit from reply' } : {}) },
        });
      }
      planned.add(path);
      srSpans.push({ start, end, note: continuation ? '' : `_(edited \`${path}\`)_` });
    }
  }
  for (const s of srSpans.reverse()) text = text.slice(0, s.start) + s.note + text.slice(s.end);

  // ---- 2. Whole-file fenced blocks ----
  const fenceRe = /```([^\n`]*)\r?\n([\s\S]*?)\r?\n?```/g;
  const spans: { start: number; end: number; note: string }[] = [];
  const unlabelled: { start: number; end: number; lang: string; body: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = fenceRe.exec(text)) !== null) {
    const info = m[1].trim();
    const lang = (info.split(/\s+/)[0] || '').toLowerCase().replace(/[{}]/g, '');
    const body = m[2];
    if (!body.trim() || /<{5,9} ?SEARCH/.test(body)) continue;
    const labelZone = text.slice(Math.max(0, m.index - 300), m.index);
    const path = pathFromInfo(info) || pathFromLabel(labelZone) || pathFromFirstLine(body);
    if (path) {
      if (planned.has(path)) continue;
      planned.add(path);
      const content = body.endsWith('\n') ? body : `${body}\n`;
      const current = opts.read?.(path);
      if (current === content) {
        spans.push({ start: m.index, end: m.index + m[0].length, note: `_(same as \`${path}\`)_` });
        continue;
      }
      if (isExcerptOf(current, content)) continue; // leave the quoted excerpt in chat
      calls.push({ name: 'write_file', arguments: { path, content } });
      spans.push({ start: m.index, end: m.index + m[0].length, note: `_(saved to \`${path}\`, ${nonEmptyLines(body)} lines)_` });
      continue;
    }
    if (NEVER_UNLABELLED.has(lang) || !LANG_EXT[lang]) continue;
    if (nonEmptyLines(body) < UNLABELLED_MIN_LINES) continue;
    unlabelled.push({ start: m.index, end: m.index + m[0].length, lang, body });
  }

  // ---- 3. Large unlabelled programs: only on a build/change request ----
  if (unlabelled.length > 0) {
    // One program per language; several blocks of the same language are ambiguous.
    const byLang = new Map<string, typeof unlabelled>();
    for (const u of unlabelled) byLang.set(u.lang, [...(byLang.get(u.lang) || []), u]);
    const webTrio = ['html', 'css', 'js', 'javascript'];
    for (const [lang, blocks] of byLang) {
      if (!opts.intentCreate || blocks.length > 1) {
        uncaptured += blocks.length;
        continue;
      }
      const u = blocks[0];
      const ext = LANG_EXT[lang];
      // Web projects split into index.html / style.css / script.js
      const multiWeb = [...byLang.keys()].filter((l) => webTrio.includes(l)).length > 1;
      const base = multiWeb ? (ext === 'html' ? 'index.html' : ext === 'css' ? 'style.css' : `script.${ext}`) : nameFromPrompt(opts.userPrompt, lang);
      const earlier = opts.turnFiles?.get(ext);
      const path = earlier || uniqueName(base, taken);
      opts.turnFiles?.set(ext, path);
      planned.add(path);
      const current = opts.read?.(path);
      if (current === (u.body.endsWith('\n') ? u.body : `${u.body}\n`)) {
        spans.push({ start: u.start, end: u.end, note: `_(same as \`${path}\`)_` });
        continue;
      }
      if (isExcerptOf(current, u.body)) {
        planned.delete(path);
        continue;
      }
      calls.push({ name: 'write_file', arguments: { path, content: u.body.endsWith('\n') ? u.body : `${u.body}\n` } });
      spans.push({ start: u.start, end: u.end, note: `_(saved to \`${path}\`, ${nonEmptyLines(u.body)} lines)_` });
    }
  }
  spans.sort((a, b) => b.start - a.start);
  for (const s of spans) text = text.slice(0, s.start) + s.note + text.slice(s.end);

  return { calls, text: text.replace(/\n{3,}/g, '\n\n').trim(), uncaptured };
}

/** System prompt lines teaching the model the formats Otto saves for it. */
export const CODE_CAPTURE_GUIDE = `[WRITING FILES — EASY FORMATS]
- Calling \`write_file\` / \`edit_file\` is best. If a file is long, you may instead write it in your reply as a fenced block with the path after the language, and Otto saves it to disk for you:
\`\`\`python falling_sand.py
<complete file contents>
\`\`\`
- To change part of an existing file, write the path on its own line, then a SEARCH/REPLACE block (SEARCH must match the file exactly):
src/app.ts
<<<<<<< SEARCH
<exact existing lines>
=======
<new lines>
>>>>>>> REPLACE
- Only short examples the user asked to see belong in chat without a path.`;
