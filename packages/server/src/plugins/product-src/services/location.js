// PRD-SRC-004 location and delivery-option discovery, and PRD-SRC-018 the delivery promise on a
// listing card.
//
// BR-SRC-020: a product's location is the warehouses that hold sellable stock of it; the district
// is the address field the client names; nearby pickup is the outlets linked to such warehouses;
// distance is the great-circle distance in kilometres. The warehouses come from PRD-INV-002
// through IC-INV-05 and the outlets and windows from PRD-LOG-003 and PRD-LOG-005 through
// IC-LOG-06 - SRC reads neither module's tables.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { resource } from '../../../core/messages.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { distanceKm } from '../../product-inv/services/warehouses.js';

const lower = (value) => String(value ?? '').trim().toLowerCase();

/** The warehouse register, through its contract. */
export async function warehousesAsync({ storeId = 1 }) {
  const [host] = providers('IC-INV-05');
  if (!host) {
    return {
      installed: false,
      warehouses: [],
      owner: 'PRD-INV-002',
      note: 'the warehouse register of PRD-INV-002 is not installed in this wave, so no location filter can be applied',
    };
  }
  const answer = await host.fn({ operation: 'GetWarehouses', storeId });
  return { installed: true, warehouses: answer?.warehouses ?? [], owner: host.feature };
}

/** The outlets, through the delivery-data contract. */
export async function outletsAsync({ storeId = 1, district = null }) {
  const [host] = providers('IC-LOG-06');
  if (!host) {
    return {
      installed: false,
      outlets: [],
      owner: 'PRD-LOG-003',
      note: 'the outlet register of PRD-LOG-003 is not installed in this wave',
    };
  }
  const answer = await host.fn({ operation: 'GetOutlets', storeId, district });
  return { installed: true, outlets: answer?.outlets ?? [], owner: host.feature };
}

/** Where one product has sellable stock: the warehouses, their districts and their outlets. */
export async function productLocationsAsync({ productId, storeId = 1 }) {
  const register = await warehousesAsync({ storeId });
  if (register.installed !== true) return { ...register, locations: [] };
  const { warehouseStockAsync } = await import('../../product-inv/services/warehouses.js');
  const outlets = await outletsAsync({ storeId });
  const locations = [];
  for (const warehouse of register.warehouses) {
    // eslint-disable-next-line no-await-in-loop
    const stock = await warehouseStockAsync({ productId, warehouseId: warehouse.id, storeId });
    if (stock <= 0) continue;
    locations.push({
      warehouseId: warehouse.id,
      warehouseName: warehouse.name,
      district: warehouse.district,
      latitude: warehouse.latitude,
      longitude: warehouse.longitude,
      hasCoordinates: warehouse.hasCoordinates,
      sellable: stock,
      outlets: outlets.outlets.filter((o) => Number(o.warehouseId) === Number(warehouse.id)),
    });
  }
  return { installed: true, locations, owner: register.owner };
}

/** The districts a shopper may choose, from the warehouses that hold stock. */
export async function districtsAsync({ storeId = 1 }) {
  const register = await warehousesAsync({ storeId });
  const field = await getSettingAsync('srcsettings.districtaddressfield', storeId);
  return {
    installed: register.installed,
    districts: [...new Set(register.warehouses.map((w) => w.district).filter(Boolean))].sort(),
    addressField: field ?? null,
    addressFieldStated: Boolean(field),
    note: field
      ? null
      : 'which address field is the district is a client value with no default (srcsettings.districtaddressfield); the warehouse district is used until one is set',
  };
}

/**
 * AC-SRC-004-02-02: the distance filter needs a point to measure from. Without one the filter is
 * not applied and the shopper is asked for a district.
 */
export function locationNeeded() {
  return {
    applied: false,
    messageKey: 'Src.LocationNeeded',
    message: resource('Src.LocationNeeded'),
  };
}

/**
 * BR-SRC-012: the district, distance, delivery-option and nearby-pickup filters are one IC-SRC-02
 * provider registered as an IC-CAT-04 search contributor. It is never asked for an admin search.
 */
