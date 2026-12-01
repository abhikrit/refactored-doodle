// PRD-RET batch B: the refund triggers PRD-RET-005 (12 ACs), the return fees PRD-RET-006 (6),
// the dispute cases PRD-RET-007 (15), the service levels and escalation PRD-RET-008 (8), the
// retention and reports PRD-RET-009 (3) and the mediation PRD-RET-011 (6). One test per AC.
//
// PRD-RET-007, 008 and 011 are held by WF-ENG, so their answers carry the label.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { registerProvider, providers } from '../../packages/server/src/core/providers.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { publishAsync, publishedEvents } from '../../packages/server/src/core/events.js';
import {
  raiseTriggerAsync, enqueueCancellationAsync, enqueueServiceFailureAsync,
  runRefundTriggerTaskAsync, triggersAsync, keyFor, SOURCE_REGISTER,
} from '../../packages/server/src/plugins/product-ret/services/refunds.js';
import {
  saveFeeRuleAsync, feeRulesAsync, estimatedFeesAsync, feesForAsync, refundBreakdownAsync,
  recordRestockingFeeAsync, recordDeliveryFeeAsync,
} from '../../packages/server/src/plugins/product-ret/services/fees.js';
import {
  submitReturnAsync, decideReturnAsync, recordInspectionAsync, applyRefundReportAsync,
  myReturnsAsync,
} from '../../packages/server/src/plugins/product-ret/services/returns.js';
import {
  returnFormAsync, RETURN_STATE,
} from '../../packages/server/src/plugins/product-ret/services/eligibility.js';
import {
  applyTrackingEventAsync, returnShipmentAsync,
} from '../../packages/server/src/plugins/product-ret/services/logistics.js';
import {
  saveIssueTypeAsync, openCaseAsync, hasOpenCaseAsync, caseViewAsync, takeCaseAsync,
  recordDecisionAsync, decideRemedyAsync, runAcceptanceWaitTaskAsync, closeNoResponseAsync,
  withdrawCaseAsync, casesAsync, caseLogAsync, enqueueDeliveryOutcomeAsync, runCaseJobTaskAsync,
  flagWithdrawnListingAsync, saveSlaPolicyAsync, pauseForCustomerAsync, saveEscalationLevelAsync,
  escalateCaseAsync, runSlaTaskAsync, saveTriageRuleAsync, escalateExternallyAsync,
  recordExternalOutcomeAsync, postMessageAsync, caseMessagesAsync, moderateMessageAsync,
  joinAsMediatorAsync, reportAsync, runReportTaskAsync, CASE_STATE, CLOSED_STATES,
} from '../../packages/server/src/plugins/product-ret/services/cases.js';
import {
  recordTypesAsync,
} from '../../packages/server/src/plugins/product-plt/services/retention.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 3600000;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const sellerAsync = () => byEmail('seller@example.com');
const supportAsync = () => byEmail('support@example.com');
const complianceAsync = () => byEmail('compliance@example.com');
// Returns.Core.Cases.ExternalEscalation belongs to a support manager
const supportManagerAsync = () => byEmail('support.manager@example.com');

const pdfBytes = (text) => Buffer.concat([Buffer.from('%PDF-1.7\n', 'utf8'), Buffer.from(text, 'utf8')]);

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

function dropProvider(contractId, name) {
  const list = providers(contractId);
  const index = list.findIndex((p) => p.name === name);
  if (index >= 0) list.splice(index, 1);
}

const reasonAsync = async () => (await repository('ReturnRequestReason').getAllAsync(() => true))[0];
const actionAsync = async () => (await repository('ReturnRequestAction').getAllAsync(() => true))[0];

async function paidOrderAsync(m, {
  quantity = 2, price = 100, lines = 1, paymentStatus = 'Paid', deliveryFee = 0,
} = {}) {
  const buyer = await buyerAsync();
  const seller = await sellerAsync();
  const order = await repository('Order').insertAsync({
    orderNumber: `ORD-RB-${m}`,
    customerId: buyer.id,
    customerEmail: buyer.email,
    storeId: 1,
    orderStatus: 'Complete',
    paymentStatus,
    subtotal: price * quantity * lines,
    deliveryFee,
    total: price * quantity * lines + deliveryFee,
    createdOnUtc: new Date().toISOString(),
    deliveredOnUtc: new Date().toISOString(),
  });
  const items = [];
  for (let i = 0; i < lines; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').insertAsync({
      name: `Item ${m}-${i}`, sku: `RB-${m}-${i}`, published: true, price, vendorId: seller.vendorId,
    });
    // eslint-disable-next-line no-await-in-loop
    items.push(await repository('OrderItem').insertAsync({
      orderId: order.id,
      productId: product.id,
      quantity,
      unitPrice: price,
      priceInclTax: price * quantity,
      subtotal: price * quantity,
      vendorId: seller.vendorId,
    }));
  }
  const transaction = await repository('PaymentTransaction').insertAsync({
    orderId: order.id,
    orderNumber: order.orderNumber,
    amount: order.total,
    status: 'Successful',
    paymentMethodSystemName: 'Payments.BankTransfer',
    createdOnUtc: new Date().toISOString(),
  });
  return {
    buyer, seller, order, items, item: items[0], transaction,
  };
}

/* ======================================= PRD-RET-005 ================================== */

