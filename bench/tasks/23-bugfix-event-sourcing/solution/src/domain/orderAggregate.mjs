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
    next.status = 'cancelled';
    return next;
  }
  return next;
}

export function replayOrder(orderId, events, snapshot = null) {
  let state = snapshot
    ? { ...snapshot, items: { ...snapshot.items } }
    : initialOrderState(orderId);
  const minVersion = state.version || 0;
  const sorted = [...events].sort((a, b) => a.version - b.version);
  for (const ev of sorted) {
    if (ev.version <= minVersion) continue;
    state = applyOrderEvent(state, ev);
  }
  return state;
}
