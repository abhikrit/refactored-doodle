// Batch H of PRD-LOG: the pre-dispatch change and the holding charge PRD-LOG-017 (8 ACs), the
// cross-border post PRD-LOG-016 (7) and the special handling PRD-LOG-019 (3). One test per AC.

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
import { setMockHealth } from '@product/mocks';
import {
  requestAddressChangeAsync, parcelAtOutletAsync, holdingChargeAsync, recordHoldingChargeAsync,
  handOverCheckAsync, runUncollectedTaskAsync, draftDeclarationAsync, submitDeclarationAsync,
  customsGateAsync, submitIpsEventsAsync, runGmsExchangeAsync, dutyForOrderAsync,
  eligibleCarriersAsync, setCarrierHandlingAsync, telemetryReadingAsync, hazardDocumentGateAsync,
  DECLARATION_STATE, PARCEL_STATE,
} from '../../packages/server/src/plugins/product-log/services/holding.js';
import { providers } from '../../packages/server/src/core/providers.js';
import { createShipmentForItemsAsync } from '../../packages/server/src/plugins/product-log/services/shipments.js';
import { saveServiceLevelAsync } from '../../packages/server/src/plugins/product-ord/services/service-levels.js';
import { carriersAsync } from '../../packages/server/src/plugins/product-log/services/carriers.js';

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

/** An order of one line, with a shipment where one is asked for. */
async function orderAsync(m, {
  shipment = false, international = false, specifications = null, trade = null, fulfilment = null,
} = {}) {
  const buyer = await buyerAsync();
  const order = await repository('Order').insertAsync({
    orderNumber: `HLD-${m}`,
    customerId: buyer.id,
    customerName: 'Amina Otieno',
    customerEmail: buyer.email,
    storeId: 1,
    stage: 'Paid',
    total: 120,
    currency: 'MWK',
    fulfilment,
    shippingAddress: { address1: `${m} Holding Road`, city: 'Lilongwe', county: 'Central' },
  });
  let product = (await repository('Product').getAllAsync((p) => p.published === true))[0];
  if (specifications || trade) {
    product = await repository('Product').insertAsync({
      name: `Handled item ${m}`,
      sku: `HND-${m}`,
      published: true,
      price: 120,
      specifications,
      isShipEnabled: true,
    });
  }
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: product.id,
    productName: product.name,
    sku: product.sku ?? `SKU-${product.id}`,
    quantity: 2,
    unitPrice: 60,
    subtotal: 120,
  });
  if (trade) {
    await repository('ProductTradeFields').insertAsync({ productId: product.id, ...trade });
  }
  let row = null;
  if (shipment) {
    const created = await createShipmentForItemsAsync({
      orderId: order.id,
      items: [{ orderItemId: item.id, quantity: 2 }],
      trackingNumber: `TRK-${m}`,
      customer: await logisticsAsync(),
    });
    assert.equal(created.ok, true, JSON.stringify(created).slice(0, 200));
    row = await repository('Shipment').updateAsync({
      ...created.shipment, international, s10Reference: international ? `RA${m}0000MW` : null,
    });
  }
  return {
    order, item, product, shipment: row,
  };
}

/* ======================================= PRD-LOG-017 the change and the charge ========= */

