// Batch E of PRD-LOG: PRD-LOG-012 the proof-of-delivery record (10 ACs), PRD-LOG-013 delivery
// exceptions (8) and PRD-LOG-014 the cash collected on delivery (5). One test per AC.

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
import { subscribe } from '../../packages/server/src/core/events.js';
import {
  saveProofMethodsAsync, recordProofAsync, deliverWithProofAsync, handOverAtOutletAsync,
  issueDeliveryOtpAsync, verifyDeliveryOtpAsync, proofSummaryAsync, proofRecordsAsync,
  PROOF_METHODS, MEDIA_CONTEXT,
} from '../../packages/server/src/plugins/product-log/services/proof.js';
import {
  recordFailedAttemptAsync, rescheduleAsync, returnToSenderAsync, recordIncidentAsync,
  runEscalationTaskAsync, resolveExceptionAsync, exceptionsAsync, reasonCodesAsync,
  recordCollectedCashAsync, recordRemittanceAsync, resolveRemittanceAsync,
  importPartnerRemittanceAsync, remittancesAsync, EXCEPTION_STATE, OUTCOME, REMITTANCE_STATE,
} from '../../packages/server/src/plugins/product-log/services/exceptions.js';
import { saveServiceAreaAsync } from '../../packages/server/src/plugins/product-log/services/coverage.js';
import { saveFeeTableAsync } from '../../packages/server/src/plugins/product-log/services/fees.js';
import { createShipmentForItemsAsync, shipAsync } from '../../packages/server/src/plugins/product-log/services/shipments.js';
import { issueAsync as issuePickupCodeAsync } from '../../packages/server/src/plugins/product-chk/services/pickup-code.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const logisticsAsync = () => byEmail('logistics@example.com');
const financeAsync = () => byEmail('finance@example.com');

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

const jpeg = () => Buffer.concat([
  Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00]),
  Buffer.from('a signature', 'utf8'),
]);

/** A shipped shipment, as the fulfilment flow would leave it. */
async function shipmentAsync(m, { pickup = false, shippingMethodId = null, ship = true } = {}) {
  const buyer = await buyerAsync();
  const outlet = (await repository('StorePickupPoint').getAllAsync(() => true))[0];
  const order = await repository('Order').insertAsync({
    orderNumber: `POD-${m}`,
    customerId: buyer.id,
    customerEmail: buyer.email,
    storeId: 1,
    stage: 'Dispatched',
    total: 50,
    paymentMethodSystemName: 'Payments.CashOnDelivery',
    pickUpInStore: pickup,
    fulfilment: pickup ? 'pickup' : 'delivery',
    pickupPointId: pickup ? outlet.id : null,
    shippingAddress: pickup ? null : { city: 'Lilongwe', county: 'Central' },
  });
  const product = (await repository('Product').getAllAsync((p) => p.published === true))[0];
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: product.id,
    productName: product.name,
    sku: product.sku ?? `SKU-${product.id}`,
    quantity: 1,
    unitPrice: 50,
    subtotal: 50,
  });
  if (shippingMethodId !== null) {
    await repository('OrderDeliveryQuote').insertAsync({
      orderId: order.id, shippingMethodId: Number(shippingMethodId), storeId: 1,
    });
  }
  const created = await createShipmentForItemsAsync({
    orderId: order.id,
    items: [{ orderItemId: item.id, quantity: 1 }],
    trackingNumber: `TRK-${m}`,
    carrier: 'DHL',
    customer: await logisticsAsync(),
  });
  assert.equal(created.ok, true, JSON.stringify(created).slice(0, 200));
  if (ship) {
    const action = pickup ? 'ReadyForPickup' : 'Ship';
    const done = await shipAsync({
      shipmentId: created.shipment.id, action, customer: await logisticsAsync(),
    });
    assert.equal(done.ok, true, JSON.stringify(done).slice(0, 200));
  }
  return { order, item, shipment: created.shipment, outlet };
}

const methodAsync = (name) => repository('ShippingMethod').insertAsync({
  name, description: `${name} service`, displayOrder: 10, active: true,
});

/* ================================================================= PRD-LOG-012 === */

