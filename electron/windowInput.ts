import { execFile } from 'node:child_process';
import os from 'node:os';
import { buildPowerShellArgs } from './shellManager';
import { psHost } from './psHost';
import { PROC_TYPES } from './winTypes';
import { findNativeHelper, runNativeInput } from './nativeHelper';
import type { ControlRef, WindowControl } from './windowControls';

/**
 * Sends mouse and keyboard input to one program's window (Windows only). Real input: the window is
 * brought to the front for the moment it takes, then the user's cursor and active window are put
 * back; it waits for a pause in the user's own typing first, and stops at once if focus moves away or another program covers the spot, and says so. Toolkits like Tk only react to real input. If the
 * window can't be brought forward, messages are posted to it directly instead (works for SDL/pygame).
 * Coordinates are pixels in the screenshot check_process returns (whole window, title bar
 * included, scaled down to at most 1024 px), so the model can point at what it sees.
 */

export type InputAction =
  | { t: 'click'; x: number; y: number; right?: boolean; double?: boolean; on?: undefined }
  /** A click on a control of the window, found when the step runs. */
  | { t: 'click'; on: ControlRef; right?: boolean; double?: boolean }
  | { t: 'drag'; x: number; y: number; x2: number; y2: number; right?: boolean }
  /** `mods`: 1 ctrl, 2 shift, 4 alt, added together. */
  | { t: 'key'; vk: number; name: string; mods?: number }
  /** In wheel notches: dy > 0 is down, dx > 0 is right. Without x/y: the middle of the window. */
  | { t: 'scroll'; x?: number; y?: number; dx: number; dy: number; on?: ControlRef }
  | { t: 'text'; text: string }
  /** Replaces everything in a text box. */
  | { t: 'fill'; text: string; x?: number; y?: number; on?: ControlRef }
  | { t: 'wait'; ms: number };

const NAMED_KEYS: Record<string, number> = {
  enter: 0x0d, return: 0x0d, esc: 0x1b, escape: 0x1b, space: 0x20, tab: 0x09, backspace: 0x08,
  delete: 0x2e, del: 0x2e, left: 0x25, up: 0x26, right: 0x27, down: 0x28, home: 0x24, end: 0x23,
  pageup: 0x21, pagedown: 0x22, insert: 0x2d, shift: 0x10, ctrl: 0x11, control: 0x11, alt: 0x12,
  plus: 0xbb, equals: 0xbb, '=': 0xbb, minus: 0xbd, '-': 0xbd, comma: 0xbc, ',': 0xbc, period: 0xbe, '.': 0xbe, slash: 0xbf, '/': 0xbf,
};
const MODIFIERS: Record<string, number> = { ctrl: 1, control: 1, shift: 2, alt: 4 };
const MAX_STEPS = 40;

export function keyToVk(name: string): number | null {
  // Accept pygame/Tk spellings too: "K_1", "pygame.K_SPACE", "Key.enter", "<Return>".
  let k = name.trim().toLowerCase().replace(/^(pygame\.)?k_/, '').replace(/^key\./, '').replace(/^<(.+)>$/, '$1');
  if (!k) return null;
  if (k === 'return') k = 'enter';
  // "ArrowLeft", "left arrow", "page_down"
  k = k.replace(/^arrow[\s_]?(?=\w)|[\s_]?arrow$/, '').replace(/^page[\s_]+/, 'page');
  // A character code, e.g. 49 for "1" (what pygame's K_1 equals) or 32 for space.
  if (/^\d{2,3}$/.test(k)) {
    const code = Number(k);
    if (code === 32) return 0x20;
    if (code > 32 && code <= 126) return keyToVk(String.fromCharCode(code).toLowerCase()) ?? null;
    return null;
  }
  if (k in NAMED_KEYS) return NAMED_KEYS[k];
  if (/^f([1-9]|1[0-2])$/.test(k)) return 0x6f + Number(k.slice(1));
  if (/^[a-z0-9]$/.test(k)) return k.toUpperCase().charCodeAt(0);
  return null;
}

/** "ctrl+s", "Ctrl-Shift-Z", "ctrl s": a key with modifiers held, or why it can't be sent. */
export function parseKeyCombo(raw: string): { vk: number; name: string; mods: number } | { problem: string } | null {
  const parts = raw.trim().toLowerCase().replace(/[<>]/g, '').split(/\s*[+\s]\s*|-(?=.)/).filter(Boolean);
  // "ctrl++" is ctrl and the plus key.
  if (/[+\s-]\+$/.test(raw.trim())) parts.push('plus');
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1];
  const held = parts.slice(0, -1);
  if (parts.some((p) => ['win', 'windows', 'cmd', 'meta', 'super'].includes(p)))
    return { problem: 'the Windows key controls the PC, not this program' };
  if (!held.every((p) => p in MODIFIERS)) return null;
  const vk = keyToVk(last);
  if (vk === null || last in MODIFIERS) return null;
  const mods = held.reduce((m, p) => m | MODIFIERS[p], 0);
  if ((mods & 4 && vk === NAMED_KEYS.tab) || (mods & 5 && vk === NAMED_KEYS.esc))
    return { problem: 'this combination switches to other programs' };
  return { vk, mods, name: [...held, last].join('+') };
}

