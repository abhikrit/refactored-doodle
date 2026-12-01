// Batch G of PRD-ORD: invoices PRD-ORD-009 (6 ACs), contract drafting PRD-ORD-016 (5),
// e-signature PRD-ORD-017 (3), amendments PRD-ORD-018 (4), the repository PRD-ORD-019 (2),
// award and acceptance letters PRD-ORD-020 (3), performance securities PRD-ORD-021 (4),
// contract execution PRD-ORD-022 (5) and the proforma PRD-ORD-025 (4). One test per AC.
//
// Every document is rendered by PRD-DOC-001 through IC-DOC-01, which is not built in this wave:
// where a test needs a rendered file it registers a renderer of its own, and where it does not
// the answer says who would render it.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { registerProvider, providers } from '../../packages/server/src/core/providers.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import { publishedEvents } from '../../packages/server/src/core/events.js';
import {
  saveServiceCredentialAsync,
} from '../../packages/server/src/plugins/product-doc/services/integrity.js';
import {
  activeTemplateAsync,
} from '../../packages/server/src/plugins/product-doc/services/templates.js';
import {
  invoiceFieldsAsync, invoiceTokensAsync, issueInvoiceAsync, enqueueInvoiceJobAsync,
  runInvoiceTaskAsync, consolidatedReceiptAsync, issueCheckoutInvoicesAsync,
  draftContractAsync, sendForReviewAsync, reviewQueueAsync, reviewContractAsync,
  saveContractTemplateAsync, contractVersionsAsync, sendForSigningAsync, recordSignatureAsync,
  handleSignatureCallbackAsync, saveSigningCredentialAsync, signaturesAsync,
  proposeAmendmentAsync, decideAmendmentAsync, compareVersionsAsync, searchContractsAsync,
  exportContractAsync, issueLetterAsync, acceptLetterAsync, runLetterTaskAsync,
  recordSecurityAsync, runSecurityTaskAsync, releaseSecurityAsync, invokeSecurityAsync,
  saveScheduleLineAsync, saveMilestoneAsync, completeContractAsync, runCallOffTaskAsync,
  drawdownAsync, completeMilestoneAsync, contractOrdersAsync, issueProformaAsync,
  useProformaAsync, linkProformaToLetterOfCreditAsync, quotePdfAsync,
  CONTRACT_STATE, SECURITY_STATE, LETTER_STATE,
} from '../../packages/server/src/plugins/product-ord/services/contracts.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const DAY = 24 * 60 * 60 * 1000;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const sellerAsync = () => byEmail('seller@example.com');

async function withSettingsAsync(values, fn, storeId = 1) {
  const kept = {};
  for (const [key, value] of Object.entries(values)) {
    kept[key] = { store: await getSettingAsync(key, storeId), shared: await getSettingAsync(key, 0) };
    if (value === undefined) {
      await deleteSettingAsync(key, storeId);
      await deleteSettingAsync(key, 0);
    } else await saveSettingAsync(key, value, storeId);
  }
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(kept)) {
      if (value.store === undefined) await deleteSettingAsync(key, storeId);
      else await saveSettingAsync(key, value.store, storeId);
      if (value.shared !== undefined) await saveSettingAsync(key, value.shared, 0);
    }
  }
}

/** A provider registered only for one test is taken out again at the end of it. */
function dropProvider(contractId, name) {
  const list = providers(contractId);
  const index = list.findIndex((p) => p.name === name);
  if (index >= 0) list.splice(index, 1);
}

async function orderAsync(m, extra = {}) {
  return repository('Order').insertAsync({
    orderNumber: `ORD-G-${m}`,
    customerId: (await buyerAsync()).id,
    customerEmail: 'buyer@example.com',
    storeId: 1,
    orderStatus: 'Processing',
    paymentStatus: 'Paid',
    total: 1200,
    tax: 160,
    paymentFee: 20,
    deliveryFee: 30,
    serviceFee: 10,
    createdOnUtc: new Date().toISOString(),
    ...extra,
  });
}

const COMPANY = {
  'ord.invoice.companylegalname': 'Prototype Trading Ltd',
  'ord.invoice.companyaddress': '1 Prototype Road',
  'ord.invoice.companytaxnumber': 'TAX-0001',
};

/* ======================================= PRD-ORD-009 ================================== */

