// Batch B of PRD-CAT, what a listing must contain: PRD-CAT-004 product and specification
// attributes (4 ACs), PRD-CAT-005 the category schema and quality rules (8), PRD-CAT-016 product
// media (8), PRD-CAT-017 localised product content (4) and PRD-CAT-032 the catalogue audit log
// (3). One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { providers } from '../../packages/server/src/core/providers.js';
import { saveCategoryAsync } from '../../packages/server/src/plugins/product-cat/services/categories.js';
import {
  insertProductAsync, mandatoryFieldsAsync, updateProductAsync,
} from '../../packages/server/src/plugins/product-cat/services/products.js';
import {
  saveSpecificationAttributeAsync, setProductSpecificationAsync, productSpecificationsAsync,
  filterableValuesAsync, filterByValueAsync, saveProductAttributeAsync, addAttributeToProductAsync,
  priceWithAttributesAsync, handlingForShippingAsync, localizedTabsAsync,
  saveLocalizedProductAsync, localizedProductAsync, preTranslateAsync, generateDescriptionAsync,
  LOCALIZED_PRODUCT_FIELDS,
} from '../../packages/server/src/plugins/product-cat/services/attributes.js';
import {
  saveSchemaAsync, decideSchemaVersionAsync, schemaInForceAsync, schemaGapsAsync,
  qualityCheckAsync, schemaGapsViewAsync, recordListingViewAsync, listingAuditAsync,
  SCHEMA_STATE, SM_CAT_10,
} from '../../packages/server/src/plugins/product-cat/services/schema.js';
import {
  addPictureAsync, addVideoAsync, save360SetAsync, addBrochureAsync, save3dObjectAsync,
  productMediaAsync, MEDIA_CONTEXT,
} from '../../packages/server/src/plugins/product-cat/services/media.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

/** A file that really is a JPEG, because the ADM-008 policy checks the signature. */
const jpegBytes = (text = 'a picture') => Buffer.concat([
  Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00]),
  Buffer.from(text, 'utf8'),
  Buffer.from([0xFF, 0xD9]),
]);
const pdfBytes = (text = 'a brochure') => Buffer.from(`%PDF-1.4 ${text}`, 'utf8');
const glbBytes = () => Buffer.concat([
  Buffer.from('glTF', 'utf8'),
  Buffer.from([0x02, 0x00, 0x00, 0x00]),
  Buffer.from('a model', 'utf8'),
]);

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
const secondAdminAsync = () => repository('Customer').getOneAsync((c) => c.email === 'config.approver@example.com');
const auditorAsync = () => repository('Customer').getOneAsync((c) => c.email === 'auditor@example.com');
const catalogueAsync = () => repository('Customer').getOneAsync((c) => c.email === 'catalogue@example.com');

async function productAsync(label, extra = {}) {
  n += 1;
  const saved = await insertProductAsync({
    product: {
      name: `${label} ${n}`,
      fullDescription: 'Made with care.',
      price: 100,
      ...extra,
    },
    customer: await catalogueAsync(),
  });
  assert.equal(saved.ok, true, saved.message);
  return saved.product;
}

async function categoryAsync(label, extra = {}) {
  n += 1;
  const saved = await saveCategoryAsync({
    name: `${label} ${n}`, customer: await adminAsync(), ...extra,
  });
  assert.equal(saved.ok, true, saved.message);
  return saved.category;
}

/* ====================================================== PRD-CAT-004 the attributes === */

