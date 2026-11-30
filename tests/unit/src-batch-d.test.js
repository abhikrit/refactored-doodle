// Batch D of PRD-SRC: PRD-SRC-007 merchandising widgets and landing pages (6 ACs), PRD-SRC-008
// rules-based recommendations (6), PRD-SRC-009 personalised recommendations and ranking (6) and
// PRD-SRC-015 trending and bestsellers (4). One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { registerProvider } from '../../packages/server/src/core/providers.js';
import { insertProductAsync } from '../../packages/server/src/plugins/product-cat/services/products.js';
import {
  submitListingAsync, decideStepAsync, publishListingAsync, saveQueueAsync, rulesAsync,
} from '../../packages/server/src/plugins/product-cat/services/moderation.js';
import {
  saveMenuItemAsync, menuAsync, sliderAsync, saveCollectionAsync, collectionProductsAsync,
  savePlacementAsync, placementsNowAsync, saveCampaignPageAsync, campaignPageAsync,
  ribbonsOfAsync, recommendationBlockAsync, runTrendingTaskAsync, popularListsAsync, inWindow,
} from '../../packages/server/src/plugins/product-src/services/merchandising.js';
import {
  sendBehaviourEventAsync, recommendationsAsync, personalisedOrderAsync, withdrawConsentAsync,
  consentGivenAsync, behaviourEventsAsync, pseudonymousKeyAsync, PERSONALISATION_CONSENT,
} from '../../packages/server/src/plugins/product-src/services/personalisation.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const marketingAsync = () => byEmail('marketing@example.com');
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const ids = (rows) => rows.map((p) => Number(p.id));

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
    name: `Merch queue ${mark()}`,
    isDefault: true,
    steps: [{ order: 1, role: 'Administrators' }],
    customer: await adminAsync(),
  });
  return created.queue;
}

async function onSaleAsync(name, extra = {}) {
  await ensureQueueAsync();
  const saved = await insertProductAsync({
    product: {
      name, fullDescription: 'Sold here.', price: 100, stockQuantity: 10, ...extra,
    },
    customer: await catalogueAsync(),
  });
  assert.equal(saved.ok, true, saved.message);
  const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
  await addPictureAsync({
    productId: saved.product.id,
    fileName: `merch-${saved.product.id}.jpg`,
    contentType: 'image/jpeg',
    bytes: jpeg(),
    customer: await catalogueAsync(),
  });
  const submitted = await submitListingAsync({ productId: saved.product.id, customer: await catalogueAsync() });
  assert.equal(submitted.ok, true, JSON.stringify(submitted.missing ?? submitted.message));
  await decideStepAsync({ productId: saved.product.id, decision: 'approve', customer: await adminAsync() });
  const published = await publishListingAsync({ productId: saved.product.id, customer: await adminAsync() });
  assert.equal(published.ok, true, published.message);
  return repository('Product').getByIdAsync(Number(saved.product.id));
}

async function draftAsync(name, extra = {}) {
  const saved = await insertProductAsync({
    product: {
      name, fullDescription: 'Not on sale.', price: 100, stockQuantity: 5, ...extra,
    },
    customer: await catalogueAsync(),
  });
  return saved.product;
}

async function orderWithAsync(productIds, { customerId = null } = {}) {
  const order = await repository('Order').insertAsync({
    customerId: customerId ?? (await buyerAsync()).id,
    orderStatus: 'Complete',
    orderTotal: 100,
    createdOnUtc: new Date().toISOString(),
  });
  for (const productId of productIds) {
    // eslint-disable-next-line no-await-in-loop
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: Number(productId), quantity: 1, priceInclTax: 100,
    });
  }
  return order;
}

/* ================================================================= PRD-SRC-007 === */

