// PRD-SVC-006 Service location at booking (held by PO-REC-v8).
//
// The native Address has no coordinates, so a map pin is stored on the BookingLocation. The cart
// that holds only services skips the native shipping step, so the location is captured in the SVC
// booking step and lives on the booking, not on the order shipping address.

import { repository } from '../../../core/repository.js';
import { resource as localeResource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';
import { eligibleResourcesAsync } from './resources.js';
import { featureEnabledAsync, featureOff } from './pricing.js';

const now = () => new Date().toISOString();
const locationRepo = () => repository('BookingLocation');
const pricingRepo = () => repository('ServicePricing');
const pickupRepo = () => repository('StorePickupPoint');
const addressRepo = () => repository('Address');
const productRepo = () => repository('Product');
const slotRepo = () => repository('BookingSlot');
const cartRepo = () => repository('ShoppingCartItem');

export const HELD_LABEL = 'Prototype default - decision PO-REC-v8 pending';

/** The location types the PRD names. */
export const LOCATION_TYPE = { AtSite: 'AtSite', AtOutlet: 'AtOutlet', Remote: 'Remote' };

/** Which types a service allows: a per-service value, so a row, not a setting key (BR-SVC-101). */
export async function allowedTypesAsync({ productId, storeId = 1 }) {
  const pricing = await pricingRepo().getOneAsync((p) => Number(p.productId) === Number(productId));
  const allowed = pricing?.locationTypes ?? null;
  return allowed === null ? Object.values(LOCATION_TYPE) : allowed;
}

export async function saveAllowedTypesAsync({ productId, locationTypes, storeId = 1 }) {
  const bad = locationTypes.filter((t) => !Object.values(LOCATION_TYPE).includes(t));
  if (bad.length > 0) return { ok: false, message: `${bad.join(', ')} is not a location type` };
  const existing = await pricingRepo().getOneAsync((p) => Number(p.productId) === Number(productId));
  const saved = existing
    ? await pricingRepo().updateAsync({ ...existing, locationTypes })
    : await pricingRepo().insertAsync({
      productId: Number(productId), model: 'Fixed', locationTypes, createdOnUtc: now(), storeId: Number(storeId),
    });
  return { ok: true, pricing: saved, locationTypes };
}

/**
 * AC-SVC-006-01-01: the booking step asks for one allowed type. At site asks for an address, At
 * outlet lists the allowed pickup points, Remote asks for the contact channel.
 */
export async function locationStepAsync({ productId, storeId = 1 }) {
  if (!await featureEnabledAsync('PRD-SVC-006', storeId)) return featureOff('PRD-SVC-006');
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const allowed = await allowedTypesAsync({ productId, storeId });
  const outlets = allowed.includes(LOCATION_TYPE.AtOutlet)
    ? (await pickupRepo().getAllAsync((p) => Number(p.storeId ?? 1) === Number(storeId)))
      .map((p) => ({ storePickupPointId: p.id, name: p.name, address: p.address ?? null }))
    : [];
  return {
    ok: true,
    productId: Number(productId),
    allowedTypes: allowed,
    asksForOne: true,
    fields: {
      [LOCATION_TYPE.AtSite]: ['address', 'latitude', 'longitude'],
      [LOCATION_TYPE.AtOutlet]: ['storePickupPointId'],
      [LOCATION_TYPE.Remote]: ['remoteContact'],
    },
    outlets,
    held: { decision: 'PO-REC-v8', label: HELD_LABEL },
  };
}

/**
 * AC-SVC-006-01-02: a cart of services only has nothing to ship, so the native shipping step is
 * skipped and the location is captured here and stored on the booking.
 */
export async function shippingStepSkippedAsync({
  customerId = null, sessionId = null, storeId = 1,
}) {
  // the same scope CHK-003 uses: a signed-in customer's own lines, or the guest lines of this
  // session. An AND of the two would silently see an empty cart for a signed-in shopper.
  const lines = await cartRepo().getAllAsync((i) => Number(i.storeId ?? 1) === Number(storeId)
    && (customerId !== null
      ? (Number(i.customerId ?? -1) === Number(customerId)
        || (i.sessionId === sessionId && (i.customerId ?? null) === null))
      : i.sessionId === sessionId));
  let requiresShipping = false;
  for (const line of lines) {
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(line.productId));
    if (product?.isShipEnabled === true) requiresShipping = true;
  }
  return {
    ok: true,
    cartLines: lines.length,
    requiresShipping,
    nativeShippingStepSkipped: !requiresShipping,
    locationCapturedBy: requiresShipping ? 'the native shipping step' : 'the SVC booking step',
    storedOn: requiresShipping ? 'Order.ShippingAddressId' : 'BookingLocation',
    native: 'CheckoutController skips shipping when ShoppingCartRequiresShippingAsync is false',
  };
}