describe('PRD-CAT-004 what a product is described by', () => {
  test('AC-CAT-004-01-01', async () => {
    // "a specification attribute "Size" with options and "Grade" exist and
    //  catalogsettings.enablespecificationattributefiltering is on ... the values are available to
    //  the category and search filters of SRC-003 and the filter shows only products with the
    //  chosen value"
    const size = await saveSpecificationAttributeAsync({
      name: `Size ${n += 1}`, options: ['500 g', '1 kg'], actor: 'admin@example.com',
    });
    assert.equal(size.ok, true, size.message);
    const grade = await saveSpecificationAttributeAsync({
      name: `Grade ${n}`, options: ['A', 'B'], actor: 'admin@example.com',
    });
    const category = await categoryAsync('Filterable');
    const small = await productAsync('Small pack', { categoryIds: [category.id] });
    const large = await productAsync('Large pack', { categoryIds: [category.id] });
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(small.id)), published: true,
    });
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(large.id)), published: true,
    });
    await setProductSpecificationAsync({
      productId: small.id,
      specificationAttributeId: size.attribute.id,
      optionId: size.options[0].id,
      allowFiltering: true,
    });
    await setProductSpecificationAsync({
      productId: large.id,
      specificationAttributeId: size.attribute.id,
      optionId: size.options[1].id,
      allowFiltering: true,
    });
    await setProductSpecificationAsync({
      productId: small.id,
      specificationAttributeId: grade.attribute.id,
      optionId: grade.options[0].id,
      allowFiltering: true,
    });

    await withSettingsAsync({ 'catalogsettings.enablespecificationattributefiltering': true }, async () => {
      const facets = await filterableValuesAsync({ categoryId: category.id });
      assert.equal(facets.filteringEnabled, true);
      const facet = facets.facets.find((f) => f.name === size.attribute.name);
      assert.ok(facet, 'the attribute is a facet of this category');
      assert.deepEqual(facet.values.map((v) => v.value).sort(), ['1 kg', '500 g']);
      assert.match(facets.readBy, /PRD-SRC-003/);

      const filtered = await filterByValueAsync({
        categoryId: category.id, attributeName: size.attribute.name, value: '500 g',
      });
      assert.deepEqual(filtered.productIds.map(Number), [Number(small.id)],
        'the filter shows only the products with that value');
    });
  });

  test('AC-CAT-004-01-02', async () => {
    // "a product attribute "Pack size" has values with price and weight adjustments ... when a
    //  shopper selects a value, the displayed price and the cart weight change by the adjustment"
    const product = await productAsync('Adjusted', { weightKg: 1 });
    const attribute = await saveProductAttributeAsync({
      name: `Pack size ${n += 1}`, actor: 'admin@example.com',
    });
    const added = await addAttributeToProductAsync({
      productId: product.id,
      productAttributeId: attribute.attribute.id,
      values: [
        { name: '500 g', priceAdjustment: 0, weightAdjustment: 0 },
        { name: '1 kg', priceAdjustment: 40, weightAdjustment: 0.5 },
        { name: '5 kg (10% more)', priceAdjustment: 10, priceAdjustmentUsePercentage: true, weightAdjustment: 4 },
      ],
    });
    assert.equal(added.ok, true);
    const plain = await priceWithAttributesAsync({ productId: product.id, chosenValueIds: [] });
    assert.equal(plain.price, 100);
    assert.equal(plain.weight, 1);

    const kilo = await priceWithAttributesAsync({
      productId: product.id, chosenValueIds: [added.values[1].id],
    });
    assert.equal(kilo.price, 140, 'the price changed by the adjustment');
    assert.equal(kilo.weight, 1.5, 'and so did the weight');

    const percentage = await priceWithAttributesAsync({
      productId: product.id, chosenValueIds: [added.values[2].id],
    });
    assert.equal(percentage.price, 110, 'a percentage adjustment is of the base price');
    assert.equal(percentage.weight, 5);
  });

  test('AC-CAT-004-01-03', async () => {
    // "attribute and option names have localized values ... when a shopper views the product in
    //  another language, the localized names are shown"
    const mark = (n += 1);
    const attribute = await saveSpecificationAttributeAsync({
      name: `Origin ${mark}`,
      localizedNames: { 2: `Asili ${mark}` },
      options: [{ name: 'Malawi', localizedNames: { 2: 'Malawi (sw)' } }],
      actor: 'admin@example.com',
    });
    const product = await productAsync('Localised specs');
    await setProductSpecificationAsync({
      productId: product.id,
      specificationAttributeId: attribute.attribute.id,
      optionId: attribute.options[0].id,
    });
    const inDefault = await productSpecificationsAsync({ productId: product.id });
    assert.equal(inDefault.specifications[0].name, attribute.attribute.name);
    assert.equal(inDefault.specifications[0].value, 'Malawi');

    const inSwahili = await productSpecificationsAsync({ productId: product.id, languageId: 2 });
    assert.equal(inSwahili.specifications[0].name, `Asili ${mark}`, 'the attribute name in that language');
    assert.equal(inSwahili.specifications[0].value, 'Malawi (sw)', 'and the option name');

    const inFrench = await productSpecificationsAsync({ productId: product.id, languageId: 4 });
    assert.equal(inFrench.specifications[0].name, attribute.attribute.name,
      'a language with no value falls back to the default');
  });

  test('AC-CAT-004-02-01', async () => {
    // "specification attributes "Fragile" (option) and "Handling notes" (custom text) exist ...
    //  when a seller sets them on a product, they are stored on the product, shown on the product
    //  page and passed to shipping documents through LOG (attribute names configured per client)"
    const mark = (n += 1);
    const fragile = await saveSpecificationAttributeAsync({
      name: `Fragile ${mark}`, options: ['yes', 'no'], actor: 'admin@example.com',
    });
    const notes = await saveSpecificationAttributeAsync({
      name: `Handling notes ${mark}`, actor: 'admin@example.com',
    });
    const product = await productAsync('Fragile goods');
    await setProductSpecificationAsync({
      productId: product.id,
      specificationAttributeId: fragile.attribute.id,
      optionId: fragile.options[0].id,
      showOnProductPage: true,
    });
    await setProductSpecificationAsync({
      productId: product.id,
      specificationAttributeId: notes.attribute.id,
      customValue: 'Keep upright and dry.',
      showOnProductPage: true,
    });
    const page = await productSpecificationsAsync({ productId: product.id });
    assert.ok(page.specifications.some((s) => s.value === 'yes'), 'shown on the product page');
    assert.ok(page.specifications.some((s) => s.value === 'Keep upright and dry.'));

    const withoutNames = await handlingForShippingAsync({ productId: product.id });
    assert.equal(withoutNames.namesStated, false);
    assert.match(withoutNames.note, /configured per client/);

    const forShipping = await handlingForShippingAsync({
      productId: product.id,
      fragileAttributeName: fragile.attribute.name,
      handlingAttributeName: notes.attribute.name,
    });
    assert.equal(forShipping.fragile, 'yes');
    assert.equal(forShipping.handlingNotes, 'Keep upright and dry.');
    assert.match(forShipping.passedTo, /PRD-LOG/);
  });
});

/* ====================================================== PRD-CAT-005 the schema ======= */

