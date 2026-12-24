/**
 * Raw errors ("Ollama stopped responding (no data for 180s)") in plain words, with the fixes the app
 * can do for the user in one click. Used by chat, the Code bubble and the CLI.
 */

export type ErrorFix = 'retry' | 'free_and_retry' | 'start_ollama' | 'smaller_model' | 'pull_model' | 'pick_model' | 'new_chat';

export interface ErrorHelp {
  kind: 'stalled' | 'offline' | 'missing_model' | 'out_of_memory' | 'no_tools' | 'cancelled' | 'context_full' | 'unknown';
  title: string;
  detail: string;
  fixes: ErrorFix[];
  /** The model the error names, when it names one (for pull_model). */
  model?: string;
}

export const FIX_LABELS: Record<ErrorFix, string> = {
  retry: 'Try again',
  free_and_retry: 'Free the model and try again',
  start_ollama: 'Start Ollama',
  smaller_model: 'Switch to a smaller model',
  pull_model: 'Download the model',
  pick_model: 'Choose another model',
  new_chat: 'Start a new chat',
};

/** The message of an error, without what Electron puts in front of it. */
export function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^Error:\s*/i, '').trim();
}

export function explainError(raw: string): ErrorHelp {
  const msg = errorText(raw);
  const low = msg.toLowerCase();
  const model = /model ["'`]?([\w.:/-]+)["'`]? not found/i.exec(msg)?.[1];

  if (/cancelled by user|aborted|stopped by user/.test(low)) {
    return { kind: 'cancelled', title: 'Stopped', detail: 'The turn was stopped before it finished.', fixes: ['retry'] };
  }
  if (/stopped responding|no data for|timed? ?out/.test(low)) {
    return {
      kind: 'stalled',
      title: 'Ollama stopped answering',
      detail:
        'The model got stuck mid-reply. On a local GPU this usually means it ran short of graphics memory, often in a long chat. Freeing the model and trying again usually works; a smaller model or a new chat helps if it keeps happening.',
      fixes: ['free_and_retry', 'smaller_model', 'new_chat'],
    };
  }
  if (/econnrefused|ollama (is )?offline|connect(ion)? refused|fetch failed|could not reach ollama|socket hang up|enotfound/.test(low)) {
    return {
      kind: 'offline',
      title: "Ollama isn't running",
      detail: 'Otto runs its models through Ollama, and Ollama is not answering. Start it, then try again.',
      fixes: ['start_ollama', 'retry'],
    };
  }
  if (/not found, try pulling|model .* not found|pull the model|no such model/.test(low)) {
    return {
      kind: 'missing_model',
      title: "That model isn't installed",
      detail: `${model ? `"${model}"` : 'The selected model'} is not downloaded in Ollama yet. Download it, or pick a model you already have.`,
      fixes: model ? ['pull_model', 'pick_model'] : ['pick_model'],
      model,
    };
  }
  if (/out of memory|cuda error|requires more system memory|insufficient memory|cudamalloc|vram|unable to allocate/.test(low)) {
    return {
      kind: 'out_of_memory',
      title: "The model doesn't fit in memory",
      detail: 'Your graphics card or RAM ran out of room for this model. A smaller model, or freeing the current one, fixes it.',
      fixes: ['smaller_model', 'free_and_retry'],
    };
  }
  if (/does not support tools/.test(low)) {
    return {
      kind: 'no_tools',
      title: "This model can't use Otto's tools",
      detail: 'It can chat, but it cannot edit files or run commands. Pick a model that supports tools for building and coding.',
      fixes: ['pick_model', 'retry'],
    };
  }
  if (/context (length|window)|too many tokens|exceeds? (the )?(context|maximum)/.test(low)) {
    return {
      kind: 'context_full',
      title: 'The chat is too long for the model',
      detail: 'This conversation no longer fits in what the model can read at once. Start a new chat, or try again (Otto shortens older messages).',
      fixes: ['new_chat', 'retry'],
    };
  }
  return { kind: 'unknown', title: 'Something went wrong', detail: msg || 'The turn failed with no error message.', fixes: ['retry'] };
}

/** The installed model to switch to for "smaller model": the largest one that is still smaller. */
export function pickSmallerModel(current: string, installed: { name: string; size: number }[]): string | undefined {
  const usable = installed.filter((m) => !/embed/i.test(m.name));
  const cur = usable.find((m) => m.name === current);
  const smaller = usable.filter((m) => m.name !== current && (!cur || m.size < cur.size * 0.85)).sort((a, b) => b.size - a.size);
  return smaller[0]?.name;
}

/** One line for logs and the CLI: "Ollama stopped answering: The model got stuck…". */
export function errorLine(raw: string): string {
  const h = explainError(raw);
  return h.kind === 'unknown' ? h.detail : `${h.title}. ${h.detail}`;
}
