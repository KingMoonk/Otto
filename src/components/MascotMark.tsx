import React, { useEffect, useRef, useState } from 'react';
import { animalOf } from '../../shared/mascots';
import { useApp } from '../context/AppContext';
import { OmniMechMascot, type OmniMechState } from './OmniMechMascot';
import type { Mood } from '../lib/creature/portrait';

const MOODS: Partial<Record<OmniMechState, Mood>> = { thinking: 'thinking', working: 'working', asking: 'asking' };

export interface PortraitProps {
  animal: string;
  size: number;
  mood?: Mood;
  live?: boolean;
  /** The whole animal rather than head and shoulders. */
  whole?: boolean;
  onFail?: () => void;
  className?: string;
}

/** A picture of one of the animals. The engine behind it loads the first time one is needed. */
export const AnimalPortrait: React.FC<PortraitProps> = ({ animal, size, mood = 'idle', live = false, whole = false, onFail, className = '' }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  const moodRef = useRef<Mood>(mood);
  moodRef.current = mood;
  const failRef = useRef(onFail);
  failRef.current = onFail;
  // A moving one changes its mind by itself; a still one has to be drawn again.
  const drawnMood = live ? 'live' : mood;
  useEffect(() => {
    let stop: (() => void) | null = null;
    let gone = false;
    import('../lib/creature/portrait').then(
      ({ drawPortrait }) => {
        if (!gone && ref.current) stop = drawPortrait(ref.current, animal, { live, whole, mood: () => moodRef.current, onFail: () => failRef.current?.() });
      },
      () => failRef.current?.()
    );
    return () => {
      gone = true;
      stop?.();
    };
  }, [animal, size, live, whole, drawnMood]);
  return <canvas ref={ref} aria-hidden="true" data-otto-decor="true" className={`shrink-0 ${className}`} style={{ width: size, height: size }} />;
};

/** Whoever keeps you company, as a small picture: Otto's own spider or the animal picked in Settings. */
export const MascotMark: React.FC<{ state?: OmniMechState; size?: number; animate?: boolean }> = ({ state = 'idle', size = 44, animate = true }) => {
  const { config } = useApp();
  const animal = animalOf(config?.mascot);
  const [failed, setFailed] = useState(false);
  if (!animal || failed) return <OmniMechMascot state={state} size={size} animate={animate} />;
  return <AnimalPortrait animal={animal.id} size={size} mood={MOODS[state] ?? 'idle'} live={animate} whole={size >= 60} onFail={() => setFailed(true)} />;
};
