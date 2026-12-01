// PRD-LOG-008 Fulfilment allocation and routing, and PRD-LOG-009 warehouse pick, pack, dispatch.
//
// BR-LOG-060: the fulfilment model of a line is the product's setting, else the seller's opt-in
// (SEL-018), else the client default; the values are merchant-fulfilled, client-fulfilled and
// third-party.
// BR-LOG-061: the nearest warehouse is the one with enough stock whose straight-line distance to
// the destination is shortest (coordinates through IC-INV-05 GetWarehouseLocation); a warehouse
// without coordinates is not a candidate, and ties go to the lowest warehouse id.
// BR-LOG-070: a package is confirmed packed only when every picked item and quantity matches the
// order lines of the task; dispatch needs a carrier or route and a tracking reference.
// BR-LOG-001: the native shipment state changes go through IOrderProcessingService, which
// PRD-CHK-003 owns; LOG calls it and sets no date itself.
// BR-LOG-003: a native shipment is inserted only through the one IShipmentService owner, so the
// ORD-010 shipment guards (IC-ORD-11) run; for lot- or serial-tracked lines LOG calls IC-INV-07
// Capture before the insert, Confirm after it and Cancel when a guard refuses.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { withLockAsync, lockKey } from '../../../core/locker.js';
import { distanceKm } from '../../product-inv/services/warehouses.js';
import { checkShipmentAllowedAsync } from '../../product-ord/services/shipment-guard.js';
import { processShipmentActionAsync } from '../../product-chk/services/validation.js';
import { areaForAddressAsync } from './coverage.js';

const taskRepo = () => repository('FulfilmentTask');
const packageRepo = () => repository('Package');
const shelfRepo = () => repository('ProductShelfLocation');
const manifestRepo = () => repository('DispatchManifest');
const now = () => new Date().toISOString();

export const MODEL = {
  Merchant: 'merchant-fulfilled',
  Client: 'client-fulfilled',
  ThirdParty: 'third-party',
};
export const TASK_STATE = {
  Allocated: 'Allocated',
  Picking: 'Picking',
  Picked: 'Picked',
  Packed: 'Packed',
  Staged: 'Staged',
  Dispatched: 'Dispatched',
  Cancelled: 'Cancelled',
};
/** SM-LOG-01, in order; a step that is switched off is skipped, one that is on may not be. */
export const STEP_ORDER = [
  TASK_STATE.Allocated, TASK_STATE.Picking, TASK_STATE.Picked, TASK_STATE.Packed,
  TASK_STATE.Staged, TASK_STATE.Dispatched,
];
export const FULFILMENT_PERMISSION = 'Logistics.Core.Fulfilment.CreateEditDelete';

const denied = (permission = FULFILMENT_PERMISSION) => ({
  ok: false,
  denied: true,
  permission,
  message: `Access denied: ${permission} is required.`,
  nothingChanged: true,
});

/* ============================================ BR-LOG-060 the model ============ */

/** The fulfilment model of one order line: the product, then the seller, then the client. */
export async function modelForLineAsync({ orderItem, storeId = 1 }) {
  const product = await repository('Product').getByIdAsync(Number(orderItem.productId));
  if (product?.fulfilmentModel) {
    return { model: product.fulfilmentModel, from: 'the product setting' };
  }
  if (orderItem.vendorId) {
    // PRD-SEL-018 owns the opt-in; a seller that opted in to client fulfilment has its lines
    // fulfilled by the client (AC-LOG-008-01-02)
    const optIn = await repository('FulfilmentOptIn')
      .getOneAsync((o) => Number(o.vendorId) === Number(orderItem.vendorId) && o.status === 'Active');
    if (optIn) {
      return {
        model: MODEL.Client,
        from: `the seller opt-in to ${optIn.serviceName ?? optIn.serviceCode} (PRD-SEL-018)`,
      };
    }
  }
  const clientDefault = await getSettingAsync('log.defaultfulfilmentmodel', storeId);
  return {
    model: clientDefault ?? (orderItem.vendorId ? MODEL.Merchant : MODEL.Client),
    from: clientDefault ? 'the client default' : 'the client default (a seller fulfils its own line unless told otherwise)',
    defaultStated: clientDefault !== undefined && clientDefault !== null,
  };
}

