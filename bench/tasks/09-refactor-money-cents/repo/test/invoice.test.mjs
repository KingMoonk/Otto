import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInvoice } from '../src/invoice.mjs';

test('computes whole-dollar invoice', () => {
  const inv = buildInvoice([{ price: 10, qty: 2 }], { discountPercent: 10, taxPercent: 0 });
  assert.equal(inv.total, 18);
});
