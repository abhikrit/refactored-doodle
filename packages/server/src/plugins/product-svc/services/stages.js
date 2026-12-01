// PRD-SVC-005 Service order lifecycle and completion sign-off. Ready, condition MSG-ROUTE.
//
// BR-SVC-040: service progress is the SVC line stage, not the native OrderStatus, which becomes
// Complete at payment for an order with nothing to ship. The stage set and the allowed transitions
// come from ORD-002 through IC-ORD-10 (BR-ORD-014); the per-line store stays in SVC.
// BR-SVC-041: a line is eligible for the SEL-017 settlement only when Accepted.
// BR-SVC-021: SVC raises no ServiceFailure refund itself - it publishes Service.Failed and RET-005
// creates the trigger. SVC never calls PAY-016 and never changes a payment status.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource as localeResource } from '../../../core/messages.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { publishAsync } from '../../../core/events.js';
import { getSettingAsync } from '../../../core/settings.js';
import { registerOrderKindProvider } from '../../product-trk/services/notifications.js';
import { sendEventAsync } from './notify.js';
import { featureEnabledAsync, featureOff } from './pricing.js';
import { BOOKINGS_MANAGE, denied } from './resources.js';
import { OUTCOME, extensionAsync, ensureExtensionAsync } from './bookings.js';

const now = () => new Date().toISOString();
const stageRepo = () => repository('ServiceOrderStage');
const eventRepo = () => repository('SvcModuleEvent');
const orderRepo = () => repository('Order');
const itemRepo = () => repository('OrderItem');
const productRepo = () => repository('Product');
const customerRepo = () => repository('Customer');
const bookingRepo = () => repository('Booking');
const serviceRepo = () => repository('ServiceListing');

/** SM-SVC-01, the default line stage set. ORD-002 may configure another one. */
export const STAGE = {
  Requested: 'Requested',
  Confirmed: 'Confirmed',
  Scheduled: 'Scheduled',
  InProgress: 'InProgress',
  Completed: 'Completed',
  Accepted: 'Accepted',
  NotDelivered: 'NotDelivered',
  Failed: 'Failed',
  Cancelled: 'Cancelled',
};
export const DEFAULT_STAGE_SET = [
  STAGE.Requested, STAGE.Confirmed, STAGE.Scheduled, STAGE.InProgress, STAGE.Completed,
  STAGE.Accepted, STAGE.NotDelivered, STAGE.Failed, STAGE.Cancelled,
];
/** SM-SVC-01: only these transitions are allowed; anything else is rejected and logged. */
export const ALLOWED = {
  [STAGE.Requested]: [STAGE.Confirmed, STAGE.Cancelled],
  [STAGE.Confirmed]: [STAGE.Scheduled, STAGE.Cancelled],
  [STAGE.Scheduled]: [STAGE.InProgress, STAGE.Cancelled],
  [STAGE.InProgress]: [STAGE.Completed],
  [STAGE.Completed]: [STAGE.Accepted, STAGE.NotDelivered],
  [STAGE.NotDelivered]: [STAGE.Failed, STAGE.Scheduled],
  [STAGE.Accepted]: [],
  [STAGE.Failed]: [],
  [STAGE.Cancelled]: [],
};

/** A module event of SVC's own (section 12.3), recorded so a consumer can read its payload. */
async function moduleEventAsync({ name, payload, storeId = 1 }) {
  const row = await eventRepo().insertAsync({
    name, payload, at: now(), storeId: Number(storeId),
  });
  await publishAsync(name, payload);
  return row;
}

export const moduleEventsAsync = ({ name = null } = {}) => eventRepo()
  .getAllAsync((e) => (name === null || e.name === name));

/* ======================================================= is this a service line? ======== */

async function isServiceProductAsync(productId) {
  const listing = await serviceRepo().getOneAsync((s) => Number(s.productId) === Number(productId));
  if (listing) return true;
  const product = await productRepo().getByIdAsync(Number(productId));
  // a service has nothing to ship
  return product?.isShipEnabled === false && product?.isDownload !== true;
}

export { isServiceProductAsync };

/* ======================================================= the stage set from ORD-002 ===== */

