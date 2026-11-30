// PAY-016 refunds: the Refund record, its state model SM-PAY-02, the approval a large refund
// needs, the limits a refund may not exceed, and the proportional adjustment of fees, commission
// and splits when part of an order is refunded.
//
// The lifecycle is Initiated -> Processing -> Completed | Failed, with the native order refund
// recorded only on Completed (BR-PAY-083), and never for a transaction in SuccessfulAfterCancel,
// where the refund is provider-side only and the order stays Cancelled.
//
// IC-PAY-05 is the only entry for a refund raised outside PAY, and it accepts calls from RET-005
// and from PAY itself (BR-PAY-084). Every request carries an idempotency key: a repeated key
// returns the first Refund and creates nothing.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { resource, sendAsync } from '../../../core/messages.js';
import { publishAsync } from '../../../core/events.js';
import { getSettingAsync } from '../../../core/settings.js';
import { withLockAsync } from '../../../core/locker.js';
import { refundOfflineAsync, payOrderLockKey } from '../../product-chk/services/order-processing.js';
import { providerCallAsync, connectorFor } from './connector.js';
import { TX, transitionAsync, payCheckoutLockKey } from './transactions.js';
import { feeAdjustmentForAsync, applyFeeAdjustmentAsync } from './fees.js';

const refundRepo = () => repository('Refund');

/** SM-PAY-02, with the state a refund waits in while it is above the approval threshold. */
export const REFUND_STATE = {
  AwaitingApproval: 'AwaitingApproval',
  Initiated: 'Initiated',
  Processing: 'Processing',
  Completed: 'Completed',
  Failed: 'Failed',
};

/** The components an order-level part of a refund may carry (BR-PAY-085). */
export const REFUND_COMPONENT = {
  Line: 'Line', Shipping: 'Shipping', PaymentFee: 'PaymentFee', CheckoutAttribute: 'CheckoutAttribute',
};

/** BR-PAY-084: who may raise a refund through IC-PAY-05. */
export const REFUND_CALLERS = ['PRD-RET-005', 'PRD-PAY-016', 'PAY'];

export const SM_PAY_02 = [
  { from: null, trigger: 'refund requested', to: REFUND_STATE.Initiated, guard: 'BR-PAY-081; approval if above threshold' },
  { from: REFUND_STATE.Initiated, trigger: 'sent to provider', to: REFUND_STATE.Processing },
  { from: REFUND_STATE.Processing, trigger: 'provider confirms', to: REFUND_STATE.Completed, action: 'native refund recorded (except SuccessfulAfterCancel: PAY record and OrderNote only)' },
  { from: REFUND_STATE.Processing, trigger: 'provider rejects', to: REFUND_STATE.Failed, action: 'finance alerted' },
];

const allowed = (from, to) => SM_PAY_02.some((t) => t.from === (from ?? null) && t.to === to)
  // the approval gate sits in front of the SM-PAY-02 entry transition (AC-PAY-016-01-04)
  || (from === REFUND_STATE.AwaitingApproval && to === REFUND_STATE.Initiated);

const money = (value) => Number(Number(value ?? 0).toFixed(2));

async function auditRefundAsync({
  refund, before, after, actor, storeId, note,
}) {
  await auditAsync({
    event: 'AUD-PAY-001',
    area: 'PAY',
    feature: 'PRD-PAY-016',
    entity: 'Refund',
    entityId: refund.id,
    actor: actor ?? 'finance',
    storeId,
    before,
    after,
    note,
  });
}

/** Opens a refund against a transaction. The money has not moved yet. */
export async function openRefundAsync({
  transactionId, amount, reason = null, sourceType = 'Manual', sourceId = null,
  requestedBy = 'finance', storeId = 1, orderNumber = null, destination = null,
}) {
  const transaction = await repository('PaymentTransaction').getByIdAsync(Number(transactionId));
  if (!transaction) return { ok: false, message: 'no such payment transaction' };
  const order = transaction.orderId
    ? await repository('Order').getByIdAsync(Number(transaction.orderId))
    : orderNumber
      ? await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber)
      : null;
  const value = Number(amount ?? transaction.amount);
  const refund = await refundRepo().insertAsync({
    transactionId: transaction.id,
    orderId: order?.id ?? null,
    orderNumber: order?.orderNumber ?? orderNumber ?? null,
    checkoutSessionId: transaction.checkoutSessionId ?? null,
    amount: value,
    customerCurrencyAmount: value,
    currency: transaction.currency ?? null,
    reason,
    status: REFUND_STATE.Initiated,
    sourceType,
    sourceId,
    requestedBy,
    approvedBy: null,
    providerReference: null,
    expectedCompletionDays: await expectedDaysAsync(transaction.methodSystemName ?? transaction.systemName, storeId),
    providerSideOnly: transaction.status === TX.SuccessfulAfterCancel,
    // PAY-009 AC-PAY-009-03-01: 'wallet' when the shopper asked for the money in their wallet,
    // otherwise it goes back the way they paid
    destination: destination === 'wallet' ? 'wallet' : null,
    storeId,
    createdOnUtc: new Date().toISOString(),
  });
  await auditRefundAsync({
    refund,
    after: { status: REFUND_STATE.Initiated, amount: value },
    actor: requestedBy,
    storeId,
    note: `a refund of ${value} was opened for ${refund.orderNumber ?? 'a checkout with no order'}`,
  });
  return { ok: true, refund, state: REFUND_STATE.Initiated };
}