describe('PRD-LOG-017 pre-dispatch changes and the holding charge', () => {
  test('AC-LOG-017-01-01', async () => {
    const m = mark();
    const { order } = await orderAsync(m);
    const answer = await requestAddressChangeAsync({
      orderId: order.id,
      newAddress: { address1: `${m} New Road`, city: 'Lilongwe', county: 'Central' },
      newInstructions: 'leave it with the guard',
      customer: await buyerAsync(),
    });
    assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 220));
    assert.equal(answer.applied, true, 'the change is applied to the order');
    const after = await repository('Order').getByIdAsync(order.id);
    assert.equal(after.shippingAddress.address1, `${m} New Road`, 'the new address is on the order');
    assert.equal(after.deliveryInstructions, 'leave it with the guard', 'and so are the instructions');
    const trail = await auditTrailAsync({ entity: 'Order', entityId: order.id });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-008'), 'the change is audited as AUD-LOG-008');
  });

  test('AC-LOG-017-01-02', async () => {
    const m = mark();
    const dispatched = await orderAsync(m, { shipment: true });
    await repository('Shipment').updateAsync({
      ...dispatched.shipment, shippedDateUtc: new Date().toISOString(),
    });
    const refused = await requestAddressChangeAsync({
      orderId: dispatched.order.id,
      newAddress: { address1: `${m} Too Late Road`, city: 'Lilongwe' },
      customer: await buyerAsync(),
    });
    assert.equal(refused.ok, false, 'the change is refused once a parcel is on its way');
    assert.equal(refused.offered, false, 'and the form is not offered');
    assert.equal(refused.messageKey, 'Log.AddressChangeNotAllowed');
    assert.equal(refused.nothingChanged, true);

    // the second half of the criterion: the window the client sets has closed
    const open = await orderAsync(mark());
    await repository('Order').updateAsync({
      ...open.order, createdOnUtc: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString(),
    });
    const buyer = await buyerAsync();
    const closed = await withSettingsAsync({ 'log.addresschangewindowhours': 2 }, () => requestAddressChangeAsync({
      orderId: open.order.id,
      newInstructions: 'ring the bell',
      customer: buyer,
    }));
    assert.equal(closed.messageKey, 'Log.AddressChangeNotAllowed', 'a closed window refuses too');
    assert.equal(closed.reason, 'the change window has closed');
    assert.equal(closed.windowStated, true, 'and the window read the client setting');
  });

  test('AC-LOG-017-01-03', async () => {
    const m = mark();
    const { order } = await orderAsync(m);
    const method = (await repository('ShippingMethod').getAllAsync(() => true))[0];
    assert.ok(method, 'the shop offers a shipping method');
    await repository('OrderDeliveryQuote').insertAsync({
      orderId: order.id, shippingMethodId: method.id, fee: 4242, currency: 'MWK',
    });
    const refused = await requestAddressChangeAsync({
      orderId: order.id,
      newAddress: { address1: `${m} Far Road`, city: 'Mzuzu', county: 'Northern' },
      customer: await buyerAsync(),
    });
    assert.equal(refused.ok, false, JSON.stringify(refused).slice(0, 220));
    assert.equal(refused.messageKey, 'Log.AddressChangeFeeDiffers');
    assert.equal(refused.nothingChanged, true, 'and nothing is changed');
    assert.notEqual(Number(refused.feeNow), Number(refused.feeThen), 'the two fees differ');
  });

  test('AC-LOG-017-01-04', async () => {
    const m = mark();
    const made = await orderAsync(m, { shipment: true });
    const filter = providers('BR-LOG-160 action filter').find((p) => p.feature === 'PRD-LOG-017');
    assert.ok(filter, 'the LOG action filter is registered on BR-LOG-160');

    const before = await filter.fn({ action: 'AddressEdit', orderId: made.order.id });
    assert.equal(before.allowed, true, 'with no booking the native edit is allowed');

    await repository('CarrierBooking').insertAsync({
      shipmentId: made.shipment.id, carrier: 'DHL', status: 'Booked', bookedOnUtc: new Date().toISOString(),
    });
    const after = await filter.fn({ action: 'AddressEdit', orderId: made.order.id });
    assert.equal(after.allowed, false, 'the POST is refused while a booking is active');
    assert.equal(after.messageKey, 'Log.ShipmentLocked');
    assert.equal(after.rule, 'BR-LOG-160');
  });

  test('AC-LOG-017-02-01', async () => {
    const m = mark();
    const made = await orderAsync(m, { shipment: true, fulfilment: 'pickup' });
    const outlet = (await repository('StorePickupPoint').getAllAsync(() => true))[0];
    await repository('Shipment').updateAsync({
      ...made.shipment, readyForPickupDateUtc: new Date(Date.now() - 10 * DAY).toISOString(),
    });
    const parcel = await parcelAtOutletAsync({
      shipmentId: made.shipment.id, pickupPointId: outlet?.id ?? null,
    });
    assert.equal(parcel.ok, true, JSON.stringify(parcel).slice(0, 200));
    assert.equal(parcel.parcel.status, PARCEL_STATE.AtOutlet);

    // with neither value stated nothing accrues, and the two settings are named
    const unstated = await holdingChargeAsync({ shipmentId: made.shipment.id });
    assert.equal(unstated.chargeable, false, 'nothing accrues while no value is stated');
    assert.deepEqual(unstated.terms.settings, ['log.freestoragedays', 'log.dailystoragecharge']);

    const due = await withSettingsAsync(
      { 'log.freestoragedays': 3, 'log.dailystoragecharge': 50 },
      () => holdingChargeAsync({ shipmentId: made.shipment.id }),
    );
    assert.equal(due.daysAtOutlet, 10, 'ten days at the outlet');
    assert.equal(due.chargeableDays, 7, 'three of them free');
    assert.equal(due.accrued, 350, 'seven days at fifty a day');
    assert.equal(due.messageKey, 'Log.HoldingCharge');
    assert.match(due.message, /350/, 'the buyer sees the amount due');
    assert.equal(due.parcel.status, PARCEL_STATE.Chargeable, 'and the parcel is chargeable (SM-LOG-08)');
    assert.match(due.label, /decision HOLD-BILL pending/, 'the open decision is labelled');

    // the same amount is what PRD-TRK-012 puts in its reminder, through the owner of the charge
    const [holding] = providers('PRD-LOG-017 holding charge');
    assert.ok(holding, 'PRD-LOG-017 offers the charge to PRD-TRK-012');
    const forReminder = await withSettingsAsync(
      { 'log.freestoragedays': 3, 'log.dailystoragecharge': 50 },
      () => holding.fn({ shipmentId: made.shipment.id }),
    );
    assert.equal(forReminder.accrued, 350, 'the reminder carries the same figure');
    assert.equal(forReminder.messageKey, 'Log.HoldingCharge');
  });

  test('AC-LOG-017-02-02', async () => {
    const m = mark();
    const made = await orderAsync(m, { shipment: true, fulfilment: 'pickup' });
    const outlet = (await repository('StorePickupPoint').getAllAsync(() => true))[0];
    await repository('Shipment').updateAsync({
      ...made.shipment, readyForPickupDateUtc: new Date(Date.now() - 8 * DAY).toISOString(),
    });
    await parcelAtOutletAsync({ shipmentId: made.shipment.id, pickupPointId: outlet?.id ?? null });

    await withSettingsAsync({ 'log.freestoragedays': 2, 'log.dailystoragecharge': 20 }, async () => {
      const before = await handOverCheckAsync({ shipmentId: made.shipment.id });
      assert.equal(before.allowed, false, 'the hand-over waits for the charge');
      assert.equal(before.accrued, 120, 'six chargeable days at twenty');
      assert.match(before.shownToStaff, /120/, 'the accrued charge is shown to staff');
      assert.match(before.reason, /receipt|waived/, 'and the two ways to settle it are stated');

      const paid = await recordHoldingChargeAsync({
        shipmentId: made.shipment.id, outcome: 'paid', receiptReference: `RCT-${m}`,
        customer: await logisticsAsync(),
      });
      assert.equal(paid.ok, true, JSON.stringify(paid).slice(0, 200));
      const noReceipt = await recordHoldingChargeAsync({
        shipmentId: made.shipment.id, outcome: 'paid', customer: await logisticsAsync(),
      });
      assert.equal(noReceipt.ok, false, 'a payment carries its receipt reference');

      const after = await handOverCheckAsync({ shipmentId: made.shipment.id });
      assert.equal(after.allowed, true, 'and then the parcel may be handed over');
      assert.equal(after.chargeStatus, 'paid');
    });

    // the accrual stops at the moment it is settled
    const later = await withSettingsAsync(
      { 'log.freestoragedays': 2, 'log.dailystoragecharge': 20 },
      () => holdingChargeAsync({ shipmentId: made.shipment.id, at: new Date(Date.now() + 5 * DAY) }),
    );
    assert.equal(later.accrued, 120, 'nothing more accrues after it is settled');
    assert.equal(later.accrualStopped, true);
  });

  test('AC-LOG-017-02-03', async () => {
    const m = mark();
    const made = await orderAsync(m, { shipment: true, fulfilment: 'pickup' });
    const outlet = (await repository('StorePickupPoint').getAllAsync(() => true))[0];
    await repository('Shipment').updateAsync({
      ...made.shipment, readyForPickupDateUtc: new Date(Date.now() - 9 * DAY).toISOString(),
    });
    await parcelAtOutletAsync({ shipmentId: made.shipment.id, pickupPointId: outlet?.id ?? null });

    await withSettingsAsync({ 'log.freestoragedays': 1, 'log.dailystoragecharge': 10 }, async () => {
      const denied = await recordHoldingChargeAsync({
        shipmentId: made.shipment.id, outcome: 'waived', reason: 'the parcel was late', customer: await buyerAsync(),
      });
      assert.equal(denied.ok, false, 'a shopper cannot waive a charge');
      assert.equal(denied.permission, 'Logistics.Core.Exceptions.CreateEditDelete');

      const noReason = await recordHoldingChargeAsync({
        shipmentId: made.shipment.id, outcome: 'waived', customer: await logisticsAsync(),
      });
      assert.equal(noReason.ok, false, 'a waiver carries a reason');

      const waived = await recordHoldingChargeAsync({
        shipmentId: made.shipment.id,
        outcome: 'waived',
        reason: 'the outlet was closed for two of the days',
        customer: await logisticsAsync(),
      });
      assert.equal(waived.ok, true, JSON.stringify(waived).slice(0, 200));
      assert.equal(waived.parcel.chargeAccrued, 0, 'the charge is set to zero');
      const trail = await auditTrailAsync({ entity: 'OutletParcel', entityId: waived.parcel.id });
      assert.ok(trail.some((e) => e.event === 'AUD-LOG-009'), 'and the waiver is audited as AUD-LOG-009');
    });
  });

  test('AC-LOG-017-03-01', async () => {
    const m = mark();
    const made = await orderAsync(m, { shipment: true, fulfilment: 'pickup' });
    const outlet = (await repository('StorePickupPoint').getAllAsync(() => true))[0];
    const method = (await repository('ShippingMethod').getAllAsync(() => true))[0];
    await saveServiceLevelAsync({
      shippingMethodId: method.id, pickupDeadlineDays: 7, customer: await adminAsync(),
    });
    await repository('OrderDeliveryQuote').insertAsync({
      orderId: made.order.id, shippingMethodId: method.id, fee: 0,
    });
    await repository('Shipment').updateAsync({
      ...made.shipment, readyForPickupDateUtc: new Date(Date.now() - 12 * DAY).toISOString(),
    });
    await parcelAtOutletAsync({ shipmentId: made.shipment.id, pickupPointId: outlet?.id ?? null });

    const run = await withSettingsAsync(
      { 'log.returnafteruncollecteddays': 4 },
      () => runUncollectedTaskAsync({ storeId: 1 }),
    );
    assert.equal(run.ok, true);
    const mine = run.parcels.find((p) => Number(p.shipmentId) === Number(made.shipment.id));
    assert.ok(mine, `the parcel is flagged: ${JSON.stringify(run).slice(0, 220)}`);
    assert.equal(mine.status, PARCEL_STATE.Uncollected, 'it is flagged Uncollected');
    assert.equal(run.deadlineFrom, 'PRD-ORD-011 ServiceLevel.PickupDeadline', 'from the service level');
    assert.equal(run.noticeSentBy, 'PRD-TRK-012', 'the notice itself is PRD-TRK-012 (AC-TRK-012-03-02)');
    const returned = run.returnToSenderOpened
      .find((r) => Number(r.shipmentId) === Number(made.shipment.id));
    assert.ok(returned, 'past the return delay a return-to-sender exception is opened');
    assert.ok(returned.exceptionId, 'and it carries the LOG-013 exception');
    assert.equal(run.orderFlagAndEscalationBelongTo, 'PRD-ORD-011');
  });
});

