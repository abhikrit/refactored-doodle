// Product.FIN - Financial and partner services (the Financial services pack).
//
// Spec: docs/prd/modules/PRD-FIN.md. 5 features, 46 acceptance criteria. FIN-001 to FIN-003 are
// external-system features (P-3): the lender, the insurer, the service provider and the programme
// registry are all "not named in source", so each stands behind a mock adapter. FIN-005 is held,
// so it is built as the PRD's Proposed option and labelled.
//
// BR-FIN-001: the platform computes no rate, limit or decision of its own. BR-FIN-005: a failed
// policy or fulfilment asks RET-005 for the refund through IC-RET-04; FIN never calls PAY-016 and
// never changes an order's payment status.

import { Router } from 'express';
import { answerFor } from '../../core/answer.js';
import { definePlugin } from '../../core/plugin-host.js';
import {
  registerPartnerAdapters, registerFinContracts, savePartnerAsync, activatePartnerAsync, savePartnerProductAsync,
  partnersAsync, partnerProductsAsync, consentStepAsync, recordConsentAsync, buildDataSetAsync,
  activeConsentForAsync, featureEnabledAsync, DATA_CATEGORIES, PARTNER_KINDS, CONSENT_POLICY,
} from './services/partners.js';
import {
  financeOffersAsync, offerLinkForProductAsync, applyAsync, withdrawConsentAsync,
  sendToPartnerAsync, statusCallbackAsync, referralsAsync, referralAsync, instructionsAsync,
  supplyRepaymentChargeAsync, enqueueRepaymentReportAsync, runRepaymentReportTaskAsync,
  setInstructionStateAsync, eligibleInvoicesAsync, offerInvoiceAsync, financingCallbackAsync,
  financingsAsync, jobsAsync, REFERRAL_STATE, FINANCING_STATE, INSTRUCTION_STATE,
} from './services/credit.js';
import {
  saveTransitInsuranceAsync, transitInsuranceOptionAsync, premiumForAsync,
  enqueuePolicyIssueAsync, runPolicyIssueTaskAsync, onOrderRefundedAsync, policiesAsync,
  policyAsync, submitClaimAsync, claimStatusAsync, claimAsync, claimsAsync,
  partnerInsuranceModeAsync, POLICY_STATE, CLAIM_STATE,
} from './services/insurance.js';
import {
  saveSchemeAsync, schemesAsync, schemeAsync, subsidyForAsync, registerSubsidyParticipant,
  recordGrantAsync, grantsAsync, reservationsAsync, checkEligibilityAsync,
  runEligibilityExpiryTaskAsync, eligibilitiesAsync, claimReportAsync,
  onSubsidisedOrderRefundedAsync, lockKeyFor,
} from './services/subsidies.js';
import {
  savePartnerServiceAsync, serviceConfigAsync, partnerServicesAsync, serviceVisibilityAsync,
  openServiceAsync, handOffAsync, referralsAsync as serviceReferralsAsync, validateAccountAsync,
  enqueueFulfilmentAsync, runFulfilmentTaskAsync, fulfilmentsAsync, ticketingAvailabilityAsync,
  MODES, FULFILMENT_STATE, HELD_LABEL,
} from './services/partner-services.js';
import { declareFinKeys, registerFinPackValidation, keyCatalogueAsync } from './services/keys.js';
import { registerEventCodes } from './services/notify.js';

