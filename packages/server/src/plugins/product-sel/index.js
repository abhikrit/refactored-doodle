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
import { registerSelEventCodes, selEventCodesRegistered } from './services/notifications.js';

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
    registerApprovalCallbacks('PayoutAccountChange', {
      feature: 'PRD-SEL-005',
      onApproved: async ({ objectId }) => {
        const change = await repository('PayoutAccountChange').getByIdAsync(Number(objectId));
        if (!change) return { applied: false };
        await repository('PayoutAccountChange').updateAsync({ ...change, status: 'Applied', appliedOnUtc: new Date().toISOString() });
        return { applied: true, account: change.newAccount };
      },
      onRejected: async ({ objectId }) => {
        const change = await repository('PayoutAccountChange').getByIdAsync(Number(objectId));
        if (change) await repository('PayoutAccountChange').updateAsync({ ...change, status: 'Rejected' });
        return { applied: false };
      },
    });
    registerApprovalCallbacks('SellerApplication', {
      feature: 'PRD-SEL-003',
      // BR-ADM-031 / Sel.ApprovalBlocked: the owning module refuses the decision while its own
      // checks are outstanding; a rejection is not guarded.
      canDecide: async ({ objectId }) => {
        const application = await repository('SellerApplication').getByIdAsync(Number(objectId));
        if (!application) return { allowed: false, reason: 'the application no longer exists' };
        const documents = await requirementsAsync({ vendorId: application.vendorId });
        if (documents.outstanding > 0) {
          const open = documents.requirements.filter((r) => r.status !== 'Accepted').map((r) => r.name);
          return {
            allowed: false,
            reason: `the seller documents are not accepted yet (Sel.ApprovalBlocked): ${open.join(', ')}`,
          };
        }
        return { allowed: true };
      },
      onApproved: async ({ objectId, approver }) => {
        const application = await repository('SellerApplication').getByIdAsync(Number(objectId));
        if (!application) return { applied: false };
        const moved = await setApplicationStatusAsync({
          vendorId: application.vendorId, to: APPLICATION_STATE.Approved, by: approver ?? 'compliance',
        });
        return { applied: moved.ok === true };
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
      try { res.json(await fn(req)); } catch (err) { next(err); }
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

    /* -- SEL-005 payout account changes (the skeleton's route, kept until batch B) ------- */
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

    /* -- the seller list and dashboard read model ---------------------------------------- */
    r.get('/', send(() => sellersAsync()));
    r.get('/event-codes', send(() => selEventCodesRegistered()));
    r.get('/:id/dashboard', send(async (req) => {
      const data = await sellerDashboardAsync(Number(req.params.id));
      return data ?? { ok: false, message: 'seller not found' };
    }));

    ctx.addRouter('/api/sellers', r);
    ctx.declare({
      built: false,
      partial: true,
      owns: ['PRD-SEL-001', 'PRD-SEL-002', 'PRD-SEL-006', 'PRD-SEL-013'],
      heldWithPrototypeDefault: ['PRD-SEL-001', 'PRD-SEL-002', 'PRD-SEL-006'],
      note: `Batch A: the block, watch and allow lists (Platform core, ${eventCodes.registered} SEL event codes registered with TRK-005), the seller application and profile, the seller terms through IAM-016 (decision ONE-RECORD) and the KYC documents with their review, expiry task and ADM-008 upload policy. The verification workflow, payout accounts, listing rules, settlements and the rest of SEL are later batches. ${SELLER_DECISION.note}`,
    });
    return { eventCodes: eventCodes.registered, uploadContext: UPLOAD_CONTEXT, termsPolicy: TERMS_POLICY };
  },
});
