import test from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter } from '../src/limiter.mjs';

test('exports createRateLimiter function', () => {
  assert.equal(typeof createRateLimiter, 'function');
});
