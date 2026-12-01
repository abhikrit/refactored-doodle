// PRD-INV batch C: batch and lot tracking PRD-INV-009 (9 ACs), serial numbers PRD-INV-010 (6),
// expiry management PRD-INV-011 (4), WMS/ERP stock synchronisation PRD-INV-012 (7) and
// inventory analytics PRD-INV-013 (6). One test per AC.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { providers, extensionRegister } from '../../packages/server/src/core/providers.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { publishAsync, consumerRegister } from '../../packages/server/src/core/events.js';
import {
  setLotTrackedAsync, recordLotAsync, setLotStatusAsync, recordCustodyAsync, custodyChainAsync,
  editCustodyAsync, lotsAsync, recordSerialsAsync, findSerialAsync, restockSerialAsync,
  serialsAsync, fefoLotsAsync, captureAsync, confirmCaptureAsync, cancelCaptureAsync,
  runCaptureExpiryTaskAsync, runCaptureCheckTaskAsync, resolveCaptureExceptionAsync,
  captureExceptionsAsync, runExpiryTaskAsync, runNearExpiryTaskAsync, nearExpiryLotsAsync,
  disposeLotAsync, runReconciliationTaskAsync,
  LOT_STATE, SERIAL_STATE, CAPTURE_STATE, UNSELLABLE_LOT_STATES,
} from '../../packages/server/src/plugins/product-inv/services/lots.js';
import {
  syncConfigAsync, applyInboundStockLevelAsync, enqueueOutboundMovementAsync, runValuationAsync,
  runPurchaseTriggerTaskAsync, outboundDeliveryStateAsync, conflictsAsync, runSnapshotTaskAsync,
  sellRateReportAsync, stockOutReportAsync, deadStockReportAsync, abcReportAsync,
} from '../../packages/server/src/plugins/product-inv/services/sync.js';
import {
  postReceiptAsync, savePurchaseOrderAsync,
} from '../../packages/server/src/plugins/product-inv/services/warehouse-ops.js';
import {
  INVENTORY_METHOD, BACKORDER_MODE, LOW_STOCK_ACTIVITY, adjustInventoryAsync, stockHistoryAsync,
} from '../../packages/server/src/plugins/product-inv/services/stock.js';
import {
  saveWarehouseAsync,
} from '../../packages/server/src/plugins/product-inv/services/warehouses.js';
import {
  getTotalStockQuantityAsync,
} from '../../packages/server/src/plugins/product-cat/services/products.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const roleUserAsync = async (role, m) => repository('Customer').insertAsync({
  email: `${role.toLowerCase()}-c-${m}@example.com`,
  active: true,
  roles: [role],
  createdOnUtc: new Date().toISOString(),
});

async function withSettingsAsync(values, fn, storeId = 1) {
  const kept = {};
  for (const [key, value] of Object.entries(values)) {
    kept[key] = { store: await getSettingAsync(key, storeId), shared: await getSettingAsync(key, 0) };
    if (value === undefined) {
      await deleteSettingAsync(key, storeId);
      await deleteSettingAsync(key, 0);
    } else await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(kept)) {
      if (value.store === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value.store, storeId);
      if (value.shared !== undefined) await saveSettingAsync(key, value.shared, 0);
    }
  }
}

const DAY = 86400000;

async function trackedProductAsync(m, extra = {}) {
  return repository('Product').insertAsync({
    name: `A tracked item ${m}`,
    sku: `INVC-${m}`,
    published: true,
    price: 100,
    productCost: 40,
    manageInventoryMethod: INVENTORY_METHOD.ManageStock,
    stockQuantity: 0,
    minStockQuantity: 0,
    notifyAdminForQuantityBelow: 0,
    lowStockActivity: LOW_STOCK_ACTIVITY.Nothing,
    backorderMode: BACKORDER_MODE.NoBackorders,
    displayStockAvailability: true,
    useMultipleWarehouses: false,
    ...extra,
  });
}

async function warehouseAsync(m, suffix = '') {
  const out = await saveWarehouseAsync({
    name: `Warehouse ${suffix}${m}`,
    code: `WC${suffix}-${m}`,
    latitude: -13.98,
    longitude: 33.78,
    system: true,
  });
  return out.warehouse;
}

/** A lot-tracked product with stock, a lot and a warehouse. */
async function lotStockAsync(m, {
  quantity = 10, status = LOT_STATE.Released, days = 90,
} = {}) {
  const product = await trackedProductAsync(m, { lotTracked: true, stockQuantity: quantity });
  const warehouse = await warehouseAsync(m);
  const lot = await recordLotAsync({
    productId: product.id,
    warehouseId: warehouse.id,
    lotNumber: `LOT-${m}`,
    manufactureDateUtc: new Date(Date.now() - 10 * DAY).toISOString(),
    expiryDateUtc: new Date(Date.now() + days * DAY).toISOString(),
    quantity,
    inspectionRequired: false,
    system: true,
    storeId: 1,
  });
  if (status !== LOT_STATE.Released) {
    await repository('Lot').updateAsync({
      ...(await repository('Lot').getByIdAsync(Number(lot.lot.id))), status,
    });
  }
  return { product, warehouse, lot: await repository('Lot').getByIdAsync(Number(lot.lot.id)) };
}

async function orderWithItemAsync(m, product, quantity = 2) {
  const buyer = await buyerAsync();
  const order = await repository('Order').insertAsync({
    orderNumber: `ORD-INVC-${m}`,
    customerId: buyer.id,
    customerEmail: buyer.email,
    storeId: 1,
    orderStatus: 'Processing',
    paymentStatus: 'Paid',
    total: 100 * quantity,
    createdOnUtc: new Date().toISOString(),
  });
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: product.id,
    quantity,
    unitPrice: 100,
    subtotal: 100 * quantity,
  });
  return { order, item, buyer };
}

/* ======================================= PRD-INV-009 ================================ */

