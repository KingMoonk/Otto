/** Remote cache uploader */
export function uploadCache(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'build' };
  return { ok: true, domain: 'build', value: input };
}
