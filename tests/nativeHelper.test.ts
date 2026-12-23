import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  findNativeHelper,
  runFastSearch,
  runNativeCapture,
  runNativeIndexSync,
  runNativeOrphans,
  runNativeOs,
  runNativeWindows,
} from '../electron/nativeHelper';
import { stopTree, stopTreeSync } from '../electron/stopTree';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-native-'));
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

describe('Rust native helper (otto-helper)', () => {
  it('locates the compiled helper on Windows and runs fast multi-threaded search with glob & skip rules', async () => {
    const ws = path.join(tmpRoot, 'proj');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'src', 'alpha.ts'), 'export function findNeedleHere() { return 42; }\n');
    fs.writeFileSync(path.join(ws, 'src', 'notes.md'), 'findNeedleHere in markdown\n');
    fs.writeFileSync(path.join(ws, 'node_modules', 'pkg', 'ignored.js'), 'findNeedleHere in node_modules\n');
    fs.writeFileSync(path.join(ws, 'src', 'binary.dat'), Buffer.from([0x00, 0x01, 0x02, ...Buffer.from('findNeedleHere')]));

    if (os.platform() === 'win32') {
      expect(findNativeHelper()).toBeTruthy();
    }

    const allHits = await runFastSearch({ root: ws, query: 'findneedlehere', maxHits: 20 });
    expect(allHits).not.toBeNull();
    expect(allHits!.some((l) => l.startsWith('src/alpha.ts:1:'))).toBe(true);
    expect(allHits!.some((l) => l.startsWith('src/notes.md:1:'))).toBe(true);
    // Skips node_modules and binary files
    expect(allHits!.some((l) => l.includes('node_modules'))).toBe(false);
    expect(allHits!.some((l) => l.includes('binary.dat'))).toBe(false);

    const tsOnly = await runFastSearch({ root: ws, query: 'findNeedleHere', glob: '*.ts', maxHits: 20 });
    expect(tsOnly).not.toBeNull();
    expect(tsOnly!.length).toBe(1);
    expect(tsOnly![0]).toContain('src/alpha.ts:1:');
  }, 15_000);

  it('enumerates windows and handles missing-window capture cleanly on Windows', async () => {
    if (os.platform() !== 'win32') return;
    const winOut = await runNativeWindows([process.pid]);
    expect(winOut).not.toBeNull();
    const cap = await runNativeCapture(999_999_999);
    expect(cap).toEqual({ b64: '', uniform: 0, sig: '' });
  }, 15_000);

  it('indexes workspace files/symbols and lists desktop windows natively', async () => {
    if (os.platform() !== 'win32') return;
    const ws = path.join(tmpRoot, 'idx-proj');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, 'src', 'engine.ts'),
      'export interface Job { id: string }\nexport async function runEngine(j: Job) { return j.id; }\n'
    );
    fs.writeFileSync(path.join(ws, 'src', 'helper.py'), 'class Runner:\n    def execute(self):\n        return 1\n');

    const indexed = runNativeIndexSync(ws);
    expect(indexed).not.toBeNull();
    const tsRec = indexed!.find((f) => f.relativePath === 'src/engine.ts');
    expect(tsRec?.symbols.map((s) => s.name)).toEqual(expect.arrayContaining(['Job', 'runEngine']));
    const pyRec = indexed!.find((f) => f.relativePath === 'src/helper.py');
    expect(pyRec?.symbols.map((s) => s.name)).toEqual(expect.arrayContaining(['Runner', 'execute']));

    const listOut = await runNativeOs(['list-windows']);
    expect(listOut).not.toBeNull();

    // Native Win32 Toolhelp32 orphan lookup runs cleanly without spawning PowerShell
    const none = await runNativeOrphans(999_999_999);
    expect(none).toEqual([]);
  }, 15_000);
});

describe('stopping a program with everything it started', () => {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  /** A program that starts one, which starts another. Resolves with all three process numbers. */
  const family = async () => {
    const leaf = 'console.log(process.pid);setInterval(()=>{},1e3)';
    const start = (code: string) => `console.log(process.pid);require('child_process').spawn(process.execPath,['-e',${JSON.stringify(code)}],{stdio:'inherit'});setInterval(()=>{},1e3)`;
    const child = spawn(process.execPath, ['-e', start(start(leaf))], { windowsHide: true });
    let out = '';
    await new Promise<void>((resolve) => child.stdout.on('data', (d) => (out += d).trim().split(/\s+/).length === 3 && resolve()));
    return { child, pids: out.trim().split(/\s+/).map(Number) };
  };

  for (const [name, stop] of [['stopTree', stopTree], ['stopTreeSync', async (pid: number) => stopTreeSync(pid)]] as const) {
    it.runIf(os.platform() === 'win32')(`${name} ends all of them and nothing else`, async () => {
      const [mine, other] = await Promise.all([family(), family()]);
      try {
        await stop(mine.child.pid!);
        expect(mine.pids.filter(alive)).toEqual([]);
        expect(other.pids.filter(alive)).toEqual(other.pids);
      } finally {
        await stopTree(other.child.pid!);
      }
      expect(other.pids.filter(alive)).toEqual([]);
    }, 30_000);
  }

  it.runIf(os.platform() === 'win32')('the helper says so when there is nothing to stop', () => {
    const helper = findNativeHelper()!;
    expect(spawnSync(helper, ['stop', '999999999']).status).toBe(1);
    expect(spawnSync(helper, ['stop', '0']).status).toBe(1);
    expect(spawnSync(helper, ['stop']).status).toBe(1);
  });
});
