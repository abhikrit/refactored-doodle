// PRD-SRC-010 the wish list, PRD-SRC-011 saved searches and watch alerts, PRD-SRC-012 the search
// history and PRD-SRC-027 the storefront conveniences.
//
// The wish list, "email a friend", the shipping estimate on the product page and the search
// history are native nopCommerce, driven by their own settings; SRC-011 is the one new build, and
// it sends nothing itself: every alert goes through PRD-TRK-005 under an event code SRC registers
// at installation (IC-TRK-04), so the TRK-006 preferences and opt-outs apply (BR-SRC-140).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { resource } from '../../../core/messages.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { sendAsync } from '../../../core/messages.js';
import {
  registerEventCodeAsync, isEventCodeRegistered, sendNotificationAsync,
} from '../../product-trk/services/notifications.js';
import { filterEligibleAsync } from './eligibility.js';
import { viewProductAsync } from '../../product-cat/services/catalogue.js';
import { searchAsync } from './engine.js';

const now = () => new Date().toISOString();
const cartRepo = () => repository('ShoppingCartItem');
const wishlistRepo = () => repository('CustomWishlist');
const savedRepo = () => repository('SavedSearch');
const watchRepo = () => repository('ProductWatch');
const termRepo = () => repository('SearchTerm');

/** The cart types of 5.00.1: the wish list is type 2. */
export const CART_TYPE = { ShoppingCart: 1, Wishlist: 2, SavedForLater: 3 };

/** The event codes SRC registers with PRD-TRK-005 (BR-TRK-023, IC-TRK-04). */
export const SRC_EVENT_CODES = [
  {
    code: 'Src.SavedSearchMatch', feature: 'PRD-SRC-011', channels: ['email'], textKey: 'Src.SavedSearchMatch',
  },
  {
    code: 'Src.PriceDrop', feature: 'PRD-SRC-011', channels: ['email'], textKey: 'Src.PriceDrop',
  },
  {
    code: 'Src.TaxonomyDecision', feature: 'PRD-SRC-016', channels: ['email', 'inapp'], textKey: 'Src.TaxonomyDecision',
  },
];

export function registerEventCodesAsync() {
  const registered = [];
  for (const row of SRC_EVENT_CODES) {
    const text = row.textKey ? resource(row.textKey) : null;
    registered.push(registerEventCodeAsync({
      code: row.code,
      owningModule: 'Product.SRC',
      feature: row.feature,
      category: 'Operations',
      defaultChannels: row.channels,
      content: Object.fromEntries(row.channels.map((channel) => [channel, text])),
    }));
  }
  return { ok: true, registered: registered.length, codes: registered.map((r) => r.code) };
}

/* ============================================== SRC-010 the wish list ========= */

/**
 * AC-SRC-010-01-01: a product saved for the shopper, up to the native maximum. The wish list is
 * the native ShoppingCartItem of type 2, so the cart host owns the row.
 */
export async function addToWishlistAsync({
  sessionId, productId, customer = null, wishlistId = null, storeId = 1,
}) {
  const enabled = await getSettingAsync('publicstoresettings.enablewishlist', storeId);
  if (enabled === false) {
    return {
      ok: false, enabled: false, permission: 'PublicStore.EnableWishlist', items: [],
    };
  }
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product || product.published !== true) return { ok: false, message: 'no such product' };
  const maximum = Number((await getSettingAsync('shoppingcartsettings.maximumwishlistitems', storeId)) ?? 20);
  const held = await wishlistItemsAsync({ sessionId, customer, wishlistId });
  if (held.length >= maximum) {
    return {
      ok: false,
      refused: true,
      maximum,
      message: `A wish list holds ${maximum} item(s).`,
      native: true,
      items: held.map((i) => Number(i.productId)),
    };
  }
  const { addToCartAsync } = await import('../../product-chk/services/cart.js');
  const added = await addToCartAsync({
    sessionId,
    productId: Number(productId),
    quantity: 1,
    customer,
    cartType: CART_TYPE.Wishlist,
    storeId,
  });
  if (added.ok !== true) return { ok: false, warnings: added.warnings ?? [], items: held.map((i) => Number(i.productId)) };
  if (wishlistId !== null) {
    const row = await cartRepo().getOneAsync((i) => Number(i.productId) === Number(productId)
      && Number(i.cartType) === CART_TYPE.Wishlist
      && (customer?.id ? Number(i.customerId) === Number(customer.id) : i.sessionId === sessionId));
    if (row) await cartRepo().updateAsync({ ...row, customWishlistId: Number(wishlistId) });
  }
  const after = await wishlistItemsAsync({ sessionId, customer, wishlistId });
  return {
    ok: true, maximum, items: after.map((i) => Number(i.productId)), through: 'IShoppingCartService (PRD-CHK-003 host)',
  };
}

