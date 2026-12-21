/** Payout scheduler */
export function schedulePayout(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'pay' };
  return { ok: true, domain: 'pay', value: input };
}
