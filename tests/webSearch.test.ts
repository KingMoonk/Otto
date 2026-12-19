import { describe, expect, it } from 'vitest';
import { parseBing, parseDuckDuckGo, unwrapBingUrl, webSearch } from '../electron/webSearch';

const BING = `<li class="b_algo" data-id><h2><a target="_blank" href="https://www.bing.com/ck/a?!&amp;&amp;p=x&amp;u=a1aHR0cHM6Ly93d3cudHlwZXNjcmlwdGxhbmcub3JnLw&amp;ntb=1"><strong>TypeScript</strong>: JavaScript With Types</a></h2><div><p class="b_lineclamp2">TypeScript is JavaScript &amp; types …Read more</p></div></li>`;
const DDG = `<a rel="nofollow" class="result__a" href="https://example.com/a">Example &amp; A</a><a class="result__snippet" href="x">Snippet <b>one</b></a>`;

describe('web search parsing', () => {
  it('decodes Bing redirect links and cleans titles and snippets', () => {
    expect(unwrapBingUrl('https://www.bing.com/ck/a?u=a1aHR0cHM6Ly93d3cudHlwZXNjcmlwdGxhbmcub3JnLw&ntb=1')).toBe('https://www.typescriptlang.org/');
    expect(parseBing(BING, 5)).toEqual([
      { title: 'TypeScript: JavaScript With Types', url: 'https://www.typescriptlang.org/', snippet: 'TypeScript is JavaScript & types …' },
    ]);
  });

  it('parses DuckDuckGo results', () => {
    expect(parseDuckDuckGo(DDG, 5)).toEqual([{ title: 'Example & A', url: 'https://example.com/a', snippet: 'Snippet one' }]);
  });

  it('falls back to Bing when DuckDuckGo shows its bot check', async () => {
    const calls: string[] = [];
    const out = await webSearch('ts', 5, async (url) => {
      calls.push(url);
      return url.includes('duckduckgo')
        ? new Response('<div class="anomaly-modal"></div>', { status: 202 })
        : new Response(BING, { status: 200 });
    });
    expect(calls).toHaveLength(2);
    expect(out).toContain('URL: https://www.typescriptlang.org/');
  });
});
