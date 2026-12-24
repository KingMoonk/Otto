import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Cpu,
  Download,
  FlaskConical,
  Gauge,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  ScrollText,
  Search,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { CURATED_MODELS, estimateVramUsageGB } from '../../shared/models';
import { profileForModel, resolveSampling } from '../../shared/modelProfiles';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';
import { useConfirmClick } from '../components/dialogHelpers';
import { CustomModelsSection } from '../components/CustomModelsSection';
import { ModelArenaView } from '../components/ModelArenaView';
import { StageBadge } from '../components/StageBadge';
import { isPreviewOn } from '../../shared/featureStage';
import { resolveModelsHubTab } from '../lib/panelHelpers';

/** Ollama model tags: namespace/name:tag using letters, digits and . _ - (no spaces). */
const OLLAMA_TAG_RE = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*(:[a-z0-9][a-z0-9._-]*)?$/i;

const NUM_CTX_CHOICES: [number, string][] = [
  [2048, '2K'],
  [4096, '4K'],
  [8192, '8K'],
  [12288, '12K'],
  [16384, '16K'],
  [32768, '32K'],
  [65536, '64K'],
  [131072, '128K'],
];

type FilterCap = 'all' | 'code' | 'tools' | 'reasoning' | 'fast' | 'vision' | 'uncensored' | 'embed';
type SizeTier = 'all' | 'tiny' | 'gpu' | 'large';
type ModelSort = 'recommended' | 'installed' | 'smallest' | 'largest';
type StabilityFilter = 'all' | 'stable' | 'experimental';
/** Family pills: id → what to match in family / name / tag. */
const FAMILY_PILLS: { id: string; label: string; match: RegExp | null }[] = [
  { id: 'all', label: 'All Families', match: null },
  { id: 'qwen', label: 'Qwen', match: /qwen/ },
  { id: 'gemma', label: 'Gemma', match: /gemma/ },
  { id: 'mistral', label: 'Mistral', match: /mistral|ministral|devstral|magistral|thoxmesh/ },
  { id: 'deepseek', label: 'DeepSeek', match: /deepseek/ },
  { id: 'llama', label: 'Llama', match: /llama|hermes/ },
  { id: 'dolphin', label: 'Dolphin', match: /dolphin/ },
  { id: 'phi', label: 'Phi', match: /phi/ },
  { id: 'ibm', label: 'IBM', match: /granite/ },
  { id: 'nvidia', label: 'NVIDIA', match: /nemotron/ },
  { id: 'liquid', label: 'Liquid', match: /lfm/ },
  { id: 'glm', label: 'GLM', match: /glm/ },
  { id: 'cogito', label: 'Cogito', match: /cogito/ },
  { id: 'exaone', label: 'EXAONE', match: /exaone/ },
  { id: 'olmo', label: 'OLMo', match: /olmo/ },
  { id: 'seed', label: 'Seed', match: /seed-coder/ },
  { id: 'openai', label: 'OpenAI', match: /gpt-oss/ },
];
type FamilyFilter = string;

function normalizeTag(name: string): string {
  const t = (name || '').trim().toLowerCase();
  if (!t) return '';
  return t.includes(':') ? t : `${t}:latest`;
}

function tagsMatch(a: string, b: string): boolean {
  return Boolean(a && b) && normalizeTag(a) === normalizeTag(b);
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
}

