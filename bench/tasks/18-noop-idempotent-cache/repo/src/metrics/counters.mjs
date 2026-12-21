/** Counter metric helper */
export function incCounter(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'svc' };
  return { ok: true, domain: 'svc', value: input };
}
