/** Product HTTP handler */
export function handleProductGet(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'catalog' };
  return { ok: true, domain: 'catalog', value: input };
}
