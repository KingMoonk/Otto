import test from 'node:test';
import assert from 'node:assert/strict';
import { deepClone } from '../src/clone.mjs';

test('clones plain nested objects', () => {
  const orig = { a: 1, b: { c: [2, 3] } };
  const copy = deepClone(orig);
  copy.b.c.push(4);
  assert.deepEqual(orig.b.c, [2, 3]);
});
