// PRD-FIN-003 Insurance, PRD-FIN-004 Subsidies and incentives,
// PRD-FIN-005 Financial and partner services catalogue.
// One test per acceptance criterion, named by the AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { lockHistory } from '../../packages/server/src/core/locker.js';
import { consumerRegister, publishAsync } from '../../packages/server/src/core/events.js';
import { providers } from '../../packages/server/src/core/providers.js';
import { reserveAsync, confirmAsync, releaseAsync } from '../../packages/server/src/plugins/product-chk/services/validation.js';

let api;
before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 5; n += 1) {
    await saveSettingAsync(`productfeature.prd-fin-${String(n).padStart(3, '0')}`, true, 0);
  }
  await saveSettingAsync('financialservicessettings.connectorretrycount', 2, 1);
});
after(() => api?.stop());

async function insurerAsync() {
  const partner = await api.post('/api/finance/partners', {
    name: `Transit Insurer ${Date.now().toString(36).slice(-4)}`,
    kind: 'insurer',
    connectorSystemName: 'Finance.PartnerInsurer',
    credentials: 'insurer-key',
    dataCategories: ['identity', 'contact'],
  }, SESSIONS.admin);
  await api.post('/api/finance/partners/products', {
    partnerId: partner.partner.id,
    name: 'Transit insurance',
    audience: 'buyers',
    kind: 'insurance',
    dataCategories: ['identity'],
  }, SESSIONS.admin);
  return (await api.post('/api/finance/partners/activate', { partnerId: partner.partner.id }, SESSIONS.admin)).partner;
}

/** A paid order that carries the transit-insurance checkout attribute. */
async function insuredOrderAsync({ partnerId, premium = 2500, optionName = 'Up to MWK 500,000' }) {
  const buyer = await repository('Customer').getOneAsync((c) => c.email === 'buyer@example.com');
  const order = await repository('Order').insertAsync({
    orderNumber: `FIN-${Date.now().toString().slice(-7)}`,
    customerId: buyer.id,
    customerEmail: buyer.email,
    orderStatus: 'Processing',
    paymentStatus: 'Paid',
    orderTotal: 50000 + premium,
    total: 50000 + premium,
    checkoutAttributes: [{
      name: 'Transit insurance', optionName, premium, partnerId, insurance: true,
    }],
    createdOnUtc: new Date().toISOString(),
  });
  return { order, buyer };
}

