export function initialOrderState(orderId) {
  return { orderId, version: 0, status: 'open', items: {} };
}

export function applyOrderEvent(state, event) {
  const next = { ...state, items: { ...state.items }, version: event.version };
  if (event.type === 'ITEM_ADDED') {
    next.items[event.sku] = (next.items[event.sku] || 0) + event.qty;
    return next;
  }
  if (event.type === 'ORDER_CANCELLED') {
    if (state.status === 'cancelled') throw new Error('Already cancelled');
    next.status = 'cancelled';
    return next;
  }
  return next;
}

export function replayOrder(orderId, events, snapshot = null) {
  let state = snapshot
    ? { ...snapshot, items: { ...snapshot.items } }
    : initialOrderState(orderId);
  for (const ev of events) {
    state = applyOrderEvent(state, ev);
  }
  return state;
}
