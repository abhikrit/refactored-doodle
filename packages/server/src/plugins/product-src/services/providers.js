// The two search providers of PRD-SRC-001 and PRD-SRC-014, behind the native seams.
//
//   ISearchProvider              the relevance engine the shop selects in
//                                CatalogSettings.ActiveSearchProviderSystemName. The bundled
//                                Search.Lucene of 5.00.1 implements IMiscPlugin, not
//                                ISearchProvider, so it cannot be selected (AC-SRC-014-01-02);
//                                decision PAID-STUB. The in-house engine below is the substitute
//                                allowed by prototype decision P-2, behind the same seam.
//   IAIRecommendationProvider    the AI search 5.00 asks first (BR-SRC-150). The bundled plugin is
//                                AIRecommendation.GoogleAI, which sends the shopper's own words to
//                                Google Cloud Retail Search; here it is the mock of P-3.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { registerProvider, providers } from '../../../core/providers.js';

/** The system name the shop selects. nopCommerce names a search plugin this way. */
export const SRC_PROVIDER_SYSTEM_NAME = 'Search.SrcRelevance';
/** The bundled plugin of 5.00.1, named in the source (AIRecommendation.GoogleAI). */
export const GOOGLE_AI_SYSTEM_NAME = 'AIRecommendation.GoogleAI';
/** The bundled stub that cannot be selected (AC-SRC-014-01-02). */
export const LUCENE_SYSTEM_NAME = 'Search.Lucene';

const lower = (value) => String(value ?? '').trim().toLowerCase();

/**
 * What the shop may select as its relevance engine. A plugin that does not implement
 * ISearchProvider is listed as not selectable, with the reason.
 */
export async function searchProvidersAsync({ storeId = 1 } = {}) {
  const selected = await getSettingAsync('catalogsettings.activesearchprovidersystemname', storeId);
  const implemented = providers('ISearchProvider').map((p) => ({
    systemName: p.systemName,
    name: p.name,
    feature: p.feature,
    selectable: true,
    selected: p.systemName === selected,
  }));
  return {
    ok: true,
    providers: [
      ...implemented,
      {
        systemName: LUCENE_SYSTEM_NAME,
        name: 'Search.Lucene (bundled)',
        selectable: false,
        selected: false,
        reason: 'the bundled plugin implements IMiscPlugin, not ISearchProvider, so selecting it changes nothing',
        decision: 'PAID-STUB',
      },
    ],
    selected: selected ?? null,
    setting: 'catalogsettings.activesearchprovidersystemname',
  };
}

/** AC-SRC-014-01-02: selecting the stub is refused and nothing changes. */
export async function selectSearchProviderAsync({ systemName, storeId = 1 }) {
  if (systemName === LUCENE_SYSTEM_NAME) {
    return {
      ok: false,
      refused: true,
      message: 'Search.Lucene implements IMiscPlugin, not ISearchProvider; it cannot be the search provider',
      decision: 'PAID-STUB',
      nothingChanged: true,
    };
  }
  const known = providers('ISearchProvider').some((p) => p.systemName === systemName);
  if (systemName && !known) {
    return { ok: false, refused: true, message: `no search provider ${systemName} is installed`, nothingChanged: true };
  }
  const { saveSettingAsync } = await import('../../../core/settings.js');
  await saveSettingAsync('catalogsettings.activesearchprovidersystemname', systemName ?? '', storeId);
  return { ok: true, selected: systemName ?? null };
}

/* ====================================== the in-house relevance engine ========= */

/**
 * The index of one product: everything AC-SRC-001-01-02 says the provider reads - the name, the
 * short and the full description, the product code, the manufacturer part number and the tags,
 * plus the localized values of each language (AC-SRC-014-02-01).
 */
export async function indexOfAsync(product) {
  const tags = [];
  const mappings = await repository('ProductProductTagMapping')
    .getAllAsync((m) => Number(m.productId) === Number(product.id));
  for (const mapping of mappings) {
    // eslint-disable-next-line no-await-in-loop
    const tag = await repository('ProductTag').getByIdAsync(Number(mapping.productTagId));
    if (tag?.name) tags.push(tag.name);
  }
  const localized = await repository('LocalizedProperty')
    .getAllAsync((l) => l.entityName === 'Product' && Number(l.entityId) === Number(product.id));
  const combinations = await repository('ProductAttributeCombination')
    .getAllAsync((c) => Number(c.productId) === Number(product.id));
  return {
    productId: product.id,
    name: product.name ?? '',
    shortDescription: product.shortDescription ?? '',
    fullDescription: product.fullDescription ?? '',
    sku: product.sku ?? '',
    manufacturerPartNumber: product.manufacturerPartNumber ?? '',
    tags,
    combinationSkus: combinations.map((c) => c.sku).filter(Boolean),
    specifications: Object.values(product.specifications ?? {}).map(String),
    localized: localized.map((l) => ({
      languageId: l.languageId, key: l.localeKey, value: l.localeValue ?? '',
    })),
    categoryIds: (product.categoryIds ?? []).map(Number),
    vendorId: product.vendorId ?? null,
    markAsNew: product.markAsNew === true,
  };
}

