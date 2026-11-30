// Batch A of PRD-SEL, the front door: PRD-SEL-013 block, watch and allow lists (9 ACs),
// PRD-SEL-001 the seller application and profile (6), PRD-SEL-006 the seller terms (5) and
// PRD-SEL-002 the KYC documents (10). One test per AC, named by AC ID.
//
// The marketplace itself is a client decision neither client has taken (KG-01, MG-02, and for
// Malawi Post the conflict C-SELLER), so the tests switch it on as a client pack does.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { extensionRegister, providers, runActionFilters } from '../../packages/server/src/core/providers.js';
import { publishAsync } from '../../packages/server/src/core/events.js';
import {
  addEntryAsync, changeEntryAsync, revokeEntryAsync, expireEntriesTaskAsync, matchAsync,
  gateAsync, storefrontGateAsync, appealAsync, decideAppealAsync, listsViewAsync, watchFlagsAsync,
  SUBJECT_TYPE, LIST_TYPE, SCOPE, ENTRY_STATE, APPEAL_STATE, SM_SEL_07, SM_SEL_08,
} from '../../packages/server/src/plugins/product-sel/services/lists.js';
import {
  marketplaceStateAsync, applyAsync, applicationsAsync, applicationStatusAsync,
  applicationForVendorAsync, recordApplicationForVendorAsync, activationGateAsync,
  setApplicationStatusAsync, termsStateAsync, recordTermsAcceptanceAsync, reacceptanceGateAsync,
  saveVendorAttributeAsync, vendorAttributesAsync, APPLICATION_STATE, SM_SEL_01, TERMS_POLICY,
  SELLER_DECISION, ATTRIBUTE_CONTROL_TYPES_EXCLUDED,
} from '../../packages/server/src/plugins/product-sel/services/applications.js';
import {
  saveDocumentTypeAsync, requirementsAsync, uploadAsync, attachExistingAsync, reviewAsync,
  runExpiryTaskAsync, reviewQueueAsync, requestPauseAsync, downloadRuleAsync, alertLeadDaysAsync,
  pauseOnExpiryAsync, DOCUMENT_STATE, SM_SEL_03, PAUSE_REASON, UPLOAD_CONTEXT,
} from '../../packages/server/src/plugins/product-sel/services/documents.js';
import { selEventCodesRegistered } from '../../packages/server/src/plugins/product-sel/services/notifications.js';
import { uploadContextsAsync } from '../../packages/server/src/plugins/product-adm/services/uploads.js';
import { recordAcceptanceAsync } from '../../packages/server/src/plugins/product-iam/services/privacy.js';
import { mockRegistry } from '@product/mocks';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
async function applicantAsync(label, { roles = ['Registered'] } = {}) {
  n += 1;
  const customer = await createCustomerAsync({
    email: `sel-${n}@example.com`, firstName: 'Seller', lastName: 'Applicant', roles, phone: `+2659941${2000 + n}`,
  });
  const sessionId = `${label}-${customer.id}`;
  await api.post('/api/identity/sign-in', { email: customer.email, password: 'demo' }, sessionId);
  return { customer, sessionId };
}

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

/** The client pack that confirms a marketplace and asks for the seller terms. */
const MARKETPLACE_ON = {
  'sel.marketplace.enabled': true,
  'vendorsettings.allowcustomerstoapplyforvendoraccount': true,
  'vendorsettings.termsofserviceenabled': true,
};

const withMarketplaceAsync = (fn, extra = {}) => withSettingsAsync({ ...MARKETPLACE_ON, ...extra }, fn);

const daysFromNow = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

/* ============================================= PRD-SEL-013 the lists ================== */

