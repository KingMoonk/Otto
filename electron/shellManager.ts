import { execFile, execFileSync, spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import type { ShellOutputEvent } from '../shared/types';
import { runNativeOrphans } from './nativeHelper';
import { launchFor, prepareCommands, type CommandPolicy } from './commandLock';

interface ShellSession {
  id: string;
  cwd: string;
  proc: ChildProcessWithoutNullStreams;
  onOutput: (ev: ShellOutputEvent) => void;
  /** Recent output of the current command, to spot failures worth a hint. */
  tail?: string;
  hintsShown?: Set<string>;
}

const TERMINAL_HINTS: { id: string; re: RegExp; text: string }[] = [
  {
    id: 'pygame-wheel',
    re: /(Failed to build|Getting requirements to build wheel did not run successfully|No matching distribution found for)[\s\S]{0,4000}pygame|pygame[\s\S]{0,4000}(Failed to build|Getting requirements to build wheel did not run successfully)/i,
    text: 'pygame has no ready-made build for this Python version. Install the maintained fork instead (same `import pygame`): pip install pygame-ce',
  },
  {
    id: 'no-wheel',
    re: /Failed to build installable wheels|error: Microsoft Visual C\+\+ 14\.0 or greater is required/i,
    text: "pip couldn't find a ready-made build of a package for this Python version. Try a newer release of the package, or make the venv with an older Python: py -0p lists them, then e.g. py -3.13 -m venv .venv",
  },
  {
    id: 'electron-binary',
    re: /Electron failed to install correctly/i,
    text: 'The Electron binary was never downloaded (newer npm skips install scripts). Run: node node_modules\\electron\\install.js',
  },
  {
    id: 'scripts-disabled',
    re: /running scripts is disabled on this system/i,
    text: 'Script execution is blocked here. Skip activation and call the venv python directly: .venv\\Scripts\\python.exe app.py',
  },
  {
    id: 'python-missing',
    re: /'?python3?'? is not recognized as (the name of )?a cmdlet|Python was not found; run without arguments to install/i,
    text: 'Python is not on PATH in this shell. Try the launcher instead: py app.py (py -0p lists installed versions).',
  },
];

/** A one-line tip for a failure seen in a terminal's recent output, once per command. */
export function terminalHintFor(tail: string, shown: Set<string>): string | null {
  for (const h of TERMINAL_HINTS) {
    if (shown.has(h.id) || !h.re.test(tail)) continue;
    shown.add(h.id);
    if (h.id === 'no-wheel' && shown.has('pygame-wheel')) continue;
    return h.text;
  }
  return null;
}

/**
 * Kills a child process together with everything it spawned. `proc.kill()` alone only terminates the
 * direct child, which leaves long-running grandchildren (e.g. `npm run dev` under PowerShell, or `npx`
 * under `cmd.exe`) orphaned and holding ports after Stop / Interrupt / app quit.
 */
/**
 * Windows keeps an orphan's ParentProcessId, so programs a finished shell left running can still be
 * found and closed (with their own trees). Returns how many were closed.
 *
 * Windows also reuses process IDs, so an unrelated program whose long-gone parent happened to have the
 * same number would match too. `startedAtMs` (when the shell was spawned) rules those out: only
 * programs created after the shell started can be its children.
 */
/** Milliseconds since 1970 as a Windows FILETIME (100 ns ticks since 1601), for PowerShell date filters. */
export function msToFileTime(ms: number): string {
  return (BigInt(Math.floor(ms)) * 10000n + 116444736000000000n).toString();
}

export function killOrphanedChildren(parentPid: number, startedAtMs?: number): number {
  if (os.platform() !== 'win32') return 0;
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Get-CimInstance Win32_Process -Filter "ParentProcessId=${Math.floor(parentPid)}" | Where-Object { $_.Name -ne 'conhost.exe'${
          startedAtMs ? ` -and $_.CreationDate -ge [DateTime]::FromFileTimeUtc(${msToFileTime(startedAtMs - 1000)}).ToLocalTime()` : ''
        } } | ForEach-Object { $_.ProcessId }`,
      ],
      { windowsHide: true, timeout: 10000, encoding: 'utf8' }
    );
    const pids = out.split(/\s+/).map(Number).filter((n) => n > 0);
    for (const child of pids) {
      try {
        execFileSync('taskkill', ['/PID', String(child), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 10000 });
      } catch {
        // already gone
      }
    }
    return pids.length;
  } catch {
    return 0;
  }
}

function killPidsAsync(pids: number[]): Promise<number> {
  if (pids.length === 0) return Promise.resolve(0);
  return new Promise((resolve) => {
    let remaining = pids.length;
    for (const child of pids) {
      execFile('taskkill', ['/PID', String(child), '/T', '/F'], { windowsHide: true, timeout: 10000 }, () => {
        remaining -= 1;
        if (remaining === 0) resolve(pids.length);
      });
    }
  });
}

/** Non-blocking variant of `killOrphanedChildren` so main-process IPC/UI never stalls on WMI/CIM. */
export async function killOrphanedChildrenAsync(parentPid: number, startedAtMs?: number): Promise<number> {
  if (os.platform() !== 'win32') return 0;
  const sinceFt = startedAtMs ? msToFileTime(startedAtMs - 1000) : undefined;
  // Fast native Rust Win32 Toolhelp32 scan (<2ms) before falling back to PowerShell CIM (~500-1500ms).
  const nativePids = await runNativeOrphans(parentPid, sinceFt);
  if (nativePids !== null) {
    return killPidsAsync(nativePids);
  }
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Get-CimInstance Win32_Process -Filter "ParentProcessId=${Math.floor(parentPid)}" | Where-Object { $_.Name -ne 'conhost.exe'${
          sinceFt ? ` -and $_.CreationDate -ge [DateTime]::FromFileTimeUtc(${sinceFt}).ToLocalTime()` : ''
        } } | ForEach-Object { $_.ProcessId }`,
      ],
      { windowsHide: true, timeout: 10000, encoding: 'utf8' },
      (err, out) => {
        if (err || !out) {
          resolve(0);
          return;
        }
        const pids = out.split(/\s+/).map(Number).filter((n) => n > 0);
        void killPidsAsync(pids).then(resolve);
      }
    );
  });
}

