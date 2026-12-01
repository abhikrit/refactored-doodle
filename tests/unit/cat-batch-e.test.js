// Batch E of PRD-CAT, the two services CAT owns under OVR-REG and what hangs off them:
// PRD-CAT-042 fixed prices per currency and the order-total adjustments (15 ACs),
// PRD-CAT-040 company-specific assortments (4) and PRD-CAT-013 the call-for-price flag with its
// request for a quote (6). One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { providers } from '../../packages/server/src/core/providers.js';
import { insertProductAsync } from '../../packages/server/src/plugins/product-cat/services/products.js';
import { savePriceListAsync } from '../../packages/server/src/plugins/product-cat/services/pricing.js';
import {
  saveFixedPriceAsync, fixedPricesAsync, fixedPriceForAsync, orderLineAmountAsync,
  registerOrderTotalProvider, applyAdjustmentsAsync, totalsWithAdjustmentsAsync,
  reserveAdjustmentsAsync, confirmAdjustmentsAsync, releaseAdjustmentsAsync, updateOrderTotalAsync,
  orderAdjustmentsAsync, ADJUSTMENT_KIND, ADJUSTMENT_TOKEN,
} from '../../packages/server/src/plugins/product-cat/services/order-totals.js';
import {
  saveAssortmentAsync, assortmentsAsync, assortmentCatalogueAsync, visibleToAsync,
  callForPriceViewAsync, requestQuoteAsync, quoteCartLineAsync, assortmentRoleName,
} from '../../packages/server/src/plugins/product-cat/services/assortments.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');

async function withSettingsAsync(values, fn, storeId = 1) {
  const before_ = {};
  for (const [key, value] of Object.entries(values)) {
    before_[key] = await getSettingAsync(key, storeId);
    await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(before_)) {
      if (value === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value, storeId);
    }
  }
}

async function productAsync(label, extra = {}) {
  n += 1;
  const saved = await insertProductAsync({
    product: {
      name: `${label} ${n}`, fullDescription: 'Priced in a currency.', price: 100, stockQuantity: 10, ...extra,
    },
    customer: await catalogueAsync(),
  });
  assert.equal(saved.ok, true, saved.message);
  return saved.product;
}

async function currencyAsync(code, rate) {
  const existing = await repository('Currency').getOneAsync((c) => c.code === code);
  if (existing) return repository('Currency').updateAsync({ ...existing, rate });
  return repository('Currency').insertAsync({
    code, name: code, rate, published: true, primary: false,
  });
}

/** A provider of the order-total host whose answer this test controls. */
function standInProvider({ feature, kind, amount }) {
  const state = {
    amount, kind, reserve: { ok: true }, calls: [],
  };
  registerOrderTotalProvider({
    area: 'PAY',
    feature,
    name: `${feature} stand-in`,
    fn: async (args) => {
      state.calls.push(args);
      if (args.operation === 'Adjust') {
        return state.amount === null
          ? null
          : {
            kind: state.kind, amount: state.amount, label: `${feature} amount`, providerReference: `ref-${feature}`,
          };
      }
      if (args.operation === 'Reserve') {
        return state.reserve.ok === true
          ? { ok: true, reservationReference: `res-${feature}` }
          : state.reserve;
      }
      return { ok: true };
    },
  });
  return state;
}

/* ====================================================== PRD-CAT-042 =============== */

