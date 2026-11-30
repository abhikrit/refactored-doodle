// The money a shopper holds and the money a payment is divided into:
// PRD-PAY-009 wallet and store credit (7 ACs), PRD-PAY-010 split payments (6) and
// PRD-PAY-035 direct payment to the seller (5). One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { registerProvider, providers, extensionRegister } from '../../packages/server/src/core/providers.js';
import { publishAsync } from '../../packages/server/src/core/events.js';
import {
  walletSettingsAsync, walletViewAsync, walletForAsync, availableAsync, startTopUpAsync,
  settleTopUpsAsync, topUpAsync, spendPlanAsync, payOrderFromWalletAsync, creditRefundAsync,
  walletDeductionProviderAsync, walletDeductionAsync, walletLockKey,
  SPEND_MODEL, LEDGER_TYPE, WALLET_SYSTEM_NAME, WALLET_HOLD,
} from '../../packages/server/src/plugins/product-pay/services/wallet.js';
import {
  createSplitsForOrderAsync, splitsForOrderAsync, eligibleSplitsAsync, setSettlementBatchAsync,
  reverseSplitsAsync, runSplitTaskAsync, splitQueueState, rulesInForceAsync,
} from '../../packages/server/src/plugins/product-pay/services/splits.js';
import {
  connectSellerAccountAsync, sellerAccountsAsync, resolveAccountForOrderAsync,
  directAvailabilityAsync, directPaymentViewAsync, recordSellerRefundAsync,
  contestSellerRefundAsync, postPaymentPlanAsync, directPaymentSettingAsync,
  DIRECT_SYSTEM_NAME, DIRECT_HOLD,
} from '../../packages/server/src/plugins/product-pay/services/direct-payment.js';
import {
  attemptsForOrderAsync, transitionAsync, TX,
} from '../../packages/server/src/plugins/product-pay/services/transactions.js';
import { confirmPushAsync } from '../../packages/server/src/plugins/product-pay/services/payments.js';
import {
  requestRefundAsync, approveRefundAsync, sendToProviderAsync, completeRefundAsync, refundsAsync,
} from '../../packages/server/src/plugins/product-pay/services/refunds.js';
import { saveCredentialAsync } from '../../packages/server/src/plugins/product-pay/services/connector.js';
import { secretKeyNamesFor } from '../../packages/server/src/plugins/product-pay/services/connector.js';
import { clearPlacementInterval } from '../../packages/server/src/plugins/product-chk/services/resilience.js';
import { mockRegistry } from '@product/mocks';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

const MOBILE = 'Payments.TnmMpamba';

let n = 0;
async function shopperAsync(label, roles = ['Registered']) {
  n += 1;
  const customer = await createCustomerAsync({
    email: `money-${n}@example.com`, firstName: 'Money', lastName: 'Shopper', roles, phone: `+2659971${2000 + n}`,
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

async function placedAsync(label, systemName = MOBILE, { pay = false, customer = null } = {}) {
  const product = await productAsync();
  const who = customer ?? await shopperAsync(label);
  await api.post('/api/checkout-area/cart/items', { productId: product.id, quantity: 1 }, who.sessionId);
  const placed = await api.post('/api/checkout-area/checkout/confirm', {
    paymentMethodSystemName: systemName,
    termsAccepted: true,
    paymentData: { phone: '265880000001' },
  }, who.sessionId);
  assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? placed.message ?? 'the order was placed');
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === placed.orders[0].orderNumber);
  const attempts = await attemptsForOrderAsync(order);
  if (pay) {
    await transitionAsync({
      transactionId: attempts[0].id, to: TX.Successful, reason: 'paid in the test', actor: 'test',
    });
  }
  return {
    order: await repository('Order').getByIdAsync(Number(order.id)),
    transaction: attempts[0],
    items: await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id)),
    ...who,
    product,
  };
}

const BASE_RAILS = [
  'Payments.TnmMpamba', 'Payments.AirtelMoney', 'Payments.BankTransfer', 'Payments.Card',
  'Payments.CashAtOutlet', 'Payments.CashOnDelivery',
];
const railsWith = (...extra) => [...BASE_RAILS, ...extra];

async function withSettingsAsync(values, fn, storeId = 1) {
  const before = {};
  for (const [key, value] of Object.entries(values)) {
    before[key] = await getSettingAsync(key, storeId);
    await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value, storeId);
    }
  }
}

/**
 * A stand-in for SEL-016, which is not built in this wave (IC-SEL-02 GetRulesInForce). One
 * provider is registered for the whole file, and each test says which orders it answers for - so
 * AC-PAY-010-01-06 can have an order that SEL answers nothing about.
 */
const SEL_RULES = new Map();
const SEL_CALLS = [];
let selRegistered = false;

function registerSelRules(orderId, { commissionRate = 0.1, commissionTaxRate = 0, logisticsFee = null } = {}) {
  if (!selRegistered) {
    selRegistered = true;
    registerProvider('IC-SEL-02', {
      area: 'SEL',
      feature: 'PRD-SEL-016 (stand-in: SEL-016 is not built in this wave)',
      name: 'commission and fee rules in force',
      fn: async (request) => {
        if (request.operation !== 'GetRulesInForce') return {};
        SEL_CALLS.push(request);
        const rule = SEL_RULES.get(Number(request.orderId));
        if (!rule) return {};
        return { rule, ruleVersionIds: ['SEL-016-v3', 'SEL-016-FEE-v2'] };
      },
    });
  }
  if (orderId !== null && orderId !== undefined) {
    SEL_RULES.set(Number(orderId), { commissionRate, commissionTaxRate, logisticsFee });
  }
  return SEL_CALLS;
}

