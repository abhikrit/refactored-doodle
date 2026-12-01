// PRD-ORD-011 service levels: the one source of the cut-off time, the handling time, the
// working-day calendar and the pickup deadline of a service level.
//
// BR-LOG-030 says plainly that these have one source, ORD-011 ServiceLevel, and that LOG stores
// none of its own. This module is that source: the entity, its reader and the working-day
// arithmetic every module shares. ORD-011's own acceptance criteria (the promise date on the
// order, the due time, the overdue escalation and the seller dashboard) are built with the ORD
// area; what is here is the entity other modules already need, so no second source appears.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { getSettingAsync } from '../../../core/settings.js';

const levelRepo = () => repository('ServiceLevel');
const now = () => new Date().toISOString();
const DAY = 24 * 60 * 60 * 1000;

export const SERVICE_LEVEL_PERMISSION = 'Orders.Core.Configuration.CreateEditDelete';
/** Monday to Saturday, as the seeded calendar; a client's own calendar is a pack value. */
export const DEFAULT_WORKING_WEEKDAYS = [1, 2, 3, 4, 5, 6];

export async function saveServiceLevelAsync({
  id = null, shippingMethodId = null, serviceCode = null, cutOffTime = null,
  handlingTimeDays = null, pickupDeadlineDays = null, escalationRoles = [],
  workingWeekdays = null, holidays = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(SERVICE_LEVEL_PERMISSION, customer)) {
    return {
      ok: false,
      denied: true,
      permission: SERVICE_LEVEL_PERMISSION,
      message: `Access denied: ${SERVICE_LEVEL_PERMISSION} is required.`,
      nothingChanged: true,
    };
  }
  if (shippingMethodId === null && serviceCode === null) {
    return { ok: false, message: 'a service level names a shipping method or a service code', nothingChanged: true };
  }
  if (cutOffTime !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(cutOffTime))) {
    return { ok: false, message: 'the cut-off time is written as HH:mm', nothingChanged: true };
  }
  const existing = id
    ? await levelRepo().getByIdAsync(Number(id))
    : await levelRepo().getOneAsync((l) => (shippingMethodId !== null
      && Number(l.shippingMethodId) === Number(shippingMethodId))
      || (serviceCode !== null && l.serviceCode === serviceCode));
  const row = {
    shippingMethodId: shippingMethodId === null ? (existing?.shippingMethodId ?? null) : Number(shippingMethodId),
    serviceCode: serviceCode ?? existing?.serviceCode ?? null,
    cutOffTime: cutOffTime ?? existing?.cutOffTime ?? null,
    handlingTimeDays: handlingTimeDays === null
      ? (existing?.handlingTimeDays ?? null)
      : Number(handlingTimeDays),
    pickupDeadlineDays: pickupDeadlineDays === null
      ? (existing?.pickupDeadlineDays ?? null)
      : Number(pickupDeadlineDays),
    escalationRoles: escalationRoles.length > 0 ? escalationRoles : (existing?.escalationRoles ?? []),
    workingWeekdays: workingWeekdays ?? existing?.workingWeekdays ?? null,
    holidays: holidays ?? existing?.holidays ?? [],
    storeId: Number(storeId),
  };
  const saved = existing
    ? await levelRepo().updateAsync({ ...existing, ...row })
    : await levelRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-ORD-007',
    area: 'ORD',
    feature: 'PRD-ORD-011',
    entity: 'ServiceLevel',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: existing
      ? { cutOffTime: existing.cutOffTime, handlingTimeDays: existing.handlingTimeDays }
      : null,
    after: { cutOffTime: saved.cutOffTime, handlingTimeDays: saved.handlingTimeDays },
  });
  return { ok: true, serviceLevel: saved };
}