/** "#4", "4" after a click, "button Save", "\"Save\"": a control rather than a position. */
function parseControlRef(raw: string): ControlRef | null {
  const s = raw.trim().replace(/^(?:on|the|at)\s+/i, '');
  const numbered = /^(?:control\s*)?#\s*(\d{1,3})$/i.exec(s) || /^(\d{1,2})$/.exec(s);
  if (numbered) return { number: Number(numbered[1]), name: '' };
  const quoted = /^(?:[a-z ]+ )?["'\u201c](.+)["'\u201d]$/i.exec(s);
  const name = (quoted ? quoted[1] : s).trim();
  return /[^\d\s,.:;()-]/.test(name) && name.length <= 80 ? { name } : null;
}

const describeRef = (r: ControlRef): string => (r.number ? `#${r.number}${r.name ? ` (${r.name})` : ''}` : `"${r.name}"`);

/** `fill #1 new text`, `fill "Your name" new text`, `fill 100 70 new text`, or {type:"fill", target, text}. */
function parseFill(rest: string, a: Record<string, unknown>): InputAction | null {
  const m = /^(#\s*\d{1,3}|["\u201c][^"\u201d]+["\u201d]|'[^']+'|(\d+)[\s,]+(\d+))(?:\s*[:=]\s*|\s+(?:with\s+)?|$)([\s\S]*)$/i.exec(rest);
  if (m) {
    const text = m[4].slice(0, 2000);
    if (m[2]) return { t: 'fill', x: Number(m[2]), y: Number(m[3]), text };
    const on = parseControlRef(m[1]);
    return on && { t: 'fill', on, text };
  }
  if (a.text === undefined && a.value === undefined) return null;
  const text = String(a.text ?? a.value ?? '').slice(0, 2000);
  if (isNum(a.x) && isNum(a.y)) return { t: 'fill', x: num(a.x), y: num(a.y), text };
  const target = a.target ?? a.control ?? a.element ?? a.name;
  const on = parseControlRef(typeof target === 'number' ? `#${target}` : String(target ?? ''));
  return on && { t: 'fill', on, text };
}

const BOX = '(?:the\\s+)?(?:(?:text\\s*box|box|field|control|input)\\s*)?(#\\s*\\d{1,3})';
const TYPE_INTO = new RegExp(`^(?:text\\s+)?(?:(?:in|into)\\s+${BOX}(?:\\s*[:=]\\s*|\\s+)|${BOX}\\s*[:=]\\s*)([\\s\\S]+)$`, 'i');
const TYPE_IN_NAMED = /^(?:text\s+)?(?:in|into)\s+(["\u201c][^"\u201d]+["\u201d])\s*[:=]\s*([\s\S]+)$/i;
const TEXT_THEN_BOX = new RegExp(`^([\\s\\S]+?)\\s+(?:in|into)\\s+${BOX}$`, 'i');
const QUOTED_THEN_NAMED = /^(["\u201c][^"\u201d]*["\u201d])\s+(?:in|into)\s+(["\u201c][^"\u201d]+["\u201d])$/i;

/**
 * "type text in #1: Ada", "type Ada in #1", "type into #1: Ada": models say where to type although only
 * `fill` has a target. Typed as plain text, the words "text in #1:" ended up in the form.
 */
function parseTypeInto(rest: string): InputAction | null {
  const s = rest.trim();
  let m = TYPE_INTO.exec(s);
  let target = m?.[1] ?? m?.[2];
  let text = m?.[3];
  if (!m && (m = TYPE_IN_NAMED.exec(s))) [, target, text] = m;
  else if (!m && (m = TEXT_THEN_BOX.exec(s) ?? QUOTED_THEN_NAMED.exec(s))) [, text, target] = m;
  const on = target && text ? parseControlRef(target) : null;
  // Here quotes only mark where the text starts and ends.
  return on && { t: 'fill', on, text: text!.replace(/^(?:"([^"]*)"|'([^']*)'|\u201c([^\u201d]*)\u201d)$/, '$1$2$3').slice(0, 2000) };
}

/** Clicking one of these gives it the keyboard, and it throws typed text away. */
const TAKES_NO_TEXT = new Set(['checkbox', 'radio button']);

/** Typing right after clicking a checkbox: the text would be lost and the steps after it save the old value. */
export function textGoesNowhere(actions: InputAction[], shown: WindowControl[]): string | null {
  let at: ControlRef | null = null;
  for (const a of actions) {
    if (a.t === 'wait') continue;
    if (a.t === 'text' && at && a.text.trim()) {
      const boxes = shown.map((c, i) => ({ c, n: i + 1 })).filter(({ c }) => c.role === 'text box' || c.role === 'number box');
      const say = (b: (typeof boxes)[number]) => `#${b.n}${b.c.name ? ` "${b.c.name}"` : ''}${b.c.value ? ` (now "${b.c.value.slice(0, 40)}")` : ''}`;
      return (
        `"${describeAction(a)}" comes right after clicking the ${at.role} ${describeRef(at)}, which takes no text. ` +
        (boxes.length
          ? `Name the text box: "fill #${boxes[0].n} ${a.text.slice(0, 30)}" replaces what is in it. Text boxes: ${boxes.slice(0, 8).map(say).join(', ')}`
          : 'Click the place for the text first')
      );
    }
    at = null;
    if (a.t !== 'click' || !a.on) continue;
    const { on } = a;
    const role = on.role ?? shown.find((c) => c.name.toLowerCase() === on.name.toLowerCase())?.role ?? '';
    if (TAKES_NO_TEXT.has(role)) at = { ...on, role };
  }
  return null;
}

/** Fills in what each "#number" stands for in the list the model was shown. */
export function resolveNumbers(actions: InputAction[], shown: WindowControl[]): { problem: string } | null {
  for (const a of actions) {
    if (!('on' in a) || !a.on?.number) continue;
    const c = shown[a.on.number - 1];
    if (!c || c.role === 'page text') {
      return {
        problem: shown.length
          ? `there is no #${a.on.number} in the last list of controls (it went up to #${shown.filter((s) => s.role !== 'page text').length})`
          : 'this program has no list of controls: use coordinates from the screenshot, e.g. "click 400 300"',
      };
    }
    a.on = { number: a.on.number, id: c.id, role: c.role, name: c.name };
  }
  return null;
}

/** One step written the way the model writes it, for telling it what was and was not sent. */
export function describeAction(a: InputAction): string {
  switch (a.t) {
    case 'click':
      return `${a.right ? 'right' : a.double ? 'double' : ''}click ${a.on ? describeRef(a.on) : `${a.x} ${a.y}`}`;
    case 'drag':
      return `${a.right ? 'right' : ''}drag ${a.x} ${a.y} ${a.x2} ${a.y2}`;
    case 'key':
      return `key ${a.name}`;
    case 'scroll': {
      const at = a.on ? `${describeRef(a.on)} ` : a.x === undefined ? '' : `${a.x} ${a.y} `;
      return `scroll ${at}${a.dy ? `${a.dy > 0 ? 'down' : 'up'} ${Math.abs(a.dy)}` : `${a.dx > 0 ? 'right' : 'left'} ${Math.abs(a.dx)}`}`;
    }
    case 'fill':
      return `fill ${a.on ? describeRef(a.on) : `${a.x} ${a.y}`} ${a.text.length > 30 ? `${a.text.slice(0, 27)}...` : a.text}`;
    case 'text':
      return `type ${a.text.length > 30 ? `${a.text.slice(0, 27)}...` : a.text}`;
    default:
      return `wait ${a.ms}`;
  }
}

/** Models write scrolling in wheel notches or in pixels; anything from 30 up must be pixels. */
const notches = (v: number): number => {
  const n = Math.abs(v) >= 30 ? Math.sign(v) * Math.max(1, Math.round(Math.abs(v) / 100)) : Math.round(v);
  return Math.max(-50, Math.min(50, n));
};

/** "scroll 400 300 down 3", "scroll down", {type:"scroll", x, y, direction, amount} or {scroll_y: 300}. */
function parseScroll(type: string, rest: string, a: Record<string, unknown>): InputAction | null {
  // "scroll #5 down 3" scrolls the list that is control 5.
  const ref = /#\s*(\d{1,3})\b/.exec(rest);
  if (ref) rest = rest.replace(ref[0], ' ').trim();
  const words = `${type.replace(/^scroll_?/, '')} ${rest} ${String(a.direction ?? a.scroll_direction ?? '')}`;
  const dir = /\b(up|down|left|right)\b/i.exec(words)?.[1].toLowerCase();
  const nums = (rest.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
  let x = isNum(a.x) ? num(a.x) : undefined;
  let y = isNum(a.y) ? num(a.y) : undefined;
  let amount = Number(a.amount ?? a.scroll_amount ?? a.clicks ?? a.pixels ?? NaN);
  if (rest) {
    // Two numbers are a position, a third (or a lone one) is how far.
    [x, y] = nums.length >= 2 ? [Math.round(nums[0]), Math.round(nums[1])] : [undefined, undefined];
    amount = nums.length === 1 ? nums[0] : (nums[2] ?? NaN);
  }
  if (x === undefined || y === undefined) x = y = undefined;
  let dx = notches(Number(a.scroll_x ?? a.dx ?? 0) || 0);
  let dy = notches(Number(a.scroll_y ?? a.dy ?? 0) || 0);
  if (dir) {
    const n = Math.max(1, Math.abs(notches(Number.isFinite(amount) ? amount : 3)));
    [dx, dy] = dir === 'up' ? [0, -n] : dir === 'down' ? [0, n] : dir === 'left' ? [-n, 0] : [n, 0];
  } else if (Number.isFinite(amount)) dy = notches(amount);
  if (!dx && !dy) return null;
  return { t: 'scroll', ...(ref ? { on: { number: Number(ref[1]), name: '' } } : x === undefined ? {} : { x, y }), dx, dy };
}

const num = (v: unknown): number => Math.round(Number(v));
const isNum = (v: unknown): boolean => v !== null && v !== '' && Number.isFinite(Number(v));

/**
 * Accepts what models actually send: strings like "click 400 300", "rightclick 10 20",
 * "drag 100 200 300 200", "scroll 400 300 down 3", "key 2", "key ctrl+s", "type hello", "wait 500", or objects
 * {type:"click", x, y, button:"right"} / {type:"drag", x, y, x2, y2} / {type:"key", key:"2"} /
 * {type:"type", text} / {type:"wait", ms}. Returns the actions plus a note for each one skipped.
 */
export function parseInputActions(raw: unknown): { actions: InputAction[]; problems: string[] } {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/\r?\n|;/) : raw ? [raw] : [];
  const actions: InputAction[] = [];
  const problems: string[] = [];
  // Models also write drags as steps: "click A B", "drag C D" (or mousedown/move/mouseup), "release".
  let down: { x: number; y: number; right: boolean } | null = null;
  if (list.length > MAX_STEPS) problems.push(`only the first ${MAX_STEPS} of ${list.length} steps were read; send the rest in another call`);
  for (const item of list.slice(0, MAX_STEPS)) {
    let type = '';
    let words = '';
    let a: Record<string, unknown> = {};
    if (typeof item === 'string') {
      const s = item.trim();
      if (!s) continue;
      const m = /^(\w+)\s*(.*)$/.exec(s);
      type = (m?.[1] || '').toLowerCase();
      const rest = m?.[2] ?? '';
      words = rest;
      const nums = rest.split(/[\s,]+/).filter(Boolean);
      if (type === 'type' || type === 'text') a = { text: rest };
      else if (['key', 'press', 'hotkey', 'keypress'].includes(type)) a = { key: rest };
      else a = { x: nums[0], y: nums[1], x2: nums[2], y2: nums[3], ms: nums[0] };
    } else if (item && typeof item === 'object') {
      a = item as Record<string, unknown>;
      type = String(a.type ?? a.action ?? '').toLowerCase();
      if (!a.x && Array.isArray(a.from)) [a.x, a.y] = a.from as unknown[];
      if (!a.x2 && Array.isArray(a.to)) [a.x2, a.y2] = a.to as unknown[];
    }
    const right = type.startsWith('right') || String(a.button ?? '').toLowerCase() === 'right';
    // "leftdown"/"leftup"/"left_click", "mouse_down", "lbuttondown": the same as down/up/click.
    const base = type
      .replace(/^right_?/, '')
      .replace(/^double_?/, '')
      .replace(/^(left_?|l_?)(?=down|up|click|button)/, '')
      .replace(/_/g, '')
      .replace(/^button(down|up)$/, '$1');
    if (base === 'fill' || base === 'settext') {
      const f = parseFill(words, a);
      if (f) actions.push(f);
      else problems.push(`"${JSON.stringify(item)}": say which text box: "fill #3 new text"`);
    } else if (base.startsWith('scroll')) {
      const s = parseScroll(type, words, a);
      if (s) actions.push(s);
      else problems.push(`"${JSON.stringify(item)}": say how to scroll: "scroll X Y down 3"`);
    } else if (base === 'click') {
      if (isNum(a.x) && isNum(a.y)) actions.push({ t: 'click', x: num(a.x), y: num(a.y), right, double: type.startsWith('double') });
      else {
        const target = a.target ?? a.control ?? a.element ?? a.name;
        const on = parseControlRef(typeof item === 'string' ? words : typeof target === 'number' ? `#${target}` : String(target ?? ''));
        if (on) actions.push({ t: 'click', on, right, double: type.startsWith('double') });
        else problems.push(`"${JSON.stringify(item)}": click needs x and y, or a control: "click #3"`);
      }
    } else if (base === 'drag' && [a.x, a.y, a.x2, a.y2].every(isNum)) {
      actions.push({ t: 'drag', x: num(a.x), y: num(a.y), x2: num(a.x2), y2: num(a.y2), right });
    } else if ((base === 'mousedown' || base === 'down') && isNum(a.x) && isNum(a.y)) {
      down = { x: num(a.x), y: num(a.y), right };
    } else if (['drag', 'move', 'mousemove', 'moveto', 'hover', 'mouseup', 'up', 'release'].includes(base) && isNum(a.x) && isNum(a.y)) {
      // A drag to here from the mouse-down, or from the click just before ("click 750 300", "drag 300 500").
      const prev = actions[actions.length - 1];
      const from = down ?? (prev && prev.t === 'click' && !prev.on && !prev.double ? { x: prev.x, y: prev.y, right: prev.right } : null);
      if (from) {
        if (!down) actions.pop();
        actions.push({ t: 'drag', x: from.x, y: from.y, x2: num(a.x), y2: num(a.y), right: from.right });
        down = null;
      } else if (base === 'drag') {
        problems.push(`"${JSON.stringify(item)}": drag needs a start and an end: "drag X1 Y1 X2 Y2"`);
      }
    } else if (['mouseup', 'up', 'release', 'mousedown', 'down'].includes(base)) {
      // A bare release ends the drag above; nothing to send.
    } else if (['key', 'press', 'hotkey', 'keypress'].includes(base)) {
      // "left*20" presses the key 20 times in a row (moving a ship across a game in one call).
      const keys = a.key ?? a.keys ?? a.text ?? '';
      const raw = (Array.isArray(keys) ? keys.join('+') : String(keys)).trim();
      const rep = /^(.+?)\s*[*x]\s*(\d{1,3})$/i.exec(raw);
      const combo = (rep && parseKeyCombo(rep[1])) || parseKeyCombo(raw);
      const name = rep && (parseKeyCombo(rep[1]) || keyToVk(rep[1].trim()) !== null) ? rep[1].trim() : raw;
      const times = rep && name !== raw ? Math.min(60, Math.max(1, Number(rep[2]))) : 1;
      const vk = keyToVk(name);
      if (combo && 'problem' in combo) problems.push(`"${JSON.stringify(item)}": not sent, ${combo.problem}`);
      else if (combo) for (let i = 0; i < times; i++) actions.push({ t: 'key', ...combo });
      else if (vk !== null) for (let i = 0; i < times; i++) actions.push({ t: 'key', vk, name });
      // "+", "?", "*": typed as text, which needs no guess about the keyboard layout.
      else if (/^[^\sa-z0-9]$/i.test(name)) for (let i = 0; i < times; i++) actions.push({ t: 'text', text: name });
      else problems.push(`"${JSON.stringify(item)}": unknown key "${name}"`);
    } else if (base === 'type' || base === 'text' || base === 'typetext') {
      const text = String(a.text ?? (typeof item === 'string' ? words : a.value) ?? '');
      const into = typeof item === 'string' ? parseTypeInto(words) : (a.target ?? a.control ?? a.element) !== undefined ? parseFill('', { ...a, text }) : null;
      if (into) actions.push(into);
      else if (text) {
        if (typeof item !== 'string' && isNum(a.x) && isNum(a.y)) actions.push({ t: 'click', x: num(a.x), y: num(a.y), right: false, double: false });
        actions.push({ t: 'text', text: text.slice(0, 500) });
      }
    } else if (base === 'wait' || base === 'sleep') {
      const v = num(a.ms ?? a.x ?? 500) || 500;
      // "wait 1" / "wait 2" mean seconds: nobody waits 1 ms on purpose.
      actions.push({ t: 'wait', ms: Math.min(5000, Math.max(0, v < 20 ? v * 1000 : v)) });
    } else {
      problems.push(`"${JSON.stringify(item)}": unknown action (use click, rightclick, doubleclick, drag, scroll, key, type, fill, wait)`);
    }
  }
  return { actions, problems };
}

const IN_TYPES = `if (-not ('OttoIn' -as [type])) { Add-Type @"
using System; using System.Runtime.InteropServices; using System.Threading;
public static class OttoIn {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public int data; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public MOUSEINPUT mi; [FieldOffset(8)] public KEYBDINPUT ki; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr h, ref POINT p);
  [DllImport("user32.dll")] public static extern IntPtr ChildWindowFromPointEx(IntPtr h, POINT p, uint f);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint c, uint t);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [StructLayout(LayoutKind.Sequential)] struct LAST { public uint size, time; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LAST l);
  // Wait for a pause in the person's own typing and mouse use (up to 10 s) before taking the front.
  public static void WaitForPause() {
    LAST l = new LAST(); l.size = 8;
    for (int i = 0; i < 100 && GetLastInputInfo(ref l) && unchecked((uint)Environment.TickCount - l.time) < 800; i++) Thread.Sleep(100);
  }
  public static System.Collections.Generic.HashSet<int> Pids;
  public static bool Ours(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return Pids.Contains((int)p); }
  public static bool OursAt(int x, int y) { POINT p; p.X = x; p.Y = y; IntPtr h = WindowFromPoint(p); return h != IntPtr.Zero && Ours(h); }
  [DllImport("user32.dll")] public static extern uint SendInput(uint n, INPUT[] i, int size);
  public static IntPtr Lp(int x, int y) { return (IntPtr)(((y & 0xFFFF) << 16) | (x & 0xFFFF)); }
  public static IntPtr Target(IntPtr top, int sx, int sy, out int cx, out int cy) {
    IntPtr h = top;
    for (int i = 0; i < 12; i++) {
      POINT p; p.X = sx; p.Y = sy; ScreenToClient(h, ref p);
      IntPtr c = ChildWindowFromPointEx(h, p, 1 | 4);
      if (c == IntPtr.Zero || c == h) { cx = p.X; cy = p.Y; return h; }
      h = c;
    }
    POINT q; q.X = sx; q.Y = sy; ScreenToClient(h, ref q); cx = q.X; cy = q.Y; return h;
  }
  static void Send(INPUT i) { SendInput(1, new INPUT[] { i }, Marshal.SizeOf(typeof(INPUT))); }
  public static void Mouse(uint flags) { Wheel(flags, 0); }
  public static void Wheel(uint flags, int data) { INPUT i = new INPUT(); i.type = 0; i.mi.flags = flags; i.mi.data = data; Send(i); }
  // Arrows, Home/End, PageUp/Down, Insert, Delete: without the extended flag they are number pad keys.
  public static bool Ext(int vk) { return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E; }
  public static void Key(ushort vk, bool up) { INPUT i = new INPUT(); i.type = 1; i.ki.vk = vk; i.ki.scan = (ushort)MapVirtualKey(vk, 0); i.ki.flags = (up ? 2u : 0u) | (Ext(vk) ? 1u : 0u); Send(i); }
  public static void Char(char ch) {
    INPUT d = new INPUT(); d.type = 1; d.ki.scan = ch; d.ki.flags = 4; Send(d);
    INPUT u = new INPUT(); u.type = 1; u.ki.scan = ch; u.ki.flags = 4 | 2; Send(u);
  }
  // Bring a window to the front even from a background process (a lone Alt tap unlocks SetForegroundWindow).
  public static bool Front(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    if (GetForegroundWindow() == h) return true;
    Key(0x12, false); Key(0x12, true);
    SetForegroundWindow(h);
    for (int i = 0; i < 20 && GetForegroundWindow() != h; i++) Thread.Sleep(25);
    return GetForegroundWindow() == h;
  }
  public static bool Owns(IntPtr top) { IntPtr f = GetForegroundWindow(); return f == top || GetAncestor(f, 3) == top; }
}
"@
}`;

const IN_BODY = `$acts = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:OTTO_INPUT_B64)) | ConvertFrom-Json
$top = [OttoProc]::PickWin([int]$env:OTTO_INPUT_PID, [long]$env:OTTO_INPUT_HWND)
if ($top -eq [IntPtr]::Zero) { Write-Output "NOWINDOW"; return }
[OttoIn]::Pids = [OttoProc]::Tree([int]$env:OTTO_INPUT_PID)
$oldDpi = [OttoProc]::MatchDpi($top)
function SX($x) { return $r.L + [int]($x / $scale) }
function SY($y) { return $r.T + [int]($y / $scale) }
if ($env:OTTO_INPUT_MODE -ne 'post') { [OttoIn]::WaitForPause() }
$prevWin = [OttoIn]::GetForegroundWindow()
$prevPos = New-Object OttoIn+POINT; [void][OttoIn]::GetCursorPos([ref]$prevPos)
$real = $env:OTTO_INPUT_MODE -ne 'post' -and [OttoIn]::Front($top)
$r = New-Object OttoIn+RECT; [void][OttoIn]::GetWindowRect($top, [ref]$r)
$w = $r.R - $r.L; $hh = $r.B - $r.T
$scale = [Math]::Min(1.0, 1024.0 / [Math]::Max($w, $hh))
$mode = if ($real) { 'real' } else { 'post' }
function Post($h, $m, $wp, $lp) { [void][OttoIn]::PostMessage($h, [uint32]$m, [IntPtr]$wp, $lp) }
function Pt($x, $y) { $cx = 0; $cy = 0; $h = [OttoIn]::Target($top, (SX $x), (SY $y), [ref]$cx, [ref]$cy); return @($h, $cx, $cy) }
function KeyTarget() { $t = Pt ($w * $scale / 2) ($hh * $scale / 2); return $t[0] }
function Lost() { return $real -and -not [OttoIn]::Owns($top) }
# Why this step can't be carried out, or ''.
function Blocked($a) {
  if (-not [OttoIn]::IsWindow($top)) { return 'the window closed' }
  for ($i = 0; $i -lt 12 -and (Lost); $i++) { Start-Sleep -Milliseconds 25 }
  if (Lost) {
    if ([OttoIn]::Ours([OttoIn]::GetForegroundWindow())) { return 'the program opened another window, which now has the focus' }
    return 'the window lost focus (someone else is using the PC)'
  }
  if ($a.t -eq 'key' -and $a.mods -and -not $real) { return 'key combinations only work with the window in front, and Windows did not allow that' }
  if ('click', 'drag', 'scroll' -notcontains $a.t) { return '' }
  $n = New-Object OttoIn+RECT; [void][OttoIn]::GetWindowRect($top, [ref]$n)
  if (($n.R - $n.L) -ne $w -or ($n.B - $n.T) -ne $hh) { return 'the window changed size, so positions from the last screenshot no longer fit' }
  $script:r = $n
  if ($real -and -not [OttoIn]::OursAt((SX $a.x), (SY $a.y))) {
    if ((SX $a.x) -ge $n.L -and (SX $a.x) -lt $n.R -and (SY $a.y) -ge $n.T -and (SY $a.y) -lt $n.B) { return "another program's window covers $($a.x),$($a.y)" }
    return "$($a.x),$($a.y) is outside the window"
  }
  return ''
}
$done = 0; $note = ''
try {
foreach ($a in $acts) {
  if ($a.t -eq 'scroll' -and $null -eq $a.x) { $a | Add-Member x ([int]($w * $scale / 2)) -Force; $a | Add-Member y ([int]($hh * $scale / 2)) -Force }
  $note = Blocked $a
  if ($note) { break }
  $down = if ($a.right) { 0x204 } else { 0x201 }; $mk = if ($a.right) { 2 } else { 1 }
  $mdown = if ($a.right) { 0x0008 } else { 0x0002 }; $mup = if ($a.right) { 0x0010 } else { 0x0004 }
  switch ($a.t) {
    'click' {
      if ($real) {
        [void][OttoIn]::SetCursorPos((SX $a.x), (SY $a.y)); Start-Sleep -Milliseconds 40
        $n = if ($a.double) { 2 } else { 1 }
        for ($i = 0; $i -lt $n; $i++) { [OttoIn]::Mouse($mdown); Start-Sleep -Milliseconds 50; [OttoIn]::Mouse($mup); Start-Sleep -Milliseconds 50 }
      } else {
        $t = Pt $a.x $a.y; $lp = [OttoIn]::Lp($t[1], $t[2])
        # Twice: the real pointer is elsewhere, so games are told that the mouse left.
        Post $t[0] 0x200 0 $lp; Start-Sleep -Milliseconds 30; Post $t[0] 0x200 0 $lp
        Post $t[0] $down $mk $lp; Start-Sleep -Milliseconds 60; Post $t[0] ($down + 1) 0 $lp
        if ($a.double) { Start-Sleep -Milliseconds 60; Post $t[0] ($down + 2) $mk $lp; Start-Sleep -Milliseconds 40; Post $t[0] ($down + 1) 0 $lp }
      }
    }
    'drag' {
      $n = [Math]::Min(120, [Math]::Max(16, [int]([Math]::Sqrt([Math]::Pow($a.x2 - $a.x, 2) + [Math]::Pow($a.y2 - $a.y, 2)) / 6)))
      if ($real) {
        [void][OttoIn]::SetCursorPos((SX $a.x), (SY $a.y)); Start-Sleep -Milliseconds 40
        [OttoIn]::Mouse($mdown)
        for ($i = 1; $i -le $n; $i++) { if (Lost) { $note = 'the window lost focus in the middle of the drag'; break }; [void][OttoIn]::SetCursorPos((SX ($a.x + ($a.x2 - $a.x) * $i / $n)), (SY ($a.y + ($a.y2 - $a.y) * $i / $n))); [OttoIn]::Mouse(0x0001); Start-Sleep -Milliseconds 12 }
        [OttoIn]::Mouse($mup)
      } else {
        $t = Pt $a.x $a.y; $h = $t[0]
        Post $h 0x200 0 ([OttoIn]::Lp($t[1], $t[2])); Start-Sleep -Milliseconds 30
        Post $h $down $mk ([OttoIn]::Lp($t[1], $t[2]))
        $dx = $t[1] - (SX $a.x); $dy = $t[2] - (SY $a.y)
        for ($i = 1; $i -le $n; $i++) {
          $sx = SX ($a.x + ($a.x2 - $a.x) * $i / $n); $sy = SY ($a.y + ($a.y2 - $a.y) * $i / $n)
          Post $h 0x200 $mk ([OttoIn]::Lp($sx + $dx, $sy + $dy)); Start-Sleep -Milliseconds 12
        }
        Post $h ($down + 1) 0 ([OttoIn]::Lp((SX $a.x2) + $dx, (SY $a.y2) + $dy))
      }
    }
    'key' {
      $vk = [int]$a.vk
      if ($real) {
        $held = @(if ($a.mods -band 1) { 0x11 }; if ($a.mods -band 2) { 0x10 }; if ($a.mods -band 4) { 0x12 })
        foreach ($m in $held) { [OttoIn]::Key([uint16]$m, $false); Start-Sleep -Milliseconds 15 }
        [OttoIn]::Key([uint16]$vk, $false); Start-Sleep -Milliseconds 40; [OttoIn]::Key([uint16]$vk, $true)
        foreach ($m in $held) { Start-Sleep -Milliseconds 15; [OttoIn]::Key([uint16]$m, $true) }
      } else {
        $h = KeyTarget; $sc = [OttoIn]::MapVirtualKey([uint32]$vk, 0); if ([OttoIn]::Ext($vk)) { $sc = $sc -bor 0x100 }
        Post $h 0x100 $vk ([IntPtr](1 -bor ($sc -shl 16)))
        Start-Sleep -Milliseconds 40
        Post $h 0x101 $vk ([IntPtr]([int64]1 -bor ([int64]$sc -shl 16) -bor [int64]0xC0000000))
      }
    }
    'text' {
      if ($real) {
        $typed = 0
        foreach ($ch in $a.text.ToCharArray()) {
          if (Lost) { $note = "the window lost focus while typing; $typed of $($a.text.Length) characters were typed"; break }
          [OttoIn]::Char($ch); $typed++; Start-Sleep -Milliseconds 15
        }
      }
      else { $h = KeyTarget; foreach ($ch in $a.text.ToCharArray()) { Post $h 0x102 ([int]$ch) ([IntPtr]1); Start-Sleep -Milliseconds 15 } }
    }
    'scroll' {
      $sx = SX $a.x; $sy = SY $a.y; $t = Pt $a.x $a.y
      if ($real) { [void][OttoIn]::SetCursorPos($sx, $sy); [OttoIn]::Mouse(0x0001); Start-Sleep -Milliseconds 40 }
      foreach ($axis in @(@([int]$a.dy, 0x0800, 0x20A, -1), @([int]$a.dx, 0x1000, 0x20E, 1))) {
        $delta = 120 * [Math]::Sign($axis[0]) * $axis[3]
        for ($i = 0; $i -lt [Math]::Abs($axis[0]) -and -not $note; $i++) {
          if (Lost) { $note = 'the window lost focus while scrolling'; break }
          if ($real) { [OttoIn]::Wheel($axis[1], $delta) } else { Post $t[0] $axis[2] ($delta * 65536) ([OttoIn]::Lp($sx, $sy)) }
          Start-Sleep -Milliseconds 30
        }
      }
    }
    'wait' { Start-Sleep -Milliseconds ([int]$a.ms) }
  }
  if ($note) { break }
  $done++
  Start-Sleep -Milliseconds 60
}
} finally {
  if ($real) {
    [void][OttoIn]::SetCursorPos($prevPos.X, $prevPos.Y)
    $now = [OttoIn]::GetForegroundWindow()
    if ($prevWin -ne [IntPtr]::Zero -and $prevWin -ne $top -and ($now -eq [IntPtr]::Zero -or [OttoIn]::Ours($now))) { [void][OttoIn]::Front($prevWin) }
  }
  [OttoProc]::SetDpi($oldDpi)
}
Write-Output "OK $done $mode $note"`;

/** Compile the window helpers in the background so the first check/interact call is fast. */
export function warmWindowTools(extraTypes: string[] = []): void {
  if (os.platform() !== 'win32') return;
  // When the compiled Rust Win32 helper is present, we don't need to spin up the PowerShell host.
  if (findNativeHelper()) return;
  void psHost.run('1', 60_000, [PROC_TYPES, IN_TYPES, ...extraTypes]);
}

export interface InputResult {
  /** False when nothing could be sent at all (no window, helper failed). */
  ok: boolean;
  /** How many of the actions were fully carried out, in order. */
  done: number;
  /** Posted to a window that could not be brought to the front: some programs ignore that. */
  posted: boolean;
  /** Why it stopped early or failed; '' when everything was sent. */
  why: string;
}

/** Reads the helper's "OK <done> <real|post> <why it stopped>" line. */
export function readInputResult(out: string, total: number, err = ''): InputResult {
  const m = /OK (\d+) (real|post) ?([^\r\n]*)/.exec(out);
  if (!m) {
    const why = out.includes('NOWINDOW') ? 'the program has no such window open' : (err || out).trim().slice(0, 300) || 'the input could not be sent';
    return { ok: false, done: 0, posted: false, why };
  }
  const done = Math.min(total, Number(m[1]));
  return { ok: true, done, posted: m[2] === 'post', why: m[3].trim() || (done < total ? 'the input helper stopped early' : '') };
}

/** What was really sent, what was not, and why. */
export function inputReport(title: string, actions: InputAction[], r: InputResult): string {
  if (!r.ok) return `Input failed: ${r.why}. Take a new screenshot to see how far it got.`;
  const posted = r.posted
    ? '\nWindows did not allow bringing the window to the front, so the input was posted to it in the background. Some programs ignore that: no reaction does not prove a bug.'
    : '';
  if (r.done >= actions.length) return `Sent ${actions.length} action(s) to "${title}".${posted}`;
  const left = actions.slice(r.done);
  const names = left.slice(0, 6).map((a) => `"${describeAction(a)}"`).join(', ');
  return `Sent ${r.done} of ${actions.length} action(s) to "${title}", then stopped: ${r.why}.\nNOT done: ${names}${left.length > 6 ? ` and ${left.length - 6} more` : ''}. Look at the screenshot, then send what is still needed.${posted}`;
}

/** Longest the actions can take, so a long list is not cut off half-way. */
const inputTimeout = (actions: InputAction[]): number =>
  40_000 + actions.reduce((ms, a) => ms + (a.t === 'wait' ? a.ms + 100 : a.t === 'text' || a.t === 'fill' ? a.text.length * 40 + 9000 : a.t === 'key' ? 250 : 'on' in a && a.on ? 8000 : 2500), 0);

/** Sends the actions to a window of process `pid`: the one with handle `hwnd`, else its main one. */
export async function sendWindowInput(pid: number, actions: InputAction[], hwnd = 0): Promise<InputResult> {
  if (os.platform() !== 'win32') return { ok: false, done: 0, posted: false, why: 'window input is only supported on Windows' };
  // The helper's flat form: a control is named by `control`, plus `id` and `role` from the list.
  const wire = actions.map((a) => {
    if (!('on' in a) || !a.on) return a;
    const { on, ...rest } = a;
    return { ...rest, control: on.name, id: on.id ?? '', role: on.role ?? '' };
  });
  const b64 = Buffer.from(JSON.stringify(wire), 'utf8').toString('base64');
  const timeoutMs = inputTimeout(actions);
  const nativeOut = await runNativeInput(pid, b64, { hwnd, timeoutMs });
  if (nativeOut !== null) return readInputResult(nativeOut, actions.length);
  if (actions.some((a) => a.t === 'fill' || ('on' in a && a.on))) return { ok: false, done: 0, posted: false, why: 'picking controls and fill need the native helper, which is missing: use "click X Y" and "type TEXT"' };
  const hosted = await psHost.run(
    `$env:OTTO_INPUT_B64='${b64}'; $env:OTTO_INPUT_PID='${Math.floor(pid)}'; $env:OTTO_INPUT_HWND='${Math.floor(hwnd)}'; $env:OTTO_INPUT_MODE='';\n${IN_BODY}`,
    timeoutMs,
    [PROC_TYPES, IN_TYPES]
  );
  if (hosted !== null && !hosted.startsWith('OTTOERR')) return readInputResult(hosted, actions.length);
  // Fallback: a one-off PowerShell (slower: starts and compiles every time).
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      buildPowerShellArgs(`${PROC_TYPES}\n${IN_TYPES}\n${IN_BODY}`),
      { windowsHide: true, timeout: timeoutMs, env: { ...process.env, OTTO_INPUT_B64: b64, OTTO_INPUT_PID: String(pid), OTTO_INPUT_HWND: String(Math.floor(hwnd)) } },
      (err, stdout, stderr) => resolve(readInputResult(String(stdout || ''), actions.length, err?.message || String(stderr || '')))
    );
  });
}