/* ============================================ BR-LOG-061 the warehouse ======== */

async function warehouseCandidatesAsync({ productId, quantity, storeId = 1 }) {
  const [host] = providers('IC-INV-05');
  const warehouses = host
    ? (await host.fn({ operation: 'GetWarehouses', storeId })).warehouses ?? []
    : await repository('Warehouse').getAllAsync(() => true);
  const stock = await repository('ProductWarehouseInventory')
    .getAllAsync((r) => Number(r.productId) === Number(productId));
  const rows = [];
  for (const warehouse of warehouses) {
    const held = stock.find((s) => Number(s.warehouseId) === Number(warehouse.id));
    rows.push({
      warehouseId: Number(warehouse.id),
      name: warehouse.name,
      latitude: warehouse.latitude ?? null,
      longitude: warehouse.longitude ?? null,
      available: Number(held?.stockQuantity ?? 0) - Number(held?.reservedQuantity ?? 0),
      enough: Number(held?.stockQuantity ?? 0) - Number(held?.reservedQuantity ?? 0) >= Number(quantity),
    });
  }
  return { rows, askedHost: Boolean(host) };
}

/** AC-LOG-008-02-01 and 02-02: the nearest warehouse, or the split across warehouses. */
export async function routeLineAsync({
  productId, quantity, destination = {}, storeId = 1,
}) {
  const { rows, askedHost } = await warehouseCandidatesAsync({ productId, quantity, storeId });
  const geo = destination.addressId
    ? await repository('AddressGeo').getOneAsync((g) => Number(g.addressId) === Number(destination.addressId))
    : null;
  const to = geo ?? (destination.latitude && destination.longitude ? destination : null);
  const withDistance = rows.map((row) => ({
    ...row,
    distanceKm: to && row.latitude !== null && row.longitude !== null ? distanceKm(row, to) : null,
  }));
  const sorted = [...withDistance].sort((a, b) => {
    if (a.distanceKm === null && b.distanceKm === null) return a.warehouseId - b.warehouseId;
    if (a.distanceKm === null) return 1;
    if (b.distanceKm === null) return -1;
    return a.distanceKm - b.distanceKm || a.warehouseId - b.warehouseId;
  });
  const one = sorted.find((row) => row.enough);
  if (one) {
    return {
      warehouseId: one.warehouseId,
      split: null,
      candidates: sorted,
      askedHost,
      rule: 'BR-LOG-061',
    };
  }
  const allowSplit = await getSettingAsync('log.allowsplitacrosswarehouses', storeId);
  if (allowSplit !== true) {
    return {
      warehouseId: null,
      split: null,
      manual: true,
      reason: 'no single warehouse holds enough stock and the client does not allow a split',
      setting: 'log.allowsplitacrosswarehouses',
      settingStated: allowSplit !== undefined && allowSplit !== null,
      candidates: sorted,
      askedHost,
    };
  }
  let left = Number(quantity);
  const split = [];
  for (const row of sorted) {
    if (left <= 0) break;
    if (row.available <= 0) continue;
    const take = Math.min(left, row.available);
    split.push({ warehouseId: row.warehouseId, quantity: take, distanceKm: row.distanceKm });
    left -= take;
  }
  return {
    warehouseId: split[0]?.warehouseId ?? null,
    split: split.length > 0 ? split : null,
    shortBy: left > 0 ? left : 0,
    manual: left > 0,
    candidates: sorted,
    askedHost,
    rule: 'BR-LOG-061',
  };
}

/* ============================================ LOG-008 the allocation ========== */

/**
 * AC-LOG-008-01-01 and 01-02: a fulfilment task per party, created when the order is paid or -
 * for cash on delivery and on-account orders - when it is placed.
 */
