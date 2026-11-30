// Product.SRC - Search, discovery and merchandising
// Spec: docs/prd/modules/PRD-SRC.md (wave 2 Catalogue)
// SRC-014 (Lucene) is a paid stub in 5.00.1 and held by PAID-STUB; the in-house relevance below
// is the substitute decision P-2 allows, behind the same provider seam.

import { Router } from 'express';
import { definePlugin } from '../../core/plugin-host.js';
import { searchAsync as legacySearchAsync } from './services/search.js';
import {
  searchAsync, suggestAsync, productsByTagAsync, productTagsAsync, setProductTagsAsync,
  tagsOfProductAsync, searchFormAsync,
  sortOptionsAsync, registerSearchContributor, activeSearchProviderAsync, activeAiProviderAsync,
} from './services/engine.js';
import {
  registerSrcSearchProvider, registerGoogleAiProvider, searchProvidersAsync,
  selectSearchProviderAsync, googleSyncAsync, syncedCatalogueAsync,
} from './services/providers.js';
import { eligibleAsync, filterEligibleAsync, lowStockActivityAsync, sellableAsync } from './services/eligibility.js';
import { sortBasisAsync, orderRowsAsync, unitsSoldAsync, originOfAsync, OWNED_SORTS } from './services/sorting.js';
import {
  categoryPageAsync, breadcrumbAsync, menusAsync,
} from './services/browse.js';
import {
  registerFreshnessConsumers, queueForIndexAsync, indexQueueAsync, indexEntriesAsync,
  runIndexTaskAsync, responseTimeReportAsync, measureSearchAsync,
} from './services/freshness.js';
import { currentCustomerAsync } from '../product-iam/services/identity.js';

