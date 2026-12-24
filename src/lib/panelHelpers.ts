import type { FileEntry } from '../../shared/types';

/** More rows than this at once make the first letter of a search freeze the window. */
export const FILE_MATCHES = 200;

export interface FileMatches {
  /** What to show: the matches with the folders they are in. Everything when nothing is searched for. */
  tree: FileEntry[];
  shown: number;
  total: number;
}

/** Searches a file tree by name and path. When there are too many matches, those by name come first. */
export function findFiles(entries: FileEntry[], query: string, most = FILE_MATCHES): FileMatches {
  const q = query.trim().toLowerCase();
  if (!q) return { tree: entries, shown: 0, total: 0 };
  const byName: FileEntry[] = [];
  const byPath: FileEntry[] = [];
  const look = (list: FileEntry[]) => {
    for (const e of list) {
      if (e.name.toLowerCase().includes(q)) byName.push(e);
      else if (e.relativePath.toLowerCase().includes(q)) byPath.push(e);
      if (e.children) look(e.children);
    }
  };
  look(entries);
  const total = byName.length + byPath.length;
  const chosen = new Set([...byName, ...byPath].slice(0, most));
  const keep = (list: FileEntry[]): FileEntry[] =>
    list.flatMap((e) => {
      const children = e.children && keep(e.children);
      return chosen.has(e) || children?.length ? [{ ...e, children }] : [];
    });
  return { tree: keep(entries), shown: chosen.size, total };
}

/** True when a terminal command should clear the shell panel and reset interactive input state. */
export function isTerminalClearCommand(raw: string): boolean {
  const t = raw.trim().toLowerCase();
  return t === '/clear' || t === '/cls' || t === 'cls' || t === 'clear';
}

/** Resolves the active Models panel tab, falling back to `catalog` whenever the Compare preview is off. */
export function resolveModelsHubTab(tab: 'catalog' | 'arena', comparisonOn: boolean): 'catalog' | 'arena' {
  return tab === 'arena' && comparisonOn ? 'arena' : 'catalog';
}
