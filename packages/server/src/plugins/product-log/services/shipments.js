// PRD-LOG-010 Shipments: several parcels per order, each with its own tracking number and state,
// the shopper's view of them, and the native packing slip.
//
// BR-LOG-001: the shipped, ready-for-pickup and delivered states are set only through
// IOrderProcessingService, which PRD-CHK-003 owns; this module calls it.
// BR-LOG-160: the native admin shipment actions are intercepted - a date correction needs a
// reason (Log.DateEditReasonRequired), is recorded as a correction event in PRD-TRK-002 and is
// audited (AUD-LOG-001).

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { checkShipmentAllowedAsync } from '../../product-ord/services/shipment-guard.js';
import { processShipmentActionAsync } from '../../product-chk/services/validation.js';

const now = () => new Date().toISOString();
export const SHIPMENT_PERMISSION = 'Orders.ShipmentsCreateEditDelete';
export const DATE_FIELDS = ['shippedDateUtc', 'readyForPickupDateUtc', 'deliveryDateUtc'];

/**
 * AC-LOG-010-01-01: a shipment for some of the order's items. What is already in a shipment is
 * not offered again, and the order's shipping status follows from what is left.
 */
export async function createShipmentForItemsAsync({
  orderId, items = [], trackingNumber = null, carrier = null, totalWeight = null,
  customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync(SHIPMENT_PERMISSION, customer)
    && !await authorizeAsync('Logistics.Core.Fulfilment.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: SHIPMENT_PERMISSION,
      message: `Access denied: ${SHIPMENT_PERMISSION} is required.`,
      nothingChanged: true,
    };
  }
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order', nothingChanged: true };
  const who = actor ?? customer?.email ?? 'logistics';
  const open = await unshippedItemsAsync({ orderId });
  const wanted = items.length > 0
    ? items
    : open.items.map((i) => ({ orderItemId: i.orderItemId, quantity: i.remaining }));
  const tooMany = wanted.filter((w) => {
    const row = open.items.find((i) => Number(i.orderItemId) === Number(w.orderItemId));
    return !row || Number(w.quantity) > Number(row.remaining);
  });
  if (tooMany.length > 0) {
    return {
      ok: false,
      message: 'those items are already in a shipment',
      tooMany,
      nothingChanged: true,
    };
  }
  // BR-LOG-003: the guards of the one IShipmentService owner run before the insert
  const allowed = await checkShipmentAllowedAsync({
    order, actor: who, source: 'PRD-LOG-010 shipment',
  });
  if (allowed.ok === false) {
    return {
      ok: false,
      refusedBy: allowed.refusedBy,
      messageKey: allowed.messageKey,
      message: allowed.message,
      nothingSaved: true,
      rule: 'BR-ORD-055',
    };
  }
  const shipment = await repository('Shipment').insertAsync({
    orderId: Number(order.id),
    orderNumber: order.orderNumber,
    trackingNumber,
    carrier,
    items: wanted.map((w) => ({ orderItemId: Number(w.orderItemId), quantity: Number(w.quantity) })),
    totalWeight: totalWeight === null ? null : Number(totalWeight),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  // the native repository raises the entity event on every insert; AC-INT-003-01-03 names it as
  // the one event raised by every path, because ShipmentCreatedEvent is published only by the
  // admin AddShipment action
  const { publishAsync } = await import('../../../core/events.js');
  await publishAsync('EntityInsertedEvent<Shipment>', {
    shipment, shipmentId: shipment.id, orderId: Number(order.id), storeId: Number(storeId),
  });
  return {
    ok: true,
    shipment,
    remainingAfterwards: (await unshippedItemsAsync({ orderId })).items,
    native: 'Shipment with ShipmentItems',
  };
}

/** What of an order is not in a shipment yet. */
export async function unshippedItemsAsync({ orderId }) {
  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(orderId));
  const shipments = await repository('Shipment').getAllAsync((s) => Number(s.orderId) === Number(orderId));
  const inShipments = new Map();
  for (const shipment of shipments) {
    for (const line of shipment.items ?? []) {
      inShipments.set(
        Number(line.orderItemId),
        (inShipments.get(Number(line.orderItemId)) ?? 0) + Number(line.quantity ?? 0),
      );
    }
  }
  const rows = items.map((i) => ({
    orderItemId: i.id,
    productName: i.productName,
    sku: i.sku,
    ordered: Number(i.quantity),
    inShipments: inShipments.get(Number(i.id)) ?? 0,
    remaining: Number(i.quantity) - (inShipments.get(Number(i.id)) ?? 0),
  }));
  return { items: rows.filter((r) => r.remaining > 0), all: rows };
}

/** AC-LOG-010-01-02: the state change itself, always through the one order-processing owner. */
export async function shipAsync({
  shipmentId, action = 'Ship', customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync(SHIPMENT_PERMISSION, customer)
    && !await authorizeAsync('Logistics.Core.Fulfilment.CreateEditDelete', customer)) {
    return {
      ok: false, denied: true, permission: SHIPMENT_PERMISSION, nothingChanged: true,
    };
  }
  return processShipmentActionAsync({
    action, shipmentId, actor: actor ?? customer?.email ?? null, storeId,
  });
}

/**
 * AC-LOG-010-01-03 and BR-LOG-160: the action filter on the native date fields. Without a reason
 * nothing is saved; with one the correction is recorded in the tracking hub and audited.
 */
export async function correctShipmentDateAsync({
  shipmentId, field, value, reason = null, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync(SHIPMENT_PERMISSION, customer)) {
    return {
      ok: false, denied: true, permission: SHIPMENT_PERMISSION, nothingChanged: true,
    };
  }
  if (!DATE_FIELDS.includes(field)) {
    return { ok: false, message: `${field} is not a shipment date`, nothingChanged: true };
  }
  if (!reason) {
    return {
      ok: false,
      messageKey: 'Log.DateEditReasonRequired',
      message: resource('Log.DateEditReasonRequired'),
      nothingChanged: true,
      rule: 'BR-LOG-160',
      filterOn: 'Admin OrderController.EditShipment [POST]',
    };
  }
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment', nothingChanged: true };
  const before = shipment[field] ?? null;
  const saved = await repository('Shipment').updateAsync({ ...shipment, [field]: value });
  const who = actor ?? customer?.email ?? null;
  // the correction is an event of the tracking hub, which PRD-TRK-002 owns
  let recorded = null;
  const [hub] = providers('IC-TRK-01');
  if (hub) {
    recorded = await hub.fn({
      operation: 'AddEvent',
      trackingNumber: shipment.trackingNumber,
      code: 'DateCorrected',
      description: `${field} corrected: ${reason}`,
      storeId,
    });
  } else {
    const { addTrackingEventAsync } = await import('../../product-trk/services/tracking.js');
    recorded = await addTrackingEventAsync({
      trackingNumber: shipment.trackingNumber,
      code: 'DateCorrected',
      description: `${field} corrected: ${reason}`,
      location: 'Correction',
    });
  }
  await auditAsync({
    event: 'AUD-LOG-001',
    area: 'LOG',
    feature: 'PRD-LOG-010',
    entity: 'Shipment',
    entityId: saved.id,
    actor: who,
    storeId,
    before: { [field]: before },
    after: { [field]: value, reason },
  });
  return {
    ok: true,
    shipment: saved,
    reason,
    correctionEvent: recorded,
    audited: 'AUD-LOG-001',
    rule: 'BR-LOG-160',
  };
}

/** AC-LOG-010-02-01: what the shopper sees - every parcel of their order with its state. */
export async function shipmentsOfOrderAsync({ orderNumber = null, orderId = null, customer = null }) {
  const order = orderNumber
    ? await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber)
    : await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  if (customer?.id && Number(order.customerId) !== Number(customer.id)) {
    return { ok: false, message: 'that order belongs to another customer' };
  }
  const shipments = await repository('Shipment').getAllAsync((s) => Number(s.orderId) === Number(order.id));
  return {
    ok: true,
    orderNumber: order.orderNumber,
    shippingStatus: order.shippingStatus ?? null,
    shipments: shipments.map((s) => ({
      id: s.id,
      trackingNumber: s.trackingNumber,
      carrier: s.carrier ?? null,
      state: s.deliveryDateUtc || s.deliveredOnUtc
        ? 'delivered'
        : (s.readyForPickupDateUtc
          ? 'ready for pickup'
          : ((s.shippedDateUtc || s.shippedOnUtc) ? 'shipped' : 'being prepared')),
      shippedDateUtc: s.shippedDateUtc ?? s.shippedOnUtc ?? null,
      readyForPickupDateUtc: s.readyForPickupDateUtc ?? null,
      deliveryDateUtc: s.deliveryDateUtc ?? s.deliveredOnUtc ?? null,
      items: (s.items ?? []).length,
      detailsUrl: `/order/shipment/${s.id}`,
    })),
  };
}

