// PRD-SVC-008 Rental and hire. Ready, condition OVR-REG.
//
// The dates, the price per rental period and the date validation are native. What is missing in
// 5.00.1 is an availability check for the chosen dates, so BR-SVC-060: availability for each day
// of a period = hire units minus units on overlapping non-cancelled order lines and active holds
// of other customers; a request with any day at zero is refused.
//
// SVC registers NO IShoppingCartService override: the check is a provider to the one CHK-003
// override (IC-CHK-01, BR-CHK-015), which the native GetShoppingCartItemWarningsAsync and
// GetRentalProductWarningsAsync both reach, and placement re-runs item warnings.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { resource as localeResource } from '../../../core/messages.js';
import { getSettingAsync } from '../../../core/settings.js';
import { withLockAsync } from '../../../core/locker.js';
import { registerCartCheckProvider } from '../../product-chk/services/validation.js';
import { featureEnabledAsync, featureOff } from './pricing.js';
import { RESOURCES_MANAGE, denied, serviceProviderCheckAsync } from './resources.js';

const now = () => new Date().toISOString();
const capacityRepo = () => repository('RentalCapacity');
const holdRepo = () => repository('RentalHold');
const itemRepo = () => repository('OrderItem');
const orderRepo = () => repository('Order');
const productRepo = () => repository('Product');
const resourceRepo = () => repository('ServiceResource');

/** SM-SVC-06. */
export const HOLD_STATE = { Held: 'Held', Converted: 'Converted', Released: 'Released' };
/** The native rental periods; 5.00.1 has no Hour (RentalPricePeriod: Days, Weeks, Months, Years). */
export const RENTAL_PERIOD = {
  Days: 'Days', Weeks: 'Weeks', Months: 'Months', Years: 'Years',
};
const PERIOD_DAYS = {
  Days: 1, Weeks: 7, Months: 30, Years: 365,
};

export const rentalLockKey = (productId) => `svc-rental-${productId}`;

