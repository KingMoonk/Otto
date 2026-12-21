import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateWhere } from '../src/query/whereEval.mjs';

test('exports evaluateWhere', () => {
  assert.equal(typeof evaluateWhere, 'function');
});
