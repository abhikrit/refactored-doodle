// Batch B of PRD-SRC: PRD-SRC-005 sorting options (5 ACs), PRD-SRC-006 category browse (5),
// PRD-SRC-019 search result eligibility (7) and PRD-SRC-026 search performance and freshness (4).
// One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { publishAsync } from '../../packages/server/src/core/events.js';
import {
  insertProductAsync, updateProductAsync, LISTING_STATE, listingStateAsync,
} from '../../packages/server/src/plugins/product-cat/services/products.js';
import {
  submitListingAsync, decideStepAsync, publishListingAsync, saveQueueAsync, rulesAsync,
  pauseListingAsync, resumeListingAsync, LISTING_PAUSE_REASON,
} from '../../packages/server/src/plugins/product-cat/services/moderation.js';
import {
  pauseListingsAsync, resumeListingsAsync,
} from '../../packages/server/src/plugins/product-cat/services/listing-lifecycle.js';
import {
  saveSpecificationAttributeAsync, setProductSpecificationAsync,
} from '../../packages/server/src/plugins/product-cat/services/attributes.js';
import { searchAsync, sortOptionsAsync, SEARCH_PATH } from '../../packages/server/src/plugins/product-src/services/engine.js';
import { SRC_PROVIDER_SYSTEM_NAME } from '../../packages/server/src/plugins/product-src/services/providers.js';
import {
  eligibleAsync, filterEligibleAsync, sellableAsync, lowStockActivityAsync,
} from '../../packages/server/src/plugins/product-src/services/eligibility.js';
import { sortBasisAsync, unitsSoldAsync, originOfAsync } from '../../packages/server/src/plugins/product-src/services/sorting.js';
import {
  categoryPageAsync, breadcrumbAsync, menusAsync,
} from '../../packages/server/src/plugins/product-src/services/browse.js';
import {
  indexQueueAsync, indexEntriesAsync, runIndexTaskAsync, responseTimeReportAsync,
  measureSearchAsync,
} from '../../packages/server/src/plugins/product-src/services/freshness.js';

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

async function productAsync(name, extra = {}) {
  const saved = await insertProductAsync({
    product: {
      name, fullDescription: 'Sold here.', price: 100, stockQuantity: 10, ...extra,
    },
    customer: await catalogueAsync(),
  });
  assert.equal(saved.ok, true, saved.message);
  return repository('Product').getByIdAsync(Number(saved.product.id));
}

/** On sale by the shop's own path, so the listing state and Published agree (BR-CAT-005). */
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
    name: `Search queue ${mark()}`,
    isDefault: true,
    steps: [{ order: 1, role: 'Administrators' }],
    customer: await adminAsync(),
  });
  assert.equal(created.ok, true, created.message);
  return created.queue;
}

