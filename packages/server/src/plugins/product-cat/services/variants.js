// PRD-CAT-006 variants and attribute combinations, PRD-CAT-007 bundles and kits, and
// PRD-CAT-008 product cloning and listing templates.
//
// BR-CAT-016: a bundle is a product whose components are required attribute mappings with one
// preselected AssociatedToProduct value each; the bundle price is the bundle product's price, and
// a seller bundles only its own products.
// BR-CAT-004: a combination SKU is a product code like any other, so a duplicate is refused.
// BR-CAT-005: a copy starts as a draft and is never published by the copy itself.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { resource } from '../../../core/messages.js';
import { getSettingAsync } from '../../../core/settings.js';
import { skuInUseAsync } from './identifiers.js';
import { insertProductAsync, LISTING_STATE, listingStateAsync } from './products.js';

const now = () => new Date().toISOString();
const productRepo = () => repository('Product');
const mappingRepo = () => repository('ProductAttributeMapping');
const valueRepo = () => repository('ProductAttributeValue');
const combinationRepo = () => repository('ProductAttributeCombination');
const templateRepo = () => repository('ListingTemplate');

/** The native value types of a product-attribute value. */
export const VALUE_TYPE = { Simple: 'Simple', AssociatedToProduct: 'AssociatedToProduct' };

/* ============================================== CAT-006 the combinations ========== */

