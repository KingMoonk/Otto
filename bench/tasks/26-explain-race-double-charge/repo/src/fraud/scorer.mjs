/** Fraud risk scorer */
export function scoreRisk(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'pay' };
  return { ok: true, domain: 'pay', value: input };
}
