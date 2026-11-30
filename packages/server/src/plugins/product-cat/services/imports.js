// PRD-CAT-009 bulk import, export and the PDF catalogue, PRD-CAT-010 the import validation report,
// and PRD-CAT-038 the guided seller listing wizard.
//
// BR-CAT-012: a file is imported only after a validation run with zero errors - all or nothing -
// and the report is kept with the job (SM-CAT-08).
// BR-CAT-005: an import never sets Published; BR-CAT-008: an imported change to a listing on sale
// follows the same re-approval rule as a change made on the form.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { getSettingAsync } from '../../../core/settings.js';
import { resource } from '../../../core/messages.js';
import {
  insertProductAsync, updateProductAsync, mandatoryFieldsAsync, LISTING_STATE, listingStateAsync,
} from './products.js';
import { skuInUseAsync } from './identifiers.js';
import { schemaInForceAsync } from './schema.js';
import { policyCheckAsync, submitListingAsync } from './moderation.js';
import { vendorProductLimitAsync } from './listing-lifecycle.js';

const now = () => new Date().toISOString();
const jobRepo = () => repository('ImportJob');
const errorRepo = () => repository('ImportRowError');
const productRepo = () => repository('Product');
const wizardRepo = () => repository('ListingWizardSession');

/** SM-CAT-08, as the chapter states it. */
export const IMPORT_STATE = {
  Uploaded: 'Uploaded',
  Validated: 'Validated',
  Invalid: 'Invalid',
  Committed: 'Committed',
};
export const SM_CAT_08 = [
  { from: [null], event: 'file uploaded', to: IMPORT_STATE.Uploaded, effect: 'large-file warning if above threshold' },
  { from: [IMPORT_STATE.Uploaded], event: 'validation run', to: `${IMPORT_STATE.Validated} / ${IMPORT_STATE.Invalid}`, effect: 'report stored' },
  { from: [IMPORT_STATE.Validated], event: 'user commits', to: IMPORT_STATE.Committed, effect: 'counts stored; AUD-CAT-012' },
];

/** The formats the standard template comes in (AC-CAT-009-01-01 and 01-02). */
export const IMPORT_FORMATS = ['xlsx', 'csv', 'xml'];

/** The columns of the standard template this prototype reads. */
export const IMPORT_COLUMNS = [
  'Name', 'SKU', 'ShortDescription', 'FullDescription', 'Price', 'StockQuantity', 'Categories',
  'Manufacturer', 'TaxCategory', 'Published', 'VendorId', 'Gtin', 'WeightKg',
];

/* ============================================== the upload (SM-CAT-08) =========== */

/**
 * AC-CAT-009-01-04, AC-CAT-010-02-01 and AC-CAT-009-02-01: the upload itself. A format outside the
 * template is refused; a large file asks for confirmation first; a seller may import only where
 * the native vendor setting allows it.
 */
export async function uploadImportAsync({
  format, rows = [], fileName = null, confirmedLargeFile = false, customer = null, actor = null,
  storeId = 1,
}) {
  if (!await authorizeAsync('Catalog.ProductsImportExport', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Catalog.ProductsImportExport',
      message: 'Access denied: Catalog.ProductsImportExport is required.',
    };
  }
  if (customer?.vendorId) {
    const allowed = await getSettingAsync('vendorsettings.allowvendorstoimportproducts', storeId);
    if (allowed !== true) {
      return {
        ok: false,
        denied: true,
        native: true,
        setting: 'vendorsettings.allowvendorstoimportproducts',
        message: 'Sellers may not import products in this shop.',
      };
    }
  }
  if (!IMPORT_FORMATS.includes(String(format).toLowerCase())) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Cat.ImportFormatNotSupported',
      message: resource('Cat.ImportFormatNotSupported'),
      formats: IMPORT_FORMATS,
      jobCreated: false,
    };
  }
  const threshold = await getSettingAsync('cat.import.largefilerows', storeId);
  const large = threshold !== undefined && threshold !== null && rows.length > Number(threshold);
  if (large && confirmedLargeFile !== true) {
    return {
      ok: false,
      confirmationNeeded: true,
      messageKey: 'Cat.ImportLargeFile',
      message: resource('Cat.ImportLargeFile'),
      rows: rows.length,
      threshold: Number(threshold),
      jobCreated: false,
      canCancel: true,
    };
  }
  const job = await jobRepo().insertAsync({
    format: String(format).toLowerCase(),
    fileName,
    status: IMPORT_STATE.Uploaded,
    rows: rows.length,
    rowData: rows,
    created: 0,
    updated: 0,
    unchanged: 0,
    uploadedBy: actor ?? customer?.email ?? 'catalogue staff',
    vendorId: customer?.vendorId ?? null,
    uploadedOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    job,
    state: IMPORT_STATE.Uploaded,
    largeFile: large,
    thresholdStated: threshold !== undefined && threshold !== null,
    readAs: 'the same row model as the Excel import',
    splitFile: {
      on: await getSettingAsync('catalogsettings.exportimportsplitproductsfile', storeId) ?? null,
      rowsPerFile: await getSettingAsync('catalogsettings.exportimportproductscountinonefile', storeId) ?? null,
    },
  };
}

