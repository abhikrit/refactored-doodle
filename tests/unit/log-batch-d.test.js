// Batch D of PRD-LOG: PRD-LOG-008 fulfilment allocation and routing (6 ACs), PRD-LOG-009
// warehouse pick, pack and dispatch (12) and PRD-LOG-010 shipments (5). One test per AC.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { providers, registerProvider } from '../../packages/server/src/core/providers.js';
import {
  allocateOrderAsync, overrideAllocationAsync, tasksAsync, pickListAsync, saveShelfLocationAsync,
  startPickAsync, confirmPickAsync, confirmPackAsync, stageAsync, dispatchAsync,
  markReadyAtOutletAsync, manifestAsync, sellerBatchListsAsync, modelForLineAsync, routeLineAsync,
  MODEL, TASK_STATE,
} from '../../packages/server/src/plugins/product-log/services/fulfilment.js';
import {
  createShipmentForItemsAsync, unshippedItemsAsync, shipAsync, correctShipmentDateAsync,
  shipmentsOfOrderAsync, packingSlipAsync,
} from '../../packages/server/src/plugins/product-log/services/shipments.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
/** Logistics.Core.Fulfilment.CreateEditDelete belongs to Warehouse and LogisticsOps. */
const warehouseAsync = () => byEmail('logistics@example.com');

async function withSettingsAsync(values, fn, storeId = 1) {
  const kept = {};
  for (const [key, value] of Object.entries(values)) {
    kept[key] = await getSettingAsync(key, storeId);
    await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(kept)) {
      if (value === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value, storeId);
    }
  }
}

/** An order with items, as the checkout would have left it. */
async function orderAsync(m, {
  pickup = false, vendorId = null, paymentMethodSystemName = 'Payments.TnmMpamba', lines = 1,
  quantity = 2, product = null,
} = {}) {
  const buyer = await buyerAsync();
  const order = await repository('Order').insertAsync({
    orderNumber: `FUL-${m}`,
    checkoutReference: `REF-${m}`,
    customerId: buyer.id,
    customerEmail: buyer.email,
    vendorId,
    storeId: 1,
    stage: 'Paid',
    total: 100,
    paymentMethodSystemName,
    pickUpInStore: pickup,
    fulfilment: pickup ? 'pickup' : 'delivery',
    pickupPointId: pickup ? (await repository('StorePickupPoint').getAllAsync(() => true))[0]?.id ?? null : null,
    shippingAddress: pickup ? null : { city: 'Lilongwe', county: 'Central' },
  });
  const products = product
    ? [product]
    : (await repository('Product').getAllAsync((p) => p.published === true && p.deleted !== true)).slice(0, lines);
  const items = [];
  for (const row of products) {
    // eslint-disable-next-line no-await-in-loop
    items.push(await repository('OrderItem').insertAsync({
      orderId: order.id,
      productId: row.id,
      productName: row.name,
      sku: row.sku ?? `SKU-${row.id}`,
      vendorId: vendorId ?? row.vendorId ?? null,
      quantity,
      unitPrice: 10,
      subtotal: 10 * quantity,
    }));
  }
  return { order, items };
}

/* ================================================================= PRD-LOG-008 === */