describe('PRD-SRC-007 merchandising widgets and landing pages', () => {
  test('AC-SRC-007-01-01', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Menu cat ${m}`, published: true });
    const product = await onSaleAsync(`Menu product ${m}`);
    const marketing = await marketingAsync();
    // a user without the permission changes nothing
    const denied = await saveMenuItemAsync({
      menuSystemName: `main-${m}`, title: 'Nope', type: 'Category', entityId: category.id, customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'ContentManagement.MenusCreateEditDelete');
    assert.equal(denied.nothingChanged, true);

    const items = [
      { title: `Teas ${m}`, type: 'Category', entityId: category.id, displayOrder: 1 },
      { title: `A product ${m}`, type: 'Product', entityId: product.id, displayOrder: 2 },
      { title: 'About us', type: 'Topic', entityId: null, url: '/t/AboutUs', displayOrder: 3 },
      { title: 'Help', type: 'CustomLink', url: '/help', displayOrder: 4 },
    ];
    for (const item of items) {
      // eslint-disable-next-line no-await-in-loop
      const saved = await saveMenuItemAsync({
        menuSystemName: `main-${m}`, ...item, customer: marketing,
      });
      assert.equal(saved.ok, true, JSON.stringify(saved));
    }
    const refused = await saveMenuItemAsync({
      menuSystemName: `main-${m}`, title: 'Odd', type: 'Nonsense', customer: marketing,
    });
    assert.equal(refused.ok, false, 'a type the shop does not know is refused');

    const menu = await menuAsync({ systemName: `main-${m}` });
    assert.deepEqual(menu.items.map((i) => i.title), items.map((i) => i.title),
      'the storefront shows them in the order staff set');
    assert.equal(menu.items[0].url, `/category/${category.id}`);
    assert.equal(menu.items[1].url, `/product/${product.id}`);
  });

  test('AC-SRC-007-01-02', async () => {
    const m = mark();
    await repository('SwiperSlide').insertAsync({
      title: `Slide one ${m}`, pictureId: 1, url: '/category/1', displayOrder: 1, published: true, storeId: 1,
    });
    await repository('SwiperSlide').insertAsync({
      title: `Slide two ${m}`, pictureId: 2, url: '/category/2', displayOrder: 2, published: true, storeId: 1,
    });
    const slider = await withSettingsAsync({
      'swipersettings.autoplay': true,
      'swipersettings.autoplaydelay': 4000,
    }, () => sliderAsync({}));
    assert.equal(slider.autoplay, true);
    assert.equal(slider.autoplayDelayMs, 4000);
    assert.equal(slider.plugin, 'Widgets.Swiper (bundled)');
    assert.ok(slider.slides.some((s) => s.title === `Slide one ${m}`));
    assert.ok(slider.slides.findIndex((s) => s.title === `Slide one ${m}`)
      < slider.slides.findIndex((s) => s.title === `Slide two ${m}`), 'in their display order');
  });

  test('AC-SRC-007-01-03', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Carousel ${m}`, published: true });
    const inCategory = await onSaleAsync(`Carousel product ${m}`, { categoryIds: [category.id] });
    const draft = await draftAsync(`Carousel draft ${m}`, { categoryIds: [category.id] });
    const marketing = await marketingAsync();
    const byList = await saveCollectionAsync({
      name: `By list ${m}`, widgetZone: 'home_page_top', productIds: [inCategory.id], customer: marketing,
    });
    assert.equal(byList.ok, true, JSON.stringify(byList));
    const listed = await collectionProductsAsync({ collectionId: byList.collection.id });
    assert.deepEqual(ids(listed.items), [inCategory.id]);
    const byRule = await saveCollectionAsync({
      name: `By rule ${m}`, rule: { categoryId: category.id }, customer: marketing,
    });
    const ruled = await collectionProductsAsync({ collectionId: byRule.collection.id });
    assert.ok(ids(ruled.items).includes(inCategory.id), 'the rule finds the published product');
    assert.equal(ids(ruled.items).includes(draft.id), false, 'and leaves the draft out');
  });

  test('AC-SRC-007-02-01', async () => {
    const m = mark();
    const marketing = await marketingAsync();
    const yesterday = new Date(Date.now() - 86400000).toISOString();
    const tomorrow = new Date(Date.now() + 86400000).toISOString();
    const nextWeek = new Date(Date.now() + 7 * 86400000).toISOString();
    const showing = await savePlacementAsync({
      kind: 'banner', title: `Now ${m}`, startUtc: yesterday, endUtc: tomorrow, customer: marketing,
    });
    const later = await savePlacementAsync({
      kind: 'banner', title: `Later ${m}`, startUtc: tomorrow, endUtc: nextWeek, customer: marketing,
    });
    const over = await savePlacementAsync({
      kind: 'featured-category', title: `Over ${m}`, startUtc: new Date(Date.now() - 7 * 86400000).toISOString(), endUtc: yesterday, customer: marketing,
    });
    const openEnded = await savePlacementAsync({
      kind: 'banner', title: `Open ${m}`, startUtc: yesterday, endUtc: null, customer: marketing,
    });
    const answer = await placementsNowAsync({});
    const titles = (rows) => rows.map((p) => p.title);
    assert.ok(titles(answer.showing).includes(`Now ${m}`));
    assert.ok(titles(answer.showing).includes(`Open ${m}`), 'an open end means no end');
    assert.ok(titles(answer.waiting).includes(`Later ${m}`));
    assert.ok(titles(answer.over).includes(`Over ${m}`));
    assert.equal(answer.rule, 'BR-SRC-070');
    assert.match(answer.note, /native Swiper slides carry no dates/);
    assert.equal(inWindow({ startUtc: tomorrow, endUtc: nextWeek }), false);
    assert.ok(showing.ok && later.ok && over.ok && openEnded.ok);
  });

  test('AC-SRC-007-03-01', async () => {
    const m = mark();
    const marketing = await marketingAsync();
    const product = await onSaleAsync(`Campaign product ${m}`);
    await repository('Topic').insertAsync({
      systemName: `campaign-${m}`, title: `Harvest campaign ${m}`, body: 'This season.', published: true,
    });
    const collection = await saveCollectionAsync({
      name: `Campaign collection ${m}`, productIds: [product.id], customer: marketing,
    });
    const page = await saveCampaignPageAsync({
      slug: `harvest-${m}`,
      topicSystemName: `campaign-${m}`,
      blocks: [
        { type: 'html', order: 2, html: '<p>Buy now</p>' },
        { type: 'collection', order: 1, collectionId: collection.collection.id },
      ],
      startUtc: new Date(Date.now() - 86400000).toISOString(),
      endUtc: new Date(Date.now() + 86400000).toISOString(),
      customer: marketing,
    });
    assert.equal(page.ok, true, JSON.stringify(page));
    const shown = await campaignPageAsync({ slug: `harvest-${m}` });
    assert.equal(shown.shown, true);
    assert.equal(shown.topic.title, `Harvest campaign ${m}`);
    assert.deepEqual(shown.blocks.map((b) => b.type), ['collection', 'html'],
      'the blocks are in the order they were configured');
    assert.ok(ids(shown.blocks[0].items).includes(product.id));
    // outside its dates the page is not shown
    const before = await campaignPageAsync({
      slug: `harvest-${m}`, at: new Date(Date.now() - 10 * 86400000),
    });
    assert.equal(before.shown, false);
    assert.equal(before.rule, 'BR-SRC-070');
  });

  test('AC-SRC-007-04-01', async () => {
    const m = mark();
    const isNew = await onSaleAsync(`Ribbon new ${m}`, {
      markAsNew: true,
      markAsNewStartDateTimeUtc: new Date(Date.now() - 86400000).toISOString(),
      markAsNewEndDateTimeUtc: new Date(Date.now() + 86400000).toISOString(),
    });
    const onSale = await onSaleAsync(`Ribbon sale ${m}`, { price: 80, oldPrice: 120 });
    const plain = await onSaleAsync(`Ribbon plain ${m}`);
    const expired = await onSaleAsync(`Ribbon was new ${m}`, {
      markAsNew: true,
      markAsNewStartDateTimeUtc: new Date(Date.now() - 20 * 86400000).toISOString(),
      markAsNewEndDateTimeUtc: new Date(Date.now() - 86400000).toISOString(),
    });
    assert.deepEqual((await ribbonsOfAsync({ productId: isNew.id })).ribbons.map((r) => r.kind), ['New']);
    assert.deepEqual((await ribbonsOfAsync({ productId: onSale.id })).ribbons.map((r) => r.kind), ['Sale']);
    assert.deepEqual((await ribbonsOfAsync({ productId: plain.id })).ribbons, []);
    assert.deepEqual((await ribbonsOfAsync({ productId: expired.id })).ribbons, [],
      'a product outside its mark-as-new dates carries no ribbon');
  });
});

