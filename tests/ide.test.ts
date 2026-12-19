import { describe, expect, it } from 'vitest';
import {
  FIM_PREFIX_CHARS,
  FIM_SUFFIX_CHARS,
  computeMinimalChange,
  detectLanguageFromPath,
  lruSet,
  parseGoToLineQuery,
  rankQuickOpenMatches,
  remapPathPrefix,
  sliceFimContext,
} from '../src/components/CodeMirrorCanvas';

const apply = (doc: string, ch: { from: number; to: number; insert: string } | null) =>
  ch ? doc.slice(0, ch.from) + ch.insert + doc.slice(ch.to) : doc;

describe('computeMinimalChange', () => {
  it('returns null for identical docs', () => {
    expect(computeMinimalChange('abc', 'abc')).toBeNull();
  });

  it('produces the minimal middle replacement', () => {
    const ch = computeMinimalChange('const a = 1;\n', 'const abc = 1;\n');
    expect(ch).toEqual({ from: 7, to: 7, insert: 'bc' });
  });

  it('round-trips insertions, deletions and replacements', () => {
    const cases: [string, string][] = [
      ['', 'hello'],
      ['hello', ''],
      ['aaaa', 'aa'],
      ['line1\nline2\nline3', 'line1\nLINE2\nline3'],
      ['abcabc', 'abc'],
      ['x', 'xyx'],
    ];
    for (const [a, b] of cases) {
      expect(apply(a, computeMinimalChange(a, b))).toBe(b);
    }
  });
});

describe('lruSet', () => {
  it('evicts the least-recently cached entry, not the first ever inserted', () => {
    const m = new Map<string, number>();
    lruSet(m, 'a', 1, 2);
    lruSet(m, 'b', 2, 2);
    lruSet(m, 'a', 3, 2); // touch "a" -> "b" is now oldest
    lruSet(m, 'c', 4, 2);
    expect([...m.keys()]).toEqual(['a', 'c']);
    expect(m.get('a')).toBe(3);
  });

  it('never grows beyond the cap', () => {
    const m = new Map<number, number>();
    for (let i = 0; i < 100; i++) lruSet(m, i, i, 24);
    expect(m.size).toBe(24);
    expect(m.has(99)).toBe(true);
    expect(m.has(75)).toBe(false);
  });
});

describe('sliceFimContext', () => {
  it('bounds prefix/suffix sizes around the cursor', () => {
    const doc = 'a'.repeat(10_000) + '|' + 'b'.repeat(10_000);
    const head = 10_000;
    const { prefix, suffix } = sliceFimContext(doc, head);
    expect(prefix.length).toBe(FIM_PREFIX_CHARS);
    expect(suffix.length).toBe(FIM_SUFFIX_CHARS);
    expect(suffix.startsWith('|')).toBe(true);
  });

  it('handles small docs and clamps out-of-range heads', () => {
    expect(sliceFimContext('abc', 1)).toEqual({ prefix: 'a', suffix: 'bc' });
    expect(sliceFimContext('abc', 99)).toEqual({ prefix: 'abc', suffix: '' });
    expect(sliceFimContext('abc', -5)).toEqual({ prefix: '', suffix: 'abc' });
  });
});

describe('parseGoToLineQuery', () => {
  it('parses plain, colon-prefixed and line:col queries', () => {
    expect(parseGoToLineQuery('42')).toEqual({ line: 42 });
    expect(parseGoToLineQuery(' :42 ')).toEqual({ line: 42 });
    expect(parseGoToLineQuery('42:7')).toEqual({ line: 42, col: 7 });
    expect(parseGoToLineQuery('42,7')).toEqual({ line: 42, col: 7 });
  });

  it('rejects junk and non-positive lines', () => {
    expect(parseGoToLineQuery('')).toBeNull();
    expect(parseGoToLineQuery('0')).toBeNull();
    expect(parseGoToLineQuery('-3')).toBeNull();
    expect(parseGoToLineQuery('12abc')).toBeNull();
    expect(parseGoToLineQuery('abc')).toBeNull();
  });
});

describe('rankQuickOpenMatches', () => {
  const files = [
    { name: 'index.ts', relativePath: 'src/index.ts' },
    { name: 'App.tsx', relativePath: 'src/App.tsx' },
    { name: 'app.test.ts', relativePath: 'tests/app.test.ts' },
    { name: 'CodeIdeView.tsx', relativePath: 'src/panels/CodeIdeView.tsx' },
    { name: 'README.md', relativePath: 'README.md' },
  ];

  it('ranks exact name over prefix over substring', () => {
    const names = rankQuickOpenMatches(files, 'app.tsx').map((f) => f.name);
    expect(names[0]).toBe('App.tsx');
    const pref = rankQuickOpenMatches(files, 'app').map((f) => f.name);
    expect(pref.slice(0, 2).sort()).toEqual(['App.tsx', 'app.test.ts']);
  });

  it('supports fuzzy path subsequences and backslash queries', () => {
    expect(rankQuickOpenMatches(files, 'spcide')[0].name).toBe('CodeIdeView.tsx');
    expect(rankQuickOpenMatches(files, 'src\\panels')[0].name).toBe('CodeIdeView.tsx');
  });

  it('returns the first N files for an empty query and respects the limit', () => {
    expect(rankQuickOpenMatches(files, '  ', 2)).toHaveLength(2);
    expect(rankQuickOpenMatches(files, 'zzz')).toEqual([]);
  });
});

describe('remapPathPrefix', () => {
  it('remaps the entry itself and children, case-insensitively, either slash style', () => {
    expect(remapPathPrefix('C:\\ws\\src', 'C:\\ws\\src', 'C:\\ws\\lib')).toBe('C:\\ws\\lib');
    expect(remapPathPrefix('c:\\WS\\src\\a.ts', 'C:\\ws\\src', 'C:\\ws\\lib')).toBe('C:\\ws\\lib\\a.ts');
    expect(remapPathPrefix('src/a/b.ts', 'src/a', 'src/z')).toBe('src/z/b.ts');
  });

  it('does not match sibling names that merely share a prefix', () => {
    expect(remapPathPrefix('C:\\ws\\src2\\a.ts', 'C:\\ws\\src', 'C:\\ws\\lib')).toBeNull();
    expect(remapPathPrefix('C:\\other\\a.ts', 'C:\\ws\\src', 'C:\\ws\\lib')).toBeNull();
    expect(remapPathPrefix('anything', '', 'x')).toBeNull();
  });
});

describe('detectLanguageFromPath', () => {
  it('maps common extensions', () => {
    expect(detectLanguageFromPath('a/B.TSX')).toBe('tsx');
    expect(detectLanguageFromPath('x.mjs')).toBe('javascript');
    expect(detectLanguageFromPath('notes.txt')).toBe('plaintext');
  });
});
