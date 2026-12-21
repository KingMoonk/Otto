import path from 'node:path';

/** Pick Win32 path semantics when handling Windows-rooted workspaces (even when tested on macOS/Linux). */
function pathFor(ws: string): typeof path {
  return /^[a-zA-Z]:[\\/]/.test(ws) || ws.startsWith('\\\\') ? path.win32 : path;
}

/**
 * On Windows, a path rooted without a drive ("/home/user/proj/app.py", "/src/main.py") is a model
 * imagining Linux: left alone it lands at the root of the current drive (C:\home\...), outside the
 * project. Map it into the workspace instead. Returns null for anything that isn't such a path.
 */
export function mapForeignRootedPath(p: string, workspace: string): string | null {
  if (!/^[\\/](?![\\/])/.test(p)) return null; // not rooted, or a UNC path (\\server\share)
  const P = pathFor(workspace);
  const parts = p.split(/[\\/]+/).filter(Boolean);
  const wsName = P.basename(workspace).toLowerCase();
  // ".../<workspace folder>/rest" → workspace/rest
  const at = parts.map((x) => x.toLowerCase()).lastIndexOf(wsName);
  let rest: string[];
  if (at >= 0) rest = parts.slice(at + 1);
  else {
    // Drop the usual Linux/container prefixes; treat the remainder as project-relative.
    rest = parts;
    if (rest[0] === 'home' && rest.length > 2) rest = rest.slice(2);
    else if (['root', 'workspace', 'workspaces', 'app', 'project', 'code', 'tmp', 'mnt', 'usr', 'opt'].includes(rest[0])) rest = rest.slice(1);
  }
  return P.join(workspace, ...rest);
}

/**
 * "ws/c2/app.py" inside a workspace that already ends in ...\ws\c2: small models glue the tail of the
 * absolute project path onto a relative one. Strip the repeated part, but only when that subfolder
 * does not really exist (a Python package named like its repo must keep working).
 */
export function stripRepeatedWorkspacePrefix(rel: string, workspace: string, exists: (p: string) => boolean): string {
  const P = pathFor(workspace);
  if (!rel || P.isAbsolute(rel)) return rel;
  const wsParts = workspace.split(/[\\/]+/).filter(Boolean).map((s) => s.toLowerCase());
  let parts = rel.split(/[\\/]+/).filter((s) => s && s !== '.');
  // Just the project folder's own name ("c2") when no such subfolder exists: the project itself.
  // Likewise the tail of the project's own path ("ws\\c2", "scratch\\ws\\c2"), which models copy from it.
  if (
    parts.length >= 1 &&
    parts.length <= wsParts.length &&
    parts.every((s, i) => s.toLowerCase() === wsParts[wsParts.length - parts.length + i]) &&
    !exists(P.join(workspace, ...parts))
  )
    return '.';
  for (let guard = 0; guard < 4; guard++) {
    let cut = 0;
    for (let k = Math.min(parts.length - 1, wsParts.length); k >= 1; k--) {
      const head = parts.slice(0, k).map((s) => s.toLowerCase());
      const tail = wsParts.slice(wsParts.length - k);
      if (head.every((s, i) => s === tail[i])) {
        cut = k;
        break;
      }
    }
    if (!cut || exists(P.join(workspace, ...parts.slice(0, cut)))) break;
    parts = parts.slice(cut);
  }
  return parts.join(path.sep);
}

/**
 * A command that starts by changing directory, from the project folder: `cd <project name>` when no
 * such subfolder exists is dropped (it would fail, and models then try `cd ..`), and a cd that
 * leaves the project is refused (one run created its venv in the parent folder that way).
 */
export function checkLeadingCd(
  command: string,
  cwd: string,
  workspace: string,
  exists: (p: string) => boolean
): { command: string; error?: string } {
  const m = /^\s*cd\s+(?:\/d\s+)?(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))\s*(;|&&)?\s*/i.exec(command);
  if (!m) return { command };
  const P = pathFor(workspace);
  const target = m[1] ?? m[2] ?? m[3] ?? '';
  const rest = command.slice(m[0].length);
  const norm = (p: string) => P.resolve(p).toLowerCase().replace(/[\\/]+$/, '');
  const ws = norm(workspace);
  const mapped = stripRepeatedWorkspacePrefix(target, workspace, exists);
  if (mapped === '.' && !P.isAbsolute(target)) return { command: rest.trim() || 'Get-Location' };
  const dest = norm(P.isAbsolute(target) ? target : P.join(cwd, target));
  if (dest !== ws && !dest.startsWith(`${ws}${P.sep}`)) {
    return {
      command,
      error: `"cd ${target}" would leave the project folder (${workspace}). Commands already run in the project folder: drop the cd and keep everything (files, .venv) inside it.`,
    };
  }
  return { command };
}