async function onSaleAsync(name, extra = {}) {
  await ensureQueueAsync();
  const product = await productAsync(name, extra);
  const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
  await addPictureAsync({
    productId: product.id,
    fileName: `src-${product.id}.jpg`,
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

async function orderedAsync({ productId, quantity = 1, days = 0 }) {
  const order = await repository('Order').insertAsync({
    customerId: (await buyerAsync()).id,
    orderStatus: 'Complete',
    orderTotal: 100,
    createdOnUtc: new Date(Date.now() - days * 86400000).toISOString(),
  });
  await repository('OrderItem').insertAsync({
    orderId: order.id, productId: Number(productId), quantity, priceInclTax: 100,
  });
  return order;
}

/* ================================================================= PRD-SRC-005 === */

describe('PRD-SRC-005 sorting options', () => {
  test('AC-SRC-005-01-01', async () => {
    const offered = await withSettingsAsync({
      'catalogsettings.allowproductsorting': true,
      'catalogsettings.productsortingenumdisabled': [],
      'catalogsettings.productsortingenumdisplayorder': [],
    }, () => sortOptionsAsync({}));
    const values = offered.map((o) => o.value);
    for (const native of ['position', 'name-asc', 'name-desc', 'price-asc', 'price-desc', 'created-desc']) {
      assert.ok(values.includes(native), `${native} is offered`);
    }
    // the disabled ones are left out and the display order is kept
    const narrowed = await withSettingsAsync({
      'catalogsettings.allowproductsorting': true,
      'catalogsettings.productsortingenumdisabled': ['name-desc', 'price-desc'],
      'catalogsettings.productsortingenumdisplayorder': ['price-asc', 'position'],
    }, () => sortOptionsAsync({}));
    const left = narrowed.map((o) => o.value);
    assert.equal(left.includes('name-desc'), false);
    assert.equal(left.includes('price-desc'), false);
    assert.equal(left[0], 'price-asc', 'the display order decides the first option');
    assert.equal(left[1], 'position');
    // with sorting switched off no option is offered at all
    const none = await withSettingsAsync({
      'catalogsettings.allowproductsorting': false,
    }, () => sortOptionsAsync({}));
    assert.deepEqual(none, []);
  });

  test('AC-SRC-005-01-02', async () => {
    const m = mark();
    const first = await onSaleAsync(`Relevance one ${m}`);
    const second = await onSaleAsync(`Relevance two ${m}`, { price: 10 });
    const options = await withSettingsAsync({
      'catalogsettings.allowproductsorting': true,
      'catalogsettings.activesearchprovidersystemname': SRC_PROVIDER_SYSTEM_NAME,
    }, () => sortOptionsAsync({ searchPage: true, path: SEARCH_PATH.Provider }));
    const position = options.find((o) => o.value === 'position');
    assert.equal(position.label, 'Relevance', 'on the search page the option is called relevance');
    assert.equal(position.labelKey, 'Src.SortRelevance');
    // and the provider order is kept for that sort value
    const found = await withSettingsAsync({
      'catalogsettings.activesearchprovidersystemname': SRC_PROVIDER_SYSTEM_NAME,
      'artificialintelligencesettings.activeairecommendationprovidersystemname': '',
    }, () => searchAsync({
      q: `Relevance two ${m}`, sort: 'position', searchPage: true, pageSize: 50,
    }));
    assert.equal(found.path, SEARCH_PATH.Provider);
    assert.equal(ids(found)[0], second.id, 'the best match comes first');
    assert.ok(first.id);
  });

  test('AC-SRC-005-01-03', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Popular ${m}`, published: true });
    const popular = await onSaleAsync(`Popular one ${m}`, { categoryIds: [category.id] });
    const quiet = await onSaleAsync(`Popular two ${m}`, { categoryIds: [category.id] });
    const unsold = await onSaleAsync(`Popular three ${m}`, { categoryIds: [category.id], displayOrder: 1 });
    await orderedAsync({ productId: popular.id, quantity: 9, days: 2 });
    await orderedAsync({ productId: quiet.id, quantity: 2, days: 2 });
    // an old order is outside the period
    await orderedAsync({ productId: quiet.id, quantity: 50, days: 400 });
    const basis = await sortBasisAsync({});
    assert.equal(basis.popularity.stated, false);
    assert.match(basis.popularity.note, /no default/);
    const sorted = await withSettingsAsync({
      'srcsettings.popularityperioddays': 30,
      'srcsettings.instockfacetenabled': true,
    }, () => searchAsync({
      categoryId: category.id, sort: 'popularity', pageSize: 50,
    }));
    assert.deepEqual(ids(sorted), [popular.id, quiet.id, unsold.id],
      `by units sold in the period, then the rest: ${JSON.stringify(names(sorted))}`);
    assert.equal(await unitsSoldAsync({ productId: quiet.id, days: 30 }), 2,
      'the old order is outside the period');
    assert.equal(await unitsSoldAsync({ productId: quiet.id, days: null }), 52,
      'and inside it when no period is set');
  });

  test('AC-SRC-005-01-04', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Origins ${m}`, published: true });
    const attribute = await saveSpecificationAttributeAsync({
      name: `Origin ${m}`, options: ['Meru', 'Kirinyaga'],
    });
    const [meru, kirinyaga] = attribute.options;
    const second = await onSaleAsync(`Origin product B ${m}`, { categoryIds: [category.id] });
    const first = await onSaleAsync(`Origin product A ${m}`, { categoryIds: [category.id] });
    const none = await onSaleAsync(`Origin product C ${m}`, { categoryIds: [category.id] });
    await setProductSpecificationAsync({
      productId: second.id, specificationAttributeId: attribute.attribute.id, optionId: meru.id,
    });
    await setProductSpecificationAsync({
      productId: first.id, specificationAttributeId: attribute.attribute.id, optionId: kirinyaga.id,
    });
    const basis = await sortBasisAsync({});
    assert.equal(basis.origin.stated, false);
    assert.match(basis.origin.note, /no default/);
    const sorted = await withSettingsAsync({
      'srcsettings.originattributename': `Origin ${m}`,
    }, () => searchAsync({ categoryId: category.id, sort: 'origin', pageSize: 50 }));
    assert.deepEqual(ids(sorted), [first.id, second.id, none.id],
      `Kirinyaga, then Meru, then the one with no origin: ${JSON.stringify(names(sorted))}`);
    assert.equal(
      await originOfAsync({ product: first, attributeName: `Origin ${m}` }),
      'Kirinyaga',
    );
    assert.equal(await originOfAsync({ product: none, attributeName: `Origin ${m}` }), null);
  });

  test('AC-SRC-005-01-05', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Ordered by ${m}`, published: true });
    const product = await onSaleAsync(`Ordered product ${m}`, { categoryIds: [category.id] });
    await orderedAsync({ productId: product.id, quantity: 3 });
    const byContributor = await withSettingsAsync({
      'srcsettings.popularityperioddays': 30,
    }, () => searchAsync({ categoryId: category.id, sort: 'popularity', pageSize: 50 }));
    assert.match(byContributor.orderedBy, /PRD-SRC-003/,
      `the SRC provider ordered the query: ${byContributor.orderedBy}`);
    assert.ok(byContributor.contributors.some((c) => c.feature === 'PRD-SRC-003' && c.kind === 'ordering'));
    // a native sort value is left to the host
    const native = await searchAsync({ categoryId: category.id, sort: 'name-asc', pageSize: 50 });
    assert.match(native.orderedBy, /native/,
      `the native ordering stays the host's: ${native.orderedBy}`);
    // and the two SRC values are added to the native list rather than replacing it
    const options = await sortOptionsAsync({});
    assert.ok(options.some((o) => o.value === 'popularity' && o.native === false));
    assert.ok(options.some((o) => o.value === 'origin' && o.native === false));
    assert.ok(options.some((o) => o.value === 'position' && o.native === true));
  });
});

