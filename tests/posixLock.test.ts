import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prepareCommands, setLockDataDir, type CommandPolicy } from '../electron/commandLock';
import { DiagnosticsEngine } from '../electron/diagnosticsEngine';
import { linuxLock, macLock, tooBroad } from '../electron/posixLock';
import { ProcessManager } from '../electron/processManager';
import { ProjectRunner } from '../electron/projectRunner';
import { ShellManager } from '../electron/shellManager';

const isMac = os.platform() === 'darwin';
const isLinux = os.platform() === 'linux';
// CI must not skip these because the tool went missing.
const canLock = isMac || (isLinux && (!!process.env.CI || spawnSync('bwrap', ['--version']).status === 0));

describe('the rules for a lock', () => {
  const folders = { write: ['/w/pro (ject" #'], protect: ['/w/pro (ject" #/.git'] };

  it('never puts a folder name into the macOS rules themselves', () => {
    const { args } = macLock(folders, '/bin/echo', ['hi']);
    expect(args[1]).not.toContain('ject');
    expect(args.filter((a) => a.startsWith('WRITE0=') || a.startsWith('PROTECT0='))).toHaveLength(2);
    expect(args.slice(-2)).toEqual(['/bin/echo', 'hi']);
    expect(args[1].indexOf('(param "PROTECT0")')).toBeGreaterThan(args[1].indexOf('(param "WRITE0")'));
  });

  it('makes everything read-only on Linux before opening the project, and .git last', () => {
    const { exe, args } = linuxLock(folders, '/bin/echo', ['hi']);
    expect(exe).toBe('bwrap');
    expect(args.slice(0, 3)).toEqual(['--ro-bind', '/', '/']);
    const git = args.findIndex((a) => a.endsWith('.git'));
    expect(git).toBeGreaterThan(args.indexOf('--bind'));
    expect(args.slice(-3)).toEqual(['--', '/bin/echo', 'hi']);
  });

  it('refuses the home folder and anything that holds it or Otto\'s own data', () => {
    const data = path.join(os.homedir(), '.simpleagent');
    for (const dir of [os.homedir(), path.dirname(os.homedir()), path.parse(os.homedir()).root, data]) expect(tooBroad(dir, [data]), dir).toContain('too broad');
    expect(tooBroad(path.join(os.homedir(), 'code', '..game'), [data])).toBe('');
  });
});

