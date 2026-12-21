import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuildOrder, affectedTargets } from '../src/graph/planner.mjs';

test('exports planner functions', () => {
  assert.equal(typeof resolveBuildOrder, 'function');
  assert.equal(typeof affectedTargets, 'function');
});
