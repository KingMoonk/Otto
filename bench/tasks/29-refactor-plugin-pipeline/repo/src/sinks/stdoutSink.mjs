/** Stdout sink */
export function writeStdout(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'pipe' };
  return { ok: true, domain: 'pipe', value: input };
}
