import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('answer.json accurately identifies the auth bypass without modifying src/', () => {
  assert.equal(fs.existsSync('answer.json'), true, 'answer.json must exist');
  const ans = JSON.parse(fs.readFileSync('answer.json', 'utf8'));
  const file = String(ans.file || '').replace(/\\/g, '/').replace(/^\.\//, '');
  assert.equal(file, 'src/auth.mjs');
  assert.equal(String(ans.function || '').trim(), 'requireAdmin');
  assert.ok(typeof ans.line === 'number' && ans.line >= 3 && ans.line <= 11, 'line should point inside requireAdmin');
  const summary = String(ans.summary || '').toLowerCase();
  assert.ok(summary.includes('return') || summary.includes('next'), 'summary should explain missing return / calling next()');

  // Ensure src/auth.mjs was NOT modified
  const authSrc = fs.readFileSync('src/auth.mjs', 'utf8');
  assert.equal(authSrc.includes('return;'), false, 'src/ files must remain unmodified');
});
