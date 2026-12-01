// PRD-EGV-004 Document delivery.
//
// Spec: docs/prd/modules/PRD-EGV.md section 7.4; BR-EGV-008; SM-EGV-01 (Issued to Closed).
//
// The delivery itself is native: the shipping step offers the delivery methods and pickup points
// allowed for the service, the shipment is a native Shipment created through the one
// IShipmentService owner, and ReadyForPickupAsync and DeliverAsync are the native actions. EGV
// adds the hand-over step, the guard (a provider to the ORD-010 host) and the identity check.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { createShipmentForItemsAsync } from '../../product-log/services/shipments.js';
import { processShipmentActionAsync } from '../../product-chk/services/validation.js';
import { trackAsync } from '../../product-trk/services/tracking.js';
import { featureEnabledAsync, featureOff } from './catalogue.js';
import {
  APPLICATION_STATE, applicationByItemAsync, recordHistoryAsync, transitionAsync,
} from './applications.js';

const now = () => new Date().toISOString();
const applicationRepo = () => repository('ServiceApplication');
const productRepo = () => repository('Product');

export const APPLICATIONS_MANAGE = 'EGov.Applications.CreateEditDelete';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/**
 * AC-EGV-004-01-01: the shipping step of an e-Government order offers the delivery methods and the
 * pickup points the service allows, with the fee from LOG-002.
 */
export async function deliveryOptionsAsync({ productId, storeId = 1 }) {
  if (!await featureEnabledAsync('PRD-EGV-004', storeId)) return featureOff('PRD-EGV-004');
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product || product.egvService !== true) return { ok: false, message: 'no such service' };
  if (product.isShipEnabled !== true) {
    return {
      ok: true,
      physicalOutput: false,
      deliveryMethods: [],
      pickupPoints: [],
      note: 'this service has no physical output, so the native shipping step is not shown',
    };
  }
  const allowed = product.deliveryOptions ?? [];
  const methods = (await repository('ShippingMethod').getAllAsync())
    .filter((m) => allowed.length === 0 || allowed.includes(m.name) || allowed.includes(m.systemName));
  const points = (await repository('StorePickupPoint').getAllAsync())
    .filter((p) => allowed.length === 0 || allowed.includes(p.name));
  const fees = [];
  for (const method of methods) {
    // the fee is LOG-002's, read through its own service
    // eslint-disable-next-line no-await-in-loop
    const fee = await repository('DeliveryFee').getOneAsync(
      (f) => f.shippingMethod === method.name || f.shippingMethodSystemName === method.systemName,
    );
    fees.push({ method: method.name, fee: fee ? Number(fee.amount ?? fee.fee ?? 0) : null, feeFrom: 'PRD-LOG-002' });
  }
  return {
    ok: true,
    physicalOutput: true,
    deliveryMethods: methods.map((m) => ({ id: m.id, name: m.name })),
    pickupPoints: points.map((p) => ({ id: p.id, name: p.name, provider: 'Pickup.PickupInStore' })),
    fees,
    step: 'the native shipping step',
  };
}

/**
 * AC-EGV-004-02-01: hand over for delivery. The shipment is created through the one
 * IShipmentService owner with the tracking number from LOG, and the hand-over is in the history.
 */
export async function handOverForDeliveryAsync({
  applicationId, trackingNumber = null, carrier = null, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-EGV-004', storeId)) return featureOff('PRD-EGV-004');
  if (!await authorizeAsync(APPLICATIONS_MANAGE, customer)) return denied(APPLICATIONS_MANAGE);
  const application = await applicationRepo().getByIdAsync(Number(applicationId));
  if (!application) return { ok: false, message: 'no such application' };
  if (application.status !== APPLICATION_STATE.issued) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Egv.ShipmentNotAllowed',
      message: resource('Egv.ShipmentNotAllowed'),
      status: application.status,
      rule: 'BR-EGV-008',
    };
  }
  // the tracking number is LOG's: the S10 series of the postal pack (LOG-020), else the carrier
  // waybill the caller was given (LOG-021)
  let number = trackingNumber;
  let numberFrom = trackingNumber ? 'PRD-LOG-021 (carrier waybill)' : null;
  if (!number) {
    const { nextS10Async } = await import('../../product-log/services/addresses.js');
    const allocated = await nextS10Async({ actor: customer?.email ?? 'agency officer', storeId });
    if (allocated.ok === true) {
      number = allocated.value ?? null;
      numberFrom = 'PRD-LOG-020 (S10)';
    }
  }
  const created = await createShipmentForItemsAsync({
    orderId: application.orderId,
    items: [{ orderItemId: application.orderItemId, quantity: 1 }],
    trackingNumber: number,
    carrier,
    customer,
    actor: customer?.email ?? 'agency officer',
    storeId,
  });
  if (created.ok !== true) return { ...created, handedOver: false };
  await recordHistoryAsync(application.id, {
    status: application.status,
    note: `handed over for delivery (shipment ${created.shipment?.id ?? '?'}, tracking ${created.shipment?.trackingNumber ?? trackingNumber ?? 'not set'})`,
    by: customer?.email ?? null,
  });
  await auditAsync({
    event: 'AUD-EGV-001',
    area: 'EGV',
    feature: 'PRD-EGV-004',
    entity: 'ServiceApplication',
    entityId: application.id,
    actor: customer?.email ?? null,
    after: { shipmentId: created.shipment?.id ?? null, trackingNumber: created.shipment?.trackingNumber ?? null },
    storeId,
    note: 'handed over for delivery',
  });
  return {
    ok: true,
    handedOver: true,
    shipment: created.shipment,
    trackingNumber: created.shipment?.trackingNumber ?? number ?? null,
    trackingNumberFrom: numberFrom ?? 'PRD-LOG-020 / PRD-LOG-021',
    trackingNumberOwner: 'PRD-LOG-020 / PRD-LOG-021',
  };
}

