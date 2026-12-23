import { describe, expect, it } from 'vitest';
import { computeSnippetEdit, withoutLineNumbers } from '../electron/snippetEdit';

const FILE = `export function total(items) {
  let sum = 0;
  for (const item of items) {
    if (!item.active) continue;
    sum += item.price;
  }
  return sum;
}

export function mean(items) {
  return total(items) / items.length;
}
`;
const edit = (target: string, replacement: string, file = FILE) => computeSnippetEdit(file, { target, replacement }) as { updated?: string; error?: string; startLine?: number };

describe('an edit with line numbers copied from read_file', () => {
  it('goes through without writing the numbers into the file', () => {
    const r = edit('4:     if (!item.active) continue;\n5:     sum += item.price;', '4:     if (!item.active) continue;\n5:     sum += item.price * item.count;\n6:     seen += 1;');
    expect(r.error).toBeUndefined();
    expect(r.updated).toBe(FILE.replace('    sum += item.price;\n', '    sum += item.price * item.count;\n    seen += 1;\n'));
    expect(edit('5:     sum += item.price;', '    sum += item.cost;').updated).toBe(FILE.replace('item.price', 'item.cost'));
  });

  it('picks the numbered place when the same line occurs twice', () => {
    const twice = 'a();\nstep();\nb();\nstep();\nc();\n';
    expect(edit('4: step();', '4: stop();', twice).updated).toBe('a();\nstep();\nb();\nstop();\nc();\n');
  });

  it('keeps CRLF files CRLF', () => {
    const r = edit('2:   let sum = 0;\n3:   for (const item of items) {', '2:   let sum = 1;\n3:   for (const item of items) {', FILE.replace(/\n/g, '\r\n'));
    expect(r.updated).toBe(FILE.replace('sum = 0', 'sum = 1').replace(/\n/g, '\r\n'));
  });

  it('leaves text alone that only looks numbered', () => {
    expect(edit('1: one', '1: uno', 'list:\n1: one\n2: two\n').updated).toBe('list:\n1: uno\n2: two\n');
    expect(withoutLineNumbers('80: web\n443: tls')).toBeNull();
    expect(withoutLineNumbers('4: a\n5:\n6:   b\n')).toBe('a\n\n  b');
  });
});

describe('what the model is told when an edit misses', () => {
  it('sees the whole block and the first line that differs', () => {
    const { error } = edit('  let sum = 0;\n  for (const item of items) {\n    if (item.active === false) continue;\n    sum += item.price;\n  }\n  return sum;', 'x');
    expect(error).toContain('L1-L9');
    expect(error).toContain('yours: if (item.active === false) continue;\n  file:  if (!item.active) continue;');
    expect(error).toContain('without the line numbers');
    expect(error).not.toContain('mean(items)');
  });

  it('can copy that block, numbers and all, and succeed', () => {
    const { error } = edit('    if (item.active === false) continue;\n    sum += item.price;', 'x');
    const shown = error!.split('\n').filter((l) => /^\d+: /.test(l)).join('\n');
    expect(edit(shown, '    // gone').updated).toContain('// gone');
  });

  it('learns that the edit was already made', () => {
    const { error } = edit('  return total(items) / items.count;', '  return total(items) / items.length;');
    expect(error).toContain('already there at line 11');
    expect(edit('  return nothing;', '  return x;').error).not.toContain('already there');
  });

  it('is sent to read_file only when nothing looks alike', () => {
    expect(edit('class Zebra extends Quagga {', 'x').error).toContain('call read_file');
  });

  it('answers quickly for a large file', () => {
    const big = Array.from({ length: 60_000 }, (_, i) => `const value${i} = compute(${i});`).join('\n');
    const at = Date.now();
    expect(edit(Array.from({ length: 40 }, (_, i) => `const value${i + 500} = compute(${i + 500}, true);`).join('\n'), 'x', big).error).toContain('L500');
    expect(Date.now() - at).toBeLessThan(5000);
  });
});