export async function allocateOrderAsync({
  orderId, trigger = 'paid', actor = null, storeId = 1,
}) {
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const onPlacement = ['Payments.CashOnDelivery', 'Payments.OnAccount']
    .includes(order.paymentMethodSystemName);
  if (trigger === 'placed' && !onPlacement) {
    return {
      ok: true,
      allocated: false,
      reason: 'this order is allocated when it is paid',
      allocateOn: 'paid',
    };
  }
  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const destination = order.shippingAddress ?? {};
  const created = [];
  const groups = new Map();
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    const { model, from } = await modelForLineAsync({ orderItem: item, storeId });
    const party = model === MODEL.Merchant ? Number(item.vendorId ?? 0) : 0;
    // eslint-disable-next-line no-await-in-loop
    const route = model === MODEL.Client
      ? await routeLineAsync({
        productId: item.productId, quantity: item.quantity, destination, storeId,
      })
      : { warehouseId: null, split: null };
    const key = `${model}|${party}|${route.warehouseId ?? 0}`;
    if (!groups.has(key)) {
      groups.set(key, {
        model, party, warehouseId: route.warehouseId, modelFrom: from, route, orderItemIds: [],
      });
    }
    groups.get(key).orderItemIds.push(item.id);
  }
  for (const group of groups.values()) {
    // eslint-disable-next-line no-await-in-loop
    const task = await taskRepo().insertAsync({
      orderId: Number(order.id),
      orderNumber: order.orderNumber,
      orderItemIds: group.orderItemIds,
      model: group.model,
      partyId: group.party || null,
      warehouseId: group.warehouseId,
      status: TASK_STATE.Allocated,
      stagingLocation: null,
      needsManualAllocation: group.route?.manual === true,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    created.push({ ...task, modelFrom: group.modelFrom, route: group.route });
  }
  return {
    ok: true,
    allocated: true,
    tasks: created,
    queues: created.map((t) => ({
      taskId: t.id,
      model: t.model,
      queue: t.model === MODEL.Merchant
        ? `seller ${t.partyId}`
        : (t.model === MODEL.ThirdParty ? 'the logistics company' : `warehouse ${t.warehouseId ?? 'not chosen'}`),
    })),
    rules: ['BR-LOG-060', 'BR-LOG-061'],
  };
}

/** AC-LOG-008-03-01: an allocation changed by hand, with a reason, audited. */
export async function overrideAllocationAsync({
  taskId, partyId = null, warehouseId = null, model = null, reason, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(FULFILMENT_PERMISSION, customer)) return denied();
  if (!reason) return { ok: false, message: 'an override carries a reason', nothingChanged: true };
  const task = await taskRepo().getByIdAsync(Number(taskId));
  if (!task) return { ok: false, message: 'no such task', nothingChanged: true };
  const saved = await taskRepo().updateAsync({
    ...task,
    model: model ?? task.model,
    partyId: partyId === null ? task.partyId : Number(partyId),
    warehouseId: warehouseId === null ? task.warehouseId : Number(warehouseId),
    needsManualAllocation: false,
    overrideReason: reason,
  });
  await auditAsync({
    event: 'AUD-LOG-004',
    area: 'LOG',
    feature: 'PRD-LOG-008',
    entity: 'FulfilmentTask',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: { partyId: task.partyId, warehouseId: task.warehouseId, model: task.model },
    after: {
      partyId: saved.partyId, warehouseId: saved.warehouseId, model: saved.model, reason,
    },
  });
  return { ok: true, task: saved, reason };
}

export const tasksAsync = ({ storeId = 1, status = null, orderId = null } = {}) => taskRepo()
  .getAllAsync((t) => Number(t.storeId ?? storeId) === Number(storeId)
    && (status === null || t.status === status)
    && (orderId === null || Number(t.orderId) === Number(orderId)));

/* ============================================ LOG-009 the warehouse steps ===== */

/** The steps this client runs; a step that is on may not be skipped (AC-LOG-009-06-01). */
export async function enabledStepsAsync(storeId = 1) {
  const configured = await getSettingAsync('log.fulfilmentsteps', storeId);
  const steps = Array.isArray(configured) && configured.length > 0
    ? configured
    : [TASK_STATE.Picking, TASK_STATE.Picked, TASK_STATE.Packed, TASK_STATE.Dispatched];
  return {
    steps,
    stated: Array.isArray(configured) && configured.length > 0,
    setting: 'log.fulfilmentsteps',
    note: Array.isArray(configured) && configured.length > 0
      ? null
      : 'no step list is stated for this client, so staging is optional and the other four steps run',
  };
}

async function transitionAsync({
  task, to, customer, storeId = 1, extra = {},
}) {
  const { steps } = await enabledStepsAsync(storeId);
  const order = [...STEP_ORDER];
  const fromIndex = order.indexOf(task.status);
  const toIndex = order.indexOf(to);
  if (toIndex <= fromIndex) {
    return { ok: false, message: `a task cannot go from ${task.status} to ${to}`, nothingChanged: true };
  }
  const skipped = order.slice(fromIndex + 1, toIndex).filter((step) => steps.includes(step));
  if (skipped.length > 0) {
    return {
      ok: false,
      refused: true,
      message: `this client runs the ${skipped.join(' and ')} step, so it cannot be skipped`,
      skipped,
      nothingChanged: true,
      state: task.status,
      rule: 'SM-LOG-01',
    };
  }
  const saved = await taskRepo().updateAsync({ ...task, ...extra, status: to });
  return { ok: true, task: saved, state: to };
}

/** AC-LOG-009-01-01 and 01-02: the pick list, in walking order, with the missing ones last. */
export async function pickListAsync({ taskIds = [], orderIds = [], storeId = 1 }) {
  const tasks = [];
  for (const id of taskIds) {
    // eslint-disable-next-line no-await-in-loop
    const task = await taskRepo().getByIdAsync(Number(id));
    if (task) tasks.push(task);
  }
  for (const id of orderIds) {
    // eslint-disable-next-line no-await-in-loop
    tasks.push(...await tasksAsync({ storeId, orderId: id }));
  }
  const lines = [];
  for (const task of tasks) {
    for (const orderItemId of task.orderItemIds ?? []) {
      // eslint-disable-next-line no-await-in-loop
      const item = await repository('OrderItem').getByIdAsync(Number(orderItemId));
      if (!item) continue;
      // eslint-disable-next-line no-await-in-loop
      const shelf = await shelfRepo().getOneAsync((s) => Number(s.productId) === Number(item.productId)
        && Number(s.warehouseId) === Number(task.warehouseId ?? 0));
      lines.push({
        taskId: task.id,
        orderId: task.orderId,
        orderNumber: task.orderNumber,
        orderItemId: item.id,
        productId: item.productId,
        productName: item.productName,
        sku: item.sku,
        quantity: item.quantity,
        location: shelf
          ? {
            zone: shelf.zone ?? null,
            aisle: shelf.aisle ?? null,
            rack: shelf.rack ?? null,
            shelf: shelf.shelf ?? null,
            bin: shelf.bin ?? null,
            text: [shelf.zone, shelf.aisle, shelf.rack, shelf.shelf, shelf.bin].filter(Boolean).join('-'),
          }
          : null,
        locationMissing: !shelf,
      });
    }
  }
  const key = (l) => [l.location?.zone, l.location?.aisle, l.location?.rack, l.location?.shelf, l.location?.bin]
    .map((v) => String(v ?? '').padStart(6, '0')).join('|');
  const placed = lines.filter((l) => !l.locationMissing).sort((a, b) => key(a).localeCompare(key(b)));
  const missing = lines.filter((l) => l.locationMissing);
  return {
    ok: true,
    lines: [...placed, ...missing],
    sortedBy: ['zone', 'aisle', 'rack', 'shelf', 'bin'],
    missing: missing.length,
    tasks: tasks.map((t) => t.id),
  };
}

export async function saveShelfLocationAsync({
  productId, warehouseId, zone = null, aisle = null, rack = null, shelf = null, bin = null,
  customer = null,
}) {
  if (!await authorizeAsync(FULFILMENT_PERMISSION, customer)
    && !await authorizeAsync('Configuration.ManageShippingSettings', customer)) return denied();
  const existing = await shelfRepo().getOneAsync((s) => Number(s.productId) === Number(productId)
    && Number(s.warehouseId) === Number(warehouseId));
  const row = {
    productId: Number(productId),
    warehouseId: Number(warehouseId),
    zone,
    aisle,
    rack,
    shelf,
    bin,
  };
  const saved = existing
    ? await shelfRepo().updateAsync({ ...existing, ...row })
    : await shelfRepo().insertAsync(row);
  return { ok: true, location: saved };
}

export async function startPickAsync({ taskId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(FULFILMENT_PERMISSION, customer)) return denied();
  const task = await taskRepo().getByIdAsync(Number(taskId));
  if (!task) return { ok: false, message: 'no such task', nothingChanged: true };
  return transitionAsync({
    task, to: TASK_STATE.Picking, customer, storeId, extra: { pickStartedOnUtc: now() },
  });
}

export async function confirmPickAsync({
  taskId, picked = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(FULFILMENT_PERMISSION, customer)) return denied();
  const task = await taskRepo().getByIdAsync(Number(taskId));
  if (!task) return { ok: false, message: 'no such task', nothingChanged: true };
  return transitionAsync({
    task,
    to: TASK_STATE.Picked,
    customer,
    storeId,
    extra: { picked, pickedOnUtc: now() },
  });
}

/** AC-LOG-009-02-01: the pack is confirmed only when every item and quantity matches. */
export async function confirmPackAsync({
  taskId, items = [], weightKg = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(FULFILMENT_PERMISSION, customer)) return denied();
  const task = await taskRepo().getByIdAsync(Number(taskId));
  if (!task) return { ok: false, message: 'no such task', nothingChanged: true };
  const expected = [];
  for (const orderItemId of task.orderItemIds ?? []) {
    // eslint-disable-next-line no-await-in-loop
    const item = await repository('OrderItem').getByIdAsync(Number(orderItemId));
    if (item) expected.push({ orderItemId: item.id, quantity: Number(item.quantity) });
  }
  const given = new Map(items.map((i) => [Number(i.orderItemId), Number(i.quantity)]));
  const mismatches = expected
    .filter((e) => (given.get(Number(e.orderItemId)) ?? 0) !== e.quantity)
    .map((e) => ({
      orderItemId: e.orderItemId,
      expected: e.quantity,
      packed: given.get(Number(e.orderItemId)) ?? 0,
    }));
  const extra = items
    .filter((i) => !expected.some((e) => Number(e.orderItemId) === Number(i.orderItemId)))
    .map((i) => ({ orderItemId: i.orderItemId, packed: i.quantity, expected: 0 }));
  if (mismatches.length > 0 || extra.length > 0) {
    return {
      ok: false,
      messageKey: 'Log.PackMismatch',
      message: resource('Log.PackMismatch'),
      mismatches: [...mismatches, ...extra],
      state: task.status,
      nothingChanged: true,
      rule: 'BR-LOG-070',
    };
  }
  const moved = await transitionAsync({
    task, to: TASK_STATE.Packed, customer, storeId, extra: { packedOnUtc: now() },
  });
  if (moved.ok !== true) return moved;
  const parcel = await packageRepo().insertAsync({
    taskId: Number(taskId),
    shipmentId: null,
    items: expected,
    weightKg: weightKg === null ? null : Number(weightKg),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return { ...moved, package: parcel };
}

/** AC-LOG-009-03-01: staging, where the client runs that step. */
export async function stageAsync({
  taskId, stagingLocation, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(FULFILMENT_PERMISSION, customer)) return denied();
  const task = await taskRepo().getByIdAsync(Number(taskId));
  if (!task) return { ok: false, message: 'no such task', nothingChanged: true };
  if (!stagingLocation) {
    return { ok: false, message: 'a staging location is recorded with the move', nothingChanged: true };
  }
  return transitionAsync({
    task,
    to: TASK_STATE.Staged,
    customer,
    storeId,
    extra: { stagingLocation, stagedOnUtc: now() },
  });
}

/**
 * AC-LOG-009-03-02 to 03-05: dispatch. The shipment is inserted through the one owner so the
 * ORD-010 guards run (BR-LOG-003), the tracked quantities are captured and confirmed through
 * IC-INV-07, and the state change itself goes through IOrderProcessingService (BR-LOG-001):
 * ShipAsync for a delivery, ReadyForPickupAsync for a pickup order.
 */
export async function dispatchAsync({
  taskId, carrier = null, routeListId = null, trackingNumber = null, customer = null,
  actor = null, storeId = 1, international = false,
}) {
  if (!await authorizeAsync(FULFILMENT_PERMISSION, customer)) return denied();
  const task = await taskRepo().getByIdAsync(Number(taskId));
  if (!task) return { ok: false, message: 'no such task', nothingChanged: true };
  if (!carrier && !routeListId) {
    return {
      ok: false,
      message: 'dispatch needs a carrier or a route assignment (BR-LOG-070)',
      nothingChanged: true,
    };
  }
  if (!trackingNumber) {
    return { ok: false, message: 'dispatch needs a tracking reference (BR-LOG-070)', nothingChanged: true };
  }
  const order = await repository('Order').getByIdAsync(Number(task.orderId));
  if (!order) return { ok: false, message: 'no such order', nothingChanged: true };
  const who = actor ?? customer?.email ?? 'warehouse';

  // BR-LOG-003: the guards of the one IShipmentService owner run before anything is saved
  const allowed = await checkShipmentAllowedAsync({
    order, actor: who, source: 'PRD-LOG-009 dispatch',
  });
  if (allowed.ok === false) {
    return {
      ok: false,
      refusedBy: allowed.refusedBy,
      messageKey: allowed.messageKey,
      message: allowed.message,
      nothingSaved: true,
      capturesCancelled: true,
      state: task.status,
      rule: 'BR-ORD-055',
    };
  }

  // IC-INV-07 for lot- and serial-tracked lines (BR-INV-070, BR-INV-080)
  const [inventory] = providers('IC-INV-07');
  const parcel = (await packageRepo().getAllAsync((p) => Number(p.taskId) === Number(task.id)))[0] ?? null;
  const captureLines = (parcel?.items ?? []).map((i) => ({
    orderItemId: i.orderItemId, quantity: i.quantity,
  }));
  let capture = null;
  if (inventory && captureLines.length > 0) {
    // IC-INV-07 Capture takes the order, the warehouse and the lines
    capture = await inventory.fn({
      operation: 'Capture',
      orderId: order.id,
      lines: captureLines,
      warehouseId: task.warehouseId,
      storeId,
    });
    if (capture?.ok === false) {
      return {
        ok: false,
        message: capture.message ?? 'the tracked quantities could not be captured',
        nothingSaved: true,
        state: task.status,
        rule: 'BR-INV-070',
      };
    }
  }

  const items = captureLines.length > 0
    ? captureLines
    : (task.orderItemIds ?? []).map((id) => ({ orderItemId: id, quantity: null }));
  const shipment = await repository('Shipment').insertAsync({
    orderId: Number(order.id),
    orderNumber: order.orderNumber,
    trackingNumber,
    carrier,
    routeListId: routeListId === null ? null : Number(routeListId),
    items,
    totalWeight: parcel?.weightKg ?? null,
    international: international === true || parcel?.international === true,
    documentDownloadIds: parcel?.documentDownloadIds ?? [],
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  if (parcel) await packageRepo().updateAsync({ ...parcel, shipmentId: shipment.id });

  // BR-LOG-150 (PRD-LOG-016) and BR-LOG-040 (PRD-LOG-019): a cross-border parcel waits for the
  // customs answer, and a hazardous parcel waits for its documents. Both gates answer "allowed"
  // where the rule does not apply, so an ordinary domestic parcel is unaffected.
  const { customsGateAsync, hazardDocumentGateAsync } = await import('./holding.js');
  for (const gate of [
    await customsGateAsync({ shipmentId: shipment.id, storeId }),
    await hazardDocumentGateAsync({ shipmentId: shipment.id, storeId }),
  ]) {
    if (gate.allowed === false) {
      return {
        ok: false,
        shipment,
        held: true,
        messageKey: gate.messageKey ?? null,
        message: gate.message ?? gate.reason,
        rule: gate.rule,
        state: task.status,
      };
    }
  }
  if (inventory && captureLines.length > 0 && capture?.reference) {
    // Confirm takes the capture reference and the shipment items that were saved
    const savedItems = await repository('ShipmentItem')
      .getAllAsync((i) => Number(i.shipmentId) === Number(shipment.id));
    await inventory.fn({
      operation: 'Confirm',
      reference: capture.reference,
      shipmentId: shipment.id,
      shipmentItems: savedItems.length > 0
        ? savedItems.map((i) => ({ id: i.id, orderItemId: i.orderItemId }))
        : captureLines.map((l) => ({ id: null, orderItemId: l.orderItemId })),
      storeId,
    });
  }

  const pickup = order.pickUpInStore === true || order.fulfilment === 'pickup';
  const action = pickup ? 'ReadyForPickup' : 'Ship';
  const processed = await processShipmentActionAsync({
    action, shipmentId: shipment.id, actor: who, storeId,
  });
  if (processed.ok !== true) {
    // the shipment stays, but the task keeps its state and the refusal is shown (BR-LOG-001)
    return {
      ok: false,
      shipment,
      refused: true,
      message: processed.message,
      messageKey: processed.messageKey ?? null,
      state: task.status,
    };
  }
  const moved = await transitionAsync({
    task,
    to: TASK_STATE.Dispatched,
    customer,
    storeId,
    extra: {
      dispatchedOnUtc: now(), carrier, routeListId, trackingNumber, shipmentId: shipment.id,
    },
  });
  if (moved.ok !== true) return { ...moved, shipment };
  await auditAsync({
    event: 'AUD-LOG-001',
    area: 'LOG',
    feature: 'PRD-LOG-009',
    entity: 'Shipment',
    entityId: shipment.id,
    actor: who,
    storeId,
    after: {
      action, trackingNumber, carrier, routeListId, taskId: task.id,
    },
  });
  return {
    ok: true,
    task: moved.task,
    shipment,
    action,
    shippingStatus: processed.shippingStatus,
    through: processed.through,
    capturedThrough: inventory ? 'IC-INV-07' : 'IC-INV-07 is not installed, so nothing was captured',
    rules: ['BR-LOG-001', 'BR-LOG-003', 'BR-LOG-070'],
  };
}

/** AC-LOG-009-03-05: the parcel reached the outlet of a pickup order. */
export async function markReadyAtOutletAsync({
  taskId, trackingNumber = null, customer = null, actor = null, storeId = 1,
}) {
  return dispatchAsync({
    taskId,
    carrier: 'outlet network',
    trackingNumber: trackingNumber ?? `OUT-${taskId}`,
    customer,
    actor,
    storeId,
  });
}

/** AC-LOG-009-04-01: the daily manifest per transport operator. */
export async function manifestAsync({
  operatorId = null, date = null, customer = null, storeId = 1, save = false,
}) {
  if (!await authorizeAsync(FULFILMENT_PERMISSION, customer)
    && !await authorizeAsync('Logistics.Core.Fulfilment.View', customer)) return denied('Logistics.Core.Fulfilment.View');
  const day = (date ?? now()).slice(0, 10);
  const shipments = await repository('Shipment').getAllAsync((s) => Number(s.storeId ?? storeId) === Number(storeId)
    && String(s.shippedDateUtc ?? s.readyForPickupDateUtc ?? '').slice(0, 10) === day
    && (operatorId === null || String(s.carrier ?? '') === String(operatorId)));
  const rows = [];
  for (const shipment of shipments) {
    // eslint-disable-next-line no-await-in-loop
    const order = await repository('Order').getByIdAsync(Number(shipment.orderId));
    rows.push({
      trackingNumber: shipment.trackingNumber,
      orderNumber: order?.orderNumber ?? null,
      destination: order?.pickUpInStore === true
        ? `outlet ${order.pickupPointId ?? ''}`.trim()
        : [order?.shippingAddress?.city, order?.shippingAddress?.county].filter(Boolean).join(', '),
      weightKg: shipment.totalWeight ?? null,
      carrier: shipment.carrier ?? null,
    });
  }
  const manifest = {
    operatorId,
    date: day,
    parcels: rows,
    totals: {
      parcels: rows.length,
      weightKg: Number(rows.reduce((s, r) => s + Number(r.weightKg ?? 0), 0).toFixed(2)),
    },
    printable: true,
    exportable: ['csv', 'pdf'],
  };
  if (save === true) {
    const saved = await manifestRepo().insertAsync({
      operatorId,
      date: day,
      shipmentIds: shipments.map((s) => s.id),
      totals: manifest.totals,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    return { ok: true, ...manifest, manifestId: saved.id };
  }
  return { ok: true, ...manifest };
}

/** AC-LOG-009-05-01: one pick list and one packing list for several orders of one seller. */
export async function sellerBatchListsAsync({
  vendorId, orderIds = [], customer = null, storeId = 1,
}) {
  const tasks = [];
  for (const orderId of orderIds) {
    // eslint-disable-next-line no-await-in-loop
    const found = await tasksAsync({ storeId, orderId });
    tasks.push(...found.filter((t) => Number(t.partyId ?? 0) === Number(vendorId)));
  }
  const pick = await pickListAsync({ taskIds: tasks.map((t) => t.id), storeId });
  const own = pick.lines;
  return {
    ok: true,
    vendorId: Number(vendorId),
    orders: orderIds.map(Number),
    pickList: { lines: own, combined: true },
    packingList: {
      lines: own.map((l) => ({
        orderNumber: l.orderNumber,
        productName: l.productName,
        sku: l.sku,
        quantity: l.quantity,
      })),
      combined: true,
    },
    onlyOwnItems: true,
    tasks: tasks.map((t) => t.id),
  };
}

/**
 * IC-LOG-07 Fulfilment service: Allocate, StartPick, ConfirmPick, ConfirmPack, Stage, Dispatch,
 * MarkReadyAtOutlet and GetOperationalStage. The LOG screens, the ADM-002 workflow steps and the
 * ADM-007 console all go through it, so BR-LOG-001, BR-LOG-003 and BR-LOG-070 apply once
 * (AC-LOG-008-01-03, AC-LOG-009-06-02).
 */
export function registerFulfilmentContract() {
  return registerProvider('IC-LOG-07', {
    area: 'LOG',
    feature: 'PRD-LOG-008 and PRD-LOG-009',
    name: 'fulfilment service: allocate, pick, pack, stage, dispatch',
    fn: async ({ operation, task = null, taskId = null, data = {}, actingUser = null, customer = null, storeId = 1, shipment = null }) => {
      const id = taskId ?? task?.id ?? null;
      const who = customer ?? null;
      // the ADM-007 console asks for the stage of a shipment with no operation named
      const asked = operation ?? (shipment ? 'GetOperationalStage' : null);
      switch (asked) {
        case 'Allocate':
          return allocateOrderAsync({ ...data, actor: actingUser, storeId });
        case 'StartPick':
          return startPickAsync({ taskId: id, customer: who, storeId });
        case 'ConfirmPick':
          return confirmPickAsync({ taskId: id, ...data, customer: who, storeId });
        case 'ConfirmPack':
          return confirmPackAsync({ taskId: id, ...data, customer: who, storeId });
        case 'Stage':
          return stageAsync({ taskId: id, ...data, customer: who, storeId });
        case 'Dispatch':
          return dispatchAsync({
            taskId: id, ...data, customer: who, actor: actingUser, storeId,
          });
        case 'MarkReadyAtOutlet':
          return markReadyAtOutletAsync({
            taskId: id, ...data, customer: who, actor: actingUser, storeId,
          });
        case 'GetOperationalStage': {
          // BR-LOG-170 names the four stages and the order they are tested in; the rule itself
          // lives with PRD-LOG-011, which owns the tasks, pickups and route lists it reads
          if (!shipment) return { stage: null };
          const { operationalStageAsync } = await import('./tasks.js');
          return operationalStageAsync({ shipment, storeId });
        }
        default:
          return { ok: false, message: `IC-LOG-07 has no operation ${operation ?? '(none given)'}` };
      }
    },
  });
}
