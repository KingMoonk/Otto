/**
 * File filter for search tools. Models send every shape: "*.py", "**\/*.ts", ".py", "py",
 * "src/*.tsx", "*.{ts,tsx}", "main.py". Matches against the workspace-relative path (forward slashes).
 */
export function makeGlobMatcher(glob: string): (relPath: string) => boolean {
  const g = glob.trim().replace(/\\/g, '/');
  if (!g || g === '*' || g === '**' || g === '**/*') return () => true;
  // Bare extension: "py" or ".py"
  if (/^\.?[\w-]+$/.test(g) && !/[*?{]/.test(g) && (g.startsWith('.') || g.length <= 5)) {
    const ext = `.${g.replace(/^\./, '').toLowerCase()}`;
    return (p) => p.toLowerCase().endsWith(ext);
  }
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === '*') {
      if (g[i + 1] === '*') {
        re += '.*';
        i++;
        if (g[i + 1] === '/') i++;
      } else re += '[^/]*';
    } else if (ch === '?') re += '[^/]';
    else if (ch === '{') {
      const close = g.indexOf('}', i);
      if (close < 0) re += '\\{';
      else {
        re += `(?:${g.slice(i + 1, close).split(',').map((s) => s.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|')})`;
        i = close;
      }
    } else re += ch.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  // No folder in the pattern: match the file name anywhere in the tree.
  const rx = new RegExp(g.includes('/') ? `^${re}$` : `(?:^|/)${re}$`, 'i');
  return (p) => rx.test(p.replace(/\\/g, '/'));
}

/** Folders a code search never needs to walk (dependencies, environments, build output). */
export const SEARCH_SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'dist-electron', 'release', '.venv', 'venv', 'env', '__pycache__',
  'site-packages', '.mypy_cache', '.pytest_cache', '.next', 'build', 'target', '.idea', '.vscode',
]);
