import { describe, expect, it } from 'vitest';
import { createDefaultConfig } from '../shared/defaults';
import { PANEL_CATALOG, type ChatSession, type PanelId } from '../shared/types';
import {
  parseWindowRole,
  pickSplitCandidate,
  reconcileFailedWorkspaceSwitch,
} from '../src/lib/windowSession';

const ALL_PANELS = Object.keys(PANEL_CATALOG) as PanelId[];

describe('windowSession helpers (multi-window, workspace sync, preview split)', () => {
  it('classifies main, voice HUD, and detached panel windows accurately', () => {
    expect(parseWindowRole('')).toEqual({
      isMain: true,
      isVoiceHud: false,
      detachedPanel: null,
      shouldPollMetrics: true,
    });
    expect(parseWindowRole('?mode=voice-hud')).toEqual({
      isMain: false,
      isVoiceHud: true,
      detachedPanel: null,
      shouldPollMetrics: false,
    });
    expect(parseWindowRole('?detached=shell')).toEqual({
      isMain: false,
      isVoiceHud: false,
      detachedPanel: 'shell',
      shouldPollMetrics: false,
    });
    expect(parseWindowRole('?detached=models')).toEqual({
      isMain: false,
      isVoiceHud: false,
      detachedPanel: 'models',
      shouldPollMetrics: true,
    });
    expect(parseWindowRole('?detached=unknown')).toEqual({
      isMain: true,
      isVoiceHud: false,
      detachedPanel: null,
      shouldPollMetrics: true,
    });
  });

  it('reconciles a session whose saved workspace vanished back to the live backend folder', () => {
    const sessions: ChatSession[] = [
      {
        id: 's1',
        title: 'Old worktree chat',
        createdAt: 1,
        updatedAt: 2,
        model: 'm',
        messages: [],
        workspacePath: '/deleted/worktree',
        workspaceKind: 'git-worktree',
        gitWorktreeBranch: 'otto/old',
        gitSourceRepo: '/repo',
      },
      {
        id: 's2',
        title: 'Live chat',
        createdAt: 3,
        updatedAt: 4,
        model: 'm',
        messages: [],
        workspacePath: '/live/repo',
        workspaceKind: 'folder',
      },
    ];

    const reconciled = reconcileFailedWorkspaceSwitch(sessions, 's1', '/live/repo');
    expect(reconciled[0]).toMatchObject({
      id: 's1',
      workspacePath: '/live/repo',
      workspaceKind: 'folder',
    });
    expect(reconciled[0]).not.toHaveProperty('gitWorktreeBranch');
    expect(reconciled[0]).not.toHaveProperty('gitSourceRepo');
    expect(reconciled[1]).toBe(sessions[1]);
    expect(reconcileFailedWorkspaceSwitch(sessions, 'missing', '/live/repo')).toBe(sessions);
  });

  it('never picks a switched-off preview panel when splitting a dock pane', () => {
    const cfg = createDefaultConfig('/ws');
    cfg.previewFeatures = { training: false, boards: false, modelComparison: false, collaboration: false };
    const nonPreviewPanels = ALL_PANELS.filter((id) => id !== 'training' && id !== 'boards');
    // When every non-preview panel is already open, falls back to 'shell' instead of 'training'/'boards'.
    expect(pickSplitCandidate(nonPreviewPanels, ALL_PANELS, cfg)).toBe('shell');
    // When training preview is enabled, it can be picked.
    const cfgOn = { ...cfg, previewFeatures: { ...cfg.previewFeatures, training: true } };
    expect(pickSplitCandidate(nonPreviewPanels, ALL_PANELS, cfgOn)).toBe('training');
  });
});
