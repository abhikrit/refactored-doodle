// SEL-003 the verification workflow and tiers: how an application moves from Submitted to
// Approved, Rejected or Suspended, what each verification tier asks for and allows, and how a
// seller asks to move up or appeals a decision (SM-SEL-01, SM-SEL-02).
//
// Held by WF-ENG: the queue and the decision itself belong to ADM-006, which is built on the
// prototype's own approval engine rather than a workflow product, so every screen says so.
//
// Two boundaries are the whole point. The decision is ADM-006's to record and SEL's to apply:
// SEL supplies the guard (IC-ADM-03 CanDecide) and the callbacks, and ADM never touches a seller
// object (BR-ADM-011). And switching a seller on is SEL's alone: the native vendor page cannot do
// it (BR-SEL-002), and suspension pauses the listings as well as clearing Vendor.Active, because
// Vendor.Active by itself does not hide a product from search (BR-SEL-006).

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { withLockAsync } from '../../../core/locker.js';
import { registerProvider } from '../../../core/providers.js';
import { submitAsync } from '../../product-adm/services/approvals.js';
import {
  applicationForVendorAsync, setApplicationStatusAsync, termsStateAsync, applicationLockKey,
  APPLICATION_STATE, SELLER_DECISION,
} from './applications.js';
import { requirementsAsync, requestPauseAsync, PAUSE_REASON } from './documents.js';
import { matchAsync, SCOPE } from './lists.js';
import { sendSelEventAsync } from './notifications.js';

const tierRepo = () => repository('SellerTier');
const typeRepo = () => repository('SellerType');
const requestRepo = () => repository('VerificationRequest');

export const WORKFLOW_HOLD = {
  decision: 'WF-ENG',
  label: 'Prototype default - decision WF-ENG pending',
  note: 'the queue, the assignment rule and the decision are ADM-006 on the prototype approval engine, not a workflow product',
};

/** SM-SEL-02. */
export const REQUEST_STATE = {
  Open: 'Open', UnderReview: 'Under Review', Granted: 'Granted', Declined: 'Declined',
};

export const REQUEST_TYPE = { Upgrade: 'Upgrade', Appeal: 'Appeal' };

export const SM_SEL_02 = [
  { from: null, trigger: 'the seller requests an upgrade or appeals', to: REQUEST_STATE.Open, action: 'placed in the compliance queue' },
  { from: REQUEST_STATE.Open, trigger: 'a reviewer starts', guard: 'not the reviewer of the original decision (BR-SEL-003)', to: REQUEST_STATE.UnderReview, action: '-' },
  { from: REQUEST_STATE.UnderReview, trigger: 'decide', guard: 'a reason is given', to: `${REQUEST_STATE.Granted} / ${REQUEST_STATE.Declined}`, action: 'tier change or reinstatement on Granted; the seller is told' },
];

const now = () => new Date().toISOString();

/* ============================================== tiers and seller types ================ */

/**
 * AC-SEL-003-02-01 and 02-02: a tier carries the documents it needs, the checks it needs and the
 * limits it allows, and a client changes any of them without a release. What the tiers are is not
 * stated in either client source, so the prototype seeds none and the client defines them.
 */
export async function saveTierAsync({
  id = null, name, rank = null, requiredDocumentTypeIds = [], requiredChecks = [], limits = {},
  commissionScheme = null, settlementCycle = null, termsTopicId = null,
  actor = 'administrator', storeId = 1,
}) {
  if (!name) return { ok: false, message: 'a tier needs its name' };
  const existing = id ? await tierRepo().getByIdAsync(Number(id)) : null;
  const row = existing
    ? await tierRepo().updateAsync({
      ...existing,
      name,
      rank: rank ?? existing.rank,
      requiredDocumentTypeIds,
      requiredChecks,
      limits,
      commissionScheme,
      settlementCycle,
      termsTopicId,
    })
    : await tierRepo().insertAsync({
      name,
      rank: rank ?? 1,
      requiredDocumentTypeIds,
      requiredChecks,
      limits,
      commissionScheme,
      settlementCycle,
      termsTopicId,
      storeId: Number(storeId),
      createdOnUtc: now(),
    });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-003',
    entity: 'SellerTier',
    entityId: row.id,
    actor,
    actorRole: 'Administrators',
    storeId,
    before: existing
      ? { name: existing.name, requiredChecks: existing.requiredChecks, limits: existing.limits }
      : null,
    after: { name, requiredChecks, limits },
  });
  return { ok: true, tier: row, appliesTo: 'decisions taken from now on; sellers already approved keep their tier until they are re-verified' };
}

