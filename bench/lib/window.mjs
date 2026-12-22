import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** One argument, quoted the way Windows programs split their command line. */
export function quoteArg(arg) {
  if (arg && !/[\s"]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

/** The same command on a desktop nobody sees: `{ cmd, args, env }` for `run`. */
export function windowCommand(cmd, args) {
  return {
    cmd: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'hidden-desktop.ps1')],
    env: { BENCH_COMMANDLINE: [cmd, ...args].map(quoteArg).join(' ') },
  };
}

export const referenceCommand = (script) => windowCommand(process.execPath, [path.join(HERE, 'reference.mjs'), script]);

/** What the programs in window tasks get: where to record what was done in them, and a seed for what they show. */
export function windowEnv({ appLog, seed }) {
  return {
    APP_LOG: appLog,
    APP_SEED: String(seed),
    BENCH_DRIVER: pathToFileURL(path.join(HERE, 'drive.mjs')).href,
    // A new home folder would make every PowerShell start by listing all its modules again.
    PSModuleAnalysisCachePath: path.join(os.tmpdir(), 'otto-bench-powershell-cache'),
  };
}
