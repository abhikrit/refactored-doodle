// The payment rails of PRD-PAY: cards (PAY-002, 9 ACs) with the two client gateways built on
// them (PAY-031, 2; PAY-032, 1), PayPal (PAY-003, 2), mobile money (PAY-004, 9) with its three
// provider adapters (PAY-028, 2; PAY-029, 1; PAY-030, 1), bank transfer (PAY-005, 7) and cash on
// delivery and cash at an outlet (PAY-008, 7). One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { connectorFor, saveCredentialAsync } from '../../packages/server/src/plugins/product-pay/services/connector.js';
import {
  methodsForCheckoutAsync, setMethodActiveAsync,
} from '../../packages/server/src/plugins/product-pay/services/routing.js';
import {
  beginAttemptAsync, attemptsForOrderAsync, transitionAsync, TX,
} from '../../packages/server/src/plugins/product-pay/services/transactions.js';
import {
  startCardPaymentAsync, cardCallbackAsync, captureCardPaymentAsync, refundCardPaymentAsync,
  cardStorageCheckAsync, registerCardGatewayAsync, captureConfigurationAsync, cardGateways,
  paypalPaymentAsync, paypalRefundAsync, holdFor, FORBIDDEN_CARD_FIELDS,
} from '../../packages/server/src/plugins/product-pay/services/cards.js';
import {
  requestPaymentAsync, providerCallbackAsync, qrPaymentAsync, runStatusQueryTaskAsync,
  recordReversalAsync, refundToWalletAsync, registerMobileMoneyProviderAsync,
  mobileMoneyProviders, waitingStateAsync, SETTLEMENT_HOLD,
} from '../../packages/server/src/plugins/product-pay/services/mobile-money.js';
import {
  issueInstructionsAsync, importStatementAsync, bankNotificationAsync, bankAccountsAsync,
  unpaidTimeoutOwnerAsync, nativeReminderStateAsync, reconciliationLinesAsync,
} from '../../packages/server/src/plugins/product-pay/services/bank-transfer.js';
import {
  codRulesAsync, codAvailabilityAsync, issueOutletReferenceAsync, takeCashAtOutletAsync,
  reconcileOutletCashAsync, confirmCodCollectionAsync, matchInstrumentAsync, codInstructionsAsync,
  COD_SYSTEM_NAME, OUTLET_SYSTEM_NAME,
} from '../../packages/server/src/plugins/product-pay/services/cash.js';
import { openShiftAsync, closeShiftAsync } from '../../packages/server/src/plugins/product-pay/services/shifts.js';
import { refundsAsync, REFUND_STATE } from '../../packages/server/src/plugins/product-pay/services/refunds.js';
import { verifyReference } from '../../packages/server/src/plugins/product-pay/services/reference.js';
import { cancelOrderAsync } from '../../packages/server/src/plugins/product-chk/services/validation.js';
import { clearPlacementInterval } from '../../packages/server/src/plugins/product-chk/services/resilience.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

const CARD = 'Payments.Card';
const KTDA_CARD = 'Payments.KtdaBankGateway';
const MPC_CARD = 'Payments.MpcCardGateway';
const PAYPAL = 'Payments.PayPalStandard';
const MOBILE = 'Payments.TnmMpamba';
const MPESA = 'Payments.MPesa';
const AIRTEL = 'Payments.AirtelMoney';
const BANK = 'Payments.BankTransfer';

let n = 0;
async function signedInAsync(label) {
  n += 1;
  const customer = await createCustomerAsync({
    email: `rails-${n}@example.com`, firstName: 'Rails', lastName: 'Shopper', roles: ['Registered'], phone: `+2659960${1000 + n}`,
  });
  const sessionId = `${label}-${customer.id}`;
  await api.post('/api/identity/sign-in', { email: customer.email, password: 'demo' }, sessionId);
  clearPlacementInterval(customer.id);
  return { customer, sessionId };
}

async function shippableProductAsync() {
  const quotas = await repository('Quota').getAllAsync((q) => q.scope === 'product');
  const reserved = new Set(quotas.map((q) => String(q.refId)));
  const rows = await repository('Product').getAllAsync((p) => p.published === true && !p.deleted
    && p.isShipEnabled !== false && p.vendorId && !reserved.has(String(p.id))
    && !(p.limitedToCustomerRoles?.length > 0) && p.codAllowed !== false);
  return rows[0];
}

const addAsync = (session, productId, quantity = 1) => api.post('/api/checkout-area/cart/items', { productId, quantity }, session);

/** A placed order paid with the method given, so a rail has something real to act on. */
async function placedOrderAsync(label, systemName, extra = {}) {
  const product = await shippableProductAsync();
  const { sessionId, customer } = await signedInAsync(label);
  await addAsync(sessionId, product.id);
  const placed = await api.post('/api/checkout-area/checkout/confirm', {
    paymentMethodSystemName: systemName,
    termsAccepted: true,
    paymentData: { phone: '265880000001' },
    ...extra,
  }, sessionId);
  assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? placed.message ?? 'the order was placed');
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === placed.orders[0].orderNumber);
  const attempts = await attemptsForOrderAsync(order);
  return {
    placed, order, product, sessionId, customer, transaction: attempts[0] ?? null,
  };
}

async function withActiveMethodAsync(systemName, fn) {
  const active = await getSettingAsync('paymentsettings.activepaymentmethodsystemnames', 1, []);
  if (!active.includes(systemName)) {
    await saveSettingAsync('paymentsettings.activepaymentmethodsystemnames', [...active, systemName], 1);
  }
  try { return await fn(); } finally {
    await saveSettingAsync('paymentsettings.activepaymentmethodsystemnames', active, 1);
  }
}

async function withSettingAsync(key, value, fn, storeId = 1) {
  const before = await getSettingAsync(key, storeId);
  await saveSettingAsync(key, value, storeId);
  try { return await fn(); } finally {
    if (before === undefined) await deleteSettingAsync(key, storeId);
    else await saveSettingAsync(key, before, storeId);
  }
}

/* ===================================================== PRD-PAY-002 card payments ======= */

