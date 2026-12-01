// PRD-CAT-026 service listings, PRD-CAT-027 service booking (the IC-CAT-07 booking service),
// PRD-CAT-028 listing geo-location and PRD-CAT-031 the product-page delivery promise.
//
// BR-CAT-021: a booking and a slot's capacity change only through this service, under ILocker key
// 'cat-slot-{SlotId}'; a move takes both slot locks in ascending slot order; a place is taken only
// while held plus confirmed bookings are below capacity; generated capacity is never set below the
// confirmed bookings of a slot.
// BR-CAT-027: a service listing is offered only where the feature is on for the store (IC-PLT-02).

import { repository } from '../../../core/repository.js';
import { withLockAsync } from '../../../core/locker.js';
import { auditAsync } from '../../../core/audit.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { getSettingAsync } from '../../../core/settings.js';
import { resource } from '../../../core/messages.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { isFeatureBuilt } from '../../../core/plugin-host.js';
import { insertProductAsync } from './products.js';

const now = () => new Date().toISOString();
const serviceRepo = () => repository('ProductService');
const slotRepo = () => repository('BookingSlot');
const bookingRepo = () => repository('Booking');
const locationRepo = () => repository('ProductLocation');
const productRepo = () => repository('Product');

export const slotLockKey = (slotId) => `cat-slot-${slotId}`;

/** SM-CAT-05, as the chapter states it for a booking. */
export const BOOKING_STATE = {
  Held: 'Held', Confirmed: 'Confirmed', Released: 'Released', Completed: 'Completed',
};
export const SM_CAT_05 = [
  { from: [null], event: 'slot selected and item added to cart', to: BOOKING_STATE.Held, effect: 'place reserved until hold expiry' },
  { from: [BOOKING_STATE.Held], event: 'order placed', to: BOOKING_STATE.Confirmed, effect: 'linked to order item' },
  { from: [BOOKING_STATE.Held], event: 'hold expires or item removed', to: BOOKING_STATE.Released, effect: 'place freed' },
  { from: [BOOKING_STATE.Confirmed], event: 'order cancelled', to: BOOKING_STATE.Released, effect: 'place freed by the release task' },
  { from: [null], event: 'direct booking', to: BOOKING_STATE.Confirmed, effect: 'no cart or order item' },
  { from: [BOOKING_STATE.Confirmed], event: 'move to another slot', to: BOOKING_STATE.Confirmed, effect: 'old place freed' },
  { from: [BOOKING_STATE.Confirmed], event: 'cancelled by customer or provider', to: BOOKING_STATE.Released, effect: 'place freed' },
  { from: [BOOKING_STATE.Confirmed], event: 'attended or no-show recorded', to: BOOKING_STATE.Completed, effect: 'the place is not freed' },
];

/** The outcomes SVC-003 records on a booking (SM-SVC-02). */
export const OUTCOME = {
  CancelledByCustomer: 'CancelledByCustomer',
  CancelledByProvider: 'CancelledByProvider',
  Attended: 'Attended',
  NoShowCustomer: 'NoShowCustomer',
  NoShowProvider: 'NoShowProvider',
};
const RELEASING_OUTCOMES = [OUTCOME.CancelledByCustomer, OUTCOME.CancelledByProvider];

/* ============================================== CAT-026 the service listings ==== */

/** IC-PLT-02 IsEnabled for the service listings of this store (BR-CAT-027). */
export async function serviceListingsEnabledAsync(storeId = 1) {
  const value = await getSettingAsync('productfeature.prd-cat-026', storeId);
  return {
    enabled: value === undefined || value === null ? true : Boolean(value),
    stated: value !== undefined && value !== null,
    contract: 'IC-PLT-02 IsEnabled',
    feature: 'PRD-CAT-026',
    rule: 'BR-CAT-027',
  };
}

/**
 * AC-CAT-026-01-01 and 01-02: a listing from the service template. It is not shipped, it is not
 * returnable, and it carries the service record; where the feature is off for the store the
 * template is not offered at all.
 */
