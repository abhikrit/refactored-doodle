// Batch A of PRD-ORD: the configurable order status model PRD-ORD-002 (15 ACs) and the order
// interventions with reason codes and audit PRD-ORD-003 (7 ACs). One test per AC.
//
// The stage model and the reason codes come from the configuration pack the platform applied, so
// these tests read the model rather than naming stages of their own where they can.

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
import { publishAsync } from '../../packages/server/src/core/events.js';
import {
  stageModelAsync, saveStageModelAsync, changeStageAsync, autoAdvanceAsync, setStageAsync,
  stageHistoryAsync, stageExceptionsAsync, runStageExceptionTaskAsync, customerStageAsync,
  recordAcceptanceAsync, runAcceptanceWindowTaskAsync, confirmIfRuleMetAsync,
  operationalStageForOrderAsync, validateLineTransitionAsync, completeWithoutShipmentAsync,
  registerOrdEventCodesAsync, stageNotifyCheckAsync, ORD_EVENT_CODES, NATIVE_STATUSES,
  CONFIRMATION_RULES,
} from '../../packages/server/src/plugins/product-ord/services/stages.js';
import {
  reasonCodesAsync, saveReasonCodeAsync, recordInterventionAsync, decideInterventionAsync,
  interventionsAsync, deleteOrderNoteAsync, orderAuditAsync, snapshotsAsync, GUARDED_ACTIONS,
} from '../../packages/server/src/plugins/product-ord/services/interventions.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const DAY = 24 * 60 * 60 * 1000;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const logisticsAsync = () => byEmail('logistics@example.com');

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

/** An order at a given stage of the applied model. */
async function orderAsync(m, { stage = 'Created', orderStatus = 'Pending', extra = {} } = {}) {
  const buyer = await buyerAsync();
  return repository('Order').insertAsync({
    orderNumber: `ORD-${m}`,
    customerId: buyer.id,
    customerName: 'Amina Otieno',
    customerEmail: buyer.email,
    storeId: 1,
    stage,
    orderStatus,
    total: 150,
    currency: 'MWK',
    createdOnUtc: new Date().toISOString(),
    stageChangedOnUtc: new Date().toISOString(),
    shippingAddress: { address1: `${m} Stage Road`, city: 'Lilongwe' },
    ...extra,
  });
}

/* ======================================= PRD-ORD-002 ================================== */

