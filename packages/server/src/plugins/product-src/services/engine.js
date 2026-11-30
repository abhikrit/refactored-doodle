// PRD-SRC-001 keyword search, PRD-SRC-002 search-as-you-type and PRD-SRC-003 faceted filters.
//
// BR-SRC-001: every keyword search goes through IProductService.SearchProductsAsync, which
// PRD-CAT-002 owns. Without a provider it is the native database search; with the SRC provider
// selected (CatalogSettings.ActiveSearchProviderSystemName) the provider answers; and from 5.00
// an active AI recommendation provider is asked before the ISearchProvider (BR-SRC-150).
// BR-SRC-002: the provider returns product ids in relevance order for the keywords only; the
// native filters then run and the provider order is kept only when the sort is "position".
// BR-SRC-012: the seller, in-stock and location filters are IC-SRC-02 providers registered as
// IC-CAT-04 search contributors of the single CAT-002 override; SRC overrides nothing itself.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { resource } from '../../../core/messages.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { searchProductsAsync as hostSearchAsync } from '../../product-cat/services/products.js';
import { viewProductAsync } from '../../product-cat/services/catalogue.js';

export const SEARCH_PATH = {
  Ai: 'ai recommendation provider',
  Provider: 'ISearchProvider',
  Native: 'native standard search',
};

/** The native sort values of 5.00.1, plus the two SRC-005 adds (BR-SRC-030). */
export const SORT_VALUES = [
  { value: 'position', label: 'Position', native: true },
  { value: 'name-asc', label: 'Name: A to Z', native: true },
  { value: 'name-desc', label: 'Name: Z to A', native: true },
  { value: 'price-asc', label: 'Price: Low to High', native: true },
  { value: 'price-desc', label: 'Price: High to Low', native: true },
  { value: 'created-desc', label: 'Created on', native: true },
  { value: 'popularity', label: 'Popularity', native: false, feature: 'PRD-SRC-005' },
  { value: 'origin', label: 'Origin', native: false, feature: 'PRD-SRC-005' },
];

/* ============================================== the providers =================== */

/** The selected ISearchProvider, by the native setting that names it. */
export async function activeSearchProviderAsync(storeId = 1) {
  const systemName = await getSettingAsync('catalogsettings.activesearchprovidersystemname', storeId);
  if (!systemName) return null;
  return providers('ISearchProvider').find((p) => p.systemName === systemName) ?? null;
}

/** The selected AI recommendation provider, which 5.00 asks before the ISearchProvider. */
export async function activeAiProviderAsync(storeId = 1) {
  const systemName = await getSettingAsync(
    'artificialintelligencesettings.activeairecommendationprovidersystemname',
    storeId,
  );
  if (!systemName) return null;
  return providers('IAIRecommendationProvider').find((p) => p.systemName === systemName) ?? null;
}

/* ============================================== the search ====================== */

const lower = (value) => String(value ?? '').trim().toLowerCase();

async function categoryAndChildrenAsync(categoryId) {
  const all = await repository('Category').getAllAsync(() => true);
  const out = [Number(categoryId)];
  let frontier = [Number(categoryId)];
  while (frontier.length > 0) {
    const next = all.filter((c) => frontier.includes(Number(c.parentCategoryId))).map((c) => Number(c.id));
    const fresh = next.filter((id) => !out.includes(id));
    out.push(...fresh);
    frontier = fresh;
  }
  return out;
}

/**
 * One keyword search. The order of the paths is BR-SRC-150: the AI provider, then the
 * ISearchProvider, then the native search; a provider that fails or finds nothing falls back when
 * the matching UseStandardSearchWhenNoResults setting is on.
 */
