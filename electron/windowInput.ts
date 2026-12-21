import { execFile } from 'node:child_process';
import os from 'node:os';
import { buildPowerShellArgs } from './shellManager';
import { psHost } from './psHost';
import { PROC_TYPES } from './winTypes';
import { findNativeHelper, runNativeInput } from './nativeHelper';

/**
 * Sends mouse and keyboard input to one program's window (Windows only). Real input: the window is
 * brought to the front for the moment it takes, then the user's cursor and active window are put
 * back; it stops at once if focus moves away. Toolkits like Tk only react to real input. If the
 * window can't be brought forward, messages are posted to it directly instead (works for SDL/pygame).
 * Coordinates are pixels in the screenshot check_process returns (whole window, title bar
 * included, scaled down to at most 1024 px), so the model can point at what it sees.
 */

export type InputAction =
  | { t: 'click'; x: number; y: number; right?: boolean; double?: boolean }
  | { t: 'drag'; x: number; y: number; x2: number; y2: number; right?: boolean }
  | { t: 'key'; vk: number; name: string }
  | { t: 'text'; text: string }
  | { t: 'wait'; ms: number };

const NAMED_KEYS: Record<string, number> = {
  enter: 0x0d, return: 0x0d, esc: 0x1b, escape: 0x1b, space: 0x20, tab: 0x09, backspace: 0x08,
  delete: 0x2e, del: 0x2e, left: 0x25, up: 0x26, right: 0x27, down: 0x28, home: 0x24, end: 0x23,
  pageup: 0x21, pagedown: 0x22, shift: 0x10, ctrl: 0x11, control: 0x11, alt: 0x12,
};

