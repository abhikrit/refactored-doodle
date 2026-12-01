// PRD-LOG-015 Address validation and geocoding, and PRD-LOG-020 the S10 identifiers.
//
// BR-LOG-140: the coordinates of an address live in a plugin table keyed by AddressId, because
// the native Address has no latitude or longitude; the source says where they came from (pin,
// provider, manual). CHK-007 passes a pin here and keeps none of its own.
// BR-LOG-050: an S10 identifier follows the UPU format (service indicator, serial, check digit,
// ISO country code); serials are taken in order from the configured range under ILocker key
// 'log-s10-{series}', stored with a unique index and never reused. Numbers entered or received
// are validated for format and check digit.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { withLockAsync, lockKey } from '../../../core/locker.js';
import { SHIPPING_PERMISSION } from './coverage.js';

const geoRepo = () => repository('AddressGeo');
const seriesRepo = () => repository('S10Series');
const referenceRepo = () => repository('ShipmentReference');
const now = () => new Date().toISOString();

export const GEO_SOURCES = ['pin', 'provider', 'manual'];
export const REFERENCE_TYPES = ['S10', 'carrier waybill', 'partner', 'bill of lading'];

/* ============================================ LOG-015 the validation ========== */

/**
 * AC-LOG-015-01-01 and 01-02: the provider's answer, or the address saved unvalidated and
 * flagged for operations when no provider is configured or it does not answer.
 */
export async function validateAddressAsync({
  addressId = null, address = {}, storeId = 1,
}) {
  // the shop names the provider it uses, as it does for every other provider seam; with exactly
  // one installed that one answers
  const selected = await getSettingAsync('log.addressvalidationprovider', storeId);
  const installed = providers('IC-LOG-03');
  const provider = selected
    ? installed.find((p) => (p.systemName ?? p.name) === selected) ?? null
    : (installed.length === 1 ? installed[0] : null);
  if (!provider && installed.length > 1) {
    const flagged = addressId === null ? null : await flagNotValidatedAsync({ addressId, storeId });
    return {
      ok: true,
      validated: false,
      result: 'not validated',
      reason: 'more than one validation provider is installed and none is selected',
      setting: 'log.addressvalidationprovider',
      blocksTheOrder: false,
      flaggedForOperations: flagged !== null,
      installed: installed.map((p) => p.systemName ?? p.name),
    };
  }
  if (!provider) {
    const flagged = addressId === null ? null : await flagNotValidatedAsync({ addressId, storeId });
    return {
      ok: true,
      validated: false,
      result: 'not validated',
      reason: 'no validation and geocoding provider is configured',
      blocksTheOrder: false,
      flaggedForOperations: flagged !== null,
      contract: 'IC-LOG-03',
    };
  }
  let answer = null;
  try {
    answer = await provider.fn({ operation: 'Validate', address, storeId });
  } catch (err) {
    const flagged = addressId === null ? null : await flagNotValidatedAsync({ addressId, storeId });
    return {
      ok: true,
      validated: false,
      result: 'not validated',
      reason: `the provider did not answer (${err.message})`,
      blocksTheOrder: false,
      flaggedForOperations: flagged !== null,
      provider: provider.systemName ?? provider.name,
    };
  }
  const result = answer?.result ?? 'not found';
  const out = {
    ok: true,
    validated: true,
    result,
    suggestion: answer?.suggestion ?? null,
    mayAcceptSuggestion: Boolean(answer?.suggestion),
    mayKeepTheEntry: true,
    provider: provider.systemName ?? provider.name,
    coordinates: answer?.latitude && answer?.longitude
      ? { latitude: answer.latitude, longitude: answer.longitude }
      : null,
    digitalPostcode: answer?.digitalPostcode ?? null,
  };
  if (addressId !== null && out.coordinates) {
    await saveCoordinatesAsync({
      addressId,
      latitude: out.coordinates.latitude,
      longitude: out.coordinates.longitude,
      source: 'provider',
      validationResult: result,
      digitalPostcode: out.digitalPostcode,
      storeId,
    });
  }
  return out;
}

