// PAY-004 mobile money (the framework), with the three provider adapters built on it:
// PAY-028 M-Pesa (Kenya), PAY-029 TNM Mpamba and PAY-030 Airtel Money.
//
// One framework, one flow: a request is pushed to the handset, the shopper confirms with their
// PIN, and the provider's callback - verified by the PAY-024 SDK - moves the transaction along
// SM-PAY-01. A provider is added by registering an adapter, not by changing the framework
// (AC-PAY-004-05-01).
//
// What PAY does not own: the unpaid-order timeout. BR-PAY-013 gives it to INV-004, which cancels
// through CancelOrderAsync (that returns the stock); PAY keeps no stock hold and no timeout.

import { mockRegistry } from '@product/mocks';
import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { resource, sendAsync } from '../../../core/messages.js';
import {
  registerConnector, connectorFor, verifyCallbackAsync, callAsync, METHOD_TYPE, RECURRING_TYPE,
} from './connector.js';
import {
  beginAttemptAsync, applyCallbackAsync, transitionAsync, attemptsForOrderAsync, ordersOfAsync, TX,
} from './transactions.js';
import { issueReferenceAsync } from './reference.js';
import { openRefundAsync, sendToProviderAsync, completeRefundAsync } from './refunds.js';

const txRepo = () => repository('PaymentTransaction');

/** AC-PAY-028-01-02 is held: the settlement currency of an M-Pesa payment follows C-FX. */
export const SETTLEMENT_HOLD = {
  feature: 'PRD-PAY-028',
  criterion: 'AC-PAY-028-01-02',
  decision: 'C-FX',
  label: 'Prototype default - decision C-FX pending',
  note: 'the payment settles in the currency of the order; the conversion rule waits on C-FX',
};

export function mobileMoneyProviders() {
  return Object.values(mockRegistry)
    .filter((a) => a.category === 'payment' && a.kind === 'mobile-money')
    .map((a) => ({
      systemName: a.systemName,
      name: a.name,
      feature: a.feature,
      country: a.country,
      supportsQr: a.supportsQr === true,
      supportsRefund: a.supportsRefund !== false,
      requiresPhone: true,
      hold: a.feature === 'PRD-PAY-028' ? SETTLEMENT_HOLD : null,
    }));
}

/**
 * AC-PAY-004-05-01: a new provider adapter implements the SDK operations and appears as a
 * mobile-money option; the framework is not touched.
 */
export async function registerMobileMoneyProviderAsync({
  systemName, name, feature = 'PRD-PAY-004', country = null, adapter = null,
  supportsQr = false, supportsGroupPayment = true,
}) {
  const rail = adapter ?? mockRegistry[systemName] ?? null;
  if (!rail) return { ok: false, message: `no adapter was supplied for ${systemName}` };
  const connector = registerConnector({
    systemName,
    name: name ?? rail.name ?? systemName,
    feature,
    methodType: METHOD_TYPE.Standard,
    recurringPaymentType: RECURRING_TYPE.Manual,
    supportsGroupPayment,
    implementsPaymentMethod: true,
    capabilities: {
      InitiatePayment: true,
      HandleCallback: true,
      QueryStatus: true,
      Reverse: true,
      Refund: rail.supportsRefund !== false,
      GetStatement: false,
      Payout: false,
    },
    secretKeys: ['apikey'],
    operations: {
      InitiatePayment: (args) => rail.processPaymentAsync(args),
      HandleCallback: (args) => rail.confirmPushAsync(args),
      QueryStatus: (args) => rail.queryStatusAsync(args),
      Reverse: (args) => rail.reverseAsync(args),
      Refund: (args) => rail.refundAsync(args),
    },
  });
  return {
    ok: true,
    connector,
    country,
    supportsQr,
    frameworkChanged: false,
    appearsAsMobileMoneyOption: true,
    rule: 'AC-PAY-004-05-01',
  };
}

/* ======================================================== the request on the handset === */

/** The wait time and query count are PAY settings whose values are not stated in source. */
export async function waitSettingsAsync(storeId = 1) {
  return {
    waitSeconds: await getSettingAsync('pay.mobilemoney.waitseconds', storeId, null),
    statusQueryCount: await getSettingAsync('pay.mobilemoney.statusquerycount', storeId, null),
    notStatedInSource: true,
    keys: ['pay.mobilemoney.waitseconds', 'pay.mobilemoney.statusquerycount'],
  };
}

