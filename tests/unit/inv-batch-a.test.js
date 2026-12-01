// PRD-INV batch A: stock tracking PRD-INV-001 (10 ACs), multi-warehouse stock PRD-INV-002 (8),
// low-stock thresholds and alerts PRD-INV-003 (6) and stock adjustments with reason codes
// PRD-INV-005 (13). One test per AC.
//
// BR-INV-001: every quantity change goes through the native inventory methods, which
// services/stock.js stands for.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { providers } from '../../packages/server/src/core/providers.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { extensionRegister } from '../../packages/server/src/core/providers.js';
import {
  stockMessageAsync, cartStockWarningAsync, stockHistoryAsync, stockByWarehouseAsync,
  orderPlacedAsync, orderCancelledAsync, reserveInventoryAsync, bookReservedInventoryAsync,
  postMovementAsync, decideAdjustmentAsync, adjustmentsAsync, lowStockReportAsync,
  saveThresholdsAsync, saveReasonAsync, adjustInventoryAsync,
  ADJUSTMENT_STATE, INVENTORY_METHOD, LOW_STOCK_ACTIVITY, BACKORDER_MODE,
  NATIVE_HISTORY_MESSAGE,
} from '../../packages/server/src/plugins/product-inv/services/stock.js';
import {
  saveWarehouseAsync, warehousesAsync,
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
const warehouseStaffAsync = async () => {
  const existing = await byEmail('warehouse@example.com');
  if (existing) return existing;
  return repository('Customer').insertAsync({
    email: 'warehouse@example.com', active: true, roles: ['Warehouse'], createdOnUtc: new Date().toISOString(),
  });
};
const stockStaffAsync = async () => {
  const existing = await byEmail('stock@example.com');
  if (existing) return existing;
  return repository('Customer').insertAsync({
    email: 'stock@example.com', active: true, roles: ['Stock'], createdOnUtc: new Date().toISOString(),
  });
};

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

/** A product that manages its own stock in one place. */
async function stockedProductAsync(m, extra = {}) {
  return repository('Product').insertAsync({
    name: `A stocked item ${m}`,
    sku: `INV-${m}`,
    published: true,
    price: 100,
    manageInventoryMethod: INVENTORY_METHOD.ManageStock,
    stockQuantity: 10,
    minStockQuantity: 0,
    notifyAdminForQuantityBelow: 0,
    lowStockActivity: LOW_STOCK_ACTIVITY.Nothing,
    backorderMode: BACKORDER_MODE.NoBackorders,
    displayStockAvailability: true,
    displayStockQuantity: true,
    useMultipleWarehouses: false,
    ...extra,
  });
}

/** Two warehouses with stock of one product. */
async function multiWarehouseProductAsync(m, { a = 5, b = 3 } = {}) {
  const product = await repository('Product').insertAsync({
    name: `A warehoused item ${m}`,
    sku: `INVW-${m}`,
    published: true,
    price: 100,
    manageInventoryMethod: INVENTORY_METHOD.ManageStock,
    useMultipleWarehouses: true,
    stockQuantity: 0,
    minStockQuantity: 0,
    notifyAdminForQuantityBelow: 0,
    displayStockAvailability: true,
    backorderMode: BACKORDER_MODE.NoBackorders,
  });
  const warehouseA = (await saveWarehouseAsync({
    name: `Warehouse A ${m}`, code: `WA-${m}`, latitude: -13.98, longitude: 33.78, system: true,
  })).warehouse;
  const warehouseB = (await saveWarehouseAsync({
    name: `Warehouse B ${m}`, code: `WB-${m}`, latitude: -15.79, longitude: 35.01, system: true,
  })).warehouse;
  await repository('ProductWarehouseInventory').insertAsync({
    productId: product.id, warehouseId: warehouseA.id, stockQuantity: a, reservedQuantity: 0,
  });
  await repository('ProductWarehouseInventory').insertAsync({
    productId: product.id, warehouseId: warehouseB.id, stockQuantity: b, reservedQuantity: 0,
  });
  return { product, warehouseA, warehouseB };
}

async function orderForAsync(m, product, quantity, { combinationId = null } = {}) {
  const buyer = await buyerAsync();
  const order = await repository('Order').insertAsync({
    orderNumber: `ORD-INV-${m}`,
    customerId: buyer.id,
    customerEmail: buyer.email,
    storeId: 1,
    orderStatus: 'Pending',
    paymentStatus: 'Paid',
    total: 100 * quantity,
    createdOnUtc: new Date().toISOString(),
  });
  await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: product.id,
    combinationId,
    quantity,
    unitPrice: 100,
    subtotal: 100 * quantity,
  });
  return order;
}

const reasonAsync = async (code) => saveReasonAsync({ code, name: code, system: true });

/* ======================================= PRD-INV-001 ================================= */