describe('PRD-LOG-012 the proof of delivery record', () => {
  test('AC-LOG-012-01-01', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m);
    const recorded = await recordProofAsync({
      shipmentId: shipment.id,
      method: 'signature',
      recipientName: 'Amina Otieno',
      latitude: -13.98,
      longitude: 33.78,
      capturedBy: 'courier-7',
      deviceId: 'handset-12',
      media: [{ fileName: `signature-${m}.jpg`, contentType: 'image/jpeg', bytes: jpeg() }],
      customer: await logisticsAsync(),
    });
    assert.equal(recorded.ok, true, JSON.stringify(recorded).slice(0, 300));
    const record = recorded.record;
    assert.equal(record.method, 'signature');
    assert.ok(record.capturedOnUtc, 'the time it was captured');
    assert.ok(record.receivedOnUtc, 'and the time it reached us');
    assert.equal(record.latitude, -13.98, 'the location where it was given');
    assert.equal(record.recipientName, 'Amina Otieno');
    assert.equal(record.capturedBy, 'courier-7', 'who took it');
    assert.equal(record.deviceId, 'handset-12', 'and on what device');
    assert.equal(record.mediaDownloadIds.length, 1, 'with the media stored');
    const trail = await auditTrailAsync({ entity: 'ProofOfDelivery', entityId: record.id });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-005'), 'and it is audited');
  });

  test('AC-LOG-012-01-02', async () => {
    const m = mark();
    const { shipment, order } = await shipmentAsync(m);
    const seen = [];
    subscribe('ProofOfDeliveryRecorded', {
      area: 'RET',
      feature: 'PRD-RET-007',
      name: `evidence link ${m}`,
      fn: async (payload) => { seen.push(payload); },
    });
    const recorded = await recordProofAsync({
      shipmentId: shipment.id, method: 'courier confirmation', customer: await logisticsAsync(),
    });
    assert.equal(recorded.event, 'ProofOfDeliveryRecorded');
    assert.equal(recorded.contract, 'IC-LOG-05');
    const payload = seen.find((p) => Number(p.shipmentId) === Number(shipment.id));
    assert.ok(payload, 'the consumer was told');
    assert.equal(Number(payload.orderId), Number(order.id));
    assert.equal(Number(payload.recordId), Number(recorded.record.id));
  });

  test('AC-LOG-012-02-01', async () => {
    const m = mark();
    const method = await methodAsync(`OTP level ${m}`);
    await saveProofMethodsAsync({
      shippingMethodId: method.id, methods: ['otp'], customer: await adminAsync(),
    });
    const { shipment } = await shipmentAsync(m, { shippingMethodId: method.id });
    // a proof of another method does not satisfy the level
    const wrongMethod = await recordProofAsync({
      shipmentId: shipment.id, method: 'signature', customer: await logisticsAsync(),
    });
    assert.equal(wrongMethod.ok, true, 'the record itself is kept');
    assert.equal(wrongMethod.delivered.ok, false, JSON.stringify(wrongMethod.delivered));
    assert.equal(wrongMethod.delivered.messageKey, 'Log.PodRequired');
    assert.equal(wrongMethod.delivered.message,
      'This shipment needs proof of delivery before it can be marked as delivered.');
    assert.equal(wrongMethod.delivered.deliverAsyncCalled, false);
    const fresh = await repository('Shipment').getByIdAsync(shipment.id);
    assert.equal(fresh.deliveryDateUtc ?? null, null, 'the shipment stays undelivered');

    // with the accepted method the delivery is recorded
    const right = await recordProofAsync({
      shipmentId: shipment.id, method: 'otp', customer: await logisticsAsync(),
    });
    assert.equal(right.delivered.ok, true, JSON.stringify(right.delivered).slice(0, 200));
    assert.ok((await repository('Shipment').getByIdAsync(shipment.id)).deliveryDateUtc);
  });

  test('AC-LOG-012-02-02', async () => {
    const m = mark();
    const method = await methodAsync(`Filter level ${m}`);
    await saveProofMethodsAsync({
      shippingMethodId: method.id, methods: ['signature'], customer: await adminAsync(),
    });
    const { shipment } = await shipmentAsync(m, { shippingMethodId: method.id });
    const filters = providers('BR-LOG-160 action filter').filter((f) => f.kind === 'action-filter');
    assert.ok(filters.length >= 1, 'the filters are registered');
    const answers = [];
    for (const filter of filters) {
      // eslint-disable-next-line no-await-in-loop
      answers.push(await filter.fn({ action: 'SetAsDelivered', shipmentId: shipment.id }));
    }
    const refusal = answers.find((a) => a.allowed === false);
    assert.ok(refusal, 'the native action is refused');
    assert.equal(refusal.messageKey, 'Log.PodRequired');
    assert.equal(refusal.rule, 'BR-LOG-160');

    await recordProofAsync({
      shipmentId: shipment.id, method: 'signature', skipDeliver: true, customer: await logisticsAsync(),
    });
    const after = [];
    for (const filter of filters) {
      // eslint-disable-next-line no-await-in-loop
      after.push(await filter.fn({ action: 'SetAsDelivered', shipmentId: shipment.id }));
    }
    assert.equal(after.every((a) => a.allowed !== false), true,
      'and allowed once a record of a required method exists');
  });

  test('AC-LOG-012-02-03', async () => {
    const m = mark();
    const method = await methodAsync(`Changed level ${m}`);
    const denied = await saveProofMethodsAsync({
      shippingMethodId: method.id, methods: ['signature'], customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    const refused = await saveProofMethodsAsync({
      shippingMethodId: method.id, methods: ['fingerprint'], customer: await adminAsync(),
    });
    assert.equal(refused.ok, false, 'only the methods the chapter names');
    assert.deepEqual(refused.methods, PROOF_METHODS);

    // a shipment created before the change is not caught by it
    const { shipment } = await shipmentAsync(m, { shippingMethodId: method.id });
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    const saved = await saveProofMethodsAsync({
      shippingMethodId: method.id, methods: ['otp'], customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.appliesTo, 'shipments created after this change');
    const trail = await auditTrailAsync({
      entity: 'ServiceLevelProofMethod', entityId: saved.proofMethods.id,
    });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-002'), 'the change is audited');
    const delivered = await recordProofAsync({
      shipmentId: shipment.id, method: 'signature', customer: await logisticsAsync(),
    });
    assert.equal(delivered.delivered.ok, true,
      'the older shipment still goes by what applied when it was created');
  });

  test('AC-LOG-012-03-01', async () => {
    const m = mark();
    const { order, shipment, outlet } = await shipmentAsync(m, { pickup: true });
    const issued = await issuePickupCodeAsync({
      order, pickupPointId: outlet.id, storeId: 1,
    });
    assert.ok(issued.code, JSON.stringify(issued).slice(0, 200));
    const handed = await handOverAtOutletAsync({
      shipmentId: shipment.id,
      code: issued.code,
      pickupPointId: outlet.id,
      recipientName: 'Amina Otieno',
      customer: await logisticsAsync(),
    });
    assert.equal(handed.ok, true, JSON.stringify(handed).slice(0, 300));
    assert.equal(handed.verdict, 'Valid');
    assert.equal(handed.lockKey, `shipment-${shipment.id}`);
    assert.equal(handed.codeMarkedUsed, true, 'the code is marked used after the hand-over');
    assert.equal(handed.order,
      'verify, store the proof, record the delivery, then mark the code used');
    assert.ok((await repository('Shipment').getByIdAsync(shipment.id)).deliveryDateUtc);
    assert.equal((await proofRecordsAsync({ shipmentId: shipment.id })).length, 1);
  });

  test('AC-LOG-012-03-02', async () => {
    const m = mark();
    const { order, shipment, outlet } = await shipmentAsync(m, { pickup: true });
    await issuePickupCodeAsync({ order, pickupPointId: outlet.id, storeId: 1 });
    const wrong = await handOverAtOutletAsync({
      shipmentId: shipment.id,
      code: '000000',
      pickupPointId: outlet.id,
      customer: await logisticsAsync(),
    });
    assert.equal(wrong.ok, false, JSON.stringify(wrong).slice(0, 200));
    assert.equal(wrong.verdict, 'Invalid');
    assert.equal(wrong.messageKey, 'Chk.PickupCodeInvalid');
    assert.equal(wrong.nothingHandedOver, true);
    assert.equal(wrong.proofStored, false, 'no proof record is stored');
    assert.equal(wrong.attemptsCountedBy, 'PRD-CHK-012');
    assert.equal((await proofRecordsAsync({ shipmentId: shipment.id })).length, 0);
    assert.equal((await repository('Shipment').getByIdAsync(shipment.id)).deliveryDateUtc ?? null, null);
    const trail = await auditTrailAsync({ entity: 'Shipment', entityId: shipment.id });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-005' && e.outcome === 'rejected'),
      'the failed verification is audited');
  });

  test('AC-LOG-012-02-04', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m);
    const issued = await issueDeliveryOtpAsync({ shipmentId: shipment.id });
    assert.ok(issued.code);
    // with no limit stated nothing locks, and the answer says the setting is not stated
    const unset = await verifyDeliveryOtpAsync({ shipmentId: shipment.id, code: '111111' });
    assert.equal(unset.ok, false);
    assert.equal(unset.messageKey, 'Log.CodeInvalid');
    assert.equal(unset.limitStated, false);
    assert.match(unset.note, /no value stated/);

    await withSettingsAsync({ 'log.otpattemptlimit': 2 }, async () => {
      const first = await verifyDeliveryOtpAsync({ shipmentId: shipment.id, code: '222222' });
      assert.equal(first.locked, true, `${first.failedAttempts} attempts counted`);
      assert.equal(first.verdict, 'Locked');
      assert.equal(first.message, 'The code does not match. Please check it and try again.');
      // once locked the right code is refused too
      const right = await verifyDeliveryOtpAsync({ shipmentId: shipment.id, code: issued.code });
      assert.equal(right.ok, false);
      assert.equal(right.locked, true);
    });
    const trail = await auditTrailAsync({ entity: 'Shipment', entityId: shipment.id });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-005' && e.after?.result === 'wrong OTP'),
      'the failed attempts are audited');
  });

  test('AC-LOG-012-01-03', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m);
    await recordProofAsync({
      shipmentId: shipment.id,
      method: 'signature',
      recipientName: 'Amina Otieno',
      latitude: -13.98,
      longitude: 33.78,
      media: [{ fileName: `sig-${m}.jpg`, contentType: 'image/jpeg', bytes: jpeg() }],
      customer: await logisticsAsync(),
    });
    const forStaff = await proofSummaryAsync({
      shipmentId: shipment.id, customer: await logisticsAsync(),
    });
    assert.equal(forStaff.maySeeMedia, true, 'logistics staff hold the permission');
    assert.ok(forStaff.records[0].mediaDownloadIds.length >= 1);
    assert.equal(forStaff.records[0].latitude, -13.98);

    const forOthers = await proofSummaryAsync({
      shipmentId: shipment.id, customer: await buyerAsync(),
    });
    assert.equal(forOthers.maySeeMedia, false);
    assert.ok(forOthers.records[0].method, 'the method is still visible');
    assert.ok(forOthers.records[0].capturedOnUtc, 'and the time');
    assert.equal(forOthers.records[0].mediaDownloadIds, undefined, 'but not the media');
    assert.equal(forOthers.records[0].latitude, undefined, 'nor the coordinates');
    assert.deepEqual(forOthers.records[0].hidden,
      ['signature', 'photo', 'coordinates', 'recipient name']);
  });

  test('AC-LOG-012-01-04', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m);
    const recorded = await recordProofAsync({
      shipmentId: shipment.id,
      method: 'signature',
      media: [
        { fileName: `photo-${m}.jpg`, contentType: 'image/jpeg', bytes: jpeg() },
        { fileName: `script-${m}.exe`, contentType: 'application/octet-stream', bytes: Buffer.from('MZ') },
      ],
      customer: await logisticsAsync(),
    });
    assert.equal(recorded.media.stored.length, 1, 'the picture is kept');
    assert.equal(recorded.media.refused.length, 1, 'and the executable is refused');
    assert.ok(recorded.media.refused[0].messageKey ?? recorded.media.refused[0].message,
      'with the reason the upload host gave');
    const download = await repository('Download').getByIdAsync(recorded.media.stored[0]);
    assert.equal(download.context, MEDIA_CONTEXT, 'stored in the LOG upload context');

    // and the download rule claims it for the people who may see proof media
    const [rule] = providers('IC-SEC-05').filter((p) => p.feature === 'PRD-LOG-012');
    assert.ok(rule, 'the download rule is registered');
    const forStaff = await rule.fn({
      downloadId: recorded.media.stored[0], customer: await logisticsAsync(),
    });
    assert.equal(forStaff.claimed, true);
    assert.equal(forStaff.allowed, true);
    const forBuyer = await rule.fn({
      downloadId: recorded.media.stored[0], customer: await buyerAsync(),
    });
    assert.equal(forBuyer.allowed, false);
  });
});

