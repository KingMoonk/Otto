/** Event validator */
export function validateEvent(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'pipe' };
  return { ok: true, domain: 'pipe', value: input };
}