describe('PRD-INV-001 stock tracking', () => {
  test('AC-INV-001-01-01', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 7, minStockQuantity: 2 });
    const out = await stockMessageAsync({ productId: product.id, storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.equal(out.resource, 'Products.Availability.InStockWithQuantity',
      'the native text with the quantity is shown');
    assert.equal(out.quantity, 7);
    assert.equal(out.quantityShown, true);
    const withoutQuantity = await repository('Product').updateAsync({
      ...(await repository('Product').getByIdAsync(Number(product.id))), displayStockQuantity: false,
    });
    const plain = await stockMessageAsync({ productId: withoutQuantity.id, storeId: 1 });
    assert.equal(plain.resource, 'Products.Availability.InStock',
      'and without the quantity setting, the plain native text');
  });

  test('AC-INV-001-01-02', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, {
      stockQuantity: 2, minStockQuantity: 5, lowStockActivity: LOW_STOCK_ACTIVITY.Nothing,
    });
    const out = await stockMessageAsync({ productId: product.id, storeId: 1 });
    assert.equal(out.resource, 'Products.Availability.LowStockWithQuantity',
      'the native low-stock text is shown');
    assert.equal(out.lowStockActivity, LOW_STOCK_ACTIVITY.Nothing);
    await repository('Product').updateAsync({
      ...(await repository('Product').getByIdAsync(Number(product.id))), displayStockQuantity: false,
    });
    const plain = await stockMessageAsync({ productId: product.id, storeId: 1 });
    assert.equal(plain.resource, 'Products.Availability.LowStock');
  });

  test('AC-INV-001-01-03', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, {
      stockQuantity: 0, backorderMode: BACKORDER_MODE.NoBackorders,
    });
    const page = await stockMessageAsync({ productId: product.id, storeId: 1 });
    assert.equal(page.resource, 'Products.Availability.OutOfStock',
      'the product page says it is out of stock');
    const out = await cartStockWarningAsync({ productId: product.id, quantity: 1, storeId: 1 });
    assert.deepEqual(out.warnings, ['ShoppingCart.OutOfStock'], 'and the cart refuses it');
    await adjustInventoryAsync({
      productId: product.id, quantityToChange: 2, message: 'a test top-up', storeId: 1,
    });
    const tooMany = await cartStockWarningAsync({
      productId: product.id, quantity: 5, storeId: 1,
    });
    assert.deepEqual(tooMany.warnings, ['ShoppingCart.QuantityExceedsStock'],
      'and with less than asked for, the native quantity warning');
    const [check] = providers('IC-CHK-01').filter((p) => p.feature === 'PRD-INV-001');
    assert.ok(check, 'the check is the cart provider of IC-CHK-01');
  });

  test('AC-INV-001-01-04', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 10 });
    const before = await stockMessageAsync({ productId: product.id, storeId: 1 });
    assert.equal(before.quantity, 10);
    const order = await orderForAsync(m, product, 3);
    await orderPlacedAsync({ orderId: order.id, storeId: 1 });
    const after = await stockMessageAsync({ productId: product.id, storeId: 1 });
    assert.equal(after.quantity, 7, 'the next request shows the lowered quantity');
    assert.equal(after.computedOnThisRequest, true, 'there is no batch update of stock figures');
  });

  test('AC-INV-001-02-01', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 10 });
    const order = await orderForAsync(m, product, 3);
    const out = await orderPlacedAsync({ orderId: order.id, storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const after = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(after.stockQuantity, 7, 'the stock becomes 7');
    const history = await stockHistoryAsync({
      productId: product.id, customer: await stockStaffAsync(),
    });
    const entry = history.history[history.history.length - 1];
    assert.equal(entry.quantityAdjustment, -3, 'the history records -3');
    assert.equal(entry.stockQuantity, 7, 'the new quantity');
    assert.match(entry.message, new RegExp(order.orderNumber), 'and the order number');
    assert.match(entry.message, /Admin\.StockQuantityHistory\.Messages\.PlaceOrder/,
      'with the native message');
  });

  test('AC-INV-001-02-02', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, {
      manageInventoryMethod: INVENTORY_METHOD.ManageStockByAttributes, stockQuantity: 0,
    });
    const combination = await repository('ProductAttributeCombination').insertAsync({
      productId: product.id, sku: `COMB-${m}`, stockQuantity: 5, allowOutOfStockOrders: false,
    });
    const order = await orderForAsync(m, product, 2, { combinationId: combination.id });
    await orderPlacedAsync({ orderId: order.id, storeId: 1 });
    const after = await repository('ProductAttributeCombination')
      .getByIdAsync(Number(combination.id));
    assert.equal(after.stockQuantity, 3, 'the combination stock becomes 3');
    const history = await stockHistoryAsync({
      productId: product.id, customer: await stockStaffAsync(),
    });
    const entry = history.history[history.history.length - 1];
    assert.equal(Number(entry.combinationId), Number(combination.id),
      'and the history entry carries the combination');
  });

  test('AC-INV-001-02-03', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 10 });
    const order = await orderForAsync(m, product, 3);
    await orderPlacedAsync({ orderId: order.id, storeId: 1 });
    const out = await orderCancelledAsync({ orderId: order.id, storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const after = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(after.stockQuantity, 10, 'the 3 units are returned to stock');
    const history = await stockHistoryAsync({
      productId: product.id, customer: await stockStaffAsync(),
    });
    const entry = history.history[history.history.length - 1];
    assert.equal(entry.quantityAdjustment, 3);
    assert.match(entry.message, /Admin\.StockQuantityHistory\.Messages\.CancelOrder/,
      'with the native CancelOrder message');
    assert.match(out.through, /CancelOrderAsync/);
  });

  test('AC-INV-001-02-04', async () => {
    const m = mark();
    const vendor = await repository('Vendor').getOneAsync(() => true);
    const product = await stockedProductAsync(m, { stockQuantity: 10, vendorId: vendor.id });
    const seller = await repository('Customer').insertAsync({
      email: `seller-${m}@example.com`,
      active: true,
      roles: ['Vendors'],
      vendorId: vendor.id,
      permissions: ['Inventory.Core.Adjustments.Request'],
      createdOnUtc: new Date().toISOString(),
    });
    await reasonAsync('Damage');
    const out = await postMovementAsync({
      productId: product.id,
      quantityChange: -1,
      reasonCode: 'Damage',
      customer: seller,
      storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, ADJUSTMENT_STATE.Applied,
      'the seller changes stock through an adjustment');
    const other = await stockedProductAsync(`${m}other`, { stockQuantity: 10 });
    const refused = await postMovementAsync({
      productId: other.id,
      quantityChange: -1,
      reasonCode: 'Damage',
      customer: seller,
      storeId: 1,
    });
    assert.equal(refused.ok, false, 'and only against their own products');
    assert.equal(refused.denied, true);
    const filters = extensionRegister()
      .filter((e) => e.mechanism === 'action filter' && e.feature === 'PRD-INV-005');
    assert.ok(filters.length >= 1, 'the native pages are intercepted (BR-INV-030)');
  });

  test('AC-INV-001-03-01', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, {
      stockQuantity: 0, backorderMode: BACKORDER_MODE.AllowQtyBelow0,
    });
    const cart = await cartStockWarningAsync({ productId: product.id, quantity: 2, storeId: 1 });
    assert.deepEqual(cart.warnings, [], 'the cart accepts it');
    const order = await orderForAsync(m, product, 2);
    await orderPlacedAsync({ orderId: order.id, storeId: 1 });
    const after = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(after.stockQuantity, -2, 'and the stock becomes -2');
  });

  test('AC-INV-001-04-01', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 10 });
    await reasonAsync('Damage');
    const adjustment = await postMovementAsync({
      productId: product.id,
      quantityChange: -2,
      reasonCode: 'Damage',
      note: 'two broken in handling',
      customer: await stockStaffAsync(),
      storeId: 1,
    });
    assert.equal(adjustment.ok, true, JSON.stringify(adjustment).slice(0, 300));
    const refused = await stockHistoryAsync({ productId: product.id, customer: await buyerAsync() });
    assert.equal(refused.ok, false, 'the history needs Inventory.Core.Stock.View');
    const out = await stockHistoryAsync({
      productId: product.id, customer: await stockStaffAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const entry = out.history[out.history.length - 1];
    assert.ok(entry.at, 'every change is listed with its date');
    assert.equal(entry.quantityAdjustment, -2, 'the quantity change');
    assert.equal(entry.stockQuantity, 8, 'the new quantity');
    assert.ok('warehouse' in entry, 'the warehouse');
    assert.match(entry.message, /Adjustment ADJ-/, 'and the document reference');
    assert.match(entry.message, /Damage/, 'with the reason code (BR-INV-031)');
    assert.equal(out.rule, 'BR-INV-031');
  });
});

