// PRD-CAT-002 the product master record, and the one IProductService override of the product
// (decision OVR-REG, BR-CAT-031).
//
// Every other module plugs into this host through IC-CAT-04, in one of its four shapes:
//   publish-gate          the Published value to save (CAT-022; without it the caller's value stands)
//   guard                 Pass or Fail at stage Submit or Publish (SEL eligibility, SEL rules)
//   stock-adjuster        the sellable total after the native one (INV lots)
//   search-contributor    a filter or an ordering of the storefront query (SRC)
//
// BR-CAT-002: the mandatory-field check runs at the transition, not at the first save, because
// pictures are added after the product exists in the native editor.
// BR-CAT-003: picture and document uploads are the ADM-008 upload policy's business; CAT adds no
// type or size check of its own and forwards the file.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import {
  providers, registerProvider, extensionRegister, refusedAttempts,
} from '../../../core/providers.js';
import { checkUploadAsync } from '../../product-adm/services/uploads.js';
import { generateSkuAsync, skuInUseAsync } from './identifiers.js';
import { canVendorAddProductsAsync, vendorProductLimitAsync, pauseReasonsAsync } from './listing-lifecycle.js';

const now = () => new Date().toISOString();
const productRepo = () => repository('Product');
const stateRepo = () => repository('ListingState');

/** SM-CAT-01 states, as far as this wave of CAT goes. */
export const LISTING_STATE = {
  Draft: 'Draft',
  InReview: 'InReview',
  Approved: 'Approved',
  Rejected: 'Rejected',
  Published: 'Published',
  Paused: 'Paused',
  Withdrawn: 'Withdrawn',
  Archived: 'Archived',
};

export const PROVIDER_KIND = {
  publishGate: 'publish-gate',
  guard: 'guard',
  stockAdjuster: 'stock-adjuster',
  searchContributor: 'search-contributor',
  mandatoryFields: 'mandatory-fields',
};

const kindOf = (provider) => provider.kind ?? PROVIDER_KIND.guard;
const providersOfKind = (kind) => providers('IC-CAT-04').filter((p) => kindOf(p) === kind);

/**
 * BR-CAT-003: CAT registers no upload context and no type check of its own. The pictures added on
 * the product edit page go to the ADM-008 context product-picture (the native
 * Admin ProductController.ProductPictureAdd action) and product documents to admin-download; the
 * limits, the refusals and the virus scan are the ADM-008 policy's.
 */
export const UPLOAD_CONTEXTS = {
  picture: 'product-picture',
  document: 'admin-download',
};

/* ============================================== the listing state =================== */

export async function listingStateAsync(productId) {
  const row = await stateRepo().getOneAsync((s) => Number(s.productId) === Number(productId));
  return row ?? null;
}

async function setListingStateAsync({
  productId, to, reason = null, actor = 'system', storeId = 1,
}) {
  const existing = await listingStateAsync(productId);
  const saved = existing
    ? await stateRepo().updateAsync({
      ...existing, state: to, reason, changedOnUtc: now(), changedBy: actor,
    })
    : await stateRepo().insertAsync({
      productId: Number(productId),
      state: to,
      reason,
      changedOnUtc: now(),
      changedBy: actor,
      storeId: Number(storeId),
    });
  return saved;
}

/* ============================================== the mandatory fields (BR-CAT-002) === */

/**
 * AC-CAT-002-02-02: what a listing must carry before it may be submitted or published. The fields
 * of the categories' schemas (CAT-005), the cross-border fields (CAT-015) and the regulatory
 * fields (CAT-019) belong to those features; each adds its own requirement through the schema
 * providers, so this list is the record's own.
 */
