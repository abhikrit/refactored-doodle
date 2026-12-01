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
