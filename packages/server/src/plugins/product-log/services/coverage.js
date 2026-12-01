// PRD-LOG-004 Serviceability rules: which service levels and which outlets are offered for an
// address, and the seller and product restrictions that narrow them.
//
// BR-LOG-020: delivery for a service level is offered only if the destination is in a coverage
// area allowing that level, with the Marketplace pack in the coverage of every seller of the
// (sub-)order, and - where a product carries a ProductDeliveryOption list - in that list; pickup
// is offered only at outlets serving the destination area that are not closed on the expected
// arrival date, not flagged full and, where a list exists, allowed for every product. IC-LOG-06
// IsServiceable and GetOutlets apply the same rule for every other module.
// BR-LOG-021: the location type (rural / urban) is an attribute of the coverage area; PRD-LOG-002
// fees and PAY routing read it from there, so there is one source.
// BR-LOG-002: a shipping option is also subject to the native rules - the rate method must be
// active and the method must be allowed for the destination country (ShippingMethodCountryMapping).
//
// Conditions: RURAL-SRC. The source of the rural / urban classification is not decided, so the
// prototype keeps it on the coverage area, as the chapter proposes, and labels it.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';

const areaRepo = () => repository('ServiceArea');
const sellerRepo = () => repository('SellerCoverage');
const optionRepo = () => repository('ProductDeliveryOption');
const now = () => new Date().toISOString();

export const LOCATION_TYPES = ['rural', 'urban'];
export const RURAL_SRC_LABEL = 'Prototype default - decision RURAL-SRC pending';
export const SHIPPING_PERMISSION = 'Configuration.ManageShippingSettings';

const lower = (value) => String(value ?? '').trim().toLowerCase();
const ids = (list) => (list ?? []).map(Number);

/* ============================================ the coverage areas =============== */

/** AC-LOG-004-01-01: one coverage area, with the attributes the chapter names. */
export async function saveServiceAreaAsync({
  id = null, countryId = null, stateProvinceId = null, county = null, postalCodePattern = null,
  locationType = null, allowedShippingMethodIds = [], servingStorePickupPointIds = [],
  customer = null, storeId = 1,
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
  if (locationType !== null && !LOCATION_TYPES.includes(lower(locationType))) {
    return { ok: false, message: `the location type is ${LOCATION_TYPES.join(' or ')}`, nothingChanged: true };
  }
  if (countryId === null && county === null && postalCodePattern === null) {
    return { ok: false, message: 'a coverage area names at least a country, a district or a postal-code pattern', nothingChanged: true };
  }
  const existing = id ? await areaRepo().getByIdAsync(Number(id)) : null;
  const row = {
    countryId: countryId === null ? null : Number(countryId),
    stateProvinceId: stateProvinceId === null ? null : Number(stateProvinceId),
    county,
    postalCodePattern,
    locationType: locationType === null ? null : lower(locationType),
    allowedShippingMethodIds: ids(allowedShippingMethodIds),
    servingStorePickupPointIds: ids(servingStorePickupPointIds),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await areaRepo().updateAsync({ ...existing, ...row })
    : await areaRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-LOG-002',
    area: 'LOG',
    feature: 'PRD-LOG-004',
    entity: 'ServiceArea',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: existing
      ? {
        county: existing.county,
        locationType: existing.locationType,
        allowedShippingMethodIds: existing.allowedShippingMethodIds,
        servingStorePickupPointIds: existing.servingStorePickupPointIds,
      }
      : null,
    after: {
      county: saved.county,
      locationType: saved.locationType,
      allowedShippingMethodIds: saved.allowedShippingMethodIds,
      servingStorePickupPointIds: saved.servingStorePickupPointIds,
    },
  });
  return {
    ok: true,
    area: saved,
    locationTypeLabel: saved.locationType ? RURAL_SRC_LABEL : null,
  };
}

export const serviceAreasAsync = ({ storeId = 1 } = {}) => areaRepo()
  .getAllAsync((a) => Number(a.storeId ?? storeId) === Number(storeId));

