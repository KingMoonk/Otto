const UNITS = [
  ['d', 86_400_000],
  ['h', 3_600_000],
  ['m', 60_000],
  ['s', 1_000],
  ['ms', 1],
];
const UNIT_MAP = new Map(UNITS);

export function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
    throw new RangeError('Duration must be a non-negative finite number');
  }
  let rem = Math.floor(ms);
  if (rem === 0) return '0ms';
  const parts = [];
  for (const [label, size] of UNITS) {
    const count = Math.floor(rem / size);
    if (count > 0) {
      parts.push(`${count}${label}`);
      rem -= count * size;
    }
  }
  return parts.join(' ');
}

export function parseDuration(str) {
  if (typeof str !== 'string' || !str.trim()) {
    throw new Error('Invalid duration string');
  }
  const re = /(\d+(?:\.\d+)?)\s*(ms|d|h|m|s)/gi;
  let total = 0;
  let matched = 0;
  let consumed = '';
  for (const m of str.matchAll(re)) {
    matched++;
    consumed += m[0];
    total += Number(m[1]) * UNIT_MAP.get(m[2].toLowerCase());
  }
  const leftover = str.replace(re, '').trim();
  if (matched === 0 || leftover.length > 0 || consumed.length === 0) {
    throw new Error(`Invalid duration: ${str}`);
  }
  return Math.round(total);
}
