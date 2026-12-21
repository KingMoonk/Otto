/** Bearer token parser */
export function parseBearer(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'svc' };
  return { ok: true, domain: 'svc', value: input };
}
