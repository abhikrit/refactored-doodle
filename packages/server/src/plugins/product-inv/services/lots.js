// PRD-INV-009 Batch and lot tracking, PRD-INV-010 Serial number tracking and PRD-INV-011 Expiry
// management.
//
// BR-INV-070: lots are recorded for products with ManageInventoryMethod ManageStock only. Lot
// quantity rises at receipt and falls at shipment, disposal or adjustment, and the shipment
// allocation is captured through IC-INV-07 (Capture before the shipment insert, Confirm after).
// BR-INV-071: the unsellable statuses are Quarantine, Blocked, Expired and Recalled; the INV
// sellable-stock provider (IC-INV-04), called by the CAT-002 GetTotalStockQuantityAsync override
// (decision OVR-REG), subtracts their quantity.
// BR-INV-080: a serial-tracked product needs exactly one distinct serial number per unit at
// receipt and at shipment, and a serial number is unique per product.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider, registerActionFilter } from '../../../core/providers.js';
import { subscribe } from '../../../core/events.js';
import { isEnabledAsync } from '../../product-plt/services/registry.js';
import { STOCK_VIEW, INVENTORY_METHOD, postMovementAsync, saveReasonAsync } from './stock.js';
import { LOTS_EDIT } from './warehouse-ops.js';

const now = () => new Date().toISOString();
const DAY = 86400000;
const lotRepo = () => repository('Lot');
const custodyRepo = () => repository('LotCustodyEvent');
const allocationRepo = () => repository('LotAllocation');
const serialRepo = () => repository('SerialNumber');
const serialEventRepo = () => repository('SerialNumberEvent');
const captureRepo = () => repository('ShipmentCapture');
const exceptionRepo = () => repository('CaptureException');
const productRepo = () => repository('Product');

export const SERIALS_EDIT = 'Inventory.Core.Serials.CreateEditDelete';

/** SM-INV-07 */
export const LOT_STATE = {
  Quarantine: 'Quarantine',
  Released: 'Released',
  Blocked: 'Blocked',
  Expired: 'Expired',
  Recalled: 'Recalled',
};

/** BR-INV-071 */
export const UNSELLABLE_LOT_STATES = [
  LOT_STATE.Quarantine, LOT_STATE.Blocked, LOT_STATE.Expired, LOT_STATE.Recalled,
];

/** SM-INV-08 */
export const SERIAL_STATE = {
  InStock: 'InStock', Shipped: 'Shipped', WrittenOff: 'WrittenOff',
};

/** SM-INV-10 */
export const CAPTURE_STATE = {
  Open: 'Open', Confirmed: 'Confirmed', Cancelled: 'Cancelled', Expired: 'Expired',
};

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ======================================= the lot register =========================== */

/**
 * AC-INV-009-01-02: lot tracking is only for a product that manages stock as a whole, because
 * the native cart checks a combination's own quantity and not GetTotalStockQuantityAsync.
 */
