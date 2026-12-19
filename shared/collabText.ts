/**
 * Text helpers shared by the collab engine (main process) and the renderer.
 * Pure functions only: no Node or DOM APIs.
 */

/** Virtual Yjs document id for the room's shared Otto prompt (never a file on disk). */
export const SHARED_PROMPT_DOC = '__otto_shared_prompt__';

/** One contiguous replacement: base.slice(0, from) + insert + base.slice(to). */
export interface TextDelta {
  from: number;
  to: number;
  insert: string;
}

/**
 * Smallest single-range edit turning `base` into `next` (common prefix/suffix trim). Typing, pasting
 * and deleting all produce one range, so an edit to an 8MB file sends a few bytes instead of 8MB.
 */
export function computeTextDelta(base: string, next: string): TextDelta {
  const max = Math.min(base.length, next.length);
  let start = 0;
  while (start < max && base.charCodeAt(start) === next.charCodeAt(start)) start++;
  let endBase = base.length;
  let endNext = next.length;
  while (endBase > start && endNext > start && base.charCodeAt(endBase - 1) === next.charCodeAt(endNext - 1)) {
    endBase--;
    endNext--;
  }
  return { from: start, to: endBase, insert: next.slice(start, endNext) };
}

/** Applies a delta (possibly from the network); returns null if it doesn't fit `base`. */
export function applyTextDelta(base: string, delta: unknown): string | null {
  if (!delta || typeof delta !== 'object') return null;
  const d = delta as Partial<TextDelta>;
  if (typeof d.insert !== 'string' || !Number.isInteger(d.from) || !Number.isInteger(d.to)) return null;
  const from = d.from as number;
  const to = d.to as number;
  if (from < 0 || to < from || to > base.length) return null;
  return base.slice(0, from) + d.insert + base.slice(to);
}

/** Finds `needle` exactly once in `hay`; -1 when missing or ambiguous. */
function uniqueIndexOf(hay: string, needle: string): number {
  if (!needle) return -1;
  const i = hay.indexOf(needle);
  if (i < 0) return -1;
  return hay.indexOf(needle, i + 1) >= 0 ? -1 : i;
}

/**
 * Moves a delta computed against `base` onto `current` (= base plus other people's edits), by
 * locating the replaced region via its surrounding text. Returns null when the region can't be
 * found unambiguously (others edited inside it): the caller treats that as a conflict.
 */
export function rebaseDelta(base: string, current: string, d: TextDelta): TextDelta | null {
  if (base === current) return d;
  const regionOld = base.slice(d.from, d.to);
  for (const ctx of [400, 120, 40, 12]) {
    const before = base.slice(Math.max(0, d.from - ctx), d.from);
    const after = base.slice(d.to, d.to + ctx);
    const variants: [string, number][] = [
      [before + regionOld + after, before.length],
      [before + regionOld, before.length],
      [regionOld + after, 0],
    ];
    for (const [anchor, lead] of variants) {
      if (!anchor) continue;
      // Anchors that are only context with no region (pure insert) still need both sides.
      if (!regionOld && (anchor === before || anchor === after)) continue;
      const at = uniqueIndexOf(current, anchor);
      if (at >= 0) {
        const from = at + lead;
        return { from, to: from + regionOld.length, insert: d.insert };
      }
    }
  }
  // Start/end of file insertions have no context on one side.
  if (d.from === 0 && d.to === 0) return { from: 0, to: 0, insert: d.insert };
  if (d.from === base.length && d.to === base.length) {
    return { from: current.length, to: current.length, insert: d.insert };
  }
  return null;
}

/** FNV-1a 32-bit hash: lets peers confirm "the saved text equals mine" without resending it. */
export function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(16)}:${text.length}`;
}