export async function mandatoryFieldsAsync({ product, storeId = 1 }) {
  const missing = [];
  if (!product?.name || String(product.name).trim() === '') missing.push('name');
  if (!product?.fullDescription || String(product.fullDescription).trim() === '') missing.push('full description');
  const callForPrice = product?.callForPrice === true;
  if (!callForPrice && (product?.price === null || product?.price === undefined || Number(product.price) <= 0)) {
    missing.push('price');
  }
  const managesStock = Number(product?.manageInventoryMethod ?? 0) === 1
    || product?.manageInventoryMethod === 'ManageStock';
  if (managesStock && (product?.stockQuantity === null || product?.stockQuantity === undefined)) {
    missing.push('stock quantity');
  }
  const pictures = await repository('ProductPicture')
    .getAllAsync((p) => Number(p.productId) === Number(product?.id));
  if (pictures.length === 0 && (product?.pictures ?? []).length === 0) missing.push('at least one picture');

  // what the category schemas (CAT-005) and the other features add for this product
  const fromSchemas = [];
  for (const provider of providersOfKind(PROVIDER_KIND.mandatoryFields)) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const answer = await provider.fn({ product, storeId });
      for (const field of answer?.missing ?? []) fromSchemas.push(field);
    } catch { /* the owner answers or it does not */ }
  }
  const all = [...missing, ...fromSchemas];
  return {
    ok: all.length === 0,
    missing: all,
    fromRecord: missing,
    fromSchemas,
    messageKey: all.length ? 'Cat.MandatoryFieldMissing' : null,
    message: all.length ? resource('Cat.MandatoryFieldMissing', { 0: all.join(', ') }) : null,
    rule: 'BR-CAT-002',
    checkedAt: 'the transition, not the first save',
  };
}

/* ============================================== the host: insert and update ========= */

/**
 * AC-CAT-002-01-01, 02-01, 02-03 and AC-CAT-003-01-01: the insert the whole product goes through.
 * A new listing starts Draft and is never published by the insert itself (BR-CAT-005); a seller's
 * product belongs to that seller whatever the form said; an empty SKU is generated from the active
 * pattern before the insert.
 */
export async function insertProductAsync({
  product, customer = null, path = 'Admin ProductController.Create', storeId = 1, actor = null,
  source = null,
}) {
  const vendorId = customer?.vendorId ?? null;
  const asVendor = vendorId !== null && vendorId !== undefined;
  const row = { ...product };
  if (asVendor) {
    // native: the vendor of a product created by a seller is that seller, whatever was posted
    row.vendorId = Number(vendorId);
    const limit = await vendorProductLimitAsync({ vendorId, storeId });
    if (limit.allowed !== true) {
      return {
        ok: false,
        refused: true,
        messageKey: limit.messageKey,
        message: limit.message,
        maximum: limit.maximum,
        native: true,
        nothingCreated: true,
      };
    }
    for (const categoryId of row.categoryIds ?? []) {
      // eslint-disable-next-line no-await-in-loop
      const allowed = await canVendorAddProductsAsync(categoryId);
      if (allowed.allowed === false) {
        return {
          ok: false,
          refused: true,
          categoryId,
          message: allowed.message,
          check: allowed.check,
          native: true,
          nothingCreated: true,
        };
      }
    }
  }

  // the SKU: typed and already used is refused; empty is generated from the pattern (BR-CAT-004)
  if (row.sku && String(row.sku).trim() !== '') {
    const inUse = await skuInUseAsync({ sku: row.sku });
    if (inUse.inUse) {
      return {
        ok: false,
        refused: true,
        messageKey: 'Cat.SkuDuplicate',
        message: resource('Cat.SkuDuplicate'),
        usedBy: inUse.usedBy,
        nothingCreated: true,
      };
    }
  } else {
    const generated = await generateSkuAsync({ storeId });
    if (generated.ok !== true) {
      return {
        ok: false,
        refused: true,
        messageKey: generated.messageKey,
        message: generated.message,
        nothingCreated: true,
      };
    }
    row.sku = generated.sku;
    row.skuGenerated = true;
    row.skuPatternId = generated.patternId;
  }

  const requested = row.published === true;
  row.published = false;
  row.deleted = false;
  row.storeId = Number(row.storeId ?? storeId);
  row.createdOnUtc = now();
  const saved = await productRepo().insertAsync(row);
  const state = await setListingStateAsync({
    productId: saved.id,
    to: LISTING_STATE.Draft,
    actor: actor ?? customer?.email ?? 'catalogue staff',
    storeId,
  });
  await auditAsync({
    event: 'AUD-CAT-001',
    area: 'CAT',
    feature: 'PRD-CAT-002',
    entity: 'Product',
    entityId: saved.id,
    actor: actor ?? customer?.email ?? 'catalogue staff',
    storeId,
    after: {
      name: saved.name, sku: saved.sku, vendorId: saved.vendorId ?? null, state: state.state, path,
    },
    note: 'a new listing starts in draft and is published only by the lifecycle (BR-CAT-005)',
  });
  // BR-CAT-014: every save writes a version, whichever path saved it
  const { writeVersionAsync, VERSION_SOURCE } = await import('./versions.js');
  const version = await writeVersionAsync({
    product: saved,
    source: source ?? VERSION_SOURCE.form,
    actor: actor ?? customer?.email ?? 'catalogue staff',
    storeId,
  });
  const { publishAsync } = await import('../../../core/events.js');
  await publishAsync('EntityInsertedEvent<Product>', { productId: saved.id, storeId });
  return {
    ok: true,
    product: saved,
    state: state.state,
    skuGenerated: row.skuGenerated === true,
    publishedRequested: requested,
    published: false,
    vendorForced: asVendor,
    version: version.number ?? null,
    through: 'IProductService.InsertProductAsync (CAT-002 host)',
    rule: 'BR-CAT-005',
  };
}