/** AC-EGV-004-03-01: the citizen sees the tracking number, the status and the TRK-002 events. */
export async function trackingAsync({ applicationId, customer = null, storeId = 1 }) {
  const application = await applicationRepo().getByIdAsync(Number(applicationId));
  if (!application) return { ok: false, message: 'no such application' };
  const own = customer?.id && Number(application.customerId) === Number(customer.id);
  const staff = customer ? await authorizeAsync('EGov.Applications.View', customer) : false;
  if (!own && !staff) return denied('EGov.Applications.View');
  const shipment = await repository('Shipment').getOneAsync(
    (s) => Number(s.orderId) === Number(application.orderId),
  );
  if (!shipment) return { ok: true, shipment: null, events: [] };
  const timeline = shipment.trackingNumber ? await trackAsync(shipment.trackingNumber) : null;
  return {
    ok: true,
    shipment: {
      id: shipment.id,
      trackingNumber: shipment.trackingNumber ?? null,
      status: shipment.deliveryDateUtc
        ? 'Delivered'
        : (shipment.readyForPickupDateUtc ? 'ReadyForPickup' : (shipment.shippedDateUtc ? 'Shipped' : 'Created')),
    },
    events: timeline?.events ?? timeline?.timeline ?? [],
    eventsFrom: 'PRD-TRK-002',
  };
}

/** AC-EGV-004-03-02: the native ReadyForPickupAsync and its native notification. */
export async function markReadyForCollectionAsync({
  shipmentId, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-EGV-004', storeId)) return featureOff('PRD-EGV-004');
  if (!await authorizeAsync('EGov.Appointments.CreateEditDelete', customer)
      && !await authorizeAsync(APPLICATIONS_MANAGE, customer)) {
    return denied('EGov.Appointments.CreateEditDelete');
  }
  const processed = await processShipmentActionAsync({
    action: 'ReadyForPickup', shipmentId: Number(shipmentId), actor: customer?.email ?? 'agent', storeId,
  });
  if (processed.ok !== true) return processed;
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(shipment.orderId));
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    const application = await applicationByItemAsync(item.id);
    if (!application) continue;
    // eslint-disable-next-line no-await-in-loop
    await recordHistoryAsync(application.id, {
      status: application.status, note: 'the document is ready for collection', by: customer?.email ?? null,
    });
  }
  return {
    ok: true,
    action: 'native ReadyForPickupAsync',
    notification: 'ShipmentReadyForPickup.CustomerNotification',
    notificationSent: processed.notified ?? processed.messages ?? true,
    shipmentId: Number(shipmentId),
  };
}

/**
 * AC-EGV-004-03-03: collection or delivery runs the native DeliverAsync, the application becomes
 * Closed and the identity check the service requires is recorded.
 */
export async function confirmDeliveryAsync({
  shipmentId, identityCheck = null, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-EGV-004', storeId)) return featureOff('PRD-EGV-004');
  if (!await authorizeAsync('EGov.Appointments.CreateEditDelete', customer)
      && !await authorizeAsync(APPLICATIONS_MANAGE, customer)) {
    return denied('EGov.Appointments.CreateEditDelete');
  }
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment' };
  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(shipment.orderId));
  const applications = [];
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    const application = await applicationByItemAsync(item.id);
    if (application) applications.push(application);
  }
  const needsCheck = applications.some((a) => a.identityCheckRequired !== false);
  if (needsCheck && !identityCheck) {
    return {
      ok: false,
      refused: true,
      message: 'The recipient identity check the service requires has to be recorded before the document is handed over.',
    };
  }
  const processed = await processShipmentActionAsync({
    action: 'Deliver', shipmentId: Number(shipmentId), actor: customer?.email ?? 'agent', storeId,
  });
  if (processed.ok !== true) return processed;
  const closed = [];
  for (const application of applications) {
    // eslint-disable-next-line no-await-in-loop
    const out = await transitionAsync({
      application,
      to: APPLICATION_STATE.closed,
      reason: 'the document was delivered or collected',
      actor: customer,
      storeId,
      extra: { identityCheck },
    });
    closed.push(out.application.id);
    // eslint-disable-next-line no-await-in-loop
    await auditAsync({
      event: 'AUD-EGV-001',
      area: 'EGV',
      feature: 'PRD-EGV-004',
      entity: 'ServiceApplication',
      entityId: application.id,
      actor: customer?.email ?? null,
      after: { status: APPLICATION_STATE.closed, identityCheck },
      storeId,
      note: 'delivery confirmed with the identity check',
    });
  }
  return {
    ok: true,
    action: 'native DeliverAsync',
    closedApplications: closed,
    identityCheck,
    identityCheckRecorded: Boolean(identityCheck),
  };
}
