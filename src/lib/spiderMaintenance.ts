/**
 * Maintenance mode: while the model works, Otto opens up the active input box. Small riveted plates
 * along the box's top edge come off one at a time (in place: hung on a short thread or set down
 * beside the hole), showing a tiny mechanism each: a gear, a piston, a wiring loom, a bracket, some
 * of them broken. Otto fixes them by hand with its tools; when the turn ends the plates go back on
 * and get re-riveted.
 *
 * Pure data + logic (no DOM, no canvas). The spider overlay steps and draws it. Nothing real is
 * touched: the box stays fully usable underneath (everything is drawn with pointer-events none).
 */

import { seeded01, type Rng } from './spiderAntics';

/** Plate (and hole) size: thumbnail-sized. */
export const BAY_H = 11;
export const PLATE_W = 16;
export const RIVET_UNSCREW_S = 0.42;
export const RIVET_SCREW_S = 0.36;
export const PANEL_LIFT_S = 0.45;

export interface BoxRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type PartKind = 'gear' | 'engine' | 'loom' | 'fixture';

export interface MachinePart {
  kind: PartKind;
  /** Centre, relative to the bay's top-left. */
  dx: number;
  dy: number;
  size: number;
  /** Broken parts get probed or welded; a fixed part can break again later. */
  broken: boolean;
  /** 0..1 weld seam progress (1 = fixed). */
  weld: number;
  /** Seconds since the seam was last welded (drives the cooling colour). */
  weldAge: number;
  seed: number;
  /** Rotation / pump phase. */
  phase: number;
  /** Gear spin direction and speed (rad/s). */
  spin: number;
}

export interface Bay {
  /** Left edge, relative to the box's left edge. */
  dx: number;
  w: number;
  parts: MachinePart[];
}

export type RivetState = 'in' | 'out' | 'turning';

export interface Rivet {
  /** Relative to the panel's top-left. */
  dx: number;
  dy: number;
  state: RivetState;
  /** Screw angle (rad) for the turning animation. */
  turn: number;
}

export type PanelState = 'on' | 'unriveting' | 'lifting' | 'off' | 'returning' | 'riveting';

export interface CoverPanel {
  bay: number;
  state: PanelState;
  /** Seconds in the current state. */
  t: number;
  rivets: Rivet[];
  /** Which rivet Otto is working on. */
  rivetIdx: number;
  /** Where the panel rests while off: hung on a web (true) or leaned against the box (false). */
  hung: boolean;
  /** Offset of the resting spot from the bay (px) and resting tilt. */
  restDX: number;
  restDY: number;
  restRot: number;
  /** Seconds since the plate was blown off (undefined = it came off the normal way). */
  pop?: number;
  /** Spin direction of a blown plate. */
  popSpin?: number;
}

export interface MaintenanceLayout {
  bays: Bay[];
  panels: CoverPanel[];
}

const PART_KINDS: PartKind[] = ['gear', 'loom', 'engine', 'fixture', 'gear', 'loom'];

function makePart(seed: number): MachinePart {
  const kind = PART_KINDS[Math.floor(seeded01(seed, 1) * PART_KINDS.length)];
  return {
    kind,
    dx: PLATE_W / 2,
    dy: BAY_H / 2,
    size: kind === 'gear' ? 4 + seeded01(seed, 2) * 0.8 : kind === 'engine' ? 5.5 : kind === 'loom' ? 5.5 : 4,
    broken: seeded01(seed, 3) < 0.6,
    weld: 0,
    weldAge: 99,
    seed: Math.floor(seeded01(seed, 4) * 1e6),
    phase: seeded01(seed, 5) * Math.PI * 2,
    spin: (seeded01(seed, 6) < 0.5 ? -1 : 1) * (1.2 + seeded01(seed, 7) * 1.6),
  };
}

/**
 * Small riveted plates in an empty margin of the box (by default its top edge, skipping the far left
 * where the box's own critter sits). Each covers a little hole with one mechanism in it.
 */