describe('PRD-LOG-008 fulfilment allocation and routing', () => {
  test('AC-LOG-008-01-01', async () => {
    const m = mark();
    const { order } = await orderAsync(m, { paymentMethodSystemName: 'Payments.TnmMpamba' });
    // a card or mobile-money order is allocated when it is paid, not when it is placed
    const onPlacement = await allocateOrderAsync({ orderId: order.id, trigger: 'placed' });
    assert.equal(onPlacement.allocated, false);
    assert.equal(onPlacement.allocateOn, 'paid');

    const allocated = await allocateOrderAsync({ orderId: order.id, trigger: 'paid' });
    assert.equal(allocated.ok, true, JSON.stringify(allocated).slice(0, 300));
    assert.ok(allocated.tasks.length >= 1, 'a fulfilment task was created');
    for (const task of allocated.tasks) {
      assert.equal(task.status, TASK_STATE.Allocated);
      assert.ok(Object.values(MODEL).includes(task.model), 'with the model of its lines');
      assert.ok(task.orderItemIds.length >= 1);
    }
    assert.ok(allocated.queues.every((q) => q.queue), 'and it is in the queue of the fulfilling party');

    // a cash-on-delivery order is allocated as soon as it is placed
    const cod = await orderAsync(mark(), { paymentMethodSystemName: 'Payments.CashOnDelivery' });
    const atPlacement = await allocateOrderAsync({ orderId: cod.order.id, trigger: 'placed' });
    assert.equal(atPlacement.allocated, true, JSON.stringify(atPlacement).slice(0, 200));
    assert.ok((await tasksAsync({ orderId: cod.order.id })).length >= 1);
  });

  test('AC-LOG-008-01-02', async () => {
    const m = mark();
    const vendor = await repository('Vendor').insertAsync({
      name: `Opted-in seller ${m}`, email: `optin-${m}@example.com`, active: true,
    });
    const product = await repository('Product').insertAsync({
      name: `Seller line ${m}`, price: 10, published: true, vendorId: vendor.id,
    });
    const { items } = await orderAsync(m, { vendorId: vendor.id, product });
    // with no opt-in the seller fulfils its own line
    const before = await modelForLineAsync({ orderItem: items[0] });
    assert.equal(before.model, MODEL.Merchant, JSON.stringify(before));

    await repository('FulfilmentOptIn').insertAsync({
      vendorId: vendor.id,
      serviceCode: 'client-fulfilment',
      serviceName: 'Client fulfilment',
      status: 'Active',
      storeId: 1,
    });
    const after = await modelForLineAsync({ orderItem: items[0] });
    assert.equal(after.model, MODEL.Client, 'the opt-in makes it client-fulfilled');
    assert.match(after.from, /seller opt-in/);

    // unless the product overrides it
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(product.id),
      fulfilmentModel: MODEL.ThirdParty,
    });
    const overridden = await modelForLineAsync({ orderItem: items[0] });
    assert.equal(overridden.model, MODEL.ThirdParty);
    assert.equal(overridden.from, 'the product setting');
  });

  test('AC-LOG-008-02-01', async () => {
    const m = mark();
    const product = await repository('Product').insertAsync({
      name: `Routed ${m}`, price: 10, published: true, stockQuantity: 100,
    });
    const near = await repository('Warehouse').insertAsync({
      name: `Near ${m}`, latitude: -13.98, longitude: 33.78,
    });
    const far = await repository('Warehouse').insertAsync({
      name: `Far ${m}`, latitude: -15.78, longitude: 35.0,
    });
    for (const warehouse of [near, far]) {
      // eslint-disable-next-line no-await-in-loop
      await repository('ProductWarehouseInventory').insertAsync({
        productId: product.id, warehouseId: warehouse.id, stockQuantity: 50, reservedQuantity: 0,
      });
    }
    const address = await repository('Address').insertAsync({ address1: `${m} Road`, city: 'Lilongwe' });
    await repository('AddressGeo').insertAsync({
      addressId: address.id, latitude: -13.99, longitude: 33.79, source: 'geocoded',
    });
    const routed = await routeLineAsync({
      productId: product.id, quantity: 5, destination: { addressId: address.id },
    });
    assert.equal(Number(routed.warehouseId), Number(near.id), 'the nearest warehouse with stock');
    assert.equal(routed.rule, 'BR-LOG-061');
    assert.ok(routed.candidates.find((c) => Number(c.warehouseId) === Number(near.id)).distanceKm
      < routed.candidates.find((c) => Number(c.warehouseId) === Number(far.id)).distanceKm);
    assert.equal(routed.askedHost, providers('IC-INV-05').length > 0,
      'the coordinates are read through the warehouse contract');
  });

  test('AC-LOG-008-02-02', async () => {
    const m = mark();
    const product = await repository('Product').insertAsync({
      name: `Split ${m}`, price: 10, published: true,
    });
    const first = await repository('Warehouse').insertAsync({
      name: `Split near ${m}`, latitude: -13.98, longitude: 33.78,
    });
    const second = await repository('Warehouse').insertAsync({
      name: `Split far ${m}`, latitude: -15.78, longitude: 35.0,
    });
    await repository('ProductWarehouseInventory').insertAsync({
      productId: product.id, warehouseId: first.id, stockQuantity: 3, reservedQuantity: 0,
    });
    await repository('ProductWarehouseInventory').insertAsync({
      productId: product.id, warehouseId: second.id, stockQuantity: 4, reservedQuantity: 0,
    });
    const address = await repository('Address').insertAsync({ address1: `${m} Split Road` });
    await repository('AddressGeo').insertAsync({
      addressId: address.id, latitude: -13.99, longitude: 33.79, source: 'geocoded',
    });

    // with splits switched off the line is flagged for manual allocation
    const manual = await withSettingsAsync({
      'log.allowsplitacrosswarehouses': false,
    }, () => routeLineAsync({
      productId: product.id, quantity: 6, destination: { addressId: address.id },
    }));
    assert.equal(manual.manual, true);
    assert.equal(manual.warehouseId, null);
    assert.match(manual.reason, /does not allow a split/);
    assert.equal(manual.setting, 'log.allowsplitacrosswarehouses');

    // with splits allowed the line is split in order of distance
    const split = await withSettingsAsync({
      'log.allowsplitacrosswarehouses': true,
    }, () => routeLineAsync({
      productId: product.id, quantity: 6, destination: { addressId: address.id },
    }));
    assert.equal(split.split.length, 2, JSON.stringify(split.split));
    assert.equal(Number(split.split[0].warehouseId), Number(first.id), 'the nearest first');
    assert.equal(split.split[0].quantity, 3);
    assert.equal(split.split[1].quantity, 3);
    assert.equal(split.shortBy, 0);

    // and with nothing set there is no hidden default: the setting is reported as not stated
    const rows = await repository('Setting').getAllAsync((r) => r.name === 'log.allowsplitacrosswarehouses');
    for (const row of rows) await deleteSettingAsync(row.name, row.storeId);
    const unset = await routeLineAsync({
      productId: product.id, quantity: 6, destination: { addressId: address.id },
    });
    assert.equal(unset.settingStated, false);
    assert.equal(unset.manual, true);
  });

  test('AC-LOG-008-03-01', async () => {
    const m = mark();
    const { order } = await orderAsync(m);
    const allocated = await allocateOrderAsync({ orderId: order.id });
    const task = allocated.tasks[0];
    const denied = await overrideAllocationAsync({
      taskId: task.id, warehouseId: 1, reason: 'closer to the buyer', customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Logistics.Core.Fulfilment.CreateEditDelete');

    const noReason = await overrideAllocationAsync({
      taskId: task.id, warehouseId: 1, customer: await warehouseAsync(),
    });
    assert.equal(noReason.ok, false, 'an override carries a reason');

    const warehouse = await repository('Warehouse').insertAsync({ name: `Override ${m}` });
    const moved = await overrideAllocationAsync({
      taskId: task.id,
      warehouseId: warehouse.id,
      reason: 'the other store is closer',
      customer: await warehouseAsync(),
    });
    assert.equal(moved.ok, true, JSON.stringify(moved));
    assert.equal(Number(moved.task.warehouseId), Number(warehouse.id));
    const trail = await auditTrailAsync({ entity: 'FulfilmentTask', entityId: task.id });
    const entry = trail.find((e) => e.event === 'AUD-LOG-004');
    assert.ok(entry, 'the change is audited');
    assert.equal(entry.after.reason, 'the other store is closer');
  });

  test('AC-LOG-008-01-03', async () => {
    const m = mark();
    const { order } = await orderAsync(m);
    const [contract] = providers('IC-LOG-07');
    assert.ok(contract, 'IC-LOG-07 is registered');
    assert.match(contract.feature, /PRD-LOG-008/);
    // a workflow step asks the fulfilment service with the task and the acting user
    const allocated = await contract.fn({
      operation: 'Allocate', data: { orderId: order.id }, actingUser: 'workflow',
    });
    assert.equal(allocated.ok, true, JSON.stringify(allocated).slice(0, 200));
    const task = allocated.tasks[0];
    const started = await contract.fn({
      operation: 'StartPick', taskId: task.id, customer: await warehouseAsync(),
    });
    assert.equal(started.ok, true, JSON.stringify(started));
    assert.equal(started.state, TASK_STATE.Picking);
    // and the same refusals apply: a step the client runs cannot be skipped
    const skipped = await contract.fn({
      operation: 'Stage',
      taskId: task.id,
      data: { stagingLocation: 'Bay 1' },
      customer: await warehouseAsync(),
    });
    assert.equal(skipped.ok, false, JSON.stringify(skipped));
    assert.equal(skipped.refused, true);
  });
});

