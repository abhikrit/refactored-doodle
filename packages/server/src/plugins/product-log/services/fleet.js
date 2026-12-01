// PRD-LOG-032 the own-fleet proof-of-delivery intake and PRD-LOG-018 the logistics KPIs.
//
// PRD-LOG-032 is held by decisions FG-06 (who builds the courier app) and PAID-STUB; PRD-LOG-018
// is held by PAID-STUB (the analytics plugin PRD-RPT-002 is a paid stub). Both are built as the
// chapter's Proposed option and labelled, as decision P-1 asks.
//
// What is real here is the platform side: the intake authenticates the device through the
// PRD-TRK-003 register, checks every file through the PRD-ADM-008 gate, stores one PRD-LOG-012
// proof-of-delivery record and lets the native delivery run once; and the dashboard computes the
// three figures BR-LOG-120 defines, from the PRD-RPT-002 catalogue where that module is
// installed. The app itself is external, so a scan arrives exactly as the app would send it.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { providers, registerProvider } from '../../../core/providers.js';

export const LOG032_LABEL = 'Prototype default - decisions FG-06 and PAID-STUB pending';
export const LOG018_LABEL = 'Prototype default - decision PAID-STUB pending';

const REPORTS_PERMISSION = 'Logistics.Core.Reports.View';
const now = () => new Date().toISOString();
const kpiRepo = () => repository('KpiDefinition');

/* ======================================= PRD-LOG-032 the POD intake =================== */

/**
 * AC-LOG-032-01-01..01-04: the intake the own-fleet app posts to (IC-LOG-04
 * SubmitProofOfDelivery). The device is authenticated by the PRD-TRK-003 register, which also
 * keeps the capture time, flags a late sync and records the consent for a location; the media go
 * through the PRD-ADM-008 gate inside PRD-LOG-012; and the native delivery runs once.
 */
export async function submitPodAsync({
  deviceId, token = null, shipmentReference, capturedAtUtc = null, latitude = null,
  longitude = null, method = null, recipientName = null, collectedCodAmount = null,
  consentRecorded = null, media = [], storeId = 1,
}) {
  if (!deviceId || !shipmentReference) {
    return { ok: false, accepted: false, message: 'the intake needs a device and a parcel reference' };
  }
  const shipment = await repository('Shipment').getOneAsync((s) => [
    s.trackingNumber, s.shipmentNumber, s.s10Reference,
  ].filter(Boolean).map(String).includes(String(shipmentReference)));
  if (!shipment) {
    return {
      ok: false,
      accepted: false,
      reason: 'no parcel carries that reference',
      label: LOG032_LABEL,
    };
  }
  if (latitude !== null && !consentRecorded) {
    return {
      ok: false,
      accepted: false,
      reason: 'coordinates are only taken where the app recorded the courier’s consent',
      nfr: 'NFR-X-002',
      label: LOG032_LABEL,
    };
  }

  // the device, the capture time, the late flag and the consent are PRD-TRK-003's own intake
  const { submitScansAsync } = await import('../../product-trk/services/scanning.js');
  const scanned = await submitScansAsync({
    deviceId,
    token,
    consentRecorded,
    scans: [{
      reference: shipment.trackingNumber ?? shipment.shipmentNumber,
      type: 'delivery',
      capturedAtUtc,
      latitude,
      longitude,
    }],
    storeId,
  });
  if (scanned.ok !== true) {
    return {
      ok: false,
      accepted: false,
      authenticated: false,
      reason: scanned.reason,
      audited: scanned.audited === true,
      label: LOG032_LABEL,
    };
  }
  const scanResult = (scanned.results ?? [])[0] ?? null;
  const device = await repository('Device').getOneAsync((d) => d.deviceId === deviceId);
  const courier = device?.staffCustomerId
    ? await repository('Customer').getByIdAsync(Number(device.staffCustomerId))
    : null;

  const alreadyDelivered = Boolean(shipment.deliveryDateUtc ?? shipment.deliveredDateUtc
    ?? shipment.deliveredOnUtc);
  const { recordProofAsync } = await import('./proof.js');
  const proof = await recordProofAsync({
    shipmentId: shipment.id,
    method: method ?? 'signature',
    recipientName,
    latitude,
    longitude,
    collectedCodAmount,
    capturedBy: courier?.email ?? deviceId,
    deviceId,
    receivedOnUtc: now(),
    media,
    customer: courier,
    storeId,
    // AC-LOG-032-01-03: a proof for a parcel already delivered is additional evidence only
    skipDeliver: alreadyDelivered,
  });
  if (proof.ok !== true) {
    return {
      ok: false, accepted: false, ...proof, label: LOG032_LABEL,
    };
  }
  // AC-LOG-032-01-02: the capture time the app sent is kept, and a late sync is shown
  if (capturedAtUtc) {
    await repository('ProofOfDelivery').updateAsync({
      ...await repository('ProofOfDelivery').getByIdAsync(proof.record.id),
      capturedOnUtc: capturedAtUtc,
      receivedOnUtc: now(),
      late: scanResult?.late === true,
      syncWindowHours: scanned.syncWindowHours ?? null,
      locationConsent: latitude === null ? null : consentRecorded,
    });
  }
  const stored = await repository('ProofOfDelivery').getByIdAsync(proof.record.id);
  return {
    ok: true,
    accepted: true,
    authenticated: true,
    proof: stored,
    capturedOnUtc: stored.capturedOnUtc ?? capturedAtUtc,
    receivedOnUtc: stored.receivedOnUtc,
    late: stored.late === true,
    syncWindowHours: scanned.syncWindowHours ?? null,
    additionalEvidenceOnly: alreadyDelivered,
    delivered: proof.delivered ?? null,
    deliverCalled: alreadyDelivered ? 0 : (proof.delivered ? 1 : 0),
    mediaThrough: 'PRD-ADM-008',
    media: proof.media ?? null,
    courier: courier?.email ?? null,
    label: LOG032_LABEL,
  };
}

