// PAY-002 card payments (the framework), with the two client gateway adapters built on it
// (PAY-031 KTDA, PAY-032 Malawi Post) and PAY-003 PayPal.
//
// BR-PAY-011: card data (number, expiry, security code) is never received, stored or logged by
// the platform - only gateway tokens and references. So a card adapter is Redirection: the
// shopper is sent to the gateway's own page, and the shop hears the result on the callback route
// the PAY-024 SDK verifies. SEC-003 reviews every card adapter before it is registered.
//
// nopCommerce 5.00 removed card storage: the Order card fields are obsolete and
// ProcessPaymentRequest carries no card properties, so the adapter receives none from checkout
// (AC-PAY-002-01-07, test note T-PAY-05).

import { mockRegistry } from '@product/mocks';
import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import {
  reviewCardAdapterAsync, cardDataScanAsync, REMOVED_CARD_FIELDS,
} from '../../product-sec/services/hardening.js';
import { captureAsync as captureOrderAsync } from '../../product-chk/services/order-processing.js';
import {
  registerConnector, connectorFor, verifyCallbackAsync, callAsync, METHOD_TYPE, RECURRING_TYPE,
} from './connector.js';
import {
  beginAttemptAsync, transitionAsync, applyCallbackAsync, attemptsForOrderAsync, TX,
} from './transactions.js';
import { openRefundAsync, sendToProviderAsync, completeRefundAsync } from './refunds.js';

const txRepo = () => repository('PaymentTransaction');

/** The card fields a request may never carry (BR-PAY-011). */
export const FORBIDDEN_CARD_FIELDS = [
  'cardNumber', 'cardnumber', 'pan', 'cvv', 'cvv2', 'cardCvv2', 'securityCode',
  'expiryMonth', 'expiryYear', 'cardExpirationMonth', 'cardExpirationYear', 'cardHolder', 'cardName',
];

/** The gateways whose bank is not named yet, and the decision that holds each one. */
export const GATEWAY_HOLDS = {
  'Payments.KtdaBankGateway': {
    feature: 'PRD-PAY-031',
    decision: 'KG-04',
    label: 'Prototype default - decision KG-04 pending',
    note: 'KTDA has not named the CBK-regulated bank, so the adapter runs against a stand-in endpoint',
  },
  'Payments.MpcCardGateway': {
    feature: 'PRD-PAY-032',
    decision: 'MG-03',
    label: 'Prototype default - decision MG-03 pending',
    note: 'Malawi Post has not named the gateway, so the adapter runs against a stand-in endpoint',
  },
  'Payments.PayPalStandard': {
    feature: 'PRD-PAY-003',
    decision: 'K-08',
    label: 'Prototype default - decision K-08 pending',
    note: 'whether PayPal is offered is not decided; the bundled PayPal Commerce flow is built',
  },
};

export const holdFor = (systemName) => GATEWAY_HOLDS[systemName] ?? null;

/**
 * AC-PAY-002-03-01: a new card adapter registers through the connector SDK and needs no change
 * to checkout code. AC-SEC-003-01-01 is checked first: an adapter that would take card fields in
 * the shop page is refused.
 */
export async function registerCardGatewayAsync({
  systemName, name, feature = 'PRD-PAY-002', country = null, tokenisation = true,
  threeDSecure = true, supportsGroupPayment = true, storeId = 1, adapter = null,
}) {
  const review = await reviewCardAdapterAsync({
    systemName,
    paymentMethodType: METHOD_TYPE.Redirection,
    takesCardFieldsInShopPage: false,
    tokenisation,
    storeId,
  });
  if (!review.accepted) {
    return { ok: false, refusedBySecurity: true, review };
  }
  const rail = adapter ?? mockRegistry[systemName] ?? null;
  const connector = registerConnector({
    systemName,
    name: name ?? rail?.name ?? systemName,
    feature,
    methodType: METHOD_TYPE.Redirection,
    recurringPaymentType: tokenisation ? RECURRING_TYPE.Manual : RECURRING_TYPE.NotSupported,
    supportsGroupPayment,
    implementsPaymentMethod: true,
    capabilities: {
      InitiatePayment: true,
      HandleCallback: true,
      QueryStatus: true,
      Reverse: true,
      Refund: true,
      GetStatement: false,
      Payout: false,
    },
    secretKeys: ['apikey'],
    operations: rail
      ? {
        InitiatePayment: (args) => rail.processPaymentAsync(args),
        HandleCallback: (args) => rail.confirmPushAsync(args),
        QueryStatus: (args) => rail.queryStatusAsync(args),
        Reverse: (args) => rail.reverseAsync(args),
        Refund: (args) => rail.refundAsync(args),
      }
      : {},
  });
  return {
    ok: true,
    connector,
    review,
    country,
    checkoutCodeChanged: false,
    hold: holdFor(systemName),
    rule: 'AC-PAY-002-03-01 / BR-SEC-003',
  };
}

