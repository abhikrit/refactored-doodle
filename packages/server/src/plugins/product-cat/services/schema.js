// PRD-CAT-005 category attribute schema and listing quality rules, and PRD-CAT-032 the catalogue
// audit log.
//
// BR-CAT-009: a schema change is a draft version until a different user with
// Misc.Catalogue.Schema.Approve approves it; it then applies to submissions made after approval,
// and listings already published that miss a new required field stay published and are listed for
// their owners.
// BR-CAT-010: missing required fields block a submission; an image-quality finding only warns.
// BR-CAT-002: the union of the required sets of every category a listing is in is what it must
// meet, which this module answers to the CAT-002 host through its provider.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { withAuditContextAsync } from '../../../core/audit-context.js';
import { registerProvider } from '../../../core/providers.js';
import { productSpecificationsAsync } from './attributes.js';

const now = () => new Date().toISOString();
const schemaRepo = () => repository('CategorySchema');
const versionRepo = () => repository('CategorySchemaVersion');

/** SM-CAT-10, as the chapter states it for a schema version. */
export const SCHEMA_STATE = { Draft: 'Draft', Approved: 'Approved', Rejected: 'Rejected' };

export const SM_CAT_10 = [
  { from: null, trigger: 'a user with Schema.CreateEditDelete saves a change', to: SCHEMA_STATE.Draft, action: 'Cat.SchemaChangePending' },
  {
    from: SCHEMA_STATE.Draft,
    trigger: 'a different user with Schema.Approve decides',
    guard: 'not the author',
    to: `${SCHEMA_STATE.Approved} / ${SCHEMA_STATE.Rejected}`,
    action: 'AUD-CAT-003 with the old and new required sets',
  },
];

export const schemasAsync = ({ storeId = 1 } = {}) => schemaRepo()
  .getAllAsync((s) => Number(s.storeId) === Number(storeId));

export const versionsAsync = ({ schemaId = null, status = null } = {}) => versionRepo()
  .getAllAsync((v) => (schemaId === null || Number(v.schemaId) === Number(schemaId))
    && (status === null || v.status === status));

/** What the requirements page shows: the sets in force, and the changes waiting for a second person. */
export async function schemasViewAsync({ storeId = 1 } = {}) {
  const nameOf = async (ids) => {
    const names = [];
    for (const id of ids ?? []) {
      // eslint-disable-next-line no-await-in-loop
      const attribute = await repository('SpecificationAttribute').getByIdAsync(Number(id));
      names.push(attribute?.name ?? `attribute ${id}`);
    }
    return names;
  };
  const schemas = [];
  for (const schema of await schemasAsync({ storeId })) {
    if ((schema.approvedVersion ?? null) === null) continue;
    schemas.push({
      ...schema,
      requiredSpecificationAttributeNames: await nameOf(schema.requiredSpecificationAttributeIds),
      approvedBy: (await versionsAsync({ schemaId: schema.id }))
        .find((v) => v.version === schema.approvedVersion)?.decidedBy ?? null,
    });
  }
  const pending = [];
  for (const version of await versionsAsync({ status: SCHEMA_STATE.Draft })) {
    const category = await repository('Category').getByIdAsync(Number(version.categoryId));
    pending.push({
      ...version,
      categoryName: category?.name ?? `category ${version.categoryId}`,
      createdBy: version.authoredBy,
      requiredSpecificationAttributeNames: await nameOf(version.requiredSpecificationAttributeIds),
    });
  }
  return { ok: true, schemas, pending };
}

/**
 * AC-CAT-005-03-01: a change is a draft version with message Cat.SchemaChangePending and has no
 * effect until someone else approves it.
 */
