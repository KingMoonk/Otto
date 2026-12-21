import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDuration, parseDuration } from '../src/duration.mjs';

test('formats durations cleanly and rejects negatives', () => {
  assert.equal(formatDuration(0), '0ms');
  assert.equal(formatDuration(1500), '1s 500ms');
  assert.equal(formatDuration(3_661_000), '1h 1m 1s');
  assert.equal(formatDuration(90_061_005), '1d 1h 1m 1s 5ms');
  assert.throws(() => formatDuration(-1), RangeError);
});

test('parses compact and spaced durations and rejects invalid strings', () => {
  assert.equal(parseDuration('1h 30m'), 5_400_000);
  assert.equal(parseDuration('2d5h'), 190_800_000);
  assert.equal(parseDuration('250MS'), 250);
  assert.equal(parseDuration('1m 500ms'), 60_500);
  assert.throws(() => parseDuration(''));
  assert.throws(() => parseDuration('5w'));
  assert.throws(() => parseDuration('1h bogus'));
});
