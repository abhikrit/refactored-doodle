// PRD-LOG-002 Delivery fee rule engine, and the rate method PRD-LOG-001 shows at the delivery
// step. LOG-002 owns the delivery and pickup fee tables; COD and payment-method fees are PAY-015
// (BR-LOG-014), so nothing of that kind is calculated here.
//
// BR-LOG-010: the fee is the sum of the components defined for the service level in the fee-table
// version in force - base by zone or distance band, weight band, location type (rural / urban),
// pickup or delivery - each kept for the breakdown, each rounded to the currency minor unit, and
// the fee is the sum of the rounded components.
// BR-LOG-011: a distance band uses the straight-line distance between the origin warehouse
// coordinates (IC-INV-05 GetWarehouseLocation) and the destination coordinates (LOG-015
// AddressGeo). With either missing, the zone table of the same service level applies; with no
// zone table the option is not offered and the case is logged.
// BR-LOG-012: tables, pickup fees and partner share rules are versioned with an effective date,
// and an order keeps the versions in force when it was quoted and placed.
// BR-LOG-013: the partner share is fixed or a percentage of the delivery fee; partner share plus
// client share is the delivery fee; it is recorded per shipment at assignment.
// BR-LOG-021: the location type comes from the LOG-004 coverage area, which is its one source.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { distanceKm } from '../../product-inv/services/warehouses.js';
import { areaForAddressAsync, SHIPPING_PERMISSION } from './coverage.js';

const tableRepo = () => repository('DeliveryFeeTable');
const componentRepo = () => repository('DeliveryFeeComponent');
const ruleRepo = () => repository('PartnerShareRule');
const shareRepo = () => repository('ShipmentPartnerShare');
const quoteRepo = () => repository('OrderDeliveryQuote');
const exceptionRepo = () => repository('LogisticsConfigurationException');
const now = () => new Date().toISOString();

export const COMPONENT_TYPES = ['base', 'weight band', 'distance band', 'zone', 'location type', 'pickup', 'delivery'];
export const BASIS = { Zone: 'zone', Distance: 'distance' };

/** The minor unit of the currency. No source states it, so the row decides and the answer says so. */
async function minorUnitAsync(storeId = 1) {
  const currency = (await repository('Currency').getAllAsync((c) => c.primary === true))[0]
    ?? (await repository('Currency').getAllAsync(() => true))[0] ?? null;
  const stated = currency?.decimals !== undefined && currency?.decimals !== null;
  return {
    decimals: stated ? Number(currency.decimals) : 2,
    stated,
    code: currency?.code ?? null,
    storeId,
  };
}
const roundTo = (value, decimals) => Number(Number(value).toFixed(decimals));

/* ============================================ the fee tables ================== */

/**
 * AC-LOG-002-01-01, 03-01 and 03-03: one fee-table version with its components. A version is
 * never changed in place once an order has used it; a new effective date is a new version.
 */
