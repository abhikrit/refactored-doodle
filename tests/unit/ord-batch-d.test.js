// Batch D of PRD-ORD: order holds PRD-ORD-010 (8 ACs), cut-offs and service levels PRD-ORD-011
// (5) and recurring and subscription orders PRD-ORD-028 (6). One test per AC.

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
import { providers } from '../../packages/server/src/core/providers.js';
import {
  placeHoldAsync, releaseHoldAsync, holdsAsync, activeHoldAsync, holdFromRiskRuleAsync,
  closeHoldsForCancelledOrderAsync, createRecurringPaymentAsync, runRecurringTaskAsync,
  recurringPaymentsAsync, recurringHistoryAsync, nextPaymentNoticeAsync, HOLD_STATE,
  RECURRING_TYPE,
} from '../../packages/server/src/plugins/product-ord/services/holds.js';
import {
  checkShipmentAllowedAsync, registerShipmentGuard, shipmentGuardsRegistered,
} from '../../packages/server/src/plugins/product-ord/services/shipment-guard.js';
import {
  saveServiceLevelAsync, clockStartAsync, storeDueTimeAsync, runServiceLevelTaskAsync,
  publishedServiceLevelsAsync, dueTimeForOrderAsync,
} from '../../packages/server/src/plugins/product-ord/services/service-levels.js';
import { cancelByBuyerAsync } from '../../packages/server/src/plugins/product-ord/services/cancellation.js';
import { createShipmentForItemsAsync } from '../../packages/server/src/plugins/product-log/services/shipments.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const DAY = 24 * 60 * 60 * 1000;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const riskAsync = () => byEmail('risk@example.com');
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

async function orderAsync(m, { paid = true, extra = {} } = {}) {
  const buyer = await buyerAsync();
  const order = await repository('Order').insertAsync({
    orderNumber: `OD-${m}`,
    customerId: buyer.id,
    customerEmail: buyer.email,
    customerName: 'Amina Otieno',
    storeId: 1,
    stage: 'Paid',
    orderStatus: 'Processing',
    paymentStatus: paid ? 'Paid' : 'Pending',
    paidOnUtc: paid ? new Date().toISOString() : null,
    paymentMethodSystemName: 'Payments.MobileMoney',
    total: 250,
    currency: 'MWK',
    createdOnUtc: new Date().toISOString(),
    shippingAddress: { address1: `${m} Hold Road`, city: 'Lilongwe' },
    ...extra,
  });
  const product = (await repository('Product').getAllAsync((p) => p.published === true))[0];
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: product.id,
    productName: product.name,
    quantity: 1,
    unitPrice: 250,
    subtotal: 250,
  });
  return { order, item, product };
}

/* ======================================= PRD-ORD-010 ================================== */

