import test from 'node:test';
import assert from 'node:assert/strict';
import { LruCache } from '../src/lru.mjs';

test('get refreshes recency so least-recently-used key is evicted', () => {
  const c = new LruCache(2);
  c.set('a', 1);
  c.set('b', 2);
  assert.equal(c.get('a'), 1);
  c.set('c', 3);
  assert.equal(c.has('b'), false);
  assert.equal(c.get('a'), 1);
  assert.equal(c.get('c'), 3);
});

test('updating existing key at capacity refreshes recency without evicting another key', () => {
  const c = new LruCache(2);
  c.set('a', 1);
  c.set('b', 2);
  c.set('a', 10);
  assert.equal(c.size, 2);
  assert.equal(c.has('b'), true);
  c.set('c', 3);
  assert.equal(c.has('b'), false);
  assert.equal(c.get('a'), 10);
  assert.equal(c.get('c'), 3);
});

test('stores falsy values (0, false, undefined, null) accurately', () => {
  const c = new LruCache(3);
  c.set('zero', 0);
  c.set('nil', null);
  c.set('undef', undefined);
  assert.equal(c.get('zero'), 0);
  assert.equal(c.get('nil'), null);
  assert.equal(c.has('undef'), true);
  c.set('extra', 1);
  assert.equal(c.has('undef'), false);
});
