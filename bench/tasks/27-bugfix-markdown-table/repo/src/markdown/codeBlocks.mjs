/** Fenced code block parser */
export function parseFencedBlocks(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'docs' };
  return { ok: true, domain: 'docs', value: input };
}