/* ================================================================= PRD-SRC-006 === */

describe('PRD-SRC-006 category browse', () => {
  test('AC-SRC-006-01-01', async () => {
    const m = mark();
    const parent = await repository('Category').insertAsync({ name: `Trail parent ${m}`, published: true });
    const child = await repository('Category').insertAsync({
      name: `Trail child ${m}`, parentCategoryId: parent.id, published: true,
    });
    const on = await withSettingsAsync({
      'catalogsettings.categorybreadcrumbenabled': true,
    }, () => breadcrumbAsync({ categoryId: child.id }));
    assert.equal(on.enabled, true);
    assert.deepEqual(on.items.map((i) => i.name), ['Home', `Trail parent ${m}`, `Trail child ${m}`]);
    const off = await withSettingsAsync({
      'catalogsettings.categorybreadcrumbenabled': false,
    }, () => breadcrumbAsync({ categoryId: child.id }));
    assert.equal(off.enabled, false);
    assert.deepEqual(off.items, []);
  });

  test('AC-SRC-006-01-02', async () => {
    const m = mark();
    const parent = await repository('Category').insertAsync({ name: `Sub parent ${m}`, published: true });
    const child = await repository('Category').insertAsync({
      name: `Sub child ${m}`, parentCategoryId: parent.id, published: true, pictureId: 12,
    });
    await repository('Category').insertAsync({
      name: `Sub hidden ${m}`, parentCategoryId: parent.id, published: false,
    });
    const inChild = await onSaleAsync(`Sub child product ${m}`, { categoryIds: [child.id] });
    const inParent = await onSaleAsync(`Sub parent product ${m}`, { categoryIds: [parent.id] });
    const page = await withSettingsAsync({
      'catalogsettings.showproductsfromsubcategories': true,
    }, () => categoryPageAsync({ categoryId: parent.id, pageSize: 50 }));
    assert.equal(page.ok, true, page.message);
    assert.equal(page.subcategories.length, 1, 'the unpublished subcategory is not shown');
    assert.equal(page.subcategories[0].name, `Sub child ${m}`);
    assert.equal(page.subcategories[0].pictureId, 12, 'with its picture');
    assert.ok(ids(page).includes(inChild.id), 'and with the setting on its products are listed');
    assert.ok(ids(page).includes(inParent.id));
    const without = await withSettingsAsync({
      'catalogsettings.showproductsfromsubcategories': false,
    }, () => categoryPageAsync({ categoryId: parent.id, pageSize: 50 }));
    assert.equal(ids(without).includes(inChild.id), false,
      'with the setting off only the products of the category itself');
  });

  test('AC-SRC-006-01-03', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Featured ${m}`, published: true });
    const featured = await onSaleAsync(`Featured product ${m}`, { categoryIds: [category.id] });
    const plain = await onSaleAsync(`Plain product ${m}`, { categoryIds: [category.id] });
    await repository('ProductCategory').insertAsync({
      productId: featured.id, categoryId: category.id, isFeaturedProduct: true,
    });
    const apart = await withSettingsAsync({
      'catalogsettings.includefeaturedproductsinnormallists': false,
    }, () => categoryPageAsync({ categoryId: category.id, pageSize: 50 }));
    assert.deepEqual(apart.featured.map((p) => Number(p.id)), [featured.id],
      'the featured block carries it');
    assert.equal(ids(apart).includes(featured.id), false, 'and the normal list does not');
    assert.ok(ids(apart).includes(plain.id));
    const both = await withSettingsAsync({
      'catalogsettings.includefeaturedproductsinnormallists': true,
    }, () => categoryPageAsync({ categoryId: category.id, pageSize: 50 }));
    assert.ok(ids(both).includes(featured.id), 'with the setting on it is in both');
    assert.deepEqual(both.featured.map((p) => Number(p.id)), [featured.id]);
  });

  test('AC-SRC-006-01-04', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Views ${m}`, published: true });
    await onSaleAsync(`View product ${m}`, { categoryIds: [category.id] });
    const changeable = await withSettingsAsync({
      'catalogsettings.allowproductviewmodechanging': true,
      'catalogsettings.defaultviewmode': 'grid',
      'catalogsettings.defaultcategorypagesizeoptions': [4, 8, 16],
    }, () => categoryPageAsync({ categoryId: category.id, viewMode: 'list' }));
    assert.equal(changeable.mayChangeViewMode, true);
    assert.equal(changeable.viewMode, 'list', 'the shopper’s choice is kept');
    assert.equal(changeable.defaultViewMode, 'grid', 'and the default applies on a first visit');
    assert.deepEqual(changeable.pageSizeOptions, [4, 8, 16]);
    assert.equal(changeable.pageSize, 8, 'the middle page size of the options is used by default');
    const fixed = await withSettingsAsync({
      'catalogsettings.allowproductviewmodechanging': false,
      'catalogsettings.defaultviewmode': 'list',
    }, () => categoryPageAsync({ categoryId: category.id, viewMode: 'grid' }));
    assert.equal(fixed.mayChangeViewMode, false);
    assert.equal(fixed.viewMode, 'list', 'with the setting off the default is kept');
  });

  test('AC-SRC-006-02-01', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Menu category ${m}`, published: true });
    const menu = await repository('Menu').insertAsync({
      name: `Main menu ${m}`, systemName: `main-${m}`, published: true,
    });
    await repository('MenuItem').insertAsync({
      menuId: menu.id,
      title: `Menu category ${m}`,
      menuItemType: 'Category',
      entityId: category.id,
      displayOrder: 1,
    });
    await repository('MenuItem').insertAsync({
      menuId: menu.id, title: 'About us', menuItemType: 'Topic', entityId: null, url: '/t/AboutUs', displayOrder: 2,
    });
    const answer = await menusAsync({});
    const mine = answer.menus.find((x) => Number(x.id) === Number(menu.id));
    assert.ok(mine, 'the menu is configured');
    assert.deepEqual(mine.items.map((i) => i.title), [`Menu category ${m}`, 'About us'],
      'in the order it was set');
    assert.equal(mine.items[0].type, 'Category');
    assert.deepEqual(answer.waysIn, ['the menu', 'the category pages', 'the breadcrumb']);
    // and the category itself is reachable, with its own trail
    const page = await categoryPageAsync({ categoryId: category.id });
    assert.equal(page.ok, true);
    assert.ok(page.breadcrumb.items.length >= 2);
  });
});

/* ================================================================= PRD-SRC-019 === */

describe('PRD-SRC-019 search result eligibility', () => {
  test('AC-SRC-019-01-01', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Eligible ${m}`, published: true });
    const onSale = await onSaleAsync(`Eligible on sale ${m}`, { categoryIds: [category.id] });
    const draft = await productAsync(`Eligible draft ${m}`, { categoryIds: [category.id] });
    const deleted = await onSaleAsync(`Eligible deleted ${m}`, { categoryIds: [category.id] });
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(deleted.id)), deleted: true,
    });
    const future = await onSaleAsync(`Eligible later ${m}`, {
      categoryIds: [category.id],
      availableStartDateTimeUtc: new Date(Date.now() + 30 * 86400000).toISOString(),
    });
    const past = await onSaleAsync(`Eligible over ${m}`, {
      categoryIds: [category.id],
      availableEndDateTimeUtc: new Date(Date.now() - 86400000).toISOString(),
    });
    const found = await searchAsync({ categoryId: category.id, pageSize: 50 });
    const listed = ids(found);
    assert.ok(listed.includes(onSale.id));
    assert.equal(listed.includes(draft.id), false, 'a draft is not in the results');
    assert.equal(listed.includes(deleted.id), false, 'nor a deleted product');
    assert.equal(listed.includes(future.id), false, 'nor one that is not available yet');
    assert.equal(listed.includes(past.id), false, 'nor one whose availability has ended');
    const why = await eligibleAsync({
      product: await repository('Product').getByIdAsync(Number(draft.id)),
    });
    assert.equal(why.eligible, false);
    assert.ok(why.reasons.some((r) => /not published/.test(r)));
    assert.equal(why.rule, 'BR-SRC-050');
  });

  test('AC-SRC-019-01-02', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Suspended ${m}`, published: true });
    const vendors = await repository('Vendor').getAllAsync((v) => v.active !== false);
    const vendor = vendors[0];
    const product = await onSaleAsync(`Suspended seller product ${m}`, {
      categoryIds: [category.id], vendorId: vendor.id,
    });
    const before = await searchAsync({ categoryId: category.id, pageSize: 50 });
    assert.ok(ids(before).includes(product.id));
    // PRD-SEL-003 suspends the seller through the PRD-CAT-022 contract
    const paused = await pauseListingsAsync({
      vendorId: vendor.id, reason: 'SellerSuspended', actor: 'SEL', storeId: 1,
    });
    assert.equal(paused.ok, true, JSON.stringify(paused));
    const after = await searchAsync({ categoryId: category.id, pageSize: 50 });
    assert.equal(ids(after).includes(product.id), false,
      'the paused listing is unpublished, so the native search leaves it out');
    const state = await listingStateAsync(product.id);
    assert.equal(state.state, LISTING_STATE.Paused);
    assert.equal((await repository('Product').getByIdAsync(Number(product.id))).published, false);
    // SRC applies no seller filter of its own
    const why = await eligibleAsync({
      product: await repository('Product').getByIdAsync(Number(product.id)),
    });
    assert.ok(why.reasons.some((r) => /not published/.test(r)));
    assert.equal(why.reasons.some((r) => /seller/.test(r)), false,
      'the reason is the listing state, not a seller-status filter');
    await resumeListingsAsync({
      vendorId: vendor.id, reason: 'SellerSuspended', actor: 'SEL', storeId: 1,
    });
  });

  test('AC-SRC-019-01-03', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Reinstated ${m}`, published: true });
    const vendors = await repository('Vendor').getAllAsync((v) => v.active !== false);
    const vendor = vendors[1] ?? vendors[0];
    const product = await onSaleAsync(`Reinstated product ${m}`, {
      categoryIds: [category.id], vendorId: vendor.id,
    });
    await pauseListingsAsync({
      vendorId: vendor.id, reason: 'SellerSuspended', actor: 'SEL', storeId: 1,
    });
    assert.equal(
      ids(await searchAsync({ categoryId: category.id, pageSize: 50 })).includes(product.id),
      false,
    );
    const resumed = await resumeListingsAsync({
      vendorId: vendor.id, reason: 'SellerSuspended', actor: 'SEL', storeId: 1,
    });
    assert.equal(resumed.ok, true, JSON.stringify(resumed));
    const back = await searchAsync({ categoryId: category.id, pageSize: 50 });
    assert.ok(ids(back).includes(product.id), 'the listing is listed again');
    assert.equal((await listingStateAsync(product.id)).state, LISTING_STATE.Published);
  });

  test('AC-SRC-019-01-04', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Hidden stock ${m}`, published: true });
    const inStock = await onSaleAsync(`Hidden in stock ${m}`, {
      categoryIds: [category.id], stockQuantity: 5, manageInventoryMethod: 1,
    });
    const outOfStock = await onSaleAsync(`Hidden out of stock ${m}`, {
      categoryIds: [category.id], stockQuantity: 0, manageInventoryMethod: 1,
    });
    const backorder = await onSaleAsync(`Hidden backordered ${m}`, {
      categoryIds: [category.id],
      stockQuantity: 0,
      manageInventoryMethod: 1,
      backorderMode: 'AllowQtyBelow0',
    });
    const found = await withSettingsAsync({
      'srcsettings.hideoutofstockinsearch': true,
    }, () => filterEligibleAsync({
      rows: [inStock, outOfStock, backorder], surface: 'search',
    }));
    const kept = found.rows.map((p) => Number(p.id));
    assert.ok(kept.includes(inStock.id));
    assert.ok(kept.includes(backorder.id), 'a backorderable product stays');
    assert.equal(kept.includes(outOfStock.id), false, 'the one with no stock is hidden');
    assert.ok(found.dropped.some((d) => Number(d.productId) === Number(outOfStock.id)
      && d.reasons.some((r) => /cannot be bought/.test(r))));
    assert.equal(await sellableAsync({ product: outOfStock }), false);
    assert.equal(await sellableAsync({ product: backorder }), true);
  });

  test('AC-SRC-019-01-05', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Shown stock ${m}`, published: true });
    const outOfStock = await onSaleAsync(`Shown out of stock ${m}`, {
      categoryIds: [category.id], stockQuantity: 0, manageInventoryMethod: 1,
    });
    const found = await withSettingsAsync({
      'srcsettings.hideoutofstockinsearch': false,
    }, () => filterEligibleAsync({ rows: [outOfStock], surface: 'search' }));
    assert.equal(found.rows.length, 1, 'with the rule off it is listed');
    const view = await (await import('../../packages/server/src/plugins/product-cat/services/catalogue.js'))
      .viewProductAsync(outOfStock, { customer: null });
    assert.match(String(view.stockAvailability ?? view.availability ?? ''), /[Oo]ut of stock/,
      'and its page says it is out of stock');
  });

  test('AC-SRC-019-01-06', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Low stock ${m}`, published: true });
    const product = await onSaleAsync(`Low stock product ${m}`, {
      categoryIds: [category.id],
      stockQuantity: 1,
      minStockQuantity: 2,
      manageInventoryMethod: 1,
      lowStockActivity: 'Unpublish',
    });
    const before = await searchAsync({ categoryId: category.id, pageSize: 50 });
    assert.ok(ids(before).includes(product.id));
    const applied = await lowStockActivityAsync({ productId: product.id });
    assert.equal(applied.applied, true, JSON.stringify(applied));
    assert.equal(applied.through, 'PRD-CAT-022');
    const after = await searchAsync({ categoryId: category.id, pageSize: 50 });
    assert.equal(ids(after).includes(product.id), false, 'it disappears from the results');
    assert.equal((await repository('Product').getByIdAsync(Number(product.id))).published, false);
    // a product whose activity is Nothing is left alone
    const other = await onSaleAsync(`Low stock untouched ${m}`, {
      categoryIds: [category.id],
      stockQuantity: 1,
      minStockQuantity: 2,
      manageInventoryMethod: 1,
      lowStockActivity: 'Nothing',
    });
    const none = await lowStockActivityAsync({ productId: other.id });
    assert.equal(none.applied, false);
  });

  test('AC-SRC-019-01-07', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Admin search ${m}`, published: true });
    const draft = await productAsync(`Admin draft ${m}`, { categoryIds: [category.id] });
    const outOfStock = await onSaleAsync(`Admin out of stock ${m}`, {
      categoryIds: [category.id], stockQuantity: 0, manageInventoryMethod: 1,
    });
    const why = await withSettingsAsync({
      'srcsettings.hideoutofstockinsearch': true,
    }, () => eligibleAsync({ product: outOfStock, showHidden: true }));
    assert.equal(why.eligible, true);
    assert.equal(why.showHidden, true);
    assert.match(why.note, /applies no eligibility rule/);
    const admin = await withSettingsAsync({
      'srcsettings.hideoutofstockinsearch': true,
    }, () => searchAsync({
      categoryId: category.id, showHidden: true, pageSize: 50, customer: null,
    }));
    const listed = ids(admin);
    assert.ok(listed.includes(draft.id), 'an admin search sees the drafts');
    assert.ok(listed.includes(outOfStock.id), 'and what cannot be bought');
    assert.deepEqual(admin.contributors, [], 'and no contributor is asked');
  });
});