export async function createServiceListingAsync({
  name, price, fullDescription = 'A service.', serviceType, deliveryMethod, coverageAreas = [],
  qualifications = [], customer = null, actor = null, storeId = 1,
}) {
  const enabled = await serviceListingsEnabledAsync(storeId);
  if (enabled.enabled !== true) {
    return {
      ok: false,
      refused: true,
      templateOffered: false,
      message: 'service listings are not switched on for this store',
      contract: 'IC-PLT-02 IsEnabled',
      rule: 'BR-CAT-027',
    };
  }
  const created = await insertProductAsync({
    product: {
      name,
      price: Number(price ?? 0),
      fullDescription,
      isShipEnabled: false,
      notReturnable: true,
      isService: true,
      stockQuantity: null,
      manageInventoryMethod: 0,
    },
    customer,
    actor,
    storeId,
    path: 'CAT service template',
  });
  if (created.ok !== true) return created;
  const service = await serviceRepo().insertAsync({
    productId: created.product.id,
    serviceType,
    deliveryMethod,
    coverageAreas,
    qualifications,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  return {
    ok: true,
    product: created.product,
    service,
    state: created.state,
    isShipEnabled: false,
    notReturnable: true,
    templateOffered: true,
    fulfilmentOwner: 'PRD-SVC-005 confirms a service was delivered; CAT records no fulfilment state',
  };
}

export const serviceRecordAsync = ({ productId }) => serviceRepo()
  .getOneAsync((s) => Number(s.productId) === Number(productId));

/** AC-CAT-026-01-02: what the wizard offers, so a disabled feature shows no service template. */
export async function listingTemplatesOfferedAsync({ storeId = 1 }) {
  const enabled = await serviceListingsEnabledAsync(storeId);
  const templates = ['goods'];
  if (enabled.enabled === true) templates.push('service');
  return {
    ok: true, templates, serviceTemplateOffered: enabled.enabled === true, rule: 'BR-CAT-027',
  };
}

/**
 * AC-CAT-026-01-04: a service covers the areas its record names; an address outside them is
 * refused with Cat.ServiceAreaNotCovered.
 */
export async function serviceAreaCheckAsync({ productId, area }) {
  const service = await serviceRecordAsync({ productId });
  if (!service) return { ok: true, covered: true, note: 'this listing is not a service' };
  const areas = (service.coverageAreas ?? []).map((a) => String(a).toLowerCase());
  if (areas.length === 0) {
    return {
      ok: true,
      covered: true,
      areasStated: false,
      note: 'this service states no coverage area, so nowhere is refused',
    };
  }
  const covered = areas.includes(String(area ?? '').toLowerCase());
  return {
    ok: covered,
    covered,
    added: covered,
    areas: service.coverageAreas,
    messageKey: covered ? null : 'Cat.ServiceAreaNotCovered',
    message: covered ? null : resource('Cat.ServiceAreaNotCovered'),
  };
}

/**
 * AC-CAT-026-01-03 and 01-05: what happens after a service is sold - it is not offered for return,
 * and the completion is SVC-005's, not CAT's.
 */
export async function serviceAfterSaleAsync({ productId }) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const service = await serviceRecordAsync({ productId });
  return {
    ok: true,
    isService: Boolean(service),
    offeredForReturn: product.notReturnable !== true,
    notReturnable: product.notReturnable === true,
    failedServicePath: 'PRD-SVC-005 NotDelivered',
    fulfilmentStateInCat: null,
    completionOwner: 'PRD-SVC-005',
  };
}

/** AC-CAT-026-02-01: what a shopper is shown about a service. */
export async function serviceViewAsync({ productId, storeId = 1 }) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const service = await serviceRecordAsync({ productId });
  // AC-CAT-026-02-01: the SVC-001 price model is shown only when SVC-001 is delivered. The PRD
  // names no contract for that, so CAT asks the plugin host whether the feature is built rather
  // than probing IC-SVC-02, which the PRD defines for voucher validation.
  const priceModel = isFeatureBuilt('PRD-SVC-001') ? { feature: 'PRD-SVC-001' } : null;
  return {
    ok: true,
    description: product.fullDescription,
    serviceType: service?.serviceType ?? null,
    deliveryMethod: service?.deliveryMethod ?? null,
    coverageAreas: service?.coverageAreas ?? [],
    qualifications: service?.qualifications ?? [],
    price: product.price,
    priceModel: priceModel
      ? { owner: 'PRD-SVC-001', provided: true }
      : {
        owner: 'PRD-SVC-001',
        provided: false,
        note: 'price on request and payment plans are PRD-SVC-001, which is not installed in this wave, so the fixed product price applies',
      },
    storeId: Number(storeId),
  };
}

/* ============================================== CAT-027 the slots and bookings == */

/**
 * AC-CAT-027-02-04 and 02-03 (IC-CAT-07 WriteSlots): the slots staff add, or SVC-002 generates.
 * A slot whose end is not after its start, or whose capacity is below its confirmed bookings, is
 * refused and nothing is saved for it.
 */