export default definePlugin({
  area: 'SRC',
  startupOrder: 3110,
  async install(ctx) {
    // IC-IAM-08: PRD-SRC-012 keeps the search history and PRD-SRC-009 sends profiles to the
    // recommendation service, so both erase on the IAM-017 deletion and stop on a withdrawal.
    ctx.providers.registerProvider('IC-IAM-08', {
      name: 'search history (PRD-SRC-012)',
      area: 'SRC',
      feature: 'PRD-SRC-012',
      fn: async ({ operation, customerId }) => {
        const rows = await ctx.repository('SearchHistory').getAllAsync((r) => r.customerId === customerId);
        if (operation === 'ConsentWithdrawn') return { stopped: true, dataDeleted: false, rows: rows.length };
        for (const row of rows) await ctx.repository('SearchHistory').deleteAsync(row.id);
        return { outcome: 'Erased', detail: `${rows.length} search history rows` };
      },
    });
    ctx.providers.registerProvider('IC-IAM-08', {
      name: 'recommendation service (PRD-SRC-009)',
      area: 'SRC',
      feature: 'PRD-SRC-009',
      fn: async ({ operation, customerId, storeId }) => {
        // the profile lives in an external service, so the erasure can fail and must say so
        const reachable = await ctx.settings.getSettingAsync('src.recommendationserviceavailable', storeId ?? 1, true);
        if (operation === 'ConsentWithdrawn') {
          return { stopped: true, dataDeleted: false, detail: 'personalisation stops from the next request' };
        }
        if (reachable !== true) {
          return { outcome: 'Failed', detail: 'the recommendation service did not answer' };
        }
        return { outcome: 'Erased', detail: `profile of customer ${customerId} erased at the recommendation service` };
      },
    });

    // BR-SRC-012: the seller, in-stock and location filters and the two SRC sort values are one
    // IC-SRC-02 provider registered as an IC-CAT-04 search contributor of the CAT-002 override
    registerSearchContributor();
    // the relevance engine the shop may select, and the AI search 5.00 asks first (BR-SRC-150)
    registerSrcSearchProvider();
    registerGoogleAiProvider();
    // PRD-SRC-026: the consumers that queue a changed product for re-indexing, and nothing else
    registerFreshnessConsumers();

    ctx.providers.claimOverride('ISearchProvider', {
      owner: 'Product.SRC',
      feature: 'PRD-SRC-001',
      startupOrder: 3110,
      note: 'In-house search provider. SRC-014 (Search.Lucene) is a configuration stub in 5.00.1 that implements IMiscPlugin, not ISearchProvider, so it cannot be selected - held by PAID-STUB.',
    });
    const r = Router();
    r.get('/', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const specs = {};
        for (const [k, v] of Object.entries(req.query)) {
          if (k.startsWith('spec.')) specs[k.slice(5)] = v;
        }
        const answer = await searchAsync({
          q: req.query.q ?? '',
          categoryId: req.query.categoryId ?? null,
          includeSubcategories: req.query.includeSubcategories !== 'false',
          vendorId: req.query.vendorId ?? null,
          manufacturerId: req.query.manufacturerId ?? null,
          minPrice: req.query.minPrice ?? null,
          maxPrice: req.query.maxPrice ?? null,
          inStockOnly: req.query.inStockOnly === 'true',
          pickupOnly: req.query.pickupOnly === 'true',
          district: req.query.district ?? null,
          deliveryOption: req.query.deliveryOption ?? null,
          searchDescriptions: req.query.searchDescriptions === 'true',
          searchTags: req.query.searchTags === 'true',
          specs,
          specificationOptionIds: String(req.query.specificationOptionIds ?? '')
            .split(',').map((x) => x.trim()).filter(Boolean),
          sort: req.query.sort ?? 'position',
          page: Number(req.query.page ?? 1),
          pageSize: Number(req.query.pageSize ?? 12),
          searchPage: req.query.searchPage === 'true' || Boolean(req.query.q),
          customer,
          languageId: req.query.languageId ?? null,
          storeId: Number(req.query.storeId ?? req.storeId),
        });
        // the native CategoryModel / SearchModel is prepared here, so this is where the
        // model-prepared event belongs; PRD-CAT-034 consumes it to count the list impressions
        await ctx.events.publishAsync('ModelPreparedEvent<CatalogProductsModel>', {
          model: req.query.categoryId ? 'CategoryModel' : 'SearchModel',
          categoryId: req.query.categoryId ?? null,
          products: (answer.products ?? answer.items ?? []).map((p) => p.id),
          storeId: Number(req.query.storeId ?? req.storeId),
        });
        res.json(answer);
      } catch (err) { next(err); }
    });
    r.get('/suggest', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await suggestAsync({
          q: req.query.q ?? '',
          categoryId: req.query.categoryId ?? null,
          customer,
          languageId: req.query.languageId ?? null,
          storeId: Number(req.query.storeId ?? req.storeId),
        }));
      } catch (err) { next(err); }
    });
    r.get('/form', async (req, res, next) => {
      try { res.json(await searchFormAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.get('/sort-options', async (req, res, next) => {
      try {
        res.json({
          options: await sortOptionsAsync({
            storeId: req.storeId, searchPage: req.query.searchPage === 'true',
          }),
          basis: await sortBasisAsync({ storeId: req.storeId }),
        });
      } catch (err) { next(err); }
    });
    r.get('/tags', async (req, res, next) => {
      try { res.json(await productTagsAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.get('/tags/:id', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await productsByTagAsync({
          tagId: /^[0-9]+$/.test(req.params.id) ? req.params.id : null,
          tagName: /^[0-9]+$/.test(req.params.id) ? null : req.params.id,
          page: Number(req.query.page ?? 1),
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/tags', async (req, res, next) => {
      try { res.json(await tagsOfProductAsync({ productId: req.params.id })); } catch (err) { next(err); }
    });
    r.post('/products/:id/tags', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await setProductTagsAsync({
          productId: req.params.id, tags: req.body?.tags ?? [], customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    /* -- PRD-SRC-006 category browse ---------------------------------------------------- */
    r.get('/categories/:id/page', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await categoryPageAsync({
          categoryId: req.params.id,
          page: Number(req.query.page ?? 1),
          pageSize: req.query.pageSize ?? null,
          viewMode: req.query.viewMode ?? null,
          sort: req.query.sort ?? 'position',
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });
    r.get('/categories/:id/breadcrumb', async (req, res, next) => {
      try {
        res.json(await breadcrumbAsync({ categoryId: req.params.id, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.get('/menus', async (req, res, next) => {
      try { res.json(await menusAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });

    /* -- PRD-SRC-026 freshness and response time ---------------------------------------- */
    r.get('/index-queue', async (req, res, next) => {
      try {
        res.json({
          queue: await indexQueueAsync({ pendingOnly: req.query.all !== 'true' }),
          index: await indexEntriesAsync(),
        });
      } catch (err) { next(err); }
    });
    r.post('/index-task', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const { authorizeAsync } = await import('../../core/permissions.js');
        if (!await authorizeAsync('Configuration.ManageSettings', customer)) {
          return res.status(403).json({ denied: true, permission: 'Configuration.ManageSettings' });
        }
        return res.json(await runIndexTaskAsync({ storeId: req.storeId }));
      } catch (err) { return next(err); }
    });
    r.get('/response-time', async (req, res, next) => {
      try {
        res.json(await measureSearchAsync({
          runs: Number(req.query.runs ?? 5), q: req.query.q ?? '', storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });

    r.get('/providers', async (req, res, next) => {
      try {
        res.json({
          ...await searchProvidersAsync({ storeId: req.storeId }),
          aiProvider: (await activeAiProviderAsync(req.storeId))?.systemName ?? null,
          searchProvider: (await activeSearchProviderAsync(req.storeId))?.systemName ?? null,
        });
      } catch (err) { next(err); }
    });
    r.post('/providers/select', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const { authorizeAsync } = await import('../../core/permissions.js');
        if (!await authorizeAsync('Configuration.ManageSettings', customer)) {
          return res.status(403).json({ denied: true, permission: 'Configuration.ManageSettings' });
        }
        const out = await selectSearchProviderAsync({
          systemName: req.body?.systemName ?? null, storeId: req.storeId,
        });
        return res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { return next(err); }
    });
    r.get('/google/catalogue', async (req, res, next) => {
      try {
        res.json({
          ...await googleSyncAsync({ storeId: req.storeId }),
          rows: (await syncedCatalogueAsync({ storeId: req.storeId })).rows.length,
        });
      } catch (err) { next(err); }
    });
    r.get('/eligibility/:productId', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const product = await ctx.repository('Product').getByIdAsync(Number(req.params.productId));
        if (!product) return res.status(404).json({ ok: false, message: 'no such product' });
        return res.json(await eligibleAsync({
          product,
          customer,
          storeId: req.storeId,
          showHidden: req.query.showHidden === 'true',
          surface: req.query.surface ?? 'search',
        }));
      } catch (err) { return next(err); }
    });
    r.post('/low-stock-activity/:productId', async (req, res, next) => {
      try {
        res.json(await lowStockActivityAsync({ productId: req.params.productId, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    ctx.addRouter('/api/search', r);
    ctx.declare({
      built: true,
      owns: [
        'PRD-SRC-001', 'PRD-SRC-002', 'PRD-SRC-003', 'PRD-SRC-005', 'PRD-SRC-006', 'PRD-SRC-019',
        'PRD-SRC-026',
      ],
      note: 'Batch A of PRD-SRC: the keyword search through the one IProductService host with the native predicate (the name as a substring, the product code and the manufacturer part number only when equal, the descriptions and the tags only when the advanced options are ticked, the localized names of the working language and the product code of an attribute combination), the minimum term length, the tag pages, the advanced form, the search-as-you-type suggestions with their native settings, the faceted filters with OR inside an attribute and AND across attributes through the IC-SRC-02 contributor of the CAT-002 override, and the sort list with the two SRC values. Then batch B: the sort list with the popularity and origin sorts of the IC-SRC-02 ordering provider (BR-SRC-030), the category pages with their trail, subcategories, featured block, view mode and page sizes, the eligibility rules (BR-SRC-050, BR-SRC-011) with the native low-stock activity asked of PRD-CAT-022, and the freshness of the results: the consumers that queue a changed product for re-indexing, the index task that keeps only listings on sale, and the response-time report against the target the client sets. The relevance engine behind the ISearchProvider seam is the in-house substitute decision P-2 allows (Search.Lucene cannot be selected, PAID-STUB) and the Google AI Commerce Search path of 5.00 is the mock of P-3 (BR-SRC-150).',
    });
  },
});
