// Batch C of PRD-LOG: PRD-LOG-002 the delivery fee rule engine (13 ACs) and PRD-LOG-001 shipping
// methods and rates (7). One test per AC, named by AC ID.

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
import { saveServiceAreaAsync } from '../../packages/server/src/plugins/product-log/services/coverage.js';
import { saveOutletAsync } from '../../packages/server/src/plugins/product-log/services/outlets.js';
import {
  saveFeeTableAsync, quoteFeeAsync, tableInForceAsync, applyTariffRowsAsync,
  savePartnerShareRuleAsync, recordPartnerShareAsync, configurationExceptionsAsync,
  storeQuoteOnOrderAsync, shipmentSharesAsync, BASIS,
} from '../../packages/server/src/plugins/product-log/services/fees.js';
import {
  shippingOptionsAsync, storeChosenOptionAsync, activeRateMethodsAsync, FEE_ENGINE_SYSTEM_NAME,
} from '../../packages/server/src/plugins/product-log/services/shipping-options.js';
import { saveDeliveryStandardAsync, orderQuoteAsync } from '../../packages/server/src/plugins/product-log/services/edt.js';
import { saveServiceLevelAsync } from '../../packages/server/src/plugins/product-ord/services/service-levels.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const adminAsync = () => repository('Customer').getOneAsync((c) => c.email === 'admin@example.com');
const buyerAsync = () => repository('Customer').getOneAsync((c) => c.email === 'buyer@example.com');
const methodAsync = (name, displayOrder = 10) => repository('ShippingMethod').insertAsync({
  name, description: `${name} service`, displayOrder, active: true,
});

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

/* ================================================================= PRD-LOG-002 === */

