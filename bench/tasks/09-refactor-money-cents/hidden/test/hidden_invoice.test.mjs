import test from 'node:test';
import assert from 'node:assert/strict';
import { computeSubtotal } from '../src/cart.mjs';
import { applyPercentDiscount } from '../src/discounts.mjs';
import { buildInvoice, splitInvoice } from '../src/invoice.mjs';

test('eliminates binary float drift on classic penny sums', () => {
  assert.equal(computeSubtotal([{ price: 0.1 }, { price: 0.2 }]), 0.3);
  assert.equal(applyPercentDiscount(19.99, 15), 16.99);
  const inv = buildInvoice(
    [
      { price: 0.1, qty: 1 },
      { price: 0.2, qty: 1 },
      { price: 19.99, qty: 3 },
    ],
    { discountPercent: 10, taxPercent: 8.25 }
  );
  assert.equal(inv.subtotal, 60.27);
  assert.equal(inv.discounted, 54.24);
  assert.equal(inv.tax, 4.47);
  assert.equal(inv.total, 58.71);
});

test('splitInvoice sums exactly to total with deterministic remainder cents', () => {
  assert.deepEqual(splitInvoice(10, 3), [3.34, 3.33, 3.33]);
  assert.deepEqual(splitInvoice(100, 3), [33.34, 33.33, 33.33]);
  const parts = splitInvoice(1.01, 4);
  assert.deepEqual(parts, [0.26, 0.25, 0.25, 0.25]);
  const sumCents = parts.reduce((s, p) => s + Math.round(p * 100), 0);
  assert.equal(sumCents, 101);
});
