// Currency and the tax authority: PRD-PAY-023 multi-currency settlement (3 ACs),
// PRD-PAY-025 the fiscal e-invoicing framework (6), PRD-PAY-026 KRA eTIMS (1) and
// PRD-PAY-027 MRA EIS (1). One test per AC, named by AC ID.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync, SESSIONS, createCustomerAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { getSettingAsync, saveSettingAsync, deleteSettingAsync } from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { deliveriesAsync } from '../../packages/server/src/core/messages.js';
import { providers, extensionRegister } from '../../packages/server/src/core/providers.js';
import { publishAsync } from '../../packages/server/src/core/events.js';
import { declaredSecretKeys, isDeclaredSecretKey } from '../../packages/server/src/core/pack-loader.js';
import {
  currenciesAsync, chooseCurrencyAsync, chosenCurrencyAsync, settlementPlanAsync,
  recordCurrencyAsync, currencyViewAsync, conversionFeeAsync, settlementCurrencyAsync,
  CURRENCY_HOLD,
} from '../../packages/server/src/plugins/product-pay/services/currency.js';
import {
  fiscalAdapterAsync, enqueueSubmissionAsync, runFiscalTaskAsync, queueCreditNoteAsync,
  submitFiscalAsync, fiscalTokensAsync, submissionsViewAsync, invoiceIsFinalAsync,
  payloadForAsync, saveFiscalCredentialAsync, fiscalCredentialAsync, fiscalSecretKeyNames,
  retryPolicyAsync, fiscalQueueState, FISCAL_STATE, DOCUMENT_TYPE, SM_PAY_07, FISCAL_HOLD,
} from '../../packages/server/src/plugins/product-pay/services/fiscal.js';
import { attemptsForOrderAsync, transitionAsync, TX } from '../../packages/server/src/plugins/product-pay/services/transactions.js';
import { saveCategoryAsync, saveRateAsync } from '../../packages/server/src/plugins/product-pay/services/tax.js';
import {
  requestRefundAsync, approveRefundAsync, sendToProviderAsync, completeRefundAsync,
} from '../../packages/server/src/plugins/product-pay/services/refunds.js';
import { clearPlacementInterval } from '../../packages/server/src/plugins/product-chk/services/resilience.js';
import { mockRegistry, setMockHealth } from '@product/mocks';

let api;
before(async () => {
  api = await startAsync();
  // the letter of the law is Kenyan here: KTDA prices in USD and files with KRA (E-INV)
  await api.post('/api/platform/packs/apply', { clientId: 'KTDA', storeId: 1 }, SESSIONS.admin);
});
after(() => api?.stop());

const MPESA = 'Payments.MPesa';

let n = 0;
async function shopperAsync(label) {
  n += 1;
  const customer = await createCustomerAsync({
    email: `fx-${n}@example.com`, firstName: 'Fx', lastName: 'Shopper', roles: ['Registered'], phone: `+2547004${1000 + n}`,
  });
  const sessionId = `${label}-${customer.id}`;
  await api.post('/api/identity/sign-in', { email: customer.email, password: 'demo' }, sessionId);
  clearPlacementInterval(customer.id);
  return { customer, sessionId };
}

async function productAsync() {
  const quotas = await repository('Quota').getAllAsync((q) => q.scope === 'product');
  const reserved = new Set(quotas.map((q) => String(q.refId)));
  const rows = await repository('Product').getAllAsync((p) => p.published === true && !p.deleted
    && p.isShipEnabled !== false && p.vendorId && !reserved.has(String(p.id))
    && !(p.limitedToCustomerRoles?.length > 0));
  return rows[0];
}

async function placedAsync(label, { pay = false, currencyCode = null } = {}) {
  const product = await productAsync();
  const who = await shopperAsync(label);
  if (currencyCode) {
    await chooseCurrencyAsync({ sessionId: who.sessionId, customerId: who.customer.id, code: currencyCode, storeId: 1 });
  }
  await api.post('/api/checkout-area/cart/items', { productId: product.id, quantity: 1 }, who.sessionId);
  const placed = await api.post('/api/checkout-area/checkout/confirm', {
    paymentMethodSystemName: MPESA,
    termsAccepted: true,
    paymentData: { phone: '254700000001' },
  }, who.sessionId);
  assert.equal(placed.ok, true, placed.failures?.[0]?.message ?? placed.message ?? 'the order was placed');
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === placed.orders[0].orderNumber);
  const attempts = await attemptsForOrderAsync(order);
  if (pay) {
    await transitionAsync({
      transactionId: attempts[0].id, to: TX.Successful, reason: 'paid in the test', actor: 'test',
    });
  }
  return {
    order: await repository('Order').getByIdAsync(Number(order.id)),
    transaction: attempts[0],
    items: await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id)),
    ...who,
    product,
  };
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

