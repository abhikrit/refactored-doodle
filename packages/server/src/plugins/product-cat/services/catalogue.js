// CAT - catalogue reads and price calculation.
//
// CAT-002 hosts the IProductService override (decision OVR-REG, L1 section 6.3 core-modification
// register entry for the product record); CAT-039/CAT-042 use native price lists (decision
// PRICE-500). GetFinalPriceAsync applies the price-list price first and a tier price found
// afterwards replaces it (PriceCalculationService.cs:77-140,454-462 in 5.00.1), which is exactly
// the order reproduced below - the conflict rule is owned by the CAT chapter.

import { repository } from '../../../core/repository.js';
import { filterForStoreAsync } from '../../../core/store-mapping.js';

export async function categoriesAsync() {
  const rows = await repository('Category').getAllAsync();
  return rows.slice().sort((a, b) => (a.parentCategoryId - b.parentCategoryId)
    || (a.displayOrder ?? 0) - (b.displayOrder ?? 0));
}

export async function categoryTreeAsync() {
  const all = await categoriesAsync();
  const roots = all.filter((c) => !c.parentCategoryId);
  return roots.map((r) => ({ ...r, children: all.filter((c) => c.parentCategoryId === r.id) }));
}

export async function vendorsAsync() {
  return repository('Vendor').getAllAsync();
}

/**
 * The fields a product must carry, which CAT-002 owns (AC-SEL-007-01-01 names CAT-002 as the one
 * owner of mandatory fields, so the seller rule page asks CAT rather than keeping a list of its
 * own). Only the native requirement is stated in the source; anything further is not.
 */
export async function mandatoryProductFieldsAsync() {
  return {
    ok: true,
    owner: 'PRD-CAT-002',
    fields: [{ name: 'Name', required: true, source: 'native product validator (5.00.1)' }],
    note: 'any mandatory field beyond the native ones is not stated in source',
  };
}

/**
 * The published products of a store. PRD-PLT-013 owns the store-mapping check
 * (StoreMappingService.AuthorizeAsync): a product mapped to stores is listed and searchable only
 * in those stores (AC-PLT-013-01-01).
 */
export async function productsAsync({ storeId = null } = {}) {
  const published = await repository('Product').getAllAsync((p) => p.published);
  if (storeId === null) return published;
  return filterForStoreAsync('Product', published, Number(storeId));
}

/** The product search of one store: the same store scope applies. */
export async function searchProductsAsync({ term = '', storeId = null } = {}) {
  const rows = await productsAsync({ storeId });
  const needle = String(term).trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((p) => `${p.name ?? ''} ${p.sku ?? ''} ${p.shortDescription ?? ''}`.toLowerCase().includes(needle));
}

export async function productAsync(id) {
  return repository('Product').getByIdAsync(id);
}

/**
 * GetFinalPriceAsync. The arithmetic itself is PRD-CAT-039's (services/pricing.js), so a screen,
 * the cart and the tests all read one implementation: the native base applies the price list and a
 * tier price replaces it (PRICE-500, BR-CAT-034).
 */
export async function finalPriceAsync(product, {
  quantity = 1, customer = null, storeId = null, quotedPrice = null,
} = {}) {
  const { finalPriceAsync: priced } = await import('./pricing.js');
  return priced({
    product, customer, quantity, storeId: storeId ?? 1, quotedPrice,
  });
}

/** A product shaped for a list card or a details page, prices already resolved. */
export async function viewProductAsync(product, { customer, quantity = 1, storeId = null } = {}) {
  const [vendor, price] = await Promise.all([
    product.vendorId ? repository('Vendor').getByIdAsync(product.vendorId) : null,
    finalPriceAsync(product, { customer, quantity, storeId }),
  ]);
  const categories = await repository('Category').getAllAsync((c) => (product.categoryIds ?? []).includes(c.id));
  return {
    ...product,
    vendor: vendor ? { id: vendor.id, name: vendor.name, rating: vendor.rating, tier: vendor.tier ?? null } : null,
    categories: categories.map((c) => ({ id: c.id, name: c.name })),
    finalPrice: price.price,
    priceParts: price.parts,
    callForPrice: price.callForPrice,
    inStock: (product.stockQuantity ?? 0) > 0,
    // the native ProductDetailsModel.StockAvailability text: nothing at all when the product does
    // not manage its stock, the quantity when the shop displays it, otherwise in or out of stock
    stockAvailability: stockAvailabilityOf(product),
  };
}

/** The native stock-availability text of one product. */
export function stockAvailabilityOf(product) {
  const manages = Number(product.manageInventoryMethod ?? 0) === 1
    || product.manageInventoryMethod === 'ManageStock';
  const byAttributes = Number(product.manageInventoryMethod ?? 0) === 2
    || product.manageInventoryMethod === 'ManageStockByAttributes';
  if (!manages && !byAttributes) return '';
  if (product.displayStockAvailability === false) return '';
  const quantity = Number(product.stockQuantity ?? 0);
  if (quantity > 0) {
    return product.displayStockQuantity === true
      ? `${quantity} in stock`
      : 'In stock';
  }
  if (product.backorderMode === 'AllowQtyBelow0' || product.backorderMode === 'AllowQtyBelow0AndNotifyCustomer') {
    return 'In stock';
  }
  return 'Out of stock';
}