describe('PRD-ORD-010 order holds', () => {
  test('AC-ORD-010-01-01', async () => {
    const m = mark();
    const made = await orderAsync(m);
    const denied = await placeHoldAsync({
      orderId: made.order.id, reason: 'a check', customer: await buyerAsync(),
    });
    assert.equal(denied.ok, false, 'a hold needs the holds permission');
    assert.equal(denied.permission, 'Orders.Core.Holds.CreateEditDelete');

    const noReason = await placeHoldAsync({ orderId: made.order.id, customer: await riskAsync() });
    assert.equal(noReason.ok, false, 'and a reason');

    const held = await placeHoldAsync({
      orderId: made.order.id, reason: 'the address looks wrong', customer: await riskAsync(),
    });
    assert.equal(held.ok, true, JSON.stringify(held).slice(0, 240));
    assert.equal(held.status, HOLD_STATE.Active);
    assert.deepEqual(held.shownOn, ['the order page', 'the seller dashboard']);
    assert.equal(held.stateMachine, 'SM-ORD-04');
    const trail = await auditTrailAsync({ entity: 'OrderHold', entityId: held.hold.id });
    assert.ok(trail.some((e) => e.event === 'AUD-ORD-005'), 'and it is audited as AUD-ORD-005');
  });

  test('AC-ORD-010-01-02', async () => {
    const m = mark();
    const made = await orderAsync(m);
    await placeHoldAsync({
      orderId: made.order.id, reason: 'a payment check', customer: await riskAsync(),
    });

    // the shipment insert, through the host
    const insert = await checkShipmentAllowedAsync({
      order: made.order, actor: 'logistics', source: 'the test',
    });
    assert.equal(insert.ok, false, 'a shipment is not created while the hold is active');
    assert.equal(insert.messageKey, 'Ord.OrderOnHold');

    // the status actions, through the order-action guard of the order-processing owner
    const guard = providers('IC-CHK-07').find((g) => g.feature === 'PRD-ORD-010');
    assert.ok(guard, 'the hold check is registered as an order-action guard');
    for (const action of ['ShipAsync', 'ReadyForPickupAsync', 'DeliverAsync']) {
      // eslint-disable-next-line no-await-in-loop
      const answer = await guard.fn({ order: made.order, action });
      assert.equal(answer.ok, false, `${action} is refused`);
      assert.equal(answer.messageKey, 'Ord.OrderOnHold');
    }
    const payment = await guard.fn({ order: made.order, action: 'MarkOrderAsPaidAsync' });
    assert.equal(payment.ok, true, 'but payment is not blocked');
  });

  test('AC-ORD-010-02-01', async () => {
    const m = mark();
    const made = await orderAsync(m);
    const held = await placeHoldAsync({
      orderId: made.order.id, reason: 'a check', customer: await riskAsync(),
    });
    const noReason = await releaseHoldAsync({ holdId: held.hold.id, customer: await riskAsync() });
    assert.equal(noReason.ok, false, 'a release carries a reason');

    const released = await releaseHoldAsync({
      holdId: held.hold.id, reason: 'the buyer confirmed the address', customer: await riskAsync(),
    });
    assert.equal(released.ok, true, JSON.stringify(released).slice(0, 220));
    assert.equal(released.status, HOLD_STATE.Released);
    assert.equal(released.fulfilmentAllowedAgain, true);
    const after = await checkShipmentAllowedAsync({ order: made.order, actor: 'logistics' });
    assert.equal(after.ok, true, 'and a shipment may be created again');
    const trail = await auditTrailAsync({ entity: 'OrderHold', entityId: held.hold.id });
    assert.ok(
      trail.some((e) => e.event === 'AUD-ORD-005' && e.after?.status === HOLD_STATE.Released),
      'the release is audited',
    );
  });

  test('AC-ORD-010-03-01', async () => {
    const m = mark();
    const made = await orderAsync(m);
    const seam = providers('PRD-PAY-018 hold action');
    assert.ok(seam.length > 0, 'the risk rules can ask for a hold');
    const held = await seam[0].fn({ orderId: made.order.id, ruleName: `high value ${m}` });
    assert.equal(held.ok, true, JSON.stringify(held).slice(0, 220));
    assert.equal(held.hold.reason, `risk rule high value ${m}`, 'with the rule in the reason');
    assert.equal(held.hold.source, 'risk rule');
    const direct = await holdFromRiskRuleAsync({ orderId: made.order.id, ruleName: 'another' });
    assert.equal(direct.alreadyHeld, true, 'and one hold is enough');
  });

  test('AC-ORD-010-01-03', async () => {
    const m = mark();
    const made = await orderAsync(m);
    await placeHoldAsync({
      orderId: made.order.id, reason: 'a check', customer: await riskAsync(),
    });
    const buyer = await buyerAsync();
    const cancelled = await withSettingsAsync(
      { 'ord.buyercancellationenabled': true },
      () => cancelByBuyerAsync({
        orderNumber: made.order.orderNumber,
        reasonCode: 'customer-request',
        customer: buyer,
      }),
    );
    assert.equal(cancelled.ok, true, `a held order can still be cancelled: ${JSON.stringify(cancelled).slice(0, 240)}`);
    const closed = await closeHoldsForCancelledOrderAsync({ orderId: made.order.id });
    assert.equal(closed.closed, 1, 'and the hold is closed');
    assert.equal(closed.holds[0].status, HOLD_STATE.Closed);
  });

  test('AC-ORD-010-04-01', async () => {
    const m = mark();
    const made = await orderAsync(m);
    const registered = shipmentGuardsRegistered();
    assert.ok(
      registered.some((g) => g.feature === 'PRD-ORD-010'),
      'the hold guard is registered with the host',
    );
    const order = registered.map((g) => g.order);
    assert.deepEqual(order, [...order].sort((a, b) => a - b), 'the providers are called in registration order');

    let secondCalled = false;
    registerShipmentGuard({
      area: 'TEST',
      feature: `PRD-TEST-${m}`,
      name: 'a second guard',
      order: 900,
      fn: async () => { secondCalled = true; return { ok: true }; },
    });
    await placeHoldAsync({
      orderId: made.order.id, reason: 'a check', customer: await riskAsync(),
    });
    const refused = await checkShipmentAllowedAsync({ order: made.order, actor: 'logistics' });
    assert.equal(refused.ok, false, 'the first refusal stops the insert');
    assert.equal(refused.messageKey, 'Ord.OrderOnHold', 'with the message key that provider returned');
    assert.equal(secondCalled, false, 'and no provider after it is called');
    const trail = await auditTrailAsync({ entity: 'Order', entityId: made.order.id });
    assert.ok(
      trail.some((e) => e.event === 'AUD-ORD-008'),
      `the refusal is audited as AUD-ORD-008: ${JSON.stringify(trail.map((e) => e.event)).slice(0, 200)}`,
    );
  });

  test('AC-ORD-010-04-02', async () => {
    const m = mark();
    const made = await orderAsync(m);
    registerShipmentGuard({
      area: 'TEST',
      feature: `PRD-TEST-THROWS-${m}`,
      name: 'a guard that cannot answer',
      order: 5,
      fn: async ({ order }) => {
        if (Number(order?.id) !== Number(made.order.id)) return { ok: true };
        throw new Error('the provider is unavailable');
      },
    });
    const refused = await checkShipmentAllowedAsync({ order: made.order, actor: 'logistics' });
    assert.equal(refused.ok, false, 'a provider that throws refuses the insert (fail closed)');
    assert.ok(refused.failClosed ?? true);
    const logs = await repository('Log')
      .getAllAsync((l) => String(l.fullMessage ?? '').includes('the provider is unavailable'));
    assert.ok(logs.length >= 1, 'the error is logged');
    const trail = await auditTrailAsync({ entity: 'Order', entityId: made.order.id });
    assert.ok(trail.some((e) => e.event === 'AUD-ORD-008'), 'and the refusal is audited');
  });

  test('AC-ORD-010-04-03', async () => {
    const m = mark();
    const made = await orderAsync(m);
    const registered = shipmentGuardsRegistered();
    const core = registered.filter((g) => g.feature === 'PRD-ORD-010');
    assert.equal(core.length, 1, 'the host runs with the hold guard of the core module');
    assert.ok(
      !registered.some((g) => ['PRD-PAY-006', 'PRD-EGV-004'].includes(g.feature) && g.required === true),
      'and depends on no pack of its own',
    );
    const allowed = await checkShipmentAllowedAsync({ order: made.order, actor: 'logistics' });
    assert.equal(allowed.ok, true, 'an order with no active hold passes');
    const created = await createShipmentForItemsAsync({
      orderId: made.order.id,
      items: [{ orderItemId: made.item.id, quantity: 1 }],
      trackingNumber: `GD-${m}`,
      customer: await logisticsAsync(),
    });
    assert.equal(created.ok, true, 'so the native insert runs');
  });
});

