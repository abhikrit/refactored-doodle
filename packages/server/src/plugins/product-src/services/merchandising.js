// PRD-SRC-007 merchandising widgets and landing pages, PRD-SRC-008 rules-based recommendations
// and PRD-SRC-015 trending and bestsellers.
//
// BR-SRC-070: a dated placement - a banner, a featured category, a featured seller, a campaign
// page or a badge with an end date - is shown only while the current time in the store's time zone
// is between its start and its end; an open end means no end.
// BR-SRC-050: every product in a block is eligible or it is not shown.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { filterEligibleAsync } from './eligibility.js';
import { viewProductAsync } from '../../product-cat/services/catalogue.js';

const now = () => new Date().toISOString();
const menuRepo = () => repository('Menu');
const menuItemRepo = () => repository('MenuItem');
const slideRepo = () => repository('SwiperSlide');
const placementRepo = () => repository('MerchandisingPlacement');
const collectionRepo = () => repository('ProductCollection');
const campaignRepo = () => repository('CampaignPage');

export const MENU_ITEM_TYPES = ['Category', 'Manufacturer', 'Vendor', 'Product', 'Topic', 'CustomLink'];
export const PLACEMENT_KINDS = ['banner', 'featured-category', 'featured-seller', 'ribbon'];

/** BR-SRC-070: is a dated thing showing now? An open end means no end. */
export function inWindow({ startUtc = null, endUtc = null }, at = new Date()) {
  const when = at instanceof Date ? at : new Date(at);
  if (startUtc && new Date(startUtc) > when) return false;
  if (endUtc && new Date(endUtc) < when) return false;
  return true;
}

/* ============================================== SRC-007 the merchandising ====== */

/** AC-SRC-007-01-01: the menus marketing staff build, with the native item types. */
export async function saveMenuItemAsync({
  menuId = null, menuSystemName = null, title, type = 'CustomLink', entityId = null, url = null,
  displayOrder = 0, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('ContentManagement.MenusCreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'ContentManagement.MenusCreateEditDelete',
      message: 'Access denied: ContentManagement.MenusCreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  if (!MENU_ITEM_TYPES.includes(type)) {
    return { ok: false, message: `${type} is not a menu item type`, types: MENU_ITEM_TYPES };
  }
  let menu = menuId ? await menuRepo().getByIdAsync(Number(menuId)) : null;
  if (!menu && menuSystemName) {
    menu = await menuRepo().getOneAsync((m) => m.systemName === menuSystemName);
    if (!menu) {
      menu = await menuRepo().insertAsync({
        name: menuSystemName, systemName: menuSystemName, published: true, storeId: Number(storeId),
      });
    }
  }
  if (!menu) return { ok: false, message: 'a menu item belongs to a menu' };
  const saved = await menuItemRepo().insertAsync({
    menuId: menu.id,
    title,
    menuItemType: type,
    entityId: entityId === null ? null : Number(entityId),
    url,
    displayOrder: Number(displayOrder),
    published: true,
    createdOnUtc: now(),
  });
  return { ok: true, menu: { id: menu.id, systemName: menu.systemName }, item: saved };
}

/** What the storefront shows for one menu, in the order staff set. */
export async function menuAsync({ systemName = 'main', storeId = 1 }) {
  const menu = await menuRepo().getOneAsync((m) => m.systemName === systemName
    || m.name === systemName);
  if (!menu) return { ok: true, menu: null, items: [] };
  const items = (await menuItemRepo().getAllAsync((i) => Number(i.menuId) === Number(menu.id)
    && i.published !== false))
    .sort((a, b) => Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0));
  const rows = [];
  for (const item of items) {
    let target = item.url ?? null;
    if (item.menuItemType === 'Category' && item.entityId) target = `/category/${item.entityId}`;
    if (item.menuItemType === 'Manufacturer' && item.entityId) target = `/manufacturer/${item.entityId}`;
    if (item.menuItemType === 'Product' && item.entityId) target = `/product/${item.entityId}`;
    if (item.menuItemType === 'Topic' && item.entityId) {
      // eslint-disable-next-line no-await-in-loop
      const topic = await repository('Topic').getByIdAsync(Number(item.entityId));
      target = topic ? `/t/${topic.systemName}` : target;
    }
    rows.push({
      id: item.id,
      title: item.title,
      type: item.menuItemType,
      entityId: item.entityId ?? null,
      url: target,
      displayOrder: item.displayOrder ?? 0,
    });
  }
  return {
    ok: true, menu: { id: menu.id, name: menu.name, systemName: menu.systemName }, items: rows, storeId: Number(storeId),
  };
}

