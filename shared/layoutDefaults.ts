import type { LayoutNode, LayoutPresetName } from './types';

function layoutHasPanel(node: LayoutNode, id: string): boolean {
  return node.type === 'pane' ? node.tabs.includes(id as never) : node.children.some((c) => layoutHasPanel(c, id));
}

/**
 * Drops tabs this build doesn't know (a layout saved by a newer build), so the tab strip never
 * looks up a missing panel. A pane left empty shows Chat.
 */
export function dropUnknownPanels(layout: LayoutNode, known: readonly string[]): LayoutNode {
  if (layout.type === 'pane') {
    const tabs = layout.tabs.filter((t) => known.includes(t));
    if (tabs.length === layout.tabs.length) return layout;
    const safeTabs = tabs.length ? tabs : (['chat'] as typeof layout.tabs);
    return { ...layout, tabs: safeTabs, activeTab: safeTabs.includes(layout.activeTab) ? layout.activeTab : safeTabs[0] };
  }
  const children = layout.children.map((c) => dropUnknownPanels(c, known));
  return children.every((c, i) => c === layout.children[i]) ? layout : { ...layout, children };
}

/** Closes these panels' tabs. A pane left empty goes away; the last one shows Chat instead. */
export function withoutPanels(layout: LayoutNode, closed: readonly string[]): LayoutNode {
  const strip = (node: LayoutNode): LayoutNode | null => {
    if (node.type === 'pane') {
      const tabs = node.tabs.filter((t) => !closed.includes(t));
      if (tabs.length === node.tabs.length) return node;
      return tabs.length ? { ...node, tabs, activeTab: tabs.includes(node.activeTab) ? node.activeTab : tabs[0] } : null;
    }
    const kept = node.children.map((c, i) => ({ child: strip(c), size: node.sizes[i] ?? 100 / node.children.length }));
    if (kept.every((k, i) => k.child === node.children[i])) return node;
    const left = kept.filter((k): k is { child: LayoutNode; size: number } => k.child !== null);
    if (left.length < 2) return left[0]?.child ?? null;
    const total = left.reduce((n, k) => n + k.size, 0) || 100;
    return { ...node, children: left.map((k) => k.child), sizes: left.map((k) => Number(((k.size / total) * 100).toFixed(2))) };
  };
  return strip(layout) ?? { type: 'pane', id: 'pane-main', tabs: ['chat'], activeTab: 'chat' };
}

/** Put a narrow Sessions pane at the far left, unless the layout already shows Sessions. */
export function withSessionsPane(layout: LayoutNode): LayoutNode {
  if (layoutHasPanel(layout, 'sessions')) return layout;
  return {
    type: 'split',
    id: 'root-sessions',
    direction: 'horizontal',
    sizes: [16, 84],
    children: [{ type: 'pane', id: 'pane-sessions', tabs: ['sessions'], activeTab: 'sessions' }, layout],
  };
}

export function getLayoutPreset(preset: LayoutPresetName): LayoutNode {
  return withSessionsPane(getBaseLayoutPreset(preset));
}

function getBaseLayoutPreset(preset: LayoutPresetName): LayoutNode {
  switch (preset) {
    case 'workbench':
      return {
        type: 'split',
        id: 'root',
        direction: 'horizontal',
        sizes: [22, 48, 30],
        children: [
          {
            type: 'pane',
            id: 'pane-left',
            tabs: ['files', 'graphify'],
            activeTab: 'files',
          },
          {
            type: 'split',
            id: 'split-center',
            direction: 'vertical',
            sizes: [68, 32],
            children: [
              {
                type: 'pane',
                id: 'pane-chat',
                tabs: ['chat', 'models', 'permissions'],
                activeTab: 'chat',
              },
              {
                type: 'pane',
                id: 'pane-shell',
                tabs: ['shell', 'voice'],
                activeTab: 'shell',
              },
            ],
          },
          {
            type: 'pane',
            id: 'pane-right',
            tabs: ['tools', 'graphify'],
            activeTab: 'tools',
          },
        ],
      };

    case 'tool-studio':
      return {
        type: 'split',
        id: 'root',
        direction: 'horizontal',
        sizes: [62, 38],
        children: [
          {
            type: 'pane',
            id: 'pane-tools',
            tabs: ['tools', 'files'],
            activeTab: 'tools',
          },
          {
            type: 'split',
            id: 'split-right',
            direction: 'vertical',
            sizes: [60, 40],
            children: [
              {
                type: 'pane',
                id: 'pane-chat',
                tabs: ['chat', 'permissions'],
                activeTab: 'chat',
              },
              {
                type: 'pane',
                id: 'pane-shell',
                tabs: ['shell', 'models'],
                activeTab: 'shell',
              },
            ],
          },
        ],
      };

    case 'graph-explorer':
      return {
        type: 'split',
        id: 'root',
        direction: 'horizontal',
        sizes: [24, 46, 30],
        children: [
          {
            type: 'pane',
            id: 'pane-files',
            tabs: ['files', 'models'],
            activeTab: 'files',
          },
          {
            type: 'pane',
            id: 'pane-graph',
            tabs: ['graphify', 'tools'],
            activeTab: 'graphify',
          },
          {
            type: 'split',
            id: 'split-right',
            direction: 'vertical',
            sizes: [65, 35],
            children: [
              {
                type: 'pane',
                id: 'pane-chat',
                tabs: ['chat', 'voice'],
                activeTab: 'chat',
              },
              {
                type: 'pane',
                id: 'pane-shell',
                tabs: ['shell', 'permissions'],
                activeTab: 'shell',
              },
            ],
          },
        ],
      };

    case 'companion':
    default:
      return {
        type: 'split',
        id: 'root',
        direction: 'horizontal',
        sizes: [70, 30],
        children: [
          {
            type: 'pane',
            id: 'pane-main',
            tabs: ['chat', 'models', 'tools', 'permissions'],
            activeTab: 'chat',
          },
          {
            type: 'pane',
            id: 'pane-side',
            tabs: ['files', 'shell', 'graphify', 'voice'],
            activeTab: 'shell',
          },
        ],
      };
  }
}
