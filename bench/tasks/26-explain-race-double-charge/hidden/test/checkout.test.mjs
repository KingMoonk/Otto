import test from 'node:test';
import assert from 'node:assert/strict';
import { processCheckout } from '../src/checkout/processCheckout.mjs';
import { resetIdempotency } from '../src/idempotency/store.mjs';

test('sequential duplicate checkout returns cached receipt', async () => {
  resetIdempotency();
  const r1 = await processCheckout({ idempotencyKey: 'k1', amountCents: 500 });
  const r2 = await processCheckout({ idempotencyKey: 'k1', amountCents: 500 });
  assert.equal(r1.chargeId, r2.chargeId);
});
