// Batch G of PRD-LOG: the carrier connector framework PRD-LOG-021 (10 ACs) and the adapters built
// on it - PRD-LOG-006 DHL (4), PRD-LOG-025 FedEx (3), PRD-LOG-026 G4S (3), PRD-LOG-027 Skynet (3),
// PRD-LOG-028 Wells Fargo (3), PRD-LOG-029 Aramex (3), PRD-LOG-030 shipping lines (3) and
// PRD-LOG-031 the Malawi Post delivery partners (2). One test per AC.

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
  carriersAsync, capabilityOfAsync, saveCarrierRuleAsync, assignCarrierAsync,
  reassignCarrierAsync, bookCarrierAsync, cancelBookingAsync, bookingsAsync,
  uploadCarrierLabelAsync, carrierCallbackAsync, runCarrierPollTaskAsync, shipmentTrackerAsync,
  markCarrierUpdatesUnavailableAsync, recordManualMilestoneAsync, partnerJobListAsync,
  CARRIER_LABEL_CONTEXT, BOOKING_STATE,
} from '../../packages/server/src/plugins/product-log/services/carriers.js';
import { saveReferenceAsync, referencesAsync } from '../../packages/server/src/plugins/product-log/services/addresses.js';
import { createShipmentForItemsAsync } from '../../packages/server/src/plugins/product-log/services/shipments.js';
import { labelAsync } from '../../packages/server/src/plugins/product-log/services/labels.js';
import { saveServiceAreaAsync } from '../../packages/server/src/plugins/product-log/services/coverage.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const logisticsAsync = () => byEmail('logistics@example.com');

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

/** A shipment of its own, ready for a carrier. */
async function shipmentAsync(m, { carrier = null, weightKg = 3 } = {}) {
  const buyer = await buyerAsync();
  const order = await repository('Order').insertAsync({
    orderNumber: `CAR-${m}`,
    customerId: buyer.id,
    customerName: 'Amina Otieno',
    customerEmail: buyer.email,
    storeId: 1,
    stage: 'Paid',
    total: 30,
    shippingAddress: { address1: `${m} Carrier Road`, city: 'Lilongwe', county: 'Central' },
  });
  const product = (await repository('Product').getAllAsync((p) => p.published === true))[0];
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: product.id,
    productName: product.name,
    sku: product.sku ?? `SKU-${product.id}`,
    quantity: 1,
    unitPrice: 30,
    subtotal: 30,
  });
  const created = await createShipmentForItemsAsync({
    orderId: order.id,
    items: [{ orderItemId: item.id, quantity: 1 }],
    carrier,
    totalWeight: weightKg,
    customer: await logisticsAsync(),
  });
  assert.equal(created.ok, true, JSON.stringify(created).slice(0, 200));
  if (carrier) {
    await repository('Shipment').updateAsync({ ...created.shipment, carrier });
  }
  return { order, item, shipment: await repository('Shipment').getByIdAsync(created.shipment.id) };
}

/** What every adapter's first criterion asks: the capability record it declares. */
async function capabilityCriterionAsync(systemName, feature) {
  const capability = await capabilityOfAsync(systemName);
  assert.ok(capability, `${systemName} is installed`);
  assert.equal(capability.feature, feature);
  assert.ok(Array.isArray(capability.capabilities), 'it lists the operations it supports');
  assert.ok(Array.isArray(capability.notSupported), 'and the ones it does not');
  const connector = providers('IC-LOG-01').find((p) => p.systemName === systemName);
  assert.ok(connector, 'it is registered on the connector');
  for (const operation of capability.notSupported) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await connector.fn({ operation, request: {} });
    assert.equal(answer.notSupported, true, `${operation} answers NotSupported`);
    assert.ok(answer.manualPath, 'and offers the manual path');
  }
  return capability;
}

