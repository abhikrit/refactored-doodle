// SEL-004 identity and registry verification: the seller's own identity, tax number, business
// registration and mobile-money registration checked against official sources.
//
// SEL owns none of the checking. IAM-020 owns the adapter framework and the result values
// (IC-IAM-02 Verify and GetCapabilities); the contract SEL-004 once had of its own, IC-SEL-04, is
// withdrawn. What SEL owns is the record against the seller and what it means for the approval:
// NotVerified blocks it until a second authorised person overrides it with a reason, Inconclusive
// goes to manual review first, and where no adapter can answer at all the check is NotAvailable
// and the documents of SEL-002 carry the weight instead (BR-SEL-007, decision ONE-RECORD).

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import {
  verifyIdentityAsync, verificationCapabilitiesAsync,
} from '../../product-iam/services/auth-events.js';
import { applicationForVendorAsync } from './applications.js';

const checkRepo = () => repository('IdentityCheckResult');

/** The result values of IC-IAM-02, plus the one SEL adds when nothing can answer. */
export const CHECK_RESULT = {
  Verified: 'Verified',
  NotVerified: 'NotVerified',
  Inconclusive: 'Inconclusive',
  Unavailable: 'Unavailable',
  NotAvailable: 'NotAvailable',
};

export const MANUAL_OUTCOME = { Confirmed: 'Confirmed', NotConfirmed: 'NotConfirmed' };

/** The identity types a tier may ask for. The names are IAM-020's. */
export const IDENTITY_TYPE = {
  nationalId: 'national-id',
  taxNumber: 'tax-number',
  businessRegistration: 'business-registration',
  mobileNumber: 'mobile-number',
};

const now = () => new Date().toISOString();

/**
 * AC-SEL-004-01-01: the check itself. SEL asks IAM-020 whether an adapter supports the country and
 * identity type at all, calls Verify when it does, and stores the result with the adapter
 * reference, the matched fields and the time.
 */
export async function runCheckAsync({
  vendorId, identityType, country = null, identifier = null, name = null,
  requestedBy = 'compliance', storeId = 1, adapter = null,
}) {
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  if (!vendor) return { ok: false, message: 'no such seller' };
  const inCountry = country ?? vendor.country ?? null;
  const capabilities = await verificationCapabilitiesAsync({
    country: inCountry, identityType, storeId,
  });

  // AC-SEL-004-02-02: nothing can answer, so the check is NotAvailable and the documents apply
  if (!capabilities.supported) {
    const row = await checkRepo().insertAsync({
      vendorId: Number(vendorId),
      identityType,
      country: inCountry,
      result: CHECK_RESULT.NotAvailable,
      adapterReference: null,
      matchedFields: [],
      checkedOnUtc: now(),
      requestedBy,
      storeId: Number(storeId),
    });
    await auditAsync({
      event: 'AUD-SEL-012',
      area: 'SEL',
      feature: 'PRD-SEL-004',
      entity: 'IdentityCheckResult',
      entityId: row.id,
      actor: requestedBy,
      storeId,
      after: { identityType, result: row.result, country: inCountry },
      note: 'no adapter supports this check, so document verification applies instead (SEL-002)',
    });
    return {
      ok: true,
      check: row,
      result: CHECK_RESULT.NotAvailable,
      documentVerificationApplies: true,
      contract: 'IC-IAM-02 GetCapabilities',
    };
  }

  const answer = await verifyIdentityAsync({
    subjectType: 'Vendor',
    subjectId: Number(vendorId),
    country: inCountry,
    identityType,
    identifier,
    name: name ?? vendor.name,
    requestedBy: 'SEL',
    adapter,
    storeId,
  });
  if (answer.ok !== true) return { ok: false, message: answer.message };

  const row = await checkRepo().insertAsync({
    vendorId: Number(vendorId),
    identityType,
    country: inCountry,
    result: answer.adapterResult ?? answer.result,
    adapterReference: answer.reference ?? null,
    adapterSystemName: answer.adapter ?? null,
    iamCaseId: answer.case?.id ?? null,
    matchedFields: answer.case?.matchedFields ?? [],
    nameGiven: name ?? vendor.name,
    checkedOnUtc: now(),
    requestedBy,
    manualReviewOutcome: null,
    manualReviewBy: null,
    manualReviewReason: null,
    evidenceReference: null,
    overrideBy: null,
    overrideReason: null,
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-SEL-012',
    area: 'SEL',
    feature: 'PRD-SEL-004',
    entity: 'IdentityCheckResult',
    entityId: row.id,
    actor: requestedBy,
    storeId,
    after: {
      identityType, result: row.result, adapter: row.adapterSystemName, reference: row.adapterReference,
    },
  });
  return {
    ok: true,
    check: row,
    result: row.result,
    adapter: row.adapterSystemName,
    reference: row.adapterReference,
    matchedFields: row.matchedFields,
    contract: 'IC-IAM-02 Verify',
    needsManualReview: row.result === CHECK_RESULT.Inconclusive,
    retried: row.result === CHECK_RESULT.Unavailable,
  };
}

