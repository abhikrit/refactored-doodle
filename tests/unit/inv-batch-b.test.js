// PRD-INV batch B: stock reservation and hold PRD-INV-004 (20 ACs), goods receiving
// PRD-INV-006 (8), warehouse transfers PRD-INV-007 (7) and cycle counts PRD-INV-008 (6).
// One test per AC.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { providers, extensionRegister } from '../../packages/server/src/core/providers.js';
import { packValidatorRegister, runPackValidatorsAsync } from '../../packages/server/src/core/pack-loader.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { publishAsync, consumerRegister } from '../../packages/server/src/core/events.js';
import {
  placeHoldAsync, cartHoldCheckAsync, runHoldReleaseTaskAsync, convertHoldsAsync,
  enqueueReleaseAsync, holdsAsync, startWatchAsync, runUnpaidOrderTaskAsync, unpaidOrdersAsync,
  decideUnpaidOrderAsync, watchesAsync, paymentWindowAsync, heldByOthersAsync,
  HOLD_STATE, WATCH_STATE,
} from '../../packages/server/src/plugins/product-inv/services/holds.js';
import {
  savePurchaseOrderAsync, purchaseOrderLinesAsync, postReceiptAsync, recordInspectionAsync,
  receiptLinesAsync, saveTransferAsync, dispatchTransferAsync, receiveTransferAsync,
  cancelTransferAsync, saveCountPlanAsync, runCountPlanTaskAsync, countSheetAsync,
  submitCountAsync, postCountAsync, countsAsync,
  PO_STATE, TRANSFER_STATE, COUNT_STATE, RECEIPT_LINE_STATE,
} from '../../packages/server/src/plugins/product-inv/services/warehouse-ops.js';
import {
  stockByWarehouseAsync, stockHistoryAsync, adjustInventoryAsync, adjustmentsAsync,
  INVENTORY_METHOD, BACKORDER_MODE, LOW_STOCK_ACTIVITY, ADJUSTMENT_STATE,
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
const financeAsync = () => byEmail('finance@example.com');
const roleUserAsync = async (role, m) => {
  const email = `${role.toLowerCase()}-inv-${m}@example.com`;
  return repository('Customer').insertAsync({
    email, active: true, roles: [role], createdOnUtc: new Date().toISOString(),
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

async function stockedProductAsync(m, extra = {}) {
  return repository('Product').insertAsync({
    name: `A held item ${m}`,
    sku: `INVB-${m}`,
    published: true,
    price: 100,
    manageInventoryMethod: INVENTORY_METHOD.ManageStock,
    stockQuantity: 5,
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
    code: `W${suffix}-${m}`,
    latitude: -13.98,
    longitude: 33.78,
    system: true,
  });
  return out.warehouse;
}

async function multiWarehouseProductAsync(m, { a = 10, b = 0 } = {}) {
  const product = await repository('Product').insertAsync({
    name: `A transferable item ${m}`,
    sku: `INVT-${m}`,
    published: true,
    price: 100,
    manageInventoryMethod: INVENTORY_METHOD.ManageStock,
    useMultipleWarehouses: true,
    stockQuantity: 0,
    minStockQuantity: 0,
    notifyAdminForQuantityBelow: 0,
    backorderMode: BACKORDER_MODE.NoBackorders,
  });
  const source = await warehouseAsync(m, 'A');
  const destination = await warehouseAsync(m, 'B');
  await repository('ProductWarehouseInventory').insertAsync({
    productId: product.id, warehouseId: source.id, stockQuantity: a, reservedQuantity: 0,
  });
  await repository('ProductWarehouseInventory').insertAsync({
    productId: product.id, warehouseId: destination.id, stockQuantity: b, reservedQuantity: 0,
  });
  return { product, source, destination };
}

async function unpaidOrderAsync(m, { method = 'Payments.MobileMoney', total = 500 } = {}) {
  const buyer = await buyerAsync();
  return repository('Order').insertAsync({
    orderNumber: `ORD-UNPAID-${m}`,
    customerId: buyer.id,
    customerEmail: buyer.email,
    storeId: 1,
    orderStatus: 'Pending',
    paymentStatus: 'Pending',
    paymentMethodSystemName: method,
    total,
    createdOnUtc: new Date().toISOString(),
  });
}

const WINDOWS = (action = 'Cancel') => ({
  'Payments.MobileMoney': {
    windowMinutes: 60, reminderCount: 2, reminderIntervalMinutes: 15, expiryAction: action,
  },
});

/* ======================================= PRD-INV-004 ================================= */

describe('PRD-INV-004 stock reservation and hold', () => {
  test('AC-INV-004-01-01', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 5 });
    const buyer = await buyerAsync();
    const out = await withSettingsAsync({
      'inv.cartholdenabled': true, 'inv.cartholdwindowminutes': 20,
    }, async () => placeHoldAsync({
      productId: product.id, customerId: buyer.id, quantity: 2, source: 'cart', storeId: 1,
    }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.held, true, 'a hold is created for the shopper');
    assert.equal(out.quantity, 2);
    assert.equal(out.windowMinutes, 20, 'with the configured window');
    assert.ok(new Date(out.expiresOnUtc).getTime() > Date.now());
    assert.equal(out.stockUnchanged, true, 'and the stock itself does not move (BR-INV-021)');
    const after = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(after.stockQuantity, 5);
    const consumers = consumerRegister()
      .find((c) => c.eventName === 'EntityInsertedEvent:ShoppingCartItem');
    assert.ok(consumers.consumers.some((c) => c.feature === 'PRD-INV-004'),
      'the hold comes from the cart-line consumer');
  });

  test('AC-INV-004-01-02', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 5 });
    const shopperA = await buyerAsync();
    const shopperB = await repository('Customer').insertAsync({
      email: `shopper-b-${m}@example.com`, active: true, roles: ['Registered'],
    });
    await withSettingsAsync({
      'inv.cartholdenabled': true, 'inv.cartholdwindowminutes': 20,
    }, async () => placeHoldAsync({
      productId: product.id, customerId: shopperA.id, quantity: 2, storeId: 1,
    }));
    // the native check passes: 4 is not more than 5
    const { cartStockWarningAsync } = await import('../../packages/server/src/plugins/product-inv/services/stock.js');
    const native = await cartStockWarningAsync({
      productId: product.id, quantity: 4, storeId: 1,
    });
    assert.deepEqual(native.warnings, [], 'the native stock check passes');
    const out = await cartHoldCheckAsync({
      productId: product.id,
      customerId: shopperB.id,
      quantity: 4,
      nativeWarnings: native.warnings,
      storeId: 1,
    });
    assert.equal(out.refused, true, 'the cart refuses the item');
    assert.equal(out.messageKey, 'Inv.HeldByOthers');
    assert.equal(out.availableNow, 3, 'and says how many can be taken now');
    assert.match(out.message, /3/);
    const [check] = providers('IC-CHK-01').filter((p) => p.feature === 'PRD-INV-004');
    assert.ok(check, 'the check is the IC-CHK-01 provider of INV-004');
  });

  test('AC-INV-004-01-03', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 5 });
    const shopperA = await buyerAsync();
    const shopperB = await repository('Customer').insertAsync({
      email: `shopper-b2-${m}@example.com`, active: true, roles: ['Registered'],
    });
    await withSettingsAsync({
      'inv.cartholdenabled': true, 'inv.cartholdwindowminutes': 20,
    }, async () => placeHoldAsync({
      productId: product.id, customerId: shopperA.id, quantity: 2, storeId: 1,
    }));
    // the same provider runs in the placement check
    const atPlacement = await cartHoldCheckAsync({
      productId: product.id, customerId: shopperB.id, quantity: 4, storeId: 1,
    });
    assert.equal(atPlacement.refused, true, 'the order is refused at placement');
    assert.equal(atPlacement.messageKey, 'Inv.HeldByOthers');
    const forA = await cartHoldCheckAsync({
      productId: product.id, customerId: shopperA.id, quantity: 4, storeId: 1,
    });
    assert.notEqual(forA.refused, true, 'and a shopper own holds never count against them');
    assert.equal(forA.held, 0);
    assert.equal(await heldByOthersAsync({
      productId: product.id, customerId: shopperA.id, storeId: 1,
    }), 0);
  });

  test('AC-INV-004-01-04', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 5 });
    const buyer = await buyerAsync();
    const register = extensionRegister()
      .filter((e) => e.mechanism === 'action filter' && e.feature === 'PRD-INV-004');
    const targets = register.map((e) => e.target);
    assert.ok(targets.includes('CheckoutController.Index'), 'the checkout GET is filtered');
    assert.ok(targets.includes('CheckoutController.OnePageCheckout'));
    const filter = register.find((e) => e.target === 'CheckoutController.Index');
    const out = await withSettingsAsync({
      'inv.cartholdenabled': true,
      'inv.cartholdwindowminutes': 20,
      'inv.checkoutholdwindowminutes': 45,
    }, async () => filter.fn({
      customer: buyer,
      cart: [{ productId: product.id, quantity: 2 }],
      storeId: 1,
    }));
    assert.equal(out.held.length, 1, 'a hold is created for every cart line that manages stock');
    const hold = await repository('InventoryHold')
      .getOneAsync((h) => Number(h.productId) === Number(product.id)
        && Number(h.customerId) === Number(buyer.id));
    assert.equal(hold.source, 'checkout', 'with the checkout window');
    const minutes = Math.round(
      (new Date(hold.expiresOnUtc).getTime() - new Date(hold.renewedOnUtc ?? hold.createdOnUtc).getTime())
      / 60000,
    );
    assert.ok(minutes >= 44 && minutes <= 46, `the checkout window is used (${minutes})`);
  });

  test('AC-INV-004-01-05', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 5 });
    const buyer = await buyerAsync();
    const made = await withSettingsAsync({
      'inv.cartholdenabled': true, 'inv.cartholdwindowminutes': 20,
    }, async () => placeHoldAsync({
      productId: product.id, customerId: buyer.id, quantity: 2, storeId: 1,
    }));
    await repository('InventoryHold').updateAsync({
      ...(await repository('InventoryHold').getByIdAsync(Number(made.hold.id))),
      expiresOnUtc: new Date(Date.now() - 60000).toISOString(),
    });
    assert.equal(await heldByOthersAsync({ productId: product.id, customerId: null, storeId: 1 }), 0,
      'an expired hold is not counted any more');
    const ran = await runHoldReleaseTaskAsync({ storeId: 1 });
    assert.ok(ran.holds.some((h) => Number(h.holdId) === Number(made.hold.id)),
      'and the task sets it Released');
    const after = await repository('InventoryHold').getByIdAsync(Number(made.hold.id));
    assert.equal(after.status, HOLD_STATE.Released);
    assert.equal(ran.cartLinesRemoved, false, 'the cart line itself stays');
  });

  test('AC-INV-004-01-06', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 5 });
    const buyer = await buyerAsync();
    const made = await withSettingsAsync({
      'inv.cartholdenabled': true, 'inv.cartholdwindowminutes': 20,
    }, async () => placeHoldAsync({
      productId: product.id, customerId: buyer.id, quantity: 2, storeId: 1,
    }));
    const order = await repository('Order').insertAsync({
      orderNumber: `ORD-HOLD-${m}`,
      customerId: buyer.id,
      customerEmail: buyer.email,
      storeId: 1,
      orderStatus: 'Pending',
      paymentStatus: 'Paid',
      total: 200,
      createdOnUtc: new Date().toISOString(),
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: product.id, quantity: 2, unitPrice: 100, subtotal: 200,
    });
    const { orderPlacedAsync } = await import('../../packages/server/src/plugins/product-inv/services/stock.js');
    await orderPlacedAsync({ orderId: order.id, storeId: 1 });
    const after = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(after.stockQuantity, 3, 'native stock is lowered at placement');
    const out = await convertHoldsAsync({ orderId: order.id, storeId: 1 });
    assert.equal(out.converted, 1, 'and the holds become Converted');
    const hold = await repository('InventoryHold').getByIdAsync(Number(made.hold.id));
    assert.equal(hold.status, HOLD_STATE.Converted);
    assert.equal(out.holdsEndAtExpiryAnyway, true,
      'and if the consumer fails they still end at their expiry time');
  });

  test('AC-INV-004-01-07', async () => {
    const m = mark();
    const noStock = await stockedProductAsync(m, {
      manageInventoryMethod: INVENTORY_METHOD.DontManageStock,
    });
    const backorders = await stockedProductAsync(`${m}b`, {
      backorderMode: BACKORDER_MODE.AllowQtyBelow0,
    });
    const buyer = await buyerAsync();
    await withSettingsAsync({
      'inv.cartholdenabled': true, 'inv.cartholdwindowminutes': 20,
    }, async () => {
      const first = await placeHoldAsync({
        productId: noStock.id, customerId: buyer.id, quantity: 1, storeId: 1,
      });
      assert.equal(first.held, false, 'a product that does not manage stock takes no hold');
      assert.match(first.reason, /does not manage stock/);
      const second = await placeHoldAsync({
        productId: backorders.id, customerId: buyer.id, quantity: 1, storeId: 1,
      });
      assert.equal(second.held, false, 'and neither does one that allows backorders');
      assert.match(second.reason, /backorders/);
    });
  });

  test('AC-INV-004-01-08', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 5 });
    const buyer = await buyerAsync();
    const made = await withSettingsAsync({
      'inv.cartholdenabled': true, 'inv.cartholdwindowminutes': 20,
    }, async () => placeHoldAsync({
      productId: product.id, customerId: buyer.id, quantity: 2, storeId: 1,
    }));
    const consumers = consumerRegister().find((c) => c.eventName === 'Listing.Withdrawn');
    assert.ok(consumers.consumers.some((c) => c.feature === 'PRD-INV-004'),
      'INV consumes the withdrawal');
    await publishAsync('Listing.Withdrawn', {
      productId: product.id, reason: 'the listing was withdrawn', storeId: 1,
    });
    const job = await repository('HoldReleaseJob')
      .getOneAsync((j) => Number(j.productId) === Number(product.id));
    assert.ok(job, 'the consumer only enqueues a release job');
    assert.equal(job.status, 'Queued');
    const stillActive = await repository('InventoryHold').getByIdAsync(Number(made.hold.id));
    assert.equal(stillActive.status, HOLD_STATE.Active, 'nothing is released in the consumer');
    const ran = await runHoldReleaseTaskAsync({ storeId: 1 });
    assert.ok(ran.jobsRun >= 1, 'the task then releases the holds');
    const released = await repository('InventoryHold').getByIdAsync(Number(made.hold.id));
    assert.equal(released.status, HOLD_STATE.Released);
    assert.equal(ran.cartLinesRemoved, false, 'INV removes no cart line');
  });

  test('AC-INV-004-01-09', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 5 });
    const shopperA = await buyerAsync();
    const shopperB = await repository('Customer').insertAsync({
      email: `shopper-b3-${m}@example.com`, active: true, roles: ['Registered'],
    });
    await withSettingsAsync({
      'inv.cartholdenabled': true, 'inv.cartholdwindowminutes': 20,
    }, async () => placeHoldAsync({
      productId: product.id, customerId: shopperA.id, quantity: 2, storeId: 1,
    }));
    const { cartStockWarningAsync } = await import('../../packages/server/src/plugins/product-inv/services/stock.js');
    const native = await cartStockWarningAsync({
      productId: product.id, quantity: 7, storeId: 1,
    });
    assert.deepEqual(native.warnings, ['ShoppingCart.QuantityExceedsStock'],
      'the native check produces its own warning for 7');
    const out = await cartHoldCheckAsync({
      productId: product.id,
      customerId: shopperB.id,
      quantity: 7,
      nativeWarnings: native.warnings,
      storeId: 1,
    });
    assert.deepEqual(out.warnings, ['Inv.HeldByOthers'],
      'INV replaces exactly that warning, and adds nothing beside it');
    assert.deepEqual(out.replacedNativeWarnings, ['ShoppingCart.QuantityExceedsStock']);
    assert.equal(out.availableNow, 3);
    const [provider] = providers('IC-CHK-01').filter((p) => p.feature === 'PRD-INV-004');
    assert.deepEqual(provider.replacesNativeWarnings,
      ['ShoppingCart.OutOfStock', 'ShoppingCart.QuantityExceedsStock']);
  });

  test('AC-INV-004-02-01', async () => {
    const m = mark();
    const order = await unpaidOrderAsync(m);
    const out = await withSettingsAsync({ 'inv.paymentwindows': WINDOWS('Remind') },
      async () => {
        const watch = await startWatchAsync({ orderId: order.id, storeId: 1 });
        assert.equal(watch.watching, true, JSON.stringify(watch).slice(0, 200));
        // the first reminder is due once the interval has passed
        await repository('UnpaidOrderWatch').updateAsync({
          ...(await repository('UnpaidOrderWatch').getByIdAsync(Number(watch.watch.id))),
          startedOnUtc: new Date(Date.now() - 20 * 60000).toISOString(),
        });
        return runUnpaidOrderTaskAsync({ storeId: 1 });
      });
    const reminder = out.reminders.find((r) => r.orderNumber === order.orderNumber);
    assert.ok(reminder, 'the reminder goes out');
    assert.equal(reminder.remindersSent, 1, 'and is counted');
    const deliveries = await deliveriesAsync({ event: 'Inv.UnpaidOrderReminder' });
    assert.ok(deliveries.length >= 1, 'through the notification engine (IC-TRK-04)');
  });

  test('AC-INV-004-02-02', async () => {
    const validators = packValidatorRegister();
    assert.ok(validators.some((v) => v.feature === 'PRD-INV-004'),
      'INV-004 registers a pack rule');
    const problems = await runPackValidatorsAsync({
      settings: {
        // the Given of this AC: the INV-004 reminder is configured for this client
        'inv.paymentwindows': WINDOWS('Remind'),
        'remindersettings.pendingordersenabled': true,
      },
    });
    const found = problems.find((p) => p.key === 'remindersettings.pendingordersenabled');
    assert.ok(found, 'a pack that switches the native reminders on fails validation');
    assert.equal(found.severity, 'refused');
    assert.equal(found.rule, 'BR-INV-023');
    const clean = await runPackValidatorsAsync({
      settings: {
        'inv.paymentwindows': WINDOWS('Remind'),
        'remindersettings.pendingordersenabled': false,
      },
    });
    assert.equal(clean.some((p) => p.key === 'remindersettings.pendingordersenabled'), false,
      'and with it off the pack passes');
  });

  test('AC-INV-004-03-01', async () => {
    const m = mark();
    const order = await unpaidOrderAsync(m);
    const out = await withSettingsAsync({ 'inv.paymentwindows': WINDOWS('Cancel') },
      async () => {
        const watch = await startWatchAsync({ orderId: order.id, storeId: 1 });
        await repository('UnpaidOrderWatch').updateAsync({
          ...(await repository('UnpaidOrderWatch').getByIdAsync(Number(watch.watch.id))),
          expiresOnUtc: new Date(Date.now() - 60000).toISOString(),
        });
        return runUnpaidOrderTaskAsync({ storeId: 1 });
      });
    const action = out.actions.find((a) => a.orderNumber === order.orderNumber);
    assert.ok(action, 'the task acts on the order');
    assert.equal(action.orderCancelled, true, 'the order is cancelled');
    assert.equal(action.customerNotified, true, 'the customer is told');
    assert.equal(action.guard, 'IC-INV-02', 'and the payment guard was asked');
    const after = await repository('Order').getByIdAsync(Number(order.id));
    assert.equal(after.orderStatus, 'Cancelled');
    const trail = await auditTrailAsync({ event: 'AUD-INV-004' });
    assert.ok(trail.length >= 1, 'the action is audited');
    assert.equal(out.lockKey, 'pay-order-{OrderId}', 'under the named lock PAY also takes');
  });

  test('AC-INV-004-03-02', async () => {
    const m = mark();
    const order = await unpaidOrderAsync(m);
    await repository('PaymentTransaction').insertAsync({
      orderId: order.id,
      orderNumber: order.orderNumber,
      amount: order.total,
      status: 'Authorized',
      paymentMethodSystemName: order.paymentMethodSystemName,
      createdOnUtc: new Date().toISOString(),
    });
    const out = await withSettingsAsync({ 'inv.paymentwindows': WINDOWS('Cancel') },
      async () => {
        const watch = await startWatchAsync({ orderId: order.id, storeId: 1 });
        await repository('UnpaidOrderWatch').updateAsync({
          ...(await repository('UnpaidOrderWatch').getByIdAsync(Number(watch.watch.id))),
          expiresOnUtc: new Date(Date.now() - 60000).toISOString(),
        });
        return runUnpaidOrderTaskAsync({ storeId: 1 });
      });
    const action = out.actions.find((a) => a.orderNumber === order.orderNumber);
    assert.equal(action.orderCancelled, false, 'the order is not cancelled');
    assert.equal(action.status, WATCH_STATE.Closed, 'and the watch is Closed');
    assert.equal(action.nothingElseChanged, true);
    const after = await repository('Order').getByIdAsync(Number(order.id));
    assert.equal(after.orderStatus, 'Pending');
  });

  test('AC-INV-004-03-03', async () => {
    const m = mark();
    const order = await unpaidOrderAsync(m);
    await repository('Shipment').insertAsync({
      orderId: order.id, trackingNumber: `TRK-${m}`, createdOnUtc: new Date().toISOString(),
    });
    const out = await withSettingsAsync({ 'inv.paymentwindows': WINDOWS('Cancel') },
      async () => {
        const watch = await startWatchAsync({ orderId: order.id, storeId: 1 });
        await repository('UnpaidOrderWatch').updateAsync({
          ...(await repository('UnpaidOrderWatch').getByIdAsync(Number(watch.watch.id))),
          expiresOnUtc: new Date(Date.now() - 60000).toISOString(),
        });
        return runUnpaidOrderTaskAsync({ storeId: 1 });
      });
    const action = out.actions.find((a) => a.orderNumber === order.orderNumber);
    assert.equal(action.orderCancelled, false, 'the order is not cancelled');
    assert.equal(action.status, WATCH_STATE.Flagged, 'the watch is Flagged');
    assert.equal(action.reason, 'shipment exists', 'with that reason');
    const list = await unpaidOrdersAsync({ customer: await adminAsync(), storeId: 1 });
    assert.ok(list.orders.some((o) => o.orderNumber === order.orderNumber),
      'and it appears in the unpaid-order list');
  });

  test('AC-INV-004-03-04', async () => {
    const m = mark();
    const order = await unpaidOrderAsync(m);
    const out = await withSettingsAsync({ 'inv.paymentwindows': WINDOWS('Flag') },
      async () => {
        const watch = await startWatchAsync({ orderId: order.id, storeId: 1 });
        await repository('UnpaidOrderWatch').updateAsync({
          ...(await repository('UnpaidOrderWatch').getByIdAsync(Number(watch.watch.id))),
          expiresOnUtc: new Date(Date.now() - 60000).toISOString(),
        });
        return runUnpaidOrderTaskAsync({ storeId: 1 });
      });
    const action = out.actions.find((a) => a.orderNumber === order.orderNumber);
    assert.equal(action.status, WATCH_STATE.Flagged, 'the watch becomes Flagged');
    assert.equal(action.orderNoteAdded, true, 'an order note is added');
    assert.equal(action.stockUnchanged, true, 'stock does not change');
    assert.equal(action.orderStatusUnchanged, true, 'and neither does the order status');
    const notes = await repository('OrderNote')
      .getAllAsync((x) => Number(x.orderId) === Number(order.id));
    assert.ok(notes.length >= 1);
    const after = await repository('Order').getByIdAsync(Number(order.id));
    assert.equal(after.orderStatus, 'Pending');
  });

  test('AC-INV-004-03-05', async () => {
    const m = mark();
    const order = await unpaidOrderAsync(m);
    const out = await withSettingsAsync({ 'inv.paymentwindows': WINDOWS('Remind') },
      async () => {
        const watch = await startWatchAsync({ orderId: order.id, storeId: 1 });
        await repository('UnpaidOrderWatch').updateAsync({
          ...(await repository('UnpaidOrderWatch').getByIdAsync(Number(watch.watch.id))),
          expiresOnUtc: new Date(Date.now() - 60000).toISOString(),
        });
        return runUnpaidOrderTaskAsync({ storeId: 1 });
      });
    const action = out.actions.find((a) => a.orderNumber === order.orderNumber);
    assert.equal(action.finalReminderSent, true, 'a final reminder is sent');
    assert.equal(action.status, WATCH_STATE.Expired, 'the watch becomes Expired');
    assert.equal(action.orderCancelled, false, 'the order is not cancelled');
    assert.equal(action.staysPayable, true, 'and stays payable');
  });

  test('AC-INV-004-03-06', async () => {
    const m = mark();
    const order = await unpaidOrderAsync(m, { method: 'Payments.CashOnDelivery' });
    const window = await withSettingsAsync({ 'inv.paymentwindows': WINDOWS('Cancel') },
      async () => paymentWindowAsync({
        paymentMethodSystemName: 'Payments.CashOnDelivery', storeId: 1,
      }));
    assert.equal(window.configured, false, 'the method has no window');
    const watch = await withSettingsAsync({ 'inv.paymentwindows': WINDOWS('Cancel') },
      async () => startWatchAsync({ orderId: order.id, storeId: 1 }));
    assert.equal(watch.watching, false, 'so no watch starts');
    assert.equal(watch.ignored, true);
    assert.equal(watch.rule, 'BR-INV-020');
    const out = await withSettingsAsync({ 'inv.paymentwindows': WINDOWS('Cancel') },
      async () => runUnpaidOrderTaskAsync({ storeId: 1 }));
    assert.equal(out.actions.some((a) => a.orderNumber === order.orderNumber), false,
      'and the task ignores the order');
    const after = await repository('Order').getByIdAsync(Number(order.id));
    assert.equal(after.orderStatus, 'Pending');
  });

  test('AC-INV-004-03-07', async () => {
    const problems = await runPackValidatorsAsync({
      settings: {
        'inv.paymentwindows': WINDOWS('Cancel'),
        'ordersettings.autocancelenabled': true,
      },
    });
    const found = problems.find((p) => p.key === 'ordersettings.autocancelenabled');
    assert.ok(found, 'a pack that switches the native cancellation on fails validation');
    assert.equal(found.severity, 'refused');
    assert.equal(found.rule, 'BR-INV-023');
    assert.equal(found.feature, 'PRD-INV-004');
    const clean = await runPackValidatorsAsync({
      settings: {
        'inv.paymentwindows': WINDOWS('Cancel'),
        'ordersettings.autocancelenabled': false,
      },
    });

    assert.equal(clean.some((p) => p.key === 'ordersettings.autocancelenabled'), false,
      'and the native task then skips the store');
  });

  test('AC-INV-004-04-01', async () => {
    const m = mark();
    const order = await unpaidOrderAsync(m);
    const flagged = await withSettingsAsync({ 'inv.paymentwindows': WINDOWS('Flag') },
      async () => {
        const watch = await startWatchAsync({ orderId: order.id, storeId: 1 });
        await repository('UnpaidOrderWatch').updateAsync({
          ...(await repository('UnpaidOrderWatch').getByIdAsync(Number(watch.watch.id))),
          expiresOnUtc: new Date(Date.now() - 60000).toISOString(),
        });
        await runUnpaidOrderTaskAsync({ storeId: 1 });
        return repository('UnpaidOrderWatch').getByIdAsync(Number(watch.watch.id));
      });
    const refused = await unpaidOrdersAsync({ customer: await buyerAsync(), storeId: 1 });
    assert.equal(refused.ok, false, 'the list needs the permission');
    const list = await unpaidOrdersAsync({ customer: await financeAsync(), storeId: 1 });
    assert.equal(list.ok, true, JSON.stringify(list).slice(0, 200));
    const row = list.orders.find((o) => o.orderNumber === order.orderNumber);
    assert.ok(row, 'the flagged order is shown');
    assert.equal(row.paymentMethod, 'Payments.MobileMoney', 'with its payment method');
    assert.equal(row.amount, 500, 'the amount');
    assert.ok(row.ageHours !== null, 'the age');
    assert.ok('remindersSent' in row, 'and the reminders sent');
    const noReason = await decideUnpaidOrderAsync({
      watchId: flagged.id, decision: 'dismiss', customer: await financeAsync(), storeId: 1,
    });
    assert.equal(noReason.ok, false, 'a dismissal carries a reason');
    const dismissed = await decideUnpaidOrderAsync({
      watchId: flagged.id,
      decision: 'dismiss',
      reason: 'the customer paid at the counter',
      customer: await financeAsync(),
      storeId: 1,
    });
    assert.equal(dismissed.ok, true, JSON.stringify(dismissed).slice(0, 200));
    assert.equal(dismissed.dismissed, true);
    const trail = await auditTrailAsync({ event: 'AUD-INV-004' });
    assert.ok(trail.some((a) => JSON.stringify(a.after ?? {}).includes('the customer paid at the counter')),
      'and every action is audited');

    // the other action the list offers: the release, which cancels under the same guard
    const second = await unpaidOrderAsync(`${m}b`);
    const toRelease = await withSettingsAsync({ 'inv.paymentwindows': WINDOWS('Flag') },
      async () => {
        const watch = await startWatchAsync({ orderId: second.id, storeId: 1 });
        await repository('UnpaidOrderWatch').updateAsync({
          ...(await repository('UnpaidOrderWatch').getByIdAsync(Number(watch.watch.id))),
          expiresOnUtc: new Date(Date.now() - 60000).toISOString(),
        });
        await runUnpaidOrderTaskAsync({ storeId: 1 });
        return repository('UnpaidOrderWatch').getByIdAsync(Number(watch.watch.id));
      });
    const released = await decideUnpaidOrderAsync({
      watchId: toRelease.id, decision: 'release', customer: await financeAsync(), storeId: 1,
    });
    assert.equal(released.ok, true, JSON.stringify(released).slice(0, 300));
    assert.equal(released.released, true, 'the release cancels the order under the same guard');
    assert.equal(released.guard, 'IC-INV-02');
    assert.equal((await repository('Order').getByIdAsync(Number(second.id))).orderStatus,
      'Cancelled');
  });

  test('AC-INV-004-05-01', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 5 });
    const buyer = await buyerAsync();
    await withSettingsAsync({
      'inv.cartholdenabled': true, 'inv.cartholdwindowminutes': 20,
    }, async () => placeHoldAsync({
      productId: product.id, customerId: buyer.id, quantity: 2, source: 'cart', storeId: 1,
    }));
    const refused = await holdsAsync({ productId: product.id, customer: buyer, storeId: 1 });
    assert.equal(refused.ok, false, 'the holds need Inventory.Core.Stock.View');
    const out = await holdsAsync({
      productId: product.id, customer: await roleUserAsync('Stock', m), storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    const row = out.holds.find((h) => Number(h.productId) === Number(product.id));
    assert.ok(row, 'every active hold is listed');
    assert.equal(row.customer, buyer.email, 'with the customer');
    assert.equal(row.quantity, 2, 'the quantity');
    assert.equal(row.source, 'cart', 'the source');
    assert.ok(row.expiresOnUtc, 'and the expiry time');
  });
});

