import React, { useEffect, useMemo, useState } from 'react';
import { Check, GraduationCap, Loader2, Play, Trash2, Wrench } from 'lucide-react';
import type { FineTuneRun, FineTuneState } from '../../shared/types';
import { baseModelLabel } from '../../shared/fineTune';
import { useApp } from '../context/AppContext';
import { isPreviewOn } from '../../shared/featureStage';
import { getApi } from '../lib/ipc';
import { useConfirmClick } from './dialogHelpers';

/** Tags of models made by Otto's fine-tuning (current and older naming). */
export function isOttoTunedTag(name: string): boolean {
  return /^otto-tuned[:/]|^jack-rabbit-custom:/i.test(name || '');
}

function sameTag(a: string, b: string): boolean {
  const n = (s: string) => {
    const t = (s || '').trim().toLowerCase();
    return t.includes(':') ? t : `${t}:latest`;
  };
  return Boolean(a && b) && n(a) === n(b);
}

function when(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function lossChip(r: FineTuneRun): string | null {
  if (r.evalLossBefore === undefined || r.evalLossAfter === undefined || !(r.evalLossBefore > 0)) return null;
  const pct = ((r.evalLossAfter - r.evalLossBefore) / r.evalLossBefore) * 100;
  return `Held-out loss ${pct <= 0 ? '' : '+'}${pct.toFixed(0)}%`;
}

interface Row {
  key: string;
  tag: string;
  title: string;
  run?: FineTuneRun;
  installed: boolean;
  sizeBytes?: number;
}

/**
 * Models page section for models Otto fine-tuned on the user's own history: versioned titles,
 * when and how each was trained, its check results, and Use / Delete.
 */
export const CustomModelsSection: React.FC = () => {
  const { config, updateConfig, ollamaStatus, refreshOllama, focusPanel } = useApp();
  const api = getApi();
  const { pending, confirm } = useConfirmClick();
  const [ft, setFt] = useState<FineTuneState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    void api.finetuneState().then(setFt);
    return api.onFinetuneState(setFt);
  }, [api]);

  const rows = useMemo<Row[]>(() => {
    const installed = ollamaStatus.installedModels.filter((m) => isOttoTunedTag(m.name));
    const out: Row[] = [];
    const seen = new Set<string>();
    for (const r of ft?.runs || []) {
      if (r.status !== 'done') continue;
      const inst = installed.find((m) => sameTag(m.name, r.tag));
      seen.add(r.tag.toLowerCase());
      out.push({
        key: r.id,
        tag: inst?.name || r.tag,
        title: `Otto Tuned v${r.version ?? '?'}`,
        run: r,
        installed: Boolean(inst),
        sizeBytes: inst?.size,
      });
    }
    // Tuned models in Ollama that Otto has no record of (e.g. made with the script by hand).
    for (const m of installed) {
      const base = m.name.toLowerCase().replace(/:latest$/, '');
      if (seen.has(m.name.toLowerCase()) || seen.has(base)) continue;
      const v = /:v(\d+)-/i.exec(m.name);
      out.push({ key: m.name, tag: m.name, title: v ? `Otto Tuned v${v[1]}` : 'Otto Tuned (manual)', installed: true, sizeBytes: m.size });
    }
    return out.sort((a, b) => (b.run?.startedAt || 0) - (a.run?.startedAt || 0));
  }, [ft, ollamaStatus.installedModels]);

  const training = ft && ['installing', 'preparing', 'training', 'exporting', 'importing', 'testing'].includes(ft.stage);

  const use = async (tag: string) => {
    setBusy(tag);
    try {
      await updateConfig((c) => ({ ...c, activeModel: tag }));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (row: Row) => {
    setBusy(row.tag);
    try {
      if (row.run) await api.finetuneDeleteRun(row.run.id);
      else await api.ollamaDelete(row.tag);
      await refreshOllama();
    } finally {
      setBusy(null);
    }
  };

  if (!isPreviewOn(config, 'training') && rows.length === 0 && !training) return null;

  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
          <GraduationCap className="w-3.5 h-3.5 text-emerald-400" />
          Your Fine-Tuned Models ({rows.length})
        </h3>
        <button
          onClick={() => focusPanel('training')}
          className="text-[11px] px-2 py-0.5 rounded-lg border border-emerald-500/35 text-emerald-200 hover:bg-emerald-500/10 flex items-center gap-1"
        >
          <Wrench className="w-3 h-3" /> Training
        </button>
      </div>

      {training && (
        <div className="rounded-xl p-2.5 bg-cyan-500/8 border border-cyan-500/30 text-[11px] text-cyan-100 flex items-center gap-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          {ft?.auto ? 'Auto Train: ' : ''}
          {ft?.message}
          {ft?.progress !== undefined && ` (${Math.round(ft.progress * 100)}%)`}
        </div>
      )}

      {rows.length === 0 ? (
        <div className="rounded-xl p-3 bg-zinc-900/50 border border-zinc-800 text-[11px] text-zinc-400">
          None yet. Train one from your own Otto history in the{' '}
          <button className="text-emerald-300 underline" onClick={() => focusPanel('training')}>
            Training
          </button>{' '}
          tab ({ft?.trainableTotal ?? 0} usable examples so far). New versions appear here as{' '}
          <span className="font-mono text-zinc-300">otto-tuned:v1-…</span>.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {rows.map((row) => {
            const r = row.run;
            const active = sameTag(config?.activeModel || '', row.tag);
            const loss = r ? lossChip(r) : null;
            const chips: { text: string; tone: string }[] = [];
            if (r) {
              chips.push({ text: baseModelLabel(r.baseModel), tone: 'text-zinc-300 border-zinc-700' });
              chips.push({ text: `${r.examples} examples`, tone: 'text-zinc-300 border-zinc-700' });
              if (r.epochs) chips.push({ text: `${r.epochs} pass${r.epochs > 1 ? 'es' : ''}`, tone: 'text-zinc-300 border-zinc-700' });
              if (loss) {
                const better = (r.evalLossAfter ?? 0) < (r.evalLossBefore ?? 0);
                chips.push({ text: loss, tone: better ? 'text-emerald-300 border-emerald-500/40' : 'text-amber-300 border-amber-500/40' });
              }
              if (r.toolSmokeOk !== undefined) {
                chips.push({
                  text: r.toolSmokeOk ? 'Tool calls OK' : 'Tool calls broken',
                  tone: r.toolSmokeOk ? 'text-emerald-300 border-emerald-500/40' : 'text-rose-300 border-rose-500/40',
                });
              }
              if (r.toolAgreement !== undefined) {
                chips.push({ text: `Picks the right tool ${Math.round(r.toolAgreement * 100)}%`, tone: 'text-cyan-300 border-cyan-500/40' });
              }
              chips.push({ text: r.auto ? 'Auto Train' : 'Manual', tone: 'text-zinc-400 border-zinc-700' });
            }
            if (row.sizeBytes) chips.push({ text: `${(row.sizeBytes / 1024 ** 3).toFixed(1)} GB`, tone: 'text-zinc-400 border-zinc-700' });
            return (
              <div
                key={row.key}
                className={`rounded-xl p-3 border space-y-1.5 ${
                  active ? 'bg-emerald-500/8 border-emerald-500/45' : 'bg-[#0b1019] border-slate-800'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold text-zinc-100">{row.title}</span>
                      {active && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 flex items-center gap-0.5">
                          <Check className="w-3 h-3" /> Active
                        </span>
                      )}
                      {r && (r.passedGate ? (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300">Passed checks</span>
                      ) : (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300">Did not pass checks</span>
                      ))}
                      {!row.installed && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300">Not in Ollama</span>
                      )}
                    </div>
                    <div className="text-[11px] text-zinc-400">
                      {r ? `Trained ${when(r.finishedAt || r.startedAt)}` : 'Found in Ollama'}
                    </div>
                    <div className="font-mono text-[10.5px] text-zinc-500 break-all">{row.tag}</div>
                  </div>
                </div>
                {chips.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {chips.map((c) => (
                      <span key={c.text} className={`text-[10px] px-1.5 py-0.5 rounded border ${c.tone}`}>
                        {c.text}
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-1.5 pt-0.5">
                  {!active && row.installed && (
                    <button
                      onClick={() => void use(row.tag)}
                      disabled={busy === row.tag}
                      className="text-[11px] px-2 py-1 rounded-lg bg-emerald-600/80 hover:bg-emerald-600 text-white flex items-center gap-1 disabled:opacity-50"
                    >
                      <Play className="w-3 h-3 fill-current" /> Use
                    </button>
                  )}
                  <span className="flex-1" />
                  <button
                    onClick={() => confirm(`tuned:${row.key}`, () => void remove(row))}
                    disabled={active || busy === row.tag}
                    title={active ? 'Switch to another model first' : 'Delete this model'}
                    className="text-[11px] px-2 py-1 rounded-lg border border-zinc-700 text-zinc-400 hover:text-rose-300 disabled:opacity-40 flex items-center gap-1"
                  >
                    {pending === `tuned:${row.key}` ? 'Click again to delete' : <Trash2 className="w-3 h-3" />}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
