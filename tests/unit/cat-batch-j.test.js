// Batch J of PRD-CAT, the last of the chapter: PRD-CAT-015 cross-border trade fields (5 ACs),
// PRD-CAT-034 catalogue analytics (7) and PRD-CAT-011 the catalogue API (5). One test per AC,
// named by AC ID. CAT-011 and CAT-034 are held and built as the register's build option.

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
import { registerProvider, providers } from '../../packages/server/src/core/providers.js';
import {
  insertProductAsync, LISTING_STATE, listingStateAsync,
} from '../../packages/server/src/plugins/product-cat/services/products.js';
import {
  submitListingAsync, decideStepAsync, publishListingAsync, saveQueueAsync, rulesAsync,
} from '../../packages/server/src/plugins/product-cat/services/moderation.js';
import {
  saveTradeFieldsAsync, tradeFieldsAsync, invoiceLineTokensAsync, listingAnalyticsAsync,
  engagementAnalyticsAsync, countersAsync, registerApiClientAsync, catalogueApiAsync,
  apiCallsAsync, listSourceOfReferer, API_SCOPES, API_VERSION, CAT_011_LABEL, CAT_034_LABEL,
} from '../../packages/server/src/plugins/product-cat/services/trade-api.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const analystAsync = () => byEmail('admin@example.com');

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

async function productAsync(label, extra = {}) {
  n += 1;
  const saved = await insertProductAsync({
    product: {
      name: `${label} ${n}`, fullDescription: 'Sold here.', price: 100, stockQuantity: 20, ...extra,
    },
    customer: await catalogueAsync(),
  });
  assert.equal(saved.ok, true, saved.message);
  return saved.product;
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
  n += 1;
  const created = await saveQueueAsync({
    name: `Trade review ${n}`,
    isDefault: true,
    steps: [{ order: 1, role: 'Administrators' }],
    customer: await adminAsync(),
  });
  assert.equal(created.ok, true, created.message);
  return created.queue;
}

async function onSaleAsync(label, extra = {}) {
  await ensureQueueAsync();
  const product = await productAsync(label, extra);
  const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
  await addPictureAsync({
    productId: product.id,
    fileName: `trade-${product.id}.jpg`,
    contentType: 'image/jpeg',
    bytes: jpeg(),
    customer: await catalogueAsync(),
  });
  const submitted = await submitListingAsync({ productId: product.id, customer: await catalogueAsync() });
  assert.equal(submitted.ok, true, JSON.stringify(submitted.missing ?? submitted.message));
  const decided = await decideStepAsync({
    productId: product.id, decision: 'approve', customer: await adminAsync(),
  });
  assert.equal(decided.state, LISTING_STATE.Approved, decided.message);
  const published = await publishListingAsync({ productId: product.id, customer: await adminAsync() });
  assert.equal(published.ok, true, published.message);
  return repository('Product').getByIdAsync(Number(product.id));
}

const kenyaAsync = () => repository('Country').getOneAsync((c) => c.twoLetterIsoCode === 'KE'
  || c.name === 'Kenya');

/* ================================================================= PRD-CAT-015 === */

