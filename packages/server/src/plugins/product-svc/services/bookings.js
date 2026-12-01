// PRD-SVC-003 Booking changes, cancellations and no-shows (held by FG-06 and PO-REC-v8, so the
// PRD's Proposed option is built and labelled).
//
// BR-SVC-020: every policy is versioned with an effective date, and a booking keeps the version in
// force when it was made.
// BR-SVC-021: refund = amount paid for the booking minus the fee, never below zero. SVC raises
// BookingCancellation, ProviderNoShow and DepositRefund through IC-RET-04 and never calls PAY-016
// or changes an order's payment status.
// BR-SVC-011: every booking write goes through IC-CAT-07; SVC never touches a Booking row itself.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource as localeResource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';
import { withLockAsync } from '../../../core/locker.js';
import { sendEventAsync } from './notify.js';
import { featureEnabledAsync, featureOff } from './pricing.js';
import { BOOKINGS_MANAGE, POLICIES_MANAGE, denied } from './resources.js';

const now = () => new Date().toISOString();
const policyRepo = () => repository('ServicePolicy');
const bookingRepo = () => repository('Booking');
const slotRepo = () => repository('BookingSlot');
const extensionRepo = () => repository('BookingExtension');
const orderRepo = () => repository('Order');
const itemRepo = () => repository('OrderItem');
const customerRepo = () => repository('Customer');
const productRepo = () => repository('Product');

export const HELD_LABEL = 'Prototype default - decision FG-06 pending';

/** The policy types the PRD names (section 9, ServicePolicy.Type). */
export const POLICY_TYPE = {
  Cancellation: 'Cancellation',
  NoShow: 'NoShow',
  Deposit: 'Deposit',
  SignOff: 'SignOff',
  Reminder: 'Reminder',
  Sla: 'Sla',
};
/** SM-SVC-02, the SVC column on the CAT booking. */
export const OUTCOME = {
  Attended: 'Attended',
  CancelledByCustomer: 'CancelledByCustomer',
  CancelledByProvider: 'CancelledByProvider',
  NoShowCustomer: 'NoShowCustomer',
  NoShowProvider: 'NoShowProvider',
};

export const bookingLockKey = (bookingId) => `svc-booking-${bookingId}`;

/* ======================================================= versioned policies ============= */

/**
 * AC-SVC-003-03-01 (BR-SVC-020): a policy is saved as a new version with an effective date; the
 * version in force when a booking was made is the one that governs it. Audited (AUD-SVC-003).
 */
export async function savePolicyAsync({
  productId = null, categoryId = null, type, values, effectiveFromUtc = null,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(POLICIES_MANAGE, customer)) return denied(POLICIES_MANAGE);
  if (!Object.values(POLICY_TYPE).includes(type)) {
    return { ok: false, message: `${type} is not a ServicePolicy type` };
  }
  if (productId === null && categoryId === null) {
    return { ok: false, message: 'a policy applies to a service or to a category' };
  }
  const siblings = await policyRepo().getAllAsync((p) => p.type === type
    && Number(p.productId ?? 0) === Number(productId ?? 0)
    && Number(p.categoryId ?? 0) === Number(categoryId ?? 0));
  const version = siblings.length + 1;
  const before = siblings.sort((a, b) => b.version - a.version)[0] ?? null;
  const saved = await policyRepo().insertAsync({
    productId: productId === null ? null : Number(productId),
    categoryId: categoryId === null ? null : Number(categoryId),
    type,
    values,
    version,
    effectiveFromUtc: effectiveFromUtc ? new Date(effectiveFromUtc).toISOString() : now(),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-SVC-003',
    area: 'SVC',
    feature: 'PRD-SVC-003',
    entity: 'ServicePolicy',
    entityId: saved.id,
    storeId,
    before: before ? { version: before.version, values: before.values } : null,
    after: { version, values, effectiveFromUtc: saved.effectiveFromUtc },
  });
  return {
    ok: true,
    policy: saved,
    version,
    versioned: true,
    rule: 'BR-SVC-020',
    held: { decision: 'FG-06', label: HELD_LABEL },
  };
}

