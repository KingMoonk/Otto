/** Telemetry exporter */
export function exportStats(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'route' };
  return { ok: true, domain: 'route', value: input };
}