describe('PRD-CAT-015 cross-border trade fields', () => {
  test('AC-CAT-015-01-01', async () => {
    const product = await productAsync('Export tea chest');
    const kenya = await kenyaAsync();
    const staff = await catalogueAsync();
    const saved = await withSettingsAsync({ 'cat.crossborder.enabled': true }, () => saveTradeFieldsAsync({
      productId: product.id,
      hsCode: '0902.30',
      countryOfOriginId: kenya.id,
      dutyNote: 'Duty free under the EAC common external tariff.',
      customer: staff,
    }));
    assert.equal(saved.ok, true, saved.message);
    assert.equal(saved.tradeFields.hsCode, '0902.30');
    assert.equal(saved.tradeFields.countryOfOriginId, kenya.id);
    assert.equal(saved.tradeFields.countryOfOrigin, kenya.name);
    assert.equal(saved.tradeFields.dutyNote, 'Duty free under the EAC common external tariff.');
    const stored = await tradeFieldsAsync({ productId: product.id });
    assert.equal(stored.hsCode, '0902.30');
    // and the values are what the export documents print, through the CAT token provider
    const order = await repository('Order').insertAsync({
      customerId: (await buyerAsync()).id, orderTotal: 100, createdOnUtc: new Date().toISOString(),
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: product.id, quantity: 2, priceInclTax: 100,
    });
    const tokens = await invoiceLineTokensAsync({ orderId: order.id });
    assert.equal(tokens.provider, 'PRD-CAT-015');
    const line = tokens.lines.find((l) => Number(l.productId) === Number(product.id));
    assert.equal(line.tokens['%Product.HsCode%'], '0902.30');
    assert.equal(line.tokens['%Product.CountryOfOrigin%'], kenya.name);
    assert.equal(line.tokens['%Product.DutyNote%'], 'Duty free under the EAC common external tariff.');
  });

  test('AC-CAT-015-01-02', async () => {
    const product = await productAsync('Export coffee sack');
    const staff = await catalogueAsync();
    // with no format stated the shop takes any code and says so
    const anything = await withSettingsAsync({ 'cat.crossborder.enabled': true }, () => saveTradeFieldsAsync({
      productId: product.id, hsCode: 'anything at all', customer: staff,
    }));
    assert.equal(anything.ok, true, anything.message);
    assert.equal(anything.formatStated, false);
    assert.match(anything.note, /no default/);
    // with a format, a code that does not match is refused
    const refused = await withSettingsAsync({
      'cat.crossborder.enabled': true,
      'cat.crossborder.hscodeformat': '^[0-9]{4}\\.[0-9]{2}$',
    }, () => saveTradeFieldsAsync({
      productId: product.id, hsCode: 'tea, black', customer: staff,
    }));
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Cat.HsCodeInvalid');
    assert.equal(refused.message, 'The customs (HS) code is not in the expected format.');
    assert.equal(refused.nothingChanged, true);
    assert.equal((await tradeFieldsAsync({ productId: product.id })).hsCode, 'anything at all');
    // and one that matches is taken
    const accepted = await withSettingsAsync({
      'cat.crossborder.enabled': true,
      'cat.crossborder.hscodeformat': '^[0-9]{4}\\.[0-9]{2}$',
    }, () => saveTradeFieldsAsync({
      productId: product.id, hsCode: '0901.21', customer: staff,
    }));
    assert.equal(accepted.ok, true, accepted.message);
    assert.equal(accepted.formatStated, true);
  });

  test('AC-CAT-015-01-03', async () => {
    const product = await productAsync('Export honey jar');
    const staff = await catalogueAsync();
    const refused = await withSettingsAsync({ 'cat.crossborder.enabled': true }, () => saveTradeFieldsAsync({
      productId: product.id, hsCode: '0409.00', countryOfOriginId: 99999, customer: staff,
    }));
    assert.equal(refused.ok, false);
    assert.equal(refused.native, 'Country');
    assert.equal(refused.nothingChanged, true);
    assert.equal(await tradeFieldsAsync({ productId: product.id }), null);
    const kenya = await kenyaAsync();
    const accepted = await withSettingsAsync({ 'cat.crossborder.enabled': true }, () => saveTradeFieldsAsync({
      productId: product.id, hsCode: '0409.00', countryOfOriginId: kenya.id, customer: staff,
    }));
    assert.equal(accepted.ok, true, accepted.message);
    assert.equal(accepted.tradeFields.countryOfOrigin, kenya.name);
  });

  test('AC-CAT-015-02-01', async () => {
    await ensureQueueAsync();
    const product = await productAsync('Export basket', { internationalDelivery: true });
    const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
    await addPictureAsync({
      productId: product.id,
      fileName: `intl-${product.id}.jpg`,
      contentType: 'image/jpeg',
      bytes: jpeg(),
      customer: await catalogueAsync(),
    });
    const staff = await catalogueAsync();
    const refused = await withSettingsAsync({ 'cat.crossborder.enabled': true }, () => submitListingAsync({
      productId: product.id, customer: staff,
    }));
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Cat.MandatoryFieldMissing');
    assert.ok(refused.missing.includes('the customs (HS) code'), JSON.stringify(refused.missing));
    assert.ok(refused.missing.includes('the country of origin'), JSON.stringify(refused.missing));
    const kenya = await kenyaAsync();
    await withSettingsAsync({ 'cat.crossborder.enabled': true }, () => saveTradeFieldsAsync({
      productId: product.id, hsCode: '4602.11', countryOfOriginId: kenya.id, customer: staff,
    }));
    const accepted = await withSettingsAsync({ 'cat.crossborder.enabled': true }, () => submitListingAsync({
      productId: product.id, customer: staff,
    }));
    assert.equal(accepted.ok, true, JSON.stringify(accepted.missing ?? accepted.message));
    // a listing that is not offered abroad is not asked for them at all
    const home = await productAsync('Home basket', { internationalDelivery: false });
    await addPictureAsync({
      productId: home.id,
      fileName: `home-${home.id}.jpg`,
      contentType: 'image/jpeg',
      bytes: jpeg(),
      customer: staff,
    });
    const homeSubmit = await withSettingsAsync({ 'cat.crossborder.enabled': true }, () => submitListingAsync({
      productId: home.id, customer: staff,
    }));
    assert.equal(homeSubmit.ok, true, JSON.stringify(homeSubmit.missing ?? homeSubmit.message));
  });

  test('AC-CAT-015-01-04', async () => {
    const withValues = await productAsync('Invoiced tea');
    const without = await productAsync('Invoiced tea without papers');
    const kenya = await kenyaAsync();
    await withSettingsAsync({ 'cat.crossborder.enabled': true }, () => saveTradeFieldsAsync({
      productId: withValues.id,
      hsCode: '0902.40',
      countryOfOriginId: kenya.id,
      dutyNote: 'Preferential rate on proof of origin.',
      customer: null,
      storeId: 1,
    }).then(async (first) => {
      // the save needs the catalogue permission, so it is made as catalogue staff
      if (first.ok === true) return first;
      return saveTradeFieldsAsync({
        productId: withValues.id,
        hsCode: '0902.40',
        countryOfOriginId: kenya.id,
        dutyNote: 'Preferential rate on proof of origin.',
        customer: await catalogueAsync(),
      });
    }));
    const order = await repository('Order').insertAsync({
      customerId: (await buyerAsync()).id, orderTotal: 300, createdOnUtc: new Date().toISOString(),
    });
    for (const productId of [withValues.id, without.id]) {
      // eslint-disable-next-line no-await-in-loop
      await repository('OrderItem').insertAsync({
        orderId: order.id, productId, quantity: 1, priceInclTax: 150,
      });
    }
    const tokens = await invoiceLineTokensAsync({ orderId: order.id });
    assert.equal(tokens.lines.length, 2);
    const filled = tokens.lines.find((l) => Number(l.productId) === Number(withValues.id));
    assert.equal(filled.tokens['%Product.HsCode%'], '0902.40');
    assert.equal(filled.tokens['%Product.CountryOfOrigin%'], kenya.name);
    assert.equal(filled.tokens['%Product.DutyNote%'], 'Preferential rate on proof of origin.');
    // a product with no values gives an empty token, and CAT does not stop the document
    const empty = tokens.lines.find((l) => Number(l.productId) === Number(without.id));
    assert.equal(empty.tokens['%Product.HsCode%'], '');
    assert.equal(empty.tokens['%Product.CountryOfOrigin%'], '');
    assert.equal(empty.tokens['%Product.DutyNote%'], '');
    // the provider is registered with the document host for the Product entity
    const registered = providers('IC-DOC-02')
      .find((p) => p.feature === 'PRD-CAT-015' && p.entityType === 'Product');
    assert.ok(registered, 'the CAT trade-field token provider is registered');
    assert.deepEqual(registered.tokens, ['%Product.HsCode%', '%Product.CountryOfOrigin%', '%Product.DutyNote%']);
  });
});

