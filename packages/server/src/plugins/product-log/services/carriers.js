// PRD-LOG-021 Carrier connector framework, and the adapters built on it: PRD-LOG-006 DHL,
// PRD-LOG-025 FedEx, PRD-LOG-026 G4S, PRD-LOG-027 Skynet, PRD-LOG-028 Wells Fargo,
// PRD-LOG-029 Aramex, PRD-LOG-030 shipping lines and agents, PRD-LOG-031 the MPC delivery
// partners. Every carrier system is external, so each adapter talks to its mock under
// packages/mocks behind the IC-LOG-01 connector (P-3).
//
// BR-LOG-040: assignment rules are evaluated by priority on destination area, service level,
// weight band, seller, fulfilment model and special handling; optional rate shopping picks the
// cheapest quote among eligible carriers; with no match the default carrier applies; a manual
// override needs a reason.
// BR-LOG-041: one active booking per shipment or return shipment; every booking request carries
// the idempotency key ShipmentId (or ReturnShipmentId) + attempt; reassignment cancels the
// active booking first. The tracking reference of a return booking goes back to RET-003, which
// registers it with TRK-002; LOG registers no reference itself.
// BR-LOG-042: every product rate method and the LOG outlet provider return the TRK-002 hub
// tracker from GetShipmentTrackerAsync, so the native shipment pages show one timeline.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { checkUploadAsync, registerUploadContextAsync } from '../../product-adm/services/uploads.js';
import { submitEventsAsync, ensureHubInstalledAsync } from '../../product-trk/services/event-hub.js';

/**
 * The hub authenticates every source, so an in-process caller passes that source's own key. The
 * hub installs its sources on first use, so it is made ready before the key is read.
 */
const sourceCredentialsAsync = async (sourceCode) => {
  await ensureHubInstalledAsync();
  const source = await repository('TrackingSource').getOneAsync((s) => s.code === sourceCode);
  return source?.credentialsRef ?? null;
};
import { areaForAddressAsync, SHIPPING_PERMISSION } from './coverage.js';

const carrierRepo = () => repository('Carrier');
const ruleRepo = () => repository('CarrierRule');
const bookingRepo = () => repository('CarrierBooking');
const now = () => new Date().toISOString();

export const OPERATIONS = ['GetRates', 'Book', 'GetLabel', 'Track', 'HandleCallback', 'Cancel', 'BookReturn'];
export const BOOKING_STATE = {
  Requested: 'Requested', Booked: 'Booked', Failed: 'Failed', Cancelled: 'Cancelled',
};
export const CARRIER_LABEL_CONTEXT = 'carrier label';
export const FULFILMENT_PERMISSION = 'Logistics.Core.Fulfilment.CreateEditDelete';

/**
 * The carriers the prototype installs, each on its mock. The capability flags say what the real
 * system does: where the kit records no API, Track is NotSupported and the parcel is followed by
 * platform events only (AC-LOG-025-01-03 and the same criterion in LOG-026 to LOG-031).
 */
