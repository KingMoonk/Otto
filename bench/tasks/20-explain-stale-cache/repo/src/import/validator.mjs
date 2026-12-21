/** Import schema validator */
export function validateImportRow(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'catalog' };
  return { ok: true, domain: 'catalog', value: input };
}
