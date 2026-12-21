import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('answer.json diagnoses the concurrent idempotency race in processCheckout', () => {
  assert.equal(fs.existsSync('answer.json'), true);
  const ans = JSON.parse(fs.readFileSync('answer.json', 'utf8'));
  const file = String(ans.file || '').replace(/\\/g, '/').replace(/^\.\//, '');
  assert.equal(file, 'src/checkout/processCheckout.mjs');
  assert.equal(String(ans.function || '').trim(), 'processCheckout');
  assert.ok(typeof ans.line === 'number' && ans.line >= 4 && ans.line <= 11);
  const s = String(ans.summary || '').toLowerCase();
  assert.ok(
    (s.includes('await') || s.includes('concurrent') || s.includes('in-flight') || s.includes('race')) &&
      (s.includes('promise') || s.includes('lock') || s.includes('reserve') || s.includes('in-flight'))
  );
});
