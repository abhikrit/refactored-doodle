// Batch I of PRD-LOG: the logistics tasks and seller pickups PRD-LOG-011 (7 ACs), the KPI
// dashboard PRD-LOG-018 (5), the drop-off at an outlet PRD-LOG-022 (4), the hub hand-over scans
// PRD-LOG-023 (3), the courier route list PRD-LOG-024 (5) and the own-fleet proof-of-delivery
// intake PRD-LOG-032 (4). One test per AC. Every feature of this batch is held - LOG-011, 022,
// 023, 024 and 032 by FG-06, LOG-018 and LOG-032 by PAID-STUB - so each answer carries its label.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { providers } from '../../packages/server/src/core/providers.js';
import {
  createLegTasksAsync, scheduleTaskAsync, completeTaskOnEventAsync, taskNotDoneAsync,
  scheduleSellerPickupAsync, recordSellerPickupAsync, missSellerPickupAsync,
  rescheduleSellerPickupAsync, operationalStageAsync, dropOffListAsync, acceptDropOffAsync,
  dropOffAttemptsAsync, saveHubRouteAsync, receiveHubScansAsync, missedScanReviewAsync,
  createRouteListAsync, routeListAsync, startRoundAsync, deliverRouteItemAsync,
  failRouteItemAsync, TASK_STATE, PICKUP_STATE, ROUTE_ITEM_STATE, TASK_TYPE, FG06_LABEL,
} from '../../packages/server/src/plugins/product-log/services/tasks.js';
import {
  submitPodAsync, kpiDashboardAsync, installKpiDefinitionsAsync, kpiDefinitionsAsync,
  LOG018_LABEL, LOG032_LABEL,
} from '../../packages/server/src/plugins/product-log/services/fleet.js';
import { createShipmentForItemsAsync } from '../../packages/server/src/plugins/product-log/services/shipments.js';
import { registerDeviceAsync } from '../../packages/server/src/plugins/product-trk/services/scanning.js';
import { addLocationAsync } from '../../packages/server/src/plugins/product-sel/services/locations.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const DAY = 24 * 60 * 60 * 1000;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const logisticsAsync = () => byEmail('logistics@example.com');
const courierOneAsync = () => byEmail('courier.one@example.com');
const courierTwoAsync = () => byEmail('courier.two@example.com');

async function withSettingsAsync(values, fn, storeId = 1) {
  const kept = {};
  for (const [key, value] of Object.entries(values)) {
    kept[key] = await getSettingAsync(key, storeId);
    await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(kept)) {
      if (value === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value, storeId);
    }
  }
}

/** An order with one line and, where asked, a shipment of its own. */
async function orderAsync(m, {
  shipment = false, vendorId = null, weightKg = null, shipped = false, city = 'Lilongwe',
} = {}) {
  const buyer = await buyerAsync();
  const order = await repository('Order').insertAsync({
    orderNumber: `TSK-${m}`,
    customerId: buyer.id,
    customerName: 'Amina Otieno',
    customerEmail: buyer.email,
    vendorId: vendorId === null ? null : Number(vendorId),
    storeId: 1,
    stage: 'Paid',
    total: 100,
    currency: 'MWK',
    shippingAddress: {
      address1: `${m} Task Road`, city, county: 'Central', zipPostalCode: `LL${m.slice(0, 3)}`,
    },
  });
  const product = (await repository('Product').getAllAsync((p) => p.published === true))[0];
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: product.id,
    productName: product.name,
    sku: product.sku ?? `SKU-${product.id}`,
    quantity: 1,
    unitPrice: 100,
    subtotal: 100,
  });
  let row = null;
  if (shipment) {
    const created = await createShipmentForItemsAsync({
      orderId: order.id,
      items: [{ orderItemId: item.id, quantity: 1 }],
      trackingNumber: `TK-${m}`,
      totalWeight: weightKg,
      customer: await logisticsAsync(),
    });
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 200));
    row = await repository('Shipment').getByIdAsync(created.shipment.id);
    if (shipped) {
      row = await repository('Shipment').updateAsync({
        ...row, shippedDateUtc: new Date(Date.now() - 3 * DAY).toISOString(),
      });
    }
  }
  return {
    order, item, product, shipment: row,
  };
}

/**
 * A seller whose application is approved, because PRD-SEL-018 only keeps locations for a seller
 * that is selling; the application itself is PRD-SEL-003's record.
 */
async function sellingVendorAsync() {
  const vendor = (await repository('Vendor').getAllAsync(() => true))[0];
  const existing = await repository('SellerApplication')
    .getOneAsync((a) => Number(a.vendorId) === Number(vendor.id));
  if (!existing) {
    await repository('SellerApplication').insertAsync({
      vendorId: Number(vendor.id),
      status: 'Approved',
      submittedOnUtc: new Date(Date.now() - 30 * DAY).toISOString(),
      decidedOnUtc: new Date(Date.now() - 29 * DAY).toISOString(),
      storeId: 1,
    });
  } else if (existing.status !== 'Approved') {
    await repository('SellerApplication').updateAsync({ ...existing, status: 'Approved' });
  }
  return vendor;
}

/* ======================================= PRD-LOG-011 ================================== */

