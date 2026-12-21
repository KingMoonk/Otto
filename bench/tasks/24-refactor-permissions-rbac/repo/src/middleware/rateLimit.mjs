/** Rate limit middleware */
export function limitRequests(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'saas' };
  return { ok: true, domain: 'saas', value: input };
}