/** The version of a policy in force at a moment: the latest whose effective date has passed. */
export async function policyInForceAsync({
  productId = null, categoryId = null, type, at = null, storeId = 1,
}) {
  const when = at ? new Date(at) : new Date();
  const rows = await policyRepo().getAllAsync((p) => p.type === type
    && Number(p.storeId ?? 1) === Number(storeId)
    && new Date(p.effectiveFromUtc) <= when
    && ((productId !== null && Number(p.productId ?? 0) === Number(productId))
      || (categoryId !== null && Number(p.categoryId ?? 0) === Number(categoryId))));
  // a service-specific version wins over a category one, then the latest effective date
  const sorted = rows.sort((a, b) => {
    const specific = Number(b.productId ? 1 : 0) - Number(a.productId ? 1 : 0);
    if (specific !== 0) return specific;
    return new Date(b.effectiveFromUtc) - new Date(a.effectiveFromUtc);
  });
  return sorted[0] ?? null;
}

export const policiesAsync = ({ productId = null, type = null } = {}) => policyRepo()
  .getAllAsync((p) => (productId === null || Number(p.productId ?? 0) === Number(productId))
    && (type === null || p.type === type));

/* ======================================================= the SVC side of a booking ====== */

/** The SVC columns of a CAT booking (section 9, "Booking extensions"). */
export async function extensionAsync(bookingId) {
  const existing = await extensionRepo().getOneAsync((e) => Number(e.bookingId) === Number(bookingId));
  return existing ?? null;
}

