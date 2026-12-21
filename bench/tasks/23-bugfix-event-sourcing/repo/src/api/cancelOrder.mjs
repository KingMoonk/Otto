/** Order cancel endpoint */
export function handleCancelOrder(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'orders' };
  return { ok: true, domain: 'orders', value: input };
}