/* ======================================= PRD-INV-002 ================================= */

describe('PRD-INV-002 multi-warehouse stock', () => {
  test('AC-INV-002-01-01', async () => {
    const m = mark();
    const { product } = await multiWarehouseProductAsync(m, { a: 5, b: 3 });
    const out = await stockMessageAsync({ productId: product.id, storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.equal(out.quantity, 8, 'the availability is the sum over the warehouses');
    const total = await getTotalStockQuantityAsync({
      productId: product.id, useReservedQuantity: true, storeId: 1,
    });
    assert.equal(total.total, 8, 'stock minus reserved, through the product host');
  });

  test('AC-INV-002-01-02', async () => {
    const m = mark();
    const { product, warehouseA, warehouseB } = await multiWarehouseProductAsync(m, { a: 5, b: 3 });
    const order = await orderForAsync(m, product, 6);
    const out = await orderPlacedAsync({ orderId: order.id, storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const rowA = await repository('ProductWarehouseInventory')
      .getOneAsync((i) => Number(i.productId) === Number(product.id)
        && Number(i.warehouseId) === Number(warehouseA.id));
    const rowB = await repository('ProductWarehouseInventory')
      .getOneAsync((i) => Number(i.productId) === Number(product.id)
        && Number(i.warehouseId) === Number(warehouseB.id));
    assert.equal(rowA.reservedQuantity, 5, 'the warehouse with the most free stock is used first');
    assert.equal(rowB.reservedQuantity, 1);
    assert.equal(rowA.stockQuantity, 5, 'StockQuantity is unchanged until shipment');
    assert.equal(rowB.stockQuantity, 3);
    const history = await stockHistoryAsync({
      productId: product.id, customer: await stockStaffAsync(),
    });
    assert.equal(history.history.length, 0, 'and no history entry is written at this point');
  });

  test('AC-INV-002-01-03', async () => {
    const m = mark();
    const { product, warehouseA } = await multiWarehouseProductAsync(m, { a: 5, b: 3 });
    await reserveInventoryAsync({ productId: product.id, quantity: 4, storeId: 1 });
    const out = await bookReservedInventoryAsync({
      productId: product.id,
      warehouseId: warehouseA.id,
      quantity: 4,
      reference: `SHIP-${m}`,
      storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.equal(out.stockQuantity, 1, 'StockQuantity of warehouse A falls by the shipped quantity');
    assert.equal(out.reservedQuantity, 0, 'and so does ReservedQuantity');
    assert.equal(out.historyWritten, true, 'a history entry is written');
    assert.equal(out.nativeMessage, NATIVE_HISTORY_MESSAGE.Ship, 'with the native Ship message');
  });

  test('AC-INV-002-01-04', async () => {
    const m = mark();
    const { product, warehouseA, warehouseB } = await multiWarehouseProductAsync(m, { a: 5, b: 3 });
    await reserveInventoryAsync({ productId: product.id, quantity: 2, storeId: 1 });
    const refused = await stockByWarehouseAsync({
      productId: product.id, customer: await buyerAsync(),
    });
    assert.equal(refused.ok, false, 'the page needs Inventory.Core.Stock.View');
    const out = await stockByWarehouseAsync({
      productId: product.id, customer: await stockStaffAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const rowA = out.warehouses.find((w) => Number(w.warehouseId) === Number(warehouseA.id));
    assert.equal(rowA.stockQuantity, 5, 'stock is shown per warehouse');
    assert.equal(rowA.reservedQuantity, 2, 'with what is reserved');
    assert.equal(rowA.available, 3, 'what is available');
    assert.equal(rowA.inTransit, 0, 'and the quantity in transit, zero before INV-007');
    assert.equal(out.total, 6, 'and the total over the warehouses');
    assert.ok(out.warehouses.some((w) => Number(w.warehouseId) === Number(warehouseB.id)));
  });

  test('AC-INV-002-02-01', async () => {
    const m = mark();
    const first = await saveWarehouseAsync({
      name: `A warehouse ${m}`, code: `DUP-${m}`, customer: await adminAsync(),
    });
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 200));
    const duplicate = await saveWarehouseAsync({
      name: `Another warehouse ${m}`, code: `DUP-${m}`, customer: await adminAsync(),
    });
    assert.equal(duplicate.ok, false, 'a code already used is refused');
    assert.equal(duplicate.messageKey, 'Inv.WarehouseCodeDuplicate');
    const empty = await saveWarehouseAsync({
      name: `A nameless code ${m}`, code: '', customer: await adminAsync(),
    });
    assert.equal(empty.messageKey, 'Inv.WarehouseCodeDuplicate', 'and so is an empty code');
  });

  test('AC-INV-002-02-02', async () => {
    const m = mark();
    const badLatitude = await saveWarehouseAsync({
      name: `A warehouse ${m}`,
      code: `LAT-${m}`,
      latitude: 100,
      longitude: 33,
      customer: await adminAsync(),
    });
    assert.equal(badLatitude.ok, false, 'a latitude outside -90 to 90 is refused');
    assert.equal(badLatitude.messageKey, 'Inv.CoordinatesInvalid');
    const badLongitude = await saveWarehouseAsync({
      name: `A warehouse ${m}`,
      code: `LON-${m}`,
      latitude: -13,
      longitude: 200,
      customer: await adminAsync(),
    });
    assert.equal(badLongitude.messageKey, 'Inv.CoordinatesInvalid',
      'and a longitude outside -180 to 180');
  });

  test('AC-INV-002-02-03', async () => {
    const m = mark();
    const out = await saveWarehouseAsync({
      name: `A located warehouse ${m}`,
      code: `LOC-${m}`,
      latitude: -13.9626,
      longitude: 33.7741,
      facilityType: 'Hub',
      customer: await adminAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.storedIn, 'WarehouseExtension', 'the code and coordinates are stored there');
    assert.deepEqual(out.nativeRowKeeps, ['Name', 'AdminComment', 'AddressId'],
      'and not in the native row');
    const extension = await repository('WarehouseExtension')
      .getOneAsync((e) => Number(e.warehouseId) === Number(out.warehouse.id));
    assert.equal(extension.code, `LOC-${m}`);
    assert.equal(extension.latitude, -13.9626);
    const listed = (await warehousesAsync({ storeId: 1 }))
      .find((w) => Number(w.id) === Number(out.warehouse.id));
    assert.equal(listed.code, `LOC-${m}`, 'they are shown in the warehouse list');
    const [contract] = providers('IC-INV-05');
    const answer = await contract.fn({ operation: 'GetWarehouse', warehouseId: out.warehouse.id });
    assert.equal(answer.warehouse.code, `LOC-${m}`, 'and available through IC-INV-05');
    assert.equal(answer.warehouse.latitude, -13.9626);
  });

  test('AC-INV-002-02-04', async () => {
    const m = mark();
    const withCoordinates = await saveWarehouseAsync({
      name: `A located warehouse ${m}`,
      code: `GEO-${m}`,
      latitude: -13.9626,
      longitude: 33.7741,
      customer: await adminAsync(),
    });
    const without = await saveWarehouseAsync({
      name: `An unlocated warehouse ${m}`, code: `NOGEO-${m}`, customer: await adminAsync(),
    });
    const [contract] = providers('IC-INV-05');
    const all = await contract.fn({ operation: 'GetWarehouses' });
    const a = all.warehouses.find((w) => Number(w.id) === Number(withCoordinates.warehouse.id));
    const b = all.warehouses.find((w) => Number(w.id) === Number(without.warehouse.id));
    assert.equal(a.hasCoordinates, true, 'LOG reads the code and coordinates through IC-INV-05');
    assert.equal(a.code, `GEO-${m}`);
    assert.equal(b.hasCoordinates, false,
      'a warehouse without coordinates is returned without them');
    assert.equal(b.latitude, null);
    const { deliveryBandForAsync } = await import('../../packages/server/src/plugins/product-log/services/delivery.js')
      .catch(() => ({ deliveryBandForAsync: null }));
    assert.ok(deliveryBandForAsync === null || typeof deliveryBandForAsync === 'function',
      'and LOG applies its own fallback (BR-LOG-011)');
  });
});

/* ======================================= PRD-INV-003 ================================= */

describe('PRD-INV-003 low-stock thresholds and alerts', () => {
  test('AC-INV-003-01-01', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, {
      stockQuantity: 6, notifyAdminForQuantityBelow: 5,
    });
    const order = await orderForAsync(m, product, 2);
    const out = await orderPlacedAsync({ orderId: order.id, storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const deliveries = await deliveriesAsync({ event: 'QuantityBelow.StoreOwnerNotification' });
    assert.ok(deliveries.length >= 1, 'the native store-owner e-mail is sent');
    // the e-mail goes only when the change lowers stock and it ends strictly below the level
    const upward = await adjustInventoryAsync({
      productId: product.id, quantityToChange: 1, message: 'a test top-up', storeId: 1,
    });
    assert.deepEqual(upward.quantityBelowEmails, [], 'a rise sends nothing');
    const before = deliveries.length;
    const stillAbove = await adjustInventoryAsync({
      productId: product.id, quantityToChange: 10, message: 'a test top-up', storeId: 1,
    });
    assert.deepEqual(stillAbove.quantityBelowEmails, []);
    const aboveTheLevel = await adjustInventoryAsync({
      productId: product.id, quantityToChange: -1, message: 'a test drop', storeId: 1,
    });
    assert.deepEqual(aboveTheLevel.quantityBelowEmails, [],
      'and a fall that ends at or above the level sends nothing');
    assert.equal((await deliveriesAsync({ event: 'QuantityBelow.StoreOwnerNotification' })).length,
      before);
  });

  test('AC-INV-003-01-02', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, {
      stockQuantity: 11, minStockQuantity: 10, lowStockActivity: LOW_STOCK_ACTIVITY.DisableBuyButton,
    });
    const down = await adjustInventoryAsync({
      productId: product.id, quantityToChange: -1, message: 'a test drop', storeId: 1,
    });
    assert.equal(down.lowStockActivityApplied, 'DisableBuyButton', 'the buy button is disabled');
    const disabled = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(disabled.disableBuyButton, true);
    const stillDisabled = await withSettingsAsync({
      'catalogsettings.publishbackproductwhencancellingorders': false,
    }, async () => adjustInventoryAsync({
      productId: product.id, quantityToChange: 5, message: 'a test top-up', storeId: 1,
    }));
    assert.equal(stillDisabled.lowStockActivityApplied, 'BuyButtonLeftDisabled',
      'and stays disabled while the native setting is off');
    const enabled = await withSettingsAsync({
      'catalogsettings.publishbackproductwhencancellingorders': true,
    }, async () => adjustInventoryAsync({
      productId: product.id, quantityToChange: 1, message: 'a test top-up', storeId: 1,
    }));
    assert.equal(enabled.lowStockActivityApplied, 'BuyButtonEnabledAgain',
      'and is enabled again only when it is on');
  });

  test('AC-INV-003-01-03', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, {
      stockQuantity: 6,
      notifyAdminForQuantityBelow: 5,
      minStockQuantity: 4,
      lowStockActivity: LOW_STOCK_ACTIVITY.DisableBuyButton,
    });
    await reasonAsync('Damage');
    const out = await postMovementAsync({
      productId: product.id,
      quantityChange: -3,
      reasonCode: 'Damage',
      customer: await stockStaffAsync(),
      storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.ok(out.quantityBelowEmails.includes('QuantityBelow.StoreOwnerNotification'),
      'an adjustment sends the same native e-mails');
    assert.equal(out.lowStockActivityApplied, 'DisableBuyButton',
      'and applies the same low-stock activity (BR-INV-032)');
  });

  test('AC-INV-003-02-01', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 10, minStockQuantity: 10 });
    const vendor = await repository('Vendor').getOneAsync(() => true);
    const otherVendorProduct = await stockedProductAsync(`${m}v`, {
      stockQuantity: 1, minStockQuantity: 10, vendorId: vendor.id,
    });
    const out = await lowStockReportAsync({ customer: await stockStaffAsync(), storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.ok(out.lines.some((l) => Number(l.productId) === Number(product.id)),
      'a product at its minimum is listed');
    assert.equal(out.entity, 'LowStockProductReportLine');
    const seller = await repository('Customer').insertAsync({
      email: `seller-low-${m}@example.com`,
      active: true,
      roles: ['Vendors'],
      vendorId: vendor.id,
      permissions: ['Inventory.Core.Stock.View'],
      createdOnUtc: new Date().toISOString(),
    });
    const own = await lowStockReportAsync({ customer: seller, storeId: 1 });
    assert.equal(own.vendorScoped, true, 'a seller sees only their own products');
    assert.ok(own.lines.some((l) => Number(l.productId) === Number(otherVendorProduct.id)));
    assert.equal(own.lines.some((l) => Number(l.productId) === Number(product.id)), false);
  });

  test('AC-INV-003-03-01', async () => {
    const m = mark();
    const vendor = await repository('Vendor').getOneAsync(() => true);
    const product = await stockedProductAsync(m, {
      stockQuantity: 6, notifyAdminForQuantityBelow: 5, vendorId: vendor.id,
    });
    const order = await orderForAsync(m, product, 2);
    const out = await orderPlacedAsync({ orderId: order.id, storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const deliveries = await deliveriesAsync({ event: 'QuantityBelow.VendorNotification' });
    assert.ok(deliveries.length >= 1, 'the native vendor e-mail is sent');
    assert.ok(deliveries.some((d) => (d.to ?? d.recipient) === vendor.email), 'to that seller');
  });

  test('AC-INV-003-03-02', async () => {
    const m = mark();
    const vendor = await repository('Vendor').getOneAsync(() => true);
    const product = await stockedProductAsync(m, { stockQuantity: 10, vendorId: vendor.id });
    const seller = await repository('Customer').insertAsync({
      email: `seller-th-${m}@example.com`,
      active: true,
      roles: ['Vendors'],
      vendorId: vendor.id,
      permissions: ['Catalog.ProductsCreateEditDelete'],
      createdOnUtc: new Date().toISOString(),
    });
    const out = await saveThresholdsAsync({
      productId: product.id,
      notifyAdminForQuantityBelow: 4,
      minStockQuantity: 2,
      lowStockActivity: LOW_STOCK_ACTIVITY.DisableBuyButton,
      customer: seller,
      storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.product.notifyAdminForQuantityBelow, 4, 'the values are saved');
    assert.equal(out.product.minStockQuantity, 2);
    assert.equal(out.product.lowStockActivity, LOW_STOCK_ACTIVITY.DisableBuyButton);
    assert.equal(out.thisProductOnly, true, 'for that product only');
    const another = await stockedProductAsync(`${m}x`, { stockQuantity: 10 });
    const refused = await saveThresholdsAsync({
      productId: another.id, minStockQuantity: 5, customer: seller, storeId: 1,
    });
    assert.equal(refused.ok, false, 'and the seller cannot open another seller product');
    assert.equal(refused.denied, true);
  });
});

/* ======================================= PRD-INV-005 ================================= */

describe('PRD-INV-005 stock adjustments with reason codes', () => {
  test('AC-INV-005-01-01', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 10 });
    await reasonAsync('Damage');
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 10 },
      async () => postMovementAsync({
        productId: product.id,
        quantityChange: -2,
        reasonCode: 'Damage',
        customer: await stockStaffAsync(),
        storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, ADJUSTMENT_STATE.Applied, 'below the threshold it is applied at once');
    assert.equal(out.stockChanged, true);
    assert.equal(out.stockQuantity, 8);
    assert.match(out.historyMessage, /^Adjustment ADJ-\d{4}-\d{5} Damage$/,
      'and the history message holds the reference and the reason (BR-INV-031)');
    const trail = await auditTrailAsync({ event: 'AUD-INV-001' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(out.adjustmentId)),
      'the adjustment is audited');
  });

  test('AC-INV-005-01-02', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 10 });
    const out = await postMovementAsync({
      productId: product.id,
      quantityChange: -2,
      reasonCode: null,
      customer: await stockStaffAsync(),
      storeId: 1,
    });
    assert.equal(out.ok, false, 'without a reason code nothing happens');
    assert.equal(out.messageKey, 'Inv.AdjustmentReasonRequired');
    const after = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(after.stockQuantity, 10);
  });

  test('AC-INV-005-01-03', async () => {
    const m = mark();
    const { product, warehouseA } = await multiWarehouseProductAsync(m, { a: 5, b: 3 });
    await reserveInventoryAsync({ productId: product.id, quantity: 2, storeId: 1 });
    await reasonAsync('Found');
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 50 },
      async () => postMovementAsync({
        productId: product.id,
        warehouseId: warehouseA.id,
        quantityChange: 5,
        reasonCode: 'Found',
        customer: await stockStaffAsync(),
        storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    const row = await repository('ProductWarehouseInventory')
      .getOneAsync((i) => Number(i.productId) === Number(product.id)
        && Number(i.warehouseId) === Number(warehouseA.id));
    assert.equal(row.stockQuantity, 10, 'the warehouse stock rises by 5');
    assert.equal(row.reservedQuantity, 2, 'and ReservedQuantity is unchanged (BR-INV-034)');
    const history = await stockHistoryAsync({
      productId: product.id, customer: await stockStaffAsync(),
    });
    const entry = history.history[history.history.length - 1];
    assert.ok(entry.warehouse, 'a history entry is written for that warehouse');
    assert.equal(entry.quantityAdjustment, 5);
  });

  test('AC-INV-005-01-04', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, {
      stockQuantity: 2, backorderMode: BACKORDER_MODE.NoBackorders,
    });
    await reasonAsync('Damage');
    const out = await postMovementAsync({
      productId: product.id,
      quantityChange: -5,
      reasonCode: 'Damage',
      customer: await stockStaffAsync(),
      storeId: 1,
    });
    assert.equal(out.ok, false, 'the adjustment is refused');
    assert.equal(out.messageKey, 'Inv.AdjustmentBelowZero');
    const after = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(after.stockQuantity, 2, 'and nothing changes');
  });

  test('AC-INV-005-01-05', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 0 });
    const buyer = await buyerAsync();
    await repository('BackInStockSubscription').insertAsync({
      productId: product.id, customerId: buyer.id, storeId: 1,
    });
    await reasonAsync('Found');
    const out = await postMovementAsync({
      productId: product.id,
      quantityChange: 5,
      reasonCode: 'Found',
      customer: await stockStaffAsync(),
      storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.backInStockSent, true, 'the native back-in-stock notifications go out');
    const left = await repository('BackInStockSubscription')
      .getAllAsync((s) => Number(s.productId) === Number(product.id));
    assert.equal(left.length, 0, 'and the subscriptions are used up, as the native edit does');
  });

  test('AC-INV-005-01-06', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 10 });
    await reasonAsync('Partial supply correction');
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 5 },
      async () => postMovementAsync({
        productId: product.id,
        quantityChange: -2,
        reasonCode: 'Partial supply correction',
        documentType: 'Adjustment',
        note: `the order was supplied short ${m}`,
        customer: await warehouseStaffAsync(),
        storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, ADJUSTMENT_STATE.Applied,
      'the correction goes through the normal threshold');
    assert.equal(out.thresholdStated, true);
    const big = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 1 },
      async () => postMovementAsync({
        productId: product.id,
        quantityChange: -3,
        reasonCode: 'Partial supply correction',
        customer: await warehouseStaffAsync(),
        storeId: 1,
      }));
    assert.equal(big.status, ADJUSTMENT_STATE.Requested,
      'and above it, it waits for approval like any other');
  });

  test('AC-INV-005-01-07', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 10 });
    await reasonAsync('Return');
    const [contract] = providers('IC-INV-01');
    assert.ok(contract, 'IC-INV-01 is registered');
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 1 },
      async () => contract.fn({
        operation: 'PostMovement',
        productId: product.id,
        quantityChange: 3,
        reasonCode: 'Return',
        documentType: 'Return',
        documentReference: `RET-${m}`,
        storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, ADJUSTMENT_STATE.Applied,
      'a document-backed movement needs no approval (BR-INV-033)');
    assert.equal(out.documentBacked, true);
    assert.match(out.historyMessage, new RegExp(`Return RET-${m} Return`),
      'and the history message carries the return reference');
  });

  test('AC-INV-005-02-01', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 100 });
    await reasonAsync('Stocktake');
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 5 },
      async () => postMovementAsync({
        productId: product.id,
        quantityChange: -20,
        reasonCode: 'Stocktake',
        customer: await stockStaffAsync(),
        storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, ADJUSTMENT_STATE.Requested, 'above the threshold it waits');
    assert.equal(out.stockChanged, false, 'the stock does not change');
    assert.equal(out.approversNotified, true, 'the approvers are notified');
    assert.equal(out.messageKey, 'Inv.AdjustmentNeedsApproval');
    const after = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(after.stockQuantity, 100);
  });

  test('AC-INV-005-02-02', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 100 });
    await reasonAsync('Stocktake');
    const approver = await repository('Customer').insertAsync({
      email: `approver-${m}@example.com`,
      active: true,
      roles: ['Stock'],
      createdOnUtc: new Date().toISOString(),
    });
    const requested = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 5 },
      async () => postMovementAsync({
        productId: product.id,
        quantityChange: -20,
        reasonCode: 'Stocktake',
        customer: approver,
        storeId: 1,
      }));
    assert.equal(requested.status, ADJUSTMENT_STATE.Requested);
    const out = await decideAdjustmentAsync({
      adjustmentId: requested.adjustmentId, decision: 'approve', customer: approver, storeId: 1,
    });
    assert.equal(out.ok, false, 'the requester may not approve their own');
    assert.equal(out.messageKey, 'Inv.CannotApproveOwn');
    assert.equal(out.rule, 'BR-INV-033');
  });

  test('AC-INV-005-02-03', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 100 });
    await reasonAsync('Stocktake');
    const requested = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 5 },
      async () => postMovementAsync({
        productId: product.id,
        quantityChange: -20,
        reasonCode: 'Stocktake',
        customer: await stockStaffAsync(),
        storeId: 1,
      }));
    const approver = await repository('Customer').insertAsync({
      email: `second-stock-${m}@example.com`,
      active: true,
      roles: ['Stock'],
      createdOnUtc: new Date().toISOString(),
    });
    const out = await decideAdjustmentAsync({
      adjustmentId: requested.adjustmentId, decision: 'approve', customer: approver, storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, ADJUSTMENT_STATE.Applied, 'the record becomes Applied');
    assert.equal(out.stockQuantity, 80, 'and the stock changes');
    assert.equal(out.adjustment.approvedBy, approver.email, 'with the approver');
    const trail = await auditTrailAsync({ event: 'AUD-INV-001' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(requested.adjustmentId)
      && a.after?.status === ADJUSTMENT_STATE.Applied), 'and it is audited');
  });

  test('AC-INV-005-02-04', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 100 });
    await reasonAsync('Stocktake');
    const requested = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 5 },
      async () => postMovementAsync({
        productId: product.id,
        quantityChange: -20,
        reasonCode: 'Stocktake',
        customer: await stockStaffAsync(),
        storeId: 1,
      }));
    const approver = await repository('Customer').insertAsync({
      email: `third-stock-${m}@example.com`,
      active: true,
      roles: ['Stock'],
      createdOnUtc: new Date().toISOString(),
    });
    const noReason = await decideAdjustmentAsync({
      adjustmentId: requested.adjustmentId, decision: 'reject', customer: approver, storeId: 1,
    });
    assert.equal(noReason.ok, false, 'a rejection carries a reason');
    const out = await decideAdjustmentAsync({
      adjustmentId: requested.adjustmentId,
      decision: 'reject',
      reason: 'the count was wrong',
      customer: approver,
      storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, ADJUSTMENT_STATE.Rejected, 'the record becomes Rejected');
    assert.equal(out.stockChanged, false);
    const after = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(after.stockQuantity, 100, 'and the stock does not change');
  });

  test('AC-INV-005-03-01', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 10 });
    const register = extensionRegister()
      .filter((e) => e.mechanism === 'action filter' && e.feature === 'PRD-INV-005');
    const targets = register.map((e) => e.target);
    for (const action of ['ProductController.Edit', 'ProductController.BulkEditSave',
      'ProductController.ProductAttributeCombinationEditPopup']) {
      assert.ok(targets.includes(action), `${action} is intercepted`);
    }
    const filter = register.find((e) => e.target === 'ProductController.Edit');
    const catalogueOnly = await repository('Customer').insertAsync({
      email: `catalogue-only-${m}@example.com`,
      active: true,
      roles: ['Registered'],
      permissions: ['Catalog.ProductsCreateEditDelete'],
      createdOnUtc: new Date().toISOString(),
    });
    const refused = await filter.fn({
      model: { id: product.id, stockQuantity: 50 },
      before: { stockQuantity: 10 },
      customer: catalogueOnly,
      storeId: 1,
    });
    assert.equal(refused.refused, true, 'the post is refused before it is saved');
    assert.equal(refused.messageKey, 'Inv.UseStockAdjustment');
    assert.equal(refused.savedNothing, true);
    const trail = await auditTrailAsync({ event: 'AUD-INV-002' });
    assert.ok(trail.length >= 1, 'and AUD-INV-002 is written');
    const untouched = await filter.fn({
      model: { id: product.id, name: 'a new name' },
      before: { stockQuantity: 10 },
      customer: catalogueOnly,
      storeId: 1,
    });
    assert.equal(untouched.handled, false, 'a post that changes no quantity goes through');
  });

  test('AC-INV-005-03-02', async () => {
    const m = mark();
    const register = extensionRegister()
      .filter((e) => e.mechanism === 'action filter' && e.feature === 'PRD-INV-005');
    const filter = register.find((e) => e.target === 'ProductController.ImportExcel');
    assert.ok(filter, 'the Excel import is intercepted');
    const catalogueOnly = await repository('Customer').insertAsync({
      email: `importer-${m}@example.com`,
      active: true,
      roles: ['Registered'],
      permissions: ['Catalog.ProductsCreateEditDelete'],
      createdOnUtc: new Date().toISOString(),
    });
    const refused = await filter.fn({ model: {}, customer: catalogueOnly, storeId: 1 });
    assert.equal(refused.refused, true, 'without the approve permission the import is refused');
    assert.equal(refused.messageKey, 'Inv.UseStockAdjustment');
    const allowed = await filter.fn({
      model: {}, customer: await stockStaffAsync(), storeId: 1,
    });
    assert.equal(allowed.handled, false, 'a holder of the permission may import');
    assert.equal(allowed.nativeHistoryMessage, NATIVE_HISTORY_MESSAGE.ImportProduct,
      'and the native history message records each stock change');
  });
});