/** AC-SRC-007-01-02: the bundled Swiper slider and its autoplay. */
export async function sliderAsync({ storeId = 1 }) {
  const autoplay = await getSettingAsync('swipersettings.autoplay', storeId);
  const delay = await getSettingAsync('swipersettings.autoplaydelay', storeId);
  const slides = (await slideRepo().getAllAsync((s) => s.published !== false
    && Number(s.storeId ?? storeId) === Number(storeId)))
    .sort((a, b) => Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0));
  return {
    ok: true,
    slides: slides.map((s) => ({
      id: s.id, title: s.title ?? null, pictureId: s.pictureId ?? null, url: s.url ?? null,
    })),
    autoplay: autoplay === true,
    autoplayDelayMs: delay === undefined || delay === null ? null : Number(delay),
    plugin: 'Widgets.Swiper (bundled)',
    note: slides.length === 0 ? 'no slide is configured for this shop' : null,
  };
}

/**
 * AC-SRC-007-01-03: a carousel or collection, defined either by a list of products or by a rule
 * (a category, a tag, new, on sale).
 */
export async function saveCollectionAsync({
  id = null, name, widgetZone = 'home_page_top', productIds = [], rule = null,
  startUtc = null, endUtc = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Search.Core.Merchandising.CreateEditDelete', customer)
    && !await authorizeAsync('Configuration.ManageWidgets', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Search.Core.Merchandising.CreateEditDelete',
      nothingChanged: true,
    };
  }
  const existing = id ? await collectionRepo().getByIdAsync(Number(id)) : null;
  const row = {
    name,
    widgetZone,
    productIds: productIds.map(Number),
    rule,
    startUtc,
    endUtc,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await collectionRepo().updateAsync({ ...existing, ...row })
    : await collectionRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, collection: saved };
}

/** What a collection shows: the products of its list or of its rule, eligible ones only. */
export async function collectionProductsAsync({
  collectionId, customer = null, storeId = 1, at = new Date(),
}) {
  const collection = await collectionRepo().getByIdAsync(Number(collectionId));
  if (!collection) return { ok: false, message: 'no such collection' };
  if (!inWindow(collection, at)) {
    return {
      ok: true, shown: false, reason: 'outside its dates', items: [], rule: 'BR-SRC-070',
    };
  }
  let rows = [];
  if ((collection.productIds ?? []).length > 0) {
    for (const productId of collection.productIds) {
      // eslint-disable-next-line no-await-in-loop
      const product = await repository('Product').getByIdAsync(Number(productId));
      if (product) rows.push(product);
    }
  } else if (collection.rule) {
    const all = await repository('Product').getAllAsync((p) => p.deleted !== true);
    const { rule } = collection;
    rows = all.filter((p) => {
      if (rule.categoryId) return (p.categoryIds ?? []).map(Number).includes(Number(rule.categoryId));
      if (rule.tag) return true; // narrowed below, where the tag mapping is read
      if (rule.markAsNew === true) return p.markAsNew === true;
      if (rule.onSale === true) return Number(p.oldPrice ?? 0) > Number(p.price ?? 0);
      return false;
    });
    if (collection.rule.tag) {
      const tag = await repository('ProductTag')
        .getOneAsync((t) => String(t.name).toLowerCase() === String(collection.rule.tag).toLowerCase());
      const mappings = tag
        ? await repository('ProductProductTagMapping')
          .getAllAsync((m) => Number(m.productTagId) === Number(tag.id))
        : [];
      const ids = mappings.map((m) => Number(m.productId));
      rows = rows.filter((p) => ids.includes(Number(p.id)));
    }
  }
  const eligible = await filterEligibleAsync({
    rows, customer, storeId, surface: 'list',
  });
  const items = [];
  for (const product of eligible.rows) {
    // eslint-disable-next-line no-await-in-loop
    items.push(await viewProductAsync(product, { customer, storeId }));
  }
  return {
    ok: true,
    shown: true,
    collection: {
      id: collection.id, name: collection.name, widgetZone: collection.widgetZone, rule: collection.rule ?? null,
    },
    items,
    dropped: eligible.dropped,
  };
}

