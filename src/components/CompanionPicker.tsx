import { Check, Palette } from 'lucide-react';
import React, { useState } from 'react';
import { MASCOTS, animalOf, pickMascot } from '../../shared/mascots';
import { useApp } from '../context/AppContext';
import { AnimalPortrait } from './MascotMark';
import { OmniMechMascot } from './OmniMechMascot';

/** Settings > Appearance: who lives on the chat box, and whether the colours follow. */
export const CompanionPicker: React.FC = () => {
  const { config, updateConfig } = useApp();
  const [over, setOver] = useState<string | null>(null);
  if (!config) return null;
  const mine = animalOf(config.mascot)?.id ?? 'otto';
  const shown = MASCOTS.find((m) => m.id === (over ?? mine)) ?? MASCOTS[0];
  const on = config.spiderEnabled !== false;
  const matching = config.theme === 'companion';
  return (
    <div className="p-3.5 rounded-xl bg-[#090d16] border border-zinc-800 space-y-3" data-testid="companion-picker">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="font-semibold text-xs text-zinc-100">Companion</div>
          <div className="text-[11px] text-zinc-400">Lives on your chat box, watches Otto work, and can be petted, picked up and thrown.</div>
        </div>
        <label className="flex items-center gap-2 text-[11px] text-zinc-300 shrink-0 cursor-pointer">
          Show
          <input type="checkbox" checked={on} onChange={(e) => void updateConfig((c) => ({ ...c, spiderEnabled: e.target.checked }))} className="accent-cyan-400" />
        </label>
      </div>
      <div role="radiogroup" aria-label="Companion" className="grid grid-cols-4 sm:grid-cols-8 gap-1.5" onPointerLeave={() => setOver(null)}>
        {MASCOTS.map((m) => {
          const active = m.id === mine;
          return (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={`${m.name}, ${m.kind}. ${m.habit}`}
              onPointerEnter={() => setOver(m.id)}
              onFocus={() => setOver(m.id)}
              onBlur={() => setOver(null)}
              onClick={() => void updateConfig((c) => pickMascot(c, m.id))}
              className={`relative flex flex-col items-center gap-1 rounded-xl border px-1 py-2 transition ${active ? 'bg-white/5' : 'border-transparent hover:bg-white/5'}`}
              style={active ? { borderColor: m.accent } : undefined}
            >
              {m.id === 'otto' ? <OmniMechMascot state="idle" size={44} animate={false} /> : <AnimalPortrait animal={m.id} size={44} live={over === m.id} />}
              <span className={`text-[11px] leading-none ${active ? 'text-zinc-100 font-medium' : 'text-zinc-400'}`}>{m.name}</span>
              {active && <Check className="absolute top-1 right-1 w-3 h-3" style={{ color: m.accent }} />}
            </button>
          );
        })}
      </div>
      <div className="flex items-center justify-between gap-3 min-h-[1.75rem] text-[11px]">
        <p className="text-zinc-400 min-w-0">
          <span className="font-medium" style={{ color: shown.accent }}>
            {shown.name}
          </span>{' '}
          the {shown.kind}. {shown.habit}.
        </p>
        {mine !== 'otto' && (
          <button
            type="button"
            aria-pressed={matching}
            onClick={() => void updateConfig((c) => ({ ...c, theme: matching ? 'cyberpunk' : 'companion' }))}
            className={`shrink-0 flex items-center gap-1.5 rounded-lg border px-2 py-1 transition ${matching ? 'border-[var(--sa-border-strong)] bg-[var(--sa-accent-soft)] text-[var(--sa-text)]' : 'border-zinc-700 text-zinc-400 hover:text-zinc-200'}`}
          >
            <Palette className="w-3 h-3" />
            Matching colours
          </button>
        )}
      </div>
    </div>
  );
};
