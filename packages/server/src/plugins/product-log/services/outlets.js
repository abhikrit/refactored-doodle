// PRD-LOG-003 Pickup points and outlets: the outlet itself is the native StorePickupPoint of the
// bundled Pickup.PickupInStore plugin, and LOG adds only what nopCommerce has no field for.
//
// AC-LOG-003-03-01: an outlet is stored once, in the native table. The LOG extension (capacity
// flag, accepts-returns flag, free storage days, daily charge, printer) references it by
// StorePickupPointId, and closures are rows of their own, because StorePickupPoint has no active
// flag (AC-LOG-003-03-02: a removed outlet gets an open-ended closure, it is never deleted).
// BR-LOG-020: an outlet is offered only when it serves the destination area, is not closed on the
// expected arrival date, is not flagged full and - where a product carries a list - is allowed.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import {
  areaForAddressAsync, productDeliveryOptionAsync, SHIPPING_PERMISSION,
} from './coverage.js';

const pointRepo = () => repository('StorePickupPoint');
const extensionRepo = () => repository('OutletExtension');
const closureRepo = () => repository('OutletClosure');
const linkRepo = () => repository('PickupPointWarehouse');
const orderOutletRepo = () => repository('OrderOutlet');
const now = () => new Date().toISOString();
const lower = (value) => String(value ?? '').trim().toLowerCase();
const ids = (list) => (list ?? []).map(Number);

export const REMOVED_AT_SOURCE = 'Removed at source';

/* ============================================ the outlet itself =============== */

/**
 * AC-LOG-003-03-01: the outlet is saved once, as the native pickup point; the LOG extension is
 * saved beside it and references it.
 */
export async function saveOutletAsync({
  id = null, name, address1 = null, city = null, county = null, postalCode = null, countryId = null,
  openingHours = null, pickupFee = 0, latitude = null, longitude = null, transitDays = null,
  extension = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(SHIPPING_PERMISSION, customer)) {
    return {
      ok: false,
      denied: true,
      permission: SHIPPING_PERMISSION,
      message: `Access denied: ${SHIPPING_PERMISSION} is required.`,
      nothingChanged: true,
    };
  }
  if (!name) return { ok: false, message: 'an outlet carries a name', nothingChanged: true };
  const existing = id ? await pointRepo().getByIdAsync(Number(id)) : null;
  const native = {
    name,
    address1,
    city,
    county,
    district: county ?? city,
    zipPostalCode: postalCode,
    countryId: countryId === null ? null : Number(countryId),
    openingHours,
    pickupFee: Number(pickupFee ?? 0),
    latitude: latitude === null ? null : Number(latitude),
    longitude: longitude === null ? null : Number(longitude),
    transitDays: transitDays === null ? null : Number(transitDays),
    storeId: Number(storeId),
  };
  const point = existing
    ? await pointRepo().updateAsync({ ...existing, ...native })
    : await pointRepo().insertAsync({ ...native, createdOnUtc: now() });
  const saved = { ok: true, outlet: point, nativeEntity: 'StorePickupPoint', secondTable: false };
  if (extension) {
    const ext = await saveOutletExtensionAsync({
      pickupPointId: point.id, ...extension, customer, storeId,
    });
    saved.extension = ext.extension ?? null;
  }
  return saved;
}

