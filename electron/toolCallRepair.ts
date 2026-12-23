import type { AgentToolDef } from '../shared/types';

export interface ParsedToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolArgRepairResult {
  ok: boolean;
  args: Record<string, unknown>;
  repairs: string[];
  missingRequired: string[];
  hint?: string;
}

const PARAM_ALIASES: Record<string, string[]> = {
  path: ['file_path', 'filepath', 'filePath', 'filename', 'file', 'dir', 'directory', 'target_path'],
  target: ['old_string', 'oldString', 'old_text', 'oldText', 'search', 'find', 'original', 'before', 'snippet'],
  replacement: ['new_string', 'newString', 'new_text', 'newText', 'replace', 'replace_with', 'after', 'updated'],
  content: ['text', 'body', 'code', 'data', 'file_content', 'fileContent'],
  command: ['cmd', 'shell', 'script', 'bash', 'ps'],
  query: ['q', 'pattern', 'search', 'keyword', 'term'],
  startLine: ['start_line', 'from_line', 'line_start', 'start'],
  endLine: ['end_line', 'to_line', 'line_end', 'end'],
  macroId: ['macro_id', 'macro', 'name', 'id'],
};

/**
 * Escapes raw control characters (literal newlines / tabs) that small models frequently emit
 * INSIDE JSON string values (e.g. multi-line `content` for write_file), which strict JSON.parse
 * rejects. Characters outside of strings are left untouched.
 */
function escapeControlCharsInStrings(src: string): string {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) {
        esc = false;
        out += ch;
        continue;
      }
      if (ch === '\\') {
        esc = true;
        out += ch;
        continue;
      }
      if (ch === '"') {
        inStr = false;
        out += ch;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (code < 0x20) {
        if (ch === '\n') out += '\\n';
        else if (ch === '\r') out += '\\r';
        else if (ch === '\t') out += '\\t';
        else out += `\\u${code.toString(16).padStart(4, '0')}`;
        continue;
      }
      out += ch;
    } else {
      if (ch === '"') inStr = true;
      out += ch;
    }
  }
  return out;
}

/** Appends the quotes, brackets and braces a truncated or sloppy JSON value never closed. */
export function closeUnbalancedJson(raw: string): string {
  const stack: string[] = [];
  let inStr = false;
  let esc = false;
  for (const ch of raw) {
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if ((ch === '}' || ch === ']') && stack[stack.length - 1] === ch) stack.pop();
  }
  let out = raw;
  if (inStr) out += esc ? '\\"' : '"';
  return out + stack.reverse().join('');
}

export function tryParseLenientJson(raw: string): unknown | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // 1. Escape literal control chars inside string values (multi-line code in "content")
    const escaped = escapeControlCharsInStrings(trimmed);
    try {
      return JSON.parse(escaped);
    } catch {
      // 2. Additionally strip trailing commas before } or ]
      const cleaned = escaped.replace(/,\s*([}\]])/g, '$1');
      try {
        return JSON.parse(cleaned);
      } catch {
        // 3. Close whatever the model left open (a common slip at the end of a long write_file:
        //    the final "}" of the outer object is missing, so Ollama drops the whole call).
        const closed = closeUnbalancedJson(cleaned);
        if (closed === cleaned) return null;
        try {
          return JSON.parse(closed);
        } catch {
          return null;
        }
      }
    }
  }
}

function normalizeParsedToolObj(
  obj: unknown,
  allowedNames: Set<string>
): ParsedToolCall | null {
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;
  const fnObj =
    rec.function && typeof rec.function === 'object'
      ? (rec.function as Record<string, unknown>)
      : rec;
  const name = typeof fnObj.name === 'string' ? fnObj.name.trim() : '';
  if (!name || !allowedNames.has(name)) return null;

  let rawArgs = fnObj.arguments ?? fnObj.args ?? fnObj.parameters ?? {};
  if (typeof rawArgs === 'string') {
    const parsed = tryParseLenientJson(rawArgs);
    rawArgs = parsed && typeof parsed === 'object' ? parsed : {};
  }
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    rawArgs = {};
  }
  return { name, arguments: rawArgs as Record<string, unknown> };
}

/**
 * Resilient multi-format fallback tool-call extractor for small local Ollama models
 * that occasionally emit <tool_call> tags, fenced JSON blocks, or raw JSON objects
 * instead of native Ollama tool_calls.
 */
