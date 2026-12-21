function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function lookup(data, pathStr) {
  let cur = data;
  for (const part of pathStr.split('.')) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

export function renderTemplate(template, data = {}) {
  const withRaw = String(template).replace(/\{\{\{\s*([\w.]+)\s*\}\}\}/g, (_, p) => {
    const v = lookup(data, p);
    return v === undefined || v === null ? '' : String(v);
  });
  return withRaw.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, p) => {
    const v = lookup(data, p);
    return v === undefined || v === null ? '' : escapeHtml(v);
  });
}