/** The service level of a shipping method, or of a service code. */
export async function serviceLevelAsync({ shippingMethodId = null, serviceCode = null, storeId = 1 }) {
  const rows = await levelRepo().getAllAsync((l) => Number(l.storeId ?? storeId) === Number(storeId));
  return rows.find((l) => (shippingMethodId !== null && Number(l.shippingMethodId) === Number(shippingMethodId))
    || (serviceCode !== null && l.serviceCode === serviceCode)) ?? null;
}

export const serviceLevelsAsync = ({ storeId = 1 } = {}) => levelRepo()
  .getAllAsync((l) => Number(l.storeId ?? storeId) === Number(storeId));

/** Whether a date is a working day of this level's calendar. */
export function isWorkingDay(level, date) {
  const weekdays = level?.workingWeekdays ?? DEFAULT_WORKING_WEEKDAYS;
  const iso = new Date(date).toISOString().slice(0, 10);
  if ((level?.holidays ?? []).includes(iso)) return false;
  return weekdays.map(Number).includes(new Date(date).getUTCDay());
}

/** The next working day of this level's calendar, counting from the day after `date`. */
export function nextWorkingDay(level, date) {
  const next = new Date(new Date(date).getTime() + DAY);
  let guard = 0;
  while (!isWorkingDay(level, next) && guard < 370) {
    next.setTime(next.getTime() + DAY);
    guard += 1;
  }
  return next;
}

/** `days` working days after `date`, skipping the non-working days of the calendar. */
export function addWorkingDays(level, date, days) {
  let left = Math.max(0, Number(days) || 0);
  let cursor = new Date(date);
  let guard = 0;
  while (left > 0 && guard < 3700) {
    cursor = new Date(cursor.getTime() + DAY);
    if (isWorkingDay(level, cursor)) left -= 1;
    guard += 1;
  }
  return cursor;
}

/** Whether a time of day is before the level's cut-off (the store's own clock). */
export function beforeCutOff(level, at) {
  if (!level?.cutOffTime) return true; // no cut-off stated: nothing moves the dispatch day
  const [hours, minutes] = String(level.cutOffTime).split(':').map(Number);
  const when = new Date(at);
  const cut = new Date(when);
  cut.setUTCHours(hours, minutes, 0, 0);
  return when.getTime() < cut.getTime();
}

/**
 * BR-ORD-051: the due time of one order = the time of the start event, moved to the next working
 * day when it is after the cut-off, plus the handling time of the level. The order list reads it
 * so overdue orders sort first (AC-ORD-001-01-04).
 */
export async function dueTimeForOrderAsync({ order, storeId = 1 }) {
  const row = typeof order === 'object' ? order : await repository('Order').getByIdAsync(Number(order));
  if (!row) return null;
  const quote = await repository('OrderDeliveryQuote')
    .getOneAsync((q) => Number(q.orderId) === Number(row.id));
  const level = await serviceLevelAsync({
    shippingMethodId: quote?.shippingMethodId ?? null,
    serviceCode: row.serviceLevel ?? null,
    storeId,
  });
  if (!level) {
    return {
      dueOnUtc: null,
      overdue: false,
      from: null,
      configured: false,
      note: 'no service level is configured for this order',
    };
  }
  const startedAt = row.paidOnUtc ?? row.createdOnUtc ?? null;
  if (!startedAt) {
    return {
      dueOnUtc: null, overdue: false, from: 'the start event has not happened', configured: true,
    };
  }
  const start = beforeCutOff(level, startedAt)
    ? new Date(startedAt)
    : nextWorkingDay(level, startedAt);
  const handling = level.handlingTimeDays ?? null;
  if (handling === null || handling === undefined) {
    return {
      dueOnUtc: null,
      overdue: false,
      configured: true,
      handlingStated: false,
      from: 'the level states no handling time',
    };
  }
  const due = addWorkingDays(level, start, Number(handling));
  const delivered = row.deliveredOnUtc ?? row.completedOnUtc ?? null;
  return {
    dueOnUtc: due.toISOString(),
    overdue: !delivered && due.getTime() < Date.now(),
    configured: true,
    handlingStated: true,
    serviceLevel: level.name ?? level.serviceCode ?? level.shippingMethodId,
    from: 'the start event, the cut-off and the handling time of the service level',
    rule: 'BR-ORD-051',
  };
}