export const ModelsPanel: React.FC = () => {
  const {
    config,
    updateConfig,
    ollamaStatus,
    refreshOllama,
    modelMemoryState,
    metrics,
    pullProgress,
    startModelPull,
    dismissPullProgress,
    logs,
    clearLogs,
    focusPanel,
  } = useApp();
  const api = getApi();

  const [search, setSearch] = useState('');
  const [hubTab, setHubTab] = useState<'catalog' | 'arena'>('catalog');
  const comparisonOn = isPreviewOn(config, 'modelComparison');
  const activeTab = resolveModelsHubTab(hubTab, comparisonOn);
  const [filter, setFilter] = useState<FilterCap>('all');
  const [sizeTier, setSizeTier] = useState<SizeTier>('all');
  const [familyFilter, setFamilyFilter] = useState<FamilyFilter>('all');
  const [sortBy, setSortBy] = useState<ModelSort>('recommended');
  const [stability, setStability] = useState<StabilityFilter>('all');
  /** Real capabilities of installed models, straight from Ollama (`/api/show`), keyed by name + digest. */
  const [installedCaps, setInstalledCaps] = useState<Record<string, string[]>>({});
  const [capDigests, setCapDigests] = useState<Record<string, string>>({});
  const installedKey = ollamaStatus.installedModels.map((m) => `${m.name}@${m.digest}`).join('|');
  useEffect(() => {
    if (!ollamaStatus.online) return;
    let alive = true;
    const missing = ollamaStatus.installedModels.filter(
      (m) => !installedCaps[m.name] || capDigests[m.name] !== m.digest
    );
    if (missing.length === 0) return;
    void Promise.all(
      missing.map(async (m) => {
        try {
          const res = await api.ollamaShow(m.name);
          return [m.name, m.digest, res.ok ? res.capabilities : null] as const;
        } catch {
          return [m.name, m.digest, null] as const;
        }
      })
    ).then((triples) => {
      if (!alive) return;
      setInstalledCaps((prev) => {
        const next = { ...prev };
        for (const [name, , caps] of triples) {
          if (caps) next[name] = [...caps];
        }
        return next;
      });
      setCapDigests((prev) => {
        const next = { ...prev };
        for (const [name, digest, caps] of triples) {
          if (caps) next[name] = digest;
        }
        return next;
      });
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [installedKey, ollamaStatus.online]);
  const [customTag, setCustomTag] = useState('');
  const [starting, setStarting] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [actionMsg, setActionMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busyModel, setBusyModel] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const { pending: pendingConfirm, confirm } = useConfirmClick();
  const customTagClean = customTag.trim();
  const customTagError =
    customTagClean && !OLLAMA_TAG_RE.test(customTagClean)
      ? 'Use an Ollama tag like qwen3.5:9b (no spaces).'
      : '';

  const findInstalledMatch = (tag: string) =>
    ollamaStatus.installedModels.find((m) => tagsMatch(m.name, tag));

  const filteredModels = useMemo(() => {
    const list = CURATED_MODELS.filter((m) => {
      const matchesFilter = filter === 'all' || m.capabilities.includes(filter);
      const isEmbed = m.capabilities.includes('embed') && !m.capabilities.includes('chat');
      const matchesTier =
        sizeTier === 'all' ||
        (sizeTier === 'tiny' && !isEmbed && m.vramGB <= 3.35) ||
        (sizeTier === 'gpu' && !isEmbed && m.vramGB > 3.35 && m.fitRating !== 'offload') ||
        (sizeTier === 'large' && !isEmbed && m.fitRating === 'offload');
      const famStr = `${m.family} ${m.name} ${m.tag}`.toLowerCase();
      const famPill = FAMILY_PILLS.find((f) => f.id === familyFilter);
      const matchesFamily = !famPill?.match || famPill.match.test(famStr);
      const isExperimental = m.stability === 'experimental';
      const matchesStability =
        stability === 'all' || (stability === 'experimental' ? isExperimental : !isExperimental);
      const q = search.trim().toLowerCase();
      const matchesSearch =
        !q ||
        m.name.toLowerCase().includes(q) ||
        m.tag.toLowerCase().includes(q) ||
        m.family.toLowerCase().includes(q) ||
        m.description.toLowerCase().includes(q) ||
        m.badge.toLowerCase().includes(q) ||
        m.capabilities.some((c) => c.toLowerCase().includes(q));
      return matchesFilter && matchesTier && matchesFamily && matchesSearch && matchesStability;
    });

    if (sortBy === 'smallest') {
      return [...list].sort((a, b) => a.vramGB - b.vramGB);
    }
    if (sortBy === 'largest') {
      return [...list].sort((a, b) => b.vramGB - a.vramGB);
    }
    if (sortBy === 'installed') {
      return [...list].sort((a, b) => {
        const ai = ollamaStatus.installedModels.some((x) => tagsMatch(x.name, a.tag)) ? 1 : 0;
        const bi = ollamaStatus.installedModels.some((x) => tagsMatch(x.name, b.tag)) ? 1 : 0;
        return bi - ai;
      });
    }
    return list;
  }, [search, filter, sizeTier, familyFilter, sortBy, stability, ollamaStatus.installedModels]);

  const activeCurated = CURATED_MODELS.find((m) => tagsMatch(m.tag, config?.activeModel || ''));
  const activeInstalled = findInstalledMatch(config?.activeModel || '');
  const activeSizeGB = activeInstalled
    ? activeInstalled.size / 1024 ** 3
    : activeCurated?.sizeGB || 4.8;
  const vramEstimate = estimateVramUsageGB(activeSizeGB, config?.numCtx || 8192);

  const allPullEntries = Object.values(pullProgress);

  const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

  const handleStartOllama = async () => {
    setStarting(true);
    setActionMsg(null);
    try {
      const res = await api.ollamaStart();
      await refreshOllama();
      setActionMsg({ type: res.started ? 'ok' : 'err', text: res.message });
    } catch (err) {
      setActionMsg({ type: 'err', text: `Could not start Ollama: ${errText(err)}` });
    } finally {
      setStarting(false);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshOllama();
    } catch (err) {
      setActionMsg({ type: 'err', text: `Refresh failed: ${errText(err)}` });
    } finally {
      setRefreshing(false);
    }
  };

  const isPulling = (tag: string) => {
    const p = pullProgress[tag];
    return Boolean(p && !p.done);
  };

  const handlePull = async (tag: string) => {
    const clean = tag.trim();
    if (!clean || isPulling(clean)) return;
    setActionMsg(null);
    try {
      const res = await startModelPull(clean);
      if (!res.ok && res.error) {
        setActionMsg({ type: 'err', text: `Pull "${clean}" failed: ${res.error}` });
      } else if (res.ok) {
        setActionMsg({ type: 'ok', text: `Installed "${clean}" into Ollama.` });
      }
    } catch (err) {
      setActionMsg({ type: 'err', text: `Pull "${clean}" failed: ${errText(err)}` });
    }
  };

  const handlePullInShell = async (tag: string) => {
    focusPanel('shell');
    try {
      await api.shellExec('main-shell', `ollama pull ${tag}`);
    } catch (err) {
      setActionMsg({ type: 'err', text: `Could not run in shell: ${errText(err)}` });
    }
  };

  const handleDelete = async (tag: string) => {
    setBusyModel(tag);
    try {
      const res = await api.ollamaDelete(tag);
      await refreshOllama();
      if (!res.ok) {
        setActionMsg({ type: 'err', text: `Delete failed: ${res.error || 'unknown error'}` });
      } else {
        setActionMsg({ type: 'ok', text: `Deleted "${tag}" from Ollama.` });
      }
    } catch (err) {
      setActionMsg({ type: 'err', text: `Delete failed: ${errText(err)}` });
    } finally {
      setBusyModel(null);
    }
  };

  const handleUnload = async (tag: string) => {
    setBusyModel(tag);
    try {
      const res = await api.ollamaUnload(tag);
      await refreshOllama();
      if (!res.ok) setActionMsg({ type: 'err', text: `Unload failed: ${res.error || 'unknown error'}` });
    } catch (err) {
      setActionMsg({ type: 'err', text: `Unload failed: ${errText(err)}` });
    } finally {
      setBusyModel(null);
    }
  };

  const clearFilters = () => {
    setSearch('');
    setFilter('all');
    setSizeTier('all');
    setFamilyFilter('all');
    setStability('all');
  };

  const numCtx = config?.numCtx || 8192;
  const numCtxChoices = NUM_CTX_CHOICES.some(([v]) => v === numCtx)
    ? NUM_CTX_CHOICES
    : [...NUM_CTX_CHOICES, [numCtx, `${Math.round(numCtx / 1024)}K*`] as [number, string]].sort(
        (a, b) => a[0] - b[0]
      );

  const handleSelectModel = async (tag: string) => {
    const matched = findInstalledMatch(tag);
    const exactName = matched ? matched.name : tag;
    await updateConfig((c) => ({
      ...c,
      activeModel: exactName,
    }));
    setActionMsg({ type: 'ok', text: `Active model switched to ${exactName}` });
  };

  return (
    <div className="@container flex-1 min-h-0 flex flex-col bg-[#0e131e] overflow-y-auto">
      {/* Top Status & RTX 4060 8GB VRAM Budget Header */}
      <div className="p-3 border-b border-slate-800/80 bg-[#101624] space-y-2.5 shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-violet-400" />
            <h2 className="text-sm font-semibold text-white">Models</h2>
            <div className="flex items-center gap-0.5 bg-[#0a0d14] border border-slate-800 rounded-lg p-0.5">
              <button
                type="button"
                onClick={() => setHubTab('catalog')}
                aria-pressed={activeTab === 'catalog'}
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition ${
                  activeTab === 'catalog'
                    ? 'bg-zinc-200 text-zinc-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Catalog ({CURATED_MODELS.length})
              </button>
              {comparisonOn && (
              <button
                type="button"
                onClick={() => setHubTab('arena')}
                aria-pressed={activeTab === 'arena'}
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium flex items-center gap-1 transition ${
                  activeTab === 'arena'
                    ? 'bg-cyan-300 text-zinc-950'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Compare
                <StageBadge stage="preview" className={activeTab === 'arena' ? '!text-zinc-800 !border-zinc-700' : ''} />
              </button>
              )}
            </div>
            <span
              className={`text-[10px] px-2 py-0.5 rounded-full border font-medium ${
                ollamaStatus.online
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                  : 'bg-amber-500/15 text-amber-300 border-amber-500/35'
              }`}
            >
              {ollamaStatus.online
                ? `Online v${ollamaStatus.version || ''} • ${ollamaStatus.installedModels.length} installed`
                : 'Ollama Offline'}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {!ollamaStatus.online && (
              <button
                onClick={() => void handleStartOllama()}
                disabled={starting}
                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 disabled:cursor-wait text-white text-xs font-medium flex items-center gap-1.5 transition"
              >
                {starting ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Play className="w-3 h-3 fill-current" />
                )}
                {starting ? 'Starting...' : 'Start Ollama Server'}
              </button>
            )}
            <button
              onClick={() => setShowLogs((v) => !v)}
              className={`px-2 py-1 rounded-lg border text-xs flex items-center gap-1 transition ${
                showLogs
                  ? 'bg-indigo-500/20 text-indigo-200 border-indigo-500/40'
                  : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border-slate-700'
              }`}
              title="Toggle live Ollama diagnostic logs"
            >
              <ScrollText className="w-3.5 h-3.5" />
              <span>Logs ({logs.length})</span>
            </button>
            <button
              onClick={() => void handleRefresh()}
              disabled={refreshing}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition disabled:opacity-60"
              title="Refresh Ollama models"
              aria-label="Refresh Ollama models"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Status Toast / Feedback */}
        {actionMsg && (
          <div
            role={actionMsg.type === 'err' ? 'alert' : 'status'}
            className={`px-3 py-1.5 rounded-lg border text-xs flex items-start justify-between gap-2 ${
              actionMsg.type === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-200'
                : 'bg-rose-500/12 border-rose-500/40 text-rose-200'
            }`}
          >
            {/* Wrap instead of truncate: error details from Ollama are the useful part. */}
            <span className="min-w-0 break-words line-clamp-3" title={actionMsg.text}>
              {actionMsg.text}
            </span>
            <button
              onClick={() => setActionMsg(null)}
              className="opacity-70 hover:opacity-100 shrink-0"
              aria-label="Dismiss message"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Active Downloads & Pull Queue Strip (works for BOTH curated & custom tags!) */}
        {allPullEntries.length > 0 && (
          <div className="space-y-1.5">
            {allPullEntries.map((ev) => (
              <div
                key={ev.model}
                className={`rounded-xl px-3 py-2 border text-xs space-y-1.5 ${
                  ev.error
                    ? 'bg-rose-950/30 border-rose-500/40'
                    : ev.done
                      ? 'bg-emerald-950/25 border-emerald-500/40'
                      : 'bg-[#0b1220] border-cyan-500/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {!ev.done ? (
                      <Loader2 className="w-3.5 h-3.5 text-cyan-400 animate-spin shrink-0" />
                    ) : ev.error ? (
                      <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    ) : (
                      <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    )}
                    <span className="font-mono font-semibold text-white truncate">{ev.model}</span>
                    <span className="text-slate-400 truncate">
                      {ev.error ? `Error: ${ev.error}` : ev.status}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 font-mono text-[11px]">
                    {ev.completed && ev.total ? (
                      <span className="text-cyan-300">
                        {formatBytes(ev.completed)} / {formatBytes(ev.total)}
                      </span>
                    ) : null}
                    {ev.speedMBps ? (
                      <span className="text-emerald-300">{ev.speedMBps} MB/s</span>
                    ) : null}
                    {ev.percent !== undefined && (
                      <span className="text-white font-semibold">{Math.round(ev.percent)}%</span>
                    )}
                    {!ev.done ? (
                      <button
                        onClick={() =>
                          void api.ollamaCancelPull(ev.model).catch((err: unknown) =>
                            setActionMsg({ type: 'err', text: `Cancel failed: ${errText(err)}` })
                          )
                        }
                        className="px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/35 text-rose-200 font-sans text-[11px]"
                        aria-label={`Cancel download of ${ev.model}`}
                      >
                        Cancel
                      </button>
                    ) : (
                      <button
                        onClick={() => dismissPullProgress(ev.model)}
                        className="p-0.5 rounded hover:bg-slate-800 text-slate-400"
                        aria-label={`Dismiss ${ev.model} download status`}
                        title="Dismiss"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                {!ev.done && (
                  <div
                    className="h-1.5 rounded-full bg-slate-800 overflow-hidden"
                    role="progressbar"
                    aria-label={`Downloading ${ev.model}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={ev.percent !== undefined ? Math.round(ev.percent) : undefined}
                  >
                    <div
                      className={`h-full bg-gradient-to-r from-indigo-500 via-cyan-400 to-emerald-400 transition-all duration-200 ${
                        ev.percent === undefined ? 'animate-pulse' : ''
                      }`}
                      style={{ width: `${Math.min(100, Math.max(4, ev.percent ?? 8))}%` }}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* 8GB VRAM Budget Telemetry Bar */}
        <div className="grid grid-cols-1 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,1fr)] gap-2 text-xs">
          <div className="rounded-lg bg-[#0a0e17] border border-slate-800 px-3 py-2 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] text-slate-400 uppercase">GPU Hardware</div>
              <div className="font-medium text-slate-200 truncate max-w-[180px]">
                {metrics ? metrics.gpuName || 'CPU / Integrated GPU' : 'Detecting GPU...'}
              </div>
            </div>
            <span className="font-mono text-emerald-400 text-[11px]">
              {metrics
                ? metrics.vramTotalMB > 0
                  ? `${(metrics.vramUsedMB / 1024).toFixed(1)}/${(metrics.vramTotalMB / 1024).toFixed(1)}GB`
                  : 'CPU'
                : '—'}
            </span>
          </div>

          <div className="rounded-lg bg-[#0a0e17] border border-slate-800 px-3 py-2 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] text-slate-400 uppercase flex items-center gap-1">
                <span>Active Model & Context</span>
                {!activeInstalled && ollamaStatus.online && (
                  <span className="text-amber-400 font-semibold">(not installed)</span>
                )}
              </div>
              <div
                className="font-mono text-indigo-300 truncate max-w-[140px]"
                title={config?.activeModel}
              >
                {config?.activeModel || 'None selected'}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                onClick={() =>
                  void updateConfig((c) => ({
                    ...c,
                    intelligence: {
                      ...c.intelligence,
                      pinEmbeddingsToCpu: c.intelligence.pinEmbeddingsToCpu === false,
                    },
                  }))
                }
                className={`px-1.5 py-0.5 rounded border text-[10px] transition ${
                  config?.intelligence.pinEmbeddingsToCpu !== false
                    ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                    : 'bg-zinc-900 border-zinc-700 text-zinc-400'
                }`}
                title="Keep embeddings on CPU RAM so qwen3-embedding never evicts your 8B chat model from 8GB VRAM"
              >
                {config?.intelligence.pinEmbeddingsToCpu !== false ? 'Embed: CPU' : 'Embed: GPU'}
              </button>
              <select
                value={numCtx}
                onChange={(e) =>
                  void updateConfig((c) => ({ ...c, numCtx: Number(e.target.value) }))
                }
                className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-[11px] font-mono text-cyan-300 focus:outline-none focus:border-cyan-500"
                title="Swap context size (num_ctx) — live updates VRAM estimate"
                aria-label="Context window size (num_ctx)"
              >
                {numCtxChoices.map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
              <span
                className={`text-[11px] font-mono px-1.5 py-0.5 rounded ${
                  vramEstimate.status === 'safe'
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : vramEstimate.status === 'tight'
                      ? 'bg-amber-500/15 text-amber-300'
                      : 'bg-rose-500/15 text-rose-300'
                }`}
                title={`Weights ~${vramEstimate.weightsGB}GB + KV cache ~${vramEstimate.kvCacheGB}GB`}
              >
                ~{vramEstimate.totalGB}GB
              </span>
            </div>
          </div>

          <div className="rounded-lg bg-[#0a0e17] border border-slate-800 px-3 py-2 flex items-center justify-between">
            <div>
              <div className="text-[10px] text-slate-400 uppercase">System RAM Headroom</div>
              <div className="font-medium text-slate-200">
                {metrics ? `${metrics.ramUsedGB} / ${metrics.ramTotalGB} GB` : 'Detecting RAM...'}
              </div>
            </div>
            <Gauge className="w-4 h-4 text-cyan-400" />
          </div>
        </div>

        {/* Harness tuning: per-model sampling, compact KV cache & smart idle VRAM unload */}
        {(() => {
          const activeModel = config?.activeModel || '';
          const prof = profileForModel(activeModel);
          const profilesOn = config?.intelligence.useModelProfiles !== false;
          const kvOn = config?.intelligence.ollamaKvCacheQ8 !== false;
          const idleMinutes =
            typeof config?.intelligence.idleUnloadMinutes === 'number'
              ? config.intelligence.idleUnloadMinutes
              : 2;
          const unloadBg = config?.intelligence.unloadOnBackground !== false;
          const prewarmOnType = config?.intelligence.prewarmOnType !== false;
          const eff = config ? resolveSampling(config, activeModel, Boolean(config.enableThinking)) : null;
          return (
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <button
                onClick={() =>
                  void updateConfig((c) => ({
                    ...c,
                    intelligence: { ...c.intelligence, useModelProfiles: c.intelligence.useModelProfiles === false },
                  }))
                }
                aria-pressed={profilesOn}
                className={`px-2 py-1 rounded-lg border transition ${
                  profilesOn
                    ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                    : 'bg-zinc-900 border-zinc-700 text-zinc-400'
                }`}
                title="Use each model family's vendor-recommended sampling (temperature, top_p, top_k). Small models loop or ramble with the wrong settings."
              >
                Model-tuned sampling: {profilesOn ? 'ON' : 'OFF'}
              </button>
              <span className="text-zinc-500 font-mono" title={prof ? `Source: ${prof.source}` : undefined}>
                {profilesOn && prof
                  ? `${prof.label}: temp ${eff?.temperature} · top_p ${eff?.top_p}${eff?.top_k ? ` · top_k ${eff.top_k}` : ''}`
                  : `Global: temp ${config?.temperature ?? '-'} · top_p ${config?.topP ?? '-'}`}
              </span>

              {/* Idle VRAM / RAM auto-unload & predictive typing pre-warm */}
              <div className="flex flex-wrap items-center gap-1.5 ml-auto">
                {modelMemoryState.warming && (
                  <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-cyan-500/12 border border-cyan-500/35 text-cyan-200 font-mono text-[10px]">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Warming {modelMemoryState.warmingModel || activeModel}…
                  </span>
                )}
                <label className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-700/90 text-zinc-300">
                  <span className="text-zinc-400">Idle unload:</span>
                  <select
                    aria-label="Auto-unload idle models after"
                    value={idleMinutes}
                    onChange={(e) =>
                      void updateConfig((c) => ({
                        ...c,
                        intelligence: {
                          ...c.intelligence,
                          idleUnloadMinutes: Number(e.target.value),
                        },
                      }))
                    }
                    className="bg-transparent text-emerald-300 font-mono focus:outline-none cursor-pointer"
                    title="Automatically unload Ollama models from VRAM/RAM after being idle so Otto uses zero passive GPU memory"
                  >
                    <option value={0} className="bg-[#0b0f18]">Off</option>
                    <option value={1} className="bg-[#0b0f18]">1m</option>
                    <option value={2} className="bg-[#0b0f18]">2m</option>
                    <option value={5} className="bg-[#0b0f18]">5m</option>
                    <option value={10} className="bg-[#0b0f18]">10m</option>
                  </select>
                </label>
                {idleMinutes > 0 && (
                  <button
                    onClick={() =>
                      void updateConfig((c) => ({
                        ...c,
                        intelligence: {
                          ...c.intelligence,
                          unloadOnBackground: c.intelligence.unloadOnBackground === false,
                        },
                      }))
                    }
                    aria-pressed={unloadBg}
                    className={`px-2 py-1 rounded-lg border transition ${
                      unloadBg
                        ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                        : 'bg-zinc-900 border-zinc-700 text-zinc-400'
                    }`}
                    title="Free VRAM faster (~45s) when Otto is minimized or you switch to another app (never interrupts running turns)"
                  >
                    Bg unload: {unloadBg ? 'ON' : 'OFF'}
                  </button>
                )}
                <button
                  onClick={() =>
                    void updateConfig((c) => ({
                      ...c,
                      intelligence: {
                        ...c.intelligence,
                        prewarmOnType: c.intelligence.prewarmOnType === false,
                      },
                    }))
                  }
                  aria-pressed={prewarmOnType}
                  className={`px-2 py-1 rounded-lg border transition ${
                    prewarmOnType
                      ? 'bg-cyan-500/12 border-cyan-500/35 text-cyan-200'
                      : 'bg-zinc-900 border-zinc-700 text-zinc-400'
                  }`}
                  title="Quietly load your active model back into VRAM as soon as you start typing a prompt after idle"
                >
                  Pre-warm on type: {prewarmOnType ? 'ON' : 'OFF'}
                </button>
                <button
                  onClick={() =>
                    void updateConfig((c) => ({
                      ...c,
                      intelligence: { ...c.intelligence, ollamaKvCacheQ8: c.intelligence.ollamaKvCacheQ8 === false },
                    }))
                  }
                  aria-pressed={kvOn}
                  className={`px-2 py-1 rounded-lg border transition ${
                    kvOn
                      ? 'bg-cyan-500/12 border-cyan-500/35 text-cyan-200'
                      : 'bg-zinc-900 border-zinc-700 text-zinc-400'
                  }`}
                  title="When Otto starts Ollama: flash attention + 8-bit KV cache, about half the context memory for a tiny quality cost. Takes effect the next time Otto starts the Ollama server (your own OLLAMA_* environment settings win)."
                >
                  Compact KV cache: {kvOn ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>
          );
        })()}

        {/* Search, Sort, Family Pills & Custom Pull Bar */}
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search model catalog"
                placeholder="Search models by name, family, tag, or capability (e.g. qwen, vision, 4b)..."
                className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-[#0b0f18] border border-slate-800 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[var(--sa-accent)]"
              />
              {search && (
                <button
                  onClick={() => setSearch('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white"
                  title="Clear search"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <select
              aria-label="Sort models by"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as ModelSort)}
              className="px-2.5 py-1.5 rounded-lg bg-[#0b0f18] border border-slate-800 text-xs text-slate-200 focus:outline-none focus:border-[var(--sa-accent)]"
              title="Sort model catalog"
            >
              <option value="recommended">Sort: Best Fit</option>
              <option value="installed">Sort: Installed First</option>
              <option value="smallest">Sort: Smallest VRAM</option>
              <option value="largest">Sort: Largest / Smartest</option>
            </select>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (customTagClean && !customTagError && !isPulling(customTagClean)) {
                  setCustomTag('');
                  void handlePull(customTagClean);
                }
              }}
              className="flex flex-col gap-0.5"
            >
              <div className="flex gap-1.5">
                <input
                  value={customTag}
                  onChange={(e) => setCustomTag(e.target.value)}
                  placeholder="Any tag or hf.co/user/repo:Q4_K_M"
                  aria-label="Ollama model tag to pull"
                  aria-invalid={customTagError ? true : undefined}
                  spellCheck={false}
                  title="Any Ollama tag (qwen3.5:9b), a user model (huihui_ai/qwen3.5-abliterated:9b) or a Hugging Face GGUF (hf.co/user/repo:Q4_K_M)"
                  className={`w-56 px-2.5 py-1.5 rounded-lg bg-[#0b0f18] border text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500 ${
                    customTagError ? 'border-rose-500/70' : 'border-slate-800'
                  }`}
                />
                <button
                  type="submit"
                  disabled={!customTagClean || Boolean(customTagError) || isPulling(customTagClean)}
                  className="px-3 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-medium flex items-center gap-1 transition"
                >
                  <Download className="w-3.5 h-3.5" />
                  Pull
                </button>
              </div>
              {customTagError && (
                <span role="alert" className="text-[10px] text-rose-300">
                  {customTagError}
                </span>
              )}
            </form>
          </div>

          {/* Model Family Quick Filter Pills + Match Counter */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              {FAMILY_PILLS.map((fam) => (
                <button
                  key={fam.id}
                  aria-pressed={familyFilter === fam.id}
                  onClick={() => setFamilyFilter(fam.id)}
                  className={`px-2 py-0.5 rounded-md text-[11px] border transition ${
                    familyFilter === fam.id
                      ? 'bg-[var(--sa-accent-soft)] border-[var(--sa-border-strong)] text-[var(--sa-accent)] font-medium'
                      : 'bg-[#0b0f18] border-slate-800/90 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {fam.label}
                </button>
              ))}
            </div>
            <span className="text-[11px] font-mono text-slate-500">
              Showing {filteredModels.length} of {CURATED_MODELS.length} models
            </span>
          </div>
        </div>

        {/* Collapsible Live Diagnostic Logs */}
        {showLogs && (
          <div className="rounded-xl bg-[#070a10] border border-slate-800 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-semibold text-indigo-300">
                Live Diagnostic Logs (~/.simpleagent/simpleagent.log)
              </span>
              <button
                onClick={() => void clearLogs()}
                className="text-slate-400 hover:text-rose-300"
              >
                Clear
              </button>
            </div>
            <div className="max-h-36 overflow-y-auto space-y-0.5 font-mono text-[10px]">
              {logs.length === 0 ? (
                <div className="text-slate-500">No log entries yet.</div>
              ) : (
                logs.slice(0, 60).map((entry) => (
                  <div key={entry.id} className="flex gap-2 leading-relaxed">
                    <span className="text-slate-500 shrink-0">
                      {new Date(entry.timestamp).toLocaleTimeString()}
                    </span>
                    <span
                      className={`uppercase shrink-0 w-10 ${
                        entry.level === 'error'
                          ? 'text-rose-400'
                          : entry.level === 'warn'
                            ? 'text-amber-300'
                            : 'text-emerald-400'
                      }`}
                    >
                      {entry.level}
                    </span>
                    <span className="text-cyan-300 shrink-0">[{entry.scope}]</span>
                    <span className="text-slate-200 break-all">
                      {entry.message}
                      {entry.details ? ` — ${entry.details}` : ''}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 min-h-[240px] overflow-y-auto p-3 space-y-4">
        {activeTab === 'arena' ? (
          <ModelArenaView
            onSelectModel={(tag) => {
              void handleSelectModel(tag);
            }}
          />
        ) : (
        <>
        {/* Models Otto fine-tuned on this user's own history */}
        <CustomModelsSection />

        {/* Installed Models Strip */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5 text-emerald-400" />
              Installed Locally ({ollamaStatus.installedModels.length})
            </h3>
          </div>

          {!ollamaStatus.online ? (
            <div className="rounded-xl p-4 bg-amber-500/8 border border-amber-500/30 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-amber-100 space-y-0.5">
                <div className="font-semibold">Ollama is not running</div>
                <div className="text-amber-200/80">
                  Start the Ollama server to see installed models and download new ones. If Ollama
                  is not installed, get it from ollama.com first.
                </div>
              </div>
              <button
                onClick={() => void handleStartOllama()}
                disabled={starting}
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-semibold flex items-center gap-1.5 shrink-0"
              >
                {starting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5 fill-current" />
                )}
                {starting ? 'Starting...' : 'Start Ollama Server'}
              </button>
            </div>
          ) : ollamaStatus.installedModels.length === 0 ? (
            <div className="rounded-xl p-4 bg-amber-500/8 border border-amber-500/30 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-amber-100 space-y-0.5">
                <div className="font-semibold">No models installed in Ollama yet</div>
                <div className="text-amber-200/80">
                  Install a model below to start chatting. Recommended fast starter for 8GB GPUs: <span className="font-mono">qwen3.5:4b</span> (3.3 GB).
                </div>
              </div>
              <button
                onClick={() => void handlePull('qwen3.5:4b')}
                disabled={isPulling('qwen3.5:4b')}
                className="px-3 py-1.5 rounded-lg bg-gradient-to-r from-violet-600 to-cyan-600 hover:from-violet-500 hover:to-cyan-500 disabled:opacity-60 disabled:cursor-wait text-white text-xs font-semibold flex items-center gap-1.5 shrink-0"
              >
                {isPulling('qwen3.5:4b') ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                {isPulling('qwen3.5:4b') ? 'Downloading qwen3.5:4b...' : 'Quick Install qwen3.5:4b'}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 @lg:grid-cols-2 gap-2">
              {ollamaStatus.installedModels.map((m) => {
                const isEmbed = /embed/i.test(m.name);
                const isActive = isEmbed
                  ? tagsMatch(config?.intelligence.embedModel || '', m.name)
                  : tagsMatch(config?.activeModel || '', m.name);
                const sizeGB = (m.size / 1024 ** 3).toFixed(2);
                const runningInfo = ollamaStatus.runningModels.find((r) => tagsMatch(r.name, m.name));
                const isRunning = Boolean(runningInfo);
                const gpuPct =
                  runningInfo && runningInfo.size > 0
                    ? Math.min(100, Math.round(((runningInfo.size_vram || 0) / runningInfo.size) * 100))
                    : 0;
                return (
                  <div
                    key={m.name}
                    className={`rounded-xl p-2.5 border flex items-center justify-between gap-2 transition ${
                      isActive
                        ? 'bg-indigo-500/15 border-indigo-500/60 ring-1 ring-indigo-500/25'
                        : 'bg-[#121826] border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className="font-mono text-xs font-semibold text-white truncate max-w-full"
                          title={m.name}
                        >
                          {m.name}
                        </span>
                        {isEmbed && (
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 border border-zinc-700">
                            EMBED
                          </span>
                        )}
                        {isRunning && (
                          <span
                            className={`text-[9px] font-mono px-1.5 py-0.5 rounded border ${
                              gpuPct >= 95
                                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                                : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                            }`}
                            title={`VRAM split: ${gpuPct}% GPU / ${100 - gpuPct}% System RAM`}
                          >
                            {gpuPct >= 95 ? '100% GPU' : `${gpuPct}% GPU / ${100 - gpuPct}% RAM`}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {sizeGB} GB • {m.details?.parameter_size || ''}{' '}
                        {m.details?.quantization_level || ''}
                      </div>
                      {(installedCaps[m.name] || []).length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-1">
                          {(installedCaps[m.name] || [])
                            .filter((c) => c !== 'completion')
                            .map((c) => (
                              <span
                                key={c}
                                className="text-[9px] px-1 py-px rounded bg-zinc-900 border border-zinc-800 text-zinc-400 uppercase"
                              >
                                {c}
                              </span>
                            ))}
                        </div>
                      )}
                      {isActive &&
                        !isEmbed &&
                        installedCaps[m.name] &&
                        installedCaps[m.name].length > 0 &&
                        !installedCaps[m.name].includes('tools') && (
                          <div className="text-[10px] text-amber-300 mt-1">
                            No native tool calling: Otto falls back to a text tool format, which is less reliable.
                          </div>
                        )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {isRunning && (
                        <button
                          onClick={() => void handleUnload(m.name)}
                          disabled={busyModel === m.name}
                          className="px-2 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-300 text-[11px] transition"
                          title="Unload from VRAM immediately (keep_alive: 0)"
                        >
                          Unload
                        </button>
                      )}
                      <button
                        onClick={() => {
                          if (isEmbed) {
                            void updateConfig((c) => ({
                              ...c,
                              intelligence: { ...c.intelligence, embedModel: m.name },
                            }));
                          } else {
                            void handleSelectModel(m.name);
                          }
                        }}
                        className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1 transition ${
                          isActive
                            ? 'bg-emerald-600/25 text-emerald-300 border border-emerald-500/40'
                            : 'bg-indigo-600 hover:bg-indigo-500 text-white'
                        }`}
                      >
                        {isActive && <Check className="w-3 h-3" />}
                        {isEmbed ? (isActive ? 'Embedder' : 'Use Embed') : isActive ? 'Active' : 'Use'}
                      </button>
                      <button
                        onClick={() => confirm(`del:${m.name}`, () => void handleDelete(m.name))}
                        disabled={busyModel === m.name}
                        className={`rounded-lg transition flex items-center gap-1 text-[11px] disabled:opacity-50 ${
                          pendingConfirm === `del:${m.name}`
                            ? 'px-2 py-1 bg-rose-600 hover:bg-rose-500 text-white font-medium'
                            : 'p-1.5 bg-slate-800/70 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300'
                        }`}
                        title={
                          pendingConfirm === `del:${m.name}`
                            ? `Click again to delete ${m.name} (${sizeGB} GB) from disk`
                            : 'Delete model from Ollama'
                        }
                        aria-label={
                          pendingConfirm === `del:${m.name}`
                            ? `Confirm delete ${m.name}`
                            : `Delete ${m.name} from Ollama`
                        }
                      >
                        {busyModel === m.name ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                        {pendingConfirm === `del:${m.name}` &&
                          (isActive ? 'Delete active model?' : 'Delete?')}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Curated 8GB VRAM Catalog */}
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-zinc-400" />
              Model Catalog ({filteredModels.length} of {CURATED_MODELS.length} — 0.3B to 35B)
            </h3>
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="flex items-center gap-0.5 bg-[#0a0d14] border border-zinc-800 rounded-md p-0.5">
                {(
                  [
                    ['all', 'All'],
                    ['stable', 'Stable'],
                    ['experimental', 'Experimental'],
                  ] as [StabilityFilter, string][]
                ).map(([id, label]) => (
                  <button
                    key={id}
                    aria-pressed={stability === id}
                    onClick={() => setStability(id)}
                    className={`px-2 py-0.5 rounded text-[11px] transition flex items-center gap-1 ${
                      stability === id
                        ? id === 'experimental'
                          ? 'bg-amber-300 text-zinc-950 font-medium'
                          : 'bg-zinc-200 text-zinc-950 font-medium'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                    title={
                      id === 'experimental'
                        ? 'Community fine-tunes, distills, pruned and uncensored variants (Hugging Face / ollama.com users)'
                        : undefined
                    }
                  >
                    {id === 'experimental' && <FlaskConical className="w-3 h-3" />}
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-0.5 bg-[#0a0d14] border border-zinc-800 rounded-md p-0.5">
                {(
                  [
                    ['all', 'All Sizes'],
                    ['tiny', '≤3B Tiny'],
                    ['gpu', '4B–9B GPU'],
                    ['large', '12B–35B Large'],
                  ] as [SizeTier, string][]
                ).map(([tier, label]) => (
                  <button
                    key={tier}
                    aria-pressed={sizeTier === tier}
                    onClick={() => setSizeTier(tier)}
                    className={`px-2 py-0.5 rounded text-[11px] transition ${
                      sizeTier === tier
                        ? 'bg-zinc-200 text-zinc-950 font-medium'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-1">
                {(['all', 'code', 'tools', 'reasoning', 'fast', 'vision', 'uncensored', 'embed'] as FilterCap[]).map(
                  (cap) => (
                    <button
                      key={cap}
                      aria-pressed={filter === cap}
                      onClick={() => setFilter(cap)}
                      className={`px-2 py-0.5 rounded-md text-[11px] capitalize transition ${
                        filter === cap
                          ? cap === 'uncensored'
                            ? 'bg-rose-300 text-zinc-950 font-medium'
                            : 'bg-zinc-200 text-zinc-950 font-medium'
                          : cap === 'uncensored'
                            ? 'bg-rose-950/35 text-rose-300 border border-rose-500/35 hover:text-rose-200'
                            : 'bg-zinc-900 text-zinc-400 border border-zinc-800 hover:text-zinc-200'
                      }`}
                    >
                      {cap}
                    </button>
                  )
                )}
              </div>
            </div>
          </div>

          {filteredModels.length === 0 && (
            <div className="rounded-xl border border-dashed border-slate-700 p-5 text-center text-xs text-slate-400 space-y-2">
              <div>No catalog models match these filters.</div>
              <button
                onClick={clearFilters}
                className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
              >
                Clear search &amp; filters
              </button>
              {customTagClean === '' && search.trim() && (
                <div className="text-[11px] text-slate-500">
                  Know the exact tag? Type it in the &quot;Any Ollama tag&quot; box above to pull it.
                </div>
              )}
            </div>
          )}
          <div className="grid grid-cols-1 @4xl:grid-cols-2 gap-2.5">
            {filteredModels.map((m) => {
              const matchedInstalled = findInstalledMatch(m.tag);
              const installed = Boolean(matchedInstalled);
              const isEmbedOnly = m.capabilities.includes('embed') && !m.capabilities.includes('chat');
              const isActive = isEmbedOnly
                ? tagsMatch(config?.intelligence.embedModel || '', m.tag)
                : tagsMatch(config?.activeModel || '', m.tag);
              const prog = pullProgress[m.tag];
              const pulling = Boolean(prog && !prog.done);

              return (
                <div
                  key={m.id}
                  className={`rounded-xl p-3 border transition flex flex-col justify-between gap-2.5 ${
                    isActive
                      ? 'bg-indigo-500/10 border-indigo-500/50'
                      : 'bg-[#121826] border-slate-800/90 hover:border-slate-700'
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-medium text-zinc-100">{m.name}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 border border-zinc-700/80">
                            {m.badge}
                          </span>
                          {m.stability === 'experimental' && (
                            <span
                              className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/35 flex items-center gap-1 uppercase tracking-wide"
                              title={
                                m.source === 'huggingface'
                                  ? 'Community model pulled straight from Hugging Face'
                                  : 'Community model from an ollama.com user namespace'
                              }
                            >
                              <FlaskConical className="w-2.5 h-2.5" />
                              Experimental · {m.source === 'huggingface' ? 'Hugging Face' : 'Community'}
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-zinc-500 break-all">{m.tag}</div>
                      </div>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-zinc-800 bg-zinc-900 text-zinc-400 shrink-0">
                        {m.vramGB}GB VRAM
                      </span>
                    </div>

                    <p className="text-xs text-zinc-400 leading-relaxed">{m.description}</p>
                    {m.caveat && (
                      <p className="text-[11px] text-amber-200/80 leading-snug flex items-start gap-1">
                        <AlertCircle className="w-3 h-3 mt-0.5 shrink-0" />
                        <span>{m.caveat}</span>
                      </p>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-zinc-400">
                      <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800">
                        {m.sizeGB} GB
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800">
                        {m.tokensPerSec4060}
                      </span>
                      {m.capabilities.map((c) => (
                        <span
                          key={c}
                          className="px-1.5 py-0.5 rounded bg-zinc-900/60 text-zinc-500 border border-zinc-800/70 uppercase"
                        >
                          {c}
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Pull Progress Bar inside Card */}
                  {prog && !prog.done && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] text-cyan-300">
                        <span className="truncate">{prog.status}</span>
                        <span className="font-mono">
                          {prog.percent !== undefined ? `${prog.percent}%` : '...'}
                          {prog.speedMBps ? ` • ${prog.speedMBps} MB/s` : ''}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-indigo-500 to-cyan-400 transition-all"
                          style={{ width: `${Math.min(100, Math.max(4, prog.percent ?? 10))}%` }}
                        />
                      </div>
                    </div>
                  )}
                  {prog?.error && (
                    <div className="text-[11px] text-rose-400 break-all">Error: {prog.error}</div>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-800/70">
                    <button
                      onClick={() => void handlePullInShell(m.tag)}
                      className="text-[11px] text-slate-400 hover:text-emerald-300 flex items-center gap-1 transition"
                      title="Run `ollama pull` in the Terminal panel"
                    >
                      <Terminal className="w-3 h-3" />
                      Install via Shell
                    </button>

                    <div className="flex items-center gap-1.5">
                      {pulling ? (
                        <button
                          onClick={() =>
                            void api.ollamaCancelPull(m.tag).catch((err: unknown) =>
                              setActionMsg({ type: 'err', text: `Cancel failed: ${errText(err)}` })
                            )
                          }
                          className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 text-xs flex items-center gap-1 transition"
                        >
                          <X className="w-3 h-3" />
                          Cancel
                        </button>
                      ) : installed ? (
                        <button
                          onClick={() => {
                            if (isEmbedOnly) {
                              void updateConfig((c) => ({
                                ...c,
                                intelligence: {
                                  ...c.intelligence,
                                  embedModel: matchedInstalled!.name,
                                },
                              }));
                            } else {
                              void handleSelectModel(matchedInstalled!.name);
                            }
                          }}
                          className={`px-3 py-1 rounded-lg text-xs font-medium flex items-center gap-1 transition ${
                            isActive
                              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/35'
                              : 'bg-zinc-200 hover:bg-white text-zinc-950'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5" />
                          {isEmbedOnly
                            ? isActive
                              ? 'Active Embedder'
                              : 'Use for Embeddings'
                            : isActive
                              ? 'Selected'
                              : 'Select Model'}
                        </button>
                      ) : (
                        <button
                          onClick={() => void handlePull(m.tag)}
                          disabled={!ollamaStatus.online}
                          title={ollamaStatus.online ? `Download ${m.tag} (${m.sizeGB} GB)` : 'Start Ollama to install models'}
                          className="px-3 py-1 rounded-lg bg-zinc-200 hover:bg-white disabled:opacity-40 disabled:cursor-not-allowed text-zinc-950 text-xs font-medium flex items-center gap-1 transition"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Install
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
        </>
        )}
      </div>
    </div>
  );
};
