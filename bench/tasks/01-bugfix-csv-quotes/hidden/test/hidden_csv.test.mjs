import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from '../src/csv.mjs';

test('handles commas and escaped double quotes inside quoted fields', () => {
  const input = 'name,note\n"Doe, Jane","Said ""hello, world"""\n';
  assert.deepEqual(parseCsv(input), [
    ['name', 'note'],
    ['Doe, Jane', 'Said "hello, world"'],
  ]);
});

test('handles CRLF and empty trailing fields', () => {
  const input = 'a,b,c\r\n1,,\r\n,2,\r\n';
  assert.deepEqual(parseCsv(input), [
    ['a', 'b', 'c'],
    ['1', '', ''],
    ['', '2', ''],
  ]);
});

test('handles multiline quoted fields', () => {
  const input = 'id,bio\n1,"line 1\nline 2"\n2,plain';
  assert.deepEqual(parseCsv(input), [
    ['id', 'bio'],
    ['1', 'line 1\nline 2'],
    ['2', 'plain'],
  ]);
});
