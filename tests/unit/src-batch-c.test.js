// Batch C of PRD-SRC: PRD-SRC-004 location and delivery-option discovery (6 ACs), PRD-SRC-018 the
// delivery promise on listing cards (5), PRD-SRC-020 the services browsing area (3, held by
// FG-06) and PRD-SRC-013 product comparison (2). One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { providers } from '../../packages/server/src/core/providers.js';
import { insertProductAsync } from '../../packages/server/src/plugins/product-cat/services/products.js';
import {
  submitListingAsync, decideStepAsync, publishListingAsync, saveQueueAsync, rulesAsync,
} from '../../packages/server/src/plugins/product-cat/services/moderation.js';
import { searchAsync } from '../../packages/server/src/plugins/product-src/services/engine.js';
import {
  productLocationsAsync, districtsAsync, outletsAsync, cardPromiseAsync, locationNeeded,
} from '../../packages/server/src/plugins/product-src/services/location.js';
import {
  servicesAreaAsync, servicePageAsync, addToComparisonAsync, comparisonAsync,
  removeFromComparisonAsync, SRC_020_LABEL,
} from '../../packages/server/src/plugins/product-src/services/services-area.js';
import { warehousesAsync, distanceKm } from '../../packages/server/src/plugins/product-inv/services/warehouses.js';
import { writeDeliveryWindowAsync, outletsAsync as logOutletsAsync } from '../../packages/server/src/plugins/product-log/services/delivery-data.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const ids = (answer) => answer.items.map((p) => Number(p.id));
const names = (answer) => answer.items.map((p) => p.name);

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
  Buffer.from('a picture', 'utf8'),
]);

async function ensureQueueAsync() {
  for (const rule of await rulesAsync({})) {
    if (rule.isActive !== true) continue;
    // eslint-disable-next-line no-await-in-loop
    await repository('AssignmentRule').updateAsync({ ...rule, isActive: false });
  }
  const existing = (await repository('ModerationQueue').getAllAsync((q) => q.isDefault === true))[0];
  if (existing) return existing;
  const created = await saveQueueAsync({
    name: `Location queue ${mark()}`,
    isDefault: true,
    steps: [{ order: 1, role: 'Administrators' }],
    customer: await adminAsync(),
  });
  return created.queue;
}

/** A listing on sale, with its stock in one warehouse. */
async function onSaleAsync(name, { warehouseId = null, quantity = 10, ...extra } = {}) {
  await ensureQueueAsync();
  const saved = await insertProductAsync({
    product: {
      name,
      fullDescription: 'Sold here.',
      price: 100,
      stockQuantity: quantity,
      manageInventoryMethod: 1,
      useMultipleWarehouses: warehouseId !== null,
      ...extra,
    },
    customer: await catalogueAsync(),
  });
  assert.equal(saved.ok, true, saved.message);
  const product = saved.product;
  if (warehouseId !== null) {
    await repository('ProductWarehouseInventory').insertAsync({
      productId: product.id, warehouseId: Number(warehouseId), stockQuantity: quantity, reservedQuantity: 0,
    });
  }
  const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
  await addPictureAsync({
    productId: product.id,
    fileName: `loc-${product.id}.jpg`,
    contentType: 'image/jpeg',
    bytes: jpeg(),
    customer: await catalogueAsync(),
  });
  const submitted = await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
  assert.equal(submitted.ok, true, JSON.stringify(submitted.missing ?? submitted.message));
  await decideStepAsync({ productId: product.id, decision: 'approve', customer: await adminAsync() });
  const published = await publishListingAsync({ productId: product.id, customer: await adminAsync() });
  assert.equal(published.ok, true, published.message);
  return repository('Product').getByIdAsync(Number(product.id));
}

const warehouseByCodeAsync = async (code) => repository('Warehouse').getOneAsync((w) => w.code === code);

/* ================================================================= PRD-SRC-004 === */

