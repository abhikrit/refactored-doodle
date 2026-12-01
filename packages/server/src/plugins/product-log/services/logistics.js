// LOG - shipping methods, delivery fees, outlets, shipments and handover.
//
// LOG-001 methods and rates, LOG-002 delivery fee rules (the fee engine is the active rate
// method), LOG-003 pickup points and outlets, LOG-004 coverage, LOG-010 shipments,
// Delivery windows belong to CHK-006 (its DeliverySlotDefinition, BR-CHK-010), not to LOG.
// LOG-012 proof of delivery, which calls CHK-012 for the pickup code (IC-CHK-09).
// Carrier calls go to the mocks (P-3). LOG-011/022/023/024/032 are held by FG-06.

import { repository } from '../../../core/repository.js';
import { checkShipmentAllowedAsync } from '../../product-ord/services/shipment-guard.js';
import { getSettingAsync } from '../../../core/settings.js';
import { withLockAsync, lockKey } from '../../../core/locker.js';
import { auditAsync } from '../../../core/audit.js';
import { publishAsync } from '../../../core/events.js';
import { mockRegistry } from '@product/mocks';
import { verifyPickupCodeAsync, markPickupCodeUsedAsync } from '../../product-chk/services/checkout.js';
import { advanceStageAsync } from '../../product-ord/services/orders.js';
import { addTrackingEventAsync } from '../../product-trk/services/tracking.js';

export async function shippingMethodsAsync() {
  return repository('ShippingMethod').getAllAsync();
}

export async function pickupPointsAsync() {
  return repository('StorePickupPoint').getAllAsync();
}

/**
 * The fee for each seller group of a cart, which PRD-CHK-003 asks for when it recalculates the
 * totals. The fee itself comes from the PRD-LOG-002 engine (fees.js), so there is one fee rule;
 * this function only groups the cart the way the sub-orders will be split (BR-CHK-007 exception)
 * and asks the engine once per group. Collection at an outlet carries the pickup fee of the
 * table and of the outlet, and nothing else.
 */