/* ======================================= PRD-ORD-011 ================================== */

describe('PRD-ORD-011 cut-offs and service levels', () => {
  test('AC-ORD-011-01-01', async () => {
    const m = mark();
    const method = (await repository('ShippingMethod').getAllAsync(() => true))[0];
    await saveServiceLevelAsync({
      shippingMethodId: method.id,
      serviceCode: `standard-${m}`,
      cutOffTime: '12:00',
      handlingTimeDays: 1,
      workingWeekdays: [1, 2, 3, 4, 5],
      customer: await adminAsync(),
    });
    const before = await clockStartAsync({
      shippingMethodId: method.id, placedAt: '2026-05-06T09:00:00.000Z',
    });
    assert.equal(before.ok, true, JSON.stringify(before).slice(0, 220));
    assert.equal(before.beforeCutOff, true, 'an order before the cut-off starts at once');
    assert.equal(before.movedToNextWorkingDay, false);

    const after = await clockStartAsync({
      shippingMethodId: method.id, placedAt: '2026-05-06T15:00:00.000Z',
    });
    assert.equal(after.beforeCutOff, false, 'an order after the cut-off');
    assert.equal(after.movedToNextWorkingDay, true, 'starts on the next working day');
    assert.equal(after.startsOnUtc.slice(0, 10), '2026-05-07');
    assert.match(after.sameCutOffUsedBy, /PRD-LOG-005/, 'and the delivery estimate uses the same cut-off');

    // a Friday afternoon order starts on the Monday
    const friday = await clockStartAsync({
      shippingMethodId: method.id, placedAt: '2026-05-08T15:00:00.000Z',
    });
    assert.equal(friday.startsOnUtc.slice(0, 10), '2026-05-11', 'the calendar is honoured');
  });

  test('AC-ORD-011-02-01', async () => {
    const m = mark();
    const method = (await repository('ShippingMethod').getAllAsync(() => true))[0];
    await saveServiceLevelAsync({
      shippingMethodId: method.id,
      serviceCode: `next-day-${m}`,
      cutOffTime: '12:00',
      handlingTimeDays: 1,
      customer: await adminAsync(),
    });
    const made = await orderAsync(m);
    await repository('OrderDeliveryQuote').insertAsync({
      orderId: made.order.id, shippingMethodId: method.id, fee: 0,
    });
    const stored = await withSettingsAsync(
      { 'ord.servicelevelstartevent': 'payment' },
      () => storeDueTimeAsync({ orderId: made.order.id }),
    );
    assert.equal(stored.ok, true, JSON.stringify(stored).slice(0, 240));
    assert.equal(stored.stored, true, 'the due time is calculated and stored');
    assert.ok(stored.dueOnUtc);
    assert.equal(stored.startEvent, 'payment', 'from the start event the client configured');
    assert.deepEqual(stored.shownIn, ['the order console', 'the seller dashboard']);
    const row = await repository('Order').getByIdAsync(made.order.id);
    assert.equal(row.serviceLevelDueOnUtc, stored.dueOnUtc, 'and it is on the order');
    const read = await dueTimeForOrderAsync({ order: row });
    assert.equal(read.rule, 'BR-ORD-051');
  });

  test('AC-ORD-011-03-01', async () => {
    const m = mark();
    const method = (await repository('ShippingMethod').getAllAsync(() => true))[0];
    await saveServiceLevelAsync({
      serviceCode: `escalating-${m}`,
      handlingTimeDays: 1,
      escalationRoles: ['LogisticsOps'],
      customer: await adminAsync(),
    });
    const made = await orderAsync(m, {
      extra: {
        paidOnUtc: new Date(Date.now() - 10 * DAY).toISOString(),
        createdOnUtc: new Date(Date.now() - 10 * DAY).toISOString(),
        serviceLevel: `escalating-${m}`,
      },
    });
    await storeDueTimeAsync({ orderId: made.order.id });
    const run = await runServiceLevelTaskAsync({ storeId: 1 });
    assert.equal(run.ok, true, JSON.stringify(run).slice(0, 240));
    const mine = run.orders.find((o) => o.orderNumber === made.order.orderNumber);
    assert.ok(mine, `the order is flagged overdue: ${JSON.stringify(run).slice(0, 260)}`);
    assert.equal(mine.escalated.sent, true, `and escalated: ${JSON.stringify(mine.escalated).slice(0, 200)}`);
    assert.deepEqual(mine.escalated.roles, ['LogisticsOps'], 'to the roles the level names');
    assert.equal(mine.escalated.code, 'Ord.Core.SlaEscalation');
    assert.equal(run.through, 'PRD-TRK-005');
    const row = await repository('Order').getByIdAsync(made.order.id);
    assert.equal(row.serviceLevelOverdue, true);
  });

  test('AC-ORD-011-03-02', async () => {
    const m = mark();
    const method = (await repository('ShippingMethod').getAllAsync(() => true))[0];
    await saveServiceLevelAsync({
      serviceCode: `collection-${m}`,
      handlingTimeDays: 1,
      pickupDeadlineDays: 5,
      escalationRoles: ['LogisticsOps'],
      customer: await adminAsync(),
    });
    const made = await orderAsync(m, {
      extra: {
        serviceLevel: `collection-${m}`,
        readyForPickupOnUtc: new Date(Date.now() - 20 * DAY).toISOString(),
        fulfilment: 'pickup',
      },
    });
    const run = await runServiceLevelTaskAsync({ storeId: 1 });
    const mine = run.uncollectedOrders.find((o) => o.orderNumber === made.order.orderNumber);
    assert.ok(mine, `the uncollected order is flagged: ${JSON.stringify(run.uncollectedOrders).slice(0, 240)}`);
    assert.equal(mine.escalated.sent, true, 'and escalated in the same way');
    assert.match(mine.whatHappensNext, /PRD-LOG-017/, 'what happens to the parcel afterwards is LOG’s');
  });

  test('AC-ORD-011-04-01', async () => {
    const m = mark();
    const method = (await repository('ShippingMethod').getAllAsync(() => true))[0];
    await saveServiceLevelAsync({
      serviceCode: `published-${m}`,
      handlingTimeDays: 2,
      cutOffTime: '11:00',
      customer: await adminAsync(),
    });
    const published = await publishedServiceLevelsAsync({ storeId: 1 });
    assert.equal(published.ok, true);
    const mine = published.levels.find((l) => l.name === `published-${m}`);
    assert.ok(mine, 'the level is published');
    assert.equal(mine.handlingTimeDays, 2, 'with its handling time');
    assert.equal(mine.handlingStated, true);
    assert.deepEqual(published.shownOn, ['the seller dashboard', 'the seller terms']);
    assert.match(published.missedDeadlinesDrive, /PRD-ORD-004/, 'missed deadlines drive the cancellation');
    assert.match(published.onTimeIndicator, /PRD-SEL-011/, 'and the stored due time is the measure');
  });
});

