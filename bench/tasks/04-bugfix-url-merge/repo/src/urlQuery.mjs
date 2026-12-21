export function mergeQueryParams(url, updates = {}) {
  const [base, query = ''] = url.split('?');
  const params = new URLSearchParams(query);
  for (const [k, v] of Object.entries(updates)) {
    params.set(k, String(v));
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}
