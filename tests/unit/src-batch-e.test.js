// Batch E of PRD-SRC: PRD-SRC-010 the wish list (4 ACs), PRD-SRC-011 saved searches and watch
// alerts (5), PRD-SRC-012 the search history (6, four of them withdrawn by VER-500 and checked
// against the native path that superseded them) and PRD-SRC-027 the storefront conveniences (5).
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
import { insertProductAsync } from '../../packages/server/src/plugins/product-cat/services/products.js';
import {
  submitListingAsync, decideStepAsync, publishListingAsync, saveQueueAsync, rulesAsync,
} from '../../packages/server/src/plugins/product-cat/services/moderation.js';
import { grantAsync } from '../../packages/server/src/core/permissions.js';
import { searchAsync } from '../../packages/server/src/plugins/product-src/services/engine.js';
import {
  registerEventCodesAsync, addToWishlistAsync, wishlistAsync, wishlistItemsAsync,
  emailWishlistAsync, wishlistToCartAsync, createWishlistAsync, saveSearchAsync,
  savedSearchesAsync, runSavedSearchTaskAsync, watchProductAsync, runPriceDropTaskAsync,
  subscribeBackInStockAsync, sendBackInStockAsync, stopAlertAsync, recordSearchTermAsync,
  searchHistoryAsync, deleteSearchTermAsync, popularSearchTermsAsync, eraseSearchTermsAsync,
  emailAFriendAsync, estimateOnProductPageAsync, quickViewAsync, buyNowAsync,
  previousAndNextAsync, SRC_EVENT_CODES, SRC_027_LABEL, CART_TYPE,
} from '../../packages/server/src/plugins/product-src/services/shopper.js';
import { isEventCodeRegistered } from '../../packages/server/src/plugins/product-trk/services/notifications.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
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
    name: `Shopper queue ${mark()}`,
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
    fileName: `shop-${saved.product.id}.jpg`,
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

const messagesTo = (address) => repository('NotificationMessage')
  .getAllAsync((m) => String(m.to ?? '').toLowerCase() === String(address).toLowerCase());

/* ================================================================= PRD-SRC-010 === */

