// PRD-CAT-015 cross-border trade fields, PRD-CAT-034 catalogue analytics and PRD-CAT-011 the
// catalogue API.
//
// CAT-011 and CAT-034 are held: CAT-011 by API-01 (which Web API product is the base), API-GW
// (which gateway and who runs the authorization server) and PAID-STUB (licence or build);
// CAT-034 by PAID-STUB (the bundled Power BI plugin is a stub). The register names option
// "b - build approach" for all three, so both are built in house here and labelled
// "Prototype default - decision <ID> pending".
//
// CAT-015: the values live in their own table (register section 6.3 ProductTradeFields), because
// the product record is the native one and CAT adds no column to it (BR-CAT-031). The HS code
// format is a client value with no default, so a shop that states none accepts any code and says so.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { getSettingAsync } from '../../../core/settings.js';
import { resource } from '../../../core/messages.js';
import { subscribe } from '../../../core/events.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { LISTING_STATE, listingStateAsync, insertProductAsync, updateProductAsync } from './products.js';
import { authorizedForStoreAsync } from '../../../core/store-mapping.js';

const now = () => new Date().toISOString();
const dayOf = (at = new Date()) => new Date(at).toISOString().slice(0, 10);
const tradeRepo = () => repository('ProductTradeFields');
const counterRepo = () => repository('ProductDailyCounter');
const clientRepo = () => repository('CatalogueApiClient');
const callRepo = () => repository('CatalogueApiCall');
const productRepo = () => repository('Product');

export const CAT_011_LABEL = 'Prototype default - decisions API-01, API-GW and PAID-STUB pending';
export const CAT_034_LABEL = 'Prototype default - decision PAID-STUB pending';

/* ============================================== CAT-015 the trade fields ======= */

/**
 * AC-CAT-015-01-01, 01-02 and 01-03: the HS code, the country of origin and the duty note. The
 * code is checked against the shop's format; the country must be one of the native Country rows.
 */
export async function saveTradeFieldsAsync({
  productId, hsCode = null, countryOfOriginId = null, dutyNote = null,
  customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Catalog.ProductsCreateEditDelete',
      message: 'Access denied: Catalog.ProductsCreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  const enabled = await getSettingAsync('cat.crossborder.enabled', storeId);
  if (enabled === false) {
    return {
      ok: false,
      refused: true,
      message: 'the cross-border fields are not switched on for this shop',
      setting: 'cat.crossborder.enabled',
      nothingChanged: true,
    };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };

  const format = await getSettingAsync('cat.crossborder.hscodeformat', storeId);
  if (hsCode !== null && String(hsCode).trim() !== '' && format) {
    let matches = false;
    try {
      matches = new RegExp(String(format)).test(String(hsCode));
    } catch {
      matches = false;
    }
    if (!matches) {
      return {
        ok: false,
        refused: true,
        messageKey: 'Cat.HsCodeInvalid',
        message: resource('Cat.HsCodeInvalid'),
        format: String(format),
        nothingChanged: true,
      };
    }
  }
  let country = null;
  if (countryOfOriginId !== null && countryOfOriginId !== '') {
    country = await repository('Country').getByIdAsync(Number(countryOfOriginId));
    if (!country) {
      return {
        ok: false,
        refused: true,
        message: 'the country of origin must be a country the shop knows',
        native: 'Country',
        nothingChanged: true,
      };
    }
  }
  const existing = await tradeRepo().getOneAsync((t) => Number(t.productId) === Number(productId));
  const row = {
    productId: Number(productId),
    hsCode: hsCode === null ? null : String(hsCode),
    countryOfOriginId: country ? Number(country.id) : null,
    countryOfOrigin: country ? country.name : null,
    dutyNote: dutyNote === null ? null : String(dutyNote),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await tradeRepo().updateAsync({ ...existing, ...row })
    : await tradeRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-CAT-016',
    area: 'CAT',
    feature: 'PRD-CAT-015',
    entity: 'ProductTradeFields',
    entityId: saved.id,
    actor: actor ?? customer?.email ?? 'export staff',
    storeId,
    before: existing
      ? { hsCode: existing.hsCode, countryOfOriginId: existing.countryOfOriginId, dutyNote: existing.dutyNote }
      : null,
    after: { hsCode: saved.hsCode, countryOfOriginId: saved.countryOfOriginId, dutyNote: saved.dutyNote },
  });
  return {
    ok: true,
    tradeFields: saved,
    formatStated: Boolean(format),
    note: format
      ? null
      : 'the shape of an HS code is a client value with no default (cat.crossborder.hscodeformat), so any code is accepted until one is set',
    printedOn: 'the export documents of PRD-DOC-006, through the CAT token provider',
  };
}

