/** ASCII table printer */
export function printTable(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'ledger' };
  return { ok: true, domain: 'ledger', value: input };
}