export async function searchAsync({
  q = '', keywords = null, categoryId = null, includeSubcategories = true, vendorId = null,
  manufacturerId = null, minPrice = null, maxPrice = null, inStockOnly = false, pickupOnly = false,
  district = null, deliveryOption = null, radiusKm = null, latitude = null, longitude = null,
  outletId = null,
  searchDescriptions = false, searchTags = false, specs = {}, specificationOptionIds = [],
  sort = 'position', page = 1, pageSize = 12, customer = null, storeId = 1, languageId = null,
  showHidden = false, searchPage = false,
} = {}) {
  const term = lower(keywords ?? q);
  const notes = [];

  // AC-SRC-001-01-05: a term shorter than the minimum runs no search at all
  const minimumLength = await getSettingAsync('catalogsettings.productsearchtermminimumlength', storeId);
  if (term !== '' && minimumLength !== undefined && minimumLength !== null
    && term.length < Number(minimumLength)) {
    return {
      ok: false,
      searched: false,
      items: [],
      total: 0,
      messageKey: 'Search.SearchTermMinimumLengthIsNCharacters',
      // the native locale resource of 5.00.1; the SRC chapter's own message table does not carry
      // it, because the message is nopCommerce's own
      message: `Search term must be at least ${minimumLength} characters.`,
      minimumLength: Number(minimumLength),
      native: true,
    };
  }

  const categoryIds = categoryId === null
    ? []
    : (includeSubcategories === true
      ? await categoryAndChildrenAsync(categoryId)
      : [Number(categoryId)]);

  // the scoped search context the IC-SRC-02 contributors read (BR-SRC-012)
  const searchContext = {
    sort,
    vendorId: vendorId === null ? null : Number(vendorId),
    inStockOnly: inStockOnly === true,
    pickupOnly: pickupOnly === true,
    district,
    deliveryOption,
    radiusKm: radiusKm === null || radiusKm === '' ? null : Number(radiusKm),
    latitude: latitude === '' ? null : latitude,
    longitude: longitude === '' ? null : longitude,
    outletId: outletId === null || outletId === '' ? null : Number(outletId),
    customer,
    searchPage: searchPage === true,
    keywords: term,
    storeId: Number(storeId),
  };

  let path = SEARCH_PATH.Native;
  let orderedIds = null;
  let providerError = null;

  if (term !== '' && showHidden !== true) {
    const ai = await activeAiProviderAsync(storeId);
    if (ai) {
      const answer = await askProviderAsync(ai, {
        keywords: term, customer, storeId, languageId,
      });
      if (answer.ok === true && answer.productIds.length > 0) {
        path = SEARCH_PATH.Ai;
        orderedIds = answer.productIds;
      } else {
        providerError = answer.error ?? null;
        const fallback = await getSettingAsync('artificialintelligencesettings.usestandardsearchwhennoresults', storeId);
        notes.push(answer.error
          ? `the AI recommendation provider failed (${answer.error})`
          : 'the AI recommendation provider returned no product');
        if (fallback !== true) {
          // BR-SRC-150 forbids the native path without the keywords, so nothing is returned
          return {
            ok: true,
            searched: true,
            path: SEARCH_PATH.Ai,
            items: [],
            total: 0,
            page: 1,
            pageSize,
            pages: 1,
            sort,
            notes,
            refusedUnfilteredList: true,
            rule: 'BR-SRC-150',
            setting: 'artificialintelligencesettings.usestandardsearchwhennoresults',
          };
        }
      }
    }
    if (orderedIds === null) {
      const provider = await activeSearchProviderAsync(storeId);
      if (provider) {
        const answer = await askProviderAsync(provider, {
          keywords: term, customer, storeId, languageId,
        });
        if (answer.ok === true && answer.productIds.length > 0) {
          path = SEARCH_PATH.Provider;
          orderedIds = answer.productIds;
        } else {
          providerError = answer.error ?? providerError;
          const fallback = await getSettingAsync('catalogsettings.usestandardsearchwhennoresults', storeId);
          notes.push(answer.error
            ? `the search provider failed (${answer.error})`
            : 'the search provider returned no product');
          if (fallback !== true) {
            return {
              ok: true,
              searched: true,
              path: SEARCH_PATH.Provider,
              items: [],
              total: 0,
              page: 1,
              pageSize,
              pages: 1,
              sort,
              notes,
              setting: 'catalogsettings.usestandardsearchwhennoresults',
            };
          }
        }
      }
    }
  }

  // the host query: the native filters, then the IC-CAT-04 contributors, then the ordering
  const host = await hostSearchAsync({
    keywords: orderedIds === null && term !== '' ? term : null,
    categoryIds,
    vendorId: vendorId === null ? null : Number(vendorId),
    manufacturerIds: manufacturerId === null ? [] : [Number(manufacturerId)],
    showHidden,
    orderBy: sort,
    pageIndex: 0,
    pageSize: 100000,
    searchContext,
    storeId,
    searchDescriptions: searchDescriptions === true,
    searchProductTags: searchTags === true,
    languageId,
    priceMin: minPrice === null || minPrice === '' ? null : Number(minPrice),
    priceMax: maxPrice === null || maxPrice === '' ? null : Number(maxPrice),
    specificationOptionIds,
  });

  let rows = host.items;
  // the native ACL: a product limited to roles is shown only to those roles
  const roles = customer?.roles ?? ['Guests'];
  rows = rows.filter((p) => !(p.subjectToAcl === true && (p.limitedToCustomerRoles ?? []).length > 0)
    || (p.limitedToCustomerRoles ?? []).some((r) => roles.includes(r)));
  // the store scope of PRD-PLT-013
  const { filterForStoreAsync } = await import('../../../core/store-mapping.js');
  rows = await filterForStoreAsync('Product', rows, Number(storeId));

  // the specification values a shopper ticked by name (the prototype's own facet keys)
  for (const [key, value] of Object.entries(specs ?? {})) {
    if (!value) continue;
    const wanted = Array.isArray(value) ? value.map(String) : [String(value)];
    rows = rows.filter((p) => wanted.includes(String((p.specifications ?? {})[key] ?? '')));
  }

  if (orderedIds !== null) {
    // BR-SRC-002: the provider order is kept only when the sort is "position"
    const order = new Map(orderedIds.map((id, index) => [Number(id), index]));
    rows = rows.filter((p) => order.has(Number(p.id)));
    if (sort === 'position' || sort === 'relevance') {
      rows = rows.sort((a, b) => order.get(Number(a.id)) - order.get(Number(b.id)));
    }
  }

  const total = rows.length;
  const from = (Math.max(1, Number(page)) - 1) * Number(pageSize);
  const pageRows = rows.slice(from, from + Number(pageSize));
  const items = [];
  for (const product of pageRows) {
    // eslint-disable-next-line no-await-in-loop
    items.push(await viewProductAsync(product, { customer, storeId }));
  }

  return {
    ok: true,
    searched: true,
    path,
    providerError,
    items,
    total,
    page: Math.max(1, Number(page)),
    pageSize: Number(pageSize),
    pages: Math.max(1, Math.ceil(total / Number(pageSize))),
    sort,
    sortOptions: await sortOptionsAsync({ storeId, searchPage, path }),
    facets: await facetsAsync({ rows, storeId, customer }),
    contributors: host.contributors,
    orderedBy: orderedIds === null ? host.orderedBy : `${path} (relevance order kept for position)`,
    notes,
    through: 'IProductService.SearchProductsAsync (PRD-CAT-002 host)',
  };
}

