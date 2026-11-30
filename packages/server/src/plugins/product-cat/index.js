// Product.CAT - Catalogue and listings
// Spec: docs/prd/modules/PRD-CAT.md (wave 2 Catalogue)
// CAT-002 hosts the IProductService override (L1 section 6.3 core-modification register);
// CAT-039/042 use native price lists (decision PRICE-500).

import { Router } from 'express';
import { definePlugin } from '../../core/plugin-host.js';
import { repository } from '../../core/repository.js';
import {
  categoriesAsync, categoryTreeAsync, productsAsync, searchProductsAsync, productAsync,
  viewProductAsync, vendorsAsync,
} from './services/catalogue.js';
import {
  registerListingLifecycle, vendorListingStateAsync, setPublishedAsync, submitForReviewAsync,
  canVendorAddProductsAsync, vendorProductLimitAsync, pauseReasonsAsync,
} from './services/listing-lifecycle.js';
import {
  saveCategoryAsync, categoryTreeForAsync, categoryPageAsync, categoriesAdminAsync,
  validateSeNameAsync,
} from './services/categories.js';
import {
  insertProductAsync, updateProductAsync, searchProductsAsync as searchHostProductsAsync, mandatoryFieldsAsync, getTotalStockQuantityAsync,
  searchProductsAsync as hostSearchProductsAsync, addProductPictureAsync, addProductDocumentAsync,
  productEditorFieldsAsync, measurementsAsync, overrideStateAsync, productStateViewAsync,
  listingStateAsync, LISTING_STATE,
} from './services/products.js';
import {
  savePatternAsync, patternsAsync, generateSkuAsync, identifierViewAsync, skuInUseAsync,
} from './services/identifiers.js';
import {
  saveSpecificationAttributeAsync, specificationAttributesAsync, setProductSpecificationAsync,
  productSpecificationsAsync, filterableValuesAsync, filterByValueAsync, saveProductAttributeAsync,
  addAttributeToProductAsync, priceWithAttributesAsync, handlingForShippingAsync,
  productAttributesOfAsync,
  localizedTabsAsync, saveLocalizedProductAsync, localizedProductAsync, preTranslateAsync,
  generateDescriptionAsync,
} from './services/attributes.js';
import {
  saveQueueAsync, saveAssignmentRuleAsync, queuesAsync, rulesAsync, queueForAsync,
  submitListingAsync, decideStepAsync, publishListingAsync, pauseListingAsync, resumeListingAsync,
  archiveListingAsync, withdrawSubmissionOnEditAsync, lowStockRepublishAsync, queueWorklistAsync,
  listingDecisionAsync, moderationEngineAsync, ensureTemplatesAsync,
  registerPublishGate, registerLifecycleService, registerApprovalCallbacks, SM_CAT_01, SM_CAT_02,
  LISTING_PAUSE_REASON,
} from './services/moderation.js';
import {
  versionListAsync, compareVersionsAsync, restoreVersionAsync, autosaveAsync, draftBufferAsync,
  resolveDraftBufferAsync,
} from './services/versions.js';
import {
  saveFixedPriceAsync, fixedPricesAsync, fixedPriceForAsync, orderLineAmountAsync,
  registerFixedPriceProvider, registerOrderTotalProvider, orderTotalProviders,
  applyAdjustmentsAsync, totalsWithAdjustmentsAsync, reserveAdjustmentsAsync,
  confirmAdjustmentsAsync, releaseAdjustmentsAsync, updateOrderTotalAsync, orderAdjustmentsAsync,
  registerAdjustmentParticipantAsync, registerAdjustmentTokenAsync, ADJUSTMENT_KIND,
} from './services/order-totals.js';
import {
  serviceListingsEnabledAsync, createServiceListingAsync, serviceRecordAsync,
  listingTemplatesOfferedAsync, serviceAreaCheckAsync, serviceAfterSaleAsync, serviceViewAsync,
  writeSlotsAsync, freeSlotsAsync, holdSlotAsync, confirmBookingAsync, holdStateAsync,
  releaseBookingAsync, enqueueReleaseAsync, runReleaseTaskAsync, recountCapacityAsync,
  bookDirectlyAsync, moveBookingAsync, recordOutcomeAsync, bookingsAsync, registerBookingService,
  saveLocationAsync, locationViewAsync, deliveryPromiseAsync, BOOKING_STATE, SM_CAT_05, OUTCOME,
} from './services/services.js';
import {
  saveProhibitedRuleAsync, prohibitedRulesAsync, checkProhibitedAsync, registerPolicyProvider,
  reportListingAsync, listingReportsAsync, recordTakedownAsync, takedownsAsync, decideReportAsync,
  availabilityCheckAsync, withdrawListingAsync, cartLineCheckAsync, runStaleTaskAsync,
  staleFlagsAsync, confirmListingFreshAsync, returnabilityAsync, returnabilityForNewProductAsync,
  channelCatalogueAsync, quantityRuleCheckAsync, registerQuantityRules, requestOverMaximumAsync,
  registerOverMaxCallbacks, useOverMaximumAsync, overMaxRequestsAsync, RULE_TYPE, RULE_ACTION,
  REPORT_STATE, SM_CAT_04,
} from './services/policy.js';
import {
  generateCombinationsAsync, combinationsAsync, saveCombinationAsync, combinationViewAsync,
  combinationCartCheckAsync, saveBundleAsync, bundleViewAsync, bundleComponentsAsync,
  adjustBundleInventoryAsync, bundleCartCheckAsync, copyProductAsync, saveTemplateAsync,
  templatesAsync, createFromTemplateAsync, TEMPLATE_FIELDS,
} from './services/variants.js';
import {
  uploadImportAsync, validateImportAsync, commitImportAsync, importErrorsAsync, importJobsAsync,
  exportProductsAsync, wizardStepsAsync, saveWizardStepAsync, resumeWizardAsync, submitWizardAsync,
  IMPORT_FORMATS, IMPORT_COLUMNS, SM_CAT_08, WIZARD_STEPS,
} from './services/imports.js';
import {
  saveAssortmentAsync, assortmentsAsync, assortmentCatalogueAsync, visibleToAsync as assortmentVisibleToAsync,
  registerMembershipProvider, callForPriceViewAsync, requestQuoteAsync, quoteCartLineAsync,
  assortmentRoleName,
} from './services/assortments.js';
import {
  savePriceListAsync, deletePriceListAsync, priceListsAsync, priceListPriceAsync,
  preferredTierPriceAsync, finalPriceAsync as pricedAsync, pricingConflictsAsync,
  assignToCompanyAsync, importPriceListsAsync, exportPriceListsAsync, priceListScopeAsync,
  registerPriceListPackRule, taxCategoryForFormAsync, taxForLineAsync, saveMeasureUnitAsync,
  measureUnitsAsync, packChoiceAsync, quantityAcceptedAsync, CALCULATION_TYPE,
  PRICE_LIST_STRATEGY, UOM_HELD_BY,
} from './services/pricing.js';
import {
  saveSchemaAsync, decideSchemaVersionAsync, schemasViewAsync, schemaInForceAsync, schemaGapsAsync,
  registerSchemaProvider, qualityCheckAsync, schemaGapsViewAsync, recordListingViewAsync,
  listingAuditAsync, schemasAsync, versionsAsync,
} from './services/schema.js';
import {
  addPictureAsync, addVideoAsync, save360SetAsync, addBrochureAsync, save3dObjectAsync,
  productMediaAsync,
} from './services/media.js';
import {
  askQuestionAsync, answerQuestionAsync, moderateQaAsync, productQuestionsAsync, submittedQaAsync,
  saveRegulatoryFieldAsync, regulatoryFieldsAsync, saveRegulatoryValuesAsync, regulatoryValuesAsync,
  saveCertificateAsync, certificatesAsync, registerRegulatoryProvider, runCertificateTaskAsync,
  setComplianceStatusAsync, complianceStatusAsync, provenanceViewAsync,
  saveProvenanceDocumentAsync, writeReviewAsync, approveReviewAsync, markReviewHelpfulAsync,
  replyToReviewAsync, reviewsAsync, savePlacementTypeAsync, placementTypesAsync,
  requestPlacementAsync, decidePlacementAsync, runPlacementTaskAsync, placementsAsync,
  saveFeedTargetAsync, feedTargetsAsync, feedRunsAsync, runFeedAsync,
} from './services/content.js';
import {
  saveTradeFieldsAsync, tradeFieldsAsync, registerTradeFieldProvider, registerTradeTokensAsync,
  invoiceLineTokensAsync, registerAnalyticsConsumers, listingAnalyticsAsync,
  engagementAnalyticsAsync, countersAsync, registerApiClientAsync, apiClientsAsync, apiCallsAsync,
  catalogueApiAsync, registerCatalogueApiResource, API_SCOPES, API_VERSION,
} from './services/trade-api.js';
import { authorizedForStoreAsync } from '../../core/store-mapping.js';
import { currentCustomerAsync } from '../product-iam/services/identity.js';
import { authorizeAsync } from '../../core/permissions.js';
import { declareSettingKeys } from '../../core/pack-loader.js';
import { getSettingAsync } from '../../core/settings.js';

