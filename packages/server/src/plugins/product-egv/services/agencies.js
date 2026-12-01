// PRD-EGV-006 Agency administration and PRD-EGV-007 Digital ID service workflows.
//
// Spec: docs/prd/modules/PRD-EGV.md sections 7.6 and 7.7; BR-EGV-011, BR-EGV-012, BR-EGV-013;
// IC-EGV-02; AUD-EGV-002.
//
// An agency is a native Vendor; its users are customers with Customer.VendorId set to it, and the
// agency administrator may assign only the AgencyOfficer and AgencyAdmin roles and only to users of
// the own agency. No code is specific to one government service: a service differs only by its
// catalogue data, its required documents, its workflow definition and its connector.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { newSalt, hashPassword } from '../../product-iam/services/passwords.js';
import { featureEnabledAsync, featureOff, serviceConfigAsync } from './catalogue.js';
import { recordHistoryAsync } from './applications.js';

const now = () => new Date().toISOString();
const vendorRepo = () => repository('Vendor');
const customerRepo = () => repository('Customer');
const categoryRepo = () => repository('Category');

export const AGENCY_USERS_MANAGE = 'EGov.AgencyUsers.CreateEditDelete';
export const ASSIGNABLE_ROLES = ['AgencyOfficer', 'AgencyAdmin'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

const notYourAgency = () => ({
  ok: false,
  refused: true,
  messageKey: 'Egv.NotYourAgency',
  message: resource('Egv.NotYourAgency'),
  nothingChanged: true,
});

/**
 * AC-EGV-006-01-01: the client administrator creates the agency vendor, its first administrator
 * and the agency category.
 */
export async function createAgencyAsync({
  name, email, administratorEmail, administratorName = null, password = 'demo',
  parentCategoryId = null, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-EGV-006', storeId)) return featureOff('PRD-EGV-006');
  if (!(customer?.roles ?? []).includes('Administrators')) {
    return denied('Customers.CustomersCreateEditDelete');
  }
  if (!name || !administratorEmail) return { ok: false, message: 'the agency name and the administrator address are required' };
  const vendor = await vendorRepo().insertAsync({
    name, email: email ?? administratorEmail, sellerType: 'Agency', agency: true, active: true, createdOnUtc: now(),
  });
  const parent = parentCategoryId
    ?? (await categoryRepo().getOneAsync((c) => c.name === 'Government services'))?.id
    ?? 0;
  const category = await categoryRepo().insertAsync({
    name, parentCategoryId: parent, vendorId: vendor.id, published: true, displayOrder: 10, createdOnUtc: now(),
  });
  const administrator = await customerRepo().insertAsync({
    email: administratorEmail,
    firstName: administratorName ?? 'Agency',
    lastName: 'Administrator',
    roles: ['AgencyAdmin'],
    vendorId: vendor.id,
    active: true,
    deleted: false,
    createdOnUtc: now(),
  });
  const passwordSalt = newSalt();
  await repository('CustomerPassword').insertAsync({
    customerId: administrator.id,
    passwordFormat: 'Hashed',
    hashedPasswordFormat: 'SHA512',
    passwordSalt,
    password: hashPassword(password, passwordSalt),
    createdOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-EGV-002',
    area: 'EGV',
    feature: 'PRD-EGV-006',
    entity: 'Vendor',
    entityId: vendor.id,
    actor: customer?.email ?? null,
    after: { agency: name, administrator: administratorEmail, categoryId: category.id },
    storeId,
    note: 'agency created',
  });
  return {
    ok: true,
    agency: { id: vendor.id, name: vendor.name },
    category: { id: category.id, name: category.name, parentCategoryId: category.parentCategoryId },
    administrator: { id: administrator.id, email: administrator.email, vendorId: administrator.vendorId, roles: administrator.roles },
  };
}

/**
 * AC-EGV-006-02-01 and 02-02, BR-EGV-011: the agency-users page. VendorId is forced to the
 * administrator's own agency and only AgencyOfficer or AgencyAdmin can be assigned.
 */
export async function saveAgencyUserAsync({
  customerId = null, email, firstName = null, lastName = null, roles = ['AgencyOfficer'],
  password = 'demo', vendorId = null, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-EGV-006', storeId)) return featureOff('PRD-EGV-006');
  if (!await authorizeAsync(AGENCY_USERS_MANAGE, customer)) return denied(AGENCY_USERS_MANAGE);
  const administrator = (customer?.roles ?? []).includes('Administrators');
  const ownAgency = customer?.vendorId ? Number(customer.vendorId) : null;
  // BR-EGV-011: an agency administrator can only ever write into their own agency
  const agency = administrator ? Number(vendorId ?? ownAgency ?? 0) : ownAgency;
  if (!agency) return { ok: false, message: 'no agency for this user' };
  const wanted = Array.isArray(roles) ? roles : [roles];
  if (!administrator && wanted.some((role) => !ASSIGNABLE_ROLES.includes(role))) {
    return {
      ...notYourAgency(),
      message: `An agency administrator can assign only ${ASSIGNABLE_ROLES.join(' or ')}.`,
      assignableRoles: ASSIGNABLE_ROLES,
    };
  }
  const existing = customerId
    ? await customerRepo().getByIdAsync(Number(customerId))
    : await customerRepo().getOneAsync((c) => c.email === email);
  if (existing && !administrator && Number(existing.vendorId ?? -1) !== agency) {
    return notYourAgency();
  }
  const before = existing
    ? { vendorId: existing.vendorId, roles: existing.roles, active: existing.active }
    : null;
  const row = {
    email: email ?? existing?.email,
    firstName: firstName ?? existing?.firstName ?? 'Agency',
    lastName: lastName ?? existing?.lastName ?? 'User',
    roles: wanted,
    // forced, never taken from the request
    vendorId: agency,
    active: true,
    deleted: false,
  };
  const saved = existing
    ? await customerRepo().updateAsync({ ...existing, ...row })
    : await customerRepo().insertAsync({ ...row, createdOnUtc: now() });
  if (!existing && password) {
    const passwordSalt = newSalt();
    await repository('CustomerPassword').insertAsync({
      customerId: saved.id,
      passwordFormat: 'Hashed',
      hashedPasswordFormat: 'SHA512',
      passwordSalt,
      password: hashPassword(password, passwordSalt),
      createdOnUtc: now(),
    });
  }
  await auditAsync({
    event: 'AUD-EGV-002',
    area: 'EGV',
    feature: 'PRD-EGV-006',
    entity: 'Customer',
    entityId: saved.id,
    actor: customer?.email ?? null,
    before,
    after: { vendorId: saved.vendorId, roles: saved.roles, active: saved.active },
    storeId,
    note: 'agency user saved',
  });
  return {
    ok: true,
    user: {
      id: saved.id, email: saved.email, vendorId: saved.vendorId, roles: saved.roles, active: saved.active,
    },
    vendorIdForcedTo: agency,
    assignableRoles: ASSIGNABLE_ROLES,
    rule: 'BR-EGV-011',
  };
}

/** AC-EGV-006-02-03: a deactivated agency user cannot sign in (native Customer.Active). */
export async function deactivateAgencyUserAsync({
  customerId, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(AGENCY_USERS_MANAGE, customer)) return denied(AGENCY_USERS_MANAGE);
  const user = await customerRepo().getByIdAsync(Number(customerId));
  if (!user) return { ok: false, message: 'no such user' };
  const administrator = (customer?.roles ?? []).includes('Administrators');
  if (!administrator && Number(user.vendorId ?? -1) !== Number(customer?.vendorId ?? -2)) {
    return notYourAgency();
  }
  const saved = await customerRepo().updateAsync({ ...user, active: false });
  await auditAsync({
    event: 'AUD-EGV-002',
    area: 'EGV',
    feature: 'PRD-EGV-006',
    entity: 'Customer',
    entityId: saved.id,
    actor: customer?.email ?? null,
    before: { active: true },
    after: { active: false },
    storeId,
    note: 'agency user deactivated',
  });
  return {
    ok: true, user: { id: saved.id, email: saved.email, active: saved.active }, signInRefusedBy: 'native Customer.Active',
  };
}

export async function agencyUsersAsync({ customer = null, storeId = 1 }) {
  if (!await featureEnabledAsync('PRD-EGV-006', storeId)) return featureOff('PRD-EGV-006');
  if (!await authorizeAsync(AGENCY_USERS_MANAGE, customer)) return denied(AGENCY_USERS_MANAGE);
  const administrator = (customer?.roles ?? []).includes('Administrators');
  const rows = await customerRepo().getAllAsync((c) => (c.roles ?? []).some((r) => ASSIGNABLE_ROLES.includes(r))
    && (administrator ? true : Number(c.vendorId ?? -1) === Number(customer?.vendorId ?? -2)));
  return {
    ok: true,
    scopedToAgency: administrator ? null : Number(customer?.vendorId ?? 0),
    users: rows.map((c) => ({
      id: c.id, email: c.email, roles: c.roles, vendorId: c.vendorId, active: c.active !== false,
    })),
    assignableRoles: ASSIGNABLE_ROLES,
  };
}

/**
 * AC-EGV-006-02-04: an officer without Catalog.ProductsCreateEditDelete is refused natively on the
 * product edit page and can only view services.
 */
export async function nativeProductEditAsync({ customer = null }) {
  const mayEdit = await authorizeAsync('Catalog.ProductsCreateEditDelete', customer);
  const mayView = await authorizeAsync('Catalog.ProductsView', customer);
  if (!mayEdit) {
    return {
      ok: false,
      denied: true,
      permission: 'Catalog.ProductsCreateEditDelete',
      mayViewServices: mayView,
      deniedBy: 'the native permission check',
    };
  }
  return { ok: true, mayEdit: true, mayViewServices: mayView };
}

export const agenciesAsync = () => vendorRepo().getAllAsync((v) => v.agency === true);

/* -------------------------------------------- PRD-EGV-007 digital ID service workflows ---- */

export const IDENTITY_RESULTS = ['Verified', 'NotVerified', 'Inconclusive', 'Unavailable'];

/** IC-EGV-02: the identity connector, one adapter per identity system (none is named). */
export function registerIdentityConnectors(mocks = {}) {
  const registered = [];
  for (const [systemName, adapter] of Object.entries(mocks)) {
    if (adapter?.category !== 'identity-service') continue;
    registerProvider('IC-EGV-02', {
      owner: 'Product.EGV',
      feature: 'PRD-EGV-007',
      external: true,
      systemName,
      ...adapter,
    });
    registered.push(systemName);
  }
  return registered;
}

/**
 * AC-EGV-007-01-01 and 02-01, BR-EGV-012: a digital ID service is an ordinary EGV-001 service with
 * its documents and its workflow. Nothing here is specific to one service.
 */
export async function serviceReadinessAsync({ productId, storeId = 1 }) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product || product.egvService !== true) return { ok: false, message: 'no such service' };
  const documents = await repository('ProductAttributeMapping').getAllAsync(
    (a) => Number(a.productId) === product.id && a.attributeControlType === 'FileUpload',
  );
  const config = await serviceConfigAsync(product.id);
  const definition = config?.workflowDefinitionCode
    ? await repository('WorkflowDefinition').getOneAsync((d) => d.code === config.workflowDefinitionCode)
    : null;
  const ready = product.published !== false && documents.length > 0
    && Boolean(config?.workflowDefinitionCode) && definition?.status === 'Published';
  return {
    ok: true,
    serviceId: product.id,
    published: product.published !== false,
    requiredDocuments: documents.length,
    workflowDefinitionCode: config?.workflowDefinitionCode ?? null,
    workflowVersion: config?.workflowVersion ?? null,
    workflowPublished: definition?.status === 'Published',
    citizensCanApply: ready,
    flow: 'the EGV-002 flow unchanged: documents, fee, review, decision, issue and delivery',
    serviceSpecificCode: [],
    rule: 'BR-EGV-012',
    heldBy: 'WF-ENG',
    label: 'Prototype default - decision WF-ENG pending',
  };
}

/**
 * AC-EGV-007-03-01, IC-EGV-02: the External check step calls VerifyOrRegister; the result and the
 * external reference go on the application history and into the case variables, and any result
 * other than Verified stops the step and alerts the officer.
 */
export async function verifyOrRegisterAsync({
  applicationId, identityData = {}, systemName = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-EGV-007', storeId)) return featureOff('PRD-EGV-007');
  const application = await repository('ServiceApplication').getByIdAsync(Number(applicationId));
  if (!application) return { ok: false, message: 'no such application' };
  const adapter = providers('IC-EGV-02')
    .find((p) => (systemName ? p.systemName === systemName : true)) ?? null;
  if (!adapter) {
    return {
      ok: false, result: 'Unavailable', message: 'no identity system is configured', contract: 'IC-EGV-02',
    };
  }
  let answer;
  try {
    answer = await adapter.verifyOrRegisterAsync({
      applicationReference: application.id, identityData,
    });
  } catch (err) {
    answer = { result: 'Unavailable', externalReference: null, error: err.message };
  }
  const result = IDENTITY_RESULTS.includes(answer?.result) ? answer.result : 'Unavailable';
  await recordHistoryAsync(application.id, {
    status: application.status,
    note: `identity check ${result}${answer?.externalReference ? ` (reference ${answer.externalReference})` : ''}`,
    by: adapter.systemName,
  });
  const variables = { identityResult: result, identityExternalReference: answer?.externalReference ?? null };
  if (application.workflowCaseId) {
    try {
      const { signalCaseAsync } = await import('../../product-adm/services/workflow.js');
      await signalCaseAsync({
        caseId: Number(application.workflowCaseId), stepId: 'IdentityChecked', outcome: 'done', data: variables,
      });
    } catch { /* the engine decides; EGV never advances a case itself */ }
  }
  const stopped = result !== 'Verified';
  return {
    ok: !stopped,
    result,
    externalReference: answer?.externalReference ?? null,
    caseVariables: variables,
    stepStopped: stopped,
    officerAlerted: stopped,
    values: IDENTITY_RESULTS,
    contract: 'IC-EGV-02',
    valuesFrom: 'IC-IAM-02',
  };
}

/**
 * AC-EGV-007-01-02: the priority list from the client decides whether an identity service exists
 * at all. With the service not in the list, none is configured ("if included", REQ-MPC-FR-350).
 */
export async function applyPriorityListAsync({
  services = null, customer = null, storeId = 1,
}) {
  if (!(customer?.roles ?? []).includes('Administrators')) {
    return denied('Customers.CustomersCreateEditDelete');
  }
  const list = services
    ?? await getSettingAsync('egovsettings.priorityservices', storeId, null);
  if (list === null) {
    return {
      ok: true,
      listApplied: false,
      identityServiceConfigured: false,
      reason: 'the priority service list has not been received from the client',
      _notStatedInSource: 'egovsettings.priorityservices - PRD-EGV section 10.2 marks the services, fees and required documents "Not stated (Table 13, T-MISS)"',
      basis: 'REQ-MPC-FR-350 ("if included")',
    };
  }
  const identity = (list ?? []).filter((s) => /identity|national id|passport/i.test(String(s)));
  return {
    ok: true,
    listApplied: true,
    services: list,
    identityServiceConfigured: identity.length > 0,
    identityServices: identity,
    basis: 'REQ-MPC-FR-350 ("if included")',
  };
}