/**
 * AC-SEL-004-01-01: the checks the tier asks for, run when the application reaches Under Review.
 * A check already Verified is not asked again.
 */
export async function runTierChecksAsync({
  vendorId, requestedBy = 'compliance', storeId = 1, adapter = null, identifiers = {},
}) {
  const application = await applicationForVendorAsync(vendorId);
  const tier = application?.tierId
    ? await repository('SellerTier').getByIdAsync(Number(application.tierId))
    : null;
  const required = tier?.requiredChecks ?? [];
  const checks = [];
  for (const identityType of required) {
    const existing = await checkRepo().getOneAsync(
      (c) => Number(c.vendorId) === Number(vendorId) && c.identityType === identityType
        && c.result === CHECK_RESULT.Verified,
    );
    if (existing) { checks.push({ identityType, result: existing.result, alreadyVerified: true }); continue; }
    const run = await runCheckAsync({
      vendorId,
      identityType,
      identifier: identifiers[identityType] ?? null,
      requestedBy,
      storeId,
      adapter,
    });
    checks.push({ identityType, result: run.result ?? null, checkId: run.check?.id ?? null });
  }
  return {
    ok: true, checks, required, tier: tier?.name ?? null,
  };
}

/**
 * AC-SEL-004-02-01: where the provider supports mobile-money KYC, the registered name that comes
 * back is compared with the seller or owner name and the result stored as any other check.
 */
export async function runMobileMoneyCheckAsync({
  vendorId, mobileNumber, ownerName = null, requestedBy = 'seller', storeId = 1, adapter = null,
}) {
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  if (!vendor) return { ok: false, message: 'no such seller' };
  const capabilities = await verificationCapabilitiesAsync({
    country: vendor.country ?? null, identityType: IDENTITY_TYPE.mobileNumber, storeId,
  });
  const run = await runCheckAsync({
    vendorId,
    identityType: IDENTITY_TYPE.mobileNumber,
    identifier: mobileNumber,
    name: ownerName ?? vendor.name,
    requestedBy,
    storeId,
    adapter,
  });
  if (run.ok !== true) return run;
  const registeredName = run.matchedFields?.includes('name') ? (ownerName ?? vendor.name) : null;
  const nameMatches = run.result === CHECK_RESULT.Verified && registeredName !== null;
  if (run.check) {
    await checkRepo().updateAsync({
      ...run.check, nameComparedWith: ownerName ?? vendor.name, nameMatches,
    });
  }
  return {
    ...run,
    mobileMoneyKycSupported: capabilities.supported,
    nameComparedWith: ownerName ?? vendor.name,
    nameMatches,
    documentVerificationApplies: run.result === CHECK_RESULT.NotAvailable,
  };
}

/**
 * AC-SEL-004-01-04 / decision ONE-RECORD: an Inconclusive result is reviewed by hand before the
 * approval can go on. Confirmed satisfies the check; NotConfirmed is treated as NotVerified.
 */