describe('PRD-ORD-009 the invoices', () => {
  test('AC-ORD-009-03-01', async () => {
    const m = mark();
    await withSettingsAsync({
      ...COMPANY,
      'ordersettings.attachpdfinvoicetoorderpaidemail': true,
      'ordersettings.attachpdfinvoicetoorderplacedemail': false,
    }, async () => {
      const order = await orderAsync(m);
      const notChosen = await enqueueInvoiceJobAsync({ orderId: order.id, event: 'OrderPlaced' });
      assert.equal(notChosen.enqueued, false, 'the point the client did not choose enqueues nothing');
      const queued = await enqueueInvoiceJobAsync({ orderId: order.id, event: 'OrderPaid' });
      assert.equal(queued.enqueued, true, 'the chosen point enqueues a job');
      assert.equal(queued.setting, 'ordersettings.attachpdfinvoicetoorderpaidemail');
      const ran = await runInvoiceTaskAsync({});
      assert.ok(ran.issued >= 1, 'the scheduled task issues it, without manual action');
      const invoice = await repository('InvoiceDocument')
        .getOneAsync((d) => Number(d.orderId) === Number(order.id));
      assert.ok(invoice.number, 'the InvoiceDocument carries its number');
      assert.ok(publishedEvents().some((e) => e.eventName === 'Invoice.Issued'),
        'Invoice.Issued is published for PAY-025');
      assert.equal(invoice.rendered, true, 'the PDF is rendered through IC-DOC-01');
      const template = await activeTemplateAsync({ documentType: 'Invoice', storeId: 1 });
      assert.ok(template, 'from the active invoice template of PRD-DOC-001');
      assert.ok(invoice.documentRecordId, 'and the document is kept by PRD-DOC-002');
      const document = await repository('DocumentRecord')
        .getByIdAsync(Number(invoice.documentRecordId));
      assert.equal(document.documentType, 'Invoice');
      assert.equal(document.templateCode, template.code);
    });
  });

  test('AC-ORD-009-01-01', async () => {
    const m = mark();
    await withSettingsAsync(COMPANY, async () => {
      const seller = await sellerAsync();
      const sellerVendor = await repository('Vendor').getByIdAsync(Number(seller.vendorId));
      const reference = `chk-${m}`;
      const first = await orderAsync(`${m}a`, { checkoutReference: reference, vendorId: seller.vendorId, vendorName: sellerVendor.name });
      const second = await orderAsync(`${m}b`, { checkoutReference: reference, vendorId: null });
      // the second sub-order still holds two sellers' items (Marketplace split off)
      const vendorTwo = await repository('Vendor').insertAsync({ name: `Second seller ${m}`, active: true });
      for (const vendorId of [seller.vendorId, vendorTwo.id]) {
        // eslint-disable-next-line no-await-in-loop
        await repository('OrderItem').insertAsync({
          orderId: second.id, productId: 1, vendorId, quantity: 1, unitPrice: 100,
        });
      }
      await repository('OrderItem').insertAsync({
        orderId: first.id, productId: 1, vendorId: seller.vendorId, quantity: 1, unitPrice: 100,
      });
      const out = await issueCheckoutInvoicesAsync({ checkoutReference: reference });
      assert.equal(out.ok, true);
      assert.equal(out.subOrders, 2, 'both sub-orders are invoiced');
      const forFirst = out.invoices.filter((i) => i.orderNumber === first.orderNumber);
      assert.equal(forFirst.length, 1, 'the single-seller sub-order has one invoice');
      assert.equal(forFirst[0].sellerName, sellerVendor.name, 'it names its seller');
      const forSecond = out.invoices.filter((i) => i.orderNumber === second.orderNumber);
      assert.equal(forSecond.length, 2, 'the sub-order holding two sellers gets one PDF per seller');
      assert.ok(forSecond.every((i) => i.perSellerPdf === true
        && i.through === 'PrintOrderToPdfAsync(vendor)'), 'through the vendor parameter');
      assert.equal(out.vendorParameterKeptBy, 'the PRD-DOC-001 override of IPdfService');
    });
  });

  test('AC-ORD-009-01-02', async () => {
    const m = mark();
    await withSettingsAsync(COMPANY, async () => {
      const reference = `chk-cons-${m}`;
      const one = await orderAsync(`${m}x`, { checkoutReference: reference, vendorName: 'Seller one', total: 500 });
      const two = await orderAsync(`${m}y`, { checkoutReference: reference, vendorName: 'Seller two', total: 700 });
      const single = await orderAsync(`${m}z`, { checkoutReference: `solo-${m}` });
      const notNeeded = await consolidatedReceiptAsync({ checkoutReference: `solo-${m}` });
      assert.equal(notNeeded.applicable, false, 'one sub-order needs no consolidated receipt');
      assert.ok(single.id);
      const out = await consolidatedReceiptAsync({ checkoutReference: reference });
      assert.equal(out.ok, true);
      assert.equal(out.invoice.type, 'ConsolidatedReceipt', 'the ORD document type');
      assert.deepEqual(out.subOrders.map((s) => s.seller), ['Seller one', 'Seller two']);
      assert.deepEqual(out.subOrders.map((s) => s.orderNumber), [one.orderNumber, two.orderNumber]);
      assert.equal(out.totalPaid, 1200, 'and the total paid');
      assert.equal(out.rendered.rendered, true, 'rendered through IC-DOC-01');
      const document = await repository('DocumentRecord')
        .getByIdAsync(Number(out.invoice.documentRecordId));
      assert.equal(document.documentType, 'ConsolidatedReceipt',
        'as the ORD document type of that name');
    });
  });

  test('AC-ORD-009-02-01', async () => {
    const m = mark();
    await withSettingsAsync(COMPANY, async () => {
      const seller = await sellerAsync();
      const vendor = await repository('Vendor').getByIdAsync(Number(seller.vendorId));
      await repository('Vendor').updateAsync({ ...vendor, taxNumber: `VTAX-${m}` });
      const order = await orderAsync(m, {
        checkoutReference: `ref-${m}`,
        vendorId: seller.vendorId,
        vendorName: vendor.name,
        incoterm: 'FOB',
        incotermNamedPlace: 'Mombasa',
        taxRates: [{ rate: 16, amount: 160 }],
      });
      const out = await invoiceTokensAsync({ orderId: order.id });
      assert.equal(out.ok, true);
      const t = out.tokens;
      assert.equal(t['Company.LegalName'], 'Prototype Trading Ltd');
      assert.equal(t['Company.Address'], '1 Prototype Road');
      assert.equal(t['Company.TaxNumber'], 'TAX-0001');
      assert.equal(t['Seller.Name'], vendor.name);
      assert.equal(t['Seller.TaxNumber'], `VTAX-${m}`);
      assert.equal(t['Order.CheckoutReference'], `ref-${m}`);
      assert.ok(t['Order.SubOrders'].some((s) => s.orderNumber === order.orderNumber));
      assert.deepEqual(t['Order.FeeLines'].map((f) => f.name),
        ['payment fee', 'delivery fee', 'service fee']);
      assert.deepEqual(t['Order.FeeLines'].map((f) => f.amount), [20, 30, 10]);
      assert.deepEqual(t['Order.TaxRates'], [{ rate: 16, amount: 160 }]);
      assert.equal(t['Order.Incoterm'], 'FOB');
      assert.equal(out.through, 'the ORD token provider (IC-ORD-07 through IC-DOC-02)');
    });
  });

  test('AC-ORD-009-02-02', async () => {
    const m = mark();
    const order = await orderAsync(m);
    const missing = await withSettingsAsync({
      'ord.invoice.companylegalname': 'Prototype Trading Ltd',
      'ord.invoice.companyaddress': undefined,
      'ord.invoice.companytaxnumber': 'TAX-0001',
    }, async () => {
      const fields = await invoiceFieldsAsync({});
      assert.deepEqual(fields.missing, ['ord.invoice.companyaddress']);
      const refused = await issueInvoiceAsync({ orderId: order.id });
      assert.equal(refused.issued, false, 'no invoice is issued');
      assert.equal(refused.messageKey, 'Ord.InvoiceSettingsMissing');
      assert.match(refused.message, /company invoice details/i);
      assert.equal(refused.listedForAdministrators, true);
      const none = await repository('InvoiceDocument')
        .getAllAsync((d) => Number(d.orderId) === Number(order.id));
      assert.equal(none.length, 0);
      return refused;
    });
    assert.equal(missing.resumesWhenFilled, true);
    // filled in: issuing resumes
    const resumed = await withSettingsAsync(COMPANY, () => issueInvoiceAsync({ orderId: order.id }));
    assert.equal(resumed.ok, true, 'issuing resumes when the field is filled');
    assert.ok(resumed.invoice.number);
  });

  test('AC-ORD-009-02-03', async () => {
    const m = mark();
    await withSettingsAsync(COMPANY, async () => {
      const order = await orderAsync(m);
      // PAY-025 registers its own token provider with DOC (IC-DOC-02); ORD never reads fiscal data
      registerProvider('IC-DOC-02', {
        area: 'PAY',
        feature: 'PRD-PAY-025',
        name: 'the fiscal tokens of the test',
        fn: async () => ({ tokens: { '%Fiscal.Number%': `FN-${m}`, '%Fiscal.Qr%': 'qr-bytes' } }),
      });
      const out = await issueInvoiceAsync({ orderId: order.id });
      assert.equal(out.ok, true);
      assert.equal(out.rendered.tokens['%Fiscal.Number%'], `FN-${m}`,
        'the fiscal number is printed');
      assert.equal(out.rendered.tokens['%Fiscal.Qr%'], 'qr-bytes', 'and its code');
      assert.ok(out.rendered.tokenProviders.some((p) => p.feature === 'PRD-PAY-025'),
        'through the PAY-025 provider registered with DOC');
      const ordTokens = await invoiceTokensAsync({ orderId: order.id });
      assert.equal(ordTokens.ordReadsFiscalData, false);
      assert.equal(Object.keys(ordTokens.tokens).some((k) => k.includes('Fiscal.')), false,
        'ORD does not read or print fiscal data itself');
      dropProvider('IC-DOC-02', 'the fiscal tokens of the test');
    });
  });
});

