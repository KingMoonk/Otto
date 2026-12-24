import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Columns2,
  ExternalLink,
  Plus,
  Rows2,
  X,
} from 'lucide-react';
import type {
  LayoutNode,
  LayoutPresetName,
  PaneNode,
  PanelId,
  SplitDirection,
  SplitNode,
} from '../../shared/types';
import { PANEL_CATALOG } from '../../shared/types';
import { stageOfPanel, switchedOffPreview } from '../../shared/featureStage';
import { computePaneMenuPosition, pickSplitCandidate, type PaneMenuPosition } from '../lib/windowSession';
import { StageBadge } from './StageBadge';
import { useApp } from '../context/AppContext';
import { PanelIcon } from './PanelIcon';

interface DockLayoutProps {
  renderPanel: (panelId: PanelId) => React.ReactNode;
}

const ALL_PANEL_IDS = Object.keys(PANEL_CATALOG) as PanelId[];

// ---- Immutable Layout Tree Helpers ----

function updateSplitSizes(node: LayoutNode, splitId: string, newSizes: number[]): LayoutNode {
  if (node.type === 'pane') return node;
  if (node.id === splitId) return { ...node, sizes: newSizes };
  return { ...node, children: node.children.map((c) => updateSplitSizes(c, splitId, newSizes)) };
}

function updatePane(
  node: LayoutNode,
  paneId: string,
  updater: (p: PaneNode) => LayoutNode | null
): LayoutNode | null {
  if (node.type === 'pane') {
    return node.id === paneId ? updater(node) : node;
  }
  const nextChildren: LayoutNode[] = [];
  const nextSizes: number[] = [];
  node.children.forEach((child, idx) => {
    const res = updatePane(child, paneId, updater);
    if (res) {
      nextChildren.push(res);
      nextSizes.push(node.sizes[idx] ?? 100 / node.children.length);
    }
  });
  if (nextChildren.length === 0) return null;
  if (nextChildren.length === 1) return nextChildren[0];
  const total = nextSizes.reduce((a, b) => a + b, 0) || 100;
  return {
    ...node,
    children: nextChildren,
    sizes: nextSizes.map((s) => Number(((s / total) * 100).toFixed(2))),
  };
}

function countPanes(node: LayoutNode): number {
  if (node.type === 'pane') return 1;
  return node.children.reduce((acc, c) => acc + countPanes(c), 0);
}

