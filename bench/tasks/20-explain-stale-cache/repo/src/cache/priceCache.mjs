const cache = new Map();
export function getCachedPrice(sku) {
  return cache.has(sku) ? cache.get(sku) : undefined;
}
export function setCachedPrice(sku, price) {
  cache.set(sku, price);
}
export function invalidatePrice(sku) {
  cache.delete(sku);
}
export function clearPriceCache() {
  cache.clear();
}
