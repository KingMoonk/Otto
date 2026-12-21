import test from 'node:test';
import assert from 'node:assert/strict';
import { createConcurrencyQueue } from '../src/queue.mjs';

test('exports createConcurrencyQueue', () => {
  assert.equal(typeof createConcurrencyQueue, 'function');
});