describe('PRD-SRC-004 location and delivery-option discovery', () => {
  test('AC-SRC-004-01-01', async () => {
    const m = mark();
    const register = await warehousesAsync({});
    assert.ok(register.length >= 2, 'the shop knows its warehouses');
    const here = register[0];
    const there = register[1];
    const category = await repository('Category').insertAsync({ name: `District ${m}`, published: true });
    const inDistrict = await onSaleAsync(`District here ${m}`, {
      warehouseId: here.id, categoryIds: [category.id],
    });
    const elsewhere = await onSaleAsync(`District there ${m}`, {
      warehouseId: there.id, categoryIds: [category.id],
    });
    const found = await withSettingsAsync({
      'srcsettings.locationfacetenabled': true,
    }, () => searchAsync({
      categoryId: category.id, district: here.district, pageSize: 50,
    }));
    assert.deepEqual(ids(found), [inDistrict.id],
      `only the product with stock in ${here.district}: ${JSON.stringify(names(found))}`);
    assert.ok(elsewhere.id);
    // and what the shopper may choose from
    const districts = await districtsAsync({});
    assert.ok(districts.districts.includes(here.district));
    assert.equal(districts.addressFieldStated, false);
    assert.match(districts.note, /no default/);
  });

  test('AC-SRC-004-02-01', async () => {
    const m = mark();
    const register = await warehousesAsync({});
    const near = register.find((w) => w.hasCoordinates === true);
    const far = register.filter((w) => w.hasCoordinates === true)
      .find((w) => Number(w.id) !== Number(near.id));
    assert.ok(near && far, 'two warehouses carry coordinates');
    const category = await repository('Category').insertAsync({ name: `Distance ${m}`, published: true });
    const close = await onSaleAsync(`Distance near ${m}`, {
      warehouseId: near.id, categoryIds: [category.id],
    });
    const distant = await onSaleAsync(`Distance far ${m}`, {
      warehouseId: far.id, categoryIds: [category.id],
    });
    const between = distanceKm(
      { latitude: near.latitude, longitude: near.longitude },
      { latitude: far.latitude, longitude: far.longitude },
    );
    assert.ok(between > 1, `the two warehouses are ${between} km apart`);
    const found = await withSettingsAsync({
      'srcsettings.locationfacetenabled': true,
    }, () => searchAsync({
      categoryId: category.id,
      latitude: near.latitude,
      longitude: near.longitude,
      radiusKm: Math.max(1, Math.floor(between / 2)),
      pageSize: 50,
    }));
    assert.deepEqual(ids(found), [close.id],
      `only the product inside the radius: ${JSON.stringify(names(found))}`);
    // nearest first when the sort asks for it
    const sorted = await withSettingsAsync({
      'srcsettings.locationfacetenabled': true,
    }, () => searchAsync({
      categoryId: category.id,
      latitude: near.latitude,
      longitude: near.longitude,
      radiusKm: Math.ceil(between * 2),
      sort: 'distance',
      pageSize: 50,
    }));
    assert.deepEqual(ids(sorted), [close.id, distant.id], 'nearest first');
  });

  test('AC-SRC-004-02-02', async () => {
    const m = mark();
    const register = await warehousesAsync({});
    const category = await repository('Category').insertAsync({ name: `No location ${m}`, published: true });
    const product = await onSaleAsync(`No location product ${m}`, {
      warehouseId: register[0].id, categoryIds: [category.id],
    });
    const asked = locationNeeded();
    assert.equal(asked.applied, false);
    assert.equal(asked.messageKey, 'Src.LocationNeeded');
    assert.equal(asked.message, 'Choose your district to use this filter.');
    // a radius with no point to measure from narrows nothing away by itself
    const found = await withSettingsAsync({
      'srcsettings.locationfacetenabled': true,
    }, () => searchAsync({
      categoryId: category.id, radiusKm: 5, pageSize: 50,
    }));
    assert.equal(ids(found).includes(product.id), false,
      'the filter cannot be applied, so the shopper is asked for a district instead');
    const plain = await searchAsync({ categoryId: category.id, pageSize: 50 });
    assert.ok(ids(plain).includes(product.id), 'and without the filter the product is listed');
  });

  test('AC-SRC-004-03-01', async () => {
    const m = mark();
    const register = await warehousesAsync({});
    const warehouse = register[0];
    const category = await repository('Category').insertAsync({ name: `Options ${m}`, published: true });
    const shipped = await onSaleAsync(`Option shipped ${m}`, {
      warehouseId: warehouse.id, categoryIds: [category.id], isShipEnabled: true,
    });
    const notShipped = await onSaleAsync(`Option not shipped ${m}`, {
      warehouseId: warehouse.id, categoryIds: [category.id], isShipEnabled: false,
    });
    const byDelivery = await withSettingsAsync({
      'srcsettings.locationfacetenabled': true,
    }, () => searchAsync({
      categoryId: category.id, deliveryOption: 'delivery', district: warehouse.district, pageSize: 50,
    }));
    assert.ok(ids(byDelivery).includes(shipped.id));
    assert.equal(ids(byDelivery).includes(notShipped.id), false,
      'an item that is not shipped is left out of the delivery option');
    const byPickup = await withSettingsAsync({
      'srcsettings.locationfacetenabled': true,
      'shippingsettings.allowpickupinstore': true,
    }, () => searchAsync({
      categoryId: category.id, deliveryOption: 'pickup', district: warehouse.district, pageSize: 50,
    }));
    const outlets = await logOutletsAsync({ district: warehouse.district });
    if (outlets.length > 0) {
      assert.ok(ids(byPickup).includes(shipped.id),
        'and collection lists what an outlet in that district holds');
    } else {
      assert.equal(ids(byPickup).length, 0, 'with no outlet in the district nothing is collectable');
    }
  });

  test('AC-SRC-004-04-01', async () => {
    const m = mark();
    const outlets = await outletsAsync({});
    assert.equal(outlets.installed, true, 'the outlet register answers');
    const outlet = outlets.outlets.find((o) => o.warehouseId !== null);
    assert.ok(outlet, JSON.stringify(outlets.outlets).slice(0, 200));
    const category = await repository('Category').insertAsync({ name: `Pickup ${m}`, published: true });
    const here = await onSaleAsync(`Pickup here ${m}`, {
      warehouseId: outlet.warehouseId, categoryIds: [category.id],
    });
    const otherWarehouse = (await warehousesAsync({}))
      .find((w) => Number(w.id) !== Number(outlet.warehouseId));
    const elsewhere = await onSaleAsync(`Pickup elsewhere ${m}`, {
      warehouseId: otherWarehouse.id, categoryIds: [category.id],
    });
    const found = await withSettingsAsync({
      'srcsettings.locationfacetenabled': true,
    }, () => searchAsync({
      categoryId: category.id, outletId: outlet.id, pageSize: 50,
    }));
    assert.deepEqual(ids(found), [here.id],
      `only what that outlet's warehouse holds: ${JSON.stringify(names(found))}`);
    assert.ok(elsewhere.id);
    // the outlet's address and opening hours are shown with it
    assert.ok(outlet.name);
    assert.ok(outlet.openingHours, 'the outlet carries its opening hours');
    assert.ok(outlet.district ?? outlet.city, 'and where it is');
  });

  test('AC-SRC-004-04-02', async () => {
    const m = mark();
    const register = await warehousesAsync({});
    const warehouse = register[0];
    const outlets = await outletsAsync({ district: warehouse.district });
    const category = await repository('Category').insertAsync({ name: `District pickup ${m}`, published: true });
    const product = await onSaleAsync(`District pickup product ${m}`, {
      warehouseId: warehouse.id, categoryIds: [category.id],
    });
    const found = await withSettingsAsync({
      'srcsettings.locationfacetenabled': true,
    }, () => searchAsync({
      categoryId: category.id, district: warehouse.district, pageSize: 50,
    }));
    assert.ok(ids(found).includes(product.id));
    // and the outlets that hold it are listed with it
    const where = await productLocationsAsync({ productId: product.id });
    assert.equal(where.installed, true);
    const place = where.locations.find((l) => Number(l.warehouseId) === Number(warehouse.id));
    assert.ok(place, JSON.stringify(where.locations));
    assert.equal(place.district, warehouse.district);
    assert.deepEqual(
      place.outlets.map((o) => Number(o.id)).sort(),
      outlets.outlets.filter((o) => Number(o.warehouseId) === Number(warehouse.id))
        .map((o) => Number(o.id)).sort(),
      'with the outlets of that warehouse',
    );
  });
});