const dayList = (start, end) => {
  const out = [];
  for (let d = new Date(`${String(start).slice(0, 10)}T00:00:00.000Z`);
    d <= new Date(`${String(end).slice(0, 10)}T00:00:00.000Z`);
    d = new Date(d.getTime() + 86400000)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
};

/* ======================================================= the native price =============== */

/**
 * AC-SVC-008-01-01: the price is the native price x the number of rental periods
 * (IProductService.GetRentalPeriods), and the dates are stored on the order line.
 */
export async function rentalPriceAsync({
  productId, startDate, endDate, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (product.isRental !== true) return { ok: false, message: 'that product is not a rental product' };
  const period = product.rentalPricePeriod ?? RENTAL_PERIOD.Days;
  const length = Number(product.rentalPriceLength ?? 1);
  const days = Math.max(1, Math.round(
    (new Date(endDate) - new Date(startDate)) / 86400000,
  ));
  // native GetRentalPeriods: ceil(days / (length x days-per-period)), at least 1
  const perPeriod = PERIOD_DAYS[period] * length;
  const periods = Math.max(1, Math.ceil(days / perPeriod));
  return {
    ok: true,
    rentalPricePeriod: period,
    rentalPriceLength: length,
    days,
    periods,
    unitPrice: Number(product.price),
    price: Number((Number(product.price) * periods).toFixed(2)),
    storedOnOrderLine: ['rentalStartDateUtc', 'rentalEndDateUtc'],
    native: 'IProductService.GetRentalPeriods; PriceCalculationService',
  };
}

/**
 * AC-SVC-008-01-02: the native rental warning for an end before the start or a start before
 * today, shown with the native resource keys, and the item is not added.
 */
export function rentalDateWarnings({ startDate, endDate, at = null }) {
  const warnings = [];
  const today = new Date(`${(at ? new Date(at) : new Date()).toISOString().slice(0, 10)}T00:00:00.000Z`);
  const start = new Date(`${String(startDate).slice(0, 10)}T00:00:00.000Z`);
  const end = new Date(`${String(endDate).slice(0, 10)}T00:00:00.000Z`);
  if (!startDate) warnings.push({ key: 'ShoppingCart.Rental.EnterStartDate', message: 'Enter rental start date' });
  if (!endDate) warnings.push({ key: 'ShoppingCart.Rental.EnterEndDate', message: 'Enter rental end date' });
  if (startDate && endDate && end <= start) {
    warnings.push({ key: 'ShoppingCart.Rental.EndDateLessStartDate', message: 'Rental end date should be greater than start date' });
  }
  if (startDate && start < today) {
    warnings.push({ key: 'ShoppingCart.Rental.StartDateLessThanToday', message: 'Rental start date should be greater than today' });
  }
  return {
    warnings, refused: warnings.length > 0, added: warnings.length === 0, native: true,
  };
}

/* ======================================================= the hire units ================= */

/**
 * AC-SVC-008-03-01: the provider sets how many units can be hired out, or links equipment
 * resources from SVC-002; availability for a date is that number minus the units already taken.
 */
export async function saveCapacityAsync({
  productId, units = null, resourceIds = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(RESOURCES_MANAGE, customer)) return denied(RESOURCES_MANAGE);
  const provider = await serviceProviderCheckAsync(customer, storeId);
  if (provider.ok !== true) return provider;
  if (units === null && resourceIds.length === 0) {
    return { ok: false, message: 'a rental capacity is a number of units or the equipment resources that make it up' };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const existing = await capacityRepo().getOneAsync((c) => Number(c.productId) === Number(productId));
  const row = {
    productId: Number(productId),
    vendorId: provider.vendorId,
    units: units === null ? null : Number(units),
    resourceIds: resourceIds.map(Number),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await capacityRepo().updateAsync({ ...existing, ...row })
    : await capacityRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, capacity: saved, totalUnits: await totalUnitsAsync(productId) };
}

async function totalUnitsAsync(productId) {
  const capacity = await capacityRepo().getOneAsync((c) => Number(c.productId) === Number(productId));
  if (!capacity) return 0;
  if (capacity.units !== null && capacity.units !== undefined) return Number(capacity.units);
  let units = 0;
  for (const id of capacity.resourceIds ?? []) {
    // eslint-disable-next-line no-await-in-loop
    const res = await resourceRepo().getByIdAsync(Number(id));
    if (res?.isActive === true) units += Number(res.capacityPerSlot ?? 1);
  }
  return units;
}

export { totalUnitsAsync };

/**
 * BR-SVC-060: the units free on every day of the period. Order lines of cancelled orders and
 * expired holds do not count; the asking customer's own holds do not count against them.
 */
export async function availabilityAsync({
  productId, startDate, endDate, excludeCustomerId = null, at = null, storeId = 1,
}) {
  const units = await totalUnitsAsync(productId);
  const when = at ? new Date(at) : new Date();
  const days = dayList(startDate, endDate);
  const lines = await itemRepo().getAllAsync((i) => Number(i.productId) === Number(productId)
    && i.rentalStartDateUtc && i.rentalEndDateUtc);
  const taken = {};
  for (const day of days) taken[day] = 0;
  for (const line of lines) {
    // eslint-disable-next-line no-await-in-loop
    const order = await orderRepo().getByIdAsync(Number(line.orderId));
    if (!order || order.orderStatus === 'Cancelled') continue;
    for (const day of dayList(line.rentalStartDateUtc, line.rentalEndDateUtc)) {
      if (taken[day] !== undefined) taken[day] += Number(line.quantity ?? 1);
    }
  }
  const holds = await holdRepo().getAllAsync((h) => Number(h.productId) === Number(productId)
    && h.status === HOLD_STATE.Held
    && new Date(h.expiresOnUtc) > when
    && (excludeCustomerId === null || Number(h.customerId ?? -1) !== Number(excludeCustomerId)));
  for (const hold of holds) {
    for (const day of dayList(hold.startDate, hold.endDate)) {
      if (taken[day] !== undefined) taken[day] += Number(hold.units ?? 1);
    }
  }
  const perDay = days.map((day) => ({ day, taken: taken[day], free: units - taken[day] }));
  const full = perDay.filter((d) => d.free <= 0);
  return {
    ok: true,
    units,
    perDay,
    freeThroughout: full.length === 0 && units > 0,
    fullDays: full.map((d) => d.day),
    rule: 'BR-SVC-060',
    countsHoldsOfOthers: true,
  };
}

/* ======================================================= the cart check ================= */

/**
 * AC-SVC-008-02-01: the rental-availability cart check provider. CHK-003's single
 * IShoppingCartService override calls it from GetShoppingCartItemWarningsAsync and
 * GetRentalProductWarningsAsync with the candidate item and its rental dates; placement fails too,
 * because PlaceOrderAsync re-runs the item warnings.
 */
export function registerRentalCheck() {
  return registerCartCheckProvider({
    area: 'SVC',
    feature: 'PRD-SVC-008',
    name: 'a rental item is free for every day of the period asked',
    fn: async ({
      product = null, productId = null, quantity = 1, customer = null, item = null, rental = null,
      rentalStartDateUtc = null, rentalEndDateUtc = null, storeId = 1,
    }) => {
      const id = Number(product?.id ?? productId ?? item?.productId ?? 0);
      if (!id) return null;
      const row = product ?? await productRepo().getByIdAsync(id);
      if (row?.isRental !== true) return null;
      // the host passes the candidate item and its rental dates; the dates may arrive on the
      // item, on a rental object or on their own
      const start = rentalStartDateUtc ?? rental?.startDate ?? rental?.rentalStartDateUtc
        ?? item?.rentalStartDateUtc ?? null;
      const end = rentalEndDateUtc ?? rental?.endDate ?? rental?.rentalEndDateUtc
        ?? item?.rentalEndDateUtc ?? null;
      if (!start || !end) return null; // the native date warnings answer
      const free = await availabilityAsync({
        productId: id,
        startDate: start,
        endDate: end,
        excludeCustomerId: customer?.id ?? null,
        storeId,
      });
      if (free.units === 0) return null; // no capacity configured: nothing for SVC to say
      const short = free.perDay.filter((d) => d.free < Number(quantity));
      if (short.length === 0) return null;
      // the host reads result.warnings as an array
      return {
        warnings: [{
          key: 'Svc.RentalUnavailable',
          messageKey: 'Svc.RentalUnavailable',
          message: localeResource('Svc.RentalUnavailable'),
          fullDays: short.map((d) => d.day),
          feature: 'PRD-SVC-008',
          rule: 'BR-SVC-060',
        }],
      };
    },
  });
}

/* ======================================================= the hold ======================= */

/**
 * AC-SVC-008-02-02: a free unit is held under ILocker key 'svc-rental-{ProductId}' at the confirm
 * step and counted against other customers until the order is placed or the hold expires. The hold
 * time is a client value with no stated default, so with nothing configured no hold is taken and
 * SVC says so.
 */
export async function holdRentalAsync({
  productId, startDate, endDate, units = 1, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-SVC-008', storeId)) return featureOff('PRD-SVC-008');
  const minutes = await getSettingAsync('servicessettings.rentalholdminutes', storeId, null);
  if (minutes === null || minutes === undefined) {
    return {
      ok: false,
      notConfigured: true,
      setting: 'servicessettings.rentalholdminutes',
      message: 'the rental hold time is a client value with no default, so no hold is taken until it is set',
    };
  }
  return withLockAsync(rentalLockKey(productId), async () => {
    const free = await availabilityAsync({
      productId, startDate, endDate, excludeCustomerId: customer?.id ?? null, storeId,
    });
    const short = free.perDay.filter((d) => d.free < Number(units));
    if (short.length > 0) {
      return {
        ok: false,
        refused: true,
        messageKey: 'Svc.RentalUnavailable',
        message: localeResource('Svc.RentalUnavailable'),
        fullDays: short.map((d) => d.day),
      };
    }
    const hold = await holdRepo().insertAsync({
      productId: Number(productId),
      customerId: customer?.id ?? null,
      startDate: String(startDate).slice(0, 10),
      endDate: String(endDate).slice(0, 10),
      units: Number(units),
      expiresOnUtc: new Date(Date.now() + Number(minutes) * 60000).toISOString(),
      status: HOLD_STATE.Held,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    return {
      ok: true,
      hold,
      stateModel: 'SM-SVC-06',
      lockKey: rentalLockKey(productId),
      holdMinutes: Number(minutes),
      countedForOthers: true,
    };
  });
}

/** SM-SVC-06: the order is placed, so the hold becomes Converted. */
export async function convertHoldAsync({ holdId, orderItemId = null }) {
  const hold = await holdRepo().getByIdAsync(Number(holdId));
  if (!hold) return { ok: false, message: 'no such hold' };
  if (hold.status !== HOLD_STATE.Held) {
    return {
      ok: false, refused: true, from: hold.status, stateModel: 'SM-SVC-06', nothingChanged: true,
    };
  }
  const saved = await holdRepo().updateAsync({
    ...hold, status: HOLD_STATE.Converted, orderItemId: orderItemId === null ? null : Number(orderItemId),
  });
  return { ok: true, hold: saved, status: HOLD_STATE.Converted };
}

/** SM-SVC-06: the hold time passes or the line is removed, so the hold is Released. */
export async function releaseHoldAsync({ holdId, reason = 'the line was removed' }) {
  const hold = await holdRepo().getByIdAsync(Number(holdId));
  if (!hold) return { ok: false, message: 'no such hold' };
  if (hold.status !== HOLD_STATE.Held) {
    return {
      ok: false, refused: true, from: hold.status, stateModel: 'SM-SVC-06', nothingChanged: true,
    };
  }
  const saved = await holdRepo().updateAsync({ ...hold, status: HOLD_STATE.Released, releaseReason: reason });
  return { ok: true, hold: saved, status: HOLD_STATE.Released };
}

export async function runRentalHoldExpiryTaskAsync({ storeId = 1, at = null } = {}) {
  const when = at ? new Date(at) : new Date();
  const stale = await holdRepo().getAllAsync((h) => h.status === HOLD_STATE.Held
    && new Date(h.expiresOnUtc) <= when);
  const released = [];
  for (const hold of stale) {
    // eslint-disable-next-line no-await-in-loop
    released.push(await releaseHoldAsync({ holdId: hold.id, reason: 'the hold time passed' }));
  }
  return { ok: true, ran: true, released: released.length };
}

export const holdsAsync = ({ productId = null, status = null } = {}) => holdRepo()
  .getAllAsync((h) => (productId === null || Number(h.productId) === Number(productId))
    && (status === null || h.status === status));
export const capacitiesAsync = ({ vendorId = null } = {}) => capacityRepo()
  .getAllAsync((c) => (vendorId === null || Number(c.vendorId) === Number(vendorId)));