/* ======================================= PRD-ORD-016 ================================== */

async function quoteAsync(m) {
  const buyer = await buyerAsync();
  const seller = await sellerAsync();
  const quote = await repository('Quote').insertAsync({
    customerId: buyer.id, total: 5000, status: 'Submitted', createdOnUtc: new Date().toISOString(),
  });
  await repository('QuoteItem').insertAsync({
    quoteId: quote.id, productName: `Tea chest ${m}`, quantity: 10, unitPrice: 500,
  });
  await repository('QuoteTerms').insertAsync({
    quoteId: quote.id,
    paymentTerms: '30 days net (negotiated)',
    deliveryCommitment: '14 days',
    warranty: '6 months',
  });
  await repository('QuoteVendor').insertAsync({ quoteId: quote.id, vendorId: seller.vendorId });
  return quote;
}

describe('PRD-ORD-016 contract drafting', () => {
  test('AC-ORD-016-01-01', async () => {
    const m = mark();
    await saveContractTemplateAsync({
      code: `supply-${m}`,
      transactionType: 'supply',
      defaultTerms: { paymentTerms: 'on order', warranty: 'none' },
      system: true,
    });
    const quote = await quoteAsync(m);
    const out = await draftContractAsync({
      type: 'supply', quoteId: quote.id, customer: await adminAsync(),
    });
    assert.equal(out.ok, true);
    assert.equal(out.versionNumber, 1, 'the draft is version 1');
    assert.equal(out.contract.status, CONTRACT_STATE.Draft);
    assert.equal(out.contract.value, 5000, 'the value is filled from the source');
    assert.match(out.contract.scope, /quote/);
    assert.equal(out.version.body.deliverables.length, 1, 'the deliverables too');
    assert.deepEqual(out.version.body.schedule, []);
    const parties = out.version.body.parties.map((p) => p.role);
    assert.ok(parties.includes('buyer') && parties.includes('seller'), 'both parties');
    assert.equal(out.version.body.terms.paymentTerms, '30 days net (negotiated)',
      'terms negotiated in the source override the template defaults');
    assert.equal(out.version.body.terms.warranty, '6 months');
    assert.equal(out.negotiatedTermsOverrodeTemplate, true);
  });

  test('AC-ORD-016-02-01', async () => {
    const m = mark();
    const quote = await quoteAsync(m);
    const admin = await adminAsync();
    const draft = await draftContractAsync({ type: 'supply', quoteId: quote.id, customer: admin });
    const sent = await sendForReviewAsync({ contractId: draft.contract.id, customer: admin });
    assert.equal(sent.inReviewQueue, true, 'it appears in the review queue');
    const queue = await reviewQueueAsync({});
    assert.ok(queue.some((c) => Number(c.id) === Number(draft.contract.id)));
    const returned = await reviewContractAsync({
      contractId: draft.contract.id, decision: 'return', comments: 'the penalty clause is missing', customer: admin,
    });
    assert.equal(returned.returnedWithComments, 'the penalty clause is missing');
    assert.equal(returned.status, CONTRACT_STATE.Draft);
    assert.equal(returned.mayBeIssued, false, 'only an Approved contract can be issued');
    const signingRefused = await sendForSigningAsync({
      contractId: draft.contract.id, customer: admin,
    });
    assert.equal(signingRefused.ok, false);
    assert.equal(signingRefused.rule, 'BR-ORD-071');
    const approved = await reviewContractAsync({
      contractId: draft.contract.id, decision: 'approve', customer: admin,
    });
    assert.equal(approved.status, CONTRACT_STATE.Approved);
    assert.equal(approved.mayBeIssued, true);
  });

  test('AC-ORD-016-03-01', async () => {
    const m = mark();
    await saveContractTemplateAsync({
      code: `bulk-${m}`, transactionType: 'bulk', language: 'en', system: true,
    });
    await saveContractTemplateAsync({
      code: `packaging-${m}`, transactionType: 'contract-packaging', language: 'en', system: true,
    });
    const out = await draftContractAsync({ type: 'bulk', customer: await adminAsync() });
    assert.equal(out.onlyTemplatesOfThisType, true);
    assert.ok(out.templatesOffered.includes(`bulk-${m}`));
    assert.equal(out.templatesOffered.includes(`packaging-${m}`), false,
      'only the templates of that transaction type are offered');
  });

  test('AC-ORD-016-04-01', async () => {
    const m = mark();
    await saveContractTemplateAsync({
      code: `forward-${m}`, transactionType: 'forward', businessModel: 'forward', system: true,
    });
    const { saveRequestTypeAsync, submitRequisitionAsync, decideRequisitionAsync } = await import('../../packages/server/src/plugins/product-ord/services/programmes.js');
    const admin = await adminAsync();
    await saveRequestTypeAsync({
      code: `forward-contract-${m}`,
      name: 'Forward contract',
      formSchema: [{ name: 'value', label: 'What value?', required: true }],
      approvalChain: ['Administrators'],
      system: true,
    });
    const submitted = await submitRequisitionAsync({
      typeCode: `forward-contract-${m}`, data: { value: 9000 }, customer: await buyerAsync(),
    });
    assert.equal(submitted.ok, true);
    const decided = await decideRequisitionAsync({
      requisitionId: submitted.requisition.id, decision: 'approve', customer: admin,
    });
    assert.equal(decided.ok, true);
    assert.ok(decided.contract, 'the approval creates the draft contract');
    assert.equal(decided.contract.status, CONTRACT_STATE.Draft);
    const versions = await contractVersionsAsync(decided.contract.id);
    assert.equal(versions[0].number, 1);
    const template = await repository('DocumentTemplate')
      .getOneAsync((t) => t.code === decided.contract.templateCode);
    assert.equal(template.transactionType, 'forward',
      'from the forward-contract template');
    const forwardSet = await repository('DocumentTemplate')
      .getAllAsync((t) => t.transactionType === 'forward');
    assert.ok(forwardSet.some((t) => t.code === `forward-${m}`),
      'and the forward set holds the templates of that type');
  });

  test('AC-ORD-016-05-01', async () => {
    const m = mark();
    for (const model of ['retail', 'bulk', 'contract-packaging', 'forward']) {
      // eslint-disable-next-line no-await-in-loop
      await saveContractTemplateAsync({
        code: `${model}-set-${m}`, transactionType: model, businessModel: model, system: true,
      });
    }
    const admin = await adminAsync();
    const used = [];
    for (const model of ['retail', 'bulk', 'contract-packaging', 'forward']) {
      // eslint-disable-next-line no-await-in-loop
      const out = await draftContractAsync({ type: model, businessModel: model, customer: admin });
      used.push({ model, template: out.contract.templateCode, businessModel: out.businessModel });
    }
    assert.deepEqual(used.map((u) => u.businessModel),
      ['retail', 'bulk', 'contract-packaging', 'forward']);
    for (const row of used) {
      // eslint-disable-next-line no-await-in-loop
      const template = await repository('DocumentTemplate')
        .getOneAsync((t) => t.code === row.template);
      assert.equal(template.businessModel ?? template.transactionType, row.model,
        'each business model uses its own template set');
      // eslint-disable-next-line no-await-in-loop
      const offered = await repository('DocumentTemplate')
        .getAllAsync((t) => t.documentType === 'Contract'
          && (t.businessModel ?? t.transactionType) === row.model);
      assert.ok(offered.some((t) => t.code === `${row.model}-set-${m}`),
        'and the set holds the templates of that model');
    }
  });
});

