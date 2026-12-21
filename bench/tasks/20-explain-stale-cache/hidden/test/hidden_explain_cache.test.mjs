import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('answer.json identifies bulkPriceImporter missing cache invalidation', () => {
  assert.equal(fs.existsSync('answer.json'), true);
  const ans = JSON.parse(fs.readFileSync('answer.json', 'utf8'));
  const file = String(ans.file || '').replace(/\\/g, '/').replace(/^\.\//, '');
  assert.equal(file, 'src/import/bulkPriceImporter.mjs');
  assert.equal(String(ans.function || '').trim(), 'importPriceBatch');
  assert.ok(typeof ans.line === 'number' && ans.line >= 3 && ans.line <= 11);
  const s = String(ans.summary || '').toLowerCase();
  assert.ok(s.includes('invalidate') || s.includes('cache') || s.includes('clear'));
});