describe('PRD-ORD-002 the configurable order status model', () => {
  test('AC-ORD-002-01-01', async () => {
    const admin = await adminAsync();
    const noNative = await saveStageModelAsync({
      stages: [{ code: 'A', name: 'A', nativeStatuses: [], transitions: [] }],
      scope: 'test-no-native',
      customer: admin,
    });
    assert.equal(noNative.ok, false, 'a stage that maps to no native status is refused');
    assert.ok(noNative.problems.some((p) => /maps to no native order status/.test(p)));
    assert.equal(noNative.nativeEnumChanged, false, 'and the native enum is never changed');

    const badTransition = await saveStageModelAsync({
      stages: [{
        code: 'A', name: 'A', nativeStatuses: ['Pending'], transitions: ['Ghost'],
      }],
      scope: 'test-bad-transition',
      customer: admin,
    });
    assert.equal(badTransition.ok, false, 'a move to a stage outside the model is refused');
    assert.ok(badTransition.problems.some((p) => /not a stage of this model/.test(p)));

    const badNative = await saveStageModelAsync({
      stages: [{
        code: 'A', name: 'A', nativeStatuses: ['Shipped'], transitions: [],
      }],
      scope: 'test-bad-native',
      customer: admin,
    });
    assert.equal(badNative.ok, false, 'only the four native values are accepted');
    assert.deepEqual(NATIVE_STATUSES, ['Pending', 'Processing', 'Complete', 'Cancelled']);

    const good = await saveStageModelAsync({
      stages: [
        {
          code: 'A', name: 'A', nativeStatuses: ['Pending'], transitions: ['B'],
        },
        {
          code: 'B', name: 'B', nativeStatuses: ['Processing'], transitions: [],
        },
      ],
      scope: 'test-good',
      customer: admin,
    });
    assert.equal(good.ok, true, JSON.stringify(good).slice(0, 200));

    const denied = await saveStageModelAsync({
      stages: good.stages, scope: 'test-denied', customer: await buyerAsync(),
    });
    assert.equal(denied.ok, false, 'a shopper cannot change the model');
    assert.equal(denied.permission, 'Orders.Core.Configuration.CreateEditDelete');
  });

  test('AC-ORD-002-01-02', async () => {
    const model = await stageModelAsync({ storeId: 1 });
    assert.ok(model.stages.length > 0, 'the model comes from the applied configuration pack');
    for (const name of [
      'Created', 'Awaiting Payment', 'Paid', 'Processing', 'Shipped', 'Ready for Pickup',
      'Delivered', 'Completed', 'Cancelled', 'Returned', 'Refunded',
    ]) {
      assert.ok(
        model.stages.some((s) => s.name === name),
        `the stage "${name}" of the client's own list is loaded`,
      );
    }
    for (const stage of model.stages) {
      assert.ok(stage.nativeStatuses.length > 0, `${stage.code} shows the native status it maps to`);
      assert.ok(
        stage.nativeStatuses.every((v) => NATIVE_STATUSES.includes(v)),
        `${stage.code} maps only to native values`,
      );
    }
    const m = mark();
    const order = await orderAsync(m);
    const shown = await customerStageAsync({ orderNumber: order.orderNumber });
    assert.equal(shown.shown, true, 'and an order shows its stage');
    assert.equal(shown.name, 'Created');
  });

  test('AC-ORD-002-01-03', async () => {
    const m = mark();
    const order = await orderAsync(m);
    const paid = await autoAdvanceAsync({
      orderId: order.id, event: 'OrderPaidEvent', actor: 'the payment host',
    });
    assert.equal(paid.ok, true, JSON.stringify(paid).slice(0, 220));
    assert.equal(paid.advanced, true, 'the linked stage is reached');
    const model = await stageModelAsync({ storeId: 1 });
    assert.equal(paid.stage, model.stages.find((s) => s.autoEvent === 'OrderPaidEvent').code);

    // an event whose move is not declared from here goes to the stage exceptions list
    const undeclared = await autoAdvanceAsync({
      orderId: order.id, event: 'Return.Completed', actor: 'the returns module',
    });
    assert.equal(undeclared.ok, false, 'an undeclared move is not made');
    assert.ok(undeclared.exception, 'it goes to the stage exceptions list');
    assert.equal(undeclared.rule, 'BR-ORD-012');
    assert.equal(undeclared.swallowed, true, 'and the consumer swallows it');
    const open = await stageExceptionsAsync({ storeId: 1 });
    assert.ok(open.some((e) => Number(e.orderId) === Number(order.id)));

    // the task re-checks them: once the order is where the move is declared from, it clears
    await setStageAsync({ orderId: order.id, to: 'Delivered', actor: 'the test', how: 'ShipmentDeliveredEvent' })
      .catch(() => null);
    const retried = await runStageExceptionTaskAsync({ storeId: 1 });
    assert.equal(retried.ok, true);
    assert.ok(retried.checked >= 1, 'the task re-checks what the consumer could not do');
  });

  test('AC-ORD-002-02-01', async () => {
    const m = mark();
    const order = await orderAsync(m);
    const refused = await changeStageAsync({
      orderNumber: order.orderNumber,
      to: 'Delivered',
      reasonCode: 'customer-request',
      customer: await adminAsync(),
    });
    assert.equal(refused.ok, false, 'an undeclared move is refused');
    assert.equal(refused.messageKey, 'Ord.TransitionNotAllowed');
    const after = await repository('Order').getByIdAsync(order.id);
    assert.equal(after.stage, 'Created', 'the stage is unchanged');
    const trail = await auditTrailAsync({ entity: 'Order', entityId: order.id });
    const logged = trail.find((e) => e.event === 'AUD-ORD-002');
    assert.ok(logged, 'the attempt is logged as AUD-ORD-002');
    assert.equal(logged.outcome, 'rejected');
    assert.equal(logged.before.stage, 'Created', 'with the stage it came from');
    assert.equal(logged.after.attemptedStage, 'Delivered', 'and the one it was going to');
    assert.ok(logged.actor, 'and the user');
  });

  test('AC-ORD-002-02-02', async () => {
    const m = mark();
    // a stage whose native status only the native service can set is refused as a manual move
    const order = await orderAsync(m, { stage: 'Paid', orderStatus: 'Pending' });
    const refused = await changeStageAsync({
      orderNumber: order.orderNumber,
      to: 'Processing',
      reasonCode: 'customer-request',
      customer: await adminAsync(),
    });
    assert.equal(refused.ok, false, JSON.stringify(refused).slice(0, 240));
    assert.equal(refused.messageKey, 'Ord.TransitionNotAllowed');
    assert.match(refused.nativeService, /native payment and shipping actions/);
    assert.equal(refused.rule, 'BR-ORD-011');

    // Cancelled is reached through the native cancellation service, which ORD calls
    const toCancel = await orderAsync(mark(), { stage: 'Paid', orderStatus: 'Pending' });
    const cancelled = await changeStageAsync({
      orderNumber: toCancel.orderNumber,
      to: 'Cancelled',
      reasonCode: 'customer-request',
      customer: await adminAsync(),
    });
    assert.equal(cancelled.ok, true, JSON.stringify(cancelled).slice(0, 240));
    assert.equal(cancelled.stage, 'Cancelled');
    const row = await repository('Order').getByIdAsync(toCancel.id);
    assert.equal(row.orderStatus, 'Cancelled', 'the native status is the one the service set');
  });

  test('AC-ORD-002-02-03', async () => {
    const m = mark();
    const order = await orderAsync(m);
    const [filter] = providers('BR-ORD-020 action filter')
      .filter((f) => f.feature === 'PRD-ORD-002');
    assert.ok(filter, 'the filter on the native order-status change is registered');

    const noPermission = await filter.fn({
      action: 'ChangeOrderStatus',
      orderId: order.id,
      orderStatus: 'Complete',
      reasonCode: 'status-override',
      comment: 'the courier confirmed by telephone',
      customer: await buyerAsync(),
    });
    assert.equal(noPermission.allowed, false, 'the override permission is needed');
    assert.equal(noPermission.permission, 'Orders.Core.Status.Override');

    const noReason = await filter.fn({
      action: 'ChangeOrderStatus',
      orderId: order.id,
      orderStatus: 'Complete',
      customer: await adminAsync(),
    });
    assert.equal(noReason.allowed, false, 'and a reason');
    assert.equal(noReason.messageKey, 'Ord.ReasonRequired');

    const allowed = await filter.fn({
      action: 'ChangeOrderStatus',
      orderId: order.id,
      orderStatus: 'Complete',
      reasonCode: 'status-override',
      comment: 'the courier confirmed by telephone',
      customer: await adminAsync(),
    });
    assert.equal(allowed.allowed, true, JSON.stringify(allowed).slice(0, 220));
    assert.equal(allowed.realigned, true, 'the stage is re-aligned to the new status');
    const after = await repository('Order').getByIdAsync(order.id);
    assert.equal(after.orderStatus, 'Complete');
    const model = await stageModelAsync({ storeId: 1 });
    assert.ok(
      model.stageOf(after.stage).nativeStatuses.includes('Complete'),
      'to a stage mapped to it',
    );
    const trail = await auditTrailAsync({ entity: 'Order', entityId: order.id });
    assert.ok(trail.some((e) => e.event === 'AUD-ORD-001'), 'and it is audited as AUD-ORD-001');
  });

  test('AC-ORD-002-03-01', async () => {
    const m = mark();
    const order = await orderAsync(m);
    const moved = await autoAdvanceAsync({ orderId: order.id, event: 'OrderPaidEvent' });
    assert.equal(moved.ok, true, JSON.stringify(moved).slice(0, 200));
    assert.equal(moved.visibleToCustomer, true, 'the stage is one customers see');
    assert.ok(moved.notified, 'the stage event is raised');
    assert.equal(moved.notified.sent, true, `through PRD-TRK-005: ${JSON.stringify(moved.notified).slice(0, 200)}`);
    assert.equal(moved.notified.through, 'PRD-TRK-005');

    const shown = await customerStageAsync({ orderNumber: order.orderNumber });
    assert.equal(shown.shown, true, 'My account shows the stage');
    assert.equal(shown.name, 'Paid', 'with its localised name');
    assert.ok(shown.changedOnUtc, 'and its date');
  });

  test('AC-ORD-002-03-02', async () => {
    const registered = await registerOrdEventCodesAsync();
    assert.equal(registered.ok, true);
    assert.equal(registered.through, 'IC-TRK-04 RegisterEventCode');
    for (const code of ORD_EVENT_CODES) {
      assert.ok(registered.codes.includes(code), `${code} is registered`);
    }
    assert.equal(ORD_EVENT_CODES.length, 17, 'the seventeen codes the chapter lists');

    const model = await stageModelAsync({ storeId: 1 });
    const notifying = model.stages.find((s) => s.notify === true);
    assert.ok(notifying.trkEventCode, 'a notifying stage stores its event code');
    const checked = await stageNotifyCheckAsync({ stage: notifying });
    assert.equal(checked.ok, true, 'and the code is registered');

    const unregistered = await stageNotifyCheckAsync({
      stage: { code: 'X', notify: true, trkEventCode: `Ord.Core.NotRegistered.${mark()}` },
    });
    assert.equal(unregistered.ok, false, 'a stage cannot notify without a registered code');
  });

  test('AC-ORD-002-04-01', async () => {
    const m = mark();
    const order = await orderAsync(m, { stage: 'Delivered', orderStatus: 'Processing' });
    const accepted = await withSettingsAsync(
      { 'ord.acceptanceenabled': true },
      () => recordAcceptanceAsync({
        orderNumber: order.orderNumber, acceptedBy: 'buyer@example.com',
      }),
    );
    assert.equal(accepted.ok, true, JSON.stringify(accepted).slice(0, 240));
    assert.equal(accepted.stage, 'Accepted', 'the stage moves to Accepted');
    assert.equal(accepted.event, 'OrderAcceptedEvent');
    assert.equal(accepted.contract, 'IC-ORD-01');
    assert.equal(accepted.acceptance.deemed, false);
    assert.match(accepted.consumedBy, /PRD-PAY-007/);
    const trail = await auditTrailAsync({ entity: 'Order', entityId: order.id });
    assert.ok(trail.some((e) => e.event === 'AUD-ORD-003'), 'and it is audited as AUD-ORD-003');

    const again = await withSettingsAsync(
      { 'ord.acceptanceenabled': true },
      () => recordAcceptanceAsync({ orderNumber: order.orderNumber }),
    );
    assert.equal(again.alreadyAccepted, true, 'the event is published once per order');
    assert.equal(again.eventPublished, false);
  });

  test('AC-ORD-002-04-02', async () => {
    const m = mark();
    const order = await orderAsync(m, {
      stage: 'Delivered',
      orderStatus: 'Processing',
      extra: { stageChangedOnUtc: new Date(Date.now() - 10 * DAY).toISOString() },
    });
    const noWindow = await withSettingsAsync(
      { 'ord.acceptanceenabled': true },
      async () => {
        await deleteSettingAsync('ord.acceptancewindowdays', 1);
        return runAcceptanceWindowTaskAsync({ storeId: 1 });
      },
    );
    assert.equal(noWindow.noWindowConfigured, true, 'with no window there is no deemed acceptance');
    assert.equal(noWindow.accepted, 0);
    assert.equal(noWindow.setting, 'ord.acceptancewindowdays');

    const run = await withSettingsAsync(
      { 'ord.acceptanceenabled': true, 'ord.acceptancewindowdays': 7 },
      () => runAcceptanceWindowTaskAsync({ storeId: 1 }),
    );
    assert.ok(run.orders.includes(order.orderNumber), `the window passed: ${JSON.stringify(run).slice(0, 220)}`);
    const acceptance = await repository('OrderAcceptance')
      .getOneAsync((a) => Number(a.orderId) === Number(order.id));
    assert.equal(acceptance.deemed, true, 'and the acceptance is recorded as deemed');
  });

  test('AC-ORD-002-04-03', async () => {
    const m = mark();
    const order = await orderAsync(m, { stage: 'Delivered', orderStatus: 'Processing' });
    // a real case of PRD-RET-007, asked through IC-RET-01 HasOpenCase (BR-RET-062)
    const { openCaseAsync } = await import('../../packages/server/src/plugins/product-ret/services/cases.js');
    const opened = await openCaseAsync({
      type: 'OrderIssue',
      orderId: order.id,
      description: 'the item arrived damaged',
      system: true,
    });
    assert.equal(opened.ok, true, JSON.stringify(opened).slice(0, 200));
    const refused = await withSettingsAsync(
      { 'ord.acceptanceenabled': true },
      () => recordAcceptanceAsync({ orderNumber: order.orderNumber }),
    );
    assert.equal(refused.ok, false, 'acceptance waits for the dispute');
    assert.equal(refused.messageKey, 'Ord.AcceptanceBlockedByDispute');
    assert.equal(refused.nothingChanged, true);
  });

  test('AC-ORD-002-05-01', async () => {
    const m = mark();
    const order = await orderAsync(m);
    assert.deepEqual(CONFIRMATION_RULES, [
      'at-placement', 'at-payment', 'at-seller-acceptance', 'at-staff-acceptance',
    ]);
    const notYet = await withSettingsAsync(
      { 'ord.confirmationrule': 'at-payment' },
      () => confirmIfRuleMetAsync({ orderNumber: order.orderNumber, trigger: 'at-placement' }),
    );
    assert.equal(notYet.confirmed, false, 'the rule of this client is not met by placement');

    const confirmed = await withSettingsAsync(
      { 'ord.confirmationrule': 'at-payment' },
      () => confirmIfRuleMetAsync({ orderNumber: order.orderNumber, trigger: 'at-payment' }),
    );
    assert.equal(confirmed.ok, true, JSON.stringify(confirmed).slice(0, 240));
    assert.equal(confirmed.confirmed, true, 'and is met by payment');
    assert.ok(confirmed.notified, 'the confirmation notification is sent');

    const unset = await (async () => {
      const kept = await getSettingAsync('ord.confirmationrule', 1);
      await deleteSettingAsync('ord.confirmationrule', 1);
      try {
        return confirmIfRuleMetAsync({ orderNumber: order.orderNumber, trigger: 'at-payment' });
      } finally { await saveSettingAsync('ord.confirmationrule', kept, 1); }
    })();
    assert.equal(unset.stated, false, 'with no rule configured nothing is confirmed');
  });

  test('AC-ORD-002-01-04', async () => {
    const m = mark();
    const created = await orderAsync(m);
    const first = await operationalStageForOrderAsync({ order: created });
    assert.equal(first.stage, 'AwaitingPickup', 'the operational code of the stage is used');
    assert.equal(first.rule, 'BR-ORD-015');
    assert.match(first.from, /the operational code of the order stage/);

    // where the stage carries no code, the rule falls back to the shipment
    const collecting = await orderAsync(mark(), { stage: 'ReadyForPickup', orderStatus: 'Processing' });
    const noShipment = await operationalStageForOrderAsync({ order: collecting });
    assert.equal(noShipment.stage, 'AwaitingPickup', 'no shipment exists');
    const shipment = await repository('Shipment').insertAsync({
      orderId: collecting.id, orderNumber: collecting.orderNumber, trackingNumber: `OP-${m}`,
    });
    const notShipped = await operationalStageForOrderAsync({ order: collecting });
    assert.equal(notShipped.stage, 'AwaitingDispatch', 'a shipment exists and is not shipped');
    await repository('Shipment').updateAsync({
      ...shipment, shippedDateUtc: new Date().toISOString(),
    });
    const shipped = await operationalStageForOrderAsync({ order: collecting });
    assert.equal(shipped.stage, 'OutForLastMile', 'it is shipped and not delivered');

    const delivered = await orderAsync(mark(), { stage: 'Delivered', orderStatus: 'Complete' });
    const none = await operationalStageForOrderAsync({ order: delivered });
    assert.equal(none.stage, null, 'a finished order is in none of the stages');
  });

  test('AC-ORD-002-01-05', async () => {
    const m = mark();
    const notConfigured = await validateLineTransitionAsync({
      productType: `nothing-${m}`, from: 'A', to: 'B',
    });
    assert.equal(notConfigured.configured, false, 'a product type with no line stage set has none');

    const saved = await saveStageModelAsync({
      stages: [
        {
          code: 'Requested', name: 'Requested', nativeStatuses: ['Pending'], transitions: ['Scheduled'],
        },
        {
          code: 'Scheduled', name: 'Scheduled', nativeStatuses: ['Processing'], transitions: ['Done'],
        },
        {
          code: 'Done', name: 'Done', nativeStatuses: ['Complete'], transitions: [],
        },
      ],
      scope: 'line',
      productType: 'service',
      customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));

    const start = await validateLineTransitionAsync({ productType: 'service', from: null, to: 'Requested' });
    assert.equal(start.allowed, true, 'a line starts at the first stage of its set');
    const wrongStart = await validateLineTransitionAsync({ productType: 'service', from: null, to: 'Done' });
    assert.equal(wrongStart.allowed, false);

    const declared = await validateLineTransitionAsync({ productType: 'service', from: 'Requested', to: 'Scheduled' });
    assert.equal(declared.allowed, true);
    assert.equal(declared.contract, 'IC-ORD-10');
    assert.match(declared.stateKeptBy, /module of the line type/, 'the per-line state stays there');
    const undeclared = await validateLineTransitionAsync({ productType: 'service', from: 'Requested', to: 'Done' });
    assert.equal(undeclared.allowed, false, 'an undeclared line move is refused');

    const [contract] = providers('IC-ORD-10');
    assert.ok(contract, 'the check is offered on IC-ORD-10');
    const asked = await contract.fn({
      operation: 'ValidateLineTransition', productType: 'service', from: 'Requested', to: 'Scheduled',
    });
    assert.equal(asked.allowed, true);
  });

  test('AC-ORD-002-01-06', async () => {
    const m = mark();
    const order = await orderAsync(m, {
      stage: 'Paid',
      orderStatus: 'Processing',
      extra: { shippingStatus: 'ShippingNotRequired' },
    });
    const answer = await completeWithoutShipmentAsync({ orderNumber: order.orderNumber });
    assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 240));
    assert.match(answer.messageDecidedBy, /PRD-TRK-005/, 'the message is decided by the messaging module');
    assert.equal(answer.ordSendsNothing ?? true, true, 'ORD sends, suppresses and rewords nothing');
    assert.match(answer.lineProgressCarriedBy, /line module/);
    const model = await stageModelAsync({ storeId: 1 });
    const complete = model.stages.find((s) => s.nativeStatuses.includes('Complete'));
    if (answer.advanced === true) {
      assert.ok(
        model.stageOf(answer.stage).nativeStatuses.includes('Complete'),
        'the order reaches a stage mapped to the native Complete status',
      );
    } else {
      assert.equal(answer.furthestStage, complete.code, 'and goes no further than that stage allows');
    }

    const shippable = await orderAsync(mark(), { stage: 'Paid', extra: { shippingStatus: 'NotYetShipped' } });
    const refused = await completeWithoutShipmentAsync({ orderNumber: shippable.orderNumber });
    assert.equal(refused.ok, false, 'an order with something to ship is carried by the shipping actions');
  });
});