/** AC-CAT-006-01-01: one combination per value set (native GenerateAllAttributeCombinations). */
export async function generateCombinationsAsync({
  productId, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Catalog.ProductsCreateEditDelete' };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const mappings = await mappingRepo().getAllAsync((m) => Number(m.productId) === Number(productId));
  if (mappings.length === 0) {
    return { ok: true, combinations: [], note: 'this product has no attribute to combine' };
  }
  const valuesPerMapping = [];
  for (const mapping of mappings) {
    // eslint-disable-next-line no-await-in-loop
    const values = (await valueRepo().getAllAsync((v) => Number(v.productAttributeMappingId) === Number(mapping.id)))
      .filter((v) => (v.valueType ?? VALUE_TYPE.Simple) === VALUE_TYPE.Simple);
    if (values.length > 0) valuesPerMapping.push(values);
  }
  const sets = valuesPerMapping.reduce(
    (acc, values) => acc.flatMap((chosen) => values.map((v) => [...chosen, v.id])),
    [[]],
  );
  const written = [];
  for (const valueIds of sets) {
    if (valueIds.length === 0) continue;
    // eslint-disable-next-line no-await-in-loop
    const existing = await combinationRepo().getOneAsync((c) => Number(c.productId) === Number(productId)
      && JSON.stringify((c.valueIds ?? []).map(Number).sort()) === JSON.stringify(valueIds.map(Number).sort()));
    if (existing) { written.push(existing); continue; }
    // eslint-disable-next-line no-await-in-loop
    written.push(await combinationRepo().insertAsync({
      productId: Number(productId),
      valueIds: valueIds.map(Number),
      sku: null,
      gtin: null,
      overriddenPrice: null,
      stockQuantity: 0,
      allowOutOfStockOrders: false,
      pictureId: null,
      storeId: Number(storeId),
      createdOnUtc: now(),
    }));
  }
  await auditAsync({
    event: 'AUD-CAT-001',
    area: 'CAT',
    feature: 'PRD-CAT-006',
    entity: 'Product',
    entityId: Number(productId),
    actor: actor ?? customer?.email ?? 'catalogue staff',
    storeId,
    after: { combinations: written.length },
    note: 'all attribute combinations were generated (native)',
  });
  return {
    ok: true, combinations: written, generated: written.length, native: 'GenerateAllAttributeCombinations',
  };
}

export const combinationsAsync = ({ productId }) => combinationRepo()
  .getAllAsync((c) => Number(c.productId) === Number(productId));

/**
 * AC-CAT-006-01-02 and 01-04: a combination carries its own code, price, stock and picture; a code
 * already in use is refused with Cat.SkuDuplicate (BR-CAT-004).
 */
export async function saveCombinationAsync({
  id = null, productId, valueIds = [], sku = null, gtin = null, overriddenPrice = null,
  stockQuantity = 0, allowOutOfStockOrders = false, pictureId = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Catalog.ProductsCreateEditDelete' };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const existing = id ? await combinationRepo().getByIdAsync(Number(id)) : null;
  if (sku && String(sku).trim() !== '') {
    const inUse = await skuInUseAsync({ sku, exceptCombinationId: existing?.id ?? null });
    if (inUse.inUse) {
      return {
        ok: false,
        refused: true,
        messageKey: 'Cat.SkuDuplicate',
        message: resource('Cat.SkuDuplicate'),
        usedBy: inUse.usedBy,
        nothingSaved: true,
        rule: 'BR-CAT-004',
      };
    }
  }
  const row = {
    productId: Number(productId),
    valueIds: valueIds.map(Number),
    sku,
    gtin,
    overriddenPrice: overriddenPrice === null ? null : Number(overriddenPrice),
    stockQuantity: Number(stockQuantity ?? 0),
    allowOutOfStockOrders: allowOutOfStockOrders === true,
    pictureId: pictureId === null ? null : Number(pictureId),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await combinationRepo().updateAsync({ ...existing, ...row })
    : await combinationRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, combination: saved };
}

/** What the product page shows once a shopper has chosen a combination. */
export async function combinationViewAsync({ productId, valueIds = [], storeId = 1 }) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const wanted = valueIds.map(Number).sort();
  const combination = (await combinationsAsync({ productId }))
    .find((c) => JSON.stringify((c.valueIds ?? []).map(Number).sort()) === JSON.stringify(wanted)) ?? null;
  if (!combination) {
    return {
      ok: true,
      combination: null,
      sku: product.sku,
      price: product.price,
      stockQuantity: product.stockQuantity ?? 0,
      pictureId: null,
      note: 'no combination matches that choice, so the product values are shown',
    };
  }
  const pictures = await repository('ProductPicture')
    .getAllAsync((p) => Number(p.productId) === Number(productId));
  return {
    ok: true,
    combination,
    sku: combination.sku ?? product.sku,
    gtin: combination.gtin ?? product.gtin ?? null,
    price: combination.overriddenPrice === null ? product.price : combination.overriddenPrice,
    stockQuantity: combination.stockQuantity ?? 0,
    inStock: Number(combination.stockQuantity ?? 0) > 0 || combination.allowOutOfStockOrders === true,
    pictureId: combination.pictureId ?? pictures[0]?.pictureId ?? null,
    storeId: Number(storeId),
  };
}

/**
 * AC-CAT-006-01-03: a combination with no stock, where backorders are not allowed, is not added to
 * the cart; the native out-of-stock warning is shown.
 */
export async function combinationCartCheckAsync({ productId, valueIds = [], quantity = 1 }) {
  const view = await combinationViewAsync({ productId, valueIds });
  if (view.ok !== true) return view;
  if (!view.combination) {
    return { ok: true, warnings: [], added: true };
  }
  const stock = Number(view.combination.stockQuantity ?? 0);
  if (stock >= Number(quantity) || view.combination.allowOutOfStockOrders === true) {
    return {
      ok: true, warnings: [], added: true, stockQuantity: stock,
    };
  }
  return {
    ok: false,
    added: false,
    warnings: ['ShoppingCart.OutOfStock'],
    nativeWarning: 'ShoppingCart.OutOfStock',
    stockQuantity: stock,
    backordersAllowed: false,
  };
}

/* ============================================== CAT-007 the bundles ============== */

/**
 * AC-CAT-007-01-01 and 01-04: the bundle product and its components. A component of another
 * seller is refused (BR-CAT-016).
 */
export async function saveBundleAsync({
  name, price, components = [], fullDescription = 'A bundle.', customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Catalog.ProductsCreateEditDelete' };
  }
  if (components.length === 0) return { ok: false, message: 'a bundle carries at least one component' };
  for (const component of components) {
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(component.productId));
    if (!product) return { ok: false, message: `product ${component.productId} does not exist` };
    if (customer?.vendorId && Number(product.vendorId) !== Number(customer.vendorId)) {
      return {
        ok: false,
        refused: true,
        message: 'a seller bundles only its own products',
        componentId: product.id,
        nothingCreated: true,
        rule: 'BR-CAT-016',
      };
    }
  }
  const created = await insertProductAsync({
    product: {
      name, price: Number(price), fullDescription, isBundle: true, stockQuantity: 0, manageInventoryMethod: 0,
    },
    customer,
    actor,
    storeId,
    path: 'CAT bundle editor',
  });
  if (created.ok !== true) return created;
  const written = [];
  for (const component of components) {
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(component.productId));
    // eslint-disable-next-line no-await-in-loop
    const attribute = await repository('ProductAttribute').insertAsync({
      name: product.name, localizedNames: {}, createdOnUtc: now(),
    });
    // eslint-disable-next-line no-await-in-loop
    const mapping = await mappingRepo().insertAsync({
      productId: created.product.id,
      productAttributeId: attribute.id,
      isRequired: true,
      attributeControlType: 'ReadonlyCheckboxes',
      displayOrder: written.length,
    });
    // eslint-disable-next-line no-await-in-loop
    const value = await valueRepo().insertAsync({
      productAttributeMappingId: mapping.id,
      name: product.name,
      valueType: VALUE_TYPE.AssociatedToProduct,
      associatedProductId: Number(product.id),
      quantity: Number(component.quantity ?? 1),
      priceAdjustment: 0,
      isPreSelected: true,
      displayOrder: written.length,
    });
    written.push({
      mappingId: mapping.id,
      valueId: value.id,
      productId: product.id,
      name: product.name,
      quantity: Number(component.quantity ?? 1),
    });
  }
  return {
    ok: true,
    bundle: created.product,
    state: created.state,
    components: written,
    price: Number(price),
    rule: 'BR-CAT-016',
  };
}