/** What the second criterion asks: an event of that carrier reaches the hub. */
async function trackingCriterionAsync(systemName, m) {
  const capability = await capabilityOfAsync(systemName);
  const { shipment } = await shipmentAsync(m, { carrier: systemName });
  await repository('Shipment').updateAsync({ ...shipment, trackingNumber: `${systemName}-${m}` });
  if (!capability.capabilities.includes('Track')) {
    const marked = await markCarrierUpdatesUnavailableAsync({ shipmentId: shipment.id });
    assert.equal(marked.marked, true, 'the shipment says carrier updates are not available');
    return { tracked: false, shipment };
  }
  const polled = await runCarrierPollTaskAsync({ storeId: 1 });
  const mine = polled.polled.filter((p) => p.carrier === systemName
    && Number(p.shipmentId) === Number(shipment.id));
  assert.ok(mine.length >= 1, `${systemName} was polled: ${JSON.stringify(polled.polled).slice(0, 200)}`);
  assert.equal(polled.passedTo, 'PRD-TRK-002');
  const events = await repository('TrackingEvent')
    .getAllAsync((e) => e.reference === `${systemName}-${m}`);
  assert.ok(events.length >= 1, 'the events are in the hub');
  return { tracked: true, shipment };
}

/** What the third criterion asks: with no tracking API the timeline shows platform events only. */
async function noApiCriterionAsync(systemName, m) {
  const capability = await capabilityOfAsync(systemName);
  const { shipment } = await shipmentAsync(m, { carrier: systemName });
  await repository('Shipment').updateAsync({
    ...shipment, trackingNumber: `MANUAL-${systemName}-${m}`,
  });
  const marked = await markCarrierUpdatesUnavailableAsync({ shipmentId: shipment.id });
  if (capability.capabilities.includes('Track')) {
    assert.equal(marked.marked, false, 'this carrier does report events, so nothing is marked');
    assert.match(marked.reason, /reports events/);
    return;
  }
  assert.equal(marked.marked, true);
  assert.equal(marked.shipment.carrierUpdatesAvailable, false);
  assert.equal(marked.timelineShows, 'platform events only');
  // the waybill is recorded by hand, and it finds the shipment
  const reference = await saveReferenceAsync({
    shipmentId: shipment.id, type: 'carrier waybill', value: `WB-${systemName}-${m}`,
  });
  assert.equal(reference.ok, true, JSON.stringify(reference));
  assert.ok((await referencesAsync(shipment.id)).some((r) => r.value === `WB-${systemName}-${m}`));
}

/* ================================================================= PRD-LOG-021 === */

