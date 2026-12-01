// Batch B of PRD-ORD: the order management console PRD-ORD-001 (8 ACs), the cancellation rules
// PRD-ORD-004 (8) and the order numbering PRD-ORD-007 (5). One test per AC.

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
import {
  orderListAsync, exportOrdersAsync, currentCartsAsync, orderViewAsync, printOrderAsync,
} from '../../packages/server/src/plugins/product-ord/services/console.js';
import {
  cancellationStateAsync, cancelByBuyerAsync, rejectBySellerAsync, runSellerDeadlineTaskAsync,
  rejectionRouteAsync, nativeAutoCancelPositionAsync, saveMaskAsync, orderNumberForAsync,
  validateMask, MASK_TOKENS, TASK_STATE,
} from '../../packages/server/src/plugins/product-ord/services/cancellation.js';
import { saveServiceLevelAsync } from '../../packages/server/src/plugins/product-ord/services/service-levels.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const HOUR = 60 * 60 * 1000;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const sellerAsync = () => byEmail('seller@example.com');

async function withSettingsAsync(values, fn, storeId = 1) {
  // a setting resolves at the store level and then the shared level, so a key the test wants unset
  // is removed from both
  const kept = {};
  for (const [key, value] of Object.entries(values)) {
    kept[key] = {
      store: await getSettingAsync(key, storeId),
      shared: await getSettingAsync(key, 0),
    };
    if (value === undefined) {
      await deleteSettingAsync(key, storeId);
      await deleteSettingAsync(key, 0);
    } else {
      await saveSettingAsync(key, value, storeId);
    }
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(kept)) {
      if (value.store === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value.store, storeId);
      if (value.shared !== undefined) await saveSettingAsync(key, value.shared, 0);
    }
  }
}

async function orderAsync(m, {
  stage = 'Created', orderStatus = 'Pending', vendorId = null, paid = false, items = 1,
  createdHoursAgo = 0, extra = {},
} = {}) {
  const buyer = await buyerAsync();
  const order = await repository('Order').insertAsync({
    orderNumber: `OB-${m}`,
    customerId: buyer.id,
    customerName: 'Amina Otieno',
    customerEmail: buyer.email,
    customerPhone: '+265991000001',
    vendorId,
    vendorName: vendorId ? 'a seller' : null,
    storeId: 1,
    stage,
    orderStatus,
    paymentStatus: paid ? 'Paid' : 'Pending',
    paidOnUtc: paid ? new Date(Date.now() - createdHoursAgo * HOUR).toISOString() : null,
    paymentMethodSystemName: 'Payments.CashOnDelivery',
    total: 200,
    currency: 'MWK',
    createdOnUtc: new Date(Date.now() - createdHoursAgo * HOUR).toISOString(),
    shippingAddress: { address1: `${m} Console Road`, city: 'Lilongwe', country: 'Malawi' },
    ...extra,
  });
  const product = (await repository('Product').getAllAsync((p) => p.published === true))[0];
  const lines = [];
  for (let i = 0; i < items; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    lines.push(await repository('OrderItem').insertAsync({
      orderId: order.id,
      productId: product.id,
      productName: product.name,
      quantity: 2,
      unitPrice: 100,
      subtotal: 200,
    }));
  }
  return { order, items: lines, product };
}

/* ======================================= PRD-ORD-001 ================================== */

