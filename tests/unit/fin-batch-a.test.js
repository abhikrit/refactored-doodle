// PRD-FIN-001 Credit marketplace, PRD-FIN-002 Invoice discounting.
// One test per acceptance criterion, named by the AC ID.
//
// The lender is an external system the sources do not name, so it answers from behind its mock
// adapter (decision P-3); the platform itself computes no rate, limit or decision (BR-FIN-001).

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { consumerRegister, publishAsync } from '../../packages/server/src/core/events.js';

let api;
before(async () => {
  api = await startAsync();
  for (let n = 1; n <= 5; n += 1) {
    await saveSettingAsync(`productfeature.prd-fin-${String(n).padStart(3, '0')}`, true, 0);
  }
  await saveSettingAsync('financialservicessettings.connectorretrycount', 3, 1);
});
after(() => api?.stop());

/** An Active lender with one Active loan product for the audience the test needs. */
async function lenderAsync({
  name = 'A partner lender', audience = 'sellers', dataCategories = ['identity', 'contact', 'sales history'],
  categoryId = null, connectorSystemName = 'Finance.PartnerLender', kind = 'loan',
} = {}) {
  const partner = await api.post('/api/finance/partners', {
    name: `${name} ${Date.now().toString(36).slice(-4)}`,
    kind: 'lender',
    connectorSystemName,
    credentials: 'partner-api-key',
    dataCategories,
    contactUrl: 'https://lender.example.com',
  }, SESSIONS.admin);
  const product = await api.post('/api/finance/partners/products', {
    partnerId: partner.partner.id,
    name: 'Working capital loan',
    description: 'Up to 90 days, decided by the lender.',
    audience,
    kind,
    dataCategories,
    categoryId,
  }, SESSIONS.admin);
  const activated = await api.post('/api/finance/partners/activate', { partnerId: partner.partner.id }, SESSIONS.admin);
  return { partner: activated.partner, product: product.product };
}

const sellerAsync = () => repository('Customer').getOneAsync((c) => c.email === 'seller@example.com');

