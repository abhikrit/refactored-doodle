// PRD-SVC-010 Service reminders and follow-up (held by PO-REC-v8).
//
// MessageTemplate.DelayBeforeSend counts from queueing, not from the booking start, so a scheduled
// task is needed. BR-SVC-080: at most one reminder per lead time and one feedback request per
// line, and the TRK-006 channel preferences always apply.
// BR-SVC-100: the task checks the feature state through IC-PLT-02 and skips a store where it is off.

import { repository } from '../../../core/repository.js';
import { checkAllowedAsync } from '../../product-trk/services/preferences.js';
import { sendEventAsync } from './notify.js';
import { featureEnabledAsync, featureOff } from './pricing.js';
import { POLICY_TYPE, policyInForceAsync, savePolicyAsync } from './bookings.js';
import { STAGE, stagesAsync } from './stages.js';

const now = () => new Date().toISOString();
const logRepo = () => repository('ReminderLog');
const bookingRepo = () => repository('Booking');
const slotRepo = () => repository('BookingSlot');
const itemRepo = () => repository('OrderItem');
const orderRepo = () => repository('Order');
const productRepo = () => repository('Product');
const customerRepo = () => repository('Customer');

export const HELD_LABEL = 'Prototype default - decision PO-REC-v8 pending';
export const LOG_TYPE = { Reminder: 'Reminder', Feedback: 'Feedback' };

/** The lead times and the follow-up delay per service: rows, not setting keys (BR-SVC-101). */
export async function reminderRuleAsync({ productId, at = null, storeId = 1 }) {
  const policy = await policyInForceAsync({
    productId, type: POLICY_TYPE.Reminder, at, storeId,
  });
  if (!policy) return null;
  return { ...policy.values, policyId: policy.id, version: policy.version };
}

export async function saveReminderRuleAsync({
  productId, leadTimeHours = [], followUpDelayHours = null, customer = null, storeId = 1,
}) {
  return savePolicyAsync({
    productId,
    type: POLICY_TYPE.Reminder,
    values: {
      // the PRD gives "for example a list of hours before the start; values not stated"
      leadTimeHours: leadTimeHours.map(Number),
      followUpDelayHours: followUpDelayHours === null ? null : Number(followUpDelayHours),
    },
    customer,
    storeId,
  });
}

/**
 * TRK-006 through IC-TRK-06 CheckAllowed, asked per channel: SVC sends nothing a customer has
 * turned off, even though the TRK-005 engine would also block it (BR-SVC-080).
 */
async function allowedChannelsAsync({
  customerId, category, storeId = 1, at = null,
}) {
  const wanted = ['email', 'sms'];
  const allowed = [];
  const reasons = [];
  for (const channel of wanted) {
    // eslint-disable-next-line no-await-in-loop
    const verdict = await checkAllowedAsync({
      customerId, channel, category, sender: 'Product.SVC', storeId, at,
    });
    if (verdict.allowed === true) allowed.push(channel);
    else reasons.push({ channel, reason: verdict.reason ?? 'not allowed' });
  }
  return {
    asked: true,
    channels: allowed,
    optedOut: allowed.length === 0,
    reasons,
    contract: 'IC-TRK-06 CheckAllowed',
  };
}

const alreadySentAsync = ({
  bookingId = null, orderItemId = null, type, leadTime = null,
}) => logRepo().getOneAsync((l) => l.type === type
  && (bookingId === null || Number(l.bookingId ?? 0) === Number(bookingId))
  && (orderItemId === null || Number(l.orderItemId ?? 0) === Number(orderItemId))
  && (leadTime === null || Number(l.leadTime ?? -1) === Number(leadTime)));

/**
 * AC-SVC-010-01-01: one reminder per lead time for a Confirmed booking that has reached it, on the
 * channels the customer allows, and never twice.
 * AC-SVC-010-01-02: a cancelled or rescheduled booking gets no reminder for the old slot;
 * reminders follow the new slot, because the lead time is measured against the slot the booking
 * points at now.
 * AC-SVC-010-01-03 (BR-SVC-100): with the feature off for a store the task sends nothing for it.
 */