/** AC-SRC-007-02-01: a dated banner, featured category, featured seller or ribbon. */
export async function savePlacementAsync({
  id = null, kind, title = null, entityId = null, pictureId = null, url = null,
  startUtc = null, endUtc = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Search.Core.Merchandising.CreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Search.Core.Merchandising.CreateEditDelete',
      nothingChanged: true,
    };
  }
  if (!PLACEMENT_KINDS.includes(kind)) {
    return { ok: false, message: `${kind} is not a placement kind`, kinds: PLACEMENT_KINDS };
  }
  const existing = id ? await placementRepo().getByIdAsync(Number(id)) : null;
  const row = {
    kind,
    title,
    entityId: entityId === null ? null : Number(entityId),
    pictureId,
    url,
    startUtc,
    endUtc,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await placementRepo().updateAsync({ ...existing, ...row })
    : await placementRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, placement: saved };
}

/** What is showing now, in the store's own time zone (BR-SRC-070). */
export async function placementsNowAsync({
  kind = null, storeId = 1, at = new Date(),
}) {
  const timeZone = await getSettingAsync('datetimesettings.defaultstoretimezoneid', storeId);
  const rows = await placementRepo().getAllAsync((p) => Number(p.storeId ?? storeId) === Number(storeId)
    && (kind === null || p.kind === kind));
  return {
    ok: true,
    timeZone: timeZone ?? null,
    showing: rows.filter((p) => inWindow(p, at)),
    waiting: rows.filter((p) => p.startUtc && new Date(p.startUtc) > at),
    over: rows.filter((p) => p.endUtc && new Date(p.endUtc) < at),
    rule: 'BR-SRC-070',
    note: 'native Swiper slides carry no dates, so a dated placement is one of these rows',
  };
}

/** AC-SRC-007-03-01: a campaign page built from a topic and blocks, with its own dates. */
export async function saveCampaignPageAsync({
  id = null, slug, topicSystemName, blocks = [], startUtc = null, endUtc = null,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Search.Core.Merchandising.CreateEditDelete', customer)
    && !await authorizeAsync('ContentManagement.TopicsCreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Search.Core.Merchandising.CreateEditDelete',
      nothingChanged: true,
    };
  }
  const existing = id ? await campaignRepo().getByIdAsync(Number(id)) : null;
  const row = {
    slug,
    topicSystemName,
    blocks,
    startUtc,
    endUtc,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await campaignRepo().updateAsync({ ...existing, ...row })
    : await campaignRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, page: saved };
}

export async function campaignPageAsync({
  slug, customer = null, storeId = 1, at = new Date(),
}) {
  const page = await campaignRepo().getOneAsync((p) => p.slug === slug
    && Number(p.storeId ?? storeId) === Number(storeId));
  if (!page) return { ok: false, message: 'no such campaign page' };
  if (!inWindow(page, at)) {
    return {
      ok: true, shown: false, reason: 'outside its dates', rule: 'BR-SRC-070', slug,
    };
  }
  const topic = page.topicSystemName
    ? await repository('Topic').getOneAsync((t) => t.systemName === page.topicSystemName
      && t.published === true)
    : null;
  const blocks = [];
  for (const block of (page.blocks ?? []).slice().sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0))) {
    if (block.type === 'collection' && block.collectionId) {
      // eslint-disable-next-line no-await-in-loop
      const answer = await collectionProductsAsync({
        collectionId: block.collectionId, customer, storeId, at,
      });
      blocks.push({ ...block, items: answer.items ?? [] });
      continue;
    }
    blocks.push(block);
  }
  return {
    ok: true,
    shown: true,
    slug,
    topic: topic ? { systemName: topic.systemName, title: topic.title, body: topic.body } : null,
    blocks,
  };
}