export function layoutMaintenance(box: BoxRect, seed: number, lane?: { from: number; to: number }): MaintenanceLayout {
  const width = box.right - box.left;
  // The lane (offsets from the box's left edge) is the stretch of empty margin the plates go in.
  const from = lane ? lane.from : 64;
  const to = lane ? lane.to : width - 26;
  const usable = Math.max(PLATE_W * 2 + 8, to - from);
  const count = Math.max(2, Math.min(8, Math.floor(usable / 85)));
  const slot = usable / count;
  const bays: Bay[] = [];
  const panels: CoverPanel[] = [];
  for (let i = 0; i < count; i++) {
    const w = PLATE_W;
    // A little jitter so the plates don't sit on a perfect grid.
    const dx = from + slot * i + (slot - w) / 2 + (seeded01(seed, 10 + i) - 0.5) * Math.max(0, slot - w - 8) * 0.5;
    const part = makePart(seed * 7 + i * 13);
    bays.push({ dx, w, parts: [part] });
    const rivets: Rivet[] = [
      { dx: 2.2, dy: 2.2, state: 'in', turn: 0 },
      { dx: w - 2.2, dy: 2.2, state: 'in', turn: 0 },
      { dx: w - 2.2, dy: BAY_H - 2.2, state: 'in', turn: 0 },
      { dx: 2.2, dy: BAY_H - 2.2, state: 'in', turn: 0 },
    ];
    const hung = seeded01(seed, 90 + i) < 0.45;
    const side = seeded01(seed, 92 + i) < 0.5 ? -1 : 1;
    panels.push({
      bay: i,
      state: 'on',
      t: 0,
      rivets,
      rivetIdx: 0,
      hung,
      // Off in place: hung on a short thread just beside the hole, or set down leaning next to it.
      restDX: side * (w + 3),
      restDY: hung ? -9 : 2,
      restRot: hung ? (seeded01(seed, 97 + i) - 0.5) * 0.25 : side * (0.25 + seeded01(seed, 99 + i) * 0.2),
    });
  }
  // Always something to fix.
  if (!bays.some((b) => b.parts[0].broken)) bays[Math.floor(seeded01(seed, 120) * bays.length)].parts[0].broken = true;
  return { bays, panels };
}

export type PanelEvent = 'none' | 'rivetOut' | 'rivetIn' | 'lifted' | 'closed';

/**
 * Advance one panel. `opening` = true walks it on -> unriveting -> lifting -> off; false walks it
 * back off -> returning -> riveting -> on. Only advances while `worked` (Otto is at this bay), except
 * the lift/return flight which finishes on its own.
 */
export function stepPanel(panel: CoverPanel, opening: boolean, worked: boolean, dt: number): PanelEvent {
  panel.t += dt;
  let ev: PanelEvent = 'none';
  if (opening) {
    if (panel.state === 'returning' || panel.state === 'riveting') {
      panel.state = 'on';
      panel.t = 0;
      panel.rivetIdx = 0;
    }
    if (panel.state === 'on' && worked) {
      panel.state = 'unriveting';
      panel.t = 0;
    }
    if (panel.state === 'unriveting' && worked) {
      const r = panel.rivets[panel.rivetIdx];
      if (r) {
        r.state = 'turning';
        r.turn -= dt * 22;
        if (panel.t >= RIVET_UNSCREW_S) {
          r.state = 'out';
          panel.rivetIdx++;
          panel.t = 0;
          ev = 'rivetOut';
        }
      }
      if (panel.rivetIdx >= panel.rivets.length) {
        panel.state = 'lifting';
        panel.t = 0;
      }
    } else if (panel.state === 'lifting' && panel.t >= PANEL_LIFT_S) {
      panel.state = 'off';
      panel.t = 0;
      ev = 'lifted';
    }
  } else {
    if (panel.state === 'unriveting') {
      // Interrupted while unscrewing: put the screws back in.
      panel.state = 'riveting';
      panel.t = 0;
      panel.rivetIdx = panel.rivets.findIndex((r) => r.state !== 'in');
      if (panel.rivetIdx < 0) panel.rivetIdx = panel.rivets.length;
    }
    if ((panel.state === 'off' || panel.state === 'lifting') && worked) {
      panel.state = 'returning';
      panel.t = 0;
    }
    if (panel.state === 'returning' && panel.t >= PANEL_LIFT_S) {
      panel.state = 'riveting';
      panel.t = 0;
      panel.rivetIdx = 0;
    } else if (panel.state === 'riveting' && worked) {
      while (panel.rivetIdx < panel.rivets.length && panel.rivets[panel.rivetIdx].state === 'in') panel.rivetIdx++;
      const r = panel.rivets[panel.rivetIdx];
      if (r) {
        r.state = 'turning';
        r.turn += dt * 22;
        if (panel.t >= RIVET_SCREW_S) {
          r.state = 'in';
          panel.rivetIdx++;
          panel.t = 0;
          ev = 'rivetIn';
        }
      } else {
        panel.state = 'on';
        panel.t = 0;
        ev = 'closed';
      }
    }
  }
  return ev;
}

