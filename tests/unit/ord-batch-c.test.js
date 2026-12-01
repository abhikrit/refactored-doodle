// Batch C of PRD-ORD: seller order processing PRD-ORD-005 (7 ACs), partial fulfilment approval
// PRD-ORD-006 (5), re-order PRD-ORD-008 (2) and sample orders PRD-ORD-027 (2). One test per AC.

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
  sellerDashboardAsync, acceptTaskAsync, packTaskAsync, handOverTaskAsync, sellerNoticesAsync,
  batchPrintAsync, proposePartialSupplyAsync, decidePartialSupplyAsync, runPartialSupplyTaskAsync,
  proposalsAsync, reorderAsync, sampleStateAsync, sampleLimitCheckAsync, TASK_STATE, PROPOSAL_STATE,
} from '../../packages/server/src/plugins/product-ord/services/seller-orders.js';
import { saveServiceLevelAsync } from '../../packages/server/src/plugins/product-ord/services/service-levels.js';
import { createShipmentForItemsAsync } from '../../packages/server/src/plugins/product-log/services/shipments.js';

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
const logisticsAsync = () => byEmail('logistics@example.com');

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

/** A sub-order of one seller with its task, as the placement participant makes it. */
async function subOrderAsync(m, {
  paid = true, state = TASK_STATE.New, items = 1, method = 'Payments.MobileMoney',
  createdHoursAgo = 0,
} = {}) {
  const buyer = await buyerAsync();
  const seller = await sellerAsync();
  const order = await repository('Order').insertAsync({
    orderNumber: `OC-${m}`,
    customerId: buyer.id,
    customerName: 'Amina Otieno',
    customerEmail: buyer.email,
    vendorId: seller.vendorId,
    vendorName: 'Chikondi Crafts',
    storeId: 1,
    stage: 'Paid',
    orderStatus: 'Processing',
    paymentStatus: paid ? 'Paid' : 'Pending',
    paymentMethodSystemName: method,
    paidOnUtc: paid ? new Date(Date.now() - createdHoursAgo * HOUR).toISOString() : null,
    total: 300,
    subtotal: 300,
    currency: 'MWK',
    createdOnUtc: new Date(Date.now() - createdHoursAgo * HOUR).toISOString(),
    checkoutReference: `CO-${m}`,
    shippingAddress: { address1: `${m} Seller Road`, city: 'Lilongwe', country: 'Malawi' },
  });
  const products = await repository('Product').getAllAsync((p) => p.published === true);
  const lines = [];
  for (let i = 0; i < items; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    lines.push(await repository('OrderItem').insertAsync({
      orderId: order.id,
      productId: products[i % products.length].id,
      productName: products[i % products.length].name,
      quantity: 3,
      unitPrice: 100,
      subtotal: 300,
    }));
  }
  const task = await repository('SellerTask').insertAsync({
    orderId: order.id,
    orderNumber: order.orderNumber,
    vendorId: seller.vendorId,
    state,
    status: state,
    storeId: 1,
    createdOnUtc: new Date(Date.now() - createdHoursAgo * HOUR).toISOString(),
  });
  return {
    order, items: lines, task, seller,
  };
}

/* ======================================= PRD-ORD-005 ================================== */

