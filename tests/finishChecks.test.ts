import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { changedSince, checkWebPages, isTestCommand, isTestFile } from '../electron/finishChecks';

function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-finish-'));
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  return dir;
}

describe('page check before finishing', () => {
  it('catches an ES module loaded with a plain <script> (the tip splitter bug)', () => {
    const dir = project({
      'index.html': '<html><body><input id="total"><script src="tip.js"></script></body></html>',
      'tip.js': 'export function splitTip(t, p, n) { return t; }\nwindow.splitTip = splitTip;',
    });
    const issues = checkWebPages(dir, ['tip.js']);
    expect(issues.join('\n')).toMatch(/tip\.js uses import\/export.*plain <script>/);
  });

  it('accepts the same file loaded as a module', () => {
    const dir = project({
      'index.html': '<script type="module" src="tip.js"></script>',
      'tip.js': 'export function splitTip() {}',
    });
    expect(checkWebPages(dir, ['index.html'])).toEqual([]);
  });

  it('finds missing files, syntax errors and ids the page does not have', () => {
    const dir = project({
      'index.html': '<link rel="stylesheet" href="style.css"><div id="out"></div><script src="app.js"></script><script src="gone.js"></script>',
      'app.js': "document.getElementById('out').textContent = 1;\ndocument.querySelector('#result').textContent = 2;",
      'bad.html': '<script>function (</script>',
    });
    const issues = checkWebPages(dir, ['index.html', 'bad.html']).join('\n');
    expect(issues).toMatch(/"style\.css", which does not exist/);
    expect(issues).toMatch(/"gone\.js", which does not exist/);
    expect(issues).toMatch(/#result/);
    expect(issues).not.toMatch(/#out/);
    expect(issues).toMatch(/bad\.html \(inline script\) has a JavaScript syntax error/);
  });

  it('catches broken or extension-less relative imports in module scripts', () => {
    const dir = project({
      'index.html': '<script type="module" src="app.js"></script>',
      'app.js': "import { splitTip } from './tip';\nimport { nope } from './missing.js';\n",
      'tip.js': 'export function splitTip() {}',
    });
    const issues = checkWebPages(dir, ['app.js']).join('\n');
    expect(issues).toMatch(/without the file extension.*"\.\/tip\.js"/);
    expect(issues).toMatch(/imports "\.\/missing\.js", which does not exist/);

    // Once fixed to ./tip.js with no missing import, passes cleanly
    fs.writeFileSync(path.join(dir, 'app.js'), "import { splitTip } from './tip.js';\n");
    expect(checkWebPages(dir, ['app.js'])).toEqual([]);
  });

  it('resolves root-relative asset paths against project root and ignores directory targets without EISDIR', () => {
    const dir = project({
      'pages/index.html': '<link rel="stylesheet" href="/css/app.css"><script src="/js/app.js"></script><script src="js"></script>',
      'css/app.css': 'body { color: white; }',
      'js/app.js': 'console.log("ok");',
    });
    fs.mkdirSync(path.join(dir, 'pages', 'js'), { recursive: true });
    const issues = checkWebPages(dir, ['pages/index.html']);
    expect(issues.some((i) => i.includes('/css/app.css'))).toBe(false);
    expect(issues.some((i) => i.includes('/js/app.js'))).toBe(false);
    expect(issues.some((i) => i.includes('"js"'))).toBe(true);
  });

  it('does not flag ids the code creates itself, or projects with no web files changed', () => {
    const dir = project({
      'index.html': '<script src="a.js"></script>',
      'a.js': "const d = document.createElement('div'); d.id = 'box'; document.body.append(d); document.getElementById('box');",
    });
    expect(checkWebPages(dir, ['a.js'])).toEqual([]);
    expect(checkWebPages(dir, ['main.py'])).toEqual([]);
  });
});

describe('tests before finishing', () => {
  it('knows test files and test commands', () => {
    expect(['test_tip.mjs', 'tests/test_todo.py', 'src/a.test.ts', 'pkg/x_test.go'].every(isTestFile)).toBe(true);
    expect(['tip.js', 'index.html', 'contest.py'].some(isTestFile)).toBe(false);
    expect(['node test_tip.mjs', 'python -m pytest -q', 'npm test', 'npx vitest run'].every(isTestCommand)).toBe(true);
    expect(['node app.js', 'python todo.py list'].some(isTestCommand)).toBe(false);
  });

  it('lists files changed since a time, skipping node_modules', () => {
    const dir = project({ 'a.py': '', 'node_modules/x/i.js': '', 'sub/b.js': '' });
    expect(changedSince(dir, 0).sort()).toEqual(['a.py', 'sub/b.js']);
    expect(changedSince(dir, Date.now() + 60_000)).toEqual([]);
  });
});
