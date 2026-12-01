// PRD-SVC-001 Service pricing models, PRD-SVC-002 Service providers and resources.
// One test per acceptance criterion, named by the AC ID.
//
// SVC-001 is held by PO-REC-v8, so the prototype builds the PRD's Proposed option and labels it;
// SVC-002 is Ready.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { providers } from '../../packages/server/src/core/providers.js';
import { itemWarningsAsync } from '../../packages/server/src/plugins/product-chk/services/validation.js';

let api;
let serviceProviderVendorId;

before(async () => {
  api = await startAsync();
  // the services-and-bookings pack is a vertical pack: switch its features on for this store
  for (let n = 1; n <= 12; n += 1) {
    await saveSettingAsync(`productfeature.prd-svc-${String(n).padStart(3, '0')}`, true, 0);
  }
  // FC-M11-014: which SEL-010 seller type is the service-provider category is a client value
  await saveSettingAsync('servicessettings.serviceprovidersellertype', 'Service provider', 0);
  // and the seller of the test fixtures is in it
  const seller = await repository('Customer').getOneAsync((c) => c.email === 'seller@example.com');
  serviceProviderVendorId = Number(seller.vendorId);
  const type = await repository('SellerType').insertAsync({
    name: 'Service provider', storeId: 1, createdOnUtc: new Date().toISOString(),
  });
  const application = await repository('SellerApplication')
    .getOneAsync((a) => Number(a.vendorId) === serviceProviderVendorId);
  if (application) {
    await repository('SellerApplication').updateAsync({ ...application, sellerTypeId: type.id });
  } else {
    await repository('SellerApplication').insertAsync({
      vendorId: serviceProviderVendorId, sellerTypeId: type.id, status: 'Approved', storeId: 1,
    });
  }
});
after(() => api?.stop());

/** A service product: nothing to ship, so checkout skips the shipping step. */
async function serviceProductAsync({
  name, price = 1500, vendorId = null, orderMinimumQuantity = 1, orderMaximumQuantity = 10000,
  callForPrice = false, disableBuyButton = false,
} = {}) {
  return repository('Product').insertAsync({
    name,
    sku: `SVC-${name.replace(/\W+/g, '-').toUpperCase()}`,
    price,
    published: true,
    isShipEnabled: false,
    isDownload: false,
    manageInventoryMethod: 'DontManageStock',
    vendorId: vendorId === null ? serviceProviderVendorId : vendorId,
    orderMinimumQuantity,
    orderMaximumQuantity,
    callForPrice,
    disableBuyButton,
    categoryIds: [],
    storeId: 1,
    createdOnUtc: new Date().toISOString(),
  });
}

/* ====================================================== PRD-SVC-001 ==================== */

