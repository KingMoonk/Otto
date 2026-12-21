import test from 'node:test';
import assert from 'node:assert/strict';
import { nextRunUtc } from '../src/cron/nextRun.mjs';

test('finds next run for simple fixed minute and hour', () => {
  const out = nextRunUtc('30 9 * * *', new Date('2026-03-10T09:00:00Z'));
  assert.equal(out.toISOString(), '2026-03-10T09:30:00.000Z');
});