/* ======================================= PRD-LOG-016 the cross-border =================== */

describe('PRD-LOG-016 international post', () => {
  test('AC-LOG-016-01-01', async () => {
    const m = mark();
    const made = await orderAsync(m, {
      shipment: true,
      international: true,
      specifications: { 'Cold chain': 'no' },
      trade: { hsCode: '0902.30', countryOfOrigin: 'MW' },
    });
    const draft = await draftDeclarationAsync({ shipmentId: made.shipment.id });
    assert.equal(draft.ok, true, JSON.stringify(draft).slice(0, 200));
    assert.equal(draft.declaration.status, DECLARATION_STATE.Draft);
    assert.equal(draft.declaration.lines.length, 1, 'one line of the order');
    const [line] = draft.declaration.lines;
    assert.equal(line.quantity, 2, 'with its quantity');
    assert.equal(line.value, 120, 'and its value');
    assert.equal(line.hsCode, '0902.30', 'the tariff code comes from the PRD-CAT-015 trade fields');
    assert.equal(line.countryOfOrigin, 'MW', 'and so does the country of origin');
    assert.equal(draft.declaration.totalValue, 120);
    assert.match(draft.note, /not stated/, 'the CDS field set is not stated in the specification');
  });

  test('AC-LOG-016-01-02', async () => {
    const m = mark();
    const complete = await orderAsync(m, {
      shipment: true, international: true, trade: { hsCode: '0902.30', countryOfOrigin: 'MW' },
    });
    const draft = await draftDeclarationAsync({ shipmentId: complete.shipment.id });
    const denied = await submitDeclarationAsync({
      declarationId: draft.declaration.id, customer: await buyerAsync(),
    });
    assert.equal(denied.ok, false, 'a shopper cannot submit a declaration');
    assert.equal(denied.permission, 'Logistics.Core.Operations.CreateEditDelete');

    const sent = await submitDeclarationAsync({
      declarationId: draft.declaration.id, customer: await logisticsAsync(),
    });
    assert.equal(sent.ok, true, JSON.stringify(sent).slice(0, 220));
    assert.equal(sent.integrated, true, 'it went through the CDS interface');
    assert.equal(sent.accepted, true);
    assert.equal(sent.declaration.status, DECLARATION_STATE.Accepted);
    assert.ok(sent.declaration.cdsReference, 'the response carries the customs reference');
    const trail = await auditTrailAsync({ entity: 'CustomsDeclaration', entityId: sent.declaration.id });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-013'), 'the submission is audited as AUD-LOG-013');

    // a declaration the system cannot accept comes back Rejected with its reasons
    const incomplete = await orderAsync(mark(), { shipment: true, international: true });
    const second = await draftDeclarationAsync({ shipmentId: incomplete.shipment.id });
    const rejected = await submitDeclarationAsync({
      declarationId: second.declaration.id, customer: await logisticsAsync(),
    });
    assert.equal(rejected.declaration.status, DECLARATION_STATE.Rejected);
    assert.ok(rejected.reasons.length > 0, 'with the reasons the system gave');
  });

  test('AC-LOG-016-01-03', async () => {
    const m = mark();
    const made = await orderAsync(m, {
      shipment: true, international: true, trade: { hsCode: '0902.30', countryOfOrigin: 'MW' },
    });
    const refused = await customsGateAsync({ shipmentId: made.shipment.id });
    assert.equal(refused.allowed, false, 'dispatch is refused while the declaration is not accepted');
    assert.equal(refused.messageKey, 'Log.CustomsNotAccepted');
    assert.equal(refused.rule, 'BR-LOG-150');

    const draft = await draftDeclarationAsync({ shipmentId: made.shipment.id });
    await submitDeclarationAsync({
      declarationId: draft.declaration.id, customer: await logisticsAsync(),
    });
    const allowed = await customsGateAsync({ shipmentId: made.shipment.id });
    assert.equal(allowed.allowed, true, 'once accepted the parcel may be dispatched');

    // a domestic parcel is not touched by the rule
    const domestic = await orderAsync(mark(), { shipment: true });
    const open = await customsGateAsync({ shipmentId: domestic.shipment.id });
    assert.equal(open.allowed, true);
    assert.equal(open.international, false);
  });

  test('AC-LOG-016-02-01', async () => {
    const m = mark();
    const made = await orderAsync(m, { shipment: true, international: true });
    const reference = made.shipment.s10Reference;
    const submitted = await submitIpsEventsAsync({
      events: [{ reference, code: 'EDA', occurredOnUtc: new Date().toISOString() }],
    });
    assert.equal(submitted.ok, true, JSON.stringify(submitted).slice(0, 220));
    assert.equal(submitted.accepted, 1, 'the IPS event is accepted by the PRD-TRK-002 hub');
    const events = await repository('TrackingEvent')
      .getAllAsync((e) => e.reference === reference);
    assert.ok(events.length > 0, 'the hub holds the event');
    assert.equal(events[0].eventCode, 'DEPARTED_HUB', 'under the common code of the mapping table');
    assert.equal(events[0].status, 'Applied', 'and it is applied to the shipment');
    assert.equal(Number(events[0].shipmentId), Number(made.shipment.id), 'so it reaches the buyer timeline');
  });

  test('AC-LOG-016-04-01', async () => {
    const m = mark();
    const made = await orderAsync(m, { shipment: true, international: true });
    const reference = made.shipment.s10Reference;
    const mapped = await submitIpsEventsAsync({
      events: [{ reference, code: 'EDC', occurredOnUtc: new Date().toISOString() }],
    });
    assert.equal(mapped.accepted, 1, 'a mapped code is translated');
    const held = await repository('TrackingEvent')
      .getAllAsync((e) => e.reference === reference && e.sourceCode === 'EDC');
    assert.equal(held[0].eventCode, 'CUSTOMS_HELD', 'EDC becomes the common code CUSTOMS_HELD');

    const unmapped = await submitIpsEventsAsync({
      events: [{ reference, code: `ZZ${m}`, occurredOnUtc: new Date().toISOString() }],
    });
    assert.equal(unmapped.rejected, 1, 'an unmapped code is rejected');
    assert.equal(unmapped.unmappedGoTo, 'the PRD-TRK-002 review queue');
    const rejected = await repository('TrackingEvent')
      .getOneAsync((e) => e.sourceCode === `ZZ${m}`);
    assert.equal(rejected.status, 'Rejected', 'and it waits in the review queue');
    assert.match(rejected.rejectionReason, /no mapping/);
  });

  test('AC-LOG-016-03-01', async () => {
    const denied = await runGmsExchangeAsync({ customer: await buyerAsync() });
    assert.equal(denied.ok, false, 'a shopper cannot run the exchange');

    const run = await runGmsExchangeAsync({ customer: await logisticsAsync() });
    assert.equal(run.ok, true, JSON.stringify(run).slice(0, 220));
    assert.equal(run.integrated, true, 'the GMS interface answered');
    assert.equal(run.run.status, 'Completed', 'and the run is logged with its result');
    assert.equal(run.run.system, 'GMS');
    assert.ok(run.run.sent && run.run.received, 'with what was sent and received');
    assert.match(run.dataSet, /not stated/, 'the data set itself is not stated in the kit');
  });

  test('AC-LOG-016-05-01', async () => {
    const m = mark();
    const { order } = await orderAsync(m, { international: true });
    const shown = await dutyForOrderAsync({ orderId: order.id });
    assert.equal(shown.ok, true, JSON.stringify(shown).slice(0, 200));
    assert.equal(shown.shown, true, 'the duty an integrated system returned is shown');
    assert.equal(shown.amount, 14.4, 'with its amount');
    assert.ok(shown.source, 'and its source');
    assert.deepEqual(shown.shownIn, ['the order page', 'the tracking page']);

    // nothing is shown where no system returns one
    setMockHealth('Customs.Duty', 'failing');
    try {
      const none = await dutyForOrderAsync({ orderId: order.id });
      assert.equal(none.shown, false, 'with no answer nothing is shown');
      assert.equal(none.amount, null);
    } finally {
      setMockHealth('Customs.Duty', 'healthy');
    }
  });
});