export async function writeSlotsAsync({
  productId, slots = [], customer = null, actor = null, storeId = 1, source = 'staff',
}) {
  if (source === 'staff' && !await authorizeAsync('Misc.Catalogue.Bookings.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Bookings.CreateEditDelete',
      message: 'Access denied: Misc.Catalogue.Bookings.CreateEditDelete is required.',
      nothingSaved: true,
    };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const written = [];
  const refused = [];
  for (const slot of slots) {
    const start = new Date(slot.start);
    const end = new Date(slot.end);
    if (!(end > start)) {
      refused.push({ slot, reason: 'the end of a slot is after its start' });
      continue;
    }
    const existing = slot.id
      ? await slotRepo().getByIdAsync(Number(slot.id))
      : await slotRepo().getOneAsync((s) => Number(s.productId) === Number(productId)
        && s.start === start.toISOString()
        && Number(s.storePickupPointId ?? 0) === Number(slot.storePickupPointId ?? 0)
        && Number(s.resourceId ?? 0) === Number(slot.resourceId ?? 0));
    const row = {
      productId: Number(productId),
      start: start.toISOString(),
      end: end.toISOString(),
      capacity: Number(slot.capacity ?? 1),
      storePickupPointId: slot.storePickupPointId === undefined || slot.storePickupPointId === null
        ? null : Number(slot.storePickupPointId),
      resourceId: slot.resourceId === undefined || slot.resourceId === null
        ? null : Number(slot.resourceId),
      storeId: Number(storeId),
    };
    if (!existing) {
      // eslint-disable-next-line no-await-in-loop
      written.push(await slotRepo().insertAsync({ ...row, createdOnUtc: now() }));
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const saved = await withLockAsync(slotLockKey(existing.id), async () => {
      const confirmed = (await bookingRepo().getAllAsync((b) => Number(b.slotId) === Number(existing.id)
        && [BOOKING_STATE.Confirmed, BOOKING_STATE.Completed].includes(b.status))).length;
      if (Number(row.capacity) < confirmed) {
        return {
          refused: true,
          reason: `the capacity ${row.capacity} is below the ${confirmed} bookings already confirmed`,
          confirmed,
          slotId: existing.id,
        };
      }
      return slotRepo().updateAsync({ ...existing, ...row });
    });
    if (saved.refused === true) {
      refused.push({ slot: { ...slot, id: existing.id }, ...saved, listedForStaff: true });
      continue;
    }
    written.push(saved);
  }
  return {
    ok: true,
    written: written.length,
    slots: written,
    refused,
    listedForStaff: refused.filter((r) => r.listedForStaff === true),
    contract: 'IC-CAT-07 WriteSlots',
    rule: 'BR-CAT-021',
    source,
  };
}

const takenOfAsync = async (slotId) => (await bookingRepo()
  .getAllAsync((b) => Number(b.slotId) === Number(slotId)
    && [BOOKING_STATE.Held, BOOKING_STATE.Confirmed, BOOKING_STATE.Completed].includes(b.status)
    && (b.status !== BOOKING_STATE.Held || new Date(b.holdExpiresOnUtc) > new Date()))).length;

/**
 * AC-CAT-027-01-01, 01-02 and 03-01: the free slots of a listing - by day, with the places left -
 * and the outlets they belong to. A full slot is not selectable.
 */
export async function freeSlotsAsync({
  productId, from = new Date(), days = 14, storePickupPointId = null, areaId = null, storeId = 1,
}) {
  const until = new Date(new Date(from).getTime() + days * 86400000);
  const slots = (await slotRepo().getAllAsync((s) => Number(s.productId) === Number(productId)
    && Number(s.storeId) === Number(storeId)
    && new Date(s.start) >= new Date(from)
    && new Date(s.start) <= until
    && (storePickupPointId === null
      || Number(s.storePickupPointId ?? 0) === Number(storePickupPointId))))
    .sort((a, b) => String(a.start).localeCompare(String(b.start)));
  const rows = [];
  for (const slot of slots) {
    // eslint-disable-next-line no-await-in-loop
    const taken = await takenOfAsync(slot.id);
    const places = Number(slot.capacity) - taken;
    // eslint-disable-next-line no-await-in-loop
    const outlet = slot.storePickupPointId
      ? await repository('StorePickupPoint').getByIdAsync(Number(slot.storePickupPointId))
      : null;
    rows.push({
      slotId: slot.id,
      start: slot.start,
      end: slot.end,
      day: String(slot.start).slice(0, 10),
      capacity: Number(slot.capacity),
      placesLeft: Math.max(0, places),
      full: places <= 0,
      selectable: places > 0,
      storePickupPointId: slot.storePickupPointId ?? null,
      outlet: outlet?.name ?? null,
      resourceId: slot.resourceId ?? null,
    });
  }
  const byDay = {};
  for (const row of rows) {
    byDay[row.day] = byDay[row.day] ?? [];
    byDay[row.day].push(row);
  }
  // AC-CAT-027-01-02: with the Services pack installed, the location step comes first and the
  // slots are limited to the resources SVC-002 says may serve (IC-SVC-01 GetEligibleResources).
  // Without it, the slots are the ones staff defined and no location or resource step is shown.
  const [svc] = providers('IC-SVC-01');
  const resourcesAsked = svc?.fn !== undefined;
  let offered = rows;
  let eligibleResourceIds = null;
  if (resourcesAsked) {
    const answer = await svc.fn({
      operation: 'GetEligibleResources', productId: Number(productId), areaId, storeId,
    });
    eligibleResourceIds = (answer?.resources ?? []).map((r) => Number(r.resourceId));
    // a slot staff defined without a resource stays on offer: SVC limits only its own slots
    offered = rows.filter((r) => r.resourceId === null
      || eligibleResourceIds.includes(Number(r.resourceId)));
  }
  const locationStepFirst = resourcesAsked && isFeatureBuilt('PRD-SVC-006');
  return {
    ok: true,
    slots: offered,
    allSlots: rows,
    byDay,
    free: offered.filter((r) => r.selectable),
    outlets: [...new Set(rows.map((r) => r.outlet).filter(Boolean))],
    locationStep: locationStepFirst
      ? { first: true, owner: 'PRD-SVC-006' }
      : { first: false, owner: 'PRD-SVC-006', note: 'no location step is shown: PRD-SVC-006 is not installed' },
    slotsLimitedToEligibleResources: resourcesAsked,
    eligibleResourceIds,
    slotsHiddenByEligibility: resourcesAsked ? rows.length - offered.length : 0,
    resourceChoice: resourcesAsked
      ? { asked: true, owner: 'PRD-SVC-002', contract: 'IC-SVC-01 GetEligibleResources' }
      : {
        asked: false,
        owner: 'PRD-SVC-002',
        note: 'no resource or location step is shown: the slots are the ones staff defined, because PRD-SVC-002 is not installed in this wave',
      },
  };
}

/**
 * AC-CAT-027-01-03 and 02-01 (IC-CAT-07 Hold): a hold against a cart item. Two shoppers who want
 * the last place both run under the slot lock; one gets it and the other is told the slot is full.
 */
export async function holdSlotAsync({
  slotId, cartItemId = null, customer = null, storeId = 1, holdMinutes = null,
}) {
  const slot = await slotRepo().getByIdAsync(Number(slotId));
  if (!slot) return { ok: false, message: 'no such slot' };
  const minutes = holdMinutes
    ?? await getSettingAsync('cat.booking.holdminutes', storeId);
  return withLockAsync(slotLockKey(slotId), async () => {
    const taken = await takenOfAsync(slotId);
    if (taken >= Number(slot.capacity)) {
      return {
        ok: false,
        refused: true,
        messageKey: 'Cat.SlotFull',
        message: resource('Cat.SlotFull'),
        placesLeft: 0,
        rule: 'BR-CAT-021',
      };
    }
    const booking = await bookingRepo().insertAsync({
      slotId: Number(slotId),
      productId: Number(slot.productId),
      cartItemId: cartItemId === null ? null : Number(cartItemId),
      orderItemId: null,
      customerId: customer?.id ?? null,
      status: BOOKING_STATE.Held,
      holdExpiresOnUtc: minutes === undefined || minutes === null
        ? new Date(Date.now() + 15 * 60000).toISOString()
        : new Date(Date.now() + Number(minutes) * 60000).toISOString(),
      holdMinutesStated: minutes !== undefined && minutes !== null,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    return {
      ok: true,
      booking,
      state: BOOKING_STATE.Held,
      placesLeft: Number(slot.capacity) - taken - 1,
      lockKey: slotLockKey(slotId),
      holdMinutesStated: minutes !== undefined && minutes !== null,
      note: minutes === undefined || minutes === null
        ? 'how long a hold lasts is a client value with no default (cat.booking.holdminutes); fifteen minutes is used until it is set'
        : null,
      rule: 'BR-CAT-021',
    };
  });
}

/** AC-CAT-027-01-04 (IC-CAT-07 Confirm): the hold becomes the order's booking. */
export async function confirmBookingAsync({
  bookingId = null, cartItemId = null, orderItemId, storeId = 1,
}) {
  const booking = bookingId
    ? await bookingRepo().getByIdAsync(Number(bookingId))
    : await bookingRepo().getOneAsync((b) => Number(b.cartItemId) === Number(cartItemId)
      && b.status === BOOKING_STATE.Held);
  if (!booking) return { ok: false, message: 'no held booking for that cart item' };
  if (new Date(booking.holdExpiresOnUtc) <= new Date()) {
    await bookingRepo().updateAsync({ ...booking, status: BOOKING_STATE.Released, releasedOnUtc: now() });
    return {
      ok: false,
      refused: true,
      messageKey: 'Cat.SlotHoldExpired',
      message: resource('Cat.SlotHoldExpired'),
      state: BOOKING_STATE.Released,
      chooseAgain: true,
    };
  }
  const saved = await withLockAsync(slotLockKey(booking.slotId), async () => bookingRepo().updateAsync({
    ...booking,
    status: BOOKING_STATE.Confirmed,
    orderItemId: Number(orderItemId),
    confirmedOnUtc: now(),
  }));
  return {
    ok: true,
    booking: saved,
    state: BOOKING_STATE.Confirmed,
    placeAlreadyReserved: true,
    linkedBy: 'ShoppingCartItemMovedToOrderItemEvent',
    storeId: Number(storeId),
  };
}

/** AC-CAT-027-01-05: a hold that has run out stops the checkout of that line. */
export async function holdStateAsync({ cartItemId }) {
  const booking = await bookingRepo().getOneAsync((b) => Number(b.cartItemId) === Number(cartItemId)
    && [BOOKING_STATE.Held, BOOKING_STATE.Confirmed].includes(b.status));
  if (!booking) return { ok: true, booking: null };
  const expired = booking.status === BOOKING_STATE.Held
    && new Date(booking.holdExpiresOnUtc) <= new Date();
  if (!expired) return { ok: true, booking, expired: false };
  await bookingRepo().updateAsync({ ...booking, status: BOOKING_STATE.Released, releasedOnUtc: now() });
  return {
    ok: false,
    expired: true,
    messageKey: 'Cat.SlotHoldExpired',
    message: resource('Cat.SlotHoldExpired'),
    chooseAgain: true,
    state: BOOKING_STATE.Released,
  };
}

/** AC-CAT-027-02-02 (IC-CAT-07 Release): the place goes back. */
export async function releaseBookingAsync({
  bookingId = null, orderItemId = null, reason = null,
}) {
  const booking = bookingId
    ? await bookingRepo().getByIdAsync(Number(bookingId))
    : await bookingRepo().getOneAsync((b) => Number(b.orderItemId) === Number(orderItemId));
  if (!booking) return { ok: false, message: 'no such booking' };
  if (booking.status === BOOKING_STATE.Released) {
    return { ok: true, booking, state: BOOKING_STATE.Released, alreadyReleased: true };
  }
  const saved = await withLockAsync(slotLockKey(booking.slotId), async () => bookingRepo().updateAsync({
    ...booking, status: BOOKING_STATE.Released, releasedOnUtc: now(), releaseReason: reason,
  }));
  return {
    ok: true, booking: saved, state: BOOKING_STATE.Released, placeFreed: true,
  };
}

/** The queue a cancelled order's consumer fills, and the task that drains it. */
const releaseQueue = [];
export const enqueueReleaseAsync = async ({ orderId, orderItemIds = [], reason = null }) => {
  releaseQueue.push({
    orderId, orderItemIds, reason, queuedOnUtc: now(),
  });
  return { ok: true, queued: releaseQueue.length };
};
export const releaseQueueState = () => releaseQueue.map((job) => ({ ...job }));

export async function runReleaseTaskAsync() {
  const released = [];
  while (releaseQueue.length > 0) {
    const job = releaseQueue.shift();
    for (const orderItemId of job.orderItemIds) {
      // eslint-disable-next-line no-await-in-loop
      const answer = await releaseBookingAsync({ orderItemId, reason: job.reason });
      if (answer.ok === true) released.push(answer.booking.id);
    }
  }
  return { ok: true, released, byTask: true };
}

/** The nightly recount: the places taken are counted from the bookings themselves. */
export async function recountCapacityAsync({ storeId = 1 }) {
  const slots = await slotRepo().getAllAsync((s) => Number(s.storeId) === Number(storeId));
  const rows = [];
  for (const slot of slots) {
    // eslint-disable-next-line no-await-in-loop
    const taken = await takenOfAsync(slot.id);
    rows.push({
      slotId: slot.id,
      capacity: Number(slot.capacity),
      taken,
      placesLeft: Math.max(0, Number(slot.capacity) - taken),
      overbooked: taken > Number(slot.capacity),
    });
  }
  return {
    ok: true, slots: rows, overbooked: rows.filter((r) => r.overbooked), countedFrom: 'the bookings',
  };
}

/** AC-CAT-027-03-02 (IC-CAT-07 Book): a direct booking, with no cart and no order item. */
export async function bookDirectlyAsync({
  slotId, customerId = null, reference = null, storeId = 1,
}) {
  const slot = await slotRepo().getByIdAsync(Number(slotId));
  if (!slot) return { ok: false, message: 'no such slot' };
  return withLockAsync(slotLockKey(slotId), async () => {
    const taken = await takenOfAsync(slotId);
    if (taken >= Number(slot.capacity)) {
      return {
        ok: false,
        refused: true,
        messageKey: 'Cat.SlotFull',
        message: resource('Cat.SlotFull'),
        placesLeft: 0,
      };
    }
    const booking = await bookingRepo().insertAsync({
      slotId: Number(slotId),
      productId: Number(slot.productId),
      cartItemId: null,
      orderItemId: null,
      customerId: customerId === null ? null : Number(customerId),
      externalReference: reference,
      status: BOOKING_STATE.Confirmed,
      holdExpiresOnUtc: null,
      confirmedOnUtc: now(),
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    return {
      ok: true,
      bookingId: booking.id,
      booking,
      state: BOOKING_STATE.Confirmed,
      cartItemId: null,
      orderItemId: null,
      placesLeft: Number(slot.capacity) - taken - 1,
      lockKey: slotLockKey(slotId),
    };
  });
}

/**
 * AC-CAT-027-04-01 (IC-CAT-07 Move): both slot locks are taken in ascending slot order; a full
 * target refuses the move and nothing changes.
 */
export async function moveBookingAsync({ bookingId, toSlotId }) {
  const booking = await bookingRepo().getByIdAsync(Number(bookingId));
  if (!booking) return { ok: false, message: 'no such booking' };
  if (booking.status !== BOOKING_STATE.Confirmed) {
    return {
      ok: false,
      refused: true,
      error: 'Transition not allowed',
      state: booking.status,
      nothingChanged: true,
    };
  }
  const target = await slotRepo().getByIdAsync(Number(toSlotId));
  if (!target) return { ok: false, message: 'no such slot' };
  const [first, second] = [Number(booking.slotId), Number(toSlotId)].sort((a, b) => a - b);
  return withLockAsync(slotLockKey(first), async () => withLockAsync(slotLockKey(second), async () => {
    const taken = await takenOfAsync(toSlotId);
    if (taken >= Number(target.capacity)) {
      return {
        ok: false,
        refused: true,
        messageKey: 'Cat.SlotFull',
        message: resource('Cat.SlotFull'),
        nothingChanged: true,
        lockOrder: [first, second],
      };
    }
    const from = booking.slotId;
    const saved = await bookingRepo().updateAsync({
      ...booking, slotId: Number(toSlotId), movedOnUtc: now(),
    });
    return {
      ok: true,
      booking: saved,
      fromSlotId: from,
      toSlotId: Number(toSlotId),
      state: BOOKING_STATE.Confirmed,
      oldPlaceFreed: true,
      lockOrder: [first, second],
    };
  }));
}

/**
 * AC-CAT-027-04-02, 04-03 and 04-04 (IC-CAT-07 RecordOutcome): a cancellation frees the place, an
 * attendance or a no-show completes the booking without freeing it, and a booking that is not
 * confirmed refuses both.
 */
export async function recordOutcomeAsync({ bookingId, outcome, recordedBy = null }) {
  const booking = await bookingRepo().getByIdAsync(Number(bookingId));
  if (!booking) return { ok: false, message: 'no such booking' };
  if (!Object.values(OUTCOME).includes(outcome)) {
    return { ok: false, message: `${outcome} is not an outcome` };
  }
  if (booking.status !== BOOKING_STATE.Confirmed) {
    return {
      ok: false,
      refused: true,
      error: 'Transition not allowed',
      state: booking.status,
      nothingChanged: true,
    };
  }
  const releasing = RELEASING_OUTCOMES.includes(outcome);
  const saved = await withLockAsync(slotLockKey(booking.slotId), async () => bookingRepo().updateAsync({
    ...booking,
    status: releasing ? BOOKING_STATE.Released : BOOKING_STATE.Completed,
    outcome,
    outcomeRecordedBy: recordedBy,
    outcomeRecordedOnUtc: now(),
    releasedOnUtc: releasing ? now() : null,
  }));
  return {
    ok: true,
    booking: saved,
    state: saved.status,
    placeFreed: releasing,
    outcome,
    outcomeOwner: 'PRD-SVC-003 (SM-SVC-02)',
  };
}

export const bookingsAsync = ({ slotId = null, productId = null } = {}) => bookingRepo()
  .getAllAsync((b) => (slotId === null || Number(b.slotId) === Number(slotId))
    && (productId === null || Number(b.productId) === Number(productId)));

/** IC-CAT-07: the one way in for every booking and every slot write (BR-CAT-021). */
export function registerBookingService() {
  return registerProvider('IC-CAT-07', {
    area: 'CAT',
    feature: 'PRD-CAT-027',
    name: 'booking service: Hold, Confirm, Book, Move, RecordOutcome, Release, WriteSlots',
    fn: async ({ operation, ...args }) => {
      switch (operation) {
        case 'Hold': return holdSlotAsync(args);
        case 'Confirm': return confirmBookingAsync(args);
        case 'Book': return bookDirectlyAsync(args);
        case 'Move': return moveBookingAsync(args);
        case 'RecordOutcome': return recordOutcomeAsync(args);
        case 'Release': return releaseBookingAsync(args);
        case 'WriteSlots': return writeSlotsAsync({ ...args, source: args.source ?? 'SVC-002' });
        default: return { ok: false, message: `IC-CAT-07 has no operation ${operation}` };
      }
    },
  });
}

/* ============================================== CAT-028 the location ========== */

/**
 * AC-CAT-028-01-01 and 01-02: a point or a shape on a listing. Coordinates outside the world, an
 * unclosed polygon or one that crosses itself are refused with Cat.CoordinatesInvalid.
 */
export async function saveLocationAsync({
  productId, latitude = null, longitude = null, polygon = null, customer = null, actor = null,
  storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Catalog.ProductsCreateEditDelete' };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const refuse = (why) => ({
    ok: false,
    refused: true,
    messageKey: 'Cat.CoordinatesInvalid',
    message: resource('Cat.CoordinatesInvalid'),
    why,
    nothingSaved: true,
  });
  if (latitude !== null || longitude !== null) {
    const lat = Number(latitude);
    const lon = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return refuse('a point carries two numbers');
    if (lat < -90 || lat > 90) return refuse('the latitude is between -90 and 90');
    if (lon < -180 || lon > 180) return refuse('the longitude is between -180 and 180');
  }
  if (polygon !== null) {
    if (!Array.isArray(polygon) || polygon.length < 4) {
      return refuse('a shape carries at least three corners and closes');
    }
    for (const [lat, lon] of polygon) {
      if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return refuse('a corner carries two numbers');
      if (Number(lat) < -90 || Number(lat) > 90 || Number(lon) < -180 || Number(lon) > 180) {
        return refuse('a corner is inside the world');
      }
    }
    const first = polygon[0];
    const last = polygon[polygon.length - 1];
    if (Number(first[0]) !== Number(last[0]) || Number(first[1]) !== Number(last[1])) {
      return refuse('the shape does not close');
    }
    if (polygonCrossesItself(polygon)) return refuse('the shape crosses itself');
  }
  const existing = await locationRepo().getOneAsync((l) => Number(l.productId) === Number(productId));
  const row = {
    productId: Number(productId),
    latitude: latitude === null ? null : Number(latitude),
    longitude: longitude === null ? null : Number(longitude),
    polygon,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await locationRepo().updateAsync({ ...existing, ...row, changedBy: actor ?? customer?.email ?? null })
    : await locationRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, location: saved, closedPolygon: polygon !== null };
}

function polygonCrossesItself(polygon) {
  const edges = [];
  for (let i = 0; i < polygon.length - 1; i += 1) {
    edges.push([polygon[i], polygon[i + 1]]);
  }
  const orientation = (a, b, c) => {
    const value = (Number(b[1]) - Number(a[1])) * (Number(c[0]) - Number(b[0]))
      - (Number(b[0]) - Number(a[0])) * (Number(c[1]) - Number(b[1]));
    if (value === 0) return 0;
    return value > 0 ? 1 : 2;
  };
  const intersects = ([p1, q1], [p2, q2]) => {
    const o1 = orientation(p1, q1, p2);
    const o2 = orientation(p1, q1, q2);
    const o3 = orientation(p2, q2, p1);
    const o4 = orientation(p2, q2, q1);
    return o1 !== o2 && o3 !== o4;
  };
  for (let i = 0; i < edges.length; i += 1) {
    for (let j = i + 2; j < edges.length; j += 1) {
      if (i === 0 && j === edges.length - 1) continue; // the closing edge touches the first
      if (intersects(edges[i], edges[j])) return true;
    }
  }
  return false;
}

/** AC-CAT-028-01-03: what the product page shows, where a map provider is configured. */
export async function locationViewAsync({ productId, storeId = 1 }) {
  const location = await locationRepo().getOneAsync((l) => Number(l.productId) === Number(productId));
  const provider = await getSettingAsync('cat.maps.provider', storeId);
  return {
    ok: true,
    location: location ?? null,
    mapShown: Boolean(location) && provider !== undefined && provider !== null,
    provider: provider ?? null,
    providerStated: provider !== undefined && provider !== null,
    shows: location
      ? (location.polygon ? 'the shape' : 'the point')
      : null,
    note: provider === undefined || provider === null
      ? 'which map provider the shop uses is a client value with no default (cat.maps.provider), so no map is drawn'
      : null,
  };
}

/* ============================================== CAT-031 the product page ====== */

/**
 * AC-CAT-031-01-01 to 03-03: what the product page says about the seller, the delivery, the pickup
 * and the returns policy. Where a counterpart is not installed, the page says so rather than
 * inventing an answer.
 */
export async function deliveryPromiseAsync({
  productId, address = null, customer = null, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const showVendor = await getSettingAsync('vendorsettings.showvendoronproductdetailspage', storeId);
  const estimateOn = await getSettingAsync('shippingsettings.estimateshippingproductpageenabled', storeId);
  const pickupOn = await getSettingAsync('shippingsettings.allowpickupinstore', storeId);
  const vendor = product.vendorId
    ? await repository('Vendor').getByIdAsync(Number(product.vendorId))
    : null;

  // LOG-005 owns the estimated delivery window; where it is not installed the native delivery date
  // of the product is what the page can say
  let window = null;
  for (const provider of providers('IC-LOG-05')) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const answer = await provider.fn({
        productId: Number(productId), address, customer, storeId,
      });
      if (answer?.from && answer?.to) {
        window = {
          from: answer.from, to: answer.to, source: provider.feature,
        };
        break;
      }
    } catch { /* the owner answers or it does not */ }
  }
  const nativeDeliveryDate = product.deliveryDateId
    ? (await repository('DeliveryDate').getByIdAsync(Number(product.deliveryDateId)))?.name ?? null
    : null;

  // the native estimate: the delivery options and their fees for the shopper's location
  let estimate = null;
  if (estimateOn === true && address) {
    const methods = await repository('ShippingMethod').getAllAsync(() => true);
    estimate = methods.map((m) => ({
      name: m.name, fee: m.rate ?? m.fee ?? null,
    }));
  }

  const returnsTopic = await getSettingAsync('ret.returnspolicytopicsystemname', storeId);
  const disputeTopic = await getSettingAsync('ret.disputeprocesstopicsystemname', storeId);
  const topicOf = async (systemName) => {
    if (!systemName) return null;
    const topic = await repository('Topic').getOneAsync((t) => t.systemName === systemName);
    if (!topic || topic.published !== true) return null;
    return { systemName, title: topic.title ?? topic.systemName, url: `/t/${systemName}` };
  };
  const returns = await topicOf(returnsTopic);
  const dispute = await topicOf(disputeTopic);

  return {
    ok: true,
    seller: showVendor === true && vendor
      ? { id: vendor.id, name: vendor.name, link: `/vendor/${vendor.id}` }
      : null,
    sellerShown: showVendor === true && Boolean(vendor),
    price: product.price,
    estimate,
    estimateShown: estimateOn === true,
    deliveryPromise: window
      ? {
        messageKey: 'Cat.DeliveryPromise',
        text: resource('Cat.DeliveryPromise', { 0: `${String(window.from).slice(0, 10)} to ${String(window.to).slice(0, 10)}` }),
        from: window.from,
        to: window.to,
        source: window.source,
      }
      : null,
    nativeDeliveryDate,
    deliveryWindowOwner: window ? window.source : 'PRD-LOG-005',
    deliveryWindowNote: window
      ? null
      : 'no delivery window is offered: PRD-LOG-005 is not installed in this wave, so the native delivery date of the product is shown',
    pickup: pickupOn === true && product.isShipEnabled !== false
      ? { messageKey: 'Cat.PickupAvailable', text: resource('Cat.PickupAvailable') }
      : null,
    returnsSummary: returns,
    disputeSummary: dispute,
    summariesShown: [returns, dispute].filter(Boolean).length,
    notReturnable: product.notReturnable === true
      ? { messageKey: 'Cat.NotReturnable', text: resource('Cat.NotReturnable') }
      : null,
    brokenLinks: 0,
  };
}