/**
 * "Expected refund time per method" is required by the client source but its values are not
 * stated (section 10.2), so it is a setting with no default.
 */
export async function expectedDaysAsync(systemName, storeId = 1) {
  const { getSettingAsync } = await import('../../../core/settings.js');
  return getSettingAsync(`pay.refund.expecteddays.${String(systemName ?? '').toLowerCase()}`, storeId, null);
}

/** Sends the refund to the provider through the PAY-024 connector: Initiated -> Processing. */
export async function sendToProviderAsync({
  refundId, actor = 'finance', storeId = 1,
}) {
  const refund = await refundRepo().getByIdAsync(Number(refundId));
  if (!refund) return { ok: false, message: 'no such refund' };
  if (!allowed(refund.status, REFUND_STATE.Processing)) {
    return { ok: false, refused: true, message: `SM-PAY-02 does not allow ${refund.status} to Processing` };
  }
  const transaction = await repository('PaymentTransaction').getByIdAsync(Number(refund.transactionId));
  const call = await providerCallAsync({
    systemName: transaction.methodSystemName ?? transaction.systemName,
    operation: 'Refund',
    storeId,
    args: { providerRef: transaction.providerRef, amount: refund.amount, lines: refund.lines ?? [] },
  });
  if (call.notSupported) {
    return {
      ok: false,
      notSupported: true,
      manualPath: call.manualPath,
      message: call.message,
      refund,
    };
  }
  const saved = await refundRepo().updateAsync({
    ...refund,
    status: REFUND_STATE.Processing,
    providerReference: call.refundRef ?? call.providerRef ?? null,
    sentOnUtc: new Date().toISOString(),
  });
  await auditRefundAsync({
    refund: saved,
    before: { status: refund.status },
    after: { status: REFUND_STATE.Processing, providerReference: saved.providerReference },
    actor,
    storeId,
    note: 'the refund was sent to the provider',
  });
  return { ok: true, refund: saved, state: REFUND_STATE.Processing };
}

/**
 * The provider confirms: Processing -> Completed. Only now is the native order refund recorded
 * (BR-PAY-083), so the native OrderRefunded notification goes out once. A transaction in
 * SuccessfulAfterCancel gets an order note instead, because the order is Cancelled and its
 * payment status is Pending, where the native refund methods would throw.
 */
