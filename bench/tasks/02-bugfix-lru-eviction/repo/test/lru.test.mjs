import test from 'node:test';
import assert from 'node:assert/strict';
import { LruCache } from '../src/lru.mjs';

test('stores and evicts beyond capacity', () => {
  const c = new LruCache(2);
  c.set('a', 1);
  c.set('b', 2);
  c.set('c', 3);
  assert.equal(c.has('a'), false);
  assert.equal(c.get('b'), 2);
  assert.equal(c.get('c'), 3);
});
