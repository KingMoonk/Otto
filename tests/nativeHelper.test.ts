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
