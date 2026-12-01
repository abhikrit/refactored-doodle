// Batch B of PRD-SEL, being let in: PRD-SEL-003 the verification workflow and tiers (15 ACs),
// PRD-SEL-004 the identity and registry checks (6) and PRD-SEL-005 the payout accounts (8).
// One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { registerProvider, providers, extensionRegister } from '../../packages/server/src/core/providers.js';
import {
  applyAsync, applicationForVendorAsync, recordTermsAcceptanceAsync, activationGateAsync,
  setApplicationStatusAsync, APPLICATION_STATE,
} from '../../packages/server/src/plugins/product-sel/services/applications.js';
import {
  saveDocumentTypeAsync, requirementsAsync, uploadAsync, reviewAsync, DOCUMENT_STATE,
} from '../../packages/server/src/plugins/product-sel/services/documents.js';
import {
  saveTierAsync, tiersAsync, saveSellerTypeAsync, assignTypeAndTierAsync, submitToQueueAsync,
  takeForReviewAsync, approvalBlockersAsync, approveApplicationAsync, rejectApplicationAsync,
  suspendAsync, reinstateAsync, checkEligibilityAsync, openRequestAsync, assignRequestAsync,
  decideRequestAsync, verificationPageAsync, verificationViewAsync, requestsAsync,
  REQUEST_STATE, REQUEST_TYPE, SM_SEL_02, WORKFLOW_HOLD,
} from '../../packages/server/src/plugins/product-sel/services/verification.js';
import {
  runCheckAsync, runTierChecksAsync, runMobileMoneyCheckAsync, recordManualReviewAsync,
  overrideCheckAsync, retryUnavailableTaskAsync, outstandingChecksAsync, checksForAsync,
  checksViewAsync, CHECK_RESULT, MANUAL_OUTCOME, IDENTITY_TYPE,
} from '../../packages/server/src/plugins/product-sel/services/identity-checks.js';
import {
  addAccountAsync, setDefaultAsync, verifyPayoutAccountAsync, requestChangeAsync,
  applyChangeAsync, rejectChangeAsync, removeAccountAsync, payoutAccountsViewAsync, accountsAsync,
  maskIdentifier, ACCOUNT_STATE, ACCOUNT_TYPE, VERIFICATION_METHOD, SM_SEL_04,
} from '../../packages/server/src/plugins/product-sel/services/payout-accounts.js';
import { addEntryAsync, revokeEntryAsync, SUBJECT_TYPE, LIST_TYPE, SCOPE } from '../../packages/server/src/plugins/product-sel/services/lists.js';
import { decideAsync, itemAsync } from '../../packages/server/src/plugins/product-adm/services/approvals.js';
import { mockRegistry } from '@product/mocks';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

const MARKETPLACE_ON = {
  'sel.marketplace.enabled': true,
  'vendorsettings.allowcustomerstoapplyforvendoraccount': true,
  'vendorsettings.termsofserviceenabled': true,
};

async function withSettingsAsync(values, fn, storeId = 1) {
  const before = {};
  for (const [key, value] of Object.entries(values)) {
    before[key] = await getSettingAsync(key, storeId);
    await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value, storeId);
    }
  }
}

const withMarketplaceAsync = (fn, extra = {}) => withSettingsAsync({ ...MARKETPLACE_ON, ...extra }, fn);

let n = 0;
/** A seller that has applied, with its documents accepted and its terms accepted. */
async function sellerAsync(label, {
  documentsAccepted = true, acceptTerms = true, tierId = null, sellerTypeId = null,
} = {}) {
  n += 1;
  const customer = await createCustomerAsync({
    email: `selb-${n}@example.com`, firstName: 'Seller', lastName: 'Owner', roles: ['Registered'], phone: `+2659945${2000 + n}`,
  });
  const applied = await withMarketplaceAsync(async () => applyAsync({
    customer, name: `${label} Ltd ${n}`, termsAccepted: acceptTerms,
  }));
  assert.equal(applied.ok, true, applied.message ?? applied.warnings?.[0]?.message);
  if (tierId || sellerTypeId) {
    await assignTypeAndTierAsync({ vendorId: applied.vendor.id, tierId, sellerTypeId });
  }
  if (documentsAccepted) {
    const requirements = await requirementsAsync({ vendorId: applied.vendor.id });
    for (const requirement of requirements.requirements) {
      const uploaded = await uploadAsync({
        vendorId: applied.vendor.id,
        typeId: requirement.typeId,
        fileName: 'doc.pdf',
        contentType: 'application/pdf',
        bytes: Buffer.from('%PDF-1.4 a scan', 'utf8'),
        expiresOn: new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10),
        actor: customer.email,
        antivirus: mockRegistry['Antivirus.Engine'],
      });
      await reviewAsync({
        documentId: uploaded.document.id, decision: 'accept', actor: 'compliance@example.com',
      });
    }
  }
  return {
    customer: await repository('Customer').getByIdAsync(Number(customer.id)),
    vendor: applied.vendor,
    application: applied.application,
  };
}

/**
 * The real INT-008 bank adapter answers IC-INT-04 now that PRD-INT-008 is built, so these tests
 * drive it instead of a stand-in: the bank connector is switched on or off and the mock bank is
 * told which holder it holds for an account number.
 *   - 'Match'       the bank holds that account in the same name
 *   - 'Mismatch'    the bank holds it in another name
 *   - 'Unavailable' the bank adapter is not active, so INT cannot answer
 */
async function registerBankCheckAsync(answers = {}) {
  const { mockRegistry } = await import('../../packages/mocks/src/index.js');
  const { saveConnectorAsync } = await import('../../packages/server/src/plugins/product-int/services/connectors.js');
  const bank = mockRegistry['Bank.Statements'];
  let active = true;
  for (const [accountNumber, answer] of Object.entries(answers)) {
    if (answer.result === 'Match') bank.registerAccount(accountNumber, answer.holderName ?? 'Seller Owner');
    else if (answer.result === 'Mismatch') bank.registerAccount(accountNumber, 'A Different Holder');
    else active = false;
  }
  await saveConnectorAsync({
    systemName: 'Bank.Statements',
    adapterType: 'Bank',
    environment: 'Test',
    endpointUrl: 'https://bank.example/statements',
    isActive: active,
    system: true,
    storeId: 1,
  });
}

/* ============================================= PRD-SEL-003 the workflow =============== */

