// The warehouse register of PRD-INV-002, as far as the features of other modules need it now.
//
// IC-INV-05 is the read-only contract through which PRD-SRC-004, PRD-LOG-002 and PRD-LOG-008 get
// a warehouse's code, address and coordinates (AC-INV-002-02-03 and 02-04). PRD-INV-002 itself -
// the admin screens, the warehouse extension fields and their acceptance criteria - is built in
// the INV session; what is here is the contract and the register it reads, so that the features
// that depend on it are not blocked and do not read INV's tables themselves.

import { repository } from '../../../core/repository.js';
import { registerProvider } from '../../../core/providers.js';

const warehouseRepo = () => repository('Warehouse');

/** Everything IC-INV-05 says a caller may read about a warehouse. */
export async function warehousesAsync({ storeId = 1 } = {}) {
  const rows = await warehouseRepo().getAllAsync((w) => w.deleted !== true);
  const out = [];
  for (const warehouse of rows) {
    // eslint-disable-next-line no-await-in-loop
    const address = warehouse.addressId
      ? await repository('Address').getByIdAsync(Number(warehouse.addressId))
      : null;
    out.push({
      id: warehouse.id,
      name: warehouse.name,
      code: warehouse.code ?? null,
      district: warehouse.district ?? address?.stateProvince ?? null,
      city: warehouse.city ?? address?.city ?? null,
      latitude: warehouse.latitude ?? null,
      longitude: warehouse.longitude ?? null,
      hasCoordinates: warehouse.latitude !== null && warehouse.latitude !== undefined
        && warehouse.longitude !== null && warehouse.longitude !== undefined,
      storeId: warehouse.storeId ?? Number(storeId),
    });
  }
  return out;
}

/** The sellable quantity of one product in one warehouse, asked of the product host. */
export async function warehouseStockAsync({ productId, warehouseId, storeId = 1 }) {
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const answer = await getTotalStockQuantityAsync({ productId, warehouseId, storeId });
  return Number(answer?.total ?? 0);
}

/** IC-INV-05: read only, and a warehouse with no coordinates is returned without them. */
export function registerWarehouseContract() {
  return registerProvider('IC-INV-05', {
    area: 'INV',
    feature: 'PRD-INV-002',
    name: 'warehouse code, address and coordinates (read only)',
    fn: async ({ operation = 'GetWarehouses', warehouseId = null, storeId = 1 } = {}) => {
      const rows = await warehousesAsync({ storeId });
      if (operation === 'GetWarehouse') {
        return { warehouse: rows.find((w) => Number(w.id) === Number(warehouseId)) ?? null };
      }
      return { warehouses: rows };
    },
  });
}

/** Great-circle distance in kilometres, as BR-SRC-020 defines it. */
export function distanceKm(from, to) {
  if (!from || !to) return null;
  const radians = (degrees) => (Number(degrees) * Math.PI) / 180;
  const earth = 6371;
  const dLat = radians(to.latitude - from.latitude);
  const dLon = radians(to.longitude - from.longitude);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(radians(from.latitude)) * Math.cos(radians(to.latitude)) * Math.sin(dLon / 2) ** 2;
  return Math.round(earth * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 10) / 10;
}