describe('PRD-LOG-011 logistics tasks and seller pickups', () => {
  test('AC-LOG-011-01-01', async () => {
    const m = mark();
    const made = await orderAsync(m, { shipment: true });
    const created = await createLegTasksAsync({
      shipmentId: made.shipment.id, atSeller: true, customer: await logisticsAsync(),
    });
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 220));
    assert.deepEqual(
      created.tasks.map((t) => t.type),
      [TASK_TYPE.collect, TASK_TYPE.sort, TASK_TYPE.dispatch, TASK_TYPE.deliver],
      'collect, sort, dispatch and deliver, in that order',
    );
    assert.ok(created.tasks.every((t) => t.status === TASK_STATE.Created), 'each one is Created');
    assert.equal(created.stateMachine, 'SM-LOG-04');
    assert.match(created.label, /decision FG-06 pending/, 'the open decision is labelled');

    // a parcel the buyer collects ends at an outlet instead, and one not at the seller has no
    // collection leg
    const other = await orderAsync(mark(), { shipment: true });
    const forPickup = await createLegTasksAsync({
      shipmentId: other.shipment.id, collectionAtOutlet: true, customer: await logisticsAsync(),
    });
    assert.deepEqual(
      forPickup.tasks.map((t) => t.type),
      [TASK_TYPE.sort, TASK_TYPE.dispatch, TASK_TYPE.collectionAtOutlet],
    );
  });

  test('AC-LOG-011-01-02', async () => {
    const m = mark();
    const made = await orderAsync(m, { shipment: true });
    const created = await createLegTasksAsync({
      shipmentId: made.shipment.id, atSeller: true, customer: await logisticsAsync(),
    });
    const collect = created.tasks[0];
    const wrong = await completeTaskOnEventAsync({
      shipmentId: made.shipment.id, eventCode: 'ATTEMPT_FAILED',
    });
    assert.equal(wrong.ok, false, 'an event that matches no task of the leg completes nothing');
    assert.equal(wrong.rule, 'BR-LOG-130');

    const done = await completeTaskOnEventAsync({
      shipmentId: made.shipment.id, eventCode: 'PICKED_UP',
    });
    assert.equal(done.ok, true, JSON.stringify(done).slice(0, 220));
    assert.equal(done.task.id, collect.id, 'the matching task is the one that completes');
    assert.equal(done.task.status, TASK_STATE.Completed);
    assert.equal(done.task.completedByEvent, 'PICKED_UP');
    assert.equal(done.due.type, TASK_TYPE.sort, 'and the next task of the leg becomes due');

    const notDone = await taskNotDoneAsync({
      taskId: done.due.id, reasonCode: 'the hub was closed', customer: await logisticsAsync(),
    });
    assert.equal(notDone.ok, true);
    assert.equal(notDone.task.status, TASK_STATE.NotDone);
    const scheduled = await scheduleTaskAsync({
      taskId: created.tasks[2].id, dueOn: '2026-01-05', resource: 'van 4', customer: await logisticsAsync(),
    });
    assert.equal(scheduled.task.status, TASK_STATE.Scheduled, 'and a task can be scheduled first');
  });

  test('AC-LOG-011-01-03', async () => {
    const m = mark();
    const reference = `RET-${m}`;
    const seam = providers('PRD-LOG-011 onward task');
    assert.ok(seam.length > 0, 'PRD-RET-003 can ask PRD-LOG-011 for an onward task');
    const created = await seam[0].fn({ returnShipmentId: reference, storeId: 1 });
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 220));
    assert.equal(created.tasks.length, 1);
    const [task] = created.tasks;
    assert.equal(task.type, TASK_TYPE.onward, 'the task is an onward task');
    assert.equal(task.returnShipmentId, reference, 'and it carries the return reference');
    assert.equal(task.shipmentId, null, 'instead of a shipment id');
    assert.equal(task.status, TASK_STATE.Created);

    const completed = await completeTaskOnEventAsync({
      returnReference: reference, eventCode: 'ARRIVED_HUB',
    });
    assert.equal(completed.ok, true, 'and it completes on the event for that return reference');
    assert.equal(completed.task.status, TASK_STATE.Completed);
  });

  test('AC-LOG-011-01-04', async () => {
    const m = mark();
    // a parcel with nothing done yet is awaiting dispatch; one on a round is out for delivery;
    // one already handed over or delivered is in none of the stages
    const waiting = await orderAsync(m, { shipment: true });
    const stage = await operationalStageAsync({ shipment: waiting.shipment });
    assert.equal(stage.stage, 'AwaitingDispatch', JSON.stringify(stage).slice(0, 220));
    assert.equal(stage.stageText, 'awaiting dispatch', 'in the wording of the rule');
    assert.deepEqual(stage.stageWording, [
      'awaiting pickup', 'awaiting sorting', 'awaiting dispatch', 'out for last-mile delivery',
    ]);
    assert.equal(stage.rule, 'BR-LOG-170');
    assert.equal(stage.stated, false, 'the stage definitions are the chapter’s Proposed option');

    const sorting = await orderAsync(mark(), { shipment: true });
    await createLegTasksAsync({ shipmentId: sorting.shipment.id, customer: await logisticsAsync() });
    const atHub = await operationalStageAsync({ shipment: sorting.shipment });
    assert.equal(atHub.stage, 'AwaitingSorting', 'an open sort task puts it in sorting');

    const done = await orderAsync(mark(), { shipment: true });
    await repository('Shipment').updateAsync({
      ...done.shipment, deliveryDateUtc: new Date().toISOString(),
    });
    const none = await operationalStageAsync({
      shipment: await repository('Shipment').getByIdAsync(done.shipment.id),
    });
    assert.equal(none.stage, null, 'a delivered parcel is in none of the stages');
    assert.equal(none.inNoStage, true);

    // the console reads it through the one fulfilment-service provider (IC-LOG-07)
    const [fulfilment] = providers('IC-LOG-07');
    const asked = await fulfilment.fn({ operation: 'GetOperationalStage', shipment: waiting.shipment });
    assert.equal(asked.stage, 'AwaitingDispatch', 'and the contract answers the same');
  });

  test('AC-LOG-011-02-01', async () => {
    const m = mark();
    const vendor = await sellingVendorAsync();
    const location = await addLocationAsync({
      vendorId: vendor.id,
      address: { addressLine1: `${m} Seller Lane`, city: 'Blantyre', country: 'Malawi' },
      preference: 'pickup',
    });
    assert.equal(location.ok, true, JSON.stringify(location).slice(0, 200));

    const denied = await scheduleSellerPickupAsync({
      vendorId: vendor.id, date: '2026-02-02', from: '09:00', to: '12:00', customer: await buyerAsync(),
    });
    assert.equal(denied.ok, false, 'a shopper cannot schedule a collection');
    assert.equal(denied.permission, 'Logistics.Core.Operations.CreateEditDelete');

    const scheduled = await scheduleSellerPickupAsync({
      vendorId: vendor.id,
      sellerLocationId: location.location.id,
      date: '2026-02-02',
      from: '09:00',
      to: '12:00',
      customer: await logisticsAsync(),
    });
    assert.equal(scheduled.ok, true, JSON.stringify(scheduled).slice(0, 220));
    assert.equal(scheduled.pickup.status, PICKUP_STATE.Scheduled);
    assert.equal(scheduled.pickup.sellerLocationId, location.location.id);
    assert.equal(scheduled.collectionAddress.addressLine1, `${m} Seller Lane`, 'the collection address is that location');
    assert.equal(scheduled.addressFrom, 'PRD-SEL-018');
    assert.equal(scheduled.eventCode, 'Log.SellerPickupScheduled');
    assert.equal(scheduled.notified.sent, true, `the seller is told through PRD-TRK-005: ${JSON.stringify(scheduled.notified).slice(0, 160)}`);
    assert.equal(scheduled.stateMachine, 'SM-LOG-10');
  });

  test('AC-LOG-011-02-02', async () => {
    const m = mark();
    const vendor = await sellingVendorAsync();
    const location = await addLocationAsync({
      vendorId: vendor.id,
      address: { addressLine1: `${m} Collect Street`, city: 'Blantyre', country: 'Malawi' },
      preference: 'pickup',
    });
    const scheduled = await scheduleSellerPickupAsync({
      vendorId: vendor.id,
      sellerLocationId: location.location.id,
      date: '2026-02-03',
      customer: await logisticsAsync(),
    });
    const parcel = await orderAsync(m, { shipment: true, vendorId: vendor.id });
    await createLegTasksAsync({
      shipmentId: parcel.shipment.id, atSeller: true, customer: await logisticsAsync(),
    });

    const empty = await recordSellerPickupAsync({
      pickupId: scheduled.pickup.id, shipmentIds: [], customer: await logisticsAsync(),
    });
    assert.equal(empty.ok, false, 'nothing collected is recorded as a missed visit instead');

    const collected = await recordSellerPickupAsync({
      pickupId: scheduled.pickup.id,
      shipmentIds: [parcel.shipment.id],
      customer: await logisticsAsync(),
    });
    assert.equal(collected.ok, true, JSON.stringify(collected).slice(0, 220));
    assert.equal(collected.pickup.status, PICKUP_STATE.Collected);
    assert.equal(collected.parcels, 1);
    assert.equal(collected.trackingEvents, 1, 'each parcel gets its pickup event in the hub');
    assert.equal(collected.hub, 'PRD-TRK-002');
    assert.ok(collected.tasksCompleted.length > 0, 'and the collection task of the leg completes');
    const trail = await auditTrailAsync({ entity: 'SellerPickup', entityId: collected.pickup.id });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-012'), 'the confirmation is audited as AUD-LOG-012');
  });

  test('AC-LOG-011-02-03', async () => {
    const m = mark();
    const vendor = await sellingVendorAsync();
    const location = await addLocationAsync({
      vendorId: vendor.id,
      address: { addressLine1: `${m} Closed Road`, city: 'Blantyre', country: 'Malawi' },
      preference: 'pickup',
    });
    const scheduled = await scheduleSellerPickupAsync({
      vendorId: vendor.id,
      sellerLocationId: location.location.id,
      date: '2026-02-04',
      customer: await logisticsAsync(),
    });
    const noReason = await missSellerPickupAsync({
      pickupId: scheduled.pickup.id, customer: await logisticsAsync(),
    });
    assert.equal(noReason.ok, false, 'a missed visit carries a reason');

    const missed = await missSellerPickupAsync({
      pickupId: scheduled.pickup.id,
      reasonCode: 'the seller was closed',
      customer: await logisticsAsync(),
    });
    assert.equal(missed.ok, true, JSON.stringify(missed).slice(0, 200));
    assert.equal(missed.pickup.status, PICKUP_STATE.Missed);
    assert.equal(missed.pickup.reasonCode, 'the seller was closed');
    assert.equal(missed.canBeRescheduled, true);

    const again = await rescheduleSellerPickupAsync({
      pickupId: scheduled.pickup.id, date: '2026-02-06', from: '10:00', to: '14:00', customer: await logisticsAsync(),
    });
    assert.equal(again.ok, true, JSON.stringify(again).slice(0, 200));
    assert.equal(again.pickup.status, PICKUP_STATE.Scheduled, 'and it can be rescheduled');
    assert.equal(again.pickup.date, '2026-02-06');
    assert.equal(again.pickup.rescheduledFrom, '2026-02-04');
  });
});

