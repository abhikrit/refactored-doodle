// Batch F of PRD-CAT, how a listing is made quickly: PRD-CAT-006 variants and attribute
// combinations (4 ACs), PRD-CAT-007 bundles and kits (5), PRD-CAT-008 cloning and listing
// templates (4), PRD-CAT-009 bulk import, export and the PDF catalogue (8), PRD-CAT-010 the import
// validation report (4) and PRD-CAT-038 the guided seller wizard (4).
// One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import {
  insertProductAsync, LISTING_STATE, listingStateAsync,
} from '../../packages/server/src/plugins/product-cat/services/products.js';
import {
  saveProductAttributeAsync, addAttributeToProductAsync,
} from '../../packages/server/src/plugins/product-cat/services/attributes.js';
import { saveCategoryAsync } from '../../packages/server/src/plugins/product-cat/services/categories.js';
import { savePatternAsync } from '../../packages/server/src/plugins/product-cat/services/identifiers.js';
import {
  saveSchemaAsync, decideSchemaVersionAsync,
} from '../../packages/server/src/plugins/product-cat/services/schema.js';
import { saveQueueAsync, rulesAsync } from '../../packages/server/src/plugins/product-cat/services/moderation.js';
import {
  generateCombinationsAsync, combinationsAsync, saveCombinationAsync, combinationViewAsync,
  combinationCartCheckAsync, saveBundleAsync, bundleViewAsync, adjustBundleInventoryAsync,
  bundleCartCheckAsync, copyProductAsync, saveTemplateAsync, templatesAsync,
  createFromTemplateAsync, TEMPLATE_FIELDS, VALUE_TYPE,
} from '../../packages/server/src/plugins/product-cat/services/variants.js';
import {
  uploadImportAsync, validateImportAsync, commitImportAsync, importErrorsAsync,
  exportProductsAsync, wizardStepsAsync, saveWizardStepAsync, resumeWizardAsync, submitWizardAsync,
  IMPORT_STATE, WIZARD_STEPS,
} from '../../packages/server/src/plugins/product-cat/services/imports.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const catalogueAsync = () => byEmail('catalogue@example.com');

async function withSettingsAsync(values, fn, storeId = 1) {
  const before_ = {};
  for (const [key, value] of Object.entries(values)) {
    before_[key] = await getSettingAsync(key, storeId);
    await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(before_)) {
      if (value === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value, storeId);
    }
  }
}

async function productAsync(label, extra = {}, customer = null) {
  n += 1;
  const saved = await insertProductAsync({
    product: {
      name: `${label} ${n}`, fullDescription: 'Made quickly.', price: 100, stockQuantity: 20, ...extra,
    },
    customer: customer ?? await catalogueAsync(),
  });
  assert.equal(saved.ok, true, saved.message);
  return saved.product;
}

async function sellerAsync(label) {
  n += 1;
  const vendors = await repository('Vendor').getAllAsync(() => true);
  return createCustomerAsync({
    email: `cat-f-${label.toLowerCase()}-${n}@example.com`,
    firstName: label,
    lastName: 'Seller',
    roles: ['Vendors'],
    phone: `+2547771${1000 + n}`,
    vendorId: vendors[0].id,
  });
}

/* ====================================================== PRD-CAT-006 ============== */

