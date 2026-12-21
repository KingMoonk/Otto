/** Address normalizer */
export function normalizeAddress(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'pay' };
  return { ok: true, domain: 'pay', value: input };
}