/** AC-SRC-007-04-01: the New and Sale ribbons on a card. */
export async function ribbonsOfAsync({ productId, at = new Date() }) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const ribbons = [];
  if (product.markAsNew === true
    && inWindow({ startUtc: product.markAsNewStartDateTimeUtc, endUtc: product.markAsNewEndDateTimeUtc }, at)) {
    ribbons.push({ kind: 'New', label: 'New' });
  }
  if (Number(product.oldPrice ?? 0) > Number(product.price ?? 0)) {
    ribbons.push({ kind: 'Sale', label: 'Sale' });
  }
  return { ok: true, productId: Number(productId), ribbons };
}

/* ============================================== SRC-008 the rules blocks ====== */

/** Related, cross-sell, also-bought, recently viewed and new arrivals - every one native. */
export async function recommendationBlockAsync({
  block, productId = null, customer = null, recentlyViewed = [], storeId = 1,
}) {
  const settings = {};
  let rows = [];
  let limit = null;
  if (block === 'related') {
    const mappings = await repository('RelatedProduct')
      .getAllAsync((r) => Number(r.productId1) === Number(productId));
    for (const mapping of mappings) {
      // eslint-disable-next-line no-await-in-loop
      const product = await repository('Product').getByIdAsync(Number(mapping.productId2));
      if (product) rows.push(product);
    }
  } else if (block === 'cross-sell') {
    limit = Number((await getSettingAsync('shoppingcartsettings.crosssellsnumber', storeId)) ?? 0);
    settings['shoppingcartsettings.crosssellsnumber'] = limit;
    const items = await repository('ShoppingCartItem').getAllAsync((i) => (customer?.id
      ? Number(i.customerId) === Number(customer.id)
      : false));
    const wanted = new Set();
    for (const item of items) {
      // eslint-disable-next-line no-await-in-loop
      const mappings = await repository('CrossSellProduct')
        .getAllAsync((c) => Number(c.productId1) === Number(item.productId));
      for (const mapping of mappings) wanted.add(Number(mapping.productId2));
    }
    for (const id of wanted) {
      // eslint-disable-next-line no-await-in-loop
      const product = await repository('Product').getByIdAsync(Number(id));
      if (product) rows.push(product);
    }
  } else if (block === 'also-purchased') {
    const enabled = await getSettingAsync('catalogsettings.productsalsopurchasedenabled', storeId);
    settings['catalogsettings.productsalsopurchasedenabled'] = enabled ?? null;
    if (enabled !== true) {
      return {
        ok: true, block, shown: false, items: [], settings,
      };
    }
    limit = Number((await getSettingAsync('catalogsettings.productsalsopurchasednumber', storeId)) ?? 4);
    settings['catalogsettings.productsalsopurchasednumber'] = limit;
    const lines = await repository('OrderItem')
      .getAllAsync((i) => Number(i.productId) === Number(productId));
    const orderIds = [...new Set(lines.map((l) => Number(l.orderId)))];
    const together = new Map();
    for (const orderId of orderIds) {
      // eslint-disable-next-line no-await-in-loop
      const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(orderId));
      for (const item of items) {
        if (Number(item.productId) === Number(productId)) continue;
        together.set(Number(item.productId), (together.get(Number(item.productId)) ?? 0) + 1);
      }
    }
    const ordered = [...together.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    for (const id of ordered) {
      // eslint-disable-next-line no-await-in-loop
      const product = await repository('Product').getByIdAsync(Number(id));
      if (product) rows.push(product);
    }
  } else if (block === 'recently-viewed') {
    const enabled = await getSettingAsync('catalogsettings.recentlyviewedproductsenabled', storeId);
    settings['catalogsettings.recentlyviewedproductsenabled'] = enabled ?? null;
    if (enabled !== true) {
      return {
        ok: true, block, shown: false, items: [], settings,
      };
    }
    limit = Number((await getSettingAsync('catalogsettings.recentlyviewedproductsnumber', storeId)) ?? 3);
    settings['catalogsettings.recentlyviewedproductsnumber'] = limit;
    for (const id of recentlyViewed) {
      // eslint-disable-next-line no-await-in-loop
      const product = await repository('Product').getByIdAsync(Number(id));
      if (product) rows.push(product);
    }
  } else if (block === 'new-products') {
    const enabled = await getSettingAsync('catalogsettings.newproductsenabled', storeId);
    settings['catalogsettings.newproductsenabled'] = enabled ?? null;
    if (enabled !== true) {
      return {
        ok: true, block, shown: false, items: [], settings,
      };
    }
    rows = (await repository('Product').getAllAsync((p) => p.markAsNew === true && p.deleted !== true))
      .filter((p) => inWindow({
        startUtc: p.markAsNewStartDateTimeUtc, endUtc: p.markAsNewEndDateTimeUtc,
      }));
  } else {
    return { ok: false, message: `${block} is not a recommendation block` };
  }

  const eligible = await filterEligibleAsync({
    rows, customer, storeId, surface: 'list',
  });
  const kept = limit === null || limit === 0
    ? eligible.rows
    : eligible.rows.slice(0, limit);
  const items = [];
  for (const product of kept) {
    // eslint-disable-next-line no-await-in-loop
    items.push(await viewProductAsync(product, { customer, storeId }));
  }
  return {
    ok: true,
    block,
    shown: true,
    items,
    limit,
    dropped: eligible.dropped,
    settings,
    rule: 'BR-SRC-050',
  };
}

