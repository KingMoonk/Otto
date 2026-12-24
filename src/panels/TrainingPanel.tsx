import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  CircleSlash,
  GraduationCap,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Trash2,
  Wrench,
} from 'lucide-react';
import type {
  AutoTrainConfig,
  FineTuneState,
  TrainingExampleQuery,
  TrainingExampleSummary,
  TrainingTraceRecordView,
} from '../../shared/types';
import { DEFAULT_AUTO_TRAIN, MIN_TRAIN_EXAMPLES } from '../../shared/fineTune';
import { BaseModelPicker } from '../components/BaseModelPicker';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';
import { useConfirmClick } from '../components/dialogHelpers';

const BUSY_STAGES = new Set(['checking', 'installing', 'preparing', 'training', 'exporting', 'importing', 'testing']);
const PAGE = 40;

const FILTERS: { id: NonNullable<TrainingExampleQuery['filter']>; label: string; hint: string }[] = [
  { id: 'all', label: 'All', hint: 'Every recorded example' },
  { id: 'trainable', label: 'Used for training', hint: 'Good examples that are not excluded' },
  { id: 'tools', label: 'With tool calls', hint: 'Examples where Otto called tools' },
  { id: 'failed', label: 'Weak answers', hint: 'Failed turns, edits you rejected and answers you regenerated: used only as "not this" examples, never trained on directly' },
  { id: 'excluded', label: 'Excluded', hint: 'Examples you turned off' },
];

const SOURCE_LABEL: Record<string, string> = {
  compile_clean: 'Clean turn',
  verified_turn: 'Verified',
  user_thumbs_up: 'Thumbs up',
  user_accepted: 'Accepted',
  accepted_diff: 'Accepted edit',
  failed_turn: 'Failed',
};

const FEEDBACK_LABEL: Record<string, { text: string; tone: string; hint: string }> = {
  accepted: { text: 'You accepted', tone: 'bg-emerald-500/10 text-emerald-300', hint: 'You accepted its edits or gave it a thumbs up' },
  rejected: { text: 'You rejected', tone: 'bg-rose-500/10 text-rose-300', hint: 'You rejected all of its suggested edits' },
  redone: { text: 'Regenerated', tone: 'bg-amber-500/10 text-amber-300', hint: 'You asked again for a different answer' },
};

function lossChange(before?: number, after?: number): string | null {
  if (before === undefined || after === undefined || !(before > 0)) return null;
  const pct = ((after - before) / before) * 100;
  return `${before.toFixed(3)} → ${after.toFixed(3)} (${pct >= 0 ? '+' : ''}${pct.toFixed(0)}%)`;
}

function timeAgo(ts: number): string {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(ts).toLocaleDateString();
}

const Toggle: React.FC<{ on: boolean; onClick: () => void; label: string; title?: string; disabled?: boolean }> = ({
  on,
  onClick,
  label,
  title,
  disabled,
}) => (
  <button
    onClick={onClick}
    disabled={disabled}
    aria-pressed={on}
    title={title}
    className={`px-2.5 py-1 rounded-lg border text-[11px] transition disabled:opacity-40 ${
      on ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200' : 'bg-zinc-900 border-zinc-700 text-zinc-400'
    }`}
  >
    {label}: {on ? 'ON' : 'OFF'}
  </button>
);