export const tradeFieldsAsync = ({ productId }) => tradeRepo()
  .getOneAsync((t) => Number(t.productId) === Number(productId));

/**
 * AC-CAT-015-02-01: a listing the seller offers for international delivery carries the
 * cross-border fields before it can be submitted (BR-CAT-002).
 */
export function registerTradeFieldProvider() {
  return registerProvider('IC-CAT-04', {
    area: 'CAT',
    feature: 'PRD-CAT-015',
    name: 'cross-border trade fields',
    kind: 'mandatory-fields',
    fn: async ({ product, storeId = 1 }) => {
      const missing = [];
      if (product?.internationalDelivery !== true) return { missing, storeId };
      const enabled = await getSettingAsync('cat.crossborder.enabled', storeId);
      if (enabled === false) return { missing, storeId };
      const fields = product.id ? await tradeFieldsAsync({ productId: product.id }) : null;
      if (!fields?.hsCode) missing.push('the customs (HS) code');
      if (!fields?.countryOfOriginId) missing.push('the country of origin');
      return { missing, storeId };
    },
  });
}

/**
 * AC-CAT-015-01-04: the tokens DOC-001 renders on a commercial invoice line. A product with no
 * value gives an empty token; whether that stops the document is the template's business
 * (BR-DOC-002), not CAT's.
 */
export function registerTradeTokensAsync() {
  const token = {
    area: 'CAT',
    feature: 'PRD-CAT-015',
    name: 'product trade fields',
    entityType: 'Product',
    tokens: ['%Product.HsCode%', '%Product.CountryOfOrigin%', '%Product.DutyNote%'],
    fn: async ({ productId }) => {
      const fields = await tradeFieldsAsync({ productId });
      return {
        '%Product.HsCode%': fields?.hsCode ?? '',
        '%Product.CountryOfOrigin%': fields?.countryOfOrigin ?? '',
        '%Product.DutyNote%': fields?.dutyNote ?? '',
      };
    },
  };
  registerProvider('IC-DOC-02', token);
  return {
    registered: true,
    tokens: token.tokens,
    entityType: 'Product',
    host: providers('IC-DOC-02').length > 0,
  };
}

/** What a document asks for, line by line, when DOC-006 renders a commercial invoice. */
export async function invoiceLineTokensAsync({ orderId }) {
  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(orderId));
  const [provider] = providers('IC-DOC-02').filter((p) => p.entityType === 'Product'
    && p.feature === 'PRD-CAT-015');
  const lines = [];
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    const tokens = provider ? await provider.fn({ productId: item.productId }) : {};
    const product = await productRepo().getByIdAsync(Number(item.productId));
    lines.push({
      productId: item.productId,
      name: product?.name ?? null,
      quantity: item.quantity,
      tokens,
    });
  }
  return { ok: true, lines, provider: provider ? 'PRD-CAT-015' : null };
}

/* ============================================== CAT-034 the analytics ========== */

const COUNTER_KINDS = ['views', 'cartAdds', 'wishlistAdds', 'listImpressions', 'listClicks'];

async function addToCounterAsync({
  productId, kind, source = null, at = new Date(), storeId = 1, by = 1,
}) {
  if (!COUNTER_KINDS.includes(kind)) return null;
  const date = dayOf(at);
  const existing = await counterRepo().getOneAsync((c) => Number(c.productId) === Number(productId)
    && c.date === date && (c.source ?? null) === (source ?? null)
    && Number(c.storeId) === Number(storeId));
  if (existing) {
    return counterRepo().updateAsync({
      ...existing, [kind]: Number(existing[kind] ?? 0) + by,
    });
  }
  const row = {
    productId: Number(productId),
    date,
    source: source ?? null,
    storeId: Number(storeId),
    views: 0,
    cartAdds: 0,
    wishlistAdds: 0,
    listImpressions: 0,
    listClicks: 0,
    createdOnUtc: now(),
  };
  row[kind] = by;
  return counterRepo().insertAsync(row);
}

