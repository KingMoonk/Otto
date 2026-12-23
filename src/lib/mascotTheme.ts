import { animalOf } from '../../shared/mascots';

const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const mix = (a: string, b: string, t: number) => {
  const [p, q] = [rgb(a), rgb(b)];
  return `#${p.map((v, i) => Math.round(v + (q[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
};
const clear = (hex: string, alpha: number) => `rgba(${rgb(hex).join(', ')}, ${alpha})`;

/** How strongly each surface picks up the animal's colour. */
const SURFACES: [name: string, base: string, amount: number][] = [
  ['--sa-bg', '#08090c', 0.025],
  ['--sa-panel', '#0d0e12', 0.035],
  ['--sa-surface', '#14151a', 0.05],
  ['--sa-surface-2', '#1b1c23', 0.07],
];

/** The colours an animal brings along, as theme variables. Null for Otto's own spider. */
export function mascotColours(id: string | null | undefined): Record<string, string> | null {
  const animal = animalOf(id);
  if (!animal) return null;
  const { accent } = animal;
  return {
    ...Object.fromEntries(SURFACES.map(([name, base, amount]) => [name, mix(base, accent, amount)])),
    '--sa-border': clear(accent, 0.15),
    '--sa-border-strong': clear(accent, 0.4),
    '--sa-text': mix('#f4f5f7', accent, 0.05),
    '--sa-text-muted': mix('#a0a4ae', accent, 0.14),
    '--sa-accent': accent,
    '--sa-accent-soft': clear(accent, 0.14),
    '--sa-accent-2': mix(accent, '#ffffff', 0.3),
    '--sa-magma': '#f59e0b',
    '--sa-glow': clear(accent, 0.18),
  };
}

export const MASCOT_VARIABLES: readonly string[] = Object.keys(mascotColours('fox')!);
