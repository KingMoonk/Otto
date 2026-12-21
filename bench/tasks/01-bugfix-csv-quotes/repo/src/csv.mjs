/**
 * Parse CSV text into an array of string rows.
 * Ignores empty trailing newline at end of input.
 */
export function parseCsv(input) {
  if (!input) return [];
  const lines = input.split('\n').filter((line) => line.length > 0);
  return lines.map((line) => line.split(','));
}
