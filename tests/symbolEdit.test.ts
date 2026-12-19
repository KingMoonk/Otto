import { describe, expect, it } from 'vitest';
import { findSymbolRanges, replaceSymbol } from '../electron/symbolEdit';

const TS = `import x from 'y';

export async function load(id: string): Promise<string> {
  const s = "}{"; // tricky } in string
  if (id) {
    return s;
  }
  return '';
}

export class Store {
  private items: string[] = [];

  add(item: string): void {
    this.items.push(item);
  }

  get size() {
    return this.items.length;
  }
}

export const helper = (a: number) => {
  return a * 2;
};

type Id = string | number;
`;

describe('findSymbolRanges (brace languages)', () => {
  it('finds a function including nested braces and braces in strings', () => {
    const [r] = findSymbolRanges(TS, 'load', 'a.ts');
    expect(r.startLine).toBe(3);
    expect(r.endLine).toBe(9);
    expect(r.text.endsWith('}')).toBe(true);
  });

  it('finds Class.method and arrow consts and one-line types', () => {
    expect(findSymbolRanges(TS, 'Store.add', 'a.ts')[0].text).toContain('this.items.push(item);');
    expect(findSymbolRanges(TS, 'Store', 'a.ts')[0].endLine).toBe(21);
    expect(findSymbolRanges(TS, 'helper', 'a.ts')[0].text.trim().endsWith('};')).toBe(true);
    expect(findSymbolRanges(TS, 'Id', 'a.ts')[0].text).toBe('type Id = string | number;');
  });

  it('replaces a method and keeps its indentation', () => {
    const [r] = findSymbolRanges(TS, 'Store.add', 'a.ts');
    const { updated } = replaceSymbol(TS, r, 'add(item: string): void {\n  if (item) this.items.push(item);\n}');
    expect(updated).toContain('  add(item: string): void {\n    if (item) this.items.push(item);\n  }');
    expect(updated).toContain('get size()');
  });
});

const PY = `import os

@cache
def walk(root):
    for f in os.listdir(root):
        yield f

    return None


class Grid:
    def step(self):
        self.t += 1

    def draw(self):
        pass
`;

describe('findSymbolRanges (python)', () => {
  it('ends where indentation returns', () => {
    const [r] = findSymbolRanges(PY, 'walk', 'a.py');
    expect(r.startLine).toBe(4);
    expect(r.endLine).toBe(8);
    expect(findSymbolRanges(PY, 'Grid.step', 'a.py')[0].text).toBe('    def step(self):\n        self.t += 1');
  });

  it('returns nothing for unknown names', () => {
    expect(findSymbolRanges(PY, 'nope', 'a.py')).toEqual([]);
  });
});
