/** Refund helper */
export function issueRefund(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'orders' };
  return { ok: true, domain: 'orders', value: input };
}
