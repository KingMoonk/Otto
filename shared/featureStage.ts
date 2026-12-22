import type { AgentConfig, PanelId } from './types';

/**
 * How finished a feature is. Features stay where they belong in the app and carry a label:
 * - preview: early, may change a lot or go away. Off until the user switches it on.
 * - beta: good enough for daily use, still being refined. Always on.
 * No label: finished.
 */
export type FeatureStage = 'preview' | 'beta';

export type PreviewFeatureId = 'training' | 'boards' | 'modelComparison' | 'collaboration';

export interface StagedFeature {
  id: PreviewFeatureId | 'voice' | 'graphify';
  name: string;
  stage: FeatureStage;
  /** One sentence for Settings: what it does. */
  summary: string;
  /** Where it shows up once it is on. */
  where: string;
  panel?: PanelId;
}

export const STAGE_INFO: Record<FeatureStage, { label: string; meaning: string }> = {
  preview: { label: 'Preview', meaning: 'Early feature. It may change a lot or be removed.' },
  beta: { label: 'Beta', meaning: 'Works for daily use. Details may still change.' },
};

export const STAGED_FEATURES: StagedFeature[] = [
  {
    id: 'training',
    name: 'Training',
    stage: 'preview',
    summary: 'Fine-tune a local model on your own Otto history. Needs a free GPU and a large download.',
    where: 'Training panel',
    panel: 'training',
  },
  {
    id: 'boards',
    name: 'Boards',
    stage: 'preview',
    summary: 'Shared message boards where you, Otto and its Ottobots post and answer each other.',
    where: 'Boards panel',
    panel: 'boards',
  },
  {
    id: 'modelComparison',
    name: 'Model comparison',
    stage: 'preview',
    summary: 'Give the same prompt to several installed models, one after the other, and compare the answers.',
    where: 'Compare tab in Models',
  },
  {
    id: 'collaboration',
    name: 'Live collaboration',
    stage: 'preview',
    summary: 'Edit the same project with other people at the same time, over your Tailscale network.',
    where: 'Collab button in the title bar',
  },
  { id: 'voice', name: 'Voice', stage: 'beta', summary: 'Talk to Otto and hear the answer.', where: 'Voice panel', panel: 'voice' },
  { id: 'graphify', name: 'Graphify', stage: 'beta', summary: 'A map of your project that Otto uses to find related code.', where: 'Graphify panel', panel: 'graphify' },
];

export const PREVIEW_FEATURES = STAGED_FEATURES.filter((f) => f.stage === 'preview') as (StagedFeature & { id: PreviewFeatureId })[];

type WithPreviews = Pick<AgentConfig, 'previewFeatures'> | null | undefined;

export function isPreviewOn(config: WithPreviews, id: PreviewFeatureId): boolean {
  return config?.previewFeatures?.[id] === true;
}

/** Every preview on: for people who already used these features before they had a switch. */
export function allPreviewsOn(): Record<PreviewFeatureId, boolean> {
  return Object.fromEntries(PREVIEW_FEATURES.map((f) => [f.id, true])) as Record<PreviewFeatureId, boolean>;
}

export function stageOfPanel(panel: PanelId): FeatureStage | null {
  return STAGED_FEATURES.find((f) => f.panel === panel)?.stage ?? null;
}

/** The preview feature behind a panel, when it is switched off. */
export function switchedOffPreview(config: WithPreviews, panel: string): StagedFeature | null {
  return PREVIEW_FEATURES.find((f) => f.panel === panel && !isPreviewOn(config, f.id)) ?? null;
}