/* ============================================= PRD-PAY-023 multi-currency ============== */

describe('PRD-PAY-023 paying in one currency, banking in another', () => {
  test('AC-PAY-023-01-01', async () => {
    // "several currencies are active and rates are maintained (native rate provider) ... prices
    //  and totals are shown in it; the order stores the customer currency and rate"
    const active = await currenciesAsync({ storeId: 1 });
    assert.ok(active.currencies.length >= 2, 'the KTDA pack maintains several currencies');
    assert.equal(active.primary.code, 'USD', 'USD is the base currency (REQ-KTDA-LOC-002)');
    assert.match(active.provider, /native rate provider/);
    const kes = active.currencies.find((c) => c.code === 'KES');
    assert.ok(kes.rate > 1, 'the rate the pack maintains');

    const placed = await placedAsync('fx-order', { currencyCode: 'KES' });
    const chosen = await chosenCurrencyAsync({ sessionId: placed.sessionId, customerId: placed.customer.id, storeId: 1 });
    assert.equal(chosen.code, 'KES');

    const order = await repository('Order').getByIdAsync(Number(placed.order.id));
    assert.equal(order.customerCurrencyCode, 'KES', 'the order stores the customer currency');
    assert.equal(order.currencyRate, kes.rate, 'and the rate that applied');
    assert.equal(order.baseCurrencyCode, 'USD');
    const transaction = await repository('PaymentTransaction').getByIdAsync(Number(placed.transaction.id));
    assert.equal(transaction.customerCurrencyCode, 'KES');
    assert.equal(transaction.exchangeRate, kes.rate);

    const trail = await auditTrailAsync({ entity: 'Order', entityId: order.id });
    assert.ok(trail.some((e) => e.feature === 'PRD-PAY-023'));
  });

  test('AC-PAY-023-01-02', async () => {
    // "the gateway supports multi-currency charging ... the charge is in the customer currency and
    //  the rate and any conversion fee are disclosed before payment"
    await withSettingsAsync({
      'pay.currency.settlement': { [MPESA]: 'KES' },
      'pay.currency.conversionfee': 0.015,
    }, async () => {
      const plan = await settlementPlanAsync({
        systemName: MPESA, amount: 12950, customerCurrencyCode: 'KES', storeId: 1,
      });
      assert.equal(plan.ok, true);
      assert.equal(plan.charge.currencyCode, 'KES', 'the rail is charged in the shopper s own currency');
      assert.equal(plan.charge.inCustomerCurrency, true);
      assert.equal(plan.charge.amount, 12950);
      assert.equal(plan.multiCurrencyCharging, true);
      // and what the shopper is told before paying
      assert.equal(plan.disclosedBeforePayment.rate, plan.customerCurrency.rate);
      assert.match(plan.disclosedBeforePayment.rateText, /1 USD = /);
      assert.equal(plan.disclosedBeforePayment.conversionFee, Number((12950 * 0.015).toFixed(2)));
      assert.equal(plan.conversionFeeStated, true);
      assert.equal(plan.hold, null, 'the client stated what this rail settles in, so C-FX is answered for it');
    });
  });

  test('AC-PAY-023-02-01', async () => {
    // "the gateway settles only in base currency ... the charge is made in base currency (USD for
    //  KTDA, C-FX) and the converted amount is shown before payment"
    const settlement = await settlementCurrencyAsync({ systemName: MPESA, storeId: 1 });
    assert.equal(settlement.notStatedInSource, true, 'what M-Pesa settles in is exactly what C-FX asks');
    assert.equal(settlement.decision, 'C-FX');
    const fee = await conversionFeeAsync(1);
    assert.equal(fee.notStatedInSource, true, 'no conversion fee is stated in either source');
    assert.equal(fee.percentage, null, 'so none is added');

    const plan = await settlementPlanAsync({
      systemName: MPESA, amount: 12950, customerCurrencyCode: 'KES', storeId: 1,
    });
    assert.equal(plan.charge.currencyCode, 'USD', 'the charge falls back to the base currency');
    assert.equal(plan.charge.inCustomerCurrency, false);
    assert.equal(plan.amountInCustomerCurrency, 12950);
    assert.equal(plan.charge.amount, plan.amountInBaseCurrency, 'and the converted amount is what is charged');
    assert.ok(plan.charge.amount > 0 && plan.charge.amount < 12950);
    assert.equal(plan.disclosedBeforePayment.convertedAmount, plan.amountInBaseCurrency,
      'the shopper sees the converted amount before paying');
    assert.equal(plan.conversionFee, null);
    assert.equal(plan.hold.decision, 'C-FX');
    assert.equal(CURRENCY_HOLD.label, 'Prototype default - decision C-FX pending');

    const view = await currencyViewAsync({ systemName: MPESA, amount: 12950, storeId: 1 });
    assert.equal(view.ok, true);
    assert.match(view.catalogueOwner, /CAT-042/);
  });
});