export async function saveSchemaAsync({
  categoryId, requiredSpecificationAttributeIds = [], requiredFields = [], inheritToSubcategories = true,
  minimumImagePixels = null, valueRules = null, customer = null, actor = null, storeId = 1,
}) {
  const allowed = await authorizeAsync('Misc.Catalogue.Schema.CreateEditDelete', customer);
  if (allowed !== true) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Schema.CreateEditDelete',
      message: 'Access denied: Misc.Catalogue.Schema.CreateEditDelete is required.',
      nothingChanged: true,
    };
  }
  const category = await repository('Category').getByIdAsync(Number(categoryId));
  if (!category) return { ok: false, message: 'no such category' };
  const existing = await schemaRepo().getOneAsync((s) => Number(s.categoryId) === Number(categoryId)
    && Number(s.storeId) === Number(storeId));
  const schema = existing ?? await schemaRepo().insertAsync({
    categoryId: Number(categoryId),
    categoryName: category.name,
    requiredSpecificationAttributeIds: [],
    requiredFields: [],
    inheritToSubcategories: true,
    minimumImagePixels: null,
    // AC-AI-002-04-01 reads the category's value rules off this schema; CAT-005 owns them, and
    // AI-002 only reads them, so there is one schema and one owner
    valueRules: [],
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  const version = await versionRepo().insertAsync({
    schemaId: schema.id,
    categoryId: Number(categoryId),
    version: (await versionsAsync({ schemaId: schema.id })).length + 1,
    requiredSpecificationAttributeIds: requiredSpecificationAttributeIds.map(Number),
    requiredFields,
    inheritToSubcategories: inheritToSubcategories === true,
    minimumImagePixels: minimumImagePixels === null ? null : Number(minimumImagePixels),
    valueRules: valueRules ?? [],
    status: SCHEMA_STATE.Draft,
    authoredBy: actor ?? customer?.email ?? 'catalogue staff',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    schema,
    version,
    status: SCHEMA_STATE.Draft,
    messageKey: 'Cat.SchemaChangePending',
    message: resource('Cat.SchemaChangePending'),
    inForce: false,
    rule: 'BR-CAT-009',
    states: SM_CAT_10,
  };
}

/**
 * AC-CAT-005-03-01 and 03-03: the second person decides, and who, when and the old and new
 * required sets are audited.
 */
export async function decideSchemaVersionAsync({
  versionId, decision, customer = null, actor = null, storeId = 1,
}) {
  const version = await versionRepo().getByIdAsync(Number(versionId));
  if (!version) return { ok: false, message: 'no such schema version' };
  if (version.status !== SCHEMA_STATE.Draft) {
    return { ok: false, message: `this version is ${version.status}` };
  }
  const allowed = await authorizeAsync('Misc.Catalogue.Schema.Approve', customer);
  if (allowed !== true) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Schema.Approve',
      message: 'Access denied: Misc.Catalogue.Schema.Approve is required.',
      nothingChanged: true,
    };
  }
  const by = actor ?? customer?.email ?? 'catalogue manager';
  if (String(version.authoredBy).toLowerCase() === String(by).toLowerCase()) {
    return {
      ok: false,
      refused: true,
      message: 'a schema change is approved by someone other than the person who made it',
      rule: 'BR-CAT-009',
      nothingChanged: true,
    };
  }
  const schema = await schemaRepo().getByIdAsync(Number(version.schemaId));
  const before = {
    requiredSpecificationAttributeIds: schema.requiredSpecificationAttributeIds ?? [],
    requiredFields: schema.requiredFields ?? [],
  };
  const approved = decision === 'approve';
  const savedVersion = await versionRepo().updateAsync({
    ...version,
    status: approved ? SCHEMA_STATE.Approved : SCHEMA_STATE.Rejected,
    decidedBy: by,
    decidedOnUtc: now(),
  });
  let savedSchema = schema;
  if (approved) {
    savedSchema = await schemaRepo().updateAsync({
      ...schema,
      requiredSpecificationAttributeIds: version.requiredSpecificationAttributeIds ?? [],
      requiredFields: version.requiredFields ?? [],
      inheritToSubcategories: version.inheritToSubcategories === true,
      minimumImagePixels: version.minimumImagePixels ?? null,
      valueRules: version.valueRules ?? [],
      approvedVersion: savedVersion.version,
      approvedOnUtc: now(),
    });
  }
  await auditAsync({
    event: 'AUD-CAT-003',
    area: 'CAT',
    feature: 'PRD-CAT-005',
    entity: 'CategorySchemaVersion',
    entityId: savedVersion.id,
    actor: by,
    storeId,
    before,
    after: {
      status: savedVersion.status,
      requiredSpecificationAttributeIds: savedVersion.requiredSpecificationAttributeIds ?? [],
      requiredFields: savedVersion.requiredFields ?? [],
      decidedBy: by,
      decidedOnUtc: savedVersion.decidedOnUtc,
    },
  });
  return {
    ok: true,
    version: savedVersion,
    schema: savedSchema,
    appliesTo: approved ? 'submissions made from now on' : null,
    rule: 'BR-CAT-009',
  };
}

