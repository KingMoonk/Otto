import test from 'node:test';
import assert from 'node:assert/strict';
import { slugify } from '../src/slug.mjs';

test('slugifies simple words', () => {
  assert.equal(slugify('Hello World'), 'hello-world');
});