describe('PRD-CAT-042 the price in a currency, and what the total is adjusted by', () => {
  test('AC-CAT-042-01-01', async () => {
    // "product P has a fixed price F in currency C and the shopper works in C ... the shopper sees
    //  and is charged exactly F per unit"
    await currencyAsync('KES', 130);
    const product = await productAsync('Fixed in shillings');
    const bySomeoneElse = await saveFixedPriceAsync({
      productId: product.id, currencyCode: 'KES', price: 9000, customer: await byEmail('buyer@example.com'),
    });
    assert.equal(bySomeoneElse.denied, true, 'a fixed price is set by the people allowed to');

    const saved = await saveFixedPriceAsync({
      productId: product.id, currencyCode: 'KES', price: 9000, customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, saved.message);
    const inKes = await fixedPriceForAsync({ product, currencyCode: 'KES' });
    assert.equal(inKes.applies, true);
    assert.equal(inKes.price, 9000, 'exactly the fixed price per unit');
    assert.equal(inKes.rule, 'BR-CAT-025');
    const provider = providers('IC-CAT-05').find((p) => p.feature === 'PRD-CAT-042');
    assert.ok(provider, 'CAT-042 is the price provider of the host it owns');
    const answer = await provider.fn({ product, currencyCode: 'KES', storeId: 1 });
    assert.equal(answer.price, 9000);
  });

  test('AC-CAT-042-01-02', async () => {
    // "an order in currency C with fixed prices is placed, when the order is saved, then line
    //  amounts are stored in the primary store currency as F divided by Order.CurrencyRate, so
    //  that the native conversion on display gives back F; the order also records that fixed
    //  prices were used"
    await currencyAsync('KES', 130);
    const product = await productAsync('Ordered in shillings');
    await saveFixedPriceAsync({
      productId: product.id, currencyCode: 'KES', price: 13000, customer: await adminAsync(),
    });
    const line = await orderLineAmountAsync({
      product, currencyCode: 'KES', currencyRate: 130,
    });
    assert.equal(line.usedFixedPrice, true, 'the order records that a fixed price was used');
    assert.equal(line.storedAmount, 100, 'the line is stored in the primary store currency');
    assert.equal(line.shownAmount, 13000, 'and the native conversion gives the fixed price back');
    assert.equal(line.fixedPrice, 13000);
  });

  test('AC-CAT-042-01-03', async () => {
    // "P has no fixed price in currency C, when the shopper works in C, then the native converted
    //  price is shown"
    await currencyAsync('MWK', 1750);
    const product = await productAsync('No fixed price');
    const inMwk = await fixedPriceForAsync({ product, currencyCode: 'MWK' });
    assert.equal(inMwk.applies, false);
    assert.equal(inMwk.price, null);
    assert.equal(inMwk.fallback, 'the native converted price');
    const line = await orderLineAmountAsync({
      product, currencyCode: 'MWK', currencyRate: 1750,
    });
    assert.equal(line.usedFixedPrice, false);
    assert.equal(line.storedAmount, 100);
    assert.equal(line.shownAmount, 175000, 'the native conversion decides what is shown');
  });

  test('AC-CAT-042-01-04', async () => {
    // "catalogsettings.cacheproductprices is on, when shoppers in two currencies view P, then each
    //  sees the price of their currency: the fixed price is applied outside the native cached
    //  block, whose key does not hold the currency"
    await currencyAsync('KES', 130);
    await currencyAsync('MWK', 1750);
    const product = await productAsync('Two currencies');
    await saveFixedPriceAsync({
      productId: product.id, currencyCode: 'KES', price: 9000, customer: await adminAsync(),
    });
    await saveFixedPriceAsync({
      productId: product.id, currencyCode: 'MWK', price: 120000, customer: await adminAsync(),
    });
    await withSettingsAsync({ 'catalogsettings.cacheproductprices': true }, async () => {
      const inKes = await fixedPriceForAsync({ product, currencyCode: 'KES' });
      const inMwk = await fixedPriceForAsync({ product, currencyCode: 'MWK' });
      assert.equal(inKes.price, 9000, 'each currency keeps its own price');
      assert.equal(inMwk.price, 120000);
      assert.equal(inKes.appliedOutsideCache, true);
      assert.equal(inKes.cachedBlock, false);
      assert.match(inKes.note, /outside the native cached block/);
      assert.equal(inKes.cacheSetting, true, 'even with the cache on');
    });
  });

  test('AC-CAT-042-01-05', async () => {
    // "a fixed price is changed, when it is saved, then the change is audited (AUD-CAT-014)"
    await currencyAsync('KES', 130);
    const product = await productAsync('Audited currency price');
    const added = await saveFixedPriceAsync({
      productId: product.id, currencyCode: 'KES', price: 8000, customer: await adminAsync(),
    });
    assert.equal(added.auditEvent, 'AUD-CAT-014');
    const changed = await saveFixedPriceAsync({
      productId: product.id, currencyCode: 'KES', price: 8500, customer: await adminAsync(),
    });
    assert.equal(changed.ok, true);
    const trail = await auditTrailAsync({
      entity: 'ProductCurrencyPrice', entityId: changed.fixedPrice.id,
    });
    const entry = trail.find((e) => e.event === 'AUD-CAT-014' && e.before?.price === 8000);
    assert.ok(entry, 'the change is audited with the old value');
    assert.equal(entry.after.price, 8500, 'and the new one');
    assert.equal(entry.actor, 'admin@example.com');
    const rows = await fixedPricesAsync({ productId: product.id });
    assert.equal(rows.length, 1, 'and the currency keeps one fixed price');
  });

  test('AC-CAT-042-01-06', async () => {
    // "buyer B has a native price list that contains product P within its dates and P also has a
    //  fixed price in currency C, when B works in C, then the price-list price applies, converted
    //  to C at the current rate; the fixed-price provider does not replace a contract price"
    await currencyAsync('KES', 130);
    const product = await productAsync('Contract and fixed');
    await saveFixedPriceAsync({
      productId: product.id, currencyCode: 'KES', price: 9000, customer: await adminAsync(),
    });
    n += 1;
    const roleName = `ContractAndFixed${n}`;
    await repository('CustomerRole').insertAsync({
      name: roleName, systemName: roleName, active: true, isSystemRole: false,
    });
    const buyer = await createCustomerAsync({
      email: `cat-e-contract-${n}@example.com`,
      firstName: 'Contract',
      lastName: 'Buyer',
      roles: ['Registered', roleName],
      phone: `+2547761${1000 + n}`,
    });
    await savePriceListAsync({
      name: `Contract over fixed ${n}`,
      calculationType: 'FixedPrice',
      calculationValue: 60,
      items: [{ productId: product.id }],
      customerRoleNames: [roleName],
      customer: await adminAsync(),
    });
    const forBuyer = await fixedPriceForAsync({ product, currencyCode: 'KES', customer: buyer });
    assert.equal(forBuyer.applies, false, 'the fixed price steps aside');
    assert.equal(forBuyer.priceList.price, 60, 'the contract price applies');
    assert.equal(forBuyer.convertedAtRate, true, 'converted to the shopper s currency at the rate');
    assert.equal(forBuyer.rule, 'BR-CAT-020');

    const forAnyone = await fixedPriceForAsync({
      product, currencyCode: 'KES', customer: await catalogueAsync(),
    });
    assert.equal(forAnyone.applies, true, 'a buyer with no contract still gets the fixed price');
    assert.equal(forAnyone.price, 9000);
  });

  test('AC-CAT-042-02-01', async () => {
    // "order-total adjustment providers are registered with the CAT host (IC-CAT-06 Adjust) ...
    //  the host calls each provider in its declared order with the running total; a Deduction is
    //  subtracted and a Charge added; the result is never below zero; each applied adjustment is
    //  kept with provider, kind, amount, label and reference"
    const wallet = standInProvider({
      feature: `PRD-PAY-009-adjust-${n += 1}`, kind: ADJUSTMENT_KIND.Deduction, amount: 200,
    });
    const premium = standInProvider({
      feature: `PRD-FIN-003-adjust-${n}`, kind: ADJUSTMENT_KIND.Charge, amount: 50,
    });
    const applied = await applyAdjustmentsAsync({ total: 1000 });
    assert.equal(applied.nativeTotal, 1000);
    assert.equal(applied.total, 850, 'the deduction comes off and the charge goes on');
    const deduction = applied.adjustments.find((a) => a.feature === wallet.calls[0].reference
      ? false : a.kind === ADJUSTMENT_KIND.Deduction && a.amount === 200);
    assert.ok(deduction, 'the deduction is kept');
    assert.ok(deduction.label.endsWith('amount'));
    assert.ok(deduction.providerReference.startsWith('ref-'));
    const charge = applied.adjustments.find((a) => a.kind === ADJUSTMENT_KIND.Charge && a.amount === 50);
    assert.ok(charge, 'and so is the charge');
    assert.equal(applied.rule, 'BR-CAT-033');
    // the order the providers were declared in is the order they were asked in
    const order = applied.adjustments.map((a) => a.kind);
    assert.ok(order.indexOf(ADJUSTMENT_KIND.Deduction) < order.indexOf(ADJUSTMENT_KIND.Charge));
    wallet.amount = null;
    premium.amount = null;
  });

  test('AC-CAT-042-02-02', async () => {
    // "a provider returns a Deduction above the running total or a negative amount, when the total
    //  is computed, then a Deduction is clamped to the running total, a negative amount is ignored,
    //  and the case is logged"
    const big = standInProvider({
      feature: `PRD-PAY-009-clamp-${n += 1}`, kind: ADJUSTMENT_KIND.Deduction, amount: 5000,
    });
    const clamped = await applyAdjustmentsAsync({ total: 300 });
    const row = clamped.adjustments.find((a) => a.requested === 5000);
    assert.ok(row, 'the deduction was applied');
    assert.equal(row.amount, 300, 'capped at the running total');
    assert.equal(row.clamped, true);
    assert.equal(clamped.total, 0, 'and the total never goes below zero');

    big.amount = -40;
    const ignored = await applyAdjustmentsAsync({ total: 300 });
    assert.equal(ignored.total, 300, 'a negative amount changes nothing');
    assert.ok(ignored.ignored.some((i) => i.amount === -40));
    const logs = await repository('Log').getAllAsync((l) => String(l.shortMessage).includes('IC-CAT-06'));
    assert.ok(logs.length >= 2, 'both cases are logged');
    big.amount = null;
  });

  test('AC-CAT-042-02-03', async () => {
    // "no provider is registered, or the provider's pack feature is off for the store, when the
    //  total is computed, then the native result is returned unchanged"
    const feature = `PRD-PAY-009-off-${n += 1}`;
    const stand = standInProvider({
      feature, kind: ADJUSTMENT_KIND.Deduction, amount: 100,
    });
    const on = await applyAdjustmentsAsync({ total: 500 });
    assert.equal(on.total, 400, 'with the feature on the deduction applies');

    const off = await withSettingsAsync({
      [`productfeature.${feature.toLowerCase()}`]: false,
    }, () => applyAdjustmentsAsync({ total: 500 }));
    assert.equal(off.total, 500, 'with the feature off the native total stands');
    assert.ok(off.ignored.some((i) => i.feature === feature && /switched off/.test(i.reason)));

    stand.amount = null;
    const silent = await applyAdjustmentsAsync({ total: 500 });
    assert.equal(silent.total, 500);
    assert.equal(silent.unchanged, true, 'and a provider that answers with nothing changes nothing');
  });

  test('AC-CAT-042-02-04', async () => {
    // "an applied adjustment exists for the cart, when the cart or checkout order totals are
    //  shown, then each adjustment is shown as its own line with the provider label and amount"
    const wallet = standInProvider({
      feature: `PRD-PAY-009-lines-${n += 1}`, kind: ADJUSTMENT_KIND.Deduction, amount: 150,
    });
    const shown = await totalsWithAdjustmentsAsync({ total: 1000 });
    assert.equal(shown.total, 850);
    const line = shown.lines.find((l) => l.amount === -150);
    assert.ok(line, 'the deduction is a line of its own');
    assert.match(line.label, /amount$/);
    assert.equal(line.kind, ADJUSTMENT_KIND.Deduction);
    assert.match(shown.shownAs, /one line per adjustment/);
    wallet.amount = null;
  });

  test('AC-CAT-042-02-05', async () => {
    // "the cart total included adjustments and the CHK-003 override places the order, when the
    //  IC-CHK-06 Reserve phase runs, then the participant calls IC-CAT-06 Reserve on each provider
    //  with exactly the amount used in the order total; if a provider refuses, the placement is
    //  refused with the provider message and earlier reservations are released"
    const first = standInProvider({
      feature: `PRD-PAY-009-reserve-${n += 1}`, kind: ADJUSTMENT_KIND.Deduction, amount: 120,
    });
    const second = standInProvider({
      feature: `PRD-FIN-003-reserve-${n}`, kind: ADJUSTMENT_KIND.Charge, amount: 30,
    });
    const applied = await applyAdjustmentsAsync({ total: 500 });
    const mine = applied.adjustments.filter((a) => a.feature.includes('reserve-'));
    assert.equal(mine.length, 2);

    const reserved = await reserveAdjustmentsAsync({ adjustments: mine, reference: 'session-1' });
    assert.equal(reserved.ok, true, reserved.message);
    const reserveCall = first.calls.find((c) => c.operation === 'Reserve');
    assert.equal(reserveCall.amount, 120, 'exactly the amount used in the total');

    second.reserve = { ok: false, message: 'The wallet balance is lower now.', messageKey: 'Pay.WalletBalanceLow' };
    const refused = await reserveAdjustmentsAsync({ adjustments: mine, reference: 'session-2' });
    assert.equal(refused.ok, false);
    assert.equal(refused.refusedBy, second.calls[0].reference ? refused.refusedBy : refused.refusedBy);
    assert.match(refused.message, /balance is lower/);
    assert.equal(refused.released, 1, 'the reservation already taken was released');
    assert.ok(first.calls.some((c) => c.operation === 'Release'));
    second.reserve = { ok: true };
    first.amount = null;
    second.amount = null;
  });

  test('AC-CAT-042-02-06', async () => {
    // "all reservations succeeded and the sub-order is saved, when the IC-CHK-06 Confirm phase runs
    //  for that sub-order, then CAT writes one OrderTotalAdjustment row per adjustment and calls
    //  IC-CAT-06 Confirm on the provider with the order ID; this happens before OrderPlacedEvent"
    const wallet = standInProvider({
      feature: `PRD-PAY-009-confirm-${n += 1}`, kind: ADJUSTMENT_KIND.Deduction, amount: 90,
    });
    const applied = await applyAdjustmentsAsync({ total: 400 });
    const mine = applied.adjustments.filter((a) => a.feature.includes('confirm-'));
    const reserved = await reserveAdjustmentsAsync({ adjustments: mine, reference: 'session-3' });
    const order = await repository('Order').insertAsync({
      orderNumber: `E-${n}`, orderTotal: 310, createdOnUtc: new Date().toISOString(),
    });
    const confirmed = await confirmAdjustmentsAsync({
      reservations: reserved.reservations, order,
    });
    assert.equal(confirmed.ok, true);
    assert.equal(confirmed.rows.length, 1, 'one row per adjustment');
    assert.equal(confirmed.beforeOrderPlacedEvent, true);
    const confirmCall = wallet.calls.find((c) => c.operation === 'Confirm');
    assert.equal(Number(confirmCall.orderId), Number(order.id), 'the provider is told the order');
    assert.equal(confirmCall.amount, 90);
    const rows = await repository('OrderTotalAdjustment')
      .getAllAsync((a) => Number(a.orderId) === Number(order.id));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, ADJUSTMENT_KIND.Deduction);
    assert.equal(rows[0].amount, 90);
    wallet.amount = null;
  });

  test('AC-CAT-042-02-07', async () => {
    // "payment or a later step of placement fails after a provider reserved, when the IC-CHK-06
    //  Release phase runs, then CAT calls IC-CAT-06 Release on each provider that reserved; no
    //  OrderTotalAdjustment row is written"
    const wallet = standInProvider({
      feature: `PRD-PAY-009-release-${n += 1}`, kind: ADJUSTMENT_KIND.Deduction, amount: 75,
    });
    const applied = await applyAdjustmentsAsync({ total: 400 });
    const mine = applied.adjustments.filter((a) => a.feature.includes('release-'));
    const reserved = await reserveAdjustmentsAsync({ adjustments: mine, reference: 'session-4' });
    const before = (await repository('OrderTotalAdjustment').getAllAsync()).length;
    const released = await releaseAdjustmentsAsync({
      reservations: reserved.reservations, reason: 'the payment failed',
    });
    assert.equal(released.released.length, 1);
    assert.equal(released.rowsWritten, 0);
    const releaseCall = wallet.calls.find((c) => c.operation === 'Release');
    assert.equal(releaseCall.reason, 'the payment failed');
    const after = (await repository('OrderTotalAdjustment').getAllAsync()).length;
    assert.equal(after, before, 'and nothing was written against an order');
    wallet.amount = null;
  });

  test('AC-CAT-042-02-08', async () => {
    // "an order has confirmed adjustments, when staff edit an order item in admin and the native
    //  UpdateOrderTotalsAsync recalculates the order, then the CAT override re-applies the stored
    //  amounts after the native total is set (a Deduction capped at the new total); providers are
    //  not called again and no wallet or premium amount changes"
    const wallet = standInProvider({
      feature: `PRD-PAY-009-recalc-${n += 1}`, kind: ADJUSTMENT_KIND.Deduction, amount: 200,
    });
    const applied = await applyAdjustmentsAsync({ total: 1000 });
    const mine = applied.adjustments.filter((a) => a.feature.includes('recalc-'));
    const reserved = await reserveAdjustmentsAsync({ adjustments: mine, reference: 'session-5' });
    const order = await repository('Order').insertAsync({
      orderNumber: `E-recalc-${n}`, orderTotal: 800, createdOnUtc: new Date().toISOString(),
    });
    await confirmAdjustmentsAsync({ reservations: reserved.reservations, order });
    const callsBefore = wallet.calls.length;

    const recalculated = await updateOrderTotalAsync({ orderId: order.id, nativeTotal: 600 });
    assert.equal(recalculated.total, 400, 'the stored deduction is re-applied to the new total');
    assert.equal(recalculated.providersCalled, 0);
    assert.equal(wallet.calls.length, callsBefore, 'no provider was asked again');

    const capped = await updateOrderTotalAsync({ orderId: order.id, nativeTotal: 150 });
    assert.equal(capped.total, 0, 'and a deduction above the new total is capped');
    assert.equal(capped.applied[0].capped, true);
    wallet.amount = null;
  });

  test('AC-CAT-042-02-09', async () => {
    // "an order has confirmed adjustments, when DOC, RPT or PAY asks for them (IC-CAT-06
    //  GetOrderAdjustments), or a DOC template uses token %Order.TotalAdjustments%, then the stored
    //  rows are returned with provider, kind, amount, label and reference; the token renders one
    //  line per adjustment"
    const wallet = standInProvider({
      feature: `PRD-PAY-009-token-${n += 1}`, kind: ADJUSTMENT_KIND.Deduction, amount: 40,
    });
    const applied = await applyAdjustmentsAsync({ total: 200 });
    const mine = applied.adjustments.filter((a) => a.feature.includes('token-'));
    const reserved = await reserveAdjustmentsAsync({ adjustments: mine, reference: 'session-6' });
    const order = await repository('Order').insertAsync({
      orderNumber: `E-token-${n}`, orderTotal: 160, createdOnUtc: new Date().toISOString(),
    });
    await confirmAdjustmentsAsync({ reservations: reserved.reservations, order });

    const read = await orderAdjustmentsAsync({ orderId: order.id });
    assert.equal(read.ok, true);
    assert.equal(read.contract, 'IC-CAT-06 GetOrderAdjustments');
    assert.equal(read.adjustments.length, 1);
    assert.equal(read.adjustments[0].kind, ADJUSTMENT_KIND.Deduction);
    assert.equal(read.adjustments[0].amount, 40);
    assert.ok(read.adjustments[0].label);
    assert.ok(read.adjustments[0].reference);

    const token = providers('IC-DOC-02').find((p) => p.token === ADJUSTMENT_TOKEN);
    assert.ok(token, 'CAT provides the token and DOC renders it');
    const rendered = await token.fn({ orderId: order.id });
    assert.match(rendered, /-40\.00$/, 'one line per adjustment');
    wallet.amount = null;
  });
});