describe('PRD-ORD-001 the order management console', () => {
  test('AC-ORD-001-01-01', async () => {
    const m = mark();
    const made = await orderAsync(m);
    const denied = await orderListAsync({ customer: await buyerAsync() });
    assert.equal(denied.ok, false, 'the list needs the view permission');
    assert.equal(denied.permission, 'Orders.OrdersView');

    const all = await orderListAsync({ customer: await adminAsync() });
    assert.equal(all.ok, true, JSON.stringify(all).slice(0, 200));
    assert.deepEqual(all.filterable, [
      'createdFrom', 'createdTo', 'orderStatus', 'stage', 'paymentStatus', 'shippingStatus',
      'storeId', 'vendorId', 'paymentMethod', 'productId', 'billingEmail', 'phone', 'country',
      'orderNumber',
    ], 'every filter the criterion names');

    const byNumber = await orderListAsync({ orderNumber: made.order.orderNumber, customer: await adminAsync() });
    assert.equal(byNumber.count, 1, 'filtered by order number');
    assert.equal(byNumber.orders[0].openUrl, `/admin/sales/orders/${made.order.orderNumber}`, 'each row opens the order');

    for (const [name, value] of [
      ['stage', 'Created'], ['orderStatus', 'Pending'], ['paymentStatus', 'Pending'],
      ['billingEmail', 'buyer@example.com'], ['phone', '265991000001'], ['country', 'Malawi'],
      ['paymentMethod', 'Payments.CashOnDelivery'], ['storeId', 1], ['productId', made.product.id],
      ['createdFrom', new Date(Date.now() - 2 * 24 * HOUR).toISOString()],
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const filtered = await orderListAsync({ [name]: value, customer: await adminAsync() });
      assert.equal(filtered.ok, true, `${name} is understood`);
      assert.ok(
        filtered.orders.some((o) => o.orderNumber === made.order.orderNumber),
        `the order is found by ${name}`,
      );
    }
  });

  test('AC-ORD-001-01-02', async () => {
    const m = mark();
    const made = await orderAsync(m);
    const view = await orderViewAsync({
      orderNumber: made.order.orderNumber, customer: await adminAsync(),
    });
    assert.equal(view.ok, true, JSON.stringify(view).slice(0, 200));
    assert.equal(view.editsNeedAReason, true, 'every edit on the order page needs a reason');
    assert.equal(view.editPermission, 'Orders.OrdersCreateEditDelete');

    // the reason itself is PRD-ORD-003's: an edit without one is refused
    const { providers } = await import('../../packages/server/src/core/providers.js');
    const [filter] = providers('BR-ORD-020 action filter').filter((f) => f.feature === 'PRD-ORD-003');
    const refused = await filter.fn({
      action: 'EditOrderItem', orderId: made.order.id, customer: await adminAsync(),
    });
    assert.equal(refused.allowed, false);
    assert.equal(refused.messageKey, 'Ord.ReasonRequired');
  });

  test('AC-ORD-001-01-03', async () => {
    const m = mark();
    const made = await orderAsync(m);
    const printed = await printOrderAsync({
      orderNumber: made.order.orderNumber, customer: await adminAsync(),
    });
    assert.equal(printed.ok, true, JSON.stringify(printed).slice(0, 220));
    assert.equal(printed.invoiceOwner, 'PRD-ORD-009', 'the invoice is the document module’s');
    assert.equal(printed.slipOwner, 'PRD-LOG-009', 'and the packing slips the logistics module’s');
    assert.ok(Array.isArray(printed.packingSlips), 'the slips of its shipments are produced');
    assert.match(printed.renderedBy, /PRD-DOC-001/);

    const denied = await printOrderAsync({
      orderNumber: made.order.orderNumber, customer: await buyerAsync(),
    });
    assert.equal(denied.ok, false, 'printing needs the view permission');
  });

  test('AC-ORD-001-02-01', async () => {
    const m = mark();
    const mine = await orderAsync(m, { stage: 'Created' });
    await orderAsync(mark(), { stage: 'Paid', orderStatus: 'Processing' });
    const exported = await exportOrdersAsync({
      format: 'excel', stage: 'Created', customer: await adminAsync(),
    });
    assert.equal(exported.ok, true, JSON.stringify(exported).slice(0, 220));
    assert.equal(exported.fileProduced, true);
    assert.equal(exported.holdsExactlyTheFilteredOrders, true);
    assert.ok(exported.orderNumbers.includes(mine.order.orderNumber), 'the filtered order is in the file');
    assert.ok(exported.body.includes(mine.order.orderNumber), 'and in its contents');
    assert.equal(exported.rows, exported.orderNumbers.length);

    const asXml = await exportOrdersAsync({
      format: 'xml', stage: 'Created', customer: await adminAsync(),
    });
    assert.equal(asXml.ok, true, 'the same list is exported as XML');
    assert.match(asXml.body, /^<Orders>/);
  });

  test('AC-ORD-001-02-02', async () => {
    const denied = await exportOrdersAsync({ format: 'excel', customer: await buyerAsync() });
    assert.equal(denied.ok, false, 'the export needs the import-and-export permission');
    assert.equal(denied.permission, 'Orders.OrdersImportExport');
    assert.equal(denied.fileProduced, false, 'and no file is produced');
  });

  test('AC-ORD-001-03-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const product = (await repository('Product').getAllAsync((p) => p.published === true))[0];
    await repository('ShoppingCartItem').insertAsync({
      customerId: buyer.id, productId: product.id, quantity: 1, shoppingCartTypeId: 1, createdOnUtc: new Date().toISOString(),
    });
    await repository('ShoppingCartItem').insertAsync({
      customerId: buyer.id, productId: product.id, quantity: 3, shoppingCartTypeId: 2, createdOnUtc: new Date().toISOString(),
    });
    const denied = await currentCartsAsync({ customer: await buyerAsync() });
    assert.equal(denied.ok, false, 'the carts screen needs its own permission');
    assert.equal(denied.permission, 'Orders.CurrentCartsManage');

    const carts = await currentCartsAsync({ customer: await adminAsync() });
    assert.equal(carts.ok, true, JSON.stringify(carts).slice(0, 200));
    const row = carts.customers.find((c) => Number(c.customerId) === Number(buyer.id));
    assert.ok(row, 'the customer is listed');
    assert.ok(row.cart.length >= 1, 'with the cart items');
    assert.ok(row.wishlist.length >= 1, 'and the wish-list items');
    assert.equal(row.email, buyer.email);
    assert.ok(m);
  });

  test('AC-ORD-001-04-01', async () => {
    const m = mark();
    const made = await orderAsync(m);
    await repository('OrderNote').insertAsync({
      orderId: made.order.id, note: 'the buyer telephoned', createdOnUtc: new Date().toISOString(),
    });
    await repository('PaymentTransaction').insertAsync({
      orderId: made.order.id, orderNumber: made.order.orderNumber, amount: 200, status: 'Paid',
    });
    await repository('OrderHold').insertAsync({
      orderId: made.order.id, reason: 'a risk check', status: 'Active',
    });
    await repository('InvoiceDocument').insertAsync({
      orderId: made.order.id, type: 'Invoice', number: `INV-${m}`,
    });
    const view = await orderViewAsync({
      orderNumber: made.order.orderNumber, customer: await adminAsync(),
    });
    assert.equal(view.ok, true, JSON.stringify(view).slice(0, 200));
    assert.ok(view.stage.current, 'the current stage');
    assert.ok(Array.isArray(view.stage.history), 'and its history');
    assert.equal(view.notes.length, 1, 'the notes');
    assert.ok(Array.isArray(view.interventions), 'the interventions');
    assert.ok(Array.isArray(view.audit.entries), 'the audit entries');
    assert.equal(view.payments.transactions.length, 1, 'the payment transactions');
    assert.equal(view.payments.owner, 'PRD-PAY-019', 'with the link to the payments console');
    assert.ok(Array.isArray(view.shipments), 'the shipments');
    assert.equal(view.holds.length, 1, 'the holds');
    assert.equal(view.documents.length, 1, 'and the documents');
  });

  test('AC-ORD-001-01-04', async () => {
    const m = mark();
    const method = (await repository('ShippingMethod').getAllAsync(() => true))[0];
    await saveServiceLevelAsync({
      shippingMethodId: method.id,
      handlingTimeDays: 1,
      cutOffTime: '12:00',
      customer: await adminAsync(),
    });
    const late = await orderAsync(m, { paid: true, createdHoursAgo: 96 });
    await repository('OrderDeliveryQuote').insertAsync({
      orderId: late.order.id, shippingMethodId: method.id, fee: 0,
    });
    const fresh = await orderAsync(mark(), { paid: true, createdHoursAgo: 0 });
    await repository('OrderDeliveryQuote').insertAsync({
      orderId: fresh.order.id, shippingMethodId: method.id, fee: 0,
    });

    const list = await orderListAsync({ customer: await adminAsync() });
    assert.equal(list.ok, true);
    const lateRow = list.orders.find((o) => o.orderNumber === late.order.orderNumber);
    assert.ok(lateRow, 'the order is in the list');
    assert.ok(lateRow.stage, 'each row shows the stage');
    assert.ok(lateRow.dueOnUtc, 'and the service-level due time');
    assert.equal(lateRow.overdue, true, 'an order past its due time is overdue');
    assert.equal(list.sortedOverdueFirst, true, 'and the overdue ones sort first');
    assert.equal(list.orders[0].overdue, true);
  });
});

