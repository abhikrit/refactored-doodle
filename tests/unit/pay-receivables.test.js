// PRD-PAY-033 accounts receivable (10 ACs): what a customer who buys on credit owes, how a
// payment is matched to it, how it ages, and what happens when a lender buys it.
// One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { providers, registerProvider } from '../../packages/server/src/core/providers.js';
import { publishAsync } from '../../packages/server/src/core/events.js';
import {
  postReceivableAsync, allocatePaymentAsync, agingReportAsync, agingBandsAsync, statementAsync,
  openReceivablesAsync, lockForOfferAsync, releaseOfferAsync, assignToLenderAsync,
  allocateExternalAsync, receivablesViewAsync,
  RECEIVABLE_STATE, DEBTOR_TYPE, PAYEE_TYPE, ALLOCATION_SOURCE, SM_PAY_09, RECEIVABLE_HOLD,
} from '../../packages/server/src/plugins/product-pay/services/receivables.js';
import {
  createSplitsForOrderAsync, eligibleSplitsAsync,
} from '../../packages/server/src/plugins/product-pay/services/splits.js';
import { attemptsForOrderAsync, transitionAsync, TX } from '../../packages/server/src/plugins/product-pay/services/transactions.js';
import { applyAsync, decideAsync as decideCreditAsync, accountForCustomerAsync, availableCreditAsync } from '../../packages/server/src/plugins/product-chk/services/credit.js';
import { clearPlacementInterval } from '../../packages/server/src/plugins/product-chk/services/resilience.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

const MOBILE = 'Payments.TnmMpamba';

let n = 0;
async function companyBuyerAsync(label, { creditLimit = 100000, paymentTermsDays = 30 } = {}) {
  n += 1;
  const buyer = await createCustomerAsync({
    email: `ar-${n}@example.com`, firstName: 'Credit', lastName: 'Buyer', roles: ['Registered', 'BusinessBuyer'], phone: `+2659981${3000 + n}`,
  });
  const company = await repository('Company').insertAsync({
    name: `Receivables Test Ltd ${n}`,
    registrationNumber: `RC-${1000 + n}`,
    status: 'Approved',
    storeId: 1,
    createdOnUtc: new Date().toISOString(),
  });
  await repository('CompanyMember').insertAsync({
    companyId: company.id, customerId: buyer.id, role: 'Buyer', active: true,
  });
  const applied = await applyAsync({ companyId: company.id, customerId: buyer.id });
  const finance = await repository('Customer').getOneAsync((c) => c.email === 'finance@example.com');
  await decideCreditAsync({
    accountId: applied.account.id,
    decision: 'approve',
    creditLimit,
    paymentTermsDays,
    actor: finance,
  });
  const sessionId = `${label}-${buyer.id}`;
  await api.post('/api/identity/sign-in', { email: buyer.email, password: 'demo' }, sessionId);
  clearPlacementInterval(buyer.id);
  return {
    buyer, company, account: applied.account, sessionId,
  };
}

async function withSettingAsync(key, value, fn, storeId = 1) {
  const before = await getSettingAsync(key, storeId);
  await saveSettingAsync(key, value, storeId);
  try { return await fn(); } finally {
    if (before === undefined) await deleteSettingAsync(key, storeId);
    else await saveSettingAsync(key, before, storeId);
  }
}

const daysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

/* ============================================================ PRD-PAY-033 ============== */