export async function saveOutletExtensionAsync({
  pickupPointId, isFull = null, acceptsReturns = null, freeStorageDays = null, dailyCharge = null,
  networkPrinterAddress = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(SHIPPING_PERMISSION, customer)
    && !await authorizeAsync('Logistics.Core.Operations.CreateEditDelete', customer)) {
    return {
      ok: false, denied: true, permission: SHIPPING_PERMISSION, nothingChanged: true,
    };
  }
  const point = await pointRepo().getByIdAsync(Number(pickupPointId));
  if (!point) return { ok: false, message: 'no such outlet', nothingChanged: true };
  const existing = await extensionRepo().getOneAsync((e) => Number(e.pickupPointId) === Number(pickupPointId));
  const row = {
    pickupPointId: Number(pickupPointId),
    isFull: isFull === null ? (existing?.isFull ?? false) : isFull === true,
    acceptsReturns: acceptsReturns === null ? (existing?.acceptsReturns ?? false) : acceptsReturns === true,
    freeStorageDays: freeStorageDays === null ? (existing?.freeStorageDays ?? null) : Number(freeStorageDays),
    dailyCharge: dailyCharge === null ? (existing?.dailyCharge ?? null) : Number(dailyCharge),
    networkPrinterAddress: networkPrinterAddress ?? existing?.networkPrinterAddress ?? null,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await extensionRepo().updateAsync({ ...existing, ...row })
    : await extensionRepo().insertAsync({ ...row, createdOnUtc: now() });
  // AC-LOG-003-02-03 and 03-03/03-04: every change to an outlet's status is audited
  await auditAsync({
    event: 'AUD-LOG-011',
    area: 'LOG',
    feature: 'PRD-LOG-003',
    entity: 'OutletExtension',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: existing
      ? { isFull: existing.isFull === true, acceptsReturns: existing.acceptsReturns === true }
      : null,
    after: { isFull: saved.isFull === true, acceptsReturns: saved.acceptsReturns === true },
  });
  return {
    ok: true,
    extension: saved,
    ordersToFollowUp: saved.isFull === true || existing?.isFull !== saved.isFull
      ? await ordersForOutletAsync({ pickupPointId })
      : [],
  };
}

export const outletExtensionAsync = (pickupPointId) => extensionRepo()
  .getOneAsync((e) => Number(e.pickupPointId) === Number(pickupPointId));

/* ============================================ the closures ==================== */

/** AC-LOG-003-02-01 and 03-02: a closure, with no end date when the outlet is simply gone. */
export async function addClosureAsync({
  pickupPointId, fromUtc = null, toUtc = null, reason, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(SHIPPING_PERMISSION, customer)
    && !await authorizeAsync('Logistics.Core.Operations.CreateEditDelete', customer)) {
    return {
      ok: false, denied: true, permission: SHIPPING_PERMISSION, nothingChanged: true,
    };
  }
  const point = await pointRepo().getByIdAsync(Number(pickupPointId));
  if (!point) return { ok: false, message: 'no such outlet', nothingChanged: true };
  if (!reason) return { ok: false, message: 'a closure carries a reason', nothingChanged: true };
  const saved = await closureRepo().insertAsync({
    pickupPointId: Number(pickupPointId),
    fromUtc: fromUtc ?? now(),
    toUtc,
    reason,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-LOG-011',
    area: 'LOG',
    feature: 'PRD-LOG-003',
    entity: 'OutletClosure',
    entityId: saved.id,
    actor: customer?.email ?? 'system',
    storeId,
    before: null,
    after: { fromUtc: saved.fromUtc, toUtc: saved.toUtc, reason: saved.reason },
  });
  return {
    ok: true,
    closure: saved,
    openEnded: !saved.toUtc,
    ordersToFollowUp: await ordersForOutletAsync({ pickupPointId }),
  };
}

export async function endClosureAsync({ closureId, toUtc = null, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(SHIPPING_PERMISSION, customer)
    && !await authorizeAsync('Logistics.Core.Operations.CreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: SHIPPING_PERMISSION, nothingChanged: true };
  }
  const closure = await closureRepo().getByIdAsync(Number(closureId));
  if (!closure) return { ok: false, message: 'no such closure', nothingChanged: true };
  const saved = await closureRepo().updateAsync({ ...closure, toUtc: toUtc ?? now() });
  await auditAsync({
    event: 'AUD-LOG-011',
    area: 'LOG',
    feature: 'PRD-LOG-003',
    entity: 'OutletClosure',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: { toUtc: closure.toUtc ?? null },
    after: { toUtc: saved.toUtc },
  });
  return { ok: true, closure: saved };
}

export const closuresAsync = (pickupPointId) => closureRepo()
  .getAllAsync((c) => Number(c.pickupPointId) === Number(pickupPointId));

const closedOn = (closures, at) => closures.find((c) => {
  const from = c.fromUtc ? new Date(c.fromUtc) : null;
  const to = c.toUtc ? new Date(c.toUtc) : null;
  if (from && at < from) return false;
  if (to && at > to) return false;
  return true;
}) ?? null;

/* ============================================ the warehouse link ============== */

/** AC-LOG-003-03-03: the outlet is linked to the warehouse that supplies it, once, in LOG. */
export async function linkWarehouseAsync({
  pickupPointId, warehouseId, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(SHIPPING_PERMISSION, customer)) {
    return { ok: false, denied: true, permission: SHIPPING_PERMISSION, nothingChanged: true };
  }
  const point = await pointRepo().getByIdAsync(Number(pickupPointId));
  if (!point) return { ok: false, message: 'no such outlet', nothingChanged: true };
  const warehouse = await repository('Warehouse').getByIdAsync(Number(warehouseId));
  if (!warehouse) return { ok: false, message: 'no such warehouse', nothingChanged: true };
  const existing = await linkRepo().getOneAsync((l) => Number(l.pickupPointId) === Number(pickupPointId));
  const row = { pickupPointId: Number(pickupPointId), warehouseId: Number(warehouseId), storeId: Number(storeId) };
  const saved = existing
    ? await linkRepo().updateAsync({ ...existing, ...row })
    : await linkRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-LOG-011',
    area: 'LOG',
    feature: 'PRD-LOG-003',
    entity: 'PickupPointWarehouse',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: existing ? { warehouseId: existing.warehouseId } : null,
    after: { warehouseId: saved.warehouseId },
  });
  return {
    ok: true,
    link: saved,
    readBy: ['IC-LOG-06', 'PRD-SRC-004', 'PRD-SRC-018'],
    storedOnce: true,
  };
}