/* ============================================== CAT-010 the report ============== */

/**
 * AC-CAT-010-01-01: every row is checked - the required columns, the data types, the things it
 * names, the code, the category schema and the shop's prohibited rules - and the report says which
 * row, which column and what is wrong.
 */
export async function validateImportAsync({ jobId, customer = null, storeId = 1 }) {
  const job = await jobRepo().getByIdAsync(Number(jobId));
  if (!job) return { ok: false, message: 'no such import job' };
  for (const old of await errorRepo().getAllAsync((e) => Number(e.jobId) === Number(job.id))) {
    await errorRepo().deleteAsync(old);
  }
  const errors = [];
  const add = (rowNo, column, message) => errors.push({
    jobId: job.id, rowNo, column, message,
  });
  const seenSkus = new Map();
  const limit = job.vendorId
    ? await vendorProductLimitAsync({ vendorId: job.vendorId, storeId })
    : null;
  let newForVendor = 0;

  for (let i = 0; i < (job.rowData ?? []).length; i += 1) {
    const row = job.rowData[i];
    const rowNo = i + 2; // the header is row 1, as a spreadsheet counts
    for (const column of Object.keys(row)) {
      if (!IMPORT_COLUMNS.includes(column)) add(rowNo, column, `${column} is not a column of the template`);
    }
    if (!row.Name || String(row.Name).trim() === '') add(rowNo, 'Name', 'a product carries a name');
    if (row.Price !== undefined && row.Price !== null && Number.isNaN(Number(row.Price))) {
      add(rowNo, 'Price', 'the price is a number');
    }
    if (row.StockQuantity !== undefined && row.StockQuantity !== null
      && !Number.isInteger(Number(row.StockQuantity))) {
      add(rowNo, 'StockQuantity', 'the stock quantity is a whole number');
    }
    // the things a row names have to exist
    for (const name of String(row.Categories ?? '').split('>').map((c) => c.trim()).filter(Boolean)) {
      // eslint-disable-next-line no-await-in-loop
      const category = await repository('Category').getOneAsync((c) => c.name === name);
      if (!category) add(rowNo, 'Categories', `there is no category called ${name}`);
    }
    if (row.Manufacturer) {
      // eslint-disable-next-line no-await-in-loop
      const manufacturer = await repository('Manufacturer').getOneAsync((m) => m.name === row.Manufacturer);
      if (!manufacturer) add(rowNo, 'Manufacturer', `there is no manufacturer called ${row.Manufacturer}`);
    }
    if (row.TaxCategory) {
      // eslint-disable-next-line no-await-in-loop
      const tax = await repository('TaxCategory').getOneAsync((t) => t.name === row.TaxCategory);
      if (!tax) add(rowNo, 'TaxCategory', `there is no tax category called ${row.TaxCategory}`);
    }
    // the product code: unique in the shop and unique in the file
    // eslint-disable-next-line no-await-in-loop
    const existing = row.SKU
      ? await productRepo().getOneAsync((p) => String(p.sku ?? '').toLowerCase() === String(row.SKU).toLowerCase()
        && p.deleted !== true)
      : null;
    if (row.SKU) {
      if (seenSkus.has(String(row.SKU))) {
        add(rowNo, 'SKU', `the code ${row.SKU} is in this file twice (row ${seenSkus.get(String(row.SKU))})`);
      } else {
        seenSkus.set(String(row.SKU), rowNo);
      }
      if (!existing) {
        // eslint-disable-next-line no-await-in-loop
        const inUse = await skuInUseAsync({ sku: row.SKU });
        if (inUse.inUse) add(rowNo, 'SKU', `${resource('Cat.SkuDuplicate')} (${inUse.usedBy})`);
      }
    }
    // a seller's file: only its own products, and not more than it may hold
    if (job.vendorId) {
      if (existing && Number(existing.vendorId) !== Number(job.vendorId)) {
        add(rowNo, 'SKU', 'that product belongs to another seller');
      }
      if (row.VendorId !== undefined && row.VendorId !== null
        && Number(row.VendorId) !== Number(job.vendorId)) {
        add(rowNo, 'VendorId', 'a seller imports only its own products');
      }
      if (!existing) {
        newForVendor += 1;
        if (limit?.maximum !== null && limit?.maximum !== undefined
          && Number(limit.count) + newForVendor > Number(limit.maximum)) {
          add(rowNo, 'Name', `this row would take you past the maximum of ${limit.maximum} products`);
        }
      }
    }
    // what the categories of the row ask for (CAT-005) and what the shop forbids (CAT-021)
    const categoryIds = [];
    for (const name of String(row.Categories ?? '').split('>').map((c) => c.trim()).filter(Boolean)) {
      // eslint-disable-next-line no-await-in-loop
      const category = await repository('Category').getOneAsync((c) => c.name === name);
      if (category) categoryIds.push(category.id);
    }
    const shaped = {
      id: existing?.id ?? null,
      name: row.Name,
      fullDescription: row.FullDescription ?? existing?.fullDescription ?? null,
      price: row.Price ?? existing?.price ?? null,
      stockQuantity: row.StockQuantity ?? existing?.stockQuantity ?? null,
      gtin: row.Gtin ?? existing?.gtin ?? null,
      categoryIds,
      manageInventoryMethod: existing?.manageInventoryMethod ?? 0,
      pictures: existing ? undefined : [{ placeholder: true }],
    };
    for (const categoryId of categoryIds) {
      // eslint-disable-next-line no-await-in-loop
      const schema = await schemaInForceAsync({ categoryId, storeId });
      for (const field of schema.schema?.requiredFields ?? []) {
        if (shaped[field] === null || shaped[field] === undefined || String(shaped[field]).trim() === '') {
          add(rowNo, field, `${field} is required by the category ${schema.schema.categoryName}`);
        }
      }
    }
    // eslint-disable-next-line no-await-in-loop
    const policy = await policyCheckAsync({ product: shaped, storeId });
    for (const blocked of policy.blocked ?? []) {
      add(rowNo, 'Name', blocked.message ?? resource('Cat.ProhibitedContent', { 0: blocked.term ?? '' }));
    }
  }

  for (const error of errors) {
    // eslint-disable-next-line no-await-in-loop
    await errorRepo().insertAsync(error);
  }
  const status = errors.length === 0 ? IMPORT_STATE.Validated : IMPORT_STATE.Invalid;
  const saved = await jobRepo().updateAsync({
    ...job, status, validatedOnUtc: now(), errorCount: errors.length,
  });
  return {
    ok: true,
    job: saved,
    state: status,
    errors,
    errorCount: errors.length,
    checked: (job.rowData ?? []).length,
    policyOwner: 'PRD-CAT-021',
    reportKeptWithJob: true,
    rule: 'BR-CAT-012',
  };
}