describe('PRD-LOG-021 the carrier connector framework', () => {
  test('AC-LOG-021-01-01', async () => {
    const installed = await carriersAsync({});
    assert.ok(installed.length >= 8, 'every adapter of the chapter is installed');
    for (const carrier of installed) {
      // eslint-disable-next-line no-await-in-loop
      const capability = await capabilityOfAsync(carrier.systemName);
      assert.ok(Array.isArray(capability.serviceLevels), 'its service levels');
      assert.ok(Array.isArray(capability.labelFormats), 'its label formats');
      for (const operation of ['GetRates', 'Book', 'GetLabel', 'Track', 'HandleCallback', 'Cancel']) {
        assert.equal(
          capability.capabilities.includes(operation) || capability.notSupported.includes(operation),
          true,
          `${carrier.systemName} declares a flag for ${operation}`,
        );
      }
    }
    const withRates = installed.filter((c) => (c.capabilities ?? []).includes('GetRates'));
    assert.ok(withRates.length >= 1, 'a carrier that offers checkout rates implements the rate method');
  });

  test('AC-LOG-021-01-02', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m, { carrier: 'Skynet' });
    // Skynet has no tracking API in the kit: the operation answers NotSupported
    const connector = providers('IC-LOG-01').find((p) => p.systemName === 'Skynet');
    const answer = await connector.fn({ operation: 'Track', shipment, request: {} });
    assert.equal(answer.notSupported, true);
    assert.ok(answer.manualPath, 'the screen is offered the manual path');

    // and the manual label goes through the upload host for the LOG carrier-label context
    const refused = await uploadCarrierLabelAsync({
      shipmentId: shipment.id,
      fileName: `label-${m}.exe`,
      contentType: 'application/octet-stream',
      bytes: Buffer.from('MZ'),
      customer: await logisticsAsync(),
    });
    assert.equal(refused.ok, false, 'an executable is refused by the upload host');
    const stored = await uploadCarrierLabelAsync({
      shipmentId: shipment.id,
      fileName: `label-${m}.pdf`,
      contentType: 'application/pdf',
      bytes: Buffer.from('%PDF-1.4 a label'),
      customer: await logisticsAsync(),
    });
    assert.equal(stored.ok, true, JSON.stringify(stored));
    assert.equal(stored.context, CARRIER_LABEL_CONTEXT);
    const download = await repository('Download').getByIdAsync(stored.downloadId);
    assert.equal(download.context, CARRIER_LABEL_CONTEXT);
  });

  test('AC-LOG-021-01-03', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m, { carrier: 'DHL' });
    const first = await bookCarrierAsync({
      shipmentId: shipment.id, carrierSystemName: 'DHL', customer: await logisticsAsync(),
    });
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 300));
    assert.equal(first.idempotencyKey, `SH-${shipment.id}-1`);
    // the retry after a timeout carries the same key and makes no second active booking
    const retry = await bookCarrierAsync({
      shipmentId: shipment.id, carrierSystemName: 'DHL', customer: await logisticsAsync(),
    });
    assert.equal(retry.alreadyBooked, true, JSON.stringify(retry).slice(0, 200));
    assert.equal(retry.oneActiveBooking, true);
    assert.equal(retry.idempotencyKey, first.idempotencyKey);
    const active = (await bookingsAsync({ shipmentId: shipment.id }))
      .filter((b) => b.status === BOOKING_STATE.Booked);
    assert.equal(active.length, 1, 'one active booking only');
    assert.equal(retry.rule, 'BR-LOG-041');
  });

  test('AC-LOG-021-01-04', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m, { carrier: 'DHL' });
    const tracker = await shipmentTrackerAsync({ shipmentId: shipment.id });
    assert.equal(tracker.ok, true);
    assert.equal(tracker.tracker, 'PRD-TRK-002 hub tracker');
    assert.equal(tracker.overridesIShipmentService, false,
      'IShipmentService has one owner, so LOG overrides nothing');
    assert.equal(tracker.rule, 'BR-LOG-042');
    assert.match(tracker.url, /^\/track\//);
  });

  test('AC-LOG-021-01-05', async () => {
    const m = mark();
    // the DHL adapter declares the reverse booking of RET-003 through the same connector
    const booking = await bookCarrierAsync({
      returnShipmentId: 900 + Number(String(m).slice(-3)),
      carrierSystemName: 'DHL',
      returnReference: `RET-${m}`,
      customer: await logisticsAsync(),
    });
    assert.equal(booking.ok, true, JSON.stringify(booking).slice(0, 300));
    assert.ok(booking.booking.returnShipmentId, 'the booking is linked to the return shipment');
    assert.equal(booking.booking.shipmentId, null, 'and not to a native shipment');
    assert.ok(booking.trackingNumber, 'a tracking reference comes back');
    assert.match(booking.returnReferenceFor, /PRD-RET-003/);
    assert.equal(booking.idempotencyKey.startsWith('RS-'), true);
  });

  test('AC-LOG-021-02-01', async () => {
    const m = mark();
    const area = await saveServiceAreaAsync({
      county: `Carrier district ${m}`, customer: await adminAsync(),
    });
    const denied = await saveCarrierRuleAsync({
      carrierSystemName: 'DHL', priority: 10, customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    await saveCarrierRuleAsync({
      carrierSystemName: 'Aramex',
      priority: 50,
      serviceAreaId: area.area.id,
      customer: await adminAsync(),
    });
    await saveCarrierRuleAsync({
      carrierSystemName: 'DHL',
      priority: 10,
      serviceAreaId: area.area.id,
      weightFrom: 0,
      weightTo: 10,
      customer: await adminAsync(),
    });
    const { shipment } = await shipmentAsync(m, { weightKg: 4 });
    const assigned = await assignCarrierAsync({
      shipmentId: shipment.id, address: { county: `Carrier district ${m}` }, weightKg: 4,
    });
    assert.equal(assigned.carrierSystemName, 'DHL', 'the first matching rule by priority');
    assert.match(assigned.from, /priority 10/);
    assert.equal(assigned.rule, 'BR-LOG-040');

    // with no rule matching, the default carrier applies
    const elsewhere = await withSettingsAsync({
      'log.defaultcarrier': 'FedEx',
    }, () => assignCarrierAsync({
      shipmentId: shipment.id, address: { county: `Nowhere ${m}` }, weightKg: 4,
    }));
    assert.equal(elsewhere.carrierSystemName, 'FedEx');
    assert.equal(elsewhere.from, 'the default carrier');
    assert.equal(elsewhere.defaultStated, true);
  });

  test('AC-LOG-021-02-02', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m, { carrier: 'DHL' });
    const booked = await bookCarrierAsync({
      shipmentId: shipment.id, carrierSystemName: 'DHL', customer: await logisticsAsync(),
    });
    assert.equal(booked.ok, true);
    const noReason = await reassignCarrierAsync({
      shipmentId: shipment.id, carrierSystemName: 'FedEx', customer: await logisticsAsync(),
    });
    assert.equal(noReason.ok, false, 'an override carries a reason');
    const moved = await reassignCarrierAsync({
      shipmentId: shipment.id,
      carrierSystemName: 'FedEx',
      reason: 'DHL cannot reach that district this week',
      customer: await logisticsAsync(),
    });
    assert.equal(moved.ok, true, JSON.stringify(moved).slice(0, 200));
    assert.equal(moved.oldBookingCancelled, true, 'the active booking is cancelled first');
    assert.equal(moved.shipment.carrier, 'FedEx');
    const old = await repository('CarrierBooking').getByIdAsync(booked.booking.id);
    assert.equal(old.status, BOOKING_STATE.Cancelled);
    const trail = await auditTrailAsync({ entity: 'Shipment', entityId: shipment.id });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-004' && e.after?.reason));
  });

  test('AC-LOG-021-03-01', async () => {
    const m = mark();
    const area = await saveServiceAreaAsync({
      county: `Shopping district ${m}`, customer: await adminAsync(),
    });
    for (const carrier of ['DHL', 'Aramex']) {
      // eslint-disable-next-line no-await-in-loop
      await saveCarrierRuleAsync({
        carrierSystemName: carrier,
        priority: 20,
        serviceAreaId: area.area.id,
        rateShopping: true,
        customer: await adminAsync(),
      });
    }
    const { shipment } = await shipmentAsync(m, { weightKg: 2 });
    const assigned = await assignCarrierAsync({
      shipmentId: shipment.id, address: { county: `Shopping district ${m}` }, weightKg: 2,
    });
    assert.equal(assigned.ok, true, JSON.stringify(assigned).slice(0, 300));
    assert.match(assigned.from, /rate shopping/);
    assert.ok(assigned.quotes.length >= 2, 'both carriers answered');
    assert.equal(assigned.cheapest.amount, Math.min(...assigned.quotes.map((q) => q.amount)),
      'the cheapest quote is chosen');
    assert.equal(assigned.carrierSystemName, assigned.cheapest.carrier);
    const fresh = await repository('Shipment').getByIdAsync(shipment.id);
    assert.ok((fresh.carrierQuotes ?? []).length >= 2, 'and both quotes are stored with the shipment');
  });

  test('AC-LOG-021-04-01', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m, { carrier: 'DHL' });
    await repository('Shipment').updateAsync({ ...shipment, trackingNumber: `CB-${m}` });
    const unauthenticated = await carrierCallbackAsync({
      carrierSystemName: 'DHL',
      credentials: 'wrong',
      events: [{ reference: `CB-${m}`, code: 'IN_TRANSIT' }],
      sourceIp: '203.0.113.9',
    });
    assert.equal(unauthenticated.ok, false);
    assert.equal(unauthenticated.status, 401);
    assert.equal(unauthenticated.nothingPassedOn, true);
    const trail = await auditTrailAsync({ entity: 'Carrier' });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-003' && e.outcome === 'rejected'),
      'the failed check is audited');

    const accepted = await withSettingsAsync({
      'log.carriercallbacktoken.dhl': `token-${m}`,
    }, () => carrierCallbackAsync({
      carrierSystemName: 'DHL',
      credentials: `token-${m}`,
      events: [{ reference: `CB-${m}`, code: 'IN_TRANSIT' }],
      sourceIp: '203.0.113.9',
    }));
    assert.equal(accepted.ok, true, JSON.stringify(accepted).slice(0, 200));
    assert.equal(accepted.authenticated, true);
    assert.equal(accepted.by, 'token');
    assert.equal(accepted.passedTo, 'PRD-TRK-002');

    // a carrier that does not push is not called back at all
    const polledOnly = await carrierCallbackAsync({
      carrierSystemName: 'FedEx', credentials: 'x', events: [],
    });
    assert.equal(polledOnly.notSupported, true);
  });

  test('AC-LOG-021-04-02', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m, { carrier: 'FedEx' });
    await repository('Shipment').updateAsync({ ...shipment, trackingNumber: `POLL-${m}` });
    const answer = await runCarrierPollTaskAsync({ storeId: 1 });
    assert.equal(answer.ok, true);
    assert.ok(answer.carriers.includes('FedEx'), 'a carrier that only polls is in the task');
    assert.equal(answer.carriers.includes('DHL'), false, 'and one that pushes is not');
    assert.equal(answer.passedTo, 'PRD-TRK-002');
    assert.equal(answer.intervalStated, (await getSettingAsync('log.carrierpollintervalseconds', 1)) != null);
    const mine = answer.polled.find((p) => Number(p.shipmentId) === Number(shipment.id));
    assert.ok(mine, JSON.stringify(answer.polled).slice(0, 200));
    assert.ok(mine.events >= 1, 'its events were read');
    const events = await repository('TrackingEvent').getAllAsync((e) => e.reference === `POLL-${m}`);
    assert.ok(events.length >= 1, 'and passed to the hub');
  });
});

