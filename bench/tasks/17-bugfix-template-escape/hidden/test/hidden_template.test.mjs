import test from 'node:test';
import assert from 'node:assert/strict';
import { renderTemplate } from '../src/template.mjs';

test('HTML-escapes double braces, preserves triple braces, and resolves dot paths', () => {
  const out = renderTemplate('<p>{{user.name}}: {{{badge}}}</p><span>{{missing.key}}</span>', {
    user: { name: '<script>"A & B\'s"</script>' },
    badge: '<b>PRO</b>',
  });
  assert.equal(
    out,
    '<p>&lt;script&gt;&quot;A &amp; B&#39;s&quot;&lt;/script&gt;: <b>PRO</b></p><span></span>'
  );
});
