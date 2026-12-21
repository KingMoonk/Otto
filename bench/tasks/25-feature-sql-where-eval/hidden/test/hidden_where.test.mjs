import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateWhere } from '../src/query/whereEval.mjs';

test('evaluates operator precedence, parentheses, IN, LIKE, and null safety', () => {
  const row = { role: 'editor', age: 29, email: 'Jane@Otto.dev', active: true, deletedAt: null };
  assert.equal(evaluateWhere("role = 'admin' OR role = 'editor' AND age >= 21", row), true);
  assert.equal(evaluateWhere("(role = 'admin' OR role = 'viewer') AND age >= 21", row), false);
  assert.equal(evaluateWhere("NOT role = 'admin' AND email LIKE '%@otto.dev'", row), true);
  assert.equal(evaluateWhere("role IN ('admin', 'editor') AND active = true", row), true);
  assert.equal(evaluateWhere("deletedAt = null AND NOT (deletedAt > 0)", row), true);
  assert.equal(evaluateWhere("deletedAt < 10 OR deletedAt LIKE '%a%'", row), false);
});
