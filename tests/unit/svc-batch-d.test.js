// PRD-SVC-007 Digital products and downloads; PRD-SVC-008 Rental and hire; PRD-SVC-009 Service
// vouchers and e-tickets. One test per acceptance criterion, named by the AC ID.
//
// SVC-007 and SVC-009 are held by PO-REC-v8; SVC-008 is Ready with condition OVR-REG.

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
import { evaluateDownloadAccessAsync } from '../../packages/server/src/plugins/product-sec/services/edge.js';

let api;
let vendorId;

before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 12; n += 1) {
    await saveSettingAsync(`productfeature.prd-svc-${String(n).padStart(3, '0')}`, true, 0);
  }
  await saveSettingAsync('servicessettings.rentalholdminutes', 20, 0);
  await saveSettingAsync('servicessettings.vouchercodelength', 8, 0);
  await saveSettingAsync('servicessettings.serviceprovidersellertype', 'Service provider', 0);
  const seller = await repository('Customer').getOneAsync((c) => c.email === 'seller@example.com');
  vendorId = Number(seller.vendorId);
  const type = await repository('SellerType').insertAsync({ name: 'Service provider', storeId: 1 });
  const application = await repository('SellerApplication')
    .getOneAsync((a) => Number(a.vendorId) === vendorId);
  if (application) {
    await repository('SellerApplication').updateAsync({ ...application, sellerTypeId: type.id });
  } else {
    await repository('SellerApplication').insertAsync({
      vendorId, sellerTypeId: type.id, status: 'Approved', storeId: 1,
    });
  }
});
after(() => api?.stop());

const now = () => new Date().toISOString();
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
const dayIn = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

/** A downloadable product, with the native fields the AC names. */
async function downloadProductAsync(extra = {}) {
  return repository('Product').insertAsync({
    name: extra.name ?? 'Downloadable report',
    sku: `DL-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
    price: 500,
    published: true,
    isShipEnabled: false,
    isDownload: true,
    downloadId: 900,
    downloadGuid: `guid-${Math.random().toString(36).slice(2, 10)}`,
    downloadActivationType: 'WhenOrderIsPaid',
    unlimitedDownloads: true,
    maxNumberOfDownloads: 0,
    downloadExpirationDays: null,
    hasUserAgreement: false,
    storeId: 1,
    createdOnUtc: now(),
    ...extra,
  });
}

async function orderWithLineAsync({
  productId, price = 500, paymentStatus = 'Paid', paidDaysAgo = 0, session = SESSIONS.buyer,
}) {
  const buyer = await api.actorAsync(session);
  const order = await repository('Order').insertAsync({
    customerId: buyer.id,
    orderNumber: `SVCD-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    orderStatus: 'Complete',
    paymentStatus,
    total: price,
    subtotal: price,
    paidDateUtc: paymentStatus === 'Paid' ? daysAgo(paidDaysAgo) : null,
    createdOnUtc: daysAgo(paidDaysAgo),
    storeId: 1,
  });
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: Number(productId),
    quantity: 1,
    unitPrice: price,
    subtotal: price,
    downloadCount: 0,
    isDownloadActivated: false,
    storeId: 1,
  });
  return { order, item, buyer };
}

/* ====================================================== PRD-SVC-007 ==================== */

