// PRD-LOG-005 Estimated delivery time engine.
//
// BR-LOG-030: the dispatch day is the order day when the order is placed before the ORD-011
// cut-off of its service level on a working day of the ORD-011 calendar, and the next working day
// otherwise; the dispatch day then moves to the next departure day of the transport link;
// earliest = dispatch day + ORD-011 handling time + minimum transit days and latest = dispatch
// day + handling time + maximum transit days, skipping the non-working days of the calendar.
// The cut-off, the handling time and the calendar have one source, PRD-ORD-011 ServiceLevel, so
// LOG stores none of its own (AC-LOG-005-02-01).
//
// AC-LOG-005-01-04: with no standard for the route, the native transit days of the rate or of the
// pickup point are used; with neither, the answer carries Log.EdtUnavailable. The IC-CHK-03
// adapter in estimates.js keeps CHK-014's own contract, where no date simply means no date.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import {
  serviceLevelAsync, isWorkingDay, nextWorkingDay, addWorkingDays, beforeCutOff,
} from '../../product-ord/services/service-levels.js';
import { areaForAddressAsync, SHIPPING_PERMISSION } from './coverage.js';

const standardRepo = () => repository('DeliveryStandard');
const cacheRepo = () => repository('DeliveryWindowCache');
const quoteRepo = () => repository('OrderDeliveryQuote');
const now = () => new Date().toISOString();
const isoDate = (d) => new Date(d).toISOString().slice(0, 10);
const DAY = 24 * 60 * 60 * 1000;

/* ============================================ the delivery standards ========== */

/** AC-LOG-005-02-01: one delivery standard. LOG keeps no cut-off, handling time or calendar. */
export async function saveDeliveryStandardAsync({
  id = null, originId = null, serviceAreaId = null, shippingMethodId,
  transitMin, transitMax, departureWeekdays = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(SHIPPING_PERMISSION, customer)) {
    return {
      ok: false,
      denied: true,
      permission: SHIPPING_PERMISSION,
      message: `Access denied: ${SHIPPING_PERMISSION} is required.`,
      nothingChanged: true,
    };
  }
  if (shippingMethodId === null || shippingMethodId === undefined) {
    return { ok: false, message: 'a standard names its service level', nothingChanged: true };
  }
  if (Number(transitMin) > Number(transitMax)) {
    return { ok: false, message: 'the minimum transit days cannot be more than the maximum', nothingChanged: true };
  }
  const existing = id ? await standardRepo().getByIdAsync(Number(id)) : null;
  const row = {
    originId: originId === null ? null : Number(originId),
    serviceAreaId: serviceAreaId === null ? null : Number(serviceAreaId),
    shippingMethodId: Number(shippingMethodId),
    transitMin: Number(transitMin),
    transitMax: Number(transitMax),
    departureWeekdays: departureWeekdays === null ? null : departureWeekdays.map(Number),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await standardRepo().updateAsync({ ...existing, ...row })
    : await standardRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-LOG-002',
    area: 'LOG',
    feature: 'PRD-LOG-005',
    entity: 'DeliveryStandard',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: existing
      ? { transitMin: existing.transitMin, transitMax: existing.transitMax, departureWeekdays: existing.departureWeekdays }
      : null,
    after: {
      transitMin: saved.transitMin,
      transitMax: saved.transitMax,
      departureWeekdays: saved.departureWeekdays,
    },
  });
  return {
    ok: true,
    standard: saved,
    cutOffFrom: 'PRD-ORD-011 ServiceLevel',
    handlingTimeFrom: 'PRD-ORD-011 ServiceLevel',
    calendarFrom: 'PRD-ORD-011 ServiceLevel',
    keepsNoneOfItsOwn: true,
  };
}

export const deliveryStandardsAsync = ({ storeId = 1 } = {}) => standardRepo()
  .getAllAsync((s) => Number(s.storeId ?? storeId) === Number(storeId));

async function standardForAsync({
  shippingMethodId, serviceAreaId = null, originId = null, storeId = 1,
}) {
  const rows = await deliveryStandardsAsync({ storeId });
  const candidates = rows.filter((s) => Number(s.shippingMethodId) === Number(shippingMethodId));
  const score = (s) => (Number(s.serviceAreaId ?? 0) === Number(serviceAreaId ?? 0) && s.serviceAreaId ? 2 : 0)
    + (Number(s.originId ?? 0) === Number(originId ?? 0) && s.originId ? 1 : 0);
  const matching = candidates.filter((s) => (s.serviceAreaId === null || s.serviceAreaId === undefined
    || Number(s.serviceAreaId) === Number(serviceAreaId))
    && (s.originId === null || s.originId === undefined || Number(s.originId) === Number(originId)));
  matching.sort((a, b) => score(b) - score(a));
  return matching[0] ?? null;
}

/* ============================================ BR-LOG-030 ===================== */

/**
 * AC-LOG-005-01-01 and 01-02: the dispatch day. Before the cut-off on a working day it is today;
 * otherwise the next working day; and then the next departure day of the transport link.
 */
