import { execFile } from 'node:child_process';
import os from 'node:os';

/** What the agent should know about this machine before it runs commands. Probed once per process. */
export interface EnvFacts {
  platform: NodeJS.Platform;
  shell: string;
  /** `python --version` of the default python, e.g. "3.14.5". */
  defaultPython?: string;
  /** Other Pythons from the Windows py launcher, e.g. ["3.13"]. */
  otherPythons: string[];
  node?: string;
  /** `npm --version`, e.g. "12.0.2". npm 12+ blocks package install scripts by default. */
  npm?: string;
}

function run(cmd: string, args: string[], timeoutMs = 6000): Promise<string> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { windowsHide: true, timeout: timeoutMs }, (_err, stdout, stderr) => resolve(`${stdout || ''}${stderr || ''}`));
    } catch {
      resolve('');
    }
  });
}

/** `py -0p` lines like " -V:3.14 *  C:\\Python314\\python.exe" → ["3.14", "3.13"]. */
export function parsePyLauncher(out: string): string[] {
  return [...out.matchAll(/-V:(\d+\.\d+)/g)].map((m) => m[1]);
}

let cached: Promise<EnvFacts> | null = null;

export function probeEnv(): Promise<EnvFacts> {
  if (cached) return cached;
  cached = (async () => {
    const isWin = os.platform() === 'win32';
    const [py, launcher, node, npm] = await Promise.all([
      run('python', ['--version']),
      isWin ? run('py', ['-0p']) : Promise.resolve(''),
      run(isWin ? 'node.exe' : 'node', ['--version']),
      isWin ? run('cmd.exe', ['/d', '/c', 'npm', '--version']) : run('npm', ['--version']),
    ]);
    const defaultPython = py.match(/Python\s+(\d+\.\d+(?:\.\d+)?)/)?.[1];
    const short = defaultPython?.split('.').slice(0, 2).join('.');
    return {
      platform: os.platform(),
      shell: isWin ? 'Windows PowerShell 5.1' : process.env.SHELL || 'bash',
      defaultPython,
      otherPythons: parsePyLauncher(launcher).filter((v) => v !== short),
      node: node.match(/v\d+\.\d+\.\d+/)?.[0],
      npm: npm.match(/^\s*(\d+\.\d+\.\d+)/m)?.[1],
    };
  })();
  return cached;
}

/** The [ENVIRONMENT] block for the system prompt (stable for the session, so it caches well). */
export function formatEnvBlock(f: EnvFacts, has: { processTools: boolean }): string {
  const isWin = f.platform === 'win32';
  const lines = ['[ENVIRONMENT]'];
  lines.push(
    isWin
      ? `- Windows. run_shell runs ${f.shell}: chain commands with \`;\` (\`&&\` and \`||\` are translated for you). Quote paths with spaces; run an exe at a quoted path with \`& "C:\\path\\app.exe"\`.`
      : `- ${f.platform}, shell: ${f.shell}.`
  );
  const pyBits: string[] = [];
  if (f.defaultPython) pyBits.push(`\`python\` is ${f.defaultPython}`);
  if (f.otherPythons.length) pyBits.push(`also installed: ${f.otherPythons.map((v) => `${v} (\`py -${v}\`)`).join(', ')}`);
  if (f.node) pyBits.push(`Node ${f.node}`);
  if (pyBits.length) lines.push(`- ${pyBits.join('; ')}.`);
  if (f.defaultPython) {
    const venvPy = isWin ? '.venv\\Scripts\\python.exe' : '.venv/bin/python';
    const pyMinor = /3\.(\d+)/.exec(f.defaultPython)?.[1];
    if (pyMinor && Number(pyMinor) >= 14) {
      lines.push(`- \`pip install pygame\` FAILS on Python 3.${pyMinor} (no wheel). Install \`pygame-ce\` instead (same \`import pygame\` API).`);
    }
    lines.push(
      `- Python projects: make a venv in the project folder (\`python -m venv .venv\`), then install and run with the venv's own python, no activation needed: \`${venvPy} -m pip install <pkgs>\`, \`${venvPy} app.py\`.`,
      `- If pip says "No matching distribution" or a wheel fails to build, that package has no build for this Python: use a maintained fork (pygame -> pygame-ce, still \`import pygame\`)${f.otherPythons.length ? ` or make the venv with an older Python (\`py -${f.otherPythons[0]} -m venv .venv\`)` : ''}. Do not ask the user to install compilers.`
    );
  }
  if (f.npm && Number(f.npm.split('.')[0]) >= 12) {
    lines.push(
      `- npm ${f.npm} skips package install scripts, so \`npm install electron\` leaves Electron without its binary ("Electron failed to install correctly"). After installing it, run \`node node_modules\\electron\\install.js\` once yourself with run_shell (it downloads the binary), then launch with start_process \`npm start\`. Never put install.js in package.json scripts; keep \`"start": "electron ."\`.`
    );
  }
  if (has.processTools) {
    lines.push(
      '- Programs that keep running (GUIs, games, simulations, servers, Electron apps) must be started with `start_process`, never run_shell (run_shell waits for the command to end and times out). Then call `check_process` to confirm it is still running and its window opened, and read its output for errors. Then test every feature the user listed with `interact_process` (click, drag, keys, typing; coordinates from the screenshot), each in a way that actually triggers it (make two objects collide, type a wrong letter, press every key that was asked for), and check after each step that the program is still running. Report only what you saw work; fix what did not. `stop_process` closes it when you are done. Never make a program quit by itself (frame limits, timers) just so it can be tested, and never test it by running a separate script.',
      '- Build the first version small and plain (one file, roughly under 300 lines, only what was asked) so it runs on the first try; launch and test it, then improve. Long first drafts in these runs crashed again and again and ran out of steps.'
    );
  }
  return lines.join('\n');
}