/* ================================================================= PRD-LOG-009 === */

describe('PRD-LOG-009 warehouse pick, pack and dispatch', () => {
  const readyTaskAsync = async (m, options = {}) => {
    const { order, items } = await orderAsync(m, options);
    const allocated = await allocateOrderAsync({ orderId: order.id });
    return { order, items, task: allocated.tasks[0] };
  };

  test('AC-LOG-009-01-01', async () => {
    const m = mark();
    const { task, items } = await readyTaskAsync(m);
    const warehouse = await repository('Warehouse').insertAsync({ name: `Shelf warehouse ${m}` });
    await overrideAllocationAsync({
      taskId: task.id, warehouseId: warehouse.id, reason: 'this test picks here', customer: await warehouseAsync(),
    });
    // two locations, deliberately out of walking order
    await saveShelfLocationAsync({
      productId: items[0].productId,
      warehouseId: warehouse.id,
      zone: 'B',
      aisle: '02',
      rack: '1',
      shelf: '3',
      bin: '7',
      customer: await warehouseAsync(),
    });
    if (items[1]) {
      await saveShelfLocationAsync({
        productId: items[1].productId,
        warehouseId: warehouse.id,
        zone: 'A',
        aisle: '01',
        rack: '2',
        shelf: '1',
        bin: '2',
        customer: await warehouseAsync(),
      });
    }
    const list = await pickListAsync({ taskIds: [task.id] });
    assert.equal(list.ok, true);
    assert.deepEqual(list.sortedBy, ['zone', 'aisle', 'rack', 'shelf', 'bin']);
    for (const line of list.lines) {
      assert.ok(line.productName, 'the product');
      assert.ok(line.quantity >= 1, 'the quantity');
    }
    const placed = list.lines.filter((l) => !l.locationMissing);
    if (placed.length > 1) {
      assert.equal(placed[0].location.zone, 'A', 'and the lines are in walking order');
    }
    assert.ok(placed.every((l) => l.location.text));
  });

  test('AC-LOG-009-01-02', async () => {
    const m = mark();
    const product = await repository('Product').insertAsync({
      name: `No shelf ${m}`, price: 5, published: true,
    });
    const { task } = await readyTaskAsync(m, { product });
    const warehouse = await repository('Warehouse').insertAsync({ name: `Mixed warehouse ${m}` });
    await overrideAllocationAsync({
      taskId: task.id, warehouseId: warehouse.id, reason: 'this test picks here', customer: await warehouseAsync(),
    });
    const list = await pickListAsync({ taskIds: [task.id] });
    const missing = list.lines.filter((l) => l.locationMissing);
    assert.ok(missing.length >= 1, 'the line with no location is listed');
    assert.equal(list.lines.at(-1).locationMissing, true, 'and it is listed last');
    assert.equal(list.lines.at(-1).location, null, 'with the location shown as missing');
    assert.equal(list.missing, missing.length);
  });

  test('AC-LOG-009-02-01', async () => {
    const m = mark();
    const { task, items } = await readyTaskAsync(m);
    await startPickAsync({ taskId: task.id, customer: await warehouseAsync() });
    await confirmPickAsync({ taskId: task.id, customer: await warehouseAsync() });
    const wrong = await confirmPackAsync({
      taskId: task.id,
      items: [{ orderItemId: items[0].id, quantity: Number(items[0].quantity) - 1 }],
      customer: await warehouseAsync(),
    });
    assert.equal(wrong.ok, false);
    assert.equal(wrong.messageKey, 'Log.PackMismatch');
    assert.equal(wrong.message,
      'The packed items do not match the order. Check the items before sealing.');
    assert.equal(wrong.state, TASK_STATE.Picked, 'and the task stays Picked');
    assert.equal(wrong.rule, 'BR-LOG-070');

    const right = await confirmPackAsync({
      taskId: task.id,
      items: items.map((i) => ({ orderItemId: i.id, quantity: i.quantity })),
      weightKg: 4.2,
      customer: await warehouseAsync(),
    });
    assert.equal(right.ok, true, JSON.stringify(right).slice(0, 200));
    assert.equal(right.state, TASK_STATE.Packed);
    assert.equal(right.package.weightKg, 4.2);
  });

  test('AC-LOG-009-03-01', async () => {
    const m = mark();
    const { task, items } = await readyTaskAsync(m);
    await withSettingsAsync({
      'log.fulfilmentsteps': ['Picking', 'Picked', 'Packed', 'Staged', 'Dispatched'],
    }, async () => {
      await startPickAsync({ taskId: task.id, customer: await warehouseAsync() });
      await confirmPickAsync({ taskId: task.id, customer: await warehouseAsync() });
      await confirmPackAsync({
        taskId: task.id,
        items: items.map((i) => ({ orderItemId: i.id, quantity: i.quantity })),
        customer: await warehouseAsync(),
      });
      const noLocation = await stageAsync({ taskId: task.id, customer: await warehouseAsync() });
      assert.equal(noLocation.ok, false, 'the staging location is recorded with the move');
      const staged = await stageAsync({
        taskId: task.id, stagingLocation: 'Bay 3', customer: await warehouseAsync(),
      });
      assert.equal(staged.ok, true, JSON.stringify(staged));
      assert.equal(staged.state, TASK_STATE.Staged);
      assert.equal(staged.task.stagingLocation, 'Bay 3');
    });
  });

  test('AC-LOG-009-03-02', async () => {
    const m = mark();
    const { order, task, items } = await readyTaskAsync(m);
    await startPickAsync({ taskId: task.id, customer: await warehouseAsync() });
    await confirmPickAsync({ taskId: task.id, customer: await warehouseAsync() });
    await confirmPackAsync({
      taskId: task.id,
      items: items.map((i) => ({ orderItemId: i.id, quantity: i.quantity })),
      customer: await warehouseAsync(),
    });
    const noCarrier = await dispatchAsync({
      taskId: task.id, trackingNumber: `TN-${m}`, customer: await warehouseAsync(),
    });
    assert.equal(noCarrier.ok, false, 'dispatch needs a carrier or a route');
    const noTracking = await dispatchAsync({
      taskId: task.id, carrier: 'DHL', customer: await warehouseAsync(),
    });
    assert.equal(noTracking.ok, false, 'and a tracking reference');

    const dispatched = await dispatchAsync({
      taskId: task.id, carrier: 'DHL', trackingNumber: `TN-${m}`, customer: await warehouseAsync(),
    });
    assert.equal(dispatched.ok, true, JSON.stringify(dispatched).slice(0, 300));
    assert.equal(dispatched.action, 'Ship');
    assert.equal(dispatched.shipment.trackingNumber, `TN-${m}`);
    assert.match(dispatched.through, /IOrderProcessingService/);
    assert.equal(dispatched.task.status, TASK_STATE.Dispatched);
    const fresh = await repository('Order').getByIdAsync(order.id);
    assert.equal(fresh.shippingStatus, 'Shipped', 'the order shipping status follows');

    // the state is set once: a second call changes nothing
    const again = await shipAsync({
      shipmentId: dispatched.shipment.id, action: 'Ship', customer: await warehouseAsync(),
    });
    assert.equal(again.ok, false);
    assert.equal(again.alreadySet, true);
  });

  test('AC-LOG-009-03-03', async () => {
    const m = mark();
    const { task, items } = await readyTaskAsync(m);
    // the live PRD-INV-009 capture answers IC-INV-07, so LOG goes through it
    await startPickAsync({ taskId: task.id, customer: await warehouseAsync() });
    await confirmPickAsync({ taskId: task.id, customer: await warehouseAsync() });
    await confirmPackAsync({
      taskId: task.id,
      items: items.map((i) => ({ orderItemId: i.id, quantity: i.quantity })),
      customer: await warehouseAsync(),
    });
    const dispatched = await dispatchAsync({
      taskId: task.id, carrier: 'DHL', trackingNumber: `INV-${m}`, customer: await warehouseAsync(),
    });
    assert.equal(dispatched.ok, true, JSON.stringify(dispatched).slice(0, 200));
    assert.equal(dispatched.capturedThrough, 'IC-INV-07');
    const captures = await repository('ShipmentCapture')
      .getAllAsync((c) => Number(c.orderId ?? -1) === Number(dispatched.shipment.orderId));
    assert.ok(captures.length >= 1, 'Capture ran before the shipment insert');
    assert.equal(captures[captures.length - 1].status, 'Confirmed',
      'and Confirm after it, with the shipment id');
    assert.equal(
      Number(captures[captures.length - 1].shipmentId),
      Number(dispatched.shipment.id),
    );
  });

  test('AC-LOG-009-03-04', async () => {
    const m = mark();
    const { order, task, items } = await readyTaskAsync(m);
    const calls = [];
    registerProvider('IC-INV-07', {
      area: 'INV',
      feature: 'PRD-INV-009',
      name: `tracked stock guard ${m}`,
      fn: async ({ operation }) => { calls.push(operation); return { ok: true, operation }; },
    });
    // a shipment guard that refuses, as an order hold or an unverified letter of credit would.
    // The host is PRD-ORD-010's; a module registers its guard through IC-ORD-11.
    const { registerShipmentGuard } = await import('../../packages/server/src/plugins/product-ord/services/shipment-guard.js');
    registerShipmentGuard({
      area: 'ORD',
      feature: 'PRD-ORD-010',
      name: `test hold ${m}`,
      fn: async ({ order: asked }) => (Number(asked.id) === Number(order.id)
        ? { ok: false, messageKey: 'Ord.OrderOnHold', message: 'This order is on hold.' }
        : { ok: true }),
    });
    await startPickAsync({ taskId: task.id, customer: await warehouseAsync() });
    await confirmPickAsync({ taskId: task.id, customer: await warehouseAsync() });
    await confirmPackAsync({
      taskId: task.id,
      items: items.map((i) => ({ orderItemId: i.id, quantity: i.quantity })),
      customer: await warehouseAsync(),
    });
    const before = (await repository('Shipment').getAllAsync((s) => Number(s.orderId) === Number(order.id))).length;
    const refused = await dispatchAsync({
      taskId: task.id, carrier: 'DHL', trackingNumber: `GUARD-${m}`, customer: await warehouseAsync(),
    });
    assert.equal(refused.ok, false, JSON.stringify(refused).slice(0, 200));
    assert.equal(refused.nothingSaved, true);
    assert.equal(refused.messageKey, 'Ord.OrderOnHold');
    assert.equal(refused.state, TASK_STATE.Packed, 'the task keeps its state');
    assert.equal(
      (await repository('Shipment').getAllAsync((s) => Number(s.orderId) === Number(order.id))).length,
      before,
      'and no shipment is saved',
    );
    assert.equal(calls.includes('Confirm'), false, 'nothing was confirmed in the stock ledger');
  });

  test('AC-LOG-009-03-05', async () => {
    const m = mark();
    const { order, task, items } = await readyTaskAsync(m, { pickup: true });
    await startPickAsync({ taskId: task.id, customer: await warehouseAsync() });
    await confirmPickAsync({ taskId: task.id, customer: await warehouseAsync() });
    await confirmPackAsync({
      taskId: task.id,
      items: items.map((i) => ({ orderItemId: i.id, quantity: i.quantity })),
      customer: await warehouseAsync(),
    });
    const ready = await markReadyAtOutletAsync({
      taskId: task.id, trackingNumber: `OUT-${m}`, customer: await warehouseAsync(),
    });
    assert.equal(ready.ok, true, JSON.stringify(ready).slice(0, 300));
    assert.equal(ready.action, 'ReadyForPickup', 'ShipAsync refuses a pickup order');
    const shipment = await repository('Shipment').getByIdAsync(ready.shipment.id);
    assert.ok(shipment.readyForPickupDateUtc);
    assert.equal(shipment.shippedDateUtc ?? null, null);
    const fresh = await repository('Order').getByIdAsync(order.id);
    assert.equal(fresh.shippingStatus, 'ReadyForPickup');

    // and the native method itself refuses the wrong one
    const wrong = await shipAsync({
      shipmentId: ready.shipment.id, action: 'Ship', customer: await warehouseAsync(),
    });
    assert.equal(wrong.ok, false);
    assert.match(wrong.message, /refuses a pickup order/);
  });

  test('AC-LOG-009-04-01', async () => {
    const m = mark();
    const { task, items } = await readyTaskAsync(m);
    await startPickAsync({ taskId: task.id, customer: await warehouseAsync() });
    await confirmPickAsync({ taskId: task.id, customer: await warehouseAsync() });
    await confirmPackAsync({
      taskId: task.id,
      items: items.map((i) => ({ orderItemId: i.id, quantity: i.quantity })),
      weightKg: 3,
      customer: await warehouseAsync(),
    });
    const dispatched = await dispatchAsync({
      taskId: task.id,
      carrier: `Operator ${m}`,
      trackingNumber: `MAN-${m}`,
      customer: await warehouseAsync(),
    });
    assert.equal(dispatched.ok, true, JSON.stringify(dispatched).slice(0, 200));
    const manifest = await manifestAsync({
      operatorId: `Operator ${m}`, customer: await warehouseAsync(),
    });
    assert.equal(manifest.ok, true, JSON.stringify(manifest).slice(0, 200));
    const row = manifest.parcels.find((p) => p.trackingNumber === `MAN-${m}`);
    assert.ok(row, 'the parcel is on the manifest');
    assert.ok(row.orderNumber, 'with its order');
    assert.ok(row.destination !== undefined, 'its destination');
    assert.equal(row.weightKg, 3, 'and its weight');
    assert.equal(manifest.totals.parcels, manifest.parcels.length);
    assert.equal(manifest.printable, true);
    assert.deepEqual(manifest.exportable, ['csv', 'pdf']);
  });

  test('AC-LOG-009-05-01', async () => {
    const m = mark();
    const vendor = await repository('Vendor').insertAsync({
      name: `Batch seller ${m}`, email: `batch-${m}@example.com`, active: true,
    });
    const other = await repository('Vendor').insertAsync({
      name: `Other seller ${m}`, email: `other-batch-${m}@example.com`, active: true,
    });
    const mine = await repository('Product').insertAsync({
      name: `Batch product ${m}`, price: 10, published: true, vendorId: vendor.id,
    });
    const theirs = await repository('Product').insertAsync({
      name: `Other product ${m}`, price: 10, published: true, vendorId: other.id,
    });
    const first = await orderAsync(`${m}a`, { vendorId: vendor.id, product: mine });
    const second = await orderAsync(`${m}b`, { vendorId: vendor.id, product: mine });
    const theirOrder = await orderAsync(`${m}c`, { vendorId: other.id, product: theirs });
    for (const row of [first, second, theirOrder]) {
      // eslint-disable-next-line no-await-in-loop
      await allocateOrderAsync({ orderId: row.order.id });
    }
    const lists = await sellerBatchListsAsync({
      vendorId: vendor.id,
      orderIds: [first.order.id, second.order.id, theirOrder.order.id],
      customer: await warehouseAsync(),
    });
    assert.equal(lists.ok, true, JSON.stringify(lists).slice(0, 200));
    assert.equal(lists.pickList.combined, true, 'one pick list for the batch');
    assert.equal(lists.packingList.combined, true, 'and one packing list');
    assert.ok(lists.pickList.lines.length >= 2, 'with the lines of both orders');
    assert.equal(lists.onlyOwnItems, true);
    assert.equal(
      lists.pickList.lines.some((l) => l.productName === `Other product ${m}`),
      false,
      'and nothing of the other seller',
    );
  });

  test('AC-LOG-009-06-01', async () => {
    const m = mark();
    const { task, items } = await readyTaskAsync(m);
    await withSettingsAsync({
      'log.fulfilmentsteps': ['Picking', 'Picked', 'Packed', 'Dispatched'],
    }, async () => {
      // the pack step is on, so it cannot be skipped
      const skipped = await dispatchAsync({
        taskId: task.id, carrier: 'DHL', trackingNumber: `SKIP-${m}`, customer: await warehouseAsync(),
      });
      assert.equal(skipped.ok, false, JSON.stringify(skipped).slice(0, 200));
      assert.equal(skipped.refused, true);
      assert.ok(skipped.skipped.includes('Picking'));
      assert.equal(skipped.rule, 'SM-LOG-01');
      const fresh = (await tasksAsync({ orderId: task.orderId }))
        .find((t) => Number(t.id) === Number(task.id));
      assert.equal(fresh.status, TASK_STATE.Allocated, 'nothing changed');

      // in order, every step is allowed
      await startPickAsync({ taskId: task.id, customer: await warehouseAsync() });
      await confirmPickAsync({ taskId: task.id, customer: await warehouseAsync() });
      await confirmPackAsync({
        taskId: task.id,
        items: items.map((i) => ({ orderItemId: i.id, quantity: i.quantity })),
        customer: await warehouseAsync(),
      });
      const dispatched = await dispatchAsync({
        taskId: task.id, carrier: 'DHL', trackingNumber: `ORDER-${m}`, customer: await warehouseAsync(),
      });
      assert.equal(dispatched.ok, true, JSON.stringify(dispatched).slice(0, 200));
    });
  });

  test('AC-LOG-009-06-02', async () => {
    const m = mark();
    const { task, items } = await readyTaskAsync(m);
    const [contract] = providers('IC-LOG-07');
    // the workflow step performs the transition with the same checks as the screen
    await contract.fn({ operation: 'StartPick', taskId: task.id, customer: await warehouseAsync() });
    await contract.fn({ operation: 'ConfirmPick', taskId: task.id, customer: await warehouseAsync() });
    const mismatch = await contract.fn({
      operation: 'ConfirmPack',
      taskId: task.id,
      data: { items: [{ orderItemId: items[0].id, quantity: 0 }] },
      customer: await warehouseAsync(),
    });
    assert.equal(mismatch.ok, false, 'the same pack check');
    assert.equal(mismatch.messageKey, 'Log.PackMismatch');
    await contract.fn({
      operation: 'ConfirmPack',
      taskId: task.id,
      data: { items: items.map((i) => ({ orderItemId: i.id, quantity: i.quantity })) },
      customer: await warehouseAsync(),
    });
    const dispatched = await contract.fn({
      operation: 'Dispatch',
      taskId: task.id,
      data: { carrier: 'DHL', trackingNumber: `WF-${m}` },
      actingUser: 'workflow',
      customer: await warehouseAsync(),
    });
    assert.equal(dispatched.ok, true, JSON.stringify(dispatched).slice(0, 200));
    assert.match(dispatched.through, /IOrderProcessingService/);
    const stage = await contract.fn({
      operation: 'GetOperationalStage',
      // the console reads the shipment as it stands now, after the dispatch
      shipment: await repository('Shipment').getByIdAsync(dispatched.shipment.id),
    });
    // BR-LOG-170: a parcel that has left the warehouse but is not yet on a courier round, and has
    // no out-for-delivery event, is in none of the four operational stages, so the console keeps
    // the order stage PRD-ORD-002 supplies. The stage is read from here either way.
    assert.equal(stage.inNoStage, true, 'and the console reads the stage from here');
    assert.equal(stage.rule, 'BR-LOG-170');
  });
});

