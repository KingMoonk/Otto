import { diffLines } from './lineDiff';
import type { CheckpointRecord } from './types';

export interface TurnChangedFile {
  path: string;
  created: boolean;
  /** Earliest before-edit UTF-8 snapshot from this turn's checkpoints (for inline diff preview). */
  beforeContent?: string;
}

export interface TurnChanges {
  files: TurnChangedFile[];
  /** Checkpoints of this turn still in effect (undo restores them newest first). */
  undoIds: string[];
  undone: boolean;
}

export interface InlineDiffPreview {
  added: number;
  removed: number;
  lines: Array<{ kind: 'hunk' | 'add' | 'del'; text: string }>;
  truncated: boolean;
}

const MAX_INLINE_DIFF_BYTES = 120_000;

/** The files Otto changed between `from` (the user's message) and `to` (the next one), from its checkpoints. */
export function summarizeTurnChanges(checkpoints: CheckpointRecord[], from: number, to = Infinity): TurnChanges | null {
  const hits = checkpoints
    .filter((c) => c.source !== 'manual' && c.timestamp >= from && c.timestamp < to)
    .sort((a, b) => a.timestamp - b.timestamp);
  if (hits.length === 0) return null;
  const byPath = new Map<string, TurnChangedFile>();
  for (const rec of hits) {
    for (const f of rec.files) {
      const key = f.relativePath || f.filePath;
      // The earliest snapshot says whether the file was there before the turn and holds its initial text.
      if (!byPath.has(key)) {
        const canPreview =
          !f.skipped &&
          !f.previewOmitted &&
          f.encoding !== 'base64' &&
          (!f.existed || (typeof f.beforeContent === 'string' && f.beforeContent.length <= MAX_INLINE_DIFF_BYTES));
        byPath.set(key, {
          path: key,
          created: !f.existed,
          ...(canPreview ? { beforeContent: f.existed ? f.beforeContent : '' } : {}),
        });
      }
    }
  }
  const live = hits.filter((c) => !c.restored);
  return {
    files: [...byPath.values()],
    undoIds: live.map((c) => c.id).reverse(),
    undone: live.length === 0,
  };
}

/** Build a compact inline diff preview (`+`/`-` lines + hunk markers) for the post-task changes card. */
export function buildInlineDiffPreview(
  beforeText: string,
  afterText: string,
  maxLines = 60
): InlineDiffPreview {
  const hunks = diffLines(beforeText, afterText);
  let added = 0;
  let removed = 0;
  const lines: InlineDiffPreview['lines'] = [];
  let truncated = false;

  for (const h of hunks) {
    added += h.newLines.length;
    removed += h.oldLines.length;
    if (lines.length < maxLines) {
      lines.push({ kind: 'hunk', text: `@@ L${h.baseStart + 1} @@` });
    } else {
      truncated = true;
    }
    for (const oldLine of h.oldLines) {
      if (lines.length < maxLines) {
        lines.push({ kind: 'del', text: `- ${oldLine.replace(/\r?\n$/, '')}` });
      } else {
        truncated = true;
      }
    }
    for (const newLine of h.newLines) {
      if (lines.length < maxLines) {
        lines.push({ kind: 'add', text: `+ ${newLine.replace(/\r?\n$/, '')}` });
      } else {
        truncated = true;
      }
    }
  }
  return { added, removed, lines, truncated };
}
