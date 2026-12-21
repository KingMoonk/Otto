import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolveSafePath } from '../src/pathGuard.mjs';

const root = path.resolve('sandbox-root');

test('allows safe nested paths and normalizes mixed slashes', () => {
  const p = resolveSafePath(root, 'sub\\nested/file.txt');
  assert.equal(p, path.join(root, 'sub', 'nested', 'file.txt'));
});

test('blocks parent traversal, sibling prefix confusion, and null bytes', () => {
  assert.equal(resolveSafePath(root, '../secret.txt'), null);
  assert.equal(resolveSafePath(root, 'a/../../secret.txt'), null);
  assert.equal(resolveSafePath(root, '..\\sandbox-root-evil/file.txt'), null);
  assert.equal(resolveSafePath(root, 'good.txt\0.png'), null);
});
