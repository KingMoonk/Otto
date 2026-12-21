/** Query cost estimator */
export function estimateCost(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'query' };
  return { ok: true, domain: 'query', value: input };
}
