import { Marked, type Tokens } from 'marked';

/**
 * Safe Markdown rendering for untrusted model / tool / web output inside the Electron renderer.
 *
 * Instead of regex-stripping dangerous markup out of the final HTML (which is bypassable with
 * `<img/onerror=…>`, unclosed `<iframe src=…>`, entity-encoded `javascript:` URLs, etc. and which also
 * mangled legitimate code samples containing `onclick=`), we control what marked emits:
 *  - raw HTML is reduced to a small allowlist of attribute-free formatting tags; dangerous tags are
 *    dropped (script/style/iframe… together with their content) and unknown tags such as the `<T>`
 *    in `Array<T>` are shown as literal text;
 *  - link and image URLs are protocol-allowlisted (http/https/mailto, relative; images may also be
 *    raster `data:` URIs), everything else (javascript:, vbscript:, file:, data:text/html…) is dropped.
 */

const ALLOWED_TAGS = new Set([
  'b', 'i', 'em', 'strong', 'u', 's', 'del', 'ins', 'mark', 'sub', 'sup', 'small', 'kbd', 'code',
  'samp', 'var', 'abbr', 'cite', 'q', 'br', 'hr', 'p', 'div', 'span', 'details', 'summary', 'ul', 'ol',
  'li', 'dl', 'dt', 'dd', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead',
  'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'center',
]);

const VOID_TAGS = new Set(['br', 'hr']);

/** Tags whose entire content must disappear along with the tag (when it appears inside one HTML block). */
const DROP_WITH_CONTENT = [
  'script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template', 'textarea', 'title', 'svg',
  'math', 'select', 'xmp', 'noembed', 'noframes', 'frameset', 'applet', 'video', 'audio', 'canvas',
];

/** Tags that are silently removed (their inner text, if any, is kept). */
const DROP_TAGS = new Set([
  ...DROP_WITH_CONTENT,
  'img', 'image', 'a', 'link', 'meta', 'base', 'form', 'input', 'button', 'option', 'source', 'track',
  'frame', 'picture', 'portal', 'param', 'html', 'head', 'body', 'dialog', 'label', 'fieldset', 'output',
  'area', 'map', 'marquee', 'set', 'animate', 'use', 'foreignobject', 'slot', 'keygen', 'menu', 'style',
]);

const DROP_WITH_CONTENT_RE = new RegExp(
  `<(${DROP_WITH_CONTENT.join('|')})\\b[^>]*>[\\s\\S]*?(?:<\\/\\1\\s*>|$)`,
  'gi'
);

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Escapes text that may already contain HTML entities without double-escaping valid entities. */
function escapeRawText(text: string): string {
  return text
    .replace(/&(?!(?:[a-z][a-z0-9]{1,31}|#\d{1,7}|#x[0-9a-f]{1,6});)/gi, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeEntitiesForSchemeCheck(raw: string): string {
  return raw
    .replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16) || 0))
    .replace(/&#(\d+);?/g, (_, dec: string) => String.fromCodePoint(Number(dec) || 0))
    .replace(/&colon;/gi, ':')
    .replace(/&(?:tab|newline);/gi, '');
}

/**
 * Returns a URL that is safe to place in an href/src attribute, or null if it must be dropped.
 * Exported for tests and for the renderer-wide link click guard.
 */
export function sanitizeUrl(raw: string | null | undefined, kind: 'link' | 'image' = 'link'): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Browsers ignore control chars & whitespace inside the scheme ("java\tscript:"), so do the same.
  let compact: string;
  try {
    compact = decodeEntitiesForSchemeCheck(trimmed).replace(/[\u0000- \u007f-\u009f]/g, '');
  } catch {
    return null;
  }
  const scheme = compact.match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase();
  if (!scheme) {
    // Relative URL / anchor. Protocol-relative ("//evil.com") resolves to file:// in a packaged app.
    if (compact.startsWith('//') || compact.startsWith('\\\\')) return null;
    return trimmed;
  }
  if (scheme === 'http' || scheme === 'https') return trimmed;
  if (kind === 'link' && scheme === 'mailto') return trimmed;
  if (kind === 'image' && /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml);/i.test(compact)) {
    return trimmed;
  }
  return null;
}

/** Reduces raw HTML (from an html block or inline tag token) to safe, attribute-free markup. */
export function sanitizeRawHtml(html: string): string {
  const withoutBlocks = html.replace(DROP_WITH_CONTENT_RE, '').replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let out = '';
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(withoutBlocks))) {
    out += escapeRawText(withoutBlocks.slice(last, m.index));
    last = m.index + m[0].length;
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    if (ALLOWED_TAGS.has(tag)) {
      if (VOID_TAGS.has(tag)) out += closing ? '' : `<${tag}>`;
      else out += closing ? `</${tag}>` : `<${tag}>`;
    } else if (DROP_TAGS.has(tag)) {
      // dropped entirely
    } else {
      // Unknown tag (e.g. TypeScript generics like <string>): show it literally.
      out += escapeHtml(m[0]);
    }
  }
  out += escapeRawText(withoutBlocks.slice(last));
  return out;
}

const md = new Marked({ breaks: true, gfm: true });

md.use({
  renderer: {
    html(token: Tokens.HTML | Tokens.Tag): string {
      return sanitizeRawHtml(token.text);
    },
    link(token: Tokens.Link): string {
      const inner = this.parser.parseInline(token.tokens);
      const href = sanitizeUrl(token.href, 'link');
      if (!href) return inner;
      const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
      return `<a href="${escapeHtml(href)}"${title} rel="noopener noreferrer" data-external-link="true">${inner}</a>`;
    },
    image(token: Tokens.Image): string {
      const src = sanitizeUrl(token.href, 'image');
      const alt = escapeHtml(token.text || '');
      if (!src) return alt;
      const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
      return `<img src="${escapeHtml(src)}" alt="${alt}"${title} loading="lazy" referrerpolicy="no-referrer">`;
    },
  },
});

// Small LRU cache: finished messages are re-rendered on session/thread switches and the same content
// string always yields the same HTML. Streaming partials should pass { cache: false } so they don't
// evict finished messages.
const CACHE_LIMIT = 300;
const cache = new Map<string, string>();

/**
 * Renders Markdown to HTML that is safe to inject with dangerouslySetInnerHTML: no scripts, no event
 * handler attributes, no dangerous URL schemes.
 */
export function renderSafeMarkdown(input: string, opts?: { cache?: boolean }): string {
  const source = input || '';
  const useCache = opts?.cache !== false;
  const hit = useCache ? cache.get(source) : undefined;
  if (hit !== undefined) {
    cache.delete(source);
    cache.set(source, hit);
    return hit;
  }
  let html: string;
  try {
    html = md.parse(source, { async: false }) as string;
  } catch {
    html = `<p>${escapeHtml(source)}</p>`;
  }
  if (useCache && source.length < 200_000) {
    cache.set(source, html);
    if (cache.size > CACHE_LIMIT) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }
  return html;
}