export async function wishlistItemsAsync({
  sessionId = null, customer = null, wishlistId = null,
}) {
  return cartRepo().getAllAsync((i) => Number(i.cartType) === CART_TYPE.Wishlist
    && (customer?.id ? Number(i.customerId) === Number(customer.id) : i.sessionId === sessionId)
    && (wishlistId === null || Number(i.customWishlistId) === Number(wishlistId)));
}

/** What the wish-list page shows. */
export async function wishlistAsync({
  sessionId = null, customer = null, wishlistId = null, storeId = 1,
}) {
  const rows = await wishlistItemsAsync({ sessionId, customer, wishlistId });
  const items = [];
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(Number(row.productId));
    if (!product) continue;
    // eslint-disable-next-line no-await-in-loop
    items.push({ itemId: row.id, ...await viewProductAsync(product, { customer, storeId }) });
  }
  const lists = await wishlistRepo().getAllAsync((w) => (customer?.id
    ? Number(w.customerId) === Number(customer.id)
    : false));
  return {
    ok: true,
    items,
    lists: lists.map((l) => ({ id: l.id, name: l.name })),
    emailAFriend: (await getSettingAsync('shoppingcartsettings.emailwishlistenabled', storeId)) === true,
    moveToCart: (await getSettingAsync('shoppingcartsettings.moveitemsfromwishlisttocart', storeId)) === true,
    multiple: (await getSettingAsync('shoppingcartsettings.allowmultiplewishlist', storeId)) === true,
  };
}

/** AC-SRC-010-01-02: the native Wishlist.EmailAFriend template. */
export async function emailWishlistAsync({
  sessionId = null, customer = null, to, from = null, message = null, storeId = 1,
}) {
  const enabled = await getSettingAsync('shoppingcartsettings.emailwishlistenabled', storeId);
  if (enabled !== true) {
    return {
      ok: false,
      refused: true,
      setting: 'shoppingcartsettings.emailwishlistenabled',
      message: 'sending a wish list is switched off in this shop',
      sent: false,
    };
  }
  const items = await wishlistItemsAsync({ sessionId, customer });
  const sent = await sendAsync({
    event: 'Wishlist.EmailAFriend',
    to,
    tokens: {
      'Wishlist.URLForCustomer': `/account/wishlist?customer=${customer?.id ?? ''}`,
      'Wishlist.PersonalMessage': message ?? '',
      'Email.FromEmail': from ?? customer?.email ?? '',
      'Wishlist.Items': String(items.length),
    },
    feature: 'PRD-SRC-010',
    storeId,
  });
  return {
    ok: true, sent: true, template: 'Wishlist.EmailAFriend', native: true, delivery: sent,
  };
}

/** AC-SRC-010-01-03: the items the shopper picked go to the cart, and leave the list if told to. */
export async function wishlistToCartAsync({
  sessionId, itemIds = [], customer = null, storeId = 1,
}) {
  const move = await getSettingAsync('shoppingcartsettings.moveitemsfromwishlisttocart', storeId);
  const { addToCartAsync } = await import('../../product-chk/services/cart.js');
  const added = [];
  const removed = [];
  for (const itemId of itemIds) {
    // eslint-disable-next-line no-await-in-loop
    const row = await cartRepo().getByIdAsync(Number(itemId));
    if (!row || Number(row.cartType) !== CART_TYPE.Wishlist) continue;
    // eslint-disable-next-line no-await-in-loop
    const answer = await addToCartAsync({
      sessionId,
      productId: Number(row.productId),
      quantity: Number(row.quantity ?? 1),
      customer,
      cartType: CART_TYPE.ShoppingCart,
      storeId,
    });
    if (answer.ok !== true) continue;
    added.push(Number(row.productId));
    if (move === true) {
      // eslint-disable-next-line no-await-in-loop
      await cartRepo().deleteAsync(row);
      removed.push(Number(row.productId));
    }
  }
  return {
    ok: true,
    added,
    removedFromWishlist: removed,
    moveSetting: move === true,
    items: (await wishlistItemsAsync({ sessionId, customer })).map((i) => Number(i.productId)),
  };
}

