import { PANEL_CATALOG, type AgentConfig, type ChatSession, type LayoutNode, type PaneNode, type PanelId } from '../../shared/types';
import { switchedOffPreview } from '../../shared/featureStage';

export interface WindowRole {
  isMain: boolean;
  isVoiceHud: boolean;
  detachedPanel: PanelId | null;
  /** Only the main window and a detached Models panel should run periodic status/GPU polling. */
  shouldPollMetrics: boolean;
}

export function parseWindowRole(search: string): WindowRole {
  const params = new URLSearchParams(search);
  const isVoiceHud = params.get('mode') === 'voice-hud';
  const rawDetached = params.get('detached') as PanelId | null;
  const detachedPanel = rawDetached && rawDetached in PANEL_CATALOG ? rawDetached : null;
  const isMain = !isVoiceHud && !detachedPanel;
  return {
    isMain,
    isVoiceHud,
    detachedPanel,
    shouldPollMetrics: isMain || detachedPanel === 'models',
  };
}

/**
 * When switching to a chat whose saved workspace folder no longer exists on disk, keeps the
 * session's badge aligned with the real backend workspace instead of showing a dead folder.
 */
export function reconcileFailedWorkspaceSwitch(
  sessions: ChatSession[],
  sessionId: string,
  liveWorkspace: string
): ChatSession[] {
  if (!liveWorkspace) return sessions;
  let changed = false;
  const next = sessions.map((s) => {
    if (s.id !== sessionId) return s;
    changed = true;
    const { gitWorktreeBranch: _b, gitSourceRepo: _r, ...rest } = s;
    void _b;
    void _r;
    return {
      ...rest,
      workspacePath: liveWorkspace,
      workspaceKind: 'folder' as const,
    };
  });
  return changed ? next : sessions;
}

/** Picks the first panel not already in `existingTabs` and not switched off as a preview feature. */
export function pickSplitCandidate(
  existingTabs: readonly PanelId[],
  allPanels: readonly PanelId[],
  config: AgentConfig | null
): PanelId {
  return allPanels.find((id) => !existingTabs.includes(id) && !switchedOffPreview(config, id)) || 'shell';
}

function collectPanes(node: LayoutNode, out: PaneNode[] = []): PaneNode[] {
  if (node.type === 'pane') {
    out.push(node);
  } else {
    for (const child of node.children) collectPanes(child, out);
  }
  return out;
}

function insertIntoPane(node: LayoutNode, targetPaneId: string, panelId: PanelId): LayoutNode {
  if (node.type === 'pane') {
    if (node.id !== targetPaneId) return node;
    const tabs = node.tabs.includes(panelId) ? node.tabs : [...node.tabs, panelId];
    return { ...node, tabs, activeTab: panelId };
  }
  return {
    ...node,
    children: node.children.map((c) => insertIntoPane(c, targetPaneId, panelId)),
  };
}

/**
 * Adds (or focuses) a panel in the primary workspace pane instead of the narrow 16% `pane-sessions`
 * sidebar that sits at `root.children[0]` in every built-in layout preset.
 */
export function addPanelToPrimaryPane(node: LayoutNode, panelId: PanelId): LayoutNode {
  const panes = collectPanes(node);
  if (panes.length === 0) return node;
  const existing = panes.find((p) => p.tabs.includes(panelId));
  if (existing) return insertIntoPane(node, existing.id, panelId);

  const isSessionsSidebar = (p: PaneNode) =>
    p.id === 'pane-sessions' || (p.tabs.length === 1 && p.tabs[0] === 'sessions');

  const target =
    panes.find((p) => p.tabs.includes('chat')) ||
    panes.find((p) => !isSessionsSidebar(p)) ||
    panes[0];

  return insertIntoPane(node, target.id, panelId);
}

export interface PaneMenuPosition {
  left: number;
  top?: number;
  bottom?: number;
  maxHeight: number;
}

/**
 * Computes viewport-clamped `position: fixed` coordinates for a DockPane `+` dropdown so it is
 * never sliced off by `overflow-hidden` in bottom split panes or narrow sidebars.
 */
export function computePaneMenuPosition(
  anchor: { left: number; right: number; top: number; bottom: number },
  viewportWidth: number,
  viewportHeight: number,
  menuWidth = 208,
  minDownSpace = 260
): PaneMenuPosition {
  const pad = 8;
  const maxLeft = Math.max(pad, viewportWidth - menuWidth - pad);
  const left = Math.max(pad, Math.min(maxLeft, anchor.right - menuWidth));
  const spaceBelow = Math.max(0, viewportHeight - anchor.bottom - pad - 4);
  const spaceAbove = Math.max(0, anchor.top - pad - 4);
  if (spaceBelow >= minDownSpace || spaceBelow >= spaceAbove) {
    return {
      left,
      top: Math.min(viewportHeight - pad - 120, anchor.bottom + 4),
      maxHeight: Math.max(140, spaceBelow),
    };
  }
  return {
    left,
    bottom: Math.max(pad, viewportHeight - anchor.top + 4),
    maxHeight: Math.max(140, spaceAbove),
  };
}
