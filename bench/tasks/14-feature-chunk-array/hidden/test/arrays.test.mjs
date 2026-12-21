import test from 'node:test';
import assert from 'node:assert/strict';
import { chunk, flattenDepth } from '../src/arrays.mjs';

test('exports functions', () => {
  assert.equal(typeof chunk, 'function');
  assert.equal(typeof flattenDepth, 'function');
});
