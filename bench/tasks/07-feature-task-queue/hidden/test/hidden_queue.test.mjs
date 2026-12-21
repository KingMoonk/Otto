import test from 'node:test';
import assert from 'node:assert/strict';
import { createConcurrencyQueue } from '../src/queue.mjs';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

test('caps concurrency, isolates rejections, and resolves onIdle', async () => {
  const q = createConcurrencyQueue(2);
  let active = 0;
  let peak = 0;

  const mk = (val, fail = false) =>
    q.add(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await delay(25);
      active -= 1;
      if (fail) throw new Error('boom:' + val);
      return val * 2;
    });

  const p1 = mk(1);
  const p2 = mk(2, true);
  const p3 = mk(3);
  const p4 = mk(4);

  assert.equal(q.pending, 2);
  assert.equal(q.size, 2);

  const results = await Promise.allSettled([p1, p2, p3, p4]);
  await q.onIdle();

  assert.equal(peak, 2);
  assert.equal(q.pending, 0);
  assert.equal(q.size, 0);
  assert.deepEqual(
    results.map((r) => (r.status === 'fulfilled' ? r.value : r.reason.message)),
    [2, 'boom:2', 6, 8]
  );
});