/**
 * AC-ORD-011-01-01: where the clock starts. An order placed after the cut-off of its level starts
 * on the next working day, and PRD-LOG-005 reads the same cut-off for the delivery estimate.
 */
export async function clockStartAsync({
  shippingMethodId = null, serviceCode = null, placedAt, storeId = 1,
}) {
  const level = await serviceLevelAsync({ shippingMethodId, serviceCode, storeId });
  if (!level) {
    return {
      ok: false, configured: false, message: 'no service level is configured for that service',
    };
  }
  const before = beforeCutOff(level, placedAt);
  const start = before ? new Date(placedAt) : nextWorkingDay(level, placedAt);
  return {
    ok: true,
    configured: true,
    beforeCutOff: before,
    cutOffTime: level.cutOffTime ?? null,
    cutOffStated: Boolean(level.cutOffTime),
    startsOnUtc: start.toISOString(),
    movedToNextWorkingDay: !before,
    timeZone: 'the store’s own clock',
    sameCutOffUsedBy: 'PRD-LOG-005 for the delivery estimate',
    rule: 'BR-ORD-051',
  };
}

/**
 * AC-ORD-011-02-01: the due time is calculated and stored on the order when it is placed or paid,
 * whichever the client's start-event setting names.
 */
export async function storeDueTimeAsync({ orderId, storeId = 1 }) {
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const startEvent = await getSettingAsync('ord.servicelevelstartevent', storeId);
  const stated = startEvent !== undefined && startEvent !== null;
  const due = await dueTimeForOrderAsync({ order, storeId });
  if (!due?.dueOnUtc) {
    return {
      ok: true,
      stored: false,
      reason: due?.note ?? due?.from ?? 'no due time could be calculated',
      startEvent: stated ? startEvent : null,
      startEventStated: stated,
      setting: 'ord.servicelevelstartevent',
    };
  }
  const saved = await repository('Order').updateAsync({
    ...order, serviceLevelDueOnUtc: due.dueOnUtc, serviceLevelName: due.serviceLevel ?? null,
  });
  return {
    ok: true,
    stored: true,
    dueOnUtc: saved.serviceLevelDueOnUtc,
    serviceLevel: due.serviceLevel ?? null,
    startEvent: stated ? startEvent : 'placement',
    startEventStated: stated,
    shownIn: ['the order console', 'the seller dashboard'],
    rule: 'BR-ORD-051',
  };
}

/**
 * AC-ORD-011-03-01 and 03-02: the task that flags an overdue order and escalates it to the roles
 * the level names, through the messaging module. What happens to an uncollected parcel afterwards
 * is PRD-LOG's.
 */
