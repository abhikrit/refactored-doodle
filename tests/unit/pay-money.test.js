// Money in and out: PRD-PAY-013 receipts (4 ACs), PRD-PAY-014 reconciliation (5),
// PRD-PAY-015 fees (6), PRD-PAY-016 refunds (12), PRD-PAY-017 chargebacks (4) and
// PRD-PAY-018 risk controls (11). One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { addEntryAsync, changeEntryAsync } from '../../packages/server/src/plugins/product-sel/services/lists.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { publishedEvents } from '../../packages/server/src/core/events.js';
import { registerProvider, extensionRegister, runActionFilters } from '../../packages/server/src/core/providers.js';
import { saveCredentialAsync } from '../../packages/server/src/plugins/product-pay/services/connector.js';
import { methodsForCheckoutAsync } from '../../packages/server/src/plugins/product-pay/services/routing.js';
import {
  attemptsForOrderAsync, transitionAsync, TX,
} from '../../packages/server/src/plugins/product-pay/services/transactions.js';
import { providerCallbackAsync } from '../../packages/server/src/plugins/product-pay/services/mobile-money.js';
import { issueInstructionsAsync } from '../../packages/server/src/plugins/product-pay/services/bank-transfer.js';
import {
  saveScheduleAsync, feeForAsync, orderFeeLinesAsync, scheduleInForceAsync, feeTaxableAsync,
  FEE_SCOPE, FEE_BASIS,
} from '../../packages/server/src/plugins/product-pay/services/fees.js';
import {
  runReconciliationAsync, resolveExceptionAsync, reconciliationViewAsync, generateDailyFileAsync,
  dailyFileContentAsync, compareSettlementBatchesAsync, classifyLineAsync, RECONCILIATION_CLASS,
} from '../../packages/server/src/plugins/product-pay/services/reconciliation.js';
import {
  requestRefundAsync, approveRefundAsync, rejectRefundAsync, approvalQueueAsync,
  refundsForCustomerAsync, proportionalAdjustmentAsync, checkLimitsAsync, sendToProviderAsync,
  completeRefundAsync, failRefundAsync, refundsAsync, approvalThresholdAsync,
  nativeActionFilterAsync, NATIVE_PAYMENT_ACTIONS, REFUND_STATE, REFUND_COMPONENT,
} from '../../packages/server/src/plugins/product-pay/services/refunds.js';
import {
  openCaseAsync, recordOutcomeAsync, remindDeadlinesAsync, casesAsync, CHARGEBACK_STATE, SM_PAY_05,
} from '../../packages/server/src/plugins/product-pay/services/chargebacks.js';
import {
  saveRuleAsync as saveRiskRuleAsync, setRuleActiveAsync as setRiskRuleActiveAsync,
  restoreVersionAsync, riskValidatorAsync, recordPlacementFlagsAsync, flagsAsync, reviewFlagAsync,
  restrictionForAsync, registerHoldProvider, clearPendingFlags, rulesAsync as riskRulesAsync,
  RULE_TYPE, RULE_ACTION, CONTROLLED_CONFIGURATION, ORD_HOLD_CONTRACT,
} from '../../packages/server/src/plugins/product-pay/services/risk.js';
import {
  sendReceiptAsync, payEventCodesRegistered, sendPayEventAsync, PAY_EVENT_CODES,
  PAY_MESSAGE_TEMPLATE,
} from '../../packages/server/src/plugins/product-pay/services/receipts.js';
import { clearPlacementInterval } from '../../packages/server/src/plugins/product-chk/services/resilience.js';
import { mockRegistry, messageGateways, setMockHealth } from '@product/mocks';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

const MOBILE = 'Payments.TnmMpamba';
const BANK = 'Payments.BankTransfer';
const COD = 'Payments.CashOnDelivery';

let n = 0;
async function signedInAsync(label, extra = {}) {
  n += 1;
  const customer = await createCustomerAsync({
    email: `money-${n}@example.com`,
    firstName: 'Money',
    lastName: 'Shopper',
    roles: ['Registered'],
    phone: `+2659961${1000 + n}`,
    ...extra,
  });
  const sessionId = `${label}-${customer.id}`;
  await api.post('/api/identity/sign-in', { email: customer.email, password: 'demo' }, sessionId);
  clearPlacementInterval(customer.id);
  return { customer, sessionId };
}

async function productAsync() {
  const quotas = await repository('Quota').getAllAsync((q) => q.scope === 'product');
  const reserved = new Set(quotas.map((q) => String(q.refId)));
  const rows = await repository('Product').getAllAsync((p) => p.published === true && !p.deleted
    && p.isShipEnabled !== false && p.vendorId && !reserved.has(String(p.id))
    && !(p.limitedToCustomerRoles?.length > 0));
  return rows[0];
}

/** A placed and paid order, so the money can then be sent back. */
async function paidOrderAsync(label, systemName = MOBILE, quantity = 1) {
  const product = await productAsync();
  const { sessionId, customer } = await signedInAsync(label);
  await api.post('/api/checkout-area/cart/items', { productId: product.id, quantity }, sessionId);
  const placed = await api.post('/api/checkout-area/checkout/confirm', {
    paymentMethodSystemName: systemName,
    termsAccepted: true,
    paymentData: { phone: '265880000001' },
  }, sessionId);
  assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? placed.message ?? 'the order was placed');
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === placed.orders[0].orderNumber);
  const attempts = await attemptsForOrderAsync(order);
  const transaction = attempts[0];
  if (systemName === MOBILE) {
    await saveCredentialAsync({ systemName: MOBILE, key: 'callbacktoken', value: 'money-token', storeId: 1 });
    await providerCallbackAsync({
      systemName: MOBILE, providerRef: transaction.providerRef, token: 'money-token', storeId: 1,
    });
  }
  const paid = await repository('Order').getByIdAsync(order.id);
  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id));
  return {
    order: paid, transaction, items, customer, sessionId, product,
  };
}

async function withSettingAsync(key, value, fn, storeId = 1) {
  const before = await getSettingAsync(key, storeId);
  await saveSettingAsync(key, value, storeId);
  try { return await fn(); } finally {
    if (before === undefined) await deleteSettingAsync(key, storeId);
    else await saveSettingAsync(key, before, storeId);
  }
}

/* ======================================================= PRD-PAY-013 receipts ========== */

describe('PRD-PAY-013 the receipt a shopper keeps', () => {
  test('AC-PAY-013-01-01', async () => {
    // "the receipt is sent on the channels configured for the event in TRK-005 and allowed by the
    //  customer's preferences, default the native OrderPaid email plus one SMS ...; PAY sends no
    //  SMS of its own and no second email is sent"
    // the receipt goes out when the payment succeeds: the PAY consumer of the native
    // OrderPaidEvent asks TRK-005 for it, and sends nothing itself
    const { order } = await paidOrderAsync('receipt', MOBILE);
    const deliveries = await deliveriesAsync({});
    const forOrder = deliveries.filter((d) => (d.tokens?.['Order.OrderNumber'] ?? null) === order.orderNumber
      && d.definitionKey === 'OrderPaid.CustomerNotification');
    assert.ok(forOrder.length >= 2, 'the receipt went out on the channels of the definition');
    const emails = forOrder.filter((d) => d.channel === 'email');
    const sms = forOrder.filter((d) => d.channel === 'sms');
    assert.equal(emails.length, 1, 'exactly one e-mail receipt, the native OrderPaid one');
    assert.equal(sms.length, 1, 'and one SMS');
    assert.equal(sms[0].status, 'Sent');

    // asking a second time changes nothing: at most one message per occurrence and channel
    const again = await sendReceiptAsync({ order, storeId: 1, gateways: messageGateways });
    assert.equal(again.paySentNothingItself, true);
    assert.equal(again.sentThrough, 'PRD-TRK-005');
    assert.equal(again.template, 'OrderPaid.CustomerNotification');
    assert.equal(again.rule, 'BR-PAY-160');
    const afterwards = (await deliveriesAsync({}))
      .filter((d) => (d.tokens?.['Order.OrderNumber'] ?? null) === order.orderNumber
        && d.definitionKey === 'OrderPaid.CustomerNotification' && d.channel === 'email');
    assert.equal(afterwards.length, 1, 'no second e-mail is sent');
  });

  test('AC-PAY-013-01-02', async () => {
    // "the shopper has no mobile number ... only email is sent and the skip is logged"
    const customer = await createCustomerAsync({
      email: 'receipt-no-phone@example.com', firstName: 'No', lastName: 'Phone', roles: ['Registered'], phone: null,
    });
    const order = await repository('Order').insertAsync({
      orderNumber: 'RCPT-NOPHONE-1',
      customerId: customer.id,
      customerEmail: customer.email,
      customerName: 'No Phone',
      total: 500,
      currency: 'MWK',
      paymentStatus: 'Paid',
      paymentMethodSystemName: MOBILE,
      storeId: 1,
      placedOnUtc: new Date().toISOString(),
    });
    const sent = await sendReceiptAsync({ order, storeId: 1, gateways: messageGateways });
    assert.equal(sent.smsSkipped, true);
    assert.equal(sent.channels.includes('sms'), false, 'no SMS is attempted');
    assert.ok(sent.channels.includes('email'), 'the e-mail still goes');
    const logs = await repository('Log').getAllAsync((l) => l.feature === 'PRD-PAY-013');
    assert.ok(
      logs.some((l) => l.shortMessage.includes('no mobile number') && l.shortMessage.includes(order.orderNumber)),
      'and the skip is logged',
    );
  });

  test('AC-PAY-013-01-03', async () => {
    // "SMS delivery fails ... the failure is logged; email is unaffected"
    const customer = await createCustomerAsync({
      email: 'receipt-sms-fails@example.com', firstName: 'Sms', lastName: 'Fails', roles: ['Registered'], phone: '+265996777777',
    });
    const order = await repository('Order').insertAsync({
      orderNumber: 'RCPT-SMSFAIL-1',
      customerId: customer.id,
      customerEmail: customer.email,
      customerName: 'Sms Fails',
      total: 500,
      currency: 'MWK',
      paymentStatus: 'Paid',
      paymentMethodSystemName: MOBILE,
      storeId: 1,
      placedOnUtc: new Date().toISOString(),
    });
    setMockHealth('Sms.Gateway', 'failing');
    try {
      const sent = await sendReceiptAsync({ order, storeId: 1, gateways: messageGateways });
      assert.equal(sent.ok, true);
      assert.ok(sent.sms.some((m) => ['Failed', 'Refused'].includes(m.status)), 'the SMS did not go');
      assert.ok(sent.email, 'the e-mail is unaffected');
      assert.equal(sent.email.status, 'Pending', 'it is queued for sending as usual');
      assert.ok(sent.smsFailuresLogged >= 1);
      const logs = await repository('Log').getAllAsync((l) => l.feature === 'PRD-PAY-013');
      assert.ok(logs.some((l) => l.shortMessage.includes('SMS receipt') && l.shortMessage.includes('not delivered')));
    } finally {
      setMockHealth('Sms.Gateway', 'healthy');
    }
  });

  test('AC-PAY-013-01-04', async () => {
    // "PAY registers each PAY event code of section 13 through IC-TRK-04 RegisterEventCode with
    //  its default channels and the default text of the message key of the same name; a PAY send
    //  with a code that is not registered is refused by TRK and logged"
    const codes = await api.get('/api/payments/receipts/event-codes', SESSIONS.finance);
    assert.equal(codes.codes.length, PAY_EVENT_CODES.length);
    for (const entry of payEventCodesRegistered()) {
      assert.equal(entry.registered, true, `${entry.code} is registered`);
      assert.ok(entry.defaultText, `${entry.code} carries the default text of its message key`);
      assert.ok(entry.channels.length >= 1);
    }
    assert.equal(codes.template.name, PAY_MESSAGE_TEMPLATE.name);
    assert.match(codes.template.sentThrough, /IWorkflowMessageService/);

    const refused = await sendPayEventAsync({ code: 'Pay.NotRegistered', to: 'finance@example.com' });
    assert.equal(refused.ok, false);
    assert.equal(refused.refusedByTrk, true);
    assert.equal(refused.logged, true);
    const logs = await repository('Log').getAllAsync((l) => l.feature === 'PRD-PAY-013');
    assert.ok(logs.some((l) => l.shortMessage.includes('Pay.NotRegistered')));
  });
});