/** IC-ORD-10 GetLineStageSet, with the SM-SVC-01 default when ORD-002 declares none. */
export async function stageSetAsync({ productId = null, storeId = 1 } = {}) {
  const [ord] = providers('IC-ORD-10');
  if (ord?.fn) {
    const answer = await ord.fn({
      operation: 'GetLineStageSet', productType: 'service', productId, storeId,
    });
    const stages = (answer?.stages ?? []).map((row) => (typeof row === 'string' ? row : row.code));
    if (stages.length > 0) {
      return { stages, from: 'IC-ORD-10 GetLineStageSet', owner: 'PRD-ORD-002' };
    }
  }
  return { stages: DEFAULT_STAGE_SET, from: 'SM-SVC-01 default', owner: 'PRD-SVC-005' };
}

/**
 * AC-SVC-005-01-03: SVC asks IC-ORD-10 ValidateLineTransition before any change; on refusal
 * nothing is saved and Svc.StageNotAllowed is shown (BR-ORD-014).
 */
async function validateAsync({
  from, to, productId = null, orderId = null, storeId = 1,
}) {
  const [ord] = providers('IC-ORD-10');
  if (ord?.fn) {
    const answer = await ord.fn({
      operation: 'ValidateLineTransition',
      from,
      to,
      productType: 'service',
      productId,
      orderId,
      storeId,
    });
    // ORD-002 says "not configured" when the client has declared no line stage set for services.
    // That is an absence of configuration, not a refusal of this move: AC-SVC-005-01-01 names
    // SM-SVC-01 as the default, so the default decides and SVC reports which did.
    if (answer && answer.configured === false) {
      const byDefault = (ALLOWED[from] ?? []).includes(to);
      return {
        allowed: byDefault,
        by: 'SM-SVC-01 default',
        askedOrd: true,
        ordConfigured: false,
        reason: byDefault ? null : `no move from ${from} to ${to}`,
        rule: 'BR-ORD-014',
      };
    }
    if (answer && answer.allowed === false) {
      return {
        allowed: false, by: 'IC-ORD-10', reason: answer.reason ?? null, rule: 'BR-ORD-014',
      };
    }
    if (answer && answer.allowed === true) return { allowed: true, by: 'IC-ORD-10', rule: 'BR-ORD-014' };
  }
  // ORD-002 not installed at all: the SM-SVC-01 default decides
  const allowed = (ALLOWED[from] ?? []).includes(to);
  return {
    allowed, by: 'SM-SVC-01', reason: allowed ? null : `no move from ${from} to ${to}`,
  };
}

/* ======================================================= the stage record =============== */

export const stageAsync = (orderItemId) => stageRepo()
  .getOneAsync((s) => Number(s.orderItemId) === Number(orderItemId));

export const stagesAsync = ({ orderId = null, stage = null, vendorId = null } = {}) => stageRepo()
  .getAllAsync((s) => (orderId === null || Number(s.orderId) === Number(orderId))
    && (stage === null || s.stage === stage)
    && (vendorId === null || Number(s.vendorId ?? 0) === Number(vendorId)));

/**
 * AC-SVC-005-01-01: when an order with a service line is placed the stage starts at the first
 * stage of the line stage set (default Requested). SVC does not touch the native OrderStatus.
 */
export async function openStagesForOrderAsync({ orderId, storeId = 1 }) {
  if (!await featureEnabledAsync('PRD-SVC-005', storeId)) return featureOff('PRD-SVC-005');
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const items = await itemRepo().getAllAsync((i) => Number(i.orderId) === Number(orderId));
  const opened = [];
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    if (!await isServiceProductAsync(item.productId)) continue;
    // eslint-disable-next-line no-await-in-loop
    const existing = await stageAsync(item.id);
    if (existing) { opened.push(existing); continue; }
    // eslint-disable-next-line no-await-in-loop
    const set = await stageSetAsync({ productId: item.productId, storeId });
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(item.productId));
    // eslint-disable-next-line no-await-in-loop
    opened.push(await stageRepo().insertAsync({
      orderItemId: item.id,
      orderId: Number(orderId),
      productId: item.productId,
      vendorId: product?.vendorId ?? null,
      stage: set.stages[0],
      stageSet: set.stages,
      stageSetFrom: set.from,
      stageHistory: [{ to: set.stages[0], at: now(), by: 'the order was placed' }],
      completionNote: null,
      evidenceDownloadIds: [],
      acceptedBy: null,
      payoutEligible: false,
      createdOnUtc: now(),
      storeId: Number(storeId),
    }));
  }
  return {
    ok: true,
    stages: opened,
    nativeOrderStatusChangedBySvc: false,
    nativeOrderStatus: order.orderStatus ?? null,
    rule: 'BR-SVC-040',
    contract: 'IC-ORD-10 GetLineStageSet',
  };
}

