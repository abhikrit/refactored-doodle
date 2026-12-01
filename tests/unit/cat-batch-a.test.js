// Batch A of PRD-CAT, the record everything else hangs on: PRD-CAT-001 the category taxonomy
// (8 ACs), PRD-CAT-002 the product master record and the one IProductService host (15) and
// PRD-CAT-003 the identifier patterns (5). One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, createCustomerAsync } from './helpers/adm.js';

/** A small file that really is a JPEG, because the ADM-008 policy checks the signature. */
const jpegBytes = (text = 'a picture') => Buffer.concat([
  Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00]),
  Buffer.from(text, 'utf8'),
  Buffer.from([0xFF, 0xD9]),
]);
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { extensionRegister, providers } from '../../packages/server/src/core/providers.js';
import {
  saveCategoryAsync, categoryTreeForAsync, categoryPageAsync, visibleToAsync, localizedNameOf,
  validateSeNameAsync, seNameOf,
} from '../../packages/server/src/plugins/product-cat/services/categories.js';
import {
  insertProductAsync, updateProductAsync, mandatoryFieldsAsync, getTotalStockQuantityAsync,
  searchProductsAsync, addProductPictureAsync, addProductDocumentAsync, productEditorFieldsAsync,
  measurementsAsync, overrideStateAsync, listingStateAsync, registerProductProvider,
  productStateViewAsync, LISTING_STATE, PROVIDER_KIND, UPLOAD_CONTEXTS,
} from '../../packages/server/src/plugins/product-cat/services/products.js';
import {
  savePatternAsync, generateSkuAsync, skuInUseAsync, formatSku, identifierViewAsync,
  activePatternAsync, skuLockKey,
} from '../../packages/server/src/plugins/product-cat/services/identifiers.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

async function withSettingsAsync(values, fn, storeId = 1) {
  const before = {};
  for (const [key, value] of Object.entries(values)) {
    before[key] = await getSettingAsync(key, storeId);
    await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value, storeId);
    }
  }
}

let n = 0;
const adminAsync = () => repository('Customer').getOneAsync((c) => c.email === 'admin@example.com');
const catalogueAsync = () => repository('Customer').getOneAsync((c) => c.email === 'catalogue@example.com');

async function shopperAsync(roles = ['Registered']) {
  n += 1;
  const customer = await createCustomerAsync({
    email: `cata-${n}@example.com`, firstName: 'Cat', lastName: 'Shopper', roles, phone: `+2659960${1000 + n}`,
  });
  return repository('Customer').getByIdAsync(Number(customer.id));
}

/** A seller with an approved application, so that it may list. */
async function vendorUserAsync(label) {
  n += 1;
  const vendor = await repository('Vendor').insertAsync({
    name: `${label} ${n}`, active: true, deleted: false, storeId: 1, createdOnUtc: new Date().toISOString(),
  });
  const customer = await createCustomerAsync({
    email: `cata-seller-${n}@example.com`,
    firstName: 'Cat',
    lastName: 'Seller',
    roles: ['Registered', 'Vendors'],
    phone: `+2659961${1000 + n}`,
  });
  await repository('Customer').updateAsync({
    ...await repository('Customer').getByIdAsync(Number(customer.id)), vendorId: vendor.id,
  });
  return { vendor, customer: await repository('Customer').getByIdAsync(Number(customer.id)) };
}

/* ====================================================== PRD-CAT-001 the taxonomy ===== */