/* ================================================================= PRD-LOG-010 === */

describe('PRD-LOG-010 shipments', () => {
  test('AC-LOG-010-01-01', async () => {
    const m = mark();
    const { order, items } = await orderAsync(m, { lines: 2, quantity: 2 });
    const open = await unshippedItemsAsync({ orderId: order.id });
    assert.equal(open.items.length, items.length, 'nothing is in a shipment yet');

    const first = await createShipmentForItemsAsync({
      orderId: order.id,
      items: [{ orderItemId: items[0].id, quantity: 2 }],
      trackingNumber: `PART-${m}-1`,
      carrier: 'DHL',
      customer: await warehouseAsync(),
    });
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 200));
    assert.equal(first.remainingAfterwards.length, items.length - 1);
    const shipped = await shipAsync({
      shipmentId: first.shipment.id, action: 'Ship', customer: await warehouseAsync(),
    });
    assert.equal(shipped.ok, true, JSON.stringify(shipped).slice(0, 200));
    assert.equal(shipped.shippingStatus, 'PartiallyShipped',
      'the order is partly shipped while items remain');

    const second = await createShipmentForItemsAsync({
      orderId: order.id,
      items: [{ orderItemId: items[1].id, quantity: 2 }],
      trackingNumber: `PART-${m}-2`,
      customer: await warehouseAsync(),
    });
    const alsoShipped = await shipAsync({
      shipmentId: second.shipment.id, action: 'Ship', customer: await warehouseAsync(),
    });
    assert.equal(alsoShipped.shippingStatus, 'Shipped', 'and shipped once nothing is left');

    // what is already in a shipment is not offered again
    const tooMany = await createShipmentForItemsAsync({
      orderId: order.id,
      items: [{ orderItemId: items[0].id, quantity: 1 }],
      customer: await warehouseAsync(),
    });
    assert.equal(tooMany.ok, false);
    assert.match(tooMany.message, /already in a shipment/);
  });

  test('AC-LOG-010-01-02', async () => {
    const m = mark();
    const { order, items } = await orderAsync(m);
    const created = await createShipmentForItemsAsync({
      orderId: order.id,
      items: [{ orderItemId: items[0].id, quantity: items[0].quantity }],
      trackingNumber: `OPS-${m}`,
      customer: await warehouseAsync(),
    });
    const shipment = created.shipment;
    const denied = await shipAsync({
      shipmentId: shipment.id, action: 'Ship', customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    const shipped = await shipAsync({
      shipmentId: shipment.id, action: 'Ship', customer: await warehouseAsync(),
    });
    assert.equal(shipped.ok, true, JSON.stringify(shipped).slice(0, 200));
    assert.match(shipped.through, /IOrderProcessingService/);
    assert.equal(shipped.calledOnce, true);
    assert.equal(shipped.lockKey, `shipment-${shipment.id}`, 'under the named lock of BR-LOG-001');
    assert.equal(shipped.rule, 'BR-LOG-001');
    const delivered = await shipAsync({
      shipmentId: shipment.id, action: 'Deliver', customer: await warehouseAsync(),
    });
    assert.equal(delivered.ok, true, JSON.stringify(delivered).slice(0, 200));
    assert.equal(delivered.shippingStatus, 'Delivered');
  });

  test('AC-LOG-010-01-03', async () => {
    const m = mark();
    const { order, items } = await orderAsync(m);
    const created = await createShipmentForItemsAsync({
      orderId: order.id,
      items: [{ orderItemId: items[0].id, quantity: items[0].quantity }],
      trackingNumber: `DATE-${m}`,
      customer: await warehouseAsync(),
    });
    await shipAsync({ shipmentId: created.shipment.id, action: 'Ship', customer: await warehouseAsync() });

    const noReason = await correctShipmentDateAsync({
      shipmentId: created.shipment.id,
      field: 'shippedDateUtc',
      value: '2026-03-02T08:00:00.000Z',
      customer: await adminAsync(),
    });
    assert.equal(noReason.ok, false);
    assert.equal(noReason.messageKey, 'Log.DateEditReasonRequired');
    assert.equal(noReason.message, 'Enter a reason for changing this date.');
    assert.equal(noReason.nothingChanged, true);
    assert.equal(noReason.rule, 'BR-LOG-160');

    const corrected = await correctShipmentDateAsync({
      shipmentId: created.shipment.id,
      field: 'shippedDateUtc',
      value: '2026-03-02T08:00:00.000Z',
      reason: 'the parcel left the day before the system was updated',
      customer: await adminAsync(),
    });
    assert.equal(corrected.ok, true, JSON.stringify(corrected).slice(0, 200));
    assert.equal(corrected.shipment.shippedDateUtc, '2026-03-02T08:00:00.000Z');
    assert.ok(corrected.correctionEvent, 'a correction event is recorded in the tracking hub');
    const trail = await auditTrailAsync({ entity: 'Shipment', entityId: created.shipment.id });
    const entry = trail.find((e) => e.event === 'AUD-LOG-001' && e.after?.reason);
    assert.ok(entry, 'and it is audited');
    assert.equal(entry.after.reason, 'the parcel left the day before the system was updated');

    // the action filter answers the same way for the native page
    const [filter] = providers('BR-LOG-160 action filter');
    assert.ok(filter, 'the filter is registered');
    const refused = await filter.fn({ action: 'EditShipmentDate', field: 'shippedDateUtc' });
    assert.equal(refused.allowed, false);
    assert.equal(refused.messageKey, 'Log.DateEditReasonRequired');
    const allowed = await filter.fn({
      action: 'EditShipmentDate', field: 'shippedDateUtc', reason: 'typed in wrongly',
    });
    assert.equal(allowed.allowed, true);
  });

  test('AC-LOG-010-02-01', async () => {
    const m = mark();
    const { order, items } = await orderAsync(m, { lines: 2, quantity: 1 });
    const first = await createShipmentForItemsAsync({
      orderId: order.id,
      items: [{ orderItemId: items[0].id, quantity: 1 }],
      trackingNumber: `MINE-${m}-1`,
      carrier: 'DHL',
      customer: await warehouseAsync(),
    });
    const second = await createShipmentForItemsAsync({
      orderId: order.id,
      items: [{ orderItemId: items[1].id, quantity: 1 }],
      trackingNumber: `MINE-${m}-2`,
      carrier: 'DHL',
      customer: await warehouseAsync(),
    });
    await shipAsync({ shipmentId: first.shipment.id, action: 'Ship', customer: await warehouseAsync() });
    await shipAsync({ shipmentId: second.shipment.id, action: 'Ship', customer: await warehouseAsync() });
    await shipAsync({ shipmentId: second.shipment.id, action: 'Deliver', customer: await warehouseAsync() });

    const mine = await shipmentsOfOrderAsync({
      orderNumber: order.orderNumber, customer: await buyerAsync(),
    });
    assert.equal(mine.ok, true, JSON.stringify(mine).slice(0, 200));
    assert.equal(mine.shipments.length, 2, 'both parcels are listed');
    for (const row of mine.shipments) {
      assert.ok(row.trackingNumber, 'with its tracking number');
      assert.ok(['shipped', 'delivered', 'ready for pickup', 'being prepared'].includes(row.state));
      assert.match(row.detailsUrl, /^\/order\/shipment\//, 'and a link to the details');
    }
    assert.equal(mine.shipments.find((s) => s.trackingNumber === `MINE-${m}-2`).state, 'delivered');

    // and nobody else's order
    const other = await repository('Customer').insertAsync({
      email: `nosy-${m}@example.com`, firstName: 'Nosy', lastName: 'Buyer', roles: ['Registered'],
    });
    const refused = await shipmentsOfOrderAsync({
      orderNumber: order.orderNumber, customer: other,
    });
    assert.equal(refused.ok, false);
  });

  test('AC-LOG-010-03-01', async () => {
    const m = mark();
    const { order, items } = await orderAsync(m);
    const created = await createShipmentForItemsAsync({
      orderId: order.id,
      items: [{ orderItemId: items[0].id, quantity: items[0].quantity }],
      trackingNumber: `SLIP-${m}`,
      customer: await warehouseAsync(),
    });
    const denied = await packingSlipAsync({
      shipmentId: created.shipment.id, customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    const slip = await packingSlipAsync({
      shipmentId: created.shipment.id, customer: await warehouseAsync(),
    });
    assert.equal(slip.ok, true, JSON.stringify(slip).slice(0, 200));
    assert.equal(slip.file.contentType, 'application/pdf');
    assert.equal(slip.file.native, true);
    assert.match(slip.file.through, /PrintPackagingSlipToPdfAsync/);
    assert.equal(slip.shipment.trackingNumber, `SLIP-${m}`);
    assert.ok(slip.lines.length >= 1, 'the contents are listed');
  });
});
