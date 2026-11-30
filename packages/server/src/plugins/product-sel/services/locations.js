// PRD-SEL-018 seller locations and fulfilment opt-in.
//
// BR-SEL-024: a fulfilment service is offered for opt-in only where the client has marked it
// available for the seller's location area.
//
// The location is a native Address plus the seller's own type and preference. LOG-011 (seller
// pickups) and LOG-022 (drop-off at an outlet) read the preference, and LOG-008 reads the opt-in
// (BR-LOG-060); those features are not built in this wave, so this module keeps the read models
// they will ask for and says so where a screen would otherwise look complete.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { applicationForVendorAsync, APPLICATION_STATE } from './applications.js';

const now = () => new Date().toISOString();
const locationRepo = () => repository('SellerLocation');
const optInRepo = () => repository('FulfilmentOptIn');
const serviceRepo = () => repository('FulfilmentServiceArea');

export const LOCATION_TYPE = {
  Business: 'business', PickupPoint: 'pickup point', DropOff: 'drop-off',
};

export const PREFERENCE = { Pickup: 'pickup', DropOff: 'drop-off', Neither: 'neither' };

export const locationsAsync = ({ vendorId, activeOnly = false } = {}) => locationRepo()
  .getAllAsync((l) => Number(l.vendorId) === Number(vendorId)
    && (activeOnly !== true || l.isActive === true));

/**
 * AC-SEL-018-01-01: an approved seller adds a location with an address, a type and a pickup or
 * drop-off preference. It is saved for that seller only.
 */
export async function addLocationAsync({
  vendorId, address = {}, type = LOCATION_TYPE.Business, preference = PREFERENCE.Neither,
  name = null, actor = 'seller', storeId = 1,
}) {
  const application = await applicationForVendorAsync(vendorId);
  if (application?.status !== APPLICATION_STATE.Approved) {
    return { ok: false, message: 'locations are added once the seller is selling' };
  }
  if (!Object.values(LOCATION_TYPE).includes(type)) {
    return { ok: false, message: `${type} is not a location type`, types: Object.values(LOCATION_TYPE) };
  }
  if (!Object.values(PREFERENCE).includes(preference)) {
    return { ok: false, message: `${preference} is not a pickup or drop-off preference`, preferences: Object.values(PREFERENCE) };
  }
  if (!address.city || !address.country) {
    return { ok: false, message: 'a location carries at least a city and a country' };
  }
  const saved = await repository('Address').insertAsync({
    customerId: null,
    firstName: null,
    lastName: null,
    addressLine1: address.addressLine1 ?? null,
    addressLine2: address.addressLine2 ?? null,
    city: address.city,
    stateProvince: address.stateProvince ?? null,
    zip: address.zip ?? null,
    country: address.country,
    phone: address.phone ?? null,
    customAttributes: {},
  });
  const location = await locationRepo().insertAsync({
    vendorId: Number(vendorId),
    addressId: saved.id,
    name: name ?? address.city,
    type,
    preference,
    isActive: true,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-018',
    entity: 'SellerLocation',
    entityId: location.id,
    actor,
    storeId,
    after: {
      vendorId: Number(vendorId), type, preference, city: address.city,
    },
  });
  return {
    ok: true,
    location: { ...location, address: saved },
    sellerOnly: true,
    readBy: {
      pickup: 'PRD-LOG-011 (seller pickups) - not built in this wave',
      dropOff: 'PRD-LOG-022 (drop-off at an outlet) - not built in this wave',
    },
    isPickupOriginFor: preference === PREFERENCE.Pickup ? 'PRD-LOG-011' : null,
  };
}

/**
 * AC-SEL-018-01-02: a location used by open shipments cannot be deactivated until they are
 * closed; the message is Sel.LocationInUse.
 */
export async function deactivateLocationAsync({
  locationId, actor = 'seller', storeId = 1,
}) {
  const location = await locationRepo().getByIdAsync(Number(locationId));
  if (!location) return { ok: false, message: 'no such location' };
  if (location.isActive !== true) return { ok: false, message: 'that location is already off' };
  const openShipments = await repository('Shipment').getAllAsync(
    (s) => Number(s.sellerLocationId) === Number(locationId)
      && s.deliveredDateUtc === null
      && s.status !== 'Delivered'
      && s.status !== 'Cancelled',
  );
  if (openShipments.length > 0) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Sel.LocationInUse',
      message: resource('Sel.LocationInUse'),
      openShipments: openShipments.length,
      shipmentIds: openShipments.map((s) => s.id),
    };
  }
  const saved = await locationRepo().updateAsync({
    ...location, isActive: false, deactivatedOnUtc: now(), deactivatedBy: actor,
  });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-018',
    entity: 'SellerLocation',
    entityId: saved.id,
    actor,
    storeId,
    before: { isActive: true },
    after: { isActive: false },
  });
  return { ok: true, location: saved };
}

/* ============================================== the client's fulfilment services ===== */

/**
 * The client marks a service available for an area (BR-SEL-024). The areas are the names the
 * client uses in its addresses - city, region or country - and nothing is offered outside them.
 */
export async function saveFulfilmentServiceAsync({
  id = null, serviceCode, name, areas = [], actor = 'administrator', storeId = 1,
}) {
  if (!serviceCode || !name) return { ok: false, message: 'a service carries a code and a name' };
  const existing = id ? await serviceRepo().getByIdAsync(Number(id)) : null;
  const saved = existing
    ? await serviceRepo().updateAsync({
      ...existing, serviceCode, name, areas, storeId: Number(storeId),
    })
    : await serviceRepo().insertAsync({
      serviceCode, name, areas, storeId: Number(storeId), createdOnUtc: now(),
    });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-018',
    entity: 'FulfilmentServiceArea',
    entityId: saved.id,
    actor,
    storeId,
    before: existing ? { serviceCode: existing.serviceCode, areas: existing.areas } : null,
    after: { serviceCode: saved.serviceCode, areas: saved.areas },
  });
  return { ok: true, service: saved, rule: 'BR-SEL-024' };
}

