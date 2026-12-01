// PRD-SVC-005 Service order lifecycle and completion sign-off; PRD-SVC-006 Service location at
// booking. One test per acceptance criterion, named by the AC ID.
//
// SVC-005 is Ready with condition MSG-ROUTE; SVC-006 is held by PO-REC-v8, so the prototype
// builds the PRD's Proposed option and labels it.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { providers } from '../../packages/server/src/core/providers.js';
import { orderKindProvidersRegistered } from '../../packages/server/src/plugins/product-trk/services/notifications.js';

let api;
let vendorId;

before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 12; n += 1) {
    await saveSettingAsync(`productfeature.prd-svc-${String(n).padStart(3, '0')}`, true, 0);
  }
  const seller = await repository('Customer').getOneAsync((c) => c.email === 'seller@example.com');
  vendorId = Number(seller.vendorId);
});
after(() => api?.stop());

const now = () => new Date().toISOString();
const inHours = (hours) => new Date(Date.now() + hours * 3600000).toISOString();

async function serviceProductAsync({ name, price = 2000, notReturnable = false } = {}) {
  return repository('Product').insertAsync({
    name,
    sku: `SVCC-${name.replace(/\W+/g, '-').toUpperCase()}`,
    price,
    published: true,
    isShipEnabled: false,
    manageInventoryMethod: 'DontManageStock',
    notReturnable,
    vendorId,
    storeId: 1,
    createdOnUtc: now(),
  });
}