/** AC-LOG-010-03-01: the native packing slip of one shipment. */
export async function packingSlipAsync({ shipmentId, customer = null }) {
  if (!await authorizeAsync('Orders.ShipmentsView', customer)
    && !await authorizeAsync(SHIPMENT_PERMISSION, customer)
    && !await authorizeAsync('Logistics.Core.Fulfilment.View', customer)) {
    return {
      ok: false, denied: true, permission: 'Orders.ShipmentsView',
    };
  }
  const shipment = await repository('Shipment').getByIdAsync(Number(shipmentId));
  if (!shipment) return { ok: false, message: 'no such shipment' };
  const order = await repository('Order').getByIdAsync(Number(shipment.orderId));
  const lines = [];
  for (const line of shipment.items ?? []) {
    // eslint-disable-next-line no-await-in-loop
    const item = await repository('OrderItem').getByIdAsync(Number(line.orderItemId));
    if (item) {
      lines.push({
        productName: item.productName, sku: item.sku, quantity: line.quantity ?? item.quantity,
      });
    }
  }
  return {
    ok: true,
    file: {
      name: `packing-slip-${shipment.id}.pdf`,
      contentType: 'application/pdf',
      through: 'IPdfService.PrintPackagingSlipToPdfAsync',
      native: true,
    },
    shipment: {
      id: shipment.id, trackingNumber: shipment.trackingNumber, orderNumber: order?.orderNumber ?? null,
    },
    lines,
  };
}

/** The LOG filters on the native shipment pages (BR-LOG-160). */
export function registerShipmentFilters() {
  return registerProvider('BR-LOG-160 action filter', {
    area: 'LOG',
    feature: 'PRD-LOG-010',
    name: 'the action filter on the native shipment date fields',
    kind: 'action-filter',
    fn: async ({ action, field = null, reason = null }) => {
      if (action !== 'EditShipmentDate') return { allowed: true };
      if (reason) return { allowed: true };
      return {
        allowed: false,
        messageKey: 'Log.DateEditReasonRequired',
        message: resource('Log.DateEditReasonRequired'),
        field,
        rule: 'BR-LOG-160',
      };
    },
  });
}