/* ======================================= PRD-ORD-004 ================================== */

describe('PRD-ORD-004 the cancellation rules', () => {
  test('AC-ORD-004-01-01', async () => {
    const m = mark();
    const made = await orderAsync(m, { paid: true });
    const state = await cancellationStateAsync({ orderNumber: made.order.orderNumber });
    assert.equal(state.allowed, true, JSON.stringify(state).slice(0, 240));
    assert.equal(state.nativeSelfCancelOff, true, 'the native self-cancellation stays off');
    assert.equal(state.rule, 'BR-ORD-030');

    const noReason = await cancelByBuyerAsync({
      orderNumber: made.order.orderNumber, customer: await buyerAsync(),
    });
    assert.equal(noReason.ok, false, 'a cancellation carries a reason');
    assert.equal(noReason.messageKey, 'Ord.ReasonRequired');

    const cancelled = await cancelByBuyerAsync({
      orderNumber: made.order.orderNumber,
      reasonCode: 'customer-request',
      customer: await buyerAsync(),
    });
    assert.equal(cancelled.ok, true, JSON.stringify(cancelled).slice(0, 240));
    assert.match(cancelled.through, /CancelOrderAsync/, 'through the native service');
    assert.equal(cancelled.customerNotified, true);
    assert.match(cancelled.refundRaisedBy, /PRD-RET-005/, 'and ORD raises no refund itself');
    const row = await repository('Order').getByIdAsync(made.order.id);
    assert.equal(row.orderStatus, 'Cancelled');
    const trail = await auditTrailAsync({ entity: 'Order', entityId: made.order.id });
    const entry = trail.find((e) => e.after?.reasonCode === 'customer-request');
    assert.ok(entry, 'the reason is stored with the audit entry');
  });

  test('AC-ORD-004-01-02', async () => {
    const m = mark();
    // fulfilment has started
    const shipped = await orderAsync(m, { paid: true });
    await repository('Shipment').insertAsync({
      orderId: shipped.order.id, orderNumber: shipped.order.orderNumber, trackingNumber: `CN-${m}`,
    });
    const started = await cancellationStateAsync({ orderNumber: shipped.order.orderNumber });
    assert.equal(started.allowed, false, 'the button is not offered once fulfilment has started');
    assert.equal(started.offered, false);
    assert.equal(started.messageKey, 'Ord.CancelNotAllowed');
    const refused = await cancelByBuyerAsync({
      orderNumber: shipped.order.orderNumber,
      reasonCode: 'customer-request',
      customer: await buyerAsync(),
    });
    assert.equal(refused.ok, false, 'and a posted cancellation is refused');
    assert.equal(refused.messageKey, 'Ord.CancelNotAllowed');

    // the window has passed
    const old = await orderAsync(mark(), { paid: true, createdHoursAgo: 72 });
    const closed = await withSettingsAsync(
      { 'ord.cancellationwindowhours': 24 },
      () => cancellationStateAsync({ orderNumber: old.order.orderNumber }),
    );
    assert.equal(closed.allowed, false, 'and once the window has passed');
    assert.equal(closed.windowOpen, false);
  });

  test('AC-ORD-004-02-01', async () => {
    const m = mark();
    const seller = await sellerAsync();
    const made = await orderAsync(m, { vendorId: seller.vendorId, paid: true });
    await repository('SellerTask').insertAsync({
      orderId: made.order.id,
      orderNumber: made.order.orderNumber,
      vendorId: seller.vendorId,
      state: TASK_STATE.New,
      storeId: 1,
    });
    const denied = await rejectBySellerAsync({
      orderNumber: made.order.orderNumber, reasonCode: 'stock-shortage', customer: await buyerAsync(),
    });
    assert.equal(denied.ok, false, 'only a seller with the permission rejects');
    assert.equal(denied.permission, 'Orders.Core.SellerOrders.Process');

    const rejected = await withSettingsAsync(
      { 'ord.penaltytype': 'percent', 'ord.penaltyamount': 5 },
      () => rejectBySellerAsync({
        orderNumber: made.order.orderNumber, reasonCode: 'stock-shortage', customer: seller,
      }),
    );
    assert.equal(rejected.ok, true, JSON.stringify(rejected).slice(0, 300));
    assert.equal(rejected.task, 'Rejected');
    assert.equal(rejected.customerNotified, true, 'the buyer is told');
    assert.equal(rejected.penalty.applied, true, 'the penalty rule is applied');
    assert.equal(rejected.penalty.penalty.amount, 10, 'five per cent of the order');
    assert.match(rejected.penalty.pushedThrough, /IC-SEL-05/, 'and passed to the seller module');
    assert.match(rejected.refundRaisedBy, /PRD-RET-005/);
    const row = await repository('Order').getByIdAsync(made.order.id);
    assert.equal(row.orderStatus, 'Cancelled', 'through the native cancellation');
  });

  test('AC-ORD-004-02-02', async () => {
    const m = mark();
    const seller = await sellerAsync();
    const made = await orderAsync(m, { vendorId: seller.vendorId });
    const refused = await rejectBySellerAsync({
      orderNumber: made.order.orderNumber, customer: seller,
    });
    assert.equal(refused.ok, false, 'a rejection without a reason code is refused');
    assert.equal(refused.messageKey, 'Ord.ReasonRequired');
    const row = await repository('Order').getByIdAsync(made.order.id);
    assert.notEqual(row.orderStatus, 'Cancelled', 'and nothing is cancelled');
  });

  test('AC-ORD-004-02-03', async () => {
    const m = mark();
    const made = await orderAsync(m, { items: 2 });
    const everything = await rejectionRouteAsync({
      orderNumber: made.order.orderNumber,
      unavailableLines: made.items.map((i) => ({ orderItemId: i.id, unavailableQuantity: i.quantity })),
    });
    assert.equal(everything.route, 'rejection', 'nothing can be supplied, so the order is rejected');
    assert.equal(everything.feature, 'PRD-ORD-004');

    const some = await rejectionRouteAsync({
      orderNumber: made.order.orderNumber,
      unavailableLines: [{ orderItemId: made.items[0].id, unavailableQuantity: 1 }],
    });
    assert.equal(some.route, 'partial supply', 'some lines can be supplied');
    assert.equal(some.feature, 'PRD-ORD-006', 'so the partial-supply flow applies instead');
  });

  test('AC-ORD-004-03-01', async () => {
    const m = mark();
    const seller = await sellerAsync();
    const made = await orderAsync(m, { vendorId: seller.vendorId, paid: true, createdHoursAgo: 72 });
    await repository('SellerTask').insertAsync({
      orderId: made.order.id,
      orderNumber: made.order.orderNumber,
      vendorId: seller.vendorId,
      state: TASK_STATE.New,
      storeId: 1,
      createdOnUtc: new Date(Date.now() - 72 * HOUR).toISOString(),
    });
    const noDeadline = await withSettingsAsync(
      { 'ord.selleracceptancedeadlinehours': undefined },
      () => runSellerDeadlineTaskAsync({ storeId: 1 }),
    );
    assert.equal(noDeadline.noDeadlineConfigured, true, 'with no deadline nothing is cancelled');

    const run = await withSettingsAsync(
      { 'ord.selleracceptancedeadlinehours': 48, 'ord.selleracceptancedeadlinefrom': 'payment' },
      () => runSellerDeadlineTaskAsync({ storeId: 1 }),
    );
    assert.equal(run.ok, true, JSON.stringify(run).slice(0, 240));
    const mine = run.orders.find((o) => o.orderNumber === made.order.orderNumber);
    assert.ok(mine, `the sub-order is cancelled: ${JSON.stringify(run).slice(0, 280)}`);
    assert.equal(run.reason, 'Seller deadline missed');
    assert.equal(mine.customerNotified, true, 'the buyer is told');
    assert.match(run.refundRaisedBy, /PRD-RET-005/);
    const row = await repository('Order').getByIdAsync(made.order.id);
    assert.equal(row.orderStatus, 'Cancelled');
    const task = await repository('SellerTask')
      .getOneAsync((t) => Number(t.orderId) === Number(made.order.id));
    assert.equal(task.state, 'Rejected');
  });

  test('AC-ORD-004-03-02', async () => {
    const m = mark();
    const seller = await sellerAsync();
    const made = await orderAsync(m, { vendorId: seller.vendorId, paid: true });
    await repository('SellerTask').insertAsync({
      orderId: made.order.id,
      orderNumber: made.order.orderNumber,
      vendorId: seller.vendorId,
      state: TASK_STATE.New,
      storeId: 1,
    });
    const noRule = await withSettingsAsync(
      { 'ord.penaltytype': undefined, 'ord.penaltyamount': undefined },
      () => rejectBySellerAsync({
        orderNumber: made.order.orderNumber, reasonCode: 'stock-shortage', customer: seller,
      }),
    );
    assert.equal(noRule.ok, true, JSON.stringify(noRule).slice(0, 220));
    assert.equal(noRule.penalty.applied, false, 'with no rule configured no penalty is created');
    assert.deepEqual(noRule.penalty.settings, ['ord.penaltytype', 'ord.penaltyamount']);

    const second = await orderAsync(mark(), { vendorId: seller.vendorId, paid: true });
    await repository('SellerTask').insertAsync({
      orderId: second.order.id,
      orderNumber: second.order.orderNumber,
      vendorId: seller.vendorId,
      state: TASK_STATE.New,
      storeId: 1,
    });
    const withRule = await withSettingsAsync(
      { 'ord.penaltytype': 'fixed', 'ord.penaltyamount': 25 },
      () => rejectBySellerAsync({
        orderNumber: second.order.orderNumber, reasonCode: 'stock-shortage', customer: seller,
      }),
    );
    assert.equal(withRule.penalty.applied, true, JSON.stringify(withRule.penalty).slice(0, 240));
    assert.equal(withRule.penalty.penalty.amount, 25);
    assert.equal(withRule.penalty.penalty.pushedToSel, true, 'the charge reached the seller module');
    assert.match(withRule.penalty.deductedBy, /PRD-SEL-017/, 'which deducts it in settlement');
    const stored = await repository('SellerPenalty')
      .getOneAsync((p) => Number(p.orderId) === Number(second.order.id));
    assert.ok(stored.selChargeId, 'and the charge identifier is kept on the penalty');
  });

  test('AC-ORD-004-03-03', async () => {
    const position = await nativeAutoCancelPositionAsync({ storeId: 1 });
    assert.equal(position.ok, true);
    assert.equal(position.usedForAnyRule, false, 'the native automatic cancellation is used for no rule');
    assert.equal(position.staysOff, true, 'and the setting stays off');
    assert.equal(position.nativeSetting, 'ordersettings.autocancelenabled');
    assert.match(position.whatItWouldDo, /payment status is Pending/);
    assert.match(position.unpaidTimeoutOwnedBy, /PRD-INV-004/);
  });
});