/* ============================================ the outlet list ================= */

/**
 * AC-LOG-003-01-01, 02-01, 02-02, AC-LOG-004-03-02: the outlets a shopper may choose, and the
 * ones that are withheld with the reason the chapter names.
 */
export async function outletsForAsync({
  address = {}, district = null, productIds = [], arrivalDate = null, returnsOnly = false,
  storeId = 1,
}) {
  const allowed = await getSettingAsync('shippingsettings.allowpickupinstore', storeId);
  if (allowed === false) {
    return {
      outlets: [],
      refused: [],
      offered: false,
      setting: 'shippingsettings.allowpickupinstore',
      reason: 'the shop does not offer collection',
    };
  }
  const where = district === null ? address : { ...address, county: address.county ?? district };
  const areas = await repository('ServiceArea')
    .getAllAsync((a) => Number(a.storeId ?? storeId) === Number(storeId));
  const area = await areaForAddressAsync({ address: where, storeId });
  // with no coverage area configured at all, coverage narrows nothing; once areas exist, an
  // address in none of them is served by no outlet (BR-LOG-020)
  const hasDestination = Boolean(where.county ?? where.district ?? where.countryId
    ?? where.postalCode ?? where.zipPostalCode ?? where.city);
  const coverageConfigured = areas.length > 0 && hasDestination;
  const at = arrivalDate ? new Date(arrivalDate) : new Date();
  const points = await pointRepo().getAllAsync((p) => Number(p.storeId ?? storeId) === Number(storeId));

  // where a product carries a list of allowed outlets, every product's list must allow it
  const lists = [];
  for (const productId of productIds) {
    // eslint-disable-next-line no-await-in-loop
    const option = await productDeliveryOptionAsync(productId);
    if (option && (option.allowedStorePickupPointIds ?? []).length > 0) {
      lists.push(ids(option.allowedStorePickupPointIds));
    }
  }

  const outlets = [];
  const refused = [];
  for (const point of points) {
    const reasons = [];
    const serving = area ? ids(area.servingStorePickupPointIds) : [];
    if (coverageConfigured && area === null) {
      reasons.push({ reason: 'the address is not in any coverage area, so no outlet serves it' });
    } else if (area !== null && serving.length > 0 && !serving.includes(Number(point.id))) {
      reasons.push({ reason: 'this outlet does not serve the destination area' });
    }
    // eslint-disable-next-line no-await-in-loop
    const extension = await outletExtensionAsync(point.id);
    if (extension?.isFull === true) {
      reasons.push({
        reason: 'the outlet cannot accept more parcels',
        messageKey: 'Log.OutletFull',
        message: resource('Log.OutletFull'),
      });
    }
    if (returnsOnly === true && extension?.acceptsReturns !== true) {
      reasons.push({ reason: 'this outlet does not accept returns' });
    }
    // eslint-disable-next-line no-await-in-loop
    const closures = await closuresAsync(point.id);
    const closure = closedOn(closures, at);
    if (closure) {
      reasons.push({
        reason: closure.reason === REMOVED_AT_SOURCE
          ? 'the outlet is closed with no end date'
          : 'the outlet is closed on the expected arrival date',
        messageKey: 'Log.OutletClosed',
        message: resource('Log.OutletClosed'),
        closure: { fromUtc: closure.fromUtc, toUtc: closure.toUtc ?? null, reason: closure.reason },
      });
    }
    if (lists.length > 0 && !lists.every((list) => list.includes(Number(point.id)))) {
      reasons.push({ reason: 'a product of this order does not allow collection at this outlet' });
    }
    // eslint-disable-next-line no-await-in-loop
    const link = await linkRepo().getOneAsync((l) => Number(l.pickupPointId) === Number(point.id));
    // eslint-disable-next-line no-await-in-loop
    const warehouse = link ? await repository('Warehouse').getByIdAsync(Number(link.warehouseId)) : null;
    const row = {
      id: point.id,
      name: point.name,
      address1: point.address1 ?? null,
      city: point.city ?? null,
      county: point.county ?? null,
      district: point.district ?? point.county ?? warehouse?.district ?? point.city ?? null,
      openingHours: point.openingHours ?? null,
      pickupFee: Number(point.pickupFee ?? 0),
      latitude: point.latitude ?? null,
      longitude: point.longitude ?? null,
      transitDays: point.transitDays ?? null,
      acceptsReturns: extension?.acceptsReturns === true,
      isFull: extension?.isFull === true,
      freeStorageDays: extension?.freeStorageDays ?? null,
      dailyCharge: extension?.dailyCharge ?? null,
      warehouseId: warehouse?.id ?? null,
      warehouseName: warehouse?.name ?? null,
      storeId: Number(storeId),
    };
    if (reasons.length === 0) outlets.push(row);
    else refused.push({ ...row, reasons, messageKey: reasons.find((r) => r.messageKey)?.messageKey ?? null });
  }
  const onMap = await getSettingAsync('shippingsettings.displaypickuppointsonmap', storeId);
  return {
    outlets,
    refused,
    offered: true,
    onMap: onMap === true,
    mapKeySetting: 'shippingsettings.googlemapsapikey',
    area: area === null ? null : { id: area.id, county: area.county ?? null },
    coverageConfigured,
    rule: 'BR-LOG-020',
  };
}