/** The schema in force for a category, following the inheritance of its parents. */
export async function schemaInForceAsync({ categoryId, storeId = 1 }) {
  const chain = [];
  let current = await repository('Category').getByIdAsync(Number(categoryId));
  while (current) {
    chain.push(current);
    // eslint-disable-next-line no-await-in-loop
    current = current.parentCategoryId
      ? await repository('Category').getByIdAsync(Number(current.parentCategoryId))
      : null;
  }
  const own = await schemaRepo().getOneAsync((s) => Number(s.categoryId) === Number(categoryId)
    && Number(s.storeId) === Number(storeId));
  if (own && (own.approvedVersion ?? null) !== null) {
    return { ok: true, schema: own, inheritedFrom: null };
  }
  for (const ancestor of chain.slice(1)) {
    // eslint-disable-next-line no-await-in-loop
    const schema = await schemaRepo().getOneAsync((s) => Number(s.categoryId) === Number(ancestor.id)
      && Number(s.storeId) === Number(storeId));
    if (schema && (schema.approvedVersion ?? null) !== null && schema.inheritToSubcategories === true) {
      return { ok: true, schema, inheritedFrom: ancestor.name };
    }
  }
  return { ok: true, schema: null, inheritedFrom: null };
}

/**
 * AC-CAT-005-01-01 to 01-03: what a listing is missing against the schemas of all its categories -
 * the union of the required sets, with inheritance.
 */
export async function schemaGapsAsync({ product, storeId = 1 }) {
  const categoryIds = (product?.categoryIds ?? []).map(Number);
  const required = new Map();
  const schemas = [];
  for (const categoryId of categoryIds) {
    // eslint-disable-next-line no-await-in-loop
    const found = await schemaInForceAsync({ categoryId, storeId });
    if (!found.schema) continue;
    schemas.push({ ...found.schema, inheritedFrom: found.inheritedFrom });
    for (const attributeId of found.schema.requiredSpecificationAttributeIds ?? []) {
      required.set(`attribute:${attributeId}`, { kind: 'attribute', attributeId });
    }
    for (const field of found.schema.requiredFields ?? []) {
      required.set(`field:${field}`, { kind: 'field', field });
    }
  }
  if (required.size === 0) {
    return {
      ok: true, missing: [], schemas, required: [], rule: 'BR-CAT-002',
    };
  }
  const specifications = product?.id
    ? (await productSpecificationsAsync({ productId: product.id })).specifications
    : [];
  const missing = [];
  for (const entry of required.values()) {
    if (entry.kind === 'attribute') {
      const has = specifications.some((s) => Number(s.specificationAttributeId) === Number(entry.attributeId)
        && (s.value !== null && String(s.value).trim() !== ''));
      if (!has) {
        // eslint-disable-next-line no-await-in-loop
        const attribute = await repository('SpecificationAttribute').getByIdAsync(Number(entry.attributeId));
        missing.push(attribute?.name ?? `attribute ${entry.attributeId}`);
      }
      continue;
    }
    const value = product?.[entry.field];
    if (value === null || value === undefined || String(value).trim() === '') missing.push(entry.field);
  }
  return {
    ok: missing.length === 0,
    missing,
    schemas,
    required: [...required.values()],
    messageKey: missing.length ? 'Cat.MandatoryFieldMissing' : null,
    message: missing.length ? resource('Cat.MandatoryFieldMissing', { 0: missing.join(', ') }) : null,
    rule: 'BR-CAT-002',
  };
}

/** The CAT-002 host asks this when it checks the mandatory fields of a listing. */
export function registerSchemaProvider() {
  return registerProvider('IC-CAT-04', {
    kind: 'mandatory-fields',
    area: 'CAT',
    feature: 'PRD-CAT-005',
    name: 'the required set of the category schemas',
    fn: async ({ product, storeId }) => schemaGapsAsync({ product, storeId }),
  });
}

/**
 * AC-CAT-005-02-01 and 02-02: the quality check a seller runs before submitting. Missing fields
 * block; a picture smaller than the configured minimum only warns (BR-CAT-010).
 */
export async function qualityCheckAsync({ productId, storeId = 1 }) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const { mandatoryFieldsAsync } = await import('./products.js');
  const mandatory = await mandatoryFieldsAsync({ product, storeId });
  const gaps = await schemaGapsAsync({ product, storeId });
  const pictures = await repository('ProductPicture')
    .getAllAsync((p) => Number(p.productId) === Number(productId));
  const schemaMinimum = gaps.schemas
    .map((s) => s.minimumImagePixels)
    .filter((v) => v !== null && v !== undefined)
    .sort((a, b) => Number(b) - Number(a))[0] ?? null;
  const settingMinimum = await getSettingAsync('cat.quality.minimumimagepixels', storeId);
  const minimum = schemaMinimum ?? (settingMinimum ?? null);
  const warnings = [];
  if (minimum !== null) {
    for (const link of pictures) {
      // eslint-disable-next-line no-await-in-loop
      const picture = await repository('Picture').getByIdAsync(Number(link.pictureId));
      const pixels = Number(picture?.widthPixels ?? 0) * Number(picture?.heightPixels ?? 0);
      if (picture && pixels > 0 && pixels < Number(minimum)) {
        warnings.push({
          pictureId: picture.id,
          messageKey: 'Cat.ImageQualityLow',
          message: resource('Cat.ImageQualityLow'),
          pixels,
          minimum: Number(minimum),
        });
      }
    }
  }
  const blocking = [...new Set([...(mandatory.missing ?? []), ...(gaps.missing ?? [])])];
  return {
    ok: blocking.length === 0,
    maySubmit: blocking.length === 0,
    missing: blocking,
    messageKey: blocking.length ? 'Cat.MandatoryFieldMissing' : null,
    message: blocking.length ? resource('Cat.MandatoryFieldMissing', { 0: blocking.join(', ') }) : null,
    warnings,
    warningsOnly: warnings.length > 0 && blocking.length === 0,
    minimumImagePixels: minimum,
    minimumStated: minimum !== null,
    rule: 'BR-CAT-010',
  };
}