/* ======================================================= the coverage check ============= */

/**
 * LOG-004 serviceability for a place, asked through IC-LOG-06 IsServiceable so the answer is
 * computed by exactly the rule the delivery step uses (AC-LOG-004-03-05). With LOG not installed
 * the check is not made and SVC says so rather than assuming either answer.
 */
async function serviceableAsync({
  address = null, district = null, option = 'delivery', productIds = [], storeId = 1,
}) {
  const [log] = providers('IC-LOG-06');
  if (!log?.fn) {
    return { asked: false, serviceable: true, note: 'LOG-004 is not installed, so serviceability is not checked' };
  }
  const answer = await log.fn({
    operation: 'IsServiceable',
    productId: productIds[0] ?? null,
    address: address ?? {},
    district,
    option,
    storeId,
  });
  // LOG answers about a shipment. A service product is not shipped, so LOG says so and has no
  // view on the area: then the resource coverage of SVC-002 is the only test that applies.
  if (answer?.serviceable === false && answer?.reason === 'this item is not shipped') {
    return {
      asked: true,
      serviceable: true,
      notShipped: true,
      option,
      note: 'LOG-004 answers about a shipment and a service is not shipped, so only the resource coverage applies',
      contract: 'IC-LOG-06 IsServiceable',
    };
  }
  return {
    asked: true,
    serviceable: answer?.serviceable !== false,
    option,
    reason: answer?.reason ?? null,
    messageKey: answer?.messageKey ?? null,
    contract: 'IC-LOG-06 IsServiceable',
  };
}

/**
 * AC-SVC-006-03-01: a site or outlet outside the coverage of every available resource, or not
 * serviceable under LOG-004, stops the booking with Svc.LocationNotCovered.
 * AC-SVC-006-02-01: At site stores the pin on the BookingLocation, because the native Address has
 * no coordinates, and shows it to the provider with the address.
 */
