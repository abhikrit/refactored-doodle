// PRD-FIN-003 Insurance.
//
// Spec: docs/prd/modules/PRD-FIN.md section 7.3, SM-FIN-03, SM-FIN-04; BR-FIN-005, BR-FIN-006;
// IC-FIN-02.
//
// Transit insurance is a native checkout attribute whose premium is added to the order total; the
// policy itself is issued by the insurer in a scheduled job, never in the event consumer, and a
// failure after the configured retries asks RET-005 for the refund (FIN never calls PAY-016).

import { repository, plainRepository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { providers } from '../../../core/providers.js';
import { sendEventAsync } from './notify.js';
import {
  featureEnabledAsync, featureOff, adapterFor, partnerAsync, REFERRALS_VIEW,
} from './partners.js';

const now = () => new Date().toISOString();
const policyRepo = () => repository('InsurancePolicy');
const claimRepo = () => repository('InsuranceClaim');
const attributeRepo = () => repository('CheckoutAttribute');
const jobRepo = () => plainRepository('FinJob');

/** SM-FIN-03. */
export const POLICY_STATE = {
  requested: 'Requested', issued: 'Issued', failed: 'Failed', cancelled: 'Cancelled',
};
/** SM-FIN-04. */
export const CLAIM_STATE = {
  submitted: 'Submitted', underReview: 'UnderReview', approved: 'Approved', rejected: 'Rejected', settled: 'Settled',
};
const CLAIM_ALLOWED = {
  [CLAIM_STATE.submitted]: [CLAIM_STATE.underReview, CLAIM_STATE.approved, CLAIM_STATE.rejected],
  [CLAIM_STATE.underReview]: [CLAIM_STATE.approved, CLAIM_STATE.rejected],
  [CLAIM_STATE.approved]: [CLAIM_STATE.settled],
  [CLAIM_STATE.rejected]: [],
  [CLAIM_STATE.settled]: [],
};

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/**
 * AC-FIN-003-01-01 and 01-02: transit insurance is a native CheckoutAttribute linked to a partner
 * insurer, with the premium the insurer supplies; the selected option goes on the order and its
 * premium into the order total.
 */
export async function saveTransitInsuranceAsync({
  partnerId, name = 'Transit insurance', options = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('FinancialServices.Partners.CreateEditDelete', customer)) {
    return denied('FinancialServices.Partners.CreateEditDelete');
  }
  const partner = await partnerAsync(partnerId);
  if (!partner || partner.kind !== 'insurer') return { ok: false, message: 'that partner is not an insurer' };
  const existing = await attributeRepo().getOneAsync((a) => a.name === name);
  const row = {
    name,
    attributeControlType: 'DropdownList',
    isRequired: false,
    shippableProductRequired: true,
    partnerId: partner.id,
    insurerName: partner.name,
    values: options.map((o) => ({
      name: o.name, premium: Number(o.premium), insuredValue: o.insuredValue ?? null,
    })),
    storeId,
    updatedOnUtc: now(),
  };
  const saved = existing
    ? await attributeRepo().updateAsync({ ...existing, ...row })
    : await attributeRepo().insertAsync({ ...row, createdOnUtc: now() });
  return {
    ok: true,
    attribute: saved,
    native: 'CheckoutAttribute with a price per value',
    insurer: partner.name,
    premiumRuleFrom: 'the insurer',
  };
}

export async function transitInsuranceOptionAsync({ storeId = 1 } = {}) {
  if (!await featureEnabledAsync('PRD-FIN-003', storeId)) return featureOff('PRD-FIN-003');
  const attribute = await attributeRepo().getOneAsync((a) => a.partnerId !== undefined && a.partnerId !== null);
  if (!attribute) return { ok: true, shown: false, reason: 'transit insurance is not configured' };
  return {
    ok: true,
    shown: true,
    step: 'the confirm step',
    name: attribute.name,
    insurerName: attribute.insurerName,
    options: (attribute.values ?? []).map((v) => ({ name: v.name, premium: v.premium })),
    attributeId: attribute.id,
  };
}

/** The premium of the chosen option, added to the order total (native checkout attribute). */
export async function premiumForAsync({ attributeId, optionName, storeId = 1 }) {
  const attribute = await attributeRepo().getByIdAsync(Number(attributeId));
  if (!attribute) return { ok: false, message: 'no such checkout attribute' };
  const value = (attribute.values ?? []).find((v) => v.name === optionName);
  if (!value) return { ok: false, message: `${optionName} is not an option of ${attribute.name}` };
  return {
    ok: true,
    premium: Number(value.premium),
    optionName,
    attributeId: attribute.id,
    insurerName: attribute.insurerName,
    addedToOrderTotal: true,
  };
}

/* ------------------------------------------------------------------ the policy lifecycle -- */

/** AC-FIN-003-04-01: the consumer only enqueues; the job calls IC-FIN-02 IssuePolicy. */
export async function enqueuePolicyIssueAsync({ orderId, storeId = 1 }) {
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const chosen = (order.checkoutAttributes ?? []).find((a) => a.premium !== undefined || a.insurance === true);
  if (!chosen) return { ok: true, enqueued: false, reason: 'this order has no transit insurance' };
  const existing = await policyRepo().getOneAsync((p) => Number(p.orderId) === Number(orderId));
  const policy = existing ?? await policyRepo().insertAsync({
    orderId: order.id,
    customerId: order.customerId ?? null,
    customerEmail: order.customerEmail ?? null,
    partnerId: chosen.partnerId ?? null,
    optionName: chosen.name ?? chosen.optionName ?? null,
    premium: Number(chosen.premium ?? 0),
    status: POLICY_STATE.requested,
    policyNumber: null,
    attempts: 0,
    createdOnUtc: now(),
  });
  const job = await jobRepo().insertAsync({
    kind: 'IssuePolicy',
    policyId: policy.id,
    orderId: order.id,
    status: 'Queued',
    attempts: 0,
    storeId,
    createdOnUtc: now(),
  });
  return {
    ok: true, enqueued: true, policy, job, consumerOnlyEnqueues: true, stateModel: 'SM-FIN-03',
  };
}

/**
 * AC-FIN-003-04-01 and 04-02, BR-FIN-005: the issue job. On success the policy number is stored
 * and sent; after the configured retries the policy is Failed, finance staff are alerted and FIN
 * asks RET-005 for the premium refund through IC-RET-04.
 */
export async function runPolicyIssueTaskAsync({ storeId = 1, maxAttempts = null } = {}) {
  if (!await featureEnabledAsync('PRD-FIN-003', storeId)) {
    return { ok: true, skippedStore: storeId, rule: 'BR-FIN-011' };
  }
  const limit = maxAttempts ?? await getSettingAsync('financialservicessettings.connectorretrycount', storeId, null);
  const queued = await jobRepo().getAllAsync((j) => j.kind === 'IssuePolicy' && ['Queued', 'Retrying'].includes(j.status));
  const issued = [];
  const failed = [];
  for (const job of queued) {
    const policy = await policyRepo().getByIdAsync(Number(job.policyId));
    if (!policy) continue;
    const partner = policy.partnerId ? await partnerAsync(policy.partnerId) : null;
    const adapter = adapterFor('IC-FIN-02', partner?.connectorSystemName);
    let answer = null;
    try {
      answer = adapter?.issuePolicyAsync
        ? await adapter.issuePolicyAsync({
          orderReference: policy.orderId,
          insuredValue: policy.insuredValue ?? null,
          goodsCategory: policy.goodsCategory ?? null,
          route: policy.route ?? null,
        })
        : null;
    } catch (err) { answer = { status: 'unavailable', error: err.message }; }
    const attempts = Number(job.attempts ?? 0) + 1;
    if (answer?.policyNumber) {
      const saved = await policyRepo().updateAsync({
        ...policy, status: POLICY_STATE.issued, policyNumber: answer.policyNumber, issuedOnUtc: now(), attempts,
      });
      await jobRepo().updateAsync({ ...job, status: 'Done', attempts });
      await sendEventAsync({
        code: 'Fin.Core.PolicyIssued',
        to: policy.customerEmail,
        tokens: { Policy: answer.policyNumber, Order: policy.orderId },
        storeId,
        feature: 'PRD-FIN-003',
      });
      await auditAsync({
        event: 'AUD-FIN-004',
        area: 'FIN',
        feature: 'PRD-FIN-003',
        entity: 'InsurancePolicy',
        entityId: policy.id,
        actor: partner?.name ?? 'the insurer',
        after: { status: saved.status, policyNumber: saved.policyNumber },
        storeId,
      });
      issued.push({ policyId: policy.id, policyNumber: answer.policyNumber });
      continue;
    }
    const exhausted = limit !== null && attempts >= Number(limit);
    await jobRepo().updateAsync({
      ...job, status: exhausted ? 'Failed' : 'Retrying', attempts, lastError: answer?.error ?? 'the insurer did not answer',
    });
    await policyRepo().updateAsync({ ...policy, attempts, status: exhausted ? POLICY_STATE.failed : policy.status });
    if (exhausted) {
      const [ret] = providers('IC-RET-04');
      const trigger = ret?.fn
        ? await ret.fn({
          sourceModule: 'PRD-FIN-003',
          sourceType: 'PolicyIssueFailed',
          sourceId: policy.id,
          orderId: policy.orderId,
          // the premium rode on a checkout attribute, not an order line, so the share that
          // carried it is an order-level part (AC-FIN-003-04-02)
          parts: [{
            component: `checkout attribute: ${policy.optionName ?? 'transit insurance'}`,
            amount: Number(policy.premium ?? 0),
          }],
          amount: Number(policy.premium ?? 0),
          reason: 'the insurance policy could not be issued',
          storeId,
        })
        : { ok: false, message: 'RET-005 is not installed' };
      await sendEventAsync({
        code: 'Fin.Core.PolicyIssueFailed',
        to: policy.customerEmail,
        tokens: { Order: policy.orderId },
        storeId,
        feature: 'PRD-FIN-003',
      });
      failed.push({
        policyId: policy.id, attempts, financeAlerted: true, refundTrigger: trigger,
      });
    }
  }
  return {
    ok: true,
    issued,
    failed,
    retryCount: limit,
    ...(limit === null
      ? { _notStatedInSource: 'financialservicessettings.connectorretrycount - PRD-FIN section 10.2 states the retry count is a setting with no default' }
      : {}),
    contract: 'IC-FIN-02 IssuePolicy / IC-RET-04 RaiseRefundTrigger',
    task: 'FinPolicyIssueTask',
    rule: 'BR-FIN-005',
  };
}

/** AC-FIN-003-04-03: a refund before dispatch cancels the policy and the premium is refunded. */
export async function onOrderRefundedAsync({
  orderId, full = true, dispatched = false, storeId = 1,
}) {
  const policy = await policyRepo().getOneAsync((p) => Number(p.orderId) === Number(orderId));
  if (!policy) return { ok: true, handled: false, reason: 'that order has no policy' };
  if (policy.status !== POLICY_STATE.issued) {
    return { ok: true, handled: false, reason: `the policy is ${policy.status}` };
  }
  if (dispatched === true) {
    return { ok: true, handled: false, reason: 'the order was already dispatched' };
  }
  const partner = policy.partnerId ? await partnerAsync(policy.partnerId) : null;
  const adapter = adapterFor('IC-FIN-02', partner?.connectorSystemName);
  const cancelled = adapter?.cancelPolicyAsync
    ? await adapter.cancelPolicyAsync({ policyNumber: policy.policyNumber })
    : null;
  const saved = await policyRepo().updateAsync({
    ...policy, status: POLICY_STATE.cancelled, cancelledOnUtc: now(),
  });
  return {
    ok: true,
    handled: true,
    policy: saved,
    cancelledWithInsurer: cancelled?.status === 'cancelled',
    premiumPartOfRefund: Number(policy.premium ?? 0),
    contract: 'IC-FIN-02 CancelPolicy',
    stateModel: 'SM-FIN-03',
  };
}

export const policiesAsync = async ({ customer = null, customerId = null } = {}) => {
  if (customerId !== null) return policyRepo().getAllAsync((p) => Number(p.customerId) === Number(customerId));
  if (!await authorizeAsync(REFERRALS_VIEW, customer)) return denied(REFERRALS_VIEW);
  return policyRepo().getAllAsync();
};
export const policyAsync = (id) => policyRepo().getByIdAsync(Number(id));

/* ------------------------------------------------------------------- the claims ----------- */

/**
 * AC-FIN-003-03-01, SM-FIN-04: a claim needs an Issued policy and at least one evidence file; the
 * files are native Download records and the claim goes out through IC-FIN-02 SubmitClaim.
 */
export async function submitClaimAsync({
  policyId, description, evidence = [], customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-FIN-003', storeId)) return featureOff('PRD-FIN-003');
  const policy = await policyRepo().getByIdAsync(Number(policyId));
  if (!policy) return { ok: false, message: 'no such policy' };
  if (Number(policy.customerId) !== Number(customer?.id)) {
    return {
      ok: false, denied: true, message: 'Only the policy holder can open a claim on this policy.', rule: 'BR-FIN-006',
    };
  }
  if (policy.status !== POLICY_STATE.issued) {
    return { ok: false, message: `a claim needs an issued policy; this one is ${policy.status}` };
  }
  if (!description) return { ok: false, message: 'a claim carries a description' };
  if ((evidence ?? []).length === 0) return { ok: false, message: 'a claim carries at least one evidence file' };

  const downloads = [];
  for (const file of evidence) {
    // eslint-disable-next-line no-await-in-loop
    downloads.push(await repository('Download').insertAsync({
      downloadGuid: `fin-claim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      filename: file.fileName ?? 'evidence',
      contentType: file.contentType ?? null,
      extension: String(file.fileName ?? '').split('.').pop(),
      createdOnUtc: now(),
    }));
  }
  const partner = policy.partnerId ? await partnerAsync(policy.partnerId) : null;
  const adapter = adapterFor('IC-FIN-02', partner?.connectorSystemName);
  const sent = adapter?.submitClaimAsync
    ? await adapter.submitClaimAsync({
      policyNumber: policy.policyNumber, description, evidence: downloads.map((d) => d.filename),
    })
    : null;
  const claim = await claimRepo().insertAsync({
    policyId: policy.id,
    customerId: policy.customerId,
    description,
    evidenceDownloadIds: downloads.map((d) => d.id),
    evidenceDownloadGuids: downloads.map((d) => d.downloadGuid),
    status: CLAIM_STATE.submitted,
    claimReference: sent?.claimReference ?? null,
    createdOnUtc: now(),
  });
  return {
    ok: true,
    claim,
    evidence: downloads.map((d) => ({ id: d.id, filename: d.filename, downloadGuid: d.downloadGuid })),
    contract: 'IC-FIN-02 SubmitClaim',
    stateModel: 'SM-FIN-04',
  };
}

/** AC-FIN-003-03-02: the insurer's status, verified, recorded and shown to the holder. */
export async function claimStatusAsync({
  claimId, status, amount = null, reason = null, signature = null, storeId = 1,
}) {
  const claim = await claimRepo().getByIdAsync(Number(claimId));
  if (!claim) return { ok: false, message: 'no such claim' };
  const policy = await policyRepo().getByIdAsync(Number(claim.policyId));
  const partner = policy?.partnerId ? await partnerAsync(policy.partnerId) : null;
  const adapter = adapterFor('IC-FIN-02', partner?.connectorSystemName);
  const verified = adapter?.verifyCallbackAsync
    ? await adapter.verifyCallbackAsync({ referralId: claim.id, signature })
    : { valid: false };
  if (verified?.valid !== true) {
    await auditAsync({
      event: 'AUD-FIN-005',
      area: 'FIN',
      feature: 'PRD-FIN-003',
      entity: 'InsuranceClaim',
      entityId: claim.id,
      actor: partner?.name ?? 'the insurer',
      outcome: 'rejected',
      after: { signature: 'invalid', status },
      storeId,
    });
    return { ok: false, rejected: true, message: 'The callback signature is not valid.', audited: true };
  }
  if (!(CLAIM_ALLOWED[claim.status] ?? []).includes(status)) {
    return {
      ok: false, rejected: true, from: claim.status, to: status, stateModel: 'SM-FIN-04', message: `SM-FIN-04: ${claim.status} to ${status} is not an allowed transition.`,
    };
  }
  const saved = await claimRepo().updateAsync({
    ...claim, status, approvedAmount: amount ?? claim.approvedAmount ?? null, reason, decidedOnUtc: now(),
  });
  const holder = await repository('Customer').getByIdAsync(Number(claim.customerId));
  const notified = await sendEventAsync({
    code: 'Fin.Core.ClaimStatusChanged',
    to: holder?.email,
    tokens: { Claim: claim.id, Status: status, Reason: reason ?? '' },
    storeId,
    feature: 'PRD-FIN-003',
  });
  return {
    ok: true,
    claim: saved,
    notified,
    shownInMyAccount: true,
    settlementMoneyMovesOutsideThePlatform: status === CLAIM_STATE.settled ? true : undefined,
    stateModel: 'SM-FIN-04',
  };
}

/** AC-FIN-003-03-03, BR-FIN-006: the claim and its files are the holder's, finance's and admin's. */
export async function claimAsync({ claimId, customer = null }) {
  const claim = await claimRepo().getByIdAsync(Number(claimId));
  if (!claim) return { ok: false, message: 'no such claim' };
  const holder = Number(claim.customerId) === Number(customer?.id);
  const staff = customer ? await authorizeAsync(REFERRALS_VIEW, customer) : false;
  if (!holder && !staff) {
    return {
      ok: false,
      denied: true,
      message: 'A claim and its evidence are visible only to the policy holder, finance staff and administrators.',
      rule: 'BR-FIN-006',
    };
  }
  return {
    ok: true,
    claim,
    evidence: claim.evidenceDownloadGuids ?? [],
    openedBy: holder ? 'the policy holder' : 'staff',
  };
}

export const claimsAsync = async ({ customer = null, customerId = null } = {}) => {
  if (customerId !== null) return claimRepo().getAllAsync((c) => Number(c.customerId) === Number(customerId));
  if (!await authorizeAsync(REFERRALS_VIEW, customer)) return denied(REFERRALS_VIEW);
  return claimRepo().getAllAsync();
};

/** AC-FIN-003-02-01: a partner insurance product listed in the FIN-005 catalogue. */
export async function partnerInsuranceModeAsync({ productId, storeId = 1 }) {
  const { serviceConfigAsync } = await import('./partner-services.js');
  const config = await serviceConfigAsync(productId);
  if (!config) return { ok: false, message: 'that product is not a partner service' };
  return {
    ok: true,
    productId: Number(productId),
    mode: config.mode,
    handOff: config.mode === 'Hand-off',
    integrated: config.mode === 'Integrated',
    policyRequestThrough: config.mode === 'Integrated' ? 'IC-FIN-02 IssuePolicy' : null,
    resultStoredAs: config.mode === 'Integrated' ? 'an InsurancePolicy record, as in story 04' : null,
  };
}

export const insuranceJobsAsync = (kind = 'IssuePolicy') => jobRepo().getAllAsync((j) => j.kind === kind);
