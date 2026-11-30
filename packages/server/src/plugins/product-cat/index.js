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
import { authorizedForStoreAsync } from '../../core/store-mapping.js';
import { currentCustomerAsync } from '../product-iam/services/identity.js';
import { authorizeAsync } from '../../core/permissions.js';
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
        res.status(saved.denied === true ? 403 : 200).json(saved);
      } catch (err) { next(err); }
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
        return res.json(await viewProductAsync(product, {
          customer, quantity: Number(req.query.quantity ?? 1), storeId,
        }));
      } catch (err) { return next(err); }
    });
    ctx.addRouter('/api/catalogue', r);
    ctx.declare({
      built: true,
      owns: [
        'PRD-CAT-001', 'PRD-CAT-002', 'PRD-CAT-003', 'PRD-CAT-004', 'PRD-CAT-005', 'PRD-CAT-012',
        'PRD-CAT-013', 'PRD-CAT-014', 'PRD-CAT-016', 'PRD-CAT-017', 'PRD-CAT-022', 'PRD-CAT-023',
        'PRD-CAT-032', 'PRD-CAT-039', 'PRD-CAT-040', 'PRD-CAT-041', 'PRD-CAT-042', 'PRD-CAT-043',
      ],
      note: 'Batches A to D of PRD-CAT: the category taxonomy with its ACL, store mapping and slugs (BR-CAT-001); the product master record as the one IProductService host with its IC-CAT-04 providers - publish gate, save guards, sellable stock, search contributors and the category-schema required set (OVR-REG, BR-CAT-031); the identifier patterns with their locked sequence (BR-CAT-004); the product and specification attributes with their adjustments and filter values; the category schemas with their maker-checker versions and the listing quality check (BR-CAT-009, BR-CAT-010); the product media (several pictures with the native resize, videos, a 360-degree set, brochures and one 3D model); the localized product content with pre-translation; the catalogue audit log; the listing lifecycle, approval queues, assignment rules and seller moderation, with the ADM-006 route where the shop asks for it (BR-CAT-005 to BR-CAT-008, BR-CAT-030, held by WF-ENG and built as the Proposed option); the version snapshots, compare, restore and autosave buffer (BR-CAT-014, BR-CAT-019); the native customer and company price lists with their strategy, conflicts list, company binding, import and export (PRICE-500, BR-CAT-034); the tier prices; the tax category the PAY-020 provider reads; the units of measure and pack selling in whole base units (held by UOM-01, built as the option the register names); the fixed prices per currency and the order-total adjustment host with its placement participant and document token (OVR-REG, BR-CAT-025, BR-CAT-033); the company assortments through the native access control list with their membership provider; and the call-for-price flag with its request for a quote through IC-ORD-08 (BR-CAT-017). The rest of the chapter is later batches.',
    });
  },
});