describe('PRD-SRC-010 the wish list', () => {
  test('AC-SRC-010-01-01', async () => {
    const m = mark();
    const session = `wish-${m}`;
    const buyer = await buyerAsync();
    const first = await onSaleAsync(`Wished one ${m}`);
    const second = await onSaleAsync(`Wished two ${m}`);
    const off = await withSettingsAsync({
      'publicstoresettings.enablewishlist': false,
    }, () => addToWishlistAsync({ sessionId: session, productId: first.id, customer: buyer }));
    assert.equal(off.ok, false);
    assert.equal(off.enabled, false);
    assert.equal(off.permission, 'PublicStore.EnableWishlist');

    const added = await withSettingsAsync({
      'publicstoresettings.enablewishlist': true,
      'shoppingcartsettings.maximumwishlistitems': 1,
    }, () => addToWishlistAsync({ sessionId: session, productId: first.id, customer: buyer }));
    assert.equal(added.ok, true, JSON.stringify(added));
    assert.deepEqual(added.items, [Number(first.id)]);
    assert.equal(added.through, 'IShoppingCartService (PRD-CHK-003 host)');
    const refused = await withSettingsAsync({
      'publicstoresettings.enablewishlist': true,
      'shoppingcartsettings.maximumwishlistitems': 1,
    }, () => addToWishlistAsync({ sessionId: session, productId: second.id, customer: buyer }));
    assert.equal(refused.ok, false);
    assert.equal(refused.maximum, 1, 'the native maximum holds');
    // the row is the native wish-list cart item
    const rows = await wishlistItemsAsync({ sessionId: session, customer: buyer });
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0].cartType), CART_TYPE.Wishlist);
  });

  test('AC-SRC-010-01-02', async () => {
    const m = mark();
    const session = `wish-mail-${m}`;
    const buyer = await buyerAsync();
    const product = await onSaleAsync(`Shared product ${m}`);
    await withSettingsAsync({
      'publicstoresettings.enablewishlist': true,
      'shoppingcartsettings.maximumwishlistitems': 20,
    }, () => addToWishlistAsync({ sessionId: session, productId: product.id, customer: buyer }));
    const off = await withSettingsAsync({
      'shoppingcartsettings.emailwishlistenabled': false,
    }, () => emailWishlistAsync({
      sessionId: session, customer: buyer, to: 'friend@example.com',
    }));
    assert.equal(off.sent, false);
    assert.equal(off.setting, 'shoppingcartsettings.emailwishlistenabled');
    const before = (await messagesTo('friend@example.com')).length;
    const sent = await withSettingsAsync({
      'shoppingcartsettings.emailwishlistenabled': true,
    }, () => emailWishlistAsync({
      sessionId: session, customer: buyer, to: 'friend@example.com', message: 'Look at this.',
    }));
    assert.equal(sent.sent, true, JSON.stringify(sent));
    assert.equal(sent.template, 'Wishlist.EmailAFriend');
    assert.equal(sent.native, true);
    const after = await messagesTo('friend@example.com');
    assert.equal(after.length, before + 1);
    assert.equal(after.at(-1).event, 'Wishlist.EmailAFriend');
  });

  test('AC-SRC-010-01-03', async () => {
    const m = mark();
    const session = `wish-cart-${m}`;
    const buyer = await buyerAsync();
    const product = await onSaleAsync(`Moved product ${m}`);
    const added = await withSettingsAsync({
      'publicstoresettings.enablewishlist': true,
      'shoppingcartsettings.maximumwishlistitems': 20,
    }, () => addToWishlistAsync({ sessionId: session, productId: product.id, customer: buyer }));
    assert.equal(added.ok, true, JSON.stringify(added));
    const rows = await wishlistItemsAsync({ sessionId: session, customer: buyer });
    const item = rows.find((r) => Number(r.productId) === Number(product.id));
    // with the move setting off the item stays on the list
    const kept = await withSettingsAsync({
      'shoppingcartsettings.moveitemsfromwishlisttocart': false,
    }, () => wishlistToCartAsync({
      sessionId: session, itemIds: [item.id], customer: buyer,
    }));
    assert.deepEqual(kept.added, [Number(product.id)]);
    assert.deepEqual(kept.removedFromWishlist, []);
    assert.ok(kept.items.includes(Number(product.id)), 'it is still on the wish list');
    // with it on the item is removed
    const moved = await withSettingsAsync({
      'shoppingcartsettings.moveitemsfromwishlisttocart': true,
    }, () => wishlistToCartAsync({
      sessionId: session, itemIds: [item.id], customer: buyer,
    }));
    assert.deepEqual(moved.removedFromWishlist, [Number(product.id)]);
    assert.equal(moved.items.includes(Number(product.id)), false);
  });

  test('AC-SRC-010-01-04', async () => {
    const m = mark();
    const buyer = await byEmail('export.buyer@example.com');
    const off = await withSettingsAsync({
      'shoppingcartsettings.allowmultiplewishlist': false,
    }, () => createWishlistAsync({ name: `Birthday ${m}`, customer: buyer }));
    assert.equal(off.ok, false);
    assert.equal(off.setting, 'shoppingcartsettings.allowmultiplewishlist');
    const first = await withSettingsAsync({
      'shoppingcartsettings.allowmultiplewishlist': true,
      'shoppingcartsettings.maximumnumberofcustomwishlist': 2,
    }, () => createWishlistAsync({ name: `Birthday ${m}`, customer: buyer }));
    assert.equal(first.ok, true, JSON.stringify(first));
    const second = await withSettingsAsync({
      'shoppingcartsettings.allowmultiplewishlist': true,
      'shoppingcartsettings.maximumnumberofcustomwishlist': 2,
    }, () => createWishlistAsync({ name: `Office ${m}`, customer: buyer }));
    assert.equal(second.ok, true);
    const third = await withSettingsAsync({
      'shoppingcartsettings.allowmultiplewishlist': true,
      'shoppingcartsettings.maximumnumberofcustomwishlist': 2,
    }, () => createWishlistAsync({ name: `Too many ${m}`, customer: buyer }));
    assert.equal(third.ok, false);
    assert.equal(third.maximum, 2, 'the native maximum holds');
  });
});

