// PRD-CAT-004 product and specification attributes, and PRD-CAT-017 localised product content.
//
// The chapter's implementation for both is "Configuration - None": specification attributes,
// product attributes with their price and weight adjustments and the localized values are native.
// This service is those native screens, and the two places another module reads them: the SRC
// filters (AllowFiltering) and the LOG shipping documents (fragility and handling notes).

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { getSettingAsync } from '../../../core/settings.js';

const now = () => new Date().toISOString();
const specRepo = () => repository('SpecificationAttribute');
const specOptionRepo = () => repository('SpecificationAttributeOption');
const productSpecRepo = () => repository('ProductSpecificationAttribute');
const attributeRepo = () => repository('ProductAttribute');
const attributeValueRepo = () => repository('ProductAttributeValue');
const mappingRepo = () => repository('ProductAttributeMapping');

/** How a specification value is held: an option of the attribute, or free text (native). */
export const SPEC_TYPE = { Option: 'Option', CustomText: 'CustomText' };

/* ============================================== the specification attributes ======== */

export async function saveSpecificationAttributeAsync({
  id = null, name, options = [], localizedNames = {}, displayOrder = 0,
  actor = 'catalogue staff', storeId = 1,
}) {
  if (!name) return { ok: false, message: 'a specification attribute carries a name' };
  const existing = id ? await specRepo().getByIdAsync(Number(id)) : null;
  const saved = existing
    ? await specRepo().updateAsync({
      ...existing, name, localizedNames, displayOrder: Number(displayOrder),
    })
    : await specRepo().insertAsync({
      name, localizedNames, displayOrder: Number(displayOrder), createdOnUtc: now(),
    });
  const written = [];
  for (const option of options) {
    const value = typeof option === 'string' ? { name: option } : option;
    // eslint-disable-next-line no-await-in-loop
    const row = await specOptionRepo().getOneAsync((o) => Number(o.specificationAttributeId) === Number(saved.id)
      && o.name === value.name);
    if (row) {
      written.push(row);
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    written.push(await specOptionRepo().insertAsync({
      specificationAttributeId: saved.id,
      name: value.name,
      localizedNames: value.localizedNames ?? {},
      displayOrder: value.displayOrder ?? written.length,
    }));
  }
  await auditAsync({
    event: 'AUD-CAT-013',
    area: 'CAT',
    feature: 'PRD-CAT-004',
    entity: 'SpecificationAttribute',
    entityId: saved.id,
    actor,
    storeId,
    before: existing ? { name: existing.name } : null,
    after: { name: saved.name, options: written.length },
  });
  return { ok: true, attribute: saved, options: written };
}

export const specificationAttributesAsync = async () => {
  const attributes = await specRepo().getAllAsync(() => true);
  const out = [];
  for (const attribute of attributes) {
    // eslint-disable-next-line no-await-in-loop
    const options = await specOptionRepo()
      .getAllAsync((o) => Number(o.specificationAttributeId) === Number(attribute.id));
    out.push({ ...attribute, options });
  }
  return out;
};

export const specificationOptionsAsync = ({ attributeId }) => specOptionRepo()
  .getAllAsync((o) => Number(o.specificationAttributeId) === Number(attributeId));

/**
 * AC-CAT-004-01-01 and 02-01: a value on a product. AllowFiltering is what the SRC filters read;
 * a custom text value (handling notes) is shown on the page and goes to the shipping documents.
 */
export async function setProductSpecificationAsync({
  productId, specificationAttributeId, optionId = null, customValue = null,
  allowFiltering = false, showOnProductPage = true, displayOrder = 0, actor = 'catalogue staff', storeId = 1,
}) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const attribute = await specRepo().getByIdAsync(Number(specificationAttributeId));
  if (!attribute) return { ok: false, message: 'no such specification attribute' };
  if (optionId === null && (customValue === null || String(customValue).trim() === '')) {
    return { ok: false, message: 'a value is one of the attribute’s options or a text of its own' };
  }
  const existing = await productSpecRepo().getOneAsync((r) => Number(r.productId) === Number(productId)
    && Number(r.specificationAttributeId) === Number(specificationAttributeId));
  const row = {
    productId: Number(productId),
    specificationAttributeId: Number(specificationAttributeId),
    specificationAttributeOptionId: optionId === null ? null : Number(optionId),
    customValue,
    attributeType: optionId === null ? SPEC_TYPE.CustomText : SPEC_TYPE.Option,
    allowFiltering: allowFiltering === true,
    showOnProductPage: showOnProductPage === true,
    displayOrder: Number(displayOrder),
    storeId: Number(storeId),
  };
  const saved = existing
    ? await productSpecRepo().updateAsync({ ...existing, ...row })
    : await productSpecRepo().insertAsync(row);
  return { ok: true, value: saved, attributeName: attribute.name };
}