/**
 * AC-CAT-002-05-05 and AC-CAT-022-01-04: the update every path goes through. With a publish-gate
 * provider registered (CAT-022), the gate decides the Published value; without one the host keeps
 * what the caller set.
 */
export async function updateProductAsync({
  product, changes = {}, customer = null, path = 'Admin ProductController.Edit', storeId = 1, actor = null,
  source = null, openedOnUtc = null,
}) {
  const existing = typeof product === 'object' && product !== null && product.id
    ? await productRepo().getByIdAsync(Number(product.id))
    : await productRepo().getByIdAsync(Number(product));
  if (!existing) return { ok: false, message: 'no such product' };
  if (customer?.vendorId && Number(existing.vendorId) !== Number(customer.vendorId)) {
    return {
      ok: false,
      denied: true,
      message: 'a seller sees and edits only its own products',
      native: true,
      nothingChanged: true,
    };
  }
  // BR-CAT-019: someone else saved this listing after this form was opened
  const { editConflictAsync, writeVersionAsync, VERSION_SOURCE } = await import('./versions.js');
  const conflict = await editConflictAsync({
    productId: existing.id, openedOnUtc, actor: actor ?? customer?.email ?? null,
  });
  if (conflict.conflict === true) {
    return {
      ok: false,
      refused: true,
      messageKey: conflict.messageKey,
      message: conflict.message,
      savedBy: conflict.savedBy,
      savedOnUtc: conflict.savedOnUtc,
      nothingChanged: true,
      rule: 'BR-CAT-019',
    };
  }
  const wanted = { ...existing, ...changes };
  const requested = wanted.published === true;

  const gates = providersOfKind(PROVIDER_KIND.publishGate);
  let decidedBy = null;
  let published = requested;
  let guard = null;
  if (requested === true) {
    guard = await runGuardsAsync({
      product: wanted, stage: 'Publish', path, actor: actor ?? customer?.email ?? 'system', storeId,
    });
    if (guard.pass !== true) published = false;
  }
  for (const gate of gates) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const answer = await gate.fn({
        product: wanted, requestedPublished: requested, path, storeId,
      });
      if (answer && answer.published !== undefined) {
        published = answer.published === true;
        decidedBy = gate.feature;
      }
    } catch {
      published = false;
      decidedBy = `${gate.feature} (it could not answer, so the listing stays unpublished)`;
    }
  }
  const saved = await productRepo().updateAsync({ ...wanted, published });
  await auditAsync({
    event: 'AUD-CAT-001',
    area: 'CAT',
    feature: 'PRD-CAT-002',
    entity: 'Product',
    entityId: saved.id,
    actor: actor ?? customer?.email ?? 'catalogue staff',
    storeId,
    before: { published: existing.published, name: existing.name, price: existing.price },
    after: {
      published: saved.published, name: saved.name, price: saved.price, path,
    },
  });
  const version = await writeVersionAsync({
    product: saved,
    source: source ?? VERSION_SOURCE.form,
    actor: actor ?? customer?.email ?? 'catalogue staff',
    storeId,
  });
  // BR-CAT-008: what an edit does to a listing under review, or already on sale. The lifecycle
  // owns this, so the host asks it and reports what it did.
  const lifecycle = await editEffectAsync({
    product: saved, changes, customer, actor: actor ?? customer?.email ?? null, storeId,
  });
  const { publishAsync: publishEventAsync } = await import('../../../core/events.js');
  await publishEventAsync('EntityUpdatedEvent<Product>', { productId: saved.id, storeId });
  return {
    ok: true,
    product: lifecycle.product ?? saved,
    publishedRequested: requested,
    published: (lifecycle.product ?? saved).published === true,
    publishGateInstalled: gates.length > 0,
    decidedBy,
    guard,
    version: version.number ?? null,
    lifecycle,
    state: lifecycle.state ?? null,
    keptCallerValue: decidedBy === null && (guard === null || guard.pass === true),
    through: 'IProductService.UpdateProductAsync (CAT-002 host)',
    note: decidedBy === null
      ? 'no publish gate decided this save, so the host kept the value the caller set (AC-CAT-002-05-05)'
      : null,
  };
}