const areasOfAsync = async (vendorId) => {
  const locations = await locationsAsync({ vendorId, activeOnly: true });
  const areas = [];
  for (const location of locations) {
    // eslint-disable-next-line no-await-in-loop
    const address = await repository('Address').getByIdAsync(Number(location.addressId));
    if (!address) continue;
    for (const value of [address.city, address.stateProvince, address.country]) {
      if (value) areas.push(String(value).trim().toLowerCase());
    }
  }
  return [...new Set(areas)];
};

/** The services on offer to this seller: those the client marked available for its areas. */
export async function availableServicesAsync({ vendorId, storeId = 1 }) {
  const areas = await areasOfAsync(vendorId);
  const services = await serviceRepo().getAllAsync((s) => Number(s.storeId) === Number(storeId));
  const offered = services.filter((s) => (s.areas ?? [])
    .some((area) => areas.includes(String(area).trim().toLowerCase())));
  return {
    ok: true,
    areas,
    services: offered,
    rule: 'BR-SEL-024',
  };
}

/**
 * AC-SEL-018-02-01 and 02-02: the seller opts in where a service is offered; where none is, the
 * page offers nothing and says so with Sel.FulfilmentNotAvailable.
 */
export async function optInAsync({
  vendorId, serviceCode, actor = 'seller', storeId = 1,
}) {
  const offered = await availableServicesAsync({ vendorId, storeId });
  const service = offered.services.find((s) => s.serviceCode === serviceCode) ?? null;
  if (!service) {
    return {
      ok: false,
      messageKey: 'Sel.FulfilmentNotAvailable',
      message: resource('Sel.FulfilmentNotAvailable'),
      areas: offered.areas,
      rule: 'BR-SEL-024',
    };
  }
  const existing = await optInRepo().getOneAsync((o) => Number(o.vendorId) === Number(vendorId)
    && o.serviceCode === serviceCode && o.status === 'Active');
  if (existing) return { ok: true, optIn: existing, alreadyOptedIn: true };
  const saved = await optInRepo().insertAsync({
    vendorId: Number(vendorId),
    serviceCode,
    serviceName: service.name,
    optedInOnUtc: now(),
    optedInBy: actor,
    status: 'Active',
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-018',
    entity: 'FulfilmentOptIn',
    entityId: saved.id,
    actor,
    storeId,
    after: { vendorId: Number(vendorId), serviceCode, optedInOnUtc: saved.optedInOnUtc },
  });
  return {
    ok: true,
    optIn: saved,
    service,
    clientFulfilled: true,
    readBy: 'PRD-LOG-008 (BR-LOG-060) - not built in this wave',
  };
}

export async function optOutAsync({ vendorId, serviceCode, actor = 'seller' }) {
  const existing = await optInRepo().getOneAsync((o) => Number(o.vendorId) === Number(vendorId)
    && o.serviceCode === serviceCode && o.status === 'Active');
  if (!existing) return { ok: false, message: 'this seller has not opted in to that service' };
  const saved = await optInRepo().updateAsync({
    ...existing, status: 'Ended', endedOnUtc: now(), endedBy: actor,
  });
  return { ok: true, optIn: saved };
}

/**
 * What LOG-008 asks: whether a seller's order lines are client-fulfilled. The product may
 * override it (BR-LOG-060), so the answer names the product's own value where it has one.
 */
export async function clientFulfilledAsync({ vendorId, product = null, storeId = 1 }) {
  const optIns = await optInRepo().getAllAsync((o) => Number(o.vendorId) === Number(vendorId)
    && o.status === 'Active' && Number(o.storeId) === Number(storeId));
  const productOverride = product?.clientFulfilled ?? null;
  return {
    ok: true,
    vendorId: Number(vendorId),
    optedIn: optIns.length > 0,
    services: optIns.map((o) => o.serviceCode),
    clientFulfilled: productOverride === null ? optIns.length > 0 : productOverride === true,
    productOverride,
    rule: 'BR-LOG-060',
    readBy: 'PRD-LOG-008 - not built in this wave',
  };
}

/** The seller's own locations and fulfilment page. */
export async function locationsPageAsync({ vendorId, storeId = 1 }) {
  const locations = await locationsAsync({ vendorId });
  const withAddress = [];
  for (const location of locations) {
    // eslint-disable-next-line no-await-in-loop
    const address = await repository('Address').getByIdAsync(Number(location.addressId));
    withAddress.push({ ...location, address });
  }
  const offered = await availableServicesAsync({ vendorId, storeId });
  const optIns = await optInRepo().getAllAsync((o) => Number(o.vendorId) === Number(vendorId));
  return {
    ok: true,
    vendorId: Number(vendorId),
    locations: withAddress,
    types: Object.values(LOCATION_TYPE),
    preferences: Object.values(PREFERENCE),
    services: offered.services,
    areas: offered.areas,
    optIns,
    fulfilmentAvailable: offered.services.length > 0,
    messageKey: offered.services.length === 0 ? 'Sel.FulfilmentNotAvailable' : null,
    message: offered.services.length === 0 ? resource('Sel.FulfilmentNotAvailable') : null,
    rule: 'BR-SEL-024',
  };
}