/** AC-SRC-010-01-04: named wish lists, up to the native maximum. */
export async function createWishlistAsync({
  name, customer = null, storeId = 1,
}) {
  const multiple = await getSettingAsync('shoppingcartsettings.allowmultiplewishlist', storeId);
  if (multiple !== true) {
    return {
      ok: false,
      refused: true,
      setting: 'shoppingcartsettings.allowmultiplewishlist',
      message: 'this shop keeps one wish list per shopper',
    };
  }
  if (!customer?.id) return { ok: false, message: 'a named wish list belongs to a signed-in shopper' };
  const maximum = Number((await getSettingAsync('shoppingcartsettings.maximumnumberofcustomwishlist', storeId)) ?? 10);
  const held = await wishlistRepo().getAllAsync((w) => Number(w.customerId) === Number(customer.id));
  if (held.length >= maximum) {
    return {
      ok: false,
      refused: true,
      maximum,
      message: `A shopper may keep ${maximum} wish list(s).`,
      native: true,
      lists: held.map((l) => ({ id: l.id, name: l.name })),
    };
  }
  const saved = await wishlistRepo().insertAsync({
    customerId: Number(customer.id), name, createdOnUtc: now(), storeId: Number(storeId),
  });
  return {
    ok: true,
    list: saved,
    maximum,
    lists: [...held, saved].map((l) => ({ id: l.id, name: l.name })),
  };
}

/* ============================================== SRC-011 saved searches ======== */

/** AC-SRC-011-01-01: the saved search, up to the per-customer limit. */
export async function saveSearchAsync({
  name = null, query = {}, customer = null, storeId = 1,
}) {
  if (!customer?.id) return { ok: false, message: 'a saved search belongs to a signed-in shopper' };
  if (!await authorizeAsync('Search.Core.SavedSearches.Use', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Search.Core.SavedSearches.Use',
      message: 'Access denied: Search.Core.SavedSearches.Use is required.',
      nothingChanged: true,
    };
  }
  const limit = await getSettingAsync('srcsettings.savedsearchlimit', storeId);
  const held = await savedRepo().getAllAsync((r) => Number(r.customerId) === Number(customer.id)
    && r.stopped !== true);
  if (limit !== undefined && limit !== null && held.length >= Number(limit)) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Src.SavedSearchLimit',
      message: resource('Src.SavedSearchLimit'),
      limit: Number(limit),
      nothingChanged: true,
    };
  }
  const saved = await savedRepo().insertAsync({
    customerId: Number(customer.id),
    name: name ?? (query.q ? `Search: ${query.q}` : 'Saved search'),
    query,
    lastRunUtc: now(),
    unsubscribeToken: `src-${Math.random().toString(36).slice(2, 10)}`,
    stopped: false,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    savedSearch: saved,
    limit: limit === undefined || limit === null ? null : Number(limit),
    limitStated: limit !== undefined && limit !== null,
    note: limit === undefined || limit === null
      ? 'how many searches a shopper may save is a client value with no default (srcsettings.savedsearchlimit)'
      : null,
  };
}

export const savedSearchesAsync = ({ customer }) => savedRepo()
  .getAllAsync((r) => Number(r.customerId) === Number(customer?.id));

/**
 * AC-SRC-011-01-02: the alert task. One alert per saved search that has new matches, sent through
 * PRD-TRK-005 under the event code SRC registered; nothing is sent when there is nothing new.
 */