export const importErrorsAsync = ({ jobId }) => errorRepo()
  .getAllAsync((e) => Number(e.jobId) === Number(jobId));

export const importJobsAsync = ({ storeId = 1 } = {}) => jobRepo()
  .getAllAsync((j) => Number(j.storeId) === Number(storeId));

/**
 * AC-CAT-010-01-02 and 01-03, AC-CAT-009-01-01 and 01-03: nothing is imported while the report has
 * an error; with a clean report the rows are created as drafts or matched by code and updated, the
 * counts are kept with the job and the commit is audited.
 */
export async function commitImportAsync({
  jobId, customer = null, actor = null, storeId = 1,
}) {
  const job = await jobRepo().getByIdAsync(Number(jobId));
  if (!job) return { ok: false, message: 'no such import job' };
  const errors = await importErrorsAsync({ jobId });
  if (job.status !== IMPORT_STATE.Validated || errors.length > 0) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Cat.ImportHasErrors',
      message: resource('Cat.ImportHasErrors'),
      errorCount: errors.length,
      reportDownload: `/api/catalogue/imports/${jobId}/report`,
      imported: 0,
      rule: 'BR-CAT-012',
    };
  }
  const by = actor ?? customer?.email ?? 'catalogue staff';
  let created = 0;
  let updated = 0;
  let unchanged = 0;
  const reapproved = [];
  for (const row of job.rowData ?? []) {
    const categoryIds = [];
    for (const name of String(row.Categories ?? '').split('>').map((c) => c.trim()).filter(Boolean)) {
      // eslint-disable-next-line no-await-in-loop
      const category = await repository('Category').getOneAsync((c) => c.name === name);
      if (category) categoryIds.push(category.id);
    }
    const values = {
      name: row.Name,
      shortDescription: row.ShortDescription ?? null,
      fullDescription: row.FullDescription ?? null,
      price: row.Price === undefined || row.Price === null ? null : Number(row.Price),
      stockQuantity: row.StockQuantity === undefined || row.StockQuantity === null
        ? null : Number(row.StockQuantity),
      gtin: row.Gtin ?? null,
      weightKg: row.WeightKg === undefined || row.WeightKg === null ? null : Number(row.WeightKg),
      categoryIds,
    };
    // eslint-disable-next-line no-await-in-loop
    const existing = row.SKU
      ? await productRepo().getOneAsync((p) => String(p.sku ?? '').toLowerCase() === String(row.SKU).toLowerCase()
        && p.deleted !== true)
      : null;
    if (!existing) {
      // eslint-disable-next-line no-await-in-loop
      const made = await insertProductAsync({
        product: { ...values, sku: row.SKU ?? null, published: false },
        customer,
        actor: by,
        storeId,
        path: 'ImportManager',
        source: 'import',
      });
      if (made.ok === true) created += 1;
      continue;
    }
    const changed = Object.entries(values)
      .some(([field, value]) => value !== null && String(existing[field] ?? '') !== String(value));
    if (!changed) { unchanged += 1; continue; }
    // eslint-disable-next-line no-await-in-loop
    const state = await listingStateAsync(existing.id);
    // eslint-disable-next-line no-await-in-loop
    const saved = await updateProductAsync({
      product: existing.id,
      changes: values,
      customer,
      actor: by,
      storeId,
      path: 'ImportManager',
      source: 'import',
    });
    if (saved.ok === true) {
      updated += 1;
      // eslint-disable-next-line no-await-in-loop
      const after = await listingStateAsync(existing.id);
      if ((state?.state ?? null) !== (after?.state ?? null)) {
        reapproved.push({
          productId: existing.id, from: state?.state ?? null, to: after?.state ?? null,
        });
      }
    }
  }
  const saved = await jobRepo().updateAsync({
    ...job,
    status: IMPORT_STATE.Committed,
    created,
    updated,
    unchanged,
    committedBy: by,
    committedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-CAT-012',
    area: 'CAT',
    feature: 'PRD-CAT-010',
    entity: 'ImportJob',
    entityId: saved.id,
    actor: by,
    storeId,
    after: {
      created, updated, unchanged, rows: job.rows, format: job.format, fileName: job.fileName,
    },
  });
  return {
    ok: true,
    job: saved,
    state: IMPORT_STATE.Committed,
    created,
    updated,
    unchanged,
    publishedByFile: false,
    reapproved,
    auditEvent: 'AUD-CAT-012',
    rule: 'BR-CAT-012',
  };
}