/* ======================================= PRD-INV-006 ================================= */

describe('PRD-INV-006 goods receiving', () => {
  test('AC-INV-006-01-01', async () => {
    const m = mark();
    const { product, source } = await multiWarehouseProductAsync(m, { a: 0 });
    const warehouse = await roleUserAsync('Warehouse', m);
    const po = await savePurchaseOrderAsync({
      warehouseId: source.id,
      supplier: `A supplier ${m}`,
      lines: [{ productId: product.id, quantity: 10 }],
      customer: warehouse,
      storeId: 1,
    });
    assert.equal(po.ok, true, JSON.stringify(po).slice(0, 300));
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 1 },
      async () => postReceiptAsync({
        purchaseOrderId: po.purchaseOrder.id,
        lines: [{ productId: product.id, acceptedQuantity: 10 }],
        customer: warehouse,
        storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.noApprovalNeeded, true, 'a receipt needs no approval (BR-INV-033)');
    assert.equal(out.posted[0].status, ADJUSTMENT_STATE.Applied);
    const stock = await getTotalStockQuantityAsync({
      productId: product.id, warehouseId: source.id, storeId: 1,
    });
    assert.equal(stock.total, 10, 'the accepted quantity is added to stock in that warehouse');
    assert.equal(out.purchaseOrderStatus, PO_STATE.Received, 'and the order is Received');
    const history = await stockHistoryAsync({
      productId: product.id, customer: await roleUserAsync('Stock', `${m}h`),
    });
    assert.match(history.history[0].message, /Receipt GRN-/,
      'with the receipt reference in the history message');
  });

  test('AC-INV-006-01-02', async () => {
    const m = mark();
    const product = await stockedProductAsync(m, { stockQuantity: 0 });
    const warehouseStaff = await roleUserAsync('Warehouse', m);
    const warehouse = await warehouseAsync(m);
    const refused = await withSettingsAsync({ 'inv.receiptwithoutpoallowed': false },
      async () => postReceiptAsync({
        warehouseId: warehouse.id,
        lines: [{ productId: product.id, acceptedQuantity: 5 }],
        customer: warehouseStaff,
        storeId: 1,
      }));
    assert.equal(refused.ok, false, 'without a purchase order it is refused');
    assert.equal(refused.messageKey, 'Inv.ReceiptWithoutPo');
    const out = await withSettingsAsync({
      'inv.receiptwithoutpoallowed': true, 'inv.adjustmentapprovalthreshold': 1,
    }, async () => postReceiptAsync({
      warehouseId: warehouse.id,
      lines: [{ productId: product.id, acceptedQuantity: 5 }],
      customer: warehouseStaff,
      storeId: 1,
    }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.posted[0].status, ADJUSTMENT_STATE.Applied,
      'and where the client allows it, it is posted with reason Receipt');
    assert.match(out.through, /reason Receipt/);
  });

  test('AC-INV-006-01-03', async () => {
    const m = mark();
    const lotTracked = await stockedProductAsync(m, { stockQuantity: 0, lotTracked: true });
    const serialTracked = await stockedProductAsync(`${m}s`, {
      stockQuantity: 0, serialTracked: true,
    });
    const warehouseStaff = await roleUserAsync('Warehouse', m);
    const warehouse = await warehouseAsync(m);
    const noLot = await withSettingsAsync({ 'inv.receiptwithoutpoallowed': true },
      async () => postReceiptAsync({
        warehouseId: warehouse.id,
        lines: [{ productId: lotTracked.id, acceptedQuantity: 5 }],
        customer: warehouseStaff,
        storeId: 1,
      }));
    assert.equal(noLot.ok, false, 'a lot-tracked product needs its lot details');
    assert.equal(noLot.messageKey, 'Inv.LotRequired');
    const noSerials = await withSettingsAsync({ 'inv.receiptwithoutpoallowed': true },
      async () => postReceiptAsync({
        warehouseId: warehouse.id,
        lines: [{ productId: serialTracked.id, acceptedQuantity: 3, serialNumbers: [`S1-${m}`] }],
        customer: warehouseStaff,
        storeId: 1,
      }));
    assert.equal(noSerials.ok, false, 'and a serial-tracked product one serial number per unit');
    assert.equal(noSerials.messageKey, 'Inv.SerialCountMismatch');
    assert.equal(noSerials.expected, 3);
    const out = await withSettingsAsync({
      'inv.receiptwithoutpoallowed': true, 'inv.adjustmentapprovalthreshold': 1,
    }, async () => postReceiptAsync({
      warehouseId: warehouse.id,
      lines: [{
        productId: lotTracked.id,
        acceptedQuantity: 5,
        lot: {
          lotNumber: `LOT-${m}`,
          manufactureDateUtc: new Date().toISOString(),
          expiryDateUtc: new Date(Date.now() + 86400000 * 90).toISOString(),
        },
      }],
      customer: warehouseStaff,
      storeId: 1,
    }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
  });

  test('AC-INV-006-02-01', async () => {
    const m = mark();
    const { product, source } = await multiWarehouseProductAsync(m, { a: 0 });
    const warehouseStaff = await roleUserAsync('Warehouse', m);
    const po = await savePurchaseOrderAsync({
      warehouseId: source.id,
      lines: [{ productId: product.id, quantity: 10 }],
      customer: warehouseStaff,
      storeId: 1,
    });
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 1 },
      async () => postReceiptAsync({
        purchaseOrderId: po.purchaseOrder.id,
        lines: [{ productId: product.id, acceptedQuantity: 6 }],
        customer: warehouseStaff,
        storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    const short = out.discrepancies.find((d) => d.reason === 'Short');
    assert.ok(short, 'the shortage is a discrepancy');
    assert.equal(short.quantity, 4);
    assert.equal(short.lineStaysOpen, true, 'and the line stays open for the rest');
    assert.equal(out.purchaseOrderStatus, PO_STATE.PartiallyReceived);
    const lines = await purchaseOrderLinesAsync(po.purchaseOrder.id);
    assert.equal(lines[0].receivedQuantity, 6);
    assert.equal(lines[0].status, PO_STATE.Open);
  });

  test('AC-INV-006-02-02', async () => {
    const m = mark();
    const { product, source } = await multiWarehouseProductAsync(m, { a: 0 });
    const warehouseStaff = await roleUserAsync('Warehouse', m);
    const po = await savePurchaseOrderAsync({
      warehouseId: source.id,
      lines: [{ productId: product.id, quantity: 10 }],
      customer: warehouseStaff,
      storeId: 1,
    });
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 1 },
      async () => postReceiptAsync({
        purchaseOrderId: po.purchaseOrder.id,
        lines: [{ productId: product.id, acceptedQuantity: 8, damagedQuantity: 2 }],
        customer: warehouseStaff,
        storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    const damaged = out.discrepancies.find((d) => d.reason === 'Damaged');
    assert.ok(damaged, 'the damaged units are a discrepancy');
    assert.equal(damaged.quantity, 2);
    assert.equal(damaged.addedToStock, false, 'and are not added to stock');
    const stock = await getTotalStockQuantityAsync({
      productId: product.id, warehouseId: source.id, storeId: 1,
    });
    assert.equal(stock.total, 8);
    const trail = await auditTrailAsync({ event: 'AUD-INV-006' });
    assert.ok(trail.length >= 1, 'and the receipt with discrepancies is audited');
  });

  test('AC-INV-006-02-03', async () => {
    const m = mark();
    const { product, source } = await multiWarehouseProductAsync(m, { a: 0 });
    const warehouseStaff = await roleUserAsync('Warehouse', m);
    const po = await savePurchaseOrderAsync({
      warehouseId: source.id,
      lines: [{ productId: product.id, quantity: 10 }],
      customer: warehouseStaff,
      storeId: 1,
    });
    const refused = await withSettingsAsync({ 'inv.overreceipttolerance': 2 },
      async () => postReceiptAsync({
        purchaseOrderId: po.purchaseOrder.id,
        lines: [{ productId: product.id, acceptedQuantity: 13 }],
        customer: warehouseStaff,
        storeId: 1,
      }));
    assert.equal(refused.ok, false, 'above the open quantity plus the tolerance it is refused');
    assert.equal(refused.messageKey, 'Inv.OverReceipt');
    assert.equal(refused.tolerance, 2);
    const within = await withSettingsAsync({
      'inv.overreceipttolerance': 2, 'inv.adjustmentapprovalthreshold': 1,
    }, async () => postReceiptAsync({
      purchaseOrderId: po.purchaseOrder.id,
      lines: [{ productId: product.id, acceptedQuantity: 12 }],
      customer: warehouseStaff,
      storeId: 1,
    }));
    assert.equal(within.ok, true, 'and inside the tolerance it is posted');
  });

  test('AC-INV-006-03-01', async () => {
    const m = mark();
    const { product, source } = await multiWarehouseProductAsync(m, { a: 0 });
    const warehouseStaff = await roleUserAsync('Warehouse', m);
    const po = await savePurchaseOrderAsync({
      warehouseId: source.id,
      lines: [{ productId: product.id, quantity: 5 }],
      customer: warehouseStaff,
      storeId: 1,
    });
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 1 },
      async () => postReceiptAsync({
        purchaseOrderId: po.purchaseOrder.id,
        lines: [{
          productId: product.id,
          acceptedQuantity: 5,
          binLocation: {
            zone: 'A', aisle: '3', rack: '2', shelf: '1', bin: 'B7',
          },
        }],
        customer: warehouseStaff,
        storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    const row = await repository('ProductShelfLocation')
      .getOneAsync((l) => Number(l.productId) === Number(product.id)
        && Number(l.warehouseId) === Number(source.id));
    assert.ok(row, 'the location is written to the LOG-009 shelf-location row');
    assert.equal(row.zone, 'A');
    assert.equal(row.bin, 'B7');
    const invTables = await repository('InvShelfLocation').getAllAsync(() => true).catch(() => []);
    assert.equal(invTables.length, 0, 'and INV keeps no shelf-location table of its own');
  });

  test('AC-INV-006-04-01', async () => {
    const m = mark();
    const { product, source } = await multiWarehouseProductAsync(m, { a: 0 });
    const category = await repository('Category').insertAsync({
      name: `Inspected goods ${m}`, published: true,
    });
    await repository('ProductCategory').insertAsync({
      productId: product.id, categoryId: category.id,
    });
    const warehouseStaff = await roleUserAsync('Warehouse', m);
    const po = await savePurchaseOrderAsync({
      warehouseId: source.id,
      lines: [{ productId: product.id, quantity: 10 }],
      customer: warehouseStaff,
      storeId: 1,
    });
    const out = await withSettingsAsync({
      'inv.inspectionrequiredcategories': [category.id], 'inv.adjustmentapprovalthreshold': 1,
    }, async () => postReceiptAsync({
      purchaseOrderId: po.purchaseOrder.id,
      lines: [{ productId: product.id, acceptedQuantity: 10 }],
      customer: warehouseStaff,
      storeId: 1,
    }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.posted.length, 0, 'nothing is added to stock yet');
    assert.ok(out.discrepancies.some((d) => d.reason === 'AwaitingInspection'));
    const stock = await getTotalStockQuantityAsync({
      productId: product.id, warehouseId: source.id, storeId: 1,
    });
    assert.equal(stock.total, 0);
    const [line] = await receiptLinesAsync(out.receipt.id);
    assert.equal(line.status, RECEIPT_LINE_STATE.AwaitingInspection, 'the line waits');
    const quality = await roleUserAsync('Quality', m);
    const passed = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 1 },
      async () => recordInspectionAsync({
        receiptLineId: line.id, result: 'Passed', quantity: 7, customer: quality, storeId: 1,
      }));
    assert.equal(passed.ok, true, JSON.stringify(passed).slice(0, 300));
    assert.equal(passed.posted, 7, 'a Passed result posts the accepted quantity');
    const after = await getTotalStockQuantityAsync({
      productId: product.id, warehouseId: source.id, storeId: 1,
    });
    assert.equal(after.total, 7);
    const second = await postReceiptAsync({
      purchaseOrderId: po.purchaseOrder.id,
      lines: [{ productId: product.id, acceptedQuantity: 0, failedInspectionQuantity: 3 }],
      customer: warehouseStaff,
      storeId: 1,
    });
    assert.ok(second.discrepancies.some((d) => d.reason === 'FailedInspection'),
      'and a Failed quantity is recorded as a discrepancy');
  });
});

/* ======================================= PRD-INV-007 ================================= */

describe('PRD-INV-007 warehouse transfers', () => {
  test('AC-INV-007-01-01', async () => {
    const m = mark();
    const { product, source, destination } = await multiWarehouseProductAsync(m, { a: 10, b: 0 });
    const warehouseStaff = await roleUserAsync('Warehouse', m);
    const transfer = await saveTransferAsync({
      sourceWarehouseId: source.id,
      destinationWarehouseId: destination.id,
      lines: [{ productId: product.id, quantity: 4 }],
      customer: warehouseStaff,
      storeId: 1,
    });
    assert.equal(transfer.ok, true, JSON.stringify(transfer).slice(0, 300));
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 50 },
      async () => dispatchTransferAsync({
        transferId: transfer.transfer.id, customer: warehouseStaff, storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, TRANSFER_STATE.InTransit, 'the transfer becomes InTransit');
    const stock = await getTotalStockQuantityAsync({
      productId: product.id, warehouseId: source.id, storeId: 1,
    });
    assert.equal(stock.total, 6, 'the source warehouse falls by 4');
    const history = await stockHistoryAsync({
      productId: product.id, customer: await roleUserAsync('Stock', m),
    });
    assert.match(history.history[0].message, /Transfer TRF-/,
      'with the transfer reference in the history');
    const byWarehouse = await stockByWarehouseAsync({
      productId: product.id, customer: await roleUserAsync('Stock', `${m}b`), storeId: 1,
    });
    const row = byWarehouse.warehouses.find((w) => Number(w.warehouseId) === Number(destination.id));
    assert.equal(row.inTransit, 4, 'the units are shown in transit');
    assert.equal(row.available, 0, 'and are available nowhere (BR-INV-050)');
  });

  test('AC-INV-007-01-02', async () => {
    const m = mark();
    const { product, source, destination } = await multiWarehouseProductAsync(m, { a: 2, b: 0 });
    const warehouseStaff = await roleUserAsync('Warehouse', m);
    const transfer = await saveTransferAsync({
      sourceWarehouseId: source.id,
      destinationWarehouseId: destination.id,
      lines: [{ productId: product.id, quantity: 4 }],
      customer: warehouseStaff,
      storeId: 1,
    });
    const out = await dispatchTransferAsync({
      transferId: transfer.transfer.id, customer: warehouseStaff, storeId: 1,
    });
    assert.equal(out.ok, false, 'the dispatch is refused');
    assert.equal(out.messageKey, 'Inv.TransferInsufficientStock');
    assert.equal(out.available, 2);
    const after = await repository('StockTransfer').getByIdAsync(Number(transfer.transfer.id));
    assert.equal(after.status, TRANSFER_STATE.Draft, 'and the transfer stays Draft');
  });

  test('AC-INV-007-01-03', async () => {
    const m = mark();
    const { product, source, destination } = await multiWarehouseProductAsync(m, { a: 10, b: 0 });
    const warehouseStaff = await roleUserAsync('Warehouse', m);
    const transfer = await saveTransferAsync({
      sourceWarehouseId: source.id,
      destinationWarehouseId: destination.id,
      lines: [{ productId: product.id, quantity: 4 }],
      customer: warehouseStaff,
      storeId: 1,
    });
    await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 50 },
      async () => dispatchTransferAsync({
        transferId: transfer.transfer.id, customer: warehouseStaff, storeId: 1,
      }));
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 50 },
      async () => receiveTransferAsync({
        transferId: transfer.transfer.id,
        lines: [{ productId: product.id, receivedQuantity: 4 }],
        customer: warehouseStaff,
        storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, TRANSFER_STATE.Received, 'the transfer becomes Received');
    const stock = await getTotalStockQuantityAsync({
      productId: product.id, warehouseId: destination.id, storeId: 1,
    });
    assert.equal(stock.total, 4, 'the destination rises by 4');
    const history = await stockHistoryAsync({
      productId: product.id, customer: await roleUserAsync('Stock', m),
    });
    assert.ok(history.history.some((h) => /Transfer TRF-/.test(h.message)
      && h.quantityAdjustment === 4), 'with a history entry carrying the transfer reference');
  });

  test('AC-INV-007-01-04', async () => {
    const m = mark();
    const { product, source, destination } = await multiWarehouseProductAsync(m, { a: 10, b: 0 });
    const warehouseStaff = await roleUserAsync('Warehouse', m);
    const transfer = await saveTransferAsync({
      sourceWarehouseId: source.id,
      destinationWarehouseId: destination.id,
      lines: [{ productId: product.id, quantity: 4 }],
      customer: warehouseStaff,
      storeId: 1,
    });
    await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 50 },
      async () => dispatchTransferAsync({
        transferId: transfer.transfer.id, customer: warehouseStaff, storeId: 1,
      }));
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 0 },
      async () => receiveTransferAsync({
        transferId: transfer.transfer.id,
        lines: [{ productId: product.id, receivedQuantity: 3 }],
        customer: warehouseStaff,
        storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, TRANSFER_STATE.ReceivedWithDiscrepancy,
      'the transfer becomes ReceivedWithDiscrepancy');
    const stock = await getTotalStockQuantityAsync({
      productId: product.id, warehouseId: destination.id, storeId: 1,
    });
    assert.equal(stock.total, 3, 'the destination receives what arrived');
    const shortfall = out.shortfalls[0];
    assert.equal(shortfall.missing, 1, 'and the missing unit becomes an adjustment request');
    assert.equal(shortfall.reasonCode, 'Lost in transit');
    assert.equal(shortfall.adjustmentStatus, ADJUSTMENT_STATE.Requested);
  });

  test('AC-INV-007-01-05', async () => {
    const m = mark();
    const single = await stockedProductAsync(m, { stockQuantity: 10 });
    const source = await warehouseAsync(m, 'A');
    const destination = await warehouseAsync(m, 'B');
    const out = await saveTransferAsync({
      sourceWarehouseId: source.id,
      destinationWarehouseId: destination.id,
      lines: [{ productId: single.id, quantity: 2 }],
      customer: await roleUserAsync('Warehouse', m),
      storeId: 1,
    });
    assert.equal(out.ok, false, 'a single-warehouse product cannot be added to a transfer');
    assert.equal(out.singleWarehouse, true);
    assert.equal((await repository('StockTransfer')
      .getAllAsync((t) => Number(t.sourceWarehouseId) === Number(source.id))).length, 0);
  });

  test('AC-INV-007-01-06', async () => {
    const m = mark();
    const { product, source, destination } = await multiWarehouseProductAsync(m, { a: 10, b: 0 });
    const warehouseStaff = await roleUserAsync('Warehouse', m);
    const transfer = await saveTransferAsync({
      sourceWarehouseId: source.id,
      destinationWarehouseId: destination.id,
      lines: [{ productId: product.id, quantity: 4 }],
      customer: warehouseStaff,
      storeId: 1,
    });
    const out = await cancelTransferAsync({
      transferId: transfer.transfer.id, customer: warehouseStaff, storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, TRANSFER_STATE.Cancelled, 'it becomes Cancelled');
    assert.equal(out.stockChanged, false, 'and no stock changes');
    const stock = await getTotalStockQuantityAsync({
      productId: product.id, warehouseId: source.id, storeId: 1,
    });
    assert.equal(stock.total, 10);
  });

  test('AC-INV-007-01-07', async () => {
    const m = mark();
    const { product, source, destination } = await multiWarehouseProductAsync(m, { a: 10, b: 0 });
    const warehouseStaff = await roleUserAsync('Warehouse', m);
    const transfer = await saveTransferAsync({
      sourceWarehouseId: source.id,
      destinationWarehouseId: destination.id,
      lines: [{ productId: product.id, quantity: 4 }],
      customer: warehouseStaff,
      storeId: 1,
    });
    await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 50 },
      async () => dispatchTransferAsync({
        transferId: transfer.transfer.id, customer: warehouseStaff, storeId: 1,
      }));
    const trail = (await auditTrailAsync({ event: 'AUD-INV-005' }))
      .filter((a) => Number(a.entityId) === Number(transfer.transfer.id));
    assert.ok(trail.length >= 1, 'the change is recorded');
    const entry = trail[trail.length - 1];
    assert.equal(entry.actor, warehouseStaff.email, 'with the user');
    assert.ok(entry.createdOnUtc, 'the time');
    assert.ok(entry.after.quantities.length >= 1, 'and the quantities');
  });
});

