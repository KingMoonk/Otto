import test from 'node:test';
import assert from 'node:assert/strict';
import { createTtlMemo } from '../src/cache/ttlMemo.mjs';

test('evicts expired entries on subsequent access and size() check', () => {
  let t = 100;
  let calls = 0;
  const memo = createTtlMemo((k) => ({ k, n: ++calls }), { ttlMs: 50, now: () => t });
  assert.equal(memo('a').n, 1);
  assert.equal(memo('a').n, 1);
  t = 160;
  assert.equal(memo.size(), 0);
  assert.equal(memo('a').n, 2);
});

test('ttlMs=0 disables caching and always recomputes', () => {
  let calls = 0;
  const memo = createTtlMemo(() => ++calls, { ttlMs: 0 });
  assert.equal(memo('x'), 1);
  assert.equal(memo('x'), 2);
  assert.equal(memo.size(), 0);
});
