import { computeSubtotalCents, fromCents, toCents } from './cart.mjs';
import { applyPercentDiscountCents } from './discounts.mjs';

export function buildInvoice(items, { discountPercent = 0, taxPercent = 0 } = {}) {
  const subtotalCents = computeSubtotalCents(items);
  const discountedCents = applyPercentDiscountCents(subtotalCents, discountPercent);
  const taxCents = Math.round((discountedCents * taxPercent) / 100);
  const totalCents = discountedCents + taxCents;
  return {
    subtotal: fromCents(subtotalCents),
    discounted: fromCents(discountedCents),
    tax: fromCents(taxCents),
    total: fromCents(totalCents),
  };
}

export function splitInvoice(total, parts) {
  if (!Number.isInteger(parts) || parts < 1) throw new RangeError('parts must be >= 1');
  const totalCents = toCents(total);
  const base = Math.floor(totalCents / parts);
  const rem = totalCents - base * parts;
  return Array.from({ length: parts }, (_, i) => fromCents(base + (i < rem ? 1 : 0)));
}