export async function setLotTrackedAsync({
  productId, lotTracked = true, serialTracked = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return denied('Catalog.ProductsCreateEditDelete');
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const method = product.manageInventoryMethod ?? INVENTORY_METHOD.DontManageStock;
  if ((lotTracked === true || serialTracked === true) && method !== INVENTORY_METHOD.ManageStock) {
    return {
      ok: false,
      refused: true,
      message: 'lot and serial tracking need a product that manages stock as a whole, because the native cart checks a combination quantity directly',
      manageInventoryMethod: method,
      nothingChanged: true,
      rule: 'BR-INV-070',
    };
  }
  const saved = await productRepo().updateAsync({
    ...product,
    lotTracked: lotTracked === null ? product.lotTracked ?? false : lotTracked === true,
    serialTracked: serialTracked === null
      ? product.serialTracked ?? false
      : serialTracked === true,
  });
  return {
    ok: true,
    product: {
      id: saved.id, lotTracked: saved.lotTracked === true, serialTracked: saved.serialTracked === true,
    },
    storeId: Number(storeId),
  };
}

/** AC-INV-009-01-01: the lot a receipt creates or adds to. */
export async function recordLotAsync({
  productId, warehouseId, lotNumber, manufactureDateUtc = null, expiryDateUtc = null,
  quantity = 0, inspectionRequired = null, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(LOTS_EDIT, customer)) return denied(LOTS_EDIT);
  if (!lotNumber || !manufactureDateUtc || !expiryDateUtc) {
    return {
      ok: false,
      messageKey: 'Inv.LotRequired',
      message: resource('Inv.LotRequired'),
      nothingChanged: true,
    };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const needsInspection = inspectionRequired === null
    ? (await getSettingAsync('inv.lotinspectionrequired', storeId)) === true
    : inspectionRequired === true;
  const existing = await lotRepo().getOneAsync((l) => Number(l.productId) === Number(productId)
    && Number(l.warehouseId) === Number(warehouseId)
    && l.lotNumber === lotNumber);
  const row = {
    productId: Number(productId),
    warehouseId: Number(warehouseId),
    lotNumber,
    manufactureDateUtc,
    expiryDateUtc,
    quantity: Number(existing?.quantity ?? 0) + Number(quantity),
    status: existing?.status ?? (needsInspection ? LOT_STATE.Quarantine : LOT_STATE.Released),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await lotRepo().updateAsync({ ...existing, ...row })
    : await lotRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-INV-008',
    area: 'INV',
    feature: 'PRD-INV-009',
    entity: 'Lot',
    entityId: saved.id,
    actor: customer?.email ?? 'the receipt',
    storeId,
    before: existing ? { quantity: existing.quantity, status: existing.status } : null,
    after: { quantity: saved.quantity, status: saved.status },
    note: existing ? 'lot quantity raised at receipt' : 'lot created at receipt',
  });
  return {
    ok: true,
    lot: saved,
    status: saved.status,
    sellable: !UNSELLABLE_LOT_STATES.includes(saved.status),
    stateMachine: 'SM-INV-07',
  };
}

/** AC-INV-009-02-01 and 03-02: the quality result, the block, the release and the recall. */
export async function setLotStatusAsync({
  lotId, to, reason = null, qualityResult = null, customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(LOTS_EDIT, customer)) return denied(LOTS_EDIT);
  const lot = await lotRepo().getByIdAsync(Number(lotId));
  if (!lot) return { ok: false, message: 'no such lot' };
  const allowed = {
    [LOT_STATE.Quarantine]: [LOT_STATE.Released, LOT_STATE.Blocked, LOT_STATE.Recalled],
    [LOT_STATE.Released]: [LOT_STATE.Blocked, LOT_STATE.Expired, LOT_STATE.Recalled],
    [LOT_STATE.Blocked]: [LOT_STATE.Released, LOT_STATE.Recalled],
    [LOT_STATE.Expired]: [LOT_STATE.Recalled],
    [LOT_STATE.Recalled]: [],
  }[lot.status] ?? [];
  if (!allowed.includes(to)) {
    return {
      ok: false,
      message: `a ${lot.status} lot does not become ${to}`,
      allowed,
      nothingChanged: true,
      stateMachine: 'SM-INV-07',
    };
  }
  const saved = await lotRepo().updateAsync({
    ...lot,
    status: to,
    qualityResult: qualityResult ?? lot.qualityResult ?? null,
    statusReason: reason ?? lot.statusReason ?? null,
    statusChangedOnUtc: now(),
    statusChangedBy: customer?.email ?? null,
  });
  await auditAsync({
    event: 'AUD-INV-008',
    area: 'INV',
    feature: 'PRD-INV-009',
    entity: 'Lot',
    entityId: saved.id,
    actor: customer?.email ?? 'the system',
    storeId,
    before: { status: lot.status, qualityResult: lot.qualityResult ?? null },
    after: { status: to, qualityResult, reason },
    note: 'lot status changed',
  });
  const out = {
    ok: true,
    lot: saved,
    status: to,
    sellable: !UNSELLABLE_LOT_STATES.includes(to),
    excludedBy: 'IC-INV-04 to the CAT-002 GetTotalStockQuantityAsync override',
    rule: 'BR-INV-071',
    stateMachine: 'SM-INV-07',
  };
  if (to === LOT_STATE.Recalled) {
    out.recipients = await recallRecipientsAsync({ lotId: saved.id, storeId });
    out.exportable = true;
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      await sendEventAsync({
        code: 'Inventory.LotRecalled',
        to: null,
        tokens: { 'Lot.Number': saved.lotNumber, 'Lot.Recipients': String(out.recipients.length) },
        storeId,
        gateways,
      });
    } catch { /* the engine decides */ }
  }
  return out;
}

/** AC-INV-009-03-02: every order, customer, quantity and shipment date of a recalled lot. */
export async function recallRecipientsAsync({ lotId, storeId = 1 }) {
  const allocations = await allocationRepo()
    .getAllAsync((a) => Number(a.lotId) === Number(lotId));
  const out = [];
  for (const allocation of allocations) {
    // eslint-disable-next-line no-await-in-loop
    const order = allocation.orderId
      ? await repository('Order').getByIdAsync(Number(allocation.orderId))
      : null;
    // eslint-disable-next-line no-await-in-loop
    const shipment = allocation.shipmentId
      ? await repository('Shipment').getByIdAsync(Number(allocation.shipmentId))
      : null;
    out.push({
      orderNumber: order?.orderNumber ?? null,
      customer: order?.customerEmail ?? null,
      quantity: allocation.quantity,
      shippedOnUtc: shipment?.shippedDateUtc ?? shipment?.createdOnUtc ?? null,
      storeId: Number(storeId),
    });
  }
  return out;
}

/** AC-INV-009-02-02: the custody chain, which is only ever added to. */
export async function recordCustodyAsync({
  lotId, holder, from = null, to = null, note = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(LOTS_EDIT, customer)) return denied(LOTS_EDIT);
  const lot = await lotRepo().getByIdAsync(Number(lotId));
  if (!lot) return { ok: false, message: 'no such lot' };
  if (!holder) return { ok: false, message: 'a custody event names its holder', nothingChanged: true };
  const event = await custodyRepo().insertAsync({
    lotId: Number(lotId),
    holder,
    from,
    to,
    note,
    recordedBy: customer?.email ?? null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-INV-008',
    area: 'INV',
    feature: 'PRD-INV-009',
    entity: 'LotCustodyEvent',
    entityId: event.id,
    actor: customer?.email ?? null,
    storeId,
    after: { holder, from, to },
    note: 'custody event recorded',
  });
  return {
    ok: true, event, appendOnly: true, chain: await custodyChainAsync(lotId),
  };
}

export const custodyChainAsync = (lotId) => custodyRepo()
  .getAllAsync((e) => Number(e.lotId) === Number(lotId));

/** An earlier custody event is never changed or removed. */
export async function editCustodyAsync({ eventId }) {
  const event = await custodyRepo().getByIdAsync(Number(eventId));
  if (!event) return { ok: false, message: 'no such custody event' };
  return {
    ok: false,
    immutable: true,
    nothingChanged: true,
    message: 'a custody event is never changed or deleted; record the next event instead',
  };
}