/**
 * AC-PAY-004-01-01: the shopper's number is taken, the request is pushed through the adapter and
 * the transaction becomes Pending. The order itself is placed by the CHK-003 host, which is what
 * decrements the stock (native).
 */
export async function requestPaymentAsync({
  systemName, phone, amount, currency, checkoutReference = null, orderId = null, orderGuid = null,
  customer = null, storeId = 1,
}) {
  const connector = connectorFor(systemName);
  if (!connector) return { ok: false, message: `no mobile-money provider is registered as ${systemName}` };
  if (!phone) {
    return { ok: false, message: 'Enter the mobile number the payment request should go to.' };
  }
  const attempt = await beginAttemptAsync({
    systemName, amount, currency, checkoutReference, orderId, orderGuid, customer, storeId, data: { phone },
  });
  return {
    ...attempt,
    phone,
    pushSent: attempt.status === TX.Pending,
    customerAction: attempt.customerAction,
    waiting: await waitSettingsAsync(storeId),
    hold: systemName === 'Payments.MPesa' ? SETTLEMENT_HOLD : null,
  };
}

/**
 * AC-PAY-004-02-01: where the provider supports it, the same payment can be shown as a QR code
 * carrying the payment reference; the result comes back on the same callback route.
 */
export async function qrPaymentAsync({ transactionId, storeId = 1 }) {
  const transaction = await txRepo().getByIdAsync(Number(transactionId));
  if (!transaction) return { ok: false, message: 'no such payment transaction' };
  const systemName = transaction.methodSystemName ?? transaction.systemName;
  const rail = mockRegistry[systemName];
  if (!rail?.supportsQr) {
    return {
      ok: false,
      notSupported: true,
      message: `${rail?.name ?? systemName} does not support QR payments`,
    };
  }
  const issued = transaction.paymentReference
    ? { reference: transaction.paymentReference }
    : await issueReferenceAsync({ transactionId: transaction.id, prefix: 'QR', storeId });
  const qr = await rail.qrAsync({ reference: issued.reference, amount: transaction.amount });
  await txRepo().updateAsync({
    ...(await txRepo().getByIdAsync(transaction.id)),
    qrPayload: qr.qrPayload,
    qrExpiresInSeconds: qr.expiresInSeconds,
  });
  return {
    ok: true,
    reference: issued.reference,
    qrPayload: qr.qrPayload,
    expiresInSeconds: qr.expiresInSeconds,
    resultHandledAs: 'AC-PAY-004-01-02 (the provider callback)',
  };
}

/**
 * AC-PAY-004-01-02: the callback controller verifies the callback, matches the transaction by
 * reference, checks it is not already Successful, sets it Successful and calls
 * MarkOrderAsPaidAsync exactly once (BR-PAY-012).
 */
export async function providerCallbackAsync({
  systemName, providerRef, accept = true, signature = null, token = null, ip = null, storeId = 1,
}) {
  const verification = await verifyCallbackAsync({
    systemName, payload: { providerRef, accept }, signature, token, ip, storeId,
  });
  if (!verification.verified) {
    return {
      ok: false, verified: false, reason: verification.reason, nothingChanged: true,
    };
  }
  const matched = await txRepo().getOneAsync((t) => t.providerRef === providerRef);
  if (!matched) {
    return { ok: false, matched: false, message: `no payment transaction for ${providerRef}` };
  }
  const call = await callAsync(systemName, 'HandleCallback', { providerRef, accept });
  const applied = await applyCallbackAsync({
    providerRef,
    status: call.status === 'Paid' ? 'Paid' : 'Failed',
    verified: true,
    receipt: call.receipt ?? null,
    reason: call.reason ?? `the ${systemName} callback reported ${call.status}`,
    storeId,
  });
  const row = await txRepo().getByIdAsync(matched.id);
  return {
    ...applied,
    verified: true,
    matchedByReference: providerRef,
    transactionStatus: row.status,
    receipt: row.receipt ?? null,
    messageKey: row.status === TX.Failed ? 'Pay.Status.Failed' : null,
    message: row.status === TX.Failed ? resource('Pay.Status.Failed') : null,
    retryWithinWindow: row.status === TX.Failed,
  };
}

/* ================================== AC-PAY-004-01-03 the status-query task ============= */

/**
 * The IScheduleTask that asks the provider about payments no callback arrived for. If the
 * provider still does not know, the transaction stays Pending and is listed as a console
 * exception (PAY-019).
 */
