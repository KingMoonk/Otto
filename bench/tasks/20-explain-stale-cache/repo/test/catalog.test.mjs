import test from 'node:test';
import assert from 'node:assert/strict';
import { updateSinglePrice } from '../src/services/singleUpdater.mjs';
import { getStorefrontPrice } from '../src/services/priceReader.mjs';
import { clearProducts } from '../src/store/productRepo.mjs';
import { clearPriceCache } from '../src/cache/priceCache.mjs';

test('single price update invalidates cache', () => {
  clearProducts();
  clearPriceCache();
  updateSinglePrice('SKU-1', 10);
  assert.equal(getStorefrontPrice('SKU-1'), 10);
  updateSinglePrice('SKU-1', 15);
  assert.equal(getStorefrontPrice('SKU-1'), 15);
});
