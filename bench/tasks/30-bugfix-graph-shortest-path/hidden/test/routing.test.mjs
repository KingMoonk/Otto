import test from 'node:test';
import assert from 'node:assert/strict';
import { findShortestPath } from '../src/routing/pathFinder.mjs';

test('finds direct single-hop path', () => {
  const res = findShortestPath([{ from: 'A', to: 'B', weight: 5 }], 'A', 'B');
  assert.deepEqual(res, { path: ['A', 'B'], cost: 5 });
});