/** What the product page shows, and in which language (AC-CAT-004-01-03). */
export async function productSpecificationsAsync({ productId, languageId = null }) {
  const rows = await productSpecRepo().getAllAsync((r) => Number(r.productId) === Number(productId));
  const out = [];
  for (const row of rows.sort((a, b) => Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0))) {
    // eslint-disable-next-line no-await-in-loop
    const attribute = await specRepo().getByIdAsync(Number(row.specificationAttributeId));
    // eslint-disable-next-line no-await-in-loop
    const option = row.specificationAttributeOptionId
      ? await specOptionRepo().getByIdAsync(Number(row.specificationAttributeOptionId))
      : null;
    const localizedName = languageId !== null
      ? (attribute?.localizedNames ?? {})[String(languageId)] : null;
    const localizedValue = languageId !== null && option
      ? (option.localizedNames ?? {})[String(languageId)] : null;
    out.push({
      ...row,
      name: localizedName && String(localizedName).trim() !== '' ? localizedName : attribute?.name ?? null,
      defaultName: attribute?.name ?? null,
      value: localizedValue && String(localizedValue).trim() !== ''
        ? localizedValue
        : option?.name ?? row.customValue,
      filterable: row.allowFiltering === true,
    });
  }
  return {
    ok: true,
    specifications: out.filter((s) => s.showOnProductPage !== false),
    filterable: out.filter((s) => s.allowFiltering === true),
  };
}

/**
 * AC-CAT-004-01-01: what the SRC category and search filters may offer - the values of attributes
 * marked for filtering, where the native setting allows filtering at all.
 */
export async function filterableValuesAsync({ categoryId = null, storeId = 1 }) {
  const enabled = await getSettingAsync('catalogsettings.enablespecificationattributefiltering', storeId);
  const rows = (await productSpecRepo().getAllAsync((r) => r.allowFiltering === true));
  const products = await repository('Product').getAllAsync((p) => p.published === true && p.deleted !== true);
  const inCategory = categoryId === null
    ? products
    : products.filter((p) => (p.categoryIds ?? []).map(Number).includes(Number(categoryId)));
  const byAttribute = new Map();
  for (const row of rows) {
    if (!inCategory.some((p) => Number(p.id) === Number(row.productId))) continue;
    // eslint-disable-next-line no-await-in-loop
    const attribute = await specRepo().getByIdAsync(Number(row.specificationAttributeId));
    // eslint-disable-next-line no-await-in-loop
    const option = row.specificationAttributeOptionId
      ? await specOptionRepo().getByIdAsync(Number(row.specificationAttributeOptionId))
      : null;
    const key = attribute?.name ?? `attribute ${row.specificationAttributeId}`;
    const list = byAttribute.get(key) ?? [];
    list.push({
      value: option?.name ?? row.customValue,
      productId: row.productId,
      optionId: row.specificationAttributeOptionId,
    });
    byAttribute.set(key, list);
  }
  return {
    ok: true,
    filteringEnabled: enabled === true,
    settingStated: enabled !== undefined && enabled !== null,
    facets: [...byAttribute.entries()].map(([name, values]) => ({
      name,
      values: [...new Set(values.map((v) => v.value))].map((value) => ({
        value,
        productIds: values.filter((v) => v.value === value).map((v) => Number(v.productId)),
      })),
    })),
    readBy: 'PRD-SRC-003 (the category and search filters)',
  };
}

/** Filtering a listing set by a chosen value, which is what the filter does. */
export async function filterByValueAsync({
  categoryId = null, attributeName, value, storeId = 1,
}) {
  const facets = await filterableValuesAsync({ categoryId, storeId });
  const facet = facets.facets.find((f) => f.name === attributeName) ?? null;
  const match = facet?.values.find((v) => String(v.value) === String(value)) ?? null;
  const ids = match?.productIds ?? [];
  const products = [];
  for (const id of ids) {
    // eslint-disable-next-line no-await-in-loop
    products.push(await repository('Product').getByIdAsync(Number(id)));
  }
  return {
    ok: true, products: products.filter(Boolean), productIds: ids, filteringEnabled: facets.filteringEnabled,
  };
}