/** IC-LOG-04 SubmitProofOfDelivery: the one operation the contract names. */
export function registerPodIntakeContract() {
  return registerProvider('IC-LOG-04', {
    area: 'LOG',
    feature: 'PRD-LOG-032',
    name: 'the proof-of-delivery intake of the own-fleet app',
    operations: ['SubmitProofOfDelivery'],
    fn: async ({ operation, ...args }) => {
      if (operation && operation !== 'SubmitProofOfDelivery') {
        return { ok: false, message: `IC-LOG-04 has no operation ${operation}` };
      }
      return submitPodAsync(args);
    },
  });
}

/* ======================================= PRD-LOG-018 the KPIs ========================= */

/**
 * BR-LOG-120: the three definitions PRD-LOG-018 proposes for the PRD-RPT-002 catalogue. The
 * formulas are the rule's own words, so PRD-LOG-018 and PRD-RPT-010 show the same figures.
 */
export const LOG_KPI_DEFINITIONS = [
  {
    code: 'LOG.OnTimeRate',
    name: 'On-time rate',
    formula: 'shipments delivered on or before the promised latest date / shipments delivered in the period',
    unit: 'percent',
  },
  {
    code: 'LOG.DeliverySuccessRate',
    name: 'Delivery success rate',
    formula: 'shipments delivered or collected / shipments that ended delivered, collected, returned to sender or lost in the period',
    unit: 'percent',
  },
  {
    code: 'LOG.AverageTransitTime',
    name: 'Average transit time',
    formula: 'mean of DeliveryDateUtc - ShippedDateUtc',
    unit: 'days',
  },
];

/**
 * AC-LOG-018-01-05: the definitions are present as Draft entries with code, formula and owner.
 * The catalogue itself belongs to PRD-RPT-002, which is not built in this wave, so the entries
 * are written for it to adopt and the answer says plainly that no catalogue host answered.
 */