async function askProviderAsync(provider, args) {
  try {
    const answer = await provider.fn(args);
    const ids = Array.isArray(answer) ? answer : (answer?.productIds ?? []);
    return { ok: true, productIds: ids.map(Number) };
  } catch (err) {
    return { ok: false, productIds: [], error: err.message };
  }
}

/* ============================================== SRC-005 the sort list ========== */

export async function sortOptionsAsync({ storeId = 1, searchPage = false, path = null } = {}) {
  const allowed = await getSettingAsync('catalogsettings.allowproductsorting', storeId);
  if (allowed === false) return [];
  const disabled = (await getSettingAsync('catalogsettings.productsortingenumdisabled', storeId)) ?? [];
  const order = (await getSettingAsync('catalogsettings.productsortingenumdisplayorder', storeId)) ?? [];
  const rows = SORT_VALUES
    .filter((o) => !disabled.map(String).includes(o.value))
    .map((o) => ({
      ...o,
      // AC-SRC-005-01-02: on the search page the provider's own order is called relevance
      label: o.value === 'position' && searchPage === true && path !== SEARCH_PATH.Native
        ? resource('Src.SortRelevance')
        : o.label,
      labelKey: o.value === 'position' && searchPage === true ? 'Src.SortRelevance' : null,
    }));
  if (order.length === 0) return rows;
  return rows.sort((a, b) => {
    const ia = order.map(String).indexOf(a.value);
    const ib = order.map(String).indexOf(b.value);
    return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
  });
}