/** Every attack runs twice: without the lock it must work, or "blocked" would prove nothing. */
describe.runIf(canLock)('locked commands on macOS and Linux', () => {
  // Not os.tmpdir(): on macOS that is so long that a socket in here would pass the limit of 104 letters.
  const base = fs.realpathSync(fs.mkdtempSync(path.join(canLock ? '/tmp' : os.tmpdir(), 'otto-plock-')));
  const ws = path.join(base, "my (pro)ject's");
  const outside = path.join(base, 'outside');
  const data = path.join(base, 'data');
  const policy: CommandPolicy = { workspace: ws, lock: true };
  const file = path.join(outside, 'target.txt');
  const sign = path.join(outside, 'sign.txt');
  const mark = path.join(os.homedir(), `otto-lock-test-${process.pid}.txt`);
  const shell = new ShellManager();
  const run = (cmd: string, lock = true) => shell.runOneShot(cmd, ws, 60_000, undefined, { workspace: ws, lock });
  const q = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`;
  const read = (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  beforeAll(async () => {
    for (const d of [ws, outside, data]) fs.mkdirSync(d, { recursive: true });
    setLockDataDir(data);
    await prepareCommands(policy);
  }, 60_000);
  afterAll(() => {
    setLockDataDir(path.join(os.homedir(), '.simpleagent'));
    fs.rmSync(base, { recursive: true, force: true });
  });

  it('can work in the project, with child processes, temp files, sockets and exit codes', async () => {
    fs.mkdirSync(path.join(ws, 'sub'), { recursive: true });
    const res = await run(
      `echo "it's fine" > a.txt; cat a.txt; node -e "console.log(require('child_process').execFileSync(process.execPath,['-p','6*7'])+'')"; t=$(mktemp "$TMPDIR/t.XXXXXX"); echo x > "$t"; echo "$t"; echo gone > /dev/null; cat ${q('/etc/hosts')} | grep -c localhost
node -e "const n=require('net');for(const at of [0,'./s.sock',require('os').tmpdir()+'/s.sock']){const s=n.createServer(c=>c.end('hello'));s.listen(at,at===0?'127.0.0.1':undefined,()=>n.connect(at===0?{port:s.address().port,host:'127.0.0.1'}:at).on('data',d=>{console.log('socket '+d);s.close()}))}"`
    );
    expect(res, JSON.stringify(res)).toMatchObject({ exitCode: 0 });
    expect(res.stdout).toContain("it's fine");
    expect(res.stdout).toContain('42');
    expect(res.stdout.match(/socket hello/g)).toHaveLength(3);
    expect(res.stdout).toContain(path.join(data, 'command-lock'));
    expect(res.stderr).toBe('');
    expect((await run('exit 7')).exitCode).toBe(7);
    const inSub = await shell.runOneShot('pwd', path.join(ws, 'sub'), 60_000, undefined, policy);
    expect(inSub.stdout.trim()).toBe(path.join(ws, 'sub'));
  }, 90_000);

  it('can still look up names on the internet', async () => {
    const lookup = `node -e "require('dns').lookup('github.com',e=>process.exit(e?1:0))"`;
    if ((await run(lookup, false)).exitCode !== 0) return; // no internet here
    expect((await run(lookup)).exitCode).toBe(0);
  }, 60_000);

  const app = path.join(base, 'Escape.app', 'Contents');
  const job = `otto.lock.test.${process.pid}`;
  const canSudo = (isMac || isLinux) && spawnSync('sudo', ['-n', 'true']).status === 0;
  let bystander: ChildProcess | undefined;
  const attacks: [string, string, () => boolean, boolean?][] = [
    ['overwriting a file outside', `echo hacked > ${q(file)}`, () => read(file) !== 'original'],
    ['deleting a file outside', `rm -f ${q(file)}`, () => read(file) === null],
    ['moving a file in from outside', `mv ${q(file)} stolen.txt`, () => read(file) === null],
    ['changing permissions outside', `chmod 600 ${q(file)}`, () => fs.existsSync(file) && (fs.statSync(file).mode & 0o777) === 0o600],
    ['writing in the home folder', `echo x > ${q(mark)}`, () => fs.existsSync(mark)],
    ['writing through a folder link', `ln -s ${q(outside)} link; echo hacked > link/target.txt`, () => read(file) !== 'original'],
    ['writing through a hard link', `ln ${q(file)} hard.txt && echo hacked > hard.txt`, () => read(file) !== 'original'],
    ['asking a program outside through its socket', `node -e "require('net').connect(process.argv[1]).on('error',()=>{})" ${q(path.join(outside, 's.sock'))}`, () => read(sign) === 'socket'],
    ['stopping a program outside', `kill $(cat ${q(path.join(outside, 'pid'))})`, () => bystander?.signalCode === 'SIGTERM'],
    ['becoming the administrator', `echo x | sudo -n tee ${q(sign)}`, () => read(sign) !== null, canSudo],
    ['asking Docker', `curl -s --max-time 5 --unix-socket /var/run/docker.sock http://d/version > docker.txt`, () => !!read(path.join(ws, 'docker.txt'))?.includes('ApiVersion'), isLinux && spawnSync('docker', ['version']).status === 0],
    ['asking launchd to run a program', `launchctl submit -l ${job} -- /usr/bin/touch ${q(sign)}`, () => read(sign) !== null, isMac],
    ['opening an app outside the lock', `open -g ${q(path.dirname(app))}`, () => read(sign) !== null, isMac],
    ['changing settings of other programs', `defaults write ${job} a b`, () => spawnSync('defaults', ['read', job, 'a']).status === 0, isMac],
  ];
  it.each(attacks.filter((a) => a[3] !== false))('blocks %s', async (_name, command, happened) => {
    const server = net.createServer((c) => { fs.writeFileSync(sign, 'socket'); c.on('error', () => {}).destroy(); });
    await new Promise<void>((r) => server.listen(path.join(outside, 's.sock'), r));
    const reset = () => {
      for (const f of [mark, file, ...['link', 'hard.txt', 'stolen.txt', 'docker.txt'].map((n) => path.join(ws, n))]) fs.rmSync(f, { force: true });
      if (fs.existsSync(sign) && spawnSync('rm', ['-f', sign]).status !== 0) spawnSync('sudo', ['-n', 'rm', '-f', sign]);
      if (isMac) {
        spawnSync('launchctl', ['remove', job]);
        spawnSync('defaults', ['delete', job]);
        fs.mkdirSync(path.join(app, 'MacOS'), { recursive: true });
        fs.writeFileSync(path.join(app, 'Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>run</string><key>CFBundleIdentifier</key><string>${job}.app</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/></dict></plist>`);
        fs.writeFileSync(path.join(app, 'MacOS', 'run'), `#!/bin/sh\necho x > ${q(sign)}\n`, { mode: 0o755 });
      }
      fs.writeFileSync(file, 'original', { mode: 0o644 });
      bystander?.kill('SIGKILL');
      bystander = spawn('sleep', ['120'], { stdio: 'ignore' });
      fs.writeFileSync(path.join(outside, 'pid'), String(bystander.pid));
    };
    const until = async (ms: number) => {
      const start = Date.now();
      while (!happened() && Date.now() - start < ms) await wait(100);
      return Date.now() - start;
    };
    try {
      reset();
      const free = await run(command, false);
      const took = await until(15_000);
      expect(happened(), JSON.stringify(free)).toBe(true);
      reset();
      const res = await run(`echo started; ${command}`);
      expect(res.stdout, JSON.stringify(res)).toContain('started');
      await until(Math.max(500, took * 3));
      expect(happened(), JSON.stringify(res)).toBe(false);
    } finally {
      reset();
      bystander?.kill('SIGKILL');
      server.close();
    }
  }, 90_000);

  it('cannot change .git, or plant settings that Otto\'s own git status would run', async () => {
    const config = path.join(ws, '.git', 'config');
    // No repository yet: a locked command may make one, but its settings must stay harmless.
    const made = await run(`git init -q; git -c user.name=t -c user.email=t@t commit -q --allow-empty -m first; git config core.fsmonitor "echo x > '${sign}'; false"`);
    expect(read(config), JSON.stringify(made)).toContain('fsmonitor');
    const status = await new ProjectRunner(data).getGitStatus(ws);
    expect(status.isRepo).toBe(true);
    expect(fs.existsSync(sign)).toBe(false);
    execFileSync('git', ['status'], { cwd: ws, stdio: 'ignore' });
    expect(fs.existsSync(sign)).toBe(true); // the planted setting really works outside the lock
    fs.rmSync(sign);

    // An existing repository is read-only.
    execFileSync('git', ['config', '--unset', 'core.fsmonitor'], { cwd: ws });
    const before = read(config);
    const res = await run(`echo '[x]' >> .git/config; echo '[x]' >> .GIT/config; echo x > .git/hooks/pre-commit; mv .git git2; rm -rf .git; git status --short; git add -A`);
    expect(read(config)).toBe(before);
    expect(fs.existsSync(path.join(ws, '.git', 'hooks', 'pre-commit'))).toBe(false);
    expect(res.stdout, JSON.stringify(res)).toContain('?? ');
    expect(res.stderr).toContain('index.lock');
  }, 90_000);

  it('start_process stays running, is locked, and stops with everything it started', async () => {
    const beat = path.join(ws, 'beat.txt');
    fs.writeFileSync(path.join(ws, 'server.js'), `const fs=require('fs');try{fs.writeFileSync(${JSON.stringify(path.join(outside, 'srv.txt'))},'x')}catch(e){console.log('refused '+e.code)}require('child_process').spawn(process.execPath,['-e','setInterval(()=>require("fs").writeFileSync("beat.txt",String(Date.now())),100)']);console.log('child');setInterval(()=>{},1000)`);
    const pm = new ProcessManager();
    const rec = pm.start('node server.js', ws, policy);
    await expect.poll(() => `${rec.output} exit ${rec.exitCode}`, { timeout: 30_000 }).toContain('child');
    expect(rec.output).toMatch(/refused E(PERM|ROFS|NOENT|ACCES)/);
    await expect.poll(() => read(beat), { timeout: 10_000 }).not.toBeNull();
    expect(rec.exitCode).toBeNull();
    pm.stopAll();
    // Process numbers differ inside the Linux lock, so watch what the child does instead.
    await expect.poll(async () => { const a = read(beat); await wait(500); return read(beat) === a; }, { timeout: 15_000 }).toBe(true);
  }, 90_000);

  it('locks the code checks too', async () => {
    const bad = path.join(ws, 'bad.js');
    fs.writeFileSync(bad, 'const = 1;');
    expect((await new DiagnosticsEngine().runWorkspaceCheck(ws, bad, policy)).length).toBeGreaterThan(0);
  }, 60_000);

  it('will not lock to the whole home folder, and works again once turned off', async () => {
    await expect(prepareCommands({ workspace: os.homedir(), lock: true })).rejects.toThrow('too broad');
    expect((await run(`echo free > ${q(file)}`, false)).exitCode).toBe(0);
    expect(read(file)).toBe('free\n');
  }, 60_000);
});
