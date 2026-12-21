/** Query builder helper */
export function buildSelect(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'svc' };
  return { ok: true, domain: 'svc', value: input };
}