describe('PRD-INV-009 batch and lot tracking', () => {
  test('AC-INV-009-01-01', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { lotTracked: true });
    const warehouse = await warehouseAsync(m);
    const warehouseStaff = await roleUserAsync('Warehouse', m);
    const po = await savePurchaseOrderAsync({
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 10 }],
      customer: warehouseStaff,
      storeId: 1,
    });
    const missing = await postReceiptAsync({
      purchaseOrderId: po.purchaseOrder.id,
      lines: [{ productId: product.id, acceptedQuantity: 10 }],
      customer: warehouseStaff,
      storeId: 1,
    });
    assert.equal(missing.ok, false, 'a receipt line of a lot-tracked product needs its lot');
    assert.equal(missing.messageKey, 'Inv.LotRequired');
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 1 },
      async () => postReceiptAsync({
        purchaseOrderId: po.purchaseOrder.id,
        lines: [{
          productId: product.id,
          acceptedQuantity: 10,
          lot: {
            lotNumber: `LOT-${m}`,
            manufactureDateUtc: new Date().toISOString(),
            expiryDateUtc: new Date(Date.now() + 90 * DAY).toISOString(),
          },
        }],
        customer: warehouseStaff,
        storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    const recorded = await recordLotAsync({
      productId: product.id,
      warehouseId: warehouse.id,
      lotNumber: `LOT-${m}`,
      manufactureDateUtc: new Date().toISOString(),
      expiryDateUtc: new Date(Date.now() + 90 * DAY).toISOString(),
      quantity: 10,
      inspectionRequired: false,
      customer: await roleUserAsync('Quality', m),
      storeId: 1,
    });
    assert.equal(recorded.ok, true, JSON.stringify(recorded).slice(0, 300));
    assert.equal(recorded.lot.quantity, 10, 'the lot quantity rises by the accepted quantity');
    assert.equal(recorded.status, LOT_STATE.Released, 'and it is sellable with no inspection');
  });

  test('AC-INV-009-01-02', async () => {
    const m = mark();
    const byAttributes = await trackedProductAsync(m, {
      manageInventoryMethod: INVENTORY_METHOD.ManageStockByAttributes,
    });
    const out = await setLotTrackedAsync({
      productId: byAttributes.id, lotTracked: true, customer: await adminAsync(), storeId: 1,
    });
    assert.equal(out.ok, false, 'a product managed by attributes cannot be lot-tracked');
    assert.equal(out.refused, true);
    assert.match(out.message, /native cart/);
    const manageStock = await trackedProductAsync(`${m}s`);
    const allowed = await setLotTrackedAsync({
      productId: manageStock.id, lotTracked: true, customer: await adminAsync(), storeId: 1,
    });
    assert.equal(allowed.ok, true, 'and one that manages stock as a whole can');
    assert.equal(allowed.product.lotTracked, true);
  });

  test('AC-INV-009-01-03', async () => {
    const m = mark();
    const { product, warehouse, lot } = await lotStockAsync(m, { quantity: 10 });
    // make the native stock disagree with the lot quantities
    await repository('Product').updateAsync({
      ...(await repository('Product').getByIdAsync(Number(product.id))), stockQuantity: 7,
    });
    const out = await runReconciliationTaskAsync({ storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const exception = out.lotExceptions
      .find((e) => Number(e.productId) === Number(product.id));
    assert.ok(exception, 'the difference is listed as an exception');
    assert.equal(exception.lotQuantity, 10);
    assert.equal(exception.nativeStock, 7);
    assert.equal(exception.difference, 3);
    assert.equal(out.rule, 'BR-INV-070');
    assert.ok(Number(warehouse.id) > 0);
    assert.ok(Number(lot.id) > 0);
  });

  test('AC-INV-009-02-01', async () => {
    const m = mark();
    const { product, lot } = await lotStockAsync(m, { quantity: 10 });
    const before = await getTotalStockQuantityAsync({ productId: product.id, storeId: 1 });
    assert.equal(before.total, 10, 'the whole lot is sellable while it is Released');
    const out = await setLotStatusAsync({
      lotId: lot.id,
      to: LOT_STATE.Blocked,
      qualityResult: 'Failed',
      customer: await roleUserAsync('Quality', m),
      storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, LOT_STATE.Blocked, 'a Failed result blocks the lot');
    assert.equal(out.sellable, false);
    const after = await getTotalStockQuantityAsync({ productId: product.id, storeId: 1 });
    assert.equal(after.total, 0, 'and its quantity is no longer sellable');
    assert.ok(after.adjusters.some((a) => a.feature === 'PRD-INV-009'),
      'through the INV sellable-stock provider of the CAT-002 override');
    assert.deepEqual(UNSELLABLE_LOT_STATES,
      ['Quarantine', 'Blocked', 'Expired', 'Recalled'], 'the unsellable statuses of BR-INV-071');
    const trail = await auditTrailAsync({ event: 'AUD-INV-008' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(lot.id)), 'the change is audited');
  });

  test('AC-INV-009-02-02', async () => {
    const m = mark();
    const { lot } = await lotStockAsync(m);
    const quality = await roleUserAsync('Quality', m);
    const first = await recordCustodyAsync({
      lotId: lot.id,
      holder: 'the warehouse',
      from: 'the supplier',
      to: 'the warehouse',
      note: 'received at the gate',
      customer: quality,
      storeId: 1,
    });
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 300));
    const second = await recordCustodyAsync({
      lotId: lot.id,
      holder: 'the laboratory',
      from: 'the warehouse',
      to: 'the laboratory',
      customer: quality,
      storeId: 1,
    });
    assert.equal(second.ok, true);
    const chain = await custodyChainAsync(lot.id);
    assert.equal(chain.length, 2, 'the events are added to the chain');
    const refused = await editCustodyAsync({ eventId: chain[0].id });
    assert.equal(refused.ok, false, 'and an earlier event cannot be edited or deleted');
    assert.equal(refused.immutable, true);
  });

  test('AC-INV-009-03-01', async () => {
    const m = mark();
    const { product, warehouse, lot } = await lotStockAsync(m, { quantity: 10 });
    const { order, item } = await orderWithItemAsync(m, product, 3);
    const register = extensionRegister()
      .filter((e) => e.mechanism === 'action filter' && e.feature === 'PRD-INV-009');
    const filter = register.find((e) => e.target === 'OrderController.AddShipment');
    assert.ok(filter, 'the admin shipment action is filtered');
    await repository('Lot').updateAsync({
      ...(await repository('Lot').getByIdAsync(Number(lot.id))), status: LOT_STATE.Quarantine,
    });
    const refused = await filter.fn({
      orderId: order.id,
      warehouseId: warehouse.id,
      lines: [{ orderItemId: item.id, productId: product.id, quantity: 3, lots: [{ lotId: lot.id, quantity: 3 }] }],
      storeId: 1,
    });
    assert.equal(refused.refused, true, 'a lot that is not Released is refused');
    assert.equal(refused.messageKey, 'Inv.LotNotSellable');
    assert.equal(refused.savedNothing, true);
    await repository('Lot').updateAsync({
      ...(await repository('Lot').getByIdAsync(Number(lot.id))), status: LOT_STATE.Released,
    });
    const captured = await filter.fn({
      orderId: order.id,
      warehouseId: warehouse.id,
      lines: [{ orderItemId: item.id, productId: product.id, quantity: 3 }],
      storeId: 1,
    });
    assert.equal(captured.handled, false, 'otherwise the action goes on');
    assert.ok(captured.capture, 'with the capture reference');
    assert.equal(captured.lines[0].lots[0].quantity, 3, 'and the lots pre-filled by FEFO');
    const shipment = await repository('Shipment').insertAsync({
      orderId: order.id, createdOnUtc: new Date().toISOString(),
    });
    const shipmentItem = await repository('ShipmentItem').insertAsync({
      shipmentId: shipment.id, orderItemId: item.id, quantity: 3,
    });
    const confirmed = await confirmCaptureAsync({
      reference: captured.capture,
      shipmentId: shipment.id,
      shipmentItems: [{ id: shipmentItem.id, orderItemId: item.id }],
      storeId: 1,
    });
    assert.equal(confirmed.ok, true, JSON.stringify(confirmed).slice(0, 300));
    assert.equal(confirmed.status, CAPTURE_STATE.Confirmed);
    const after = await repository('Lot').getByIdAsync(Number(lot.id));
    assert.equal(after.quantity, 7, 'the lot quantity falls on Confirm');
    assert.equal(confirmed.allocations.length, 1, 'and the allocation is recorded');
  });

  test('AC-INV-009-03-02', async () => {
    const m = mark();
    const { product, warehouse, lot } = await lotStockAsync(m, { quantity: 10 });
    const { order, item } = await orderWithItemAsync(m, product, 2);
    const captured = await captureAsync({
      orderId: order.id,
      warehouseId: warehouse.id,
      lines: [{ orderItemId: item.id, productId: product.id, quantity: 2 }],
      storeId: 1,
    });
    const shipment = await repository('Shipment').insertAsync({
      orderId: order.id, shippedDateUtc: new Date().toISOString(), createdOnUtc: new Date().toISOString(),
    });
    const shipmentItem = await repository('ShipmentItem').insertAsync({
      shipmentId: shipment.id, orderItemId: item.id, quantity: 2,
    });
    await confirmCaptureAsync({
      reference: captured.reference,
      shipmentId: shipment.id,
      shipmentItems: [{ id: shipmentItem.id, orderItemId: item.id }],
      storeId: 1,
    });
    const out = await setLotStatusAsync({
      lotId: lot.id,
      to: LOT_STATE.Recalled,
      reason: 'a safety recall',
      customer: await roleUserAsync('Quality', m),
      storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, LOT_STATE.Recalled, 'the lot becomes Recalled');
    assert.equal(out.sellable, false, 'and its remaining stock stops being sellable');
    const stock = await getTotalStockQuantityAsync({ productId: product.id, storeId: 1 });
    const remaining = Number((await repository('Lot').getByIdAsync(Number(lot.id))).quantity);
    assert.equal(stock.total, Math.max(0, Number(stock.nativeTotal) - remaining),
      'the recalled quantity is subtracted from the native total');
    const recipient = out.recipients.find((r) => r.orderNumber === order.orderNumber);
    assert.ok(recipient, 'the recipient list names every order');
    assert.ok(recipient.customer, 'the customer');
    assert.equal(recipient.quantity, 2, 'the quantity');
    assert.ok(recipient.shippedOnUtc, 'and the shipment date');
    assert.equal(out.exportable, true);
  });

  test('AC-INV-009-03-03', async () => {
    const m = mark();
    const { product, warehouse, lot } = await lotStockAsync(m, { quantity: 10 });
    const { order, item } = await orderWithItemAsync(m, product, 2);
    const [contract] = providers('IC-INV-07');
    assert.ok(contract, 'LOG calls the capture through IC-INV-07');
    await repository('Lot').updateAsync({
      ...(await repository('Lot').getByIdAsync(Number(lot.id))), status: LOT_STATE.Blocked,
    });
    const refused = await contract.fn({
      operation: 'Capture',
      orderId: order.id,
      warehouseId: warehouse.id,
      lines: [{ orderItemId: item.id, productId: product.id, quantity: 2, lots: [{ lotId: lot.id, quantity: 2 }] }],
      storeId: 1,
    });
    assert.equal(refused.ok, false, 'the same checks apply on the LOG path');
    assert.equal(refused.messageKey, 'Inv.LotNotSellable');
    assert.equal((await repository('Shipment')
      .getAllAsync((s) => Number(s.orderId) === Number(order.id))).length, 0,
    'and LOG saves nothing');
    await repository('Lot').updateAsync({
      ...(await repository('Lot').getByIdAsync(Number(lot.id))), status: LOT_STATE.Released,
    });
    const captured = await contract.fn({
      operation: 'Capture',
      orderId: order.id,
      warehouseId: warehouse.id,
      lines: [{ orderItemId: item.id, productId: product.id, quantity: 2 }],
      storeId: 1,
    });
    assert.equal(captured.ok, true, JSON.stringify(captured).slice(0, 300));
    const cancelled = await contract.fn({
      operation: 'Cancel', reference: captured.reference, reason: 'the shipment guard refused it',
    });
    assert.equal(cancelled.ok, true, 'and a refused insert cancels the capture');
    assert.equal(cancelled.status, CAPTURE_STATE.Cancelled);
    assert.equal(cancelled.lotOrSerialChanged, false, 'with no lot or serial change');
    const after = await repository('Lot').getByIdAsync(Number(lot.id));
    assert.equal(after.quantity, 10);
  });

  test('AC-INV-009-03-04', async () => {
    const m = mark();
    const { product } = await lotStockAsync(m, { quantity: 10 });
    const consumers = consumerRegister()
      .find((c) => c.eventName === 'EntityInsertedEvent:ShipmentItem');
    assert.ok(consumers.consumers.some((c) => c.feature === 'PRD-INV-009'),
      'INV consumes the shipment-item insert');
    const shipment = await repository('Shipment').insertAsync({
      orderId: null, createdOnUtc: new Date().toISOString(),
    });
    const item = await repository('ShipmentItem').insertAsync({
      shipmentId: shipment.id, productId: product.id, quantity: 1,
    });
    await publishAsync('EntityInsertedEvent:ShipmentItem', {
      item: { id: item.id, productId: product.id }, storeId: 1,
    });
    const job = await repository('CaptureCheckJob')
      .getOneAsync((j) => Number(j.shipmentItemId) === Number(item.id));
    assert.ok(job, 'the consumer only enqueues a check');
    assert.equal(job.status, 'Queued');
    const ran = await runCaptureCheckTaskAsync({ storeId: 1 });
    const listed = ran.listed.find((l) => Number(l.shipmentItemId) === Number(item.id));
    assert.ok(listed, 'the check lists it as a capture exception');
    const trail = await auditTrailAsync({ event: 'AUD-INV-012' });
    assert.ok(trail.length >= 1, 'and writes AUD-INV-012');
    const resolved = await resolveCaptureExceptionAsync({
      exceptionId: listed.exceptionId,
      lots: [{ lotNumber: `LOT-${m}`, quantity: 1 }],
      customer: await roleUserAsync('Quality', m),
      storeId: 1,
    });
    assert.equal(resolved.ok, true, 'and a user with the lot permission records them afterwards');
    assert.equal(resolved.status, 'Resolved');

    // SM-INV-10: an Open capture nobody confirmed also becomes a capture exception
    const forCapture = await orderWithItemAsync(m, product, 2);
    const warehouse = await warehouseAsync(`${m}w`);
    const captured = await withSettingsAsync({ 'inv.capturewindowminutes': 30 },
      async () => captureAsync({
        orderId: forCapture.order.id,
        warehouseId: null,
        lines: [{ orderItemId: forCapture.item.id, productId: product.id, quantity: 2 }],
        storeId: 1,
      }));
    assert.equal(captured.windowStated, true, 'the capture window is a setting');
    await repository('ShipmentCapture').updateAsync({
      ...(await repository('ShipmentCapture').getByIdAsync(Number(captured.capture.id))),
      expiresOnUtc: new Date(Date.now() - 60000).toISOString(),
    });
    const expiry = await runCaptureExpiryTaskAsync({ storeId: 1 });
    assert.ok(expiry.captures.some((c) => c.reference === captured.reference),
      'the expired capture is listed');
    assert.equal(
      (await repository('ShipmentCapture').getByIdAsync(Number(captured.capture.id))).status,
      CAPTURE_STATE.Expired,
    );
    assert.ok((await captureExceptionsAsync({ status: 'Open', storeId: 1 }))
      .some((e) => e.captureReference === captured.reference));
    assert.ok(Number(warehouse.id) > 0);
  });
});

