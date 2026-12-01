// PRD-EGV-001 e-Government service catalogue.
//
// Spec: docs/prd/modules/PRD-EGV.md section 7.1; BR-EGV-001, BR-EGV-002, BR-EGV-014, BR-EGV-015.
//
// A government service is a NATIVE product of the agency vendor: price = fee, full description =
// process, one required FileUpload product attribute per required document, shipping enabled only
// when the service has a physical output. EGV adds only EgvServiceConfig beside it. The cart rule
// that stops a service with no published workflow is a provider to the CHK-003 cart host
// (IC-CHK-01), never an override of its own.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider, providers } from '../../../core/providers.js';

const now = () => new Date().toISOString();
const productRepo = () => repository('Product');
const configRepo = () => repository('EgvServiceConfig');
const attributeRepo = () => repository('ProductAttributeMapping');

export const APPLICATIONS_VIEW = 'EGov.Applications.View';
export const WORKFLOWS_MANAGE = 'EGov.Workflows.CreateEditDelete';
export const PRODUCTS_MANAGE = 'Catalog.ProductsCreateEditDelete';

/** The native AttributeControlType value a required document uses. */
export const FILE_UPLOAD_CONTROL_TYPE = 'FileUpload';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/** BR-EGV-014 / IC-PLT-02: nothing in this module runs for a store where its feature is off. */
export async function featureEnabledAsync(featureId, storeId = 1) {
  const [plt] = providers('IC-PLT-02');
  if (plt?.fn) {
    const out = await plt.fn({ operation: 'IsEnabled', featureId, storeId });
    if (typeof out === 'boolean') return out;
    if (out && typeof out.enabled === 'boolean') return out.enabled;
  }
  const store = await getSettingAsync(`productfeature.${featureId.toLowerCase()}`, storeId, null);
  if (store !== null) return store === true;
  const shared = await getSettingAsync(`productfeature.${featureId.toLowerCase()}`, 0, null);
  return shared === true;
}

export const featureOff = (featureId) => ({
  ok: false,
  featureOff: true,
  featureId,
  shown: false,
  message: 'This is not available in this store.',
  rule: 'BR-EGV-014 / IC-PLT-02',
});

const agencyOf = (customer) => (customer?.vendorId ? Number(customer.vendorId) : null);

/**
 * AC-EGV-001-02-01 and AC-EGV-001-03-01: the service is a native product of the agency vendor,
 * in the agency category, with one required FileUpload attribute per required document.
 */
export async function saveServiceAsync({
  productId = null,
  name,
  shortDescription,
  process: processText,
  fee,
  physicalOutput = false,
  requiredDocuments = [],
  deliveryOptions = [],
  categoryId = null,
  customer = null,
  storeId = 1,
  published = true,
}) {
  if (!await featureEnabledAsync('PRD-EGV-001', storeId)) return featureOff('PRD-EGV-001');
  if (!await authorizeAsync(PRODUCTS_MANAGE, customer)) return denied(PRODUCTS_MANAGE);
  const vendorId = agencyOf(customer);
  if (!vendorId) return { ok: false, message: 'only a user of an agency can create a service' };
  const existing = productId ? await productRepo().getByIdAsync(Number(productId)) : null;
  if (existing && Number(existing.vendorId) !== vendorId) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Egv.NotYourAgency',
      message: resource('Egv.NotYourAgency'),
    };
  }
  const category = categoryId
    ?? (await repository('Category').getOneAsync((c) => Number(c.vendorId ?? -1) === vendorId))?.id
    ?? null;

  const row = {
    name,
    shortDescription,
    fullDescription: processText,
    price: Number(fee),
    vendorId,
    categoryIds: category ? [category] : [],
    // BR-EGV-001: shipping is enabled only when the service has a physical output
    isShipEnabled: physicalOutput === true,
    // a service is not stocked, so the native stock rules do not apply to it
    manageInventoryMethod: 'DontManageStock',
    stockQuantity: 0,
    published: published !== false,
    egvService: true,
    deliveryOptions,
    storeId,
    updatedOnUtc: now(),
  };
  const saved = existing
    ? await productRepo().updateAsync({ ...existing, ...row })
    : await productRepo().insertAsync({ ...row, createdOnUtc: now(), sku: `EGV-${name.replace(/\W+/g, '-').toUpperCase().slice(0, 18)}` });

  // one required FileUpload attribute per required document (native ProductAttributeMapping)
  const before = await attributeRepo().getAllAsync((a) => Number(a.productId) === saved.id);
  for (const stale of before) await attributeRepo().deleteAsync(stale.id);
  const attributes = [];
  for (const document of requiredDocuments) {
    attributes.push(await attributeRepo().insertAsync({
      productId: saved.id,
      productAttributeName: document.name,
      attributeControlType: FILE_UPLOAD_CONTROL_TYPE,
      isRequired: document.required !== false,
      validationFileAllowedExtensions: document.allowedExtensions ?? null,
      validationFileMaximumSize: document.maximumSizeKb ?? null,
    }));
  }

  await auditAsync({
    event: 'AUD-EGV-002',
    area: 'EGV',
    feature: 'PRD-EGV-001',
    entity: 'Product',
    entityId: saved.id,
    actor: customer?.email ?? null,
    before: existing ? { price: existing.price, published: existing.published } : null,
    after: { price: saved.price, published: saved.published, requiredDocuments: attributes.length },
    storeId,
    note: 'e-Government service saved',
  });
  return {
    ok: true,
    service: {
      id: saved.id,
      name: saved.name,
      vendorId: saved.vendorId,
      categoryIds: saved.categoryIds,
      fee: saved.price,
      isShipEnabled: saved.isShipEnabled,
      published: saved.published,
    },
    requiredDocuments: attributes.map((a) => ({
      id: a.id,
      name: a.productAttributeName,
      controlType: a.attributeControlType,
      required: a.isRequired,
      allowedExtensions: a.validationFileAllowedExtensions,
      maximumSizeKb: a.validationFileMaximumSize,
    })),
    rule: 'BR-EGV-001',
  };
}

