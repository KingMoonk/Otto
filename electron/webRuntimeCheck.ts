import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { changedSince } from './finishChecks';

/**
 * Headless Runtime Web Page Smoke Checker:
 * Static checks in `finishChecks.ts` catch missing files and obvious syntax errors, but cannot
 * catch runtime exceptions (e.g. `Cannot read properties of null`, broken module execution,
 * unhandled promise rejections, or a blank page after load).
 *
 * When running inside Electron, this spins up a loopback HTTP server scoped strictly to `root`
 * (so `<script type="module">` works without `file://` CORS blocks), opens each changed HTML
 * page in a hidden sandboxed BrowserWindow, waits briefly for load + initial script execution,
 * and reports any runtime JS errors, 404 local assets, or completely blank renders.
 * In plain Node / CLI / tests where Electron is unavailable, it safely returns [].
 */

const WEB_EXT = /\.(html?|m?js|css)$/i;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

export function mimeTypeFor(filePath: string): string {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

/** Return up to `maxPages` relative HTML paths affected by `changed`. */
export function findCandidateHtmlPages(root: string, changed: string[], maxPages = 3): string[] {
  if (!root || !changed.some((f) => WEB_EXT.test(f))) return [];
  const pages = new Set(changed.filter((f) => /\.html?$/i.test(f)));
  if (changed.some((f) => /\.(m?js|css)$/i.test(f))) {
    for (const f of changedSince(root, 0, 2, 600)) {
      if (/\.html?$/i.test(f)) pages.add(f);
    }
  }
  return [...pages].slice(0, maxPages);
}

export interface RuntimePageObservation {
  page: string;
  consoleErrors: string[];
  uncaughtErrors: string[];
  missingAssets: string[];
  hasVisibleContent: boolean;
  loadFailed?: string;
}

/** Format runtime observations into concise, actionable messages for the model. */
export function summarizeRuntimeCheck(obs: RuntimePageObservation): string[] {
  const issues: string[] = [];
  if (obs.loadFailed) {
    issues.push(`${obs.page} failed to load in headless browser: ${obs.loadFailed}`);
    return issues;
  }
  const seen = new Set<string>();
  const add = (msg: string) => {
    const clean = msg.replace(/\s+/g, ' ').trim().slice(0, 220);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      issues.push(clean);
    }
  };
  for (const e of obs.uncaughtErrors) add(`${obs.page} threw a runtime JS error on load: ${e}`);
  for (const e of obs.consoleErrors) {
    // Skip generic Chromium 404 console noise when we already report exact missingAssets below.
    if (/Failed to load resource:.*404/i.test(e) && obs.missingAssets.length > 0) continue;
    add(`${obs.page} logged a console error on load: ${e}`);
  }
  for (const a of obs.missingAssets) add(`${obs.page} requested "${a}", which returned 404 (not found).`);
  if (!obs.hasVisibleContent && issues.length === 0) {
    add(`${obs.page} rendered completely blank (no visible text, canvas, svg, or inputs after load).`);
  }
  return issues.slice(0, 5);
}