export async function saveFeeTableAsync({
  id = null, shippingMethodId, basis = BASIS.Zone, effectiveFromUtc = null, externalKey = null,
  components = [], customer = null, storeId = 1, actor = null,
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
    return { ok: false, message: 'a fee table names its service level', nothingChanged: true };
  }
  if (!Object.values(BASIS).includes(basis)) {
    return { ok: false, message: `the basis is ${Object.values(BASIS).join(' or ')}`, nothingChanged: true };
  }
  const outside = components.filter((c) => !COMPONENT_TYPES.includes(c.type));
  if (outside.length > 0) {
    return {
      ok: false,
      message: `${outside.map((c) => c.type).join(', ')} is not a fee component type`,
      types: COMPONENT_TYPES,
      nothingChanged: true,
    };
  }
  const existing = id ? await tableRepo().getByIdAsync(Number(id)) : null;
  const versions = await tableRepo().getAllAsync((t) => Number(t.shippingMethodId) === Number(shippingMethodId)
    && Number(t.storeId ?? storeId) === Number(storeId));
  const version = existing ? Number(existing.version) : versions.length + 1;
  const row = {
    shippingMethodId: Number(shippingMethodId),
    basis,
    version,
    effectiveFromUtc: effectiveFromUtc ?? now(),
    externalKey,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await tableRepo().updateAsync({ ...existing, ...row })
    : await tableRepo().insertAsync({ ...row, createdOnUtc: now() });
  if (existing) {
    for (const old of await componentRepo().getAllAsync((c) => Number(c.feeTableId) === Number(saved.id))) {
      // eslint-disable-next-line no-await-in-loop
      await componentRepo().deleteAsync(old);
    }
  }
  const written = [];
  for (const component of components) {
    // eslint-disable-next-line no-await-in-loop
    written.push(await componentRepo().insertAsync({
      feeTableId: saved.id,
      type: component.type,
      from: component.from ?? null,
      to: component.to ?? null,
      amount: component.amount === undefined || component.amount === null ? null : Number(component.amount),
      rate: component.rate === undefined || component.rate === null ? null : Number(component.rate),
      serviceAreaId: component.serviceAreaId === undefined || component.serviceAreaId === null
        ? null
        : Number(component.serviceAreaId),
      locationType: component.locationType ?? null,
      storePickupPointId: component.storePickupPointId === undefined || component.storePickupPointId === null
        ? null
        : Number(component.storePickupPointId),
      storeId: Number(storeId),
    }));
  }
  await auditAsync({
    event: 'AUD-LOG-002',
    area: 'LOG',
    feature: 'PRD-LOG-002',
    entity: 'DeliveryFeeTable',
    entityId: saved.id,
    actor: actor ?? customer?.email ?? null,
    storeId,
    before: existing ? { version: existing.version, components: 'replaced' } : null,
    after: { version: saved.version, effectiveFromUtc: saved.effectiveFromUtc, components: written.length },
  });
  return {
    ok: true, table: saved, components: written, version: saved.version,
  };
}

export const feeTablesAsync = ({ storeId = 1 } = {}) => tableRepo()
  .getAllAsync((t) => Number(t.storeId ?? storeId) === Number(storeId));

export const feeComponentsAsync = (feeTableId) => componentRepo()
  .getAllAsync((c) => Number(c.feeTableId) === Number(feeTableId));

/** BR-LOG-012: the version in force at a moment is the latest one that had started by then. */
export async function tableInForceAsync({
  shippingMethodId, basis = null, at = new Date(), storeId = 1,
}) {
  const rows = await tableRepo().getAllAsync((t) => Number(t.shippingMethodId) === Number(shippingMethodId)
    && Number(t.storeId ?? storeId) === Number(storeId)
    && (basis === null || t.basis === basis)
    && new Date(t.effectiveFromUtc) <= new Date(at));
  rows.sort((a, b) => new Date(b.effectiveFromUtc) - new Date(a.effectiveFromUtc)
    || Number(b.version) - Number(a.version));
  return rows[0] ?? null;
}

/* ============================================ the quote ====================== */

const inBand = (component, value) => {
  if (value === null || value === undefined) return false;
  const from = component.from === null || component.from === undefined ? -Infinity : Number(component.from);
  const to = component.to === null || component.to === undefined ? Infinity : Number(component.to);
  return Number(value) >= from && Number(value) <= to;
};

/**
 * AC-LOG-002-01-01 to 01-06 and 02-01: the fee for one service level, one destination and one
 * basket, with the component breakdown the delivery step and the order summary show.
 */
export async function quoteFeeAsync({
  shippingMethodId, address = {}, weightKg = 0, subtotal = 0, option = 'delivery',
  pickupPointId = null, originWarehouseId = null, at = new Date(), storeId = 1,
}) {
  const unit = await minorUnitAsync(storeId);
  const area = await areaForAddressAsync({ address, storeId });
  const locationType = area?.locationType ?? null;

  // BR-LOG-011: a distance table needs both ends; otherwise the zone table of the same level
  let table = await tableInForceAsync({ shippingMethodId, at, storeId });
  let distance = null;
  const notes = [];
  if (table?.basis === BASIS.Distance) {
    const origin = originWarehouseId === null
      ? null
      : await repository('Warehouse').getByIdAsync(Number(originWarehouseId));
    const geo = address.addressId
      ? await repository('AddressGeo').getOneAsync((g) => Number(g.addressId) === Number(address.addressId))
      : null;
    const destination = geo ?? (address.latitude && address.longitude
      ? { latitude: address.latitude, longitude: address.longitude }
      : null);
    distance = origin && destination ? distanceKm(origin, destination) : null;
    if (distance === null) {
      notes.push('the destination or the origin has no coordinates, so the zone table applies (BR-LOG-011)');
      const zone = await tableInForceAsync({
        shippingMethodId, basis: BASIS.Zone, at, storeId,
      });
      if (!zone) {
        const logged = await exceptionRepo().insertAsync({
          kind: 'no zone table for a distance-based service level',
          shippingMethodId: Number(shippingMethodId),
          district: address.county ?? address.district ?? null,
          atUtc: now(),
          storeId: Number(storeId),
        });
        return {
          ok: false,
          offered: false,
          reason: 'a distance table needs coordinates and no zone table exists for this service level',
          rule: 'BR-LOG-011',
          loggedAs: logged.id,
          notes,
        };
      }
      table = zone;
    }
  }
  if (!table) {
    const logged = await exceptionRepo().insertAsync({
      kind: 'no fee table in force',
      shippingMethodId: Number(shippingMethodId),
      district: address.county ?? address.district ?? null,
      atUtc: now(),
      storeId: Number(storeId),
    });
    return {
      ok: false,
      offered: false,
      reason: 'no fee table is in force for this service level',
      rule: 'BR-LOG-010',
      loggedAs: logged.id,
      notes,
    };
  }

  const components = await feeComponentsAsync(table.id);
  const picked = [];
  const add = (component, amount, label) => {
    picked.push({
      type: component.type,
      label,
      from: component.from ?? null,
      to: component.to ?? null,
      amount: roundTo(amount, unit.decimals),
    });
  };

  // AC-LOG-002-01-04: a collection uses the pickup fee table and the outlet's own fee; the
  // delivery components (base, weight, distance, zone, location type, delivery) are the delivery
  // table and do not apply to it.
  const deliveryComponents = option !== 'pickup';
  for (const component of components) {
    if (!deliveryComponents && component.type !== 'pickup') continue;
    if (component.type === 'base') {
      if (component.serviceAreaId && Number(component.serviceAreaId) !== Number(area?.id ?? 0)) continue;
      add(component, component.amount ?? 0, component.serviceAreaId ? 'Base fee for this area' : 'Base fee');
    }
    if (component.type === 'zone' && component.serviceAreaId
      && Number(component.serviceAreaId) === Number(area?.id ?? 0)) {
      add(component, component.amount ?? 0, 'Zone');
    }
    if (component.type === 'weight band' && inBand(component, weightKg)) {
      const amount = component.rate !== null && component.rate !== undefined
        ? Number(component.rate) * Number(weightKg)
        : Number(component.amount ?? 0);
      add(component, amount, `Weight ${Number(weightKg).toFixed(2)} kg`);
    }
    if (component.type === 'distance band' && distance !== null && inBand(component, distance)) {
      const amount = component.rate !== null && component.rate !== undefined
        ? Number(component.rate) * Number(distance)
        : Number(component.amount ?? 0);
      add(component, amount, `Distance ${distance} km`);
    }
    if (component.type === 'location type' && component.locationType
      && locationType !== null && component.locationType === locationType) {
      add(component, component.amount ?? 0, `${locationType === 'rural' ? 'Rural' : 'Urban'} surcharge`);
    }
    if (component.type === 'pickup' && option === 'pickup'
      && (component.storePickupPointId === null
        || Number(component.storePickupPointId) === Number(pickupPointId ?? 0))) {
      add(component, component.amount ?? 0, 'Collection');
    }
    if (component.type === 'delivery' && option === 'delivery') {
      add(component, component.amount ?? 0, 'Delivery');
    }
  }

  // AC-LOG-002-03-02: the pickup fee configured for that outlet and level
  if (option === 'pickup' && pickupPointId !== null) {
    const point = await repository('StorePickupPoint').getByIdAsync(Number(pickupPointId));
    if (point && Number(point.pickupFee ?? 0) > 0) {
      picked.push({
        type: 'pickup',
        label: `Collection fee at ${point.name}`,
        amount: roundTo(point.pickupFee, unit.decimals),
        from: null,
        to: null,
      });
    }
  }

  const fee = roundTo(picked.reduce((sum, c) => sum + Number(c.amount), 0), unit.decimals);
  return {
    ok: true,
    offered: true,
    fee,
    components: picked,
    breakdownKey: 'Log.FeeBreakdown',
    breakdownLabel: resource('Log.FeeBreakdown'),
    basis: table.basis,
    feeTableId: table.id,
    feeTableVersion: table.version,
    effectiveFromUtc: table.effectiveFromUtc,
    locationType,
    serviceAreaId: area?.id ?? null,
    distanceKm: distance,
    weightKg: Number(weightKg),
    subtotal: Number(subtotal),
    minorUnitDecimals: unit.decimals,
    minorUnitStated: unit.stated,
    rule: 'BR-LOG-010',
    notes,
  };
}

/* ============================================ the quote on the order ========== */

/**
 * AC-LOG-002-02-02: the quote used is stored against the order from the selected option. Where it
 * cannot be linked, the order is listed in the logistics exceptions view.
 */
export async function storeQuoteOnOrderAsync({
  orderId, shippingMethodId = null, quote = null, originWarehouseId = null, storeId = 1,
}) {
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order || !quote || quote.ok !== true) {
    const logged = await exceptionRepo().insertAsync({
      kind: 'the delivery quote could not be linked to the order',
      orderId: orderId === null ? null : Number(orderId),
      shippingMethodId: shippingMethodId === null ? null : Number(shippingMethodId),
      atUtc: now(),
      storeId: Number(storeId),
    });
    return { ok: false, linked: false, loggedAs: logged.id, listedIn: 'the logistics exceptions view' };
  }
  const existing = await quoteRepo().getOneAsync((q) => Number(q.orderId) === Number(orderId));
  const row = {
    orderId: Number(orderId),
    shippingMethodId: shippingMethodId === null
      ? (existing?.shippingMethodId ?? null)
      : Number(shippingMethodId),
    components: quote.components,
    fee: quote.fee,
    feeTableVersion: quote.feeTableVersion,
    feeTableId: quote.feeTableId,
    originWarehouseId: originWarehouseId === null
      ? (existing?.originWarehouseId ?? null)
      : Number(originWarehouseId),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await quoteRepo().updateAsync({ ...existing, ...row })
    : await quoteRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, linked: true, quote: saved };
}

