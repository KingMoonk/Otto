/** Fee calculator */
export function computeProcessingFee(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'pay' };
  return { ok: true, domain: 'pay', value: input };
}
