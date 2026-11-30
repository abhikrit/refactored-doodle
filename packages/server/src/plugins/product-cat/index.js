// Product.CAT - Catalogue and listings
// Spec: docs/prd/modules/PRD-CAT.md (wave 2 Catalogue)
// CAT-002 hosts the IProductService override (L1 section 6.3 core-modification register);
// CAT-039/042 use native price lists (decision PRICE-500).

import { Router } from 'express';
import { definePlugin } from '../../core/plugin-host.js';
import {
  categoriesAsync, categoryTreeAsync, productsAsync, searchProductsAsync, productAsync,
  viewProductAsync, vendorsAsync,
} from './services/catalogue.js';
import {
  registerListingLifecycle, vendorListingStateAsync, setPublishedAsync, submitForReviewAsync,
  canVendorAddProductsAsync, vendorProductLimitAsync, pauseReasonsAsync,
} from './services/listing-lifecycle.js';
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

    const r = Router();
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
    ctx.declare({ built: true, owns: ['PRD-CAT-001', 'PRD-CAT-002', 'PRD-CAT-012', 'PRD-CAT-013', 'PRD-CAT-039'], note: 'category tree, product record, price lists and tier prices are built in Session 0' });
  },
});