/* ======================================= PRD-LOG-022 ================================== */

describe('PRD-LOG-022 drop-off at an outlet', () => {
  test('AC-LOG-022-01-01', async () => {
    const m = mark();
    const vendor = await sellingVendorAsync();
    await addLocationAsync({
      vendorId: vendor.id,
      address: { addressLine1: `${m} Drop Street`, city: 'Lilongwe', country: 'Malawi' },
      preference: 'drop-off',
    });
    const parcel = await orderAsync(m, { shipment: true, vendorId: vendor.id });
    const list = await dropOffListAsync({ vendorId: vendor.id });
    assert.equal(list.ok, true, JSON.stringify(list).slice(0, 200));
    assert.equal(list.preference, 'drop-off');
    assert.equal(list.preferenceFrom, 'PRD-SEL-018');
    assert.ok(
      list.parcels.some((p) => Number(p.shipmentId) === Number(parcel.shipment.id)),
      'the seller sees the parcel to drop off',
    );
    assert.ok(list.outlets.length > 0, 'and the outlets that accept drop-offs');
    assert.ok(list.outlets.every((o) => o.name), 'each outlet is named');
    assert.match(list.label, /decision FG-06 pending/);
  });

  test('AC-LOG-022-02-01', async () => {
    const m = mark();
    const vendor = await sellingVendorAsync();
    const parcel = await orderAsync(m, { shipment: true, vendorId: vendor.id });
    const outlet = (await repository('StorePickupPoint').getAllAsync(() => true))[0];
    const accepted = await acceptDropOffAsync({
      code: parcel.shipment.trackingNumber,
      pickupPointId: outlet.id,
      customer: await logisticsAsync(),
    });
    assert.equal(accepted.ok, true, JSON.stringify(accepted).slice(0, 240));
    assert.equal(accepted.acceptance.outcome, 'accepted');
    assert.equal(Number(accepted.acceptance.storePickupPointId), Number(outlet.id), 'with the outlet');
    assert.ok(accepted.acceptance.staff, 'the staff who took it');
    assert.ok(accepted.acceptance.atUtc, 'and the time');
    assert.equal(accepted.trackingEvent.recorded, true, 'the hub records the acceptance');
    assert.equal(accepted.receipt.eventCode, 'Log.DropOffAccepted', 'and the seller gets a receipt');
    const trail = await auditTrailAsync({ entity: 'Shipment', entityId: parcel.shipment.id });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-012'), 'the acceptance is audited as AUD-LOG-012');
  });

  test('AC-LOG-022-02-02', async () => {
    const m = mark();
    const refused = await acceptDropOffAsync({
      code: `NOPE-${m}`, customer: await logisticsAsync(),
    });
    assert.equal(refused.ok, false, 'a code that belongs to no expected parcel is refused');
    assert.equal(refused.messageKey, 'Log.UnknownParcel');
    assert.equal(refused.attemptLogged, true, 'and the attempt is logged');
    const attempts = await dropOffAttemptsAsync({ outcome: 'refused' });
    assert.ok(
      attempts.some((a) => a.code === `NOPE-${m}`),
      'the refused attempt is in the log',
    );
  });

  test('AC-LOG-022-02-03', async () => {
    const m = mark();
    const vendor = await sellingVendorAsync();
    const parcel = await orderAsync(m, { shipment: true, vendorId: vendor.id, weightKg: 2 });
    const outlet = (await repository('StorePickupPoint').getAllAsync(() => true))[0];

    const noCapture = await acceptDropOffAsync({
      code: parcel.shipment.trackingNumber,
      pickupPointId: outlet.id,
      weightKg: 3.4,
      customer: await logisticsAsync(),
    });
    assert.equal(noCapture.weight.captureEnabled, false, 'no weight is taken unless the outlet captures one');
    assert.equal(noCapture.weight.stated, false);
    assert.equal(noCapture.weight.setting, 'log.outletweightcapture');

    const second = await orderAsync(mark(), { shipment: true, vendorId: vendor.id, weightKg: 2 });
    const weighed = await withSettingsAsync(
      { 'log.outletweightcapture': true, 'log.weightdifferencetolerancekg': 0.5 },
      async () => acceptDropOffAsync({
        code: second.shipment.trackingNumber,
        pickupPointId: outlet.id,
        weightKg: 3.4,
        customer: await logisticsAsync(),
      }),
    );
    assert.equal(weighed.ok, true, JSON.stringify(weighed).slice(0, 220));
    assert.equal(weighed.weight.captured, 3.4, 'the weight is recorded');
    assert.equal(weighed.weight.declared, 2, 'against the declared weight');
    assert.equal(weighed.weight.difference, 1.4);
    assert.equal(weighed.weight.flagged, true, 'and the difference is flagged');
  });
});

