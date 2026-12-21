/** Order listing endpoint */
export function handleListOrders(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'orders' };
  return { ok: true, domain: 'orders', value: input };
}