export default definePlugin({
  area: 'CAT',
  startupOrder: 3100,
  async install(ctx) {
    ctx.providers.claimOverride('IProductService', {
      owner: 'Product.CAT',
      feature: 'PRD-CAT-002',
      startupOrder: 3100,
      note: 'Override host for the product record (CAT-002). Other modules plug in through the CAT contracts.',
    });
    ctx.providers.claimOverride('IPriceCalculationService', {
      owner: 'Product.CAT',
      feature: 'PRD-CAT-039',
      startupOrder: 3100,
      note: 'Price lists first, then a tier price replaces them (native 5.00 order; decision PRICE-500).',
    });
    // IC-CHK-01: CAT adds the call-for-price cart check (replacer of the native warning)
    ctx.providers.registerProvider('IC-CHK-01', {
      area: 'CAT',
      feature: 'PRD-CAT-013',
      name: 'call-for-price',
      fn: async ({ product }) => ({
        warnings: product.callForPrice ? ['Products.CallForPrice'] : [],
      }),
    });

    // IC-CAT-03: the listing lifecycle CAT-022 owns. Only the pause and resume of a seller's
    // listings is built in this wave, because the seller features of this wave ask for it;
    // PRD-CAT-022 as a whole is not built and is not claimed below.
    registerListingLifecycle();
    // PRD-CAT-022 and PRD-CAT-043, held by WF-ENG and built as the PRD's Proposed option: the
    // lifecycle service on IC-CAT-03, the publish gate on IC-CAT-04 (BR-CAT-005) and the ADM-006
    // callbacks for the shops that moderate through the approval queues (AC-CAT-022-03-03).
    registerPublishGate();
    registerLifecycleService();
    registerApprovalCallbacks();
    // the templates are ensured when a decision is sent, because applying a client pack resets
    // the store after installation (the same reason PRD-TRK-005 ensures its own)
    await ensureTemplatesAsync({ storeId: 0 });
    // IC-CAT-04 (kind mandatory-fields): the required set of the category schemas, which the host asks for when it
    // checks the mandatory fields of a listing (BR-CAT-002)
    registerSchemaProvider();
    // AC-CAT-039-01-10: a pack that switches the native price cache on while customer-level price
    // lists exist is refused, because the cache is keyed by roles and store, not by customer
    registerPriceListPackRule();
    // PRD-CAT-042: the fixed-price provider of the price host, the order-total adjustment host
    // with its placement participant, and the document token that renders the adjustments
    registerFixedPriceProvider();
    await registerAdjustmentParticipantAsync();
    await registerAdjustmentTokenAsync();
    // PRD-CAT-040: CAT keeps the company assortment role, so IAM tells it about membership
    registerMembershipProvider();
    // PRD-CAT-021 answers the host, so the shop's prohibited rules run on every submission path,
    // and PRD-CAT-037 registers its quantity rules with the cart host (BR-CAT-032)
    registerPolicyProvider();
    registerQuantityRules();
    registerOverMaxCallbacks();
    // IC-CAT-07: the booking service CAT-027 owns, the only way a booking or a slot changes
    registerBookingService();
    // IC-CAT-04 (kind mandatory-fields): the regulatory fields and a valid certificate a regulated
    // category asks of a listing, and the bar a Barred compliance status puts on it (BR-CAT-002,
    // BR-CAT-018)
    registerRegulatoryProvider();
    // PRD-CAT-015: the cross-border fields a listing offered abroad must carry (BR-CAT-002), and
    // the tokens DOC-001 renders on a commercial invoice line (IC-DOC-02)
    registerTradeFieldProvider();
    registerTradeTokensAsync();
    // PRD-CAT-034, held by PAID-STUB and built as the register's build option: the consumers that
    // count views, list impressions, list clicks and cart or wishlist additions
    registerAnalyticsConsumers();
    // PRD-CAT-011, held by API-01, API-GW and PAID-STUB and built as the register's build option:
    // the catalogue resources the PRD-INT-001 API host serves (IC-CAT-01)
    registerCatalogueApiResource();
    // BR-CAT-028: the CAT key catalogue. The feed target credentials and the map provider key are
    // secret, so a pack that carries one is refused and an export leaves it out (decision CFG-01).
    declareSettingKeys({
      owner: 'Product.CAT',
      prefixes: ['cat.'],
      keys: [
        'catalogsettings.productreviewsmustbeapproved',
        'catalogsettings.productreviewpossibleonlyafterpurchasing',
        'catalogsettings.onereviewperproductfromcustomer',
        'catalogsettings.notifycustomeraboutproductreviewreply',
        'captchasettings.showonproductreviewpage',
      ],
      secretKeys: ['cat.feeds.credentials', 'cat.maps.providerkey'],
    });

    const r = Router();

    /* -- PRD-CAT-001 the category taxonomy ---------------------------------------------- */
    r.get('/taxonomy', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await categoryTreeForAsync({ customer, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.get('/taxonomy/admin', async (req, res, next) => {
      try { res.json(await categoriesAdminAsync()); } catch (err) { next(err); }
    });
    r.post('/taxonomy', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        // BR-SRC-060: while the PRD-SRC-016 taxonomy workflow is active, a direct post to this
        // action is refused by the SRC action filter; only the governance service changes the tree
        for (const filter of ctx.providers.providers('IC-SRC-02')
          .filter((f) => f.kind === 'action-filter')) {
          // eslint-disable-next-line no-await-in-loop
          const answer = await filter.fn({
            action: req.body?.id ? 'Edit' : 'Create',
            viaGovernance: false,
            storeId: req.storeId,
          });
          if (answer?.allowed === false) return res.status(409).json(answer);
        }
        const saved = await saveCategoryAsync({
          id: req.body?.id ?? null,
          name: req.body?.name,
          parentCategoryId: req.body?.parentCategoryId ?? 0,
          displayOrder: req.body?.displayOrder ?? 0,
          published: req.body?.published !== false,
          localizedNames: req.body?.localizedNames ?? {},
          subjectToAcl: req.body?.subjectToAcl === true,
          limitedToCustomerRoles: req.body?.limitedToCustomerRoles ?? [],
          limitedToStores: req.body?.limitedToStores ?? [],
          customer,
          storeId: req.storeId,
        });
        return res.status(saved.denied === true ? 403 : 200).json(saved);
      } catch (err) { return next(err); }
    });
    r.get('/taxonomy/:id/page', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const page = await categoryPageAsync({
          categoryId: req.params.id,
          customer,
          storeId: req.storeId,
          languageId: req.query.languageId ?? null,
        });
        res.status(page.notFound === true ? 404 : 200).json(page);
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-002 the product record, and its host ----------------------------------- */
    r.post('/products', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const allowed = await authorizeAsync('Catalog.ProductsCreateEditDelete', customer);
        if (allowed !== true) {
          return res.status(403).json({
            ok: false,
            message: 'Access denied: Catalog.ProductsCreateEditDelete is required.',
            permission: 'Catalog.ProductsCreateEditDelete',
          });
        }
        const saved = await insertProductAsync({
          product: req.body ?? {},
          customer,
          path: req.body?.path ?? 'Admin ProductController.Create',
          storeId: req.storeId,
        });
        return res.status(saved.ok === true ? 200 : 400).json(saved);
      } catch (err) { return next(err); }
    });
    r.patch('/products/:id', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const allowed = await authorizeAsync('Catalog.ProductsCreateEditDelete', customer);
        if (allowed !== true) {
          return res.status(403).json({
            ok: false,
            message: 'Access denied: Catalog.ProductsCreateEditDelete is required.',
            permission: 'Catalog.ProductsCreateEditDelete',
          });
        }
        const { openedOnUtc, path, ...changes } = req.body ?? {};
        const saved = await updateProductAsync({
          product: req.params.id,
          changes,
          customer,
          openedOnUtc: openedOnUtc ?? null,
          path: path ?? 'Admin ProductController.Edit',
          storeId: req.storeId,
        });
        const status = saved.ok === true
          ? 200
          : (saved.denied === true ? 403 : (saved.messageKey === 'Cat.EditConflict' ? 409 : 400));
        return res.status(status).json(saved);
      } catch (err) { return next(err); }
    });
    r.get('/products/:id/state', async (req, res, next) => {
      try {
        res.json(await productStateViewAsync({ productId: req.params.id, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.get('/products/:id/mandatory-fields', async (req, res, next) => {
      try {
        const product = await productAsync(req.params.id);
        if (!product) return res.status(404).json({ ok: false, message: 'no such product' });
        return res.json(await mandatoryFieldsAsync({ product, storeId: req.storeId }));
      } catch (err) { return next(err); }
    });
    r.get('/products/:id/stock', async (req, res, next) => {
      try {
        res.json(await getTotalStockQuantityAsync({
          productId: req.params.id,
          warehouseId: req.query.warehouseId ?? null,
          useReservedQuantity: req.query.useReservedQuantity === 'true',
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/products/:id/measurements', async (req, res, next) => {
      try {
        res.json(await measurementsAsync({ productId: req.params.id, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.get('/product-editor-fields', async (req, res, next) => {
      try { res.json(await productEditorFieldsAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.get('/host/overrides', async (req, res, next) => {
      try { res.json(overrideStateAsync()); } catch (err) { next(err); }
    });
    r.get('/host/search', async (req, res, next) => {
      try {
        res.json(await hostSearchProductsAsync({
          keywords: req.query.q ?? null,
          categoryIds: req.query.categoryId ? [Number(req.query.categoryId)] : [],
          vendorId: req.query.vendorId ?? null,
          showHidden: req.query.showHidden === 'true',
          orderBy: req.query.orderBy ?? 'Position',
          pageIndex: Number(req.query.pageIndex ?? 0),
          pageSize: Number(req.query.pageSize ?? 24),
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/products/:id/pictures', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await addProductPictureAsync({
          productId: req.params.id,
          fileName: req.body?.fileName,
          contentType: req.body?.contentType ?? null,
          bytes: req.body?.fileContent ? Buffer.from(req.body.fileContent, 'utf8') : null,
          customer,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/products/:id/documents', async (req, res, next) => {
      try {
        res.json(await addProductDocumentAsync({
          productId: req.params.id,
          fileName: req.body?.fileName,
          contentType: req.body?.contentType ?? null,
          bytes: req.body?.fileContent ? Buffer.from(req.body.fileContent, 'utf8') : null,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-004 the attributes, and PRD-CAT-017 the languages ---------------------- */
    r.get('/specification-attributes', async (req, res, next) => {
      try { res.json(await specificationAttributesAsync()); } catch (err) { next(err); }
    });
    r.post('/specification-attributes', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const allowed = await authorizeAsync('Catalog.ProductsCreateEditDelete', customer);
        if (allowed !== true) return res.status(403).json({ ok: false, message: 'Access denied.' });
        return res.json(await saveSpecificationAttributeAsync({
          id: req.body?.id ?? null,
          name: req.body?.name,
          options: req.body?.options ?? [],
          localizedNames: req.body?.localizedNames ?? {},
          actor: customer?.email ?? 'catalogue staff',
          storeId: req.storeId,
        }));
      } catch (err) { return next(err); }
    });
    r.post('/products/:id/specifications', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const allowed = await authorizeAsync('Catalog.ProductsCreateEditDelete', customer);
        if (allowed !== true) return res.status(403).json({ ok: false, message: 'Access denied.' });
        return res.json(await setProductSpecificationAsync({
          productId: req.params.id,
          specificationAttributeId: req.body?.specificationAttributeId,
          optionId: req.body?.optionId ?? null,
          customValue: req.body?.customValue ?? null,
          allowFiltering: req.body?.allowFiltering === true,
          showOnProductPage: req.body?.showOnProductPage !== false,
          actor: customer?.email ?? 'catalogue staff',
          storeId: req.storeId,
        }));
      } catch (err) { return next(err); }
    });
    r.get('/products/:id/specifications', async (req, res, next) => {
      try {
        res.json(await productSpecificationsAsync({
          productId: req.params.id, languageId: req.query.languageId ?? null,
        }));
      } catch (err) { next(err); }
    });
    r.get('/product-attributes/:productId', async (req, res, next) => {
      try {
        res.json(await productAttributesOfAsync({
          productId: req.params.productId, languageId: req.query.languageId ?? null,
        }));
      } catch (err) { next(err); }
    });
    r.post('/product-attributes', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const allowed = await authorizeAsync('Catalog.ProductsCreateEditDelete', customer);
        if (allowed !== true) return res.status(403).json({ ok: false, message: 'Access denied.' });
        const saved = await saveProductAttributeAsync({
          id: req.body?.id ?? null,
          name: req.body?.name,
          localizedNames: req.body?.localizedNames ?? {},
          actor: customer?.email ?? 'catalogue staff',
          storeId: req.storeId,
        });
        if (saved.ok !== true || !req.body?.productId) return res.json(saved);
        const added = await addAttributeToProductAsync({
          productId: req.body.productId,
          productAttributeId: saved.attribute.id,
          values: req.body?.values ?? [],
          isRequired: req.body?.isRequired === true,
          controlType: req.body?.controlType ?? 'DropdownList',
        });
        return res.json({ ...saved, ...added, ok: added.ok === true });
      } catch (err) { return next(err); }
    });
    r.post('/products/:id/price-with-attributes', async (req, res, next) => {
      try {
        res.json(await priceWithAttributesAsync({
          productId: req.params.id,
          chosenValueIds: req.body?.chosenValueIds ?? [],
          languageId: req.body?.languageId ?? null,
        }));
      } catch (err) { next(err); }
    });
    r.get('/facets', async (req, res, next) => {
      try {
        res.json(await filterableValuesAsync({
          categoryId: req.query.categoryId ?? null, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/products/:id/handling', async (req, res, next) => {
      try {
        res.json(await handlingForShippingAsync({ productId: req.params.id, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.get('/products/:id/localized', async (req, res, next) => {
      try {
        res.json(req.query.languageId
          ? await localizedProductAsync({ productId: req.params.id, languageId: req.query.languageId })
          : await localizedTabsAsync({ productId: req.params.id, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.post('/products/:id/localized', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const allowed = await authorizeAsync('Catalog.ProductsCreateEditDelete', customer);
        if (allowed !== true) return res.status(403).json({ ok: false, message: 'Access denied.' });
        return res.json(await saveLocalizedProductAsync({
          productId: req.params.id,
          languageId: req.body?.languageId,
          values: req.body?.values ?? {},
          actor: customer?.email ?? 'catalogue staff',
          storeId: req.storeId,
        }));
      } catch (err) { return next(err); }
    });
    r.post('/products/:id/pre-translate', async (req, res, next) => {
      try {
        res.json(await preTranslateAsync({
          productId: req.params.id,
          languageId: req.body?.languageId,
          sourceLanguageId: req.body?.sourceLanguageId ?? null,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/products/:id/generate-description', async (req, res, next) => {
      try {
        res.json(await generateDescriptionAsync({ productId: req.params.id, storeId: req.storeId }));
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-005 the category schemas and the quality check ------------------------- */
    r.get('/schemas', async (req, res, next) => {
      try {
        res.json({
          ...await schemasViewAsync({ storeId: req.storeId }),
          versions: await versionsAsync({}),
        });
      } catch (err) { next(err); }
    });
    r.post('/schemas', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const saved = await saveSchemaAsync({
          categoryId: req.body?.categoryId,
          requiredSpecificationAttributeIds: req.body?.requiredSpecificationAttributeIds ?? [],
          requiredFields: req.body?.requiredFields ?? [],
          inheritToSubcategories: req.body?.inheritToSubcategories !== false,
          minimumImagePixels: req.body?.minimumImagePixels ?? null,
          customer,
          storeId: req.storeId,
        });
        res.status(saved.denied === true ? 403 : 200).json(saved);
      } catch (err) { next(err); }
    });
    r.post('/schemas/versions/:id/decide', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const decided = await decideSchemaVersionAsync({
          versionId: req.params.id,
          decision: req.body?.decision,
          customer,
          storeId: req.storeId,
        });
        res.status(decided.denied === true ? 403 : 200).json(decided);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/quality-check', async (req, res, next) => {
      try {
        res.json(await qualityCheckAsync({ productId: req.params.id, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.get('/schema-gaps', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await schemaGapsViewAsync({
          vendorId: customer?.vendorId ?? req.query.vendorId ?? null, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-016 the media ---------------------------------------------------------- */
    r.get('/products/:id/media', async (req, res, next) => {
      try {
        res.json(await productMediaAsync({ productId: req.params.id, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.post('/products/:id/media/pictures', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await addPictureAsync({
          productId: req.params.id,
          fileName: req.body?.fileName,
          contentType: req.body?.contentType ?? null,
          bytes: req.body?.fileContent ? Buffer.from(req.body.fileContent, 'binary') : null,
          widthPixels: req.body?.widthPixels ?? null,
          heightPixels: req.body?.heightPixels ?? null,
          altAttribute: req.body?.altAttribute ?? null,
          customer,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/products/:id/media/videos', async (req, res, next) => {
      try {
        res.json(await addVideoAsync({
          productId: req.params.id, embedHtml: req.body?.embedHtml, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/products/:id/media/360', async (req, res, next) => {
      try {
        res.json(await save360SetAsync({
          productId: req.params.id, pictureIds: req.body?.pictureIds ?? [], storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/products/:id/media/brochures', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await addBrochureAsync({
          productId: req.params.id,
          title: req.body?.title ?? null,
          fileName: req.body?.fileName,
          contentType: req.body?.contentType ?? null,
          bytes: req.body?.fileContent ? Buffer.from(req.body.fileContent, 'binary') : null,
          customer,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/products/:id/media/3d', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await save3dObjectAsync({
          productId: req.params.id,
          fileName: req.body?.fileName,
          contentType: req.body?.contentType ?? null,
          bytes: req.body?.fileContent ? Buffer.from(req.body.fileContent, 'binary') : null,
          previewPictureId: req.body?.previewPictureId ?? null,
          altText: req.body?.altText ?? null,
          customer,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-032 the catalogue audit log -------------------------------------------- */
    r.get('/products/:id/audit', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const audit = await listingAuditAsync({
          productId: req.params.id, customer, storeId: req.storeId,
        });
        res.status(audit.denied === true ? 403 : 200).json(audit);
      } catch (err) { next(err); }
    });
    r.post('/products/:id/audit/view', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await recordListingViewAsync({
          productId: req.params.id,
          customer,
          ipAddress: req.body?.ipAddress ?? req.ip ?? null,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-022 and PRD-CAT-043 the lifecycle and the moderation ------------------- */
    r.get('/moderation/queues', async (req, res, next) => {
      try {
        res.json({
          ok: true,
          queues: await queuesAsync({ storeId: req.storeId }),
          rules: await rulesAsync({ storeId: req.storeId }),
          engine: await moderationEngineAsync({ storeId: req.storeId }),
          states: SM_CAT_01,
          stepStates: SM_CAT_02,
          pauseReasons: Object.values(LISTING_PAUSE_REASON),
        });
      } catch (err) { next(err); }
    });
    r.post('/moderation/queues', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const saved = await saveQueueAsync({
          id: req.body?.id ?? null,
          name: req.body?.name,
          isDefault: req.body?.isDefault === true,
          forSellers: req.body?.forSellers === true,
          steps: req.body?.steps ?? [],
          customer,
          storeId: req.storeId,
        });
        res.status(saved.denied === true ? 403 : 200).json(saved);
      } catch (err) { next(err); }
    });
    r.post('/moderation/rules', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const saved = await saveAssignmentRuleAsync({
          id: req.body?.id ?? null,
          priority: req.body?.priority,
          queueId: req.body?.queueId,
          categoryId: req.body?.categoryId ?? null,
          vendorId: req.body?.vendorId ?? null,
          sellerTier: req.body?.sellerTier ?? null,
          limitedToStoreId: req.body?.limitedToStoreId ?? null,
          isActive: req.body?.isActive !== false,
          customer,
          storeId: req.storeId,
        });
        res.status(saved.denied === true ? 403 : 200).json(saved);
      } catch (err) { next(err); }
    });
    r.get('/moderation/worklist', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const list = await queueWorklistAsync({
          queueId: req.query.queueId ?? null, customer, storeId: req.storeId,
        });
        res.status(list.denied === true ? 403 : 200).json(list);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/queue', async (req, res, next) => {
      try {
        const product = await repository('Product').getByIdAsync(Number(req.params.id));
        if (!product) return res.status(404).json({ ok: false, message: 'no such product' });
        return res.json(await queueForAsync({ product, storeId: req.storeId }));
      } catch (err) { return next(err); }
    });
    r.get('/products/:id/decision', async (req, res, next) => {
      try { res.json(await listingDecisionAsync({ productId: req.params.id })); } catch (err) { next(err); }
    });
    r.post('/products/:id/lifecycle/:operation', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        // an empty box on the form is no reason at all, not a reason called ""
        const given = req.body?.reason === undefined || String(req.body.reason).trim() === ''
          ? undefined
          : String(req.body.reason).trim();
        const args = {
          productId: req.params.id,
          customer,
          storeId: req.storeId,
          reason: given,
          decision: req.body?.decision,
        };
        let answer;
        switch (req.params.operation) {
          case 'submit': answer = await submitListingAsync(args); break;
          case 'decide': answer = await decideStepAsync(args); break;
          case 'publish': answer = await publishListingAsync(args); break;
          case 'pause':
            answer = await pauseListingAsync({
              ...args, reason: given ?? LISTING_PAUSE_REASON.Manual,
            });
            break;
          case 'resume':
            answer = await resumeListingAsync({
              ...args, reason: given ?? LISTING_PAUSE_REASON.Manual,
            });
            break;
          case 'archive': answer = await archiveListingAsync(args); break;
          case 'withdraw-submission': answer = await withdrawSubmissionOnEditAsync(args); break;
          case 'low-stock-republish':
            answer = await lowStockRepublishAsync({ productId: req.params.id, storeId: req.storeId });
            break;
          default:
            return res.status(400).json({ ok: false, message: `no lifecycle operation ${req.params.operation}` });
        }
        return res.status(answer.denied === true ? 403 : 200).json(answer);
      } catch (err) { return next(err); }
    });

    /* -- PRD-CAT-023 the versions and the draft buffer ---------------------------------- */
    r.get('/products/:id/versions', async (req, res, next) => {
      try { res.json(await versionListAsync({ productId: req.params.id })); } catch (err) { next(err); }
    });
    r.get('/products/:id/versions/compare', async (req, res, next) => {
      try {
        res.json(await compareVersionsAsync({
          productId: req.params.id, from: req.query.from, to: req.query.to,
        }));
      } catch (err) { next(err); }
    });
    r.post('/products/:id/versions/:version/restore', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const restored = await restoreVersionAsync({
          productId: req.params.id, version: req.params.version, customer, storeId: req.storeId,
        });
        res.status(restored.denied === true ? 403 : 200).json(restored);
      } catch (err) { next(err); }
    });
    r.post('/products/:id/autosave', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await autosaveAsync({
          productId: req.params.id, values: req.body?.values ?? {}, customer, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/products/:id/draft', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await draftBufferAsync({ productId: req.params.id, customer }));
      } catch (err) { next(err); }
    });
    r.post('/products/:id/draft/:choice', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await resolveDraftBufferAsync({
          productId: req.params.id, choice: req.params.choice, customer, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-039, 012, 014, 041 the prices, the tax category and the units ---------- */
    r.get('/price-lists', async (req, res, next) => {
      try {
        res.json({
          ok: true,
          priceLists: await priceListsAsync({ storeId: req.storeId }),
          calculationTypes: Object.values(CALCULATION_TYPE),
          strategies: Object.values(PRICE_LIST_STRATEGY),
          strategyInForce: await getSettingAsync('catalogsettings.priceliststrategy', req.storeId) ?? null,
          cacheProductPrices: await getSettingAsync('catalogsettings.cacheproductprices', req.storeId) ?? null,
          scope: await priceListScopeAsync({ storeId: req.storeId }),
        });
      } catch (err) { next(err); }
    });
    r.post('/price-lists', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const saved = await savePriceListAsync({
          id: req.body?.id ?? null,
          name: req.body?.name,
          isActive: req.body?.isActive !== false,
          startDateUtc: req.body?.startDateUtc ?? null,
          endDateUtc: req.body?.endDateUtc ?? null,
          calculationType: req.body?.calculationType ?? CALCULATION_TYPE.FixedPrice,
          calculationValue: req.body?.calculationValue ?? 0,
          priority: req.body?.priority ?? 1,
          items: req.body?.items ?? [],
          customerIds: req.body?.customerIds ?? [],
          customerRoleNames: req.body?.customerRoleNames ?? [],
          customer,
          storeId: req.storeId,
        });
        res.status(saved.denied === true ? 403 : 200).json(saved);
      } catch (err) { next(err); }
    });
    r.delete('/price-lists/:id', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const removed = await deletePriceListAsync({
          id: req.params.id, customer, storeId: req.storeId,
        });
        res.status(removed.denied === true ? 403 : 200).json(removed);
      } catch (err) { next(err); }
    });
    r.get('/price-lists/conflicts', async (req, res, next) => {
      try { res.json(await pricingConflictsAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.post('/price-lists/:id/company/:companyId', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const assigned = await assignToCompanyAsync({
          priceListId: req.params.id, companyId: req.params.companyId, customer, storeId: req.storeId,
        });
        res.status(assigned.denied === true ? 403 : 200).json(assigned);
      } catch (err) { next(err); }
    });
    r.post('/price-lists/import', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const imported = await importPriceListsAsync({
          rows: req.body?.rows ?? [], customer, storeId: req.storeId,
        });
        res.status(imported.denied === true ? 403 : 200).json(imported);
      } catch (err) { next(err); }
    });
    r.get('/price-lists/export', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const exported = await exportPriceListsAsync({ customer, storeId: req.storeId });
        res.status(exported.denied === true ? 403 : 200).json(exported);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/price', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const product = await repository('Product').getByIdAsync(Number(req.params.id));
        if (!product) return res.status(404).json({ ok: false, message: 'no such product' });
        return res.json(await pricedAsync({
          product,
          customer,
          quantity: Number(req.query.quantity ?? 1),
          storeId: req.storeId,
          quotedPrice: req.query.quotedPrice === undefined ? null : Number(req.query.quotedPrice),
        }));
      } catch (err) { return next(err); }
    });
    r.get('/products/:id/price-parts', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const product = await repository('Product').getByIdAsync(Number(req.params.id));
        if (!product) return res.status(404).json({ ok: false, message: 'no such product' });
        return res.json({
          ok: true,
          priceList: await priceListPriceAsync({ product, customer, storeId: req.storeId }),
          tierPrice: await preferredTierPriceAsync({
            product, customer, quantity: Number(req.query.quantity ?? 1), storeId: req.storeId,
          }),
        });
      } catch (err) { return next(err); }
    });
    r.get('/tax-categories', async (req, res, next) => {
      try { res.json(await taxCategoryForFormAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.get('/products/:id/tax', async (req, res, next) => {
      try {
        res.json(await taxForLineAsync({
          productId: req.params.id,
          amount: Number(req.query.amount ?? 0),
          customerTaxExempt: req.query.customerTaxExempt === 'true',
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/measure-units', async (req, res, next) => {
      try {
        res.json({ ok: true, units: await measureUnitsAsync(), held: UOM_HELD_BY });
      } catch (err) { next(err); }
    });
    r.post('/measure-units', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const saved = await saveMeasureUnitAsync({
          id: req.body?.id ?? null,
          code: req.body?.code,
          name: req.body?.name,
          baseUnitCode: req.body?.baseUnitCode ?? null,
          conversionFactor: req.body?.conversionFactor,
          customer,
          storeId: req.storeId,
        });
        res.status(saved.denied === true ? 403 : 200).json(saved);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/packs', async (req, res, next) => {
      try {
        res.json(await packChoiceAsync({
          productId: req.params.id, packCode: req.query.pack ?? null, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/quantity-check', async (req, res, next) => {
      try { res.json(await quantityAcceptedAsync({ quantity: req.query.quantity })); } catch (err) { next(err); }
    });

    /* -- PRD-CAT-042 the fixed prices and the order-total adjustments ------------------- */
    r.get('/products/:id/fixed-prices', async (req, res, next) => {
      try {
        res.json({ ok: true, fixedPrices: await fixedPricesAsync({ productId: req.params.id }) });
      } catch (err) { next(err); }
    });
    r.post('/products/:id/fixed-prices', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const saved = await saveFixedPriceAsync({
          productId: req.params.id,
          currencyCode: req.body?.currencyCode,
          price: req.body?.price,
          customer,
          storeId: req.storeId,
        });
        res.status(saved.denied === true ? 403 : 200).json(saved);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/price-in/:currencyCode', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const product = await repository('Product').getByIdAsync(Number(req.params.id));
        if (!product) return res.status(404).json({ ok: false, message: 'no such product' });
        return res.json({
          ok: true,
          fixed: await fixedPriceForAsync({
            product, currencyCode: req.params.currencyCode, customer, storeId: req.storeId,
          }),
          orderLine: await orderLineAmountAsync({
            product,
            currencyCode: req.params.currencyCode,
            currencyRate: Number(req.query.rate ?? 1),
            customer,
            storeId: req.storeId,
          }),
        });
      } catch (err) { return next(err); }
    });
    r.get('/order-totals/providers', async (req, res, next) => {
      try {
        res.json({ ok: true, providers: orderTotalProviders(), kinds: Object.values(ADJUSTMENT_KIND) });
      } catch (err) { next(err); }
    });
    r.post('/order-totals/adjust', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await totalsWithAdjustmentsAsync({
          total: Number(req.body?.total ?? 0),
          customer,
          storeId: req.storeId,
          reference: req.body?.reference ?? null,
        }));
      } catch (err) { next(err); }
    });
    r.get('/orders/:id/adjustments', async (req, res, next) => {
      try {
        const read = await orderAdjustmentsAsync({ orderId: req.params.id });
        res.status(read.ok === true ? 200 : 404).json(read);
      } catch (err) { next(err); }
    });
    r.post('/orders/:id/recalculate', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const allowed = await authorizeAsync('Orders.OrdersEdit', customer);
        if (allowed !== true) return res.status(403).json({ ok: false, message: 'Access denied.' });
        return res.json(await updateOrderTotalAsync({
          orderId: req.params.id, nativeTotal: Number(req.body?.nativeTotal ?? 0), storeId: req.storeId,
        }));
      } catch (err) { return next(err); }
    });

    /* -- PRD-CAT-040 the assortments and PRD-CAT-013 the call for price ----------------- */
    r.get('/assortments', async (req, res, next) => {
      try {
        res.json({ ok: true, assortments: await assortmentsAsync({ storeId: req.storeId }) });
      } catch (err) { next(err); }
    });
    r.post('/assortments', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const saved = await saveAssortmentAsync({
          companyId: req.body?.companyId,
          productIds: req.body?.productIds ?? [],
          customer,
          storeId: req.storeId,
        });
        res.status(saved.denied === true ? 403 : 200).json(saved);
      } catch (err) { next(err); }
    });
    r.get('/assortments/catalogue', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await assortmentCatalogueAsync({ customer, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.get('/products/:id/call-for-price', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await callForPriceViewAsync({
          productId: req.params.id, customer, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/products/:id/request-quote', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await requestQuoteAsync({
          productId: req.params.id,
          quantity: req.body?.quantity ?? 1,
          attributesXml: req.body?.attributesXml ?? null,
          notes: req.body?.notes ?? null,
          customer,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-006, 007, 008 the variants, the bundles and the copies ---------------- */
    r.get('/products/:id/combinations', async (req, res, next) => {
      try {
        res.json({ ok: true, combinations: await combinationsAsync({ productId: req.params.id }) });
      } catch (err) { next(err); }
    });
    r.post('/products/:id/combinations/generate', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const made = await generateCombinationsAsync({
          productId: req.params.id, customer, storeId: req.storeId,
        });
        res.status(made.denied === true ? 403 : 200).json(made);
      } catch (err) { next(err); }
    });
    r.post('/products/:id/combinations', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const saved = await saveCombinationAsync({
          id: req.body?.id ?? null,
          productId: req.params.id,
          valueIds: req.body?.valueIds ?? [],
          sku: req.body?.sku ?? null,
          gtin: req.body?.gtin ?? null,
          overriddenPrice: req.body?.overriddenPrice ?? null,
          stockQuantity: req.body?.stockQuantity ?? 0,
          allowOutOfStockOrders: req.body?.allowOutOfStockOrders === true,
          pictureId: req.body?.pictureId ?? null,
          customer,
          storeId: req.storeId,
        });
        res.status(saved.denied === true ? 403 : 200).json(saved);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/combination', async (req, res, next) => {
      try {
        res.json(await combinationViewAsync({
          productId: req.params.id,
          valueIds: String(req.query.values ?? '').split(',').filter(Boolean).map(Number),
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/bundles', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const saved = await saveBundleAsync({
          name: req.body?.name,
          price: req.body?.price,
          components: req.body?.components ?? [],
          fullDescription: req.body?.fullDescription ?? 'A bundle.',
          customer,
          storeId: req.storeId,
        });
        res.status(saved.denied === true ? 403 : 200).json(saved);
      } catch (err) { next(err); }
    });
    r.get('/bundles/:id', async (req, res, next) => {
      try { res.json(await bundleViewAsync({ bundleId: req.params.id })); } catch (err) { next(err); }
    });
    r.post('/products/:id/copy', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const copied = await copyProductAsync({
          productId: req.params.id,
          name: req.body?.name ?? null,
          copyImages: req.body?.copyImages !== false,
          publishedRequested: req.body?.published === true,
          customer,
          storeId: req.storeId,
        });
        res.status(copied.denied === true ? 403 : 200).json(copied);
      } catch (err) { next(err); }
    });
    r.get('/listing-templates', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json({
          ok: true,
          templates: await templatesAsync({ customer, storeId: req.storeId }),
          fields: TEMPLATE_FIELDS,
        });
      } catch (err) { next(err); }
    });
    r.post('/listing-templates', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const saved = await saveTemplateAsync({
          name: req.body?.name, productId: req.body?.productId, customer, storeId: req.storeId,
        });
        res.status(saved.denied === true ? 403 : 200).json(saved);
      } catch (err) { next(err); }
    });
    r.post('/listing-templates/:id/create', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await createFromTemplateAsync({
          templateId: req.params.id, name: req.body?.name, customer, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-009, 010 the import and the report, and PRD-CAT-038 the wizard -------- */
    r.get('/imports', async (req, res, next) => {
      try {
        res.json({
          ok: true,
          jobs: await importJobsAsync({ storeId: req.storeId }),
          formats: IMPORT_FORMATS,
          columns: IMPORT_COLUMNS,
          states: SM_CAT_08,
        });
      } catch (err) { next(err); }
    });
    r.post('/imports', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const uploaded = await uploadImportAsync({
          format: req.body?.format,
          rows: req.body?.rows ?? [],
          fileName: req.body?.fileName ?? null,
          confirmedLargeFile: req.body?.confirmedLargeFile === true,
          customer,
          storeId: req.storeId,
        });
        res.status(uploaded.denied === true ? 403 : 200).json(uploaded);
      } catch (err) { next(err); }
    });
    r.post('/imports/:id/validate', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await validateImportAsync({
          jobId: req.params.id, customer, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/imports/:id/commit', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await commitImportAsync({
          jobId: req.params.id, customer, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/imports/:id/report', async (req, res, next) => {
      try {
        const rows = await importErrorsAsync({ jobId: req.params.id });
        res.json({
          ok: true,
          errors: rows,
          csv: ['row,column,message', ...rows.map((e) => `${e.rowNo},${e.column},"${String(e.message).replace(/"/g, '""')}"`)].join('\n'),
        });
      } catch (err) { next(err); }
    });
    r.get('/exports', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const exported = await exportProductsAsync({
          format: req.query.format ?? 'xlsx',
          customer,
          storeId: req.storeId,
          filter: { keywords: req.query.q ?? null },
        });
        res.status(exported.denied === true ? 403 : 200).json(exported);
      } catch (err) { next(err); }
    });
    r.get('/wizard/steps', async (req, res, next) => {
      try {
        res.json(await wizardStepsAsync({
          categoryId: req.query.categoryId ?? null, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/wizard/step', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await saveWizardStepAsync({
          sessionKey: req.body?.sessionKey ?? null,
          step: req.body?.step,
          values: req.body?.values ?? {},
          customer,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/wizard/:sessionKey', async (req, res, next) => {
      try { res.json(await resumeWizardAsync({ sessionKey: req.params.sessionKey })); } catch (err) { next(err); }
    });
    r.post('/wizard/:sessionKey/submit', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await submitWizardAsync({
          sessionKey: req.params.sessionKey, customer, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-021, 024, 025, 030, 036, 037 the policy and the rules ----------------- */
    r.get('/policy/rules', async (req, res, next) => {
      try {
        res.json({
          ok: true,
          rules: await prohibitedRulesAsync({ storeId: req.storeId }),
          types: Object.values(RULE_TYPE),
          actions: Object.values(RULE_ACTION),
        });
      } catch (err) { next(err); }
    });
    r.post('/policy/rules', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const saved = await saveProhibitedRuleAsync({
          id: req.body?.id ?? null,
          type: req.body?.type,
          value: req.body?.value,
          languageId: req.body?.languageId ?? null,
          action: req.body?.action ?? RULE_ACTION.Block,
          isActive: req.body?.isActive !== false,
          customer,
          storeId: req.storeId,
        });
        res.status(saved.denied === true ? 403 : 200).json(saved);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/policy-check', async (req, res, next) => {
      try {
        const product = await repository('Product').getByIdAsync(Number(req.params.id));
        if (!product) return res.status(404).json({ ok: false, message: 'no such product' });
        return res.json(await checkProhibitedAsync({ product, storeId: req.storeId }));
      } catch (err) { return next(err); }
    });
    r.get('/policy/reports', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const allowed = await authorizeAsync('Misc.Catalogue.Policy.CreateEditDelete', customer);
        if (allowed !== true) return res.status(403).json({ ok: false, message: 'Access denied.' });
        return res.json({
          ok: true,
          reports: await listingReportsAsync({ storeId: req.storeId }),
          takedowns: await takedownsAsync({ storeId: req.storeId }),
          states: SM_CAT_04,
          stateNames: Object.values(REPORT_STATE),
        });
      } catch (err) { return next(err); }
    });
    r.post('/products/:id/report', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await reportListingAsync({
          productId: req.params.id,
          reasonCode: req.body?.reasonCode,
          text: req.body?.text ?? null,
          customer,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/policy/takedowns', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const recorded = await recordTakedownAsync({
          productId: req.body?.productId,
          requester: req.body?.requester,
          basis: req.body?.basis,
          evidence: (req.body?.evidence ?? []).map((f) => ({
            fileName: f.fileName,
            contentType: f.contentType ?? 'application/pdf',
            bytes: f.fileContent ? Buffer.from(f.fileContent, 'binary') : null,
          })),
          customer,
          storeId: req.storeId,
        });
        res.status(recorded.denied === true ? 403 : 200).json(recorded);
      } catch (err) { next(err); }
    });
    r.post('/policy/:kind/:id/decide', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const decided = await decideReportAsync({
          kind: req.params.kind === 'takedowns' ? 'takedown' : 'report',
          id: req.params.id,
          decision: req.body?.decision,
          reason: req.body?.reason ?? null,
          customer,
          storeId: req.storeId,
        });
        res.status(decided.denied === true ? 403 : 200).json(decided);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/availability', async (req, res, next) => {
      try { res.json(await availabilityCheckAsync({ productId: req.params.id })); } catch (err) { next(err); }
    });
    r.post('/products/:id/withdraw', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const withdrawn = await withdrawListingAsync({
          productId: req.params.id, reason: req.body?.reason ?? null, customer, storeId: req.storeId,
        });
        res.status(withdrawn.denied === true ? 403 : 200).json(withdrawn);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/cart-line-check', async (req, res, next) => {
      try { res.json(await cartLineCheckAsync({ productId: req.params.id })); } catch (err) { next(err); }
    });
    r.get('/stale-listings', async (req, res, next) => {
      try {
        res.json({ ok: true, flags: await staleFlagsAsync({ storeId: req.storeId }) });
      } catch (err) { next(err); }
    });
    r.post('/stale-listings/run', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const allowed = await authorizeAsync('Misc.Catalogue.Listings.Manage', customer);
        if (allowed !== true) return res.status(403).json({ ok: false, message: 'Access denied.' });
        return res.json(await runStaleTaskAsync({ storeId: req.storeId }));
      } catch (err) { return next(err); }
    });
    r.post('/products/:id/confirm-fresh', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await confirmListingFreshAsync({
          productId: req.params.id, customer, storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/products/:id/returnability', async (req, res, next) => {
      try { res.json(await returnabilityAsync({ productId: req.params.id, storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.get('/returnability/for-new', async (req, res, next) => {
      try {
        res.json(await returnabilityForNewProductAsync({
          categoryIds: String(req.query.categoryIds ?? '').split(',').filter(Boolean).map(Number),
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/channel-catalogue', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await channelCatalogueAsync({ customer, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.get('/products/:id/quantity-rules', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await quantityRuleCheckAsync({
          productId: req.params.id,
          quantity: Number(req.query.quantity ?? 1),
          customer,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/products/:id/over-maximum', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await requestOverMaximumAsync({
          productId: req.params.id,
          quantity: Number(req.body?.quantity ?? 1),
          customer,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/over-maximum', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const allowed = await authorizeAsync('Misc.Catalogue.Listings.Manage', customer);
        if (allowed !== true) return res.status(403).json({ ok: false, message: 'Access denied.' });
        return res.json({ ok: true, requests: await overMaxRequestsAsync({ storeId: req.storeId }) });
      } catch (err) { return next(err); }
    });

    /* -- PRD-CAT-026, 027, 028, 031 the services, the bookings and the promise --------- */
    r.get('/services/templates', async (req, res, next) => {
      try { res.json(await listingTemplatesOfferedAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.post('/services', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const created = await createServiceListingAsync({
          name: req.body?.name,
          price: req.body?.price,
          fullDescription: req.body?.fullDescription ?? 'A service.',
          serviceType: req.body?.serviceType,
          deliveryMethod: req.body?.deliveryMethod,
          coverageAreas: req.body?.coverageAreas ?? [],
          qualifications: req.body?.qualifications ?? [],
          customer,
          storeId: req.storeId,
        });
        res.status(created.denied === true ? 403 : 200).json(created);
      } catch (err) { next(err); }
    });
    r.get('/services/:id', async (req, res, next) => {
      try { res.json(await serviceViewAsync({ productId: req.params.id, storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.get('/services/:id/area-check', async (req, res, next) => {
      try {
        res.json(await serviceAreaCheckAsync({ productId: req.params.id, area: req.query.area }));
      } catch (err) { next(err); }
    });
    r.get('/services/:id/after-sale', async (req, res, next) => {
      try { res.json(await serviceAfterSaleAsync({ productId: req.params.id })); } catch (err) { next(err); }
    });
    r.get('/products/:id/slots', async (req, res, next) => {
      try {
        res.json(await freeSlotsAsync({
          productId: req.params.id,
          storePickupPointId: req.query.outlet ?? null,
          days: Number(req.query.days ?? 14),
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/products/:id/slots', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const written = await writeSlotsAsync({
          productId: req.params.id, slots: req.body?.slots ?? [], customer, storeId: req.storeId,
        });
        res.status(written.denied === true ? 403 : 200).json(written);
      } catch (err) { next(err); }
    });
    r.post('/slots/:id/hold', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await holdSlotAsync({
          slotId: req.params.id,
          cartItemId: req.body?.cartItemId ?? null,
          customer,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.post('/slots/:id/book', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await bookDirectlyAsync({
          slotId: req.params.id,
          customerId: req.body?.customerId ?? customer?.id ?? null,
          reference: req.body?.reference ?? null,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/bookings', async (req, res, next) => {
      try {
        res.json({
          ok: true,
          bookings: await bookingsAsync({
            slotId: req.query.slotId ?? null, productId: req.query.productId ?? null,
          }),
          states: SM_CAT_05,
          stateNames: Object.values(BOOKING_STATE),
          outcomes: Object.values(OUTCOME),
        });
      } catch (err) { next(err); }
    });
    r.post('/bookings/:id/outcome', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await recordOutcomeAsync({
          bookingId: req.params.id,
          outcome: req.body?.outcome,
          recordedBy: customer?.email ?? null,
        }));
      } catch (err) { next(err); }
    });
    r.post('/bookings/:id/release', async (req, res, next) => {
      try {
        res.json(await releaseBookingAsync({
          bookingId: req.params.id, reason: req.body?.reason ?? null,
        }));
      } catch (err) { next(err); }
    });
    r.post('/bookings/recount', async (req, res, next) => {
      try { res.json(await recountCapacityAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.get('/products/:id/location', async (req, res, next) => {
      try { res.json(await locationViewAsync({ productId: req.params.id, storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.post('/products/:id/location', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const saved = await saveLocationAsync({
          productId: req.params.id,
          latitude: req.body?.latitude ?? null,
          longitude: req.body?.longitude ?? null,
          polygon: req.body?.polygon ?? null,
          customer,
          storeId: req.storeId,
        });
        res.status(saved.denied === true ? 403 : 200).json(saved);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/delivery-promise', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await deliveryPromiseAsync({
          productId: req.params.id,
          address: req.query.district ? { district: req.query.district } : null,
          customer,
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-003 the identifier patterns -------------------------------------------- */
    r.get('/sku-patterns', async (req, res, next) => {
      try { res.json(await identifierViewAsync({ storeId: req.storeId })); } catch (err) { next(err); }
    });
    r.post('/sku-patterns', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const allowed = await authorizeAsync('Catalog.ProductsCreateEditDelete', customer);
        if (allowed !== true) {
          return res.status(403).json({
            ok: false, message: 'Access denied: Catalog.ProductsCreateEditDelete is required.',
          });
        }
        return res.json(await savePatternAsync({
          id: req.body?.id ?? null,
          prefix: req.body?.prefix ?? '',
          includeYear: req.body?.includeYear !== false,
          sequenceDigits: req.body?.sequenceDigits ?? 5,
          isActive: req.body?.isActive !== false,
          actor: customer?.email ?? 'catalogue staff',
          storeId: req.storeId,
        }));
      } catch (err) { return next(err); }
    });

    r.get('/listings/:vendorId', async (req, res, next) => {
      try {
        res.json(await vendorListingStateAsync({ vendorId: req.params.vendorId, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.post('/listings/products/:id/published', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const allowed = await authorizeAsync('Catalog.ProductsCreateEditDelete', customer);
        if (allowed !== true) {
          return res.status(403).json({
            ok: false,
            message: 'Access denied: Catalog.ProductsCreateEditDelete is required.',
            permission: 'Catalog.ProductsCreateEditDelete',
          });
        }
        return res.json(await setPublishedAsync({
          productId: req.params.id,
          published: req.body?.published === true,
          actor: customer?.email ?? 'administrator',
          path: req.body?.path ?? 'Admin ProductController.Edit',
          storeId: req.storeId,
        }));
      } catch (err) { return next(err); }
    });
    r.post('/listings/products/:id/submit', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        res.json(await submitForReviewAsync({
          productId: req.params.id,
          actor: customer?.email ?? 'seller',
          storeId: req.storeId,
        }));
      } catch (err) { next(err); }
    });
    r.get('/categories/:id/vendor-products-allowed', async (req, res, next) => {
      try { res.json(await canVendorAddProductsAsync(req.params.id)); } catch (err) { next(err); }
    });
    r.get('/listings/:vendorId/product-limit', async (req, res, next) => {
      try {
        res.json(await vendorProductLimitAsync({ vendorId: req.params.vendorId, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.get('/listings/:vendorId/pause-reasons', async (req, res, next) => {
      try { res.json({ ok: true, reasons: await pauseReasonsAsync(req.params.vendorId) }); } catch (err) { next(err); }
    });
    r.get('/categories', async (req, res, next) => {
      try { res.json(await categoriesAsync()); } catch (err) { next(err); }
    });
    r.get('/categories/tree', async (req, res, next) => {
      try { res.json(await categoryTreeAsync()); } catch (err) { next(err); }
    });
    r.get('/vendors', async (req, res, next) => {
      try { res.json(await vendorsAsync()); } catch (err) { next(err); }
    });
    r.get('/products', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const storeId = Number(req.query.storeId ?? req.storeId);
        const all = req.query.q
          ? await searchProductsAsync({ term: req.query.q, storeId })
          : await productsAsync({ storeId });
        const out = [];
        for (const p of all) out.push(await viewProductAsync(p, { customer, storeId }));
        res.json(out);
      } catch (err) { next(err); }
    });
    // the admin product list: staff see drafts and paused listings too (native showHidden)
    r.get('/products/all', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const allowed = await authorizeAsync('Catalog.ProductsView', customer)
          || await authorizeAsync('Catalog.ProductsCreateEditDelete', customer);
        if (allowed !== true) {
          return res.status(403).json({ ok: false, message: 'Access denied: Catalog.ProductsView is required.' });
        }
        const found = await searchHostProductsAsync({
          keywords: req.query.q ?? null,
          showHidden: true,
          pageSize: Number(req.query.pageSize ?? 200),
          storeId: req.storeId,
        });
        return res.json({
          ok: true,
          products: (found.items ?? []).map((p) => ({
            id: p.id,
            name: p.name,
            sku: p.sku ?? null,
            price: p.price ?? null,
            published: p.published === true,
            vendorId: p.vendorId ?? null,
          })),
        });
      } catch (err) { return next(err); }
    });
    r.get('/products/:id', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const storeId = Number(req.query.storeId ?? req.storeId);
        const product = await productAsync(req.params.id);
        if (!product) return res.status(404).json({ message: 'product not found' });
        // AC-PLT-013-01-01: a product of another store is not reachable in this one
        if (!await authorizedForStoreAsync('Product', product, storeId)) {
          return res.status(404).json({ message: 'product not found in this store', storeId });
        }
        // native ProductController.ProductDetails: with
        // CatalogSettings.AllowViewUnpublishedProductPage off, an unpublished product page is not
        // found - except for a user who may manage products, who is allowed to preview it
        // (AC-SEL-019-01-03).
        if (product.published !== true) {
          const viewable = await getSettingAsync('catalogsettings.allowviewunpublishedproductpage', storeId);
          const mayManage = await authorizeAsync('Catalog.ProductsView', customer)
            || await authorizeAsync('Catalog.ProductsCreateEditDelete', customer);
          if (viewable !== true && mayManage !== true) {
            return res.status(404).json({
              message: 'product not found',
              published: false,
              setting: 'catalogsettings.allowviewunpublishedproductpage',
            });
          }
        }
        const view = await viewProductAsync(product, {
          customer, quantity: Number(req.query.quantity ?? 1), storeId,
        });
        // the native ProductDetailsModel is prepared here, so this is where the model-prepared
        // event belongs; PRD-CAT-034 consumes it to count the view (AC-CAT-034-02-01, 02-05)
        await ctx.events.publishAsync('ModelPreparedEvent<ProductDetailsModel>', {
          productId: product.id,
          storeId,
          referer: req.headers.referer ?? null,
        });
        return res.json(view);
      } catch (err) { return next(err); }
    });

    /* -- PRD-CAT-018 product questions and answers -------------------------------------- */
    r.get('/products/:id/questions', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const forStaff = req.query.forStaff === 'true'
          && await authorizeAsync('Misc.Catalogue.Questions.CreateEditDelete', customer);
        res.json(await productQuestionsAsync({ productId: req.params.id, forStaff }));
      } catch (err) { next(err); }
    });
    r.post('/products/:id/questions', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await askQuestionAsync({
          productId: req.params.id, text: req.body?.text, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/questions/:id/answer', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await answerQuestionAsync({
          questionId: req.params.id, text: req.body?.text, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.get('/questions/submitted', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        if (!await authorizeAsync('Misc.Catalogue.Questions.CreateEditDelete', customer)) {
          return res.status(403).json({
            denied: true, permission: 'Misc.Catalogue.Questions.CreateEditDelete',
          });
        }
        return res.json(await submittedQaAsync({ storeId: req.storeId }));
      } catch (err) { return next(err); }
    });
    r.post('/questions/moderate', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await moderateQaAsync({
          kind: req.body?.kind ?? 'question',
          id: req.body?.id,
          decision: req.body?.decision,
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-019 regulatory metadata and certificates ------------------------------- */
    r.get('/products/:id/certificates', async (req, res, next) => {
      try {
        res.json({
          certificates: await certificatesAsync({ productId: req.params.id }),
          complianceStatus: await complianceStatusAsync({ productId: req.params.id }),
        });
      } catch (err) { next(err); }
    });
    r.post('/products/:id/certificates', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveCertificateAsync({
          productId: req.params.id, ...req.body, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/products/:id/compliance', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await setComplianceStatusAsync({
          productId: req.params.id,
          status: req.body?.status,
          reason: req.body?.reason ?? null,
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/certificates/run-task', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        if (!await authorizeAsync('Misc.Catalogue.Compliance.CreateEditDelete', customer)) {
          return res.status(403).json({
            denied: true, permission: 'Misc.Catalogue.Compliance.CreateEditDelete',
          });
        }
        return res.json(await runCertificateTaskAsync({ storeId: req.storeId }));
      } catch (err) { return next(err); }
    });

    r.get('/regulatory-fields', async (req, res, next) => {
      try {
        res.json({
          fields: await regulatoryFieldsAsync({
            categoryId: req.query.categoryId ?? null,
          }),
        });
      } catch (err) { next(err); }
    });
    r.post('/regulatory-fields', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveRegulatoryFieldAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/products/:id/regulatory', async (req, res, next) => {
      try {
        const product = await repository('Product').getByIdAsync(Number(req.params.id));
        const held = await regulatoryValuesAsync({ productId: req.params.id });
        const asked = [];
        for (const categoryId of product?.categoryIds ?? []) {
          // eslint-disable-next-line no-await-in-loop
          for (const field of await regulatoryFieldsAsync({ categoryId })) {
            asked.push({
              ...field,
              value: held.find((v) => Number(v.fieldId) === Number(field.id))?.value ?? '',
            });
          }
        }
        res.json({ ok: true, fields: asked, values: asked });
      } catch (err) { next(err); }
    });
    r.post('/products/:id/regulatory', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveRegulatoryValuesAsync({
          productId: req.params.id, values: req.body?.values ?? {}, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-020 origin and provenance content -------------------------------------- */
    r.get('/manufacturers', async (req, res, next) => {
      try {
        const rows = await repository('Manufacturer').getAllAsync((m) => m.deleted !== true);
        res.json({
          manufacturers: rows.map((m) => ({
            id: m.id,
            name: m.name,
            description: m.description ?? null,
            pictureId: m.pictureId ?? null,
            storyTopicSystemName: m.storyTopicSystemName ?? null,
          })),
        });
      } catch (err) { next(err); }
    });
    r.get('/manufacturers/:id', async (req, res, next) => {
      try {
        const producer = await repository('Manufacturer').getByIdAsync(Number(req.params.id));
        if (!producer || producer.deleted === true || producer.published === false) {
          return res.status(404).json({ ok: false, message: 'no such producer' });
        }
        const story = producer.storyTopicSystemName
          ? await repository('Topic').getOneAsync((t) => t.systemName === producer.storyTopicSystemName
            && t.published === true)
          : null;
        const products = (await repository('Product')
          .getAllAsync((pr) => Number(pr.manufacturerId) === Number(producer.id)
            && pr.published === true && pr.deleted !== true))
          .map((pr) => ({
            id: pr.id, name: pr.name, price: pr.price, sku: pr.sku, picture: pr.picture ?? null,
          }));
        return res.json({
          ok: true,
          producer: {
            id: producer.id,
            name: producer.name,
            description: producer.description ?? null,
            pictureId: producer.pictureId ?? null,
          },
          story: story
            ? { systemName: story.systemName, title: story.title, url: `/t/${story.systemName}` }
            : null,
          products,
        });
      } catch (err) { return next(err); }
    });
    r.get('/topics/:systemName', async (req, res, next) => {
      try {
        const topic = await repository('Topic').getOneAsync((t) => t.systemName === req.params.systemName
          && t.published === true);
        if (!topic) return res.status(404).json({ ok: false, message: 'no such page' });
        return res.json({
          ok: true,
          topic: {
            systemName: topic.systemName,
            title: topic.title,
            body: topic.body,
            placeholder: topic.placeholder === true,
          },
        });
      } catch (err) { return next(err); }
    });
    r.get('/products/:id/provenance', async (req, res, next) => {
      try {
        res.json(await provenanceViewAsync({ productId: req.params.id, storeId: req.storeId }));
      } catch (err) { next(err); }
    });
    r.post('/provenance-documents', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveProvenanceDocumentAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-029 product reviews and ratings ---------------------------------------- */
    r.get('/products/:id/reviews', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const approvedOnly = !(req.query.all === 'true'
          && await authorizeAsync('Catalog.ProductReviewsCreateEditDelete', customer));
        res.json({ reviews: await reviewsAsync({ productId: req.params.id, approvedOnly }) });
      } catch (err) { next(err); }
    });
    r.post('/products/:id/reviews', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await writeReviewAsync({
          productId: req.params.id, ...req.body, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/reviews/:id/approve', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await approveReviewAsync({
          reviewId: req.params.id,
          approved: req.body?.approved !== false,
          customer,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/reviews/:id/helpful', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await markReviewHelpfulAsync({
          reviewId: req.params.id, helpful: req.body?.helpful === true, customer,
        });
        res.status(out.ok ? 200 : 400).json(out);
      } catch (err) { next(err); }
    });
    r.post('/reviews/:id/reply', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await replyToReviewAsync({
          reviewId: req.params.id, replyText: req.body?.replyText, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-033 promoted listings with fees ---------------------------------------- */
    r.get('/placements', async (req, res, next) => {
      try {
        res.json({
          placementTypes: await placementTypesAsync({ storeId: req.storeId }),
          placements: await placementsAsync({ storeId: req.storeId }),
        });
      } catch (err) { next(err); }
    });
    r.post('/placement-types', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await savePlacementTypeAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/placements', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await requestPlacementAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/placements/:id/decide', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await decidePlacementAsync({
          placementId: req.params.id, decision: req.body?.decision, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/placements/run-task', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        if (!await authorizeAsync('Misc.Catalogue.Promotions.CreateEditDelete', customer)) {
          return res.status(403).json({
            denied: true, permission: 'Misc.Catalogue.Promotions.CreateEditDelete',
          });
        }
        return res.json(await runPlacementTaskAsync({ storeId: req.storeId }));
      } catch (err) { return next(err); }
    });

    /* -- PRD-CAT-035 listing syndication and product feeds ------------------------------ */
    r.get('/feeds', async (req, res, next) => {
      try {
        res.json({
          targets: await feedTargetsAsync({ storeId: req.storeId }),
          runs: await feedRunsAsync({}),
        });
      } catch (err) { next(err); }
    });
    r.post('/feed-targets', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveFeedTargetAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.post('/feed-targets/:id/run', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        if (!await authorizeAsync('Misc.Catalogue.Feeds.CreateEditDelete', customer)) {
          return res.status(403).json({
            denied: true, permission: 'Misc.Catalogue.Feeds.CreateEditDelete',
          });
        }
        const out = await runFeedAsync({ targetId: req.params.id, storeId: req.storeId });
        return res.status(out.ok ? 200 : 200).json(out);
      } catch (err) { return next(err); }
    });


    /* -- PRD-CAT-015 cross-border trade fields ------------------------------------------ */
    r.get('/products/:id/trade-fields', async (req, res, next) => {
      try {
        res.json({
          ok: true,
          tradeFields: await tradeFieldsAsync({ productId: req.params.id }),
          countries: (await repository('Country').getAllAsync((c) => c.published !== false))
            .map((c) => ({ id: c.id, name: c.name, twoLetterIsoCode: c.twoLetterIsoCode ?? null })),
        });
      } catch (err) { next(err); }
    });
    r.post('/products/:id/trade-fields', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await saveTradeFieldsAsync({
          productId: req.params.id, ...req.body, customer, storeId: req.storeId,
        });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    r.get('/orders/:id/invoice-tokens', async (req, res, next) => {
      try {
        res.json(await invoiceLineTokensAsync({ orderId: req.params.id }));
      } catch (err) { next(err); }
    });

    /* -- PRD-CAT-034 catalogue analytics ------------------------------------------------ */
    r.get('/analytics/listings', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await listingAnalyticsAsync({
          customer,
          from: req.query.from ?? null,
          to: req.query.to ?? null,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 403).json(out);
      } catch (err) { next(err); }
    });
    r.get('/analytics/engagement', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await engagementAnalyticsAsync({
          customer,
          from: req.query.from ?? null,
          to: req.query.to ?? null,
          storeId: req.storeId,
        });
        res.status(out.ok ? 200 : 403).json(out);
      } catch (err) { next(err); }
    });
    r.get('/analytics/counters', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        if (!await authorizeAsync('Misc.Catalogue.Analytics.View', customer)) {
          return res.status(403).json({ denied: true, permission: 'Misc.Catalogue.Analytics.View' });
        }
        return res.json({
          counters: await countersAsync({
            productId: req.query.productId ?? null,
            from: req.query.from ?? null,
            to: req.query.to ?? null,
          }),
        });
      } catch (err) { return next(err); }
    });

    /* -- PRD-CAT-011 the catalogue API -------------------------------------------------- */
    r.get('/api-clients', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        if (!await authorizeAsync('Security.AccessAdminPanel', customer)) {
          return res.status(403).json({ denied: true, permission: 'Security.AccessAdminPanel' });
        }
        return res.json({
          clients: await apiClientsAsync(),
          calls: await apiCallsAsync(),
          scopes: Object.values(API_SCOPES),
          version: API_VERSION,
        });
      } catch (err) { return next(err); }
    });
    r.post('/api-clients', async (req, res, next) => {
      try {
        const customer = await currentCustomerAsync(req.sessionId);
        const out = await registerApiClientAsync({ ...req.body, customer, storeId: req.storeId });
        res.status(out.ok ? 200 : (out.denied ? 403 : 400)).json(out);
      } catch (err) { next(err); }
    });
    // the API itself, as PRD-INT-001 would publish it: /api/catalogue/v1/products
    r.all('/:version/products', async (req, res, next) => {
      try {
        const header = String(req.headers.authorization ?? '');
        const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7) : null;
        const out = await catalogueApiAsync({
          token,
          version: req.params.version,
          resource: req.method === 'GET' ? 'products.read' : 'products.write',
          query: {
            changedSince: req.query.changedSince ?? null,
            categoryId: req.query.categoryId ?? null,
            showUnpublished: req.query.showUnpublished === 'true',
          },
          body: req.method === 'GET' ? null : (req.body ?? {}),
          storeId: req.storeId,
        });
        res.status(out.status ?? (out.ok ? 200 : 400)).json(out);
      } catch (err) { next(err); }
    });

    ctx.addRouter('/api/catalogue', r);
    ctx.declare({
      built: true,
      owns: [
        'PRD-CAT-001', 'PRD-CAT-002', 'PRD-CAT-003', 'PRD-CAT-004', 'PRD-CAT-005', 'PRD-CAT-006',
        'PRD-CAT-007', 'PRD-CAT-008', 'PRD-CAT-009', 'PRD-CAT-010', 'PRD-CAT-012', 'PRD-CAT-013',
        'PRD-CAT-014', 'PRD-CAT-016', 'PRD-CAT-017', 'PRD-CAT-018', 'PRD-CAT-019', 'PRD-CAT-020',
        'PRD-CAT-021', 'PRD-CAT-022', 'PRD-CAT-023', 'PRD-CAT-024', 'PRD-CAT-025', 'PRD-CAT-026',
        'PRD-CAT-027', 'PRD-CAT-028', 'PRD-CAT-029', 'PRD-CAT-030', 'PRD-CAT-031', 'PRD-CAT-032',
        'PRD-CAT-033', 'PRD-CAT-035', 'PRD-CAT-036', 'PRD-CAT-037', 'PRD-CAT-038', 'PRD-CAT-039',
        'PRD-CAT-040', 'PRD-CAT-041', 'PRD-CAT-042', 'PRD-CAT-043',
      ],
      note: 'Batches A to I of PRD-CAT: the category taxonomy with its ACL, store mapping and slugs (BR-CAT-001); the product master record as the one IProductService host with its IC-CAT-04 providers - publish gate, save guards, sellable stock, search contributors and the category-schema required set (OVR-REG, BR-CAT-031); the identifier patterns with their locked sequence (BR-CAT-004); the product and specification attributes with their adjustments and filter values; the category schemas with their maker-checker versions and the listing quality check (BR-CAT-009, BR-CAT-010); the product media (several pictures with the native resize, videos, a 360-degree set, brochures and one 3D model); the localized product content with pre-translation; the catalogue audit log; the listing lifecycle, approval queues, assignment rules and seller moderation, with the ADM-006 route where the shop asks for it (BR-CAT-005 to BR-CAT-008, BR-CAT-030, held by WF-ENG and built as the Proposed option); the version snapshots, compare, restore and autosave buffer (BR-CAT-014, BR-CAT-019); the native customer and company price lists with their strategy, conflicts list, company binding, import and export (PRICE-500, BR-CAT-034); the tier prices; the tax category the PAY-020 provider reads; the units of measure and pack selling in whole base units (held by UOM-01, built as the option the register names); the fixed prices per currency and the order-total adjustment host with its placement participant and document token (OVR-REG, BR-CAT-025, BR-CAT-033); the company assortments through the native access control list with their membership provider; and the call-for-price flag with its request for a quote through IC-ORD-08 (BR-CAT-017). Then: the variants with their own codes, stock and matrix (BR-CAT-006 to BR-CAT-008); the import with its validation, rollback and export (BR-CAT-012, BR-CAT-013); the listing policy, prohibited rules, reports and takedowns, the quality score, the return and warranty terms, the quantity rules, the handling flags and the listing templates (BR-CAT-011, BR-CAT-020, BR-CAT-032); the service listings, the booking service on IC-CAT-07 with its slot locks and holds, the service areas and the outcome and rework (BR-CAT-021, BR-CAT-026, BR-CAT-027); the questions and answers with their moderation (SM-CAT-07); the regulatory fields, certificates with their daily warning and auto-hide, and the compliance status (SM-CAT-03, SM-CAT-09, BR-CAT-018); the producer records, their story pages and the proof-of-origin documents; the native reviews and ratings with their approval, replies and helpfulness; the promoted placements with their fees, slots and native flags (BR-CAT-022, SM-CAT-06); and the feed targets with their runs. PRD-CAT-011, PRD-CAT-015 and PRD-CAT-034 are the last batch of the chapter.',
    });
  },
});
