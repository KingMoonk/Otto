import { describe, expect, it } from 'vitest';
import { renderSafeMarkdown, sanitizeRawHtml, sanitizeUrl } from '../src/lib/markdown';

describe('renderSafeMarkdown (XSS hardening)', () => {
  it('drops scripts, iframes and event-handler payloads', () => {
    const payloads = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '<img/onerror=alert(1) src=x>',
      '<svg onload=alert(1)>',
      '<svg/onload=alert(1)>',
      '<x onclick=alert(1)>click</x>',
      '<iframe src=//evil.com>',
      '<iframe src="javascript:alert(1)">',
      '<iframe srcdoc="<script>alert(1)</script>">',
      '<a href="javascript:alert(1)">x</a>',
      '<div onclick="alert(1)">hi</div>',
      '<details open ontoggle=alert(1)>x</details>',
      '<math><mtext><style><img src onerror=alert(1)></style></mtext></math>',
      '<form action="javascript:alert(1)"><button>go</button></form>',
      '<meta http-equiv="refresh" content="0;url=https://evil">',
      '<base href="https://evil/">',
    ];
    for (const p of payloads) {
      const html = renderSafeMarkdown(`para\n\n${p}\n\ninline ${p} end`);
      expect(html, p).not.toMatch(/<(script|iframe|svg|math|img|a|form|meta|base|button|style)\b/i);
      expect(html, p).not.toMatch(/<[^>]+\son[a-z]+\s*=/i);
      expect(html, p).not.toMatch(/(href|src|action)\s*=\s*"?\s*javascript:/i);
    }
  });

  it('neutralises dangerous markdown link and image URLs', () => {
    const cases = [
      '[x](javascript:alert(1))',
      '[x](JaVaScRiPt:alert(1))',
      '[x](java\tscript:alert(1))',
      '[x](&#106;avascript:alert(1))',
      '[x](vbscript:msgbox(1))',
      '[x](data:text/html;base64,PHNjcmlwdD4=)',
      '[x](file:///C:/Windows/System32)',
      '![x](javascript:alert(1))',
      '![x](data:text/html,<script>alert(1)</script>)',
    ];
    for (const c of cases) {
      const html = renderSafeMarkdown(c);
      expect(html, c).not.toMatch(/\s(href|src)=/i);
    }
  });

  it('keeps safe links, images and normal formatting', () => {
    const html = renderSafeMarkdown('See [docs](https://example.com "Docs") and **bold** ![chart](https://example.com/a.png)');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('src="https://example.com/a.png"');
    expect(renderSafeMarkdown('![x](data:image/png;base64,iVBORw0KGgo=)')).toContain('src="data:image/png;base64,');
    expect(renderSafeMarkdown('mail [me](mailto:a@b.c)')).toContain('href="mailto:a@b.c"');
  });

  it('does not mangle code samples that mention event handlers', () => {
    const html = renderSafeMarkdown('```html\n<button onclick="go()">Go</button>\n```');
    expect(html).toContain('onclick=&quot;go()&quot;');
    expect(html).toContain('&lt;button');
  });

  it('shows unknown tags such as TypeScript generics literally instead of swallowing them', () => {
    expect(renderSafeMarkdown('Use Array<string> here')).toContain('Array&lt;string&gt;');
    expect(sanitizeRawHtml('<kbd>Ctrl</kbd>')).toBe('<kbd>Ctrl</kbd>');
    expect(sanitizeRawHtml('<div class="x" style="position:fixed">a</div>')).toBe('<div>a</div>');
  });

  it('handles empty / nullish input', () => {
    expect(renderSafeMarkdown('')).toBe('');
    expect(renderSafeMarkdown(undefined as unknown as string)).toBe('');
  });
});

describe('sanitizeUrl', () => {
  it('allowlists schemes', () => {
    expect(sanitizeUrl('https://a.b')).toBe('https://a.b');
    expect(sanitizeUrl('#section')).toBe('#section');
    expect(sanitizeUrl('docs/readme.md')).toBe('docs/readme.md');
    expect(sanitizeUrl('//evil.com/x')).toBeNull();
    expect(sanitizeUrl(' javascript:alert(1)')).toBeNull();
    expect(sanitizeUrl('mailto:x@y.z', 'image')).toBeNull();
    expect(sanitizeUrl('data:image/gif;base64,R0lG', 'image')).toBe('data:image/gif;base64,R0lG');
    expect(sanitizeUrl('data:image/gif;base64,R0lG', 'link')).toBeNull();
  });
});