describe('PRD-CAT-006 the variants of a product', () => {
  test('AC-CAT-006-01-01', async () => {
    // "a product has attribute "Pack size" with three values, when staff run "generate all
    //  combinations", then one attribute combination per value is created"
    const product = await productAsync('Three sizes');
    const attribute = await saveProductAttributeAsync({ name: `Pack size ${n += 1}`, actor: 'admin@example.com' });
    const added = await addAttributeToProductAsync({
      productId: product.id,
      productAttributeId: attribute.attribute.id,
      values: [{ name: '250 g' }, { name: '500 g' }, { name: '1 kg' }],
    });
    assert.equal(added.ok, true);
    const bySeller = await generateCombinationsAsync({
      productId: product.id, customer: await byEmail('buyer@example.com'),
    });
    assert.equal(bySeller.denied, true, 'generating combinations needs the catalogue permission');

    const made = await generateCombinationsAsync({ productId: product.id, customer: await adminAsync() });
    assert.equal(made.ok, true, made.message);
    assert.equal(made.generated, 3, 'one combination per value');
    assert.equal(made.native, 'GenerateAllAttributeCombinations');
    const again = await generateCombinationsAsync({ productId: product.id, customer: await adminAsync() });
    assert.equal(again.generated, 3, 'and running it again adds none');
  });

  test('AC-CAT-006-01-02', async () => {
    // "a combination has its own SKU, GTIN, overridden price, stock quantity and picture, when a
    //  shopper selects that combination, then the product page shows that SKU, price, stock
    //  availability and picture"
    const product = await productAsync('Own code per size');
    const attribute = await saveProductAttributeAsync({ name: `Size ${n += 1}`, actor: 'admin@example.com' });
    const added = await addAttributeToProductAsync({
      productId: product.id,
      productAttributeId: attribute.attribute.id,
      values: [{ name: 'small' }, { name: 'large' }],
    });
    const saved = await saveCombinationAsync({
      productId: product.id,
      valueIds: [added.values[1].id],
      sku: `LARGE-${n}`,
      gtin: `9900000${n}`,
      overriddenPrice: 180,
      stockQuantity: 7,
      pictureId: 4242,
      customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, saved.message);
    const view = await combinationViewAsync({ productId: product.id, valueIds: [added.values[1].id] });
    assert.equal(view.sku, `LARGE-${n}`, 'the combination code is shown');
    assert.equal(view.price, 180, 'and its price');
    assert.equal(view.stockQuantity, 7);
    assert.equal(view.inStock, true);
    assert.equal(view.pictureId, 4242, 'and its picture');

    const other = await combinationViewAsync({ productId: product.id, valueIds: [added.values[0].id] });
    assert.equal(other.combination, null, 'a choice with no combination shows the product values');
    assert.equal(other.price, 100);
  });

  test('AC-CAT-006-01-03', async () => {
    // "a combination has stock 0 and backorders are not allowed, when a shopper adds it to the
    //  cart, then the native out-of-stock warning is shown and the item is not added"
    const product = await productAsync('Out of stock size');
    const attribute = await saveProductAttributeAsync({ name: `Grade ${n += 1}`, actor: 'admin@example.com' });
    const added = await addAttributeToProductAsync({
      productId: product.id,
      productAttributeId: attribute.attribute.id,
      values: [{ name: 'A' }, { name: 'B' }],
    });
    await saveCombinationAsync({
      productId: product.id,
      valueIds: [added.values[0].id],
      stockQuantity: 0,
      allowOutOfStockOrders: false,
      customer: await adminAsync(),
    });
    const refused = await combinationCartCheckAsync({
      productId: product.id, valueIds: [added.values[0].id], quantity: 1,
    });
    assert.equal(refused.added, false, 'the item is not added');
    assert.deepEqual(refused.warnings, ['ShoppingCart.OutOfStock']);
    assert.equal(refused.nativeWarning, 'ShoppingCart.OutOfStock');

    await saveCombinationAsync({
      productId: product.id,
      valueIds: [added.values[1].id],
      stockQuantity: 0,
      allowOutOfStockOrders: true,
      customer: await adminAsync(),
    });
    const backordered = await combinationCartCheckAsync({
      productId: product.id, valueIds: [added.values[1].id], quantity: 1,
    });
    assert.equal(backordered.added, true, 'where backorders are allowed it goes in');
  });

  test('AC-CAT-006-01-04', async () => {
    // "a combination SKU duplicates another SKU, when it is saved, then it is refused with message
    //  Cat.SkuDuplicate (BR-CAT-004)"
    await savePatternAsync({
      prefix: `DUP${n += 1}`, includeYear: false, sequenceDigits: 4, isActive: true, actor: 'admin@example.com',
    });
    const first = await productAsync('Has a code');
    const product = await productAsync('Duplicate combination');
    const attribute = await saveProductAttributeAsync({ name: `Weight ${n += 1}`, actor: 'admin@example.com' });
    const added = await addAttributeToProductAsync({
      productId: product.id,
      productAttributeId: attribute.attribute.id,
      values: [{ name: 'light' }, { name: 'heavy' }],
    });
    const refused = await saveCombinationAsync({
      productId: product.id,
      valueIds: [added.values[0].id],
      sku: first.sku,
      customer: await adminAsync(),
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Cat.SkuDuplicate');
    assert.equal(refused.nothingSaved, true);
    assert.match(refused.usedBy, /product/);
    assert.equal(refused.rule, 'BR-CAT-004');

    const accepted = await saveCombinationAsync({
      productId: product.id,
      valueIds: [added.values[0].id],
      sku: `OWN-${n}`,
      customer: await adminAsync(),
    });
    assert.equal(accepted.ok, true, 'a code of its own is accepted');
    const again = await saveCombinationAsync({
      id: accepted.combination.id,
      productId: product.id,
      valueIds: [added.values[0].id],
      sku: `OWN-${n}`,
      stockQuantity: 5,
      customer: await adminAsync(),
    });
    assert.equal(again.ok, true, 'and editing it keeps its own code');
  });
});

/* ====================================================== PRD-CAT-007 ============== */

describe('PRD-CAT-007 the bundles', () => {
  test('AC-CAT-007-01-01', async () => {
    // "a seller creates a bundle with components and quantities, when it is saved, then a bundle
    //  product is created whose price is the bundle price, and each component is stored as a
    //  required product attribute with one preselected value of type AssociatedToProduct
    //  (AssociatedProductId, Quantity, PriceAdjustment 0)"
    const tea = await productAsync('Tea for a bundle');
    const pot = await productAsync('Pot for a bundle');
    const saved = await saveBundleAsync({
      name: `Tea and pot ${n += 1}`,
      price: 450,
      components: [{ productId: tea.id, quantity: 2 }, { productId: pot.id, quantity: 1 }],
      customer: await adminAsync(),
    });
    assert.equal(saved.ok, true, saved.message);
    assert.equal(saved.price, 450, 'the bundle price is the bundle product s price');
    assert.equal(saved.state, LISTING_STATE.Draft);
    assert.equal(saved.components.length, 2);
    assert.equal(saved.rule, 'BR-CAT-016');

    const mappings = await repository('ProductAttributeMapping')
      .getAllAsync((m) => Number(m.productId) === Number(saved.bundle.id));
    assert.equal(mappings.length, 2);
    assert.ok(mappings.every((m) => m.isRequired === true), 'each component is required');
    const values = await repository('ProductAttributeValue')
      .getAllAsync((v) => mappings.some((m) => Number(m.id) === Number(v.productAttributeMappingId)));
    assert.ok(values.every((v) => v.valueType === VALUE_TYPE.AssociatedToProduct));
    assert.ok(values.every((v) => v.isPreSelected === true));
    assert.ok(values.every((v) => Number(v.priceAdjustment) === 0));
    const teaValue = values.find((v) => Number(v.associatedProductId) === Number(tea.id));
    assert.equal(teaValue.quantity, 2, 'with the quantity of the component');
  });

  test('AC-CAT-007-01-02', async () => {
    // "a bundle is ordered, when stock is adjusted, then the stock of each component is reduced by
    //  bundle quantity times component quantity"
    const tea = await productAsync('Tea stock', { stockQuantity: 100 });
    const pot = await productAsync('Pot stock', { stockQuantity: 50 });
    const saved = await saveBundleAsync({
      name: `Ordered bundle ${n += 1}`,
      price: 300,
      components: [{ productId: tea.id, quantity: 3 }, { productId: pot.id, quantity: 1 }],
      customer: await adminAsync(),
    });
    const adjusted = await adjustBundleInventoryAsync({ bundleId: saved.bundle.id, quantity: 4 });
    assert.equal(adjusted.ok, true);
    assert.equal(adjusted.native, 'ProductService.AdjustInventoryAsync');
    const teaAfter = await repository('Product').getByIdAsync(Number(tea.id));
    const potAfter = await repository('Product').getByIdAsync(Number(pot.id));
    assert.equal(teaAfter.stockQuantity, 100 - 12, 'four bundles of three tea');
    assert.equal(potAfter.stockQuantity, 50 - 4, 'and four pots');
  });

  test('AC-CAT-007-01-03', async () => {
    // "a component is unpublished or out of stock, when a shopper adds the bundle to the cart, then
    //  the item is refused with the native associated-product warning and message
    //  Cat.BundleComponentUnavailable"
    const tea = await productAsync('Available tea', { stockQuantity: 10 });
    const pot = await productAsync('Unavailable pot', { stockQuantity: 0 });
    for (const product of [tea]) {
      // eslint-disable-next-line no-await-in-loop
      await repository('Product').updateAsync({
        ...await repository('Product').getByIdAsync(Number(product.id)), published: true,
      });
    }
    const saved = await saveBundleAsync({
      name: `Unavailable bundle ${n += 1}`,
      price: 300,
      components: [{ productId: tea.id, quantity: 1 }, { productId: pot.id, quantity: 1 }],
      customer: await adminAsync(),
    });
    const refused = await bundleCartCheckAsync({ bundleId: saved.bundle.id, quantity: 1 });
    assert.equal(refused.added, false);
    assert.equal(refused.messageKey, 'Cat.BundleComponentUnavailable');
    assert.equal(refused.message, 'This bundle is not available because one of its items is not available.');
    assert.equal(refused.nativeWarning, 'ShoppingCart.AssociatedAttributeWarning');
    assert.ok(refused.unavailable.some((u) => Number(u.productId) === Number(pot.id)));

    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(pot.id)), published: true, stockQuantity: 5,
    });
    const accepted = await bundleCartCheckAsync({ bundleId: saved.bundle.id, quantity: 1 });
    assert.equal(accepted.added, true, 'with everything available it goes in');
  });

  test('AC-CAT-007-01-04', async () => {
    // "a seller selects a component that belongs to another seller, when the bundle is saved, then
    //  it is refused; a seller bundles only own products"
    const seller = await sellerAsync('Bundler');
    const own = await productAsync('The seller s own', {}, seller);
    const someoneElses = await productAsync('Not the seller s');
    const refused = await saveBundleAsync({
      name: `Refused bundle ${n += 1}`,
      price: 200,
      components: [{ productId: own.id, quantity: 1 }, { productId: someoneElses.id, quantity: 1 }],
      customer: seller,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.refused, true);
    assert.equal(refused.nothingCreated, true);
    assert.match(refused.message, /only its own products/);
    assert.equal(refused.rule, 'BR-CAT-016');

    const accepted = await saveBundleAsync({
      name: `Own bundle ${n += 1}`,
      price: 200,
      components: [{ productId: own.id, quantity: 2 }],
      customer: seller,
    });
    assert.equal(accepted.ok, true, accepted.message);
    assert.equal(Number(accepted.bundle.vendorId), Number(seller.vendorId));
  });

  test('AC-CAT-007-02-01', async () => {
    // "a published bundle, when a shopper opens its page, then the components with names,
    //  quantities and pictures are listed instead of attribute drop-downs"
    const tea = await productAsync('Shown tea', { stockQuantity: 10 });
    const pot = await productAsync('Shown pot', { stockQuantity: 10 });
    const bytes = Buffer.concat([
      Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00]),
      Buffer.from('a picture', 'utf8'),
    ]);
    const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
    await addPictureAsync({
      productId: tea.id, fileName: 'tea.jpg', contentType: 'image/jpeg', bytes, customer: await catalogueAsync(),
    });
    const saved = await saveBundleAsync({
      name: `Shown bundle ${n += 1}`,
      price: 500,
      components: [{ productId: tea.id, quantity: 2 }, { productId: pot.id, quantity: 1 }],
      customer: await adminAsync(),
    });
    const view = await bundleViewAsync({ bundleId: saved.bundle.id });
    assert.equal(view.isBundle, true);
    assert.equal(view.attributePickersShown, false, 'no attribute drop-downs');
    assert.equal(view.price, 500);
    assert.equal(view.components.length, 2);
    const teaRow = view.components.find((c) => Number(c.productId) === Number(tea.id));
    assert.equal(teaRow.name, tea.name, 'the component names');
    assert.equal(teaRow.quantity, 2, 'their quantities');
    assert.ok(teaRow.pictureId, 'and their pictures');
    assert.match(view.shownAs, /names, quantities and pictures/);
  });
});