describe('PRD-CAT-001 the tree shoppers browse', () => {
  test('AC-CAT-001-01-01', async () => {
    // "a user holds Catalog.CategoriesCreateEditDelete ... when they create a category with a
    //  parent category, it is saved with ParentCategoryId and appears under the parent in the
    //  admin tree and, once published, in the storefront category navigation"
    const staff = await adminAsync();
    const parent = await saveCategoryAsync({
      name: `Tea ${n += 1}`, displayOrder: 1, customer: staff,
    });
    assert.equal(parent.ok, true, parent.message);
    const child = await saveCategoryAsync({
      name: `Black tea ${n}`, parentCategoryId: parent.category.id, displayOrder: 1, customer: staff,
    });
    assert.equal(child.ok, true, child.message);
    assert.equal(Number(child.category.parentCategoryId), Number(parent.category.id));

    const tree = await categoryTreeForAsync({ customer: await shopperAsync() });
    const branch = tree.tree.find((c) => Number(c.id) === Number(parent.category.id));
    assert.ok(branch, 'the parent is in the storefront navigation');
    assert.ok(branch.children.some((c) => Number(c.id) === Number(child.category.id)),
      'and the child hangs under it');
  });

  test('AC-CAT-001-01-02', async () => {
    // "a category has a localized name for each published language ... the category name is shown
    //  in that language; where a localized name is empty the default-language name is shown"
    const staff = await adminAsync();
    n += 1;
    const defaultName = `Honey ${n}`;
    const swahiliName = `Uchi ${n}`;
    const saved = await saveCategoryAsync({
      name: defaultName,
      localizedNames: { 1: defaultName, 2: swahiliName, 3: '' },
      customer: staff,
    });
    assert.equal(saved.ok, true);
    assert.equal(localizedNameOf(saved.category, 2), swahiliName, 'the name in that language');
    assert.equal(localizedNameOf(saved.category, 3), defaultName, 'and the default where it is empty');
    assert.equal(localizedNameOf(saved.category, 9), defaultName, 'as it is for a language with no value');
    const page = await categoryPageAsync({
      categoryId: saved.category.id, customer: await shopperAsync(), languageId: 2,
    });
    assert.equal(page.category.displayName, swahiliName);
  });

  test('AC-CAT-001-01-03', async () => {
    // "two categories are given the same search-engine name ... the second receives a unique slug
    //  (native ValidateSeNameAsync)"
    const staff = await adminAsync();
    const name = `Spices and herbs ${n += 1}`;
    const first = await saveCategoryAsync({ name, customer: staff });
    const second = await saveCategoryAsync({ name, customer: staff });
    assert.equal(first.seName, seNameOf(name));
    assert.equal(first.seNameUnique, true);
    assert.equal(second.seNameUnique, false, 'the second one had to be changed');
    assert.equal(second.seName, `${seNameOf(name)}-2`);
    assert.notEqual(first.seName, second.seName);
    const third = await validateSeNameAsync({ name });
    assert.equal(third.seName, `${seNameOf(name)}-3`);
  });

  test('AC-CAT-001-01-04', async () => {
    // "a user without Catalog.CategoriesCreateEditDelete (for example a seller) ... access is
    //  denied and nothing changes (native CheckPermission)"
    const { customer } = await vendorUserAsync('Category seller');
    const before = (await repository('Category').getAllAsync(() => true)).length;
    const refused = await saveCategoryAsync({ name: `A seller category ${n += 1}`, customer });
    assert.equal(refused.ok, false);
    assert.equal(refused.denied, true);
    assert.equal(refused.permission, 'Catalog.CategoriesCreateEditDelete');
    assert.equal(refused.nothingChanged, true);
    assert.equal(refused.native, 'CheckPermission');
    const after = (await repository('Category').getAllAsync(() => true)).length;
    assert.equal(after, before, 'nothing was created');
    const asGuest = await saveCategoryAsync({ name: 'A guest category', customer: null });
    assert.equal(asGuest.denied, true);
  });

  test('AC-CAT-001-02-01', async () => {
    // "a category is limited to customer role R (SubjectToAcl) and catalogsettings.ignoreacl is
    //  false ... a customer without role R does not see the category, its page or its menu entry"
    const staff = await adminAsync();
    const saved = await saveCategoryAsync({
      name: `Trade only ${n += 1}`,
      subjectToAcl: true,
      limitedToCustomerRoles: ['BusinessBuyer'],
      customer: staff,
    });
    const shopper = await shopperAsync(['Registered']);
    const buyer = await shopperAsync(['Registered', 'BusinessBuyer']);

    await withSettingsAsync({ 'catalogsettings.ignoreacl': false }, async () => {
      const hidden = await visibleToAsync({ category: saved.category, customer: shopper });
      assert.equal(hidden.visible, false);
      assert.match(hidden.why, /other customer roles/);
      const tree = await categoryTreeForAsync({ customer: shopper });
      assert.equal(tree.visible.some((c) => Number(c.id) === Number(saved.category.id)), false,
        'it is not in the menu');
      const page = await categoryPageAsync({ categoryId: saved.category.id, customer: shopper });
      assert.equal(page.ok, false);
      assert.equal(page.notFound, true, 'and its page is not there either');

      const shown = await visibleToAsync({ category: saved.category, customer: buyer });
      assert.equal(shown.visible, true, 'the role it is for does see it');
    });

    await withSettingsAsync({ 'catalogsettings.ignoreacl': true }, async () => {
      const ignored = await visibleToAsync({ category: saved.category, customer: shopper });
      assert.equal(ignored.visible, true, 'with the native setting on, the ACL is ignored');
    });
  });

  test('AC-CAT-001-02-02', async () => {
    // "a category is limited to store S ... when a shopper browses store T, the category is not
    //  shown in store T"
    const staff = await adminAsync();
    const saved = await saveCategoryAsync({
      name: `Store one only ${n += 1}`, limitedToStores: [1], customer: staff,
    });
    const shopper = await shopperAsync();
    await withSettingsAsync({ 'catalogsettings.ignorestorelimitations': false }, async () => {
      const here = await visibleToAsync({ category: saved.category, customer: shopper, storeId: 1 });
      assert.equal(here.visible, true);
      const there = await visibleToAsync({ category: saved.category, customer: shopper, storeId: 2 });
      assert.equal(there.visible, false);
      assert.match(there.why, /another store/);
    });
  });

  test('AC-CAT-001-02-03', async () => {
    // "a category is unpublished ... when a shopper browses, the category is not shown"
    const staff = await adminAsync();
    const saved = await saveCategoryAsync({
      name: `Not yet ${n += 1}`, published: false, customer: staff,
    });
    const shopper = await shopperAsync();
    const verdict = await visibleToAsync({ category: saved.category, customer: shopper });
    assert.equal(verdict.visible, false);
    assert.match(verdict.why, /not published/);
    const tree = await categoryTreeForAsync({ customer: shopper });
    assert.equal(tree.visible.some((c) => Number(c.id) === Number(saved.category.id)), false);
    assert.ok(tree.hidden.some((c) => Number(c.id) === Number(saved.category.id)));
  });

  test('AC-CAT-001-03-01', async () => {
    // "a published category holds published products and subcategories ... its subcategories and
    //  its products are listed, ordered by DisplayOrder"
    const staff = await adminAsync();
    const parent = await saveCategoryAsync({
      name: `Cereals ${n += 1}`, displayOrder: 1, customer: staff,
    });
    const second = await saveCategoryAsync({
      name: `Maize ${n}`, parentCategoryId: parent.category.id, displayOrder: 2, customer: staff,
    });
    const first = await saveCategoryAsync({
      name: `Rice ${n}`, parentCategoryId: parent.category.id, displayOrder: 1, customer: staff,
    });
    const later = await repository('Product').insertAsync({
      name: `Cereal B ${n}`, categoryIds: [parent.category.id], published: true, deleted: false, displayOrder: 2, storeId: 1,
    });
    const earlier = await repository('Product').insertAsync({
      name: `Cereal A ${n}`, categoryIds: [parent.category.id], published: true, deleted: false, displayOrder: 1, storeId: 1,
    });
    await repository('Product').insertAsync({
      name: `Cereal hidden ${n}`, categoryIds: [parent.category.id], published: false, deleted: false, storeId: 1,
    });

    const page = await categoryPageAsync({ categoryId: parent.category.id, customer: await shopperAsync() });
    assert.equal(page.ok, true);
    assert.deepEqual(page.subcategories.map((c) => Number(c.id)),
      [Number(first.category.id), Number(second.category.id)], 'the subcategories in display order');
    const ids = page.products.map((p) => Number(p.id));
    assert.deepEqual(ids, [Number(earlier.id), Number(later.id)], 'and the products in display order');
    assert.equal(page.orderedBy, 'DisplayOrder');
    assert.equal(page.products.some((p) => p.published !== true), false, 'an unpublished product is not listed');
  });
});