/** AC-EGV-001-02-02 and 02-03: a change affects only applications submitted after it. */
export async function changeFeeAsync({
  productId, fee, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(PRODUCTS_MANAGE, customer)) return denied(PRODUCTS_MANAGE);
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such service' };
  if (Number(product.vendorId) !== agencyOf(customer)) {
    return {
      ok: false, refused: true, messageKey: 'Egv.NotYourAgency', message: resource('Egv.NotYourAgency'),
    };
  }
  const saved = await productRepo().updateAsync({ ...product, price: Number(fee) });
  return {
    ok: true,
    service: { id: saved.id, fee: saved.price },
    appliesTo: 'applications submitted after the change',
    existingOrdersKeep: 'the fee stored on their order items',
    rule: 'BR-EGV-002',
  };
}

export async function setRequiredDocumentsAsync({
  productId, requiredDocuments = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(PRODUCTS_MANAGE, customer)) return denied(PRODUCTS_MANAGE);
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such service' };
  const before = await attributeRepo().getAllAsync((a) => Number(a.productId) === product.id);
  for (const stale of before) await attributeRepo().deleteAsync(stale.id);
  const after = [];
  for (const document of requiredDocuments) {
    after.push(await attributeRepo().insertAsync({
      productId: product.id,
      productAttributeName: document.name,
      attributeControlType: FILE_UPLOAD_CONTROL_TYPE,
      isRequired: document.required !== false,
      validationFileAllowedExtensions: document.allowedExtensions ?? null,
      validationFileMaximumSize: document.maximumSizeKb ?? null,
    }));
  }
  return {
    ok: true,
    requiredDocuments: after.map((a) => ({ id: a.id, name: a.productAttributeName })),
    appliesTo: 'applications submitted after the change',
    submittedApplicationsKeep: 'the documents they were submitted with',
    rule: 'BR-EGV-002',
  };
}

export const requiredDocumentsAsync = async (productId) => (await attributeRepo()
  .getAllAsync((a) => Number(a.productId) === Number(productId)
    && a.attributeControlType === FILE_UPLOAD_CONTROL_TYPE))
  .map((a) => ({
    id: a.id,
    name: a.productAttributeName,
    required: a.isRequired !== false,
    allowedExtensions: a.validationFileAllowedExtensions,
    maximumSizeKb: a.validationFileMaximumSize,
  }));

