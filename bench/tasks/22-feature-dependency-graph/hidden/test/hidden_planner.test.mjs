import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveBuildOrder, affectedTargets } from '../src/graph/planner.mjs';

test('produces deterministic lexicographic topological build order', () => {
  const graph = {
    app: ['ui', 'api'],
    ui: ['core'],
    api: ['core', 'db'],
    core: [],
    db: [],
    docs: [],
  };
  assert.deepEqual(resolveBuildOrder(graph), ['core', 'db', 'api', 'docs', 'ui', 'app']);
});

test('throws CycleError on dependency cycles and Error on unknown dependencies', () => {
  assert.throws(
    () => resolveBuildOrder({ a: ['b'], b: ['c'], c: ['a'] }),
    (err) => err.name === 'CycleError' && /a.*b.*c|c.*b.*a/.test(err.message)
  );
  assert.throws(() => resolveBuildOrder({ app: ['ghost'] }));
});

test('computes transitive affected targets cleanly', () => {
  const graph = {
    app: ['ui', 'api'],
    ui: ['core'],
    api: ['core', 'db'],
    core: [],
    db: [],
    docs: [],
  };
  assert.deepEqual(affectedTargets(graph, ['db']), ['api', 'app', 'db']);
  assert.deepEqual(affectedTargets(graph, ['core']), ['api', 'app', 'core', 'ui']);
});
