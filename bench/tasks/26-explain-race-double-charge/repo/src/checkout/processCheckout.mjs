import { getIdempotentResult, saveIdempotentResult } from '../idempotency/store.mjs';
import { chargeCard } from '../gateway/chargeClient.mjs';

export async function processCheckout({ idempotencyKey, amountCents }) {
  const existing = getIdempotentResult(idempotencyKey);
  if (existing) return existing;
  // Bug: nothing reserves idempotencyKey before awaiting chargeCard, so concurrent calls both charge!
  const receipt = await chargeCard(amountCents);
  saveIdempotentResult(idempotencyKey, receipt);
  return receipt;
}