/* ================================================================= PRD-LOG-006 === */

describe('PRD-LOG-006 the DHL adapter', () => {
  test('AC-LOG-006-01-01', async () => {
    const capability = await capabilityCriterionAsync('DHL', 'PRD-LOG-006');
    assert.ok(capability.capabilities.includes('Book'), 'DHL books');
    assert.ok(capability.serviceLevels.includes('Express'), 'with its service levels');
    assert.ok(capability.note, 'and the note that no 5.00 plugin is verifiable from source');
  });

  test('AC-LOG-006-01-02', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m, { carrier: 'DHL' });
    const booked = await bookCarrierAsync({
      shipmentId: shipment.id, carrierSystemName: 'DHL', customer: await logisticsAsync(),
    });
    assert.equal(booked.ok, true, JSON.stringify(booked).slice(0, 300));
    assert.ok(booked.trackingNumber, 'the DHL waybill number comes back');
    const fresh = await repository('Shipment').getByIdAsync(shipment.id);
    assert.equal(fresh.trackingNumber, booked.trackingNumber,
      'and it is the shipment tracking number');
    assert.ok((await referencesAsync(shipment.id)).some((r) => r.type === 'carrier waybill'),
      'stored as the carrier reference');
    assert.equal(booked.labelStored, true, 'and the DHL label is stored for printing');
    const label = await labelAsync({ shipmentId: shipment.id, customer: await logisticsAsync() });
    assert.equal(label.ok, true, JSON.stringify(label).slice(0, 200));
    assert.equal(label.from, 'the carrier', 'the label is the carrier’s own');
    assert.equal(label.contract, 'IC-LOG-01 GetLabel');
  });

  test('AC-LOG-006-01-03', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m, { carrier: 'DHL' });
    await repository('Shipment').updateAsync({ ...shipment, trackingNumber: `DHL-EV-${m}` });
    const pushed = await withSettingsAsync({
      'log.carriercallbacktoken.dhl': `token-${m}`,
    }, () => carrierCallbackAsync({
      carrierSystemName: 'DHL',
      credentials: `token-${m}`,
      events: [{ reference: `DHL-EV-${m}`, code: 'in-transit', location: 'Nairobi' }],
    }));
    assert.equal(pushed.ok, true, JSON.stringify(pushed).slice(0, 200));
    const events = await repository('TrackingEvent').getAllAsync((e) => e.reference === `DHL-EV-${m}`);
    assert.ok(events.length >= 1, 'the DHL status code reached the hub');
    assert.ok(events.some((e) => e.code === 'IN_TRANSIT' || e.mappedCode === 'IN_TRANSIT'),
      `it was mapped to the common event list: ${JSON.stringify(events[0]).slice(0, 200)}`);
  });

  test('AC-LOG-006-01-04', async () => {
    // the gaps of a licensed plugin are reported as NotSupported in its capability record
    const capability = await capabilityOfAsync('WellsFargo');
    assert.ok(capability.notSupported.includes('GetLabel'),
      'a carrier with no label API reports GetLabel as NotSupported');
    const connector = providers('IC-LOG-01').find((p) => p.systemName === 'WellsFargo');
    const answer = await connector.fn({ operation: 'GetLabel', request: {} });
    assert.equal(answer.notSupported, true);
    assert.match(answer.manualPath, /upload the carrier label/);
    assert.equal(answer.uploadContext, CARRIER_LABEL_CONTEXT);
    // and the label is then produced from the client template instead (LOG-007)
    const m = mark();
    const { shipment } = await shipmentAsync(m, { carrier: 'WellsFargo' });
    await repository('Shipment').updateAsync({ ...shipment, trackingNumber: `WF-${m}` });
    const label = await labelAsync({ shipmentId: shipment.id, customer: await logisticsAsync() });
    assert.equal(label.ok, true, JSON.stringify(label).slice(0, 200));
    assert.equal(label.from, 'the client template');
  });
});

