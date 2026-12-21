/** Entry hash helper */
export function hashEntry(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'ledger' };
  return { ok: true, domain: 'ledger', value: input };
}