export const configurationExceptionsAsync = ({ storeId = 1 } = {}) => exceptionRepo()
  .getAllAsync((e) => Number(e.storeId ?? storeId) === Number(storeId));

/* ============================================ the INT-010 tariff sync ========= */

/**
 * AC-LOG-002-03-03: rows from the tariff sync become a fee-table version with their external key
 * and effective date. A row whose key and date already exist replaces the stored version only
 * while no order has used it; otherwise it is refused and listed.
 */
export async function applyTariffRowsAsync({
  rows = [], customer = null, actor = 'PRD-INT-010 tariff sync', storeId = 1,
}) {
  const written = [];
  const refused = [];
  for (const row of rows) {
    const existing = (await tableRepo().getAllAsync((t) => t.externalKey === row.externalKey
      && String(t.effectiveFromUtc) === String(row.effectiveFromUtc)
      && Number(t.storeId ?? storeId) === Number(storeId)))[0] ?? null;
    if (existing) {
      // eslint-disable-next-line no-await-in-loop
      const used = await quoteRepo().getOneAsync((q) => Number(q.feeTableId) === Number(existing.id));
      if (used) {
        // eslint-disable-next-line no-await-in-loop
        const logged = await exceptionRepo().insertAsync({
          kind: 'a tariff row would replace a fee-table version an order has used',
          externalKey: row.externalKey,
          effectiveFromUtc: row.effectiveFromUtc,
          feeTableId: existing.id,
          atUtc: now(),
          storeId: Number(storeId),
        });
        refused.push({
          externalKey: row.externalKey,
          effectiveFromUtc: row.effectiveFromUtc,
          reason: 'an order has used this version, so it is kept',
          loggedAs: logged.id,
        });
        continue;
      }
    }
    // eslint-disable-next-line no-await-in-loop
    const saved = await saveFeeTableAsync({
      id: existing?.id ?? null,
      shippingMethodId: row.shippingMethodId,
      basis: row.basis ?? BASIS.Zone,
      effectiveFromUtc: row.effectiveFromUtc,
      externalKey: row.externalKey,
      components: row.components ?? [],
      customer,
      actor,
      storeId,
    });
    if (saved.ok !== true) { refused.push({ ...row, reason: saved.message ?? 'refused' }); continue; }
    written.push({ externalKey: row.externalKey, version: saved.version, replaced: Boolean(existing) });
  }
  return {
    ok: refused.length === 0,
    written,
    refused,
    listedIn: refused.length > 0 ? 'the configuration exceptions list' : null,
    rule: 'BR-LOG-012',
  };
}