/* ======================================= PRD-ORD-007 ================================== */

describe('PRD-ORD-007 the order numbering', () => {
  test('AC-ORD-007-01-01', async () => {
    const number = await withSettingsAsync(
      { 'ordersettings.customordernumbermask': 'MP-{YYYY}-{ID}' },
      () => orderNumberForAsync({ sequence: 123, placedAt: '2026-05-04T00:00:00.000Z' }),
    );
    assert.equal(number.ok, true);
    assert.equal(number.number, 'MP-2026-123', 'the native mask is applied');
    assert.equal(number.maskFrom, 'the mask of the store');
  });

  test('AC-ORD-007-01-02', async () => {
    const number = await withSettingsAsync(
      { 'ordersettings.customordernumbermask': 'MP-{YYYY}-{ID:6}' },
      () => orderNumberForAsync({ sequence: 123, placedAt: '2026-05-04T00:00:00.000Z' }),
    );
    assert.equal(number.number, 'MP-2026-000123', 'the padded token is applied');
    assert.match(number.paddedBy, /formatter/, 'by the ORD custom-number formatter');

    const zeros = await withSettingsAsync(
      { 'ordersettings.customordernumbermask': 'MP-{ID:0000}' },
      () => orderNumberForAsync({ sequence: 7 }),
    );
    assert.equal(zeros.number, 'MP-0007', 'the zero form of the token works too');
  });

  test('AC-ORD-007-01-03', async () => {
    await saveSettingAsync('ordersettings.customordernumbermask', 'RET-{ID:4}', 1);
    await saveSettingAsync('ordersettings.customordernumbermask', 'TRADE-{ID:4}', 2);
    try {
      const store1 = await orderNumberForAsync({ sequence: 9, storeId: 1 });
      const store2 = await orderNumberForAsync({ sequence: 9, storeId: 2 });
      assert.equal(store1.number, 'RET-0009', 'each store uses its own mask');
      assert.equal(store2.number, 'TRADE-0009');
    } finally {
      await deleteSettingAsync('ordersettings.customordernumbermask', 2);
      await saveSettingAsync('ordersettings.customordernumbermask', 'MP-{YYYY}-{ID:6}', 1);
    }
  });

  test('AC-ORD-007-01-04', async () => {
    const typed = await withSettingsAsync(
      {
        'ordersettings.customordernumbermask': 'MP-{ID:6}',
        'ord.ordernumbermask.service': 'MPS-{YYYY}-{ID:6}',
      },
      () => orderNumberForAsync({ sequence: 5, orderType: 'service', placedAt: '2026-05-04T00:00:00.000Z' }),
    );
    assert.equal(typed.number, 'MPS-2026-000005', 'the mask of the order type is used');
    assert.match(typed.maskFrom, /service order type/);

    const untyped = await withSettingsAsync(
      { 'ordersettings.customordernumbermask': 'MP-{ID:6}' },
      () => orderNumberForAsync({ sequence: 5, orderType: 'goods' }),
    );
    assert.equal(untyped.number, 'MP-000005', 'a type with no mask of its own uses the store mask');
  });

  test('AC-ORD-007-01-05', async () => {
    const bad = validateMask('MP-{YEAR}-{ID}');
    assert.equal(bad.ok, false, 'an unknown token is refused');
    assert.equal(bad.messageKey, 'Ord.MaskInvalid');
    assert.deepEqual(bad.unknown, ['{YEAR}']);
    assert.deepEqual(bad.tokens, [...MASK_TOKENS, '{ID:n}'], 'and the tokens that are understood are listed');

    const saved = await saveMaskAsync({ mask: 'MP-{YEAR}', customer: await adminAsync() });
    assert.equal(saved.ok, false, 'the administrator cannot save it');
    assert.equal(saved.messageKey, 'Ord.MaskInvalid');

    const good = await saveMaskAsync({ mask: 'MP-{MM}{DD}-{ID:5}', customer: await adminAsync() });
    assert.equal(good.ok, true, JSON.stringify(good).slice(0, 200));
    const denied = await saveMaskAsync({ mask: 'MP-{ID}', customer: await buyerAsync() });
    assert.equal(denied.ok, false, 'and a shopper cannot save a mask at all');
    await saveSettingAsync('ordersettings.customordernumbermask', 'MP-{YYYY}-{ID:6}', 1);
  });
});
