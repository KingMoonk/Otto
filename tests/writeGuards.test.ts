import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AppStore } from '../electron/store';
import { SafetyEngine } from '../electron/safety';
import { computeSnippetEdit, reindentReplacementForFuzzyMatch, ToolEngine } from '../electron/toolEngine';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-write-guards-'));
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

describe('write_file guards', () => {
  const ws = path.join(tmpRoot, 'proj');
  fs.mkdirSync(ws, { recursive: true });
  const store = new AppStore(path.join(tmpRoot, 'store'));
  const stub = {} as never;
  const checkpoints = { captureBeforeEdit: () => {} } as never;
  const te = new ToolEngine(store, new SafetyEngine(store), stub, stub, stub, stub, stub, stub, stub, checkpoints, () => {}, () => {}, () => {});
  const cfg = { ...store.getConfig(), workspacePath: ws };
  const def = store.getAllTools().find((t) => t.name === 'write_file')!;

  it('refuses to shrink a program to a sliver once, then allows the same write again', async () => {
    const file = path.join(ws, 'game.py');
    const program = Array.from({ length: 80 }, (_, i) => `value_${i} = compute(${i})  # line ${i}`).join('\n');
    fs.writeFileSync(file, program);
    const run = 'cd f9; .venv\\Scripts\\python.exe game.py\n';
    const first = await te.executeTool(cfg, def, { path: 'game.py', content: run }, true);
    expect(first.result).toMatch(/^Edit failed: this would replace game\.py/);
    expect(fs.readFileSync(file, 'utf8')).toBe(program);
    const again = await te.executeTool(cfg, def, { path: 'game.py', content: run }, true);
    expect(again.result).toMatch(/^Wrote/);
    expect(fs.readFileSync(file, 'utf8')).toBe(run);
  });
});

describe('edits while the program runs', () => {
  const ws = path.join(tmpRoot, 'live');
  fs.mkdirSync(ws, { recursive: true });
  const store = new AppStore(path.join(tmpRoot, 'store2'));
  const stub = {} as never;
  const checkpoints = { captureBeforeEdit: () => {} } as never;
  const te = new ToolEngine(store, new SafetyEngine(store), stub, stub, stub, stub, stub, stub, stub, checkpoints, () => {}, () => {}, () => {});
  const cfg = { ...store.getConfig(), workspacePath: ws };
  const def = store.getAllTools().find((t) => t.name === 'write_file')!;

  it('says a running program still shows the old code', async () => {
    (te as unknown as { processes: { list: () => unknown[] } }).processes.list = () => [{ id: 'p1', cwd: ws, exitCode: null }];
    const res = await te.executeTool(cfg, def, { path: 'main.js', content: 'console.log(1)\n' }, true);
    expect(res.result).toContain('p1 is still running the code from before this change');
    (te as unknown as { processes: { list: () => unknown[] } }).processes.list = () => [{ id: 'p1', cwd: ws, exitCode: 0 }];
    const res2 = await te.executeTool(cfg, def, { path: 'main.js', content: 'console.log(2)\n' }, true);
    expect(res2.result).not.toContain('still running');
  });
});

describe('indentation-preserving fuzzy edit_file', () => {
  it('preserves real file indentation when line-trimmed match hits an unindented target', () => {
    const py = 'class Calc:\n    def add(self, a, b):\n        return a + b\n';
    const res = computeSnippetEdit(py, {
      target: 'def add(self, a, b):\n    return a + b',
      replacement: 'def add(self, a, b):\n    return a + b + 1',
    });
    expect('error' in res).toBe(false);
    if (!('error' in res)) {
      expect(res.updated).toBe('class Calc:\n    def add(self, a, b):\n        return a + b + 1\n');
    }
  });

  it('does not double-indent if replacement already matches the file indentation', () => {
    const out = reindentReplacementForFuzzyMatch('    return a + b', 'return a + b', '    return a * b');
    expect(out).toBe('    return a * b');
  });

  it('uses startLine hint to disambiguate repeated snippets', () => {
    const src = 'function a() {\n  return 0;\n}\n\nfunction b() {\n  return 0;\n}\n';
    const res = computeSnippetEdit(src, {
      target: '  return 0;',
      replacement: '  return 42;',
      startLine: 6,
    });
    expect('error' in res).toBe(false);
    if (!('error' in res)) {
      expect(res.updated).toBe('function a() {\n  return 0;\n}\n\nfunction b() {\n  return 42;\n}\n');
    }
  });
});