export async function bundleComponentsAsync({ bundleId }) {
  const mappings = await mappingRepo().getAllAsync((m) => Number(m.productId) === Number(bundleId));
  const components = [];
  for (const mapping of mappings) {
    // eslint-disable-next-line no-await-in-loop
    const values = await valueRepo().getAllAsync((v) => Number(v.productAttributeMappingId) === Number(mapping.id)
      && v.valueType === VALUE_TYPE.AssociatedToProduct);
    for (const value of values) {
      // eslint-disable-next-line no-await-in-loop
      const product = await productRepo().getByIdAsync(Number(value.associatedProductId));
      components.push({
        valueId: value.id,
        productId: value.associatedProductId,
        name: product?.name ?? null,
        quantity: Number(value.quantity ?? 1),
        published: product?.published === true,
        stockQuantity: product?.stockQuantity ?? 0,
        isPreSelected: value.isPreSelected === true,
        priceAdjustment: Number(value.priceAdjustment ?? 0),
      });
    }
  }
  return components;
}

/** AC-CAT-007-02-01: what the shopper sees - the components, not attribute drop-downs. */
export async function bundleViewAsync({ bundleId }) {
  const bundle = await productRepo().getByIdAsync(Number(bundleId));
  if (!bundle) return { ok: false, message: 'no such product' };
  const components = await bundleComponentsAsync({ bundleId });
  const pictures = {};
  for (const component of components) {
    // eslint-disable-next-line no-await-in-loop
    const rows = await repository('ProductPicture')
      .getAllAsync((p) => Number(p.productId) === Number(component.productId));
    pictures[component.productId] = rows[0]?.pictureId ?? null;
  }
  return {
    ok: true,
    isBundle: components.length > 0,
    price: bundle.price,
    components: components.map((c) => ({ ...c, pictureId: pictures[c.productId] ?? null })),
    attributePickersShown: false,
    shownAs: 'the components with their names, quantities and pictures',
  };
}

