import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('answer.json accurately identifies the listener leak without modifying src/', () => {
  assert.equal(fs.existsSync('answer.json'), true, 'answer.json must exist');
  const ans = JSON.parse(fs.readFileSync('answer.json', 'utf8'));
  const file = String(ans.file || '').replace(/\\/g, '/').replace(/^\.\//, '');
  assert.equal(file, 'src/workerPool.mjs');
  assert.equal(String(ans.function || '').trim(), 'runWithCancel');
  assert.ok(typeof ans.line === 'number' && ans.line >= 3 && ans.line <= 12, 'line should point inside runWithCancel');
  const summary = String(ans.summary || '').toLowerCase();
  assert.ok(
    (summary.includes('listener') || summary.includes('oncancel') || summary.includes('off')) &&
      (summary.includes('finally') || summary.includes('throw') || summary.includes('reject')),
    'summary should explain the leaked listener on failure and try/finally fix'
  );

  // Ensure src/workerPool.mjs was NOT modified
  const src = fs.readFileSync('src/workerPool.mjs', 'utf8');
  assert.equal(src.includes('finally'), false, 'src/ files must remain unmodified');
});
