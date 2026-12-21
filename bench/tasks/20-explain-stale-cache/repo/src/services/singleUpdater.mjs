import { saveProduct } from '../store/productRepo.mjs';
import { invalidatePrice } from '../cache/priceCache.mjs';

export function updateSinglePrice(sku, price) {
  saveProduct({ sku, price });
  invalidatePrice(sku);
}
