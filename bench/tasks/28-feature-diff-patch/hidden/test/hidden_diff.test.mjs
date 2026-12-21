import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLineDiff, applyLineDiff } from '../src/diff/lineDiff.mjs';

test('computes minimal LCS diff and round-trips cleanly', () => {
  const oldText = 'a\nb\nc\nd\ne';
  const newText = 'a\nx\nc\nd\ny\ne';
  const ops = computeLineDiff(oldText, newText);
  assert.equal(ops.filter((o) => o.op === 'equal').length, 4);
  assert.equal(applyLineDiff(oldText, ops), newText);
  assert.equal(applyLineDiff('', computeLineDiff('', 'hello')), 'hello');
  assert.equal(applyLineDiff('hello', computeLineDiff('hello', '')), '');
});

test('applyLineDiff throws PatchConflictError on stale context or leftover lines', () => {
  const ops = computeLineDiff('a\nb\nc', 'a\nB\nc');
  assert.throws(
    () => applyLineDiff('a\nCHANGED\nc', ops),
    (err) => err.name === 'PatchConflictError'
  );
  assert.throws(
    () => applyLineDiff('a\nb\nc\nextra', ops),
    (err) => err.name === 'PatchConflictError'
  );
});