/* ============================================== CAT-009 the export ============== */

/**
 * AC-CAT-009-03-01 and 03-02: the export and the PDF catalogue; a seller gets only its own
 * products, and a large file is written in parts where the shop says so.
 */
export async function exportProductsAsync({
  format = 'xlsx', customer = null, storeId = 1, filter = {},
}) {
  if (!await authorizeAsync('Catalog.ProductsImportExport', customer)) {
    return {
      ok: false,
      denied: true,
      permission: 'Catalog.ProductsImportExport',
      message: 'Access denied: Catalog.ProductsImportExport is required.',
    };
  }
  if (!['xlsx', 'xml', 'pdf'].includes(String(format).toLowerCase())) {
    return { ok: false, message: `${format} is not an export format` };
  }
  const all = await productRepo().getAllAsync((p) => p.deleted !== true
    && (filter.keywords === undefined || filter.keywords === null
      || String(p.name ?? '').toLowerCase().includes(String(filter.keywords).toLowerCase())));
  const rows = customer?.vendorId
    ? all.filter((p) => Number(p.vendorId) === Number(customer.vendorId))
    : all;
  const split = await getSettingAsync('catalogsettings.exportimportsplitproductsfile', storeId);
  const perFile = await getSettingAsync('catalogsettings.exportimportproductscountinonefile', storeId);
  const files = split === true && perFile
    ? Math.max(1, Math.ceil(rows.length / Number(perFile)))
    : 1;
  return {
    ok: true,
    format: String(format).toLowerCase(),
    rows: rows.map((p) => ({
      Name: p.name,
      SKU: p.sku,
      Price: p.price,
      StockQuantity: p.stockQuantity,
      Published: p.published === true,
      VendorId: p.vendorId ?? null,
    })),
    count: rows.length,
    files,
    splitFile: split === true,
    rowsPerFile: perFile ?? null,
    ownProductsOnly: Boolean(customer?.vendorId),
    native: format === 'pdf' ? 'DownloadCatalogAsPdf' : (format === 'xml' ? 'ExportXmlAll' : 'ExportExcelAll'),
  };
}

