import { PANEL_CATALOG, type AgentConfig, type ChatSession, type PanelId } from '../../shared/types';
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
