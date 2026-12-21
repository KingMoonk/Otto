export function computeSubtotal(items) {
  return items.reduce((sum, it) => sum + it.price * (it.qty ?? 1), 0);
}