export async function runSavedSearchTaskAsync({ storeId = 1 }) {
  const rows = await savedRepo().getAllAsync((r) => r.stopped !== true
    && Number(r.storeId) === Number(storeId));
  const sent = [];
  const quiet = [];
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    const customer = await repository('Customer').getByIdAsync(Number(row.customerId));
    // eslint-disable-next-line no-await-in-loop
    const found = await searchAsync({ ...row.query, pageSize: 100, customer, storeId });
    const since = row.lastRunUtc ? new Date(row.lastRunUtc) : null;
    // "published since the last run": the moment the listing reached Published, which the
    // lifecycle of PRD-CAT-022 records, and the product's own dates where there is no state row
    const fresh = [];
    for (const product of found.items ?? []) {
      // eslint-disable-next-line no-await-in-loop
      const state = await repository('ListingState')
        .getOneAsync((st) => Number(st.productId) === Number(product.id));
      const when = state?.changedOnUtc ?? product.publishedOnUtc ?? product.createdOnUtc ?? null;
      if (since === null || (when !== null && new Date(when) > since)) fresh.push(product);
    }
    // eslint-disable-next-line no-await-in-loop
    await savedRepo().updateAsync({ ...row, lastRunUtc: now() });
    if (fresh.length === 0) { quiet.push(row.id); continue; }
    // eslint-disable-next-line no-await-in-loop
    const answer = await sendNotificationAsync({
      key: 'Src.SavedSearchMatch',
      customer,
      tokens: {
        'Customer.Email': customer?.email ?? null,
        0: row.name,
        'SavedSearch.Name': row.name,
        'SavedSearch.Matches': String(fresh.length),
        'SavedSearch.Unsubscribe': `/account/saved-searches?stop=${row.unsubscribeToken}`,
      },
      storeId,
    });
    sent.push({ savedSearchId: row.id, matches: fresh.length, delivery: answer });
  }
  return {
    ok: true,
    sent,
    quiet,
    through: 'PRD-TRK-005 (IC-TRK-04 SendEvent)',
    eventCode: 'Src.SavedSearchMatch',
    registered: isEventCodeRegistered('Src.SavedSearchMatch'),
  };
}