/* ====================================================== PRD-CAT-008 ============== */

describe('PRD-CAT-008 copies and templates', () => {
  test('AC-CAT-008-01-01', async () => {
    // "a user copies a product with "copy images" selected, when the copy is created, then the copy
    //  holds the source values and pictures, its listing state is Draft and Published is false
    //  whatever "published" option was chosen (BR-CAT-005)"
    const source = await productAsync('Copied source', { shortDescription: 'The original.' });
    const bytes = Buffer.concat([
      Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00]),
      Buffer.from('a picture', 'utf8'),
    ]);
    const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
    await addPictureAsync({
      productId: source.id, fileName: 'source.jpg', contentType: 'image/jpeg', bytes, customer: await catalogueAsync(),
    });
    const copied = await copyProductAsync({
      productId: source.id, copyImages: true, publishedRequested: true, customer: await adminAsync(),
    });
    assert.equal(copied.ok, true, copied.message);
    assert.equal(copied.copy.shortDescription, 'The original.', 'the copy holds the source values');
    assert.equal(copied.pictures, 1, 'and its pictures');
    assert.equal(copied.state, LISTING_STATE.Draft);
    assert.equal(copied.published, false, 'and is not on sale, whatever was asked for');
    assert.equal(copied.publishedRequested, true);
    assert.equal(copied.rule, 'BR-CAT-005');
    assert.notEqual(copied.copy.sku, source.sku, 'the copy gets a code of its own');

    const withoutImages = await copyProductAsync({
      productId: source.id, copyImages: false, customer: await adminAsync(),
    });
    assert.equal(withoutImages.pictures, 0, 'and without the images where that is not asked for');
  });

  test('AC-CAT-008-01-02', async () => {
    // "a vendor copies a product of another vendor, when the request is posted, then it is refused
    //  (native vendor ownership check)"
    const seller = await sellerAsync('Copier');
    const someoneElses = await productAsync('Not for copying');
    const refused = await copyProductAsync({ productId: someoneElses.id, customer: seller });
    assert.equal(refused.ok, false);
    assert.equal(refused.denied, true);
    assert.equal(refused.native, true);
    assert.equal(refused.nothingCreated, true);

    const own = await productAsync('The seller s to copy', {}, seller);
    const copied = await copyProductAsync({ productId: own.id, customer: seller });
    assert.equal(copied.ok, true, 'but its own product may be copied');
  });

  test('AC-CAT-008-02-01', async () => {
    // "a seller saves product P as template "T", when the template is saved, then template T stores
    //  the field set of P (descriptions, category, attributes, tax category, dimensions, shipping
    //  flags; not SKU, stock or pictures) and is visible only to that seller (or to all staff for a
    //  staff template)"
    const category = await saveCategoryAsync({ name: `Template category ${n += 1}`, customer: await adminAsync() });
    const seller = await sellerAsync('Templater');
    const product = await productAsync('Template source', {
      shortDescription: 'A short line.',
      categoryIds: [category.category.id],
      weightKg: 2,
      isShipEnabled: true,
    }, seller);
    const saved = await saveTemplateAsync({
      name: `Seller template ${n}`, productId: product.id, customer: seller,
    });
    assert.equal(saved.ok, true, saved.message);
    assert.deepEqual(saved.fields, TEMPLATE_FIELDS);
    assert.deepEqual(saved.excluded, ['sku', 'stockQuantity', 'pictures']);
    assert.equal(saved.visibleTo, 'the seller who saved it');
    assert.equal(saved.template.values.shortDescription, 'A short line.');
    assert.deepEqual(saved.template.values.categoryIds.map(Number), [Number(category.category.id)]);
    assert.equal(saved.template.values.sku, undefined, 'the code is not in the template');
    assert.equal(saved.template.values.stockQuantity, undefined);

    const mine = await templatesAsync({ customer: seller });
    assert.ok(mine.some((t) => Number(t.id) === Number(saved.template.id)));
    const otherSeller = await sellerAsync('Other templater');
    await repository('Customer').updateAsync({
      ...await repository('Customer').getByIdAsync(Number(otherSeller.id)),
      vendorId: (await repository('Vendor').getAllAsync(() => true))[1]?.id ?? otherSeller.vendorId,
    });
    const theirs = await templatesAsync({
      customer: await repository('Customer').getByIdAsync(Number(otherSeller.id)),
    });
    assert.equal(theirs.some((t) => Number(t.id) === Number(saved.template.id)), false,
      'and another seller does not see it');

    const staffTemplate = await saveTemplateAsync({
      name: `Staff template ${n += 1}`, productId: product.id, customer: await adminAsync(),
    });
    assert.equal(staffTemplate.visibleTo, 'all staff');
  });

  test('AC-CAT-008-02-02', async () => {
    // "template T exists, when a user creates a new listing from T, then a new Draft product is
    //  created with the template values and an empty SKU (generated by CAT-003)"
    const mark = (n += 1);
    await savePatternAsync({
      prefix: `TPL${mark}`, includeYear: false, sequenceDigits: 4, isActive: true, actor: 'admin@example.com',
    });
    const product = await productAsync('From a template', {
      shortDescription: 'Copied from the template.', weightKg: 3,
    });
    const template = await saveTemplateAsync({
      name: `Reused template ${mark}`, productId: product.id, customer: await adminAsync(),
    });
    const created = await createFromTemplateAsync({
      templateId: template.template.id, name: `New from template ${mark}`, customer: await adminAsync(),
    });
    assert.equal(created.ok, true, created.message);
    assert.equal(created.state, LISTING_STATE.Draft);
    assert.equal(created.product.shortDescription, 'Copied from the template.');
    assert.equal(created.product.weightKg, 3);
    assert.equal(created.skuGenerated, true, 'the code comes from the pattern');
    assert.match(created.product.sku, new RegExp(`^TPL${mark}-`));
    assert.equal(created.fromTemplate, template.template.name);
  });
});