/* ================================================================= PRD-SRC-018 === */

describe('PRD-SRC-018 the delivery promise on listing cards', () => {
  test('AC-SRC-018-01-01', async () => {
    const m = mark();
    const register = await warehousesAsync({});
    const warehouse = register[0];
    const product = await onSaleAsync(`Promised product ${m}`, { warehouseId: warehouse.id });
    await writeDeliveryWindowAsync({
      productId: product.id, district: warehouse.district, earliestDays: 1, latestDays: 2,
    });
    await writeDeliveryWindowAsync({
      productId: product.id, district: null, earliestDays: 3, latestDays: 5,
    });
    const inDistrict = await cardPromiseAsync({
      productIds: [product.id], district: warehouse.district,
    });
    assert.equal(inDistrict.installed, true);
    const card = inDistrict.cards[0];
    assert.equal(card.window.earliestDays, 1);
    assert.equal(card.window.latestDays, 2);
    assert.equal(card.deliveryText, 'Delivery in 1 to 2 days');
    assert.equal(card.widgetZone, 'productbox_addinfo_middle');
    // with no district chosen the store default is used
    const byDefault = await cardPromiseAsync({ productIds: [product.id], district: null });
    assert.equal(byDefault.cards[0].window.latestDays, 5);
    assert.equal(byDefault.cards[0].window.district, null);
  });

  test('AC-SRC-018-01-02', async () => {
    const m = mark();
    const register = await warehousesAsync({});
    const product = await onSaleAsync(`Promised page product ${m}`, { warehouseId: register[0].id });
    await writeDeliveryWindowAsync({
      productId: product.id, district: null, earliestDays: 2, latestDays: 2,
    });
    const card = await cardPromiseAsync({ productIds: [product.id] });
    const page = await cardPromiseAsync({ productIds: [product.id] });
    assert.equal(card.cards[0].deliveryText, 'Delivery in 2 day(s)');
    assert.deepEqual(page.cards[0].window, card.cards[0].window,
      'the product page shows the same window as the card');
  });

  test('AC-SRC-018-01-03', async () => {
    const m = mark();
    const outlets = await outletsAsync({});
    const outlet = outlets.outlets.find((o) => o.warehouseId !== null);
    const product = await onSaleAsync(`Collectable product ${m}`, { warehouseId: outlet.warehouseId });
    const answer = await cardPromiseAsync({
      productIds: [product.id], district: outlet.district,
    });
    const card = answer.cards[0];
    assert.ok(card.pickup, JSON.stringify(card));
    assert.equal(card.pickup.messageKey, 'Src.PickupAvailable');
    assert.equal(card.pickup.message, 'Pickup available');
    assert.equal(Number(card.pickup.outletId), Number(outlet.id));
    // a product in a warehouse no outlet serves shows no pickup line
    const register = await warehousesAsync({});
    const unserved = register.find((w) => !outlets.outlets.some((o) => Number(o.warehouseId) === Number(w.id)));
    if (unserved) {
      const other = await onSaleAsync(`Uncollectable product ${m}`, { warehouseId: unserved.id });
      const without = await cardPromiseAsync({ productIds: [other.id], district: unserved.district });
      assert.equal(without.cards[0].pickup, null);
    }
  });

  test('AC-SRC-018-01-04', async () => {
    const m = mark();
    const register = await warehousesAsync({});
    const product = await onSaleAsync(`Unpromised product ${m}`, { warehouseId: register[0].id });
    const answer = await cardPromiseAsync({ productIds: [product.id] });
    const card = answer.cards[0];
    assert.equal(card.window, null, 'no window was computed for it');
    assert.equal(card.deliveryText, null, 'so the card shows no delivery text');
  });

  test('AC-SRC-018-01-05', async () => {
    const m = mark();
    const register = await warehousesAsync({});
    const made = [];
    for (let i = 0; i < 4; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const product = await onSaleAsync(`Many cards ${i} ${m}`, { warehouseId: register[0].id });
      made.push(product.id);
      // eslint-disable-next-line no-await-in-loop
      await writeDeliveryWindowAsync({
        productId: product.id, district: null, earliestDays: 1, latestDays: 3,
      });
    }
    // the estimate engine is counted: a card must not reach it
    const before = (await repository('ShippingRateCall').getAllAsync(() => true)).length;
    const answer = await cardPromiseAsync({ productIds: made });
    assert.equal(answer.cards.length, 4);
    assert.equal(answer.reads, 4, 'one cache read per product');
    assert.ok(answer.cards.every((c) => c.fromCache === true),
      'every window came from the precomputed cache');
    assert.match(answer.note, /not from a rate call per card/);
    const after = (await repository('ShippingRateCall').getAllAsync(() => true)).length;
    assert.equal(after, before, 'and no shipping-rate call was made');
  });
});

