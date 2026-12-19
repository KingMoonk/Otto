/**
 * Review mode for Otto's edits: instead of writing files, Otto's write_file / edit_file calls
 * become suggestions (one per file, accumulating the turn's changes). People accept or reject
 * them hunk by hunk; accepting merges the chosen hunks onto the file as it is now (three-way),
 * so anything typed since Otto read the file is kept.
 */
import type { EditSuggestion } from '../shared/types';
import { applyHunks, diffLines } from '../shared/lineDiff';

interface Entry {
  id: string;
  key: string;
  filePath: string;
  relativePath: string;
  /** File text the suggestion is relative to. */
  base: string;
  /** Text with every suggested change applied. */
  proposed: string;
  author: string;
  explanation: string;
  createdAt: number;
  updatedAt: number;
  version: number;
  /** True when the file lives on a collab host (applied over the link). */
  remote: boolean;
  /** Agent turns that contributed to this suggestion (for learning from the user's verdict). */
  turnIds: Set<string>;
  acceptedAny: boolean;
}

/** What the user decided about a turn's suggested edits. */
export type SuggestionVerdict = 'accepted' | 'rejected';

export interface ApplyResult {
  ok: boolean;
  error?: string;
  conflicts?: number;
}

const MAX_SUGGESTIONS = 60;

export class SuggestionEngine {
  private entries = new Map<string, Entry>();

  constructor(
    private onChanged: (list: EditSuggestion[]) => void,
    private onVerdict?: (turnIds: string[], verdict: SuggestionVerdict) => void
  ) {}

  private verdict(e: Entry, v: SuggestionVerdict): void {
    if (e.turnIds.size === 0 || !this.onVerdict) return;
    try {
      this.onVerdict([...e.turnIds], v);
    } catch {
      // learning is best-effort
    }
  }

  private keyOf(filePath: string, remote: boolean): string {
    return `${remote ? 'remote:' : ''}${filePath.replace(/\\/g, '/').toLowerCase()}`;
  }

  private emit(): void {
    this.onChanged(this.list());
  }

  /** The text Otto should see for a file it has pending suggestions on. */
  pendingTextFor(filePath: string, remote = false): string | undefined {
    return this.entries.get(this.keyOf(filePath, remote))?.proposed;
  }

  suggest(input: {
    filePath: string;
    relativePath: string;
    base: string;
    proposed: string;
    author: string;
    explanation?: string;
    remote?: boolean;
    turnId?: string;
  }): EditSuggestion | null {
    const remote = Boolean(input.remote);
    const key = this.keyOf(input.filePath, remote);
    const now = Date.now();
    const existing = this.entries.get(key);
    if (existing) {
      existing.proposed = input.proposed;
      existing.updatedAt = now;
      existing.version++;
      if (input.turnId) existing.turnIds.add(input.turnId);
      if (input.explanation) existing.explanation = input.explanation;
      if (existing.proposed === existing.base) this.entries.delete(key);
    } else {
      if (input.base === input.proposed) return null;
      if (this.entries.size >= MAX_SUGGESTIONS) {
        // Drop the oldest untouched suggestion rather than grow without bound
        const oldest = Array.from(this.entries.values()).sort((a, b) => a.updatedAt - b.updatedAt)[0];
        if (oldest) this.entries.delete(oldest.key);
      }
      this.entries.set(key, {
        id: `sug-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        key,
        filePath: input.filePath,
        relativePath: input.relativePath,
        base: input.base,
        proposed: input.proposed,
        author: input.author,
        explanation: input.explanation || '',
        createdAt: now,
        updatedAt: now,
        version: 1,
        remote,
        turnIds: new Set(input.turnId ? [input.turnId] : []),
        acceptedAny: false,
      });
    }
    this.emit();
    const e = this.entries.get(key);
    return e ? this.view(e) : null;
  }

  private view(e: Entry): EditSuggestion {
    const hunks = diffLines(e.base, e.proposed);
    let added = 0;
    let removed = 0;
    for (const h of hunks) {
      added += h.newLines.length;
      removed += h.oldLines.length;
    }
    return {
      id: e.id,
      filePath: e.filePath,
      relativePath: e.relativePath,
      author: e.author,
      explanation: e.explanation,
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
      version: e.version,
      remote: e.remote,
      added,
      removed,
      hunks: hunks.map((h, index) => ({
        index,
        baseStart: h.baseStart,
        oldLines: h.oldLines.map(stripEol),
        newLines: h.newLines.map(stripEol),
      })),
    };
  }

  list(): EditSuggestion[] {
    return Array.from(this.entries.values())
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((e) => this.view(e));
  }

  private find(id: string): Entry | undefined {
    for (const e of this.entries.values()) if (e.id === id) return e;
    return undefined;
  }

  private pick(e: Entry, hunks: number[] | 'all') {
    const all = diffLines(e.base, e.proposed);
    const chosen = hunks === 'all' ? all : all.filter((_, i) => hunks.includes(i));
    const rest = hunks === 'all' ? [] : all.filter((_, i) => !hunks.includes(i));
    return { chosen, rest };
  }

  /**
   * Accepts hunks: `apply` merges `theirs` (base + chosen hunks) onto the current file and writes
   * it. Unchosen hunks stay suggested.
   */
  async accept(
    id: string,
    version: number,
    hunks: number[] | 'all',
    apply: (target: { filePath: string; relativePath: string; remote: boolean; base: string }, theirs: string) => Promise<ApplyResult>
  ): Promise<ApplyResult> {
    const e = this.find(id);
    if (!e) return { ok: false, error: 'This suggestion is gone (already accepted or rejected).' };
    if (e.version !== version) return { ok: false, error: 'Otto updated this suggestion; review it again.' };
    const { chosen, rest } = this.pick(e, hunks);
    if (chosen.length === 0) return { ok: true, conflicts: 0 };
    const theirs = applyHunks(e.base, chosen);
    const res = await apply({ filePath: e.filePath, relativePath: e.relativePath, remote: e.remote, base: e.base }, theirs);
    if (!res.ok) return res;
    e.acceptedAny = true;
    this.verdict(e, 'accepted');
    // Still the same entry? (Otto may have added to it while we were writing)
    if (this.entries.get(e.key) === e) {
      if (rest.length === 0 && e.version === version) this.entries.delete(e.key);
      else {
        e.base = theirs;
        e.version++;
        e.updatedAt = Date.now();
        if (e.base === e.proposed) this.entries.delete(e.key);
      }
    }
    this.emit();
    return res;
  }

  reject(id: string, version: number, hunks: number[] | 'all'): ApplyResult {
    const e = this.find(id);
    if (!e) return { ok: false, error: 'This suggestion is gone (already accepted or rejected).' };
    if (e.version !== version) return { ok: false, error: 'Otto updated this suggestion; review it again.' };
    const { rest } = this.pick(e, hunks);
    if (rest.length === 0) {
      this.entries.delete(e.key);
      // Turned down everything Otto suggested here: a negative example for training.
      if (!e.acceptedAny) this.verdict(e, 'rejected');
    } else {
      e.proposed = applyHunks(e.base, rest);
      e.version++;
      e.updatedAt = Date.now();
    }
    this.emit();
    return { ok: true };
  }

  /** Leaving a collab room: suggestions for the host's files can no longer be applied. */
  dropRemote(): void {
    let changed = false;
    for (const [k, e] of this.entries) {
      if (e.remote) {
        this.entries.delete(k);
        changed = true;
      }
    }
    if (changed) this.emit();
  }
}

function stripEol(l: string): string {
  return l.replace(/\r?\n$/, '');
}