/**
 * AC-CAT-034-02-01, 02-04 and 02-05: the consumers that count. They only add to the daily
 * counters and swallow their own errors, as every consumer in this product does.
 */
export function registerAnalyticsConsumers() {
  subscribe('ModelPreparedEvent<ProductDetailsModel>', {
    area: 'CAT',
    feature: 'PRD-CAT-034',
    name: 'count a product view',
    fn: async ({
      productId, storeId = 1, referer = null, at = undefined,
    }) => {
      await addToCounterAsync({
        productId, kind: 'views', at: at ?? new Date(), storeId,
      });
      // AC-CAT-034-02-05: a view that came from a category page or the search page of the same
      // shop is also a click on that list
      const source = listSourceOfReferer(referer);
      if (source) {
        await addToCounterAsync({
          productId, kind: 'listClicks', source, at: at ?? new Date(), storeId,
        });
      }
    },
  });
  subscribe('ModelPreparedEvent<CatalogProductsModel>', {
    area: 'CAT',
    feature: 'PRD-CAT-034',
    name: 'count the list impressions',
    fn: async ({
      model, categoryId = null, products = [], storeId = 1, at = undefined,
    }) => {
      const source = model === 'CategoryModel' && categoryId !== null
        ? `Category:${categoryId}`
        : 'Search';
      for (const productId of products) {
        // eslint-disable-next-line no-await-in-loop
        await addToCounterAsync({
          productId, kind: 'listImpressions', source, at: at ?? new Date(), storeId,
        });
      }
    },
  });
  subscribe('EntityInsertedEvent<ShoppingCartItem>', {
    area: 'CAT',
    feature: 'PRD-CAT-034',
    name: 'count a cart or wishlist addition',
    fn: async ({
      productId, cartType = 1, storeId = 1, at = undefined,
    }) => {
      await addToCounterAsync({
        productId,
        kind: Number(cartType) === 2 ? 'wishlistAdds' : 'cartAdds',
        at: at ?? new Date(),
        storeId,
      });
    },
  });
  return { consumers: 3, label: CAT_034_LABEL };
}

/** A referer that is a category page or the search page of this shop names the list it came from. */
export function listSourceOfReferer(referer) {
  if (!referer) return null;
  let path = String(referer);
  try {
    path = new URL(String(referer)).pathname;
  } catch { /* a bare path is a path */ }
  const category = /\/category\/(\d+)/.exec(path);
  if (category) return `Category:${category[1]}`;
  if (/\/search/.test(path)) return 'Search';
  return null;
}

export const countersAsync = ({ productId = null, from = null, to = null } = {}) => counterRepo()
  .getAllAsync((c) => (productId === null || Number(c.productId) === Number(productId))
    && (from === null || c.date >= from)
    && (to === null || c.date <= to));

/**
 * AC-CAT-034-01-01: the listing side of the report - the states, the categories, the out-of-stock
 * rate and why listings were turned down.
 */
