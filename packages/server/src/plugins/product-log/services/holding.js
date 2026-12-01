// PRD-LOG-017 Holding charges and pre-dispatch changes (conditions: HOLD-BILL), and PRD-LOG-016
// cross-border shipping and PRD-LOG-019 specialised logistics.
//
// BR-LOG-110: an address or instruction change is allowed only while nothing is dispatched, no
// carrier booking is Booked and the client's change window is open; the change is re-checked for
// serviceability (LOG-004) and fee (LOG-002).
// BR-LOG-111: the free storage days start at Shipment.ReadyForPickupDateUtc; after them a daily
// charge accrues until collection, return or waiver. Free days and the daily charge are settings
// per client or outlet, and the specification states no values for them.
// Decision HOLD-BILL is open: how the charge is billed and paid is not decided, so the prototype
// records the charge on the parcel and takes it at the counter as the PRD proposes, labelled.
// BR-LOG-150: an international postal parcel cannot be dispatched while its customs declaration
// is not Accepted.
// BR-LOG-040: only carriers flagged for the handling a product needs are eligible (LOG-019).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { isServiceableAsync } from './coverage.js';
import { quoteFeeAsync } from './fees.js';
import { outletExtensionAsync } from './outlets.js';
import { capabilityOfAsync, carriersAsync } from './carriers.js';
import { recordIncidentAsync, EXCEPTION_PERMISSION } from './exceptions.js';

const parcelRepo = () => repository('OutletParcel');
const requestRepo = () => repository('AddressChangeRequest');
const declarationRepo = () => repository('CustomsDeclaration');
const now = () => new Date().toISOString();
const DAY = 24 * 60 * 60 * 1000;

export const HOLD_BILL_LABEL = 'Prototype default - decision HOLD-BILL pending';
export const PARCEL_STATE = {
  AtOutlet: 'AtOutlet',
  Chargeable: 'Chargeable',
  Collected: 'Collected',
  Uncollected: 'Uncollected',
  Returned: 'Returned',
};
export const DECLARATION_STATE = {
  Draft: 'Draft', Submitted: 'Submitted', Accepted: 'Accepted', Rejected: 'Rejected',
};

const denied = (permission) => ({
  ok: false,
  denied: true,
  permission,
  message: `Access denied: ${permission} is required.`,
  nothingChanged: true,
});

/* ============================================ LOG-017 the address change ===== */