describe('PRD-SEL-013 the lists that stop a known fraudster', () => {
  test('AC-SEL-013-01-01', async () => {
    // "an entry with subject type, list type, scope, reason, start and optional end ... the entry
    //  is Active from its start; every create, change and revoke is audited with old and new
    //  values (AUD-SEL-007)"
    const added = await addEntryAsync({
      subjectType: SUBJECT_TYPE.email,
      value: 'Known.Fraud@Example.com',
      listType: LIST_TYPE.Block,
      scope: SCOPE.checkout,
      reason: 'chargeback ring',
      endsOnUtc: new Date(Date.now() + 30 * 86400000).toISOString(),
      createdBy: 'risk@example.com',
    });
    assert.equal(added.ok, true, added.message);
    assert.equal(added.entry.status, ENTRY_STATE.Active);
    assert.equal(added.entry.value, 'known.fraud@example.com', 'the subject is matched case-insensitively');
    assert.equal(added.active, true);

    // every subject type and every list type the criterion names
    for (const subjectType of Object.values(SUBJECT_TYPE)) {
      const probe = await addEntryAsync({
        subjectType,
        value: subjectType === SUBJECT_TYPE.iprange ? '10.0.0.1-10.0.0.9' : `probe-${subjectType}`,
        reason: 'a probe entry',
        createdBy: 'risk@example.com',
      });
      assert.equal(probe.ok, true, `${subjectType} is a subject type`);
      if (subjectType === SUBJECT_TYPE.device) {
        assert.ok(probe.entry.value.startsWith('dev-'), 'a device identifier is kept hashed');
        assert.equal(probe.entry.rawValueKept, false);
      }
    }
    const refusedType = await addEntryAsync({ subjectType: 'passport', value: 'x', reason: 'r' });
    assert.equal(refusedType.ok, false);
    const noReason = await addEntryAsync({ subjectType: SUBJECT_TYPE.email, value: 'a@b.c' });
    assert.equal(noReason.ok, false, 'an entry carries the reason it was added');

    // created, changed and revoked, each with its values on the audit trail
    const changed = await changeEntryAsync({
      entryId: added.entry.id, scope: SCOPE.all, reason: 'chargeback ring, widened', actor: 'risk@example.com',
    });
    assert.equal(changed.entry.scope, SCOPE.all);
    const revoked = await revokeEntryAsync({
      entryId: added.entry.id, reason: 'the bank cleared it', actor: 'risk@example.com',
    });
    assert.equal(revoked.entry.status, ENTRY_STATE.Revoked);
    const trail = await auditTrailAsync({ entity: 'ListEntry', entityId: added.entry.id });
    const events = trail.filter((e) => e.event === 'AUD-SEL-007');
    assert.ok(events.length >= 3, 'create, change and revoke are each audited');
    const change = events.find((e) => e.before?.scope === SCOPE.checkout);
    assert.equal(change.after.scope, SCOPE.all, 'with the old and the new value');
    assert.ok(SM_SEL_07.some((t) => t.to === ENTRY_STATE.Revoked));
  });

  test('AC-SEL-013-01-02', async () => {
    // "an Active entry has an end date ... when the end date passes, the entry becomes Expired
    //  automatically and no longer applies"
    const added = await addEntryAsync({
      subjectType: SUBJECT_TYPE.email,
      value: 'expiring.block@example.com',
      reason: 'a short ban',
      endsOnUtc: new Date(Date.now() - 86400000).toISOString(),
      createdBy: 'risk@example.com',
    });
    // the dates decide whether it applies, even before the task has run
    assert.equal((await matchAsync({ email: 'expiring.block@example.com' })).blocked, false);
    const task = await expireEntriesTaskAsync({});
    assert.ok(task.expired >= 1);
    const fresh = await repository('ListEntry').getByIdAsync(Number(added.entry.id));
    assert.equal(fresh.status, ENTRY_STATE.Expired);
    const trail = await auditTrailAsync({ entity: 'ListEntry', entityId: added.entry.id });
    assert.ok(trail.some((e) => e.after?.status === ENTRY_STATE.Expired));
  });

  test('AC-SEL-013-02-01', async () => {
    // "a customer, the customer's email or phone, or the request IP matches an Active Block entry
    //  with scope checkout or all ... an account restriction is raised for PAY-018 and checkout is
    //  blocked there with message Pay.CheckoutRestricted, which does not state the reason"
    const { restrictionForAsync } = await import('../../packages/server/src/plugins/product-pay/services/risk.js');
    const added = await addEntryAsync({
      subjectType: SUBJECT_TYPE.email,
      value: 'checkout.block@example.com',
      scope: SCOPE.checkout,
      reason: 'suspected fraud, not shown to the shopper',
      createdBy: 'risk@example.com',
    });
    const restriction = await restrictionForAsync({ email: 'checkout.block@example.com' });
    assert.equal(restriction.restricted, true);
    assert.equal(restriction.messageKey, 'Pay.CheckoutRestricted');
    assert.equal(restriction.owner, 'PRD-SEL-013', 'SEL-013 owns the list');
    assert.equal(restriction.payKeepsNoCopy, true);
    assert.equal(Number(restriction.entryId), Number(added.entry.id));
    assert.equal(restriction.reasonShownToShopper, false);
    assert.equal(/suspected fraud/.test(JSON.stringify(restriction)), false);
    await revokeEntryAsync({ entryId: added.entry.id, reason: 'done with the test', actor: 'risk@example.com' });
  });

  test('AC-SEL-013-02-02', async () => {
    // "a subject matches an Active Block entry with scope registration or seller application ...
    //  the SEL action filter refuses it with message Sel.Blocked, which does not state the reason;
    //  the attempt is logged"
    await addEntryAsync({
      subjectType: SUBJECT_TYPE.email,
      value: 'blocked.applicant@example.com',
      scope: SCOPE.registration,
      reason: 'a previous fraud',
      createdBy: 'risk@example.com',
    });
    const refused = await api.post('/api/identity/register', {
      email: 'blocked.applicant@example.com', password: 'Prototype-2026', policyAccepted: true,
    }, 'sel-blocked-reg');
    assert.equal(refused.ok, false);
    assert.equal(refused.blocked, true);
    assert.equal(refused.refusedBy, 'PRD-SEL-013');
    assert.equal(refused.message, 'We cannot complete this request. Please contact us for help.');
    assert.equal(/previous fraud/.test(JSON.stringify(refused)), false, 'the message says nothing about why');
    const logs = await repository('Log').getAllAsync((l) => l.feature === 'PRD-SEL-013');
    assert.ok(logs.length >= 1, 'the attempt is logged');

    // the same for the apply-for-vendor POST, scope seller application
    await addEntryAsync({
      subjectType: SUBJECT_TYPE.email,
      value: 'blocked.seller@example.com',
      scope: SCOPE.sellerapplication,
      reason: 'a previous fraud',
      createdBy: 'risk@example.com',
    });
    const applicant = await createCustomerAsync({
      email: 'blocked.seller@example.com', firstName: 'Blocked', lastName: 'Seller', roles: ['Registered'], phone: '+265994100099',
    });
    await withMarketplaceAsync(async () => {
      const application = await applyAsync({
        customer: applicant, name: 'Blocked Seller Ltd', termsAccepted: true,
      });
      assert.equal(application.ok, false);
      assert.equal(application.blocked, true);
      assert.equal(application.messageKey, 'Sel.Blocked');
      assert.equal((await repository('Vendor').getAllAsync((v) => v.name === 'Blocked Seller Ltd')).length, 0);
    });
  });

  test('AC-SEL-013-02-03', async () => {
    // "a subject matches an Active Block entry with scope login or all ... the SEL action filter
    //  refuses it with message Sel.Blocked before IAM authentication runs; IAM services are not
    //  overridden"
    const { customer } = await applicantAsync('sel-login-block');
    await addEntryAsync({
      subjectType: SUBJECT_TYPE.email,
      value: customer.email,
      scope: SCOPE.login,
      reason: 'account takeover',
      createdBy: 'risk@example.com',
    });
    const refused = await api.post('/api/identity/sign-in', { email: customer.email, password: 'demo' }, 'sel-login-blocked');
    assert.equal(refused.ok, false);
    assert.equal(refused.blocked, true);
    assert.equal(refused.refusedBy, 'PRD-SEL-013');
    assert.equal(refused.messageKey, 'Sel.Blocked');

    // the filter is SEL's; IAM's own services are not overridden (OVR-REG)
    const register = extensionRegister();
    const loginFilters = register.filter((e) => e.mechanism === 'action filter'
      && e.target === 'Nop.Web CustomerController.Login');
    assert.deepEqual([...new Set(loginFilters.map((e) => e.owner))], ['Product.SEL']);
    assert.ok(!register.some((e) => e.owner === 'Product.SEL'
      && /ICustomerRegistrationService|IAuthenticationService/.test(e.target ?? '')));
  });

  test('AC-SEL-013-02-04', async () => {
    // "a subject matches an Active Watch entry ... the action proceeds and a flag is raised in the
    //  review queue with the entry reason"
    const watched = await addEntryAsync({
      subjectType: SUBJECT_TYPE.email,
      value: 'watched.party@example.com',
      listType: LIST_TYPE.Watch,
      scope: SCOPE.all,
      reason: 'two disputed orders last month',
      createdBy: 'risk@example.com',
    });
    const gate = await gateAsync({
      scope: SCOPE.sellerapplication, action: 'apply', email: 'watched.party@example.com',
    });
    assert.equal(gate.ok, true, 'a watch stops nothing');
    assert.equal(gate.watched, true);
    const flags = await watchFlagsAsync({ status: 'Open' });
    const mine = flags.find((f) => Number(f.entryId) === Number(watched.entry.id));
    assert.ok(mine, 'the flag is in the review queue');
    assert.equal(mine.reason, 'two disputed orders last month', 'with the entry reason');
  });

  test('AC-SEL-013-01-03', async () => {
    // "a subject matches an Active Allow entry ... when a Watch rule would flag it, then no Watch
    //  flag is raised (BR-SEL-016)"
    await addEntryAsync({
      subjectType: SUBJECT_TYPE.email,
      value: 'allowed.party@example.com',
      listType: LIST_TYPE.Watch,
      reason: 'a watch that should be suppressed',
      createdBy: 'risk@example.com',
    });
    const allow = await addEntryAsync({
      subjectType: SUBJECT_TYPE.email,
      value: 'allowed.party@example.com',
      listType: LIST_TYPE.Allow,
      reason: 'a known good customer of ours',
      createdBy: 'risk@example.com',
    });
    const verdict = await matchAsync({ email: 'allowed.party@example.com' });
    assert.equal(verdict.blocked, false);
    assert.equal(verdict.watch, false, 'the allow entry suppresses the watch');
    assert.equal(Number(verdict.watchSuppressedBy), Number(allow.entry.id));
    const before = (await watchFlagsAsync({})).length;
    await gateAsync({ scope: SCOPE.all, action: 'order', email: 'allowed.party@example.com' });
    assert.equal((await watchFlagsAsync({})).length, before, 'and no flag is raised');
  });

  test('AC-SEL-013-02-05', async () => {
    // "the request IP matches an Active Block entry with scope all ... the response is HTTP 403
    //  with message Sel.Blocked"
    const added = await addEntryAsync({
      subjectType: SUBJECT_TYPE.ip,
      value: '203.0.113.7',
      scope: SCOPE.all,
      reason: 'scripted abuse',
      createdBy: 'risk@example.com',
    });
    const gate = await storefrontGateAsync({ ipAddress: '203.0.113.7' });
    assert.equal(gate.ok, false);
    assert.equal(gate.status, 403);
    assert.equal(gate.messageKey, 'Sel.Blocked');
    assert.equal(Number(gate.entryId), Number(added.entry.id));
    assert.equal((await storefrontGateAsync({ ipAddress: '203.0.113.8' })).ok, true);

    // an address range is matched too
    await addEntryAsync({
      subjectType: SUBJECT_TYPE.iprange,
      value: '198.51.100.10-198.51.100.20',
      scope: SCOPE.all,
      reason: 'a range of scripted abuse',
      createdBy: 'risk@example.com',
    });
    assert.equal((await storefrontGateAsync({ ipAddress: '198.51.100.15' })).ok, false);
    assert.equal((await storefrontGateAsync({ ipAddress: '198.51.100.25' })).ok, true);
  });

  test('AC-SEL-013-02-06', async () => {
    // "a mobile number or the request IP matches an Active Block entry with scope login or all ...
    //  when a native code-login action is called directly, without passing the login POST, then
    //  the same SEL action filter refuses it with message Sel.Blocked before a code is sent"
    const phone = '+265994100777';
    await addEntryAsync({
      subjectType: SUBJECT_TYPE.phone,
      value: phone,
      scope: SCOPE.login,
      reason: 'a stolen handset',
      createdBy: 'risk@example.com',
    });
    const { requestCodeAsync } = await import('../../packages/server/src/plugins/product-iam/services/otp.js');
    const refused = await requestCodeAsync({ recipient: phone, purpose: 'login', channel: 'sms' });
    assert.equal(refused.ok, false);
    assert.equal(refused.blocked, true);
    assert.equal(refused.refusedBy, 'PRD-SEL-013');
    assert.equal(refused.messageKey, 'Sel.Blocked');
    assert.equal(refused.challenge, null, 'no code was sent');

    // the same filter, not a second one
    const register = extensionRegister();
    const otpFilters = register.filter((e) => e.mechanism === 'action filter'
      && /SendOtp|CommonVerificationOtp/.test(e.target ?? ''));
    assert.ok(otpFilters.length >= 1);
    assert.deepEqual([...new Set(otpFilters.map((e) => e.feature))], ['PRD-SEL-013']);

    // and the appeal path: the subject appeals, someone else decides, the entry is revoked
    const entry = (await addEntryAsync({
      subjectType: SUBJECT_TYPE.email,
      value: 'appellant@example.com',
      reason: 'a mistaken block',
      createdBy: 'risk@example.com',
    })).entry;
    const appeal = await appealAsync({ entryId: entry.id, statement: 'this is not me', subject: 'appellant@example.com' });
    assert.equal(appeal.appeal.status, APPEAL_STATE.Open);
    const self = await decideAppealAsync({
      appealId: appeal.appeal.id, decision: 'uphold', reason: 'mine to decide', reviewer: 'risk@example.com',
    });
    assert.equal(self.ok, false, 'the person who created the entry does not decide the appeal');
    const decided = await decideAppealAsync({
      appealId: appeal.appeal.id,
      decision: 'uphold',
      reason: 'the identity documents cleared it',
      reviewer: 'compliance@example.com',
      gateways: (await import('@product/mocks')).messageGateways,
    });
    assert.equal(decided.decision, APPEAL_STATE.Upheld);
    assert.equal(decided.entryRevoked, true);
    assert.ok(SM_SEL_08.some((t) => t.to.includes(APPEAL_STATE.Upheld)));
    const view = await listsViewAsync({});
    assert.ok(view.platformCore, 'the lists are Platform core');
  });
});