export const tiersAsync = ({ storeId = null } = {}) => tierRepo()
  .getAllAsync((t) => (storeId === null || Number(t.storeId) === Number(storeId)))
  .then((rows) => rows.sort((a, b) => Number(a.rank ?? 0) - Number(b.rank ?? 0)));

/** A seller type, and the tier an applicant of that type starts in (AC-SEL-003-02-01). */
export async function saveSellerTypeAsync({
  id = null, name, defaultTierId = null, actor = 'administrator', storeId = 1,
}) {
  if (!name) return { ok: false, message: 'a seller type needs its name' };
  const existing = id ? await typeRepo().getByIdAsync(Number(id)) : null;
  const row = existing
    ? await typeRepo().updateAsync({ ...existing, name, defaultTierId })
    : await typeRepo().insertAsync({
      name, defaultTierId, storeId: Number(storeId), createdOnUtc: now(),
    });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-003',
    entity: 'SellerType',
    entityId: row.id,
    actor,
    storeId,
    before: existing ? { name: existing.name, defaultTierId: existing.defaultTierId } : null,
    after: { name, defaultTierId },
  });
  return { ok: true, sellerType: row };
}

export const sellerTypesAsync = ({ storeId = null } = {}) => typeRepo()
  .getAllAsync((t) => (storeId === null || Number(t.storeId) === Number(storeId)));

/**
 * AC-SEL-003-02-01: the tier the configured rule gives an applicant of this seller type, so only
 * that tier's requirements appear in the checklist.
 */
export async function assignTypeAndTierAsync({
  vendorId, sellerTypeId = null, tierId = null, actor = 'system', storeId = 1,
}) {
  const application = await repository('SellerApplication')
    .getOneAsync((a) => Number(a.vendorId) === Number(vendorId));
  if (!application) return { ok: false, message: 'no application record for that seller' };
  const type = sellerTypeId ? await typeRepo().getByIdAsync(Number(sellerTypeId)) : null;
  const tier = tierId
    ? await tierRepo().getByIdAsync(Number(tierId))
    : (type?.defaultTierId ? await tierRepo().getByIdAsync(Number(type.defaultTierId)) : null);
  const saved = await repository('SellerApplication').updateAsync({
    ...application,
    sellerTypeId: type?.id ?? application.sellerTypeId ?? null,
    tierId: tier?.id ?? application.tierId ?? null,
  });
  await auditAsync({
    event: 'AUD-SEL-001',
    area: 'SEL',
    feature: 'PRD-SEL-003',
    entity: 'SellerApplication',
    entityId: saved.id,
    actor,
    storeId,
    before: { sellerTypeId: application.sellerTypeId, tierId: application.tierId },
    after: { sellerTypeId: saved.sellerTypeId, tierId: saved.tierId, assignedBy: tierId ? 'a reviewer' : 'the rule of the seller type' },
  });
  return {
    ok: true,
    application: saved,
    tier,
    sellerType: type,
    assignedBy: tierId ? 'the reviewer' : 'the configured rule for the seller type',
  };
}

/* ============================================== the queue (IC-ADM-03) ================= */

/**
 * AC-SEL-003-04-01: SEL submits the application to the ADM-006 seller-verification queue with the
 * seller type and tier; ADM places it in the matching queue and assigns it by the rule. The
 * queue, the rule and the decision are ADM's; the object stays SEL's.
 */