/**
 * AC-CAT-007-01-02: the stock of each component falls by the bundle quantity times the component
 * quantity (native AdjustInventoryAsync handles AssociatedToProduct values).
 */
export async function adjustBundleInventoryAsync({
  bundleId, quantity = 1, actor = 'system', storeId = 1,
}) {
  const components = await bundleComponentsAsync({ bundleId });
  const adjusted = [];
  for (const component of components) {
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(component.productId));
    if (!product) continue;
    const taken = Number(quantity) * Number(component.quantity);
    // eslint-disable-next-line no-await-in-loop
    const saved = await productRepo().updateAsync({
      ...product, stockQuantity: Number(product.stockQuantity ?? 0) - taken,
    });
    adjusted.push({
      productId: product.id, taken, stockQuantity: saved.stockQuantity,
    });
  }
  return {
    ok: true, adjusted, native: 'ProductService.AdjustInventoryAsync', actor, storeId,
  };
}

/**
 * AC-CAT-007-01-03: a component that is unpublished or out of stock refuses the bundle, with the
 * native associated-product warning and Cat.BundleComponentUnavailable.
 */
export async function bundleCartCheckAsync({ bundleId, quantity = 1 }) {
  const components = await bundleComponentsAsync({ bundleId });
  if (components.length === 0) return { ok: true, warnings: [], added: true };
  const unavailable = [];
  for (const component of components) {
    const needed = Number(quantity) * Number(component.quantity);
    if (component.published !== true) {
      unavailable.push({ productId: component.productId, name: component.name, reason: 'not on sale' });
      continue;
    }
    if (Number(component.stockQuantity) < needed) {
      unavailable.push({
        productId: component.productId, name: component.name, reason: 'not enough stock',
      });
    }
  }
  if (unavailable.length === 0) return { ok: true, warnings: [], added: true };
  return {
    ok: false,
    added: false,
    messageKey: 'Cat.BundleComponentUnavailable',
    message: resource('Cat.BundleComponentUnavailable'),
    nativeWarning: 'ShoppingCart.AssociatedAttributeWarning',
    unavailable,
  };
}

/* ============================================== CAT-008 copies and templates ===== */

/**
 * AC-CAT-008-01-01 and 01-02: the copy carries the source values and pictures, starts as a draft
 * and is not on sale whatever was chosen; a seller copies only its own product.
 */
export async function copyProductAsync({
  productId, name = null, copyImages = true, publishedRequested = false, customer = null,
  actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Catalog.ProductsCreateEditDelete' };
  }
  const source = await productRepo().getByIdAsync(Number(productId));
  if (!source) return { ok: false, message: 'no such product' };
  if (customer?.vendorId && Number(source.vendorId) !== Number(customer.vendorId)) {
    return {
      ok: false,
      denied: true,
      native: true,
      message: 'a seller copies only its own products',
      nothingCreated: true,
    };
  }
  const {
    id, sku, skuGenerated, skuPatternId, published, createdOnUtc, ...values
  } = source;
  const created = await insertProductAsync({
    product: {
      ...values,
      name: name ?? `${source.name} (copy)`,
      published: publishedRequested === true,
    },
    customer,
    actor,
    storeId,
    path: 'CopyProductService',
    source: 'form',
  });
  if (created.ok !== true) return created;
  const copiedPictures = [];
  if (copyImages === true) {
    const links = await repository('ProductPicture')
      .getAllAsync((p) => Number(p.productId) === Number(productId));
    for (const link of links) {
      // eslint-disable-next-line no-await-in-loop
      copiedPictures.push(await repository('ProductPicture').insertAsync({
        productId: created.product.id,
        pictureId: link.pictureId,
        displayOrder: link.displayOrder ?? 0,
      }));
    }
  }
  const state = await listingStateAsync(created.product.id);
  return {
    ok: true,
    copy: created.product,
    state: state?.state ?? LISTING_STATE.Draft,
    published: created.product.published === true,
    publishedRequested: publishedRequested === true,
    pictures: copiedPictures.length,
    native: 'CopyProductService; PostCopyProductEvent',
    rule: 'BR-CAT-005',
  };
}