async function moveStageAsync({
  orderItemId, to, by, note = null, evidenceDownloadIds = null, reason = null, storeId = 1,
}) {
  const record = await stageAsync(orderItemId);
  if (!record) return { ok: false, message: 'no service stage for that order line' };
  const check = await validateAsync({
    from: record.stage, to, productId: record.productId, orderId: record.orderId, storeId,
  });
  if (check.allowed !== true) {
    // AC-SVC-005-01-03: nothing is saved, and the refusal is logged
    await auditAsync({
      event: 'AUD-SVC-001',
      area: 'SVC',
      feature: 'PRD-SVC-005',
      entity: 'ServiceOrderStage',
      entityId: record.id,
      storeId,
      before: { stage: record.stage },
      after: { refused: to, reason: check.reason },
    });
    return {
      ok: false,
      refused: true,
      messageKey: 'Svc.StageNotAllowed',
      message: localeResource('Svc.StageNotAllowed'),
      from: record.stage,
      to,
      checkedBy: check.by,
      reason: check.reason,
      nothingSaved: true,
      rule: 'BR-ORD-014',
    };
  }
  const saved = await stageRepo().updateAsync({
    ...record,
    stage: to,
    completionNote: note ?? record.completionNote,
    evidenceDownloadIds: evidenceDownloadIds ?? record.evidenceDownloadIds,
    stageHistory: [...(record.stageHistory ?? []), {
      from: record.stage, to, at: now(), by, reason,
    }],
  });
  await auditAsync({
    event: 'AUD-SVC-001',
    area: 'SVC',
    feature: 'PRD-SVC-005',
    entity: 'ServiceOrderStage',
    entityId: saved.id,
    storeId,
    before: { stage: record.stage },
    after: { stage: to, by, reason },
  });
  // section 12.3: the module event SVC raises for the SLA clocks, feedback and payout eligibility
  await moduleEventAsync({
    name: 'Service.StageChanged',
    payload: {
      orderId: record.orderId, orderItemId: Number(orderItemId), from: record.stage, to, at: now(),
    },
    storeId,
  });
  return {
    ok: true, stage: saved, from: record.stage, to, validatedBy: check.by,
  };
}

export { moveStageAsync };

/**
 * AC-SVC-005-01-02: the provider confirms, then the line is Scheduled with the booking date where
 * the service is booked. Each change records who and when and is shown to the shopper.
 */