const patternMatches = (pattern, postalCode) => {
  if (!pattern) return false;
  const safe = String(pattern).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  try { return new RegExp(`^${safe}$`, 'i').test(String(postalCode ?? '')); } catch { return false; }
};

/**
 * The coverage area of an address: the most specific match wins (postal-code pattern, then
 * district, then region, then country), so a country-wide area can carry the general rule and a
 * district area the exception.
 *
 * The area keys are Proposed (AC-LOG-004-01-01), and so is this rule: an attribute the area
 * states must match where the address carries it; where the address does not carry it, that
 * attribute neither matches nor refutes, so a postal-code rule does not hide the district rule
 * from a caller who knows only the district (the SRC delivery filter, for example).
 */
export async function areaForAddressAsync({ address = {}, storeId = 1 }) {
  const areas = await serviceAreasAsync({ storeId });
  const postalCode = address.postalCode ?? address.zipPostalCode ?? null;
  const district = address.county ?? address.district ?? address.city ?? null;
  const scored = [];
  for (const area of areas) {
    let score = 0;
    let refuted = false;
    if (area.postalCodePattern && postalCode !== null) {
      if (!patternMatches(area.postalCodePattern, postalCode)) refuted = true;
      else score += 8;
    }
    if (area.county && district !== null) {
      if (lower(area.county) !== lower(district)) refuted = true;
      else score += 4;
    }
    if (area.stateProvinceId && (address.stateProvinceId ?? null) !== null) {
      if (Number(area.stateProvinceId) !== Number(address.stateProvinceId)) refuted = true;
      else score += 2;
    }
    if (area.countryId && (address.countryId ?? null) !== null) {
      if (Number(area.countryId) !== Number(address.countryId)) refuted = true;
      else score += 1;
    }
    // an area that states nothing the address carries is not a match at all
    if (refuted || score === 0) continue;
    scored.push({ area, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.area ?? null;
}

/* ============================================ the seller coverage ============== */

/** The districts a seller delivers to (the seller portal screen of section 11.1). */
export async function saveSellerCoverageAsync({
  vendorId, serviceAreaIds = [], counties = [], customer = null, storeId = 1,
}) {
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  if (!vendor) return { ok: false, message: 'no such seller', nothingChanged: true };
  const ownVendor = Number(customer?.vendorId ?? 0) === Number(vendorId);
  if (!ownVendor && !await authorizeAsync(SHIPPING_PERMISSION, customer)) {
    return {
      ok: false,
      denied: true,
      permission: SHIPPING_PERMISSION,
      message: 'Access denied: a seller sets its own coverage; staff need Configuration.ManageShippingSettings.',
      nothingChanged: true,
    };
  }
  const existing = await sellerRepo().getOneAsync((r) => Number(r.vendorId) === Number(vendorId));
  const row = {
    vendorId: Number(vendorId),
    serviceAreaIds: ids(serviceAreaIds),
    counties: (counties ?? []).map((c) => String(c)),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await sellerRepo().updateAsync({ ...existing, ...row })
    : await sellerRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, coverage: saved };
}

export const sellerCoverageAsync = (vendorId) => sellerRepo()
  .getOneAsync((r) => Number(r.vendorId) === Number(vendorId));

/** Whether this seller delivers to the area, with the Marketplace pack on. */
export async function sellerCoversAsync({ vendorId, area = null, address = {}, storeId = 1 }) {
  const marketplace = await getSettingAsync('log.marketplacepackactive', storeId);
  if (marketplace === false) return { covers: true, enforced: false };
  const coverage = await sellerCoverageAsync(vendorId);
  if (!coverage) return { covers: true, enforced: false, reason: 'this seller has saved no coverage, so nothing is narrowed' };
  const byArea = area ? ids(coverage.serviceAreaIds).includes(Number(area.id)) : false;
  const district = lower(address.county ?? address.district ?? address.city);
  const byDistrict = (coverage.counties ?? []).some((c) => lower(c) === district);
  return {
    covers: byArea || byDistrict,
    enforced: true,
    coverage,
  };
}

/* ============================================ the product restrictions ========= */

/** AC-LOG-004-03-04: the list of service levels and outlets a product allows, where it has one. */
export async function saveProductDeliveryOptionAsync({
  productId, allowedShippingMethodIds = [], allowedStorePickupPointIds = [], customer = null,
}) {
  if (!await authorizeAsync(SHIPPING_PERMISSION, customer)
    && !await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return {
      ok: false, denied: true, permission: SHIPPING_PERMISSION, nothingChanged: true,
    };
  }
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product', nothingChanged: true };
  const existing = await optionRepo().getOneAsync((r) => Number(r.productId) === Number(productId));
  const row = {
    productId: Number(productId),
    allowedShippingMethodIds: ids(allowedShippingMethodIds),
    allowedStorePickupPointIds: ids(allowedStorePickupPointIds),
  };
  const saved = existing
    ? await optionRepo().updateAsync({ ...existing, ...row })
    : await optionRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, option: saved, proposed: true };
}

export const productDeliveryOptionAsync = (productId) => optionRepo()
  .getOneAsync((r) => Number(r.productId) === Number(productId));

/* ============================================ BR-LOG-020 ====================== */

/** The native country mapping of a shipping method (ShippingMethodCountryMapping). */
async function methodAllowedForCountryAsync({ shippingMethodId, countryId }) {
  if (countryId === null || countryId === undefined) return true;
  const mappings = await repository('ShippingMethodCountryMapping')
    .getAllAsync((m) => Number(m.shippingMethodId) === Number(shippingMethodId));
  if (mappings.length === 0) return true; // no restriction recorded: the method is allowed
  return mappings.some((m) => Number(m.countryId) === Number(countryId));
}

/**
 * AC-LOG-004-03-01 to 03-05 and AC-LOG-001-01-02: the service levels offered for one (sub-)order
 * to one address, and why each other level is not. This is the one place the rule lives; the
 * delivery step, IC-LOG-06 IsServiceable and the SRC filters all read it.
 */
export async function serviceLevelsForAsync({
  address = {}, vendorIds = [], productIds = [], storeId = 1,
}) {
  const areas = await serviceAreasAsync({ storeId });
  const area = await areaForAddressAsync({ address, storeId });
  // with no coverage area configured at all - or no destination to check - coverage narrows
  // nothing and the native rules stand
  const hasDestination = Boolean(address.county ?? address.district ?? address.countryId
    ?? address.postalCode ?? address.zipPostalCode ?? address.city);
  const coverageConfigured = areas.length > 0 && hasDestination;
  const methods = await repository('ShippingMethod').getAllAsync(() => true);
  const offered = [];
  const refused = [];

  // the sellers of this (sub-)order
  const sellersOutside = [];
  for (const vendorId of vendorIds) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await sellerCoversAsync({ vendorId, area, address, storeId });
    if (answer.enforced === true && answer.covers !== true) sellersOutside.push(Number(vendorId));
  }

  // the products of this (sub-)order, where any of them restricts the options
  const productLists = [];
  for (const productId of productIds) {
    // eslint-disable-next-line no-await-in-loop
    const option = await productDeliveryOptionAsync(productId);
    if (option && (option.allowedShippingMethodIds ?? []).length > 0) {
      productLists.push({ productId: Number(productId), allowed: ids(option.allowedShippingMethodIds) });
    }
  }

  for (const method of methods) {
    const reasons = [];
    if (method.active === false) reasons.push('the shipping method is not active');
    if (area === null && coverageConfigured) reasons.push('the address is not in any coverage area');
    else if (area !== null && (area.allowedShippingMethodIds ?? []).length > 0
      && !ids(area.allowedShippingMethodIds).includes(Number(method.id))) {
      reasons.push('the coverage area does not allow this service level');
    }
    // eslint-disable-next-line no-await-in-loop
    if (!await methodAllowedForCountryAsync({ shippingMethodId: method.id, countryId: address.countryId })) {
      reasons.push('the method is not allowed for the destination country');
    }
    if (sellersOutside.length > 0) reasons.push('a seller of this order does not deliver to this address');
    const restricted = productLists.filter((p) => !p.allowed.includes(Number(method.id)));
    if (restricted.length > 0) reasons.push('a product of this order does not allow this service level');
    if (reasons.length === 0) {
      offered.push({
        id: method.id,
        name: method.name,
        description: method.description ?? null,
        displayOrder: method.displayOrder ?? 0,
      });
    } else {
      refused.push({ id: method.id, name: method.name, reasons });
    }
  }
  offered.sort((a, b) => Number(a.displayOrder) - Number(b.displayOrder) || Number(a.id) - Number(b.id));
  return {
    area: area === null ? null : {
      id: area.id,
      county: area.county ?? null,
      locationType: area.locationType ?? null,
      locationTypeLabel: area.locationType ? RURAL_SRC_LABEL : null,
      servingStorePickupPointIds: ids(area.servingStorePickupPointIds),
    },
    offered,
    refused,
    sellersOutside,
    sellerMessage: sellersOutside.length > 0
      ? {
        key: 'Log.SellerAreaNotCovered',
        text: resource('Log.SellerAreaNotCovered'),
      }
      : null,
    coverageConfigured,
    rule: 'BR-LOG-020',
  };
}

/**
 * AC-LOG-004-03-05: the answer other modules get through IC-LOG-06 IsServiceable, computed by
 * exactly the same rule as the delivery step, with the reason when it is not serviceable.
 */
export async function isServiceableAsync({
  address = {}, district = null, shippingMethodId = null, vendorIds = [], productIds = [],
  option = 'delivery', storeId = 1, arrivalDate = null,
}) {
  const where = district === null ? address : { ...address, county: address.county ?? district };
  if (option === 'pickup') {
    const { outletsForAsync } = await import('./outlets.js');
    const outlets = await outletsForAsync({
      address: where, productIds, arrivalDate, storeId,
    });
    return {
      serviceable: outlets.outlets.length > 0,
      option: 'pickup',
      outlets: outlets.outlets,
      refused: outlets.refused,
      reason: outlets.outlets.length > 0 ? null : 'no outlet serves this address',
      messageKey: outlets.outlets.length > 0 ? null : 'Log.NoDeliveryAvailable',
      rule: 'BR-LOG-020',
    };
  }
  const levels = await serviceLevelsForAsync({
    address: where, vendorIds, productIds, storeId,
  });
  const wanted = shippingMethodId === null
    ? levels.offered
    : levels.offered.filter((m) => Number(m.id) === Number(shippingMethodId));
  const refusal = shippingMethodId === null
    ? null
    : levels.refused.find((m) => Number(m.id) === Number(shippingMethodId));
  return {
    serviceable: wanted.length > 0,
    option: 'delivery',
    area: levels.area,
    offered: levels.offered,
    reason: wanted.length > 0 ? null : (refusal?.reasons?.join('; ') ?? 'no service level is offered for this address'),
    sellersOutside: levels.sellersOutside,
    sellerMessage: levels.sellerMessage,
    messageKey: wanted.length > 0 ? null : 'Log.NoDeliveryAvailable',
    rule: 'BR-LOG-020',
  };
}

/**
 * AC-LOG-001-01-04, AC-LOG-004-03-03: what the delivery step shows when nothing is available -
 * the message, and the outlets it can offer instead.
 */
export async function deliveryStepAsync({
  address = {}, vendorIds = [], productIds = [], arrivalDate = null, storeId = 1,
}) {
  const levels = await serviceLevelsForAsync({
    address, vendorIds, productIds, storeId,
  });
  const { outletsForAsync } = await import('./outlets.js');
  const pickup = await outletsForAsync({
    address, productIds, arrivalDate, storeId,
  });
  const nothing = levels.offered.length === 0 && pickup.outlets.length === 0;
  return {
    ok: !nothing,
    stopped: nothing,
    methods: levels.offered,
    refused: levels.refused,
    outlets: pickup.outlets,
    outletsRefused: pickup.refused,
    area: levels.area,
    sellerMessage: levels.sellerMessage,
    message: nothing
      ? { key: 'Log.NoDeliveryAvailable', text: resource('Log.NoDeliveryAvailable') }
      : null,
    offersPickupInstead: levels.offered.length === 0 && pickup.outlets.length > 0,
    rule: 'BR-LOG-020',
  };
}