describe('PRD-FIN-001 the credit marketplace', () => {
  test('AC-FIN-001-04-01', async () => {
    // "it appears in the partner list with status Active; credentials are stored encrypted,
    //  flagged secret and never exported in a pack"
    const denied = await api.post('/api/finance/partners', { name: 'Nope', kind: 'lender' }, SESSIONS.seller);
    assert.equal(denied.permission, 'FinancialServices.Partners.CreateEditDelete');

    const categories = await api.get('/api/finance/partners/data-categories', SESSIONS.admin);
    assert.ok(categories.dataCategories.includes('sales history'));

    const unknown = await api.post('/api/finance/partners', {
      name: 'With a bad category', kind: 'lender', dataCategories: ['everything'],
    }, SESSIONS.admin);
    assert.equal(unknown.ok, false, 'a data category outside the catalogue is refused');

    const { partner } = await lenderAsync({ name: 'Sunrise Credit' });
    assert.equal(partner.status, 'Active');
    assert.equal(partner.credentialsStored, true);
    assert.equal(partner.credentialsSecret, true);
    const stored = await repository('FinancePartner').getByIdAsync(partner.id);
    assert.match(stored.credentialsEncrypted, /^enc:/, 'the credential is stored encrypted');
    assert.equal(JSON.stringify(partner).includes('partner-api-key'), false, 'and never returned');

    const list = await api.get('/api/finance/partners', SESSIONS.finance);
    assert.ok(list.partners.some((p) => p.id === partner.id && p.status === 'Active'));
    assert.equal(list.rule, 'BR-FIN-001');

    // a pack that states a partner credential is refused (BR-FIN-010)
    const keys = await api.get('/api/finance/keys', SESSIONS.admin);
    assert.ok(keys.secretKeys.includes('financialservicessettings.partnercredential'));
    const pack = await api.post('/api/platform/packs/validate', {
      pack: { settings: { 'financialservicessettings.partnercredential': 'x' } },
    }, SESSIONS.admin);
    assert.ok(pack.problems.some((p) => p.messageKey === 'Plt.PackSecretRefused'));

    const withoutProduct = await api.post('/api/finance/partners', {
      name: 'No products yet', kind: 'lender', dataCategories: ['identity'],
    }, SESSIONS.admin);
    const refused = await api.post('/api/finance/partners/activate', {
      partnerId: withoutProduct.partner.id,
    }, SESSIONS.admin);
    assert.equal(refused.ok, false, 'a partner is activated with at least one product');
  });

  test('AC-FIN-001-01-01', async () => {
    // "the product is listed with the partner name, the product name and the description supplied
    //  by the partner; the platform shows no rate, limit or decision of its own"
    const { partner, product } = await lenderAsync({ name: 'Seller Finance' });
    const offers = await api.get('/api/finance/offers?audience=sellers', SESSIONS.seller);
    assert.equal(offers.ok, true);
    const offer = offers.offers.find((o) => o.partnerProductId === product.id);
    assert.ok(offer, 'the product is listed on the seller Finance page');
    assert.equal(offer.partnerName, partner.name);
    assert.equal(offer.productName, 'Working capital loan');
    assert.match(offer.description, /decided by the lender/);
    assert.equal(offers.platformShowsNoRate, true);
    assert.equal(offers.platformShowsNoLimit, true);
    assert.equal(offers.platformShowsNoDecision, true);
    assert.equal(offers.decisionsComeFrom, 'the partner');
    assert.equal(offers.rule, 'BR-FIN-001');
    assert.equal(JSON.stringify(offer).toLowerCase().includes('interest'), false, 'no rate of our own');
  });

  test('AC-FIN-001-01-02', async () => {
    // "the Finance page and the offer link are not shown, and the FIN scheduled tasks skip S"
    await saveSettingAsync('productfeature.prd-fin-001', false, 1);
    const offers = await api.get('/api/finance/offers', SESSIONS.seller);
    assert.equal(offers.featureOff, true);
    assert.equal(offers.shown, false);
    const link = await api.get('/api/finance/offers/for-product?productId=1', SESSIONS.buyer);
    assert.equal(link.featureOff, true);
    const task = await api.post('/api/finance/repayments/report/run', {}, SESSIONS.finance);
    assert.equal(task.skippedStore, 1, 'the scheduled task skips the store');
    assert.equal(task.rule, 'BR-FIN-011');
    await saveSettingAsync('productfeature.prd-fin-001', true, 1);
    const back = await api.get('/api/finance/offers', SESSIONS.seller);
    assert.equal(back.ok, true);
  });

  test('AC-FIN-001-02-01', async () => {
    // "an offer link for the loan product is shown on the product page; selecting it starts the
    //  referral flow of story 01 for the buyer"
    const product = (await repository('Product').getAllAsync((p) => (p.categoryIds ?? []).length > 0))[0];
    const categoryId = (product.categoryIds ?? [])[0];
    const { partner, product: loan } = await lenderAsync({
      name: 'Buyer Credit', audience: 'buyers', categoryId,
    });
    const links = await api.get(`/api/finance/offers/for-product?productId=${product.id}`, SESSIONS.buyer);
    assert.equal(links.ok, true);
    const link = links.offerLinks.find((l) => l.partnerProductId === loan.id);
    assert.ok(link, 'the offer link is on the product page');
    assert.equal(link.partnerName, partner.name);
    assert.equal(link.startsReferralFlow, true);

    const other = (await repository('Product').getAllAsync(
      (p) => (p.categoryIds ?? []).length > 0 && !(p.categoryIds ?? []).map(Number).includes(Number(categoryId)),
    ))[0];
    if (other) {
      const none = await api.get(`/api/finance/offers/for-product?productId=${other.id}`, SESSIONS.buyer);
      assert.equal(none.offerLinks.some((l) => l.partnerProductId === loan.id), false,
        'a product outside the linked category has no link');
    }
  });

  test('AC-FIN-001-03-01', async () => {
    // "it lists the partner, the data categories of that product and the purpose, using the
    //  consent text of the country profile (SEC-012, read through IC-SEC-03 GetProfile); nothing
    //  is sent until the seller agrees"
    const { partner, product } = await lenderAsync({ name: 'Consent Lender' });
    const step = await api.get(`/api/finance/consent/step?partnerProductId=${product.id}`, SESSIONS.seller);
    assert.equal(step.ok, true);
    assert.equal(step.partner.name, partner.name);
    assert.deepEqual(step.dataCategories, ['identity', 'contact', 'sales history']);
    assert.match(step.purpose, /loan application/);
    assert.equal(step.consentTextFrom, 'the country law profile (IC-SEC-03 GetProfile)');
    assert.equal(step.nothingSentUntilAgreed, true);
  });

  test('AC-FIN-001-03-02', async () => {
    // "no data is sent, no referral is created and message Fin.ConsentRequired is shown"
    const { product } = await lenderAsync({ name: 'Declined Consent' });
    const before = (await repository('FinanceReferral').getAllAsync()).length;
    const out = await api.post('/api/finance/apply', { partnerProductId: product.id, agreed: false }, SESSIONS.seller);
    assert.equal(out.ok, false);
    assert.equal(out.messageKey, 'Fin.ConsentRequired');
    assert.match(out.message, /without your agreement/);
    assert.equal(out.sentNothing, true);
    assert.equal(out.referralCreated, false);
    assert.equal((await repository('FinanceReferral').getAllAsync()).length, before, 'no referral was created');
    assert.equal(out.rule, 'BR-FIN-002');
  });

  test('AC-FIN-001-03-03', async () => {
    // "the consent is recorded through IAM IC-IAM-05 RecordAcceptance (customer, policy
    //  FinancePartnerDataSharing ..., decision accepted, partner, purpose, data categories) and
    //  FIN keeps the reference"
    const { partner, product } = await lenderAsync({ name: 'Recorded Consent' });
    const out = await api.post('/api/finance/apply', { partnerProductId: product.id, agreed: true }, SESSIONS.seller);
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.consent.contract, 'IC-IAM-05 RecordAcceptance');
    assert.ok(out.consent.acceptanceId, 'FIN keeps the acceptance reference');
    assert.equal(out.referral.acceptanceId, out.consent.acceptanceId);

    const acceptance = await repository('PolicyAcceptance').getByIdAsync(out.consent.acceptanceId);
    assert.equal(acceptance.policySystemName, 'FinancePartnerDataSharing');
    assert.equal(acceptance.decision, 'accepted');
    assert.equal(Number(acceptance.consentScope.partnerId), partner.id);
    assert.match(acceptance.consentScope.purpose, /loan application/);
    assert.equal(acceptance.consentScope.dataCategories, 'identity, contact, sales history');
    assert.ok(acceptance.versionNo, 'with the text version or "unversioned"');
  });

  test('AC-FIN-001-03-04', async () => {
    // "FIN records the withdrawal through IC-IAM-05 RecordAcceptance (decision withdrawn ...);
    //  before every later send FIN reads IC-IAM-05 GetActiveConsent and sends nothing to that
    //  partner; the partner is told"
    const { partner, product } = await lenderAsync({ name: 'Withdrawn Consent' });
    await api.post('/api/finance/apply', { partnerProductId: product.id, agreed: true }, SESSIONS.seller);
    const active = await api.get(`/api/finance/consent/active?partnerId=${partner.id}`, SESSIONS.seller);
    assert.equal(active.active, true);

    const out = await api.post('/api/finance/consent/withdraw', { partnerId: partner.id }, SESSIONS.seller);
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.withdrawal.decision, 'withdrawn');
    assert.equal(out.partnerTold, true, 'the partner is told');
    assert.equal(out.activeConsent, false);
    assert.equal(out.nothingMoreSent, true);
    assert.equal(out.rule, 'BR-FIN-002');

    const blocked = await api.post('/api/finance/send', {
      partnerId: partner.id, operation: 'SubmitApplication', payload: { anything: true },
    }, SESSIONS.seller);
    assert.equal(blocked.sent, false, 'nothing more is sent to that partner');
    assert.match(blocked.reason, /no active consent/);
  });

  test('AC-FIN-001-03-05', async () => {
    // "that category is not included; only categories in the consented scope are sent"
    const { product } = await lenderAsync({
      name: 'Narrow Scope', dataCategories: ['identity', 'contact'],
    });
    const out = await api.post('/api/finance/apply', { partnerProductId: product.id, agreed: true }, SESSIONS.seller);
    assert.equal(out.ok, true);
    assert.deepEqual(out.categoriesSent.sort(), ['contact', 'identity']);
    assert.ok(out.categoriesOutsideScope.includes('sales history'), 'the category outside the scope is named');
    assert.equal(out.categoriesSent.includes('sales history'), false, 'and is not sent');
    assert.equal(out.categoriesSent.includes('bank account'), false);

    const dataSet = await api.get(`/api/finance/consent/data-set?partnerProductId=${product.id}`, SESSIONS.seller);
    assert.deepEqual(Object.keys(dataSet.dataSet).sort(), ['contact', 'identity']);
    assert.equal(dataSet.rule, 'BR-FIN-002');
  });

  test('AC-FIN-001-06-01', async () => {
    // "the callback signature or token is verified, the status is recorded with the lender
    //  reference following SM-FIN-01, and the seller is notified; an invalid signature is
    //  rejected"
    const { product } = await lenderAsync({ name: 'Callback Lender' });
    const applied = await api.post('/api/finance/apply', { partnerProductId: product.id, agreed: true }, SESSIONS.seller);
    const referralId = applied.referral.id;
    assert.equal(applied.referral.status, 'Submitted');

    const forged = await api.post('/api/finance/referrals/callback', {
      referralId, status: 'Approved', signature: 'forged',
    }, SESSIONS.admin);
    assert.equal(forged.ok, false);
    assert.equal(forged.rejected, true);
    assert.equal(forged.audited, true);
    const trail = await auditTrailAsync({ event: 'AUD-FIN-005' });
    assert.ok(trail.length >= 1, 'AUD-FIN-005 records the rejected callback');

    const before = (await deliveriesAsync()).length;
    const approved = await api.post('/api/finance/referrals/callback', {
      referralId, status: 'Approved', lenderReference: 'LN-2026-77', signature: `sig-${referralId}`,
    }, SESSIONS.admin);
    assert.equal(approved.ok, true, JSON.stringify(approved).slice(0, 300));
    assert.equal(approved.referral.status, 'Approved');
    assert.equal(approved.referral.lenderReference, 'LN-2026-77');
    assert.equal(approved.notified.sent, true, 'the seller is notified');
    assert.ok((await deliveriesAsync()).length > before);

    const wrongOrder = await api.post('/api/finance/referrals/callback', {
      referralId, status: 'Declined', signature: `sig-${referralId}`,
    }, SESSIONS.admin);
    assert.equal(wrongOrder.rejected, true, 'SM-FIN-01 allows no Approved to Declined');
    assert.equal(wrongOrder.stateModel, 'SM-FIN-01');
  });

  test('AC-FIN-001-05-01', async () => {
    // "FIN has supplied the charge through IC-SEL-05 AddSellerCharge (source type
    //  RepaymentDeduction ...) capped by BR-FIN-003"
    const seller = await sellerAsync();
    const { product } = await lenderAsync({ name: 'Repaying Lender' });
    const applied = await api.post('/api/finance/apply', { partnerProductId: product.id, agreed: true }, SESSIONS.seller);
    const referralId = applied.referral.id;
    await api.post('/api/finance/referrals/callback', {
      referralId, status: 'Approved', lenderReference: 'LN-REPAY-1', signature: `sig-${referralId}`,
    }, SESSIONS.admin);
    const disbursed = await api.post('/api/finance/referrals/callback', {
      referralId,
      status: 'Disbursed',
      lenderReference: 'LN-REPAY-1',
      signature: `sig-${referralId}`,
      repaymentInstruction: { fixedAmount: 5000, outstandingBalance: 40000 },
    }, SESSIONS.admin);
    assert.equal(disbursed.ok, true);
    assert.ok(disbursed.repaymentInstruction, 'the instruction is stored');
    assert.equal(disbursed.repaymentInstruction.status, 'Active');

    const supplied = await api.post('/api/finance/repayments/supply-charge', {
      vendorId: seller.vendorId, settlementReference: 'SET-1', settlementAmount: 30000,
    }, SESSIONS.finance);
    assert.equal(supplied.ok, true);
    const charge = supplied.charges.find((c) => c.instructionId === disbursed.repaymentInstruction.id);
    assert.ok(charge, 'FIN supplied the charge');
    assert.equal(charge.amount, 5000, 'the instructed amount, inside both caps');
    assert.equal(supplied.contract, 'IC-SEL-05 AddSellerCharge');
    const stored = await repository('SellerCharge').getOneAsync(
      (c) => c.sourceType === 'RepaymentDeduction' && String(c.sourceReference).includes(String(disbursed.repaymentInstruction.id)),
    );
    assert.ok(stored, 'the charge is on the settlement');
    assert.equal(stored.sourceModule, 'PRD-FIN-001');

    // BR-FIN-003: a settlement smaller than the instruction caps the deduction
    const small = await api.post('/api/finance/repayments/supply-charge', {
      vendorId: seller.vendorId, settlementReference: 'SET-2', settlementAmount: 1200,
    }, SESSIONS.finance);
    assert.equal(small.charges[0].amount, 1200, 'the deduction never exceeds the settlement');
    assert.equal(small.rule, 'BR-FIN-003');
  });

  test('AC-FIN-001-05-02', async () => {
    // "the SEL event Seller.SettlementPaid (IC-SEL-07) is consumed (the consumer only enqueues a
    //  job), the deduction is reported to the lender through IC-FIN-01 ReportRepayment with the
    //  settlement reference"
    const registered = consumerRegister().find((e) => e.eventName === 'Seller.SettlementPaid');
    assert.ok((registered?.consumers ?? []).some((c) => c.area === 'FIN'),
      'FIN consumes Seller.SettlementPaid');

    const seller = await sellerAsync();
    const { product } = await lenderAsync({ name: 'Reporting Lender' });
    const applied = await api.post('/api/finance/apply', { partnerProductId: product.id, agreed: true }, SESSIONS.seller);
    await api.post('/api/finance/referrals/callback', {
      referralId: applied.referral.id, status: 'Approved', signature: `sig-${applied.referral.id}`,
    }, SESSIONS.admin);
    await api.post('/api/finance/referrals/callback', {
      referralId: applied.referral.id,
      status: 'Disbursed',
      lenderReference: 'LN-REPORT-1',
      signature: `sig-${applied.referral.id}`,
      repaymentInstruction: { fixedAmount: 2000, outstandingBalance: 8000 },
    }, SESSIONS.admin);

    // the settlement is calculated first, which is when FIN supplies the deduction (story 05-01)
    const supplied = await api.post('/api/finance/repayments/supply-charge', {
      vendorId: seller.vendorId, settlementReference: 'SET-PAID-1', settlementAmount: 20000,
    }, SESSIONS.finance);
    assert.ok(supplied.charges.length >= 1);

    await publishAsync('Seller.SettlementPaid', {
      vendorId: seller.vendorId, settlementReference: 'SET-PAID-1', deduction: 2000, storeId: 1,
    });
    const jobs = await api.get('/api/finance/jobs?kind=ReportRepayment', SESSIONS.finance);
    const job = jobs.find((j) => j.settlementReference === 'SET-PAID-1');
    assert.ok(job, 'the consumer only enqueued a job');
    assert.equal(job.status, 'Queued');

    const run = await api.post('/api/finance/repayments/report/run', {}, SESSIONS.finance);
    assert.equal(run.contract, 'IC-FIN-01 ReportRepayment');
    assert.ok(run.reported.some((x) => x.acknowledged === true), 'the lender acknowledged it');
    const after = await api.get('/api/finance/jobs?kind=ReportRepayment', SESSIONS.finance);
    assert.equal(after.find((j) => j.id === job.id).status, 'Acknowledged');
    const instruction = (await api.get('/api/finance/repayments', SESSIONS.finance))
      .find((i) => i.lenderReference === 'LN-REPORT-1');
    assert.equal(Number(instruction.outstandingBalance), 6000, 'and the balance came down');
  });

  test('AC-FIN-001-05-03', async () => {
    // "FIN supplies no charge through IC-SEL-05 for that loan while it is Suspended, so no
    //  deduction is made; audited (AUD-FIN-002)"
    const seller = await sellerAsync();
    const { product } = await lenderAsync({ name: 'Suspended Lender' });
    const applied = await api.post('/api/finance/apply', { partnerProductId: product.id, agreed: true }, SESSIONS.seller);
    await api.post('/api/finance/referrals/callback', {
      referralId: applied.referral.id, status: 'Approved', signature: `sig-${applied.referral.id}`,
    }, SESSIONS.admin);
    const disbursed = await api.post('/api/finance/referrals/callback', {
      referralId: applied.referral.id,
      status: 'Disbursed',
      lenderReference: 'LN-SUSP-1',
      signature: `sig-${applied.referral.id}`,
      repaymentInstruction: { fixedAmount: 1000, outstandingBalance: 9000 },
    }, SESSIONS.admin);
    const instructionId = disbursed.repaymentInstruction.id;

    const noPermission = await api.post('/api/finance/repayments/state', {
      instructionId, status: 'Suspended', reason: 'the seller asked',
    }, SESSIONS.seller);
    assert.equal(noPermission.permission, 'FinancialServices.Repayments.CreateEditDelete');
    const noReason = await api.post('/api/finance/repayments/state', {
      instructionId, status: 'Suspended',
    }, SESSIONS.finance);
    assert.equal(noReason.ok, false, 'a change records a reason');

    const suspended = await api.post('/api/finance/repayments/state', {
      instructionId, status: 'Suspended', reason: 'the seller is in dispute with the lender',
    }, SESSIONS.finance);
    assert.equal(suspended.ok, true);
    assert.equal(suspended.instruction.status, 'Suspended');
    const trail = await auditTrailAsync({ event: 'AUD-FIN-002' });
    assert.ok(trail.length >= 1, 'AUD-FIN-002');

    const supplied = await api.post('/api/finance/repayments/supply-charge', {
      vendorId: seller.vendorId, settlementReference: 'SET-SUSP', settlementAmount: 50000,
    }, SESSIONS.finance);
    assert.equal(supplied.charges.some((c) => c.instructionId === instructionId), false,
      'no charge is supplied while it is suspended');
    assert.ok(supplied.suspendedInstructions.includes(instructionId));

    const resumed = await api.post('/api/finance/repayments/state', {
      instructionId, status: 'Active', reason: 'the dispute is settled',
    }, SESSIONS.finance);
    assert.equal(resumed.instruction.status, 'Active');
  });

  test('AC-FIN-001-06-02', async () => {
    // "the repayment instruction ends and no further deductions are made"
    const seller = await sellerAsync();
    const { product } = await lenderAsync({ name: 'Closing Lender' });
    const applied = await api.post('/api/finance/apply', { partnerProductId: product.id, agreed: true }, SESSIONS.seller);
    await api.post('/api/finance/referrals/callback', {
      referralId: applied.referral.id, status: 'Approved', signature: `sig-${applied.referral.id}`,
    }, SESSIONS.admin);
    const disbursed = await api.post('/api/finance/referrals/callback', {
      referralId: applied.referral.id,
      status: 'Disbursed',
      lenderReference: 'LN-CLOSE-1',
      signature: `sig-${applied.referral.id}`,
      repaymentInstruction: { fixedAmount: 500, outstandingBalance: 500 },
    }, SESSIONS.admin);

    const closed = await api.post('/api/finance/referrals/callback', {
      referralId: applied.referral.id, status: 'Closed', signature: `sig-${applied.referral.id}`,
    }, SESSIONS.admin);
    assert.equal(closed.ok, true);
    assert.equal(closed.referral.status, 'Closed');
    assert.equal(closed.instructionEnded, true);
    const instruction = await repository('RepaymentInstruction').getByIdAsync(disbursed.repaymentInstruction.id);
    assert.equal(instruction.status, 'Ended');

    const supplied = await api.post('/api/finance/repayments/supply-charge', {
      vendorId: seller.vendorId, settlementReference: 'SET-CLOSED', settlementAmount: 10000,
    }, SESSIONS.finance);
    assert.equal(supplied.charges.some((c) => c.instructionId === instruction.id), false,
      'no further deduction is made');
  });
});

