import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Locks commands to folders on macOS (Apple's sandbox-exec) and Linux (bubblewrap, `bwrap`). Everything
 * can be read; only `write` can be changed, without `protect`. Whatever the command starts is locked too.
 *
 * A lock on files alone is easy to walk around: ask a program outside it to do the work. So the ways to
 * reach one (launch services, session bus, Docker, tmux) are closed as well.
 *
 * Not covered: reading files, the network, and on Linux two kinds of sockets: ones that programs keep in
 * unusual places such as the home folder, and an X11 screen that accepts any program of the same user.
 */
export interface LockedFolders {
  write: string[];
  protect: string[];
}

interface Start {
  exe: string;
  args: string[];
}

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** Rules see real paths, and on macOS /tmp and /var are links. */
function real(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

export function macLock({ write, protect }: LockedFolders, exe: string, args: string[]): Start {
  const params: string[] = [];
  /** Paths go in as parameters, so no folder name can change the rules. */
  const under = (name: string, dirs: string[]) =>
    dirs.map((dir, i) => {
      params.push('-D', `${name}${i}=${real(dir)}`);
      return `(subpath (param "${name}${i}"))`;
    });
  const inside = under('WRITE', write).join(' ');
  const kept = under('PROTECT', protect).join(' ');
  const rules = [
    '(version 1)',
    '(allow default)',
    '(deny file-write* file-link)',
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/ptmx") (literal "/dev/dtracehelper") (regex #"^/dev/fd/") (regex #"^/dev/ttys[0-9]+$"))',
    inside && `(allow file-write* file-link ${inside})`,
    kept && `(deny file-write* file-link ${kept})`,
    // Programs outside the lock that would start or change something when asked.
    '(deny appleevent-send lsopen job-creation user-preference-write)',
    '(deny signal)',
    '(allow signal (target self) (target same-sandbox))',
    '(deny network-outbound (remote unix-socket))',
    `(allow network-outbound (literal "/private/var/run/mDNSResponder")${inside ? ` ${inside}` : ''})`,
  ];
  return { exe: SANDBOX_EXEC, args: ['-p', rules.filter(Boolean).join('\n'), ...params, exe, ...args] };
}

export function linuxLock({ write, protect }: LockedFolders, exe: string, args: string[]): Start {
  const home = os.homedir();
  // Sockets of programs outside the lock live in these. Name lookup needs its part of /run back.
  const hidden = ['/tmp', '/run', path.join(home, '.docker', 'run'), path.join(home, '.docker', 'desktop')].filter((d) => fs.existsSync(d));
  const back = ['/run/systemd/resolve', '/run/NetworkManager/resolv.conf', '/run/resolvconf', '/run/current-system', '/run/opengl-driver', '/run/wrappers'];
  return {
    exe: 'bwrap',
    args: [
      '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
      ...hidden.flatMap((d) => ['--tmpfs', real(d)]),
      ...back.flatMap((d) => ['--ro-bind-try', d, d]),
      ...write.flatMap((d) => ['--bind', real(d), real(d)]),
      // Mounted on their own, so they cannot be renamed and replaced either.
      ...protect.flatMap((p) => ['--ro-bind', real(p), real(p)]),
      '--unshare-pid', '--unshare-ipc', '--die-with-parent', '--new-session',
      '--unsetenv', 'DISPLAY', '--unsetenv', 'XAUTHORITY', '--unsetenv', 'DBUS_SESSION_BUS_ADDRESS',
      '--', exe, ...args,
    ],
  };
}

export function posixLock(folders: LockedFolders, exe: string, args: string[]): Start {
  const existing = { write: folders.write, protect: folders.protect.filter((p) => fs.existsSync(p)) };
  return os.platform() === 'darwin' ? macLock(existing, exe, args) : linuxLock(existing, exe, args);
}

/** Why commands cannot be locked to this folder, or '' if they can. */
export function tooBroad(workspace: string, never: string[]): string {
  const dir = real(workspace);
  const holds = (inner: string) => !/^\.\.([\\/]|$)/.test(path.relative(dir, real(inner)));
  return [os.homedir(), ...never].some(holds) ? `${workspace} is too broad to lock commands to. Open a project folder inside it` : '';
}

/** Tries the lock once, so a missing or refused tool is explained before any command runs. */
export function tryPosixLock(folders: LockedFolders): Promise<void> {
  const { exe, args } = posixLock(folders, '/bin/sh', ['-c', 'exit 0']);
  return new Promise((resolve, reject) => {
    execFile(exe, args, { timeout: 20_000 }, (err, _out, stderr) => {
      if (!err) return resolve();
      if ((err as NodeJS.ErrnoException).code === 'ENOENT' && os.platform() !== 'darwin') {
        return reject(new Error('It needs bubblewrap: install the package "bubblewrap" (for example: sudo apt install bubblewrap)'));
      }
      const why = String(stderr).trim() || err.message;
      const blocked = /uid map|new namespace|Operation not permitted|loopback/i.test(why) && os.platform() !== 'darwin';
      reject(new Error(blocked ? `This Linux does not let bubblewrap make a sandbox; on newer Ubuntu it first needs an AppArmor profile (${why})` : why));
    });
  });
}
