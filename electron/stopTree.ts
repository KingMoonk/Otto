import { execFile, execFileSync } from 'node:child_process';
import { findNativeHelper } from './nativeHelper';

/**
 * Ends a Windows program and everything it started. Three ways, each only if the one before failed:
 * Otto's helper, taskkill (which can fail with "Call cancelled" on a busy PC), and the program alone.
 */
function waysToStop(pid: number): [string, string[]][] {
  const helper = findNativeHelper();
  return [
    ...(helper ? [[helper, ['stop', String(pid)]] as [string, string[]]] : []),
    ['taskkill', ['/PID', String(pid), '/T', '/F']],
  ];
}

function stopAlone(pid: number): void {
  try {
    process.kill(pid);
  } catch {
    // already gone
  }
}

export async function stopTree(pid: number): Promise<void> {
  for (const [file, args] of waysToStop(pid)) {
    const ok = await new Promise<boolean>((resolve) => {
      try {
        execFile(file, args, { windowsHide: true, timeout: 10_000 }, (err) => resolve(!err));
      } catch {
        resolve(false);
      }
    });
    if (ok) return;
  }
  stopAlone(pid);
}

/** For shutdown, where nothing asynchronous would still get to run. */
export function stopTreeSync(pid: number): void {
  for (const [file, args] of waysToStop(pid)) {
    try {
      execFileSync(file, args, { windowsHide: true, stdio: 'ignore', timeout: 8_000 });
      return;
    } catch {
      // try the next way
    }
  }
  stopAlone(pid);
}