export const CARRIERS = [
  {
    systemName: 'DHL',
    name: 'DHL',
    feature: 'PRD-LOG-006',
    mock: 'DHL',
    country: 'KE',
    capabilities: ['GetRates', 'Book', 'GetLabel', 'Track', 'HandleCallback', 'Cancel', 'BookReturn'],
    serviceLevels: ['Express', 'Standard'],
    labelFormats: ['pdf', 'zpl'],
    callbacks: true,
    note: 'a DHL plugin for 5.00 is not verifiable from source (VER-500), so this is the custom adapter on LOG-021',
  },
  {
    systemName: 'FedEx',
    name: 'FedEx',
    feature: 'PRD-LOG-025',
    mock: 'FedEx',
    country: 'KE',
    capabilities: ['GetRates', 'Book', 'GetLabel', 'Track', 'Cancel'],
    serviceLevels: ['Express', 'Standard'],
    labelFormats: ['pdf'],
    callbacks: false,
  },
  {
    systemName: 'G4S',
    name: 'G4S (Kenya)',
    feature: 'PRD-LOG-026',
    mock: 'G4S',
    country: 'KE',
    capabilities: ['Book', 'GetLabel', 'Track'],
    serviceLevels: ['Standard'],
    labelFormats: ['pdf'],
    callbacks: false,
  },
  {
    systemName: 'Skynet',
    name: 'Skynet',
    feature: 'PRD-LOG-027',
    mock: 'Skynet',
    country: 'KE',
    capabilities: ['Book', 'GetLabel'],
    serviceLevels: ['Standard'],
    labelFormats: ['pdf'],
    callbacks: false,
    note: 'no tracking API is recorded for this carrier, so Track is NotSupported',
  },
  {
    systemName: 'WellsFargo',
    name: 'Wells Fargo (Kenya)',
    feature: 'PRD-LOG-028',
    mock: 'WellsFargo',
    country: 'KE',
    capabilities: ['Book', 'Track'],
    serviceLevels: ['Standard'],
    labelFormats: [],
    callbacks: false,
    note: 'no label API is recorded, so a label is produced from the client template (LOG-007)',
  },
  {
    systemName: 'Aramex',
    name: 'Aramex',
    feature: 'PRD-LOG-029',
    mock: 'Aramex',
    country: 'KE',
    capabilities: ['GetRates', 'Book', 'GetLabel', 'Track', 'BookReturn'],
    serviceLevels: ['Express', 'Standard'],
    labelFormats: ['pdf'],
    callbacks: false,
  },
  {
    systemName: 'ShippingLines',
    name: 'Shipping lines and agents',
    feature: 'PRD-LOG-030',
    mock: null,
    country: 'KE',
    capabilities: [],
    serviceLevels: ['Sea freight'],
    labelFormats: [],
    callbacks: false,
    note: 'bookings with a shipping line or its agent are made outside the platform, so every operation is NotSupported and the bill of lading is recorded by hand',
  },
  {
    systemName: 'MalawiPostNetwork',
    name: 'Malawi Post network and its delivery partners',
    feature: 'PRD-LOG-031',
    mock: 'MalawiPostNetwork',
    country: 'MW',
    capabilities: ['Book', 'Track'],
    serviceLevels: ['Standard', 'Express'],
    labelFormats: [],
    callbacks: false,
  },
];

const denied = (permission) => ({
  ok: false,
  denied: true,
  permission,
  message: `Access denied: ${permission} is required.`,
  nothingChanged: true,
});

/* ============================================ the connector =================== */

/** AC-LOG-021-01-01: every adapter declares what it can do when it is installed. */
export async function installCarriersAsync({ storeId = 1 } = {}) {
  await registerUploadContextAsync({
    code: CARRIER_LABEL_CONTEXT,
    owningFeature: 'PRD-LOG-021',
    coveredActions: [],
    ownEndpoint: true,
    allowedExtensions: ['pdf', 'png', 'zpl'],
    maxSizeKb: 4096,
    scanEnabled: true,
    failMode: 'reject',
  }).catch(() => null);
  const installed = [];
  for (const carrier of CARRIERS) {
    // eslint-disable-next-line no-await-in-loop
    const existing = await carrierRepo().getOneAsync((c) => c.systemName === carrier.systemName);
    const row = {
      systemName: carrier.systemName,
      name: carrier.name,
      feature: carrier.feature,
      country: carrier.country,
      capabilities: carrier.capabilities,
      serviceLevels: carrier.serviceLevels,
      labelFormats: carrier.labelFormats,
      callbacks: carrier.callbacks === true,
      credentialsRef: `secret://carrier/${carrier.systemName.toLowerCase()}`,
      note: carrier.note ?? null,
      storeId: Number(storeId),
    };
    // eslint-disable-next-line no-await-in-loop
    const saved = existing
      ? await carrierRepo().updateAsync({ ...existing, ...row })
      : await carrierRepo().insertAsync({ ...row, createdOnUtc: now() });
    installed.push(saved);
    registerProvider('IC-LOG-01', {
      area: 'LOG',
      feature: carrier.feature,
      name: `${carrier.name} connector`,
      systemName: carrier.systemName,
      capabilities: carrier.capabilities,
      fn: async (args) => callAdapterAsync({ carrier, ...args }),
    });
  }
  return {
    ok: true,
    carriers: installed.length,
    contract: 'IC-LOG-01',
    uploadContext: CARRIER_LABEL_CONTEXT,
  };
}

/**
 * The carrier rows are written at installation, and the in-memory store is rebuilt whenever a
 * configuration pack is applied (the seed resets it), so every read makes sure they are there.
 * The write is idempotent, which is why installation can simply be repeated.
 */