/* ======================================= PRD-ORD-017 ================================== */

async function approvedContractAsync(m, parties = null) {
  const admin = await adminAsync();
  const draft = await draftContractAsync({
    type: 'supply',
    value: 4000,
    scope: `the supply of ${m}`,
    parties: parties ?? [
      { role: 'buyer', name: 'buyer@example.com' },
      { role: 'seller', name: 'seller@example.com' },
    ],
    customer: admin,
  });
  await reviewContractAsync({ contractId: draft.contract.id, decision: 'approve', customer: admin });
  return draft.contract;
}

describe('PRD-ORD-017 contract e-signature', () => {
  test('AC-ORD-017-01-01', async () => {
    const m = mark();
    const contract = await approvedContractAsync(m);
    const admin = await adminAsync();
    const sequential = await sendForSigningAsync({
      contractId: contract.id, order: 'sequential', customer: admin,
    });
    assert.equal(sequential.ok, true);
    assert.equal(sequential.status, CONTRACT_STATE.AwaitingSignatures);
    assert.equal(sequential.signingOrder, 'sequential');
    assert.equal(sequential.requests.length, 2, 'each signer gets a request');
    assert.deepEqual(sequential.requests.map((r) => r.sequence), [1, 2], 'in the configured order');
    assert.equal(sequential.adapterInstalled, true, 'through the configured adapter');
    assert.ok(sequential.requests.every((r) => r.envelopeReference), 'the provider returns an envelope');
    assert.equal(sequential.providerNamed, false, 'the provider is not named in the PRD');
    const parallel = await approvedContractAsync(`${m}p`);
    const both = await sendForSigningAsync({
      contractId: parallel.id, order: 'parallel', customer: admin,
    });
    assert.deepEqual(both.requests.map((r) => r.sequence), [null, null], 'parallel sends at once');
  });

  test('AC-ORD-017-02-01', async () => {
    const m = mark();
    const contract = await approvedContractAsync(m);
    const admin = await adminAsync();
    await sendForSigningAsync({ contractId: contract.id, customer: admin });
    await saveSigningCredentialAsync({
      key: 'ord.signing.callbacktoken', value: `tok-${m}`, system: true,
    });
    const unverified = await handleSignatureCallbackAsync({
      contractId: contract.id, token: 'wrong', payload: { party: 'buyer', signer: 'buyer@example.com' },
    });
    assert.equal(unverified.verified, false, 'an unverified callback stores nothing');
    assert.equal(unverified.nothingStored, true);
    assert.equal((await signaturesAsync(contract.id)).length, 0);
    // the signed file is checked by the signing service of PRD-DOC-003 (IC-DOC-04), which
    // answers only once its credential has been stored
    await saveServiceCredentialAsync({
      key: 'doc.signing.apikey', value: `signing-${m}`, system: true,
    });
    const verified = await handleSignatureCallbackAsync({
      contractId: contract.id,
      token: `tok-${m}`,
      payload: {
        party: 'buyer',
        signer: 'buyer@example.com',
        signedOnUtc: '2026-01-02T10:00:00.000Z',
        ipAddress: '10.1.2.3',
        certificateResult: 'valid, issued by the provider',
        signedPdf: { fileName: `signed-${m}.pdf` },
      },
    });
    assert.equal(verified.verified, true);
    const [signature] = await signaturesAsync(contract.id);
    assert.equal(signature.signer, 'buyer@example.com');
    assert.equal(signature.signedOnUtc, '2026-01-02T10:00:00.000Z');
    assert.equal(signature.ipAddress, '10.1.2.3');
    assert.equal(signature.certificateResult, 'valid, issued by the provider',
      'the certificate result is stored as the provider returned it');
    assert.equal(verified.verification.valid, true, 'the signed PDF is checked through IC-DOC-04');
    assert.equal(verified.verification.result, 'valid');
    const versions = await contractVersionsAsync(contract.id);
    const stored = versions.find((v) => v.signedFile);
    assert.ok(stored, 'and stored as a new version of the contract document');
    assert.equal(stored.storedThrough, 'IC-DOC-03');
    const audit = await auditTrailAsync({ event: 'AUD-ORD-006' });
    assert.ok(audit.some((a) => Number(a.entityId) === Number(contract.id)
      && a.entity === 'Contract'), 'the event is audited (AUD-ORD-006)');
  });

  test('AC-ORD-017-03-01', async () => {
    const m = mark();
    const contract = await approvedContractAsync(m, [
      { role: 'buyer', name: 'buyer@example.com', signerQuorum: 3, signerCount: 5 },
      { role: 'seller', name: 'seller@example.com', signerQuorum: 1 },
    ]);
    const admin = await adminAsync();
    await sendForSigningAsync({ contractId: contract.id, customer: admin });
    for (const signer of ['one', 'two']) {
      // eslint-disable-next-line no-await-in-loop
      const partial = await recordSignatureAsync({
        contractId: contract.id, party: 'buyer', signer: `${signer}@buyer.example.com`,
      });
      assert.equal(partial.status, CONTRACT_STATE.AwaitingSignatures, 'not yet signed');
    }
    const third = await recordSignatureAsync({
      contractId: contract.id, party: 'buyer', signer: 'three@buyer.example.com',
    });
    assert.equal(third.quorums.find((q) => q.party === 'buyer').met, true, '3 of 5 is met');
    assert.equal(third.status, CONTRACT_STATE.AwaitingSignatures,
      'the other party has not signed yet');
    const last = await recordSignatureAsync({
      contractId: contract.id, party: 'seller', signer: 'seller@example.com',
    });
    assert.equal(last.everyQuorumMet, true);
    assert.equal(last.status, CONTRACT_STATE.Signed, 'Signed only when every quorum is met');
    const declined = await approvedContractAsync(`${m}d`);
    await sendForSigningAsync({ contractId: declined.id, customer: admin });
    const out = await recordSignatureAsync({
      contractId: declined.id, party: 'seller', signer: 'seller@example.com', declined: true,
    });
    assert.equal(out.status, CONTRACT_STATE.Declined, 'a decline sets it Declined');
  });
});

/* ======================================= PRD-ORD-018 ================================== */

async function signedContractAsync(m, extra = {}) {
  const contract = await approvedContractAsync(m);
  const admin = await adminAsync();
  await sendForSigningAsync({ contractId: contract.id, customer: admin });
  await recordSignatureAsync({ contractId: contract.id, party: 'buyer', signer: 'buyer@example.com' });
  await recordSignatureAsync({ contractId: contract.id, party: 'seller', signer: 'seller@example.com' });
  if (Object.keys(extra).length > 0) {
    const row = await repository('Contract').getByIdAsync(Number(contract.id));
    await repository('Contract').updateAsync({ ...row, ...extra });
  }
  return repository('Contract').getByIdAsync(Number(contract.id));
}