/* ============================================== SRC-003 the facets ============= */

/** The facets built from the result set, each switched on by its own setting. */
export async function facetsAsync({ rows, storeId = 1, customer = null }) {
  const priceOn = await getSettingAsync('catalogsettings.enablepricerangefiltering', storeId);
  const specsOn = await getSettingAsync('catalogsettings.enablespecificationattributefiltering', storeId);
  const brandsOn = await getSettingAsync('catalogsettings.enablemanufacturerfiltering', storeId);
  const sellerOn = await getSettingAsync('srcsettings.sellerfacetenabled', storeId);
  const stockOn = await getSettingAsync('srcsettings.instockfacetenabled', storeId);
  const locationOn = await getSettingAsync('srcsettings.locationfacetenabled', storeId);

  const count = (fn) => rows.reduce((acc, p) => {
    const key = fn(p);
    if (key === null || key === undefined) return acc;
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});

  const vendors = await repository('Vendor').getAllAsync(() => true);
  const manufacturers = await repository('Manufacturer').getAllAsync(() => true);
  const categories = await repository('Category').getAllAsync(() => true);
  const priced = rows.filter((p) => p.callForPrice !== true).map((p) => Number(p.price ?? 0));

  const specKeys = [...new Set(rows.flatMap((p) => Object.keys(p.specifications ?? {})))];
  const { sellableAsync } = await import('./eligibility.js').catch(() => ({ sellableAsync: null }));

  const inStock = [];
  for (const product of rows) {
    // eslint-disable-next-line no-await-in-loop
    const sellable = sellableAsync ? await sellableAsync({ product }) : Number(product.stockQuantity ?? 0) > 0;
    if (sellable) inStock.push(product.id);
  }

  return {
    price: priceOn === false || priced.length === 0
      ? null
      : { min: Math.min(...priced), max: Math.max(...priced), enabled: priceOn === true },
    specifications: specsOn === false
      ? []
      : specKeys.map((key) => ({
        key,
        values: Object.entries(count((p) => (p.specifications ?? {})[key] ?? null))
          .map(([value, n]) => ({ value, count: n })),
      })).filter((s) => s.values.length > 1),
    manufacturers: brandsOn === false
      ? []
      : Object.entries(count((p) => p.manufacturerId ?? null)).map(([id, n]) => ({
        id: Number(id),
        name: manufacturers.find((m) => Number(m.id) === Number(id))?.name ?? `Brand ${id}`,
        count: n,
      })),
    vendors: sellerOn === true
      ? Object.entries(count((p) => p.vendorId ?? null))
        .map(([id, n]) => ({
          id: Number(id),
          name: vendors.find((v) => Number(v.id) === Number(id))?.name ?? `Seller ${id}`,
          count: n,
          active: vendors.find((v) => Number(v.id) === Number(id))?.active !== false,
        }))
        .filter((v) => v.active === true)
      : [],
    sellerFacetEnabled: sellerOn === true,
    inStock: stockOn === true ? { count: inStock.length, enabled: true } : null,
    inStockFacetEnabled: stockOn === true,
    locationFacetEnabled: locationOn === true,
    categories: Object.entries(count((p) => (p.categoryIds ?? [])[0] ?? null)).map(([id, n]) => ({
      id: Number(id),
      name: categories.find((c) => Number(c.id) === Number(id))?.name ?? `Category ${id}`,
      count: n,
    })),
    settings: {
      'catalogsettings.enablepricerangefiltering': priceOn ?? null,
      'catalogsettings.enablespecificationattributefiltering': specsOn ?? null,
      'catalogsettings.enablemanufacturerfiltering': brandsOn ?? null,
      'srcsettings.sellerfacetenabled': sellerOn ?? null,
      'srcsettings.instockfacetenabled': stockOn ?? null,
      'srcsettings.locationfacetenabled': locationOn ?? null,
    },
  };
}