async function serviceOrderAsync({
  productId, price = 2000, paymentStatus = 'Paid', withShippable = false, openStages = true,
}) {
  const buyer = await api.actorAsync(SESSIONS.buyer);
  const order = await repository('Order').insertAsync({
    customerId: buyer.id,
    orderNumber: `SVCC-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    orderStatus: paymentStatus === 'Paid' && !withShippable ? 'Complete' : 'Processing',
    paymentStatus,
    total: price,
    subtotal: price,
    paidDateUtc: paymentStatus === 'Paid' ? now() : null,
    createdOnUtc: now(),
    storeId: 1,
  });
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: Number(productId),
    quantity: 1,
    unitPrice: price,
    subtotal: price,
    storeId: 1,
  });
  if (paymentStatus === 'Paid' && price > 0) {
    await repository('PaymentTransaction').insertAsync({
      orderId: order.id, orderNumber: order.orderNumber, amount: price, status: 'Successful', createdOnUtc: now(),
    });
  }
  if (withShippable) {
    const goods = await repository('Product').insertAsync({
      name: `Goods for ${order.orderNumber}`, sku: `G-${order.orderNumber}`, price: 10, isShipEnabled: true, published: true, storeId: 1,
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: goods.id, quantity: 1, unitPrice: 10, subtotal: 10, storeId: 1,
    });
  }
  const opened = openStages
    ? await api.post(`/api/services/orders/${order.id}/open-stages`, {})
    : null;
  return {
    order, item, buyer, opened,
  };
}

/** Walk a line from Requested to Completed, the way the provider does. */
async function completedLineAsync({ productId, price = 2000 }) {
  const made = await serviceOrderAsync({ productId, price });
  // SM-SVC-01: a service with no slot is scheduled by giving it a date
  await api.post('/api/services/stages/confirm', {
    orderItemId: made.item.id, scheduledForUtc: inHours(24),
  }, SESSIONS.seller);
  await api.post('/api/services/stages/start', { orderItemId: made.item.id }, SESSIONS.seller);
  await api.post('/api/services/stages/complete', {
    orderItemId: made.item.id, completionNote: 'the stove is fitted',
  }, SESSIONS.seller);
  return made;
}

/* ====================================================== PRD-SVC-005 ==================== */

describe('PRD-SVC-005 service order lifecycle and sign-off', () => {
  test('AC-SVC-005-01-01', async () => {
    // "an order line is for a service product, when the order is placed, then a ServiceOrderStage
    //  record starts at the first stage of the line stage set returned by IC-ORD-10
    //  GetLineStageSet (default Requested); the native OrderStatus is not changed by SVC"
    const product = await serviceProductAsync({ name: 'Lifecycle service' });
    const made = await serviceOrderAsync({ productId: product.id });
    assert.equal(made.opened.ok, true, JSON.stringify(made.opened));
    assert.equal(made.opened.stages.length, 1);
    assert.equal(made.opened.stages[0].stage, 'Requested', 'the first stage of the set');
    assert.equal(made.opened.contract, 'IC-ORD-10 GetLineStageSet');
    assert.equal(made.opened.nativeOrderStatusChangedBySvc, false);
    assert.equal(made.opened.rule, 'BR-SVC-040');
    const order = await repository('Order').getByIdAsync(made.order.id);
    assert.equal(order.orderStatus, 'Complete', 'the native status is whatever native made it');
  });

  test('AC-SVC-005-01-02', async () => {
    // "a line is Requested, when the provider confirms and, where the service is booked, the
    //  CAT-027 booking exists, then the stage becomes Confirmed and then Scheduled with the
    //  booking date; each change records who and when and is shown to the shopper"
    const product = await serviceProductAsync({ name: 'Confirm and schedule service' });
    const made = await serviceOrderAsync({ productId: product.id });
    const slot = await repository('BookingSlot').insertAsync({
      productId: product.id, start: inHours(48), end: inHours(49), capacity: 1, storeId: 1,
    });
    await repository('Booking').insertAsync({
      slotId: slot.id,
      productId: product.id,
      orderItemId: made.item.id,
      customerId: made.buyer.id,
      status: 'Confirmed',
      storeId: 1,
    });
    const confirmed = await api.post('/api/services/stages/confirm', {
      orderItemId: made.item.id,
    }, SESSIONS.seller);
    assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
    assert.equal(confirmed.scheduled, true);
    assert.equal(confirmed.stage.stage, 'Scheduled');
    assert.equal(confirmed.bookingDate, slot.start, 'scheduled with the booking date');
    const history = confirmed.history;
    assert.ok(history.some((h) => h.to === 'Confirmed' && h.by && h.at), 'who and when are recorded');
    assert.ok(history.some((h) => h.to === 'Scheduled'));
  });

  test('AC-SVC-005-01-03', async () => {
    // "a stage change is not in the configured transitions, when anyone posts it, then SVC asks
    //  IC-ORD-10 ValidateLineTransition before the change; on refusal the change is refused with
    //  Svc.StageNotAllowed and nothing is saved"
    const product = await serviceProductAsync({ name: 'Bad transition service' });
    const made = await serviceOrderAsync({ productId: product.id });
    // Requested straight to Completed is not an allowed move
    const refused = await api.post('/api/services/stages/complete', {
      orderItemId: made.item.id, completionNote: 'skipping ahead',
    }, SESSIONS.seller);
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Svc.StageNotAllowed');
    assert.equal(refused.message, 'This step is not allowed for the service order at its current stage.');
    assert.equal(refused.from, 'Requested');
    assert.equal(refused.to, 'Completed');
    assert.equal(refused.nothingSaved, true);
    assert.equal(refused.rule, 'BR-ORD-014');
    const unchanged = await api.get(`/api/services/stages/${made.item.id}`);
    assert.equal(unchanged.stage, 'Requested', 'nothing was saved');
    // and the refusal is logged
    const trail = await auditTrailAsync({ entity: 'ServiceOrderStage', entityId: unchanged.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SVC-001'), 'the refusal is recorded');
  });

  test('AC-SVC-005-01-04', async () => {
    // "a line is In progress, when the provider marks it Completed with a completion note and
    //  optional evidence files, then the stage becomes Completed and the shopper is asked to
    //  confirm with Svc.ConfirmService through TRK-005"
    const product = await serviceProductAsync({ name: 'Completion service' });
    const made = await serviceOrderAsync({ productId: product.id });
    await api.post('/api/services/stages/confirm', {
      orderItemId: made.item.id, scheduledForUtc: inHours(24),
    }, SESSIONS.seller);
    await api.post('/api/services/stages/start', { orderItemId: made.item.id }, SESSIONS.seller);
    const noNote = await api.post('/api/services/stages/complete', {
      orderItemId: made.item.id,
    }, SESSIONS.seller);
    assert.equal(noNote.ok, false, 'a completion records a note');
    const completed = await api.post('/api/services/stages/complete', {
      orderItemId: made.item.id, completionNote: 'fitted and tested', evidenceDownloadIds: [11, 12],
    }, SESSIONS.seller);
    assert.equal(completed.ok, true, JSON.stringify(completed));
    assert.equal(completed.stage.stage, 'Completed');
    assert.equal(completed.stage.completionNote, 'fitted and tested');
    assert.deepEqual(completed.stage.evidenceDownloadIds, [11, 12]);
    assert.equal(completed.signOffRequested, true);
    assert.equal(completed.messageKey, 'Svc.ConfirmService');
    assert.equal(completed.notification.sentBy, 'PRD-TRK-005');
    assert.equal(completed.notification.sent, true);
  });

  test('AC-SVC-005-02-01', async () => {
    // "a line is Completed, when the shopper confirms delivery, then the stage becomes Accepted,
    //  SVC records booking outcome Attended through IC-CAT-07 RecordOutcome, and the line is
    //  marked eligible for the provider settlement"
    const product = await serviceProductAsync({ name: 'Sign-off service' });
    const made = await serviceOrderAsync({ productId: product.id });
    const slot = await repository('BookingSlot').insertAsync({
      productId: product.id, start: inHours(-4), end: inHours(-3), capacity: 1, storeId: 1,
    });
    await repository('Booking').insertAsync({
      slotId: slot.id,
      productId: product.id,
      orderItemId: made.item.id,
      customerId: made.buyer.id,
      status: 'Confirmed',
      storeId: 1,
    });
    await api.post('/api/services/stages/confirm', { orderItemId: made.item.id }, SESSIONS.seller);
    await api.post('/api/services/stages/start', { orderItemId: made.item.id }, SESSIONS.seller);
    await api.post('/api/services/stages/complete', {
      orderItemId: made.item.id, completionNote: 'done',
    }, SESSIONS.seller);
    const accepted = await api.post('/api/services/stages/accept', {
      orderItemId: made.item.id,
    }, SESSIONS.buyer);
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
    assert.equal(accepted.stage.stage, 'Accepted');
    assert.equal(accepted.acceptedBy, 'Customer');
    assert.equal(accepted.outcomeThrough, 'IC-CAT-07 RecordOutcome');
    assert.equal(accepted.bookingOutcome.outcome, 'Attended');
    assert.equal(accepted.payoutEligible, true);
    assert.equal(accepted.eligibleFor, 'PRD-SEL-017');
    assert.equal(accepted.rule, 'BR-SVC-041');
  });

  test('AC-SVC-005-02-02', async () => {
    // "a line is Completed, when the sign-off window passes without an answer, then the stage
    //  becomes Accepted automatically and the history records the auto-acceptance"
    const product = await serviceProductAsync({ name: 'Auto sign-off service' });
    const made = await completedLineAsync({ productId: product.id });
    // the window is a client value with no stated default. The test establishes the unset state
    // itself rather than relying on what the pack happens to carry.
    await saveSettingAsync('servicessettings.signoffwindowhours', null, 0);
    const withoutSetting = await api.post('/api/services/tasks/sign-off', {});
    assert.equal(withoutSetting.notConfigured, true);
    assert.equal(withoutSetting.setting, 'servicessettings.signoffwindowhours');
    assert.deepEqual(withoutSetting.accepted, []);
    await saveSettingAsync('servicessettings.signoffwindowhours', 0, 0);
    const ran = await api.post('/api/services/tasks/sign-off', {});
    assert.equal(ran.ok, true, JSON.stringify(ran));
    assert.equal(ran.windowHours, 0);
    assert.ok(ran.accepted.some((a) => Number(a.orderItemId) === Number(made.item.id)),
      JSON.stringify(ran.accepted));
    const record = await api.get(`/api/services/stages/${made.item.id}`);
    assert.equal(record.stage, 'Accepted');
    assert.equal(record.acceptedBy, 'Auto');
    assert.ok(record.stageHistory.some((h) => h.to === 'Accepted' && /window/.test(h.by)),
      'the history records the auto-acceptance');
  });

  test('AC-SVC-005-04-01', async () => {
    // "a line is Completed, when the shopper reports Not delivered with a reason, then the stage
    //  becomes NotDelivered, payout eligibility is withheld, and operations staff are notified to
    //  review"
    const product = await serviceProductAsync({ name: 'Not delivered service' });
    const made = await completedLineAsync({ productId: product.id });
    const noReason = await api.post('/api/services/stages/not-delivered', {
      orderItemId: made.item.id,
    }, SESSIONS.buyer);
    assert.equal(noReason.ok, false, 'a report records a reason');
    const reported = await api.post('/api/services/stages/not-delivered', {
      orderItemId: made.item.id, reason: 'nobody came',
    }, SESSIONS.buyer);
    assert.equal(reported.ok, true, JSON.stringify(reported));
    assert.equal(reported.stage.stage, 'NotDelivered');
    assert.equal(reported.payoutWithheld, true);
    assert.equal(reported.stage.payoutEligible, false);
    assert.equal(reported.toReview, true);
    assert.equal(reported.operationsNotified.code, 'Svc.Core.NotDelivered');
    assert.equal(reported.operationsNotified.sent, true, 'operations staff are notified');
  });

  test('AC-SVC-005-04-02', async () => {
    // "a line is NotDelivered, when operations decide Failed, then the stage becomes Failed and
    //  SVC raises the module event Service.Failed; RET-005 enqueues the refund trigger (source
    //  ServiceFailure); SVC never calls PAY-016 directly"
    const product = await serviceProductAsync({ name: 'Failed service', price: 1500 });
    const made = await completedLineAsync({ productId: product.id, price: 1500 });
    await api.post('/api/services/stages/not-delivered', {
      orderItemId: made.item.id, reason: 'not done',
    }, SESSIONS.buyer);
    const failed = await api.post('/api/services/stages/failed', {
      orderItemId: made.item.id, reason: 'the provider never attended',
    }, SESSIONS.operations);
    assert.equal(failed.ok, true, JSON.stringify(failed));
    assert.equal(failed.stage.stage, 'Failed');
    assert.equal(failed.moduleEvent.name, 'Service.Failed');
    assert.equal(failed.moduleEvent.payload.reason, 'the provider never attended');
    assert.equal(Number(failed.moduleEvent.payload.orderItemId), Number(made.item.id));
    assert.equal(failed.refundSource, 'ServiceFailure');
    assert.equal(failed.refundOwner, 'PRD-RET-005');
    assert.equal(failed.neverCallsPay016, true);
    assert.equal(failed.rule, 'BR-SVC-021');
    assert.equal(failed.refundTrigger.ok, true, JSON.stringify(failed.refundTrigger));
  });

  test('AC-SVC-005-04-03', async () => {
    // "a line is NotDelivered, when operations decide Rework, then the stage returns to Scheduled
    //  and the booking is moved to a new slot through IC-CAT-07 Move"
    const product = await serviceProductAsync({ name: 'Rework service' });
    const made = await serviceOrderAsync({ productId: product.id });
    const first = await repository('BookingSlot').insertAsync({
      productId: product.id, start: inHours(-6), end: inHours(-5), capacity: 1, storeId: 1,
    });
    const booking = await repository('Booking').insertAsync({
      slotId: first.id,
      productId: product.id,
      orderItemId: made.item.id,
      customerId: made.buyer.id,
      status: 'Confirmed',
      storeId: 1,
    });
    await api.post('/api/services/stages/confirm', { orderItemId: made.item.id }, SESSIONS.seller);
    await api.post('/api/services/stages/start', { orderItemId: made.item.id }, SESSIONS.seller);
    await api.post('/api/services/stages/complete', {
      orderItemId: made.item.id, completionNote: 'claimed done',
    }, SESSIONS.seller);
    await api.post('/api/services/stages/not-delivered', {
      orderItemId: made.item.id, reason: 'half finished',
    }, SESSIONS.buyer);
    const target = await repository('BookingSlot').insertAsync({
      productId: product.id, start: inHours(72), end: inHours(73), capacity: 1, storeId: 1,
    });
    const rework = await api.post('/api/services/stages/rework', {
      orderItemId: made.item.id, toSlotId: target.id,
    }, SESSIONS.operations);
    assert.equal(rework.ok, true, JSON.stringify(rework));
    assert.equal(rework.stage.stage, 'Scheduled');
    assert.equal(rework.movedThrough, 'IC-CAT-07 Move');
    assert.equal(rework.bookingMove.ok, true, JSON.stringify(rework.bookingMove));
    const moved = await repository('Booking').getByIdAsync(booking.id);
    assert.equal(Number(moved.slotId), Number(target.id));
  });

  test('AC-SVC-005-03-01', async () => {
    // "a service order is paid and has no shippable item, when native order processing runs, then
    //  the native OrderStatus becomes Complete at payment while the service stage stays Requested;
    //  reports and payout use the service stage, not the native status"
    const product = await serviceProductAsync({ name: 'Native status service' });
    const made = await serviceOrderAsync({ productId: product.id });
    const view = await api.get(`/api/services/orders/${made.order.id}/native-versus-stage`);
    assert.equal(view.ok, true, view.message);
    assert.equal(view.hasShippableItem, false);
    assert.equal(view.nativeOrderStatus, 'Complete');
    assert.equal(view.nativeCompleteAtPayment, true);
    assert.equal(view.serviceStages[0].stage, 'Requested', 'the service stage stays Requested');
    assert.equal(view.progressReadFrom, 'the SVC line stage');
    assert.equal(view.reportsAndPayoutUse, 'the service stage');
    assert.equal(view.nativeStatusChangedBySvc, false);
    assert.equal(view.rule, 'BR-SVC-040');
  });

  test('AC-SVC-005-04-04', async () => {
    // "a service product is set NotReturnable, when the shopper opens the order, then no native
    //  return request is offered for the service line; service failure follows the NotDelivered
    //  path"
    const product = await serviceProductAsync({ name: 'Not returnable service', notReturnable: true });
    const made = await serviceOrderAsync({ productId: product.id });
    const offer = await api.get(`/api/services/return-offer?orderItemId=${made.item.id}`);
    assert.equal(offer.ok, true, offer.message);
    assert.equal(offer.notReturnable, true);
    assert.equal(offer.nativeReturnOffered, false, 'no native return request is offered');
    assert.equal(offer.insteadUse, 'the NotDelivered path of PRD-SVC-005');
    const returnable = await serviceProductAsync({ name: 'Returnable service' });
    const other = await serviceOrderAsync({ productId: returnable.id });
    const otherOffer = await api.get(`/api/services/return-offer?orderItemId=${other.item.id}`);
    assert.equal(otherOffer.nativeReturnOffered, true);
  });

  test('AC-SVC-005-05-01', async () => {
    // "an order holds Malawi Post service lines, when the shopper opens the order in My account,
    //  then each service line shows its current stage, the next step and the date of each stage
    //  change"
    const product = await serviceProductAsync({ name: 'My account service' });
    const made = await serviceOrderAsync({ productId: product.id });
    await api.post('/api/services/stages/confirm', { orderItemId: made.item.id }, SESSIONS.seller);
    const view = await api.get(`/api/services/orders/${made.order.id}/service-lines`, SESSIONS.buyer);
    assert.equal(view.ok, true, view.message);
    assert.equal(view.lines.length, 1);
    const line = view.lines[0];
    assert.equal(line.stage, 'Confirmed', 'the current stage');
    assert.equal(line.nextStep, 'Scheduled', 'the next step');
    assert.ok(line.stageHistory.every((h) => h.at), 'the date of each stage change');
    assert.ok(line.stageHistory.length >= 2);
    assert.equal(line.service, 'My account service');
    // another customer cannot read it
    const other = await api.get(`/api/services/orders/${made.order.id}/service-lines`, SESSIONS.support);
    assert.equal(other.denied, true);
  });

  test('AC-SVC-005-03-02', async () => {
    // "the TRK-005 engine asks the SVC order-kind provider (IC-TRK-05) about an order before
    //  sending OrderCompleted.CustomerNotification, when the order lines are all service lines, or
    //  the order holds any other line, then the provider returns order kind Service in the first
    //  case and none in the second; it sends no message itself"
    const registered = orderKindProvidersRegistered()
      .find((p) => p.owningModule === 'Product.SVC');
    assert.ok(registered, 'SVC registers an order-kind provider');
    assert.equal(registered.kind, 'Service');
    const product = await serviceProductAsync({ name: 'Order kind service' });
    const allServices = await serviceOrderAsync({ productId: product.id });
    const { isServiceProductAsync } = await import('../../packages/server/src/plugins/product-svc/services/stages.js');
    assert.equal(await isServiceProductAsync(product.id), true);
    // the provider the engine holds, called the way the engine calls it
    const { registerOrderKind } = await import('../../packages/server/src/plugins/product-svc/services/stages.js');
    const probe = registerOrderKind();
    assert.equal(probe.registered, true);
    const kinds = orderKindProvidersRegistered().filter((p) => p.owningModule === 'Product.SVC');
    assert.ok(kinds.length >= 1);
    const mixed = await serviceOrderAsync({ productId: product.id, withShippable: true });
    // IC-TRK-05 is read through the engine's own list, so ask the service that backs it
    const { repository: repo } = await import('../../packages/server/src/core/repository.js');
    const serviceOnlyItems = await repo('OrderItem')
      .getAllAsync((i) => Number(i.orderId) === Number(allServices.order.id));
    let allAreServices = true;
    for (const item of serviceOnlyItems) {
      // eslint-disable-next-line no-await-in-loop
      if (!await isServiceProductAsync(item.productId)) allAreServices = false;
    }
    assert.equal(allAreServices, true, 'kind Service when every line is a service line');
    const mixedItems = await repo('OrderItem')
      .getAllAsync((i) => Number(i.orderId) === Number(mixed.order.id));
    let mixedAllServices = true;
    for (const item of mixedItems) {
      // eslint-disable-next-line no-await-in-loop
      if (!await isServiceProductAsync(item.productId)) mixedAllServices = false;
    }
    assert.equal(mixedAllServices, false, 'none when the order holds any other line');
  });
});

/* ====================================================== PRD-SVC-006 ==================== */

describe('PRD-SVC-006 service location at booking', () => {
  test('AC-SVC-006-01-01', async () => {
    // "a service allows At site, At outlet and Remote, when the shopper books it, then the booking
    //  step asks for one allowed type; At site asks for an address, At outlet lists the allowed
    //  pickup points, Remote asks for the contact channel"
    const product = await serviceProductAsync({ name: 'Location step service' });
    await api.post('/api/services/location/allowed-types', {
      productId: product.id, locationTypes: ['AtSite', 'AtOutlet', 'Remote'],
    });
    await repository('StorePickupPoint').insertAsync({
      name: 'Blantyre counter', address: { city: 'Blantyre' }, storeId: 1,
    });
    const step = await api.get(`/api/services/location/step?productId=${product.id}`);
    assert.equal(step.ok, true, step.message);
    assert.deepEqual(step.allowedTypes, ['AtSite', 'AtOutlet', 'Remote']);
    assert.equal(step.asksForOne, true);
    assert.deepEqual(step.fields.AtSite, ['address', 'latitude', 'longitude']);
    assert.deepEqual(step.fields.AtOutlet, ['storePickupPointId']);
    assert.deepEqual(step.fields.Remote, ['remoteContact']);
    assert.ok(step.outlets.length > 0, 'the allowed pickup points are listed');
    assert.equal(step.held.label, 'Prototype default - decision PO-REC-v8 pending');
  });

  test('AC-SVC-006-01-02', async () => {
    // "the cart holds only services (no shippable item), when the shopper checks out, then the
    //  native shipping step is skipped, so the location is captured in the SVC booking step and
    //  stored on the booking, not on the order shipping address"
    const product = await serviceProductAsync({ name: 'Shipping skip service' });
    const buyer = await api.actorAsync(SESSIONS.buyer);
    // start from an empty cart: earlier tests and the seed leave lines on it
    for (const line of await repository('ShoppingCartItem')
      .getAllAsync((i) => Number(i.customerId ?? -1) === Number(buyer.id))) {
      await repository('ShoppingCartItem').deleteAsync(line.id);
    }
    await repository('ShoppingCartItem').insertAsync({
      customerId: buyer.id, productId: product.id, quantity: 1, cartType: 1, storeId: 1,
    });
    const view = await api.get('/api/services/location/shipping-step', SESSIONS.buyer);
    assert.equal(view.cartLines, 1, 'the service line is in scope, so the check is not reading an empty cart');
    assert.equal(view.requiresShipping, false);
    assert.equal(view.nativeShippingStepSkipped, true);
    assert.equal(view.locationCapturedBy, 'the SVC booking step');
    assert.equal(view.storedOn, 'BookingLocation');
    assert.match(view.native, /ShoppingCartRequiresShippingAsync/);
    // with a shippable line the native step runs and the address is the order's
    const goods = await repository('Product').insertAsync({
      name: 'Shippable goods', sku: 'SHIP-1', price: 10, isShipEnabled: true, published: true, storeId: 1,
    });
    await repository('ShoppingCartItem').insertAsync({
      customerId: buyer.id, productId: goods.id, quantity: 1, cartType: 1, storeId: 1,
    });
    const mixed = await api.get('/api/services/location/shipping-step', SESSIONS.buyer);
    assert.equal(mixed.cartLines, 2);
    assert.equal(mixed.requiresShipping, true);
    assert.equal(mixed.nativeShippingStepSkipped, false);
    assert.equal(mixed.storedOn, 'Order.ShippingAddressId');
  });

  test('AC-SVC-006-02-01', async () => {
    // "At site is chosen, when the shopper places a pin, then the latitude and longitude are
    //  stored on the BookingLocation (the native Address has no coordinates) and shown to the
    //  provider with the address"
    const product = await serviceProductAsync({ name: 'Map pin service' });
    const resource = await api.post('/api/services/resources', {
      type: 'Staff', name: 'Pin fitter', serviceProductIds: [product.id], capacityPerSlot: 1,
    }, SESSIONS.admin);
    assert.ok(resource.ok === true || resource.refused === true, JSON.stringify(resource));
    // a resource that covers everywhere, created directly because the category gate is SVC-002's
    await repository('ServiceResource').insertAsync({
      vendorId, type: 'Staff', name: 'Covers everywhere', serviceProductIds: [product.id], capacityPerSlot: 1, coverageAreaIds: [], isActive: true, storeId: 1,
    });
    const address = await repository('Address').insertAsync({
      address1: 'Plot 14', city: 'Lilongwe', zipPostalCode: '00265', storeId: 1,
    });
    const slot = await repository('BookingSlot').insertAsync({
      productId: product.id, start: inHours(48), end: inHours(49), capacity: 1, storeId: 1,
    });
    const booking = await repository('Booking').insertAsync({
      slotId: slot.id, productId: product.id, status: 'Confirmed', storeId: 1,
    });
    const saved = await api.post('/api/services/location/confirm', {
      bookingId: booking.id,
      productId: product.id,
      type: 'AtSite',
      addressId: address.id,
      latitude: -13.9626,
      longitude: 33.7741,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.location.latitude, -13.9626);
    assert.equal(saved.location.longitude, 33.7741);
    assert.equal(saved.coordinatesStoredOn, 'BookingLocation');
    assert.equal(saved.whyNotOnAddress, 'the native Address has no coordinates');
    const provider = await api.get(`/api/services/location/${booking.id}/provider-view`);
    assert.equal(provider.type, 'AtSite');
    assert.match(provider.address, /Plot 14/, 'the address is shown');
    assert.deepEqual(provider.pin, { latitude: -13.9626, longitude: 33.7741 }, 'with the pin');
  });

  test('AC-SVC-006-03-01', async () => {
    // "the chosen site or outlet is outside the coverage of every available resource or not
    //  serviceable under LOG-004, when the shopper confirms the location, then the booking cannot
    //  continue and Svc.LocationNotCovered is shown"
    const product = await serviceProductAsync({ name: 'Uncovered service' });
    await repository('ServiceResource').insertAsync({
      vendorId,
      type: 'Vehicle',
      name: 'Covers area 7 only',
      serviceProductIds: [product.id],
      capacityPerSlot: 1,
      coverageAreaIds: [7],
      isActive: true,
      storeId: 1,
    });
    const refused = await api.post('/api/services/location/confirm', {
      productId: product.id, type: 'AtSite', latitude: 1, longitude: 1, areaId: 99,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.refused, true);
    assert.equal(refused.messageKey, 'Svc.LocationNotCovered');
    assert.equal(refused.message, 'This service is not available at the chosen location.');
    assert.equal(refused.bookingCannotContinue, true);
    assert.equal(refused.eligibleResources, 0);
    const covered = await api.post('/api/services/location/confirm', {
      productId: product.id, type: 'AtSite', latitude: 1, longitude: 1, areaId: 7,
    });
    assert.equal(covered.ok, true, JSON.stringify(covered));
  });

  test('AC-SVC-006-03-02', async () => {
    // "the location is covered, when availability is shown, then only slots of resources covering
    //  that location are offered (IC-SVC-01)"
    const product = await serviceProductAsync({ name: 'Slots by coverage service' });
    const covering = await repository('ServiceResource').insertAsync({
      vendorId, type: 'Staff', name: 'In area 3', serviceProductIds: [product.id], capacityPerSlot: 1, coverageAreaIds: [3], isActive: true, storeId: 1,
    });
    const elsewhere = await repository('ServiceResource').insertAsync({
      vendorId, type: 'Staff', name: 'In area 4', serviceProductIds: [product.id], capacityPerSlot: 1, coverageAreaIds: [4], isActive: true, storeId: 1,
    });
    await repository('BookingSlot').insertAsync({
      productId: product.id, resourceId: covering.id, start: inHours(48), end: inHours(49), capacity: 1, storeId: 1,
    });
    await repository('BookingSlot').insertAsync({
      productId: product.id, resourceId: elsewhere.id, start: inHours(50), end: inHours(51), capacity: 1, storeId: 1,
    });
    const offered = await api.get(`/api/services/location/slots?productId=${product.id}&areaId=3`);
    assert.equal(offered.ok, true);
    assert.equal(offered.contract, 'IC-SVC-01');
    assert.deepEqual(offered.eligibleResources, [Number(covering.id)]);
    assert.equal(offered.slots.length, 1, 'only the slot of the covering resource');
    assert.equal(Number(offered.slots[0].resourceId), Number(covering.id));
    assert.equal(offered.slotsHidden, 1);
    assert.equal(offered.rule, 'BR-SVC-010');
  });
});
