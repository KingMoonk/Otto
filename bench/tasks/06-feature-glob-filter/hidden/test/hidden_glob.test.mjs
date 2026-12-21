import test from 'node:test';
import assert from 'node:assert/strict';
import { matchGlob, filterPaths } from '../src/glob.mjs';

test('matches *, **, and ? across nested and zero-depth segments', () => {
  assert.equal(matchGlob('src/a.js', 'src/*.js'), true);
  assert.equal(matchGlob('src/deep/a.js', 'src/*.js'), false);
  assert.equal(matchGlob('src/a.js', 'src/**/*.js'), true);
  assert.equal(matchGlob('src/deep/nested/a.js', 'src/**/*.js'), true);
  assert.equal(matchGlob('src/v1.ts', 'src/v?.ts'), true);
  assert.equal(matchGlob('src/v10.ts', 'src/v?.ts'), false);
  assert.equal(matchGlob('src\\win\\file.ts', 'src/**/*.ts'), true);
});

test('applies ordered include and negation rules', () => {
  const files = [
    'src/index.ts',
    'src/app.test.ts',
    'src/special.test.ts',
    'dist/index.js',
    'README.md',
  ];
  const out = filterPaths(files, ['src/**/*.ts', '!**/*.test.ts', 'src/special.test.ts']);
  assert.deepEqual(out, ['src/index.ts', 'src/special.test.ts']);
});