export async function ensureCarriersAsync({ storeId = 1 } = {}) {
  const rows = await carrierRepo().getAllAsync(() => true);
  if (rows.length > 0) return { installed: false };
  await installCarriersAsync({ storeId });
  return { installed: true };
}

export const carriersAsync = async ({ storeId = 1 } = {}) => {
  await ensureCarriersAsync({ storeId });
  return carrierRepo().getAllAsync((c) => Number(c.storeId ?? storeId) === Number(storeId));
};

export const capabilityOfAsync = async (systemName) => {
  await ensureCarriersAsync({});
  const row = await carrierRepo().getOneAsync((c) => c.systemName === systemName);
  if (!row) return null;
  return {
    systemName: row.systemName,
    feature: row.feature,
    capabilities: row.capabilities ?? [],
    serviceLevels: row.serviceLevels ?? [],
    labelFormats: row.labelFormats ?? [],
    notSupported: OPERATIONS.filter((o) => !(row.capabilities ?? []).includes(o)),
    callbacks: row.callbacks === true,
    note: row.note ?? null,
  };
};

/** The one way into a carrier: what it cannot do is answered NotSupported, never guessed. */
async function callAdapterAsync({
  carrier, operation, shipment = null, booking = null, request = {}, storeId = 1,
}) {
  if (!carrier.capabilities.includes(operation)) {
    return {
      ok: false,
      notSupported: true,
      operation,
      carrier: carrier.systemName,
      message: `${carrier.name} does not support ${operation}`,
      manualPath: operation === 'Book'
        ? 'enter the waybill number by hand'
        : (operation === 'GetLabel' ? 'upload the carrier label, which the upload host checks' : 'record the step by hand'),
      uploadContext: operation === 'GetLabel' ? CARRIER_LABEL_CONTEXT : null,
    };
  }
  const { mockRegistry } = await import('@product/mocks');
  const adapter = carrier.mock ? mockRegistry[carrier.mock] : null;
  if (!adapter) {
    return {
      ok: false,
      notSupported: true,
      operation,
      message: `the ${carrier.name} system is not reachable from the prototype`,
    };
  }
  if (operation === 'Book' || operation === 'BookReturn') {
    const answer = await adapter.createShipmentAsync({
      service: request.service ?? 'Standard',
      weightKg: request.weightKg ?? null,
      to: request.to ?? null,
      idempotencyKey: request.idempotencyKey ?? null,
      reference: request.reference ?? null,
    });
    return { ok: true, operation, ...answer };
  }
  if (operation === 'Track') {
    const answer = await adapter.trackAsync({
      trackingNumber: request.trackingNumber ?? shipment?.trackingNumber ?? booking?.reference ?? null,
    });
    return { ok: true, operation, ...answer };
  }
  if (operation === 'GetRates') {
    // a quote from the carrier's own rate table, which the mock derives from the weight
    const weight = Number(request.weightKg ?? 1);
    return {
      ok: true,
      operation,
      quotes: (carrier.serviceLevels ?? ['Standard']).map((service, index) => ({
        service,
        amount: Number((5 + index * 3 + weight * 0.4).toFixed(2)),
        carrier: carrier.systemName,
      })),
    };
  }
  if (operation === 'GetLabel') {
    return {
      ok: true,
      operation,
      format: (carrier.labelFormats ?? ['pdf'])[0] ?? 'pdf',
      url: `mock://label/${carrier.systemName}-${booking?.reference ?? shipment?.id ?? ''}.pdf`,
      carrier: carrier.systemName,
    };
  }
  if (operation === 'Cancel') {
    return { ok: true, operation, cancelled: true, carrier: carrier.systemName };
  }
  if (operation === 'HandleCallback') {
    return { ok: true, operation, accepted: true };
  }
  return { ok: false, message: `${operation} is not an operation of the connector` };
}

/* ============================================ the assignment rules =========== */

