import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMarkdownTable } from '../src/markdown/tableParser.mjs';

test('parses basic markdown table', () => {
  const md = '| A | B |\n| --- | --- |\n| 1 | 2 |';
  const out = parseMarkdownTable(md);
  assert.deepEqual(out.headers, ['A', 'B']);
  assert.deepEqual(out.rows, [['1', '2']]);
});
