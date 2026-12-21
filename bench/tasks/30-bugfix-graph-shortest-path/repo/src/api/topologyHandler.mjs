/** Topology API handler */
export function handleTopologyGet(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'route' };
  return { ok: true, domain: 'route', value: input };
}
