// IC-LOG-06: the delivery data other modules read. PRD-LOG-003 owns the outlets and their
// warehouse links; PRD-LOG-004 owns serviceability; PRD-LOG-005 owns the delivery window and its
// cache.
//
// GetDeliveryWindow reads the DeliveryWindowCache only (IC-LOG-06), so a listing page with many
// cards reads one precomputed row per product and never calls a shipping-rate engine per card
// (AC-SRC-018-01-05). The outlet list and the serviceability answer are the PRD-LOG-003 and
// PRD-LOG-004 services themselves (AC-LOG-004-03-05: the same rule as the delivery step), so
// there is one rule and one source.

import { repository } from '../../../core/repository.js';
import { registerProvider } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';

const now = () => new Date().toISOString();
const cacheRepo = () => repository('DeliveryWindowCache');

/** The outlets of a store, with the warehouse each one is served from (PRD-LOG-003). */
export async function outletsAsync({
  storeId = 1, district = null, address = {}, productIds = [], arrivalDate = null,
  returnsOnly = false,
} = {}) {
  const { outletsForAsync } = await import('./outlets.js');
  const answer = await outletsForAsync({
    address, district, productIds, arrivalDate, returnsOnly, storeId,
  });
  return answer.outlets;
}

/** The same list with the outlets that were withheld and why (BR-LOG-020). */
export async function outletsWithRefusalsAsync(args = {}) {
  const { outletsForAsync } = await import('./outlets.js');
  return outletsForAsync(args);
}

/** The window PRD-LOG-005 precomputed for a product and a district, or the store default. */
export async function deliveryWindowAsync({ productId, district = null, storeId = 1 }) {
  const rows = await cacheRepo().getAllAsync((r) => Number(r.productId) === Number(productId)
    && Number(r.storeId ?? storeId) === Number(storeId));
  const exact = district === null
    ? null
    : rows.find((r) => String(r.district ?? '').toLowerCase() === String(district).toLowerCase());
  const fallback = rows.find((r) => r.district === null || r.district === undefined);
  const row = exact ?? fallback ?? null;
  if (!row) return null;
  return {
    productId: Number(productId),
    district: row.district ?? null,
    earliestDays: row.earliestDays ?? null,
    latestDays: row.latestDays ?? null,
    text: row.text
      ?? (row.earliestDays === row.latestDays
        ? `Delivery in ${row.latestDays} day(s)`
        : `Delivery in ${row.earliestDays} to ${row.latestDays} days`),
    computedOnUtc: row.computedOnUtc ?? null,
    fromCache: true,
  };
}

/** Writing the cache is PRD-LOG-005's own task; this is the entry other code uses. */
export async function writeDeliveryWindowAsync({
  productId, district = null, earliestDays, latestDays, text = null, storeId = 1,
}) {
  const existing = await cacheRepo().getOneAsync((r) => Number(r.productId) === Number(productId)
    && String(r.district ?? '') === String(district ?? ''));
  const row = {
    productId: Number(productId),
    district,
    earliestDays: Number(earliestDays),
    latestDays: Number(latestDays),
    text,
    computedOnUtc: now(),
    storeId: Number(storeId),
  };
  return existing
    ? cacheRepo().updateAsync({ ...existing, ...row })
    : cacheRepo().insertAsync(row);
}

/**
 * Whether a product can be fulfilled a given way in an area. The service-level and outlet rules
 * are PRD-LOG-004's (BR-LOG-020); what is added here is the stock question a collection asks,
 * because an outlet can only hand over what its warehouse holds.
 */
export async function serviceableAsync({
  productId, district = null, address = {}, option = null, shippingMethodId = null,
  vendorIds = [], storeId = 1, arrivalDate = null,
}) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { serviceable: false, reason: 'no such product' };
  const { isServiceableAsync } = await import('./coverage.js');
  if (option === 'pickup') {
    const allowed = await getSettingAsync('shippingsettings.allowpickupinstore', storeId);
    if (allowed === false) {
      return {
        serviceable: false,
        reason: 'the shop does not offer collection',
        setting: 'shippingsettings.allowpickupinstore',
      };
    }
    const covered = await isServiceableAsync({
      address, district, productIds: [Number(productId)], option: 'pickup', storeId, arrivalDate,
    });
    const withStock = [];
    const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
    for (const outlet of covered.outlets ?? []) {
      if (!outlet.warehouseId) continue;
      // eslint-disable-next-line no-await-in-loop
      const stock = await getTotalStockQuantityAsync({
        productId, warehouseId: outlet.warehouseId, storeId,
      });
      if (Number(stock?.total ?? 0) > 0) withStock.push(outlet);
    }
    return {
      serviceable: withStock.length > 0,
      outlets: withStock,
      refused: covered.refused ?? [],
      reason: withStock.length > 0 ? null : (covered.reason ?? 'no outlet in that area holds it'),
      messageKey: withStock.length > 0 ? null : (covered.messageKey ?? null),
      rule: 'BR-LOG-020',
    };
  }
  if (option === 'delivery' || option === null) {
    if (product.isShipEnabled === false) {
      return { serviceable: false, reason: 'this item is not shipped' };
    }
    const areas = await repository('ServiceArea').getAllAsync(() => true);
    if (areas.length === 0) {
      // no coverage area is configured, so nothing narrows the native rules
      return { serviceable: true, reason: null, coverageConfigured: false };
    }
    const covered = await isServiceableAsync({
      address,
      district,
      shippingMethodId,
      vendorIds: vendorIds.length > 0 ? vendorIds : (product.vendorId ? [product.vendorId] : []),
      productIds: [Number(productId)],
      option: 'delivery',
      storeId,
    });
    return { ...covered, coverageConfigured: true };
  }
  return { serviceable: false, reason: `${option} is not a delivery option this shop knows` };
}

/** IC-LOG-06, with the four operations the contract names. */
export function registerDeliveryDataContract() {
  return registerProvider('IC-LOG-06', {
    area: 'LOG',
    feature: 'PRD-LOG-003 and PRD-LOG-005',
    name: 'delivery data: GetDeliveryEstimate, GetOutlets, IsServiceable, GetDeliveryWindow',
    fn: async ({ operation, ...args }) => {
      switch (operation) {
        case 'GetOutlets': return { outlets: await outletsAsync(args) };
        case 'GetDeliveryWindow': return { window: await deliveryWindowAsync(args) };
        case 'IsServiceable': return serviceableAsync(args);
        case 'GetDeliveryEstimate': {
          const { estimateAsync } = await import('./estimates.js');
          return estimateAsync(args);
        }
        default: return { ok: false, message: `IC-LOG-06 has no operation ${operation}` };
      }
    },
  });
}