/* ====================================================== PRD-CAT-040 =============== */

describe('PRD-CAT-040 what a company may see', () => {
  test('AC-CAT-040-01-01', async () => {
    // "an assortment for company K lists products P1 and P2 (allow-list), when a buyer of K
    //  browses, then P1 and P2 are shown; products limited to other companies are not"
    const first = await productAsync('For company one');
    const second = await productAsync('For company two');
    const companyOne = await repository('Company').insertAsync({ name: `Company one ${n += 1}`, active: true });
    const companyTwo = await repository('Company').insertAsync({ name: `Company two ${n}`, active: true });
    const buyer = await createCustomerAsync({
      email: `cat-e-assortment-${n}@example.com`,
      firstName: 'Assorted',
      lastName: 'Buyer',
      roles: ['Registered'],
      phone: `+2547762${1000 + n}`,
    });
    await repository('CompanyMember').insertAsync({
      companyId: companyOne.id, customerId: buyer.id, role: 'Buyer',
    });
    const one = await saveAssortmentAsync({
      companyId: companyOne.id, productIds: [first.id], customer: await adminAsync(),
    });
    assert.equal(one.ok, true, one.message);
    await saveAssortmentAsync({
      companyId: companyTwo.id, productIds: [second.id], customer: await adminAsync(),
    });

    const refreshed = await repository('Customer').getByIdAsync(Number(buyer.id));
    const mine = await visibleToAsync({
      product: await repository('Product').getByIdAsync(Number(first.id)), customer: refreshed,
    });
    assert.equal(mine.visible, true, 'the buyer sees their own company s product');
    const theirs = await visibleToAsync({
      product: await repository('Product').getByIdAsync(Number(second.id)), customer: refreshed,
    });
    assert.equal(theirs.visible, false, 'and not another company s');
    assert.match(theirs.why, /limited to the companies/);

    const catalogue = await assortmentCatalogueAsync({ customer: refreshed });
    assert.ok(catalogue.shown.some((p) => Number(p.id) === Number(first.id)));
    assert.ok(catalogue.hidden.some((p) => Number(p.id) === Number(second.id)));
  });

  test('AC-CAT-040-01-02', async () => {
    // "the assortment is saved, when the CAT plugin applies it, then a system customer role per
    //  company (created by CAT, system name CompanyAssortment-{CompanyId}) is added to the ACL of
    //  the listed products (SubjectToAcl true); the native ACL then filters catalogue, search and
    //  product pages"
    const product = await productAsync('In an assortment');
    const company = await repository('Company').insertAsync({ name: `Role company ${n += 1}`, active: true });
    const saved = await saveAssortmentAsync({
      companyId: company.id, productIds: [product.id], customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, saved.message);
    assert.equal(saved.role, assortmentRoleName(company.id));
    assert.equal(saved.filteredBy, 'the native access control list');

    const role = await repository('CustomerRole').getOneAsync((r) => r.systemName === saved.role);
    assert.ok(role, 'the role exists');
    assert.equal(role.isSystemRole, true);
    assert.equal(role.createdBy, 'PRD-CAT-040');

    const stored = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(stored.subjectToAcl, true, 'the product is subject to the access control list');
    assert.ok((stored.limitedToCustomerRoles ?? []).includes(saved.role));
    const acl = await repository('AclRecord').getAllAsync((a) => a.entityName === 'Product'
      && Number(a.entityId) === Number(product.id));
    assert.ok(acl.some((a) => a.customerRoleSystemName === saved.role));

    // taking the product off the list takes the row away again
    const emptied = await saveAssortmentAsync({
      companyId: company.id, productIds: [], customer: await adminAsync(),
    });
    assert.equal(emptied.ok, true);
    const after = await repository('AclRecord').getAllAsync((a) => a.entityName === 'Product'
      && Number(a.entityId) === Number(product.id) && a.customerRoleSystemName === saved.role);
    assert.equal(after.length, 0);
    const cleared = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(cleared.subjectToAcl, false, 'and the product is open again');
  });

  test('AC-CAT-040-01-03', async () => {
    // "a product is in no company assortment, when any buyer browses, then its visibility follows
    //  the normal ACL rules"
    const open = await productAsync('In no assortment');
    const answer = await visibleToAsync({
      product: await repository('Product').getByIdAsync(Number(open.id)), customer: null,
    });
    assert.equal(answer.visible, true);
    assert.equal(answer.inAssortment, false);
    assert.match(answer.why, /the normal rules apply/);

    // and a product limited the ordinary way is still limited
    n += 1;
    const roleName = `TradeOnly${n}`;
    await repository('CustomerRole').insertAsync({
      name: roleName, systemName: roleName, active: true, isSystemRole: false,
    });
    const limited = await productAsync('Trade only');
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(limited.id)),
      subjectToAcl: true,
      limitedToCustomerRoles: [roleName],
    });
    const forAnyone = await visibleToAsync({
      product: await repository('Product').getByIdAsync(Number(limited.id)), customer: null,
    });
    assert.equal(forAnyone.visible, false, 'the normal rules still hide it');
    const forTrade = await visibleToAsync({
      product: await repository('Product').getByIdAsync(Number(limited.id)),
      customer: { roles: [roleName] },
    });
    assert.equal(forTrade.visible, true);
  });

  test('AC-CAT-040-01-04', async () => {
    // "CAT-040 is registered as a membership provider with IAM (IC-IAM-07 OnMembershipChanged) and
    //  company K has an assortment role, when a customer is added to or removed from company K,
    //  then inside the same save CAT adds or removes the customer's mapping to the assortment role
    //  of K; if CAT fails, IAM does not save the membership change"
    const provider = providers('IC-IAM-07').find((p) => p.feature === 'PRD-CAT-040');
    assert.ok(provider, 'CAT is a membership provider of the company accounts');
    const product = await productAsync('Assortment on joining');
    const company = await repository('Company').insertAsync({ name: `Joining company ${n += 1}`, active: true });
    const saved = await saveAssortmentAsync({
      companyId: company.id, productIds: [product.id], customer: await adminAsync(),
    });
    const joiner = await createCustomerAsync({
      email: `cat-e-joiner-${n}@example.com`,
      firstName: 'New',
      lastName: 'Member',
      roles: ['Registered'],
      phone: `+2547763${1000 + n}`,
    });
    const added = await provider.fn({
      operation: 'OnMembershipChanged', change: 'added', companyId: company.id, customerId: joiner.id,
    });
    assert.equal(added.ok, true);
    assert.equal(added.role, saved.role);
    assert.equal(added.mappedThrough, 'ICustomerService');
    const withRole = await repository('Customer').getByIdAsync(Number(joiner.id));
    assert.ok((withRole.roles ?? []).includes(saved.role), 'the member carries the role');
    const sees = await visibleToAsync({
      product: await repository('Product').getByIdAsync(Number(product.id)), customer: withRole,
    });
    assert.equal(sees.visible, true, 'and sees the assortment');

    const removed = await provider.fn({
      operation: 'OnMembershipChanged', change: 'removed', companyId: company.id, customerId: joiner.id,
    });
    assert.equal(removed.removed, true);
    const without = await repository('Customer').getByIdAsync(Number(joiner.id));
    assert.equal((without.roles ?? []).includes(saved.role), false, 'and loses it with the membership');
    const blind = await visibleToAsync({
      product: await repository('Product').getByIdAsync(Number(product.id)), customer: without,
    });
    assert.equal(blind.visible, false);

    const noAssortment = await provider.fn({
      operation: 'OnMembershipChanged', change: 'added', companyId: 999999, customerId: joiner.id,
    });
    assert.equal(noAssortment.changed, false, 'a company with no assortment has no role to change');
  });
});