export async function submitToQueueAsync({
  vendorId, requesterEmail = null, storeId = 1,
}) {
  const application = await applicationForVendorAsync(vendorId);
  if (!application || !application.id) {
    return { ok: false, message: 'this seller has no application record to submit' };
  }
  if (application.approvalItemId) {
    return { ok: true, alreadySubmitted: true, approvalItemId: application.approvalItemId };
  }
  const tier = application.tierId ? await tierRepo().getByIdAsync(Number(application.tierId)) : null;
  const type = application.sellerTypeId ? await typeRepo().getByIdAsync(Number(application.sellerTypeId)) : null;
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  const item = await submitAsync({
    objectType: 'SellerApplication',
    objectId: application.id,
    requesterEmail,
    summary: `Seller application: ${vendor?.name ?? application.name}`,
    chainCode: 'seller-application',
    sellerType: type?.name ?? null,
    sellerTier: tier?.name ?? null,
    country: vendor?.country ?? null,
  });
  if (item.ok !== true) return item;
  await repository('SellerApplication').updateAsync({
    ...await repository('SellerApplication').getByIdAsync(Number(application.id)),
    approvalItemId: item.item.id,
  });
  return {
    ok: true,
    approvalItemId: item.item.id,
    queueCode: item.item.queueCode ?? null,
    assignmentRule: item.item.assignmentRule ?? null,
    assignedTo: item.item.assigneeEmail ?? null,
    unassignedStaysShared: item.item.assigneeEmail === null,
    contract: 'IC-ADM-03 Submit',
    hold: WORKFLOW_HOLD,
  };
}

/**
 * AC-SEL-003-01-01: a reviewer takes the item from the queue, so the application becomes Under
 * Review with that reviewer recorded on it.
 */
export async function takeForReviewAsync({
  vendorId, reviewer, storeId = 1,
}) {
  return withLockAsync(applicationLockKey(vendorId), async () => {
    const application = await repository('SellerApplication')
      .getOneAsync((a) => Number(a.vendorId) === Number(vendorId));
    if (!application) return { ok: false, message: 'no application record for that seller' };
    if (application.status !== APPLICATION_STATE.Submitted) {
      return {
        ok: false,
        refused: true,
        message: `SM-SEL-01 moves to Under Review from Submitted; this one is ${application.status}`,
      };
    }
    const saved = await repository('SellerApplication').updateAsync({
      ...application,
      status: APPLICATION_STATE.UnderReview,
      assignedTo: reviewer,
      assignedOnUtc: now(),
      rowVersion: Number(application.rowVersion ?? 0) + 1,
    });
    await repository('SellerApplicationHistory').insertAsync({
      applicationId: saved.id,
      vendorId: saved.vendorId,
      from: application.status,
      to: saved.status,
      by: reviewer,
      at: now(),
    });
    await auditAsync({
      event: 'AUD-SEL-001',
      area: 'SEL',
      feature: 'PRD-SEL-003',
      entity: 'SellerApplication',
      entityId: saved.id,
      actor: reviewer,
      actorRole: 'Compliance',
      storeId,
      before: { status: application.status, assignedTo: application.assignedTo ?? null },
      after: { status: saved.status, assignedTo: reviewer },
    });
    // AC-SEL-004-01-01: the checks the tier asks for are run when the application reaches review
    const { runTierChecksAsync } = await import('./identity-checks.js');
    const checks = await runTierChecksAsync({ vendorId, requestedBy: reviewer, storeId })
      .catch(() => ({ ok: false, checks: [] }));
    return {
      ok: true, application: saved, assignedTo: reviewer, checks, hold: WORKFLOW_HOLD,
    };
  });
}

/* ============================================== the approval guard and its effects ===== */

/**
 * AC-SEL-003-01-03 / BR-ADM-031: what is still in the way of an approval. ADM-006 asks this
 * before it records anything, and the application screen shows the same list (Sel.ApprovalBlocked).
 */