/** AC-SRC-011-02-01: a watch on one product, and the price-drop alert. */
export async function watchProductAsync({ productId, customer = null, storeId = 1 }) {
  if (!customer?.id) return { ok: false, message: 'a watch belongs to a signed-in shopper' };
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const existing = await watchRepo().getOneAsync((w) => Number(w.productId) === Number(productId)
    && Number(w.customerId) === Number(customer.id) && w.stopped !== true);
  if (existing) return { ok: true, watch: existing, already: true };
  const saved = await watchRepo().insertAsync({
    productId: Number(productId),
    customerId: Number(customer.id),
    priceWhenWatched: Number(product.price ?? 0),
    lastAlertedPrice: null,
    unsubscribeToken: `src-${Math.random().toString(36).slice(2, 10)}`,
    stopped: false,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return { ok: true, watch: saved };
}

export const watchesAsync = ({ customer }) => watchRepo()
  .getAllAsync((w) => Number(w.customerId) === Number(customer?.id));

export async function runPriceDropTaskAsync({ storeId = 1 }) {
  const rows = await watchRepo().getAllAsync((w) => w.stopped !== true
    && Number(w.storeId) === Number(storeId));
  const sent = [];
  const quiet = [];
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(Number(row.productId));
    if (!product) { quiet.push(row.id); continue; }
    const price = Number(product.price ?? 0);
    const watched = Number(row.priceWhenWatched ?? 0);
    const alerted = row.lastAlertedPrice === null || row.lastAlertedPrice === undefined
      ? null
      : Number(row.lastAlertedPrice);
    if (price >= watched || (alerted !== null && price >= alerted)) { quiet.push(row.id); continue; }
    // eslint-disable-next-line no-await-in-loop
    const customer = await repository('Customer').getByIdAsync(Number(row.customerId));
    // eslint-disable-next-line no-await-in-loop
    const answer = await sendNotificationAsync({
      key: 'Src.PriceDrop',
      customer,
      tokens: {
        'Customer.Email': customer?.email ?? null,
        0: product.name,
        1: String(price),
        'Product.Name': product.name,
        'Product.Price': String(price),
        'Watch.Unsubscribe': `/account/saved-searches?stop=${row.unsubscribeToken}`,
      },
      storeId,
    });
    // eslint-disable-next-line no-await-in-loop
    await watchRepo().updateAsync({ ...row, lastAlertedPrice: price, lastAlertedOnUtc: now() });
    sent.push({ watchId: row.id, productId: row.productId, price, delivery: answer });
  }
  return {
    ok: true, sent, quiet, eventCode: 'Src.PriceDrop', through: 'PRD-TRK-005 (IC-TRK-04 SendEvent)',
  };
}

/** AC-SRC-011-02-02: the native back-in-stock subscription and its limit. */
export async function subscribeBackInStockAsync({ productId, customer = null, storeId = 1 }) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (product.allowBackInStockSubscriptions !== true) {
    return {
      ok: false,
      refused: true,
      message: 'this product takes no back-in-stock subscriptions',
      native: true,
    };
  }
  if (!customer?.id) return { ok: false, message: 'a subscription belongs to a signed-in shopper' };
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const stock = await getTotalStockQuantityAsync({ productId, storeId });
  if (Number(stock?.total ?? 0) > 0) {
    return {
      ok: false, refused: true, message: 'this product is in stock', native: true,
    };
  }
  const maximum = Number((await getSettingAsync('catalogsettings.maximumbackinstocksubscriptions', storeId)) ?? 200);
  const held = await repository('BackInStockSubscription')
    .getAllAsync((b) => Number(b.customerId) === Number(customer.id));
  if (held.length >= maximum) {
    return {
      ok: false, refused: true, maximum, message: `A shopper may keep ${maximum} subscription(s).`, native: true,
    };
  }
  const saved = await repository('BackInStockSubscription').insertAsync({
    productId: Number(productId),
    customerId: Number(customer.id),
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  return { ok: true, subscription: saved, maximum, template: 'Customer.BackInStock' };
}

/** When stock returns, the native template goes to everyone who asked. */
export async function sendBackInStockAsync({ productId, storeId = 1 }) {
  const rows = await repository('BackInStockSubscription')
    .getAllAsync((b) => Number(b.productId) === Number(productId));
  const product = await repository('Product').getByIdAsync(Number(productId));
  const sent = [];
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    const customer = await repository('Customer').getByIdAsync(Number(row.customerId));
    if (!customer?.email) continue;
    // eslint-disable-next-line no-await-in-loop
    await sendAsync({
      event: 'Customer.BackInStock',
      to: customer.email,
      tokens: { 'Product.Name': product?.name ?? '', 'Product.ID': String(productId) },
      feature: 'PRD-SRC-011',
      storeId,
    });
    // eslint-disable-next-line no-await-in-loop
    await repository('BackInStockSubscription').deleteAsync(row);
    sent.push(customer.email);
  }
  return { ok: true, sent, template: 'Customer.BackInStock', native: true };
}

/** AC-SRC-011-01-03: the unsubscribe link in an alert stops that search or watch. */
export async function stopAlertAsync({ token }) {
  const search = await savedRepo().getOneAsync((r) => r.unsubscribeToken === token);
  if (search) {
    await savedRepo().updateAsync({ ...search, stopped: true, stoppedOnUtc: now() });
    return { ok: true, stopped: 'saved search', id: search.id };
  }
  const watch = await watchRepo().getOneAsync((w) => w.unsubscribeToken === token);
  if (watch) {
    await watchRepo().updateAsync({ ...watch, stopped: true, stoppedOnUtc: now() });
    return { ok: true, stopped: 'watch', id: watch.id };
  }
  return { ok: false, message: 'that link does not match a saved search or a watch' };
}

/* ============================================== SRC-012 the search history === */

/**
 * AC-SRC-012-01-01: from 5.00 the search model factory writes one SearchTerm row per search with
 * the customer, the store and the time, so no consumer is built. This is that write.
 */
export async function recordSearchTermAsync({
  keyword, customer = null, storeId = 1,
}) {
  const term = String(keyword ?? '').trim();
  if (term === '') return { ok: false, recorded: false };
  const saved = await termRepo().insertAsync({
    keyword: term,
    customerId: customer?.id ?? null,
    storeId: Number(storeId),
    count: 1,
    deleted: false,
    createdOnUtc: now(),
  });
  return { ok: true, recorded: saved.id, native: true };
}

/**
 * AC-SRC-012-01-02 and 01-05: the shopper's own recent terms for this store, at most the
 * configured number, and no term of anyone else.
 */
export async function searchHistoryAsync({ customer = null, storeId = 1 }) {
  const on = await getSettingAsync('catalogsettings.showsearchtermhistory', storeId);
  if (on !== true) {
    return {
      ok: true, shown: false, items: [], setting: 'catalogsettings.showsearchtermhistory',
    };
  }
  const limit = Number((await getSettingAsync('catalogsettings.numberofsearchtermhistoryitems', storeId)) ?? 10);
  const rows = (await termRepo().getAllAsync((t) => t.deleted !== true
    && Number(t.storeId) === Number(storeId)
    && (customer?.id ? Number(t.customerId) === Number(customer.id) : t.customerId === null)))
    .sort((a, b) => String(b.createdOnUtc).localeCompare(String(a.createdOnUtc)));
  const seen = [];
  for (const row of rows) {
    if (seen.some((s) => s.keyword === row.keyword)) continue;
    seen.push({ id: row.id, keyword: row.keyword, at: row.createdOnUtc });
    if (seen.length >= limit) break;
  }
  return {
    ok: true, shown: true, items: seen, limit, native: true,
  };
}

/** AC-SRC-012-01-06: the shopper removes one term; it is soft-deleted and still counted. */
export async function deleteSearchTermAsync({ keyword, customer = null, storeId = 1 }) {
  const rows = await termRepo().getAllAsync((t) => t.keyword === keyword
    && Number(t.storeId) === Number(storeId)
    && (customer?.id ? Number(t.customerId) === Number(customer.id) : t.customerId === null));
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    await termRepo().updateAsync({ ...row, deleted: true, deletedOnUtc: now() });
  }
  return {
    ok: true,
    softDeleted: rows.length,
    stillCountedInReport: true,
    native: true,
    note: 'a one-step clear-all for the shopper is not native and is not built (AC-SRC-012-01-03, withdrawn)',
  };
}