export const DockLayout: React.FC<DockLayoutProps> = React.memo(({ renderPanel }) => {
  const { layout, setLayout, detachPanel, detachedPanels, applyLayoutPreset, config } = useApp();
  const [draggingTab, setDraggingTab] = useState<{ panelId: PanelId; fromPaneId: string } | null>(
    null
  );

  const totalPanes = countPanes(layout);

  const handleSelectTab = (paneId: string, panelId: PanelId) => {
    const next = updatePane(layout, paneId, (p) => ({ ...p, activeTab: panelId }));
    if (next) setLayout(next);
  };

  const handleAddTab = (paneId: string, panelId: PanelId) => {
    const next = updatePane(layout, paneId, (p) => ({
      ...p,
      tabs: p.tabs.includes(panelId) ? p.tabs : [...p.tabs, panelId],
      activeTab: panelId,
    }));
    if (next) setLayout(next);
  };

  const handleCloseTab = (paneId: string, panelId: PanelId) => {
    const next = updatePane(layout, paneId, (p) => {
      const remaining = p.tabs.filter((t) => t !== panelId);
      if (remaining.length === 0) {
        return totalPanes > 1 ? null : p;
      }
      return {
        ...p,
        tabs: remaining,
        activeTab: p.activeTab === panelId ? remaining[0] : p.activeTab,
      };
    });
    if (next) setLayout(next);
  };

  const handleSplitPane = (paneId: string, direction: SplitDirection) => {
    const next = updatePane(layout, paneId, (p) => {
      const candidate = pickSplitCandidate(p.tabs, ALL_PANEL_IDS, config);
      const newPane: PaneNode = {
        type: 'pane',
        id: `pane-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        tabs: [candidate],
        activeTab: candidate,
      };
      const split: SplitNode = {
        type: 'split',
        id: `split-${Date.now()}`,
        direction,
        sizes: [50, 50],
        children: [p, newPane],
      };
      return split;
    });
    if (next) setLayout(next);
  };

  const handleClosePane = (paneId: string) => {
    if (totalPanes <= 1) return;
    const next = updatePane(layout, paneId, () => null);
    if (next) setLayout(next);
  };

  const handleDropTabOnPane = (targetPaneId: string) => {
    if (!draggingTab) return;
    const { panelId, fromPaneId } = draggingTab;
    setDraggingTab(null);
    if (fromPaneId === targetPaneId) return;

    // Add to target pane first
    let next = updatePane(layout, targetPaneId, (p) => ({
      ...p,
      tabs: p.tabs.includes(panelId) ? p.tabs : [...p.tabs, panelId],
      activeTab: panelId,
    }));
    if (!next) return;

    // Remove from source pane if it has other tabs
    next = updatePane(next, fromPaneId, (p) => {
      const remaining = p.tabs.filter((t) => t !== panelId);
      if (remaining.length === 0) return countPanes(next!) > 1 ? null : p;
      return {
        ...p,
        tabs: remaining,
        activeTab: p.activeTab === panelId ? remaining[0] : p.activeTab,
      };
    });
    if (next) setLayout(next);
  };

  return (
    <div className="flex-1 min-h-0 min-w-0 w-full flex flex-col p-1.5 bg-[#0a0c10] overflow-hidden">
      <LayoutBranch
        node={layout}
        totalPanes={totalPanes}
        detachedPanels={detachedPanels}
        draggingTab={draggingTab}
        setDraggingTab={setDraggingTab}
        onResizeSplit={(splitId, sizes, persist) =>
          // Updater form: a drag spans many renders, so never patch a stale captured tree. Only the
          // final size (on mouseup) is written to disk instead of one IPC save per mousemove.
          setLayout((prev) => updateSplitSizes(prev, splitId, sizes), { persist })
        }
        onSelectTab={handleSelectTab}
        onAddTab={handleAddTab}
        onCloseTab={handleCloseTab}
        onSplitPane={handleSplitPane}
        onClosePane={handleClosePane}
        onDropTabOnPane={handleDropTabOnPane}
        onDetachTab={(panelId, bounds) => void detachPanel(panelId, bounds)}
        onApplyPreset={applyLayoutPreset}
        renderPanel={renderPanel}
      />
    </div>
  );
});

interface LayoutBranchProps {
  node: LayoutNode;
  totalPanes: number;
  detachedPanels: PanelId[];
  draggingTab: { panelId: PanelId; fromPaneId: string } | null;
  setDraggingTab: (val: { panelId: PanelId; fromPaneId: string } | null) => void;
  onResizeSplit: (splitId: string, sizes: number[], persist: boolean) => void;
  onSelectTab: (paneId: string, panelId: PanelId) => void;
  onAddTab: (paneId: string, panelId: PanelId) => void;
  onCloseTab: (paneId: string, panelId: PanelId) => void;
  onSplitPane: (paneId: string, dir: SplitDirection) => void;
  onClosePane: (paneId: string) => void;
  onDropTabOnPane: (paneId: string) => void;
  onDetachTab: (panelId: PanelId, bounds?: { x?: number; y?: number }) => void;
  onApplyPreset: (preset: LayoutPresetName) => void;
  renderPanel: (panelId: PanelId) => React.ReactNode;
}

const LayoutBranch: React.FC<LayoutBranchProps> = (props) => {
  const { node, onResizeSplit } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  // If the branch unmounts mid-drag (layout preset switch, agent opening a panel), drop the window
  // listeners and restore the cursor instead of leaking them.
  useEffect(() => () => dragCleanupRef.current?.(), []);

  if (node.type === 'pane') {
    return <DockPane pane={node} {...props} />;
  }

  const isRow = node.direction === 'horizontal';

  const startResize = (dividerIndex: number, e: React.MouseEvent) => {
    e.preventDefault();
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const totalPx = isRow ? rect.width : rect.height;
    const startCoord = isRow ? e.clientX : e.clientY;
    const initialSizes = [...node.sizes];
    const combined = initialSizes[dividerIndex] + initialSizes[dividerIndex + 1];

    document.body.style.cursor = isRow ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';
    let lastSizes: number[] | null = null;
    let rafId = 0;

    const onMove = (moveEvent: MouseEvent) => {
      const curCoord = isRow ? moveEvent.clientX : moveEvent.clientY;
      const deltaPct = ((curCoord - startCoord) / totalPx) * 100;
      const minPct = Math.min(20, (160 / Math.max(1, totalPx)) * 100);
      let left = initialSizes[dividerIndex] + deltaPct;
      left = Math.max(minPct, Math.min(combined - minPct, left));
      const right = combined - left;
      const updated = [...initialSizes];
      updated[dividerIndex] = Number(left.toFixed(2));
      updated[dividerIndex + 1] = Number(right.toFixed(2));
      lastSizes = updated;
      // Coalesce high-frequency mousemove events to one layout commit per display frame.
      if (!rafId) {
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          if (lastSizes) onResizeSplit(node.id, lastSizes, false);
        });
      }
    };

    const cleanup = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
      dragCleanupRef.current = null;
    };
    const onUp = () => {
      cleanup();
      if (lastSizes) onResizeSplit(node.id, lastSizes, true);
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  };

  const nudgeDivider = (dividerIndex: number, deltaPct: number) => {
    const minPct = 8;
    const sizes = [...node.sizes];
    const combined = (sizes[dividerIndex] ?? 50) + (sizes[dividerIndex + 1] ?? 50);
    const left = Math.max(minPct, Math.min(combined - minPct, (sizes[dividerIndex] ?? 50) + deltaPct));
    sizes[dividerIndex] = Number(left.toFixed(2));
    sizes[dividerIndex + 1] = Number((combined - left).toFixed(2));
    onResizeSplit(node.id, sizes, true);
  };

  const resetDivider = () => {
    const even = Number((100 / node.children.length).toFixed(2));
    onResizeSplit(
      node.id,
      node.children.map(() => even),
      true
    );
  };

  return (
    <div
      ref={containerRef}
      className={`w-full h-full flex ${isRow ? 'flex-row' : 'flex-col'} min-w-0 min-h-0`}
    >
      {node.children.map((child, idx) => (
        <React.Fragment key={child.id}>
          <div
            style={{ flex: `0 0 calc(${node.sizes[idx] ?? 100 / node.children.length}% - ${((node.children.length - 1) * 6) / node.children.length}px)` }}
            className="min-w-0 min-h-0 flex overflow-hidden"
          >
            <LayoutBranch {...props} node={child} />
          </div>
          {idx < node.children.length - 1 && (
            <div
              onMouseDown={(e) => startResize(idx, e)}
              onDoubleClick={resetDivider}
              onKeyDown={(e) => {
                const step = e.shiftKey ? 10 : 3;
                const back = isRow ? 'ArrowLeft' : 'ArrowUp';
                const fwd = isRow ? 'ArrowRight' : 'ArrowDown';
                if (e.key === back || e.key === fwd) {
                  e.preventDefault();
                  nudgeDivider(idx, e.key === fwd ? step : -step);
                } else if (e.key === 'Enter' || e.key === 'Home') {
                  e.preventDefault();
                  resetDivider();
                }
              }}
              role="separator"
              aria-orientation={isRow ? 'vertical' : 'horizontal'}
              aria-valuenow={Math.round(node.sizes[idx] ?? 50)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label="Resize panes"
              tabIndex={0}
              title="Drag (or focus and use arrow keys) to resize • Double-click to reset evenly"
              className={`group shrink-0 flex items-center justify-center transition-colors bg-zinc-800/50 focus-visible:bg-indigo-500/30 ${
                isRow
                  ? 'w-1.5 cursor-col-resize hover:bg-indigo-500/40'
                  : 'h-1.5 cursor-row-resize hover:bg-indigo-500/40'
              }`}
            >
              <div
                className={`rounded-full bg-slate-500/70 group-hover:bg-indigo-300 transition-colors ${
                  isRow ? 'w-1 h-10' : 'h-1 w-10'
                }`}
              />
            </div>
          )}
        </React.Fragment>
      ))}
    </div>
  );
};

interface DockPaneProps extends Omit<LayoutBranchProps, 'node'> {
  pane: PaneNode;
}

const DockPane: React.FC<DockPaneProps> = ({
  pane,
  totalPanes,
  detachedPanels,
  draggingTab,
  setDraggingTab,
  onSelectTab,
  onAddTab,
  onCloseTab,
  onSplitPane,
  onClosePane,
  onDropTabOnPane,
  onDetachTab,
  onApplyPreset,
  renderPanel,
}) => {
  const { config } = useApp();
  const [showAddMenu, setShowAddMenu] = useState(false);
  const [menuPos, setMenuPos] = useState<PaneMenuPosition | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const menuPortalRef = useRef<HTMLDivElement>(null);

  const toggleAddMenu = () => {
    setShowAddMenu((wasOpen) => {
      if (wasOpen) return false;
      const rect = menuBtnRef.current?.getBoundingClientRect();
      if (rect) {
        setMenuPos(computePaneMenuPosition(rect, window.innerWidth, window.innerHeight));
      }
      return true;
    });
  };

  // Close the portaled pane menu with Escape, outside click, or window resize.
  useEffect(() => {
    if (!showAddMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowAddMenu(false);
      }
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        !menuWrapRef.current?.contains(target) &&
        !menuPortalRef.current?.contains(target)
      ) {
        setShowAddMenu(false);
      }
    };
    const onResize = () => setShowAddMenu(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('resize', onResize);
    };
  }, [showAddMenu]);

  const isActiveDetached = detachedPanels.includes(pane.activeTab);

  return (
    <div
      data-panel-wall={pane.activeTab}
      className={`group/pane flex-1 w-full h-full min-w-0 min-h-0 flex flex-col rounded-xl bg-[var(--sa-bg)] border transition-colors overflow-hidden ${
        isDragOver ? 'border-[var(--sa-accent)] ring-1 ring-cyan-500/30' : 'border-[var(--sa-border)]'
      }`}
      onDragOver={(e) => {
        if (draggingTab) {
          e.preventDefault();
          setIsDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        // dragleave also fires when moving onto a child element; only clear when leaving the pane.
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setIsDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        onDropTabOnPane(pane.id);
      }}
    >
      {/* Pane Tab Header */}
      <div className="h-9 shrink-0 bg-[#0c0e13] border-b border-zinc-800/75 px-2 flex items-center justify-between gap-1 select-none">
        <div role="tablist" aria-label="Panels" className="flex items-center gap-0.5 overflow-x-auto no-scrollbar min-w-0">
          {pane.tabs.map((panelId) => {
            const meta = PANEL_CATALOG[panelId];
            const active = pane.activeTab === panelId;
            return (
              <div
                key={panelId}
                draggable
                onDragStart={() => setDraggingTab({ panelId, fromPaneId: pane.id })}
                onDragEnd={(e) => {
                  // Dragging tab outside the browser viewport pops it out into a real floating Electron window!
                  const outOfWindow =
                    e.clientX <= 0 ||
                    e.clientY <= 0 ||
                    e.clientX >= window.innerWidth ||
                    e.clientY >= window.innerHeight;
                  if (outOfWindow) {
                    onDetachTab(panelId, { x: e.screenX, y: e.screenY });
                  }
                  setDraggingTab(null);
                }}
                onClick={() => onSelectTab(pane.id, panelId)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectTab(pane.id, panelId);
                  } else if (e.key === 'Delete' && (pane.tabs.length > 1 || totalPanes > 1)) {
                    e.preventDefault();
                    onCloseTab(pane.id, panelId);
                  }
                }}
                role="tab"
                aria-selected={active}
                tabIndex={0}
                title={`${meta.title} — Drag to another pane or drag outside window to pop out`}
                className={`group flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer shrink-0 transition ${
                  active
                    ? 'bg-[#171a23] text-zinc-100 border border-zinc-700/70'
                    : 'text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800/40 border border-transparent'
                }`}
              >
                <PanelIcon
                  panelId={panelId}
                  className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-zinc-200' : 'text-zinc-500'}`}
                />
                <span className="truncate max-w-[120px]">{meta.shortTitle}</span>
                {detachedPanels.includes(panelId) && (
                  <span className="w-1.5 h-1.5 rounded-full bg-zinc-400" title="Open in floating window" />
                )}
                {(pane.tabs.length > 1 || totalPanes > 1) && (
                  <button
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onCloseTab(pane.id, panelId);
                    }}
                    className={`${
                      active ? 'opacity-60' : 'opacity-0'
                    } group-hover:opacity-100 focus-visible:opacity-100 hover:text-zinc-200 p-0.5 rounded transition`}
                    title={`Close ${meta.title}`}
                    aria-label={`Close ${meta.title} tab`}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {/* Single Quiet Pane Menu (+ Tabs, Split, Pop Out, Layout Presets) + Hover-Only Close */}
        <div
          ref={menuWrapRef}
          className={`flex items-center gap-0.5 shrink-0 relative transition-opacity group-hover/pane:opacity-100 focus-within:opacity-100 ${
            showAddMenu ? 'opacity-100' : 'opacity-40'
          }`}
        >
          <button
            ref={menuBtnRef}
            type="button"
            onClick={toggleAddMenu}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-slate-100 transition"
            title="Add tab, split pane, pop out window, or switch layout"
            aria-label="Pane menu: add tab, split, pop out, or switch layout"
            aria-haspopup="menu"
            aria-expanded={showAddMenu}
          >
            <Plus className="w-3.5 h-3.5" />
          </button>

          {showAddMenu &&
            menuPos &&
            createPortal(
              <div
                ref={menuPortalRef}
                role="menu"
                style={{
                  position: 'fixed',
                  left: menuPos.left,
                  ...(menuPos.top !== undefined ? { top: menuPos.top } : {}),
                  ...(menuPos.bottom !== undefined ? { bottom: menuPos.bottom } : {}),
                  maxHeight: menuPos.maxHeight,
                }}
                className="z-[110] w-52 overflow-y-auto py-1 rounded-xl bg-[#111520] border border-zinc-700/90 shadow-2xl"
              >
              <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-zinc-500">
                Open Panel
              </div>
              {ALL_PANEL_IDS.filter((pid) => !switchedOffPreview(config, pid)).map((pid) => (
                <button
                  key={pid}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onAddTab(pane.id, pid);
                    setShowAddMenu(false);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-white/10 flex items-center gap-2 transition"
                >
                  <PanelIcon panelId={pid} />
                  <span className="truncate">{PANEL_CATALOG[pid].title}</span>
                  <StageBadge stage={stageOfPanel(pid)} />
                  {pane.tabs.includes(pid) && (
                    <span className="ml-auto text-[10px] text-zinc-500 shrink-0">open</span>
                  )}
                </button>
              ))}
              <div className="my-1 border-t border-zinc-800" />
              <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-zinc-500">
                Pane Actions
              </div>
              <button
                onClick={() => {
                  onSplitPane(pane.id, 'horizontal');
                  setShowAddMenu(false);
                }}
                className="w-full px-3 py-1.5 text-left text-xs text-slate-300 hover:bg-white/10 flex items-center gap-2 transition"
              >
                <Columns2 className="w-3.5 h-3.5 text-zinc-400" />
                <span>Split Right</span>
              </button>
              <button
                onClick={() => {
                  onSplitPane(pane.id, 'vertical');
                  setShowAddMenu(false);
                }}
                className="w-full px-3 py-1.5 text-left text-xs text-slate-300 hover:bg-white/10 flex items-center gap-2 transition"
              >
                <Rows2 className="w-3.5 h-3.5 text-zinc-400" />
                <span>Split Down</span>
              </button>
              <button
                onClick={() => {
                  onDetachTab(pane.activeTab);
                  setShowAddMenu(false);
                }}
                className="w-full px-3 py-1.5 text-left text-xs text-slate-300 hover:bg-white/10 flex items-center gap-2 transition"
              >
                <ExternalLink className="w-3.5 h-3.5 text-cyan-400" />
                <span>Pop Out Window</span>
              </button>
              <div className="my-1 border-t border-zinc-800" />
              <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-zinc-500">
                Workspace Layouts
              </div>
              <div className="px-2 pb-1 grid grid-cols-2 gap-1">
                {(
                  [
                    ['companion', 'Simple'],
                    ['workbench', 'Workbench'],
                    ['tool-studio', 'Tools'],
                    ['graph-explorer', 'Graph'],
                  ] as [LayoutPresetName, string][]
                ).map(([id, label]) => (
                  <button
                    key={id}
                    onClick={() => {
                      onApplyPreset(id);
                      setShowAddMenu(false);
                    }}
                    className="px-2 py-1 rounded-md bg-zinc-900 hover:bg-zinc-800 text-[11px] text-zinc-300 text-left transition"
                  >
                    {label}
                  </button>
                ))}
              </div>
              </div>,
              document.body
            )}

          {totalPanes > 1 && (
            <button
              type="button"
              onClick={() => onClosePane(pane.id)}
              className="opacity-0 group-hover/pane:opacity-100 focus-visible:opacity-100 p-1 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 transition"
              title="Close pane"
              aria-label="Close pane"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Panel Body */}
      <div className="flex-1 min-h-0 min-w-0 relative flex flex-col overflow-hidden">
        {isActiveDetached ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center bg-[#0d111a]/60">
            <PanelIcon panelId={pane.activeTab} className="w-8 h-8 opacity-80" />
            <div className="text-sm font-medium text-slate-200">
              {PANEL_CATALOG[pane.activeTab].title} is open in a floating window
            </div>
            <p className="text-xs text-slate-400 max-w-xs">
              It stays in sync with this window. Close the floating window or click below to dock it back here.
            </p>
            <button
              type="button"
              onClick={() => void window.simpleAgent?.dockPanelBack(pane.activeTab).catch(() => {})}
              className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white transition"
            >
              Dock Back Here
            </button>
          </div>
        ) : (
          renderPanel(pane.activeTab)
        )}
      </div>
    </div>
  );
};
