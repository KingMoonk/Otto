import test from 'node:test';
import assert from 'node:assert/strict';
import { matchGlob, filterPaths } from '../src/glob.mjs';

test('exports expected functions', () => {
  assert.equal(typeof matchGlob, 'function');
  assert.equal(typeof filterPaths, 'function');
});