export async function listingAnalyticsAsync({
  customer = null, from = null, to = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Analytics.View', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Analytics.View',
      message: 'Access denied: Misc.Catalogue.Analytics.View is required.',
    };
  }
  const products = await productRepo().getAllAsync((p) => p.deleted !== true);
  const byState = {};
  const byCategory = {};
  let published = 0;
  let publishedOutOfStock = 0;
  for (const product of products) {
    // eslint-disable-next-line no-await-in-loop
    const state = (await listingStateAsync(product.id))?.state
      ?? (product.published === true ? LISTING_STATE.Published : LISTING_STATE.Draft);
    byState[state] = (byState[state] ?? 0) + 1;
    for (const categoryId of product.categoryIds ?? []) {
      byCategory[categoryId] = byCategory[categoryId] ?? { listings: 0, published: 0, outOfStock: 0 };
      byCategory[categoryId].listings += 1;
    }
    if (state !== LISTING_STATE.Published) continue;
    published += 1;
    const out = Number(product.stockQuantity ?? 0) <= 0
      && (Number(product.manageInventoryMethod ?? 0) === 1 || product.manageInventoryMethod === 'ManageStock');
    if (out) publishedOutOfStock += 1;
    for (const categoryId of product.categoryIds ?? []) {
      byCategory[categoryId].published += 1;
      if (out) byCategory[categoryId].outOfStock += 1;
    }
  }
  // why listings were turned down: the rejected approval steps CAT-022 and CAT-043 write, with
  // the reason the approver had to give (AC-CAT-022-02-02)
  const decisions = (await repository('ApprovalStep').getAllAsync((d) => d.state === 'Rejected'))
    .filter((d) => (from === null || String(d.decidedOnUtc ?? '').slice(0, 10) >= from)
      && (to === null || String(d.decidedOnUtc ?? '').slice(0, 10) <= to));
  const rejections = {};
  for (const decision of decisions) {
    const reason = decision.reasonCode ?? decision.reason ?? 'not stated';
    rejections[reason] = (rejections[reason] ?? 0) + 1;
  }
  const categories = [];
  for (const [categoryId, counts] of Object.entries(byCategory)) {
    // eslint-disable-next-line no-await-in-loop
    const category = await repository('Category').getByIdAsync(Number(categoryId));
    categories.push({
      categoryId: Number(categoryId), name: category?.name ?? null, ...counts,
    });
  }
  return {
    ok: true,
    period: { from, to },
    byState,
    byCategory: categories.sort((a, b) => b.listings - a.listings),
    published,
    publishedOutOfStock,
    outOfStockRate: published === 0 ? 0 : publishedOutOfStock / published,
    rejections,
    rejectionsTotal: decisions.length,
    storeId: Number(storeId),
    label: CAT_034_LABEL,
  };
}

/**
 * AC-CAT-034-02-02, 02-03 and 02-06: the engagement side - views, cart and wishlist additions,
 * orders, conversion, list impressions, list clicks and click-through, per product and per
 * category, with the web-analytics columns when SRC-021 supplies them.
 */
