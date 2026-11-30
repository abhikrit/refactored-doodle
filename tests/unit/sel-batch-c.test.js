// Batch C of PRD-SEL, being on the platform: PRD-SEL-007 the marketplace rules (7 ACs),
// PRD-SEL-008 the dashboard and onboarding checklist (3), PRD-SEL-009 the seller's own staff (5),
// PRD-SEL-010 the seller's type (2), PRD-SEL-018 locations and fulfilment opt-in (4),
// PRD-SEL-019 vacation (5) and PRD-SEL-024 blacklisting (5). One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { extensionRegister, runActionFilters } from '../../packages/server/src/core/providers.js';
import { itemWarningsAsync } from '../../packages/server/src/plugins/product-chk/services/validation.js';
import {
  pauseReasonsAsync, setPublishedAsync, submitForReviewAsync, canVendorAddProductsAsync,
  vendorProductLimitAsync, vendorListingStateAsync,
} from '../../packages/server/src/plugins/product-cat/services/listing-lifecycle.js';
import {
  applyAsync, applicationForVendorAsync, activationGateAsync, APPLICATION_STATE,
  saveVendorAttributeAsync,
} from '../../packages/server/src/plugins/product-sel/services/applications.js';
import {
  saveDocumentTypeAsync, requirementsAsync, uploadAsync, reviewAsync, runExpiryTaskAsync,
} from '../../packages/server/src/plugins/product-sel/services/documents.js';
import {
  saveTierAsync, saveSellerTypeAsync, assignTypeAndTierAsync, submitToQueueAsync,
  takeForReviewAsync, approveApplicationAsync, suspendAsync, reinstateAsync,
} from '../../packages/server/src/plugins/product-sel/services/verification.js';
import {
  addAccountAsync, verifyPayoutAccountAsync, VERIFICATION_METHOD, ACCOUNT_TYPE,
} from '../../packages/server/src/plugins/product-sel/services/payout-accounts.js';
import {
  saveRuleAsync, publishRulesAsync, ruleSummaryAsync, checkRulesAsync, violationsReportAsync,
  publishedVersionAsync, RULE_TYPE,
} from '../../packages/server/src/plugins/product-sel/services/rules.js';
import {
  checklistAsync, dashboardWidgetAsync, classifySellerAsync, typeEffectsAsync,
} from '../../packages/server/src/plugins/product-sel/services/dashboard.js';
import {
  saveProfileAsync, inviteStaffAsync, acceptInvitationAsync, removeStaffAsync, staffGateAsync,
  validateVendorAsync, staffPageAsync, membersAsync, STAFF_ACTION, MEMBER_STATE, ACTION_OF_TARGET,
} from '../../packages/server/src/plugins/product-sel/services/staff.js';
import {
  addLocationAsync, deactivateLocationAsync, saveFulfilmentServiceAsync, availableServicesAsync,
  optInAsync, clientFulfilledAsync, locationsPageAsync, LOCATION_TYPE, PREFERENCE,
} from '../../packages/server/src/plugins/product-sel/services/locations.js';
import {
  scheduleAsync, endAsync, runVacationTaskAsync, vacationNoticeAsync, vacationPageAsync,
  currentVacationAsync, VACATION_STATE, SM_SEL_10,
} from '../../packages/server/src/plugins/product-sel/services/vacation.js';
import {
  blacklistAsync, applicationBlockCheckAsync, flagSellerActionAsync, openSellerAppealAsync,
  decideSellerAppealAsync, blacklistStateAsync, linkedIdentifiersAsync,
} from '../../packages/server/src/plugins/product-sel/services/blacklist.js';
import {
  addEntryAsync, expireEntriesTaskAsync, appealsAsync, entriesAsync, SUBJECT_TYPE, LIST_TYPE,
  SCOPE, ENTRY_STATE, APPEAL_STATE, SUBJECT_TYPE_ON_SCREEN,
} from '../../packages/server/src/plugins/product-sel/services/lists.js';
import { mockRegistry, messageGateways } from '@product/mocks';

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
/** An applicant with its documents accepted and its terms accepted. */
async function sellerAsync(label, { documentsAccepted = true } = {}) {
  n += 1;
  const customer = await createCustomerAsync({
    email: `selc-${n}@example.com`, firstName: 'Seller', lastName: 'Owner', roles: ['Registered'], phone: `+2659946${1000 + n}`,
  });
  const applied = await withMarketplaceAsync(async () => applyAsync({
    customer, name: `${label} Ltd ${n}`, termsAccepted: true,
  }));
  assert.equal(applied.ok, true, applied.message ?? JSON.stringify(applied.warnings ?? []));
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
      await reviewAsync({ documentId: uploaded.document.id, decision: 'accept', actor: 'compliance@example.com' });
    }
  }
  return {
    customer: await repository('Customer').getByIdAsync(Number(customer.id)),
    vendor: applied.vendor,
    application: applied.application,
  };
}

/** A seller that is selling: approved through the queue, as the screens do it. */
async function approvedSellerAsync(label, options = {}) {
  const seller = await sellerAsync(label, options);
  await submitToQueueAsync({ vendorId: seller.vendor.id });
  await takeForReviewAsync({ vendorId: seller.vendor.id, reviewer: 'compliance@example.com' });
  const approved = await approveApplicationAsync({
    vendorId: seller.vendor.id, approver: 'compliance@example.com',
  });
  assert.equal(approved.ok, true, approved.moduleError ?? approved.message);
  return seller;
}

/** A published listing of that seller, with as many pictures as asked for. */
async function listingAsync({
  vendorId, name, categoryId = null, pictures = 0, published = true,
}) {
  const product = await repository('Product').insertAsync({
    name, vendorId: Number(vendorId), published, deleted: false, storeId: 1, price: 100,
  });
  if (categoryId) {
    await repository('ProductCategory').insertAsync({
      productId: product.id, categoryId: Number(categoryId), displayOrder: 1,
    });
  }
  for (let i = 0; i < pictures; i += 1) {
    await repository('ProductPicture').insertAsync({
      productId: product.id, pictureId: 1000 + i, displayOrder: i,
    });
  }
  return product;
}

/** The rules are shop-wide, so a test that is about one rule switches the others off first. */
async function deactivateRulesAsync() {
  for (const rule of await repository('MarketplaceRule').getAllAsync(() => true)) {
    if (rule.isActive !== true) continue;
    await saveRuleAsync({
      id: rule.id,
      type: rule.type,
      parameters: rule.parameters,
      scope: rule.scope,
      isActive: false,
      actor: 'admin@example.com',
    });
  }
}

async function onlyRuleAsync({ type, parameters, scope = {} }) {
  await deactivateRulesAsync();
  const saved = await saveRuleAsync({
    type, parameters, scope, actor: 'admin@example.com',
  });
  assert.equal(saved.ok, true, saved.message);
  const published = await publishRulesAsync({ actor: 'admin@example.com' });
  assert.equal(published.ok, true);
  return { rule: saved.rule, version: published.version, published };
}

/* ======================================================= PRD-SEL-007 the rules ======== */

