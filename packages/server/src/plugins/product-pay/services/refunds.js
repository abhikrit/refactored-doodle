// The Refund record and its state model SM-PAY-02, as the rails of this wave need it.
//
// PAY-016 owns refunds end to end (approval thresholds, the native button interception,
// BR-PAY-081 limits); it is built in its own batch. What lives here is the lifecycle every rail
// already needs: Initiated -> Processing -> Completed | Failed, with the native order refund
// recorded only on Completed (BR-PAY-083), and never for a transaction in SuccessfulAfterCancel,
// where the refund is provider-side only and the order stays Cancelled.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { refundOfflineAsync } from '../../product-chk/services/order-processing.js';
import { providerCallAsync } from './connector.js';
import { TX, transitionAsync } from './transactions.js';

const refundRepo = () => repository('Refund');

/** SM-PAY-02. */
export const REFUND_STATE = {
  Initiated: 'Initiated',
  Processing: 'Processing',
  Completed: 'Completed',
  Failed: 'Failed',
};

export const SM_PAY_02 = [
  { from: null, trigger: 'refund requested', to: REFUND_STATE.Initiated, guard: 'BR-PAY-081; approval if above threshold' },
  { from: REFUND_STATE.Initiated, trigger: 'sent to provider', to: REFUND_STATE.Processing },
  { from: REFUND_STATE.Processing, trigger: 'provider confirms', to: REFUND_STATE.Completed, action: 'native refund recorded (except SuccessfulAfterCancel: PAY record and OrderNote only)' },
  { from: REFUND_STATE.Processing, trigger: 'provider rejects', to: REFUND_STATE.Failed, action: 'finance alerted' },
];

const allowed = (from, to) => SM_PAY_02.some((t) => t.from === (from ?? null) && t.to === to);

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
  requestedBy = 'finance', storeId = 1, orderNumber = null,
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
  if (refund.providerSideOnly === true || transaction?.status === TX.SuccessfulAfterCancel) {
    orderNote = await repository('OrderNote').insertAsync({
      orderId: refund.orderId,
      note: `A refund of ${refund.amount} was made by the provider after the order was cancelled (reference ${saved.providerReference ?? 'not given'}).`,
      displayToCustomer: true,
      createdOnUtc: new Date().toISOString(),
    });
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
  return {
    ok: true,
    refund: saved,
    state: REFUND_STATE.Completed,
    nativeRefundRecorded: Boolean(nativeRefund?.ok),
    nativeMethod: nativeRefund?.through ?? null,
    orderNoteOnly: Boolean(orderNote),
    messageKey: orderNote ? 'Pay.RefundAfterCancel' : null,
    message: orderNote ? resource('Pay.RefundAfterCancel') : null,
    customerTemplate: orderNote ? 'Pay.RefundAfterCancel.CustomerNotification' : 'OrderRefunded',
    rule: 'BR-PAY-083',
  };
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
  return {
    ok: true, refund: saved, state: REFUND_STATE.Failed, financeAlerted: true,
  };
}

export async function refundsAsync({ orderNumber = null } = {}) {
  const rows = await refundRepo().getAllAsync();
  return rows
    .filter((r) => (orderNumber ? r.orderNumber === orderNumber : true))
    .slice()
    .reverse();
}