/** The in-house ISearchProvider: the relevance order for the keywords only (BR-SRC-002). */
export function registerSrcSearchProvider() {
  return registerProvider('ISearchProvider', {
    area: 'SRC',
    feature: 'PRD-SRC-014',
    systemName: SRC_PROVIDER_SYSTEM_NAME,
    name: 'SRC relevance engine (in-house substitute, decision PAID-STUB)',
    substitute: 'licensed',
    fn: async ({
      keywords, storeId = 1, languageId = null, isLocalized = true,
    }) => {
      const term = lower(keywords);
      if (term === '') return { productIds: [] };
      const { expandAsync, boostAsync } = await import('./relevance.js');
      const words = await expandAsync({ term, languageId, storeId });
      const products = await repository('Product').getAllAsync((p) => p.deleted !== true);
      const scored = [];
      for (const product of products) {
        // eslint-disable-next-line no-await-in-loop
        const index = await indexOfAsync(product);
        const score = scoreIndex({
          index, words, languageId: isLocalized === false ? null : languageId,
        });
        if (score > 0) {
          // eslint-disable-next-line no-await-in-loop
          const boosted = await boostAsync({
            product, score, storeId,
          });
          scored.push({ productId: product.id, score: boosted });
        }
      }
      return {
        productIds: scored.sort((a, b) => b.score - a.score || a.productId - b.productId)
          .map((row) => row.productId),
        scored,
      };
    },
  });
}

/** How well one index answers the words: the name first, then the code, then the rest. */
export function scoreIndex({ index, words, languageId = null }) {
  let score = 0;
  for (const word of words) {
    const term = lower(word.term ?? word);
    const weight = Number(word.weight ?? 1);
    if (term === '') continue;
    const name = lower(index.name);
    if (name === term) score += 24 * weight;
    else if (name.startsWith(term)) score += 14 * weight;
    else if (name.includes(term)) score += 10 * weight;
    if (lower(index.sku) === term || lower(index.manufacturerPartNumber) === term) score += 12 * weight;
    if (index.combinationSkus.some((s) => lower(s) === term)) score += 12 * weight;
    if (lower(index.shortDescription).includes(term)) score += 4 * weight;
    if (lower(index.fullDescription).includes(term)) score += 3 * weight;
    if (index.tags.some((t) => lower(t).includes(term))) score += 6 * weight;
    if (index.specifications.some((v) => lower(v).includes(term))) score += 2 * weight;
    if (languageId !== null) {
      const hit = index.localized.some((l) => Number(l.languageId) === Number(languageId)
        && lower(l.value).includes(term));
      if (hit) score += 10 * weight;
    }
  }
  return score;
}

/* ====================================== the Google AI search (mock) =========== */

/**
 * AC-SRC-001-02-01 and 02-03 to 02-08: the bundled Google AI Commerce Search plugin. It is an
 * external system, so it is a mock behind the same seam (P-3): the words the shopper typed go to
 * Google Cloud Retail Search as SearchRequest.Query and the products come back in Google's own
 * relevance order.
 */
