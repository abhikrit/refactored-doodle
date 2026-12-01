// Batch F of PRD-LOG: PRD-LOG-015 address validation and geocoding (5 ACs), PRD-LOG-020 the S10
// identifiers (4) and PRD-LOG-007 shipping labels and barcodes (7). One test per AC.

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
import { providers, registerProvider } from '../../packages/server/src/core/providers.js';
import {
  validateAddressAsync, saveCoordinatesAsync, coordinatesAsync, copyCoordinatesToOrderAsync,
  geocodingJobsAsync, saveS10SeriesAsync, nextS10Async, saveReferenceAsync, referencesAsync,
  findByReferenceAsync, isValidS10, s10CheckDigit,
} from '../../packages/server/src/plugins/product-log/services/addresses.js';
import {
  labelAsync, sellerLabelsAsync, returnLabelAsync, symbologyAsync,
} from '../../packages/server/src/plugins/product-log/services/labels.js';
import { createShipmentForItemsAsync } from '../../packages/server/src/plugins/product-log/services/shipments.js';
import { saveOutletExtensionAsync } from '../../packages/server/src/plugins/product-log/services/outlets.js';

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

/** A shipment of its own, for a label. */
async function shipmentAsync(m, { international = false, vendorId = null, tracking = null } = {}) {
  const buyer = await buyerAsync();
  const address = await repository('Address').insertAsync({
    customerId: buyer.id, address1: `${m} Label Road`, city: 'Lilongwe', county: 'Central',
  });
  const order = await repository('Order').insertAsync({
    orderNumber: `LBL-${m}`,
    customerId: buyer.id,
    customerName: 'Amina Otieno',
    customerEmail: buyer.email,
    vendorId,
    storeId: 1,
    stage: 'Paid',
    total: 20,
    shippingAddressId: address.id,
    shippingAddress: { address1: `${m} Label Road`, city: 'Lilongwe', county: 'Central' },
  });
  const product = (await repository('Product').getAllAsync((p) => p.published === true))[0];
  const item = await repository('OrderItem').insertAsync({
    orderId: order.id,
    productId: product.id,
    productName: product.name,
    sku: product.sku ?? `SKU-${product.id}`,
    quantity: 1,
    unitPrice: 20,
    subtotal: 20,
  });
  const created = await createShipmentForItemsAsync({
    orderId: order.id,
    items: [{ orderItemId: item.id, quantity: 1 }],
    trackingNumber: tracking,
    carrier: 'DHL',
    totalWeight: 2.5,
    customer: await logisticsAsync(),
  });
  assert.equal(created.ok, true, JSON.stringify(created).slice(0, 200));
  if (international) {
    await repository('Shipment').updateAsync({ ...created.shipment, international: true });
  }
  return {
    order, item, address, shipment: await repository('Shipment').getByIdAsync(created.shipment.id),
  };
}

/* ================================================================= PRD-LOG-015 === */

