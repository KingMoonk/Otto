export function slugify(text) {
  return String(text || '').toLowerCase().replace(/ /g, '-');
}