/* ================================================== PRD-PAY-014 reconciliation ========= */

describe('PRD-PAY-014 the statement against the shop', () => {
  test('AC-PAY-014-01-01', async () => {
    // "each line is classed Matched, Unmatched - platform only, Unmatched - provider only, or
    //  Timing difference (BR-PAY-060)"
    const { order } = await paidOrderAsync('recon-classes', BANK);
    const instructions = await issueInstructionsAsync({ orderNumber: order.orderNumber, storeId: 1 });
    const run = await runReconciliationAsync({
      provider: 'Bank.Statements',
      lines: [
        { reference: instructions.reference, amount: order.total },
        { reference: instructions.reference, amount: Number(order.total) + 5 },
        { reference: 'BT-QQQQQQQQQQ0', amount: 400 },
      ],
      statementDate: new Date().toISOString().slice(0, 10),
      storeId: 1,
    });
    assert.equal(run.ok, true);
    assert.deepEqual(Object.keys(run.classes).sort(), Object.values(RECONCILIATION_CLASS).sort());
    assert.equal(run.lines[0].class, RECONCILIATION_CLASS.matched);
    assert.equal(run.lines[0].orderMarkedPaid, true);
    assert.equal(run.lines[1].class, RECONCILIATION_CLASS.providerOnly, 'the amount differs');
    assert.equal(run.lines[2].class, RECONCILIATION_CLASS.providerOnly, 'the reference is unknown');
    assert.ok(run.classes[RECONCILIATION_CLASS.platformOnly] >= 1, 'payments the statement never mentioned');
    assert.equal(run.rule, 'BR-PAY-060');

    // a provider that settles a day later than the shop recorded it is a timing difference
    const pending = await paidOrderAsync('recon-timing', BANK);
    const later = await issueInstructionsAsync({ orderNumber: pending.order.orderNumber, storeId: 1 });
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const verdict = await classifyLineAsync({
      line: { reference: later.reference, amount: pending.order.total },
      statementDate: tomorrow,
    });
    assert.equal(verdict.class, RECONCILIATION_CLASS.timing);
  });

  test('AC-PAY-014-01-02', async () => {
    // "they can filter and resolve each exception with a mandatory note; every resolution is
    //  audited (AUD-PAY-005)"
    const run = await runReconciliationAsync({
      lines: [{ reference: 'BT-WWWWWWWWWW0', amount: 123 }], storeId: 1,
    });
    const exception = run.lines.find((l) => !l.matched);
    assert.ok(exception, 'there is an exception to resolve');

    const noNote = await resolveExceptionAsync({ lineId: exception.lineId, note: '', storeId: 1 });
    assert.equal(noNote.ok, false);
    assert.equal(noNote.noteRequired, true);

    const resolved = await resolveExceptionAsync({
      lineId: exception.lineId, note: 'the provider sent a duplicate line; confirmed with the bank', actor: 'finance@example.com', storeId: 1,
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.audited, 'AUD-PAY-005');
    assert.match(resolved.line.resolutionNote, /duplicate line/);
    const trail = await auditTrailAsync({ event: 'AUD-PAY-005' });
    assert.ok(trail.some((e) => Number(e.entityId) === Number(exception.lineId)));

    // the screen can filter: by class and to the open exceptions only
    const open = await reconciliationViewAsync({ onlyOpen: true, storeId: 1 });
    assert.equal(open.lines.some((l) => Number(l.id) === Number(exception.lineId)), false, 'a resolved line is not open');
    const byClass = await reconciliationViewAsync({ cls: RECONCILIATION_CLASS.matched, storeId: 1 });
    assert.ok(byClass.lines.every((l) => l.class === RECONCILIATION_CLASS.matched));
  });

  test('AC-PAY-014-01-03', async () => {
    // "a provider has no statement API ... finance staff upload the provider file, then the same
    //  matching runs"
    const { order } = await paidOrderAsync('recon-upload', BANK);
    const instructions = await issueInstructionsAsync({ orderNumber: order.orderNumber, storeId: 1 });
    const uploaded = await runReconciliationAsync({
      provider: 'Payments.TnmMpamba',
      lines: [{ reference: instructions.reference, amount: order.total }],
      storeId: 1,
    });
    assert.equal(uploaded.ok, true);
    assert.equal(uploaded.source, 'upload');
    assert.equal(uploaded.lines[0].class, RECONCILIATION_CLASS.matched, 'the same matching runs');

    // and a provider whose adapter cannot produce a statement says so, with the manual path
    const noApi = await runReconciliationAsync({ provider: 'Payments.CashAtOutlet', storeId: 1 });
    assert.equal(noApi.ok, false);
    assert.equal(noApi.notSupported, true);
    assert.equal(noApi.uploadInstead, true);
    assert.match(noApi.manualPath, /statement file/);
  });

  test('AC-PAY-014-01-04', async () => {
    // "provider-settled amounts are compared with the batch totals per seller; differences are
    //  listed as exceptions"
    const none = await compareSettlementBatchesAsync({ storeId: 1 });
    assert.equal(none.batches, 0);
    assert.match(none.note, /SEL-017 owns them/);

    const batch = await repository('SettlementBatch').insertAsync({
      vendorId: 201, total: 1000, status: 'Settled', createdOnUtc: new Date().toISOString(),
    });
    const agreeing = await repository('SettlementBatch').insertAsync({
      vendorId: 202, total: 250, status: 'Settled', createdOnUtc: new Date().toISOString(),
    });
    await repository('PaymentSplit').insertAsync({
      orderItemId: 0, sellerShare: 900, settlementBatchId: batch.id,
    });
    await repository('PaymentSplit').insertAsync({
      orderItemId: 0, sellerShare: 250, settlementBatchId: agreeing.id,
    });
    try {
      const compared = await compareSettlementBatchesAsync({ storeId: 1 });
      assert.equal(compared.batches, 2);
      const difference = compared.differences.find((d) => Number(d.batchId) === Number(batch.id));
      assert.ok(difference, 'the difference is listed');
      assert.equal(difference.batchTotal, 1000);
      assert.equal(difference.settledInPay, 900);
      assert.equal(difference.difference, 100);
      assert.equal(compared.comparisons.find((c) => Number(c.batchId) === Number(agreeing.id)).agrees, true);
      const lines = await reconciliationViewAsync({ storeId: 1 });
      assert.ok(lines.lines.some((l) => Number(l.settlementBatchId ?? 0) === Number(batch.id)));
      assert.equal(compared.owner, 'PRD-SEL-017');
    } finally {
      await repository('SettlementBatch').deleteAsync(batch.id);
      await repository('SettlementBatch').deleteAsync(agreeing.id);
    }
  });

  test('AC-PAY-014-02-01', async () => {
    // "a daily reconciliation file is generated in the configured format and kept for download"
    const { order } = await paidOrderAsync('recon-file', BANK);
    const instructions = await issueInstructionsAsync({ orderNumber: order.orderNumber, storeId: 1 });
    const today = new Date().toISOString().slice(0, 10);
    await runReconciliationAsync({
      lines: [{ reference: instructions.reference, amount: order.total, date: today }],
      statementDate: today,
      storeId: 1,
    });

    const unset = await generateDailyFileAsync({ date: today, storeId: 1 });
    assert.equal(unset.ok, true);
    assert.equal(unset.formatNotStatedInSource, true, 'the format is a client value, not stated');
    assert.equal(unset.format, 'csv');
    assert.ok(unset.lines >= 1);
    assert.equal(unset.keptForDownload, true);

    await withSettingAsync('pay.reconciliation.fileformat', 'json', async () => {
      const asJson = await generateDailyFileAsync({ date: today, storeId: 1 });
      assert.equal(asJson.format, 'json');
      assert.equal(asJson.formatNotStatedInSource, false);
      const kept = await dailyFileContentAsync(asJson.fileId);
      assert.equal(kept.ok, true);
      const parsed = JSON.parse(kept.file.content);
      assert.ok(Array.isArray(parsed) && parsed.length >= 1);
      assert.match(kept.file.downloadThrough, /PRD-SEC-002/);
    });

    const files = await api.get('/api/payments/admin/reconciliation/daily-files', SESSIONS.finance);
    assert.ok(files.length >= 2, 'the files are kept for download');
    assert.equal(files[0].content, undefined, 'the list does not carry the content');
  });
});

/* ========================================================== PRD-PAY-015 fees =========== */

describe('PRD-PAY-015 the fee a method carries', () => {
  test('AC-PAY-015-01-01', async () => {
    // "the fee is shown before payment and added to the order total; its taxability follows
    //  TaxSettings.PaymentMethodAdditionalFeeIsTaxable"
    const saved = await saveScheduleAsync({
      scope: FEE_SCOPE.method, methodSystemName: MOBILE, basis: FEE_BASIS.fixed, value: 75, storeId: 1,
    });
    assert.equal(saved.ok, true);
    try {
      const offer = await methodsForCheckoutAsync({ storeId: 1, total: 10000 });
      const method = offer.available.find((m) => m.systemName === MOBILE);
      assert.equal(method.additionalFee, 75, 'the fee is shown before payment');
      assert.match(method.feeSource, /fee schedule version 1/);
      assert.equal(method.feeTaxable, await feeTaxableAsync(1));

      const { sessionId } = await signedInAsync('fee-total');
      const product = await productAsync();
      await api.post('/api/checkout-area/cart/items', { productId: product.id, quantity: 1 }, sessionId);
      const totals = await api.get(`/api/checkout-area/checkout/totals?paymentMethodSystemName=${MOBILE}`, sessionId);
      assert.equal(totals.paymentFee, 75, 'and added to the order total');
      assert.equal(
        Number(totals.total.toFixed(2)),
        Number((totals.subtotal + totals.deliveryFee + totals.paymentFee + totals.checkoutAttributeFee + totals.tax).toFixed(2)),
      );

      // a percentage fee is the same mechanism
      const percent = await saveScheduleAsync({
        scope: FEE_SCOPE.method, methodSystemName: 'Payments.Card', basis: FEE_BASIS.percent, value: 2.5, storeId: 1,
      });
      const card = await feeForAsync({ methodSystemName: 'Payments.Card', amount: 1000, storeId: 1 });
      assert.equal(card.fee, 25);
      await repository('PaymentFeeSchedule').deleteAsync(percent.schedule.id);
    } finally {
      await repository('PaymentFeeSchedule').deleteAsync(saved.schedule.id);
    }
  });

  test('AC-PAY-015-02-01', async () => {
    // "a new fee schedule version is saved with a future effective date ... the previous version
    //  applies; the order records the version used (BR-PAY-070)"
    const first = await saveScheduleAsync({
      scope: FEE_SCOPE.method, methodSystemName: MOBILE, basis: FEE_BASIS.fixed, value: 50,
      effectiveFromUtc: new Date(Date.now() - 86400000).toISOString(), storeId: 1,
    });
    const future = await saveScheduleAsync({
      scope: FEE_SCOPE.method, methodSystemName: MOBILE, basis: FEE_BASIS.fixed, value: 90,
      effectiveFromUtc: new Date(Date.now() + 86400000).toISOString(), storeId: 1,
    });
    try {
      assert.equal(future.version, 2, 'a second version');
      const now = await feeForAsync({ methodSystemName: MOBILE, amount: 1000, storeId: 1 });
      assert.equal(now.fee, 50, 'the previous version applies before the date');
      assert.equal(now.version, 1);
      const later = await feeForAsync({
        methodSystemName: MOBILE, amount: 1000, at: new Date(Date.now() + 2 * 86400000).toISOString(), storeId: 1,
      });
      assert.equal(later.fee, 90, 'and the new one after it');

      // the order records the version that applied
      const { order } = await paidOrderAsync('fee-version', MOBILE);
      const lines = await orderFeeLinesAsync(order.id);
      assert.ok(lines.length >= 1, 'the fee is stored per line');
      assert.equal(lines[0].feeScheduleVersion, 1, 'with the version in force when it was placed');
      assert.equal(
        Number(lines.reduce((sum, l) => sum + Number(l.amount), 0).toFixed(2)),
        Number(Number(order.paymentFee).toFixed(2)),
        'and the lines sum to the fee charged',
      );
    } finally {
      await repository('PaymentFeeSchedule').deleteAsync(first.schedule.id);
      await repository('PaymentFeeSchedule').deleteAsync(future.schedule.id);
    }
  });

  test('AC-PAY-015-02-02', async () => {
    // "a schedule is changed ... who, when, old and new values are audited (AUD-PAY-003)"
    const created = await saveScheduleAsync({
      scope: FEE_SCOPE.method, methodSystemName: BANK, basis: FEE_BASIS.fixed, value: 10,
      actor: 'finance@example.com', storeId: 1,
    });
    const changed = await saveScheduleAsync({
      id: created.schedule.id,
      scope: FEE_SCOPE.method,
      methodSystemName: BANK,
      basis: FEE_BASIS.fixed,
      value: 20,
      actor: 'finance@example.com',
      storeId: 1,
    });
    try {
      assert.equal(changed.ok, true);
      const trail = await auditTrailAsync({ event: 'AUD-PAY-003', entity: 'PaymentFeeSchedule' });
      const entry = trail.find((e) => Number(e.entityId) === Number(created.schedule.id) && e.before);
      assert.ok(entry, 'the change is audited');
      assert.equal(entry.before.value, 10, 'with the old value');
      assert.equal(entry.after.value, 20, 'and the new one');
      assert.ok(entry.after.effectiveFromUtc, 'and the effective date');
      assert.equal(entry.actor, 'finance@example.com', 'and who did it');
      assert.ok(entry.createdOnUtc ?? entry.at, 'and when');
    } finally {
      await repository('PaymentFeeSchedule').deleteAsync(created.schedule.id);
    }
  });

  test('AC-PAY-015-03-01', async () => {
    // "a COD fee table by location type exists ... COD is chosen for a rural address (location
    //  type read from the LOG-004 coverage area), then the rural COD fee applies"
    const rural = await saveScheduleAsync({
      scope: FEE_SCOPE.cod, methodSystemName: COD, basis: FEE_BASIS.fixed, value: 300, locationType: 'rural', storeId: 1,
    });
    const urban = await saveScheduleAsync({
      scope: FEE_SCOPE.cod, methodSystemName: COD, basis: FEE_BASIS.fixed, value: 100, locationType: 'urban', storeId: 1,
    });
    const area = await repository('ServiceArea').insertAsync({
      countryId: 1, county: 'Chitipa', locationType: 'rural', storeId: 1,
    });
    try {
      const offer = await methodsForCheckoutAsync({
        storeId: 1, total: 5000, address: { district: 'Chitipa' },
      });
      const cod = offer.available.find((m) => m.systemName === COD);
      assert.equal(cod.additionalFee, 300, 'the rural COD fee applies');
      assert.equal(offer.locationType.locationType, 'rural');
      assert.equal(offer.locationType.source, 'LOG-004 ServiceArea');

      const inTown = await feeForAsync({
        methodSystemName: COD, amount: 5000, locationType: 'urban', isCod: true, storeId: 1,
      });
      assert.equal(inTown.fee, 100);
    } finally {
      await repository('ServiceArea').deleteAsync(area.id);
      await repository('PaymentFeeSchedule').deleteAsync(rural.schedule.id);
      await repository('PaymentFeeSchedule').deleteAsync(urban.schedule.id);
    }
  });

  test('AC-PAY-015-03-02', async () => {
    // "a COD fee table by service level exists ... COD is chosen with express delivery, then the
    //  express COD fee applies"
    const express = await saveScheduleAsync({
      scope: FEE_SCOPE.cod, methodSystemName: COD, basis: FEE_BASIS.fixed, value: 500, serviceLevel: 'express', storeId: 1,
    });
    const standard = await saveScheduleAsync({
      scope: FEE_SCOPE.cod, methodSystemName: COD, basis: FEE_BASIS.fixed, value: 200, serviceLevel: 'standard', storeId: 1,
    });
    try {
      const fast = await methodsForCheckoutAsync({ storeId: 1, total: 5000, serviceLevel: 'express' });
      assert.equal(fast.available.find((m) => m.systemName === COD).additionalFee, 500);
      const slow = await methodsForCheckoutAsync({ storeId: 1, total: 5000, serviceLevel: 'standard' });
      assert.equal(slow.available.find((m) => m.systemName === COD).additionalFee, 200);
      const inForce = await scheduleInForceAsync({
        scope: FEE_SCOPE.cod, methodSystemName: COD, serviceLevel: 'express', storeId: 1,
      });
      assert.equal(inForce.value, 500);
    } finally {
      await repository('PaymentFeeSchedule').deleteAsync(express.schedule.id);
      await repository('PaymentFeeSchedule').deleteAsync(standard.schedule.id);
    }
  });

  test('AC-PAY-015-04-01', async () => {
    // "the fee amount per order line and the fee-schedule version applied are stored, so the
    //  PAY-016 refund calculation can reduce it in proportion on a partial refund"
    const schedule = await saveScheduleAsync({
      scope: FEE_SCOPE.method, methodSystemName: MOBILE, basis: FEE_BASIS.fixed, value: 60, storeId: 1,
    });
    try {
      const { order, items } = await paidOrderAsync('fee-line', MOBILE, 2);
      const lines = await orderFeeLinesAsync(order.id);
      assert.equal(lines.length, items.length, 'one fee line per order line');
      assert.equal(lines[0].feeScheduleVersion, schedule.version);
      assert.equal(
        Number(lines.reduce((sum, l) => sum + Number(l.amount), 0).toFixed(2)),
        Number(Number(order.paymentFee).toFixed(2)),
      );

      const half = Number((Number(items[0].subtotal) / 2).toFixed(2));
      const adjustment = await proportionalAdjustmentAsync({
        orderId: order.id, lines: [{ orderItemId: items[0].id, amount: half }],
      });
      assert.equal(adjustment.fees.adjustments.length, 1);
      assert.equal(adjustment.fees.adjustments[0].refundedShareOfLine, 0.5);
      assert.equal(
        adjustment.fees.adjustments[0].feeAdjustment,
        Number((Number(lines[0].amount) / 2).toFixed(2)),
        'half the line refunded reduces half its fee',
      );
      assert.equal(adjustment.fees.owner, 'PRD-PAY-016', 'and PAY-016 owns the adjustment');
    } finally {
      await repository('PaymentFeeSchedule').deleteAsync(schedule.schedule.id);
    }
  });
});

/* ======================================================== PRD-PAY-016 refunds ========== */

describe('PRD-PAY-016 money back', () => {
  test('AC-PAY-016-01-01', async () => {
    // "a PAY Refund record is created (Initiated -> Processing); for asynchronous providers the
    //  native order refund is recorded only on completion"
    const { order, items } = await paidOrderAsync('refund-basic', MOBILE);
    const requested = await requestRefundAsync({
      orderNumber: order.orderNumber,
      lines: [{ orderItemId: items[0].id, amount: Number(items[0].subtotal) }],
      reason: 'the item came back',
      requestedBy: 'finance@example.com',
      storeId: 1,
    });
    assert.equal(requested.ok, true);
    assert.equal(requested.state, REFUND_STATE.Initiated);
    const sent = await sendToProviderAsync({ refundId: requested.refundId, storeId: 1 });
    assert.equal(sent.state, REFUND_STATE.Processing);
    assert.equal(Number((await repository('Order').getByIdAsync(order.id)).refundedAmount ?? 0), 0,
      'nothing is recorded on the order yet');

    const done = await completeRefundAsync({ refundId: requested.refundId, storeId: 1 });
    assert.equal(done.state, REFUND_STATE.Completed);
    assert.equal(done.nativeRefundRecorded, true);
    assert.match(done.nativeMethod, /RefundOfflineAsync|PartiallyRefund/);
    assert.equal(done.rule, 'BR-PAY-083');
  });

  test('AC-PAY-016-01-02', async () => {
    // "the original method does not support refunds ... the refund is recorded offline (or to
    //  wallet if chosen) and finance staff record the reference"
    const { order, items } = await paidOrderAsync('refund-offline', MOBILE);
    const requested = await requestRefundAsync({
      orderNumber: order.orderNumber,
      lines: [{ orderItemId: items[0].id, amount: 100 }],
      reason: 'cash was handed back at the counter',
      requestedBy: 'finance@example.com',
      storeId: 1,
    });
    // the provider leg is skipped: finance records the reference of the refund they made
    const done = await completeRefundAsync({
      refundId: requested.refundId, providerReference: 'MANUAL-7781', storeId: 1,
    });
    assert.equal(done.ok, false, 'SM-PAY-02 does not jump from Initiated to Completed');
    const sent = await sendToProviderAsync({ refundId: requested.refundId, storeId: 1 });
    assert.equal(sent.ok, true);
    const recorded = await completeRefundAsync({
      refundId: requested.refundId, providerReference: 'MANUAL-7781', storeId: 1,
    });
    assert.equal(recorded.state, REFUND_STATE.Completed);
    assert.equal(recorded.refund.providerReference, 'MANUAL-7781', 'finance recorded the reference');
    assert.equal(Number((await repository('Order').getByIdAsync(order.id)).refundedAmount), 100);
  });

  test('AC-PAY-016-01-03', async () => {
    // "a refund completes and the native refund is recorded ... the native OrderRefunded customer
    //  notification is sent once"
    const { order, items } = await paidOrderAsync('refund-notice', MOBILE);
    const requested = await requestRefundAsync({
      orderNumber: order.orderNumber,
      lines: [{ orderItemId: items[0].id, amount: 50 }],
      reason: 'short delivery',
      requestedBy: 'finance@example.com',
      storeId: 1,
    });
    await sendToProviderAsync({ refundId: requested.refundId, storeId: 1 });
    const before = publishedEvents().filter((e) => e.eventName === 'OrderRefundedEvent').length;
    const done = await completeRefundAsync({ refundId: requested.refundId, storeId: 1 });
    assert.ok(done.notifications.includes('OrderRefunded (native, once)'));
    const after = publishedEvents().filter((e) => e.eventName === 'OrderRefundedEvent').length;
    assert.equal(after, before + 1, 'the native event is raised once, on completion');
    assert.equal(done.moduleEvent, 'Refund.Completed');
  });

  test('AC-PAY-016-01-04', async () => {
    // "PAY applies BR-PAY-081 and BR-PAY-080 under the lock 'pay-order-{OrderId}', creates a
    //  Refund record ... and returns the Refund ID and state; a second request with the same
    //  idempotency key returns the first Refund and creates nothing"
    const { order, items } = await paidOrderAsync('refund-ret', MOBILE);
    const request = {
      orderNumber: order.orderNumber,
      lines: [{ orderItemId: items[0].id, quantity: 1, amount: 120 }],
      reason: 'a return was accepted',
      sourceType: 'Return',
      sourceId: 'RET-9001',
      idempotencyKey: 'RET-9001:1',
      caller: 'PRD-RET-005',
      requestedBy: 'returns@example.com',
      storeId: 1,
    };
    const first = await requestRefundAsync(request);
    assert.equal(first.ok, true);
    assert.ok(first.refundId);
    assert.equal(first.state, REFUND_STATE.Initiated);
    assert.match(first.lock, /^pay-order-/);
    assert.equal(first.contract, 'IC-PAY-05 (RET names it IC-RET-02)');
    assert.equal(first.refund.sourceType, 'Return');
    assert.equal(first.refund.sourceId, 'RET-9001');

    const before = (await refundsAsync({})).length;
    const again = await requestRefundAsync(request);
    assert.equal(again.duplicate, true);
    assert.equal(again.createdNothing, true);
    assert.equal(again.refundId, first.refundId);
    assert.equal((await refundsAsync({})).length, before, 'nothing was created');
  });

  test('AC-PAY-016-01-05', async () => {
    // "PAY raises the module event Refund.Completed or Refund.Failed carrying the RET source type
    //  and source ID; the RET consumer only enqueues its status sync; PAY never changes a return
    //  request"
    const { order, items } = await paidOrderAsync('refund-events', MOBILE);
    const seen = [];
    const { subscribe } = await import('../../packages/server/src/core/events.js');
    subscribe('Refund.Completed', {
      area: 'RET', feature: 'PRD-RET-005', name: 'status sync (probe)', fn: (payload) => { seen.push(['Refund.Completed', payload]); },
    });
    subscribe('Refund.Failed', {
      area: 'RET', feature: 'PRD-RET-005', name: 'status sync (probe)', fn: (payload) => { seen.push(['Refund.Failed', payload]); },
    });

    const requested = await requestRefundAsync({
      orderNumber: order.orderNumber,
      lines: [{ orderItemId: items[0].id, amount: 30 }],
      sourceType: 'Return',
      sourceId: 'RET-9002',
      idempotencyKey: 'RET-9002:1',
      caller: 'PRD-RET-005',
      requestedBy: 'returns@example.com',
      storeId: 1,
    });
    await sendToProviderAsync({ refundId: requested.refundId, storeId: 1 });
    await completeRefundAsync({ refundId: requested.refundId, storeId: 1 });
    const completed = seen.find(([name]) => name === 'Refund.Completed');
    assert.ok(completed, 'the module event is raised');
    assert.equal(completed[1].sourceType, 'Return');
    assert.equal(completed[1].sourceId, 'RET-9002');
    assert.equal(completed[1].consumersOnlyEnqueue, true);

    const failing = await requestRefundAsync({
      orderNumber: order.orderNumber,
      lines: [{ orderItemId: items[0].id, amount: 10 }],
      sourceType: 'Return',
      sourceId: 'RET-9003',
      idempotencyKey: 'RET-9003:1',
      caller: 'PRD-RET-005',
      requestedBy: 'returns@example.com',
      storeId: 1,
    });
    await sendToProviderAsync({ refundId: failing.refundId, storeId: 1 });
    const failed = await failRefundAsync({ refundId: failing.refundId, reason: 'the provider refused it', storeId: 1 });
    assert.equal(failed.moduleEvent, 'Refund.Failed');
    assert.ok(seen.some(([name, payload]) => name === 'Refund.Failed' && payload.sourceId === 'RET-9003'));
    assert.equal((await repository('ReturnRequest').getAllAsync()).length, 0, 'PAY changed no return request');
  });

  test('AC-PAY-016-01-06', async () => {
    // "the PAY refund request operation accepts calls only from RET-005 and from PAY itself; a
    //  call from another caller is refused and logged (BR-PAY-084)"
    const { order, items } = await paidOrderAsync('refund-caller', MOBILE);
    const refused = await requestRefundAsync({
      orderNumber: order.orderNumber,
      lines: [{ orderItemId: items[0].id, amount: 20 }],
      caller: 'PRD-ORD-004',
      requestedBy: 'orders@example.com',
      storeId: 1,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.refusedCaller, 'PRD-ORD-004');
    assert.ok(refused.acceptedFrom.includes('PRD-RET-005'));
    assert.equal(refused.rule, 'BR-PAY-084');
    const logs = await repository('Log').getAllAsync((l) => l.feature === 'PRD-PAY-016');
    assert.ok(logs.some((l) => l.fullMessage.includes('refund-trigger owner')));

    const allowed = await requestRefundAsync({
      orderNumber: order.orderNumber,
      lines: [{ orderItemId: items[0].id, amount: 20 }],
      caller: 'PAY',
      requestedBy: 'finance@example.com',
      storeId: 1,
    });
    assert.equal(allowed.ok, true, 'finance refunds come through the same service');
  });

  test('AC-PAY-016-01-07', async () => {
    // "order-level parts ... each part is stored as a RefundLine with its component and no
    //  OrderItemId, and on completion the whole amount is recorded on the order through the
    //  native partial or full refund method; fees, commission and splits are adjusted only for
    //  the line amounts"
    const schedule = await saveScheduleAsync({
      scope: FEE_SCOPE.method, methodSystemName: MOBILE, basis: FEE_BASIS.fixed, value: 30, storeId: 1,
    });
    const { order, items } = await paidOrderAsync('refund-parts', MOBILE);
    const requested = await requestRefundAsync({
      orderNumber: order.orderNumber,
      lines: [{ orderItemId: items[0].id, amount: 40 }],
      parts: [
        { component: REFUND_COMPONENT.Shipping, amount: 25 },
        { component: REFUND_COMPONENT.PaymentFee, amount: 5 },
      ],
      reason: 'a late delivery, the shipping refunded as well',
      sourceType: 'Return',
      sourceId: 'RET-9004',
      idempotencyKey: 'RET-9004:1',
      caller: 'PRD-RET-005',
      storeId: 1,
    });
    assert.equal(requested.ok, true);
    assert.equal(Number(requested.refund.amount), 70, 'the lines and the parts together');
    const lines = await repository('RefundLine').getAllAsync((l) => Number(l.refundId) === Number(requested.refundId));
    const parts = lines.filter((l) => l.component !== REFUND_COMPONENT.Line);
    assert.equal(parts.length, 2);
    for (const part of parts) assert.equal(part.orderItemId, null, 'a part carries no order line');

    await sendToProviderAsync({ refundId: requested.refundId, storeId: 1 });
    const done = await completeRefundAsync({ refundId: requested.refundId, storeId: 1 });
    assert.equal(done.nativeRefundRecorded, true);
    assert.equal(Number((await repository('Order').getByIdAsync(order.id)).refundedAmount), 70,
      'the whole amount is recorded on the order');
    assert.equal(done.adjustment.appliesTo, 'line amounts only; order-level parts are not split (BR-PAY-085)');
    assert.equal(done.adjustment.fees.adjustments.length, 1, 'only the line is adjusted, not the parts');
    assert.ok(done.adjustment.fees.total > 0);
    await repository('PaymentFeeSchedule').deleteAsync(schedule.schedule.id);
  });

  test('AC-PAY-016-01-08', async () => {
    // "source type PlacementFailure ... PAY checks that the amount does not exceed the share of
    //  the group transaction that is linked to no sub-order minus earlier refunds, creates a
    //  Refund with no OrderId, refunds provider-side only ...; no native order refund method is
    //  called, because no order exists"
    const transaction = await repository('PaymentTransaction').insertAsync({
      checkoutReference: 'CHK-PLACEFAIL1',
      checkoutSessionId: 'CHK-PLACEFAIL1',
      methodSystemName: MOBILE,
      systemName: MOBILE,
      status: TX.Successful,
      amount: 900,
      currency: 'MWK',
      providerRef: 'STK-PLACEFAIL1',
      shares: [{ vendorId: 201, amount: 500 }, { vendorId: 202, amount: 400 }],
      storeId: 1,
      createdOnUtc: new Date().toISOString(),
    });
    const tooMuch = await requestRefundAsync({
      sourceType: 'PlacementFailure',
      checkoutSessionId: 'CHK-PLACEFAIL1',
      transactionId: transaction.id,
      amount: 950,
      caller: 'PRD-RET-005',
      sourceId: 'RET-9005',
      storeId: 1,
    });
    assert.equal(tooMuch.ok, false);
    assert.equal(tooMuch.rule, 'BR-PAY-085');

    const refund = await requestRefundAsync({
      sourceType: 'PlacementFailure',
      checkoutSessionId: 'CHK-PLACEFAIL1',
      transactionId: transaction.id,
      amount: 400,
      caller: 'PRD-RET-005',
      sourceId: 'RET-9005',
      idempotencyKey: 'RET-9005:1',
      storeId: 1,
    });
    assert.equal(refund.ok, true);
    assert.equal(refund.orderless, true);
    assert.equal(refund.refund.orderId, null, 'no order');
    assert.match(refund.lock, /^pay-checkout-/);
    assert.equal(refund.unlinkedShare, 900, 'the share that reached no sub-order');

    await sendToProviderAsync({ refundId: refund.refundId, storeId: 1 });
    const done = await completeRefundAsync({ refundId: refund.refundId, storeId: 1 });
    assert.equal(done.nativeRefundRecorded, false, 'no native refund method is called');
    assert.equal(done.orderNoteOnly, true);
    const after = await repository('PaymentTransaction').getByIdAsync(transaction.id);
    assert.equal(Number(after.refundedUnlinkedShare), 400, 'and it is recorded on the group transaction');
  });

  test('AC-PAY-016-02-01', async () => {
    // "the shopper opens the order ... the refund status and the expected completion time for
    //  that payment method are shown"
    const { order, items, customer, sessionId } = await paidOrderAsync('refund-status', MOBILE);
    const requested = await requestRefundAsync({
      orderNumber: order.orderNumber,
      lines: [{ orderItemId: items[0].id, amount: 15 }],
      reason: 'a part refund',
      requestedBy: 'finance@example.com',
      storeId: 1,
    });
    const unset = await refundsForCustomerAsync({ orderNumber: order.orderNumber, customer, storeId: 1 });
    assert.equal(unset.ok, true);
    assert.equal(unset.refunds[0].status, REFUND_STATE.Initiated);
    assert.equal(unset.refunds[0].expectedCompletionNotStated, true, 'no expected time is stated in source');
    assert.equal(unset.expectedKey, 'pay.refund.expecteddays.payments.tnmmpamba');

    await withSettingAsync('pay.refund.expecteddays.payments.tnmmpamba', 3, async () => {
      const shown = await api.get(`/api/payments/my/refunds/${order.orderNumber}`, sessionId);
      assert.equal(shown.expectedCompletionDays, 3, 'the expected time for that method');
      assert.equal(shown.refunds[0].refundId, requested.refundId);
      assert.match(shown.refunds[0].message, /is now Initiated/);
    });

    // and it is the shopper's own order only
    const other = await signedInAsync('refund-status-other');
    const forbidden = await refundsForCustomerAsync({
      orderNumber: order.orderNumber, customer: other.customer, storeId: 1,
    });
    assert.equal(forbidden.forbidden, true);
  });

  test('AC-PAY-016-03-01', async () => {
    // "the refund amount exceeds the configured threshold ... it waits for approval; the
    //  requester cannot approve it (BR-PAY-080)"
    const { order, items } = await paidOrderAsync('refund-approval', MOBILE);
    const none = await approvalThresholdAsync(1);
    assert.equal(none.notStatedInSource, true, 'the threshold is a client value, not stated');

    await withSettingAsync('pay.refund.approvalthreshold', 100, async () => {
      const small = await requestRefundAsync({
        orderNumber: order.orderNumber,
        lines: [{ orderItemId: items[0].id, amount: 50 }],
        requestedBy: 'finance@example.com',
        storeId: 1,
      });
      assert.equal(small.awaitingApproval, false, 'below the threshold it goes straight through');

      const big = await requestRefundAsync({
        orderNumber: order.orderNumber,
        lines: [{ orderItemId: items[0].id, amount: 200 }],
        requestedBy: 'finance@example.com',
        storeId: 1,
      });
      assert.equal(big.awaitingApproval, true);
      assert.equal(big.state, REFUND_STATE.AwaitingApproval);
      assert.equal(big.threshold, 100);

      const own = await approveRefundAsync({ refundId: big.refundId, approver: 'finance@example.com', storeId: 1 });
      assert.equal(own.ok, false);
      assert.equal(own.segregationOfDuties, true);
      assert.equal(own.rule, 'BR-PAY-080');

      const queue = await approvalQueueAsync({ storeId: 1 });
      assert.ok(queue.queue.some((r) => Number(r.id) === Number(big.refundId)));
      const sent = await deliveriesAsync({});
      assert.ok(sent.some((d) => d.event === 'Pay.RefundAwaitingApproval'), 'the approver is told');

      const approved = await approveRefundAsync({
        refundId: big.refundId, approver: 'admin@example.com', storeId: 1,
      });
      assert.equal(approved.ok, true);
      assert.equal(approved.state, REFUND_STATE.Initiated);

      const rejectable = await requestRefundAsync({
        orderNumber: order.orderNumber,
        lines: [{ orderItemId: items[0].id, amount: 150 }],
        requestedBy: 'finance@example.com',
        storeId: 1,
      });
      const rejected = await rejectRefundAsync({
        refundId: rejectable.refundId, approver: 'admin@example.com', reason: 'not due', storeId: 1,
      });
      assert.equal(rejected.state, REFUND_STATE.Failed);
    });
  });

  test('AC-PAY-016-03-02', async () => {
    // "a user with only Orders.OrdersCreateEditDelete presses a native refund button ... it is
    //  intercepted and routed to the PAY refund flow with threshold and approval (BR-PAY-082)"
    const { order, items } = await paidOrderAsync('native-refund', MOBILE);
    const register = extensionRegister();
    const targets = Object.keys(NATIVE_PAYMENT_ACTIONS).map((a) => `Nop.Web.Admin OrderController.${a}`);
    const filters = register.filter((e) => e.mechanism === 'action filter' && targets.includes(e.target));
    assert.equal(filters.length, targets.length, 'every native payment action carries the PAY filter');
    assert.ok(filters.every((f) => f.feature === 'PRD-PAY-016' && f.rule === 'BR-PAY-082'));
    assert.ok(filters.every((f) => f.singleOwner === true), 'and PAY is their one owner');

    const catalogue = await api.actorAsync(SESSIONS.catalogue);
    const refused = await runActionFilters('Nop.Web.Admin OrderController.RefundOrder', {
      customer: catalogue, reason: 'the customer asked', orderNumber: order.orderNumber, storeId: 1,
    });
    assert.equal(refused.ok, false, 'a user without the PAY permission is refused');
    assert.equal(refused.permission, 'Payments.Core.Refunds.Request');

    const finance = await api.actorAsync(SESSIONS.finance);
    const noReason = await runActionFilters('Nop.Web.Admin OrderController.RefundOrder', {
      customer: finance, orderNumber: order.orderNumber, storeId: 1,
    });
    assert.equal(noReason.ok, false);
    assert.equal(noReason.reasonRequired, true);

    await withSettingAsync('pay.refund.approvalthreshold', 10, async () => {
      const routed = await nativeActionFilterAsync({
        action: 'RefundOrder',
        customer: finance,
        reason: 'the customer asked for their money back',
        orderNumber: order.orderNumber,
        amount: Number(items[0].subtotal),
        storeId: 1,
      });
      assert.equal(routed.intercepted, true);
      assert.equal(routed.nativeActionRan, false, 'the native action does not run');
      assert.match(routed.routedTo, /PAY refund flow/);
      assert.equal(routed.refund.awaitingApproval, true, 'with threshold and approval');
      const trail = await auditTrailAsync({ event: 'AUD-PAY-002' });
      assert.ok(trail.some((e) => e.after?.action === 'RefundOrder'), 'and the action is audited');
    });
  });

  test('AC-PAY-016-04-01', async () => {
    // "RefundLine records hold the line amounts; fees, commission and split amounts are adjusted
    //  in proportion; the total cannot exceed OrderTotal - RefundedAmount nor, per line, the line
    //  amount paid minus earlier line refunds"
    const schedule = await saveScheduleAsync({
      scope: FEE_SCOPE.method, methodSystemName: MOBILE, basis: FEE_BASIS.fixed, value: 40, storeId: 1,
    });
    try {
      const { order, items } = await paidOrderAsync('refund-limits', MOBILE, 2);
      const line = items[0];
      const linePaid = Number(line.subtotal);
      const split = await repository('PaymentSplit').insertAsync({
        orderItemId: line.id, sellerShare: linePaid * 0.8, logisticsFee: linePaid * 0.1, commissionTax: 0,
      });

      const adjustment = await proportionalAdjustmentAsync({
        orderId: order.id, lines: [{ orderItemId: line.id, amount: Number((linePaid / 2).toFixed(2)) }],
      });
      assert.equal(adjustment.splits.length, 1, 'the split is adjusted too');
      assert.equal(adjustment.splits[0].sums, true, 'and the parts sum to the refunded line amount');
      assert.equal(adjustment.rule, 'BR-PAY-051 / BR-PAY-052');

      const firstHalf = await requestRefundAsync({
        orderNumber: order.orderNumber,
        lines: [{ orderItemId: line.id, amount: Number((linePaid / 2).toFixed(2)) }],
        requestedBy: 'finance@example.com',
        storeId: 1,
      });
      assert.equal(firstHalf.ok, true);
      const refundLines = await repository('RefundLine')
        .getAllAsync((l) => Number(l.refundId) === Number(firstHalf.refundId));
      assert.equal(refundLines.length, 1);
      assert.equal(refundLines[0].component, REFUND_COMPONENT.Line);

      // per line: the line amount paid minus earlier line refunds
      const tooMuchOnTheLine = await requestRefundAsync({
        orderNumber: order.orderNumber,
        lines: [{ orderItemId: line.id, amount: linePaid }],
        requestedBy: 'finance@example.com',
        storeId: 1,
      });
      assert.equal(tooMuchOnTheLine.ok, false);
      assert.equal(tooMuchOnTheLine.rule, 'BR-PAY-081');
      assert.match(tooMuchOnTheLine.reason, /already refunded/);

      // and the order limit
      const limits = await checkLimitsAsync({
        order: await repository('Order').getByIdAsync(order.id), amount: Number(order.total) + 1,
      });
      assert.equal(limits.ok, false);
      assert.match(limits.reason, /more than/);

      await sendToProviderAsync({ refundId: firstHalf.refundId, storeId: 1 });
      const done = await completeRefundAsync({ refundId: firstHalf.refundId, storeId: 1 });
      const feeLines = await orderFeeLinesAsync(order.id);
      assert.ok(
        feeLines.some((f) => Number(f.refundedAmount) > 0),
        'the stored fee is reduced in proportion once the refund completes',
      );
      assert.ok(done.adjustment.fees.total > 0);
      await repository('PaymentSplit').deleteAsync(split.id);
    } finally {
      await repository('PaymentFeeSchedule').deleteAsync(schedule.schedule.id);
    }
  });
});

/* ===================================================== PRD-PAY-017 chargebacks ========= */

describe('PRD-PAY-017 a payment the bank took back', () => {
  test('AC-PAY-017-01-01', async () => {
    // "a chargeback case is linked to the payment and order with reason, amount, deadline and
    //  status Open (SM-PAY-05)"
    const { order, transaction } = await paidOrderAsync('chargeback-open', MOBILE);
    const deadline = new Date(Date.now() + 10 * 86400000).toISOString();
    const opened = await openCaseAsync({
      providerRef: transaction.providerRef,
      reason: 'the cardholder says they did not authorise it',
      amount: order.total,
      responseDeadlineUtc: deadline,
      storeId: 1,
    });
    assert.equal(opened.ok, true);
    assert.equal(opened.state, CHARGEBACK_STATE.Open);
    assert.equal(opened.chargeback.orderNumber, order.orderNumber, 'linked to the order');
    assert.equal(Number(opened.chargeback.transactionId), Number(transaction.id), 'and to the payment');
    assert.match(opened.chargeback.reason, /did not authorise/);
    assert.equal(Number(opened.chargeback.amount), Number(order.total));
    assert.equal(opened.chargeback.responseDeadlineUtc, deadline);
    assert.equal(SM_PAY_05[0].to, CHARGEBACK_STATE.Open);
    const trail = await auditTrailAsync({ event: 'AUD-PAY-004', entity: 'Chargeback' });
    assert.ok(trail.length >= 1);
  });

  test('AC-PAY-017-01-02', async () => {
    // "the response deadline is within the configured lead time ... assigned finance staff are
    //  notified"
    const { transaction } = await paidOrderAsync('chargeback-deadline', MOBILE);
    const opened = await openCaseAsync({
      providerRef: transaction.providerRef,
      reason: 'disputed',
      responseDeadlineUtc: new Date(Date.now() + 2 * 86400000).toISOString(),
      storeId: 1,
    });
    const unset = await remindDeadlinesAsync({ storeId: 1 });
    assert.equal(unset.leadTimeNotStatedInSource, true, 'the lead time is a client value, not stated');
    assert.equal(unset.notified.length, 0, 'with no lead time nothing is sent');

    await withSettingAsync('pay.chargeback.leadtimedays', 5, async () => {
      const told = await remindDeadlinesAsync({ storeId: 1 });
      const notice = told.notified.find((t) => Number(t.chargebackId) === Number(opened.chargeback.id));
      assert.ok(notice, 'the case inside the lead time is notified');
      assert.equal(notice.messageKey, 'Pay.ChargebackDeadline');
      const sent = await deliveriesAsync({});
      assert.ok(sent.some((d) => d.event === 'Pay.ChargebackDeadline'));

      const again = await remindDeadlinesAsync({ storeId: 1 });
      assert.equal(
        again.notified.some((t) => Number(t.chargebackId) === Number(opened.chargeback.id)),
        false,
        'and is not told twice',
      );
    });
  });

  test('AC-PAY-017-01-03', async () => {
    // "a case is lost ... the transaction becomes Reversed and the order is refunded offline in
    //  full or in part by the chargeback amount; audited (AUD-PAY-004)"
    const { order, transaction } = await paidOrderAsync('chargeback-lost', MOBILE);
    const opened = await openCaseAsync({
      providerRef: transaction.providerRef, reason: 'disputed', amount: 100, storeId: 1,
    });
    const lost = await recordOutcomeAsync({
      chargebackId: opened.chargeback.id, outcome: 'lost', note: 'the bank decided for the cardholder', storeId: 1,
    });
    assert.equal(lost.state, CHARGEBACK_STATE.Lost);
    assert.equal(lost.transactionStatus, TX.Reversed);
    assert.equal(lost.paymentStatusChanged, true);
    assert.match(lost.nativeMethod, /RefundOfflineAsync|PartiallyRefund/);
    const after = await repository('Order').getByIdAsync(order.id);
    assert.equal(Number(after.refundedAmount), 100, 'refunded by the chargeback amount');
    assert.equal(after.paymentStatus, 'PartiallyRefunded');
    assert.equal(lost.audited, 'AUD-PAY-004');
  });

  test('AC-PAY-017-01-04', async () => {
    // "a case is won ... no payment status changes; the case is closed and audited (AUD-PAY-004)"
    const { order, transaction } = await paidOrderAsync('chargeback-won', MOBILE);
    const opened = await openCaseAsync({
      providerRef: transaction.providerRef, reason: 'disputed', storeId: 1,
    });
    const before = await repository('Order').getByIdAsync(order.id);
    const won = await recordOutcomeAsync({
      chargebackId: opened.chargeback.id, outcome: 'won', note: 'we showed the delivery proof', storeId: 1,
    });
    assert.equal(won.state, CHARGEBACK_STATE.Won);
    assert.equal(won.paymentStatusChanged, false);
    assert.equal(won.caseClosed, true);
    const after = await repository('Order').getByIdAsync(order.id);
    assert.equal(after.paymentStatus, before.paymentStatus, 'no payment status changes');
    assert.equal((await repository('PaymentTransaction').getByIdAsync(transaction.id)).status, TX.Successful);
    const trail = await auditTrailAsync({ event: 'AUD-PAY-004', entity: 'Chargeback' });
    assert.ok(trail.some((e) => e.after?.status === CHARGEBACK_STATE.Won));
    assert.ok((await casesAsync({ status: CHARGEBACK_STATE.Won })).length >= 1);
  });
});

/* ================================================= PRD-PAY-018 risk controls =========== */

describe('PRD-PAY-018 the checks that flag what looks wrong', () => {
  // PAY-018 asks for a score through IC-AI-03 Score, which PRD-AI-006 registers, so these tests
  // drive the real AI-006 path and the machine-learning mock behind it: a healthy service answers
  // a score, and one set to failing does not answer at all.
  before(async () => {
    await saveSettingAsync('productfeature.prd-ai-006', true, 0);
    setMockHealth('Ai.MlService', 'healthy');
  });
  after(() => setMockHealth('Ai.MlService', 'healthy'));

  test('AC-PAY-018-01-01', async () => {
    // "a velocity rule 'more than N payment attempts per M minutes' is active ... the attempt is
    //  flagged (and blocked if the rule action is Block) and appears in the review queue"
    const { customer } = await signedInAsync('risk-velocity');
    for (const index of [1, 2, 3]) {
      await repository('PaymentTransaction').insertAsync({
        customerId: customer.id,
        status: TX.Pending,
        amount: 10 * index,
        currency: 'MWK',
        methodSystemName: MOBILE,
        storeId: 1,
        createdOnUtc: new Date().toISOString(),
      });
    }
    const rule = await saveRiskRuleAsync({
      name: 'More than two payment attempts in ten minutes',
      type: RULE_TYPE.velocity,
      action: RULE_ACTION.block,
      threshold: 2,
      windowMinutes: 10,
      actor: 'risk@example.com',
      storeId: 1,
    });
    try {
      const verdict = await riskValidatorAsync({ storeId: 1, customer });
      assert.equal(verdict.ok, false, 'the attempt is blocked');
      assert.equal(verdict.messageKey, 'Pay.CheckoutRestricted');
      assert.equal(verdict.blockedBy.rule, rule.rule.name);
      assert.equal(verdict.blockedBy.attempts, 3);
      const queue = await flagsAsync({ storeId: 1 });
      const flag = queue.find((f) => Number(f.ruleId) === Number(rule.rule.id));
      assert.ok(flag, 'and appears in the review queue');
      assert.equal(flag.status, 'Open');

      const reviewed = await reviewFlagAsync({ flagId: flag.id, decision: 'cleared', note: 'the shopper called in', actor: 'risk@example.com' });
      assert.equal(reviewed.flag.status, 'Cleared');
    } finally {
      await setRiskRuleActiveAsync({ id: rule.rule.id, isActive: false, storeId: 1 });
      clearPendingFlags();
    }
  });

  test('AC-PAY-018-01-02', async () => {
    // "a device rule is active ... more accounts than allowed use the same device identifier,
    //  then the accounts are flagged"
    const first = await signedInAsync('risk-device-1');
    const second = await signedInAsync('risk-device-2');
    for (const customer of [first.customer, second.customer]) {
      await repository('DeviceSighting').insertAsync({
        deviceId: 'device-shared-01', customerId: customer.id, seenOnUtc: new Date().toISOString(),
      });
    }
    const rule = await saveRiskRuleAsync({
      name: 'More than one account on a device',
      type: RULE_TYPE.device,
      action: RULE_ACTION.flag,
      threshold: 1,
      actor: 'risk@example.com',
      storeId: 1,
    });
    try {
      const verdict = await riskValidatorAsync({
        storeId: 1, customer: second.customer, deviceId: 'device-shared-01',
      });
      assert.equal(verdict.ok, true, 'a flag rule lets the checkout through');
      assert.equal(verdict.flagsToWrite.length, 1);
      assert.equal(verdict.flagsToWrite[0].hit.accountsSeen, 2);

      const order = await repository('Order').insertAsync({
        orderNumber: 'RISK-DEVICE-1', customerId: second.customer.id, total: 100, storeId: 1, placedOnUtc: new Date().toISOString(),
      });
      const written = await recordPlacementFlagsAsync({
        order, flagsToWrite: verdict.flagsToWrite, storeId: 1,
      });
      assert.equal(written.flags.length, 1, 'the accounts are flagged');
      assert.equal(written.flags[0].ruleType, RULE_TYPE.device);
    } finally {
      await setRiskRuleActiveAsync({ id: rule.rule.id, isActive: false, storeId: 1 });
      clearPendingFlags();
    }
  });

  test('AC-PAY-018-01-03', async () => {
    // "each active rule is evaluated; a rule with action Block stops placement with message
    //  Pay.CheckoutRestricted and no order is placed; a rule with action Flag lets placement
    //  continue and writes a RiskFlag after the order exists"
    const product = await productAsync();
    const { sessionId, customer } = await signedInAsync('risk-placement');
    await api.post('/api/checkout-area/cart/items', { productId: product.id, quantity: 1 }, sessionId);
    const blocking = await saveRiskRuleAsync({
      name: 'Block every attempt (probe)',
      type: RULE_TYPE.velocity,
      action: RULE_ACTION.block,
      threshold: 0,
      windowMinutes: 60,
      actor: 'risk@example.com',
      storeId: 1,
    });
    const before = (await repository('Order').getAllAsync()).length;
    try {
      await repository('PaymentTransaction').insertAsync({
        customerId: customer.id, status: TX.Pending, amount: 5, methodSystemName: MOBILE, storeId: 1, createdOnUtc: new Date().toISOString(),
      });
      const refused = await api.post('/api/checkout-area/checkout/confirm', {
        paymentMethodSystemName: MOBILE, termsAccepted: true, paymentData: { phone: '265880000001' },
      }, sessionId);
      assert.equal(refused.ok, false);
      assert.equal(refused.messageKey, 'Pay.CheckoutRestricted');
      assert.equal(refused.refusedBy, 'PRD-PAY-018');
      assert.equal((await repository('Order').getAllAsync()).length, before, 'no order is placed');
    } finally {
      await setRiskRuleActiveAsync({ id: blocking.rule.id, isActive: false, storeId: 1 });
      clearPendingFlags();
    }

    // a Flag rule lets the same checkout through and leaves its flag on the order
    const flagging = await saveRiskRuleAsync({
      name: 'Flag every attempt (probe)',
      type: RULE_TYPE.velocity,
      action: RULE_ACTION.flag,
      threshold: 0,
      windowMinutes: 60,
      actor: 'risk@example.com',
      storeId: 1,
    });
    try {
      clearPlacementInterval(customer.id);
      const placed = await api.post('/api/checkout-area/checkout/confirm', {
        paymentMethodSystemName: MOBILE, termsAccepted: true, paymentData: { phone: '265880000001' },
      }, sessionId);
      assert.equal(placed.ok, true, placed.message ?? 'the checkout goes through');
      const flags = await flagsAsync({ storeId: 1 });
      assert.ok(
        flags.some((f) => f.orderNumber === placed.orders[0].orderNumber),
        'and the flag is written once the order exists',
      );
    } finally {
      await setRiskRuleActiveAsync({ id: flagging.rule.id, isActive: false, storeId: 1 });
      clearPendingFlags();
    }
  });

  test('AC-PAY-018-01-04', async () => {
    // "a rule with action Flag and the option 'hold order' matches at placement ... PAY asks
    //  ORD-010 to create a hold with reason 'risk rule {name}'; the hold blocks shipment through
    //  the ORD-010 guard provider"
    const asked = [];
    registerHoldProvider({
      feature: 'PRD-ORD-010',
      name: 'the ORD-010 hold host (probe)',
      fn: async ({ order, reason }) => {
        const hold = await repository('OrderHold').insertAsync({
          orderId: order.id, reason, source: 'risk rule', status: 'Active', createdOnUtc: new Date().toISOString(),
        });
        asked.push({ orderNumber: order.orderNumber, reason });
        return { ok: true, hold };
      },
    });
    const rule = await saveRiskRuleAsync({
      name: 'Hold for review',
      type: RULE_TYPE.velocity,
      action: RULE_ACTION.flag,
      threshold: 0,
      windowMinutes: 60,
      holdOrder: true,
      actor: 'risk@example.com',
      storeId: 1,
    });
    try {
      const order = await repository('Order').insertAsync({
        orderNumber: 'RISK-HOLD-1', total: 100, storeId: 1, placedOnUtc: new Date().toISOString(),
      });
      const written = await recordPlacementFlagsAsync({
        order, flagsToWrite: [{ ruleId: rule.rule.id, hit: { attempts: 1 } }], storeId: 1,
      });
      assert.equal(written.holds.length, 1);
      assert.equal(written.holds[0].placed, true);
      assert.equal(written.holds[0].reason, 'risk rule Hold for review');
      assert.equal(written.holds[0].owner, 'PRD-ORD-010');
      assert.match(written.holds[0].blocksShipmentThrough, /IC-ORD-11/);
      assert.equal(asked.length, 1, 'PAY asked, and did not place the hold itself');
      const hold = await repository('OrderHold').getOneAsync((h) => Number(h.orderId) === Number(order.id));
      assert.equal(hold.source, 'risk rule');

      // a rule may only ask for a hold when it flags, never when it blocks
      const refused = await saveRiskRuleAsync({
        name: 'Block and hold', type: RULE_TYPE.velocity, action: RULE_ACTION.block, threshold: 1, holdOrder: true, storeId: 1,
      });
      assert.equal(refused.ok, false);
    } finally {
      await setRiskRuleActiveAsync({ id: rule.rule.id, isActive: false, storeId: 1 });
      clearPendingFlags();
    }
  });

  test('AC-PAY-018-01-05', async () => {
    // "a rule of type 'model score above threshold' is active and the AI-006 fraud-scoring
    //  service returns a score ... a RiskFlag is written for the review queue showing the score,
    //  the model version and the reasons returned; the payment is blocked only if that rule's
    //  action is Block"
    setMockHealth('Ai.MlService', 'healthy');
    const { customer } = await signedInAsync('risk-score');
    // the service scores every payment; the rule's own threshold decides whether it fires
    const rule = await saveRiskRuleAsync({
      name: 'Model score above 0',
      type: RULE_TYPE.modelScore,
      action: RULE_ACTION.flag,
      threshold: 0,
      actor: 'risk@example.com',
      storeId: 1,
    });
    try {
      const verdict = await riskValidatorAsync({ storeId: 1, customer });
      assert.equal(verdict.ok, true, 'a flag rule does not block the payment');
      const order = await repository('Order').insertAsync({
        orderNumber: 'RISK-SCORE-1', customerId: customer.id, total: 100, storeId: 1, placedOnUtc: new Date().toISOString(),
      });
      const written = await recordPlacementFlagsAsync({
        order, flagsToWrite: verdict.flagsToWrite, storeId: 1,
      });
      const flag = written.flags[0];
      // the score, the version and the reasons are the ones the service answered; PAY stores them
      // as they came and adds nothing of its own
      assert.equal(typeof flag.score, 'number', 'the score');
      assert.ok(flag.score > Number(rule.rule.threshold), 'above the rule threshold');
      assert.equal(flag.modelVersion, '2026.11.1', 'the model version');
      assert.deepEqual(flag.reasons,
        ['the amount is above this account average', 'a new device'], 'and the reasons');
      assert.equal(flag.ruleType, RULE_TYPE.modelScore);
    } finally {
      await setRiskRuleActiveAsync({ id: rule.rule.id, isActive: false, storeId: 1 });
      clearPendingFlags();
    }
  });

  test('AC-PAY-018-01-06', async () => {
    // "PAY writes the RiskFlag and raises the module event Risk.Flagged with the subject type,
    //  the subject ID and the rule that fired; the CRM-010 consumer only enqueues"
    const seen = [];
    const { subscribe } = await import('../../packages/server/src/core/events.js');
    subscribe('Risk.Flagged', {
      area: 'CRM', feature: 'PRD-CRM-010', name: 'referral queue (probe)', fn: (payload) => { seen.push(payload); },
    });
    const { customer } = await signedInAsync('risk-event');
    const rule = await saveRiskRuleAsync({
      name: 'Flag for the event (probe)',
      type: RULE_TYPE.velocity,
      action: RULE_ACTION.flag,
      threshold: 0,
      windowMinutes: 60,
      actor: 'risk@example.com',
      storeId: 1,
    });
    try {
      const order = await repository('Order').insertAsync({
        orderNumber: 'RISK-EVENT-1', customerId: customer.id, total: 100, storeId: 1, placedOnUtc: new Date().toISOString(),
      });
      await recordPlacementFlagsAsync({
        order, flagsToWrite: [{ ruleId: rule.rule.id, hit: { attempts: 1 } }], storeId: 1,
      });
      const event = seen.find((p) => p.rule?.name === 'Flag for the event (probe)');
      assert.ok(event, 'Risk.Flagged is raised');
      assert.equal(event.subjectType, 'transaction');
      assert.equal(event.subjectId, 'RISK-EVENT-1');
      assert.equal(event.consumersOnlyEnqueue, true);
      assert.ok(event.flagId);
    } finally {
      await setRiskRuleActiveAsync({ id: rule.rule.id, isActive: false, storeId: 1 });
      clearPendingFlags();
    }
  });

  test('AC-PAY-018-01-07', async () => {
    // "the AI-006 scoring service does not answer in time ... the model-score rule does not fire,
    //  every other active rule is evaluated as usual, the payment continues and the missing score
    //  is logged; the score threshold is held only on the PAY-018 rule"
    // the scoring service does not answer at all, which is what AC-AI-006-01-02 calls Unavailable
    setMockHealth('Ai.MlService', 'failing');
    const { customer } = await signedInAsync('risk-timeout');
    const scoreRule = await saveRiskRuleAsync({
      name: 'Model score above 0.5 (probe)',
      type: RULE_TYPE.modelScore,
      action: RULE_ACTION.block,
      threshold: 0.5,
      actor: 'risk@example.com',
      storeId: 1,
    });
    const otherRule = await saveRiskRuleAsync({
      name: 'Velocity that does not fire (probe)',
      type: RULE_TYPE.velocity,
      action: RULE_ACTION.block,
      threshold: 99,
      windowMinutes: 60,
      actor: 'risk@example.com',
      storeId: 1,
    });
    try {
      const verdict = await riskValidatorAsync({ storeId: 1, customer });
      assert.equal(verdict.ok, true, 'the payment continues');
      assert.ok(verdict.rulesEvaluated >= 2, 'every other active rule was evaluated');
      const logs = await repository('Log').getAllAsync((l) => l.feature === 'PRD-PAY-018');
      assert.ok(
        logs.some((l) => l.shortMessage.includes('did not answer in time')),
        'and the missing score is logged',
      );
      const rules = await riskRulesAsync({ storeId: 1 });
      const stored = rules.find((r) => Number(r.id) === Number(scoreRule.rule.id));
      assert.equal(stored.threshold, 0.5, 'the threshold is held only on the rule');
    } finally {
      await setRiskRuleActiveAsync({ id: scoreRule.rule.id, isActive: false, storeId: 1 });
      await setRiskRuleActiveAsync({ id: otherRule.rule.id, isActive: false, storeId: 1 });
      clearPendingFlags();
    }
  });

  test('AC-PAY-018-02-01', async () => {
    // "a rule is created, changed, enabled or disabled ... who, when, old and new values are
    //  audited (AUD-PAY-003)"
    const created = await saveRiskRuleAsync({
      name: 'Audited rule',
      type: RULE_TYPE.velocity,
      action: RULE_ACTION.flag,
      threshold: 5,
      windowMinutes: 30,
      actor: 'risk@example.com',
      storeId: 1,
    });
    const changed = await saveRiskRuleAsync({
      id: created.rule.id,
      name: 'Audited rule',
      type: RULE_TYPE.velocity,
      action: RULE_ACTION.flag,
      threshold: 8,
      windowMinutes: 30,
      actor: 'risk@example.com',
      storeId: 1,
    });
    const switched = await setRiskRuleActiveAsync({
      id: created.rule.id, isActive: false, actor: 'risk@example.com', storeId: 1,
    });
    assert.equal(changed.ok, true);
    assert.equal(switched.rule.isActive, false);
    const trail = await auditTrailAsync({ event: 'AUD-PAY-003', entity: 'RiskRule' });
    const entries = trail.filter((e) => Number(e.entityId) === Number(created.rule.id));
    assert.ok(entries.length >= 3, 'created, changed and switched off are all audited');
    const change = entries.find((e) => e.before?.threshold === 5);
    assert.ok(change, 'with the old value');
    assert.equal(change.after.threshold, 8, 'and the new one');
    assert.equal(change.actor, 'risk@example.com');
  });

  test('AC-PAY-018-02-02', async () => {
    // "when PLT-004 is delivered (held by WF-ENG) the change follows its approval and rollback
    //  flow before it takes effect; until then the change takes effect when saved by a user
    //  holding the PAY risk-rule permission, the previous rule version is kept so it can be
    //  restored, and the audit trail records old and new values"
    const created = await saveRiskRuleAsync({
      name: 'Rule with versions',
      type: RULE_TYPE.velocity,
      action: RULE_ACTION.flag,
      threshold: 3,
      windowMinutes: 15,
      actor: 'risk@example.com',
      storeId: 1,
    });
    assert.equal(created.controlledConfiguration.decision, 'WF-ENG');
    assert.match(created.controlledConfiguration.label, /Prototype default - decision WF-ENG pending/);
    assert.equal(CONTROLLED_CONFIGURATION.registeredWith, 'PRD-PLT-004 (IC-PLT-03)');

    const changed = await saveRiskRuleAsync({
      id: created.rule.id,
      name: 'Rule with versions',
      type: RULE_TYPE.velocity,
      action: RULE_ACTION.flag,
      threshold: 9,
      windowMinutes: 15,
      actor: 'risk@example.com',
      storeId: 1,
    });
    assert.equal(changed.previousVersionKept, true, 'the previous version is kept');
    assert.equal(changed.rule.threshold, 9, 'and the change took effect when it was saved');

    const restored = await restoreVersionAsync({
      ruleId: created.rule.id, version: 1, actor: 'risk@example.com', storeId: 1,
    });
    assert.equal(restored.ok, true);
    assert.equal(restored.rule.threshold, 3, 'so it can be restored');

    // and the screen is behind the risk permission
    const denied = await api.post('/api/payments/admin/risk/rules', { name: 'x', type: 'velocity', action: 'Flag' }, SESSIONS.catalogue);
    assert.equal(denied.permission, 'Payments.Core.Risk.CreateEditDelete');
    await setRiskRuleActiveAsync({ id: created.rule.id, isActive: false, storeId: 1 });
  });

  test('AC-PAY-018-03-01', async () => {
    // "a customer has an active restriction ... checkout is blocked with message
    //  Pay.CheckoutRestricted, which does not state the reason"
    const product = await productAsync();
    const { sessionId, customer } = await signedInAsync('risk-restricted');
    await api.post('/api/checkout-area/cart/items', { productId: product.id, quantity: 1 }, sessionId);
    // the entry belongs to SEL-013, which owns the lists; PAY only reads them
    const added = await addEntryAsync({
      subjectType: 'email',
      value: customer.email,
      listType: 'Block',
      scope: 'checkout',
      reason: 'suspected fraud (not shown to the shopper)',
      createdBy: 'risk@example.com',
    });
    const entry = added.entry;
    try {
      const restriction = await restrictionForAsync({ customer });
      assert.equal(restriction.restricted, true);
      assert.equal(restriction.messageKey, 'Pay.CheckoutRestricted');
      assert.equal(restriction.reasonShownToShopper, false);

      const refused = await api.post('/api/checkout-area/checkout/confirm', {
        paymentMethodSystemName: MOBILE, termsAccepted: true, paymentData: { phone: '265880000001' },
      }, sessionId);
      assert.equal(refused.ok, false);
      assert.equal(refused.messageKey, 'Pay.CheckoutRestricted');
      assert.equal(refused.message, 'We cannot complete this checkout. Please contact us for help.');
      assert.equal(
        /suspected fraud/i.test(JSON.stringify(refused)),
        false,
        'the message does not state the reason',
      );
    } finally {
      await repository('ListEntry').deleteAsync(entry.id);
    }
  });

  test('AC-PAY-018-03-02', async () => {
    // "a SEL-013 list entry of type Block with scope checkout or all is Active for the customer,
    //  their email, phone, IP address or device ... PAY-018 enforces it exactly as in
    //  AC-PAY-018-03-01; PAY keeps no copy of the list"
    const { customer } = await signedInAsync('risk-sel-list');
    const byPhone = (await addEntryAsync({
      subjectType: 'phone',
      value: customer.phone,
      listType: 'Block',
      scope: 'all',
      reason: 'on the platform list',
      createdBy: 'risk@example.com',
    })).entry;
    try {
      const restriction = await restrictionForAsync({ phone: customer.phone });
      assert.equal(restriction.restricted, true);
      assert.equal(restriction.owner, 'PRD-SEL-013');
      assert.equal(restriction.payKeepsNoCopy, true);
      assert.equal(Number(restriction.entryId), Number(byPhone.id), 'the SEL-013 row itself');

      // an entry of another scope is not a checkout restriction
      await changeEntryAsync({ entryId: byPhone.id, scope: 'registration', actor: 'risk@example.com' });
      assert.equal((await restrictionForAsync({ phone: customer.phone })).restricted, false);

      // and PAY holds no list of its own
      const view = await api.get('/api/payments/admin/risk', SESSIONS.finance);
      assert.match(view.listOwner, /PRD-SEL-013/);
      assert.equal((await repository('PayBlockList').getAllAsync()).length, 0);
    } finally {
      await repository('ListEntry').deleteAsync(byPhone.id);
    }
  });
});
