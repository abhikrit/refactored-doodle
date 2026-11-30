// PRD-SRC-019 search result eligibility, and the sellable-stock rule BR-SRC-011 that the
// in-stock facet of PRD-SRC-003 reads.
//
// BR-SRC-050: a product is eligible only while it is published (which, under BR-CAT-005, means
// its CAT listing state is Published), not deleted, inside its availability dates and allowed by
// the store mapping and the access control list. SRC adds no seller-status filter of its own: a
// suspended seller's listings are paused by PRD-SEL-003 through PRD-CAT-022, which makes them
// unpublished (BR-SEL-006).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { providers } from '../../../core/providers.js';

/**
 * BR-SRC-011: in stock = the product does not manage stock, or allows backorders, or its sellable
 * quantity is above 0. The quantity comes from the CAT-002 host, which subtracts the unsellable
 * lots PRD-INV-004 knows about.
 */
export async function sellableAsync({ product, storeId = 1 }) {
  const manages = Number(product.manageInventoryMethod ?? 0) === 1
    || product.manageInventoryMethod === 'ManageStock';
  const byAttributes = Number(product.manageInventoryMethod ?? 0) === 2
    || product.manageInventoryMethod === 'ManageStockByAttributes';
  if (byAttributes) {
    const combinations = await repository('ProductAttributeCombination')
      .getAllAsync((c) => Number(c.productId) === Number(product.id));
    return combinations.some((c) => Number(c.stockQuantity ?? 0) > 0
      || c.allowOutOfStockOrders === true);
  }
  if (!manages) return true;
  if (product.backorderMode === 'AllowQtyBelow0' || product.allowBackInStockSubscriptions === true) {
    // a backorder mode that allows orders below zero keeps the product sellable
    if (product.backorderMode === 'AllowQtyBelow0') return true;
  }
  // the sellable quantity comes from the CAT-002 host, which subtracts what PRD-INV-004 holds back
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const answer = await getTotalStockQuantityAsync({ productId: product.id, storeId });
  return Number(answer?.total ?? 0) > 0;
}

/**
 * AC-SRC-019-01-01 to 01-07: the eligibility of one product for the results, with the reason when
 * it is not eligible. The admin search (showHidden) is not filtered at all.
 */
export async function eligibleAsync({
  product, customer = null, storeId = 1, showHidden = false, surface = 'search',
}) {
  if (showHidden === true) {
    return { eligible: true, showHidden: true, note: 'an admin search applies no eligibility rule' };
  }
  const reasons = [];
  if (product.deleted === true) reasons.push('the product is deleted');
  if (product.published !== true) reasons.push('the listing is not published');
  const now = new Date();
  if (product.availableStartDateTimeUtc && new Date(product.availableStartDateTimeUtc) > now) {
    reasons.push('the listing is not available yet');
  }
  if (product.availableEndDateTimeUtc && new Date(product.availableEndDateTimeUtc) < now) {
    reasons.push('the listing is no longer available');
  }
  const roles = customer?.roles ?? ['Guests'];
  if (product.subjectToAcl === true && (product.limitedToCustomerRoles ?? []).length > 0
    && !(product.limitedToCustomerRoles ?? []).some((r) => roles.includes(r))) {
    reasons.push('the listing is not open to this customer');
  }
  const { authorizedForStoreAsync } = await import('../../../core/store-mapping.js');
  if (!await authorizedForStoreAsync('Product', product, Number(storeId))) {
    reasons.push('the listing is not carried by this shop');
  }
  // the client rule: hide what cannot be bought
  const hideOutOfStock = await getSettingAsync('srcsettings.hideoutofstockinsearch', storeId);
  const alsoInLists = await getSettingAsync('srcsettings.applyeligibilitytocategorylists', storeId);
  const ruleApplies = hideOutOfStock === true
    && (surface === 'search' || alsoInLists === true);
  let sellable = null;
  if (ruleApplies) {
    sellable = await sellableAsync({ product, storeId });
    if (sellable !== true) reasons.push('the item cannot be bought now and the shop hides those');
  }
  return {
    eligible: reasons.length === 0,
    reasons,
    sellable,
    rule: 'BR-SRC-050',
    settings: {
      'srcsettings.hideoutofstockinsearch': hideOutOfStock ?? null,
      'srcsettings.applyeligibilitytocategorylists': alsoInLists ?? null,
    },
    ruleStated: hideOutOfStock !== undefined && hideOutOfStock !== null,
  };
}

/** The eligible rows of a list, with what was left out and why. */
export async function filterEligibleAsync({
  rows, customer = null, storeId = 1, showHidden = false, surface = 'search',
}) {
  const kept = [];
  const dropped = [];
  for (const product of rows) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await eligibleAsync({
      product, customer, storeId, showHidden, surface,
    });
    if (answer.eligible === true) kept.push(product);
    else dropped.push({ productId: product.id, reasons: answer.reasons });
  }
  return { rows: kept, dropped, storeId: Number(storeId) };
}

/**
 * AC-SRC-019-01-06: the native low-stock activity. When a product that manages stock falls to its
 * minimum and its activity is Unpublish, native code unpublishes it, so it leaves the results.
 * The CAT-002 host owns the product record; this is the check SRC asks it to make.
 */
export async function lowStockActivityAsync({ productId, storeId = 1 }) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const manages = Number(product.manageInventoryMethod ?? 0) === 1
    || product.manageInventoryMethod === 'ManageStock';
  if (!manages || product.lowStockActivity !== 'Unpublish') {
    return { ok: true, applied: false, lowStockActivity: product.lowStockActivity ?? 'Nothing' };
  }
  if (Number(product.stockQuantity ?? 0) > Number(product.minStockQuantity ?? 0)) {
    return { ok: true, applied: false, aboveMinimum: true };
  }
  // PRD-CAT-022 owns Product.Published, so the host applies the activity and SRC only asks
  const { lowStockUnpublishAsync } = await import('../../product-cat/services/moderation.js');
  const answer = await lowStockUnpublishAsync({ productId, storeId });
  return {
    ok: true, applied: answer.ok === true, through: 'PRD-CAT-022', answer,
  };
}

/** Who else may hide a product from the results, asked rather than assumed. */
export const eligibilityProvidersAsync = async () => providers('IC-SRC-02')
  .map((p) => ({ feature: p.feature, name: p.name }));