/* ============================================== SRC-015 trending ============== */

const trendRepo = () => repository('TrendingAggregate');

/**
 * AC-SRC-015-02-01: the aggregation task. Trending is the growth of views and units sold in the
 * latest window against the one before it (Proposed, because no source states the measure).
 */
export async function runTrendingTaskAsync({ storeId = 1, at = new Date() }) {
  const days = await getSettingAsync('srcsettings.trendingwindowdays', storeId);
  const window_ = Number(days ?? 7);
  const latestFrom = new Date(at.getTime() - window_ * 86400000);
  const previousFrom = new Date(at.getTime() - 2 * window_ * 86400000);
  const counters = await repository('ProductDailyCounter').getAllAsync(() => true);
  const orders = await repository('Order').getAllAsync((o) => String(o.orderStatus ?? '') !== 'Cancelled');
  const sold = new Map();
  for (const order of orders) {
    const when = new Date(order.createdOnUtc ?? at);
    // eslint-disable-next-line no-await-in-loop
    const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id));
    for (const item of items) {
      const key = Number(item.productId);
      const bucket = when >= latestFrom ? 'latest' : (when >= previousFrom ? 'previous' : null);
      if (!bucket) continue;
      const row = sold.get(key) ?? { latest: 0, previous: 0 };
      row[bucket] += Number(item.quantity ?? 0);
      sold.set(key, row);
    }
  }
  const viewed = new Map();
  for (const counter of counters) {
    const when = new Date(counter.date);
    const bucket = when >= latestFrom ? 'latest' : (when >= previousFrom ? 'previous' : null);
    if (!bucket) continue;
    const key = Number(counter.productId);
    const row = viewed.get(key) ?? { latest: 0, previous: 0 };
    row[bucket] += Number(counter.views ?? 0);
    viewed.set(key, row);
  }
  const productIds = [...new Set([...sold.keys(), ...viewed.keys()])];
  const written = [];
  for (const productId of productIds) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(productId);
    if (!product) continue;
    const views = viewed.get(productId) ?? { latest: 0, previous: 0 };
    const units = sold.get(productId) ?? { latest: 0, previous: 0 };
    const growth = (views.latest + units.latest) - (views.previous + units.previous);
    const row = {
      productId,
      categoryIds: (product.categoryIds ?? []).map(Number),
      views: views.latest,
      viewsBefore: views.previous,
      units: units.latest,
      unitsBefore: units.previous,
      growth,
      windowDays: window_,
      computedOnUtc: now(),
      storeId: Number(storeId),
    };
    // eslint-disable-next-line no-await-in-loop
    const existing = await trendRepo().getOneAsync((t) => Number(t.productId) === Number(productId)
      && Number(t.storeId) === Number(storeId));
    // eslint-disable-next-line no-await-in-loop
    written.push(existing
      ? await trendRepo().updateAsync({ ...existing, ...row })
      : await trendRepo().insertAsync(row));
  }
  return {
    ok: true,
    aggregated: written.length,
    windowDays: window_,
    windowStated: days !== undefined && days !== null,
    note: days === undefined || days === null
      ? 'the trending window and the refresh interval are client values with no default (srcsettings.trendingwindowdays, srcsettings.trendingrefreshminutes)'
      : null,
    measure: 'growth of views and units sold in the latest window against the one before it',
  };
}