/**
 * BR-CAT-008: a seller's edit of a listing in review withdraws the submission; a seller's edit of
 * a field in the re-approval set of a Published listing sends it back for review and takes it off
 * sale. The field set is a setting with no default (cat.lifecycle.reapprovalfields), so nothing is
 * sent back for review until a client states which fields matter.
 */
async function editEffectAsync({
  product, changes = {}, customer = null, actor = null, storeId = 1,
}) {
  const state = await listingStateAsync(product.id);
  const from = state?.state ?? LISTING_STATE.Draft;
  const { withdrawSubmissionOnEditAsync } = await import('./moderation.js');
  if (from === LISTING_STATE.InReview) {
    const withdrawn = await withdrawSubmissionOnEditAsync({
      productId: product.id, customer, actor, storeId,
    });
    return {
      ...withdrawn, product: await productRepo().getByIdAsync(Number(product.id)), rule: 'BR-CAT-008',
    };
  }
  if (from !== LISTING_STATE.Published) return { state: from, changed: false };
  const fields = await getSettingAsync('cat.lifecycle.reapprovalfields', storeId);
  if (!Array.isArray(fields) || fields.length === 0) {
    return {
      state: from,
      changed: false,
      reapprovalFieldsStated: false,
      setting: 'cat.lifecycle.reapprovalfields',
      note: 'which changes need re-approval is a client value with no default, so this edit left the listing on sale',
      rule: 'BR-CAT-008',
    };
  }
  const touched = Object.keys(changes).filter((field) => fields.includes(field)
    && String(changes[field] ?? '') !== String(state?.lastApprovedValues?.[field] ?? product[field] ?? ''));
  const decides = await authorizeAsync('Misc.Catalogue.Listings.Approve', customer);
  if (touched.length === 0 || decides === true) {
    return {
      state: from, changed: false, reapprovalFieldsStated: true, touched, byApprover: decides === true,
    };
  }
  const { submitListingAsync } = await import('./moderation.js');
  await productRepo().updateAsync({
    ...await productRepo().getByIdAsync(Number(product.id)), published: false,
  });
  await setListingStateAsync({
    productId: product.id, to: LISTING_STATE.Draft, actor: actor ?? 'seller', storeId,
  });
  const resubmitted = await submitListingAsync({
    productId: product.id, customer, actor, storeId, path: 'edit of a re-approval field',
  });
  return {
    state: resubmitted.ok === true ? resubmitted.state : LISTING_STATE.Draft,
    changed: true,
    touched,
    reapprovalFieldsStated: true,
    product: await productRepo().getByIdAsync(Number(product.id)),
    resubmitted,
    rule: 'BR-CAT-008',
  };
}

