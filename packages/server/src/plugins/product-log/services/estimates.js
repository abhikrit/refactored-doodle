// The IC-CHK-03 estimate adapter, LOG-015 address coordinates and the outlets of one line.
//
// IC-CHK-03: "Supplied by LOG-005 (BR-LOG-030); displayed by CHK-014 with message Log.EdtRange."
// CHK calculates no date of its own (AC-CHK-014-01-01). The engine is edt.js (PRD-LOG-005).
//
// BR-LOG-140: coordinates are LOG-015's AddressGeo row, keyed by AddressId with source "pin";
// CHK-007 passes them here and stores none of its own (AC-CHK-007-01-02).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { resource } from '../../../core/messages.js';

const isoDate = (d) => new Date(d).toISOString().slice(0, 10);

/**
 * The IC-CHK-03 adapter over the PRD-LOG-005 engine (BR-LOG-030). The engine itself lives in
 * edt.js, where the delivery standards, the ORD-011 service level and the working-day calendar
 * are read; this function keeps CHK-014's own contract, in which "no date" is simply no date
 * (AC-CHK-014-01-03), while the engine's own answer carries Log.EdtUnavailable (AC-LOG-005-01-04).
 */
export async function estimateAsync({
  shippingMethod = null, pickupPoint = null, address = null, cart = null, storeId = 1,
  placedAt = null,
}) {
  const { edtAsync } = await import('./edt.js');
  const answer = await edtAsync({
    shippingMethod,
    shippingMethodId: shippingMethod?.id ?? null,
    pickupPoint,
    address: address ?? {},
    placedAt,
    storeId,
  });
  if (pickupPoint) {
    if (answer.unavailable === true) return null;
    return {
      kind: 'pickup',
      pickupPointId: pickupPoint.id,
      earliest: answer.earliest,
      latest: answer.latest,
      collectFrom: answer.collectFrom,
      source: 'PRD-LOG-005',
      messageKey: null,
    };
  }
  if (!shippingMethod) return null;
  if (answer.unavailable === true) return null;
  return {
    kind: 'delivery',
    shippingMethod: shippingMethod.name,
    earliest: answer.earliest,
    latest: answer.latest,
    source: 'PRD-LOG-005',
    messageKey: answer.messageKey,
    message: answer.message,
    area: address?.city ?? null,
    lines: cart?.items?.length ?? null,
    dispatchDay: answer.dispatchDay ?? null,
    basis: answer.basis ?? null,
  };
}

/* ======================================================= LOG-015 AddressGeo ============ */

/** BR-LOG-140: the pin of one address. CHK-007 calls this; the row belongs to LOG-015. */
export async function saveAddressPinAsync({
  addressId, latitude, longitude, source = 'pin', validationResult = null,
}) {
  if (addressId == null) throw new Error('AddressGeo needs an AddressId');
  const existing = await repository('AddressGeo').getOneAsync((g) => Number(g.addressId) === Number(addressId));
  const row = {
    addressId: Number(addressId),
    latitude: Number(latitude),
    longitude: Number(longitude),
    source,
    validationResult,
  };
  const saved = existing
    ? await repository('AddressGeo').updateAsync({ ...existing, ...row })
    : await repository('AddressGeo').insertAsync(row);
  return { ...saved, feature: 'PRD-LOG-015', rule: 'BR-LOG-140' };
}

export async function addressGeoAsync(addressId) {
  const row = await repository('AddressGeo').getOneAsync((g) => Number(g.addressId) === Number(addressId));
  if (!row) return null;
  return {
    ...row,
    mapUrl: `https://maps.google.com/?q=${row.latitude},${row.longitude}`,
  };
}

/* ================================================= LOG-003 outlets for a line ========== */

/**
 * AC-CHK-005-01-04: the outlets that serve one item and are open on the expected collection
 * date. Which outlet serves which item, and when an outlet is closed, are LOG-003 outlet
 * extensions; no client source states values for them, so an outlet serves everything and is
 * open unless its row says otherwise.
 */
export async function outletsForLineAsync({ product = null, date = null, storeId = 1 }) {
  const outlets = await repository('StorePickupPoint').getAllAsync();
  const when = date ?? isoDate(new Date());
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(when).getUTCDay()];
  const offered = [];
  const notOffered = [];
  for (const outlet of outlets) {
    if (outlet.storeId != null && Number(outlet.storeId) !== Number(storeId)) continue;
    const excludedProduct = (outlet.excludedProductIds ?? []).map(Number).includes(Number(product?.id));
    const excludedCategory = (outlet.excludedCategoryIds ?? []).some((c) => (product?.categoryIds ?? []).map(Number).includes(Number(c)));
    const closedOnDate = (outlet.closedDates ?? []).includes(when);
    const closedOnDay = (outlet.closedDays ?? []).includes(weekday);
    if (excludedProduct || excludedCategory) {
      notOffered.push({ ...outlet, reason: 'this outlet does not handle that item' });
      continue;
    }
    if (closedOnDate || closedOnDay) {
      notOffered.push({ ...outlet, reason: `this outlet is closed on ${when}` });
      continue;
    }
    offered.push(outlet);
  }
  return { date: when, offered, notOffered };
}