/**
 * AC-CAT-005-03-02: the listings already published that miss a new required field. They stay
 * published and are listed here for their owners.
 */
export async function schemaGapsViewAsync({ vendorId = null, storeId = 1 } = {}) {
  const products = await repository('Product').getAllAsync((p) => p.deleted !== true
    && p.published === true
    && (vendorId === null || Number(p.vendorId) === Number(vendorId)));
  const rows = [];
  for (const product of products) {
    // eslint-disable-next-line no-await-in-loop
    const gaps = await schemaGapsAsync({ product, storeId });
    if (gaps.missing.length === 0) continue;
    const vendor = product.vendorId
      ? await repository('Vendor').getByIdAsync(Number(product.vendorId))
      : null;
    rows.push({
      productId: product.id,
      name: product.name,
      productName: product.name,
      vendorId: product.vendorId ?? null,
      vendorName: vendor?.name ?? null,
      missing: gaps.missing,
      stillPublished: product.published === true,
    });
  }
  return {
    ok: true,
    gaps: rows,
    unpublished: 0,
    note: 'a listing that misses a new required field stays on sale and must meet the schema at its next submission',
    rule: 'BR-CAT-009',
  };
}

/* ============================================== PRD-CAT-032 the audit log ========== */

/**
 * AC-CAT-032-01-02: a view of the product edit page is recorded with the user, the time and the
 * address (AUD-CAT-011), which is what the CAT action filter on the GET does.
 */
export async function recordListingViewAsync({
  productId, customer = null, ipAddress = null, storeId = 1,
}) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  // The address is a field of the audit context in 5.00.1 (IWebHelper), not an argument of the
  // event, so the view is written inside the context of the request that served the page.
  await withAuditContextAsync({
    actor: customer?.email ?? 'a staff user',
    ipAddress: ipAddress ?? null,
    storeId,
  }, () => auditAsync({
    event: 'AUD-CAT-011',
    area: 'CAT',
    feature: 'PRD-CAT-032',
    entity: 'Product',
    entityId: Number(productId),
    actor: customer?.email ?? 'a staff user',
    storeId,
    after: { viewed: true },
    note: 'the product edit page was opened (CAT action filter on Admin ProductController.Edit GET)',
  }));
  return {
    ok: true, recorded: true, event: 'AUD-CAT-011', filter: 'Admin ProductController.Edit [GET]',
  };
}

/**
 * AC-CAT-032-01-01 and 01-03: the audit tab of a listing - every change, state change and
 * approval decision with time, user, address, field and the old and new values - for a holder of
 * Misc.Catalogue.Audit.View and nobody else.
 */
export async function listingAuditAsync({ productId, customer = null, storeId = 1 }) {
  const allowed = await authorizeAsync('Misc.Catalogue.Audit.View', customer);
  if (allowed !== true) {
    return {
      ok: false,
      denied: true,
      permission: 'Misc.Catalogue.Audit.View',
      message: 'Access denied: Misc.Catalogue.Audit.View is required.',
    };
  }
  const { auditTrailAsync } = await import('../../../core/audit.js');
  const forProduct = await auditTrailAsync({ entity: 'Product', entityId: Number(productId) });
  const forState = await auditTrailAsync({ entity: 'ListingState', entityId: Number(productId) });
  const entries = [...forProduct, ...forState]
    .sort((a, b) => String(b.at ?? b.createdOnUtc).localeCompare(String(a.at ?? a.createdOnUtc)))
    .map((e) => ({
      at: e.at ?? e.createdOnUtc,
      event: e.event,
      actor: e.actor,
      ipAddress: e.ipAddress ?? null,
      before: e.before ?? null,
      after: e.after ?? null,
      note: e.note ?? null,
    }));
  return {
    ok: true,
    productId: Number(productId),
    entries,
    source: 'PRD-SEC-004, which keeps the old and new values',
    storeId: Number(storeId),
  };
}