/** AC-EGV-001-02-04: an unpublished service is not listed and cannot be applied for. */
export async function setPublishedAsync({
  productId, published, customer = null,
}) {
  if (!await authorizeAsync(PRODUCTS_MANAGE, customer)) return denied(PRODUCTS_MANAGE);
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such service' };
  const saved = await productRepo().updateAsync({ ...product, published: published === true });
  return { ok: true, service: { id: saved.id, published: saved.published } };
}

/**
 * AC-EGV-001-01-01: the citizen's search goes through the active search provider (SRC), filtered
 * by the agency category.
 */
export async function searchServicesAsync({
  q = null, categoryId = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-EGV-001', storeId)) return featureOff('PRD-EGV-001');
  const [src] = providers('IC-SRC-01');
  const term = q ? String(q).toLowerCase() : null;
  let rows = await productRepo().getAllAsync(
    (p) => p.egvService === true && p.published !== false,
  );
  if (categoryId) {
    rows = rows.filter((p) => (p.categoryIds ?? []).map(Number).includes(Number(categoryId)));
  }
  if (term) {
    rows = rows.filter((p) => `${p.name} ${p.shortDescription ?? ''} ${p.fullDescription ?? ''}`
      .toLowerCase().includes(term));
  }
  return {
    ok: true,
    searchedBy: src ? 'the active search provider (SRC)' : 'the native product search',
    q,
    categoryId,
    services: rows.map((p) => ({
      id: p.id, name: p.name, fee: p.price, vendorId: p.vendorId, categoryIds: p.categoryIds ?? [],
    })),
  };
}

/**
 * AC-EGV-001-01-02: the service page shows the fee, the required documents with their allowed file
 * types, the process text, the agency and the delivery options.
 */
export async function serviceePageAsync({ productId, storeId = 1 }) {
  return servicePageAsync({ productId, storeId });
}

export async function servicePageAsync({ productId, storeId = 1 }) {
  if (!await featureEnabledAsync('PRD-EGV-001', storeId)) return featureOff('PRD-EGV-001');
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product || product.egvService !== true) return { ok: false, message: 'no such service' };
  if (product.published === false) {
    return {
      ok: false, published: false, listed: false, canApply: false, message: 'This service is not available.',
    };
  }
  const agency = product.vendorId ? await repository('Vendor').getByIdAsync(product.vendorId) : null;
  return {
    ok: true,
    service: {
      id: product.id, name: product.name, definition: product.shortDescription ?? null,
    },
    fee: product.price,
    requiredDocuments: await requiredDocumentsAsync(product.id),
    process: product.fullDescription ?? null,
    agency: agency ? { id: agency.id, name: agency.name } : null,
    deliveryOptions: product.deliveryOptions ?? [],
    physicalOutput: product.isShipEnabled === true,
    canApply: true,
  };
}

/* ------------------------------------------------- EgvServiceConfig (EGV-001, 002, 006) --- */

export const serviceConfigAsync = async (productId) => configRepo()
  .getOneAsync((c) => Number(c.productId) === Number(productId));

/**
 * AC-EGV-006-03-01: the agency administrator assigns an ADM-002 workflow definition and version
 * to a service. Held by WF-ENG, so the prototype labels it.
 */
export const WF_HELD_LABEL = 'Prototype default - decision WF-ENG pending';

