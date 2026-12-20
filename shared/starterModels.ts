/** Starter models offered on first run, smallest first. sizeGB is the download / VRAM footprint. */
export interface StarterModel {
  tag: string;
  title: string;
  sizeGB: number;
  desc: string;
}

export const STARTER_MODELS: StarterModel[] = [
  {
    tag: 'qwen3.5:4b',
    title: 'Qwen 3.5 4B',
    sizeGB: 3.3,
    desc: 'Fast, sees images, uses tools well. Good for quick questions and small projects.',
  },
  {
    tag: 'ministral-3:8b',
    title: 'Ministral 3 8B',
    sizeGB: 6.0,
    desc: 'Stronger at coding and longer tasks. Needs about 8 GB of graphics memory.',
  },
];

/**
 * The biggest starter model that fits in graphics memory with ~1.5 GB left for the context.
 * Without a dedicated GPU, Ollama runs on the CPU, where anything bigger than the small one is
 * painfully slow.
 */
export function recommendStarterModel(vramMB: number): StarterModel {
  const vramGB = vramMB / 1024;
  const fits = STARTER_MODELS.filter((m) => m.sizeGB + 1.5 <= vramGB);
  return fits[fits.length - 1] ?? STARTER_MODELS[0];
}

/** A short first task that shows what Otto does: writes files, checks them, opens the result. */
export const SAMPLE_TASK_PROMPT =
  'Make a small to-do list web page in this folder: index.html, style.css and app.js. ' +
  'Tasks can be added, ticked off and deleted, and they are saved in localStorage. Open it in the browser when it works.';

/** Models that can chat (embedding models can't). */
export function isChatModel(name: string): boolean {
  return !/embed|bge-|minilm|nomic/i.test(name);
}