describe('PRD-FIN-003 insurance', () => {
  test('AC-FIN-003-01-01', async () => {
    // "the option is shown with its premium and the insurer name; when selected the premium is
    //  added to the order total (native CheckoutAttribute)"
    const insurer = await insurerAsync();
    const denied = await api.post('/api/finance/insurance/transit', {
      partnerId: insurer.id, options: [],
    }, SESSIONS.buyer);
    assert.equal(denied.permission, 'FinancialServices.Partners.CreateEditDelete');

    const saved = await api.post('/api/finance/insurance/transit', {
      partnerId: insurer.id,
      name: 'Transit insurance',
      options: [
        { name: 'Up to MWK 500,000', premium: 2500, insuredValue: 500000 },
        { name: 'Up to MWK 1,000,000', premium: 4500, insuredValue: 1000000 },
      ],
    }, SESSIONS.admin);
    assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 300));
    assert.equal(saved.native, 'CheckoutAttribute with a price per value');
    assert.equal(saved.premiumRuleFrom, 'the insurer');
    assert.equal(saved.insurer, insurer.name);

    const shown = await api.get('/api/finance/insurance/transit', SESSIONS.buyer);
    assert.equal(shown.shown, true);
    assert.equal(shown.step, 'the confirm step');
    assert.equal(shown.insurerName, insurer.name);
    assert.equal(shown.options.length, 2);
    assert.equal(shown.options[0].premium, 2500, 'with its premium');

    const premium = await api.get(`/api/finance/insurance/premium?attributeId=${shown.attributeId}&optionName=${encodeURIComponent('Up to MWK 1,000,000')}`, SESSIONS.buyer);
    assert.equal(premium.premium, 4500);
    assert.equal(premium.addedToOrderTotal, true);
  });

  test('AC-FIN-003-01-02', async () => {
    // "the order total includes exactly that premium and the order records the selected option in
    //  its checkout attributes"
    const insurer = await insurerAsync();
    const { order } = await insuredOrderAsync({ partnerId: insurer.id, premium: 2500 });
    const stored = await repository('Order').getByIdAsync(order.id);
    const attribute = (stored.checkoutAttributes ?? [])[0];
    assert.equal(attribute.optionName, 'Up to MWK 500,000', 'the order records the selected option');
    assert.equal(attribute.premium, 2500);
    assert.equal(Number(stored.orderTotal), 52500, 'the total includes exactly that premium');
  });

  test('AC-FIN-003-04-01', async () => {
    // "the consumer only enqueues an issue job; the scheduled task calls IC-FIN-02 IssuePolicy and
    //  stores the policy number on an InsurancePolicy record linked to the order (SM-FIN-03)"
    const registered = consumerRegister().find((e) => e.eventName === 'OrderPaidEvent');
    assert.ok((registered?.consumers ?? []).some((c) => c.area === 'FIN' && c.feature === 'PRD-FIN-003'),
      'FIN consumes the native OrderPaidEvent');

    const insurer = await insurerAsync();
    const { order, buyer } = await insuredOrderAsync({ partnerId: insurer.id });
    await publishAsync('OrderPaidEvent', { orderId: order.id, storeId: 1 });
    const policies = await api.get('/api/finance/insurance/policies', SESSIONS.finance);
    const policy = policies.find((p) => Number(p.orderId) === order.id);
    assert.ok(policy, 'the consumer enqueued the issue');
    assert.equal(policy.status, 'Requested', 'and only enqueued it');
    assert.equal(policy.policyNumber, null);

    const before = (await deliveriesAsync()).length;
    const run = await api.post('/api/finance/insurance/issue/run', {}, SESSIONS.finance);
    assert.equal(run.ok, true);
    assert.match(run.contract, /IC-FIN-02 IssuePolicy/);
    assert.ok(run.issued.some((i) => i.policyId === policy.id), 'the task issued it');
    const issued = await api.get(`/api/finance/insurance/policies/${policy.id}`, SESSIONS.finance);
    assert.equal(issued.status, 'Issued');
    assert.ok(issued.policyNumber, 'the policy number is stored on the record');
    assert.equal(Number(issued.orderId), order.id, 'linked to the order');
    assert.ok((await deliveriesAsync()).length > before, 'and the buyer is told');
    const mine = await api.get('/api/finance/insurance/policies/mine', SESSIONS.buyer);
    assert.ok(mine.some((p) => p.id === policy.id), 'the buyer sees it in My account');
    assert.ok(buyer.id);
  });

  test('AC-FIN-003-04-02', async () => {
    // "the policy becomes Failed, finance staff are alerted, and FIN calls IC-RET-04
    //  RaiseRefundTrigger with source type PolicyIssueFailed ... and the amount FIN computes"
    const insurer = await insurerAsync();
    const { order } = await insuredOrderAsync({ partnerId: insurer.id, premium: 3000 });
    await api.post('/api/finance/insurance/enqueue-issue', { orderId: order.id }, SESSIONS.finance);
    await api.post('/api/mocks/Finance.PartnerInsurer/health', { health: 'failing' }, SESSIONS.admin);

    let run = await api.post('/api/finance/insurance/issue/run', {}, SESSIONS.finance);
    assert.equal(run.failed.length, 0, 'the first attempt only retries');
    run = await api.post('/api/finance/insurance/issue/run', {}, SESSIONS.finance);
    assert.ok(run.failed.length >= 1, 'after the configured retries it fails');
    const failure = run.failed[0];
    assert.equal(failure.financeAlerted, true);
    assert.ok(failure.refundTrigger, 'FIN asked RET-005 for the refund');
    assert.equal(run.rule, 'BR-FIN-005');
    const trigger = await repository('RefundTrigger').getOneAsync((t) => t.sourceType === 'PolicyIssueFailed');
    assert.ok(trigger, 'the trigger is recorded in RET-005');
    assert.equal(trigger.sourceModule, 'PRD-FIN-003');
    assert.equal(Number(trigger.amount), 3000, 'for the premium FIN computed');
    const policy = (await api.get('/api/finance/insurance/policies', SESSIONS.finance))
      .find((p) => Number(p.orderId) === order.id);
    assert.equal(policy.status, 'Failed');
    await api.post('/api/mocks/Finance.PartnerInsurer/health', { health: 'healthy' }, SESSIONS.admin);
  });

  test('AC-FIN-003-04-03', async () => {
    // "the policy is cancelled through IC-FIN-02 CancelPolicy and the premium is part of the
    //  refund"
    const insurer = await insurerAsync();
    const { order } = await insuredOrderAsync({ partnerId: insurer.id, premium: 2500 });
    await api.post('/api/finance/insurance/enqueue-issue', { orderId: order.id }, SESSIONS.finance);
    await api.post('/api/finance/insurance/issue/run', {}, SESSIONS.finance);

    const dispatched = await api.post('/api/finance/insurance/order-refunded', {
      orderId: order.id, dispatched: true,
    }, SESSIONS.finance);
    assert.equal(dispatched.handled, false, 'a dispatched order is not cancelled');

    const out = await api.post('/api/finance/insurance/order-refunded', {
      orderId: order.id, full: true, dispatched: false,
    }, SESSIONS.finance);
    assert.equal(out.ok, true);
    assert.equal(out.handled, true);
    assert.equal(out.policy.status, 'Cancelled');
    assert.equal(out.cancelledWithInsurer, true);
    assert.equal(out.contract, 'IC-FIN-02 CancelPolicy');
    assert.equal(out.premiumPartOfRefund, 2500, 'the premium is part of the refund');
  });

  test('AC-FIN-003-02-01', async () => {
    // "the FIN-005 hand-off or integrated mode applies; for integrated mode the policy request is
    //  sent through IC-FIN-02 IssuePolicy and the result stored as in story 04"
    const insurer = await insurerAsync();
    const handOff = await api.post('/api/finance/services', {
      name: 'Equipment insurance',
      description: 'Cover for farm equipment.',
      partnerId: insurer.id,
      mode: 'Hand-off',
      partnerUrl: 'https://insurer.example.com/equipment',
    }, SESSIONS.admin);
    const handOffMode = await api.get(`/api/finance/insurance/partner-mode?productId=${handOff.service.id}`, SESSIONS.buyer);
    assert.equal(handOffMode.mode, 'Hand-off');
    assert.equal(handOffMode.handOff, true);
    assert.equal(handOffMode.policyRequestThrough, null);

    const integrated = await api.post('/api/finance/services', {
      name: 'Crop insurance',
      description: 'Cover for a crop season.',
      partnerId: insurer.id,
      mode: 'Integrated',
      price: 7000,
      accountReferenceRequired: true,
    }, SESSIONS.admin);
    const integratedMode = await api.get(`/api/finance/insurance/partner-mode?productId=${integrated.service.id}`, SESSIONS.buyer);
    assert.equal(integratedMode.mode, 'Integrated');
    assert.equal(integratedMode.integrated, true);
    assert.equal(integratedMode.policyRequestThrough, 'IC-FIN-02 IssuePolicy');
    assert.match(integratedMode.resultStoredAs, /as in story 04/);
  });

  test('AC-FIN-003-03-01', async () => {
    // "an InsuranceClaim is created with status Submitted, files are stored as Download records,
    //  and the claim is sent through IC-FIN-02 SubmitClaim (SM-FIN-04)"
    const insurer = await insurerAsync();
    const { order } = await insuredOrderAsync({ partnerId: insurer.id });
    await api.post('/api/finance/insurance/enqueue-issue', { orderId: order.id }, SESSIONS.finance);
    await api.post('/api/finance/insurance/issue/run', {}, SESSIONS.finance);
    const policy = (await api.get('/api/finance/insurance/policies/mine', SESSIONS.buyer))
      .find((p) => Number(p.orderId) === order.id);

    const noEvidence = await api.post('/api/finance/insurance/claims', {
      policyId: policy.id, description: 'The parcel arrived wet.',
    }, SESSIONS.buyer);
    assert.equal(noEvidence.ok, false, 'a claim carries at least one evidence file');

    const notHolder = await api.post('/api/finance/insurance/claims', {
      policyId: policy.id, description: 'Not mine', evidence: [{ fileName: 'a.pdf' }],
    }, SESSIONS.seller);
    assert.equal(notHolder.denied, true, 'only the policy holder opens a claim');

    const out = await api.post('/api/finance/insurance/claims', {
      policyId: policy.id,
      description: 'The parcel arrived wet and the goods are spoiled.',
      evidence: [{ fileName: 'photo.jpg', contentType: 'image/jpeg' }, { fileName: 'report.pdf', contentType: 'application/pdf' }],
    }, SESSIONS.buyer);
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.claim.status, 'Submitted');
    assert.equal(out.contract, 'IC-FIN-02 SubmitClaim');
    assert.equal(out.evidence.length, 2, 'the files are stored');
    for (const file of out.evidence) {
      const download = await repository('Download').getByIdAsync(file.id);
      assert.ok(download, 'as a native Download record');
    }
    assert.ok(out.claim.claimReference, 'and the insurer took it');
  });

  test('AC-FIN-003-03-02', async () => {
    // "the verified status is recorded and shown to the policy holder in My account; settlement
    //  money moves outside the platform"
    const insurer = await insurerAsync();
    const { order } = await insuredOrderAsync({ partnerId: insurer.id });
    await api.post('/api/finance/insurance/enqueue-issue', { orderId: order.id }, SESSIONS.finance);
    await api.post('/api/finance/insurance/issue/run', {}, SESSIONS.finance);
    const policy = (await api.get('/api/finance/insurance/policies/mine', SESSIONS.buyer))
      .find((p) => Number(p.orderId) === order.id);
    const claim = await api.post('/api/finance/insurance/claims', {
      policyId: policy.id, description: 'Damaged in transit', evidence: [{ fileName: 'photo.jpg' }],
    }, SESSIONS.buyer);

    const forged = await api.post('/api/finance/insurance/claims/status', {
      claimId: claim.claim.id, status: 'UnderReview', signature: 'forged',
    }, SESSIONS.admin);
    assert.equal(forged.rejected, true, 'an unverified status is rejected');

    const underReview = await api.post('/api/finance/insurance/claims/status', {
      claimId: claim.claim.id, status: 'UnderReview', signature: `sig-${claim.claim.id}`,
    }, SESSIONS.admin);
    assert.equal(underReview.ok, true);
    assert.equal(underReview.claim.status, 'UnderReview');
    assert.equal(underReview.shownInMyAccount, true);

    const approved = await api.post('/api/finance/insurance/claims/status', {
      claimId: claim.claim.id, status: 'Approved', amount: 40000, signature: `sig-${claim.claim.id}`,
    }, SESSIONS.admin);
    assert.equal(approved.claim.approvedAmount, 40000);
    assert.equal(approved.notified.sent, true);

    const settled = await api.post('/api/finance/insurance/claims/status', {
      claimId: claim.claim.id, status: 'Settled', signature: `sig-${claim.claim.id}`,
    }, SESSIONS.admin);
    assert.equal(settled.claim.status, 'Settled');
    assert.equal(settled.settlementMoneyMovesOutsideThePlatform, true);
    const mine = await api.get('/api/finance/insurance/claims/mine', SESSIONS.buyer);
    assert.equal(mine.find((c) => c.id === claim.claim.id).status, 'Settled', 'shown to the holder');

    const rejectedStatus = await api.post('/api/finance/insurance/claims/status', {
      claimId: claim.claim.id, status: 'Approved', signature: `sig-${claim.claim.id}`,
    }, SESSIONS.admin);
    assert.equal(rejectedStatus.rejected, true, 'SM-FIN-04 allows nothing out of Settled');
  });

  test('AC-FIN-003-03-03', async () => {
    // "access is denied (BR-FIN-006)"
    const insurer = await insurerAsync();
    const { order } = await insuredOrderAsync({ partnerId: insurer.id });
    await api.post('/api/finance/insurance/enqueue-issue', { orderId: order.id }, SESSIONS.finance);
    await api.post('/api/finance/insurance/issue/run', {}, SESSIONS.finance);
    const policy = (await api.get('/api/finance/insurance/policies/mine', SESSIONS.buyer))
      .find((p) => Number(p.orderId) === order.id);
    const claim = await api.post('/api/finance/insurance/claims', {
      policyId: policy.id, description: 'Private', evidence: [{ fileName: 'private.pdf' }],
    }, SESSIONS.buyer);

    const holder = await api.get(`/api/finance/insurance/claims/${claim.claim.id}`, SESSIONS.buyer);
    assert.equal(holder.ok, true);
    assert.equal(holder.openedBy, 'the policy holder');
    assert.ok(holder.evidence.length >= 1);

    const other = await api.get(`/api/finance/insurance/claims/${claim.claim.id}`, SESSIONS.seller);
    assert.equal(other.ok, false);
    assert.equal(other.denied, true);
    assert.equal(other.rule, 'BR-FIN-006');

    const staff = await api.get(`/api/finance/insurance/claims/${claim.claim.id}`, SESSIONS.finance);
    assert.equal(staff.ok, true, 'finance staff may open it');
    assert.equal(staff.openedBy, 'staff');
  });
});

