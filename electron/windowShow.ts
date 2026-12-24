/**
 * Minimal BrowserWindow surface needed to reveal a window once its first paint is ready.
 * Kept narrow so `revealWhenReady` can be unit-tested without spinning up Electron.
 */
export interface RevealableWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  show(): void;
  once(event: 'ready-to-show' | 'closed', listener: () => void): unknown;
  removeListener(event: 'ready-to-show' | 'closed', listener: () => void): unknown;
  webContents: {
    once(event: 'did-fail-load', listener: () => void): unknown;
    removeListener(event: 'did-fail-load', listener: () => void): unknown;
  };
}

/**
 * Reveals a window created with `show: false` once its first frame is ready to paint.
 *
 * On Windows, creating a BrowserWindow with the default `show: true` while another maximized
 * window covers it lets Chromium's NativeWinOcclusion tracker mark it occluded before `loadFile`
 * commits, leaving the renderer stuck on `about:blank` until the user uncovers it. Starting with
 * `show: false` lets the initial document load and paint at full speed before showing, while
 * keeping `backgroundThrottling` and post-show occlusion power savings intact.
 *
 * Falls back on `did-fail-load` or after `fallbackMs` so a load error or unusual compositor can
 * never leave the window permanently hidden.
 */
export function revealWhenReady(win: RevealableWindow, fallbackMs = 3000): () => void {
  let done = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!win.isDestroyed()) {
      win.removeListener('ready-to-show', reveal);
      win.removeListener('closed', cleanup);
      win.webContents.removeListener('did-fail-load', reveal);
    }
  };

  const reveal = () => {
    if (done) return;
    done = true;
    cleanup();
    if (!win.isDestroyed() && !win.isVisible()) {
      win.show();
    }
  };

  win.once('ready-to-show', reveal);
  win.once('closed', cleanup);
  win.webContents.once('did-fail-load', reveal);
  timer = setTimeout(reveal, fallbackMs);

  return cleanup;
}
