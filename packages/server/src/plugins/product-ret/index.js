// Product.RET - Returns, refunds and disputes
// Spec: docs/prd/modules/PRD-RET.md (wave 4 Fulfil)
// 11 features, 90 acceptance criteria. PRD-RET-003 is held by T-MISS (Malawi Post Table 10) and
// PRD-RET-007, 008 and 011 by WF-ENG (the workflow engine), so those build the chapter's Proposed
// option and carry the label.
//
// BR-RET-001: the native ReturnRequestStatus changes only through the RET services.
// BR-RET-012: eligibility is guarded on the native submit action and on the insert itself.
// BR-RET-092: files go through the ADM-008 upload policy, and the ownership rule sits on the one
// SEC-002 download filter.

import { Router } from 'express';
import { answerFor, statusFor } from '../../core/answer.js';
import { definePlugin } from '../../core/plugin-host.js';
import { declareSettingKeys } from '../../core/pack-loader.js';
import { currentCustomerAsync } from '../product-iam/services/identity.js';
import { registerEventCode } from '../product-trk/services/event-codes.js';
import {
  saveRuleAsync, deleteRuleAsync, rulesAsync, returnFormAsync, checkLinesAsync,
  registerSubmitGuards, returnSettingsAsync, RETURN_STATE, NATIVE_STATUS_FOR,
} from './services/eligibility.js';
import {
  saveFeeRuleAsync, feeRulesAsync, estimatedFeesAsync, feesForAsync, refundBreakdownAsync,
  FEE_KINDS,
} from './services/fees.js';
import {
  registerUploadContextsAsync, registerDownloadRule, submitReturnAsync, myReturnsAsync,
  returnsAsync, evidenceForAsync, sellerReturnsAsync, sellerReturnAsync, decideReturnAsync,
  runSellerResponseTaskAsync, recordInspectionAsync, inspectionsAsync, applyRefundReportAsync,
  recordRepairAsync, CONDITION_GRADES,
} from './services/returns.js';
import {
  saveShippingModelAsync, shippingModelsAsync, saveDestinationRuleAsync, destinationRulesAsync,
  createReturnShipmentAsync, bookPickupAsync, dropOffPointsAsync, chooseDropOffAsync,
  returnLabelAsync, applyTrackingEventAsync, recordDropOffHandInAsync, returnShipmentsAsync,
  returnShipmentAsync, SHIPMENT_STATE, PAYERS,
} from './services/logistics.js';
import {
  raiseTriggerAsync, registerTriggerContract, enqueueCancellationAsync,
  enqueueServiceFailureAsync, runRefundTriggerTaskAsync, triggersAsync, SOURCE_REGISTER,
} from './services/refunds.js';
import {
  saveIssueTypeAsync, issueTypesAsync, openCaseAsync, hasOpenCaseAsync, registerCaseContract,
  caseViewAsync, takeCaseAsync, recordDecisionAsync, decideRemedyAsync, runAcceptanceWaitTaskAsync,
  closeNoResponseAsync, withdrawCaseAsync, casesAsync, caseLogAsync, enqueueDeliveryOutcomeAsync,
  runCaseJobTaskAsync, flagWithdrawnListingAsync, saveSlaPolicyAsync, slaPoliciesAsync,
  pauseForCustomerAsync, saveEscalationLevelAsync, escalationMatrixAsync, escalateCaseAsync,
  runSlaTaskAsync, saveTriageRuleAsync, triageRulesAsync, escalateExternallyAsync,
  recordExternalOutcomeAsync, postMessageAsync, caseMessagesAsync, moderateMessageAsync,
  joinAsMediatorAsync, reportAsync, runReportTaskAsync, registerRetentionRecordTypes,
  CASE_STATE, CASE_TYPES, REMEDIES, CLOSED_STATES,
} from './services/cases.js';