describe('PRD-LOG-015 address validation and geocoding', () => {
  test('AC-LOG-015-01-01', async () => {
    const m = mark();
    const address = await repository('Address').insertAsync({
      address1: `${m} Unchecked Road`, city: 'Lilongwe',
    });
    registerProvider('IC-LOG-03', {
      area: 'LOG',
      feature: 'PRD-LOG-015',
      name: `validation provider ${m}`,
      systemName: `Address.Test-${m}`,
      fn: async ({ operation, address: asked }) => {
        if (operation !== 'Validate') return { ok: false };
        return {
          result: 'suggested correction',
          suggestion: { ...asked, address1: `${m} Checked Road` },
          latitude: -13.97,
          longitude: 33.77,
          digitalPostcode: `DP-${m}`,
        };
      },
    });
    const answer = await withSettingsAsync({
      'log.addressvalidationprovider': `Address.Test-${m}`,
    }, () => validateAddressAsync({
      addressId: address.id, address: { address1: `${m} Unchecked Road`, city: 'Lilongwe' },
    }));
    assert.equal(answer.validated, true, JSON.stringify(answer).slice(0, 200));
    assert.equal(answer.result, 'suggested correction', 'the provider answer is shown');
    assert.equal(answer.suggestion.address1, `${m} Checked Road`);
    assert.equal(answer.mayAcceptSuggestion, true, 'the shopper may take the suggestion');
    assert.equal(answer.mayKeepTheEntry, true, 'or keep what they typed');
    const geo = await coordinatesAsync(address.id);
    assert.equal(geo.source, 'provider', 'and the coordinates are kept with their source');
    assert.equal(geo.digitalPostcode, `DP-${m}`);
  });

  test('AC-LOG-015-01-02', async () => {
    const m = mark();
    const address = await repository('Address').insertAsync({
      address1: `${m} No Provider Road`, city: 'Lilongwe',
    });
    // a provider that fails: the address is still saved, and flagged for operations
    registerProvider('IC-LOG-03', {
      area: 'LOG',
      feature: 'PRD-LOG-015',
      name: `failing provider ${m}`,
      systemName: `Address.Failing-${m}`,
      fn: async () => { throw new Error('the service did not answer'); },
    });
    const answer = await withSettingsAsync({
      'log.addressvalidationprovider': `Address.Failing-${m}`,
    }, () => validateAddressAsync({
      addressId: address.id, address: { address1: `${m} No Provider Road` },
    }));
    assert.equal(answer.ok, true);
    assert.equal(answer.validated, false);
    assert.equal(answer.result, 'not validated');
    assert.equal(answer.blocksTheOrder, false, 'the order is not blocked');
    assert.equal(answer.flaggedForOperations, true);
    const geo = await coordinatesAsync(address.id);
    assert.equal(geo.validationResult, 'not validated', 'and the flag is on the address');
  });

  test('AC-LOG-015-02-01', async () => {
    const m = mark();
    const address = await repository('Address').insertAsync({
      address1: `${m} Pin Road`, city: 'Lilongwe',
    });
    const before = { ...await repository('Address').getByIdAsync(address.id) };
    const saved = await saveCoordinatesAsync({
      addressId: address.id, latitude: -13.95, longitude: 33.75, source: 'pin',
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.keptBy, 'AddressId');
    assert.equal(saved.rule, 'BR-LOG-140');
    assert.equal(saved.geo.source, 'pin');
    const after = await repository('Address').getByIdAsync(address.id);
    assert.equal(after.latitude, before.latitude,
      'the native address is unchanged: it has no coordinates');
    const refused = await saveCoordinatesAsync({
      addressId: address.id, latitude: 1, longitude: 1, source: 'guesswork',
    });
    assert.equal(refused.ok, false, 'the source is one of the three the chapter names');
  });

  test('AC-LOG-015-02-02', async () => {
    const m = mark();
    const { order, address } = await shipmentAsync(m);
    await saveCoordinatesAsync({
      addressId: address.id, latitude: -13.93, longitude: 33.73, source: 'provider',
    });
    const copied = await copyCoordinatesToOrderAsync({ orderId: order.id, addressId: address.id });
    assert.equal(copied.copied, true, JSON.stringify(copied));
    assert.equal(copied.jobEnqueued, false);
    const fresh = await repository('Order').getByIdAsync(order.id);
    assert.equal(fresh.shippingAddress.latitude, -13.93,
      'the coordinates are on the order address copy');

    // with no coordinates a geocoding job is enqueued for the order
    const other = await shipmentAsync(mark());
    const enqueued = await copyCoordinatesToOrderAsync({
      orderId: other.order.id, addressId: other.address.id,
    });
    assert.equal(enqueued.copied, false);
    assert.equal(enqueued.jobEnqueued, true);
    assert.ok((await geocodingJobsAsync({ status: 'Queued' }))
      .some((j) => Number(j.orderId) === Number(other.order.id)));
  });

  test('AC-LOG-015-03-01', async () => {
    const m = mark();
    const { shipment, address } = await shipmentAsync(m, { tracking: `DP-TRK-${m}` });
    registerProvider('IC-LOG-03', {
      area: 'LOG',
      feature: 'PRD-LOG-015',
      name: `digital postcode adapter ${m}`,
      systemName: `Address.DigitalPostcode-${m}`,
      fn: async () => ({
        result: 'valid', latitude: -13.9, longitude: 33.7, digitalPostcode: `ALIAS-${m}`,
      }),
    });
    const answer = await withSettingsAsync({
      'log.addressvalidationprovider': `Address.DigitalPostcode-${m}`,
    }, () => validateAddressAsync({ addressId: address.id, address: {} }));
    assert.equal(answer.digitalPostcode, `ALIAS-${m}`, 'the digital postcode is resolved');
    const geo = await coordinatesAsync(address.id);
    assert.equal(geo.digitalPostcode, `ALIAS-${m}`, 'and stored');
    // and printed on the label
    await repository('Order').updateAsync({
      ...await repository('Order').getByIdAsync(Number(shipment.orderId)),
      shippingAddress: {
        address1: `${m} Label Road`, city: 'Lilongwe', digitalPostcode: `ALIAS-${m}`,
      },
    });
    const label = await labelAsync({ shipmentId: shipment.id, customer: await logisticsAsync() });
    assert.equal(label.ok, true, JSON.stringify(label).slice(0, 200));
    assert.equal(label.label.digitalPostcode, `ALIAS-${m}`);
  });
});

/* ================================================================= PRD-LOG-020 === */

describe('PRD-LOG-020 the S10 identifiers', () => {
  test('AC-LOG-020-01-01', async () => {
    const m = mark();
    const denied = await saveS10SeriesAsync({
      serviceIndicator: 'RR', countryCode: 'MW', rangeFrom: 1, rangeTo: 10, customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    const series = await saveS10SeriesAsync({
      serviceIndicator: 'RA',
      countryCode: 'MW',
      rangeFrom: 10000001,
      rangeTo: 10000003,
      customer: await adminAsync(),
    });
    assert.equal(series.ok, true, JSON.stringify(series));
    // BR-LOG-050: a range serials are taken from in order has to be able to give one
    const backwards = await saveS10SeriesAsync({
      serviceIndicator: 'RB',
      countryCode: 'MW',
      rangeFrom: 10000009,
      rangeTo: 10000001,
      customer: await adminAsync(),
    });
    assert.equal(backwards.ok, false, 'a range that ends before it starts is refused');
    assert.equal(backwards.nothingChanged, true);
    assert.equal(backwards.rule, 'BR-LOG-050');
    const { shipment } = await shipmentAsync(m, { international: true });
    const issued = await nextS10Async({
      seriesId: series.series.id, shipmentId: shipment.id, actor: 'warehouse',
    });
    assert.equal(issued.ok, true, JSON.stringify(issued).slice(0, 200));
    assert.equal(issued.serial, 10000001, 'the next unused serial in the range');
    assert.equal(issued.lockKey, `log-s10-${series.series.id}`);
    assert.equal(issued.neverReused, true);
    const checked = isValidS10(issued.value);
    assert.equal(checked.valid, true, `${issued.value} is a valid S10 identifier`);
    assert.equal(checked.serviceIndicator, 'RA');
    assert.equal(checked.countryCode, 'MW');
    assert.equal(issued.checkDigit, s10CheckDigit(10000001));
    assert.ok((await referencesAsync(shipment.id)).some((r) => r.type === 'S10' && r.value === issued.value),
      'and it is stored as the shipment reference');

    // the next request takes the next serial, never the same one
    const second = await nextS10Async({ seriesId: series.series.id });
    assert.equal(second.serial, 10000002);
    const trail = await auditTrailAsync({ entity: 'ShipmentReference' });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-010'));
  });

  test('AC-LOG-020-01-02', async () => {
    const m = mark();
    const series = await saveS10SeriesAsync({
      serviceIndicator: 'RB',
      countryCode: 'MW',
      rangeFrom: 20000001,
      rangeTo: 20000001,
      customer: await adminAsync(),
    });
    const first = await nextS10Async({ seriesId: series.series.id });
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 200));
    const exhausted = await nextS10Async({ seriesId: series.series.id });
    assert.equal(exhausted.ok, false);
    assert.equal(exhausted.exhausted, true);
    assert.match(exhausted.message, /configure a new range/);
    assert.equal(exhausted.operationsAlerted, true);
    assert.equal(exhausted.eventCode, 'Log.StaffAlert');
    const trail = await auditTrailAsync({ entity: 'S10Series', entityId: series.series.id });
    assert.ok(trail.some((e) => e.event === 'AUD-LOG-010' && e.outcome === 'rejected'));
    assert.ok(m);
  });

  test('AC-LOG-020-02-01', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m, { international: true });
    const filters = providers('BR-LOG-160 action filter').filter((f) => f.kind === 'action-filter');
    const ask = async (trackingNumber) => {
      const answers = [];
      for (const filter of filters) {
        // eslint-disable-next-line no-await-in-loop
        answers.push(await filter.fn({
          action: 'SetTrackingNumber', trackingNumber, shipmentId: shipment.id,
        }));
      }
      return answers.find((a) => a.allowed === false) ?? { allowed: true };
    };
    const refused = await ask('NOT-AN-S10');
    assert.equal(refused.allowed, false);
    assert.equal(refused.messageKey, 'Log.S10Invalid');
    assert.equal(refused.message, 'The tracking number is not a valid S10 identifier.');
    assert.equal(refused.rule, 'BR-LOG-160');

    // a well-formed number with the wrong check digit is refused too
    const wrongCheck = `RA12345678${0}MW`;
    const badDigit = await ask(wrongCheck.replace(/(\d{8})(\d)/, (all, serial) => `${serial}${(s10CheckDigit(serial) + 1) % 10}`));
    assert.equal(badDigit.allowed, false, 'the check digit is validated');

    const serial = 30000001;
    const good = `RA${String(serial).padStart(8, '0')}${s10CheckDigit(serial)}MW`;
    const allowed = await ask(good);
    assert.equal(allowed.allowed, true, `${good} is accepted`);
  });

  test('AC-LOG-020-03-01', async () => {
    const m = mark();
    const { shipment, item } = await shipmentAsync(m, { international: true });
    const series = await saveS10SeriesAsync({
      serviceIndicator: 'RC',
      countryCode: 'MW',
      rangeFrom: 40000001,
      rangeTo: 40000009,
      customer: await adminAsync(),
    });
    const issued = await nextS10Async({ seriesId: series.series.id, shipmentId: shipment.id });
    const partner = await saveReferenceAsync({
      shipmentId: shipment.id, type: 'partner', value: `PARTNER-${m}`,
    });
    assert.equal(partner.ok, true, JSON.stringify(partner));
    // a reference is unique per type
    const other = await shipmentAsync(mark(), { international: true });
    const clash = await saveReferenceAsync({
      shipmentId: other.shipment.id, type: 'partner', value: `PARTNER-${m}`,
    });
    assert.equal(clash.ok, false);
    assert.equal(clash.unique, 'per type');

    for (const value of [issued.value, `PARTNER-${m}`]) {
      // eslint-disable-next-line no-await-in-loop
      const found = await findByReferenceAsync({ value });
      assert.equal(found.ok, true, `${value} finds the shipment`);
      assert.equal(Number(found.shipment.id), Number(shipment.id));
      assert.equal(found.items.length, 1, 'with its items');
      assert.equal(Number(found.items[0].orderItemId), Number(item.id), 'and their order lines');
    }
    const nothing = await findByReferenceAsync({ value: `UNKNOWN-${m}` });
    assert.equal(nothing.ok, false);
  });
});