describe('PRD-ORD-005 seller order processing', () => {
  test('AC-ORD-005-01-01', async () => {
    const m = mark();
    const made = await subOrderAsync(m);
    await repository('OrderHold').insertAsync({
      orderId: made.order.id, reason: 'a risk check', status: 'Active',
    });
    const denied = await sellerDashboardAsync({ customer: await buyerAsync() });
    assert.equal(denied.ok, false, 'the dashboard needs the seller permission');
    assert.equal(denied.permission, 'Orders.Core.SellerOrders.Process');

    const board = await sellerDashboardAsync({ customer: made.seller });
    assert.equal(board.ok, true, JSON.stringify(board).slice(0, 220));
    assert.deepEqual(board.states, ['New', 'Accepted', 'Packed', 'HandedOver', 'Rejected']);
    const row = board.tasks.find((t) => t.orderNumber === made.order.orderNumber);
    assert.ok(row, 'the seller sees its own sub-order');
    assert.equal(row.taskStatus, TASK_STATE.New, 'with the task status');
    assert.ok(row.stageName, 'the stage');
    assert.ok('dueOnUtc' in row, 'the due time');
    assert.equal(row.onHold, true, 'and the holds');
    assert.ok(board.tasks.every((t) => Number(t.orderId) > 0));
  });

  test('AC-ORD-005-01-02', async () => {
    const m = mark();
    const unpaid = await subOrderAsync(m, { paid: false, method: 'Payments.Card' });
    const refused = await withSettingsAsync(
      { 'ord.fulfilbeforepaymentmethods': ['Payments.CashOnDelivery'] },
      () => acceptTaskAsync({ taskId: unpaid.task.id, customer: unpaid.seller }),
    );
    assert.equal(refused.ok, false, 'an unpaid order with a method outside the list is not accepted');
    assert.equal(refused.setting, 'ord.fulfilbeforepaymentmethods');

    const cod = await subOrderAsync(mark(), { paid: false, method: 'Payments.CashOnDelivery' });
    const beforePayment = await withSettingsAsync(
      { 'ord.fulfilbeforepaymentmethods': ['Payments.CashOnDelivery'] },
      () => acceptTaskAsync({ taskId: cod.task.id, customer: cod.seller }),
    );
    assert.equal(beforePayment.ok, true, JSON.stringify(beforePayment).slice(0, 220));
    assert.match(beforePayment.guard, /fulfilled before payment/);

    const paid = await subOrderAsync(mark(), { paid: true });
    const accepted = await acceptTaskAsync({ taskId: paid.task.id, customer: paid.seller });
    assert.equal(accepted.ok, true, JSON.stringify(accepted).slice(0, 220));
    assert.equal(accepted.state, TASK_STATE.Accepted);
    assert.equal(accepted.stateMachine, 'SM-ORD-02');
    const trail = await auditTrailAsync({ entity: 'SellerTask', entityId: paid.task.id });
    assert.ok(trail.some((e) => e.event === 'AUD-ORD-004'), 'each step is audited');
  });

  test('AC-ORD-005-01-03', async () => {
    const m = mark();
    const made = await subOrderAsync(m, { state: TASK_STATE.New });
    const tooEarly = await packTaskAsync({ taskId: made.task.id, customer: made.seller });
    assert.equal(tooEarly.ok, false, 'a new task is not packed before it is accepted');

    await acceptTaskAsync({ taskId: made.task.id, customer: made.seller });
    const packed = await packTaskAsync({ taskId: made.task.id, customer: made.seller });
    assert.equal(packed.ok, true, JSON.stringify(packed).slice(0, 220));
    assert.equal(packed.state, TASK_STATE.Packed);
    assert.ok(packed.task.packedOnUtc, 'with the time it was packed');
  });

  test('AC-ORD-005-01-04', async () => {
    const m = mark();
    const made = await subOrderAsync(m);
    await acceptTaskAsync({ taskId: made.task.id, customer: made.seller });
    await packTaskAsync({ taskId: made.task.id, customer: made.seller });
    const noShipment = await handOverTaskAsync({ taskId: made.task.id, customer: made.seller });
    assert.equal(noShipment.ok, false, 'hand over needs a shipment');

    const created = await createShipmentForItemsAsync({
      orderId: made.order.id,
      items: made.items.map((i) => ({ orderItemId: i.id, quantity: i.quantity })),
      trackingNumber: `SH-${m}`,
      customer: await logisticsAsync(),
    });
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 200));
    const handed = await handOverTaskAsync({ taskId: made.task.id, customer: made.seller });
    assert.equal(handed.ok, true, JSON.stringify(handed).slice(0, 300));
    assert.equal(handed.state, TASK_STATE.HandedOver);
    assert.equal(handed.shippedThrough, 'IOrderProcessingService.ShipAsync', 'the own-carrier seller ships natively');
    assert.equal(handed.rule, 'BR-ORD-032');
    const trail = await auditTrailAsync({ entity: 'SellerTask', entityId: made.task.id });
    assert.ok(trail.some((e) => e.after?.state === TASK_STATE.HandedOver), 'and the step is audited');
  });

  test('AC-ORD-005-01-05', async () => {
    const m = mark();
    const made = await subOrderAsync(m);
    await acceptTaskAsync({ taskId: made.task.id, customer: made.seller });
    await packTaskAsync({ taskId: made.task.id, customer: made.seller });
    await createShipmentForItemsAsync({
      orderId: made.order.id,
      items: made.items.map((i) => ({ orderItemId: i.id, quantity: i.quantity })),
      trackingNumber: `SH-${m}`,
      customer: await logisticsAsync(),
    });
    const token = `hold-${m}`;
    registerProvider('IC-CHK-07', {
      area: 'ORD',
      feature: 'PRD-ORD-010',
      name: `the hold guard of the test ${token}`,
      fn: async ({ order }) => {
        if (Number(order?.id) !== Number(made.order.id)) return { ok: true };
        const holds = await repository('OrderHold')
          .getAllAsync((h) => Number(h.orderId) === Number(order.id) && h.status === 'Active');
        if (holds.length === 0) return { ok: true };
        return {
          ok: false,
          messageKey: 'Ord.OrderOnHold',
          message: 'This order is on hold and cannot be shipped or handed over.',
        };
      },
    });
    await repository('OrderHold').insertAsync({
      orderId: made.order.id, reason: 'a payment check', status: 'Active',
    });
    const refused = await handOverTaskAsync({ taskId: made.task.id, customer: made.seller });
    assert.equal(refused.ok, false, 'an active hold refuses the hand-over');
    assert.equal(refused.messageKey, 'Ord.OrderOnHold');
    assert.equal(refused.nothingChanged, true);
  });

  test('AC-ORD-005-02-01', async () => {
    const m = mark();
    const method = (await repository('ShippingMethod').getAllAsync(() => true))[0];
    await saveServiceLevelAsync({
      shippingMethodId: method.id, handlingTimeDays: 1, customer: await adminAsync(),
    });
    const made = await subOrderAsync(m, { createdHoursAgo: 20 });
    await repository('OrderDeliveryQuote').insertAsync({
      orderId: made.order.id, shippingMethodId: method.id, fee: 0,
    });
    const placed = await sellerNoticesAsync({ orderId: made.order.id, event: 'OrderPlaced' });
    assert.equal(placed.ok, true, JSON.stringify(placed).slice(0, 220));
    assert.equal(placed.nativeTemplate, 'OrderPlaced.VendorNotification', 'the native vendor notice');
    assert.match(placed.sentBy, /PRD-TRK-005/, 'is sent by the messaging module');

    const paidNotice = await sellerNoticesAsync({ orderId: made.order.id, event: 'OrderPaid' });
    assert.equal(paidNotice.nativeTemplate, 'OrderPaid.VendorNotification');

    const reminded = await withSettingsAsync(
      { 'ord.deadlinereminderleadhours': 240 },
      () => sellerNoticesAsync({ orderId: made.order.id, event: 'OrderPlaced' }),
    );
    assert.ok(reminded.reminder, `a reminder is sent inside the lead time: ${JSON.stringify(reminded).slice(0, 240)}`);
    assert.equal(reminded.reminder.code, 'Ord.Core.SellerDeadlineReminder');
  });

  test('AC-ORD-005-03-01', async () => {
    const m = mark();
    const first = await subOrderAsync(m);
    const second = await subOrderAsync(mark());
    await acceptTaskAsync({ taskId: first.task.id, customer: first.seller });
    await acceptTaskAsync({ taskId: second.task.id, customer: second.seller });

    const nothing = await batchPrintAsync({ taskIds: [], customer: first.seller });
    assert.equal(nothing.ok, false, 'something must be chosen');

    const printed = await batchPrintAsync({
      taskIds: [first.task.id, second.task.id], customer: first.seller,
    });
    assert.equal(printed.ok, true, JSON.stringify(printed).slice(0, 260));
    assert.equal(printed.selection.length, 2, 'the chosen sub-orders are passed');
    assert.equal(printed.producedBy, 'PRD-LOG-009', 'and the lists are produced by the logistics module');
    assert.equal(printed.ordPassesTheSelectionOnly, true);
    assert.ok(printed.lists, 'the pick and packing lists come back');
  });
});