export function killProcessTreeAsync(
  proc: ChildProcess | null | undefined,
  timeoutMs = 2500
): Promise<void> {
  if (!proc || proc.pid === undefined || proc.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    proc.once('exit', finish);
    proc.once('close', finish);
    killProcessTree(proc);
  });
}

export function killProcessTree(proc: ChildProcess | null | undefined, signal: NodeJS.Signals = 'SIGTERM'): void {
  if (!proc || proc.pid === undefined || proc.exitCode !== null) return;
  const pid = proc.pid;
  if (os.platform() === 'win32') {
    try {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
      });
    } catch {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }
    return;
  }
  try {
    // Negative pid targets the whole process group (children spawned with `detached: true` lead one).
    process.kill(-pid, signal);
  } catch {
    try {
      proc.kill(signal);
    } catch {
      // ignore
    }
  }
}

/**
 * Builds PowerShell arguments that run `command` verbatim. `-EncodedCommand` (UTF-16LE base64) avoids the
 * Windows command-line re-quoting that mangles embedded double quotes when passed via `-Command`, and the
 * prelude forces UTF-8 output so non-ASCII text is not garbled through the OEM code page.
 */
export function buildPowerShellArgs(command: string): string[] {
  const prelude =
    "$ProgressPreference='SilentlyContinue';try{[Console]::OutputEncoding=[System.Text.Encoding]::UTF8}catch{};";
  const encoded = Buffer.from(`${prelude}${command}`, 'utf16le').toString('base64');
  const base = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];
  // Windows caps a command line at 32767 chars; fall back to -Command for very long scripts.
  if (encoded.length > 30000) return [...base, '-Command', command];
  return [...base, '-EncodedCommand', encoded];
}

