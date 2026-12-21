export function mergeQueryParams(url, updates = {}) {
  const hashIdx = url.indexOf('#');
  const beforeHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
  const hash = hashIdx >= 0 ? url.slice(hashIdx) : '';

  const qIdx = beforeHash.indexOf('?');
  const base = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash;
  const query = qIdx >= 0 ? beforeHash.slice(qIdx + 1) : '';

  const params = new URLSearchParams(query);
  for (const [k, v] of Object.entries(updates)) {
    if (v === null || v === undefined) {
      params.delete(k);
    } else if (Array.isArray(v)) {
      params.delete(k);
      for (const item of v) {
        if (item !== null && item !== undefined) params.append(k, String(item));
      }
    } else {
      params.set(k, String(v));
    }
  }
  const qs = params.toString();
  return `${base}${qs ? '?' + qs : ''}${hash}`;
}
