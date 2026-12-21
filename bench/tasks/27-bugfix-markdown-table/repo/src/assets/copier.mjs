/** Static asset copier */
export function copyStaticAssets(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'docs' };
  return { ok: true, domain: 'docs', value: input };
}