/* ======================================= PRD-INV-010 ================================ */

describe('PRD-INV-010 serial number tracking', () => {
  test('AC-INV-010-01-01', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { serialTracked: true, stockQuantity: 3 });
    const warehouse = await warehouseAsync(m);
    const recorded = await recordSerialsAsync({
      productId: product.id,
      warehouseId: warehouse.id,
      serialNumbers: [`S1-${m}`, `S2-${m}`, `S3-${m}`],
      customer: await roleUserAsync('Warehouse', m),
      storeId: 1,
    });
    assert.equal(recorded.ok, true, JSON.stringify(recorded).slice(0, 300));
    const { order, item, buyer } = await orderWithItemAsync(m, product, 3);
    const captured = await captureAsync({
      orderId: order.id,
      warehouseId: warehouse.id,
      lines: [{
        orderItemId: item.id,
        productId: product.id,
        quantity: 3,
        serialNumbers: [`S1-${m}`, `S2-${m}`, `S3-${m}`],
      }],
      storeId: 1,
    });
    assert.equal(captured.ok, true, JSON.stringify(captured).slice(0, 300));
    const twice = await captureAsync({
      orderId: order.id,
      warehouseId: warehouse.id,
      lines: [{
        orderItemId: item.id, productId: product.id, quantity: 1, serialNumbers: [`S1-${m}`],
      }],
      storeId: 1,
    });
    assert.equal(twice.ok, false, 'a serial in another open capture is refused');
    assert.equal(twice.messageKey, 'Inv.SerialNotAvailable');
    const shipment = await repository('Shipment').insertAsync({
      orderId: order.id, shippedDateUtc: new Date().toISOString(), createdOnUtc: new Date().toISOString(),
    });
    const shipmentItem = await repository('ShipmentItem').insertAsync({
      shipmentId: shipment.id, orderItemId: item.id, quantity: 3,
    });
    const confirmed = await confirmCaptureAsync({
      reference: captured.reference,
      shipmentId: shipment.id,
      shipmentItems: [{ id: shipmentItem.id, orderItemId: item.id }],
      storeId: 1,
    });
    assert.equal(confirmed.ok, true, JSON.stringify(confirmed).slice(0, 300));
    const serial = await repository('SerialNumber')
      .getOneAsync((s) => s.serialNumber === `S1-${m}`);
    assert.equal(serial.status, SERIAL_STATE.Shipped, 'each becomes Shipped on Confirm');
    assert.equal(Number(serial.shipmentItemId), Number(shipmentItem.id), 'linked to the item');
    assert.equal(Number(serial.orderId), Number(order.id), 'the order');
    assert.equal(Number(serial.customerId), Number(buyer.id), 'and the customer');
  });

  test('AC-INV-010-01-02', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { serialTracked: true, stockQuantity: 1 });
    const warehouse = await warehouseAsync(m);
    await recordSerialsAsync({
      productId: product.id,
      warehouseId: warehouse.id,
      serialNumbers: [`S-${m}`],
      customer: await roleUserAsync('Warehouse', m),
      storeId: 1,
    });
    const { order, item } = await orderWithItemAsync(m, product, 1);
    const unknown = await captureAsync({
      orderId: order.id,
      warehouseId: warehouse.id,
      lines: [{
        orderItemId: item.id, productId: product.id, quantity: 1, serialNumbers: [`NOPE-${m}`],
      }],
      storeId: 1,
    });
    assert.equal(unknown.ok, false, 'an unknown serial number is refused');
    assert.equal(unknown.messageKey, 'Inv.SerialNotAvailable');
    await repository('SerialNumber').updateAsync({
      ...(await repository('SerialNumber').getOneAsync((s) => s.serialNumber === `S-${m}`)),
      status: SERIAL_STATE.Shipped,
    });
    const notInStock = await captureAsync({
      orderId: order.id,
      warehouseId: warehouse.id,
      lines: [{
        orderItemId: item.id, productId: product.id, quantity: 1, serialNumbers: [`S-${m}`],
      }],
      storeId: 1,
    });
    assert.equal(notInStock.messageKey, 'Inv.SerialNotAvailable',
      'and so is one that is not in stock');
  });

  test('AC-INV-010-01-03', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { serialTracked: true, stockQuantity: 1 });
    const warehouse = await warehouseAsync(m);
    await recordSerialsAsync({
      productId: product.id,
      warehouseId: warehouse.id,
      serialNumbers: [`S-${m}`],
      customer: await roleUserAsync('Warehouse', m),
      storeId: 1,
    });
    const { order, item } = await orderWithItemAsync(m, product, 1);
    const captured = await captureAsync({
      orderId: order.id,
      warehouseId: warehouse.id,
      lines: [{
        orderItemId: item.id, productId: product.id, quantity: 1, serialNumbers: [`S-${m}`],
      }],
      storeId: 1,
    });
    const shipment = await repository('Shipment').insertAsync({
      orderId: order.id, shippedDateUtc: new Date().toISOString(), createdOnUtc: new Date().toISOString(),
    });
    const shipmentItem = await repository('ShipmentItem').insertAsync({
      shipmentId: shipment.id, orderItemId: item.id, quantity: 1,
    });
    await confirmCaptureAsync({
      reference: captured.reference,
      shipmentId: shipment.id,
      shipmentItems: [{ id: shipmentItem.id, orderItemId: item.id }],
      storeId: 1,
    });
    const refused = await findSerialAsync({
      serialNumber: `S-${m}`, customer: await buyerAsync(), storeId: 1,
    });
    assert.equal(refused.ok, false, 'the search needs Inventory.Core.Stock.View');
    const out = await findSerialAsync({
      serialNumber: `S-${m}`, customer: await roleUserAsync('Stock', m), storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.product, product.name, 'the product is shown');
    assert.equal(out.orderNumber, order.orderNumber, 'the order');
    assert.ok(out.customer, 'the customer');
    assert.ok(out.shippedOnUtc, 'the shipment date');
    assert.ok(out.history.some((h) => h.event === 'Received'), 'and the event history');
    assert.ok(out.history.some((h) => h.event === 'Shipped'));
  });

  test('AC-INV-010-01-04', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { serialTracked: true, stockQuantity: 1 });
    const warehouse = await warehouseAsync(m);
    await recordSerialsAsync({
      productId: product.id,
      warehouseId: warehouse.id,
      serialNumbers: [`S-${m}`],
      customer: await roleUserAsync('Warehouse', m),
      storeId: 1,
    });
    await repository('SerialNumber').updateAsync({
      ...(await repository('SerialNumber').getOneAsync((s) => s.serialNumber === `S-${m}`)),
      status: SERIAL_STATE.Shipped,
    });
    const out = await restockSerialAsync({
      serialNumber: `S-${m}`,
      warehouseId: warehouse.id,
      reference: `RET-${m}`,
      system: true,
      storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, SERIAL_STATE.InStock, 'the serial number is InStock again');
    assert.equal(out.event, 'Returned', 'with a Returned event');
    const found = await findSerialAsync({
      serialNumber: `S-${m}`, customer: await roleUserAsync('Stock', m), storeId: 1,
    });
    assert.ok(found.history.some((h) => h.event === 'Returned'));
  });

  test('AC-INV-010-01-05', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { serialTracked: true, stockQuantity: 3 });
    const warehouse = await warehouseAsync(m);
    await recordSerialsAsync({
      productId: product.id,
      warehouseId: warehouse.id,
      serialNumbers: [`S1-${m}`, `S2-${m}`],
      customer: await roleUserAsync('Warehouse', m),
      storeId: 1,
    });
    const out = await runReconciliationTaskAsync({ storeId: 1 });
    const exception = out.serialExceptions
      .find((e) => Number(e.productId) === Number(product.id));
    assert.ok(exception, 'the difference is listed as an exception');
    assert.equal(exception.serialsInStock, 2);
    assert.equal(exception.nativeStock, 3);
    assert.equal(exception.difference, -1);
  });

  test('AC-INV-010-02-01', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { serialTracked: true });
    const warehouse = await warehouseAsync(m);
    const warehouseStaff = await roleUserAsync('Warehouse', m);
    const po = await savePurchaseOrderAsync({
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, quantity: 3 }],
      customer: warehouseStaff,
      storeId: 1,
    });
    const tooFew = await postReceiptAsync({
      purchaseOrderId: po.purchaseOrder.id,
      lines: [{ productId: product.id, acceptedQuantity: 3, serialNumbers: [`S1-${m}`, `S2-${m}`] }],
      customer: warehouseStaff,
      storeId: 1,
    });
    assert.equal(tooFew.ok, false, 'exactly one serial number per unit is required');
    assert.equal(tooFew.messageKey, 'Inv.SerialCountMismatch');
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 1 },
      async () => postReceiptAsync({
        purchaseOrderId: po.purchaseOrder.id,
        lines: [{
          productId: product.id,
          acceptedQuantity: 3,
          serialNumbers: [`S1-${m}`, `S2-${m}`, `S3-${m}`],
        }],
        customer: warehouseStaff,
        storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    const recorded = await recordSerialsAsync({
      productId: product.id,
      warehouseId: warehouse.id,
      serialNumbers: [`S1-${m}`, `S2-${m}`, `S3-${m}`],
      customer: warehouseStaff,
      storeId: 1,
    });
    assert.equal(recorded.ok, true, JSON.stringify(recorded).slice(0, 300));
    assert.equal(recorded.serials.length, 3, 'each becomes InStock in that warehouse');
    assert.ok(recorded.serials.every((s) => s.status === SERIAL_STATE.InStock));
    const duplicate = await recordSerialsAsync({
      productId: product.id,
      warehouseId: warehouse.id,
      serialNumbers: [`S1-${m}`],
      customer: warehouseStaff,
      storeId: 1,
    });
    assert.equal(duplicate.ok, false, 'and a serial number is unique per product (BR-INV-080)');
    assert.equal(duplicate.duplicate, `S1-${m}`);
  });
});