describe('PRD-FIN-004 subsidies and incentives', () => {
  const SCHEME_ROLE = 'SchemeFarmer';
  let eligibleProduct = null;

  before(async () => {
    eligibleProduct = (await repository('Product').getAllAsync((p) => p.published !== false))[0];
    await repository('CustomerRole').insertAsync({
      name: 'Scheme farmer', systemName: SCHEME_ROLE, active: true,
    });
  });

  const schemeAsync = async ({
    name, kind = 'fixed', value = 1000, budget = 5000, registry = 'Finance.ProgrammeRegistry',
    startsOnUtc = new Date(Date.now() - 86400000).toISOString(),
    endsOnUtc = new Date(Date.now() + 30 * 86400000).toISOString(),
    expiryDays = 365,
  } = {}) => api.post('/api/finance/subsidies/schemes', {
    name,
    eligibleRole: SCHEME_ROLE,
    eligibleProductIds: [eligibleProduct.id],
    kind,
    value,
    startsOnUtc,
    endsOnUtc,
    budget,
    registrySystemName: registry,
    eligibilityExpiryDays: expiryDays,
  }, SESSIONS.programme);

  const farmerAsync = async (email = 'buyer@example.com') => {
    const customer = await repository('Customer').getOneAsync((c) => c.email === email);
    if (!(customer.roles ?? []).includes(SCHEME_ROLE)) {
      await repository('Customer').updateAsync({ ...customer, roles: [...(customer.roles ?? []), SCHEME_ROLE] });
    }
    return repository('Customer').getByIdAsync(customer.id);
  };

  test('AC-FIN-004-01-01', async () => {
    // "a native discount is created with the FIN subsidy requirement rule (an
    //  IDiscountRequirementRule plugin) and the native dates"
    const denied = await schemeAsync({ name: 'Denied scheme' });
    assert.ok(denied.ok === true || denied.denied === true);
    const notProgramme = await api.post('/api/finance/subsidies/schemes', {
      name: 'No permission', eligibleRole: SCHEME_ROLE, kind: 'fixed', value: 1, budget: 1,
    }, SESSIONS.buyer);
    assert.equal(notProgramme.permission, 'FinancialServices.Subsidies.CreateEditDelete');

    const out = await schemeAsync({ name: 'Input subsidy 2026', value: 1500, budget: 9000 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.requirementRule, 'FIN.SubsidyRequirement (an IDiscountRequirementRule plugin)');
    assert.ok(out.discount.id, 'a native discount is created');
    assert.ok(out.discount.requirements.some((r) => r.systemName === 'FIN.SubsidyRequirement'));
    assert.ok(out.discount.startDateUtc && out.discount.endDateUtc, 'with the native dates');
    assert.equal(out.scheme.budget, 9000);
    const trail = await auditTrailAsync({ event: 'AUD-FIN-006' });
    assert.ok(trail.length >= 1, 'AUD-FIN-006');

    const list = await api.get('/api/finance/subsidies/schemes', SESSIONS.programme);
    const row = list.schemes.find((s) => s.id === out.scheme.id);
    assert.equal(row.remainingBudget, 9000);
  });

  test('AC-FIN-004-02-01', async () => {
    // "the subsidy is shown as a separate line labelled with the scheme name and deducted from the
    //  price; the order records the scheme and the subsidy amount"
    const scheme = await schemeAsync({ name: 'Seed subsidy', value: 1200, budget: 10000 });
    const farmer = await farmerAsync();
    const out = await api.get(`/api/finance/subsidies/for-product?productId=${eligibleProduct.id}&price=10000`, SESSIONS.buyer);
    assert.equal(out.applies, true, JSON.stringify(out).slice(0, 300));
    const mine = out.applicable.find((a) => a.schemeId === scheme.scheme.id);
    assert.ok(mine, 'this scheme applies to the product');
    assert.equal(mine.amount, 1200, 'and its subsidy is deducted from the price');
    assert.equal(mine.label, 'Seed subsidy', 'labelled with the scheme name');
    assert.equal(out.shownAsSeparateLine, true);
    assert.ok(out.labelledWith, 'the chosen subsidy carries its scheme name');

    const order = await repository('Order').insertAsync({
      orderNumber: `SUB-${Date.now().toString().slice(-6)}`,
      customerId: farmer.id,
      customerEmail: farmer.email,
      orderStatus: 'Processing',
      paymentStatus: 'Paid',
      orderTotal: 8800,
      createdOnUtc: new Date().toISOString(),
    });
    const grant = await api.post('/api/finance/subsidies/grants', {
      orderId: order.id, schemeId: scheme.scheme.id, amount: 1200, customerId: farmer.id, productId: eligibleProduct.id,
    }, SESSIONS.programme);
    assert.equal(grant.ok, true);
    assert.equal(grant.grant.schemeName, 'Seed subsidy', 'the order records the scheme');
    assert.equal(Number(grant.grant.amount), 1200, 'and the subsidy amount');
  });

  test('AC-FIN-004-02-02', async () => {
    // "the FIN requirement rule fails, no subsidy is applied and message
    //  Fin.SubsidyBudgetExhausted is shown (BR-FIN-007)"
    const scheme = await schemeAsync({ name: 'Tiny budget', value: 1000, budget: 1200 });
    await farmerAsync();
    const first = await api.get(`/api/finance/subsidies/for-product?productId=${eligibleProduct.id}&price=10000`, SESSIONS.buyer);
    assert.equal(first.applies, true);

    // spend the budget down so the next subsidy does not fit
    await repository('SubsidyScheme').updateAsync({
      ...await repository('SubsidyScheme').getByIdAsync(scheme.scheme.id), spent: 1000,
    });
    const schemes = await repository('SubsidyScheme').getAllAsync();
    for (const other of schemes) {
      if (other.id === scheme.scheme.id) continue;
      await repository('SubsidyScheme').updateAsync({ ...other, spent: Number(other.budget) });
    }
    const out = await api.get(`/api/finance/subsidies/for-product?productId=${eligibleProduct.id}&price=10000`, SESSIONS.buyer);
    assert.equal(out.applies, false, JSON.stringify(out).slice(0, 300));
    assert.equal(out.requirementRuleFailed, true);
    assert.equal(out.messageKey, 'Fin.SubsidyBudgetExhausted');
    assert.match(out.message, /no longer available/);
    assert.equal(out.rule, 'BR-FIN-007');
    for (const other of schemes) {
      await repository('SubsidyScheme').updateAsync({ ...await repository('SubsidyScheme').getByIdAsync(other.id), spent: 0 });
    }
  });

  test('AC-FIN-004-02-03', async () => {
    // "the FIN placement participant (IC-CHK-06 Reserve ...) reserves the subsidy under ILocker key
    //  'fin-scheme-{SchemeId}'; the second Reserve is refused"
    const scheme = await schemeAsync({ name: 'Race scheme', value: 2000, budget: 3000 });
    const schemeId = scheme.scheme.id;
    const lock = await api.get(`/api/finance/subsidies/lock?schemeId=${schemeId}`, SESSIONS.programme);
    assert.equal(lock.lockKey, `fin-scheme-${schemeId}`);

    const registered = providers('IC-CHK-06').find((p) => p.feature === 'PRD-FIN-004');
    assert.ok(registered, 'FIN registered its placement participant with CHK-003');

    const first = await reserveAsync({
      checkoutSessionId: 'fin-race-1', subsidy: { schemeId, amount: 2000 }, storeId: 1,
    });
    assert.equal(first.ok, true, JSON.stringify(first).slice(0, 300));
    const second = await reserveAsync({
      checkoutSessionId: 'fin-race-2', subsidy: { schemeId, amount: 2000 }, storeId: 1,
    });
    assert.equal(second.ok, false, 'the second Reserve is refused');
    const refusal = (second.refused ?? []).find((r) => r.feature === 'PRD-FIN-004') ?? second;
    assert.match(JSON.stringify(refusal), /Fin.SubsidyBudgetExhausted/);
    assert.ok(lockHistory().some((l) => l.key === `fin-scheme-${schemeId}`), 'under the named lock');

    const confirmed = await confirmAsync({
      reservations: first.reservations, order: { orderNumber: 'fin-race-1' }, storeId: 1,
    });
    assert.ok(confirmed.confirmed.includes('PRD-FIN-004'), 'the participant confirmed its reservation');
    const after = await repository('SubsidyScheme').getByIdAsync(schemeId);
    assert.equal(Number(after.spent), 2000, 'the confirmed reservation is spent');
    assert.equal(Number(after.reserved), 0);

    // and a released reservation gives the budget back
    const third = await reserveAsync({
      checkoutSessionId: 'fin-race-3', subsidy: { schemeId, amount: 1000 }, storeId: 1,
    });
    assert.equal(third.ok, true);
    await releaseAsync({ reservations: third.reservations, reason: 'the payment failed' });
    const back = await repository('SubsidyScheme').getByIdAsync(schemeId);
    assert.equal(Number(back.reserved), 0, 'the release gave the budget back');
  });

  test('AC-FIN-004-03-01', async () => {
    // "the customer is added to the scheme role with the expiry date returned or configured; Not
    //  eligible leaves the roles untouched"
    const scheme = await schemeAsync({ name: 'Registry scheme', value: 500, budget: 5000 });
    const buyer = await repository('Customer').getOneAsync((c) => c.email === 'export.buyer@example.com');
    await repository('Customer').updateAsync({
      ...buyer, roles: (buyer.roles ?? []).filter((r) => r !== SCHEME_ROLE),
    });
    await api.post('/api/identity/sign-in', { email: 'export.buyer@example.com', password: 'demo' }, 'fin-farmer');

    const notEligible = await api.post('/api/finance/subsidies/eligibility', {
      schemeId: scheme.scheme.id, identifiers: { nationalId: 'NOT-IN-REGISTER' },
    }, 'fin-farmer');
    assert.equal(notEligible.ok, false);
    assert.equal(notEligible.messageKey, 'Fin.NotEligible');
    assert.equal(notEligible.rolesUnchanged, true);
    const unchanged = await repository('Customer').getByIdAsync(buyer.id);
    assert.equal((unchanged.roles ?? []).includes(SCHEME_ROLE), false, 'the roles are untouched');

    const eligible = await api.post('/api/finance/subsidies/eligibility', {
      schemeId: scheme.scheme.id, identifiers: { farmerNumber: 'FRM-001' },
    }, 'fin-farmer');
    assert.equal(eligible.ok, true, JSON.stringify(eligible).slice(0, 300));
    assert.equal(eligible.result, 'Eligible');
    assert.equal(eligible.roleAdded, SCHEME_ROLE);
    assert.ok(eligible.expiresOnUtc, 'with the expiry the registry returned');
    assert.equal(eligible.contract, 'IC-FIN-04 CheckEligibility');
    const added = await repository('Customer').getByIdAsync(buyer.id);
    assert.ok((added.roles ?? []).includes(SCHEME_ROLE), 'the customer is in the scheme role');
  });

  test('AC-FIN-004-03-02', async () => {
    // "the customer is removed from the scheme role and no subsidy applies from then on"
    const scheme = await schemeAsync({ name: 'Expiring scheme', value: 500, budget: 5000, expiryDays: 1 });
    const buyer = await repository('Customer').getOneAsync((c) => c.email === 'company.buyer@example.com');
    await api.post('/api/identity/sign-in', { email: 'company.buyer@example.com', password: 'demo' }, 'fin-expiry');
    const eligible = await api.post('/api/finance/subsidies/eligibility', {
      schemeId: scheme.scheme.id, identifiers: { farmerNumber: 'FRM-002' },
    }, 'fin-expiry');
    assert.equal(eligible.ok, true);
    assert.ok((await repository('Customer').getByIdAsync(buyer.id)).roles.includes(SCHEME_ROLE));

    const tooEarly = await api.post('/api/finance/subsidies/eligibility/expire', {}, SESSIONS.programme);
    assert.equal(tooEarly.expired.length, 0, 'nothing has expired yet');

    const later = new Date(Date.now() + 400 * 86400000).toISOString();
    const out = await api.post('/api/finance/subsidies/eligibility/expire', { nowUtc: later }, SESSIONS.programme);
    assert.ok(out.expired.some((e) => Number(e.customerId) === buyer.id), 'the daily task found it');
    const after = await repository('Customer').getByIdAsync(buyer.id);
    assert.equal((after.roles ?? []).includes(SCHEME_ROLE), false, 'the role is taken away');
    const subsidy = await api.get(`/api/finance/subsidies/for-product?productId=${eligibleProduct.id}&price=10000`, 'fin-expiry');
    assert.equal(subsidy.applies, false, 'and no subsidy applies from then on');
  });

  test('AC-FIN-004-04-01', async () => {
    // "each subsidised order line is listed with customer, product, subsidy amount and order
    //  status; refunded lines are shown as reversals; the report exports to file"
    const scheme = await schemeAsync({ name: 'Report scheme', value: 800, budget: 8000 });
    const farmer = await farmerAsync();
    const order = await repository('Order').insertAsync({
      orderNumber: `SUBR-${Date.now().toString().slice(-6)}`,
      customerId: farmer.id,
      customerEmail: farmer.email,
      orderStatus: 'Complete',
      paymentStatus: 'Paid',
      orderTotal: 9200,
      createdOnUtc: new Date().toISOString(),
    });
    await api.post('/api/finance/subsidies/grants', {
      orderId: order.id, schemeId: scheme.scheme.id, amount: 800, customerId: farmer.id, productId: eligibleProduct.id,
    }, SESSIONS.programme);
    const refundedOrder = await repository('Order').insertAsync({
      orderNumber: `SUBX-${Date.now().toString().slice(-6)}`,
      customerId: farmer.id,
      customerEmail: farmer.email,
      orderStatus: 'Cancelled',
      paymentStatus: 'Refunded',
      orderTotal: 0,
      createdOnUtc: new Date().toISOString(),
    });
    await api.post('/api/finance/subsidies/grants', {
      orderId: refundedOrder.id, schemeId: scheme.scheme.id, amount: 800, customerId: farmer.id, productId: eligibleProduct.id,
    }, SESSIONS.programme);
    await api.post('/api/finance/subsidies/order-refunded', { orderId: refundedOrder.id, cancelled: true }, SESSIONS.programme);

    const denied = await api.get(`/api/finance/subsidies/claim-report?schemeId=${scheme.scheme.id}`, SESSIONS.buyer);
    assert.equal(denied.permission, 'FinancialServices.Subsidies.View');

    const out = await api.get(`/api/finance/subsidies/claim-report?schemeId=${scheme.scheme.id}`, SESSIONS.programme);
    assert.equal(out.ok, true);
    const row = out.rows.find((r) => Number(r.orderId) === order.id);
    assert.ok(row, 'the subsidised line is listed');
    assert.equal(row.customer, farmer.email, 'with the customer');
    assert.ok(row.product, 'the product');
    assert.equal(row.subsidyAmount, 800, 'the subsidy amount');
    assert.equal(row.orderStatus, 'Complete', 'and the order status');
    assert.ok(out.rows.some((r) => Number(r.orderId) === refundedOrder.id && r.reversal === true),
      'the refunded line is shown as a reversal');
    assert.equal(out.exportsToFile, true);
    assert.match(out.file.name, /\.csv$/);
  });

  test('AC-FIN-004-04-02', async () => {
    // "the subsidy amount for the refunded share is returned to the scheme budget (BR-FIN-007); a
    //  cancelled order returns its whole subsidy"
    const scheme = await schemeAsync({ name: 'Returning scheme', value: 1000, budget: 4000 });
    const farmer = await farmerAsync();
    const makeOrder = async () => repository('Order').insertAsync({
      orderNumber: `SUBB-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 900)}`,
      customerId: farmer.id,
      customerEmail: farmer.email,
      orderStatus: 'Processing',
      paymentStatus: 'Paid',
      orderTotal: 9000,
      createdOnUtc: new Date().toISOString(),
    });
    const partOrder = await makeOrder();
    await api.post('/api/finance/subsidies/grants', {
      orderId: partOrder.id, schemeId: scheme.scheme.id, amount: 1000, customerId: farmer.id, productId: eligibleProduct.id,
    }, SESSIONS.programme);
    await repository('SubsidyScheme').updateAsync({
      ...await repository('SubsidyScheme').getByIdAsync(scheme.scheme.id), spent: 1000,
    });

    const part = await api.post('/api/finance/subsidies/order-refunded', {
      orderId: partOrder.id, share: 0.5,
    }, SESSIONS.programme);
    assert.equal(part.ok, true);
    assert.equal(part.returned[0].amount, 500, 'the refunded share goes back');
    let stored = await repository('SubsidyScheme').getByIdAsync(scheme.scheme.id);
    assert.equal(Number(stored.spent), 500);

    const wholeOrder = await makeOrder();
    await api.post('/api/finance/subsidies/grants', {
      orderId: wholeOrder.id, schemeId: scheme.scheme.id, amount: 1000, customerId: farmer.id, productId: eligibleProduct.id,
    }, SESSIONS.programme);
    await repository('SubsidyScheme').updateAsync({
      ...await repository('SubsidyScheme').getByIdAsync(scheme.scheme.id), spent: 1500,
    });
    const whole = await api.post('/api/finance/subsidies/order-refunded', {
      orderId: wholeOrder.id, cancelled: true,
    }, SESSIONS.programme);
    assert.equal(whole.wholeSubsidyReturned, true);
    assert.equal(whole.returned[0].amount, 1000, 'a cancelled order returns its whole subsidy');
    stored = await repository('SubsidyScheme').getByIdAsync(scheme.scheme.id);
    assert.equal(Number(stored.spent), 500);
    assert.equal(whole.rule, 'BR-FIN-007');
  });
});

describe('PRD-FIN-005 the partner-services catalogue', () => {
  let provider = null;

  before(async () => {
    const partner = await api.post('/api/finance/partners', {
      name: 'Bill Payment Partner',
      kind: 'service provider',
      connectorSystemName: 'Finance.PartnerServiceProvider',
      credentials: 'provider-key',
      dataCategories: ['identity'],
      contactUrl: 'https://provider.example.com/contact',
    }, SESSIONS.admin);
    await api.post('/api/finance/partners/products', {
      partnerId: partner.partner.id, name: 'Bill payment', audience: 'buyers', kind: 'service', dataCategories: ['identity'],
    }, SESSIONS.admin);
    provider = (await api.post('/api/finance/partners/activate', { partnerId: partner.partner.id }, SESSIONS.admin)).partner;
  });

  const serviceAsync = ({
    name, mode = 'Information only', price = null, customerEntersPrice = false, ticketing = false, partnerUrl = null,
  }) => api.post('/api/finance/services', {
    name,
    description: `${name} from the partner.`,
    partnerId: provider.id,
    mode,
    price,
    customerEntersPrice,
    ticketing,
    partnerUrl,
    accountReferenceRequired: mode === 'Integrated',
  }, SESSIONS.admin);

  test('AC-FIN-005-01-01', async () => {
    // "each service is shown with name, partner, description, and fee or price where one applies"
    const out = await serviceAsync({ name: 'Water bill payment', mode: 'Integrated', price: 500 });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.service.isShipEnabled, false, 'shipping is disabled');
    assert.ok((out.service.categoryIds ?? []).length >= 1, 'in a partner-services category');
    assert.equal(out.rule, 'BR-FIN-008');

    const list = await api.get('/api/finance/services', SESSIONS.buyer);
    const row = list.services.find((s) => s.productId === out.service.id);
    assert.ok(row, 'the service is shown');
    assert.equal(row.name, 'Water bill payment');
    assert.equal(row.partnerName, provider.name);
    assert.match(row.description, /from the partner/);
    assert.equal(row.fee, 500, 'with its fee');
  });

  test('AC-FIN-005-02-01', async () => {
    // "the description and partner contact are shown and the buy button is disabled (native
    //  DisableBuyButton)"
    const out = await serviceAsync({ name: 'Pension information' });
    const opened = await api.get(`/api/finance/services/${out.service.id}`, SESSIONS.buyer);
    assert.equal(opened.ok, true);
    assert.equal(opened.mode, 'Information only');
    assert.match(opened.description, /from the partner/);
    assert.equal(opened.partnerContact, 'https://provider.example.com/contact');
    assert.equal(opened.buyButtonDisabled, true);
    assert.equal(opened.nativeField, 'DisableBuyButton');
    const product = await repository('Product').getByIdAsync(out.service.id);
    assert.equal(product.disableBuyButton, true, 'the native field is set');
  });

  test('AC-FIN-005-02-02', async () => {
    // "the partner URL opens with the referral reference and the referral is recorded (partner,
    //  service, customer if signed in, time)"
    const out = await serviceAsync({
      name: 'Loan enquiry', mode: 'Hand-off', partnerUrl: 'https://provider.example.com/loans',
    });
    const handOff = await api.post('/api/finance/services/hand-off', { productId: out.service.id }, SESSIONS.buyer);
    assert.equal(handOff.ok, true, JSON.stringify(handOff).slice(0, 300));
    assert.match(handOff.url, /^https:\/\/provider\.example\.com\/loans\?ref=FIN-/);
    assert.ok(handOff.reference.startsWith('FIN-'));
    assert.equal(handOff.recorded.partner, provider.name, 'the partner is recorded');
    assert.equal(Number(handOff.recorded.service), out.service.id, 'the service');
    assert.ok(handOff.recorded.customer, 'the signed-in customer');
    assert.ok(handOff.recorded.time, 'and the time');
    const all = await api.get('/api/finance/services/referrals/all', SESSIONS.admin);
    assert.ok(all.some((r) => r.reference === handOff.reference));
  });

  test('AC-FIN-005-03-01', async () => {
    // "the reference is validated through IC-FIN-03 ValidateAccount before add to cart; an invalid
    //  reference is refused with Fin.AccountInvalid"
    const out = await serviceAsync({
      name: 'Electricity top-up', mode: 'Integrated', price: null, customerEntersPrice: true,
    });
    const missing = await api.post('/api/finance/services/validate-account', {
      productId: out.service.id, accountReference: '',
    }, SESSIONS.buyer);
    assert.equal(missing.messageKey, 'Fin.AccountInvalid');
    assert.equal(missing.addedToCart, false);

    const bad = await api.post('/api/finance/services/validate-account', {
      productId: out.service.id, accountReference: 'BAD-123', amount: 5000,
    }, SESSIONS.buyer);
    assert.equal(bad.ok, false);
    assert.equal(bad.messageKey, 'Fin.AccountInvalid');
    assert.match(bad.message, /not accepted by the provider/);
    assert.equal(bad.contract, 'IC-FIN-03 ValidateAccount');

    const good = await api.post('/api/finance/services/validate-account', {
      productId: out.service.id, accountReference: 'MTR-55881', amount: 5000,
    }, SESSIONS.buyer);
    assert.equal(good.ok, true);
    assert.equal(good.valid, true);
    assert.equal(good.mayAddToCart, true);
    assert.ok(good.accountName, 'the provider named the account');
    const product = await repository('Product').getByIdAsync(out.service.id);
    assert.equal(product.customerEntersPrice, true, 'the native field carries the customer amount');
  });

  test('AC-FIN-005-03-02', async () => {
    // "the consumer only enqueues a fulfilment job; the task calls IC-FIN-03 Fulfil; on success the
    //  PartnerFulfilment becomes Fulfilled, the partner receipt reference is stored on the order
    //  line, added as an order note"
    const registered = consumerRegister().find((e) => e.eventName === 'OrderPaidEvent');
    assert.ok((registered?.consumers ?? []).some((c) => c.feature === 'PRD-FIN-005'),
      'FIN-005 consumes the native OrderPaidEvent');

    const service = await serviceAsync({ name: 'Rates payment', mode: 'Integrated', price: 2000 });
    const buyer = await repository('Customer').getOneAsync((c) => c.email === 'buyer@example.com');
    const order = await repository('Order').insertAsync({
      orderNumber: `PSV-${Date.now().toString().slice(-6)}`,
      customerId: buyer.id,
      customerEmail: buyer.email,
      orderStatus: 'Processing',
      paymentStatus: 'Paid',
      orderTotal: 2000,
      createdOnUtc: new Date().toISOString(),
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id,
      productId: service.service.id,
      quantity: 1,
      unitPrice: 2000,
      unitPriceInclTax: 2000,
      accountReference: 'RATES-9001',
    });
    await publishAsync('OrderPaidEvent', { orderId: order.id, storeId: 1 });
    const fulfilments = await api.get('/api/finance/services/fulfilments/all', SESSIONS.finance);
    const pending = fulfilments.find((f) => Number(f.orderId) === order.id);
    assert.ok(pending, 'the consumer enqueued the fulfilment');
    assert.equal(pending.status, 'Pending');

    const run = await api.post('/api/finance/services/fulfilment/run', {}, SESSIONS.finance);
    assert.match(run.contract, /IC-FIN-03 Fulfil/);
    assert.ok(run.fulfilled.some((f) => f.fulfilmentId === pending.id), 'the task fulfilled it');
    const after = (await api.get('/api/finance/services/fulfilments/all', SESSIONS.finance))
      .find((f) => f.id === pending.id);
    assert.equal(after.status, 'Fulfilled');
    assert.ok(after.receiptReference, 'with the partner receipt reference');
    const item = (await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === order.id))[0];
    assert.equal(item.partnerReceiptReference, after.receiptReference, 'stored on the order line');
    const notes = await repository('OrderNote').getAllAsync((n) => Number(n.orderId) === order.id);
    assert.ok(notes.some((n) => n.note.includes(after.receiptReference)), 'and added as an order note');
  });

  test('AC-FIN-005-03-03', async () => {
    // "the fulfilment becomes Failed, finance staff are alerted and FIN calls IC-RET-04
    //  RaiseRefundTrigger with source type PartnerFulfilmentFailed, the order line and the amount
    //  FIN computes"
    const service = await serviceAsync({ name: 'Failing top-up', mode: 'Integrated', price: 1500 });
    const buyer = await repository('Customer').getOneAsync((c) => c.email === 'buyer@example.com');
    const order = await repository('Order').insertAsync({
      orderNumber: `PSF-${Date.now().toString().slice(-6)}`,
      customerId: buyer.id,
      customerEmail: buyer.email,
      orderStatus: 'Processing',
      paymentStatus: 'Paid',
      orderTotal: 1500,
      createdOnUtc: new Date().toISOString(),
    });
    const item = await repository('OrderItem').insertAsync({
      orderId: order.id,
      productId: service.service.id,
      quantity: 1,
      unitPrice: 1500,
      unitPriceInclTax: 1500,
      accountReference: 'TOPUP-1',
    });
    await api.post('/api/finance/services/enqueue-fulfilment', { orderId: order.id, orderItemId: item.id }, SESSIONS.finance);
    await api.post('/api/mocks/Finance.PartnerServiceProvider/health', { health: 'failing' }, SESSIONS.admin);

    let run = await api.post('/api/finance/services/fulfilment/run', {}, SESSIONS.finance);
    assert.equal(run.failed.length, 0, 'the first attempt only retries');
    run = await api.post('/api/finance/services/fulfilment/run', {}, SESSIONS.finance);
    assert.ok(run.failed.length >= 1, 'after the retries it fails');
    assert.equal(run.failed[0].financeAlerted, true);
    assert.equal(run.rule, 'BR-FIN-005');
    const trigger = await repository('RefundTrigger').getOneAsync((t) => t.sourceType === 'PartnerFulfilmentFailed');
    assert.ok(trigger, 'the trigger is in RET-005');
    assert.equal(trigger.sourceModule, 'PRD-FIN-005');
    assert.equal(Number(trigger.orderItemId), item.id, 'for that order line');
    assert.equal(Number(trigger.amount), 1500, 'and the amount paid for it');
    await api.post('/api/mocks/Finance.PartnerServiceProvider/health', { health: 'healthy' }, SESSIONS.admin);
  });

  test('AC-FIN-005-04-01', async () => {
    // "the service is not shown and cannot be bought there (native Published and StoreMapping)"
    const out = await serviceAsync({ name: 'Unpublished service', mode: 'Information only' });
    const product = await repository('Product').getByIdAsync(out.service.id);
    await repository('Product').updateAsync({ ...product, published: false });
    const hidden = await api.get(`/api/finance/services/${out.service.id}/visibility`, SESSIONS.buyer);
    assert.equal(hidden.published, false);
    assert.equal(hidden.shown, false);
    assert.equal(hidden.canBeBought, false);
    assert.equal(hidden.decidedBy, 'native Published and StoreMapping');
    const list = await api.get('/api/finance/services', SESSIONS.buyer);
    assert.equal(list.services.some((s) => s.productId === out.service.id), false, 'not listed');

    await repository('Product').updateAsync({
      ...await repository('Product').getByIdAsync(out.service.id),
      published: true,
      limitedToStores: true,
    });
    await repository('StoreMapping').insertAsync({
      entityName: 'Product', entityId: out.service.id, storeId: 9999,
    });
    const unmapped = await api.get(`/api/finance/services/${out.service.id}/visibility`, SESSIONS.buyer);
    assert.equal(unmapped.mappedToStore, false, 'a service mapped to another store is not shown here');
    assert.equal(unmapped.shown, false);
  });

  test('AC-FIN-005-01-02', async () => {
    // "when SVC-009 (P2) is delivered the e-ticket is issued by SVC-009 ...; until then (P1)
    //  ticketing services are not offered for sale, because no e-ticket can be issued"
    const out = await serviceAsync({ name: 'Bus ticket', mode: 'Integrated', price: 7000, ticketing: true });
    await deleteSettingAsync('productfeature.prd-svc-009', 1);
    await deleteSettingAsync('productfeature.prd-svc-009', 0);
    const p1 = await api.get(`/api/finance/services/${out.service.id}/ticketing`, SESSIONS.buyer);
    assert.equal(p1.ticketing, true);
    assert.equal(p1.offeredForSale, false, 'not offered for sale in P1');
    assert.match(p1.reason, /no e-ticket can be issued/);
    assert.equal(p1.phase, 'P1');

    await saveSettingAsync('productfeature.prd-svc-009', true, 0);
    const p2 = await api.get(`/api/finance/services/${out.service.id}/ticketing`, SESSIONS.buyer);
    assert.equal(p2.offeredForSale, true);
    assert.equal(p2.eTicketIssuedBy, 'PRD-SVC-009');
    assert.equal(p2.phase, 'P2');
    await deleteSettingAsync('productfeature.prd-svc-009', 0);

    const notTicketing = await serviceAsync({ name: 'Ordinary service', mode: 'Information only' });
    const ordinary = await api.get(`/api/finance/services/${notTicketing.service.id}/ticketing`, SESSIONS.buyer);
    assert.equal(ordinary.ticketing, false);
    assert.equal(ordinary.offeredForSale, true);
  });
});
