// Batch A of PRD-LOG: PRD-LOG-004 serviceability rules (8 ACs) and PRD-LOG-003 pickup points and
// outlets (9). One test per AC, named by AC ID.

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
import {
  saveServiceAreaAsync, serviceAreasAsync, areaForAddressAsync, saveSellerCoverageAsync,
  saveProductDeliveryOptionAsync, serviceLevelsForAsync, isServiceableAsync, deliveryStepAsync,
  RURAL_SRC_LABEL,
} from '../../packages/server/src/plugins/product-log/services/coverage.js';
import {
  saveOutletAsync, saveOutletExtensionAsync, addClosureAsync, endClosureAsync, linkWarehouseAsync,
  outletsForAsync, recordOrderOutletAsync, orderOutletAsync, ordersForOutletAsync, allOutletsAsync,
  REMOVED_AT_SOURCE,
} from '../../packages/server/src/plugins/product-log/services/outlets.js';
import { outletsAsync, serviceableAsync } from '../../packages/server/src/plugins/product-log/services/delivery-data.js';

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

/** A shipping method of its own for a test, so other tests are not disturbed. */
async function methodAsync(name, displayOrder = 10) {
  return repository('ShippingMethod').insertAsync({
    name, description: `${name} service`, displayOrder, active: true,
  });
}

async function outletAsync(m, extra = {}) {
  const saved = await saveOutletAsync({
    name: `Outlet ${m}`,
    address1: `${m} Post Street`,
    city: 'Lilongwe',
    county: `District ${m}`,
    openingHours: 'Mon-Fri 08:00-17:00',
    pickupFee: 1.5,
    latitude: -13.98,
    longitude: 33.78,
    transitDays: 2,
    customer: await adminAsync(),
    ...extra,
  });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  // the outlet's own district is a coverage area that it serves, so a shopper there may use it
  await saveServiceAreaAsync({
    county: `District ${m}`,
    servingStorePickupPointIds: [saved.outlet.id],
    customer: await adminAsync(),
  });
  return saved.outlet;
}

/* ================================================================= PRD-LOG-004 === */

