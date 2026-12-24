import React, { useEffect, useState } from 'react';
import { AlertCircle, Check, Loader2 } from 'lucide-react';
import {
  BASE_MODEL_PRESETS,
  baseModelLabel,
  estimateTrainVramGb,
  paramsFromName,
  type ResolvedBase,
} from '../../shared/fineTune';
import { useApp } from '../context/AppContext';
import { getApi } from '../lib/ipc';
import { isOttoTunedTag } from './CustomModelsSection';

const CUSTOM = '__custom__';
const OLLAMA_PREFIX = 'ollama:';

interface Props {
  value: string;
  onChange: (repo: string) => void;
  disabled?: boolean;
  /** GPU memory in GB, when known, to warn about models that won't fit. */
  gpuGb?: number;
  compact?: boolean;
}

/**
 * Picks the model to fine-tune: a tested preset, any installed Ollama model
 * (mapped back to its trainable Hugging Face weights), or any Hugging Face repo id.
 */
export const BaseModelPicker: React.FC<Props> = ({ value, onChange, disabled, gpuGb, compact }) => {
  const { ollamaStatus, config } = useApp();
  const api = getApi();
  const activeModel = config?.activeModel || '';
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<ResolvedBase | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [customText, setCustomText] = useState('');

  const installed = ollamaStatus.installedModels
    .map((m) => m.name)
    .filter((n) => !isOttoTunedTag(n) && !/embed/i.test(n))
    .sort((a, b) => (a === activeModel ? -1 : b === activeModel ? 1 : a.localeCompare(b)));
  const isPreset = BASE_MODEL_PRESETS.some((p) => p.id === value);

  // Forget an old check once the value moves on.
  useEffect(() => {
    if (result?.repo && result.repo !== value) setResult(null);
  }, [value, result]);

  const resolve = async (input: string) => {
    setChecking(true);
    setResult(null);
    try {
      const r = await api.finetuneResolveBase(input);
      setResult(r);
      if (r.ok && r.repo) {
        onChange(r.repo);
        setCustomOpen(false);
      }
    } finally {
      setChecking(false);
    }
  };

  const onSelect = (v: string) => {
    if (v === CUSTOM) {
      setCustomOpen(true);
      setCustomText(isPreset ? '' : value);
      return;
    }
    setCustomOpen(false);
    if (v.startsWith(OLLAMA_PREFIX)) void resolve(v.slice(OLLAMA_PREFIX.length));
    else {
      setResult(null);
      onChange(v);
    }
  };

  const paramsB = result?.paramsB ?? paramsFromName(BASE_MODEL_PRESETS.find((p) => p.id === value)?.size || value);
  const vram = result?.vramGb ?? (paramsB ? estimateTrainVramGb(paramsB) : undefined);
  const tooBig = Boolean(vram && gpuGb && vram > gpuGb);
  const preset = BASE_MODEL_PRESETS.find((p) => p.id === value);
  const selectCls = `w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2 ${compact ? 'py-1' : 'py-1.5'} text-zinc-200`;

  return (
    <div className="space-y-1">
      <select aria-label="Base model" value={customOpen ? CUSTOM : value} onChange={(e) => onSelect(e.target.value)} disabled={disabled || checking} className={selectCls}>
        <optgroup label="Tested presets">
          {BASE_MODEL_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </optgroup>
        {!isPreset && value && (
          <optgroup label="Selected">
            <option value={value}>{baseModelLabel(value)}</option>
          </optgroup>
        )}
        {installed.length > 0 && (
          <optgroup label="Your installed models">
            {installed.map((n) => (
              <option key={n} value={OLLAMA_PREFIX + n}>
                {n === activeModel ? `${n} (active)` : n}
              </option>
            ))}
          </optgroup>
        )}
        <option value={CUSTOM}>Any Hugging Face model…</option>
      </select>

      {customOpen && (
        <form
          className="flex gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            if (customText.trim()) void resolve(customText.trim());
          }}
        >
          <input
            aria-label="Hugging Face model id"
            autoFocus
            value={customText}
            onChange={(e) => setCustomText(e.target.value)}
            placeholder="owner/model, e.g. Qwen/Qwen3-8B"
            className="flex-1 bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1 text-zinc-200"
          />
          <button type="submit" disabled={checking || !customText.trim()} className="px-2 rounded-lg border border-emerald-500/40 text-emerald-200 disabled:opacity-40">
            Check
          </button>
        </form>
      )}

      {checking && (
        <div className="flex items-center gap-1 text-[10px] text-cyan-300">
          <Loader2 className="w-3 h-3 animate-spin" /> Finding trainable weights on Hugging Face…
        </div>
      )}
      {result && !result.ok && (
        <div className="flex items-start gap-1 text-[10px] text-rose-300">
          <AlertCircle className="w-3 h-3 mt-px shrink-0" />
          <span>
            {result.error}
            {result.tried && result.tried.length > 1 ? ` (tried ${result.tried.join(', ')})` : ''}
          </span>
        </div>
      )}
      {result?.ok && result.repo && (
        <div className="flex items-center gap-1 text-[10px] text-emerald-300">
          <Check className="w-3 h-3" /> Trains from <code className="text-emerald-200">{result.repo}</code>
        </div>
      )}
      {!checking && (
        <div className={`text-[10px] ${tooBig ? 'text-amber-300' : 'text-zinc-500'}`}>
          {preset && !result ? `${preset.note}. ` : ''}
          {vram ? `Needs about ${vram} GB of GPU memory to train${gpuGb ? ` (you have ${gpuGb.toFixed(1)} GB)` : ''}.` : ''}
          {tooBig ? ' Likely too big: training may run out of memory or be very slow.' : ''}
        </div>
      )}
    </div>
  );
};