export const TrainingPanel: React.FC = () => {
  const { config, updateConfig } = useApp();
  const api = getApi();
  const { pending: pendingConfirm, confirm } = useConfirmClick();

  const [st, setSt] = useState<FineTuneState | null>(null);
  const [baseModel, setBaseModel] = useState<string>(DEFAULT_AUTO_TRAIN.baseModel);
  const [epochs, setEpochs] = useState(2);
  const [showLog, setShowLog] = useState(false);

  const [query, setQuery] = useState<TrainingExampleQuery>({ filter: 'all', offset: 0, limit: PAGE, search: '' });
  const [searchText, setSearchText] = useState('');
  const [list, setList] = useState<{ total: number; good: number; items: TrainingExampleSummary[] }>({
    total: 0,
    good: 0,
    items: [],
  });
  const [listLoading, setListLoading] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [openRec, setOpenRec] = useState<TrainingTraceRecordView | null>(null);

  const auto: AutoTrainConfig = { ...DEFAULT_AUTO_TRAIN, ...(config?.intelligence.autoTrain || {}) };
  const setAuto = (patch: Partial<AutoTrainConfig>) =>
    void updateConfig((c) => ({
      ...c,
      intelligence: { ...c.intelligence, autoTrain: { ...DEFAULT_AUTO_TRAIN, ...(c.intelligence.autoTrain || {}), ...patch } },
    }));

  useEffect(() => {
    void api.finetuneState().then(setSt);
    void api.finetuneCheck().then(setSt);
    return api.onFinetuneState(setSt);
  }, [api]);

  useEffect(() => {
    if (config?.intelligence.autoTrain?.baseModel) setBaseModel(config.intelligence.autoTrain.baseModel);
    // only on first config load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(config)]);

  const loadList = useCallback(() => {
    setListLoading(true);
    void api
      .tracesList(query)
      .then(setList)
      .finally(() => setListLoading(false));
  }, [api, query]);
  useEffect(() => loadList(), [loadList]);

  // Debounced search
  useEffect(() => {
    const t = window.setTimeout(() => setQuery((q) => ({ ...q, search: searchText, offset: 0 })), 250);
    return () => window.clearTimeout(t);
  }, [searchText]);

  // Refresh the examples list when a run ends (counts change).
  const busy = st ? BUSY_STAGES.has(st.stage) : false;
  useEffect(() => {
    if (!busy) loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy]);

  const toggleOpen = (id: string) => {
    if (openId === id) {
      setOpenId(null);
      setOpenRec(null);
      return;
    }
    setOpenId(id);
    setOpenRec(null);
    void api.tracesGet(id).then(setOpenRec);
  };

  const setExcluded = async (ids: string[], excluded: boolean) => {
    await api.tracesSetExcluded(ids, excluded);
    loadList();
    void api.finetuneState().then(setSt);
  };

  const deleteExample = async (id: string) => {
    await api.tracesDelete([id]);
    if (openId === id) setOpenId(null);
    loadList();
    void api.finetuneState().then(setSt);
  };

  const checks = st?.checks || [];
  const hardwareOk = checks.length > 0 && checks.filter((c) => c.id !== 'env').every((c) => c.ok);
  const canTrain = Boolean(st?.envReady) && !busy && (st?.trainableTotal || 0) >= MIN_TRAIN_EXAMPLES;
  const activeModel = config?.activeModel || '';
  const gpuGb = (() => {
    const m = checks.find((c) => c.id === 'gpu')?.detail?.match(/([\d.]+)\s*GB/);
    return m ? Number(m[1]) : undefined;
  })();

  const stageTone = useMemo(() => {
    if (!st) return 'text-zinc-400';
    if (st.stage === 'error') return 'text-rose-300';
    if (st.stage === 'done') return 'text-emerald-300';
    if (busy) return 'text-cyan-300';
    return 'text-zinc-400';
  }, [st, busy]);

  return (
    <div className="@container h-full overflow-y-auto bg-[#0b0e14] text-zinc-200 p-4 space-y-4 text-xs">
      {/* Header */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <GraduationCap className="w-4 h-4 text-emerald-300" />
          <span className="font-semibold text-sm text-zinc-100">Training</span>
          <span className="text-zinc-500">Teach a local model how you and Otto work</span>
        </div>
        <button
          onClick={() => void api.finetuneCheck().then(setSt)}
          disabled={busy}
          className="flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-700 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
          title="Re-check GPU, Python and Ollama"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Re-check
        </button>
      </div>

      {/* Auto-switch banner */}
      {st?.switchedTo && (
        <div className="p-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 flex items-center gap-3">
          <Check className="w-4 h-4 text-emerald-300 shrink-0" />
          <div className="flex-1">
            Auto Train finished and Otto now uses <span className="font-mono text-emerald-200">{st.switchedTo.tag}</span>{' '}
            (was <span className="font-mono">{st.switchedTo.from}</span>).
          </div>
          <button
            onClick={() => void api.finetuneUndoSwitch()}
            className="flex items-center gap-1 px-2 py-1 rounded-lg border border-zinc-600 hover:bg-zinc-800"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Undo
          </button>
          <button
            onClick={() => void api.finetuneDismissSwitch()}
            className="px-2 py-1 rounded-lg bg-emerald-600/80 hover:bg-emerald-600 text-white"
          >
            Keep
          </button>
        </div>
      )}

      <div className="grid gap-4 @3xl:grid-cols-2">
        {/* Train now */}
        <section className="p-3.5 rounded-xl bg-[#090d16] border border-zinc-800 space-y-3">
          <div className="font-semibold text-zinc-100">Train now</div>
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="p-2 rounded-lg bg-zinc-900/70 border border-zinc-800">
              <div className="text-lg font-semibold text-zinc-100">{st?.trainableTotal ?? '–'}</div>
              <div className="text-[10px] text-zinc-500">usable examples</div>
            </div>
            <div className="p-2 rounded-lg bg-zinc-900/70 border border-zinc-800">
              <div className="text-lg font-semibold text-zinc-100">{st?.trainableNew ?? '–'}</div>
              <div className="text-[10px] text-zinc-500">new since last run</div>
            </div>
            <div className="p-2 rounded-lg bg-zinc-900/70 border border-zinc-800">
              <div className="text-lg font-semibold text-zinc-100">{st?.runs.filter((r) => r.status === 'done').length ?? 0}</div>
              <div className="text-[10px] text-zinc-500">trained models</div>
            </div>
          </div>
          <div className="block space-y-1">
            <span className="text-zinc-400">Base model</span>
            <BaseModelPicker value={baseModel} onChange={setBaseModel} disabled={busy} gpuGb={gpuGb} />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-zinc-400">Passes over the data</span>
            {[1, 2, 3].map((n) => (
              <button
                key={n}
                onClick={() => setEpochs(n)}
                disabled={busy}
                className={`px-2 py-0.5 rounded border ${
                  epochs === n ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200' : 'border-zinc-700 text-zinc-400'
                }`}
              >
                {n}
              </button>
            ))}
            <span className="text-[10px] text-zinc-500">2 is a good default; 3+ risks memorizing</span>
          </div>

          {/* Requirements */}
          <div className="space-y-1">
            {checks.length === 0 && (
              <div className="flex items-center gap-1.5 text-zinc-500">
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Checking your setup…
              </div>
            )}
            {checks.map((c) => (
              <div key={c.id} className="flex items-start gap-1.5">
                {c.ok ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400 mt-px shrink-0" />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 text-amber-400 mt-px shrink-0" />
                )}
                <span className="text-zinc-300 w-36 shrink-0">{c.label}</span>
                <span className="text-zinc-500 break-all">{c.detail}</span>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {!st?.envReady && (
              <button
                onClick={() => void api.finetuneSetup()}
                disabled={busy || !hardwareOk}
                title={!hardwareOk ? 'Fix the items above first' : 'Downloads CUDA PyTorch and Unsloth (~6 GB) into a private folder'}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-600/80 hover:bg-cyan-600 text-white disabled:opacity-40"
              >
                <Wrench className="w-3.5 h-3.5" /> Set up training (~6 GB)
              </button>
            )}
            {busy ? (
              <button
                onClick={() => void api.finetuneCancel()}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600/80 hover:bg-rose-600 text-white"
              >
                <Square className="w-3.5 h-3.5" /> Cancel
              </button>
            ) : (
              <button
                onClick={() => void api.finetuneTrain({ baseModel, epochs })}
                disabled={!canTrain}
                title={
                  !st?.envReady
                    ? 'Set up training first'
                    : (st?.trainableTotal || 0) < MIN_TRAIN_EXAMPLES
                      ? `Need at least ${MIN_TRAIN_EXAMPLES} usable examples (100+ is better)`
                      : 'Unloads Ollama models from the GPU while training'
                }
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600/80 hover:bg-emerald-600 text-white disabled:opacity-40"
              >
                <Play className="w-3.5 h-3.5" /> Start training
              </button>
            )}
            <span className="text-[10px] text-zinc-500">About 10–30 min for a 4B model on an 8 GB GPU.</span>
          </div>
        </section>

        {/* Auto Train */}
        <section className="p-3.5 rounded-xl bg-[#090d16] border border-zinc-800 space-y-3">
          <div className="flex items-center justify-between">
            <div className="font-semibold text-zinc-100">Auto Train</div>
            <Toggle
              on={auto.enabled}
              onClick={() => setAuto({ enabled: !auto.enabled, baseModel: auto.enabled ? auto.baseModel : baseModel })}
              label="Auto Train"
              disabled={!st?.envReady}
              title={!st?.envReady ? 'Set up training first' : undefined}
            />
          </div>
          <p className="text-zinc-400 leading-relaxed">
            When you step away, Otto trains a new model on what it learned since the last run. If you start chatting it
            stops at once and tries again later. A new model is only used if it passes three checks: it still calls tools,
            it does better on held-out examples it never trained on, and it picks the right tool on those examples about
            as often as the model you use now.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-zinc-400">Start after idle for</span>
              <select
                value={auto.idleMinutes}
                onChange={(e) => setAuto({ idleMinutes: Number(e.target.value) })}
                className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1"
              >
                {[10, 20, 30, 60, 120].map((m) => (
                  <option key={m} value={m}>
                    {m} minutes
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-zinc-400">Only when there are</span>
              <select
                value={auto.minNewExamples}
                onChange={(e) => setAuto({ minNewExamples: Number(e.target.value) })}
                className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1"
              >
                {[25, 50, 100, 200].map((m) => (
                  <option key={m} value={m}>
                    {m}+ new examples
                  </option>
                ))}
              </select>
            </label>
            <div className="space-y-1">
              <span className="text-zinc-400">Base model</span>
              <BaseModelPicker value={auto.baseModel} onChange={(v) => setAuto({ baseModel: v })} gpuGb={gpuGb} compact />
            </div>
            <label className="space-y-1">
              <span className="text-zinc-400">Passes</span>
              <select
                value={auto.epochs}
                onChange={(e) => setAuto({ epochs: Number(e.target.value) })}
                className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1"
              >
                {[1, 2, 3].map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <Toggle
              on={auto.requireAcPower}
              onClick={() => setAuto({ requireAcPower: !auto.requireAcPower })}
              label="Only when plugged in"
            />
            <Toggle
              on={auto.autoSwitch}
              onClick={() => setAuto({ autoSwitch: !auto.autoSwitch })}
              label="Switch to the new model"
              title="When a run passes all checks, Otto switches to it and preloads it when you come back. You can undo."
            />
            <Toggle
              on={auto.preferencePass !== false}
              onClick={() => setAuto({ preferencePass: auto.preferencePass === false })}
              label="Learn from rejected answers"
              title="After the normal pass, a short preference (DPO) pass on answers you rejected in review or regenerated, next to the better answer to the same request. Runs when there are at least 6 such pairs. Applies to manual and Auto Train runs."
            />
          </div>
          {auto.enabled && (
            <div className="text-[11px] text-zinc-500">
              {(st?.trainableNew || 0) >= auto.minNewExamples
                ? `Ready: will start after ${auto.idleMinutes} idle minutes.`
                : `Waiting for ${auto.minNewExamples - (st?.trainableNew || 0)} more new examples.`}{' '}
              Older auto-trained models are removed to save disk (the last {2} are kept).
            </div>
          )}
        </section>
      </div>

      {/* Progress */}
      {st && (busy || st.stage === 'done' || st.stage === 'error' || st.stage === 'cancelled') && (
        <section className="p-3.5 rounded-xl bg-[#090d16] border border-zinc-800 space-y-2">
          <div className="flex items-center gap-2">
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-300" />}
            <span className={`font-semibold ${stageTone}`}>
              {st.auto ? 'Auto Train · ' : ''}
              {st.message || st.stage}
            </span>
          </div>
          {busy && (
            <div className="h-1.5 rounded bg-zinc-800 overflow-hidden">
              <div
                className={`h-full bg-cyan-400 transition-all ${st.progress === undefined ? 'w-1/3 animate-pulse' : ''}`}
                style={st.progress !== undefined ? { width: `${Math.round(st.progress * 100)}%` } : undefined}
              />
            </div>
          )}
          <button onClick={() => setShowLog((v) => !v)} className="flex items-center gap-1 text-zinc-400 hover:text-zinc-200">
            {showLog ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />} Log
          </button>
          {showLog && (
            <pre className="max-h-56 overflow-auto p-2 rounded-lg bg-black/50 border border-zinc-800 font-mono text-[10.5px] text-zinc-400 whitespace-pre-wrap">
              {st.logTail.join('\n') || 'No output yet.'}
            </pre>
          )}
        </section>
      )}

      {/* Trained models */}
      <section className="p-3.5 rounded-xl bg-[#090d16] border border-zinc-800 space-y-2">
        <div className="font-semibold text-zinc-100">Trained models</div>
        {(!st || st.runs.length === 0) && <div className="text-zinc-500">No runs yet.</div>}
        {st?.runs.map((r) => {
          const active = r.tag === activeModel;
          const loss = lossChange(r.evalLossBefore, r.evalLossAfter);
          return (
            <div key={r.id} className="flex flex-wrap items-center gap-2 p-2 rounded-lg bg-zinc-900/60 border border-zinc-800">
              <span className="font-semibold text-zinc-100">Otto Tuned v{r.version ?? '?'}</span>
              <span className="font-mono text-[10.5px] text-zinc-500">{r.tag}</span>
              {active && <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px]">Active</span>}
              {r.auto && <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 text-[10px]">Auto</span>}
              {r.status === 'done' ? (
                r.passedGate ? (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 text-[10px]">Passed checks</span>
                ) : (
                  <span className="px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 text-[10px]">Did not pass checks</span>
                )
              ) : (
                <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300 text-[10px]">
                  {r.status === 'cancelled' ? 'Cancelled' : 'Failed'}
                </span>
              )}
              <span className="text-zinc-500">
                {timeAgo(r.startedAt)} · {r.examples} examples
                {loss ? ` · held-out loss ${loss}` : ''}
                {r.toolSmokeOk !== undefined ? ` · tools ${r.toolSmokeOk ? 'OK' : 'broken'}` : ''}
                {r.toolAgreement !== undefined
                  ? ` · right tool ${Math.round(r.toolAgreement * 100)}%${
                      r.toolAgreementBase !== undefined ? ` (vs ${Math.round(r.toolAgreementBase * 100)}% for ${r.comparedWith})` : ''
                    }`
                  : ''}
                {r.preferencePairs ? ` · learned from ${r.preferencePairs} rejected answers` : ''}
                {r.error ? ` · ${r.error}` : ''}
              </span>
              <span className="flex-1" />
              {r.status === 'done' && !active && (
                <button
                  onClick={() => void api.finetuneUse(r.tag)}
                  className="px-2 py-0.5 rounded border border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/10"
                >
                  Use
                </button>
              )}
              <button
                onClick={() => confirm(`run:${r.id}`, () => void api.finetuneDeleteRun(r.id))}
                disabled={active || busy}
                title={active ? 'Switch to another model first' : 'Delete this model from Ollama'}
                className="px-2 py-0.5 rounded border border-zinc-700 text-zinc-400 hover:text-rose-300 disabled:opacity-40"
              >
                {pendingConfirm === `run:${r.id}` ? 'Click again to delete' : <Trash2 className="w-3.5 h-3.5" />}
              </button>
            </div>
          );
        })}
      </section>

      {/* Examples DB */}
      <section className="p-3.5 rounded-xl bg-[#090d16] border border-zinc-800 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="font-semibold text-zinc-100">Training examples</div>
          <span className="text-zinc-500">
            {list.good} used for training · {list.total} shown by this filter
          </span>
          <span className="flex-1" />
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-zinc-500" />
            <input
              aria-label="Search requests and answers"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Search requests and answers"
              className="pl-7 pr-2 py-1 w-56 bg-zinc-900 border border-zinc-700 rounded-lg"
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              title={f.hint}
              onClick={() => setQuery((q) => ({ ...q, filter: f.id, offset: 0 }))}
              className={`px-2 py-0.5 rounded-lg border ${
                query.filter === f.id ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200' : 'border-zinc-700 text-zinc-400'
              }`}
            >
              {f.label}
            </button>
          ))}
          {listLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-500 self-center" />}
        </div>

        <div className="divide-y divide-zinc-800/80 border border-zinc-800 rounded-lg">
          {list.items.length === 0 && (
            <div className="p-3 text-zinc-500">
              No examples yet. Otto records good turns automatically; thumbs-up on a reply also adds one.
            </div>
          )}
          {list.items.map((it) => (
            <div key={it.id} className={it.excluded ? 'opacity-50' : ''}>
              <div className="flex items-start gap-2 p-2 hover:bg-zinc-900/60 cursor-pointer" onClick={() => toggleOpen(it.id)}>
                {openId === it.id ? (
                  <ChevronDown className="w-3.5 h-3.5 mt-0.5 text-zinc-500 shrink-0" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 mt-0.5 text-zinc-500 shrink-0" />
                )}
                <div className="flex-1 min-w-0">
                  <div className="text-zinc-200 truncate">{it.prompt || '(empty request)'}</div>
                  <div className="text-zinc-500 truncate">{it.reply}</div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] ${
                      it.trainable ? 'bg-zinc-800 text-zinc-300' : 'bg-rose-500/10 text-rose-300'
                    }`}
                  >
                    {SOURCE_LABEL[it.source] || it.source}
                  </span>
                  {it.feedback && FEEDBACK_LABEL[it.feedback] && (
                    <span
                      title={FEEDBACK_LABEL[it.feedback].hint}
                      className={`px-1.5 py-0.5 rounded text-[10px] ${FEEDBACK_LABEL[it.feedback].tone}`}
                    >
                      {FEEDBACK_LABEL[it.feedback].text}
                    </span>
                  )}
                  {it.toolCalls > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-cyan-500/10 text-cyan-300 text-[10px]">{it.toolCalls} tools</span>
                  )}
                  <span className="text-[10px] text-zinc-500 w-16 text-right">{timeAgo(it.timestamp)}</span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void setExcluded([it.id], !it.excluded);
                    }}
                    title={it.excluded ? 'Use this example for training again' : 'Leave this example out of training'}
                    className="p-1 rounded hover:bg-zinc-800 text-zinc-400"
                  >
                    {it.excluded ? <RotateCcw className="w-3.5 h-3.5" /> : <CircleSlash className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      confirm(`ex:${it.id}`, () => void deleteExample(it.id));
                    }}
                    title="Delete this example"
                    className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-rose-300"
                  >
                    {pendingConfirm === `ex:${it.id}` ? <span className="text-[10px] text-rose-300">Sure?</span> : <Trash2 className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
              {openId === it.id && (
                <div className="px-7 pb-3 space-y-1.5">
                  {!openRec && <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-500" />}
                  {openRec && (
                    <>
                      <div className="text-[10px] text-zinc-500">
                        {openRec.model} · {new Date(openRec.timestamp).toLocaleString()}
                        {openRec.tags?.length ? ` · ${openRec.tags.join(', ')}` : ''}
                      </div>
                      {openRec.messages
                        .filter((m) => m.role !== 'system')
                        .map((m, i) => (
                          <div
                            key={i}
                            className={`p-2 rounded-lg border ${
                              m.role === 'user'
                                ? 'border-indigo-500/25 bg-indigo-500/5'
                                : m.role === 'tool'
                                  ? 'border-zinc-800 bg-black/30'
                                  : 'border-emerald-500/20 bg-emerald-500/5'
                            }`}
                          >
                            <div className="text-[10px] uppercase tracking-wide text-zinc-500 mb-0.5">{m.role}</div>
                            {m.tool_calls?.map((c, j) => (
                              <div key={j} className="font-mono text-[10.5px] text-cyan-300 break-all">
                                {c.function.name}({JSON.stringify(c.function.arguments).slice(0, 300)})
                              </div>
                            ))}
                            {m.content && (
                              <div className="whitespace-pre-wrap break-words text-zinc-300 max-h-48 overflow-auto font-mono text-[10.5px]">
                                {m.content}
                              </div>
                            )}
                          </div>
                        ))}
                    </>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>

        {list.total > PAGE && (
          <div className="flex items-center gap-2 justify-end">
            <button
              disabled={(query.offset || 0) === 0}
              onClick={() => setQuery((q) => ({ ...q, offset: Math.max(0, (q.offset || 0) - PAGE) }))}
              className="px-2 py-0.5 rounded border border-zinc-700 disabled:opacity-40"
            >
              Prev
            </button>
            <span className="text-zinc-500">
              {(query.offset || 0) + 1}–{Math.min(list.total, (query.offset || 0) + PAGE)} of {list.total}
            </span>
            <button
              disabled={(query.offset || 0) + PAGE >= list.total}
              onClick={() => setQuery((q) => ({ ...q, offset: (q.offset || 0) + PAGE }))}
              className="px-2 py-0.5 rounded border border-zinc-700 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        )}
      </section>

      <div className="text-[10px] text-zinc-400">
        Secrets are removed before examples are saved. Training runs only on this computer.
      </div>
    </div>
  );
};