export function registerLocationContributor() {
  return registerProvider('IC-CAT-04', {
    area: 'SRC',
    feature: 'PRD-SRC-004',
    name: 'district, distance, delivery option and nearby pickup',
    kind: 'search-contributor',
    contract: 'IC-SRC-02',
    fn: async ({
      query, searchContext, showHidden, storeId = 1,
    }) => {
      if (showHidden === true || !searchContext) return { query };
      const enabled = await getSettingAsync('srcsettings.locationfacetenabled', storeId);
      if (enabled !== true) return { query };
      const {
        district, radiusKm, latitude, longitude, deliveryOption, outletId,
      } = searchContext;
      if (!district && !radiusKm && !deliveryOption && !outletId) return { query };

      const register = await warehousesAsync({ storeId });
      if (register.installed !== true) return { query, note: register.note };
      const { warehouseStockAsync } = await import('../../product-inv/services/warehouses.js');
      const outlets = await outletsAsync({ storeId });
      const from = latitude !== null && latitude !== undefined
        && longitude !== null && longitude !== undefined
        ? { latitude: Number(latitude), longitude: Number(longitude) }
        : null;

      const kept = [];
      const distances = new Map();
      for (const product of query) {
        let matches = false;
        let nearest = null;
        for (const warehouse of register.warehouses) {
          if (district && lower(warehouse.district) !== lower(district)) continue;
          if (outletId) {
            const outlet = outlets.outlets.find((o) => Number(o.id) === Number(outletId));
            if (!outlet || Number(outlet.warehouseId) !== Number(warehouse.id)) continue;
          }
          let km = null;
          if (radiusKm) {
            if (!from || warehouse.hasCoordinates !== true) continue;
            km = distanceKm(from, { latitude: warehouse.latitude, longitude: warehouse.longitude });
            if (km === null || km > Number(radiusKm)) continue;
          }
          // eslint-disable-next-line no-await-in-loop
          const stock = await warehouseStockAsync({ productId: product.id, warehouseId: warehouse.id, storeId });
          if (stock <= 0) continue;
          matches = true;
          if (km !== null && (nearest === null || km < nearest)) nearest = km;
        }
        if (deliveryOption) {
          const [log] = providers('IC-LOG-06');
          if (log) {
            // eslint-disable-next-line no-await-in-loop
            const answer = await log.fn({
              operation: 'IsServiceable',
              productId: product.id,
              district: district ?? null,
              option: deliveryOption,
              storeId,
            });
            if (answer?.serviceable !== true) continue;
            if (!district && !radiusKm && !outletId) matches = true;
          }
        }
        if (matches) {
          kept.push(product);
          if (nearest !== null) distances.set(Number(product.id), nearest);
        }
      }
      if (searchContext.sort === 'distance' && distances.size > 0) {
        return {
          query: kept.sort((a, b) => (distances.get(Number(a.id)) ?? Infinity)
            - (distances.get(Number(b.id)) ?? Infinity)),
          ordered: true,
          sort: 'distance',
          distances: Object.fromEntries(distances),
        };
      }
      return { query: kept, distances: Object.fromEntries(distances) };
    },
  });
}

/* ============================================== SRC-018 the card promise ====== */

/**
 * AC-SRC-018-01-01 to 01-05: what a product card shows about delivery. The window is read from
 * the PRD-LOG-005 cache through IC-LOG-06, one read per product and never a rate call per card;
 * a product with no window shows no delivery text.
 */
export async function cardPromiseAsync({
  productIds = [], district = null, storeId = 1,
}) {
  const [log] = providers('IC-LOG-06');
  const rows = [];
  if (!log) {
    return {
      installed: false,
      owner: 'PRD-LOG-005',
      cards: productIds.map((id) => ({ productId: Number(id), window: null, pickup: null })),
      note: 'the delivery data of PRD-LOG-005 is not installed in this wave, so the cards show no delivery text',
    };
  }
  const outlets = await outletsAsync({ storeId, district });
  const { warehouseStockAsync } = await import('../../product-inv/services/warehouses.js');
  for (const productId of productIds) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await log.fn({
      operation: 'GetDeliveryWindow', productId, district, storeId,
    });
    const window_ = answer?.window ?? null;
    let pickup = null;
    for (const outlet of outlets.outlets) {
      if (!outlet.warehouseId) continue;
      // eslint-disable-next-line no-await-in-loop
      const stock = await warehouseStockAsync({ productId, warehouseId: outlet.warehouseId, storeId });
      if (stock > 0) {
        pickup = {
          messageKey: 'Src.PickupAvailable',
          message: resource('Src.PickupAvailable'),
          outletId: outlet.id,
          outletName: outlet.name,
        };
        break;
      }
    }
    rows.push({
      productId: Number(productId),
      window: window_,
      deliveryText: window_?.text ?? null,
      pickup,
      widgetZone: 'productbox_addinfo_middle',
      fromCache: window_?.fromCache === true,
    });
  }
  return {
    installed: true,
    owner: log.feature,
    cards: rows,
    reads: rows.length,
    note: 'one cache read per product: the window comes from the PRD-LOG-005 cache, not from a rate call per card',
  };
}