describe('PRD-CAT-005 what each category asks for', () => {
  test('AC-CAT-005-01-01', async () => {
    // "a category schema marks specification attribute A and field F as required for category C
    //  ... a listing in C without A or F is refused with Cat.MandatoryFieldMissing naming A and F"
    const attribute = await saveSpecificationAttributeAsync({
      name: `Grade required ${n += 1}`, options: ['A', 'B'], actor: 'admin@example.com',
    });
    const category = await categoryAsync('Schema category');
    const draft = await saveSchemaAsync({
      categoryId: category.id,
      requiredSpecificationAttributeIds: [attribute.attribute.id],
      requiredFields: ['gtin'],
      customer: await adminAsync(),
    });
    assert.equal(draft.ok, true, draft.message);
    assert.equal(draft.messageKey, 'Cat.SchemaChangePending');
    assert.equal(draft.inForce, false, 'a draft has no effect yet');
    const approved = await decideSchemaVersionAsync({
      versionId: draft.version.id, decision: 'approve', customer: await secondAdminAsync(),
    });
    assert.equal(approved.ok, true, approved.message);

    const product = await productAsync('Missing the schema', { categoryIds: [category.id] });
    const gaps = await schemaGapsAsync({
      product: await repository('Product').getByIdAsync(Number(product.id)),
    });
    assert.equal(gaps.ok, false);
    assert.equal(gaps.messageKey, 'Cat.MandatoryFieldMissing');
    assert.ok(gaps.missing.includes(attribute.attribute.name), 'the attribute is named');
    assert.ok(gaps.missing.includes('gtin'), 'and so is the field');

    // the CAT-002 host asks this through the provider, so the same answer reaches every path
    const mandatory = await mandatoryFieldsAsync({
      product: await repository('Product').getByIdAsync(Number(product.id)),
    });
    assert.ok(mandatory.fromSchemas.includes('gtin'));
    assert.ok(providers('IC-CAT-04')
      .some((p) => p.feature === 'PRD-CAT-005' && p.kind === 'mandatory-fields'),
    'the category schemas answer the product host as one of its providers');
  });

  test('AC-CAT-005-01-02', async () => {
    // "category C has a required attribute and subcategory D has none of its own ... the
    //  requirement of C applies to D (inheritance)"
    const attribute = await saveSpecificationAttributeAsync({
      name: `Inherited grade ${n += 1}`, options: ['A'], actor: 'admin@example.com',
    });
    const parent = await categoryAsync('Parent schema');
    const child = await saveCategoryAsync({
      name: `Child of ${parent.name}`, parentCategoryId: parent.id, customer: await adminAsync(),
    });
    const draft = await saveSchemaAsync({
      categoryId: parent.id,
      requiredSpecificationAttributeIds: [attribute.attribute.id],
      inheritToSubcategories: true,
      customer: await adminAsync(),
    });
    await decideSchemaVersionAsync({
      versionId: draft.version.id, decision: 'approve', customer: await secondAdminAsync(),
    });

    const inForce = await schemaInForceAsync({ categoryId: child.category.id });
    assert.ok(inForce.schema, 'the child has a schema');
    assert.equal(inForce.inheritedFrom, parent.name, 'inherited from its parent');
    const product = await productAsync('In the child', { categoryIds: [child.category.id] });
    const gaps = await schemaGapsAsync({
      product: await repository('Product').getByIdAsync(Number(product.id)),
    });
    assert.ok(gaps.missing.includes(attribute.attribute.name), 'and the requirement applies to it');
  });

  test('AC-CAT-005-01-03', async () => {
    // "a listing belongs to two categories with different schemas ... the union of both required
    //  sets is checked"
    const first = await saveSpecificationAttributeAsync({
      name: `Union one ${n += 1}`, options: ['x'], actor: 'admin@example.com',
    });
    const second = await saveSpecificationAttributeAsync({
      name: `Union two ${n}`, options: ['y'], actor: 'admin@example.com',
    });
    const categoryA = await categoryAsync('Union A');
    const categoryB = await categoryAsync('Union B');
    for (const [category, attribute] of [[categoryA, first], [categoryB, second]]) {
      // eslint-disable-next-line no-await-in-loop
      const draft = await saveSchemaAsync({
        categoryId: category.id,
        requiredSpecificationAttributeIds: [attribute.attribute.id],
        customer: await adminAsync(),
      });
      // eslint-disable-next-line no-await-in-loop
      await decideSchemaVersionAsync({
        versionId: draft.version.id, decision: 'approve', customer: await secondAdminAsync(),
      });
    }
    const product = await productAsync('In both', { categoryIds: [categoryA.id, categoryB.id] });
    const gaps = await schemaGapsAsync({
      product: await repository('Product').getByIdAsync(Number(product.id)),
    });
    assert.ok(gaps.missing.includes(first.attribute.name));
    assert.ok(gaps.missing.includes(second.attribute.name), 'both sets are checked');
    assert.equal(gaps.schemas.length, 2);
  });

  test('AC-CAT-005-02-01', async () => {
    // "a listing has all required fields but a picture smaller than the configured minimum pixel
    //  size ... a warning with message Cat.ImageQualityLow is shown and the submission is allowed"
    const product = await productAsync('Small picture', { stockQuantity: 5 });
    const picture = await addPictureAsync({
      productId: product.id,
      fileName: 'small.jpg',
      contentType: 'image/jpeg',
      bytes: jpegBytes('small'),
      widthPixels: 100,
      heightPixels: 100,
      customer: await catalogueAsync(),
    });
    assert.equal(picture.ok, true, picture.message);

    const checked = await withSettingsAsync({ 'cat.quality.minimumimagepixels': 250000 }, () => qualityCheckAsync({
      productId: product.id,
    }));
    assert.equal(checked.maySubmit, true, 'a small picture does not block the submission');
    assert.equal(checked.warningsOnly, true);
    assert.equal(checked.warnings[0].messageKey, 'Cat.ImageQualityLow');
    assert.match(checked.warnings[0].message, /smaller than recommended/);
    assert.equal(checked.rule, 'BR-CAT-010');
    assert.equal(checked.minimumImagePixels, 250000);
  });

  test('AC-CAT-005-02-02', async () => {
    // "required fields are missing ... when the seller opens the quality check, every missing field
    //  is listed before submission, with message Cat.MandatoryFieldMissing"
    const attribute = await saveSpecificationAttributeAsync({
      name: `Quality grade ${n += 1}`, options: ['A'], actor: 'admin@example.com',
    });
    const category = await categoryAsync('Quality category');
    const draft = await saveSchemaAsync({
      categoryId: category.id,
      requiredSpecificationAttributeIds: [attribute.attribute.id],
      customer: await adminAsync(),
    });
    await decideSchemaVersionAsync({
      versionId: draft.version.id, decision: 'approve', customer: await secondAdminAsync(),
    });
    const product = await insertProductAsync({
      product: { name: `Needs work ${n}`, categoryIds: [category.id], manageInventoryMethod: 1 },
      customer: await catalogueAsync(),
    });
    const checked = await qualityCheckAsync({ productId: product.product.id });
    assert.equal(checked.maySubmit, false);
    assert.equal(checked.messageKey, 'Cat.MandatoryFieldMissing');
    assert.ok(checked.missing.includes('full description'));
    assert.ok(checked.missing.includes('price'));
    assert.ok(checked.missing.includes('stock quantity'));
    assert.ok(checked.missing.includes('at least one picture'));
    assert.ok(checked.missing.includes(attribute.attribute.name), 'and what the category asks for');
  });

  test('AC-CAT-005-03-01', async () => {
    // "a user with Misc.Catalogue.Schema.CreateEditDelete changes a schema ... it is stored as a
    //  draft version with message Cat.SchemaChangePending and has no effect until a different user
    //  with Misc.Catalogue.Schema.Approve approves it (SM-CAT-10)"
    const category = await categoryAsync('Second person');
    const author = await adminAsync();
    const draft = await saveSchemaAsync({
      categoryId: category.id, requiredFields: ['gtin'], customer: author,
    });
    assert.equal(draft.version.status, SCHEMA_STATE.Draft);
    assert.equal(draft.message, 'This change is waiting for approval.');
    const inForceBefore = await schemaInForceAsync({ categoryId: category.id });
    assert.equal(inForceBefore.schema, null, 'nothing is in force yet');

    const bySameUser = await decideSchemaVersionAsync({
      versionId: draft.version.id, decision: 'approve', customer: author,
    });
    assert.equal(bySameUser.ok, false);
    assert.match(bySameUser.message, /someone other than the person who made it/);
    assert.equal(bySameUser.nothingChanged, true);

    const seller = await createCustomerAsync({
      email: `cat-b-seller-${n += 1}@example.com`, firstName: 'No', lastName: 'Rights', roles: ['Registered'], phone: `+2659962${1000 + n}`,
    });
    const byNobody = await decideSchemaVersionAsync({
      versionId: draft.version.id, decision: 'approve', customer: seller,
    });
    assert.equal(byNobody.denied, true);
    assert.equal(byNobody.permission, 'Misc.Catalogue.Schema.Approve');

    const approved = await decideSchemaVersionAsync({
      versionId: draft.version.id, decision: 'approve', customer: await secondAdminAsync(),
    });
    assert.equal(approved.ok, true, approved.message);
    assert.equal(approved.version.status, SCHEMA_STATE.Approved);
    assert.match(approved.appliesTo, /submissions made from now on/);
    const inForceAfter = await schemaInForceAsync({ categoryId: category.id });
    assert.ok(inForceAfter.schema, 'and now it applies');
    assert.ok(SM_CAT_10.some((t) => t.to.includes(SCHEMA_STATE.Approved)));
  });

  test('AC-CAT-005-03-02', async () => {
    // "a schema version is approved ... listings already published in the category that miss a new
    //  required field stay published and are listed in a "schema gaps" view for their owners"
    const attribute = await saveSpecificationAttributeAsync({
      name: `New requirement ${n += 1}`, options: ['A'], actor: 'admin@example.com',
    });
    const category = await categoryAsync('Gap category');
    const product = await productAsync('Already on sale', { categoryIds: [category.id] });
    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(Number(product.id)), published: true,
    });
    const draft = await saveSchemaAsync({
      categoryId: category.id,
      requiredSpecificationAttributeIds: [attribute.attribute.id],
      customer: await adminAsync(),
    });
    await decideSchemaVersionAsync({
      versionId: draft.version.id, decision: 'approve', customer: await secondAdminAsync(),
    });

    const stillOnSale = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(stillOnSale.published, true, 'the listing stays on sale');
    const view = await schemaGapsViewAsync({});
    const row = view.gaps.find((g) => Number(g.productId) === Number(product.id));
    assert.ok(row, 'and it is listed for its owner');
    assert.ok(row.missing.includes(attribute.attribute.name));
    assert.equal(row.stillPublished, true);
    assert.equal(view.unpublished, 0);
    assert.match(view.note, /at its next submission/);
  });

  test('AC-CAT-005-03-03', async () => {
    // "a schema version is approved or rejected ... who, when and the old and new required sets
    //  are audited (AUD-CAT-003)"
    const attribute = await saveSpecificationAttributeAsync({
      name: `Audited requirement ${n += 1}`, options: ['A'], actor: 'admin@example.com',
    });
    const category = await categoryAsync('Audited schema');
    const first = await saveSchemaAsync({
      categoryId: category.id, requiredFields: ['gtin'], customer: await adminAsync(),
    });
    await decideSchemaVersionAsync({
      versionId: first.version.id, decision: 'approve', customer: await secondAdminAsync(),
    });
    const second = await saveSchemaAsync({
      categoryId: category.id,
      requiredFields: ['gtin', 'shortDescription'],
      requiredSpecificationAttributeIds: [attribute.attribute.id],
      customer: await adminAsync(),
    });
    const decided = await decideSchemaVersionAsync({
      versionId: second.version.id, decision: 'approve', customer: await secondAdminAsync(),
    });
    assert.equal(decided.ok, true);
    const trail = await auditTrailAsync({ entity: 'CategorySchemaVersion', entityId: second.version.id });
    const entry = trail.find((e) => e.event === 'AUD-CAT-003');
    assert.ok(entry, 'the decision is audited');
    assert.deepEqual(entry.before.requiredFields, ['gtin'], 'with the old required set');
    assert.deepEqual(entry.after.requiredFields, ['gtin', 'shortDescription'], 'and the new one');
    assert.equal(entry.after.decidedBy, 'config.approver@example.com');
    assert.ok(entry.after.decidedOnUtc, 'and when');

    const rejected = await saveSchemaAsync({
      categoryId: category.id, requiredFields: ['metaTitle'], customer: await adminAsync(),
    });
    const refused = await decideSchemaVersionAsync({
      versionId: rejected.version.id, decision: 'reject', customer: await secondAdminAsync(),
    });
    assert.equal(refused.version.status, SCHEMA_STATE.Rejected);
    const refusedTrail = await auditTrailAsync({
      entity: 'CategorySchemaVersion', entityId: rejected.version.id,
    });
    assert.ok(refusedTrail.some((e) => e.event === 'AUD-CAT-003' && e.after?.status === SCHEMA_STATE.Rejected));
  });
});

