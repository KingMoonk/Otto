import { execFile, execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { buildPowerShellArgs, childEnv, killProcessTree, translateForPowerShell } from './shellManager';
import { psHost } from './psHost';
import { PROC_TYPES } from './winTypes';
import { runNativeCapture, runNativeWindows } from './nativeHelper';
import { launchFor, type CommandPolicy } from './commandLock';

const CAPTURE_TYPES = `Add-Type -AssemblyName System.Drawing
if (-not ('OttoWin' -as [type])) { Add-Type @"
using System; using System.Runtime.InteropServices;
public static class OttoWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
}
"@
}`;

/** A program the agent started and left running (a GUI, game, server, Electron app...). */
export interface ManagedProcess {
  id: string;
  pid: number | undefined;
  command: string;
  cwd: string;
  startedAt: number;
  exitCode: number | null;
  /** The last ~12 KB of stdout+stderr. */
  output: string;
}

export interface ProcessWindow {
  pid: number;
  processName: string;
  title: string;
  /** Window handle, to pick one of several windows. */
  hwnd?: number;
}

const MAX_OUTPUT = 12_000;

/**
 * Starts and tracks long-running programs for the agent's start_process / check_process /
 * stop_process tools, so a GUI or server does not block (or get killed by) run_shell's timeout.
 */
export class ProcessManager {
  private procs = new Map<string, { rec: ManagedProcess; child: ChildProcessWithoutNullStreams; locked: boolean }>();
  private seq = 0;

  /** With a locked policy, `prepareCommands` must have finished first. */
  start(command: string, cwd: string, policy: CommandPolicy = {}): ManagedProcess {
    const isWin = os.platform() === 'win32';
    const id = `p${++this.seq}`;
    const exe = isWin ? 'powershell.exe' : '/bin/bash';
    const args = isWin ? buildPowerShellArgs(translateForPowerShell(command)) : ['-lc', command];
    // windowsHide hides only the wrapper's console; the program's own windows show normally.
    const launch = launchFor(exe, args, childEnv({ PYTHONUNBUFFERED: '1', ELECTRON_ENABLE_LOGGING: '1' }), policy, true);
    const child = spawn(launch.exe, launch.args, { cwd, env: launch.env, windowsHide: true, detached: !isWin });
    const rec: ManagedProcess = { id, pid: child.pid, command, cwd, startedAt: Date.now(), exitCode: null, output: '' };
    const append = (buf: Buffer) => {
      rec.output = (rec.output + buf.toString('utf8')).slice(-MAX_OUTPUT);
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.stdin.on('error', () => {});
    child.on('error', (err) => {
      rec.output += `\n[failed to start: ${err.message}]`;
      rec.exitCode = rec.exitCode ?? -1;
    });
    child.on('exit', (code) => {
      rec.exitCode = code ?? 0;
    });
    this.procs.set(id, { rec, child, locked: isWin && launch.exe !== exe });
    return rec;
  }

  get(id: string): ManagedProcess | undefined {
    return this.procs.get(String(id || '').trim())?.rec;
  }

  list(): ManagedProcess[] {
    return [...this.procs.values()].map((p) => p.rec);
  }

  stop(id: string): boolean {
    const p = this.procs.get(String(id || '').trim());
    if (!p) return false;
    if (p.rec.exitCode === null && !this.endLocked(p)) killProcessTree(p.child);
    return true;
  }

  /**
   * A locked command lives in a job that Windows ends together with the lock helper, so ending the
   * helper is enough. taskkill has to list every process first and can time out on a busy PC.
   */
  private endLocked(p: { child: ChildProcessWithoutNullStreams; locked: boolean }): boolean {
    return p.locked && p.child.kill();
  }

  /**
   * Stops every program still running. Synchronous on Windows: it runs during app/CLI shutdown, and
   * a fire-and-forget taskkill dies with the exiting parent before it gets to kill anything.
   */
  stopAll(): void {
    for (const p of this.procs.values()) {
      if (p.rec.exitCode !== null || this.endLocked(p)) continue;
      if (os.platform() === 'win32' && p.child.pid) {
        try {
          execFileSync('taskkill', ['/PID', String(p.child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 8000 });
          continue;
        } catch {
          // fall through to the async kill
        }
      }
      killProcessTree(p.child);
    }
  }

  /** Last windows seen per process: the full tree query can time out under load. */
  private lastWindows = new Map<string, ProcessWindow[]>();

  /** Visible top-level windows owned by the process or anything it started (Windows only). */
  async windowsOf(id: string): Promise<ProcessWindow[]> {
    const rec = this.get(id);
    if (!rec?.pid || os.platform() !== 'win32') return [];
    let wins = await this.queryWindows(rec.pid);
    if (wins.length === 0 && rec.exitCode === null) {
      const known = this.lastWindows.get(id) || [];
      if (known.length) wins = await this.windowsOfPids(known.map((w) => w.pid));
    }
    if (wins.length) this.lastWindows.set(id, wins);
    return wins;
  }

  /** Quick check of specific pids (no process-tree walk). */
  private async windowsOfPids(pids: number[]): Promise<ProcessWindow[]> {
    const nativeOut = await runNativeWindows(pids);
    if (nativeOut !== null) return parseWindowLines(nativeOut);
    const hosted = await psHost.run(
      `foreach ($p in @(${pids.map((n) => Math.floor(n)).join(',')})) { [OttoProc]::Windows($p) }`,
      15_000,
      [PROC_TYPES]
    );
    if (hosted !== null && !hosted.startsWith('OTTOERR')) return parseWindowLines(hosted);
    const script = `Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue|Where-Object{$_.MainWindowTitle}|ForEach-Object{"$($_.Id)\`t$($_.ProcessName)\`t$($_.MainWindowTitle)"}`;
    return new Promise((resolve) => {
      execFile('powershell.exe', buildPowerShellArgs(script), { windowsHide: true, timeout: 10_000 }, (_err, stdout) => resolve(parseWindowLines(String(stdout || ''))));
    });
  }

  private async queryWindows(rootPid: number): Promise<ProcessWindow[]> {
    const nativeOut = await runNativeWindows([rootPid]);
    if (nativeOut !== null) return parseWindowLines(nativeOut);
    const hosted = await psHost.run(`[OttoProc]::Windows(${Math.floor(rootPid)})`, 15_000, [PROC_TYPES]);
    if (hosted !== null && !hosted.startsWith('OTTOERR')) return parseWindowLines(hosted);
    const rec = { pid: rootPid };
    const script = `$root=${rec.pid};$all=Get-CimInstance Win32_Process|Select-Object ProcessId,ParentProcessId;$ids=@($root);$i=0;while($i -lt $ids.Count){$p=$ids[$i];$ids+=@($all|Where-Object{$_.ParentProcessId -eq $p}|ForEach-Object{$_.ProcessId});$i++};Get-Process -Id $ids -ErrorAction SilentlyContinue|Where-Object{$_.MainWindowTitle}|ForEach-Object{"$($_.Id)\`t$($_.ProcessName)\`t$($_.MainWindowTitle)"}`;
    return new Promise((resolve) => {
      execFile('powershell.exe', buildPowerShellArgs(script), { windowsHide: true, timeout: 25_000 }, (_err, stdout) => {
        resolve(parseWindowLines(String(stdout || '')));
      });
    });
  }

  /**
   * PNG (base64) of a window's own pixels via PrintWindow, so it works even when other windows
   * cover it. Windows only; '' when the window can't be captured.
   */
  /**
   * PNG (base64) of a process's main window via PrintWindow, plus `uniform`: the share of sampled
   * pixels below the title/menu area that match the centre colour (near 1 = a blank window).
   */
  /** The screenshot helper types, for warming the window host up early. */
  static readonly captureTypes = CAPTURE_TYPES;

  async captureWindowPng(pid: number, hwnd = 0): Promise<{ b64: string; uniform: number; sig: string }> {
    if (os.platform() !== 'win32') return { b64: '', uniform: 0, sig: '' };
    const native = await runNativeCapture(pid, hwnd);
    if (native !== null) return native;
    const body = `$h = [OttoProc]::PickWin(${Math.floor(pid)}, ${Math.floor(hwnd)})
if ($h -eq [IntPtr]::Zero) { return }
$oldDpi = [OttoProc]::MatchDpi($h)
$r = New-Object OttoWin+RECT
[void][OttoWin]::GetWindowRect($h, [ref]$r)
$w = $r.R - $r.L; $hh = $r.B - $r.T
if ($w -le 0 -or $hh -le 0) { return }
$bmp = New-Object System.Drawing.Bitmap $w, $hh
$g = [System.Drawing.Graphics]::FromImage($bmp)
$dc = $g.GetHdc(); [void][OttoWin]::PrintWindow($h, $dc, 2); $g.ReleaseHdc($dc); [OttoProc]::SetDpi($oldDpi)
$scale = [Math]::Min(1.0, 1024.0 / [Math]::Max($w, $hh))
$out = New-Object System.Drawing.Bitmap ([int]($w * $scale)), ([int]($hh * $scale))
$g2 = [System.Drawing.Graphics]::FromImage($out); $g2.DrawImage($bmp, 0, 0, $out.Width, $out.Height)
$top = [int]($out.Height * 0.12); $n = 0; $same = 0; $c0 = $out.GetPixel([int]($out.Width / 2), [int](($out.Height + $top) / 2)).ToArgb()
$x0 = [int]($out.Width * 0.05); $x1 = [int]($out.Width * 0.95); $y1 = [int]($out.Height * 0.95)
for ($y = $top; $y -lt $y1; $y += 8) { for ($x = $x0; $x -lt $x1; $x += 8) { $n++; if ($out.GetPixel($x, $y).ToArgb() -eq $c0) { $same++ } } }
"U:" + [Math]::Round($same / [Math]::Max(1, $n), 3)
$tiny = New-Object System.Drawing.Bitmap 48, 36
$g3 = [System.Drawing.Graphics]::FromImage($tiny); $g3.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
$g3.DrawImage($out, 0, 0, 48, 36); $g3.Dispose()
$sig = New-Object System.Text.StringBuilder
for ($y = 0; $y -lt 36; $y++) { for ($x = 0; $x -lt 48; $x++) { $px = $tiny.GetPixel($x, $y); [void]$sig.Append($px.R.ToString('x2') + $px.G.ToString('x2') + $px.B.ToString('x2')) } }
$tiny.Dispose()
"S:" + $sig.ToString()
$ms = New-Object System.IO.MemoryStream; $out.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
[Convert]::ToBase64String($ms.ToArray())
$g.Dispose(); $g2.Dispose(); $bmp.Dispose(); $out.Dispose()`;
    const parse = (text: string) => {
      const lines = text.trim().split(/\r?\n/);
      let uniform = 0;
      let sig = '';
      const rest: string[] = [];
      for (const l of lines) {
        if (l.startsWith('U:')) uniform = Number(l.slice(2)) || 0;
        else if (l.startsWith('S:')) sig = l.slice(2).trim();
        else rest.push(l);
      }
      const b64 = rest.join('').trim();
      return /^[A-Za-z0-9+/=]{200,}$/.test(b64) ? { b64, uniform, sig } : { b64: '', uniform: 0, sig: '' };
    };
    const hosted = await psHost.run(body, 20_000, [PROC_TYPES, CAPTURE_TYPES]);
    if (hosted !== null && !hosted.startsWith('OTTOERR')) return parse(hosted);
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        buildPowerShellArgs(`${PROC_TYPES}\n${CAPTURE_TYPES}\n${body}`),
        { windowsHide: true, timeout: 20_000, maxBuffer: 32 * 1024 * 1024 },
        (err, stdout) => resolve(err ? { b64: '', uniform: 0, sig: '' } : parse(String(stdout || '')))
      );
    });
  }

  /**
   * After input: waits until the window has reacted and stopped changing. A window that keeps moving
   * (a game) is not waited for beyond 0.7 s; one that has not reacted yet gets up to 2 s.
   */
  async settleWindow(id: string, win: ProcessWindow, before: string): Promise<void> {
    const start = Date.now();
    let last = '';
    for (;;) {
      await this.settle(id, 250);
      if (this.get(id)?.exitCode !== null) return;
      const { sig } = await this.captureWindowPng(win.pid, win.hwnd);
      const waited = Date.now() - start;
      if (!sig) return waited < 700 ? this.settle(id, 700 - waited) : undefined;
      const reacted = signatureChange(before, sig) !== 0;
      if (reacted && signatureChange(last, sig) === 0) return;
      if (waited >= (reacted ? 700 : 2000)) return;
      last = sig;
    }
  }

  /** Waits up to `ms`, returning early if the process exits. */
  async settle(id: string, ms: number): Promise<void> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (this.get(id)?.exitCode !== null) return;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

function parseWindowLines(stdout: string): ProcessWindow[] {
  return stdout
    .split(/\r?\n/)
    .map((l) => l.split('\t'))
    .filter((p) => p.length >= 3 && p[2].trim())
    .map(([pid, name, title, hwnd]) => ({ pid: Number(pid), processName: name, title: title.trim(), ...(Number(hwnd) ? { hwnd: Number(hwnd) } : {}) }));
}

/** PowerShell wraps stderr of a hidden shell in CLIXML: keep the text, drop the markup. */
export function cleanProcessOutput(out: string): string {
  return (
    out
      .replace(/#< CLIXML\r?\n?/g, '')
      .replace(/<Objs[^>]*>[\s\S]*?<\/Objs>/g, (xml) =>
        [...xml.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map((m) => m[1].replace(/_x000D__x000A_/g, '\n')).join('')
      )
      // Electron (ELECTRON_ENABLE_LOGGING): keep the page's console messages, drop the noise.
      .replace(/[^\n]*Electron Security Warning[\s\S]*?once the app is packaged\.?"?[^\n]*\n?/g, '')
      .replace(/^\[[\d:/.]+:INFO:CONSOLE\((\d+)\)\] "([\s\S]*?)", source: (?:file:\/\/\/)?([^\n]*?) \(\d+\)$/gm, (_m, line: string, msg: string, src: string) =>
        `Page console: ${msg} (${src.split(/[\\/]/).pop()} line ${line})`
      )
      .replace(/^\[[\d:/.]+:(?:ERROR|WARNING):(?:cache_util_win|disk_cache|gpu_disk_cache|network_service_instance_impl|gpu_process_host|gpu_init|command_buffer_proxy_impl|shared_image)[^\n]*\n?/gm, '')
  );
}

/** The open window whose title is `wanted` (or contains it); the main one when nothing is asked for. */
export function pickWindow(windows: ProcessWindow[], wanted: string): ProcessWindow | undefined {
  const t = wanted.trim().toLowerCase();
  if (!t) return windows[0];
  return windows.find((w) => w.title.toLowerCase() === t) || windows.find((w) => w.title.toLowerCase().includes(t));
}

/** The text a tool returns about a managed process. */
export function describeProcess(rec: ManagedProcess, windows: ProcessWindow[]): string {
  const secs = Math.round((Date.now() - rec.startedAt) / 1000);
  const state = rec.exitCode === null ? `running for ${secs}s` : `EXITED with code ${rec.exitCode} after ${secs}s`;
  const lines = [`Process ${rec.id} (pid ${rec.pid ?? '?'}): ${state}`, `Command: ${rec.command}`];
  if (rec.exitCode === null) {
    lines.push(
      windows.length
        ? `Open windows: ${windows.map((w) => `"${w.title}" (${w.processName})`).join(', ')}`
        : 'Open windows: none yet (a GUI can take a few seconds; a console program or server has no window).'
    );
  }
  const out = cleanProcessOutput(rec.output).trim();
  lines.push(out ? `Output (last lines):\n${out.split(/\r?\n/).slice(-30).join('\n')}` : 'Output: (none yet)');
  const pageError = /Page console: (Uncaught [^\n]*)/.exec(out);
  if (pageError) {
    lines.push(`The page's JavaScript failed: ${pageError[1]}. Code after that error never ran, so buttons and other features of the page will not work until it is fixed. Fix it, then start the program again.`);
  }
  if (rec.exitCode !== null && rec.exitCode !== 0) {
    lines.push('It crashed or failed: read the output above, fix the cause, then start it again.');
    if (/CommandNotFoundException|is not recognized as (the name of )?a cmdlet|could not be loaded/i.test(out)) {
      lines.push('Fix: the program in the command was not found. Check the path; a venv has to be created first (python -m venv .venv) before .venv\\Scripts\\python.exe exists.');
    }
    if (/unknown option "-(background|foreground|bg|fg|font|relief|borderwidth|highlightthickness)"/i.test(out)) {
      lines.push('Fix: ttk widgets (ttk.Label, ttk.Frame, ttk.Button...) do not take colour/font options like background=, fg=, font=. Use the plain tk widget (tk.Label, tk.Frame) for those, or set them through a ttk.Style.');
    }
    if (/invalid color argument|ValueError: invalid color/i.test(out)) {
      lines.push('Fix: pygame colours must be (r, g, b) tuples of ints 0-255 (or a name like "red"). Check the colour passed on the line in the traceback.');
    }
    if ((out.match(/run [\w@./-]+ start\b|> [\w@./-]+ start\b/g) || []).length >= 3) {
      lines.push('Fix: package.json\'s "start" script runs `npm start` again, so it loops forever. Set "start": "electron ." (run install.js yourself, once, with run_shell).');
    }
    if (/Electron failed to install correctly/i.test(out)) {
      lines.push('Fix: the Electron binary was never downloaded (npm skipped its install script). Run `node node_modules\\electron\\install.js` in the app folder, then start it again. Reinstalling does not help.');
    }
  }
  return lines.join('\n');
}

/**
 * A bare script path ("app.py", ".\\main.py", "game.py --fast") is run through Windows' file
 * association, which may be a text editor, Node, or nothing. Prefix the interpreter instead:
 * the project's own .venv python when there is one.
 */
export function withScriptInterpreter(command: string, cwd: string, exists: (p: string) => boolean): string {
  const m = /^(?:\.[\\/])?([\w.\-\\/]+\.(py|pyw))(\s.*)?$/i.exec(command.trim());
  if (!m) return command;
  const venvPy = ['.venv', 'venv'].map((d) => path.join(cwd, d, 'Scripts', 'python.exe')).find((p) => exists(p));
  const py = venvPy ? `& "${venvPy}"` : 'python';
  return `${py} ${m[1]}${m[3] ?? ''}`;
}


const GUI_PY_RE = /^\s*(?:import|from)\s+(?:pygame|tkinter|Tkinter|pyglet|arcade|kivy|turtle|PyQt[56]|PySide[26]|customtkinter|wx|dearpygui|ursina|raylib|pyray)\b/m;

/**
 * Does this run_shell command start a program that stays open with a window? Agents keep
 * launching apps with run_shell, which then blocks until its timeout (120s of a small budget)
 * and kills the app. Only plain single launches qualify: `electron .`, `npm start`/`npm run dev`
 * in an Electron project, `python x.py` (any venv/launcher form) whose script imports a GUI library.
 */
export function looksLikeGuiLaunch(
  command: string,
  cwd: string,
  exists: (p: string) => boolean,
  read: (p: string) => string
): boolean {
  const cmd = command.trim().replace(/^&\s*/, '');
  if (!cmd || /[;|]|&&|\s&\s|>/.test(cmd)) return false;
  if (/^(?:["']?[^"'\s]*[\\/])?(?:npx\s+)?electron(?:\.exe|\.cmd)?["']?\s+\.(?:\s|$)/i.test(cmd)) return true;
  if (/^npm(?:\.cmd)?\s+(?:start|run\s+(?:start|dev))\s*$/i.test(cmd)) {
    try {
      return /"electron"\s*:/.test(read(path.join(cwd, 'package.json')));
    } catch {
      return false;
    }
  }
  const m = /^["']?(?:[^"'\s]*[\\/])?(?:python[\d.]*|pythonw|py)(?:\.exe)?["']?\s+(?:-\d(?:\.\d+)?\s+)?(?:\.[\\/])?([\w.\-\\/]+\.pyw?)(?:\s+[^-][^;&|]*)?$/i.exec(cmd);
  if (!m) return false;
  const script = path.isAbsolute(m[1]) ? m[1] : path.join(cwd, m[1]);
  if (!exists(script)) return false;
  try {
    return GUI_PY_RE.test(read(script).slice(0, 20000));
  } catch {
    return false;
  }
}

/**
 * Share of cells (48x36 grid of averaged colours) that differ between two capture signatures;
 * -1 when they can't be compared. 0 means the window looks exactly the same.
 */
/**
 * How many cells of a capture signature (48x36 thumbnail) differ clearly from its most common colour,
 * skipping the title bar and window edges. A few lines of small text on a flat background still count
 * here, while the sparse pixel sample behind `uniform` can miss them.
 */
export function signatureDetailCells(sig: string, width = 48): number {
  if (!sig || sig.length % 6 !== 0) return -1;
  const cells: number[][] = [];
  for (let i = 0; i < sig.length; i += 6) {
    cells.push([0, 2, 4].map((c) => parseInt(sig.slice(i + c, i + c + 2), 16)));
  }
  // The same region as `uniform`: below the title and menu bars (top 12%), inside the window edges.
  const height = Math.floor(cells.length / width);
  const body: number[][] = [];
  for (let y = Math.ceil(height * 0.12); y < Math.floor(height * 0.95); y++) {
    for (let x = Math.floor(width * 0.06); x < Math.ceil(width * 0.94); x++) body.push(cells[y * width + x]);
  }
  const counts = new Map<string, number>();
  for (const c of body) counts.set(c.join(','), (counts.get(c.join(',')) || 0) + 1);
  let mode = '';
  let best = -1;
  for (const [k, n] of counts) if (n > best) [mode, best] = [k, n];
  const m = mode.split(',').map(Number);
  return body.filter((c) => Math.abs(c[0] - m[0]) + Math.abs(c[1] - m[1]) + Math.abs(c[2] - m[2]) > 24).length;
}

export function signatureChange(before: string, after: string): number {
  if (!before || !after || before.length !== after.length || before.length % 6 !== 0) return -1;
  let changed = 0;
  const cells = before.length / 6;
  for (let i = 0; i < before.length; i += 6) {
    for (let c = 0; c < 6; c += 2) {
      const a = parseInt(before.slice(i + c, i + c + 2), 16);
      const b = parseInt(after.slice(i + c, i + c + 2), 16);
      if (Math.abs(a - b) > 2) {
        changed++;
        break;
      }
    }
  }
  return changed / cells;
}
