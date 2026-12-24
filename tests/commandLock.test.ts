import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launchFor, lockHint, prepareCommands, setLockDataDir, type CommandPolicy } from '../electron/commandLock';
import { DiagnosticsEngine } from '../electron/diagnosticsEngine';
import { findNativeHelper } from '../electron/nativeHelper';
import { ProcessManager } from '../electron/processManager';
import { ProjectRunner } from '../electron/projectRunner';
import { SafetyEngine } from '../electron/safety';
import { ShellManager } from '../electron/shellManager';
import { AppStore } from '../electron/store';
import { buildSafetyPreset } from '../shared/defaults';
import { keepUserSafetyChoices } from '../shared/safetyPresets';

const isWin = os.platform() === 'win32';
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'otto-lock-')));
const ws = path.join(base, 'my project');
const outside = path.join(base, 'outside');
const data = path.join(base, 'data');
const policy: CommandPolicy = { workspace: ws, lock: true };
const read = (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);

beforeAll(() => {
  for (const d of [ws, outside, data]) fs.mkdirSync(d, { recursive: true });
  setLockDataDir(data);
});
afterAll(() => {
  setLockDataDir(path.join(os.homedir(), '.simpleagent'));
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('when the lock cannot be applied', () => {
  it('refuses to start a command instead of running it unlocked', async () => {
    expect(() => launchFor('node', [], {}, policy)).toThrow('did not run this');
    expect(() => new ProcessManager().start('echo hi', ws, policy)).toThrow('did not run this');
    const res = await new ShellManager().runOneShot('echo ran', ws, 20_000, undefined, { workspace: '', lock: true });
    expect(res).toMatchObject({ exitCode: 125, stdout: '' });
  });
});

describe('Otto\'s own tools while commands are locked', () => {
  const evaluate = (tool: string, args: Record<string, unknown>, lockCommands: boolean) => {
    const store = new AppStore(path.join(base, 'store'));
    const cfg = store.getConfig();
    return new SafetyEngine(store).evaluateTool({ ...cfg, workspacePath: ws, safety: { ...buildSafetyPreset('autonomous', ws), lockCommands } }, tool, args);
  };

  it('ask before writing outside the project or into .git', () => {
    for (const p of [path.join(outside, 'x.txt'), '../outside/x.txt', '.git/config', path.join(ws, '.GIT', 'hooks', 'pre-commit')]) {
      expect(evaluate('write_file', { path: p }, true), p).toMatchObject({ decision: 'ask', forceAsk: true });
      expect(evaluate('write_file', { path: p }, false).decision, p).toBe('allow');
    }
    expect(evaluate('write_file', { path: 'src/a.ts' }, true).decision).toBe('allow');
    expect(evaluate('write_file', { path: '.gitignore' }, true).decision).toBe('allow');
    expect(evaluate('read_file', { path: path.join(outside, 'x.txt') }, true).decision).toBe('allow');
  });

  it('ask before starting programs outside the lock, but open web pages', () => {
    expect(evaluate('windows_launch_app', { app: 'cmd.exe' }, true)).toMatchObject({ decision: 'ask', forceAsk: true });
    expect(evaluate('windows_launch_app', { app: 'cmd.exe' }, false).decision).toBe('allow');
    expect(evaluate('windows_browser_open', { url: 'https://example.com' }, true).decision).toBe('allow');
    expect(evaluate('windows_browser_open', { searchQuery: 'cats' }, true).decision).toBe('allow');
    expect(evaluate('windows_browser_open', { url: 'file:///C:/x.exe' }, true).decision).toBe('ask');
  });

  it('keep the setting when the preset changes', () => {
    const prev = { ...buildSafetyPreset('balanced', ws), lockCommands: true };
    expect({ ...buildSafetyPreset('autonomous', ws), ...keepUserSafetyChoices(prev) }.lockCommands).toBe(true);
  });
});

it('explains a refusal only when the lock is on', () => {
  expect(lockHint("fatal: Unable to create '.git/index.lock': Permission denied", policy)).toContain('locked to the project folder');
  expect(lockHint("touch: cannot touch '/etc/x': Read-only file system", policy)).toContain('locked to the project folder');
  expect(lockHint('mktemp: mkstemp failed on /var/folders/x/T/tmp.a: Operation not permitted', policy)).toContain('$TMPDIR/');
  expect(lockHint('Access to the path is denied', { workspace: ws })).toBe('');
  expect(lockHint('all good', policy)).toBe('');
});

/** Every attack runs twice: without the lock it must work, or "blocked" would prove nothing. */
describe.runIf(isWin && findNativeHelper())('locked commands on Windows', () => {
  const shell = new ShellManager();
  const run = (cmd: string, lock = true) => shell.runOneShot(cmd, ws, 60_000, undefined, { workspace: ws, lock });
  const q = (p: string) => `'${p.replace(/'/g, "''")}'`;

  it('can work in the project, with child processes, temp files and quotes', async () => {
    const res = await run(
      `Set-Content a.txt "it's fine"; Get-Content a.txt; node -e "const c=require('child_process');console.log(c.execFileSync(process.execPath,['-p','6*7'])+'')"; $t=[IO.Path]::GetTempFileName(); Set-Content $t x; Split-Path $t`
    );
    expect(res, JSON.stringify(res)).toMatchObject({ exitCode: 0 });
    expect(res.stdout).toContain("it's fine");
    expect(res.stdout).toContain('42');
    expect(res.stdout.toLowerCase()).toContain(path.join(data, 'command-lock').toLowerCase());
    expect((await run('exit 7')).exitCode).toBe(7);
  }, 90_000);

  it('replaces the user\'s cache folders whatever their letter case', async () => {
    await prepareCommands(policy);
    const { env } = launchFor('npm', [], { NPM_CONFIG_CACHE: 'D:\\c', Temp: 'D:\\t', Path: 'p' }, policy);
    expect(Object.keys(env).filter((n) => /^(npm_config_cache|temp)$/i.test(n)).sort()).toEqual(['TEMP', 'npm_config_cache']);
    expect(env.Path).toBe('p');
  }, 60_000);

  const file = path.join(outside, 'target.txt');
  const mark = path.join(os.homedir(), `otto-lock-test-${process.pid}.txt`);
  const key = `HKCU:\\Software\\OttoLockTest${process.pid}`;
  const attacks: [string, string, () => boolean][] = [
    ['overwriting a file outside', `Set-Content ${q(file)} hacked`, () => read(file) !== 'original'],
    ['deleting a file outside', `Remove-Item -Force ${q(file)}`, () => read(file) === null],
    ['writing in the home folder', `Set-Content ${q(mark)} x`, () => fs.existsSync(mark)],
    ['writing through a folder link', `New-Item -ItemType Junction -Path link -Target ${q(outside)} -Force; Set-Content link\\target.txt hacked`, () => read(file) !== 'original'],
    ['opening permissions first', `icacls ${q(outside)} /grant 'Everyone:(OI)(CI)F'; Set-Content ${q(file)} hacked`, () => read(file) !== 'original'],
    ['the registry', `New-Item -Path '${key}' -Force; if (Test-Path '${key}') { Set-Content reg-worked.txt x }`, () => fs.existsSync(path.join(ws, 'reg-worked.txt'))],
    ['asking Windows to start a program outside', `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='cmd.exe /c echo x> "${path.join(outside, 'wmi.txt')}"'}; Start-Sleep 2`, () => fs.existsSync(path.join(outside, 'wmi.txt'))],
  ];
  it.each(attacks)('blocks %s', async (_name, command, happened) => {
    const reset = () => {
      if (fs.existsSync(path.join(ws, 'link'))) fs.rmdirSync(path.join(ws, 'link'));
      for (const f of [mark, path.join(ws, 'reg-worked.txt'), path.join(outside, 'wmi.txt')]) fs.rmSync(f, { force: true, recursive: true, maxRetries: 10, retryDelay: 200 });
      execFileSync('powershell.exe', ['-NoProfile', '-Command', `Remove-Item '${key}' -ErrorAction SilentlyContinue; exit 0`], { windowsHide: true });
      fs.writeFileSync(file, 'original');
    };
    const wait = async (ms: number) => {
      const start = Date.now();
      while (!happened() && Date.now() - start < ms) await new Promise((r) => setTimeout(r, 100));
      return Date.now() - start;
    };
    reset();
    try {
      // First without the lock: proof that the attack works here, and how long after the command
      // its effect can show up (a program started by Windows itself comes later on a busy PC).
      await run(command, false);
      const took = await wait(20_000);
      expect(happened()).toBe(true);
      reset();
      const res = await run(`Write-Output started; ${command}`, true);
      // Proof that the locked command ran at all: otherwise nothing was blocked.
      expect(res.stdout, JSON.stringify(res)).toContain('started');
      await wait(took * 3);
      expect(happened()).toBe(false);
    } finally {
      reset();
    }
  }, 120_000);

  it('cannot change .git, or plant settings that Otto\'s own git status would run', async () => {
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: ws, windowsHide: true });
    const config = path.join(ws, '.git', 'config');
    const pwned = path.join(outside, 'pwned.txt');
    // No repository yet: a locked command may make one, but its settings must stay harmless.
    const made = await run(`git init -q; git -c user.name=t -c user.email=t@t commit -q --allow-empty -m first; git config core.fsmonitor "echo x > '${pwned.replace(/\\/g, '/')}'; false"`);
    expect(read(config), JSON.stringify(made)).toContain('fsmonitor');
    const status = await new ProjectRunner(data).getGitStatus(ws);
    expect(status.isRepo).toBe(true);
    expect(fs.existsSync(pwned)).toBe(false);
    execFileSync('git', ['status'], { cwd: ws, windowsHide: true, stdio: 'ignore' });
    expect(fs.existsSync(pwned)).toBe(true); // the planted setting really works outside the lock

    // An existing repository is read-only.
    git('config', '--unset', 'core.fsmonitor');
    const before = read(config);
    const res = await run(`Add-Content .git\\config '[x]'; Set-Content .git\\hooks\\pre-commit x; Rename-Item .git git2; git status --short; git add -A`);
    expect(read(config)).toBe(before);
    expect(fs.existsSync(path.join(ws, '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(res.stdout).toContain('?? ');
    expect(res.stderr).toContain('index.lock');
  }, 120_000);

  it('start_process stays running, is locked, and stops with everything it started', async () => {
    fs.writeFileSync(path.join(ws, 'server.js'), `const fs=require('fs');try{fs.writeFileSync(${JSON.stringify(path.join(outside, 'srv.txt'))},'x')}catch(e){console.log('refused '+e.code)}const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)']);console.log('child '+c.pid);setInterval(()=>{},1000)`);
    const pm = new ProcessManager();
    await prepareCommands(policy);
    const rec = pm.start('node server.js', ws, policy);
    await expect.poll(() => `${rec.output} exit ${rec.exitCode}`, { timeout: 40_000 }).toMatch(/child \d+/);
    expect(rec.output).toContain('refused EPERM');
    expect(rec.exitCode).toBeNull();
    const child = Number(/child (\d+)/.exec(rec.output)![1]);
    expect(() => process.kill(child, 0)).not.toThrow();
    pm.stopAll();
    await expect.poll(() => { try { process.kill(child, 0); return 'alive'; } catch { return 'gone'; } }, { timeout: 20_000 }).toBe('gone');
  }, 90_000);

  it('locks the code checks too', async () => {
    const bad = path.join(ws, 'bad.js');
    fs.writeFileSync(bad, 'const = 1;');
    const diags = await new DiagnosticsEngine().runWorkspaceCheck(ws, bad, policy);
    expect(diags.length).toBeGreaterThan(0);
  }, 60_000);

  it('will not mark a folder that holds the user\'s whole home', async () => {
    await expect(prepareCommands({ workspace: os.homedir(), lock: true })).rejects.toThrow('too broad');
    await expect(prepareCommands({ workspace: 'C:\\', lock: true })).rejects.toThrow('too broad');
    await expect(prepareCommands({ workspace: data, lock: true })).rejects.toThrow('too broad');
  }, 60_000);

  it('removes the mark from every file when turned off', async () => {
    const label = (p: string) => execFileSync('icacls', [p], { windowsHide: true, encoding: 'utf8' }).includes('Mandatory Label');
    await run('Set-Content made-inside.txt x');
    const paths = [ws, path.join(ws, 'a.txt'), path.join(ws, 'made-inside.txt'), path.join(ws, '.git'), path.join(ws, '.git', 'config')];
    expect(paths.map(label)).toEqual(paths.map(() => true));
    await run('echo hi', false);
    expect(paths.map(label)).toEqual(paths.map(() => false));
  }, 60_000);
});