/* ====================================================== PRD-CAT-016 the media ======== */

describe('PRD-CAT-016 what a shopper can see of a product', () => {
  test('AC-CAT-016-01-01', async () => {
    // "a product has several pictures and a video ... the pictures are shown in display order with
    //  thumbnails and the video is embedded with the mediasettings.videoiframe* values (native)"
    const product = await productAsync('Three pictures');
    for (const label of ['front', 'side', 'back']) {
      // eslint-disable-next-line no-await-in-loop
      const added = await addPictureAsync({
        productId: product.id,
        fileName: `${label}.jpg`,
        contentType: 'image/jpeg',
        bytes: jpegBytes(label),
        widthPixels: 800,
        heightPixels: 600,
        customer: await catalogueAsync(),
      });
      assert.equal(added.ok, true, added.message);
    }
    const video = await addVideoAsync({
      productId: product.id,
      embedHtml: '<iframe src="https://videos.example.com/embed/abc"></iframe>',
    });
    assert.equal(video.ok, true);

    const shown = await withSettingsAsync({
      'mediasettings.videoiframewidth': 300, 'mediasettings.videoiframeheight': 220,
    }, () => productMediaAsync({ productId: product.id }));
    assert.deepEqual(shown.pictures.map((p) => p.filename), ['front.jpg', 'side.jpg', 'back.jpg']);
    assert.deepEqual(shown.pictures.map((p) => p.displayOrder), [0, 1, 2], 'in display order');
    assert.equal(shown.thumbnails, 3, 'with a thumbnail each');
    assert.equal(shown.orderedBy, 'DisplayOrder');
    assert.equal(shown.videos.length, 1);
    assert.equal(shown.videos[0].width, 300, 'the native iframe width');
    assert.equal(shown.videos[0].height, 220);
  });

  test('AC-CAT-016-01-02', async () => {
    // "mediasettings.defaultpicturezoomenabled is on ... the full-size picture opens over the page
    //  (native picture zoom)"
    const product = await productAsync('Zoomable');
    await addPictureAsync({
      productId: product.id,
      fileName: 'zoom.jpg',
      contentType: 'image/jpeg',
      bytes: jpegBytes('zoom'),
      widthPixels: 1200,
      heightPixels: 1200,
      customer: await catalogueAsync(),
    });
    const on = await withSettingsAsync({ 'mediasettings.defaultpicturezoomenabled': true }, () => productMediaAsync({ productId: product.id }));
    assert.equal(on.zoomEnabled, true, 'the picture opens over the page');
    assert.equal(on.zoomSettingStated, true);

    const off = await withSettingsAsync({ 'mediasettings.defaultpicturezoomenabled': false }, () => productMediaAsync({ productId: product.id }));
    assert.equal(off.zoomEnabled, false, 'and does not when the setting is off');
  });

  test('AC-CAT-016-01-03', async () => {
    // "a 360-degree image set is attached to a product ... the images rotate in sequence in a
    //  viewer below the main picture (widget zone productdetails_after_pictures)"
    const product = await productAsync('Spinning');
    const pictureIds = [];
    for (const frame of [1, 2, 3, 4]) {
      // eslint-disable-next-line no-await-in-loop
      const added = await addPictureAsync({
        productId: product.id,
        fileName: `frame-${frame}.jpg`,
        contentType: 'image/jpeg',
        bytes: jpegBytes(`frame ${frame}`),
        customer: await catalogueAsync(),
      });
      pictureIds.push(added.picture.id);
    }
    const tooFew = await save360SetAsync({ productId: product.id, pictureIds: [pictureIds[0]] });
    assert.equal(tooFew.ok, false, 'one picture is not a 360-degree view');

    const set = await save360SetAsync({ productId: product.id, pictureIds });
    assert.equal(set.ok, true);
    assert.equal(set.widgetZone, 'productdetails_after_pictures', 'below the main picture');
    const shown = await productMediaAsync({ productId: product.id });
    assert.equal(shown.spin.frames, 4, 'the images rotate in sequence');
    assert.deepEqual(shown.spin.pictureIds.map(Number), pictureIds.map(Number));
    assert.equal(shown.spin.widgetZone, 'productdetails_after_pictures');
  });

  test('AC-CAT-016-01-04', async () => {
    // "a PDF brochure is attached to a product ... a download link with the brochure title is
    //  shown"
    const product = await productAsync('With a brochure');
    const added = await addBrochureAsync({
      productId: product.id,
      title: 'Grading and storage guide',
      fileName: 'guide.pdf',
      contentType: 'application/pdf',
      bytes: pdfBytes('guide'),
      customer: await catalogueAsync(),
    });
    assert.equal(added.ok, true, added.message);
    assert.equal(added.downloadCreated, true);
    const shown = await productMediaAsync({ productId: product.id });
    assert.equal(shown.brochures.length, 1);
    assert.equal(shown.brochures[0].title, 'Grading and storage guide', 'the link carries the title');
    assert.equal(Number(shown.brochures[0].downloadId), Number(added.download.id));
  });

  test('AC-CAT-016-01-05', async () => {
    // "a 3D model file (.glb only, up to MediaSettings.Object3dUploadSizeLimit MB) is uploaded on
    //  the product edit page by a user holding Catalog.ProductsCreateEditDelete, with a preview
    //  picture and alt text ... the native 3D viewer shows the model with the camera control, zoom,
    //  auto-rotate and lazy-loading options set in MediaSettings.* ; one 3D object per product"
    const product = await productAsync('With a model');
    const preview = await addPictureAsync({
      productId: product.id,
      fileName: 'preview.jpg',
      contentType: 'image/jpeg',
      bytes: jpegBytes('preview'),
      customer: await catalogueAsync(),
    });
    const notGlb = await save3dObjectAsync({
      productId: product.id,
      fileName: 'model.obj',
      contentType: 'application/octet-stream',
      bytes: glbBytes(),
      customer: await catalogueAsync(),
    });
    assert.equal(notGlb.ok, false, 'only .glb is accepted');
    assert.equal(notGlb.messageKey, 'Adm.UploadTypeNotAllowed');

    const saved = await save3dObjectAsync({
      productId: product.id,
      fileName: 'tea-chest.glb',
      contentType: 'model/gltf-binary',
      bytes: glbBytes(),
      previewPictureId: preview.picture.id,
      altText: 'A tea chest, turnable',
      customer: await catalogueAsync(),
    });
    assert.equal(saved.ok, true, saved.message);

    const again = await save3dObjectAsync({
      productId: product.id,
      fileName: 'tea-chest-2.glb',
      contentType: 'model/gltf-binary',
      bytes: glbBytes(),
      previewPictureId: preview.picture.id,
      altText: 'A tea chest, turnable',
      customer: await catalogueAsync(),
    });
    assert.equal(again.replaced, true, 'one 3D object per product');

    const shown = await withSettingsAsync({
      'mediasettings.object3dcameracontrolenabled': true,
      'mediasettings.object3dzoomenabled': true,
      'mediasettings.object3dautorotateenabled': false,
      'mediasettings.object3dlazyloadingenabled': true,
    }, () => productMediaAsync({ productId: product.id }));
    assert.equal(shown.object3d.fileName, 'tea-chest-2.glb');
    assert.equal(Number(shown.object3d.previewPictureId), Number(preview.picture.id));
    assert.equal(shown.object3d.altText, 'A tea chest, turnable');
    assert.deepEqual(shown.object3d.viewer, {
      cameraControl: true, zoom: true, autoRotate: false, lazyLoading: true,
    }, 'the viewer follows the native settings');
    const objects = await repository('Product3dObject')
      .getAllAsync((o) => Number(o.productId) === Number(product.id));
    assert.equal(objects.length, 1, 'and there is only ever one');
  });

  test('AC-CAT-016-02-01', async () => {
    // "mediasettings.maximumimagesize is set ... an image larger than that pixel size is resized to
    //  the maximum (native ValidatePictureAsync); file type and byte size limits are the ADM-008
    //  policy (BR-CAT-003)"
    const product = await productAsync('Large picture');
    const staff = await catalogueAsync();
    const resized = await withSettingsAsync({ 'mediasettings.maximumimagesize': 1280 }, () => addPictureAsync({
      productId: product.id,
      fileName: 'huge.jpg',
      contentType: 'image/jpeg',
      bytes: jpegBytes('huge'),
      widthPixels: 4000,
      heightPixels: 3000,
      customer: staff,
    }));
    assert.equal(resized.ok, true, resized.message);
    assert.equal(resized.refusedForSize, false, 'nopCommerce resizes rather than refuses');
    assert.equal(resized.resized, true);
    assert.equal(resized.picture.widthPixels, 1280, 'to the maximum');
    assert.equal(resized.picture.heightPixels, 960, 'keeping the proportions');
    assert.equal(resized.maximumImageSize, 1280);

    const wrongType = await addPictureAsync({
      productId: product.id,
      fileName: 'drawing.svg',
      contentType: 'image/svg+xml',
      bytes: Buffer.from('<svg/>', 'utf8'),
      customer: await catalogueAsync(),
    });
    assert.equal(wrongType.ok, false, 'the type limit is the ADM-008 policy');
    assert.equal(wrongType.owner, 'PRD-ADM-008');
    assert.equal(wrongType.rule, 'BR-CAT-003');
    assert.equal(wrongType.pictureCreated, false);
  });

  test('AC-CAT-016-02-02', async () => {
    // "a brochure file is not in the allowed types or is above the size limit of the ADM-008
    //  context admin download ... it is refused with message Adm.UploadTypeNotAllowed or
    //  Adm.UploadTooLarge and no Download record is created (BR-CAT-003)"
    const product = await productAsync('Bad brochure');
    const before = (await repository('Download').getAllAsync()).length;
    const wrongType = await addBrochureAsync({
      productId: product.id,
      title: 'An executable',
      fileName: 'setup.exe',
      contentType: 'application/octet-stream',
      bytes: Buffer.from('MZ junk', 'utf8'),
      customer: await catalogueAsync(),
    });
    assert.equal(wrongType.ok, false);
    assert.equal(wrongType.messageKey, 'Adm.UploadTypeNotAllowed');
    assert.equal(wrongType.downloadCreated, false);

    const tooLarge = await addBrochureAsync({
      productId: product.id,
      title: 'An enormous guide',
      fileName: 'enormous.pdf',
      contentType: 'application/pdf',
      bytes: Buffer.concat([pdfBytes('big'), Buffer.alloc(21 * 1024 * 1024, 0x20)]),
      customer: await catalogueAsync(),
    });
    assert.equal(tooLarge.ok, false);
    assert.equal(tooLarge.messageKey, 'Adm.UploadTooLarge');
    assert.equal(tooLarge.downloadCreated, false);
    assert.equal(tooLarge.owner, 'PRD-ADM-008');

    const after = (await repository('Download').getAllAsync()).length;
    assert.equal(after, before, 'and no Download record is written either time');
    const brochures = await repository('ProductBrochure')
      .getAllAsync((b) => Number(b.productId) === Number(product.id));
    assert.equal(brochures.length, 0);
  });

  test('AC-CAT-016-02-03', async () => {
    // "a seller is signed in to the admin area as a vendor ... the upload is accepted only when
    //  VendorSettings.AllowVendorsToUpload3dObjects is on and the product belongs to the seller
    //  (native); the ADM-008 upload policy also applies to this upload action (context admin 3D
    //  object, BR-CAT-003)"
    const vendors = await repository('Vendor').getAllAsync(() => true);
    const seller = await createCustomerAsync({
      email: `cat-b-vendor-${n += 1}@example.com`,
      firstName: 'Tea',
      lastName: 'Seller',
      roles: ['Vendors'],
      phone: `+2547741${1000 + n}`,
      vendorId: vendors[0].id,
    });
    const own = await insertProductAsync({
      product: { name: `Seller model ${n}`, price: 50, fullDescription: 'Theirs.' },
      customer: seller,
    });
    assert.equal(Number(own.product.vendorId), Number(vendors[0].id));
    const someoneElses = await productAsync('Not the seller\'s');

    const off = await withSettingsAsync({ 'vendorsettings.allowvendorstoupload3dobjects': false }, () => save3dObjectAsync({
      productId: own.product.id,
      fileName: 'seller.glb',
      contentType: 'model/gltf-binary',
      bytes: glbBytes(),
      customer: seller,
    }));
    assert.equal(off.ok, false, 'not while the vendor setting is off');
    assert.equal(off.setting, 'vendorsettings.allowvendorstoupload3dobjects');

    await withSettingsAsync({ 'vendorsettings.allowvendorstoupload3dobjects': true }, async () => {
      const foreign = await save3dObjectAsync({
        productId: someoneElses.id,
        fileName: 'seller.glb',
        contentType: 'model/gltf-binary',
        bytes: glbBytes(),
        customer: seller,
      });
      assert.equal(foreign.denied, true, 'and not on another seller\'s product');

      const wrongType = await save3dObjectAsync({
        productId: own.product.id,
        fileName: 'seller.stl',
        contentType: 'application/octet-stream',
        bytes: glbBytes(),
        customer: seller,
      });
      assert.equal(wrongType.refusedByUploadPolicy, true,
        'the ADM-008 policy applies to this action too');
      assert.equal(wrongType.rule, 'BR-CAT-003');

      const accepted = await save3dObjectAsync({
        productId: own.product.id,
        fileName: 'seller.glb',
        contentType: 'model/gltf-binary',
        bytes: glbBytes(),
        customer: seller,
      });
      assert.equal(accepted.ok, true, accepted.message);
      assert.equal(accepted.objectCreated, true);
    });
  });
});

