import { loadProduct } from '../store/productRepo.mjs';
import { getCachedPrice, setCachedPrice } from '../cache/priceCache.mjs';

export function getStorefrontPrice(sku) {
  const cached = getCachedPrice(sku);
  if (cached !== undefined) return cached;
  const prod = loadProduct(sku);
  if (!prod) return null;
  setCachedPrice(sku, prod.price);
  return prod.price;
}