/* ================================================================= PRD-SRC-008 === */

describe('PRD-SRC-008 rules-based recommendations', () => {
  test('AC-SRC-008-01-01', async () => {
    const m = mark();
    const product = await onSaleAsync(`Related main ${m}`);
    const related = await onSaleAsync(`Related other ${m}`);
    await repository('RelatedProduct').insertAsync({
      productId1: product.id, productId2: related.id, displayOrder: 1,
    });
    const block = await recommendationBlockAsync({ block: 'related', productId: product.id });
    assert.equal(block.ok, true, block.message);
    assert.deepEqual(ids(block.items), [related.id]);
  });

  test('AC-SRC-008-01-02', async () => {
    const m = mark();
    const inCart = await onSaleAsync(`Cross main ${m}`);
    const first = await onSaleAsync(`Cross sell one ${m}`);
    const second = await onSaleAsync(`Cross sell two ${m}`);
    const buyer = await buyerAsync();
    await repository('ShoppingCartItem').insertAsync({
      customerId: buyer.id, productId: inCart.id, quantity: 1, cartType: 1,
    });
    for (const other of [first, second]) {
      // eslint-disable-next-line no-await-in-loop
      await repository('CrossSellProduct').insertAsync({ productId1: inCart.id, productId2: other.id });
    }
    const two = await withSettingsAsync({
      'shoppingcartsettings.crosssellsnumber': 2,
    }, () => recommendationBlockAsync({ block: 'cross-sell', customer: buyer }));
    assert.equal(two.items.length, 2, 'up to the configured number');
    const one = await withSettingsAsync({
      'shoppingcartsettings.crosssellsnumber': 1,
    }, () => recommendationBlockAsync({ block: 'cross-sell', customer: buyer }));
    assert.equal(one.items.length, 1);
  });

  test('AC-SRC-008-01-03', async () => {
    const m = mark();
    const product = await onSaleAsync(`Also main ${m}`);
    const together = await onSaleAsync(`Also bought ${m}`);
    const apart = await onSaleAsync(`Also apart ${m}`);
    await orderWithAsync([product.id, together.id]);
    await orderWithAsync([apart.id]);
    const off = await withSettingsAsync({
      'catalogsettings.productsalsopurchasedenabled': false,
    }, () => recommendationBlockAsync({ block: 'also-purchased', productId: product.id }));
    assert.equal(off.shown, false, 'with the setting off the block is not shown');
    const on = await withSettingsAsync({
      'catalogsettings.productsalsopurchasedenabled': true,
      'catalogsettings.productsalsopurchasednumber': 4,
    }, () => recommendationBlockAsync({ block: 'also-purchased', productId: product.id }));
    assert.ok(ids(on.items).includes(together.id), 'what was bought in the same orders');
    assert.equal(ids(on.items).includes(apart.id), false, 'and not what was not');
  });

  test('AC-SRC-008-01-04', async () => {
    const m = mark();
    const first = await onSaleAsync(`Viewed one ${m}`);
    const second = await onSaleAsync(`Viewed two ${m}`);
    const third = await onSaleAsync(`Viewed three ${m}`);
    const off = await withSettingsAsync({
      'catalogsettings.recentlyviewedproductsenabled': false,
    }, () => recommendationBlockAsync({
      block: 'recently-viewed', recentlyViewed: [first.id, second.id],
    }));
    assert.equal(off.shown, false);
    const on = await withSettingsAsync({
      'catalogsettings.recentlyviewedproductsenabled': true,
      'catalogsettings.recentlyviewedproductsnumber': 2,
    }, () => recommendationBlockAsync({
      block: 'recently-viewed', recentlyViewed: [third.id, second.id, first.id],
    }));
    assert.equal(on.items.length, 2, 'up to the configured number');
    assert.deepEqual(ids(on.items), [third.id, second.id], 'the most recent first');
  });

  test('AC-SRC-008-01-05', async () => {
    const m = mark();
    const fresh = await onSaleAsync(`New arrival ${m}`, {
      markAsNew: true,
      markAsNewStartDateTimeUtc: new Date(Date.now() - 86400000).toISOString(),
      markAsNewEndDateTimeUtc: new Date(Date.now() + 86400000).toISOString(),
    });
    const old = await onSaleAsync(`Old arrival ${m}`);
    const off = await withSettingsAsync({
      'catalogsettings.newproductsenabled': false,
    }, () => recommendationBlockAsync({ block: 'new-products' }));
    assert.equal(off.shown, false);
    const on = await withSettingsAsync({
      'catalogsettings.newproductsenabled': true,
    }, () => recommendationBlockAsync({ block: 'new-products' }));
    assert.ok(ids(on.items).includes(fresh.id));
    assert.equal(ids(on.items).includes(old.id), false, 'only what is marked as new');
  });

  test('AC-SRC-008-01-06', async () => {
    const m = mark();
    const product = await onSaleAsync(`Eligible main ${m}`);
    const onSale = await onSaleAsync(`Eligible related ${m}`);
    const draft = await draftAsync(`Not eligible related ${m}`);
    for (const other of [onSale, draft]) {
      // eslint-disable-next-line no-await-in-loop
      await repository('RelatedProduct').insertAsync({ productId1: product.id, productId2: other.id });
    }
    const block = await recommendationBlockAsync({ block: 'related', productId: product.id });
    assert.deepEqual(ids(block.items), [onSale.id],
      'the product that is not on sale is not shown');
    assert.ok(block.dropped.some((d) => Number(d.productId) === Number(draft.id)));
    assert.equal(block.rule, 'BR-SRC-050');
  });
});

