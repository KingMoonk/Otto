/** HTTP error helper */
export function httpError(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'saas' };
  return { ok: true, domain: 'saas', value: input };
}