/* ================================================================= PRD-LOG-013 === */

describe('PRD-LOG-013 delivery exceptions', () => {
  test('AC-LOG-013-01-01', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m);
    const codes = await reasonCodesAsync(1);
    assert.deepEqual(codes.initialFromSource,
      ['unreachable', 'not at home', 'address issue', 'refused']);
    const unknown = await recordFailedAttemptAsync({
      shipmentId: shipment.id, reasonCode: 'lost the keys', customer: await logisticsAsync(),
    });
    assert.equal(unknown.ok, false, 'the reason comes from the configured list');

    const failed = await recordFailedAttemptAsync({
      shipmentId: shipment.id, reasonCode: 'not at home', customer: await logisticsAsync(),
    });
    assert.equal(failed.ok, true, JSON.stringify(failed).slice(0, 300));
    assert.equal(failed.exception.status, EXCEPTION_STATE.Open);
    assert.equal(failed.exception.reasonCode, 'not at home');
    assert.equal(failed.attempts, 1);
    assert.equal(failed.trackingEvent.code, 'ATTEMPT_FAILED');
    assert.equal(failed.trackingEvent.hub, 'PRD-TRK-002');
    assert.equal(failed.trackingEvent.buyerNotifiedBy, 'PRD-TRK-012');
    const trail = await auditTrailAsync({
      entity: 'DeliveryException', entityId: failed.exception.id,
    });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-006'));
  });

  test('AC-LOG-013-01-02', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m);
    await withSettingsAsync({ 'log.maximumdeliveryattempts': 2 }, async () => {
      const first = await recordFailedAttemptAsync({
        shipmentId: shipment.id, reasonCode: 'unreachable', customer: await logisticsAsync(),
      });
      assert.equal(first.returnToSender, false);
      assert.equal(first.reschedulingOffered, true);
      const second = await recordFailedAttemptAsync({
        shipmentId: shipment.id, reasonCode: 'unreachable', customer: await logisticsAsync(),
      });
      assert.equal(second.attempts, 2);
      assert.equal(second.returnToSender, true, 'the maximum is reached');
      assert.equal(second.exception.action, 'return to sender');
      assert.equal(second.reschedulingOffered, false, 'no further redelivery is offered');
      assert.equal(second.rule, 'BR-LOG-090');

      const refused = await rescheduleAsync({
        exceptionId: second.exception.id, newDate: '2026-04-01', customer: await buyerAsync(),
      });
      assert.equal(refused.ok, false, 'and the buyer cannot reschedule it');
    });
  });

  test('AC-LOG-013-02-01', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m);
    const failed = await recordFailedAttemptAsync({
      shipmentId: shipment.id, reasonCode: 'not at home', customer: await logisticsAsync(),
    });
    const rescheduled = await rescheduleAsync({
      exceptionId: failed.exception.id, newDate: '2026-04-02', customer: await buyerAsync(),
    });
    assert.equal(rescheduled.ok, true, JSON.stringify(rescheduled).slice(0, 300));
    assert.equal(rescheduled.exception.redeliveryDate, '2026-04-02');
    assert.equal(rescheduled.exception.action, 'redelivery booked');
    assert.ok(rescheduled.redeliveryTask, 'a redelivery task is created');

    // and nobody else's order
    const other = await repository('Customer').insertAsync({
      email: `nosy-${m}@example.com`, firstName: 'Nosy', lastName: 'One', roles: ['Registered'],
    });
    const refused = await rescheduleAsync({
      exceptionId: failed.exception.id, newDate: '2026-04-03', customer: other,
    });
    assert.equal(refused.ok, false);
  });

  test('AC-LOG-013-02-02', async () => {
    const m = mark();
    const method = await methodAsync(`Redelivery ${m}`);
    const area = await saveServiceAreaAsync({
      county: `New district ${m}`,
      allowedShippingMethodIds: [method.id],
      customer: await adminAsync(),
    });
    await saveFeeTableAsync({
      shippingMethodId: method.id,
      components: [{ type: 'base', amount: 4 }],
      customer: await adminAsync(),
    });
    const { order, shipment } = await shipmentAsync(m, { shippingMethodId: method.id });
    const failed = await recordFailedAttemptAsync({
      shipmentId: shipment.id, reasonCode: 'address issue', customer: await logisticsAsync(),
    });
    // an address outside every coverage area is refused
    const outside = await rescheduleAsync({
      exceptionId: failed.exception.id,
      newAddress: { county: `Nowhere ${m}` },
      customer: await buyerAsync(),
    });
    assert.equal(outside.ok, false, JSON.stringify(outside).slice(0, 200));
    assert.equal(outside.messageKey, 'Log.NoDeliveryAvailable');

    const corrected = await rescheduleAsync({
      exceptionId: failed.exception.id,
      newAddress: { county: `New district ${m}`, address1: `${m} New Road` },
      customer: await buyerAsync(),
    });
    assert.equal(corrected.ok, true, JSON.stringify(corrected).slice(0, 300));
    assert.equal(corrected.addressChanged, true);
    assert.equal(corrected.feeRechecked.offered, true, 'the fee is re-checked for the new address');
    assert.equal(corrected.rule, 'BR-LOG-110');
    const fresh = await repository('Order').getByIdAsync(order.id);
    assert.equal(fresh.shippingAddress.county, `New district ${m}`, 'the order address copy is updated');
    const trail = await auditTrailAsync({ entity: 'Order', entityId: order.id });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-008'), 'and the change is audited');
    assert.ok(area.area.id);
  });

  test('AC-LOG-013-01-03', async () => {
    const m = mark();
    const { order, shipment } = await shipmentAsync(m);
    const failed = await recordFailedAttemptAsync({
      shipmentId: shipment.id, reasonCode: 'refused', customer: await logisticsAsync(),
    });
    const seen = [];
    subscribe('DeliveryOutcomeRecorded', {
      area: 'RET',
      feature: 'PRD-RET-007',
      name: `outcome ${m}`,
      fn: async (payload) => { seen.push(payload); },
    });
    const denied = await returnToSenderAsync({
      exceptionId: failed.exception.id, customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    const returned = await returnToSenderAsync({
      exceptionId: failed.exception.id, customer: await logisticsAsync(),
    });
    assert.equal(returned.ok, true, JSON.stringify(returned).slice(0, 300));
    assert.equal(returned.exception.status, EXCEPTION_STATE.Resolved);
    assert.equal(returned.exception.outcome, OUTCOME.ReturnedToSender);
    assert.equal(Number(returned.returnLeg.returnLegOf), Number(shipment.id),
      'a return leg to the origin is created');
    assert.equal(returned.event, 'DeliveryOutcomeRecorded');
    const payload = seen.find((p) => Number(p.shipmentId) === Number(shipment.id));
    assert.ok(payload, 'the consumers are told');
    assert.equal(payload.outcome, OUTCOME.ReturnedToSender);
    assert.equal(Number(payload.orderId), Number(order.id));
  });

  test('AC-LOG-013-03-01', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m);
    const denied = await recordIncidentAsync({
      shipmentId: shipment.id, type: 'lost', customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    const wrongType = await recordIncidentAsync({
      shipmentId: shipment.id, type: 'eaten', customer: await logisticsAsync(),
    });
    assert.equal(wrongType.ok, false);
    const incident = await recordIncidentAsync({
      shipmentId: shipment.id,
      type: 'damaged',
      note: 'the box was crushed',
      evidence: [
        { fileName: `damage-${m}.jpg`, contentType: 'image/jpeg', bytes: jpeg() },
        { fileName: `virus-${m}.exe`, contentType: 'application/octet-stream', bytes: Buffer.from('MZ') },
      ],
      customer: await logisticsAsync(),
    });
    assert.equal(incident.ok, true, JSON.stringify(incident).slice(0, 300));
    assert.equal(incident.exception.type, 'damaged');
    assert.equal(incident.exception.status, EXCEPTION_STATE.Open);
    assert.equal(incident.evidence.stored.length, 1, 'the photograph is kept');
    assert.equal(incident.evidence.refused.length, 1, 'and the executable is refused');
    assert.equal(incident.rule, 'BR-LOG-082');
  });

  test('AC-LOG-013-03-02', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m);
    const incident = await recordIncidentAsync({
      shipmentId: shipment.id, type: 'delayed', customer: await logisticsAsync(),
    });
    // with no threshold stated nothing escalates
    const quiet = await runEscalationTaskAsync({ storeId: 1 });
    assert.equal(quiet.thresholdsStated, false, JSON.stringify(quiet.thresholds));
    assert.equal(
      (await exceptionsAsync({ status: EXCEPTION_STATE.Escalated }))
        .some((e) => Number(e.id) === Number(incident.exception.id)),
      false,
    );
    await withSettingsAsync({ 'log.escalationhours.delayed': 0 }, async () => {
      const escalated = await runEscalationTaskAsync({ storeId: 1 });
      assert.ok(escalated.escalated >= 1, JSON.stringify(escalated).slice(0, 200));
      assert.equal(escalated.eventCode, 'Log.ExceptionEscalated');
      assert.match(escalated.sentThrough, /PRD-TRK-005/);
      const row = (await exceptionsAsync({ status: EXCEPTION_STATE.Escalated }))
        .find((e) => Number(e.id) === Number(incident.exception.id));
      assert.ok(row, 'the exception is escalated');
      const trail = await auditTrailAsync({
        entity: 'DeliveryException', entityId: incident.exception.id,
      });
      assert.ok(trail.some((e) => e.event === 'AUD-LOG-006'
        && e.after?.status === EXCEPTION_STATE.Escalated));
    });
  });

  test('AC-LOG-013-03-03', async () => {
    const m = mark();
    const { order, shipment } = await shipmentAsync(m);
    const incident = await recordIncidentAsync({
      shipmentId: shipment.id, type: 'lost', customer: await logisticsAsync(),
    });
    const seen = [];
    subscribe('DeliveryOutcomeRecorded', {
      area: 'RET',
      feature: 'PRD-RET-007',
      name: `resolved outcome ${m}`,
      fn: async (payload) => { seen.push(payload); },
    });
    const wrongOutcome = await resolveExceptionAsync({
      exceptionId: incident.exception.id, outcome: 'eaten', customer: await logisticsAsync(),
    });
    assert.equal(wrongOutcome.ok, false);
    const resolved = await resolveExceptionAsync({
      exceptionId: incident.exception.id,
      outcome: OUTCOME.Lost,
      note: 'the parcel never arrived at the hub',
      customer: await logisticsAsync(),
    });
    assert.equal(resolved.ok, true, JSON.stringify(resolved).slice(0, 200));
    assert.equal(resolved.exception.status, EXCEPTION_STATE.Resolved);
    assert.equal(resolved.outcome, OUTCOME.Lost);
    assert.equal(resolved.event, 'DeliveryOutcomeRecorded');
    assert.ok(seen.some((p) => Number(p.orderId) === Number(order.id) && p.outcome === OUTCOME.Lost));
    const trail = await auditTrailAsync({
      entity: 'DeliveryException', entityId: incident.exception.id,
    });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-006' && e.after?.outcome === OUTCOME.Lost));

    // a redelivered outcome publishes nothing
    const other = await recordIncidentAsync({
      shipmentId: shipment.id, type: 'delayed', customer: await logisticsAsync(),
    });
    const redelivered = await resolveExceptionAsync({
      exceptionId: other.exception.id, outcome: OUTCOME.Redelivered, customer: await logisticsAsync(),
    });
    assert.equal(redelivered.event, null);
  });
});