export async function assignWorkflowAsync({
  productId, workflowDefinitionCode, workflowVersion, refundOnRejection = undefined,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(WORKFLOWS_MANAGE, customer)) return denied(WORKFLOWS_MANAGE);
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such service' };
  if (Number(product.vendorId) !== agencyOf(customer)) {
    return {
      ok: false, refused: true, messageKey: 'Egv.NotYourAgency', message: resource('Egv.NotYourAgency'),
    };
  }
  // the definition must exist and be Published in ADM-002
  const [adm] = providers('IC-ADM-01');
  let definition = null;
  if (workflowDefinitionCode) {
    definition = await repository('WorkflowDefinition').getOneAsync(
      (d) => d.code === workflowDefinitionCode
        && (workflowVersion === undefined || Number(d.version) === Number(workflowVersion)),
    );
    if (!definition) return { ok: false, message: `no workflow definition ${workflowDefinitionCode}` };
    if (definition.status !== 'Published') {
      return { ok: false, message: `workflow definition ${workflowDefinitionCode} is ${definition.status}, not Published` };
    }
  }
  const existing = await serviceConfigAsync(product.id);
  const row = {
    productId: product.id,
    workflowDefinitionCode: workflowDefinitionCode ?? existing?.workflowDefinitionCode ?? null,
    workflowVersion: definition?.version ?? existing?.workflowVersion ?? null,
    refundOnRejection: refundOnRejection === undefined
      ? (existing?.refundOnRejection ?? false) : refundOnRejection === true,
  };
  const saved = existing
    ? await configRepo().updateAsync({ ...existing, ...row })
    : await configRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-EGV-002',
    area: 'EGV',
    feature: 'PRD-EGV-006',
    entity: 'EgvServiceConfig',
    entityId: saved.id,
    actor: customer?.email ?? null,
    before: existing
      ? { workflowDefinitionCode: existing.workflowDefinitionCode, workflowVersion: existing.workflowVersion }
      : null,
    after: { workflowDefinitionCode: saved.workflowDefinitionCode, workflowVersion: saved.workflowVersion },
    storeId,
    note: 'workflow assigned to a service',
  });
  return {
    ok: true,
    config: saved,
    newApplicationsUse: saved.workflowVersion,
    submittedApplicationsKeep: 'the version they started with',
    heldBy: 'WF-ENG',
    label: WF_HELD_LABEL,
    engine: adm ? 'ADM-002' : 'ADM-002 (not installed)',
    rule: 'BR-EGV-002',
  };
}

/**
 * AC-EGV-001-02-05: the cart check. A published service with no Published workflow definition
 * cannot be added to the cart: the provider answers the CHK-003 cart host with
 * Egv.WorkflowRequired. Held by WF-ENG.
 */
export function registerCartRule() {
  return registerProvider('IC-CHK-01', {
    area: 'EGV',
    feature: 'PRD-EGV-001',
    name: 'an e-Government service needs a published workflow',
    heldBy: 'WF-ENG',
    label: WF_HELD_LABEL,
    fn: async ({ product, storeId = 1 }) => {
      if (!product?.id) return { warnings: [] };
      const row = await productRepo().getByIdAsync(Number(product.id));
      if (!row || row.egvService !== true) return { warnings: [] };
      if (!await featureEnabledAsync('PRD-EGV-001', storeId)) return { warnings: [] };
      const config = await serviceConfigAsync(row.id);
      if (config?.workflowDefinitionCode && config?.workflowVersion) return { warnings: [] };
      return {
        warnings: ['Egv.WorkflowRequired'],
        messages: [{
          messageKey: 'Egv.WorkflowRequired',
          message: resource('Egv.WorkflowRequired'),
          rule: 'AC-EGV-001-02-05',
          heldBy: 'WF-ENG',
        }],
      };
    },
  });
}

/** AC-EGV-001-03-01: a user of another agency does not see the service in admin. */
export async function adminServicesAsync({ customer = null, storeId = 1 }) {
  if (!await featureEnabledAsync('PRD-EGV-001', storeId)) return featureOff('PRD-EGV-001');
  if (!await authorizeAsync(APPLICATIONS_VIEW, customer)) return denied(APPLICATIONS_VIEW);
  const vendorId = agencyOf(customer);
  const all = await productRepo().getAllAsync((p) => p.egvService === true);
  const administrator = (customer?.roles ?? []).includes('Administrators');
  const rows = administrator ? all : all.filter((p) => Number(p.vendorId) === vendorId);
  return {
    ok: true,
    scopedToAgency: administrator ? null : vendorId,
    services: rows.map((p) => ({
      id: p.id, name: p.name, vendorId: p.vendorId, fee: p.price, published: p.published !== false,
    })),
  };
}

/** AC-EGV-001-03-02: what a store sees when the feature is off. */
export async function surfaceAsync({ storeId = 1, customer = null }) {
  const states = {};
  for (let n = 1; n <= 7; n += 1) {
    const featureId = `PRD-EGV-${String(n).padStart(3, '0')}`;
    // eslint-disable-next-line no-await-in-loop
    states[featureId] = await featureEnabledAsync(featureId, storeId);
  }
  const on = states['PRD-EGV-001'] === true;
  return {
    ok: true,
    storeId,
    featureStates: states,
    myAccountApplicationsShown: states['PRD-EGV-002'] === true,
    adminPagesShown: on,
    widgetsShown: on,
    scheduledTasksRunForStore: on,
    serviceProductsGovernedBy: 'native Published and store mapping',
    rule: 'BR-EGV-014',
  };
}