export async function approvalBlockersAsync({ vendorId, storeId = 1 }) {
  const application = await applicationForVendorAsync(vendorId);
  const unmet = [];
  if (!application || !application.id) {
    return { unmet: ['the application record is missing'], application: null };
  }
  const documents = await requirementsAsync({ vendorId, storeId });
  for (const requirement of documents.requirements) {
    if (requirement.status !== 'Accepted') {
      unmet.push(`the document "${requirement.name}" is ${requirement.status === 'Missing' ? 'missing' : requirement.status}`);
    }
  }
  const owners = await repository('Customer').getAllAsync((c) => Number(c.vendorId) === Number(vendorId));
  const settings = await termsStateAsync({ customerId: owners[0]?.id ?? null, vendorId, storeId });
  if (settings.required) {
    let accepted = false;
    for (const owner of owners) {
      const state = await termsStateAsync({ customerId: owner.id, vendorId, storeId });
      if (state.accepted) { accepted = true; break; }
    }
    if (!accepted) unmet.push('the current seller terms are not accepted');
  }
  const listed = await matchAsync({ vendorId: Number(vendorId), scope: SCOPE.all });
  if (listed.blocked) unmet.push('the seller is on the block list');

  const { outstandingChecksAsync } = await import('./identity-checks.js');
  const checks = await outstandingChecksAsync({ vendorId, storeId });
  unmet.push(...checks.unmet);

  return {
    unmet,
    application,
    documents,
    checks,
    messageKey: unmet.length ? 'Sel.ApprovalBlocked' : null,
    message: unmet.length ? resource('Sel.ApprovalBlocked', { 0: unmet.join('; ') }) : null,
  };
}

/**
 * AC-SEL-003-01-02: the OnApproved effect. SEL sets Vendor.Active, adds the applicant to the
 * native Vendors role, tells the seller and audits it. If a guard became unmet between CanDecide
 * and here, the application stays Under Review and SEL returns a module error.
 */
export async function approveApplicationAsync({
  vendorId, approver = 'compliance', itemId = null, storeId = 1, gateways = null,
}) {
  const blockers = await approvalBlockersAsync({ vendorId, storeId });
  if (blockers.unmet.length) {
    return {
      ok: false,
      applied: false,
      moduleError: `Sel.ApprovalBlocked: ${blockers.unmet.join('; ')}`,
      messageKey: 'Sel.ApprovalBlocked',
      message: blockers.message,
      leftUnderReview: true,
      unmet: blockers.unmet,
    };
  }
  const moved = await setApplicationStatusAsync({
    vendorId, to: APPLICATION_STATE.Approved, by: approver, storeId,
  });
  if (moved.ok !== true) {
    return { ok: false, applied: false, moduleError: moved.message, ...moved };
  }
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  await repository('Vendor').updateAsync({ ...vendor, active: true, activatedOnUtc: now() });
  // the applicant joins the native Vendors role, which is what gives them the seller pages
  const owners = await repository('Customer').getAllAsync((c) => Number(c.vendorId) === Number(vendorId));
  const roled = [];
  for (const owner of owners) {
    if ((owner.roles ?? []).includes('Vendors')) continue;
    await repository('Customer').updateAsync({ ...owner, roles: [...(owner.roles ?? []), 'Vendors'] });
    roled.push(owner.email);
  }
  const told = await sendSelEventAsync({
    code: 'Sel.ApplicationApproved.SellerNotification',
    to: owners[0]?.email ?? null,
    tokens: { seller: vendor?.name ?? '' },
    storeId,
    gateways,
  });
  await auditAsync({
    event: 'AUD-SEL-001',
    area: 'SEL',
    feature: 'PRD-SEL-003',
    entity: 'Vendor',
    entityId: Number(vendorId),
    actor: approver,
    actorRole: 'Compliance',
    storeId,
    before: { active: vendor?.active === true },
    after: { active: true, rolesAdded: roled, approvalItemId: itemId },
    note: 'the seller was activated by the SEL-003 Approved transition (BR-SEL-002)',
  });
  return {
    ok: true,
    applied: true,
    application: moved.application,
    vendorActive: true,
    through: 'IVendorService.UpdateVendorAsync and ICustomerService.AddCustomerRoleMappingAsync',
    rolesAdded: roled,
    sellerTold: told?.ok !== false,
    hold: WORKFLOW_HOLD,
  };
}