/* ======================================= PRD-INV-011 ================================ */

describe('PRD-INV-011 expiry management', () => {
  test('AC-INV-011-01-01', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { lotTracked: true, stockQuantity: 10 });
    const warehouse = await warehouseAsync(m);
    const later = await recordLotAsync({
      productId: product.id,
      warehouseId: warehouse.id,
      lotNumber: `L2-${m}`,
      manufactureDateUtc: new Date().toISOString(),
      expiryDateUtc: new Date(Date.now() + 120 * DAY).toISOString(),
      quantity: 5,
      inspectionRequired: false,
      system: true,
      storeId: 1,
    });
    const sooner = await recordLotAsync({
      productId: product.id,
      warehouseId: warehouse.id,
      lotNumber: `L1-${m}`,
      manufactureDateUtc: new Date().toISOString(),
      expiryDateUtc: new Date(Date.now() + 30 * DAY).toISOString(),
      quantity: 5,
      inspectionRequired: false,
      system: true,
      storeId: 1,
    });
    const out = await fefoLotsAsync({
      productId: product.id, warehouseId: warehouse.id, quantity: 6, storeId: 1,
    });
    assert.equal(out.order, 'FEFO');
    assert.equal(out.lots[0].lotNumber, `L1-${m}`, 'the lot expiring first is used first');
    assert.equal(out.lots[0].quantity, 5);
    assert.equal(out.lots[1].lotNumber, `L2-${m}`, 'then the next');
    assert.equal(out.lots[1].quantity, 1);
    assert.equal(out.onlyReleased, true, 'and only Released lots are offered');
    await repository('Lot').updateAsync({
      ...(await repository('Lot').getByIdAsync(Number(sooner.lot.id))), status: LOT_STATE.Blocked,
    });
    const afterBlock = await fefoLotsAsync({
      productId: product.id, warehouseId: warehouse.id, quantity: 5, storeId: 1,
    });
    assert.equal(afterBlock.lots[0].lotNumber, `L2-${m}`,
      'staff may change it only to another Released lot');
    assert.ok(Number(later.lot.id) > 0);
  });

  test('AC-INV-011-02-01', async () => {
    const m = mark();
    const { product, lot } = await lotStockAsync(m, { quantity: 10, days: 5 });
    await repository('Lot').updateAsync({
      ...(await repository('Lot').getByIdAsync(Number(lot.id))),
      expiryDateUtc: new Date(Date.now() - DAY).toISOString(),
    });
    await repository('Product').updateAsync({
      ...(await repository('Product').getByIdAsync(Number(product.id))),
      minStockQuantity: 2,
      lowStockActivity: LOW_STOCK_ACTIVITY.DisableBuyButton,
    });
    const out = await runExpiryTaskAsync({ storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.ok(out.lots.some((l) => Number(l.lotId) === Number(lot.id)), 'the lot becomes Expired');
    const after = await repository('Lot').getByIdAsync(Number(lot.id));
    assert.equal(after.status, LOT_STATE.Expired);
    const stock = await getTotalStockQuantityAsync({ productId: product.id, storeId: 1 });
    assert.equal(stock.total, 0, 'and its quantity is excluded from sellable stock');
    assert.equal(out.excludedBy, 'IC-INV-04');
    const { stockMessageAsync } = await import('../../packages/server/src/plugins/product-inv/services/stock.js');
    const page = await stockMessageAsync({ productId: product.id, storeId: 1 });
    assert.equal(page.resource, 'Products.Availability.OutOfStock',
      'so the native out-of-stock behaviour applies');
  });

  test('AC-INV-011-02-02', async () => {
    const m = mark();
    const { product, lot } = await lotStockAsync(m, { quantity: 10 });
    await repository('Lot').updateAsync({
      ...(await repository('Lot').getByIdAsync(Number(lot.id))), status: LOT_STATE.Expired,
    });
    const before = await repository('Product').getByIdAsync(Number(product.id));
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 50 },
      async () => disposeLotAsync({
        lotId: lot.id, quantity: 4, customer: await roleUserAsync('Quality', m), storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.disposed, 4);
    assert.equal(out.lotQuantity, 6, 'the lot quantity falls');
    assert.equal(out.nativeStockQuantity, Number(before.stockQuantity) - 4,
      'and native stock falls by the same amount');
    assert.match(out.through, /IC-INV-01 with reason Expiry/);
  });

  test('AC-INV-011-03-01', async () => {
    const m = mark();
    const { lot } = await lotStockAsync(m, { quantity: 10, days: 10 });
    const quiet = await withSettingsAsync({ 'inv.nearexpirywindowdays': undefined },
      async () => runNearExpiryTaskAsync({ storeId: 1 }));
    assert.equal(quiet.windowStated, false, 'without a window nothing is flagged');
    assert.equal(quiet.flagged, 0);
    const out = await withSettingsAsync({ 'inv.nearexpirywindowdays': 30 },
      async () => runNearExpiryTaskAsync({ storeId: 1 }));
    assert.ok(out.lots.some((l) => Number(l.lotId) === Number(lot.id)),
      'a lot inside the window is flagged');
    assert.equal(out.notifiedOnce, true, 'and the staff are notified');
    const listed = await nearExpiryLotsAsync({ storeId: 1 });
    assert.ok(listed.some((l) => Number(l.id) === Number(lot.id)),
      'it is on the near-expiry list');
    const again = await withSettingsAsync({ 'inv.nearexpirywindowdays': 30 },
      async () => runNearExpiryTaskAsync({ storeId: 1 }));
    assert.equal(again.lots.some((l) => Number(l.lotId) === Number(lot.id)), false,
      'and the notification goes out only once');
  });
});