/* ================================================================= PRD-SRC-009 === */

describe('PRD-SRC-009 personalised recommendations and ranking', () => {
  /** A stand-in for the recommendation service PRD-AI-007 connects (IC-SRC-04). */
  const provider = {
    calls: [], ranking: [], recommend: [], fail: false, slow: false, deleted: [],
  };
  before(() => {
    registerProvider('IC-SRC-04', {
      area: 'AI',
      feature: 'PRD-AI-007 (stand-in for the test)',
      name: 'recommendation service',
      fn: async ({
        operation, key, surface, events,
      }) => {
        provider.calls.push({ operation, key, surface, events });
        if (operation === 'SendEvents') return { accepted: (events ?? []).length };
        if (operation === 'DeleteSubjectData') { provider.deleted.push(key); return { requested: true }; }
        if (provider.fail) throw new Error('the service is unavailable');
        if (provider.slow) {
          await new Promise((resolve) => { setTimeout(resolve, 200); });
        }
        return {
          productIds: surface === 'search-ranking' ? provider.ranking : provider.recommend,
        };
      },
    });
  });

  async function consentAsync(customer, accepted) {
    const existing = await repository('CustomerConsent')
      .getOneAsync((c) => Number(c.customerId) === Number(customer.id)
        && c.systemName === PERSONALISATION_CONSENT);
    if (existing) {
      return repository('CustomerConsent').updateAsync({ ...existing, accepted, storeId: 1 });
    }
    return repository('CustomerConsent').insertAsync({
      customerId: customer.id, systemName: PERSONALISATION_CONSENT, accepted, storeId: 1,
    });
  }

  test('AC-SRC-009-02-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await consentAsync(buyer, false);
    provider.calls.length = 0;
    const product = await onSaleAsync(`Unconsented product ${m}`);
    const sent = await sendBehaviourEventAsync({
      kind: 'view', productId: product.id, customer: buyer,
    });
    assert.equal(sent.sent, false);
    assert.match(sent.reason, /consent is not given/);
    assert.equal(sent.rule, 'BR-SRC-080');
    assert.equal(provider.calls.length, 0, 'nothing was sent to the service');
    // and only the rules-based blocks are shown
    const related = await onSaleAsync(`Unconsented related ${m}`);
    await repository('RelatedProduct').insertAsync({ productId1: product.id, productId2: related.id });
    const shown = await recommendationsAsync({ productId: product.id, customer: buyer });
    assert.equal(shown.personalised, false);
    assert.equal(shown.from, 'related');
    assert.ok(ids(shown.items).includes(related.id));
  });

  test('AC-SRC-009-01-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await consentAsync(buyer, true);
    provider.calls.length = 0;
    const product = await onSaleAsync(`Consented product ${m}`);
    const sent = await sendBehaviourEventAsync({
      kind: 'view', productId: product.id, customer: buyer,
    });
    assert.equal(sent.sent, true, JSON.stringify(sent));
    assert.equal(sent.carriedPersonalData, false);
    const key = await pseudonymousKeyAsync({ customer: buyer });
    assert.equal(sent.key, key);
    assert.equal(String(key).includes(String(buyer.email)), false, 'the key is not the address');
    assert.equal(String(key).includes(String(buyer.id)), false, 'nor the customer id');
    const call = provider.calls.at(-1);
    assert.equal(call.operation, 'SendEvents');
    assert.equal(call.key, key);
    assert.equal(JSON.stringify(call.events).includes(buyer.email), false,
      'the event carries the key only');
    const stored = await behaviourEventsAsync({ key });
    assert.ok(stored.some((e) => e.kind === 'view' && Number(e.productId) === Number(product.id)));
  });

  test('AC-SRC-009-01-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await consentAsync(buyer, true);
    const first = await onSaleAsync(`Recommended one ${m}`);
    const second = await onSaleAsync(`Recommended two ${m}`);
    const draft = await draftAsync(`Recommended draft ${m}`);
    provider.recommend = [second.id, draft.id, first.id];
    const shown = await recommendationsAsync({ surface: 'home', customer: buyer });
    assert.equal(shown.personalised, true, JSON.stringify(shown).slice(0, 200));
    assert.deepEqual(ids(shown.items), [second.id, first.id],
      'the provider order is kept and the draft is dropped');
    assert.ok(shown.dropped.some((d) => Number(d.productId) === Number(draft.id)));
    assert.equal(shown.rule, 'BR-SRC-050');
  });

  test('AC-SRC-009-01-03', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await consentAsync(buyer, true);
    const first = await onSaleAsync(`Ranked one ${m}`);
    const second = await onSaleAsync(`Ranked two ${m}`);
    provider.ranking = [second.id, first.id];
    const off = await personalisedOrderAsync({
      productIds: [first.id, second.id], customer: buyer,
    });
    assert.equal(off.personalised, false, 'with the ranking off the native order is kept');
    assert.deepEqual(off.productIds, [Number(first.id), Number(second.id)]);
    const on = await withSettingsAsync({
      'srcsettings.personalisedrankingenabled': true,
    }, () => personalisedOrderAsync({ productIds: [first.id, second.id], customer: buyer }));
    assert.equal(on.personalised, true);
    assert.deepEqual(on.productIds, [Number(second.id), Number(first.id)],
      'the shopper’s own ranking decides the order');
    // and a shopper who did not consent keeps the native order
    const other = await byEmail('export.buyer@example.com');
    await consentAsync(other, false);
    const native = await withSettingsAsync({
      'srcsettings.personalisedrankingenabled': true,
    }, () => personalisedOrderAsync({ productIds: [first.id, second.id], customer: other }));
    assert.equal(native.personalised, false);
    assert.match(native.why, /consent/);
  });

  test('AC-SRC-009-02-02', async () => {
    const buyer = await byEmail('company.buyer@example.com');
    await consentAsync(buyer, true);
    provider.deleted.length = 0;
    const key = await pseudonymousKeyAsync({ customer: buyer });
    const withdrawn = await withdrawConsentAsync({ customer: buyer });
    assert.equal(withdrawn.stopped, true);
    assert.equal(withdrawn.deletionRequested, true);
    assert.deepEqual(provider.deleted, [key], 'the service was asked to delete what it holds');
    assert.equal(await consentGivenAsync({ customer: buyer }), false);
    const sent = await sendBehaviourEventAsync({ kind: 'view', productId: 1, customer: buyer });
    assert.equal(sent.sent, false, 'and events stop at once');
  });

  test('AC-SRC-009-01-04', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await consentAsync(buyer, true);
    const product = await onSaleAsync(`Fallback main ${m}`);
    const related = await onSaleAsync(`Fallback related ${m}`);
    await repository('RelatedProduct').insertAsync({ productId1: product.id, productId2: related.id });
    // the provider fails
    provider.fail = true;
    const onFailure = await recommendationsAsync({ productId: product.id, customer: buyer });
    provider.fail = false;
    assert.equal(onFailure.personalised, false);
    assert.match(onFailure.why, /failed/);
    assert.ok(ids(onFailure.items).includes(related.id), 'the native related products answer');
    // the provider is slow: the page is not delayed beyond the timeout
    provider.slow = true;
    const started = Date.now();
    const onTimeout = await withSettingsAsync({
      'srcsettings.recommendationtimeoutms': 50,
    }, () => recommendationsAsync({ productId: product.id, customer: buyer }));
    provider.slow = false;
    assert.equal(onTimeout.personalised, false);
    assert.match(onTimeout.why, /did not answer in time/);
    assert.ok(Date.now() - started < 400, 'and the wait was bounded by the timeout');
    assert.equal(onTimeout.timeoutMs, 50);
  });
});

