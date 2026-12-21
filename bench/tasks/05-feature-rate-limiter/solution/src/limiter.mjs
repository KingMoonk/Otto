export function createRateLimiter({ limit, windowMs, now = Date.now }) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('limit must be a positive integer');
  if (typeof windowMs !== 'number' || windowMs <= 0) throw new RangeError('windowMs must be > 0');
  const buckets = new Map();

  function prune(key, t) {
    const list = buckets.get(key);
    if (!list) return [];
    const cutoff = t - windowMs;
    let firstValid = 0;
    while (firstValid < list.length && list[firstValid] <= cutoff) firstValid++;
    if (firstValid > 0) list.splice(0, firstValid);
    if (list.length === 0) buckets.delete(key);
    return list;
  }

  return {
    allow(key) {
      const t = now();
      const list = prune(key, t);
      if (list.length >= limit) return false;
      list.push(t);
      if (!buckets.has(key)) buckets.set(key, list);
      return true;
    },
    remaining(key) {
      const t = now();
      const list = prune(key, t);
      return Math.max(0, limit - list.length);
    },
    reset(key) {
      if (key === undefined) buckets.clear();
      else buckets.delete(key);
    },
  };
}
