/** State store */
export function saveCheckpoint(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'sched' };
  return { ok: true, domain: 'sched', value: input };
}
