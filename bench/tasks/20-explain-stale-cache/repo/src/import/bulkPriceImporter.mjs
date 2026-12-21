import { saveProduct } from '../store/productRepo.mjs';

export function importPriceBatch(rows) {
  let updated = 0;
  for (const row of rows) {
    if (!row?.sku || typeof row.price !== 'number') continue;
    saveProduct({ sku: row.sku, price: row.price });
    updated += 1;
  }
  return { updated };
}
