import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { findNativeHelper } from '../electron/nativeHelper';
import { plainGlobs, searchWorkspace } from '../electron/workspaceSearch';

let native = true;
vi.mock('../electron/nativeHelper', async (original) => {
  const real = await original<typeof import('../electron/nativeHelper')>();
  return { ...real, runFastSearch: (o: Parameters<typeof real.runFastSearch>[0]) => (native ? real.runFastSearch(o) : Promise.resolve(null)) };
});

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-search-'));
beforeAll(() => {
  const files: Record<string, string> = {
    'src/arrays.mjs': 'export function chunk(list) {}\nexport const flattenDepth = 1;\nconsole.log("a.b");\n',
    'src/view.tsx': 'const status = "pending";\n',
    'test/arrays.test.mjs': "import '../src/arrays.mjs';\n",
    'main.ts': 'run();\n',
    'node_modules/p/chunk.test.mjs': 'chunk\n',
  };
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(ws, f)), { recursive: true });
    fs.writeFileSync(path.join(ws, f), text);
  }
});
afterAll(() => fs.rmSync(ws, { recursive: true, force: true }));

it('turns every way to write a file filter into plain patterns', () => {
  expect(plainGlobs('.ts')).toEqual(['*.ts']);
  expect(plainGlobs('py')).toEqual(['*.py']);
  expect(plainGlobs('*.{ts,tsx}')).toEqual(['*.ts', '*.tsx']);
  expect(plainGlobs('.js, *.mjs')).toEqual(['*.js', '*.mjs']);
  expect(plainGlobs('**/*.ts')).toEqual(['*.ts']);
  expect(plainGlobs('src/**/*.ts')).toEqual(['src/**/*.ts', 'src/*.ts']);
  expect(plainGlobs('main.ts')).toEqual(['main.ts']);
  for (const all of ['', '*', '**', '**/*']) expect(plainGlobs(all)).toEqual([]);
});

describe.each([['native', true], ['without the native helper', false]])('search, %s', (_name, isNative) => {
  const find = (query: string, glob = '') => {
    native = isNative;
    return searchWorkspace(ws, query, glob);
  };
  if (isNative && !findNativeHelper()) return;

  it('finds the text as written before trying it as a pattern', async () => {
    expect(await find('console.log("a.b")')).toBe('src/arrays.mjs:3: console.log("a.b");');
    expect(await find('CHUNK(')).toBe('src/arrays.mjs:1: export function chunk(list) {}');
  });
  it('takes patterns', async () => {
    expect(await find('chunk|flattenDepth')).toBe('src/arrays.mjs:1: export function chunk(list) {}\nsrc/arrays.mjs:2: export const flattenDepth = 1;');
    expect(await find('status.*pending')).toContain('src/view.tsx:1:');
    expect(await find('(?<=const )status')).toContain('src/view.tsx:1:'); // only JavaScript knows this kind
  });
  it('looks at file names when no text matches', async () => {
    for (const q of ['arrays.test', '\\.test\\.mjs$', '*.test.mjs', 'arrays.*test', '\\.test\\.(mjs|js)'])
      expect(await find(q), q).toBe(`No file contains "${q}", but these file names match:\ntest/arrays.test.mjs`);
  });
  it('filters files however the filter is written', async () => {
    for (const g of ['.tsx', 'tsx', '*.{ts,tsx}', 'src/**/*.tsx', '**/*.tsx']) expect(await find('status', g), g).toContain('src/view.tsx:1:');
    expect(await find('run', '**/*.ts')).toContain('main.ts:1:');
    expect(await find('status', '.mjs')).toBe('No matches found for "status", neither in the text nor in the names of files (only looked at .mjs).');
  });
  it('survives broken and endless patterns', async () => {
    expect(await find('foo(')).toMatch(/^No matches found/);
    expect(await find('*')).not.toMatch(/node_modules/);
    fs.writeFileSync(path.join(ws, 'long.txt'), `${'a'.repeat(60)}!\n`);
    expect(await find('(a+)+$')).toBeTypeOf('string');
    fs.rmSync(path.join(ws, 'long.txt'));
  }, 15_000);
});
