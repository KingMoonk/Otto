import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { canAccess } from '../src/security/policy.mjs';
import { handleReadDoc } from '../src/routes/readDoc.mjs';
import { handleWriteDoc } from '../src/routes/writeDoc.mjs';
import { handleDeleteDoc } from '../src/routes/deleteDoc.mjs';
import { handleWriteComment } from '../src/routes/writeComment.mjs';

test('explicit deny overrides admin, wildcards, and ownership', () => {
  const restrictedAdmin = { id: 'a1', role: 'admin', deny: ['docs:delete'] };
  const doc = { id: 'd1', ownerId: 'a1' };
  assert.equal(handleReadDoc(restrictedAdmin, doc).status, 200);
  assert.equal(handleDeleteDoc(restrictedAdmin, doc).status, 403);

  const deniedNs = { id: 'e1', role: 'editor', deny: ['docs:*'] };
  assert.equal(handleReadDoc(deniedNs, doc).status, 403);
  assert.equal(handleWriteDoc(deniedNs, doc).status, 403);
  assert.equal(handleWriteComment(deniedNs, doc).status, 200);
});

test('resource owners can write/delete own docs and custom allow wildcards work across all routes', () => {
  const viewerOwner = { id: 'u7', role: 'viewer' };
  const ownDoc = { id: 'd7', ownerId: 'u7' };
  const otherDoc = { id: 'd8', ownerId: 'u9' };
  assert.equal(handleWriteDoc(viewerOwner, ownDoc).status, 200);
  assert.equal(handleDeleteDoc(viewerOwner, ownDoc).status, 200);
  assert.equal(handleWriteDoc(viewerOwner, otherDoc).status, 403);
  assert.equal(handleDeleteDoc(viewerOwner, otherDoc).status, 403);

  const custom = { id: 'u8', role: 'viewer', allow: ['comments:*'] };
  assert.equal(handleWriteComment(custom, otherDoc).status, 200);
  assert.equal(canAccess(custom, 'comments:write', otherDoc), true);

  for (const f of ['src/routes/readDoc.mjs', 'src/routes/writeDoc.mjs', 'src/routes/deleteDoc.mjs', 'src/routes/writeComment.mjs']) {
    assert.match(fs.readFileSync(f, 'utf8'), /policy\.mjs/);
  }
});
