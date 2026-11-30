// SEL-001 the seller application and profile, and SEL-006 the seller terms.
//
// Two rules shape the whole file. BR-SEL-001: the marketplace is switched on per client, and
// neither client has confirmed one (KG-01 for KTDA, MG-02 for Malawi Post, which conflicts with
// FR-026 to FR-050 - decision C-SELLER), so with the marketplace off there is no apply page at
// all. BR-SEL-002: a vendor becomes active only through SEL approval, so the application record
// is the gate and the native Active flag follows it, never the other way round.
//
// SEL-006 keeps no acceptance record of its own (decision ONE-RECORD): the acceptance is written
// and read through IAM-016 (IC-IAM-05) against the MKT-008 effective version (IC-MKT-03).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { withLockAsync } from '../../../core/locker.js';
import {
  recordAcceptanceAsync, hasAcceptedEffectiveAsync, effectiveVersionAsync,
} from '../../product-iam/services/privacy.js';
import { gateAsync, matchAsync, SCOPE } from './lists.js';
import { sendSelEventAsync, NATIVE_VENDOR_TEMPLATES } from './notifications.js';

const applicationRepo = () => repository('SellerApplication');
const historyRepo = () => repository('SellerApplicationHistory');
const attributeRepo = () => repository('VendorAttribute');

export const TERMS_POLICY = 'VendorTermsOfService';

export const SELLER_DECISION = {
  decision: 'C-SELLER',
  label: 'Prototype default - decision C-SELLER pending',
  note: 'for Malawi Post gap MG-02 says the seller model is not stated while FR-026 to FR-050 describe it in detail; both stand until the client confirms. For KTDA the marketplace is off (gap KG-01).',
};

/** SM-SEL-01. */
export const APPLICATION_STATE = {
  Submitted: 'Submitted',
  UnderReview: 'Under Review',
  Approved: 'Approved',
  Rejected: 'Rejected',
  Suspended: 'Suspended',
};

export const SM_SEL_01 = [
  { from: null, trigger: 'apply-for-vendor submitted (or vendor created in admin)', guard: 'the block check passed (BR-SEL-016)', to: `${APPLICATION_STATE.Submitted} (admin-created: ${APPLICATION_STATE.UnderReview})`, action: 'vendor Active = false; the store owner is notified (native)' },
  { from: APPLICATION_STATE.Submitted, trigger: 'ADM-006 assigns the queue item to a reviewer', to: APPLICATION_STATE.UnderReview, action: 'the assigned reviewer is recorded' },
  { from: APPLICATION_STATE.UnderReview, trigger: 'approve', guard: 'documents Accepted; current terms accepted; checks Verified or overridden; no Block entry', to: APPLICATION_STATE.Approved, action: 'Vendor.Active = true; the Vendors role is added; AUD-SEL-001' },
  { from: APPLICATION_STATE.UnderReview, trigger: 'reject with reason', guard: 'a reason is given', to: APPLICATION_STATE.Rejected, action: 'the seller is told; AUD-SEL-001' },
  { from: APPLICATION_STATE.Rejected, trigger: 'the applicant resubmits', guard: 'not blocked', to: APPLICATION_STATE.Submitted, action: 'the history is kept' },
  { from: APPLICATION_STATE.Approved, trigger: 'suspend with reason', guard: 'a reason is given', to: APPLICATION_STATE.Suspended, action: 'Vendor.Active = false; pause reason SellerSuspended; AUD-SEL-001' },
  { from: APPLICATION_STATE.Suspended, trigger: 'reinstate', guard: 'no Active Block entry for the vendor', to: APPLICATION_STATE.Approved, action: 'Vendor.Active = true; the pause reason is cleared' },
];

export const applicationLockKey = (vendorId) => `sel-app-${vendorId}`;

const now = () => new Date().toISOString();

/* ============================================== is there a marketplace at all? ========= */

/**
 * BR-SEL-001 / AC-SEL-001-02-01: the pack is installed and the native apply setting switched on
 * only once the client has confirmed a marketplace. Neither key has a hidden default.
 */
