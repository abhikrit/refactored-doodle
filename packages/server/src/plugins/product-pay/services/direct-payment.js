// PAY-035 direct payment to the seller: the buyer pays into the seller's own account - their own
// mobile-money till, card merchant account or bank account - instead of paying the client first.
//
// Held by PO-REC-v8 and PAY-DIRECT / LIC-01: the prototype builds the PRD's Proposed shape and
// labels it. Three things follow from BR-PAY-150 and they are the whole point of the feature:
// the platform holds none of this money, so it creates no split, no escrow and no payout
// (commission is invoiced by SEL-025); refunds are the seller's to make and the platform only
// records them; and because the adapter has to find the seller's credentials from the order, only
// a single-seller order can use it (CHK-004 splits a cart into single-seller orders anyway).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { providers } from '../../../core/providers.js';
import { refundOfflineAsync } from '../../product-chk/services/order-processing.js';
import { saveCredentialAsync, credentialAsync } from './connector.js';
import { attemptsForOrderAsync, TX } from './transactions.js';

const accountRepo = () => repository('SellerPaymentAccount');

export const DIRECT_SYSTEM_NAME = 'Payments.SellerDirect';

export const DIRECT_HOLD = {
  decisions: ['PO-REC-v8', 'PAY-DIRECT / LIC-01'],
  label: 'Prototype default - decisions PO-REC-v8, PAY-DIRECT / LIC-01 pending',
};

const money = (value) => Number(Number(value ?? 0).toFixed(2));

/**
 * Whether the client runs this model at all, and for which sellers. Neither client source states
 * it, so the key has no default: unset means the normal client-collected flow everywhere.
 */
export async function directPaymentSettingAsync(storeId = 1) {
  const enabled = await getSettingAsync('pay.directpayment.enabled', storeId, null);
  return {
    enabled: enabled === true,
    stated: enabled !== null && enabled !== undefined,
    key: 'pay.directpayment.enabled',
    notStatedInSource: enabled === null || enabled === undefined,
    hold: DIRECT_HOLD,
  };
}

/**
 * AC-PAY-035-01-01: the seller connects their own account through the connection kit. The account
 * identifier is kept on the record; the credential itself goes into the encrypted per-instance
 * store and is never exported in a configuration pack (BR-PAY-110).
 */
export async function connectSellerAccountAsync({
  vendorId, adapterId, accountIdentifier, credential = null, isActive = true,
  actor = 'seller', storeId = 1,
}) {
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  if (!vendor) return { ok: false, message: 'no such seller' };
  if (!adapterId || !accountIdentifier) {
    return { ok: false, message: 'a payment account needs the rail and the account it pays into' };
  }
  const existing = await accountRepo().getOneAsync((a) => Number(a.vendorId) === Number(vendorId)
    && a.adapterId === adapterId);
  const credentialKeyName = `vendor-${vendorId}-secret`;
  let stored = existing?.credentialsRef ?? null;
  if (credential) {
    const saved = await saveCredentialAsync({
      systemName: DIRECT_SYSTEM_NAME, key: credentialKeyName, value: credential, storeId, actor,
    });
    if (saved.ok !== true) return { ok: false, message: saved.message };
    stored = saved.key;
  }
  const row = existing
    ? await accountRepo().updateAsync({
      ...existing, accountIdentifier, isActive, credentialsRef: stored,
    })
    : await accountRepo().insertAsync({
      vendorId: Number(vendorId),
      vendorName: vendor.name,
      adapterId,
      accountIdentifier,
      credentialsRef: stored,
      isActive,
      storeId: Number(storeId),
      createdOnUtc: new Date().toISOString(),
    });
  await auditAsync({
    event: 'AUD-PAY-003',
    area: 'PAY',
    feature: 'PRD-PAY-035',
    entity: 'SellerPaymentAccount',
    entityId: row.id,
    actor,
    storeId,
    before: existing ? { accountIdentifier: existing.accountIdentifier, isActive: existing.isActive } : null,
    after: { adapterId, accountIdentifier, isActive, credential: credential ? '[redacted]' : null },
  });
  return {
    ok: true,
    account: { ...row, credentialsRef: row.credentialsRef ? '[set]' : null },
    credentialStored: credential ? 'encrypted per client instance' : null,
    exportedInPacks: false,
    rule: 'BR-PAY-110',
    hold: DIRECT_HOLD,
  };
}

export async function sellerAccountsAsync({ vendorId = null, storeId = null } = {}) {
  const rows = await accountRepo().getAllAsync(() => true);
  return rows
    .filter((r) => (vendorId === null || Number(r.vendorId) === Number(vendorId)))
    .filter((r) => (storeId === null || Number(r.storeId) === Number(storeId)))
    .map((r) => ({ ...r, credentialsRef: r.credentialsRef ? '[set]' : null }));
}