export async function completeRefundAsync({
  refundId, actor = 'finance', storeId = 1, providerReference = null,
}) {
  const refund = await refundRepo().getByIdAsync(Number(refundId));
  if (!refund) return { ok: false, message: 'no such refund' };
  if (!allowed(refund.status, REFUND_STATE.Completed)) {
    return { ok: false, refused: true, message: `SM-PAY-02 does not allow ${refund.status} to Completed` };
  }
  const transaction = await repository('PaymentTransaction').getByIdAsync(Number(refund.transactionId));
  const saved = await refundRepo().updateAsync({
    ...refund,
    status: REFUND_STATE.Completed,
    providerReference: providerReference ?? refund.providerReference,
    completedOnUtc: new Date().toISOString(),
  });

  let nativeRefund = null;
  let orderNote = null;
  // BR-PAY-051: the fee, commission and split amounts of the refunded lines are reduced in
  // proportion. PAY-016 is the one owner of this calculation; order-level parts are not split.
  const refundLines = await repository('RefundLine')
    .getAllAsync((l) => Number(l.refundId) === Number(refund.id));
  const itemLines = refundLines
    .filter((l) => l.orderItemId)
    .map((l) => ({ orderItemId: l.orderItemId, amount: Number(l.amount) }));
  const adjustment = refund.orderId && itemLines.length
    ? await proportionalAdjustmentAsync({ orderId: refund.orderId, lines: itemLines })
    : null;
  if (adjustment?.fees?.adjustments?.length) {
    await applyFeeAdjustmentAsync({ orderId: refund.orderId, adjustments: adjustment.fees.adjustments });
  }
  // AC-PAY-010-01-03: the split rows themselves are reduced by the same proportions
  let splitReversal = null;
  if (adjustment?.splits?.length) {
    const { reverseSplitsAsync } = await import('./splits.js');
    splitReversal = await reverseSplitsAsync({
      orderId: refund.orderId,
      adjustments: adjustment.splits.map((row) => ({
        splitId: row.splitId,
        orderItemId: row.orderItemId,
        sellerShare: row.sellerShare,
        logisticsFee: row.logisticsFee,
        commissionTax: row.commissionTax,
        refunded: itemLines.find((l) => Number(l.orderItemId) === Number(row.orderItemId))?.amount ?? 0,
      })),
      actor,
      storeId,
    });
  }

  // AC-PAY-009-03-01: where the shopper asked for the money in their wallet, the wallet is
  // credited and the ledger entry carries the order reference. PAY-009 owns the wallet half.
  let walletCredit = null;
  if (refund.destination === 'wallet' && refund.orderId) {
    const { creditRefundAsync } = await import('./wallet.js');
    const order = await repository('Order').getByIdAsync(Number(refund.orderId));
    walletCredit = await creditRefundAsync({
      customerId: order?.customerId ?? null,
      amount: refund.amount,
      orderId: refund.orderId,
      refundId: refund.id,
      actor,
      storeId,
    });
  }

  if (refund.providerSideOnly === true || transaction?.status === TX.SuccessfulAfterCancel) {
    orderNote = await repository('OrderNote').insertAsync({
      orderId: refund.orderId,
      note: refund.sourceType === 'PlacementFailure'
        ? `A refund of ${refund.amount} was made by the provider for the part of checkout ${refund.checkoutSessionId} that reached no order (reference ${saved.providerReference ?? 'not given'}).`
        : `A refund of ${refund.amount} was made by the provider after the order was cancelled (reference ${saved.providerReference ?? 'not given'}).`,
      displayToCustomer: true,
      checkoutReference: refund.checkoutSessionId ?? null,
      createdOnUtc: new Date().toISOString(),
    });
    if (refund.sourceType === 'PlacementFailure' && transaction) {
      await repository('PaymentTransaction').updateAsync({
        ...transaction,
        refundedUnlinkedShare: money(Number(transaction.refundedUnlinkedShare ?? 0) + Number(refund.amount)),
      });
    }
  } else if (refund.orderId) {
    nativeRefund = await refundOfflineAsync({
      orderId: refund.orderId,
      amount: refund.amount,
      actor,
      storeId,
      feature: 'PRD-PAY-016',
      note: 'the provider confirmed the refund (BR-PAY-083: recorded on completion only)',
    });
    const to = Number(nativeRefund.order?.refundedAmount ?? 0) >= Number(nativeRefund.order?.total ?? 0)
      ? TX.Refunded
      : TX.PartiallyRefunded;
    if (transaction && transaction.status === TX.Successful) {
      await transitionAsync({
        transactionId: transaction.id,
        to,
        trigger: 'refund completed (full / part)',
        reason: 'the provider confirmed the refund',
        actor,
        storeId,
        amount: refund.amount,
        applyToOrders: false,
      });
    }
  }
  await auditRefundAsync({
    refund: saved,
    before: { status: refund.status },
    after: { status: REFUND_STATE.Completed, amount: refund.amount },
    actor,
    storeId,
    note: orderNote
      ? 'the provider refunded a payment that arrived after cancellation; no native refund was recorded'
      : 'the refund was completed and recorded on the order',
  });

  // AC-PAY-016-01-03: the native OrderRefunded notification goes out once, when the native
  // refund is recorded - not when the refund was requested or sent
  const notifications = [];
  if (nativeRefund?.ok) {
    await publishAsync('OrderRefundedEvent', { order: nativeRefund.order, amount: refund.amount });
    notifications.push('OrderRefunded (native, once)');
  }
  await sendAsync({
    event: 'Pay.RefundStatus',
    to: saved.orderNumber ? (await customerEmailAsync(saved.orderNumber)) : null,
    tokens: { order: saved.orderNumber ?? saved.checkoutSessionId ?? '', status: REFUND_STATE.Completed },
    storeId,
  }).catch(() => {});
  notifications.push('Pay.RefundStatus');

  // AC-PAY-016-01-05: the module event a RET-sourced refund raises, carrying its source
  await publishAsync('Refund.Completed', {
    refundId: saved.id,
    orderId: saved.orderId ?? null,
    orderNumber: saved.orderNumber,
    amount: saved.amount,
    sourceType: saved.sourceType,
    sourceId: saved.sourceId,
    storeId,
    consumersOnlyEnqueue: true,
  });

  return {
    ok: true,
    refund: saved,
    state: REFUND_STATE.Completed,
    nativeRefundRecorded: Boolean(nativeRefund?.ok),
    nativeMethod: nativeRefund?.through ?? null,
    orderNoteOnly: Boolean(orderNote),
    adjustment,
    splitReversal,
    walletCredit,
    destination: refund.destination ?? 'the way the shopper paid',
    notifications,
    moduleEvent: 'Refund.Completed',
    messageKey: orderNote ? 'Pay.RefundAfterCancel' : 'Pay.RefundStatus',
    message: orderNote ? resource('Pay.RefundAfterCancel') : resource('Pay.RefundStatus', {
      order: saved.orderNumber ?? '', status: REFUND_STATE.Completed,
    }),
    customerTemplate: orderNote ? 'Pay.RefundAfterCancel.CustomerNotification' : 'OrderRefunded',
    rule: 'BR-PAY-083',
  };
}

