// Product.SEL - Sellers and marketplace onboarding
// Spec: docs/prd/modules/PRD-SEL.md
//
// Batch A is the front door: SEL-013 the block, watch and allow lists (Platform core, so they work
// with the Marketplace pack switched off), SEL-001 the application and profile, SEL-006 the seller
// terms through IAM-016, and SEL-002 the KYC documents with their review and expiry.
//
// The decisions this module carries: C-SELLER (for Malawi Post, gap MG-02 says the seller model is
// not stated while FR-026 to FR-050 describe it in detail - both stand until the client confirms)
// and KG-01 (KTDA's marketplace is off). Every screen says so.

import { Router } from 'express';
import { answerFor } from '../../core/answer.js';
import { definePlugin } from '../../core/plugin-host.js';
import { declareSettingKeys } from '../../core/pack-loader.js';
import { authorizeAsync } from '../../core/permissions.js';
import { registerActionFilter } from '../../core/providers.js';
import { repository } from '../../core/repository.js';
import { currentCustomerAsync } from '../product-iam/services/identity.js';
import { registerApprovalCallbacks, submitAsync } from '../product-adm/services/approvals.js';
import { sellersAsync, sellerDashboardAsync } from './services/sellers.js';
import {
  addEntryAsync, changeEntryAsync, revokeEntryAsync, expireEntriesTaskAsync, matchAsync,
  gateAsync, storefrontGateAsync, appealAsync, decideAppealAsync, listsViewAsync, watchFlagsAsync,
  SCOPE, LIST_TYPE, SUBJECT_TYPE,
} from './services/lists.js';
import {
  marketplaceStateAsync, applyAsync, applicationsAsync, applicationStatusAsync,
  applicationForVendorAsync, recordApplicationForVendorAsync, activationGateAsync,
  setApplicationStatusAsync, termsStateAsync, recordTermsAcceptanceAsync, reacceptanceGateAsync,
  saveVendorAttributeAsync, vendorAttributesAsync, applicationHistoryAsync,
  SELLER_DECISION, APPLICATION_STATE, TERMS_POLICY,
} from './services/applications.js';
import {
  registerDocumentContextAsync, registerDownloadRuleProvider, saveDocumentTypeAsync,
  documentTypesAsync, requirementsAsync, uploadAsync, attachExistingAsync, reviewAsync,
  runExpiryTaskAsync, reviewQueueAsync, requestPauseAsync, UPLOAD_CONTEXT, PAUSE_REASON,
} from './services/documents.js';
import {
  registerSelEventCodes, selEventCodesRegistered, enqueueComplaintNoticeAsync,
  runComplaintNoticeTaskAsync, complaintQueueState, orderNoticeStateAsync,
} from './services/notifications.js';
import {
  saveTierAsync, tiersAsync, saveSellerTypeAsync, sellerTypesAsync, assignTypeAndTierAsync,
  submitToQueueAsync, takeForReviewAsync, approvalBlockersAsync, approveApplicationAsync,
  rejectApplicationAsync, suspendAsync, reinstateAsync, registerEligibilityProvider,
  checkEligibilityAsync, openRequestAsync, assignRequestAsync, decideRequestAsync, requestsAsync,
  verificationPageAsync, verificationViewAsync, REQUEST_TYPE, WORKFLOW_HOLD,
} from './services/verification.js';
import {
  runCheckAsync, runTierChecksAsync, runMobileMoneyCheckAsync, recordManualReviewAsync,
  overrideCheckAsync, retryUnavailableTaskAsync, checksViewAsync, checksForAsync,
  CHECK_RESULT, IDENTITY_TYPE,
} from './services/identity-checks.js';
import {
  addAccountAsync, setDefaultAsync, verifyPayoutAccountAsync, requestChangeAsync,
  applyChangeAsync, rejectChangeAsync, removeAccountAsync, payoutAccountsViewAsync,
  ACCOUNT_TYPE, PAYOUT_HOLD,
} from './services/payout-accounts.js';
import {
  saveRuleAsync, rulesAsync, publishRulesAsync, ruleSummaryAsync, checkRulesAsync,
  registerRulesProvider, violationsReportAsync, RULE_TYPE,
} from './services/rules.js';
import {
  checklistAsync, dashboardWidgetAsync, classifySellerAsync, typeEffectsAsync,
} from './services/dashboard.js';
import {
  saveProfileAsync, profilesAsync, inviteStaffAsync, acceptInvitationAsync, removeStaffAsync,
  staffGateAsync, validateVendorAsync, registerStaffFilter, staffPageAsync, membersAsync,
  STAFF_ACTION,
} from './services/staff.js';
import {
  addLocationAsync, deactivateLocationAsync, saveFulfilmentServiceAsync, availableServicesAsync,
  optInAsync, optOutAsync, clientFulfilledAsync, locationsPageAsync, LOCATION_TYPE, PREFERENCE,
} from './services/locations.js';
import {
  scheduleAsync, endAsync, runVacationTaskAsync, vacationNoticeAsync, vacationPageAsync,
  vacationsAsync, VACATION_STATE,
} from './services/vacation.js';
import {
  blacklistAsync, applicationBlockCheckAsync, flagSellerActionAsync, openSellerAppealAsync,
  decideSellerAppealAsync, blacklistStateAsync, linkedIdentifiersAsync,
} from './services/blacklist.js';
import {
  saveCommissionRuleAsync, commissionRulesAsync, resolveRuleAsync, rulesForLineAsync,
  registerCommissionRuleProvider, saveFeeRuleAsync, feeRulesAsync, enqueueFeeChargeAsync,
  runFeeChargeTaskAsync, feeChargesAsync, commissionViewAsync, FEE_EVENT,
} from './services/commissions.js';
import {
  saveCycleAsync, cyclesAsync, cycleForAsync, addSellerChargeAsync, chargesAsync,
  calculateBatchAsync, runSettlementTaskAsync, releaseBatchAsync, recordPayoutResultAsync,
  statementAsync, batchesAsync, settlementViewAsync, SETTLEMENT_HOLD, CHARGE_SOURCE, FREQUENCY,
} from './services/settlements.js';
import {
  enqueueAccrualAsync, accrueForOrderAsync, runAccrualTaskAsync, reduceAccrualAsync,
  runInvoicingTaskAsync, recordFiscalAcceptanceAsync, runOverdueTaskAsync, recordAllocationAsync,
  commissionInvoiceViewAsync, invoicingSettingsAsync, INVOICE_HOLD,
} from './services/commission-invoices.js';
import {
  runKpiTaskAsync, saveThresholdAsync, thresholdsAsync, performanceViewAsync, interventionsAsync,
  funnelReportAsync, recordSignUpStartAsync, diversityReportAsync, KPI, ACTION,
} from './services/performance.js';
import {
  canRateAsync, rateSellerAsync, moderateRatingAsync, reportRatingAsync, decideReportAsync,
  sellerRatingSummaryAsync, ratingModerationViewAsync, ratingSettingsAsync,
} from './services/ratings.js';
import {
  addToPanelAsync, removeFromPanelAsync, panelMembersForCategoryAsync, registerPanelProvider,
  runPanelTaskAsync, panelViewAsync, runImportAsync, importViewAsync, openInvitationAsync,
  acceptInvitationAsync as acceptParticipantInvitationAsync, runInvitationExpiryTaskAsync,
  resendInvitationAsync, IMPORT_TEMPLATE,
} from './services/panels.js';
import {
  saveTrainingTopicAsync, trainingTopicsAsync, sellerHelpPageAsync, onboardingLinksAsync,
  TRAINING_AUDIENCE,
} from './services/training.js';

