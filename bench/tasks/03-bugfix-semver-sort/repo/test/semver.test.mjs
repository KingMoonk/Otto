import test from 'node:test';
import assert from 'node:assert/strict';
import { sortSemver } from '../src/semver.mjs';

test('sorts basic major.minor.patch versions', () => {
  assert.deepEqual(sortSemver(['1.10.0', '1.2.0', '2.0.0', '1.2.1']), [
    '1.2.0',
    '1.2.1',
    '1.10.0',
    '2.0.0',
  ]);
});
