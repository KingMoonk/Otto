import type { CheckpointRecord } from './types';

export interface TurnChanges {
  files: { path: string; created: boolean }[];
  /** Checkpoints of this turn still in effect (undo restores them newest first). */
  undoIds: string[];
  undone: boolean;
}

/** The files Otto changed between `from` (the user's message) and `to` (the next one), from its checkpoints. */
export function summarizeTurnChanges(checkpoints: CheckpointRecord[], from: number, to = Infinity): TurnChanges | null {
  const hits = checkpoints
    .filter((c) => c.source !== 'manual' && c.timestamp >= from && c.timestamp < to)
    .sort((a, b) => a.timestamp - b.timestamp);
  if (hits.length === 0) return null;
  const byPath = new Map<string, boolean>();
  for (const rec of hits) {
    for (const f of rec.files) {
      const key = f.relativePath || f.filePath;
      // The earliest snapshot says whether the file was there before the turn.
      if (!byPath.has(key)) byPath.set(key, !f.existed);
    }
  }
  const live = hits.filter((c) => !c.restored);
  return {
    files: [...byPath].map(([path, created]) => ({ path, created })),
    undoIds: live.map((c) => c.id).reverse(),
    undone: live.length === 0,
  };
}
