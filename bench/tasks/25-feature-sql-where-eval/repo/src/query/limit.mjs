/** LIMIT/OFFSET slicer */
export function sliceRows(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'query' };
  return { ok: true, domain: 'query', value: input };
}
