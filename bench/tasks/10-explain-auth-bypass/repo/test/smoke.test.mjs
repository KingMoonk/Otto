import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/router.mjs';

test('serves public route', () => {
  const res = handleRequest({ path: '/health', headers: {} });
  assert.equal(res.status, 200);
});