export default definePlugin({
  area: 'FIN',
  startupOrder: 3600,
  async install(ctx) {
    const mocks = ctx.mocks ?? {};

    // the partner connectors, behind mocks (P-3), and the four contracts FIN owns
    registerPartnerAdapters(mocks);
    registerFinContracts();
    // the subsidy budget is reserved at placement by the CHK-003 owner (IC-CHK-06)
    registerSubsidyParticipant();
    declareFinKeys();
    registerFinPackValidation();
    registerEventCodes();

    // the consumers. L1 section 6.2 principle 8: a consumer only enqueues, and its exception is
    // swallowed, so a scheduled task does the work and repairs any miss.
    const consumer = (eventName, feature, name, fn) => ctx.events.subscribe(eventName, {
      area: 'FIN', feature, name, fn,
    });
    consumer('OrderPaidEvent', 'PRD-FIN-003', 'an insured order enqueues the policy issue', async (payload) => {
      await enqueuePolicyIssueAsync({ orderId: payload?.orderId ?? payload?.order?.id, storeId: payload?.storeId ?? 1 });
    });
    consumer('OrderPaidEvent', 'PRD-FIN-005', 'a paid integrated service enqueues its fulfilment', async (payload) => {
      const orderId = payload?.orderId ?? payload?.order?.id;
      for (const item of await ctx.repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(orderId))) {
        // eslint-disable-next-line no-await-in-loop
        await enqueueFulfilmentAsync({ orderId, orderItemId: item.id, storeId: payload?.storeId ?? 1 });
      }
    });
    consumer('Seller.SettlementPaid', 'PRD-FIN-001', 'a paid settlement enqueues the repayment report', async (payload) => {
      await enqueueRepaymentReportAsync({
        vendorId: payload?.vendorId,
        settlementReference: payload?.settlementReference ?? payload?.reference ?? null,
        amount: payload?.deduction ?? payload?.amount ?? null,
        storeId: payload?.storeId ?? 1,
      });
    });
    consumer('OrderRefundedEvent', 'PRD-FIN-003', 'a refund before dispatch cancels the policy', async (payload) => {
      await onOrderRefundedAsync({
        orderId: payload?.orderId,
        full: payload?.full !== false,
        dispatched: payload?.dispatched === true,
        storeId: payload?.storeId ?? 1,
      });
    });
    consumer('OrderRefundedEvent', 'PRD-FIN-004', 'a refund returns the subsidy to the budget', async (payload) => {
      await onSubsidisedOrderRefundedAsync({
        orderId: payload?.orderId,
        share: payload?.share ?? 1,
        cancelled: payload?.cancelled === true,
        storeId: payload?.storeId ?? 1,
      });
    });

    const r = Router();
    const send = (fn) => async (req, res, next) => {
      // answerFor: a refusal buried inside an answer becomes the answer, never a stand-in for a list
      try { res.json(answerFor(await fn(req))); } catch (err) { next(err); }
    };

    /* ----------------------------------------------- the partners and the consent -------- */
    r.get('/partners', send((req) => partnersAsync({ customer: req.actor, kind: req.query.kind ?? null })));
    r.post('/partners', send((req) => savePartnerAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/partners/activate', send((req) => activatePartnerAsync({
      partnerId: req.body?.partnerId, active: req.body?.active !== false, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/partners/products', send((req) => partnerProductsAsync({
      partnerId: req.query.partnerId ?? null, audience: req.query.audience ?? null,
    })));
    r.post('/partners/products', send((req) => savePartnerProductAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/partners/data-categories', send(() => ({ dataCategories: DATA_CATEGORIES, partnerKinds: PARTNER_KINDS })));
    r.get('/consent/step', send((req) => consentStepAsync({
      partnerProductId: Number(req.query.partnerProductId), storeId: req.storeId,
    })));
    r.get('/consent/active', send((req) => activeConsentForAsync({
      customerId: req.actor?.id, partnerId: Number(req.query.partnerId), purpose: req.query.purpose ?? null,
    })));
    r.post('/consent/withdraw', send((req) => withdrawConsentAsync({
      customer: req.actor, partnerId: req.body?.partnerId, storeId: req.storeId,
    })));
    r.get('/consent/data-set', send((req) => buildDataSetAsync({
      customerId: req.actor?.id, partnerProductId: Number(req.query.partnerProductId),
    })));
    r.get('/consent/policy', send(() => ({ policySystemName: CONSENT_POLICY, contract: 'IC-IAM-05' })));
    r.get('/keys', send(() => keyCatalogueAsync()));

    /* ------------------------------------------------------- FIN-001 the credit offers --- */
    r.get('/offers', send((req) => financeOffersAsync({
      customer: req.actor, audience: req.query.audience ?? 'sellers', categoryId: req.query.categoryId ?? null, storeId: req.storeId,
    })));
    r.get('/offers/for-product', send((req) => offerLinkForProductAsync({
      productId: Number(req.query.productId), storeId: req.storeId,
    })));
    r.post('/apply', send((req) => applyAsync({
      customer: req.actor, partnerProductId: req.body?.partnerProductId, agreed: req.body?.agreed === true, storeId: req.storeId,
    })));
    r.post('/send', send((req) => sendToPartnerAsync({
      customerId: req.actor?.id, partnerId: req.body?.partnerId, payload: req.body?.payload ?? {}, operation: req.body?.operation ?? 'SubmitApplication',
    })));
    r.post('/referrals/callback', send((req) => statusCallbackAsync({ ...req.body, storeId: req.storeId })));
    r.get('/referrals', send((req) => referralsAsync({ customer: req.actor })));
    r.get('/referrals/mine', send((req) => referralsAsync({ customerId: req.actor?.id })));
    r.get('/referrals/:id', send((req) => referralAsync(Number(req.params.id))));
    r.get('/repayments', send((req) => instructionsAsync({
      referralId: req.query.referralId ?? null, vendorId: req.query.vendorId ?? null,
    })));
    r.post('/repayments/state', send((req) => setInstructionStateAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/repayments/supply-charge', send((req) => supplyRepaymentChargeAsync({ ...req.body, storeId: req.storeId })));
    r.post('/repayments/report/run', send((req) => runRepaymentReportTaskAsync({ storeId: req.storeId })));
    r.get('/jobs', send((req) => jobsAsync(req.query.kind ?? null)));

    /* --------------------------------------------------- FIN-002 invoice discounting ----- */
    r.get('/invoices/eligible', send((req) => eligibleInvoicesAsync({ customer: req.actor, storeId: req.storeId })));
    r.post('/invoices/offer', send((req) => offerInvoiceAsync({
      customer: req.actor, receivableId: req.body?.receivableId, partnerId: req.body?.partnerId, agreed: req.body?.agreed === true, storeId: req.storeId,
    })));
    r.post('/invoices/callback', send((req) => financingCallbackAsync({ ...req.body, storeId: req.storeId })));
    r.get('/invoices/financings', send((req) => financingsAsync({ customer: req.actor })));
    r.get('/invoices/financings/mine', send((req) => financingsAsync({ vendorId: req.actor?.vendorId ?? 0 })));

    /* -------------------------------------------------------------- FIN-003 insurance ---- */
    r.post('/insurance/transit', send((req) => saveTransitInsuranceAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/insurance/transit', send((req) => transitInsuranceOptionAsync({ storeId: req.storeId })));
    r.get('/insurance/premium', send((req) => premiumForAsync({
      attributeId: Number(req.query.attributeId), optionName: req.query.optionName, storeId: req.storeId,
    })));
    r.post('/insurance/enqueue-issue', send((req) => enqueuePolicyIssueAsync({ orderId: req.body?.orderId, storeId: req.storeId })));
    r.post('/insurance/issue/run', send((req) => runPolicyIssueTaskAsync({
      storeId: req.storeId, maxAttempts: req.body?.maxAttempts ?? null,
    })));
    r.post('/insurance/order-refunded', send((req) => onOrderRefundedAsync({ ...req.body, storeId: req.storeId })));
    r.get('/insurance/policies', send((req) => policiesAsync({ customer: req.actor })));
    r.get('/insurance/policies/mine', send((req) => policiesAsync({ customerId: req.actor?.id })));
    r.get('/insurance/policies/:id', send((req) => policyAsync(Number(req.params.id))));
    r.post('/insurance/claims', send((req) => submitClaimAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.post('/insurance/claims/status', send((req) => claimStatusAsync({ ...req.body, storeId: req.storeId })));
    r.get('/insurance/claims', send((req) => claimsAsync({ customer: req.actor })));
    r.get('/insurance/claims/mine', send((req) => claimsAsync({ customerId: req.actor?.id })));
    r.get('/insurance/claims/:id', send((req) => claimAsync({ claimId: Number(req.params.id), customer: req.actor })));
    r.get('/insurance/partner-mode', send((req) => partnerInsuranceModeAsync({
      productId: Number(req.query.productId), storeId: req.storeId,
    })));

    /* --------------------------------------------------------------- FIN-004 subsidies --- */
    r.get('/subsidies/schemes', send((req) => schemesAsync({ customer: req.actor })));
    r.post('/subsidies/schemes', send((req) => saveSchemeAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/subsidies/schemes/:id', send((req) => schemeAsync(Number(req.params.id))));
    r.get('/subsidies/for-product', send((req) => subsidyForAsync({
      customer: req.actor, productId: Number(req.query.productId), price: req.query.price ? Number(req.query.price) : null, storeId: req.storeId,
    })));
    r.post('/subsidies/grants', send((req) => recordGrantAsync({ ...req.body, storeId: req.storeId })));
    r.get('/subsidies/grants', send((req) => grantsAsync({
      schemeId: req.query.schemeId ?? null, orderId: req.query.orderId ?? null,
    })));
    r.get('/subsidies/reservations', send(() => reservationsAsync()));
    r.post('/subsidies/eligibility', send((req) => checkEligibilityAsync({
      customer: req.actor, schemeId: req.body?.schemeId, identifiers: req.body?.identifiers ?? {}, storeId: req.storeId,
    })));
    r.get('/subsidies/eligibility', send((req) => eligibilitiesAsync({ customerId: req.query.customerId ?? null })));
    r.post('/subsidies/eligibility/expire', send((req) => runEligibilityExpiryTaskAsync({
      storeId: req.storeId, nowUtc: req.body?.nowUtc ?? null,
    })));
    r.get('/subsidies/claim-report', send((req) => claimReportAsync({
      schemeId: req.query.schemeId ?? null,
      fromUtc: req.query.fromUtc ?? null,
      toUtc: req.query.toUtc ?? null,
      customer: req.actor,
      storeId: req.storeId,
    })));
    r.post('/subsidies/order-refunded', send((req) => onSubsidisedOrderRefundedAsync({ ...req.body, storeId: req.storeId })));
    r.get('/subsidies/lock', send((req) => ({ lockKey: lockKeyFor(req.query.schemeId ?? '{SchemeId}') })));

    /* ------------------------------------------------------ FIN-005 partner services ----- */
    r.get('/services', send((req) => partnerServicesAsync({
      storeId: req.storeId, categoryId: req.query.categoryId ?? null,
    })));
    r.post('/services', send((req) => savePartnerServiceAsync({ ...req.body, customer: req.actor, storeId: req.storeId })));
    r.get('/services/modes', send(() => ({ modes: MODES, states: FULFILMENT_STATE, label: HELD_LABEL })));
    r.get('/services/:id', send((req) => openServiceAsync({
      productId: Number(req.params.id), customer: req.actor, storeId: req.storeId,
    })));
    r.get('/services/:id/config', send((req) => serviceConfigAsync(Number(req.params.id))));
    r.get('/services/:id/visibility', send((req) => serviceVisibilityAsync({
      productId: Number(req.params.id), storeId: req.storeId,
    })));
    r.get('/services/:id/ticketing', send((req) => ticketingAvailabilityAsync({
      productId: Number(req.params.id), storeId: req.storeId,
    })));
    r.post('/services/hand-off', send((req) => handOffAsync({
      productId: req.body?.productId, customer: req.actor, storeId: req.storeId,
    })));
    r.get('/services/referrals/all', send(() => serviceReferralsAsync()));
    r.post('/services/validate-account', send((req) => validateAccountAsync({
      ...req.body, customer: req.actor, storeId: req.storeId,
    })));
    r.post('/services/enqueue-fulfilment', send((req) => enqueueFulfilmentAsync({ ...req.body, storeId: req.storeId })));
    r.post('/services/fulfilment/run', send((req) => runFulfilmentTaskAsync({
      storeId: req.storeId, maxAttempts: req.body?.maxAttempts ?? null,
    })));
    r.get('/services/fulfilments/all', send((req) => fulfilmentsAsync({ customer: req.actor })));
    r.get('/states', send(() => ({
      referral: REFERRAL_STATE,
      financing: FINANCING_STATE,
      instruction: INSTRUCTION_STATE,
      policy: POLICY_STATE,
      claim: CLAIM_STATE,
      fulfilment: FULFILMENT_STATE,
    })));

    ctx.addRouter('/api/finance', r);

    const finFeatures = ['PRD-FIN-001', 'PRD-FIN-002', 'PRD-FIN-003', 'PRD-FIN-004', 'PRD-FIN-005'];
    ctx.declare({
      built: true,
      owns: finFeatures,
      builtFeatures: finFeatures,
      heldBy: ['FG-06'],
      label: HELD_LABEL,
      note: 'the credit marketplace with its consent gate and repayment deductions, invoice discounting on the PAY-033 receivable, transit insurance and claims, subsidy schemes with a reserved budget, and the partner-services catalogue in its three modes - every partner is a mock, because the source names none',
    });
  },
});