export async function engagementAnalyticsAsync({
  customer = null, from = null, to = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Analytics.View', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Analytics.View',
      message: 'Access denied: Misc.Catalogue.Analytics.View is required.',
    };
  }
  const counters = await countersAsync({ from, to });
  const perProduct = new Map();
  for (const row of counters) {
    const key = Number(row.productId);
    const held = perProduct.get(key) ?? {
      productId: key, views: 0, cartAdds: 0, wishlistAdds: 0, listImpressions: 0, listClicks: 0, bySource: {},
    };
    for (const kind of COUNTER_KINDS) held[kind] += Number(row[kind] ?? 0);
    if (row.source) {
      held.bySource[row.source] = held.bySource[row.source] ?? { listImpressions: 0, listClicks: 0 };
      held.bySource[row.source].listImpressions += Number(row.listImpressions ?? 0);
      held.bySource[row.source].listClicks += Number(row.listClicks ?? 0);
    }
    perProduct.set(key, held);
  }
  // the orders of the period, line by line
  const orders = (await repository('Order').getAllAsync(() => true))
    .filter((o) => (from === null || String(o.createdOnUtc ?? '').slice(0, 10) >= from)
      && (to === null || String(o.createdOnUtc ?? '').slice(0, 10) <= to));
  const ordersPerProduct = new Map();
  for (const order of orders) {
    // eslint-disable-next-line no-await-in-loop
    const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id));
    for (const item of items) {
      ordersPerProduct.set(
        Number(item.productId),
        (ordersPerProduct.get(Number(item.productId)) ?? 0) + 1,
      );
    }
  }
  const rows = [];
  const categoryTotals = new Map();
  for (const [productId, held] of perProduct) {
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(productId);
    const ordersOf = ordersPerProduct.get(productId) ?? 0;
    const row = {
      productId,
      name: product?.name ?? null,
      views: held.views,
      cartAdds: held.cartAdds,
      wishlistAdds: held.wishlistAdds,
      listImpressions: held.listImpressions,
      listClicks: held.listClicks,
      orders: ordersOf,
      conversion: held.views === 0 ? null : ordersOf / held.views,
      clickThrough: held.listImpressions === 0 ? null : held.listClicks / held.listImpressions,
      bySource: held.bySource,
    };
    rows.push(row);
    for (const categoryId of product?.categoryIds ?? []) {
      const totals = categoryTotals.get(Number(categoryId)) ?? {
        categoryId: Number(categoryId),
        views: 0,
        cartAdds: 0,
        wishlistAdds: 0,
        listImpressions: 0,
        listClicks: 0,
        orders: 0,
      };
      totals.views += row.views;
      totals.cartAdds += row.cartAdds;
      totals.wishlistAdds += row.wishlistAdds;
      totals.listImpressions += row.listImpressions;
      totals.listClicks += row.listClicks;
      totals.orders += row.orders;
      categoryTotals.set(Number(categoryId), totals);
    }
  }
  const categories = [];
  for (const totals of categoryTotals.values()) {
    // eslint-disable-next-line no-await-in-loop
    const category = await repository('Category').getByIdAsync(totals.categoryId);
    categories.push({
      ...totals,
      name: category?.name ?? null,
      conversion: totals.views === 0 ? null : totals.orders / totals.views,
      clickThrough: totals.listImpressions === 0 ? null : totals.listClicks / totals.listImpressions,
    });
  }
  // search results are a list of their own, not a category
  const search = rows.reduce((acc, row) => {
    const held = row.bySource.Search;
    if (!held) return acc;
    acc.listImpressions += held.listImpressions;
    acc.listClicks += held.listClicks;
    acc.orders += row.orders;
    acc.views += row.views;
    return acc;
  }, {
    listImpressions: 0, listClicks: 0, orders: 0, views: 0,
  });
  search.clickThrough = search.listImpressions === 0 ? null : search.listClicks / search.listImpressions;
  search.conversion = search.views === 0 ? null : search.orders / search.views;

  // AC-CAT-034-02-03: filter use and bounce rate come from the web-analytics feed of PRD-SRC-021.
  // The SRC chapter names no interface contract for that feed, so the seam is named after the
  // feature that owns it, as PRD-LOG does for the PRD-IAM-025 waiting items.
  const [web] = providers('PRD-SRC-021 web analytics feed');
  let webAnalytics = { available: false, note: 'not available' };
  if (web) {
    try {
      const answer = await web.fn({ from, to, storeId });
      webAnalytics = {
        available: true,
        filterUse: answer?.filterUse ?? null,
        bounceRate: answer?.bounceRate ?? null,
        source: web.feature ?? 'PRD-SRC-021',
      };
    } catch (err) {
      webAnalytics = { available: false, note: 'not available', message: err.message };
    }
  }
  return {
    ok: true,
    period: { from, to },
    products: rows.sort((a, b) => b.views - a.views),
    categories: categories.sort((a, b) => b.views - a.views),
    search,
    webAnalytics,
    webAnalyticsHost: web ? (web.feature ?? 'PRD-SRC-021') : null,
    note: web
      ? null
      : 'the web-analytics feed of PRD-SRC-021 is not installed in this wave, so filter use and bounce rate read "not available"',
    storeId: Number(storeId),
    label: CAT_034_LABEL,
  };
}

/* ============================================== CAT-011 the catalogue API ====== */

export const API_SCOPES = {
  read: 'products.read',
  readUnpublished: 'products.read.unpublished',
  write: 'products.write',
  // PRD-SRC-024 calls the same INT-001 stand-in with the scope its own chapter names
  search: 'search.read',
};
export const API_VERSION = 'v1';

/**
 * The API clients, their tokens, scopes, store limits and rate limits. They belong to PRD-INT-001
 * (decision API-GW); while that host is not installed, CAT keeps them here and says so, and asks
 * the host first as soon as one is registered.
 */