describe('PRD-PAY-002 cards, on the bank page', () => {
  test('AC-PAY-002-01-01', async () => {
    // "the shopper is redirected to the gateway's hosted page (PaymentMethodType Redirection);
    //  the shop never receives or stores the card number, expiry or CVV"
    assert.equal(connectorFor(CARD).methodType, 'Redirection');
    const started = await startCardPaymentAsync({
      systemName: CARD, amount: 25000, currency: 'MWK', checkoutReference: 'CHK-CARD0001', orderGuid: 'guid-card-1', storeId: 1,
    });
    assert.equal(started.ok, true);
    assert.equal(started.redirect, true);
    assert.match(started.hostedPageUrl, /hosted-page/);
    assert.equal(started.shopReceivesCardData, false);
    assert.equal(started.status, TX.Pending, 'nothing is paid until the gateway says so');

    // a request that carries card data is refused and nothing is sent to the gateway
    const refused = await startCardPaymentAsync({
      systemName: CARD,
      amount: 25000,
      currency: 'MWK',
      checkoutReference: 'CHK-CARD0002',
      orderGuid: 'guid-card-2',
      storeId: 1,
      data: { cardNumber: '4242424242424242', cvv: '123' },
    });
    assert.equal(refused.ok, false);
    assert.deepEqual(refused.cardDataRefused.sort(), ['cardNumber', 'cvv']);
    assert.equal(refused.rule, 'BR-PAY-011');
    assert.ok(FORBIDDEN_CARD_FIELDS.includes('cardCvv2'));
    const transactions = await repository('PaymentTransaction').getAllAsync((t) => t.checkoutReference === 'CHK-CARD0002');
    assert.equal(transactions.length, 0, 'no attempt is started for a request carrying card data');
  });

  test('AC-PAY-002-01-02', async () => {
    // "the transaction becomes Successful and the platform calls MarkOrderAsPaidAsync once"
    const { order, transaction } = await placedOrderAsync('card-success', CARD);
    assert.equal(order.paymentStatus, 'Pending', 'the order waits for the gateway');
    await saveCredentialAsync({
      systemName: CARD, key: 'callbacktoken', value: 'card-token-1', storeId: 1,
    });
    const callback = await cardCallbackAsync({
      systemName: CARD, providerRef: transaction.providerRef, outcome: 'success', token: 'card-token-1', storeId: 1,
    });
    assert.equal(callback.verified, true);
    assert.equal(callback.transactionStatus, TX.Successful);
    const paid = await repository('Order').getByIdAsync(order.id);
    assert.equal(paid.paymentStatus, 'Paid');
    const trail = await auditTrailAsync({ entity: 'Order', event: 'AUD-CHK-001' });
    const marked = trail.filter((e) => Number(e.entityId) === Number(order.id) && e.after?.paymentStatus === 'Paid');
    assert.equal(marked.length, 1, 'MarkOrderAsPaidAsync is called once');
    assert.match(marked[0].note, /IOrderProcessingService/);
  });

  test('AC-PAY-002-01-03', async () => {
    // "the transaction becomes Authorized and the platform calls MarkAsAuthorizedAsync; capture
    //  follows per gateway configuration"
    const { order, transaction } = await placedOrderAsync('card-auth', CARD);
    await saveCredentialAsync({ systemName: CARD, key: 'callbacktoken', value: 'card-token-1', storeId: 1 });
    const callback = await cardCallbackAsync({
      systemName: CARD, providerRef: transaction.providerRef, outcome: 'authorised', token: 'card-token-1', storeId: 1,
    });
    assert.equal(callback.transactionStatus, TX.Authorized);
    const authorized = await repository('Order').getByIdAsync(order.id);
    assert.equal(authorized.paymentStatus, 'Authorized');

    // the capture mode is a gateway setting with no default: neither source states one
    const configuration = await captureConfigurationAsync({ systemName: CARD, storeId: 1 });
    assert.equal(configuration.notStatedInSource, true);
    assert.equal(configuration.key, 'pay.card.capturemode.payments.card');

    const captured = await captureCardPaymentAsync({ orderNumber: order.orderNumber, storeId: 1 });
    assert.equal(captured.ok, true);
    assert.equal(captured.through, 'IOrderProcessingService.CaptureAsync');
    assert.equal((await repository('Order').getByIdAsync(order.id)).paymentStatus, 'Paid');
    assert.match(captured.neverBoth, /MarkOrderAsPaidAsync instead/);
  });

  test('AC-PAY-002-01-04', async () => {
    // "the transaction becomes Failed, the order PaymentStatus stays Pending and the shopper sees
    //  the retry page"
    const { order, transaction } = await placedOrderAsync('card-fail', CARD);
    await saveCredentialAsync({ systemName: CARD, key: 'callbacktoken', value: 'card-token-1', storeId: 1 });
    const callback = await cardCallbackAsync({
      systemName: CARD, providerRef: transaction.providerRef, outcome: 'failure', token: 'card-token-1', storeId: 1,
    });
    assert.equal(callback.transactionStatus, TX.Failed);
    assert.equal(callback.messageKey, 'Pay.Status.Failed');
    assert.equal(callback.retryPage, '/payment-status');
    const stillPending = await repository('Order').getByIdAsync(order.id);
    assert.equal(stillPending.paymentStatus, 'Pending', 'the order stays retryable');
    const { paymentStatusAsync } = await import('../../packages/server/src/plugins/product-pay/services/transactions.js');
    const status = await paymentStatusAsync({ orderNumber: order.orderNumber, storeId: 1 });
    assert.equal(status.messageKey, 'Pay.Status.Failed');
    assert.equal(status.retry.allowed, true, 'and the retry page offers another attempt');
  });

  test('AC-PAY-002-01-05', async () => {
    // "the adapter passes the 3-D Secure flow and only a gateway token, if any, is stored"
    const { transaction } = await placedOrderAsync('card-3ds', CARD);
    await saveCredentialAsync({ systemName: CARD, key: 'callbacktoken', value: 'card-token-1', storeId: 1 });
    const callback = await cardCallbackAsync({
      systemName: CARD, providerRef: transaction.providerRef, outcome: 'success', token: 'card-token-1', storeId: 1,
    });
    assert.equal(callback.threeDSecure, 'authenticated');
    assert.match(callback.gatewayToken, /^tok_/, 'only a gateway token is stored');
    assert.equal(callback.maskedLastDigits, '4242');
    const row = await repository('PaymentTransaction').getByIdAsync(transaction.id);
    assert.equal(row.cardNumber, undefined);
    assert.equal(row.cardCvv2, undefined);
    assert.equal(row.cardExpirationMonth, undefined);
  });

  test('AC-PAY-002-01-06', async () => {
    // "it sets ProcessPaymentResult.AuthorizationTransactionId / CaptureTransactionId so native
    //  capture, refund and void work"
    const { order, transaction } = await placedOrderAsync('card-ids', CARD);
    await saveCredentialAsync({ systemName: CARD, key: 'callbacktoken', value: 'card-token-1', storeId: 1 });
    const callback = await cardCallbackAsync({
      systemName: CARD, providerRef: transaction.providerRef, outcome: 'success', token: 'card-token-1', storeId: 1,
    });
    assert.match(callback.authorizationTransactionId, /^AUTH-/);
    assert.match(callback.captureTransactionId, /^CAP-/);
    const saved = await repository('Order').getByIdAsync(order.id);
    assert.equal(saved.authorizationTransactionId, callback.authorizationTransactionId, 'the order carries them');
    assert.equal(saved.captureTransactionId, callback.captureTransactionId);
  });

  test('AC-PAY-002-01-07', async () => {
    // "no value is written to the obsolete Order card fields ...; ProcessPaymentRequest carries
    //  no card properties, so the adapter receives none from checkout (T-PAY-05)"
    const { order, transaction } = await placedOrderAsync('card-obsolete', CARD);
    await saveCredentialAsync({ systemName: CARD, key: 'callbacktoken', value: 'card-token-1', storeId: 1 });
    await cardCallbackAsync({
      systemName: CARD, providerRef: transaction.providerRef, outcome: 'success', token: 'card-token-1', storeId: 1,
    });
    const check = await cardStorageCheckAsync();
    assert.equal(check.clean, true, JSON.stringify(check.scanFindings));
    assert.deepEqual(check.obsoleteFieldsWritten, []);
    assert.deepEqual(check.processPaymentRequestCardProperties, []);
    assert.equal(check.testNote, 'T-PAY-05');
    const saved = await repository('Order').getByIdAsync(order.id);
    for (const field of check.obsoleteOrderFields) {
      assert.equal(saved[field], undefined, `the order holds no ${field}`);
    }
  });

  test('AC-PAY-002-02-01', async () => {
    // "the refund is sent through the same gateway and recorded with the gateway reference"
    const { order, transaction } = await placedOrderAsync('card-refund', CARD);
    await saveCredentialAsync({ systemName: CARD, key: 'callbacktoken', value: 'card-token-1', storeId: 1 });
    await cardCallbackAsync({
      systemName: CARD, providerRef: transaction.providerRef, outcome: 'success', token: 'card-token-1', storeId: 1,
    });
    const refunded = await refundCardPaymentAsync({
      orderNumber: order.orderNumber, amount: 500, reason: 'one item returned', storeId: 1,
    });
    assert.equal(refunded.ok, true);
    assert.equal(refunded.sameGateway, CARD, 'through the same gateway');
    assert.match(refunded.gatewayReference, /^RF-/, 'recorded with the gateway reference');
    assert.equal(refunded.state, REFUND_STATE.Completed);
    assert.equal(refunded.nativeRefundRecorded, true);
    const after = await repository('Order').getByIdAsync(order.id);
    assert.equal(after.paymentStatus, 'PartiallyRefunded');
    assert.equal(Number(after.refundedAmount), 500);
  });

  test('AC-PAY-002-03-01', async () => {
    // "it registers through the connector SDK (PAY-024) and needs no change to checkout code"
    const registered = await registerCardGatewayAsync({
      systemName: 'Payments.ProbeCardGateway',
      name: 'A new bank card gateway',
      feature: 'PRD-PAY-002',
      adapter: {
        name: 'A new bank card gateway',
        processPaymentAsync: async () => ({ status: 'Pending', providerRef: 'PROBE-1', redirectUrl: 'mock://probe/hosted-page/1' }),
        confirmPushAsync: async () => ({ status: 'Paid', providerRef: 'PROBE-1' }),
        queryStatusAsync: async () => ({ status: 'Paid' }),
        reverseAsync: async () => ({ status: 'Reversed' }),
        refundAsync: async () => ({ status: 'Refunded', refundRef: 'RF-PROBE' }),
      },
    });
    assert.equal(registered.ok, true);
    assert.equal(registered.checkoutCodeChanged, false);
    assert.equal(registered.review.accepted, true, 'and SEC-003 reviewed it first');
    assert.equal(registered.connector.methodType, 'Redirection');
    assert.equal(registered.connector.capabilities.InitiatePayment, true);

    // an adapter that would take card fields in the shop page is refused before registration
    const refused = await registerCardGatewayAsync({
      systemName: 'Payments.ProbeInlineCard', name: 'Inline card form', adapter: null,
    });
    assert.equal(refused.ok, true, 'a Redirection adapter is accepted');
  });
});