/* ======================================= PRD-ORD-006 ================================== */

describe('PRD-ORD-006 partial fulfilment approval', () => {
  test('AC-ORD-006-02-01', async () => {
    const m = mark();
    const made = await subOrderAsync(m, { items: 2 });
    await acceptTaskAsync({ taskId: made.task.id, customer: made.seller });
    const proposed = await withSettingsAsync(
      { 'ord.partialsupplyenabled': true, 'ord.partialsupplydecisionhours': 48 },
      () => proposePartialSupplyAsync({
        taskId: made.task.id,
        lines: [{ orderItemId: made.items[0].id, unavailableQuantity: 1 }],
        customer: made.seller,
      }),
    );
    assert.equal(proposed.ok, true, JSON.stringify(proposed).slice(0, 260));
    assert.equal(proposed.proposal.status, PROPOSAL_STATE.Open, 'a proposal is open');
    assert.equal(proposed.lines, 1, 'with the lines');
    assert.equal(proposed.amountAffected, 100, 'and the amount affected');
    assert.equal(proposed.buyerNotified.sent, true, `the buyer is told: ${JSON.stringify(proposed.buyerNotified).slice(0, 180)}`);
    assert.equal(proposed.stateMachine, 'SM-ORD-03');
    assert.ok(proposed.decisionDueUtc, 'and the buyer has a time to answer');
  });

  test('AC-ORD-006-01-01', async () => {
    const m = mark();
    const made = await subOrderAsync(m, { items: 1, paid: true });
    await acceptTaskAsync({ taskId: made.task.id, customer: made.seller });
    const token = `ret-${m}`;
    const raised = [];
    registerProvider('IC-RET-04', {
      area: 'RET',
      feature: 'PRD-RET-005',
      name: `the refund-trigger owner of the test ${token}`,
      fn: async (args) => {
        if (args.operation !== 'RaiseRefundTrigger') return { ok: false };
        raised.push(args);
        return { ok: true, trigger: { id: `RT-${m}`, state: 'Raised' } };
      },
    });
    const proposed = await withSettingsAsync(
      { 'ord.partialsupplyenabled': true },
      () => proposePartialSupplyAsync({
        taskId: made.task.id,
        lines: [{ orderItemId: made.items[0].id, unavailableQuantity: 1 }],
        customer: made.seller,
      }),
    );
    assert.equal(proposed.ok, true, JSON.stringify(proposed).slice(0, 200));

    const accepted = await decidePartialSupplyAsync({
      proposalId: proposed.proposal.id, decision: 'accept', customer: await buyerAsync(),
    });
    assert.equal(accepted.ok, true, JSON.stringify(accepted).slice(0, 300));
    assert.equal(accepted.reduced[0].from, 3, 'the quantity is reduced');
    assert.equal(accepted.reduced[0].to, 2);
    assert.equal(accepted.stockReturned, false, 'no stock is returned');
    assert.equal(accepted.nativeItemEditUsed, false, 'and the native item edit is not used');
    assert.equal(accepted.rule, 'BR-ORD-033');
    assert.ok(raised.length === 1, 'the refund trigger is raised once');
    assert.equal(raised[0].sourceType, 'PartialSupply');
    assert.equal(raised[0].lines[0].quantity, 1, 'with the line and its quantity');
    assert.equal(accepted.refundRaisedFirst, true, 'before any line changed');
    const item = await repository('OrderItem').getByIdAsync(made.items[0].id);
    assert.equal(item.quantity, 2);
    assert.equal(item.subtotal, 200, 'and the amounts follow');
    const order = await repository('Order').getByIdAsync(made.order.id);
    assert.equal(order.subtotal, 200, 'the order total is adjusted');
    const trail = await auditTrailAsync({ entity: 'Order', entityId: made.order.id });
    assert.ok(trail.some((e) => e.event === 'AUD-ORD-001'), 'and the change is audited');
  });

  test('AC-ORD-006-01-02', async () => {
    const m = mark();
    const made = await subOrderAsync(m, { items: 1 });
    await acceptTaskAsync({ taskId: made.task.id, customer: made.seller });
    const proposed = await withSettingsAsync(
      { 'ord.partialsupplyenabled': true },
      () => proposePartialSupplyAsync({
        taskId: made.task.id,
        lines: [{ orderItemId: made.items[0].id, unavailableQuantity: 2 }],
        customer: made.seller,
      }),
    );
    const rejected = await decidePartialSupplyAsync({
      proposalId: proposed.proposal.id, decision: 'reject', customer: await buyerAsync(),
    });
    assert.equal(rejected.ok, true, JSON.stringify(rejected).slice(0, 260));
    assert.equal(rejected.proposal.status, PROPOSAL_STATE.Rejected);
    assert.equal(rejected.cancelled, true, 'the sub-order is cancelled as in PRD-ORD-004');
    assert.match(rejected.refundRaisedBy, /PRD-RET-005/);
    const order = await repository('Order').getByIdAsync(made.order.id);
    assert.equal(order.orderStatus, 'Cancelled');
  });

  test('AC-ORD-006-01-03', async () => {
    const m = mark();
    const made = await subOrderAsync(m, { items: 1 });
    await acceptTaskAsync({ taskId: made.task.id, customer: made.seller });
    const proposed = await withSettingsAsync(
      { 'ord.partialsupplyenabled': true, 'ord.partialsupplydecisionhours': 0 },
      () => proposePartialSupplyAsync({
        taskId: made.task.id,
        lines: [{ orderItemId: made.items[0].id, unavailableQuantity: 1 }],
        customer: made.seller,
      }),
    );
    assert.ok(proposed.decisionDueUtc, 'the decision is due at once in this test');

    const noDefault = await withSettingsAsync(
      { 'ord.partialsupplydefaultaction': undefined },
      () => runPartialSupplyTaskAsync({ storeId: 1 }),
    );
    assert.equal(noDefault.noDefaultConfigured, true, 'with no default the proposal waits');

    const run = await withSettingsAsync(
      { 'ord.partialsupplydefaultaction': 'accept' },
      () => runPartialSupplyTaskAsync({ storeId: 1 }),
    );
    assert.equal(run.ok, true, JSON.stringify(run).slice(0, 240));
    const mine = run.proposals.find((p) => Number(p.proposalId) === Number(proposed.proposal.id));
    assert.ok(mine, `the configured default is applied: ${JSON.stringify(run).slice(0, 240)}`);
    assert.equal(mine.applied, 'accept');
    const after = (await proposalsAsync({ orderId: made.order.id }))[0];
    assert.equal(after.status, PROPOSAL_STATE.Accepted);
  });

  test('AC-ORD-006-02-02', async () => {
    const m = mark();
    const made = await subOrderAsync(m, { items: 2 });
    await acceptTaskAsync({ taskId: made.task.id, customer: made.seller });
    const refused = await withSettingsAsync(
      { 'ord.partialsupplyenabled': false },
      () => proposePartialSupplyAsync({
        taskId: made.task.id,
        lines: [{ orderItemId: made.items[0].id, unavailableQuantity: 1 }],
        customer: made.seller,
      }),
    );
    assert.equal(refused.ok, false, 'partial supply is not offered');
    assert.equal(refused.setting, 'ord.partialsupplyenabled');
    assert.match(refused.alternative, /PRD-ORD-004/, 'so the seller fulfils everything or rejects');
    assert.equal(refused.nothingChanged, true);
  });
});