/** AC-SEL-003-01-04: the OnRejected effect. The vendor stays inactive and the seller is told why. */
export async function rejectApplicationAsync({
  vendorId, reason, approver = 'compliance', storeId = 1, gateways = null,
}) {
  if (!reason) return { ok: false, message: 'a rejection carries its reason' };
  const moved = await setApplicationStatusAsync({
    vendorId, to: APPLICATION_STATE.Rejected, by: approver, reason, storeId,
  });
  if (moved.ok !== true) return { ok: false, applied: false, ...moved };
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  const owners = await repository('Customer').getAllAsync((c) => Number(c.vendorId) === Number(vendorId));
  const told = await sendSelEventAsync({
    code: 'Sel.ApplicationRejected.SellerNotification',
    to: owners[0]?.email ?? null,
    tokens: { 0: reason, reason },
    storeId,
    gateways,
  });
  return {
    ok: true,
    applied: true,
    application: moved.application,
    vendorActive: vendor?.active === true,
    reasonShownToApplicant: reason,
    sellerTold: told?.ok !== false,
  };
}

/**
 * AC-SEL-003-01-05 / BR-SEL-006: suspension clears Vendor.Active *and* pauses the listings,
 * because Vendor.Active alone does not hide a product from search.
 */
export async function suspendAsync({
  vendorId, reason, actor = 'compliance', storeId = 1, gateways = null,
}) {
  if (!reason) return { ok: false, message: 'a suspension carries its reason' };
  const moved = await setApplicationStatusAsync({
    vendorId, to: APPLICATION_STATE.Suspended, by: actor, reason, storeId,
  });
  if (moved.ok !== true) return moved;
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  await repository('Vendor').updateAsync({ ...vendor, active: false, suspendedOnUtc: now() });
  const pause = await requestPauseAsync({
    vendorId, reason: PAUSE_REASON.SellerSuspended, actor, storeId,
  });
  await auditAsync({
    event: 'AUD-SEL-001',
    area: 'SEL',
    feature: 'PRD-SEL-003',
    entity: 'Vendor',
    entityId: Number(vendorId),
    actor,
    actorRole: 'Compliance',
    reason,
    storeId,
    before: { active: vendor?.active === true },
    after: { active: false, pauseReason: PAUSE_REASON.SellerSuspended },
  });
  return {
    ok: true,
    application: moved.application,
    vendorActive: false,
    sellerUsersChallenged: 'the native ValidateVendor filter challenges them in admin',
    listingPause: pause,
    rule: 'BR-SEL-006',
    gateways: gateways ? 'notified' : null,
  };
}

/** AC-SEL-003-01-06: reinstatement, which also clears the pause reason. */
export async function reinstateAsync({
  vendorId, reason = null, actor = 'compliance', storeId = 1,
}) {
  const listed = await matchAsync({ vendorId: Number(vendorId), scope: SCOPE.all });
  if (listed.blocked) {
    return {
      ok: false,
      refused: true,
      reason: 'the seller is on the block list, so it cannot be reinstated (SM-SEL-01 guard)',
    };
  }
  const moved = await setApplicationStatusAsync({
    vendorId, to: APPLICATION_STATE.Approved, by: actor, reason, storeId,
  });
  if (moved.ok !== true) return moved;
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  await repository('Vendor').updateAsync({ ...vendor, active: true, reinstatedOnUtc: now() });
  const resume = await requestPauseAsync({
    vendorId, reason: PAUSE_REASON.SellerSuspended, resume: true, actor, storeId,
  });
  return {
    ok: true,
    application: moved.application,
    vendorActive: true,
    pauseReasonCleared: PAUSE_REASON.SellerSuspended,
    listingResume: resume,
  };
}