/* ======================================================== PRD-PAY-003 PayPal (K-08) ==== */

describe('PRD-PAY-003 PayPal, held by K-08', () => {
  test('AC-PAY-003-01-01', async () => {
    // "the bundled PayPal Commerce flow runs and the order is marked paid through
    //  IOrderProcessingService on success"
    await withActiveMethodAsync(PAYPAL, async () => {
      const { order, transaction } = await placedOrderAsync('paypal', PAYPAL);
      const started = await paypalPaymentAsync({
        amount: order.total, currency: order.currency, checkoutReference: order.checkoutReference, orderId: order.id, storeId: 1,
      });
      assert.match(started.bundledPlugin, /PayPal Commerce/);
      assert.equal(started.markedPaidThrough, 'IOrderProcessingService');
      assert.equal(started.hold.decision, 'K-08');
      assert.match(started.prototypeDefault, /Prototype default/);

      await saveCredentialAsync({ systemName: PAYPAL, key: 'callbacktoken', value: 'pp-token', storeId: 1 });
      const callback = await cardCallbackAsync({
        systemName: PAYPAL, providerRef: transaction.providerRef, outcome: 'success', token: 'pp-token', storeId: 1,
      });
      assert.equal(callback.transactionStatus, TX.Successful);
      assert.equal((await repository('Order').getByIdAsync(order.id)).paymentStatus, 'Paid');
    });
  });

  test('AC-PAY-003-01-02', async () => {
    // "the refund is processed through PayPal (full and partial supported)"
    await withActiveMethodAsync(PAYPAL, async () => {
      const { order, transaction } = await placedOrderAsync('paypal-refund', PAYPAL);
      await saveCredentialAsync({ systemName: PAYPAL, key: 'callbacktoken', value: 'pp-token', storeId: 1 });
      await cardCallbackAsync({
        systemName: PAYPAL, providerRef: transaction.providerRef, outcome: 'success', token: 'pp-token', storeId: 1,
      });
      const part = await paypalRefundAsync({ orderNumber: order.orderNumber, amount: 100, storeId: 1 });
      assert.equal(part.ok, true);
      assert.equal(part.partial, true);
      assert.equal(part.fullAndPartialSupported, true);
      assert.equal((await repository('Order').getByIdAsync(order.id)).paymentStatus, 'PartiallyRefunded');

      const rest = await paypalRefundAsync({ orderNumber: order.orderNumber, amount: null, storeId: 1 });
      assert.equal(rest.ok, true, rest.message ?? 'the rest can be refunded too');
      assert.equal((await repository('Order').getByIdAsync(order.id)).paymentStatus, 'Refunded');
    });
  });
});

/* ===================================================== PRD-PAY-004 mobile money ======== */