/* ================================================================= PRD-LOG-014 === */

describe('PRD-LOG-014 the cash collected on delivery', () => {
  test('AC-LOG-014-01-01', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m);
    const courier = await repository('Customer').insertAsync({
      email: `courier-${m}@example.com`, firstName: 'Courier', lastName: String(m), roles: ['Agent'],
    });
    const recorded = await recordCollectedCashAsync({
      shipmentId: shipment.id, courierId: courier.id, amount: 50, date: '2026-04-01T10:00:00.000Z',
    });
    assert.equal(recorded.ok, true, JSON.stringify(recorded).slice(0, 300));
    assert.equal(recorded.remittance.status, REMITTANCE_STATE.Expected);
    assert.equal(recorded.remittance.expected, 50);
    assert.equal(recorded.remittance.lines.length, 1);
    assert.equal(recorded.orderPaidBy, 'PRD-PAY-008 from the same confirmation');
    assert.equal(recorded.rule, 'BR-LOG-100');

    // a second delivery of the same run joins the same remittance
    const second = await shipmentAsync(mark());
    const again = await recordCollectedCashAsync({
      shipmentId: second.shipment.id,
      courierId: courier.id,
      amount: 25,
      date: '2026-04-01T14:00:00.000Z',
    });
    assert.equal(again.remittance.expected, 75);
    assert.equal(again.remittance.lines.length, 2);
  });

  test('AC-LOG-014-01-02', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m);
    const courier = await repository('Customer').insertAsync({
      email: `courier2-${m}@example.com`, firstName: 'Courier', lastName: String(m), roles: ['Agent'],
    });
    const recorded = await recordCollectedCashAsync({
      shipmentId: shipment.id, courierId: courier.id, amount: 40, runId: `RUN-${m}`,
    });
    assert.equal(recorded.remittance.runId, `RUN-${m}`);
    const denied = await recordRemittanceAsync({
      runId: `RUN-${m}`, remitted: 40, customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Logistics.Core.CashReconciliation.CreateEditDelete');

    const equal = await recordRemittanceAsync({
      runId: `RUN-${m}`, remitted: 40, customer: await financeAsync(),
    });
    assert.equal(equal.ok, true, JSON.stringify(equal).slice(0, 200));
    assert.equal(equal.status, REMITTANCE_STATE.Reconciled);
    assert.equal(equal.difference, 0);
    assert.equal(equal.financeAlerted, false);

    // a run that is short is a discrepancy, and finance is alerted
    const short = await shipmentAsync(mark());
    await recordCollectedCashAsync({
      shipmentId: short.shipment.id, courierId: courier.id, amount: 60, runId: `RUN2-${m}`,
    });
    const different = await recordRemittanceAsync({
      runId: `RUN2-${m}`, remitted: 55, customer: await financeAsync(),
    });
    assert.equal(different.status, REMITTANCE_STATE.Discrepancy);
    assert.equal(different.difference, -5);
    assert.equal(different.financeAlerted, true);
    assert.equal(different.eventCode, 'Log.CodDiscrepancy');
    const trail = await auditTrailAsync({
      entity: 'CodRemittance', entityId: different.remittance.id,
    });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-007'));
  });

  test('AC-LOG-014-01-03', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m);
    const courier = await repository('Customer').insertAsync({
      email: `courier3-${m}@example.com`, firstName: 'Courier', lastName: String(m), roles: ['Agent'],
    });
    await recordCollectedCashAsync({
      shipmentId: shipment.id, courierId: courier.id, amount: 30, runId: `RUN3-${m}`,
    });
    await recordRemittanceAsync({
      runId: `RUN3-${m}`, remitted: 20, customer: await financeAsync(),
    });
    const noNote = await resolveRemittanceAsync({
      runId: `RUN3-${m}`, customer: await financeAsync(),
    });
    assert.equal(noNote.ok, false, 'a resolution carries a note');
    const resolved = await resolveRemittanceAsync({
      runId: `RUN3-${m}`,
      note: 'the courier paid the difference the next morning',
      customer: await financeAsync(),
    });
    assert.equal(resolved.ok, true, JSON.stringify(resolved).slice(0, 200));
    assert.equal(resolved.remittance.status, REMITTANCE_STATE.Resolved);
    assert.equal(resolved.locked, true);
    const again = await resolveRemittanceAsync({
      runId: `RUN3-${m}`, note: 'again', customer: await financeAsync(),
    });
    assert.equal(again.ok, false, 'and it is locked afterwards');
    const trail = await auditTrailAsync({
      entity: 'CodRemittance', entityId: resolved.remittance.id,
    });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-007' && e.after?.locked === true));
  });

  test('AC-LOG-014-01-04', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m);
    const courier = await repository('Customer').insertAsync({
      email: `courier4-${m}@example.com`, firstName: 'Courier', lastName: String(m), roles: ['Agent'],
    });
    // with no delivery run in use the run is the courier and the delivery date
    const recorded = await recordCollectedCashAsync({
      shipmentId: shipment.id, courierId: courier.id, amount: 15, date: '2026-05-06T09:00:00.000Z',
    });
    assert.equal(recorded.runFrom, 'the courier and the delivery date');
    assert.equal(recorded.remittance.runId, `${courier.id}-2026-05-06`);
    assert.equal(recorded.remittance.date, '2026-05-06');

    // and with a run it is the run
    const withRun = await recordCollectedCashAsync({
      shipmentId: shipment.id, courierId: courier.id, amount: 5, runId: `ROUTE-${m}`,
    });
    assert.equal(withRun.runFrom, 'the delivery run');
    assert.equal(withRun.remittance.runId, `ROUTE-${m}`);
  });

  test('AC-LOG-014-01-05', async () => {
    const m = mark();
    const first = await shipmentAsync(m);
    const second = await shipmentAsync(mark());
    const partner = await repository('Vendor').insertAsync({
      name: `Cash partner ${m}`, email: `cash-${m}@example.com`, active: true,
    });
    await recordProofAsync({
      shipmentId: first.shipment.id,
      method: 'courier confirmation',
      collectedCodAmount: 50,
      customer: await logisticsAsync(),
    });
    const imported = await importPartnerRemittanceAsync({
      partnerId: partner.id,
      lines: [
        { trackingNumber: first.shipment.trackingNumber, amount: 50 },
        { trackingNumber: second.shipment.trackingNumber, amount: 20 },
        { trackingNumber: `UNKNOWN-${m}`, amount: 10 },
      ],
      customer: await financeAsync(),
    });
    assert.equal(imported.ok, true, JSON.stringify(imported).slice(0, 300));
    assert.equal(imported.matched.length, 1, 'the line with a collected amount is matched');
    assert.equal(imported.matched[0].difference, 0);
    assert.equal(imported.unmatched.length, 2, 'and the others are listed as exceptions');
    assert.equal(imported.listedAsExceptions, 2);
    assert.ok(imported.unmatched.some((u) => /no shipment/.test(u.reason)));
    assert.ok(imported.unmatched.some((u) => /no collected amount/.test(u.reason)));
    assert.ok((await remittancesAsync({})).some((r) => Number(r.id) === Number(imported.remittance.id)));
  });
});