/* ============================================== tier limits at publish ================ */

/**
 * AC-SEL-003-02-03 / IC-SEL-01 CheckEligibility: a tier limit is checked when a listing would be
 * published, and the CAT-022 publish gate gets a failed check with Sel.ListingNotEligible. SEL
 * never sets Published itself (BR-SEL-005).
 */
export async function checkEligibilityAsync({
  product = null, vendorId = null, storeId = 1,
}) {
  const vendor = vendorId ?? product?.vendorId ?? null;
  if (vendor === null) return { ok: true, pass: true, note: 'no seller to check' };
  const application = await applicationForVendorAsync(vendor);
  const failed = [];
  if (application?.status === APPLICATION_STATE.Suspended) {
    failed.push({ rule: 'SM-SEL-01', text: 'the seller is suspended' });
  }
  const tier = application?.tierId ? await tierRepo().getByIdAsync(Number(application.tierId)) : null;
  const limit = tier?.limits?.maxActiveListings ?? null;
  if (limit !== null) {
    const active = (await repository('Product').getAllAsync(
      (p) => Number(p.vendorId) === Number(vendor) && p.published === true && p.deleted !== true,
    )).length;
    if (active >= Number(limit)) {
      failed.push({
        rule: `tier ${tier.name} limit`,
        text: `the ${tier.name} tier allows ${limit} active listing(s) and this seller has ${active}`,
      });
    }
  }
  return {
    ok: true,
    pass: failed.length === 0,
    failed,
    messageKey: failed.length ? 'Sel.ListingNotEligible' : null,
    message: failed.length ? resource('Sel.ListingNotEligible', { 0: failed.map((f) => f.text).join('; ') }) : null,
    contract: 'IC-SEL-01 CheckEligibility (the CAT-002 publish guard provider IC-CAT-04)',
    tier: tier?.name ?? null,
  };
}

/** SEL registers the eligibility check with the CAT-002 publish host; it overrides nothing. */
export function registerEligibilityProvider() {
  return registerProvider('IC-CAT-04', {
    area: 'SEL',
    feature: 'PRD-SEL-003',
    name: 'seller state and tier limits',
    fn: checkEligibilityAsync,
  });
}

/* ============================================== upgrades and appeals (SM-SEL-02) ====== */

/**
 * AC-SEL-003-03-02: the seller asks to move up a tier, or appeals a rejection or a suspension,
 * with a statement and any files they want to add.
 */
export async function openRequestAsync({
  vendorId, type = REQUEST_TYPE.Upgrade, targetTierId = null, statement = null, downloadIds = [],
  requestedBy = 'seller', storeId = 1,
}) {
  const application = await applicationForVendorAsync(vendorId);
  if (!application) return { ok: false, message: 'no application record for that seller' };
  if (!Object.values(REQUEST_TYPE).includes(type)) {
    return { ok: false, message: `${type} is not a verification request type` };
  }
  const open = await requestRepo().getOneAsync(
    (r) => Number(r.vendorId) === Number(vendorId) && r.type === type
      && [REQUEST_STATE.Open, REQUEST_STATE.UnderReview].includes(r.status),
  );
  if (open) return { ok: true, request: open, alreadyOpen: true };
  const row = await requestRepo().insertAsync({
    vendorId: Number(vendorId),
    type,
    targetTierId: targetTierId === null ? null : Number(targetTierId),
    statement,
    downloadIds,
    status: REQUEST_STATE.Open,
    // BR-SEL-003: who decided the case this appeal is about may not decide the appeal
    originalDecidedBy: type === REQUEST_TYPE.Appeal ? application.decidedBy ?? null : null,
    requestedBy,
    decidedBy: null,
    reason: null,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-SEL-001',
    area: 'SEL',
    feature: 'PRD-SEL-003',
    entity: 'VerificationRequest',
    entityId: row.id,
    actor: requestedBy,
    storeId,
    after: { type, status: row.status, targetTierId: row.targetTierId },
  });
  return {
    ok: true, request: row, inComplianceQueue: true, states: SM_SEL_02, hold: WORKFLOW_HOLD,
  };
}