/** The admin popular-search-terms report counts the soft-deleted rows too. */
export async function popularSearchTermsAsync({ storeId = 1 }) {
  const rows = await termRepo().getAllAsync((t) => Number(t.storeId) === Number(storeId));
  const counted = new Map();
  for (const row of rows) {
    counted.set(row.keyword, (counted.get(row.keyword) ?? 0) + Number(row.count ?? 1));
  }
  return {
    ok: true,
    terms: [...counted.entries()].map(([keyword, count]) => ({ keyword, count }))
      .sort((a, b) => b.count - a.count),
    includesDeleted: true,
    native: true,
  };
}

/**
 * AC-SRC-012-01-04 and BR-SRC-140: the erasure provider hard-deletes every SearchTerm row of the
 * customer, including the ones the shopper soft-deleted.
 */
export async function eraseSearchTermsAsync({ customerId }) {
  const rows = await termRepo().getAllAsync((t) => Number(t.customerId) === Number(customerId));
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    await termRepo().deleteAsync(row);
  }
  return {
    ok: true,
    hardDeleted: rows.length,
    through: 'IRepository<SearchTerm>.DeleteAsync(predicate)',
    note: 'native erasure does not delete search terms, so the SRC provider does',
  };
}

/* ============================================== SRC-027 the conveniences ===== */

/** AC-SRC-027-01-01: the native Service.EmailAFriend template. */
export async function emailAFriendAsync({
  productId, to, from = null, message = null, customer = null, storeId = 1,
}) {
  const enabled = await getSettingAsync('catalogsettings.emailafriendenabled', storeId);
  if (enabled !== true) {
    return {
      ok: false,
      refused: true,
      setting: 'catalogsettings.emailafriendenabled',
      sent: false,
      message: 'sending a product to a friend is switched off in this shop',
    };
  }
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const delivery = await sendAsync({
    event: 'Service.EmailAFriend',
    to,
    tokens: {
      'Product.Name': product.name,
      'Product.ProductURLForCustomer': `/product/${product.id}`,
      'EmailAFriend.PersonalMessage': message ?? '',
      'EmailAFriend.Email': from ?? customer?.email ?? '',
    },
    feature: 'PRD-SRC-027',
    storeId,
  });
  return {
    ok: true, sent: true, template: 'Service.EmailAFriend', native: true, delivery,
  };
}

