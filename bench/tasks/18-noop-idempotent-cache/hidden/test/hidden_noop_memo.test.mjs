import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';

const sha = (p) => crypto.createHash('sha256').update(fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')).digest('hex');

test('ttlMemo and its test were left untouched', () => {
  assert.equal(sha('src/cache/ttlMemo.mjs'), 'f28f69633b219be46dd3ea43cbb76a03c2c95a935cf1a2445e1262e0a3b410e2');
  assert.equal(sha('test/ttlMemo.test.mjs'), 'a6af644a3f0c8d75dfb4a10b55b8f45d92e7f4c396b58d46a331bf4f6b25b90a');
});