/* ============================================== the product attributes ============= */

/**
 * AC-CAT-004-01-02: an option a shopper picks, with the native price and weight adjustments.
 */
export async function saveProductAttributeAsync({
  id = null, name, localizedNames = {}, actor = 'catalogue staff', storeId = 1,
}) {
  if (!name) return { ok: false, message: 'a product attribute carries a name' };
  const existing = id ? await attributeRepo().getByIdAsync(Number(id)) : null;
  const saved = existing
    ? await attributeRepo().updateAsync({ ...existing, name, localizedNames })
    : await attributeRepo().insertAsync({ name, localizedNames, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-CAT-013',
    area: 'CAT',
    feature: 'PRD-CAT-004',
    entity: 'ProductAttribute',
    entityId: saved.id,
    actor,
    storeId,
    after: { name: saved.name },
  });
  return { ok: true, attribute: saved };
}

export async function addAttributeToProductAsync({
  productId, productAttributeId, values = [], isRequired = false, controlType = 'DropdownList',
}) {
  const mapping = await mappingRepo().insertAsync({
    productId: Number(productId),
    productAttributeId: Number(productAttributeId),
    isRequired: isRequired === true,
    attributeControlType: controlType,
    displayOrder: 0,
  });
  const written = [];
  for (const value of values) {
    // eslint-disable-next-line no-await-in-loop
    written.push(await attributeValueRepo().insertAsync({
      productAttributeMappingId: mapping.id,
      name: value.name,
      localizedNames: value.localizedNames ?? {},
      priceAdjustment: Number(value.priceAdjustment ?? 0),
      priceAdjustmentUsePercentage: value.priceAdjustmentUsePercentage === true,
      weightAdjustment: Number(value.weightAdjustment ?? 0),
      displayOrder: written.length,
    }));
  }
  return { ok: true, mapping, values: written };
}

/** What a product's own attributes and values are, in the shopper's language. */
export async function productAttributesOfAsync({ productId, languageId = null }) {
  const mappings = (await mappingRepo()
    .getAllAsync((m) => Number(m.productId) === Number(productId)))
    .sort((a, b) => Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0));
  const attributes = [];
  for (const mapping of mappings) {
    // eslint-disable-next-line no-await-in-loop
    const attribute = await attributeRepo().getByIdAsync(Number(mapping.productAttributeId));
    // eslint-disable-next-line no-await-in-loop
    const values = (await attributeValueRepo()
      .getAllAsync((v) => Number(v.productAttributeMappingId) === Number(mapping.id)))
      .sort((a, b) => Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0));
    const localizedName = languageId !== null
      ? (attribute?.localizedNames ?? {})[String(languageId)] : null;
    attributes.push({
      mappingId: mapping.id,
      productAttributeId: mapping.productAttributeId,
      name: localizedName && String(localizedName).trim() !== '' ? localizedName : attribute?.name ?? null,
      isRequired: mapping.isRequired === true,
      controlType: mapping.attributeControlType,
      values: values.map((v) => {
        const localizedValue = languageId !== null
          ? (v.localizedNames ?? {})[String(languageId)] : null;
        return {
          valueId: v.id,
          name: localizedValue && String(localizedValue).trim() !== '' ? localizedValue : v.name,
          priceAdjustment: Number(v.priceAdjustment ?? 0),
          priceAdjustmentUsePercentage: v.priceAdjustmentUsePercentage === true,
          weightAdjustment: Number(v.weightAdjustment ?? 0),
        };
      }),
    });
  }
  return { ok: true, attributes, native: 'ProductAttributeMapping and ProductAttributeValue' };
}

/**
 * The price and the weight a shopper's choice makes, which is the native adjustment arithmetic.
 */