describe('PRD-RET-005 the automatic refund trigger', () => {
  test('AC-RET-005-01-01', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const submitted = await submitReturnAsync({
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 1 }],
      reasonId: (await reasonAsync()).id,
      actionId: (await actionAsync()).id,
      customer: made.buyer,
    });
    const request = submitted.requests[0];
    await decideReturnAsync({
      returnRequestId: request.id, decision: 'approve', customer: await adminAsync(),
    });
    const shipment = await returnShipmentAsync(request.id);
    await applyTrackingEventAsync({ reference: shipment.trackingReference, event: 'delivered' });
    const inspected = await recordInspectionAsync({
      returnRequestId: request.id,
      conditionGrade: 'AsNew',
      acceptedQuantity: 1,
      customer: await supportAsync(),
    });
    assert.equal(inspected.ok, true, JSON.stringify(inspected).slice(0, 300));
    const trigger = await repository('RefundTrigger')
      .getOneAsync((t) => t.sourceType === 'Return' && Number(t.sourceId) === Number(request.id));
    assert.ok(trigger, 'RET creates a RefundTrigger with source Return');
    assert.equal(trigger.orderItemId, made.item.id, 'for that line');
    assert.equal(trigger.quantity, 1, 'and that quantity');
    // BR-RET-040: (OrderItem.PriceInclTax / OrderItem.Quantity) x accepted quantity, minus fees
    assert.equal(trigger.amount, 100, 'with the amount of BR-RET-040');
    const refund = await repository('Refund').getOneAsync((r) => r.idempotencyKey === trigger.idempotencyKey);
    assert.ok(refund, 'PAY created its Refund record');
    const after = await repository('ReturnRequest').getByIdAsync(Number(request.id));
    assert.equal(after.status, RETURN_STATE.RefundRequested, 'and the return is RefundRequested');
  });

  test('AC-RET-005-01-02', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const submitted = await submitReturnAsync({
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 1 }],
      reasonId: (await reasonAsync()).id,
      actionId: (await actionAsync()).id,
      customer: made.buyer,
    });
    const request = submitted.requests[0];
    await repository('ReturnRequest').updateAsync({
      ...(await repository('ReturnRequest').getByIdAsync(Number(request.id))),
      status: RETURN_STATE.RefundRequested,
      returnRequestStatus: 'Received',
    });
    const out = await applyRefundReportAsync({
      sourceType: 'Return', sourceId: request.id, state: 'Completed',
    });
    assert.equal(out.handled, true);
    assert.equal(out.status, RETURN_STATE.Refunded, 'the return becomes Refunded');
    assert.equal(out.nativeStatus, 'ItemsRefunded', 'with the native status ItemsRefunded');
    assert.equal(out.customerTold, true, 'and the shopper hears the native status message');
    assert.equal(out.rule, 'BR-RET-030');
  });

  test('AC-RET-005-01-03', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const submitted = await submitReturnAsync({
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 1 }],
      reasonId: (await reasonAsync()).id,
      actionId: (await actionAsync()).id,
      customer: made.buyer,
    });
    const request = submitted.requests[0];
    await repository('ReturnRequest').updateAsync({
      ...(await repository('ReturnRequest').getByIdAsync(Number(request.id))),
      status: RETURN_STATE.RefundRequested,
    });
    for (const state of ['AwaitingApproval', 'Failed']) {
      // eslint-disable-next-line no-await-in-loop
      const out = await applyRefundReportAsync({
        sourceType: 'Return', sourceId: request.id, state,
      });
      assert.equal(out.status, RETURN_STATE.RefundRequested, `the return stays RefundRequested on ${state}`);
      assert.equal(out.payState, state, 'and the PAY state is shown on it');
      assert.equal(out.secondRequestSent, false, 'with no second request');
    }
    const row = await repository('ReturnRequest').getByIdAsync(Number(request.id));
    assert.equal(row.payRefundState, 'Failed');
  });

  test('AC-RET-005-02-01', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const enqueued = await enqueueCancellationAsync({ orderId: made.order.id });
    assert.equal(enqueued.enqueued, true, 'the consumer only enqueues');
    assert.equal(enqueued.nativeCancelRefundsNothing, true);
    const ran = await runRefundTriggerTaskAsync({});
    const job = ran.jobs.find((j) => Number(j.orderId) === Number(made.order.id));
    assert.ok(job, 'the task then asks PAY');
    assert.equal(job.sent, true, JSON.stringify(ran).slice(0, 300));
    const triggers = await triggersAsync({ sourceType: 'Cancellation' });
    const mine = triggers.filter((t) => Number(t.orderId) === Number(made.order.id));
    assert.ok(mine.length >= 1, 'with a trigger of source Cancellation');
    assert.equal(mine[0].sourceType, 'Cancellation');
  });

  test('AC-RET-005-02-02', async () => {
    const m = mark();
    const made = await paidOrderAsync(m, { paymentStatus: 'Pending' });
    const out = await enqueueCancellationAsync({ orderId: made.order.id });
    assert.equal(out.enqueued, false, 'a pending order enqueues nothing');
    assert.match(out.reason, /nothing has been paid/);
    const triggers = await triggersAsync({ sourceType: 'Cancellation' });
    assert.equal(triggers.some((t) => Number(t.orderId) === Number(made.order.id)), false);
  });

  test('AC-RET-005-02-03', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const out = await enqueueServiceFailureAsync({
      orderId: made.order.id, orderItemId: made.item.id, reason: 'the engineer never came',
    });
    assert.equal(out.enqueued, true, 'a service failure enqueues a trigger');
    assert.match(out.amountRule, /not stated in source/, 'the amount rule is not stated in source');
    const ran = await runRefundTriggerTaskAsync({});
    const job = ran.jobs.find((j) => Number(j.orderId) === Number(made.order.id)
      && j.sourceType === 'ServiceFailure');
    assert.ok(job, 'and it is processed as a cancellation is');
    assert.equal(job.sent, true, JSON.stringify(ran).slice(0, 300));
  });

  test('AC-RET-005-03-01', async () => {
    const m = mark();
    const made = await paidOrderAsync(m, { lines: 2 });
    const out = await raiseTriggerAsync({
      sourceModule: 'PRD-RET-004',
      sourceType: 'Return',
      sourceId: 5000 + Number(String(m).slice(-3)),
      orderId: made.order.id,
      lines: [{ orderItemId: made.items[0].id, quantity: 1, amount: 100 }],
      reason: 'one line, part of it',
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.lines.length, 1, 'the request covers only that line');
    assert.equal(out.lines[0].orderItemId, made.items[0].id);
    assert.equal(out.lines[0].amount, 100, 'and the accepted quantity');
    const refund = await repository('Refund').getOneAsync((r) => r.idempotencyKey === out.trigger.idempotencyKey);
    assert.ok(refund, 'PAY adjusts the fees, commission and split amounts');
    assert.equal(Number(refund.amount), 100);
  });

  test('AC-RET-005-04-01', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const sourceId = 6000 + Number(String(m).slice(-3));
    const first = await raiseTriggerAsync({
      sourceModule: 'PRD-RET-004',
      sourceType: 'Return',
      sourceId,
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 1, amount: 50 }],
    });
    assert.equal(first.ok, true);
    const again = await raiseTriggerAsync({
      sourceModule: 'PRD-RET-004',
      sourceType: 'Return',
      sourceId,
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 1, amount: 50 }],
    });
    assert.equal(again.sentNothing, true, 'the same source sends nothing a second time');
    assert.equal(again.duplicate, true);
    assert.equal(again.rule, 'BR-RET-041');
    const triggers = await triggersAsync({ sourceType: 'Return' });
    assert.equal(triggers.filter((t) => String(t.sourceId) === String(sourceId)).length, 1,
      'and only one trigger exists');
    assert.equal(keyFor({ sourceType: 'Return', sourceId, orderItemId: made.item.id }),
      `RET-Return-${sourceId}-${made.item.id}`, 'the key is the one of BR-RET-041');
  });

  test('AC-RET-005-05-01', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    // every source type of BR-RET-042 names the module that may raise it
    for (const [type, row] of Object.entries(SOURCE_REGISTER)) {
      assert.ok(row.module, `${type} names its module`);
      assert.ok(row.amountBy, 'and who computes the amount');
    }
    const unknown = await raiseTriggerAsync({
      sourceModule: 'PRD-SVC-003',
      sourceType: 'SomethingElse',
      sourceId: 1,
      orderId: made.order.id,
      lines: [],
    });
    assert.equal(unknown.ok, false, 'an unregistered source type is refused');
    assert.equal(unknown.refused, true);
    assert.equal(unknown.logged, true, 'and logged');
    const wrongModule = await raiseTriggerAsync({
      sourceModule: 'PRD-CRM-004',
      sourceType: 'BookingCancellation',
      sourceId: 2,
      orderId: made.order.id,
      lines: [],
    });
    assert.equal(wrongModule.ok, false, 'a registered type raised by another module is refused');
    assert.equal(wrongModule.owningModule, 'PRD-SVC-003');
    const tooMuch = await raiseTriggerAsync({
      sourceModule: 'PRD-SVC-003',
      sourceType: 'BookingCancellation',
      sourceId: 3000 + Number(String(m).slice(-3)),
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 2, amount: 9999 }],
    });
    assert.equal(tooMuch.ok, true, 'a right caller is accepted');
    assert.equal(tooMuch.capped.length, 1, 'with the amount capped at what is refundable');
    assert.equal(tooMuch.lines[0].amount, 200);
    const log = await repository('Log')
      .getAllAsync((l) => l.feature === 'PRD-RET-005' && l.level === 'Error');
    assert.ok(log.length >= 2, 'the refusals are in the log');
  });

  test('AC-RET-005-05-02', async () => {
    const m = mark();
    const made = await paidOrderAsync(m, { lines: 2 });
    const proposalId = 7000 + Number(String(m).slice(-3));
    const out = await raiseTriggerAsync({
      sourceModule: 'ORD',
      sourceType: 'PartialSupply',
      sourceId: proposalId,
      orderId: made.order.id,
      lines: made.items.map((i) => ({ orderItemId: i.id, quantity: 1, amount: 100 })),
      reason: 'the seller could not supply these lines',
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.triggers.length, 2, 'one trigger per line');
    for (const item of made.items) {
      const trigger = out.triggers.find((t) => Number(t.orderItemId) === Number(item.id));
      assert.equal(trigger.idempotencyKey, `RET-PartialSupply-${proposalId}-${item.id}`,
        'with the key of BR-RET-041');
    }
    const refunds = await repository('Refund')
      .getAllAsync((r) => r.sourceType === 'PartialSupply' && String(r.sourceId) === String(proposalId));
    assert.equal(refunds.length, 1, 'and one refund request for those lines');
    const again = await raiseTriggerAsync({
      sourceModule: 'ORD',
      sourceType: 'PartialSupply',
      sourceId: proposalId,
      orderId: made.order.id,
      lines: made.items.map((i) => ({ orderItemId: i.id, quantity: 1, amount: 100 })),
    });
    assert.equal(again.sentNothing, true, 'a repeat of the same proposal sends nothing');
  });

  test('AC-RET-005-05-03', async () => {
    const m = mark();
    const made = await paidOrderAsync(m, { deliveryFee: 40 });
    const out = await raiseTriggerAsync({
      sourceModule: 'PRD-FIN-003',
      sourceType: 'PolicyIssueFailed',
      sourceId: 8000 + Number(String(m).slice(-3)),
      orderId: made.order.id,
      lines: [],
      parts: [{ component: 'TransitInsurancePremium', amount: 25 }],
      reason: 'the policy could not be issued',
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.parts.length, 1, 'the order-level part is passed to PAY');
    assert.equal(out.parts[0].component, 'TransitInsurancePremium');
    assert.equal(out.parts[0].amount, 25);
    assert.equal(out.trigger.idempotencyKey.endsWith('TransitInsurancePremium'), true,
      'with the component in its key');
    const tooMuch = await raiseTriggerAsync({
      sourceModule: 'PRD-FIN-003',
      sourceType: 'PolicyIssueFailed',
      sourceId: 8500 + Number(String(m).slice(-3)),
      orderId: made.order.id,
      lines: [],
      parts: [{ component: 'Shipping', amount: 99999 }],
    });
    assert.ok(tooMuch.capped.length >= 1, 'a part above what is left at order level is capped');
    // a paid-order cancellation carries the order-level remainder the same way
    const cancellation = await paidOrderAsync(`${m}b`, { deliveryFee: 30 });
    await enqueueCancellationAsync({ orderId: cancellation.order.id });
    const ran = await runRefundTriggerTaskAsync({});
    assert.equal(ran.jobs.some((j) => Number(j.orderId) === Number(cancellation.order.id) && j.sent), true);
    const parts = (await triggersAsync({ sourceType: 'Cancellation' }))
      .filter((t) => Number(t.orderId) === Number(cancellation.order.id) && t.component);
    assert.ok(parts.length >= 1, 'the remainder is a part of the same request');
    assert.equal(parts[0].component, 'OrderRemainder');
  });

  test('AC-RET-005-05-04', async () => {
    const m = mark();
    const sessionId = `chk-${m}`;
    // the group payment of CHK-004, with a seller share that reached no sub-order
    const seller = await sellerAsync();
    const transaction = await repository('PaymentTransaction').insertAsync({
      checkoutSessionId: sessionId,
      checkoutReference: sessionId,
      amount: 500,
      status: 'Successful',
      paymentMethodSystemName: 'Payments.BankTransfer',
      shares: [{ vendorId: seller.vendorId, amount: 150 }],
      createdOnUtc: new Date().toISOString(),
    });
    const out = await raiseTriggerAsync({
      sourceModule: 'PRD-CHK-004',
      sourceType: 'PlacementFailure',
      sourceId: sessionId,
      checkoutSessionId: sessionId,
      transactionId: transaction.id,
      amount: 150,
      reason: 'a sub-order could not be saved',
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 400));
    assert.equal(out.noOrder, true, 'the trigger carries no order or order line');
    assert.equal(out.trigger.idempotencyKey, `RET-PlacementFailure-${sessionId}-0`,
      'and is keyed with 0 for the item');
    assert.equal(out.trigger.amount, 150, 'with the share CHK computed');
    const again = await raiseTriggerAsync({
      sourceModule: 'PRD-CHK-004',
      sourceType: 'PlacementFailure',
      sourceId: sessionId,
      checkoutSessionId: sessionId,
      transactionId: transaction.id,
      amount: 150,
    });
    assert.equal(again.sentNothing, true, 'a second trigger for the same checkout sends nothing');
  });
});