describe('PRD-ORD-018 contract amendments', () => {
  test('AC-ORD-018-01-01', async () => {
    const m = mark();
    const contract = await signedContractAsync(m);
    assert.equal(contract.status, CONTRACT_STATE.Signed);
    const proposed = await proposeAmendmentAsync({
      contractId: contract.id, party: 'buyer', changes: { value: 4100 }, customer: await buyerAsync(),
    });
    assert.equal(proposed.ok, true);
    assert.deepEqual(proposed.counterPartyMay, ['accept', 'reject']);
    const rejected = await decideAmendmentAsync({
      amendmentId: proposed.amendment.id, decision: 'reject', reason: 'too late', customer: await sellerAsync(),
    });
    assert.equal(rejected.status, 'Rejected');
    const again = await proposeAmendmentAsync({
      contractId: contract.id, party: 'buyer', changes: { value: 4050 }, customer: await buyerAsync(),
    });
    const accepted = await decideAmendmentAsync({
      amendmentId: again.amendment.id, decision: 'accept', customer: await sellerAsync(),
    });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.goesToSigning, 'PRD-ORD-017');
    assert.equal(accepted.status, CONTRACT_STATE.AwaitingSignatures,
      'an accepted amendment goes to signing');
  });

  test('AC-ORD-018-02-01', async () => {
    const m = mark();
    const contract = await signedContractAsync(m);
    const before = (await contractVersionsAsync(contract.id)).length;
    const proposed = await proposeAmendmentAsync({
      contractId: contract.id, changes: { value: 4200 }, customer: await buyerAsync(),
    });
    const accepted = await decideAmendmentAsync({
      amendmentId: proposed.amendment.id, decision: 'accept', customer: await sellerAsync(),
    });
    const versions = await contractVersionsAsync(contract.id);
    assert.equal(versions.length, before + 1, 'a new contract version is created');
    assert.equal(accepted.version, before + 1);
    assert.equal(accepted.oldVersionKept, true);
    assert.ok(versions.find((v) => v.number === 1), 'every earlier version stays readable');
    assert.equal(versions.find((v) => v.number === accepted.version).body.value, 4200);
  });

  test('AC-ORD-018-03-01', async () => {
    const m = mark();
    const contract = await signedContractAsync(m);
    await withSettingsAsync({
      'ord.amendment.valuelimitpercent': 5,
      'ord.amendment.durationlimitdays': 30,
    }, async () => {
      const small = await proposeAmendmentAsync({
        contractId: contract.id, changes: { value: 4050 }, customer: await buyerAsync(),
      });
      assert.equal(small.significant, false, 'inside the limits it needs no approval');
      assert.equal(small.amendment.status, 'Proposed');
      const big = await proposeAmendmentAsync({
        contractId: contract.id, changes: { value: 6000 }, customer: await buyerAsync(),
      });
      assert.equal(big.significant, true);
      assert.equal(big.amendment.status, 'AwaitingApproval');
      assert.equal(big.approval.queued, true, 'it goes through the ADM-002 / ADM-006 chain');
      assert.equal(big.approval.engine, 'PRD-ADM-002 and PRD-ADM-006');
      assert.equal(big.approval.beforeCounterPartySigning, true);
      const long = await proposeAmendmentAsync({
        contractId: contract.id, changes: { durationDays: 60 }, customer: await buyerAsync(),
      });
      assert.equal(long.significant, true, 'a duration beyond the limit too');
      assert.equal(long.limits.valueLimitPercent, 5);
      assert.equal(long.limits.stated, true);
    });
  });

  test('AC-ORD-018-04-01', async () => {
    const m = mark();
    const contract = await signedContractAsync(m);
    const proposed = await proposeAmendmentAsync({
      contractId: contract.id,
      changes: { value: 4500, scope: 'the supply and the packing', penalty: '2 per cent' },
      customer: await buyerAsync(),
    });
    const accepted = await decideAmendmentAsync({
      amendmentId: proposed.amendment.id, decision: 'accept', customer: await sellerAsync(),
    });
    const out = await compareVersionsAsync({
      contractId: contract.id, from: 1, to: accepted.version,
    });
    assert.equal(out.ok, true);
    assert.ok(out.changed.some((c) => c.field === 'value' && c.from === 4000 && c.to === 4500),
      'changed text is shown');
    assert.ok(out.changed.some((c) => c.field === 'scope'));
    assert.ok(out.added.some((a) => a.field === 'penalty'), 'added text is shown');
    assert.ok(out.sideBySide.some((row) => row.field === 'value'
      && row.left === 4000 && row.right === 4500), 'side by side');
  });
});

/* ======================================= PRD-ORD-019 ================================== */

describe('PRD-ORD-019 the contract repository', () => {
  test('AC-ORD-019-01-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    const quote = await quoteAsync(m);
    const drafted = await draftContractAsync({
      type: 'supply', quoteId: quote.id, customer: admin,
    });
    const denied = await searchContractsAsync({ party: 'buyer', customer: await buyerAsync() });
    assert.equal(denied.denied, true, 'the view permission gates the repository');
    assert.equal(denied.permission, 'Orders.Core.Contracts.View');
    const byParty = await searchContractsAsync({ party: 'buyer@example.com', customer: admin });
    assert.ok(byParty.contracts.some((c) => Number(c.id) === Number(drafted.contract.id)));
    const byValue = await searchContractsAsync({
      valueFrom: 4999, valueTo: 5001, type: 'supply', customer: admin,
    });
    assert.ok(byValue.contracts.some((c) => Number(c.id) === Number(drafted.contract.id)));
    const byTerms = await searchContractsAsync({ termsText: '30 days net', customer: admin });
    assert.ok(byTerms.contracts.some((c) => Number(c.id) === Number(drafted.contract.id)),
      'terms text is searched');
    const byStatus = await searchContractsAsync({ status: CONTRACT_STATE.Draft, customer: admin });
    assert.ok(byStatus.contracts.every((c) => c.status === CONTRACT_STATE.Draft));
    const byDate = await searchContractsAsync({
      dateFrom: '2000-01-01', dateTo: '2100-01-01', customer: admin,
    });
    assert.ok(byDate.count >= 1);
    const none = await searchContractsAsync({ party: 'nobody@example.com', customer: admin });
    assert.equal(none.count, 0);
  });

  test('AC-ORD-019-02-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    const contract = await approvedContractAsync(m);
    await sendForSigningAsync({ contractId: contract.id, customer: admin });
    await recordSignatureAsync({
      contractId: contract.id, party: 'buyer', signer: 'buyer@example.com',
    });
    const last = await recordSignatureAsync({
      contractId: contract.id,
      party: 'seller',
      signer: 'seller@example.com',
      signedPdf: { fileName: `signed-${m}.pdf` },
    });
    assert.equal(last.status, CONTRACT_STATE.Signed);
    const proposed = await proposeAmendmentAsync({
      contractId: contract.id, changes: { value: 4400 }, customer: await buyerAsync(),
    });
    await decideAmendmentAsync({
      amendmentId: proposed.amendment.id, decision: 'accept', customer: await sellerAsync(),
    });
    const denied = await exportContractAsync({
      contractId: contract.id, customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    const out = await exportContractAsync({ contractId: contract.id, customer: admin });
    assert.equal(out.ok, true);
    assert.match(out.archive.fileName, /\.zip$/);
    const names = out.archive.entries.map((e) => e.name);
    assert.deepEqual(names, [
      'signed-contract.pdf', 'signature-audit-trail.json', 'supporting-documents',
      'amendment-history.json',
    ]);
    assert.equal(out.archive.entries[0].present, true, 'the signed PDF is in the archive');
    assert.ok(out.signatures >= 1, 'the signature audit trail');
    assert.equal(out.amendments, 1, 'and the amendment history');
  });
});