export async function confirmLineAsync({
  orderItemId, scheduledForUtc = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(BOOKINGS_MANAGE, customer)) return denied(BOOKINGS_MANAGE);
  const record = await stageAsync(orderItemId);
  if (!record) return { ok: false, message: 'no service stage for that order line' };
  if (customer?.vendorId && Number(record.vendorId ?? 0) !== Number(customer.vendorId)) {
    return { ok: false, denied: true, message: 'that line belongs to another vendor', nothingChanged: true };
  }
  const confirmed = await moveStageAsync({
    orderItemId, to: STAGE.Confirmed, by: customer?.email ?? 'the provider', storeId,
  });
  if (confirmed.ok !== true) return confirmed;
  // SM-SVC-01: Confirmed moves to Scheduled when a booking exists OR a date is set. A service
  // sold without a slot is scheduled by giving it a date; with neither it stays Confirmed.
  const booking = await bookingRepo().getOneAsync((b) => Number(b.orderItemId ?? 0) === Number(orderItemId));
  if (!booking && scheduledForUtc === null) {
    return {
      ok: true,
      ...confirmed,
      scheduled: false,
      note: 'no CAT-027 booking and no date on that line, so it stays Confirmed (SM-SVC-01)',
    };
  }
  if (!booking) {
    const dated = await moveStageAsync({
      orderItemId,
      to: STAGE.Scheduled,
      by: customer?.email ?? 'the provider',
      reason: `scheduled for ${scheduledForUtc}`,
      storeId,
    });
    return {
      ok: dated.ok === true,
      stage: dated.stage ?? confirmed.stage,
      scheduled: dated.ok === true,
      bookingDate: scheduledForUtc,
      history: (dated.stage ?? confirmed.stage).stageHistory,
      notification: null,
    };
  }
  const slot = await repository('BookingSlot').getByIdAsync(Number(booking.slotId));
  const scheduled = await moveStageAsync({
    orderItemId,
    to: STAGE.Scheduled,
    by: customer?.email ?? 'the provider',
    reason: `booking ${booking.id} on ${slot?.start ?? 'a slot'}`,
    storeId,
  });
  const shopper = booking.customerId ? await customerRepo().getByIdAsync(Number(booking.customerId)) : null;
  const product = await productRepo().getByIdAsync(Number(record.productId));
  const notification = await sendEventAsync({
    code: 'Svc.Core.BookingConfirmed',
    to: shopper?.email ?? null,
    tokens: { Service: product?.name ?? '', Date: slot?.start ?? '' },
    storeId,
    feature: 'PRD-SVC-005',
  });
  return {
    ok: scheduled.ok === true,
    stage: scheduled.stage ?? confirmed.stage,
    scheduled: scheduled.ok === true,
    bookingDate: slot?.start ?? null,
    history: (scheduled.stage ?? confirmed.stage).stageHistory,
    notification,
  };
}

/** SM-SVC-01: the provider starts the work. */
export async function startLineAsync({ orderItemId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(BOOKINGS_MANAGE, customer)) return denied(BOOKINGS_MANAGE);
  return moveStageAsync({
    orderItemId, to: STAGE.InProgress, by: customer?.email ?? 'the provider', storeId,
  });
}

/**
 * AC-SVC-005-01-04: the provider completes with a note and optional evidence, and the shopper is
 * asked to confirm with Svc.ConfirmService through TRK-005.
 */
export async function completeLineAsync({
  orderItemId, completionNote, evidenceDownloadIds = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(BOOKINGS_MANAGE, customer)) return denied(BOOKINGS_MANAGE);
  if (!completionNote) return { ok: false, message: 'a completion records a note' };
  const moved = await moveStageAsync({
    orderItemId,
    to: STAGE.Completed,
    by: customer?.email ?? 'the provider',
    note: completionNote,
    evidenceDownloadIds,
    storeId,
  });
  if (moved.ok !== true) return moved;
  const item = await itemRepo().getByIdAsync(Number(orderItemId));
  const order = await orderRepo().getByIdAsync(Number(item?.orderId));
  const shopper = order?.customerId ? await customerRepo().getByIdAsync(Number(order.customerId)) : null;
  const product = await productRepo().getByIdAsync(Number(moved.stage.productId));
  const notification = await sendEventAsync({
    code: 'Svc.ConfirmService',
    to: shopper?.email ?? null,
    tokens: { Service: product?.name ?? '', Link: `/account/service-orders/${orderItemId}` },
    storeId,
    feature: 'PRD-SVC-005',
  });
  return {
    ok: true,
    ...moved,
    signOffRequested: true,
    messageKey: 'Svc.ConfirmService',
    notification,
    sentBy: 'PRD-TRK-005',
  };
}

/**
 * AC-SVC-005-02-01: the shopper confirms delivery. The stage becomes Accepted, the booking outcome
 * Attended is recorded through IC-CAT-07, and the line becomes eligible for the SEL-017 settlement
 * (BR-SVC-041).
 */
