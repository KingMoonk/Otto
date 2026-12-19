import { describe, expect, it } from 'vitest';
import {
  BAY_H,
  layoutMaintenance,
  nextRepairTask,
  panelLiftFrac,
  stepPanel,
  weldSeamColor,
  type RepairKind,
} from '../src/lib/spiderMaintenance';

const box = { left: 100, top: 600, right: 800, bottom: 690 };

describe('maintenance layout', () => {
  it('puts small plates inside the box width, clear of the left critter, with something broken', () => {
    const { bays, panels } = layoutMaintenance(box, 3);
    expect(bays.length).toBeGreaterThanOrEqual(2);
    expect(panels.length).toBe(bays.length);
    expect(bays.some((b) => b.parts.some((p) => p.broken))).toBe(true);
    for (const b of bays) {
      expect(b.dx).toBeGreaterThanOrEqual(50);
      expect(box.left + b.dx + b.w).toBeLessThanOrEqual(box.right);
      expect(b.w).toBeLessThanOrEqual(20);
      expect(BAY_H).toBeLessThanOrEqual(14);
      expect(b.parts.length).toBe(1);
      for (const p of b.parts) {
        expect(p.dx).toBeGreaterThan(0);
        expect(p.dx).toBeLessThan(b.w);
        expect(p.dy).toBeLessThan(BAY_H);
      }
    }
  });

  it('a narrow box still gets a couple of plates', () => {
    expect(layoutMaintenance({ left: 0, top: 0, right: 200, bottom: 60 }, 1).bays.length).toBe(2);
  });

  it('plates come off in place: they rest right beside their hole', () => {
    const { panels, bays } = layoutMaintenance(box, 11);
    for (let i = 0; i < panels.length; i++) {
      expect(Math.abs(panels[i].restDX)).toBeLessThanOrEqual(bays[i].w + 4);
      expect(Math.abs(panels[i].restDY)).toBeLessThanOrEqual(12);
    }
  });
});

describe('cover panels', () => {
  it('unscrews every rivet in turn, lifts off, then goes back on and re-rivets', () => {
    const { panels } = layoutMaintenance(box, 5);
    const panel = panels[0];
    const events: string[] = [];
    for (let i = 0; i < 600 && panel.state !== 'off'; i++) {
      const ev = stepPanel(panel, true, true, 1 / 60);
      if (ev !== 'none') events.push(ev);
    }
    expect(panel.state).toBe('off');
    expect(events.filter((e) => e === 'rivetOut').length).toBe(panel.rivets.length);
    expect(events[events.length - 1]).toBe('lifted');
    expect(panel.rivets.every((r) => r.state === 'out')).toBe(true);
    expect(panelLiftFrac(panel)).toBe(1);

    events.length = 0;
    for (let i = 0; i < 600 && panel.state !== 'on'; i++) {
      const ev = stepPanel(panel, false, true, 1 / 60);
      if (ev !== 'none') events.push(ev);
    }
    expect(panel.state).toBe('on');
    expect(events.filter((e) => e === 'rivetIn').length).toBe(panel.rivets.length);
    expect(events[events.length - 1]).toBe('closed');
    expect(panel.rivets.every((r) => r.state === 'in')).toBe(true);
    expect(panelLiftFrac(panel)).toBe(0);
  });

  it('waits for Otto before unscrewing', () => {
    const { panels } = layoutMaintenance(box, 5);
    for (let i = 0; i < 120; i++) stepPanel(panels[0], true, false, 1 / 60);
    expect(panels[0].state).toBe('on');
  });

  it('an interrupted opening screws the removed rivets back', () => {
    const { panels } = layoutMaintenance(box, 5);
    const panel = panels[0];
    for (let i = 0; i < 30; i++) stepPanel(panel, true, true, 1 / 60);
    expect(panel.rivets[0].state).toBe('out');
    for (let i = 0; i < 300 && panel.state !== 'on'; i++) stepPanel(panel, false, true, 1 / 60);
    expect(panel.rivets.every((r) => r.state === 'in')).toBe(true);
  });
});

describe('repair tasks', () => {
  it('never repeats a kind back to back and varies the length', () => {
    const layout = layoutMaintenance(box, 9);
    let s = 12345;
    const rng = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
    let prev: RepairKind | null = null;
    const lengths = new Set<number>();
    for (let i = 0; i < 40; i++) {
      const t = nextRepairTask(layout, prev, rng, 20_000);
      expect(t.kind).not.toBe(prev);
      expect(t.bay).toBeLessThan(layout.bays.length);
      lengths.add(Math.round(t.seconds * 10));
      prev = t.kind;
    }
    expect(lengths.size).toBeGreaterThan(4);
  });

  it('breaks something when everything is fixed', () => {
    const layout = layoutMaintenance(box, 9);
    for (const b of layout.bays) for (const p of b.parts) p.broken = false;
    nextRepairTask(layout, null, () => 0.3, 0);
    expect(layout.bays.some((b) => b.parts.some((p) => p.broken))).toBe(true);
  });

  it('only works bays whose plate is open, and rests when every plate is closed', () => {
    const layout = layoutMaintenance(box, 9);
    let s = 777;
    const rng = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
    const open = (bi: number) => bi === 1;
    let prev: RepairKind | null = null;
    for (let i = 0; i < 30; i++) {
      const t = nextRepairTask(layout, prev, rng, 0, open);
      expect(t.bay).toBe(1);
      prev = t.kind;
    }
    // Only bay 1 may have been broken by the picker.
    layout.bays.forEach((b, bi) => {
      if (bi !== 1) expect(b.parts[0].broken).toBe(layoutMaintenance(box, 9).bays[bi].parts[0].broken);
    });
    const rest = nextRepairTask(layout, null, rng, 0, () => false);
    expect(rest.kind).toBe('inspect');
    expect(nextRepairTask(layout, 'inspect', rng, 20_000, () => false).kind).toBe('desk');
  });

  it('weld seams cool from white to steel', () => {
    expect(weldSeamColor(0)).toBe('#FFF6D8');
    expect(weldSeamColor(10)).toBe('#8A96A8');
  });
});