/* ======================================= PRD-ORD-020 ================================== */

describe('PRD-ORD-020 award and acceptance letters', () => {
  test('AC-ORD-020-01-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    await saveContractTemplateAsync({
      code: `award-${m}`, documentType: 'Letter', transactionType: 'award', system: true,
    });
    const quote = await quoteAsync(m);
    const out = await withSettingsAsync({ 'ord.letter.acceptancedeadlinedays': 14 }, () => issueLetterAsync({
      type: 'award', quoteId: quote.id, recipientEmail: 'buyer@example.com', customer: admin,
    }));
    assert.equal(out.ok, true);
    assert.equal(out.letter.status, LETTER_STATE.Sent);
    assert.equal(out.letter.type, 'award');
    assert.ok(out.letter.deadlineUtc, 'ORD keeps the letter record, its deadline and status');
    assert.equal(out.rendered.rendered, true, 'rendered by DOC-001 through IC-DOC-01');
    assert.match(out.renderedBy, /branding and the statutory clauses/);
    assert.equal(out.sent.sent, true, 'sent through the configured channels (TRK-005)');
    assert.equal(out.sent.through, 'PRD-TRK-005');
    assert.equal(out.deliveryTracked, true);
    assert.equal(out.stateMachine, 'SM-ORD-10');
  });

  test('AC-ORD-020-02-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    const open = await withSettingsAsync({ 'ord.letter.acceptancedeadlinedays': 14 }, () => issueLetterAsync({
      type: 'award', recipientEmail: 'buyer@example.com', customer: admin,
    }));
    assert.equal(open.deadlineStated, true);
    assert.equal(open.setting, 'ord.letter.acceptancedeadlinedays');
    const accepted = await acceptLetterAsync({
      letterId: open.letter.id, customer: await buyerAsync(),
    });
    assert.equal(accepted.status, LETTER_STATE.Accepted);
    assert.ok(accepted.acceptedOnUtc, 'marked Accepted with time');
    // a letter whose deadline passes lapses and staff are told
    const other = await withSettingsAsync({ 'ord.letter.acceptancedeadlinedays': 1 }, () => issueLetterAsync({
      type: 'acceptance', recipientEmail: 'buyer@example.com', customer: admin,
    }));
    const row = await repository('AwardLetter').getByIdAsync(Number(other.letter.id));
    await repository('AwardLetter').updateAsync({
      ...row, deadlineUtc: new Date(Date.now() - DAY).toISOString(),
    });
    const ran = await runLetterTaskAsync({});
    assert.ok(ran.lapsed >= 1);
    const lapsed = await repository('AwardLetter').getByIdAsync(Number(other.letter.id));
    assert.equal(lapsed.status, LETTER_STATE.Lapsed, 'at the deadline it becomes Lapsed');
    assert.ok(ran.letters.some((l) => Number(l.letterId) === Number(other.letter.id)
      && l.staffNotified === true), 'and staff are notified');
    const late = await acceptLetterAsync({ letterId: other.letter.id });
    assert.equal(late.ok, false, 'a lapsed letter cannot be accepted');
  });

  test('AC-ORD-020-03-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    await saveContractTemplateAsync({
      code: `award-ke-sw-${m}`,
      documentType: 'Letter',
      transactionType: 'award',
      vertical: 'b2b-trade',
      language: 'sw',
      system: true,
    });
    await saveContractTemplateAsync({
      code: `acceptance-en-${m}`,
      documentType: 'Letter',
      transactionType: 'acceptance',
      language: 'en',
      system: true,
    });
    const out = await issueLetterAsync({
      type: 'award', vertical: 'b2b-trade', language: 'sw', recipientEmail: 'buyer@example.com', customer: admin,
    });
    assert.equal(out.templateUsed, `award-ke-sw-${m}`, 'the matching template is used');
    assert.deepEqual(out.templateMatchedBy, ['type', 'vertical', 'language']);
    const second = await issueLetterAsync({
      type: 'acceptance', language: 'en', recipientEmail: 'buyer@example.com', customer: admin,
    });
    assert.equal(second.templateUsed, `acceptance-en-${m}`);
  });
});

/* ======================================= PRD-ORD-021 ================================== */

describe('PRD-ORD-021 performance securities', () => {
  test('AC-ORD-021-01-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    const contract = await signedContractAsync(m);
    const incomplete = await recordSecurityAsync({
      contractId: contract.id, bank: 'Bank of the prototype', number: `G-${m}`, customer: admin,
    });
    assert.equal(incomplete.ok, false, 'every field is required');
    const out = await recordSecurityAsync({
      contractId: contract.id,
      bank: 'Bank of the prototype',
      number: `G-${m}`,
      amount: 1000,
      currency: 'KES',
      expiryDate: new Date(Date.now() + 90 * DAY).toISOString(),
      customer: admin,
    });
    assert.equal(out.ok, true);
    assert.equal(out.security.status, SECURITY_STATE.Active);
    assert.equal(Number(out.security.contractId), Number(contract.id), 'linked to the contract');
    assert.equal(out.stateMachine, 'SM-ORD-09');
    const denied = await recordSecurityAsync({
      contractId: contract.id,
      bank: 'b',
      number: 'n',
      amount: 1,
      currency: 'KES',
      expiryDate: '2030-01-01',
      customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
  });

  test('AC-ORD-021-01-02', async () => {
    const m = mark();
    const admin = await adminAsync();
    const contract = await signedContractAsync(m);
    const soon = await recordSecurityAsync({
      contractId: contract.id,
      bank: 'Bank of the prototype',
      number: `G-soon-${m}`,
      amount: 1000,
      currency: 'KES',
      expiryDate: new Date(Date.now() + 10 * DAY).toISOString(),
      customer: admin,
    });
    const ran = await withSettingsAsync({ 'ord.security.alertleaddays': 30 }, () => runSecurityTaskAsync({}));
    assert.equal(ran.leadDaysStated, true);
    assert.equal(ran.setting, 'ord.security.alertleaddays');
    const alert = ran.securities.find((s) => Number(s.securityId) === Number(soon.security.id));
    assert.ok(alert, 'the guarantee inside the lead time is alerted');
    assert.equal(alert.financeNotified, true, 'finance staff are alerted');
    assert.equal(alert.renewalRequestMayBeSent, true);
    const quiet = await withSettingsAsync({ 'ord.security.alertleaddays': 1 }, () => runSecurityTaskAsync({}));
    assert.equal(quiet.securities.some((s) => Number(s.securityId) === Number(soon.security.id)),
      false, 'outside the lead time nothing is raised');
  });

  test('AC-ORD-021-02-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    const contract = await signedContractAsync(m);
    const security = await recordSecurityAsync({
      contractId: contract.id,
      bank: 'Bank of the prototype',
      number: `G-rel-${m}`,
      amount: 1000,
      currency: 'KES',
      expiryDate: new Date(Date.now() + 90 * DAY).toISOString(),
      customer: admin,
    });
    const tooEarly = await releaseSecurityAsync({
      securityId: security.security.id, customer: admin,
    });
    assert.equal(tooEarly.ok, false, 'not before the contract is completed');
    await completeContractAsync({ contractId: contract.id, customer: admin });
    const out = await releaseSecurityAsync({ securityId: security.security.id, customer: admin });
    assert.equal(out.ok, true);
    assert.equal(out.status, SECURITY_STATE.Released);
  });

  test('AC-ORD-021-02-02', async () => {
    const m = mark();
    const admin = await adminAsync();
    const contract = await signedContractAsync(m);
    const security = await recordSecurityAsync({
      contractId: contract.id,
      bank: 'Bank of the prototype',
      number: `G-inv-${m}`,
      amount: 1000,
      currency: 'KES',
      expiryDate: new Date(Date.now() + 90 * DAY).toISOString(),
      customer: admin,
    });
    const noDocuments = await invokeSecurityAsync({
      securityId: security.security.id, approvedBy: 'finance@example.com', customer: admin,
    });
    assert.equal(noDocuments.ok, false, 'an invocation carries its documents');
    const noApproval = await invokeSecurityAsync({
      securityId: security.security.id, documents: ['default-notice.pdf'], customer: admin,
    });
    assert.equal(noApproval.ok, false);
    assert.equal(noApproval.approvalNeeded, true, 'it needs approval');
    assert.equal(noApproval.queued, true);
    const out = await invokeSecurityAsync({
      securityId: security.security.id,
      documents: ['default-notice.pdf'],
      approvedBy: 'finance@example.com',
      customer: admin,
    });
    assert.equal(out.ok, true);
    assert.equal(out.status, SECURITY_STATE.Invoked);
    assert.ok(out.bankLetter, 'a bank notification letter is generated');
    assert.equal(out.bankLetter.type, 'bank-notification');
  });
});