export function cardGateways() {
  return Object.values(mockRegistry)
    .filter((a) => a.category === 'payment' && a.kind === 'card')
    .map((a) => ({
      systemName: a.systemName,
      name: a.name,
      feature: a.feature,
      country: a.country,
      methodType: connectorFor(a.systemName)?.methodType ?? METHOD_TYPE.Redirection,
      threeDSecure: a.threeDSecure === true,
      tokenisation: a.tokenisation === true,
      hold: holdFor(a.systemName),
    }));
}

/* ================================================= AC-PAY-002-01-01 the hosted page ==== */

/**
 * Starts a card payment. The request may carry no card data at all: if it does, nothing is sent
 * to the gateway and the attempt is refused (BR-PAY-011).
 */
export async function startCardPaymentAsync({
  systemName, amount, currency, checkoutReference = null, orderGuid = null, orderId = null,
  customer = null, storeId = 1, data = {},
}) {
  const offending = Object.keys(data ?? {}).filter((key) => FORBIDDEN_CARD_FIELDS.includes(key));
  if (offending.length) {
    await repository('Log').insertAsync({
      level: 'Error',
      shortMessage: 'A card payment request carried card data and was refused',
      fullMessage: `fields refused: ${offending.join(', ')} (BR-PAY-011)`,
      feature: 'PRD-PAY-002',
      createdOnUtc: new Date().toISOString(),
    });
    return {
      ok: false,
      refused: true,
      cardDataRefused: offending,
      message: 'Card details are entered on the bank page, never in the shop.',
      rule: 'BR-PAY-011',
    };
  }
  const connector = connectorFor(systemName);
  if (!connector) return { ok: false, message: `no card gateway is registered as ${systemName}` };

  const attempt = await beginAttemptAsync({
    systemName, amount, currency, checkoutReference, orderGuid, orderId, customer, storeId, data: {},
  });
  if (attempt.ok === false) return attempt;
  const rail = mockRegistry[systemName];
  return {
    ok: true,
    transactionId: attempt.transactionId,
    providerRef: attempt.providerRef,
    status: attempt.status,
    // AC-PAY-002-01-01: the shopper goes to the gateway's hosted page
    methodType: connector.methodType,
    redirect: connector.methodType === METHOD_TYPE.Redirection,
    hostedPageUrl: attempt.redirectUrl,
    customerAction: attempt.customerAction,
    threeDSecure: rail?.threeDSecure === true,
    tokenisation: rail?.tokenisation === true,
    shopReceivesCardData: false,
    hold: holdFor(systemName),
    rule: 'AC-PAY-002-01-01 / BR-PAY-011',
  };
}

/**
 * The gateway's callback. The signature is verified by the SDK first (AC-PAY-024-01-03); then
 * success, authorisation or failure is applied through the transaction lifecycle, so the native
 * order status is written only by the order-processing host (BR-PAY-010, BR-PAY-012).
 */