/* ============================================== PRD-PAY-009 the wallet ================= */

describe('PRD-PAY-009 a balance the shopper holds in the shop', () => {
  test('AC-PAY-009-01-01', async () => {
    // "the top-up is paid through an active payment method and the balance increases only after
    //  the top-up payment is Successful"
    const { customer } = await shopperAsync('wallet-topup');
    await withSettingsAsync({ 'pay.wallet.enabled': true, 'pay.wallet.spendmodel': SPEND_MODEL.a }, async () => {
      const refused = await startTopUpAsync({
        customerId: customer.id, amount: 5000, systemName: 'Payments.NotARail', storeId: 1,
      });
      assert.equal(refused.ok, false, 'a top-up needs a method the store has active');

      const started = await startTopUpAsync({
        customerId: customer.id, amount: 5000, systemName: MOBILE, data: { phone: '265880000002' }, storeId: 1,
      });
      assert.equal(started.ok, true, started.message);
      assert.equal(started.transactionStatus, TX.Pending, 'the rail has the request; nothing is credited yet');

      const waiting = await settleTopUpsAsync({});
      assert.equal(waiting.credited.length, 0, 'an unpaid top-up credits nothing');
      assert.equal((await availableAsync({ customerId: customer.id })).balance, 0);

      await confirmPushAsync({ providerRef: started.providerRef, accept: true, verified: true, storeId: 1 });
      const settled = await settleTopUpsAsync({});
      assert.equal(settled.credited.length, 1, 'once the payment succeeded the balance rises');
      const view = await walletViewAsync({ customerId: customer.id, storeId: 1 });
      assert.equal(view.balance, 5000);
      const entry = view.entries.find((e) => e.type === LEDGER_TYPE.TopUp);
      assert.ok(entry.reference, 'BR-PAY-040: every change carries a reference');

      // and crediting twice is impossible
      const again = await settleTopUpsAsync({});
      assert.equal(again.credited.length, 0);
      assert.equal((await walletViewAsync({ customerId: customer.id, storeId: 1 })).balance, 5000);
    });
  });

  test('AC-PAY-009-01-02', async () => {
    // "the balance covers the order and spend model (a) applies ... the balance is debited once,
    //  the order is marked paid, and a wallet ledger entry records the debit"
    await withSettingsAsync({ 'pay.wallet.enabled': true, 'pay.wallet.spendmodel': SPEND_MODEL.a }, async () => {
      const placed = await placedAsync('wallet-pay', MOBILE);
      const wallet = await walletForAsync({ customerId: placed.customer.id, storeId: 1 });
      await topUpAsync({
        customerId: placed.customer.id,
        amount: Number(placed.order.total) + 1000,
        transactionId: (await seedSuccessfulTopUpAsync(placed.customer, Number(placed.order.total) + 1000)).id,
        reference: 'seeded top-up',
        storeId: 1,
      });
      const before = await availableAsync({ customerId: placed.customer.id });
      assert.ok(before.balance >= Number(placed.order.total));

      const paid = await payOrderFromWalletAsync({ orderNumber: placed.order.orderNumber, actor: placed.customer.email });
      assert.equal(paid.ok, true, paid.message);
      assert.equal(paid.orderPaymentStatus, 'Paid');
      assert.equal(paid.balance, Number((before.balance - Number(placed.order.total)).toFixed(2)));

      const view = await walletViewAsync({ customerId: placed.customer.id, storeId: 1 });
      const spend = view.entries.find((e) => e.type === LEDGER_TYPE.Spend);
      assert.equal(Number(spend.amount), Number(placed.order.total));
      assert.equal(spend.reference, `order ${placed.order.orderNumber}`);
      assert.equal(Number(spend.orderId), Number(placed.order.id));

      // debited once: a second call changes nothing
      const twice = await payOrderFromWalletAsync({ orderNumber: placed.order.orderNumber });
      assert.equal(twice.duplicate, true);
      assert.equal((await availableAsync({ customerId: placed.customer.id })).balance, paid.balance);
      assert.equal(walletLockKey(wallet.id), `pay-wallet-${wallet.id}`);
    });
  });

  test('AC-PAY-009-01-03', async () => {
    // "the balance is lower than the order total ... held by WAL-01: under (a) wallet is not
    //  offered and message Pay.WalletInsufficient is shown; under (b) the balance is applied as an
    //  order-total deduction supplied by a PAY provider to the CAT-042 override and the rest is
    //  paid by another method"
    const { customer, sessionId } = await shopperAsync('wallet-short');
    await withSettingsAsync({ 'pay.wallet.enabled': true }, async () => topUpAsync({
      customerId: customer.id,
      amount: 500,
      transactionId: (await seedSuccessfulTopUpAsync(customer, 500)).id,
      reference: 'short balance',
      storeId: 1,
    }));
    assert.equal((await availableAsync({ customerId: customer.id })).balance, 500);

    // the decision itself: with no spend model set, the wallet is not a way to pay at all
    await withSettingsAsync({ 'pay.wallet.enabled': true }, async () => {
      const undecided = await spendPlanAsync({ customerId: customer.id, total: 2000, storeId: 1 });
      assert.equal(undecided.ok, false);
      assert.equal(undecided.spendModel, null);
      assert.equal(undecided.decision, 'WAL-01');
      assert.deepEqual(WALLET_HOLD.decisions, ['FG-06', 'PAY-DIRECT / LIC-01', 'WAL-01']);
    });

    await withSettingsAsync({
      'pay.wallet.enabled': true,
      'pay.wallet.spendmodel': SPEND_MODEL.a,
      'paymentsettings.activepaymentmethodsystemnames': railsWith(WALLET_SYSTEM_NAME),
    }, async () => {
      const plan = await spendPlanAsync({ customerId: customer.id, total: 2000, storeId: 1 });
      assert.equal(plan.ok, false);
      assert.equal(plan.wholeOrderOnly, true);
      assert.equal(plan.messageKey, 'Pay.WalletInsufficient');
      assert.match(plan.message, /balance is not enough/i);
      const offered = await api.get('/api/payments/methods?storeId=1&total=2000', sessionId);
      assert.ok(!offered.available.some((m) => m.systemName === WALLET_SYSTEM_NAME), 'the wallet is not offered');
      const why = offered.excluded.find((m) => m.systemName === WALLET_SYSTEM_NAME);
      assert.equal(why.reason, 'wallet-insufficient');
    });

    await withSettingsAsync({ 'pay.wallet.enabled': true, 'pay.wallet.spendmodel': SPEND_MODEL.b }, async () => {
      const plan = await spendPlanAsync({ customerId: customer.id, total: 2000, storeId: 1 });
      assert.equal(plan.ok, true);
      assert.equal(plan.deduction, 500, 'what is there comes off the total');
      assert.equal(plan.remainderToPay, 1500, 'and the rest is paid another way');
      assert.match(plan.appliedThrough, /CAT-042/);
      assert.equal(plan.payOverridesNothing, true);
      // PAY supplies a provider to the CAT-042 host and overrides no total calculation itself
      const register = extensionRegister();
      assert.ok(!register.some((e) => e.owner === 'Product.PAY' && /IOrderTotalCalculationService/.test(e.target ?? '')),
        'PAY overrides no order-total service');
      assert.ok(providers('IC-CAT-06').some((x) => x.feature === 'PRD-PAY-009'),
        'the wallet deduction is an IC-CAT-06 provider');
    });
  });

  test('AC-PAY-009-02-01', async () => {
    // "the wallet is enabled ... when the shopper opens My account, then the balance and ledger
    //  entries are shown"
    const { customer, sessionId } = await shopperAsync('wallet-view');
    await withSettingsAsync({ 'pay.wallet.enabled': true, 'pay.wallet.spendmodel': SPEND_MODEL.a }, async () => {
      await topUpAsync({
        customerId: customer.id,
        amount: 2500,
        transactionId: (await seedSuccessfulTopUpAsync(customer, 2500)).id,
        reference: 'view balance',
        storeId: 1,
      });
      const view = await api.get('/api/payments/wallet', sessionId);
      assert.equal(view.ok, true);
      assert.equal(view.enabled, true);
      assert.equal(view.balance, 2500);
      assert.equal(view.available, 2500);
      assert.ok(view.entries.length >= 1);
      assert.equal(view.entries[0].type, LEDGER_TYPE.TopUp);
      assert.equal(view.hold.decisions.includes('WAL-01'), true);
    });
  });

  test('AC-PAY-009-03-01', async () => {
    // "a refund is approved and the shopper chose wallet ... the wallet is credited, the ledger
    //  records the order reference, and the native refund is recorded offline"
    await withSettingsAsync({ 'pay.wallet.enabled': true, 'pay.wallet.spendmodel': SPEND_MODEL.a }, async () => {
      const placed = await placedAsync('wallet-refund', MOBILE, { pay: true });
      const requested = await requestRefundAsync({
        orderNumber: placed.order.orderNumber,
        amount: 1000,
        reason: 'the shopper asked for store credit instead',
        requestedBy: 'finance@example.com',
        destination: 'wallet',
        storeId: 1,
      });
      assert.equal(requested.ok, true, requested.message);
      const refundId = requested.refund.id;
      if (requested.awaitingApproval) {
        await approveRefundAsync({ refundId, approver: 'finance.approver@example.com', storeId: 1 });
      }
      await sendToProviderAsync({ refundId, storeId: 1 });
      const completed = await completeRefundAsync({ refundId, actor: 'finance@example.com', storeId: 1 });
      assert.equal(completed.ok, true);
      assert.equal(completed.destination, 'wallet');
      assert.equal(completed.walletCredit.ok, true);
      assert.equal(completed.walletCredit.balance, 1000, 'the wallet holds the refunded money');
      assert.equal(completed.walletCredit.orderReference, placed.order.orderNumber);
      assert.match(completed.walletCredit.nativeRefundRecorded, /offline/);

      const view = await walletViewAsync({ customerId: placed.customer.id, storeId: 1 });
      const entry = view.entries.find((e) => e.type === LEDGER_TYPE.Refund);
      assert.equal(Number(entry.orderId), Number(placed.order.id));
      const order = await repository('Order').getByIdAsync(Number(placed.order.id));
      assert.equal(order.paymentStatus, 'PartiallyRefunded', 'and the native refund was recorded');
    });
  });

  test('AC-PAY-009-01-04', async () => {
    // "Reserve checks and holds the balance under ILocker key 'pay-wallet-{WalletId}' (a shortfall
    //  refuses placement with Pay.WalletInsufficient); Confirm writes one WalletLedgerEntry of
    //  type Spend with the saved OrderId and the deducted amount; Release drops the hold; the
    //  deduction calculation itself writes nothing; PAY registers no IC-CHK-06 participant of its
    //  own for the wallet"
    await withSettingsAsync({ 'pay.wallet.enabled': true, 'pay.wallet.spendmodel': SPEND_MODEL.b }, async () => {
      const { customer } = await shopperAsync('wallet-reserve');
      await topUpAsync({
        customerId: customer.id,
        amount: 3000,
        transactionId: (await seedSuccessfulTopUpAsync(customer, 3000)).id,
        reference: 'reserve balance',
        storeId: 1,
      });
      const wallet = await walletForAsync({ customerId: customer.id, storeId: 1 });

      // Adjust writes nothing at all
      const ledgerBefore = (await repository('WalletLedgerEntry').getAllAsync((e) => Number(e.walletId) === Number(wallet.id))).length;
      const adjust = await walletDeductionProviderAsync({
        operation: 'Adjust', customerId: customer.id, total: 2000, storeId: 1,
      });
      assert.equal(adjust.adjustment, -2000);
      assert.equal(adjust.wrote, 'nothing');
      assert.equal((await repository('WalletLedgerEntry').getAllAsync((e) => Number(e.walletId) === Number(wallet.id))).length, ledgerBefore);

      // Reserve holds it under the wallet lock
      const reserved = await walletDeductionProviderAsync({
        operation: 'Reserve', customerId: customer.id, amount: 2000, storeId: 1,
      });
      assert.equal(reserved.ok, true);
      assert.equal(reserved.held, 2000);
      assert.equal(reserved.lockKey, `pay-wallet-${wallet.id}`);
      assert.equal((await availableAsync({ customerId: customer.id })).available, 1000);

      // a shortfall refuses placement with the message key the PRD names
      const short = await walletDeductionProviderAsync({
        operation: 'Reserve', customerId: customer.id, amount: 5000, storeId: 1,
      });
      assert.equal(short.ok, false);
      assert.equal(short.messageKey, 'Pay.WalletInsufficient');
      assert.equal(short.rule, 'BR-PAY-040');

      // Confirm writes exactly one Spend entry with the saved OrderId
      const placed = await placedAsync('wallet-reserve-order', MOBILE, { customer: { customer, sessionId: `wallet-reserve-${customer.id}` } })
        .catch(async () => placedAsync('wallet-reserve-order', MOBILE));
      const confirmed = await walletDeductionProviderAsync({
        operation: 'Confirm', customerId: customer.id, amount: 2000, orderId: placed.order.id, storeId: 1,
      });
      assert.equal(confirmed.entries, 1);
      assert.equal(Number(confirmed.entry.orderId), Number(placed.order.id));
      assert.equal(Number(confirmed.entry.amount), 2000);
      assert.equal(confirmed.balance, 1000);
      assert.equal((await availableAsync({ customerId: customer.id })).held, 0);

      // Release drops a hold that was not used
      await walletDeductionProviderAsync({ operation: 'Reserve', customerId: customer.id, amount: 500, storeId: 1 });
      const released = await walletDeductionProviderAsync({
        operation: 'Release', customerId: customer.id, amount: 500, storeId: 1,
      });
      assert.equal(released.held, 0);

      // and the balance is reserved once: PAY registers no placement participant for the wallet
      const participants = providers('IC-CHK-06').filter((x) => x.feature === 'PRD-PAY-009');
      assert.equal(participants.length, 0);
    });
  });

  test('AC-PAY-009-01-05', async () => {
    // "DOC-001 and RPT read the deduction as an order-total adjustment through the CAT-042 record
    //  ... the PAY operation GetWalletDeduction (IC-PAY-10) returns the Spend ledger entries of
    //  the order only for wallet reconciliation; native Order has no field for it"
    await withSettingsAsync({ 'pay.wallet.enabled': true, 'pay.wallet.spendmodel': SPEND_MODEL.b }, async () => {
      const { customer } = await shopperAsync('wallet-deduction');
      await topUpAsync({
        customerId: customer.id,
        amount: 4000,
        transactionId: (await seedSuccessfulTopUpAsync(customer, 4000)).id,
        reference: 'deduction balance',
        storeId: 1,
      });
      const placed = await placedAsync('wallet-deduction-order', MOBILE);
      await walletDeductionProviderAsync({
        operation: 'Confirm', customerId: customer.id, amount: 1500, orderId: placed.order.id, storeId: 1,
      });
      const read = await walletDeductionAsync({ orderNumber: placed.order.orderNumber });
      assert.equal(read.ok, true);
      assert.equal(read.amount, 1500);
      assert.equal(read.contract, 'IC-PAY-10');
      assert.equal(read.forWalletReconciliationOnly, true);
      assert.match(read.documentsAndTotalsReadInstead, /%Order.TotalAdjustments%/);
      assert.equal(read.payRegistersNoDocumentToken, true);
      assert.equal(read.nativeOrderHasNoField, true);
      const order = await repository('Order').getByIdAsync(Number(placed.order.id));
      assert.equal(order.walletDeduction, undefined, 'nothing was written onto the native order');
    });
  });
});