export async function acceptLineAsync({
  orderItemId, customer = null, auto = false, storeId = 1,
}) {
  const record = await stageAsync(orderItemId);
  if (!record) return { ok: false, message: 'no service stage for that order line' };
  if (!auto && customer?.id) {
    const item = await itemRepo().getByIdAsync(Number(orderItemId));
    const order = await orderRepo().getByIdAsync(Number(item?.orderId));
    if (Number(order?.customerId) !== Number(customer.id)) {
      return { ok: false, denied: true, message: 'that order belongs to another customer' };
    }
  }
  const moved = await moveStageAsync({
    orderItemId,
    to: STAGE.Accepted,
    by: auto ? 'the sign-off window passed' : (customer?.email ?? 'the shopper'),
    storeId,
  });
  if (moved.ok !== true) return moved;
  const saved = await stageRepo().updateAsync({
    ...moved.stage,
    acceptedBy: auto ? 'Auto' : 'Customer',
    acceptedOnUtc: now(),
    payoutEligible: true,
  });
  let outcome = null;
  const booking = await bookingRepo().getOneAsync((b) => Number(b.orderItemId ?? 0) === Number(orderItemId));
  if (booking) {
    await ensureExtensionAsync({ bookingId: booking.id, storeId });
    const [cat] = providers('IC-CAT-07');
    outcome = cat?.fn
      ? await cat.fn({
        operation: 'RecordOutcome',
        bookingId: booking.id,
        outcome: OUTCOME.Attended,
        recordedBy: auto ? 'the sign-off window' : (customer?.email ?? 'the shopper'),
      })
      : { ok: false, message: 'CAT-027 is not installed' };
    if (outcome?.ok === true) {
      const extension = await extensionAsync(booking.id);
      await repository('BookingExtension').updateAsync({ ...extension, outcome: OUTCOME.Attended });
    }
  }
  return {
    ok: true,
    stage: saved,
    acceptedBy: saved.acceptedBy,
    autoAccepted: auto === true,
    bookingOutcome: outcome,
    outcomeThrough: 'IC-CAT-07 RecordOutcome',
    payoutEligible: true,
    eligibleFor: 'PRD-SEL-017',
    rule: 'BR-SVC-041',
  };
}

/**
 * AC-SVC-005-02-02: the sign-off window passes without an answer and the line is accepted
 * automatically, with the auto-acceptance in the history. The window is a client value with no
 * stated default, so with nothing configured the task reports the gap and accepts nothing.
 */
export async function runSignOffTaskAsync({ storeId = 1, at = null } = {}) {
  if (!await featureEnabledAsync('PRD-SVC-005', storeId)) return featureOff('PRD-SVC-005');
  const hours = await getSettingAsync('servicessettings.signoffwindowhours', storeId, null);
  if (hours === null || hours === undefined) {
    return {
      ok: true,
      ran: true,
      accepted: [],
      notConfigured: true,
      setting: 'servicessettings.signoffwindowhours',
      message: 'the sign-off window is a client value with no default, so nothing is accepted automatically until it is set',
    };
  }
  const when = at ? new Date(at) : new Date();
  const waiting = await stageRepo().getAllAsync((s) => s.stage === STAGE.Completed
    && Number(s.storeId ?? 1) === Number(storeId));
  const accepted = [];
  for (const record of waiting) {
    const completed = (record.stageHistory ?? []).filter((h) => h.to === STAGE.Completed).pop();
    if (!completed) continue;
    const due = new Date(new Date(completed.at).getTime() + Number(hours) * 3600000);
    if (due > when) continue;
    // eslint-disable-next-line no-await-in-loop
    const out = await acceptLineAsync({ orderItemId: record.orderItemId, auto: true, storeId });
    if (out.ok === true) accepted.push({ orderItemId: record.orderItemId, autoAccepted: true });
  }
  return {
    ok: true, ran: true, windowHours: Number(hours), accepted,
  };
}

/**
 * AC-SVC-005-04-01: the shopper reports Not delivered with a reason. Payout eligibility is
 * withheld and operations staff are notified to review.
 */
export async function reportNotDeliveredAsync({
  orderItemId, reason, customer = null, storeId = 1,
}) {
  if (!reason) return { ok: false, message: 'a report of a service not delivered records a reason' };
  const moved = await moveStageAsync({
    orderItemId, to: STAGE.NotDelivered, by: customer?.email ?? 'the shopper', reason, storeId,
  });
  if (moved.ok !== true) return moved;
  const saved = await stageRepo().updateAsync({ ...moved.stage, payoutEligible: false, disputeReason: reason });
  const item = await itemRepo().getByIdAsync(Number(orderItemId));
  const product = await productRepo().getByIdAsync(Number(saved.productId));
  const notification = await sendEventAsync({
    code: 'Svc.Core.NotDelivered',
    to: await operationsRecipientAsync(storeId),
    tokens: { Service: product?.name ?? '', Order: String(item?.orderId ?? ''), Reason: reason },
    storeId,
    feature: 'PRD-SVC-005',
  });
  return {
    ok: true,
    stage: saved,
    payoutWithheld: true,
    operationsNotified: notification,
    toReview: true,
  };
}