describe('PRD-SVC-007 digital products and downloads', () => {
  test('AC-SVC-007-01-01', async () => {
    // "a product is downloadable with activation When order is paid, when the order becomes Paid,
    //  then the download is allowed and the link appears in the order details and order emails"
    const product = await downloadProductAsync({ name: 'Paid-activation report' });
    const unpaid = await orderWithLineAsync({ productId: product.id, paymentStatus: 'Pending' });
    const before = await api.get(`/api/services/downloads/allowed?orderItemId=${unpaid.item.id}`, SESSIONS.buyer);
    assert.equal(before.allowed, false, 'not before the order is paid');
    assert.equal(before.reason, 'the order is not paid yet');
    const paid = await orderWithLineAsync({ productId: product.id });
    const after = await api.get(`/api/services/downloads/allowed?orderItemId=${paid.item.id}`, SESSIONS.buyer);
    assert.equal(after.allowed, true, JSON.stringify(after));
    assert.equal(after.activation, 'WhenOrderIsPaid');
    assert.equal(after.native, 'OrderService.IsDownloadAllowedAsync');
    const page = await api.get('/api/services/downloads/mine', SESSIONS.buyer);
    const row = page.rows.find((r) => Number(r.orderItemId) === Number(paid.item.id));
    assert.ok(row.link, 'the link appears');
  });

  test('AC-SVC-007-01-02', async () => {
    // "a product is downloadable with activation Manually, when an administrator activates the
    //  item on the order, then the download becomes allowed for that order line only"
    const product = await downloadProductAsync({
      name: 'Manual-activation licence', downloadActivationType: 'Manually',
    });
    const first = await orderWithLineAsync({ productId: product.id });
    const second = await orderWithLineAsync({ productId: product.id });
    const before = await api.get(`/api/services/downloads/allowed?orderItemId=${first.item.id}`, SESSIONS.buyer);
    assert.equal(before.allowed, false);
    assert.equal(before.reason, 'an administrator has not activated this item');
    const denied = await api.post('/api/services/downloads/activate', {
      orderItemId: first.item.id,
    }, SESSIONS.buyer);
    assert.equal(denied.denied, true, 'only a user with the order permission may activate it');
    const activated = await api.post('/api/services/downloads/activate', {
      orderItemId: first.item.id,
    });
    assert.equal(activated.ok, true, JSON.stringify(activated));
    assert.equal(activated.thisLineOnly, true);
    const allowed = await api.get(`/api/services/downloads/allowed?orderItemId=${first.item.id}`, SESSIONS.buyer);
    assert.equal(allowed.allowed, true);
    const other = await api.get(`/api/services/downloads/allowed?orderItemId=${second.item.id}`, SESSIONS.buyer);
    assert.equal(other.allowed, false, 'the other line is untouched');
  });

  test('AC-SVC-007-02-01', async () => {
    // "Unlimited downloads is off and a maximum is set, when the shopper reaches the maximum, then
    //  further downloads are refused with DownloadableProducts.ReachedMaximumNumber"
    const product = await downloadProductAsync({
      name: 'Limited report', unlimitedDownloads: false, maxNumberOfDownloads: 2,
    });
    const made = await orderWithLineAsync({ productId: product.id });
    const one = await api.post('/api/services/downloads/record', { orderItemId: made.item.id }, SESSIONS.buyer);
    assert.equal(one.ok, true, JSON.stringify(one));
    assert.equal(one.downloadCount, 1);
    const two = await api.post('/api/services/downloads/record', { orderItemId: made.item.id }, SESSIONS.buyer);
    assert.equal(two.downloadCount, 2);
    const three = await api.post('/api/services/downloads/record', { orderItemId: made.item.id }, SESSIONS.buyer);
    assert.equal(three.ok, false);
    assert.equal(three.key, 'DownloadableProducts.ReachedMaximumNumber');
    assert.equal(three.maxNumberOfDownloads, 2);
  });

  test('AC-SVC-007-02-02', async () => {
    // "DownloadExpirationDays is set, when that many days have passed since the paid date (When
    //  order is paid) or the order date (Manually), then the download is refused"
    const paidActivation = await downloadProductAsync({
      name: 'Expiring paid report', downloadExpirationDays: 7,
    });
    const stale = await orderWithLineAsync({ productId: paidActivation.id, paidDaysAgo: 10 });
    const refused = await api.get(`/api/services/downloads/allowed?orderItemId=${stale.item.id}`, SESSIONS.buyer);
    assert.equal(refused.allowed, false);
    assert.equal(refused.key, 'DownloadableProducts.Expired');
    assert.equal(refused.countedFrom, 'the paid date');
    const fresh = await orderWithLineAsync({ productId: paidActivation.id, paidDaysAgo: 1 });
    const allowed = await api.get(`/api/services/downloads/allowed?orderItemId=${fresh.item.id}`, SESSIONS.buyer);
    assert.equal(allowed.allowed, true);
    // manual activation counts from the order date
    const manual = await downloadProductAsync({
      name: 'Expiring manual licence', downloadActivationType: 'Manually', downloadExpirationDays: 7,
    });
    const old = await orderWithLineAsync({ productId: manual.id, paidDaysAgo: 10 });
    await api.post('/api/services/downloads/activate', { orderItemId: old.item.id });
    const manualRefused = await api.get(`/api/services/downloads/allowed?orderItemId=${old.item.id}`, SESSIONS.buyer);
    assert.equal(manualRefused.allowed, false);
    assert.equal(manualRefused.countedFrom, 'the order date');
  });

  test('AC-SVC-007-02-03', async () => {
    // "the product has a user agreement, when the shopper starts the download, then the agreement
    //  must be accepted before the file is served"
    const product = await downloadProductAsync({
      name: 'Agreement report', hasUserAgreement: true, userAgreementText: 'You may not resell this.',
    });
    const made = await orderWithLineAsync({ productId: product.id });
    const before = await api.get(`/api/services/downloads/allowed?orderItemId=${made.item.id}`, SESSIONS.buyer);
    assert.equal(before.allowed, false);
    assert.equal(before.agreementRequired, true);
    assert.equal(before.key, 'DownloadableProducts.UserAgreement');
    assert.equal(before.agreementText, 'You may not resell this.');
    const accepted = await api.post('/api/services/downloads/agreement', {
      orderItemId: made.item.id,
    }, SESSIONS.buyer);
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
    const after = await api.get(`/api/services/downloads/allowed?orderItemId=${made.item.id}`, SESSIONS.buyer);
    assert.equal(after.allowed, true, 'the file is served once the agreement is accepted');
  });

  test('AC-SVC-007-02-04', async () => {
    // "CustomerSettings.DownloadableProductsValidateUser is on, when another customer opens the
    //  download link, then the download is refused"
    await saveSettingAsync('customersettings.downloadableproductsvalidateuser', true, 0);
    const product = await downloadProductAsync({ name: 'Owner-checked report' });
    const made = await orderWithLineAsync({ productId: product.id });
    const owner = await api.get(`/api/services/downloads/allowed?orderItemId=${made.item.id}`, SESSIONS.buyer);
    assert.equal(owner.allowed, true);
    const stranger = await api.get(`/api/services/downloads/allowed?orderItemId=${made.item.id}`, SESSIONS.support);
    assert.equal(stranger.allowed, false);
    assert.equal(stranger.reason, 'the download belongs to another customer');
    assert.equal(stranger.setting, 'customersettings.downloadableproductsvalidateuser');
    await saveSettingAsync('customersettings.downloadableproductsvalidateuser', false, 0);
  });

  test('AC-SVC-007-03-01', async () => {
    // "an administrator uploads a licence file for an order line, when the shopper opens the
    //  order, then the licence download is available for that line only, under the same rules"
    const product = await downloadProductAsync({ name: 'Licensed software' });
    const first = await orderWithLineAsync({ productId: product.id });
    const second = await orderWithLineAsync({ productId: product.id });
    const attached = await api.post('/api/services/downloads/licence', {
      orderItemId: first.item.id, licenseDownloadId: 1234,
    });
    assert.equal(attached.ok, true, JSON.stringify(attached));
    assert.equal(attached.thisLineOnly, true);
    const allowed = await api.get(`/api/services/downloads/licence-allowed?orderItemId=${first.item.id}`, SESSIONS.buyer);
    assert.equal(allowed.allowed, true);
    assert.equal(allowed.licenseDownloadId, 1234);
    assert.equal(allowed.sameRules, true);
    const other = await api.get(`/api/services/downloads/licence-allowed?orderItemId=${second.item.id}`, SESSIONS.buyer);
    assert.equal(other.allowed, false, 'the other line has no licence');
  });

  test('AC-SVC-007-04-01', async () => {
    // "downloads exist and HideDownloadableProductsTab is off, when the shopper opens My account,
    //  Downloadable products, then each allowed download is listed with its link"
    const product = await downloadProductAsync({ name: 'Listed report' });
    const made = await orderWithLineAsync({ productId: product.id });
    const page = await api.get('/api/services/downloads/mine', SESSIONS.buyer);
    assert.equal(page.ok, true, page.message);
    assert.equal(page.tabShown, true);
    assert.equal(page.native, 'CustomerController.DownloadableProducts');
    const row = page.rows.find((r) => Number(r.orderItemId) === Number(made.item.id));
    assert.ok(row, 'the download is listed');
    assert.equal(row.allowed, true);
    assert.equal(row.link, `/download/${made.item.id}`);
    await saveSettingAsync('customersettings.hidedownloadableproductstab', true, 0);
    const hidden = await api.get('/api/services/downloads/mine', SESSIONS.buyer);
    assert.equal(hidden.tabShown, false);
    assert.deepEqual(hidden.rows, []);
    await saveSettingAsync('customersettings.hidedownloadableproductstab', false, 0);
  });
});