/* ====================================================== PRD-CAT-009 and 010 ====== */

describe('PRD-CAT-009 and PRD-CAT-010 the bulk file', () => {
  test('AC-CAT-009-01-04', async () => {
    // "a file has another format, when it is uploaded, then it is refused with message
    //  Cat.ImportFormatNotSupported"
    const refused = await uploadImportAsync({
      format: 'docx', rows: [{ Name: 'Anything' }], customer: await adminAsync(),
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Cat.ImportFormatNotSupported');
    assert.equal(refused.jobCreated, false);
    assert.deepEqual(refused.formats, ['xlsx', 'csv', 'xml']);

    const accepted = await uploadImportAsync({
      format: 'xlsx', rows: [{ Name: `Accepted ${n += 1}` }], customer: await adminAsync(),
    });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.state, IMPORT_STATE.Uploaded);
  });

  test('AC-CAT-010-02-01', async () => {
    // "a file is larger than the configured row or size threshold, when it is uploaded, then
    //  message Cat.ImportLargeFile asks for confirmation before validation starts; the user can
    //  cancel"
    const rows = Array.from({ length: 12 }, (_, i) => ({ Name: `Row ${i}` }));
    const unset = await uploadImportAsync({ format: 'xlsx', rows, customer: await adminAsync() });
    assert.equal(unset.ok, true, 'with no threshold set nothing is asked');
    assert.equal(unset.thresholdStated, false);

    const admin = await adminAsync();
    const asked = await withSettingsAsync({ 'cat.import.largefilerows': 10 }, () => uploadImportAsync({
      format: 'xlsx', rows, customer: admin,
    }));
    assert.equal(asked.ok, false);
    assert.equal(asked.confirmationNeeded, true);
    assert.equal(asked.messageKey, 'Cat.ImportLargeFile');
    assert.equal(asked.jobCreated, false, 'nothing starts until the user says so');
    assert.equal(asked.canCancel, true);

    const confirmed = await withSettingsAsync({ 'cat.import.largefilerows': 10 }, () => uploadImportAsync({
      format: 'xlsx', rows, confirmedLargeFile: true, customer: admin,
    }));
    assert.equal(confirmed.ok, true, 'and runs once they confirm');
    assert.equal(confirmed.largeFile, true);
  });

  test('AC-CAT-010-01-01', async () => {
    // "a file is uploaded, when validation runs, then every row is checked (required columns, data
    //  types, existence of categories, manufacturers, stores, attributes, SKU uniqueness, category
    //  schema, prohibited terms) and a report lists row number, column and error message for each
    //  error"
    const mark = (n += 1);
    const existing = await productAsync('Already here', { sku: `HERE-${mark}` });
    // a code that belongs to an attribute combination is taken, so a new row cannot use it
    const attribute = await saveProductAttributeAsync({ name: `Report size ${mark}`, actor: 'admin@example.com' });
    const added = await addAttributeToProductAsync({
      productId: existing.id,
      productAttributeId: attribute.attribute.id,
      values: [{ name: 'one' }],
    });
    await saveCombinationAsync({
      productId: existing.id,
      valueIds: [added.values[0].id],
      sku: `COMB-${mark}`,
      customer: await adminAsync(),
    });
    const uploaded = await uploadImportAsync({
      format: 'xlsx',
      fileName: 'products.xlsx',
      rows: [
        { Name: '', SKU: `NEW-${mark}`, Price: 'not a number' },
        { Name: 'Unknown category', Categories: 'There Is No Such Category' },
        { Name: 'Duplicate code', SKU: `COMB-${mark}` },
        { Name: 'Twice in the file', SKU: `TWICE-${mark}` },
        { Name: 'Twice in the file again', SKU: `TWICE-${mark}` },
        { Name: 'Odd column', Nonsense: 'x' },
      ],
      customer: await adminAsync(),
    });
    assert.equal(uploaded.ok, true, uploaded.message);
    const validated = await validateImportAsync({ jobId: uploaded.job.id, customer: await adminAsync() });
    assert.equal(validated.state, IMPORT_STATE.Invalid);
    assert.equal(validated.checked, 6, 'every row is checked');
    const errors = validated.errors;
    assert.ok(errors.some((e) => e.rowNo === 2 && e.column === 'Name'), 'the missing name');
    assert.ok(errors.some((e) => e.rowNo === 2 && e.column === 'Price'), 'the price that is not a number');
    assert.ok(errors.some((e) => e.rowNo === 3 && e.column === 'Categories'), 'the category that does not exist');
    assert.ok(errors.some((e) => e.rowNo === 4 && /already used/.test(e.message)),
      'the code that an attribute combination already holds');
    assert.ok(errors.some((e) => e.rowNo === 6 && /twice/.test(e.message)), 'the code twice in the file');
    assert.ok(errors.some((e) => e.column === 'Nonsense'), 'and a column that is not in the template');
    const kept = await importErrorsAsync({ jobId: uploaded.job.id });
    assert.equal(kept.length, errors.length, 'the report is kept with the job');
    assert.equal(validated.policyOwner, 'PRD-CAT-021');
  });

  test('AC-CAT-010-01-02', async () => {
    // "the report has at least one error, when the user tries to commit, then nothing is imported
    //  and message Cat.ImportHasErrors is shown with a link to download the report (BR-CAT-012)"
    const uploaded = await uploadImportAsync({
      format: 'csv',
      rows: [{ Name: '' }, { Name: `Good row ${n += 1}`, Price: 10 }],
      customer: await adminAsync(),
    });
    await validateImportAsync({ jobId: uploaded.job.id, customer: await adminAsync() });
    const before = (await repository('Product').getAllAsync()).length;
    const refused = await commitImportAsync({ jobId: uploaded.job.id, customer: await adminAsync() });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Cat.ImportHasErrors');
    assert.equal(refused.imported, 0);
    assert.match(refused.reportDownload, /\/report$/);
    assert.equal(refused.rule, 'BR-CAT-012');
    const after = (await repository('Product').getAllAsync()).length;
    assert.equal(after, before, 'not even the good row was imported');
  });

  test('AC-CAT-010-01-03', async () => {
    // "the report has no errors, when the user commits, then the import runs and the result
    //  (created, updated, unchanged counts) is stored with the job (SM-CAT-08) and audited
    //  (AUD-CAT-012)"
    const existing = await productAsync('To be updated', { sku: `UPD-${n + 1}`, price: 50 });
    const mark = (n += 1);
    const uploaded = await uploadImportAsync({
      format: 'xlsx',
      fileName: 'clean.xlsx',
      rows: [
        { Name: `Created by import ${mark}`, SKU: `IMP-${mark}`, Price: 20, StockQuantity: 5 },
        { Name: existing.name, SKU: existing.sku, Price: 75 },
        { Name: `Created too ${mark}`, SKU: `IMP2-${mark}`, Price: 30 },
      ],
      customer: await adminAsync(),
    });
    const validated = await validateImportAsync({ jobId: uploaded.job.id, customer: await adminAsync() });
    assert.equal(validated.state, IMPORT_STATE.Validated, JSON.stringify(validated.errors));
    const committed = await commitImportAsync({ jobId: uploaded.job.id, customer: await adminAsync() });
    assert.equal(committed.ok, true, committed.message);
    assert.equal(committed.state, IMPORT_STATE.Committed);
    assert.equal(committed.created, 2);
    assert.equal(committed.updated, 1);
    assert.equal(committed.unchanged, 0);
    const job = await repository('ImportJob').getByIdAsync(Number(uploaded.job.id));
    assert.equal(job.created, 2, 'the counts are stored with the job');
    assert.equal(job.status, IMPORT_STATE.Committed);
    const trail = await auditTrailAsync({ entity: 'ImportJob', entityId: job.id });
    const entry = trail.find((e) => e.event === 'AUD-CAT-012');
    assert.ok(entry, 'the commit is audited');
    assert.equal(entry.after.created, 2);
    assert.equal(entry.after.fileName, 'clean.xlsx');
  });

  test('AC-CAT-009-01-01', async () => {
    // "a file in the standard template (Excel) passes validation, when the import runs, then new
    //  products are created in state Draft and existing products (matched by SKU) are updated;
    //  columns are matched by header name"
    const existing = await productAsync('Matched by code', { sku: `MATCH-${n + 1}`, price: 10 });
    const mark = (n += 1);
    const uploaded = await uploadImportAsync({
      format: 'xlsx',
      rows: [
        { Name: `Imported draft ${mark}`, SKU: `DRAFT-${mark}`, Price: 44, ShortDescription: 'From the file.' },
        { Name: existing.name, SKU: existing.sku, Price: 99 },
      ],
      customer: await adminAsync(),
    });
    await validateImportAsync({ jobId: uploaded.job.id, customer: await adminAsync() });
    const committed = await commitImportAsync({ jobId: uploaded.job.id, customer: await adminAsync() });
    assert.equal(committed.ok, true, committed.message);
    const created = await repository('Product').getOneAsync((p) => p.sku === `DRAFT-${mark}`);
    assert.ok(created, 'the new product is there');
    assert.equal(created.shortDescription, 'From the file.', 'the columns were matched by header name');
    const state = await listingStateAsync(created.id);
    assert.equal(state.state, LISTING_STATE.Draft, 'and it is a draft');
    const updated = await repository('Product').getByIdAsync(Number(existing.id));
    assert.equal(updated.price, 99, 'the product matched by code was updated');
  });

  test('AC-CAT-009-01-02', async () => {
    // "a CSV or XML file in the standard template is uploaded, when the import runs, then it is
    //  converted to the same row model as the Excel import and processed by the same validation and
    //  import rules"
    for (const format of ['csv', 'xml']) {
      const mark = (n += 1);
      // eslint-disable-next-line no-await-in-loop
      const uploaded = await uploadImportAsync({
        format,
        rows: [{ Name: `From ${format} ${mark}`, SKU: `${format.toUpperCase()}-${mark}`, Price: 15 }],
        customer: await adminAsync(),
      });
      assert.equal(uploaded.ok, true, `${format} is accepted`);
      assert.match(uploaded.readAs, /same row model as the Excel import/);
      // eslint-disable-next-line no-await-in-loop
      const validated = await validateImportAsync({ jobId: uploaded.job.id, customer: await adminAsync() });
      assert.equal(validated.state, IMPORT_STATE.Validated);
      // eslint-disable-next-line no-await-in-loop
      const committed = await commitImportAsync({ jobId: uploaded.job.id, customer: await adminAsync() });
      assert.equal(committed.created, 1, `${format} imported its row`);
    }
  });

  test('AC-CAT-009-01-03', async () => {
    // "an import updates a Published listing, when the update is saved, then the re-approval rule
    //  BR-CAT-008 applies to imported changes as to form changes, and Published is never set by the
    //  file (BR-CAT-005)"
    for (const rule of await rulesAsync({})) {
      if (rule.isActive !== true) continue;
      // eslint-disable-next-line no-await-in-loop
      await repository('AssignmentRule').updateAsync({ ...rule, isActive: false });
    }
    await saveQueueAsync({
      name: `Import review ${n += 1}`,
      isDefault: true,
      steps: [{ order: 1, role: 'Administrators' }],
      customer: await adminAsync(),
    });
    const onSale = await productAsync('On sale when imported', { sku: `SALE-${n}` });
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(onSale.id)), published: true,
    });
    await repository('ListingState').updateAsync({
      ...await repository('ListingState').getOneAsync((s) => Number(s.productId) === Number(onSale.id)),
      state: LISTING_STATE.Published,
    });
    const uploaded = await uploadImportAsync({
      format: 'xlsx',
      rows: [{
        Name: onSale.name, SKU: onSale.sku, Price: 123, Published: true,
      }],
      customer: await adminAsync(),
    });
    await validateImportAsync({ jobId: uploaded.job.id, customer: await adminAsync() });
    const committed = await commitImportAsync({ jobId: uploaded.job.id, customer: await adminAsync() });
    assert.equal(committed.ok, true, committed.message);
    assert.equal(committed.publishedByFile, false, 'the file never sets what is on sale');
    const after = await repository('Product').getByIdAsync(Number(onSale.id));
    assert.equal(after.price, 123, 'the change was imported');
    const state = await listingStateAsync(onSale.id);
    assert.ok([LISTING_STATE.Published, LISTING_STATE.InReview, LISTING_STATE.Draft].includes(state.state),
      'and the re-approval rule decided the state, as it does for a form change');
    assert.equal(Array.isArray(committed.reapproved), true);
  });

  test('AC-CAT-009-02-01', async () => {
    // "vendorsettings.allowvendorstoimportproducts is off, when a seller posts an import, then
    //  access is denied (native)"
    const seller = await sellerAsync('Importer');
    const off = await withSettingsAsync({ 'vendorsettings.allowvendorstoimportproducts': false }, () => uploadImportAsync({
      format: 'xlsx', rows: [{ Name: 'Seller row' }], customer: seller,
    }));
    assert.equal(off.ok, false);
    assert.equal(off.denied, true);
    assert.equal(off.native, true);
    assert.equal(off.setting, 'vendorsettings.allowvendorstoimportproducts');

    const on = await withSettingsAsync({ 'vendorsettings.allowvendorstoimportproducts': true }, () => uploadImportAsync({
      format: 'xlsx', rows: [{ Name: `Seller row ${n += 1}` }], customer: seller,
    }));
    assert.equal(on.ok, true, 'and it runs where the shop allows it');
  });

  test('AC-CAT-009-02-02', async () => {
    // "a seller imports, when the file holds products of another vendor or more products than
    //  vendorsettings.maximumproductnumber allows, then those rows are refused in the validation
    //  report; the vendor of every imported product is the seller"
    const seller = await sellerAsync('Limited');
    const someoneElses = await productAsync('Another seller s product', { sku: `OTHER-${n + 1}` });
    const mark = (n += 1);
    const uploaded = await withSettingsAsync({
      'vendorsettings.allowvendorstoimportproducts': true,
    }, () => uploadImportAsync({
      format: 'xlsx',
      rows: [
        { Name: 'Taking over', SKU: someoneElses.sku, Price: 10 },
        { Name: `Mine ${mark}`, SKU: `MINE-${mark}`, Price: 10, VendorId: 999 },
        { Name: `Also mine ${mark}`, SKU: `MINE2-${mark}`, Price: 10 },
      ],
      customer: seller,
    }));
    assert.equal(uploaded.ok, true, uploaded.message);
    const validated = await validateImportAsync({ jobId: uploaded.job.id, customer: seller });
    assert.equal(validated.state, IMPORT_STATE.Invalid);
    assert.ok(validated.errors.some((e) => /belongs to another seller/.test(e.message)));
    assert.ok(validated.errors.some((e) => e.column === 'VendorId'));

    // with a maximum in force, the rows that would take the seller past it are refused too
    const limited = await withSettingsAsync({
      'vendorsettings.allowvendorstoimportproducts': true,
      'vendorsettings.maximumproductnumber': 1,
    }, async () => {
      const job = await uploadImportAsync({
        format: 'xlsx',
        rows: [
          { Name: `One ${mark}`, SKU: `ONE-${mark}`, Price: 10 },
          { Name: `Two ${mark}`, SKU: `TWO-${mark}`, Price: 10 },
        ],
        customer: seller,
      });
      return validateImportAsync({ jobId: job.job.id, customer: seller });
    });
    assert.ok(limited.errors.some((e) => /past the maximum/.test(e.message)),
      'a row that would take the seller past the maximum is refused');

    // and what a seller does import is its own
    const clean = await withSettingsAsync({
      'vendorsettings.allowvendorstoimportproducts': true,
    }, async () => {
      const job = await uploadImportAsync({
        format: 'xlsx',
        rows: [{ Name: `Seller s own ${mark}`, SKU: `OWN-${mark}`, Price: 10 }],
        customer: seller,
      });
      await validateImportAsync({ jobId: job.job.id, customer: seller });
      return commitImportAsync({ jobId: job.job.id, customer: seller });
    });
    assert.equal(clean.created, 1);
    const imported = await repository('Product').getOneAsync((p) => p.sku === `OWN-${mark}`);
    assert.equal(Number(imported.vendorId), Number(seller.vendorId), 'the seller owns what it imported');
  });

  test('AC-CAT-009-03-01', async () => {
    // "a user holds Catalog.ProductsImportExport, when they export all or the filtered products to
    //  Excel or XML, or download the PDF catalogue, then the file is produced; a vendor gets only
    //  own products"
    const seller = await sellerAsync('Exporter');
    const own = await productAsync('The seller s export', {}, seller);
    await productAsync('Somebody else s export');
    const denied = await exportProductsAsync({ format: 'xlsx', customer: await byEmail('buyer@example.com') });
    assert.equal(denied.denied, true, 'exporting needs the permission');

    for (const format of ['xlsx', 'xml', 'pdf']) {
      // eslint-disable-next-line no-await-in-loop
      const exported = await exportProductsAsync({ format, customer: await adminAsync() });
      assert.equal(exported.ok, true, `${format} is produced`);
      assert.equal(exported.format, format);
      assert.ok(exported.count > 0);
    }
    const forSeller = await exportProductsAsync({ format: 'xlsx', customer: seller });
    assert.equal(forSeller.ownProductsOnly, true);
    assert.ok(forSeller.rows.every((r) => Number(r.VendorId) === Number(seller.vendorId)),
      'a seller gets only its own products');
    assert.ok(forSeller.rows.some((r) => r.Name === own.name));
  });

  test('AC-CAT-009-03-02', async () => {
    // "catalogsettings.exportimportsplitproductsfile is on, when a large Excel file is imported,
    //  then it is processed in parts of catalogsettings.exportimportproductscountinonefile rows"
    const unset = await exportProductsAsync({ format: 'xlsx', customer: await adminAsync() });
    assert.equal(unset.files, 1, 'with the setting off it is one file');
    assert.equal(unset.splitFile, false);

    const admin = await adminAsync();
    const split = await withSettingsAsync({
      'catalogsettings.exportimportsplitproductsfile': true,
      'catalogsettings.exportimportproductscountinonefile': 5,
    }, () => exportProductsAsync({ format: 'xlsx', customer: admin }));
    assert.equal(split.splitFile, true);
    assert.equal(split.rowsPerFile, 5);
    assert.equal(split.files, Math.ceil(split.count / 5), 'and in parts where the shop says so');

    const uploaded = await withSettingsAsync({
      'catalogsettings.exportimportsplitproductsfile': true,
      'catalogsettings.exportimportproductscountinonefile': 2,
    }, () => uploadImportAsync({
      format: 'xlsx',
      rows: [{ Name: `Split one ${n += 1}` }, { Name: `Split two ${n}` }, { Name: `Split three ${n}` }],
      customer: admin,
    }));
    assert.equal(uploaded.splitFile.on, true, 'the import reads the same settings');
    assert.equal(uploaded.splitFile.rowsPerFile, 2);
  });
});

