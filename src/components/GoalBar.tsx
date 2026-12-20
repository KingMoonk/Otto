import { useState } from 'react';
import { CheckCircle2, CircleSlash, Play, Square, Target, X } from 'lucide-react';
import type { GoalCommand, GoalState } from '../../shared/goal';

/**
 * The `/goal` strip above the message box: what Otto is working toward, how far it has got, and
 * Stop / Resume. A finished goal stays until dismissed, so its outcome is not missed.
 */
export function GoalBar({ goal, sessionId, onCommand }: { goal: GoalState | null; sessionId: string; onCommand: (cmd: GoalCommand) => string }) {
  const [dismissed, setDismissed] = useState<number | null>(null);
  if (!goal || goal.sessionId !== sessionId || dismissed === goal.startedAt) return null;
  const active = goal.status === 'active';
  const done = goal.status === 'done';
  const label = active
    ? `Working · turn ${goal.turns + 1}/${goal.maxTurns}`
    : done
      ? 'Goal met'
      : goal.status === 'blocked'
        ? 'Needs you'
        : goal.status === 'stalled'
          ? 'Stalled'
          : goal.status === 'limit'
            ? 'Hit its limit'
            : 'Paused';
  return (
    <div
      className={`mb-1.5 flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
        active
          ? 'border-[var(--sa-accent)]/40 bg-[var(--sa-accent)]/10 text-zinc-200'
          : done
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-100'
            : 'border-amber-500/40 bg-amber-500/10 text-amber-100'
      }`}
      role="status"
    >
      {done ? <CheckCircle2 className="w-3.5 h-3.5 shrink-0" /> : active ? <Target className="w-3.5 h-3.5 shrink-0 animate-pulse" /> : <CircleSlash className="w-3.5 h-3.5 shrink-0" />}
      <span className="font-semibold shrink-0">{label}</span>
      <span className="truncate text-zinc-300" title={`${goal.text}${goal.note && !active ? `\n${goal.note}` : ''}`}>
        {goal.text}
        {goal.note && !active ? <span className="text-zinc-400"> — {goal.note}</span> : null}
      </span>
      <span className="ml-auto flex items-center gap-1 shrink-0">
        {active ? (
          <button type="button" onClick={() => onCommand({ kind: 'stop' })} className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-white/10" title="Stop working on this goal">
            <Square className="w-3 h-3" /> Stop
          </button>
        ) : (
          <>
            {!done && (
              <button type="button" onClick={() => onCommand({ kind: 'resume' })} className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-white/10" title="Keep working on this goal">
                <Play className="w-3 h-3" /> Resume
              </button>
            )}
            <button type="button" onClick={() => setDismissed(goal.startedAt)} className="rounded p-0.5 hover:bg-white/10" title="Hide" aria-label="Hide goal">
              <X className="w-3 h-3" />
            </button>
          </>
        )}
      </span>
    </div>
  );
}