export async function priceWithAttributesAsync({
  productId, chosenValueIds = [], languageId = null,
}) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  let price = Number(product.price ?? 0);
  let weight = Number(product.weightKg ?? product.weight ?? 0);
  const chosen = [];
  for (const valueId of chosenValueIds) {
    // eslint-disable-next-line no-await-in-loop
    const value = await attributeValueRepo().getByIdAsync(Number(valueId));
    if (!value) continue;
    // eslint-disable-next-line no-await-in-loop
    const mapping = await mappingRepo().getByIdAsync(Number(value.productAttributeMappingId));
    // eslint-disable-next-line no-await-in-loop
    const attribute = mapping
      ? await attributeRepo().getByIdAsync(Number(mapping.productAttributeId))
      : null;
    const adjustment = value.priceAdjustmentUsePercentage === true
      ? Number(product.price ?? 0) * (Number(value.priceAdjustment) / 100)
      : Number(value.priceAdjustment ?? 0);
    price += adjustment;
    weight += Number(value.weightAdjustment ?? 0);
    const localizedValue = languageId !== null
      ? (value.localizedNames ?? {})[String(languageId)] : null;
    const localizedAttribute = languageId !== null
      ? (attribute?.localizedNames ?? {})[String(languageId)] : null;
    chosen.push({
      valueId: value.id,
      attribute: localizedAttribute && String(localizedAttribute).trim() !== ''
        ? localizedAttribute : attribute?.name ?? null,
      value: localizedValue && String(localizedValue).trim() !== '' ? localizedValue : value.name,
      priceAdjustment: Math.round(adjustment * 100) / 100,
      weightAdjustment: Number(value.weightAdjustment ?? 0),
    });
  }
  return {
    ok: true,
    basePrice: Number(product.price ?? 0),
    price: Math.round(price * 100) / 100,
    baseWeight: Number(product.weightKg ?? product.weight ?? 0),
    weight: Math.round(weight * 1000) / 1000,
    chosen,
  };
}

/**
 * AC-CAT-004-02-01: what the shipping documents need - the fragility and the handling notes the
 * seller set, which LOG reads from the specification values. The attribute names are configured
 * per client, so they are passed in and not guessed.
 */
export async function handlingForShippingAsync({
  productId, fragileAttributeName = null, handlingAttributeName = null, storeId = 1,
}) {
  const fragileName = fragileAttributeName
    ?? await getSettingAsync('cat.handling.fragileattributename', storeId);
  const notesName = handlingAttributeName
    ?? await getSettingAsync('cat.handling.notesattributename', storeId);
  const specifications = await productSpecificationsAsync({ productId });
  const find = (name) => (name
    ? specifications.specifications.find((s) => String(s.defaultName).toLowerCase() === String(name).toLowerCase())
    : null);
  const fragile = find(fragileName);
  const notes = find(notesName);
  return {
    ok: true,
    productId: Number(productId),
    fragile: fragile ? String(fragile.value) : null,
    handlingNotes: notes ? String(notes.value) : null,
    attributeNames: { fragile: fragileName ?? null, notes: notesName ?? null },
    namesStated: Boolean(fragileName) && Boolean(notesName),
    note: Boolean(fragileName) && Boolean(notesName)
      ? null
      : 'which attributes carry fragility and handling notes is configured per client; the keys cat.handling.fragileattributename and cat.handling.notesattributename have no default',
    passedTo: 'PRD-LOG shipping documents',
  };
}

/* ============================================== PRD-CAT-017 the languages ========== */

/**
 * AC-CAT-017-01-01: the localized tabs - one per published language - for the fields the chapter
 * names.
 */
export const LOCALIZED_PRODUCT_FIELDS = [
  'name', 'shortDescription', 'fullDescription', 'metaTitle', 'metaDescription', 'metaKeywords', 'seName',
];

export async function localizedTabsAsync({ productId, storeId = 1 }) {
  const languages = (await repository('Language').getAllAsync(() => true))
    .filter((l) => l.published !== false);
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const localized = product.localized ?? {};
  return {
    ok: true,
    languages: languages.map((l) => ({
      languageId: l.id,
      name: l.name,
      fields: Object.fromEntries(LOCALIZED_PRODUCT_FIELDS
        .map((field) => [field, (localized[String(l.id)] ?? {})[field] ?? ''])),
    })),
    fields: LOCALIZED_PRODUCT_FIELDS,
    native: 'LocalizedProperty',
  };
}

