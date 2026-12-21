import path from 'node:path';

/**
 * Resolves a candidate path relative to rootDir and returns the normalized
 * absolute path if it stays strictly inside rootDir, or null if it escapes.
 */
export function resolveSafePath(rootDir, candidate) {
  if (typeof candidate !== 'string' || candidate.includes('\0')) {
    return null;
  }
  const root = path.resolve(rootDir);
  const cleaned = candidate.replace(/\\/g, '/');
  const resolved = path.resolve(root, cleaned);
  if (resolved === root) return resolved;
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (process.platform === 'win32') {
    return resolved.toLowerCase().startsWith(prefix.toLowerCase()) ? resolved : null;
  }
  return resolved.startsWith(prefix) ? resolved : null;
}
