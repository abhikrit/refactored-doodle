// The warehouse register of PRD-INV-002, as far as the features of other modules need it now.
//
// IC-INV-05 is the read-only contract through which PRD-SRC-004, PRD-LOG-002 and PRD-LOG-008 get
// a warehouse's code, address and coordinates (AC-INV-002-02-03 and 02-04). PRD-INV-002 itself -
// the admin screens, the warehouse extension fields and their acceptance criteria - is built in
// the INV session; what is here is the contract and the register it reads, so that the features
// that depend on it are not blocked and do not read INV's tables themselves.

import { repository } from '../../../core/repository.js';
import { registerProvider } from '../../../core/providers.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';

const warehouseRepo = () => repository('Warehouse');
const extensionRepo = () => repository('WarehouseExtension');

export const FACILITY_TYPES = ['Warehouse', 'Outlet', 'Hub', 'Store'];

/** Everything IC-INV-05 says a caller may read about a warehouse. */
export async function warehousesAsync({ storeId = 1 } = {}) {
  const rows = await warehouseRepo().getAllAsync((w) => w.deleted !== true);
  const out = [];
  for (const warehouse of rows) {
    // eslint-disable-next-line no-await-in-loop
    const address = warehouse.addressId
      ? await repository('Address').getByIdAsync(Number(warehouse.addressId))
      : null;
    // BR-INV-010: the code and the coordinates come from the extension row
    // eslint-disable-next-line no-await-in-loop
    const extension = await extensionRepo()
      .getOneAsync((e) => Number(e.warehouseId) === Number(warehouse.id));
    const latitude = extension?.latitude ?? warehouse.latitude ?? null;
    const longitude = extension?.longitude ?? warehouse.longitude ?? null;
    out.push({
      id: warehouse.id,
      name: warehouse.name,
      code: extension?.code ?? warehouse.code ?? null,
      facilityType: extension?.facilityType ?? null,
      district: warehouse.district ?? address?.stateProvince ?? null,
      city: warehouse.city ?? address?.city ?? null,
      addressId: warehouse.addressId ?? null,
      latitude,
      longitude,
      hasCoordinates: latitude !== null && latitude !== undefined
        && longitude !== null && longitude !== undefined,
      storeId: warehouse.storeId ?? Number(storeId),
    });
  }
  return out;
}

/**
 * AC-INV-002-02-01, 02-02 and 02-03: the warehouse a staff member saves. The code and the
 * coordinates live in the WarehouseExtension table, not in the native Warehouse or Address rows
 * (BR-INV-010), and the code is unique in the installation.
 */
export async function saveWarehouseAsync({
  id = null, name, code, latitude = null, longitude = null, facilityType = 'Warehouse',
  addressId = null, adminComment = null, customer = null, storeId = 1, system = false,
}) {
  // the native permission of the warehouse pages in 5.00.1 (INV chapter section 4)
  if (!system && !await authorizeAsync('Configuration.ManageShippingSettings', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Configuration.ManageShippingSettings',
      message: 'You do not have the permission for this.',
    };
  }
  if (!name) return { ok: false, message: 'a warehouse has a name', nothingChanged: true };
  const trimmed = code === null || code === undefined ? '' : String(code).trim();
  const clash = trimmed === ''
    ? null
    : await extensionRepo().getOneAsync((e) => e.code === trimmed
      && Number(e.warehouseId) !== Number(id ?? -1));
  if (trimmed === '' || clash) {
    return {
      ok: false,
      messageKey: 'Inv.WarehouseCodeDuplicate',
      message: resource('Inv.WarehouseCodeDuplicate'),
      nothingChanged: true,
      rule: 'BR-INV-010',
    };
  }
  const hasCoordinates = latitude !== null && latitude !== undefined
    && longitude !== null && longitude !== undefined;
  if (hasCoordinates
    && (Number.isNaN(Number(latitude)) || Number.isNaN(Number(longitude))
      || Number(latitude) < -90 || Number(latitude) > 90
      || Number(longitude) < -180 || Number(longitude) > 180)) {
    return {
      ok: false,
      messageKey: 'Inv.CoordinatesInvalid',
      message: resource('Inv.CoordinatesInvalid'),
      nothingChanged: true,
    };
  }
  const existing = id === null ? null : await warehouseRepo().getByIdAsync(Number(id));
  // the native row keeps only what 5.00.1 holds: name, admin comment and the address
  const native = existing
    ? await warehouseRepo().updateAsync({
      ...existing, name, adminComment, addressId: addressId ?? existing.addressId ?? null,
    })
    : await warehouseRepo().insertAsync({
      name, adminComment, addressId, storeId: Number(storeId),
    });
  const extension = await extensionRepo()
    .getOneAsync((e) => Number(e.warehouseId) === Number(native.id));
  const row = {
    warehouseId: native.id,
    code: trimmed,
    latitude: hasCoordinates ? Number(latitude) : null,
    longitude: hasCoordinates ? Number(longitude) : null,
    facilityType,
    storeId: Number(storeId),
  };
  const saved = extension
    ? await extensionRepo().updateAsync({ ...extension, ...row })
    : await extensionRepo().insertAsync(row);
  await auditAsync({
    event: 'AUD-INV-003',
    area: 'INV',
    feature: 'PRD-INV-002',
    entity: 'WarehouseExtension',
    entityId: saved.id,
    actor: customer?.email ?? 'the system',
    storeId,
    before: extension ?? null,
    after: row,
    note: 'warehouse code and coordinates saved',
  });
  return {
    ok: true,
    warehouse: {
      id: native.id,
      name: native.name,
      code: saved.code,
      latitude: saved.latitude,
      longitude: saved.longitude,
      facilityType: saved.facilityType,
      addressId: native.addressId ?? null,
    },
    storedIn: 'WarehouseExtension',
    nativeRowKeeps: ['Name', 'AdminComment', 'AddressId'],
    rule: 'BR-INV-010',
    readableThrough: 'IC-INV-05',
  };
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
