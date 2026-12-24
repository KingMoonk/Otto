import { describe, expect, it } from 'vitest';
import { getLayoutPreset } from '../shared/layoutDefaults';
import type { LayoutNode, PaneNode } from '../shared/types';
import { addPanelToPrimaryPane, computePaneMenuPosition } from '../src/lib/windowSession';
import { getWakeWordLevel, setWakeWordLevel } from '../src/lib/wakeWordMeter';

function findPane(node: LayoutNode, id: string): PaneNode | null {
  if (node.type === 'pane') return node.id === id ? node : null;
  for (const child of node.children) {
    const hit = findPane(child, id);
    if (hit) return hit;
  }
  return null;
}

describe('Wave 5: addPanelToPrimaryPane', () => {
  it('opens new panels in the main chat pane instead of the 16% Sessions sidebar across every preset', () => {
    for (const preset of ['companion', 'workbench', 'tool-studio', 'graph-explorer'] as const) {
      const base = getLayoutPreset(preset);
      const next = addPanelToPrimaryPane(base, 'training');

      const sessionsPane = findPane(next, 'pane-sessions');
      expect(sessionsPane?.tabs).toEqual(['sessions']);
      expect(sessionsPane?.activeTab).toBe('sessions');

      const allPanes: PaneNode[] = [];
      const walk = (n: LayoutNode) => {
        if (n.type === 'pane') allPanes.push(n);
        else n.children.forEach(walk);
      };
      walk(next);
      const trainingPane = allPanes.find((p) => p.tabs.includes('training'));
      expect(trainingPane).toBeDefined();
      expect(trainingPane?.id).not.toBe('pane-sessions');
      expect(trainingPane?.activeTab).toBe('training');
    }
  });

  it('picks the first non-sessions pane when chat has been closed, and falls back only when sessions is sole pane', () => {
    const noChat: LayoutNode = {
      type: 'split',
      id: 'root',
      direction: 'horizontal',
      sizes: [16, 84],
      children: [
        { type: 'pane', id: 'pane-sessions', tabs: ['sessions'], activeTab: 'sessions' },
        { type: 'pane', id: 'pane-work', tabs: ['files', 'shell'], activeTab: 'files' },
      ],
    };
    const withChat = addPanelToPrimaryPane(noChat, 'chat');
    expect(findPane(withChat, 'pane-sessions')?.tabs).toEqual(['sessions']);
    expect(findPane(withChat, 'pane-work')?.tabs).toEqual(['files', 'shell', 'chat']);
    expect(findPane(withChat, 'pane-work')?.activeTab).toBe('chat');

    const soleSessions: LayoutNode = {
      type: 'pane',
      id: 'pane-sessions',
      tabs: ['sessions'],
      activeTab: 'sessions',
    };
    const fallback = addPanelToPrimaryPane(soleSessions, 'chat');
    expect(findPane(fallback, 'pane-sessions')?.tabs).toEqual(['sessions', 'chat']);
  });
});

describe('Wave 5: computePaneMenuPosition', () => {
  it('clamps left edge inside viewport for narrow left sidebars like Sessions', () => {
    // `+` button near right edge of a 195px Sessions sidebar on a 1280x800 window
    const pos = computePaneMenuPosition({ left: 170, right: 192, top: 44, bottom: 68 }, 1280, 800, 208);
    expect(pos.left).toBe(8);
    expect(pos.top).toBe(72);
    expect(pos.bottom).toBeUndefined();
    expect(pos.maxHeight).toBeGreaterThanOrEqual(600);
  });

  it('flips upward cleanly for bottom split panes so bottom menu items stay reachable', () => {
    // `+` button near y=640 inside a bottom split pane on an 800px tall window
    const pos = computePaneMenuPosition({ left: 1200, right: 1224, top: 620, bottom: 644 }, 1280, 800, 208);
    expect(pos.top).toBeUndefined();
    expect(pos.bottom).toBe(800 - 620 + 4);
    expect(pos.maxHeight).toBeGreaterThanOrEqual(600);
    expect(pos.left).toBe(1224 - 208);
  });
});

describe('Wave 5: wakeWordMeter external store', () => {
  it('clamps levels to [0, 1] and resets cleanly to 0 without NaN', () => {
    setWakeWordLevel(0);
    expect(getWakeWordLevel()).toBe(0);
    setWakeWordLevel(0.62);
    expect(getWakeWordLevel()).toBeCloseTo(0.62, 5);
    setWakeWordLevel(1.8);
    expect(getWakeWordLevel()).toBe(1);
    setWakeWordLevel(Number.NaN);
    expect(getWakeWordLevel()).toBe(0);
  });
});