/** The IC-CAT-04 guards, in their registered order; a guard that throws fails closed. */
export async function runGuardsAsync({
  product, stage = 'Publish', path = 'form', actor = 'system', storeId = 1,
}) {
  const failed = [];
  const asked = [];
  for (const provider of providersOfKind(PROVIDER_KIND.guard)) {
    let answer;
    try {
      // eslint-disable-next-line no-await-in-loop
      answer = await provider.fn({
        product,
        productId: product?.id ?? null,
        vendorId: product?.vendorId ?? null,
        stage,
        path,
        actor,
        storeId,
      });
    } catch (err) {
      answer = { pass: false, message: `${provider.feature} could not answer: ${err.message}` };
    }
    asked.push({ feature: provider.feature, pass: answer?.pass !== false });
    if (answer?.pass === false) {
      failed.push({
        feature: provider.feature,
        messageKey: answer.messageKey ?? null,
        message: answer.message ?? null,
        failedRules: answer.failedRules ?? answer.failed ?? [],
      });
    }
  }
  return {
    pass: failed.length === 0, failed, asked, stage, path, contract: 'IC-CAT-04',
  };
}

/* ============================================== the host: stock and search ========== */

/**
 * AC-CAT-002-05-01: the native total first, then every sellable-stock adjuster in its declared
 * order; the adjusted total is what callers get, and never below zero.
 */
export async function getTotalStockQuantityAsync({
  productId, warehouseId = null, useReservedQuantity = false, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  // the native computation: with multiple warehouses the quantity comes from
  // ProductWarehouseInventory - that one warehouse's row, or every row when none is named -
  // otherwise the product's own quantity, less what is reserved where asked for
  let native;
  if (product.useMultipleWarehouses === true) {
    const rows = (await repository('ProductWarehouseInventory')
      .getAllAsync((i) => Number(i.productId) === Number(productId)))
      .filter((i) => warehouseId === null || warehouseId === undefined
        || Number(i.warehouseId) === Number(warehouseId));
    native = rows.reduce((sum, row) => sum + Number(row.stockQuantity ?? 0)
      - (useReservedQuantity ? Number(row.reservedQuantity ?? 0) : 0), 0);
  } else {
    native = Number(product.stockQuantity ?? 0)
      - (useReservedQuantity ? Number(product.reservedQuantity ?? 0) : 0);
  }
  let total = native;
  const asked = [];
  for (const provider of providersOfKind(PROVIDER_KIND.stockAdjuster)) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const answer = await provider.fn({
        product, warehouseId, useReservedQuantity, nativeTotal: native, total, storeId,
      });
      if (answer && answer.total !== undefined && answer.total !== null) {
        total = Math.max(0, Number(answer.total));
        asked.push({ feature: provider.feature, total });
      }
    } catch (err) {
      asked.push({ feature: provider.feature, error: err.message });
    }
  }
  return {
    ok: true,
    nativeTotal: native,
    total: Math.max(0, total),
    adjusters: asked,
    through: 'IProductService.GetTotalStockQuantityAsync (CAT-002 host)',
  };
}

/**
 * AC-CAT-002-05-02 and 05-03: the storefront search. The native query is built first, then each
 * filter contributor, then the ordering - the contributor's where it owns the sort value, the
 * native one otherwise - and only then the page. An admin search (showHidden) is not passed to the
 * contributors at all.
 */
