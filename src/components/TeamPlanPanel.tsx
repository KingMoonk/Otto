import React from 'react';
import type { RabbitRecord } from '../../shared/types';

const STATUS_WORD: Record<RabbitRecord['status'], string> = {
  idle: 'waiting',
  working: 'working',
  completed: 'done',
  error: 'hit a problem',
  stopped: 'stopped',
};

const isCloud = (model: string) => /(^|[:-])cloud\b/i.test(model);

/** Who does what: each Ottobot's job, the files it owns, and whether they share one graphics card. */
export const TeamPlanPanel: React.FC<{ rabbits: RabbitRecord[]; leadName: string }> = ({ rabbits, leadName }) => {
  const local = rabbits.filter((r) => !isCloud(r.model));
  const sharedGpu = local.length >= 2 && local.filter((r) => r.status === 'working').length >= 2;
  return (
    <div className="px-3 py-2 bg-[#0c0f16] border-b border-zinc-800/80 text-[11px] text-zinc-300 space-y-1.5 shrink-0 max-h-[38vh] overflow-y-auto">
      <div className="text-zinc-500">
        {leadName} leads and checks the work. Each Ottobot has one job and owns the files it writes; the others can't overwrite them.
      </div>
      {rabbits.map((r) => (
        <div key={r.id} className="flex gap-2">
          <span className={`shrink-0 font-medium ${r.status === 'working' ? 'text-emerald-300' : r.status === 'error' ? 'text-rose-300' : 'text-zinc-200'}`}>
            {r.name}
          </span>
          <span className="min-w-0 flex-1">
            <span className="text-zinc-500">{r.role} · {STATUS_WORD[r.status]}. </span>
            <span title={r.task}>{r.task.length > 160 ? `${r.task.slice(0, 160)}…` : r.task}</span>
            {r.worktree ? (
              <span className="block text-zinc-500">Works in its own copy of the project (branch {r.worktree.branch}).</span>
            ) : r.ownedFiles && r.ownedFiles.length > 0 ? (
              <span className="block text-zinc-500 font-mono truncate" title={r.ownedFiles.join(', ')}>
                Owns: {r.ownedFiles.join(', ')}
              </span>
            ) : null}
          </span>
        </div>
      ))}
      {sharedGpu && (
        <div className="text-sky-300/80">
          They share one graphics card, so they take turns thinking. One that looks idle is waiting its turn, not stuck.
        </div>
      )}
    </div>
  );
};
