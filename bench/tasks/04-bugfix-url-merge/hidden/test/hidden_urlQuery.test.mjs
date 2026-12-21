import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeQueryParams } from '../src/urlQuery.mjs';

test('preserves hash fragments and removes keys set to null or undefined', () => {
  assert.equal(
    mergeQueryParams('https://example.com/docs?tab=api&debug=1#section-2', { debug: null, lang: 'en', old: undefined }),
    'https://example.com/docs?tab=api&lang=en#section-2'
  );
  assert.equal(
    mergeQueryParams('/docs?only=1#top', { only: null }),
    '/docs#top'
  );
});

test('supports repeated array params and keeps untouched repeated params', () => {
  const out = mergeQueryParams('/items?tag=a&tag=b&sort=asc', { filter: ['x', 'y'], sort: 'desc' });
  assert.equal(out, '/items?tag=a&tag=b&sort=desc&filter=x&filter=y');
  const replaced = mergeQueryParams('/items?tag=a&tag=b', { tag: ['c', 'd'] });
  assert.equal(replaced, '/items?tag=c&tag=d');
});
