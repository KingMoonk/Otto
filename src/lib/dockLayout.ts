/**
 * Code-mode dock layout: which edge each panel lives on, how big each edge is, and how panels
 * sharing an edge split it. Panels are dragged by their grip onto an edge of the Code view
 * (or, for Otto, into the middle to float again).
 */
export type DockPanelId = 'explorer' | 'otto' | 'terminal';
export type DockEdge = 'left' | 'right' | 'top' | 'bottom';
export type DockPlace = DockEdge | 'float';

export interface DockState {
  place: Record<DockPanelId, DockPlace>;
  /** Width of left/right edges, height of top/bottom edges (px). */
  size: Record<DockEdge, number>;
  /** Relative share of an edge when several panels sit on it. */
  weight: Record<DockPanelId, number>;
}

export const DOCK_PANELS: DockPanelId[] = ['explorer', 'otto', 'terminal'];
export const DOCK_LABEL: Record<DockPanelId, string> = { explorer: 'Explorer', otto: 'Otto', terminal: 'Terminal' };
/** Only Otto can float over the editor. */
export const CAN_FLOAT: Record<DockPanelId, boolean> = { explorer: false, otto: true, terminal: false };

export const DEFAULT_DOCK: DockState = {
  place: { explorer: 'left', otto: 'float', terminal: 'bottom' },
  size: { left: 275, right: 400, top: 200, bottom: 195 },
  weight: { explorer: 1, otto: 1, terminal: 1 },
};

const STORAGE_KEY = 'otto.code.dock';
export const MIN_EDGE = 140;

function isPlace(v: unknown, id: DockPanelId): v is DockPlace {
  return v === 'left' || v === 'right' || v === 'top' || v === 'bottom' || (v === 'float' && CAN_FLOAT[id]);
}

export function parseDock(raw: unknown, legacy?: { leftW?: number; termH?: number }): DockState {
  const out: DockState = {
    place: { ...DEFAULT_DOCK.place },
    size: { ...DEFAULT_DOCK.size },
    weight: { ...DEFAULT_DOCK.weight },
  };
  if (legacy?.leftW && legacy.leftW >= MIN_EDGE) out.size.left = legacy.leftW;
  if (legacy?.termH && legacy.termH >= 80) out.size.bottom = legacy.termH;
  if (raw && typeof raw === 'object') {
    const r = raw as Partial<DockState>;
    for (const id of DOCK_PANELS) {
      if (isPlace(r.place?.[id], id)) out.place[id] = r.place![id];
      const w = Number(r.weight?.[id]);
      if (Number.isFinite(w) && w > 0.05 && w < 20) out.weight[id] = w;
    }
    for (const e of ['left', 'right', 'top', 'bottom'] as DockEdge[]) {
      const s = Number(r.size?.[e]);
      if (Number.isFinite(s) && s >= 80 && s <= 4000) out.size[e] = s;
    }
  }
  return out;
}

export function loadDock(): DockState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return parseDock(raw ? JSON.parse(raw) : null, {
      leftW: Number(localStorage.getItem('sa.code.leftW')) || undefined,
      termH: Number(localStorage.getItem('sa.code.termH')) || undefined,
    });
  } catch {
    return parseDock(null);
  }
}

export function createDefaultDock(): DockState {
  return {
    place: { ...DEFAULT_DOCK.place },
    size: { ...DEFAULT_DOCK.size },
    weight: { ...DEFAULT_DOCK.weight },
  };
}

export function resetDock(): DockState {
  const fresh = createDefaultDock();
  try {
    localStorage.removeItem('sa.code.leftW');
    localStorage.removeItem('sa.code.termH');
    localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh));
  } catch {
    /* storage unavailable or blocked */
  }
  return fresh;
}

export function saveDock(s: DockState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    /* storage full or blocked */
  }
}

export function movePanel(s: DockState, id: DockPanelId, place: DockPlace): DockState {
  if (place === 'float' && !CAN_FLOAT[id]) return s;
  if (s.place[id] === place) return s;
  return { ...s, place: { ...s.place, [id]: place } };
}

export function panelsOn(s: DockState, edge: DockPlace, visible: (id: DockPanelId) => boolean): DockPanelId[] {
  return DOCK_PANELS.filter((id) => s.place[id] === edge && visible(id));
}

/** Which drop target the pointer is over while dragging a panel. Edges are the outer bands. */
export function dropTargetAt(
  x: number,
  y: number,
  rect: { left: number; top: number; right: number; bottom: number },
  id: DockPanelId,
  band = 90
): DockPlace | null {
  if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;
  const dl = x - rect.left;
  const dr = rect.right - x;
  const dt = y - rect.top;
  const db = rect.bottom - y;
  const nearest = Math.min(dl, dr, dt, db);
  if (nearest <= band) {
    if (nearest === dl) return 'left';
    if (nearest === dr) return 'right';
    if (nearest === dt) return 'top';
    return 'bottom';
  }
  return CAN_FLOAT[id] ? 'float' : null;
}

/** Keep each edge within the window, leaving the editor at least `keep` px. */
export function clampEdge(edge: DockEdge, px: number, view: { width: number; height: number }, keep = 220): number {
  const total = edge === 'left' || edge === 'right' ? view.width : view.height;
  return Math.round(Math.max(MIN_EDGE * (edge === 'top' || edge === 'bottom' ? 0.6 : 1), Math.min(total - keep, px)));
}
