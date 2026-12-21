import test from 'node:test';
import assert from 'node:assert/strict';
import { compareSemver, sortSemver } from '../src/semver.mjs';

test('follows SemVer 2.0.0 prerelease precedence order', () => {
  const shuffled = [
    '1.0.0',
    '1.0.0-beta.11',
    '1.0.0-alpha',
    '1.0.0-rc.1',
    '1.0.0-beta.2',
    '1.0.0-alpha.beta',
    '1.0.0-alpha.1',
    '1.0.0-beta',
  ];
  assert.deepEqual(sortSemver(shuffled), [
    '1.0.0-alpha',
    '1.0.0-alpha.1',
    '1.0.0-alpha.beta',
    '1.0.0-beta',
    '1.0.0-beta.2',
    '1.0.0-beta.11',
    '1.0.0-rc.1',
    '1.0.0',
  ]);
});

test('ignores build metadata and supports hyphenated prerelease identifiers', () => {
  assert.equal(compareSemver('1.0.0+20130313144700', '1.0.0+exp.sha.5114f85'), 0);
  assert.equal(compareSemver('1.0.0-beta.1+exp', '1.0.0-beta.1+other'), 0);
  assert.ok(compareSemver('1.0.0-x-y-z.1', '1.0.0-x-y-z.2') < 0);
  assert.ok(compareSemver('1.0.0-1', '1.0.0-alpha') < 0);
});