/* ======================================= PRD-LOG-023 ================================== */

describe('PRD-LOG-023 the hub hand-over scans', () => {
  test('AC-LOG-023-01-01', async () => {
    const m = mark();
    const parcel = await orderAsync(m, { shipment: true });
    const route = await saveHubRouteAsync({
      code: `HR-${m}`,
      name: 'Lilongwe to Blantyre',
      hubs: [`LL-${m}`, `ZA-${m}`, `BT-${m}`],
      customer: await adminAsync(),
    });
    assert.equal(route.ok, true, JSON.stringify(route).slice(0, 200));

    const received = await receiveHubScansAsync({
      routeCode: route.route.code,
      scans: [{
        reference: parcel.shipment.trackingNumber,
        hub: `LL-${m}`,
        code: 'SCAN_IN',
        atUtc: new Date().toISOString(),
      }],
    });
    assert.equal(received.ok, true, JSON.stringify(received).slice(0, 220));
    assert.equal(received.stored, 1, 'the scan is stored through the hub');
    assert.equal(received.through, 'PRD-TRK-002');
    const events = await repository('TrackingEvent')
      .getAllAsync((e) => e.reference === parcel.shipment.trackingNumber && e.location === `LL-${m}`);
    assert.ok(events.length > 0, 'with its hub');
    assert.ok(events[0].occurredOnUtc ?? events[0].eventTimeUtc, 'its time');
    assert.equal(events[0].eventCode, 'ARRIVED_HUB', 'and its common event code');
  });

  test('AC-LOG-023-01-02', async () => {
    const m = mark();
    const parcel = await orderAsync(m, { shipment: true });
    const route = await saveHubRouteAsync({
      code: `HR-${m}`,
      hubs: [`A-${m}`, `B-${m}`, `C-${m}`],
      customer: await adminAsync(),
    });
    // the parcel is seen at the first hub and then at the third: the middle hand-over is missing
    await receiveHubScansAsync({
      routeCode: route.route.code,
      scans: [
        { reference: parcel.shipment.trackingNumber, hub: `A-${m}`, code: 'SCAN_IN' },
        { reference: parcel.shipment.trackingNumber, hub: `C-${m}`, code: 'SCAN_IN' },
      ],
    });
    const review = await missedScanReviewAsync({ routeCode: route.route.code });
    assert.equal(review.ok, true, JSON.stringify(review).slice(0, 220));
    const flagged = review.flagged.find((f) => Number(f.shipmentId) === Number(parcel.shipment.id));
    assert.ok(flagged, `the parcel is flagged for review: ${JSON.stringify(review).slice(0, 240)}`);
    assert.deepEqual(flagged.missedHubs, [`B-${m}`], 'with the hand-over it missed');
    assert.equal(review.forReviewBy, 'PRD-TRK-002');
  });

  test('AC-LOG-023-01-03', async () => {
    const m = mark();
    const parcel = await orderAsync(m, { shipment: true });
    await saveHubRouteAsync({
      code: `HR-${m}`, hubs: [`KNOWN-${m}`], customer: await adminAsync(),
    });
    const received = await receiveHubScansAsync({
      scans: [{
        reference: parcel.shipment.trackingNumber, hub: `GHOST-${m}`, code: 'SCAN_IN',
      }],
    });
    assert.equal(received.rejected, 1, 'a scan naming an unknown hub is rejected');
    assert.equal(received.stored, 0, 'and nothing is applied');
    assert.match(received.rejections[0].reason, /unknown|knows the hub/i);
    const queued = await repository('TrackingEvent')
      .getOneAsync((e) => e.sourceCode === `GHOST-${m}`);
    assert.ok(queued, 'it waits in the review queue');
    assert.equal(queued.status, 'Rejected');
  });
});

