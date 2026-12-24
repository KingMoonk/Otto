import fs from 'node:fs';
import path from 'node:path';

/** What happened in a project since the last batch. Paths are absolute. */
export interface WorkspaceChanges {
  /** Created or changed files. */
  files: string[];
  /** Deleted or moved away: files, or whole folders. */
  removed: string[];
  /** Files or folders appeared or disappeared, so a file list is out of date. */
  tree: boolean;
}

export interface WorkspaceWatcher {
  close(): Promise<void>;
}

const IGNORED =
  /(^|[/\\])(\.git|node_modules|dist|dist-electron|release|build|\.next|coverage|\.cache|\.turbo|__pycache__|\.venv|venv|target|\.godot|\.gradle|\.vs|\.pytest_cache|\.mypy_cache|\.ruff_cache)([/\\]|$)/;
/** Folders below the project folder. The code index looks 7 deep. */
const MAX_DEPTH = 7;
/** A file counts as written once nothing happened to it for this long. */
const SETTLE_MS = 220;
/** A folder moved into the project is reported as one event; this many of its files are followed up. */
const MAX_MOVED_IN = 400;

const tooDeep = (rel: string) => rel.split(/[/\\]/).length > MAX_DEPTH + 1;

/**
 * Tells what changes in a project. Windows and macOS can watch a whole folder tree themselves, at no
 * cost. Watching every folder separately took 14 s, 23 s of processor time and 400 MB on a folder with
 * 6,000 others, so only Linux, which has nothing better, still does that.
 */
export function watchWorkspace(root: string, onChanges: (changes: WorkspaceChanges) => void, onError: (err: unknown) => void = () => undefined): WorkspaceWatcher {
  /** Path in the project -> when it last changed, and whether something may have appeared or gone. */
  const pending = new Map<string, { at: number; moved: boolean }>();
  let timer: NodeJS.Timeout | null = null;
  let closed = false;
  let lostTrack = false;

  const note = (rel: string, moved: boolean) => {
    if (closed || !rel || IGNORED.test(rel) || tooDeep(rel)) return;
    pending.set(rel, { at: Date.now(), moved: moved || pending.get(rel)?.moved === true });
    timer ??= setTimeout(flush, SETTLE_MS);
  };

  /** A folder that was moved in comes without events for what is inside. */
  const noteInside = async (rel: string) => {
    let left = MAX_MOVED_IN;
    const walk = async (dir: string): Promise<void> => {
      const entries = await fs.promises.readdir(path.join(root, dir), { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        const inner = path.join(dir, e.name);
        if (left <= 0 || closed || IGNORED.test(inner) || tooDeep(inner)) continue;
        if (e.isDirectory()) await walk(inner);
        else if (e.isFile() && !pending.has(inner)) {
          left--;
          note(inner, true);
        }
      }
    };
    await walk(rel);
  };

  const flush = async () => {
    const now = Date.now();
    const due = [...pending].filter(([, p]) => now - p.at >= SETTLE_MS - 5);
    for (const [rel] of due) pending.delete(rel);
    const out: WorkspaceChanges = { files: [], removed: [], tree: lostTrack };
    lostTrack = false;
    await Promise.all(
      due.map(async ([rel, { moved }]) => {
        const full = path.join(root, rel);
        const st = await fs.promises.stat(full).catch(() => null);
        if (!st) {
          out.removed.push(full);
          out.tree = true;
        } else if (st.isFile()) {
          out.files.push(full);
          if (moved) out.tree = true;
        } else if (moved && st.isDirectory()) {
          out.tree = true;
          await noteInside(rel);
        }
      })
    );
    timer = null;
    if (closed) return;
    if (pending.size > 0) timer = setTimeout(flush, SETTLE_MS / 2);
    if (out.files.length || out.removed.length || out.tree) onChanges(out);
  };

  let stopWatching: () => Promise<void> | void;
  if (process.platform === 'win32' || process.platform === 'darwin') {
    const watcher = fs.watch(root, { recursive: true }, (event, name) => {
      if (closed) return;
      if (name === null) {
        // Too much happened at once for Windows to list.
        lostTrack = true;
        timer ??= setTimeout(flush, SETTLE_MS);
        return;
      }
      // Once the project folder itself is gone, Windows reports that without end.
      if (path.isAbsolute(name)) {
        if (!fs.existsSync(root)) void close();
        return;
      }
      note(name, event === 'rename');
    });
    watcher.on('error', (err) => {
      void close();
      onError(err);
    });
    stopWatching = () => watcher.close();
  } else {
    // Only Linux needs chokidar; lazy-loading keeps it off the Windows/macOS startup path.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const chokidarMod = require('chokidar') as typeof import('chokidar');
    const chokidar = (chokidarMod as unknown as { default?: typeof import('chokidar') }).default ?? chokidarMod;
    const watcher = chokidar.watch(root, { ignored: (p) => IGNORED.test(path.relative(root, p)), ignoreInitial: true, depth: MAX_DEPTH });
    watcher.on('all', (event, full) => note(path.relative(root, full), event !== 'change'));
    watcher.on('error', onError);
    stopWatching = () => watcher.close();
  }

  const close = async () => {
    if (closed) return;
    closed = true;
    if (timer) clearTimeout(timer);
    pending.clear();
    await stopWatching();
  };
  return { close };
}
