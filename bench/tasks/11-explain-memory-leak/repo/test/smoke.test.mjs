import test from 'node:test';
import assert from 'node:assert/strict';
import { runWithCancel } from '../src/workerPool.mjs';

test('runs successful job', async () => {
  const out = await runWithCancel(async () => 42, 'j1');
  assert.equal(out, 42);
});
