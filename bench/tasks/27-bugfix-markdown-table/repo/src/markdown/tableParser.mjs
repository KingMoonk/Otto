export function parseMarkdownTable(md) {
  const lines = String(md).trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return null;
  const splitRow = (line) =>
    line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  const headers = splitRow(lines[0]);
  const alignments = headers.map(() => null);
  const rows = lines.slice(2).map(splitRow);
  return { headers, alignments, rows };
}