/** 0..1 how far a panel is from its bay (0 = in place, 1 = at its resting spot). */
export function panelLiftFrac(panel: CoverPanel): number {
  const k = Math.min(1, panel.t / PANEL_LIFT_S);
  const e = k * k * (3 - 2 * k);
  switch (panel.state) {
    case 'lifting':
      return e;
    case 'off':
      return 1;
    case 'returning':
      return 1 - e;
    default:
      return 0;
  }
}

export type RepairKind = 'probe' | 'weld' | 'tighten' | 'bend' | 'inspect' | 'desk';

export interface RepairTask {
  kind: RepairKind;
  bay: number;
  part: number;
  seconds: number;
}

/**
 * Next repair job: weld or probe broken parts first, sprinkle in tightening, inspecting and desk
 * scenes, never the same kind twice in a row, and with varied lengths so the loop doesn't read as
 * a loop. If nothing is broken, something breaks (a gear cracks, a wire comes loose).
 */
export function nextRepairTask(
  layout: MaintenanceLayout,
  prev: RepairKind | null,
  rng: Rng,
  sinceDeskMs: number,
  /** Only bays this allows are worked (e.g. the ones whose plate is off). Default: all. */
  eligible?: (bay: number) => boolean
): RepairTask {
  const open: number[] = [];
  for (let bi = 0; bi < layout.bays.length; bi++) if (!eligible || eligible(bi)) open.push(bi);
  if (open.length === 0) {
    // Every plate is closed: take a breather (a desk scene if it's been a while, else a look around).
    const kind: RepairKind = sinceDeskMs > 14_000 && prev !== 'desk' ? 'desk' : 'inspect';
    return { kind, bay: Math.floor(rng() * layout.bays.length), part: 0, seconds: kind === 'desk' ? 6 : 1.4 + rng() * 1.2 };
  }
  const broken: [number, number][] = [];
  for (const bi of open) layout.bays[bi].parts.forEach((p, pi) => p.broken && broken.push([bi, pi]));
  if (broken.length === 0) {
    const bi = open[Math.floor(rng() * open.length)];
    const bay = layout.bays[bi];
    const pi = Math.floor(rng() * bay.parts.length);
    if (bay.parts[pi]) {
      bay.parts[pi].broken = true;
      bay.parts[pi].weld = 0;
      broken.push([bi, pi]);
    }
  }
  const options: [RepairKind, number][] = [
    ['weld', 0.3],
    ['probe', 0.2],
    ['bend', 0.16],
    ['tighten', 0.16],
    ['inspect', 0.1],
  ];
  if (sinceDeskMs > 14_000) options.push(['desk', 0.16]);
  const pool = options.filter(([k]) => k !== prev);
  let total = 0;
  for (const [, w] of pool) total += w;
  let r = rng() * total;
  let kind: RepairKind = pool[0][0];
  for (const [k, w] of pool) {
    r -= w;
    if (r <= 0) {
      kind = k;
      break;
    }
  }
  let target: [number, number];
  if ((kind === 'weld' || kind === 'probe' || kind === 'bend' || kind === 'tighten') && broken.length > 0) {
    // Welds go to mechanical parts, probes and pliers to wiring, the wrench to brackets and gears.
    const want = (pk: PartKind) =>
      kind === 'weld'
        ? pk === 'gear' || pk === 'engine' || pk === 'fixture'
        : kind === 'tighten'
          ? pk === 'fixture' || pk === 'gear'
          : pk === 'loom';
    const fit = broken.filter(([bi, pi]) => want(layout.bays[bi].parts[pi].kind));
    const from = fit.length > 0 ? fit : broken;
    target = from[Math.floor(rng() * from.length)];
  } else {
    const bi = open[Math.floor(rng() * open.length)];
    target = [bi, Math.floor(rng() * Math.max(1, layout.bays[bi].parts.length))];
  }
  const base = kind === 'weld' ? 3.4 : kind === 'probe' ? 2.4 : kind === 'desk' ? 6 : kind === 'bend' ? 2.2 : kind === 'tighten' ? 2 : 1.6;
  return { kind, bay: target[0], part: target[1], seconds: base * (0.75 + rng() * 0.6) };
}

/** Colour of a fresh weld seam as it cools (white-hot -> orange -> dull red -> steel). */
export function weldSeamColor(age: number): string {
  if (age < 0.25) return '#FFF6D8';
  if (age < 0.8) return '#FFB347';
  if (age < 1.6) return '#E2562B';
  if (age < 2.6) return '#7A3A2A';
  return '#8A96A8';
}