export async function searchProductsAsync({
  keywords = null, categoryIds = [], vendorId = null, manufacturerIds = [], showHidden = false,
  orderBy = 'Position', pageIndex = 0, pageSize = 24, searchContext = null, storeId = 1,
  searchDescriptions = false, searchProductTags = false, searchSku = true, languageId = null,
  priceMin = null, priceMax = null, specificationOptionIds = [], availableOnly = true,
}) {
  // the native keyword predicate of 5.00.1 SearchProductsAsync: the name is matched as a
  // substring, the product code and the manufacturer part number only when equal to the whole
  // term, and the descriptions and the tags only when the advanced options are ticked
  // (AC-SRC-001-01-01, AC-SRC-001-01-03). Localized names and short descriptions of the working
  // language are matched too (AC-SRC-001-01-04), and an attribute combination carries its own
  // product code (AC-SRC-001-06).
  const term = keywords === null ? null : String(keywords).trim().toLowerCase();
  const localizedRepo = () => repository('LocalizedProperty');
  const combinationRepo = () => repository('ProductAttributeCombination');
  const tagRepo = () => repository('ProductProductTagMapping');
  const matchesKeywordAsync = async (p) => {
    if (term === null || term === '') return true;
    if (String(p.name ?? '').toLowerCase().includes(term)) return true;
    if (searchSku !== false) {
      if (String(p.sku ?? '').toLowerCase() === term) return true;
      if (String(p.manufacturerPartNumber ?? '').toLowerCase() === term) return true;
      const combinations = await combinationRepo()
        .getAllAsync((c) => Number(c.productId) === Number(p.id));
      if (combinations.some((c) => String(c.sku ?? '').toLowerCase() === term)) return true;
    }
    if (searchDescriptions === true
      && (String(p.shortDescription ?? '').toLowerCase().includes(term)
        || String(p.fullDescription ?? '').toLowerCase().includes(term))) return true;
    if (searchProductTags === true) {
      const mappings = await tagRepo().getAllAsync((m) => Number(m.productId) === Number(p.id));
      for (const mapping of mappings) {
        // eslint-disable-next-line no-await-in-loop
        const tag = await repository('ProductTag').getByIdAsync(Number(mapping.productTagId));
        if (String(tag?.name ?? '').toLowerCase().includes(term)) return true;
      }
    }
    if (languageId !== null) {
      const localized = await localizedRepo().getAllAsync((l) => l.entityName === 'Product'
        && Number(l.entityId) === Number(p.id) && Number(l.languageId) === Number(languageId)
        && ['Name', 'ShortDescription'].includes(l.localeKey));
      if (localized.some((l) => String(l.localeValue ?? '').toLowerCase().includes(term))) return true;
    }
    return false;
  };

  const now_ = new Date();
  const rows = await productRepo().getAllAsync((p) => p.deleted !== true
    && (showHidden === true || p.published === true)
    && (vendorId === null || Number(p.vendorId) === Number(vendorId))
    && (categoryIds.length === 0
      || (p.categoryIds ?? []).map(Number).some((c) => categoryIds.map(Number).includes(c)))
    && (manufacturerIds.length === 0
      || manufacturerIds.map(Number).includes(Number(p.manufacturerId)))
    && (priceMin === null || p.callForPrice === true || Number(p.price ?? 0) >= Number(priceMin))
    && (priceMax === null || p.callForPrice === true || Number(p.price ?? 0) <= Number(priceMax))
    // the native availability-date filter (BR-SRC-050)
    && (showHidden === true || availableOnly !== true
      || ((!p.availableStartDateTimeUtc || new Date(p.availableStartDateTimeUtc) <= now_)
        && (!p.availableEndDateTimeUtc || new Date(p.availableEndDateTimeUtc) >= now_))));
  let query = [];
  for (const product of rows) {
    // eslint-disable-next-line no-await-in-loop
    if (await matchesKeywordAsync(product)) query.push(product);
  }
  // the native specification-attribute filter: OR inside one attribute, AND across attributes
  // (AC-SRC-003-01-03, BR-SRC-010)
  if ((specificationOptionIds ?? []).length > 0) {
    const wanted = [];
    for (const optionId of specificationOptionIds) {
      // eslint-disable-next-line no-await-in-loop
      const option = await repository('SpecificationAttributeOption').getByIdAsync(Number(optionId));
      wanted.push({ optionId: Number(optionId), attributeId: Number(option?.specificationAttributeId ?? 0) });
    }
    const byAttribute = new Map();
    for (const row of wanted) {
      byAttribute.set(row.attributeId, [...(byAttribute.get(row.attributeId) ?? []), row.optionId]);
    }
    const kept = [];
    for (const product of query) {
      // eslint-disable-next-line no-await-in-loop
      const mappings = await repository('ProductSpecificationAttribute')
        .getAllAsync((m) => Number(m.productId) === Number(product.id));
      const held = mappings.map((m) => Number(m.specificationAttributeOptionId));
      const all = [...byAttribute.values()].every((options) => options.some((o) => held.includes(o)));
      if (all) kept.push(product);
    }
    query = kept;
  }
  const nativeCount = query.length;
  const contributors = showHidden === true ? [] : providersOfKind(PROVIDER_KIND.searchContributor);
  const applied = [];
  let orderedBy = `native ProductSortingEnum ${orderBy}`;
  for (const provider of contributors) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const answer = await provider.fn({
        query, searchContext, showHidden, keywords, orderBy, storeId,
      });
      if (Array.isArray(answer?.query)) {
        query = answer.query;
        applied.push({ feature: provider.feature, kind: answer.ordered === true ? 'ordering' : 'filter' });
        if (answer.ordered === true) orderedBy = `${provider.feature} (${answer.sort ?? orderBy})`;
      }
    } catch (err) {
      applied.push({ feature: provider.feature, error: err.message });
    }
  }
  if (orderedBy.startsWith('native')) {
    query = [...query].sort((a, b) => (Number(a.displayOrder ?? 0) - Number(b.displayOrder ?? 0))
      || String(a.name).localeCompare(String(b.name)));
  }
  const total = query.length;
  const from = Number(pageIndex) * Number(pageSize);
  return {
    ok: true,
    items: query.slice(from, from + Number(pageSize)),
    totalCount: total,
    nativeCount,
    contributors: applied,
    contributorsAsked: contributors.length,
    orderedBy,
    showHidden: showHidden === true,
    pagedAfterContributors: true,
    through: 'IProductService.SearchProductsAsync (CAT-002 host)',
  };
}