/* ============================================= PRD-PAY-025 the fiscal framework ======== */

describe('PRD-PAY-025 sending each invoice to the tax authority', () => {
  before(async () => {
    await saveFiscalCredentialAsync({ adapterName: 'KRA-eTIMS', value: 'ktda-etims-key', storeId: 1 });
  });

  test('AC-PAY-025-01-01', async () => {
    // "e-invoicing is enabled for the country ... the PAY consumer only enqueues the submission;
    //  the PAY task submits it through the country adapter; status Submitted / Accepted / Rejected
    //  is recorded (SM-PAY-07)"
    const adapter = await fiscalAdapterAsync(1);
    assert.equal(adapter.enabled, true, 'the KTDA pack selects an adapter for Kenya');
    assert.equal(adapter.name, 'KRA-eTIMS');
    assert.equal(adapter.decision, 'E-INV');

    const placed = await placedAsync('fiscal-invoice', { pay: true });
    await publishAsync('Invoice.Issued', {
      invoiceId: `INV-${placed.order.orderNumber}`,
      order: { id: placed.order.id, orderNumber: placed.order.orderNumber },
      storeId: 1,
    });
    const queued = await repository('FiscalSubmission')
      .getOneAsync((s) => s.documentId === `INV-${placed.order.orderNumber}`);
    assert.ok(queued, 'the consumer enqueued it');
    assert.equal(queued.status, FISCAL_STATE.Queued, 'and did nothing else itself');
    assert.ok(fiscalQueueState().some((j) => Number(j.submissionId) === Number(queued.id)));

    const run = await runFiscalTaskAsync({ actor: 'finance@example.com', storeId: 1 });
    const handled = run.handled.find((h) => Number(h.submissionId) === Number(queued.id));
    assert.equal(handled.status, FISCAL_STATE.Accepted);
    assert.ok(handled.fiscalNumber, 'the authority answered with a fiscal number');
    const after = await repository('FiscalSubmission').getByIdAsync(Number(queued.id));
    assert.equal(after.status, FISCAL_STATE.Accepted);
    assert.ok(after.qrPayload);
    assert.ok(SM_PAY_07.some((t) => t.to === FISCAL_STATE.Accepted));
    const trail = await auditTrailAsync({ entity: 'FiscalSubmission', entityId: queued.id });
    assert.ok(trail.length >= 1);
  });

  test('AC-PAY-025-01-02', async () => {
    // "submission fails ... when the error is transient, then it is retried per the retry policy;
    //  persistent failure alerts finance staff"
    const retry = await retryPolicyAsync(1);
    assert.equal(retry.key, 'pay.fiscal.retrycount');
    assert.equal(retry.notStatedInSource, true, 'how many times is a client value, not stated in source');

    const placed = await placedAsync('fiscal-retry', { pay: true });
    await enqueueSubmissionAsync({
      documentId: `INV-RETRY-${placed.order.orderNumber}`,
      orderId: placed.order.id,
      orderNumber: placed.order.orderNumber,
      storeId: 1,
    });
    const submission = await repository('FiscalSubmission')
      .getOneAsync((s) => s.documentId === `INV-RETRY-${placed.order.orderNumber}`);

    setMockHealth('KRA-eTIMS', 'failing');
    let first;
    try {
      first = await withSettingsAsync({ 'pay.fiscal.retrycount': 2 }, async () => runFiscalTaskAsync({
        submissionId: submission.id, storeId: 1, gateways: (await import('@product/mocks')).messageGateways,
      }));
    } finally {
      setMockHealth('KRA-eTIMS', 'healthy');
    }
    const attempt = first.handled[0];
    assert.equal(attempt.status, FISCAL_STATE.Queued, 'a transient error leaves it queued');
    assert.equal(attempt.transient, true);
    assert.equal(attempt.retried, true, 'and it goes back for another try');

    // when the tries run out, finance is told
    setMockHealth('KRA-eTIMS', 'failing');
    let last;
    try {
      last = await withSettingsAsync({ 'pay.fiscal.retrycount': 1 }, async () => runFiscalTaskAsync({
        submissionId: submission.id, storeId: 1, gateways: (await import('@product/mocks')).messageGateways,
      }));
    } finally {
      setMockHealth('KRA-eTIMS', 'healthy');
    }
    assert.equal(last.handled[0].retried, false);
    assert.equal(last.handled[0].alerted, 'Pay.FiscalSubmissionFailed');
    const sent = await deliveriesAsync();
    assert.ok(sent.some((d) => d.event === 'Pay.FiscalSubmissionFailed'), 'the alert went through TRK-005');

    // and once the authority is reachable again the same submission goes through
    const recovered = await runFiscalTaskAsync({ submissionId: submission.id, storeId: 1 });
    assert.equal(recovered.handled[0].status, FISCAL_STATE.Accepted);
  });

  test('AC-PAY-025-02-01', async () => {
    // "the authority returns a fiscal number or QR ... the fiscal number and QR payload are
    //  printed through a PAY token provider registered with DOC-001 (IC-DOC-02); PAY does not
    //  override IPdfService; an invoice with no fiscal data yet gets no fiscal tokens"
    const placed = await placedAsync('fiscal-tokens', { pay: true });
    const documentId = `INV-TOKENS-${placed.order.orderNumber}`;
    await enqueueSubmissionAsync({
      documentId, orderId: placed.order.id, orderNumber: placed.order.orderNumber, storeId: 1,
    });

    const before = await fiscalTokensAsync({ documentId });
    assert.deepEqual(before.tokens, {}, 'nothing is printed before the authority has answered');
    assert.match(before.reason, /no fiscal data|Queued/i);

    const submission = await repository('FiscalSubmission').getOneAsync((s) => s.documentId === documentId);
    await runFiscalTaskAsync({ submissionId: submission.id, storeId: 1 });
    const tokens = await fiscalTokensAsync({ documentId });
    assert.ok(tokens.tokens['%Fiscal.Number%'], 'the fiscal number is a document token');
    assert.ok(tokens.tokens['%Fiscal.QrPayload%']);
    assert.equal(tokens.contract, 'IC-DOC-02');
    assert.equal(tokens.payOverridesPdfService, false);
    assert.match(tokens.owner, /DOC-001 owns IPdfService/);

    // the provider is registered with DOC-001, and PAY overrides no PDF service
    assert.ok(providers('IC-DOC-02').some((p) => p.feature === 'PRD-PAY-025'));
    const register = extensionRegister();
    assert.ok(!register.some((e) => e.owner === 'Product.PAY' && /IPdfService/.test(e.target ?? '')));
  });

  test('AC-PAY-025-03-01', async () => {
    // "a refund is completed (PAY-016) ... the credit note is rendered by DOC-001 templates with
    //  the PAY fiscal tokens in the same way, submitted through the same adapter and linked to the
    //  original invoice"
    const placed = await placedAsync('fiscal-credit', { pay: true });
    await enqueueSubmissionAsync({
      documentId: `INV-CREDIT-${placed.order.orderNumber}`,
      orderId: placed.order.id,
      orderNumber: placed.order.orderNumber,
      storeId: 1,
    });
    const invoice = await repository('FiscalSubmission')
      .getOneAsync((s) => s.documentId === `INV-CREDIT-${placed.order.orderNumber}`);
    await runFiscalTaskAsync({ submissionId: invoice.id, storeId: 1 });

    const requested = await requestRefundAsync({
      orderNumber: placed.order.orderNumber,
      amount: Number((Number(placed.order.total) / 2).toFixed(2)),
      reason: 'one bag was short',
      requestedBy: 'finance@example.com',
      storeId: 1,
    });
    assert.equal(requested.ok, true, requested.message ?? 'the refund was raised');
    if (requested.awaitingApproval) {
      await approveRefundAsync({ refundId: requested.refund.id, approver: 'finance.approver@example.com', storeId: 1 });
    }
    await sendToProviderAsync({ refundId: requested.refund.id, storeId: 1 });
    const done = await completeRefundAsync({ refundId: requested.refund.id, actor: 'finance@example.com', storeId: 1 });
    assert.equal(done.ok, true, done.message ?? 'the refund completed');

    const creditNote = await repository('FiscalSubmission')
      .getOneAsync((s) => s.documentType === DOCUMENT_TYPE.CreditNote
        && s.documentId === `credit-note-${requested.refund.id}`);
    assert.ok(creditNote, 'the completed refund queued a credit note');
    assert.equal(Number(creditNote.linkedInvoiceId), Number(invoice.id), 'linked to the original invoice');
    assert.equal(creditNote.adapterName, invoice.adapterName, 'through the same adapter');
    const run = await runFiscalTaskAsync({ submissionId: creditNote.id, storeId: 1 });
    assert.equal(run.handled[0].status, FISCAL_STATE.Accepted);
    const queued = await queueCreditNoteAsync({ refundId: requested.refund.id, orderId: placed.order.id, storeId: 1 });
    assert.match(queued.renderedBy, /DOC-001 templates/);
  });

  test('AC-PAY-025-04-01', async () => {
    // "an invoice is submitted ... line tax amounts and rates are those calculated by PAY-020 for
    //  the order"
    const category = await saveCategoryAsync({ name: 'Fiscal test goods', actor: 'finance@example.com', storeId: 1 });
    await saveRateAsync({
      taxCategoryId: category.category.id, percentage: 16, actor: 'finance@example.com', storeId: 1,
    });
    const placed = await placedAsync('fiscal-tax', { pay: true });
    await enqueueSubmissionAsync({
      documentId: `INV-TAX-${placed.order.orderNumber}`,
      orderId: placed.order.id,
      orderNumber: placed.order.orderNumber,
      storeId: 1,
    });
    const submission = await repository('FiscalSubmission')
      .getOneAsync((s) => s.documentId === `INV-TAX-${placed.order.orderNumber}`);
    const payload = await payloadForAsync({ submission, storeId: 1 });
    assert.equal(payload.orderNumber, placed.order.orderNumber);
    assert.equal(payload.lines.length, placed.items.length);
    assert.match(payload.taxFrom, /PRD-PAY-020/);
    const line = payload.lines[0];
    const item = placed.items[0];
    assert.equal(line.net, Number(Number(item.subtotal).toFixed(2)));
    assert.equal(line.tax, Number((line.net * (line.taxPercentage / 100)).toFixed(2)),
      'the tax filed is the tax PAY-020 calculated');
    assert.equal(payload.totalTax, Number(payload.lines.reduce((sum, l) => sum + l.tax, 0).toFixed(2)));
  });

  test('AC-PAY-025-01-03', async () => {
    // "SEL-025 issues a commission invoice to a seller and calls PAY SubmitFiscal (IC-PAY-09,
    //  consumed as IC-SEL-03) ... a FiscalSubmission of document type CommissionInvoice is queued
    //  and handled as in story 01; the fiscal status is returned to SEL"
    const vendor = (await repository('Vendor').getAllAsync(() => true))[0];
    const answer = await submitFiscalAsync({
      documentReference: 'SEL-COMM-2026-0007',
      vendorId: vendor.id,
      storeId: 1,
    });
    assert.equal(answer.ok, true);
    assert.equal(answer.contract, 'IC-PAY-09');
    assert.equal(answer.documentType, DOCUMENT_TYPE.CommissionInvoice);
    assert.equal(answer.status, FISCAL_STATE.Queued, 'the status goes back to SEL');
    assert.equal(answer.sameQueueAndAdapters, true);

    const run = await runFiscalTaskAsync({ submissionId: answer.submissionId, storeId: 1 });
    assert.equal(run.handled[0].status, FISCAL_STATE.Accepted);
    const saved = await repository('FiscalSubmission').getByIdAsync(Number(answer.submissionId));
    assert.equal(saved.documentType, DOCUMENT_TYPE.CommissionInvoice);
    assert.equal(Number(saved.vendorId), Number(vendor.id));

    // BR-PAY-120: the document is final only once the authority has accepted it
    const final = await invoiceIsFinalAsync({ orderNumber: 'no-such-order' });
    assert.equal(final.final, false);
    const view = await submissionsViewAsync({ storeId: 1 });
    assert.equal(view.rule, 'BR-PAY-120');
    assert.equal(view.tokenProvider.registered, true);
    assert.deepEqual(FISCAL_HOLD.decisions, ['PH-INF', 'E-INV', 'DOC-LIB']);
  });
});