export async function runStatusQueryTaskAsync({
  storeId = 1, now = Date.now(), reportAs = null,
}) {
  const waiting = await waitSettingsAsync(storeId);
  const waitSeconds = Number(waiting.waitSeconds ?? 0);
  const maxQueries = Number(waiting.statusQueryCount ?? 0);
  const pending = await txRepo().getAllAsync((t) => t.status === TX.Pending
    && Number(t.storeId ?? 1) === Number(storeId));
  const queried = [];
  for (const transaction of pending) {
    const systemName = transaction.methodSystemName ?? transaction.systemName;
    const connector = connectorFor(systemName);
    if (!connector || connector.capabilities.QueryStatus !== true) continue;
    const age = (now - Date.parse(transaction.createdOnUtc ?? new Date().toISOString())) / 1000;
    if (waitSeconds && age < waitSeconds) continue;
    const already = Number(transaction.statusQueries ?? 0);
    if (maxQueries && already >= maxQueries) continue;

    const answer = await callAsync(systemName, 'QueryStatus', {
      providerRef: transaction.providerRef, reportAs,
    });
    await txRepo().updateAsync({
      ...(await txRepo().getByIdAsync(transaction.id)),
      statusQueries: already + 1,
      lastStatusQueryOnUtc: new Date().toISOString(),
    });
    if (answer.status === 'Paid' || answer.status === 'Successful') {
      await applyCallbackAsync({
        providerRef: transaction.providerRef,
        status: 'Paid',
        verified: true,
        reason: 'the status query found the payment had succeeded',
        storeId,
      });
      queried.push({ providerRef: transaction.providerRef, result: 'Successful' });
      continue;
    }
    if (answer.status === 'Failed') {
      await transitionAsync({
        transactionId: transaction.id,
        to: TX.Failed,
        trigger: 'callback / status: failure, shopper rejects',
        reason: 'the status query found the payment had failed',
        storeId,
      });
      queried.push({ providerRef: transaction.providerRef, result: 'Failed' });
      continue;
    }
    // still unknown: the transaction stays Pending and the console gets an exception
    const open = await repository('PaymentException').getOneAsync(
      (e) => e.kind === 'status-unknown' && Number(e.transactionId) === Number(transaction.id),
    );
    if (!open) {
      await repository('PaymentException').insertAsync({
        kind: 'status-unknown',
        transactionId: transaction.id,
        orderNumber: transaction.orderNumber ?? null,
        checkoutReference: transaction.checkoutReference ?? null,
        amount: transaction.amount,
        providerRef: transaction.providerRef,
        feature: 'PRD-PAY-004',
        note: 'no callback arrived and the provider does not know the payment; it stays pending',
        listedIn: 'PAY-019 payments operations console',
        createdOnUtc: new Date().toISOString(),
      });
    }
    queried.push({ providerRef: transaction.providerRef, result: 'Unknown', staysPending: true });
  }
  return {
    ok: true,
    task: 'IScheduleTask: mobile-money status query',
    pendingSeen: pending.length,
    queried,
    waiting,
  };
}

/* ===================================== AC-PAY-004-03-01 a reversal by the provider ===== */

/**
 * The provider reports that it reversed a payment: the transaction becomes Reversed, the order is
 * refunded offline (or partially, if a refund already exists), finance is notified and the event
 * is audited AUD-PAY-004.
 */
export async function recordReversalAsync({
  providerRef, amount = null, reason = null, actor = 'provider', storeId = 1,
}) {
  const transaction = await txRepo().getOneAsync((t) => t.providerRef === providerRef);
  if (!transaction) return { ok: false, message: `no payment transaction for ${providerRef}` };
  if (transaction.status !== TX.Successful) {
    return {
      ok: false,
      refused: true,
      message: `only a successful payment can be reversed; this one is ${transaction.status}`,
    };
  }
  const moved = await transitionAsync({
    transactionId: transaction.id,
    to: TX.Reversed,
    trigger: 'provider reversal or lost chargeback',
    reason: reason ?? 'the provider reversed the payment',
    actor,
    storeId,
    amount,
  });
  const orders = await ordersOfAsync(await txRepo().getByIdAsync(transaction.id));
  for (const { order } of orders) {
    await sendAsync({
      event: 'Pay.ReversalRecorded',
      to: await getSettingAsync('pay.financenotificationemail', storeId, 'finance@example.com'),
      tokens: { reference: providerRef, order: order.orderNumber },
      storeId,
    }).catch(() => {});
  }
  await auditAsync({
    event: 'AUD-PAY-004',
    area: 'PAY',
    feature: 'PRD-PAY-004',
    entity: 'PaymentTransaction',
    entityId: transaction.id,
    actor,
    storeId,
    before: { status: TX.Successful },
    after: { status: TX.Reversed, amount: amount ?? transaction.amount, providerReference: providerRef },
    note: reason ?? 'the provider reversed the payment',
  });
  return {
    ok: true,
    transaction: moved.transaction,
    nativeMethod: moved.orders[0]?.through ?? null,
    orders: moved.orders,
    financeNotified: true,
    messageKey: 'Pay.ReversalRecorded',
    message: resource('Pay.ReversalRecorded', { reference: providerRef, order: orders[0]?.order?.orderNumber ?? '' }),
    audited: 'AUD-PAY-004',
  };
}