export async function runReminderTaskAsync({ storeId = 1, at = null } = {}) {
  if (!await featureEnabledAsync('PRD-SVC-010', storeId)) {
    return { ...featureOff('PRD-SVC-010'), ran: false, sent: [], skippedStore: Number(storeId) };
  }
  const when = at ? new Date(at) : new Date();
  const bookings = await bookingRepo().getAllAsync((b) => b.status === 'Confirmed');
  const sent = [];
  const skipped = [];
  for (const booking of bookings) {
    // eslint-disable-next-line no-await-in-loop
    const slot = await slotRepo().getByIdAsync(Number(booking.slotId));
    if (!slot || Number(slot.storeId ?? 1) !== Number(storeId)) continue;
    // eslint-disable-next-line no-await-in-loop
    const rule = await reminderRuleAsync({ productId: booking.productId, storeId });
    if (!rule || (rule.leadTimeHours ?? []).length === 0) {
      skipped.push({ bookingId: booking.id, why: 'no reminder lead times are configured for that service' });
      continue;
    }
    const start = new Date(slot.start);
    for (const lead of rule.leadTimeHours) {
      const due = new Date(start.getTime() - Number(lead) * 3600000);
      if (due > when || start < when) continue;
      // eslint-disable-next-line no-await-in-loop
      if (await alreadySentAsync({ bookingId: booking.id, type: LOG_TYPE.Reminder, leadTime: lead })) {
        skipped.push({ bookingId: booking.id, leadTime: lead, why: 'already sent' });
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const preference = await allowedChannelsAsync({
        customerId: booking.customerId, category: 'Operations', storeId, at: when,
      });
      if (preference.optedOut === true) {
        skipped.push({ bookingId: booking.id, leadTime: lead, why: 'the customer allows no channel for reminders' });
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const shopper = booking.customerId
        ? await customerRepo().getByIdAsync(Number(booking.customerId)) : null;
      // eslint-disable-next-line no-await-in-loop
      const product = await productRepo().getByIdAsync(Number(booking.productId));
      // eslint-disable-next-line no-await-in-loop
      const notification = await sendEventAsync({
        code: 'Svc.Core.BookingReminder',
        to: shopper?.email ?? null,
        tokens: { Service: product?.name ?? '', Date: slot.start },
        storeId,
        feature: 'PRD-SVC-010',
      });
      // eslint-disable-next-line no-await-in-loop
      await logRepo().insertAsync({
        bookingId: booking.id,
        orderItemId: booking.orderItemId ?? null,
        type: LOG_TYPE.Reminder,
        leadTime: Number(lead),
        slotStart: slot.start,
        channels: preference.channels,
        sentOnUtc: now(),
        storeId: Number(storeId),
      });
      sent.push({
        bookingId: booking.id, leadTime: Number(lead), slotStart: slot.start, notification, channels: preference.channels,
      });
    }
  }
  return {
    ok: true,
    ran: true,
    sent,
    skipped,
    rule: 'BR-SVC-080',
    why: 'MessageTemplate.DelayBeforeSend counts from queueing, not from the booking start',
    held: { decision: 'PO-REC-v8', label: HELD_LABEL },
  };
}

/**
 * AC-SVC-010-02-01: once a line is Accepted and the follow-up delay has passed, one feedback
 * request per order line, with a link to the native product review form (CAT-029).
 * AC-SVC-010-02-02: a customer who has opted out of feedback messages gets none.
 */
export async function runFeedbackTaskAsync({ storeId = 1, at = null } = {}) {
  if (!await featureEnabledAsync('PRD-SVC-010', storeId)) {
    return { ...featureOff('PRD-SVC-010'), ran: false, sent: [], skippedStore: Number(storeId) };
  }
  const when = at ? new Date(at) : new Date();
  const accepted = await stagesAsync({ stage: STAGE.Accepted });
  const sent = [];
  const skipped = [];
  for (const record of accepted) {
    if (Number(record.storeId ?? 1) !== Number(storeId)) continue;
    // eslint-disable-next-line no-await-in-loop
    const rule = await reminderRuleAsync({ productId: record.productId, storeId });
    if (!rule || rule.followUpDelayHours === null || rule.followUpDelayHours === undefined) {
      skipped.push({ orderItemId: record.orderItemId, why: 'no follow-up delay is configured for that service' });
      continue;
    }
    const acceptedAt = record.acceptedOnUtc
      ?? (record.stageHistory ?? []).filter((h) => h.to === STAGE.Accepted).pop()?.at;
    if (!acceptedAt) continue;
    const due = new Date(new Date(acceptedAt).getTime() + Number(rule.followUpDelayHours) * 3600000);
    if (due > when) continue;
    // eslint-disable-next-line no-await-in-loop
    if (await alreadySentAsync({ orderItemId: record.orderItemId, type: LOG_TYPE.Feedback })) {
      skipped.push({ orderItemId: record.orderItemId, why: 'already sent' });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const item = await itemRepo().getByIdAsync(Number(record.orderItemId));
    // eslint-disable-next-line no-await-in-loop
    const order = await orderRepo().getByIdAsync(Number(item?.orderId));
    // eslint-disable-next-line no-await-in-loop
    const preference = await allowedChannelsAsync({
      customerId: order?.customerId, category: 'Marketing', storeId, at: when,
    });
    if (preference.optedOut === true) {
      skipped.push({ orderItemId: record.orderItemId, why: 'the customer has opted out of feedback messages' });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const shopper = order?.customerId ? await customerRepo().getByIdAsync(Number(order.customerId)) : null;
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(record.productId));
    // eslint-disable-next-line no-await-in-loop
    const notification = await sendEventAsync({
      code: 'Svc.Core.FeedbackRequest',
      to: shopper?.email ?? null,
      tokens: { Service: product?.name ?? '', Link: `/productreviews/${record.productId}` },
      storeId,
      feature: 'PRD-SVC-010',
    });
    // eslint-disable-next-line no-await-in-loop
    await logRepo().insertAsync({
      bookingId: null,
      orderItemId: record.orderItemId,
      type: LOG_TYPE.Feedback,
      leadTime: null,
      channels: preference.channels,
      sentOnUtc: now(),
      storeId: Number(storeId),
    });
    sent.push({
      orderItemId: record.orderItemId,
      notification,
      reviewLink: `/productreviews/${record.productId}`,
      reviewFeature: 'PRD-CAT-029',
      native: 'ProductReviewPossibleOnlyAfterPurchasing',
    });
  }
  return {
    ok: true, ran: true, sent, skipped, rule: 'BR-SVC-080',
  };
}

export const remindersSentAsync = ({ bookingId = null, type = null } = {}) => logRepo()
  .getAllAsync((l) => (bookingId === null || Number(l.bookingId ?? 0) === Number(bookingId))
    && (type === null || l.type === type));
