import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Semantic Tool Output Micro-Compressor & Disk Spiller:
 * Keeps 4B-9B Ollama models' KV cache razor-sharp by extracting high-signal lines
 * (compiler errors, test failures, stack traces, summary lines) from giant shell/test logs
 * while spilling the full raw log to `~/.simpleagent/spill/` so the model can inspect any
 * omitted slice with `read_file` without re-running slow commands.
 */

const MAX_SPILL_BYTES = 2 * 1024 * 1024;
const MAX_SPILL_FILES = 25;

export function getDefaultSpillDir(): string {
  return path.join(os.homedir(), '.simpleagent', 'spill');
}

/**
 * Spills oversized non-file tool outputs to disk and prunes older spill files.
 * Best-effort: returns null if writing fails so compression never throws.
 */
export function spillToolOutputToFile(
  spillDir: string,
  toolName: string,
  raw: string
): string | null {
  if (!spillDir || !raw || toolName === 'read_file' || toolName === 'multi_read_files') {
    return null;
  }
  try {
    fs.mkdirSync(spillDir, { recursive: true });
    const safeTool = (toolName || 'tool').replace(/[^a-z0-9_-]/gi, '_').slice(0, 32);
    const fileName = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${safeTool}.log`;
    const filePath = path.join(spillDir, fileName);
    const clipped = raw.length > MAX_SPILL_BYTES ? raw.slice(0, MAX_SPILL_BYTES) : raw;
    fs.writeFileSync(filePath, clipped, 'utf8');

    // Prune oldest spill files to keep disk usage bounded
    try {
      const entries = fs
        .readdirSync(spillDir)
        .filter((f) => f.endsWith('.log'))
        .map((f) => {
          const full = path.join(spillDir, f);
          const mtime = fs.statSync(full).mtimeMs;
          return { full, mtime };
        })
        .sort((a, b) => b.mtime - a.mtime);
      for (const stale of entries.slice(MAX_SPILL_FILES)) {
        try {
          fs.unlinkSync(stale.full);
        } catch {
          // ignore concurrent unlink
        }
      }
    } catch {
      // ignore prune error
    }
    return filePath;
  } catch {
    return null;
  }
}

// Word-ish keywords need word boundaries; symbol markers (✓ ✗ × err!) and stack frames must NOT be
// wrapped in \b (a \b next to a non-word char only matches when the neighbour IS a word char).
const HIGH_SIGNAL_RE =
  /\b(?:error|fail|failed|failure|exception|traceback|syntaxerror|typeerror|referenceerror|assertionerror|ts\d{4}|warning|warn|passed)\b|err!|[✓✗×]|\bat\s+\S.*:\d+/i;

export function compressToolOutput(
  toolName: string,
  raw: string,
  maxChars: number,
  extraPatterns?: string[],
  spillPath?: string | null
): string {
  if (!raw || raw.length <= maxChars) return raw;

  // Never alter raw file reads or diffs structurally—just clean head+tail trim
  if (toolName === 'read_file' || toolName === 'git_diff' || toolName === 'multi_read_files') {
    const headLen = Math.floor(maxChars * 0.78);
    const tailLen = Math.max(200, maxChars - headLen - 80);
    const omitted = Math.max(0, raw.length - headLen - tailLen);
    const spillHint =
      spillPath && toolName === 'git_diff'
        ? ` — full diff saved to ${spillPath} (use read_file with startLine/endLine)`
        : ' — use read_file with startLine/endLine for middle sections';
    return `${raw.slice(0, headLen)}\n\n...[truncated ${omitted} chars${spillHint}]...\n\n${raw.slice(-tailLen)}`;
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

  const spillSuffix = spillPath
    ? `\n[Full output saved to ${spillPath} — use read_file with startLine/endLine if needed]`
    : '';
  const header = `[Compressed ${toolName} output: ${raw.length} chars -> key diagnostics & summary]${spillSuffix}`;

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
