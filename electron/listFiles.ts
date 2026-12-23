import fs from 'node:fs';
import path from 'node:path';
import type { FileEntry } from '../shared/types';

const SKIP = new Set(['node_modules', '.git', 'dist', 'dist-electron', '__pycache__', '.venv']);

/**
 * The file tree for the explorer, folders first, `maxDepth` folders deep. The lists refresh whenever a
 * file appears, so on a big project the app must not wait for it.
 */
export async function listWorkspaceFiles(dirPath: string, rootPath: string, maxDepth: number, curDepth = 0): Promise<FileEntry[]> {
  if (curDepth > maxDepth) return [];
  const entries = await fs.promises.readdir(dirPath, { withFileTypes: true }).catch(() => []);
  const items = await Promise.all(
    entries.map(async (e): Promise<FileEntry | null> => {
      if (SKIP.has(e.name)) return null;
      const full = path.join(dirPath, e.name);
      const stat = await fs.promises.stat(full).catch(() => null);
      if (!stat) return null;
      const item: FileEntry = {
        name: e.name,
        path: full,
        relativePath: path.relative(rootPath, full).replace(/\\/g, '/'),
        isDirectory: e.isDirectory(),
        size: stat.size,
        modifiedAt: stat.mtimeMs,
      };
      if (e.isDirectory() && curDepth < maxDepth) item.children = await listWorkspaceFiles(full, rootPath, maxDepth, curDepth + 1);
      return item;
    })
  );
  return items
    .filter((i) => i !== null)
    .sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));
}