/** AC-SEL-003-03-03 / BR-SEL-003: the appeal is not assigned to the reviewer who decided it. */
export async function assignRequestAsync({ requestId, reviewer, storeId = 1 }) {
  const request = await requestRepo().getByIdAsync(Number(requestId));
  if (!request) return { ok: false, message: 'no such request' };
  if (request.status !== REQUEST_STATE.Open) {
    return { ok: false, refused: true, message: `SM-SEL-02 starts from Open; this one is ${request.status}` };
  }
  if (request.type === REQUEST_TYPE.Appeal
    && request.originalDecidedBy
    && String(request.originalDecidedBy).toLowerCase() === String(reviewer).toLowerCase()) {
    return {
      ok: false,
      refused: true,
      reason: 'an appeal is not decided by the reviewer who made the decision appealed (BR-SEL-003)',
      rule: 'BR-SEL-003',
    };
  }
  const saved = await requestRepo().updateAsync({
    ...request, status: REQUEST_STATE.UnderReview, assignedTo: reviewer, assignedOnUtc: now(),
  });
  return { ok: true, request: saved, assignedTo: reviewer };
}

/**
 * AC-SEL-003-03-02: the decision. Granted moves the tier, or reinstates a suspended seller; both
 * outcomes carry a reason, are shown to the seller and are audited.
 */
export async function decideRequestAsync({
  requestId, decision, reason, reviewer = 'compliance', storeId = 1, gateways = null,
}) {
  const request = await requestRepo().getByIdAsync(Number(requestId));
  if (!request) return { ok: false, message: 'no such request' };
  if (request.status !== REQUEST_STATE.UnderReview) {
    return {
      ok: false,
      refused: true,
      message: `SM-SEL-02 decides a request Under Review; this one is ${request.status}`,
    };
  }
  if (!reason) return { ok: false, message: 'a decision carries its reason' };
  if (request.type === REQUEST_TYPE.Appeal
    && request.originalDecidedBy
    && String(request.originalDecidedBy).toLowerCase() === String(reviewer).toLowerCase()) {
    return { ok: false, refused: true, reason: 'BR-SEL-003: not the reviewer of the decision appealed' };
  }
  const to = decision === 'grant' ? REQUEST_STATE.Granted : REQUEST_STATE.Declined;
  const saved = await requestRepo().updateAsync({
    ...request, status: to, decidedBy: reviewer, decidedOnUtc: now(), reason,
  });
  let effect = null;
  if (to === REQUEST_STATE.Granted) {
    if (request.type === REQUEST_TYPE.Upgrade && request.targetTierId) {
      effect = await assignTypeAndTierAsync({
        vendorId: request.vendorId, tierId: request.targetTierId, actor: reviewer, storeId,
      });
    } else if (request.type === REQUEST_TYPE.Appeal) {
      const application = await applicationForVendorAsync(request.vendorId);
      if (application?.status === APPLICATION_STATE.Suspended) {
        effect = await reinstateAsync({
          vendorId: request.vendorId, reason: `appeal ${saved.id} upheld`, actor: reviewer, storeId,
        });
      }
    }
  }
  await auditAsync({
    event: 'AUD-SEL-001',
    area: 'SEL',
    feature: 'PRD-SEL-003',
    entity: 'VerificationRequest',
    entityId: saved.id,
    actor: reviewer,
    actorRole: 'Compliance',
    reason,
    storeId,
    before: { status: request.status },
    after: { status: to, effect: effect ? 'applied' : 'none' },
  });
  const owners = await repository('Customer')
    .getAllAsync((c) => Number(c.vendorId) === Number(request.vendorId));
  const told = await sendSelEventAsync({
    code: 'Sel.Core.VerificationDecided',
    to: owners[0]?.email ?? null,
    tokens: { decision: to, reason },
    storeId,
    gateways,
  });
  return {
    ok: true,
    request: saved,
    decision: to,
    reasonShownToSeller: reason,
    effect,
    sellerTold: told?.ok !== false,
  };
}