/* ============================================== SRC-002 the suggestions ======== */

/**
 * AC-SRC-002-01-01 to 01-05: the suggestions while the shopper types. Everything here is a native
 * setting, and the suggestions come from the same SearchProductsAsync, so the provider that
 * answers the search answers the suggestions too.
 */
export async function suggestAsync({
  q = '', categoryId = null, customer = null, storeId = 1, languageId = null,
} = {}) {
  const enabled = await getSettingAsync('catalogsettings.productsearchautocompleteenabled', storeId);
  if (enabled !== true) {
    return {
      ok: true, enabled: false, items: [], setting: 'catalogsettings.productsearchautocompleteenabled',
    };
  }
  const term = lower(q);
  const minimumLength = await getSettingAsync('catalogsettings.productsearchtermminimumlength', storeId);
  if (term === '' || (minimumLength !== undefined && minimumLength !== null
    && term.length < Number(minimumLength))) {
    return {
      ok: true,
      enabled: true,
      items: [],
      tooShort: true,
      minimumLength: minimumLength === undefined ? null : Number(minimumLength),
    };
  }
  const configured = await getSettingAsync('catalogsettings.productsearchautocompletenumberofproducts', storeId);
  // native: 0 (or unset) means ten suggestions
  const number = Number(configured ?? 0) === 0 ? 10 : Number(configured);
  const withPictures = await getSettingAsync('catalogsettings.showproductimagesinsearchautocomplete', storeId);
  const linkToAll = await getSettingAsync('catalogsettings.showlinktoallresultinsearchautocomplete', storeId);
  const boxCategories = await getSettingAsync('catalogsettings.showsearchboxcategories', storeId);

  const found = await searchAsync({
    q: term,
    categoryId: boxCategories === true ? categoryId : null,
    includeSubcategories: true,
    sort: 'position',
    page: 1,
    pageSize: number + 1,
    customer,
    storeId,
    languageId,
  });
  const items = found.items.slice(0, number).map((p) => ({
    id: p.id,
    name: p.name,
    sku: p.sku ?? null,
    price: p.callForPrice === true ? null : p.price,
    picture: withPictures === true ? (p.picture ?? null) : null,
  }));
  return {
    ok: true,
    enabled: true,
    items,
    number,
    picturesShown: withPictures === true,
    linkToAllResults: linkToAll === true && found.total > items.length
      ? { label: 'View all results', total: found.total }
      : null,
    categoryApplied: boxCategories === true && categoryId !== null ? Number(categoryId) : null,
    path: found.path,
  };
}

/* ============================================== SRC-001 the tag pages ========= */

