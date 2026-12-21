function parseField(field, min, max, isDow = false) {
  const set = new Set();
  for (const rawPart of field.split(',')) {
    const [rangePart, stepStr] = rawPart.split('/');
    const step = stepStr !== undefined ? Number(stepStr) : 1;
    if (!Number.isInteger(step) || step < 1) throw new Error(`Invalid step in ${field}`);
    let start = min;
    let end = max;
    if (rangePart !== '*') {
      if (rangePart.includes('-')) {
        const [a, b] = rangePart.split('-').map(Number);
        start = a;
        end = b;
      } else {
        start = Number(rangePart);
        end = stepStr !== undefined ? max : start;
      }
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) {
      throw new Error(`Invalid range in ${field}`);
    }
    for (let v = start; v <= end; v += step) {
      if (isDow && v === 7) set.add(0);
      else if (v >= min && v <= max) set.add(v);
    }
  }
  return set;
}

export function nextRunUtc(expr, fromDate) {
  const parts = String(expr).trim().split(/\s+/);
  if (parts.length !== 5) throw new Error('Expected 5-field cron expression');
  const mins = parseField(parts[0], 0, 59);
  const hours = parseField(parts[1], 0, 23);
  const doms = parseField(parts[2], 1, 31);
  const months = parseField(parts[3], 1, 12);
  const dows = parseField(parts[4], 0, 7, true);

  const d = new Date(fromDate.getTime());
  d.setUTCSeconds(0, 0);
  d.setUTCMinutes(d.getUTCMinutes() + 1);
  const maxYear = d.getUTCFullYear() + 5;

  while (d.getUTCFullYear() <= maxYear) {
    if (!months.has(d.getUTCMonth() + 1)) {
      d.setUTCMonth(d.getUTCMonth() + 1, 1);
      d.setUTCHours(0, 0, 0, 0);
      continue;
    }
    if (!doms.has(d.getUTCDate()) || !dows.has(d.getUTCDay())) {
      d.setUTCDate(d.getUTCDate() + 1);
      d.setUTCHours(0, 0, 0, 0);
      continue;
    }
    if (!hours.has(d.getUTCHours())) {
      d.setUTCHours(d.getUTCHours() + 1, 0, 0, 0);
      continue;
    }
    if (!mins.has(d.getUTCMinutes())) {
      d.setUTCMinutes(d.getUTCMinutes() + 1, 0, 0);
      continue;
    }
    return d;
  }
  throw new Error('No matching run found within 5 years');
}