/* ======================================= PRD-LOG-024 ================================== */

describe('PRD-LOG-024 the courier route list', () => {
  test('AC-LOG-024-01-01', async () => {
    const m = mark();
    const courier = await courierOneAsync();
    const first = await orderAsync(m, { shipment: true, city: 'Lilongwe' });
    const second = await orderAsync(mark(), { shipment: true, city: 'Lilongwe' });
    const denied = await createRouteListAsync({
      courierId: courier.id,
      date: '2026-03-01',
      shipmentIds: [first.shipment.id],
      customer: await buyerAsync(),
    });
    assert.equal(denied.ok, false, 'a shopper cannot build a round');

    const list = await createRouteListAsync({
      courierId: courier.id,
      date: '2026-03-01',
      shipmentIds: [first.shipment.id, second.shipment.id],
      sequence: [second.shipment.id, first.shipment.id],
      customer: await logisticsAsync(),
    });
    assert.equal(list.ok, true, JSON.stringify(list).slice(0, 220));
    assert.equal(list.items.length, 2);
    assert.deepEqual(
      list.items.map((i) => Number(i.shipmentId)),
      [Number(second.shipment.id), Number(first.shipment.id)],
      'the list holds the parcels in the order operations gave',
    );
    assert.deepEqual(list.items.map((i) => i.sequence), [1, 2]);
    assert.ok(list.items.every((i) => i.status === ROUTE_ITEM_STATE.Assigned), 'each item is Assigned');
    assert.equal(list.stateMachine, 'SM-LOG-09');

    // with no sequence given and no routing provider installed, postal code and street order it
    const third = await orderAsync(mark(), { shipment: true });
    const auto = await createRouteListAsync({
      courierId: courier.id,
      date: '2026-03-02',
      shipmentIds: [third.shipment.id],
      customer: await logisticsAsync(),
    });
    assert.match(auto.sequencedBy, /postal code and street/);
  });

  test('AC-LOG-024-01-02', async () => {
    const m = mark();
    const mine = await courierOneAsync();
    const other = await courierTwoAsync();
    const parcel = await orderAsync(m, { shipment: true });
    const list = await createRouteListAsync({
      courierId: mine.id,
      date: '2026-03-03',
      shipmentIds: [parcel.shipment.id],
      customer: await logisticsAsync(),
    });
    const own = await routeListAsync({ listId: list.list.id, customer: mine });
    assert.equal(own.ok, true, 'a courier opens their own round');
    assert.equal(own.items.length, 1);

    const theirs = await routeListAsync({ listId: list.list.id, customer: other });
    assert.equal(theirs.ok, false, 'and not another courier’s');
    assert.equal(theirs.denied, true);

    const staff = await routeListAsync({ listId: list.list.id, customer: await logisticsAsync() });
    assert.equal(staff.ok, true, 'operations see every round');
  });

  test('AC-LOG-024-02-01', async () => {
    const m = mark();
    const courier = await courierOneAsync();
    const parcel = await orderAsync(m, { shipment: true });
    const list = await createRouteListAsync({
      courierId: courier.id,
      date: '2026-03-04',
      shipmentIds: [parcel.shipment.id],
      customer: await logisticsAsync(),
    });
    const started = await startRoundAsync({ listId: list.list.id, customer: courier });
    assert.equal(started.ok, true, JSON.stringify(started).slice(0, 220));
    assert.equal(started.outForDelivery, 1, 'every stop becomes out for delivery');
    assert.equal(started.items[0].status, ROUTE_ITEM_STATE.OutForDelivery);
    assert.equal(started.trackingEvents, 1, 'and the hub records one event per parcel');
    assert.equal(started.notifiedBy, 'PRD-TRK-012', 'which is what tells the buyer');
    const events = await repository('TrackingEvent')
      .getAllAsync((e) => e.reference === parcel.shipment.trackingNumber);
    assert.ok(
      events.some((e) => e.eventCode === 'OUT_FOR_DELIVERY'),
      'the out-for-delivery event is in the hub',
    );
  });

  test('AC-LOG-024-02-02', async () => {
    const m = mark();
    const courier = await courierOneAsync();
    const parcel = await orderAsync(m, { shipment: true });
    const list = await createRouteListAsync({
      courierId: courier.id,
      date: '2026-03-05',
      shipmentIds: [parcel.shipment.id],
      customer: await logisticsAsync(),
    });
    await startRoundAsync({ listId: list.list.id, customer: courier });
    const item = (await repository('RouteListItem')
      .getAllAsync((i) => Number(i.routeListId) === Number(list.list.id)))[0];

    const delivered = await deliverRouteItemAsync({
      itemId: item.id,
      method: 'signature',
      recipientName: 'Amina Otieno',
      customer: await logisticsAsync(),
    });
    assert.equal(delivered.ok, true, JSON.stringify(delivered).slice(0, 240));
    assert.equal(delivered.item.status, ROUTE_ITEM_STATE.Delivered);
    assert.equal(delivered.deliveredThrough, 'PRD-LOG-012');
    assert.equal(delivered.rule, 'BR-LOG-080');
    const shipment = await repository('Shipment').getByIdAsync(parcel.shipment.id);
    assert.ok(
      shipment.deliveryDateUtc ?? shipment.deliveredDateUtc ?? shipment.deliveredOnUtc,
      'the native delivery ran',
    );
    const again = await deliverRouteItemAsync({
      itemId: item.id, method: 'signature', customer: await logisticsAsync(),
    });
    assert.equal(again.ok, false, 'and it cannot be delivered twice');
  });

  test('AC-LOG-024-02-03', async () => {
    const m = mark();
    const courier = await courierOneAsync();
    const parcel = await orderAsync(m, { shipment: true });
    const list = await createRouteListAsync({
      courierId: courier.id,
      date: '2026-03-06',
      shipmentIds: [parcel.shipment.id],
      customer: await logisticsAsync(),
    });
    await startRoundAsync({ listId: list.list.id, customer: courier });
    const item = (await repository('RouteListItem')
      .getAllAsync((i) => Number(i.routeListId) === Number(list.list.id)))[0];

    const noReason = await failRouteItemAsync({ itemId: item.id, customer: await logisticsAsync() });
    assert.equal(noReason.ok, false, 'a failed attempt carries a reason');

    const failed = await failRouteItemAsync({
      itemId: item.id, reasonCode: 'not at home', customer: await logisticsAsync(),
    });
    assert.equal(failed.ok, true, JSON.stringify(failed).slice(0, 240));
    assert.equal(failed.item.status, ROUTE_ITEM_STATE.Failed);
    assert.ok(failed.exception, 'and a delivery exception opens');
    assert.equal(failed.openedBy, 'PRD-LOG-013');
    assert.equal(failed.exception.status, 'Open');
  });
});

