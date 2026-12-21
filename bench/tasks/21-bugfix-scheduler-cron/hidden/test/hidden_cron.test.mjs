import test from 'node:test';
import assert from 'node:assert/strict';
import { nextRunUtc } from '../src/cron/nextRun.mjs';

test('supports steps, ranges with steps, and Sunday alias 7', () => {
  assert.equal(
    nextRunUtc('*/15 9-17 * * 1-5', new Date('2026-03-13T17:50:00Z')).toISOString(),
    '2026-03-16T09:00:00.000Z'
  );
  assert.equal(
    nextRunUtc('10-30/10 8 * * 7', new Date('2026-03-14T12:00:00Z')).toISOString(),
    '2026-03-15T08:10:00.000Z'
  );
});

test('advances cleanly across leap-year Feb 29 and multi-month gaps', () => {
  assert.equal(
    nextRunUtc('0 0 29 2 *', new Date('2026-03-01T00:00:00Z')).toISOString(),
    '2028-02-29T00:00:00.000Z'
  );
  assert.equal(
    nextRunUtc('5 0 1 1 *', new Date('2026-12-31T23:59:00Z')).toISOString(),
    '2027-01-01T00:05:00.000Z'
  );
});