describe('PRD-SEL-007 what may be sold, and by whom', () => {
  test('AC-SEL-007-01-01', async () => {
    // "the rules are saved and published ... the SEL rules are versioned (BR-SEL-009) and the rule
    //  summary page shows the published SEL version together with the current CAT-021 prohibited
    //  list and the CAT-002 mandatory fields; audited (AUD-SEL-005)"
    const type = await saveSellerTypeAsync({ name: `Maker ${n}`, actor: 'admin@example.com' });
    const pictures = await saveRuleAsync({
      type: RULE_TYPE.MinimumPictures, parameters: { minimum: 2 }, actor: 'admin@example.com',
    });
    assert.equal(pictures.ok, true, pictures.message);
    assert.equal(pictures.published, false, 'a saved rule applies once the rules are published');
    const category = await repository('Category').insertAsync({
      name: `Makers only ${n}`, parentCategoryId: 0, published: true, restrictFromVendors: false,
    });
    await saveRuleAsync({
      type: RULE_TYPE.SellerTypeAllowedPerCategory,
      parameters: { sellerTypeIds: [type.sellerType.id] },
      scope: { categoryIds: [category.id] },
      actor: 'admin@example.com',
    });
    await saveRuleAsync({
      type: RULE_TYPE.TierListingLimit, parameters: { maxActiveListings: 50 }, actor: 'admin@example.com',
    });
    const refused = await saveRuleAsync({ type: 'WhateverWeLike', actor: 'admin@example.com' });
    assert.equal(refused.ok, false, 'only the rule types the source names');

    const published = await publishRulesAsync({ actor: 'admin@example.com' });
    assert.equal(published.ok, true);
    assert.equal(published.rule, 'BR-SEL-009');
    const version = published.version.version;
    assert.ok(version >= 1, 'each publish creates a version');

    const summary = await ruleSummaryAsync({});
    assert.equal(summary.publishedVersion, version);
    assert.ok(summary.rules.length >= 3, 'the page shows the published rules');
    assert.equal(summary.visibleTo, 'Vendors (topic)');
    assert.equal(summary.prohibited.owner, 'PRD-CAT-021');
    assert.equal(summary.prohibited.hostInstalled, false);
    assert.match(summary.prohibited.note, /PRD-CAT-021 owns/);
    assert.equal(summary.mandatoryFields.owner, 'PRD-CAT-002');
    assert.ok(summary.mandatoryFields.fields.some((f) => f.name === 'Name'));

    const trail = await auditTrailAsync({ entity: 'MarketplaceRuleVersion', entityId: published.version.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-005' && e.after?.version === version));
    const second = await publishRulesAsync({ actor: 'admin@example.com' });
    assert.equal(second.version.version, version + 1, 'the next publish is the next version');
    await deactivateRulesAsync();
  });

  test('AC-SEL-007-01-02', async () => {
    // "delivery service levels are defined in ORD-011 ... the rules page shows the service levels
    //  sellers must meet; their measurement is SEL-011"
    const summary = await ruleSummaryAsync({});
    assert.equal(summary.serviceLevels.owner, 'PRD-ORD-011');
    assert.equal(summary.serviceLevels.hostInstalled, false);
    assert.match(summary.serviceLevels.note, /PRD-ORD-011 defines the delivery service levels/);
    assert.match(summary.serviceLevels.note, /PRD-SEL-011/, 'and says who measures them');
    assert.deepEqual(summary.serviceLevels.levels, []);
  });

  test('AC-SEL-007-02-01', async () => {
    // "a category has the native flag RestrictFromVendors ... the native check refuses it
    //  (CategoryService.CanVendorAddProductsAsync)"
    const open = await repository('Category').insertAsync({
      name: `Open to sellers ${n}`, parentCategoryId: 0, published: true, restrictFromVendors: false,
    });
    const closed = await repository('Category').insertAsync({
      name: `Our own range ${n}`, parentCategoryId: 0, published: true, restrictFromVendors: true,
    });
    const allowed = await canVendorAddProductsAsync(open.id);
    assert.equal(allowed.allowed, true);
    const refused = await canVendorAddProductsAsync(closed.id);
    assert.equal(refused.allowed, false);
    assert.equal(refused.check, 'CategoryService.CanVendorAddProductsAsync');
    assert.equal(refused.native, true);
  });

  test('AC-SEL-007-02-02', async () => {
    // "VendorSettings.MaximumProductNumber is set ... the native admin refuses with the
    //  maximum-products message"
    const seller = await approvedSellerAsync('Capped');
    await listingAsync({ vendorId: seller.vendor.id, name: `Capped one ${n}` });
    const noValue = await vendorProductLimitAsync({ vendorId: seller.vendor.id });
    assert.equal(noValue.allowed, true);
    assert.equal(noValue.maximum, null);
    assert.match(noValue.note, /not stated in source/, 'the setting has no hidden default');

    await withSettingsAsync({ 'vendorsettings.maximumproductnumber': 1 }, async () => {
      const atLimit = await vendorProductLimitAsync({ vendorId: seller.vendor.id });
      assert.equal(atLimit.allowed, false);
      assert.equal(atLimit.maximum, 1);
      assert.equal(atLimit.count, 1);
      assert.equal(atLimit.messageKey, 'Admin.Catalog.Products.ExceededMaximumNumber');
      assert.equal(atLimit.check, 'Admin ProductController.Create');
    });
    await withSettingsAsync({ 'vendorsettings.maximumproductnumber': 5 }, async () => {
      const room = await vendorProductLimitAsync({ vendorId: seller.vendor.id });
      assert.equal(room.allowed, true, 'and below the maximum it lets the seller on');
    });
  });

  test('AC-SEL-007-02-03', async () => {
    // "an active SEL rule is violated by a product ... the CAT-002 IProductService host with the
    //  CAT-022 lifecycle as publish-gate provider calls the SEL eligibility provider and the
    //  listing does not advance; message Sel.ListingNotEligible names each failed rule"
    await onlyRuleAsync({ type: RULE_TYPE.MinimumPictures, parameters: { minimum: 3 } });
    const seller = await approvedSellerAsync('Rules');
    const thin = await listingAsync({
      vendorId: seller.vendor.id, name: `Thin listing ${n}`, pictures: 1, published: false,
    });

    const submitted = await submitForReviewAsync({ productId: thin.id, actor: seller.customer.email });
    assert.equal(submitted.advanced, false, 'the listing does not advance at submission');
    assert.equal(submitted.messageKey, 'Sel.ListingNotEligible');
    assert.match(submitted.message, /1 picture\(s\) and the rules ask for 3/, 'the failed rule is named');

    const published = await setPublishedAsync({
      productId: thin.id, published: true, actor: 'admin@example.com', path: 'Admin ProductController.Edit',
    });
    assert.equal(published.ok, false);
    assert.equal(published.published, false);
    assert.equal(published.messageKey, 'Sel.ListingNotEligible');
    assert.ok(published.refusedBy.includes('PRD-SEL-007'));
    const after = await repository('Product').getByIdAsync(Number(thin.id));
    assert.equal(after.published, false, 'and nothing published it by another path');

    // the bulk path and the import path are the same host call, so they are refused the same way
    const asImport = await setPublishedAsync({
      productId: thin.id, published: true, path: 'Import', actor: 'admin@example.com',
    });
    assert.equal(asImport.ok, false);
    assert.equal(asImport.path, 'Import');
    // and SEL never set Published itself: the check is a provider of the CAT host
    const register = extensionRegister();
    assert.ok(!register.some((e) => e.owner === 'Product.SEL' && /IProductService/.test(e.target ?? '')));
  });

  test('AC-SEL-007-02-04', async () => {
    // "all SEL rules pass ... the SEL check returns Pass and CAT-022 continues with its own checks
    //  and approval steps"
    await onlyRuleAsync({ type: RULE_TYPE.MinimumPictures, parameters: { minimum: 2 } });
    const seller = await approvedSellerAsync('RulesPass');
    const good = await listingAsync({
      vendorId: seller.vendor.id, name: `Full listing ${n}`, pictures: 2, published: false,
    });
    const checked = await checkRulesAsync({ productId: good.id });
    assert.equal(checked.pass, true);
    assert.ok(checked.checkedAgainstVersion >= 1, 'checked against the published version');

    const submitted = await submitForReviewAsync({ productId: good.id, actor: seller.customer.email });
    assert.equal(submitted.advanced, true);
    assert.match(submitted.note, /PRD-CAT-022 continues with its own checks/);
    const published = await setPublishedAsync({
      productId: good.id, published: true, actor: 'admin@example.com',
    });
    assert.equal(published.ok, true);
    assert.equal(published.published, true);
  });

  test('AC-SEL-007-02-05', async () => {
    // "a rule is changed so that published products now violate it ... the products are listed in
    //  a violations report for compliance staff; they are not unpublished automatically"
    await deactivateRulesAsync();
    await publishRulesAsync({ actor: 'admin@example.com' });
    const seller = await approvedSellerAsync('Violations');
    const listing = await listingAsync({
      vendorId: seller.vendor.id, name: `Two pictures ${n}`, pictures: 2, published: true,
    });
    const published = (await onlyRuleAsync({
      type: RULE_TYPE.MinimumPictures, parameters: { minimum: 4 },
    })).published;
    assert.equal(published.productsUnpublished, 0);
    assert.ok(published.violations.some((v) => Number(v.productId) === Number(listing.id)));
    const report = await violationsReportAsync({});
    const row = report.violations.find((v) => Number(v.productId) === Number(listing.id));
    assert.ok(row, 'the product is in the report');
    assert.equal(row.published, true, 'and is still on sale');
    assert.match(row.failed[0].text, /asks? for 4|ask for 4/);
    const after = await repository('Product').getByIdAsync(Number(listing.id));
    assert.equal(after.published, true);
    // leave the shop as it was for the tests that follow
    await deactivateRulesAsync();
    await publishRulesAsync({ actor: 'admin@example.com' });
  });
});

/* ======================================================= PRD-SEL-008 the checklist ==== */

describe('PRD-SEL-008 what the seller has to do next', () => {
  test('AC-SEL-008-01-01', async () => {
    // "an applicant is not yet Approved ... the checklist shows each item with done or open:
    //  profile complete, terms accepted, each required document Accepted, identity checks passed,
    //  payout account Verified; open items link to the page that completes them"
    const documentType = await saveDocumentTypeAsync({ name: `Checklist licence ${n}`, actor: 'admin@example.com' });
    const seller = await sellerAsync('Checklist', { documentsAccepted: false });
    const checklist = await checklistAsync({
      vendorId: seller.vendor.id, customerId: seller.customer.id,
    });
    assert.equal(checklist.ok, true, checklist.message);
    assert.equal(checklist.status, APPLICATION_STATE.Submitted);
    const keys = checklist.items.map((i) => i.key);
    assert.deepEqual(keys, ['profile', 'terms', 'documents', 'checks', 'payout'],
      'the five items the chapter proposes, and no listing item before approval');
    const documents = checklist.items.find((i) => i.key === 'documents');
    assert.equal(documents.done, false);
    assert.ok(documents.open.includes(documentType.documentType.name), 'which document is still open');
    assert.equal(documents.to, '/account/seller', 'and where to go to finish it');
    assert.equal(checklist.items.find((i) => i.key === 'terms').done, true, 'the terms were accepted at apply');
    assert.equal(checklist.items.find((i) => i.key === 'payout').done, false);
    assert.equal(checklist.items.find((i) => i.key === 'payout').to, '/account/seller/payout-accounts');
    assert.equal(checklist.complete, false);
    assert.equal(checklist.nextAction.key, 'documents');
    await repository('SellerDocumentType').deleteAsync(documentType.documentType.id);
  });

  test('AC-SEL-008-01-02', async () => {
    // "a seller is Approved ... a SEL widget on the vendor dashboard shows the checklist items
    //  still open, required actions (documents ExpiringSoon or ResubmitRequested, payout change
    //  rejected, open appeal) and the next payout date and amount (SEL-017)"
    const documentType = await saveDocumentTypeAsync({
      name: `Expiring licence ${n}`, hasExpiry: true, alertLeadDays: 30, actor: 'admin@example.com',
    });
    const seller = await approvedSellerAsync('Widget');
    const uploaded = await uploadAsync({
      vendorId: seller.vendor.id,
      typeId: documentType.documentType.id,
      fileName: 'licence.pdf',
      contentType: 'application/pdf',
      bytes: Buffer.from('%PDF-1.4 scan', 'utf8'),
      expiresOn: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10),
      actor: seller.customer.email,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    await reviewAsync({ documentId: uploaded.document.id, decision: 'accept', actor: 'compliance@example.com' });
    await withSettingsAsync({ 'sel.documents.alertleaddays': 30 }, () => runExpiryTaskAsync({
      gateways: messageGateways,
    }));

    const widget = await dashboardWidgetAsync({
      vendorId: seller.vendor.id, customerId: seller.customer.id,
    });
    assert.equal(widget.ok, true);
    assert.equal(widget.widgetZone, 'admin_vendor_dashboard_top');
    assert.ok(widget.checklist.some((i) => i.key === 'firstProduct'), 'an approved seller is asked for a listing');
    assert.ok(widget.openItems.length >= 1);
    assert.ok(widget.requiredActions.some((a) => /expires on/.test(a.what)), 'the document that is running out');
    assert.equal(widget.nextPayout.known, false);
    assert.match(widget.nextPayout.note, /PRD-SEL-017/, 'the payout is SEL-017 and is not built in this wave');
    await repository('SellerDocumentType').deleteAsync(documentType.documentType.id);
  });

  test('AC-SEL-008-01-03', async () => {
    // "every checklist item is done ... the checklist shows complete and is collapsed"
    const seller = await approvedSellerAsync('Complete');
    const account = await addAccountAsync({
      vendorId: seller.vendor.id,
      type: ACCOUNT_TYPE.MobileMoney,
      provider: 'TNM Mpamba',
      accountIdentifier: '265991555111',
      accountName: 'Seller Owner',
    });
    await verifyPayoutAccountAsync({
      accountId: account.account.id,
      method: VERIFICATION_METHOD.FinanceConfirmation,
      evidenceReference: 'seen',
      actor: 'finance@example.com',
    });
    await listingAsync({ vendorId: seller.vendor.id, name: `First listing ${n}`, published: true });
    const checklist = await checklistAsync({
      vendorId: seller.vendor.id, customerId: seller.customer.id,
    });
    assert.deepEqual(checklist.open, [], 'nothing is open');
    assert.equal(checklist.complete, true);
    assert.equal(checklist.collapsed, true);
    assert.equal(checklist.nextAction, null);
  });
});

/* ======================================================= PRD-SEL-009 the staff ========= */

describe('PRD-SEL-009 the seller\'s own staff', () => {
  /** An approved seller with a profile that allows only what is named. */
  async function staffSetupAsync(label, allowedActions) {
    const seller = await approvedSellerAsync(label);
    const profile = await saveProfileAsync({
      name: `${label} profile ${n}`, allowedActions, actor: 'admin@example.com',
    });
    assert.equal(profile.ok, true, profile.message);
    n += 1;
    const staff = await createCustomerAsync({
      email: `selc-staff-${n}@example.com`, firstName: 'Staff', lastName: 'User', roles: ['Registered'], phone: `+2659947${1000 + n}`,
    });
    return { seller, profile: profile.profile, staff };
  }

  test('AC-SEL-009-01-01', async () => {
    // "the seller owner invites a staff user by email and chooses a profile ... the user receives
    //  an invitation; on acceptance the customer is linked to the seller (Customer.VendorId),
    //  added to the Vendors role and to the chosen profile; audited (AUD-SEL-009)"
    const { seller, profile, staff } = await staffSetupAsync('Orders', [STAFF_ACTION.ordersView, STAFF_ACTION.ordersManage]);
    const unknownProfile = await inviteStaffAsync({
      vendorId: seller.vendor.id, email: staff.email, profileId: 99999, gateways: messageGateways,
    });
    assert.equal(unknownProfile.ok, false, 'the seller chooses one of the administrator s profiles');

    const invited = await inviteStaffAsync({
      vendorId: seller.vendor.id,
      email: staff.email,
      profileId: profile.id,
      invitedBy: seller.customer.email,
      gateways: messageGateways,
    });
    assert.equal(invited.ok, true, invited.message);
    assert.equal(invited.member.status, MEMBER_STATE.Invited);
    assert.equal(invited.invitationSent, true);
    assert.equal(invited.eventCode, 'Sel.Core.Invitation');
    const sent = await deliveriesAsync();
    assert.ok(sent.some((d) => d.event === 'Sel.Core.Invitation'));

    const accepted = await acceptInvitationAsync({
      memberId: invited.member.id, customer: staff,
    });
    assert.equal(accepted.ok, true, accepted.message);
    assert.equal(accepted.member.status, MEMBER_STATE.Active);
    assert.equal(Number(accepted.linkedToSeller), Number(seller.vendor.id));
    const row = await repository('Customer').getByIdAsync(Number(staff.id));
    assert.equal(Number(row.vendorId), Number(seller.vendor.id), 'Customer.VendorId is the link');
    assert.ok((row.roles ?? []).includes('Vendors'), 'and the native role comes with it');
    assert.equal(Number(accepted.member.profileId), Number(profile.id));
    const trail = await auditTrailAsync({ entity: 'SellerStaffMember', entityId: invited.member.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-009' && e.after?.status === MEMBER_STATE.Active));
  });

  test('AC-SEL-009-01-02', async () => {
    // "a staff user with profile Orders only ... opening or posting a product page in the admin
    //  area is refused with Sel.StaffActionDenied; order pages work"
    const { seller, profile, staff } = await staffSetupAsync('OrdersOnly', [STAFF_ACTION.ordersView, STAFF_ACTION.ordersManage]);
    const invited = await inviteStaffAsync({
      vendorId: seller.vendor.id, email: staff.email, profileId: profile.id, gateways: messageGateways,
    });
    await acceptInvitationAsync({ memberId: invited.member.id, customer: staff });

    const product = await staffGateAsync({ customer: staff, target: 'Admin ProductController.Edit' });
    assert.equal(product.allowed, false);
    assert.equal(product.messageKey, 'Sel.StaffActionDenied');
    assert.equal(product.rule, 'BR-SEL-010');
    assert.equal(product.profile, profile.name);
    const orders = await staffGateAsync({ customer: staff, target: 'Admin OrderController.Edit' });
    assert.equal(orders.allowed, true, 'the orders pages are what this profile is for');

    // the limits are one global filter per action, listed in the extension register
    const ran = await runActionFilters('Admin ProductController.Edit', { customer: staff, storeId: 1 });
    assert.equal(ran.ok, false);
    assert.equal(ran.messageKey, 'Sel.StaffActionDenied');
    const register = extensionRegister();
    const filters = register.filter((e) => e.mechanism === 'action filter'
      && e.owner === 'Product.SEL' && e.feature === 'PRD-SEL-009');
    assert.equal(filters.length, Object.keys(ACTION_OF_TARGET).length);
    assert.deepEqual([...new Set(filters.map((f) => f.rule))], ['BR-SEL-010']);

    // the seller owner is not a staff member and keeps the full vendor rights
    const owner = await staffGateAsync({
      customer: seller.customer, target: 'Admin ProductController.Edit',
    });
    assert.equal(owner.allowed, true);
    assert.equal(owner.owner, true);
  });

  test('AC-SEL-009-01-03', async () => {
    // "a staff user ... trying to change payout accounts, staff or terms is refused
    //  (Sel.StaffActionDenied) unless the profile allows it"
    const { seller, profile, staff } = await staffSetupAsync('Catalogue', [STAFF_ACTION.productsManage]);
    const invited = await inviteStaffAsync({
      vendorId: seller.vendor.id, email: staff.email, profileId: profile.id, gateways: messageGateways,
    });
    await acceptInvitationAsync({ memberId: invited.member.id, customer: staff });
    for (const target of ['Seller portal PayoutAccounts', 'Seller portal Staff', 'Seller portal Terms']) {
      // eslint-disable-next-line no-await-in-loop
      const verdict = await staffGateAsync({ customer: staff, target });
      assert.equal(verdict.allowed, false, `${target} is not in this profile`);
      assert.equal(verdict.messageKey, 'Sel.StaffActionDenied');
    }
    const page = await staffPageAsync({ vendorId: seller.vendor.id });
    assert.ok(page.members.some((m) => m.email === staff.email.toLowerCase()));

    // the administrator may write a profile that allows them
    const trusted = await saveProfileAsync({
      name: `Trusted ${n}`,
      allowedActions: [STAFF_ACTION.payoutAccounts, STAFF_ACTION.staff, STAFF_ACTION.terms],
      actor: 'admin@example.com',
    });
    await repository('SellerStaffMember').updateAsync({
      ...await repository('SellerStaffMember').getByIdAsync(Number(invited.member.id)),
      profileId: trusted.profile.id,
    });
    const allowed = await staffGateAsync({ customer: staff, target: 'Seller portal PayoutAccounts' });
    assert.equal(allowed.allowed, true, 'unless the profile allows it');
  });

  test('AC-SEL-009-01-04', async () => {
    // "the seller owner removes a staff user ... Customer.VendorId is cleared, the Vendors role
    //  and profile are removed and the user's sessions lose seller access on next request;
    //  audited (AUD-SEL-009)"
    const { seller, profile, staff } = await staffSetupAsync('Removable', [STAFF_ACTION.ordersView]);
    const invited = await inviteStaffAsync({
      vendorId: seller.vendor.id, email: staff.email, profileId: profile.id, gateways: messageGateways,
    });
    await acceptInvitationAsync({ memberId: invited.member.id, customer: staff });
    const removed = await removeStaffAsync({
      memberId: invited.member.id, actor: seller.customer.email,
    });
    assert.equal(removed.ok, true, removed.message);
    assert.equal(removed.member.status, MEMBER_STATE.Removed);
    assert.equal(removed.vendorIdCleared, true);
    assert.equal(removed.roleRemoved, 'Vendors');
    assert.equal(removed.sessionsLoseAccessOnNextRequest, true);
    const row = await repository('Customer').getByIdAsync(Number(staff.id));
    assert.equal(row.vendorId, null);
    assert.equal((row.roles ?? []).includes('Vendors'), false);
    // the next request is checked against the record, so the access is gone at once
    const gate = await staffGateAsync({ customer: staff, target: 'Admin OrderController.Edit' });
    assert.equal(gate.staff, false);
    assert.match(gate.note, /not a seller user/);
    const trail = await auditTrailAsync({ entity: 'SellerStaffMember', entityId: invited.member.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-009' && e.after?.status === MEMBER_STATE.Removed));
  });

  test('AC-SEL-009-01-05', async () => {
    // "the seller is Suspended ... a staff user opening the admin area is challenged by the native
    //  ValidateVendor filter, because the user is in the Vendors role and the vendor is inactive"
    const { seller, profile, staff } = await staffSetupAsync('Suspendable', [STAFF_ACTION.ordersView]);
    const invited = await inviteStaffAsync({
      vendorId: seller.vendor.id, email: staff.email, profileId: profile.id, gateways: messageGateways,
    });
    await acceptInvitationAsync({ memberId: invited.member.id, customer: staff });
    const before = await validateVendorAsync({ customer: staff });
    assert.equal(before.challenged, false, 'while the seller is selling the staff user works');

    await suspendAsync({
      vendorId: seller.vendor.id, reason: 'a complaint to look into', actor: 'compliance@example.com',
    });
    const after = await validateVendorAsync({ customer: staff });
    assert.equal(after.challenged, true);
    assert.equal(after.filter, 'ValidateVendorAttribute');
    assert.equal(after.native, true);
    assert.equal(after.currentVendor, null, 'GetCurrentVendorAsync answers nothing for an inactive vendor');
    assert.equal(after.rule, 'BR-SEL-010');
    const owner = await validateVendorAsync({ customer: seller.customer });
    assert.equal(owner.challenged, true, 'and the same is true of the owner');
  });
});

/* ======================================================= PRD-SEL-010 the type ========== */

describe('PRD-SEL-010 grouping sellers', () => {
  test('AC-SEL-010-01-01', async () => {
    // "a seller is classified ... the seller type is stored as the SEL SellerType (authoritative)
    //  and the size as the vendor attribute "seller size" captured under MKT-011; the type drives
    //  the verification tier, required documents, commission rules, settlement cycle and terms"
    const documentType = await saveDocumentTypeAsync({ name: `Distributor licence ${n}`, actor: 'admin@example.com' });
    const tier = await saveTierAsync({
      name: `Distributor tier ${n}`,
      rank: 61,
      requiredDocumentTypeIds: [documentType.documentType.id],
      settlementCycle: 'weekly',
      actor: 'admin@example.com',
    });
    await saveDocumentTypeAsync({
      id: documentType.documentType.id,
      name: documentType.documentType.name,
      requiredForTiers: [tier.tier.id],
    });
    const type = await saveSellerTypeAsync({
      name: `Distributor ${n}`, defaultTierId: tier.tier.id, actor: 'admin@example.com',
    });
    const seller = await sellerAsync('Classified', { documentsAccepted: false });

    const classified = await classifySellerAsync({
      vendorId: seller.vendor.id,
      sellerTypeId: type.sellerType.id,
      size: 'medium',
      actor: 'compliance@example.com',
    });
    assert.equal(classified.ok, true, classified.message);
    assert.equal(classified.authoritative, 'SEL SellerType');
    assert.equal(Number(classified.application.sellerTypeId), Number(type.sellerType.id));
    assert.equal(classified.size.saved, false, 'the "seller size" attribute is MKT-011 s and is not configured');
    assert.match(classified.size.note, /PRD-MKT-011/);
    assert.equal(classified.drives.verificationTier.tier, tier.tier.name);
    assert.ok(classified.drives.requiredDocuments.types.includes(documentType.documentType.name));
    assert.equal(classified.drives.settlementCycle.cycle, 'weekly');
    assert.equal(classified.drives.commissionRules.known, false);
    assert.match(classified.drives.commissionRules.note, /PRD-SEL-016/);

    // with the attribute configured, the size is kept on the vendor as MKT-011 asks
    const attribute = await saveVendorAttributeAsync({
      name: 'seller size', controlType: 'DropdownList', isRequired: false, values: ['small', 'medium', 'large'], actor: 'admin@example.com',
    });
    const again = await classifySellerAsync({
      vendorId: seller.vendor.id, sellerTypeId: type.sellerType.id, size: 'large', actor: 'compliance@example.com',
    });
    assert.equal(again.size.saved, true);
    assert.equal(again.size.capturedUnder, 'PRD-MKT-011');
    const vendor = await repository('Vendor').getByIdAsync(Number(seller.vendor.id));
    assert.equal(vendor.attributes[String(attribute.attribute?.id ?? attribute.id)] ?? vendor.attributes[String(again.size.attributeId)], 'large');
    await repository('VendorAttribute').deleteAsync(Number(again.size.attributeId));
    await repository('SellerDocumentType').deleteAsync(documentType.documentType.id);
  });

  test('AC-SEL-010-01-02', async () => {
    // "a seller's type is changed by compliance staff ... the new type's rules apply from that
    //  time; the change is audited (AUD-SEL-005)"
    const firstTier = await saveTierAsync({ name: `Small trader ${n}`, rank: 62, settlementCycle: 'monthly', actor: 'admin@example.com' });
    const secondTier = await saveTierAsync({ name: `Wholesaler ${n}`, rank: 63, settlementCycle: 'daily', actor: 'admin@example.com' });
    const small = await saveSellerTypeAsync({ name: `Small ${n}`, defaultTierId: firstTier.tier.id, actor: 'admin@example.com' });
    const wholesale = await saveSellerTypeAsync({ name: `Wholesale ${n}`, defaultTierId: secondTier.tier.id, actor: 'admin@example.com' });
    const seller = await sellerAsync('Reclassified', { documentsAccepted: false });
    await classifySellerAsync({
      vendorId: seller.vendor.id, sellerTypeId: small.sellerType.id, actor: 'compliance@example.com',
    });
    const before = await typeEffectsAsync({ vendorId: seller.vendor.id });
    assert.equal(before.settlementCycle.cycle, 'monthly');

    const changed = await classifySellerAsync({
      vendorId: seller.vendor.id, sellerTypeId: wholesale.sellerType.id, actor: 'compliance@example.com',
    });
    assert.equal(changed.ok, true);
    assert.ok(changed.appliesFrom, 'the new rules apply from that time');
    const after = await typeEffectsAsync({ vendorId: seller.vendor.id });
    assert.equal(after.sellerType, wholesale.sellerType.name);
    assert.equal(after.settlementCycle.cycle, 'daily', 'the new type s cycle');
    const trail = await auditTrailAsync({ entity: 'SellerApplication', entityId: seller.application.id });
    const entry = trail.find((e) => e.event === 'AUD-SEL-005'
      && Number(e.after?.sellerTypeId) === Number(wholesale.sellerType.id));
    assert.ok(entry, 'the change is audited with old and new');
    assert.equal(Number(entry.before.sellerTypeId), Number(small.sellerType.id));
    assert.ok(entry.after.effectiveFrom);
  });
});

/* ======================================================= PRD-SEL-018 the locations ==== */

describe('PRD-SEL-018 where the seller is, and who delivers', () => {
  const MALAWI = {
    addressLine1: 'Plot 42, Industrial Area', city: 'Lilongwe', stateProvince: 'Central', country: 'Malawi',
  };

  test('AC-SEL-018-01-01', async () => {
    // "the seller adds a location with a native Address, type and pickup or drop-off preference
    //  ... the location is saved for that seller only; it is the pickup origin for LOG-011 seller
    //  pickups, and the choice is read by LOG-011 and LOG-022"
    const pending = await sellerAsync('NotYetSelling', { documentsAccepted: false });
    const tooEarly = await addLocationAsync({ vendorId: pending.vendor.id, address: MALAWI });
    assert.equal(tooEarly.ok, false, 'locations come after approval');

    const seller = await approvedSellerAsync('Located');
    const other = await approvedSellerAsync('Elsewhere');
    const added = await addLocationAsync({
      vendorId: seller.vendor.id,
      address: MALAWI,
      type: LOCATION_TYPE.PickupPoint,
      preference: PREFERENCE.Pickup,
      name: 'Lilongwe workshop',
      actor: seller.customer.email,
    });
    assert.equal(added.ok, true, added.message);
    assert.equal(added.location.type, LOCATION_TYPE.PickupPoint);
    assert.equal(added.location.preference, PREFERENCE.Pickup);
    assert.equal(added.isPickupOriginFor, 'PRD-LOG-011');
    assert.match(added.readBy.dropOff, /PRD-LOG-022/);
    const address = await repository('Address').getByIdAsync(Number(added.location.addressId));
    assert.equal(address.city, 'Lilongwe', 'it is a native Address');

    const mine = await locationsPageAsync({ vendorId: seller.vendor.id });
    assert.equal(mine.locations.length, 1);
    const theirs = await locationsPageAsync({ vendorId: other.vendor.id });
    assert.equal(theirs.locations.length, 0, 'and it belongs to that seller alone');

    const wrongType = await addLocationAsync({
      vendorId: seller.vendor.id, address: MALAWI, type: 'anywhere',
    });
    assert.equal(wrongType.ok, false);
    const noCity = await addLocationAsync({ vendorId: seller.vendor.id, address: { country: 'Malawi' } });
    assert.equal(noCity.ok, false, 'a location carries at least a city and a country');
  });

  test('AC-SEL-018-01-02', async () => {
    // "a location is used by open shipments ... deactivation is refused with Sel.LocationInUse
    //  until the shipments are closed"
    const seller = await approvedSellerAsync('Shipping');
    const added = await addLocationAsync({
      vendorId: seller.vendor.id, address: MALAWI, type: LOCATION_TYPE.PickupPoint, preference: PREFERENCE.Pickup,
    });
    const shipment = await repository('Shipment').insertAsync({
      orderId: 0,
      sellerLocationId: added.location.id,
      trackingNumber: `SEL-C-${n}`,
      status: 'InTransit',
      deliveredDateUtc: null,
      createdOnUtc: new Date().toISOString(),
    });
    const refused = await deactivateLocationAsync({
      locationId: added.location.id, actor: seller.customer.email,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Sel.LocationInUse');
    assert.equal(refused.openShipments, 1);
    const still = await repository('SellerLocation').getByIdAsync(Number(added.location.id));
    assert.equal(still.isActive, true, 'the location stays on');

    await repository('Shipment').updateAsync({
      ...shipment, status: 'Delivered', deliveredDateUtc: new Date().toISOString(),
    });
    const done = await deactivateLocationAsync({
      locationId: added.location.id, actor: seller.customer.email,
    });
    assert.equal(done.ok, true, 'once the shipments are closed it goes off');
    assert.equal(done.location.isActive, false);
  });

  test('AC-SEL-018-02-01', async () => {
    // "the client has marked a fulfilment service available for the seller's location area ...
    //  the opt-in is recorded with date and service and LOG-008 treats the seller's order lines as
    //  client-fulfilled unless the product overrides it (BR-LOG-060)"
    const seller = await approvedSellerAsync('OptIn');
    await addLocationAsync({
      vendorId: seller.vendor.id, address: MALAWI, type: LOCATION_TYPE.Business, preference: PREFERENCE.Neither,
    });
    const service = await saveFulfilmentServiceAsync({
      serviceCode: `MP-LL-${n}`,
      name: 'Malawi Post collection and delivery',
      areas: ['Lilongwe'],
      actor: 'admin@example.com',
    });
    assert.equal(service.ok, true, service.message);
    assert.equal(service.rule, 'BR-SEL-024');
    const offered = await availableServicesAsync({ vendorId: seller.vendor.id });
    assert.ok(offered.services.some((s) => s.serviceCode === service.service.serviceCode));

    const optedIn = await optInAsync({
      vendorId: seller.vendor.id, serviceCode: service.service.serviceCode, actor: seller.customer.email,
    });
    assert.equal(optedIn.ok, true, optedIn.message);
    assert.ok(optedIn.optIn.optedInOnUtc, 'the date is recorded');
    assert.equal(optedIn.optIn.serviceCode, service.service.serviceCode, 'and the service');
    assert.match(optedIn.readBy, /PRD-LOG-008/);

    const lines = await clientFulfilledAsync({ vendorId: seller.vendor.id });
    assert.equal(lines.clientFulfilled, true);
    assert.equal(lines.rule, 'BR-LOG-060');
    const overridden = await clientFulfilledAsync({
      vendorId: seller.vendor.id, product: { clientFulfilled: false },
    });
    assert.equal(overridden.clientFulfilled, false, 'unless the product says otherwise');
    assert.equal(overridden.productOverride, false);
  });

  test('AC-SEL-018-02-02', async () => {
    // "no service is available for the seller's locations ... no service is offered and message
    //  Sel.FulfilmentNotAvailable is shown"
    const seller = await approvedSellerAsync('NoService');
    await addLocationAsync({
      vendorId: seller.vendor.id,
      address: {
        addressLine1: '7 Mount Road', city: `Remote Town ${n}`, stateProvince: 'Northern', country: 'Malawi',
      },
      type: LOCATION_TYPE.Business,
    });
    const page = await locationsPageAsync({ vendorId: seller.vendor.id });
    assert.deepEqual(page.services, []);
    assert.equal(page.fulfilmentAvailable, false);
    assert.equal(page.messageKey, 'Sel.FulfilmentNotAvailable');
    assert.match(page.message, /No fulfilment service is available/);
    const refused = await optInAsync({ vendorId: seller.vendor.id, serviceCode: 'anything' });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Sel.FulfilmentNotAvailable');
    assert.equal(refused.rule, 'BR-SEL-024');
  });
});

/* ======================================================= PRD-SEL-019 vacation ========= */

describe('PRD-SEL-019 the seller is away', () => {
  const earlier = () => new Date(Date.now() - 60000).toISOString();
  const later = () => new Date(Date.now() + 14 * 86400000).toISOString();

  test('AC-SEL-019-01-01', async () => {
    // "the seller schedules vacation with start, end and a localized message ... at the start it
    //  becomes Active and SEL requests a listing pause with reason Vacation (IC-SEL-01);
    //  Vendor.Active is not changed, so seller users keep portal access"
    const seller = await approvedSellerAsync('Away');
    const listing = await listingAsync({ vendorId: seller.vendor.id, name: `Away listing ${n}`, published: true });
    const noMessage = await scheduleAsync({
      vendorId: seller.vendor.id, startsOnUtc: earlier(), endsOnUtc: later(), message: {},
    });
    assert.equal(noMessage.ok, false, 'a vacation carries a message for customers');

    const scheduled = await scheduleAsync({
      vendorId: seller.vendor.id,
      startsOnUtc: earlier(),
      endsOnUtc: later(),
      message: { 1: 'We are at a trade fair and will post orders when we are back.', 2: 'Tili ku chiwonetsero.' },
      actor: seller.customer.email,
    });
    assert.equal(scheduled.ok, true, scheduled.message);
    assert.equal(scheduled.vacation.status, VACATION_STATE.Scheduled);
    assert.ok(SM_SEL_10.some((t) => t.to === VACATION_STATE.Active));

    const task = await runVacationTaskAsync({});
    assert.ok(task.started.some((s) => Number(s.vendorId) === Number(seller.vendor.id)));
    const vacation = await currentVacationAsync(seller.vendor.id);
    assert.equal(vacation.status, VACATION_STATE.Active);
    assert.ok((await pauseReasonsAsync(seller.vendor.id)).includes('Vacation'), 'the reason is with CAT-022');
    const after = await repository('Product').getByIdAsync(Number(listing.id));
    assert.equal(after.published, false, 'the listings are paused');
    const vendor = await repository('Vendor').getByIdAsync(Number(seller.vendor.id));
    assert.equal(vendor.active, true, 'and Vendor.Active is untouched, so the portal stays open');
    const challenge = await validateVendorAsync({ customer: seller.customer });
    assert.equal(challenge.challenged, false);
    const page = await vacationPageAsync({ vendorId: seller.vendor.id });
    assert.equal(page.vacation.status, VACATION_STATE.Active);
    assert.equal(page.rule, 'BR-SEL-018');
  });

  test('AC-SEL-019-01-02', async () => {
    // "vacation is Active ... a customer opening the seller's vendor page sees a notice
    //  (Sel.VacationNotice) with the seller's message and the end date in vendordetails_top"
    const seller = await approvedSellerAsync('AwayNotice');
    const ends = later();
    await scheduleAsync({
      vendorId: seller.vendor.id,
      startsOnUtc: earlier(),
      endsOnUtc: ends,
      message: { 1: 'Back after the rains.' },
      actor: seller.customer.email,
    });
    const quiet = await vacationNoticeAsync({ vendorId: seller.vendor.id });
    assert.equal(quiet.show, false, 'nothing is shown before the vacation starts');

    await runVacationTaskAsync({});
    const notice = await vacationNoticeAsync({ vendorId: seller.vendor.id, surface: 'vendor' });
    assert.equal(notice.show, true);
    assert.equal(notice.widgetZone, 'vendordetails_top');
    assert.equal(notice.notice.messageKey, 'Sel.VacationNotice');
    assert.match(notice.notice.text, /away until/);
    assert.match(notice.notice.text, /Back after the rains/, 'the seller s own words');
    assert.equal(notice.notice.endsOn, ends.slice(0, 10), 'and the date they come back');
  });

  test('AC-SEL-019-01-03', async () => {
    // "vacation is Active and CatalogSettings.AllowViewUnpublishedProductPage is on ... the same
    //  notice is shown in productdetails_top; with the setting off the page returns not found"
    const seller = await approvedSellerAsync('AwayProduct');
    await listingAsync({ vendorId: seller.vendor.id, name: `Paused product ${n}`, published: true });
    await scheduleAsync({
      vendorId: seller.vendor.id,
      startsOnUtc: earlier(),
      endsOnUtc: later(),
      message: { 1: 'We are closed for the week.' },
      actor: seller.customer.email,
    });
    await runVacationTaskAsync({});

    await withSettingsAsync({ 'catalogsettings.allowviewunpublishedproductpage': true }, async () => {
      const notice = await vacationNoticeAsync({ vendorId: seller.vendor.id, surface: 'product' });
      assert.equal(notice.show, true);
      assert.equal(notice.widgetZone, 'productdetails_top');
      assert.match(notice.notice.text, /closed for the week/);
    });
    await withSettingsAsync({ 'catalogsettings.allowviewunpublishedproductpage': false }, async () => {
      const gone = await vacationNoticeAsync({ vendorId: seller.vendor.id, surface: 'product' });
      assert.equal(gone.show, false);
      assert.equal(gone.notFound, true, 'the native page is not found');
      assert.equal(gone.setting, 'catalogsettings.allowviewunpublishedproductpage');
    });
  });

  test('AC-SEL-019-01-04', async () => {
    // "a customer has a paused product in the cart ... the native unpublished-product warning
    //  applies and the item cannot be checked out"
    const seller = await approvedSellerAsync('AwayCart');
    const listing = await listingAsync({ vendorId: seller.vendor.id, name: `In the cart ${n}`, published: true });
    const before = await itemWarningsAsync({ product: await repository('Product').getByIdAsync(Number(listing.id)), quantity: 1, storeId: 1 });
    assert.equal(before.warnings.some((w) => w.key === 'ShoppingCart.ProductUnpublished'), false);

    await scheduleAsync({
      vendorId: seller.vendor.id,
      startsOnUtc: earlier(),
      endsOnUtc: later(),
      message: { 1: 'Away this week.' },
      actor: seller.customer.email,
    });
    await runVacationTaskAsync({});

    const paused = await repository('Product').getByIdAsync(Number(listing.id));
    assert.equal(paused.published, false);
    const warned = await itemWarningsAsync({ product: paused, quantity: 1, storeId: 1 });
    assert.ok(warned.warnings.some((w) => w.key === 'ShoppingCart.ProductUnpublished'),
      'the native warning is what stops the checkout');
    assert.ok(warned.warnings.some((w) => /no longer available/.test(w.message)));
  });

  test('AC-SEL-019-01-05', async () => {
    // "the end time is reached or the seller ends vacation early ... the vacation becomes Ended and
    //  the Vacation pause reason is cleared; listings resume only if no other reason remains
    //  (BR-SEL-005)"
    const seller = await approvedSellerAsync('BackAgain');
    const listing = await listingAsync({ vendorId: seller.vendor.id, name: `Back listing ${n}`, published: true });
    await scheduleAsync({
      vendorId: seller.vendor.id,
      startsOnUtc: earlier(),
      endsOnUtc: later(),
      message: { 1: 'Away.' },
      actor: seller.customer.email,
    });
    await runVacationTaskAsync({});
    // a second reason: a document of this seller has expired as well
    const documents = await (await import('../../packages/server/src/plugins/product-sel/services/documents.js'))
      .requestPauseAsync({
        vendorId: seller.vendor.id, reason: 'DocumentExpired', actor: 'system', feature: 'PRD-SEL-002',
      });
    assert.equal(documents.ok, true);

    const ended = await endAsync({ vendorId: seller.vendor.id, actor: seller.customer.email });
    assert.equal(ended.ok, true, ended.message);
    assert.equal(ended.vacation.status, VACATION_STATE.Ended);
    assert.equal(ended.vacation.endedEarly, true);
    assert.equal(ended.pauseReasonCleared, 'Vacation');
    assert.equal(ended.stillPaused, true, 'another reason remains, so the listings stay paused');
    assert.deepEqual(ended.reasonsInForce, ['DocumentExpired']);
    assert.equal((await repository('Product').getByIdAsync(Number(listing.id))).published, false);
    assert.equal(ended.rule, 'BR-SEL-005');

    // once the other reason goes, the listings come back
    const cleared = await (await import('../../packages/server/src/plugins/product-sel/services/documents.js'))
      .requestPauseAsync({
        vendorId: seller.vendor.id, reason: 'DocumentExpired', resume: true, actor: 'system', feature: 'PRD-SEL-002',
      });
    assert.equal(cleared.stillPaused, false);
    assert.deepEqual(await pauseReasonsAsync(seller.vendor.id), []);
    assert.equal((await repository('Product').getByIdAsync(Number(listing.id))).published, true);
  });
});

/* ======================================================= PRD-SEL-024 blacklisting ===== */

describe('PRD-SEL-024 keeping a seller off the marketplace', () => {
  test('AC-SEL-024-01-01', async () => {
    // "compliance staff blacklist seller V with reason and period ... V is Suspended, listings are
    //  paused with reason SellerBlacklisted, and the identifiers of V are added as linked Block
    //  entries (BR-SEL-017); audited (AUD-SEL-007)"
    const attribute = await saveVendorAttributeAsync({
      name: 'registration number', controlType: 'TextBox', isRequired: false, actor: 'admin@example.com',
    });
    const attributeId = attribute.attribute?.id ?? attribute.id;
    const seller = await approvedSellerAsync('Blacklisted');
    const vendor = await repository('Vendor').getByIdAsync(Number(seller.vendor.id));
    await repository('Vendor').updateAsync({
      ...vendor, attributes: { ...(vendor.attributes ?? {}), [String(attributeId)]: `MW-REG-${n}` },
    });
    const account = await addAccountAsync({
      vendorId: seller.vendor.id,
      type: ACCOUNT_TYPE.MobileMoney,
      provider: 'TNM Mpamba',
      accountIdentifier: '265991777333',
      accountName: 'Seller Owner',
    });
    const listing = await listingAsync({ vendorId: seller.vendor.id, name: `Blacklisted listing ${n}`, published: true });

    const noReason = await blacklistAsync({ vendorId: seller.vendor.id });
    assert.equal(noReason.ok, false, 'a blacklisting carries its reason');

    const listed = await blacklistAsync({
      vendorId: seller.vendor.id,
      reason: 'repeated counterfeit goods',
      endsOnUtc: new Date(Date.now() + 90 * 86400000).toISOString(),
      actor: 'risk@example.com',
      gateways: messageGateways,
    });
    assert.equal(listed.ok, true, listed.message);
    assert.equal(listed.entry.status, ENTRY_STATE.Active);
    assert.equal(listed.entry.listType, LIST_TYPE.Block);
    assert.equal(listed.suspended, true);
    assert.equal(listed.pauseReason, 'SellerBlacklisted');
    assert.ok((await pauseReasonsAsync(seller.vendor.id)).includes('SellerBlacklisted'));
    assert.equal((await repository('Product').getByIdAsync(Number(listing.id))).published, false);
    assert.equal((await applicationForVendorAsync(seller.vendor.id)).status, APPLICATION_STATE.Suspended);
    assert.equal(listed.rule, 'BR-SEL-017');

    const kinds = listed.linkedEntries.map((e) => e.of);
    assert.ok(kinds.includes('owner or staff user'), 'the owner s e-mail and phone follow');
    assert.ok(kinds.includes('registration number'));
    assert.ok(kinds.includes('payout account'));
    const payout = listed.linkedEntries.find((e) => e.of === 'payout account');
    assert.match(payout.shown, /^\*+\d{4}$/, 'and an account identifier is never shown whole');
    assert.equal(/265991777333/.test(JSON.stringify(listed.linkedEntries)), false);
    const linked = await entriesAsync({});
    assert.ok(linked.filter((e) => Number(e.linkedToEntryId) === Number(listed.entry.id)).length >= 3);
    assert.ok(linked.filter((e) => Number(e.linkedToEntryId) === Number(listed.entry.id))
      .every((e) => e.endsOnUtc === listed.entry.endsOnUtc), 'with the same period');

    const trail = await auditTrailAsync({ entity: 'ListEntry', entityId: listed.entry.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-007' && e.after?.pauseReason === 'SellerBlacklisted'));
    // the list screen still offers exactly the subject types the SEL-013 criterion names
    assert.equal(SUBJECT_TYPE_ON_SCREEN.includes(SUBJECT_TYPE.registrationnumber), false);
    assert.equal(SUBJECT_TYPE_ON_SCREEN.length, 7);
    await repository('VendorAttribute').deleteAsync(Number(attributeId));
    assert.ok(account.ok);
  });

  test('AC-SEL-024-01-02', async () => {
    // "a linked identifier of a blacklisted seller ... used in a new seller application, the
    //  application is refused at submission with message Sel.Blocked"
    const attribute = await saveVendorAttributeAsync({
      name: 'registration number', controlType: 'TextBox', isRequired: false, actor: 'admin@example.com',
    });
    const attributeId = attribute.attribute?.id ?? attribute.id;
    const seller = await approvedSellerAsync('Linked');
    const registration = `MW-REG-LINK-${n}`;
    const vendor = await repository('Vendor').getByIdAsync(Number(seller.vendor.id));
    await repository('Vendor').updateAsync({
      ...vendor, attributes: { ...(vendor.attributes ?? {}), [String(attributeId)]: registration },
    });
    await blacklistAsync({
      vendorId: seller.vendor.id, reason: 'fraud', actor: 'risk@example.com', gateways: messageGateways,
    });

    // the same person, applying again with a new business name
    const again = await withMarketplaceAsync(() => applyAsync({
      customer: seller.customer, name: `Second try ${n}`, termsAccepted: true,
    }));
    assert.equal(again.ok, false);
    assert.equal(again.blocked, true);
    assert.equal(again.messageKey, 'Sel.Blocked');
    assert.match(again.message, /cannot complete this request/);
    assert.equal(/fraud/.test(again.message), false, 'and the message never says why');

    // someone else, using the blacklisted business's registration number
    n += 1;
    const other = await createCustomerAsync({
      email: `selc-relative-${n}@example.com`, firstName: 'New', lastName: 'Applicant', roles: ['Registered'], phone: `+2659948${1000 + n}`,
    });
    const byNumber = await withMarketplaceAsync(() => applyAsync({
      customer: other,
      name: `Same papers ${n}`,
      termsAccepted: true,
      attributes: { [String(attributeId)]: registration },
    }));
    assert.equal(byNumber.ok, false);
    assert.equal(byNumber.matchedOn, 'registration number');
    assert.equal(byNumber.messageKey, 'Sel.Blocked');
    assert.equal(byNumber.vendorCreated, false, 'nothing is created');

    const check = await applicationBlockCheckAsync({ email: seller.customer.email });
    assert.equal(check.blocked, true);
    assert.equal(check.refusedBy, 'PRD-SEL-024');
    await repository('VendorAttribute').deleteAsync(Number(attributeId));
  });

  test('AC-SEL-024-01-03', async () => {
    // "compliance staff add V to the watch list ... when V lists products or receives orders, the
    //  actions proceed and each is flagged for review"
    const seller = await approvedSellerAsync('Watched');
    await addEntryAsync({
      subjectType: SUBJECT_TYPE.vendor,
      value: seller.vendor.id,
      listType: LIST_TYPE.Watch,
      scope: SCOPE.all,
      reason: 'two complaints this month',
      createdBy: 'risk@example.com',
    });
    const listing = await listingAsync({
      vendorId: seller.vendor.id, name: `Watched listing ${n}`, published: false,
    });
    const published = await setPublishedAsync({
      productId: listing.id, published: true, actor: seller.customer.email,
    });
    assert.equal(published.ok, true, 'a watch does not stop the seller');
    const flagged = await flagSellerActionAsync({
      vendorId: seller.vendor.id, action: 'lists a product', reference: `product ${listing.id}`,
    });
    assert.equal(flagged.proceeded, true);
    assert.equal(flagged.flagged, true);
    assert.equal(flagged.flag.reason, 'two complaints this month');
    const onOrder = await flagSellerActionAsync({
      vendorId: seller.vendor.id, action: 'receives an order', reference: 'order 1234',
    });
    assert.equal(onOrder.flagged, true, 'and each action it takes is flagged');
  });

  test('AC-SEL-024-02-01', async () => {
    // "V is blacklisted ... an appeal from the seller account page (storefront) is Open (SM-SEL-08)
    //  for a reviewer who did not create the entry; Upheld revokes the entry and reinstates V;
    //  Dismissed keeps it; V is told the outcome"
    const dismissedSeller = await approvedSellerAsync('Appealing');
    await blacklistAsync({
      vendorId: dismissedSeller.vendor.id, reason: 'fake goods', actor: 'risk@example.com', gateways: messageGateways,
    });
    const dismissedAppeal = await openSellerAppealAsync({
      vendorId: dismissedSeller.vendor.id,
      statement: 'the goods were genuine and we have the invoices',
      subject: { email: dismissedSeller.customer.email, vendorId: dismissedSeller.vendor.id },
    });
    assert.equal(dismissedAppeal.ok, true, dismissedAppeal.message);
    assert.equal(dismissedAppeal.appeal.status, APPEAL_STATE.Open);
    assert.equal(dismissedAppeal.from, 'storefront');

    const sameReviewer = await decideSellerAppealAsync({
      appealId: dismissedAppeal.appeal.id, decision: 'uphold', reason: 'my own decision', reviewer: 'risk@example.com',
    });
    assert.equal(sameReviewer.ok, false, 'not the person who created the entry');

    const dismissed = await decideSellerAppealAsync({
      appealId: dismissedAppeal.appeal.id,
      decision: 'dismiss',
      reason: 'the invoices do not match the goods seized',
      reviewer: 'compliance@example.com',
      gateways: messageGateways,
    });
    assert.equal(dismissed.decision, APPEAL_STATE.Dismissed);
    assert.equal(dismissed.entryKept, true);
    assert.equal(dismissed.sellerReinstated, false);
    assert.equal((await blacklistStateAsync({ vendorId: dismissedSeller.vendor.id })).blacklisted, true);

    // and an appeal that is upheld brings the seller back
    const upheldSeller = await approvedSellerAsync('Cleared');
    const listing = await listingAsync({ vendorId: upheldSeller.vendor.id, name: `Cleared listing ${n}`, published: true });
    await blacklistAsync({
      vendorId: upheldSeller.vendor.id, reason: 'a complaint we could not place', actor: 'risk@example.com', gateways: messageGateways,
    });
    const appeal = await openSellerAppealAsync({
      vendorId: upheldSeller.vendor.id,
      statement: 'it was another business with a similar name',
      subject: { email: upheldSeller.customer.email, vendorId: upheldSeller.vendor.id },
    });
    const upheld = await decideSellerAppealAsync({
      appealId: appeal.appeal.id,
      decision: 'uphold',
      reason: 'the complaint was about another business',
      reviewer: 'compliance@example.com',
      gateways: messageGateways,
    });
    assert.equal(upheld.decision, APPEAL_STATE.Upheld);
    assert.equal(upheld.entryRevoked, true);
    assert.equal(upheld.sellerReinstated, true);
    const state = await blacklistStateAsync({ vendorId: upheldSeller.vendor.id });
    assert.equal(state.blacklisted, false);
    assert.equal((await applicationForVendorAsync(upheldSeller.vendor.id)).status, APPLICATION_STATE.Approved);
    assert.deepEqual(await pauseReasonsAsync(upheldSeller.vendor.id), [], 'and the listings come back');
    assert.equal((await repository('Product').getByIdAsync(Number(listing.id))).published, true);
    const sent = await deliveriesAsync();
    assert.ok(sent.some((d) => d.event === 'Sel.Core.AppealDecided'), 'the seller is told either way');
    const open = await appealsAsync({ status: APPEAL_STATE.Open });
    assert.equal(open.some((a) => Number(a.id) === Number(appeal.appeal.id)), false);
  });

  test('AC-SEL-024-01-04', async () => {
    // "the blacklist period ends ... the entry becomes Expired; V stays Suspended until compliance
    //  staff reinstate it"
    const seller = await approvedSellerAsync('Expiring');
    const listed = await blacklistAsync({
      vendorId: seller.vendor.id,
      reason: 'a six-month ban',
      endsOnUtc: new Date(Date.now() + 1000).toISOString(),
      actor: 'risk@example.com',
      gateways: messageGateways,
    });
    const task = await expireEntriesTaskAsync({ at: new Date(Date.now() + 5000).toISOString() });
    assert.ok(task.entries.some((e) => Number(e.id) === Number(listed.entry.id)),
      'the task is what expires it, not a guess at read time');
    const entry = await repository('ListEntry').getByIdAsync(Number(listed.entry.id));
    assert.equal(entry.status, ENTRY_STATE.Expired);

    const state = await blacklistStateAsync({ vendorId: seller.vendor.id });
    assert.equal(state.blacklisted, false, 'the entry no longer applies');
    assert.equal(state.applicationStatus, APPLICATION_STATE.Suspended, 'but the seller is still suspended');
    assert.equal(state.staysSuspendedUntilReinstated, true);
    assert.ok((await pauseReasonsAsync(seller.vendor.id)).includes('SellerBlacklisted'),
      'and its listings stay paused until someone acts');

    const reinstated = await reinstateAsync({
      vendorId: seller.vendor.id, reason: 'the ban has run its course', actor: 'compliance@example.com',
    });
    assert.equal(reinstated.ok, true, reinstated.reason ?? reinstated.message);
    assert.equal((await applicationForVendorAsync(seller.vendor.id)).status, APPLICATION_STATE.Approved);
  });
});