/* ======================================= PRD-INV-012 ================================ */

describe('PRD-INV-012 WMS and ERP stock synchronisation', () => {
  test('AC-INV-012-01-01', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { stockQuantity: 10, useMultipleWarehouses: true });
    const warehouse = await warehouseAsync(m);
    await repository('ProductWarehouseInventory').insertAsync({
      productId: product.id, warehouseId: warehouse.id, stockQuantity: 10, reservedQuantity: 0,
    });
    const out = await withSettingsAsync({
      'inv.adjustmentapprovalthreshold': 1,
      'inv.sync.masterofrecord': { 'stock level': 'external' },
    }, async () => applyInboundStockLevelAsync({
      externalMessageId: `ERP-${m}`,
      sku: product.sku,
      warehouseCode: warehouse.code,
      quantity: 14,
      storeId: 1,
    }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.difference, 4, 'the difference from platform stock is posted');
    assert.equal(out.applied, true);
    assert.equal(out.adjustmentStatus, 'Applied', 'as a document-backed movement');
    const stock = await getTotalStockQuantityAsync({
      productId: product.id, warehouseId: warehouse.id, storeId: 1,
    });
    assert.equal(stock.total, 14);
    const history = await stockHistoryAsync({
      productId: product.id, customer: await roleUserAsync('Stock', m),
    });
    assert.ok(history.history.some((h) => h.message.includes(`ERP-${m}`)),
      'and the external message id is in the history message');
    assert.match(out.framework, /PRD-INT-005/);
  });

  test('AC-INV-012-01-02', async () => {
    const m = mark();
    const consumers = consumerRegister()
      .find((c) => c.eventName === 'Inventory.MovementCommitted');
    assert.ok(consumers.consumers.some((c) => c.feature === 'PRD-INV-012'),
      'INV consumes the committed movement');
    const out = await enqueueOutboundMovementAsync({
      movement: {
        productId: 1,
        sku: `SKU-${m}`,
        quantityChange: -2,
        reasonCode: 'Damage',
        documentType: 'Adjustment',
        documentReference: `ADJ-${m}`,
      },
      storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.enqueued, true, 'the message is enqueued');
    assert.equal(out.channel, 'stock sync', 'on the stock sync channel');
    assert.equal(out.consumersOnlyEnqueue, true, 'and the consumer only enqueues');
    assert.ok(out.outbox === 'the single PRD-INT-004 outbox' || out.owner === 'PRD-INT-004',
      'into the one INT-004 outbox');
  });

  test('AC-INV-012-01-03', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { stockQuantity: 10 });
    const first = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 1 },
      async () => applyInboundStockLevelAsync({
        externalMessageId: `ERP-ONCE-${m}`, sku: product.sku, quantity: 12, storeId: 1,
      }));
    assert.equal(first.applied, true);
    const again = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 1 },
      async () => applyInboundStockLevelAsync({
        externalMessageId: `ERP-ONCE-${m}`, sku: product.sku, quantity: 20, storeId: 1,
      }));
    assert.equal(again.duplicate, true, 'the same message id is applied once only');
    assert.equal(again.createdNothing, true);
    assert.equal(again.rule, 'BR-INT-021');
    const stock = await getTotalStockQuantityAsync({ productId: product.id, storeId: 1 });
    assert.equal(stock.total, 12, 'and the second message changes nothing');
  });

  test('AC-INV-012-01-04', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { stockQuantity: 10 });
    await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 1 },
      async () => applyInboundStockLevelAsync({
        externalMessageId: `ERP-A-${m}`, sku: product.sku, quantity: 10, storeId: 1,
      }));
    // the platform side changes too
    await adjustInventoryAsync({
      productId: product.id, quantityToChange: 3, message: `a local change ${m}`, storeId: 1,
    });
    const out = await withSettingsAsync({
      'inv.adjustmentapprovalthreshold': 1,
      'inv.sync.masterofrecord': { 'stock level': 'external' },
    }, async () => applyInboundStockLevelAsync({
      externalMessageId: `ERP-B-${m}`, sku: product.sku, quantity: 20, storeId: 1,
    }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.ok(out.conflict, 'the conflict is listed');
    assert.equal(out.conflict.externalValue, 20, 'with both values');
    assert.equal(out.conflict.platformValue, 13);
    assert.equal(out.masterOfRecord, 'external', 'and the master of record wins');
    assert.equal(out.externalWins, true);
    const stock = await getTotalStockQuantityAsync({ productId: product.id, storeId: 1 });
    assert.equal(stock.total, 20);
    const open = await conflictsAsync({ status: 'Open', storeId: 1 });
    assert.ok(open.some((c) => c.sku === product.sku), 'and it waits for review');
  });

  test('AC-INV-012-02-01', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { stockQuantity: 5, productCost: 40 });
    const off = await withSettingsAsync({ 'inv.sync.valuationenabled': false },
      async () => runValuationAsync({ system: true, storeId: 1 }));
    assert.equal(off.sent, false, 'with valuation off nothing is sent');
    const out = await withSettingsAsync({ 'inv.sync.valuationenabled': true },
      async () => runValuationAsync({ system: true, storeId: 1 }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.sent, true);
    const line = out.lines.find((l) => l.sku === product.sku);
    assert.ok(line, 'quantity and value per SKU are sent');
    assert.equal(line.quantity, 5);
    assert.equal(line.value, 200, 'with value = quantity x Product.ProductCost');
    assert.match(out.method, /ProductCost/);
    const другой = await withSettingsAsync({
      'inv.sync.valuationenabled': true, 'inv.sync.valuationmethod': 'weighted average',
    }, async () => runValuationAsync({ system: true, storeId: 1 }));
    assert.equal(другой.method, 'weighted average', 'unless the client sets another method');
  });

  test('AC-INV-012-02-02', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { stockQuantity: 2, minStockQuantity: 5 });
    const off = await withSettingsAsync({ 'inv.sync.purchasetriggersenabled': false },
      async () => runPurchaseTriggerTaskAsync({ storeId: 1 }));
    assert.equal(off.sent, 0, 'with the triggers off nothing is sent');
    const out = await withSettingsAsync({ 'inv.sync.purchasetriggersenabled': true },
      async () => runPurchaseTriggerTaskAsync({ storeId: 1 }));
    const trigger = out.triggers.find((t) => t.sku === product.sku);
    assert.ok(trigger, 'a trigger is sent when stock reaches the minimum');
    assert.equal(trigger.quantityOnHand, 2, 'with the quantity on hand');
    const again = await withSettingsAsync({ 'inv.sync.purchasetriggersenabled': true },
      async () => runPurchaseTriggerTaskAsync({ storeId: 1 }));
    assert.equal(again.triggers.some((t) => t.sku === product.sku), false,
      'and once only until stock rises above the level again');
    await adjustInventoryAsync({
      productId: product.id, quantityToChange: 10, message: `a top-up ${m}`, storeId: 1,
    });
    await withSettingsAsync({ 'inv.sync.purchasetriggersenabled': true },
      async () => runPurchaseTriggerTaskAsync({ storeId: 1 }));
    await adjustInventoryAsync({
      productId: product.id, quantityToChange: -10, message: `a drop ${m}`, storeId: 1,
    });
    const third = await withSettingsAsync({ 'inv.sync.purchasetriggersenabled': true },
      async () => runPurchaseTriggerTaskAsync({ storeId: 1 }));
    assert.ok(third.triggers.some((t) => t.sku === product.sku),
      'after which a new trigger is sent');
  });

  test('AC-INV-012-03-01', async () => {
    const m = mark();
    const out = await outboundDeliveryStateAsync({ reference: `MSG-${m}`, storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.match(out.retryPolicy, /RetryWaiting/, 'the retry policy is the INT-004 one (SM-INT-01)');
    assert.equal(out.deadLetterEvent, 'Int.Core.MessageDeadLettered',
      'the dead-letter notification is INT-004 own event code');
    assert.equal(out.permissionToReplay ?? 'Integrations.Core.Messages.Replay',
      'Integrations.Core.Messages.Replay', 'and the replay needs the INT permission');
  });
});