/* ============================================= PRD-SEL-001 the application ============ */

describe('PRD-SEL-001 applying to sell', () => {
  test('AC-SEL-001-01-01', async () => {
    // "the applicant submits the native apply-for-vendor form ... a vendor record is created with
    //  Active = false, Customer.VendorId is set to it, the store owner receives
    //  VendorAccountApply.StoreOwnerNotification, and SEL records the application as Submitted"
    const { customer } = await applicantAsync('sel-apply');
    await withMarketplaceAsync(async () => {
      const applied = await applyAsync({
        customer,
        name: 'Chikondi Crafts Cooperative',
        email: 'hello@chikondi.example',
        description: 'Hand-made baskets from Salima',
        attributes: {},
        termsAccepted: true,
        ipAddress: '10.1.1.9',
        gateways: (await import('@product/mocks')).messageGateways,
      });
      assert.equal(applied.ok, true, applied.message ?? applied.warnings?.[0]?.message);
      assert.equal(applied.vendor.active, false, 'the vendor is created inactive');
      assert.equal(applied.application.status, APPLICATION_STATE.Submitted);
      assert.equal(applied.customerVendorIdSet, true);
      assert.match(applied.storeOwnerNotification, /VendorAccountApply.StoreOwnerNotification/);
      const fresh = await repository('Customer').getByIdAsync(Number(customer.id));
      assert.equal(Number(fresh.vendorId), Number(applied.vendor.id));
      const trail = await auditTrailAsync({ entity: 'SellerApplication', entityId: applied.application.id });
      assert.ok(trail.some((e) => e.event === 'AUD-SEL-001'));
      assert.ok(SM_SEL_01.some((t) => String(t.to).includes(APPLICATION_STATE.Submitted)));
      assert.equal(applied.hold.decision, SELLER_DECISION.decision);
    });
  });

  test('AC-SEL-001-01-02', async () => {
    // "a guest (not registered) opens the apply-for-vendor page ... the guest is asked to log in or
    //  register first; no vendor record is created"
    await withMarketplaceAsync(async () => {
      const before = (await repository('Vendor').getAllAsync(() => true)).length;
      const guest = await applyAsync({ customer: null, name: 'A Guest Business', termsAccepted: true });
      assert.equal(guest.ok, false);
      assert.equal(guest.challenge, true);
      assert.equal(guest.signInRequired, true);
      assert.equal(guest.redirectTo, '/login');
      assert.equal((await repository('Vendor').getAllAsync(() => true)).length, before);

      const page = await api.get('/api/sellers/apply', 'sel-guest-page');
      assert.equal(page.signInRequired, true);
    });
  });

  test('AC-SEL-001-01-03', async () => {
    // "a vendor attribute is configured as required ... the form is redisplayed with the attribute
    //  warning and no vendor record is created"
    const { customer } = await applicantAsync('sel-attribute');
    const attribute = await saveVendorAttributeAsync({
      name: 'Business registration number', controlType: 'TextBox', isRequired: true, actor: 'admin@example.com',
    });
    assert.equal(attribute.ok, true, attribute.message);
    try {
      await withMarketplaceAsync(async () => {
        const before = (await repository('Vendor').getAllAsync(() => true)).length;
        const missing = await applyAsync({ customer, name: 'No Number Ltd', termsAccepted: true, attributes: {} });
        assert.equal(missing.ok, false);
        assert.equal(missing.redisplayForm, true);
        assert.equal(missing.vendorCreated, false);
        assert.match(missing.warnings[0].message, /Business registration number is required/);
        assert.equal((await repository('Vendor').getAllAsync(() => true)).length, before, 'nothing was created');

        // AC-SEL-002-01-02: with the value given it is stored with the vendor
        const applied = await applyAsync({
          customer,
          name: 'No Number Ltd',
          termsAccepted: true,
          attributes: { [attribute.attribute.id]: 'BRN-99114' },
        });
        assert.equal(applied.ok, true, applied.warnings?.[0]?.message);
        assert.equal(applied.vendor.attributes[attribute.attribute.id], 'BRN-99114');
      });
      // the control types the native admin page excludes are refused here too (BR-SEL-004)
      for (const controlType of ATTRIBUTE_CONTROL_TYPES_EXCLUDED) {
        const refused = await saveVendorAttributeAsync({ name: `Bad ${controlType}`, controlType });
        assert.equal(refused.ok, false, `${controlType} is not a vendor attribute control type`);
        assert.equal(refused.rule, 'BR-SEL-004');
      }
    } finally {
      await repository('VendorAttribute').deleteAsync(attribute.attribute.id);
    }
  });

  test('AC-SEL-001-01-04', async () => {
    // "the application is Submitted or Under Review ... the seller application page shows the
    //  current status and the next required action; the applicant has no admin access"
    const { customer } = await applicantAsync('sel-status');
    const documentType = await saveDocumentTypeAsync({
      name: 'Trading licence', hasExpiry: true, actor: 'admin@example.com',
    });
    await withMarketplaceAsync(async () => {
      await applyAsync({ customer, name: 'Status Check Ltd', termsAccepted: true });
      const fresh = await repository('Customer').getByIdAsync(Number(customer.id));
      const status = await applicationStatusAsync({ customer: fresh });
      assert.equal(status.ok, true);
      assert.equal(status.applied, true);
      assert.equal(status.status, APPLICATION_STATE.Submitted);
      assert.match(status.nextAction, /Trading licence/, 'the next thing to do is named');
      assert.equal(status.adminAccess, false, 'no admin access until the seller is approved');
      assert.ok(status.documents.requirements.some((r) => r.name === 'Trading licence' && r.status === 'Missing'));
      assert.ok(status.history.length >= 1);
    });
    await repository('SellerDocumentType').deleteAsync(documentType.documentType.id);
  });

  test('AC-SEL-001-01-05', async () => {
    // "the vendor record was created but the SEL application record failed to save ... a vendor
    //  with Active = false and no application record is listed as Submitted (BR-SEL-002)"
    const orphan = await repository('Vendor').insertAsync({
      name: 'Orphaned Vendor Ltd', active: false, deleted: false, storeId: 1, createdOnUtc: new Date().toISOString(),
    });
    const listed = await applicationsAsync({});
    const mine = listed.find((a) => Number(a.vendorId) === Number(orphan.id));
    assert.ok(mine, 'the vendor is in the queue even with no application record');
    assert.equal(mine.status, APPLICATION_STATE.Submitted);
    assert.equal(mine.recordMissing, true);
    assert.equal(mine.rule, 'BR-SEL-002');
    const read = await applicationForVendorAsync(orphan.id);
    assert.equal(read.status, APPLICATION_STATE.Submitted);

    // a vendor created in admin gets a record Under Review from the insert event
    const created = await repository('Vendor').insertAsync({
      name: 'Admin Created Ltd', active: false, deleted: false, storeId: 1, createdOnUtc: new Date().toISOString(),
    });
    await publishAsync('EntityInsertedEvent<Vendor>', { vendor: created, actor: 'admin@example.com' });
    const recorded = await applicationForVendorAsync(created.id);
    assert.equal(recorded.status, APPLICATION_STATE.UnderReview);
    assert.equal(recorded.recordMissing, undefined);
  });

  test('AC-SEL-001-02-01', async () => {
    // "the client has not confirmed a marketplace ... the Marketplace pack plugin is not installed
    //  and AllowCustomersToApplyForVendorAccount is off; the apply-for-vendor page redirects to the
    //  home page (BR-SEL-001)"
    const state = await marketplaceStateAsync(1);
    assert.deepEqual(state.gaps, ['KG-01', 'MG-02']);
    assert.equal(state.decision, 'C-SELLER');
    const { customer } = await applicantAsync('sel-no-marketplace');
    const refused = await applyAsync({ customer, name: 'No Marketplace Ltd', termsAccepted: true });
    assert.equal(refused.ok, false);
    assert.equal(refused.marketplace, false);
    assert.equal(refused.redirectTo, '/');
    assert.equal(refused.rule, 'BR-SEL-001');

    // with the pack on but the native setting off, the page is still not there
    await withSettingsAsync({
      'sel.marketplace.enabled': true, 'vendorsettings.allowcustomerstoapplyforvendoraccount': false,
    }, async () => {
      const still = await applyAsync({ customer, name: 'No Marketplace Ltd', termsAccepted: true });
      assert.equal(still.ok, false);
      assert.equal(still.redirectTo, '/');
    });
  });
});

