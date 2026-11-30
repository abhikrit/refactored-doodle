// IC-LOG-06: the delivery data other modules read. PRD-LOG-003 owns the outlets and their
// warehouse links; PRD-LOG-005 owns the delivery window and its cache.
//
// GetDeliveryWindow reads the DeliveryWindowCache only (IC-LOG-06), so a listing page with many
// cards reads one precomputed row per product and never calls a shipping-rate engine per card
// (AC-SRC-018-01-05). The LOG features themselves are built in the LOG session; what is here is
// the contract and the data it reads, so the features that depend on it are not blocked.

import { repository } from '../../../core/repository.js';
import { registerProvider } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';

const now = () => new Date().toISOString();
const cacheRepo = () => repository('DeliveryWindowCache');
const linkRepo = () => repository('PickupPointWarehouse');

/** The outlets of a store, with the warehouse each one is served from (PRD-LOG-003). */
export async function outletsAsync({ storeId = 1, district = null } = {}) {
  const points = await repository('StorePickupPoint').getAllAsync(() => true);
  const links = await linkRepo().getAllAsync(() => true);
  const out = [];
  for (const point of points) {
    const link = links.find((l) => Number(l.pickupPointId) === Number(point.id));
    // eslint-disable-next-line no-await-in-loop
    const warehouse = link ? await repository('Warehouse').getByIdAsync(Number(link.warehouseId)) : null;
    const where = point.district ?? warehouse?.district ?? point.city ?? null;
    if (district !== null && String(where ?? '').toLowerCase() !== String(district).toLowerCase()) continue;
    out.push({
      id: point.id,
      name: point.name,
      city: point.city ?? null,
      district: where,
      openingHours: point.openingHours ?? null,
      warehouseId: warehouse?.id ?? null,
      warehouseName: warehouse?.name ?? null,
      storeId: Number(storeId),
    });
  }
  return out;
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

/** Whether a product can be fulfilled a given way in an area. */
export async function serviceableAsync({
  productId, district = null, option = null, storeId = 1,
}) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { serviceable: false, reason: 'no such product' };
  if (option === 'pickup') {
    const allowed = await getSettingAsync('shippingsettings.allowpickupinstore', storeId);
    if (allowed === false) {
      return { serviceable: false, reason: 'the shop does not offer collection', setting: 'shippingsettings.allowpickupinstore' };
    }
    const outlets = await outletsAsync({ storeId, district });
    const withStock = [];
    const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
    for (const outlet of outlets) {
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
      reason: withStock.length > 0 ? null : 'no outlet in that area holds it',
    };
  }
  if (option === 'delivery' || option === null) {
    return {
      serviceable: product.isShipEnabled !== false,
      reason: product.isShipEnabled === false ? 'this item is not shipped' : null,
    };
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
