/**
 * Keyless web search for the web_search tool: DuckDuckGo's HTML page first, Bing's results page
 * when DuckDuckGo answers with its bot check or returns nothing.
 */

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function text(html: string): string {
  let stripped = html;
  let prev = '';
  while (stripped !== prev) {
    prev = stripped;
    stripped = stripped.replace(/<[^>]*>/g, '');
  }
  return decodeEntities(stripped).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
}

/** DuckDuckGo HTML results. */
export function parseDuckDuckGo(html: string, max: number): SearchHit[] {
  const links: { url: string; title: string }[] = [];
  const linkRe = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snipRe = /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = linkRe.exec(html)) !== null && links.length < max) {
    let url = decodeEntities(m[1]);
    // Older pages wrap links as //duckduckgo.com/l/?uddg=<encoded url>
    const uddg = /[?&]uddg=([^&]+)/.exec(url);
    if (uddg) url = decodeURIComponent(uddg[1]);
    links.push({ url, title: text(m[2]) });
  }
  const snips: string[] = [];
  while ((m = snipRe.exec(html)) !== null && snips.length < max) snips.push(text(m[1]));
  return links.map((l, i) => ({ ...l, snippet: snips[i] || '' }));
}

/** Bing's redirect links carry the target as base64url after `u=a1`. */
export function unwrapBingUrl(href: string): string {
  const u = /[?&]u=a1([^&]+)/.exec(href);
  if (!u) return href;
  try {
    const b64 = u[1].replace(/-/g, '+').replace(/_/g, '/');
    const decoded = Buffer.from(b64 + '='.repeat((4 - (b64.length % 4)) % 4), 'base64').toString('utf8');
    return /^https?:\/\//.test(decoded) ? decoded : href;
  } catch {
    return href;
  }
}

/** Bing web results (`li.b_algo`). */
export function parseBing(html: string, max: number): SearchHit[] {
  const out: SearchHit[] = [];
  for (const block of html.split(/class="b_algo"/).slice(1)) {
    if (out.length >= max) break;
    const a = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!a) continue;
    const p = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    out.push({
      title: text(a[2]),
      url: unwrapBingUrl(decodeEntities(a[1])),
      snippet: p ? text(p[1]).replace(/\s*Read more$/i, '') : '',
    });
  }
  return out;
}

export function formatHits(hits: SearchHit[]): string {
  return hits.map((h, i) => `${i + 1}. ${h.title}\n   URL: ${h.url}\n   ${h.snippet}`).join('\n\n');
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** Runs the search; returns the tool's text output. */
export async function webSearch(query: string, max: number, doFetch: Fetcher): Promise<string> {
  const notes: string[] = [];
  try {
    const res = await doFetch('https://html.duckduckgo.com/html/', {
      method: 'POST',
      headers: { 'User-Agent': BROWSER_UA, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html' },
      body: new URLSearchParams({ q: query }).toString(),
    });
    const html = await res.text();
    if (res.status === 202 || /anomaly-modal|challenge-form/i.test(html)) notes.push('DuckDuckGo bot check');
    else {
      const hits = parseDuckDuckGo(html, max);
      if (hits.length) return formatHits(hits);
      notes.push('DuckDuckGo: no results');
    }
  } catch (err) {
    notes.push(`DuckDuckGo: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    const res = await doFetch(`https://www.bing.com/search?q=${encodeURIComponent(query)}`, {
      headers: { 'User-Agent': BROWSER_UA, 'Accept-Language': 'en-US,en;q=0.9', Accept: 'text/html' },
    });
    const hits = parseBing(await res.text(), max);
    if (hits.length) return formatHits(hits);
    notes.push(`Bing: no results (HTTP ${res.status})`);
  } catch (err) {
    notes.push(`Bing: ${err instanceof Error ? err.message : String(err)}`);
  }
  return `No search results returned for "${query}" (${notes.join('; ')}). Try different words, or web_fetch a known URL.`;
}