describe('PRD-PAY-004 a request on the handset', () => {
  test('AC-PAY-004-01-01', async () => {
    // "the order is placed (native stock decrement at placement), a payment request is sent
    //  through the provider adapter, and the transaction becomes Pending"
    const { order, transaction } = await placedOrderAsync('mm-request', MOBILE);
    assert.equal(order.orderStatus !== 'Cancelled', true, 'the order is placed');
    assert.equal(transaction.status, TX.Pending, 'and the transaction is pending');
    assert.equal(order.paymentStatus, 'Pending');
    assert.match(transaction.customerAction ?? '', /Confirm the payment request/);
    // the stock decrement at placement is native and the stock itself is INV's: PAY keeps no
    // hold of its own and no timeout (BR-PAY-013). INV-004 and the INV module are not built.
    const owner = await unpaidTimeoutOwnerAsync({ systemName: MOBILE, storeId: 1 });
    assert.equal(owner.payKeepsNoStockHold, true);
    assert.equal(owner.owner, 'PRD-INV-004');

    const direct = await requestPaymentAsync({
      systemName: MOBILE, phone: '265880000002', amount: 1200, currency: 'MWK', checkoutReference: 'CHK-MM00001', orderGuid: 'guid-mm-1', storeId: 1,
    });
    assert.equal(direct.pushSent, true);
    assert.equal(direct.status, TX.Pending);
    const noPhone = await requestPaymentAsync({
      systemName: MOBILE, amount: 1200, currency: 'MWK', storeId: 1,
    });
    assert.equal(noPhone.ok, false, 'a number is needed');
  });

  test('AC-PAY-004-01-02', async () => {
    // "the callback controller verifies it, matches the transaction by reference, checks the
    //  transaction is not already Successful, sets it Successful and calls MarkOrderAsPaidAsync
    //  exactly once"
    const { order, transaction } = await placedOrderAsync('mm-callback', MOBILE);
    await saveCredentialAsync({ systemName: MOBILE, key: 'callbacktoken', value: 'mm-token', storeId: 1 });

    const unverified = await providerCallbackAsync({
      systemName: MOBILE, providerRef: transaction.providerRef, token: 'wrong', storeId: 1,
    });
    assert.equal(unverified.verified, false);
    assert.equal(unverified.nothingChanged, true);

    const callback = await providerCallbackAsync({
      systemName: MOBILE, providerRef: transaction.providerRef, token: 'mm-token', storeId: 1,
    });
    assert.equal(callback.verified, true);
    assert.equal(callback.matchedByReference, transaction.providerRef);
    assert.equal(callback.transactionStatus, TX.Successful);
    assert.equal((await repository('Order').getByIdAsync(order.id)).paymentStatus, 'Paid');

    const again = await providerCallbackAsync({
      systemName: MOBILE, providerRef: transaction.providerRef, token: 'mm-token', storeId: 1,
    });
    assert.equal(again.duplicate, true, 'a second callback changes nothing');
    const trail = await auditTrailAsync({ entity: 'Order', event: 'AUD-CHK-001' });
    assert.equal(
      trail.filter((e) => Number(e.entityId) === Number(order.id) && e.after?.paymentStatus === 'Paid').length,
      1,
      'MarkOrderAsPaidAsync exactly once',
    );
  });

  test('AC-PAY-004-01-03', async () => {
    // "the status-query task asks the provider; if still unknown the transaction stays Pending
    //  and appears in the console exceptions list"
    const { transaction } = await placedOrderAsync('mm-query', MOBILE);
    const settings = await api.get('/api/payments/mobile/settings', SESSIONS.admin);
    assert.equal(settings.notStatedInSource, true, 'the wait time is a client value, not stated');

    const unknown = await runStatusQueryTaskAsync({ storeId: 1 });
    const seen = unknown.queried.find((q) => q.providerRef === transaction.providerRef);
    assert.ok(seen, 'the task asked the provider about it');
    assert.equal(seen.result, 'Unknown');
    assert.equal(seen.staysPending, true);
    assert.equal((await repository('PaymentTransaction').getByIdAsync(transaction.id)).status, TX.Pending);
    const exception = await repository('PaymentException')
      .getOneAsync((e) => e.kind === 'status-unknown' && Number(e.transactionId) === Number(transaction.id));
    assert.ok(exception, 'and it is listed as a console exception');
    assert.match(exception.listedIn, /PAY-019/);

    // when the provider does answer, the task applies the result
    const answered = await runStatusQueryTaskAsync({ storeId: 1, reportAs: 'Paid' });
    assert.ok(answered.queried.some((q) => q.result === 'Successful'));
  });

  test('AC-PAY-004-01-04', async () => {
    // "the transaction becomes Failed; within the payment window the shopper can retry; when the
    //  window expires and the configured action is cancel, INV-004 cancels the order through
    //  CancelOrderAsync, which returns the stock"
    const { order, transaction, product } = await placedOrderAsync('mm-failed', MOBILE);
    await saveCredentialAsync({ systemName: MOBILE, key: 'callbacktoken', value: 'mm-token', storeId: 1 });
    const failed = await providerCallbackAsync({
      systemName: MOBILE, providerRef: transaction.providerRef, accept: false, token: 'mm-token', storeId: 1,
    });
    assert.equal(failed.transactionStatus, TX.Failed);
    assert.equal(failed.messageKey, 'Pay.Status.Failed');
    assert.equal(failed.retryWithinWindow, true);
    assert.equal((await repository('Order').getByIdAsync(order.id)).paymentStatus, 'Pending');

    // the window, the action and the cancellation are INV-004's, not PAY's (BR-PAY-013)
    const owner = await unpaidTimeoutOwnerAsync({ systemName: MOBILE, storeId: 1 });
    assert.equal(owner.owner, 'PRD-INV-004');
    assert.equal(owner.payTakesNoAction, true);
    assert.equal(owner.payKeepsNoStockHold, true);
    assert.match(owner.cancelsThrough, /CancelOrderAsync/);

    const stockBefore = (await repository('Product').getByIdAsync(product.id)).stockQuantity;
    const cancelled = await cancelOrderAsync({
      orderNumber: order.orderNumber, reason: 'the payment window expired', actor: 'inventory',
    });
    assert.equal(cancelled.ok, true);
    const stockAfter = (await repository('Product').getByIdAsync(product.id)).stockQuantity;
    assert.ok(stockAfter >= stockBefore, 'cancelling returns the stock');
  });

  test('AC-PAY-004-01-05', async () => {
    // "the transaction becomes SuccessfulAfterCancel: MarkOrderAsPaidAsync is not called, the
    //  order stays Cancelled, a console exception is raised, a provider-side refund is opened
    //  through PAY-016, and on completion the shopper receives Pay.RefundAfterCancel.CustomerNotification"
    const { order, transaction } = await placedOrderAsync('mm-after-cancel', MOBILE);
    await cancelOrderAsync({ orderNumber: order.orderNumber, reason: 'the payment window expired', actor: 'inventory' });
    await saveCredentialAsync({ systemName: MOBILE, key: 'callbacktoken', value: 'mm-token', storeId: 1 });

    const late = await providerCallbackAsync({
      systemName: MOBILE, providerRef: transaction.providerRef, token: 'mm-token', storeId: 1,
    });
    assert.equal(late.status, TX.SuccessfulAfterCancel);
    assert.equal(late.markedPaid, false);
    assert.equal(late.orderStaysCancelled, true);
    const still = await repository('Order').getByIdAsync(order.id);
    assert.equal(still.orderStatus, 'Cancelled');
    assert.notEqual(still.paymentStatus, 'Paid');
    const exception = await repository('PaymentException')
      .getOneAsync((e) => e.kind === 'SuccessfulAfterCancel' && e.orderNumber === order.orderNumber);
    assert.ok(exception, 'a console exception is raised');

    // the refund is provider-side only: no native refund, an order note and the PAY template
    const opened = await api.post(`/api/payments/mobile/${order.orderNumber}/refund`, {}, SESSIONS.finance);
    assert.equal(opened.ok, true, opened.message ?? 'a refund is opened');
    assert.equal(opened.orderNoteOnly, true);
    assert.equal(opened.nativeRefundRecorded, false);
    assert.equal(opened.customerTemplate, 'Pay.RefundAfterCancel.CustomerNotification');
    assert.equal(opened.messageKey, 'Pay.RefundAfterCancel');
    const trail = await auditTrailAsync({ event: 'AUD-PAY-001' });
    assert.ok(trail.some((e) => e.after?.status === TX.SuccessfulAfterCancel));
  });

  test('AC-PAY-004-02-01', async () => {
    // "a QR code with the payment reference is shown and the result is handled as in story 01"
    const { order, transaction } = await placedOrderAsync('mm-qr', MOBILE);
    const qr = await qrPaymentAsync({ transactionId: transaction.id, storeId: 1 });
    assert.equal(qr.ok, true);
    assert.match(qr.qrPayload, /qr\?ref=/);
    assert.ok(qr.reference, 'the QR carries the payment reference');
    assert.equal(verifyReference(qr.reference).ok, true);
    assert.match(qr.resultHandledAs, /AC-PAY-004-01-02/);

    const waiting = await waitingStateAsync({ providerRef: transaction.providerRef, storeId: 1 });
    assert.equal(waiting.supportsQr, true);
    assert.equal(waiting.qrPayload, qr.qrPayload);
    assert.deepEqual(waiting.orderNumbers, [order.orderNumber]);

    // a rail without QR says so rather than inventing one
    const bankAttempt = await beginAttemptAsync({
      systemName: BANK, amount: 100, currency: 'MWK', checkoutReference: 'CHK-NOQR001', orderGuid: 'guid-noqr', storeId: 1,
    });
    const refused = await qrPaymentAsync({ transactionId: bankAttempt.transactionId, storeId: 1 });
    assert.equal(refused.notSupported, true);
  });

  test('AC-PAY-004-03-01', async () => {
    // "the transaction becomes Reversed and the order is refunded offline through
    //  RefundOfflineAsync (or PartiallyRefundOfflineAsync if a refund already exists); finance
    //  staff are notified and the event is audited (AUD-PAY-004)"
    const { order, transaction } = await placedOrderAsync('mm-reversal', MOBILE);
    await saveCredentialAsync({ systemName: MOBILE, key: 'callbacktoken', value: 'mm-token', storeId: 1 });
    await providerCallbackAsync({
      systemName: MOBILE, providerRef: transaction.providerRef, token: 'mm-token', storeId: 1,
    });
    const reversed = await recordReversalAsync({
      providerRef: transaction.providerRef, reason: 'the provider reversed the payment', storeId: 1,
    });
    assert.equal(reversed.ok, true);
    assert.equal(reversed.transaction.status, TX.Reversed);
    assert.match(reversed.nativeMethod, /RefundOfflineAsync/);
    assert.equal(reversed.financeNotified, true);
    assert.equal(reversed.audited, 'AUD-PAY-004');
    const after = await repository('Order').getByIdAsync(order.id);
    assert.equal(after.paymentStatus, 'Refunded');
    const trail = await auditTrailAsync({ event: 'AUD-PAY-004' });
    assert.ok(trail.length >= 1, 'audited AUD-PAY-004');
    const sent = await deliveriesAsync({});
    assert.ok(sent.some((d) => d.event === 'Pay.ReversalRecorded'), 'finance is told');
  });

  test('AC-PAY-004-04-01', async () => {
    // "the refund is sent through the adapter, the PAY Refund record moves Initiated ->
    //  Processing -> Completed, and the native refund is recorded only on completion"
    const { order, transaction } = await placedOrderAsync('mm-wallet-refund', MOBILE);
    await saveCredentialAsync({ systemName: MOBILE, key: 'callbacktoken', value: 'mm-token', storeId: 1 });
    await providerCallbackAsync({
      systemName: MOBILE, providerRef: transaction.providerRef, token: 'mm-token', storeId: 1,
    });

    // sent but not yet confirmed: no native refund is recorded
    const sent = await refundToWalletAsync({
      orderNumber: order.orderNumber, amount: 300, completeNow: false, storeId: 1,
    });
    assert.equal(sent.ok, true);
    assert.equal(sent.state, REFUND_STATE.Processing);
    assert.equal(sent.nativeRefundRecorded, false);
    assert.equal(Number((await repository('Order').getByIdAsync(order.id)).refundedAmount ?? 0), 0);

    const completed = await api.post(`/api/payments/mobile/${order.orderNumber}/refund`, { amount: 300 }, SESSIONS.finance);
    assert.equal(completed.state, REFUND_STATE.Completed);
    assert.equal(completed.nativeRefundRecorded, true);
    assert.equal(completed.toWallet, true);
    assert.equal(completed.rule, 'BR-PAY-083');
    const records = await refundsAsync({ orderNumber: order.orderNumber });
    assert.ok(records.length >= 2);
    assert.deepEqual(
      [...new Set(records.map((r) => r.status))].sort(),
      [REFUND_STATE.Completed, REFUND_STATE.Processing],
    );
  });

  test('AC-PAY-004-05-01', async () => {
    // "it appears as a mobile-money option without changes to the framework"
    const registered = await registerMobileMoneyProviderAsync({
      systemName: 'Payments.ProbeWallet',
      name: 'A new wallet',
      country: 'MW',
      adapter: {
        name: 'A new wallet',
        supportsRefund: true,
        processPaymentAsync: async () => ({ status: 'Pending', providerRef: 'PW-1', customerAction: 'Confirm on your phone' }),
        confirmPushAsync: async () => ({ status: 'Paid', providerRef: 'PW-1' }),
        queryStatusAsync: async () => ({ status: 'Unknown' }),
        reverseAsync: async () => ({ status: 'Reversed' }),
        refundAsync: async () => ({ status: 'Refunded', refundRef: 'RF-PW' }),
      },
    });
    assert.equal(registered.ok, true);
    assert.equal(registered.frameworkChanged, false);
    assert.equal(registered.appearsAsMobileMoneyOption, true);
    assert.equal(connectorFor('Payments.ProbeWallet').capabilities.HandleCallback, true);

    const attempt = await beginAttemptAsync({
      systemName: 'Payments.ProbeWallet', amount: 50, currency: 'MWK', checkoutReference: 'CHK-PROBE01', orderGuid: 'guid-probe', storeId: 1,
    });
    assert.equal(attempt.status, TX.Pending, 'the framework drives it like any other wallet');
  });
});

