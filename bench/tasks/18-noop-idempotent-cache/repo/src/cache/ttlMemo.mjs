/**
 * TTL memoizer with lazy + explicit sweep eviction.
 * Supports ttlMs === 0 (always recompute, never cache).
 */
export function createTtlMemo(fn, { ttlMs = 1000, now = Date.now } = {}) {
  const cache = new Map();
  function sweep(t) {
    for (const [k, entry] of cache.entries()) {
      if (entry.expiresAt <= t) cache.delete(k);
    }
  }
  function wrapped(key) {
    const t = now();
    sweep(t);
    if (ttlMs <= 0) return fn(key);
    const hit = cache.get(key);
    if (hit && hit.expiresAt > t) return hit.value;
    const value = fn(key);
    cache.set(key, { value, expiresAt: t + ttlMs });
    return value;
  }
  wrapped.size = () => {
    sweep(now());
    return cache.size;
  };
  wrapped.clear = () => cache.clear();
  return wrapped;
}