export async function installKpiDefinitionsAsync({ storeId = 1 } = {}) {
  const [catalogue] = providers('PRD-RPT-002 KPI catalogue');
  const entries = [];
  for (const definition of LOG_KPI_DEFINITIONS) {
    const existing = await kpiRepo().getOneAsync((k) => k.code === definition.code
      && Number(k.storeId ?? storeId) === Number(storeId));
    const row = {
      ...definition,
      status: 'Draft',
      owner: 'PRD-LOG-018',
      catalogueOwner: 'PRD-RPT-002',
      storeId: Number(storeId),
    };
    // eslint-disable-next-line no-await-in-loop
    entries.push(existing
      ? await kpiRepo().updateAsync({ ...existing, ...row })
      : await kpiRepo().insertAsync({ ...row, createdOnUtc: now() }));
  }
  if (catalogue) {
    await catalogue.fn({
      operation: 'LoadDefinitions', definitions: entries, owner: 'PRD-LOG-018', storeId,
    }).catch(() => null);
  }
  return {
    ok: true,
    definitions: entries,
    status: 'Draft',
    owner: 'PRD-LOG-018',
    catalogueHostInstalled: Boolean(catalogue),
    loadedBy: 'PRD-RPT-002',
    rule: 'BR-LOG-120',
    label: LOG018_LABEL,
  };
}

/**
 * Applying a configuration pack re-seeds the store, so the entries written at installation are
 * gone afterwards. The definitions are therefore written again the first time anything reads
 * them, which keeps installation idempotent and the catalogue always present.
 */
export async function ensureKpiDefinitionsAsync({ storeId = 1 } = {}) {
  const rows = await kpiRepo().getAllAsync((k) => Number(k.storeId ?? storeId) === Number(storeId)
    && k.owner === 'PRD-LOG-018');
  if (rows.length >= LOG_KPI_DEFINITIONS.length) return rows;
  await installKpiDefinitionsAsync({ storeId });
  return kpiRepo().getAllAsync((k) => Number(k.storeId ?? storeId) === Number(storeId));
}

export async function kpiDefinitionsAsync({ storeId = 1 } = {}) {
  await ensureKpiDefinitionsAsync({ storeId });
  return kpiRepo().getAllAsync((k) => Number(k.storeId ?? storeId) === Number(storeId));
}

const dayOf = (value) => (value ? String(value).slice(0, 10) : null);

/** The shipments of the period, with the fields the three figures need. */
async function periodShipmentsAsync({
  from = null, to = null, serviceLevel = null, carrier = null, area = null, storeId = 1,
}) {
  const shipments = await repository('Shipment')
    .getAllAsync((s) => Number(s.storeId ?? storeId) === Number(storeId));
  const rows = [];
  for (const shipment of shipments) {
    const delivered = shipment.deliveryDateUtc ?? shipment.deliveredDateUtc
      ?? shipment.deliveredOnUtc ?? null;
    // eslint-disable-next-line no-await-in-loop
    const order = await repository('Order').getByIdAsync(Number(shipment.orderId));
    // eslint-disable-next-line no-await-in-loop
    const quote = await repository('OrderDeliveryQuote')
      .getOneAsync((q) => Number(q.orderId) === Number(shipment.orderId));
    // eslint-disable-next-line no-await-in-loop
    const level = quote?.shippingMethodId
      ? await repository('ServiceLevel')
        .getOneAsync((l) => Number(l.shippingMethodId) === Number(quote.shippingMethodId))
      : null;
    // eslint-disable-next-line no-await-in-loop
    const outcome = await repository('DeliveryException')
      .getOneAsync((e) => Number(e.shipmentId) === Number(shipment.id)
        && ['Lost', 'ReturnedToSender'].includes(e.outcome ?? ''));
    const row = {
      shipmentId: shipment.id,
      serviceLevel: level?.name ?? level?.code ?? null,
      carrier: shipment.carrier ?? null,
      area: order?.shippingAddress?.city ?? order?.shippingAddress?.county ?? null,
      shippedOn: dayOf(shipment.shippedDateUtc ?? shipment.shippedOnUtc),
      deliveredOn: dayOf(delivered),
      collected: Boolean(shipment.collectedOnUtc),
      promisedLatest: dayOf(quote?.promisedLatest ?? quote?.latest ?? shipment.promisedLatestDateUtc),
      endedOutcome: outcome?.outcome ?? null,
      transitDays: delivered && (shipment.shippedDateUtc ?? shipment.shippedOnUtc)
        ? (new Date(delivered) - new Date(shipment.shippedDateUtc ?? shipment.shippedOnUtc))
          / (24 * 60 * 60 * 1000)
        : null,
    };
    const endedOn = row.deliveredOn ?? dayOf(outcome?.closedOnUtc ?? outcome?.openedOnUtc);
    if (from && (!endedOn || endedOn < dayOf(from))) continue;
    if (to && (!endedOn || endedOn > dayOf(to))) continue;
    if (serviceLevel && row.serviceLevel !== serviceLevel) continue;
    if (carrier && row.carrier !== carrier) continue;
    if (area && row.area !== area) continue;
    rows.push(row);
  }
  return rows;
}

