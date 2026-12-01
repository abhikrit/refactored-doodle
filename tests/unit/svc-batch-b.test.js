// PRD-SVC-003 Booking changes, cancellations and no-shows; PRD-SVC-004 Deposits and advance
// payment for bookings. One test per acceptance criterion, named by the AC ID.
//
// Both features are held by FG-06 and PO-REC-v8, so the prototype builds the PRD's Proposed
// option and labels it, and the tests check that option.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { providers } from '../../packages/server/src/core/providers.js';

let api;
let vendorId;

before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 12; n += 1) {
    await saveSettingAsync(`productfeature.prd-svc-${String(n).padStart(3, '0')}`, true, 0);
  }
  await saveSettingAsync('servicessettings.noshowgraceminutes', 30, 0);
  await saveSettingAsync('servicessettings.balanceoverdueaction', 'remind', 0);
  const seller = await repository('Customer').getOneAsync((c) => c.email === 'seller@example.com');
  vendorId = Number(seller.vendorId);
});
after(() => api?.stop());

const now = () => new Date().toISOString();
const inHours = (hours) => new Date(Date.now() + hours * 3600000).toISOString();

async function serviceProductAsync({ name, price = 2000 } = {}) {
  return repository('Product').insertAsync({
    name,
    sku: `SVCB-${name.replace(/\W+/g, '-').toUpperCase()}`,
    price,
    published: true,
    isShipEnabled: false,
    manageInventoryMethod: 'DontManageStock',
    vendorId,
    storeId: 1,
    createdOnUtc: now(),
  });
}

async function slotAsync({ productId, startsInHours = 72, capacity = 2 }) {
  return repository('BookingSlot').insertAsync({
    productId: Number(productId),
    start: inHours(startsInHours),
    end: inHours(startsInHours + 1),
    capacity,
    storeId: 1,
    createdOnUtc: now(),
  });
}

