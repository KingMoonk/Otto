/** Volume discount rules */
export function resolveTierDiscount(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'catalog' };
  return { ok: true, domain: 'catalog', value: input };
}