/* ========================================== PRD-LOG-025 to PRD-LOG-031 ========= */

describe('PRD-LOG-025 the FedEx adapter', () => {
  test('AC-LOG-025-01-01', async () => {
    const capability = await capabilityCriterionAsync('FedEx', 'PRD-LOG-025');
    assert.ok(capability.capabilities.includes('Track'));
  });

  test('AC-LOG-025-01-02', async () => {
    const answer = await trackingCriterionAsync('FedEx', mark());
    assert.equal(answer.tracked, true);
  });

  test('AC-LOG-025-01-03', async () => {
    await noApiCriterionAsync('FedEx', mark());
  });
});

describe('PRD-LOG-026 the G4S adapter', () => {
  test('AC-LOG-026-01-01', async () => {
    await capabilityCriterionAsync('G4S', 'PRD-LOG-026');
  });

  test('AC-LOG-026-01-02', async () => {
    const answer = await trackingCriterionAsync('G4S', mark());
    assert.equal(answer.tracked, true);
  });

  test('AC-LOG-026-01-03', async () => {
    await noApiCriterionAsync('G4S', mark());
  });
});

describe('PRD-LOG-027 the Skynet adapter', () => {
  test('AC-LOG-027-01-01', async () => {
    const capability = await capabilityCriterionAsync('Skynet', 'PRD-LOG-027');
    assert.ok(capability.notSupported.includes('Track'),
      'no tracking API is recorded for Skynet');
  });

  test('AC-LOG-027-01-02', async () => {
    const answer = await trackingCriterionAsync('Skynet', mark());
    assert.equal(answer.tracked, false,
      'Skynet reports nothing, so the parcel is followed by platform events');
  });

  test('AC-LOG-027-01-03', async () => {
    await noApiCriterionAsync('Skynet', mark());
  });
});

