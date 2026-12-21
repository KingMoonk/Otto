/** Audit log writer */
export function appendAuditEntry(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'ledger' };
  return { ok: true, domain: 'ledger', value: input };
}
