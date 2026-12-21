import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdownTable } from '../src/markdown/tableParser.mjs';

test('handles escaped pipes, inline code pipes, alignments, and uneven rows', () => {
  const md = [
    '| Name | Expr | Align |',
    '| :--- | :---: | ---: |',
    '| A \\| B | `x | y` | 10 |',
    '| Short |',
    '| Extra | `a | b | c` | 20 | ignored |',
  ].join('\n');
  const out = parseMarkdownTable(md);
  assert.deepEqual(out.headers, ['Name', 'Expr', 'Align']);
  assert.deepEqual(out.alignments, ['left', 'center', 'right']);
  assert.deepEqual(out.rows, [
    ['A | B', '`x | y`', '10'],
    ['Short', '', ''],
    ['Extra', '`a | b | c`', '20'],
  ]);
});