/* ============================================== CAT-038 the wizard ============= */

/** The steps the chapter names, in order. */
export const WIZARD_STEPS = [
  'category', 'identification', 'attributes', 'pricing', 'media', 'compliance', 'tax',
];

/**
 * AC-CAT-038-01-01: once a category is chosen, each step shows the fields that category asks for,
 * the required ones marked.
 */
export async function wizardStepsAsync({ categoryId = null, storeId = 1 }) {
  const schema = categoryId === null
    ? { schema: null }
    : await schemaInForceAsync({ categoryId, storeId });
  const required = schema.schema?.requiredFields ?? [];
  const requiredAttributes = [];
  for (const id of schema.schema?.requiredSpecificationAttributeIds ?? []) {
    // eslint-disable-next-line no-await-in-loop
    const attribute = await repository('SpecificationAttribute').getByIdAsync(Number(id));
    if (attribute) requiredAttributes.push(attribute.name);
  }
  const fieldsFor = {
    category: ['categoryIds'],
    identification: ['name', 'sku', 'gtin', 'shortDescription', 'fullDescription'],
    attributes: requiredAttributes,
    pricing: ['price'],
    media: ['pictures'],
    compliance: required.filter((f) => !['name', 'price', 'gtin', 'shortDescription'].includes(f)),
    tax: ['taxCategoryId'],
  };
  return {
    ok: true,
    steps: WIZARD_STEPS.map((step) => ({
      step,
      fields: (fieldsFor[step] ?? []).map((field) => ({
        field,
        required: ['name', 'fullDescription', 'price', 'categoryIds', 'pictures'].includes(field)
          || required.includes(field)
          || requiredAttributes.includes(field),
      })),
    })),
    fromSchema: schema.schema
      ? { category: schema.schema.categoryName, requiredFields: required, requiredAttributes }
      : null,
    schemaOwner: 'PRD-CAT-005',
  };
}

/**
 * AC-CAT-038-01-02 and 01-03: a step with a missing required field is not left, and the listing is
 * a draft product from the first save, so the wizard resumes where it stopped.
 */