/* ============================================= PRD-SEL-006 the seller terms =========== */

describe('PRD-SEL-006 the seller agreement', () => {
  test('AC-SEL-006-01-01', async () => {
    // "TermsOfServiceEnabled is on and the topic is published ... the applicant submits without
    //  ticking acceptance, then the SEL action filter refuses the submission with message
    //  Sel.TermsRequired; no vendor record is created"
    const { customer } = await applicantAsync('sel-terms-missing');
    await withMarketplaceAsync(async () => {
      const before = (await repository('Vendor').getAllAsync(() => true)).length;
      const refused = await applyAsync({ customer, name: 'No Terms Ltd', termsAccepted: false });
      assert.equal(refused.ok, false);
      assert.equal(refused.messageKey, 'Sel.TermsRequired');
      assert.equal(refused.message, 'Please accept the seller terms to submit your application.');
      assert.equal(refused.vendorCreated, false);
      assert.match(refused.refusedBy, /the SEL filter on Nop.Web VendorController.ApplyVendor/);
      assert.equal((await repository('Vendor').getAllAsync(() => true)).length, before);
    });
  });

  test('AC-SEL-006-01-02', async () => {
    // "the applicant ticks acceptance ... SEL records the acceptance through IC-IAM-05
    //  RecordAcceptance with customer, vendor, policy system name, version, channel and IP
    //  address; IAM stores it and writes the audit event; SEL keeps no acceptance record of its own"
    const { customer } = await applicantAsync('sel-terms-accept');
    await withMarketplaceAsync(async () => {
      const applied = await applyAsync({
        customer, name: 'Terms Accepted Ltd', termsAccepted: true, ipAddress: '10.2.2.2',
      });
      assert.equal(applied.ok, true, applied.message);
      assert.equal(applied.termsAcceptance.ok, true);
      assert.equal(applied.termsAcceptance.selKeepsNoRecord, true);
      assert.match(applied.termsAcceptance.recordedBy, /IC-IAM-05 RecordAcceptance/);

      const acceptance = await repository('PolicyAcceptance').getOneAsync(
        (a) => Number(a.customerId) === Number(customer.id) && a.policySystemName === TERMS_POLICY,
      );
      assert.ok(acceptance, 'the record is IAM-016 s, not SEL s');
      assert.equal(Number(acceptance.vendorId), Number(applied.vendor.id));
      assert.equal(acceptance.ipAddress, '10.2.2.2');
      assert.ok(acceptance.versionNo, 'with the effective version from MKT-008');
      const trail = await auditTrailAsync({ entity: 'PolicyAcceptance', entityId: acceptance.id });
      assert.ok(trail.some((e) => e.area === 'IAM'), 'and IAM writes the audit entry');
      assert.equal((await repository('SellerTermsAcceptance').getAllAsync(() => true)).length, 0);
    });
  });

  test('AC-SEL-006-01-03', async () => {
    // "IC-IAM-05 HasAcceptedCurrent returns false ... when the reviewer approves or an
    //  administrator sets Active = true, then activation is refused (Sel.ActivationBlocked)"
    const { customer } = await applicantAsync('sel-activation');
    await withMarketplaceAsync(async () => {
      // an application that never accepted the terms: the vendor is created in admin
      const applied = await applyAsync({
        customer: null, createdInAdmin: true, name: 'Unaccepted Terms Ltd', actor: 'admin@example.com',
      });
      const gate = await activationGateAsync({
        vendorId: applied.vendor.id, active: true, action: 'Edit', actor: 'admin@example.com',
      });
      assert.equal(gate.ok, false);
      assert.equal(gate.messageKey, 'Sel.ActivationBlocked');
      assert.equal(gate.rule, 'BR-SEL-002');
      assert.ok(gate.conditionsUnmet.some((c) => /terms/.test(c)), 'the terms are one of the open items');
      const trail = await auditTrailAsync({ entity: 'Vendor', entityId: applied.vendor.id });
      assert.ok(trail.some((e) => e.event === 'AUD-SEL-012'), 'the refusal is audited');

      // with the application approved and the terms accepted, the gate allows it
      await setApplicationStatusAsync({
        vendorId: applied.vendor.id, to: APPLICATION_STATE.Approved, by: 'compliance@example.com',
      });
      const owner = await repository('Customer').getByIdAsync(Number(customer.id));
      await repository('Customer').updateAsync({ ...owner, vendorId: applied.vendor.id });
      await recordTermsAcceptanceAsync({ customerId: customer.id, vendorId: applied.vendor.id });
      const allowed = await activationGateAsync({ vendorId: applied.vendor.id, active: true, action: 'Edit' });
      assert.equal(allowed.ok, true);

      // and an approved seller leaves by suspension, not by deactivation or deletion
      const deactivate = await activationGateAsync({ vendorId: applied.vendor.id, active: false, action: 'Edit' });
      assert.equal(deactivate.messageKey, 'Sel.UseSuspension');
      const deleted = await activationGateAsync({ vendorId: applied.vendor.id, action: 'Delete' });
      assert.equal(deleted.messageKey, 'Sel.UseSuspension');
    });
  });

  test('AC-SEL-006-01-04', async () => {
    // "a new PolicyVersion becomes Effective with the re-acceptance flag set ... the owner is
    //  redirected to the seller terms acceptance page and seller portal pages stay blocked until
    //  the owner accepts"
    const { customer } = await applicantAsync('sel-reaccept');
    await withMarketplaceAsync(async () => {
      const applied = await applyAsync({ customer, name: 'Reacceptance Ltd', termsAccepted: true });
      const fresh = await repository('Customer').getByIdAsync(Number(customer.id));
      assert.equal((await reacceptanceGateAsync({ customer: fresh })).prompt, false, 'nothing to ask yet');

      // MKT-008 publishes a new version that has to be accepted again
      await repository('PolicyVersion').insertAsync({
        policySystemName: TERMS_POLICY,
        versionNo: 99,
        published: true,
        reacceptanceRequired: true,
        storeId: 1,
        createdOnUtc: new Date().toISOString(),
      });
      const gate = await reacceptanceGateAsync({ customer: fresh });
      assert.equal(gate.ok, false);
      assert.equal(gate.prompt, true);
      assert.equal(gate.portalBlocked, true);
      assert.equal(gate.redirectTo, '/account/seller/terms');
      assert.match(gate.checkedThrough, /IC-IAM-05 HasAcceptedCurrent/);

      await recordTermsAcceptanceAsync({ customerId: customer.id, vendorId: applied.vendor.id });
      const after = await reacceptanceGateAsync({ customer: fresh });
      assert.equal(after.prompt, false, 'once accepted the portal opens again');
      assert.equal(Number(after.version), 99);
    });
  });

  test('AC-SEL-006-01-05', async () => {
    // "a new PolicyVersion becomes Effective without the re-acceptance flag ... no prompt is shown;
    //  new applicants accept the new version"
    const { customer } = await applicantAsync('sel-no-reaccept');
    await withMarketplaceAsync(async () => {
      await applyAsync({ customer, name: 'Quiet Version Ltd', termsAccepted: true });
      const fresh = await repository('Customer').getByIdAsync(Number(customer.id));
      await repository('PolicyVersion').insertAsync({
        policySystemName: TERMS_POLICY,
        versionNo: 120,
        published: true,
        reacceptanceRequired: false,
        storeId: 1,
        createdOnUtc: new Date().toISOString(),
      });
      const gate = await reacceptanceGateAsync({ customer: fresh });
      assert.equal(gate.prompt, false, 'the seller is not asked again');

      // a new applicant accepts the new version
      const next = await applicantAsync('sel-new-version');
      const applied = await applyAsync({ customer: next.customer, name: 'New Version Ltd', termsAccepted: true });
      const acceptance = await repository('PolicyAcceptance').getOneAsync(
        (a) => Number(a.customerId) === Number(next.customer.id) && a.policySystemName === TERMS_POLICY,
      );
      assert.equal(Number(acceptance.versionNo), 120, 'the version in force when they applied');
      assert.equal(applied.ok, true);
      const state = await termsStateAsync({ customerId: next.customer.id, vendorId: applied.vendor.id });
      assert.equal(state.accepted, true);
      assert.match(state.versionFrom, /IC-MKT-03/);
    });
  });
});

