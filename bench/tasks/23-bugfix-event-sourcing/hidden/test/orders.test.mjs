import test from 'node:test';
import assert from 'node:assert/strict';
import { replayOrder } from '../src/domain/orderAggregate.mjs';

test('replays basic item additions', () => {
  const st = replayOrder('o1', [{ version: 1, type: 'ITEM_ADDED', sku: 'A', qty: 2 }]);
  assert.equal(st.items.A, 2);
  assert.equal(st.version, 1);
});