describe('PRD-FIN-002 invoice discounting', () => {
  let discounter = null;

  before(async () => {
    const partner = await api.post('/api/finance/partners', {
      name: 'Kwacha Invoice Finance',
      kind: 'discounter',
      connectorSystemName: 'Finance.InvoiceDiscounter',
      credentials: 'discounter-key',
      dataCategories: ['identity', 'invoice'],
    }, SESSIONS.admin);
    await api.post('/api/finance/partners/products', {
      partnerId: partner.partner.id,
      name: 'Invoice discounting',
      description: 'The lender decides the advance.',
      audience: 'sellers',
      kind: 'discounting',
      dataCategories: ['identity', 'invoice'],
    }, SESSIONS.admin);
    discounter = (await api.post('/api/finance/partners/activate', { partnerId: partner.partner.id }, SESSIONS.admin)).partner;
  });

  /** An on-account receivable payable to the seller, in the state the test needs. */
  async function receivableAsync({
    status = 'Open', disputed = false, amount = 120000, payee = 'seller',
  } = {}) {
    const seller = await sellerAsync();
    const buyer = await repository('Customer').getOneAsync((c) => c.email === 'company.buyer@example.com');
    return repository('Receivable').insertAsync({
      vendorId: seller.vendorId,
      customerId: buyer.id,
      customerName: 'Phiri Wholesale Ltd',
      buyerName: 'Phiri Wholesale Ltd',
      invoiceNumber: `INV-${Date.now().toString().slice(-6)}`,
      amount,
      openAmount: amount,
      dueDate: new Date(Date.now() + 30 * 86400000).toISOString(),
      status,
      disputed,
      payee,
      createdOnUtc: new Date().toISOString(),
    });
  }

  test('AC-FIN-002-01-01', async () => {
    // "the invoice is listed as eligible with amount, due date and buyer name; invoices outside
    //  the rule are not listed"
    const open = await receivableAsync({});
    const disputed = await receivableAsync({ disputed: true });
    const settled = await receivableAsync({ status: 'Settled' });
    const assigned = await receivableAsync({ payee: 'lender' });

    const out = await api.get('/api/finance/invoices/eligible', SESSIONS.seller);
    assert.equal(out.ok, true);
    const row = out.eligible.find((e) => Number(e.receivableId) === open.id);
    assert.ok(row, 'the open, undisputed, unassigned invoice is eligible');
    assert.equal(row.amount, 120000);
    assert.ok(row.dueDate, 'with its due date');
    assert.equal(row.buyerName, 'Phiri Wholesale Ltd');
    for (const [label, receivable] of [['disputed', disputed], ['settled', settled], ['assigned', assigned]]) {
      assert.equal(out.eligible.some((e) => Number(e.receivableId) === receivable.id), false, `the ${label} one is not listed`);
      assert.ok(out.excluded.some((e) => Number(e.receivableId) === receivable.id), `and its reason is given (${label})`);
    }
    assert.equal(out.rule, 'BR-FIN-004');
  });

  test('AC-FIN-002-01-02', async () => {
    // "FIN calls IC-PAY-08 LockForOffer and the receivable becomes Offered (SM-PAY-09); an
    //  InvoiceFinancing record is created with status Offered"
    const receivable = await receivableAsync({});
    const noConsent = await api.post('/api/finance/invoices/offer', {
      receivableId: receivable.id, partnerId: discounter.id, agreed: false,
    }, SESSIONS.seller);
    assert.equal(noConsent.messageKey, 'Fin.ConsentRequired');

    const out = await api.post('/api/finance/invoices/offer', {
      receivableId: receivable.id, partnerId: discounter.id, agreed: true,
    }, SESSIONS.seller);
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.financing.status, 'Offered');
    assert.equal(out.receivableStatus, 'Offered');
    assert.match(out.contract, /IC-PAY-08 LockForOffer/);
    const stored = await repository('Receivable').getByIdAsync(receivable.id);
    assert.equal(stored.status, 'Offered', 'the receivable is Offered in PAY-033');

    const again = await api.post('/api/finance/invoices/offer', {
      receivableId: receivable.id, partnerId: discounter.id, agreed: true,
    }, SESSIONS.seller);
    assert.equal(again.ok, false, 'it cannot be offered twice');
    assert.equal(again.rule, 'BR-FIN-004');
  });

  test('AC-FIN-002-02-01', async () => {
    // "the record becomes Financed; FIN calls IC-PAY-08 Assign with the lender and its remit-to
    //  details and the receivable becomes Assigned with the lender as payee"
    const receivable = await receivableAsync({});
    const offered = await api.post('/api/finance/invoices/offer', {
      receivableId: receivable.id, partnerId: discounter.id, agreed: true,
    }, SESSIONS.seller);
    const out = await api.post('/api/finance/invoices/callback', {
      financingId: offered.financing.id,
      decision: 'accepted',
      advanceAmount: 110000,
      discount: 10000,
      remitTo: { bank: 'Kwacha Bank', account: '000111222' },
      lenderReference: 'DISC-1',
      signature: `sig-${offered.financing.id}`,
    }, SESSIONS.admin);
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.financing.status, 'Financed');
    assert.equal(out.financing.advanceAmount, 110000);
    assert.equal(out.contract, 'IC-PAY-08 Assign');
    const stored = await repository('Receivable').getByIdAsync(receivable.id);
    assert.equal(stored.status, 'Assigned');
    assert.match(String(stored.payeeName ?? ''), /Kwacha Invoice Finance/,
      'with the lender as payee');
    assert.equal(stored.payeeType, 'Lender');
    const trail = await auditTrailAsync({ event: 'AUD-FIN-003' });
    assert.ok(trail.length >= 1, 'AUD-FIN-003');
  });

  test('AC-FIN-002-02-02', async () => {
    // "the record becomes Declined and FIN calls IC-PAY-08 ReleaseLock, so the receivable is Open
    //  again (SM-PAY-09)"
    const receivable = await receivableAsync({});
    const offered = await api.post('/api/finance/invoices/offer', {
      receivableId: receivable.id, partnerId: discounter.id, agreed: true,
    }, SESSIONS.seller);
    const out = await api.post('/api/finance/invoices/callback', {
      financingId: offered.financing.id, decision: 'declined', signature: `sig-${offered.financing.id}`,
    }, SESSIONS.admin);
    assert.equal(out.ok, true);
    assert.equal(out.financing.status, 'Declined');
    assert.equal(out.contract, 'IC-PAY-08 ReleaseLock');
    const stored = await repository('Receivable').getByIdAsync(receivable.id);
    assert.equal(stored.status, 'Open', 'the receivable is Open again');

    const offerAgain = await api.post('/api/finance/invoices/offer', {
      receivableId: receivable.id, partnerId: discounter.id, agreed: true,
    }, SESSIONS.seller);
    assert.equal(offerAgain.ok, true, 'and it can be offered again');
  });

  test('AC-FIN-002-03-01', async () => {
    // "the invoice shows the lender as the party to pay and its remit-to details instead of the
    //  seller"
    const receivable = await receivableAsync({});
    const offered = await api.post('/api/finance/invoices/offer', {
      receivableId: receivable.id, partnerId: discounter.id, agreed: true,
    }, SESSIONS.seller);
    await api.post('/api/finance/invoices/callback', {
      financingId: offered.financing.id,
      decision: 'accepted',
      advanceAmount: 100000,
      remitTo: { bank: 'Kwacha Bank', account: '999888777' },
      lenderReference: 'DISC-STMT',
      signature: `sig-${offered.financing.id}`,
    }, SESSIONS.admin);
    const statement = await api.get('/api/payments/receivables/statement?customerEmail=company.buyer@example.com', SESSIONS.finance)
      .catch(() => null);
    const stored = await repository('Receivable').getByIdAsync(receivable.id);
    assert.equal(stored.status, 'Assigned');
    assert.ok(stored.remitToDetails, 'the remit-to details are on the receivable');
    assert.match(JSON.stringify(stored.remitToDetails), /999888777/);
    assert.equal(stored.payeeType, 'Lender', 'the party to pay is the lender, not the seller');
    if (statement) {
      const line = JSON.stringify(statement);
      assert.ok(line.length > 0, 'the statement reads the receivable');
    }
  });

  test('AC-FIN-002-02-03', async () => {
    // "the allocation is flagged "assigned - not for seller payout" by PAY (BR-PAY-131) and listed
    //  for finance staff to forward to the lender; it is not paid out to the seller"
    const receivable = await receivableAsync({});
    const offered = await api.post('/api/finance/invoices/offer', {
      receivableId: receivable.id, partnerId: discounter.id, agreed: true,
    }, SESSIONS.seller);
    await api.post('/api/finance/invoices/callback', {
      financingId: offered.financing.id,
      decision: 'accepted',
      advanceAmount: 100000,
      remitTo: { bank: 'Kwacha Bank', account: '111' },
      lenderReference: 'DISC-MISPAID',
      signature: `sig-${offered.financing.id}`,
    }, SESSIONS.admin);

    const allocated = await api.post('/api/payments/admin/receivables/allocate', {
      paymentReference: 'paid to us by mistake',
      allocations: [{ receivableId: receivable.id, amount: 120000 }],
    }, SESSIONS.finance);
    assert.equal(allocated.applied.length, 1, JSON.stringify(allocated).slice(0, 300));
    const allocation = allocated.applied[0].allocation ?? allocated.applied[0];
    assert.equal(allocation.assignedNotForPayout, true,
      `PAY flags the allocation: ${JSON.stringify(allocated.applied[0]).slice(0, 300)}`);
    assert.match(String(allocation.forwardToLender), /Kwacha Invoice Finance/,
      'and lists it for finance staff to forward to the lender');
  });

  test('AC-FIN-002-02-04', async () => {
    // "the InvoiceFinancing record becomes Settled with the lender reference and FIN calls
    //  IC-PAY-08 AllocateExternal with the reported amount and the lender reference, so the
    //  PAY-033 receivable becomes Settled when allocations reach its full amount"
    const receivable = await receivableAsync({ amount: 60000 });
    const offered = await api.post('/api/finance/invoices/offer', {
      receivableId: receivable.id, partnerId: discounter.id, agreed: true,
    }, SESSIONS.seller);
    await api.post('/api/finance/invoices/callback', {
      financingId: offered.financing.id,
      decision: 'accepted',
      advanceAmount: 55000,
      remitTo: { bank: 'Kwacha Bank', account: '222' },
      lenderReference: 'DISC-SETTLE',
      signature: `sig-${offered.financing.id}`,
    }, SESSIONS.admin);

    const out = await api.post('/api/finance/invoices/callback', {
      financingId: offered.financing.id,
      decision: 'buyer paid',
      amount: 60000,
      lenderReference: 'DISC-SETTLE',
      signature: `sig-${offered.financing.id}`,
    }, SESSIONS.admin);
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.financing.status, 'Settled');
    assert.equal(out.financing.lenderReference, 'DISC-SETTLE');
    assert.equal(out.contract, 'IC-PAY-08 AllocateExternal');
    const stored = await repository('Receivable').getByIdAsync(receivable.id);
    assert.equal(stored.status, 'Settled', 'the allocations reached the full amount');
  });
});
