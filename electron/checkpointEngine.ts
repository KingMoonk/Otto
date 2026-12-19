import fs from 'node:fs';
import path from 'node:path';
import type { CheckpointFileSnapshot, CheckpointRecord } from '../shared/types';
import { readJsonFile, writeJsonAtomic } from './store';

/** Files above this are not snapshotted (40 checkpoints are rewritten as one JSON on every edit). */
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

/**
 * Multi-File Checkpoint & Instant Time-Travel Undo Engine:
 * Automatically snapshots exact before-edit file state before any AI edit (`write_file`,
 * `edit_file`, `propose_edit` accept) so users can undo Jack's edits in 1 click.
 */
export class CheckpointEngine {
  private filePath: string;
  private records: CheckpointRecord[] = [];

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.filePath = path.join(dataDir, 'checkpoints.json');
    this.load();
  }

  private load(): void {
    try {
      this.records = readJsonFile<CheckpointRecord[]>(this.filePath, []).filter(
        (r) => r && typeof r === 'object' && typeof r.id === 'string' && Array.isArray(r.files)
      );
    } catch {
      this.records = [];
    }
  }

  private save(): void {
    try {
      writeJsonAtomic(this.filePath, this.records.slice(0, 40), false);
    } catch {
      // ignore disk errors
    }
  }

  list(): CheckpointRecord[] {
    return [...this.records];
  }

  captureBeforeEdit(
    workspacePath: string,
    targetPaths: string[],
    label: string,
    source: CheckpointRecord['source'],
    turnId?: string
  ): CheckpointRecord {
    const snapshots: CheckpointFileSnapshot[] = [];
    for (const absPath of targetPaths) {
      const normalized = path.normalize(absPath);
      const rel = path.relative(workspacePath, normalized).replace(/\\/g, '/');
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
    };

    this.records = [rec, ...this.records].slice(0, 40);
    this.save();
    return rec;
  }

  restore(checkpointId: string): { ok: boolean; restoredPaths: string[]; turnId?: string; error?: string } {
    const idx = this.records.findIndex((r) => r.id === checkpointId);
    if (idx < 0) return { ok: false, restoredPaths: [], error: 'Checkpoint not found' };

    const rec = this.records[idx];
    const restoredPaths: string[] = [];

    try {
      for (const snap of rec.files) {
        if (snap.skipped) continue;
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
        restoredPaths.push(snap.filePath);
      }

      this.records[idx] = { ...rec, restored: true };
      this.save();
      return { ok: true, restoredPaths, turnId: rec.turnId };
    } catch (err) {
      return {
        ok: false,
        restoredPaths,
        error: err instanceof Error ? err.message : 'Restore failed',
      };
    }
  }

  /**
   * Puts every file the agent changed at or after `since` back the way it was, newest
   * checkpoint first so each file ends at its oldest snapshot in the range.
   */
  restoreSince(since: number): { ok: boolean; restoredPaths: string[]; count: number; turnIds: string[]; error?: string } {
    const hits = this.records.filter((r) => r.timestamp >= since && !r.restored).sort((a, b) => b.timestamp - a.timestamp);
    const paths = new Set<string>();
    const turnIds = new Set<string>();
    for (const rec of hits) {
      const res = this.restore(rec.id);
      if (!res.ok) return { ok: false, restoredPaths: [...paths], count: hits.length, turnIds: [...turnIds], error: res.error };
      res.restoredPaths.forEach((p) => paths.add(p));
      if (rec.turnId) turnIds.add(rec.turnId);
    }
    return { ok: true, restoredPaths: [...paths], count: hits.length, turnIds: [...turnIds] };
  }

  clear(): void {
    this.records = [];
    this.save();
  }
}