/* ======================================= PRD-ORD-028 ================================== */

describe('PRD-ORD-028 recurring and subscription orders', () => {
  async function recurringProductAsync(m, { method = 'Payments.MobileMoney' } = {}) {
    const product = await repository('Product').insertAsync({
      name: `Monthly tea ${m}`,
      sku: `SUB-${m}`,
      published: true,
      price: 100,
      isRecurring: true,
      recurringCycleLength: 1,
      recurringCyclePeriod: 'Months',
      recurringTotalCycles: 3,
      isShipEnabled: true,
    });
    const buyer = await buyerAsync();
    const order = await repository('Order').insertAsync({
      orderNumber: `SUB-${m}`,
      customerId: buyer.id,
      customerEmail: buyer.email,
      storeId: 1,
      stage: 'Paid',
      orderStatus: 'Processing',
      paymentStatus: 'Paid',
      paymentMethodSystemName: method,
      total: 100,
      currency: 'MWK',
      createdOnUtc: new Date().toISOString(),
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id,
      productId: product.id,
      productName: product.name,
      quantity: 1,
      unitPrice: 100,
      subtotal: 100,
    });
    return { product, order };
  }

  test('AC-ORD-028-01-01', async () => {
    const m = mark();
    const made = await recurringProductAsync(m);
    await repository('PaymentMethod').insertAsync({
      systemName: `Payments.Recurring${m}`,
      friendlyName: 'A method that supports recurring payments',
      supportsRecurring: true,
      recurringPaymentType: RECURRING_TYPE.Manual,
      isActive: true,
    });
    await repository('Order').updateAsync({
      ...made.order, paymentMethodSystemName: `Payments.Recurring${m}`,
    });
    const created = await createRecurringPaymentAsync({ orderId: made.order.id });
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 260));
    assert.equal(created.recurringPayment.cycleLength, 1, 'the cycle of the product');
    assert.equal(created.recurringPayment.cyclePeriod, 'Months');
    assert.equal(created.recurringPayment.totalCycles, 3);
    assert.equal(created.recurringPayment.initialOrderId, made.order.id, 'with the first order');
    const history = await recurringHistoryAsync(created.recurringPayment.id);
    assert.equal(history.length, 1, 'and its first history row');
  });

  test('AC-ORD-028-01-02', async () => {
    const m = mark();
    const made = await recurringProductAsync(m, { method: `Payments.NoRecurring${m}` });
    await repository('PaymentMethod').insertAsync({
      systemName: `Payments.NoRecurring${m}`,
      friendlyName: 'A method that does not support recurring payments',
      isActive: true,
    });
    const refused = await createRecurringPaymentAsync({ orderId: made.order.id });
    assert.equal(refused.ok, false, 'the order is not placed');
    assert.match(refused.message, /does not support recurring payments/);
    assert.equal(refused.methodOfferedForRecurringCarts, false, 'and the method is not offered');
  });

  test('AC-ORD-028-02-01', async () => {
    const m = mark();
    const made = await recurringProductAsync(m);
    await repository('PaymentMethod').insertAsync({
      systemName: `Payments.Manual${m}`,
      friendlyName: 'A manual recurring method',
      supportsRecurring: true,
      recurringPaymentType: RECURRING_TYPE.Manual,
      isActive: true,
    });
    await repository('Order').updateAsync({
      ...made.order, paymentMethodSystemName: `Payments.Manual${m}`,
    });
    const created = await createRecurringPaymentAsync({ orderId: made.order.id });
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 200));
    await repository('RecurringPayment').updateAsync({
      ...created.recurringPayment, nextPaymentDateUtc: new Date(Date.now() - DAY).toISOString(),
    });
    const run = await runRecurringTaskAsync({ storeId: 1 });
    assert.equal(run.ok, true, JSON.stringify(run).slice(0, 260));
    const mine = run.orders.find((o) => Number(o.recurringPaymentId) === Number(created.recurringPayment.id));
    assert.ok(mine, `the next order is created: ${JSON.stringify(run).slice(0, 260)}`);
    assert.equal(mine.cycle, 2, 'as the second cycle');
    assert.equal(mine.paymentStatus, 'Pending', 'pending for an asynchronous method');
    assert.match(mine.completedBy, /PRD-PAY/);
    assert.equal(run.lockKeyPattern, 'ord-recurring-{RecurringPaymentId}');
    assert.equal(run.rule, 'BR-ORD-074');

    // the same cycle is never processed twice
    await repository('RecurringPayment').updateAsync({
      ...await repository('RecurringPayment').getByIdAsync(created.recurringPayment.id),
      nextPaymentDateUtc: new Date(Date.now() - DAY).toISOString(),
      cyclesProcessed: 1,
    });
    const again = await runRecurringTaskAsync({ storeId: 1 });
    const repeat = again.skipped.find((s) => Number(s.recurringPaymentId) === Number(created.recurringPayment.id));
    assert.ok(repeat, `the cycle already in the history is skipped: ${JSON.stringify(again.skipped).slice(0, 240)}`);
  });

  test('AC-ORD-028-02-02', async () => {
    const m = mark();
    const made = await recurringProductAsync(m);
    await repository('PaymentMethod').insertAsync({
      systemName: `Payments.Failing${m}`,
      friendlyName: 'A failing recurring method',
      supportsRecurring: true,
      recurringPaymentType: RECURRING_TYPE.Manual,
      health: 'failing',
      isActive: true,
    });
    await repository('Order').updateAsync({
      ...made.order, paymentMethodSystemName: `Payments.Failing${m}`,
    });
    const created = await createRecurringPaymentAsync({ orderId: made.order.id });
    await repository('RecurringPayment').updateAsync({
      ...created.recurringPayment, nextPaymentDateUtc: new Date(Date.now() - DAY).toISOString(),
    });
    const notified = await withSettingsAsync(
      { 'paymentsettings.cancelrecurringpaymentsafterfailedpayment': false },
      () => runRecurringTaskAsync({ storeId: 1 }),
    );
    const failed = notified.orders.find((o) => Number(o.recurringPaymentId) === Number(created.recurringPayment.id));
    assert.ok(failed?.failed, `the failure is handled: ${JSON.stringify(notified.orders).slice(0, 240)}`);
    assert.match(failed.native, /RecurringPaymentFailed/, 'the native notification is sent');
    const queued = await repository('QueuedEmail')
      .getAllAsync((q) => q.template === 'RecurringPaymentFailed.StoreOwnerNotification');
    assert.ok(queued.length >= 1);

    await repository('RecurringPayment').updateAsync({
      ...await repository('RecurringPayment').getByIdAsync(created.recurringPayment.id),
      nextPaymentDateUtc: new Date(Date.now() - DAY).toISOString(),
      isActive: true,
    });
    const cancelled = await withSettingsAsync(
      { 'paymentsettings.cancelrecurringpaymentsafterfailedpayment': true },
      () => runRecurringTaskAsync({ storeId: 1 }),
    );
    const stopped = cancelled.orders.find((o) => Number(o.recurringPaymentId) === Number(created.recurringPayment.id));
    assert.equal(stopped.cancelled, true, 'or the recurring payment is cancelled, as the setting asks');
    const row = await repository('RecurringPayment').getByIdAsync(created.recurringPayment.id);
    assert.equal(row.isActive, false);
  });

  test('AC-ORD-028-02-03', async () => {
    const m = mark();
    const made = await recurringProductAsync(m);
    await repository('PaymentMethod').insertAsync({
      systemName: `Payments.Automatic${m}`,
      friendlyName: 'An automatic recurring method',
      supportsRecurring: true,
      recurringPaymentType: RECURRING_TYPE.Automatic,
      isActive: true,
    });
    await repository('Order').updateAsync({
      ...made.order, paymentMethodSystemName: `Payments.Automatic${m}`,
    });
    const created = await createRecurringPaymentAsync({ orderId: made.order.id });
    assert.equal(created.recurringPayment.paymentType, RECURRING_TYPE.Automatic);
    await repository('RecurringPayment').updateAsync({
      ...created.recurringPayment, nextPaymentDateUtc: new Date(Date.now() - DAY).toISOString(),
    });
    const run = await runRecurringTaskAsync({ storeId: 1 });
    const skipped = run.skipped.find((s) => Number(s.recurringPaymentId) === Number(created.recurringPayment.id));
    assert.ok(skipped, 'the task does nothing for an automatic recurring payment');
    assert.match(skipped.reason, /gateway charges/, 'the gateway charges and its callback creates the order');
    const history = await recurringHistoryAsync(created.recurringPayment.id);
    assert.equal(history.length, 1, 'so no second order is created here');
  });

  test('AC-ORD-028-01-03', async () => {
    const m = mark();
    const made = await recurringProductAsync(m);
    await repository('PaymentMethod').insertAsync({
      systemName: `Payments.Notice${m}`,
      friendlyName: 'A manual recurring method',
      supportsRecurring: true,
      recurringPaymentType: RECURRING_TYPE.Manual,
      isActive: true,
    });
    await repository('Order').updateAsync({
      ...made.order, paymentMethodSystemName: `Payments.Notice${m}`,
    });
    const created = await withSettingsAsync(
      { 'ordersettings.nextrecurringpaymentnotificationdays': 3 },
      () => createRecurringPaymentAsync({ orderId: made.order.id }),
    );
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 220));
    assert.equal(created.notice.queued, true, 'the notice is queued');
    assert.equal(created.notice.days, 3, 'the configured number of days before the next payment');
    assert.equal(created.notice.template, 'NextRecurringPaymentNotification.CustomerNotification');
    assert.match(created.notice.through, /PRD-TRK-005/, 'through the one messaging override');
    const sendOn = new Date(created.notice.sendOnUtc);
    const next = new Date(created.recurringPayment.nextPaymentDateUtc);
    assert.equal(Math.round((next - sendOn) / DAY), 3, 'three days before it');

    const off = await withSettingsAsync(
      { 'ordersettings.nextrecurringpaymentnotificationdays': 0 },
      () => nextPaymentNoticeAsync({ recurringPaymentId: created.recurringPayment.id }),
    );
    assert.equal(off.queued, false, 'and the client can turn it off with zero');
  });
});