/* ====================================================== PRD-CAT-017 the languages ==== */

describe('PRD-CAT-017 the product in the shopper\'s language', () => {
  test('AC-CAT-017-01-01', async () => {
    // "the languages Kiswahili, English, French, Arabic, Russian and Mandarin are installed and
    //  published (PLT-009) ... a localized tab for name, short description, full description and
    //  SEO fields exists for each of the six languages"
    const wanted = [
      ['English', 'en-GB'], ['Kiswahili', 'sw-KE'], ['French', 'fr-FR'],
      ['Arabic', 'ar-AE'], ['Russian', 'ru-RU'], ['Mandarin', 'zh-CN'],
    ];
    // The given of this AC is the state PLT-009 leaves: all six installed and published. This
    // suite boots the Malawi Post pack, whose pack installs two, so the test installs and
    // publishes the rest the way PLT-009 does, and puts them back afterwards.
    const added = [];
    const unpublished = [];
    for (const [name, culture] of wanted) {
      // eslint-disable-next-line no-await-in-loop
      const existing = await repository('Language').getOneAsync((l) => l.name === name);
      if (!existing) {
        // eslint-disable-next-line no-await-in-loop
        added.push(await repository('Language').insertAsync({
          name, culture, rtl: culture.startsWith('ar'), published: true, limitedToStores: [],
        }));
      } else if (existing.published === false) {
        unpublished.push(existing);
        // eslint-disable-next-line no-await-in-loop
        await repository('Language').updateAsync({ ...existing, published: true });
      }
    }
    try {
      const product = await productAsync('Six languages');
      const tabs = await localizedTabsAsync({ productId: product.id });
      assert.equal(tabs.ok, true);
      for (const [name] of wanted) {
        const tab = tabs.languages.find((l) => l.name === name);
        assert.ok(tab, `a tab for ${name}`);
        for (const field of ['name', 'shortDescription', 'fullDescription', 'metaTitle', 'metaDescription', 'metaKeywords', 'seName']) {
          assert.ok(field in tab.fields, `${name} has the ${field} field`);
        }
      }
      assert.deepEqual(tabs.fields, LOCALIZED_PRODUCT_FIELDS);
      assert.equal(tabs.native, 'LocalizedProperty');
    } finally {
      for (const language of unpublished) {
        // eslint-disable-next-line no-await-in-loop
        await repository('Language').updateAsync({
          ...await repository('Language').getByIdAsync(Number(language.id)), published: false,
        });
      }
      for (const language of added) {
        // eslint-disable-next-line no-await-in-loop
        await repository('Language').deleteAsync(language);
      }
    }
  });

  test('AC-CAT-017-01-02', async () => {
    // "a localized value exists for the shopper's language ... the localized value is shown; if
    //  empty the default-language value is shown"
    const product = await productAsync('Falls back');
    const saved = await saveLocalizedProductAsync({
      productId: product.id,
      languageId: 2,
      values: { name: 'Chai ya KTDA', fullDescription: '' },
    });
    assert.equal(saved.ok, true, saved.message);

    const inSwahili = await localizedProductAsync({ productId: product.id, languageId: 2 });
    assert.equal(inSwahili.product.name, 'Chai ya KTDA', 'the localized value is shown');
    assert.equal(inSwahili.product.fullDescription, 'Made with care.',
      'and an empty field falls back to the default language');
    assert.ok(inSwahili.fellBackToDefault.includes('fullDescription'));

    const inFrench = await localizedProductAsync({ productId: product.id, languageId: 3 });
    assert.equal(inFrench.product.name, product.name, 'a language with no values falls back too');
  });

  test('AC-CAT-017-02-01', async () => {
    // "translationsettings.allowpretranslate is on and a translation service key is entered ... the
    //  empty localized fields are filled from the source language and the listing is marked for
    //  review before publication (AI-001 owns review)"
    const product = await productAsync('To be translated');
    const translator = {
      translateAsync: async ({ text, to }) => ({ text: `(${to}) ${text}` }),
    };
    const off = await withSettingsAsync({
      'translationsettings.allowpretranslate': false,
      'translationsettings.servicekeyentered': true,
    }, () => preTranslateAsync({ productId: product.id, languageId: 2, translator }));
    assert.equal(off.refused, true, 'not while pre-translation is off');
    assert.equal(off.setting, 'translationsettings.allowpretranslate');

    const noKey = await withSettingsAsync({
      'translationsettings.allowpretranslate': true,
      'translationsettings.servicekeyentered': false,
    }, () => preTranslateAsync({ productId: product.id, languageId: 2, translator }));
    assert.equal(noKey.keyRequired, true, 'and not without a service key');

    const done = await withSettingsAsync({
      'translationsettings.allowpretranslate': true,
      'translationsettings.servicekeyentered': true,
    }, () => preTranslateAsync({ productId: product.id, languageId: 2, translator }));
    assert.equal(done.ok, true, done.message);
    assert.ok(done.filled.includes('name'));
    assert.ok(done.filled.includes('fullDescription'));
    const inSwahili = await localizedProductAsync({ productId: product.id, languageId: 2 });
    assert.equal(inSwahili.product.name, `(2) ${product.name}`, 'filled from the source language');
    assert.equal(done.markedForReview, true, 'and the listing is marked for review');
    assert.equal(done.reviewOwner, 'PRD-AI-001');
    const stored = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(stored.translationNeedsReview, true);
  });

  test('AC-CAT-017-02-02', async () => {
    // "artificialintelligencesettings.allowproductdescriptiongeneration is on ... a generated text
    //  is offered for editing and is saved only when staff save the product"
    const product = await productAsync('Needs words');
    const off = await withSettingsAsync({
      'artificialintelligencesettings.allowproductdescriptiongeneration': false,
    }, () => generateDescriptionAsync({ productId: product.id }));
    assert.equal(off.refused, true);
    assert.equal(off.setting, 'artificialintelligencesettings.allowproductdescriptiongeneration');

    const generator = { describeAsync: async ({ product: p }) => ({ text: `${p.name}: strong and bright.` }) };
    const offered = await withSettingsAsync({
      'artificialintelligencesettings.allowproductdescriptiongeneration': true,
    }, () => generateDescriptionAsync({ productId: product.id, generator }));
    assert.equal(offered.ok, true);
    assert.equal(offered.suggestion, `${product.name}: strong and bright.`);
    assert.equal(offered.offeredForEditing, true);
    assert.equal(offered.saved, false, 'nothing is saved until staff save the product');
    const stored = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(stored.fullDescription, 'Made with care.', 'the stored description is untouched');

    const onSave = await updateProductAsync({
      product: product.id,
      changes: { fullDescription: offered.suggestion },
      customer: await catalogueAsync(),
    });
    assert.equal(onSave.ok, true, onSave.message);
    const afterSave = await repository('Product').getByIdAsync(Number(product.id));
    assert.equal(afterSave.fullDescription, offered.suggestion, 'and is saved when they do');
  });
});