/* ================================================================= PRD-SRC-026 === */

describe('PRD-SRC-026 search performance and freshness', () => {
  test('AC-SRC-026-01-01', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Fresh ${m}`, published: true });
    await withSettingsAsync({ 'catalogsettings.activesearchprovidersystemname': '' }, async () => {
      const before = await searchAsync({ categoryId: category.id, pageSize: 50 });
      assert.equal(before.total, 0);
      const product = await onSaleAsync(`Fresh product ${m}`, {
        categoryIds: [category.id], price: 100,
      });
      const after = await searchAsync({ categoryId: category.id, pageSize: 50 });
      assert.ok(ids(after).includes(product.id), 'the new listing is in the next search');
      await updateProductAsync({
        product: { id: product.id }, changes: { price: 55 }, customer: await catalogueAsync(),
      });
      const repriced = await searchAsync({
        categoryId: category.id, minPrice: 0, maxPrice: 60, pageSize: 50,
      });
      assert.ok(ids(repriced).includes(product.id),
        'and the new price is in the next search, because the native search reads the database');
    });
  });

  test('AC-SRC-026-01-02', async () => {
    const m = mark();
    const product = await productAsync(`Indexed product ${m}`);
    const queued = await indexQueueAsync({ pendingOnly: true });
    assert.ok(queued.some((q) => Number(q.productId) === Number(product.id)),
      'creating a product queued it for re-indexing');
    await updateProductAsync({
      product: { id: product.id }, changes: { price: 77 }, customer: await catalogueAsync(),
    });
    const stillOne = (await indexQueueAsync({ pendingOnly: true }))
      .filter((q) => Number(q.productId) === Number(product.id));
    assert.equal(stillOne.length, 1, 'a second change does not queue it twice');
    const ran = await withSettingsAsync({
      'srcsettings.indexintervalseconds': 60,
    }, () => runIndexTaskAsync({}));
    assert.equal(ran.ok, true);
    assert.equal(ran.intervalSeconds, 60);
    assert.equal(ran.indexed.includes(Number(product.id)), false,
      'a draft is not put in the index');
    assert.equal(
      (await indexQueueAsync({ pendingOnly: true })).some((q) => Number(q.productId) === Number(product.id)),
      false,
      'and the queue is applied',
    );
    // with no interval set the task says so
    const noInterval = await runIndexTaskAsync({});
    assert.equal(noInterval.intervalStated, false);
    assert.match(noInterval.note, /no default/);
  });

  test('AC-SRC-026-01-03', async () => {
    const m = mark();
    const product = await onSaleAsync(`Indexed on sale ${m}`);
    await runIndexTaskAsync({});
    assert.ok(
      (await indexEntriesAsync()).some((e) => Number(e.productId) === Number(product.id)),
      'a listing on sale is in the index',
    );
    // the listing leaves Published: the consumer only queues it
    const paused = await pauseListingAsync({
      productId: product.id,
      reason: LISTING_PAUSE_REASON.Manual,
      customer: await adminAsync(),
    });
    assert.equal(paused.ok, true, paused.message);
    assert.ok(
      (await indexQueueAsync({ pendingOnly: true })).some((q) => Number(q.productId) === Number(product.id)),
      'the state change queued it',
    );
    // until the task runs the native filters still hide it
    const hidden = await searchAsync({ q: `Indexed on sale ${m}`, pageSize: 50 });
    assert.equal(ids(hidden).includes(product.id), false);
    const ran = await runIndexTaskAsync({});
    assert.ok(ran.removed.includes(Number(product.id)), 'and the task takes it out of the index');
    assert.equal(
      (await indexEntriesAsync()).some((e) => Number(e.productId) === Number(product.id)),
      false,
    );
  });

  test('AC-SRC-026-01-04', async () => {
    const measured = await measureSearchAsync({ runs: 5, q: 'tea' });
    assert.equal(measured.ok, true);
    assert.equal(measured.samples, 5);
    assert.ok(measured.p95 !== null, 'the 95th percentile is reported');
    assert.equal(measured.targetStated, false);
    assert.equal(measured.withinTarget, null);
    assert.equal(measured.nfr, 'NFR-X-009');
    assert.match(measured.note, /no source states/);
    const against = await withSettingsAsync({
      'srcsettings.responsetimetargetms': 2000,
    }, () => responseTimeReportAsync({ samples: [10, 20, 30, 40, 50] }));
    assert.equal(against.targetMs, 2000);
    assert.equal(against.p95, 50);
    assert.equal(against.withinTarget, true, 'and reported against the target');
    const over = await withSettingsAsync({
      'srcsettings.responsetimetargetms': 25,
    }, () => responseTimeReportAsync({ samples: [10, 20, 30, 40, 50] }));
    assert.equal(over.withinTarget, false);
  });
});