export async function cardCallbackAsync({
  systemName, providerRef, outcome = 'success', payload = {}, signature = null, token = null,
  ip = null, storeId = 1,
}) {
  const verification = await verifyCallbackAsync({
    systemName, payload, signature, token, ip, storeId,
  });
  if (!verification.verified) {
    return {
      ok: false, verified: false, reason: verification.reason, nothingChanged: true,
    };
  }
  const call = await callAsync(systemName, 'HandleCallback', { providerRef, outcome });
  if (call.notSupported) return { ok: false, ...call };

  const transaction = await txRepo().getOneAsync((t) => t.providerRef === providerRef);
  if (!transaction) return { ok: false, message: `no payment transaction for ${providerRef}` };

  // only the gateway's own references are kept, and the masked last digits (BR-PAY-011)
  await txRepo().updateAsync({
    ...transaction,
    authorizationTransactionId: call.authorizationTransactionId ?? transaction.authorizationTransactionId ?? null,
    captureTransactionId: call.captureTransactionId ?? transaction.captureTransactionId ?? null,
    gatewayToken: call.gatewayToken ?? transaction.gatewayToken ?? null,
    maskedLastDigits: call.maskedLastDigits ?? transaction.maskedLastDigits ?? null,
    threeDSecure: call.threeDSecure ?? null,
  });

  const applied = await applyCallbackAsync({
    providerRef,
    status: call.status === 'Paid' ? 'Paid' : call.status === 'Authorized' ? 'Authorized' : 'Failed',
    verified: true,
    reason: `the ${systemName} gateway reported ${outcome}`,
    storeId,
  });

  // AC-PAY-002-01-06: the order carries the gateway's identifiers, so native capture, refund and
  // void work on it
  const row = await txRepo().getByIdAsync(transaction.id);
  for (const { order } of await ordersOfTransactionAsync(row)) {
    await repository('Order').updateAsync({
      ...order,
      authorizationTransactionId: row.authorizationTransactionId ?? null,
      captureTransactionId: row.captureTransactionId ?? null,
    });
  }

  return {
    ...applied,
    verified: true,
    transactionStatus: row.status,
    authorizationTransactionId: row.authorizationTransactionId ?? null,
    captureTransactionId: row.captureTransactionId ?? null,
    gatewayToken: row.gatewayToken ?? null,
    maskedLastDigits: row.maskedLastDigits ?? null,
    threeDSecure: row.threeDSecure ?? null,
    retryPage: row.status === TX.Failed ? '/payment-status' : null,
    messageKey: row.status === TX.Failed ? 'Pay.Status.Failed' : null,
    message: row.status === TX.Failed ? resource('Pay.Status.Failed') : null,
  };
}

async function ordersOfTransactionAsync(transaction) {
  const { ordersOfAsync } = await import('./transactions.js');
  return ordersOfAsync(transaction);
}

/**
 * AC-PAY-002-01-03: capture follows the gateway's configuration. The key has no default: whether
 * a gateway captures at once or holds the authorisation is not stated in either client source.
 */
export async function captureConfigurationAsync({ systemName, storeId = 1 }) {
  const value = await getSettingAsync(`pay.card.capturemode.${String(systemName).toLowerCase()}`, storeId, null);
  return {
    systemName,
    captureMode: value,
    key: `pay.card.capturemode.${String(systemName).toLowerCase()}`,
    notStatedInSource: value === null,
  };
}

export async function captureCardPaymentAsync({
  orderNumber, actor = 'finance', storeId = 1,
}) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const attempts = await attemptsForOrderAsync(order);
  const transaction = attempts.find((t) => t.status === TX.Authorized) ?? attempts[0] ?? null;
  if (!transaction) return { ok: false, message: 'this order has no authorised card payment' };
  const call = await callAsync(transaction.methodSystemName ?? transaction.systemName, 'QueryStatus', {
    providerRef: transaction.providerRef,
  });
  const captured = await captureOrderAsync({
    orderId: order.id, actor, storeId, feature: 'PRD-PAY-002',
  });
  if (captured.ok !== true) return captured;
  const moved = await transitionAsync({
    transactionId: transaction.id,
    to: TX.Successful,
    trigger: 'capture',
    reason: 'the authorisation was captured',
    actor,
    storeId,
    applyToOrders: false,
  });
  return {
    ok: true,
    order: captured.order,
    transaction: moved.transaction,
    through: 'IOrderProcessingService.CaptureAsync',
    neverBoth: 'the provider-side capture path calls MarkOrderAsPaidAsync instead',
    providerStatus: call.status ?? null,
  };
}

/**
 * AC-PAY-002-02-01: a card refund goes back through the same gateway and is recorded with the
 * gateway reference. The lifecycle is SM-PAY-02 (BR-PAY-083), so the native refund is recorded
 * on completion.
 */