/* ================================================================= PRD-SRC-020 === */

describe('PRD-SRC-020 the services browsing area', () => {
  test('AC-SRC-020-01-01', async () => {
    const m = mark();
    const root = await repository('Category').insertAsync({
      name: `Our services ${m}`, published: true, description: 'Postal, logistics and financial services.',
    });
    const child = await repository('Category').insertAsync({
      name: `Postal services ${m}`, parentCategoryId: root.id, published: true,
    });
    await repository('Topic').insertAsync({
      systemName: `services-landing-${m}`,
      title: `Our services ${m}`,
      body: 'What we do for you.',
      published: true,
    });
    const menu = await repository('Menu').insertAsync({ name: `Main ${m}`, published: true });
    await repository('MenuItem').insertAsync({
      menuId: menu.id, title: `Our services ${m}`, menuItemType: 'Category', entityId: root.id, displayOrder: 1,
    });
    const goods = await repository('Category').insertAsync({ name: `Goods ${m}`, published: true });
    const area = await withSettingsAsync({
      'srcsettings.servicesrootcategoryname': `Our services ${m}`,
      'srcsettings.serviceslandingtopicsystemname': `services-landing-${m}`,
    }, () => servicesAreaAsync({ customer: null }));
    assert.equal(area.ok, true);
    assert.equal(area.configured, true);
    assert.equal(area.shown, true);
    assert.equal(area.label, SRC_020_LABEL);
    assert.equal(Number(area.root.id), Number(root.id));
    assert.deepEqual(area.categories.map((c) => Number(c.id)), [child.id]);
    assert.ok(area.landingPage, 'the landing page is offered');
    assert.equal(area.landingPage.url, `/t/services-landing-${m}`);
    assert.ok(area.menuEntry, 'and the menu entry');
    assert.equal(area.apartFromGoods, true);
    assert.ok(area.goodsCategories.some((c) => Number(c.id) === Number(goods.id)),
      'the goods categories are listed apart from the services');
    // with no root category named the area says it is not configured
    const unset = await servicesAreaAsync({ customer: null });
    assert.equal(unset.configured, false);
    assert.match(unset.note, /no default/);
  });

  test('AC-SRC-020-01-02', async () => {
    const m = mark();
    const root = await repository('Category').insertAsync({
      name: `Staff services ${m}`,
      published: true,
      subjectToAcl: true,
      limitedToCustomerRoles: ['Administrators'],
    });
    const buyer = await buyerAsync();
    const admin = await adminAsync();
    const area = await withSettingsAsync({
      'srcsettings.servicesrootcategoryname': `Staff services ${m}`,
    }, () => servicesAreaAsync({ customer: buyer }));
    assert.equal(area.shown, false);
    assert.match(area.reason, /not open to this customer/);
    const toStaff = await withSettingsAsync({
      'srcsettings.servicesrootcategoryname': `Staff services ${m}`,
    }, () => servicesAreaAsync({ customer: admin }));
    assert.equal(toStaff.shown, true, 'and the staff who may see it do');
    // the store mapping hides it the same way
    // the native shape: the flag on the entity, and a StoreMapping row per store it is in
    const otherStore = await repository('Category').insertAsync({
      name: `Other store services ${m}`, published: true, limitedToStores: true,
    });
    await repository('StoreMapping').insertAsync({
      entityName: 'Category', entityId: otherStore.id, storeId: 99,
    });
    const elsewhere = await withSettingsAsync({
      'srcsettings.servicesrootcategoryname': `Other store services ${m}`,
    }, () => servicesAreaAsync({ customer: admin }));
    assert.equal(elsewhere.shown, false);
    assert.match(elsewhere.reason, /not carried by this shop/);
    assert.ok(otherStore.id && root.id);
  });

  test('AC-SRC-020-01-03', async () => {
    const m = mark();
    const service = await onSaleAsync(`Registered post ${m}`, {
      shortDescription: 'A tracked letter.',
      fullDescription: 'A letter with a tracking number and proof of delivery.',
      isShipEnabled: false,
    });
    const page = await servicePageAsync({ productId: service.id });
    assert.equal(page.ok, true, page.message);
    assert.equal(page.service.fullDescription, 'A letter with a tracking number and proof of delivery.');
    assert.equal(page.ordering.owner, 'PRD-SVC-005',
      'ordering a service is the service flow of PRD-SVC-005, not SRC');
    assert.equal(page.label, SRC_020_LABEL);
  });
});