describe('PRD-LOG-028 the Wells Fargo adapter', () => {
  test('AC-LOG-028-01-01', async () => {
    await capabilityCriterionAsync('WellsFargo', 'PRD-LOG-028');
  });

  test('AC-LOG-028-01-02', async () => {
    const answer = await trackingCriterionAsync('WellsFargo', mark());
    assert.equal(answer.tracked, true);
  });

  test('AC-LOG-028-01-03', async () => {
    await noApiCriterionAsync('WellsFargo', mark());
  });
});

describe('PRD-LOG-029 the Aramex adapter', () => {
  test('AC-LOG-029-01-01', async () => {
    await capabilityCriterionAsync('Aramex', 'PRD-LOG-029');
  });

  test('AC-LOG-029-01-02', async () => {
    const answer = await trackingCriterionAsync('Aramex', mark());
    assert.equal(answer.tracked, true);
  });

  test('AC-LOG-029-01-03', async () => {
    await noApiCriterionAsync('Aramex', mark());
  });
});

describe('PRD-LOG-030 the shipping lines and agents', () => {
  test('AC-LOG-030-01-01', async () => {
    const capability = await capabilityCriterionAsync('ShippingLines', 'PRD-LOG-030');
    assert.ok(capability.serviceLevels.includes('Sea freight'));
    assert.equal(capability.capabilities.length, 0,
      'bookings with a line are made outside the platform');
    assert.ok(capability.note);
  });

  test('AC-LOG-030-01-02', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m, { carrier: 'ShippingLines' });
    await repository('Shipment').updateAsync({ ...shipment, trackingNumber: `BL-${m}` });
    const reference = await saveReferenceAsync({
      shipmentId: shipment.id, type: 'bill of lading', value: `BL-${m}`,
    });
    assert.equal(reference.ok, true, JSON.stringify(reference));
    // a milestone of the line reaches the hub and is mapped to the common list
    const milestone = await recordManualMilestoneAsync({
      shipmentId: shipment.id, code: 'DEPARTED_HUB', location: 'Mombasa', actor: 'logistics',
    });
    assert.equal(milestone.ok, true, JSON.stringify(milestone));
    assert.equal(milestone.hub, 'PRD-TRK-002');
    const events = await repository('TrackingEvent').getAllAsync((e) => e.reference === `BL-${m}`);
    assert.ok(events.length >= 1, 'the milestone is on the timeline');
  });

  test('AC-LOG-030-01-03', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m, { carrier: 'ShippingLines' });
    await repository('Shipment').updateAsync({ ...shipment, trackingNumber: `SEA-${m}` });
    const milestone = await recordManualMilestoneAsync({
      shipmentId: shipment.id, code: 'ARRIVED_HUB', note: 'typed in by the agent desk',
    });
    assert.equal(milestone.source, 'manual', 'the source of a hand-entered milestone is manual');
    const events = await repository('TrackingEvent').getAllAsync((e) => e.reference === `SEA-${m}`);
    assert.ok(events.length >= 1);
    assert.ok(events.some((e) => (e.source ?? e.sourceCode) === 'manual'),
      `${JSON.stringify(events[0]).slice(0, 200)}`);
  });
});

