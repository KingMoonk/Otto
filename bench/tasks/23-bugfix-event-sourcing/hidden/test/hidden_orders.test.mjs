import test from 'node:test';
import assert from 'node:assert/strict';
import { replayOrder } from '../src/domain/orderAggregate.mjs';
import { createEventStore } from '../src/store/eventStore.mjs';

test('replayOrder skips events <= snapshot.version, sorts out-of-order events, and is idempotent on cancel', () => {
  const snap = { orderId: 'o1', version: 2, status: 'open', items: { A: 3 } };
  const events = [
    { version: 1, type: 'ITEM_ADDED', sku: 'A', qty: 1 },
    { version: 2, type: 'ITEM_ADDED', sku: 'A', qty: 2 },
    { version: 4, type: 'ORDER_CANCELLED' },
    { version: 3, type: 'ITEM_ADDED', sku: 'B', qty: 1 },
    { version: 5, type: 'ORDER_CANCELLED' },
  ];
  const st = replayOrder('o1', events, snap);
  assert.deepEqual(st.items, { A: 3, B: 1 });
  assert.equal(st.status, 'cancelled');
  assert.equal(st.version, 5);
});

test('eventStore enforces optimistic concurrency with ConcurrencyError', () => {
  const store = createEventStore();
  store.append('o1', 0, [{ type: 'ITEM_ADDED', sku: 'A', qty: 1 }]);
  assert.throws(
    () => store.append('o1', 0, [{ type: 'ITEM_ADDED', sku: 'B', qty: 1 }]),
    (err) => err.name === 'ConcurrencyError'
  );
  const appended = store.append('o1', 1, [{ type: 'ORDER_CANCELLED' }]);
  assert.equal(appended[0].version, 2);
  assert.equal(store.read('o1').length, 2);
});