export async function registerApiClientAsync({
  name, token, scopes = [], storeIds = [], rateLimit = null, windowSeconds = 60,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Misc.Catalogue.Feeds.CreateEditDelete', customer)
    && !await authorizeAsync('Security.AccessAdminPanel', customer)) {
    return { ok: false, denied: true, permission: 'Misc.Catalogue.Feeds.CreateEditDelete' };
  }
  const outside = scopes.filter((s) => !Object.values(API_SCOPES).includes(s));
  if (outside.length > 0) {
    return {
      ok: false,
      refused: true,
      message: `${outside.join(', ')} is not in the API scope catalogue`,
      rule: 'BR-INT-006',
      catalogue: Object.values(API_SCOPES),
      nothingCreated: true,
    };
  }
  // PRD-INT-001 owns the registry: as soon as its host is installed the client is registered
  // there and CAT keeps no row of its own (one registry, BR-INT-002).
  const [host] = providers('IC-INT-01');
  if (host) {
    const registered = await host.fn({
      operation: 'RegisterClient',
      name,
      token,
      scopes,
      storeIds,
      rateLimit,
      windowSeconds,
      storeId,
    });
    if (registered?.ok !== true) return registered;
    return {
      ok: true,
      client: registered.client,
      owner: 'PRD-INT-001',
      registeredWithHost: true,
      label: CAT_011_LABEL,
      note: 'API clients, tokens, scopes and rate limits belong to PRD-INT-001; this call registered it there',
    };
  }
  const saved = await clientRepo().insertAsync({
    name,
    token,
    scopes,
    storeIds: storeIds.map(Number),
    rateLimit: rateLimit === null ? null : Number(rateLimit),
    windowSeconds: Number(windowSeconds),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    client: { ...saved, token: '[kept secret]' },
    owner: 'PRD-INT-001',
    label: CAT_011_LABEL,
    note: 'API clients, tokens, scopes and rate limits belong to PRD-INT-001; this registry stands in until that host is installed',
  };
}

export const apiClientsAsync = async () => {
  const [host] = providers('IC-INT-01');
  if (host) {
    const answer = await host.fn({ operation: 'Clients' });
    if (answer?.ok === true) return answer.clients;
  }
  const rows = await clientRepo().getAllAsync(() => true);
  return rows.map((r) => ({ ...r, token: '[kept secret]' }));
};
export const apiCallsAsync = () => callRepo().getAllAsync(() => true);

/** The version policy of BR-INT-003: a published version keeps answering until its retirement. */
export async function apiVersionStateAsync({ version, storeId = 1 }) {
  const retirement = await getSettingAsync(`cat.api.${version}.retirementdate`, storeId);
  if (version !== API_VERSION) {
    return {
      known: false, status: 410, message: `version ${version} is not published`,
    };
  }
  if (retirement && new Date(retirement) < new Date()) {
    return {
      known: true, status: 410, retired: true, retirementDate: retirement,
    };
  }
  return {
    known: true,
    status: 200,
    retired: false,
    deprecated: Boolean(retirement),
    retirementDate: retirement ?? null,
  };
}

export async function authenticateAsync({ token, scope, storeId }) {
  // PRD-INT-001 owns the clients; ask its host first (IC-INT-01)
  const [host] = providers('IC-INT-01');
  if (host) {
    try {
      const answer = await host.fn({ token, scope, storeId });
      if (answer?.ok === true) return { ok: true, client: answer.client, by: host.feature ?? 'PRD-INT-001' };
      return {
        ok: false,
        status: answer?.status ?? 403,
        message: answer?.message ?? 'the API host refused the call',
        by: host.feature ?? 'PRD-INT-001',
      };
    } catch (err) {
      return { ok: false, status: 403, message: err.message, by: host.feature ?? 'PRD-INT-001' };
    }
  }
  if (!token) return { ok: false, status: 401, message: 'no token' };
  const client = await clientRepo().getOneAsync((c) => c.token === token);
  if (!client) return { ok: false, status: 401, message: 'the token is not known' };
  if (!(client.scopes ?? []).includes(scope)) {
    return {
      ok: false, status: 403, message: `the client does not hold ${scope}`, client,
    };
  }
  if ((client.storeIds ?? []).length > 0 && !client.storeIds.map(Number).includes(Number(storeId))) {
    return {
      ok: false, status: 403, message: `the client is not allowed store ${storeId}`, client,
    };
  }
  return { ok: true, client, by: 'PRD-CAT-011 (standing in for PRD-INT-001)' };
}

export async function withinRateLimitAsync({ client, at = new Date() }) {
  if (!client?.rateLimit) {
    return {
      within: true,
      limitStated: false,
      note: 'the rate limit per API client is a client value with no default (BR-INT-004)',
    };
  }
  const since = new Date(at.getTime() - Number(client.windowSeconds ?? 60) * 1000).toISOString();
  // BR-INT-004: the limit counts every call this client made in the window, answered or refused
  const calls = await callRepo().getAllAsync((c) => Number(c.clientId) === Number(client.id)
    && c.atUtc >= since);
  return {
    within: calls.length < Number(client.rateLimit),
    limitStated: true,
    used: calls.length,
    limit: Number(client.rateLimit),
    windowSeconds: Number(client.windowSeconds ?? 60),
  };
}

export async function recordCallAsync({
  client, resource: res, status, message = null, storeId = 1, at = new Date(),
}) {
  return callRepo().insertAsync({
    clientId: client?.id ?? null,
    clientName: client?.name ?? null,
    resource: res,
    status,
    message,
    storeId: Number(storeId),
    atUtc: at.toISOString(),
  });
}

/**
 * AC-CAT-011-01-01 to 01-04 and 02-01: one catalogue API call. Authentication, scopes, store
 * limits and rate limits are PRD-INT-001's rules (BR-INT-002, BR-INT-004); the resources and the
 * write path are CAT's, and a write goes through the one product host, so a product created by
 * the API is Draft and never published (BR-CAT-005).
 */
export async function catalogueApiAsync({
  token = null, version = API_VERSION, resource: wanted, query = {}, body = null,
  storeId = 1, at = new Date(),
}) {
  const versionState = await apiVersionStateAsync({ version, storeId });
  if (versionState.status === 410) {
    const call = await recordCallAsync({
      client: null, resource: wanted, status: 410, message: versionState.message ?? 'retired', storeId, at,
    });
    return {
      ok: false,
      status: 410,
      message: versionState.retired
        ? `version ${version} was retired on ${String(versionState.retirementDate).slice(0, 10)}`
        : versionState.message,
      logged: call.id,
      rule: 'BR-INT-003',
      label: CAT_011_LABEL,
    };
  }
  const scope = wanted === 'products.write' || body !== null
    ? API_SCOPES.write
    : (query.showUnpublished === true ? API_SCOPES.readUnpublished : API_SCOPES.read);
  const auth = await authenticateAsync({ token, scope, storeId });
  if (auth.ok !== true) {
    const call = await recordCallAsync({
      client: auth.client ?? null, resource: wanted, status: auth.status, message: auth.message, storeId, at,
    });
    return {
      ok: false,
      status: auth.status,
      message: auth.message,
      logged: call.id,
      data: null,
      rule: 'BR-INT-002',
      label: CAT_011_LABEL,
    };
  }
  const limit = await withinRateLimitAsync({ client: auth.client, at });
  if (limit.within !== true) {
    const call = await recordCallAsync({
      client: auth.client, resource: wanted, status: 429, message: 'the rate limit of this client is used up', storeId, at,
    });
    return {
      ok: false,
      status: 429,
      message: 'the rate limit of this client is used up',
      logged: call.id,
      limit,
      rule: 'BR-INT-004',
      label: CAT_011_LABEL,
    };
  }

  const deprecation = versionState.deprecated === true
    ? { version, retirementDate: versionState.retirementDate }
    : null;

  if (wanted === 'products.read' || wanted === 'products') {
    const showUnpublished = query.showUnpublished === true
      && (auth.client?.scopes ?? []).includes(API_SCOPES.readUnpublished);
    const since = query.changedSince ?? null;
    const products = await productRepo().getAllAsync((p) => p.deleted !== true);
    const rows = [];
    for (const product of products) {
      // the native store-mapping check: the flag on the product and its StoreMapping rows
      // eslint-disable-next-line no-await-in-loop
      if (!await authorizedForStoreAsync('Product', product, Number(storeId))) continue;
      // eslint-disable-next-line no-await-in-loop
      const state = (await listingStateAsync(product.id))?.state ?? null;
      const onSale = product.published === true && (state === null || state === LISTING_STATE.Published);
      if (!onSale && showUnpublished !== true) continue;
      if (since && String(product.updatedOnUtc ?? product.createdOnUtc ?? '') < String(since)) continue;
      if (query.categoryId && !(product.categoryIds ?? []).map(Number).includes(Number(query.categoryId))) continue;
      // eslint-disable-next-line no-await-in-loop
      const attributes = await repository('ProductAttributeMapping')
        .getAllAsync((m) => Number(m.productId) === Number(product.id));
      rows.push({
        id: product.id,
        name: product.name,
        sku: product.sku ?? null,
        price: product.price,
        published: product.published === true,
        listingState: state,
        stockAvailability: Number(product.stockQuantity ?? 0) > 0 ? 'In stock' : 'Out of stock',
        stockQuantity: product.stockQuantity ?? null,
        categories: (product.categoryIds ?? []).map(Number),
        attributes: attributes.map((m) => ({
          productAttributeId: m.productAttributeId, name: m.name ?? null, isRequired: m.isRequired === true,
        })),
        updatedOnUtc: product.updatedOnUtc ?? product.createdOnUtc ?? null,
      });
    }
    const call = await recordCallAsync({
      client: auth.client, resource: 'products.read', status: 200, storeId, at,
    });
    return {
      ok: true,
      status: 200,
      version,
      data: { products: rows },
      includedUnpublished: showUnpublished === true,
      logged: call.id,
      deprecation,
      authenticatedBy: auth.by,
      label: CAT_011_LABEL,
    };
  }

  if (wanted === 'products.write') {
    const product = body?.product ?? body ?? {};
    const actor = `api client ${auth.client?.name ?? 'unknown'}`;
    // BR-CAT-005: the API never sets Published, so that field is dropped from the change set
    const changes = Object.fromEntries(Object.entries(product)
      .filter(([field]) => !['id', 'published'].includes(field)));
    const written = product.id
      ? await updateProductAsync({
        product: { id: Number(product.id) },
        changes,
        actor,
        path: 'Catalogue API v1 (PRD-CAT-011)',
        storeId,
      })
      : await insertProductAsync({
        product: { ...product, published: false },
        actor,
        path: 'Catalogue API v1 (PRD-CAT-011)',
        storeId,
      });
    const status = written.ok === true ? (product.id ? 200 : 201) : 400;
    const call = await recordCallAsync({
      client: auth.client,
      resource: 'products.write',
      status,
      message: written.ok === true ? null : (written.message ?? 'refused'),
      storeId,
      at,
    });
    const state = written.product ? await listingStateAsync(written.product.id) : null;
    return {
      ok: written.ok === true,
      status,
      version,
      data: written.ok === true
        ? {
          product: {
            id: written.product.id,
            name: written.product.name,
            sku: written.product.sku ?? null,
            published: written.product.published === true,
          },
        }
        : null,
      listingState: state?.state ?? null,
      message: written.message ?? null,
      through: 'IProductService (PRD-CAT-002)',
      logged: call.id,
      deprecation,
      authenticatedBy: auth.by,
      rule: 'BR-CAT-005',
      label: CAT_011_LABEL,
    };
  }

  const call = await recordCallAsync({
    client: auth.client, resource: String(wanted), status: 404, message: 'no such resource', storeId, at,
  });
  return {
    ok: false, status: 404, message: 'no such resource', logged: call.id, label: CAT_011_LABEL,
  };
}

/** What CAT offers the PRD-INT-001 API host once it is installed (IC-CAT-01). */
export function registerCatalogueApiResource() {
  return registerProvider('IC-CAT-01', {
    area: 'CAT',
    feature: 'PRD-CAT-011',
    name: 'catalogue resources v1',
    version: API_VERSION,
    scopes: Object.values(API_SCOPES),
    fn: async (args) => catalogueApiAsync(args),
  });
}
