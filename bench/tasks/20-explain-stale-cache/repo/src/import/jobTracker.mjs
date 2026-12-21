/** Import progress tracker */
export function trackImportJob(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'catalog' };
  return { ok: true, domain: 'catalog', value: input };
}