export function extractFallbackToolCallsRobust(
  text: string,
  allowedNames: Set<string>
): ParsedToolCall[] {
  if (!text || allowedNames.size === 0) return [];
  const results: ParsedToolCall[] = [];
  const seen = new Set<string>();

  const pushIfValid = (item: unknown) => {
    if (Array.isArray(item)) {
      for (const el of item) pushIfValid(el);
      return;
    }
    const norm = normalizeParsedToolObj(item, allowedNames);
    if (!norm) return;
    const key = `${norm.name}:${JSON.stringify(norm.arguments)}`;
    if (!seen.has(key)) {
      seen.add(key);
      results.push(norm);
    }
  };

  // 1. Explicit XML-like tags (<tool_call>, <function_call>, <invoke>)
  // The closing tag is optional: a reply cut off mid-call still holds a recoverable call.
  const tagRe = /<(?:tool_call|function_call|tool)>([\s\S]*?)(?:<\/(?:tool_call|function_call|tool)>|(?=<(?:tool_call|function_call|tool)>)|$)/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(text)) !== null) {
    const parsed = tryParseLenientJson(m[1]);
    if (parsed) pushIfValid(parsed);
  }
  if (results.length > 0) return results;

  // 2. Fenced JSON blocks that strictly represent a tool invocation
  const fenceRe = /```(?:json|tool_call)?\s*\r?\n([\s\S]*?)```/gi;
  while ((m = fenceRe.exec(text)) !== null) {
    const body = m[1].trim();
    if (!body.startsWith('{') && !body.startsWith('[')) continue;
    const parsed = tryParseLenientJson(body);
    if (parsed) pushIfValid(parsed);
  }
  if (results.length > 0) return results;

  // 3. Top-level inline JSON object containing "name" matching an allowed tool
  const inlineRe = /\{\s*"name"\s*:\s*"([a-zA-Z0-9_-]+)"[\s\S]*?\}/g;
  while ((m = inlineRe.exec(text)) !== null) {
    if (!allowedNames.has(m[1])) continue;
    // Try expanding to balanced braces from m.index
    let depth = 0;
    let inStr = false;
    let esc = false;
    let endIdx = -1;
    for (let i = m.index; i < text.length && i < m.index + 400_000; i++) {
      const ch = text[i];
      if (esc) {
        esc = false;
        continue;
      }
      if (ch === '\\' && inStr) {
        esc = true;
        continue;
      }
      if (ch === '"') {
        inStr = !inStr;
        continue;
      }
      if (!inStr) {
        if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            endIdx = i + 1;
            break;
          }
        }
      }
    }
    if (endIdx > m.index) {
      const parsed = tryParseLenientJson(text.slice(m.index, endIdx));
      if (parsed) pushIfValid(parsed);
    }
  }

  return results;
}

/**
 * Schema-guided argument normalizer & coercer.
 * Fixes common 4B-14B hallucinations (e.g. `file_path` -> `path`, `old_string` -> `target`,
 * `"12"` -> `12`, `"true"` -> `true`) before executing the tool, and produces a clear
 * actionable repair hint if required arguments are still missing.
 */
