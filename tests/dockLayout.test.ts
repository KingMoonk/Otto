import { describe, it, expect } from 'vitest';
import {
  parseDock,
  movePanel,
  dropTargetAt,
  panelsOn,
  clampEdge,
  createDefaultDock,
  resetDock,
  loadDock,
  DEFAULT_DOCK,
} from '../src/lib/dockLayout';

describe('code dock layout', () => {
  it('reads saved state, ignoring bad values, and carries old sidebar/terminal sizes', () => {
    const d = parseDock({ place: { explorer: 'float', otto: 'right', terminal: 'nowhere' }, size: { left: 'x', right: 500 } }, { leftW: 300, termH: 220 });
    expect(d.place).toEqual({ explorer: 'left', otto: 'right', terminal: 'bottom' });
    expect(d.size.right).toBe(500);
    expect(d.size.left).toBe(300);
    expect(d.size.bottom).toBe(220);
  });

  it('only lets Otto float', () => {
    expect(movePanel(DEFAULT_DOCK, 'terminal', 'float')).toBe(DEFAULT_DOCK);
    expect(movePanel(DEFAULT_DOCK, 'otto', 'right').place.otto).toBe('right');
  });

  it('picks the nearest edge band, else the middle for Otto', () => {
    const r = { left: 0, top: 0, right: 1000, bottom: 800 };
    expect(dropTargetAt(20, 400, r, 'otto')).toBe('left');
    expect(dropTargetAt(990, 400, r, 'explorer')).toBe('right');
    expect(dropTargetAt(500, 780, r, 'terminal')).toBe('bottom');
    expect(dropTargetAt(500, 400, r, 'otto')).toBe('float');
    expect(dropTargetAt(500, 400, r, 'terminal')).toBeNull();
    expect(dropTargetAt(-5, 400, r, 'otto')).toBeNull();
  });

  it('lists visible panels on an edge and keeps edges inside the window', () => {
    const d = movePanel(DEFAULT_DOCK, 'otto', 'left');
    expect(panelsOn(d, 'left', () => true)).toEqual(['explorer', 'otto']);
    expect(panelsOn(d, 'left', (id) => id !== 'otto')).toEqual(['explorer']);
    expect(clampEdge('left', 5000, { width: 1200, height: 800 })).toBe(980);
    expect(clampEdge('left', 10, { width: 1200, height: 800 })).toBe(140);
  });

  it('resets dock state back to defaults and clears saved overrides', () => {
    const store = new Map<string, string>([
      ['otto.code.dock', JSON.stringify({ place: { explorer: 'right', otto: 'left', terminal: 'top' }, size: { left: 500, right: 500, top: 300, bottom: 300 }, weight: { explorer: 2, otto: 3, terminal: 4 } })],
      ['sa.code.leftW', '480'],
      ['sa.code.termH', '320'],
    ]);
    const orig = (globalThis as { localStorage?: Storage }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    try {
      const reset = resetDock();
      expect(reset).toEqual(DEFAULT_DOCK);
      expect(reset).not.toBe(DEFAULT_DOCK);
      expect(store.has('sa.code.leftW')).toBe(false);
      expect(store.has('sa.code.termH')).toBe(false);
      expect(loadDock()).toEqual(DEFAULT_DOCK);
      expect(createDefaultDock()).toEqual(DEFAULT_DOCK);
    } finally {
      (globalThis as { localStorage?: Storage }).localStorage = orig;
    }
  });
});