export async function recordManualReviewAsync({
  checkId, outcome, reason, evidenceReference = null, reviewer = 'compliance', storeId = 1,
}) {
  const check = await checkRepo().getByIdAsync(Number(checkId));
  if (!check) return { ok: false, message: 'no such check' };
  if (check.result !== CHECK_RESULT.Inconclusive) {
    return {
      ok: false,
      refused: true,
      message: `only an Inconclusive check goes to manual review; this one is ${check.result}`,
    };
  }
  if (!Object.values(MANUAL_OUTCOME).includes(outcome)) {
    return { ok: false, message: 'the outcome is Confirmed or NotConfirmed' };
  }
  if (!reason) return { ok: false, reasonRequired: true, message: 'a manual review carries its reason' };
  if (!evidenceReference) {
    return { ok: false, evidenceRequired: true, message: 'a manual review records what it was evidenced by' };
  }
  const saved = await checkRepo().updateAsync({
    ...check,
    manualReviewOutcome: outcome,
    manualReviewBy: reviewer,
    manualReviewReason: reason,
    manualReviewOnUtc: now(),
    evidenceReference,
  });
  await auditAsync({
    event: 'AUD-SEL-012',
    area: 'SEL',
    feature: 'PRD-SEL-004',
    entity: 'IdentityCheckResult',
    entityId: saved.id,
    actor: reviewer,
    actorRole: 'Compliance',
    reason,
    storeId,
    before: { manualReviewOutcome: null },
    after: { manualReviewOutcome: outcome, evidenceReference },
  });
  return {
    ok: true,
    check: saved,
    outcome,
    satisfiesCheck: outcome === MANUAL_OUTCOME.Confirmed,
    treatedAsNotVerified: outcome === MANUAL_OUTCOME.NotConfirmed,
    decision: 'ONE-RECORD',
  };
}

/**
 * AC-SEL-004-01-02 / BR-SEL-007: a NotVerified result (or a NotConfirmed manual review) blocks
 * the approval until a second authorised user overrides it with a reason - someone who is not the
 * person who asked for the check and is not linked to the seller.
 */
export async function overrideCheckAsync({
  checkId, reason, by, storeId = 1,
}) {
  const check = await checkRepo().getByIdAsync(Number(checkId));
  if (!check) return { ok: false, message: 'no such check' };
  const blocking = check.result === CHECK_RESULT.NotVerified
    || check.manualReviewOutcome === MANUAL_OUTCOME.NotConfirmed;
  if (!blocking) {
    return {
      ok: false,
      refused: true,
      message: `only a NotVerified check needs an override; this one is ${check.result}`,
    };
  }
  if (!reason) return { ok: false, reasonRequired: true, message: 'an override carries its reason' };
  if (!by) return { ok: false, message: 'an override records who made it' };
  if (String(check.requestedBy ?? '').toLowerCase() === String(by).toLowerCase()) {
    return {
      ok: false,
      refused: true,
      reason: 'the override is made by a second authorised user, not by the person who asked for the check (BR-SEL-007)',
      rule: 'BR-SEL-007',
    };
  }
  const user = await repository('Customer').getOneAsync((c) => c.email === by);
  if (user && Number(user.vendorId) === Number(check.vendorId)) {
    return {
      ok: false,
      refused: true,
      reason: 'a user linked to the seller does not override its own checks (BR-SEL-007)',
      rule: 'BR-SEL-007',
    };
  }
  const saved = await checkRepo().updateAsync({
    ...check, overrideBy: by, overrideReason: reason, overriddenOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-SEL-012',
    area: 'SEL',
    feature: 'PRD-SEL-004',
    entity: 'IdentityCheckResult',
    entityId: saved.id,
    actor: by,
    actorRole: 'Compliance',
    reason,
    storeId,
    before: { result: check.result, overrideBy: null },
    after: { overrideBy: by, overrideReason: reason },
  });
  return {
    ok: true, check: saved, overriddenBy: by, rule: 'BR-SEL-007',
  };
}

