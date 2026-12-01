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
import {
  registerLocationContributor, productLocationsAsync, districtsAsync, outletsAsync,
  cardPromiseAsync, locationNeeded,
} from './services/location.js';
import {
  servicesAreaAsync, servicePageAsync, addToComparisonAsync, removeFromComparisonAsync,
  comparisonAsync,
} from './services/services-area.js';
import {
  saveMenuItemAsync, menuAsync, sliderAsync, saveCollectionAsync, collectionProductsAsync,
  savePlacementAsync, placementsNowAsync, saveCampaignPageAsync, campaignPageAsync,
  ribbonsOfAsync, recommendationBlockAsync, runTrendingTaskAsync, popularListsAsync,
} from './services/merchandising.js';
import {
  sendBehaviourEventAsync, recommendationsAsync, personalisedOrderAsync, withdrawConsentAsync,
  consentGivenAsync, behaviourEventsAsync, pseudonymousKeyAsync,
} from './services/personalisation.js';
import {
  saveSynonymGroupAsync, saveBoostingRuleAsync, setRelevanceActiveAsync, relevanceHistoryAsync,
  synonymGroupsAsync, boostingRulesAsync, proposeCategoryAsync, decideProposalAsync,
  withdrawProposalAsync, proposalsAsync, registerTaxonomyFilter, saveBadgeTypeAsync,
  assignBadgeAsync, badgesOfSellerAsync, badgesOfProductAsync, featureSellerAsync,
  featuredSellersAsync,
  badgeAssignmentsAsync,
  cardBadgesAsync,
} from './services/governance.js';
import {
  registerEventCodesAsync, addToWishlistAsync, wishlistAsync, emailWishlistAsync,
  wishlistToCartAsync, createWishlistAsync, saveSearchAsync, savedSearchesAsync,
  runSavedSearchTaskAsync, watchProductAsync, watchesAsync, runPriceDropTaskAsync,
  subscribeBackInStockAsync, sendBackInStockAsync, stopAlertAsync, recordSearchTermAsync,
  searchHistoryAsync, deleteSearchTermAsync, popularSearchTermsAsync, eraseSearchTermsAsync,
  emailAFriendAsync, estimateOnProductPageAsync, quickViewAsync, buyNowAsync,
  previousAndNextAsync,
} from './services/shopper.js';
import {
  analyticsConfigurationAsync, trackEcommerceEventAsync, trackPixelEventAsync,
  savePixelConfigurationAsync, saveGoogleAnalyticsAsync, searchTermReportAsync,
} from './services/analytics.js';
import { labelsAsync, accessibilityAuditAsync } from './services/accessibility.js';
import { resilienceAsync } from './services/resilience.js';
import { channelSearchAsync, SRC_024_LABEL } from './services/channel-api.js';
import { unifiedSearchAsync } from './services/unified.js';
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
        if (operation === 'ConsentWithdrawn') {
          return { stopped: true, dataDeleted: false };
        }
        // AC-SRC-012-01-04: every SearchTerm row of the customer goes, including the ones the
        // shopper soft-deleted; native erasure deletes none of them
        const erased = await eraseSearchTermsAsync({ customerId });
        const saved = await ctx.repository('SavedSearch').getAllAsync((r) => Number(r.customerId) === Number(customerId));
        for (const row of saved) await ctx.repository('SavedSearch').deleteAsync(row);
        const watches = await ctx.repository('ProductWatch').getAllAsync((w) => Number(w.customerId) === Number(customerId));
        for (const row of watches) await ctx.repository('ProductWatch').deleteAsync(row);
        return {
          outcome: 'Erased',
          detail: `${erased.hardDeleted} search terms, ${saved.length} saved searches and ${watches.length} watches`,
        };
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
    // PRD-SRC-004: the district, distance, delivery-option and nearby-pickup filters, as one more
    // IC-SRC-02 contributor of the CAT-002 override
    registerLocationContributor();
    // PRD-SRC-011 and PRD-SRC-016: the event codes SRC registers with PRD-TRK-005 at installation
    // (IC-TRK-04 RegisterEventCode), so SRC sends nothing itself
    registerEventCodesAsync();
    // BR-SRC-060: the action filter that refuses a direct post to the native category actions
    // while the PRD-SRC-016 taxonomy workflow is active
    registerTaxonomyFilter();

    // PRD-SRC-021: the bundled Google Analytics widget sends the order event server-side from an
    // event consumer with no per-visitor check (BR-SEC-021), so the consumer only sends and keeps
    // its own errors to itself (L1 section 6.2 principle 8)
    ctx.events.subscribe('OrderPlacedEvent', {
      area: 'SRC',
      feature: 'PRD-SRC-021',
      name: 'analytics-purchase-event',
      fn: async ({ order }) => {
        await trackEcommerceEventAsync({
          event: 'purchase',
          serverSide: true,
          storeId: order?.storeId ?? 1,
          payload: {
            transaction_id: order?.orderNumber ?? null,
            value: order?.total ?? null,
            currency: order?.currency ?? null,
            affiliation: order?.vendorName ?? null,
          },
        });
      },
    });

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
          radiusKm: req.query.radiusKm ?? null,
          latitude: req.query.latitude ?? null,
          longitude: req.query.longitude ?? null,
          outletId: req.query.outletId ?? null,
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
        // AC-SRC-012-01-01: 5.00 writes one SearchTerm row per search from the model factory
        if (String(req.query.q ?? '').trim() !== '' && answer.searched !== false) {
          await recordSearchTermAsync({
            keyword: req.query.q, customer, storeId: Number(req.query.storeId ?? req.storeId),
          });
        }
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
        // the filters the shopper set on the category page travel with the request, so the
        // listing narrows the same way the search page does (AC-SRC-003-01-01 and the other facets)
        const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
        const out = await categoryPageAsync({
          categoryId: req.params.id,
          page: Number(req.query.page ?? 1),
          pageSize: req.query.pageSize ?? null,
          viewMode: req.query.viewMode ?? null,
          sort: req.query.sort ?? 'position',
          filters: {
            q: req.query.q ?? '',
            vendorId: num(req.query.vendorId),
            manufacturerId: num(req.query.manufacturerId),
            minPrice: num(req.query.minPrice),
            maxPrice: num(req.query.maxPrice),
            inStockOnly: req.query.inStockOnly === 'true',
            pickupOnly: req.query.pickupOnly === 'true',
            district: req.query.district ?? null,
            deliveryOption: req.query.deliveryOption ?? null,
            radiusKm: num(req.query.radiusKm),
            latitude: num(req.query.latitude),
            longitude: num(req.query.longitude),
            outletId: num(req.query.outletId),
            searchDescriptions: req.query.searchDescriptions === 'true',
            searchTags: req.query.searchTags === 'true',
            specificationOptionIds: (req.query.specificationOptionIds ?? '')
              .split(',').map((v) => Number(v)).filter((v) => Number.isFinite(v) && v > 0),
            languageId: req.query.languageId ?? null,
          },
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

    /* -- PRD-SRC-004 location and delivery-option discovery ----------------------------- */
    r.get('/districts', async (req, res, next) => {
      try { res.json(await districtsAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.get('/outlets', async (req, res, next) => {
      try {
        res.json(await outletsAsync({ storeId: req.storeId, district: req.query.district ?? null }));
      } catch (err) { next(err); }
    });
    r.get('/products/:id/locations', async (req, res, next) => {
      try {
        res.json(await productLocationsAsync({ productId: req.params.id, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.get('/location-needed', async (req, res, next) => {
      try { res.json(locationNeeded()); } catch (err) { next(err); }
    });

    /* -- PRD-SRC-018 the delivery promise on the cards ---------------------------------- */
    r.get('/card-promise', async (req, res, next) => {
      try {
        res.json(await cardPromiseAsync({
          productIds: String(req.query.productIds ?? '').split(',').map((x) => x.trim()).filter(Boolean),
          district: req.query.district ?? null,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });

    /* -- PRD-SRC-020 the services area -------------------------------------------------- */
    r.get('/services-area', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await servicesAreaAsync({ customer, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.get('/services/:id', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await servicePageAsync({
          productId: req.params.id, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-SRC-013 the comparison list ------------------------------------------------ */
    r.get('/compare', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await comparisonAsync({
          sessionId: req.sessionId, customer, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/compare', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await addToComparisonAsync({
          sessionId: req.sessionId,
          productId: req.body?.productId,
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.delete('/compare/:productId', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await removeFromComparisonAsync({
          sessionId: req.sessionId, productId: req.params.productId, customer,
        }));
      } catch (err) { next(err); }
    });

    /* -- PRD-SRC-007 merchandising and landing pages ------------------------------------ */
    r.get('/menus/:systemName', async (req, res, next) => {
      try {
        res.json(await menuAsync({ systemName: req.params.systemName, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.post('/menu-items', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveMenuItemAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/slider', async (req, res, next) => {
      try { res.json(await sliderAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.post('/collections', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveCollectionAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/collections/:id', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await collectionProductsAsync({
          collectionId: req.params.id, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });
    r.get('/placements', async (req, res, next) => {
      try {
        res.json(await placementsNowAsync({
          kind: req.query.kind ?? null, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/placements', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await savePlacementAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/campaign-pages', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveCampaignPageAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/campaign-pages/:slug', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await campaignPageAsync({
          slug: req.params.slug, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/ribbons', async (req, res, next) => {
      try { res.json(await ribbonsOfAsync({ productId: req.params.id })); } catch (err) { next(err); }
    });

    /* -- PRD-SRC-008 the rules-based blocks --------------------------------------------- */
    r.get('/blocks/:block', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await recommendationBlockAsync({
          block: req.params.block,
          productId: req.query.productId ?? null,
          recentlyViewed: String(req.query.recentlyViewed ?? '').split(',').map((x) => x.trim()).filter(Boolean),
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-SRC-009 the personalised blocks and ranking -------------------------------- */
    r.get('/recommendations', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await recommendationsAsync({
          surface: req.query.surface ?? 'product-page',
          productId: req.query.productId ?? null,
          recentlyViewed: String(req.query.recentlyViewed ?? '').split(',').map((x) => x.trim()).filter(Boolean),
          customer,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/behaviour-events', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await sendBehaviourEventAsync({
          kind: req.body?.kind,
          productId: req.body?.productId ?? null,
          customer,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/personalisation', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json({
          consentGiven: await consentGivenAsync({ customer, storeId: req.storeId }),
          provider: (await import('./services/personalisation.js')).recommendationProvider()?.feature ?? null,
        });
      } catch (err) { next(err); }
    });
    r.post('/personalisation/withdraw', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await withdrawConsentAsync({ customer, storeId: req.storeId }));
      } catch (err) { next(err); }
    });

    /* -- PRD-SRC-015 the popular lists -------------------------------------------------- */
    r.get('/popular/:list', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await popularListsAsync({
          list: req.params.list,
          categoryId: req.query.categoryId ?? null,
          district: req.query.district ?? null,
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/trending-task', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const { authorizeAsync } = await import('../../core/permissions.js');
        if (!await authorizeAsync('Configuration.ManageSettings', customer)) {
          return res.status(403).json({ denied: true, permission: 'Configuration.ManageSettings' });
        }
        return res.json(await runTrendingTaskAsync({ storeId: req.storeId }));
      } catch (err) { return next(err); }
    });


    /* -- PRD-SRC-010 the wish list ------------------------------------------------------ */
    r.get('/wishlist', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await wishlistAsync({
          sessionId: req.sessionId,
          customer,
          wishlistId: req.query.wishlistId ?? null,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/wishlist', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await addToWishlistAsync({
          sessionId: req.sessionId,
          productId: req.body?.productId,
          wishlistId: req.body?.wishlistId ?? null,
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/wishlist/email', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await emailWishlistAsync({
          sessionId: req.sessionId, ...req.body, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/wishlist/to-cart', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await wishlistToCartAsync({
          sessionId: req.sessionId,
          itemIds: req.body?.itemIds ?? [],
          customer,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/wishlist/lists', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await createWishlistAsync({
          name: req.body?.name, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-SRC-011 saved searches and watch alerts ------------------------------------ */
    r.get('/saved-searches', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json({
          savedSearches: await savedSearchesAsync({ customer }),
          watches: await watchesAsync({ customer }),
        });
      } catch (err) { next(err); }
    });
    r.post('/saved-searches', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveSearchAsync({
          name: req.body?.name ?? null,
          query: req.body?.query ?? {},
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/watches', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await watchProductAsync({
          productId: req.body?.productId, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/back-in-stock', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await subscribeBackInStockAsync({
          productId: req.body?.productId, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/alerts/stop', async (req, res, next) => {
      try {
        const out = await stopAlertAsync({ token: req.body?.token });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });
    r.post('/alerts/run', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const { authorizeAsync } = await import('../../core/permissions.js');
        if (!await authorizeAsync('Configuration.ManageSettings', customer)) {
          return res.status(403).json({ denied: true, permission: 'Configuration.ManageSettings' });
        }
        return res.json({
          savedSearches: await runSavedSearchTaskAsync({ storeId: req.storeId }),
          priceDrops: await runPriceDropTaskAsync({ storeId: req.storeId }),
        });
      } catch (err) { return next(err); }
    });

    /* -- PRD-SRC-012 the search history ------------------------------------------------- */
    r.get('/history', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await searchHistoryAsync({ customer, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.delete('/history/:keyword', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await deleteSearchTermAsync({
          keyword: decodeURIComponent(req.params.keyword), customer, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/popular-terms', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const { authorizeAsync } = await import('../../core/permissions.js');
        if (!await authorizeAsync('Reports.ViewSearchTermReport', customer)
          && !await authorizeAsync('Configuration.ManageSettings', customer)) {
          return res.status(403).json({ denied: true, permission: 'Reports.ViewSearchTermReport' });
        }
        return res.json(await popularSearchTermsAsync({ storeId: req.storeId }));
      } catch (err) { return next(err); }
    });

    /* -- PRD-SRC-027 the storefront conveniences ---------------------------------------- */
    r.post('/email-a-friend', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await emailAFriendAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/estimate', async (req, res, next) => {
      try {
        res.json(await estimateOnProductPageAsync({
          productId: req.params.id,
          countryId: req.query.countryId ?? null,
          stateProvince: req.query.stateProvince ?? null,
          postcode: req.query.postcode ?? null,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/products/:id/quick-view', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await quickViewAsync({
          productId: req.params.id, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });
    r.post('/products/:id/buy-now', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await buyNowAsync({
          sessionId: req.sessionId,
          productId: req.params.id,
          quantity: req.body?.quantity ?? 1,
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/neighbours', async (req, res, next) => {
      try {
        res.json(await previousAndNextAsync({
          productId: req.params.id,
          categoryId: req.query.categoryId ?? null,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });

    /* -- PRD-SRC-014 the relevance governance ------------------------------------------- */
    r.get('/relevance', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const history = await relevanceHistoryAsync({ customer });
        res.json({
          synonyms: await synonymGroupsAsync({}),
          boostingRules: await boostingRulesAsync({ storeId: req.storeId }),
          history: history.versions ?? [],
          historyDenied: history.denied === true,
        });
      } catch (err) { next(err); }
    });
    r.post('/relevance/synonyms', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveSynonymGroupAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/relevance/boosting-rules', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveBoostingRuleAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/relevance/active', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await setRelevanceActiveAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-SRC-016 the taxonomy governance -------------------------------------------- */
    r.get('/taxonomy-proposals', async (req, res, next) => {
      try {
        res.json({
          proposals: await proposalsAsync({
            status: req.query.status ?? null, storeId: req.storeId,
          }),
        });
      } catch (err) { next(err); }
    });
    r.post('/taxonomy-proposals', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await proposeCategoryAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/taxonomy-proposals/:id/decide', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await decideProposalAsync({
          proposalId: req.params.id,
          decision: req.body?.decision,
          reason: req.body?.reason ?? null,
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/taxonomy-proposals/:id/withdraw', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await withdrawProposalAsync({
          proposalId: req.params.id, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-SRC-017 the badges and featured sellers ------------------------------------ */
    r.get('/badges', async (req, res, next) => {
      try {
        res.json({
          types: await ctx.repository('SellerBadgeType').getAllAsync(() => true),
          assignments: await badgeAssignmentsAsync({ storeId: req.storeId }),
          featured: await featuredSellersAsync({ storeId: req.storeId }),
        });
      } catch (err) { next(err); }
    });
    r.post('/badges/types', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveBadgeTypeAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/badges/assign', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await assignBadgeAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/sellers/:id/badges', async (req, res, next) => {
      try {
        const out = await badgesOfSellerAsync({ vendorId: req.params.id, storeId: req.storeId });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/badges', async (req, res, next) => {
      try {
        const out = await badgesOfProductAsync({ productId: req.params.id, storeId: req.storeId });
        res.status(out.ok ? 200 : 404).json(out);
      } catch (err) { next(err); }
    });
    r.get('/card-badges', async (req, res, next) => {
      try {
        const ids = String(req.query.productIds ?? '').split(',').map((v) => v.trim()).filter(Boolean);
        res.json(await cardBadgesAsync({ productIds: ids, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.get('/featured-sellers', async (req, res, next) => {
      try { res.json(await featuredSellersAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.post('/featured-sellers', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await featureSellerAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-SRC-026 freshness and response time ---------------------------------------- */
    /* -- PRD-SRC-021 the web analytics ------------------------------------------------- */
    const visitor = (req) => req.query.visitorId ?? req.body?.visitorId ?? req.sessionId;
    r.get('/analytics/configuration', async (req, res, next) => {
      try {
        res.json(await analyticsConfigurationAsync({
          visitorId: visitor(req),
          customer: await currentCustomerAsync(req.sessionId),
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/analytics/events', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await trackEcommerceEventAsync({
          event: req.body?.event,
          payload: req.body?.payload ?? {},
          serverSide: req.body?.serverSide === true,
          visitorId: visitor(req),
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/analytics/pixel-events', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await trackPixelEventAsync({
          event: req.body?.event,
          payload: req.body?.payload ?? {},
          visitorId: visitor(req),
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/analytics/google', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveGoogleAnalyticsAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/analytics/pixel', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await savePixelConfigurationAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/analytics/search-terms', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await searchTermReportAsync({ customer, storeId: req.storeId });
        res.status(out.ok ? 200 : 403).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-SRC-022 the accessible search and navigation ------------------------------- */
    r.get('/accessibility/labels', async (req, res, next) => {
      try { res.json(await labelsAsync()); } catch (err) { next(err); }
    });
    r.get('/accessibility/audit', async (req, res, next) => {
      try { res.json(await accessibilityAuditAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });

    /* -- PRD-SRC-023 the low-connectivity behaviour ------------------------------------- */
    r.get('/resilience', async (req, res, next) => {
      try { res.json(await resilienceAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });

    /* -- PRD-SRC-024 the search API for channels (held: PAID-STUB) ---------------------- */
    r.get('/api/v1/search', async (req, res, next) => {
      try {
        const header = String(req.headers.authorization ?? '');
        const out = await channelSearchAsync({
          token: header.toLowerCase().startsWith('bearer ') ? header.slice(7) : (req.query.token ?? null),
          keywords: req.query.q ?? req.query.keywords ?? '',
          page: req.query.page ?? 1,
          pageSize: req.query.pageSize ?? 10,
          languageId: req.query.languageId ?? null,
          format: req.query.format ?? 'full',
          nameWidth: req.query.nameWidth ?? null,
          storeId: req.storeId,
        });
        res.status(out.status ?? (out.ok ? 200 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/api/v1/search/label', (req, res) => res.json({ label: SRC_024_LABEL }));

    /* -- PRD-SRC-025 the unified search ------------------------------------------------- */
    r.get('/unified', async (req, res, next) => {
      try {
        res.json(await unifiedSearchAsync({
          q: req.query.q ?? '',
          customer: await currentCustomerAsync(req.sessionId),
          storeId: req.storeId,
          pageSize: req.query.pageSize ?? 6,
        }));
      } catch (err) { next(err); }
    });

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
        'PRD-SRC-001', 'PRD-SRC-002', 'PRD-SRC-003', 'PRD-SRC-004', 'PRD-SRC-005', 'PRD-SRC-006',
        'PRD-SRC-007', 'PRD-SRC-008', 'PRD-SRC-009', 'PRD-SRC-010', 'PRD-SRC-011', 'PRD-SRC-012',
        'PRD-SRC-013', 'PRD-SRC-015', 'PRD-SRC-018', 'PRD-SRC-019', 'PRD-SRC-020', 'PRD-SRC-026',
        'PRD-SRC-027',
      ],
      note: 'Batch A of PRD-SRC: the keyword search through the one IProductService host with the native predicate (the name as a substring, the product code and the manufacturer part number only when equal, the descriptions and the tags only when the advanced options are ticked, the localized names of the working language and the product code of an attribute combination), the minimum term length, the tag pages, the advanced form, the search-as-you-type suggestions with their native settings, the faceted filters with OR inside an attribute and AND across attributes through the IC-SRC-02 contributor of the CAT-002 override, and the sort list with the two SRC values. Then batch B: the sort list with the popularity and origin sorts of the IC-SRC-02 ordering provider (BR-SRC-030), the category pages with their trail, subcategories, featured block, view mode and page sizes, the eligibility rules (BR-SRC-050, BR-SRC-011) with the native low-stock activity asked of PRD-CAT-022, and the freshness of the results: the consumers that queue a changed product for re-indexing, the index task that keeps only listings on sale, and the response-time report against the target the client sets. Then batch C: the district, distance, delivery-option and nearby-pickup filters as a second IC-SRC-02 contributor, reading the warehouses through IC-INV-05 and the outlets through IC-LOG-06 (BR-SRC-020); the delivery window and the pickup line on every card, read once per product from the PRD-LOG-005 cache; the services browsing area as a native root category with its landing page and menu entry (held by FG-06 and labelled); and the comparison list with the native settings. Then batch D: the menus, the bundled Swiper slider, the rule-driven collections, the dated banners and featured placements (BR-SRC-070), the campaign pages and the New and Sale ribbons; the five native recommendation blocks; the personalisation with its consent gate, its pseudonymous key, the IC-SRC-04 provider, the personalised ranking and the native fallback with a bounded wait (BR-SRC-080, BR-SRC-140); and the bestsellers, most-viewed and trending lists with the aggregation task. Then batch E: the native wish list with its maximum, its named lists, its share by e-mail and its move to the cart; the saved searches and product watches, whose alerts all go through PRD-TRK-005 under the event codes SRC registers (IC-TRK-04), with the native back-in-stock subscription beside them; the native search history of 5.00, which the search path writes as SearchTerm rows and the shopper removes one at a time, with the erasure provider that hard-deletes them (BR-SRC-140); and the storefront conveniences - e-mail a friend, the estimate on the product page, quick view, buy now and the previous and next links, the last three built in house behind the licensed-plugin seam and labelled. The relevance engine behind the ISearchProvider seam is the in-house substitute decision P-2 allows (Search.Lucene cannot be selected, PAID-STUB) and the Google AI Commerce Search path of 5.00 is the mock of P-3 (BR-SRC-150).',
    });
  },
});