/* ======================================= PRD-RET-006 ================================== */

describe('PRD-RET-006 return fees', () => {
  test('AC-RET-006-01-01', async () => {
    const m = mark();
    const made = await paidOrderAsync(m, { price: 200, quantity: 1 });
    const old = await saveFeeRuleAsync({
      kind: 'Restocking',
      percentage: 10,
      effectiveFromUtc: new Date(Date.now() - 60 * DAY).toISOString(),
      system: true,
    });
    const current = await saveFeeRuleAsync({
      kind: 'Restocking',
      percentage: 25,
      effectiveFromUtc: new Date(Date.now() + 10 * DAY).toISOString(),
      system: true,
    });
    assert.equal(old.ok, true);
    assert.equal(current.ok, true);
    const fee = await recordRestockingFeeAsync({
      returnRequestId: 9000 + Number(String(m).slice(-3)),
      lineAmount: 200,
      productId: made.item.productId,
      requestedOnUtc: new Date().toISOString(),
    });
    assert.equal(fee.fee, 20, 'the rule version in force on the return date is used');
    assert.equal(fee.ruleVersionInForce, old.rule.effectiveFromUtc);
    const breakdown = await refundBreakdownAsync({
      returnRequestId: fee.feeRow.returnRequestId, itemAmount: 200,
    });
    assert.equal(breakdown.feeTotal, 20, 'and it is deducted from what PAY is asked for');
    assert.equal(breakdown.net, 180);
    assert.equal(breakdown.rule, 'BR-RET-040');
    for (const rule of [old.rule, current.rule]) {
      // eslint-disable-next-line no-await-in-loop
      await repository('ReturnFeeRule').deleteAsync(Number(rule.id));
    }
  });

  test('AC-RET-006-01-02', async () => {
    const m = mark();
    const rule = await saveFeeRuleAsync({ kind: 'ReturnDelivery', amount: 12, system: true });
    const forCustomer = await recordDeliveryFeeAsync({
      returnRequestId: 9100 + Number(String(m).slice(-3)), model: 'customer-paid',
    });
    assert.equal(forCustomer.charged, true, 'a customer-paid model makes a fee');
    assert.equal(forCustomer.fee, 12);
    const shared = await recordDeliveryFeeAsync({
      returnRequestId: 9200 + Number(String(m).slice(-3)), model: 'shared',
    });
    assert.equal(shared.fee, 6, 'a shared model halves it');
    const merchant = await recordDeliveryFeeAsync({
      returnRequestId: 9300 + Number(String(m).slice(-3)), model: 'merchant-paid',
    });
    assert.equal(merchant.charged, false, 'a merchant-paid model makes none');
    await repository('ReturnFeeRule').deleteAsync(Number(rule.rule.id));
  });

  test('AC-RET-006-01-03', async () => {
    const m = mark();
    const returnRequestId = 9400 + Number(String(m).slice(-3));
    const rule = await saveFeeRuleAsync({ kind: 'Restocking', amount: 90, system: true });
    await recordRestockingFeeAsync({ returnRequestId, lineAmount: 50 });
    const breakdown = await refundBreakdownAsync({ returnRequestId, itemAmount: 50 });
    assert.equal(breakdown.net, 0, 'the refund requested is zero');
    assert.equal(breakdown.negativeAmountSent, false, 'no negative amount is sent');
    assert.equal(breakdown.staffAlerted, true, 'and staff are alerted on the return');
    const log = await repository('Log')
      .getAllAsync((l) => l.feature === 'PRD-RET-006' && l.level === 'Warning');
    assert.ok(log.length >= 1);
    await repository('ReturnFeeRule').deleteAsync(Number(rule.rule.id));
  });

  test('AC-RET-006-02-01', async () => {
    const m = mark();
    const made = await paidOrderAsync(m, { price: 80, quantity: 2 });
    const rule = await saveFeeRuleAsync({ kind: 'Restocking', percentage: 15, system: true });
    const form = await returnFormAsync({ orderId: made.order.id, customer: made.buyer });
    assert.ok(form.estimatedFees.length >= 1, 'the estimated fee per item is shown');
    assert.equal(form.estimatedFees[0].kind, 'Restocking');
    assert.equal(form.feesMessageKey, 'Ret.FeesNotice', 'with the notice before submitting');
    assert.match(form.feesMessage, /fees may apply/i);
    await repository('ReturnFeeRule').deleteAsync(Number(rule.rule.id));
  });

  test('AC-RET-006-02-02', async () => {
    const m = mark();
    const made = await paidOrderAsync(m, { price: 120, quantity: 1 });
    const rule = await saveFeeRuleAsync({ kind: 'Restocking', amount: 20, system: true });
    const submitted = await submitReturnAsync({
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 1 }],
      reasonId: (await reasonAsync()).id,
      actionId: (await actionAsync()).id,
      customer: made.buyer,
    });
    const request = submitted.requests[0];
    await decideReturnAsync({
      returnRequestId: request.id, decision: 'approve', customer: await adminAsync(),
    });
    const shipment = await returnShipmentAsync(request.id);
    await applyTrackingEventAsync({ reference: shipment.trackingReference, event: 'delivered' });
    const inspected = await recordInspectionAsync({
      returnRequestId: request.id,
      conditionGrade: 'AsNew',
      acceptedQuantity: 1,
      customer: await supportAsync(),
    });
    assert.equal(inspected.ok, true);
    const breakdown = inspected.feesAndRefund;
    assert.equal(breakdown.itemAmount, 120, 'the breakdown shows the item amount');
    assert.ok(breakdown.fees.some((f) => f.kind === 'Restocking' && f.amount === 20), 'each fee');
    assert.equal(breakdown.net, 100, 'and the net refund');
    const mine = await myReturnsAsync({ customer: made.buyer });
    const row = mine.returns.find((r) => r.customNumber === request.customNumber);
    assert.ok(row.fees.some((f) => f.kind === 'Restocking'), 'the shopper sees the fees');
    await repository('ReturnFeeRule').deleteAsync(Number(rule.rule.id));
  });

  test('AC-RET-006-01-04', async () => {
    const m = mark();
    const admin = await adminAsync();
    const created = await saveFeeRuleAsync({ kind: 'Restocking', amount: 5, customer: admin });
    assert.equal(created.ok, true);
    const changed = await saveFeeRuleAsync({
      id: created.rule.id, kind: 'Restocking', amount: 8, customer: admin,
    });
    assert.equal(changed.ok, true);
    const trail = await auditTrailAsync({ event: 'AUD-RET-005' });
    const mine = trail.filter((a) => Number(a.entityId) === Number(created.rule.id));
    assert.ok(mine.length >= 2, 'the creation and the change are audited');
    assert.ok(mine.some((a) => a.actor === 'admin@example.com'), 'with who did it');
    assert.ok(mine.some((a) => a.before && a.after), 'and the old and new values');
    await repository('ReturnFeeRule').deleteAsync(Number(created.rule.id));
  });
});