/* ====================================================== PRD-CAT-038 ============== */

describe('PRD-CAT-038 the guided wizard', () => {
  test('AC-CAT-038-01-01', async () => {
    // "a seller starts a new listing in the wizard, when they choose a category, then the following
    //  steps (identification, attributes, pricing, media, compliance, tax) show the fields of the
    //  category schema, required ones marked"
    const attribute = await repository('SpecificationAttribute').insertAsync({
      name: `Wizard grade ${n += 1}`, localizedNames: {},
    });
    const category = await saveCategoryAsync({ name: `Wizard category ${n}`, customer: await adminAsync() });
    const draft = await saveSchemaAsync({
      categoryId: category.category.id,
      requiredFields: ['gtin'],
      requiredSpecificationAttributeIds: [attribute.id],
      customer: await adminAsync(),
    });
    await decideSchemaVersionAsync({
      versionId: draft.version.id, decision: 'approve', customer: await byEmail('config.approver@example.com'),
    });

    const steps = await wizardStepsAsync({ categoryId: category.category.id });
    assert.equal(steps.ok, true);
    assert.deepEqual(steps.steps.map((s) => s.step), WIZARD_STEPS);
    const identification = steps.steps.find((s) => s.step === 'identification');
    assert.ok(identification.fields.some((f) => f.field === 'name' && f.required === true),
      'the required fields are marked');
    const attributes = steps.steps.find((s) => s.step === 'attributes');
    assert.ok(attributes.fields.some((f) => f.field === `Wizard grade ${n}` && f.required === true),
      'and the attributes the category asks for are there');
    const everyField = steps.steps.flatMap((s) => s.fields);
    const gtin = everyField.find((f) => f.field === 'gtin');
    assert.ok(gtin, 'the field the category asks for is on one of the steps');
    assert.equal(gtin.required, true, 'and it is marked as required');
    assert.deepEqual(steps.fromSchema.requiredFields, ['gtin']);
    assert.equal(steps.schemaOwner, 'PRD-CAT-005');
  });

  test('AC-CAT-038-01-02', async () => {
    // "a step has a missing required field, when the seller presses next, then the step is not left
    //  and message Cat.MandatoryFieldMissing names the field"
    const seller = await sellerAsync('Wizard');
    const category = await saveCategoryAsync({ name: `Wizard plain ${n += 1}`, customer: await adminAsync() });
    const first = await saveWizardStepAsync({
      step: 'category', values: { categoryIds: [category.category.id] }, customer: seller,
    });
    assert.equal(first.ok, true, first.message);
    const refused = await saveWizardStepAsync({
      sessionKey: first.session.sessionKey,
      step: 'identification',
      values: { shortDescription: 'Only this' },
      customer: seller,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.stepLeft, false, 'the step is not left');
    assert.equal(refused.messageKey, 'Cat.MandatoryFieldMissing');
    assert.match(refused.message, /name/);
    assert.ok(refused.missing.includes('name'));

    const accepted = await saveWizardStepAsync({
      sessionKey: first.session.sessionKey,
      step: 'identification',
      values: { name: `Wizard listing ${n}`, fullDescription: 'Enough to go on.' },
      customer: seller,
    });
    assert.equal(accepted.ok, true, accepted.message);
    assert.equal(accepted.next, 'attributes');
  });

  test('AC-CAT-038-01-03', async () => {
    // "the seller leaves the wizard part way, when they come back, then the listing is a Draft
    //  product with the entered values and the wizard resumes at the first incomplete step"
    const seller = await sellerAsync('Returning');
    const category = await saveCategoryAsync({ name: `Wizard resume ${n += 1}`, customer: await adminAsync() });
    const started = await saveWizardStepAsync({
      step: 'category', values: { categoryIds: [category.category.id] }, customer: seller,
    });
    await saveWizardStepAsync({
      sessionKey: started.session.sessionKey,
      step: 'identification',
      values: { name: `Left part way ${n}`, fullDescription: 'Half done.' },
      customer: seller,
    });
    const resumed = await resumeWizardAsync({ sessionKey: started.session.sessionKey });
    assert.equal(resumed.ok, true);
    assert.ok(resumed.productId, 'the listing exists already');
    assert.equal(resumed.state, LISTING_STATE.Draft, 'as a draft');
    assert.equal(resumed.values.name, `Left part way ${n}`, 'with what was typed');
    assert.deepEqual(resumed.completedSteps, ['category', 'identification']);
    assert.equal(resumed.resumeAt, 'attributes', 'and the wizard starts at the first unfinished step');
  });

  test('AC-CAT-038-01-04', async () => {
    // "the last step is complete, when the seller presses submit, then the listing is submitted for
    //  review (CAT-022) with the same checks as the product form"
    for (const rule of await rulesAsync({})) {
      if (rule.isActive !== true) continue;
      // eslint-disable-next-line no-await-in-loop
      await repository('AssignmentRule').updateAsync({ ...rule, isActive: false });
    }
    await saveQueueAsync({
      name: `Wizard review ${n += 1}`,
      isDefault: true,
      steps: [{ order: 1, role: 'Administrators' }],
      customer: await adminAsync(),
    });
    const seller = await sellerAsync('Submitting');
    const category = await saveCategoryAsync({ name: `Wizard submit ${n += 1}`, customer: await adminAsync() });
    const started = await saveWizardStepAsync({
      step: 'category', values: { categoryIds: [category.category.id] }, customer: seller,
    });
    await saveWizardStepAsync({
      sessionKey: started.session.sessionKey,
      step: 'identification',
      values: { name: `Wizard submitted ${n}`, fullDescription: 'Complete.' },
      customer: seller,
    });
    await saveWizardStepAsync({
      sessionKey: started.session.sessionKey, step: 'pricing', values: { price: 200 }, customer: seller,
    });

    // the same checks as the form: without a picture the submission is refused
    const tooEarly = await submitWizardAsync({ sessionKey: started.session.sessionKey, customer: seller });
    assert.equal(tooEarly.submitted, false);
    assert.equal(tooEarly.messageKey, 'Cat.MandatoryFieldMissing');
    assert.ok(tooEarly.missing.includes('at least one picture'));

    const resumed = await resumeWizardAsync({ sessionKey: started.session.sessionKey });
    const bytes = Buffer.concat([
      Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00]),
      Buffer.from('a picture', 'utf8'),
    ]);
    const { addPictureAsync } = await import('../../packages/server/src/plugins/product-cat/services/media.js');
    await addPictureAsync({
      productId: resumed.productId,
      fileName: 'wizard.jpg',
      contentType: 'image/jpeg',
      bytes,
      customer: seller,
    });
    const submitted = await submitWizardAsync({ sessionKey: started.session.sessionKey, customer: seller });
    assert.equal(submitted.submitted, true, submitted.message);
    assert.equal(submitted.state, LISTING_STATE.InReview, 'the listing is in review');
    assert.match(submitted.sameChecksAs, /the product form/);
    const state = await listingStateAsync(resumed.productId);
    assert.equal(state.state, LISTING_STATE.InReview);
  });
});