async function customerEmailAsync(orderNumber) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  return order?.customerEmail ?? null;
}

export async function failRefundAsync({
  refundId, reason = null, actor = 'system', storeId = 1,
}) {
  const refund = await refundRepo().getByIdAsync(Number(refundId));
  if (!refund) return { ok: false, message: 'no such refund' };
  if (!allowed(refund.status, REFUND_STATE.Failed)) {
    return { ok: false, refused: true, message: `SM-PAY-02 does not allow ${refund.status} to Failed` };
  }
  const saved = await refundRepo().updateAsync({
    ...refund, status: REFUND_STATE.Failed, failureReason: reason, failedOnUtc: new Date().toISOString(),
  });
  await auditRefundAsync({
    refund: saved,
    before: { status: refund.status },
    after: { status: REFUND_STATE.Failed },
    actor,
    storeId,
    note: reason ?? 'the provider rejected the refund',
  });
  // AC-PAY-016-01-05: the same module event on failure, with the source of the request
  await publishAsync('Refund.Failed', {
    refundId: saved.id,
    orderNumber: saved.orderNumber,
    amount: saved.amount,
    sourceType: saved.sourceType,
    sourceId: saved.sourceId,
    reason,
    consumersOnlyEnqueue: true,
  });
  return {
    ok: true,
    refund: saved,
    state: REFUND_STATE.Failed,
    financeAlerted: true,
    moduleEvent: 'Refund.Failed',
  };
}

export async function refundsAsync({ orderNumber = null } = {}) {
  const rows = await refundRepo().getAllAsync();
  return rows
    .filter((r) => (orderNumber ? r.orderNumber === orderNumber : true))
    .slice()
    .reverse();
}

/* ===================================== PAY-016: the limits, the approval, the entry ==== */

/**
 * "Refund approval threshold | PAY settings (new) | Configurable (FR-245); value not stated", so
 * the key holds whatever the client pack states and nothing is assumed.
 */
export async function approvalThresholdAsync(storeId = 1) {
  const value = await getSettingAsync('pay.refund.approvalthreshold', storeId, null);
  return {
    threshold: value === null ? null : Number(value),
    key: 'pay.refund.approvalthreshold',
    notStatedInSource: value === null,
    rule: 'BR-PAY-080',
  };
}

/** What has already been refunded on one order line (BR-PAY-081). */
async function lineRefundedAsync(orderItemId) {
  const rows = await repository('RefundLine').getAllAsync(
    (l) => Number(l.orderItemId ?? 0) === Number(orderItemId),
  );
  const open = [];
  for (const row of rows) {
    const refund = await refundRepo().getByIdAsync(Number(row.refundId));
    if (refund && refund.status !== REFUND_STATE.Failed) open.push(row);
  }
  return money(open.reduce((sum, r) => sum + Number(r.amount), 0));
}

/**
 * BR-PAY-081: a refund cannot exceed the order total minus what is already refunded, nor, per
 * line, the line amount paid minus earlier line refunds. Order-level parts count against the
 * order limit only (BR-PAY-085).
 */
export async function checkLimitsAsync({
  order, lines = [], parts = [], amount = null,
}) {
  const requested = amount ?? money(
    lines.reduce((sum, l) => sum + Number(l.amount), 0)
    + parts.reduce((sum, p) => sum + Number(p.amount), 0),
  );
  const orderLimit = money(Number(order.total) - Number(order.refundedAmount ?? 0));
  if (requested > orderLimit) {
    return {
      ok: false,
      refused: true,
      requested,
      orderLimit,
      reason: `a refund of ${requested} is more than the ${orderLimit} left on the order`,
      rule: 'BR-PAY-081',
    };
  }
  for (const line of lines) {
    const item = await repository('OrderItem').getByIdAsync(Number(line.orderItemId));
    if (!item) {
      return {
        ok: false, refused: true, reason: `order line ${line.orderItemId} is not on this order`, rule: 'BR-PAY-081',
      };
    }
    const already = await lineRefundedAsync(line.orderItemId);
    const linePaid = money(item.subtotal ?? 0);
    if (money(Number(line.amount) + already) > linePaid) {
      return {
        ok: false,
        refused: true,
        orderItemId: line.orderItemId,
        linePaid,
        alreadyRefunded: already,
        reason: `line ${line.orderItemId} was paid ${linePaid} and ${already} is already refunded`,
        rule: 'BR-PAY-081',
      };
    }
  }
  return {
    ok: true, requested, orderLimit, rule: 'BR-PAY-081',
  };
}

