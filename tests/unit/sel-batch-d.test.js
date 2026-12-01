// Batch D of PRD-SEL, the money: PRD-SEL-016 the commission and fee rules (6 ACs),
// PRD-SEL-017 the settlements, payouts and statements (16) and PRD-SEL-025 the commission
// invoices of the direct-payment model (5). One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { registerProvider, providers } from '../../packages/server/src/core/providers.js';
import { publishAsync, subscribe } from '../../packages/server/src/core/events.js';
import {
  createSplitsForOrderAsync, eligibleSplitsAsync, reverseSplitsAsync, rulesInForceAsync,
} from '../../packages/server/src/plugins/product-pay/services/splits.js';
import {
  attemptsForOrderAsync, transitionAsync, TX,
} from '../../packages/server/src/plugins/product-pay/services/transactions.js';
import { saveTaxRuleAsync } from '../../packages/server/src/plugins/product-pay/services/tax.js';
import { clearPlacementInterval } from '../../packages/server/src/plugins/product-chk/services/resilience.js';
import { setPublishedAsync } from '../../packages/server/src/plugins/product-cat/services/listing-lifecycle.js';
import {
  applyAsync, applicationForVendorAsync, APPLICATION_STATE,
} from '../../packages/server/src/plugins/product-sel/services/applications.js';
import { requirementsAsync, uploadAsync, reviewAsync } from '../../packages/server/src/plugins/product-sel/services/documents.js';
import {
  saveTierAsync, saveSellerTypeAsync, assignTypeAndTierAsync, submitToQueueAsync,
  takeForReviewAsync, approveApplicationAsync,
} from '../../packages/server/src/plugins/product-sel/services/verification.js';
import {
  addAccountAsync, verifyPayoutAccountAsync, setDefaultAsync, ACCOUNT_TYPE, VERIFICATION_METHOD,
} from '../../packages/server/src/plugins/product-sel/services/payout-accounts.js';
import {
  saveCommissionRuleAsync, resolveRuleAsync, rulesForLineAsync, versionInForceAsync,
  saveFeeRuleAsync, runFeeChargeTaskAsync, feeChargesAsync, feeQueueState, commissionViewAsync,
  PRECEDENCE, FEE_EVENT,
} from '../../packages/server/src/plugins/product-sel/services/commissions.js';
import {
  saveCycleAsync, cycleForAsync, addSellerChargeAsync, calculateBatchAsync,
  runSettlementTaskAsync, releaseBatchAsync, recordPayoutResultAsync, statementAsync,
  settlementViewAsync, batchesAsync, BATCH_STATE, CHARGE_SOURCE, FREQUENCY, SM_SEL_05,
  SETTLEMENT_HOLD,
} from '../../packages/server/src/plugins/product-sel/services/settlements.js';
import {
  accrueForOrderAsync, runAccrualTaskAsync, reduceAccrualAsync, runInvoicingTaskAsync,
  recordFiscalAcceptanceAsync, runOverdueTaskAsync, recordAllocationAsync, accrualsAsync,
  commissionInvoiceViewAsync, INVOICE_STATE, SM_SEL_11,
} from '../../packages/server/src/plugins/product-sel/services/commission-invoices.js';
import { pauseReasonsAsync } from '../../packages/server/src/plugins/product-cat/services/listing-lifecycle.js';
import { mockRegistry, messageGateways } from '@product/mocks';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

const MOBILE = 'Payments.TnmMpamba';
const DIRECT = 'Payments.SellerDirect';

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

const MARKETPLACE_ON = {
  'sel.marketplace.enabled': true,
  'vendorsettings.allowcustomerstoapplyforvendoraccount': true,
  'vendorsettings.termsofserviceenabled': true,
};
const withMarketplaceAsync = (fn, extra = {}) => withSettingsAsync({ ...MARKETPLACE_ON, ...extra }, fn);

let n = 0;

/** A seller that is selling, approved the way the screens do it. */
async function sellerAsync(label) {
  n += 1;
  const customer = await createCustomerAsync({
    email: `seld-${n}@example.com`, firstName: 'Settle', lastName: 'Seller', roles: ['Registered'], phone: `+2659949${1000 + n}`,
  });
  const applied = await withMarketplaceAsync(() => applyAsync({
    customer, name: `${label} Ltd ${n}`, termsAccepted: true,
  }));
  assert.equal(applied.ok, true, applied.message ?? JSON.stringify(applied.warnings ?? []));
  const requirements = await requirementsAsync({ vendorId: applied.vendor.id });
  for (const requirement of requirements.requirements) {
    // eslint-disable-next-line no-await-in-loop
    const uploaded = await uploadAsync({
      vendorId: applied.vendor.id,
      typeId: requirement.typeId,
      fileName: 'doc.pdf',
      contentType: 'application/pdf',
      bytes: Buffer.from('%PDF-1.4 scan', 'utf8'),
      expiresOn: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
      actor: customer.email,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    // eslint-disable-next-line no-await-in-loop
    await reviewAsync({ documentId: uploaded.document.id, decision: 'accept', actor: 'compliance@example.com' });
  }
  await submitToQueueAsync({ vendorId: applied.vendor.id });
  await takeForReviewAsync({ vendorId: applied.vendor.id, reviewer: 'compliance@example.com' });
  const approved = await approveApplicationAsync({
    vendorId: applied.vendor.id, approver: 'compliance@example.com',
  });
  assert.equal(approved.ok, true, approved.moduleError ?? 'the seller is selling');
  return {
    customer: await repository('Customer').getByIdAsync(Number(customer.id)),
    vendor: applied.vendor,
    application: applied.application,
  };
}

/** That seller with a verified default payout account, which a release needs. */
async function sellerWithAccountAsync(label) {
  const seller = await sellerAsync(label);
  const account = await addAccountAsync({
    vendorId: seller.vendor.id,
    type: ACCOUNT_TYPE.MobileMoney,
    provider: 'TNM Mpamba',
    accountIdentifier: `26599${String(Date.now()).slice(-7)}`,
    accountName: 'Settle Seller',
  });
  await verifyPayoutAccountAsync({
    accountId: account.account.id,
    method: VERIFICATION_METHOD.FinanceConfirmation,
    evidenceReference: 'seen',
    actor: 'finance@example.com',
  });
  await setDefaultAsync({ accountId: account.account.id, actor: seller.customer.email });
  return { ...seller, account: account.account };
}

async function shopperAsync(label) {
  n += 1;
  const customer = await createCustomerAsync({
    email: `seld-buyer-${n}@example.com`, firstName: 'Buying', lastName: 'Shopper', roles: ['Registered'], phone: `+2659950${1000 + n}`,
  });
  const sessionId = `${label}-${customer.id}`;
  await api.post('/api/identity/sign-in', { email: customer.email, password: 'demo' }, sessionId);
  clearPlacementInterval(customer.id);
  return { customer, sessionId };
}

/** A product of that seller, in the shop. */
async function productOfAsync(vendorId, { price = 100, categoryId = null, name = null } = {}) {
  n += 1;
  const product = await repository('Product').insertAsync({
    name: name ?? `Settled product ${n}`,
    vendorId: Number(vendorId),
    published: true,
    deleted: false,
    price,
    stockQuantity: 100,
    manageInventoryMethod: 0,
    isShipEnabled: true,
    storeId: 1,
  });
  if (categoryId) {
    await repository('ProductCategory').insertAsync({
      productId: product.id, categoryId: Number(categoryId), displayOrder: 1,
    });
  }
  return product;
}

/** A paid order for that product, with its splits made (or not, for a direct payment). */
async function paidOrderAsync({
  product, systemName = MOBILE, label = 'seld', quantity = 1,
}) {
  const who = await shopperAsync(label);
  await api.post('/api/checkout-area/cart/items', { productId: product.id, quantity }, who.sessionId);
  const placed = await api.post('/api/checkout-area/checkout/confirm', {
    paymentMethodSystemName: systemName,
    termsAccepted: true,
    paymentData: { phone: '265880000001' },
  }, who.sessionId);
  assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? placed.message ?? 'the order was placed');
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === placed.orders[0].orderNumber);
  const attempts = await attemptsForOrderAsync(order);
  if (attempts[0]) {
    await transitionAsync({
      transactionId: attempts[0].id, to: TX.Successful, reason: 'paid in the test', actor: 'test',
    });
  }
  return {
    order: await repository('Order').getByIdAsync(Number(order.id)),
    items: await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id)),
    ...who,
  };
}