async function operationsRecipientAsync(storeId) {
  const staff = await customerRepo().getOneAsync((c) => (c.roles ?? []).includes('Operations'));
  return staff?.email ?? null;
}

/**
 * AC-SVC-005-04-02: operations decide Failed. SVC raises the module event Service.Failed and
 * RET-005 enqueues the refund trigger (source ServiceFailure) under the client refund policy; SVC
 * never calls PAY-016.
 */
export async function decideFailedAsync({
  orderItemId, reason, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(BOOKINGS_MANAGE, customer)) return denied(BOOKINGS_MANAGE);
  if (!reason) return { ok: false, message: 'a decision records a reason' };
  const moved = await moveStageAsync({
    orderItemId, to: STAGE.Failed, by: customer?.email ?? 'operations', reason, storeId,
  });
  if (moved.ok !== true) return moved;
  const item = await itemRepo().getByIdAsync(Number(orderItemId));
  const event = await moduleEventAsync({
    name: 'Service.Failed',
    payload: {
      orderId: item?.orderId ?? moved.stage.orderId,
      orderItemId: Number(orderItemId),
      reason,
    },
    storeId,
  });
  // RET-005 owns the trigger. SVC asks it to pick the event up; it never creates a PAY-016 refund.
  const [ret] = providers('IC-RET-04');
  const refundTrigger = ret?.fn
    ? await ret.fn({
      sourceModule: 'PRD-SVC-005',
      sourceType: 'ServiceFailure',
      sourceId: Number(orderItemId),
      orderId: item?.orderId ?? moved.stage.orderId,
      lines: [{
        orderItemId: Number(orderItemId),
        amount: item?.subtotal !== undefined && item?.subtotal !== null
          ? Number(item.subtotal)
          : Number(item?.priceInclTax ?? item?.unitPrice ?? 0) * Number(item?.quantity ?? 1),
      }],
      reason,
      raisedFrom: 'Service.Failed',
      storeId,
    })
    : { ok: false, message: 'RET-005 is not installed' };
  return {
    ok: true,
    stage: moved.stage,
    moduleEvent: event,
    refundTrigger,
    refundSource: 'ServiceFailure',
    refundOwner: 'PRD-RET-005',
    neverCallsPay016: true,
    rule: 'BR-SVC-021',
  };
}

/**
 * AC-SVC-005-04-03: operations decide Rework. The stage returns to Scheduled and the booking is
 * moved to a new slot through IC-CAT-07 Move.
 */
export async function decideReworkAsync({
  orderItemId, toSlotId = null, reason = 'rework', customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(BOOKINGS_MANAGE, customer)) return denied(BOOKINGS_MANAGE);
  const moved = await moveStageAsync({
    orderItemId, to: STAGE.Scheduled, by: customer?.email ?? 'operations', reason, storeId,
  });
  if (moved.ok !== true) return moved;
  let bookingMove = null;
  const booking = await bookingRepo().getOneAsync((b) => Number(b.orderItemId ?? 0) === Number(orderItemId));
  if (booking && toSlotId !== null) {
    const [cat] = providers('IC-CAT-07');
    bookingMove = cat?.fn
      ? await cat.fn({ operation: 'Move', bookingId: booking.id, toSlotId: Number(toSlotId) })
      : { ok: false, message: 'CAT-027 is not installed' };
  }
  return {
    ok: true, stage: moved.stage, bookingMove, movedThrough: 'IC-CAT-07 Move',
  };
}

/* ======================================================= native behaviour =============== */

/**
 * AC-SVC-005-03-01 (BR-SVC-040): a paid order with nothing to ship becomes Complete natively at
 * payment (CheckAndSaveOrderStatusAsync) while the service stage stays where it is. Reports and
 * payout read the stage, not the native status.
 */