/* ============================================== the pictures and documents ========== */

/**
 * AC-CAT-002-04-01 and 04-03: a product picture. The extension and the size are the ADM-008
 * policy's business (BR-CAT-003); the number of pictures a seller may add is the native
 * vendorsettings limit.
 */
export async function addProductPictureAsync({
  productId, fileName, contentType = null, bytes = null, customer = null, storeId = 1,
}) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const existing = await repository('ProductPicture')
    .getAllAsync((p) => Number(p.productId) === Number(productId));
  if (customer?.vendorId) {
    const maximum = await getSettingAsync('vendorsettings.maximumproductpicturesnumber', storeId);
    if (maximum !== undefined && maximum !== null && existing.length >= Number(maximum)) {
      return {
        ok: false,
        refused: true,
        maximum: Number(maximum),
        message: `A seller may add ${maximum} picture(s) to a product.`,
        native: true,
        pictureCreated: false,
      };
    }
  }
  const checked = await checkUploadAsync({
    contextCode: UPLOAD_CONTEXTS.picture,
    fileName,
    contentType,
    bytes: bytes ?? Buffer.alloc(0),
    actor: customer?.email ?? 'catalogue staff',
  });
  if (checked.ok !== true) {
    return {
      ok: false,
      refused: true,
      refusedByUploadPolicy: true,
      messageKey: checked.messageKey,
      message: checked.message,
      pictureCreated: false,
      rule: 'BR-CAT-003',
      owner: 'PRD-ADM-008',
    };
  }
  const picture = await repository('Picture').insertAsync({
    mimeType: contentType,
    seoFilename: fileName,
    altAttribute: product.name,
    isNew: false,
    createdOnUtc: now(),
  });
  const link = await repository('ProductPicture').insertAsync({
    productId: Number(productId),
    pictureId: picture.id,
    displayOrder: existing.length,
  });
  return {
    ok: true, picture, productPicture: link, pictureCreated: true, rule: 'BR-CAT-003',
  };
}

/** AC-CAT-002-04-02: a product document, which is an admin download like any other. */
export async function addProductDocumentAsync({
  productId, fileName, contentType = null, bytes = null, storeId = 1,
}) {
  const checked = await checkUploadAsync({
    contextCode: UPLOAD_CONTEXTS.document,
    fileName,
    contentType,
    bytes: bytes ?? Buffer.alloc(0),
    actor: 'catalogue staff',
  });
  if (checked.ok !== true) {
    return {
      ok: false,
      refused: true,
      refusedByUploadPolicy: true,
      messageKey: checked.messageKey,
      message: checked.message,
      downloadCreated: false,
      rule: 'BR-CAT-003',
      owner: 'PRD-ADM-008',
    };
  }
  const download = await repository('Download').insertAsync({
    downloadGuid: `product-${productId}-${Date.now()}`,
    contentType,
    filename: fileName,
    extension: fileName.includes('.') ? `.${fileName.split('.').pop()}` : null,
    bytes: bytes ? Buffer.byteLength(bytes) : 0,
    isNew: false,
    createdOnUtc: now(),
  });
  await repository('ProductDocument').insertAsync({
    productId: Number(productId), downloadId: download.id, createdOnUtc: now(),
  });
  return { ok: true, download, downloadCreated: true };
}