/* ================================================================= PRD-CAT-034 === */

describe('PRD-CAT-034 catalogue analytics', () => {
  const today = new Date().toISOString().slice(0, 10);

  test('AC-CAT-034-01-01', async () => {
    const onSale = await onSaleAsync('Analytics listing on sale', {
      stockQuantity: 5, manageInventoryMethod: 1,
    });
    const outOfStock = await onSaleAsync('Analytics listing out of stock', {
      stockQuantity: 0, manageInventoryMethod: 1,
    });
    // a listing turned down with its reason
    await ensureQueueAsync();
    const rejected = await productAsync('Analytics listing turned down');
    const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
    await addPictureAsync({
      productId: rejected.id,
      fileName: `rej-${rejected.id}.jpg`,
      contentType: 'image/jpeg',
      bytes: jpeg(),
      customer: await catalogueAsync(),
    });
    await submitListingAsync({ productId: rejected.id, customer: await catalogueAsync() });
    const decided = await decideStepAsync({
      productId: rejected.id,
      decision: 'reject',
      reason: 'The pictures do not show the product.',
      customer: await adminAsync(),
    });
    assert.equal(decided.ok, true, decided.message);

    // a user without the permission sees nothing
    const denied = await listingAnalyticsAsync({ customer: await buyerAsync() });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Misc.Catalogue.Analytics.View');

    const report = await listingAnalyticsAsync({ customer: await analystAsync() });
    assert.equal(report.ok, true, report.message);
    assert.equal(report.label, CAT_034_LABEL);
    assert.ok(report.byState[LISTING_STATE.Published] >= 2, JSON.stringify(report.byState));
    assert.ok(report.byState[LISTING_STATE.Rejected] >= 1, JSON.stringify(report.byState));
    assert.ok(report.published >= 2);
    assert.ok(report.publishedOutOfStock >= 1);
    assert.equal(report.outOfStockRate, report.publishedOutOfStock / report.published);
    assert.equal(report.rejections['The pictures do not show the product.'] >= 1, true,
      JSON.stringify(report.rejections));
    assert.ok(Array.isArray(report.byCategory));
    // the two listings exist, so the states counted them
    assert.ok(onSale.id && outOfStock.id);
  });

  test('AC-CAT-034-02-01', async () => {
    const product = await productAsync('Counted product');
    const before = (await countersAsync({ productId: product.id, from: today, to: today }))
      .reduce((sum, row) => sum + Number(row.views ?? 0), 0);
    await publishAsync('ModelPreparedEvent<ProductDetailsModel>', {
      productId: product.id, storeId: 1, referer: null,
    });
    await publishAsync('ModelPreparedEvent<ProductDetailsModel>', {
      productId: product.id, storeId: 1, referer: null,
    });
    const views = (await countersAsync({ productId: product.id, from: today, to: today }))
      .reduce((sum, row) => sum + Number(row.views ?? 0), 0);
    assert.equal(views, before + 2, 'the product page adds one view each time');

    // cart and wishlist additions are counted from the cart entity event
    await publishAsync('EntityInsertedEvent<ShoppingCartItem>', {
      productId: product.id, cartType: 1, storeId: 1,
    });
    await publishAsync('EntityInsertedEvent<ShoppingCartItem>', {
      productId: product.id, cartType: 2, storeId: 1,
    });
    const rows = await countersAsync({ productId: product.id, from: today, to: today });
    assert.equal(rows.reduce((s, r) => s + Number(r.cartAdds ?? 0), 0), 1);
    assert.equal(rows.reduce((s, r) => s + Number(r.wishlistAdds ?? 0), 0), 1);
  });

  test('AC-CAT-034-02-02', async () => {
    const product = await onSaleAsync('Converted product');
    for (let i = 0; i < 4; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await publishAsync('ModelPreparedEvent<ProductDetailsModel>', {
        productId: product.id, storeId: 1, referer: null,
      });
    }
    await publishAsync('EntityInsertedEvent<ShoppingCartItem>', {
      productId: product.id, cartType: 1, storeId: 1,
    });
    await publishAsync('EntityInsertedEvent<ShoppingCartItem>', {
      productId: product.id, cartType: 2, storeId: 1,
    });
    const order = await repository('Order').insertAsync({
      customerId: (await buyerAsync()).id, orderTotal: 100, createdOnUtc: new Date().toISOString(),
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: product.id, quantity: 1, priceInclTax: 100,
    });
    const report = await engagementAnalyticsAsync({
      customer: await analystAsync(), from: today, to: today,
    });
    assert.equal(report.ok, true, report.message);
    const row = report.products.find((p) => Number(p.productId) === Number(product.id));
    assert.ok(row, 'the product is in the report');
    assert.equal(row.views, 4);
    assert.equal(row.cartAdds, 1);
    assert.equal(row.wishlistAdds, 1);
    assert.equal(row.orders, 1);
    assert.equal(row.conversion, 1 / 4);
    // and the same numbers roll up to its categories
    const product_ = await repository('Product').getByIdAsync(Number(product.id));
    for (const categoryId of product_.categoryIds ?? []) {
      const category = report.categories.find((c) => Number(c.categoryId) === Number(categoryId));
      assert.ok(category, `the category ${categoryId} is in the report`);
      assert.ok(category.views >= 4);
    }
  });

  test('AC-CAT-034-02-03', async () => {
    // without the SRC-021 feed the two columns read "not available"
    const without = await engagementAnalyticsAsync({
      customer: await analystAsync(), from: today, to: today,
    });
    assert.equal(without.webAnalytics.available, false);
    assert.equal(without.webAnalytics.note, 'not available');
    assert.match(without.note, /PRD-SRC-021/);
    // with it, the values come from the feed
    registerProvider('PRD-SRC-021 web analytics feed', {
      area: 'SRC',
      feature: 'PRD-SRC-021',
      name: 'test web analytics feed',
      fn: async () => ({ filterUse: { Grade: 120, Altitude: 44 }, bounceRate: 0.37 }),
    });
    const withFeed = await engagementAnalyticsAsync({
      customer: await analystAsync(), from: today, to: today,
    });
    assert.equal(withFeed.webAnalytics.available, true);
    assert.equal(withFeed.webAnalytics.bounceRate, 0.37);
    assert.deepEqual(withFeed.webAnalytics.filterUse, { Grade: 120, Altitude: 44 });
    assert.equal(withFeed.webAnalyticsHost, 'PRD-SRC-021');
  });

  test('AC-CAT-034-02-04', async () => {
    const first = await productAsync('Listed product one');
    const second = await productAsync('Listed product two');
    const category = await repository('Category').insertAsync({
      name: `Listed goods ${n += 1}`, published: true,
    });
    await publishAsync('ModelPreparedEvent<CatalogProductsModel>', {
      model: 'CategoryModel',
      categoryId: category.id,
      products: [first.id, second.id],
      storeId: 1,
    });
    await publishAsync('ModelPreparedEvent<CatalogProductsModel>', {
      model: 'SearchModel',
      categoryId: null,
      products: [first.id],
      storeId: 1,
    });
    const rows = await countersAsync({ productId: first.id, from: today, to: today });
    const byCategory = rows.find((r) => r.source === `Category:${category.id}`);
    const bySearch = rows.find((r) => r.source === 'Search');
    assert.ok(byCategory, JSON.stringify(rows.map((r) => r.source)));
    assert.equal(byCategory.listImpressions, 1, 'the category page counts one impression');
    assert.ok(bySearch, 'and the search page counts its own');
    assert.equal(bySearch.listImpressions, 1);
    const secondRows = await countersAsync({ productId: second.id, from: today, to: today });
    assert.equal(
      secondRows.find((r) => r.source === `Category:${category.id}`).listImpressions,
      1,
      'every listed product gets one',
    );
    assert.equal(secondRows.some((r) => r.source === 'Search'), false,
      'and a product that was not in the search results gets none');
  });

  test('AC-CAT-034-02-05', async () => {
    const product = await productAsync('Clicked product');
    const category = await repository('Category').insertAsync({
      name: `Clicked goods ${n += 1}`, published: true,
    });
    assert.equal(listSourceOfReferer(`http://localhost:4000/category/${category.id}`), `Category:${category.id}`);
    assert.equal(listSourceOfReferer('http://localhost:4000/search?q=tea'), 'Search');
    assert.equal(listSourceOfReferer('http://localhost:4000/'), null);
    await publishAsync('ModelPreparedEvent<ProductDetailsModel>', {
      productId: product.id, storeId: 1, referer: `http://localhost:4000/category/${category.id}`,
    });
    await publishAsync('ModelPreparedEvent<ProductDetailsModel>', {
      productId: product.id, storeId: 1, referer: 'http://localhost:4000/search?q=tea',
    });
    await publishAsync('ModelPreparedEvent<ProductDetailsModel>', {
      productId: product.id, storeId: 1, referer: null,
    });
    const rows = await countersAsync({ productId: product.id, from: today, to: today });
    assert.equal(rows.reduce((s, r) => s + Number(r.views ?? 0), 0), 3, 'every page view counts as a view');
    assert.equal(
      rows.find((r) => r.source === `Category:${category.id}`).listClicks,
      1,
      'the view that came from the category page counts as a click on that list',
    );
    assert.equal(rows.find((r) => r.source === 'Search').listClicks, 1);
    const noSource = rows.find((r) => (r.source ?? null) === null);
    assert.equal(noSource.listClicks, 0, 'and a view with no list behind it counts only as a view');
  });

  test('AC-CAT-034-02-06', async () => {
    const product = await onSaleAsync('Click-through product');
    const category = (await repository('Category').getAllAsync((c) => c.published === true))[0];
    await repository('Product').updateAsync({
      ...(await repository('Product').getByIdAsync(Number(product.id))),
      categoryIds: [category.id],
    });
    for (let i = 0; i < 10; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await publishAsync('ModelPreparedEvent<CatalogProductsModel>', {
        model: 'CategoryModel', categoryId: category.id, products: [product.id], storeId: 1,
      });
    }
    for (let i = 0; i < 2; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await publishAsync('ModelPreparedEvent<ProductDetailsModel>', {
        productId: product.id, storeId: 1, referer: `/category/${category.id}`,
      });
    }
    const denied = await engagementAnalyticsAsync({ customer: await buyerAsync(), from: today, to: today });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Misc.Catalogue.Analytics.View');

    const report = await engagementAnalyticsAsync({
      customer: await analystAsync(), from: today, to: today,
    });
    const row = report.products.find((p) => Number(p.productId) === Number(product.id));
    assert.equal(row.listImpressions, 10);
    assert.equal(row.listClicks, 2);
    assert.equal(row.clickThrough, 2 / 10, 'click-through is clicks over impressions');
    assert.equal(row.views, 2);
    assert.equal(row.conversion, 0, 'and conversion is orders over views');
    const inCategory = report.categories.find((c) => Number(c.categoryId) === Number(category.id));
    assert.ok(inCategory, 'the report carries the category');
    assert.ok(inCategory.listImpressions >= 10);
    assert.ok(inCategory.clickThrough !== null);
    assert.ok(report.search, 'and the search results have their own row');
  });
});

