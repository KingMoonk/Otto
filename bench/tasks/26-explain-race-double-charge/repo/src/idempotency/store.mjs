const completed = new Map();
export function getIdempotentResult(key) {
  return completed.get(key) || null;
}
export function saveIdempotentResult(key, result) {
  completed.set(key, result);
}
export function resetIdempotency() {
  completed.clear();
}