/* ============================================== the editor and the register ========= */

/** AC-CAT-002-01-02: the native ProductEditorSettings decide which fields the form shows. */
export async function productEditorFieldsAsync({ storeId = 1 } = {}) {
  const fields = ['sku', 'gtin', 'weight', 'dimensions', 'vendor', 'shortDescription', 'fullDescription', 'price', 'stockQuantity'];
  const hidden = [];
  for (const field of fields) {
    // eslint-disable-next-line no-await-in-loop
    const shown = await getSettingAsync(`producteditorsettings.${field.toLowerCase()}`, storeId);
    if (shown === false) hidden.push(field);
  }
  return {
    ok: true,
    fields: fields.filter((f) => !hidden.includes(f)),
    hidden,
    native: 'ProductEditorSettings',
  };
}

/** AC-CAT-002-03-01: the base units weight and dimensions are stored in. */
export async function measurementsAsync({ productId, storeId = 1 }) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const weightId = await getSettingAsync('measuresettings.baseweightid', storeId);
  const dimensionId = await getSettingAsync('measuresettings.basedimensionid', storeId);
  const weightUnit = weightId
    ? await repository('MeasureWeight').getByIdAsync(Number(weightId))
    : null;
  const dimensionUnit = dimensionId
    ? await repository('MeasureDimension').getByIdAsync(Number(dimensionId))
    : null;
  return {
    ok: true,
    weight: product.weightKg ?? product.weight ?? null,
    length: product.length ?? null,
    width: product.width ?? null,
    height: product.height ?? null,
    baseWeightUnit: weightUnit?.systemKeyword ?? weightUnit?.name ?? null,
    baseDimensionUnit: dimensionUnit?.systemKeyword ?? dimensionUnit?.name ?? null,
    usedBy: 'PRD-LOG shipping rates and documents',
  };
}

/** AC-CAT-002-05-04: who overrides the product service, and what the register says about it. */
export function overrideStateAsync() {
  const ours = ['IProductService', 'IPriceCalculationService', 'IOrderTotalCalculationService'];
  const overrides = extensionRegister()
    .filter((e) => e.mechanism === 'DI override' && ours.includes(e.target));
  // a second plugin that tried to own one of them never took effect, and the register keeps the
  // attempt so that the start-up check can report it (BR-ADM-001)
  const refused = refusedAttempts()
    .filter((e) => e.mechanism === 'DI override' && ours.includes(e.target));
  return {
    ok: true,
    overrides: overrides.map((e) => ({
      target: e.target,
      owner: e.owner,
      feature: e.feature,
      startupOrder: e.order ?? e.startupOrder ?? null,
      refused: false,
      conflictWith: null,
    })),
    refusedAttempts: refused.map((e) => ({
      target: e.target, owner: e.owner, feature: e.feature, conflictWith: e.conflictWith ?? null,
    })),
    doubleRegistrationWarnings: refused.length,
    providers: providers('IC-CAT-04').map((p) => ({
      feature: p.feature, name: p.name, kind: kindOf(p),
    })),
    rule: 'BR-CAT-031',
  };
}

/** A provider of this host, with its kind (IC-CAT-04). */
export function registerProductProvider({
  area, feature, name, kind = PROVIDER_KIND.guard, fn, order = undefined,
}) {
  return registerProvider('IC-CAT-04', {
    area, feature, name, kind, fn, ...(order === undefined ? {} : { order }),
  });
}

/** What the admin product list and the storefront need of a product's lifecycle. */
export async function productStateViewAsync({ productId, storeId = 1 }) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const state = await listingStateAsync(productId);
  return {
    ok: true,
    product,
    state: state?.state ?? LISTING_STATE.Draft,
    stateRecorded: state !== null,
    mandatory: await mandatoryFieldsAsync({ product, storeId }),
    pauseReasons: product.vendorId ? await pauseReasonsAsync(product.vendorId) : [],
    publishGateInstalled: providersOfKind(PROVIDER_KIND.publishGate).length > 0,
  };
}
