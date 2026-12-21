/** Build summary formatter */
export function formatBuildSummary(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'build' };
  return { ok: true, domain: 'build', value: input };
}