export function keyToVk(name: string): number | null {
  // Accept pygame/Tk spellings too: "K_1", "pygame.K_SPACE", "Key.enter", "<Return>".
  let k = name.trim().toLowerCase().replace(/^(pygame\.)?k_/, '').replace(/^key\./, '').replace(/^<(.+)>$/, '$1');
  if (!k) return null;
  if (k === 'return') k = 'enter';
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

const num = (v: unknown): number => Math.round(Number(v));
const isNum = (v: unknown): boolean => v !== null && v !== '' && Number.isFinite(Number(v));

/**
 * Accepts what models actually send: strings like "click 400 300", "rightclick 10 20",
 * "drag 100 200 300 200", "key 2", "type hello", "wait 500", or objects
 * {type:"click", x, y, button:"right"} / {type:"drag", x, y, x2, y2} / {type:"key", key:"2"} /
 * {type:"type", text} / {type:"wait", ms}. Returns the actions plus a note for each one skipped.
 */
export function parseInputActions(raw: unknown): { actions: InputAction[]; problems: string[] } {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/\r?\n|;/) : raw ? [raw] : [];
  const actions: InputAction[] = [];
  const problems: string[] = [];
  // Models also write drags as steps: "click A B", "drag C D" (or mousedown/move/mouseup), "release".
  let down: { x: number; y: number; right: boolean } | null = null;
  for (const item of list.slice(0, 40)) {
    let type = '';
    let a: Record<string, unknown> = {};
    if (typeof item === 'string') {
      const s = item.trim();
      if (!s) continue;
      const m = /^(\w+)\s*(.*)$/.exec(s);
      type = (m?.[1] || '').toLowerCase();
      const rest = m?.[2] ?? '';
      const nums = rest.split(/[\s,]+/).filter(Boolean);
      if (type === 'type' || type === 'text') a = { text: rest };
      else if (type === 'key' || type === 'press') a = { key: rest };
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
    if (base === 'click') {
      if (isNum(a.x) && isNum(a.y)) actions.push({ t: 'click', x: num(a.x), y: num(a.y), right, double: type.startsWith('double') });
      else problems.push(`"${JSON.stringify(item)}": click needs x and y`);
    } else if (base === 'drag' && [a.x, a.y, a.x2, a.y2].every(isNum)) {
      actions.push({ t: 'drag', x: num(a.x), y: num(a.y), x2: num(a.x2), y2: num(a.y2), right });
    } else if ((base === 'mousedown' || base === 'down') && isNum(a.x) && isNum(a.y)) {
      down = { x: num(a.x), y: num(a.y), right };
    } else if (['drag', 'move', 'mousemove', 'moveto', 'hover', 'mouseup', 'up', 'release'].includes(base) && isNum(a.x) && isNum(a.y)) {
      // A drag to here from the mouse-down, or from the click just before ("click 750 300", "drag 300 500").
      const prev = actions[actions.length - 1];
      const from = down ?? (prev && prev.t === 'click' && !prev.double ? { x: prev.x, y: prev.y, right: prev.right } : null);
      if (from) {
        if (!down) actions.pop();
        actions.push({ t: 'drag', x: from.x, y: from.y, x2: num(a.x), y2: num(a.y), right: from.right });
        down = null;
      } else if (base === 'drag') {
        problems.push(`"${JSON.stringify(item)}": drag needs a start and an end: "drag X1 Y1 X2 Y2"`);
      }
    } else if (['mouseup', 'up', 'release', 'mousedown', 'down'].includes(base)) {
      // A bare release ends the drag above; nothing to send.
    } else if (base === 'key' || base === 'press') {
      // "left*20" presses the key 20 times in a row (moving a ship across a game in one call).
      const raw = String(a.key ?? a.text ?? '').trim();
      const rep = /^(.+?)\s*[*x]\s*(\d{1,3})$/i.exec(raw);
      const name = rep && keyToVk(rep[1].trim()) !== null ? rep[1].trim() : raw;
      const times = rep && name !== raw ? Math.min(60, Math.max(1, Number(rep[2]))) : 1;
      const vk = keyToVk(name);
      if (vk !== null) for (let i = 0; i < times; i++) actions.push({ t: 'key', vk, name });
      else problems.push(`"${JSON.stringify(item)}": unknown key "${name}"`);
    } else if (base === 'type' || base === 'text') {
      const text = String(a.text ?? '');
      if (text) actions.push({ t: 'text', text: text.slice(0, 500) });
    } else if (base === 'wait' || base === 'sleep') {
      const v = num(a.ms ?? a.x ?? 500) || 500;
      // "wait 1" / "wait 2" mean seconds: nobody waits 1 ms on purpose.
      actions.push({ t: 'wait', ms: Math.min(5000, Math.max(0, v < 20 ? v * 1000 : v)) });
    } else {
      problems.push(`"${JSON.stringify(item)}": unknown action (use click, rightclick, drag, key, type, wait)`);
    }
  }
  return { actions, problems };
}

const IN_TYPES = `if (-not ('OttoIn' -as [type])) { Add-Type @"
using System; using System.Runtime.InteropServices; using System.Threading;
public static class OttoIn {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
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
  public static void Mouse(uint flags) { INPUT i = new INPUT(); i.type = 0; i.mi.flags = flags; Send(i); }
  public static void Key(ushort vk, bool up) { INPUT i = new INPUT(); i.type = 1; i.ki.vk = vk; i.ki.scan = (ushort)MapVirtualKey(vk, 0); i.ki.flags = up ? 2u : 0u; Send(i); }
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
$top = [OttoProc]::MainWin([int]$env:OTTO_INPUT_PID)
if ($top -eq [IntPtr]::Zero) { Write-Output "NOWINDOW"; return }
$r = New-Object OttoIn+RECT; [void][OttoIn]::GetWindowRect($top, [ref]$r)
$w = $r.R - $r.L; $hh = $r.B - $r.T
$scale = [Math]::Min(1.0, 1024.0 / [Math]::Max($w, $hh))
function SX($x) { return $r.L + [int]($x / $scale) }
function SY($y) { return $r.T + [int]($y / $scale) }
$prevWin = [OttoIn]::GetForegroundWindow()
$prevPos = New-Object OttoIn+POINT; [void][OttoIn]::GetCursorPos([ref]$prevPos)
$real = $env:OTTO_INPUT_MODE -ne 'post' -and [OttoIn]::Front($top)
$mode = if ($real) { 'real' } else { 'post' }
function Post($h, $m, $wp, $lp) { [void][OttoIn]::PostMessage($h, [uint32]$m, [IntPtr]$wp, $lp) }
function Pt($x, $y) { $cx = 0; $cy = 0; $h = [OttoIn]::Target($top, (SX $x), (SY $y), [ref]$cx, [ref]$cy); return @($h, $cx, $cy) }
function KeyTarget() { $t = Pt ($w * $scale / 2) ($hh * $scale / 2); return $t[0] }
$done = 0; $note = ''
try {
foreach ($a in $acts) {
  if ($real -and -not [OttoIn]::Owns($top)) { $note = 'stopped: the window lost focus (someone else is using the PC)'; break }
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
        Post $t[0] 0x200 0 $lp; Start-Sleep -Milliseconds 30
        Post $t[0] $down $mk $lp; Start-Sleep -Milliseconds 60; Post $t[0] ($down + 1) 0 $lp
        if ($a.double) { Start-Sleep -Milliseconds 60; Post $t[0] ($down + 2) $mk $lp; Start-Sleep -Milliseconds 40; Post $t[0] ($down + 1) 0 $lp }
      }
    }
    'drag' {
      $n = [Math]::Min(120, [Math]::Max(16, [int]([Math]::Sqrt([Math]::Pow($a.x2 - $a.x, 2) + [Math]::Pow($a.y2 - $a.y, 2)) / 6)))
      if ($real) {
        [void][OttoIn]::SetCursorPos((SX $a.x), (SY $a.y)); Start-Sleep -Milliseconds 40
        [OttoIn]::Mouse($mdown)
        for ($i = 1; $i -le $n; $i++) { [void][OttoIn]::SetCursorPos((SX ($a.x + ($a.x2 - $a.x) * $i / $n)), (SY ($a.y + ($a.y2 - $a.y) * $i / $n))); [OttoIn]::Mouse(0x0001); Start-Sleep -Milliseconds 12 }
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
      if ($real) { [OttoIn]::Key([uint16]$vk, $false); Start-Sleep -Milliseconds 40; [OttoIn]::Key([uint16]$vk, $true) }
      else {
        $h = KeyTarget; $sc = [OttoIn]::MapVirtualKey([uint32]$vk, 0)
        Post $h 0x100 $vk ([IntPtr](1 -bor ($sc -shl 16)))
        if ($vk -ge 0x30 -and $vk -le 0x5A) { Post $h 0x102 ([int][char]([string][char]$vk).ToLower()) ([IntPtr](1 -bor ($sc -shl 16))) }
        Start-Sleep -Milliseconds 40
        Post $h 0x101 $vk ([IntPtr]([int64]1 -bor ([int64]$sc -shl 16) -bor [int64]0xC0000000))
      }
    }
    'text' {
      if ($real) { foreach ($ch in $a.text.ToCharArray()) { [OttoIn]::Char($ch); Start-Sleep -Milliseconds 15 } }
      else { $h = KeyTarget; foreach ($ch in $a.text.ToCharArray()) { Post $h 0x102 ([int]$ch) ([IntPtr]1); Start-Sleep -Milliseconds 15 } }
    }
    'wait' { Start-Sleep -Milliseconds ([int]$a.ms) }
  }
  $done++
  Start-Sleep -Milliseconds 60
}
} finally {
  if ($real) {
    [void][OttoIn]::SetCursorPos($prevPos.X, $prevPos.Y)
    if ($prevWin -ne [IntPtr]::Zero -and $prevWin -ne $top) { [void][OttoIn]::Front($prevWin) }
  }
}
Write-Output "OK $done $mode $note"`;

/** Compile the window helpers in the background so the first check/interact call is fast. */
export function warmWindowTools(extraTypes: string[] = []): void {
  if (os.platform() !== 'win32') return;
  // When the compiled Rust Win32 helper is present, we don't need to spin up the PowerShell host.
  if (findNativeHelper()) return;
  void psHost.run('1', 60_000, [PROC_TYPES, IN_TYPES, ...extraTypes]);
}

/** Posts the actions to the main window of process `pid`. Resolves with a short status. */
export async function sendWindowInput(pid: number, actions: InputAction[]): Promise<{ ok: boolean; detail: string }> {
  if (os.platform() !== 'win32') return Promise.resolve({ ok: false, detail: 'Window input is only supported on Windows.' });
  const b64 = Buffer.from(JSON.stringify(actions), 'utf8').toString('base64');
  const judge = (out: string, err?: string): { ok: boolean; detail: string } =>
    out.includes('NOWINDOW')
      ? { ok: false, detail: 'The program has no window to send input to.' }
      : /OK \d+/.test(out)
        ? { ok: true, detail: out.trim() }
        : { ok: false, detail: (err || out).slice(0, 300) || 'input failed' };
  const nativeOut = await runNativeInput(pid, b64);
  if (nativeOut !== null) return judge(nativeOut);
  const hosted = await psHost.run(
    `$env:OTTO_INPUT_B64='${b64}'; $env:OTTO_INPUT_PID='${Math.floor(pid)}'; $env:OTTO_INPUT_MODE='';\n${IN_BODY}`,
    60_000,
    [PROC_TYPES, IN_TYPES]
  );
  if (hosted !== null && !hosted.startsWith('OTTOERR')) return judge(hosted);
  // Fallback: a one-off PowerShell (slower: starts and compiles every time).
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      buildPowerShellArgs(`${PROC_TYPES}\n${IN_TYPES}\n${IN_BODY}`),
      { windowsHide: true, timeout: 60_000, env: { ...process.env, OTTO_INPUT_B64: b64, OTTO_INPUT_PID: String(pid) } },
      (err, stdout, stderr) => resolve(judge(String(stdout || ''), err?.message || String(stderr || '')))
    );
  });
}