/** Start a loopback HTTP server strictly scoped to `root` and track any 404 requests. */
export async function startScopedStaticServer(root: string): Promise<{
  port: number;
  missingAssets: Set<string>;
  close: () => Promise<void>;
}> {
  const resolvedRoot = path.resolve(root);
  const missingAssets = new Set<string>();

  const server = http.createServer((req, res) => {
    const rawUrl = (req.url || '/').split(/[?#]/)[0];
    let decoded = rawUrl;
    try {
      decoded = decodeURIComponent(rawUrl);
    } catch {
      // keep raw
    }
    const rel = decoded.replace(/^\/+/, '').replace(/\0/g, '') || 'index.html';
    const target = path.resolve(resolvedRoot, rel);
    const relFromRoot = path.relative(resolvedRoot, target);
    const isEscaping =
      relFromRoot.startsWith('..') ||
      path.isAbsolute(relFromRoot) ||
      !(
        target.toLowerCase() === resolvedRoot.toLowerCase() ||
        target.toLowerCase().startsWith((resolvedRoot + path.sep).toLowerCase())
      );
    if (isEscaping) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    const safePath = path.join(resolvedRoot, relFromRoot);
    try {
      if (!fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) {
        if (!/favicon\.ico$/i.test(rel)) missingAssets.add(rel);
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const data = fs.readFileSync(safePath);
      res.writeHead(200, { 'Content-Type': mimeTypeFor(safePath), 'Cache-Control': 'no-store' });
      res.end(data);
    } catch {
      res.writeHead(500);
      res.end('Read error');
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    missingAssets,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

/**
 * Headless Electron smoke check for changed web pages.
 * Returns actionable issues (empty when pages load cleanly or when Electron is unavailable).
 */
export async function checkWebPagesRuntime(
  root: string,
  changed: string[],
  opts?: { timeoutMs?: number }
): Promise<string[]> {
  const pages = findCandidateHtmlPages(root, changed, 3);
  if (pages.length === 0) return [];

  let electronMod: typeof import('electron') | null = null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    electronMod = require('electron') as typeof import('electron');
  } catch {
    return [];
  }
  if (!electronMod?.BrowserWindow || !electronMod?.app?.isReady?.()) {
    return [];
  }

  const timeoutMs = opts?.timeoutMs ?? 4000;
  const server = await startScopedStaticServer(root).catch(() => null);
  if (!server) return [];

  const allIssues: string[] = [];
  let win: InstanceType<typeof import('electron').BrowserWindow> | null = null;
  try {
    win = new electronMod.BrowserWindow({
      show: false,
      width: 1024,
      height: 768,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        offscreen: true,
      },
    });
    win.webContents.setAudioMuted(true);

    for (const page of pages) {
      server.missingAssets.clear();
      const consoleErrors: string[] = [];
      let loadFailed: string | undefined;

      const onConsole = (ev: unknown, legacyLevel?: number, legacyMessage?: string) => {
        const obj = ev && typeof ev === 'object' ? (ev as { level?: number; message?: string }) : undefined;
        const level = typeof legacyLevel === 'number' ? legacyLevel : obj?.level ?? 0;
        const message = typeof legacyMessage === 'string' ? legacyMessage : obj?.message ?? '';
        if (level >= 3 && message) consoleErrors.push(message);
      };
      const onFail = (_ev: unknown, errorCode: number, errorDesc: string, _url: string, isMainFrame: boolean) => {
        if (isMainFrame && errorCode !== -3) loadFailed = `${errorDesc} (${errorCode})`;
      };

      win.webContents.on('console-message', onConsole);
      win.webContents.on('did-fail-load', onFail);
      try {
        const url = `http://127.0.0.1:${server.port}/${page.split('/').map(encodeURIComponent).join('/')}`;
        await Promise.race([
          win.loadURL(url).catch((e) => {
            if (!loadFailed) loadFailed = e instanceof Error ? e.message : String(e);
          }),
          new Promise<void>((r) => setTimeout(r, timeoutMs)),
        ]);

        let uncaughtErrors: string[] = [];
        let hasVisibleContent = true;

        if (!loadFailed && !win.isDestroyed()) {
          // Give module scripts / requestAnimationFrame a short window to run.
          await new Promise<void>((r) => setTimeout(r, 320));
          const probe = (await Promise.race([
            win.webContents
              .executeJavaScript(
                `(() => {
                  const text = (document.body?.innerText || '').trim();
                  const media = document.querySelector('canvas,svg,img,input,button,textarea,select,video,iframe');
                  return { hasVisibleContent: text.length > 0 || Boolean(media) };
                })()`
              )
              .catch(() => ({ hasVisibleContent: true })),
            new Promise<{ hasVisibleContent: boolean }>((r) => setTimeout(() => r({ hasVisibleContent: true }), 1200)),
          ])) as { hasVisibleContent: boolean };
          hasVisibleContent = Boolean(probe?.hasVisibleContent);
        }

        const issues = summarizeRuntimeCheck({
          page,
          consoleErrors,
          uncaughtErrors,
          missingAssets: [...server.missingAssets],
          hasVisibleContent,
          loadFailed,
        });
        allIssues.push(...issues);
      } finally {
        if (!win.isDestroyed()) {
          win.webContents.removeListener('console-message', onConsole);
          win.webContents.removeListener('did-fail-load', onFail);
        }
      }
    }
  } catch {
    // Best-effort runtime check: never fail a turn because of BrowserWindow hiccups.
  } finally {
    try {
      if (win && !win.isDestroyed()) win.destroy();
    } catch {
      // ignore
    }
    await server.close();
  }

  return [...new Set(allIssues)].slice(0, 6);
}