export default definePlugin({
  area: 'SEL',
  startupOrder: 3120,
  async install(ctx) {
    const messageGatewaysAsync = async () => (await import('@product/mocks')).messageGateways;

    /* ---- SEL-013: the lists every module reads (Platform core) ------------------------- */
    // AC-SEL-013-02-02, 02-03 and 02-06: one SEL filter on each public action, and IAM's own
    // services are never overridden (OVR-REG).
    const filterFor = (scope) => async ({
      email = null, phone = null, ipAddress = null, deviceId = null, customer = null,
    }) => gateAsync({
      scope,
      action: 'the action filter',
      customerId: customer?.id ?? null,
      email,
      phone,
      ipAddress,
      deviceId,
    });
    for (const [action, scope] of [
      ['Nop.Web CustomerController.Register', SCOPE.registration],
      ['Nop.Web CustomerController.Login', SCOPE.login],
      ['Nop.Web CustomerController.SendOtp', SCOPE.login],
      ['Nop.Web CustomerController.CommonVerificationOtp', SCOPE.login],
      ['Nop.Web VendorController.ApplyVendor', SCOPE.sellerapplication],
    ]) {
      registerActionFilter(action, {
        owner: 'Product.SEL',
        feature: 'PRD-SEL-013',
        order: 50,
        singleOwner: true,
        rule: 'BR-SEL-016',
        note: `block, watch and allow lists, scope ${scope}`,
        fn: filterFor(scope),
      });
    }

    // BR-SEL-002: the native vendor pages may not switch a seller on or off, or delete an
    // approved one. One SEL filter on the three POST actions.
    for (const action of ['Create', 'Edit', 'Delete']) {
      registerActionFilter(`Admin VendorController.${action}`, {
        owner: 'Product.SEL',
        feature: 'PRD-SEL-003',
        order: 50,
        singleOwner: true,
        rule: 'BR-SEL-002',
        note: 'activation gate: Active = true only through the SEL approval; an approved seller leaves by suspension',
        fn: ({ vendorId, active = null, actor = null }) => activationGateAsync({
          vendorId, active, action, actor: actor ?? 'administrator',
        }),
      });
    }

    // BR-SEL-010: the seller staff limits, one global filter per admin and portal action.
    registerStaffFilter();

    /* ---- SEL-002: the upload policy, the download rule and the event codes ------------- */
    await registerDocumentContextAsync();
    registerDownloadRuleProvider();
    const eventCodes = registerSelEventCodes();

    // section 12.3: the vendor insert event only creates the application record
    ctx.events.subscribe('EntityInsertedEvent<Vendor>', {
      area: 'SEL',
      feature: 'PRD-SEL-001',
      name: 'record the seller application',
      fn: async ({ vendor, actor }) => {
        try {
          await recordApplicationForVendorAsync({ vendor, actor: actor ?? 'administrator' });
        } catch { /* a consumer never breaks the action that raised the event */ }
      },
    });

    // IC-ADM-03: SEL owns these object types, so SEL supplies the guard and the callbacks and
    // ADM-006 only decides. ADM never changes a seller object itself (BR-ADM-011).
    // AC-SEL-005-03-02 to 03-04: SEL applies the change, refuses a self-approval and keeps the old
    // details on a rejection. ADM-006 records the decision and touches no seller object.
    registerApprovalCallbacks('PayoutAccountChange', {
      feature: 'PRD-SEL-005',
      canDecide: async ({ objectId, approver, requesterEmail }) => {
        const change = await repository('PayoutAccountChange').getByIdAsync(Number(objectId));
        if (!change) return { allowed: false, reason: 'the change no longer exists' };
        const requester = change.requestedBy ?? requesterEmail ?? null;
        if (approver && requester && String(approver).toLowerCase() === String(requester).toLowerCase()) {
          return { allowed: false, reason: 'Sel.SelfApprovalNotAllowed: the person who requested the change may not approve it' };
        }
        return { allowed: true };
      },
      onApproved: async ({ objectId, approver, itemId }) => applyChangeAsync({
        changeId: objectId, approver, itemId, gateways: await messageGatewaysAsync(),
      }),
      onRejected: async ({ objectId, comment, reasonCode, approver }) => rejectChangeAsync({
        changeId: objectId,
        reason: comment ?? reasonCode ?? null,
        approver,
        gateways: await messageGatewaysAsync(),
      }),
    });
    // AC-SEL-003-01-02 to 01-04: the guard lists what is still in the way (Sel.ApprovalBlocked),
    // the approval activates the seller and the rejection leaves the vendor inactive.
    registerApprovalCallbacks('SellerApplication', {
      feature: 'PRD-SEL-003',
      canDecide: async ({ objectId }) => {
        const application = await repository('SellerApplication').getByIdAsync(Number(objectId));
        if (!application) return { allowed: false, reason: 'the application no longer exists' };
        const blockers = await approvalBlockersAsync({ vendorId: application.vendorId });
        if (blockers.unmet.length) {
          return { allowed: false, reason: `Sel.ApprovalBlocked: ${blockers.unmet.join('; ')}` };
        }
        return { allowed: true };
      },
      onApproved: async ({ objectId, approver, itemId }) => {
        const application = await repository('SellerApplication').getByIdAsync(Number(objectId));
        if (!application) return { applied: false, moduleError: 'the application no longer exists' };
        return approveApplicationAsync({
          vendorId: application.vendorId,
          approver: approver ?? 'compliance',
          itemId,
          gateways: await messageGatewaysAsync(),
        });
      },
      onRejected: async ({ objectId, comment, reasonCode, approver }) => {
        const application = await repository('SellerApplication').getByIdAsync(Number(objectId));
        if (!application) return { applied: false };
        return rejectApplicationAsync({
          vendorId: application.vendorId,
          reason: comment ?? reasonCode ?? 'no reason recorded',
          approver: approver ?? 'compliance',
          gateways: await messageGatewaysAsync(),
        });
      },
    });

    // AC-SEL-003-02-03 / IC-SEL-01: the tier limits and the seller's own state are checked by the
    // CAT-002 publish host; SEL registers the check and overrides nothing (BR-SEL-005).
    registerEligibilityProvider();
    // AC-SEL-007-02-03: the marketplace rules are a second provider of the same host, so each
    // failed rule is named without SEL ever touching Product.Published.
    registerRulesProvider();
    // IC-SEL-02: PAY-010 asks SEL-016 for the commission and fee rules in force when the order
    // was placed; SEL records nothing on the split itself.
    registerCommissionRuleProvider();
    // BR-SEL-019: who may be invited to quote in a category, which ORD-012 / ORD-013 ask
    registerPanelProvider();

    // AC-SEL-020-01-03: a complaint against a seller - the consumer only enqueues the notice
    ctx.events.subscribe('Complaint.Created', {
      area: 'SEL',
      feature: 'PRD-SEL-020',
      name: 'enqueue the seller notification of a complaint',
      fn: async (payload) => {
        try { await enqueueComplaintNoticeAsync(payload); } catch { /* a consumer never breaks the action */ }
      },
    });

    // section 12.3: the paid and refunded order events only enqueue work (SEL-025, SEL-017)
    ctx.events.subscribe('ListingPublishedEvent', {
      area: 'SEL',
      feature: 'PRD-SEL-016',
      name: 'enqueue the listing fee of a published listing',
      fn: async ({ product, vendorId }) => {
        try {
          if (!vendorId) return;
          await enqueueFeeChargeAsync({
            event: FEE_EVENT.ListingPublished,
            vendorId,
            reference: `product ${product?.id ?? ''}`.trim(),
            storeId: product?.storeId ?? 1,
          });
        } catch { /* a consumer never breaks the action */ }
      },
    });
    ctx.events.subscribe('OrderPaidEvent', {
      area: 'SEL',
      feature: 'PRD-SEL-025',
      name: 'enqueue the commission accrual of a direct-paid order',
      fn: async ({ order }) => {
        try { await enqueueAccrualAsync({ orderId: order?.id, storeId: order?.storeId ?? 1 }); } catch { /* a consumer never breaks the action */ }
      },
    });
    ctx.events.subscribe('OrderRefundedEvent', {
      area: 'SEL',
      feature: 'PRD-SEL-025',
      name: 'reduce the commission accrual of a refunded direct-paid line',
      fn: async ({ order, amount }) => {
        try {
          await reduceAccrualAsync({ orderId: order?.id, refundedAmount: amount ?? 0 });
        } catch { /* a consumer never breaks the action */ }
      },
    });

    /* ---- settings (BR-SEL-025: every key in the catalogue, none of them a credential) -- */
    declareSettingKeys({
      owner: 'Product.SEL',
      prefixes: ['sel.'],
      keys: [
        'vendorsettings.allowcustomerstoapplyforvendoraccount',
        'vendorsettings.termsofserviceenabled',
      ],
      secretKeys: [],
    });

    /* ---- routes ------------------------------------------------------------------------- */
    const r = Router();
    const me = (req) => currentCustomerAsync(req.sessionId);
    const send = (fn) => async (req, res, next) => {
      // answerFor: a refusal buried inside an answer becomes the answer, never a stand-in for a list
      try { res.json(answerFor(await fn(req))); } catch (err) { next(err); }
    };
    const gate = (permission) => async (req, res, next) => {
      try {
        const customer = await me(req);
        if (!await authorizeAsync(permission, customer)) {
          return res.status(403).json({ ok: false, permission, message: `Access denied: ${permission} is required.` });
        }
        req.customer = customer;
        return next();
      } catch (err) { return next(err); }
    };

    /* -- PRD-SEL-013 the lists ----------------------------------------------------------- */
    r.get('/admin/lists', gate('Platform.Core.Lists.View'), send((req) => listsViewAsync({
      storeId: req.storeId, listType: req.query.listType ?? null, scope: req.query.scope ?? null,
    })));
    r.post('/admin/lists', gate('Platform.Core.Lists.CreateEditDelete'), send((req) => addEntryAsync({
      subjectType: req.body?.subjectType,
      value: req.body?.value,
      listType: req.body?.listType ?? LIST_TYPE.Block,
      scope: req.body?.scope ?? SCOPE.all,
      reason: req.body?.reason,
      startsOnUtc: req.body?.startsOnUtc ?? null,
      endsOnUtc: req.body?.endsOnUtc ?? null,
      createdBy: req.actorEmail ?? 'risk',
      storeId: req.storeId,
    })));
    r.patch('/admin/lists/:id', gate('Platform.Core.Lists.CreateEditDelete'), send((req) => changeEntryAsync({
      entryId: req.params.id,
      reason: req.body?.reason ?? null,
      endsOnUtc: req.body?.endsOnUtc,
      scope: req.body?.scope,
      listType: req.body?.listType,
      actor: req.actorEmail ?? 'risk',
      storeId: req.storeId,
    })));
    r.post('/admin/lists/:id/revoke', gate('Platform.Core.Lists.CreateEditDelete'), send((req) => revokeEntryAsync({
      entryId: req.params.id,
      reason: req.body?.reason,
      actor: req.actorEmail ?? 'risk',
      storeId: req.storeId,
    })));
    r.post('/admin/lists/run-expiry-task', gate('Platform.Core.Lists.CreateEditDelete'), send((req) => expireEntriesTaskAsync({
      at: req.body?.at ?? null, storeId: req.storeId,
    })));
    r.get('/admin/lists/match', gate('Platform.Core.Lists.View'), send((req) => matchAsync({
      customerId: req.query.customerId ?? null,
      vendorId: req.query.vendorId ?? null,
      email: req.query.email ?? null,
      phone: req.query.phone ?? null,
      ipAddress: req.query.ipAddress ?? null,
      deviceId: req.query.deviceId ?? null,
      scope: req.query.scope ?? SCOPE.all,
    })));
    r.get('/admin/lists/watch-flags', gate('Platform.Core.Lists.View'), send(() => watchFlagsAsync({})));
    r.post('/lists/:id/appeal', send(async (req) => appealAsync({
      entryId: req.params.id,
      statement: req.body?.statement ?? null,
      subject: (await me(req))?.email ?? req.body?.subject ?? null,
      storeId: req.storeId,
    })));
    r.post('/admin/lists/appeals/:id/decide', gate('Platform.Core.Lists.CreateEditDelete'), send(async (req) => decideAppealAsync({
      appealId: req.params.id,
      decision: req.body?.decision,
      reason: req.body?.reason ?? null,
      reviewer: req.actorEmail ?? 'compliance',
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));

    /* -- PRD-SEL-001 the application ----------------------------------------------------- */
    r.get('/marketplace', send((req) => marketplaceStateAsync(req.storeId)));
    r.get('/apply', send(async (req) => {
      const state = await marketplaceStateAsync(req.storeId);
      const customer = await me(req);
      return {
        ok: state.applyForVendorAllowed,
        marketplace: state.marketplace,
        redirectTo: state.applyForVendorAllowed ? null : '/',
        signInRequired: !customer,
        attributes: await vendorAttributesAsync({ storeId: req.storeId }),
        terms: await termsStateAsync({
          customerId: customer?.id ?? null, storeId: req.storeId,
        }),
        hold: SELLER_DECISION,
      };
    }));
    r.post('/apply', send(async (req) => applyAsync({
      customer: await me(req),
      name: req.body?.name,
      email: req.body?.email ?? null,
      description: req.body?.description ?? null,
      picture: req.body?.picture ?? null,
      attributes: req.body?.attributes ?? {},
      termsAccepted: req.body?.termsAccepted === true,
      ipAddress: req.ip ?? req.body?.ipAddress ?? null,
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));
    r.get('/my-application', send(async (req) => applicationStatusAsync({
      customer: await me(req), storeId: req.storeId,
    })));
    r.get('/admin/applications', gate('Marketplace.Core.Applications.View'), send((req) => applicationsAsync({
      status: req.query.status ?? null, storeId: req.storeId,
    })));
    r.get('/admin/applications/:vendorId', gate('Marketplace.Core.Applications.View'), send(async (req) => {
      const application = await applicationForVendorAsync(req.params.vendorId);
      if (!application) return { ok: false, message: 'no application for that seller' };
      return {
        ok: true,
        application,
        history: application.id ? await applicationHistoryAsync(application.id) : [],
        documents: await requirementsAsync({ vendorId: req.params.vendorId, storeId: req.storeId }),
        attributes: await vendorAttributesAsync({ storeId: req.storeId }),
        vendorAttributeValues: (await repository('Vendor').getByIdAsync(Number(req.params.vendorId)))?.attributes ?? {},
        hold: SELLER_DECISION,
      };
    }));
    // BR-SEL-002: a vendor that existed before this module was installed has no application
    // record and is listed as Submitted. This records it, so that compliance staff can take it
    // through the same process as any other application; nothing else about the vendor changes.
    r.post('/admin/applications/:vendorId/record', gate('Marketplace.Core.Applications.Decide'), send(async (req) => {
      const vendor = await repository('Vendor').getByIdAsync(Number(req.params.vendorId));
      if (!vendor) return { ok: false, message: 'no such seller' };
      const existing = await applicationForVendorAsync(vendor.id);
      if (existing) return { ok: true, application: existing, alreadyRecorded: true };
      const recorded = await recordApplicationForVendorAsync({
        vendor, actor: req.actorEmail ?? 'compliance', storeId: req.storeId,
      });
      return { ok: true, ...recorded, rule: 'BR-SEL-002' };
    }));
    r.post('/admin/vendor-attributes', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => saveVendorAttributeAsync({
      id: req.body?.id ?? null,
      name: req.body?.name,
      controlType: req.body?.controlType ?? 'TextBox',
      isRequired: req.body?.isRequired === true,
      values: req.body?.values ?? [],
      actor: req.actorEmail ?? 'administrator',
      storeId: req.storeId,
    })));
    r.post('/admin/vendors/:vendorId/activation-check', gate('Customers.VendorsCreateEditDelete'), send((req) => activationGateAsync({
      vendorId: req.params.vendorId,
      active: req.body?.active ?? null,
      action: req.body?.action ?? 'Edit',
      actor: req.actorEmail ?? 'administrator',
      storeId: req.storeId,
    })));

    /* -- PRD-SEL-006 the seller terms ---------------------------------------------------- */
    r.get('/terms', send(async (req) => {
      const customer = await me(req);
      return termsStateAsync({
        customerId: customer?.id ?? null, vendorId: customer?.vendorId ?? null, storeId: req.storeId,
      });
    }));
    r.post('/terms/accept', send(async (req) => {
      const customer = await me(req);
      if (!customer) return { ok: false, message: 'sign in to accept the seller terms' };
      return recordTermsAcceptanceAsync({
        customerId: customer.id,
        vendorId: customer.vendorId ?? null,
        ipAddress: req.ip ?? null,
        storeId: req.storeId,
      });
    }));
    r.get('/terms/reacceptance', send(async (req) => reacceptanceGateAsync({
      customer: await me(req), storeId: req.storeId,
    })));

    /* -- PRD-SEL-002 the documents ------------------------------------------------------- */
    r.get('/admin/document-types', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => documentTypesAsync({
      storeId: req.storeId,
    })));
    r.post('/admin/document-types', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => saveDocumentTypeAsync({
      id: req.body?.id ?? null,
      name: req.body?.name,
      hasExpiry: req.body?.hasExpiry !== false,
      alertLeadDays: req.body?.alertLeadDays ?? null,
      requiredForTypes: req.body?.requiredForTypes ?? [],
      requiredForTiers: req.body?.requiredForTiers ?? [],
      actor: req.actorEmail ?? 'administrator',
      storeId: req.storeId,
    })));
    r.get('/my-documents', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers and applicants' };
      return requirementsAsync({ vendorId: customer.vendorId, storeId: req.storeId });
    }));
    r.post('/my-documents', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers and applicants' };
      const { mockRegistry } = await import('@product/mocks');
      return uploadAsync({
        vendorId: customer.vendorId,
        typeId: req.body?.typeId,
        fileName: req.body?.fileName ?? null,
        contentType: req.body?.contentType ?? null,
        bytes: Buffer.from(String(req.body?.fileContent ?? ''), 'utf8'),
        issuedOn: req.body?.issuedOn ?? null,
        expiresOn: req.body?.expiresOn ?? null,
        supersedesId: req.body?.supersedesId ?? null,
        actor: customer.email,
        storeId: req.storeId,
        antivirus: mockRegistry['Antivirus.Engine'] ?? null,
      });
    }));
    r.post('/my-documents/attach', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers and applicants' };
      return attachExistingAsync({
        vendorId: customer.vendorId,
        typeId: req.body?.typeId,
        documentId: req.body?.documentId,
        actor: customer.email,
        storeId: req.storeId,
      });
    }));
    r.get('/admin/documents', gate('Marketplace.Core.Documents.Review'), send((req) => reviewQueueAsync({
      storeId: req.storeId, status: req.query.status ?? 'Uploaded',
    })));
    r.post('/admin/documents/:id/review', gate('Marketplace.Core.Documents.Review'), send(async (req) => reviewAsync({
      documentId: req.params.id,
      decision: req.body?.decision,
      reason: req.body?.reason ?? null,
      actor: req.actorEmail ?? 'compliance',
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));
    r.post('/admin/documents/run-expiry-task', gate('Marketplace.Core.Documents.Review'), send(async (req) => runExpiryTaskAsync({
      at: req.body?.at ?? null,
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));
    r.post('/admin/listings/pause-request', gate('Marketplace.Core.Applications.Decide'), send((req) => requestPauseAsync({
      vendorId: req.body?.vendorId,
      reason: req.body?.reason ?? PAUSE_REASON.DocumentExpired,
      resume: req.body?.resume === true,
      actor: req.actorEmail ?? 'compliance',
      storeId: req.storeId,
    })));

    // An application an administrator raises for a seller it is onboarding itself: the vendor is
    // created inactive and the application starts Under Review (SM-SEL-01), then goes to the
    // ADM-006 queue like any other (IC-ADM-03). SEL-003 builds the rest of the queue in batch B.
    r.post('/applications', gate('Customers.VendorsCreateEditDelete'), send(async (req) => {
      const created = await applyAsync({
        customer: null,
        createdInAdmin: true,
        name: req.body?.name,
        email: req.body?.email ?? null,
        description: req.body?.description ?? null,
        attributes: req.body?.attributes ?? {},
        actor: req.actorEmail ?? 'administrator',
        storeId: req.storeId,
        gateways: await messageGatewaysAsync(),
      });
      if (created.ok !== true) return created;
      const item = await submitAsync({
        objectType: 'SellerApplication',
        objectId: created.application.id,
        requesterEmail: req.actorEmail ?? null,
        summary: `Seller application: ${created.application.name}`,
        chainCode: 'seller-application',
      });
      return {
        ok: true,
        vendor: created.vendor,
        application: created.application,
        approvalItemId: item.item?.id ?? null,
      };
    }));

    /* -- PRD-SEL-003 the verification workflow and tiers --------------------------------- */
    r.get('/admin/verification', gate('Marketplace.Core.Applications.View'), send((req) => verificationViewAsync({
      storeId: req.storeId,
    })));
    r.get('/admin/tiers', gate('Marketplace.Core.Applications.View'), send((req) => tiersAsync({
      storeId: req.storeId,
    })));
    r.post('/admin/tiers', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => saveTierAsync({
      id: req.body?.id ?? null,
      name: req.body?.name,
      rank: req.body?.rank ?? null,
      requiredDocumentTypeIds: req.body?.requiredDocumentTypeIds ?? [],
      requiredChecks: req.body?.requiredChecks ?? [],
      limits: req.body?.limits ?? {},
      settlementCycle: req.body?.settlementCycle ?? null,
      actor: req.actorEmail ?? 'administrator',
      storeId: req.storeId,
    })));
    r.get('/admin/seller-types', gate('Marketplace.Core.Applications.View'), send((req) => sellerTypesAsync({
      storeId: req.storeId,
    })));
    r.post('/admin/seller-types', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => saveSellerTypeAsync({
      id: req.body?.id ?? null,
      name: req.body?.name,
      defaultTierId: req.body?.defaultTierId ?? null,
      actor: req.actorEmail ?? 'administrator',
      storeId: req.storeId,
    })));
    r.post('/admin/applications/:vendorId/type-and-tier', gate('Marketplace.Core.Applications.Decide'), send((req) => assignTypeAndTierAsync({
      vendorId: req.params.vendorId,
      sellerTypeId: req.body?.sellerTypeId ?? null,
      tierId: req.body?.tierId ?? null,
      actor: req.actorEmail ?? 'compliance',
      storeId: req.storeId,
    })));
    r.post('/admin/applications/:vendorId/submit-to-queue', gate('Marketplace.Core.Applications.View'), send((req) => submitToQueueAsync({
      vendorId: req.params.vendorId,
      requesterEmail: req.actorEmail ?? null,
      storeId: req.storeId,
    })));
    r.post('/admin/applications/:vendorId/take', gate('Marketplace.Core.Applications.Decide'), send((req) => takeForReviewAsync({
      vendorId: req.params.vendorId,
      reviewer: req.actorEmail ?? 'compliance',
      storeId: req.storeId,
    })));
    r.get('/admin/applications/:vendorId/blockers', gate('Marketplace.Core.Applications.View'), send((req) => approvalBlockersAsync({
      vendorId: req.params.vendorId, storeId: req.storeId,
    })));
    r.post('/admin/applications/:vendorId/suspend', gate('Marketplace.Core.Applications.Decide'), send(async (req) => suspendAsync({
      vendorId: req.params.vendorId,
      reason: req.body?.reason,
      actor: req.actorEmail ?? 'compliance',
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));
    r.post('/admin/applications/:vendorId/reinstate', gate('Marketplace.Core.Applications.Decide'), send((req) => reinstateAsync({
      vendorId: req.params.vendorId,
      reason: req.body?.reason ?? null,
      actor: req.actorEmail ?? 'compliance',
      storeId: req.storeId,
    })));
    r.get('/admin/eligibility/:vendorId', gate('Marketplace.Core.Applications.View'), send((req) => checkEligibilityAsync({
      vendorId: req.params.vendorId, storeId: req.storeId,
    })));

    /* -- the seller's own verification page and its requests ----------------------------- */
    r.get('/my-verification', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers and applicants' };
      return verificationPageAsync({ vendorId: customer.vendorId, storeId: req.storeId });
    }));
    r.post('/my-verification/requests', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers and applicants' };
      return openRequestAsync({
        vendorId: customer.vendorId,
        type: req.body?.type ?? REQUEST_TYPE.Upgrade,
        targetTierId: req.body?.targetTierId ?? null,
        statement: req.body?.statement ?? null,
        downloadIds: req.body?.downloadIds ?? [],
        requestedBy: customer.email,
        storeId: req.storeId,
      });
    }));
    r.get('/admin/verification-requests', gate('Marketplace.Core.Applications.View'), send((req) => requestsAsync({
      vendorId: req.query.vendorId ?? null, status: req.query.status ?? null,
    })));
    r.post('/admin/verification-requests/:id/assign', gate('Marketplace.Core.Applications.Decide'), send((req) => assignRequestAsync({
      requestId: req.params.id,
      reviewer: req.body?.reviewer ?? req.actorEmail ?? 'compliance',
      storeId: req.storeId,
    })));
    r.post('/admin/verification-requests/:id/decide', gate('Marketplace.Core.Applications.Decide'), send(async (req) => decideRequestAsync({
      requestId: req.params.id,
      decision: req.body?.decision,
      reason: req.body?.reason,
      reviewer: req.actorEmail ?? 'compliance',
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));

    /* -- PRD-SEL-004 the identity and registry checks ------------------------------------ */
    r.get('/admin/applications/:vendorId/checks', gate('Marketplace.Core.Applications.View'), send((req) => checksViewAsync({
      vendorId: req.params.vendorId, storeId: req.storeId,
    })));
    r.post('/admin/applications/:vendorId/checks', gate('Marketplace.Core.Applications.Decide'), send(async (req) => {
      const { mockRegistry } = await import('@product/mocks');
      return runCheckAsync({
        vendorId: req.params.vendorId,
        identityType: req.body?.identityType ?? IDENTITY_TYPE.nationalId,
        country: req.body?.country ?? null,
        identifier: req.body?.identifier ?? null,
        name: req.body?.name ?? null,
        requestedBy: req.actorEmail ?? 'compliance',
        storeId: req.storeId,
        adapter: mockRegistry['Identity.Registry'] ?? null,
      });
    }));
    r.post('/admin/checks/:id/manual-review', gate('Marketplace.Core.Applications.Decide'), send((req) => recordManualReviewAsync({
      checkId: req.params.id,
      outcome: req.body?.outcome,
      reason: req.body?.reason,
      evidenceReference: req.body?.evidenceReference ?? null,
      reviewer: req.actorEmail ?? 'compliance',
      storeId: req.storeId,
    })));
    r.post('/admin/checks/:id/override', gate('Marketplace.Core.Applications.Decide'), send((req) => overrideCheckAsync({
      checkId: req.params.id,
      reason: req.body?.reason,
      by: req.actorEmail ?? null,
      storeId: req.storeId,
    })));
    r.post('/admin/checks/run-retry-task', gate('Marketplace.Core.Applications.Decide'), send(async (req) => {
      const { mockRegistry } = await import('@product/mocks');
      return retryUnavailableTaskAsync({
        storeId: req.storeId, adapter: mockRegistry['Identity.Registry'] ?? null,
      });
    }));
    r.post('/my-mobile-money-check', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers and applicants' };
      const { mockRegistry } = await import('@product/mocks');
      return runMobileMoneyCheckAsync({
        vendorId: customer.vendorId,
        mobileNumber: req.body?.mobileNumber,
        ownerName: req.body?.ownerName ?? `${customer.firstName ?? ''} ${customer.lastName ?? ''}`.trim(),
        requestedBy: customer.email,
        storeId: req.storeId,
        adapter: mockRegistry['Identity.Registry'] ?? null,
      });
    }));

    /* -- PRD-SEL-005 the payout accounts ------------------------------------------------- */
    r.get('/my-payout-accounts', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return payoutAccountsViewAsync({ vendorId: customer.vendorId, customer, storeId: req.storeId });
    }));
    r.post('/my-payout-accounts', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return addAccountAsync({
        vendorId: customer.vendorId,
        type: req.body?.type ?? ACCOUNT_TYPE.MobileMoney,
        provider: req.body?.provider ?? null,
        bank: req.body?.bank ?? null,
        branch: req.body?.branch ?? null,
        accountIdentifier: req.body?.accountIdentifier,
        accountName: req.body?.accountName,
        isDefault: req.body?.isDefault === true,
        actor: customer.email,
        storeId: req.storeId,
      });
    }));
    r.post('/my-payout-accounts/:id/default', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return setDefaultAsync({ accountId: req.params.id, actor: customer.email, storeId: req.storeId });
    }));
    r.post('/my-payout-accounts/:id/change', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return requestChangeAsync({
        accountId: req.params.id,
        newDetails: req.body?.newDetails ?? {},
        requestedBy: customer.email,
        storeId: req.storeId,
        gateways: await messageGatewaysAsync(),
      });
    }));
    r.post('/my-payout-accounts/:id/remove', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return removeAccountAsync({ accountId: req.params.id, actor: customer.email, storeId: req.storeId });
    }));
    r.get('/admin/payout-accounts', gate('Marketplace.Core.PayoutAccounts.Approve'), send(async (req) => payoutAccountsViewAsync({
      vendorId: req.query.vendorId ?? null,
      customer: await me(req),
      storeId: req.storeId,
    })));
    r.post('/admin/payout-accounts/:id/verify', gate('Marketplace.Core.PayoutAccounts.Approve'), send(async (req) => {
      const { mockRegistry } = await import('@product/mocks');
      return verifyPayoutAccountAsync({
        accountId: req.params.id,
        method: req.body?.method ?? null,
        evidenceReference: req.body?.evidenceReference ?? null,
        actor: req.actorEmail ?? 'finance',
        storeId: req.storeId,
        adapter: mockRegistry['Identity.Registry'] ?? null,
      });
    }));

    /* -- the first payout-account route, kept for the ADM-006 queue tests --------------- */
    r.post('/payout-account-changes', send(async (req) => {
      const change = await repository('PayoutAccountChange').insertAsync({
        sellerId: req.body.sellerId,
        oldAccount: req.body.oldAccount,
        newAccount: req.body.newAccount,
        status: 'PendingApproval',
        requestedBy: req.actorEmail ?? null,
        requestedOnUtc: new Date().toISOString(),
      });
      const item = await submitAsync({
        objectType: 'PayoutAccountChange',
        objectId: change.id,
        requesterEmail: req.actorEmail ?? null,
        summary: `Payout account change for seller ${req.body.sellerId}`,
        chainCode: 'payout-account-change',
      });
      return { ok: true, change, approvalItemId: item.item?.id ?? null };
    }));
    r.get('/payout-account-changes', send(() => repository('PayoutAccountChange').getAllAsync()));

    /* -- PRD-SEL-007 the marketplace rules ----------------------------------------------- */
    r.get('/admin/rules', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => rulesAsync({
      storeId: req.storeId,
    })));
    r.post('/admin/rules', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => saveRuleAsync({
      id: req.body?.id ?? null,
      type: req.body?.type,
      parameters: req.body?.parameters ?? {},
      scope: req.body?.scope ?? {},
      isActive: req.body?.isActive !== false,
      actor: req.actorEmail ?? 'administrator',
      storeId: req.storeId,
    })));
    r.post('/admin/rules/publish', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => publishRulesAsync({
      actor: req.actorEmail ?? 'administrator',
      summaryTopicId: req.body?.summaryTopicId ?? null,
      storeId: req.storeId,
    })));
    r.get('/admin/rules/violations', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => violationsReportAsync({
      storeId: req.storeId,
    })));
    r.get('/rules', send((req) => ruleSummaryAsync({ storeId: req.storeId })));
    r.get('/rules/check/:productId', send((req) => checkRulesAsync({
      productId: req.params.productId, stage: req.query.stage ?? 'Publish', storeId: req.storeId,
    })));
    r.get('/admin/rule-types', gate('Marketplace.Core.Rules.CreateEditDelete'), send(() => ({
      ok: true, types: Object.values(RULE_TYPE),
    })));

    /* -- PRD-SEL-008 the checklist and the dashboard widget ------------------------------ */
    r.get('/my-checklist', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers and applicants' };
      return checklistAsync({
        vendorId: customer.vendorId, customerId: customer.id, storeId: req.storeId,
      });
    }));
    r.get('/my-dashboard-widget', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this widget is for sellers' };
      return dashboardWidgetAsync({
        vendorId: customer.vendorId, customerId: customer.id, storeId: req.storeId,
      });
    }));

    /* -- PRD-SEL-010 the seller's type and what it drives -------------------------------- */
    r.post('/admin/applications/:vendorId/classify', gate('Marketplace.Core.Applications.Decide'), send((req) => classifySellerAsync({
      vendorId: req.params.vendorId,
      sellerTypeId: req.body?.sellerTypeId,
      size: req.body?.size ?? null,
      actor: req.actorEmail ?? 'compliance',
      storeId: req.storeId,
    })));
    r.get('/admin/applications/:vendorId/type-effects', gate('Marketplace.Core.Applications.View'), send((req) => typeEffectsAsync({
      vendorId: req.params.vendorId, storeId: req.storeId,
    })));

    /* -- PRD-SEL-009 the seller's own staff --------------------------------------------- */
    r.get('/admin/staff-profiles', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => profilesAsync({
      storeId: req.storeId,
    })));
    r.post('/admin/staff-profiles', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => saveProfileAsync({
      id: req.body?.id ?? null,
      name: req.body?.name,
      allowedActions: req.body?.allowedActions ?? [],
      actor: req.actorEmail ?? 'administrator',
      storeId: req.storeId,
    })));
    r.get('/admin/staff-actions', send(() => ({ ok: true, actions: Object.values(STAFF_ACTION) })));
    r.get('/my-staff', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      const allowed = await staffGateAsync({
        customer, target: 'Seller portal Staff', storeId: req.storeId,
      });
      if (allowed.allowed !== true) return allowed;
      return staffPageAsync({ vendorId: customer.vendorId, storeId: req.storeId });
    }));
    r.post('/my-staff', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      const allowed = await staffGateAsync({
        customer, target: 'Seller portal Staff', storeId: req.storeId,
      });
      if (allowed.allowed !== true) return allowed;
      return inviteStaffAsync({
        vendorId: customer.vendorId,
        email: req.body?.email,
        profileId: req.body?.profileId,
        invitedBy: customer.email,
        storeId: req.storeId,
        gateways: await messageGatewaysAsync(),
      });
    }));
    r.post('/my-staff/:id/remove', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      const allowed = await staffGateAsync({
        customer, target: 'Seller portal Staff', storeId: req.storeId,
      });
      if (allowed.allowed !== true) return allowed;
      return removeStaffAsync({
        memberId: req.params.id, actor: customer.email, storeId: req.storeId,
      });
    }));
    r.post('/staff-invitations/:id/accept', send(async (req) => {
      const customer = await me(req);
      if (!customer) return { ok: false, message: 'sign in to accept the invitation' };
      return acceptInvitationAsync({ memberId: req.params.id, customer, storeId: req.storeId });
    }));
    r.get('/staff-invitations', send(async (req) => {
      const customer = await me(req);
      if (!customer) return { ok: false, message: 'sign in to see your invitations' };
      const invitations = (await membersAsync({ status: 'Invited' }))
        .filter((m) => String(m.email).toLowerCase() === String(customer.email).toLowerCase());
      return { ok: true, invitations };
    }));
    r.get('/my-staff-access', send(async (req) => {
      const customer = await me(req);
      return {
        ok: true,
        gate: await staffGateAsync({
          customer, target: req.query.target ?? null, storeId: req.storeId,
        }),
        validateVendor: await validateVendorAsync({ customer }),
      };
    }));

    /* -- PRD-SEL-018 the seller's locations and the fulfilment opt-in ------------------- */
    r.get('/my-locations', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return locationsPageAsync({ vendorId: customer.vendorId, storeId: req.storeId });
    }));
    r.post('/my-locations', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return addLocationAsync({
        vendorId: customer.vendorId,
        address: req.body?.address ?? {},
        type: req.body?.type ?? LOCATION_TYPE.Business,
        preference: req.body?.preference ?? PREFERENCE.Neither,
        name: req.body?.name ?? null,
        actor: customer.email,
        storeId: req.storeId,
      });
    }));
    r.post('/my-locations/:id/deactivate', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return deactivateLocationAsync({
        locationId: req.params.id, actor: customer.email, storeId: req.storeId,
      });
    }));
    r.post('/my-fulfilment-opt-in', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return optInAsync({
        vendorId: customer.vendorId,
        serviceCode: req.body?.serviceCode,
        actor: customer.email,
        storeId: req.storeId,
      });
    }));
    r.post('/my-fulfilment-opt-out', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return optOutAsync({
        vendorId: customer.vendorId, serviceCode: req.body?.serviceCode, actor: customer.email,
      });
    }));
    r.get('/admin/fulfilment-services', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => repository('FulfilmentServiceArea')
      .getAllAsync((x) => Number(x.storeId) === Number(req.storeId))));
    r.post('/admin/fulfilment-services', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => saveFulfilmentServiceAsync({
      id: req.body?.id ?? null,
      serviceCode: req.body?.serviceCode,
      name: req.body?.name,
      areas: req.body?.areas ?? [],
      actor: req.actorEmail ?? 'administrator',
      storeId: req.storeId,
    })));
    r.get('/admin/fulfilment/:vendorId', gate('Marketplace.Core.Applications.View'), send((req) => availableServicesAsync({
      vendorId: req.params.vendorId, storeId: req.storeId,
    })));
    r.get('/fulfilment/client-fulfilled/:vendorId', send((req) => clientFulfilledAsync({
      vendorId: req.params.vendorId, storeId: req.storeId,
    })));

    /* -- PRD-SEL-019 vacation ------------------------------------------------------------ */
    r.get('/my-vacation', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return vacationPageAsync({ vendorId: customer.vendorId, storeId: req.storeId });
    }));
    r.post('/my-vacation', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return scheduleAsync({
        vendorId: customer.vendorId,
        startsOnUtc: req.body?.startsOnUtc,
        endsOnUtc: req.body?.endsOnUtc,
        message: req.body?.message ?? {},
        actor: customer.email,
        storeId: req.storeId,
      });
    }));
    r.post('/my-vacation/end', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return endAsync({ vendorId: customer.vendorId, actor: customer.email, storeId: req.storeId });
    }));
    r.post('/admin/vacations/run-task', gate('Marketplace.Core.Applications.Decide'), send((req) => runVacationTaskAsync({
      at: req.body?.at ?? null, storeId: req.storeId,
    })));
    r.get('/admin/vacations', gate('Marketplace.Core.Applications.View'), send(() => vacationsAsync({})));
    r.get('/:vendorId/vacation-notice', send((req) => vacationNoticeAsync({
      vendorId: req.params.vendorId,
      surface: req.query.surface ?? 'vendor',
      languageId: Number(req.query.languageId ?? 1),
      storeId: req.storeId,
    })));

    /* -- PRD-SEL-024 blacklisting ------------------------------------------------------- */
    r.post('/admin/blacklist', gate('Platform.Core.Lists.CreateEditDelete'), send(async (req) => blacklistAsync({
      vendorId: req.body?.vendorId,
      reason: req.body?.reason,
      startsOnUtc: req.body?.startsOnUtc ?? null,
      endsOnUtc: req.body?.endsOnUtc ?? null,
      actor: req.actorEmail ?? 'risk',
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));
    r.get('/admin/blacklist/:vendorId', gate('Platform.Core.Lists.View'), send((req) => blacklistStateAsync({
      vendorId: req.params.vendorId, storeId: req.storeId,
    })));
    r.get('/admin/blacklist/:vendorId/identifiers', gate('Platform.Core.Lists.View'), send((req) => linkedIdentifiersAsync(req.params.vendorId)));
    r.post('/blacklist-appeals', send(async (req) => {
      const customer = await me(req);
      if (!customer) return { ok: false, message: 'sign in to appeal' };
      return openSellerAppealAsync({
        vendorId: req.body?.vendorId ?? customer.vendorId,
        statement: req.body?.statement ?? null,
        subject: { customerId: customer.id, email: customer.email, vendorId: customer.vendorId },
        storeId: req.storeId,
      });
    }));
    r.post('/admin/blacklist-appeals/:id/decide', gate('Platform.Core.Lists.CreateEditDelete'), send(async (req) => decideSellerAppealAsync({
      appealId: req.params.id,
      decision: req.body?.decision,
      reason: req.body?.reason ?? null,
      reviewer: req.actorEmail ?? 'compliance',
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));
    r.post('/admin/watch-flags/seller-action', gate('Platform.Core.Lists.View'), send((req) => flagSellerActionAsync({
      vendorId: req.body?.vendorId,
      action: req.body?.action ?? 'lists a product',
      reference: req.body?.reference ?? null,
      storeId: req.storeId,
    })));

    /* -- PRD-SEL-016 the commission and fee rules ---------------------------------------- */
    r.get('/admin/commission', gate('Marketplace.Core.Commission.View'), send((req) => commissionViewAsync({
      storeId: req.storeId,
    })));
    r.post('/admin/commission/rules', gate('Marketplace.Core.Commission.CreateEditDelete'), send((req) => saveCommissionRuleAsync({
      id: req.body?.id ?? null,
      name: req.body?.name,
      scope: req.body?.scope ?? {},
      commissionRate: req.body?.commissionRate ?? null,
      logisticsFee: req.body?.logisticsFee ?? null,
      effectiveFromUtc: req.body?.effectiveFromUtc ?? null,
      isDefault: req.body?.isDefault === true,
      actor: req.actorEmail ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/admin/commission/fee-rules', gate('Marketplace.Core.Commission.CreateEditDelete'), send((req) => saveFeeRuleAsync({
      id: req.body?.id ?? null,
      name: req.body?.name,
      event: req.body?.event ?? FEE_EVENT.ListingPublished,
      amount: req.body?.amount ?? null,
      scope: req.body?.scope ?? {},
      actor: req.actorEmail ?? 'finance',
      storeId: req.storeId,
    })));
    r.get('/admin/commission/resolve', gate('Marketplace.Core.Commission.View'), send((req) => resolveRuleAsync({
      vendorId: req.query.vendorId ?? null,
      sellerTypeId: req.query.sellerTypeId ?? null,
      tierId: req.query.tierId ?? null,
      categoryIds: req.query.categoryId ? [Number(req.query.categoryId)] : [],
      logisticsServiceCode: req.query.logisticsServiceCode ?? null,
      at: req.query.at ?? null,
      storeId: req.storeId,
    })));
    r.get('/admin/commission/for-line', gate('Marketplace.Core.Commission.View'), send((req) => rulesForLineAsync({
      orderId: req.query.orderId ?? null,
      orderItemId: req.query.orderItemId ?? null,
      productId: req.query.productId ?? null,
      vendorId: req.query.vendorId ?? null,
      storeId: req.storeId,
    })));
    r.post('/admin/commission/run-fee-task', gate('Marketplace.Core.Commission.CreateEditDelete'), send(() => runFeeChargeTaskAsync({})));
    r.get('/admin/commission/charges', gate('Marketplace.Core.Commission.View'), send((req) => feeChargesAsync({
      vendorId: req.query.vendorId ?? null,
    })));

    /* -- PRD-SEL-017 the settlements and payouts ----------------------------------------- */
    r.get('/admin/settlements', gate('Marketplace.Core.Settlements.View'), send((req) => settlementViewAsync({
      vendorId: req.query.vendorId ?? null, storeId: req.storeId,
    })));
    r.post('/admin/settlements/cycles', gate('Marketplace.Core.Settlements.View'), send((req) => saveCycleAsync({
      id: req.body?.id ?? null,
      vendorId: req.body?.vendorId ?? null,
      tierId: req.body?.tierId ?? null,
      frequency: req.body?.frequency ?? FREQUENCY.Weekly,
      eligibilityEvent: req.body?.eligibilityEvent ?? null,
      holdDays: req.body?.holdDays ?? null,
      actor: req.actorEmail ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/admin/settlements/calculate', gate('Marketplace.Core.Settlements.View'), send((req) => calculateBatchAsync({
      vendorId: req.body?.vendorId,
      at: req.body?.at ?? null,
      actor: req.actorEmail ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/admin/settlements/run-task', gate('Marketplace.Core.Settlements.View'), send((req) => runSettlementTaskAsync({
      at: req.body?.at ?? null, storeId: req.storeId,
    })));
    r.post('/admin/settlements/:id/release', gate('Marketplace.Core.Settlements.Release'), send(async (req) => releaseBatchAsync({
      batchId: req.params.id,
      actor: req.actorEmail ?? 'finance',
      systemName: req.body?.systemName ?? null,
      failure: req.body?.failure ?? null,
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));
    r.post('/admin/settlements/payouts/:id/result', gate('Marketplace.Core.Settlements.Release'), send(async (req) => recordPayoutResultAsync({
      payoutId: req.params.id,
      ok: req.body?.ok === true,
      providerReference: req.body?.providerReference ?? null,
      reason: req.body?.reason ?? null,
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));
    r.post('/admin/settlements/charges', gate('Marketplace.Core.Settlements.View'), send((req) => addSellerChargeAsync({
      vendorId: req.body?.vendorId,
      sourceModule: req.body?.sourceModule ?? 'admin',
      sourceType: req.body?.sourceType,
      sourceReference: req.body?.sourceReference,
      amount: req.body?.amount ?? null,
      basis: req.body?.basis ?? null,
      share: req.body?.share ?? null,
      instructedAmount: req.body?.instructedAmount ?? null,
      outstandingBalance: req.body?.outstandingBalance ?? null,
      lenderReference: req.body?.lenderReference ?? null,
      orderReference: req.body?.orderReference ?? null,
      ruleReference: req.body?.ruleReference ?? null,
      returnReference: req.body?.returnReference ?? null,
      storeId: req.storeId,
    })));
    r.get('/admin/statements/:vendorId/:month', gate('Marketplace.Core.Settlements.View'), send((req) => statementAsync({
      vendorId: req.params.vendorId, month: req.params.month, storeId: req.storeId,
    })));
    r.get('/my-settlements', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return settlementViewAsync({ vendorId: customer.vendorId, storeId: req.storeId });
    }));
    r.get('/my-statement/:month', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return statementAsync({
        vendorId: req.query.vendorId ?? customer.vendorId,
        month: req.params.month,
        requestedBy: customer,
        storeId: req.storeId,
      });
    }));

    /* -- PRD-SEL-025 the commission invoices --------------------------------------------- */
    r.get('/admin/commission-invoices', gate('Marketplace.Core.CommissionInvoices.CreateEditDelete'), send((req) => commissionInvoiceViewAsync({
      vendorId: req.query.vendorId ?? null, storeId: req.storeId,
    })));
    r.post('/admin/commission-invoices/run-accruals', gate('Marketplace.Core.CommissionInvoices.CreateEditDelete'), send((req) => runAccrualTaskAsync({
      storeId: req.storeId,
    })));
    r.post('/admin/commission-invoices/run-invoicing', gate('Marketplace.Core.CommissionInvoices.CreateEditDelete'), send(async (req) => runInvoicingTaskAsync({
      at: req.body?.at ?? null,
      actor: req.actorEmail ?? 'finance',
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));
    r.post('/admin/commission-invoices/run-overdue', gate('Marketplace.Core.CommissionInvoices.CreateEditDelete'), send(async (req) => runOverdueTaskAsync({
      at: req.body?.at ?? null, storeId: req.storeId, gateways: await messageGatewaysAsync(),
    })));
    r.post('/admin/commission-invoices/:id/fiscal-accepted', gate('Marketplace.Core.CommissionInvoices.CreateEditDelete'), send((req) => recordFiscalAcceptanceAsync({
      invoiceId: req.params.id,
      fiscalNumber: req.body?.fiscalNumber ?? null,
      actor: req.actorEmail ?? 'finance',
      storeId: req.storeId,
    })));
    r.post('/admin/commission-invoices/:id/allocate', gate('Marketplace.Core.CommissionInvoices.CreateEditDelete'), send((req) => recordAllocationAsync({
      invoiceId: req.params.id,
      amount: req.body?.amount,
      actor: req.actorEmail ?? 'finance',
      storeId: req.storeId,
    })));
    r.get('/my-commission-invoices', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return commissionInvoiceViewAsync({ vendorId: customer.vendorId, storeId: req.storeId });
    }));

    /* -- PRD-SEL-011 the performance monitoring ------------------------------------------ */
    r.get('/admin/performance', gate('Marketplace.Core.Reports.View'), send((req) => performanceViewAsync({
      storeId: req.storeId,
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      sellerTypeId: req.query.sellerTypeId ?? null,
      tierId: req.query.tierId ?? null,
    })));
    r.post('/admin/performance/thresholds', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => saveThresholdAsync({
      id: req.body?.id ?? null,
      kpi: req.body?.kpi,
      comparator: req.body?.comparator ?? 'above',
      value: req.body?.value,
      periodDays: req.body?.periodDays ?? null,
      action: req.body?.action ?? ACTION.Warn,
      sellerTypeId: req.body?.sellerTypeId ?? null,
      tierId: req.body?.tierId ?? null,
      actor: req.actorEmail ?? 'administrator',
      storeId: req.storeId,
    })));
    r.post('/admin/performance/run-task', gate('Marketplace.Core.Reports.View'), send(async (req) => runKpiTaskAsync({
      at: req.body?.at ?? null,
      periodDays: req.body?.periodDays ?? null,
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));
    r.get('/admin/interventions', gate('Marketplace.Core.Reports.View'), send((req) => interventionsAsync({
      vendorId: req.query.vendorId ?? null,
    })));
    r.get('/my-performance', send(async (req) => {
      const customer = await me(req);
      if (!customer?.vendorId) return { ok: false, message: 'this page is for sellers' };
      return performanceViewAsync({ vendorId: customer.vendorId, storeId: req.storeId });
    }));

    /* -- PRD-SEL-021 and PRD-SEL-022 the reports ----------------------------------------- */
    r.get('/admin/reports/onboarding-funnel', gate('Marketplace.Core.Reports.View'), send((req) => funnelReportAsync({
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      sellerTypeId: req.query.sellerTypeId ?? null,
      tierId: req.query.tierId ?? null,
      storeId: req.storeId,
    })));
    r.get('/admin/reports/diversity', gate('Marketplace.Core.Reports.View'), send(async (req) => diversityReportAsync({
      storeId: req.storeId,
      from: req.query.from ?? null,
      to: req.query.to ?? null,
      maySeeSellers: await authorizeAsync('Marketplace.Core.Applications.View', await me(req)) === true,
    })));

    /* -- PRD-SEL-012 the seller ratings -------------------------------------------------- */
    r.get('/ratings/can-rate/:orderId', send(async (req) => canRateAsync({
      orderId: req.params.orderId,
      vendorId: req.query.vendorId ?? null,
      customer: await me(req),
      storeId: req.storeId,
    })));
    r.post('/ratings', send(async (req) => rateSellerAsync({
      orderId: req.body?.orderId,
      vendorId: req.body?.vendorId ?? null,
      score: req.body?.score,
      comment: req.body?.comment ?? null,
      customer: await me(req),
      storeId: req.storeId,
    })));
    r.get('/:vendorId/rating-summary', send((req) => sellerRatingSummaryAsync({
      vendorId: req.params.vendorId, storeId: req.storeId,
    })));
    r.get('/admin/ratings', gate('Marketplace.Core.Ratings.Moderate'), send((req) => ratingModerationViewAsync({
      storeId: req.storeId,
    })));
    r.post('/admin/ratings/:id/moderate', gate('Marketplace.Core.Ratings.Moderate'), send((req) => moderateRatingAsync({
      ratingId: req.params.id,
      decision: req.body?.decision,
      reason: req.body?.reason ?? null,
      moderator: req.actorEmail ?? 'moderator',
      storeId: req.storeId,
    })));
    r.post('/ratings/:id/report', send(async (req) => reportRatingAsync({
      ratingId: req.params.id,
      reportedBy: (await me(req))?.email ?? 'a visitor',
      reason: req.body?.reason,
      storeId: req.storeId,
    })));
    r.post('/admin/rating-reports/:id/decide', gate('Marketplace.Core.Ratings.Moderate'), send((req) => decideReportAsync({
      reportId: req.params.id,
      decision: req.body?.decision,
      note: req.body?.note ?? null,
      moderator: req.actorEmail ?? 'moderator',
      storeId: req.storeId,
    })));

    /* -- PRD-SEL-014 the approved supplier panels ---------------------------------------- */
    r.get('/admin/panels', gate('Marketplace.Core.Panels.CreateEditDelete'), send((req) => panelViewAsync({
      storeId: req.storeId,
    })));
    r.post('/admin/panels', gate('Marketplace.Core.Panels.CreateEditDelete'), send((req) => addToPanelAsync({
      vendorId: req.body?.vendorId,
      categoryId: req.body?.categoryId,
      validFrom: req.body?.validFrom ?? null,
      validTo: req.body?.validTo,
      actor: req.actorEmail ?? 'procurement',
      storeId: req.storeId,
    })));
    r.post('/admin/panels/:id/remove', gate('Marketplace.Core.Panels.CreateEditDelete'), send((req) => removeFromPanelAsync({
      membershipId: req.params.id,
      reason: req.body?.reason ?? null,
      actor: req.actorEmail ?? 'procurement',
      storeId: req.storeId,
    })));
    r.get('/admin/panels/category/:categoryId', gate('Marketplace.Core.Panels.CreateEditDelete'), send((req) => panelMembersForCategoryAsync({
      categoryId: req.params.categoryId, storeId: req.storeId,
    })));
    r.post('/admin/panels/run-task', gate('Marketplace.Core.Panels.CreateEditDelete'), send(async (req) => runPanelTaskAsync({
      at: req.body?.at ?? null, storeId: req.storeId, gateways: await messageGatewaysAsync(),
    })));

    /* -- PRD-SEL-015 the bulk import and its invitations --------------------------------- */
    r.get('/admin/imports', gate('Marketplace.Core.Import.CreateEditDelete'), send((req) => importViewAsync({
      storeId: req.storeId,
    })));
    r.get('/admin/imports/template', gate('Marketplace.Core.Import.CreateEditDelete'), send(() => ({
      ok: true, template: IMPORT_TEMPLATE,
    })));
    r.post('/admin/imports', gate('Marketplace.Core.Import.CreateEditDelete'), send(async (req) => runImportAsync({
      fileName: req.body?.fileName ?? null,
      rows: req.body?.rows ?? [],
      actor: req.actorEmail ?? 'client staff',
      storeId: req.storeId,
      gateways: await messageGatewaysAsync(),
    })));
    r.post('/admin/imports/run-expiry-task', gate('Marketplace.Core.Import.CreateEditDelete'), send((req) => runInvitationExpiryTaskAsync({
      at: req.body?.at ?? null, storeId: req.storeId,
    })));
    r.post('/admin/invitations/:id/resend', gate('Marketplace.Core.Import.CreateEditDelete'), send(async (req) => resendInvitationAsync({
      invitationId: req.params.id, storeId: req.storeId, gateways: await messageGatewaysAsync(),
    })));
    r.get('/invitations/:token', send((req) => openInvitationAsync({ token: req.params.token })));
    r.post('/invitations/:token/accept', send((req) => acceptParticipantInvitationAsync({
      token: req.params.token, password: req.body?.password ?? null, storeId: req.storeId,
    })));

    /* -- PRD-SEL-023 the seller help and onboarding content ------------------------------ */
    r.get('/help', send(async (req) => sellerHelpPageAsync({
      customer: await me(req), storeId: req.storeId,
    })));
    r.get('/onboarding-content', send(async (req) => onboardingLinksAsync({
      customer: await me(req), storeId: req.storeId,
    })));
    r.get('/admin/training-topics', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => trainingTopicsAsync({
      storeId: req.storeId,
    })));
    r.post('/admin/training-topics', gate('Marketplace.Core.Rules.CreateEditDelete'), send((req) => saveTrainingTopicAsync({
      id: req.body?.id ?? null,
      systemName: req.body?.systemName,
      title: req.body?.title,
      body: req.body?.body ?? null,
      audience: req.body?.audience ?? TRAINING_AUDIENCE.sellers,
      templates: req.body?.templates ?? [],
      published: req.body?.published !== false,
      actor: req.actorEmail ?? 'administrator',
      storeId: req.storeId,
    })));

    /* -- PRD-SEL-020 the seller notifications -------------------------------------------- */
    r.get('/notifications/event-codes', send(() => selEventCodesRegistered()));
    r.get('/notifications/order-templates', send((req) => orderNoticeStateAsync({ storeId: req.storeId })));
    r.post('/notifications/complaint-queue/run', gate('Marketplace.Core.Applications.View'), send(async (req) => runComplaintNoticeTaskAsync({
      storeId: req.storeId, gateways: await messageGatewaysAsync(),
    })));
    r.get('/notifications/complaint-queue', gate('Marketplace.Core.Applications.View'), send(() => ({
      ok: true, queued: complaintQueueState(),
    })));

    /* -- the seller list and dashboard read model ---------------------------------------- */
    r.get('/', send(() => sellersAsync()));
    r.get('/event-codes', send(() => selEventCodesRegistered()));
    r.get('/:id/dashboard', send(async (req) => {
      const data = await sellerDashboardAsync(Number(req.params.id));
      return data ?? { ok: false, message: 'seller not found' };
    }));

    ctx.addRouter('/api/sellers', r);
    ctx.declare({
      // every PRD-SEL criterion has a test named by its AC ID and those tests pass, which is what
      // decision P-6 means by built; eight of the features are held by an open decision and are
      // built as the PRD's Proposed option, which the list below names
      built: true,
      owns: [
        'PRD-SEL-001', 'PRD-SEL-002', 'PRD-SEL-003', 'PRD-SEL-004', 'PRD-SEL-005', 'PRD-SEL-006',
        'PRD-SEL-007', 'PRD-SEL-008', 'PRD-SEL-009', 'PRD-SEL-010', 'PRD-SEL-011', 'PRD-SEL-012',
        'PRD-SEL-013', 'PRD-SEL-014', 'PRD-SEL-015', 'PRD-SEL-016', 'PRD-SEL-017', 'PRD-SEL-018',
        'PRD-SEL-019', 'PRD-SEL-020', 'PRD-SEL-021', 'PRD-SEL-022', 'PRD-SEL-023', 'PRD-SEL-024',
        'PRD-SEL-025',
      ],
      heldWithPrototypeDefault: [
        'PRD-SEL-001', 'PRD-SEL-002', 'PRD-SEL-003', 'PRD-SEL-005', 'PRD-SEL-006', 'PRD-SEL-007',
        'PRD-SEL-017', 'PRD-SEL-025',
      ],
      note: `PRD-SEL in full (batches A to E): the block, watch and allow lists (Platform core, ${eventCodes.registered} SEL event codes registered with TRK-005), the seller application and profile, the seller terms through IAM-016 (decision ONE-RECORD), the KYC documents with their review and expiry task, the verification workflow with its tiers, upgrades and appeals through ADM-006 (${WORKFLOW_HOLD.decision}), the identity and registry checks through IAM-020 (IC-IAM-02) and the payout accounts with their maker-checker change approval (${PAYOUT_HOLD.decision}). The marketplace rules with their versions (checked by the CAT-002 publish host as an IC-CAT-04 provider), the onboarding checklist and dashboard widget, the seller's own staff under a profile (BR-SEL-010), the seller type and what it drives, the locations and the fulfilment opt-in (BR-SEL-024), vacation mode (BR-SEL-018) and blacklisting with its linked identifiers and appeals (BR-SEL-017). The commission and fee rules answered to PAY-010 through IC-SEL-02 (BR-SEL-011), the settlements with their charges, payouts and statements (${SETTLEMENT_HOLD.decision}) and the commission invoices of the direct-payment model (${INVOICE_HOLD.decision}). The performance monitoring with its thresholds and interventions (BR-SEL-014), the seller ratings with their moderation (BR-SEL-015), the approved supplier panels (BR-SEL-019), the bulk participant import and its invitations (BR-SEL-020), the seller notifications through TRK-005 (BR-SEL-022), the onboarding funnel and diversity reports (BR-SEL-023) and the seller training content. ${SELLER_DECISION.note}`,
    });
    return { eventCodes: eventCodes.registered, uploadContext: UPLOAD_CONTEXT, termsPolicy: TERMS_POLICY };
  },
});
