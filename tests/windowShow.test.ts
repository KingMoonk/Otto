import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { revealWhenReady, type RevealableWindow } from '../electron/windowShow';

function fakeWindow(opts: { visible?: boolean; destroyed?: boolean } = {}) {
  const winEm = new EventEmitter();
  const wcEm = new EventEmitter();
  let visible = opts.visible ?? false;
  let destroyed = opts.destroyed ?? false;
  let shows = 0;

  const win: RevealableWindow & {
    emit: (e: 'ready-to-show' | 'closed') => void;
    emitFailLoad: () => void;
    shows: () => number;
    setDestroyed: (d: boolean) => void;
    setVisible: (v: boolean) => void;
    listenerCount: () => number;
  } = {
    isDestroyed: () => destroyed,
    isVisible: () => visible,
    show: () => {
      shows += 1;
      visible = true;
    },
    once: (e, fn) => winEm.once(e, fn),
    removeListener: (e, fn) => winEm.removeListener(e, fn),
    webContents: {
      once: (e, fn) => wcEm.once(e, fn),
      removeListener: (e, fn) => wcEm.removeListener(e, fn),
    },
    emit: (e) => {
      winEm.emit(e);
    },
    emitFailLoad: () => {
      wcEm.emit('did-fail-load');
    },
    shows: () => shows,
    setDestroyed: (d) => {
      destroyed = d;
    },
    setVisible: (v) => {
      visible = v;
    },
    listenerCount: () =>
      winEm.listenerCount('ready-to-show') +
      winEm.listenerCount('closed') +
      wcEm.listenerCount('did-fail-load'),
  };
  return win;
}

describe('revealWhenReady', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows once on ready-to-show and clears fallback timers and listeners', () => {
    vi.useFakeTimers();
    const win = fakeWindow();
    revealWhenReady(win, 3000);
    expect(win.shows()).toBe(0);

    win.emit('ready-to-show');
    expect(win.shows()).toBe(1);
    expect(win.listenerCount()).toBe(0);

    // Late fail-load or fallback timeout must never call show() again.
    win.emitFailLoad();
    vi.advanceTimersByTime(5000);
    expect(win.shows()).toBe(1);
  });

  it('reveals immediately on did-fail-load so load errors do not stay invisible', () => {
    vi.useFakeTimers();
    const win = fakeWindow();
    revealWhenReady(win, 3000);

    win.emitFailLoad();
    expect(win.shows()).toBe(1);
    expect(win.listenerCount()).toBe(0);
    vi.advanceTimersByTime(5000);
    expect(win.shows()).toBe(1);
  });

  it('falls back to showing after fallbackMs if ready-to-show never fires', () => {
    vi.useFakeTimers();
    const win = fakeWindow();
    revealWhenReady(win, 2500);

    vi.advanceTimersByTime(2499);
    expect(win.shows()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(win.shows()).toBe(1);
    expect(win.listenerCount()).toBe(0);
  });

  it('does not call show() if the window was already shown or closed before ready-to-show', () => {
    vi.useFakeTimers();
    const alreadyVisible = fakeWindow();
    revealWhenReady(alreadyVisible, 3000);
    alreadyVisible.setVisible(true);
    alreadyVisible.emit('ready-to-show');
    expect(alreadyVisible.shows()).toBe(0);

    const closedEarly = fakeWindow();
    revealWhenReady(closedEarly, 3000);
    closedEarly.emit('closed');
    closedEarly.setDestroyed(true);
    vi.advanceTimersByTime(5000);
    expect(closedEarly.shows()).toBe(0);
  });
});