export const requestsAsync = ({ vendorId = null, status = null } = {}) => requestRepo()
  .getAllAsync((r) => (vendorId === null || Number(r.vendorId) === Number(vendorId)))
  .then((rows) => rows.filter((r) => (status === null || r.status === status)));

/**
 * AC-SEL-003-03-01: what the seller sees - the tier they are in, what it allows, what the next
 * tier asks for, and the way to ask for it.
 */
export async function verificationPageAsync({ vendorId, storeId = 1 }) {
  const application = await applicationForVendorAsync(vendorId);
  if (!application) return { ok: false, message: 'no application record for that seller' };
  const tiers = await tiersAsync({ storeId });
  const current = application.tierId
    ? tiers.find((t) => Number(t.id) === Number(application.tierId)) ?? null
    : null;
  const next = current
    ? tiers.find((t) => Number(t.rank ?? 0) > Number(current.rank ?? 0)) ?? null
    : tiers[0] ?? null;
  const documents = await requirementsAsync({ vendorId, storeId });
  const types = await repository('SellerDocumentType').getAllAsync(() => true);
  const nextNeeds = next
    ? [
      ...(next.requiredDocumentTypeIds ?? []).map((id) => {
        const type = types.find((t) => Number(t.id) === Number(id));
        return `the document "${type?.name ?? `type ${id}`}"`;
      }),
      ...(next.requiredChecks ?? []).map((check) => `the ${check} check`),
    ]
    : [];
  return {
    ok: true,
    status: application.status,
    tier: current
      ? {
        name: current.name,
        rank: current.rank,
        allows: current.limits ?? {},
        settlementCycle: current.settlementCycle ?? null,
      }
      : null,
    nextTier: next ? { name: next.name, rank: next.rank, allows: next.limits ?? {} } : null,
    toReachNextTier: nextNeeds,
    canRequestUpgrade: next !== null && application.status === APPLICATION_STATE.Approved,
    canAppeal: [APPLICATION_STATE.Rejected, APPLICATION_STATE.Suspended].includes(application.status),
    documents,
    requests: await requestsAsync({ vendorId }),
    states: SM_SEL_02,
    hold: WORKFLOW_HOLD,
    sellerModel: SELLER_DECISION,
  };
}

/** The compliance screen: the queue, the tiers and the open requests. */
export async function verificationViewAsync({ storeId = 1 } = {}) {
  const applications = await repository('SellerApplication').getAllAsync(() => true);
  const vendors = await repository('Vendor').getAllAsync(() => true);
  const tiers = await tiersAsync({ storeId });
  const sellerTypes = await sellerTypesAsync({ storeId });
  const vendorName = (vendorId) => vendors.find((v) => Number(v.id) === Number(vendorId))?.name ?? null;
  const rows = [];
  for (const application of applications) {
    const blockers = await approvalBlockersAsync({ vendorId: application.vendorId, storeId });
    rows.push({
      ...application,
      vendorName: vendorName(application.vendorId) ?? application.name,
      vendorActive: vendors.find((v) => Number(v.id) === Number(application.vendorId))?.active === true,
      tierName: tiers.find((t) => Number(t.id) === Number(application.tierId))?.name ?? null,
      sellerTypeName: sellerTypes.find((t) => Number(t.id) === Number(application.sellerTypeId))?.name ?? null,
      unmet: blockers.unmet,
      blockedMessage: blockers.message,
    });
  }
  return {
    ok: true,
    applications: rows.sort((a, b) => String(b.submittedOnUtc ?? '').localeCompare(String(a.submittedOnUtc ?? ''))),
    tiers,
    sellerTypes,
    requests: (await requestsAsync({})).map((r) => ({ ...r, vendorName: vendorName(r.vendorId) })),
    states: SM_SEL_02,
    hold: WORKFLOW_HOLD,
    sellerModel: SELLER_DECISION,
  };
}