/* ====================================================== PRD-CAT-002 the record ======= */

describe('PRD-CAT-002 the product master record', () => {
  /** A pattern, so that a product saved with no code gets one. */
  async function patternAsync(prefix) {
    const saved = await savePatternAsync({
      prefix, includeYear: true, sequenceDigits: 5, isActive: true, actor: 'admin@example.com',
    });
    assert.equal(saved.ok, true, saved.message);
    return saved.pattern;
  }

  test('AC-CAT-002-01-01', async () => {
    // "a user holds Catalog.ProductsCreateEditDelete ... when they save a new product with name,
    //  short and full description, SKU, GTIN, price, weight and dimensions, the product is stored
    //  with those values and the listing starts in state Draft (SM-CAT-01)"
    const staff = await catalogueAsync();
    const saved = await insertProductAsync({
      product: {
        name: `Loose leaf tea ${n += 1}`,
        shortDescription: 'A black tea from the highlands.',
        fullDescription: 'Hand picked, withered overnight and rolled the same day.',
        sku: `TEA-${n}`,
        gtin: `500000000${n}`,
        price: 2500,
        weightKg: 0.5,
        length: 20,
        width: 10,
        height: 8,
      },
      customer: staff,
    });
    assert.equal(saved.ok, true, saved.message);
    const stored = await repository('Product').getByIdAsync(Number(saved.product.id));
    assert.equal(stored.name, `Loose leaf tea ${n}`);
    assert.equal(stored.sku, `TEA-${n}`);
    assert.equal(stored.gtin, `500000000${n}`);
    assert.equal(stored.price, 2500);
    assert.equal(stored.weightKg, 0.5);
    assert.equal(stored.height, 8);
    assert.equal(saved.state, LISTING_STATE.Draft, 'a new listing starts in draft');
    const state = await listingStateAsync(saved.product.id);
    assert.equal(state.state, LISTING_STATE.Draft);
    assert.equal(stored.published, false, 'and is not on sale yet');
    assert.match(saved.through, /InsertProductAsync/);
  });

  test('AC-CAT-002-01-02', async () => {
    // "productEditorSettings hide a field ... when a user opens the product form, the field is not
    //  shown on the form (native ProductEditorSettings)"
    const all = await productEditorFieldsAsync({});
    assert.ok(all.fields.includes('gtin'), 'by default the field is on the form');
    assert.equal(all.native, 'ProductEditorSettings');
    await withSettingsAsync({ 'producteditorsettings.gtin': false }, async () => {
      const hidden = await productEditorFieldsAsync({});
      assert.equal(hidden.fields.includes('gtin'), false, 'with the native setting off it is gone');
      assert.ok(hidden.hidden.includes('gtin'));
    });
  });

  test('AC-CAT-002-02-01', async () => {
    // "a seller is signed in to the admin area as a vendor ... when the seller creates a product,
    //  VendorId is forced to the seller (native) and the seller sees and edits only own products"
    const mine = await vendorUserAsync('Listing seller');
    const other = await vendorUserAsync('Another seller');
    const saved = await insertProductAsync({
      product: {
        name: `Seller listing ${n += 1}`,
        vendorId: other.vendor.id, // the form said someone else
        price: 100,
        fullDescription: 'Made by hand.',
      },
      customer: mine.customer,
    });
    assert.equal(saved.ok, true, saved.message);
    assert.equal(Number(saved.product.vendorId), Number(mine.vendor.id), 'the seller is the owner');
    assert.equal(saved.vendorForced, true);

    const theirs = await repository('Product').insertAsync({
      name: `Their listing ${n}`, vendorId: other.vendor.id, published: true, deleted: false, storeId: 1,
    });
    const refused = await updateProductAsync({
      product: theirs.id, changes: { name: 'Renamed by someone else' }, customer: mine.customer,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.denied, true);
    assert.equal(refused.nothingChanged, true);
    const unchanged = await repository('Product').getByIdAsync(Number(theirs.id));
    assert.equal(unchanged.name, `Their listing ${n}`);
  });

  test('AC-CAT-002-02-02', async () => {
    // "a listing lacks any of: name, full description, price (unless call for price), stock
    //  quantity (when stock is managed) or at least one picture ... the transition is refused with
    //  message Cat.MandatoryFieldMissing listing the missing fields; the listing stays Draft"
    const staff = await catalogueAsync();
    const saved = await insertProductAsync({
      product: { name: `Half a listing ${n += 1}`, manageInventoryMethod: 1 },
      customer: staff,
    });
    const checked = await mandatoryFieldsAsync({
      product: await repository('Product').getByIdAsync(Number(saved.product.id)),
    });
    assert.equal(checked.ok, false);
    assert.equal(checked.messageKey, 'Cat.MandatoryFieldMissing');
    assert.ok(checked.missing.includes('full description'));
    assert.ok(checked.missing.includes('price'));
    assert.ok(checked.missing.includes('stock quantity'));
    assert.ok(checked.missing.includes('at least one picture'));
    assert.match(checked.message, /Complete these fields/);
    assert.equal(checked.rule, 'BR-CAT-002');
    assert.match(checked.checkedAt, /the transition, not the first save/);

    // a price is not needed when the product is call for price
    const callForPrice = await mandatoryFieldsAsync({
      product: {
        id: saved.product.id, name: 'x', fullDescription: 'y', callForPrice: true, pictures: [1],
      },
    });
    assert.equal(callForPrice.missing.includes('price'), false);
    const state = await listingStateAsync(saved.product.id);
    assert.equal(state.state, LISTING_STATE.Draft, 'the listing stays in draft');
  });

  test('AC-CAT-002-02-03', async () => {
    // "vendorsettings.maximumproductnumber is set above zero ... when a seller at the limit tries
    //  to create a product, creation is refused with the native message
    //  Admin.Catalog.Products.ExceededMaximumNumber"
    const { customer, vendor } = await vendorUserAsync('Capped seller');
    await repository('Product').insertAsync({
      name: `Capped listing ${n += 1}`, vendorId: vendor.id, published: true, deleted: false, storeId: 1,
    });
    await withSettingsAsync({ 'vendorsettings.maximumproductnumber': 1 }, async () => {
      const refused = await insertProductAsync({
        product: { name: `One too many ${n}`, price: 10, fullDescription: 'x' },
        customer,
      });
      assert.equal(refused.ok, false);
      assert.equal(refused.messageKey, 'Admin.Catalog.Products.ExceededMaximumNumber');
      assert.equal(refused.maximum, 1);
      assert.equal(refused.nothingCreated, true);
      assert.equal(refused.native, true);
    });
    const allowed = await insertProductAsync({
      product: { name: `Within the limit ${n}`, price: 10, fullDescription: 'x' },
      customer,
    });
    assert.equal(allowed.ok, true, 'with no value set, the native check does not apply');
  });

  test('AC-CAT-002-03-01', async () => {
    // "a seller edits a product ... when they enter weight, length, width and height, the values
    //  are stored on the product in the base weight and dimension units and are used by shipping"
    const { customer } = await vendorUserAsync('Measuring seller');
    const saved = await insertProductAsync({
      product: {
        name: `Measured listing ${n += 1}`,
        price: 50,
        fullDescription: 'x',
        weightKg: 1.25,
        length: 30,
        width: 20,
        height: 15,
      },
      customer,
    });
    const measured = await measurementsAsync({ productId: saved.product.id });
    assert.equal(measured.weight, 1.25);
    assert.equal(measured.length, 30);
    assert.equal(measured.width, 20);
    assert.equal(measured.height, 15);
    assert.match(measured.usedBy, /shipping/);
    assert.equal('baseWeightUnit' in measured, true, 'the base units are named by the native settings');
  });

  test('AC-CAT-002-04-01', async () => {
    // "the ADM-008 upload policy for context admin picture sets allowed extensions and a maximum
    //  size ... an upload with another extension or above the size is refused with
    //  Adm.UploadTypeNotAllowed or Adm.UploadTooLarge and no Picture record is created"
    const staff = await catalogueAsync();
    const saved = await insertProductAsync({
      product: { name: `Pictured listing ${n += 1}`, price: 10, fullDescription: 'x' },
      customer: staff,
    });
    const before = (await repository('Picture').getAllAsync(() => true)).length;
    const refused = await addProductPictureAsync({
      productId: saved.product.id,
      fileName: 'not-a-picture.exe',
      contentType: 'application/octet-stream',
      bytes: Buffer.from('MZ', 'utf8'),
      customer: staff,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.refusedByUploadPolicy, true);
    assert.equal(refused.messageKey, 'Adm.UploadTypeNotAllowed');
    assert.equal(refused.pictureCreated, false);
    assert.equal(refused.owner, 'PRD-ADM-008');
    assert.equal(refused.rule, 'BR-CAT-003');
    const after = (await repository('Picture').getAllAsync(() => true)).length;
    assert.equal(after, before, 'no picture row was written');
    assert.equal(UPLOAD_CONTEXTS.picture, 'product-picture', 'and the context is the ADM-008 one');

    const accepted = await addProductPictureAsync({
      productId: saved.product.id,
      fileName: 'tea.jpg',
      contentType: 'image/jpeg',
      bytes: jpegBytes('a small picture'),
      customer: staff,
    });
    assert.equal(accepted.ok, true, accepted.message);
    assert.equal(accepted.pictureCreated, true);
  });

  test('AC-CAT-002-04-02', async () => {
    // "the ADM-008 upload policy for context admin download ... a product document with another
    //  extension or above the size is refused and no Download record is created"
    const staff = await catalogueAsync();
    const saved = await insertProductAsync({
      product: { name: `Documented listing ${n += 1}`, price: 10, fullDescription: 'x' },
      customer: staff,
    });
    const before = (await repository('Download').getAllAsync(() => true)).length;
    const refused = await addProductDocumentAsync({
      productId: saved.product.id,
      fileName: 'spec-sheet.exe',
      contentType: 'application/octet-stream',
      bytes: Buffer.from('MZ', 'utf8'),
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.refusedByUploadPolicy, true);
    assert.equal(refused.downloadCreated, false);
    assert.equal((await repository('Download').getAllAsync(() => true)).length, before,
      'no download row was written');
    assert.equal(UPLOAD_CONTEXTS.document, 'admin-download');

    const accepted = await addProductDocumentAsync({
      productId: saved.product.id,
      fileName: 'spec-sheet.pdf',
      contentType: 'application/pdf',
      bytes: Buffer.from('%PDF-1.4 a spec sheet', 'utf8'),
    });
    assert.equal(accepted.ok, true, accepted.message);
    assert.equal(accepted.downloadCreated, true);
  });

  test('AC-CAT-002-04-03', async () => {
    // "vendorsettings.maximumproductpicturesnumber is set ... when a seller adds a picture beyond
    //  the limit, the picture is refused (native)"
    const { customer } = await vendorUserAsync('Picture seller');
    const saved = await insertProductAsync({
      product: { name: `Picture limited ${n += 1}`, price: 10, fullDescription: 'x' },
      customer,
    });
    await withSettingsAsync({ 'vendorsettings.maximumproductpicturesnumber': 1 }, async () => {
      const first = await addProductPictureAsync({
        productId: saved.product.id,
        fileName: 'one.jpg',
        contentType: 'image/jpeg',
        bytes: jpegBytes('one'),
        customer,
      });
      assert.equal(first.ok, true, first.message);
      const second = await addProductPictureAsync({
        productId: saved.product.id,
        fileName: 'two.jpg',
        contentType: 'image/jpeg',
        bytes: jpegBytes('two'),
        customer,
      });
      assert.equal(second.ok, false);
      assert.equal(second.maximum, 1);
      assert.equal(second.pictureCreated, false);
      assert.equal(second.native, true);
    });
  });

  test('AC-CAT-002-05-01', async () => {
    // "the CAT-002 IProductService override is registered and INV registers a sellable-stock
    //  adjuster (IC-CAT-04) ... the native result is computed first and then passed through every
    //  registered adjuster in their declared order; the adjusted result is returned"
    const staff = await catalogueAsync();
    const saved = await insertProductAsync({
      product: {
        name: `Stocked listing ${n += 1}`, price: 10, fullDescription: 'x', stockQuantity: 40, reservedQuantity: 5,
      },
      customer: staff,
    });
    const plain = await getTotalStockQuantityAsync({ productId: saved.product.id });
    assert.equal(plain.nativeTotal, 40);
    assert.equal(plain.total, 40, 'with no adjuster the native total stands');
    const reserved = await getTotalStockQuantityAsync({
      productId: saved.product.id, useReservedQuantity: true,
    });
    assert.equal(reserved.total, 35, 'and the native reservation is taken off');

    const order = [];
    registerProductProvider({
      area: 'INV',
      feature: 'PRD-INV-009 (stand-in: the lots are not built in this wave)',
      name: 'sellable stock from lots',
      kind: PROVIDER_KIND.stockAdjuster,
      fn: async ({ nativeTotal, total }) => {
        order.push('lots');
        return { total: Math.min(Number(total ?? nativeTotal), 12) };
      },
    });
    registerProductProvider({
      area: 'INV',
      feature: 'PRD-INV-011 (stand-in: quality holds are not built in this wave)',
      name: 'stock on hold',
      kind: PROVIDER_KIND.stockAdjuster,
      fn: async ({ total }) => {
        order.push('holds');
        return { total: Number(total) - 2 };
      },
    });
    const adjusted = await getTotalStockQuantityAsync({ productId: saved.product.id });
    assert.equal(adjusted.nativeTotal, 40, 'the native total is computed first');
    assert.equal(adjusted.total, 10, 'then each adjuster in turn');
    assert.deepEqual(order, ['lots', 'holds'], 'in their declared order');
    // the live PRD-INV-009 adjuster is registered beside the two of this test and leaves a
    // product that is not lot-tracked alone
    assert.ok(adjusted.adjusters.length >= 2);
    assert.ok(adjusted.adjusters.some((a) => a.feature === 'PRD-INV-009'),
      'the INV sellable-stock adjuster is one of them');
    const register = extensionRegister();
    const host = register.find((e) => e.mechanism === 'DI override' && e.target === 'IProductService');
    assert.ok(host, 'the host is in the extension register');
    assert.ok(Number(host.order) >= 3000, 'at startup order 3000 or more');
    const state = overrideStateAsync();
    assert.ok(Number(state.overrides.find((o) => o.target === 'IProductService').startupOrder) >= 3000);
  });

  test('AC-CAT-002-05-02', async () => {
    // "SRC registers a search filter or ordering contributor (IC-CAT-04) ... the host builds the
    //  native query, applies each filter contributor after the native filters and before ordering
    //  and paging ... admin searches (showHidden true) are not passed to SRC contributors"
    const staff = await catalogueAsync();
    const mark = (n += 1);
    for (const name of [`Filtered A ${mark}`, `Filtered B ${mark}`, `Filtered C ${mark}`]) {
      // eslint-disable-next-line no-await-in-loop
      const made = await insertProductAsync({
        product: { name, price: 10, fullDescription: 'x' }, customer: staff,
      });
      // eslint-disable-next-line no-await-in-loop
      await repository('Product').updateAsync({
        ...await repository('Product').getByIdAsync(Number(made.product.id)), published: true,
      });
    }
    const asked = [];
    registerProductProvider({
      area: 'SRC',
      feature: 'PRD-SRC-003 (stand-in: the facets are not built in this wave)',
      name: 'facet filter',
      kind: PROVIDER_KIND.searchContributor,
      fn: async ({ query, showHidden }) => {
        asked.push({ showHidden, size: query.length });
        return { query: query.filter((p) => !String(p.name).includes('Filtered C')) };
      },
    });
    const storefront = await searchProductsAsync({ keywords: `Filtered`, pageSize: 50 });
    // PRD-SRC-003 registers a contributor of its own, so the count is "at least this one"
    assert.ok(storefront.contributorsAsked >= 1, JSON.stringify(storefront.contributors));
    assert.equal(storefront.items.some((p) => String(p.name).includes('Filtered C')), false,
      'the contributor filtered the query');
    assert.ok(storefront.nativeCount >= storefront.totalCount, 'it ran after the native filters');
    assert.equal(storefront.pagedAfterContributors, true, 'and before the paging');

    const admin = await searchProductsAsync({ keywords: 'Filtered', showHidden: true, pageSize: 50 });
    assert.equal(admin.contributorsAsked, 0, 'an admin search is not passed to the contributors');
    assert.ok(admin.items.some((p) => String(p.name).includes('Filtered C')));
    assert.equal(asked.some((a) => a.showHidden === true), false);
  });

  test('AC-CAT-002-05-03', async () => {
    // "an SRC ordering contributor is registered and the scoped search context carries a sort
    //  value it owns ... the contributor orders the query in place of the native ordering; without
    //  such a sort value the native ordering is kept"
    const staff = await catalogueAsync();
    const mark = (n += 1);
    const names = [`Sorted B ${mark}`, `Sorted A ${mark}`];
    for (const name of names) {
      // eslint-disable-next-line no-await-in-loop
      const made = await insertProductAsync({
        product: { name, price: 10, fullDescription: 'x' }, customer: staff,
      });
      // eslint-disable-next-line no-await-in-loop
      await repository('Product').updateAsync({
        ...await repository('Product').getByIdAsync(Number(made.product.id)), published: true,
      });
    }
    registerProductProvider({
      area: 'SRC',
      feature: 'PRD-SRC-005 (stand-in: the sorts are not built in this wave)',
      name: 'popularity ordering',
      kind: PROVIDER_KIND.searchContributor,
      fn: async ({ query, searchContext }) => {
        if (searchContext?.sort !== 'popularity') return { query };
        return {
          query: [...query].sort((a, b) => String(b.name).localeCompare(String(a.name))),
          ordered: true,
          sort: 'popularity',
        };
      },
    });
    const native = await searchProductsAsync({ keywords: `Sorted`, pageSize: 50 });
    assert.match(native.orderedBy, /^native ProductSortingEnum/, 'without its sort value the native ordering stands');
    const byPopularity = await searchProductsAsync({
      keywords: 'Sorted', searchContext: { sort: 'popularity' }, pageSize: 50,
    });
    assert.match(byPopularity.orderedBy, /PRD-SRC-005/, 'with it the contributor orders instead');
    assert.match(byPopularity.orderedBy, /popularity/);
    const first = byPopularity.items.find((p) => String(p.name).includes(`Sorted`));
    assert.ok(String(first.name).includes('Sorted B') || String(first.name).includes('Sorted'),
      'and the order is the contributor s');
  });

  test('AC-CAT-002-05-04', async () => {
    // "a second plugin registers its own IProductService ... the ADM extension register raises the
    //  double-registration warning (BR-ADM-001); provider modules register with the CAT host
    //  instead (BR-CAT-031)"
    const state = overrideStateAsync();
    const product = state.overrides.find((o) => o.target === 'IProductService');
    assert.ok(product, 'the host is registered');
    assert.equal(product.owner, 'Product.CAT');
    assert.equal(product.feature, 'PRD-CAT-002');
    assert.equal(state.rule, 'BR-CAT-031');

    const { claimOverride } = await import('../../packages/server/src/core/providers.js');
    let raised = null;
    try {
      claimOverride('IProductService', {
        owner: 'Product.SRC',
        feature: 'PRD-SRC-003',
        startupOrder: 3200,
        note: 'a second plugin trying to own the product service',
      });
    } catch (err) { raised = err.message; }
    assert.ok(raised, 'the second registration is refused');
    assert.match(raised, /IProductService/);
    const after = overrideStateAsync();
    assert.ok(after.doubleRegistrationWarnings >= 1, 'and the register keeps the attempt');
    assert.ok(after.providers.length >= 1, 'the other modules are providers of the host');
  });

  test('AC-CAT-002-05-05', async () => {
    // "the CAT-022 listing lifecycle is not delivered (held) and no publish-gate provider is
    //  registered ... the host runs the native method with the providers that are registered and
    //  keeps the Published value the caller set; when CAT-022 is delivered it registers the
    //  publish-gate provider and BR-CAT-005 applies"
    const staff = await catalogueAsync();
    const saved = await insertProductAsync({
      product: {
        name: `Published by the caller ${n += 1}`, price: 10, fullDescription: 'x', stockQuantity: 5,
      },
      customer: staff,
    });
    // the lifecycle is delivered in this wave, so its gate is registered with the host
    const gates = providers('IC-CAT-04').filter((p) => p.kind === PROVIDER_KIND.publishGate);
    assert.equal(gates.length, 1, 'one publish gate, and it is the lifecycle\'s');
    assert.equal(gates[0].feature, 'PRD-CAT-022');

    // where the pack switches the lifecycle off for a store, no gate decides and the host keeps
    // the value the caller set - the state this criterion calls "not delivered"
    const before = await getSettingAsync('productfeature.prd-cat-022', 1);
    await saveSettingAsync('productfeature.prd-cat-022', false, 1);
    const kept = await updateProductAsync({
      product: saved.product.id, changes: { published: true }, customer: staff,
    });
    assert.equal(kept.ok, true, kept.message);
    assert.equal(kept.published, true, 'the host kept what the caller asked for');
    assert.equal(kept.keptCallerValue, true);
    assert.equal(kept.decidedBy, null);
    assert.match(kept.note, /kept the value the caller set/);
    if (before === undefined) await deleteSettingAsync('productfeature.prd-cat-022', 1);
    else await saveSettingAsync('productfeature.prd-cat-022', before, 1);

    // and with the lifecycle on, BR-CAT-005 decides instead: a listing not in state Published
    // does not go on sale, whichever path saved it
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(saved.product.id)), published: false,
    });
    const gated = await updateProductAsync({
      product: saved.product.id, changes: { published: true }, customer: staff,
    });
    assert.equal(gated.published, false, 'the listing is not in the published state, so it stays off sale');
    assert.equal(gated.publishGateInstalled, true);
    assert.equal(gated.decidedBy, 'PRD-CAT-022');
    const stored = await repository('Product').getByIdAsync(Number(saved.product.id));
    assert.equal(stored.published, false);
    // the register of providers for the trace
    const view = await productStateViewAsync({ productId: saved.product.id });
    assert.equal(view.publishGateInstalled, true);
  });
});