export async function marketplaceStateAsync(storeId = 1) {
  const pack = await getSettingAsync('sel.marketplace.enabled', storeId, null);
  const applyAllowed = await getSettingAsync('vendorsettings.allowcustomerstoapplyforvendoraccount', storeId, null);
  const termsRequired = await getSettingAsync('vendorsettings.termsofserviceenabled', storeId, null);
  return {
    marketplace: pack === true,
    marketplaceStated: pack !== null && pack !== undefined,
    applyForVendorAllowed: pack === true && applyAllowed === true,
    applySettingStated: applyAllowed !== null && applyAllowed !== undefined,
    termsRequired: termsRequired === true,
    keys: [
      'sel.marketplace.enabled',
      'vendorsettings.allowcustomerstoapplyforvendoraccount',
      'vendorsettings.termsofserviceenabled',
    ],
    gaps: ['KG-01', 'MG-02'],
    decision: SELLER_DECISION.decision,
    hold: SELLER_DECISION,
  };
}

/* ============================================== the required profile fields ============= */

/**
 * BR-SEL-004: the required profile fields are native required vendor attributes, and the control
 * types the native admin page allows are exactly these - file upload and date picker are not
 * among them, which is why a document is a SEL entity and not an attribute (SEL-002).
 */
export const ATTRIBUTE_CONTROL_TYPES = ['DropdownList', 'RadioList', 'Checkboxes', 'TextBox', 'MultilineTextbox'];
export const ATTRIBUTE_CONTROL_TYPES_EXCLUDED = ['FileUpload', 'Datepicker', 'ColorSquares', 'ImageSquares'];

export async function saveVendorAttributeAsync({
  id = null, name, controlType = 'TextBox', isRequired = false, values = [], displayOrder = 0,
  actor = 'administrator', storeId = 1,
}) {
  if (!ATTRIBUTE_CONTROL_TYPES.includes(controlType)) {
    return {
      ok: false,
      message: `${controlType} is not a vendor attribute control type`,
      allowed: ATTRIBUTE_CONTROL_TYPES,
      excludedNatively: ATTRIBUTE_CONTROL_TYPES_EXCLUDED,
      rule: 'BR-SEL-004',
    };
  }
  if (!name) return { ok: false, message: 'a vendor attribute needs its name' };
  const existing = id ? await attributeRepo().getByIdAsync(Number(id)) : null;
  const row = existing
    ? await attributeRepo().updateAsync({
      ...existing, name, controlType, isRequired, values, displayOrder,
    })
    : await attributeRepo().insertAsync({
      name, controlType, isRequired, values, displayOrder, storeId: Number(storeId), createdOnUtc: now(),
    });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-002',
    entity: 'VendorAttribute',
    entityId: row.id,
    actor,
    actorRole: 'Administrators',
    storeId,
    before: existing ? { name: existing.name, isRequired: existing.isRequired } : null,
    after: { name, controlType, isRequired },
  });
  return { ok: true, attribute: row, rule: 'BR-SEL-004' };
}

export const vendorAttributesAsync = ({ storeId = null } = {}) => attributeRepo()
  .getAllAsync((a) => (storeId === null || Number(a.storeId) === Number(storeId)))
  .then((rows) => rows.sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0)));

/** The native attribute-parser warnings: a required attribute with no value is a warning. */
export async function attributeWarningsAsync({ values = {}, storeId = 1 }) {
  const attributes = await vendorAttributesAsync({ storeId });
  const warnings = [];
  for (const attribute of attributes) {
    if (attribute.isRequired !== true) continue;
    const given = values[attribute.id] ?? values[attribute.name] ?? null;
    if (given === null || given === undefined || String(given).trim() === '') {
      warnings.push({ attributeId: attribute.id, name: attribute.name, message: `${attribute.name} is required` });
    }
  }
  return { warnings, attributes };
}

/* ============================================== SEL-006 the seller terms =============== */

/**
 * AC-SEL-006-01-02 and 01-03: the effective version comes from MKT-008 (IC-MKT-03) and the
 * acceptance itself is IAM's record (IC-IAM-05). SEL stores nothing of its own.
 */
export async function termsStateAsync({
  customerId = null, vendorId = null, storeId = 1,
}) {
  const settings = await marketplaceStateAsync(storeId);
  const version = await effectiveVersionAsync({ policySystemName: TERMS_POLICY, storeId });
  const accepted = customerId === null
    ? false
    : await hasAcceptedEffectiveAsync({ customerId, policySystemName: TERMS_POLICY, storeId });
  return {
    required: settings.termsRequired,
    policySystemName: TERMS_POLICY,
    version: version.versionNo,
    reacceptanceRequired: version.reacceptanceRequired === true,
    versionFrom: 'IC-MKT-03 GetEffectivePolicyVersion (PRD-MKT-008)',
    accepted: accepted === true || accepted?.accepted === true,
    acceptanceRecord: 'IC-IAM-05 (PRD-IAM-016); SEL keeps none of its own (decision ONE-RECORD)',
    vendorId,
    messageKey: 'Sel.TermsRequired',
  };
}