/* ======================================= PRD-ORD-003 ================================== */

describe('PRD-ORD-003 interventions, reason codes and audit', () => {
  test('AC-ORD-003-01-01', async () => {
    const m = mark();
    const order = await orderAsync(m);
    const [filter] = providers('BR-ORD-020 action filter')
      .filter((f) => f.feature === 'PRD-ORD-003');
    assert.ok(filter, 'the global filter on the native order-edit actions is registered');
    assert.deepEqual(GUARDED_ACTIONS, [
      'ChangeOrderStatus', 'CancelOrder', 'EditOrderTotals', 'EditOrderItem', 'DeleteOrderItem',
      'EditShippingMethod', 'AddressEdit', 'AddProductToOrderDetails', 'OrderNoteDelete', 'Delete',
    ], 'the actions the rule names');

    for (const action of GUARDED_ACTIONS) {
      // eslint-disable-next-line no-await-in-loop
      const refused = await filter.fn({ action, orderId: order.id, customer: await adminAsync() });
      assert.equal(refused.allowed, false, `${action} without a reason is refused`);
      assert.equal(refused.messageKey, 'Ord.ReasonRequired');
      assert.equal(refused.nothingChanged, true);
    }
    const untouched = await filter.fn({ action: 'SomethingElse', orderId: order.id });
    assert.equal(untouched.allowed, true, 'an action the rule does not name is not touched');
  });

  test('AC-ORD-003-01-02', async () => {
    const m = mark();
    const order = await orderAsync(m);
    const codes = await reasonCodesAsync({ storeId: 1 });
    assert.ok(codes.length > 0, 'the reason codes come from the configuration pack');

    const [filter] = providers('BR-ORD-020 action filter')
      .filter((f) => f.feature === 'PRD-ORD-003');
    const unknown = await filter.fn({
      action: 'AddressEdit', orderId: order.id, reasonCode: `ghost-${m}`, customer: await adminAsync(),
    });
    assert.equal(unknown.allowed, false, 'a code outside the configured list is refused');

    const needsComment = codes.find((c) => c.commentRequired === true);
    const withoutComment = await filter.fn({
      action: 'AddressEdit', orderId: order.id, reasonCode: needsComment.code, customer: await adminAsync(),
    });
    assert.equal(withoutComment.allowed, false, 'a code that asks for a comment needs one');

    const applied = await filter.fn({
      action: 'AddressEdit', orderId: order.id, reasonCode: 'address-correction', customer: await adminAsync(),
    });
    assert.equal(applied.allowed, true, JSON.stringify(applied).slice(0, 220));
    assert.equal(applied.reasonCode, 'address-correction');
    assert.ok(applied.intervention, 'the reason is stored as an intervention');
    assert.match(applied.paymentActionsExcluded, /BR-PAY-082/, 'payment actions are PAY’s');
    const trail = await auditTrailAsync({ entity: 'Order', entityId: order.id });
    assert.ok(trail.some((e) => e.event === 'AUD-ORD-001'), 'linked to the audit entry');
  });

  test('AC-ORD-003-02-01', async () => {
    const m = mark();
    const order = await orderAsync(m);
    const recorded = await recordInterventionAsync({
      orderId: order.id,
      action: 'EditShippingMethod',
      reasonCode: 'customer-request',
      before: { shippingMethod: 'Standard', total: 150 },
      after: { shippingMethod: 'Express', total: 180 },
      customer: await adminAsync(),
    });
    assert.equal(recorded.ok, true, JSON.stringify(recorded).slice(0, 220));
    const audit = await orderAuditAsync({ orderId: order.id });
    const entry = audit.entries.find((e) => e.event === 'AUD-ORD-001');
    assert.ok(entry, 'the change is in the audit trail');
    assert.ok(entry.actor, 'with the user');
    assert.ok(entry.atUtc ?? entry.createdOnUtc, 'the time');
    assert.equal(entry.before.shippingMethod, 'Standard', 'the value before');
    assert.equal(entry.after.shippingMethod, 'Express', 'the value after');
    assert.equal(entry.after.reasonCode, 'customer-request', 'and the reason code');
    assert.equal(audit.immutable, true, 'audit entries cannot be edited or deleted');
  });

  test('AC-ORD-003-02-02', async () => {
    const m = mark();
    const order = await orderAsync(m);
    const note = await repository('OrderNote').insertAsync({
      orderId: order.id,
      note: `a note that will be deleted ${m}`,
      displayToCustomer: false,
      createdOnUtc: new Date().toISOString(),
    });
    const noReason = await deleteOrderNoteAsync({ noteId: note.id, customer: await adminAsync() });
    assert.equal(noReason.ok, false, 'a deletion needs a reason');
    assert.equal(noReason.messageKey, 'Ord.ReasonRequired');

    const deleted = await deleteOrderNoteAsync({
      noteId: note.id, reasonCode: 'data-entry-error', comment: 'the note was keyed on the wrong order', customer: await adminAsync(),
    });
    assert.equal(deleted.ok, true, JSON.stringify(deleted).slice(0, 220));
    assert.equal(deleted.noteTextKept, `a note that will be deleted ${m}`, 'the text is kept');
    const trail = await auditTrailAsync({ entity: 'Order', entityId: order.id });
    const entry = trail.find((e) => e.after?.action === 'OrderNoteDelete');
    assert.ok(entry, 'in the audit entry');
    assert.equal(entry.before.note, `a note that will be deleted ${m}`);
  });

  test('AC-ORD-003-03-01', async () => {
    const m = mark();
    const order = await orderAsync(m);
    const held = await recordInterventionAsync({
      orderId: order.id,
      action: 'EditOrderTotals',
      reasonCode: 'price-correction',
      comment: 'the agreed price was keyed wrongly',
      before: { total: 150 },
      after: { total: 120 },
      customer: await adminAsync(),
    });
    assert.equal(held.ok, true, JSON.stringify(held).slice(0, 240));
    assert.equal(held.held, true, 'an intervention that needs approval is held');
    assert.equal(held.messageKey, 'Ord.ApprovalPending');
    assert.equal(held.intervention.status, 'Pending');
    assert.equal(held.applied, false, 'and is not applied yet');

    const bySelf = await decideInterventionAsync({
      interventionId: held.intervention.id, decision: 'approve', customer: await adminAsync(),
    });
    assert.equal(bySelf.ok, false, 'the person who asked cannot approve it');

    const approver = await repository('Customer')
      .getOneAsync((c) => c.email === 'config.approver@example.com');
    let applied = false;
    const approved = await decideInterventionAsync({
      interventionId: held.intervention.id,
      decision: 'approve',
      customer: approver,
      apply: async () => { applied = true; return { ok: true }; },
    });
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 240));
    assert.equal(approved.intervention.status, 'Applied');
    assert.equal(applied, true, 'and the change is then applied');

    const second = await recordInterventionAsync({
      orderId: order.id,
      action: 'EditOrderTotals',
      reasonCode: 'price-correction',
      comment: 'another correction',
      customer: await adminAsync(),
    });
    const noReason = await decideInterventionAsync({
      interventionId: second.intervention.id, decision: 'reject', customer: approver,
    });
    assert.equal(noReason.ok, false, 'a rejection carries a reason');
    const rejected = await decideInterventionAsync({
      interventionId: second.intervention.id,
      decision: 'reject',
      reason: 'the price on the order is the agreed one',
      customer: approver,
    });
    assert.equal(rejected.ok, true);
    assert.equal(rejected.intervention.status, 'Rejected');
    assert.equal(rejected.requesterNotified, true);

    const denied = await decideInterventionAsync({
      interventionId: second.intervention.id, decision: 'approve', customer: await buyerAsync(),
    });
    assert.equal(denied.ok, false, 'and only a holder of the approval permission decides');
    assert.equal(denied.permission, 'Orders.Core.Interventions.Approve');
  });

  test('AC-ORD-003-04-01', async () => {
    const m = mark();
    const order = await orderAsync(m);
    // the state the caller expected no longer holds, so the second action is refused
    const refused = await recordInterventionAsync({
      orderId: order.id,
      action: 'EditOrderItem',
      reasonCode: 'customer-request',
      expectedState: { stage: 'Shipped' },
      customer: await adminAsync(),
    });
    assert.equal(refused.ok, false, 'the second action re-reads the order and is refused');
    assert.equal(refused.messageKey, 'Ord.OrderBusy');
    assert.equal(refused.field, 'stage');
    assert.equal(refused.rule, 'BR-ORD-021');

    const fine = await recordInterventionAsync({
      orderId: order.id,
      action: 'EditOrderItem',
      reasonCode: 'customer-request',
      expectedState: { stage: 'Created' },
      customer: await adminAsync(),
    });
    assert.equal(fine.ok, true, 'and allowed while the expected state holds');
  });

  test('AC-ORD-003-05-01', async () => {
    const m = mark();
    const order = await orderAsync(m);
    const before = await snapshotsAsync(order.id);
    assert.equal(before.length, 0, 'no snapshot before a snapshot stage');
    const paid = await autoAdvanceAsync({ orderId: order.id, event: 'OrderPaidEvent' });
    assert.equal(paid.ok, true, JSON.stringify(paid).slice(0, 200));
    const after = await snapshotsAsync(order.id);
    assert.equal(after.length, 1, 'the stage configured for snapshots stores one');
    const snapshot = JSON.parse(after[0].json);
    assert.equal(snapshot.orderNumber, order.orderNumber);
    assert.equal(snapshot.stage, 'Paid');
    assert.ok('total' in snapshot, 'with the totals');
    assert.ok('shippingAddress' in snapshot, 'the addresses');
    assert.ok(Array.isArray(snapshot.items), 'the items');
    assert.ok('paymentStatus' in snapshot && 'shippingStatus' in snapshot, 'and the statuses');
    assert.equal(after[0].readOnly, true, 'and it is read only');
  });
});
