/** SKU lookup */
export function isKnownSku(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'orders' };
  return { ok: true, domain: 'orders', value: input };
}