/* ================================================================= PRD-SRC-011 === */

describe('PRD-SRC-011 saved searches and watch alerts', () => {
  before(async () => {
    // the shopper role carries the permission the saved search asks for (IAM-007 configuration)
    try { await grantAsync('Search.Core.SavedSearches.Use', 'Registered'); } catch { /* already granted */ }
  });

  test('AC-SRC-011-01-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    assert.equal(isEventCodeRegistered('Src.SavedSearchMatch'), true,
      'SRC registered its event codes with PRD-TRK-005 at installation');
    const saved = await withSettingsAsync({
      'srcsettings.savedsearchlimit': 2,
    }, () => saveSearchAsync({
      name: `Tea ${m}`, query: { q: `Tea ${m}` }, customer: buyer,
    }));
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(saved.limit, 2);
    const held = (await savedSearchesAsync({ customer: buyer })).filter((r) => r.stopped !== true);
    // fill the limit and then one more
    while ((await savedSearchesAsync({ customer: buyer })).filter((r) => r.stopped !== true).length < 2) {
      // eslint-disable-next-line no-await-in-loop
      await withSettingsAsync({ 'srcsettings.savedsearchlimit': 2 }, () => saveSearchAsync({
        name: `Filler ${mark()}`, query: { q: 'filler' }, customer: buyer,
      }));
    }
    const refused = await withSettingsAsync({
      'srcsettings.savedsearchlimit': 2,
    }, () => saveSearchAsync({ name: `Over ${m}`, query: { q: 'over' }, customer: buyer }));
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Src.SavedSearchLimit');
    assert.equal(refused.message, 'You have reached the maximum number of saved searches.');
    assert.equal(refused.nothingChanged, true);
    assert.ok(held.length >= 1);
    // with no limit stated the service says so
    for (const row of await savedSearchesAsync({ customer: buyer })) {
      // eslint-disable-next-line no-await-in-loop
      await repository('SavedSearch').updateAsync({ ...row, stopped: true });
    }
    const unset = await saveSearchAsync({ name: `No limit ${m}`, query: { q: 'x' }, customer: buyer });
    assert.equal(unset.limitStated, false);
    assert.match(unset.note, /no default/);
  });

  test('AC-SRC-011-01-02', async () => {
    const m = mark();
    const buyer = await byEmail('company.buyer@example.com');
    for (const row of await savedSearchesAsync({ customer: buyer })) {
      // eslint-disable-next-line no-await-in-loop
      await repository('SavedSearch').deleteAsync(row);
    }
    const saved = await saveSearchAsync({
      name: `Watched tea ${m}`, query: { q: `Watched tea ${m}` }, customer: buyer,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    // nothing new yet: nothing is sent
    const quiet = await runSavedSearchTaskAsync({});
    assert.ok(quiet.quiet.includes(saved.savedSearch.id), 'with no new match nothing is sent');
    const before = (await messagesTo(buyer.email)).length;
    // the task last ran a minute ago
    const stored = await repository('SavedSearch').getByIdAsync(Number(saved.savedSearch.id));
    await repository('SavedSearch').updateAsync({
      ...stored, lastRunUtc: new Date(Date.now() - 60000).toISOString(),
    });
    // and a new product matches it now
    const product = await onSaleAsync(`Watched tea ${m} new`);
    assert.ok(product.id);
    const ran = await runSavedSearchTaskAsync({});
    const row = ran.sent.find((x) => Number(x.savedSearchId) === Number(saved.savedSearch.id));
    assert.ok(row, JSON.stringify(ran));
    assert.equal(row.matches >= 1, true);
    assert.equal(ran.eventCode, 'Src.SavedSearchMatch');
    assert.equal(ran.through, 'PRD-TRK-005 (IC-TRK-04 SendEvent)');
    const after = await messagesTo(buyer.email);
    assert.ok(after.length > before, 'one alert went out through the engine');
  });

  test('AC-SRC-011-02-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const product = await onSaleAsync(`Watched price ${m}`, { price: 200 });
    const watch = await watchProductAsync({ productId: product.id, customer: buyer });
    assert.equal(watch.ok, true, JSON.stringify(watch));
    const quiet = await runPriceDropTaskAsync({});
    assert.ok(quiet.quiet.includes(watch.watch.id), 'no drop yet, so nothing is sent');
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(product.id)), price: 150,
    });
    const before = (await messagesTo(buyer.email)).length;
    const ran = await runPriceDropTaskAsync({});
    const sent = ran.sent.find((x) => Number(x.watchId) === Number(watch.watch.id));
    assert.ok(sent, JSON.stringify(ran));
    assert.equal(sent.price, 150);
    assert.equal(ran.eventCode, 'Src.PriceDrop');
    assert.ok((await messagesTo(buyer.email)).length > before);
    // the same drop is not sent twice
    const again = await runPriceDropTaskAsync({});
    assert.equal(again.sent.some((x) => Number(x.watchId) === Number(watch.watch.id)), false);
  });

  test('AC-SRC-011-02-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const inStock = await onSaleAsync(`Back in stock ${m}`, {
      stockQuantity: 5, manageInventoryMethod: 1, allowBackInStockSubscriptions: true,
    });
    const refusedInStock = await subscribeBackInStockAsync({ productId: inStock.id, customer: buyer });
    assert.equal(refusedInStock.ok, false, 'a product in stock takes no subscription');
    const outOfStock = await onSaleAsync(`Out of stock ${m}`, {
      stockQuantity: 0, manageInventoryMethod: 1, allowBackInStockSubscriptions: true,
    });
    const notOffered = await onSaleAsync(`No subscriptions ${m}`, {
      stockQuantity: 0, manageInventoryMethod: 1, allowBackInStockSubscriptions: false,
    });
    const refused = await subscribeBackInStockAsync({ productId: notOffered.id, customer: buyer });
    assert.equal(refused.ok, false);
    assert.equal(refused.native, true);
    const subscribed = await withSettingsAsync({
      'catalogsettings.maximumbackinstocksubscriptions': 2,
    }, () => subscribeBackInStockAsync({ productId: outOfStock.id, customer: buyer }));
    assert.equal(subscribed.ok, true, JSON.stringify(subscribed));
    assert.equal(subscribed.template, 'Customer.BackInStock');
    const before = (await messagesTo(buyer.email)).length;
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(outOfStock.id)), stockQuantity: 4,
    });
    const sent = await sendBackInStockAsync({ productId: outOfStock.id });
    assert.ok(sent.sent.includes(buyer.email), JSON.stringify(sent));
    assert.equal(sent.template, 'Customer.BackInStock');
    assert.ok((await messagesTo(buyer.email)).length > before);
  });

  test('AC-SRC-011-01-03', async () => {
    const m = mark();
    const buyer = await byEmail('approver@example.com');
    const saved = await saveSearchAsync({
      name: `Stoppable ${m}`, query: { q: 'anything' }, customer: buyer,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const stopped = await stopAlertAsync({ token: saved.savedSearch.unsubscribeToken });
    assert.equal(stopped.ok, true);
    assert.equal(stopped.stopped, 'saved search');
    const row = await repository('SavedSearch').getByIdAsync(Number(saved.savedSearch.id));
    assert.equal(row.stopped, true);
    const ran = await runSavedSearchTaskAsync({});
    assert.equal(ran.sent.some((x) => Number(x.savedSearchId) === Number(row.id)), false,
      'a stopped search sends nothing');
    // and a watch stops the same way
    const product = await onSaleAsync(`Stoppable watch ${m}`);
    const watch = await watchProductAsync({ productId: product.id, customer: buyer });
    const stoppedWatch = await stopAlertAsync({ token: watch.watch.unsubscribeToken });
    assert.equal(stoppedWatch.stopped, 'watch');
    const unknown = await stopAlertAsync({ token: 'not-a-token' });
    assert.equal(unknown.ok, false);
  });
});