/** AC-SRC-001-03-01: a tag page lists the products carrying that tag, with paging. */
export async function productsByTagAsync({
  tagId = null, tagName = null, page = 1, customer = null, storeId = 1,
}) {
  const tag = tagId !== null
    ? await repository('ProductTag').getByIdAsync(Number(tagId))
    : await repository('ProductTag').getOneAsync((t) => lower(t.name) === lower(tagName));
  if (!tag) return { ok: false, message: 'no such tag' };
  const mappings = await repository('ProductProductTagMapping')
    .getAllAsync((m) => Number(m.productTagId) === Number(tag.id));
  const ids = mappings.map((m) => Number(m.productId));
  const pageSize = Number((await getSettingAsync('catalogsettings.productsbytagpagesize', storeId)) ?? 12);
  const priceFilter = await getSettingAsync('catalogsettings.productsbytagpricerangefiltering', storeId);
  const all = (await repository('Product').getAllAsync((p) => p.published === true
    && p.deleted !== true && ids.includes(Number(p.id))));
  const { filterForStoreAsync } = await import('../../../core/store-mapping.js');
  const rows = await filterForStoreAsync('Product', all, Number(storeId));
  const from = (Math.max(1, Number(page)) - 1) * pageSize;
  const items = [];
  for (const product of rows.slice(from, from + pageSize)) {
    // eslint-disable-next-line no-await-in-loop
    items.push(await viewProductAsync(product, { customer, storeId }));
  }
  const priced = rows.filter((p) => p.callForPrice !== true).map((p) => Number(p.price ?? 0));
  return {
    ok: true,
    tag: { id: tag.id, name: tag.name },
    items,
    total: rows.length,
    page: Math.max(1, Number(page)),
    pageSize,
    pages: Math.max(1, Math.ceil(rows.length / pageSize)),
    priceFilter: priceFilter === true && priced.length > 0
      ? { min: Math.min(...priced), max: Math.max(...priced) }
      : null,
  };
}

/**
 * The tags of a product. Native nopCommerce keeps ProductTag and its mapping and edits them on
 * the product page; no CAT feature of this product claims them, and PRD-SRC-001 is the feature
 * that shows them, so the writes live here behind the native permission
 * Catalog.ProductTagsCreateEditDelete.
 */
export async function setProductTagsAsync({
  productId, tags = [], customer = null, storeId = 1,
}) {
  const { authorizeAsync } = await import('../../../core/permissions.js');
  if (!await authorizeAsync('Catalog.ProductTagsCreateEditDelete', customer)
    && !await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Catalog.ProductTagsCreateEditDelete',
      nothingChanged: true,
    };
  }
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const wanted = [];
  for (const name of tags) {
    const clean = String(name).trim();
    if (clean === '') continue;
    // eslint-disable-next-line no-await-in-loop
    const existing = await repository('ProductTag').getOneAsync((t) => lower(t.name) === lower(clean));
    // eslint-disable-next-line no-await-in-loop
    wanted.push(existing ?? await repository('ProductTag').insertAsync({
      name: clean, createdOnUtc: new Date().toISOString(),
    }));
  }
  const held = await repository('ProductProductTagMapping')
    .getAllAsync((m) => Number(m.productId) === Number(productId));
  for (const mapping of held) {
    if (!wanted.some((t) => Number(t.id) === Number(mapping.productTagId))) {
      // eslint-disable-next-line no-await-in-loop
      await repository('ProductProductTagMapping').deleteAsync(mapping);
    }
  }
  for (const tag of wanted) {
    if (held.some((m) => Number(m.productTagId) === Number(tag.id))) continue;
    // eslint-disable-next-line no-await-in-loop
    await repository('ProductProductTagMapping').insertAsync({
      productId: Number(productId), productTagId: Number(tag.id),
    });
  }
  return {
    ok: true,
    tags: wanted.map((t) => ({ id: t.id, name: t.name })),
    storeId: Number(storeId),
  };
}

/** The tags one product carries, for its page. */
export async function tagsOfProductAsync({ productId }) {
  const mappings = await repository('ProductProductTagMapping')
    .getAllAsync((m) => Number(m.productId) === Number(productId));
  const tags = [];
  for (const mapping of mappings) {
    // eslint-disable-next-line no-await-in-loop
    const tag = await repository('ProductTag').getByIdAsync(Number(mapping.productTagId));
    if (tag) tags.push({ id: tag.id, name: tag.name });
  }
  return { ok: true, tags };
}

/** The tags of the shop, for the tag cloud and the tag pages. */
export async function productTagsAsync({ storeId = 1 } = {}) {
  const tags = await repository('ProductTag').getAllAsync(() => true);
  const rows = [];
  for (const tag of tags) {
    // eslint-disable-next-line no-await-in-loop
    const mappings = await repository('ProductProductTagMapping')
      .getAllAsync((m) => Number(m.productTagId) === Number(tag.id));
    rows.push({ id: tag.id, name: tag.name, products: mappings.length });
  }
  return { ok: true, tags: rows.sort((a, b) => b.products - a.products), storeId: Number(storeId) };
}