async function ensureExtensionAsync({ bookingId, productId = null, storeId = 1 }) {
  const existing = await extensionAsync(bookingId);
  if (existing) return existing;
  const booking = await bookingRepo().getByIdAsync(Number(bookingId));
  const policy = await policyInForceAsync({
    productId: productId ?? booking?.productId ?? null, type: POLICY_TYPE.Cancellation, storeId,
  });
  return extensionRepo().insertAsync({
    bookingId: Number(bookingId),
    outcome: null,
    rescheduleCount: 0,
    // BR-SVC-020: the version in force when the booking was made is kept on the booking
    policyVersionIds: policy ? { Cancellation: policy.id } : {},
    resourceId: booking?.resourceId ?? null,
    cancelReason: null,
    noShowRecordedBy: null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
}

export { ensureExtensionAsync };

/** What was paid for a booking: the order line it belongs to, as the order records it. */
async function paidForBookingAsync(booking) {
  if (!booking?.orderItemId) return { paid: 0, orderId: null, orderItemId: null };
  const item = await itemRepo().getByIdAsync(Number(booking.orderItemId));
  if (!item) return { paid: 0, orderId: null, orderItemId: Number(booking.orderItemId) };
  const order = await orderRepo().getByIdAsync(Number(item.orderId));
  // the line's paid amount is its subtotal, which is what PAY reads when it checks a refund
  // against BR-PAY-081; the unit price is only a fallback for a line without one
  const lineAmount = item.subtotal !== undefined && item.subtotal !== null
    ? Number(item.subtotal)
    : Number(item.priceInclTax ?? item.unitPriceInclTax ?? item.unitPrice ?? 0) * Number(item.quantity ?? 1);
  const paid = order?.paymentStatus === 'Paid' ? lineAmount : 0;
  return {
    paid: Number(paid.toFixed(2)),
    orderId: order?.id ?? null,
    orderItemId: item.id,
    paymentStatus: order?.paymentStatus ?? null,
  };
}

/* ======================================================= the fee ======================== */

/**
 * BR-SVC-021: the fee from the cancellation policy in force for the booking, and the refund that
 * follows it: paid minus fee, never below zero.
 */
export async function cancellationQuoteAsync({ bookingId, at = null, storeId = 1 }) {
  const booking = await bookingRepo().getByIdAsync(Number(bookingId));
  if (!booking) return { ok: false, message: 'no such booking' };
  const slot = await slotRepo().getByIdAsync(Number(booking.slotId));
  const extension = await extensionAsync(bookingId);
  const kept = extension?.policyVersionIds?.Cancellation ?? null;
  const policy = kept
    ? await policyRepo().getByIdAsync(Number(kept))
    : await policyInForceAsync({ productId: booking.productId, type: POLICY_TYPE.Cancellation, storeId });
  const when = at ? new Date(at) : new Date();
  const start = slot ? new Date(slot.start) : null;
  const freeHours = Number(policy?.values?.freeChangePeriodHours ?? 0);
  const hoursToStart = start ? (start - when) / 3600000 : null;
  const insideFreePeriod = hoursToStart === null ? true : hoursToStart > freeHours;
  const { paid } = await paidForBookingAsync(booking);
  let fee = 0;
  if (!insideFreePeriod && policy) {
    fee = policy.values?.feeType === 'percentage'
      ? Number(paid) * (Number(policy.values.feeValue ?? 0) / 100)
      : Number(policy.values?.feeValue ?? 0);
  }
  fee = Math.min(Number(fee.toFixed(2)), Number(paid));
  const refund = Math.max(0, Number((paid - fee).toFixed(2)));
  return {
    ok: true,
    bookingId: Number(bookingId),
    policyVersion: policy?.version ?? null,
    policyId: policy?.id ?? null,
    freeChangePeriodHours: freeHours,
    hoursToStart,
    insideFreePeriod,
    paid,
    fee,
    refund,
    // AC-SVC-003-02-02: the fee and the refund are shown before the shopper confirms
    messageKey: fee > 0 ? 'Svc.CancellationFee' : null,
    message: fee > 0 ? localeResource('Svc.CancellationFee') : null,
    rule: 'BR-SVC-021',
    held: { decision: 'FG-06', label: HELD_LABEL },
  };
}

/* ======================================================= reschedule ===================== */

/**
 * AC-SVC-003-01-01 and 01-02: a reschedule inside the free-change period and under the maximum
 * moves the booking through IC-CAT-07 Move, which frees the old place under both slot locks. A
 * full new slot is refused with Cat.SlotFull and nothing changes; outside the rules the refusal is
 * Svc.RescheduleNotAllowed.
 */
export async function rescheduleAsync({
  bookingId, toSlotId, customer = null, at = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-SVC-003', storeId)) return featureOff('PRD-SVC-003');
  const booking = await bookingRepo().getByIdAsync(Number(bookingId));
  if (!booking) return { ok: false, message: 'no such booking' };
  if (booking.status !== 'Confirmed') {
    return {
      ok: false,
      refused: true,
      messageKey: 'Svc.RescheduleNotAllowed',
      message: localeResource('Svc.RescheduleNotAllowed'),
      state: booking.status,
      nothingChanged: true,
    };
  }
  const extension = await ensureExtensionAsync({ bookingId, storeId });
  const quote = await cancellationQuoteAsync({ bookingId, at, storeId });
  const policy = quote.policyId ? await policyRepo().getByIdAsync(Number(quote.policyId)) : null;
  const maximum = policy?.values?.maximumReschedules ?? null;
  const count = Number(extension.rescheduleCount ?? 0);
  if (quote.insideFreePeriod !== true || (maximum !== null && count >= Number(maximum))) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Svc.RescheduleNotAllowed',
      message: localeResource('Svc.RescheduleNotAllowed'),
      insideFreePeriod: quote.insideFreePeriod,
      rescheduleCount: count,
      maximumReschedules: maximum,
      nothingChanged: true,
    };
  }
  const [cat] = providers('IC-CAT-07');
  if (!cat?.fn) return { ok: false, message: 'CAT-027 is not installed' };
  const moved = await cat.fn({ operation: 'Move', bookingId: Number(bookingId), toSlotId: Number(toSlotId) });
  if (moved?.ok !== true) {
    // CAT refuses a full slot with Cat.SlotFull and changes nothing
    return {
      ok: false,
      refused: true,
      messageKey: moved?.messageKey ?? 'Cat.SlotFull',
      message: moved?.message ?? localeResource('Cat.SlotFull'),
      nothingChanged: true,
      refusedBy: 'PRD-CAT-027',
    };
  }
  await extensionRepo().updateAsync({ ...extension, rescheduleCount: count + 1 });
  const slot = await slotRepo().getByIdAsync(Number(toSlotId));
  const shopper = booking.customerId ? await customerRepo().getByIdAsync(Number(booking.customerId)) : null;
  const product = await productRepo().getByIdAsync(Number(booking.productId));
  const notification = await sendEventAsync({
    code: 'Svc.Core.BookingRescheduled',
    to: shopper?.email ?? null,
    tokens: { Service: product?.name ?? '', Date: slot?.start ?? '' },
    storeId,
    feature: 'PRD-SVC-003',
  });
  await auditAsync({
    event: 'AUD-SVC-002',
    area: 'SVC',
    feature: 'PRD-SVC-003',
    entity: 'Booking',
    entityId: Number(bookingId),
    storeId,
    before: { slotId: booking.slotId },
    after: { slotId: Number(toSlotId), rescheduleCount: count + 1 },
  });
  return {
    ok: true,
    booking: moved.booking,
    movedThrough: 'IC-CAT-07 Move',
    oldPlaceFreedBy: 'PRD-CAT-027 (BR-CAT-021)',
    rescheduleCount: count + 1,
    notification,
    held: { decision: 'FG-06', label: HELD_LABEL },
  };
}

/* ======================================================= cancel ========================= */

async function raiseRefundAsync({
  sourceType, booking, amount, reason, orderId, orderItemId, storeId,
}) {
  const [ret] = providers('IC-RET-04');
  if (!ret?.fn) return { ok: false, message: 'RET-005 is not installed, so no refund was requested' };
  return ret.fn({
    // BR-RET-042: the source type belongs to this feature, and RET-005 checks the owning module
    sourceModule: 'PRD-SVC-003',
    sourceType,
    sourceId: booking.id,
    orderId,
    lines: [{ orderItemId, amount: Number(amount) }],
    amount: Number(amount),
    reason,
    storeId,
  });
}

/**
 * AC-SVC-003-02-01 and 02-02: a cancellation by the shopper. Inside the free period the whole
 * amount paid is refunded; after it the fee is kept and the rest refunded, both through a RET-005
 * trigger with source BookingCancellation. The place is freed by IC-CAT-07 RecordOutcome.
 */
export async function cancelByCustomerAsync({
  bookingId, customer = null, confirmed = false, at = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-SVC-003', storeId)) return featureOff('PRD-SVC-003');
  const booking = await bookingRepo().getByIdAsync(Number(bookingId));
  if (!booking) return { ok: false, message: 'no such booking' };
  if (customer?.id && Number(booking.customerId) !== Number(customer.id)) {
    return { ok: false, denied: true, message: 'that booking belongs to another customer' };
  }
  const quote = await cancellationQuoteAsync({ bookingId, at, storeId });
  if (confirmed !== true) {
    // AC-SVC-003-02-02: the fee and the refund are shown before confirmation
    const { ok: _quoted, ...shown } = quote;
    return { ok: false, confirmationNeeded: true, ...shown };
  }
  return withLockAsync(bookingLockKey(bookingId), async () => {
    await ensureExtensionAsync({ bookingId, storeId });
    const [cat] = providers('IC-CAT-07');
    if (!cat?.fn) return { ok: false, message: 'CAT-027 is not installed' };
    const recorded = await cat.fn({
      operation: 'RecordOutcome',
      bookingId: Number(bookingId),
      outcome: OUTCOME.CancelledByCustomer,
      recordedBy: customer?.email ?? 'the shopper',
    });
    if (recorded?.ok !== true) return { ok: false, ...recorded };
    const extension = await extensionAsync(bookingId);
    await extensionRepo().updateAsync({
      ...extension, outcome: OUTCOME.CancelledByCustomer, cancelReason: 'cancelled by the customer',
    });
    const paid = await paidForBookingAsync(booking);
    const refundTrigger = quote.refund > 0
      ? await raiseRefundAsync({
        sourceType: 'BookingCancellation',
        booking,
        amount: quote.refund,
        reason: quote.fee > 0 ? `cancellation after the free period; fee ${quote.fee} kept` : 'cancellation inside the free period',
        orderId: paid.orderId,
        orderItemId: paid.orderItemId,
        storeId,
      })
      : { ok: true, nothingToRefund: true, reason: 'nothing was paid for that booking' };
    const shopper = booking.customerId ? await customerRepo().getByIdAsync(Number(booking.customerId)) : null;
    const product = await productRepo().getByIdAsync(Number(booking.productId));
    const notification = await sendEventAsync({
      code: quote.fee > 0 ? 'Svc.Core.CancellationFeeApplied' : 'Svc.Core.BookingCancelled',
      to: shopper?.email ?? null,
      tokens: {
        Service: product?.name ?? '',
        Fee: String(quote.fee),
        Refund: String(quote.refund),
        Date: '',
        Reason: '',
      },
      storeId,
      feature: 'PRD-SVC-003',
    });
    await auditAsync({
      event: 'AUD-SVC-002',
      area: 'SVC',
      feature: 'PRD-SVC-003',
      entity: 'Booking',
      entityId: Number(bookingId),
      storeId,
      before: { status: booking.status },
      after: {
        outcome: OUTCOME.CancelledByCustomer, fee: quote.fee, refund: quote.refund, reason: 'cancelled by the customer',
      },
    });
    return {
      ok: true,
      outcome: OUTCOME.CancelledByCustomer,
      placeFreed: recorded.placeFreed === true,
      bookingState: recorded.state,
      fee: quote.fee,
      refund: quote.refund,
      refundTrigger,
      refundSource: 'BookingCancellation',
      refundOwner: 'PRD-RET-005',
      neverCallsPay016: true,
      notification,
      rule: 'BR-SVC-021',
      held: { decision: 'FG-06', label: HELD_LABEL },
    };
  });
}

/**
 * AC-SVC-003-03-02 and 05-01 (BR-SVC-022): a provider cancellation or a confirmed provider no-show
 * gives a full refund of the amount paid and a fee-free rebook offer.
 */
export async function cancelByProviderAsync({
  bookingId, reason, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(BOOKINGS_MANAGE, customer)) return denied(BOOKINGS_MANAGE);
  if (!reason) return { ok: false, message: 'a provider cancellation records a reason' };
  const booking = await bookingRepo().getByIdAsync(Number(bookingId));
  if (!booking) return { ok: false, message: 'no such booking' };
  return withLockAsync(bookingLockKey(bookingId), async () => {
    await ensureExtensionAsync({ bookingId, storeId });
    const [cat] = providers('IC-CAT-07');
    const recorded = await cat.fn({
      operation: 'RecordOutcome',
      bookingId: Number(bookingId),
      outcome: OUTCOME.CancelledByProvider,
      recordedBy: customer?.email ?? 'the provider',
    });
    if (recorded?.ok !== true) return { ok: false, ...recorded };
    const extension = await extensionAsync(bookingId);
    await extensionRepo().updateAsync({
      ...extension, outcome: OUTCOME.CancelledByProvider, cancelReason: reason,
    });
    const paid = await paidForBookingAsync(booking);
    const refundTrigger = paid.paid > 0
      ? await raiseRefundAsync({
        sourceType: 'BookingCancellation',
        booking,
        amount: paid.paid,
        reason,
        orderId: paid.orderId,
        orderItemId: paid.orderItemId,
        storeId,
      })
      : { ok: true, nothingToRefund: true };
    const shopper = booking.customerId ? await customerRepo().getByIdAsync(Number(booking.customerId)) : null;
    const product = await productRepo().getByIdAsync(Number(booking.productId));
    const notification = await sendEventAsync({
      code: 'Svc.Core.BookingCancelled',
      to: shopper?.email ?? null,
      tokens: { Service: product?.name ?? '', Date: '', Reason: reason },
      storeId,
      feature: 'PRD-SVC-003',
    });
    await auditAsync({
      event: 'AUD-SVC-002',
      area: 'SVC',
      feature: 'PRD-SVC-003',
      entity: 'Booking',
      entityId: Number(bookingId),
      storeId,
      before: { status: booking.status },
      after: { outcome: OUTCOME.CancelledByProvider, refund: paid.paid, reason },
    });
    return {
      ok: true,
      outcome: OUTCOME.CancelledByProvider,
      placeFreed: recorded.placeFreed === true,
      fee: 0,
      refund: paid.paid,
      refundTrigger,
      refundSource: 'BookingCancellation',
      fullRefund: true,
      rebookOffer: { feeFree: true, slots: await freeSlotsForAsync(booking.productId) },
      notification,
      rule: 'BR-SVC-022',
      held: { decision: 'FG-06', label: HELD_LABEL },
    };
  });
}

async function freeSlotsForAsync(productId) {
  const slots = await slotRepo().getAllAsync((s) => Number(s.productId) === Number(productId)
    && new Date(s.start) > new Date());
  const free = [];
  for (const slot of slots) {
    // eslint-disable-next-line no-await-in-loop
    const taken = (await bookingRepo().getAllAsync((b) => Number(b.slotId) === Number(slot.id)
      && ['Held', 'Confirmed', 'Completed'].includes(b.status))).length;
    if (taken < Number(slot.capacity ?? 1)) free.push({ slotId: slot.id, start: slot.start, placesLeft: Number(slot.capacity ?? 1) - taken });
  }
  return free;
}

/* ======================================================= no-shows ======================= */

/**
 * AC-SVC-003-04-01: a customer no-show, recordable only once the start plus the grace period has
 * passed. The booking is Completed by CAT; no refund is raised unless the policy says so; any
 * deposit follows SVC-004. Audited (AUD-SVC-002).
 */
export async function recordCustomerNoShowAsync({
  bookingId, customer = null, at = null, storeId = 1,
}) {
  if (!await authorizeAsync(BOOKINGS_MANAGE, customer)) return denied(BOOKINGS_MANAGE);
  const booking = await bookingRepo().getByIdAsync(Number(bookingId));
  if (!booking) return { ok: false, message: 'no such booking' };
  const slot = await slotRepo().getByIdAsync(Number(booking.slotId));
  const grace = await getSettingAsync('servicessettings.noshowgraceminutes', storeId, null);
  const when = at ? new Date(at) : new Date();
  if (grace === null || grace === undefined) {
    return {
      ok: false,
      notConfigured: true,
      setting: 'servicessettings.noshowgraceminutes',
      message: 'the grace period after the start is a client value with no default; a no-show cannot be recorded until it is set',
    };
  }
  const graceEnds = slot ? new Date(new Date(slot.start).getTime() + Number(grace) * 60000) : null;
  if (graceEnds && when < graceEnds) {
    return {
      ok: false,
      refused: true,
      reason: 'the start plus the grace period has not passed',
      graceEndsOnUtc: graceEnds.toISOString(),
      nothingChanged: true,
    };
  }
  return withLockAsync(bookingLockKey(bookingId), async () => {
    await ensureExtensionAsync({ bookingId, storeId });
    const [cat] = providers('IC-CAT-07');
    const recorded = await cat.fn({
      operation: 'RecordOutcome',
      bookingId: Number(bookingId),
      outcome: OUTCOME.NoShowCustomer,
      recordedBy: customer?.email ?? 'the provider',
    });
    if (recorded?.ok !== true) return { ok: false, ...recorded };
    const extension = await extensionAsync(bookingId);
    await extensionRepo().updateAsync({
      ...extension, outcome: OUTCOME.NoShowCustomer, noShowRecordedBy: customer?.email ?? 'the provider',
    });
    const policy = await policyInForceAsync({
      productId: booking.productId, type: POLICY_TYPE.NoShow, storeId,
    });
    const refundShare = Number(policy?.values?.refundShare ?? 0);
    const paid = await paidForBookingAsync(booking);
    const refundTrigger = refundShare > 0 && paid.paid > 0
      ? await raiseRefundAsync({
        sourceType: 'BookingCancellation',
        booking,
        amount: Number((paid.paid * refundShare).toFixed(2)),
        reason: 'customer no-show, refund share from the no-show policy',
        orderId: paid.orderId,
        orderItemId: paid.orderItemId,
        storeId,
      })
      : null;
    await auditAsync({
      event: 'AUD-SVC-002',
      area: 'SVC',
      feature: 'PRD-SVC-003',
      entity: 'Booking',
      entityId: Number(bookingId),
      storeId,
      before: { status: booking.status },
      after: { outcome: OUTCOME.NoShowCustomer, recordedBy: customer?.email ?? null, refundShare },
    });
    return {
      ok: true,
      outcome: OUTCOME.NoShowCustomer,
      bookingState: recorded.state,
      placeFreed: recorded.placeFreed === true,
      refundRaised: refundTrigger !== null,
      refundTrigger,
      policyVersion: policy?.version ?? null,
      depositFollows: 'PRD-SVC-004',
      held: { decision: 'FG-06', label: HELD_LABEL },
    };
  });
}

/**
 * AC-SVC-003-05-01: operations staff confirm a provider no-show reported by either side. The
 * booking is Completed by CAT, a full refund is requested (source ProviderNoShow) and the shopper
 * is offered free slots with no fee.
 */
export async function confirmProviderNoShowAsync({
  bookingId, reportedBy = 'the shopper', customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(BOOKINGS_MANAGE, customer)) return denied(BOOKINGS_MANAGE);
  const booking = await bookingRepo().getByIdAsync(Number(bookingId));
  if (!booking) return { ok: false, message: 'no such booking' };
  return withLockAsync(bookingLockKey(bookingId), async () => {
    await ensureExtensionAsync({ bookingId, storeId });
    const [cat] = providers('IC-CAT-07');
    const recorded = await cat.fn({
      operation: 'RecordOutcome',
      bookingId: Number(bookingId),
      outcome: OUTCOME.NoShowProvider,
      recordedBy: customer?.email ?? 'operations',
    });
    if (recorded?.ok !== true) return { ok: false, ...recorded };
    const extension = await extensionAsync(bookingId);
    await extensionRepo().updateAsync({
      ...extension, outcome: OUTCOME.NoShowProvider, noShowRecordedBy: customer?.email ?? 'operations',
    });
    const paid = await paidForBookingAsync(booking);
    const refundTrigger = paid.paid > 0
      ? await raiseRefundAsync({
        sourceType: 'ProviderNoShow',
        booking,
        amount: paid.paid,
        reason: `provider no-show reported by ${reportedBy}`,
        orderId: paid.orderId,
        orderItemId: paid.orderItemId,
        storeId,
      })
      : { ok: true, nothingToRefund: true };
    await auditAsync({
      event: 'AUD-SVC-002',
      area: 'SVC',
      feature: 'PRD-SVC-003',
      entity: 'Booking',
      entityId: Number(bookingId),
      storeId,
      before: { status: booking.status },
      after: { outcome: OUTCOME.NoShowProvider, refund: paid.paid, reportedBy },
    });
    return {
      ok: true,
      outcome: OUTCOME.NoShowProvider,
      fullRefund: true,
      refund: paid.paid,
      refundTrigger,
      refundSource: 'ProviderNoShow',
      rebookOffer: { feeFree: true, slots: await freeSlotsForAsync(booking.productId) },
      rule: 'BR-SVC-022',
      held: { decision: 'FG-06', label: HELD_LABEL },
    };
  });
}

/* ======================================================= the native cancel route ======== */

/**
 * AC-SVC-003-02-03: the native storefront cancel (OrderController.CancelOrder) does not check the
 * payment status, so the SVC rules run first. For an unpaid order the native cancellation then
 * runs; for a paid one it does not, and the SVC cancellation applies instead.
 */
export async function storefrontCancelAsync({
  orderId, customer = null, confirmed = false, storeId = 1,
}) {
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const items = await itemRepo().getAllAsync((i) => Number(i.orderId) === Number(orderId));
  const bookings = [];
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    const rows = await bookingRepo().getAllAsync((b) => Number(b.orderItemId ?? 0) === Number(item.id));
    bookings.push(...rows);
  }
  if (bookings.length === 0) {
    return {
      ok: true,
      svcRulesApplied: false,
      nativeCancelRuns: true,
      note: 'no booking on that order, so the native cancellation is untouched',
    };
  }
  const paid = order.paymentStatus === 'Paid';
  const results = [];
  for (const booking of bookings) {
    // eslint-disable-next-line no-await-in-loop
    results.push(await cancelByCustomerAsync({
      bookingId: booking.id, customer, confirmed, storeId,
    }));
  }
  return {
    ok: results.every((r) => r.ok === true || r.confirmationNeeded === true),
    svcRulesApplied: true,
    filter: 'OrderController.CancelOrder',
    orderPaid: paid,
    // the native action does not check the payment status, so SVC decides whether it runs
    nativeCancelRuns: !paid,
    nativeCancelSkippedBecausePaid: paid,
    bookings: results,
    rule: 'BR-SVC-021',
    held: { decision: 'FG-06', label: HELD_LABEL },
  };
}
