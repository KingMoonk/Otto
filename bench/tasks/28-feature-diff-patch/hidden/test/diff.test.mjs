import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLineDiff, applyLineDiff } from '../src/diff/lineDiff.mjs';

test('exports diff functions', () => {
  assert.equal(typeof computeLineDiff, 'function');
  assert.equal(typeof applyLineDiff, 'function');
});