describe('PRD-SVC-001 service pricing models', () => {
  test('AC-SVC-001-01-01', async () => {
    // "a service product has a price and no pricing model other than Fixed, when the shopper adds
    //  it to the cart, then the native price applies and the item is ordered at that price"
    const product = await serviceProductAsync({ name: 'Fixed price fitting', price: 1500 });
    const priced = await api.get(`/api/services/price-line?productId=${product.id}&quantity=2`);
    assert.equal(priced.ok, true);
    assert.equal(priced.model, 'Fixed');
    assert.equal(priced.native, true, 'the native price applies unchanged');
    assert.equal(priced.unitPrice, 1500);
    assert.equal(priced.lineTotal, 3000);
  });

  test('AC-SVC-001-02-01', async () => {
    // "a service uses Per time unit with unit Hour, Day or Week and a unit price, when the shopper
    //  books it for a slot of a given length, then the quantity is the number of units the slot
    //  covers (whole units, rounding up) and the line total is unit price x quantity"
    const product = await serviceProductAsync({ name: 'Per hour survey', price: 400 });
    const saved = await api.post('/api/services/pricing', {
      productId: product.id, model: 'PerTimeUnit', timeUnit: 'Hour', unitPrice: 400,
    });
    assert.equal(saved.ok, true, saved.message);
    assert.equal(saved.held.label, 'Prototype default - decision PO-REC-v8 pending');
    // a slot of two and a half hours is three whole hours
    const priced = await api.get(`/api/services/price-line?productId=${product.id}`
      + '&slotStart=2026-03-02T08:00:00.000Z&slotEnd=2026-03-02T10:30:00.000Z');
    assert.equal(priced.minutes, 150);
    assert.equal(priced.quantity, 3, 'whole units, rounded up');
    assert.equal(priced.rounding, 'whole units, rounded up');
    assert.equal(priced.lineTotal, 1200, 'unit price x quantity');
  });

  test('AC-SVC-001-03-01', async () => {
    // "a service uses Per unit with unit label hectare, when the shopper opens the product page,
    //  then the price is shown with the localised unit label and the quantity box is labelled with
    //  the unit"
    const product = await serviceProductAsync({ name: 'Spraying per hectare', price: 900 });
    await api.post('/api/services/pricing', {
      productId: product.id, model: 'PerUnit', unitLabel: 'hectare', unitPrice: 900,
    });
    const page = await api.get(`/api/services/product-page?productId=${product.id}`);
    assert.equal(page.ok, true, page.message);
    assert.equal(page.unitLabel, 'hectare');
    assert.equal(page.priceSuffix, 'per hectare');
    assert.equal(page.quantityLabel, 'hectare');
    assert.equal(page.showPrice, true);
  });

  test('AC-SVC-001-03-02', async () => {
    // "a Per unit service has a minimum and maximum number of units, when the shopper enters a
    //  quantity outside them, then the native quantity warning is shown and the item is not added"
    const product = await serviceProductAsync({
      name: 'Spraying with limits', price: 900, orderMinimumQuantity: 2, orderMaximumQuantity: 20,
    });
    await api.post('/api/services/pricing', {
      productId: product.id, model: 'PerUnit', unitLabel: 'hectare', unitPrice: 900,
    });
    const tooFew = await api.get(`/api/services/quantity-warning?productId=${product.id}&quantity=1`);
    assert.equal(tooFew.refused, true);
    assert.equal(tooFew.added, false);
    assert.equal(tooFew.native, true);
    assert.equal(tooFew.key, 'ShoppingCart.MinimumQuantity');
    const tooMany = await api.get(`/api/services/quantity-warning?productId=${product.id}&quantity=21`);
    assert.equal(tooMany.added, false);
    assert.equal(tooMany.key, 'ShoppingCart.MaximumQuantity');
  });

  test('AC-SVC-001-04-01', async () => {
    // "a service has required attributes whose values change the price and
    //  CatalogSettings.DisplayFromPrices is on, when the service is listed, then the native
    //  from-price (lowest possible price) is shown with the From label"
    await saveSettingAsync('catalogsettings.displayfromprices', true, 0);
    const product = await serviceProductAsync({ name: 'Service with options', price: 1000 });
    const mapping = await repository('ProductAttributeMapping').insertAsync({
      productId: product.id, productAttributeId: 1, isRequired: true, storeId: 1,
    });
    await repository('ProductAttributeValue').insertAsync({
      productAttributeMappingId: mapping.id, name: 'Standard', priceAdjustment: 0,
    });
    await repository('ProductAttributeValue').insertAsync({
      productAttributeMappingId: mapping.id, name: 'Express', priceAdjustment: 250,
    });
    const page = await api.get(`/api/services/product-page?productId=${product.id}`);
    assert.equal(page.displayFromPrices, true);
    assert.equal(page.fromPrice, 1000, 'the lowest possible price');
    assert.equal(page.fromLabel, 'From');
  });

  test('AC-SVC-001-05-01', async () => {
    // "a service is marked Price on request (CallForPrice and DisableBuyButton stay off), when the
    //  shopper opens the product page, then no price is shown and the buy button is replaced by
    //  Request a quote, which calls IC-ORD-08 to create a quote request without using the cart"
    const product = await serviceProductAsync({ name: 'Bespoke consultancy', price: 0 });
    const saved = await api.post('/api/services/pricing', {
      productId: product.id, model: 'PriceOnRequest',
    });
    assert.equal(saved.ok, true, saved.message);
    const page = await api.get(`/api/services/product-page?productId=${product.id}`);
    assert.equal(page.showPrice, false, 'no price is shown');
    assert.equal(page.price, null);
    assert.equal(page.buyButton, 'Request a quote');
    assert.equal(page.quoteContract, 'IC-ORD-08');
    // BR-SVC-002: the native flags stay off, because both fail the cart warnings placement re-runs
    assert.equal(page.callForPrice, false);
    assert.equal(page.disableBuyButton, false);
    const quote = await api.post('/api/services/quote', { productId: product.id, quantity: 1 }, SESSIONS.buyer);
    assert.equal(quote.contract, 'IC-ORD-08');
    assert.equal(quote.usedCart, false, 'the cart is not used');
    assert.equal(quote.ok, true, JSON.stringify(quote.quote));
  });

  test('AC-SVC-001-05-02', async () => {
    // "a service is Price on request, when anyone posts AddProductToCart for it directly, then the
    //  SVC action filter refuses it with Svc.QuoteRequired; only lines created from an accepted
    //  quote enter the cart"
    const product = await serviceProductAsync({ name: 'Direct-add consultancy', price: 0 });
    await api.post('/api/services/pricing', { productId: product.id, model: 'PriceOnRequest' });
    const refused = await itemWarningsAsync({
      product: await repository('Product').getByIdAsync(product.id), quantity: 1, storeId: 1,
    });
    assert.equal(refused.refused, true, JSON.stringify(refused.warnings));
    assert.ok(refused.warnings.some((w) => w.messageKey === 'Svc.QuoteRequired'),
      `the cart check refuses it: ${JSON.stringify(refused.warnings)}`);
    // a line created from an accepted quote is allowed through. ORD-012 marks that line with the
    // quote it came from, and the CHK host hands the candidate item to every provider, so that is
    // what the guard reads - the test does not tell it "this is from a quote".
    const allowed = await itemWarningsAsync({
      product: await repository('Product').getByIdAsync(product.id),
      quantity: 1,
      item: { productId: product.id, priceFromQuoteId: 4242 },
      storeId: 1,
    });
    assert.ok(!(allowed.warnings ?? []).some((w) => w.messageKey === 'Svc.QuoteRequired'),
      'a quoted line is not refused');
    // and SVC registers the refusal as a provider to the one CHK-003 cart host, not an override
    const svc = providers('IC-CHK-01').filter((p) => p.feature === 'PRD-SVC-001');
    assert.equal(svc.length, 1, 'IC-CHK-01 provider, not an IShoppingCartService override');
  });

  test('AC-SVC-001-05-03', async () => {
    // "a quote for the service is accepted, when the cart is created from the quote, then the
    //  quoted unit price applies through the Misc.RFQ unit-price handler and the order is placed
    //  at that price"
    const product = await serviceProductAsync({ name: 'Quoted consultancy', price: 0 });
    await api.post('/api/services/pricing', { productId: product.id, model: 'PriceOnRequest' });
    const buyer = await api.actorAsync(SESSIONS.buyer);
    // the cart line ORD-012 writes when a quote is accepted
    const quote = await repository('RequestQuote').insertAsync({
      customerId: buyer.id, status: 'Submitted', storeId: 1,
    });
    const offered = await repository('Quote').insertAsync({
      requestQuoteId: quote.id, status: 'Accepted', storeId: 1,
    });
    await repository('ShoppingCartItem').insertAsync({
      customerId: buyer.id,
      productId: product.id,
      quantity: 1,
      cartType: 1,
      unitPrice: 7250,
      priceFromQuoteId: offered.id,
      storeId: 1,
    });
    const priced = await api.get(`/api/services/quoted-price?quoteId=${offered.id}&productId=${product.id}`);
    assert.equal(priced.ok, true, priced.message);
    assert.equal(priced.unitPrice, 7250, 'the quoted price applies');
    assert.equal(priced.priceOwner, 'PRD-ORD-012');
    assert.match(priced.handler, /GetShoppingCartItemUnitPriceEvent/);
  });
});