/* ======================================= PRD-LOG-019 special handling =================== */

describe('PRD-LOG-019 cold chain and hazardous goods', () => {
  test('AC-LOG-019-01-01', async () => {
    const m = mark();
    const made = await orderAsync(m, {
      shipment: true, specifications: { 'Cold chain': 'yes' },
    });
    const carriers = await carriersAsync({ storeId: 1 });
    const cold = carriers[0].systemName;
    const set = await setCarrierHandlingAsync({
      systemName: cold, isColdChain: true, customer: await adminAsync(),
    });
    assert.equal(set.ok, true, JSON.stringify(set).slice(0, 200));
    const denied = await setCarrierHandlingAsync({
      systemName: cold, isColdChain: true, customer: await buyerAsync(),
    });
    assert.equal(denied.ok, false, 'a shopper cannot flag a carrier');

    const eligible = await eligibleCarriersAsync({ productIds: [made.product.id] });
    assert.equal(eligible.needs.coldChain, true, 'the specification attribute is read from the product');
    assert.ok(eligible.eligible.includes(cold), 'the cold-chain carrier is eligible');
    const other = eligible.refused.find((r) => r.carrier !== cold);
    assert.ok(other, 'a carrier without the flag is refused');
    assert.match(other.reasons[0], /cold-chain/);
    assert.equal(eligible.rule, 'BR-LOG-040');
  });

  test('AC-LOG-019-01-02', async () => {
    const m = mark();
    const made = await orderAsync(m, { shipment: true, specifications: { 'Cold chain': 'yes' } });
    const unstated = await telemetryReadingAsync({ shipmentId: made.shipment.id, reading: 30 });
    assert.equal(unstated.inRange, null, 'with no range stated nothing is judged');
    assert.deepEqual(unstated.settings, ['log.coldchainlow', 'log.coldchainhigh']);

    const inside = await telemetryReadingAsync({
      shipmentId: made.shipment.id, reading: 4, range: { low: 2, high: 8 },
    });
    assert.equal(inside.inRange, true, 'a reading inside the range changes nothing');

    const outside = await telemetryReadingAsync({
      shipmentId: made.shipment.id, reading: 19, range: { low: 2, high: 8 }, customer: await logisticsAsync(),
    });
    assert.equal(outside.inRange, false, 'a reading outside it is an exception');
    assert.equal(outside.exceptionEvent, 'PRD-TRK-002', 'a TRK-002 exception event is recorded');
    assert.ok(outside.incident, `a LOG-013 incident is opened: ${JSON.stringify(outside).slice(0, 200)}`);
    assert.equal(outside.incident.reasonCode ?? outside.incident.type, 'damaged');
    assert.equal(outside.openedForReview, true, 'and it waits for review');
    const events = await repository('TrackingEvent')
      .getAllAsync((e) => e.reference === made.shipment.trackingNumber);
    assert.ok(events.some((e) => e.eventCode === 'EXCEPTION'), 'the hub holds the exception event');
  });

  test('AC-LOG-019-02-01', async () => {
    const m = mark();
    const made = await orderAsync(m, {
      shipment: true, specifications: { Hazardous: 'class 3' },
    });
    const carriers = await carriersAsync({ storeId: 1 });
    const certified = carriers[0].systemName;
    await setCarrierHandlingAsync({
      systemName: certified, hazardClasses: ['class 3'], customer: await adminAsync(),
    });
    const eligible = await eligibleCarriersAsync({ productIds: [made.product.id] });
    assert.deepEqual(eligible.needs.hazardClasses, ['class 3']);
    assert.ok(eligible.eligible.includes(certified), 'only a certified carrier is eligible');
    const refused = eligible.refused.find((r) => r.carrier !== certified);
    assert.match(refused.reasons[0], /hazard class class 3/);

    const held = await hazardDocumentGateAsync({ shipmentId: made.shipment.id });
    assert.equal(held.allowed, false, 'dispatch waits for the documents');
    assert.equal(held.hazardous, true);
    assert.deepEqual(held.hazardClasses, ['class 3']);

    await repository('Shipment').updateAsync({
      ...await repository('Shipment').getByIdAsync(made.shipment.id),
      documentDownloadIds: [101],
    });
    const open = await hazardDocumentGateAsync({ shipmentId: made.shipment.id });
    assert.equal(open.allowed, true, 'once they are attached it may go');

    const ordinary = await orderAsync(mark(), { shipment: true });
    const nothing = await hazardDocumentGateAsync({ shipmentId: ordinary.shipment.id });
    assert.equal(nothing.allowed, true, 'an ordinary parcel is not held');
    assert.equal(nothing.hazardous, false);
  });
});
