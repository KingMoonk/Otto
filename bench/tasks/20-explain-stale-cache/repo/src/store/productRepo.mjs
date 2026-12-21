const db = new Map();
export function saveProduct(product) {
  db.set(product.sku, { ...product });
}
export function loadProduct(sku) {
  return db.get(sku) || null;
}
export function clearProducts() {
  db.clear();
}
