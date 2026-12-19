/**
 * Semantic Tool Output Micro-Compressor:
 * Keeps 4B-9B Ollama models' KV cache razor-sharp by extracting high-signal lines
 * (compiler errors, test failures, stack traces, summary lines) from giant shell/test logs
 * while leaving clean short outputs untouched.
 */

// Word-ish keywords need word boundaries; symbol markers (✓ ✗ × err!) and stack frames must NOT be
// wrapped in \b (a \b next to a non-word char only matches when the neighbour IS a word char).
const HIGH_SIGNAL_RE =
  /\b(?:error|fail|failed|failure|exception|traceback|syntaxerror|typeerror|referenceerror|assertionerror|ts\d{4}|warning|warn|passed)\b|err!|[✓✗×]|\bat\s+\S.*:\d+/i;

export function compressToolOutput(
  toolName: string,
  raw: string,
  maxChars: number,
  extraPatterns?: string[]
): string {
  if (!raw || raw.length <= maxChars) return raw;

  // Never alter raw file reads or diffs structurally—just clean head+tail trim
  if (toolName === 'read_file' || toolName === 'git_diff' || toolName === 'multi_read_files') {
    const headLen = Math.floor(maxChars * 0.78);
    const tailLen = Math.max(200, maxChars - headLen - 80);
    const omitted = Math.max(0, raw.length - headLen - tailLen);
    return `${raw.slice(0, headLen)}\n\n...[truncated ${omitted} chars — use read_file with startLine/endLine for middle sections]...\n\n${raw.slice(-tailLen)}`;
  }

  // For noisy shell / test / diagnostics logs: extract errors, warnings, assertions, and summary tail
  const lines = raw.split(/\r?\n/);
  const learnedRegexes: RegExp[] = [];
  if (extraPatterns && extraPatterns.length > 0) {
    for (const pat of extraPatterns.slice(0, 12)) {
      try {
        learnedRegexes.push(new RegExp(pat, 'i'));
      } catch {
        // ignore invalid learned pattern
      }
    }
  }
  const isHighSignal = (ln: string) =>
    HIGH_SIGNAL_RE.test(ln) || learnedRegexes.some((re) => re.test(ln));

  const header = `[Compressed ${toolName} output: ${raw.length} chars -> key diagnostics & summary]`;

  // Always include final 14 summary lines (test runners / compilers print their verdict last),
  // and reserve room for them up-front so the final slice never cuts the summary off.
  const headCount = Math.min(10, lines.length);
  const tailStart = Math.max(headCount, lines.length - 14);
  const tailLines: string[] = [];
  for (let i = tailStart; i < lines.length; i++) {
    if (lines[i].trim()) tailLines.push(lines[i].length > 400 ? `${lines[i].slice(0, 400)}…` : lines[i]);
  }
  let tailBlock = tailLines.length > 0 ? `--- tail ---\n${tailLines.join('\n')}` : '';
  if (tailBlock.length > maxChars * 0.4) tailBlock = tailBlock.slice(-Math.floor(maxChars * 0.4));
  const tailSet = new Set(tailLines);

  const bodyBudget = Math.max(0, maxChars - header.length - tailBlock.length - 2);
  const picked: string[] = [];
  const seen = new Set<string>();
  let pickedLen = 0;
  const tryPick = (ln: string): boolean => {
    const clipped = ln.length > 400 ? `${ln.slice(0, 400)}…` : ln;
    if (seen.has(clipped) || tailSet.has(clipped)) return true;
    if (pickedLen + clipped.length + 1 > bodyBudget) return false;
    seen.add(clipped);
    picked.push(clipped);
    pickedLen += clipped.length + 1;
    return true;
  };

  for (let i = 0; i < headCount; i++) {
    if (lines[i].trim() && !tryPick(lines[i])) break;
  }
  // Running length counter instead of re-joining `picked` per line (was O(n^2) on huge logs)
  for (let i = headCount; i < tailStart; i++) {
    const ln = lines[i];
    if (!isHighSignal(ln)) continue;
    if (!tryPick(ln)) break;
  }

  const body = [header, ...picked, ...(tailBlock ? [tailBlock] : [])].join('\n');
  return body.slice(0, maxChars);
}