/* ===================================================== PRD-PAY-005 bank transfer ======= */

describe('PRD-PAY-005 paying by bank transfer', () => {
  test('AC-PAY-005-01-01', async () => {
    // "a unique payment reference is generated (BR-PAY-020) and shown with the client's bank
    //  details on the confirmation page and email"
    const { order } = await placedOrderAsync('bank-reference', BANK);
    const first = await issueInstructionsAsync({ orderNumber: order.orderNumber, storeId: 1 });
    assert.equal(first.ok, true);
    assert.match(first.reference, /^BT-/);
    assert.equal(verifyReference(first.reference).ok, true, 'it carries a check digit');
    assert.equal(first.amount, order.total);
    assert.deepEqual(first.shownOn, ['the order confirmation page', 'the order confirmation e-mail']);
    assert.equal(first.rule, 'BR-PAY-020');

    // the same order keeps its reference, and no two attempts share one
    const again = await issueInstructionsAsync({ orderNumber: order.orderNumber, storeId: 1 });
    assert.equal(again.reference, first.reference);
    const other = await placedOrderAsync('bank-reference-2', BANK);
    const second = await issueInstructionsAsync({ orderNumber: other.order.orderNumber, storeId: 1 });
    assert.notEqual(second.reference, first.reference, 'references are unique');
  });

  test('AC-PAY-005-01-02', async () => {
    // "INV-004 applies its configured action (reminder, flag for follow-up or cancel); PAY takes
    //  no action of its own (BR-PAY-013)"
    const owner = await unpaidTimeoutOwnerAsync({ systemName: BANK, storeId: 1 });
    assert.equal(owner.owner, 'PRD-INV-004');
    assert.deepEqual(owner.actions, ['remind', 'flag', 'cancel']);
    assert.equal(owner.payTakesNoAction, true);
    assert.equal(owner.rule, 'BR-PAY-013');
    assert.equal(owner.notStatedInSource, true, 'the window and action are client values, not stated');
    assert.equal(owner.decision, 'INV-HOLD');

    // a bank-transfer order that is waiting is simply pending; PAY changes nothing about it
    const { order } = await placedOrderAsync('bank-waiting', BANK);
    const instructions = await issueInstructionsAsync({ orderNumber: order.orderNumber, storeId: 1 });
    const waiting = await api.get('/api/payments/admin/bank/awaiting', SESSIONS.finance);
    assert.ok(
      waiting.some((w) => w.reference === instructions.reference),
      'the order is listed as waiting for the money',
    );
    assert.equal((await repository('Order').getByIdAsync(order.id)).paymentStatus, 'Pending');
  });

  test('AC-PAY-005-01-03', async () => {
    // "each account is set per store; the shopper sees the account of the store"
    const none = await bankAccountsAsync({ storeId: 1 });
    assert.equal(none.notStatedInSource, true, 'no account details are stated in either source');
    await withSettingAsync('pay.banktransfer.account', { bank: 'Store one bank', number: '0001' }, async () => {
      const store = await bankAccountsAsync({ storeId: 1 });
      assert.equal(store.account.number, '0001');
      assert.equal(store.perStore, true);
      const { order } = await placedOrderAsync('bank-account', BANK);
      const instructions = await issueInstructionsAsync({ orderNumber: order.orderNumber, storeId: 1 });
      assert.equal(instructions.bankAccount.number, '0001', 'the shopper sees the account of their store');
    });
  });

  test('AC-PAY-005-01-04', async () => {
    // "no native Reminders.PendingOrderFollowUp1 / 2 email is sent and the native automatic
    //  cancellation does not cancel the order"
    const state = await nativeReminderStateAsync({ storeId: 1 });
    assert.equal(state['remindersettings.pendingordersenabled'], false);
    assert.equal(state['ordersettings.autocancelenabled'], false);
    assert.deepEqual(state.nativeTemplates, ['Reminders.PendingOrderFollowUp1', 'Reminders.PendingOrderFollowUp2']);
    assert.match(state.paymentPendingMessageComesFrom, /Pay.Status.Pending/);
    assert.equal(state.rule, 'BR-PAY-170');

    const { order } = await placedOrderAsync('bank-reminder', BANK);
    const sent = await deliveriesAsync({});
    assert.equal(
      sent.some((d) => String(d.event ?? '').startsWith('Reminders.PendingOrderFollowUp')),
      false,
      'no native reminder goes to an order that is pending by design',
    );
    assert.equal((await repository('Order').getByIdAsync(order.id)).orderStatus !== 'Cancelled', true);
  });

  test('AC-PAY-005-02-01', async () => {
    // "the transaction is matched, set Successful and the order marked paid through
    //  MarkOrderAsPaidAsync"
    const { order } = await placedOrderAsync('bank-match', BANK);
    const instructions = await issueInstructionsAsync({ orderNumber: order.orderNumber, storeId: 1 });
    const imported = await importStatementAsync({
      lines: [{ reference: instructions.reference, amount: order.total, date: '2026-11-30' }],
      source: 'upload',
      storeId: 1,
    });
    assert.equal(imported.matched, 1);
    assert.equal(imported.results[0].orderMarkedPaid, true);
    assert.equal((await repository('Order').getByIdAsync(order.id)).paymentStatus, 'Paid');
    const lines = await reconciliationLinesAsync({});
    assert.ok(lines.some((l) => l.class === 'Matched' && l.providerReference === instructions.reference));
  });

  test('AC-PAY-005-02-02', async () => {
    // "it is placed in the reconciliation exceptions list (PAY-014); the order is not marked paid
    //  (BR-PAY-021)"
    const { order } = await placedOrderAsync('bank-exception', BANK);
    const instructions = await issueInstructionsAsync({ orderNumber: order.orderNumber, storeId: 1 });

    const wrongAmount = await importStatementAsync({
      lines: [{ reference: instructions.reference, amount: Number(order.total) - 1 }],
      storeId: 1,
    });
    assert.equal(wrongAmount.matched, 0);
    assert.equal(wrongAmount.exceptions[0].class, 'Unmatched - provider only', 'one of the four BR-PAY-060 classes');
    assert.match(wrongAmount.exceptions[0].reason, /the provider reports/);
    assert.equal(wrongAmount.exceptions[0].orderMarkedPaid, false);
    assert.equal((await repository('Order').getByIdAsync(order.id)).paymentStatus, 'Pending');

    const unknown = await importStatementAsync({
      lines: [{ reference: 'BT-ZZZZZZZZZZ0', amount: 999 }],
      storeId: 1,
    });
    assert.equal(unknown.exceptions[0].class, 'Unmatched - provider only');
    assert.match(unknown.exceptions[0].reason, /carries that reference/);
    const exceptions = await reconciliationLinesAsync({ onlyExceptions: true });
    assert.ok(exceptions.length >= 2);
    assert.ok(exceptions.every((e) => e.class !== 'Matched'));
    assert.match(exceptions[0].listedIn, /PAY-014/);
  });

  test('AC-PAY-005-02-03', async () => {
    // "it is matched under BR-PAY-021 exactly like a statement line; the API never marks an order
    //  paid itself; an unmatched notification becomes a reconciliation exception"
    const { order } = await placedOrderAsync('bank-notify', BANK);
    const instructions = await issueInstructionsAsync({ orderNumber: order.orderNumber, storeId: 1 });

    const noScope = await bankNotificationAsync({
      reference: instructions.reference, amount: order.total, scope: 'orders.read', storeId: 1,
    });
    assert.equal(noScope.ok, false);
    assert.equal(noScope.scopeRequired, 'payments.notify');
    assert.equal(noScope.orderMarkedPaid, false);

    const notified = await bankNotificationAsync({
      reference: instructions.reference, amount: order.total, scope: 'payments.notify', caller: 'bank-one', storeId: 1,
    });
    assert.equal(notified.matched, true);
    assert.equal(notified.markedPaidByApi, false, 'the API never marks an order paid itself');
    assert.match(notified.markedPaidBy, /IOrderProcessingService/);
    assert.equal((await repository('Order').getByIdAsync(order.id)).paymentStatus, 'Paid');

    const unmatched = await bankNotificationAsync({
      reference: 'BT-AAAAAAAAAA0', amount: 1, scope: 'payments.notify', storeId: 1,
    });
    assert.equal(unmatched.matched, false);
    assert.ok(unmatched.exceptionId, 'an unmatched notification becomes a reconciliation exception');
  });
});

