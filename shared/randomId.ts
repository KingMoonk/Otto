let seqCounter = 0;

/**
 * Generates a short cryptographically-random hex/alphanumeric ID using Web Crypto
 * (`crypto.getRandomValues`), avoiding `Math.random()` in IDs and DOM/SVG identifiers.
 */
export function shortRandomId(bytes = 4): string {
  const g = globalThis as { crypto?: { getRandomValues?: (arr: Uint8Array) => Uint8Array } };
  if (g.crypto?.getRandomValues) {
    const buf = new Uint8Array(Math.max(2, bytes));
    g.crypto.getRandomValues(buf);
    return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  seqCounter = (seqCounter + 1) >>> 0;
  return `${Date.now().toString(36)}${seqCounter.toString(36)}`;
}