/* ================================================================= PRD-LOG-007 === */

describe('PRD-LOG-007 shipping labels and barcodes', () => {
  test('AC-LOG-007-01-01', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m, { tracking: `TRK-${m}` });
    const denied = await labelAsync({ shipmentId: shipment.id, customer: await buyerAsync() });
    assert.equal(denied.denied, true);
    const label = await withSettingsAsync({
      'log.labelsymbology': 'Code128',
    }, async () => labelAsync({ shipmentId: shipment.id, customer: await logisticsAsync() }));
    assert.equal(label.ok, true, JSON.stringify(label).slice(0, 300));
    assert.ok(label.label.sender, 'the sender');
    assert.ok(label.label.recipient, 'the recipient');
    assert.equal(label.label.weightKg, 2.5, 'the weight');
    assert.equal(label.label.shipmentIdentifier, `SH-${shipment.id}`, 'the shipment identifier');
    assert.equal(label.label.barcode.value, `TRK-${m}`, 'and the tracking number as the barcode');
    assert.equal(label.label.barcode.symbology, 'Code128', 'in the configured symbology');
    assert.equal(label.from, 'the client template');
  });

  test('AC-LOG-007-01-02', async () => {
    const m = mark();
    const series = await saveS10SeriesAsync({
      serviceIndicator: 'RD',
      countryCode: 'MW',
      rangeFrom: 50000001,
      rangeTo: 50000009,
      customer: await adminAsync(),
    });
    assert.equal(series.ok, true);
    const { shipment } = await shipmentAsync(m, { international: true });
    assert.equal(shipment.trackingNumber ?? null, null, 'the parcel has no number yet');
    const label = await labelAsync({ shipmentId: shipment.id, customer: await logisticsAsync() });
    assert.equal(label.ok, true, JSON.stringify(label).slice(0, 300));
    assert.ok(label.s10, 'an S10 identifier was assigned first');
    assert.equal(label.label.barcode.value, label.s10, 'and printed as the barcode');
    assert.equal(isValidS10(label.s10).valid, true);
    assert.equal(label.rule, 'BR-LOG-050');
  });

  test('AC-LOG-007-01-03', async () => {
    const m = mark();
    const { shipment, order } = await shipmentAsync(m, { tracking: `DPC-${m}` });
    await repository('Order').updateAsync({
      ...await repository('Order').getByIdAsync(order.id),
      shippingAddress: { address1: `${m} Road`, city: 'Lilongwe', digitalPostcode: `DIG-${m}` },
    });
    const label = await labelAsync({ shipmentId: shipment.id, customer: await logisticsAsync() });
    assert.equal(label.label.digitalPostcode, `DIG-${m}`, 'the digital postcode is printed');
    assert.equal(label.label.recipient.digitalPostcode, `DIG-${m}`);
  });

  test('AC-LOG-007-01-04', async () => {
    const m = mark();
    const { shipment } = await shipmentAsync(m, { tracking: `SCAN-${m}` });
    const label = await labelAsync({ shipmentId: shipment.id, customer: await logisticsAsync() });
    // what a scanner reads from the barcode is the identifier printed on the label
    assert.equal(label.scannerReturns, label.label.barcode.value);
    assert.equal(label.scannerReturns, `SCAN-${m}`);
    const found = await findByReferenceAsync({ value: label.scannerReturns });
    assert.equal(found.ok, true, 'and that identifier finds the shipment');
    assert.equal(Number(found.shipment.id), Number(shipment.id));
  });

  test('AC-LOG-007-02-01', async () => {
    const m = mark();
    const { shipment, order } = await shipmentAsync(m, { tracking: `PRN-${m}` });
    // with no printer configured a PDF is produced
    const pdf = await labelAsync({ shipmentId: shipment.id, customer: await logisticsAsync() });
    assert.equal(pdf.format, 'pdf');
    assert.equal(pdf.printer.address, null);
    assert.match(pdf.printer.note, /no network printer/);
    assert.deepEqual(pdf.printer.fallback, ['pdf', 'png']);

    // with a network printer on the outlet the label goes in the printer's own language
    const outlet = (await repository('StorePickupPoint').getAllAsync(() => true))[0];
    await saveOutletExtensionAsync({
      pickupPointId: outlet.id, networkPrinterAddress: `tcp://printer-${m}:9100`, customer: await adminAsync(),
    });
    await repository('Order').updateAsync({
      ...await repository('Order').getByIdAsync(order.id), pickupPointId: outlet.id,
    });
    const network = await withSettingsAsync({
      'log.printerlanguage': 'zpl',
    }, async () => labelAsync({ shipmentId: shipment.id, customer: await logisticsAsync() }));
    assert.equal(network.printer.address, `tcp://printer-${m}:9100`);
    assert.equal(network.format, 'zpl', 'the label is sent in the printer language');
    assert.equal(network.printer.languageStated, true);
  });

  test('AC-LOG-007-03-01', async () => {
    const m = mark();
    const vendor = await repository('Vendor').insertAsync({
      name: `Label seller ${m}`, email: `label-${m}@example.com`, active: true,
    });
    const mine = await shipmentAsync(`${m}a`, { vendorId: vendor.id, tracking: `MINE-${m}` });
    const theirs = await shipmentAsync(`${m}b`, { tracking: `THEIRS-${m}` });
    const answer = await sellerLabelsAsync({
      vendorId: vendor.id,
      orderIds: [mine.order.id, theirs.order.id],
      customer: await logisticsAsync(),
    });
    assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 200));
    assert.equal(answer.onlyOwnShipments, true);
    assert.equal(answer.nativeVendorFilter, true);
    assert.match(answer.through, /PrintPackagingSlipsToPdfAsync/);
    assert.equal(answer.labels.length, 1, 'only the seller’s own shipment');
    assert.equal(Number(answer.labels[0].shipmentId), Number(mine.shipment.id));
    assert.equal(answer.packingSlips.length, 1, 'with its packing slip');
  });

  test('AC-LOG-007-01-05', async () => {
    const m = mark();
    const denied = await returnLabelAsync({
      returnShipmentId: 1, returnReference: `RET-${m}`, customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    const noReference = await returnLabelAsync({
      returnShipmentId: 1, customer: await logisticsAsync(),
    });
    assert.equal(noReference.ok, false, 'a return label carries the return reference');
    const label = await withSettingsAsync({
      'log.labelsymbology': 'Code128',
    }, async () => returnLabelAsync({
      returnShipmentId: 77,
      returnReference: `RET-${m}`,
      sender: { name: 'Amina Otieno', city: 'Lilongwe' },
      destination: { name: 'Returns desk', city: 'Blantyre' },
      customer: await logisticsAsync(),
    }));
    assert.equal(label.ok, true, JSON.stringify(label).slice(0, 200));
    assert.equal(label.label.barcode.value, `RET-${m}`, 'the return reference is the barcode');
    assert.equal(label.label.barcode.symbology, 'Code128', 'by the same barcode rules');
    assert.equal(label.sameTemplates, true);
    assert.equal(label.requestedBy, 'PRD-RET-003');
    assert.equal(label.label.shipmentIdentifier, 'RS-77', 'and it is a return shipment, not a native one');
    const symbology = await symbologyAsync(1);
    assert.deepEqual(symbology.allowed, ['Code128', 'Code39', 'QR', 'DataMatrix']);
  });
});