/** AC-SRC-015-01-01 to 01-03: the bestsellers, most viewed and trending lists. */
export async function popularListsAsync({
  list = 'bestsellers', categoryId = null, district = null, customer = null, storeId = 1,
}) {
  const settings = {};
  let rows = [];
  let limit = null;
  if (list === 'bestsellers') {
    const onHome = await getSettingAsync('catalogsettings.showbestsellersonhomepage', storeId);
    limit = Number((await getSettingAsync('catalogsettings.numberofbestsellersonhomepage', storeId)) ?? 4);
    settings['catalogsettings.showbestsellersonhomepage'] = onHome ?? null;
    settings['catalogsettings.numberofbestsellersonhomepage'] = limit;
    if (onHome !== true) {
      return {
        ok: true, list, shown: false, items: [], settings,
      };
    }
    const { unitsSoldAsync } = await import('./sorting.js');
    const products = await repository('Product').getAllAsync((p) => p.deleted !== true);
    const counted = [];
    for (const product of products) {
      // eslint-disable-next-line no-await-in-loop
      const units = await unitsSoldAsync({ productId: product.id, days: null });
      if (units > 0) counted.push({ product, units });
    }
    rows = counted.sort((a, b) => b.units - a.units).map((row) => row.product);
  } else if (list === 'most-viewed' || list === 'trending') {
    const aggregates = await trendRepo().getAllAsync((t) => Number(t.storeId) === Number(storeId));
    const narrowed = categoryId === null
      ? aggregates
      : aggregates.filter((t) => (t.categoryIds ?? []).map(Number).includes(Number(categoryId)));
    const sorted = list === 'most-viewed'
      ? narrowed.sort((a, b) => Number(b.views) - Number(a.views))
      : narrowed.sort((a, b) => Number(b.growth) - Number(a.growth));
    for (const aggregate of sorted) {
      // eslint-disable-next-line no-await-in-loop
      const product = await repository('Product').getByIdAsync(Number(aggregate.productId));
      if (product) rows.push(product);
    }
  } else {
    return { ok: false, message: `${list} is not a list this feature keeps` };
  }

  // the region of the shopper's district, where one was chosen
  if (district !== null) {
    const { productLocationsAsync } = await import('./location.js');
    const kept = [];
    for (const product of rows) {
      // eslint-disable-next-line no-await-in-loop
      const where = await productLocationsAsync({ productId: product.id, storeId });
      if ((where.locations ?? []).some((l) => String(l.district ?? '').toLowerCase()
        === String(district).toLowerCase())) kept.push(product);
    }
    rows = kept;
  }

  const eligible = await filterEligibleAsync({
    rows, customer, storeId, surface: 'list',
  });
  const kept = limit === null ? eligible.rows : eligible.rows.slice(0, limit);
  const items = [];
  for (const product of kept) {
    // eslint-disable-next-line no-await-in-loop
    items.push(await viewProductAsync(product, { customer, storeId }));
  }
  return {
    ok: true,
    list,
    shown: true,
    items,
    categoryId: categoryId === null ? null : Number(categoryId),
    district,
    dropped: eligible.dropped,
    settings,
    rule: 'BR-SRC-050',
  };
}
