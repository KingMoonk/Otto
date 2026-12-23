import type { AgentConfig } from './types';

/**
 * Who can keep you company in Otto: the brushed-metal spider, or one of fifteen animals.
 * Kept apart from the animals themselves so settings, slash commands and the main process can
 * talk about them without loading the whole engine.
 */
export interface MascotDef {
  id: string;
  name: string;
  /** What it is, in one word. */
  kind: string;
  accent: string;
  /** What it is known for. */
  habit: string;
}

export const OTTO_MASCOT: MascotDef = {
  id: 'otto',
  name: 'Otto',
  kind: 'robot spider',
  accent: '#22d3ee',
  habit: 'Swings on webs, fires a laser and flies a jetpack',
};

export const ANIMALS: readonly MascotDef[] = [
  { id: 'lizard', name: 'Ziggy', kind: 'lizard', accent: '#86d072', habit: 'Reads along and does push-ups' },
  { id: 'owl', name: 'Pip', kind: 'owl', accent: '#ee8d6b', habit: 'Bobs its head, glides, and can look over its own back' },
  { id: 'wolf', name: 'Fenn', kind: 'wolf', accent: '#a3b9e6', habit: 'Howls, digs, and paces while you wait' },
  { id: 'fox', name: 'Ember', kind: 'fox', accent: '#f8a04e', habit: 'Listens, then dives nose first' },
  { id: 'cat', name: 'Hex', kind: 'cat', accent: '#b8a2f5', habit: 'Stalks your cursor, then turns into a loaf' },
  { id: 'trex', name: 'Rexford', kind: 'T. rex', accent: '#b9d957', habit: 'Roars, stomps, and cannot quite reach' },
  { id: 'dragon', name: 'Cinder', kind: 'dragon', accent: '#86a4ff', habit: 'Breathes fire and blows smoke rings' },
  { id: 'snake', name: 'Noodle', kind: 'snake', accent: '#ecc95f', habit: 'Sways to music only it hears, sleeps in a coil' },
  { id: 'spider', name: 'Webster', kind: 'jumping spider', accent: '#f4697a', habit: 'Waves, and gets around on a silk thread' },
  { id: 'frog', name: 'Bog', kind: 'frog', accent: '#56d8a8', habit: 'Catches messages with its tongue' },
  { id: 'octopus', name: 'Inky', kind: 'octopus', accent: '#e08ad6', habit: 'Changes colour, juggles and squirts ink' },
  { id: 'axolotl', name: 'Lottie', kind: 'axolotl', accent: '#fba3ba', habit: 'Floats and blows bubbles' },
  { id: 'penguin', name: 'Waddles', kind: 'penguin', accent: '#7accf2', habit: 'Waddles and slides on its belly' },
  { id: 'panda', name: 'Bao', kind: 'panda', accent: '#dfe3ea', habit: 'Munches and tumbles' },
  { id: 'bunny', name: 'Clover', kind: 'bunny', accent: '#f6d3a8', habit: 'Binkies when it is happy' },
];

export const MASCOTS: readonly MascotDef[] = [OTTO_MASCOT, ...ANIMALS];

/** The animal with this id, or null for Otto's own spider and for anything unknown. */
export function animalOf(id: string | null | undefined): MascotDef | null {
  return ANIMALS.find((a) => a.id === id) ?? null;
}

/** Finds a companion by what people would type: "fox", "Ember", "t-rex", "otto". */
export function findMascot(text: string): MascotDef | null {
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
  const t = plain(text);
  if (!t) return null;
  return MASCOTS.find((m) => [m.id, m.name, m.kind].some((s) => plain(s) === t)) ?? null;
}

/**
 * Picks a companion and shows it. An animal brings its own colours; back to Otto, those colours
 * make way for the default ones. A theme chosen afterwards stays, whoever is around.
 */
export function pickMascot(c: AgentConfig, id: string): AgentConfig {
  const animal = animalOf(id);
  return {
    ...c,
    mascot: animal?.id ?? 'otto',
    spiderEnabled: true,
    theme: animal ? 'companion' : c.theme === 'companion' ? 'cyberpunk' : c.theme,
  };
}