export async function saveWizardStepAsync({
  sessionKey = null, step, values = {}, customer = null, actor = null, storeId = 1,
}) {
  if (!WIZARD_STEPS.includes(step)) return { ok: false, message: `${step} is not a step of the wizard` };
  const by = actor ?? customer?.email ?? 'seller';
  let session = sessionKey
    ? await wizardRepo().getOneAsync((w) => w.sessionKey === sessionKey)
    : null;
  if (!session) {
    session = await wizardRepo().insertAsync({
      sessionKey: sessionKey ?? `wizard-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      owner: by,
      productId: null,
      values: {},
      completedSteps: [],
      storeId: Number(storeId),
      createdOnUtc: now(),
    });
  }
  const merged = { ...session.values, ...values };
  const steps = await wizardStepsAsync({
    categoryId: (merged.categoryIds ?? [])[0] ?? null, storeId,
  });
  const thisStep = steps.steps.find((s) => s.step === step);
  const missing = (thisStep?.fields ?? [])
    .filter((f) => f.required)
    .filter((f) => {
      if (f.field === 'pictures') return (merged.pictures ?? []).length === 0;
      if (f.field === 'categoryIds') return (merged.categoryIds ?? []).length === 0;
      const value = merged[f.field];
      return value === undefined || value === null || String(value).trim() === '';
    })
    .map((f) => f.field);
  // the listing exists as a draft from the first save, so nothing typed is lost
  let productId = session.productId;
  if (!productId && merged.name) {
    const created = await insertProductAsync({
      product: {
        name: merged.name,
        shortDescription: merged.shortDescription ?? null,
        fullDescription: merged.fullDescription ?? null,
        price: merged.price ?? null,
        stockQuantity: merged.stockQuantity ?? null,
        categoryIds: merged.categoryIds ?? [],
        taxCategoryId: merged.taxCategoryId ?? null,
      },
      customer,
      actor: by,
      storeId,
      path: 'CAT-038 wizard',
      source: 'wizard',
    });
    if (created.ok === true) productId = created.product.id;
  } else if (productId) {
    await updateProductAsync({
      product: productId,
      changes: {
        name: merged.name,
        shortDescription: merged.shortDescription ?? null,
        fullDescription: merged.fullDescription ?? null,
        price: merged.price ?? null,
        stockQuantity: merged.stockQuantity ?? null,
        categoryIds: merged.categoryIds ?? [],
        taxCategoryId: merged.taxCategoryId ?? null,
      },
      customer,
      actor: by,
      storeId,
      path: 'CAT-038 wizard',
      source: 'wizard',
    });
  }
  const completed = missing.length === 0
    ? [...new Set([...(session.completedSteps ?? []), step])]
    : (session.completedSteps ?? []).filter((s) => s !== step);
  const saved = await wizardRepo().updateAsync({
    ...session, values: merged, completedSteps: completed, productId, changedOnUtc: now(),
  });
  if (missing.length > 0) {
    return {
      ok: false,
      stepLeft: false,
      step,
      messageKey: 'Cat.MandatoryFieldMissing',
      message: resource('Cat.MandatoryFieldMissing', { 0: missing.join(', ') }),
      missing,
      session: saved,
      productId,
      state: productId ? LISTING_STATE.Draft : null,
    };
  }
  const next = WIZARD_STEPS[WIZARD_STEPS.indexOf(step) + 1] ?? null;
  return {
    ok: true,
    stepLeft: true,
    step,
    next,
    session: saved,
    productId,
    state: productId ? LISTING_STATE.Draft : null,
  };
}

/** AC-CAT-038-01-03: where the wizard starts again. */
export async function resumeWizardAsync({ sessionKey }) {
  const session = await wizardRepo().getOneAsync((w) => w.sessionKey === sessionKey);
  if (!session) return { ok: false, message: 'no such wizard session' };
  const firstIncomplete = WIZARD_STEPS.find((s) => !(session.completedSteps ?? []).includes(s))
    ?? WIZARD_STEPS[WIZARD_STEPS.length - 1];
  const state = session.productId ? await listingStateAsync(session.productId) : null;
  return {
    ok: true,
    session,
    productId: session.productId,
    state: state?.state ?? null,
    resumeAt: firstIncomplete,
    completedSteps: session.completedSteps ?? [],
    values: session.values ?? {},
  };
}

/**
 * AC-CAT-038-01-04: submitting from the wizard is the same submission as from the form, with the
 * same checks (CAT-022).
 */
export async function submitWizardAsync({
  sessionKey, customer = null, actor = null, storeId = 1,
}) {
  const session = await wizardRepo().getOneAsync((w) => w.sessionKey === sessionKey);
  if (!session) return { ok: false, message: 'no such wizard session' };
  if (!session.productId) return { ok: false, message: 'nothing has been entered yet' };
  const product = await productRepo().getByIdAsync(Number(session.productId));
  const mandatory = await mandatoryFieldsAsync({ product, storeId });
  if (mandatory.ok !== true) {
    return {
      ok: false,
      messageKey: 'Cat.MandatoryFieldMissing',
      message: mandatory.message,
      missing: mandatory.missing,
      submitted: false,
    };
  }
  const submitted = await submitListingAsync({
    productId: session.productId, customer, actor, storeId, path: 'CAT-038 wizard',
  });
  if (submitted.ok === true) {
    await wizardRepo().updateAsync({
      ...session, submittedOnUtc: now(), completedSteps: [...WIZARD_STEPS],
    });
  }
  return {
    ...submitted, submitted: submitted.ok === true, sameChecksAs: 'the product form (PRD-CAT-022)',
  };
}