/* ============================================ the partner share =============== */

/** AC-LOG-002-04-01: a revenue-share rule per partner and service level, versioned. */
export async function savePartnerShareRuleAsync({
  id = null, partnerId, shippingMethodId, basis = 'percent', value, effectiveFromUtc = null,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(SHIPPING_PERMISSION, customer)) {
    return { ok: false, denied: true, permission: SHIPPING_PERMISSION, nothingChanged: true };
  }
  if (!['percent', 'fixed'].includes(basis)) {
    return { ok: false, message: 'the share is fixed or a percentage', nothingChanged: true };
  }
  const existing = id ? await ruleRepo().getByIdAsync(Number(id)) : null;
  const versions = await ruleRepo().getAllAsync((rr) => Number(rr.partnerId) === Number(partnerId)
    && Number(rr.shippingMethodId) === Number(shippingMethodId));
  const row = {
    partnerId: Number(partnerId),
    shippingMethodId: Number(shippingMethodId),
    basis,
    value: Number(value),
    version: existing ? Number(existing.version) : versions.length + 1,
    effectiveFromUtc: effectiveFromUtc ?? now(),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await ruleRepo().updateAsync({ ...existing, ...row })
    : await ruleRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-LOG-002',
    area: 'LOG',
    feature: 'PRD-LOG-002',
    entity: 'PartnerShareRule',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: existing ? { basis: existing.basis, value: existing.value } : null,
    after: { basis: saved.basis, value: saved.value, version: saved.version },
  });
  return { ok: true, rule: saved };
}