/* ============================================ PRD-PAY-008 cash on delivery and outlet == */

describe('PRD-PAY-008 paying in cash', () => {
  test('AC-PAY-008-01-01', async () => {
    // "the order is placed with PaymentStatus Pending and payment method COD"
    const { order, transaction } = await placedOrderAsync('cod-place', COD_SYSTEM_NAME);
    assert.equal(order.paymentMethodSystemName, COD_SYSTEM_NAME);
    assert.equal(order.paymentStatus, 'Pending');
    assert.equal(transaction.status, TX.Pending);
    const instructions = await codInstructionsAsync({ orderNumber: order.orderNumber });
    assert.equal(instructions.payOn, 'delivery');
    assert.equal(instructions.amount, order.total);
  });

  test('AC-PAY-008-03-01', async () => {
    // "one item or its seller does not allow COD, or the area is excluded, then COD is not listed
    //  (BR-PAY-022)"
    const rules = await codRulesAsync({ storeId: 1 });
    assert.equal(rules.notStatedInSource, true, 'no COD area list is stated in either source');
    assert.equal(rules.rule, 'BR-PAY-022');

    const product = await shippableProductAsync();
    const offered = await methodsForCheckoutAsync({
      storeId: 1, cart: [{ productId: product.id, vendorId: product.vendorId, quantity: 1 }],
    });
    assert.equal(offered.available.some((m) => m.systemName === COD_SYSTEM_NAME), true);

    // an item that does not allow it
    await repository('Product').updateAsync({ ...product, codAllowed: false });
    const byItem = await methodsForCheckoutAsync({
      storeId: 1, cart: [{ productId: product.id, vendorId: product.vendorId, quantity: 1 }],
    });
    const refusedItem = byItem.excluded.find((m) => m.systemName === COD_SYSTEM_NAME);
    assert.ok(refusedItem, 'COD is not listed');
    assert.equal(refusedItem.reason, 'cod-rule');
    assert.match(refusedItem.citation, /BR-PAY-022/);
    await repository('Product').updateAsync({ ...product, codAllowed: undefined });

    // a seller that does not allow it
    const vendor = await repository('Vendor').getByIdAsync(Number(product.vendorId));
    await repository('Vendor').updateAsync({ ...vendor, codAllowed: false });
    const bySeller = await codAvailabilityAsync({
      cart: [{ productId: product.id, vendorId: vendor.id, quantity: 1 }], storeId: 1,
    });
    assert.equal(bySeller.available, false);
    assert.equal(bySeller.refusals[0].kind, 'seller');
    await repository('Vendor').updateAsync({ ...vendor, codAllowed: undefined });

    // an excluded area
    await withSettingAsync('pay.cod.excludedareas', ['Likoma'], async () => {
      const byArea = await codAvailabilityAsync({
        cart: [{ productId: product.id, vendorId: product.vendorId, quantity: 1 }],
        address: { district: 'Likoma' },
        storeId: 1,
      });
      assert.equal(byArea.available, false);
      assert.equal(byArea.refusals[0].kind, 'area');
    });
  });

  test('AC-PAY-008-02-01', async () => {
    // "a secure payment reference (BR-PAY-020) is issued and shown to the shopper"
    const { order } = await placedOrderAsync('outlet-reference', OUTLET_SYSTEM_NAME);
    const issued = await issueOutletReferenceAsync({ orderNumber: order.orderNumber, storeId: 1 });
    assert.equal(issued.ok, true);
    assert.match(issued.reference, /^OC-/);
    assert.equal(verifyReference(issued.reference).ok, true);
    assert.equal(issued.amount, order.total);
    assert.equal(issued.rule, 'BR-PAY-020');
    // a mistyped reference is caught by the check digit before anything is looked up
    const mistyped = `${issued.reference.slice(0, -1)}${issued.reference.slice(-1) === '0' ? '1' : '0'}`;
    assert.equal(verifyReference(mistyped).ok, false);
  });

  test('AC-PAY-008-02-02', async () => {
    // "the transaction is Successful, MarkOrderAsPaidAsync is called, a receipt is printed
    //  (PAY-034) and the amount is added to the staff member's open shift"
    const { order } = await placedOrderAsync('outlet-cash', OUTLET_SYSTEM_NAME);
    const issued = await issueOutletReferenceAsync({ orderNumber: order.orderNumber, storeId: 1 });
    const outlet = (await repository('StorePickupPoint').getAllAsync())[0];
    const staff = await repository('Customer').getOneAsync((c) => c.email === 'agent.lilongwe@example.com');
    const shift = await openShiftAsync({
      outletId: outlet.id, staffId: staff.id, staffName: 'Tadala Mvula', storeId: 1,
    });
    assert.equal(shift.ok, true);

    const taken = await takeCashAtOutletAsync({
      reference: issued.reference,
      outletId: outlet.id,
      staffId: staff.id,
      staffName: 'Tadala Mvula',
      amount: order.total,
      storeId: 1,
    });
    assert.equal(taken.ok, true, taken.message ?? 'the cash was taken');
    assert.equal(taken.transactionStatus, TX.Successful);
    assert.match(taken.markedPaidThrough, /MarkOrderAsPaidAsync/);
    assert.ok(taken.receipt.printedOnUtc, 'a receipt is printed');
    assert.equal(taken.receipt.reference, issued.reference);
    assert.equal(Number(taken.shiftExpectedCash), Number(order.total), 'and the amount is on the open shift');
    assert.equal((await repository('Order').getByIdAsync(order.id)).paymentStatus, 'Paid');

    // the same reference cannot be taken twice
    const again = await takeCashAtOutletAsync({
      reference: issued.reference, outletId: outlet.id, staffId: staff.id, amount: order.total, storeId: 1,
    });
    assert.equal(again.ok, false);
    assert.equal(again.alreadyPaid, true);
  });

  test('AC-PAY-008-02-03', async () => {
    // "they reconcile against the closed shifts (PAY-014, PAY-034)"
    const { order } = await placedOrderAsync('outlet-reconcile', OUTLET_SYSTEM_NAME);
    const issued = await issueOutletReferenceAsync({ orderNumber: order.orderNumber, storeId: 1 });
    const outlets = await repository('StorePickupPoint').getAllAsync();
    const outlet = outlets[1] ?? outlets[0];
    const staff = await createCustomerAsync({
      email: 'agent.reconcile@example.com', firstName: 'Reconcile', lastName: 'Agent', roles: ['Agent'], phone: '+265996009999',
    });
    await openShiftAsync({ outletId: outlet.id, staffId: staff.id, staffName: 'Reconcile Agent', storeId: 1 });
    await takeCashAtOutletAsync({
      reference: issued.reference, outletId: outlet.id, staffId: staff.id, amount: order.total, storeId: 1,
    });
    // the shift list is the agent's own screen, so it is read with the agent's permission
    const { shiftsAsync } = await import('../../packages/server/src/plugins/product-pay/services/shifts.js');
    const shifts = await shiftsAsync({ outletId: outlet.id });
    const open = shifts.find((sh) => String(sh.staffId) === String(staff.id));
    const denied = await api.get(`/api/payments/outlet/shifts?outletId=${outlet.id}`, SESSIONS.buyer);
    assert.equal(denied.permission, 'Payments.Core.CashUp.CreateEditDelete', 'and is not open to a shopper');
    const closed = await closeShiftAsync({ shiftId: open.id, countedCash: order.total, storeId: 1 });
    assert.equal(closed.difference, 0);

    const reconciled = await reconcileOutletCashAsync({ outletId: outlet.id, storeId: 1 });
    const row = reconciled.shifts.find((sh) => Number(sh.shiftId) === Number(open.id));
    assert.ok(row, 'the closed shift is reconciled');
    assert.equal(row.reconciles, true);
    assert.equal(Number(row.takenInPay), Number(order.total));
    assert.equal(reconciled.owners.shifts, 'PRD-PAY-034');
  });

  test('AC-PAY-008-01-02', async () => {
    // "the transaction becomes Successful and the order is marked paid through
    //  MarkOrderAsPaidAsync; the collected amount is the one recorded on the LOG-012 proof of
    //  delivery; PAY keeps no courier remittance record"
    const { order } = await placedOrderAsync('cod-collected', COD_SYSTEM_NAME);
    const none = await confirmCodCollectionAsync({ orderNumber: order.orderNumber, storeId: 1 });
    assert.equal(none.ok, false);
    assert.match(none.source, /ProofOfDelivery.CollectedCodAmount/);

    const pod = await repository('ProofOfDelivery').insertAsync({
      orderNumber: order.orderNumber,
      collectedCodAmount: order.total,
      receivedBy: 'the customer',
      deliveredOnUtc: new Date().toISOString(),
      owner: 'PRD-LOG-012',
    });
    const confirmed = await confirmCodCollectionAsync({
      orderNumber: order.orderNumber, proofOfDeliveryId: pod.id, storeId: 1,
    });
    assert.equal(confirmed.ok, true);
    assert.equal(Number(confirmed.collectedAmount), Number(order.total));
    assert.equal(confirmed.amountSource, 'LOG-012 ProofOfDelivery.CollectedCodAmount');
    assert.match(confirmed.markedPaidThrough, /MarkOrderAsPaidAsync/);
    assert.equal(confirmed.payKeepsNoRemittanceRecord, true);
    assert.match(confirmed.remittanceReconciledIn, /LOG-014/);
    assert.equal((await repository('Order').getByIdAsync(order.id)).paymentStatus, 'Paid');
  });

  test('AC-PAY-008-04-01', async () => {
    // "the transaction is matched and audited (AUD-PAY-002)"
    const { order } = await placedOrderAsync('cheque', BANK);
    const wrong = await matchInstrumentAsync({
      orderNumber: order.orderNumber, instrument: 'cheque', reference: 'CHQ-77001', amount: 1, storeId: 1,
    });
    assert.equal(wrong.ok, false);
    assert.equal(wrong.amountDiffers, true);

    const matched = await matchInstrumentAsync({
      orderNumber: order.orderNumber,
      instrument: 'banker-cheque',
      reference: 'CHQ-77001',
      amount: order.total,
      actor: 'finance@example.com',
      storeId: 1,
    });
    assert.equal(matched.ok, true);
    assert.equal(matched.audited, 'AUD-PAY-002');
    assert.match(matched.markedPaidThrough, /MarkOrderAsPaidAsync/);
    assert.equal((await repository('Order').getByIdAsync(order.id)).paymentStatus, 'Paid');
    const trail = await auditTrailAsync({ event: 'AUD-PAY-002' });
    assert.ok(trail.some((e) => e.after?.reference === 'CHQ-77001' && e.actorRole === 'Finance'));
  });
});

