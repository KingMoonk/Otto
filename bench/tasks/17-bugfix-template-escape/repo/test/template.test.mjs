import test from 'node:test';
import assert from 'node:assert/strict';
import { renderTemplate } from '../src/template.mjs';

test('interpolates simple keys', () => {
  assert.equal(renderTemplate('Hello {{name}}!', { name: 'Otto' }), 'Hello Otto!');
});