export async function quoteFulfilmentAsync({
  cart, address = null, storeId = 1, at = null,
}) {
  const { quoteFeeAsync } = await import('./fees.js');
  const { serviceLevelsForAsync } = await import('./coverage.js');
  const freeOverEnabled = await getSettingAsync('shippingsettings.freeshippingoverxenabled', storeId);
  const freeOverValue = await getSettingAsync('shippingsettings.freeshippingoverxvalue', storeId);
  const currency = cart.items[0]?.product?.currency ?? 'USD';
  const groups = new Map();
  for (const item of cart.items) {
    const key = `${item.vendorId}|${item.fulfilment}|${item.pickupPointId ?? 0}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        vendorId: item.vendorId,
        vendorName: item.product.vendor?.name ?? null,
        fulfilment: item.fulfilment,
        pickupPointId: item.pickupPointId,
        weightKg: 0,
        subtotal: 0,
        lines: 0,
        productIds: [],
      });
    }
    const g = groups.get(key);
    g.weightKg += (item.product.weightKg ?? 0) * item.quantity;
    g.subtotal += item.subtotal;
    g.lines += 1;
    g.productIds.push(item.productId);
  }

  // the address the fee is for: the one given, else the outlet's own district, else nothing
  const perGroup = [];
  for (const g of groups.values()) {
    let where = address ?? {};
    if (g.fulfilment === 'pickup' && g.pickupPointId) {
      // eslint-disable-next-line no-await-in-loop
      const point = await repository('StorePickupPoint').getByIdAsync(Number(g.pickupPointId));
      if (point) where = { county: point.district ?? point.county ?? point.city ?? null };
    }
    // eslint-disable-next-line no-await-in-loop
    const levels = await serviceLevelsForAsync({
      address: where,
      vendorIds: g.vendorId ? [g.vendorId] : [],
      productIds: g.productIds,
      storeId,
    });
    const level = levels.offered[0] ?? null;
    // eslint-disable-next-line no-await-in-loop
    const quote = level === null ? null : await quoteFeeAsync({
      shippingMethodId: level.id,
      address: where,
      weightKg: g.weightKg,
      subtotal: g.subtotal,
      option: g.fulfilment === 'pickup' ? 'pickup' : 'delivery',
      pickupPointId: g.pickupPointId ?? null,
      at: at ?? new Date(),
      storeId,
    });
    const free = freeOverEnabled === true
      && freeOverValue !== undefined && freeOverValue !== null && freeOverValue !== ''
      && Number(g.subtotal) >= Number(freeOverValue);
    if (g.fulfilment === 'pickup') {
      const fee = quote?.offered === true ? quote.fee : 0;
      perGroup.push({
        ...g,
        fee,
        components: quote?.components ?? [],
        feeTableVersion: quote?.feeTableVersion ?? null,
        basis: fee === 0
          ? 'Pickup at an outlet - no delivery fee (LOG-003)'
          : `Collection fee from the PRD-LOG-002 table, version ${quote.feeTableVersion}`,
        basisText: fee === 0
          ? 'Collection at an outlet - no delivery fee.'
          : 'A fee for collecting at this outlet.',
      });
      continue;
    }
    if (free) {
      perGroup.push({
        ...g,
        fee: 0,
        components: [{ type: 'delivery', label: 'Free delivery on this order', amount: 0 }],
        feeTableVersion: quote?.feeTableVersion ?? null,
        basis: `Free delivery over ${freeOverValue} (ShippingSettings.FreeShippingOverXValue)`,
        basisText: `Free delivery on orders over ${freeOverValue}.`,
      });
      continue;
    }
    if (quote?.offered !== true) {
      // BR-LOG-010 and BR-LOG-011: with no fee table in force the option is not offered and the
      // case is logged by the engine; the group carries no fee and the step says so
      perGroup.push({
        ...g,
        fee: 0,
        components: [],
        feeTableVersion: null,
        noFeeTable: true,
        basis: 'no delivery fee table is in force for this address (PRD-LOG-002)',
        basisText: 'A delivery fee cannot be calculated for this address.',
      });
      continue;
    }
    perGroup.push({
      ...g,
      fee: quote.fee,
      components: quote.components,
      feeTableVersion: quote.feeTableVersion,
      serviceLevel: level.name,
      basis: `${quote.components.map((c) => `${c.label} ${c.amount}`).join(' + ')} (PRD-LOG-002 fee table version ${quote.feeTableVersion})`,
      basisText: quote.components.map((c) => c.label).join(', '),
    });
  }
  return {
    perGroup,
    totalFee: Number(perGroup.reduce((s, g) => s + g.fee, 0).toFixed(2)),
    currency,
    breakdownKey: 'Log.FeeBreakdown',
    features: ['PRD-LOG-001', 'PRD-LOG-002', 'PRD-LOG-003'],
  };
}

/** LOG-010: create a shipment, label and tracking number through the carrier adapter (mock). */
export async function createShipmentAsync({ orderNumber, carrier = null, actor = 'logistics' }) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) throw new Error('order not found');
  // BR-ORD-055: every shipment insert goes through the ORD-010 guard host, whoever asks for it -
  // this page, a seller page, the API or code. LOG registers no guard and bypasses none.
  const allowed = await checkShipmentAllowedAsync({ order, actor, source: 'LOG-010 shipment creation' });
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
  const items = await repository('OrderItem').getAllAsync((i) => i.orderId === order.id);
  const chosen = carrier ?? (await getSettingAsync('log.country.carriers', order.storeId, ['DHL']))[0];
  const adapter = mockRegistry[chosen];
  if (!adapter) throw new Error(`carrier ${chosen} has no adapter`);
  const created = await adapter.createShipmentAsync({
    service: order.fulfilment === 'pickup' ? 'Pickup' : 'Standard',
    weightKg: items.reduce((s, i) => s + i.quantity, 0),
    to: order.shippingAddress ?? order.pickupPointId,
  });
  const shipment = await repository('Shipment').insertAsync({
    orderId: order.id,
    orderNumber,
    carrier: chosen,
    trackingNumber: created.trackingNumber,
    labelUrl: created.labelUrl,
    totalWeight: items.reduce((s, i) => s + i.quantity, 0),
    shippedOnUtc: null,
    deliveredOnUtc: null,
    items: items.map((i) => ({ orderItemId: i.id, quantity: i.quantity })),
  });
  await auditAsync({
    event: 'AUD-LOG-010-01',
    area: 'LOG',
    feature: 'PRD-LOG-010',
    entity: 'Shipment',
    entityId: shipment.id,
    actor,
    actorRole: 'Logistics',
    after: { trackingNumber: created.trackingNumber, carrier: chosen },
  });
  await addTrackingEventAsync({
    trackingNumber: created.trackingNumber, code: 'ShipmentCreated', description: 'Shipment created and label printed', location: 'Origin',
  });
  return shipment;
}

export async function dispatchShipmentAsync({ trackingNumber, actor = 'logistics' }) {
  const shipment = await repository('Shipment').getOneAsync((s) => s.trackingNumber === trackingNumber);
  if (!shipment) throw new Error('shipment not found');
  const order = await repository('Order').getByIdAsync(shipment.orderId);
  await repository('Shipment').updateAsync({ ...shipment, shippedOnUtc: new Date().toISOString() });
  // the stage is PRD-ORD-002's: LOG names the native event and the stage model decides where the
  // order goes, so no stage name is written here
  const pickup = order.fulfilment === 'pickup';
  const event = pickup ? 'ShipmentReadyForPickupEvent' : 'ShipmentSentEvent';
  const result = await advanceStageAsync({
    orderNumber: order.orderNumber, event, actor, actorRole: 'Logistics',
  });
  await addTrackingEventAsync({
    trackingNumber, code: pickup ? 'ArrivedAtOutlet' : 'Dispatched', description: pickup ? 'Arrived at the collection outlet' : 'Dispatched from the origin', location: 'In network',
  });
  await publishAsync('ShipmentDispatchedEvent', { shipment, order });
  return { shipment, stage: result };
}

/**
 * LOG-012 handover: proof of delivery. For a pickup, the step calls CHK-012 to check the code
 * (IC-CHK-09), stores the proof, advances the order and only then marks the code used
 * (BR-CHK-016).
 */
export async function handoverAsync({
  orderNumber, code = null, pickupPointId = null, proof = 'signature', actor = 'agent',
}) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) throw new Error('order not found');
  if (order.fulfilment === 'pickup') {
    const check = await verifyPickupCodeAsync({ orderNumber, code, pickupPointId: pickupPointId ?? order.pickupPointId });
    if (!check.ok) {
      await auditAsync({
        event: 'AUD-CHK-012-02',
        area: 'CHK',
        feature: 'PRD-CHK-012',
        entity: 'Order',
        entityId: order.id,
        actor,
        actorRole: 'Agent',
        outcome: 'rejected',
        note: check.message,
      });
      return { ok: false, message: check.message };
    }
  }
  const pod = await repository('ProofOfDelivery').insertAsync({
    orderId: order.id,
    orderNumber,
    method: order.fulfilment === 'pickup' ? 'pickup-code' : proof,
    capturedBy: actor,
    capturedOnUtc: new Date().toISOString(),
  });
  const shipment = await repository('Shipment').getOneAsync((s) => s.orderId === order.id);
  if (shipment) {
    await repository('Shipment').updateAsync({ ...shipment, deliveredOnUtc: new Date().toISOString() });
    await addTrackingEventAsync({
      trackingNumber: shipment.trackingNumber, code: 'Delivered', description: order.fulfilment === 'pickup' ? 'Collected by the customer at the outlet' : 'Delivered', location: 'Destination',
    });
  }
  const stage = await advanceStageAsync({
    orderNumber, event: 'ShipmentDeliveredEvent', actor, actorRole: 'Agent',
  });
  if (order.fulfilment === 'pickup') await markPickupCodeUsedAsync(orderNumber);
  await auditAsync({
    event: 'AUD-LOG-012-01',
    area: 'LOG',
    feature: 'PRD-LOG-012',
    entity: 'ProofOfDelivery',
    entityId: pod.id,
    actor,
    actorRole: 'Agent',
    after: { method: pod.method, orderNumber },
  });
  return { ok: true, proofOfDelivery: pod, stage };
}

export async function shipmentsAsync() {
  const rows = await repository('Shipment').getAllAsync();
  return rows.slice().reverse();
}