/* ============================================== SRC-001 the advanced form ===== */

/** AC-SRC-001-04-01: what the search page offers beside the box on every page. */
export async function searchFormAsync({ storeId = 1 } = {}) {
  const searchEnabled = await getSettingAsync('catalogsettings.productsearchenabled', storeId);
  const byCategory = await getSettingAsync('catalogsettings.allowcustomerstosearchwithcategoryname', storeId);
  const byManufacturer = await getSettingAsync('catalogsettings.allowcustomerstosearchwithmanufacturername', storeId);
  const byVendor = await getSettingAsync('vendorsettings.allowsearchbyvendor', storeId);
  const priceOnSearch = await getSettingAsync('catalogsettings.searchpagepricerangefiltering', storeId);
  const categories = await repository('Category').getAllAsync((c) => c.published !== false);
  const manufacturers = await repository('Manufacturer').getAllAsync((m) => m.published !== false);
  const vendors = await repository('Vendor').getAllAsync((v) => v.active !== false);
  return {
    ok: true,
    searchBoxOnEveryPage: searchEnabled !== false,
    advanced: {
      category: { offered: true, includeSubcategories: true, options: categories.map((c) => ({ id: c.id, name: c.name })) },
      manufacturer: { offered: byManufacturer !== false, options: manufacturers.map((m) => ({ id: m.id, name: m.name })) },
      vendor: {
        offered: byVendor === true,
        options: byVendor === true ? vendors.map((v) => ({ id: v.id, name: v.name })) : [],
        setting: 'vendorsettings.allowsearchbyvendor',
      },
      price: { offered: priceOnSearch !== false },
      searchDescriptions: { offered: true },
      searchProductTags: { offered: true },
      searchByCategoryName: byCategory === true,
    },
    tagPages: true,
    categoryMenus: true,
  };
}

/* ============================================== IC-SRC-02 the contributors ==== */

/**
 * BR-SRC-012: the seller, in-stock, location and SRC sort values are one IC-SRC-02 provider
 * registered as an IC-CAT-04 search contributor. The host calls it after the native filters and
 * before the paging, and never for an admin search.
 */
export function registerSearchContributor() {
  return registerProvider('IC-CAT-04', {
    area: 'SRC',
    feature: 'PRD-SRC-003',
    name: 'seller, in-stock and location filters, popularity and origin sorts',
    kind: 'search-contributor',
    contract: 'IC-SRC-02',
    fn: async ({
      query, searchContext, showHidden, storeId = 1,
    }) => {
      if (showHidden === true || !searchContext) return { query };
      let rows = query;
      const sellerOn = await getSettingAsync('srcsettings.sellerfacetenabled', storeId);
      const stockOn = await getSettingAsync('srcsettings.instockfacetenabled', storeId);
      if (sellerOn === true && searchContext.vendorId) {
        rows = rows.filter((p) => Number(p.vendorId) === Number(searchContext.vendorId));
      }
      if (stockOn === true && searchContext.inStockOnly === true) {
        const { sellableAsync } = await import('./eligibility.js');
        const kept = [];
        for (const product of rows) {
          // eslint-disable-next-line no-await-in-loop
          if (await sellableAsync({ product, storeId })) kept.push(product);
        }
        rows = kept;
      }
      // the location filters of PRD-SRC-004 are added in their own batch; the context already
      // carries the district, the delivery option and the radius for them
      const { orderRowsAsync, OWNED_SORTS } = await import('./sorting.js');
      if (OWNED_SORTS.includes(searchContext.sort)) {
        return {
          query: await orderRowsAsync({ rows, sort: searchContext.sort, storeId }),
          ordered: true,
          sort: searchContext.sort,
        };
      }
      return { query: rows };
    },
  });
}
