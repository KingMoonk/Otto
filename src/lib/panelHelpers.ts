import type { FileEntry } from '../../shared/types';

/** True when a file entry (or any descendant directory entry) matches the Files panel filter query. */
export function fileEntryMatchesFilter(entry: FileEntry, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (entry.name.toLowerCase().includes(q) || entry.relativePath.toLowerCase().includes(q)) {
    return true;
  }
  return Boolean(entry.children?.some((child) => fileEntryMatchesFilter(child, q)));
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
