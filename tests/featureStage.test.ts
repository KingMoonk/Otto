import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AppStore } from '../electron/store';
import { createDefaultConfig, getLayoutPreset, withoutPanels } from '../shared/defaults';
import { PREVIEW_FEATURES, STAGED_FEATURES, allPreviewsOn, isPreviewOn, stageOfPanel, switchedOffPreview } from '../shared/featureStage';
import { PANEL_CATALOG, type LayoutNode } from '../shared/types';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'otto-stage-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('preview and beta features', () => {
  it('points every feature at a real panel', () => {
    for (const f of STAGED_FEATURES) if (f.panel) expect(PANEL_CATALOG[f.panel], f.id).toBeTruthy();
    expect(stageOfPanel('boards')).toBe('preview');
    expect(stageOfPanel('voice')).toBe('beta');
    expect(stageOfPanel('chat')).toBeNull();
  });

  it('are off for a new user, and beta ones are never off', () => {
    const cfg = createDefaultConfig(root);
    for (const f of PREVIEW_FEATURES) expect(isPreviewOn(cfg, f.id)).toBe(false);
    expect(switchedOffPreview(cfg, 'training')?.name).toBe('Training');
    expect(switchedOffPreview(cfg, 'voice')).toBeNull();
    expect(switchedOffPreview({ previewFeatures: { training: true } }, 'training')).toBeNull();
  });

  it('stay on for people who already used Otto, once', () => {
    const dir = path.join(root, 'old');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, JSON.stringify({ assistantName: 'Otto', onboardingCompleted: true }));
    expect(new AppStore(dir).getConfig().previewFeatures).toEqual(allPreviewsOn());
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...saved, previewFeatures: { boards: true } }));
    expect(new AppStore(dir).getConfig().previewFeatures).toEqual({ boards: true });
    expect(new AppStore(path.join(root, 'new')).getConfig().previewFeatures).toEqual({});
  });
});

describe('closing the panel of a switched off feature', () => {
  const pane = (id: string, ...tabs: string[]) => ({ type: 'pane', id, tabs, activeTab: tabs[0] }) as LayoutNode;

  it('removes the tab, and the pane when nothing else is in it', () => {
    const layout: LayoutNode = { type: 'split', id: 's', direction: 'horizontal', sizes: [20, 60, 20], children: [pane('a', 'sessions'), pane('b', 'boards', 'chat'), pane('c', 'boards')] };
    expect(withoutPanels(layout, ['boards'])).toEqual({ ...layout, sizes: [25, 75], children: [pane('a', 'sessions'), pane('b', 'chat')] });
    expect(withoutPanels({ ...layout, sizes: [50, 50], children: [pane('a', 'chat'), pane('c', 'boards')] }, ['boards'])).toEqual(pane('a', 'chat'));
  });

  it('never leaves an empty window and does not touch other layouts', () => {
    expect(withoutPanels(pane('a', 'boards'), ['boards'])).toMatchObject({ tabs: ['chat'], activeTab: 'chat' });
    const preset = getLayoutPreset('workbench');
    expect(withoutPanels(preset, ['boards', 'training'])).toBe(preset);
  });
});
