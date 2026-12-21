function matchField(field, value) {
  if (field === '*') return true;
  return field.split(',').some((part) => Number(part) === value);
}

export function nextRunUtc(expr, fromDate) {
  const parts = String(expr).trim().split(/\s+/);
  if (parts.length !== 5) throw new Error('Expected 5-field cron expression');
  const d = new Date(fromDate.getTime());
  d.setUTCSeconds(0, 0);
  d.setUTCMinutes(d.getUTCMinutes() + 1);
  for (let i = 0; i < 60 * 24 * 31; i++) {
    const ok =
      matchField(parts[0], d.getUTCMinutes()) &&
      matchField(parts[1], d.getUTCHours()) &&
      matchField(parts[2], d.getUTCDate()) &&
      matchField(parts[3], d.getUTCMonth() + 1) &&
      matchField(parts[4], d.getUTCDay());
    if (ok) return d;
    d.setUTCMinutes(d.getUTCMinutes() + 1);
  }
  throw new Error('No matching run found');
}
