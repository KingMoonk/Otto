import test from 'node:test';
import assert from 'node:assert/strict';
import { chunk, flattenDepth } from '../src/arrays.mjs';

test('chunk splits evenly and unevenly and validates size', () => {
  const src = [1, 2, 3, 4, 5];
  assert.deepEqual(chunk(src, 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunk([], 3), []);
  assert.deepEqual(src, [1, 2, 3, 4, 5]);
  assert.throws(() => chunk([1, 2], 0), RangeError);
  assert.throws(() => chunk([1, 2], -2), RangeError);
  assert.throws(() => chunk([1, 2], 1.5), RangeError);
});

test('flattenDepth respects depth 0, 1, 2, and Infinity', () => {
  const nested = [1, [2, [3, [4]]]];
  assert.deepEqual(flattenDepth(nested, 0), [1, [2, [3, [4]]]]);
  assert.deepEqual(flattenDepth(nested, 1), [1, 2, [3, [4]]]);
  assert.deepEqual(flattenDepth(nested, 2), [1, 2, 3, [4]]);
  assert.deepEqual(flattenDepth(nested, Infinity), [1, 2, 3, 4]);
});