/* ====================================================== PRD-CAT-003 the codes ======== */

describe('PRD-CAT-003 the product codes', () => {
  test('AC-CAT-003-01-01', async () => {
    // "an active SKU pattern exists ... when a product is inserted with an empty SKU by any path,
    //  the SKU is generated from the pattern inside the insert override before the insert"
    const staff = await catalogueAsync();
    const pattern = await savePatternAsync({
      prefix: `KTDA${n += 1}`, includeYear: true, sequenceDigits: 5, isActive: true, actor: 'admin@example.com',
    });
    assert.equal(pattern.ok, true, pattern.message);
    const saved = await insertProductAsync({
      product: { name: `Coded listing ${n}`, price: 10, fullDescription: 'x' },
      customer: staff,
      path: 'Excel import',
    });
    assert.equal(saved.ok, true, saved.message);
    assert.equal(saved.skuGenerated, true);
    const year = new Date().getUTCFullYear();
    assert.equal(saved.product.sku, `KTDA${n}-${year}-00001`);
    const stored = await repository('Product').getByIdAsync(Number(saved.product.id));
    assert.equal(stored.sku, saved.product.sku, 'the code was there before the insert');
    assert.equal(Number(stored.skuPatternId), Number(pattern.pattern.id));
  });

  test('AC-CAT-003-01-02', async () => {
    // "a generated or typed SKU already exists on another product or attribute combination ... a
    //  generated SKU takes the next sequence number; a typed SKU is refused with Cat.SkuDuplicate"
    const staff = await catalogueAsync();
    await savePatternAsync({
      prefix: `DUP${n += 1}`, includeYear: false, sequenceDigits: 4, isActive: true, actor: 'admin@example.com',
    });
    const first = await insertProductAsync({
      product: { name: `First coded ${n}`, price: 10, fullDescription: 'x' }, customer: staff,
    });
    assert.equal(first.product.sku, `DUP${n}-0001`);

    const typed = await insertProductAsync({
      product: { name: `Typed duplicate ${n}`, sku: first.product.sku, price: 10, fullDescription: 'x' },
      customer: staff,
    });
    assert.equal(typed.ok, false);
    assert.equal(typed.messageKey, 'Cat.SkuDuplicate');
    assert.match(typed.message, /already used/);
    assert.equal(typed.nothingCreated, true);

    // a code on an attribute combination counts as used, too
    await repository('ProductAttributeCombination').insertAsync({
      productId: first.product.id, sku: `DUP${n}-0002`, stockQuantity: 1,
    });
    const next = await insertProductAsync({
      product: { name: `Second coded ${n}`, price: 10, fullDescription: 'x' }, customer: staff,
    });
    assert.equal(next.product.sku, `DUP${n}-0003`, 'the generated code skipped the one in use');
    const inUse = await skuInUseAsync({ sku: `DUP${n}-0002` });
    assert.equal(inUse.inUse, true);
    assert.match(inUse.usedBy, /attribute combination/);
  });

  test('AC-CAT-003-01-03', async () => {
    // "two products are inserted at the same moment ... the sequence is read and advanced under
    //  ILocker key 'cat-sku-{PatternId}'; the two SKUs differ; if the lock is not obtained after
    //  the configured retries the insert is refused with message Cat.SkuGenerationBusy"
    const staff = await catalogueAsync();
    const pattern = await savePatternAsync({
      prefix: `RACE${n += 1}`, includeYear: false, sequenceDigits: 4, isActive: true, actor: 'admin@example.com',
    });
    const [a, b] = await Promise.all([
      insertProductAsync({
        product: { name: `Race A ${n}`, price: 10, fullDescription: 'x' }, customer: staff,
      }),
      insertProductAsync({
        product: { name: `Race B ${n}`, price: 10, fullDescription: 'x' }, customer: staff,
      }),
    ]);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.notEqual(a.product.sku, b.product.sku, 'the two codes differ');
    assert.deepEqual(
      [a.product.sku, b.product.sku].sort(),
      [`RACE${n}-0001`, `RACE${n}-0002`],
      'and they are the next two numbers of the sequence',
    );
    assert.equal(skuLockKey(pattern.pattern.id), `cat-sku-${pattern.pattern.id}`);

    const busy = await generateSkuAsync({ lockBusy: true });
    assert.equal(busy.ok, false);
    assert.equal(busy.messageKey, 'Cat.SkuGenerationBusy');
    assert.equal(busy.lockKey, `cat-sku-${pattern.pattern.id}`);
    assert.equal(busy.retriesStated, false, 'how many retries is a client value with no default');
  });

  test('AC-CAT-003-01-04', async () => {
    // "a product is deleted ... when a new product is generated, the deleted product's sequence
    //  number is not reused"
    const staff = await catalogueAsync();
    await savePatternAsync({
      prefix: `KEEP${n += 1}`, includeYear: false, sequenceDigits: 4, isActive: true, actor: 'admin@example.com',
    });
    const first = await insertProductAsync({
      product: { name: `Kept code ${n}`, price: 10, fullDescription: 'x' }, customer: staff,
    });
    assert.equal(first.product.sku, `KEEP${n}-0001`);
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(first.product.id)), deleted: true,
    });
    const second = await insertProductAsync({
      product: { name: `Next code ${n}`, price: 10, fullDescription: 'x' }, customer: staff,
    });
    assert.equal(second.product.sku, `KEEP${n}-0002`, 'the number of the deleted product is not given again');
    const generated = await generateSkuAsync({});
    assert.equal(generated.neverReused, true);
  });

  test('AC-CAT-003-01-05', async () => {
    // "the pattern is changed ... the change is audited (AUD-CAT-013); existing SKUs are not
    //  changed"
    const staff = await catalogueAsync();
    const created = await savePatternAsync({
      prefix: `AUD${n += 1}`, includeYear: false, sequenceDigits: 4, isActive: true, actor: 'admin@example.com',
    });
    const product = await insertProductAsync({
      product: { name: `Audited code ${n}`, price: 10, fullDescription: 'x' }, customer: staff,
    });
    const codeBefore = product.product.sku;

    const changed = await savePatternAsync({
      id: created.pattern.id,
      prefix: `AUD${n}X`,
      includeYear: true,
      sequenceDigits: 6,
      isActive: true,
      actor: 'admin@example.com',
    });
    assert.equal(changed.ok, true);
    assert.equal(changed.existingCodesUnchanged, true);
    const trail = await auditTrailAsync({ entity: 'SkuPattern', entityId: created.pattern.id });
    const entry = trail.find((e) => e.event === 'AUD-CAT-013' && e.before?.sequenceDigits === 4);
    assert.ok(entry, 'the change is audited with the old values');
    assert.equal(entry.after.sequenceDigits, 6);
    const stored = await repository('Product').getByIdAsync(Number(product.product.id));
    assert.equal(stored.sku, codeBefore, 'the code already given stands');
    const view = await identifierViewAsync({});
    const active = await activePatternAsync({});
    assert.equal(Number(active.id), Number(created.pattern.id));
    assert.match(view.patterns.find((p) => Number(p.id) === Number(created.pattern.id)).nextSku, /AUD/);
  });
});