export function registerGoogleAiProvider() {
  return registerProvider('IAIRecommendationProvider', {
    area: 'SRC',
    feature: 'PRD-SRC-001',
    systemName: GOOGLE_AI_SYSTEM_NAME,
    name: 'Google AI Commerce Search (bundled plugin; mocked under P-3)',
    external: 'Google.AiCommerceSearch',
    fn: async ({
      keywords, customer = null, storeId = 1, analyticsClientId = undefined,
    }) => {
      const enabled = await getSettingAsync('googleaisettings.enabled', storeId);
      const searchAllowed = await getSettingAsync('googleaisettings.searchallowed', storeId);
      if (enabled !== true || searchAllowed !== true) {
        return { productIds: [], reason: 'the Google plugin is not switched on for this shop' };
      }
      // AC-SRC-001-02-04: with EnableForRegisteredUsersOnly on (the install default) a guest gets
      // no Google answer and the standard path runs
      const registeredOnly = await getSettingAsync('googleaisettings.enableforregisteredusersonly', storeId);
      if (registeredOnly !== false && !customer?.id) {
        return { productIds: [], reason: 'the plugin answers registered shoppers only' };
      }
      // AC-SRC-001-02-07: without the analytics client id no request is sent at all
      const clientId = analyticsClientId === undefined
        ? (customer?.analyticsClientId ?? null)
        : analyticsClientId;
      if (!clientId) {
        return {
          productIds: [],
          reason: 'the visitor has no Google Analytics client id, so no request was sent',
        };
      }
      for (const key of ['googleaisettings.projectid', 'googleaisettings.locationid', 'googleaisettings.catalogid', 'googleaisettings.branchid']) {
        // eslint-disable-next-line no-await-in-loop
        const value = await getSettingAsync(key, storeId);
        if (!value) return { productIds: [], reason: `${key} is not set` };
      }
      // the plugin searches the catalogue it synced to Google, not the shop's database
      const synced = await syncedCatalogueAsync({ storeId });
      const { mockRegistry } = await import('@product/mocks');
      const adapter = mockRegistry['Google.AiCommerceSearch'];
      if (!adapter) return { productIds: [], reason: 'the Google adapter is not installed' };
      const answer = await adapter.searchAsync({
        query: keywords,
        visitorId: clientId,
        projectId: await getSettingAsync('googleaisettings.projectid', storeId),
        branchId: await getSettingAsync('googleaisettings.branchid', storeId),
        catalogue: synced.rows,
      });
      const results = answer?.response?.results ?? answer?.results ?? [];
      return {
        productIds: results.map((r) => Number(r.id ?? r.productId)),
        understood: answer?.response?.understood ?? answer?.understood ?? null,
        through: 'Google Cloud Retail Search (mock)',
      };
    },
  });
}

/**
 * The catalogue rows the plugin syncs to Google: title, descriptions, categories, manufacturers,
 * specification attributes, tags, price and availability (AC-SRC-001-02-01), in the default admin
 * language only (AC-SRC-001-02-08).
 */
export async function syncedCatalogueAsync({ storeId = 1 }) {
  const products = await repository('Product').getAllAsync((p) => p.published === true
    && p.deleted !== true);
  const { filterForStoreAsync } = await import('../../../core/store-mapping.js');
  const inStore = await filterForStoreAsync('Product', products, Number(storeId));
  const rows = [];
  for (const product of inStore) {
    // eslint-disable-next-line no-await-in-loop
    const index = await indexOfAsync(product);
    const categories = [];
    for (const categoryId of product.categoryIds ?? []) {
      // eslint-disable-next-line no-await-in-loop
      const category = await repository('Category').getByIdAsync(Number(categoryId));
      if (category?.name) categories.push(category.name);
    }
    const manufacturer = product.manufacturerId
      // eslint-disable-next-line no-await-in-loop
      ? await repository('Manufacturer').getByIdAsync(Number(product.manufacturerId))
      : null;
    rows.push({
      id: product.id,
      title: product.name,
      shortDescription: product.shortDescription ?? '',
      fullDescription: product.fullDescription ?? '',
      categories,
      manufacturer: manufacturer?.name ?? null,
      tags: index.tags,
      packSize: product.packSize ?? null,
      attributes: product.specifications ?? {},
      price: product.price ?? null,
      availability: Number(product.stockQuantity ?? 0) > 0 ? 'IN_STOCK' : 'OUT_OF_STOCK',
    });
  }
  return { ok: true, rows, storeId: Number(storeId) };
}

/** AC-SRC-001-02-08: only the default admin language is synced to Google. */
export async function googleSyncAsync({ storeId = 1 }) {
  const languages = await repository('Language').getAllAsync((l) => l.published !== false);
  const defaultLanguage = languages[0] ?? null;
  const products = await repository('Product').getAllAsync((p) => p.published === true
    && p.deleted !== true);
  return {
    ok: true,
    sent: products.length,
    languageId: defaultLanguage?.id ?? null,
    languageName: defaultLanguage?.name ?? null,
    languagesPublished: languages.length,
    onlyDefaultLanguage: true,
    note: languages.length > 1
      ? 'only the default admin language is sent, so a search in another language is matched against default-language text; multilingual search stays a PRD-SRC-014 build'
      : null,
    storeId: Number(storeId),
  };
}