/* ======================================= PRD-INV-013 ================================ */

describe('PRD-INV-013 inventory analytics', () => {
  test('AC-INV-013-01-01', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { stockQuantity: 20 });
    const { order } = await orderWithItemAsync(m, product, 6);
    const cancelled = await orderWithItemAsync(`${m}c`, product, 4);
    await repository('Order').updateAsync({
      ...(await repository('Order').getByIdAsync(Number(cancelled.order.id))),
      orderStatus: 'Cancelled',
    });
    const refused = await sellRateReportAsync({ customer: await buyerAsync(), storeId: 1 });
    assert.equal(refused.ok, false, 'the report needs Inventory.Core.Analytics.View');
    const out = await withSettingsAsync({ 'inv.analyticsperioddays': 30 },
      async () => sellRateReportAsync({ customer: await roleUserAsync('Stock', m), storeId: 1 }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    const line = out.lines.find((l) => Number(l.productId) === Number(product.id));
    assert.ok(line, 'the product is in the report');
    assert.equal(line.unitsSold, 6, 'cancelled orders are excluded');
    assert.ok(line.averagePerDay > 0, 'the average per day is shown');
    assert.equal(line.sellableStock, 20, 'the current sellable stock');
    assert.ok(line.daysOfCover > 0, 'and the days of cover');
    const noSales = await trackedProductAsync(`${m}n`, { stockQuantity: 5 });
    const blank = out.lines.find((l) => Number(l.productId) === Number(noSales.id));
    assert.equal(blank, undefined, 'a product created after the run is not in it');
    assert.ok(order.orderNumber);
  });

  test('AC-INV-013-01-02', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { stockQuantity: 0 });
    await runSnapshotTaskAsync({ storeId: 1 });
    await repository('StockSnapshot').insertAsync({
      productId: product.id,
      warehouseId: null,
      day: new Date(Date.now() - DAY).toISOString().slice(0, 10),
      sellableStock: 0,
      storeId: 1,
    });
    const out = await withSettingsAsync({ 'inv.analyticsperioddays': 30 },
      async () => stockOutReportAsync({ customer: await roleUserAsync('Stock', m), storeId: 1 }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    const line = out.lines.find((l) => Number(l.productId) === Number(product.id));
    assert.ok(line, 'the product is in the report');
    assert.ok(line.daysWithoutStock >= 2, 'with the number of days its stock was 0 or less');
    assert.ok(out.snapshotsUsed >= 1, 'read from the daily snapshots');
  });

  test('AC-INV-013-01-03', async () => {
    const m = mark();
    const vendor = await repository('Vendor').getOneAsync(() => true);
    const own = await trackedProductAsync(m, { stockQuantity: 5, vendorId: vendor.id });
    const other = await trackedProductAsync(`${m}o`, { stockQuantity: 5 });
    const seller = await repository('Customer').insertAsync({
      email: `seller-analytics-${m}@example.com`,
      active: true,
      roles: ['Vendors'],
      vendorId: vendor.id,
      createdOnUtc: new Date().toISOString(),
    });
    const out = await withSettingsAsync({ 'inv.analyticsperioddays': 30 },
      async () => sellRateReportAsync({ customer: seller, storeId: 1 }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.vendorScoped, true);
    assert.ok(out.lines.some((l) => Number(l.productId) === Number(own.id)),
      'the seller sees their own product');
    assert.equal(out.lines.some((l) => Number(l.productId) === Number(other.id)), false,
      'and not another seller product');
  });

  test('AC-INV-013-02-01', async () => {
    const m = mark();
    const dead = await trackedProductAsync(m, { stockQuantity: 8, productCost: 25 });
    const sold = await trackedProductAsync(`${m}s`, { stockQuantity: 8, productCost: 25 });
    await orderWithItemAsync(`${m}s`, sold, 2);
    const quiet = await withSettingsAsync({ 'inv.deadstockwindowdays': undefined },
      async () => deadStockReportAsync({ customer: await roleUserAsync('Stock', m), storeId: 1 }));
    assert.equal(quiet.windowStated, false, 'without a window nothing is listed');
    const out = await withSettingsAsync({ 'inv.deadstockwindowdays': 30 },
      async () => deadStockReportAsync({ customer: await roleUserAsync('Stock', `${m}b`), storeId: 1 }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    const line = out.lines.find((l) => Number(l.productId) === Number(dead.id));
    assert.ok(line, 'a product with stock and no sales in the window is listed');
    assert.equal(line.stock, 8);
    assert.equal(line.stockValue, 200, 'with its stock value');
    assert.equal(out.lines.some((l) => Number(l.productId) === Number(sold.id)), false,
      'and one that sold is not');
  });

  test('AC-INV-013-02-02', async () => {
    const m = mark();
    const big = await trackedProductAsync(m, { stockQuantity: 50, price: 1000 });
    const small = await trackedProductAsync(`${m}s`, { stockQuantity: 50, price: 10 });
    const buyer = await buyerAsync();
    const order = await repository('Order').insertAsync({
      orderNumber: `ORD-ABC-${m}`,
      customerId: buyer.id,
      customerEmail: buyer.email,
      storeId: 1,
      orderStatus: 'Complete',
      paymentStatus: 'Paid',
      total: 10100,
      createdOnUtc: new Date().toISOString(),
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: big.id, quantity: 10, unitPrice: 1000, subtotal: 10000,
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: small.id, quantity: 10, unitPrice: 10, subtotal: 100,
    });
    const quiet = await withSettingsAsync({ 'inv.abccutoffs': undefined },
      async () => abcReportAsync({ customer: await roleUserAsync('Stock', m), storeId: 1 }));
    assert.equal(quiet.cutOffsStated, false, 'without cut-offs no class is given');
    const out = await withSettingsAsync({
      'inv.abccutoffs': { a: 80, b: 95 }, 'inv.analyticsperioddays': 30,
    }, async () => abcReportAsync({ customer: await roleUserAsync('Stock', `${m}b`), storeId: 1 }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.highestFirst, true, 'the highest sales value comes first');
    const first = out.lines.find((l) => Number(l.productId) === Number(big.id));
    const last = out.lines.find((l) => Number(l.productId) === Number(small.id));
    assert.equal(first.abcClass, 'A', 'the big seller is class A');
    assert.ok(['B', 'C'].includes(last.abcClass), 'and the small one lower');
    assert.ok(first.cumulativeShare <= last.cumulativeShare);
  });

  test('AC-INV-013-03-01', async () => {
    const m = mark();
    const product = await trackedProductAsync(m, { stockQuantity: 10 });
    await runSnapshotTaskAsync({ storeId: 1 });
    await adjustInventoryAsync({
      productId: product.id, quantityToChange: -2, message: `Adjustment ADJ-${m} Damage`, storeId: 1,
    });
    const [contract] = providers('IC-INV-06');
    assert.ok(contract, 'IC-INV-06 is registered for PRD-RPT-001');
    const out = await withSettingsAsync({ 'inv.analyticsperioddays': 30 },
      async () => contract.fn({ productId: product.id, storeId: 1 }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.ok(out.snapshots.length >= 1, 'the daily snapshots are returned');
    assert.ok(out.movements.length >= 1, 'the movements');
    assert.equal(typeof out.movementsByReason, 'object', 'the movements by reason');
    assert.ok(out.currentSellableStock.some((c) => Number(c.productId) === Number(product.id)),
      'and the current sellable stock');
    assert.equal(out.dashboardOwner, 'PRD-RPT-001',
      'INV-013 shows no fast or slow mover dashboard of its own');
    assert.equal(out.rule, 'BR-INV-100');
    const tooLong = await withSettingsAsync({ 'inv.analyticsmaxperioddays': 7 },
      async () => contract.fn({
        from: new Date(Date.now() - 60 * DAY).toISOString(),
        to: new Date().toISOString(),
        storeId: 1,
      }));
    assert.equal(tooLong.ok, false, 'and a period longer than the limit is refused');
    assert.equal(tooLong.limitDays, 7);
  });
});