/** AC-LOG-017-01-01 to 01-03: the shopper's own change, while it is still possible. */
export async function requestAddressChangeAsync({
  orderId, newAddress = null, newInstructions = null, customer = null, storeId = 1,
}) {
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order', nothingChanged: true };
  if (customer?.id && Number(order.customerId) !== Number(customer.id)) {
    return { ok: false, message: 'that order belongs to another customer', nothingChanged: true };
  }
  const shipments = await repository('Shipment').getAllAsync((s) => Number(s.orderId) === Number(order.id));
  const dispatched = shipments.some((s) => s.shippedDateUtc || s.readyForPickupDateUtc || s.shippedOnUtc);
  const booked = await repository('CarrierBooking').getOneAsync((b) => shipments
    .some((s) => Number(s.id) === Number(b.shipmentId)) && b.status === 'Booked');
  const windowHours = await getSettingAsync('log.addresschangewindowhours', storeId);
  const windowStated = windowHours !== undefined && windowHours !== null;
  const placedAt = order.createdOnUtc ? new Date(order.createdOnUtc) : new Date();
  const windowOpen = windowStated
    ? (Date.now() - placedAt.getTime()) / (60 * 60 * 1000) <= Number(windowHours)
    : true;
  if (dispatched || booked || !windowOpen) {
    return {
      ok: false,
      offered: false,
      messageKey: 'Log.AddressChangeNotAllowed',
      message: resource('Log.AddressChangeNotAllowed'),
      reason: dispatched
        ? 'a parcel of this order is already on its way'
        : (booked ? 'a carrier booking is active' : 'the change window has closed'),
      windowStated,
      setting: 'log.addresschangewindowhours',
      nothingChanged: true,
      rule: 'BR-LOG-110',
    };
  }
  if (newAddress) {
    const serviceable = await isServiceableAsync({
      address: newAddress, vendorIds: order.vendorId ? [order.vendorId] : [], storeId,
    });
    if (serviceable.serviceable !== true) {
      return {
        ok: false,
        messageKey: serviceable.messageKey,
        message: serviceable.reason,
        nothingChanged: true,
        rule: 'BR-LOG-020',
      };
    }
    const quote = await repository('OrderDeliveryQuote')
      .getOneAsync((q) => Number(q.orderId) === Number(order.id));
    if (quote?.shippingMethodId) {
      const priced = await quoteFeeAsync({
        shippingMethodId: quote.shippingMethodId, address: newAddress, storeId,
      });
      if (priced.offered === true && Number(priced.fee) !== Number(quote.fee ?? priced.fee)) {
        return {
          ok: false,
          messageKey: 'Log.AddressChangeFeeDiffers',
          message: resource('Log.AddressChangeFeeDiffers'),
          feeNow: quote.fee ?? null,
          feeThen: priced.fee,
          nothingChanged: true,
          rule: 'BR-LOG-110',
        };
      }
    }
  }
  const request = await requestRepo().insertAsync({
    orderId: Number(order.id),
    newAddress,
    newInstructions,
    status: 'Applied',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  const before = { shippingAddress: order.shippingAddress ?? null, deliveryInstructions: order.deliveryInstructions ?? null };
  await repository('Order').updateAsync({
    ...order,
    shippingAddress: newAddress ?? order.shippingAddress,
    deliveryInstructions: newInstructions ?? order.deliveryInstructions,
  });
  await auditAsync({
    event: 'AUD-LOG-008',
    area: 'LOG',
    feature: 'PRD-LOG-017',
    entity: 'Order',
    entityId: order.id,
    actor: customer?.email ?? null,
    storeId,
    before,
    after: {
      shippingAddress: newAddress ?? before.shippingAddress,
      deliveryInstructions: newInstructions ?? before.deliveryInstructions,
      requestId: request.id,
    },
  });
  return {
    ok: true, request, applied: true, feeUnchanged: true, rule: 'BR-LOG-110',
  };
}

/** AC-LOG-017-01-04: the filter on the native order-address edit while a booking is active. */
export function registerAddressFilter() {
  return registerProvider('BR-LOG-160 action filter', {
    area: 'LOG',
    feature: 'PRD-LOG-017',
    name: 'the action filter on the native order-address edit',
    kind: 'action-filter',
    fn: async ({ action, orderId = null }) => {
      if (action !== 'AddressEdit') return { allowed: true };
      if (orderId === null) return { allowed: true };
      const shipments = await repository('Shipment')
        .getAllAsync((s) => Number(s.orderId) === Number(orderId));
      const booked = await repository('CarrierBooking').getOneAsync((b) => shipments
        .some((s) => Number(s.id) === Number(b.shipmentId)) && b.status === 'Booked');
      if (!booked) return { allowed: true };
      return {
        allowed: false,
        messageKey: 'Log.ShipmentLocked',
        message: resource('Log.ShipmentLocked'),
        bookingId: booked.id,
        rule: 'BR-LOG-160',
      };
    },
  });
}

/* ============================================ LOG-017 the holding charge ===== */

/** AC-LOG-017-02-01: the parcel at the outlet, with the charge that accrues after the free days. */
export async function parcelAtOutletAsync({
  shipmentId, pickupPointId = null, readyOnUtc = null, storeId = 1,
}) {
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment' };
  const order = await repository('Order').getByIdAsync(Number(shipment.orderId));
  const outletId = pickupPointId ?? order?.pickupPointId ?? null;
  const existing = await parcelRepo().getOneAsync((p) => Number(p.shipmentId) === Number(shipmentId));
  const row = {
    shipmentId: Number(shipmentId),
    storePickupPointId: outletId === null ? null : Number(outletId),
    status: PARCEL_STATE.AtOutlet,
    // the counter registers the parcel with the day it actually arrived, which is the day the
    // ReadyForPickup action set where the two agree
    readyOnUtc: readyOnUtc ?? existing?.readyOnUtc ?? shipment.readyForPickupDateUtc ?? now(),
    chargeAccrued: existing?.chargeAccrued ?? 0,
    chargeStatus: existing?.chargeStatus ?? null,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await parcelRepo().updateAsync({ ...existing, ...row })
    : await parcelRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, parcel: saved, label: HOLD_BILL_LABEL };
}

async function chargeTermsAsync({ pickupPointId, storeId = 1 }) {
  const extension = pickupPointId === null ? null : await outletExtensionAsync(pickupPointId);
  const freeDays = extension?.freeStorageDays
    ?? await getSettingAsync('log.freestoragedays', storeId);
  const dailyCharge = extension?.dailyCharge
    ?? await getSettingAsync('log.dailystoragecharge', storeId);
  return {
    freeDays: freeDays === undefined || freeDays === null ? null : Number(freeDays),
    dailyCharge: dailyCharge === undefined || dailyCharge === null ? null : Number(dailyCharge),
    stated: {
      freeDays: freeDays !== undefined && freeDays !== null,
      dailyCharge: dailyCharge !== undefined && dailyCharge !== null,
    },
    from: extension?.freeStorageDays !== undefined && extension?.freeStorageDays !== null
      ? 'the outlet'
      : 'the client settings',
    settings: ['log.freestoragedays', 'log.dailystoragecharge'],
  };
}

/** AC-LOG-017-02-01: what is due now, and the message the buyer sees. */
export async function holdingChargeAsync({ shipmentId, at = null, storeId = 1 }) {
  const parcel = await parcelRepo().getOneAsync((p) => Number(p.shipmentId) === Number(shipmentId));
  if (!parcel) return { ok: false, message: 'this parcel is not at an outlet' };
  const terms = await chargeTermsAsync({ pickupPointId: parcel.storePickupPointId, storeId });
  const when = at ? new Date(at) : new Date();
  const ready = new Date(parcel.readyOnUtc);
  const days = Math.max(0, Math.floor((when - ready) / DAY));
  if (terms.freeDays === null || terms.dailyCharge === null) {
    return {
      ok: true,
      accrued: 0,
      chargeable: false,
      daysAtOutlet: days,
      terms,
      note: 'the free storage days and the daily charge are settings with no value stated in the specification',
      label: HOLD_BILL_LABEL,
    };
  }
  const chargeableDays = Math.max(0, days - terms.freeDays);
  const accrued = parcel.chargeStatus === 'paid' || parcel.chargeStatus === 'waived'
    ? Number(parcel.chargeAccrued ?? 0)
    : Number((chargeableDays * terms.dailyCharge).toFixed(2));
  const saved = await parcelRepo().updateAsync({
    ...parcel,
    chargeAccrued: accrued,
    status: accrued > 0 && !parcel.chargeStatus ? PARCEL_STATE.Chargeable : parcel.status,
  });
  return {
    ok: true,
    accrued,
    chargeable: accrued > 0,
    daysAtOutlet: days,
    chargeableDays,
    terms,
    parcel: saved,
    accrualStopped: Boolean(parcel.chargeStatus),
    messageKey: accrued > 0 ? 'Log.HoldingCharge' : null,
    message: accrued > 0 ? resource('Log.HoldingCharge', { 0: accrued }) : null,
    shownIn: ['the order page', 'the PRD-TRK-012 reminders'],
    label: HOLD_BILL_LABEL,
    rule: 'BR-LOG-111',
  };
}

/**
 * AC-LOG-017-02-02 and 02-03: the charge is recorded paid with its receipt, or waived with a
 * reason, before the parcel is handed over; the accrual stops at that moment.
 */
export async function recordHoldingChargeAsync({
  shipmentId, outcome, receiptReference = null, reason = null, customer = null, storeId = 1,
}) {
  if (!['paid', 'waived'].includes(outcome)) {
    return { ok: false, message: 'the charge is recorded paid or waived', nothingChanged: true };
  }
  if (outcome === 'waived' && !await authorizeAsync(EXCEPTION_PERMISSION, customer)) {
    return denied(EXCEPTION_PERMISSION);
  }
  if (outcome === 'waived' && !reason) {
    return { ok: false, message: 'a waiver carries a reason', nothingChanged: true };
  }
  if (outcome === 'paid' && !receiptReference) {
    return { ok: false, message: 'a payment carries its receipt reference', nothingChanged: true };
  }
  const parcel = await parcelRepo().getOneAsync((p) => Number(p.shipmentId) === Number(shipmentId));
  if (!parcel) return { ok: false, message: 'this parcel is not at an outlet', nothingChanged: true };
  const due = await holdingChargeAsync({ shipmentId, storeId });
  const saved = await parcelRepo().updateAsync({
    ...parcel,
    chargeAccrued: outcome === 'waived' ? 0 : Number(due.accrued ?? 0),
    chargeStatus: outcome,
    chargeReceiptReference: receiptReference,
    chargeWaivedBy: outcome === 'waived' ? (customer?.email ?? null) : null,
    chargeWaiverReason: outcome === 'waived' ? reason : null,
    chargeRecordedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-LOG-009',
    area: 'LOG',
    feature: 'PRD-LOG-017',
    entity: 'OutletParcel',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: { chargeAccrued: parcel.chargeAccrued ?? 0, chargeStatus: parcel.chargeStatus ?? null },
    after: {
      amount: saved.chargeAccrued,
      outcome,
      receiptReference: receiptReference ?? null,
      reason: reason ?? null,
    },
  });
  return {
    ok: true,
    parcel: saved,
    handOverAllowed: true,
    accrualStopped: true,
    label: HOLD_BILL_LABEL,
    billedBy: 'decision HOLD-BILL is open: the prototype takes the charge at the counter',
  };
}

/**
 * AC-LOG-017-02-01: the amount due reaches the buyer "on the order page and in TRK-012
 * reminders". PRD-LOG-017 owns the charge (BR-LOG-111), so PRD-TRK-012 asks for it here instead
 * of holding a figure of its own. The specification names no IC contract for this seam, so the
 * provider is registered under its feature name and PRD-TRK-012 falls back to its own setting
 * where PRD-LOG-017 is not installed.
 */
export function registerHoldingChargeProvider() {
  return registerProvider('PRD-LOG-017 holding charge', {
    area: 'LOG',
    feature: 'PRD-LOG-017',
    name: 'the storage charge accrued on a parcel waiting at an outlet',
    fn: async ({ shipmentId, storeId = 1 }) => {
      const due = await holdingChargeAsync({ shipmentId, storeId });
      if (due.ok !== true || due.chargeable !== true) {
        return { chargeable: false, accrued: 0, label: HOLD_BILL_LABEL };
      }
      return {
        chargeable: true,
        accrued: due.accrued,
        perDay: due.terms?.dailyCharge ?? null,
        messageKey: 'Log.HoldingCharge',
        message: due.message,
        label: HOLD_BILL_LABEL,
      };
    },
  });
}

/** AC-LOG-017-02-02: what the counter must do before a chargeable parcel is handed over. */
export async function handOverCheckAsync({ shipmentId, storeId = 1 }) {
  const due = await holdingChargeAsync({ shipmentId, storeId });
  if (due.ok !== true) return { ok: true, allowed: true, reason: 'this parcel carries no charge' };
  if (due.chargeable !== true) return { ok: true, allowed: true, accrued: 0 };
  const parcel = due.parcel;
  const settled = ['paid', 'waived'].includes(parcel.chargeStatus ?? '');
  return {
    ok: true,
    allowed: settled,
    accrued: due.accrued,
    shownToStaff: due.message,
    chargeStatus: parcel.chargeStatus ?? null,
    reason: settled
      ? null
      : 'the charge is recorded as paid, with its receipt, or waived before the parcel is handed over',
    label: HOLD_BILL_LABEL,
  };
}

/** AC-LOG-017-03-01: the daily task that flags an uncollected parcel. */
export async function runUncollectedTaskAsync({ storeId = 1, at = null } = {}) {
  const when = at ? new Date(at) : new Date();
  const parcels = await parcelRepo().getAllAsync((p) => [PARCEL_STATE.AtOutlet, PARCEL_STATE.Chargeable]
    .includes(p.status) && Number(p.storeId ?? storeId) === Number(storeId));
  const { serviceLevelAsync } = await import('../../product-ord/services/service-levels.js');
  const flagged = [];
  const returned = [];
  const returnDelayDays = await getSettingAsync('log.returnafteruncollecteddays', storeId);
  for (const parcel of parcels) {
    // eslint-disable-next-line no-await-in-loop
    const shipment = await repository('Shipment').getByIdAsync(Number(parcel.shipmentId));
    if (!shipment) continue;
    // eslint-disable-next-line no-await-in-loop
    const quote = await repository('OrderDeliveryQuote')
      .getOneAsync((q) => Number(q.orderId) === Number(shipment.orderId));
    // eslint-disable-next-line no-await-in-loop
    const level = quote?.shippingMethodId
      ? await serviceLevelAsync({ shippingMethodId: quote.shippingMethodId, storeId })
      : null;
    const deadline = level?.pickupDeadlineDays ?? null;
    if (deadline === null) continue;
    const days = Math.floor((when - new Date(parcel.readyOnUtc)) / DAY);
    if (days < Number(deadline)) continue;
    // eslint-disable-next-line no-await-in-loop
    const saved = await parcelRepo().updateAsync({
      ...parcel, status: PARCEL_STATE.Uncollected, uncollectedOnUtc: now(),
    });
    flagged.push(saved);
    if (returnDelayDays !== undefined && returnDelayDays !== null
      && days >= Number(deadline) + Number(returnDelayDays)) {
      // eslint-disable-next-line no-await-in-loop
      const incident = await recordIncidentAsync({
        shipmentId: parcel.shipmentId,
        type: 'delayed',
        note: 'uncollected past the pickup deadline: return to sender',
        customer: null,
        actor: 'the uncollected task',
        system: true,
        storeId,
      }).catch(() => null);
      returned.push({ shipmentId: parcel.shipmentId, exceptionId: incident?.exception?.id ?? null });
    }
  }
  return {
    ok: true,
    flagged: flagged.length,
    parcels: flagged,
    returnToSenderOpened: returned,
    deadlineFrom: 'PRD-ORD-011 ServiceLevel.PickupDeadline',
    noticeSentBy: 'PRD-TRK-012',
    returnDelayStated: returnDelayDays !== undefined && returnDelayDays !== null,
    setting: 'log.returnafteruncollecteddays',
    orderFlagAndEscalationBelongTo: 'PRD-ORD-011',
  };
}

export const outletParcelsAsync = ({ storeId = 1, status = null } = {}) => parcelRepo()
  .getAllAsync((p) => Number(p.storeId ?? storeId) === Number(storeId)
    && (status === null || p.status === status));

/* ============================================ LOG-016 the cross-border ======= */

/**
 * IC-LOG-02 carries the cross-border systems: "SubmitCustomsDeclaration / ReceiveResponse (CDS)"
 * and "ReceiveEvents (IPS) / ExchangeData (GMS)". Each is a separate system, so the one contract
 * holds several providers and the caller picks the one that offers the operation it needs.
 */
const crossBorderProvider = (operation) => providers('IC-LOG-02')
  .find((p) => (p.operations ?? []).includes(operation)) ?? null;

/** AC-LOG-016-01-01: the declaration drafted from the order. */
export async function draftDeclarationAsync({ shipmentId, storeId = 1 }) {
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment' };
  const order = await repository('Order').getByIdAsync(Number(shipment.orderId));
  const lines = [];
  for (const line of shipment.items ?? []) {
    // eslint-disable-next-line no-await-in-loop
    const item = await repository('OrderItem').getByIdAsync(Number(line.orderItemId));
    if (!item) continue;
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(Number(item.productId));
    // the customs fields of the product are PRD-CAT-015's trade fields
    const trade = product?.id
      // eslint-disable-next-line no-await-in-loop
      ? await repository('ProductTradeFields').getOneAsync((t) => Number(t.productId) === Number(product.id))
      : null;
    lines.push({
      productName: item.productName,
      quantity: line.quantity ?? item.quantity,
      value: Number(item.unitPrice ?? 0) * Number(line.quantity ?? item.quantity ?? 1),
      hsCode: trade?.hsCode ?? product?.hsCode ?? null,
      countryOfOrigin: trade?.countryOfOrigin ?? product?.countryOfOrigin ?? null,
      weightKg: product?.weightKg ?? null,
    });
  }
  const existing = await declarationRepo()
    .getOneAsync((d) => Number(d.shipmentId) === Number(shipmentId));
  const row = {
    shipmentId: Number(shipmentId),
    orderId: Number(shipment.orderId),
    lines,
    status: DECLARATION_STATE.Draft,
    totalValue: Number(lines.reduce((s, l) => s + Number(l.value ?? 0), 0).toFixed(2)),
    currency: order?.currency ?? null,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await declarationRepo().updateAsync({ ...existing, ...row })
    : await declarationRepo().insertAsync({ ...row, createdOnUtc: now() });
  return {
    ok: true,
    declaration: saved,
    fieldsFrom: 'the order and the PRD-CAT-015 trade fields of each product',
    note: 'the field set of the customs system is not stated in the specification (CDS specification)',
  };
}

/** AC-LOG-016-01-02: the declaration submitted to the customs system, through its mock. */
export async function submitDeclarationAsync({
  declarationId, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Logistics.Core.Operations.CreateEditDelete', customer)) {
    return denied('Logistics.Core.Operations.CreateEditDelete');
  }
  const declaration = await declarationRepo().getByIdAsync(Number(declarationId));
  if (!declaration) return { ok: false, message: 'no such declaration', nothingChanged: true };
  const cds = crossBorderProvider('SubmitCustomsDeclaration');
  if (!cds) {
    return {
      ok: false,
      message: 'no customs system is integrated, so the declaration stays a draft',
      declaration,
      integrated: false,
    };
  }
  const answer = await cds.fn({ operation: 'SubmitCustomsDeclaration', declaration, storeId })
    .catch((err) => ({ ok: false, message: err.message }));
  const accepted = answer?.accepted === true;
  const saved = await declarationRepo().updateAsync({
    ...declaration,
    status: accepted ? DECLARATION_STATE.Accepted : DECLARATION_STATE.Rejected,
    cdsReference: answer?.reference ?? null,
    response: answer ?? null,
    submittedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-LOG-013',
    area: 'LOG',
    feature: 'PRD-LOG-016',
    entity: 'CustomsDeclaration',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    outcome: accepted ? undefined : 'rejected',
    after: {
      status: saved.status, cdsReference: saved.cdsReference, reasons: answer?.reasons ?? null,
    },
  });
  return {
    ok: true,
    declaration: saved,
    accepted,
    reasons: answer?.reasons ?? [],
    integrated: true,
  };
}

/** AC-LOG-016-01-03 and BR-LOG-150: dispatch is refused while the declaration is not Accepted. */
export async function customsGateAsync({ shipmentId, storeId = 1 }) {
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { allowed: true };
  if (shipment.international !== true) return { allowed: true, international: false };
  const declaration = await declarationRepo()
    .getOneAsync((d) => Number(d.shipmentId) === Number(shipmentId));
  const cds = crossBorderProvider('SubmitCustomsDeclaration');
  if (!cds) {
    return {
      allowed: true,
      integrated: false,
      note: 'no customs system is integrated, so the rule does not apply (BR-LOG-150)',
    };
  }
  if (declaration?.status === DECLARATION_STATE.Accepted) return { allowed: true, integrated: true };
  return {
    allowed: false,
    messageKey: 'Log.CustomsNotAccepted',
    message: resource('Log.CustomsNotAccepted'),
    status: declaration?.status ?? 'no declaration',
    rule: 'BR-LOG-150',
    storeId,
  };
}

/** AC-LOG-016-02-01 and 04-01: the events of the international post system reach the hub. */
export async function submitIpsEventsAsync({ events = [], storeId = 1 }) {
  const { submitEventsAsync, ensureHubInstalledAsync } = await import('../../product-trk/services/event-hub.js');
  await ensureHubInstalledAsync();
  const source = await repository('TrackingSource').getOneAsync((s) => s.code === 'postglobal');
  const submitted = await submitEventsAsync({
    sourceCode: 'postglobal',
    credentials: source?.credentialsRef ?? null,
    events,
    actor: 'IPS',
  });
  const rejected = (submitted.results ?? []).filter((r) => r.status === 'Rejected');
  return {
    ok: submitted.ok !== false,
    accepted: submitted.accepted ?? 0,
    mappedThrough: 'the PostGlobal mapping table of PRD-TRK-002',
    unmappedGoTo: 'the PRD-TRK-002 review queue',
    rejected: rejected.length,
    storeId,
  };
}

/** AC-LOG-016-03-01: the GMS exchange, logged with its result. */
export async function runGmsExchangeAsync({ customer = null, storeId = 1 }) {
  if (!await authorizeAsync('Logistics.Core.Operations.CreateEditDelete', customer)) {
    return denied('Logistics.Core.Operations.CreateEditDelete');
  }
  const gms = crossBorderProvider('ExchangeData');
  if (!gms) {
    const logged = await repository('IntegrationRun').insertAsync({
      system: 'GMS',
      feature: 'PRD-LOG-016',
      status: 'NotIntegrated',
      note: 'no GMS interface is integrated',
      atUtc: now(),
      storeId: Number(storeId),
    });
    return { ok: false, integrated: false, run: logged };
  }
  const answer = await gms.fn({ operation: 'ExchangeData', storeId })
    .catch((err) => ({ ok: false, message: err.message }));
  const logged = await repository('IntegrationRun').insertAsync({
    system: 'GMS',
    feature: 'PRD-LOG-016',
    status: answer?.ok === false ? 'Failed' : 'Completed',
    sent: answer?.sent ?? null,
    received: answer?.received ?? null,
    note: answer?.message ?? null,
    atUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: answer?.ok !== false,
    integrated: true,
    run: logged,
    dataSet: 'the data set the GMS interface specification defines (not stated in the kit)',
  };
}

/** AC-LOG-016-05-01: the duty amount, where an integrated system returns one. */
export async function dutyForOrderAsync({ orderId, storeId = 1 }) {
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  // the kit states no contract for a duty lookup (AC-LOG-016-05-01 says only "an integrated
  // system"), so the seam is registered under its feature instead of an interface id
  const [duty] = providers('PRD-LOG-016 duty lookup');
  if (!duty) {
    return {
      ok: true, shown: false, reason: 'no system returns duties for this destination', amount: null,
    };
  }
  const answer = await duty.fn({ operation: 'GetDuty', order, storeId })
    .catch(() => null);
  if (!answer || answer.amount === null || answer.amount === undefined) {
    return { ok: true, shown: false, amount: null, reason: 'no duty was returned' };
  }
  return {
    ok: true,
    shown: true,
    amount: Number(answer.amount),
    currency: answer.currency ?? order.currency ?? null,
    source: answer.source ?? (duty.systemName ?? duty.name),
    shownIn: ['the order page', 'the tracking page'],
  };
}

export const declarationsAsync = ({ storeId = 1, status = null } = {}) => declarationRepo()
  .getAllAsync((d) => Number(d.storeId ?? storeId) === Number(storeId)
    && (status === null || d.status === status));

/* ============================================ LOG-019 the special handling === */

/** AC-LOG-019-01-01 and 02-01: only carriers flagged for the handling a product needs. */
export async function eligibleCarriersAsync({
  productIds = [], storeId = 1,
}) {
  const needs = { coldChain: false, hazardClasses: [] };
  for (const productId of productIds) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(Number(productId));
    if (!product) continue;
    const specifications = product.specifications ?? {};
    if (specifications['Cold chain'] === 'yes' || product.coldChain === true) needs.coldChain = true;
    const hazard = specifications.Hazardous ?? product.hazardClass ?? null;
    if (hazard && hazard !== 'no') needs.hazardClasses.push(String(hazard));
  }
  const carriers = await carriersAsync({ storeId });
  const eligible = [];
  const refused = [];
  for (const carrier of carriers) {
    const reasons = [];
    if (needs.coldChain && carrier.isColdChain !== true) reasons.push('this carrier is not cold-chain capable');
    for (const hazard of needs.hazardClasses) {
      if (!(carrier.hazardClasses ?? []).includes(hazard)) {
        reasons.push(`this carrier is not certified for hazard class ${hazard}`);
      }
    }
    if (reasons.length === 0) eligible.push(carrier.systemName);
    else refused.push({ carrier: carrier.systemName, reasons });
  }
  return {
    ok: true, needs, eligible, refused, rule: 'BR-LOG-040',
  };
}

export async function setCarrierHandlingAsync({
  systemName, isColdChain = null, hazardClasses = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Configuration.ManageShippingSettings', customer)) {
    return denied('Configuration.ManageShippingSettings');
  }
  await carriersAsync({ storeId });
  const carrier = await repository('Carrier').getOneAsync((c) => c.systemName === systemName);
  if (!carrier) return { ok: false, message: 'no such carrier', nothingChanged: true };
  const saved = await repository('Carrier').updateAsync({
    ...carrier,
    isColdChain: isColdChain === null ? carrier.isColdChain ?? false : isColdChain === true,
    hazardClasses: hazardClasses === null ? carrier.hazardClasses ?? [] : hazardClasses,
  });
  return { ok: true, carrier: saved };
}

/** AC-LOG-019-01-02: an out-of-range telemetry reading opens an incident for review. */
export async function telemetryReadingAsync({
  shipmentId, reading, range = null, customer = null, storeId = 1,
}) {
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment' };
  const low = range?.low ?? await getSettingAsync('log.coldchainlow', storeId);
  const high = range?.high ?? await getSettingAsync('log.coldchainhigh', storeId);
  const stated = low !== undefined && low !== null && high !== undefined && high !== null;
  if (!stated) {
    return {
      ok: true,
      inRange: null,
      note: 'the cold-chain range is a setting with no value stated in the specification',
      settings: ['log.coldchainlow', 'log.coldchainhigh'],
    };
  }
  const inRange = Number(reading) >= Number(low) && Number(reading) <= Number(high);
  if (inRange) return { ok: true, inRange: true, reading: Number(reading) };
  const { submitEventsAsync, ensureHubInstalledAsync } = await import('../../product-trk/services/event-hub.js');
  await ensureHubInstalledAsync();
  const source = await repository('TrackingSource').getOneAsync((s) => s.code === 'carrier-api');
  await submitEventsAsync({
    sourceCode: 'carrier-api',
    credentials: source?.credentialsRef ?? null,
    events: [{
      reference: shipment.trackingNumber,
      code: 'exception',
      note: `the reading ${reading} is outside ${low} to ${high}`,
      occurredOnUtc: now(),
    }],
    actor: 'telemetry',
  });
  const incident = await recordIncidentAsync({
    shipmentId,
    type: 'damaged',
    note: `an out-of-range reading of ${reading} was received`,
    customer,
    actor: 'telemetry',
    storeId,
  });
  return {
    ok: true,
    inRange: false,
    reading: Number(reading),
    range: { low: Number(low), high: Number(high) },
    exceptionEvent: 'PRD-TRK-002',
    incident: incident.exception ?? null,
    openedForReview: incident.ok === true,
  };
}

/** AC-LOG-019-02-01: dispatch waits for the documents a hazard class needs. */
export async function hazardDocumentGateAsync({ shipmentId, storeId = 1 }) {
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { allowed: true };
  const productIds = [];
  for (const line of shipment.items ?? []) {
    // eslint-disable-next-line no-await-in-loop
    const item = await repository('OrderItem').getByIdAsync(Number(line.orderItemId));
    if (item) productIds.push(item.productId);
  }
  const { needs } = await eligibleCarriersAsync({ productIds, storeId });
  if (needs.hazardClasses.length === 0) return { allowed: true, hazardous: false };
  const attached = (shipment.documentDownloadIds ?? []).length > 0;
  return {
    allowed: attached,
    hazardous: true,
    hazardClasses: needs.hazardClasses,
    reason: attached ? null : 'the documents the hazard class needs are not attached to the shipment',
    rule: 'BR-LOG-040',
  };
}