/* ====================================================== PRD-CAT-032 the audit log ==== */

describe('PRD-CAT-032 who looked and who changed what', () => {
  test('AC-CAT-032-01-01', async () => {
    // "SEC-004 records changes with old and new values ... when a user with
    //  Misc.Catalogue.Audit.View opens a listing's audit tab, then all changes, state changes and
    //  approval decisions for that product are listed with time, user, IP address, field, old and
    //  new value"
    const product = await productAsync('Audited listing');
    await updateProductAsync({
      product: product.id,
      changes: { price: 175 },
      customer: await catalogueAsync(),
    });
    const tab = await listingAuditAsync({ productId: product.id, customer: await auditorAsync() });
    assert.equal(tab.ok, true, tab.message);
    assert.ok(tab.entries.length >= 2, 'the creation and the change are both listed');
    const change = tab.entries.find((e) => e.before && 'price' in (e.before ?? {}));
    assert.ok(change, 'the price change is listed');
    assert.equal(change.before.price, 100, 'with the old value');
    assert.equal(change.after.price, 175, 'and the new one');
    assert.equal(change.actor, 'catalogue@example.com', 'and who made it');
    assert.ok(change.at, 'and when');
    assert.match(tab.source, /PRD-SEC-004/);
  });

  test('AC-CAT-032-01-02', async () => {
    // "a staff user opens the product edit page in admin ... a view entry with user, time and IP
    //  address is written (CAT action filter on Admin ProductController.Edit GET) (AUD-CAT-011)"
    const product = await productAsync('Looked at');
    const recorded = await recordListingViewAsync({
      productId: product.id,
      customer: await catalogueAsync(),
      ipAddress: '10.20.30.40',
    });
    assert.equal(recorded.ok, true);
    assert.equal(recorded.event, 'AUD-CAT-011');
    assert.equal(recorded.filter, 'Admin ProductController.Edit [GET]');

    const tab = await listingAuditAsync({ productId: product.id, customer: await auditorAsync() });
    const view = tab.entries.find((e) => e.event === 'AUD-CAT-011');
    assert.ok(view, 'the view is in the listing\'s audit');
    assert.equal(view.actor, 'catalogue@example.com', 'with the user');
    assert.equal(view.ipAddress, '10.20.30.40', 'and the address');
    assert.ok(view.at, 'and the time');
  });

  test('AC-CAT-032-01-03', async () => {
    // "a user lacks Misc.Catalogue.Audit.View ... when they open the audit tab, then access is
    //  denied"
    const product = await productAsync('Private audit');
    const denied = await listingAuditAsync({
      productId: product.id, customer: await catalogueAsync(),
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Misc.Catalogue.Audit.View');
    assert.match(denied.message, /Access denied/);
    assert.equal(denied.entries, undefined, 'and nothing of the trail is returned');
  });
});
