import test from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter } from '../src/limiter.mjs';

test('enforces sliding window independently per key', () => {
  let t = 1000;
  const lim = createRateLimiter({ limit: 3, windowMs: 100, now: () => t });

  assert.equal(lim.remaining('u1'), 3);
  assert.equal(lim.allow('u1'), true);
  t = 1040;
  assert.equal(lim.allow('u1'), true);
  t = 1080;
  assert.equal(lim.allow('u1'), true);
  assert.equal(lim.remaining('u1'), 0);
  assert.equal(lim.allow('u1'), false);
  // Different key still allowed
  assert.equal(lim.allow('u2'), true);

  // At t=1100, the hit at t=1000 expires (sliding window, not fixed bucket)
  t = 1100;
  assert.equal(lim.remaining('u1'), 1);
  assert.equal(lim.allow('u1'), true);
  assert.equal(lim.allow('u1'), false);

  // At t=1140, hit at 1040 expires
  t = 1140;
  assert.equal(lim.remaining('u1'), 1);
});

test('reset clears a single key or all keys', () => {
  let t = 0;
  const lim = createRateLimiter({ limit: 1, windowMs: 500, now: () => t });
  assert.equal(lim.allow('a'), true);
  assert.equal(lim.allow('b'), true);
  lim.reset('a');
  assert.equal(lim.remaining('a'), 1);
  assert.equal(lim.remaining('b'), 0);
  lim.reset();
  assert.equal(lim.remaining('b'), 1);
});