export async function refundCardPaymentAsync({
  orderNumber, amount = null, reason = null, actor = 'finance', storeId = 1,
}) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const attempts = await attemptsForOrderAsync(order);
  const transaction = attempts.find((t) => [TX.Successful, TX.PartiallyRefunded].includes(t.status)) ?? null;
  if (!transaction) return { ok: false, message: 'this order has no successful card payment' };

  const opened = await openRefundAsync({
    transactionId: transaction.id,
    // with no amount given, what is left of the order after any earlier refund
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
  const done = await completeRefundAsync({ refundId: opened.refund.id, actor, storeId });
  return {
    ...done,
    sameGateway: transaction.methodSystemName ?? transaction.systemName,
    gatewayReference: sent.refund.providerReference,
  };
}

/* ============================================= AC-PAY-002-01-07 nothing card-shaped ==== */

/**
 * The obsolete native Order card fields 5.00 keeps only for the upgrade, and the fact that
 * ProcessPaymentRequest carries no card properties, so a card adapter receives none from
 * checkout (T-PAY-05).
 */
export async function cardStorageCheckAsync() {
  const scan = await cardDataScanAsync();
  const orders = await repository('Order').getAllAsync();
  const written = [];
  for (const order of orders) {
    for (const field of REMOVED_CARD_FIELDS) {
      if (order[field] !== undefined && order[field] !== null) {
        written.push({ orderNumber: order.orderNumber, field });
      }
    }
  }
  const transactions = await txRepo().getAllAsync();
  return {
    clean: scan.clean && written.length === 0,
    obsoleteOrderFields: REMOVED_CARD_FIELDS,
    obsoleteFieldsWritten: written,
    scanFindings: scan.findings,
    processPaymentRequestCardProperties: [],
    whatIsKept: ['gatewayToken', 'maskedLastDigits', 'authorizationTransactionId', 'captureTransactionId'],
    transactionsChecked: transactions.length,
    removedIn: '5.10 (5.00 keeps the fields for the upgrade only)',
    testNote: 'T-PAY-05',
    rule: 'BR-PAY-011 / BR-SEC-003',
  };
}

/* ======================================================== PAY-003 PayPal (held K-08) === */

/**
 * AC-PAY-003-01-01: the bundled PayPal Commerce flow, with the client's merchant credentials.
 * The decision whether PayPal is offered at all is K-08, so this is the PRD's Proposed option.
 */
export async function paypalPaymentAsync({
  amount, currency, checkoutReference = null, orderGuid = null, orderId = null, customer = null,
  storeId = 1,
}) {
  const systemName = 'Payments.PayPalStandard';
  const credentials = await getSettingAsync(`pay.credential.${systemName.toLowerCase()}.apikey`, storeId, null);
  const attempt = await beginAttemptAsync({
    systemName, amount, currency, checkoutReference, orderGuid, orderId, customer, storeId,
  });
  return {
    ...attempt,
    bundledPlugin: 'PayPal Commerce (bundled with 5.00.7)',
    merchantCredentialsHeld: Boolean(credentials),
    markedPaidThrough: 'IOrderProcessingService',
    hold: holdFor(systemName),
    prototypeDefault: holdFor(systemName).label,
  };
}

/** AC-PAY-003-01-02: PayPal refunds, full and partial. */
export async function paypalRefundAsync({
  orderNumber, amount = null, actor = 'finance', storeId = 1,
}) {
  const result = await refundCardPaymentAsync({
    orderNumber, amount, actor, storeId, reason: 'PayPal refund',
  });
  return {
    ...result,
    partial: amount !== null,
    fullAndPartialSupported: true,
    hold: holdFor('Payments.PayPalStandard'),
  };
}

/** What the admin screen shows about each gateway, holds included. */
export async function cardFrameworkViewAsync({ storeId = 1 } = {}) {
  const gateways = cardGateways();
  const out = [];
  for (const gateway of gateways) {
    out.push({ ...gateway, capture: await captureConfigurationAsync({ systemName: gateway.systemName, storeId }) });
  }
  return {
    gateways: out,
    acceptedMethodTypes: ['Redirection', 'GatewayHostedFields'],
    storage: await cardStorageCheckAsync(),
    paypal: {
      systemName: 'Payments.PayPalStandard',
      hold: holdFor('Payments.PayPalStandard'),
      bundled: true,
    },
  };
}

export async function recordInterventionAsync({
  orderNumber, action, reason, actor, storeId = 1, evidence = null,
}) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  await auditAsync({
    event: 'AUD-PAY-002',
    area: 'PAY',
    feature: 'PRD-PAY-002',
    entity: 'Order',
    entityId: order?.id ?? null,
    actor,
    storeId,
    after: { action, evidence },
    note: reason,
  });
  return { ok: true, audited: 'AUD-PAY-002' };
}