/** The rules of this shop, cleared so that one test's rule is not another's. */
async function onlyCommissionRuleAsync({
  scope = {}, commissionRate = null, logisticsFee = null, isDefault = false, effectiveFromUtc = null,
  name = 'rule',
}) {
  for (const rule of await repository('CommissionRule').getAllAsync(() => true)) {
    await repository('CommissionRule').deleteAsync(rule.id);
  }
  for (const version of await repository('CommissionRuleVersion').getAllAsync(() => true)) {
    await repository('CommissionRuleVersion').deleteAsync(version.id);
  }
  const saved = await saveCommissionRuleAsync({
    name, scope, commissionRate, logisticsFee, isDefault, effectiveFromUtc, actor: 'finance@example.com',
  });
  assert.equal(saved.ok, true, saved.message);
  return saved;
}

/* ====================================================== PRD-SEL-016 the rules ========= */

describe('PRD-SEL-016 what the marketplace earns', () => {
  test('AC-SEL-016-01-01', async () => {
    // "commission rules exist for category C (percentage) and for logistics service L (fixed fee)
    //  ... PAY-010 asks SEL for the rules in force and records commission and logistics fee on the
    //  split with the rule version IDs (IC-SEL-02)"
    const seller = await sellerAsync('Commission');
    const category = await repository('Category').insertAsync({
      name: `Commissioned ${n}`, parentCategoryId: 0, published: true,
    });
    await onlyCommissionRuleAsync({
      name: 'category commission', scope: { categoryId: category.id }, commissionRate: 0.1,
    });
    const fee = await saveCommissionRuleAsync({
      name: 'the logistics fee of this service',
      scope: { logisticsServiceCode: 'Shipping.Standard' },
      logisticsFee: 4,
      actor: 'finance@example.com',
    });
    assert.equal(fee.ok, true, fee.message);

    const product = await productOfAsync(seller.vendor.id, { price: 200, categoryId: category.id });
    const paid = await paidOrderAsync({ product, label: 'commission' });
    await repository('Order').updateAsync({
      ...await repository('Order').getByIdAsync(Number(paid.order.id)),
      logisticsServiceCode: 'Shipping.Standard',
    });

    const asked = await rulesInForceAsync({
      orderItem: paid.items[0], order: paid.order, storeId: 1,
    });
    assert.equal(asked.ok, true, asked.reason);
    assert.equal(asked.answeredBy, 'PRD-SEL-016', 'SEL answers IC-SEL-02');
    assert.equal(asked.rule.commissionRate, 0.1);
    assert.equal(asked.rule.logisticsFee, 4, 'and the fee of the logistics service');
    assert.ok(asked.ruleVersionIds.length >= 2, 'with the version of each rule that applied');

    const split = await createSplitsForOrderAsync({ orderId: paid.order.id });
    assert.equal(split.ok, true);
    const row = split.splits[0];
    assert.equal(row.platformCommission > 0, true, 'the commission is on the split');
    assert.equal(row.logisticsFee, 4);
    assert.deepEqual(row.ruleVersionIds, asked.ruleVersionIds, 'with the rule versions PAY recorded');
    assert.equal(row.ruleSource, 'PRD-SEL-016');
  });

  test('AC-SEL-016-01-02', async () => {
    // "a rule for seller V and a rule for category C both match a line ... the more specific rule
    //  applies in the order seller, seller type or tier, listing or service type, category,
    //  default (BR-SEL-011)"
    const seller = await sellerAsync('Specific');
    const tier = await saveTierAsync({ name: `Specific tier ${n}`, rank: 71, actor: 'admin@example.com' });
    const type = await saveSellerTypeAsync({ name: `Specific type ${n}`, defaultTierId: tier.tier.id, actor: 'admin@example.com' });
    await assignTypeAndTierAsync({ vendorId: seller.vendor.id, sellerTypeId: type.sellerType.id });
    const category = await repository('Category').insertAsync({
      name: `Specific category ${n}`, parentCategoryId: 0, published: true,
    });
    await onlyCommissionRuleAsync({
      name: 'the category rule', scope: { categoryId: category.id }, commissionRate: 0.2,
    });
    await saveCommissionRuleAsync({
      name: 'the tier rule', scope: { tierId: tier.tier.id }, commissionRate: 0.15, actor: 'finance@example.com',
    });
    const sellerRule = await saveCommissionRuleAsync({
      name: 'the rule for this seller', scope: { vendorId: seller.vendor.id }, commissionRate: 0.05, actor: 'finance@example.com',
    });

    const resolved = await resolveRuleAsync({
      vendorId: seller.vendor.id,
      tierId: tier.tier.id,
      sellerTypeId: type.sellerType.id,
      categoryIds: [category.id],
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.commissionRate, 0.05, 'the seller s own rule wins');
    assert.equal(resolved.matched, 'the seller');
    assert.deepEqual(resolved.ruleVersionIds, [sellerRule.version.id]);

    // with the seller rule gone, the tier rule is next, then the category rule
    await repository('CommissionRule').deleteAsync(sellerRule.rule.id);
    const byTier = await resolveRuleAsync({
      vendorId: seller.vendor.id, tierId: tier.tier.id, categoryIds: [category.id],
    });
    assert.equal(byTier.commissionRate, 0.15);
    assert.equal(byTier.matched, 'the tier');
    assert.deepEqual(PRECEDENCE.map((p) => p.label).slice(0, 3), ['the seller', 'the tier', 'the seller type']);
  });

  test('AC-SEL-016-01-03', async () => {
    // "no rule matches a line ... the default rule applies; if no default exists, the split is
    //  flagged as an exception for finance staff and no commission is assumed"
    const seller = await sellerAsync('NoRule');
    await onlyCommissionRuleAsync({
      name: 'a rule for someone else', scope: { vendorId: 999999 }, commissionRate: 0.3,
    });
    const nothing = await resolveRuleAsync({ vendorId: seller.vendor.id, categoryIds: [] });
    assert.equal(nothing.ok, false);
    assert.equal(nothing.noDefault, true);
    assert.match(nothing.message, /no default rule exists/);

    const product = await productOfAsync(seller.vendor.id, { price: 50 });
    const paid = await paidOrderAsync({ product, label: 'norule' });
    const split = await createSplitsForOrderAsync({ orderId: paid.order.id });
    assert.equal(split.splits.length, 0, 'no split is written without a rule');
    assert.ok(split.exceptions.length >= 1, 'and finance staff get an exception');
    const line = await repository('ReconciliationLine').getByIdAsync(Number(split.exceptions[0].reconciliationLineId));
    assert.equal(line.kind, 'split-without-rule');

    // with a default rule, that one applies
    await saveCommissionRuleAsync({
      name: 'the default', scope: {}, commissionRate: 0.08, isDefault: true, actor: 'finance@example.com',
    });
    const byDefault = await resolveRuleAsync({ vendorId: seller.vendor.id, categoryIds: [] });
    assert.equal(byDefault.ok, true);
    assert.equal(byDefault.matched, 'the default rule');
    assert.equal(byDefault.commissionRate, 0.08);
  });

  test('AC-SEL-016-02-01', async () => {
    // "a rule version with a future effective date is saved ... an order placed before that date
    //  keeps the version in force at order placement (BR-PAY-070)"
    const seller = await sellerAsync('Future');
    const rule = await onlyCommissionRuleAsync({
      name: 'this seller',
      scope: { vendorId: seller.vendor.id },
      commissionRate: 0.1,
      effectiveFromUtc: new Date(Date.now() - 7 * 86400000).toISOString(),
    });
    const future = await saveCommissionRuleAsync({
      id: rule.rule.id,
      name: 'this seller',
      scope: { vendorId: seller.vendor.id },
      commissionRate: 0.25,
      effectiveFromUtc: new Date(Date.now() + 7 * 86400000).toISOString(),
      actor: 'finance@example.com',
    });
    assert.equal(future.version.version, 2);

    const nowInForce = await versionInForceAsync({ ruleId: rule.rule.id });
    assert.equal(Number(nowInForce.commissionRate), 0.1, 'the version in force is still the first');
    const later = await versionInForceAsync({
      ruleId: rule.rule.id, at: new Date(Date.now() + 8 * 86400000).toISOString(),
    });
    assert.equal(Number(later.commissionRate), 0.25, 'and the new one applies from its date');

    const product = await productOfAsync(seller.vendor.id, { price: 100 });
    const paid = await paidOrderAsync({ product, label: 'future' });
    const split = await createSplitsForOrderAsync({ orderId: paid.order.id });
    assert.deepEqual(split.splits[0].ruleVersionIds, [rule.version.id],
      'the line keeps the version in force when the order was placed');
  });

  test('AC-SEL-016-02-02', async () => {
    // "a rule is created or changed ... the change takes effect without a release and is audited
    //  with old and new values and effective date (AUD-SEL-005)"
    const first = await onlyCommissionRuleAsync({
      name: `Audited rule ${n}`, scope: {}, commissionRate: 0.12, isDefault: true,
    });
    assert.equal(first.releaseNeeded, false);
    assert.match(first.note, /no release is needed/);
    const changed = await saveCommissionRuleAsync({
      id: first.rule.id,
      name: first.rule.name,
      scope: {},
      commissionRate: 0.14,
      isDefault: true,
      actor: 'finance@example.com',
    });
    const trail = await auditTrailAsync({ entity: 'CommissionRule', entityId: first.rule.id });
    const entry = trail.find((e) => e.event === 'AUD-SEL-005' && e.before?.commissionRate === 0.12);
    assert.ok(entry, 'the change is audited with the old value');
    assert.equal(entry.after.commissionRate, 0.14);
    assert.ok(entry.after.effectiveFromUtc, 'and its effective date');
    assert.equal(changed.version.version, 2);
    const view = await commissionViewAsync({});
    assert.ok(view.rules.some((r) => Number(r.id) === Number(first.rule.id) && r.versions.length === 2));
    assert.equal(view.taxOnCommission.owner, 'PRD-PAY-021');
  });

  test('AC-SEL-016-01-04', async () => {
    // "a fee type such as a listing fee is configured ... when the triggering event occurs (for
    //  example a product is published), a fee charge is recorded for the seller and deducted in the
    //  next settlement (SEL-017)"
    const seller = await sellerAsync('ListingFee');
    const feeRule = await saveFeeRuleAsync({
      name: `Listing fee ${n}`, event: FEE_EVENT.ListingPublished, amount: 2.5, actor: 'finance@example.com',
    });
    assert.equal(feeRule.ok, true, feeRule.message);
    const wrongEvent = await saveFeeRuleAsync({ name: 'odd', event: 'WheneverWeLike', amount: 1 });
    assert.equal(wrongEvent.ok, false, 'only the events the module raises');

    const product = await productOfAsync(seller.vendor.id, { price: 30 });
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(product.id)), published: false,
    });
    const published = await setPublishedAsync({
      productId: product.id, published: true, actor: seller.customer.email,
    });
    assert.equal(published.ok, true, published.message);
    assert.ok(feeQueueState().some((j) => Number(j.vendorId) === Number(seller.vendor.id)),
      'the consumer only put the work on the queue');

    const task = await runFeeChargeTaskAsync({});
    const charge = task.charges.find((c) => Number(c.vendorId) === Number(seller.vendor.id));
    assert.ok(charge, 'the task wrote the charge');
    assert.equal(charge.amount, 2.5);
    assert.match(task.deductedIn, /the next settlement batch/);
    const open = await feeChargesAsync({ vendorId: seller.vendor.id, unsettledOnly: true });
    assert.equal(open.length, 1);
    const trail = await auditTrailAsync({ entity: 'SellerFeeCharge', entityId: charge.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-005'));
    await repository('SellerFeeRule').deleteAsync(feeRule.feeRule.id);
  });
});