describe('PRD-LOG-031 the Malawi Post delivery partners', () => {
  test('AC-LOG-031-01-01', async () => {
    const m = mark();
    const capability = await capabilityOfAsync('MalawiPostNetwork');
    assert.equal(capability.feature, 'PRD-LOG-031');
    const area = await saveServiceAreaAsync({
      county: `Partner district ${m}`, customer: await adminAsync(),
    });
    await saveCarrierRuleAsync({
      carrierSystemName: 'MalawiPostNetwork',
      priority: 5,
      serviceAreaId: area.area.id,
      customer: await adminAsync(),
    });
    const { shipment } = await shipmentAsync(m);
    const assigned = await assignCarrierAsync({
      shipmentId: shipment.id, address: { county: `Partner district ${m}` },
    });
    assert.equal(assigned.carrierSystemName, 'MalawiPostNetwork',
      'the shipment is assigned to the partner');
    const booked = await bookCarrierAsync({
      shipmentId: shipment.id,
      carrierSystemName: 'MalawiPostNetwork',
      customer: await logisticsAsync(),
    });
    assert.equal(booked.ok, true, JSON.stringify(booked).slice(0, 200));
    assert.ok(booked.trackingNumber, 'and the operations the partner supports are used');
  });

  test('AC-LOG-031-01-02', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m, { carrier: 'ShippingLines' });
    await repository('Shipment').updateAsync({ ...shipment, trackingNumber: `JOB-${m}` });
    const list = await partnerJobListAsync({ carrierSystemName: 'ShippingLines' });
    assert.equal(list.ok, true, JSON.stringify(list).slice(0, 200));
    assert.equal(list.printable, true, 'the partner works from a printable list');
    assert.deepEqual(list.exportable, ['csv', 'pdf']);
    assert.equal(list.handOverRecordedManually, true,
      'and its hand-over and delivery are recorded by hand');
    const job = list.jobs.find((j) => Number(j.shipmentId) === Number(shipment.id));
    assert.ok(job, JSON.stringify(list.jobs).slice(0, 200));
    assert.ok(job.destination !== undefined, 'with the destination');
    assert.ok(job.orderNumber, 'and the order');
  });
});