export function dispatchDayOf({ level, standard, at }) {
  const placed = new Date(at);
  let dispatch = isWorkingDay(level, placed) && beforeCutOff(level, placed)
    ? new Date(placed)
    : nextWorkingDay(level, placed);
  const reasons = [];
  if (!isWorkingDay(level, placed)) reasons.push('the order was placed on a day that is not a working day');
  else if (!beforeCutOff(level, placed)) reasons.push(`the order was placed after the cut-off (${level?.cutOffTime})`);
  else reasons.push('the order was placed before the cut-off on a working day');

  const departures = standard?.departureWeekdays ?? null;
  if (departures && departures.length > 0) {
    let guard = 0;
    while (!departures.map(Number).includes(dispatch.getUTCDay()) && guard < 370) {
      dispatch = new Date(dispatch.getTime() + DAY);
      guard += 1;
    }
    reasons.push('the dispatch day moved to the next day the transport link departs');
  }
  return { dispatch, reasons };
}

/**
 * AC-LOG-005-01-01 to 01-04 and 01-06: the estimate for one service level and one destination,
 * or for one outlet.
 */
export async function edtAsync({
  shippingMethodId = null, shippingMethod = null, pickupPoint = null, address = {},
  originId = null, placedAt = null, storeId = 1,
}) {
  const at = placedAt ? new Date(placedAt) : new Date();
  const area = await areaForAddressAsync({ address, storeId });
  const methodId = shippingMethodId ?? shippingMethod?.id ?? null;
  const level = methodId === null
    ? null
    : await serviceLevelAsync({ shippingMethodId: methodId, storeId });
  const handling = Number(level?.handlingTimeDays ?? 0);

  if (pickupPoint) {
    // a pickup point: the date from which the order can be collected
    const standard = methodId === null
      ? null
      : await standardForAsync({
        shippingMethodId: methodId, serviceAreaId: area?.id ?? null, originId, storeId,
      });
    const transit = standard
      ? Number(standard.transitMax)
      : (pickupPoint.transitDays === null || pickupPoint.transitDays === undefined
        ? null
        : Number(pickupPoint.transitDays));
    if (transit === null) {
      return {
        kind: 'pickup',
        unavailable: true,
        messageKey: 'Log.EdtUnavailable',
        message: resource('Log.EdtUnavailable'),
        pickupPointId: pickupPoint.id ?? null,
      };
    }
    const { dispatch, reasons } = dispatchDayOf({ level, standard, at });
    const ready = addWorkingDays(level, dispatch, handling + transit);
    return {
      kind: 'pickup',
      pickupPointId: pickupPoint.id ?? null,
      earliest: isoDate(ready),
      latest: isoDate(ready),
      collectFrom: isoDate(ready),
      dispatchDay: isoDate(dispatch),
      handlingTimeDays: handling,
      transitDays: transit,
      basis: standard ? 'delivery standard' : 'the native transit days of the pickup point',
      reasons,
      source: 'PRD-LOG-005',
      rule: 'BR-LOG-030',
    };
  }

  if (methodId === null && shippingMethod === null) {
    return {
      unavailable: true, messageKey: 'Log.EdtUnavailable', message: resource('Log.EdtUnavailable'),
    };
  }
  const standard = methodId === null
    ? null
    : await standardForAsync({
      shippingMethodId: methodId, serviceAreaId: area?.id ?? null, originId, storeId,
    });
  const nativeTransit = Number(shippingMethod?.transitDays ?? shippingMethod?.transitdays ?? 0);
  if (!standard && !nativeTransit) {
    return {
      kind: 'delivery',
      unavailable: true,
      messageKey: 'Log.EdtUnavailable',
      message: resource('Log.EdtUnavailable'),
      basis: 'neither a delivery standard nor native transit days',
      source: 'PRD-LOG-005',
    };
  }
  const transitMin = standard ? Number(standard.transitMin) : nativeTransit;
  const transitMax = standard
    ? Number(standard.transitMax)
    : nativeTransit + Number(shippingMethod?.transitDaysSpread ?? 1);
  const { dispatch, reasons } = dispatchDayOf({ level, standard, at });
  const earliest = addWorkingDays(level, dispatch, handling + transitMin);
  const latest = addWorkingDays(level, dispatch, handling + transitMax);
  return {
    kind: 'delivery',
    shippingMethodId: methodId,
    shippingMethod: shippingMethod?.name ?? null,
    earliest: isoDate(earliest),
    latest: isoDate(latest),
    dispatchDay: isoDate(dispatch),
    handlingTimeDays: handling,
    transitMin,
    transitMax,
    departureWeekdays: standard?.departureWeekdays ?? null,
    basis: standard ? 'delivery standard' : 'the native transit days of the rate',
    serviceLevelFrom: level ? 'PRD-ORD-011 ServiceLevel' : 'no service level is configured',
    cutOffTime: level?.cutOffTime ?? null,
    workingDaysOnly: true,
    reasons,
    messageKey: 'Log.EdtRange',
    message: resource('Log.EdtRange', { 0: isoDate(earliest), 1: isoDate(latest) }),
    source: 'PRD-LOG-005',
    rule: 'BR-LOG-030',
  };
}

