/** Remote transport stub */
export function fetchPack(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'vcs' };
  return { ok: true, domain: 'vcs', value: input };
}
