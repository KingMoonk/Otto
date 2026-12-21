import { computeSubtotal } from './cart.mjs';
import { applyPercentDiscount } from './discounts.mjs';

export function buildInvoice(items, { discountPercent = 0, taxPercent = 0 } = {}) {
  const subtotal = computeSubtotal(items);
  const discounted = applyPercentDiscount(subtotal, discountPercent);
  const tax = discounted * (taxPercent / 100);
  const total = discounted + tax;
  return { subtotal, discounted, tax, total };
}

export function splitInvoice(total, parts) {
  if (!Number.isInteger(parts) || parts < 1) throw new RangeError('parts must be >= 1');
  const each = Number((total / parts).toFixed(2));
  return Array.from({ length: parts }, () => each);
}