/** The account the adapter pays into for this order: resolved from the order's single vendor. */
export async function resolveAccountForOrderAsync({ order, storeId = 1 }) {
  const vendorId = order?.vendorId ?? null;
  if (vendorId === null) {
    return { ok: false, message: 'the order has no single seller, so no account can be resolved' };
  }
  const account = await accountRepo().getOneAsync(
    (a) => Number(a.vendorId) === Number(vendorId) && a.isActive === true,
  );
  if (!account) return { ok: false, message: 'this seller has no connected payment account' };
  const credential = account.credentialsRef
    ? await credentialAsync({ systemName: DIRECT_SYSTEM_NAME, key: `vendor-${vendorId}-secret`, storeId })
    : null;
  return {
    ok: true,
    account,
    resolvedBy: 'the single vendor of the order (ProcessPaymentRequest carries no vendor)',
    hasCredential: credential !== null,
  };
}

/**
 * AC-PAY-035-01-03 and AC-PAY-035-02-01: direct payment is listed only where the client runs the
 * model, the single seller of the cart has a connected account, and the cart has one seller.
 */
export async function directAvailabilityAsync({
  systemName, cart = [], customer = null, storeId = 1,
}) {
  if (systemName !== DIRECT_SYSTEM_NAME) return { available: true };
  const setting = await directPaymentSettingAsync(storeId);
  if (!setting.enabled) {
    return {
      available: false,
      reason: 'direct-payment-off',
      explanation: 'This shop collects payments itself.',
      citation: setting.notStatedInSource
        ? 'AC-PAY-035-02-01 (pay.directpayment.enabled is not set; Not stated in source)'
        : 'AC-PAY-035-02-01',
    };
  }
  const vendorIds = [...new Set(cart.map((line) => line.vendorId ?? line.product?.vendorId).filter(Boolean))];
  if (vendorIds.length > 1) {
    return {
      available: false,
      reason: 'several-sellers',
      explanation: 'Paying the seller directly works only when everything in the basket comes from one seller.',
      citation: 'AC-PAY-035-01-03 (orders with more than one vendor cannot use it)',
    };
  }
  if (vendorIds.length === 1) {
    const account = await accountRepo().getOneAsync(
      (a) => Number(a.vendorId) === Number(vendorIds[0]) && a.isActive === true,
    );
    if (!account) {
      return {
        available: false,
        reason: 'seller-has-no-account',
        explanation: 'This seller has not connected a payment account yet.',
        citation: 'AC-PAY-035-01-01 (the adapter resolves credentials from SellerPaymentAccount)',
      };
    }
  }
  return { available: true };
}

/** Whether this order was paid straight to the seller (read by PAY-010 and SEL-017). */
export async function directPaymentOrderAsync(order) {
  if (!order) return { direct: false };
  if (order.paymentMethodSystemName === DIRECT_SYSTEM_NAME) {
    return { direct: true, method: DIRECT_SYSTEM_NAME, rule: 'BR-PAY-150' };
  }
  const attempts = await attemptsForOrderAsync(order);
  const direct = attempts.find((t) => t.methodSystemName === DIRECT_SYSTEM_NAME);
  return direct
    ? { direct: true, method: DIRECT_SYSTEM_NAME, transactionId: direct.id, rule: 'BR-PAY-150' }
    : { direct: false };
}

/**
 * AC-PAY-035-01-02: post-payment processing on a direct-payment order creates no split, no escrow
 * and no payout; commission is left to SEL-025 (BR-PAY-150).
 */
export async function postPaymentPlanAsync({ orderNumber = null, orderId = null }) {
  const order = orderId
    ? await repository('Order').getByIdAsync(Number(orderId))
    : await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const direct = await directPaymentOrderAsync(order);
  const splits = await repository('PaymentSplit').getAllAsync((s) => Number(s.orderId) === Number(order.id));
  const escrow = await repository('EscrowAgreement').getOneAsync((a) => Number(a.orderId) === Number(order.id));
  return {
    ok: true,
    orderNumber: order.orderNumber,
    directPayment: direct.direct,
    split: splits.length ? 'created' : 'none',
    escrow: escrow ? 'open' : 'none',
    payout: 'none',
    commissionThrough: direct.direct ? 'PRD-SEL-025 commission invoicing to sellers' : null,
    rule: direct.direct ? 'BR-PAY-150' : null,
    hold: direct.direct ? DIRECT_HOLD : null,
  };
}

/**
 * AC-PAY-035-03-01: the seller refunds through the PAY seller endpoint. The endpoint checks the
 * order belongs to that vendor, and the platform records the refund offline through
 * IOrderProcessingService - it never moves the money, because it never had it.
 */