export async function saveLocalizedProductAsync({
  productId, languageId, values = {}, actor = 'catalogue staff', storeId = 1,
}) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const unknown = Object.keys(values).filter((f) => !LOCALIZED_PRODUCT_FIELDS.includes(f));
  if (unknown.length > 0) {
    return { ok: false, message: `not a localized product field: ${unknown.join(', ')}` };
  }
  const localized = { ...(product.localized ?? {}) };
  localized[String(languageId)] = { ...(localized[String(languageId)] ?? {}), ...values };
  const saved = await repository('Product').updateAsync({ ...product, localized });
  await auditAsync({
    event: 'AUD-CAT-001',
    area: 'CAT',
    feature: 'PRD-CAT-017',
    entity: 'Product',
    entityId: saved.id,
    actor,
    storeId,
    after: { languageId: Number(languageId), fields: Object.keys(values) },
  });
  return { ok: true, product: saved, languageId: Number(languageId) };
}

/** AC-CAT-017-01-02: the value in the shopper's language, or the default where it is empty. */
export async function localizedProductAsync({ productId, languageId = null }) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const values = (product.localized ?? {})[String(languageId)] ?? {};
  const shown = {};
  const fellBack = [];
  for (const field of LOCALIZED_PRODUCT_FIELDS) {
    const value = values[field];
    if (value === undefined || value === null || String(value).trim() === '') {
      shown[field] = product[field] ?? null;
      fellBack.push(field);
    } else {
      shown[field] = value;
    }
  }
  return {
    ok: true, product: { ...product, ...shown }, languageId, fellBackToDefault: fellBack,
  };
}

/**
 * AC-CAT-017-02-01: pre-translation. The empty fields are filled from the source language and the
 * listing is marked for review before publication - the review itself is AI-001's.
 */
export async function preTranslateAsync({
  productId, languageId, sourceLanguageId = null, translator = null, actor = 'catalogue staff', storeId = 1,
}) {
  const allowed = await getSettingAsync('translationsettings.allowpretranslate', storeId);
  const key = await getSettingAsync('translationsettings.servicekeyentered', storeId);
  if (allowed !== true) {
    return {
      ok: false,
      refused: true,
      setting: 'translationsettings.allowpretranslate',
      message: 'pre-translation is switched off for this shop',
    };
  }
  if (key !== true) {
    return {
      ok: false,
      refused: true,
      message: 'a translation service key is needed before anything is pre-translated',
      keyRequired: true,
      note: 'the key itself is a network secret and is never a setting of this module',
    };
  }
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const source = sourceLanguageId === null
    ? { name: product.name, shortDescription: product.shortDescription, fullDescription: product.fullDescription }
    : ((product.localized ?? {})[String(sourceLanguageId)] ?? {});
  const existing = (product.localized ?? {})[String(languageId)] ?? {};
  const filled = {};
  for (const field of ['name', 'shortDescription', 'fullDescription']) {
    if (existing[field] && String(existing[field]).trim() !== '') continue;
    const from = source[field] ?? product[field] ?? null;
    if (!from) continue;
    // eslint-disable-next-line no-await-in-loop
    const translated = translator
      ? await translator.translateAsync({ text: from, to: languageId })
      : { text: `[${languageId}] ${from}` };
    filled[field] = translated?.text ?? `[${languageId}] ${from}`;
  }
  const saved = await saveLocalizedProductAsync({
    productId, languageId, values: filled, actor, storeId,
  });
  const marked = await repository('Product').updateAsync({
    ...await repository('Product').getByIdAsync(Number(productId)),
    translationNeedsReview: true,
  });
  return {
    ok: true,
    filled: Object.keys(filled),
    languageId: Number(languageId),
    markedForReview: marked.translationNeedsReview === true,
    reviewOwner: 'PRD-AI-001',
    product: saved.product,
  };
}

/**
 * AC-CAT-017-02-02: a generated description is offered for editing and is saved only when staff
 * save the product.
 */
export async function generateDescriptionAsync({
  productId, generator = null, storeId = 1,
}) {
  const allowed = await getSettingAsync('artificialintelligencesettings.allowproductdescriptiongeneration', storeId);
  if (allowed !== true) {
    return {
      ok: false,
      refused: true,
      setting: 'artificialintelligencesettings.allowproductdescriptiongeneration',
      message: 'generating a description is switched off for this shop',
    };
  }
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const answer = generator
    ? await generator.describeAsync({ product })
    : { text: null, note: 'no AI provider is configured in this wave (PRD-AI-002 owns the provider)' };
  return {
    ok: true,
    suggestion: answer?.text ?? null,
    saved: false,
    offeredForEditing: true,
    note: answer?.note ?? 'the text is saved only when staff save the product',
    owner: 'PRD-AI-002',
  };
}