export async function confirmLocationAsync({
  bookingId = null, cartItemId = null, productId, type, addressId = null,
  latitude = null, longitude = null, storePickupPointId = null, remoteContact = null,
  areaId = null, address = null, district = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-SVC-006', storeId)) return featureOff('PRD-SVC-006');
  const allowed = await allowedTypesAsync({ productId, storeId });
  if (!allowed.includes(type)) {
    return { ok: false, message: `${type} is not an allowed location type for that service`, allowedTypes: allowed };
  }
  if (type === LOCATION_TYPE.AtSite && addressId === null && latitude === null) {
    return { ok: false, message: 'At site needs an address or a map pin' };
  }
  if (type === LOCATION_TYPE.AtOutlet && storePickupPointId === null) {
    return { ok: false, message: 'At outlet needs a pickup point' };
  }
  if (type === LOCATION_TYPE.Remote && !remoteContact) {
    return { ok: false, message: 'Remote needs the contact channel' };
  }

  // the area to check: the outlet's, else the one given with the site
  let checkArea = areaId;
  if (type === LOCATION_TYPE.AtOutlet) {
    const point = await pickupRepo().getByIdAsync(Number(storePickupPointId));
    checkArea = point?.areaId ?? areaId;
  }
  // the address to check: the one given for a site, else the outlet's own
  let checkAddress = address;
  if (type === LOCATION_TYPE.AtOutlet && checkAddress === null) {
    const point = await pickupRepo().getByIdAsync(Number(storePickupPointId));
    checkAddress = point?.address ?? null;
  }
  if (checkAddress === null && addressId !== null) {
    const stored = await addressRepo().getByIdAsync(Number(addressId));
    checkAddress = stored ?? null;
  }
  const serviceable = type === LOCATION_TYPE.Remote
    ? { asked: false, serviceable: true, note: 'a remote service needs no serviceable address' }
    : await serviceableAsync({
      address: checkAddress,
      district,
      option: type === LOCATION_TYPE.AtOutlet ? 'pickup' : 'delivery',
      productIds: [Number(productId)],
      storeId,
    });
  const resourcesAnswer = await eligibleResourcesAsync({
    productId, areaId: checkArea, storeId,
  });
  const covered = serviceable.serviceable === true && resourcesAnswer.resources.length > 0;
  if (!covered) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Svc.LocationNotCovered',
      message: localeResource('Svc.LocationNotCovered'),
      bookingCannotContinue: true,
      serviceable,
      eligibleResources: resourcesAnswer.resources.length,
      consideredResources: resourcesAnswer.considered,
      rule: 'BR-SVC-011',
      held: { decision: 'PO-REC-v8', label: HELD_LABEL },
    };
  }

  const existing = bookingId === null
    ? null
    : await locationRepo().getOneAsync((l) => Number(l.bookingId) === Number(bookingId));
  const row = {
    bookingId: bookingId === null ? null : Number(bookingId),
    cartItemId: cartItemId === null ? null : Number(cartItemId),
    type,
    addressId: addressId === null ? null : Number(addressId),
    // the native Address has no coordinates, so the pin lives here
    latitude: latitude === null ? null : Number(latitude),
    longitude: longitude === null ? null : Number(longitude),
    storePickupPointId: storePickupPointId === null ? null : Number(storePickupPointId),
    remoteContact: remoteContact ?? null,
    areaId: checkArea === null ? null : Number(checkArea),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await locationRepo().updateAsync({ ...existing, ...row })
    : await locationRepo().insertAsync({ ...row, createdOnUtc: now() });
  return {
    ok: true,
    location: saved,
    covered: true,
    coordinatesStoredOn: 'BookingLocation',
    whyNotOnAddress: 'the native Address has no coordinates',
    serviceable,
    eligibleResources: resourcesAnswer.resources,
    held: { decision: 'PO-REC-v8', label: HELD_LABEL },
  };
}

/** AC-SVC-006-02-01: what the provider sees - the address and the pin together. */
export async function providerViewAsync({ bookingId }) {
  const location = await locationRepo().getOneAsync((l) => Number(l.bookingId) === Number(bookingId));
  if (!location) return { ok: false, message: 'no location on that booking' };
  const address = location.addressId ? await addressRepo().getByIdAsync(Number(location.addressId)) : null;
  const outlet = location.storePickupPointId
    ? await pickupRepo().getByIdAsync(Number(location.storePickupPointId)) : null;
  return {
    ok: true,
    type: location.type,
    address: address
      ? [address.address1, address.city, address.zipPostalCode].filter(Boolean).join(', ')
      : null,
    pin: location.latitude === null ? null : { latitude: location.latitude, longitude: location.longitude },
    outlet: outlet?.name ?? null,
    remoteContact: location.remoteContact,
  };
}

/**
 * AC-SVC-006-03-02: once the location is covered, only the slots of resources covering it are
 * offered (IC-SVC-01).
 */
export async function slotsForLocationAsync({
  productId, areaId = null, from = null, to = null, storeId = 1,
}) {
  const answer = await eligibleResourcesAsync({
    productId, areaId, start: from, end: to, storeId,
  });
  const ids = answer.resources.map((r) => Number(r.resourceId));
  const slots = await slotRepo().getAllAsync((s) => Number(s.productId) === Number(productId)
    && (from === null || new Date(s.start) >= new Date(from))
    && (to === null || new Date(s.end) <= new Date(to)));
  const offered = slots.filter((s) => s.resourceId !== null && ids.includes(Number(s.resourceId)));
  return {
    ok: true,
    contract: 'IC-SVC-01',
    eligibleResources: ids,
    slots: offered,
    slotsHidden: slots.length - offered.length,
    rule: 'BR-SVC-010',
  };
}

export const locationsAsync = ({ bookingId = null } = {}) => locationRepo()
  .getAllAsync((l) => (bookingId === null || Number(l.bookingId) === Number(bookingId)));
