export function renderTemplate(template, data = {}) {
  return String(template).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) =>
    data[k] !== undefined ? String(data[k]) : ''
  );
}