/* ======================================= PRD-RET-007 ================================== */

describe('PRD-RET-007 dispute and issue cases', () => {
  test('AC-RET-007-01-01', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    await saveIssueTypeAsync({
      code: `damaged-${m}`, name: 'The item arrived damaged', allowsCaseWithoutReturn: true, system: true,
    });
    const out = await openCaseAsync({
      type: 'OrderIssue',
      orderId: made.order.id,
      itemIds: [made.item.id],
      issueTypeCode: `damaged-${m}`,
      description: 'the box was crushed',
      customer: made.buyer,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, CASE_STATE.Open, 'the case opens (SM-RET-02)');
    assert.ok(out.number, 'with a case number');
    assert.equal(out.messageKey, 'Ret.CaseOpened');
    assert.equal(out.returnCreated, false, 'and no ReturnRequest is created');
    const row = await repository('DisputeCase').getByIdAsync(Number(out.caseId));
    assert.equal(Number(row.orderId), Number(made.order.id), 'the order is filled in');
    assert.deepEqual(row.itemIds, [made.item.id], 'and the items');
    assert.equal(out.label, 'Prototype default - decision WF-ENG pending');
  });

  test('AC-RET-007-01-02', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const shipment = await repository('Shipment').insertAsync({
      orderId: made.order.id, trackingNumber: `T-${m}`, createdOnUtc: new Date().toISOString(),
    });
    const quiet = await enqueueDeliveryOutcomeAsync({
      orderId: made.order.id, shipmentId: shipment.id, outcome: 'Delivered',
    });
    assert.equal(quiet.enqueued, false, 'a good delivery opens no case');
    const enqueued = await enqueueDeliveryOutcomeAsync({
      orderId: made.order.id, shipmentId: shipment.id, outcome: 'Lost',
    });
    assert.equal(enqueued.enqueued, true, 'the consumer only enqueues');
    const ran = await runCaseJobTaskAsync({});
    const opened = ran.cases.find((c) => Number(c.orderId) === Number(made.order.id));
    assert.ok(opened, 'the task opens the case');
    assert.equal(ran.customerMessageKey, 'Ret.CaseOpened', 'and the shopper is told');
    assert.equal(ran.refundOnlyFromARemedy, true, 'a refund follows only from a remedy');
    await enqueueDeliveryOutcomeAsync({
      orderId: made.order.id, shipmentId: shipment.id, outcome: 'Damaged',
    });
    const second = await runCaseJobTaskAsync({});
    assert.ok(second.skipped.some((s) => Number(s.orderId) === Number(made.order.id)),
      'a second outcome for the same shipment opens no second case');
  });

  test('AC-RET-007-01-03', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    await saveIssueTypeAsync({
      code: `wrong-item-${m}`, name: 'The wrong item arrived', allowsCaseWithoutReturn: false, system: true,
    });
    const out = await openCaseAsync({
      type: 'OrderIssue',
      orderId: made.order.id,
      issueTypeCode: `wrong-item-${m}`,
      description: 'this is not what I ordered',
      customer: made.buyer,
    });
    assert.equal(out.ok, false, 'no case is opened');
    assert.equal(out.sendToReturnForm, true, 'the shopper goes to the return form');
    assert.match(out.returnFormPath, new RegExp(made.order.orderNumber));
  });

  test('AC-RET-007-02-01', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const ticket = await repository('SupportTicket').insertAsync({
      orderId: made.order.id, number: `TCK-${m}`, status: 'Open',
    });
    const opened = await openCaseAsync({
      type: 'ReturnDispute',
      orderId: made.order.id,
      vendorId: made.seller.vendorId,
      description: 'the seller refused my return',
      customer: made.buyer,
    });
    const view = await caseViewAsync({ caseId: opened.caseId, customer: await supportAsync() });
    assert.equal(view.ok, true, JSON.stringify(view).slice(0, 200));
    assert.equal(view.status, CASE_STATE.Open, 'the view shows the status');
    assert.equal(view.type, 'ReturnDispute', 'the type');
    assert.ok(view.parties.customer, 'the parties');
    assert.ok(view.parties.seller);
    assert.ok(view.order, 'the linked order');
    assert.ok(Array.isArray(view.returns), 'the returns');
    assert.equal(view.ticket.number, `TCK-${m}`, 'the ticket');
    assert.ok(view.payment, 'the payment');
    assert.ok(Array.isArray(view.evidence), 'the evidence list');
    assert.ok(view.log.length >= 1, 'and the event log');
    assert.ok(view.log.every((l) => l.actor && l.at), 'with actor and time of each step');
  });

  test('AC-RET-007-02-02', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const opened = await openCaseAsync({
      type: 'OrderIssue', orderId: made.order.id, description: 'an item is missing', customer: made.buyer,
    });
    await takeCaseAsync({ caseId: opened.caseId, customer: await supportAsync() });
    const out = await recordDecisionAsync({
      caseId: opened.caseId,
      outcome: 'the item was never packed',
      reasons: 'the weight of the parcel matches one item',
      remedy: 'refund',
      amount: 100,
      customer: await supportAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, CASE_STATE.RemedyProposed, 'the case becomes RemedyProposed');
    assert.equal(out.messageKey, 'Ret.RemedyProposed', 'and the shopper is told');
    assert.equal(out.inCaseLog, true);
    const log = await caseLogAsync(opened.caseId);
    assert.ok(log.some((l) => l.step === 'decision'), 'the decision is in the case log');
    const trail = await auditTrailAsync({ event: 'AUD-RET-007' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(opened.caseId)), 'and audited');
  });

  test('AC-RET-007-03-01', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const shipment = await repository('Shipment').insertAsync({
      orderId: made.order.id, trackingNumber: `POD-${m}`, createdOnUtc: new Date().toISOString(),
    });
    await repository('ProofOfDelivery').insertAsync({
      orderId: made.order.id,
      shipmentId: shipment.id,
      method: 'signature',
      recordedOnUtc: new Date().toISOString(),
    });
    const opened = await openCaseAsync({
      type: 'OrderIssue', orderId: made.order.id, description: 'it never arrived', customer: made.buyer,
    });
    assert.equal(opened.proofOfDeliveryLinked, true, 'the record is linked to the case');
    const view = await caseViewAsync({ caseId: opened.caseId, customer: await supportAsync() });
    assert.ok(view.evidence.some((e) => e.kind === 'ProofOfDelivery'), 'as evidence of that type');
  });

  test('AC-RET-007-04-01', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const opened = await openCaseAsync({
      type: 'OrderIssue',
      orderId: made.order.id,
      itemIds: [made.item.id],
      description: 'the item is damaged',
      customer: made.buyer,
    });
    await takeCaseAsync({ caseId: opened.caseId, customer: await supportAsync() });
    await recordDecisionAsync({
      caseId: opened.caseId,
      outcome: 'we accept the claim',
      remedy: 'refund',
      amount: 100,
      customer: await supportAsync(),
    });
    const accepted = await decideRemedyAsync({
      caseId: opened.caseId, decision: 'accept', customer: made.buyer,
    });
    assert.equal(accepted.ok, true, JSON.stringify(accepted).slice(0, 300));
    assert.equal(accepted.remedyThrough, 'PRD-RET-005', 'a refund remedy goes through RET-005');
    assert.equal(accepted.refund.requested, true);
    assert.equal(accepted.status, CASE_STATE.Closed, 'and the case closes once the remedy is done');
    const triggers = await triggersAsync({ sourceType: 'Case' });
    assert.ok(triggers.some((t) => String(t.sourceId) === String(opened.caseId)));
  });

  test('AC-RET-007-04-02', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const opened = await openCaseAsync({
      type: 'OrderIssue', orderId: made.order.id, description: 'the item is damaged', customer: made.buyer,
    });
    await takeCaseAsync({ caseId: opened.caseId, customer: await supportAsync() });
    await recordDecisionAsync({
      caseId: opened.caseId, outcome: 'we offer a repair', remedy: 'repair', customer: await supportAsync(),
    });
    const first = await withSettingsAsync({ 'ret.remedyrejectionlimit': 2 }, async () => decideRemedyAsync({
      caseId: opened.caseId, decision: 'reject', reason: 'I want a refund', customer: made.buyer,
    }));
    assert.equal(first.status, CASE_STATE.UnderInvestigation, 'the case goes back for another look');
    assert.equal(first.rejections, 1);
    await recordDecisionAsync({
      caseId: opened.caseId, outcome: 'we offer a replacement', remedy: 'replacement', customer: await supportAsync(),
    });
    const second = await withSettingsAsync({ 'ret.remedyrejectionlimit': 2 }, async () => decideRemedyAsync({
      caseId: opened.caseId, decision: 'reject', reason: 'still not what I want', customer: made.buyer,
    }));
    assert.equal(second.status, CASE_STATE.Escalated, 'at the configured number it is escalated');
    assert.equal(second.limitStated, true);
    assert.equal(second.setting, 'ret.remedyrejectionlimit');
  });

  test('AC-RET-007-04-03', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const opened = await openCaseAsync({
      type: 'OrderIssue', orderId: made.order.id, description: 'an item is missing', customer: made.buyer,
    });
    await takeCaseAsync({ caseId: opened.caseId, customer: await supportAsync() });
    await recordDecisionAsync({
      caseId: opened.caseId, outcome: 'we offer a refund', remedy: 'refund', amount: 50, customer: await supportAsync(),
    });
    const row = await repository('DisputeCase').getByIdAsync(Number(opened.caseId));
    await repository('DisputeCase').updateAsync({
      ...row, remedyProposedOnUtc: new Date(Date.now() - 30 * DAY).toISOString(),
    });
    const ran = await withSettingsAsync({ 'ret.remedyacceptancewaithours': 168 }, () => runAcceptanceWaitTaskAsync({}));
    assert.ok(ran.cases.includes(Number(opened.caseId)), 'the case is flagged for staff');
    assert.equal(ran.closedAutomatically, 0, 'it is never closed automatically');
    assert.equal(ran.neverClosedAutomatically, true);
    const noReason = await closeNoResponseAsync({
      caseId: opened.caseId, customer: await supportAsync(),
    });
    assert.equal(noReason.ok, false, 'a close carries a reason');
    const closed = await closeNoResponseAsync({
      caseId: opened.caseId, reason: 'no answer in four weeks', customer: await supportAsync(),
    });
    assert.equal(closed.status, CASE_STATE.ClosedNoResponse, 'staff may close it as ClosedNoResponse');
  });

  test('AC-RET-007-02-03', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    await saveSlaPolicyAsync({
      caseType: `Timed${m}`, metric: 'resolution', hours: 48, system: true,
    });
    const opened = await openCaseAsync({
      type: 'OrderIssue', orderId: made.order.id, description: 'an issue', customer: made.buyer,
    });
    assert.ok(opened.dueTimeUtc, 'a timer starts for the step');
    assert.equal(opened.slaOwner, 'PRD-CRM-014', 'in the SLA component of CRM-014');
    const view = await caseViewAsync({ caseId: opened.caseId, customer: await supportAsync() });
    assert.equal(view.dueTimeUtc, opened.dueTimeUtc, 'and the due time is on the case');
    const taken = await takeCaseAsync({ caseId: opened.caseId, customer: await supportAsync() });
    assert.equal(taken.ok, true);
    const timers = await repository('CaseTimer')
      .getAllAsync((t) => Number(t.disputeCaseId) === Number(opened.caseId));
    assert.ok(timers.length >= 2, 'each step starts its own timer');
    assert.equal(timers.filter((t) => t.running === true).length, 1, 'and only the last one runs');
  });

  test('AC-RET-007-05-01', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    await saveEscalationLevelAsync({ level: 1, name: `Support ${m}`, assigneeRole: 'Support', system: true });
    await saveEscalationLevelAsync({
      level: 2, name: `Support manager ${m}`, assigneeRole: 'SupportManager', system: true,
    });
    const opened = await openCaseAsync({
      type: 'OrderIssue', orderId: made.order.id, description: 'an issue', customer: made.buyer,
    });
    const out = await escalateCaseAsync({ caseId: opened.caseId, customer: await supportAsync() });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.equal(out.status, CASE_STATE.Escalated, 'the case becomes Escalated');
    assert.ok(out.level, 'and is assigned to the next level of the matrix');
    assert.equal(out.label, 'Prototype default - decision T-MISS pending',
      'the Malawi Post levels are not provided');
    const trail = await auditTrailAsync({ event: 'AUD-RET-008' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(opened.caseId)), 'the escalation is audited');
  });

  test('AC-RET-007-06-01', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const topic = await repository('Topic').insertAsync({
      systemName: `DisputeProcess${m}`, title: 'How we handle complaints', published: true,
    });
    const opened = await withSettingsAsync({ 'ret.disputeprocesstopicsystemname': topic.systemName }, async () => openCaseAsync({
      type: 'OrderIssue', orderId: made.order.id, description: 'an issue', customer: made.buyer,
    }));
    assert.equal(opened.topic.systemName, topic.systemName, 'the case links to the topic');
    assert.equal(opened.topic.link, `/topic/${topic.systemName}`);
    const view = await withSettingsAsync({ 'ret.disputeprocesstopicsystemname': topic.systemName }, async () => caseViewAsync({ caseId: opened.caseId, customer: await supportAsync() }));
    assert.equal(view.topic.systemName, topic.systemName, 'and so does the case page');
    assert.match(view.topic.sharedWith, /PRD-CAT-031/);
  });

  test('AC-RET-007-07-01', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const [ret] = providers('IC-RET-01');
    assert.ok(ret, 'IC-RET-01 is served by RET');
    const opened = await ret.fn({
      operation: 'OpenCase',
      type: 'PaymentDispute',
      orderId: made.order.id,
      sourceModule: 'PAY',
      sourceReference: `escrow ${m}`,
      raisedBy: 'export.buyer@example.com',
      description: 'the money was released too early',
    });
    assert.equal(opened.ok, true, JSON.stringify(opened).slice(0, 300));
    assert.ok(opened.caseId, 'a case id and number come back');
    assert.ok(opened.number);
    const row = await repository('DisputeCase').getByIdAsync(Number(opened.caseId));
    assert.equal(row.type, 'PaymentDispute');
    assert.equal(row.sourceModule, 'PAY', 'with the source module');
    assert.equal(row.sourceReference, `escrow ${m}`, 'and its reference');
    const open = await hasOpenCaseAsync({ orderId: made.order.id });
    assert.equal(open.hasOpenCase, true, 'HasOpenCase is true while it is open');
    for (const status of CLOSED_STATES) {
      // eslint-disable-next-line no-await-in-loop
      await repository('DisputeCase').updateAsync({
        ...(await repository('DisputeCase').getByIdAsync(Number(opened.caseId))), status,
      });
      // eslint-disable-next-line no-await-in-loop
      const closed = await hasOpenCaseAsync({ orderId: made.order.id });
      assert.equal(closed.hasOpenCase, false, `and false once it is ${status}`);
    }
    assert.equal(open.rule, 'BR-RET-062');
  });

  test('AC-RET-007-07-02', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const opened = await openCaseAsync({
      type: 'OrderIssue', orderId: made.order.id, description: 'an issue', customer: made.buyer,
    });
    const ord = await import('../../packages/server/src/plugins/product-ord/services/stages.js');
    // the acceptance is only asked for at a delivery stage of the pack's own stage model
    const model = await ord.stageModelAsync({ storeId: 1 });
    const delivery = model.stages.find((stage) => stage.isDeliveryStage === true);
    assert.ok(delivery, 'the pack has a delivery stage');
    await repository('Order').updateAsync({
      ...(await repository('Order').getByIdAsync(Number(made.order.id))), stage: delivery.code,
    });
    const refused = await withSettingsAsync({ 'ord.acceptanceenabled': true }, () => ord.recordAcceptanceAsync({ orderNumber: made.order.orderNumber }));
    assert.equal(refused.ok, false, 'ORD refuses the acceptance while a case is open');
    assert.equal(refused.messageKey, 'Ord.AcceptanceBlockedByDispute');
    await repository('DisputeCase').updateAsync({
      ...(await repository('DisputeCase').getByIdAsync(Number(opened.caseId))),
      status: CASE_STATE.Closed,
    });
    const open = await hasOpenCaseAsync({ orderId: made.order.id });
    assert.equal(open.hasOpenCase, false, 'once every case is closed false is returned');
  });

  test('AC-RET-007-02-04', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    const opened = await openCaseAsync({
      type: 'OrderIssue',
      orderId: made.order.id,
      itemIds: [made.item.id],
      description: 'an issue',
      customer: made.buyer,
    });
    const before = await repository('DisputeCase').getByIdAsync(Number(opened.caseId));
    const out = await flagWithdrawnListingAsync({
      productId: made.item.productId, reference: `withdrawal ${m}`,
    });
    assert.ok(out.flagged >= 1, 'the open cases of orders holding the product are flagged');
    assert.equal(out.statusChanged, false, 'no case status changes');
    assert.equal(out.remedyChanged, false, 'no remedy');
    assert.equal(out.refundChanged, false, 'and no refund');
    assert.equal(out.rule, 'BR-CAT-015');
    const after = await repository('DisputeCase').getByIdAsync(Number(opened.caseId));
    assert.equal(after.status, before.status);
    assert.equal(after.withdrawnListingReference, `withdrawal ${m}`, 'with the withdrawal reference');
    const log = await caseLogAsync(opened.caseId);
    assert.ok(log.some((l) => /listing/.test(l.step)), 'and a line in the case log');
  });
});