describe('PRD-LOG-002 the delivery fee rule engine', () => {
  test('AC-LOG-002-01-01', async () => {
    const m = mark();
    const method = await methodAsync(`Fee standard ${m}`);
    const rural = await saveServiceAreaAsync({
      county: `Rural district ${m}`,
      locationType: 'rural',
      allowedShippingMethodIds: [method.id],
      customer: await adminAsync(),
    });
    const denied = await saveFeeTableAsync({
      shippingMethodId: method.id, components: [], customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Configuration.ManageShippingSettings');

    const table = await saveFeeTableAsync({
      shippingMethodId: method.id,
      basis: BASIS.Zone,
      effectiveFromUtc: '2026-01-01T00:00:00.000Z',
      components: [
        { type: 'base', amount: 4, serviceAreaId: rural.area.id },
        { type: 'weight band', from: 0, to: 5, amount: 1 },
        { type: 'weight band', from: 5.01, to: 20, amount: 3 },
        { type: 'location type', locationType: 'rural', amount: 2.5 },
      ],
      customer: await adminAsync(),
    });
    assert.equal(table.ok, true, JSON.stringify(table));

    // a rural address with a weight in the second band
    const quote = await quoteFeeAsync({
      shippingMethodId: method.id,
      address: { county: `Rural district ${m}` },
      weightKg: 8,
      subtotal: 100,
      at: '2026-06-01T00:00:00.000Z',
    });
    assert.equal(quote.ok, true, JSON.stringify(quote));
    assert.equal(quote.fee, 9.5, 'base 4 + band-2 component 3 + rural component 2.5');
    assert.equal(quote.components.length, 3);
    assert.equal(quote.locationType, 'rural');
    assert.equal(quote.feeTableVersion, table.version, 'the version in force was used');
    assert.equal(quote.rule, 'BR-LOG-010');
    const sum = quote.components.reduce((s, c) => s + c.amount, 0);
    assert.equal(Number(sum.toFixed(2)), quote.fee, 'the fee is the sum of the rounded components');

    const trail = await auditTrailAsync({ entity: 'DeliveryFeeTable', entityId: table.table.id });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-002'));
  });

  test('AC-LOG-002-01-02', async () => {
    const m = mark();
    const method = await methodAsync(`Distance ${m}`);
    await saveServiceAreaAsync({
      county: `Distance district ${m}`,
      allowedShippingMethodIds: [method.id],
      customer: await adminAsync(),
    });
    await saveFeeTableAsync({
      shippingMethodId: method.id,
      basis: BASIS.Distance,
      components: [
        { type: 'base', amount: 2 },
        { type: 'distance band', from: 0, to: 50, amount: 3 },
        { type: 'distance band', from: 50.01, to: 500, amount: 9 },
      ],
      customer: await adminAsync(),
    });
    const warehouse = await repository('Warehouse').insertAsync({
      name: `Origin ${m}`, latitude: -13.98, longitude: 33.78,
    });
    const address = await repository('Address').insertAsync({
      address1: `${m} Far Road`, city: 'Blantyre', county: `Distance district ${m}`,
    });
    await repository('AddressGeo').insertAsync({
      addressId: address.id, latitude: -15.78, longitude: 35.0, source: 'geocoded',
    });
    const quote = await quoteFeeAsync({
      shippingMethodId: method.id,
      address: { county: `Distance district ${m}`, addressId: address.id },
      originWarehouseId: warehouse.id,
      weightKg: 1,
    });
    assert.equal(quote.ok, true, JSON.stringify(quote));
    assert.ok(quote.distanceKm > 200, `the straight-line distance was used: ${quote.distanceKm}`);
    assert.equal(quote.fee, 11, 'base 2 + the band for that distance 9');
    assert.ok(quote.components.some((c) => c.type === 'distance band'));
    assert.equal(quote.basis, 'distance');
  });

  test('AC-LOG-002-01-03', async () => {
    const m = mark();
    const method = await methodAsync(`No coordinates ${m}`);
    const area = await saveServiceAreaAsync({
      county: `No-geo district ${m}`,
      allowedShippingMethodIds: [method.id],
      customer: await adminAsync(),
    });
    await saveFeeTableAsync({
      shippingMethodId: method.id,
      basis: BASIS.Distance,
      effectiveFromUtc: '2026-02-01T00:00:00.000Z',
      components: [{ type: 'distance band', from: 0, to: 100, amount: 5 }],
      customer: await adminAsync(),
    });
    // no zone table yet: the option is not offered and the case is logged
    const before = (await configurationExceptionsAsync({})).length;
    const refused = await quoteFeeAsync({
      shippingMethodId: method.id,
      address: { county: `No-geo district ${m}` },
      weightKg: 1,
      at: '2026-06-01T00:00:00.000Z',
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.offered, false);
    assert.equal(refused.rule, 'BR-LOG-011');
    assert.ok(refused.loggedAs, 'the case is logged');
    assert.equal((await configurationExceptionsAsync({})).length, before + 1);

    // with a zone table for the same service level, that table applies. Its effective date is
    // earlier than the distance table's, so the distance table is still the one in force and the
    // fall-back of BR-LOG-011 is what chooses the zone table.
    await saveFeeTableAsync({
      shippingMethodId: method.id,
      basis: BASIS.Zone,
      effectiveFromUtc: '2026-01-01T00:00:00.000Z',
      components: [{ type: 'zone', serviceAreaId: area.area.id, amount: 7 }],
      customer: await adminAsync(),
    });
    const quote = await quoteFeeAsync({
      shippingMethodId: method.id,
      address: { county: `No-geo district ${m}` },
      weightKg: 1,
      at: '2026-06-01T00:00:00.000Z',
    });
    assert.equal(quote.ok, true, JSON.stringify(quote));
    assert.equal(quote.fee, 7);
    assert.equal(quote.basis, 'zone');
    assert.match(quote.notes.join(' '), /zone table applies/);
  });

  test('AC-LOG-002-01-04', async () => {
    const m = mark();
    const method = await methodAsync(`Both options ${m}`);
    const outlet = await saveOutletAsync({
      name: `Fee outlet ${m}`, county: `Both district ${m}`, pickupFee: 1.25, customer: await adminAsync(),
    });
    await saveServiceAreaAsync({
      county: `Both district ${m}`,
      allowedShippingMethodIds: [method.id],
      servingStorePickupPointIds: [outlet.outlet.id],
      customer: await adminAsync(),
    });
    await saveFeeTableAsync({
      shippingMethodId: method.id,
      components: [
        { type: 'delivery', amount: 6 },
        { type: 'pickup', amount: 2 },
      ],
      customer: await adminAsync(),
    });
    const delivery = await quoteFeeAsync({
      shippingMethodId: method.id, address: { county: `Both district ${m}` }, option: 'delivery',
    });
    assert.equal(delivery.fee, 6, 'the delivery option uses the delivery table');
    assert.ok(delivery.components.every((c) => c.type !== 'pickup'));

    const pickup = await quoteFeeAsync({
      shippingMethodId: method.id,
      address: { county: `Both district ${m}` },
      option: 'pickup',
      pickupPointId: outlet.outlet.id,
    });
    assert.equal(pickup.fee, 3.25, 'the pickup table component 2 plus the outlet PickupFee 1.25');
    assert.ok(pickup.components.some((c) => /Collection fee at/.test(c.label)));
  });

  test('AC-LOG-002-01-05', async () => {
    const m = mark();
    const method = await methodAsync(`Location type ${m}`);
    await saveServiceAreaAsync({
      county: `Urban district ${m}`,
      locationType: 'urban',
      allowedShippingMethodIds: [method.id],
      customer: await adminAsync(),
    });
    await saveServiceAreaAsync({
      county: `Rural district ${m}`,
      locationType: 'rural',
      allowedShippingMethodIds: [method.id],
      customer: await adminAsync(),
    });
    await saveFeeTableAsync({
      shippingMethodId: method.id,
      components: [
        { type: 'base', amount: 3 },
        { type: 'location type', locationType: 'urban', amount: 1 },
        { type: 'location type', locationType: 'rural', amount: 4 },
      ],
      customer: await adminAsync(),
    });
    const urban = await quoteFeeAsync({
      shippingMethodId: method.id, address: { county: `Urban district ${m}` },
    });
    const rural = await quoteFeeAsync({
      shippingMethodId: method.id, address: { county: `Rural district ${m}` },
    });
    assert.equal(urban.locationType, 'urban', 'the location type comes from the coverage area');
    assert.equal(urban.fee, 4, 'base 3 + urban 1');
    assert.equal(rural.fee, 7, 'base 3 + rural 4');
    assert.notEqual(urban.fee, rural.fee);
  });

  test('AC-LOG-002-01-06', async () => {
    const m = mark();
    const method = await methodAsync(`Recalculated ${m}`);
    await saveServiceAreaAsync({
      county: `Recalc district ${m}`,
      locationType: 'rural',
      allowedShippingMethodIds: [method.id],
      customer: await adminAsync(),
    });
    await saveFeeTableAsync({
      shippingMethodId: method.id,
      components: [
        { type: 'base', amount: 2 },
        { type: 'weight band', from: 0, to: 100, rate: 0.5 },
        { type: 'location type', locationType: 'rural', amount: 2 },
      ],
      customer: await adminAsync(),
    });
    const light = await quoteFeeAsync({
      shippingMethodId: method.id, address: { county: `Recalc district ${m}` }, weightKg: 2,
    });
    const heavy = await quoteFeeAsync({
      shippingMethodId: method.id, address: { county: `Recalc district ${m}` }, weightKg: 10,
    });
    assert.equal(light.fee, 5, 'base 2 + 0.5 per kg x 2 kg + the rural component 2');
    assert.equal(heavy.fee, 9, 'and the fee follows the weight');
    const farther = await quoteFeeAsync({
      shippingMethodId: method.id, address: { county: `Elsewhere ${m}` }, weightKg: 2,
    });
    assert.notEqual(farther.fee, light.fee, 'and the address');
  });

  test('AC-LOG-002-02-01', async () => {
    const m = mark();
    const method = await methodAsync(`Breakdown ${m}`);
    await saveServiceAreaAsync({
      county: `Breakdown district ${m}`,
      locationType: 'rural',
      allowedShippingMethodIds: [method.id],
      customer: await adminAsync(),
    });
    await saveFeeTableAsync({
      shippingMethodId: method.id,
      components: [
        { type: 'base', amount: 2.5 },
        { type: 'weight band', from: 0, to: 10, amount: 1.75 },
        { type: 'location type', locationType: 'rural', amount: 3 },
        { type: 'delivery', amount: 0.5 },
      ],
      customer: await adminAsync(),
    });
    const quote = await quoteFeeAsync({
      shippingMethodId: method.id, address: { county: `Breakdown district ${m}` }, weightKg: 4,
    });
    assert.equal(quote.breakdownKey, 'Log.FeeBreakdown');
    assert.equal(quote.breakdownLabel, 'Delivery fee breakdown');
    assert.equal(quote.components.length, 4, 'every component is listed');
    for (const component of quote.components) {
      assert.ok(component.label, 'each with a label');
      assert.equal(typeof component.amount, 'number', 'and its amount');
    }
    assert.equal(
      Number(quote.components.reduce((s, c) => s + c.amount, 0).toFixed(2)),
      quote.fee,
      'and they sum to the fee',
    );
  });

  test('AC-LOG-002-02-02', async () => {
    const m = mark();
    const method = await methodAsync(`Stored quote ${m}`);
    await saveServiceAreaAsync({
      county: `Stored district ${m}`, allowedShippingMethodIds: [method.id], customer: await adminAsync(),
    });
    const table = await saveFeeTableAsync({
      shippingMethodId: method.id, components: [{ type: 'base', amount: 5 }], customer: await adminAsync(),
    });
    const quote = await quoteFeeAsync({
      shippingMethodId: method.id, address: { county: `Stored district ${m}` },
    });
    const order = await repository('Order').insertAsync({
      orderNumber: `QUOTE-${m}`, customerId: (await buyerAsync()).id, storeId: 1, stage: 'Paid', total: 50,
    });
    const stored = await storeQuoteOnOrderAsync({
      orderId: order.id, shippingMethodId: method.id, quote,
    });
    assert.equal(stored.ok, true, JSON.stringify(stored));
    const row = await orderQuoteAsync(order.id);
    assert.equal(row.fee, 5);
    assert.equal(row.feeTableVersion, table.version);
    assert.equal(row.components.length, 1);

    // where it cannot be linked, the order is listed in the logistics exceptions view
    const before = (await configurationExceptionsAsync({})).length;
    const failed = await storeQuoteOnOrderAsync({
      orderId: 0, shippingMethodId: method.id, quote: null,
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.linked, false);
    assert.equal(failed.listedIn, 'the logistics exceptions view');
    assert.equal((await configurationExceptionsAsync({})).length, before + 1);
  });

  test('AC-LOG-002-03-01', async () => {
    const m = mark();
    const method = await methodAsync(`Versioned ${m}`);
    await saveServiceAreaAsync({
      county: `Version district ${m}`, allowedShippingMethodIds: [method.id], customer: await adminAsync(),
    });
    const first = await saveFeeTableAsync({
      shippingMethodId: method.id,
      effectiveFromUtc: '2026-01-01T00:00:00.000Z',
      components: [{ type: 'base', amount: 4 }],
      customer: await adminAsync(),
    });
    const future = await saveFeeTableAsync({
      shippingMethodId: method.id,
      effectiveFromUtc: '2027-01-01T00:00:00.000Z',
      components: [{ type: 'base', amount: 9 }],
      customer: await adminAsync(),
    });
    assert.equal(future.version, first.version + 1, 'a new effective date is a new version');

    const beforeTheDate = await quoteFeeAsync({
      shippingMethodId: method.id,
      address: { county: `Version district ${m}` },
      at: '2026-06-01T00:00:00.000Z',
    });
    assert.equal(beforeTheDate.fee, 4, 'the previous version applies');
    assert.equal(beforeTheDate.feeTableVersion, first.version);
    const afterTheDate = await quoteFeeAsync({
      shippingMethodId: method.id,
      address: { county: `Version district ${m}` },
      at: '2027-02-01T00:00:00.000Z',
    });
    assert.equal(afterTheDate.fee, 9);
    assert.equal(afterTheDate.feeTableVersion, future.version);

    const order = await repository('Order').insertAsync({
      orderNumber: `VER-${m}`, customerId: (await buyerAsync()).id, storeId: 1, stage: 'Paid', total: 10,
    });
    await storeQuoteOnOrderAsync({
      orderId: order.id, shippingMethodId: method.id, quote: beforeTheDate,
    });
    assert.equal((await orderQuoteAsync(order.id)).feeTableVersion, first.version,
      'and the order records the version it used');
    const trail = await auditTrailAsync({ entity: 'DeliveryFeeTable', entityId: future.table.id });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-002'), 'the change is audited');
    assert.equal(
      Number((await tableInForceAsync({ shippingMethodId: method.id, at: '2026-06-01T00:00:00.000Z' })).version),
      first.version,
    );
  });

  test('AC-LOG-002-03-02', async () => {
    const m = mark();
    const method = await methodAsync(`Outlet fees ${m}`);
    const cheap = await saveOutletAsync({
      name: `Cheap outlet ${m}`, county: `Outlet fee district ${m}`, pickupFee: 0.5, customer: await adminAsync(),
    });
    const dear = await saveOutletAsync({
      name: `Dear outlet ${m}`, county: `Outlet fee district ${m}`, pickupFee: 4, customer: await adminAsync(),
    });
    await saveServiceAreaAsync({
      county: `Outlet fee district ${m}`,
      allowedShippingMethodIds: [method.id],
      servingStorePickupPointIds: [cheap.outlet.id, dear.outlet.id],
      customer: await adminAsync(),
    });
    await saveFeeTableAsync({
      shippingMethodId: method.id,
      components: [
        { type: 'pickup', amount: 1, storePickupPointId: cheap.outlet.id },
        { type: 'pickup', amount: 2, storePickupPointId: dear.outlet.id },
      ],
      customer: await adminAsync(),
    });
    const atCheap = await quoteFeeAsync({
      shippingMethodId: method.id,
      address: { county: `Outlet fee district ${m}` },
      option: 'pickup',
      pickupPointId: cheap.outlet.id,
    });
    const atDear = await quoteFeeAsync({
      shippingMethodId: method.id,
      address: { county: `Outlet fee district ${m}` },
      option: 'pickup',
      pickupPointId: dear.outlet.id,
    });
    assert.equal(atCheap.fee, 1.5, 'the level component for that outlet 1 + its own fee 0.5');
    assert.equal(atDear.fee, 6, 'and for the other outlet 2 + 4');
  });

  test('AC-LOG-002-03-03', async () => {
    const m = mark();
    const method = await methodAsync(`Tariff ${m}`);
    await saveServiceAreaAsync({
      county: `Tariff district ${m}`, allowedShippingMethodIds: [method.id], customer: await adminAsync(),
    });
    const first = await applyTariffRowsAsync({
      rows: [{
        externalKey: `TARIFF-${m}`,
        effectiveFromUtc: '2026-02-01T00:00:00.000Z',
        shippingMethodId: method.id,
        components: [{ type: 'base', amount: 6 }],
      }],
      customer: await adminAsync(),
    });
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.written.length, 1);
    assert.equal(first.written[0].replaced, false);

    // the same key and date again, while no order has used it: the row is replaced
    const again = await applyTariffRowsAsync({
      rows: [{
        externalKey: `TARIFF-${m}`,
        effectiveFromUtc: '2026-02-01T00:00:00.000Z',
        shippingMethodId: method.id,
        components: [{ type: 'base', amount: 8 }],
      }],
      customer: await adminAsync(),
    });
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.equal(again.written[0].replaced, true);
    const quote = await quoteFeeAsync({
      shippingMethodId: method.id,
      address: { county: `Tariff district ${m}` },
      at: '2026-06-01T00:00:00.000Z',
    });
    assert.equal(quote.fee, 8);

    // once an order has used that version it is refused and listed
    const order = await repository('Order').insertAsync({
      orderNumber: `TAR-${m}`, customerId: (await buyerAsync()).id, storeId: 1, stage: 'Paid', total: 10,
    });
    await storeQuoteOnOrderAsync({ orderId: order.id, shippingMethodId: method.id, quote });
    const refused = await applyTariffRowsAsync({
      rows: [{
        externalKey: `TARIFF-${m}`,
        effectiveFromUtc: '2026-02-01T00:00:00.000Z',
        shippingMethodId: method.id,
        components: [{ type: 'base', amount: 11 }],
      }],
      customer: await adminAsync(),
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.refused.length, 1);
    assert.match(refused.refused[0].reason, /an order has used this version/);
    assert.equal(refused.listedIn, 'the configuration exceptions list');
    const still = await quoteFeeAsync({
      shippingMethodId: method.id,
      address: { county: `Tariff district ${m}` },
      at: '2026-06-01T00:00:00.000Z',
    });
    assert.equal(still.fee, 8, 'the stored version is kept');
  });

  test('AC-LOG-002-04-01', async () => {
    const m = mark();
    const method = await methodAsync(`Partner ${m}`);
    const partner = await repository('Vendor').insertAsync({
      name: `Delivery partner ${m}`, email: `partner-${m}@example.com`, active: true,
    });
    const rule = await savePartnerShareRuleAsync({
      partnerId: partner.id,
      shippingMethodId: method.id,
      basis: 'percent',
      value: 60,
      effectiveFromUtc: '2026-01-01T00:00:00.000Z',
      customer: await adminAsync(),
    });
    assert.equal(rule.ok, true, JSON.stringify(rule));
    const shipment = await repository('Shipment').insertAsync({
      orderId: 1, trackingNumber: `SHR-${m}`, storeId: 1,
    });
    const recorded = await recordPartnerShareAsync({
      shipmentId: shipment.id,
      partnerId: partner.id,
      shippingMethodId: method.id,
      deliveryFee: 10,
      at: '2026-06-01T00:00:00.000Z',
    });
    assert.equal(recorded.recorded, true, JSON.stringify(recorded));
    assert.equal(recorded.share.partnerAmount, 6);
    assert.equal(recorded.share.clientAmount, 4);
    assert.equal(recorded.sumsToFee, true, 'the partner share and the client share are the fee');
    assert.equal(recorded.ruleVersion, rule.rule.version, 'the version in force at assignment');
    assert.equal(recorded.rule, 'BR-LOG-013');
    assert.equal((await shipmentSharesAsync(shipment.id)).length, 1);
  });

  test('AC-LOG-002-04-02', async () => {
    const m = mark();
    const method = await methodAsync(`No rule ${m}`);
    const partner = await repository('Vendor').insertAsync({
      name: `Unruled partner ${m}`, email: `unruled-${m}@example.com`, active: true,
    });
    const shipment = await repository('Shipment').insertAsync({
      orderId: 1, trackingNumber: `NOSHR-${m}`, storeId: 1,
    });
    const before = (await configurationExceptionsAsync({})).length;
    const answer = await recordPartnerShareAsync({
      shipmentId: shipment.id, partnerId: partner.id, shippingMethodId: method.id, deliveryFee: 10,
    });
    assert.equal(answer.recorded, false);
    assert.match(answer.reason, /no revenue-share rule/);
    assert.equal(answer.listedIn, 'the configuration exceptions list');
    assert.equal((await shipmentSharesAsync(shipment.id)).length, 0, 'no share is recorded');
    assert.equal((await configurationExceptionsAsync({})).length, before + 1);
  });
});

/* ================================================================= PRD-LOG-001 === */

describe('PRD-LOG-001 shipping methods and rates', () => {
  const setUpAsync = async (m, { methods = 3 } = {}) => {
    const created = [];
    for (let i = 0; i < methods; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      created.push(await methodAsync(`Step ${i + 1} ${m}`, i + 1));
    }
    const area = await saveServiceAreaAsync({
      county: `Step district ${m}`,
      allowedShippingMethodIds: created.map((x) => x.id),
      customer: await adminAsync(),
    });
    for (const method of created) {
      // eslint-disable-next-line no-await-in-loop
      await saveFeeTableAsync({
        shippingMethodId: method.id,
        components: [{ type: 'base', amount: 2 }, { type: 'weight band', from: 0, to: 50, rate: 0.25 }],
        customer: await adminAsync(),
      });
      // eslint-disable-next-line no-await-in-loop
      await saveServiceLevelAsync({
        shippingMethodId: method.id, cutOffTime: '17:00', handlingTimeDays: 0, customer: await adminAsync(),
      });
      // eslint-disable-next-line no-await-in-loop
      await saveDeliveryStandardAsync({
        shippingMethodId: method.id,
        serviceAreaId: area.area.id,
        transitMin: 1,
        transitMax: 2,
        customer: await adminAsync(),
      });
    }
    return { methods: created, area };
  };

  test('AC-LOG-001-01-01', async () => {
    const m = mark();
    const { methods } = await setUpAsync(m);
    const step = await shippingOptionsAsync({
      address: { county: `Step district ${m}` }, weightKg: 4, subtotal: 100,
    });
    assert.equal(step.ok, true, JSON.stringify(step).slice(0, 300));
    const listed = step.options.filter((o) => methods.some((x) => Number(x.id) === Number(o.shippingMethodId)));
    assert.equal(listed.length, 3, 'all three are listed');
    for (const option of listed) {
      assert.ok(option.name, 'with a name');
      assert.ok(option.description, 'a description');
      assert.equal(typeof option.fee, 'number', 'a price');
      assert.ok(option.earliest && option.latest, 'and an expected delivery range');
    }
    assert.deepEqual(
      listed.map((o) => o.displayOrder),
      [...listed.map((o) => o.displayOrder)].sort((a, b) => a - b),
      'in the configured display order',
    );
  });

  test('AC-LOG-001-01-02', async () => {
    const m = mark();
    const allowed = await methodAsync(`Country allowed ${m}`, 1);
    const blocked = await methodAsync(`Country blocked ${m}`, 2);
    const country = await repository('Country').insertAsync({ name: `Country ${m}`, twoLetterIsoCode: 'ZZ' });
    await saveServiceAreaAsync({
      county: `Country district ${m}`,
      countryId: country.id,
      allowedShippingMethodIds: [allowed.id, blocked.id],
      customer: await adminAsync(),
    });
    for (const method of [allowed, blocked]) {
      // eslint-disable-next-line no-await-in-loop
      await saveFeeTableAsync({
        shippingMethodId: method.id, components: [{ type: 'base', amount: 3 }], customer: await adminAsync(),
      });
    }
    // the blocked method is mapped to another country only
    const other = await repository('Country').insertAsync({ name: `Other ${m}`, twoLetterIsoCode: 'ZY' });
    await repository('ShippingMethodCountryMapping').insertAsync({
      shippingMethodId: blocked.id, countryId: other.id,
    });
    const step = await shippingOptionsAsync({
      address: { county: `Country district ${m}`, countryId: country.id }, weightKg: 1, subtotal: 10,
    });
    const ids = step.options.map((o) => Number(o.shippingMethodId));
    assert.ok(ids.includes(Number(allowed.id)), 'the method allowed for the country is listed');
    assert.equal(ids.includes(Number(blocked.id)), false, 'and the one that is not is not');
    const why = step.refused.find((o) => Number(o.id) === Number(blocked.id));
    assert.ok(why.reasons.some((r) => /not allowed for the destination country/.test(r)));
  });

  test('AC-LOG-001-01-03', async () => {
    const m = mark();
    const { methods } = await setUpAsync(m, { methods: 1 });
    const step = await shippingOptionsAsync({
      address: { county: `Step district ${m}` },
      weightKg: 2,
      subtotal: 40,
      placedAt: '2026-03-02T09:00:00.000Z',
    });
    const option = step.options.find((o) => Number(o.shippingMethodId) === Number(methods[0].id));
    assert.ok(option.earliest, 'the range is shown next to the price');
    assert.equal(option.rangeMessageKey, 'Log.EdtRange');
    assert.match(option.rangeMessage, /^Expected delivery: /);

    const order = await repository('Order').insertAsync({
      orderNumber: `STEP-${m}`, customerId: (await buyerAsync()).id, storeId: 1, stage: 'Paid', total: 40,
    });
    const stored = await storeChosenOptionAsync({
      orderId: order.id, shippingMethodId: option.shippingMethodId, option,
    });
    assert.equal(stored.ok, true, JSON.stringify(stored));
    assert.deepEqual(stored.storedWithOrder, ['service level', 'price', 'promised range']);
    const quote = await orderQuoteAsync(order.id);
    assert.equal(Number(quote.shippingMethodId), Number(option.shippingMethodId));
    assert.equal(quote.fee, option.fee);
    assert.equal(quote.promisedEarliest, option.earliest);
    assert.equal(quote.promisedLatest, option.latest);
  });

  test('AC-LOG-001-02-01', async () => {
    const m = mark();
    const { methods } = await setUpAsync(m, { methods: 1 });
    const light = await shippingOptionsAsync({
      address: { county: `Step district ${m}` }, weightKg: 2, subtotal: 20,
    });
    const heavy = await shippingOptionsAsync({
      address: { county: `Step district ${m}` }, weightKg: 20, subtotal: 200,
    });
    const before = light.options.find((o) => Number(o.shippingMethodId) === Number(methods[0].id));
    const after = heavy.options.find((o) => Number(o.shippingMethodId) === Number(methods[0].id));
    assert.equal(before.fee, 2.5, 'base 2 + 0.25 per kg x 2 kg');
    assert.equal(after.fee, 7, 'and the charge is recalculated for the heavier cart');
    assert.notEqual(before.fee, after.fee);
  });

  test('AC-LOG-001-02-02', async () => {
    const m = mark();
    const { methods } = await setUpAsync(m, { methods: 1 });
    const rate = await activeRateMethodsAsync(1);
    assert.equal(rate.feeEngineActive, true, 'the LOG fee engine is the active rate method');
    const step = await shippingOptionsAsync({
      address: { county: `Step district ${m}` }, weightKg: 6, subtotal: 60,
    });
    const option = step.options.find((o) => Number(o.shippingMethodId) === Number(methods[0].id));
    assert.equal(option.fromFeeEngine, true);
    assert.ok(option.components.length >= 2, 'the charge is made of fee-rule components');
    assert.equal(option.fee, 3.5, 'base 2 + 0.25 per kg x 6 kg, not a fixed amount');
    assert.ok(option.feeTableVersion >= 1, 'and it names the fee-table version it used');
    assert.equal(step.rateMethod.setting,
      'shippingsettings.activeshippingratecomputationmethodsystemnames');
    assert.equal(FEE_ENGINE_SYSTEM_NAME, 'Shipping.LogFeeEngine');
  });

  test('AC-LOG-001-03-01', async () => {
    const m = mark();
    const { methods } = await setUpAsync(m, { methods: 2 });
    const step = await withSettingsAsync({
      'shippingsettings.freeshippingoverxenabled': true,
      'shippingsettings.freeshippingoverxvalue': 100,
    }, () => shippingOptionsAsync({
      address: { county: `Step district ${m}` }, weightKg: 8, subtotal: 150,
    }));
    const listed = step.options.filter((o) => methods.some((x) => Number(x.id) === Number(o.shippingMethodId)));
    assert.equal(listed.length, 2);
    for (const option of listed) {
      assert.equal(option.fee, 0, 'the charge is zero for every method');
      assert.equal(option.freeDelivery, true);
      assert.ok(option.feeBeforeFreeDelivery > 0, 'and the fee it would have been is kept');
    }
    assert.equal(step.freeDelivery.over, 100);
    assert.equal(step.freeDelivery.setting, 'shippingsettings.freeshippingoverxvalue');
    assert.match(step.freeDelivery.text, /Free delivery/);

    // under the threshold the charge is back
    const under = await withSettingsAsync({
      'shippingsettings.freeshippingoverxenabled': true,
      'shippingsettings.freeshippingoverxvalue': 100,
    }, () => shippingOptionsAsync({
      address: { county: `Step district ${m}` }, weightKg: 8, subtotal: 40,
    }));
    assert.ok(under.options[0].fee > 0);
    assert.equal(under.freeDelivery, null);
  });

  test('AC-LOG-001-01-04', async () => {
    const m = mark();
    // an address no area covers: no method, and an outlet offered instead where one serves it
    const outlet = await saveOutletAsync({
      name: `Only outlet ${m}`, county: `Pickup only district ${m}`, pickupFee: 0, customer: await adminAsync(),
    });
    await saveServiceAreaAsync({
      county: `Pickup only district ${m}`,
      allowedShippingMethodIds: [],
      servingStorePickupPointIds: [outlet.outlet.id],
      customer: await adminAsync(),
    });
    const nothingAtAll = await shippingOptionsAsync({
      address: { county: `Nowhere at all ${m}` }, weightKg: 1, subtotal: 10,
    });
    assert.equal(nothingAtAll.ok, false);
    assert.equal(nothingAtAll.stopped, true);
    assert.equal(nothingAtAll.message.key, 'Log.NoDeliveryAvailable');
    assert.equal(nothingAtAll.message.text,
      'Delivery is not available to this address. Please choose another address or a pickup point.');

    // where an outlet serves the address, collection is offered instead of stopping
    const withOutlet = await shippingOptionsAsync({
      address: { county: `Pickup only district ${m}` }, weightKg: 1, subtotal: 10,
    });
    assert.equal(withOutlet.stopped, false);
    assert.ok(withOutlet.outlets.some((o) => Number(o.pickupPointId) === Number(outlet.outlet.id)));
    assert.equal(withOutlet.offersPickupInstead, withOutlet.options.length === 0);
  });
});