/* ======================================= PRD-INV-008 ================================= */

describe('PRD-INV-008 cycle counts', () => {
  test('AC-INV-008-01-01', async () => {
    const m = mark();
    const { product, source } = await multiWarehouseProductAsync(m, { a: 7, b: 0 });
    const stockStaff = await roleUserAsync('Stock', m);
    const plan = await saveCountPlanAsync({
      name: `A cycle plan ${m}`,
      type: 'Cycle',
      warehouseId: source.id,
      productIds: [product.id],
      frequencyDays: 30,
      customer: stockStaff,
      storeId: 1,
    });
    assert.equal(plan.ok, true, JSON.stringify(plan).slice(0, 300));
    const out = await runCountPlanTaskAsync({ planId: plan.plan.id, storeId: 1 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.created, 1, 'the task creates a count');
    const sheet = await withSettingsAsync({ 'inv.blindcounting': false },
      async () => countSheetAsync({
        countId: out.counts[0].countId, customer: stockStaff, storeId: 1,
      }));
    assert.equal(sheet.count.status, COUNT_STATE.Open);
    const line = sheet.lines.find((l) => Number(l.productId) === Number(product.id));
    assert.ok(line, 'with one line per product and warehouse');
    assert.equal(line.systemQuantity, 7, 'and the system quantity at that moment');
  });

  test('AC-INV-008-01-02', async () => {
    const m = mark();
    const { product, source } = await multiWarehouseProductAsync(m, { a: 7, b: 0 });
    const stockStaff = await roleUserAsync('Stock', m);
    const plan = await saveCountPlanAsync({
      name: `A blind plan ${m}`,
      warehouseId: source.id,
      productIds: [product.id],
      customer: stockStaff,
      storeId: 1,
    });
    const made = await runCountPlanTaskAsync({ planId: plan.plan.id, storeId: 1 });
    const out = await withSettingsAsync({ 'inv.blindcounting': true },
      async () => countSheetAsync({
        countId: made.counts[0].countId, customer: stockStaff, storeId: 1,
      }));
    assert.equal(out.blindCounting, true);
    assert.equal(out.lines[0].systemQuantity, null,
      'the system quantity is not shown on the count sheet');
    const open = await withSettingsAsync({ 'inv.blindcounting': false },
      async () => countSheetAsync({
        countId: made.counts[0].countId, customer: stockStaff, storeId: 1,
      }));
    assert.equal(open.lines[0].systemQuantity, 7, 'and with blind counting off it is');
  });

  test('AC-INV-008-02-01', async () => {
    const m = mark();
    const { product, source } = await multiWarehouseProductAsync(m, { a: 7, b: 0 });
    const stockStaff = await roleUserAsync('Stock', m);
    const plan = await saveCountPlanAsync({
      name: `A plan ${m}`, warehouseId: source.id, productIds: [product.id], customer: stockStaff, storeId: 1,
    });
    const made = await runCountPlanTaskAsync({ planId: plan.plan.id, storeId: 1 });
    const sheet = await countSheetAsync({
      countId: made.counts[0].countId, customer: stockStaff, storeId: 1,
    });
    // a movement between the creation and the count
    await adjustInventoryAsync({
      productId: product.id,
      warehouseId: source.id,
      quantityToChange: 2,
      message: `a test movement ${m}`,
      storeId: 1,
    });
    const out = await submitCountAsync({
      countId: made.counts[0].countId,
      lines: [{ lineId: sheet.lines[0].lineId, countedQuantity: 10 }],
      customer: stockStaff,
      storeId: 1,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    const line = out.lines[0];
    assert.equal(line.systemQuantityAtCreation, 7);
    assert.equal(line.netMovementsSinceCreation, 2, 'the movements since creation count');
    assert.equal(line.variance, 1, 'and the variance is 10 - (7 + 2)');
    assert.match(out.formula, /net movements/);
    assert.equal(out.rule, 'BR-INV-060');
  });

  test('AC-INV-008-02-02', async () => {
    const m = mark();
    const { product, source } = await multiWarehouseProductAsync(m, { a: 7, b: 0 });
    const stockStaff = await roleUserAsync('Stock', m);
    const plan = await saveCountPlanAsync({
      name: `A plan ${m}`, warehouseId: source.id, productIds: [product.id], customer: stockStaff, storeId: 1,
    });
    const made = await runCountPlanTaskAsync({ planId: plan.plan.id, storeId: 1 });
    const sheet = await countSheetAsync({
      countId: made.counts[0].countId, customer: stockStaff, storeId: 1,
    });
    const out = await withSettingsAsync({ 'inv.recountthreshold': 2 },
      async () => submitCountAsync({
        countId: made.counts[0].countId,
        lines: [{ lineId: sheet.lines[0].lineId, countedQuantity: 1 }],
        customer: stockStaff,
        storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.lines[0].recount, true, 'a variance above the threshold goes for a recount');
    assert.equal(out.status, COUNT_STATE.Open, 'and the count stays open');
    assert.equal(out.recountLines, 1);
    const small = await withSettingsAsync({ 'inv.recountthreshold': 2 },
      async () => submitCountAsync({
        countId: made.counts[0].countId,
        lines: [{ lineId: sheet.lines[0].lineId, countedQuantity: 8 }],
        customer: stockStaff,
        storeId: 1,
      }));
    assert.equal(small.status, COUNT_STATE.Submitted,
      'a variance inside the threshold goes straight to Submitted');
  });

  test('AC-INV-008-02-03', async () => {
    const m = mark();
    const { product, source } = await multiWarehouseProductAsync(m, { a: 7, b: 0 });
    const stockStaff = await roleUserAsync('Stock', m);
    const plan = await saveCountPlanAsync({
      name: `A plan ${m}`, warehouseId: source.id, productIds: [product.id], customer: stockStaff, storeId: 1,
    });
    const made = await runCountPlanTaskAsync({ planId: plan.plan.id, storeId: 1 });
    const sheet = await countSheetAsync({
      countId: made.counts[0].countId, customer: stockStaff, storeId: 1,
    });
    await submitCountAsync({
      countId: made.counts[0].countId,
      lines: [{ lineId: sheet.lines[0].lineId, countedQuantity: 9 }],
      customer: stockStaff,
      storeId: 1,
    });
    const out = await withSettingsAsync({ 'inv.adjustmentapprovalthreshold': 1 },
      async () => postCountAsync({
        countId: made.counts[0].countId, customer: stockStaff, storeId: 1,
      }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, COUNT_STATE.Posted);
    const adjustment = out.adjustments[0];
    assert.equal(adjustment.variance, 2, 'each variance becomes an adjustment');
    assert.equal(out.reasonCode, 'Count variance', 'with reason Count variance');
    assert.equal(adjustment.status, ADJUSTMENT_STATE.Requested,
      'and it follows the INV-005 approval threshold');
    const trail = await auditTrailAsync({ event: 'AUD-INV-007' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(made.counts[0].countId)),
      'the posting is audited');
  });

  test('AC-INV-008-03-01', async () => {
    const m = mark();
    const { product, source, destination } = await multiWarehouseProductAsync(m, { a: 7, b: 3 });
    const stockStaff = await roleUserAsync('Stock', m);
    const plan = await saveCountPlanAsync({
      name: `A full plan ${m}`,
      type: 'Full',
      productIds: [product.id],
      customer: stockStaff,
      storeId: 1,
    });
    const made = await runCountPlanTaskAsync({ planId: plan.plan.id, storeId: 1 });
    const sheet = await countSheetAsync({
      countId: made.counts[0].countId, customer: stockStaff, storeId: 1,
    });
    const warehouses = sheet.lines
      .filter((l) => Number(l.productId) === Number(product.id))
      .map((l) => Number(l.warehouseId));
    assert.ok(warehouses.includes(Number(source.id)),
      'every warehouse that holds the product is in the count');
    assert.ok(warehouses.includes(Number(destination.id)));
    assert.equal(sheet.count.type, 'Full');
  });
});
