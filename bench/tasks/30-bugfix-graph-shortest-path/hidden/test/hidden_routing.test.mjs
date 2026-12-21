import test from 'node:test';
import assert from 'node:assert/strict';
import { findShortestPath } from '../src/routing/pathFinder.mjs';

test('picks lowest total weight over fewer hops and skips disabled edges', () => {
  const edges = [
    { from: 'A', to: 'D', weight: 50 },
    { from: 'A', to: 'B', weight: 2 },
    { from: 'B', to: 'C', weight: 3 },
    { from: 'C', to: 'D', weight: 4 },
    { from: 'A', to: 'D', weight: 1, disabled: true },
  ];
  assert.deepEqual(findShortestPath(edges, 'A', 'D'), {
    path: ['A', 'B', 'C', 'D'],
    cost: 9,
  });
});

test('breaks equal-cost ties lexicographically by node path and returns null when unreachable', () => {
  const edges = [
    { from: 'S', to: 'Z', weight: 5 },
    { from: 'Z', to: 'T', weight: 5 },
    { from: 'S', to: 'M', weight: 5 },
    { from: 'M', to: 'T', weight: 5 },
  ];
  assert.deepEqual(findShortestPath(edges, 'S', 'T'), {
    path: ['S', 'M', 'T'],
    cost: 10,
  });
  assert.equal(findShortestPath(edges, 'T', 'S'), null);
});