/**
 * AC-SEL-004-01-03: the scheduled retry for a check the adapter could not answer. The application
 * stays Under Review in the meantime, and a reviewer may still decide by hand.
 */
export async function retryUnavailableTaskAsync({
  storeId = 1, adapter = null, requestedBy = 'system',
} = {}) {
  const pending = await checkRepo().getAllAsync((c) => c.result === CHECK_RESULT.Unavailable
    && !c.overrideBy && !c.manualReviewOutcome);
  const retried = [];
  for (const check of pending) {
    const run = await runCheckAsync({
      vendorId: check.vendorId,
      identityType: check.identityType,
      country: check.country,
      identifier: check.identifier ?? null,
      name: check.nameGiven ?? null,
      requestedBy,
      storeId,
      adapter,
    });
    if (run.ok === true) {
      await checkRepo().updateAsync({ ...check, supersededByCheckId: run.check.id, retriedOnUtc: now() });
      retried.push({ was: check.id, now: run.check.id, result: run.result });
    }
  }
  return {
    ok: true, retried, pending: pending.length, reviewerMayDecideManually: true,
  };
}

/**
 * What the approval guard reads (AC-SEL-004-01-02 and 01-04): the checks the tier asks for that
 * are not settled yet, in the words the reviewer sees.
 */
export async function outstandingChecksAsync({ vendorId, storeId = 1 }) {
  const application = await applicationForVendorAsync(vendorId);
  const tier = application?.tierId
    ? await repository('SellerTier').getByIdAsync(Number(application.tierId))
    : null;
  const required = tier?.requiredChecks ?? [];
  const results = await checkRepo().getAllAsync((c) => Number(c.vendorId) === Number(vendorId));
  const unmet = [];
  const settled = [];
  for (const identityType of required) {
    const mine = results
      .filter((c) => c.identityType === identityType && !c.supersededByCheckId)
      .sort((a, b) => String(b.checkedOnUtc).localeCompare(String(a.checkedOnUtc)));
    const latest = mine[0] ?? null;
    if (!latest) { unmet.push(`the ${identityType} check has not been run`); continue; }
    if (latest.result === CHECK_RESULT.Verified
      || latest.result === CHECK_RESULT.NotAvailable
      || latest.manualReviewOutcome === MANUAL_OUTCOME.Confirmed
      || latest.overrideBy) {
      settled.push({ identityType, result: latest.result, overriddenBy: latest.overrideBy ?? null });
      continue;
    }
    if (latest.result === CHECK_RESULT.Inconclusive && !latest.manualReviewOutcome) {
      unmet.push(`the ${identityType} check is inconclusive and needs a manual review`);
      continue;
    }
    if (latest.result === CHECK_RESULT.Unavailable) {
      unmet.push(`the ${identityType} check could not be answered and is waiting to be retried`);
      continue;
    }
    unmet.push(`the ${identityType} check came back not verified and needs an override by a second person`);
  }
  return {
    unmet, settled, required, tier: tier?.name ?? null, results,
  };
}

export const checksForAsync = (vendorId) => checkRepo()
  .getAllAsync((c) => Number(c.vendorId) === Number(vendorId))
  .then((rows) => rows.sort((a, b) => String(b.checkedOnUtc).localeCompare(String(a.checkedOnUtc))));

/** What the application screen shows about the checks, and what the capabilities are. */
export async function checksViewAsync({ vendorId, storeId = 1 }) {
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  const outstanding = await outstandingChecksAsync({ vendorId, storeId });
  return {
    ok: true,
    vendorId: Number(vendorId),
    checks: await checksForAsync(vendorId),
    outstanding: outstanding.unmet,
    settled: outstanding.settled,
    required: outstanding.required,
    capabilities: await verificationCapabilitiesAsync({ country: vendor?.country ?? null, storeId }),
    resultValues: Object.values(CHECK_RESULT),
    owner: 'PRD-IAM-020 owns the adapters and the result values (IC-IAM-02); IC-SEL-04 is withdrawn',
    rule: 'BR-SEL-007',
  };
}