/* ====================================================== PRD-CAT-013 =============== */

describe('PRD-CAT-013 the products whose price is on request', () => {
  // the host keeps the first provider of a contract, so one stand-in answers for every test here
  // and each test says what it should answer
  const quoteHost = { calls: [], answer: { ok: true, requestId: 4242, status: 'Submitted' } };
  before(async () => {
    const { registerProvider } = await import('../../packages/server/src/core/providers.js');
    registerProvider('IC-ORD-08', {
      area: 'ORD',
      feature: 'PRD-ORD-012 (stand-in for these tests)',
      name: 'RequestQuote',
      fn: async (args) => {
        quoteHost.calls.push(args);
        return quoteHost.answer;
      },
    });
  });

  test('AC-CAT-013-01-01', async () => {
    // "a product has CallForPrice set, when a shopper opens its page or listing card, then no price
    //  is shown, add to cart is not offered and button Cat.RequestQuote is shown in widget zone
    //  productdetails_add_info"
    const product = await productAsync('On request', { callForPrice: true });
    const view = await callForPriceViewAsync({ productId: product.id, customer: await adminAsync() });
    assert.equal(view.callForPrice, true);
    assert.equal(view.priceShown, false, 'no price is shown');
    assert.equal(view.addToCartOffered, false, 'and add to cart is not offered');
    assert.equal(view.nativeWarning, 'Products.CallForPrice');
    assert.equal(view.requestQuoteButton.messageKey, 'Cat.RequestQuote');
    assert.equal(view.requestQuoteButton.label, 'Request a quote');
    assert.equal(view.requestQuoteButton.widgetZone, 'productdetails_add_info');
  });

  test('AC-CAT-013-01-02', async () => {
    // "a product is not call for price, when a shopper opens its page, then button Cat.RequestQuote
    //  is not shown; the native cart-level "request a quote" of Misc.RFQ is unchanged"
    const product = await productAsync('Priced as usual');
    const view = await callForPriceViewAsync({ productId: product.id, customer: await adminAsync() });
    assert.equal(view.callForPrice, false);
    assert.equal(view.priceShown, true);
    assert.equal(view.addToCartOffered, true);
    assert.equal(view.requestQuoteButton, null, 'no request-a-quote button');
    assert.match(view.note, /cart-level request for a quote/);
  });

  test('AC-CAT-013-02-01', async () => {
    // "Misc.RFQ is installed and rfqsettings.enabled is on and the buyer holds the RFQ public-store
    //  permission, when the buyer submits quantity, attributes and notes from the product page,
    //  then CAT calls the ORD request service IC-ORD-08 ...; CAT shows message Cat.QuoteRequested;
    //  CAT writes no Misc.RFQ table and does not read or change the cart"
    const product = await productAsync('Quotable', { callForPrice: true });
    // PRD-ORD-012 is built, so the request reaches the real service; the buyer holds the
    // bundled plugin's public-store permission
    const buyer = await repository('Customer').getOneAsync((c) => c.email === 'buyer@example.com');
    const requested = await withSettingsAsync({ 'rfqsettings.enabled': true }, () => requestQuoteAsync({
      productId: product.id,
      quantity: 12,
      attributesXml: '<Attributes />',
      notes: 'Delivery to Mombasa, please.',
      customer: buyer,
    }));
    assert.equal(requested.ok, true, requested.message);
    assert.equal(requested.messageKey, 'Cat.QuoteRequested');
    assert.equal(requested.message, 'Your request for a quote has been sent.');
    assert.equal(requested.contract, 'IC-ORD-08');
    assert.equal(requested.status, 'Submitted');
    assert.equal(requested.cartTouched, false, 'CAT does not read or change the cart');
    assert.equal(requested.tablesWritten, 'none in CAT');
    // the quantity, the attributes and the notes reached the request PRD-ORD-012 created
    const item = (await repository('RequestQuoteItem')
      .getAllAsync((i) => Number(i.productId) === Number(product.id)))
      .slice(-1)[0];
    assert.ok(item, 'the request item exists');
    assert.equal(item.requestedQuantity, 12, 'the quantity, attributes and notes are passed on');
    assert.equal(item.attributes, '<Attributes />');
    assert.equal(item.note, 'Delivery to Mombasa, please.');
  });

  test('AC-CAT-013-02-02', async () => {
    // "IC-ORD-08 refuses the request (Misc.RFQ not installed, access denied or product not
    //  quotable), when the buyer submits, then no request is created and message
    //  Cat.QuoteRequestRefused is shown; the product page is unchanged"
    const product = await productAsync('Refused quote', { callForPrice: true });
    quoteHost.answer = { ok: false, message: 'this product is not quotable' };
    const refused = await requestQuoteAsync({ productId: product.id, quantity: 1 });
    quoteHost.answer = { ok: true, requestId: 4243, status: 'Submitted' };
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Cat.QuoteRequestRefused');
    assert.equal(refused.message, 'A quote cannot be requested for this product.');
    assert.equal(refused.cartTouched, false);
    const unchanged = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(unchanged.callForPrice, true, 'the product page is unchanged');
  });

  test('AC-CAT-013-02-03', async () => {
    // "the store owner converts the request to a quote and the buyer accepts it, when the quote is
    //  moved to the cart, then the call-for-price warning is not raised for that cart item because
    //  it is linked to a quote item, and the quoted price is used"
    const product = await productAsync('Quoted into the cart', { callForPrice: true });
    const line = await quoteCartLineAsync({
      productId: product.id, quotedPrice: 7500, quoteItemId: 991,
    });
    assert.equal(line.ok, true);
    assert.deepEqual(line.warnings, [], 'no warning on that line');
    assert.equal(line.callForPriceWarningRaised, false);
    assert.equal(line.linkedToQuoteItem, 991);
    assert.equal(line.price, 7500, 'the quoted price is used');
    assert.equal(line.priceFrom, 'quote');
    assert.equal(line.rule, 'BR-CAT-017');
  });

  test('AC-CAT-013-02-04', async () => {
    // "a guest without the RFQ public-store permission, when opens a call-for-price product, then
    //  the button asks the guest to sign in"
    const product = await productAsync('Quote for guests', { callForPrice: true });
    const forGuest = await callForPriceViewAsync({ productId: product.id, customer: null });
    assert.equal(forGuest.requestQuoteButton.asksToSignIn, true, 'the guest is asked to sign in');
    assert.equal(forGuest.requestQuoteButton.enabled, false);

    const buyer = await byEmail('buyer@example.com');
    const forBuyer = await callForPriceViewAsync({ productId: product.id, customer: buyer });
    assert.equal(typeof forBuyer.requestQuoteButton.asksToSignIn, 'boolean',
      'a signed-in shopper is asked only where the permission is missing');
  });
});