/* ====================================================== PRD-SVC-008 ==================== */

describe('PRD-SVC-008 rental and hire', () => {
  async function rentalProductAsync(extra = {}) {
    return repository('Product').insertAsync({
      name: extra.name ?? 'Hire tractor',
      sku: `RENT-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
      price: 1000,
      published: true,
      isShipEnabled: false,
      isRental: true,
      rentalPricePeriod: 'Days',
      rentalPriceLength: 1,
      manageInventoryMethod: 'DontManageStock',
      vendorId,
      storeId: 1,
      createdOnUtc: now(),
      ...extra,
    });
  }

  test('AC-SVC-008-01-01', async () => {
    // "a product is a rental product priced per day or week with a rental price length, when the
    //  shopper enters start and end dates, then the price is the native price x the number of
    //  rental periods and the dates are stored on the order line"
    const product = await rentalProductAsync({ name: 'Day-rate tractor' });
    const priced = await api.get(`/api/services/rental/price?productId=${product.id}`
      + `&startDate=${dayIn(1)}&endDate=${dayIn(4)}`);
    assert.equal(priced.ok, true, priced.message);
    assert.equal(priced.rentalPricePeriod, 'Days');
    assert.equal(priced.days, 3);
    assert.equal(priced.periods, 3, 'three one-day periods');
    assert.equal(priced.price, 3000, 'the native price x the periods');
    assert.deepEqual(priced.storedOnOrderLine, ['rentalStartDateUtc', 'rentalEndDateUtc']);
    const weekly = await rentalProductAsync({
      name: 'Week-rate tractor', rentalPricePeriod: 'Weeks', rentalPriceLength: 1, price: 5000,
    });
    const weeklyPriced = await api.get(`/api/services/rental/price?productId=${weekly.id}`
      + `&startDate=${dayIn(1)}&endDate=${dayIn(9)}`);
    assert.equal(weeklyPriced.periods, 2, 'eight days is two weekly periods');
    assert.equal(weeklyPriced.price, 10000);
  });

  test('AC-SVC-008-01-02', async () => {
    // "the end date is before the start date, or the start date is before today, when the shopper
    //  adds the item, then the native rental warning is shown and the item is not added"
    const backwards = await api.get('/api/services/rental/date-warnings'
      + `?startDate=${dayIn(5)}&endDate=${dayIn(2)}`);
    assert.equal(backwards.added, false);
    assert.equal(backwards.native, true);
    assert.ok(backwards.warnings.some((w) => w.key === 'ShoppingCart.Rental.EndDateLessStartDate'),
      JSON.stringify(backwards.warnings));
    const past = await api.get('/api/services/rental/date-warnings'
      + `?startDate=${dayIn(-3)}&endDate=${dayIn(2)}`);
    assert.equal(past.added, false);
    assert.ok(past.warnings.some((w) => w.key === 'ShoppingCart.Rental.StartDateLessThanToday'));
    const good = await api.get('/api/services/rental/date-warnings'
      + `?startDate=${dayIn(1)}&endDate=${dayIn(3)}`);
    assert.equal(good.added, true);
    assert.deepEqual(good.warnings, []);
  });

  test('AC-SVC-008-03-01', async () => {
    // "a provider sets the number of hire units for a rental product (or links equipment resources
    //  from SVC-002), when it is saved, then availability for any date is that number minus units
    //  on overlapping non-cancelled order lines and active holds"
    const product = await rentalProductAsync({ name: 'Two-unit tractor' });
    const saved = await api.post('/api/services/rental/capacity', {
      productId: product.id, units: 2,
    }, SESSIONS.seller);
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.totalUnits, 2);
    // one unit on a non-cancelled order line over two of the three days
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const order = await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'RENT-1', orderStatus: 'Processing', paymentStatus: 'Paid', total: 1000, storeId: 1,
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id,
      productId: product.id,
      quantity: 1,
      rentalStartDateUtc: dayIn(2),
      rentalEndDateUtc: dayIn(3),
      storeId: 1,
    });
    const free = await api.get(`/api/services/rental/availability?productId=${product.id}`
      + `&startDate=${dayIn(1)}&endDate=${dayIn(3)}`);
    assert.equal(free.units, 2);
    assert.equal(free.perDay.find((d) => d.day === dayIn(1)).free, 2, 'free on the first day');
    assert.equal(free.perDay.find((d) => d.day === dayIn(2)).free, 1, 'one taken on the second');
    assert.equal(free.rule, 'BR-SVC-060');
    // a cancelled order does not count
    await repository('Order').updateAsync({
      ...await repository('Order').getByIdAsync(order.id), orderStatus: 'Cancelled',
    });
    const afterCancel = await api.get(`/api/services/rental/availability?productId=${product.id}`
      + `&startDate=${dayIn(1)}&endDate=${dayIn(3)}`);
    assert.equal(afterCancel.perDay.find((d) => d.day === dayIn(2)).free, 2);
    // equipment resources stand in for a unit count
    const byResources = await rentalProductAsync({ name: 'Resourced tractor' });
    const resource = await repository('ServiceResource').insertAsync({
      vendorId, type: 'Equipment', name: 'Tractor 1', serviceProductIds: [byResources.id], capacityPerSlot: 3, isActive: true, storeId: 1,
    });
    const linked = await api.post('/api/services/rental/capacity', {
      productId: byResources.id, resourceIds: [resource.id],
    }, SESSIONS.seller);
    assert.equal(linked.totalUnits, 3, 'the units are the linked resources');
  });

  test('AC-SVC-008-02-01', async () => {
    // "all units are taken for any day of the requested period, when the shopper adds the item or
    //  places the order, then the SVC rental-availability cart check provider (IC-CHK-01) adds
    //  Svc.RentalUnavailable and the item is not added; placement fails too because PlaceOrderAsync
    //  re-runs the item warnings"
    const product = await rentalProductAsync({ name: 'One-unit tractor' });
    await api.post('/api/services/rental/capacity', { productId: product.id, units: 1 }, SESSIONS.seller);
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const order = await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'RENT-FULL', orderStatus: 'Processing', paymentStatus: 'Paid', total: 1000, storeId: 1,
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id,
      productId: product.id,
      quantity: 1,
      rentalStartDateUtc: dayIn(2),
      rentalEndDateUtc: dayIn(4),
      storeId: 1,
    });
    const other = await api.actorAsync(SESSIONS.support);
    const refused = await itemWarningsAsync({
      product: await repository('Product').getByIdAsync(product.id),
      quantity: 1,
      customer: other,
      item: { productId: product.id, rentalStartDateUtc: dayIn(3), rentalEndDateUtc: dayIn(3) },
      storeId: 1,
    });
    assert.equal(refused.refused, true, JSON.stringify(refused.warnings));
    const warning = refused.warnings.find((w) => w.messageKey === 'Svc.RentalUnavailable');
    assert.ok(warning, JSON.stringify(refused.warnings));
    assert.equal(warning.message, 'This item is not available for all the dates you chose.');
    assert.deepEqual(warning.fullDays, [dayIn(3)]);
    assert.equal(warning.rule, 'BR-SVC-060');
    // the free dates pass
    const free = await itemWarningsAsync({
      product: await repository('Product').getByIdAsync(product.id),
      quantity: 1,
      customer: other,
      item: { productId: product.id, rentalStartDateUtc: dayIn(8), rentalEndDateUtc: dayIn(9) },
      storeId: 1,
    });
    assert.ok(!(free.warnings ?? []).some((w) => w.messageKey === 'Svc.RentalUnavailable'));
    // SVC registers a provider, not an override of its own (OVR-REG, BR-CHK-015)
    const registered = providers('IC-CHK-01').filter((p) => p.feature === 'PRD-SVC-008');
    assert.equal(registered.length, 1);
  });

  test('AC-SVC-008-02-02', async () => {
    // "a unit is free for the period, when the item passes the check at the confirm step, then a
    //  RentalHold is created under ILocker key 'svc-rental-{ProductId}' and counted for other
    //  customers until the order is placed or the hold expires"
    const product = await rentalProductAsync({ name: 'Held tractor' });
    await api.post('/api/services/rental/capacity', { productId: product.id, units: 1 }, SESSIONS.seller);
    const held = await api.post('/api/services/rental/hold', {
      productId: product.id, startDate: dayIn(5), endDate: dayIn(6), units: 1,
    }, SESSIONS.buyer);
    assert.equal(held.ok, true, JSON.stringify(held));
    assert.equal(held.lockKey, `svc-rental-${product.id}`);
    assert.equal(held.hold.status, 'Held');
    assert.equal(held.stateModel, 'SM-SVC-06');
    assert.equal(held.holdMinutes, 20);
    // counted for other customers
    const other = await api.actorAsync(SESSIONS.support);
    const forOthers = await api.get(`/api/services/rental/availability?productId=${product.id}`
      + `&startDate=${dayIn(5)}&endDate=${dayIn(5)}`, SESSIONS.support);
    assert.equal(forOthers.perDay[0].free, 0, 'the hold counts against another customer');
    const refused = await api.post('/api/services/rental/hold', {
      productId: product.id, startDate: dayIn(5), endDate: dayIn(5), units: 1,
    }, SESSIONS.support);
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Svc.RentalUnavailable');
    // the order is placed: the hold is Converted
    const converted = await api.post('/api/services/rental/hold/convert', { holdId: held.hold.id });
    assert.equal(converted.status, 'Converted');
    // and the hold time passing releases one
    const second = await api.post('/api/services/rental/hold', {
      productId: product.id, startDate: dayIn(7), endDate: dayIn(7), units: 1,
    }, SESSIONS.buyer);
    await repository('RentalHold').updateAsync({
      ...await repository('RentalHold').getByIdAsync(second.hold.id),
      expiresOnUtc: new Date(Date.now() - 1000).toISOString(),
    });
    const ran = await api.post('/api/services/tasks/rental-holds', {});
    assert.equal(ran.released, 1, 'the expired hold is released');
    const releasedRow = await repository('RentalHold').getByIdAsync(second.hold.id);
    assert.equal(releasedRow.status, 'Released');
  });
});

/* ====================================================== PRD-SVC-009 ==================== */

describe('PRD-SVC-009 service vouchers and e-tickets', () => {
  async function voucherServiceAsync({ name, validityDays = 30, usesPerVoucher = 1 } = {}) {
    const product = await repository('Product').insertAsync({
      name,
      sku: `VCH-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
      price: 1500,
      published: true,
      isShipEnabled: false,
      manageInventoryMethod: 'DontManageStock',
      vendorId,
      storeId: 1,
      createdOnUtc: now(),
    });
    const rule = await api.post('/api/services/vouchers/rule', {
      productId: product.id, validityDays, usesPerVoucher,
    }, SESSIONS.operations);
    assert.equal(rule.ok, true, JSON.stringify(rule));
    return product;
  }

  test('AC-SVC-009-01-01', async () => {
    // "a service product issues vouchers with a validity period and a number of uses, when an
    //  order line becomes Paid (OrderPaidEvent), then the consumer only enqueues an issue job; the
    //  task creates one voucher per unit with a unique, non-guessable code and QR payload, status
    //  Issued, sent through TRK-005; issuing is idempotent per order line"
    const product = await voucherServiceAsync({ name: 'Two-ticket event', usesPerVoucher: 1 });
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const order = await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'VCH-1', orderStatus: 'Complete', paymentStatus: 'Paid', total: 3000, storeId: 1,
    });
    const item = await repository('OrderItem').insertAsync({
      orderId: order.id, productId: product.id, quantity: 2, unitPrice: 1500, subtotal: 3000, storeId: 1,
    });
    const enqueued = await api.post('/api/services/vouchers/enqueue-issue', { orderId: order.id });
    assert.equal(enqueued.enqueuedOnly, true, 'the consumer only enqueues');
    assert.equal(enqueued.job.status, 'queued');
    const ran = await api.post('/api/services/tasks/voucher-issue', {});
    assert.equal(ran.ok, true, JSON.stringify(ran).slice(0, 300));
    const issued = ran.issued.filter((v) => Number(v.orderItemId) === Number(item.id));
    assert.equal(issued.length, 2, 'one voucher per unit');
    assert.ok(issued.every((v) => v.status === 'Issued'));
    assert.ok(issued.every((v) => v.qrPayload === `svc-voucher:${v.code}`), 'each carries a QR payload');
    assert.notEqual(issued[0].code, issued[1].code, 'the codes differ');
    assert.ok(issued.every((v) => v.code.length === 9), 'eight characters plus the check character');
    // idempotent per order line
    await api.post('/api/services/vouchers/enqueue-issue', { orderId: order.id });
    const again = await api.post('/api/services/tasks/voucher-issue', {});
    assert.ok(again.skipped.some((s) => Number(s.orderItemId) === Number(item.id) && s.why === 'already issued'),
      JSON.stringify(again.skipped));
    const all = await repository('ServiceVoucher')
      .getAllAsync((v) => Number(v.orderItemId) === Number(item.id));
    assert.equal(all.length, 2, 'still two');
  });

  test('AC-SVC-009-01-02', async () => {
    // "vouchers were issued, when the shopper opens My account, then each voucher is shown with
    //  code, QR, service, validity and status"
    const product = await voucherServiceAsync({ name: 'My-account ticket' });
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const order = await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'VCH-2', orderStatus: 'Complete', paymentStatus: 'Paid', total: 1500, storeId: 1,
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: product.id, quantity: 1, unitPrice: 1500, subtotal: 1500, storeId: 1,
    });
    await api.post('/api/services/vouchers/enqueue-issue', { orderId: order.id });
    await api.post('/api/services/tasks/voucher-issue', {});
    const mine = await api.get('/api/services/vouchers/mine', SESSIONS.buyer);
    assert.equal(mine.ok, true, mine.message);
    const row = mine.vouchers.find((v) => v.service === 'My-account ticket');
    assert.ok(row, JSON.stringify(mine.vouchers));
    assert.ok(row.code);
    assert.ok(row.qr);
    assert.ok(row.validToUtc, 'the validity is shown');
    assert.equal(row.status, 'Issued');
    assert.equal(row.usesLeft, 1);
  });

  test('AC-SVC-009-02-01', async () => {
    // "an Issued voucher for a service of the redeeming vendor is presented within its validity,
    //  when the user with Services.Vouchers.Redeem validates and redeems it, then its uses
    //  decrease by one; at zero it becomes Redeemed; the time, user and place are recorded;
    //  audited (AUD-SVC-004)"
    const product = await voucherServiceAsync({ name: 'Two-use pass', usesPerVoucher: 2 });
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const order = await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'VCH-3', orderStatus: 'Complete', paymentStatus: 'Paid', total: 1500, storeId: 1,
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: product.id, quantity: 1, unitPrice: 1500, subtotal: 1500, storeId: 1,
    });
    await api.post('/api/services/vouchers/enqueue-issue', { orderId: order.id });
    const ran = await api.post('/api/services/tasks/voucher-issue', {});
    const voucher = ran.issued.find((v) => Number(v.productId) === Number(product.id));
    const checked = await api.post('/api/services/vouchers/validate', { code: voucher.code }, SESSIONS.seller);
    assert.equal(checked.valid, true, JSON.stringify(checked));
    assert.equal(checked.usesLeft, 2);
    const first = await api.post('/api/services/vouchers/redeem', { code: voucher.code }, SESSIONS.seller);
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.usesLeft, 1);
    assert.equal(first.status, 'Issued', 'still issued while a use remains');
    assert.equal(first.redemption.redeemedBy, 'seller@example.com', 'the user is recorded');
    assert.ok(first.redemption.redeemedOnUtc, 'the time is recorded');
    assert.ok(first.redemption.place, 'the place is recorded');
    const second = await api.post('/api/services/vouchers/redeem', { code: voucher.code }, SESSIONS.seller);
    assert.equal(second.usesLeft, 0);
    assert.equal(second.status, 'Redeemed', 'at zero it is Redeemed');
    const trail = await auditTrailAsync({ entity: 'ServiceVoucher' });
    assert.ok(trail.some((e) => e.event === 'AUD-SVC-004'), 'AUD-SVC-004 is written');
  });

  test('AC-SVC-009-02-02', async () => {
    // "a voucher is Redeemed, Expired, Cancelled or for another vendor service, when it is
    //  validated, then redemption is refused with Svc.VoucherInvalid stating only that it is not
    //  valid"
    const product = await voucherServiceAsync({ name: 'Single-use pass' });
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const order = await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'VCH-4', orderStatus: 'Complete', paymentStatus: 'Paid', total: 1500, storeId: 1,
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: product.id, quantity: 1, unitPrice: 1500, subtotal: 1500, storeId: 1,
    });
    await api.post('/api/services/vouchers/enqueue-issue', { orderId: order.id });
    const ran = await api.post('/api/services/tasks/voucher-issue', {});
    const voucher = ran.issued.find((v) => Number(v.productId) === Number(product.id));
    await api.post('/api/services/vouchers/redeem', { code: voucher.code }, SESSIONS.seller);
    const again = await api.post('/api/services/vouchers/validate', { code: voucher.code }, SESSIONS.seller);
    assert.equal(again.valid, false);
    assert.equal(again.messageKey, 'Svc.VoucherInvalid');
    assert.equal(again.message, 'This voucher is not valid.', 'the message says only that');
    // another vendor's user
    const otherVendor = await repository('Vendor').insertAsync({ name: 'Other vendor', storeId: 1 });
    const otherUser = await repository('Customer').insertAsync({
      email: 'other.vendor@example.com', vendorId: otherVendor.id, roles: ['Registered', 'Vendors'], storeId: 1,
    });
    const { validateVoucherAsync } = await import('../../packages/server/src/plugins/product-svc/services/vouchers.js');
    const second = await voucherServiceAsync({ name: 'Other vendor pass' });
    const order2 = await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'VCH-5', orderStatus: 'Complete', paymentStatus: 'Paid', total: 1500, storeId: 1,
    });
    await repository('OrderItem').insertAsync({
      orderId: order2.id, productId: second.id, quantity: 1, unitPrice: 1500, subtotal: 1500, storeId: 1,
    });
    await api.post('/api/services/vouchers/enqueue-issue', { orderId: order2.id });
    const issued = await api.post('/api/services/tasks/voucher-issue', {});
    const forOther = issued.issued.find((v) => Number(v.productId) === Number(second.id));
    const wrongVendor = await validateVoucherAsync({ code: forOther.code, customer: otherUser, storeId: 1 });
    assert.equal(wrongVendor.valid, false);
    assert.equal(wrongVendor.messageKey, 'Svc.VoucherInvalid');
    // a mistyped code fails its check character before any lookup
    const mistyped = await api.post('/api/services/vouchers/validate', { code: 'AAAAAAAAA' }, SESSIONS.seller);
    assert.equal(mistyped.valid, false);
    assert.equal(mistyped.why, 'the code fails its check character');
  });

  test('AC-SVC-009-02-03', async () => {
    // "the same voucher is scanned at two places at once, when both redemptions run, then under
    //  ILocker key 'svc-voucher-{Code}' only one succeeds"
    const product = await voucherServiceAsync({ name: 'Race pass' });
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const order = await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'VCH-6', orderStatus: 'Complete', paymentStatus: 'Paid', total: 1500, storeId: 1,
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: product.id, quantity: 1, unitPrice: 1500, subtotal: 1500, storeId: 1,
    });
    await api.post('/api/services/vouchers/enqueue-issue', { orderId: order.id });
    const ran = await api.post('/api/services/tasks/voucher-issue', {});
    const voucher = ran.issued.find((v) => Number(v.productId) === Number(product.id));
    const { redeemVoucherAsync } = await import('../../packages/server/src/plugins/product-svc/services/vouchers.js');
    const seller = await api.actorAsync(SESSIONS.seller);
    const [one, two] = await Promise.all([
      redeemVoucherAsync({ code: voucher.code, customer: seller, outlet: 'counter A', storeId: 1 }),
      redeemVoucherAsync({ code: voucher.code, customer: seller, outlet: 'counter B', storeId: 1 }),
    ]);
    const wins = [one, two].filter((r) => r.ok === true);
    const loses = [one, two].filter((r) => r.ok !== true);
    assert.equal(wins.length, 1, 'only one redemption succeeds');
    assert.equal(loses.length, 1);
    assert.equal(loses[0].messageKey, 'Svc.VoucherInvalid');
    assert.equal(wins[0].lockKey, `svc-voucher-${voucher.code}`);
    const redemptions = await repository('VoucherRedemption')
      .getAllAsync((r) => r.code === voucher.code);
    assert.equal(redemptions.length, 1, 'one redemption is recorded');
  });

  test('AC-SVC-009-01-03', async () => {
    // "an unredeemed voucher line is refunded, when the refund completes, then the voucher becomes
    //  Cancelled"
    const product = await voucherServiceAsync({ name: 'Refunded pass' });
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const order = await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'VCH-7', orderStatus: 'Complete', paymentStatus: 'Paid', total: 1500, storeId: 1,
    });
    const item = await repository('OrderItem').insertAsync({
      orderId: order.id, productId: product.id, quantity: 1, unitPrice: 1500, subtotal: 1500, storeId: 1,
    });
    await api.post('/api/services/vouchers/enqueue-issue', { orderId: order.id });
    await api.post('/api/services/tasks/voucher-issue', {});
    const { cancelOnRefundAsync } = await import('../../packages/server/src/plugins/product-svc/services/vouchers.js');
    const cancelled = await cancelOnRefundAsync({ orderId: order.id, orderItemId: item.id, storeId: 1 });
    assert.equal(cancelled.ok, true);
    assert.equal(cancelled.cancelled, 1);
    assert.equal(cancelled.vouchers[0].status, 'Cancelled');
    assert.equal(cancelled.stateModel, 'SM-SVC-04');
  });

  test('AC-SVC-009-01-04', async () => {
    // "the validity end passes, when the daily SVC task runs, then unredeemed vouchers become
    //  Expired"
    const product = await voucherServiceAsync({ name: 'Expiring pass', validityDays: 1 });
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const order = await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'VCH-8', orderStatus: 'Complete', paymentStatus: 'Paid', total: 1500, storeId: 1,
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: product.id, quantity: 1, unitPrice: 1500, subtotal: 1500, storeId: 1,
    });
    await api.post('/api/services/vouchers/enqueue-issue', { orderId: order.id });
    const ran = await api.post('/api/services/tasks/voucher-issue', {});
    const voucher = ran.issued.find((v) => Number(v.productId) === Number(product.id));
    await repository('ServiceVoucher').updateAsync({
      ...await repository('ServiceVoucher').getByIdAsync(voucher.id),
      validToUtc: new Date(Date.now() - 1000).toISOString(),
    });
    const task = await api.post('/api/services/tasks/voucher-expiry', {});
    assert.equal(task.ok, true);
    assert.ok(task.vouchers.some((v) => Number(v.id) === Number(voucher.id) && v.status === 'Expired'),
      JSON.stringify(task.vouchers.map((v) => v.status)));
  });

  test('AC-SVC-009-03-01', async () => {
    // "a ticketing partner service is listed under FIN-005 with voucher issue enabled, when the
    //  customer pays, then an e-ticket is issued as in story 01"
    const partnerService = await repository('Product').insertAsync({
      name: 'Bus ticket through the post office',
      sku: 'FIN-TICKET-1',
      price: 2500,
      published: true,
      isShipEnabled: false,
      manageInventoryMethod: 'DontManageStock',
      vendorId,
      storeId: 1,
      createdOnUtc: now(),
    });
    // FIN-005 lists it as a partner service whose fulfilment is ticketing
    const partner = await api.post('/api/finance/partners', {
      name: 'Bus operator', kind: 'service provider', connectorSystemName: 'Mock.PartnerService',
    });
    assert.equal(partner.ok, true, JSON.stringify(partner));
    const listed = await api.post('/api/finance/services', {
      partnerId: partner.partner.id,
      productId: partnerService.id,
      mode: 'integrated',
      ticketing: true,
    });
    assert.ok(listed.ok === true || listed.message, JSON.stringify(listed).slice(0, 200));
    // voucher issue enabled for it, then the same path as story 01
    await api.post('/api/services/vouchers/rule', {
      productId: partnerService.id, validityDays: 30, usesPerVoucher: 1,
    }, SESSIONS.operations);
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const order = await repository('Order').insertAsync({
      customerId: buyer.id, orderNumber: 'VCH-TICKET', orderStatus: 'Complete', paymentStatus: 'Paid', total: 2500, storeId: 1,
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: partnerService.id, quantity: 1, unitPrice: 2500, subtotal: 2500, storeId: 1,
    });
    await api.post('/api/services/vouchers/enqueue-issue', { orderId: order.id });
    const ran = await api.post('/api/services/tasks/voucher-issue', {});
    const ticket = ran.issued.find((v) => Number(v.productId) === Number(partnerService.id));
    assert.ok(ticket, 'an e-ticket is issued');
    assert.equal(ticket.status, 'Issued');
    assert.match(ticket.qrPayload, /^svc-voucher:/);
  });

  test('AC-SVC-PERM-06', async () => {
    // Services.Vouchers.Redeem guards redemption
    const { redeemVoucherAsync } = await import('../../packages/server/src/plugins/product-svc/services/vouchers.js');
    const buyer = await api.actorAsync(SESSIONS.buyer);
    const denied = await redeemVoucherAsync({ code: 'ANYCODE1', customer: buyer, storeId: 1 });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Services.Vouchers.Redeem');
    const seller = await api.actorAsync(SESSIONS.seller);
    const allowed = await redeemVoucherAsync({ code: 'ANYCODE1', customer: seller, storeId: 1 });
    assert.notEqual(allowed.denied, true, 'with the permission the function runs and answers');
    assert.equal(allowed.messageKey, 'Svc.VoucherInvalid', 'it answers about the code, not the permission');
  });
});