export async function nativeStatusVersusStageAsync({ orderId, storeId = 1 }) {
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const items = await itemRepo().getAllAsync((i) => Number(i.orderId) === Number(orderId));
  let shippable = false;
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(item.productId));
    if (product?.isShipEnabled === true) shippable = true;
  }
  const rows = await stagesAsync({ orderId });
  return {
    ok: true,
    nativeOrderStatus: order.orderStatus ?? null,
    paymentStatus: order.paymentStatus ?? null,
    hasShippableItem: shippable,
    nativeCompleteAtPayment: !shippable && order.paymentStatus === 'Paid',
    serviceStages: rows.map((r) => ({ orderItemId: r.orderItemId, stage: r.stage })),
    progressReadFrom: 'the SVC line stage',
    nativeStatusChangedBySvc: false,
    reportsAndPayoutUse: 'the service stage',
    rule: 'BR-SVC-040',
    native: 'OrderProcessingService.CheckAndSaveOrderStatusAsync',
  };
}

/**
 * AC-SVC-005-04-04: a service product set NotReturnable offers no native return request; a failed
 * service follows the NotDelivered path instead.
 */
export async function returnOfferAsync({ orderItemId, storeId = 1 }) {
  const item = await itemRepo().getByIdAsync(Number(orderItemId));
  if (!item) return { ok: false, message: 'no such order line' };
  const product = await productRepo().getByIdAsync(Number(item.productId));
  const notReturnable = product?.notReturnable === true;
  return {
    ok: true,
    productId: item.productId,
    notReturnable,
    nativeReturnOffered: !notReturnable,
    insteadUse: notReturnable ? 'the NotDelivered path of PRD-SVC-005' : null,
    native: 'Product.NotReturnable; ReturnRequestService',
  };
}

/**
 * AC-SVC-005-05-01: the My-account view of a service line - the stage now, the next step and the
 * date of each stage change.
 */
export async function serviceLinesForOrderAsync({ orderId, customer = null, storeId = 1 }) {
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  if (customer?.id && Number(order.customerId) !== Number(customer.id)) {
    return { ok: false, denied: true, message: 'that order belongs to another customer' };
  }
  const rows = await stagesAsync({ orderId });
  const lines = [];
  for (const record of rows) {
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(record.productId));
    const set = record.stageSet ?? DEFAULT_STAGE_SET;
    const index = set.indexOf(record.stage);
    lines.push({
      orderItemId: record.orderItemId,
      service: product?.name ?? null,
      stage: record.stage,
      nextStep: (ALLOWED[record.stage] ?? [])[0] ?? null,
      stageHistory: (record.stageHistory ?? []).map((h) => ({ to: h.to, at: h.at, by: h.by })),
      stageSet: set,
      position: index < 0 ? null : index + 1,
      signOffWaiting: record.stage === STAGE.Completed,
      completionNote: record.completionNote,
    });
  }
  return { ok: true, orderId: Number(orderId), lines };
}

/* ======================================================= the contracts SVC supplies ===== */

/**
 * AC-SVC-005-03-02 (IC-TRK-05, decision MSG-ROUTE): the order-kind provider returns Service when
 * every line of the order is a service line and nothing when the order holds any other line. SVC
 * sends no message itself; TRK-005 applies the action configured for the kind (BR-TRK-024).
 */
export function registerOrderKind() {
  return registerOrderKindProvider({
    owningModule: 'Product.SVC',
    kind: 'Service',
    fn: async (order) => {
      const items = await itemRepo().getAllAsync((i) => Number(i.orderId) === Number(order?.id));
      if (items.length === 0) return null;
      for (const item of items) {
        // eslint-disable-next-line no-await-in-loop
        if (!await isServiceProductAsync(item.productId)) return null;
      }
      return 'Service';
    },
  });
}

/**
 * BR-SVC-041: what SEL-017 reads to decide payout eligibility. The PRD names no contract id for
 * this read, so it rides on IC-SVC-01, which SEL already asks; flagged as a prototype choice.
 */
export async function serviceStageForLineAsync({ orderItemId, orderId = null }) {
  const record = orderItemId
    ? await stageAsync(orderItemId)
    : (await stagesAsync({ orderId }))[0] ?? null;
  if (!record) return { isServiceLine: false };
  return {
    isServiceLine: true,
    stage: record.stage,
    payoutEligible: record.payoutEligible === true && record.stage === STAGE.Accepted,
    rule: 'BR-SVC-041',
  };
}