/* ================================================================= PRD-CAT-011 === */

describe('PRD-CAT-011 the catalogue API', () => {
  const token = (label) => `test-token-${label}-${(n += 1)}`;

  test('AC-CAT-011-01-01', async () => {
    const onSale = await onSaleAsync('API product on sale');
    const draft = await productAsync('API product in draft');
    const reader = token('reader');
    const client = await registerApiClientAsync({
      name: `Partner reader ${n}`,
      token: reader,
      scopes: [API_SCOPES.read],
      storeIds: [1],
      customer: await adminAsync(),
    });
    assert.equal(client.ok, true, JSON.stringify(client));
    assert.equal(client.label, CAT_011_LABEL);
    assert.equal(client.client.token, '[kept secret]', 'the token is never read back');

    const answer = await catalogueApiAsync({
      token: reader, version: API_VERSION, resource: 'products.read', storeId: 1,
    });
    assert.equal(answer.ok, true, answer.message);
    assert.equal(answer.status, 200);
    const row = answer.data.products.find((p) => Number(p.id) === Number(onSale.id));
    assert.ok(row, 'a listing on sale is in the answer');
    assert.equal(row.published, true);
    assert.ok(row.price !== undefined, 'with its price');
    assert.ok(row.stockAvailability, 'its stock availability');
    assert.ok(Array.isArray(row.categories), 'its categories');
    assert.ok(Array.isArray(row.attributes), 'and its attributes');
    assert.equal(answer.data.products.some((p) => Number(p.id) === Number(draft.id)), false,
      'a draft is not in the answer of a client that may read only published listings');

    // changed since: a listing not touched since tomorrow is left out
    const tomorrow = new Date(Date.now() + 86400000).toISOString();
    const since = await catalogueApiAsync({
      token: reader, resource: 'products.read', query: { changedSince: tomorrow }, storeId: 1,
    });
    assert.equal(since.data.products.length, 0);

    // the staff scope adds the unpublished listings
    const staffToken = token('staff');
    await registerApiClientAsync({
      name: `Staff reader ${n}`,
      token: staffToken,
      scopes: [API_SCOPES.read, API_SCOPES.readUnpublished],
      storeIds: [1],
      customer: await adminAsync(),
    });
    const withDrafts = await catalogueApiAsync({
      token: staffToken, resource: 'products.read', query: { showUnpublished: true }, storeId: 1,
    });
    assert.equal(withDrafts.ok, true, withDrafts.message);
    assert.equal(withDrafts.includedUnpublished, true);
    assert.ok(withDrafts.data.products.some((p) => Number(p.id) === Number(draft.id)),
      'a client that holds products.read.unpublished sees the drafts');
  });

  test('AC-CAT-011-01-02', async () => {
    const reader = token('store-limited');
    await registerApiClientAsync({
      name: `Store 1 reader ${n}`,
      token: reader,
      scopes: [API_SCOPES.read],
      storeIds: [1],
      customer: await adminAsync(),
    });
    const before = (await apiCallsAsync()).length;

    const noToken = await catalogueApiAsync({ token: null, resource: 'products.read', storeId: 1 });
    assert.equal(noToken.ok, false);
    assert.equal(noToken.status, 401);
    assert.equal(noToken.data, null);
    assert.ok(noToken.logged, 'and the refusal is logged');

    const wrongToken = await catalogueApiAsync({ token: 'not-a-token', resource: 'products.read', storeId: 1 });
    assert.equal(wrongToken.status, 401);

    const outsideScope = await catalogueApiAsync({
      token: reader, resource: 'products.write', body: { product: { name: 'Nope' } }, storeId: 1,
    });
    assert.equal(outsideScope.status, 403);
    assert.equal(outsideScope.rule, 'BR-INT-002');
    assert.equal(outsideScope.data, null);

    const outsideStore = await catalogueApiAsync({
      token: reader, resource: 'products.read', storeId: 2,
    });
    assert.equal(outsideStore.status, 403);
    assert.match(outsideStore.message, /store 2/);

    const logged = await apiCallsAsync();
    assert.equal(logged.length, before + 4, 'every refusal is written down');
    assert.deepEqual(logged.slice(-4).map((c) => c.status), [401, 401, 403, 403]);
  });

  test('AC-CAT-011-01-03', async () => {
    const limited = token('limited');
    const other = token('other');
    await registerApiClientAsync({
      name: `Limited client ${n}`,
      token: limited,
      scopes: [API_SCOPES.read],
      storeIds: [1],
      rateLimit: 2,
      windowSeconds: 60,
      customer: await adminAsync(),
    });
    await registerApiClientAsync({
      name: `Other client ${n}`,
      token: other,
      scopes: [API_SCOPES.read],
      storeIds: [1],
      rateLimit: 2,
      windowSeconds: 60,
      customer: await adminAsync(),
    });
    const first = await catalogueApiAsync({ token: limited, resource: 'products.read', storeId: 1 });
    assert.equal(first.status, 200);
    const second = await catalogueApiAsync({ token: limited, resource: 'products.read', storeId: 1 });
    assert.equal(second.status, 200);
    const third = await catalogueApiAsync({ token: limited, resource: 'products.read', storeId: 1 });
    assert.equal(third.ok, false);
    assert.equal(third.status, 429);
    assert.equal(third.rule, 'BR-INT-004');
    assert.equal(third.limit.limit, 2);
    // another client is not affected
    const elsewhere = await catalogueApiAsync({ token: other, resource: 'products.read', storeId: 1 });
    assert.equal(elsewhere.status, 200, 'the limit is per client');
  });

  test('AC-CAT-011-01-04', async () => {
    const reader = token('versions');
    await registerApiClientAsync({
      name: `Version client ${n}`,
      token: reader,
      scopes: [API_SCOPES.read],
      storeIds: [1],
      customer: await adminAsync(),
    });
    const v1 = await catalogueApiAsync({ token: reader, version: 'v1', resource: 'products.read', storeId: 1 });
    assert.equal(v1.status, 200);
    assert.equal(v1.version, 'v1');
    assert.equal(v1.deprecation, null, 'a version with no retirement date announces nothing');

    // a version that was never published is not answered
    const v2 = await catalogueApiAsync({ token: reader, version: 'v2', resource: 'products.read', storeId: 1 });
    assert.equal(v2.ok, false);
    assert.equal(v2.status, 410);
    assert.equal(v2.rule, 'BR-INT-003');

    // inside the deprecation window v1 keeps answering and names its retirement date
    const announced = await withSettingsAsync({
      'cat.api.v1.retirementdate': new Date(Date.now() + 90 * 86400000).toISOString(),
    }, () => catalogueApiAsync({
      token: reader, version: 'v1', resource: 'products.read', storeId: 1,
    }));
    assert.equal(announced.status, 200, 'v1 keeps answering for the deprecation window');
    assert.ok(announced.deprecation.retirementDate, 'and every answer names the retirement date');

    // after it, v1 is gone
    const retired = await withSettingsAsync({
      'cat.api.v1.retirementdate': new Date(Date.now() - 86400000).toISOString(),
    }, () => catalogueApiAsync({
      token: reader, version: 'v1', resource: 'products.read', storeId: 1,
    }));
    assert.equal(retired.status, 410);
    assert.match(retired.message, /retired/);
  });

  test('AC-CAT-011-02-01', async () => {
    const writer = token('writer');
    await registerApiClientAsync({
      name: `ERP client ${n}`,
      token: writer,
      scopes: [API_SCOPES.read, API_SCOPES.write],
      storeIds: [1],
      customer: await adminAsync(),
    });
    // a scope outside the catalogue cannot be granted at all (BR-INT-006)
    const outside = await registerApiClientAsync({
      name: `Bad scope client ${n}`,
      token: token('bad'),
      scopes: ['products.delete'],
      customer: await adminAsync(),
    });
    assert.equal(outside.ok, false);
    assert.equal(outside.rule, 'BR-INT-006');
    assert.equal(outside.nothingCreated, true);

    const created = await catalogueApiAsync({
      token: writer,
      resource: 'products.write',
      body: {
        product: {
          name: `ERP product ${n}`,
          fullDescription: 'Maintained in the ERP.',
          price: 42,
          stockQuantity: 7,
          published: true,
        },
      },
      storeId: 1,
    });
    assert.equal(created.ok, true, created.message);
    assert.equal(created.status, 201);
    assert.equal(created.through, 'IProductService (PRD-CAT-002)');
    assert.equal(created.data.product.published, false, 'the API never sets Published');
    assert.equal(created.listingState, LISTING_STATE.Draft, 'a new product is Draft');
    assert.equal(created.rule, 'BR-CAT-005');
    const stored = await repository('Product').getByIdAsync(Number(created.data.product.id));
    assert.equal(stored.published, false);
    assert.equal((await listingStateAsync(stored.id)).state, LISTING_STATE.Draft);

    // and an update goes the same way: the lifecycle decides what is published, not the API
    const updated = await catalogueApiAsync({
      token: writer,
      resource: 'products.write',
      body: { product: { id: stored.id, price: 44, published: true } },
      storeId: 1,
    });
    assert.equal(updated.ok, true, updated.message);
    assert.equal(updated.status, 200);
    assert.equal(updated.data.product.published, false);
    const after = await repository('Product').getByIdAsync(Number(stored.id));
    assert.equal(after.price, 44, 'the change the ERP asked for is saved');
    assert.equal(after.published, false);
  });
});