/**
 * AC-LOG-018-01-01..01-04: the dashboard. One read, three figures, the same filters, and the
 * definitions of the active catalogue where PRD-RPT-002 is installed.
 */
export async function kpiDashboardAsync({
  from = null, to = null, serviceLevel = null, carrier = null, area = null,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(REPORTS_PERMISSION, customer)) {
    return {
      ok: false, denied: true, permission: REPORTS_PERMISSION, message: 'You do not have the permission for this.',
    };
  }
  await ensureKpiDefinitionsAsync({ storeId });
  const rows = await periodShipmentsAsync({
    from, to, serviceLevel, carrier, area, storeId,
  });
  const [catalogue] = providers('PRD-RPT-002 KPI catalogue');
  const definitions = catalogue
    ? (await catalogue.fn({ operation: 'GetDefinitions', owner: 'PRD-LOG-018', storeId })
      .catch(() => null))?.definitions ?? LOG_KPI_DEFINITIONS
    : LOG_KPI_DEFINITIONS;

  const deliveredRows = rows.filter((r) => r.deliveredOn || r.collected);
  const withPromise = deliveredRows.filter((r) => r.promisedLatest);
  const onTime = withPromise.filter((r) => String(r.deliveredOn) <= String(r.promisedLatest));
  const ended = rows.filter((r) => r.deliveredOn || r.collected
    || ['Lost', 'ReturnedToSender'].includes(r.endedOutcome ?? ''));
  const transit = deliveredRows.filter((r) => r.transitDays !== null);

  const percent = (part, whole) => (whole === 0 ? null : Number(((part / whole) * 100).toFixed(1)));
  const group = (key) => {
    const out = {};
    for (const row of deliveredRows) {
      const value = row[key] ?? 'not stated';
      out[value] = out[value] ?? { delivered: 0, onTime: 0, promised: 0 };
      out[value].delivered += 1;
      if (row.promisedLatest) {
        out[value].promised += 1;
        if (String(row.deliveredOn) <= String(row.promisedLatest)) out[value].onTime += 1;
      }
    }
    return Object.entries(out).map(([value, counts]) => ({
      value,
      ...counts,
      onTimeRate: percent(counts.onTime, counts.promised),
    }));
  };

  return {
    ok: true,
    period: { from, to },
    filters: { serviceLevel, carrier, area },
    shipments: rows.length,
    onTimeRate: {
      value: percent(onTime.length, withPromise.length),
      delivered: withPromise.length,
      onTime: onTime.length,
      withoutPromise: deliveredRows.length - withPromise.length,
      code: 'LOG.OnTimeRate',
    },
    deliverySuccessRate: {
      value: percent(deliveredRows.length, ended.length),
      succeeded: deliveredRows.length,
      ended: ended.length,
      code: 'LOG.DeliverySuccessRate',
    },
    averageTransitTime: {
      value: transit.length === 0
        ? null
        : Number((transit.reduce((sum, r) => sum + r.transitDays, 0) / transit.length).toFixed(2)),
      unit: 'days',
      counted: transit.length,
      code: 'LOG.AverageTransitTime',
    },
    byServiceLevel: group('serviceLevel'),
    byCarrier: group('carrier'),
    byArea: group('area'),
    definitionsFrom: catalogue
      ? 'the active PRD-RPT-002 KPI catalogue'
      : 'the BR-LOG-120 definitions, because PRD-RPT-002 is not installed in this wave',
    catalogueHostInstalled: Boolean(catalogue),
    definitions,
    sameFiguresAs: 'PRD-RPT-010',
    rule: 'BR-LOG-120',
    label: LOG018_LABEL,
  };
}
