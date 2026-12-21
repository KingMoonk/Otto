import { toCents, fromCents } from './cart.mjs';

export function applyPercentDiscountCents(cents, percent) {
  const disc = Math.round((cents * percent) / 100);
  return cents - disc;
}

export function applyPercentDiscount(amount, percent) {
  return fromCents(applyPercentDiscountCents(toCents(amount), percent));
}
