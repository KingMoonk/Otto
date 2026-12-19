/**
 * Where on screen is the character just before the caret? Used for visual effects only (Otto's
 * static zap on a freshly typed letter). Reads layout; never changes the input's text, caret or focus.
 */

export interface TypedGlyph {
  x: number;
  y: number;
  w: number;
  h: number;
  ch: string;
  font: string;
  color: string;
  bg: string;
}

const MIRROR_PROPS = [
  'boxSizing',
  'width',
  'height',
  'overflowX',
  'overflowY',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'borderStyle',
  'fontStyle',
  'fontVariant',
  'fontWeight',
  'fontStretch',
  'fontSize',
  'lineHeight',
  'fontFamily',
  'textAlign',
  'textTransform',
  'textIndent',
  'letterSpacing',
  'wordSpacing',
  'tabSize',
  'wordBreak',
] as const;

/** First non-transparent background colour up the tree. */
export function effectiveBackground(el: Element | null): string {
  let node: Element | null = el;
  while (node) {
    const bg = getComputedStyle(node).backgroundColor;
    if (bg && bg !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(bg)) return bg;
    node = node.parentElement;
  }
  return '#0b0f18';
}

/** The character before the caret in a textarea / text input (mirror-div measurement). */
export function textFieldGlyph(el: HTMLTextAreaElement | HTMLInputElement): TypedGlyph | null {
  const idx = (el.selectionStart ?? 0) - 1;
  if (idx < 0 || el.selectionStart !== el.selectionEnd) return null;
  const ch = el.value.charAt(idx);
  if (!ch || /\s/.test(ch)) return null;
  const cs = getComputedStyle(el);
  const div = document.createElement('div');
  const ds = div.style as unknown as Record<string, string>;
  const src = cs as unknown as Record<string, string>;
  for (const prop of MIRROR_PROPS) ds[prop] = src[prop];
  div.style.position = 'absolute';
  div.style.visibility = 'hidden';
  div.style.pointerEvents = 'none';
  div.style.top = '0';
  div.style.left = '-9999px';
  div.style.borderColor = 'transparent';
  div.style.whiteSpace = el.tagName === 'INPUT' ? 'pre' : 'pre-wrap';
  div.style.overflowWrap = 'break-word';
  div.textContent = el.value.slice(0, idx);
  const span = document.createElement('span');
  span.textContent = ch;
  div.appendChild(span);
  document.body.appendChild(div);
  const r = el.getBoundingClientRect();
  const x = r.left + (parseFloat(cs.borderLeftWidth) || 0) + span.offsetLeft - el.scrollLeft;
  const y = r.top + (parseFloat(cs.borderTopWidth) || 0) + span.offsetTop - el.scrollTop;
  const w = span.offsetWidth;
  const h = span.offsetHeight;
  div.remove();
  // Off the visible part of the field (scrolled away): nothing to zap.
  if (y + h < r.top || y > r.bottom || x + w < r.left || x > r.right || w <= 0) return null;
  return { x, y, w, h, ch, font: cs.font, color: cs.color, bg: effectiveBackground(el) };
}

/** The character before the caret in a contenteditable (e.g. the code editor). */
export function editableGlyph(): TypedGlyph | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null;
  const node = sel.focusNode;
  const off = sel.focusOffset;
  if (!node || node.nodeType !== Node.TEXT_NODE || off <= 0) return null;
  const text = (node as Text).data;
  const ch = text.charAt(off - 1);
  if (!ch || /\s/.test(ch)) return null;
  const range = document.createRange();
  range.setStart(node, off - 1);
  range.setEnd(node, off);
  const rect = range.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const parent = node.parentElement;
  if (!parent) return null;
  const cs = getComputedStyle(parent);
  return { x: rect.left, y: rect.top, w: rect.width, h: rect.height, ch, font: cs.font, color: cs.color, bg: effectiveBackground(parent) };
}
