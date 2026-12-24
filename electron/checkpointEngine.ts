import fs from 'node:fs';
import path from 'node:path';
import type { CheckpointFileSnapshot, CheckpointRecord } from '../shared/types';
import { readJsonFile, writeJsonAtomic } from './store';

/** Files above this are not snapshotted. */
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
/** Match `MAX_INLINE_DIFF_BYTES` in shared/turnChanges.ts so IPC never ships large or binary blobs. */
const MAX_RENDERER_PREVIEW_BYTES = 120_000;
const MAX_CHECKPOINTS = 40;

type StoredCheckpointFileSnapshot = CheckpointFileSnapshot & { externalized?: boolean };
type StoredCheckpointRecord = Omit<CheckpointRecord, 'files'> & { files: StoredCheckpointFileSnapshot[] };

function sameWorkspaceRoot(a: string, b: string): boolean {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

function isFileInsideWorkspace(filePath: string, workspacePath: string): boolean {
  const root = path.resolve(workspacePath).toLowerCase();
  const abs = path.resolve(filePath).toLowerCase();
  return abs === root || abs.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`);
}

/**
 * Multi-File Checkpoint & Instant Time-Travel Undo Engine:
 * Automatically snapshots exact before-edit file state before any AI edit (`write_file`,
 * `edit_file`, `propose_edit` accept) so users can undo Otto's edits in 1 click.
 * Snapshot blobs live in per-checkpoint files under `dataDir/checkpoints/<id>.json` so each edit
 * writes only its own snapshot + a tiny metadata index instead of rewriting all 40 blobs.
 */
export class CheckpointEngine {
  private filePath: string;
  private blobsDir: string;
  private records: CheckpointRecord[] = [];

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'checkpoints.json');
    this.blobsDir = path.join(dataDir, 'checkpoints');
    this.load();
  }

  private blobPath(id: string): string {
    const safeId = id.replace(/[^a-zA-Z0-9._-]/g, '_');
    return path.join(this.blobsDir, `${safeId}.json`);
  }

  private load(): void {
    try {
      const raw = readJsonFile<StoredCheckpointRecord[]>(this.filePath, []).filter(
        (r) => r && typeof r === 'object' && typeof r.id === 'string' && Array.isArray(r.files)
      );
      this.records = raw.map((rec) => {
        const hasExternal = rec.files.some((f) => f && f.externalized);
        if (!hasExternal) {
          return {
            ...rec,
            files: rec.files.map(({ externalized: _ext, ...rest }) => rest),
          };
        }
        const blobFiles = readJsonFile<CheckpointFileSnapshot[]>(this.blobPath(rec.id), []);
        if (blobFiles.length === rec.files.length) {
          return { ...rec, files: blobFiles };
        }
        return {
          ...rec,
          files: rec.files.map(({ externalized, ...rest }, i) => {
            if (blobFiles[i]) return blobFiles[i];
            return externalized ? { ...rest, skipped: true } : rest;
          }),
        };
      });
    } catch {
      this.records = [];
    }
  }

  private saveBlob(rec: CheckpointRecord): boolean {
    try {
      fs.mkdirSync(this.blobsDir, { recursive: true });
      writeJsonAtomic(this.blobPath(rec.id), rec.files, false);
      return true;
    } catch {
      return false;
    }
  }

  private removeBlob(id: string): void {
    try {
      fs.unlinkSync(this.blobPath(id));
    } catch {
      // ignore missing blob
    }
  }

  private saveIndex(externalizedIds?: Set<string>): void {
    try {
      const trimmed = this.records.slice(0, MAX_CHECKPOINTS);
      const index: StoredCheckpointRecord[] = trimmed.map((rec) => {
        const isExt = externalizedIds ? externalizedIds.has(rec.id) : fs.existsSync(this.blobPath(rec.id));
        if (!isExt) return rec;
        return {
          ...rec,
          files: rec.files.map((f) => ({
            filePath: f.filePath,
            relativePath: f.relativePath,
            existed: f.existed,
            beforeContent: '',
            ...(f.encoding ? { encoding: f.encoding } : {}),
            ...(f.skipped ? { skipped: f.skipped } : {}),
            externalized: true,
          })),
        };
      });
      writeJsonAtomic(this.filePath, index, false);
    } catch {
      // ignore disk errors
    }
  }

  list(): CheckpointRecord[] {
    return [...this.records];
  }

  /**
   * Lightweight copy for IPC broadcasts: strips binary and >120 KB beforeContent blobs that
   * TurnChangesCard never previews, while keeping full snapshots intact for `restore()`.
   */
  listForRenderer(): CheckpointRecord[] {
    return this.records.map((rec) => ({
      ...rec,
      files: rec.files.map((f) => {
        const omit =
          Boolean(f.skipped) ||
          f.encoding === 'base64' ||
          (typeof f.beforeContent === 'string' && f.beforeContent.length > MAX_RENDERER_PREVIEW_BYTES);
        if (!omit) return f;
        return {
          ...f,
          beforeContent: '',
          previewOmitted: true,
        };
      }),
    }));
  }

  captureBeforeEdit(
    workspacePath: string,
    targetPaths: string[],
    label: string,
    source: CheckpointRecord['source'],
    turnId?: string
  ): CheckpointRecord {
    const resolvedWs = path.resolve(workspacePath);
    const snapshots: CheckpointFileSnapshot[] = [];
    for (const absPath of targetPaths) {
      const normalized = path.normalize(absPath);
      const rel = path.relative(resolvedWs, normalized).replace(/\\/g, '/');
      const existed = fs.existsSync(normalized);
      let beforeContent = '';
      let encoding: CheckpointFileSnapshot['encoding'] = 'utf8';
      let skipped = false;
      if (existed) {
        try {
          const st = fs.statSync(normalized);
          if (!st.isFile() || st.size > MAX_SNAPSHOT_BYTES) {
            skipped = true;
          } else {
            const buf = fs.readFileSync(normalized);
            const text = buf.toString('utf8');
            // Binary (non round-tripping) content was previously corrupted on restore; keep it exact.
            if (Buffer.from(text, 'utf8').equals(buf)) {
              beforeContent = text;
            } else {
              beforeContent = buf.toString('base64');
              encoding = 'base64';
            }
          }
        } catch {
          // Unreadable: do not risk overwriting it with an empty snapshot on restore.
          skipped = true;
        }
      }
      snapshots.push({
        filePath: normalized,
        relativePath: rel,
        existed,
        beforeContent,
        ...(encoding === 'base64' ? { encoding } : {}),
        ...(skipped ? { skipped } : {}),
      });
    }

    const rec: CheckpointRecord = {
      id: `ckpt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label,
      source,
      timestamp: Date.now(),
      files: snapshots,
      restored: false,
      turnId,
      workspacePath: resolvedWs,
    };

    const next = [rec, ...this.records];
    const evicted = next.slice(MAX_CHECKPOINTS);
    this.records = next.slice(0, MAX_CHECKPOINTS);
    this.saveBlob(rec);
    for (const old of evicted) this.removeBlob(old.id);
    this.saveIndex();
    return rec;
  }

  private restoreSnapshot(snap: CheckpointFileSnapshot): boolean {
    if (snap.skipped) return false;
    if (snap.existed) {
      fs.mkdirSync(path.dirname(snap.filePath), { recursive: true });
      if (snap.encoding === 'base64') {
        fs.writeFileSync(snap.filePath, Buffer.from(snap.beforeContent, 'base64'));
      } else {
        fs.writeFileSync(snap.filePath, snap.beforeContent, 'utf8');
      }
    } else if (fs.existsSync(snap.filePath)) {
      fs.unlinkSync(snap.filePath);
    }
    return true;
  }

  restore(checkpointId: string): { ok: boolean; restoredPaths: string[]; turnId?: string; error?: string } {
    const idx = this.records.findIndex((r) => r.id === checkpointId);
    if (idx < 0) return { ok: false, restoredPaths: [], error: 'Checkpoint not found' };

    const rec = this.records[idx];
    const restoredPaths: string[] = [];

    try {
      for (const snap of rec.files) {
        if (this.restoreSnapshot(snap)) {
          restoredPaths.push(snap.filePath);
        }
      }

      this.records[idx] = { ...rec, restored: true };
      this.saveIndex();
      return { ok: true, restoredPaths, turnId: rec.turnId };
    } catch (err) {
      return {
        ok: false,
        restoredPaths,
        error: err instanceof Error ? err.message : 'Restore failed',
      };
    }
  }

  private matchesWorkspace(rec: CheckpointRecord, workspacePath: string): boolean {
    if (rec.workspacePath) return sameWorkspaceRoot(rec.workspacePath, workspacePath);
    return rec.files.length > 0 && rec.files.every((f) => isFileInsideWorkspace(f.filePath, workspacePath));
  }

  /**
   * Puts every file the agent changed at or after `since` (scoped to `workspacePath` when given)
   * back to its earliest snapshot in the range — restoring each file once and saving the index once.
   */
  restoreSince(
    since: number,
    workspacePath?: string
  ): { ok: boolean; restoredPaths: string[]; count: number; turnIds: string[]; error?: string } {
    const hits = this.records
      .filter(
        (r) =>
          r.timestamp >= since &&
          !r.restored &&
          (!workspacePath || this.matchesWorkspace(r, workspacePath))
      )
      .sort((a, b) => a.timestamp - b.timestamp);

    if (hits.length === 0) {
      return { ok: true, restoredPaths: [], count: 0, turnIds: [] };
    }

    // Earliest snapshot per file gives the exact pre-range state in a single write per file.
    const earliestByFile = new Map<string, CheckpointFileSnapshot>();
    const turnIds = new Set<string>();
    for (const rec of hits) {
      if (rec.turnId) turnIds.add(rec.turnId);
      for (const snap of rec.files) {
        const key = path.normalize(snap.filePath).toLowerCase();
        if (!earliestByFile.has(key)) earliestByFile.set(key, snap);
      }
    }

    const restoredPaths: string[] = [];
    try {
      for (const snap of earliestByFile.values()) {
        if (this.restoreSnapshot(snap)) {
          restoredPaths.push(snap.filePath);
        }
      }
      const hitIds = new Set(hits.map((h) => h.id));
      this.records = this.records.map((r) => (hitIds.has(r.id) ? { ...r, restored: true } : r));
      this.saveIndex();
      return { ok: true, restoredPaths, count: hits.length, turnIds: [...turnIds] };
    } catch (err) {
      return {
        ok: false,
        restoredPaths,
        count: hits.length,
        turnIds: [...turnIds],
        error: err instanceof Error ? err.message : 'Restore failed',
      };
    }
  }

  clear(): void {
    const ids = this.records.map((r) => r.id);
    this.records = [];
    for (const id of ids) this.removeBlob(id);
    try {
      if (fs.existsSync(this.blobsDir)) {
        for (const f of fs.readdirSync(this.blobsDir)) {
          try {
            fs.unlinkSync(path.join(this.blobsDir, f));
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
    this.saveIndex();
  }
}