/**
 * Windows PowerShell 5.1 has no `&&` / `||` (models write them constantly). Rewrites top-level
 * chains outside quotes into `a; if ($?) { b }` / `a; if (-not $?) { b }`, which keep the
 * "run b only if a succeeded/failed" meaning. Anything else passes through unchanged.
 */
/**
 * Environment for programs Otto starts. The Otto CLI runs Electron as plain Node
 * (ELECTRON_RUN_AS_NODE=1); a child that inherits it can't open an Electron app
 * (require('electron') returns a path, so `app` is undefined). Never pass it on.
 */
export function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

/** Applies `fn` to the parts of a command outside quotes. */
function mapUnquoted(command: string, fn: (text: string) => string): string {
  let out = '';
  let buf = '';
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      out += ch;
      if (ch === '`' && quote === '"' && i + 1 < command.length) out += command[++i];
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      out += fn(buf) + ch;
      buf = '';
      quote = ch;
      continue;
    }
    buf += ch;
  }
  return out + fn(buf);
}

const AT_CMD = String.raw`(^|[;|&]\s*|\{\s*)`;

/**
 * Agents (small models especially) type bash into PowerShell 5.1: `ls -la`, `mkdir -p`, `rm -rf`,
 * `2>/dev/null`, `.venv/bin/python`, `python3` (on Windows often the Microsoft Store stub). Rewrite
 * the common ones to their PowerShell forms. Quoted text is never touched.
 */
