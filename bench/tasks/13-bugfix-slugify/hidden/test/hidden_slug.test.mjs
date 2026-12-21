import test from 'node:test';
import assert from 'node:assert/strict';
import { slugify } from '../src/slug.mjs';

test('strips diacritics, collapses separators, and trims hyphens', () => {
  assert.equal(slugify('Café Crème & Brûlée!'), 'cafe-creme-brulee');
  assert.equal(slugify('  ---Hello___World---  '), 'hello-world');
  assert.equal(slugify('Node.js v24: Fast!'), 'node-js-v24-fast');
  assert.equal(slugify('!!!   ---'), '');
});
