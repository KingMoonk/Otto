import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDuration, parseDuration } from '../src/duration.mjs';

test('exports expected functions', () => {
  assert.equal(typeof formatDuration, 'function');
  assert.equal(typeof parseDuration, 'function');
});