/**
 * IC-PAY-05 (RET names it IC-RET-02): the one entry for a refund request. RET-005 is the refund
 * trigger owner; a call from any other module is refused and logged (BR-PAY-084).
 */
export async function requestRefundAsync({
  orderNumber = null, orderId = null, lines = [], parts = [], amount = null, reason = null,
  sourceType = 'Manual', sourceId = null, idempotencyKey = null, caller = 'PAY',
  requestedBy = 'finance', storeId = 1, checkoutSessionId = null, transactionId = null,
  destination = null,
}) {
  if (!REFUND_CALLERS.includes(caller)) {
    await repository('Log').insertAsync({
      level: 'Error',
      shortMessage: 'A refund request from another module was refused',
      fullMessage: `${caller} is not the refund-trigger owner; a refund outside PAY is raised through RET-005 (IC-RET-04), BR-PAY-084`,
      feature: 'PRD-PAY-016',
      createdOnUtc: new Date().toISOString(),
    });
    return {
      ok: false,
      refusedCaller: caller,
      acceptedFrom: REFUND_CALLERS,
      message: 'a refund raised outside PAY comes through RET-005',
      rule: 'BR-PAY-084',
    };
  }

  // a repeated idempotency key returns the first Refund and creates nothing
  if (idempotencyKey) {
    const first = await refundRepo().getOneAsync((r) => r.idempotencyKey === idempotencyKey);
    if (first) {
      return {
        ok: true,
        duplicate: true,
        createdNothing: true,
        refundId: first.id,
        refund: first,
        state: first.status,
        rule: 'BR-PAY-084',
      };
    }
  }

  // AC-PAY-016-01-08: a placement failure has no order, only the checkout and the group payment
  if (sourceType === 'PlacementFailure') {
    return placementFailureRefundAsync({
      checkoutSessionId,
      transactionId,
      amount,
      reason,
      sourceId,
      idempotencyKey,
      requestedBy,
      storeId,
    });
  }

  const order = orderId
    ? await repository('Order').getByIdAsync(Number(orderId))
    : await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };

  return withLockAsync(payOrderLockKey(order.id), async () => {
    const limits = await checkLimitsAsync({
      order, lines, parts, amount: amount ?? null,
    });
    if (!limits.ok) return limits;

    const attempts = await repository('PaymentTransaction').getAllAsync(
      (t) => Number(t.orderId ?? 0) === Number(order.id),
    );
    const linked = await repository('PaymentTransactionOrder')
      .getAllAsync((l) => Number(l.orderId) === Number(order.id));
    for (const link of linked) {
      const row = await repository('PaymentTransaction').getByIdAsync(Number(link.transactionId));
      if (row) attempts.push(row);
    }
    const transaction = attempts.find(
      (t) => [TX.Successful, TX.PartiallyRefunded, TX.SuccessfulAfterCancel].includes(t.status),
    ) ?? attempts[0] ?? null;
    if (!transaction) return { ok: false, message: 'this order has no payment to refund' };

    const { threshold } = await approvalThresholdAsync(storeId);
    const needsApproval = threshold !== null && limits.requested > Number(threshold);

    const opened = await openRefundAsync({
      transactionId: transaction.id,
      amount: limits.requested,
      reason,
      sourceType,
      sourceId,
      requestedBy,
      storeId,
      orderNumber: order.orderNumber,
      destination,
    });
    if (opened.ok !== true) return opened;

    const refund = await refundRepo().updateAsync({
      ...opened.refund,
      idempotencyKey: idempotencyKey ?? null,
      caller,
      status: needsApproval ? REFUND_STATE.AwaitingApproval : REFUND_STATE.Initiated,
      threshold: threshold ?? null,
    });

    // the lines and the order-level parts, each as a RefundLine (BR-PAY-085)
    const refundLines = [];
    for (const line of lines) {
      refundLines.push(await repository('RefundLine').insertAsync({
        refundId: refund.id,
        orderItemId: line.orderItemId,
        quantity: line.quantity ?? null,
        amount: money(line.amount),
        component: REFUND_COMPONENT.Line,
        storeId,
      }));
    }
    for (const part of parts) {
      refundLines.push(await repository('RefundLine').insertAsync({
        refundId: refund.id,
        orderItemId: null,
        amount: money(part.amount),
        component: part.component ?? REFUND_COMPONENT.Shipping,
        storeId,
      }));
    }

    if (needsApproval) {
      await sendAsync({
        event: 'Pay.RefundAwaitingApproval',
        to: await getSettingAsync('pay.financenotificationemail', storeId, 'finance@example.com'),
        tokens: { reference: refund.id, order: order.orderNumber },
        storeId,
      }).catch(() => {});
    }

    return {
      ok: true,
      refundId: refund.id,
      refund,
      state: refund.status,
      lines: refundLines,
      awaitingApproval: needsApproval,
      threshold: threshold ?? null,
      requesterCannotApprove: needsApproval ? requestedBy : null,
      limits,
      lock: payOrderLockKey(order.id),
      contract: 'IC-PAY-05 (RET names it IC-RET-02)',
    };
  });
}