/* ================================================================= PRD-SRC-012 === */

describe('PRD-SRC-012 the search history', () => {
  test('AC-SRC-012-01-01', async () => {
    // withdrawn by VER-500: 5.00 writes the SearchTerm row itself, so no consumer is built. What
    // is checked is that the search path writes it, with the customer, the store and the time.
    const m = mark();
    const buyer = await buyerAsync();
    const before = (await repository('SearchTerm').getAllAsync(() => true)).length;
    const recorded = await recordSearchTermAsync({ keyword: `tea ${m}`, customer: buyer, storeId: 1 });
    assert.equal(recorded.ok, true);
    assert.equal(recorded.native, true);
    const rows = await repository('SearchTerm').getAllAsync(() => true);
    assert.equal(rows.length, before + 1);
    const row = rows.at(-1);
    assert.equal(row.keyword, `tea ${m}`);
    assert.equal(Number(row.customerId), Number(buyer.id), 'the row carries the customer');
    assert.equal(Number(row.storeId), 1, 'the store');
    assert.ok(row.createdOnUtc, 'and the time');
  });

  test('AC-SRC-012-01-02', async () => {
    // withdrawn by VER-500: the native search box lists the shopper's own recent terms
    const m = mark();
    const buyer = await buyerAsync();
    await recordSearchTermAsync({ keyword: `kettle ${m}`, customer: buyer });
    const shown = await withSettingsAsync({
      'catalogsettings.showsearchtermhistory': true,
      'catalogsettings.numberofsearchtermhistoryitems': 10,
    }, () => searchHistoryAsync({ customer: buyer }));
    assert.equal(shown.shown, true);
    assert.ok(shown.items.some((i) => i.keyword === `kettle ${m}`));
    const off = await withSettingsAsync({
      'catalogsettings.showsearchtermhistory': false,
    }, () => searchHistoryAsync({ customer: buyer }));
    assert.equal(off.shown, false);
    assert.deepEqual(off.items, []);
  });

  test('AC-SRC-012-01-03', async () => {
    // withdrawn by VER-500: there is no one-step clear-all for the shopper, and the message key
    // Src.HistoryCleared is not used. Terms go one at a time.
    const m = mark();
    const buyer = await buyerAsync();
    await recordSearchTermAsync({ keyword: `pot ${m}`, customer: buyer });
    const deleted = await deleteSearchTermAsync({ keyword: `pot ${m}`, customer: buyer });
    assert.equal(deleted.ok, true);
    assert.ok(deleted.softDeleted >= 1);
    assert.match(deleted.note, /not native and is not built/);
    const { resourceExists } = await import('../../packages/server/src/core/messages.js');
    const text = (await import('../../packages/server/src/core/messages.js')).resource('Src.HistoryCleared');
    assert.match(String(text), /Withdrawn/,
      'the message key is marked withdrawn in the chapter and is not used');
    assert.equal(typeof resourceExists, 'function');
  });

  test('AC-SRC-012-01-05', async () => {
    const m = mark();
    const mine = await buyerAsync();
    const other = await byEmail('export.buyer@example.com');
    await recordSearchTermAsync({ keyword: `mine ${m}`, customer: mine });
    await recordSearchTermAsync({ keyword: `theirs ${m}`, customer: other });
    for (let i = 0; i < 4; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await recordSearchTermAsync({ keyword: `mine ${m} ${i}`, customer: mine });
    }
    const shown = await withSettingsAsync({
      'catalogsettings.showsearchtermhistory': true,
      'catalogsettings.numberofsearchtermhistoryitems': 3,
    }, () => searchHistoryAsync({ customer: mine }));
    assert.equal(shown.items.length, 3, 'at most the configured number');
    assert.equal(shown.items.some((i) => i.keyword === `theirs ${m}`), false,
      'no term of another customer is listed');
    const theirs = await withSettingsAsync({
      'catalogsettings.showsearchtermhistory': true,
      'catalogsettings.numberofsearchtermhistoryitems': 10,
    }, () => searchHistoryAsync({ customer: other }));
    assert.ok(theirs.items.some((i) => i.keyword === `theirs ${m}`));
    assert.equal(theirs.items.some((i) => i.keyword === `mine ${m}`), false);
  });

  test('AC-SRC-012-01-06', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    await recordSearchTermAsync({ keyword: `cup ${m}`, customer: buyer });
    const before = await popularSearchTermsAsync({});
    const countBefore = (before.terms.find((t) => t.keyword === `cup ${m}`) ?? { count: 0 }).count;
    const deleted = await deleteSearchTermAsync({ keyword: `cup ${m}`, customer: buyer });
    assert.equal(deleted.stillCountedInReport, true);
    const history = await withSettingsAsync({
      'catalogsettings.showsearchtermhistory': true,
    }, () => searchHistoryAsync({ customer: buyer }));
    assert.equal(history.items.some((i) => i.keyword === `cup ${m}`), false,
      'the term is gone from the shopper’s history');
    const after = await popularSearchTermsAsync({});
    const countAfter = (after.terms.find((t) => t.keyword === `cup ${m}`) ?? { count: 0 }).count;
    assert.equal(countAfter, countBefore, 'and still counted in the admin report');
    assert.equal(after.includesDeleted, true);
  });

  test('AC-SRC-012-01-04', async () => {
    const m = mark();
    const buyer = await byEmail('approver@example.com');
    await recordSearchTermAsync({ keyword: `erased ${m}`, customer: buyer });
    await recordSearchTermAsync({ keyword: `erased soft ${m}`, customer: buyer });
    await deleteSearchTermAsync({ keyword: `erased soft ${m}`, customer: buyer });
    const held = await repository('SearchTerm')
      .getAllAsync((t) => Number(t.customerId) === Number(buyer.id));
    assert.ok(held.length >= 2, 'the shopper has terms, one of them soft-deleted');
    const erased = await eraseSearchTermsAsync({ customerId: buyer.id });
    assert.equal(erased.hardDeleted, held.length,
      'every row goes, including the one the shopper soft-deleted');
    assert.equal(erased.through, 'IRepository<SearchTerm>.DeleteAsync(predicate)');
    assert.equal(
      (await repository('SearchTerm').getAllAsync((t) => Number(t.customerId) === Number(buyer.id))).length,
      0,
    );
  });
});

