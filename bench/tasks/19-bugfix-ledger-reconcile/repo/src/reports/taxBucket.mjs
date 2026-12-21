/** Tax bucket grouper */
export function groupByTaxCode(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'ledger' };
  return { ok: true, domain: 'ledger', value: input };
}