describe('PRD-SEL-003 the stages an application moves through', () => {
  test('AC-SEL-003-01-01', async () => {
    // "SEL has submitted it to the ADM-006 seller-verification queue (IC-ADM-03 Submit) and a
    //  reviewer takes it from that queue ... it becomes Under Review and the assigned reviewer is
    //  recorded on the application"
    const tier = await saveTierAsync({ name: `Silver ${n}`, rank: 1, actor: 'admin@example.com' });
    const seller = await sellerAsync('Queue', { tierId: tier.tier.id });
    const submitted = await submitToQueueAsync({
      vendorId: seller.vendor.id, requesterEmail: seller.customer.email,
    });
    assert.equal(submitted.ok, true, submitted.message);
    assert.ok(submitted.approvalItemId, 'the item is in the ADM-006 queue');
    assert.equal(submitted.contract, 'IC-ADM-03 Submit');
    assert.equal(submitted.hold.decision, 'WF-ENG');

    const taken = await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
    assert.equal(taken.ok, true, taken.message);
    assert.equal(taken.application.status, APPLICATION_STATE.UnderReview);
    assert.equal(taken.application.assignedTo, 'compliance@example.com', 'the reviewer is recorded');
    const trail = await auditTrailAsync({ entity: 'SellerApplication', entityId: taken.application.id });
    assert.ok(trail.some((e) => e.after?.assignedTo === 'compliance@example.com'));
  });

  test('AC-SEL-003-01-02', async () => {
    // "every required document is Accepted, the terms are accepted and the block-list check passes
    //  ... the application becomes Approved; SEL sets Vendor.Active = true and adds the applicant
    //  to the native Vendors role; the seller is notified; audited (AUD-SEL-001)"
    const seller = await sellerAsync('Approve');
    await submitToQueueAsync({ vendorId: seller.vendor.id });
    await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
    const approved = await approveApplicationAsync({
      vendorId: seller.vendor.id,
      approver: 'compliance@example.com',
      gateways: (await import('@product/mocks')).messageGateways,
    });
    assert.equal(approved.ok, true, approved.moduleError ?? approved.message);
    assert.equal(approved.application.status, APPLICATION_STATE.Approved);
    assert.equal(approved.vendorActive, true);
    const vendor = await repository('Vendor').getByIdAsync(Number(seller.vendor.id));
    assert.equal(vendor.active, true, 'the seller is switched on by this transition alone');
    const owner = await repository('Customer').getByIdAsync(Number(seller.customer.id));
    assert.ok((owner.roles ?? []).includes('Vendors'), 'and joins the native Vendors role');
    assert.match(approved.through, /IVendorService.UpdateVendorAsync/);
    const sent = await deliveriesAsync();
    assert.ok(sent.some((d) => d.event === 'Sel.ApplicationApproved.SellerNotification'));
    const trail = await auditTrailAsync({ entity: 'Vendor', entityId: seller.vendor.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-001' && e.after?.active === true));
  });

  test('AC-SEL-003-01-03', async () => {
    // "a guard of the approval is not met ... the application detail shows Sel.ApprovalBlocked
    //  listing the unmet conditions; ADM-006 calls CanDecide, SEL refuses, ADM records nothing and
    //  shows Adm.DecisionBlocked; if a guard becomes unmet after CanDecide, SEL leaves the
    //  application Under Review and returns a module error"
    const documentType = await saveDocumentTypeAsync({ name: `Licence ${n}`, hasExpiry: true, actor: 'admin@example.com' });
    const seller = await sellerAsync('Blocked', { documentsAccepted: false });
    const blockers = await approvalBlockersAsync({ vendorId: seller.vendor.id });
    assert.ok(blockers.unmet.length >= 1);
    assert.equal(blockers.messageKey, 'Sel.ApprovalBlocked');
    assert.match(blockers.message, /Open items/);

    const submitted = await submitToQueueAsync({ vendorId: seller.vendor.id });
    await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
    const compliance = await repository('Customer').getOneAsync((c) => c.email === 'compliance@example.com');
    const refused = await decideAsync({
      itemId: submitted.approvalItemId, decision: 'approve', customer: compliance,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Adm.DecisionBlocked');
    assert.match(refused.message, /Sel.ApprovalBlocked/);
    assert.equal(refused.blockedBy, 'PRD-SEL-003');
    const item = await itemAsync(submitted.approvalItemId);
    assert.equal(item.status, 'InReview', 'ADM recorded nothing');
    const steps = await repository('ApprovalStep').getAllAsync((s) => s.itemId === submitted.approvalItemId);
    assert.equal(steps.length, 0);

    // a guard that becomes unmet after CanDecide: the callback refuses and the application stays
    const late = await approveApplicationAsync({ vendorId: seller.vendor.id, approver: 'compliance@example.com' });
    assert.equal(late.ok, false);
    assert.equal(late.applied, false);
    assert.equal(late.leftUnderReview, true);
    assert.match(late.moduleError, /Sel.ApprovalBlocked/);
    const application = await applicationForVendorAsync(seller.vendor.id);
    assert.equal(application.status, APPLICATION_STATE.UnderReview);
    await repository('SellerDocumentType').deleteAsync(documentType.documentType.id);
  });

  test('AC-SEL-003-01-04', async () => {
    // "the reviewer rejects the ADM-006 item with a reason ... it becomes Rejected, the reason is
    //  shown to the applicant and sent; the vendor stays inactive"
    const seller = await sellerAsync('Reject');
    await submitToQueueAsync({ vendorId: seller.vendor.id });
    await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
    const rejected = await rejectApplicationAsync({
      vendorId: seller.vendor.id,
      reason: 'the registration number belongs to another business',
      approver: 'compliance@example.com',
      gateways: (await import('@product/mocks')).messageGateways,
    });
    assert.equal(rejected.ok, true, rejected.message);
    assert.equal(rejected.application.status, APPLICATION_STATE.Rejected);
    assert.equal(rejected.reasonShownToApplicant, 'the registration number belongs to another business');
    const vendor = await repository('Vendor').getByIdAsync(Number(seller.vendor.id));
    assert.equal(vendor.active, false, 'the vendor stays inactive');
    const sent = await deliveriesAsync();
    assert.ok(sent.some((d) => d.event === 'Sel.ApplicationRejected.SellerNotification'));
  });

  test('AC-SEL-003-01-05', async () => {
    // "compliance staff suspend it with a reason ... the application becomes Suspended;
    //  Vendor.Active is set to false and a listing pause with reason SellerSuspended is requested,
    //  because Vendor.Active alone does not hide products (BR-SEL-006)"
    const seller = await sellerAsync('Suspend');
    await submitToQueueAsync({ vendorId: seller.vendor.id });
    await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
    await approveApplicationAsync({ vendorId: seller.vendor.id, approver: 'compliance@example.com' });

    const suspended = await suspendAsync({
      vendorId: seller.vendor.id, reason: 'repeated complaints', actor: 'compliance@example.com',
    });
    assert.equal(suspended.ok, true, suspended.message);
    assert.equal(suspended.application.status, APPLICATION_STATE.Suspended);
    assert.equal(suspended.vendorActive, false);
    assert.equal(suspended.rule, 'BR-SEL-006');
    assert.equal(suspended.listingPause.ok, true);
    assert.equal(suspended.listingPause.request.reason, 'SellerSuspended');
    assert.equal(suspended.listingPause.selSetsPublished, false);
    const vendor = await repository('Vendor').getByIdAsync(Number(seller.vendor.id));
    assert.equal(vendor.active, false);
    const noReason = await suspendAsync({ vendorId: seller.vendor.id });
    assert.equal(noReason.ok, false, 'a suspension carries its reason');
  });

  test('AC-SEL-003-01-06', async () => {
    // "a seller is Suspended ... when compliance staff reinstate it, then it becomes Approved,
    //  Vendor.Active is set to true and the SellerSuspended pause reason is cleared"
    const seller = await sellerAsync('Reinstate');
    await submitToQueueAsync({ vendorId: seller.vendor.id });
    await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
    await approveApplicationAsync({ vendorId: seller.vendor.id, approver: 'compliance@example.com' });
    await suspendAsync({ vendorId: seller.vendor.id, reason: 'a complaint to look into', actor: 'compliance@example.com' });

    // an entry on the block list keeps it suspended (the SM-SEL-01 guard)
    const listed = await addEntryAsync({
      subjectType: SUBJECT_TYPE.vendor,
      value: seller.vendor.id,
      listType: LIST_TYPE.Block,
      scope: SCOPE.all,
      reason: 'under investigation',
      createdBy: 'risk@example.com',
    });
    const refused = await reinstateAsync({ vendorId: seller.vendor.id, actor: 'compliance@example.com' });
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /block list/);
    await revokeEntryAsync({ entryId: listed.entry.id, reason: 'the investigation closed', actor: 'risk@example.com' });

    const reinstated = await reinstateAsync({
      vendorId: seller.vendor.id, reason: 'the complaint was not upheld', actor: 'compliance@example.com',
    });
    assert.equal(reinstated.ok, true, reinstated.message);
    assert.equal(reinstated.application.status, APPLICATION_STATE.Approved);
    assert.equal(reinstated.vendorActive, true);
    assert.equal(reinstated.pauseReasonCleared, 'SellerSuspended');
    assert.equal(reinstated.listingResume.request.operation, 'ResumeListings');
  });

  test('AC-SEL-003-01-07', async () => {
    // "a user edits a vendor whose application is not Approved ... the SEL action filter on Admin
    //  VendorController.Create / Edit [POST] refuses the save with Sel.ActivationBlocked"
    const seller = await sellerAsync('Gate');
    const gate = await activationGateAsync({
      vendorId: seller.vendor.id, active: true, action: 'Edit', actor: 'admin@example.com',
    });
    assert.equal(gate.ok, false);
    assert.equal(gate.messageKey, 'Sel.ActivationBlocked');
    assert.equal(gate.rule, 'BR-SEL-002');

    // the filter is registered on all three native actions, and SEL owns it alone
    const register = extensionRegister();
    const vendorFilters = register.filter((e) => e.mechanism === 'action filter'
      && /Admin VendorController\.(Create|Edit|Delete)/.test(e.target ?? ''));
    assert.equal(vendorFilters.length, 3);
    assert.deepEqual([...new Set(vendorFilters.map((e) => e.owner))], ['Product.SEL']);
    assert.deepEqual([...new Set(vendorFilters.map((e) => e.rule))], ['BR-SEL-002']);
  });

  test('AC-SEL-003-01-08', async () => {
    // "a vendor whose application is Approved ... saving with Active = false, or deleting it, is
    //  refused with Sel.UseSuspension; the seller leaves only by suspension or blacklisting"
    const seller = await sellerAsync('UseSuspension');
    await submitToQueueAsync({ vendorId: seller.vendor.id });
    await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
    await approveApplicationAsync({ vendorId: seller.vendor.id, approver: 'compliance@example.com' });

    const deactivate = await activationGateAsync({ vendorId: seller.vendor.id, active: false, action: 'Edit' });
    assert.equal(deactivate.ok, false);
    assert.equal(deactivate.messageKey, 'Sel.UseSuspension');
    const deleted = await activationGateAsync({ vendorId: seller.vendor.id, action: 'Delete' });
    assert.equal(deleted.ok, false);
    assert.equal(deleted.messageKey, 'Sel.UseSuspension');
    const trail = await auditTrailAsync({ entity: 'Vendor', entityId: seller.vendor.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-012' && e.after?.messageKey === 'Sel.UseSuspension'));

    // suspension is the way out, and it pauses the listings
    const suspended = await suspendAsync({
      vendorId: seller.vendor.id, reason: 'leaving the marketplace', actor: 'compliance@example.com',
    });
    assert.equal(suspended.ok, true);
    assert.equal(suspended.listingPause.request.reason, 'SellerSuspended');
  });

  test('AC-SEL-003-02-01', async () => {
    // "tiers T1 and T2 exist with different required document types, checks and limits ... the tier
    //  assigned by the configured rule for the seller type applies, and only its requirements
    //  appear in the checklist"
    const basic = await saveDocumentTypeAsync({ name: `Basic registration ${n}`, actor: 'admin@example.com' });
    const extra = await saveDocumentTypeAsync({ name: `Export permit ${n}`, actor: 'admin@example.com' });
    const t1 = await saveTierAsync({
      name: `T1-${n}`,
      rank: 1,
      requiredDocumentTypeIds: [basic.documentType.id],
      requiredChecks: [],
      limits: { maxActiveListings: 10 },
      actor: 'admin@example.com',
    });
    const t2 = await saveTierAsync({
      name: `T2-${n}`,
      rank: 2,
      requiredDocumentTypeIds: [basic.documentType.id, extra.documentType.id],
      requiredChecks: [IDENTITY_TYPE.nationalId],
      limits: { maxActiveListings: 100 },
      actor: 'admin@example.com',
    });
    // the document types carry which tier needs them
    await saveDocumentTypeAsync({
      id: basic.documentType.id, name: basic.documentType.name, requiredForTiers: [t1.tier.id, t2.tier.id],
    });
    await saveDocumentTypeAsync({
      id: extra.documentType.id, name: extra.documentType.name, requiredForTiers: [t2.tier.id],
    });
    const type = await saveSellerTypeAsync({ name: `Exporter ${n}`, defaultTierId: t2.tier.id, actor: 'admin@example.com' });

    const seller = await sellerAsync('Tiered', { documentsAccepted: false });
    const assigned = await assignTypeAndTierAsync({
      vendorId: seller.vendor.id, sellerTypeId: type.sellerType.id,
    });
    assert.equal(assigned.ok, true);
    assert.equal(Number(assigned.tier.id), Number(t2.tier.id), 'the rule of the seller type chose the tier');
    assert.match(assigned.assignedBy, /configured rule/);

    const checklist = await requirementsAsync({ vendorId: seller.vendor.id });
    const names = checklist.requirements.map((r) => r.name);
    assert.ok(names.includes(extra.documentType.name), 'the tier s own document is asked for');
    const other = await sellerAsync('TieredOne', { documentsAccepted: false, tierId: t1.tier.id });
    const otherList = await requirementsAsync({ vendorId: other.vendor.id });
    assert.ok(!otherList.requirements.some((r) => r.name === extra.documentType.name),
      'and a seller in the lower tier is not asked for it');
  });

  test('AC-SEL-003-02-02', async () => {
    // "an administrator changes a tier's required checks or limits ... it applies to new decisions
    //  without a code change and is audited (AUD-SEL-005); sellers already approved keep their
    //  tier until re-verified"
    const tier = await saveTierAsync({
      name: `Changing ${n}`, rank: 1, requiredChecks: [], limits: { maxActiveListings: 5 }, actor: 'admin@example.com',
    });
    const seller = await sellerAsync('TierChange', { tierId: tier.tier.id });
    await submitToQueueAsync({ vendorId: seller.vendor.id });
    await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
    await approveApplicationAsync({ vendorId: seller.vendor.id, approver: 'compliance@example.com' });

    const changed = await saveTierAsync({
      id: tier.tier.id,
      name: tier.tier.name,
      rank: 1,
      requiredChecks: [IDENTITY_TYPE.businessRegistration],
      limits: { maxActiveListings: 50 },
      actor: 'admin@example.com',
    });
    assert.equal(changed.ok, true);
    assert.match(changed.appliesTo, /decisions taken from now on/);
    const trail = await auditTrailAsync({ entity: 'SellerTier', entityId: tier.tier.id });
    const entry = trail.find((e) => e.event === 'AUD-SEL-005' && e.before);
    assert.deepEqual(entry.before.limits, { maxActiveListings: 5 });
    assert.deepEqual(entry.after.limits, { maxActiveListings: 50 });

    // the seller keeps its tier; the new check is outstanding only for a decision from now on
    const application = await applicationForVendorAsync(seller.vendor.id);
    assert.equal(Number(application.tierId), Number(tier.tier.id));
    assert.equal(application.status, APPLICATION_STATE.Approved, 'and stays approved');
    const outstanding = await outstandingChecksAsync({ vendorId: seller.vendor.id });
    assert.ok(outstanding.unmet.some((u) => /business-registration/.test(u)));
  });

  test('AC-SEL-003-02-03', async () => {
    // "a tier limit (for example maximum active listings) is configured ... when a seller of that
    //  tier exceeds it at publish, then the CAT-022 publish gate receives a failed eligibility
    //  check from SEL with message Sel.ListingNotEligible"
    const tier = await saveTierAsync({
      name: `Capped ${n}`, rank: 1, limits: { maxActiveListings: 1 }, actor: 'admin@example.com',
    });
    const seller = await sellerAsync('Capped', { tierId: tier.tier.id });
    await submitToQueueAsync({ vendorId: seller.vendor.id });
    await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
    await approveApplicationAsync({ vendorId: seller.vendor.id, approver: 'compliance@example.com' });

    const first = await checkEligibilityAsync({ vendorId: seller.vendor.id });
    assert.equal(first.pass, true, 'nothing is published yet');
    await repository('Product').insertAsync({
      name: `Capped listing ${n}`, vendorId: seller.vendor.id, published: true, deleted: false, storeId: 1,
    });
    const second = await checkEligibilityAsync({ vendorId: seller.vendor.id });
    assert.equal(second.pass, false);
    assert.equal(second.messageKey, 'Sel.ListingNotEligible');
    assert.match(second.message, /allows 1 active listing/);
    assert.match(second.contract, /IC-SEL-01 CheckEligibility/);

    // the check is a provider of the CAT publish host, and SEL overrides no product service
    assert.ok(providers('IC-CAT-04').some((p) => p.feature === 'PRD-SEL-003'));
    const register = extensionRegister();
    assert.ok(!register.some((e) => e.owner === 'Product.SEL' && /IProductService/.test(e.target ?? '')));
  });

  test('AC-SEL-003-03-01', async () => {
    // "a seller is Approved at tier T1 ... the verification page shows the current tier, what it
    //  allows, what the next tier needs and a button to request an upgrade"
    const t1 = await saveTierAsync({
      name: `Page T1 ${n}`, rank: 51, limits: { maxActiveListings: 10 }, actor: 'admin@example.com',
    });
    const t2 = await saveTierAsync({
      name: `Page T2 ${n}`,
      rank: 52,
      limits: { maxActiveListings: 200 },
      requiredChecks: [IDENTITY_TYPE.taxNumber],
      actor: 'admin@example.com',
    });
    const seller = await sellerAsync('VerificationPage', { tierId: t1.tier.id });
    await submitToQueueAsync({ vendorId: seller.vendor.id });
    await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
    await approveApplicationAsync({ vendorId: seller.vendor.id, approver: 'compliance@example.com' });

    const page = await verificationPageAsync({ vendorId: seller.vendor.id });
    assert.equal(page.ok, true);
    assert.equal(page.tier.name, t1.tier.name);
    assert.deepEqual(page.tier.allows, { maxActiveListings: 10 }, 'what this tier allows');
    assert.equal(page.nextTier.name, t2.tier.name);
    assert.ok(page.toReachNextTier.some((item) => /tax-number/.test(item)), 'what the next tier needs');
    assert.equal(page.canRequestUpgrade, true);
    assert.equal(page.hold.decision, 'WF-ENG');
    assert.ok(Number(t2.tier.rank) > Number(t1.tier.rank));
  });

  test('AC-SEL-003-03-02', async () => {
    // "a seller requests an upgrade or appeals ... a verification request is Open (SM-SEL-02) in
    //  the compliance queue; a decision Granted or Declined with a reason is shown to the seller;
    //  audited (AUD-SEL-001)"
    const t1 = await saveTierAsync({ name: `Req T1 ${n}`, rank: 1, actor: 'admin@example.com' });
    const t2 = await saveTierAsync({ name: `Req T2 ${n}`, rank: 2, actor: 'admin@example.com' });
    const seller = await sellerAsync('Upgrade', { tierId: t1.tier.id });
    await submitToQueueAsync({ vendorId: seller.vendor.id });
    await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
    await approveApplicationAsync({ vendorId: seller.vendor.id, approver: 'compliance@example.com' });

    const requested = await openRequestAsync({
      vendorId: seller.vendor.id,
      type: REQUEST_TYPE.Upgrade,
      targetTierId: t2.tier.id,
      statement: 'we have the export permit now',
      requestedBy: seller.customer.email,
    });
    assert.equal(requested.ok, true, requested.message);
    assert.equal(requested.request.status, REQUEST_STATE.Open);
    assert.equal(requested.inComplianceQueue, true);

    const assigned = await assignRequestAsync({ requestId: requested.request.id, reviewer: 'compliance@example.com' });
    assert.equal(assigned.request.status, REQUEST_STATE.UnderReview);
    const noReason = await decideRequestAsync({ requestId: requested.request.id, decision: 'grant' });
    assert.equal(noReason.ok, false, 'a decision carries its reason');

    const decided = await decideRequestAsync({
      requestId: requested.request.id,
      decision: 'grant',
      reason: 'the permit was checked against the register',
      reviewer: 'compliance@example.com',
      gateways: (await import('@product/mocks')).messageGateways,
    });
    assert.equal(decided.decision, REQUEST_STATE.Granted);
    assert.equal(decided.reasonShownToSeller, 'the permit was checked against the register');
    const application = await applicationForVendorAsync(seller.vendor.id);
    assert.equal(Number(application.tierId), Number(t2.tier.id), 'the tier moved');
    const trail = await auditTrailAsync({ entity: 'VerificationRequest', entityId: requested.request.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-001' && e.after?.status === REQUEST_STATE.Granted));
    const sent = await deliveriesAsync();
    assert.ok(sent.some((d) => d.event === 'Sel.Core.VerificationDecided'));
    assert.ok(SM_SEL_02.some((t) => t.to.includes(REQUEST_STATE.Granted)));
  });

  test('AC-SEL-003-03-03', async () => {
    // "a reviewer decided the original case ... the appeal of that case cannot be assigned to the
    //  same reviewer (BR-SEL-003)"
    const seller = await sellerAsync('Appeal');
    await submitToQueueAsync({ vendorId: seller.vendor.id });
    await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
    await rejectApplicationAsync({
      vendorId: seller.vendor.id, reason: 'the documents did not match', approver: 'compliance@example.com',
    });

    const appeal = await openRequestAsync({
      vendorId: seller.vendor.id,
      type: REQUEST_TYPE.Appeal,
      statement: 'the registration number was mistyped',
      requestedBy: seller.customer.email,
    });
    assert.equal(appeal.request.originalDecidedBy, 'compliance@example.com');
    const same = await assignRequestAsync({ requestId: appeal.request.id, reviewer: 'compliance@example.com' });
    assert.equal(same.ok, false);
    assert.equal(same.rule, 'BR-SEL-003');
    assert.match(same.reason, /not decided by the reviewer who made the decision appealed/);

    const other = await assignRequestAsync({ requestId: appeal.request.id, reviewer: 'admin@example.com' });
    assert.equal(other.ok, true, 'someone else may take it');
    const declined = await decideRequestAsync({
      requestId: appeal.request.id,
      decision: 'decline',
      reason: 'the register shows the same mismatch',
      reviewer: 'admin@example.com',
    });
    assert.equal(declined.decision, REQUEST_STATE.Declined);
  });

  test('AC-SEL-003-04-01', async () => {
    // "a seller-verification moderation queue is configured in ADM-006 with an assignment rule ...
    //  SEL submits it through IC-ADM-03 with object type SellerApplication, the seller type and
    //  tier; ADM-006 places it in the matching queue and assigns it by the rule; unassigned items
    //  stay in the shared queue"
    const queue = await repository('ModerationQueue').getOneAsync((q) => q.objectType === 'SellerApplication');
    assert.ok(queue, 'the seller-application queue is configured');
    assert.equal(queue.assignmentRule, 'by-seller-tier');
    const tier = await saveTierAsync({ name: 'gold', rank: 3, actor: 'admin@example.com' });
    const type = await saveSellerTypeAsync({ name: `Gold trader ${n}`, defaultTierId: tier.tier.id, actor: 'admin@example.com' });
    const seller = await sellerAsync('Queued', { sellerTypeId: type.sellerType.id });
    const submitted = await submitToQueueAsync({ vendorId: seller.vendor.id });
    assert.equal(submitted.ok, true);
    assert.equal(submitted.queueCode, queue.code, 'ADM placed it in the matching queue');
    assert.equal(submitted.assignmentRule, 'by-seller-tier');
    const item = await itemAsync(submitted.approvalItemId);
    assert.equal(item.sellerTier, 'gold', 'the tier SEL submitted');
    assert.equal(item.sellerType, type.sellerType.name);
    assert.ok(item.assigneeEmail, 'and the rule assigned it');

    const view = await verificationViewAsync({});
    assert.ok(view.applications.some((a) => Number(a.vendorId) === Number(seller.vendor.id)));
    assert.equal(view.hold.decision, WORKFLOW_HOLD.decision);
  });
});

/* ============================================= PRD-SEL-004 the checks ================= */

describe('PRD-SEL-004 checking a seller against official sources', () => {
  test('AC-SEL-004-01-01', async () => {
    // "an IAM-020 adapter supports the country and identity type, and the tier requires the check
    //  ... when the application reaches Under Review, SEL calls IC-IAM-02 Verify and stores the
    //  result with the adapter reference, matched fields and time"
    const tier = await saveTierAsync({
      name: `Checked ${n}`, rank: 1, requiredChecks: [IDENTITY_TYPE.nationalId], actor: 'admin@example.com',
    });
    const seller = await sellerAsync('Checked', { tierId: tier.tier.id });
    await repository('Vendor').updateAsync({
      ...await repository('Vendor').getByIdAsync(Number(seller.vendor.id)), country: 'MW',
    });
    await submitToQueueAsync({ vendorId: seller.vendor.id });
    const taken = await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
    assert.equal(taken.ok, true);
    assert.ok(taken.checks.checks.some((c) => c.identityType === IDENTITY_TYPE.nationalId),
      'the checks the tier asks for run when the application reaches review');

    const stored = await checksForAsync(seller.vendor.id);
    const check = stored.find((c) => c.identityType === IDENTITY_TYPE.nationalId);
    assert.ok(check, 'the result is stored against the seller');
    assert.ok(Object.values(CHECK_RESULT).includes(check.result));
    assert.ok(check.checkedOnUtc, 'with the time');
    assert.equal(check.country, 'MW');
    const view = await checksViewAsync({ vendorId: seller.vendor.id });
    assert.match(view.owner, /PRD-IAM-020 owns the adapters/);
    assert.equal(view.capabilities.contract, 'IC-IAM-02 GetCapabilities');
  });

  test('AC-SEL-004-01-02', async () => {
    // "the result is NotVerified ... approval is blocked until a second authorised user records an
    //  override reason or the seller corrects the data and the check is re-run (BR-SEL-007)"
    const tier = await saveTierAsync({
      name: `NotVerified ${n}`, rank: 1, requiredChecks: [IDENTITY_TYPE.nationalId], actor: 'admin@example.com',
    });
    const seller = await sellerAsync('NotVerified', { tierId: tier.tier.id });
    const check = await repository('IdentityCheckResult').insertAsync({
      vendorId: seller.vendor.id,
      identityType: IDENTITY_TYPE.nationalId,
      country: 'MW',
      result: CHECK_RESULT.NotVerified,
      requestedBy: 'compliance@example.com',
      checkedOnUtc: new Date().toISOString(),
      storeId: 1,
    });
    const blocked = await approvalBlockersAsync({ vendorId: seller.vendor.id });
    assert.ok(blocked.unmet.some((u) => /not verified/.test(u)), 'the approval is blocked');

    const sameUser = await overrideCheckAsync({
      checkId: check.id, reason: 'I looked at the papers myself', by: 'compliance@example.com',
    });
    assert.equal(sameUser.ok, false);
    assert.equal(sameUser.rule, 'BR-SEL-007');
    const noReason = await overrideCheckAsync({ checkId: check.id, by: 'admin@example.com' });
    assert.equal(noReason.ok, false);

    const overridden = await overrideCheckAsync({
      checkId: check.id,
      reason: 'the register is out of date; the certified copy was seen',
      by: 'admin@example.com',
    });
    assert.equal(overridden.ok, true);
    assert.equal(overridden.overriddenBy, 'admin@example.com');
    const after = await approvalBlockersAsync({ vendorId: seller.vendor.id });
    assert.ok(!after.unmet.some((u) => /not verified/.test(u)), 'and then the approval may go on');
    const trail = await auditTrailAsync({ entity: 'IdentityCheckResult', entityId: check.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-012' && e.after?.overrideBy === 'admin@example.com'));
  });

  test('AC-SEL-004-01-03', async () => {
    // "the adapter returns Unavailable or times out ... the application stays Under Review with the
    //  check marked Unavailable and is retried by the scheduled task; a reviewer may decide
    //  manually with a reason"
    const tier = await saveTierAsync({
      name: `Unavailable ${n}`, rank: 1, requiredChecks: [IDENTITY_TYPE.nationalId], actor: 'admin@example.com',
    });
    const seller = await sellerAsync('Unavailable', { tierId: tier.tier.id });
    await repository('Vendor').updateAsync({
      ...await repository('Vendor').getByIdAsync(Number(seller.vendor.id)), country: 'MW',
    });
    const failing = {
      verifyAsync: async () => { throw new Error('the registry did not answer'); },
    };
    const run = await runCheckAsync({
      vendorId: seller.vendor.id,
      identityType: IDENTITY_TYPE.nationalId,
      identifier: 'MW-99114',
      requestedBy: 'compliance@example.com',
      adapter: failing,
    });
    assert.equal(run.result, CHECK_RESULT.Unavailable);
    const blocked = await approvalBlockersAsync({ vendorId: seller.vendor.id });
    assert.ok(blocked.unmet.some((u) => /could not be answered/.test(u)));

    const retried = await retryUnavailableTaskAsync({ adapter: mockRegistry['Identity.Registry'] });
    assert.ok(retried.retried.length >= 1, 'the task tries again');
    assert.equal(retried.reviewerMayDecideManually, true);
    const after = await approvalBlockersAsync({ vendorId: seller.vendor.id });
    assert.ok(!after.unmet.some((u) => /could not be answered/.test(u)), 'and the retry settled it');
  });

  test('AC-SEL-004-02-01', async () => {
    // "GetCapabilities reports mobile-money KYC support for the seller's provider ... SEL calls
    //  Verify with identity type mobile number; the registered name returned is compared with the
    //  seller or owner name and the result is stored as above"
    const seller = await sellerAsync('MobileMoney');
    await repository('Vendor').updateAsync({
      ...await repository('Vendor').getByIdAsync(Number(seller.vendor.id)), country: 'MW',
    });
    const run = await runMobileMoneyCheckAsync({
      vendorId: seller.vendor.id,
      mobileNumber: '+265991234567',
      ownerName: 'Seller Owner',
      requestedBy: seller.customer.email,
      adapter: mockRegistry['Identity.Registry'],
    });
    assert.equal(run.ok, true, run.message);
    assert.equal(run.mobileMoneyKycSupported, true, 'Malawi has a mobile-money adapter');
    assert.equal(run.nameComparedWith, 'Seller Owner');
    const stored = (await checksForAsync(seller.vendor.id))
      .find((c) => c.identityType === IDENTITY_TYPE.mobileNumber);
    assert.ok(stored, 'the result is stored like any other check');
    assert.equal(stored.nameComparedWith, 'Seller Owner');
  });

  test('AC-SEL-004-02-02', async () => {
    // "no adapter reports mobile-money KYC support for the provider ... the check is recorded as
    //  NotAvailable and document verification (SEL-002) applies instead"
    const seller = await sellerAsync('NoMobileKyc');
    await repository('Vendor').updateAsync({
      ...await repository('Vendor').getByIdAsync(Number(seller.vendor.id)), country: 'KE',
    });
    const run = await runMobileMoneyCheckAsync({
      vendorId: seller.vendor.id,
      mobileNumber: '+254700111222',
      requestedBy: seller.customer.email,
      adapter: mockRegistry['Identity.Registry'],
    });
    assert.equal(run.result, CHECK_RESULT.NotAvailable, 'Kenya has no mobile-money adapter configured');
    assert.equal(run.documentVerificationApplies, true);
    const stored = (await checksForAsync(seller.vendor.id))
      .find((c) => c.identityType === IDENTITY_TYPE.mobileNumber);
    assert.equal(stored.result, CHECK_RESULT.NotAvailable);
    const trail = await auditTrailAsync({ entity: 'IdentityCheckResult', entityId: stored.id });
    assert.ok(trail.some((e) => /document verification applies instead/.test(e.note ?? '')));
  });

  test('AC-SEL-004-01-04', async () => {
    // "the result is Inconclusive ... the check is shown as needing manual review; approval is
    //  blocked until a user records an outcome Confirmed or NotConfirmed with a reason and an
    //  evidence reference; Confirmed satisfies the check; NotConfirmed is treated as NotVerified"
    const tier = await saveTierAsync({
      name: `Inconclusive ${n}`, rank: 1, requiredChecks: [IDENTITY_TYPE.taxNumber], actor: 'admin@example.com',
    });
    const seller = await sellerAsync('Inconclusive', { tierId: tier.tier.id });
    const check = await repository('IdentityCheckResult').insertAsync({
      vendorId: seller.vendor.id,
      identityType: IDENTITY_TYPE.taxNumber,
      country: 'MW',
      result: CHECK_RESULT.Inconclusive,
      requestedBy: 'compliance@example.com',
      checkedOnUtc: new Date().toISOString(),
      storeId: 1,
    });
    const blocked = await approvalBlockersAsync({ vendorId: seller.vendor.id });
    assert.ok(blocked.unmet.some((u) => /inconclusive and needs a manual review/.test(u)));

    const noEvidence = await recordManualReviewAsync({
      checkId: check.id, outcome: MANUAL_OUTCOME.Confirmed, reason: 'the papers were seen',
    });
    assert.equal(noEvidence.ok, false);
    assert.equal(noEvidence.evidenceRequired, true);

    const confirmed = await recordManualReviewAsync({
      checkId: check.id,
      outcome: MANUAL_OUTCOME.Confirmed,
      reason: 'the tax certificate was checked against the paper copy',
      evidenceReference: 'case file 2026-0091',
      reviewer: 'compliance@example.com',
    });
    assert.equal(confirmed.ok, true);
    assert.equal(confirmed.satisfiesCheck, true);
    assert.equal(confirmed.decision, 'ONE-RECORD');
    const after = await approvalBlockersAsync({ vendorId: seller.vendor.id });
    assert.ok(!after.unmet.some((u) => /inconclusive/.test(u)), 'Confirmed satisfies the check');

    // NotConfirmed is treated as NotVerified, so it needs the override of a second person
    const other = await repository('IdentityCheckResult').insertAsync({
      vendorId: seller.vendor.id,
      identityType: IDENTITY_TYPE.businessRegistration,
      country: 'MW',
      result: CHECK_RESULT.Inconclusive,
      requestedBy: 'compliance@example.com',
      checkedOnUtc: new Date().toISOString(),
      storeId: 1,
    });
    const notConfirmed = await recordManualReviewAsync({
      checkId: other.id,
      outcome: MANUAL_OUTCOME.NotConfirmed,
      reason: 'the register shows another holder',
      evidenceReference: 'case file 2026-0092',
      reviewer: 'compliance@example.com',
    });
    assert.equal(notConfirmed.treatedAsNotVerified, true);
    const override = await overrideCheckAsync({
      checkId: other.id, reason: 'the seller supplied the deed', by: 'admin@example.com',
    });
    assert.equal(override.ok, true, 'and the override rule applies to it');
  });
});

/* ============================================= PRD-SEL-005 the payout accounts ======== */

describe('PRD-SEL-005 where the seller is paid', () => {
  /** An approved seller, which is what SM-SEL-04 needs before an account can be added. */
  async function approvedSellerAsync(label) {
    const seller = await sellerAsync(label);
    await submitToQueueAsync({ vendorId: seller.vendor.id });
    await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
    const approved = await approveApplicationAsync({
      vendorId: seller.vendor.id, approver: 'compliance@example.com',
    });
    assert.equal(approved.ok, true, approved.moduleError ?? 'the seller is approved');
    return seller;
  }

  test('AC-SEL-005-01-01', async () => {
    // "the seller is Approved ... the account is saved with status PendingVerification; the
    //  identifier is stored encrypted and shown masked (BR-SEL-008)"
    const pending = await sellerAsync('NotApprovedYet');
    const tooEarly = await addAccountAsync({
      vendorId: pending.vendor.id,
      type: ACCOUNT_TYPE.MobileMoney,
      provider: 'TNM Mpamba',
      accountIdentifier: '265991234567',
      accountName: 'Seller Owner',
    });
    assert.equal(tooEarly.ok, false, 'an account is added once the seller is approved');

    const seller = await approvedSellerAsync('Payout');
    const added = await addAccountAsync({
      vendorId: seller.vendor.id,
      type: ACCOUNT_TYPE.MobileMoney,
      provider: 'TNM Mpamba',
      accountIdentifier: '265991234567',
      accountName: 'Seller Owner',
      actor: seller.customer.email,
    });
    assert.equal(added.ok, true, added.message);
    assert.equal(added.account.status, ACCOUNT_STATE.PendingVerification);
    assert.match(added.account.accountIdentifier, /^\*+4567$/, 'shown masked');
    assert.equal(added.exportedInPacks, false);
    assert.equal(added.rule, 'BR-SEL-008');
    const stored = await repository('SellerPayoutAccount').getByIdAsync(Number(added.account.id));
    assert.ok(String(stored.accountIdentifier).startsWith('enc:'), 'and stored encrypted');
    assert.equal(/265991234567/.test(JSON.stringify(added)), false, 'the number is never in the answer');
    const trail = await auditTrailAsync({ entity: 'SellerPayoutAccount', entityId: added.account.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-003' && /\*+4567/.test(e.after?.accountIdentifier ?? '')));
    assert.ok(SM_SEL_04.some((t) => t.to === ACCOUNT_STATE.PendingVerification));
  });

  test('AC-SEL-005-01-02', async () => {
    // "the seller has two Verified accounts ... when the seller marks one as default, then
    //  settlements are paid to the default account; only one account is default at a time"
    const seller = await approvedSellerAsync('TwoAccounts');
    const first = await addAccountAsync({
      vendorId: seller.vendor.id,
      type: ACCOUNT_TYPE.MobileMoney,
      provider: 'TNM Mpamba',
      accountIdentifier: '265991111111',
      accountName: 'Seller Owner',
    });
    const second = await addAccountAsync({
      vendorId: seller.vendor.id,
      type: ACCOUNT_TYPE.Bank,
      bank: 'National Bank of Malawi',
      branch: 'Lilongwe',
      accountIdentifier: '1002003004',
      accountName: 'Seller Owner',
    });
    assert.equal(first.account.isDefault, true, 'the first account is the default by itself');
    assert.equal(second.account.isDefault, false);

    const notVerified = await setDefaultAsync({ accountId: second.account.id });
    assert.equal(notVerified.ok, false, 'only a verified account can be the default');

    await verifyPayoutAccountAsync({
      accountId: second.account.id,
      method: VERIFICATION_METHOD.FinanceConfirmation,
      evidenceReference: 'bank letter 55-21',
      actor: 'finance@example.com',
    });
    const madeDefault = await setDefaultAsync({ accountId: second.account.id, actor: seller.customer.email });
    assert.equal(madeDefault.ok, true, madeDefault.message);
    assert.equal(madeDefault.settlementsPaidHere, true);
    const accounts = await accountsAsync({ vendorId: seller.vendor.id });
    assert.equal(accounts.filter((a) => a.isDefault).length, 1, 'only one is the default');
    assert.equal(Number(accounts.find((a) => a.isDefault).id), Number(second.account.id));
  });

  test('AC-SEL-005-02-01', async () => {
    // "the configured verification method completes with success ... the account becomes Verified
    //  with the method and time recorded; on failure it becomes Failed with the reason"
    const seller = await approvedSellerAsync('Verify');
    const account = await addAccountAsync({
      vendorId: seller.vendor.id,
      type: ACCOUNT_TYPE.MobileMoney,
      provider: 'TNM Mpamba',
      accountIdentifier: '265992222222',
      accountName: 'Seller Owner',
    });
    const noEvidence = await verifyPayoutAccountAsync({
      accountId: account.account.id, method: VERIFICATION_METHOD.FinanceConfirmation,
    });
    assert.equal(noEvidence.ok, false);
    assert.equal(noEvidence.evidenceRequired, true);

    const verified = await verifyPayoutAccountAsync({
      accountId: account.account.id,
      method: VERIFICATION_METHOD.FinanceConfirmation,
      evidenceReference: 'the seller showed the handset',
      actor: 'finance@example.com',
    });
    assert.equal(verified.status, ACCOUNT_STATE.Verified);
    assert.equal(verified.method, VERIFICATION_METHOD.FinanceConfirmation);
    assert.equal(verified.reference, 'the seller showed the handset');
    assert.ok(verified.recordedAt, 'with the time recorded');

    // and a failure carries its reason
    const other = await addAccountAsync({
      vendorId: seller.vendor.id,
      type: ACCOUNT_TYPE.Bank,
      bank: 'National Bank of Malawi',
      accountIdentifier: '9009009009',
      accountName: 'Someone Else',
    });
    await registerBankCheckAsync({ 9009009009: { result: 'Mismatch' } });
    const failed = await verifyPayoutAccountAsync({
      accountId: other.account.id, method: VERIFICATION_METHOD.BankCheck, actor: 'finance@example.com',
    });
    assert.equal(failed.status, ACCOUNT_STATE.Failed);
    assert.match(failed.reason, /does not match/);
  });

  test('AC-SEL-005-02-02', async () => {
    // "a bank payout account is PendingVerification and the method is bank check ... Match sets it
    //  Verified and Mismatch sets it Failed, each with the bank reference; NotSupported or
    //  Unavailable leaves it PendingVerification and the next method applies; INT-008 changes no
    //  account state itself"
    const seller = await approvedSellerAsync('BankCheck');
    const account = await addAccountAsync({
      vendorId: seller.vendor.id,
      type: ACCOUNT_TYPE.Bank,
      bank: 'National Bank of Malawi',
      branch: 'Blantyre',
      accountIdentifier: '4004004004',
      accountName: 'Seller Owner',
    });
    await registerBankCheckAsync({ 4004004004: { result: 'Unavailable' } });
    const unavailable = await verifyPayoutAccountAsync({
      accountId: account.account.id, method: VERIFICATION_METHOD.BankCheck, actor: 'finance@example.com',
    });
    assert.equal(unavailable.stillPending, true);
    assert.equal(unavailable.status, ACCOUNT_STATE.PendingVerification);
    assert.equal(unavailable.nextMethod, VERIFICATION_METHOD.FinanceConfirmation);
    assert.equal(unavailable.intChangedNoState, true);

    await registerBankCheckAsync({ 4004004004: { result: 'Match' } });
    const verified = await verifyPayoutAccountAsync({
      accountId: account.account.id, method: VERIFICATION_METHOD.BankCheck, actor: 'finance@example.com',
    });
    assert.equal(verified.status, ACCOUNT_STATE.Verified);
    assert.match(String(verified.reference), /^VER-/, 'with the bank reference');
    assert.equal(verified.method, VERIFICATION_METHOD.BankCheck);
  });

  test('AC-SEL-005-03-01', async () => {
    // "an account is Verified ... when the seller changes its details, then a change record is
    //  created, the account becomes ChangePending and SEL submits an approval item to ADM-006;
    //  payouts continue to the current details; the owner is notified"
    const seller = await approvedSellerAsync('Change');
    const account = await addAccountAsync({
      vendorId: seller.vendor.id,
      type: ACCOUNT_TYPE.MobileMoney,
      provider: 'TNM Mpamba',
      accountIdentifier: '265993333333',
      accountName: 'Seller Owner',
    });
    await verifyPayoutAccountAsync({
      accountId: account.account.id,
      method: VERIFICATION_METHOD.FinanceConfirmation,
      evidenceReference: 'seen',
      actor: 'finance@example.com',
    });
    const requested = await requestChangeAsync({
      accountId: account.account.id,
      newDetails: { accountIdentifier: '265994444444', accountName: 'Seller Owner' },
      requestedBy: seller.customer.email,
      gateways: (await import('@product/mocks')).messageGateways,
    });
    assert.equal(requested.ok, true, requested.message);
    assert.equal(requested.account.status, ACCOUNT_STATE.ChangePending);
    assert.ok(requested.approvalItemId, 'an ADM-006 item was raised');
    assert.equal(requested.contract, 'IC-ADM-03 Submit');
    assert.equal(requested.payoutsContinueToCurrentDetails, true);
    const stored = await repository('SellerPayoutAccount').getByIdAsync(Number(account.account.id));
    assert.match(maskIdentifier(stored.accountIdentifier), /3333$/, 'the current details are still the old ones');
    const sent = await deliveriesAsync();
    assert.ok(sent.some((d) => d.event === 'Sel.PayoutAccountChangePending.SellerNotification'));
  });

  test('AC-SEL-005-03-02', async () => {
    // "a finance user who did not request it approves the ADM-006 item and ADM-006 calls the SEL
    //  OnApproved callback ... the new details become active and the account Verified; audited with
    //  old and new values and the approval item reference"
    const seller = await approvedSellerAsync('ChangeApprove');
    const account = await addAccountAsync({
      vendorId: seller.vendor.id,
      type: ACCOUNT_TYPE.MobileMoney,
      provider: 'TNM Mpamba',
      accountIdentifier: '265995555555',
      accountName: 'Seller Owner',
    });
    await verifyPayoutAccountAsync({
      accountId: account.account.id,
      method: VERIFICATION_METHOD.FinanceConfirmation,
      evidenceReference: 'seen',
      actor: 'finance@example.com',
    });
    const requested = await requestChangeAsync({
      accountId: account.account.id,
      newDetails: { accountIdentifier: '265996666666' },
      requestedBy: seller.customer.email,
    });
    const finance = await repository('Customer').getOneAsync((c) => c.email === 'finance@example.com');
    const first = await decideAsync({ itemId: requested.approvalItemId, decision: 'approve', customer: finance });
    assert.equal(first.ok, true, first.message);
    // the chain has two steps, so the second approver finishes it
    let decided = first;
    if (first.item.status !== 'Approved') {
      const compliance = await repository('Customer').getOneAsync((c) => c.email === 'compliance@example.com');
      decided = await decideAsync({ itemId: requested.approvalItemId, decision: 'approve', customer: compliance });
    }
    assert.equal(decided.item.status, 'Approved');
    assert.equal(decided.moduleCallback.result.applied, true, 'SEL applied the change');
    const after = await repository('SellerPayoutAccount').getByIdAsync(Number(account.account.id));
    assert.equal(after.status, ACCOUNT_STATE.Verified);
    assert.match(maskIdentifier(after.accountIdentifier), /6666$/, 'the new details are active');
    const trail = await auditTrailAsync({ entity: 'PayoutAccountChange', entityId: requested.change.id });
    const entry = trail.find((e) => e.event === 'AUD-SEL-003' && e.after?.approvedBy);
    assert.match(entry.before.accountIdentifier, /5555$/);
    assert.match(entry.after.accountIdentifier, /6666$/);
    assert.ok(entry.after.approvalItemId, 'with the approval item reference');
  });

  test('AC-SEL-005-03-03', async () => {
    // "the requester or a seller staff user tries to approve it, or the OnApproved callback names
    //  the requester as approver ... approval is refused with Sel.SelfApprovalNotAllowed; SEL keeps
    //  the change ChangePending and returns a module error"
    const seller = await approvedSellerAsync('SelfApproval');
    const account = await addAccountAsync({
      vendorId: seller.vendor.id,
      type: ACCOUNT_TYPE.MobileMoney,
      provider: 'TNM Mpamba',
      accountIdentifier: '265997777777',
      accountName: 'Seller Owner',
    });
    await verifyPayoutAccountAsync({
      accountId: account.account.id,
      method: VERIFICATION_METHOD.FinanceConfirmation,
      evidenceReference: 'seen',
      actor: 'finance@example.com',
    });
    const requested = await requestChangeAsync({
      accountId: account.account.id,
      newDetails: { accountIdentifier: '265998888888' },
      requestedBy: 'finance@example.com',
    });
    // the callback itself refuses the requester, whatever route the decision came by
    const refused = await applyChangeAsync({
      changeId: requested.change.id, approver: 'finance@example.com',
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.applied, false);
    assert.equal(refused.messageKey, 'Sel.SelfApprovalNotAllowed');
    assert.equal(refused.changeStaysPending, true);
    assert.match(refused.moduleError, /Sel.SelfApprovalNotAllowed/);
    assert.equal(refused.rule, 'BR-SEL-007');
    const stillPending = await repository('PayoutAccountChange').getByIdAsync(Number(requested.change.id));
    assert.equal(stillPending.status, 'PendingApproval');

    // a user linked to the seller is refused too
    const linked = await applyChangeAsync({
      changeId: requested.change.id, approver: seller.customer.email,
    });
    assert.equal(linked.applied, false);
    assert.equal(linked.messageKey, 'Sel.SelfApprovalNotAllowed');

    // and ADM refuses the requester before it even records a decision
    const financeUser = await repository('Customer').getOneAsync((c) => c.email === 'finance@example.com');
    const byAdm = await decideAsync({
      itemId: requested.approvalItemId, decision: 'approve', customer: financeUser,
    });
    assert.equal(byAdm.ok, false);
    assert.ok(['Adm.ApproveOwnItem', 'Adm.DecisionBlocked'].includes(byAdm.messageKey));
  });

  test('AC-SEL-005-03-04', async () => {
    // "finance staff reject the ADM-006 item with a reason ... the old details stay active, the
    //  account returns to Verified, the seller sees the reason; audited (AUD-SEL-003)"
    const seller = await approvedSellerAsync('ChangeReject');
    const account = await addAccountAsync({
      vendorId: seller.vendor.id,
      type: ACCOUNT_TYPE.MobileMoney,
      provider: 'TNM Mpamba',
      accountIdentifier: '265999999999',
      accountName: 'Seller Owner',
    });
    await verifyPayoutAccountAsync({
      accountId: account.account.id,
      method: VERIFICATION_METHOD.FinanceConfirmation,
      evidenceReference: 'seen',
      actor: 'finance@example.com',
    });
    const requested = await requestChangeAsync({
      accountId: account.account.id,
      newDetails: { accountIdentifier: '265990000000' },
      requestedBy: seller.customer.email,
    });
    const rejected = await rejectChangeAsync({
      changeId: requested.change.id,
      reason: 'the new number is registered to someone else',
      approver: 'finance@example.com',
      gateways: (await import('@product/mocks')).messageGateways,
    });
    assert.equal(rejected.ok, true);
    assert.equal(rejected.oldDetailsStay, true);
    assert.equal(rejected.account.status, ACCOUNT_STATE.Verified);
    assert.match(rejected.account.accountIdentifier, /9999$/, 'the old number is still the one');
    assert.equal(rejected.reasonShownToSeller, 'the new number is registered to someone else');
    const trail = await auditTrailAsync({ entity: 'PayoutAccountChange', entityId: requested.change.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-003' && e.after?.oldDetailsKept === true));
    const sent = await deliveriesAsync();
    assert.ok(sent.some((d) => d.event === 'Sel.Core.PayoutAccountChangeDecided'));

    // the whole picture, with every identifier masked unless the viewer approves changes
    const view = await payoutAccountsViewAsync({ vendorId: seller.vendor.id });
    assert.equal(view.identifiersMasked, true);
    assert.ok(view.accounts.every((a) => /^\*+\d{4}$/.test(a.accountIdentifier)));
    const removed = await removeAccountAsync({ accountId: account.account.id, actor: seller.customer.email });
    assert.equal(removed.account.status, ACCOUNT_STATE.Inactive);
  });
});