describe('PRD-LOG-004 serviceability rules', () => {
  test('AC-LOG-004-01-01', async () => {
    const m = mark();
    const method = await methodAsync(`Standard ${m}`);
    const denied = await saveServiceAreaAsync({
      county: `District ${m}`, locationType: 'rural', customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Configuration.ManageShippingSettings');
    assert.equal(denied.nothingChanged, true);

    const saved = await saveServiceAreaAsync({
      countryId: 1,
      county: `District ${m}`,
      postalCodePattern: `${m}*`,
      locationType: 'rural',
      allowedShippingMethodIds: [method.id],
      servingStorePickupPointIds: [],
      customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.area.locationType, 'rural');
    assert.equal(saved.locationTypeLabel, RURAL_SRC_LABEL,
      'the source of the rural classification is still an open decision, so it is labelled');
    assert.deepEqual(saved.area.allowedShippingMethodIds, [Number(method.id)]);

    const refused = await saveServiceAreaAsync({
      county: `District ${m}`, locationType: 'semi-urban', customer: await adminAsync(),
    });
    assert.equal(refused.ok, false, 'the location type is one of the two the chapter names');

    const trail = await auditTrailAsync({ entity: 'ServiceArea', entityId: saved.area.id });
    const entries = trail.filter((e) => e.event === 'AUD-LOG-002');
    assert.ok(entries.length >= 1, 'the area is audited');
    assert.equal(entries[0].actor, 'admin@example.com');
    assert.deepEqual(entries[0].after.allowedShippingMethodIds, [Number(method.id)]);
    assert.ok((await serviceAreasAsync({})).some((a) => Number(a.id) === Number(saved.area.id)));
  });

  test('AC-LOG-004-03-01', async () => {
    const m = mark();
    const allowed = await methodAsync(`Allowed ${m}`, 1);
    const notAllowed = await methodAsync(`Not allowed ${m}`, 2);
    await saveServiceAreaAsync({
      county: `Served ${m}`,
      allowedShippingMethodIds: [allowed.id],
      customer: await adminAsync(),
    });
    const levels = await serviceLevelsForAsync({ address: { county: `Served ${m}` } });
    assert.ok(levels.offered.some((o) => Number(o.id) === Number(allowed.id)),
      'the level the area allows is listed');
    const refused = levels.refused.find((o) => Number(o.id) === Number(notAllowed.id));
    assert.ok(refused, 'and the one it does not is not');
    assert.ok(refused.reasons.some((x) => /coverage area does not allow/.test(x)));
    assert.equal(levels.rule, 'BR-LOG-020');

    // an address in no area at all gets nothing
    const nowhere = await serviceLevelsForAsync({ address: { county: `Nowhere ${m}` } });
    assert.equal(nowhere.area, null);
    assert.equal(nowhere.offered.length, 0);
    assert.ok(nowhere.refused.every((x) => x.reasons.some((r) => /not in any coverage area/.test(r))));
  });

  test('AC-LOG-004-03-02', async () => {
    const m = mark();
    const outletX = await outletAsync(`X${m}`);
    const outletY = await outletAsync(`Y${m}`);
    const outletZ = await outletAsync(`Z${m}`);
    await saveServiceAreaAsync({
      county: `Two outlets ${m}`,
      servingStorePickupPointIds: [outletX.id, outletY.id],
      customer: await adminAsync(),
    });
    const answer = await outletsForAsync({ address: { county: `Two outlets ${m}` } });
    const listed = answer.outlets.map((o) => Number(o.id));
    assert.ok(listed.includes(Number(outletX.id)) && listed.includes(Number(outletY.id)),
      'the outlets that serve the area are listed');
    assert.equal(listed.includes(Number(outletZ.id)), false, 'and no others');
    const why = answer.refused.find((o) => Number(o.id) === Number(outletZ.id));
    assert.ok(why.reasons.some((r) => /does not serve the destination area/.test(r.reason)));
  });

  test('AC-LOG-004-03-03', async () => {
    const m = mark();
    // an address in no coverage area, and no outlet serving it
    const answer = await deliveryStepAsync({ address: { county: `Empty ${m}` } });
    assert.equal(answer.ok, false);
    assert.equal(answer.stopped, true);
    assert.equal(answer.methods.length, 0);
    assert.equal(answer.outlets.length, 0);
    assert.equal(answer.message.key, 'Log.NoDeliveryAvailable');
    assert.equal(answer.message.text,
      'Delivery is not available to this address. Please choose another address or a pickup point.');
  });

  test('AC-LOG-004-03-04', async () => {
    const m = mark();
    const allowed = await methodAsync(`Product allowed ${m}`, 1);
    const other = await methodAsync(`Product other ${m}`, 2);
    const outletA = await outletAsync(`A${m}`);
    const outletB = await outletAsync(`B${m}`);
    await saveServiceAreaAsync({
      county: `Product area ${m}`,
      allowedShippingMethodIds: [allowed.id, other.id],
      servingStorePickupPointIds: [outletA.id, outletB.id],
      customer: await adminAsync(),
    });
    const product = await repository('Product').insertAsync({
      name: `Restricted service ${m}`, price: 10, published: true, isShipEnabled: true,
    });
    const free = await repository('Product').insertAsync({
      name: `Unrestricted ${m}`, price: 10, published: true, isShipEnabled: true,
    });
    // with no list, every option the area allows applies
    const before = await serviceLevelsForAsync({
      address: { county: `Product area ${m}` }, productIds: [free.id],
    });
    assert.equal(before.offered.length >= 2, true);

    const saved = await saveProductDeliveryOptionAsync({
      productId: product.id,
      allowedShippingMethodIds: [allowed.id],
      allowedStorePickupPointIds: [outletA.id],
      customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const after = await serviceLevelsForAsync({
      address: { county: `Product area ${m}` }, productIds: [product.id],
    });
    assert.deepEqual(after.offered.map((o) => Number(o.id)), [Number(allowed.id)],
      'only the service levels the product allows are offered');
    const outletAnswer = await outletsForAsync({
      address: { county: `Product area ${m}` }, productIds: [product.id],
    });
    assert.deepEqual(outletAnswer.outlets.map((o) => Number(o.id)), [Number(outletA.id)],
      'and only the outlets it allows');
  });

  test('AC-LOG-004-03-05', async () => {
    const m = mark();
    const method = await methodAsync(`Contract ${m}`);
    await saveServiceAreaAsync({
      county: `Contract area ${m}`,
      allowedShippingMethodIds: [method.id],
      customer: await adminAsync(),
    });
    const inside = await isServiceableAsync({
      address: { county: `Contract area ${m}` }, shippingMethodId: method.id,
    });
    assert.equal(inside.serviceable, true);
    assert.equal(inside.rule, 'BR-LOG-020');
    const outside = await isServiceableAsync({
      address: { county: `Elsewhere ${m}` }, shippingMethodId: method.id,
    });
    assert.equal(outside.serviceable, false);
    assert.match(outside.reason, /not in any coverage area/);
    assert.equal(outside.messageKey, 'Log.NoDeliveryAvailable');

    // the same answer through the registered contract, by the same rule
    const { providers } = await import('../../packages/server/src/core/providers.js');
    const [contract] = providers('IC-LOG-06');
    assert.ok(contract, 'IC-LOG-06 is registered');
    const asked = await contract.fn({
      operation: 'IsServiceable',
      productId: (await repository('Product').getAllAsync((p) => p.published === true))[0].id,
      district: `Elsewhere ${m}`,
      option: 'delivery',
    });
    assert.equal(asked.serviceable, false, JSON.stringify(asked));
  });

  test('AC-LOG-004-02-01', async () => {
    const m = mark();
    const method = await methodAsync(`Seller area ${m}`);
    await saveServiceAreaAsync({
      county: `Buyer district ${m}`,
      allowedShippingMethodIds: [method.id],
      customer: await adminAsync(),
    });
    const vendor = await repository('Vendor').insertAsync({
      name: `Seller ${m}`, email: `seller-${m}@example.com`, active: true,
    });
    await withSettingsAsync({ 'log.marketplacepackactive': true }, async () => {
      // the seller delivers to another district only
      const coverage = await saveSellerCoverageAsync({
        vendorId: vendor.id, counties: [`Other district ${m}`], customer: await adminAsync(),
      });
      assert.equal(coverage.ok, true, JSON.stringify(coverage));
      const answer = await serviceLevelsForAsync({
        address: { county: `Buyer district ${m}` }, vendorIds: [vendor.id],
      });
      assert.equal(answer.offered.length, 0, 'delivery is not offered for that seller');
      assert.deepEqual(answer.sellersOutside, [Number(vendor.id)]);
      assert.equal(answer.sellerMessage.key, 'Log.SellerAreaNotCovered');
      assert.match(answer.sellerMessage.text, /cannot be delivered to this address by their seller/);

      // once the buyer's district is in the seller's coverage, delivery is offered again
      await saveSellerCoverageAsync({
        vendorId: vendor.id,
        counties: [`Other district ${m}`, `Buyer district ${m}`],
        customer: await adminAsync(),
      });
      const now_ = await serviceLevelsForAsync({
        address: { county: `Buyer district ${m}` }, vendorIds: [vendor.id],
      });
      assert.ok(now_.offered.some((o) => Number(o.id) === Number(method.id)));
      assert.deepEqual(now_.sellersOutside, []);
    });
  });

  test('AC-LOG-004-02-02', async () => {
    const m = mark();
    const method = await methodAsync(`Recheck ${m}`);
    await saveServiceAreaAsync({
      county: `Checked ${m}`, allowedShippingMethodIds: [method.id], customer: await adminAsync(),
    });
    const vendor = await repository('Vendor').insertAsync({
      name: `Recheck seller ${m}`, email: `recheck-${m}@example.com`, active: true,
    });
    await withSettingsAsync({ 'log.marketplacepackactive': true }, async () => {
      await saveSellerCoverageAsync({
        vendorId: vendor.id, counties: [`Checked ${m}`], customer: await adminAsync(),
      });
      const atStep = await isServiceableAsync({
        address: { county: `Checked ${m}` }, shippingMethodId: method.id, vendorIds: [vendor.id],
      });
      assert.equal(atStep.serviceable, true, 'the step allows it');

      // the shopper changes the address between the step and placement: the same check refuses it
      const atPlacement = await isServiceableAsync({
        address: { county: `Changed ${m}` }, shippingMethodId: method.id, vendorIds: [vendor.id],
      });
      assert.equal(atPlacement.serviceable, false,
        'the check before placement refuses the changed address');
      assert.equal(atPlacement.messageKey, 'Log.NoDeliveryAvailable');
    });
  });
});

/* ================================================================= PRD-LOG-003 === */

describe('PRD-LOG-003 pickup points and outlets', () => {
  test('AC-LOG-003-03-01', async () => {
    const m = mark();
    const before = (await repository('StorePickupPoint').getAllAsync(() => true)).length;
    const saved = await saveOutletAsync({
      name: `Stored once ${m}`,
      address1: '1 Post Street',
      city: 'Blantyre',
      county: `Blantyre ${m}`,
      openingHours: 'Mon-Sat 08:00-18:00',
      pickupFee: 2,
      latitude: -15.78,
      longitude: 35.0,
      transitDays: 1,
      extension: { freeStorageDays: 5, dailyCharge: 0.5 },
      customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.nativeEntity, 'StorePickupPoint');
    assert.equal(saved.secondTable, false, 'no second outlet table is created');
    const points = await repository('StorePickupPoint').getAllAsync(() => true);
    assert.equal(points.length, before + 1, 'the outlet is stored once, in the native table');
    assert.equal(Number(saved.extension.pickupPointId), Number(saved.outlet.id),
      'and the LOG extension references it by its id');
    assert.equal(saved.extension.freeStorageDays, 5);
    const denied = await saveOutletAsync({ name: `Denied ${m}`, customer: await buyerAsync() });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Configuration.ManageShippingSettings');
  });

  test('AC-LOG-003-01-01', async () => {
    const m = mark();
    const outlet = await outletAsync(m);
    const off = await withSettingsAsync({
      'shippingsettings.allowpickupinstore': false,
    }, () => outletsForAsync({ address: { county: `District ${m}` } }));
    assert.equal(off.offered, false);
    assert.equal(off.setting, 'shippingsettings.allowpickupinstore');

    const on = await withSettingsAsync({
      'shippingsettings.allowpickupinstore': true,
      'shippingsettings.displaypickuppointsonmap': true,
    }, () => outletsForAsync({ address: { county: `District ${m}` } }));
    assert.equal(on.offered, true);
    const row = on.outlets.find((o) => Number(o.id) === Number(outlet.id));
    assert.ok(row, 'the outlet is listed');
    assert.equal(row.name, `Outlet ${m}`);
    assert.equal(row.openingHours, 'Mon-Fri 08:00-17:00', 'with its opening hours');
    assert.equal(row.pickupFee, 1.5, 'and its fee');
    assert.equal(on.onMap, true, 'and on the map when the shop shows one');
    assert.equal(on.mapKeySetting, 'shippingsettings.googlemapsapikey');
    assert.ok(row.latitude !== null && row.longitude !== null, 'with coordinates for the map');
  });

  test('AC-LOG-003-02-01', async () => {
    const m = mark();
    const outlet = await outletAsync(m);
    const from = new Date(Date.now() + 2 * 86400000);
    const to = new Date(Date.now() + 9 * 86400000);
    const closure = await addClosureAsync({
      pickupPointId: outlet.id,
      fromUtc: from.toISOString(),
      toUtc: to.toISOString(),
      reason: 'stocktaking',
      customer: await logisticsAsync(),
    });
    assert.equal(closure.ok, true, JSON.stringify(closure));

    // a shopper whose parcel would arrive during the closure is not sent there
    const during = await outletsForAsync({
      address: { county: `District ${m}` },
      arrivalDate: new Date(Date.now() + 4 * 86400000).toISOString(),
    });
    assert.equal(during.outlets.some((o) => Number(o.id) === Number(outlet.id)), false);
    const why = during.refused.find((o) => Number(o.id) === Number(outlet.id));
    assert.equal(why.messageKey, 'Log.OutletClosed');
    assert.equal(why.reasons[0].message, 'This pickup point is temporarily closed.');

    // outside the closure it is offered again
    const after = await outletsForAsync({
      address: { county: `District ${m}` },
      arrivalDate: new Date(Date.now() + 20 * 86400000).toISOString(),
    });
    assert.ok(after.outlets.some((o) => Number(o.id) === Number(outlet.id)));

    const ended = await endClosureAsync({
      closureId: closure.closure.id, customer: await logisticsAsync(),
    });
    assert.equal(ended.ok, true);
    const now_ = await outletsForAsync({
      address: { county: `District ${m}` },
      arrivalDate: new Date(Date.now() + 4 * 86400000).toISOString(),
    });
    assert.ok(now_.outlets.some((o) => Number(o.id) === Number(outlet.id)),
      'and once the closure has ended it is offered for that date too');
  });

  test('AC-LOG-003-02-02', async () => {
    const m = mark();
    const outlet = await outletAsync(m);
    const full = await saveOutletExtensionAsync({
      pickupPointId: outlet.id, isFull: true, customer: await logisticsAsync(),
    });
    assert.equal(full.ok, true, JSON.stringify(full));
    const answer = await outletsForAsync({ address: { county: `District ${m}` } });
    assert.equal(answer.outlets.some((o) => Number(o.id) === Number(outlet.id)), false,
      'a full outlet is not offered');
    const why = answer.refused.find((o) => Number(o.id) === Number(outlet.id));
    assert.equal(why.messageKey, 'Log.OutletFull');
    assert.equal(why.reasons[0].message, 'This pickup point cannot accept more parcels at the moment.');
  });

  test('AC-LOG-003-02-03', async () => {
    const m = mark();
    const outlet = await outletAsync(m);
    const order = await repository('Order').insertAsync({
      orderNumber: `OUT-${m}`, customerId: (await buyerAsync()).id, storeId: 1, stage: 'Paid', total: 20,
    });
    await recordOrderOutletAsync({ orderId: order.id, pickupPointId: outlet.id });

    const flagged = await saveOutletExtensionAsync({
      pickupPointId: outlet.id, isFull: true, customer: await logisticsAsync(),
    });
    assert.ok(flagged.ordersToFollowUp.some((o) => o.orderNumber === `OUT-${m}`),
      'the orders already placed for that outlet are listed for operations');
    const closure = await addClosureAsync({
      pickupPointId: outlet.id, reason: 'flooding', customer: await logisticsAsync(),
    });
    assert.ok(closure.ordersToFollowUp.some((o) => o.orderNumber === `OUT-${m}`));

    const trail = await auditTrailAsync({ entity: 'OutletExtension' });
    const entries = trail.filter((e) => e.event === 'AUD-LOG-011'
      && Number(e.entityId) === Number(flagged.extension.id));
    assert.ok(entries.length >= 1, 'the capacity flag is audited');
    assert.equal(entries[0].after.isFull, true);
    const closureTrail = await auditTrailAsync({
      entity: 'OutletClosure', entityId: closure.closure.id,
    });
    assert.ok(closureTrail.some((e) => e.event === 'AUD-LOG-011'), 'and so is the closure');
  });

  test('AC-LOG-003-03-02', async () => {
    const m = mark();
    const outlet = await outletAsync(m);
    const before = (await repository('StorePickupPoint').getAllAsync(() => true)).length;
    // the sync finds the outlet gone at the source: it is closed with no end date, never deleted
    const closure = await addClosureAsync({
      pickupPointId: outlet.id, reason: REMOVED_AT_SOURCE, customer: await adminAsync(),
    });
    assert.equal(closure.ok, true, JSON.stringify(closure));
    assert.equal(closure.openEnded, true);
    assert.equal((await repository('StorePickupPoint').getAllAsync(() => true)).length, before,
      'the native row is not deleted, because it has no active flag');
    const answer = await outletsForAsync({ address: { county: `District ${m}` } });
    assert.equal(answer.outlets.some((o) => Number(o.id) === Number(outlet.id)), false,
      'and the outlet is no longer offered');
    const far = await outletsForAsync({
      address: { county: `District ${m}` },
      arrivalDate: new Date(Date.now() + 365 * 86400000).toISOString(),
    });
    assert.equal(far.outlets.some((o) => Number(o.id) === Number(outlet.id)), false,
      'not for any date');
    // an order already placed keeps its outlet
    const order = await repository('Order').insertAsync({
      orderNumber: `KEEP-${m}`, customerId: (await buyerAsync()).id, storeId: 1, stage: 'Paid', total: 5,
    });
    await recordOrderOutletAsync({ orderId: order.id, pickupPointId: outlet.id });
    const kept = await orderOutletAsync(order.id);
    assert.equal(Number(kept.pickupPointId), Number(outlet.id));
  });

  test('AC-LOG-003-03-03', async () => {
    const m = mark();
    const outlet = await outletAsync(m);
    const warehouse = await repository('Warehouse').insertAsync({
      name: `Warehouse ${m}`, district: `District ${m}`, latitude: -13.9, longitude: 33.7,
    });
    const denied = await linkWarehouseAsync({
      pickupPointId: outlet.id, warehouseId: warehouse.id, customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    const saved = await linkWarehouseAsync({
      pickupPointId: outlet.id, warehouseId: warehouse.id, customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.storedOnce, true);
    assert.deepEqual(saved.readBy, ['IC-LOG-06', 'PRD-SRC-004', 'PRD-SRC-018']);
    const links = await repository('PickupPointWarehouse')
      .getAllAsync((l) => Number(l.pickupPointId) === Number(outlet.id));
    assert.equal(links.length, 1, 'the link is stored once');

    // saving it again changes the one row rather than adding a second
    await linkWarehouseAsync({
      pickupPointId: outlet.id, warehouseId: warehouse.id, customer: await adminAsync(),
    });
    assert.equal((await repository('PickupPointWarehouse')
      .getAllAsync((l) => Number(l.pickupPointId) === Number(outlet.id))).length, 1);

    // and the outlet list carries the warehouse, which is what IC-LOG-06 serves
    const listed = await outletsAsync({ district: `District ${m}` });
    const row = listed.find((o) => Number(o.id) === Number(outlet.id));
    assert.equal(Number(row.warehouseId), Number(warehouse.id));
    const trail = await auditTrailAsync({ entity: 'PickupPointWarehouse', entityId: saved.link.id });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-011'), 'the link is audited');
  });

  test('AC-LOG-003-03-04', async () => {
    const m = mark();
    const returns = await outletAsync(`R${m}`);
    const noReturns = await outletAsync(`N${m}`);
    const saved = await saveOutletExtensionAsync({
      pickupPointId: returns.id, acceptsReturns: true, customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const forReturns = await outletsForAsync({ returnsOnly: true });
    const listed = forReturns.outlets.map((o) => Number(o.id));
    assert.ok(listed.includes(Number(returns.id)), 'the outlet that accepts returns is listed');
    assert.equal(listed.includes(Number(noReturns.id)), false, 'and the one that does not is not');
    const all = await outletsForAsync({});
    assert.ok(all.outlets.map((o) => Number(o.id)).includes(Number(noReturns.id)),
      'without the returns filter both are offered for collection');
    const trail = await auditTrailAsync({ entity: 'OutletExtension', entityId: saved.extension.id });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-011' && e.after.acceptsReturns === true));
  });

  test('AC-LOG-003-01-02', async () => {
    const m = mark();
    const outlet = await outletAsync(m);
    const order = await repository('Order').insertAsync({
      orderNumber: `PICK-${m}`,
      customerId: (await buyerAsync()).id,
      storeId: 1,
      stage: 'Paid',
      total: 30,
      pickUpInStore: true,
      pickupAddressId: 7,
    });
    const saved = await recordOrderOutletAsync({ orderId: order.id, pickupPointId: outlet.id });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.from, 'the SelectedPickupPoint generic attribute');
    assert.match(saved.nativeOrderKeeps, /PickupAddressId/);
    const stored = await orderOutletAsync(order.id);
    assert.equal(Number(stored.pickupPointId), Number(outlet.id),
      'the chosen outlet is stored against the order, not only its address');
    assert.ok((await ordersForOutletAsync({ pickupPointId: outlet.id }))
      .some((o) => o.orderNumber === `PICK-${m}`));
    assert.ok((await allOutletsAsync({})).some((o) => Number(o.id) === Number(outlet.id)));
    // the pickup serviceability answer still comes from one rule
    const product = (await repository('Product').getAllAsync((p) => p.published === true))[0];
    const answer = await serviceableAsync({
      productId: product.id, district: `District ${m}`, option: 'pickup',
    });
    assert.equal(typeof answer.serviceable, 'boolean');
  });
});