/** A paid order with one service line, and the booking that line holds. */
async function paidBookingAsync({
  productId, price = 2000, startsInHours = 72, capacity = 2, customerSession = SESSIONS.buyer,
  paymentStatus = 'Paid',
}) {
  const buyer = await api.actorAsync(customerSession);
  const order = await repository('Order').insertAsync({
    customerId: buyer.id,
    orderNumber: `SVC-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    orderStatus: 'Processing',
    paymentStatus,
    // the fields the rest of the prototype records an order with
    total: price,
    subtotal: price,
    orderTotal: price,
    paidDateUtc: paymentStatus === 'Paid' ? now() : null,
    createdOnUtc: now(),
    storeId: 1,
  });
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: Number(productId),
    quantity: 1,
    unitPrice: price,
    priceInclTax: price,
    subtotal: price,
    storeId: 1,
  });
  // a paid order needs its payment transaction: PAY refuses a refund on an order with none
  if (paymentStatus === 'Paid' && price > 0) {
    await repository('PaymentTransaction').insertAsync({
      orderId: order.id,
      orderNumber: order.orderNumber,
      amount: price,
      status: 'Successful',
      paymentMethodSystemName: 'Payments.BankTransfer',
      createdOnUtc: now(),
    });
  }
  const slot = await slotAsync({ productId, startsInHours, capacity });
  const booking = await repository('Booking').insertAsync({
    slotId: slot.id,
    productId: Number(productId),
    orderItemId: item.id,
    customerId: buyer.id,
    status: 'Confirmed',
    confirmedOnUtc: now(),
    createdOnUtc: now(),
    storeId: 1,
  });
  return {
    order, item, slot, booking, buyer,
  };
}

/* ====================================================== PRD-SVC-003 ==================== */

describe('PRD-SVC-003 booking changes, cancellations and no-shows', () => {
  test('AC-SVC-003-03-01', async () => {
    // "a service policy is saved with a free-change period, a fee type and value, and a maximum
    //  number of reschedules, then the policy is versioned with an effective date; bookings keep
    //  the version in force when they were made; audited (AUD-SVC-003)"
    const product = await serviceProductAsync({ name: 'Versioned policy service' });
    const first = await api.post('/api/services/policies', {
      productId: product.id,
      type: 'Cancellation',
      values: {
        freeChangePeriodHours: 24, feeType: 'fixed', feeValue: 300, maximumReschedules: 2,
      },
      effectiveFromUtc: '2026-01-01T00:00:00.000Z',
    });
    assert.equal(first.ok, true, first.message);
    assert.equal(first.version, 1);
    assert.equal(first.versioned, true);
    assert.equal(first.rule, 'BR-SVC-020');
    assert.equal(first.held.label, 'Prototype default - decision FG-06 pending');
    const second = await api.post('/api/services/policies', {
      productId: product.id,
      type: 'Cancellation',
      values: {
        freeChangePeriodHours: 48, feeType: 'percentage', feeValue: 25, maximumReschedules: 1,
      },
      effectiveFromUtc: '2026-06-01T00:00:00.000Z',
    });
    assert.equal(second.version, 2, 'a new version, not an overwrite');
    const inForceEarly = await api.get(`/api/services/policies/in-force?productId=${product.id}`
      + '&type=Cancellation&at=2026-03-01T00:00:00.000Z');
    assert.equal(inForceEarly.version, 1, 'the version in force at that date');
    const inForceLate = await api.get(`/api/services/policies/in-force?productId=${product.id}`
      + '&type=Cancellation&at=2026-07-01T00:00:00.000Z');
    assert.equal(inForceLate.version, 2);
    const trail = await auditTrailAsync({ entity: 'ServicePolicy', entityId: second.policy.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SVC-003'), 'AUD-SVC-003 is written');
  });

  test('AC-SVC-003-01-01', async () => {
    // "a booking is Confirmed, the start is further away than the free-change period and the
    //  reschedule count is below the maximum, when the shopper picks another free slot, then SVC
    //  calls IC-CAT-07 Move, the count increases and a confirmation is sent; a full new slot is
    //  refused with Cat.SlotFull and nothing changes"
    const product = await serviceProductAsync({ name: 'Reschedulable service' });
    await api.post('/api/services/policies', {
      productId: product.id,
      type: 'Cancellation',
      values: { freeChangePeriodHours: 24, feeType: 'fixed', feeValue: 0, maximumReschedules: 2 },
    });
    const made = await paidBookingAsync({ productId: product.id, startsInHours: 72 });
    const target = await slotAsync({ productId: product.id, startsInHours: 96, capacity: 1 });
    const moved = await api.post('/api/services/bookings/reschedule', {
      bookingId: made.booking.id, toSlotId: target.id,
    }, SESSIONS.buyer);
    assert.equal(moved.ok, true, JSON.stringify(moved));
    assert.equal(moved.movedThrough, 'IC-CAT-07 Move');
    assert.equal(moved.oldPlaceFreedBy, 'PRD-CAT-027 (BR-CAT-021)');
    assert.equal(moved.rescheduleCount, 1);
    assert.equal(moved.notification.code, 'Svc.Core.BookingRescheduled');
    assert.equal(moved.notification.sentBy, 'PRD-TRK-005');
    // a full slot refuses the move and nothing changes
    const full = await slotAsync({ productId: product.id, startsInHours: 120, capacity: 1 });
    await repository('Booking').insertAsync({
      slotId: full.id, productId: product.id, status: 'Confirmed', storeId: 1,
    });
    const refused = await api.post('/api/services/bookings/reschedule', {
      bookingId: made.booking.id, toSlotId: full.id,
    }, SESSIONS.buyer);
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Cat.SlotFull');
    assert.equal(refused.nothingChanged, true);
    assert.equal(refused.refusedBy, 'PRD-CAT-027');
    const still = await repository('Booking').getByIdAsync(made.booking.id);
    assert.equal(Number(still.slotId), Number(target.id), 'the booking did not move');
  });

  test('AC-SVC-003-01-02', async () => {
    // "the free-change period has passed or the maximum is reached, when the shopper tries to
    //  reschedule, then it is refused with Svc.RescheduleNotAllowed"
    const product = await serviceProductAsync({ name: 'Late reschedule service' });
    await api.post('/api/services/policies', {
      productId: product.id,
      type: 'Cancellation',
      values: { freeChangePeriodHours: 48, feeType: 'fixed', feeValue: 100, maximumReschedules: 1 },
    });
    // the start is only four hours away, inside the 48-hour free-change period
    const soon = await paidBookingAsync({ productId: product.id, startsInHours: 4 });
    const target = await slotAsync({ productId: product.id, startsInHours: 96 });
    const refused = await api.post('/api/services/bookings/reschedule', {
      bookingId: soon.booking.id, toSlotId: target.id,
    }, SESSIONS.buyer);
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Svc.RescheduleNotAllowed');
    assert.equal(refused.message, 'This booking can no longer be changed online. Please contact us.');
    assert.equal(refused.insideFreePeriod, false);
    assert.equal(refused.nothingChanged, true);
    // and the maximum
    const far = await paidBookingAsync({ productId: product.id, startsInHours: 200 });
    const one = await slotAsync({ productId: product.id, startsInHours: 210 });
    const two = await slotAsync({ productId: product.id, startsInHours: 220 });
    const firstMove = await api.post('/api/services/bookings/reschedule', {
      bookingId: far.booking.id, toSlotId: one.id,
    }, SESSIONS.buyer);
    assert.equal(firstMove.ok, true, JSON.stringify(firstMove));
    const overMaximum = await api.post('/api/services/bookings/reschedule', {
      bookingId: far.booking.id, toSlotId: two.id,
    }, SESSIONS.buyer);
    assert.equal(overMaximum.messageKey, 'Svc.RescheduleNotAllowed');
    assert.equal(overMaximum.maximumReschedules, 1);
    assert.equal(overMaximum.rescheduleCount, 1);
  });

  test('AC-SVC-003-02-01', async () => {
    // "a paid booking is cancelled by the shopper inside the free-change period, then SVC records
    //  CancelledByCustomer through IC-CAT-07 RecordOutcome, which releases the place, and a full
    //  refund of the amount paid is requested through a RET-005 trigger (source
    //  BookingCancellation)"
    const product = await serviceProductAsync({ name: 'Free cancel service', price: 2000 });
    await api.post('/api/services/policies', {
      productId: product.id,
      type: 'Cancellation',
      values: { freeChangePeriodHours: 24, feeType: 'fixed', feeValue: 500, maximumReschedules: 2 },
    });
    const made = await paidBookingAsync({ productId: product.id, price: 2000, startsInHours: 72 });
    const cancelled = await api.post('/api/services/bookings/cancel', {
      bookingId: made.booking.id, confirmed: true,
    }, SESSIONS.buyer);
    assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
    assert.equal(cancelled.outcome, 'CancelledByCustomer');
    assert.equal(cancelled.placeFreed, true, 'the place is released');
    assert.equal(cancelled.bookingState, 'Released');
    assert.equal(cancelled.fee, 0, 'inside the free period there is no fee');
    assert.equal(cancelled.refund, 2000, 'a full refund of the amount paid');
    assert.equal(cancelled.refundSource, 'BookingCancellation');
    assert.equal(cancelled.refundOwner, 'PRD-RET-005');
    assert.equal(cancelled.neverCallsPay016, true);
    assert.equal(cancelled.refundTrigger.ok, true, JSON.stringify(cancelled.refundTrigger));
  });

  test('AC-SVC-003-02-02', async () => {
    // "a paid booking is cancelled after the free-change period, when the shopper opens the cancel
    //  step, then the fee and the refund (paid minus fee, never below zero) are shown with
    //  Svc.CancellationFee before confirmation; on confirmation a RET-005 trigger requests that
    //  amount"
    const product = await serviceProductAsync({ name: 'Fee cancel service', price: 2000 });
    await api.post('/api/services/policies', {
      productId: product.id,
      type: 'Cancellation',
      values: { freeChangePeriodHours: 96, feeType: 'percentage', feeValue: 25, maximumReschedules: 2 },
    });
    const made = await paidBookingAsync({ productId: product.id, price: 2000, startsInHours: 12 });
    const shown = await api.post('/api/services/bookings/cancel', {
      bookingId: made.booking.id, confirmed: false,
    }, SESSIONS.buyer);
    assert.equal(shown.confirmationNeeded, true, 'the amounts are shown before confirmation');
    assert.equal(shown.fee, 500, '25 per cent of 2000');
    assert.equal(shown.refund, 1500, 'paid minus fee');
    assert.equal(shown.messageKey, 'Svc.CancellationFee');
    assert.equal(shown.message, 'A cancellation fee applies. The amount shown will be refunded.');
    const done = await api.post('/api/services/bookings/cancel', {
      bookingId: made.booking.id, confirmed: true,
    }, SESSIONS.buyer);
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.equal(done.fee, 500);
    assert.equal(done.refund, 1500);
    assert.equal(done.refundTrigger.ok, true, JSON.stringify(done.refundTrigger));
    assert.equal(done.notification.code, 'Svc.Core.CancellationFeeApplied');
  });

  test('AC-SVC-003-02-03', async () => {
    // "an order holding a booking is cancelled through the native storefront CancelOrder action,
    //  then the SVC rules apply first; for an unpaid order the native cancellation then runs; for
    //  a paid order the native cancel is not run and the SVC cancellation applies"
    const product = await serviceProductAsync({ name: 'Storefront cancel service', price: 1000 });
    await api.post('/api/services/policies', {
      productId: product.id,
      type: 'Cancellation',
      values: { freeChangePeriodHours: 24, feeType: 'fixed', feeValue: 0, maximumReschedules: 2 },
    });
    const unpaid = await paidBookingAsync({
      productId: product.id, price: 1000, startsInHours: 72, paymentStatus: 'Pending',
    });
    const unpaidOut = await api.post(`/api/services/orders/${unpaid.order.id}/storefront-cancel`, {
      confirmed: true,
    }, SESSIONS.buyer);
    assert.equal(unpaidOut.svcRulesApplied, true, 'the SVC rules run first');
    assert.equal(unpaidOut.filter, 'OrderController.CancelOrder');
    assert.equal(unpaidOut.nativeCancelRuns, true, 'an unpaid order still runs the native cancel');
    const paid = await paidBookingAsync({ productId: product.id, price: 1000, startsInHours: 72 });
    const paidOut = await api.post(`/api/services/orders/${paid.order.id}/storefront-cancel`, {
      confirmed: true,
    }, SESSIONS.buyer);
    assert.equal(paidOut.svcRulesApplied, true);
    assert.equal(paidOut.nativeCancelRuns, false, 'a paid order does not run the native cancel');
    assert.equal(paidOut.nativeCancelSkippedBecausePaid, true);
    assert.equal(paidOut.bookings[0].refund, 1000);
  });

  test('AC-SVC-003-04-01', async () => {
    // "a booking is Confirmed and its start plus the grace period has passed, when the provider
    //  records Customer no-show, then SVC records NoShowCustomer through IC-CAT-07 RecordOutcome
    //  (Completed); no refund is raised unless the policy says so; audited (AUD-SVC-002)"
    const product = await serviceProductAsync({ name: 'No-show service' });
    const made = await paidBookingAsync({ productId: product.id, startsInHours: -2 });
    const tooEarly = await paidBookingAsync({ productId: product.id, startsInHours: 2 });
    const refused = await api.post('/api/services/bookings/no-show-customer', {
      bookingId: tooEarly.booking.id,
    }, SESSIONS.seller);
    assert.equal(refused.ok, false, 'not before the start plus the grace period');
    assert.equal(refused.reason, 'the start plus the grace period has not passed');
    const recorded = await api.post('/api/services/bookings/no-show-customer', {
      bookingId: made.booking.id,
    }, SESSIONS.seller);
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
    assert.equal(recorded.outcome, 'NoShowCustomer');
    assert.equal(recorded.bookingState, 'Completed');
    assert.equal(recorded.placeFreed, false, 'a no-show does not free the place');
    assert.equal(recorded.refundRaised, false, 'no refund unless the policy says so');
    assert.equal(recorded.depositFollows, 'PRD-SVC-004');
    const trail = await auditTrailAsync({ entity: 'Booking', entityId: made.booking.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SVC-002'), 'AUD-SVC-002 is written');
  });

  test('AC-SVC-003-05-01', async () => {
    // "a booking is Confirmed, when operations staff confirm a provider no-show reported by the
    //  shopper or provider, then SVC records NoShowProvider, a full refund is requested (source
    //  ProviderNoShow) and the shopper is offered free slots to rebook without a fee"
    const product = await serviceProductAsync({ name: 'Provider no-show service', price: 1800 });
    const made = await paidBookingAsync({ productId: product.id, price: 1800, startsInHours: -2 });
    await slotAsync({ productId: product.id, startsInHours: 120 });
    const confirmed = await api.post('/api/services/bookings/no-show-provider', {
      bookingId: made.booking.id, reportedBy: 'the shopper',
    }, SESSIONS.operations);
    assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
    assert.equal(confirmed.outcome, 'NoShowProvider');
    assert.equal(confirmed.fullRefund, true);
    assert.equal(confirmed.refund, 1800);
    assert.equal(confirmed.refundSource, 'ProviderNoShow');
    assert.equal(confirmed.rule, 'BR-SVC-022');
    assert.equal(confirmed.rebookOffer.feeFree, true);
    assert.ok(confirmed.rebookOffer.slots.length > 0, 'free slots are offered');
  });

  test('AC-SVC-003-03-02', async () => {
    // "the provider cancels a booking, when the cancellation is saved with a reason, then SVC
    //  records CancelledByProvider (place released) and a full refund is requested (source
    //  BookingCancellation); the shopper is notified"
    const product = await serviceProductAsync({ name: 'Provider cancel service', price: 1200 });
    const made = await paidBookingAsync({ productId: product.id, price: 1200, startsInHours: 48 });
    const noReason = await api.post('/api/services/bookings/cancel-by-provider', {
      bookingId: made.booking.id,
    }, SESSIONS.seller);
    assert.equal(noReason.ok, false, 'a provider cancellation records a reason');
    const cancelled = await api.post('/api/services/bookings/cancel-by-provider', {
      bookingId: made.booking.id, reason: 'the fitter is ill',
    }, SESSIONS.seller);
    assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
    assert.equal(cancelled.outcome, 'CancelledByProvider');
    assert.equal(cancelled.placeFreed, true, 'the place is released');
    assert.equal(cancelled.fee, 0);
    assert.equal(cancelled.refund, 1200, 'a full refund');
    assert.equal(cancelled.refundSource, 'BookingCancellation');
    assert.equal(cancelled.notification.code, 'Svc.Core.BookingCancelled');
    assert.equal(cancelled.notification.sent, true, 'the shopper is notified');
  });
});

/* ====================================================== PRD-SVC-004 ==================== */

describe('PRD-SVC-004 deposits and advance payment', () => {
  test('AC-SVC-004-01-01', async () => {
    // "a payment plan Deposit is set for a service with a fixed or percentage deposit and a
    //  balance due point, then the plan is versioned and a booking keeps the version in force"
    const product = await serviceProductAsync({ name: 'Deposit plan service', price: 4000 });
    const saved = await api.post('/api/services/plans/policy', {
      productId: product.id,
      planType: 'Deposit',
      depositPercent: 25,
      balanceDuePoint: 'BeforeStart',
      overdueAction: 'remind',
      effectiveFromUtc: '2026-01-01T00:00:00.000Z',
    });
    assert.equal(saved.ok, true, saved.message);
    assert.equal(saved.version, 1);
    assert.equal(saved.versioned, true);
    assert.equal(saved.rule, 'BR-SVC-020');
    const plan = await api.get(`/api/services/plans/for-service?productId=${product.id}`);
    assert.equal(plan.planType, 'Deposit');
    assert.equal(plan.depositPercent, 25);
    assert.equal(plan.balanceDuePoint, 'BeforeStart');
    assert.equal(plan.version, 1, 'the version a booking would keep');
  });

  test('AC-SVC-004-02-01', async () => {
    // "a service has plan Deposit and the shopper books it, when the cart line is priced, then the
    //  line unit price is the deposit amount, set by the SVC handler of the unit-price event as
    //  the plan share of the full unit price from the native service (CAT-042 owns
    //  IPriceCalculationService, so the CAT price precedence is kept); the order is placed and
    //  paid in full for that amount; the plan records order 1 as the deposit"
    const product = await serviceProductAsync({ name: 'Deposit booking service', price: 4000 });
    await api.post('/api/services/plans/policy', {
      productId: product.id, planType: 'Deposit', depositPercent: 25, balanceDuePoint: 'BeforeStart',
    });
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const line = await repository('ShoppingCartItem').insertAsync({
      customerId: buyer.id, productId: product.id, quantity: 1, cartType: 1, storeId: 1,
    });
    const priced = await api.post('/api/services/plans/cart-price', {
      cartItemId: line.id, productId: product.id, part: 'Deposit',
    }, SESSIONS.buyer);
    assert.equal(priced.ok, true, priced.message);
    assert.equal(priced.fullUnitPrice, 4000);
    assert.equal(priced.unitPrice, 1000, 'the deposit is the plan share of the full price');
    assert.equal(priced.balance, 3000);
    assert.equal(priced.priceOwner, 'PRD-CAT-042 (IPriceCalculationService, OVR-REG)');
    assert.equal(priced.pricePrecedence, 'BR-CAT-020');
    assert.match(priced.handler, /GetShoppingCartItemUnitPriceEvent/);
    // order 1 is paid in full for the deposit amount, and the plan records it
    const made = await paidBookingAsync({ productId: product.id, price: 1000, startsInHours: 72 });
    const opened = await api.post('/api/services/plans/open', {
      bookingId: made.booking.id, orderId: made.order.id, fullTotal: 4000,
    });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    assert.equal(opened.plan.depositAmount, 1000);
    assert.equal(opened.plan.depositOrderId, made.order.id, 'order 1 is the deposit');
    assert.equal(opened.separateOrders, true);
    assert.equal(opened.rule, 'BR-SVC-030');
  });

  test('AC-SVC-004-02-02', async () => {
    // "the confirm step is posted for a cart holding a booking line, when the SVC filter compares
    //  the line unit price with the amount due under the plan, then if they differ (because the
    //  price handler failed, as consumer exceptions are swallowed) the order is not placed and
    //  Svc.PriceCheckFailed is shown"
    const product = await serviceProductAsync({ name: 'Price-check service', price: 4000 });
    await api.post('/api/services/plans/policy', {
      productId: product.id, planType: 'Deposit', depositPercent: 25, balanceDuePoint: 'BeforeStart',
    });
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const good = await repository('ShoppingCartItem').insertAsync({
      customerId: buyer.id, productId: product.id, quantity: 1, cartType: 1, storeId: 1,
    });
    await api.post('/api/services/plans/cart-price', {
      cartItemId: good.id, productId: product.id, part: 'Deposit',
    }, SESSIONS.buyer);
    const passes = await api.post('/api/services/plans/confirm-check', { cartItemIds: [good.id] }, SESSIONS.buyer);
    assert.equal(passes.ok, true, JSON.stringify(passes));
    assert.equal(passes.orderPlaced, true);
    // now the handler "fails": the line keeps the full price instead of the deposit
    await repository('ShoppingCartItem').updateAsync({
      ...await repository('ShoppingCartItem').getByIdAsync(good.id), unitPrice: 4000,
    });
    const refused = await api.post('/api/services/plans/confirm-check', { cartItemIds: [good.id] }, SESSIONS.buyer);
    assert.equal(refused.ok, false);
    assert.equal(refused.orderPlaced, false, 'the order is not placed');
    assert.equal(refused.messageKey, 'Svc.PriceCheckFailed');
    assert.equal(refused.message, 'The amount for your booking could not be confirmed. Please try again or contact us.');
    assert.equal(refused.rule, 'BR-SVC-031');
    assert.equal(refused.mismatched[0].lineUnitPrice, 4000);
    assert.equal(refused.mismatched[0].amountDueUnderPlan, 1000);
  });

  test('AC-SVC-004-02-03', async () => {
    // "a service has plan No payment upfront, when the shopper books it, then the booking line is
    //  priced zero, the native zero-total order is placed with PaymentStatus Paid and no payment
    //  step, and the whole price becomes the balance"
    const product = await serviceProductAsync({ name: 'No upfront service', price: 3000 });
    await api.post('/api/services/plans/policy', {
      productId: product.id, planType: 'NoUpfront', balanceDuePoint: 'AtCompletion',
    });
    const priced = await api.post('/api/services/plans/cart-price', {
      productId: product.id, part: 'Deposit',
    }, SESSIONS.buyer);
    assert.equal(priced.unitPrice, 0, 'the booking line is priced zero');
    assert.equal(priced.balance, 3000, 'the whole price is the balance');
    const made = await paidBookingAsync({ productId: product.id, price: 0, startsInHours: 72 });
    const opened = await api.post('/api/services/plans/open', {
      bookingId: made.booking.id, orderId: made.order.id, fullTotal: 3000,
    });
    assert.equal(opened.zeroTotalOrder, true);
    assert.equal(opened.linePricedZero, true);
    assert.equal(opened.noPaymentStep, true);
    assert.equal(opened.wholePriceIsBalance, true);
    assert.equal(opened.plan.status, 'BalanceDue');
    assert.equal(opened.plan.balanceAmount, 3000);
  });

  test('AC-SVC-004-03-01', async () => {
    // "a balance is due, when the shopper selects Pay balance in My account, then a cart with one
    //  line for the service is created with the balance as unit price, the shopper pays it as
    //  order 2, and the booking becomes fully paid when order 2 is Paid"
    const product = await serviceProductAsync({ name: 'Pay balance service', price: 4000 });
    await api.post('/api/services/plans/policy', {
      productId: product.id, planType: 'Deposit', depositPercent: 25, balanceDuePoint: 'BeforeStart',
    });
    const made = await paidBookingAsync({ productId: product.id, price: 1000, startsInHours: 72 });
    await api.post('/api/services/plans/open', {
      bookingId: made.booking.id, orderId: made.order.id, fullTotal: 4000,
    });
    const started = await api.post('/api/services/plans/pay-balance', {
      bookingId: made.booking.id,
    }, SESSIONS.buyer);
    assert.equal(started.ok, true, JSON.stringify(started));
    assert.equal(started.unitPrice, 3000, 'the balance is the unit price');
    assert.equal(started.part, 'Balance');
    // order 2, paid
    const order2 = await repository('Order').insertAsync({
      customerId: made.buyer.id,
      orderNumber: 'SVC-BAL-1',
      orderStatus: 'Complete',
      paymentStatus: 'Paid',
      total: 3000,
      subtotal: 3000,
      orderTotal: 3000,
      paidDateUtc: now(),
      storeId: 1,
    });
    const recorded = await api.post('/api/services/plans/balance-paid', {
      bookingId: made.booking.id, orderId: order2.id,
    });
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
    assert.equal(recorded.plan.balanceOrderId, order2.id, 'order 2 is the balance');
    assert.equal(recorded.paidSum, 4000);
    assert.equal(recorded.planTotal, 4000);
    assert.equal(recorded.fullyPaid, true);
    assert.equal(recorded.status, 'FullyPaid');
  });

  test('AC-SVC-004-03-02', async () => {
    // "a shopper pays the balance at an outlet, when outlet staff create the balance order through
    //  assisted checkout (CHK-013) and record payment (PAY-034), then the plan records that order
    //  as the balance"
    const product = await serviceProductAsync({ name: 'Counter balance service', price: 2000 });
    await api.post('/api/services/plans/policy', {
      productId: product.id, planType: 'Deposit', depositAmount: 500, balanceDuePoint: 'BeforeStart',
    });
    const made = await paidBookingAsync({ productId: product.id, price: 500, startsInHours: 72 });
    await api.post('/api/services/plans/open', {
      bookingId: made.booking.id, orderId: made.order.id, fullTotal: 2000,
    });
    const counterOrder = await repository('Order').insertAsync({
      customerId: made.buyer.id,
      orderNumber: 'SVC-COUNTER-1',
      orderStatus: 'Complete',
      paymentStatus: 'Paid',
      total: 1500,
      subtotal: 1500,
      orderTotal: 1500,
      paidDateUtc: now(),
      storeId: 1,
    });
    const recorded = await api.post('/api/services/plans/balance-paid', {
      bookingId: made.booking.id, orderId: counterOrder.id, paidAtOutlet: true, assistedBy: 'agent@example.com',
    });
    assert.equal(recorded.ok, true, JSON.stringify(recorded));
    assert.equal(recorded.paidAtOutlet, true);
    assert.equal(recorded.assistedCheckout, 'PRD-CHK-013');
    assert.equal(recorded.counterPayment, 'PRD-PAY-034');
    assert.equal(recorded.plan.balanceOrderId, counterOrder.id);
    assert.equal(recorded.fullyPaid, true);
  });

  test('AC-SVC-004-03-03', async () => {
    // "the balance due point passes and the balance is unpaid, when the daily SVC task runs, then
    //  the plan becomes BalanceOverdue and the action in the plan is applied: remind the shopper,
    //  or cancel the booking with the deposit treated under the cancellation policy"
    const product = await serviceProductAsync({ name: 'Overdue balance service', price: 2000 });
    await api.post('/api/services/plans/policy', {
      productId: product.id, planType: 'Deposit', depositAmount: 500, balanceDuePoint: 'BeforeStart', overdueAction: 'remind',
    });
    const made = await paidBookingAsync({ productId: product.id, price: 500, startsInHours: -4 });
    const opened = await api.post('/api/services/plans/open', {
      bookingId: made.booking.id, orderId: made.order.id, fullTotal: 2000,
    });
    assert.equal(opened.plan.status, 'BalanceDue');
    const ran = await api.post('/api/services/tasks/balance-overdue', {});
    assert.equal(ran.ok, true, JSON.stringify(ran));
    const row = ran.plans.find((p) => Number(p.bookingId) === Number(made.booking.id));
    assert.ok(row, 'the overdue plan is handled');
    assert.equal(row.status, 'BalanceOverdue');
    assert.equal(row.applied.action, 'remind');
    assert.equal(row.applied.notification.code, 'Svc.Core.BalanceOverdue');
    // the overdue action has no default in the source: a plan without one says so
    const noAction = await serviceProductAsync({ name: 'No overdue action service', price: 1000 });
    await api.post('/api/services/plans/policy', {
      productId: noAction.id, planType: 'Deposit', depositAmount: 200, balanceDuePoint: 'BeforeStart',
    });
    const keys = await api.get('/api/services/keys');
    assert.ok(keys.notStatedInSource.some((k) => k.key === 'servicessettings.balanceoverdueaction'),
      'the key is listed as not stated in source');
  });

  test('AC-SVC-004-04-01', async () => {
    // "a booking with a paid deposit is cancelled, when the cancellation policy gives the
    //  refundable share, then a refund of that share of order 1 is requested (source
    //  DepositRefund) and the rest is kept; the plan becomes DepositRefunded or DepositForfeited"
    const product = await serviceProductAsync({ name: 'Deposit refund service', price: 2000 });
    await api.post('/api/services/plans/policy', {
      productId: product.id, planType: 'Deposit', depositAmount: 800, balanceDuePoint: 'BeforeStart',
    });
    const made = await paidBookingAsync({ productId: product.id, price: 800, startsInHours: 72 });
    await api.post('/api/services/plans/open', {
      bookingId: made.booking.id, orderId: made.order.id, fullTotal: 2000,
    });
    const part = await api.post('/api/services/plans/settle-deposit', {
      bookingId: made.booking.id, refundableShare: 0.5, reason: 'cancelled after the free period',
    });
    assert.equal(part.ok, true, JSON.stringify(part));
    assert.equal(part.refunded, 400, 'half the deposit');
    assert.equal(part.kept, 400, 'the rest is kept');
    assert.equal(part.status, 'DepositRefunded', 'a part refund is DepositRefunded with the amount recorded');
    assert.equal(part.refundSource, 'DepositRefund');
    assert.equal(part.neverCallsPay016, true);
    // nothing refundable is DepositForfeited
    const second = await paidBookingAsync({ productId: product.id, price: 800, startsInHours: 72 });
    await api.post('/api/services/plans/open', {
      bookingId: second.booking.id, orderId: second.order.id, fullTotal: 2000,
    });
    const forfeited = await api.post('/api/services/plans/settle-deposit', {
      bookingId: second.booking.id, refundableShare: 0, reason: 'cancelled with no refundable share',
    });
    assert.equal(forfeited.refunded, 0);
    assert.equal(forfeited.status, 'DepositForfeited');
  });
});

/* ====================================================== section 4.1 permissions ======== */

describe('PRD-SVC permissions for bookings and policies', () => {
  test('AC-SVC-PERM-03', async () => {
    const { authorizeAsync } = await import('../../packages/server/src/core/permissions.js');
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const operations = await api.actorAsync(SESSIONS.operations);
    assert.equal(await authorizeAsync('Services.Bookings.View', buyer), false, 'denied without it');
    assert.equal(await authorizeAsync('Services.Bookings.View', operations), true, 'available with it');
  });

  test('AC-SVC-PERM-04', async () => {
    const product = await serviceProductAsync({ name: 'Permission booking service' });
    const made = await paidBookingAsync({ productId: product.id, startsInHours: -2 });
    const denied = await api.post('/api/services/bookings/no-show-customer', {
      bookingId: made.booking.id,
    }, SESSIONS.buyer);
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Services.Bookings.CreateEditDelete');
    assert.equal(denied.nothingChanged, true);
    const allowed = await api.post('/api/services/bookings/no-show-customer', {
      bookingId: made.booking.id,
    }, SESSIONS.operations);
    assert.equal(allowed.ok, true, JSON.stringify(allowed));
  });

  test('AC-SVC-PERM-05', async () => {
    const product = await serviceProductAsync({ name: 'Permission policy service' });
    const denied = await api.post('/api/services/policies', {
      productId: product.id, type: 'Cancellation', values: { freeChangePeriodHours: 1 },
    }, SESSIONS.buyer);
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Services.Policies.CreateEditDelete');
    assert.equal(denied.nothingSaved, true);
    const allowed = await api.post('/api/services/policies', {
      productId: product.id, type: 'Cancellation', values: { freeChangePeriodHours: 1 },
    }, SESSIONS.operations);
    assert.equal(allowed.ok, true, JSON.stringify(allowed));
  });
});