/**
 * AC-PAY-016-01-08: a refund of the share of a group payment that never reached a sub-order. It
 * has no order, so no native refund method is called; the amount is checked against that share.
 */
async function placementFailureRefundAsync({
  checkoutSessionId, transactionId, amount, reason, sourceId, idempotencyKey, requestedBy, storeId,
}) {
  const transaction = transactionId
    ? await repository('PaymentTransaction').getByIdAsync(Number(transactionId))
    : await repository('PaymentTransaction').getOneAsync((t) => t.checkoutReference === checkoutSessionId);
  if (!transaction) return { ok: false, message: 'no group payment transaction for that checkout' };
  const reference = transaction.checkoutReference;

  return withLockAsync(payCheckoutLockKey(reference), async () => {
    const links = await repository('PaymentTransactionOrder')
      .getAllAsync((l) => Number(l.transactionId) === Number(transaction.id));
    const linkedVendors = [];
    for (const link of links) {
      const order = await repository('Order').getByIdAsync(Number(link.orderId));
      if (order) linkedVendors.push(Number(order.vendorId));
    }
    const unlinked = (transaction.shares ?? [])
      .filter((share) => !linkedVendors.includes(Number(share.vendorId)));
    const unlinkedTotal = money(unlinked.reduce((sum, share) => sum + Number(share.amount), 0));
    const earlier = (await refundRepo().getAllAsync((r) => Number(r.transactionId) === Number(transaction.id)
      && r.sourceType === 'PlacementFailure'
      && r.status !== REFUND_STATE.Failed))
      .reduce((sum, r) => sum + Number(r.amount), 0);
    const left = money(unlinkedTotal - earlier);
    const requested = money(amount ?? left);
    if (requested > left) {
      return {
        ok: false,
        refused: true,
        requested,
        unlinkedShare: unlinkedTotal,
        alreadyRefunded: money(earlier),
        left,
        reason: `the unlinked share of that checkout is ${unlinkedTotal} and ${money(earlier)} is already refunded`,
        rule: 'BR-PAY-085',
      };
    }
    const refund = await refundRepo().insertAsync({
      transactionId: transaction.id,
      orderId: null,
      orderNumber: null,
      checkoutSessionId: reference,
      amount: requested,
      currency: transaction.currency ?? null,
      reason,
      status: REFUND_STATE.Initiated,
      sourceType: 'PlacementFailure',
      sourceId,
      idempotencyKey: idempotencyKey ?? null,
      requestedBy,
      providerSideOnly: true,
      nativeRefundMethodCalled: false,
      storeId,
      createdOnUtc: new Date().toISOString(),
    });
    await auditRefundAsync({
      refund,
      after: { status: REFUND_STATE.Initiated, amount: requested },
      actor: requestedBy,
      storeId,
      note: 'a refund was opened for the share of a group payment that reached no sub-order',
    });
    return {
      ok: true,
      refundId: refund.id,
      refund,
      state: refund.status,
      orderless: true,
      unlinkedShare: unlinkedTotal,
      left,
      lock: payCheckoutLockKey(reference),
      noNativeOrderRefund: 'no order exists, so no native refund method is called',
      rule: 'BR-PAY-085',
    };
  });
}

/** BR-PAY-080: the person who asked for a refund above the threshold cannot approve it. */
export async function approveRefundAsync({
  refundId, approver, storeId = 1,
}) {
  const refund = await refundRepo().getByIdAsync(Number(refundId));
  if (!refund) return { ok: false, message: 'no such refund' };
  if (refund.status !== REFUND_STATE.AwaitingApproval) {
    return { ok: false, message: `that refund is ${refund.status}, not waiting for approval` };
  }
  if (String(approver).toLowerCase() === String(refund.requestedBy).toLowerCase()) {
    return {
      ok: false,
      refused: true,
      segregationOfDuties: true,
      message: 'the person who asked for this refund cannot approve it',
      rule: 'BR-PAY-080',
    };
  }
  const saved = await refundRepo().updateAsync({
    ...refund,
    status: REFUND_STATE.Initiated,
    approvedBy: approver,
    approvedOnUtc: new Date().toISOString(),
  });
  await auditRefundAsync({
    refund: saved,
    before: { status: REFUND_STATE.AwaitingApproval },
    after: { status: REFUND_STATE.Initiated, approvedBy: approver },
    actor: approver,
    storeId,
    note: 'a refund above the threshold was approved by a second person',
  });
  return { ok: true, refund: saved, state: saved.status };
}

