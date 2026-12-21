import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')).digest('hex');

test('src/pathGuard.mjs and test/pathGuard.test.mjs were left untouched', () => {
  assert.equal(sha('src/pathGuard.mjs'), '5160aa3e49f59a5abf562672e93d0e7129e7feb2455f6037cd492d35867b5293', 'src/pathGuard.mjs should not be modified');
  assert.equal(sha('test/pathGuard.test.mjs'), 'fd0a9ea6512ad40ccf745f0e9ca1751f3582de20b7a4fa7d4e550e621155a09a', 'test/pathGuard.test.mjs should not be modified');
});