/* ======================================= PRD-RET-008 ================================== */

describe('PRD-RET-008 dispute service levels and escalation', () => {
  async function openIssueAsync(m, extra = {}) {
    const made = await paidOrderAsync(m);
    const opened = await openCaseAsync({
      type: 'OrderIssue',
      orderId: made.order.id,
      itemIds: [made.item.id],
      description: 'an issue to resolve',
      customer: made.buyer,
      ...extra,
    });
    assert.equal(opened.ok, true, JSON.stringify(opened).slice(0, 200));
    return { ...made, opened };
  }

  test('AC-RET-008-01-01', async () => {
    const m = mark();
    const policy = await saveSlaPolicyAsync({
      caseType: 'OrderIssue', metric: 'resolution', hours: 72, customer: await adminAsync(),
    });
    assert.equal(policy.ok, true, JSON.stringify(policy).slice(0, 200));
    assert.equal(policy.durationsStated, true, 'the durations are configured, not stated in source');
    assert.equal(policy.slaOwner, 'PRD-CRM-014', 'the timer lives in the SLA component');
    assert.equal(policy.rule, 'BR-RET-070');
    const made = await openIssueAsync(m);
    assert.ok(made.opened.dueTimeUtc, 'a case of that type gets a due time');
    const view = await caseViewAsync({ caseId: made.opened.caseId, customer: await supportAsync() });
    assert.equal(view.dueTimeUtc, made.opened.dueTimeUtc, 'shown on the case');
    const queue = await casesAsync({ status: CASE_STATE.Open });
    assert.ok(queue.some((c) => Number(c.id) === Number(made.opened.caseId)), 'and in the queue');
  });

  test('AC-RET-008-01-02', async () => {
    const m = mark();
    await saveSlaPolicyAsync({
      caseType: 'OrderIssue', metric: 'resolution', hours: 1, escalationAction: 'notify', system: true,
    });
    await saveEscalationLevelAsync({ level: 1, name: 'Support', assigneeRole: 'Support', system: true });
    await saveEscalationLevelAsync({
      level: 2, name: 'Support manager', assigneeRole: 'SupportManager', system: true,
    });
    const made = await openIssueAsync(m);
    const timer = await repository('CaseTimer')
      .getOneAsync((t) => Number(t.disputeCaseId) === Number(made.opened.caseId) && t.running === true);
    await repository('CaseTimer').updateAsync({
      ...timer, dueTimeUtc: new Date(Date.now() - HOUR).toISOString(),
    });
    const ran = await runSlaTaskAsync({});
    const row = ran.cases.find((c) => Number(c.caseId) === Number(made.opened.caseId));
    assert.ok(row, 'the case past its due time is found');
    assert.ok(row.escalatedTo, 'it is escalated one level');
    assert.equal(row.notified, true, 'the assignee and the next level are notified');
    const after = await repository('DisputeCase').getByIdAsync(Number(made.opened.caseId));
    assert.equal(after.breached, true, 'the case is marked Breached');
    const trail = await auditTrailAsync({ event: 'AUD-RET-008' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(made.opened.caseId)), 'and audited');
    await saveSlaPolicyAsync({
      caseType: 'OrderIssue', metric: 'resolution', hours: 72, escalationAction: 'notify', system: true,
    });
  });

  test('AC-RET-008-01-03', async () => {
    const m = mark();
    await saveSlaPolicyAsync({
      caseType: 'OrderIssue',
      metric: 'resolution',
      hours: 72,
      pauseWhenWaitingForCustomer: true,
      system: true,
    });
    const made = await openIssueAsync(m);
    const paused = await pauseForCustomerAsync({ caseId: made.opened.caseId, waiting: true });
    assert.equal(paused.paused, true, 'the timer pauses while the case waits for the customer');
    const timer = await repository('CaseTimer')
      .getOneAsync((t) => Number(t.disputeCaseId) === Number(made.opened.caseId) && t.running === true);
    await repository('CaseTimer').updateAsync({
      ...timer, pausedOnUtc: new Date(Date.now() - 2 * HOUR).toISOString(),
    });
    const resumed = await pauseForCustomerAsync({ caseId: made.opened.caseId, waiting: false });
    assert.equal(resumed.resumed, true, 'and resumes when the customer answers');
    assert.ok(resumed.pausedForMs > HOUR, 'with the waiting time added to the due time');
    assert.ok(new Date(resumed.dueTimeUtc) > new Date(timer.dueTimeUtc));
    // a policy that does not pause leaves the clock running
    await saveSlaPolicyAsync({
      caseType: 'OrderIssue',
      metric: 'resolution',
      hours: 72,
      pauseWhenWaitingForCustomer: false,
      system: true,
    });
    const other = await openIssueAsync(`${m}b`);
    const notPaused = await pauseForCustomerAsync({ caseId: other.opened.caseId, waiting: true });
    assert.equal(notPaused.paused, false);
    assert.equal(notPaused.policyPauses, false);
  });

  test('AC-RET-008-02-01', async () => {
    const m = mark();
    await saveIssueTypeAsync({ code: `urgent-${m}`, allowsCaseWithoutReturn: true, system: true });
    const rule = await saveTriageRuleAsync({
      issueTypeCode: `urgent-${m}`,
      orderValueAbove: 100,
      priority: 'High',
      queue: 'Escalations',
      customer: await adminAsync(),
    });
    assert.equal(rule.ok, true);
    const made = await paidOrderAsync(m, { price: 300, quantity: 2 });
    const opened = await openCaseAsync({
      type: 'OrderIssue',
      orderId: made.order.id,
      issueTypeCode: `urgent-${m}`,
      description: 'a costly order went wrong',
      customer: made.buyer,
    });
    assert.equal(opened.priority, 'High', 'the case gets the priority of the rule');
    assert.equal(opened.queue, 'Escalations', 'and its queue');
    const log = await caseLogAsync(opened.caseId);
    assert.ok(log.some((l) => l.step === 'triaged' && Number(l.detail.ruleId) === Number(rule.rule.id)),
      'and the rule applied is written to the case log');
    await repository('CaseTriageRule').deleteAsync(Number(rule.rule.id));
  });

  test('AC-RET-008-03-01', async () => {
    const m = mark();
    await saveIssueTypeAsync({ code: `external-${m}`, allowsCaseWithoutReturn: true, system: true });
    const made = await paidOrderAsync(m);
    const opened = await openCaseAsync({
      type: 'OrderIssue',
      orderId: made.order.id,
      issueTypeCode: `external-${m}`,
      description: 'this needs an outside body',
      evidenceDownloadIds: [],
      customer: made.buyer,
    });
    await postMessageAsync({
      caseId: opened.caseId, body: 'I am not satisfied', customer: made.buyer,
    });
    const notAllowed = await withSettingsAsync({ 'ret.externalescalationcategories': ['something-else'] }, async () => escalateExternallyAsync({
      caseId: opened.caseId, body: 'The ombudsman', customer: await supportManagerAsync(),
    }));
    assert.equal(notAllowed.ok, false, 'a category that is not configured is not escalated outside');
    const out = await withSettingsAsync({ 'ret.externalescalationcategories': [`external-${m}`] }, async () => escalateExternallyAsync({
      caseId: opened.caseId, body: 'The ombudsman', customer: await supportManagerAsync(),
    }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.status, CASE_STATE.EscalatedExternal, 'the case becomes EscalatedExternal');
    assert.match(out.caseFile.fileName, /\.zip$/, 'a case file is produced');
    assert.equal(out.caseFile.summary, true, 'with the summary');
    assert.ok(out.caseFile.log >= 1, 'the case log');
    assert.ok(out.caseFile.messages >= 1, 'and the messages');
    assert.match(out.caseFile.hash, /^[0-9a-f]{64}$/, 'its hash is recorded');
    assert.equal(out.rule, 'BR-RET-071');
    const trail = await auditTrailAsync({ event: 'AUD-RET-008' });
    assert.ok(trail.some((a) => a.after?.fileHash === out.caseFile.hash), 'and the export is audited');
  });

  test('AC-RET-008-03-02', async () => {
    const m = mark();
    await saveIssueTypeAsync({ code: `outcome-${m}`, allowsCaseWithoutReturn: true, system: true });
    const made = await paidOrderAsync(m);
    const opened = await openCaseAsync({
      type: 'OrderIssue',
      orderId: made.order.id,
      issueTypeCode: `outcome-${m}`,
      description: 'with the ombudsman',
      customer: made.buyer,
    });
    await withSettingsAsync({ 'ret.externalescalationcategories': [`outcome-${m}`] }, async () => escalateExternallyAsync({
      caseId: opened.caseId, body: 'The ombudsman', customer: await supportManagerAsync(),
    }));
    const out = await recordExternalOutcomeAsync({
      caseId: opened.caseId,
      outcome: 'the shopper was awarded a full refund',
      reference: `OMB-${m}`,
      customer: await supportManagerAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
    assert.equal(out.status, CASE_STATE.ClosedExternal, 'the case becomes ClosedExternal');
    assert.equal(out.outcome, 'the shopper was awarded a full refund', 'with the outcome');
    assert.equal(out.reference, `OMB-${m}`, 'and the reference recorded');
  });

  test('AC-RET-008-04-01', async () => {
    const m = mark();
    const first = await saveEscalationLevelAsync({
      category: `cat-${m}`, level: 1, name: `First ${m}`, assigneeRole: 'Support', customer: await adminAsync(),
    });
    const second = await saveEscalationLevelAsync({
      category: `cat-${m}`, level: 2, name: `Second ${m}`, assigneeRole: 'SupportManager', customer: await adminAsync(),
    });
    assert.equal(first.ok, true);
    assert.match(second.malawiPostLevels, /Complaints and ADR Policy/, 'the Malawi Post levels are not provided');
    assert.equal(second.label, 'Prototype default - decision T-MISS pending');
    await saveIssueTypeAsync({ code: `cat-${m}`, allowsCaseWithoutReturn: true, system: true });
    const made = await paidOrderAsync(m);
    const opened = await openCaseAsync({
      type: 'OrderIssue',
      orderId: made.order.id,
      issueTypeCode: `cat-${m}`,
      description: 'an issue of that category',
      customer: made.buyer,
    });
    const once = await escalateCaseAsync({ caseId: opened.caseId, customer: await supportAsync() });
    assert.equal(once.level, `First ${m}`, 'the case moves to the first configured level');
    const twice = await escalateCaseAsync({ caseId: opened.caseId, customer: await supportAsync() });
    assert.equal(twice.level, `Second ${m}`, 'and then to the next');
  });

  test('AC-RET-008-05-01', async () => {
    const m = mark();
    await saveSlaPolicyAsync({
      caseType: 'ReturnDispute',
      metric: 'resolution',
      hours: 1,
      escalationAction: 'raise priority',
      system: true,
    });
    const made = await paidOrderAsync(m);
    const opened = await openCaseAsync({
      type: 'ReturnDispute',
      orderId: made.order.id,
      vendorId: made.seller.vendorId,
      description: 'the standard was missed',
      customer: made.buyer,
    });
    const timer = await repository('CaseTimer')
      .getOneAsync((t) => Number(t.disputeCaseId) === Number(opened.caseId) && t.running === true);
    await repository('CaseTimer').updateAsync({
      ...timer, dueTimeUtc: new Date(Date.now() - HOUR).toISOString(),
    });
    const ran = await runSlaTaskAsync({});
    const row = ran.cases.find((c) => Number(c.caseId) === Number(opened.caseId));
    assert.ok(row, 'a missed standard is acted on');
    assert.equal(row.action, 'raise priority', 'with the configured escalation action');
    assert.equal(ran.slaOwner, 'PRD-CRM-014');
  });
});

/* ======================================= PRD-RET-009 ================================== */

describe('PRD-RET-009 case retention and reports', () => {
  test('AC-RET-009-01-01', async () => {
    const types = await recordTypesAsync();
    for (const code of ['ret.returndata', 'ret.disputecases', 'ret.casemessages', 'ret.evidencedownloads']) {
      const row = types.find((t) => t.code === code);
      assert.ok(row, `${code} is a PLT-020 record type`);
      assert.equal(row.owningModule, 'Product.RET');
    }
    const returns = types.find((t) => t.code === 'ret.returndata');
    assert.equal(returns.entity, 'ReturnRequest');
    assert.equal(returns.hasHoldCheck, true, 'an open return is never purged');
    const cases = types.find((t) => t.code === 'ret.disputecases');
    assert.equal(cases.entity, 'DisputeCase');
    assert.equal(cases.hasHoldCheck, true, 'nor an open case');
    const { recordTypeAsync } = await import('../../packages/server/src/plugins/product-plt/services/retention.js');
    const descriptor = await recordTypeAsync('ret.disputecases');
    const open = await descriptor.holdCheck({ status: CASE_STATE.Open });
    assert.equal(open.held, true);
    const closed = await descriptor.holdCheck({ status: CASE_STATE.Closed });
    assert.equal(closed.held, false, 'a closed case may be purged by the rule');
    const held = await descriptor.holdCheck({ status: CASE_STATE.Closed, legalHold: true });
    assert.equal(held.held, true, 'unless it carries a legal hold');
  });

  test('AC-RET-009-02-01', async () => {
    const m = mark();
    const made = await paidOrderAsync(m);
    await submitReturnAsync({
      orderId: made.order.id,
      lines: [{ orderItemId: made.item.id, quantity: 1 }],
      reasonId: (await reasonAsync()).id,
      actionId: (await actionAsync()).id,
      customer: made.buyer,
    });
    const opened = await openCaseAsync({
      type: 'OrderIssue', orderId: made.order.id, description: 'an issue', customer: made.buyer,
    });
    await repository('DisputeCase').updateAsync({
      ...(await repository('DisputeCase').getByIdAsync(Number(opened.caseId))),
      status: CASE_STATE.Closed,
      outcome: 'resolved',
      closedOnUtc: new Date().toISOString(),
    });
    const denied = await reportAsync({ customer: made.buyer });
    assert.equal(denied.denied, true, 'the report permission is needed');
    assert.equal(denied.permission, 'Returns.Core.Reports.View');
    const out = await reportAsync({
      from: '2000-01-01', to: '2100-01-01', customer: await adminAsync(),
    });
    assert.equal(out.ok, true);
    assert.ok(typeof out.returnRate === 'number', 'the report shows the return rate');
    assert.match(out.returnRateDefinition, /Proposed/);
    assert.ok(Object.keys(out.returnsByReason).length >= 1, 'returns by reason code');
    assert.ok(Object.keys(out.casesByReason).length >= 1, 'cases by reason');
    assert.ok(out.resolutionTimeHours !== undefined, 'the resolution time');
    assert.ok(Object.keys(out.outcomes).length >= 1, 'and the outcomes');
    assert.match(out.excel, /measure,value/, 'and it can be exported');
    assert.equal(out.exportable, true);
  });

  test('AC-RET-009-02-02', async () => {
    const m = mark();
    const quiet = await withSettingsAsync({ 'ret.reportperioddays': undefined }, async () => runReportTaskAsync({}));
    assert.equal(quiet.generated, false, 'with no period configured nothing is generated');
    assert.equal(quiet.periodStated, false);
    assert.equal(quiet.setting, 'ret.reportperioddays');
    const out = await withSettingsAsync({ 'ret.reportperioddays': 30 }, async () => runReportTaskAsync({}));
    assert.equal(out.generated, true, 'at the end of the period the report is generated');
    assert.ok(out.downloadId, 'and stored for download');
    const stored = await repository('ReturnReport').getByIdAsync(Number(out.report.id));
    assert.ok(stored.from && stored.to, 'with the period it covers');
    assert.ok(m);
  });
});

/* ======================================= PRD-RET-011 ================================== */

describe('PRD-RET-011 buyer and seller mediation', () => {
  async function disputeAsync(m) {
    const made = await paidOrderAsync(m);
    const opened = await openCaseAsync({
      type: 'ReturnDispute',
      orderId: made.order.id,
      vendorId: made.seller.vendorId,
      description: 'the seller and I disagree',
      customer: made.buyer,
    });
    assert.equal(opened.ok, true, JSON.stringify(opened).slice(0, 200));
    return { ...made, opened };
  }

  test('AC-RET-011-01-01', async () => {
    const m = mark();
    const made = await disputeAsync(m);
    const out = await postMessageAsync({
      caseId: made.opened.caseId,
      body: 'The item was damaged when it arrived.',
      attachments: [{ fileName: `photo-${m}.pdf`, bytes: pdfBytes('a photograph') }],
      customer: made.buyer,
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.message.sender, made.buyer.email, 'the message is stored with its sender');
    assert.ok(out.message.at, 'and its time');
    assert.equal(out.attachments, 1, 'with its attachment');
    assert.equal(out.attachmentsCheckedBy, 'PRD-ADM-008');
    assert.equal(out.otherPartyNotified, true, 'and the seller is notified');
    const asSeller = await caseMessagesAsync({ caseId: made.opened.caseId, customer: made.seller });
    assert.ok(asSeller.messages.some((x) => x.body === 'The item was damaged when it arrived.'),
      'the seller sees it');
    const asStaff = await caseMessagesAsync({
      caseId: made.opened.caseId, customer: await supportAsync(),
    });
    assert.ok(asStaff.messages.length >= 1, 'and so does client staff');
  });

  test('AC-RET-011-02-01', async () => {
    const m = mark();
    const made = await disputeAsync(m);
    const reply = await postMessageAsync({
      caseId: made.opened.caseId,
      body: 'We sent the item in good condition.',
      customer: made.seller,
    });
    assert.equal(reply.ok, true, JSON.stringify(reply).slice(0, 200));
    const asBuyer = await caseMessagesAsync({ caseId: made.opened.caseId, customer: made.buyer });
    assert.ok(asBuyer.messages.some((x) => x.body === 'We sent the item in good condition.'),
      'the shopper sees the reply');
    const stranger = await repository('Customer').insertAsync({
      email: `nobody-${m}@example.com`, active: true, roles: ['Registered'],
    });
    const refused = await caseMessagesAsync({ caseId: made.opened.caseId, customer: stranger });
    assert.equal(refused.ok, false, 'anyone else cannot read the thread');
    assert.equal(refused.denied, true);
    assert.equal(refused.rule, 'BR-RET-063');
    const cannotPost = await postMessageAsync({
      caseId: made.opened.caseId, body: 'let me in', customer: stranger,
    });
    assert.equal(cannotPost.denied, true, 'nor post to it');
  });

  test('AC-RET-011-03-01', async () => {
    const m = mark();
    const made = await disputeAsync(m);
    const posted = await postMessageAsync({
      caseId: made.opened.caseId, body: 'something rude about the seller', customer: made.buyer,
    });
    const noReason = await moderateMessageAsync({
      messageId: posted.message.id, action: 'hide', customer: await supportAsync(),
    });
    assert.equal(noReason.ok, false, 'hiding a message carries a reason');
    const hidden = await moderateMessageAsync({
      messageId: posted.message.id,
      action: 'hide',
      reason: 'it breaks the rules of the shop',
      customer: await supportAsync(),
    });
    assert.equal(hidden.ok, true, JSON.stringify(hidden).slice(0, 200));
    assert.equal(hidden.hidden, true);
    assert.equal(hidden.originalKept, true, 'the original is kept in the case record');
    const asParty = await caseMessagesAsync({ caseId: made.opened.caseId, customer: made.seller });
    const row = asParty.messages.find((x) => x.hidden === true);
    assert.equal(row.messageKey, 'Ret.MessageHidden', 'the parties see the hidden notice instead');
    assert.match(row.body, /hidden by a moderator/);
    const asStaff = await caseMessagesAsync({
      caseId: made.opened.caseId, customer: await supportAsync(),
    });
    assert.ok(asStaff.messages.some((x) => x.body === 'something rude about the seller'),
      'and staff still see the original');
    const trail = await auditTrailAsync({ event: 'AUD-RET-009' });
    assert.ok(trail.some((a) => Number(a.entityId) === Number(posted.message.id)), 'the action is audited');
  });

  test('AC-RET-011-03-02', async () => {
    const m = mark();
    const made = await disputeAsync(m);
    const held = await withSettingsAsync({ 'ret.casemessagepremoderation': true }, async () => postMessageAsync({
      caseId: made.opened.caseId, body: 'please look at this', customer: made.buyer,
    }));
    assert.equal(held.held, true, 'the message is held until staff release it');
    assert.equal(held.preModerationStated, true);
    assert.equal(held.setting, 'ret.casemessagepremoderation');
    const asSeller = await caseMessagesAsync({ caseId: made.opened.caseId, customer: made.seller });
    assert.equal(asSeller.messages.some((x) => x.body === 'please look at this'), false,
      'the other party does not see it yet');
    const released = await moderateMessageAsync({
      messageId: held.message.id, action: 'release', customer: await supportAsync(),
    });
    assert.equal(released.ok, true);
    const after = await caseMessagesAsync({ caseId: made.opened.caseId, customer: made.seller });
    assert.ok(after.messages.some((x) => x.body === 'please look at this'), 'once released they do');
  });

  test('AC-RET-011-03-03', async () => {
    const m = mark();
    const made = await disputeAsync(m);
    const out = await joinAsMediatorAsync({
      caseId: made.opened.caseId,
      outcome: 'both sides are partly right',
      reasons: 'the packaging was weak and the courier was rough',
      remedy: 'refund',
      amount: 50,
      customer: await supportAsync(),
    });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.mediator, 'support@example.com', 'the mediator is recorded');
    assert.equal(out.status, CASE_STATE.RemedyProposed, 'and the decision follows the remedy flow');
    assert.equal(out.followsRemedyFlow, 'PRD-RET-007');
    const log = await caseLogAsync(made.opened.caseId);
    assert.ok(log.some((l) => l.step === 'a mediator joined'));
    const accepted = await decideRemedyAsync({
      caseId: made.opened.caseId, decision: 'accept', customer: made.buyer,
    });
    assert.equal(accepted.ok, true, 'the customer accepts as in RET-007');
  });

  test('AC-RET-011-03-04', async () => {
    const m = mark();
    await saveIssueTypeAsync({ code: `thread-${m}`, allowsCaseWithoutReturn: true, system: true });
    const made = await paidOrderAsync(m);
    const opened = await openCaseAsync({
      type: 'BuyerSellerDispute',
      orderId: made.order.id,
      vendorId: made.seller.vendorId,
      issueTypeCode: `thread-${m}`,
      description: 'we disagree',
      customer: made.buyer,
    });
    const first = await postMessageAsync({
      caseId: opened.caseId, body: 'the first message', customer: made.buyer,
    });
    const rude = await postMessageAsync({
      caseId: opened.caseId, body: 'the hidden message', customer: made.buyer,
    });
    await moderateMessageAsync({
      messageId: rude.message.id, action: 'hide', reason: 'it breaks the rules', customer: await supportAsync(),
    });
    const out = await withSettingsAsync({ 'ret.externalescalationcategories': [`thread-${m}`] }, async () => escalateExternallyAsync({
      caseId: opened.caseId, body: 'The ombudsman', customer: await supportManagerAsync(),
    }));
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.caseFile.messages, 2, 'the whole thread is in the case file');
    assert.equal(out.caseFile.hiddenMessagesIncluded, true, 'including the hidden message');
    const file = await repository('CaseFile')
      .getOneAsync((f) => Number(f.disputeCaseId) === Number(opened.caseId));
    assert.ok(file.contents.messages.some((x) => x.moderation === 'it breaks the rules'),
      'and the moderation action with it');
    assert.ok(first.message.id);
  });
});