export async function recordSellerRefundAsync({
  orderNumber, amount = null, reference = null, reason = null, vendorId = null,
  actor = 'seller', storeId = 1,
}) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  if (vendorId === null || Number(order.vendorId) !== Number(vendorId)) {
    return { ok: false, message: 'this order belongs to another seller', refused: true };
  }
  const direct = await directPaymentOrderAsync(order);
  if (!direct.direct) {
    return {
      ok: false,
      message: 'this order was collected by the shop, so a refund goes through the refund queue (PAY-016)',
      refused: true,
    };
  }
  const full = amount === null || money(amount) >= money(order.total);
  // the host decides between the full and the partial native method from the amount (BR-PAY-010)
  const native = await refundOfflineAsync({
    orderId: order.id,
    amount: full ? null : money(amount),
    actor,
    storeId,
    feature: 'PRD-PAY-035',
    note: full
      ? `the seller refunded the buyer directly (reference ${reference ?? 'not given'})`
      : `the seller refunded part of the order directly (reference ${reference ?? 'not given'})`,
  });
  if (native.ok !== true) return { ok: false, message: native.message, guard: native.guard ?? null };

  const row = await repository('SellerRefund').insertAsync({
    orderId: order.id,
    orderNumber: order.orderNumber,
    vendorId: Number(vendorId),
    amount: full ? money(order.total) : money(amount),
    reference,
    reason,
    recordedBy: actor,
    contestedOnUtc: null,
    caseId: null,
    storeId: Number(storeId),
    createdOnUtc: new Date().toISOString(),
  });
  await auditAsync({
    event: 'AUD-PAY-008',
    area: 'PAY',
    feature: 'PRD-PAY-035',
    entity: 'SellerRefund',
    entityId: row.id,
    actor,
    storeId,
    reason,
    after: { amount: row.amount, reference, recordedThrough: 'IOrderProcessingService (offline)' },
  });
  const after = await repository('Order').getByIdAsync(Number(order.id));
  return {
    ok: true,
    refund: row,
    recordedThrough: native.through,
    orderPaymentStatus: after.paymentStatus,
    moneyMovedByThePlatform: false,
    hold: DIRECT_HOLD,
  };
}

/**
 * AC-PAY-035-03-01, second half: if the buyer contests it, PAY opens a dispute case through RET
 * OpenCase (IC-RET-01, type PaymentDispute, source PAY-035 and the refund reference).
 */
export async function contestSellerRefundAsync({
  orderNumber, sellerRefundId = null, statement = null, raisedBy = 'buyer', storeId = 1,
}) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const refund = sellerRefundId
    ? await repository('SellerRefund').getByIdAsync(Number(sellerRefundId))
    : await repository('SellerRefund').getOneAsync((r) => Number(r.orderId) === Number(order.id));
  if (!refund) return { ok: false, message: 'no refund of this order was recorded by the seller' };

  let openedCase = null;
  for (const opener of providers('IC-RET-01')) {
    if (typeof opener.fn !== 'function') continue;
    const answer = await opener.fn({
      operation: 'OpenCase',
      type: 'PaymentDispute',
      sourceModule: 'PAY-035',
      sourceReference: refund.reference ?? `seller refund ${refund.id}`,
      orderId: order.id,
      orderNumber: order.orderNumber,
      raisedBy,
      statement,
      storeId,
    });
    if (answer?.case) { openedCase = answer.case; break; }
  }
  if (!openedCase) {
    await repository('Log').insertAsync({
      level: 'Warning',
      shortMessage: 'No case service answered a contested seller refund',
      fullMessage: `the buyer contested the seller refund on ${order.orderNumber}; RET-007 owns dispute cases and is not installed`,
      feature: 'PRD-PAY-035',
      createdOnUtc: new Date().toISOString(),
    });
  }
  const saved = await repository('SellerRefund').updateAsync({
    ...refund,
    contestedOnUtc: new Date().toISOString(),
    contestStatement: statement,
    caseId: openedCase?.id ?? null,
  });
  return {
    ok: true,
    refund: saved,
    caseOpened: openedCase !== null,
    case: openedCase,
    caseType: 'PaymentDispute',
    sourceModule: 'PAY-035',
    sourceReference: refund.reference ?? `seller refund ${refund.id}`,
    through: 'IC-RET-01 OpenCase (RET-007 owns the case)',
  };
}

/** The seller portal view: the account, the orders paid into it and the refunds recorded. */
export async function directPaymentViewAsync({ vendorId = null, storeId = 1 }) {
  const setting = await directPaymentSettingAsync(storeId);
  const accounts = await sellerAccountsAsync({ vendorId, storeId: null });
  const refunds = (await repository('SellerRefund').getAllAsync(() => true))
    .filter((r) => (vendorId === null || Number(r.vendorId) === Number(vendorId)));
  const attempts = (await repository('PaymentTransaction')
    .getAllAsync((t) => t.methodSystemName === DIRECT_SYSTEM_NAME));
  const orders = [];
  for (const attempt of attempts) {
    const order = attempt.orderId ? await repository('Order').getByIdAsync(Number(attempt.orderId)) : null;
    if (!order) continue;
    if (vendorId !== null && Number(order.vendorId) !== Number(vendorId)) continue;
    orders.push({
      orderNumber: order.orderNumber,
      amount: attempt.amount,
      currency: attempt.currency,
      status: attempt.status,
      paymentStatus: order.paymentStatus,
      providerRef: attempt.providerRef,
    });
  }
  return {
    ok: true,
    setting,
    accounts,
    orders,
    refunds,
    noSplitNoEscrowNoPayout: true,
    commissionThrough: 'PRD-SEL-025 commission invoicing to sellers',
    rule: 'BR-PAY-150',
    hold: DIRECT_HOLD,
  };
}

export const directTransactionStates = () => ({ successful: TX.Successful, pending: TX.Pending });