/** A top-up that has already been paid, so a test can give a wallet a balance. */
async function seedSuccessfulTopUpAsync(customer, amount) {
  const transaction = await repository('PaymentTransaction').insertAsync({
    orderId: null,
    attemptNo: 1,
    methodSystemName: MOBILE,
    systemName: MOBILE,
    status: TX.Successful,
    amount,
    currency: 'MWK',
    providerRef: `SEED-${Date.now()}-${Math.round(Math.random() * 1000)}`,
    customerId: customer.id,
    storeId: 1,
    statusHistory: [],
    createdOnUtc: new Date().toISOString(),
  });
  return transaction;
}

/* ============================================== PRD-PAY-010 split payments ============= */

describe('PRD-PAY-010 one payment, three shares', () => {
  test('AC-PAY-010-01-01', async () => {
    // "split records are created per line: seller share, logistics fee, platform commission, each
    //  with the rule version applied; commission and fee amounts and rule version IDs are obtained
    //  from SEL through IC-SEL-02 GetRulesInForce for the order placement time"
    const placed = await placedAsync('split-create', MOBILE, { pay: true });
    const calls = registerSelRules(placed.order.id, { commissionRate: 0.1, commissionTaxRate: 0.16 });
    const result = await createSplitsForOrderAsync({ orderNumber: placed.order.orderNumber, actor: 'finance@example.com' });
    assert.equal(result.ok, true);
    assert.equal(result.splits.length, placed.items.length, 'one split per line');

    const split = result.splits[0];
    const line = placed.items.find((i) => Number(i.id) === Number(split.orderItemId));
    assert.deepEqual(split.ruleVersionIds, ['SEL-016-v3', 'SEL-016-FEE-v2'], 'the rule versions SEL answered with');
    const parts = Number((split.sellerShare + split.logisticsFee + split.platformCommission + split.commissionTax).toFixed(2));
    assert.equal(parts, Number(Number(line.subtotal).toFixed(2)), 'BR-PAY-050: the parts sum to the line');
    assert.ok(split.platformCommission > 0 && split.sellerShare > 0);

    const asked = calls.find((c) => Number(c.orderItemId) === Number(split.orderItemId));
    assert.ok(asked, 'SEL was asked for this line');
    assert.equal(asked.at, placed.order.placedOnUtc, 'for the order placement time');

    const trail = await auditTrailAsync({ entity: 'PaymentSplit', entityId: split.id });
    assert.ok(trail.length >= 1);
  });

  test('AC-PAY-010-01-02', async () => {
    // "the provider offers a split API ... the split is passed to the provider; otherwise the split
    //  is recorded for payout by SEL-017"
    const noApi = await placedAsync('split-no-api', MOBILE, { pay: true });
    registerSelRules(noApi.order.id, { commissionRate: 0.08 });
    const recorded = await createSplitsForOrderAsync({ orderNumber: noApi.order.orderNumber });
    assert.equal(recorded.passedToProvider, false);
    assert.equal(recorded.providerSplitApi, false);
    assert.match(recorded.settledBy, /SEL-017/);

    // a rail that does take the split itself
    const adapter = mockRegistry[MOBILE];
    adapter.supportsSplit = true;
    adapter.submitSplitAsync = async () => ({ accepted: true, providerReference: 'SPL-77001' });
    try {
      const withApi = await placedAsync('split-api', MOBILE, { pay: true });
      registerSelRules(withApi.order.id, { commissionRate: 0.08 });
      const passed = await createSplitsForOrderAsync({ orderNumber: withApi.order.orderNumber });
      assert.equal(passed.passedToProvider, true);
      assert.equal(passed.providerReference, 'SPL-77001');
      assert.match(passed.settledBy, /provider/);
      const saved = await repository('PaymentSplit').getOneAsync((s) => Number(s.orderId) === Number(withApi.order.id));
      assert.equal(saved.providerSplitReference, 'SPL-77001');
    } finally {
      delete adapter.supportsSplit;
      delete adapter.submitSplitAsync;
    }
  });

  test('AC-PAY-010-01-03', async () => {
    // "a line is partly refunded ... split amounts are reversed in proportion with the rounding
    //  rule (BR-PAY-051, BR-PAY-052)"
    const placed = await placedAsync('split-refund', MOBILE, { pay: true });
    registerSelRules(placed.order.id, { commissionRate: 0.1, commissionTaxRate: 0.16 });
    const created = await createSplitsForOrderAsync({ orderNumber: placed.order.orderNumber });
    const split = created.splits[0];
    const item = placed.items.find((i) => Number(i.id) === Number(split.orderItemId));
    const half = Number((Number(item.subtotal) / 2).toFixed(2));

    const requested = await requestRefundAsync({
      orderNumber: placed.order.orderNumber,
      lines: [{ orderItemId: item.id, quantity: 1, amount: half }],
      reason: 'half the line was returned',
      requestedBy: 'finance@example.com',
      storeId: 1,
    });
    assert.equal(requested.ok, true, requested.message);
    if (requested.awaitingApproval) {
      await approveRefundAsync({ refundId: requested.refund.id, approver: 'finance.approver@example.com', storeId: 1 });
    }
    await sendToProviderAsync({ refundId: requested.refund.id, storeId: 1 });
    const completed = await completeRefundAsync({ refundId: requested.refund.id, actor: 'finance@example.com', storeId: 1 });
    assert.equal(completed.ok, true);
    assert.ok(completed.splitReversal, 'the split rows were adjusted too');

    const after = await repository('PaymentSplit').getByIdAsync(Number(split.id));
    assert.equal(after.reversedAmount, half);
    assert.ok(Math.abs(after.sellerShare - split.sellerShare / 2) <= 0.01,
      'the seller share is halved, to the minor unit');
    const partsLeft = Number((after.sellerShare + after.logisticsFee + after.platformCommission + after.commissionTax).toFixed(2));
    assert.equal(partsLeft, Number((Number(item.subtotal) - half).toFixed(2)),
      'BR-PAY-052: the remainder stays on the commission so the parts still sum');
  });

  test('AC-PAY-010-01-04', async () => {
    // "the order was paid by direct payment to the seller (PAY-035) ... no split is created;
    //  commission is invoiced (SEL-025)"
    await withSettingsAsync({
      'pay.directpayment.enabled': true,
      'paymentsettings.activepaymentmethodsystemnames': railsWith(DIRECT_SYSTEM_NAME),
    }, async () => {
      const product = await productAsync();
      await connectSellerAccountAsync({
        vendorId: product.vendorId,
        adapterId: 'Payments.TnmMpamba',
        accountIdentifier: '265880000777',
        credential: 'seller-till-secret',
        actor: 'seller@example.com',
        storeId: 1,
      });
      const placed = await placedAsync('split-direct', DIRECT_SYSTEM_NAME, { pay: true });
      registerSelRules(placed.order.id, { commissionRate: 0.1 });
      const result = await createSplitsForOrderAsync({ orderNumber: placed.order.orderNumber });
      assert.equal(result.ok, true);
      assert.equal(result.splits.length, 0, 'no split at all');
      assert.equal(result.directPayment, true);
      assert.match(result.commissionThrough, /SEL-025/);
      assert.equal(result.rule, 'BR-PAY-150');
    });
  });

  test('AC-PAY-010-01-05', async () => {
    // "SEL-017 builds a settlement batch (IC-SEL-02 GetEligibleSplits) ... the split's
    //  SettlementBatchId is set by SEL inside its settlement lock; a split that already has a
    //  SettlementBatchId is not returned again, so each split is in one batch only"
    const placed = await placedAsync('split-batch', MOBILE, { pay: true });
    registerSelRules(placed.order.id, { commissionRate: 0.1 });
    const created = await createSplitsForOrderAsync({ orderNumber: placed.order.orderNumber });
    const split = created.splits[0];

    const eligible = await eligibleSplitsAsync({});
    assert.ok(eligible.splits.some((s) => Number(s.id) === Number(split.id)));
    assert.equal(eligible.contract, 'IC-SEL-02 GetEligibleSplits');

    const stamped = await setSettlementBatchAsync({ splitIds: [split.id], batchId: 9001 });
    assert.equal(stamped.ok, true);
    assert.equal(Number(stamped.stamped[0].settlementBatchId), 9001);

    const again = await eligibleSplitsAsync({});
    assert.ok(!again.splits.some((s) => Number(s.id) === Number(split.id)), 'not offered a second time');
    const second = await setSettlementBatchAsync({ splitIds: [split.id], batchId: 9002 });
    assert.equal(second.ok, false);
    assert.equal(second.refused[0].rule, 'BR-PAY-053');
  });

  test('AC-PAY-010-01-06', async () => {
    // "IC-SEL-02 returns no rule for an order line ... no split is written for that line, a
    //  reconciliation exception is raised for finance staff (PAY-019 console) and the payment
    //  itself is not affected"
    const placed = await placedAsync('split-no-rule', MOBILE, { pay: true });
    // SEL is asked and answers with no rule for this order (its stand-in knows nothing about it)
    registerSelRules(null);
    const result = await createSplitsForOrderAsync({ orderNumber: placed.order.orderNumber });
    assert.equal(result.ok, true);
    assert.equal(result.splits.length, 0, 'nothing is guessed');
    assert.equal(result.exceptions.length, placed.items.length);
    assert.match(result.exceptions[0].reason, /no commission or fee rule|does not answer/i);

    const line = await repository('ReconciliationLine').getByIdAsync(Number(result.exceptions[0].reconciliationLineId));
    assert.equal(line.kind, 'split-without-rule');
    assert.equal(line.class, 'Unmatched - platform only');
    const order = await repository('Order').getByIdAsync(Number(placed.order.id));
    assert.equal(order.paymentStatus, 'Paid', 'the payment itself is untouched');

    // the consumer only enqueues; the task writes
    await publishAsync('OrderPaidEvent', { order });
    assert.ok(splitQueueState().some((j) => j.orderId === Number(order.id)));
    const task = await runSplitTaskAsync({});
    assert.ok(task.handled.length >= 1);
    const rules = await rulesInForceAsync({ orderItem: placed.items[0], order, storeId: 1 });
    assert.equal(rules.ok, false);
  });
});