/* ============================================= PRD-SEL-002 the documents ============== */

describe('PRD-SEL-002 the papers a seller has to show', () => {
  let documentType;
  before(async () => {
    documentType = (await saveDocumentTypeAsync({
      name: 'Company registration', hasExpiry: true, alertLeadDays: 30, actor: 'admin@example.com',
    })).documentType;
  });

  const pdf = () => Buffer.from('%PDF-1.4 a scan of the certificate', 'utf8');

  async function sellerAsync(label) {
    const { customer } = await applicantAsync(label);
    const applied = await withMarketplaceAsync(async () => applyAsync({
      customer, name: `${label} Ltd`, termsAccepted: true,
    }));
    assert.equal(applied.ok, true, applied.message ?? applied.warnings?.[0]?.message);
    return {
      customer: await repository('Customer').getByIdAsync(Number(customer.id)),
      vendor: applied.vendor,
    };
  }

  test('AC-SEL-002-01-01', async () => {
    // "the seller type and tier require document types A and B ... A and B are listed as required
    //  with status Missing; each upload is stored through IC-DOC-03 Store ... and the document
    //  becomes Uploaded (SM-SEL-03)"
    const second = await saveDocumentTypeAsync({ name: 'Tax clearance', hasExpiry: true, actor: 'admin@example.com' });
    const { vendor, customer } = await sellerAsync('docs-upload');
    const before = await requirementsAsync({ vendorId: vendor.id });
    const names = before.requirements.map((r) => r.name);
    assert.ok(names.includes('Company registration') && names.includes('Tax clearance'));
    assert.ok(before.requirements.every((r) => r.status === 'Missing'));

    const uploaded = await uploadAsync({
      vendorId: vendor.id,
      typeId: documentType.id,
      fileName: 'registration.pdf',
      contentType: 'application/pdf',
      bytes: pdf(),
      issuedOn: '2026-01-15',
      expiresOn: daysFromNow(400),
      actor: customer.email,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    assert.equal(uploaded.ok, true, uploaded.message);
    assert.equal(uploaded.document.status, DOCUMENT_STATE.Uploaded);
    assert.equal(uploaded.document.version, 1);
    assert.ok(uploaded.download.id, 'the file is stored');
    assert.match(uploaded.storedThrough, /IC-DOC-03 Store/);
    assert.equal(uploaded.docRecord.owner, `Vendor ${vendor.id}`);
    const after = await requirementsAsync({ vendorId: vendor.id });
    assert.equal(after.requirements.find((r) => r.name === 'Company registration').status, DOCUMENT_STATE.Uploaded);
    assert.ok(SM_SEL_03.some((t) => t.to === DOCUMENT_STATE.Uploaded));
    await repository('SellerDocumentType').deleteAsync(second.documentType.id);
  });

  test('AC-SEL-002-01-02', async () => {
    // "identity and business registration details are configured as required vendor attributes ...
    //  the values are stored with the vendor and shown to compliance staff on the application"
    const attribute = await saveVendorAttributeAsync({
      name: 'Tax identification number', controlType: 'TextBox', isRequired: true, actor: 'admin@example.com',
    });
    try {
      const { customer } = await applicantAsync('docs-attributes');
      const applied = await withMarketplaceAsync(async () => applyAsync({
        customer,
        name: 'Attribute Seller Ltd',
        termsAccepted: true,
        attributes: { [attribute.attribute.id]: 'TIN-554120' },
      }));
      assert.equal(applied.ok, true, applied.warnings?.[0]?.message);
      const vendor = await repository('Vendor').getByIdAsync(Number(applied.vendor.id));
      assert.equal(vendor.attributes[attribute.attribute.id], 'TIN-554120', 'stored with the vendor');

      const seen = await api.get(`/api/sellers/admin/applications/${vendor.id}`, SESSIONS.compliance);
      assert.equal(seen.ok, true);
      assert.equal(seen.vendorAttributeValues[attribute.attribute.id], 'TIN-554120',
        'and shown to compliance staff on the application');
      assert.ok(seen.attributes.some((a) => a.name === 'Tax identification number' && a.isRequired === true));
    } finally {
      await repository('VendorAttribute').deleteAsync(attribute.attribute.id);
    }
  });

  test('AC-SEL-002-02-01', async () => {
    // "a document is Uploaded ... compliance staff accept it, request resubmission with a reason,
    //  or reject it with a reason ... the reason is mandatory for the last two and is shown to the
    //  seller; the action is audited (AUD-SEL-002)"
    const { vendor, customer } = await sellerAsync('docs-review');
    const uploaded = await uploadAsync({
      vendorId: vendor.id,
      typeId: documentType.id,
      fileName: 'registration.pdf',
      contentType: 'application/pdf',
      bytes: pdf(),
      expiresOn: daysFromNow(300),
      actor: customer.email,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    const noReason = await reviewAsync({ documentId: uploaded.document.id, decision: 'resubmit' });
    assert.equal(noReason.ok, false);
    assert.equal(noReason.reasonRequired, true);

    const asked = await reviewAsync({
      documentId: uploaded.document.id,
      decision: 'resubmit',
      reason: 'the scan is cut off at the bottom',
      actor: 'compliance@example.com',
      gateways: (await import('@product/mocks')).messageGateways,
    });
    assert.equal(asked.ok, true);
    assert.equal(asked.decision, DOCUMENT_STATE.ResubmitRequested);
    assert.equal(asked.reasonShownToSeller, 'the scan is cut off at the bottom');
    const trail = await auditTrailAsync({ entity: 'SellerDocument', entityId: uploaded.document.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-002' && e.after?.decision === DOCUMENT_STATE.ResubmitRequested));
    const sent = await deliveriesAsync();
    assert.ok(sent.some((d) => d.event === 'Sel.Core.DocumentResubmissionRequested'), 'the seller is told');

    // and the review queue is what compliance works from
    const queue = await reviewQueueAsync({});
    assert.equal(queue.ok, true);
    assert.ok(queue.documentTypes.some((t) => Number(t.id) === Number(documentType.id)));
  });

  test('AC-SEL-002-02-02', async () => {
    // "the document was ResubmitRequested ... the new version becomes Uploaded and the old version
    //  is kept as Superseded"
    const { vendor, customer } = await sellerAsync('docs-version');
    const first = await uploadAsync({
      vendorId: vendor.id,
      typeId: documentType.id,
      fileName: 'first.pdf',
      contentType: 'application/pdf',
      bytes: pdf(),
      expiresOn: daysFromNow(300),
      actor: customer.email,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    await reviewAsync({
      documentId: first.document.id, decision: 'resubmit', reason: 'unreadable', actor: 'compliance@example.com',
    });
    const second = await uploadAsync({
      vendorId: vendor.id,
      typeId: documentType.id,
      fileName: 'second.pdf',
      contentType: 'application/pdf',
      bytes: pdf(),
      expiresOn: daysFromNow(300),
      actor: customer.email,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    assert.equal(second.document.status, DOCUMENT_STATE.Uploaded);
    assert.equal(second.document.version, 2);
    assert.equal(Number(second.supersededId), Number(first.document.id));
    const old = await repository('SellerDocument').getByIdAsync(Number(first.document.id));
    assert.equal(old.status, DOCUMENT_STATE.Superseded, 'the old version is kept');
    assert.equal(Number(old.supersededById), Number(second.document.id));
  });

  test('AC-SEL-002-03-01', async () => {
    // "the administrator adds a required vendor attribute or a document type required for a tier
    //  ... new applications and the checklist of existing sellers in that tier show the new
    //  requirement without a code change; the change is audited (AUD-SEL-005)"
    const { vendor } = await sellerAsync('docs-config');
    const application = await repository('SellerApplication')
      .getOneAsync((a) => Number(a.vendorId) === Number(vendor.id));
    await repository('SellerApplication').updateAsync({ ...application, tierId: 7 });
    const before = await requirementsAsync({ vendorId: vendor.id });
    assert.ok(!before.requirements.some((r) => r.name === 'Export permit'));

    const added = await saveDocumentTypeAsync({
      name: 'Export permit', hasExpiry: true, requiredForTiers: [7], actor: 'admin@example.com',
    });
    assert.equal(added.ok, true);
    const after = await requirementsAsync({ vendorId: vendor.id });
    assert.ok(after.requirements.some((r) => r.name === 'Export permit' && r.status === 'Missing'),
      'the checklist shows the new requirement with no code change');
    const trail = await auditTrailAsync({ entity: 'SellerDocumentType', entityId: added.documentType.id });
    assert.ok(trail.some((e) => e.event === 'AUD-SEL-005'));

    // a seller in another tier is not asked for it
    const other = await sellerAsync('docs-config-other');
    const otherRequirements = await requirementsAsync({ vendorId: other.vendor.id });
    assert.ok(!otherRequirements.requirements.some((r) => r.name === 'Export permit'));
    await repository('SellerDocumentType').deleteAsync(added.documentType.id);
  });

  test('AC-SEL-002-04-01', async () => {
    // "a document is Accepted and its expiry date is within the configured alert lead time ... the
    //  document becomes ExpiringSoon and the seller and compliance staff are notified"
    const lead = await alertLeadDaysAsync({ storeId: 1 });
    assert.equal(lead.key, 'sel.documents.alertleaddays');
    assert.equal(lead.notStatedInSource, true, 'how long before expiry is a client value, not stated');

    const { vendor, customer } = await sellerAsync('docs-expiring');
    const uploaded = await uploadAsync({
      vendorId: vendor.id,
      typeId: documentType.id,
      fileName: 'registration.pdf',
      contentType: 'application/pdf',
      bytes: pdf(),
      expiresOn: daysFromNow(10),
      actor: customer.email,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    await reviewAsync({ documentId: uploaded.document.id, decision: 'accept', actor: 'compliance@example.com' });
    const task = await runExpiryTaskAsync({ gateways: (await import('@product/mocks')).messageGateways });
    const flagged = task.expiringSoon.find((d) => Number(d.id) === Number(uploaded.document.id));
    assert.ok(flagged, 'the document is inside the 30-day lead time of its type');
    assert.equal(flagged.status, DOCUMENT_STATE.ExpiringSoon);
    const sent = await deliveriesAsync();
    const notices = sent.filter((d) => d.event === 'Sel.DocumentExpiring.SellerNotification');
    assert.ok(notices.length >= 2, 'the seller and compliance staff are both told');
    assert.ok(selEventCodesRegistered().find((c) => c.code === 'Sel.DocumentExpiring.SellerNotification').registered);
  });

  test('AC-SEL-002-04-02', async () => {
    // "an Accepted or ExpiringSoon document reaches its expiry date with no accepted renewal ...
    //  the document becomes Expired; if the client setting 'pause listings on expiry' is on, SEL
    //  requests a listing pause with reason DocumentExpired (IC-SEL-01)"
    const setting = await pauseOnExpiryAsync(1);
    assert.equal(setting.key, 'sel.documents.pauseonexpiry');
    assert.equal(setting.notStatedInSource, true);

    const { vendor, customer } = await sellerAsync('docs-expired');
    const uploaded = await uploadAsync({
      vendorId: vendor.id,
      typeId: documentType.id,
      fileName: 'registration.pdf',
      contentType: 'application/pdf',
      bytes: pdf(),
      expiresOn: daysFromNow(-1),
      actor: customer.email,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    await reviewAsync({ documentId: uploaded.document.id, decision: 'accept', actor: 'compliance@example.com' });
    const task = await withSettingsAsync({ 'sel.documents.pauseonexpiry': true }, async () => runExpiryTaskAsync({
      gateways: (await import('@product/mocks')).messageGateways,
    }));
    const expired = task.expired.find((d) => Number(d.id) === Number(uploaded.document.id));
    assert.ok(expired, 'the document is past its date');
    assert.equal(expired.status, DOCUMENT_STATE.Expired);
    const paused = task.pauseRequested.find((p) => Number(p.vendorId) === Number(vendor.id));
    assert.ok(paused, 'a pause was requested');
    assert.equal(paused.reason, PAUSE_REASON.DocumentExpired);

    // BR-SEL-005: SEL asks CAT-022 and never sets Published itself
    const request = await requestPauseAsync({
      vendorId: vendor.id, reason: PAUSE_REASON.DocumentExpired, actor: 'system',
    });
    assert.equal(request.selSetsPublished, false);
    assert.equal(request.rule, 'BR-SEL-005');
    assert.match(request.contract, /IC-SEL-01/);
    const register = extensionRegister();
    assert.ok(!register.some((e) => e.owner === 'Product.SEL' && /IProductService/.test(e.target ?? '')),
      'SEL registers no product-service override');

    // and an accepted renewal clears it
    const renewal = await uploadAsync({
      vendorId: vendor.id,
      typeId: documentType.id,
      fileName: 'renewed.pdf',
      contentType: 'application/pdf',
      bytes: pdf(),
      expiresOn: daysFromNow(365),
      actor: customer.email,
      supersedesId: uploaded.document.id,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    const accepted = await reviewAsync({
      documentId: renewal.document.id, decision: 'accept', actor: 'compliance@example.com',
    });
    assert.equal(accepted.pauseCleared.cleared, true, 'nothing of this seller is expired any more');
  });

  test('AC-SEL-002-01-03', async () => {
    // "a user other than the seller, its staff, compliance staff or an administrator requests a
    //  seller document file ... access is denied and the attempt is logged ... SEL adds no filter
    //  of its own on those actions"
    const { vendor, customer } = await sellerAsync('docs-access');
    const uploaded = await uploadAsync({
      vendorId: vendor.id,
      typeId: documentType.id,
      fileName: 'registration.pdf',
      contentType: 'application/pdf',
      bytes: pdf(),
      expiresOn: daysFromNow(200),
      actor: customer.email,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    const stranger = (await applicantAsync('docs-stranger')).customer;
    const denied = await downloadRuleAsync({ downloadId: uploaded.download.id, customer: stranger });
    assert.equal(denied.applies, true);
    assert.equal(denied.allowed, false);
    assert.equal(denied.logged, true);
    assert.equal(denied.decision, 'SINGLE-FILTER');
    assert.match(denied.owner, /PRD-SEC-002/);

    // the owning vendor's user, compliance staff and an administrator may open it
    assert.equal((await downloadRuleAsync({ downloadId: uploaded.download.id, customer })).allowed, true);
    const compliance = await repository('Customer').getOneAsync((c) => c.email === 'compliance@example.com');
    assert.equal((await downloadRuleAsync({ downloadId: uploaded.download.id, customer: compliance })).allowed, true);
    const admin = await repository('Customer').getOneAsync((c) => c.email === 'admin@example.com');
    assert.equal((await downloadRuleAsync({ downloadId: uploaded.download.id, customer: admin })).allowed, true);

    // the rule is a provider of the SEC-002 filter; SEL registers no download filter of its own
    assert.ok(providers('SEC-002.DownloadOwnership').some((p) => p.feature === 'PRD-SEL-002'));
    const register = extensionRegister();
    assert.ok(!register.some((e) => e.owner === 'Product.SEL' && /DownloadController/.test(e.target ?? '')));
  });

  test('AC-SEL-002-01-04', async () => {
    // "the seller already holds a valid vault document of a required type ... it satisfies the
    //  requirement without a new upload and is reviewed as above; an expired vault document is not
    //  accepted"
    const { vendor, customer } = await sellerAsync('docs-vault');
    const held = await uploadAsync({
      vendorId: vendor.id,
      typeId: documentType.id,
      fileName: 'held.pdf',
      contentType: 'application/pdf',
      bytes: pdf(),
      expiresOn: daysFromNow(200),
      actor: customer.email,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    await reviewAsync({ documentId: held.document.id, decision: 'accept', actor: 'compliance@example.com' });

    const attached = await attachExistingAsync({
      vendorId: vendor.id, typeId: documentType.id, documentId: held.document.id, actor: customer.email,
    });
    assert.equal(attached.ok, true, attached.message);
    assert.equal(attached.noNewUpload, true);
    assert.equal(attached.document.status, DOCUMENT_STATE.Uploaded, 'and it is reviewed as any other');
    assert.equal(Number(attached.document.downloadId), Number(held.document.downloadId), 'the same file');

    // an expired one is not accepted
    const expired = await repository('SellerDocument').insertAsync({
      vendorId: vendor.id,
      typeId: documentType.id,
      typeName: documentType.name,
      status: DOCUMENT_STATE.Accepted,
      expiresOn: daysFromNow(-5),
      version: 1,
      storeId: 1,
      createdOnUtc: new Date().toISOString(),
    });
    const refused = await attachExistingAsync({
      vendorId: vendor.id, typeId: documentType.id, documentId: expired.id,
    });
    assert.equal(refused.ok, false);
    assert.equal(refused.expired, true);
  });

  test('AC-SEL-002-01-05', async () => {
    // "the ADM-008 upload policy for the context 'seller document' does not allow the file type, or
    //  the file is larger than its maximum ... IC-DOC-03 Store refuses it before anything is
    //  stored, with message Adm.UploadTypeNotAllowed or Adm.UploadTooLarge; SEL keeps no type or
    //  size check of its own"
    const contexts = await uploadContextsAsync();
    const context = contexts.find((c) => c.code === UPLOAD_CONTEXT);
    assert.ok(context, 'SEL registered the upload context');
    assert.equal(context.owningFeature, 'PRD-SEL-002');

    const { vendor, customer } = await sellerAsync('docs-upload-policy');
    const documentsBefore = (await repository('SellerDocument')
      .getAllAsync((d) => Number(d.vendorId) === Number(vendor.id))).length;
    const wrongType = await uploadAsync({
      vendorId: vendor.id,
      typeId: documentType.id,
      fileName: 'registration.exe',
      contentType: 'application/octet-stream',
      bytes: Buffer.from('MZ not a document', 'utf8'),
      actor: customer.email,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    assert.equal(wrongType.ok, false);
    assert.equal(wrongType.refusedByUploadCheck, true);
    assert.equal(wrongType.messageKey, 'Adm.UploadTypeNotAllowed');
    assert.equal(wrongType.stored, false);
    assert.match(wrongType.owner, /PRD-ADM-008/);

    const tooLarge = await uploadAsync({
      vendorId: vendor.id,
      typeId: documentType.id,
      fileName: 'registration.pdf',
      contentType: 'application/pdf',
      bytes: Buffer.concat([pdf(), Buffer.alloc(9 * 1024 * 1024, 32)]),
      actor: customer.email,
      antivirus: mockRegistry['Antivirus.Engine'],
    });
    assert.equal(tooLarge.ok, false);
    assert.equal(tooLarge.messageKey, 'Adm.UploadTooLarge');
    assert.equal(
      (await repository('SellerDocument').getAllAsync((d) => Number(d.vendorId) === Number(vendor.id))).length,
      documentsBefore,
      'nothing was stored either time',
    );
  });
});
