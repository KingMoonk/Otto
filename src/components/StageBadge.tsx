import React from 'react';
import { STAGE_INFO, type FeatureStage } from '../../shared/featureStage';

/** Small "Preview" or "Beta" label next to a feature's name. */
export const StageBadge: React.FC<{ stage: FeatureStage | null; className?: string }> = ({ stage, className = '' }) =>
  stage ? (
    <span
      title={STAGE_INFO[stage].meaning}
      className={`shrink-0 rounded-full border border-zinc-700 px-1.5 text-[9px] font-medium leading-[15px] text-zinc-400 ${className}`}
    >
      {STAGE_INFO[stage].label}
    </span>
  ) : null;