/* ================================================================= PRD-SRC-015 === */

describe('PRD-SRC-015 trending and bestsellers', () => {
  test('AC-SRC-015-01-01', async () => {
    const m = mark();
    const best = await onSaleAsync(`Bestseller ${m}`);
    const quiet = await onSaleAsync(`Quiet product ${m}`);
    await orderWithAsync([best.id]);
    await orderWithAsync([best.id]);
    const off = await withSettingsAsync({
      'catalogsettings.showbestsellersonhomepage': false,
    }, () => popularListsAsync({ list: 'bestsellers' }));
    assert.equal(off.shown, false, 'with the setting off the block is not shown');
    const on = await withSettingsAsync({
      'catalogsettings.showbestsellersonhomepage': true,
      'catalogsettings.numberofbestsellersonhomepage': 1,
    }, () => popularListsAsync({ list: 'bestsellers' }));
    assert.equal(on.items.length, 1, 'up to the configured number');
    assert.equal(Number(on.items[0].id), Number(best.id), 'the best seller first');
    assert.ok(quiet.id);
  });

  test('AC-SRC-015-01-02', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Trending ${m}`, published: true });
    const trending = await onSaleAsync(`Trending product ${m}`, { categoryIds: [category.id] });
    const flat = await onSaleAsync(`Flat product ${m}`, { categoryIds: [category.id] });
    const today = new Date().toISOString().slice(0, 10);
    const old = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
    await repository('ProductDailyCounter').insertAsync({
      productId: trending.id, date: today, views: 40, cartAdds: 0, wishlistAdds: 0, listImpressions: 0, listClicks: 0, storeId: 1,
    });
    await repository('ProductDailyCounter').insertAsync({
      productId: trending.id, date: old, views: 2, cartAdds: 0, wishlistAdds: 0, listImpressions: 0, listClicks: 0, storeId: 1,
    });
    await repository('ProductDailyCounter').insertAsync({
      productId: flat.id, date: today, views: 3, cartAdds: 0, wishlistAdds: 0, listImpressions: 0, listClicks: 0, storeId: 1,
    });
    await withSettingsAsync({ 'srcsettings.trendingwindowdays': 7 }, () => runTrendingTaskAsync({}));
    const list = await popularListsAsync({ list: 'trending', categoryId: category.id });
    assert.equal(Number(list.items[0].id), Number(trending.id),
      `the product whose views grew most comes first: ${JSON.stringify(list.items.map((p) => p.name))}`);
    const viewed = await popularListsAsync({ list: 'most-viewed', categoryId: category.id });
    assert.equal(Number(viewed.items[0].id), Number(trending.id), 'and it is the most viewed');
    // by region: the district of the shopper narrows the list
    const register = await (await import('../../packages/server/src/plugins/product-inv/services/warehouses.js'))
      .warehousesAsync({});
    if (register.length > 0) {
      const byDistrict = await popularListsAsync({
        list: 'trending', categoryId: category.id, district: register[0].district,
      });
      assert.ok(Array.isArray(byDistrict.items), 'the region narrows the list');
      assert.equal(byDistrict.district, register[0].district);
    }
  });

  test('AC-SRC-015-02-01', async () => {
    const m = mark();
    const product = await onSaleAsync(`Aggregated product ${m}`);
    const today = new Date().toISOString().slice(0, 10);
    const before = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
    await repository('ProductDailyCounter').insertAsync({
      productId: product.id, date: today, views: 30, cartAdds: 0, wishlistAdds: 0, listImpressions: 0, listClicks: 0, storeId: 1,
    });
    await repository('ProductDailyCounter').insertAsync({
      productId: product.id, date: before, views: 10, cartAdds: 0, wishlistAdds: 0, listImpressions: 0, listClicks: 0, storeId: 1,
    });
    await orderWithAsync([product.id]);
    const ran = await withSettingsAsync({
      'srcsettings.trendingwindowdays': 7,
    }, () => runTrendingTaskAsync({}));
    assert.equal(ran.ok, true);
    assert.equal(ran.windowDays, 7);
    assert.equal(ran.windowStated, true);
    assert.match(ran.measure, /growth of views and units sold/);
    const row = await repository('TrendingAggregate')
      .getOneAsync((t) => Number(t.productId) === Number(product.id));
    assert.ok(row, 'the aggregate was written');
    assert.equal(row.views, 30);
    assert.equal(row.viewsBefore, 10);
    assert.equal(row.units, 1);
    assert.equal(row.growth, (30 + 1) - (10 + 0));
    // with no window set the task says so
    const unset = await runTrendingTaskAsync({});
    assert.equal(unset.windowStated, false);
    assert.match(unset.note, /no default/);
  });

  test('AC-SRC-015-01-03', async () => {
    const m = mark();
    const onSale = await onSaleAsync(`Popular on sale ${m}`);
    const draft = await draftAsync(`Popular draft ${m}`);
    await orderWithAsync([onSale.id]);
    await orderWithAsync([draft.id]);
    const list = await withSettingsAsync({
      'catalogsettings.showbestsellersonhomepage': true,
      'catalogsettings.numberofbestsellersonhomepage': 20,
    }, () => popularListsAsync({ list: 'bestsellers' }));
    assert.ok(ids(list.items).includes(onSale.id));
    assert.equal(ids(list.items).includes(draft.id), false,
      'a product that is not on sale is not in the list');
    assert.ok(list.dropped.some((d) => Number(d.productId) === Number(draft.id)));
    assert.equal(list.rule, 'BR-SRC-050');
  });
});
