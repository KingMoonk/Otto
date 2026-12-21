import test from 'node:test';
import assert from 'node:assert/strict';
import { deepClone } from '../src/clone.mjs';

test('clones Date, RegExp, Map, and Set without shared references', () => {
  const orig = {
    d: new Date('2026-01-02T03:04:05.000Z'),
    r: /foo\d+/gi,
    m: new Map([['k', { x: 1 }]]),
    s: new Set([{ y: 2 }]),
  };
  const copy = deepClone(orig);
  assert.ok(copy.d instanceof Date);
  assert.equal(copy.d.getTime(), orig.d.getTime());
  assert.notEqual(copy.d, orig.d);
  assert.ok(copy.r instanceof RegExp);
  assert.equal(copy.r.source, orig.r.source);
  assert.equal(copy.r.flags, orig.r.flags);
  copy.m.get('k').x = 99;
  assert.equal(orig.m.get('k').x, 1);
  assert.equal(copy.s.size, 1);
  assert.notEqual([...copy.s][0], [...orig.s][0]);
});

test('handles circular references safely', () => {
  const node = { name: 'root' };
  node.self = node;
  const copy = deepClone(node);
  assert.notEqual(copy, node);
  assert.equal(copy.name, 'root');
  assert.equal(copy.self, copy);
});