/* ====================================================== PRD-SVC-002 ==================== */

describe('PRD-SVC-002 service providers and resources', () => {
  test('AC-SVC-002-01-01', async () => {
    // "a vendor in the service-provider category, when creates a resource of type Staff, Team,
    //  Equipment or Vehicle with a name, linked services and capacity per slot, then the resource
    //  is saved for that vendor only and appears in the vendor resource list"
    const product = await serviceProductAsync({ name: 'Resourced service' });
    const saved = await api.post('/api/services/resources', {
      type: 'Staff',
      name: 'Grace the fitter',
      serviceProductIds: [product.id],
      capacityPerSlot: 2,
    }, SESSIONS.seller);
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.resource.vendorId, serviceProviderVendorId, 'saved for that vendor only');
    assert.equal(saved.resource.type, 'Staff');
    assert.equal(saved.resource.capacityPerSlot, 2);
    const mine = await api.get('/api/services/resources/mine', SESSIONS.seller);
    assert.ok(mine.resources.some((r) => Number(r.id) === Number(saved.resource.id)),
      'it appears in the vendor resource list');
  });

  test('AC-SVC-002-05-01', async () => {
    // "a vendor not in the service-provider category, when opens the resources page, then access
    //  is refused with message Svc.NotServiceProvider"
    const other = await repository('Vendor').insertAsync({ name: 'Not a service provider', storeId: 1 });
    const user = await repository('Customer').insertAsync({
      email: 'goods.seller@example.com', vendorId: other.id, roles: ['Registered', 'Vendors'], storeId: 1,
    });
    const { serviceProviderCheckAsync } = await import('../../packages/server/src/plugins/product-svc/services/resources.js');
    const refused = await serviceProviderCheckAsync(user, 1);
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Svc.NotServiceProvider');
    assert.equal(refused.message, 'Only service providers can manage service resources.');
    assert.equal(refused.basis, 'SEL-010 seller type (FC-M11-014)');
  });

  test('AC-SVC-002-02-01', async () => {
    // "a service requires qualification Q, when a resource without a valid Q (missing or expired)
    //  is checked for a slot, then the resource is not counted as available for that service"
    const product = await serviceProductAsync({ name: 'Gas fitting' });
    await repository('ServiceListing').insertAsync({
      productId: product.id, qualifications: ['Gas Safe'], storeId: 1,
    });
    const unqualified = await api.post('/api/services/resources', {
      type: 'Staff', name: 'Unqualified fitter', serviceProductIds: [product.id], capacityPerSlot: 1,
    }, SESSIONS.seller);
    const expired = await api.post('/api/services/resources', {
      type: 'Staff', name: 'Expired fitter', serviceProductIds: [product.id], capacityPerSlot: 1,
    }, SESSIONS.seller);
    await api.post('/api/services/resources/qualification', {
      resourceId: expired.resource.id, type: 'Gas Safe', validTo: '2020-01-01T00:00:00.000Z',
    }, SESSIONS.seller);
    const valid = await api.post('/api/services/resources', {
      type: 'Staff', name: 'Qualified fitter', serviceProductIds: [product.id], capacityPerSlot: 1,
    }, SESSIONS.seller);
    await api.post('/api/services/resources/qualification', {
      resourceId: valid.resource.id, type: 'Gas Safe', validTo: '2030-01-01T00:00:00.000Z',
    }, SESSIONS.seller);
    const answer = await api.get(`/api/services/resources/eligible?productId=${product.id}`);
    const ids = answer.resources.map((r) => Number(r.resourceId));
    assert.ok(ids.includes(Number(valid.resource.id)), 'the qualified resource is available');
    assert.ok(!ids.includes(Number(unqualified.resource.id)), 'a missing qualification is not available');
    assert.ok(!ids.includes(Number(expired.resource.id)), 'an expired qualification is not available');
    const why = answer.considered.find((c) => Number(c.resourceId) === Number(expired.resource.id));
    assert.deepEqual(why.missingQualifications, ['Gas Safe']);
  });

  test('AC-SVC-002-02-02', async () => {
    // "a qualification expires, when the daily SVC task runs, then the resource is marked not
    //  qualified for the services needing it, future bookings assigned to it are listed for the
    //  provider to reassign, and the provider is notified"
    const product = await serviceProductAsync({ name: 'Expiring-qualification service' });
    await repository('ServiceListing').insertAsync({
      productId: product.id, qualifications: ['Electrical'], storeId: 1,
    });
    const res = await api.post('/api/services/resources', {
      type: 'Staff', name: 'Expiring electrician', serviceProductIds: [product.id], capacityPerSlot: 1,
    }, SESSIONS.seller);
    await api.post('/api/services/resources/qualification', {
      resourceId: res.resource.id, type: 'Electrical', validTo: '2025-01-01T00:00:00.000Z',
    }, SESSIONS.seller);
    const future = new Date(Date.now() + 5 * 86400000).toISOString();
    const slot = await repository('BookingSlot').insertAsync({
      productId: product.id,
      resourceId: res.resource.id,
      start: future,
      end: new Date(Date.now() + 5 * 86400000 + 3600000).toISOString(),
      capacity: 1,
      storeId: 1,
    });
    await repository('Booking').insertAsync({
      slotId: slot.id, productId: product.id, status: 'Confirmed', storeId: 1,
    });
    const ran = await api.post('/api/services/tasks/qualifications', {});
    assert.equal(ran.ok, true, JSON.stringify(ran));
    const row = ran.resources.find((r) => Number(r.resourceId) === Number(res.resource.id));
    assert.ok(row, 'the expired resource is reported');
    assert.deepEqual(row.notQualifiedFor, [Number(product.id)]);
    assert.equal(row.bookingsToReassign.length, 1, 'the future booking is listed to reassign');
    assert.equal(row.notification.sent, true, 'the provider is notified');
    assert.equal(row.notification.code, 'Svc.Core.QualificationExpired');
    assert.equal(row.notification.sentBy, 'PRD-TRK-005');
  });

  test('AC-SVC-002-03-01', async () => {
    // "working hours and a closure date are set for a resource, when availability is calculated
    //  for that date, then no slot outside working hours or on the closure date is offered"
    const product = await serviceProductAsync({ name: 'Working-hours service' });
    const res = await api.post('/api/services/resources', {
      type: 'Staff', name: 'Nine to five', serviceProductIds: [product.id], capacityPerSlot: 1,
    }, SESSIONS.seller);
    // 2026-03-02 is a Monday
    await api.post('/api/services/resources/schedule', {
      resourceId: res.resource.id,
      weeklyHours: [{ dayOfWeek: 1, from: '09:00', to: '17:00' }],
      closures: ['2026-03-09'],
    }, SESSIONS.seller);
    const inside = await api.get(`/api/services/resources/eligible?productId=${product.id}`
      + '&start=2026-03-02T10:00:00.000Z&end=2026-03-02T11:00:00.000Z');
    assert.ok(inside.resources.some((r) => Number(r.resourceId) === Number(res.resource.id)),
      'a slot inside the hours is offered');
    const outside = await api.get(`/api/services/resources/eligible?productId=${product.id}`
      + '&start=2026-03-02T19:00:00.000Z&end=2026-03-02T20:00:00.000Z');
    assert.ok(!outside.resources.some((r) => Number(r.resourceId) === Number(res.resource.id)),
      'a slot outside the hours is not offered');
    const onClosure = await api.get(`/api/services/resources/eligible?productId=${product.id}`
      + '&start=2026-03-09T10:00:00.000Z&end=2026-03-09T11:00:00.000Z');
    const why = onClosure.considered.find((c) => Number(c.resourceId) === Number(res.resource.id));
    assert.ok(why.reasons.includes('the date is a closure'), JSON.stringify(why.reasons));
  });

  test('AC-SVC-002-03-02', async () => {
    // "a resource covers a set of areas, when availability is requested for a location outside
    //  them, then the resource is not counted as available"
    const product = await serviceProductAsync({ name: 'Area-limited service' });
    const res = await api.post('/api/services/resources', {
      type: 'Vehicle',
      name: 'Van that covers area 1',
      serviceProductIds: [product.id],
      capacityPerSlot: 1,
      coverageAreaIds: [1],
    }, SESSIONS.seller);
    const inside = await api.get(`/api/services/resources/eligible?productId=${product.id}&areaId=1`);
    assert.ok(inside.resources.some((r) => Number(r.resourceId) === Number(res.resource.id)));
    const outside = await api.get(`/api/services/resources/eligible?productId=${product.id}&areaId=99`);
    assert.ok(!outside.resources.some((r) => Number(r.resourceId) === Number(res.resource.id)));
    assert.equal(outside.locationNotCovered, true);
  });

  test('AC-SVC-002-04-01', async () => {
    // "CAT-027 asks which resources may serve a service for a period and location (IC-SVC-01
    //  GetEligibleResources), when the SVC availability service answers, then only resources
    //  meeting BR-SVC-010 are returned, and each slot capacity is generated from CapacityPerSlot
    //  and the working hours, written through IC-CAT-07 WriteSlots"
    const product = await serviceProductAsync({ name: 'Generated-slot service' });
    const res = await api.post('/api/services/resources', {
      type: 'Staff', name: 'Slot generator', serviceProductIds: [product.id], capacityPerSlot: 3,
    }, SESSIONS.seller);
    await api.post('/api/services/resources/schedule', {
      resourceId: res.resource.id, weeklyHours: [{ dayOfWeek: 1, from: '09:00', to: '12:00' }], closures: [],
    }, SESSIONS.seller);
    // CAT asks SVC through the contract, not by reaching into it
    const [svc] = providers('IC-SVC-01');
    const asked = await svc.fn({ operation: 'GetEligibleResources', productId: product.id, storeId: 1 });
    assert.equal(asked.contract, 'IC-SVC-01 GetEligibleResources');
    assert.equal(asked.rule, 'BR-SVC-010');
    assert.ok(asked.resources.some((r) => Number(r.resourceId) === Number(res.resource.id)));
    const generated = await svc.fn({
      operation: 'GenerateSlots',
      resourceId: res.resource.id,
      productId: product.id,
      fromDate: '2026-03-02',
      toDate: '2026-03-02',
      slotMinutes: 60,
      storeId: 1,
    });
    assert.equal(generated.ok, true, generated.message);
    assert.equal(generated.writtenThrough, 'IC-CAT-07 WriteSlots');
    assert.equal(generated.rule, 'BR-SVC-011');
    assert.equal(generated.written, 3, 'three one-hour slots between 09:00 and 12:00');
    // saving the schedule already regenerated the next fortnight, so count the day asked for
    const slots = await repository('BookingSlot')
      .getAllAsync((s) => Number(s.resourceId ?? 0) === Number(res.resource.id)
        && String(s.start).slice(0, 10) === '2026-03-02');
    assert.equal(slots.length, 3);
    assert.ok(slots.every((s) => Number(s.capacity) === 3), 'the capacity is CapacityPerSlot');
  });

  test('AC-SVC-002-04-02', async () => {
    // "a resource working hours, closures or capacity change, when the change is saved, then
    //  GenerateSlots updates the future slots of that resource; a slot with confirmed bookings
    //  above the new capacity is not reduced below them and is listed for the provider to rebook
    //  (message Svc.CapacityConflict)"
    const product = await serviceProductAsync({ name: 'Capacity-conflict service' });
    const res = await api.post('/api/services/resources', {
      type: 'Staff', name: 'Busy fitter', serviceProductIds: [product.id], capacityPerSlot: 3,
    }, SESSIONS.seller);
    const monday = '2026-03-02';
    await api.post('/api/services/resources/schedule', {
      resourceId: res.resource.id, weeklyHours: [{ dayOfWeek: 1, from: '09:00', to: '10:00' }], closures: [],
    }, SESSIONS.seller);
    const first = await api.post('/api/services/resources/generate-slots', {
      resourceId: res.resource.id, productId: product.id, fromDate: monday, toDate: monday, slotMinutes: 60,
    }, SESSIONS.seller);
    assert.equal(first.written, 1);
    const slot = (await repository('BookingSlot')
      .getAllAsync((s) => Number(s.resourceId ?? 0) === Number(res.resource.id)
        && String(s.start).slice(0, 10) === monday))[0];
    // three confirmed bookings on a slot whose capacity is about to be cut to one
    for (let n = 0; n < 3; n += 1) {
      // eslint-disable-next-line no-await-in-loop
      await repository('Booking').insertAsync({
        slotId: slot.id, productId: product.id, status: 'Confirmed', storeId: 1,
      });
    }
    await api.post('/api/services/resources', {
      resourceId: res.resource.id,
      type: 'Staff',
      name: 'Busy fitter',
      serviceProductIds: [product.id],
      capacityPerSlot: 1,
    }, SESSIONS.seller);
    const again = await api.post('/api/services/resources/generate-slots', {
      resourceId: res.resource.id, productId: product.id, fromDate: monday, toDate: monday, slotMinutes: 60,
    }, SESSIONS.seller);
    assert.equal(again.messageKey, 'Svc.CapacityConflict');
    assert.equal(again.message, 'Some bookings exceed the new capacity of this resource and must be moved.');
    assert.equal(again.capacityConflicts.length, 1);
    assert.equal(again.bookingsToRebook[0].confirmed, 3, 'listed for the provider to rebook');
    const unchanged = await repository('BookingSlot').getByIdAsync(slot.id);
    assert.equal(Number(unchanged.capacity), 3, 'the capacity is not reduced below the confirmed bookings');
  });
});