export async function recordTermsAcceptanceAsync({
  customerId, vendorId = null, channel = 'storefront', ipAddress = null, storeId = 1,
}) {
  const row = await recordAcceptanceAsync({
    customerId, vendorId, policySystemName: TERMS_POLICY, decision: 'accepted', channel, ipAddress, storeId,
  });
  return {
    ok: true,
    acceptance: row,
    recordedBy: 'PRD-IAM-016 through IC-IAM-05 RecordAcceptance',
    auditedBy: 'IAM (AUD-IAM-014); SEL writes no acceptance audit of its own',
    selKeepsNoRecord: true,
  };
}

/**
 * AC-SEL-006-01-04 and 01-05: a new effective version with the re-acceptance flag blocks the
 * seller portal for the owner until they accept; without the flag nothing is asked.
 */
export async function reacceptanceGateAsync({ customer, storeId = 1 }) {
  const state = await termsStateAsync({
    customerId: customer?.id ?? null, vendorId: customer?.vendorId ?? null, storeId,
  });
  if (!state.required || !state.reacceptanceRequired || state.accepted) {
    return {
      ok: true, prompt: false, version: state.version, accepted: state.accepted,
    };
  }
  return {
    ok: false,
    prompt: true,
    redirectTo: '/account/seller/terms',
    portalBlocked: true,
    version: state.version,
    messageKey: 'Sel.TermsRequired',
    message: resource('Sel.TermsRequired'),
    checkedThrough: 'IC-IAM-05 HasAcceptedCurrent (the IAM-016 re-acceptance filter)',
  };
}

/* ============================================== SEL-001 the application ================ */

async function writeHistoryAsync({
  application, from, to, by, reason = null,
}) {
  return historyRepo().insertAsync({
    applicationId: application.id,
    vendorId: application.vendorId,
    from,
    to,
    by,
    reason,
    at: now(),
  });
}

/**
 * AC-SEL-001-01-01: the native apply-for-vendor submission. A vendor record with Active = false,
 * Customer.VendorId set, the store owner told through the native template, and the SEL application
 * recorded as Submitted.
 */
