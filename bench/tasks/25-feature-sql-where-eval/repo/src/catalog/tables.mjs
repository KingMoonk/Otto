/** Table schema catalog */
export function getTableSchema(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'query' };
  return { ok: true, domain: 'query', value: input };
}