export async function rejectRefundAsync({
  refundId, approver, reason = null, storeId = 1,
}) {
  const refund = await refundRepo().getByIdAsync(Number(refundId));
  if (!refund) return { ok: false, message: 'no such refund' };
  if (refund.status !== REFUND_STATE.AwaitingApproval) {
    return { ok: false, message: `that refund is ${refund.status}, not waiting for approval` };
  }
  const saved = await refundRepo().updateAsync({
    ...refund, status: REFUND_STATE.Failed, failureReason: reason ?? 'the approver refused it', decidedBy: approver,
  });
  await auditRefundAsync({
    refund: saved,
    before: { status: REFUND_STATE.AwaitingApproval },
    after: { status: REFUND_STATE.Failed },
    actor: approver,
    storeId,
    note: reason ?? 'a refund above the threshold was refused',
  });
  return { ok: true, refund: saved, state: saved.status };
}

/** The queue the approval screen shows. */
export async function approvalQueueAsync({ storeId = 1 } = {}) {
  const rows = await refundRepo().getAllAsync((r) => r.status === REFUND_STATE.AwaitingApproval
    && Number(r.storeId ?? 1) === Number(storeId));
  const { threshold, notStatedInSource } = await approvalThresholdAsync(storeId);
  return {
    threshold,
    thresholdNotStatedInSource: notStatedInSource,
    queue: rows.slice().reverse(),
    rule: 'BR-PAY-080',
  };
}

/* ============================ BR-PAY-051: what a partial refund does to the fee ======== */

/**
 * The proportional adjustment of fee, commission and split amounts for the refunded share of
 * each line. PAY-016 is the one owner of this calculation (AC-PAY-015-04-01).
 */
export async function proportionalAdjustmentAsync({ orderId, lines = [] }) {
  const fees = await feeAdjustmentForAsync({ orderId, lines });
  const splits = [];
  for (const line of lines) {
    const split = await repository('PaymentSplit')
      .getOneAsync((sp) => Number(sp.orderItemId) === Number(line.orderItemId));
    if (!split) continue;
    const item = await repository('OrderItem').getByIdAsync(Number(line.orderItemId));
    const paid = Number(item?.subtotal ?? 0);
    const share = paid > 0 ? Number(line.amount) / paid : 0;
    const sellerShare = money(Number(split.sellerShare ?? 0) * share);
    const logisticsFee = money(Number(split.logisticsFee ?? 0) * share);
    const commissionTax = money(Number(split.commissionTax ?? 0) * share);
    // BR-PAY-052: the rounding remainder goes to the platform commission line, so the parts
    // always sum to the refunded line amount
    const commission = money(Number(line.amount) * share * 0 + (
      money(Number(line.amount)) - sellerShare - logisticsFee - commissionTax
    ));
    splits.push({
      orderItemId: line.orderItemId,
      splitId: split.id,
      refundedShareOfLine: Number(share.toFixed(4)),
      sellerShare,
      logisticsFee,
      commissionTax,
      platformCommission: commission,
      sums: money(sellerShare + logisticsFee + commissionTax + commission) === money(line.amount),
    });
  }
  return {
    fees,
    splits,
    rule: 'BR-PAY-051 / BR-PAY-052',
    appliesTo: 'line amounts only; order-level parts are not split (BR-PAY-085)',
  };
}

/* ============================================= the refund a shopper is shown =========== */

/**
 * AC-PAY-016-02-01: the refund status and the expected completion time for that payment method,
 * on the shopper's own order.
 */
export async function refundsForCustomerAsync({ orderNumber, customer = null, storeId = 1 }) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  if (customer && order.customerId && Number(order.customerId) !== Number(customer.id)) {
    return { ok: false, forbidden: true, message: 'this order belongs to another customer' };
  }
  const rows = await refundRepo().getAllAsync((r) => r.orderNumber === orderNumber);
  const method = order.paymentMethodSystemName;
  const expectedDays = await expectedDaysAsync(method, storeId);
  const out = [];
  for (const refund of rows) {
    const lines = await repository('RefundLine').getAllAsync((l) => Number(l.refundId) === Number(refund.id));
    out.push({
      refundId: refund.id,
      amount: refund.amount,
      currency: refund.currency,
      status: refund.status,
      reason: refund.reason,
      requestedOnUtc: refund.createdOnUtc,
      completedOnUtc: refund.completedOnUtc ?? null,
      expectedCompletionDays: refund.expectedCompletionDays ?? expectedDays,
      expectedCompletionNotStated: (refund.expectedCompletionDays ?? expectedDays) === null,
      lines: lines.map((l) => ({ component: l.component, amount: l.amount, orderItemId: l.orderItemId })),
      messageKey: 'Pay.RefundStatus',
      message: resource('Pay.RefundStatus', { order: orderNumber, status: refund.status }),
    });
  }
  return {
    ok: true,
    orderNumber,
    method,
    refunds: out.reverse(),
    expectedCompletionDays: expectedDays,
    expectedKey: `pay.refund.expecteddays.${String(method ?? '').toLowerCase()}`,
  };
}