async function flagNotValidatedAsync({ addressId, storeId = 1 }) {
  const existing = await geoRepo().getOneAsync((g) => Number(g.addressId) === Number(addressId));
  const row = {
    addressId: Number(addressId),
    validationResult: 'not validated',
    storeId: Number(storeId),
  };
  return existing
    ? geoRepo().updateAsync({ ...existing, ...row })
    : geoRepo().insertAsync({
      ...row, latitude: null, longitude: null, source: null, createdOnUtc: now(),
    });
}

/** AC-LOG-015-02-01 and AC-LOG-015-03-01: the coordinates and the digital postcode of one address. */
export async function saveCoordinatesAsync({
  addressId, latitude = null, longitude = null, source = 'manual', validationResult = null,
  digitalPostcode = null, storeId = 1,
}) {
  if (addressId === null || addressId === undefined) {
    return { ok: false, message: 'the coordinates are kept by AddressId' };
  }
  if (source !== null && !GEO_SOURCES.includes(source)) {
    return { ok: false, message: `the source is ${GEO_SOURCES.join(', ')}` };
  }
  const existing = await geoRepo().getOneAsync((g) => Number(g.addressId) === Number(addressId));
  const row = {
    addressId: Number(addressId),
    latitude: latitude === null ? (existing?.latitude ?? null) : Number(latitude),
    longitude: longitude === null ? (existing?.longitude ?? null) : Number(longitude),
    source,
    validationResult: validationResult ?? existing?.validationResult ?? null,
    digitalPostcode: digitalPostcode ?? existing?.digitalPostcode ?? null,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await geoRepo().updateAsync({ ...existing, ...row })
    : await geoRepo().insertAsync({ ...row, createdOnUtc: now() });
  return {
    ok: true,
    geo: saved,
    nativeAddressUnchanged: true,
    keptBy: 'AddressId',
    rule: 'BR-LOG-140',
  };
}

export const coordinatesAsync = (addressId) => geoRepo()
  .getOneAsync((g) => Number(g.addressId) === Number(addressId));

/**
 * AC-LOG-015-02-02: at placement the coordinates follow the cloned order address; where there
 * are none a geocoding job is enqueued for it.
 */
export async function copyCoordinatesToOrderAsync({ orderId, addressId = null, storeId = 1 }) {
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const geo = addressId === null ? null : await coordinatesAsync(addressId);
  if (geo?.latitude && geo?.longitude) {
    await repository('Order').updateAsync({
      ...order,
      shippingAddress: {
        ...(order.shippingAddress ?? {}),
        latitude: geo.latitude,
        longitude: geo.longitude,
        digitalPostcode: geo.digitalPostcode ?? null,
      },
    });
    return {
      ok: true, copied: true, latitude: geo.latitude, longitude: geo.longitude, jobEnqueued: false,
    };
  }
  const job = await repository('GeocodingJob').insertAsync({
    orderId: Number(orderId),
    addressId: addressId === null ? null : Number(addressId),
    status: 'Queued',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return { ok: true, copied: false, jobEnqueued: true, job };
}

export const geocodingJobsAsync = ({ storeId = 1, status = null } = {}) => repository('GeocodingJob')
  .getAllAsync((j) => Number(j.storeId ?? storeId) === Number(storeId)
    && (status === null || j.status === status));

/* ============================================ LOG-020 the S10 identifiers ===== */

/** The UPU S10 check digit: weights 8,6,4,2,3,5,9,7 over the eight serial digits. */
export function s10CheckDigit(serialDigits) {
  const weights = [8, 6, 4, 2, 3, 5, 9, 7];
  const digits = String(serialDigits).padStart(8, '0').slice(-8).split('').map(Number);
  const sum = digits.reduce((total, digit, index) => total + digit * weights[index], 0);
  let check = 11 - (sum % 11);
  if (check === 10) check = 0;
  if (check === 11) check = 5;
  return check;
}

/** AC-LOG-020-02-01: the format and the check digit of an S10 identifier. */
export function isValidS10(value) {
  const text = String(value ?? '').toUpperCase().replace(/\s+/g, '');
  if (!/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(text)) {
    return { valid: false, reason: 'an S10 identifier is two letters, nine digits and two letters' };
  }
  const serial = text.slice(2, 10);
  const check = Number(text.slice(10, 11));
  const expected = s10CheckDigit(serial);
  return {
    valid: check === expected,
    reason: check === expected ? null : 'the check digit does not match the serial',
    expected,
    serial,
    serviceIndicator: text.slice(0, 2),
    countryCode: text.slice(11, 13),
  };
}

export async function saveS10SeriesAsync({
  serviceIndicator, countryCode, rangeFrom, rangeTo, customer = null, storeId = 1,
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
  if (!/^[A-Z]{2}$/.test(String(serviceIndicator ?? '').toUpperCase())
    || !/^[A-Z]{2}$/.test(String(countryCode ?? '').toUpperCase())) {
    return {
      ok: false,
      message: 'the service indicator and the country code are two letters each',
      nothingChanged: true,
    };
  }
  // BR-LOG-050: serials are taken in order from the configured range, so a range has to be able
  // to give one: whole numbers, and an end that is not before the start
  const from = Number(rangeFrom);
  const to = Number(rangeTo);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < 0) {
    return {
      ok: false,
      message: 'the serial range is two whole numbers',
      nothingChanged: true,
      rule: 'BR-LOG-050',
    };
  }
  if (to < from) {
    return {
      ok: false,
      message: 'the last serial of the range cannot come before the first',
      rangeFrom: from,
      rangeTo: to,
      nothingChanged: true,
      rule: 'BR-LOG-050',
    };
  }
  const existing = await seriesRepo()
    .getOneAsync((s) => s.serviceIndicator === String(serviceIndicator).toUpperCase()
      && s.countryCode === String(countryCode).toUpperCase());
  const row = {
    serviceIndicator: String(serviceIndicator).toUpperCase(),
    countryCode: String(countryCode).toUpperCase(),
    rangeFrom: from,
    rangeTo: to,
    nextSerial: existing?.nextSerial ?? from,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await seriesRepo().updateAsync({ ...existing, ...row })
    : await seriesRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, series: saved, key: lockKey.s10Series(saved.id) };
}

export const s10SeriesAsync = ({ storeId = 1 } = {}) => seriesRepo()
  .getAllAsync((s) => Number(s.storeId ?? storeId) === Number(storeId));

/**
 * AC-LOG-020-01-01 and 01-02: the next identifier of a series, taken under the series lock and
 * never reused; an exhausted series issues nothing and alerts operations.
 */
export async function nextS10Async({
  seriesId = null, shipmentId = null, actor = null, storeId = 1,
}) {
  const all = await s10SeriesAsync({ storeId });
  const series = seriesId === null ? all[0] ?? null : all.find((s) => Number(s.id) === Number(seriesId));
  if (!series) {
    return {
      ok: false,
      message: 'no S10 series is configured in the Postal pack',
      operationsAlerted: true,
      eventCode: 'Log.StaffAlert',
    };
  }
  return withLockAsync(lockKey.s10Series(series.id), async () => {
    const fresh = await seriesRepo().getByIdAsync(Number(series.id));
    if (Number(fresh.nextSerial) > Number(fresh.rangeTo)) {
      await auditAsync({
        event: 'AUD-LOG-010',
        area: 'LOG',
        feature: 'PRD-LOG-020',
        entity: 'S10Series',
        entityId: fresh.id,
        actor: actor ?? 'system',
        storeId,
        outcome: 'rejected',
        after: { reason: 'the series is exhausted', rangeTo: fresh.rangeTo },
      });
      return {
        ok: false,
        exhausted: true,
        message: 'this S10 series is exhausted: configure a new range',
        operationsAlerted: true,
        eventCode: 'Log.StaffAlert',
        sentThrough: 'PRD-TRK-005 (BR-LOG-180)',
      };
    }
    const serial = Number(fresh.nextSerial);
    const check = s10CheckDigit(serial);
    const value = `${fresh.serviceIndicator}${String(serial).padStart(8, '0')}${check}${fresh.countryCode}`;
    await seriesRepo().updateAsync({ ...fresh, nextSerial: serial + 1 });
    let reference = null;
    if (shipmentId !== null) {
      reference = await saveReferenceAsync({
        shipmentId, type: 'S10', value, actor, storeId,
      });
      if (reference.ok !== true) return reference;
    }
    await auditAsync({
      event: 'AUD-LOG-010',
      area: 'LOG',
      feature: 'PRD-LOG-020',
      entity: 'ShipmentReference',
      entityId: reference?.reference?.id ?? fresh.id,
      actor: actor ?? 'system',
      storeId,
      after: { series: `${fresh.serviceIndicator}${fresh.countryCode}`, serial, value },
    });
    return {
      ok: true,
      value,
      serial,
      checkDigit: check,
      series: `${fresh.serviceIndicator}${fresh.countryCode}`,
      reference: reference?.reference ?? null,
      lockKey: lockKey.s10Series(fresh.id),
      neverReused: true,
      rule: 'BR-LOG-050',
    };
  });
}

/** AC-LOG-020-03-01: the references of a shipment, unique per type. */
export async function saveReferenceAsync({
  shipmentId, type, value, actor = null, storeId = 1,
}) {
  if (!REFERENCE_TYPES.includes(type)) {
    return {
      ok: false, message: `${type} is not a reference type`, types: REFERENCE_TYPES, nothingChanged: true,
    };
  }
  const clash = await referenceRepo().getOneAsync((r) => r.type === type && r.value === value
    && Number(r.shipmentId) !== Number(shipmentId));
  if (clash) {
    return {
      ok: false,
      message: `another shipment already carries that ${type} reference`,
      nothingChanged: true,
      unique: 'per type',
    };
  }
  const existing = await referenceRepo().getOneAsync((r) => Number(r.shipmentId) === Number(shipmentId)
    && r.type === type);
  const row = {
    shipmentId: Number(shipmentId), type, value, storeId: Number(storeId),
  };
  const saved = existing
    ? await referenceRepo().updateAsync({ ...existing, ...row })
    : await referenceRepo().insertAsync({ ...row, createdOnUtc: now() });
  // the primary reference stays on the native shipment
  if (type === 'S10' || type === 'carrier waybill') {
    const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
    if (shipment && !shipment.trackingNumber) {
      await repository('Shipment').updateAsync({ ...shipment, trackingNumber: value });
    }
  }
  return { ok: true, reference: saved, actor };
}

export const referencesAsync = (shipmentId) => referenceRepo()
  .getAllAsync((r) => Number(r.shipmentId) === Number(shipmentId));

/** AC-LOG-020-03-01: find a shipment, its items and their order lines by any reference. */
export async function findByReferenceAsync({ value }) {
  const reference = await referenceRepo().getOneAsync((r) => r.value === value);
  const shipment = reference
    ? await repository('Shipment').getByIdAsync(Number(reference.shipmentId))
    : await repository('Shipment').getOneAsync((s) => s.trackingNumber === value);
  if (!shipment) return { ok: false, message: 'no shipment carries that reference' };
  const lines = [];
  for (const line of shipment.items ?? []) {
    // eslint-disable-next-line no-await-in-loop
    const item = await repository('OrderItem').getByIdAsync(Number(line.orderItemId));
    if (item) {
      lines.push({
        orderItemId: item.id,
        productName: item.productName,
        sku: item.sku,
        quantity: line.quantity ?? item.quantity,
        orderId: item.orderId,
      });
    }
  }
  return {
    ok: true,
    shipment: {
      id: shipment.id, trackingNumber: shipment.trackingNumber, orderNumber: shipment.orderNumber,
    },
    referenceType: reference?.type ?? 'tracking number',
    items: lines,
    orderLines: lines.length,
  };
}

/** AC-LOG-020-02-01 and BR-LOG-160: the filter on the native tracking-number fields. */
export function registerS10Filter() {
  return registerProvider('BR-LOG-160 action filter', {
    area: 'LOG',
    feature: 'PRD-LOG-020',
    name: 'the action filter on the native tracking-number fields',
    kind: 'action-filter',
    fn: async ({
      action, trackingNumber = null, international = false, shipmentId = null,
    }) => {
      if (!['SetTrackingNumber', 'AddShipment'].includes(action)) return { allowed: true };
      if (!trackingNumber) return { allowed: true };
      let isInternational = international === true;
      if (!isInternational && shipmentId !== null) {
        const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
        isInternational = shipment?.international === true;
      }
      if (!isInternational) return { allowed: true };
      const checked = isValidS10(trackingNumber);
      if (checked.valid) return { allowed: true, s10: checked };
      return {
        allowed: false,
        messageKey: 'Log.S10Invalid',
        message: resource('Log.S10Invalid'),
        reason: checked.reason,
        rule: 'BR-LOG-160',
      };
    },
  });
}
