import test from 'node:test';
import assert from 'node:assert/strict';
import { handleReadDoc } from '../src/routes/readDoc.mjs';
import { handleDeleteDoc } from '../src/routes/deleteDoc.mjs';

test('admin can read and delete docs', () => {
  const admin = { id: 'u1', role: 'admin' };
  const doc = { id: 'd1', ownerId: 'u2' };
  assert.equal(handleReadDoc(admin, doc).status, 200);
  assert.equal(handleDeleteDoc(admin, doc).status, 200);
});