export default definePlugin({
  area: 'RET',
  startupOrder: 3300,
  async install(ctx) {
    // BR-RET-001 and BR-RET-012: RET owns the return-request service of the product
    ctx.providers.claimOverride('IReturnRequestService', {
      owner: 'Product.RET',
      feature: 'PRD-RET-002',
      startupOrder: 3300,
      note: 'Refuses an ineligible insert (BR-RET-012) and is the only path that changes the native return status (BR-RET-001).',
    });
    registerSubmitGuards();
    await registerUploadContextsAsync();
    registerDownloadRule();
    registerTriggerContract();
    registerCaseContract();
    registerRetentionRecordTypes();

    // the event codes RET sends through PRD-TRK-005 (IC-TRK-04)
    for (const code of [
      'Returns.Core.SellerReturnRequested', 'Returns.Core.ReturnShipmentBooked',
      'Returns.Core.CaseUpdated', 'Returns.Core.CaseMessage', 'Returns.Core.SlaBreached',
      'Returns.Core.RefundAttention',
    ]) {
      registerEventCode({
        code,
        owner: 'Product.RET',
        feature: 'PRD-RET-001',
        category: 'Returns',
        defaultChannels: ['email'],
        content: { email: `${code}: %ReturnRequest.CustomNumber%%Case.Number%.` },
      });
    }

    declareSettingKeys({
      owner: 'Product.RET',
      prefixes: ['ret.'],
      keys: [
        'returnrequestsettings.returnrequestsenabled',
        'returnrequestsettings.returnrequestsforcompletedordersonly',
        'returnrequestsettings.returnreasonsenabled',
        'returnrequestsettings.returnactionsenabled',
        'returnrequestsettings.guestreturnrequestsallowed',
        'returnrequestsettings.useeuwithdrawallocales',
        'returnrequestsettings.downloadableproductsreturnrequestsallowed',
        'returnrequestsettings.numberofdaysreturnrequestavailable',
        'returnrequestsettings.returnrequestnumbermask',
        'returnrequestsettings.returnrequestsallowfiles',
        'returnrequestsettings.returnrequestsfilemaximumsize',
      ],
      secretKeys: [],
    });

    // AC-RET-005-02-01: a cancelled order with money on it enqueues a refund trigger
    ctx.events.subscribe('OrderStatusChangedEvent:Cancelled', {
      area: 'RET',
      feature: 'PRD-RET-005',
      name: 'enqueue the refund trigger of a cancelled order',
      fn: async (payload) => {
        await enqueueCancellationAsync({
          orderId: payload?.orderId ?? payload?.order?.id,
          paymentStatus: payload?.paymentStatus ?? null,
          storeId: payload?.storeId ?? 1,
        });
      },
    });
    // AC-RET-005-02-03: a failed service enqueues one too
    ctx.events.subscribe('Service.Failed', {
      area: 'RET',
      feature: 'PRD-RET-005',
      name: 'enqueue the refund trigger of a failed service',
      fn: async (payload) => {
        await enqueueServiceFailureAsync({
          orderId: payload?.orderId,
          orderItemId: payload?.orderItemId ?? null,
          reason: payload?.reason ?? null,
          storeId: payload?.storeId ?? 1,
        });
      },
    });
    // AC-RET-005-01-02 and 01-03: what PAY reports about a refund
    for (const event of ['Refund.Completed', 'Refund.Failed', 'Refund.AwaitingApproval']) {
      ctx.events.subscribe(event, {
        area: 'RET',
        feature: 'PRD-RET-005',
        name: `follow ${event} on the return it came from`,
        fn: async (payload) => {
          await applyRefundReportAsync({
            sourceType: payload?.sourceType,
            sourceId: payload?.sourceId,
            state: event.split('.')[1],
            storeId: payload?.storeId ?? 1,
          });
        },
      });
    }
    // AC-RET-007-01-02 and 03-01: what LOG reports about a delivery
    ctx.events.subscribe('DeliveryOutcomeRecorded', {
      area: 'RET',
      feature: 'PRD-RET-007',
      name: 'enqueue a case for a lost, damaged or returned delivery',
      fn: async (payload) => {
        await enqueueDeliveryOutcomeAsync({
          orderId: payload?.orderId,
          shipmentId: payload?.shipmentId ?? null,
          outcome: payload?.outcome,
          storeId: payload?.storeId ?? 1,
        });
      },
    });
    // AC-RET-007-02-04: a withdrawn listing flags the open cases
    ctx.events.subscribe('Listing.Withdrawn', {
      area: 'RET',
      feature: 'PRD-RET-007',
      name: 'flag the open cases of orders holding a withdrawn listing',
      fn: async (payload) => {
        await repositoryJob(payload);
      },
    });

    async function repositoryJob(payload) {
      await ctx.repository('CaseJob').insertAsync({
        productId: payload?.productId ?? null,
        reference: payload?.reference ?? null,
        source: 'PRD-CAT-024',
        kind: 'withdrawn-listing',
        status: 'Queued',
        createdOnUtc: new Date().toISOString(),
      });
    }

    const send = (fn) => async (req, res, next) => {
      try {
        const out = answerFor(await fn(req));
        res.status(statusFor(out)).json(out);
      } catch (err) { next(err); }
    };
    const who = (req) => currentCustomerAsync(req.sessionId);
    const r = Router();

    /* ---- PRD-RET-001 and PRD-RET-002: the form, the rules and the submission ----------- */
    r.get('/settings', send(async (req) => returnSettingsAsync({ storeId: req.storeId ?? 1 })));
    r.get('/rules', send(async (req) => ({
      rules: await rulesAsync({ storeId: req.storeId ?? 1 }),
    })));
    r.post('/rules', send(async (req) => saveRuleAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/rules/delete', send(async (req) => deleteRuleAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/form/:orderNumber', send(async (req) => returnFormAsync({
      orderNumber: req.params.orderNumber, customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/submit', send(async (req) => submitReturnAsync({
      ...(req.body ?? {}),
      evidence: ((req.body ?? {}).evidence ?? []).map((f) => ({
        fileName: f.fileName,
        contentType: f.contentType ?? null,
        bytes: Buffer.from(String(f.content ?? ''), 'utf8'),
      })),
      customer: await who(req),
      storeId: req.storeId ?? 1,
    })));
    r.post('/check-lines', send(async (req) => checkLinesAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1,
    })));
    r.get('/my-returns', send(async (req) => myReturnsAsync({
      customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/returns', send(async (req) => ({
      returns: await returnsAsync({
        storeId: req.storeId ?? 1, status: req.query.status ?? null,
      }),
      states: RETURN_STATE,
      nativeStatusFor: NATIVE_STATUS_FOR,
    })));
    r.get('/returns/:id/evidence', send(async (req) => ({
      evidence: await evidenceForAsync(req.params.id),
    })));

    /* ---- PRD-RET-003: the logistics ---------------------------------------------------- */
    r.get('/shipping-models', send(async (req) => ({
      models: await shippingModelsAsync({ storeId: req.storeId ?? 1 }),
      payers: PAYERS,
    })));
    r.post('/shipping-models', send(async (req) => saveShippingModelAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/destination-rules', send(async (req) => ({
      rules: await destinationRulesAsync({ storeId: req.storeId ?? 1 }),
    })));
    r.post('/destination-rules', send(async (req) => saveDestinationRuleAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/shipments', send(async (req) => ({
      shipments: await returnShipmentsAsync({ storeId: req.storeId ?? 1 }),
      states: SHIPMENT_STATE,
    })));
    r.get('/shipment/:returnRequestId', send(async (req) => ({
      shipment: await returnShipmentAsync(req.params.returnRequestId),
    })));
    r.post('/pickup', send(async (req) => bookPickupAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/drop-off/:returnRequestId', send(async (req) => dropOffPointsAsync({
      returnRequestId: req.params.returnRequestId, storeId: req.storeId ?? 1,
    })));
    r.post('/drop-off', send(async (req) => chooseDropOffAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/label/:returnRequestId', send(async (req) => returnLabelAsync({
      returnRequestId: req.params.returnRequestId, storeId: req.storeId ?? 1,
    })));
    r.post('/tracking-event', send(async (req) => applyTrackingEventAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1,
    })));
    r.post('/hand-in', send(async (req) => recordDropOffHandInAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1,
    })));

    /* ---- PRD-RET-004 and PRD-RET-010: the inspection and the seller review ------------- */
    r.post('/inspections', send(async (req) => recordInspectionAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/inspections', send(async (req) => ({
      inspections: await inspectionsAsync({ storeId: req.storeId ?? 1 }),
      grades: CONDITION_GRADES,
    })));
    r.post('/repair', send(async (req) => recordRepairAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/seller/returns', send(async (req) => sellerReturnsAsync({
      customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/seller/returns/:id', send(async (req) => sellerReturnAsync({
      returnRequestId: req.params.id, customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/decide', send(async (req) => decideReturnAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/seller-response-task', send(async (req) => runSellerResponseTaskAsync({
      storeId: req.storeId ?? 1,
    })));

    /* ---- PRD-RET-005 and PRD-RET-006: the refunds and the fees ------------------------- */
    r.get('/refund-sources', send(async () => ({ register: SOURCE_REGISTER, rule: 'BR-RET-042' })));
    r.post('/refund-trigger', send(async (req) => raiseTriggerAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1,
    })));
    r.get('/refund-triggers', send(async (req) => ({
      triggers: await triggersAsync({
        storeId: req.storeId ?? 1, sourceType: req.query.sourceType ?? null,
      }),
    })));
    r.post('/refund-trigger-task', send(async (req) => runRefundTriggerTaskAsync({
      storeId: req.storeId ?? 1,
    })));
    r.get('/fee-rules', send(async (req) => ({
      rules: await feeRulesAsync({ storeId: req.storeId ?? 1 }),
      kinds: FEE_KINDS,
    })));
    r.post('/fee-rules', send(async (req) => saveFeeRuleAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/fees/:returnRequestId', send(async (req) => ({
      fees: await feesForAsync(req.params.returnRequestId),
    })));

    /* ---- PRD-RET-007, 008, 011: the cases ---------------------------------------------- */
    r.get('/issue-types', send(async (req) => ({
      issueTypes: await issueTypesAsync({ storeId: req.storeId ?? 1 }),
    })));
    r.post('/issue-types', send(async (req) => saveIssueTypeAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/cases', send(async (req) => ({
      cases: await casesAsync({
        storeId: req.storeId ?? 1, status: req.query.status ?? null, type: req.query.type ?? null,
      }),
      states: CASE_STATE,
      types: CASE_TYPES,
      closedStates: CLOSED_STATES,
    })));
    r.post('/cases', send(async (req) => openCaseAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/cases/:id', send(async (req) => caseViewAsync({
      caseId: req.params.id, customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/cases/:id/log', send(async (req) => ({ log: await caseLogAsync(req.params.id) })));
    r.post('/cases/take', send(async (req) => takeCaseAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/cases/decision', send(async (req) => recordDecisionAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/cases/remedy', send(async (req) => decideRemedyAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/cases/close-no-response', send(async (req) => closeNoResponseAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/cases/withdraw', send(async (req) => withdrawCaseAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/cases/escalate', send(async (req) => escalateCaseAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/cases/escalate-externally', send(async (req) => escalateExternallyAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/cases/external-outcome', send(async (req) => recordExternalOutcomeAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/cases/pause', send(async (req) => pauseForCustomerAsync({
      ...(req.body ?? {}), storeId: req.storeId ?? 1,
    })));
    r.get('/cases/:id/messages', send(async (req) => caseMessagesAsync({
      caseId: req.params.id, customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/cases/messages', send(async (req) => postMessageAsync({
      ...(req.body ?? {}),
      attachments: ((req.body ?? {}).attachments ?? []).map((f) => ({
        fileName: f.fileName,
        bytes: Buffer.from(String(f.content ?? ''), 'utf8'),
      })),
      customer: await who(req),
      storeId: req.storeId ?? 1,
    })));
    r.post('/cases/messages/moderate', send(async (req) => moderateMessageAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/cases/mediate', send(async (req) => joinAsMediatorAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/sla-policies', send(async (req) => ({
      policies: await slaPoliciesAsync({ storeId: req.storeId ?? 1 }),
      slaOwner: 'PRD-CRM-014',
    })));
    r.post('/sla-policies', send(async (req) => saveSlaPolicyAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.post('/sla-task', send(async (req) => runSlaTaskAsync({ storeId: req.storeId ?? 1 })));
    r.post('/acceptance-task', send(async (req) => runAcceptanceWaitTaskAsync({
      storeId: req.storeId ?? 1,
    })));
    r.post('/case-job-task', send(async (req) => runCaseJobTaskAsync({ storeId: req.storeId ?? 1 })));
    r.get('/escalation-matrix', send(async (req) => ({
      levels: await escalationMatrixAsync({ storeId: req.storeId ?? 1 }),
    })));
    r.post('/escalation-matrix', send(async (req) => saveEscalationLevelAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/triage-rules', send(async (req) => ({
      rules: await triageRulesAsync({ storeId: req.storeId ?? 1 }),
    })));
    r.post('/triage-rules', send(async (req) => saveTriageRuleAsync({
      ...(req.body ?? {}), customer: await who(req), storeId: req.storeId ?? 1,
    })));
    r.get('/has-open-case/:orderId', send(async (req) => hasOpenCaseAsync({
      orderId: req.params.orderId, storeId: req.storeId ?? 1,
    })));

    /* ---- PRD-RET-009: the report ------------------------------------------------------- */
    r.get('/report', send(async (req) => reportAsync({
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      customer: await who(req),
      storeId: req.storeId ?? 1,
    })));
    r.post('/report-task', send(async (req) => runReportTaskAsync({ storeId: req.storeId ?? 1 })));

    ctx.addRouter('/api/returns', r);
    ctx.declare({
      built: true,
      owns: [
        'PRD-RET-001', 'PRD-RET-002', 'PRD-RET-003', 'PRD-RET-004', 'PRD-RET-005',
        'PRD-RET-006', 'PRD-RET-007', 'PRD-RET-008', 'PRD-RET-009', 'PRD-RET-010',
        'PRD-RET-011',
      ],
      note: 'the return form with its eligibility rules and the two guards, the return logistics, the inspection, the one refund-trigger owner of the product, the return fees, the dispute cases with their service levels, escalation and mediation, the retention record types and the returns report',
    });
  },
});