/* ======================================= PRD-LOG-032 ================================== */

describe('PRD-LOG-032 the own-fleet proof-of-delivery intake', () => {
  async function deviceAsync(m) {
    const courier = await courierOneAsync();
    const registered = await registerDeviceAsync({
      deviceId: `FLEET-${m}`, staffCustomerId: courier.id, actor: await adminAsync(),
    });
    assert.equal(registered.ok, true, JSON.stringify(registered).slice(0, 200));
    return { deviceId: `FLEET-${m}`, token: registered.token, courier };
  }

  test('AC-LOG-032-01-01', async () => {
    const m = mark();
    const device = await deviceAsync(m);
    const parcel = await orderAsync(m, { shipment: true, shipped: true });

    const unknownDevice = await submitPodAsync({
      deviceId: `GHOST-${m}`,
      token: 'nope',
      shipmentReference: parcel.shipment.trackingNumber,
      method: 'signature',
    });
    assert.equal(unknownDevice.accepted, false, 'an unregistered device is refused');
    assert.equal(unknownDevice.authenticated, false);

    const unknownParcel = await submitPodAsync({
      deviceId: device.deviceId, token: device.token, shipmentReference: `NO-${m}`,
    });
    assert.equal(unknownParcel.accepted, false, 'and so is an unknown parcel');

    const posted = await submitPodAsync({
      deviceId: device.deviceId,
      token: device.token,
      shipmentReference: parcel.shipment.trackingNumber,
      capturedAtUtc: new Date().toISOString(),
      method: 'signature',
      recipientName: 'Amina Otieno',
      media: [{ fileName: 'signature.png', contentType: 'image/png', bytes: Buffer.from('89504e470d0a1a0a', 'hex') }],
      storeId: 1,
    });
    assert.equal(posted.ok, true, JSON.stringify(posted).slice(0, 300));
    assert.equal(posted.authenticated, true, 'a registered device is authenticated');
    assert.equal(posted.mediaThrough, 'PRD-ADM-008', 'every file goes through the upload gate');
    assert.ok((posted.media?.stored ?? []).length > 0, 'and the accepted file is stored');
    assert.equal(posted.proof.method, 'signature');
    assert.equal(posted.proof.deviceId, device.deviceId);
    assert.equal(posted.deliverCalled, 1, 'the native delivery runs once');
    assert.match(posted.label, /decisions FG-06 and PAID-STUB pending/);
  });

  test('AC-LOG-032-01-02', async () => {
    const m = mark();
    const device = await deviceAsync(m);
    const parcel = await orderAsync(m, { shipment: true, shipped: true });
    const capturedAtUtc = new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString();
    const posted = await withSettingsAsync(
      { 'trk.scan.syncwindowhours': 4 },
      () => submitPodAsync({
        deviceId: device.deviceId,
        token: device.token,
        shipmentReference: parcel.shipment.trackingNumber,
        capturedAtUtc,
        method: 'qr scan',
      }),
    );
    assert.equal(posted.ok, true, JSON.stringify(posted).slice(0, 260));
    assert.equal(posted.capturedOnUtc, capturedAtUtc, 'the original capture time is kept');
    assert.ok(posted.receivedOnUtc > capturedAtUtc, 'the arrival time is its own');
    assert.equal(posted.late, true, 'and the late arrival is shown on the record');
    assert.equal(posted.syncWindowHours, 4);
  });

  test('AC-LOG-032-01-03', async () => {
    const m = mark();
    const device = await deviceAsync(m);
    const parcel = await orderAsync(m, { shipment: true, shipped: true });
    const first = await submitPodAsync({
      deviceId: device.deviceId,
      token: device.token,
      shipmentReference: parcel.shipment.trackingNumber,
      method: 'signature',
      recipientName: 'Amina Otieno',
    });
    assert.equal(first.deliverCalled, 1, JSON.stringify(first).slice(0, 220));

    const second = await submitPodAsync({
      deviceId: device.deviceId,
      token: device.token,
      shipmentReference: parcel.shipment.trackingNumber,
      method: 'courier confirmation',
      recipientName: 'Amina Otieno',
    });
    assert.equal(second.ok, true, JSON.stringify(second).slice(0, 260));
    assert.equal(second.additionalEvidenceOnly, true, 'a later proof is additional evidence');
    assert.equal(second.deliverCalled, 0, 'and the delivery is not recorded again');
    const records = await repository('ProofOfDelivery')
      .getAllAsync((p) => Number(p.shipmentId) === Number(parcel.shipment.id));
    assert.equal(records.length, 2, 'both records are kept');
  });

  test('AC-LOG-032-01-04', async () => {
    const m = mark();
    const device = await deviceAsync(m);
    const parcel = await orderAsync(m, { shipment: true, shipped: true });
    const withoutConsent = await submitPodAsync({
      deviceId: device.deviceId,
      token: device.token,
      shipmentReference: parcel.shipment.trackingNumber,
      latitude: -13.98,
      longitude: 33.78,
      method: 'signature',
    });
    assert.equal(withoutConsent.accepted, false, 'coordinates are not taken without consent');
    assert.equal(withoutConsent.nfr, 'NFR-X-002');

    const posted = await submitPodAsync({
      deviceId: device.deviceId,
      token: device.token,
      shipmentReference: parcel.shipment.trackingNumber,
      latitude: -13.98,
      longitude: 33.78,
      consentRecorded: true,
      capturedAtUtc: new Date().toISOString(),
      method: 'signature',
    });
    assert.equal(posted.ok, true, JSON.stringify(posted).slice(0, 260));
    assert.equal(Number(posted.proof.latitude), -13.98, 'the coordinates come from the device');
    assert.equal(posted.proof.locationConsent, true, 'with the consent the app recorded');
  });
});