/**
 * AC-LOG-002-04-01 and 04-02: the shares recorded when a shipment is assigned to a partner, or
 * the shipment listed in the configuration exceptions when no rule exists.
 */
export async function recordPartnerShareAsync({
  shipmentId, partnerId, shippingMethodId, deliveryFee = null, at = new Date(), storeId = 1,
}) {
  const unit = await minorUnitAsync(storeId);
  const rules = await ruleRepo().getAllAsync((rr) => Number(rr.partnerId) === Number(partnerId)
    && Number(rr.shippingMethodId) === Number(shippingMethodId)
    && new Date(rr.effectiveFromUtc) <= new Date(at));
  rules.sort((a, b) => new Date(b.effectiveFromUtc) - new Date(a.effectiveFromUtc));
  const rule = rules[0] ?? null;
  if (!rule) {
    const logged = await exceptionRepo().insertAsync({
      kind: 'no revenue-share rule for the assigned partner',
      shipmentId: Number(shipmentId),
      partnerId: Number(partnerId),
      shippingMethodId: Number(shippingMethodId),
      atUtc: now(),
      storeId: Number(storeId),
    });
    return {
      ok: true,
      recorded: false,
      reason: 'no revenue-share rule exists for the assigned partner',
      loggedAs: logged.id,
      listedIn: 'the configuration exceptions list',
    };
  }
  const fee = Number(deliveryFee ?? 0);
  const partnerAmount = rule.basis === 'fixed'
    ? roundTo(Math.min(Number(rule.value), fee), unit.decimals)
    : roundTo((fee * Number(rule.value)) / 100, unit.decimals);
  const clientAmount = roundTo(fee - partnerAmount, unit.decimals);
  const saved = await shareRepo().insertAsync({
    shipmentId: Number(shipmentId),
    partnerId: Number(partnerId),
    partnerAmount,
    clientAmount,
    deliveryFee: fee,
    ruleVersion: rule.version,
    ruleId: rule.id,
    atUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    recorded: true,
    share: saved,
    sumsToFee: roundTo(partnerAmount + clientAmount, unit.decimals) === roundTo(fee, unit.decimals),
    ruleVersion: rule.version,
    rule: 'BR-LOG-013',
  };
}

export const shipmentSharesAsync = (shipmentId) => shareRepo()
  .getAllAsync((s) => Number(s.shipmentId) === Number(shipmentId));
export const partnerShareRulesAsync = ({ storeId = 1 } = {}) => ruleRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));