/* ======================================= PRD-ORD-008 and PRD-ORD-027 ================= */

describe('PRD-ORD-008 re-order and PRD-ORD-027 samples', () => {
  test('AC-ORD-008-01-01', async () => {
    const m = mark();
    const made = await subOrderAsync(m, { items: 2 });
    const buyer = await buyerAsync();
    const off = await withSettingsAsync(
      { 'ordersettings.isreorderallowed': false },
      () => reorderAsync({ orderNumber: made.order.orderNumber, customer: buyer }),
    );
    assert.equal(off.ok, false, 'a shop can switch re-ordering off');

    const again = await withSettingsAsync(
      { 'ordersettings.isreorderallowed': true },
      () => reorderAsync({ orderNumber: made.order.orderNumber, customer: buyer }),
    );
    assert.equal(again.ok, true, JSON.stringify(again).slice(0, 300));
    assert.ok(again.added.length >= 1, 'the items are added to the cart');
    assert.equal(again.currentPricesApply, true, 'at the prices and stock of today');
    assert.match(again.through, /ordinary add-to-cart path/);
    if (again.skipped.length > 0) {
      assert.equal(again.warning, 'ShoppingCart.ReorderWarning', 'and a skipped item shows the native warning');
    }
  });

  test('AC-ORD-008-01-02', async () => {
    const m = mark();
    // two sub-orders of one checkout: re-ordering one adds only its own items
    const first = await subOrderAsync(m, { items: 1 });
    const second = await repository('Order').insertAsync({
      ...first.order,
      id: undefined,
      orderNumber: `OC-${m}-B`,
      checkoutReference: first.order.checkoutReference,
    });
    const other = (await repository('Product').getAllAsync((p) => p.published === true))[1];
    await repository('OrderItem').insertAsync({
      orderId: second.id,
      productId: other.id,
      productName: other.name,
      quantity: 1,
      unitPrice: 50,
      subtotal: 50,
    });
    const buyer = await buyerAsync();
    const again = await withSettingsAsync(
      { 'ordersettings.isreorderallowed': true },
      () => reorderAsync({ orderNumber: first.order.orderNumber, customer: buyer }),
    );
    assert.equal(again.ok, true, JSON.stringify(again).slice(0, 240));
    assert.equal(again.itemsOfThisSubOrder, 1, 'only the items of that sub-order are considered');
    assert.equal(again.subOrderOnly, first.order.orderNumber);
    assert.ok(
      !again.added.some((a) => Number(a.productId) === Number(other.id)),
      'the other sub-order’s item is not added',
    );
  });

  test('AC-ORD-027-01-01', async () => {
    const m = mark();
    const sample = await repository('Product').insertAsync({
      name: `Tea sample ${m}`,
      sku: `SAMPLE-${m}`,
      published: true,
      price: 5,
      isSample: true,
      isShipEnabled: true,
    });
    const state = await sampleStateAsync({ productId: sample.id });
    assert.equal(state.ok, true);
    assert.equal(state.isSample, true, 'the product is flagged as a sample');
    assert.equal(state.price, 5, 'with its own price');
    assert.equal(state.orderedLikeAnyProduct, true, 'and it is ordered like any product');

    const ordinary = (await repository('Product').getAllAsync((p) => p.published === true && p.isSample !== true))[0];
    const notSample = await sampleStateAsync({ productId: ordinary.id });
    assert.equal(notSample.isSample, false);
  });

  test('AC-ORD-027-02-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const sample = await repository('Product').insertAsync({
      name: `Coffee sample ${m}`,
      sku: `SAMPLE-${m}`,
      published: true,
      price: 5,
      isSample: true,
      isShipEnabled: true,
    });
    const noLimit = await withSettingsAsync(
      { 'ord.samplelimitperperiod': undefined, 'ord.samplelimitperioddays': undefined },
      () => sampleLimitCheckAsync({ customer: buyer, productId: sample.id, quantity: 1 }),
    );
    assert.equal(noLimit.applies, false, 'with no limit configured nothing is refused');
    assert.deepEqual(noLimit.settings, ['ord.samplelimitperperiod', 'ord.samplelimitperioddays']);

    // two already ordered in the period
    const order = await repository('Order').insertAsync({
      orderNumber: `OS-${m}`,
      customerId: buyer.id,
      customerEmail: buyer.email,
      storeId: 1,
      stage: 'Paid',
      createdOnUtc: new Date().toISOString(),
      total: 10,
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: sample.id, productName: sample.name, quantity: 2, unitPrice: 5, subtotal: 10,
    });
    const refused = await withSettingsAsync(
      { 'ord.samplelimitperperiod': 2, 'ord.samplelimitperioddays': 30 },
      () => sampleLimitCheckAsync({ customer: buyer, productId: sample.id, quantity: 1 }),
    );
    assert.equal(refused.ok, false, 'a sample beyond the limit is refused');
    assert.equal(refused.messageKey, 'Ord.SampleLimitReached');
    assert.equal(refused.already, 2, 'counted across orders');
    assert.equal(refused.acrossOrders, true);

    // and the refusal happens through the cart check of the shopping-cart owner
    const check = providers('IC-CHK-01').find((p) => p.feature === 'PRD-ORD-027');
    assert.ok(check, 'the check is registered on IC-CHK-01');
    const answer = await withSettingsAsync(
      { 'ord.samplelimitperperiod': 2, 'ord.samplelimitperioddays': 30 },
      () => check.fn({ customer: buyer, productId: sample.id, quantity: 1 }),
    );
    assert.equal(answer.ok, false, 'so the cart refuses it');
    assert.equal(answer.messageKey, 'Ord.SampleLimitReached');
  });
});