/* ======================================= PRD-LOG-018 ================================== */

describe('PRD-LOG-018 the logistics KPI dashboard', () => {
  /** A delivered parcel with a promise, so the three figures have something to count. */
  async function deliveredAsync(m, {
    onTime = true, carrier = 'DHL', city = 'Lilongwe', transitDays = 2,
  } = {}) {
    const made = await orderAsync(m, { shipment: true, city });
    const method = (await repository('ShippingMethod').getAllAsync(() => true))[0];
    const shippedOn = new Date(Date.now() - (transitDays + 1) * DAY);
    const deliveredOn = new Date(shippedOn.getTime() + transitDays * DAY);
    const promised = new Date(deliveredOn.getTime() + (onTime ? DAY : -DAY));
    await repository('OrderDeliveryQuote').insertAsync({
      orderId: made.order.id,
      shippingMethodId: method.id,
      fee: 0,
      promisedLatest: promised.toISOString().slice(0, 10),
    });
    await repository('Shipment').updateAsync({
      ...made.shipment,
      carrier,
      shippedDateUtc: shippedOn.toISOString(),
      deliveryDateUtc: deliveredOn.toISOString(),
    });
    return { ...made, deliveredOn, shippedOn };
  }

  test('AC-LOG-018-01-01', async () => {
    const m = mark();
    const good = await deliveredAsync(m, { onTime: true, carrier: `KPI-${m}` });
    await deliveredAsync(mark(), { onTime: false, carrier: `KPI-${m}` });
    const from = new Date(Date.now() - 10 * DAY).toISOString().slice(0, 10);
    const to = new Date(Date.now() + DAY).toISOString().slice(0, 10);
    const board = await kpiDashboardAsync({
      from, to, carrier: `KPI-${m}`, customer: await logisticsAsync(),
    });
    assert.equal(board.ok, true, JSON.stringify(board).slice(0, 260));
    assert.equal(board.onTimeRate.delivered, 2, 'two parcels were delivered in the period');
    assert.equal(board.onTimeRate.onTime, 1, 'one of them on or before the promise');
    assert.equal(board.onTimeRate.value, 50);
    assert.ok(board.byCarrier.some((r) => r.value === `KPI-${m}`), 'the figure is shown by carrier');
    assert.ok(Array.isArray(board.byServiceLevel), 'by service level');
    assert.ok(board.byArea.some((r) => r.value === 'Lilongwe'), 'and by area');
    // PRD-RPT-002 hosts the catalogue and is delivered, so the dashboard reads its definitions
    assert.equal(board.catalogueHostInstalled, true, 'the PRD-RPT-002 catalogue is installed');
    assert.equal(board.sameFiguresAs, 'PRD-RPT-010');
    assert.match(board.label, /decision PAID-STUB pending/);
    assert.ok(good.order.id);
  });

  test('AC-LOG-018-01-02', async () => {
    const m = mark();
    await deliveredAsync(m, { carrier: `SUC-${m}` });
    // a parcel that ended returned to sender counts in the denominator only
    const lost = await orderAsync(mark(), { shipment: true });
    await repository('Shipment').updateAsync({
      ...lost.shipment, carrier: `SUC-${m}`, shippedDateUtc: new Date(Date.now() - 5 * DAY).toISOString(),
    });
    await repository('DeliveryException').insertAsync({
      shipmentId: lost.shipment.id,
      status: 'Resolved',
      outcome: 'ReturnedToSender',
      openedOnUtc: new Date(Date.now() - 2 * DAY).toISOString(),
      closedOnUtc: new Date(Date.now() - DAY).toISOString(),
    });
    const board = await kpiDashboardAsync({
      from: new Date(Date.now() - 10 * DAY).toISOString().slice(0, 10),
      to: new Date(Date.now() + DAY).toISOString().slice(0, 10),
      carrier: `SUC-${m}`,
      customer: await logisticsAsync(),
    });
    assert.equal(board.ok, true, JSON.stringify(board).slice(0, 260));
    assert.equal(board.deliverySuccessRate.succeeded, 1, 'one parcel arrived');
    assert.equal(board.deliverySuccessRate.ended, 2, 'two ended in the period');
    assert.equal(board.deliverySuccessRate.value, 50, 'so the success rate is half');
    assert.equal(board.deliverySuccessRate.code, 'LOG.DeliverySuccessRate');
    assert.equal(board.rule, 'BR-LOG-120');
  });

  test('AC-LOG-018-01-03', async () => {
    const m = mark();
    await deliveredAsync(m, { carrier: `TRN-${m}`, transitDays: 2 });
    await deliveredAsync(mark(), { carrier: `TRN-${m}`, transitDays: 4 });
    const board = await kpiDashboardAsync({
      from: new Date(Date.now() - 10 * DAY).toISOString().slice(0, 10),
      to: new Date(Date.now() + DAY).toISOString().slice(0, 10),
      carrier: `TRN-${m}`,
      customer: await logisticsAsync(),
    });
    assert.equal(board.ok, true, JSON.stringify(board).slice(0, 260));
    assert.equal(board.averageTransitTime.counted, 2);
    assert.equal(board.averageTransitTime.value, 3, 'the mean of two and four days');
    assert.equal(board.averageTransitTime.unit, 'days');
    assert.equal(board.averageTransitTime.code, 'LOG.AverageTransitTime');
  });

  test('AC-LOG-018-01-04', async () => {
    const denied = await kpiDashboardAsync({ customer: await buyerAsync() });
    assert.equal(denied.ok, false, 'the dashboard is refused without the reports permission');
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Logistics.Core.Reports.View');

    const allowed = await kpiDashboardAsync({ customer: await logisticsAsync() });
    assert.equal(allowed.ok, true, 'and allowed with it');
  });

  test('AC-LOG-018-01-05', async () => {
    const installed = await installKpiDefinitionsAsync({ storeId: 1 });
    assert.equal(installed.ok, true, JSON.stringify(installed).slice(0, 220));
    assert.equal(installed.status, 'Draft', 'the entries are Draft');
    assert.equal(installed.owner, 'PRD-LOG-018', 'and owned by the dashboard');
    assert.equal(installed.loadedBy, 'PRD-RPT-002', 'the catalogue that loads them');
    assert.equal(installed.catalogueHostInstalled, true, 'and that catalogue is installed, so it adopted them');
    const codes = (await kpiDefinitionsAsync({ storeId: 1 })).map((d) => d.code);
    for (const code of ['LOG.OnTimeRate', 'LOG.DeliverySuccessRate', 'LOG.AverageTransitTime']) {
      assert.ok(codes.includes(code), `${code} is in the catalogue`);
    }
    const rows = await kpiDefinitionsAsync({ storeId: 1 });
    for (const row of rows.filter((r) => r.owner === 'PRD-LOG-018')) {
      assert.ok(row.formula, `${row.code} states its formula`);
      assert.equal(row.status, 'Draft');
    }
    assert.match(installed.label, /decision PAID-STUB pending/);
    assert.ok(FG06_LABEL && LOG018_LABEL && LOG032_LABEL);
  });
});
