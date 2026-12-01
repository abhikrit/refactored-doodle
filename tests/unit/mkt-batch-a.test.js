// PRD-MKT batch A: discounts and coupons PRD-MKT-001 (11 ACs), advanced promotions
// PRD-MKT-002 (7) and seller-managed pricing and promotions PRD-MKT-014 (7).
// One test per AC, named by AC ID.
//
// BR-MKT-001: the native discount evaluation, unchanged. BR-MKT-003: the buy-X-get-Y subtotal
// inside the one GetSubTotalAsync. BR-MKT-011: a vendor discount is always its own and
// "Assigned to SKUs". BR-MKT-014: the "N times only" guard at placement.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { providers } from '../../packages/server/src/core/providers.js';
import {
  subTotalAsync, reserveAsync, confirmAsync, releaseAsync, subtotalAdjusterRegistered,
} from '../../packages/server/src/plugins/product-chk/services/validation.js';
import {
  saveDiscountAsync, deleteDiscountAsync, discountsAsync, saveRequirementAsync,
  applicableDiscountsAsync, limitationCheckAsync, applyCouponAsync, cartCouponsAsync,
  recordUsageAsync, usageHistoryAsync, usageReportAsync, saveBuyXGetYAsync, lineSubtotalAsync,
  freeUnits, placementParticipantAsync, runReservationExpiryAsync, reservationsAsync,
  saveSellerPriceAsync, sellerPriceForAsync, discountLockKey,
  DISCOUNT_TYPE, LIMITATION, REQUIREMENT_RULES, RESERVATION_STATE,
} from '../../packages/server/src/plugins/product-mkt/services/discounts.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const marketingAsync = () => byEmail('marketing@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');
const buyerAsync = () => byEmail('buyer@example.com');

async function withSettingsAsync(values, fn, storeId = 1) {
  const kept = {};
  for (const [key, value] of Object.entries(values)) {
    kept[key] = { store: await getSettingAsync(key, storeId), shared: await getSettingAsync(key, 0) };
    if (value === undefined) {
      await deleteSettingAsync(key, storeId);
      await deleteSettingAsync(key, 0);
    } else await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(kept)) {
      if (value.store === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value.store, storeId);
      if (value.shared !== undefined) await saveSettingAsync(key, value.shared, 0);
    }
  }
}

async function productAsync(m, extra = {}) {
  return repository('Product').insertAsync({
    name: `A discounted item ${m}`,
    sku: `MKT-${m}`,
    published: true,
    price: 100,
    createdOnUtc: new Date().toISOString(),
    ...extra,
  });
}

async function sellerAsync(m) {
  return repository('Vendor').insertAsync({
    name: `A seller ${m}`, active: true, createdOnUtc: new Date().toISOString(),
  });
}

const sellerUserAsync = async (vendorId) => ({
  id: 90000 + Number(vendorId),
  email: `seller-${vendorId}@example.com`,
  roles: ['Vendors', 'Registered'],
  vendorId: Number(vendorId),
});

/* ================================= PRD-MKT-001 discounts ============================== */