/** The field set a template keeps (Proposed in the chapter): no code, no stock, no pictures. */
export const TEMPLATE_FIELDS = [
  'shortDescription', 'fullDescription', 'categoryIds', 'taxCategoryId', 'weightKg', 'length',
  'width', 'height', 'isShipEnabled', 'isFreeShipping', 'deliveryDateId', 'manageInventoryMethod',
  'orderMinimumQuantity', 'orderMaximumQuantity', 'price',
];

/** AC-CAT-008-02-01: the template, visible to its seller or to all staff. */
export async function saveTemplateAsync({
  name, productId, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductsCreateEditDelete', customer)) {
    return { ok: false, denied: true, permission: 'Catalog.ProductsCreateEditDelete' };
  }
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  if (customer?.vendorId && Number(product.vendorId) !== Number(customer.vendorId)) {
    return { ok: false, denied: true, message: 'a seller templates only its own products' };
  }
  const values = {};
  for (const field of TEMPLATE_FIELDS) values[field] = product[field] ?? null;
  const attributes = await mappingRepo().getAllAsync((m) => Number(m.productId) === Number(productId));
  const specifications = await repository('ProductSpecificationAttribute')
    .getAllAsync((s) => Number(s.productId) === Number(productId));
  const saved = await templateRepo().insertAsync({
    name,
    fromProductId: Number(productId),
    values,
    attributeIds: attributes.map((a) => a.productAttributeId),
    specifications: specifications.map((s) => ({
      specificationAttributeId: s.specificationAttributeId,
      optionId: s.specificationAttributeOptionId ?? s.optionId ?? null,
      customValue: s.customValue ?? null,
    })),
    vendorId: customer?.vendorId ?? null,
    createdBy: actor ?? customer?.email ?? 'catalogue staff',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    template: saved,
    fields: TEMPLATE_FIELDS,
    excluded: ['sku', 'stockQuantity', 'pictures'],
    visibleTo: customer?.vendorId ? 'the seller who saved it' : 'all staff',
  };
}

export async function templatesAsync({ customer = null, storeId = 1 }) {
  const rows = await templateRepo().getAllAsync((t) => Number(t.storeId) === Number(storeId));
  if (!customer?.vendorId) return rows.filter((t) => t.vendorId === null || t.vendorId === undefined);
  return rows.filter((t) => t.vendorId === null || Number(t.vendorId) === Number(customer.vendorId));
}

/** AC-CAT-008-02-02: a new draft listing from a template, with an empty code for CAT-003. */
export async function createFromTemplateAsync({
  templateId, name, customer = null, actor = null, storeId = 1,
}) {
  const template = await templateRepo().getByIdAsync(Number(templateId));
  if (!template) return { ok: false, message: 'no such template' };
  if (template.vendorId && customer?.vendorId
    && Number(template.vendorId) !== Number(customer.vendorId)) {
    return { ok: false, denied: true, message: 'that template belongs to another seller' };
  }
  const created = await insertProductAsync({
    product: { ...template.values, name, sku: null },
    customer,
    actor,
    storeId,
    path: 'listing template',
  });
  if (created.ok !== true) return created;
  for (const specification of template.specifications ?? []) {
    // eslint-disable-next-line no-await-in-loop
    await repository('ProductSpecificationAttribute').insertAsync({
      productId: created.product.id,
      specificationAttributeId: specification.specificationAttributeId,
      specificationAttributeOptionId: specification.optionId,
      customValue: specification.customValue,
      allowFiltering: false,
      showOnProductPage: true,
    });
  }
  const state = await listingStateAsync(created.product.id);
  return {
    ok: true,
    product: created.product,
    state: state?.state ?? LISTING_STATE.Draft,
    skuGenerated: created.skuGenerated === true,
    fromTemplate: template.name,
  };
}