/* ======================================= PRD-ORD-022 ================================== */

describe('PRD-ORD-022 contract execution', () => {
  test('AC-ORD-022-01-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    const contract = await signedContractAsync(m, { paymentMethodSystemName: 'Payments.BankTransfer' });
    const product = await repository('Product').insertAsync({
      name: `Contract item ${m}`, sku: `CTR-${m}`, published: true, price: 100,
    });
    await saveScheduleLineAsync({
      contractId: contract.id,
      date: new Date(Date.now() - DAY).toISOString(),
      productId: product.id,
      quantity: 10,
      amount: 1000,
      customer: admin,
    });
    const future = await saveScheduleLineAsync({
      contractId: contract.id,
      date: new Date(Date.now() + 30 * DAY).toISOString(),
      productId: product.id,
      quantity: 10,
      amount: 1000,
      customer: admin,
    });
    const ran = await runCallOffTaskAsync({});
    const made = ran.orders.filter((o) => Number(o.contractId) === Number(contract.id));
    assert.equal(made.length, 1, 'only the schedule date that has arrived creates an order');
    const order = await repository('Order')
      .getOneAsync((o) => o.orderNumber === made[0].orderNumber);
    assert.equal(Number(order.contractId), Number(contract.id), 'linked to the contract');
    assert.ok(order.contractLineId, 'and to its contract line');
    assert.equal(order.paymentMethodSystemName, 'Payments.BankTransfer',
      'with the contract payment method');
    assert.match(ran.placementPath, /CALLOFF-PLACE/);
    assert.equal(ran.label, 'Prototype default - decision CALLOFF-PLACE pending');
    assert.equal(ran.fulfilledBy, 'PRD-LOG');
    const untouched = await repository('CallOffLine').getByIdAsync(Number(future.line.id));
    assert.equal(untouched.orderId ?? null, null);
  });

  test('AC-ORD-022-01-02', async () => {
    const m = mark();
    const admin = await adminAsync();
    const models = ['bulk', 'forward'];
    const made = [];
    for (const model of models) {
      // eslint-disable-next-line no-await-in-loop
      const draft = await draftContractAsync({
        type: model,
        businessModel: model,
        value: 2000,
        parties: [{ role: 'buyer', name: 'buyer@example.com', customerId: (await buyerAsync()).id }],
        customer: admin,
      });
      // eslint-disable-next-line no-await-in-loop
      await reviewContractAsync({ contractId: draft.contract.id, decision: 'approve', customer: admin });
      // eslint-disable-next-line no-await-in-loop
      await sendForSigningAsync({ contractId: draft.contract.id, customer: admin });
      // eslint-disable-next-line no-await-in-loop
      await recordSignatureAsync({ contractId: draft.contract.id, party: 'buyer', signer: `signer-${m}` });
      // eslint-disable-next-line no-await-in-loop
      await saveScheduleLineAsync({
        contractId: draft.contract.id,
        date: new Date(Date.now() - DAY).toISOString(),
        quantity: 1,
        amount: 100,
        customer: admin,
      });
      made.push(draft.contract.id);
    }
    await runCallOffTaskAsync({});
    const listed = await contractOrdersAsync({});
    for (const [index, contractId] of made.entries()) {
      const row = listed.orders.find((o) => Number(o.contractId) === Number(contractId));
      assert.ok(row, 'each contract order is listed');
      assert.equal(row.businessModel, models[index], 'showing its contract and business model');
      assert.equal(row.contractType, models[index]);
    }
  });

  test('AC-ORD-022-02-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    const contract = await signedContractAsync(m, { frameworkQuantity: 100 });
    const first = await drawdownAsync({
      contractId: contract.id, quantity: 60, customer: await buyerAsync(),
    });
    assert.equal(first.ok, true);
    assert.ok(first.order, 'an order is created within the remaining quantity');
    assert.equal(first.remainingAfter, 40);
    const over = await drawdownAsync({
      contractId: contract.id, quantity: 50, customer: await buyerAsync(),
    });
    assert.equal(over.ok, false);
    assert.equal(over.messageKey, 'Ord.ContractQuantityExceeded');
    assert.match(over.message, /more than the quantity left/i);
    assert.equal(over.remaining, 40);
    assert.equal(over.nothingChanged, true);
    assert.equal(over.rule, 'BR-ORD-073');
    assert.ok(admin.id);
  });

  test('AC-ORD-022-03-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    const contract = await signedContractAsync(m);
    const first = await saveMilestoneAsync({
      contractId: contract.id, sequence: 1, name: 'design', amount: 500, customer: admin,
    });
    const second = await saveMilestoneAsync({
      contractId: contract.id, sequence: 2, name: 'build', amount: 1500, customer: admin,
    });
    const denied = await completeMilestoneAsync({
      milestoneId: first.milestone.id, customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true, 'only authorised staff mark it complete');
    const out = await completeMilestoneAsync({ milestoneId: first.milestone.id, customer: admin });
    assert.equal(out.ok, true);
    assert.equal(out.milestone.status, 'Complete');
    assert.ok(out.nextPhase.orderNumber, 'the next phase becomes a tracked order');
    assert.equal(out.nextPhase.tracked, true);
    const next = await repository('Milestone').getByIdAsync(Number(second.milestone.id));
    assert.equal(next.status, 'Tracked');
    const order = await repository('Order')
      .getOneAsync((o) => o.orderNumber === out.nextPhase.orderNumber);
    assert.equal(Number(order.contractId), Number(contract.id));
  });

  test('AC-ORD-022-04-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    await saveContractTemplateAsync({
      code: `forward-sched-${m}`, transactionType: 'forward', businessModel: 'forward', system: true,
    });
    const { saveRequestTypeAsync, submitRequisitionAsync, decideRequisitionAsync } = await import('../../packages/server/src/plugins/product-ord/services/programmes.js');
    await saveRequestTypeAsync({
      code: `forward-call-${m}`,
      name: 'Forward contract',
      formSchema: [{ name: 'value', label: 'What value?', required: true }],
      approvalChain: ['Administrators'],
      system: true,
    });
    const submitted = await submitRequisitionAsync({
      typeCode: `forward-call-${m}`, data: { value: 7000 }, customer: await buyerAsync(),
    });
    const decided = await decideRequisitionAsync({
      requisitionId: submitted.requisition.id, decision: 'approve', customer: admin,
    });
    const contractId = decided.contract.id;
    await reviewContractAsync({ contractId, decision: 'approve', customer: admin });
    await sendForSigningAsync({ contractId, customer: admin });
    const parties = await repository('ContractParty')
      .getAllAsync((p) => Number(p.contractId) === Number(contractId));
    for (const party of parties) {
      // eslint-disable-next-line no-await-in-loop
      await recordSignatureAsync({ contractId, party: party.role, signer: `signer-${m}` });
    }
    const signed = await repository('Contract').getByIdAsync(Number(contractId));
    assert.equal(signed.status, CONTRACT_STATE.Signed, 'the forward contract is Signed');
    await saveScheduleLineAsync({
      contractId, date: new Date(Date.now() - DAY).toISOString(), quantity: 5, amount: 700, customer: admin,
    });
    const ran = await runCallOffTaskAsync({});
    const made = ran.orders.find((o) => Number(o.contractId) === Number(contractId));
    assert.ok(made, 'its orders are created as in criterion 01');
    assert.equal(made.businessModel, 'forward');
    assert.equal(ran.label, 'Prototype default - decision CALLOFF-PLACE pending');
  });
});