/* ============================================ the order's outlet ============== */

/**
 * AC-LOG-003-01-02: the chosen outlet is stored against the order, because the native order
 * keeps only a copy of the outlet address.
 */
export async function recordOrderOutletAsync({ orderId, pickupPointId, storeId = 1 }) {
  const point = await pointRepo().getByIdAsync(Number(pickupPointId));
  if (!point) return { ok: false, message: 'no such outlet' };
  const existing = await orderOutletRepo().getOneAsync((r) => Number(r.orderId) === Number(orderId));
  const row = {
    orderId: Number(orderId), pickupPointId: Number(pickupPointId), storeId: Number(storeId),
  };
  const saved = existing
    ? await orderOutletRepo().updateAsync({ ...existing, ...row })
    : await orderOutletRepo().insertAsync({ ...row, createdOnUtc: now() });
  return {
    ok: true,
    orderOutlet: saved,
    from: 'the SelectedPickupPoint generic attribute',
    nativeOrderKeeps: 'Order.PickupAddressId (a copy of the address)',
  };
}

export const orderOutletAsync = (orderId) => orderOutletRepo()
  .getOneAsync((r) => Number(r.orderId) === Number(orderId));

/** AC-LOG-003-02-03: the orders already placed for an outlet, for operations to follow up. */
export async function ordersForOutletAsync({ pickupPointId }) {
  const rows = await orderOutletRepo().getAllAsync((r) => Number(r.pickupPointId) === Number(pickupPointId));
  const out = [];
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    const order = await repository('Order').getByIdAsync(Number(row.orderId));
    if (order) {
      out.push({
        orderId: order.id,
        orderNumber: order.orderNumber,
        customerEmail: order.customerEmail ?? null,
        stage: order.stage ?? null,
      });
    }
  }
  return out;
}

/** The outlets of a store with their extension, for the admin list. */
export async function allOutletsAsync({ storeId = 1 } = {}) {
  const points = await pointRepo().getAllAsync((p) => Number(p.storeId ?? storeId) === Number(storeId));
  const out = [];
  for (const point of points) {
    // eslint-disable-next-line no-await-in-loop
    const extension = await outletExtensionAsync(point.id);
    // eslint-disable-next-line no-await-in-loop
    const closures = await closuresAsync(point.id);
    // eslint-disable-next-line no-await-in-loop
    const link = await linkRepo().getOneAsync((l) => Number(l.pickupPointId) === Number(point.id));
    out.push({
      ...point,
      lower: lower(point.name),
      isFull: extension?.isFull === true,
      acceptsReturns: extension?.acceptsReturns === true,
      freeStorageDays: extension?.freeStorageDays ?? null,
      dailyCharge: extension?.dailyCharge ?? null,
      networkPrinterAddress: extension?.networkPrinterAddress ?? null,
      warehouseId: link?.warehouseId ?? null,
      closures: closures.map((c) => ({
        id: c.id, fromUtc: c.fromUtc, toUtc: c.toUtc ?? null, reason: c.reason,
      })),
      closedNow: Boolean(closedOn(closures, new Date())),
    });
  }
  return out;
}