/* ============================================= PRD-PAY-026 and PRD-PAY-027 ============= */

describe('PRD-PAY-026 the Kenyan authority adapter', () => {
  test('AC-PAY-026-01-01', async () => {
    // "the eTIMS adapter is configured with KTDA's credentials and the eTIMS interface
    //  specification has been received, when an invoice or credit note is submitted, then it is
    //  sent per that specification and the returned fiscal data stored - held by E-INV, not binding
    //  until the specification is received"
    const saved = await saveFiscalCredentialAsync({
      adapterName: 'KRA-eTIMS', key: 'apikey', value: 'ktda-etims-secret', actor: 'admin@example.com', storeId: 1,
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.exportedInPacks, false, 'BR-PAY-110: a credential is never exported in a pack');
    assert.equal(await fiscalCredentialAsync({ adapterName: 'KRA-eTIMS', storeId: 1 }), 'ktda-etims-secret');
    // every fiscal credential key is in the PAY key catalogue as a secret (BR-PAY-111)
    const secrets = declaredSecretKeys();
    for (const key of fiscalSecretKeyNames()) {
      assert.ok(secrets.some((k) => k.key === key), `${key} is in the PAY key catalogue`);
      assert.equal(isDeclaredSecretKey(key), true, `${key} is flagged secret, so a pack cannot carry it`);
    }

    const adapter = await fiscalAdapterAsync(1);
    assert.equal(adapter.name, 'KRA-eTIMS', 'the Kenya pack selects eTIMS');
    assert.equal(adapter.feature, 'PRD-PAY-026');
    assert.equal(adapter.country, 'KE');

    const placed = await placedAsync('etims', { pay: true });
    await enqueueSubmissionAsync({
      documentId: `INV-ETIMS-${placed.order.orderNumber}`,
      orderId: placed.order.id,
      orderNumber: placed.order.orderNumber,
      storeId: 1,
    });
    const submission = await repository('FiscalSubmission')
      .getOneAsync((s) => s.documentId === `INV-ETIMS-${placed.order.orderNumber}`);
    const run = await runFiscalTaskAsync({ submissionId: submission.id, storeId: 1 });
    const handled = run.handled[0];
    assert.equal(handled.status, FISCAL_STATE.Accepted);
    assert.match(handled.fiscalNumber, /^KRA-/, 'the authority s own reference is stored');
    assert.match(handled.sentPerSpecification, /specification has not been received/,
      'and the payload is the contract shape only until E-INV is answered');
    const stored = await repository('FiscalSubmission').getByIdAsync(Number(submission.id));
    assert.ok(stored.qrPayload);
    assert.equal(mockRegistry['KRA-eTIMS'].decision, 'E-INV');
  });
});

describe('PRD-PAY-027 the Malawian authority adapter', () => {
  test('AC-PAY-027-01-01', async () => {
    // the same criterion for MRA EIS: configured with Malawi Post's credentials, sent per the
    // specification, the returned fiscal data stored - held by E-INV
    await withSettingsAsync({ 'pay.fiscal.adapter': 'MRA-EIS' }, async () => {
      await saveFiscalCredentialAsync({
        adapterName: 'MRA-EIS', key: 'apikey', value: 'mpc-eis-secret', actor: 'admin@example.com', storeId: 1,
      });
      const adapter = await fiscalAdapterAsync(1);
      assert.equal(adapter.name, 'MRA-EIS');
      assert.equal(adapter.feature, 'PRD-PAY-027');
      assert.equal(adapter.country, 'MW');

      const placed = await placedAsync('eis', { pay: true });
      await enqueueSubmissionAsync({
        documentId: `INV-EIS-${placed.order.orderNumber}`,
        orderId: placed.order.id,
        orderNumber: placed.order.orderNumber,
        storeId: 1,
      });
      const submission = await repository('FiscalSubmission')
        .getOneAsync((s) => s.documentId === `INV-EIS-${placed.order.orderNumber}`);
      assert.equal(submission.adapterName, 'MRA-EIS');
      assert.equal(submission.country, 'MW');
      const run = await runFiscalTaskAsync({ submissionId: submission.id, storeId: 1 });
      assert.equal(run.handled[0].status, FISCAL_STATE.Accepted);
      assert.match(run.handled[0].fiscalNumber, /^MRA-/);
      const tokens = await fiscalTokensAsync({ documentId: submission.documentId });
      assert.equal(tokens.tokens['%Fiscal.Authority%'], 'MRA-EIS');
      assert.equal(tokens.tokens['%Fiscal.Country%'], 'MW');
    });
  });
});
