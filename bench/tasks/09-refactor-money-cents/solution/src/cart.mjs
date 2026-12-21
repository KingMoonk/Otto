export function toCents(dollars) {
  return Math.round(Number(dollars) * 100);
}

export function fromCents(cents) {
  return Math.round(cents) / 100;
}

export function computeSubtotalCents(items) {
  return items.reduce((sum, it) => sum + toCents(it.price) * (it.qty ?? 1), 0);
}

export function computeSubtotal(items) {
  return fromCents(computeSubtotalCents(items));
}