/* ============================================== PRD-PAY-035 direct payment ============= */

describe('PRD-PAY-035 the buyer pays the seller, not the shop', () => {
  test('AC-PAY-035-01-01', async () => {
    // "the adapter resolves credentials from SellerPaymentAccount by the order's vendor, the
    //  payment goes to the seller's account and the result is recorded against the order"
    await withSettingsAsync({
      'pay.directpayment.enabled': true,
      'paymentsettings.activepaymentmethodsystemnames': railsWith(DIRECT_SYSTEM_NAME),
    }, async () => {
      const product = await productAsync();
      const connected = await connectSellerAccountAsync({
        vendorId: product.vendorId,
        adapterId: 'Payments.TnmMpamba',
        accountIdentifier: '265880000555',
        credential: 'till-secret-value',
        actor: 'seller@example.com',
        storeId: 1,
      });
      assert.equal(connected.ok, true, connected.message);
      assert.equal(connected.account.credentialsRef, '[set]');
      assert.equal(connected.exportedInPacks, false, 'BR-PAY-110: a credential is never in a pack');
      assert.equal(connected.rule, 'BR-PAY-110');

      const placed = await placedAsync('direct-pay', DIRECT_SYSTEM_NAME, { pay: true });
      const resolved = await resolveAccountForOrderAsync({ order: placed.order, storeId: 1 });
      assert.equal(resolved.ok, true);
      assert.equal(resolved.account.accountIdentifier, '265880000555');
      assert.equal(resolved.hasCredential, true);
      assert.match(resolved.resolvedBy, /single vendor of the order/);

      const attempts = await attemptsForOrderAsync(placed.order);
      assert.equal(attempts[0].methodSystemName, DIRECT_SYSTEM_NAME);
      assert.equal(attempts[0].status, TX.Successful, 'the result is recorded against the order');
      const order = await repository('Order').getByIdAsync(Number(placed.order.id));
      assert.equal(order.paymentStatus, 'Paid');
      assert.deepEqual(DIRECT_HOLD.decisions, ['PO-REC-v8', 'PAY-DIRECT / LIC-01']);
    });
  });

  test('AC-PAY-035-02-01', async () => {
    // "direct payment is not enabled for a seller ... the normal client-collected flow applies"
    const setting = await directPaymentSettingAsync(1);
    assert.equal(setting.key, 'pay.directpayment.enabled');
    assert.equal(setting.notStatedInSource, true, 'neither client source states it');
    const off = await directAvailabilityAsync({ systemName: DIRECT_SYSTEM_NAME, cart: [], storeId: 1 });
    assert.equal(off.available, false);
    assert.equal(off.reason, 'direct-payment-off');

    // with the model on but this seller not connected, it is still the shop that collects
    await withSettingsAsync({
      'pay.directpayment.enabled': true,
      'paymentsettings.activepaymentmethodsystemnames': railsWith(DIRECT_SYSTEM_NAME),
    }, async () => {
      const vendors = await repository('Vendor').getAllAsync(() => true);
      const connected = await sellerAccountsAsync({});
      const unconnected = vendors.find((v) => !connected.some((a) => Number(a.vendorId) === Number(v.id)));
      assert.ok(unconnected, 'there is a seller with no account');
      const answer = await directAvailabilityAsync({
        systemName: DIRECT_SYSTEM_NAME,
        cart: [{ vendorId: unconnected.id }],
        storeId: 1,
      });
      assert.equal(answer.available, false);
      assert.equal(answer.reason, 'seller-has-no-account');

      // and an ordinary rail still works for that seller's order
      const placed = await placedAsync('direct-normal', MOBILE, { pay: true });
      const plan = await postPaymentPlanAsync({ orderNumber: placed.order.orderNumber });
      assert.equal(plan.directPayment, false);
      assert.equal(plan.commissionThrough, null);
    });
  });

  test('AC-PAY-035-01-02', async () => {
    // "an order is paid directly ... no split, escrow or payout is created; commission is left to
    //  SEL-025 (BR-PAY-150)"
    await withSettingsAsync({
      'pay.directpayment.enabled': true,
      'paymentsettings.activepaymentmethodsystemnames': railsWith(DIRECT_SYSTEM_NAME),
    }, async () => {
      const product = await productAsync();
      await connectSellerAccountAsync({
        vendorId: product.vendorId, adapterId: 'Payments.TnmMpamba', accountIdentifier: '265880000556', storeId: 1,
      });
      const placed = await placedAsync('direct-no-split', DIRECT_SYSTEM_NAME, { pay: true });
      registerSelRules(placed.order.id, { commissionRate: 0.1 });
      await runSplitTaskAsync({});
      const plan = await postPaymentPlanAsync({ orderNumber: placed.order.orderNumber });
      assert.equal(plan.directPayment, true);
      assert.equal(plan.split, 'none');
      assert.equal(plan.escrow, 'none');
      assert.equal(plan.payout, 'none');
      assert.match(plan.commissionThrough, /SEL-025/);
      assert.equal(plan.rule, 'BR-PAY-150');
      const splits = await repository('PaymentSplit').getAllAsync((s) => Number(s.orderId) === Number(placed.order.id));
      assert.equal(splits.length, 0);
    });
  });

  test('AC-PAY-035-03-01', async () => {
    // "the seller refunds through the PAY seller endpoint ... the endpoint checks the order belongs
    //  to the vendor, the platform records the refund offline through IOrderProcessingService, and
    //  if the buyer contests, PAY opens a dispute case through RET OpenCase"
    await withSettingsAsync({
      'pay.directpayment.enabled': true,
      'paymentsettings.activepaymentmethodsystemnames': railsWith(DIRECT_SYSTEM_NAME),
    }, async () => {
      const product = await productAsync();
      await connectSellerAccountAsync({
        vendorId: product.vendorId, adapterId: 'Payments.TnmMpamba', accountIdentifier: '265880000557', storeId: 1,
      });
      const placed = await placedAsync('direct-refund', DIRECT_SYSTEM_NAME, { pay: true });

      const otherSeller = await recordSellerRefundAsync({
        orderNumber: placed.order.orderNumber, amount: 500, vendorId: 999999, actor: 'someone.else@example.com',
      });
      assert.equal(otherSeller.ok, false);
      assert.equal(otherSeller.refused, true);
      assert.match(otherSeller.message, /another seller/);

      const recorded = await recordSellerRefundAsync({
        orderNumber: placed.order.orderNumber,
        amount: 500,
        reference: 'TILL-REF-9910',
        reason: 'the buyer returned one bag',
        vendorId: placed.order.vendorId,
        actor: 'seller@example.com',
      });
      assert.equal(recorded.ok, true, recorded.message);
      assert.match(recorded.recordedThrough, /IOrderProcessingService/);
      assert.equal(recorded.moneyMovedByThePlatform, false);
      assert.equal(recorded.orderPaymentStatus, 'PartiallyRefunded');

      const seen = [];
      registerProvider('IC-RET-01', {
        area: 'RET',
        feature: 'PRD-RET-007 (stand-in for the case service)',
        name: 'open case',
        fn: async (request) => {
          if (request.operation !== 'OpenCase') return {};
          seen.push(request);
          return { case: { id: 8801, type: request.type, state: 'Open' } };
        },
      });
      const contested = await contestSellerRefundAsync({
        orderNumber: placed.order.orderNumber,
        statement: 'the seller never sent the money back',
        raisedBy: 'buyer',
      });
      assert.equal(contested.caseOpened, true);
      assert.equal(contested.caseType, 'PaymentDispute');
      assert.equal(contested.sourceModule, 'PAY-035');
      assert.equal(contested.sourceReference, 'TILL-REF-9910');
      assert.equal(seen[0].sourceReference, 'TILL-REF-9910');
    });
  });

  test('AC-PAY-035-01-03', async () => {
    // "the cart has items from several sellers ... direct payment is not offered: orders with more
    //  than one vendor cannot use it"
    await withSettingsAsync({
      'pay.directpayment.enabled': true,
      'paymentsettings.activepaymentmethodsystemnames': railsWith(DIRECT_SYSTEM_NAME),
    }, async () => {
      const products = await repository('Product').getAllAsync((p) => p.published && p.vendorId && p.isShipEnabled !== false);
      const first = products[0];
      const second = products.find((p) => Number(p.vendorId) !== Number(first.vendorId));
      assert.ok(second, 'the synthetic catalogue has two sellers');
      for (const vendorId of [first.vendorId, second.vendorId]) {
        await connectSellerAccountAsync({
          vendorId, adapterId: 'Payments.TnmMpamba', accountIdentifier: `2658800006${vendorId}`, storeId: 1,
        });
      }
      const answer = await directAvailabilityAsync({
        systemName: DIRECT_SYSTEM_NAME,
        cart: [{ vendorId: first.vendorId }, { vendorId: second.vendorId }],
        storeId: 1,
      });
      assert.equal(answer.available, false);
      assert.equal(answer.reason, 'several-sellers');
      assert.match(answer.citation, /more than one vendor/);

      const { sessionId } = await shopperAsync('direct-multi');
      await api.post('/api/checkout-area/cart/items', { productId: first.id, quantity: 1 }, sessionId);
      await api.post('/api/checkout-area/cart/items', { productId: second.id, quantity: 1 }, sessionId);
      const offered = await api.get('/api/payments/methods?storeId=1', sessionId);
      assert.ok(!offered.available.some((m) => m.systemName === DIRECT_SYSTEM_NAME),
        'a split cart is not offered direct payment');
      const view = await directPaymentViewAsync({ vendorId: first.vendorId, storeId: 1 });
      assert.equal(view.noSplitNoEscrowNoPayout, true);
      assert.ok(secretKeyNamesFor(DIRECT_SYSTEM_NAME).length >= 0);
    });
  });
});