export function repairToolCallArguments(
  def: AgentToolDef,
  rawArgs: Record<string, unknown> | undefined
): ToolArgRepairResult {
  const props = def.parameters?.properties || {};
  const required = def.parameters?.required || [];
  const args: Record<string, unknown> = { ...(rawArgs || {}) };
  const repairs: string[] = [];

  // 1. Map aliased parameter names when canonical key is missing
  for (const canonical of Object.keys(props)) {
    if (args[canonical] !== undefined && args[canonical] !== '') continue;
    const aliases = PARAM_ALIASES[canonical] || [];
    for (const alias of aliases) {
      // Never steal a value that belongs to another real parameter of this tool
      // (e.g. `query` + `pattern`, or `macroId` + `name` both declared in the schema).
      if (Object.prototype.hasOwnProperty.call(props, alias)) continue;
      if (args[alias] !== undefined && args[alias] !== '') {
        args[canonical] = args[alias];
        delete args[alias];
        repairs.push(`alias ${alias}->${canonical}`);
        break;
      }
    }
  }

  // 2. Coerce primitive types safely to match schema
  for (const [key, propSchema] of Object.entries(props)) {
    const val = args[key];
    if (val === undefined || val === null) continue;

    // MCP servers commonly declare `integer` even though our static type union omits it
    const declaredType = propSchema.type as string;
    if ((declaredType === 'number' || declaredType === 'integer') && typeof val === 'string') {
      const trimmedNum = val.trim();
      // Number('') === 0 — never silently turn an empty string into line 0 / count 0
      const num = trimmedNum === '' ? Number.NaN : Number(trimmedNum);
      if (Number.isFinite(num)) {
        args[key] = num;
        repairs.push(`coerce ${key}:string->number`);
      }
    } else if (propSchema.type === 'boolean' && typeof val === 'string') {
      const lower = val.trim().toLowerCase();
      if (lower === 'true' || lower === '1' || lower === 'yes') {
        args[key] = true;
        repairs.push(`coerce ${key}:string->boolean`);
      } else if (lower === 'false' || lower === '0' || lower === 'no') {
        args[key] = false;
        repairs.push(`coerce ${key}:string->boolean`);
      }
    } else if (propSchema.type === 'array' && typeof val === 'string') {
      const parsed = tryParseLenientJson(val);
      if (Array.isArray(parsed)) {
        args[key] = parsed;
        repairs.push(`coerce ${key}:json->array`);
      } else if (val.includes(',')) {
        args[key] = val
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        repairs.push(`coerce ${key}:csv->array`);
      }
    } else if (propSchema.type === 'object' && typeof val === 'string') {
      const parsed = tryParseLenientJson(val);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        args[key] = parsed;
        repairs.push(`coerce ${key}:json->object`);
      }
    } else if (propSchema.type === 'string' && (typeof val === 'number' || typeof val === 'boolean')) {
      args[key] = String(val);
      repairs.push(`coerce ${key}->string`);
    }
  }

  // 3. Validate required fields
  const missingRequired = required.filter(
    (k) => args[k] === undefined || args[k] === null || (typeof args[k] === 'string' && args[k].trim() === '')
  );

  if (missingRequired.length > 0) {
    const sig = Object.entries(props)
      .map(([k, p]) => `${k}${required.includes(k) ? '*' : ''}:${p.type}`)
      .join(', ');
    return {
      ok: false,
      args,
      repairs,
      missingRequired,
      hint: `[TOOL ARG VALIDATION]: "${def.name}" is missing required argument(s): ${missingRequired.join(', ')}. Expected schema: ${def.name}(${sig}). Retry with exact parameter names.`,
    };
  }

  return { ok: true, args, repairs, missingRequired: [] };
}

/**
 * When edit_file cannot find `target`: shows the block of the file that looks most like it, whole, and
 * where the two part ways, so the model can correct its snippet without reading the file again.
 */
export function buildEditMissRecoveryHint(source: string, target: string): string {
  const srcLines = source.replace(/\r\n/g, '\n').split('\n');
  const wanted = target.replace(/\r\n/g, '\n').split('\n');
  while (wanted.length > 0 && !wanted[0].trim()) wanted.shift();
  while (wanted.length > 0 && !wanted[wanted.length - 1].trim()) wanted.pop();
  if (wanted.length === 0) return '';

  const tokens = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? []);
  const src = srcLines.map((l) => ({ text: l.trim(), tokens: tokens(l) }));
  const want = wanted.slice(0, MAX_HINT_LINES).map((l) => ({ text: l.trim(), tokens: tokens(l) }));
  if (want.every((w) => w.tokens.size === 0)) return '';

  /** 1 for the same line, less the fewer words two lines share. */
  const likeness = (a: { text: string; tokens: Set<string> }, b: { text: string; tokens: Set<string> }) => {
    if (a.text === b.text) return a.tokens.size > 0 ? 1 : 0.1;
    if (a.tokens.size === 0 || b.tokens.size === 0) return 0;
    let same = 0;
    for (const t of a.tokens) if (b.tokens.has(t)) same++;
    return (same / Math.sqrt(a.tokens.size * b.tokens.size)) * 0.9;
  };
  // In a huge file, line up only the first lines of the snippet.
  const lines = want.slice(0, Math.max(3, Math.floor(2_000_000 / Math.max(1, src.length))));
  let at = -1;
  let best = 0;
  for (let i = 0; i < src.length; i++) {
    let score = 0;
    for (let k = 0; k < lines.length && i + k < src.length; k++) score += likeness(lines[k], src[i + k]);
    if (score > best) {
      best = score;
      at = i;
    }
  }
  if (at < 0 || best / lines.length < 0.25) {
    return `Nothing in the file looks like your target. It has ${srcLines.length} lines: call read_file and copy the lines you want to change.`;
  }

  const from = Math.max(0, at - 1);
  const to = Math.min(srcLines.length, at + want.length + 2);
  const excerpt = srcLines.slice(from, to).map((ln, k) => `${from + k + 1}: ${ln}`).join('\n');
  const off = want.findIndex((w, k) => w.text !== (src[at + k]?.text ?? ''));
  const where =
    off >= 0
      ? `\nThe first line that differs:\n  yours: ${wanted[off].trim().slice(0, 200)}\n  file:  ${(srcLines[at + off] ?? '').trim().slice(0, 200)}`
      : '';
  return `Closest lines in file (L${from + 1}-L${to}), as they are now:\n${excerpt}${where}\nCall edit_file again with these lines as the target, without the line numbers. You do not need to read the file first.`;
}