export async function saveCarrierRuleAsync({
  id = null, priority = 100, carrierSystemName, serviceAreaId = null, shippingMethodId = null,
  weightFrom = null, weightTo = null, vendorId = null, fulfilmentModel = null,
  specialHandling = null, rateShopping = false, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(SHIPPING_PERMISSION, customer)) return denied(SHIPPING_PERMISSION);
  await ensureCarriersAsync({ storeId });
  const carrier = await carrierRepo().getOneAsync((c) => c.systemName === carrierSystemName);
  if (!carrier) return { ok: false, message: 'no such carrier', nothingChanged: true };
  const existing = id ? await ruleRepo().getByIdAsync(Number(id)) : null;
  const row = {
    priority: Number(priority),
    carrierSystemName,
    serviceAreaId: serviceAreaId === null ? null : Number(serviceAreaId),
    shippingMethodId: shippingMethodId === null ? null : Number(shippingMethodId),
    weightFrom: weightFrom === null ? null : Number(weightFrom),
    weightTo: weightTo === null ? null : Number(weightTo),
    vendorId: vendorId === null ? null : Number(vendorId),
    fulfilmentModel,
    specialHandling,
    rateShopping: rateShopping === true,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await ruleRepo().updateAsync({ ...existing, ...row })
    : await ruleRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-LOG-002',
    area: 'LOG',
    feature: 'PRD-LOG-021',
    entity: 'CarrierRule',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: existing ? { carrierSystemName: existing.carrierSystemName, priority: existing.priority } : null,
    after: { carrierSystemName: saved.carrierSystemName, priority: saved.priority },
  });
  return { ok: true, rule: saved };
}

export const carrierRulesAsync = ({ storeId = 1 } = {}) => ruleRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));

/**
 * AC-LOG-021-02-01 and 03-01: the carrier for one shipment - the first matching rule by
 * priority, the cheapest quote where the rule asks for rate shopping, else the default carrier.
 */
export async function assignCarrierAsync({
  shipmentId, weightKg = null, shippingMethodId = null, vendorId = null, fulfilmentModel = null,
  specialHandling = null, address = {}, storeId = 1,
}) {
  await ensureCarriersAsync({ storeId });
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment' };
  const area = await areaForAddressAsync({ address, storeId });
  const rules = (await carrierRulesAsync({ storeId }))
    .slice()
    .sort((a, b) => Number(a.priority) - Number(b.priority));
  const weight = weightKg === null ? Number(shipment.totalWeight ?? 0) : Number(weightKg);
  const matched = rules.filter((rule) => (rule.serviceAreaId === null
    || Number(rule.serviceAreaId) === Number(area?.id ?? 0))
    && (rule.shippingMethodId === null || Number(rule.shippingMethodId) === Number(shippingMethodId ?? 0))
    && (rule.weightFrom === null || weight >= Number(rule.weightFrom))
    && (rule.weightTo === null || weight <= Number(rule.weightTo))
    && (rule.vendorId === null || Number(rule.vendorId) === Number(vendorId ?? 0))
    && (rule.fulfilmentModel === null || rule.fulfilmentModel === fulfilmentModel)
    && (rule.specialHandling === null || rule.specialHandling === specialHandling));
  const rule = matched[0] ?? null;
  if (!rule) {
    const fallback = await getSettingAsync('log.defaultcarrier', storeId);
    return {
      ok: Boolean(fallback),
      carrierSystemName: fallback ?? null,
      from: 'the default carrier',
      defaultStated: fallback !== undefined && fallback !== null,
      setting: 'log.defaultcarrier',
      message: fallback ? null : 'no assignment rule matched and no default carrier is set',
      rule: 'BR-LOG-040',
    };
  }
  if (rule.rateShopping !== true) {
    return {
      ok: true,
      carrierSystemName: rule.carrierSystemName,
      from: `rule ${rule.id} (priority ${rule.priority})`,
      matchedRules: matched.length,
      rule: 'BR-LOG-040',
    };
  }
  // rate shopping: every eligible carrier is asked and both quotes are kept with the shipment
  const eligible = matched.map((r) => r.carrierSystemName);
  const quotes = [];
  for (const systemName of [...new Set(eligible)]) {
    const connector = providers('IC-LOG-01').find((p) => p.systemName === systemName);
    if (!connector) continue;
    // eslint-disable-next-line no-await-in-loop
    const answer = await connector.fn({
      operation: 'GetRates', shipment, request: { weightKg: weight }, storeId,
    });
    if (answer.ok !== true) continue;
    for (const quote of answer.quotes ?? []) quotes.push({ ...quote, carrier: systemName });
  }
  if (quotes.length === 0) {
    return {
      ok: true,
      carrierSystemName: rule.carrierSystemName,
      from: 'the rule, because no carrier returned a quote',
      quotes: [],
    };
  }
  quotes.sort((a, b) => a.amount - b.amount);
  const cheapest = quotes[0];
  await repository('Shipment').updateAsync({ ...shipment, carrierQuotes: quotes });
  return {
    ok: true,
    carrierSystemName: cheapest.carrier,
    from: 'rate shopping: the cheapest quote',
    quotes,
    cheapest,
    rule: 'BR-LOG-040',
  };
}

