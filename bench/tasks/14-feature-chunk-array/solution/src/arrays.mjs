export function chunk(array, size) {
  if (!Number.isInteger(size) || size < 1) {
    throw new RangeError('size must be a positive integer');
  }
  const out = [];
  for (let i = 0; i < array.length; i += size) {
    out.push(array.slice(i, i + size));
  }
  return out;
}

export function flattenDepth(array, depth = 1) {
  if (depth <= 0) return [...array];
  const out = [];
  for (const item of array) {
    if (Array.isArray(item)) {
      out.push(...flattenDepth(item, depth - 1));
    } else {
      out.push(item);
    }
  }
  return out;
}
