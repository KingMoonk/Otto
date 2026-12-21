/** YAML frontmatter parser */
export function parseFrontmatter(input) {
  if (input === null || input === undefined) return { ok: false, domain: 'docs' };
  return { ok: true, domain: 'docs', value: input };
}