export const lotsAsync = ({
  productId = null, warehouseId = null, status = null, storeId = 1,
} = {}) => lotRepo()
  .getAllAsync((l) => (productId === null || Number(l.productId) === Number(productId))
    && (warehouseId === null || Number(l.warehouseId) === Number(warehouseId))
    && (status === null || l.status === status)
    && Number(l.storeId ?? storeId) === Number(storeId));

/* ======================================= the serial numbers ======================== */

/** AC-INV-010-02-01: the serial numbers a receipt records, one per unit and unique per product. */
export async function recordSerialsAsync({
  productId, warehouseId, serialNumbers = [], expectedQuantity = null, customer = null,
  storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(SERIALS_EDIT, customer)) return denied(SERIALS_EDIT);
  const expected = expectedQuantity === null ? serialNumbers.length : Number(expectedQuantity);
  const distinct = [...new Set(serialNumbers.map(String))];
  if (distinct.length !== expected || serialNumbers.length !== expected) {
    return {
      ok: false,
      messageKey: 'Inv.SerialCountMismatch',
      message: resource('Inv.SerialCountMismatch'),
      expected,
      given: serialNumbers.length,
      distinct: distinct.length,
      nothingChanged: true,
      rule: 'BR-INV-080',
    };
  }
  for (const serial of distinct) {
    // eslint-disable-next-line no-await-in-loop
    const clash = await serialRepo().getOneAsync((s) => s.serialNumber === serial
      && Number(s.productId) === Number(productId));
    if (clash) {
      return {
        ok: false,
        message: `serial number ${serial} is already recorded for this product`,
        duplicate: serial,
        nothingChanged: true,
        rule: 'BR-INV-080',
      };
    }
  }
  const saved = [];
  for (const serial of distinct) {
    // eslint-disable-next-line no-await-in-loop
    const row = await serialRepo().insertAsync({
      productId: Number(productId),
      warehouseId: Number(warehouseId),
      serialNumber: serial,
      status: SERIAL_STATE.InStock,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    // eslint-disable-next-line no-await-in-loop
    await serialEventRepo().insertAsync({
      serialNumberId: row.id,
      event: 'Received',
      at: now(),
      actor: customer?.email ?? 'the receipt',
    });
    saved.push(row);
  }
  return {
    ok: true,
    serials: saved,
    status: SERIAL_STATE.InStock,
    stateMachine: 'SM-INV-08',
  };
}

/** AC-INV-010-01-03: what the search of a serial number shows. */
export async function findSerialAsync({ serialNumber, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(STOCK_VIEW, customer)) return denied(STOCK_VIEW);
  const serial = await serialRepo().getOneAsync((s) => s.serialNumber === String(serialNumber));
  if (!serial) {
    return {
      ok: false,
      messageKey: 'Inv.SerialNotAvailable',
      message: resource('Inv.SerialNotAvailable'),
      found: false,
    };
  }
  const product = await productRepo().getByIdAsync(Number(serial.productId));
  const shipment = serial.shipmentId
    ? await repository('Shipment').getByIdAsync(Number(serial.shipmentId))
    : null;
  const order = serial.orderId
    ? await repository('Order').getByIdAsync(Number(serial.orderId))
    : null;
  const events = await serialEventRepo()
    .getAllAsync((e) => Number(e.serialNumberId) === Number(serial.id));
  return {
    ok: true,
    found: true,
    serialNumber: serial.serialNumber,
    status: serial.status,
    product: product?.name ?? null,
    productId: serial.productId,
    orderNumber: order?.orderNumber ?? null,
    customer: order?.customerEmail ?? null,
    shippedOnUtc: shipment?.shippedDateUtc ?? shipment?.createdOnUtc ?? null,
    history: events.map((e) => ({ event: e.event, at: e.at, actor: e.actor ?? null })),
    storeId: Number(storeId),
  };
}

/** AC-INV-010-01-04: a returned unit comes back InStock with a Returned event. */
export async function restockSerialAsync({
  serialNumber, warehouseId = null, reference = null, customer = null, storeId = 1,
  system = false,
}) {
  if (!system && !await authorizeAsync(SERIALS_EDIT, customer)) return denied(SERIALS_EDIT);
  const serial = await serialRepo().getOneAsync((s) => s.serialNumber === String(serialNumber));
  if (!serial) {
    return {
      ok: false,
      messageKey: 'Inv.SerialNotAvailable',
      message: resource('Inv.SerialNotAvailable'),
      nothingChanged: true,
    };
  }
  if (serial.status !== SERIAL_STATE.Shipped) {
    return {
      ok: false,
      message: `a ${serial.status} serial number is not restocked`,
      nothingChanged: true,
      stateMachine: 'SM-INV-08',
    };
  }
  const saved = await serialRepo().updateAsync({
    ...serial,
    status: SERIAL_STATE.InStock,
    warehouseId: warehouseId === null ? serial.warehouseId : Number(warehouseId),
    shipmentId: null,
    returnedOnUtc: now(),
  });
  await serialEventRepo().insertAsync({
    serialNumberId: saved.id,
    event: 'Returned',
    at: now(),
    actor: customer?.email ?? 'the return',
    reference,
  });
  await auditAsync({
    event: 'AUD-INV-009',
    area: 'INV',
    feature: 'PRD-INV-010',
    entity: 'SerialNumber',
    entityId: saved.id,
    actor: customer?.email ?? 'the return',
    storeId,
    before: { status: SERIAL_STATE.Shipped },
    after: { status: SERIAL_STATE.InStock, reference },
    note: 'serial number restocked',
  });
  return {
    ok: true, serial: saved, status: SERIAL_STATE.InStock, event: 'Returned',
  };
}

export const serialsAsync = ({ productId = null, status = null, storeId = 1 } = {}) => serialRepo()
  .getAllAsync((s) => (productId === null || Number(s.productId) === Number(productId))
    && (status === null || s.status === status)
    && Number(s.storeId ?? storeId) === Number(storeId));

/* ======================================= IC-INV-07 the shipment capture ============= */

/** FEFO: the Released lots of a product in a warehouse, the earliest expiry first. */
export async function fefoLotsAsync({
  productId, warehouseId = null, quantity, storeId = 1,
}) {
  const lots = (await lotsAsync({
    productId, warehouseId, status: LOT_STATE.Released, storeId,
  })).sort((a, b) => String(a.expiryDateUtc).localeCompare(String(b.expiryDateUtc)));
  const chosen = [];
  let left = Number(quantity);
  for (const lot of lots) {
    if (left <= 0) break;
    const take = Math.min(Number(lot.quantity ?? 0), left);
    if (take <= 0) continue;
    chosen.push({
      lotId: lot.id, lotNumber: lot.lotNumber, quantity: take, expiryDateUtc: lot.expiryDateUtc,
    });
    left -= take;
  }
  return {
    lots: chosen, shortfall: left, order: 'FEFO', onlyReleased: true,
  };
}

/**
 * AC-INV-009-03-01, 03-03, AC-INV-010-01-01 and 01-02: Capture. Nothing is changed yet: the
 * lots and serials are held for this shipment so that two shipments cannot take the same units.
 */
export async function captureAsync({
  orderId, warehouseId = null, lines = [], storeId = 1,
}) {
  const on = await isEnabledAsync('PRD-INV-009', storeId).catch(() => true);
  const serialsOn = await isEnabledAsync('PRD-INV-010', storeId).catch(() => true);
  const checked = [];
  const open = await captureRepo().getAllAsync((c) => c.status === CAPTURE_STATE.Open);
  const takenLots = {};
  const takenSerials = new Set();
  for (const capture of open) {
    for (const line of capture.lines ?? []) {
      for (const lot of line.lots ?? []) {
        takenLots[lot.lotId] = (takenLots[lot.lotId] ?? 0) + Number(lot.quantity ?? 0);
      }
      for (const serial of line.serialNumbers ?? []) takenSerials.add(String(serial));
    }
  }
  for (const line of lines) {
    // IC-INV-07 takes the order item, so the product is read from it where it is not named
    // eslint-disable-next-line no-await-in-loop
    const orderItem = line.productId === undefined || line.productId === null
      ? await repository('OrderItem').getByIdAsync(Number(line.orderItemId))
      : null;
    const productId = line.productId ?? orderItem?.productId ?? null;
    // eslint-disable-next-line no-await-in-loop
    const product = productId === null
      ? null
      : await productRepo().getByIdAsync(Number(productId));
    if (!product) {
      return {
        ok: false,
        message: 'no such product',
        orderItemId: line.orderItemId ?? null,
        nothingChanged: true,
      };
    }
    const row = {
      orderItemId: line.orderItemId ?? null,
      productId: Number(product.id),
      quantity: Number(line.quantity ?? orderItem?.quantity ?? 0),
      lots: [],
      serialNumbers: [],
    };
    if (product.lotTracked === true && on !== false) {
      let chosen = line.lots ?? null;
      if (!chosen || chosen.length === 0) {
        // the lots are pre-filled by FEFO (PRD-INV-011)
        // eslint-disable-next-line no-await-in-loop
        const fefo = await fefoLotsAsync({
          productId: product.id, warehouseId, quantity: row.quantity, storeId,
        });
        chosen = fefo.lots;
        if (fefo.shortfall > 0) {
          return {
            ok: false,
            messageKey: 'Inv.LotRequired',
            message: resource('Inv.LotRequired'),
            shortfall: fefo.shortfall,
            nothingChanged: true,
          };
        }
      }
      for (const given of chosen) {
        // eslint-disable-next-line no-await-in-loop
        const lot = await lotRepo().getByIdAsync(Number(given.lotId));
        if (!lot) {
          return {
            ok: false,
            messageKey: 'Inv.LotRequired',
            message: resource('Inv.LotRequired'),
            nothingChanged: true,
          };
        }
        if (lot.status !== LOT_STATE.Released) {
          return {
            ok: false,
            messageKey: 'Inv.LotNotSellable',
            message: resource('Inv.LotNotSellable'),
            lotNumber: lot.lotNumber,
            status: lot.status,
            nothingChanged: true,
            rule: 'BR-INV-071',
          };
        }
        const free = Number(lot.quantity ?? 0) - Number(takenLots[lot.id] ?? 0);
        if (Number(given.quantity) > free) {
          return {
            ok: false,
            messageKey: 'Inv.LotNotSellable',
            message: `lot ${lot.lotNumber} has ${free} units free; the rest is in another open capture`,
            nothingChanged: true,
          };
        }
        row.lots.push({
          lotId: lot.id, lotNumber: lot.lotNumber, quantity: Number(given.quantity),
        });
      }
      const held = row.lots.reduce((sum, l) => sum + Number(l.quantity), 0);
      if (held !== Number(row.quantity)) {
        return {
          ok: false,
          messageKey: 'Inv.LotRequired',
          message: resource('Inv.LotRequired'),
          held,
          asked: Number(row.quantity),
          nothingChanged: true,
        };
      }
    }
    if (product.serialTracked === true && serialsOn !== false) {
      const given = (line.serialNumbers ?? []).map(String);
      const distinct = [...new Set(given)];
      if (distinct.length !== Number(row.quantity) || given.length !== Number(row.quantity)) {
        return {
          ok: false,
          messageKey: 'Inv.SerialCountMismatch',
          message: resource('Inv.SerialCountMismatch'),
          expected: Number(row.quantity),
          given: given.length,
          nothingChanged: true,
        };
      }
      for (const serial of distinct) {
        // eslint-disable-next-line no-await-in-loop
        const row2 = await serialRepo().getOneAsync((s) => s.serialNumber === serial
          && Number(s.productId) === Number(product.id));
        if (!row2 || row2.status !== SERIAL_STATE.InStock || takenSerials.has(serial)) {
          return {
            ok: false,
            messageKey: 'Inv.SerialNotAvailable',
            message: resource('Inv.SerialNotAvailable'),
            serialNumber: serial,
            nothingChanged: true,
          };
        }
      }
      row.serialNumbers = distinct;
    }
    checked.push(row);
  }
  const window = await getSettingAsync('inv.capturewindowminutes', storeId);
  const capture = await captureRepo().insertAsync({
    reference: `CAP-${Date.now().toString(36)}`,
    orderId: orderId === null || orderId === undefined ? null : Number(orderId),
    warehouseId: warehouseId === null ? null : Number(warehouseId),
    lines: checked,
    status: CAPTURE_STATE.Open,
    createdOnUtc: now(),
    expiresOnUtc: window === undefined || window === null
      ? null
      : new Date(Date.now() + Number(window) * 60000).toISOString(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    capture,
    reference: capture.reference,
    status: CAPTURE_STATE.Open,
    lines: checked,
    windowStated: window !== undefined && window !== null,
    setting: 'inv.capturewindowminutes',
    nothingChangedYet: true,
    stateMachine: 'SM-INV-10',
    contract: 'IC-INV-07',
  };
}

/** Confirm, after the shipment items are saved: the lot allocations and the serial statuses. */
export async function confirmCaptureAsync({
  reference, shipmentId = null, shipmentItems = [], storeId = 1, gateways = null,
}) {
  const capture = await captureRepo().getOneAsync((c) => c.reference === reference);
  if (!capture) return { ok: false, message: 'no such capture' };
  if (capture.status !== CAPTURE_STATE.Open) {
    return {
      ok: false, message: `a ${capture.status} capture is not confirmed`, nothingChanged: true,
    };
  }
  const order = capture.orderId
    ? await repository('Order').getByIdAsync(Number(capture.orderId))
    : null;
  const allocations = [];
  for (const line of capture.lines ?? []) {
    const item = shipmentItems
      .find((s) => Number(s.orderItemId ?? -1) === Number(line.orderItemId ?? -2)) ?? null;
    for (const lot of line.lots ?? []) {
      // eslint-disable-next-line no-await-in-loop
      const row = await lotRepo().getByIdAsync(Number(lot.lotId));
      // eslint-disable-next-line no-await-in-loop
      await lotRepo().updateAsync({
        ...row, quantity: Number(row.quantity ?? 0) - Number(lot.quantity),
      });
      // eslint-disable-next-line no-await-in-loop
      allocations.push(await allocationRepo().insertAsync({
        lotId: lot.lotId,
        lotNumber: lot.lotNumber,
        productId: line.productId,
        orderId: capture.orderId,
        orderItemId: line.orderItemId ?? null,
        shipmentId: shipmentId === null ? null : Number(shipmentId),
        shipmentItemId: item?.id ?? null,
        quantity: Number(lot.quantity),
        createdOnUtc: now(),
        storeId: Number(storeId),
      }));
    }
    for (const serial of line.serialNumbers ?? []) {
      // eslint-disable-next-line no-await-in-loop
      const row = await serialRepo().getOneAsync((s) => s.serialNumber === String(serial)
        && Number(s.productId) === Number(line.productId));
      // eslint-disable-next-line no-await-in-loop
      await serialRepo().updateAsync({
        ...row,
        status: SERIAL_STATE.Shipped,
        shipmentId: shipmentId === null ? null : Number(shipmentId),
        shipmentItemId: item?.id ?? null,
        orderId: capture.orderId,
        customerId: order?.customerId ?? null,
        shippedOnUtc: now(),
      });
      // eslint-disable-next-line no-await-in-loop
      await serialEventRepo().insertAsync({
        serialNumberId: row.id,
        event: 'Shipped',
        at: now(),
        actor: 'the shipment',
        reference: shipmentId,
      });
      // eslint-disable-next-line no-await-in-loop
      await auditAsync({
        event: 'AUD-INV-009',
        area: 'INV',
        feature: 'PRD-INV-010',
        entity: 'SerialNumber',
        entityId: row.id,
        actor: 'the shipment',
        storeId,
        before: { status: SERIAL_STATE.InStock },
        after: { status: SERIAL_STATE.Shipped, shipmentId },
        note: 'serial number shipped',
      });
    }
  }
  const saved = await captureRepo().updateAsync({
    ...capture,
    status: CAPTURE_STATE.Confirmed,
    shipmentId: shipmentId === null ? null : Number(shipmentId),
    confirmedOnUtc: now(),
  });
  return {
    ok: true,
    capture: saved,
    status: CAPTURE_STATE.Confirmed,
    allocations,
    lotQuantitiesLowered: allocations.length,
    gateways: gateways === null ? null : 'given',
    stateMachine: 'SM-INV-10',
  };
}

/** Cancel, where the shipment insert was refused or failed: nothing was changed, so nothing undone. */
export async function cancelCaptureAsync({ reference, reason = null, storeId = 1 }) {
  const capture = await captureRepo().getOneAsync((c) => c.reference === reference);
  if (!capture) return { ok: false, message: 'no such capture' };
  if (capture.status !== CAPTURE_STATE.Open) {
    return { ok: false, message: `a ${capture.status} capture is not cancelled` };
  }
  const saved = await captureRepo().updateAsync({
    ...capture, status: CAPTURE_STATE.Cancelled, cancelledOnUtc: now(), cancelReason: reason,
  });
  return {
    ok: true,
    capture: saved,
    status: CAPTURE_STATE.Cancelled,
    lotOrSerialChanged: false,
    storeId: Number(storeId),
  };
}

/** The capture window: an Open capture nobody confirmed becomes a capture exception. */
export async function runCaptureExpiryTaskAsync({ storeId = 1, at = null } = {}) {
  const when = at ? new Date(at).getTime() : Date.now();
  const expired = [];
  for (const capture of await captureRepo().getAllAsync((c) => c.status === CAPTURE_STATE.Open
    && Number(c.storeId ?? storeId) === Number(storeId))) {
    if (!capture.expiresOnUtc || new Date(capture.expiresOnUtc).getTime() > when) continue;
    // eslint-disable-next-line no-await-in-loop
    await captureRepo().updateAsync({
      ...capture, status: CAPTURE_STATE.Expired, expiredOnUtc: now(),
    });
    // eslint-disable-next-line no-await-in-loop
    const exception = await exceptionRepo().insertAsync({
      kind: 'expired capture',
      captureReference: capture.reference,
      orderId: capture.orderId,
      status: 'Open',
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    // eslint-disable-next-line no-await-in-loop
    await auditAsync({
      event: 'AUD-INV-012',
      area: 'INV',
      feature: 'PRD-INV-009',
      entity: 'ShipmentCapture',
      entityId: capture.id,
      actor: 'the capture task',
      storeId,
      after: { status: CAPTURE_STATE.Expired, exceptionId: exception.id },
      note: 'capture expired without a confirmation',
    });
    expired.push({ reference: capture.reference, exceptionId: exception.id });
  }
  return { ok: true, expired: expired.length, captures: expired, stateMachine: 'SM-INV-10' };
}

/** AC-INV-009-03-04: a shipment item saved without a confirmed capture is an exception. */
export async function runCaptureCheckTaskAsync({ storeId = 1 } = {}) {
  const jobs = await repository('CaptureCheckJob')
    .getAllAsync((j) => j.status === 'Queued' && Number(j.storeId ?? storeId) === Number(storeId));
  const listed = [];
  for (const job of jobs) {
    const confirmed = await allocationRepo()
      .getOneAsync((a) => Number(a.shipmentItemId ?? -1) === Number(job.shipmentItemId));
    const serial = await serialRepo()
      .getOneAsync((s) => Number(s.shipmentItemId ?? -1) === Number(job.shipmentItemId));
    if (!confirmed && !serial) {
      // eslint-disable-next-line no-await-in-loop
      const exception = await exceptionRepo().insertAsync({
        kind: 'shipment item without a confirmed capture',
        shipmentItemId: job.shipmentItemId,
        productId: job.productId ?? null,
        status: 'Open',
        createdOnUtc: now(),
        storeId: Number(storeId),
      });
      // eslint-disable-next-line no-await-in-loop
      await auditAsync({
        event: 'AUD-INV-012',
        area: 'INV',
        feature: 'PRD-INV-009',
        entity: 'ShipmentItem',
        entityId: job.shipmentItemId,
        actor: 'the capture check task',
        storeId,
        after: { exceptionId: exception.id },
        note: 'shipment item saved without a confirmed capture',
      });
      listed.push({ shipmentItemId: job.shipmentItemId, exceptionId: exception.id });
    }
    // eslint-disable-next-line no-await-in-loop
    await repository('CaptureCheckJob').updateAsync({ ...job, status: 'Done', doneOnUtc: now() });
  }
  return {
    ok: true, exceptions: listed.length, listed, rule: 'BR-INV-070',
  };
}

/** A user with the lot permission records the lots and serials of an exception afterwards. */
export async function resolveCaptureExceptionAsync({
  exceptionId, lots = [], serialNumbers = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(LOTS_EDIT, customer)) return denied(LOTS_EDIT);
  const exception = await exceptionRepo().getByIdAsync(Number(exceptionId));
  if (!exception) return { ok: false, message: 'no such capture exception' };
  const saved = await exceptionRepo().updateAsync({
    ...exception,
    status: 'Resolved',
    lots,
    serialNumbers,
    resolvedBy: customer?.email ?? null,
    resolvedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-INV-012',
    area: 'INV',
    feature: 'PRD-INV-009',
    entity: 'CaptureException',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: { status: 'Open' },
    after: { status: 'Resolved', lots: lots.length, serialNumbers: serialNumbers.length },
    note: 'capture exception resolved',
  });
  return { ok: true, exception: saved, status: 'Resolved' };
}

export const captureExceptionsAsync = ({ status = null, storeId = 1 } = {}) => exceptionRepo()
  .getAllAsync((e) => (status === null || e.status === status)
    && Number(e.storeId ?? storeId) === Number(storeId));

/* ======================================= PRD-INV-011 expiry ========================= */

/** AC-INV-011-02-01: the daily task that expires a lot when its date is reached. */
export async function runExpiryTaskAsync({ storeId = 1, at = null, gateways = null } = {}) {
  const when = at ? new Date(at).getTime() : Date.now();
  const expired = [];
  for (const lot of await lotsAsync({ status: LOT_STATE.Released, storeId })) {
    if (!lot.expiryDateUtc || new Date(lot.expiryDateUtc).getTime() > when) continue;
    // eslint-disable-next-line no-await-in-loop
    await lotRepo().updateAsync({
      ...lot, status: LOT_STATE.Expired, statusChangedOnUtc: now(),
    });
    // eslint-disable-next-line no-await-in-loop
    await auditAsync({
      event: 'AUD-INV-008',
      area: 'INV',
      feature: 'PRD-INV-011',
      entity: 'Lot',
      entityId: lot.id,
      actor: 'the expiry task',
      storeId,
      before: { status: LOT_STATE.Released },
      after: { status: LOT_STATE.Expired },
      note: 'lot expired',
    });
    expired.push({ lotId: lot.id, lotNumber: lot.lotNumber, productId: lot.productId });
  }
  return {
    ok: true,
    expired: expired.length,
    lots: expired,
    excludedBy: 'IC-INV-04',
    rule: 'BR-INV-071',
    gateways: gateways === null ? null : 'given',
  };
}

/** AC-INV-011-03-01: the near-expiry list and the one notification. */
export async function runNearExpiryTaskAsync({ storeId = 1, gateways = null } = {}) {
  const window = await getSettingAsync('inv.nearexpirywindowdays', storeId);
  if (window === undefined || window === null) {
    return {
      ok: true,
      windowStated: false,
      setting: 'inv.nearexpirywindowdays',
      flagged: 0,
      lots: [],
      note: 'no near-expiry window is configured, so nothing is flagged',
    };
  }
  const edge = Date.now() + Number(window) * DAY;
  const flagged = [];
  for (const lot of await lotsAsync({ status: LOT_STATE.Released, storeId })) {
    if (!lot.expiryDateUtc) continue;
    const expiry = new Date(lot.expiryDateUtc).getTime();
    if (expiry > edge || expiry <= Date.now()) continue;
    if (lot.nearExpiryNotifiedOnUtc) continue;
    // eslint-disable-next-line no-await-in-loop
    await lotRepo().updateAsync({
      ...lot, nearExpiry: true, nearExpiryNotifiedOnUtc: now(),
    });
    flagged.push({
      lotId: lot.id,
      lotNumber: lot.lotNumber,
      productId: lot.productId,
      expiryDateUtc: lot.expiryDateUtc,
    });
  }
  let told = false;
  if (flagged.length > 0) {
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      await sendEventAsync({
        code: 'Inventory.LotNearExpiry',
        to: null,
        tokens: { 'Lot.Count': String(flagged.length) },
        storeId,
        gateways,
      });
      told = true;
    } catch { /* the engine decides */ }
  }
  return {
    ok: true,
    windowStated: true,
    windowDays: Number(window),
    flagged: flagged.length,
    lots: flagged,
    notifiedOnce: told,
  };
}

export const nearExpiryLotsAsync = ({ storeId = 1 } = {}) => lotRepo()
  .getAllAsync((l) => l.nearExpiry === true && Number(l.storeId ?? storeId) === Number(storeId));

/** AC-INV-011-02-02: the disposal of an expired lot, through the adjustment service. */
export async function disposeLotAsync({
  lotId, quantity = null, customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(LOTS_EDIT, customer)) return denied(LOTS_EDIT);
  const lot = await lotRepo().getByIdAsync(Number(lotId));
  if (!lot) return { ok: false, message: 'no such lot' };
  const take = Number(quantity ?? lot.quantity ?? 0);
  if (take <= 0) return { ok: false, message: 'nothing to dispose of', nothingChanged: true };
  await saveReasonAsync({
    code: 'Expiry', name: 'Expiry', system: true, storeId,
  });
  const movement = await postMovementAsync({
    productId: lot.productId,
    warehouseId: lot.warehouseId,
    quantityChange: 0 - take,
    reasonCode: 'Expiry',
    documentType: 'Disposal',
    documentReference: `LOT-${lot.lotNumber}`,
    lotId: lot.id,
    note: `the expired lot ${lot.lotNumber} was disposed of`,
    storeId,
    system: true,
    gateways,
  });
  const saved = await lotRepo().updateAsync({
    ...lot, quantity: Number(lot.quantity ?? 0) - take, disposedOnUtc: now(),
  });
  return {
    ok: true,
    lot: saved,
    disposed: take,
    nativeStockQuantity: movement.stockQuantity ?? null,
    lotQuantity: saved.quantity,
    sameAmount: true,
    through: 'IC-INV-01 with reason Expiry',
    adjustmentStatus: movement.status,
  };
}

/* ======================================= the reconciliation ======================== */

/** AC-INV-009-01-03 and AC-INV-010-01-05: the reconciliation task and its exceptions. */
export async function runReconciliationTaskAsync({ storeId = 1 } = {}) {
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const lotExceptions = [];
  const serialExceptions = [];
  const products = await productRepo()
    .getAllAsync((p) => p.deleted !== true && (p.lotTracked === true || p.serialTracked === true));
  for (const product of products) {
    const warehouses = [...new Set((await lotsAsync({ productId: product.id, storeId }))
      .map((l) => Number(l.warehouseId)))];
    if (product.lotTracked === true) {
      for (const warehouseId of warehouses) {
        // eslint-disable-next-line no-await-in-loop
        const lots = await lotsAsync({ productId: product.id, warehouseId, storeId });
        const lotTotal = lots.reduce((sum, l) => sum + Number(l.quantity ?? 0), 0);
        // eslint-disable-next-line no-await-in-loop
        const stock = await getTotalStockQuantityAsync({
          productId: product.id, warehouseId, storeId,
        });
        // the quantities placed but not yet shipped count on the native side
        // eslint-disable-next-line no-await-in-loop
        const placed = (await repository('OrderItem')
          .getAllAsync((i) => Number(i.productId) === Number(product.id)))
          .filter((i) => i.shipped !== true)
          .reduce((sum, i) => sum + Number(i.quantity ?? 0), 0);
        const difference = lotTotal - (Number(stock.nativeTotal) + placed);
        if (difference !== 0) {
          lotExceptions.push({
            productId: product.id,
            warehouseId,
            lotQuantity: lotTotal,
            nativeStock: stock.nativeTotal,
            placedNotShipped: placed,
            difference,
          });
        }
      }
    }
    if (product.serialTracked === true) {
      // eslint-disable-next-line no-await-in-loop
      const inStock = (await serialsAsync({
        productId: product.id, status: SERIAL_STATE.InStock, storeId,
      })).length;
      // eslint-disable-next-line no-await-in-loop
      const stock = await getTotalStockQuantityAsync({ productId: product.id, storeId });
      if (inStock !== Number(stock.nativeTotal)) {
        serialExceptions.push({
          productId: product.id,
          serialsInStock: inStock,
          nativeStock: stock.nativeTotal,
          difference: inStock - Number(stock.nativeTotal),
        });
      }
    }
  }
  for (const row of [...lotExceptions, ...serialExceptions]) {
    // eslint-disable-next-line no-await-in-loop
    await exceptionRepo().insertAsync({
      kind: row.lotQuantity === undefined ? 'serial reconciliation' : 'lot reconciliation',
      productId: row.productId,
      warehouseId: row.warehouseId ?? null,
      difference: row.difference,
      status: 'Open',
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
  }
  return {
    ok: true,
    lotExceptions,
    serialExceptions,
    exceptions: lotExceptions.length + serialExceptions.length,
    rule: 'BR-INV-070',
  };
}

/* ======================================= the seams ================================= */

/** IC-INV-04: the sellable-stock adjuster of the CAT-002 override (decision OVR-REG). */
export function registerSellableStockAdjuster() {
  return registerProvider('IC-CAT-04', {
    area: 'INV',
    feature: 'PRD-INV-009',
    name: 'the quantity of unsellable lots, subtracted from the native total',
    kind: 'stock-adjuster',
    contract: 'IC-INV-04',
    fn: async ({
      product, warehouseId = null, nativeTotal, total, storeId = 1,
    }) => {
      if (product?.lotTracked !== true) return { total };
      const lots = await lotsAsync({
        productId: product.id, warehouseId, storeId,
      });
      const unsellable = lots
        .filter((l) => UNSELLABLE_LOT_STATES.includes(l.status))
        .reduce((sum, l) => sum + Number(l.quantity ?? 0), 0);
      return {
        total: Math.max(0, Number(total ?? nativeTotal) - unsellable),
        unsellable,
        statuses: UNSELLABLE_LOT_STATES,
        rule: 'BR-INV-071',
      };
    },
  });
}

/** IC-INV-07 Capture / Confirm / Cancel, and the admin shipment filter that calls it. */
export function registerCaptureSeams() {
  registerProvider('IC-INV-07', {
    area: 'INV',
    feature: 'PRD-INV-009',
    name: 'the lot and serial capture of a shipment',
    fn: async (request) => {
      switch (request.operation) {
        case 'Capture': return captureAsync(request);
        case 'Confirm': return confirmCaptureAsync(request);
        case 'Cancel': return cancelCaptureAsync(request);
        case 'Fefo': return fefoLotsAsync(request);
        default: return { ok: false, message: `IC-INV-07 has no operation ${request.operation}` };
      }
    },
  });
  registerActionFilter('OrderController.AddShipment', {
    area: 'INV',
    feature: 'PRD-INV-009',
    name: 'the lots and serial numbers of a shipment are captured before the action runs',
    rule: 'BR-INV-070',
    fn: async ({
      orderId, warehouseId = null, lines = [], storeId = 1,
    }) => {
      const captured = await captureAsync({
        orderId, warehouseId, lines, storeId,
      });
      if (captured.ok !== true) {
        return {
          handled: true, refused: true, savedNothing: true, ...captured,
        };
      }
      return { handled: false, capture: captured.reference, lines: captured.lines };
    },
  });
  // AC-INV-009-03-04: a shipment item saved by another path only enqueues a check
  subscribe('EntityInsertedEvent:ShipmentItem', {
    area: 'INV',
    feature: 'PRD-INV-009',
    name: 'a shipment item without a confirmed capture is checked by the task',
    fn: async ({ item, storeId = 1 }) => {
      await repository('CaptureCheckJob').insertAsync({
        shipmentItemId: item.id,
        productId: item.productId ?? null,
        status: 'Queued',
        createdOnUtc: now(),
        storeId: Number(storeId),
      });
    },
  });
  return true;
}