describe('PRD-PAY-033 what the credit customers owe', () => {
  test('AC-PAY-033-01-01', async () => {
    // "a customer buys on account (CHK-016) ... an open receivable is created with due date =
    //  invoice issue date + CreditAccount.PaymentTermsDays of the buyer's credit account"
    const { buyer, company } = await companyBuyerAsync('ar-post', { paymentTermsDays: 45 });
    const issuedOn = '2026-11-01T00:00:00.000Z';
    const posted = await postReceivableAsync({
      invoiceId: 'INV-AR-0001',
      amount: 25000,
      debtorType: DEBTOR_TYPE.Company,
      companyId: company.id,
      customerId: buyer.id,
      orderNumber: 'MP-2026-AR-1',
      issuedOn,
      currencyCode: 'MWK',
      actor: 'PRD-ORD-009 invoice',
      storeId: 1,
    });
    assert.equal(posted.ok, true, posted.message);
    assert.equal(posted.receivable.status, RECEIVABLE_STATE.Open);
    assert.equal(posted.paymentTermsDays, 45, 'the terms come from the CHK-016 credit account');
    assert.equal(posted.dueDate, '2026-12-16', 'issue date plus the payment terms (BR-PAY-130)');
    assert.equal(posted.receivable.openAmount, 25000);
    assert.equal(posted.rule, 'BR-PAY-130');
    assert.equal(posted.hold.decision, 'PAID-STUB');

    const trail = await auditTrailAsync({ entity: 'Receivable', entityId: posted.receivable.id });
    assert.ok(trail.some((e) => e.event === 'AUD-PAY-011'));

    // the same invoice twice is the same receivable
    const again = await postReceivableAsync({
      invoiceId: 'INV-AR-0001', amount: 25000, companyId: company.id, storeId: 1,
    });
    assert.equal(again.alreadyPosted, true);

    // and an on-account order's invoice raises one by itself (the ORD-009 event)
    const product = (await repository('Product').getAllAsync((p) => p.published && p.vendorId
      && p.isShipEnabled !== false && !(p.limitedToCustomerRoles?.length > 0)))[0];
    await api.post('/api/checkout-area/cart/items', { productId: product.id, quantity: 1 }, `ar-post-${buyer.id}`);
    // buying on account is a CHK-016 rail the client pack switches on
    const active = await getSettingAsync('paymentsettings.activepaymentmethodsystemnames', 1);
    const placed = await withSettingAsync(
      'paymentsettings.activepaymentmethodsystemnames',
      [...(active ?? []), 'Payments.OnAccount'],
      async () => api.post('/api/checkout-area/checkout/confirm', {
        paymentMethodSystemName: 'Payments.OnAccount', termsAccepted: true, paymentData: {},
      }, `ar-post-${buyer.id}`),
    );
    assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? placed.message ?? 'the on-account order was placed');
    const order = await repository('Order').getOneAsync((o) => o.orderNumber === placed.orders[0].orderNumber);
    await publishAsync('Invoice.Issued', {
      invoiceId: `INV-${order.orderNumber}`,
      order: { id: order.id, orderNumber: order.orderNumber },
      storeId: 1,
    });
    const fromEvent = await repository('Receivable').getOneAsync((r) => r.invoiceId === `INV-${order.orderNumber}`);
    assert.ok(fromEvent, 'the invoice of an on-account order raises its receivable');
    assert.equal(Number(fromEvent.amount), Number(order.total));
    assert.equal(fromEvent.debtorType, DEBTOR_TYPE.Company);
  });

  test('AC-PAY-033-01-02', async () => {
    // "a payment is received ... it is matched to one or more invoices; partial allocation is
    //  allowed"
    const { buyer, company } = await companyBuyerAsync('ar-allocate');
    const first = await postReceivableAsync({
      invoiceId: 'INV-AR-0002', amount: 10000, companyId: company.id, customerId: buyer.id, storeId: 1,
    });
    const second = await postReceivableAsync({
      invoiceId: 'INV-AR-0003', amount: 4000, companyId: company.id, customerId: buyer.id, storeId: 1,
    });

    const allocated = await allocatePaymentAsync({
      paymentReference: 'BANK-IN-55021',
      allocations: [
        { receivableId: first.receivable.id, amount: 6000 },
        { invoiceId: 'INV-AR-0003', amount: 4000 },
      ],
      actor: 'finance@example.com',
      storeId: 1,
    });
    assert.equal(allocated.ok, true);
    assert.equal(allocated.partialAllowed, true);
    const partly = allocated.applied.find((a) => Number(a.receivableId) === Number(first.receivable.id));
    assert.equal(partly.openAmount, 4000, 'part of the invoice is still open');
    assert.equal(partly.state, RECEIVABLE_STATE.Open);
    const settled = allocated.applied.find((a) => a.invoiceId === 'INV-AR-0003');
    assert.equal(settled.openAmount, 0);
    assert.equal(settled.state, RECEIVABLE_STATE.Settled, 'a fully allocated invoice is settled');

    // more than the open amount is refused
    const over = await allocatePaymentAsync({
      allocations: [{ receivableId: first.receivable.id, amount: 9999 }], storeId: 1,
    });
    assert.equal(over.ok, false);
    assert.match(over.refused[0].reason, /open amount/);
    assert.equal(Number((await repository('Receivable').getByIdAsync(Number(first.receivable.id))).openAmount), 4000);
  });

  test('AC-PAY-033-01-03', async () => {
    // "the ageing report runs ... amounts are grouped by age band (bands are a setting)"
    const bands = await agingBandsAsync(1);
    assert.equal(bands.key, 'pay.receivable.agingbands');
    assert.equal(bands.notStatedInSource, true, 'the bands themselves are not stated in source');
    const ungrouped = await agingReportAsync({ storeId: 1 });
    assert.equal(ungrouped.bands, null, 'with no bands configured nothing is grouped');
    assert.equal(ungrouped.bandsNotStatedInSource, true);

    const { company, buyer } = await companyBuyerAsync('ar-aging');
    await postReceivableAsync({
      invoiceId: 'INV-AR-AGE-1', amount: 1000, companyId: company.id, customerId: buyer.id, dueDate: daysAgo(10), storeId: 1,
    });
    await postReceivableAsync({
      invoiceId: 'INV-AR-AGE-2', amount: 2000, companyId: company.id, customerId: buyer.id, dueDate: daysAgo(45), storeId: 1,
    });
    await postReceivableAsync({
      invoiceId: 'INV-AR-AGE-3', amount: 500, companyId: company.id, customerId: buyer.id, dueDate: daysAgo(-5), storeId: 1,
    });

    const report = await withSettingAsync('pay.receivable.agingbands', [
      { name: 'Not yet due', fromDays: -3650, toDays: -1 },
      { name: '1-30 days', fromDays: 0, toDays: 30 },
      { name: '31-60 days', fromDays: 31, toDays: 60 },
      { name: 'Over 60 days', fromDays: 61, toDays: null },
    ], async () => agingReportAsync({ storeId: 1 }));
    assert.ok(report.bands, 'the report groups by the bands the client configured');
    const band1 = report.bands.find((b) => b.band === '1-30 days');
    const band2 = report.bands.find((b) => b.band === '31-60 days');
    assert.ok(band1.total >= 1000);
    assert.ok(band2.total >= 2000);
    const notDue = report.bands.find((b) => b.band === 'Not yet due');
    assert.ok(notDue.total >= 500);
    assert.equal(report.totalOpen, Number(report.rows.reduce((sum, r) => sum + r.openAmount, 0).toFixed(2)));
  });

  test('AC-PAY-033-02-01', async () => {
    // "the buyer opens My account ... the statement, open invoices and overdue amounts are shown"
    const { buyer, company, sessionId } = await companyBuyerAsync('ar-statement');
    await postReceivableAsync({
      invoiceId: 'INV-AR-ST-1', amount: 3000, companyId: company.id, customerId: buyer.id, dueDate: daysAgo(20), storeId: 1,
    });
    await postReceivableAsync({
      invoiceId: 'INV-AR-ST-2', amount: 1500, companyId: company.id, customerId: buyer.id, dueDate: daysAgo(-10), storeId: 1,
    });
    const statement = await api.get('/api/payments/my/statement', sessionId);
    assert.equal(statement.ok, true);
    assert.equal(statement.statement.length, 2);
    assert.equal(statement.openTotal, 4500);
    assert.equal(statement.overdueTotal, 3000, 'what is past its due date');
    const overdue = statement.statement.find((l) => l.invoiceId === 'INV-AR-ST-1');
    assert.equal(overdue.overdue, true);
    assert.equal(overdue.payTo.type, PAYEE_TYPE.Platform);
    const notYet = statement.statement.find((l) => l.invoiceId === 'INV-AR-ST-2');
    assert.equal(notYet.overdue, false);
  });

  test('AC-PAY-033-01-04', async () => {
    // "CHK-016 computes a buyer's available credit ... PAY returns the open amount of every
    //  receivable of that buyer (company or customer) that is not Settled; it changes nothing"
    const { buyer, company, account } = await companyBuyerAsync('ar-credit', { creditLimit: 20000 });
    await postReceivableAsync({
      invoiceId: 'INV-AR-CR-1', amount: 5000, companyId: company.id, customerId: buyer.id, storeId: 1,
    });
    const settledOne = await postReceivableAsync({
      invoiceId: 'INV-AR-CR-2', amount: 2000, companyId: company.id, customerId: buyer.id, storeId: 1,
    });
    await allocatePaymentAsync({
      allocations: [{ receivableId: settledOne.receivable.id, amount: 2000 }], storeId: 1,
    });

    const read = await openReceivablesAsync({ companyId: company.id, storeId: 1 });
    assert.equal(read.total, 5000, 'a settled receivable is not open any more');
    assert.equal(read.readOnly, true);
    assert.equal(read.contract, 'IC-PAY-08 GetOpenReceivables');
    assert.equal(read.items.length, 1);

    // and that is what CHK-016 reads through the contract
    assert.ok(providers('IC-PAY-08').some((p) => p.feature === 'PRD-PAY-033'));
    const approved = await accountForCustomerAsync({ customer: buyer, storeId: 1 });
    const credit = await availableCreditAsync({ account: approved, storeId: 1 });
    assert.equal(credit.openReceivables, 5000);
    assert.equal(credit.receivablesFrom, 'PRD-PAY-033');
    assert.equal(credit.available, 15000);
    assert.equal(Number(approved.id), Number(account.id));

    // nothing was changed by the read
    const rows = await repository('Receivable').getAllAsync((r) => Number(r.companyId) === Number(company.id));
    assert.deepEqual(rows.map((r) => r.status).sort(), [RECEIVABLE_STATE.Open, RECEIVABLE_STATE.Settled]);
  });

  test('AC-PAY-033-01-05', async () => {
    // "FIN-002 offers an open, undisputed, unassigned receivable to a lender ... the receivable
    //  becomes Offered (no second offer is accepted), then Assigned with the lender as payee and
    //  its remit-to details, or Open again (SM-PAY-09); audited (AUD-PAY-011)"
    const { buyer, company } = await companyBuyerAsync('ar-finance');
    const posted = await postReceivableAsync({
      invoiceId: 'INV-AR-FIN-1', amount: 8000, companyId: company.id, customerId: buyer.id, storeId: 1,
    });
    const offered = await lockForOfferAsync({
      receivableId: posted.receivable.id,
      lender: 'Mzuzu Finance Bank',
      financingReference: 'FIN-2026-0042',
      actor: 'PRD-FIN-002',
      storeId: 1,
    });
    assert.equal(offered.ok, true);
    assert.equal(offered.state, RECEIVABLE_STATE.Offered);

    const second = await lockForOfferAsync({ receivableId: posted.receivable.id, lender: 'Another Lender', storeId: 1 });
    assert.equal(second.ok, false, 'a second offer is refused');
    assert.equal(second.refused, true);
    assert.equal(second.state, RECEIVABLE_STATE.Offered);

    const released = await releaseOfferAsync({ receivableId: posted.receivable.id, storeId: 1 });
    assert.equal(released.state, RECEIVABLE_STATE.Open, 'a lender that declines leaves it open again');

    await lockForOfferAsync({ receivableId: posted.receivable.id, lender: 'Mzuzu Finance Bank', storeId: 1 });
    const assigned = await assignToLenderAsync({
      receivableId: posted.receivable.id,
      lender: 'Mzuzu Finance Bank',
      remitToDetails: 'Account 0099-5521, Mzuzu Finance Bank, branch 04',
      financingReference: 'FIN-2026-0042',
      storeId: 1,
    });
    assert.equal(assigned.state, RECEIVABLE_STATE.Assigned);
    assert.equal(assigned.payee.type, PAYEE_TYPE.Lender);
    assert.equal(assigned.payee.name, 'Mzuzu Finance Bank');
    assert.match(assigned.payee.remitToDetails, /Account 0099-5521/);

    const trail = await auditTrailAsync({ entity: 'Receivable', entityId: posted.receivable.id });
    const states = trail.filter((e) => e.event === 'AUD-PAY-011').map((e) => e.after?.state);
    assert.ok(states.includes(RECEIVABLE_STATE.Offered));
    assert.ok(states.includes(RECEIVABLE_STATE.Open));
    assert.ok(states.includes(RECEIVABLE_STATE.Assigned));
    assert.ok(SM_PAY_09.some((t) => t.to === RECEIVABLE_STATE.Assigned));
  });

  test('AC-PAY-033-01-06', async () => {
    // "a payment received by the client is allocated to an Assigned receivable ... the allocation
    //  is flagged 'assigned - not for seller payout' and listed for finance staff to forward to
    //  the lender; the PAY-010 splits of the order lines on that invoice are not returned by
    //  IC-SEL-02 GetEligibleSplits"
    const { buyer, company, sessionId } = await companyBuyerAsync('ar-assigned');
    registerProvider('IC-SEL-02', {
      area: 'SEL',
      feature: 'PRD-SEL-016 (stand-in: SEL-016 is not built in this wave)',
      name: 'commission and fee rules in force',
      fn: async ({ operation }) => (operation === 'GetRulesInForce'
        ? { rule: { commissionRate: 0.1 }, ruleVersionIds: ['SEL-016-v3'] }
        : {}),
    });
    const product = (await repository('Product').getAllAsync((p) => p.published && p.vendorId && p.isShipEnabled !== false))[0];
    await api.post('/api/checkout-area/cart/items', { productId: product.id, quantity: 1 }, sessionId);
    const placed = await api.post('/api/checkout-area/checkout/confirm', {
      paymentMethodSystemName: MOBILE, termsAccepted: true, paymentData: { phone: '265880000001' },
    }, sessionId);
    assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? 'the order was placed');
    const order = await repository('Order').getOneAsync((o) => o.orderNumber === placed.orders[0].orderNumber);
    const attempts = await attemptsForOrderAsync(order);
    await transitionAsync({ transactionId: attempts[0].id, to: TX.Successful, reason: 'paid in the test', actor: 'test' });
    const splits = await createSplitsForOrderAsync({ orderNumber: order.orderNumber, storeId: 1 });
    assert.ok(splits.splits.length >= 1);

    const eligibleBefore = await eligibleSplitsAsync({});
    assert.ok(eligibleBefore.splits.some((s) => Number(s.orderId) === Number(order.id)),
      'before the invoice is financed, SEL-017 may settle the split');

    const posted = await postReceivableAsync({
      invoiceId: `INV-AR-ASSIGNED-${order.orderNumber}`,
      amount: order.total,
      companyId: company.id,
      customerId: buyer.id,
      orderId: order.id,
      orderNumber: order.orderNumber,
      storeId: 1,
    });
    await lockForOfferAsync({ receivableId: posted.receivable.id, lender: 'Lilongwe Trade Finance', storeId: 1 });
    await assignToLenderAsync({
      receivableId: posted.receivable.id,
      lender: 'Lilongwe Trade Finance',
      remitToDetails: 'Account 7781-0022',
      storeId: 1,
    });

    const allocated = await allocatePaymentAsync({
      paymentReference: 'BANK-IN-77110',
      allocations: [{ receivableId: posted.receivable.id, amount: 100 }],
      actor: 'finance@example.com',
      storeId: 1,
    });
    assert.equal(allocated.applied[0].assignedNotForPayout, true);
    assert.equal(allocated.applied[0].forwardToLender, 'Lilongwe Trade Finance');
    assert.equal(allocated.applied[0].rule, 'BR-PAY-131');

    const view = await receivablesViewAsync({ storeId: 1 });
    assert.ok(view.forwardToLender.some((f) => f.invoiceId === posted.receivable.invoiceId),
      'and finance has the list of what to forward');

    const eligibleAfter = await eligibleSplitsAsync({});
    assert.ok(!eligibleAfter.splits.some((s) => Number(s.orderId) === Number(order.id)),
      'the splits of a financed invoice are never settled to the seller');
    assert.ok(eligibleAfter.withheld.some((w) => w.rule === 'BR-PAY-131'));
  });

  test('AC-PAY-033-02-02', async () => {
    // "a receivable of the buyer is Assigned ... the lender is shown as the party to pay with its
    //  remit-to details, instead of the seller"
    const { buyer, company, sessionId } = await companyBuyerAsync('ar-statement-lender');
    const posted = await postReceivableAsync({
      invoiceId: 'INV-AR-LENDER-1',
      amount: 6000,
      companyId: company.id,
      customerId: buyer.id,
      payeeType: PAYEE_TYPE.Seller,
      payeeName: 'Mzuzu Coffee Growers',
      dueDate: daysAgo(-14),
      storeId: 1,
    });
    const before = await api.get('/api/payments/my/statement', sessionId);
    assert.equal(before.statement[0].payTo.name, 'Mzuzu Coffee Growers');

    await lockForOfferAsync({ receivableId: posted.receivable.id, lender: 'Blantyre Capital', storeId: 1 });
    await assignToLenderAsync({
      receivableId: posted.receivable.id,
      lender: 'Blantyre Capital',
      remitToDetails: 'Account 4410-9987, Blantyre Capital',
      financingReference: 'FIN-2026-0099',
      storeId: 1,
    });
    const after = await api.get('/api/payments/my/statement', sessionId);
    const line = after.statement.find((l) => l.invoiceId === 'INV-AR-LENDER-1');
    assert.equal(line.payTo.type, PAYEE_TYPE.Lender);
    assert.equal(line.payTo.name, 'Blantyre Capital');
    assert.match(line.payTo.remitToDetails, /4410-9987/);
    assert.equal(line.financingReference, 'FIN-2026-0099');
    assert.equal(after.assigned, 1);
  });

  test('AC-PAY-033-01-07', async () => {
    // "SEL-025 issues a commission invoice to a seller and calls PostReceivable (IC-PAY-08,
    //  consumed as IC-SEL-03) ... its debtor is the vendor (debtor type Vendor) and it follows the
    //  same ageing and allocation rules"
    const vendor = (await repository('Vendor').getAllAsync(() => true))[0];
    const provider = providers('IC-PAY-08').find((p) => p.feature === 'PRD-PAY-033');
    const posted = await provider.fn({
      operation: 'PostReceivable',
      invoiceId: 'SEL-COMM-AR-0001',
      amount: 7500,
      debtorType: DEBTOR_TYPE.Vendor,
      vendorId: vendor.id,
      dueDate: daysAgo(15),
      currencyCode: 'MWK',
      actor: 'PRD-SEL-025',
      storeId: 1,
    });
    assert.equal(posted.ok, true, posted.message);
    assert.equal(posted.receivable.debtorType, DEBTOR_TYPE.Vendor);
    assert.equal(Number(posted.receivable.vendorId), Number(vendor.id));

    // the same ageing
    const report = await withSettingAsync('pay.receivable.agingbands', [
      { name: '1-30 days', fromDays: 0, toDays: 30 },
    ], async () => agingReportAsync({ storeId: 1 }));
    const band = report.bands.find((b) => b.band === '1-30 days');
    assert.ok(band.receivables.includes(posted.receivable.id), 'a seller debt ages like any other');

    // and the same allocation
    const allocated = await allocatePaymentAsync({
      allocations: [{ receivableId: posted.receivable.id, amount: 7500 }],
      paymentReference: 'SELLER-PAID-001',
      storeId: 1,
    });
    assert.equal(allocated.applied[0].state, RECEIVABLE_STATE.Settled);
    const sellerStatement = await statementAsync({ vendorId: vendor.id, storeId: 1 });
    assert.ok(sellerStatement.statement.some((l) => l.invoiceId === 'SEL-COMM-AR-0001'));
  });

  test('AC-PAY-033-01-08', async () => {
    // "a receivable is Assigned and the lender reports to FIN-002 that the buyer paid it ... an
    //  allocation with source LenderReport and the lender reference is saved (no platform
    //  payment), the open amount falls and the receivable becomes Settled when it reaches zero"
    const { buyer, company } = await companyBuyerAsync('ar-lender-report');
    const posted = await postReceivableAsync({
      invoiceId: 'INV-AR-EXT-1', amount: 5000, companyId: company.id, customerId: buyer.id, storeId: 1,
    });
    const tooEarly = await allocateExternalAsync({
      receivableId: posted.receivable.id, amount: 1000, lenderReference: 'LND-1', storeId: 1,
    });
    assert.equal(tooEarly.ok, false, 'only an assigned receivable takes a lender report');

    await lockForOfferAsync({ receivableId: posted.receivable.id, lender: 'Zomba Discount House', storeId: 1 });
    await assignToLenderAsync({
      receivableId: posted.receivable.id, lender: 'Zomba Discount House', remitToDetails: 'Account 1', storeId: 1,
    });

    const part = await allocateExternalAsync({
      receivableId: posted.receivable.id, amount: 2000, lenderReference: 'LND-2026-0001', storeId: 1,
    });
    assert.equal(part.ok, true);
    assert.equal(part.allocation.source, ALLOCATION_SOURCE.LenderReport);
    assert.equal(part.allocation.externalReference, 'LND-2026-0001');
    assert.equal(part.noPlatformPayment, true);
    assert.equal(part.receivable.openAmount, 3000);
    assert.equal(part.state, RECEIVABLE_STATE.Assigned);

    const rest = await allocateExternalAsync({
      receivableId: posted.receivable.id, amount: 3000, lenderReference: 'LND-2026-0002', storeId: 1,
    });
    assert.equal(rest.receivable.openAmount, 0);
    assert.equal(rest.state, RECEIVABLE_STATE.Settled, 'settled when it reaches zero');

    const trail = await auditTrailAsync({ entity: 'Receivable', entityId: posted.receivable.id });
    assert.ok(trail.some((e) => e.event === 'AUD-PAY-011' && e.after?.source === ALLOCATION_SOURCE.LenderReport));
    assert.equal(RECEIVABLE_HOLD.decision, 'PAID-STUB');
  });
});