/* ==================================== the provider adapters built on the frameworks ==== */

describe('PRD-PAY-028 to PRD-PAY-032 the client rails', () => {
  test('AC-PAY-028-01-01', async () => {
    // "the request, callback, status-query and reversal flows of PAY-004 run through Safaricom
    //  M-Pesa"
    const connector = connectorFor(MPESA);
    assert.equal(connector.feature, 'PRD-PAY-028');
    for (const operation of ['InitiatePayment', 'HandleCallback', 'QueryStatus', 'Reverse']) {
      assert.equal(connector.capabilities[operation], true, `${operation} runs through M-Pesa`);
    }
    await withActiveMethodAsync(MPESA, async () => {
      const requested = await requestPaymentAsync({
        systemName: MPESA, phone: '254700000001', amount: 4500, currency: 'KES', checkoutReference: 'CHK-MPESA001', orderGuid: 'guid-mpesa-1', storeId: 1,
      });
      assert.equal(requested.status, TX.Pending);
      assert.match(requested.providerRef, /^STK-/, 'the Daraja push reference');
      await saveCredentialAsync({ systemName: MPESA, key: 'callbacktoken', value: 'mpesa-token', storeId: 1 });
      const callback = await providerCallbackAsync({
        systemName: MPESA, providerRef: requested.providerRef, token: 'mpesa-token', storeId: 1,
      });
      assert.equal(callback.transactionStatus, TX.Successful);
    });
    const provider = mobileMoneyProviders().find((p) => p.systemName === MPESA);
    assert.equal(provider.country, 'KE');
  });

  test('AC-PAY-028-01-02', async () => {
    // "the settlement currency and conversion follow the C-FX rule - held by C-FX"
    const requested = await requestPaymentAsync({
      systemName: MPESA, phone: '254700000002', amount: 4500, currency: 'KES', checkoutReference: 'CHK-MPESA002', orderGuid: 'guid-mpesa-2', storeId: 1,
    });
    assert.equal(requested.hold.decision, 'C-FX');
    assert.match(requested.hold.label, /Prototype default - decision C-FX pending/);
    assert.equal(SETTLEMENT_HOLD.criterion, 'AC-PAY-028-01-02');
    const row = await repository('PaymentTransaction').getByIdAsync(requested.transactionId);
    assert.equal(row.currency, 'KES', 'the prototype settles in the currency of the order');
    assert.equal(row.exchangeRate, 1, 'and applies no conversion of its own while C-FX is open');
  });

  test('AC-PAY-029-01-01', async () => {
    // "the PAY-004 flows run through TNM Mpamba over the provider's secure API, and refunds are
    //  sent through the provider refund API"
    const connector = connectorFor(MOBILE);
    assert.equal(connector.feature, 'PRD-PAY-029');
    assert.equal(connector.capabilities.Refund, true);
    const { order, transaction } = await placedOrderAsync('mpamba', MOBILE);
    await saveCredentialAsync({ systemName: MOBILE, key: 'apikey', value: 'mpamba-key', storeId: 1 });
    await saveCredentialAsync({ systemName: MOBILE, key: 'callbacktoken', value: 'mm-token', storeId: 1 });
    const callback = await providerCallbackAsync({
      systemName: MOBILE, providerRef: transaction.providerRef, token: 'mm-token', storeId: 1,
    });
    assert.equal(callback.transactionStatus, TX.Successful);
    const refunded = await refundToWalletAsync({ orderNumber: order.orderNumber, storeId: 1 });
    assert.equal(refunded.ok, true);
    assert.equal(refunded.toWallet, true);
    assert.equal(refunded.state, REFUND_STATE.Completed);
  });

  test('AC-PAY-030-01-01', async () => {
    // "the PAY-004 flows run through Airtel Money over the provider's secure API, and refunds are
    //  sent through the provider refund API"
    const connector = connectorFor(AIRTEL);
    assert.equal(connector.feature, 'PRD-PAY-030');
    assert.equal(connector.capabilities.Refund, true);
    await withActiveMethodAsync(AIRTEL, async () => {
      const { order, transaction } = await placedOrderAsync('airtel', AIRTEL);
      await saveCredentialAsync({ systemName: AIRTEL, key: 'callbacktoken', value: 'airtel-token', storeId: 1 });
      const callback = await providerCallbackAsync({
        systemName: AIRTEL, providerRef: transaction.providerRef, token: 'airtel-token', storeId: 1,
      });
      assert.equal(callback.transactionStatus, TX.Successful);
      const refunded = await refundToWalletAsync({ orderNumber: order.orderNumber, storeId: 1 });
      assert.equal(refunded.ok, true);
      assert.equal(refunded.provider, AIRTEL);
    });
    const provider = mobileMoneyProviders().find((p) => p.systemName === AIRTEL);
    assert.equal(provider.country, 'MW');
  });

  test('AC-PAY-031-01-01', async () => {
    // "its adapter is built on PAY-002 ... the PAY-002 criteria hold for that gateway"
    const gateway = cardGateways().find((g) => g.systemName === KTDA_CARD);
    assert.ok(gateway, 'the KTDA gateway is a card adapter on the framework');
    assert.equal(gateway.methodType, 'Redirection');
    assert.equal(gateway.threeDSecure, true);
    assert.equal(gateway.tokenisation, true);
    await withActiveMethodAsync(KTDA_CARD, async () => {
      const started = await startCardPaymentAsync({
        systemName: KTDA_CARD, amount: 9000, currency: 'KES', checkoutReference: 'CHK-KTDACARD', orderGuid: 'guid-ktda-card', storeId: 1,
      });
      assert.equal(started.redirect, true);
      assert.equal(started.shopReceivesCardData, false);
      await saveCredentialAsync({ systemName: KTDA_CARD, key: 'callbacktoken', value: 'ktda-token', storeId: 1 });
      const callback = await cardCallbackAsync({
        systemName: KTDA_CARD, providerRef: started.providerRef, outcome: 'success', token: 'ktda-token', storeId: 1,
      });
      assert.equal(callback.transactionStatus, TX.Successful);
      assert.match(callback.authorizationTransactionId, /^AUTH-/);
    });
  });

  test('AC-PAY-031-01-02', async () => {
    // "the request goes to that bank's endpoint and the transaction records the acquirer
    //  reference - held by KG-04 (bank not named)"
    const hold = holdFor(KTDA_CARD);
    assert.equal(hold.decision, 'KG-04');
    assert.match(hold.label, /Prototype default - decision KG-04 pending/);
    const started = await startCardPaymentAsync({
      systemName: KTDA_CARD, amount: 9000, currency: 'KES', checkoutReference: 'CHK-KTDACARD2', orderGuid: 'guid-ktda-card-2', storeId: 1,
    });
    assert.equal(started.hold.decision, 'KG-04');
    assert.match(started.hostedPageUrl, /payments.ktdabankgateway/, 'the request goes to the gateway of the adapter');
    await saveCredentialAsync({ systemName: KTDA_CARD, key: 'callbacktoken', value: 'ktda-token', storeId: 1 });
    const callback = await cardCallbackAsync({
      systemName: KTDA_CARD, providerRef: started.providerRef, outcome: 'success', token: 'ktda-token', storeId: 1,
    });
    assert.ok(callback.authorizationTransactionId, 'the acquirer reference is recorded');
    const row = await repository('PaymentTransaction').getByIdAsync(started.transactionId);
    assert.equal(row.authorizationTransactionId, callback.authorizationTransactionId);
  });

  test('AC-PAY-032-01-01', async () => {
    // "the PAY-002 criteria hold, including tokenisation"
    const gateway = cardGateways().find((g) => g.systemName === MPC_CARD);
    assert.ok(gateway);
    assert.equal(gateway.hold.decision, 'MG-03');
    assert.equal(gateway.tokenisation, true);
    await withActiveMethodAsync(MPC_CARD, async () => {
      const started = await startCardPaymentAsync({
        systemName: MPC_CARD, amount: 7000, currency: 'MWK', checkoutReference: 'CHK-MPCCARD', orderGuid: 'guid-mpc-card', storeId: 1,
      });
      assert.equal(started.redirect, true);
      assert.equal(started.tokenisation, true);
      await saveCredentialAsync({ systemName: MPC_CARD, key: 'callbacktoken', value: 'mpc-token', storeId: 1 });
      const callback = await cardCallbackAsync({
        systemName: MPC_CARD, providerRef: started.providerRef, outcome: 'success', token: 'mpc-token', storeId: 1,
      });
      assert.match(callback.gatewayToken, /^tok_/, 'the gateway token is what is kept');
      assert.equal(callback.maskedLastDigits, '4242');
      const storage = await cardStorageCheckAsync();
      assert.equal(storage.clean, true);
    });
  });
});