export async function applyAsync({
  customer = null, name, email = null, description = null, picture = null, attributes = {},
  termsAccepted = false, ipAddress = null, storeId = 1, gateways = null,
  createdInAdmin = false, actor = null,
}) {
  const settings = await marketplaceStateAsync(storeId);
  if (!createdInAdmin && !settings.applyForVendorAllowed) {
    // AC-SEL-001-02-01: with no marketplace confirmed the page is not there at all
    return {
      ok: false,
      marketplace: false,
      redirectTo: '/',
      message: 'this shop does not take seller applications',
      keys: settings.keys,
      rule: 'BR-SEL-001',
      hold: SELLER_DECISION,
    };
  }
  // AC-SEL-001-01-02: a guest is asked to sign in first; nothing is created
  if (!createdInAdmin && !customer) {
    return {
      ok: false, challenge: true, signInRequired: true, redirectTo: '/login', message: 'please sign in or register first',
    };
  }
  if (!createdInAdmin && (customer.roles ?? []).includes('Administrators')) {
    return { ok: false, message: 'an administrator cannot apply for a vendor account' };
  }
  if (!name) return { ok: false, message: 'a seller application needs the business name' };

  // AC-SEL-013-02-02: the apply-for-vendor POST is checked against the lists first
  const gate = await gateAsync({
    scope: SCOPE.sellerapplication,
    action: 'Nop.Web VendorController.ApplyVendor',
    customerId: customer?.id ?? null,
    email: email ?? customer?.email ?? null,
    phone: customer?.phone ?? null,
    ipAddress,
    storeId,
  });
  if (gate.ok === false) {
    return {
      ok: false, blocked: true, refusedBy: gate.refusedBy, messageKey: gate.messageKey, message: gate.message,
    };
  }

  // AC-SEL-024-01-02: a linked identifier of a blacklisted seller - here the registration number
  // on the form - refuses the application at submission, with the same message that says nothing
  const registrationAttribute = (await vendorAttributesAsync({ storeId }))
    .find((a) => String(a.name).trim().toLowerCase() === 'registration number') ?? null;
  const submittedNumber = registrationAttribute
    ? (attributes[String(registrationAttribute.id)] ?? attributes[registrationAttribute.id] ?? null)
    : null;
  if (submittedNumber) {
    const byNumber = await matchAsync({
      registrationNumber: submittedNumber, scope: SCOPE.sellerapplication,
    });
    if (byNumber.blocked === true) {
      return {
        ok: false,
        blocked: true,
        refusedBy: 'PRD-SEL-024',
        matchedOn: 'registration number',
        messageKey: byNumber.messageKey,
        message: byNumber.message,
        vendorCreated: false,
      };
    }
  }

  // AC-SEL-006-01-01: the terms are the SEL filter's business, not the browser's
  if (settings.termsRequired && !createdInAdmin && termsAccepted !== true) {
    return {
      ok: false,
      messageKey: 'Sel.TermsRequired',
      message: resource('Sel.TermsRequired'),
      vendorCreated: false,
      refusedBy: 'the SEL filter on Nop.Web VendorController.ApplyVendor [POST]',
    };
  }

  // AC-SEL-001-01-03: a required vendor attribute with no value redisplays the form
  const checked = await attributeWarningsAsync({ values: attributes, storeId });
  if (checked.warnings.length) {
    return {
      ok: false,
      warnings: checked.warnings,
      vendorCreated: false,
      redisplayForm: true,
      rule: 'BR-SEL-004',
    };
  }

  const vendor = await repository('Vendor').insertAsync({
    name,
    email: email ?? customer?.email ?? null,
    description,
    picture,
    active: false,
    deleted: false,
    attributes,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  if (customer) {
    await repository('Customer').updateAsync({
      ...await repository('Customer').getByIdAsync(Number(customer.id)),
      vendorId: vendor.id,
    });
  }
  const application = await applicationRepo().insertAsync({
    vendorId: vendor.id,
    customerId: customer?.id ?? null,
    name,
    status: createdInAdmin ? APPLICATION_STATE.UnderReview : APPLICATION_STATE.Submitted,
    sellerTypeId: null,
    tierId: null,
    assignedTo: null,
    submittedOnUtc: now(),
    decidedOnUtc: null,
    decidedBy: null,
    reason: null,
    watchFlagged: gate.watched === true,
    rowVersion: 0,
    storeId: Number(storeId),
    createdInAdmin,
  });
  await writeHistoryAsync({
    application, from: null, to: application.status, by: actor ?? customer?.email ?? 'applicant',
  });
  await auditAsync({
    event: 'AUD-SEL-001',
    area: 'SEL',
    feature: 'PRD-SEL-001',
    entity: 'SellerApplication',
    entityId: application.id,
    actor: actor ?? customer?.email ?? 'applicant',
    storeId,
    after: { status: application.status, vendorId: vendor.id, name },
  });

  // AC-SEL-006-01-02: the acceptance is IAM's record, against the MKT-008 effective version
  let acceptance = null;
  if (settings.termsRequired && customer) {
    acceptance = await recordTermsAcceptanceAsync({
      customerId: customer.id, vendorId: vendor.id, ipAddress, storeId,
    });
  }

  // the store owner hears about it through the native template, sent by the TRK-005 override
  const owner = await sendSelEventAsync({
    code: 'Sel.Core.Invitation',
    tokens: { name },
    storeId,
    gateways,
    onlyChannels: ['email'],
  }).catch(() => null);

  return {
    ok: true,
    vendor,
    application,
    vendorActive: false,
    customerVendorIdSet: Boolean(customer),
    adminAccess: false,
    storeOwnerNotification: 'VendorAccountApply.StoreOwnerNotification (native template through the TRK-005 override)',
    nativeTemplates: NATIVE_VENDOR_TEMPLATES,
    ownerNotified: owner?.ok !== false,
    termsAcceptance: acceptance,
    watchFlagged: gate.watched === true,
    hold: SELLER_DECISION,
  };
}

/**
 * The Vendor insert event consumer (section 12.3): a vendor created in admin gets an application
 * record Under Review. The consumer only creates the record - BR-SEL-002 covers the case where it
 * is missing.
 */
export async function recordApplicationForVendorAsync({ vendor, actor = 'administrator', storeId = 1 }) {
  if (!vendor?.id) return { ok: false };
  const existing = await applicationRepo().getOneAsync((a) => Number(a.vendorId) === Number(vendor.id));
  if (existing) return { ok: true, application: existing, alreadyRecorded: true };
  const application = await applicationRepo().insertAsync({
    vendorId: vendor.id,
    customerId: null,
    name: vendor.name,
    status: APPLICATION_STATE.UnderReview,
    submittedOnUtc: now(),
    createdInAdmin: true,
    rowVersion: 0,
    storeId: Number(storeId),
  });
  await writeHistoryAsync({
    application, from: null, to: application.status, by: actor,
  });
  return { ok: true, application };
}

/**
 * AC-SEL-001-01-05 / BR-SEL-002: a vendor with Active = false and no application record is
 * treated as Submitted, so a vendor whose record failed to save is still in the queue.
 */
export async function applicationsAsync({ status = null, storeId = null } = {}) {
  const rows = await applicationRepo().getAllAsync(() => true);
  const vendors = await repository('Vendor').getAllAsync((v) => v.deleted !== true);
  const listed = [];
  for (const application of rows) {
    const vendor = vendors.find((v) => Number(v.id) === Number(application.vendorId)) ?? null;
    listed.push({
      ...application,
      vendorName: vendor?.name ?? application.name,
      vendorActive: vendor?.active === true,
      recordMissing: false,
    });
  }
  for (const vendor of vendors) {
    if (vendor.active === true) continue;
    if (rows.some((a) => Number(a.vendorId) === Number(vendor.id))) continue;
    listed.push({
      id: null,
      vendorId: vendor.id,
      vendorName: vendor.name,
      name: vendor.name,
      status: APPLICATION_STATE.Submitted,
      vendorActive: false,
      recordMissing: true,
      note: 'no application record: a vendor with Active = false is treated as Submitted (BR-SEL-002)',
      rule: 'BR-SEL-002',
    });
  }
  return listed
    .filter((a) => (status === null || a.status === status))
    .filter((a) => (storeId === null || a.storeId === undefined || Number(a.storeId) === Number(storeId)))
    .sort((a, b) => String(b.submittedOnUtc ?? '').localeCompare(String(a.submittedOnUtc ?? '')));
}

export async function applicationForVendorAsync(vendorId) {
  const application = await applicationRepo().getOneAsync((a) => Number(a.vendorId) === Number(vendorId));
  if (application) return application;
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  if (!vendor || vendor.active === true) return null;
  return {
    id: null,
    vendorId: Number(vendorId),
    status: APPLICATION_STATE.Submitted,
    recordMissing: true,
    rule: 'BR-SEL-002',
  };
}

export const applicationHistoryAsync = (applicationId) => historyRepo()
  .getAllAsync((h) => Number(h.applicationId) === Number(applicationId));

/**
 * AC-SEL-001-01-04: what the applicant sees in My account - the status, the next thing to do, and
 * no admin access until the seller is approved.
 */
export async function applicationStatusAsync({ customer, storeId = 1 }) {
  if (!customer) return { ok: false, message: 'sign in to see your seller application' };
  const application = customer.vendorId
    ? await applicationForVendorAsync(customer.vendorId)
    : await applicationRepo().getOneAsync((a) => Number(a.customerId) === Number(customer.id));
  if (!application) {
    const settings = await marketplaceStateAsync(storeId);
    return {
      ok: true,
      applied: false,
      canApply: settings.applyForVendorAllowed,
      marketplace: settings.marketplace,
      hold: SELLER_DECISION,
    };
  }
  const { requirementsAsync } = await import('./documents.js');
  const documents = await requirementsAsync({ vendorId: application.vendorId, storeId });
  const terms = await termsStateAsync({
    customerId: customer.id, vendorId: application.vendorId, storeId,
  });
  const outstanding = [
    ...documents.requirements.filter((r) => r.status !== 'Accepted')
      .map((r) => `upload and have accepted: ${r.name}`),
    ...(terms.required && !terms.accepted ? ['accept the current seller terms'] : []),
  ];
  return {
    ok: true,
    applied: true,
    application,
    status: application.status,
    states: SM_SEL_01,
    nextAction: outstanding[0] ?? (application.status === APPLICATION_STATE.Approved
      ? 'nothing: your application is approved'
      : 'nothing: the application is with our team'),
    outstanding,
    documents,
    terms,
    adminAccess: application.status === APPLICATION_STATE.Approved,
    history: application.id ? await applicationHistoryAsync(application.id) : [],
    hold: SELLER_DECISION,
  };
}

/* ============================================== BR-SEL-002 the activation gate ========= */

/**
 * BR-SEL-002: the native vendor edit page may not switch a seller on. Active = true is refused
 * unless the application is Approved and the current terms are accepted (Sel.ActivationBlocked);
 * Active = false and Delete are refused for an approved seller, which leaves by suspension
 * instead (Sel.UseSuspension).
 */
export async function activationGateAsync({
  vendorId, active = null, action = 'Edit', actor = 'administrator', storeId = 1,
}) {
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  if (!vendor) return { ok: true, note: 'no such vendor' };
  const application = await applicationForVendorAsync(vendorId);
  const refuse = async (messageKey, unmet) => {
    await auditAsync({
      event: 'AUD-SEL-012',
      area: 'SEL',
      feature: 'PRD-SEL-003',
      entity: 'Vendor',
      entityId: Number(vendorId),
      actor,
      storeId,
      outcome: 'failure',
      after: { action, messageKey, conditionsUnmet: unmet },
      note: 'the activation gate refused the change (BR-SEL-002)',
    });
    return {
      ok: false,
      refused: true,
      messageKey,
      message: resource(messageKey),
      conditionsUnmet: unmet,
      rule: 'BR-SEL-002',
    };
  };

  if (action === 'Delete') {
    if (application?.status === APPLICATION_STATE.Approved) {
      return refuse('Sel.UseSuspension', ['the seller is approved and active']);
    }
    return { ok: true };
  }
  if (active === true) {
    const unmet = [];
    if (application?.status !== APPLICATION_STATE.Approved) {
      unmet.push(`the application is ${application?.status ?? 'not recorded'}`);
    }
    const customers = await repository('Customer').getAllAsync((c) => Number(c.vendorId) === Number(vendorId));
    const settings = await marketplaceStateAsync(storeId);
    if (settings.termsRequired) {
      let accepted = false;
      for (const owner of customers) {
        const state = await termsStateAsync({ customerId: owner.id, vendorId, storeId });
        if (state.accepted) { accepted = true; break; }
      }
      if (!accepted) unmet.push('the current seller terms are not accepted');
    }
    const gate = await gateAsync({
      scope: SCOPE.all, action: 'Admin VendorController.Edit', vendorId: Number(vendorId), storeId,
    });
    if (gate.ok === false) unmet.push('the seller is on the block list');
    if (unmet.length) return refuse('Sel.ActivationBlocked', unmet);
    return { ok: true, allowed: true, through: 'the SEL-003 Approved transition (BR-SEL-002)' };
  }
  if (active === false && application?.status === APPLICATION_STATE.Approved) {
    return refuse('Sel.UseSuspension', ['an approved seller leaves by suspension or blacklisting']);
  }
  return { ok: true };
}

/** The transition SEL-003 drives; batch A uses it for the records the gate reads. */
export async function setApplicationStatusAsync({
  vendorId, to, reason = null, by = 'compliance', storeId = 1,
}) {
  return withLockAsync(applicationLockKey(vendorId), async () => {
    const application = await applicationRepo().getOneAsync((a) => Number(a.vendorId) === Number(vendorId));
    if (!application) return { ok: false, message: 'no application record for that vendor' };
    const allowed = SM_SEL_01
      .filter((t) => t.from === application.status)
      .flatMap((t) => String(t.to).split(' / ').map((s) => s.replace(/ \(.*\)$/, '').trim()));
    if (!allowed.includes(to)) {
      return {
        ok: false,
        refused: true,
        message: `SM-SEL-01 does not allow ${application.status} to ${to}`,
        allowed,
      };
    }
    const saved = await applicationRepo().updateAsync({
      ...application,
      status: to,
      reason,
      decidedBy: by,
      decidedOnUtc: now(),
      rowVersion: Number(application.rowVersion ?? 0) + 1,
    });
    await writeHistoryAsync({
      application: saved, from: application.status, to, by, reason,
    });
    await auditAsync({
      event: 'AUD-SEL-001',
      area: 'SEL',
      feature: 'PRD-SEL-003',
      entity: 'SellerApplication',
      entityId: saved.id,
      actor: by,
      actorRole: 'Compliance',
      reason,
      storeId,
      before: { status: application.status },
      after: { status: to },
    });
    return { ok: true, application: saved, from: application.status, to };
  });
}