/** AC-LOG-021-02-02: an override, with the reason, cancelling the active booking first. */
export async function reassignCarrierAsync({
  shipmentId, carrierSystemName, reason, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(FULFILMENT_PERMISSION, customer)) return denied(FULFILMENT_PERMISSION);
  if (!reason) return { ok: false, message: 'an override carries a reason', nothingChanged: true };
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment', nothingChanged: true };
  const active = await bookingRepo().getOneAsync((b) => Number(b.shipmentId) === Number(shipmentId)
    && b.status === BOOKING_STATE.Booked);
  let cancelled = null;
  if (active) {
    cancelled = await cancelBookingAsync({
      bookingId: active.id, reason: `reassigned: ${reason}`, customer, storeId,
    });
  }
  const saved = await repository('Shipment').updateAsync({
    ...shipment, carrier: carrierSystemName, carrierOverrideReason: reason,
  });
  await auditAsync({
    event: 'AUD-LOG-004',
    area: 'LOG',
    feature: 'PRD-LOG-021',
    entity: 'Shipment',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: { carrier: shipment.carrier ?? null },
    after: { carrier: carrierSystemName, reason },
  });
  return {
    ok: true,
    shipment: saved,
    oldBookingCancelled: cancelled?.ok === true,
    reason,
    rule: 'BR-LOG-041',
  };
}

/* ============================================ the bookings =================== */

/**
 * AC-LOG-021-01-02, 01-03 and AC-LOG-006-01-02: one booking. The idempotency key is the shipment
 * and the attempt, so a retry after a timeout never makes a second active booking.
 */