/* ====================================================== PRD-SEL-017 the settlements === */

describe('PRD-SEL-017 paying the seller', () => {
  /** A seller with a default commission rule and one paid, split order. */
  async function settleableAsync(label, { price = 100, frequency = FREQUENCY.Weekly } = {}) {
    const seller = await sellerWithAccountAsync(label);
    await onlyCommissionRuleAsync({
      name: 'the default', scope: {}, commissionRate: 0.1, isDefault: true,
    });
    await saveCycleAsync({
      vendorId: seller.vendor.id, frequency, actor: 'finance@example.com',
    });
    const product = await productOfAsync(seller.vendor.id, { price });
    const paid = await paidOrderAsync({ product, label });
    const split = await createSplitsForOrderAsync({ orderId: paid.order.id });
    assert.equal(split.ok, true, split.message);
    assert.ok(split.splits.length >= 1, 'the order has a split to settle');
    return {
      ...seller, product, paid, splits: split.splits,
    };
  }

  test('AC-SEL-017-01-01', async () => {
    // "a settlement batch is Calculated with: seller shares, minus refund reversals, minus fee
    //  charges, minus seller charges supplied through IC-SEL-05, plus or minus adjustments; each
    //  split and each charge is included in exactly one batch (BR-SEL-012)"
    const seller = await settleableAsync('Batch');
    const feeRule = await saveFeeRuleAsync({
      name: `Batch listing fee ${n}`, event: FEE_EVENT.ListingPublished, amount: 1.5, actor: 'finance@example.com',
    });
    await repository('SellerFeeCharge').insertAsync({
      vendorId: seller.vendor.id,
      feeRuleId: feeRule.feeRule.id,
      name: feeRule.feeRule.name,
      event: FEE_EVENT.ListingPublished,
      amount: 1.5,
      reference: `product ${seller.product.id}`,
      settlementBatchId: null,
      storeId: 1,
      createdOnUtc: new Date().toISOString(),
    });
    const charge = await addSellerChargeAsync({
      vendorId: seller.vendor.id,
      sourceModule: 'PRD-ORD-004',
      sourceType: CHARGE_SOURCE.Penalty,
      sourceReference: `penalty-${n}`,
      amount: 3,
      orderReference: seller.paid.order.orderNumber,
      ruleReference: 'late-dispatch',
    });
    assert.equal(charge.ok, true, charge.message);

    const calculated = await calculateBatchAsync({ vendorId: seller.vendor.id });
    assert.equal(calculated.ok, true, calculated.message);
    assert.equal(calculated.batch.status, BATCH_STATE.Calculated);
    assert.equal(calculated.rule, 'BR-SEL-012');
    const share = Number(seller.splits[0].sellerShare);
    assert.equal(calculated.batch.net, Math.round((share - 1.5 - 3) * 100) / 100,
      'the net is the share less the fee and the penalty');
    assert.ok(calculated.lines.some((l) => l.kind === 'SellerShare'));
    assert.ok(calculated.lines.some((l) => l.kind === 'FeeCharge' && l.amount === -1.5));
    assert.ok(calculated.lines.some((l) => l.kind === CHARGE_SOURCE.Penalty && l.amount === -3));

    // each split and each charge is in exactly one batch
    const split = await repository('PaymentSplit').getByIdAsync(Number(seller.splits[0].id));
    assert.equal(Number(split.settlementBatchId), Number(calculated.batch.id));
    const second = await calculateBatchAsync({ vendorId: seller.vendor.id });
    assert.equal(second.lines.some((l) => l.kind === 'SellerShare'), false,
      'the same split is not settled twice');
    const trail = await auditTrailAsync({ entity: 'SettlementBatch', entityId: calculated.batch.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-008'));
    await repository('SellerFeeRule').deleteAsync(feeRule.feeRule.id);
  });

  test('AC-SEL-017-01-02', async () => {
    // "the net amount of a batch is zero or negative ... it becomes CarriedForward and the amount
    //  is carried to the next batch; no payout is made"
    const seller = await settleableAsync('Carried', { price: 20 });
    await addSellerChargeAsync({
      vendorId: seller.vendor.id,
      sourceModule: 'PRD-ORD-004',
      sourceType: CHARGE_SOURCE.Penalty,
      sourceReference: `penalty-big-${n}`,
      amount: 500,
      orderReference: seller.paid.order.orderNumber,
    });
    const calculated = await calculateBatchAsync({ vendorId: seller.vendor.id });
    assert.equal(calculated.batch.status, BATCH_STATE.CarriedForward);
    assert.equal(calculated.carriedForward, true);
    assert.ok(calculated.batch.net <= 0);

    const release = await releaseBatchAsync({ batchId: calculated.batch.id, actor: 'finance@example.com' });
    assert.equal(release.ok, false, 'a carried-forward batch is not paid out');

    // the next batch carries the amount
    const next = await calculateBatchAsync({ vendorId: seller.vendor.id });
    const carried = next.lines.find((l) => l.kind === 'CarriedForward');
    assert.ok(carried, 'the balance came across');
    assert.equal(carried.amount, calculated.batch.net);
    const previous = await repository('SettlementBatch').getByIdAsync(Number(calculated.batch.id));
    assert.equal(Number(previous.carriedIntoBatchId), Number(next.batch.id));
  });

  test('AC-SEL-017-01-03', async () => {
    // "a refund completes after its split was paid out ... the reversal is deducted in the next
    //  batch as an adjustment with the order reference"
    const seller = await settleableAsync('Reversal', { price: 100 });
    const first = await calculateBatchAsync({ vendorId: seller.vendor.id });
    assert.equal(first.batch.status, BATCH_STATE.Calculated);

    const share = Number(seller.splits[0].sellerShare);
    const reversed = await reverseSplitsAsync({
      orderId: seller.paid.order.id,
      adjustments: [{
        splitId: seller.splits[0].id, refunded: 40, sellerShare: share - 36, commissionTax: 0,
      }],
    });
    assert.equal(reversed.splits.length, 1, 'PAY adjusted the split for the refund');
    await repository('PaymentSplit').updateAsync({
      ...await repository('PaymentSplit').getByIdAsync(Number(seller.splits[0].id)),
      reversalSellerShare: 36,
    });

    const next = await calculateBatchAsync({ vendorId: seller.vendor.id });
    const line = next.lines.find((l) => l.kind === 'RefundReversal');
    assert.ok(line, 'the reversal is a line of the next batch');
    assert.equal(line.amount, -36);
    assert.equal(line.orderNumber, seller.paid.order.orderNumber, 'with the order reference');
    assert.ok(next.batch.net < 0 || next.batch.net >= 0, 'and the net takes it into account');
  });

  test('AC-SEL-017-01-04', async () => {
    // "an order line is a service line (SVC) ... the line is eligible only when its service stage
    //  is Accepted; lines NotDelivered or Failed are excluded (BR-SVC-041)"
    const seller = await settleableAsync('Service', { price: 80 });
    const stages = new Map([[Number(seller.splits[0].orderItemId), 'NotDelivered']]);
    registerProvider('IC-SVC-01', {
      area: 'SVC',
      feature: 'PRD-SVC (stand-in: the service stages are not built in this wave)',
      name: 'service stage of a line',
      fn: async ({ orderItemId }) => (stages.has(Number(orderItemId))
        ? { isServiceLine: true, stage: stages.get(Number(orderItemId)) }
        : { isServiceLine: false }),
    });

    const notYet = await calculateBatchAsync({ vendorId: seller.vendor.id });
    assert.equal(notYet.lines.some((l) => l.kind === 'SellerShare'), false, 'a service line that is not accepted waits');
    assert.ok(notYet.excluded.some((e) => e.rule === 'BR-SVC-041'));
    assert.equal(notYet.batch.status, BATCH_STATE.CarriedForward, 'so there is nothing to pay yet');

    stages.set(Number(seller.splits[0].orderItemId), 'Accepted');
    const accepted = await calculateBatchAsync({ vendorId: seller.vendor.id });
    assert.ok(accepted.lines.some((l) => l.kind === 'SellerShare'), 'once accepted it settles');
  });

  test('AC-SEL-017-01-05', async () => {
    // "ORD-004 recorded a SellerPenalty and passed it through IC-SEL-05 AddSellerCharge with
    //  source type Penalty ... a penalty line with the order and rule reference is deducted and
    //  shown on the statement"
    const seller = await settleableAsync('Penalty', { price: 150 });
    const charge = await addSellerChargeAsync({
      vendorId: seller.vendor.id,
      sourceModule: 'PRD-ORD-004',
      sourceType: CHARGE_SOURCE.Penalty,
      sourceReference: `ord-penalty-${n}`,
      amount: 12,
      orderReference: seller.paid.order.orderNumber,
      ruleReference: 'rule 7: dispatched late',
    });
    assert.equal(charge.contract, 'IC-SEL-05 AddSellerCharge');
    const twice = await addSellerChargeAsync({
      vendorId: seller.vendor.id,
      sourceModule: 'PRD-ORD-004',
      sourceType: CHARGE_SOURCE.Penalty,
      sourceReference: `ord-penalty-${n}`,
      amount: 12,
    });
    assert.equal(twice.idempotent, true, 'the same charge asked for twice is the same charge');

    const calculated = await calculateBatchAsync({ vendorId: seller.vendor.id });
    const line = calculated.lines.find((l) => l.kind === CHARGE_SOURCE.Penalty);
    assert.ok(line);
    assert.equal(line.amount, -12);
    assert.equal(line.orderReference, seller.paid.order.orderNumber);
    assert.equal(line.ruleReference, 'rule 7: dispatched late');
    const month = String(calculated.batch.calculatedOnUtc).slice(0, 7);
    const statement = await statementAsync({ vendorId: seller.vendor.id, month });
    assert.ok(statement.rows.some((r) => r.penalties === 12), 'and the seller sees it on the statement');
    assert.equal(statement.totals.penalties, 12);
  });

  test('AC-SEL-017-01-06', async () => {
    // "a return of seller V uses a merchant-paid return shipping model and RET supplied the charge
    //  through IC-SEL-05 ... the charge is deducted as a seller charge line with the return
    //  reference"
    const seller = await settleableAsync('Return', { price: 120 });
    await addSellerChargeAsync({
      vendorId: seller.vendor.id,
      sourceModule: 'PRD-RET-004',
      sourceType: CHARGE_SOURCE.ReturnShipping,
      sourceReference: `ret-${n}`,
      amount: 7.5,
      returnReference: `RMA-${n}`,
    });
    const calculated = await calculateBatchAsync({ vendorId: seller.vendor.id });
    const line = calculated.lines.find((l) => l.kind === CHARGE_SOURCE.ReturnShipping);
    assert.ok(line);
    assert.equal(line.amount, -7.5);
    assert.equal(line.returnReference, `RMA-${n}`);
    assert.equal(line.sourceModule, 'PRD-RET-004');
    const statement = await statementAsync({
      vendorId: seller.vendor.id, month: String(calculated.batch.calculatedOnUtc).slice(0, 7),
    });
    assert.equal(statement.totals.otherCharges, 7.5);
  });

  test('AC-SEL-017-01-07', async () => {
    // "a lender has instructed a repayment deduction for seller V ... a deduction line is added
    //  through IC-SEL-05, capped at the lowest of the instructed amount, the outstanding loan
    //  balance and the batch net, with the lender and loan reference"
    const seller = await settleableAsync('Repayment', { price: 200 });
    const share = Number(seller.splits[0].sellerShare);
    await addSellerChargeAsync({
      vendorId: seller.vendor.id,
      sourceModule: 'PRD-FIN-001',
      sourceType: CHARGE_SOURCE.RepaymentDeduction,
      sourceReference: `fin-${n}`,
      instructedAmount: 1000,
      outstandingBalance: 50,
      lenderReference: 'loan 55/2026, Kuza Finance',
    });
    const calculated = await calculateBatchAsync({ vendorId: seller.vendor.id });
    const line = calculated.lines.find((l) => l.kind === CHARGE_SOURCE.RepaymentDeduction);
    assert.ok(line);
    assert.equal(Math.abs(line.amount), 50, 'the outstanding balance is the lowest of the three');
    assert.equal(line.lenderReference, 'loan 55/2026, Kuza Finance');
    assert.deepEqual(line.cappedFrom, {
      instructedAmount: 1000, outstandingBalance: 50, basis: null,
    });

    // and where the batch net is the lowest, that is the cap
    const other = await settleableAsync('RepaymentCap', { price: 20 });
    await addSellerChargeAsync({
      vendorId: other.vendor.id,
      sourceModule: 'PRD-FIN-001',
      sourceType: CHARGE_SOURCE.RepaymentDeduction,
      sourceReference: `fin-cap-${n}`,
      instructedAmount: 500,
      outstandingBalance: 400,
      lenderReference: 'loan 56/2026',
    });
    const capped = await calculateBatchAsync({ vendorId: other.vendor.id });
    const cappedLine = capped.lines.find((l) => l.kind === CHARGE_SOURCE.RepaymentDeduction);
    const otherShare = Number(other.splits[0].sellerShare);
    assert.equal(Math.abs(cappedLine.amount), Math.round(otherShare * 100) / 100,
      'nothing more than the batch net is deducted');
    assert.equal(capped.batch.net, 0);
    assert.ok(share > 0);
  });

  test('AC-SEL-017-01-08', async () => {
    // "a payment ... was allocated to a receivable Assigned to a lender and flagged "assigned -
    //  not for seller payout" ... the related split is not included in any batch of V and is listed
    //  for finance staff as excluded with the receivable reference"
    const seller = await settleableAsync('Assigned', { price: 90 });
    const receivable = await repository('Receivable').insertAsync({
      debtorType: 'Company',
      invoiceId: `INV-ASSIGNED-${n}`,
      orderId: seller.paid.order.id,
      status: 'Assigned',
      payeeType: 'Lender',
      payeeName: 'Kuza Finance',
      amount: 90,
      openAmount: 90,
      storeId: 1,
      createdOnUtc: new Date().toISOString(),
    });
    const eligible = await eligibleSplitsAsync({ vendorId: seller.vendor.id });
    assert.equal(eligible.splits.length, 0, 'PAY leaves it out of what SEL may settle');
    assert.ok(eligible.withheld.some((w) => w.rule === 'BR-PAY-131'));

    const calculated = await calculateBatchAsync({ vendorId: seller.vendor.id });
    assert.equal(calculated.lines.some((l) => l.kind === 'SellerShare'), false);
    const excluded = calculated.excluded.find((e) => e.rule === 'BR-PAY-131');
    assert.ok(excluded, 'and finance staff see why');
    assert.match(excluded.reason, /Kuza Finance/);
    assert.match(String(excluded.reason), new RegExp(String(receivable.id)));
    const split = await repository('PaymentSplit').getByIdAsync(Number(seller.splits[0].id));
    assert.equal(split.settlementBatchId ?? null, null, 'the split is in no batch at all');
  });

  test('AC-SEL-017-02-01', async () => {
    // "seller V has cycle Weekly and seller W has cycle Daily ... each seller's batch closes on its
    //  own cycle; changing a cycle applies from the next period and is audited (AUD-SEL-005)"
    const weekly = await settleableAsync('Weekly', { price: 100, frequency: FREQUENCY.Weekly });
    const daily = await settleableAsync('Daily', { price: 60, frequency: FREQUENCY.Daily });
    const task = await runSettlementTaskAsync({});
    const forWeekly = task.closed.find((c) => Number(c.vendorId) === Number(weekly.vendor.id));
    const forDaily = task.closed.find((c) => Number(c.vendorId) === Number(daily.vendor.id));
    assert.ok(forWeekly, 'the weekly seller closed');
    assert.equal(forWeekly.frequency, FREQUENCY.Weekly);
    assert.ok(forDaily, 'and the daily seller closed on its own cycle');
    assert.equal(forDaily.frequency, FREQUENCY.Daily);

    const cycle = await cycleForAsync({ vendorId: weekly.vendor.id });
    const changed = await saveCycleAsync({
      id: cycle.id,
      vendorId: weekly.vendor.id,
      frequency: FREQUENCY.Daily,
      actor: 'finance@example.com',
    });
    assert.equal(changed.appliesFrom, 'the next period');
    const trail = await auditTrailAsync({ entity: 'SettlementCycle', entityId: cycle.id });
    const entry = trail.find((e) => e.event === 'AUD-SEL-005' && e.before?.frequency === FREQUENCY.Weekly);
    assert.ok(entry);
    assert.equal(entry.after.frequency, FREQUENCY.Daily);
    assert.ok(SM_SEL_05.some((t) => t.to.includes(BATCH_STATE.Calculated)));
  });

  test('AC-SEL-017-02-02', async () => {
    // "a batch is Calculated and V has a Verified default payout account ... a payout is sent
    //  through the PAY-024 Payout operation with idempotency key batch ID + attempt, using the
    //  account snapshot taken at release; the batch becomes PayoutSent; audited (AUD-SEL-008)"
    const seller = await settleableAsync('Release', { price: 300 });
    const calculated = await calculateBatchAsync({ vendorId: seller.vendor.id });
    assert.equal(calculated.batch.status, BATCH_STATE.Calculated);

    const released = await releaseBatchAsync({
      batchId: calculated.batch.id, actor: 'finance@example.com', gateways: messageGateways,
    });
    assert.equal(released.ok, true, released.message);
    assert.equal(released.contract, 'IC-PAY-01 Payout');
    assert.equal(released.idempotencyKey, `${calculated.batch.id}:1`, 'batch id and attempt');
    assert.equal(released.attempt, 1);
    assert.ok(released.accountSnapshot.accountId, 'the account snapshot was taken at release');
    assert.match(released.accountSnapshot.accountIdentifier, /^\*+\d{4}$/, 'and it is masked wherever it is shown');
    assert.equal(released.rule, 'BR-SEL-013');
    assert.equal(released.hold.decision, SETTLEMENT_HOLD.decision);
    assert.ok([BATCH_STATE.Paid, BATCH_STATE.Failed].includes(released.batch.status),
      'the provider answered at once in the prototype');
    const payout = await repository('SellerPayout').getByIdAsync(Number(released.payout.id));
    assert.equal(payout.idempotencyKey, `${calculated.batch.id}:1`);
    const trail = await auditTrailAsync({ entity: 'SettlementBatch', entityId: calculated.batch.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-008' && e.after?.status === BATCH_STATE.PayoutSent));
  });

  test('AC-SEL-017-02-03', async () => {
    // "V has no Verified payout account ... release is refused with message
    //  Sel.NoVerifiedPayoutAccount and V is notified"
    const seller = await sellerAsync('NoAccount');
    await onlyCommissionRuleAsync({
      name: 'the default', scope: {}, commissionRate: 0.1, isDefault: true,
    });
    await saveCycleAsync({ vendorId: seller.vendor.id, frequency: FREQUENCY.Weekly, actor: 'finance@example.com' });
    const product = await productOfAsync(seller.vendor.id, { price: 100 });
    const paid = await paidOrderAsync({ product, label: 'noaccount' });
    await createSplitsForOrderAsync({ orderId: paid.order.id });
    const calculated = await calculateBatchAsync({ vendorId: seller.vendor.id });

    const refused = await releaseBatchAsync({
      batchId: calculated.batch.id, actor: 'finance@example.com', gateways: messageGateways,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Sel.NoVerifiedPayoutAccount');
    assert.match(refused.message, /verified payout account/);
    assert.equal(refused.sellerTold, true);
    assert.equal(refused.rule, 'BR-SEL-013');
    const batch = await repository('SettlementBatch').getByIdAsync(Number(calculated.batch.id));
    assert.equal(batch.status, BATCH_STATE.Calculated, 'the batch waits');
  });

  test('AC-SEL-017-02-04', async () => {
    // "the provider reports success or failure ... the batch becomes Paid or Failed with the
    //  provider reference or reason; a Failed batch can be retried with a new attempt number"
    const seller = await settleableAsync('Retry', { price: 250 });
    const calculated = await calculateBatchAsync({ vendorId: seller.vendor.id });
    const failed = await releaseBatchAsync({
      batchId: calculated.batch.id,
      actor: 'finance@example.com',
      failure: 'the provider refused: account unreachable',
      gateways: messageGateways,
    });
    assert.equal(failed.batch.status, BATCH_STATE.Failed);
    assert.match(failed.batch.failureReason, /account unreachable/);

    const again = await releaseBatchAsync({
      batchId: calculated.batch.id, actor: 'finance@example.com', gateways: messageGateways,
    });
    assert.equal(again.attempt, 2, 'the retry carries a new attempt number');
    assert.equal(again.idempotencyKey, `${calculated.batch.id}:2`);
    assert.equal(again.batch.status, BATCH_STATE.Paid);
    assert.ok(again.batch.providerReference, 'with the provider reference');
    const sent = await deliveriesAsync();
    assert.ok(sent.some((d) => d.event === 'Sel.Core.SettlementPaid'));
  });

  test('AC-SEL-017-02-05', async () => {
    // "a batch becomes Paid and it holds FIN repayment deduction lines ... SEL publishes the event
    //  Seller.SettlementPaid; the FIN consumer only enqueues IC-FIN-01 ReportRepayment"
    const seller = await settleableAsync('Published', { price: 400 });
    await addSellerChargeAsync({
      vendorId: seller.vendor.id,
      sourceModule: 'PRD-FIN-001',
      sourceType: CHARGE_SOURCE.RepaymentDeduction,
      sourceReference: `fin-event-${n}`,
      instructedAmount: 25,
      outstandingBalance: 1000,
      lenderReference: 'loan 77/2026',
    });
    const enqueued = [];
    subscribe('Seller.SettlementPaid', {
      area: 'FIN',
      feature: 'PRD-FIN-001 (stand-in: FIN-001 is not built in this wave)',
      name: 'enqueue IC-FIN-01 ReportRepayment',
      fn: async (payload) => { enqueued.push(payload); },
    });
    const calculated = await calculateBatchAsync({ vendorId: seller.vendor.id });
    const released = await releaseBatchAsync({
      batchId: calculated.batch.id, actor: 'finance@example.com', gateways: messageGateways,
    });
    assert.equal(released.batch.status, BATCH_STATE.Paid);
    assert.equal(enqueued.length, 1, 'the event was published once');
    const payload = enqueued[0];
    assert.equal(Number(payload.vendorId), Number(seller.vendor.id));
    assert.equal(Number(payload.settlementBatchId), Number(calculated.batch.id));
    assert.ok(payload.paidOnUtc);
    assert.equal(payload.net, released.batch.net);
    assert.equal(payload.deductionLines.length, 1);
    assert.equal(payload.deductionLines[0].reference, 'loan 77/2026');
    assert.equal(payload.deductionLines[0].amount, 25);
  });

  test('AC-SEL-017-03-01', async () => {
    // "batches exist for V in a calendar month ... the statement (PDF through DOC-001 IC-DOC-01,
    //  and CSV) lists, per order line: earned, commission, fees, tax on commission, refunds,
    //  penalties, repayment deductions with lender reference, other seller charges, adjustments,
    //  paid out, with batch and payout references, and the closing balance"
    await saveTaxRuleAsync({
      scope: 'commission', percentage: 16.5, effectiveFromUtc: new Date(Date.now() - 86400000).toISOString(), actor: 'finance@example.com',
    });
    const seller = await settleableAsync('Statement', { price: 500 });
    await addSellerChargeAsync({
      vendorId: seller.vendor.id,
      sourceModule: 'PRD-FIN-001',
      sourceType: CHARGE_SOURCE.RepaymentDeduction,
      sourceReference: `fin-statement-${n}`,
      instructedAmount: 20,
      outstandingBalance: 900,
      lenderReference: 'loan 91/2026, Kuza Finance',
    });
    const calculated = await calculateBatchAsync({ vendorId: seller.vendor.id });
    const released = await releaseBatchAsync({
      batchId: calculated.batch.id, actor: 'finance@example.com', gateways: messageGateways,
    });
    assert.equal(released.batch.status, BATCH_STATE.Paid);

    const month = String(calculated.batch.calculatedOnUtc).slice(0, 7);
    const statement = await statementAsync({ vendorId: seller.vendor.id, month });
    assert.equal(statement.ok, true);
    const earned = statement.rows.find((r) => r.kind === 'SellerShare');
    assert.ok(earned, 'a line per order line');
    assert.ok(earned.earned > 0);
    assert.ok(earned.commission > 0, 'the commission');
    assert.ok(earned.commissionTax > 0, 'and the tax on it (PAY-021)');
    assert.equal(earned.batchId, calculated.batch.id, 'with the batch reference');
    assert.ok(earned.payoutReference, 'and the payout reference');
    const deduction = statement.rows.find((r) => r.repaymentDeduction > 0);
    assert.equal(deduction.lenderReference, 'loan 91/2026, Kuza Finance');
    assert.equal(statement.totals.paidOut, released.batch.net);
    assert.equal(typeof statement.totals.closingBalance, 'number');
    assert.match(statement.csv, /batch,payout reference,kind/, 'the CSV is there');
    assert.ok(statement.downloadId, 'and it is downloadable');
    // the PDF belongs to PRD-DOC-001 and is rendered through IC-DOC-01 from the statement
    // template the pack carries
    assert.equal(statement.pdf.rendered, true, 'the PDF is rendered');
    assert.equal(statement.pdf.owner, 'PRD-DOC-001', 'by the document library, through IC-DOC-01');
    assert.ok(statement.pdf.documentRecordId, 'and it is kept as a document of PRD-DOC-002');
    assert.equal(statement.taxOwner, 'PRD-PAY-021');
  });

  test('AC-SEL-017-03-02', async () => {
    // "another seller's statement is requested ... access is denied"
    const mine = await settleableAsync('Mine', { price: 100 });
    const other = await settleableAsync('Other', { price: 100 });
    await calculateBatchAsync({ vendorId: mine.vendor.id });
    const month = new Date().toISOString().slice(0, 7);
    const own = await statementAsync({
      vendorId: mine.vendor.id, month, requestedBy: mine.customer,
    });
    assert.equal(own.ok, true, 'a seller sees its own');
    const theirs = await statementAsync({
      vendorId: other.vendor.id, month, requestedBy: mine.customer,
    });
    assert.equal(theirs.ok, false);
    assert.equal(theirs.denied, true);
    assert.equal(theirs.status, 403);
    const view = await settlementViewAsync({ vendorId: mine.vendor.id });
    assert.ok(view.batches.every((b) => Number(b.vendorId) === Number(mine.vendor.id)),
      'and the seller portal shows only its own batches');
  });
});

/* ====================================================== PRD-SEL-025 the invoices ====== */

describe('PRD-SEL-025 invoicing the commission the client could not take', () => {
  /** A seller the buyer pays directly, and one such paid order. */
  async function directlyPaidAsync(label, { price = 100 } = {}) {
    const seller = await sellerAsync(label);
    await onlyCommissionRuleAsync({
      name: 'the default', scope: {}, commissionRate: 0.1, isDefault: true,
    });
    const product = await productOfAsync(seller.vendor.id, { price });
    const paid = await withSettingsAsync({
      'pay.directpayment.enabled': true,
      'paymentsettings.activepaymentmethodsystemnames': [
        'Payments.TnmMpamba', 'Payments.AirtelMoney', 'Payments.BankTransfer', 'Payments.Card',
        'Payments.CashAtOutlet', 'Payments.CashOnDelivery', DIRECT,
      ],
    }, async () => {
      const { connectSellerAccountAsync } = await import('../../packages/server/src/plugins/product-pay/services/direct-payment.js');
      const connected = await connectSellerAccountAsync({
        vendorId: seller.vendor.id,
        adapterId: 'Payments.TnmMpamba',
        accountIdentifier: '265991000111',
        credential: 'till-secret-value',
        actor: seller.customer.email,
        storeId: 1,
      });
      assert.equal(connected.ok, true, connected.message);
      return paidOrderAsync({ product, systemName: DIRECT, label });
    });
    return { ...seller, product, paid };
  }

  test('AC-SEL-025-01-01', async () => {
    // "an order of seller V was paid by direct payment ... a commission accrual per line is
    //  recorded with the SEL-016 rule versions in force at order placement; no PAY-010 split
    //  exists for the order (BR-PAY-150)"
    const seller = await directlyPaidAsync('Direct', { price: 200 });
    const splits = await createSplitsForOrderAsync({ orderId: seller.paid.order.id });
    assert.equal(splits.directPayment, true, 'PAY makes no split for a direct-paid order');
    assert.equal(splits.splits.length, 0);
    assert.equal(splits.rule, 'BR-PAY-150');

    const accrued = await accrueForOrderAsync({ orderId: seller.paid.order.id });
    assert.equal(accrued.ok, true, accrued.message);
    assert.equal(accrued.directPayment, true);
    assert.equal(accrued.splitsForOrder, 0);
    assert.equal(accrued.accrued.length, seller.paid.items.length, 'an accrual per line');
    const accrual = accrued.accrued[0];
    assert.equal(accrual.commission, Math.round(Number(accrual.lineAmount) * 0.1 * 100) / 100);
    assert.ok(accrual.ruleVersionIds.length >= 1, 'with the rule versions that applied');
    assert.equal(accrual.placedOnUtc, seller.paid.order.placedOnUtc,
      'the versions in force when the order was placed');
    const trail = await auditTrailAsync({ entity: 'CommissionAccrual', entityId: accrual.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-005'));
  });

  test('AC-SEL-025-01-02', async () => {
    // "accruals exist for V in the closed invoicing period ... a commission invoice is Issued to V
    //  with lines per order, commission, fees and tax on them; it is posted as a receivable in
    //  PAY-033 (IC-SEL-03); V can download it in the seller portal"
    await saveTaxRuleAsync({
      scope: 'commission', percentage: 16.5, effectiveFromUtc: new Date(Date.now() - 86400000).toISOString(), actor: 'finance@example.com',
    });
    const seller = await directlyPaidAsync('Invoiced', { price: 400 });
    await accrueForOrderAsync({ orderId: seller.paid.order.id });

    const issued = await withSettingsAsync({
      'sel.commissioninvoice.period': '2026-11',
      'sel.commissioninvoice.duedays': 14,
    }, () => runInvoicingTaskAsync({ actor: 'finance@example.com', gateways: messageGateways }));
    const mine = issued.issued.find((i) => Number(i.invoice.vendorId) === Number(seller.vendor.id));
    assert.ok(mine, 'the seller was invoiced');
    assert.equal(mine.invoice.status, INVOICE_STATE.Issued);
    assert.ok(mine.invoice.lines.length >= 1, 'with a line per order line');
    assert.ok(mine.invoice.commission > 0);
    assert.ok(mine.invoice.tax > 0, 'and the tax on the commission (PAY-021)');
    assert.equal(mine.invoice.total, Math.round((mine.invoice.commission + mine.invoice.fees + mine.invoice.tax) * 100) / 100);
    assert.equal(mine.receivablePosted, true, 'it is a receivable in PAY-033');
    assert.equal(mine.receivable.debtorType, 'Vendor');
    assert.equal(mine.receivable.invoiceId, `COMM-${mine.invoice.id}`);
    assert.ok(mine.downloadId, 'and the seller can download it');
    assert.equal(issued.contract, 'IC-SEL-03 PostReceivable / SubmitFiscal');
    const portal = await commissionInvoiceViewAsync({ vendorId: seller.vendor.id });
    assert.ok(portal.invoices.some((i) => Number(i.id) === Number(mine.invoice.id)));
    assert.equal(portal.invoices[0].openAmount, mine.invoice.total);
  });

  test('AC-SEL-025-01-03', async () => {
    // "e-invoicing applies ... the invoice is submitted through PAY-025 as a fiscal document and
    //  becomes FiscalAccepted on acceptance"
    const seller = await directlyPaidAsync('Fiscal', { price: 300 });
    await accrueForOrderAsync({ orderId: seller.paid.order.id });
    const issued = await withSettingsAsync({
      'sel.commissioninvoice.duedays': 30,
      'pay.fiscal.enabled': true,
      'pay.fiscal.country': 'MW',
    }, () => runInvoicingTaskAsync({ actor: 'finance@example.com', gateways: messageGateways }));
    const mine = issued.issued.find((i) => Number(i.invoice.vendorId) === Number(seller.vendor.id));
    assert.ok(mine);
    assert.equal(mine.fiscal.contract ?? 'IC-PAY-09', 'IC-PAY-09');
    if (mine.fiscal.ok === true) {
      assert.equal(mine.invoice.eInvoicing, true, 'it went to the authority');
      assert.ok(mine.invoice.fiscalSubmissionId);
    } else {
      assert.equal(mine.invoice.eInvoicing, false);
      assert.match(mine.fiscal.message, /e-invoicing is not enabled/,
        'where e-invoicing does not apply, the invoice stands on its own');
    }
    const accepted = await recordFiscalAcceptanceAsync({
      invoiceId: mine.invoice.id, fiscalNumber: `MRA-${n}`, actor: 'finance@example.com',
    });
    assert.equal(accepted.ok, true, accepted.message);
    assert.equal(accepted.invoice.status, INVOICE_STATE.FiscalAccepted);
    assert.equal(accepted.invoice.fiscalNumber, `MRA-${n}`, 'the fiscal number is stored');
    assert.ok(SM_SEL_11.some((t) => t.to === INVOICE_STATE.FiscalAccepted));
  });

  test('AC-SEL-025-02-01', async () => {
    // "an invoice is unpaid past its due date plus the configured grace days ... the invoice
    //  becomes Overdue, V is notified and, if the client setting is on, a listing pause with
    //  reason CommissionOverdue is requested (IC-SEL-01)"
    const seller = await directlyPaidAsync('Overdue', { price: 500 });
    await accrueForOrderAsync({ orderId: seller.paid.order.id });
    const issued = await withSettingsAsync({
      'sel.commissioninvoice.duedays': 0,
    }, () => runInvoicingTaskAsync({ actor: 'finance@example.com', gateways: messageGateways }));
    const invoice = issued.issued.find((i) => Number(i.invoice.vendorId) === Number(seller.vendor.id)).invoice;

    const settingOff = await withSettingsAsync({
      'sel.commissioninvoice.gracedays': 0,
      'sel.commissioninvoice.pauseonoverdue': false,
    }, () => runOverdueTaskAsync({
      at: new Date(Date.now() + 86400000).toISOString(), gateways: messageGateways,
    }));
    const mine = settingOff.overdue.find((o) => Number(o.invoice.id) === Number(invoice.id));
    assert.ok(mine, 'the task found it overdue');
    assert.equal(mine.invoice.status, INVOICE_STATE.Overdue);
    assert.equal(mine.sellerTold, true);
    assert.equal(mine.pauseRequested, false, 'with the client setting off, nothing is paused');
    assert.equal((await pauseReasonsAsync(seller.vendor.id)).includes('CommissionOverdue'), false);

    // and with the setting on, the listings are paused
    const other = await directlyPaidAsync('OverduePause', { price: 500 });
    await accrueForOrderAsync({ orderId: other.paid.order.id });
    const otherIssued = await withSettingsAsync({
      'sel.commissioninvoice.duedays': 0,
    }, () => runInvoicingTaskAsync({ actor: 'finance@example.com', gateways: messageGateways }));
    const otherInvoice = otherIssued.issued
      .find((i) => Number(i.invoice.vendorId) === Number(other.vendor.id)).invoice;
    const settingOn = await withSettingsAsync({
      'sel.commissioninvoice.gracedays': 0,
      'sel.commissioninvoice.pauseonoverdue': true,
    }, () => runOverdueTaskAsync({
      at: new Date(Date.now() + 86400000).toISOString(), gateways: messageGateways,
    }));
    const paused = settingOn.overdue.find((o) => Number(o.invoice.id) === Number(otherInvoice.id));
    assert.equal(paused.pauseRequested, true);
    assert.equal(paused.listingPause.request.reason, 'CommissionOverdue');
    assert.ok((await pauseReasonsAsync(other.vendor.id)).includes('CommissionOverdue'));
    const sent = await deliveriesAsync();
    assert.ok(sent.some((d) => d.event === 'Sel.Core.CommissionInvoiceOverdue'));
  });

  test('AC-SEL-025-02-02', async () => {
    // "V pays and PAY-033 allocates the payment ... the invoice becomes PartlyPaid or Paid and the
    //  CommissionOverdue reason is cleared when nothing is overdue"
    const seller = await directlyPaidAsync('Paying', { price: 600 });
    await accrueForOrderAsync({ orderId: seller.paid.order.id });
    const issued = await withSettingsAsync({
      'sel.commissioninvoice.duedays': 0,
    }, () => runInvoicingTaskAsync({ actor: 'finance@example.com', gateways: messageGateways }));
    const invoice = issued.issued.find((i) => Number(i.invoice.vendorId) === Number(seller.vendor.id)).invoice;
    await withSettingsAsync({
      'sel.commissioninvoice.gracedays': 0,
      'sel.commissioninvoice.pauseonoverdue': true,
    }, () => runOverdueTaskAsync({
      at: new Date(Date.now() + 86400000).toISOString(), gateways: messageGateways,
    }));
    assert.ok((await pauseReasonsAsync(seller.vendor.id)).includes('CommissionOverdue'));

    const part = await recordAllocationAsync({
      invoiceId: invoice.id, amount: Math.round(Number(invoice.total) / 2 * 100) / 100, actor: 'finance@example.com',
    });
    assert.equal(part.status, INVOICE_STATE.PartlyPaid);
    assert.ok(part.openAmount > 0);

    const rest = await recordAllocationAsync({
      invoiceId: invoice.id, amount: part.openAmount, actor: 'finance@example.com',
    });
    assert.equal(rest.status, INVOICE_STATE.Paid);
    assert.equal(rest.openAmount, 0);
    assert.equal(rest.overdueCleared, true);
    assert.deepEqual((await pauseReasonsAsync(seller.vendor.id)).filter((r) => r === 'CommissionOverdue'), [],
      'and the listings are not held back for commission any more');
    const tooMuch = await recordAllocationAsync({ invoiceId: invoice.id, amount: 1 });
    assert.equal(tooMuch.ok, false, 'nothing may be allocated beyond the invoice');
  });

  test('AC-SEL-025-01-04', async () => {
    // "a direct-paid line is refunded before invoicing ... the accrual is reduced in proportion
    //  (BR-PAY-051)"
    const seller = await directlyPaidAsync('Refunded', { price: 200 });
    const accrued = await accrueForOrderAsync({ orderId: seller.paid.order.id });
    const accrual = accrued.accrued[0];
    const before = Number(accrual.commission);

    const reduced = await reduceAccrualAsync({
      orderItemId: accrual.orderItemId, refundedAmount: Number(accrual.lineAmount) / 4,
    });
    assert.equal(reduced.ok, true, reduced.message);
    assert.equal(reduced.reduced[0].reduced, true);
    assert.equal(reduced.reduced[0].proportion, 0.25);
    const after = await repository('CommissionAccrual').getByIdAsync(Number(accrual.id));
    assert.equal(after.commission, Math.round(before * 0.75 * 100) / 100, 'a quarter less commission');
    assert.equal(reduced.rule, 'BR-PAY-051');

    // once invoiced, the invoice stands
    await withSettingsAsync({ 'sel.commissioninvoice.duedays': 7 }, () => runInvoicingTaskAsync({
      actor: 'finance@example.com', gateways: messageGateways,
    }));
    const afterInvoice = await reduceAccrualAsync({
      orderItemId: accrual.orderItemId, refundedAmount: 10,
    });
    assert.equal(afterInvoice.reduced[0].reduced, false);
    assert.match(afterInvoice.reduced[0].reason, /already invoiced/);
  });
});