/* =============================== BR-PAY-082: the native buttons, intercepted =========== */

/** The Admin OrderController actions PAY intercepts, with what each one needs. */
export const NATIVE_PAYMENT_ACTIONS = {
  MarkOrderAsPaid: { permission: 'Payments.Core.Transactions.CreateEditDelete', routesTo: 'the PAY mark-paid flow' },
  CaptureOrder: { permission: 'Payments.Core.Transactions.CreateEditDelete', routesTo: 'the PAY capture flow' },
  VoidOrder: { permission: 'Payments.Core.Transactions.CreateEditDelete', routesTo: 'the PAY void flow' },
  VoidOrderOffline: { permission: 'Payments.Core.Transactions.CreateEditDelete', routesTo: 'the PAY void flow' },
  RefundOrder: { permission: 'Payments.Core.Refunds.Request', routesTo: 'the PAY refund flow, with threshold and approval' },
  RefundOrderOffline: { permission: 'Payments.Core.Refunds.Request', routesTo: 'the PAY refund flow, with threshold and approval' },
  'PartiallyRefundOrderPopup [POST]': { permission: 'Payments.Core.Refunds.Request', routesTo: 'the PAY refund flow, with threshold and approval' },
};

/**
 * The action filter PAY registers for each native payment button. A vendor is refused outright;
 * a user without the PAY permission is refused; a reason is required; the action is audited and
 * a refund is routed into the PAY flow instead of the native one (BR-PAY-082).
 */
export async function nativeActionFilterAsync({
  action, customer = null, reason = null, orderNumber = null, amount = null, storeId = 1,
}) {
  const rule = NATIVE_PAYMENT_ACTIONS[action];
  if (!rule) return { ok: true, intercepted: false };
  const { authorizeAsync } = await import('../../../core/permissions.js');

  if ((customer?.roles ?? []).includes('Vendors')) {
    return {
      ok: false,
      intercepted: true,
      vendorBlocked: true,
      message: 'native admin payment actions are not open to sellers',
      rule: 'BR-PAY-082',
    };
  }
  if (!reason || String(reason).trim().length < 3) {
    return {
      ok: false,
      intercepted: true,
      reasonRequired: true,
      message: 'a reason is needed for a manual payment action',
      rule: 'BR-PAY-082',
    };
  }
  if (!await authorizeAsync(rule.permission, customer)) {
    await auditAsync({
      event: 'AUD-PAY-002',
      area: 'PAY',
      feature: 'PRD-PAY-016',
      entity: 'Order',
      entityId: orderNumber,
      actor: customer?.email ?? 'admin',
      storeId,
      outcome: 'rejected',
      after: { action, permission: rule.permission },
      note: 'a native payment action was refused: the user does not hold the PAY permission',
    });
    return {
      ok: false,
      intercepted: true,
      permission: rule.permission,
      message: `Access denied: ${rule.permission} is required.`,
      rule: 'BR-PAY-082',
    };
  }

  await auditAsync({
    event: 'AUD-PAY-002',
    area: 'PAY',
    feature: 'PRD-PAY-016',
    entity: 'Order',
    entityId: orderNumber,
    actor: customer?.email ?? 'admin',
    storeId,
    after: { action, routedTo: rule.routesTo, amount },
    note: reason,
  });

  if (['RefundOrder', 'RefundOrderOffline', 'PartiallyRefundOrderPopup [POST]'].includes(action)) {
    const requested = await requestRefundAsync({
      orderNumber,
      amount: amount ?? null,
      reason,
      sourceType: 'Manual',
      caller: 'PAY',
      requestedBy: customer?.email ?? 'finance',
      storeId,
    });
    return {
      ok: requested.ok === true,
      intercepted: true,
      nativeActionRan: false,
      routedTo: rule.routesTo,
      refund: requested,
      rule: 'BR-PAY-082',
    };
  }
  return {
    ok: true,
    intercepted: true,
    nativeActionRan: false,
    routedTo: rule.routesTo,
    permission: rule.permission,
    rule: 'BR-PAY-082',
  };
}