/* ============================================ the promise on the order ======== */

/**
 * AC-LOG-005-01-05: the promised range is stored with the order, and PRD-LOG-018 measures
 * against it. The row is the OrderDeliveryQuote that PRD-LOG-002 also writes the fee into.
 */
export async function storePromiseAsync({
  orderId, shippingMethodId = null, earliest = null, latest = null, originWarehouseId = null,
  storeId = 1,
}) {
  const existing = await quoteRepo().getOneAsync((q) => Number(q.orderId) === Number(orderId));
  const row = {
    orderId: Number(orderId),
    shippingMethodId: shippingMethodId === null ? (existing?.shippingMethodId ?? null) : Number(shippingMethodId),
    promisedEarliest: earliest,
    promisedLatest: latest,
    originWarehouseId: originWarehouseId === null
      ? (existing?.originWarehouseId ?? null)
      : Number(originWarehouseId),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await quoteRepo().updateAsync({ ...existing, ...row })
    : await quoteRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, quote: saved, measuredBy: 'PRD-LOG-018' };
}

export const orderQuoteAsync = (orderId) => quoteRepo()
  .getOneAsync((q) => Number(q.orderId) === Number(orderId));

/* ============================================ the precompute task ============= */

/**
 * AC-LOG-005-01-07: the task that precomputes a window per product and district, and a store
 * default where no district is chosen, so a listing page reads one row per product instead of
 * calling a rate engine per card (SRC-018, SRC-004 through IC-LOG-06).
 */
export async function runDeliveryWindowTaskAsync({ storeId = 1, at = null } = {}) {
  const interval = await getSettingAsync('log.deliverywindowtaskintervalseconds', storeId);
  const standards = await deliveryStandardsAsync({ storeId });
  const areas = await repository('ServiceArea')
    .getAllAsync((a) => Number(a.storeId ?? storeId) === Number(storeId));
  const products = await repository('Product')
    .getAllAsync((p) => p.published === true && p.deleted !== true && p.isShipEnabled !== false);
  if (standards.length === 0) {
    return {
      ok: true,
      ran: false,
      written: 0,
      reason: 'no delivery standard is configured, so no window can be precomputed',
      intervalStated: interval !== undefined && interval !== null,
      intervalSetting: 'log.deliverywindowtaskintervalseconds',
    };
  }
  const when = at ? new Date(at) : new Date();
  let written = 0;
  const districts = [...new Set(areas.map((a) => a.county).filter(Boolean))];
  for (const product of products) {
    // one row per district, and one with no district at all: the store default a card falls back
    // to when the shopper has chosen no district
    for (const district of [...districts, null]) {
      const address = district === null ? {} : { county: district };
      // eslint-disable-next-line no-await-in-loop
      const area = district === null ? null : await areaForAddressAsync({ address, storeId });
      const allowed = area && (area.allowedShippingMethodIds ?? []).length > 0
        ? area.allowedShippingMethodIds.map(Number)
        : standards.map((s) => Number(s.shippingMethodId));
      let best = null;
      for (const methodId of [...new Set(allowed)]) {
        // eslint-disable-next-line no-await-in-loop
        const answer = await edtAsync({
          shippingMethodId: methodId, address, placedAt: when, storeId,
        });
        if (answer.unavailable === true) continue;
        const earliestDays = Math.round((new Date(answer.earliest) - when) / DAY);
        const latestDays = Math.round((new Date(answer.latest) - when) / DAY);
        if (best === null || earliestDays < best.earliestDays) {
          best = { earliestDays, latestDays, methodId };
        }
      }
      if (best === null) continue;
      const existing = await cacheRepo().getOneAsync((r) => Number(r.productId) === Number(product.id)
        && String(r.district ?? '') === String(district ?? ''));
      const row = {
        productId: Number(product.id),
        district,
        earliestDays: best.earliestDays,
        latestDays: best.latestDays,
        text: best.earliestDays === best.latestDays
          ? `Delivery in ${best.latestDays} day(s)`
          : `Delivery in ${best.earliestDays} to ${best.latestDays} days`,
        computedOnUtc: now(),
        storeId: Number(storeId),
      };
      // eslint-disable-next-line no-await-in-loop
      if (existing) await cacheRepo().updateAsync({ ...existing, ...row });
      // eslint-disable-next-line no-await-in-loop
      else await cacheRepo().insertAsync(row);
      written += 1;
    }
  }
  return {
    ok: true,
    ran: true,
    written,
    products: products.length,
    districts: districts.length,
    storeDefaultWritten: true,
    readBy: ['PRD-SRC-018', 'PRD-SRC-004'],
    through: 'IC-LOG-06 GetDeliveryWindow',
    intervalStated: interval !== undefined && interval !== null,
    intervalSetting: 'log.deliverywindowtaskintervalseconds',
    note: interval === undefined || interval === null
      ? 'the task interval is a setting with no value stated in the specification'
      : null,
  };
}