describe('PRD-MKT-001 discounts and coupons', () => {
  test('AC-MKT-001-01-01', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({
      name: `A discounted category ${m}`, published: true, createdOnUtc: new Date().toISOString(),
    });
    const yesterday = new Date(Date.now() - 86400000).toISOString();
    const tomorrow = new Date(Date.now() + 86400000).toISOString();
    const saved = await saveDiscountAsync({
      name: `Category campaign ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToCategories,
      usePercentage: true,
      discountPercentage: 10,
      startDateUtc: yesterday,
      endDateUtc: tomorrow,
      categoryIds: [category.id],
      customer: await marketingAsync(),
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 300));

    const inside = await applicableDiscountsAsync({
      discountType: DISCOUNT_TYPE.AssignedToCategories,
      amount: 200,
      categoryIds: [category.id],
      customer: await buyerAsync(),
    });
    assert.equal(inside.applied.length, 1, 'the discounted price is shown between the dates');
    assert.equal(inside.discountAmount, 20);

    const before = await applicableDiscountsAsync({
      discountType: DISCOUNT_TYPE.AssignedToCategories,
      amount: 200,
      categoryIds: [category.id],
      customer: await buyerAsync(),
      at: new Date(Date.now() - 10 * 86400000),
    });
    assert.equal(before.applied.length, 0, 'before the start the normal price is shown');
    const after = await applicableDiscountsAsync({
      discountType: DISCOUNT_TYPE.AssignedToCategories,
      amount: 200,
      categoryIds: [category.id],
      customer: await buyerAsync(),
      at: new Date(Date.now() + 10 * 86400000),
    });
    assert.equal(after.applied.length, 0, 'and after the end too');
  });

  test('AC-MKT-001-01-02', async () => {
    const m = mark();
    await saveDiscountAsync({
      name: `Sitewide campaign ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      usePercentage: true,
      discountPercentage: 5,
      requiresCouponCode: false,
      customer: await marketingAsync(),
    });
    for (const subTotal of [100, 2500]) {
      const answer = await applicableDiscountsAsync({
        discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
        amount: subTotal,
        subTotal,
        customer: await buyerAsync(),
      });
      assert.ok(
        answer.applied.some((d) => d.name === `Sitewide campaign ${m}`),
        'every cart in the store that meets its requirements gets it',
      );
    }
  });

  test('AC-MKT-001-01-03', async () => {
    const m = mark();
    const saved = await saveDiscountAsync({
      name: `Role-only discount ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      usePercentage: true,
      discountPercentage: 15,
      customer: await marketingAsync(),
    });
    const requirement = await saveRequirementAsync({
      discountId: saved.discount.id,
      ruleSystemName: REQUIREMENT_RULES.customerRole,
      settings: { customerRole: 'Wholesale' },
      customer: await marketingAsync(),
    });
    assert.equal(requirement.ok, true, JSON.stringify(requirement).slice(0, 200));

    const outside = await applicableDiscountsAsync({
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      amount: 500,
      subTotal: 500,
      customer: { id: 1, email: 'r@example.com', roles: ['Registered'] },
    });
    assert.equal(
      outside.applied.some((d) => Number(d.id) === Number(saved.discount.id)),
      false,
      'a customer outside the role does not get it',
    );
    const inside = await applicableDiscountsAsync({
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      amount: 500,
      subTotal: 500,
      customer: { id: 2, email: 'w@example.com', roles: ['Registered', 'Wholesale'] },
    });
    assert.ok(
      inside.applied.some((d) => Number(d.id) === Number(saved.discount.id)),
      'a customer in the role gets it',
    );
  });

  test('AC-MKT-001-01-04', async () => {
    const m = mark();
    await saveDiscountAsync({
      name: `Capped discount ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderTotal,
      usePercentage: true,
      discountPercentage: 20,
      maximumDiscountAmount: 50,
      customer: await marketingAsync(),
    });
    const small = await applicableDiscountsAsync({
      discountType: DISCOUNT_TYPE.AssignedToOrderTotal, amount: 100, customer: await buyerAsync(),
    });
    assert.equal(small.discountAmount, 20, 'below the cap the percentage applies');
    const large = await applicableDiscountsAsync({
      discountType: DISCOUNT_TYPE.AssignedToOrderTotal, amount: 1000, customer: await buyerAsync(),
    });
    assert.equal(large.discountAmount, 50, 'above the cap the discount equals the maximum');
  });

  test('AC-MKT-001-01-05', async () => {
    const m = mark();
    const first = await saveDiscountAsync({
      name: `Exclusive A ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToShipping,
      usePercentage: false,
      discountAmount: 10,
      isCumulative: false,
      customer: await marketingAsync(),
    });
    const second = await saveDiscountAsync({
      name: `Exclusive B ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToShipping,
      usePercentage: false,
      discountAmount: 25,
      isCumulative: false,
      customer: await marketingAsync(),
    });
    const exclusive = await applicableDiscountsAsync({
      discountType: DISCOUNT_TYPE.AssignedToShipping, amount: 200, customer: await buyerAsync(),
    });
    assert.equal(exclusive.applied.length, 1, 'only one non-cumulative discount applies');
    assert.equal(Number(exclusive.applied[0].id), Number(second.discount.id), 'the preferred (largest) one');
    assert.equal(exclusive.discountAmount, 25);
    assert.ok(exclusive.notApplied.some((d) => Number(d.id) === Number(first.discount.id)));

    const cumulative = await saveDiscountAsync({
      name: `Cumulative C ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToShipping,
      usePercentage: false,
      discountAmount: 5,
      isCumulative: true,
      customer: await marketingAsync(),
    });
    const both = await applicableDiscountsAsync({
      discountType: DISCOUNT_TYPE.AssignedToShipping, amount: 200, customer: await buyerAsync(),
    });
    assert.equal(both.discountAmount, 30, 'a cumulative discount is added to the preferred one');
    assert.ok(both.applied.some((d) => Number(d.id) === Number(cumulative.discount.id)));
  });

  test('AC-MKT-001-02-01', async () => {
    const m = mark();
    const code = `COUPON${m}`;
    await saveDiscountAsync({
      name: `Coupon discount ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      usePercentage: true,
      discountPercentage: 10,
      requiresCouponCode: true,
      couponCode: code,
      startDateUtc: new Date(Date.now() - 3600000).toISOString(),
      endDateUtc: new Date(Date.now() + 3600000).toISOString(),
      customer: await marketingAsync(),
    });
    const applied = await withSettingsAsync(
      { 'shoppingcartsettings.showdiscountbox': true },
      async () => applyCouponAsync({
        sessionId: `cart-${m}`, code, customer: await buyerAsync(), subTotal: 500,
      }),
    );
    assert.equal(applied.ok, true, JSON.stringify(applied).slice(0, 300));
    assert.equal(applied.applied, true, 'the code is accepted');
    assert.equal(applied.discountAmount, 50, 'and the discount line appears in the totals');
    assert.equal(applied.shownInOrderTotals, true);
    const onCart = await cartCouponsAsync(`cart-${m}`);
    assert.equal(onCart.length, 1, 'and it is stored on the cart, so the order carries it');
  });

  test('AC-MKT-001-02-02', async () => {
    const m = mark();
    const expiredCode = `EXPIRED${m}`;
    await saveDiscountAsync({
      name: `Expired coupon ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      usePercentage: true,
      discountPercentage: 10,
      requiresCouponCode: true,
      couponCode: expiredCode,
      endDateUtc: new Date(Date.now() - 86400000).toISOString(),
      customer: await marketingAsync(),
    });
    const inactiveCode = `INACTIVE${m}`;
    await saveDiscountAsync({
      name: `Inactive coupon ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      usePercentage: true,
      discountPercentage: 10,
      requiresCouponCode: true,
      couponCode: inactiveCode,
      isActive: false,
      customer: await marketingAsync(),
    });
    const buyer = await buyerAsync();
    await withSettingsAsync({ 'shoppingcartsettings.showdiscountbox': true }, async () => {
      for (const [code, reason] of [[`NOSUCH${m}`, 'unknown'], [expiredCode, 'outside its dates'], [inactiveCode, 'inactive']]) {
        // eslint-disable-next-line no-await-in-loop
        const answer = await applyCouponAsync({
          sessionId: `cart-${m}`, code, customer: buyer, subTotal: 500,
        });
        assert.equal(answer.ok, false, code);
        assert.equal(answer.applied, false, 'it is not applied');
        assert.equal(answer.messageKey, 'ShoppingCart.DiscountCouponCode.WrongDiscount', 'the native message is shown');
        assert.equal(answer.reason, reason);
      }
    });
    assert.equal((await cartCouponsAsync(`cart-${m}`)).length, 0, 'and nothing is stored on the cart');
  });

  test('AC-MKT-001-03-01', async () => {
    const m = mark();
    const saved = await saveDiscountAsync({
      name: `Once-only ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      usePercentage: true,
      discountPercentage: 10,
      requiresCouponCode: true,
      couponCode: `ONCE${m}`,
      discountLimitation: LIMITATION.NTimesOnly,
      limitationTimes: 2,
      customer: await marketingAsync(),
    });
    const order = await repository('Order').insertAsync({
      orderNumber: `MKT-${m}`, orderStatus: 'Complete', paymentStatus: 'Paid', total: 500, storeId: 1, createdOnUtc: new Date().toISOString(),
    });
    await recordUsageAsync({
      discountId: saved.discount.id, orderId: order.id, customerId: (await buyerAsync()).id, amount: 50,
    });
    const first = await limitationCheckAsync({ discount: saved.discount, customer: await buyerAsync() });
    assert.equal(first.allowed, true, 'one use of two is allowed');
    await recordUsageAsync({
      discountId: saved.discount.id, orderId: order.id, customerId: 999, amount: 50,
    });
    const second = await limitationCheckAsync({ discount: saved.discount, customer: await buyerAsync() });
    assert.equal(second.allowed, false, 'the limit is reached, so another shopper is refused');
    assert.equal(second.used, 2);
    assert.match(second.reason, /usage limit/);
    const refused = await withSettingsAsync(
      { 'shoppingcartsettings.showdiscountbox': true },
      async () => applyCouponAsync({
        sessionId: `cart-${m}`, code: `ONCE${m}`, customer: await buyerAsync(), subTotal: 500,
      }),
    );
    assert.equal(refused.applied, false);
  });

  test('AC-MKT-001-03-02', async () => {
    const m = mark();
    const saved = await saveDiscountAsync({
      name: `Once per customer ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      usePercentage: true,
      discountPercentage: 10,
      requiresCouponCode: true,
      couponCode: `PERCUST${m}`,
      discountLimitation: LIMITATION.NTimesPerCustomer,
      limitationTimes: 1,
      customer: await marketingAsync(),
    });
    const buyer = await buyerAsync();
    const order = await repository('Order').insertAsync({
      orderNumber: `MKTC-${m}`, orderStatus: 'Complete', paymentStatus: 'Paid', total: 500, storeId: 1, customerId: buyer.id, createdOnUtc: new Date().toISOString(),
    });
    await recordUsageAsync({
      discountId: saved.discount.id, orderId: order.id, customerId: buyer.id, amount: 50,
    });
    const again = await limitationCheckAsync({ discount: saved.discount, customer: buyer });
    assert.equal(again.allowed, false, 'the same customer is refused');
    assert.match(again.reason, /maximum number of times/);
    const other = await limitationCheckAsync({
      discount: saved.discount, customer: { id: 424242, email: 'other@example.com', roles: ['Registered'] },
    });
    assert.equal(other.allowed, true, 'another customer can still use it');
  });

  test('AC-MKT-001-03-03', async () => {
    const m = mark();
    const saved = await saveDiscountAsync({
      name: `Audited discount ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      usePercentage: true,
      discountPercentage: 10,
      customer: await marketingAsync(),
    });
    assert.equal(saved.activityLog, 'AddNewDiscount', 'the native activity log entry');
    assert.equal(saved.audit, 'AUD-MKT-001', 'and the platform audit event');
    const changed = await saveDiscountAsync({
      id: saved.discount.id,
      name: `Audited discount renamed ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      usePercentage: true,
      discountPercentage: 12,
      customer: await marketingAsync(),
    });
    assert.equal(changed.activityLog, 'EditDiscount');
    const order = await repository('Order').insertAsync({
      orderNumber: `MKTU-${m}`, orderStatus: 'Complete', paymentStatus: 'Paid', total: 500, storeId: 1, createdOnUtc: new Date().toISOString(),
    });
    const usage = await recordUsageAsync({
      discountId: saved.discount.id, orderId: order.id, customerId: (await buyerAsync()).id, amount: 50,
    });
    assert.equal(Number(usage.orderId), Number(order.id), 'a usage row records discount and order');
    const trail = await auditTrailAsync({ entity: 'Discount', entityId: saved.discount.id });
    assert.ok(trail.some((e) => e.event === 'AUD-MKT-001'));
    const log = await repository('ActivityLog').getAllAsync((l) => Number(l.entityId) === Number(saved.discount.id));
    assert.deepEqual(log.map((l) => l.systemKeyword).sort(), ['AddNewDiscount', 'EditDiscount']);
    const deleted = await deleteDiscountAsync({ id: saved.discount.id, customer: await marketingAsync() });
    assert.equal(deleted.activityLog, 'DeleteDiscount');
    const report = await usageReportAsync({ customer: await marketingAsync() });
    assert.ok(report.rows.length >= 1, 'and the usage report lists it');
    assert.ok((await usageHistoryAsync({ discountId: saved.discount.id })).length >= 1);
  });

  test('AC-MKT-001-03-04', async () => {
    const m = mark();
    const saved = await saveDiscountAsync({
      name: `Last use ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      usePercentage: true,
      discountPercentage: 10,
      requiresCouponCode: true,
      couponCode: `LAST${m}`,
      discountLimitation: LIMITATION.NTimesOnly,
      limitationTimes: 1,
      customer: await marketingAsync(),
    });
    const participant = providers('IC-CHK-06').find((p) => p.feature === 'PRD-MKT-001');
    assert.ok(participant, 'MKT-001 is a placement participant (IC-MKT-04 as IC-CHK-06)');
    assert.equal(
      participant.lockKey({ discountIds: [saved.discount.id] }),
      discountLockKey(saved.discount.id),
      'and reserves under the discount lock key',
    );

    // the first checkout reserves
    const first = await placementParticipantAsync({
      phase: 'Reserve',
      discountIds: [saved.discount.id],
      customer: await buyerAsync(),
      checkoutSessionId: `checkout-a-${m}`,
    });
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 200));
    assert.equal(first.reserved, 1);

    // the second is refused and its order is not placed
    const second = await placementParticipantAsync({
      phase: 'Reserve',
      discountIds: [saved.discount.id],
      customer: { id: 7777, email: 'second@example.com', roles: ['Registered'] },
      checkoutSessionId: `checkout-b-${m}`,
    });
    assert.equal(second.ok, false);
    assert.equal(second.messageKey, 'Mkt.DiscountLimitReached');
    assert.equal(second.rule, 'BR-MKT-014');
    assert.match(second.message, /usage limit/);

    // Confirm ends the reservation; MKT writes no second usage row
    const order = await repository('Order').insertAsync({
      orderNumber: `MKTR-${m}`, orderStatus: 'Processing', paymentStatus: 'Paid', total: 500, storeId: 1, createdOnUtc: new Date().toISOString(),
    });
    const confirmed = await placementParticipantAsync({
      phase: 'Confirm', reservation: first.reservation, order,
    });
    assert.equal(confirmed.confirmed, 1);
    assert.equal(confirmed.mktWroteNoUsageRow, true);
    assert.equal(confirmed.usageRowWrittenBy, 'the native placement');
    const rows = await reservationsAsync({ discountId: saved.discount.id });
    assert.equal(rows[0].status, RESERVATION_STATE.confirmed);
    // the native placement writes the usage row the confirmed reservation stands for
    await recordUsageAsync({
      discountId: saved.discount.id, orderId: order.id, customerId: (await buyerAsync()).id, amount: 50,
    });

    // Release ends a reservation without a use, and expiry does the same
    const third = await placementParticipantAsync({
      phase: 'Reserve',
      discountIds: [saved.discount.id],
      customer: await buyerAsync(),
      checkoutSessionId: `checkout-c-${m}`,
    });
    assert.equal(third.ok, false, 'the recorded use now counts against the limit');
    const other = await saveDiscountAsync({
      name: `Release test ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      usePercentage: true,
      discountPercentage: 10,
      discountLimitation: LIMITATION.NTimesOnly,
      limitationTimes: 1,
      customer: await marketingAsync(),
    });
    const held = await placementParticipantAsync({
      phase: 'Reserve', discountIds: [other.discount.id], customer: await buyerAsync(),
    });
    const released = await placementParticipantAsync({
      phase: 'Release', reservation: held.reservation, reason: 'the payment failed',
    });
    assert.equal(released.released, 1);
    assert.equal(released.useCounted, false);
    const expiry = await withSettingsAsync({ 'mkt.discountreservationminutes': 0 }, async () => {
      await placementParticipantAsync({
        phase: 'Reserve', discountIds: [other.discount.id], customer: await buyerAsync(),
      });
      return runReservationExpiryAsync({ at: new Date(Date.now() + 60000) });
    });
    assert.ok(expiry.expired >= 1, 'an expired reservation counts no use');
  });

  test('AC-MKT-PERM-01', async () => {
    const m = mark();
    const refused = await saveDiscountAsync({
      name: `Denied ${m}`, discountType: DISCOUNT_TYPE.AssignedToOrderTotal, customer: await catalogueAsync(),
    });
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Promotions.DiscountsCreateEditDelete');
    const listRefused = await discountsAsync({ customer: await catalogueAsync() });
    assert.equal(listRefused.denied, true);
    assert.equal(listRefused.permission, 'Promotions.DiscountsView');
    const allowed = await saveDiscountAsync({
      name: `Allowed ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderTotal,
      usePercentage: true,
      discountPercentage: 5,
      customer: await marketingAsync(),
    });
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 200));
    assert.ok(Array.isArray(await discountsAsync({ customer: await adminAsync() })));
  });
});

/* ============================== PRD-MKT-002 advanced promotions ======================= */

describe('PRD-MKT-002 advanced promotions', () => {
  test('AC-MKT-002-01-01', async () => {
    const m = mark();
    const product = await productAsync(m, { price: 120 });
    const discount = await saveDiscountAsync({
      name: `Buy one get one ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToSkus,
      usePercentage: false,
      discountAmount: 0,
      productIds: [product.id],
      customer: await marketingAsync(),
    });
    const rule = await saveBuyXGetYAsync({
      discountId: discount.discount.id,
      productIds: [product.id],
      buyQuantity: 1,
      getQuantity: 1,
      customer: await marketingAsync(),
    });
    assert.equal(rule.ok, true, JSON.stringify(rule).slice(0, 200));
    assert.match(rule.formula, /floor\(quantity \/ \(X \+ Y\)\) x Y/);

    const line = {
      productId: product.id, quantity: 2, unitPrice: 120,
    };
    const answer = await lineSubtotalAsync({
      item: line,
      native: {
        subTotal: 240, discountAmount: 0, appliedDiscounts: [], maximumDiscountQty: null,
      },
      customer: await buyerAsync(),
    });
    assert.equal(answer.buyXGetY.applied, true, JSON.stringify(answer).slice(0, 300));
    assert.equal(answer.buyXGetY.freeUnits, 1, 'one unit is free');
    assert.equal(answer.subTotal, 120, 'the line subtotal equals the price of one unit');
    assert.equal(answer.discountAmount, 120, 'and the saving is the line discount');
  });

  test('AC-MKT-002-01-02', async () => {
    const m = mark();
    const product = await productAsync(m, { price: 50 });
    const discount = await saveDiscountAsync({
      name: `BOGO quantities ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToSkus,
      usePercentage: false,
      discountAmount: 0,
      productIds: [product.id],
      customer: await marketingAsync(),
    });
    await saveBuyXGetYAsync({
      discountId: discount.discount.id,
      productIds: [product.id],
      buyQuantity: 1,
      getQuantity: 1,
      customer: await marketingAsync(),
    });
    assert.equal(freeUnits(1, 1, 1), 0, 'with one unit no unit is free');
    assert.equal(freeUnits(2, 1, 1), 1);
    assert.equal(freeUnits(3, 1, 1), 1, 'with three units one unit is free');
    assert.equal(freeUnits(4, 1, 1), 2);
    const one = await lineSubtotalAsync({
      item: { productId: product.id, quantity: 1, unitPrice: 50 },
      native: {
        subTotal: 50, discountAmount: 0, appliedDiscounts: [], maximumDiscountQty: null,
      },
    });
    assert.equal(one.discountAmount, 0);
    const three = await lineSubtotalAsync({
      item: { productId: product.id, quantity: 3, unitPrice: 50 },
      native: {
        subTotal: 150, discountAmount: 0, appliedDiscounts: [], maximumDiscountQty: null,
      },
    });
    assert.equal(three.buyXGetY.freeUnits, 1);
    assert.equal(three.subTotal, 100);
  });

  test('AC-MKT-002-01-03', async () => {
    const m = mark();
    const adjuster = subtotalAdjusterRegistered();
    assert.ok(adjuster, 'the one line subtotal adjuster is registered');
    assert.equal(adjuster.feature, 'PRD-MKT-002', 'by MKT-002');
    const product = await productAsync(m, { price: 80 });
    const discount = await saveDiscountAsync({
      name: `BOGO on the one path ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToSkus,
      usePercentage: false,
      discountAmount: 0,
      productIds: [product.id],
      customer: await marketingAsync(),
    });
    await saveBuyXGetYAsync({
      discountId: discount.discount.id,
      productIds: [product.id],
      buyQuantity: 1,
      getQuantity: 1,
      customer: await marketingAsync(),
    });
    // the same GetSubTotalAsync the cart, the order totals and the placement all use
    const through = await subTotalAsync({
      item: { productId: product.id, quantity: 2, unitPrice: 80 },
      customer: await buyerAsync(),
      storeId: 1,
    });
    assert.equal(through.adjustedBy, 'PRD-MKT-002', 'and it is what the one path calls');
    assert.equal(through.subTotal, 80, 'so the order line stores the discounted subtotal');
    assert.equal(through.discountAmount, 80, 'and the discount amount');
  });

  test('AC-MKT-002-01-04', async () => {
    const m = mark();
    const product = await productAsync(m, { price: 100 });
    const discount = await saveDiscountAsync({
      name: `BOGO small ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToSkus,
      usePercentage: false,
      discountAmount: 0,
      productIds: [product.id],
      isCumulative: false,
      customer: await marketingAsync(),
    });
    await saveBuyXGetYAsync({
      discountId: discount.discount.id,
      productIds: [product.id],
      buyQuantity: 3,
      getQuantity: 1,
      customer: await marketingAsync(),
    });
    // the other saving is larger, so only it applies
    const answer = await lineSubtotalAsync({
      item: { productId: product.id, quantity: 4, unitPrice: 100 },
      native: {
        subTotal: 400,
        discountAmount: 200,
        appliedDiscounts: [{ id: 0, name: 'a larger discount' }],
        maximumDiscountQty: null,
      },
    });
    assert.equal(answer.buyXGetY.applied, false, 'only the larger saving applies');
    assert.equal(answer.discountAmount, 200);
    // and when the buy-X-get-Y saving is the larger one it wins
    const larger = await lineSubtotalAsync({
      item: { productId: product.id, quantity: 4, unitPrice: 100 },
      native: {
        subTotal: 400, discountAmount: 50, appliedDiscounts: [], maximumDiscountQty: null,
      },
    });
    assert.equal(larger.buyXGetY.applied, true);
    assert.equal(larger.discountAmount, 100);
  });

  test('AC-MKT-002-02-01', async () => {
    const m = mark();
    const bands = [];
    for (const [index, [lower, upper, percentage]] of [[0, 1000, 5], [1000, 5000, 10], [5000, null, 15]].entries()) {
      const saved = await saveDiscountAsync({
        name: `Band ${index + 1} ${m}`,
        discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
        usePercentage: true,
        discountPercentage: percentage,
        isCumulative: false,
        customer: await marketingAsync(),
      });
      await saveRequirementAsync({
        discountId: saved.discount.id,
        ruleSystemName: REQUIREMENT_RULES.spendBand,
        settings: { lowerBound: lower, upperBound: upper },
        customer: await marketingAsync(),
      });
      bands.push(saved.discount);
    }
    const { requirementsMetAsync } = await import('../../packages/server/src/plugins/product-mkt/services/discounts.js');
    const buyer = await buyerAsync();
    const met = [];
    for (const band of bands) {
      // eslint-disable-next-line no-await-in-loop
      met.push({ name: band.name, ...await requirementsMetAsync({ discount: band, customer: buyer, subTotal: 2000 }) });
    }
    const inside = met.filter((b) => b.met);
    assert.equal(inside.length, 1, `only one band applies: ${JSON.stringify(met).slice(0, 300)}`);
    assert.equal(inside[0].name, `Band 2 ${m}`, 'the band the subtotal falls inside');
    // and the three are non-cumulative, so at most one of them is ever applied
    const inBand2 = await applicableDiscountsAsync({
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      amount: 2000,
      subTotal: 2000,
      customer: buyer,
    });
    const refused = bands
      .filter((b) => b.name !== `Band 2 ${m}`)
      .map((b) => inBand2.notApplied.find((d) => Number(d.id) === Number(b.id)));
    assert.ok(refused.every((r) => r && /outside \[/.test(r.reason)), 'the other two bands are out of range');
    const bandsApplied = inBand2.applied
      .filter((d) => bands.some((b) => Number(b.id) === Number(d.id)));
    assert.ok(bandsApplied.length <= 1, 'at most one band is applied');
  });

  test('AC-MKT-002-02-02', async () => {
    const m = mark();
    const saved = await saveDiscountAsync({
      name: `Lower bound band ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      usePercentage: true,
      discountPercentage: 10,
      customer: await marketingAsync(),
    });
    await saveRequirementAsync({
      discountId: saved.discount.id,
      ruleSystemName: REQUIREMENT_RULES.spendBand,
      settings: { lowerBound: 1000, upperBound: 5000 },
      customer: await marketingAsync(),
    });
    // the band rule itself is what this criterion is about, so it is asked directly: the
    // preferred-discount choice of BR-MKT-001 is AC-MKT-002-02-01's subject, not this one's
    const { requirementsMetAsync } = await import('../../packages/server/src/plugins/product-mkt/services/discounts.js');
    const atLower = await requirementsMetAsync({
      discount: saved.discount, customer: await buyerAsync(), subTotal: 1000,
    });
    assert.equal(atLower.met, true, 'the lower bound is inclusive');
    const atUpper = await requirementsMetAsync({
      discount: saved.discount, customer: await buyerAsync(), subTotal: 5000,
    });
    assert.equal(atUpper.met, false, 'and the upper bound exclusive');
    assert.match(atUpper.failed[0].reason, /\[1000, 5000\)/);
    const inside = await requirementsMetAsync({
      discount: saved.discount, customer: await buyerAsync(), subTotal: 4999.99,
    });
    assert.equal(inside.met, true);
  });

  test('AC-MKT-002-03-01', async () => {
    const m = mark();
    const a = await productAsync(`${m}a`);
    const b = await productAsync(`${m}b`);
    const c = await productAsync(`${m}c`);
    const saved = await saveDiscountAsync({
      name: `Bundle ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToSkus,
      usePercentage: true,
      discountPercentage: 20,
      productIds: [a.id, b.id, c.id],
      customer: await marketingAsync(),
    });
    await saveRequirementAsync({
      discountId: saved.discount.id,
      ruleSystemName: REQUIREMENT_RULES.bundleSet,
      settings: { productIds: [a.id, b.id, c.id] },
      customer: await marketingAsync(),
    });
    const full = [{ productId: a.id }, { productId: b.id }, { productId: c.id }];
    for (const product of [a, b, c]) {
      const answer = await applicableDiscountsAsync({
        discountType: DISCOUNT_TYPE.AssignedToSkus,
        amount: 100,
        product,
        cart: full,
        customer: await buyerAsync(),
      });
      assert.ok(
        answer.applied.some((d) => Number(d.id) === Number(saved.discount.id)),
        'the discount applies to each of the three lines',
      );
    }
    const short = [{ productId: a.id }, { productId: b.id }];
    for (const product of [a, b]) {
      const answer = await applicableDiscountsAsync({
        discountType: DISCOUNT_TYPE.AssignedToSkus,
        amount: 100,
        product,
        cart: short,
        customer: await buyerAsync(),
      });
      assert.equal(
        answer.applied.some((d) => Number(d.id) === Number(saved.discount.id)),
        false,
        'removing one removes the discount from all',
      );
    }
  });
});

/* ============================ PRD-MKT-014 seller-managed pricing ====================== */

describe('PRD-MKT-014 seller-managed pricing and promotions', () => {
  test('AC-MKT-014-01-01', async () => {
    const m = mark();
    const seller = await sellerAsync(m);
    const other = await sellerAsync(`${m}o`);
    const mine = await productAsync(m, { vendorId: seller.id, price: 200 });
    const theirs = await productAsync(`${m}t`, { vendorId: other.id, price: 300 });
    const user = await sellerUserAsync(seller.id);
    const saved = await saveSellerPriceAsync({ productId: mine.id, price: 250, customer: user });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 300));
    assert.equal(Number(saved.product.price), 250, 'the price is saved');
    const refused = await saveSellerPriceAsync({ productId: theirs.id, price: 1, customer: user });
    assert.equal(refused.ok, false, 'another seller product is not editable');
    assert.equal(refused.nativeScoping, true);
    assert.equal(refused.nothingChanged, true);
    assert.equal(Number((await repository('Product').getByIdAsync(theirs.id)).price), 300);
  });

  test('AC-MKT-014-01-02', async () => {
    const m = mark();
    const seller = await sellerAsync(m);
    const product = await productAsync(m, { vendorId: seller.id, price: 200 });
    const user = await sellerUserAsync(seller.id);
    const from = new Date(Date.now() - 3600000).toISOString();
    const to = new Date(Date.now() + 3600000).toISOString();
    const saved = await saveSellerPriceAsync({
      productId: product.id,
      tierPrice: {
        quantity: 10, price: 150, startDateTimeUtc: from, endDateTimeUtc: to,
      },
      customer: user,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));
    const inside = await sellerPriceForAsync({ productId: product.id, quantity: 10, customer: user });
    assert.ok(inside.tierPrice, 'the tier price applies inside the window');
    assert.equal(Number(inside.tierPrice.price), 150);
    const outside = await sellerPriceForAsync({
      productId: product.id, quantity: 10, customer: user, at: new Date(Date.now() + 10 * 86400000),
    });
    assert.equal(outside.tierPrice, null, 'outside the window the base price applies');
    assert.equal(Number(outside.price), 200);
  });

  test('AC-MKT-014-01-03', async () => {
    const m = mark();
    const seller = await sellerAsync(m);
    const product = await productAsync(m, { vendorId: seller.id, price: 200 });
    const user = await sellerUserAsync(seller.id);
    const saved = await saveSellerPriceAsync({ productId: product.id, price: 275, customer: user });
    assert.equal(saved.audit, 'AUD-MKT-004');
    const trail = await auditTrailAsync({ entity: 'Product', entityId: product.id });
    const entry = trail.find((e) => e.event === 'AUD-MKT-004');
    assert.ok(entry, 'the change is in the platform audit trail');
    assert.equal(Number(entry.before.price), 200);
    assert.equal(Number(entry.after.price), 275);
  });

  test('AC-MKT-014-02-01', async () => {
    const m = mark();
    const seller = await sellerAsync(m);
    const mine = await productAsync(m, { vendorId: seller.id });
    const user = await sellerUserAsync(seller.id);
    const saved = await saveDiscountAsync({
      name: `Seller discount ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderTotal,
      usePercentage: true,
      discountPercentage: 10,
      productIds: [mine.id],
      startDateUtc: new Date(Date.now() - 3600000).toISOString(),
      endDateUtc: new Date(Date.now() + 3600000).toISOString(),
      customer: user,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 300));
    assert.equal(Number(saved.vendorId), Number(seller.id), 'VendorId is set to the seller');
    assert.equal(saved.discountType, DISCOUNT_TYPE.AssignedToSkus, 'and the type is Assigned to SKUs');
    const answer = await applicableDiscountsAsync({
      discountType: DISCOUNT_TYPE.AssignedToSkus,
      amount: 100,
      product: mine,
      customer: await buyerAsync(),
    });
    assert.ok(
      answer.applied.some((d) => Number(d.id) === Number(saved.discount.id)),
      'it applies to the seller mapped product between its dates',
    );
  });

  test('AC-MKT-014-02-02', async () => {
    const m = mark();
    // Withdrawn (VER-500): the native actions force the type and skip another seller's products
    const seller = await sellerAsync(m);
    const other = await sellerAsync(`${m}o`);
    const mine = await productAsync(m, { vendorId: seller.id });
    const theirs = await productAsync(`${m}t`, { vendorId: other.id });
    const user = await sellerUserAsync(seller.id);
    const saved = await saveDiscountAsync({
      name: `Forced type ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderSubTotal,
      usePercentage: true,
      discountPercentage: 10,
      productIds: [mine.id, theirs.id],
      customer: user,
    });
    assert.equal(saved.discountType, DISCOUNT_TYPE.AssignedToSkus, 'the type is forced natively');
    assert.deepEqual(saved.skippedProducts, [theirs.id], "another seller's product is skipped");
    assert.deepEqual(saved.discount.productIds, [mine.id]);
  });

  test('AC-MKT-014-02-03', async () => {
    const m = mark();
    const seller = await sellerAsync(m);
    const other = await sellerAsync(`${m}o`);
    const saved = await saveDiscountAsync({
      name: `Mine only ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToSkus,
      usePercentage: true,
      discountPercentage: 10,
      customer: await sellerUserAsync(seller.id),
    });
    const refused = await saveDiscountAsync({
      id: saved.discount.id,
      name: `Stolen ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToSkus,
      usePercentage: true,
      discountPercentage: 50,
      customer: await sellerUserAsync(other.id),
    });
    assert.equal(refused.ok, false, 'another seller cannot open or edit it');
    assert.match(refused.message, /not your discount/);
    assert.equal(refused.nothingChanged, true);
    const unchanged = await repository('Discount').getByIdAsync(saved.discount.id);
    assert.equal(Number(unchanged.discountPercentage), 10);
  });

  test('AC-MKT-014-02-04', async () => {
    const m = mark();
    const seller = await sellerAsync(m);
    const other = await sellerAsync(`${m}o`);
    const mine = await productAsync(m, { vendorId: seller.id });
    const theirs = await productAsync(`${m}t`, { vendorId: other.id });
    const user = await sellerUserAsync(seller.id);
    const saved = await saveDiscountAsync({
      name: `Native scope ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToOrderTotal,
      usePercentage: true,
      discountPercentage: 10,
      productIds: [mine.id, theirs.id],
      customer: user,
    });
    assert.equal(saved.discountType, DISCOUNT_TYPE.AssignedToSkus, 'saved as Assigned to SKUs');
    assert.equal(Number(saved.vendorId), Number(seller.id), "with the seller's VendorId");
    assert.deepEqual(saved.skippedProducts, [theirs.id], "the other seller's product is skipped");
    const theirDiscount = await saveDiscountAsync({
      name: `Theirs ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToSkus,
      usePercentage: true,
      discountPercentage: 10,
      customer: await sellerUserAsync(other.id),
    });
    const refused = await saveDiscountAsync({
      id: theirDiscount.discount.id,
      name: `Pushed ${m}`,
      discountType: DISCOUNT_TYPE.AssignedToSkus,
      productIds: [mine.id],
      usePercentage: true,
      discountPercentage: 10,
      customer: user,
    });
    assert.match(refused.message, /not your discount/, 'and the other seller discount is refused');
    assert.equal(refused.rule, 'BR-MKT-011');
  });
});