/** AC-SRC-027-01-02: the estimate on the product page, which PRD-LOG-005 computes. */
export async function estimateOnProductPageAsync({
  productId, countryId = null, stateProvince = null, postcode = null, storeId = 1,
}) {
  const enabled = await getSettingAsync('shippingsettings.estimateshippingproductpageenabled', storeId);
  if (enabled !== true) {
    return {
      ok: true,
      offered: false,
      setting: 'shippingsettings.estimateshippingproductpageenabled',
      options: [],
    };
  }
  const { providers } = await import('../../../core/providers.js');
  const [host] = providers('IC-LOG-06');
  if (!host) {
    return {
      ok: true,
      offered: true,
      options: [],
      owner: 'PRD-LOG-005',
      note: 'the delivery estimate of PRD-LOG-005 is not installed in this wave',
    };
  }
  const answer = await host.fn({
    operation: 'GetDeliveryEstimate',
    productId,
    countryId,
    stateProvince,
    postcode,
    storeId,
  });
  return {
    ok: true,
    offered: true,
    options: answer?.options ?? answer?.estimate ?? [],
    owner: host.feature,
  };
}

/**
 * AC-SRC-027-01-03 to 01-05: quick view, buy now and the previous and next links. All three are
 * licensed plugins whose 5.00 build cannot be verified from source (VER-500), so each is built
 * in house behind the same seam and labelled.
 */
export const SRC_027_LABEL = 'Prototype default - decision VENDOR-500 pending (licensed plugin, 5.00 build to confirm)';

export async function quickViewAsync({ productId, customer = null, storeId = 1 }) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product || product.published !== true) return { ok: false, message: 'no such product' };
  const view = await viewProductAsync(product, { customer, storeId });
  const { productAttributesOfAsync } = await import('../../product-cat/services/attributes.js');
  const attributes = await productAttributesOfAsync({ productId: product.id });
  return {
    ok: true,
    label: SRC_027_LABEL,
    substitute: 'licensed',
    product: {
      id: product.id,
      name: product.name,
      shortDescription: product.shortDescription ?? null,
      picture: product.picture ?? null,
      price: view.finalPrice,
      callForPrice: view.callForPrice === true,
      inStock: view.inStock,
      stockAvailability: view.stockAvailability ?? null,
      attributes: (attributes.attributes ?? []).map((a) => ({ id: a.id, name: a.name })),
    },
    leavesTheList: false,
  };
}

export async function buyNowAsync({
  sessionId, productId, quantity = 1, customer = null, storeId = 1,
}) {
  const { addToCartAsync } = await import('../../product-chk/services/cart.js');
  const added = await addToCartAsync({
    sessionId, productId: Number(productId), quantity: Number(quantity), customer, storeId,
  });
  if (added.ok !== true) {
    return {
      ok: false, warnings: added.warnings ?? [], label: SRC_027_LABEL, opensCheckout: false,
    };
  }
  return {
    ok: true,
    label: SRC_027_LABEL,
    substitute: 'licensed',
    opensCheckout: true,
    next: '/checkout',
  };
}

export async function previousAndNextAsync({ productId, categoryId = null, storeId = 1 }) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const inCategory = categoryId ?? (product.categoryIds ?? [])[0] ?? null;
  if (inCategory === null) {
    return {
      ok: true, label: SRC_027_LABEL, previous: null, next: null, reason: 'this product is in no category',
    };
  }
  const rows = (await repository('Product').getAllAsync((p) => p.published === true
    && p.deleted !== true && (p.categoryIds ?? []).map(Number).includes(Number(inCategory))))
    .sort((a, b) => (Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0))
      || String(a.name).localeCompare(String(b.name)));
  const eligible = await filterEligibleAsync({ rows, storeId, surface: 'list' });
  const order = eligible.rows;
  const index = order.findIndex((p) => Number(p.id) === Number(productId));
  const brief = (p) => (p ? { id: p.id, name: p.name, url: `/product/${p.id}` } : null);
  return {
    ok: true,
    label: SRC_027_LABEL,
    substitute: 'licensed',
    categoryId: Number(inCategory),
    previous: brief(index > 0 ? order[index - 1] : null),
    next: brief(index >= 0 && index < order.length - 1 ? order[index + 1] : null),
  };
}