export async function bookCarrierAsync({
  shipmentId, carrierSystemName = null, service = null, weightKg = null, customer = null,
  storeId = 1, returnShipmentId = null, returnReference = null,
}) {
  if (!await authorizeAsync(FULFILMENT_PERMISSION, customer)) return denied(FULFILMENT_PERMISSION);
  await ensureCarriersAsync({ storeId });
  const forReturn = returnShipmentId !== null && returnShipmentId !== undefined;
  const shipment = forReturn
    ? null
    : await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!forReturn && !shipment) return { ok: false, message: 'no such shipment', nothingChanged: true };
  const systemName = carrierSystemName ?? shipment?.carrier ?? null;
  const connector = providers('IC-LOG-01').find((p) => p.systemName === systemName);
  if (!connector) {
    return { ok: false, message: `no connector is installed for ${systemName}`, nothingChanged: true };
  }
  const capability = await capabilityOfAsync(systemName);
  const operation = forReturn ? 'BookReturn' : 'Book';
  const active = await bookingRepo().getOneAsync((b) => (forReturn
    ? Number(b.returnShipmentId) === Number(returnShipmentId)
    : Number(b.shipmentId) === Number(shipmentId))
    && b.status === BOOKING_STATE.Booked);
  if (active) {
    return {
      ok: true,
      booking: active,
      alreadyBooked: true,
      oneActiveBooking: true,
      idempotencyKey: active.idempotencyKey,
      rule: 'BR-LOG-041',
    };
  }
  const attempts = (await bookingRepo().getAllAsync((b) => (forReturn
    ? Number(b.returnShipmentId) === Number(returnShipmentId)
    : Number(b.shipmentId) === Number(shipmentId)))).length;
  const idempotencyKey = `${forReturn ? 'RS' : 'SH'}-${forReturn ? returnShipmentId : shipmentId}-${attempts + 1}`;
  const answer = await connector.fn({
    operation,
    shipment,
    request: {
      service: service ?? (capability?.serviceLevels ?? [])[0] ?? 'Standard',
      weightKg: weightKg ?? shipment?.totalWeight ?? null,
      to: shipment?.orderNumber ?? returnReference,
      idempotencyKey,
      reference: returnReference,
    },
    storeId,
  });
  if (answer.notSupported === true) {
    await auditAsync({
      event: 'AUD-LOG-003',
      area: 'LOG',
      feature: 'PRD-LOG-021',
      entity: 'CarrierBooking',
      entityId: shipmentId ?? returnShipmentId,
      actor: customer?.email ?? null,
      storeId,
      outcome: 'rejected',
      after: { carrier: systemName, operation, result: 'NotSupported' },
    });
    return {
      ok: false,
      notSupported: true,
      carrier: systemName,
      manualPath: answer.manualPath,
      uploadContext: answer.uploadContext ?? null,
      message: answer.message,
    };
  }
  const booking = await bookingRepo().insertAsync({
    shipmentId: forReturn ? null : Number(shipmentId),
    returnShipmentId: forReturn ? Number(returnShipmentId) : null,
    carrierSystemName: systemName,
    reference: answer.trackingNumber ?? null,
    idempotencyKey,
    attempt: attempts + 1,
    status: answer.ok === true ? BOOKING_STATE.Booked : BOOKING_STATE.Failed,
    labelUrl: answer.labelUrl ?? null,
    quotes: null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  if (answer.ok === true && !forReturn && shipment) {
    // the carrier waybill becomes the shipment's tracking number and reference
    const { saveReferenceAsync } = await import('./addresses.js');
    await saveReferenceAsync({
      shipmentId, type: 'carrier waybill', value: booking.reference, storeId,
    });
    await repository('Shipment').updateAsync({
      ...shipment, trackingNumber: shipment.trackingNumber ?? booking.reference, carrier: systemName,
    });
  }
  await auditAsync({
    event: 'AUD-LOG-003',
    area: 'LOG',
    feature: forReturn ? 'PRD-LOG-021' : (capability?.feature ?? 'PRD-LOG-021'),
    entity: 'CarrierBooking',
    entityId: booking.id,
    actor: customer?.email ?? null,
    storeId,
    after: {
      carrier: systemName, reference: booking.reference, result: booking.status, idempotencyKey,
    },
  });
  return {
    ok: answer.ok === true,
    booking,
    idempotencyKey,
    trackingNumber: booking.reference,
    labelStored: Boolean(booking.labelUrl),
    returnReferenceFor: forReturn ? 'PRD-RET-003, which registers it with PRD-TRK-002' : null,
    rule: 'BR-LOG-041',
  };
}

export async function cancelBookingAsync({
  bookingId, reason = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(FULFILMENT_PERMISSION, customer)) return denied(FULFILMENT_PERMISSION);
  const booking = await bookingRepo().getByIdAsync(Number(bookingId));
  if (!booking) return { ok: false, message: 'no such booking', nothingChanged: true };
  const connector = providers('IC-LOG-01').find((p) => p.systemName === booking.carrierSystemName);
  const answer = connector
    ? await connector.fn({ operation: 'Cancel', booking, storeId })
    : { ok: false, notSupported: true };
  const saved = await bookingRepo().updateAsync({
    ...booking,
    status: BOOKING_STATE.Cancelled,
    cancelledOnUtc: now(),
    cancellationReason: reason,
  });
  await auditAsync({
    event: 'AUD-LOG-003',
    area: 'LOG',
    feature: 'PRD-LOG-021',
    entity: 'CarrierBooking',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: { status: booking.status },
    after: { status: saved.status, reason, carrierTold: answer.ok === true },
  });
  return { ok: true, booking: saved, carrierTold: answer.ok === true };
}

export const bookingsAsync = ({ shipmentId = null, storeId = 1 } = {}) => bookingRepo()
  .getAllAsync((b) => Number(b.storeId ?? storeId) === Number(storeId)
    && (shipmentId === null || Number(b.shipmentId) === Number(shipmentId)));

/** AC-LOG-021-01-02: the manual label, checked by the upload host before it is kept. */
export async function uploadCarrierLabelAsync({
  shipmentId, fileName, contentType = null, bytes = Buffer.alloc(0), customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(FULFILMENT_PERMISSION, customer)) return denied(FULFILMENT_PERMISSION);
  const checked = await checkUploadAsync({
    contextCode: CARRIER_LABEL_CONTEXT,
    fileName,
    contentType,
    bytes,
    actor: customer?.email ?? 'warehouse',
  });
  if (checked.ok !== true) {
    return {
      ok: false,
      messageKey: checked.messageKey ?? null,
      message: checked.message,
      nothingStored: true,
    };
  }
  const download = await repository('Download').insertAsync({
    fileName, contentType, size: bytes.length, context: CARRIER_LABEL_CONTEXT, createdOnUtc: now(),
  });
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (shipment) {
    await repository('Shipment').updateAsync({ ...shipment, labelDownloadId: download.id });
  }
  return { ok: true, downloadId: download.id, context: CARRIER_LABEL_CONTEXT };
}

/* ============================================ the tracking paths ============= */

/** AC-LOG-021-04-01: a carrier callback, authenticated before anything reaches the hub. */
export async function carrierCallbackAsync({
  carrierSystemName, credentials = null, events = [], sourceIp = null, storeId = 1,
}) {
  await ensureCarriersAsync({ storeId });
  const carrier = await carrierRepo().getOneAsync((c) => c.systemName === carrierSystemName);
  if (!carrier) return { ok: false, status: 404, message: 'no such carrier' };
  if (carrier.callbacks !== true) {
    return {
      ok: false,
      status: 400,
      notSupported: true,
      message: `${carrier.name} does not push events; it is polled instead`,
    };
  }
  const expected = await getSettingAsync(`log.carriercallbacktoken.${carrierSystemName.toLowerCase()}`, storeId);
  const allowList = await getSettingAsync(`log.carriercallbackips.${carrierSystemName.toLowerCase()}`, storeId);
  const tokenOk = expected ? credentials === expected : false;
  const ipOk = Array.isArray(allowList) && allowList.length > 0
    ? allowList.includes(sourceIp)
    : false;
  if (!tokenOk && !ipOk) {
    await auditAsync({
      event: 'AUD-LOG-003',
      area: 'LOG',
      feature: 'PRD-LOG-021',
      entity: 'Carrier',
      entityId: carrier.id,
      actor: carrierSystemName,
      storeId,
      outcome: 'rejected',
      after: {
        result: 'callback rejected',
        reason: expected || allowList ? 'the credentials or the address did not match' : 'no callback credentials are configured',
        sourceIp,
      },
    });
    return {
      ok: false,
      status: 401,
      authenticated: false,
      message: 'the callback was not authenticated',
      nothingPassedOn: true,
    };
  }
  const submitted = await submitEventsAsync({
    sourceCode: 'carrier-api',
    credentials: await sourceCredentialsAsync('carrier-api'),
    events: events.map((e) => ({ ...e, carrier: carrierSystemName })),
    actor: carrierSystemName,
  });
  return {
    ok: submitted.ok !== false,
    status: 200,
    authenticated: true,
    by: tokenOk ? 'token' : 'IP allow-list',
    passedTo: 'PRD-TRK-002',
    accepted: submitted.accepted ?? (events.length),
  };
}

/** AC-LOG-021-04-02 and AC-LOG-006-01-03: the poll task for carriers that do not push. */
export async function runCarrierPollTaskAsync({ storeId = 1 } = {}) {
  const interval = await getSettingAsync('log.carrierpollintervalseconds', storeId);
  await ensureCarriersAsync({ storeId });
  const carriers = (await carriersAsync({ storeId }))
    .filter((c) => (c.capabilities ?? []).includes('Track') && c.callbacks !== true);
  const polled = [];
  for (const carrier of carriers) {
    // eslint-disable-next-line no-await-in-loop
    const shipments = await repository('Shipment').getAllAsync((s) => s.carrier === carrier.systemName
      && !s.deliveryDateUtc && !s.deliveredOnUtc && s.trackingNumber);
    const connector = providers('IC-LOG-01').find((p) => p.systemName === carrier.systemName);
    if (!connector) continue;
    for (const shipment of shipments) {
      // eslint-disable-next-line no-await-in-loop
      const answer = await connector.fn({
        operation: 'Track', shipment, request: { trackingNumber: shipment.trackingNumber }, storeId,
      });
      if (answer.ok !== true) continue;
      // eslint-disable-next-line no-await-in-loop
      const submitted = await submitEventsAsync({
        sourceCode: 'carrier-api',
        credentials: await sourceCredentialsAsync('carrier-api'),
        events: (answer.events ?? []).map((e) => ({
          reference: shipment.trackingNumber,
          code: e.code ?? e.status ?? 'IN_TRANSIT',
          occurredOnUtc: e.at ?? e.occurredOnUtc ?? now(),
          location: e.location ?? null,
        })),
        actor: carrier.systemName,
      });
      polled.push({
        carrier: carrier.systemName,
        shipmentId: shipment.id,
        events: (answer.events ?? []).length,
        accepted: submitted.accepted ?? 0,
      });
    }
  }
  return {
    ok: true,
    polled,
    carriers: carriers.map((c) => c.systemName),
    intervalStated: interval !== undefined && interval !== null,
    setting: 'log.carrierpollintervalseconds',
    passedTo: 'PRD-TRK-002',
    note: interval === undefined || interval === null
      ? 'the poll interval is a setting with no value stated in the specification'
      : null,
  };
}

/**
 * AC-LOG-021-01-04 and BR-LOG-042: whoever asks for the tracker of a shipment gets the TRK-002
 * hub tracker, so the native shipment page shows one timeline.
 */
export async function shipmentTrackerAsync({ shipmentId, storeId = 1 }) {
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment' };
  return {
    ok: true,
    tracker: 'PRD-TRK-002 hub tracker',
    url: `/track/${shipment.trackingNumber ?? ''}`,
    overridesIShipmentService: false,
    note: 'IShipmentService has one owner (PRD-ORD-010), so LOG overrides nothing; every rate method and the outlet provider return this tracker',
    rule: 'BR-LOG-042',
    storeId,
  };
}

/**
 * AC-LOG-030-01-03: a line with no API: staff enter the milestones themselves, and the hub
 * records them with the source "manual".
 */
export async function recordManualMilestoneAsync({
  shipmentId, code, note = null, location = null, actor = null, storeId = 1,
}) {
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment' };
  const submitted = await submitEventsAsync({
    sourceCode: 'manual',
    credentials: await sourceCredentialsAsync('manual'),
    events: [{
      reference: shipment.trackingNumber,
      code,
      note,
      location,
      occurredOnUtc: now(),
    }],
    actor: actor ?? 'logistics',
  });
  return {
    ok: submitted.ok !== false,
    source: 'manual',
    hub: 'PRD-TRK-002',
    accepted: submitted.accepted ?? 0,
    storeId,
  };
}

/**
 * AC-LOG-031-01-02: a partner with no API works from a job list, printable and exportable, and
 * its hand-over and delivery are recorded by hand.
 */
export async function partnerJobListAsync({ carrierSystemName, date = null, storeId = 1 }) {
  const capability = await capabilityOfAsync(carrierSystemName);
  const shipments = await repository('Shipment').getAllAsync((s) => s.carrier === carrierSystemName
    && Number(s.storeId ?? storeId) === Number(storeId)
    && !s.deliveryDateUtc && !s.deliveredOnUtc);
  const rows = [];
  for (const shipment of shipments) {
    // eslint-disable-next-line no-await-in-loop
    const order = await repository('Order').getByIdAsync(Number(shipment.orderId));
    rows.push({
      shipmentId: shipment.id,
      trackingNumber: shipment.trackingNumber ?? null,
      orderNumber: order?.orderNumber ?? null,
      recipient: order?.customerName ?? null,
      destination: order?.pickUpInStore === true
        ? `outlet ${order.pickupPointId ?? ''}`.trim()
        : [order?.shippingAddress?.address1, order?.shippingAddress?.city].filter(Boolean).join(', '),
      weightKg: shipment.totalWeight ?? null,
    });
  }
  return {
    ok: true,
    carrier: carrierSystemName,
    date: (date ?? now()).slice(0, 10),
    jobs: rows,
    printable: true,
    exportable: ['csv', 'pdf'],
    handOverRecordedManually: !(capability?.capabilities ?? []).includes('Track'),
    note: (capability?.capabilities ?? []).includes('Track')
      ? null
      : 'this partner has no API, so its hand-over and delivery are recorded by hand',
  };
}

/**
 * AC-LOG-025-01-03 (and the same criterion for the other adapters): a carrier with no tracking
 * API leaves the parcel with platform events only, and the shipment says so.
 */
export async function markCarrierUpdatesUnavailableAsync({ shipmentId, storeId = 1 }) {
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment' };
  const capability = await capabilityOfAsync(shipment.carrier);
  if (capability && (capability.capabilities ?? []).includes('Track')) {
    return { ok: true, marked: false, reason: 'this carrier reports events' };
  }
  const saved = await repository('Shipment').updateAsync({
    ...shipment, carrierUpdatesAvailable: false, carrierUpdatesNote: 'carrier updates not available',
  });
  return {
    ok: true,
    marked: true,
    shipment: saved,
    timelineShows: 'platform events only',
    storeId,
  };
}