/* ================================================================= PRD-SRC-027 === */

describe('PRD-SRC-027 the storefront conveniences', () => {
  test('AC-SRC-027-01-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const product = await onSaleAsync(`Shared with a friend ${m}`);
    const off = await withSettingsAsync({
      'catalogsettings.emailafriendenabled': false,
    }, () => emailAFriendAsync({
      productId: product.id, to: 'afriend@example.com', customer: buyer,
    }));
    assert.equal(off.sent, false);
    assert.equal(off.setting, 'catalogsettings.emailafriendenabled');
    const before = (await messagesTo('afriend@example.com')).length;
    const sent = await withSettingsAsync({
      'catalogsettings.emailafriendenabled': true,
    }, () => emailAFriendAsync({
      productId: product.id, to: 'afriend@example.com', customer: buyer, message: 'Look.',
    }));
    assert.equal(sent.sent, true, JSON.stringify(sent));
    assert.equal(sent.template, 'Service.EmailAFriend');
    const after = await messagesTo('afriend@example.com');
    assert.equal(after.length, before + 1);
    assert.equal(after.at(-1).event, 'Service.EmailAFriend');
  });

  test('AC-SRC-027-01-02', async () => {
    const m = mark();
    const product = await onSaleAsync(`Estimated product ${m}`);
    const off = await withSettingsAsync({
      'shippingsettings.estimateshippingproductpageenabled': false,
    }, () => estimateOnProductPageAsync({ productId: product.id }));
    assert.equal(off.offered, false);
    assert.equal(off.setting, 'shippingsettings.estimateshippingproductpageenabled');
    const on = await withSettingsAsync({
      'shippingsettings.estimateshippingproductpageenabled': true,
    }, () => estimateOnProductPageAsync({
      productId: product.id, countryId: 1, postcode: '00100',
    }));
    assert.equal(on.offered, true);
    assert.ok(on.owner, 'the estimate comes from the module that owns it');
    assert.ok(Array.isArray(on.options));
  });

  test('AC-SRC-027-01-03', async () => {
    const m = mark();
    const product = await onSaleAsync(`Quick viewed ${m}`, { shortDescription: 'A short line.' });
    const view = await quickViewAsync({ productId: product.id });
    assert.equal(view.ok, true, view.message);
    assert.equal(view.label, SRC_027_LABEL);
    assert.equal(view.substitute, 'licensed');
    assert.equal(view.leavesTheList, false, 'the preview opens without leaving the list');
    assert.equal(view.product.name, `Quick viewed ${m}`);
    assert.equal(view.product.shortDescription, 'A short line.');
    assert.ok(view.product.price !== undefined);
    assert.ok(Object.prototype.hasOwnProperty.call(view.product, 'inStock'));
  });

  test('AC-SRC-027-01-04', async () => {
    const m = mark();
    const session = `buynow-${m}`;
    const buyer = await buyerAsync();
    const product = await onSaleAsync(`Bought now ${m}`);
    const bought = await buyNowAsync({
      sessionId: session, productId: product.id, quantity: 2, customer: buyer,
    });
    assert.equal(bought.ok, true, JSON.stringify(bought));
    assert.equal(bought.opensCheckout, true);
    assert.equal(bought.next, '/checkout');
    assert.equal(bought.label, SRC_027_LABEL);
    const rows = await repository('ShoppingCartItem')
      .getAllAsync((i) => Number(i.productId) === Number(product.id)
        && Number(i.cartType) === CART_TYPE.ShoppingCart);
    assert.ok(rows.length >= 1, 'the product is in the cart');
  });

  test('AC-SRC-027-01-05', async () => {
    const m = mark();
    const category = await repository('Category').insertAsync({ name: `Neighbours ${m}`, published: true });
    const first = await onSaleAsync(`Neighbour A ${m}`, { categoryIds: [category.id], displayOrder: 1 });
    const middle = await onSaleAsync(`Neighbour B ${m}`, { categoryIds: [category.id], displayOrder: 2 });
    const last = await onSaleAsync(`Neighbour C ${m}`, { categoryIds: [category.id], displayOrder: 3 });
    const inMiddle = await previousAndNextAsync({ productId: middle.id, categoryId: category.id });
    assert.equal(inMiddle.ok, true);
    assert.equal(Number(inMiddle.previous.id), Number(first.id));
    assert.equal(Number(inMiddle.next.id), Number(last.id));
    assert.equal(inMiddle.label, SRC_027_LABEL);
    const atStart = await previousAndNextAsync({ productId: first.id, categoryId: category.id });
    assert.equal(atStart.previous, null, 'the first product has no previous');
    const atEnd = await previousAndNextAsync({ productId: last.id, categoryId: category.id });
    assert.equal(atEnd.next, null, 'and the last has no next');
  });
});