/* ====================================================== section 4.1 permissions ======== */

describe('PRD-SVC permissions', () => {
  test('AC-SVC-PERM-01', async () => {
    // Services.Resources.View guards the resource lists
    const { resourcesAsync } = await import('../../packages/server/src/plugins/product-svc/services/resources.js');
    const { authorizeAsync } = await import('../../packages/server/src/core/permissions.js');
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const seller = await api.actorAsync(SESSIONS.seller);
    assert.equal(await authorizeAsync('Services.Resources.View', buyer), false, 'denied without it');
    assert.equal(await authorizeAsync('Services.Resources.View', seller), true, 'available with it');
    assert.ok(Array.isArray(await resourcesAsync({ vendorId: serviceProviderVendorId })));
  });

  test('AC-SVC-PERM-02', async () => {
    const { saveResourceAsync } = await import('../../packages/server/src/plugins/product-svc/services/resources.js');
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const denied = await saveResourceAsync({
      type: 'Staff', name: 'Not allowed', customer: buyer, storeId: 1,
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Services.Resources.CreateEditDelete');
    assert.equal(denied.nothingSaved, true);
    const seller = await api.actorAsync(SESSIONS.seller);
    const allowed = await saveResourceAsync({
      type: 'Staff', name: 'Allowed resource', customer: seller, storeId: 1,
    });
    assert.equal(allowed.ok, true, JSON.stringify(allowed));
  });

  test('AC-SVC-PERM-07', async () => {
    const { bookingsReportAsync } = await import('../../packages/server/src/plugins/product-svc/services/reports.js');
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const denied = await bookingsReportAsync({ customer: buyer, storeId: 1 });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Services.Reports.View');
    const admin = await api.actorAsync(SESSIONS.admin);
    const allowed = await bookingsReportAsync({ customer: admin, storeId: 1 });
    assert.equal(allowed.ok, true, JSON.stringify(allowed).slice(0, 200));
  });
});