/* ==================================== AC-PAY-004-04-01 a refund to the wallet ========== */

/**
 * Where the provider supports refunds to the wallet, the refund goes through the adapter and the
 * record moves Initiated -> Processing -> Completed; the native refund is recorded only on
 * completion (BR-PAY-083).
 */
export async function refundToWalletAsync({
  orderNumber, amount = null, reason = null, actor = 'finance', storeId = 1, completeNow = true,
}) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const attempts = await attemptsForOrderAsync(order);
  // a payment that arrived after the order was cancelled is refunded too, provider-side only
  // (SuccessfulAfterCancel, BR-PAY-083)
  const transaction = attempts.find(
    (t) => [TX.Successful, TX.PartiallyRefunded, TX.SuccessfulAfterCancel].includes(t.status),
  ) ?? null;
  if (!transaction) return { ok: false, message: 'this order has no successful mobile-money payment' };
  const systemName = transaction.methodSystemName ?? transaction.systemName;
  const connector = connectorFor(systemName);
  if (connector?.capabilities.Refund !== true) {
    return {
      ok: false,
      notSupported: true,
      message: `${connector?.name ?? systemName} does not support refunds to the wallet`,
      manualPath: 'staff refund in the provider portal and record it as an offline refund',
    };
  }
  const opened = await openRefundAsync({
    transactionId: transaction.id,
    amount: amount ?? Number((Number(order.total) - Number(order.refundedAmount ?? 0)).toFixed(2)),
    reason,
    sourceType: 'Manual',
    requestedBy: actor,
    storeId,
    orderNumber,
  });
  if (opened.ok !== true) return opened;
  const sent = await sendToProviderAsync({ refundId: opened.refund.id, actor, storeId });
  if (sent.ok !== true) return sent;
  if (!completeNow) {
    return {
      ok: true,
      refund: sent.refund,
      state: sent.state,
      nativeRefundRecorded: false,
      rule: 'BR-PAY-083 (the native refund waits for the provider)',
    };
  }
  const done = await completeRefundAsync({ refundId: opened.refund.id, actor, storeId });
  return { ...done, provider: systemName, toWallet: true };
}

/** What the mobile-money waiting page shows while a push is outstanding. */
export async function waitingStateAsync({ providerRef, storeId = 1 }) {
  const transaction = await txRepo().getOneAsync((t) => t.providerRef === providerRef);
  if (!transaction) return { ok: false, message: 'no payment is waiting for that reference' };
  const systemName = transaction.methodSystemName ?? transaction.systemName;
  const rail = mockRegistry[systemName];
  const orders = await ordersOfAsync(transaction);
  return {
    ok: true,
    providerRef,
    transactionId: transaction.id,
    provider: rail?.name ?? systemName,
    status: transaction.status,
    amount: transaction.amount,
    currency: transaction.currency,
    customerAction: transaction.customerAction ?? null,
    supportsQr: rail?.supportsQr === true,
    qrPayload: transaction.qrPayload ?? null,
    paymentReference: transaction.paymentReference ?? null,
    orderNumbers: orders.map(({ order }) => order.orderNumber),
    statusQueries: transaction.statusQueries ?? 0,
    waiting: await waitSettingsAsync(storeId),
    messageKey: transaction.status === TX.Failed
      ? 'Pay.Status.Failed'
      : transaction.status === TX.Successful ? null : 'Pay.Status.Pending',
    message: transaction.status === TX.Failed
      ? resource('Pay.Status.Failed')
      : transaction.status === TX.Successful ? null : resource('Pay.Status.Pending'),
  };
}