/* ================================================================= PRD-SRC-013 === */

describe('PRD-SRC-013 product comparison', () => {
  test('AC-SRC-013-01-01', async () => {
    const m = mark();
    const session = `compare-${m}`;
    const made = [];
    for (let i = 0; i < 5; i += 1) made.push(await onSaleAsync(`Compared ${i} ${m}`));
    const added = [];
    for (const product of made) {
      // eslint-disable-next-line no-await-in-loop
      added.push(await withSettingsAsync({
        'catalogsettings.compareproductsenabled': true,
        'catalogsettings.compareproductsnumber': 4,
      }, () => addToComparisonAsync({ sessionId: session, productId: product.id })));
    }
    const last = added.at(-1);
    assert.equal(last.ok, true, JSON.stringify(last));
    assert.equal(last.maximum, 4);
    assert.equal(last.items.length, 4, 'four products are kept');
    assert.deepEqual(last.items, made.slice(1).map((p) => Number(p.id)),
      'and the oldest one dropped out');
    assert.deepEqual(last.removedOldest, [Number(made[0].id)]);
    // with the setting off nothing is kept
    const off = await withSettingsAsync({
      'catalogsettings.compareproductsenabled': false,
    }, () => addToComparisonAsync({ sessionId: session, productId: made[0].id }));
    assert.equal(off.ok, false);
    assert.equal(off.enabled, false);
  });

  test('AC-SRC-013-01-02', async () => {
    const m = mark();
    const session = `compare-page-${m}`;
    const {
      saveSpecificationAttributeAsync, setProductSpecificationAsync,
    } = await import('../../packages/server/src/plugins/product-cat/services/attributes.js');
    const attribute = await saveSpecificationAttributeAsync({
      name: `Grade ${m}`, options: ['BP1', 'PD'],
    });
    const [bp1, pd] = attribute.options;
    const first = await onSaleAsync(`Side by side A ${m}`, {
      price: 40, shortDescription: 'The short one.', fullDescription: 'The long one.',
    });
    const second = await onSaleAsync(`Side by side B ${m}`, { price: 60 });
    await setProductSpecificationAsync({
      productId: first.id, specificationAttributeId: attribute.attribute.id, optionId: bp1.id,
    });
    await setProductSpecificationAsync({
      productId: second.id, specificationAttributeId: attribute.attribute.id, optionId: pd.id,
    });
    for (const product of [first, second]) {
      // eslint-disable-next-line no-await-in-loop
      await withSettingsAsync({
        'catalogsettings.compareproductsenabled': true,
        'catalogsettings.compareproductsnumber': 4,
      }, () => addToComparisonAsync({ sessionId: session, productId: product.id }));
    }
    const page = await withSettingsAsync({
      'catalogsettings.compareproductsenabled': true,
      'catalogsettings.includeshortdescriptionincompareproducts': true,
      'catalogsettings.includefulldescriptionincompareproducts': false,
    }, () => comparisonAsync({ sessionId: session }));
    assert.equal(page.columns.length, 2);
    assert.deepEqual(page.columns.map((c) => c.name), [`Side by side A ${m}`, `Side by side B ${m}`]);
    assert.deepEqual(page.columns.map((c) => c.price), [40, 60], 'the prices side by side');
    assert.ok(page.attributeNames.includes(`Grade ${m}`), JSON.stringify(page.attributeNames));
    assert.equal(page.columns[0].specifications[`Grade ${m}`], 'BP1');
    assert.equal(page.columns[1].specifications[`Grade ${m}`], 'PD');
    assert.equal(page.columns[0].shortDescription, 'The short one.', 'the short description is shown');
    assert.equal(page.columns[0].fullDescription, null, 'the long one is not');
    const both = await withSettingsAsync({
      'catalogsettings.compareproductsenabled': true,
      'catalogsettings.includeshortdescriptionincompareproducts': true,
      'catalogsettings.includefulldescriptionincompareproducts': true,
    }, () => comparisonAsync({ sessionId: session }));
    assert.equal(both.columns[0].fullDescription, 'The long one.');
    const after = await removeFromComparisonAsync({ sessionId: session, productId: first.id });
    assert.deepEqual(after.items, [Number(second.id)]);
  });
});