/** Longest snippet shown in full after a failed edit. */
const MAX_HINT_LINES = 40;

/** A tool's parameter names, for salvaging a call that is not JSON at all. */
export interface SalvageToolSpec {
  name: string;
  params: string[];
  required: string[];
}

function decodeJsonEscapes(s: string): string {
  return s.replace(/\\(u[0-9a-fA-F]{4}|["\\/bfnrt])/g, (_m, e: string) => {
    if (e[0] === 'u') return String.fromCharCode(parseInt(e.slice(1), 16));
    return ({ '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' } as Record<string, string>)[e];
  });
}

/** True if what follows a closing quote ends the value: `}`, `,"key"`, `</…>` or the end. */
function endsValue(text: string, i: number): boolean {
  const rest = text.slice(i, i + 40).trimStart();
  return rest === '' || rest.startsWith('}') || rest.startsWith('</') || /^,\s*"[\w-]+"\s*:/.test(rest) || /^,\s*$/.test(rest);
}

/** Pulls one string argument out of a broken call: "key": "…" or "key": """…""" (Python style). */
function salvageStringArg(text: string, key: string): string | undefined {
  const keyRe = new RegExp(`"${key}"\\s*:\\s*`, 'g');
  const m = keyRe.exec(text);
  if (!m) return undefined;
  let i = m.index + m[0].length;
  if (text.startsWith('"""', i)) {
    i += 3;
    let end = -1;
    for (let j = text.indexOf('"""', i); j >= 0; j = text.indexOf('"""', j + 1)) {
      if (endsValue(text, j + 3)) {
        end = j;
        break;
      }
    }
    if (end < 0) return undefined;
    // Raw text, but models often switch to escaped "\n" part-way: decode lines that are clearly escaped.
    return text
      .slice(i, end)
      .replace(/^\r?\n/, '')
      .split('\n')
      .map((ln) => ((ln.match(/\\n/g) || []).length >= 2 ? decodeJsonEscapes(ln) : ln.replace(/\\"/g, '"')))
      .join('\n');
  }
  if (text[i] !== '"') {
    const lit = /^(-?\d+(?:\.\d+)?|true|false|null)/.exec(text.slice(i));
    return lit ? lit[1] : undefined;
  }
  i += 1;
  let raw = '';
  for (let j = i; j < text.length; j++) {
    const ch = text[j];
    if (ch === '\\') {
      raw += ch + (text[j + 1] ?? '');
      j++;
      continue;
    }
    if (ch === '"' && endsValue(text, j + 1)) return decodeJsonEscapes(raw);
    raw += ch === '"' ? '\\"' : ch;
  }
  return undefined;
}

/**
 * Last-resort recovery for a tool call that is not valid JSON in any repairable way (Python triple
 * quotes, stray XML closers, half-escaped content): find the tool by name, then each of its known
 * parameters by key. Only returns calls whose required parameters were all found.
 */
export function salvageToolCalls(text: string, specs: SalvageToolSpec[]): ParsedToolCall[] {
  const out: ParsedToolCall[] = [];
  const blocks = text.split(/<tool_call>/i).slice(1);
  for (const block of blocks.length ? blocks : [text]) {
    const name = /"name"\s*:\s*"([\w-]+)"/.exec(block)?.[1];
    const spec = specs.find((s) => s.name === name);
    if (!spec) continue;
    const args: Record<string, unknown> = {};
    for (const p of spec.params) {
      const v = salvageStringArg(block, p);
      if (v !== undefined) args[p] = v;
    }
    if (spec.required.every((r) => args[r] !== undefined)) out.push({ name: spec.name, arguments: args });
  }
  return out;
}
