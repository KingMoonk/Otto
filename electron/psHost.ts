import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import os from 'node:os';
import { buildPowerShellArgs } from './shellManager';

/**
 * One long-lived PowerShell for window work (find windows, send input, screenshot). Starting
 * powershell.exe and compiling the C# helpers cost 3-10 seconds per call on a busy PC, which made
 * each interact_process step take 8-27 s. The host compiles the types once, then runs each script
 * sent over stdin. Protocol: one base64 (UTF-8) script per line in, one "OTTO>" + base64 line out.
 */
const LOOP = `$ErrorActionPreference='Continue'
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $code = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))
  try { $res = & ([ScriptBlock]::Create($code)) 2>&1; $out = (@($res) | ForEach-Object { "$_" }) -join [char]10 }
  catch { $out = 'OTTOERR ' + $_.Exception.Message }
  [Console]::Out.WriteLine('OTTO>' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$out)))
  [Console]::Out.Flush()
}`;

type Pending = { resolve: (out: string | null) => void; timer: NodeJS.Timeout };

class PsHost {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private buf = '';
  private pending: Pending | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly types = new Set<string>();
  private dead = false;

  /** Runs `script` in the host; null when the host is unavailable or timed out (caller falls back). */
  run(script: string, timeoutMs: number, typeDefs: string[] = []): Promise<string | null> {
    const next = this.chain.then(() => this.exec(script, timeoutMs, typeDefs));
    this.chain = next.catch(() => null);
    return next;
  }

  private start(): boolean {
    if (this.proc) return true;
    if (this.dead || os.platform() !== 'win32') return false;
    try {
      const proc = spawn('powershell.exe', buildPowerShellArgs(LOOP), { windowsHide: true, stdio: 'pipe' });
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (d: string) => this.onData(d));
      proc.stderr.on('data', () => {});
      proc.on('exit', () => this.reset());
      proc.on('error', () => {
        this.dead = true;
        this.reset();
      });
      proc.stdin.on('error', () => {});
      this.proc = proc;
      this.types.clear();
      this.idle(true);
      return true;
    } catch {
      this.dead = true;
      return false;
    }
  }

  /** Let Node exit while the host sits idle (the CLI must not hang on it). */
  private idle(on: boolean): void {
    const p = this.proc;
    if (!p) return;
    const streams = [p.stdout, p.stderr, p.stdin] as unknown as { ref?: () => void; unref?: () => void }[];
    if (on) {
      p.unref();
      for (const s of streams) s.unref?.();
    } else {
      p.ref();
      for (const s of streams) s.ref?.();
    }
  }

  private reset(): void {
    this.proc = null;
    this.buf = '';
    this.types.clear();
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.resolve(null);
      this.pending = null;
    }
  }

  private onData(d: string): void {
    this.buf += d;
    let nl = this.buf.indexOf('\n');
    while (nl >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (line.startsWith('OTTO>') && this.pending) {
        const p = this.pending;
        this.pending = null;
        clearTimeout(p.timer);
        this.idle(true);
        p.resolve(Buffer.from(line.slice(5), 'base64').toString('utf8'));
      }
      nl = this.buf.indexOf('\n');
    }
  }

  private send(script: string, timeoutMs: number): Promise<string | null> {
    return new Promise((resolve) => {
      if (!this.start() || !this.proc) return resolve(null);
      const timer = setTimeout(() => {
        // A hung command (a blocked window, a dialog): drop this host, the next call starts a fresh one.
        this.pending = null;
        const p = this.proc;
        this.reset();
        try {
          p?.kill();
        } catch {
          // already gone
        }
        resolve(null);
      }, timeoutMs);
      this.pending = { resolve, timer };
      this.idle(false);
      this.proc.stdin.write(`${Buffer.from(script, 'utf8').toString('base64')}\n`);
    });
  }

  private async exec(script: string, timeoutMs: number, typeDefs: string[]): Promise<string | null> {
    for (const def of typeDefs) {
      if (this.types.has(def)) continue;
      const out = await this.send(def, 60_000);
      if (out === null || out.startsWith('OTTOERR')) return null;
      this.types.add(def);
    }
    return this.send(script, timeoutMs);
  }

  stop(): void {
    const p = this.proc;
    this.reset();
    try {
      p?.kill();
    } catch {
      // ignore
    }
  }
}

export const psHost = new PsHost();
process.on('exit', () => psHost.stop());
