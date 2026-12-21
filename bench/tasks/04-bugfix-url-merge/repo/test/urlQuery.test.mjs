import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeQueryParams } from '../src/urlQuery.mjs';

test('merges simple query parameters', () => {
  assert.equal(mergeQueryParams('/search?q=otto', { page: 2 }), '/search?q=otto&page=2');
});