export function translateBashisms(command: string): string {
  return mapUnquoted(command, (t) =>
    t
      .replace(/&>\s*\/dev\/null/g, '*>$null')
      .replace(/(\d?)>\s*\/dev\/null/g, (_m, fd: string) => `${fd}>$null`)
      // cmd's `>nul` / `2>nul` is a device PowerShell cannot open ("FileStream was asked to open a device")
      .replace(/(\d?)>\s*nul\b/gi, (_m, fd: string) => `${fd}>$null`)
      .replace(new RegExp(`${AT_CMD}ls\\s+-(?:la|al|a|l|lah|alh|lh)\\b`, 'g'), '$1Get-ChildItem -Force')
      .replace(new RegExp(`${AT_CMD}mkdir\\s+-p\\s+`, 'g'), '$1New-Item -ItemType Directory -Force -Path ')
      .replace(new RegExp(`${AT_CMD}rm\\s+-(?:rf|fr|r\\s+-f|f\\s+-r)\\s+`, 'g'), '$1Remove-Item -Recurse -Force -ErrorAction SilentlyContinue ')
      .replace(new RegExp(`${AT_CMD}cp\\s+-r\\s+`, 'g'), '$1Copy-Item -Recurse ')
      .replace(new RegExp(`${AT_CMD}source\\s+(\\S*?)(?:\\/|\\\\)bin(?:\\/|\\\\)activate\\b`, 'g'), '$1$2\\Scripts\\Activate.ps1')
      .replace(/(^|[\s;|&{(])((?:\.\/)?\.?venv)\/bin\/(python3?|pip3?)\b/g, (_m, pre: string, venv: string, exe: string) =>
        `${pre}${venv.replace(/^\.\//, '')}\\Scripts\\${exe.replace(/3$/, '')}.exe`
      )
      .replace(new RegExp(`${AT_CMD}dir\\s+\\/b\\b`, 'g'), '$1Get-ChildItem -Name')
      .replace(new RegExp(`${AT_CMD}dir\\s+\\/s\\b`, 'g'), '$1Get-ChildItem -Recurse')
      .replace(new RegExp(`${AT_CMD}python3(\\s|$)`, 'g'), '$1python$2')
      .replace(new RegExp(`${AT_CMD}pip3(\\s|$)`, 'g'), '$1pip$2')
  );
}

/** What agent commands go through on Windows: bash-isms first, then && / || chains. */
export function translateForPowerShell(command: string): string {
  let cmd = translateBashisms(command);
  // A quoted program path on its own is just a string in PowerShell: it needs the call operator.
  if (/^\s*(["'])[^"']+\.(exe|cmd|bat|com|ps1)\1/i.test(cmd)) cmd = `& ${cmd.trimStart()}`;
  const chained = translateChainForPowerShell(cmd);
  // A 3+ step chain ends on an assignment, which always succeeds, so PowerShell would exit 0 even when
  // a step failed. Only for one-shot commands: in the interactive terminal `exit` would close the shell.
  return chained !== cmd && chained.includes('$__otto_ok')
    ? `${chained}; if (-not $__otto_ok) { exit 1 }`
    : chained;
}

export function translateChainForPowerShell(command: string): string {
  const segs: string[] = [];
  const ops: ('&&' | '||')[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      cur += ch;
      if (ch === '`' && quote === '"' && i + 1 < command.length) cur += command[++i];
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    const two = command.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      segs.push(cur.trim());
      ops.push(two);
      cur = '';
      i++;
      continue;
    }
    cur += ch;
  }
  segs.push(cur.trim());
  if (ops.length === 0 || segs.some((x) => !x)) return command;
  if (ops.length === 1) {
    return `${segs[0]}; if (${ops[0] === '&&' ? '$?' : '-not $?'}) { ${segs[1]} }`;
  }
  // Left-associative evaluation for multi-step chains (`a && b || c` runs `c` if either `a` or `b` fails).
  let out = `${segs[0]}; $__otto_ok = $?`;
  for (let i = 0; i < ops.length; i++) {
    out += `; if (${ops[i] === '&&' ? '$__otto_ok' : '-not $__otto_ok'}) { ${segs[i + 1]}; $__otto_ok = $? }`;
  }
  return out;
}

export class ShellManager {
  private sessions = new Map<string, ShellSession>();

  createSession(
    sessionId: string,
    cwd: string,
    onOutput: (ev: ShellOutputEvent) => void
  ): string {
    if (this.sessions.has(sessionId)) {
      this.killSession(sessionId);
    }

    const isWin = os.platform() === 'win32';
    const shellExe = isWin ? 'powershell.exe' : process.env.SHELL || '/bin/bash';
    const shellArgs = isWin
      ? ['-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', '-']
      : ['-i'];

    const proc = spawn(shellExe, shellArgs, {
      cwd: cwd || process.cwd(),
      env: childEnv({ FORCE_COLOR: '1', CLICOLOR: '1', TERM: 'xterm-256color' }),
      windowsHide: true,
      // POSIX: own process group so interrupt/kill reach the running command, not just the shell.
      detached: !isWin,
    });

    const session: ShellSession = { id: sessionId, cwd, proc, onOutput };

    const hintCheck = (text: string) => {
      session.tail = ((session.tail || '') + text).slice(-8000);
      const hint = terminalHintFor(session.tail, (session.hintsShown ??= new Set()));
      if (hint) onOutput({ sessionId, data: `\n[Otto tip] ${hint}\n`, stream: 'system' });
    };

    proc.stdout.on('data', (buf: Buffer) => {
      const text = buf.toString('utf8');
      onOutput({ sessionId, data: text, stream: 'stdout' });
      hintCheck(text);
    });

    proc.stderr.on('data', (buf: Buffer) => {
      const text = buf.toString('utf8');
      onOutput({ sessionId, data: text, stream: 'stderr' });
      hintCheck(text);
    });

    // Writes to a dead shell raise EPIPE on stdin; without a listener that crashes the main process.
    proc.stdin.on('error', () => {
      // ignore broken pipe
    });

    proc.on('error', (err) => {
      onOutput({ sessionId, data: `\n[Shell failed to start: ${err.message}]\n`, stream: 'system' });
      if (this.sessions.get(sessionId) === session) this.sessions.delete(sessionId);
    });

    proc.on('exit', (code) => {
      // Only report/remove if this process is still the live session. A replaced (restarted) shell
      // exits later and must not evict its successor, which would orphan the new process.
      if (this.sessions.get(sessionId) !== session) return;
      onOutput({
        sessionId,
        data: `\n[Shell exited with code ${code ?? 0}]\n`,
        stream: 'system',
      });
      this.sessions.delete(sessionId);
    });

    this.sessions.set(sessionId, session);

    onOutput({
      sessionId,
      data: `Otto Shell (${isWin ? 'PowerShell' : shellExe}) — ${cwd}\nType /help for built-in safety & agent slash commands, or run any shell / ollama command.\n`,
      stream: 'system',
    });

    return sessionId;
  }

  private ensureSession(
    sessionId: string,
    cwd: string,
    onOutput: (ev: ShellOutputEvent) => void
  ): ShellSession | undefined {
    let session = this.sessions.get(sessionId);
    if (!session || session.proc.killed || session.proc.exitCode !== null) {
      this.createSession(sessionId, cwd, onOutput);
      session = this.sessions.get(sessionId);
    }
    return session;
  }

  writeCommand(
    sessionId: string,
    command: string,
    cwd: string,
    onOutput: (ev: ShellOutputEvent) => void
  ): void {
    const session = this.ensureSession(sessionId, cwd, onOutput);
    if (!session) return;
    const line = os.platform() === 'win32' ? translateChainForPowerShell(command) : command;
    session.tail = '';
    session.hintsShown = new Set();
    try {
      session.proc.stdin.write(`${line}\r\n`);
    } catch {
      // ignore closed pipe
    }
  }

  writeRaw(
    sessionId: string,
    data: string,
    cwd: string,
    onOutput: (ev: ShellOutputEvent) => void
  ): void {
    const session = this.ensureSession(sessionId, cwd, onOutput);
    if (!session) return;
    try {
      session.proc.stdin.write(data);
    } catch {
      // ignore closed pipe
    }
  }

  /**
   * Stops the command currently running in a session. A piped (non-PTY) shell ignores a literal ^C byte,
   * so on Windows the shell tree is killed and a fresh shell started in the same folder; on POSIX SIGINT
   * goes to the session's process group (the interactive shell itself ignores it and survives).
   */
  interrupt(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    if (os.platform() === 'win32') {
      const { cwd, onOutput } = session;
      this.killSession(sessionId);
      onOutput({ sessionId, data: '\n^C [Interrupted — shell restarted]\n', stream: 'system' });
      this.createSession(sessionId, cwd, onOutput);
      return;
    }
    try {
      if (session.proc.pid !== undefined) process.kill(-session.proc.pid, 'SIGINT');
    } catch {
      try {
        session.proc.stdin.write('\x03');
      } catch {
        // ignore
      }
    }
  }

  killSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    killProcessTree(session.proc);
  }

  /**
   * Relocates (restarts) any live shell session whose CWD is inside `oldDir` and waits for the
   * old process tree to exit so Windows releases directory handles before worktree removal.
   */
  async relocateSessionsIn(oldDir: string, newDir: string): Promise<void> {
    if (!oldDir) return;
    const oldRoot = path.resolve(oldDir).toLowerCase();
    const oldPrefix = oldRoot.endsWith(path.sep) ? oldRoot : `${oldRoot}${path.sep}`;
    const targetDir = newDir && newDir.trim() ? path.resolve(newDir) : os.homedir();
    const toRelocate: { id: string; session: ShellSession }[] = [];
    for (const [id, session] of Array.from(this.sessions.entries())) {
      const cur = path.resolve(session.cwd || '').toLowerCase();
      if (cur === oldRoot || cur.startsWith(oldPrefix)) {
        this.sessions.delete(id);
        toRelocate.push({ id, session });
      }
    }
    if (toRelocate.length === 0) return;
    await Promise.all(toRelocate.map(({ session }) => killProcessTreeAsync(session.proc, 2500)));
    for (const { id, session } of toRelocate) {
      this.createSession(id, targetDir, session.onOutput);
    }
  }

  killAll(): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.killSession(id);
    }
  }

  /**
   * One-shot command execution used by the agent's `run_shell` tool (also mirrored into the Shell tab).
   * Aborting `signal` kills the whole process tree and resolves at once with exit code 130.
   */
  async runOneShot(
    command: string,
    cwd: string,
    timeoutMs = 30000,
    signal?: AbortSignal,
    policy: CommandPolicy = {}
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    try {
      await prepareCommands(policy);
    } catch (err) {
      return { exitCode: 125, stdout: '', stderr: (err as Error).message };
    }
    return new Promise((resolve) => {
      if (signal?.aborted) {
        resolve({ exitCode: 130, stdout: '', stderr: '[Cancelled before start]' });
        return;
      }
      const isWin = os.platform() === 'win32';
      const exe = isWin ? 'powershell.exe' : '/bin/bash';
      const args = isWin ? buildPowerShellArgs(translateForPowerShell(command)) : ['-lc', command];

      const spawnedAt = Date.now();
      const launch = launchFor(exe, args, childEnv(), policy);
      const proc = spawn(launch.exe, launch.args, {
        cwd: cwd || process.cwd(),
        env: launch.env,
        windowsHide: true,
        detached: !isWin,
      });

      let stdout = '';
      let stderr = '';
      let done = false;
      let exitCleanupTimer: ReturnType<typeof setTimeout> | null = null;

      const clearTimers = () => {
        clearTimeout(timer);
        if (exitCleanupTimer) {
          clearTimeout(exitCleanupTimer);
          exitCleanupTimer = null;
        }
      };

      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          clearTimers();
          cleanup();
          // Kill the whole tree: a timed-out `npm run dev` would otherwise keep running forever.
          killProcessTree(proc);
          if (isWin && proc.pid !== undefined) {
            void killOrphanedChildrenAsync(proc.pid, spawnedAt);
          }
          resolve({
            exitCode: 124,
            stdout,
            stderr: `${stderr}\n[Timed out after ${timeoutMs}ms]`.trim(),
          });
        }
      }, timeoutMs);

      const onAbort = () => {
        if (done) return;
        done = true;
        clearTimers();
        cleanup();
        killProcessTree(proc);
        if (isWin && proc.pid !== undefined) {
          void killOrphanedChildrenAsync(proc.pid, spawnedAt);
        }
        resolve({ exitCode: 130, stdout, stderr: `${stderr}\n[Cancelled by user]`.trim() });
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => signal?.removeEventListener('abort', onAbort);

      proc.stdin.on('error', () => {
        // ignore
      });
      try {
        proc.stdin.end();
      } catch {
        // ignore
      }
      proc.stdout.on('data', (d: Buffer) => {
        if (stdout.length < 32000) stdout = (stdout + d.toString('utf8')).slice(0, 32000);
      });
      proc.stderr.on('data', (d: Buffer) => {
        if (stderr.length < 16000) stderr = (stderr + d.toString('utf8')).slice(0, 16000);
      });

      // PowerShell returns at once from a GUI program (`& electron.exe .`), but the program inherits
      // our output pipes, so 'close' never comes and the timeout kill then misses it (its parent is
      // gone). Once the shell itself has exited, give the pipes a moment, then close what it left.
      proc.on('exit', (code) => {
        if (!isWin || proc.pid === undefined) return;
        const pid = proc.pid;
        exitCleanupTimer = setTimeout(() => {
          exitCleanupTimer = null;
          if (done) return;
          done = true;
          clearTimers();
          cleanup();
          void killOrphanedChildrenAsync(pid, spawnedAt).then((killed) => {
            resolve({
              exitCode: code ?? 0,
              stdout,
              stderr: `${stderr}${killed ? '\n[The command started a program that stays open (it kept running after the command returned); Otto closed it. Launch programs that stay open with start_process.]' : ''}`.trim(),
            });
          });
        }, 2000);
      });

      proc.on('close', (code) => {
        clearTimers();
        cleanup();
        if (done) return;
        done = true;
        resolve({ exitCode: code ?? 0, stdout, stderr });
      });

      proc.on('error', (err) => {
        clearTimers();
        cleanup();
        if (done) return;
        done = true;
        resolve({ exitCode: 1, stdout, stderr: err.message });
      });
    });
  }
}