export async function runServiceLevelTaskAsync({ storeId = 1, at = null } = {}) {
  const when = at ? new Date(at) : new Date();
  const levels = await serviceLevelsAsync({ storeId });
  const orders = await repository('Order').getAllAsync((o) => Number(o.storeId ?? storeId) === Number(storeId)
    && !o.deliveredOnUtc
    && o.orderStatus !== 'Cancelled');
  const overdue = [];
  const uncollected = [];
  for (const order of orders) {
    // eslint-disable-next-line no-await-in-loop
    const due = order.serviceLevelDueOnUtc
      ? { dueOnUtc: order.serviceLevelDueOnUtc }
      : await dueTimeForOrderAsync({ order, storeId });
    const level = levels.find((l) => l.serviceCode === order.serviceLevel)
      ?? levels.find((l) => l.serviceCode === order.serviceLevelName)
      ?? null;
    // eslint-disable-next-line no-await-in-loop
    const task = await repository('SellerTask')
      .getOneAsync((t) => Number(t.orderId) === Number(order.id));
    const handedOver = (task?.state ?? task?.status) === 'HandedOver' || Boolean(order.shippedOnUtc);
    if (due?.dueOnUtc && !handedOver && new Date(due.dueOnUtc) < when) {
      // eslint-disable-next-line no-await-in-loop
      const escalated = await escalateAsync({
        order, level, kind: 'overdue', storeId,
      });
      overdue.push({ orderNumber: order.orderNumber, dueOnUtc: due.dueOnUtc, escalated });
    }
    // AC-ORD-011-03-02: the pickup deadline of the collection service
    const deadlineDays = level?.pickupDeadlineDays ?? null;
    if (deadlineDays !== null && order.readyForPickupOnUtc && !order.collectedOnUtc) {
      const deadline = addWorkingDays(level, order.readyForPickupOnUtc, Number(deadlineDays));
      if (deadline < when) {
        // eslint-disable-next-line no-await-in-loop
        const escalated = await escalateAsync({
          order, level, kind: 'uncollected', storeId,
        });
        uncollected.push({
          orderNumber: order.orderNumber,
          deadline: deadline.toISOString(),
          escalated,
          whatHappensNext: 'PRD-LOG-017 holds the parcel and PRD-LOG-013 opens the return',
        });
      }
    }
  }
  return {
    ok: true,
    overdue: overdue.length,
    orders: overdue,
    uncollected: uncollected.length,
    uncollectedOrders: uncollected,
    escalationLevels: 'the roles each service level names (Proposed)',
    through: 'PRD-TRK-005',
  };
}

async function escalateAsync({
  order, level, kind, storeId,
}) {
  const roles = level?.escalationRoles ?? [];
  const flagged = await repository('Order').updateAsync({
    ...order,
    serviceLevelOverdue: true,
    serviceLevelFlaggedOnUtc: new Date().toISOString(),
  });
  if (roles.length === 0) {
    return {
      sent: false,
      rolesStated: false,
      note: 'this service level names no escalation role, so nothing is sent',
      flagged: flagged.serviceLevelOverdue === true,
    };
  }
  const recipients = [];
  for (const role of roles) {
    // eslint-disable-next-line no-await-in-loop
    const staff = await repository('Customer')
      .getAllAsync((c) => (c.roles ?? []).includes(role));
    for (const person of staff) if (person.email) recipients.push(person.email);
  }
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    const messages = await sendEventAsync({
      code: 'Ord.Core.SlaEscalation',
      to: recipients.length > 0 ? recipients : null,
      tokens: {
        'Order.OrderNumber': order.orderNumber,
        'Order.Kind': kind,
        'Order.Due': order.serviceLevelDueOnUtc ?? '',
      },
      storeId,
      order,
    });
    return {
      sent: true, code: 'Ord.Core.SlaEscalation', roles, recipients: recipients.length, messages, flagged: true,
    };
  } catch (err) {
    return {
      sent: false, reason: err.message, roles, flagged: true,
    };
  }
}

/**
 * AC-ORD-011-04-01: the published levels and their handling times, and the measure the seller
 * indicator uses.
 */
export async function publishedServiceLevelsAsync({ storeId = 1 } = {}) {
  const levels = await serviceLevelsAsync({ storeId });
  return {
    ok: true,
    levels: levels.map((l) => ({
      name: l.name ?? l.serviceCode ?? String(l.shippingMethodId),
      handlingTimeDays: l.handlingTimeDays ?? null,
      handlingStated: l.handlingTimeDays !== undefined && l.handlingTimeDays !== null,
      cutOffTime: l.cutOffTime ?? null,
      pickupDeadlineDays: l.pickupDeadlineDays ?? null,
      escalationRoles: l.escalationRoles ?? [],
    })),
    shownOn: ['the seller dashboard', 'the seller terms'],
    missedDeadlinesDrive: 'PRD-ORD-004 automatic cancellation and its penalties',
    onTimeIndicator: 'PRD-SEL-011 measures the stored due time against the hand-over time',
  };
}