/* ======================================= PRD-ORD-025 ================================== */

describe('PRD-ORD-025 the proforma invoice', () => {
  test('AC-ORD-025-01-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const product = await repository('Product').insertAsync({
      name: `Proforma item ${m}`, sku: `PRO-${m}`, published: true, price: 250,
    });
    await repository('ShoppingCartItem').insertAsync({
      customerId: buyer.id, productId: product.id, quantity: 4, unitPrice: 250,
    });
    const ordersBefore = (await repository('Order').getAllAsync(() => true)).length;
    const out = await withSettingsAsync({
      'ord.proforma.validitydays': 30,
      'ord.proforma.paymentinstructions': 'Pay to the prototype account',
    }, () => issueProformaAsync({
      cartCustomerId: buyer.id, incoterm: 'CIF', namedPlace: 'Mombasa', customer: buyer,
    }));
    assert.equal(out.ok, true);
    assert.ok(out.proforma.number, 'ORD records the proforma with its number (mask setting)');
    assert.ok(out.proforma.issuedOnUtc, 'its date');
    assert.ok(out.proforma.validUntilUtc, 'and its validity date');
    assert.equal(out.validityStated, true);
    assert.equal(out.proforma.items.length, 1);
    assert.equal(out.proforma.incoterm, 'CIF');
    assert.equal(out.rendered.rendered, true, 'DOC-001 renders it');
    const template = await activeTemplateAsync({ documentType: 'Proforma', storeId: 1 });
    assert.ok(template, 'from the proforma template');
    assert.equal(out.rendered.tokens['Order.Incoterm'], 'CIF', 'with the ORD tokens');
    assert.equal(out.rendered.tokens['Proforma.PaymentInstructions'], 'Pay to the prototype account');
    assert.equal(out.orderCreated, false, 'no order is created');
    assert.equal(out.stockReserved, false, 'and no stock is reserved');
    assert.equal((await repository('Order').getAllAsync(() => true)).length, ordersBefore);
  });

  test('AC-ORD-025-01-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const quote = await quoteAsync(m);
    const out = await withSettingsAsync({ 'ord.proforma.validitydays': 30 }, () => issueProformaAsync({ quoteId: quote.id, customer: buyer }));
    const usable = await useProformaAsync({ proformaId: out.proforma.id });
    assert.equal(usable.ok, true, 'inside its validity the prices still apply');
    const row = await repository('InvoiceDocument').getByIdAsync(Number(out.proforma.id));
    await repository('InvoiceDocument').updateAsync({
      ...row, validUntilUtc: new Date(Date.now() - DAY).toISOString(),
    });
    const expired = await useProformaAsync({ proformaId: out.proforma.id });
    assert.equal(expired.ok, false);
    assert.equal(expired.messageKey, 'Ord.ProformaExpired');
    assert.match(expired.message, /expired/i);
    assert.equal(expired.pricesRecalculated, true, 'the prices are recalculated');
    assert.equal(expired.newProformaNeeded, true, 'and a new proforma is needed');
  });

  test('AC-ORD-025-02-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const quote = await quoteAsync(m);
    const proforma = await issueProformaAsync({ quoteId: quote.id, customer: buyer });
    const order = await orderAsync(m);
    const none = await linkProformaToLetterOfCreditAsync({
      proformaId: proforma.proforma.id, orderId: order.id,
    });
    assert.equal(none.ok, false, 'there must be an LC record (PAY-006)');
    await repository('LetterOfCredit').insertAsync({
      orderId: order.id, bank: 'Bank of the prototype', reference: `LC-${m}`, status: 'Open',
    });
    const out = await linkProformaToLetterOfCreditAsync({
      proformaId: proforma.proforma.id, orderId: order.id,
    });
    assert.equal(out.ok, true);
    assert.equal(out.letterOfCredit.proformaNumber, proforma.proforma.number,
      'the LC record stores the proforma number');
    assert.equal(out.order.proformaNumber, proforma.proforma.number, 'and the order shows it');
    assert.equal(out.owner, 'PRD-PAY-006');
  });

  test('AC-ORD-025-01-03', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const quote = await quoteAsync(m);
    const off = await withSettingsAsync({ 'rfqsettings.allowcustomergeneratequotepdf': false }, () => quotePdfAsync({ quoteId: quote.id, customer: buyer }));
    assert.equal(off.offered, false, 'the native quote PDF follows its own setting');
    const on = await withSettingsAsync({ 'rfqsettings.allowcustomergeneratequotepdf': true }, () => quotePdfAsync({ quoteId: quote.id, customer: buyer }));
    assert.equal(on.ok, true);
    assert.equal(on.nativeQuotePdf.quoteNumber, quote.id, 'quote number = quote id');
    assert.equal(on.nativeQuotePdf.customerId, buyer.id);
    assert.equal(on.isTheProforma, false, 'it is not the ORD proforma');
    assert.match(on.whyNot, /no proforma number/);
    assert.deepEqual(on.proformaStillProducedFor, ['a cart', 'an accepted quote']);
    assert.ok(m);
  });
});
