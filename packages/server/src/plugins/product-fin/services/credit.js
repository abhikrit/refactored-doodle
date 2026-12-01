// PRD-FIN-001 Credit marketplace and PRD-FIN-002 Invoice discounting.
//
// Spec: docs/prd/modules/PRD-FIN.md sections 7.1 and 7.2, SM-FIN-01, SM-FIN-02, SM-FIN-07;
// BR-FIN-001 to BR-FIN-004; IC-FIN-01; AUD-FIN-001 to AUD-FIN-005.
//
// The decision is the lender's: FIN carries the consented data set there, records what comes back
// and deducts a repayment through the SEL-017 settlement, never by moving money itself.

import { repository, plainRepository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';
import { sendEventAsync } from './notify.js';
import {
  featureEnabledAsync, featureOff, adapterFor, partnerAsync, partnerProductAsync,
  partnerProductsAsync, activeConsentForAsync, buildDataSetAsync, consentRequired,
  REFERRALS_VIEW, REPAYMENTS_MANAGE,
} from './partners.js';

const now = () => new Date().toISOString();
const referralRepo = () => repository('FinanceReferral');
const instructionRepo = () => repository('RepaymentInstruction');
const financingRepo = () => repository('InvoiceFinancing');
const jobRepo = () => plainRepository('FinJob');

/** SM-FIN-01. */
export const REFERRAL_STATE = {
  referred: 'Referred', submitted: 'Submitted', approved: 'Approved', declined: 'Declined', disbursed: 'Disbursed', closed: 'Closed',
};
const REFERRAL_ALLOWED = {
  [REFERRAL_STATE.referred]: [REFERRAL_STATE.submitted],
  [REFERRAL_STATE.submitted]: [REFERRAL_STATE.approved, REFERRAL_STATE.declined],
  [REFERRAL_STATE.approved]: [REFERRAL_STATE.disbursed],
  [REFERRAL_STATE.disbursed]: [REFERRAL_STATE.closed],
  [REFERRAL_STATE.declined]: [],
  [REFERRAL_STATE.closed]: [],
};

/** SM-FIN-07. */
export const INSTRUCTION_STATE = {
  active: 'Active', suspended: 'Suspended', ended: 'Ended',
};

/** SM-FIN-02. */
export const FINANCING_STATE = {
  offered: 'Offered', financed: 'Financed', declined: 'Declined', settled: 'Settled',
};

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ----------------------------------------------- FIN-001 the offers and the referral ------ */

/**
 * AC-FIN-001-01-01: the seller's Finance page lists the partner name, the product name and the
 * partner's own description. The platform shows no rate, limit or decision of its own.
 */
export async function financeOffersAsync({
  customer = null, audience = 'sellers', categoryId = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-FIN-001', storeId)) return featureOff('PRD-FIN-001');
  const products = await partnerProductsAsync({ audience, active: true });
  const offers = [];
  for (const product of products) {
    const partner = await partnerAsync(product.partnerId);
    if (!partner || partner.active !== true) continue;
    if (categoryId !== null && product.categoryId !== null
        && Number(product.categoryId) !== Number(categoryId)) continue;
    offers.push({
      partnerProductId: product.id,
      partnerName: partner.name,
      productName: product.name,
      description: product.description,
      audience: product.audience,
      dataCategories: product.dataCategories ?? [],
    });
  }
  return {
    ok: true,
    offers,
    platformShowsNoRate: true,
    platformShowsNoLimit: true,
    platformShowsNoDecision: true,
    decisionsComeFrom: 'the partner',
    rule: 'BR-FIN-001',
  };
}

/** AC-FIN-001-02-01: the offer link on a product page, for a buyer product linked to a category. */
export async function offerLinkForProductAsync({ productId, storeId = 1 }) {
  if (!await featureEnabledAsync('PRD-FIN-001', storeId)) return featureOff('PRD-FIN-001');
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const categories = (product.categoryIds ?? []).map(Number);
  const candidates = await partnerProductsAsync({ audience: 'buyers', active: true });
  const links = [];
  for (const candidate of candidates) {
    const partner = await partnerAsync(candidate.partnerId);
    if (!partner || partner.active !== true) continue;
    if (candidate.categoryId === null || categories.includes(Number(candidate.categoryId))) {
      links.push({
        partnerProductId: candidate.id,
        partnerName: partner.name,
        productName: candidate.name,
        startsReferralFlow: true,
      });
    }
  }
  return { ok: true, productId: Number(productId), offerLinks: links };
}

/**
 * AC-FIN-001-03-02 and 03-03, SM-FIN-01: without the consent nothing is sent and no referral is
 * created; with it the referral is created Referred and submitted through IC-FIN-01
 * SubmitApplication, carrying only the consented categories.
 */
export async function applyAsync({
  customer, partnerProductId, agreed = false, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-FIN-001', storeId)) return featureOff('PRD-FIN-001');
  if (!customer?.id) return { ok: false, message: 'sign in to apply' };
  const product = await partnerProductAsync(partnerProductId);
  if (!product) return { ok: false, message: 'no such partner product' };
  const partner = await partnerAsync(product.partnerId);
  if (!partner || partner.active !== true) return { ok: false, message: 'that partner is not active' };
  if (agreed !== true) return consentRequired();

  const { recordConsentAsync } = await import('./partners.js');
  const consent = await recordConsentAsync({
    customerId: customer.id, partnerProductId, decision: 'accepted', storeId,
  });
  const referral = await referralRepo().insertAsync({
    customerId: customer.id,
    vendorId: customer.vendorId ?? null,
    partnerId: partner.id,
    partnerProductId: product.id,
    status: REFERRAL_STATE.referred,
    acceptanceId: consent.acceptanceId,
    partnerReference: null,
    createdOnUtc: now(),
  });

  const built = await buildDataSetAsync({ customerId: customer.id, partnerProductId });
  const adapter = adapterFor('IC-FIN-01', partner.connectorSystemName);
  let answer = null;
  if (adapter) {
    try {
      answer = await adapter.submitApplicationAsync({
        partner: partner.name,
        loanProduct: product.name,
        dataSet: built.dataSet,
        consentReference: consent.acceptanceId,
        customerReference: customer.id,
      });
    } catch (err) {
      answer = { status: 'unavailable', error: err.message };
    }
  }
  const submitted = answer?.reference
    ? await referralRepo().updateAsync({
      ...referral, status: REFERRAL_STATE.submitted, partnerReference: answer.reference, submittedOnUtc: now(),
    })
    : referral;
  await auditAsync({
    event: 'AUD-FIN-001',
    area: 'FIN',
    feature: 'PRD-FIN-001',
    entity: 'FinanceReferral',
    entityId: referral.id,
    actor: customer.email,
    after: { status: submitted.status, partnerReference: submitted.partnerReference, categoriesSent: built.categoriesSent },
    storeId,
    note: 'credit application sent to the partner',
  });
  return {
    ok: true,
    referral: submitted,
    consent,
    categoriesSent: built.categoriesSent,
    categoriesOutsideScope: built.categoriesOutsideScope,
    contract: 'IC-FIN-01 SubmitApplication',
    stateModel: 'SM-FIN-01',
  };
}

/** AC-FIN-001-03-04: the withdrawal, and the send gate that reads it back. */
export async function withdrawConsentAsync({
  customer, partnerId, purpose = null, storeId = 1,
}) {
  if (!customer?.id) return { ok: false, message: 'sign in to withdraw a consent' };
  const partner = await partnerAsync(partnerId);
  if (!partner) return { ok: false, message: 'no such partner' };
  const referral = await referralRepo().getOneAsync(
    (r) => Number(r.customerId) === Number(customer.id) && Number(r.partnerId) === Number(partnerId),
  );
  const product = referral ? await partnerProductAsync(referral.partnerProductId) : null;
  const { recordConsentAsync } = await import('./partners.js');
  const recorded = product
    ? await recordConsentAsync({
      customerId: customer.id, partnerProductId: product.id, decision: 'withdrawn', storeId,
    })
    : { ok: false, message: 'no consent to withdraw for that partner' };
  const adapter = adapterFor('IC-FIN-01', partner.connectorSystemName);
  const told = adapter?.withdrawConsentAsync
    ? await adapter.withdrawConsentAsync({ consentReference: referral?.acceptanceId ?? null })
    : null;
  const active = await activeConsentForAsync({ customerId: customer.id, partnerId });
  return {
    ok: recorded.ok !== false,
    withdrawal: recorded,
    partnerTold: Boolean(told),
    contract: 'IC-IAM-05 RecordAcceptance / IC-FIN-01 WithdrawConsent',
    activeConsent: active.active,
    nothingMoreSent: active.active === false,
    rule: 'BR-FIN-002',
  };
}

/** The gate every later send passes: with no active consent nothing goes out (BR-FIN-002). */
export async function sendToPartnerAsync({
  customerId, partnerId, payload = {}, operation = 'SubmitApplication',
}) {
  const active = await activeConsentForAsync({ customerId, partnerId });
  if (active.active !== true) {
    return {
      ok: false, sent: false, reason: 'no active consent for that partner', rule: 'BR-FIN-002',
    };
  }
  const partner = await partnerAsync(partnerId);
  const adapter = adapterFor('IC-FIN-01', partner?.connectorSystemName);
  if (!adapter) return { ok: false, sent: false, reason: 'the partner connector is not installed' };
  const fn = {
    SubmitApplication: adapter.submitApplicationAsync,
    ShareInvoice: adapter.shareInvoiceAsync,
    ReportRepayment: adapter.reportRepaymentAsync,
  }[operation];
  if (!fn) return { ok: false, sent: false, reason: `IC-FIN-01 has no operation ${operation}` };
  const answer = await fn(payload);
  return {
    ok: true, sent: true, answer, operation, contract: 'IC-FIN-01',
  };
}

/**
 * AC-FIN-001-06-01, IC-FIN-01 StatusCallback: the signature is verified, the status follows
 * SM-FIN-01 and the seller is told; an invalid signature is rejected and audited (AUD-FIN-005).
 */
export async function statusCallbackAsync({
  referralId, status, lenderReference = null, signature = null, repaymentInstruction = null, storeId = 1,
}) {
  const referral = await referralRepo().getByIdAsync(Number(referralId));
  if (!referral) return { ok: false, message: 'no such referral' };
  const partner = await partnerAsync(referral.partnerId);
  const adapter = adapterFor('IC-FIN-01', partner?.connectorSystemName);
  const verified = adapter?.verifyCallbackAsync
    ? await adapter.verifyCallbackAsync({ referralId: referral.id, signature })
    : { valid: false };
  if (verified?.valid !== true) {
    await auditAsync({
      event: 'AUD-FIN-005',
      area: 'FIN',
      feature: 'PRD-FIN-001',
      entity: 'FinanceReferral',
      entityId: referral.id,
      actor: partner?.name ?? 'the partner connector',
      outcome: 'rejected',
      after: { signature: 'invalid', status },
      storeId,
      note: 'callback rejected: the signature is not valid',
    });
    return {
      ok: false, rejected: true, message: 'The callback signature is not valid.', audited: true,
    };
  }
  if (!(REFERRAL_ALLOWED[referral.status] ?? []).includes(status)) {
    return {
      ok: false,
      rejected: true,
      from: referral.status,
      to: status,
      stateModel: 'SM-FIN-01',
      message: `SM-FIN-01: ${referral.status} to ${status} is not an allowed transition.`,
    };
  }
  const saved = await referralRepo().updateAsync({
    ...referral, status, lenderReference, decidedOnUtc: now(),
  });
  let instruction = null;
  if (status === REFERRAL_STATE.disbursed && repaymentInstruction) {
    instruction = await instructionRepo().insertAsync({
      referralId: referral.id,
      vendorId: referral.vendorId,
      lenderReference,
      fixedAmount: repaymentInstruction.fixedAmount ?? null,
      sharePerSettlement: repaymentInstruction.sharePerSettlement ?? null,
      outstandingBalance: repaymentInstruction.outstandingBalance ?? null,
      status: INSTRUCTION_STATE.active,
      createdOnUtc: now(),
    });
  }
  if (status === REFERRAL_STATE.closed) {
    for (const row of await instructionRepo().getAllAsync((i) => Number(i.referralId) === referral.id)) {
      await instructionRepo().updateAsync({ ...row, status: INSTRUCTION_STATE.ended, endedOnUtc: now() });
    }
  }
  const customer = await repository('Customer').getByIdAsync(Number(referral.customerId));
  const notified = await sendEventAsync({
    code: 'Fin.Core.ReferralStatusChanged',
    to: customer?.email,
    tokens: { Referral: referral.id, Status: status, Partner: partner?.name ?? '' },
    storeId,
    feature: 'PRD-FIN-001',
  });
  await auditAsync({
    event: 'AUD-FIN-001',
    area: 'FIN',
    feature: 'PRD-FIN-001',
    entity: 'FinanceReferral',
    entityId: referral.id,
    actor: partner?.name ?? 'the partner connector',
    before: { status: referral.status },
    after: { status, lenderReference },
    storeId,
  });
  return {
    ok: true,
    referral: saved,
    repaymentInstruction: instruction,
    notified,
    stateModel: 'SM-FIN-01',
    instructionEnded: status === REFERRAL_STATE.closed,
  };
}

export const referralsAsync = async ({ customer = null, customerId = null } = {}) => {
  if (customerId !== null) {
    return referralRepo().getAllAsync((r) => Number(r.customerId) === Number(customerId));
  }
  if (!await authorizeAsync(REFERRALS_VIEW, customer)) return denied(REFERRALS_VIEW);
  return referralRepo().getAllAsync();
};
export const referralAsync = (id) => referralRepo().getByIdAsync(Number(id));
export const instructionsAsync = (filter = {}) => instructionRepo().getAllAsync(
  (i) => (filter.referralId ? Number(i.referralId) === Number(filter.referralId) : true)
    && (filter.vendorId ? Number(i.vendorId) === Number(filter.vendorId) : true),
);

/**
 * AC-FIN-001-05-01, BR-FIN-003: FIN supplies the repayment through IC-SEL-05 AddSellerCharge,
 * never exceeding the instructed amount, the outstanding balance or the settlement amount.
 */
export async function supplyRepaymentChargeAsync({
  vendorId, settlementReference, settlementAmount = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-FIN-001', storeId)) return featureOff('PRD-FIN-001');
  const instructions = await instructionRepo().getAllAsync(
    (i) => Number(i.vendorId) === Number(vendorId) && i.status === INSTRUCTION_STATE.active,
  );
  const { addSellerChargeAsync } = await import('../../product-sel/services/settlements.js');
  const charges = [];
  for (const instruction of instructions) {
    const caps = [
      instruction.fixedAmount === null ? null : Number(instruction.fixedAmount),
      instruction.outstandingBalance === null ? null : Number(instruction.outstandingBalance),
      settlementAmount === null ? null : Number(settlementAmount),
    ].filter((v) => v !== null);
    const amount = instruction.sharePerSettlement !== null && settlementAmount !== null
      ? Math.min(Number(settlementAmount) * Number(instruction.sharePerSettlement), ...caps)
      : (caps.length ? Math.min(...caps) : null);
    if (amount === null) continue;
    // eslint-disable-next-line no-await-in-loop
    const charge = await addSellerChargeAsync({
      vendorId: Number(vendorId),
      sourceModule: 'PRD-FIN-001',
      sourceType: 'RepaymentDeduction',
      sourceReference: `fin-repayment-${instruction.id}-${settlementReference}`,
      amount: Number(amount.toFixed(2)),
      instructedAmount: instruction.fixedAmount ?? null,
      outstandingBalance: instruction.outstandingBalance ?? null,
      lenderReference: instruction.lenderReference,
      storeId,
    });
    charges.push({
      instructionId: instruction.id,
      amount: Number(amount.toFixed(2)),
      charge: charge.charge ?? null,
      cappedBy: caps.length ? 'the lowest of the instructed amount, the outstanding balance and the settlement amount' : null,
    });
  }
  return {
    ok: true,
    charges,
    suspendedInstructions: (await instructionRepo().getAllAsync(
      (i) => Number(i.vendorId) === Number(vendorId) && i.status === INSTRUCTION_STATE.suspended,
    )).map((i) => i.id),
    contract: 'IC-SEL-05 AddSellerCharge',
    rule: 'BR-FIN-003',
  };
}

/** AC-FIN-001-05-02: the consumer only enqueues; the job reports the deduction to the lender. */
export async function enqueueRepaymentReportAsync({
  vendorId, settlementReference, amount, storeId = 1,
}) {
  const row = await jobRepo().insertAsync({
    kind: 'ReportRepayment',
    vendorId: Number(vendorId),
    settlementReference,
    amount,
    status: 'Queued',
    attempts: 0,
    storeId,
    createdOnUtc: now(),
  });
  return { ok: true, enqueued: true, job: row, consumerOnlyEnqueues: true };
}

export async function runRepaymentReportTaskAsync({ storeId = 1 } = {}) {
  if (!await featureEnabledAsync('PRD-FIN-001', storeId)) {
    return { ok: true, skippedStore: storeId, rule: 'BR-FIN-011' };
  }
  const queued = await jobRepo().getAllAsync((j) => j.kind === 'ReportRepayment' && ['Queued', 'Retrying'].includes(j.status));
  const reported = [];
  for (const job of queued) {
    // every deduction taken on that settlement is reported to its own lender: the charge carries
    // the instruction in its source reference (fin-repayment-{instructionId}-{settlementReference})
    const charges = await repository('SellerCharge').getAllAsync(
      (c) => c.sourceType === 'RepaymentDeduction'
        && Number(c.vendorId) === Number(job.vendorId)
        && String(c.sourceReference ?? '').endsWith(`-${job.settlementReference}`),
    );
    const deductions = charges.length > 0
      ? charges.map((c) => ({
        instructionId: Number(String(c.sourceReference).replace('fin-repayment-', '').split('-')[0]),
        amount: Number(c.amount ?? 0),
      }))
      : [{ instructionId: null, amount: Number(job.amount ?? 0) }];
    let allAcknowledged = true;
    for (const deduction of deductions) {
      const instruction = deduction.instructionId === null
        ? null
        : await instructionRepo().getByIdAsync(deduction.instructionId);
      const referral = instruction ? await referralRepo().getByIdAsync(Number(instruction.referralId)) : null;
      const partner = referral ? await partnerAsync(referral.partnerId) : null;
      const adapter = adapterFor('IC-FIN-01', partner?.connectorSystemName);
      let answer = null;
      try {
        answer = adapter?.reportRepaymentAsync
          ? await adapter.reportRepaymentAsync({
            loanReference: instruction?.lenderReference ?? null,
            settlementReference: job.settlementReference,
            amount: deduction.amount,
          })
          : null;
      } catch (err) { answer = { status: 'unavailable', error: err.message }; }
      const acknowledged = answer?.status === 'acknowledged';
      if (!acknowledged) allAcknowledged = false;
      if (acknowledged && instruction) {
        const left = Math.max(0, Number(instruction.outstandingBalance ?? 0) - deduction.amount);
        await instructionRepo().updateAsync({
          ...instruction,
          outstandingBalance: left,
          status: left === 0 ? INSTRUCTION_STATE.ended : instruction.status,
        });
        const seller = await repository('Customer').getOneAsync(
          (c) => Number(c.vendorId ?? 0) === Number(job.vendorId),
        );
        await sendEventAsync({
          code: 'Fin.Core.RepaymentDeducted',
          to: seller?.email,
          tokens: { Amount: deduction.amount, Settlement: job.settlementReference },
          storeId,
          feature: 'PRD-FIN-001',
        });
      }
      reported.push({
        jobId: job.id,
        instructionId: deduction.instructionId,
        amount: deduction.amount,
        settlementReference: job.settlementReference,
        acknowledged,
      });
    }
    await jobRepo().updateAsync({
      ...job,
      status: allAcknowledged ? 'Acknowledged' : 'Retrying',
      attempts: Number(job.attempts ?? 0) + 1,
      lastError: allAcknowledged ? null : 'the lender did not acknowledge',
    });
  }
  return {
    ok: true, reported, contract: 'IC-FIN-01 ReportRepayment', task: 'FinRepaymentReportTask',
  };
}

/** AC-FIN-001-05-03, SM-FIN-07: a suspended instruction supplies no charge. */
export async function setInstructionStateAsync({
  instructionId, status, reason = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(REPAYMENTS_MANAGE, customer)) return denied(REPAYMENTS_MANAGE);
  if (!reason) return { ok: false, message: 'a change to a repayment instruction records a reason' };
  const instruction = await instructionRepo().getByIdAsync(Number(instructionId));
  if (!instruction) return { ok: false, message: 'no such repayment instruction' };
  const allowed = {
    [INSTRUCTION_STATE.active]: [INSTRUCTION_STATE.suspended, INSTRUCTION_STATE.ended],
    [INSTRUCTION_STATE.suspended]: [INSTRUCTION_STATE.active, INSTRUCTION_STATE.ended],
    [INSTRUCTION_STATE.ended]: [],
  }[instruction.status] ?? [];
  if (!allowed.includes(status)) {
    return {
      ok: false, rejected: true, from: instruction.status, to: status, stateModel: 'SM-FIN-07', message: `SM-FIN-07: ${instruction.status} to ${status} is not an allowed transition.`,
    };
  }
  const saved = await instructionRepo().updateAsync({ ...instruction, status, reason });
  await auditAsync({
    event: 'AUD-FIN-002',
    area: 'FIN',
    feature: 'PRD-FIN-001',
    entity: 'RepaymentInstruction',
    entityId: instruction.id,
    actor: customer?.email ?? null,
    before: { status: instruction.status },
    after: { status },
    reason,
    storeId,
  });
  return { ok: true, instruction: saved, stateModel: 'SM-FIN-07' };
}

/* -------------------------------------------------------- FIN-002 invoice discounting ----- */

/**
 * AC-FIN-002-01-01, BR-FIN-004: only an Open, undisputed, unassigned on-account receivable
 * payable to the seller is eligible.
 */
export async function eligibleInvoicesAsync({ customer = null, vendorId = null, storeId = 1 }) {
  if (!await featureEnabledAsync('PRD-FIN-002', storeId)) return featureOff('PRD-FIN-002');
  const seller = vendorId ?? customer?.vendorId ?? null;
  if (!seller) return { ok: false, message: 'only a seller sees its own invoices' };
  const receivables = await repository('Receivable').getAllAsync(
    (r) => Number(r.vendorId ?? 0) === Number(seller),
  );
  const financings = await financingRepo().getAllAsync();
  const eligible = [];
  const excluded = [];
  for (const receivable of receivables) {
    const financing = financings.find(
      (f) => Number(f.receivableId) === Number(receivable.id)
        && [FINANCING_STATE.offered, FINANCING_STATE.financed].includes(f.status),
    );
    const why = [];
    if (receivable.status !== 'Open') why.push(`the receivable is ${receivable.status}`);
    if (receivable.disputed === true) why.push('the invoice is disputed');
    if (receivable.payee && receivable.payee !== 'seller') why.push('the receivable is already assigned');
    if (financing) why.push(`it is already ${financing.status}`);
    if (why.length === 0) {
      eligible.push({
        receivableId: receivable.id,
        invoiceNumber: receivable.invoiceNumber ?? receivable.reference ?? null,
        amount: Number(receivable.amount ?? receivable.openAmount ?? 0),
        dueDate: receivable.dueDate ?? receivable.dueOnUtc ?? null,
        buyerName: receivable.customerName ?? receivable.buyerName ?? null,
      });
    } else excluded.push({ receivableId: receivable.id, reasons: why });
  }
  return {
    ok: true, eligible, excluded, rule: 'BR-FIN-004',
  };
}

/** AC-FIN-002-01-02, SM-FIN-02: the offer, through IC-PAY-08 LockForOffer. */
export async function offerInvoiceAsync({
  customer, receivableId, partnerId, agreed = false, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-FIN-002', storeId)) return featureOff('PRD-FIN-002');
  if (!customer?.vendorId) return { ok: false, message: 'only a seller offers its own invoice' };
  if (agreed !== true) return consentRequired();
  const partner = await partnerAsync(partnerId);
  if (!partner || partner.active !== true) return { ok: false, message: 'that partner is not active' };
  const eligibility = await eligibleInvoicesAsync({ customer, storeId });
  const invoice = (eligibility.eligible ?? []).find((e) => Number(e.receivableId) === Number(receivableId));
  if (!invoice) {
    return {
      ok: false,
      refused: true,
      message: 'that invoice is not eligible for discounting',
      excluded: (eligibility.excluded ?? []).find((e) => Number(e.receivableId) === Number(receivableId)) ?? null,
      rule: 'BR-FIN-004',
    };
  }
  const [pay] = providers('IC-PAY-08');
  const locked = pay?.fn
    ? await pay.fn({ operation: 'LockForOffer', receivableId: Number(receivableId), vendorId: customer.vendorId, storeId })
    : { ok: false, message: 'PAY-033 is not installed' };
  if (locked.ok !== true) return { ...locked, offered: false };

  const product = (await partnerProductsAsync({ partnerId: partner.id }))[0] ?? null;
  const { recordConsentAsync } = await import('./partners.js');
  const consent = product
    ? await recordConsentAsync({ customerId: customer.id, partnerProductId: product.id, storeId })
    : { acceptanceId: null };
  const adapter = adapterFor('IC-FIN-01', partner.connectorSystemName);
  const shared = adapter?.shareInvoiceAsync
    ? await adapter.shareInvoiceAsync({
      invoice, consentReference: consent.acceptanceId, sellerReference: customer.vendorId, buyerReference: invoice.buyerName,
    })
    : null;
  const record = await financingRepo().insertAsync({
    receivableId: Number(receivableId),
    vendorId: Number(customer.vendorId),
    partnerId: partner.id,
    status: FINANCING_STATE.offered,
    amount: invoice.amount,
    partnerRequestReference: shared?.reference ?? null,
    acceptanceId: consent.acceptanceId,
    createdOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-FIN-003',
    area: 'FIN',
    feature: 'PRD-FIN-002',
    entity: 'InvoiceFinancing',
    entityId: record.id,
    actor: customer.email,
    after: { status: record.status, receivableId, partnerId: partner.id },
    storeId,
  });
  return {
    ok: true,
    financing: record,
    receivableStatus: locked.receivable?.status ?? 'Offered',
    contract: 'IC-PAY-08 LockForOffer / IC-FIN-01 ShareInvoice',
    stateModel: 'SM-FIN-02',
  };
}

/** AC-FIN-002-02-01, 02-02 and 02-04: the lender's answer, and what PAY-033 does with it. */
export async function financingCallbackAsync({
  financingId, decision, advanceAmount = null, discount = null, remitTo = null,
  lenderReference = null, amount = null, signature = null, storeId = 1,
}) {
  const record = await financingRepo().getByIdAsync(Number(financingId));
  if (!record) return { ok: false, message: 'no such invoice financing record' };
  const partner = await partnerAsync(record.partnerId);
  const adapter = adapterFor('IC-FIN-01', partner?.connectorSystemName);
  const verified = adapter?.verifyCallbackAsync
    ? await adapter.verifyCallbackAsync({ referralId: record.id, signature })
    : { valid: false };
  if (verified?.valid !== true) {
    await auditAsync({
      event: 'AUD-FIN-005',
      area: 'FIN',
      feature: 'PRD-FIN-002',
      entity: 'InvoiceFinancing',
      entityId: record.id,
      actor: partner?.name ?? 'the partner connector',
      outcome: 'rejected',
      after: { signature: 'invalid', decision },
      storeId,
    });
    return { ok: false, rejected: true, message: 'The callback signature is not valid.', audited: true };
  }
  const [pay] = providers('IC-PAY-08');
  if (decision === 'accepted') {
    const assigned = pay?.fn
      ? await pay.fn({
        operation: 'Assign',
        receivableId: record.receivableId,
        lender: partner?.name ?? null,
        remitToDetails: remitTo,
        financingReference: lenderReference,
        actor: 'PRD-FIN-002',
        storeId,
      })
      : { ok: false };
    const saved = await financingRepo().updateAsync({
      ...record,
      status: FINANCING_STATE.financed,
      advanceAmount,
      discount,
      remitTo,
      lenderReference,
      decidedOnUtc: now(),
    });
    await auditAsync({
      event: 'AUD-FIN-003',
      area: 'FIN',
      feature: 'PRD-FIN-002',
      entity: 'InvoiceFinancing',
      entityId: record.id,
      actor: partner?.name ?? null,
      before: { status: record.status },
      after: { status: saved.status, advanceAmount, lenderReference },
      storeId,
    });
    const seller = await repository('Customer').getOneAsync((c) => Number(c.vendorId ?? 0) === Number(record.vendorId));
    await sendEventAsync({
      code: 'Fin.Core.InvoiceFinancingDecided',
      to: seller?.email,
      tokens: { Invoice: record.receivableId, Decision: 'financed', Amount: advanceAmount ?? '' },
      storeId,
      feature: 'PRD-FIN-002',
    });
    return {
      ok: true, financing: saved, receivable: assigned.receivable ?? null, contract: 'IC-PAY-08 Assign', stateModel: 'SM-FIN-02',
    };
  }
  if (decision === 'declined') {
    const released = pay?.fn
      ? await pay.fn({ operation: 'ReleaseLock', receivableId: record.receivableId, storeId })
      : { ok: false };
    const saved = await financingRepo().updateAsync({ ...record, status: FINANCING_STATE.declined, decidedOnUtc: now() });
    const seller = await repository('Customer').getOneAsync((c) => Number(c.vendorId ?? 0) === Number(record.vendorId));
    await sendEventAsync({
      code: 'Fin.Core.InvoiceFinancingDecided',
      to: seller?.email,
      tokens: { Invoice: record.receivableId, Decision: 'declined', Amount: '' },
      storeId,
      feature: 'PRD-FIN-002',
    });
    return {
      ok: true, financing: saved, receivable: released.receivable ?? null, contract: 'IC-PAY-08 ReleaseLock', stateModel: 'SM-FIN-02',
    };
  }
  if (decision === 'buyer paid') {
    const allocated = pay?.fn
      ? await pay.fn({
        operation: 'AllocateExternal',
        receivableId: record.receivableId,
        amount: amount ?? record.amount,
        reference: lenderReference,
        storeId,
      })
      : { ok: false };
    const saved = await financingRepo().updateAsync({
      ...record, status: FINANCING_STATE.settled, lenderReference, settledOnUtc: now(),
    });
    return {
      ok: true, financing: saved, receivable: allocated.receivable ?? null, contract: 'IC-PAY-08 AllocateExternal', stateModel: 'SM-FIN-02',
    };
  }
  return { ok: false, message: `${decision} is not a lender decision` };
}

export const financingsAsync = async ({ customer = null, vendorId = null } = {}) => {
  if (vendorId !== null) return financingRepo().getAllAsync((f) => Number(f.vendorId) === Number(vendorId));
  if (!await authorizeAsync(REFERRALS_VIEW, customer)) return denied(REFERRALS_VIEW);
  return financingRepo().getAllAsync();
};
export const financingAsync = (id) => financingRepo().getByIdAsync(Number(id));
export const jobsAsync = (kind = null) => jobRepo().getAllAsync((j) => (kind ? j.kind === kind : true));
