/** Bank feed adapter */
export function normalizeBankRow(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'ledger' };
  return { ok: true, domain: 'ledger', value: input };
}
