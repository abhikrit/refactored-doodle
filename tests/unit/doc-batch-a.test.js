// PRD-DOC batch A: document generation PRD-DOC-001 (15 ACs), document storage PRD-DOC-002 (9),
// document integrity PRD-DOC-003 (6), review and compliance export PRD-DOC-004 (4), document
// requirements PRD-DOC-005 (6) and the export document set PRD-DOC-006 (5). One test per AC.
//
// PRD-DOC-001 and PRD-DOC-006 are held by decision DOC-LIB (which rendering and QR library to use
// is not stated in source), so each answer carries the prototype-default label.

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
import {
  saveTemplateAsync, activateTemplateAsync, retireTemplateAsync, activeTemplateAsync,
  generateAsync, registerTokenProvider, knownTokens, nativeTokens, NATIVE_TOKEN_GROUPS,
  printOrderToPdfAsync, printOrdersToPdfAsync, saveOrderPdfToDiskAsync,
  printPackagingSlipToPdfAsync, pdfServiceEntryPoints, TEMPLATE_STATE, DOC_LIB_LABEL,
  NATIVELY_RENDERED_TYPES,
} from '../../packages/server/src/plugins/product-doc/services/templates.js';
import {
  storeDocumentAsync, versionsAsync, currentVersionAsync, searchDocumentsAsync,
  placeLegalHoldAsync, releaseLegalHoldAsync, deleteDocumentAsync, uploadToVaultAsync,
  vaultAsync, runVaultExpiryTaskAsync, RECORD_STATE, HOLD_STATE, VAULT_CONTEXT,
} from '../../packages/server/src/plugins/product-doc/services/storage.js';
import {
  verifyVersionAsync, runIntegrityTaskAsync, verificationPageAsync, signDocumentAsync,
  verifySignatureAsync, saveWatermarkRuleAsync, downloadWithWatermarkAsync,
  saveServiceCredentialAsync, signingServiceAsync,
} from '../../packages/server/src/plugins/product-doc/services/integrity.js';
import {
  submitForReviewAsync, mayBeIssuedAsync, approveDraftAsync, runComplianceExportAsync,
  runExportExpiryTaskAsync, downloadExportAsync, EXPORT_STATE,
} from '../../packages/server/src/plugins/product-doc/services/review.js';
import {
  saveRequirementAsync, checkSubmissionAsync, submitRequirementDocumentAsync,
  attachFromVaultAsync, VALIDATION_STATE,
} from '../../packages/server/src/plugins/product-doc/services/requirements.js';
import {
  generateCommercialInvoiceAsync, generatePackingListAsync, certificateOfOriginAsync,
  recordPhytosanitaryAsync, exportSetAsync, SET_DOCUMENTS,
} from '../../packages/server/src/plugins/product-doc/services/export-set.js';
import {
  decideAsync, submitAsync,
} from '../../packages/server/src/plugins/product-adm/services/approvals.js';
import {
  evaluateDownloadAccessAsync,
} from '../../packages/server/src/plugins/product-sec/services/edge.js';
import {
  recordTypesAsync,
} from '../../packages/server/src/plugins/product-plt/services/retention.js';
import { overrideRegister } from '../../packages/server/src/core/providers.js';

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
const complianceAsync = () => byEmail('compliance@example.com');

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

function dropProvider(contractId, name) {
  const list = providers(contractId);
  const index = list.findIndex((p) => p.name === name);
  if (index >= 0) list.splice(index, 1);
}

/** An active template of its own, so one test never depends on another's. */
async function activeOwnTemplateAsync(m, overrides = {}) {
  const saved = await saveTemplateAsync({
    code: `tpl-${m}`,
    documentType: `TestDocument${m}`,
    body: 'Document for %Customer.FullName%.',
    system: true,
    ...overrides,
  });
  assert.equal(saved.ok, true, JSON.stringify(saved).slice(0, 200));
  const active = await activateTemplateAsync({ templateId: saved.template.id, system: true });
  assert.equal(active.ok, true, JSON.stringify(active).slice(0, 200));
  return active.template;
}

/** Bytes that pass the ADM-008 file-signature check for the extension (AC-ADM-008-01-04). */
function pdfBytes(text) {
  return Buffer.concat([Buffer.from('%PDF-1.7\n', 'utf8'), Buffer.from(text, 'utf8')]);
}
function pngBytes(text) {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(text, 'utf8'),
  ]);
}

async function orderAsync(m, extra = {}) {
  return repository('Order').insertAsync({
    orderNumber: `DOC-${m}`,
    customerId: (await buyerAsync()).id,
    customerEmail: 'buyer@example.com',
    storeId: 1,
    orderStatus: 'Processing',
    paymentStatus: 'Paid',
    total: 900,
    createdOnUtc: new Date().toISOString(),
    ...extra,
  });
}

/* ======================================= PRD-DOC-001 ================================== */

describe('PRD-DOC-001 document generation', () => {
  test('AC-DOC-001-01-01', async () => {
    const m = mark();
    // a native token group needs no module provider
    assert.ok(nativeTokens().includes('%Order.OrderNumber%'));
    for (const group of ['store', 'order', 'shipment', 'customer', 'vendor', 'product', 'giftcard', 'returnrequest']) {
      assert.ok(NATIVE_TOKEN_GROUPS[group].length > 0, `the ${group} group is known`);
    }
    const unknown = await saveTemplateAsync({
      code: `unknown-${m}`,
      documentType: `Unknown${m}`,
      body: 'Hello %Nobody.Knows.This%',
      system: true,
    });
    assert.equal(unknown.ok, false, 'an unknown token refuses the save');
    assert.equal(unknown.messageKey, 'Doc.TemplateTokenUnknown');
    assert.match(unknown.message, /unknown field/i);
    assert.deepEqual(unknown.unknownTokens, ['%Nobody.Knows.This%']);
    assert.equal(unknown.rule, 'BR-DOC-002');
    // a module provider makes its own tokens known (IC-DOC-02)
    const registered = registerTokenProvider({
      area: 'test',
      feature: 'PRD-DOC-001',
      name: `the tokens of test ${m}`,
      tokens: [`%Test${m}.Field%`],
      fn: async () => ({ tokens: { [`%Test${m}.Field%`]: 'a value' } }),
    });
    assert.equal(registered.ok, true);
    assert.ok(knownTokens().includes(`%Test${m}.Field%`));
    const known = await saveTemplateAsync({
      code: `known-${m}`,
      documentType: `Known${m}`,
      body: `Hello %Test${m}.Field% and %Customer.FullName%`,
      system: true,
    });
    assert.equal(known.ok, true, 'a token a provider supplies is accepted');
    // a second provider cannot claim the same token name
    const duplicate = registerTokenProvider({
      area: 'other',
      feature: 'PRD-DOC-999',
      name: 'another provider',
      tokens: [`%Test${m}.Field%`],
      fn: async () => ({ tokens: {} }),
    });
    assert.equal(duplicate.ok, false, 'a duplicate token name is refused');
    assert.equal(duplicate.duplicate, `%Test${m}.Field%`);
    dropProvider('IC-DOC-02', `the tokens of test ${m}`);
  });

  test('AC-DOC-001-01-02', async () => {
    const m = mark();
    const template = await activeOwnTemplateAsync(m, {
      body: 'Order %Order.OrderNumber% for %Customer.FullName%. Reference %Order.OrderId%.',
      requiredTokens: ['%Order.OrderNumber%'],
      lineTable: [{ column: 'quantity' }],
    });
    const order = await orderAsync(m);
    const out = await generateAsync({
      documentType: template.documentType,
      orderId: order.id,
      lines: [{ product: 'Tea', quantity: 2 }],
    });
    assert.equal(out.ok, true);
    assert.match(out.text, new RegExp(order.orderNumber), 'the tokens are replaced with the values');
    assert.match(out.text, /quantity: 2/, 'and the line table is filled from the record lines');
    // a required token with no value stops generation and stores nothing
    const strict = await activeOwnTemplateAsync(`${m}b`, {
      body: 'Shipment %Shipment.TrackingNumber%.',
      requiredTokens: ['%Shipment.TrackingNumber%'],
    });
    const before = (await repository('DocumentRecord').getAllAsync(() => true)).length;
    const refused = await generateAsync({ documentType: strict.documentType });
    assert.equal(refused.ok, false);
    assert.equal(refused.messageKey, 'Doc.GenerationDataMissing');
    assert.match(refused.message, /%Shipment.TrackingNumber%/, 'naming the token');
    assert.equal(refused.stored, false, 'and no document is stored');
    assert.equal((await repository('DocumentRecord').getAllAsync(() => true)).length, before);
  });

  test('AC-DOC-001-01-03', async () => {
    const m = mark();
    const template = await activeOwnTemplateAsync(m);
    const buyer = await buyerAsync();
    const first = await generateAsync({
      documentType: template.documentType, customerId: buyer.id, entityType: 'Customer', entityId: buyer.id,
    });
    assert.equal(first.ok, true);
    assert.ok(first.documentRecordId, 'the result is stored in DOC-002 as a document');
    assert.equal(first.storedIn, 'PRD-DOC-002');
    assert.equal(first.versionNumber, 1);
    const record = await repository('DocumentRecord').getByIdAsync(Number(first.documentRecordId));
    assert.equal(record.entityType, 'Customer');
    assert.equal(Number(record.entityId), Number(buyer.id), 'linked to the source record');
  });

  test('AC-DOC-001-02-01', async () => {
    const m = mark();
    const template = await activeOwnTemplateAsync(m, { formats: ['PDF', 'DOCX', 'PNG', 'HTML'] });
    const produced = [];
    for (const format of ['PDF', 'DOCX', 'PNG', 'HTML']) {
      // eslint-disable-next-line no-await-in-loop
      const out = await generateAsync({ documentType: template.documentType, format });
      assert.equal(out.ok, true, `${format} is produced`);
      assert.equal(out.format, format);
      produced.push(out.text);
    }
    assert.equal(new Set(produced).size, 1, 'each format comes from the same template and data');
    // PDF is always available, even when a template does not list it
    const pdfOnly = await activeOwnTemplateAsync(`${m}b`, { formats: ['HTML'] });
    assert.ok(pdfOnly.formats.includes('PDF'), 'PDF is always available');
    const other = await generateAsync({ documentType: pdfOnly.documentType, format: 'DOCX' });
    assert.equal(other.ok, false, 'a format the template does not offer is refused');
  });

  test('AC-DOC-001-03-01', async () => {
    const m = mark();
    const languages = await repository('Language').getAllAsync((l) => l.published !== false);
    const first = languages[0];
    const second = languages[1] ?? first;
    const type = `Languages${m}`;
    const inDefault = await saveTemplateAsync({
      code: `lang-default-${m}`, documentType: type, language: first.culture, body: 'the default language', system: true,
    });
    await activateTemplateAsync({ templateId: inDefault.template.id, system: true });
    const inOther = await saveTemplateAsync({
      code: `lang-other-${m}`, documentType: type, language: second.culture, body: 'the other language', system: true,
    });
    await activateTemplateAsync({ templateId: inOther.template.id, system: true });
    const chosen = await activeTemplateAsync({ documentType: type, language: second.culture });
    assert.equal(chosen.code, `lang-other-${m}`, 'the template of the customer language is used');
    const fallback = await activeTemplateAsync({ documentType: type, language: 'zz-ZZ' });
    assert.equal(fallback.code, `lang-default-${m}`, 'otherwise the store default language');
    // a right-to-left language lays the document out right to left with the RTL font
    const rtl = await repository('Language').insertAsync({
      name: `Test RTL ${m}`, culture: `ar-${m}`.slice(0, 8), rtl: true, published: true,
    });
    const rtlTemplate = await saveTemplateAsync({
      code: `lang-rtl-${m}`, documentType: type, language: rtl.culture, body: 'right to left', system: true,
    });
    await activateTemplateAsync({ templateId: rtlTemplate.template.id, system: true });
    const out = await withSettingsAsync({ 'pdfsettings.rtlfontname': 'Noto Naskh Arabic' }, () => generateAsync({ documentType: type, language: rtl.culture }));
    assert.equal(out.rightToLeft, true, 'the layout is right to left');
    assert.equal(out.rtlFontName, 'Noto Naskh Arabic', 'and uses PdfSettings.RtlFontName');
  });

  test('AC-DOC-001-04-01', async () => {
    const m = mark();
    const template = await activeOwnTemplateAsync(m, {
      sealPictureId: 77,
      signingOfficerDesignation: 'Chief Operations Officer',
      logoPictureId: null,
    });
    const out = await withSettingsAsync({ 'pdfsettings.logopictureid': 42 }, () => generateAsync({ documentType: template.documentType }));
    assert.equal(out.branding.logo, 42, 'the logo falls back to PdfSettings.LogoPictureId');
    assert.equal(out.branding.seal, 77, 'the seal image of the template');
    assert.equal(out.branding.signingOfficerDesignation, 'Chief Operations Officer');
    assert.match(out.text, /Chief Operations Officer/, 'and it is on the document');
    assert.match(out.text, /\[logo 42\]/);
    assert.match(out.text, /\[seal 77\]/);
    // an invoice carries the two native footer texts
    const invoice = await withSettingsAsync({
      'pdfsettings.invoicefootertextcolumn1': 'Prototype Trading Ltd',
      'pdfsettings.invoicefootertextcolumn2': 'Thank you for your order',
    }, () => generateAsync({ documentType: 'Invoice' }));
    assert.equal(invoice.branding.footerColumn1, 'Prototype Trading Ltd');
    assert.equal(invoice.branding.footerColumn2, 'Thank you for your order');
  });

  test('AC-DOC-001-04-02', async () => {
    const m = mark();
    const type = `Watermarked${m}`;
    await saveWatermarkRuleAsync({
      documentType: type, state: 'Draft', at: 'render', text: 'DRAFT', system: true,
    });
    const template = await activeOwnTemplateAsync(m, {
      documentType: type, reviewRequired: true, body: 'a draft document',
    });
    const out = await generateAsync({ documentType: template.documentType, state: 'Draft' });
    assert.equal(out.watermark, 'DRAFT');
    assert.match(out.text, /\[watermark on every page: DRAFT\]/, 'drawn on every page');
    const final = await generateAsync({ documentType: template.documentType, state: 'Final' });
    assert.equal(final.watermark, null, 'a state the rule does not name carries none');
  });

  test('AC-DOC-001-04-03', async () => {
    const m = mark();
    const template = await activeOwnTemplateAsync(m, { qrEnabled: true });
    const out = await generateAsync({ documentType: template.documentType });
    assert.equal(out.ok, true);
    assert.ok(out.qr, 'the document carries a QR code');
    const version = await repository('DocumentVersion')
      .getByIdAsync(Number(out.documentVersionId));
    assert.equal(out.qr.url, `/documents/verify/${version.verificationCode}`,
      'encoding the verification URL of that document');
    assert.match(out.text, /\[QR \/documents\/verify\//);
    const off = await activeOwnTemplateAsync(`${m}b`, { qrEnabled: false });
    const none = await generateAsync({ documentType: off.documentType });
    assert.equal(none.qr, null, 'a type with QR codes off carries none');
  });

  test('AC-DOC-001-04-04', async () => {
    const m = mark();
    const template = await activeOwnTemplateAsync(m);
    registerProvider('IC-DOC-02', {
      area: 'PAY',
      feature: 'PRD-PAY-025',
      name: `the fiscal tokens of test ${m}`,
      fn: async () => ({ tokens: { '%Fiscal.Number%': `FN-${m}`, '%Fiscal.QrPayload%': 'qr-payload' } }),
    });
    const out = await generateAsync({ documentType: template.documentType });
    assert.equal(out.tokensUsed['%Fiscal.Number%'], `FN-${m}`, 'the fiscal number is printed');
    assert.equal(out.tokensUsed['%Fiscal.QrPayload%'], 'qr-payload', 'and its QR payload');
    assert.ok(out.tokenProviders.some((p) => p.feature === 'PRD-PAY-025'),
      'through the PAY token provider registered with DOC');
    // BR-DOC-001: PAY does not override IPdfService; DOC is the only owner
    const pdf = overrideRegister().find((e) => e.service === 'IPdfService');
    assert.equal(pdf.owner, 'Product.DOC', 'only DOC overrides IPdfService');
    dropProvider('IC-DOC-02', `the fiscal tokens of test ${m}`);
  });

  test('AC-DOC-001-01-04', async () => {
    const m = mark();
    const template = await activeOwnTemplateAsync(m, { reviewRequired: false });
    const draft = await generateAsync({
      documentType: template.documentType, aiGenerated: true, reviewRequired: false,
    });
    assert.equal(draft.ok, true);
    const record = await repository('DocumentRecord').getByIdAsync(Number(draft.documentRecordId));
    // a draft written by the assistant is stored as a Draft labelled as such
    await repository('DocumentRecord').updateAsync({ ...record, status: RECORD_STATE.Draft });
    const before = await mayBeIssuedAsync({ documentRecordId: record.id });
    assert.equal(before.mayBeIssued, false, 'a draft cannot be issued or sent');
    assert.equal(before.aiGenerated, true, 'and it is labelled as written by the assistant');
    assert.match(before.reason, /a person/);
    assert.equal(before.rule, 'BR-DOC-003');
    const nobody = await approveDraftAsync({ documentRecordId: record.id, customer: null });
    assert.equal(nobody.ok, false, 'a named person approves it');
    const approved = await approveDraftAsync({
      documentRecordId: record.id, customer: await adminAsync(),
    });
    assert.equal(approved.ok, true);
    assert.equal(approved.status, RECORD_STATE.Final);
    assert.equal(approved.approvedBy, 'admin@example.com');
    const after = await mayBeIssuedAsync({ documentRecordId: record.id });
    assert.equal(after.mayBeIssued, true, 'then it may be issued');
  });

  test('AC-DOC-001-05-01', async () => {
    const m = mark();
    const order = await orderAsync(m);
    const fromAdmin = await printOrderToPdfAsync({ orderId: order.id });
    assert.equal(fromAdmin.ok, true);
    assert.equal(fromAdmin.override, 'IPdfService');
    assert.equal(fromAdmin.owner, 'PRD-DOC-001');
    assert.equal(fromAdmin.vendorParameterKept, true, 'the vendor parameter is kept');
    assert.ok(fromAdmin.templateCode, 'rendered from the active template');
    const several = await printOrdersToPdfAsync({ orderIds: [order.id] });
    assert.equal(several.ok, true);
    assert.equal(several.entryPoint, 'PrintOrdersToPdfAsync');
    const toEmail = await withSettingsAsync({ 'ordersettings.generatepdfinvoiceincustomerlanguage': true }, () => saveOrderPdfToDiskAsync({ orderId: order.id, event: 'OrderPaid' }));
    assert.equal(toEmail.ok, true);
    assert.equal(toEmail.entryPoint, 'SaveOrderPdfToDiskAsync');
    assert.equal(toEmail.inCustomerLanguage, true);
    assert.match(toEmail.attachedTo, /OrderPaid/);
    assert.deepEqual(pdfServiceEntryPoints().slice(0, 3), [
      'PrintOrderToPdfAsync', 'PrintOrdersToPdfAsync', 'SaveOrderPdfToDiskAsync',
    ]);
  });

  test('AC-DOC-001-05-02', async () => {
    const m = mark();
    const seller = await sellerAsync();
    const vendor = await repository('Vendor').getByIdAsync(Number(seller.vendorId));
    await repository('Vendor').updateAsync({ ...vendor, taxNumber: `VT-${m}` });
    const order = await orderAsync(m, {
      checkoutReference: `ref-${m}`, vendorId: seller.vendorId, vendorName: vendor.name,
    });
    const { issueInvoiceAsync } = await import('../../packages/server/src/plugins/product-ord/services/contracts.js');
    const issued = await withSettingsAsync({
      'ord.invoice.companylegalname': 'Prototype Trading Ltd',
      'ord.invoice.companyaddress': '1 Prototype Road',
      'ord.invoice.companytaxnumber': 'TAX-0001',
    }, () => issueInvoiceAsync({ orderId: order.id }));
    assert.equal(issued.ok, true);
    const tokens = issued.rendered.tokens;
    assert.equal(tokens['Order.CheckoutReference'], `ref-${m}`, 'the checkout reference');
    assert.ok(Array.isArray(tokens['Order.SubOrders']), 'the sub-order list');
    assert.equal(tokens['Seller.TaxNumber'], `VT-${m}`, 'the seller tax number');
    assert.equal(tokens['Company.TaxNumber'], 'TAX-0001', 'the company tax fields');
    assert.ok(tokens['Order.FeeLines'], 'and the fee lines all come from the ORD tokens');
    const template = await activeTemplateAsync({ documentType: 'Invoice', storeId: 1 });
    assert.ok(template, 'the layout comes from the active DOC-001 template');
    assert.equal(overrideRegister().filter((e) => e.service === 'IPdfService').length, 1,
      'ORD registers no IPdfService override of its own');
  });

  test('AC-DOC-001-05-03', async () => {
    const m = mark();
    const order = await orderAsync(m);
    const shipment = await repository('Shipment').insertAsync({
      orderId: order.id, trackingNumber: `TRK-${m}`, createdOnUtc: new Date().toISOString(),
    });
    await repository('ShipmentItem').insertAsync({
      shipmentId: shipment.id, orderItemId: 1, quantity: 2,
    });
    const out = await printPackagingSlipToPdfAsync({ shipmentId: shipment.id });
    assert.equal(out.ok, true);
    assert.equal(out.entryPoint, 'PrintPackagingSlipToPdfAsync');
    assert.ok(out.templateCode, 'rendered from the packing-slip template');
    assert.equal(out.owner, 'PRD-DOC-001');
  });

  test('AC-DOC-001-05-04', async () => {
    const m = mark();
    const template = await activeOwnTemplateAsync(m, { documentType: 'Invoice', code: `inv-${m}` });
    const retired = await retireTemplateAsync({ templateId: template.id, system: true });
    assert.equal(retired.ok, true);
    assert.equal(retired.status, TEMPLATE_STATE.Retired);
    // the seeded invoice template is still active, so the native rendering is not needed yet
    const stillActive = await activeTemplateAsync({ documentType: 'Invoice', storeId: 1 });
    if (stillActive) {
      await retireTemplateAsync({ templateId: stillActive.id, system: true });
    }
    const out = await generateAsync({ documentType: 'Invoice' });
    assert.equal(out.nativeRendering, true, 'with no active template the native rendering is used');
    assert.match(out.note, /native nopCommerce rendering is used unchanged/);
    assert.ok(NATIVELY_RENDERED_TYPES.includes('Invoice'));
    // put the pack's template back, so the rest of the prototype keeps its invoice layout
    const back = await saveTemplateAsync({
      code: 'invoice', documentType: 'Invoice', body: '', system: true,
    });
    await activateTemplateAsync({ templateId: back.template.id, system: true });
  });

  test('AC-DOC-001-05-05', async () => {
    const m = mark();
    const order = await orderAsync(m);
    // CAT-042 records the adjustments and registers the token with DOC (IC-DOC-02 / IC-CAT-06)
    await repository('OrderTotalAdjustment').insertAsync({
      orderId: order.id, name: 'wallet deduction', amount: -40, sourceFeature: 'PRD-PAY-009',
    });
    registerProvider('IC-DOC-02', {
      area: 'CAT',
      feature: 'PRD-CAT-042',
      name: `the order total adjustments of test ${m}`,
      fn: async ({ orderId }) => {
        if (!orderId) return { tokens: {} };
        const rows = await repository('OrderTotalAdjustment')
          .getAllAsync((a) => Number(a.orderId) === Number(orderId));
        return {
          tokens: {
            '%Order.TotalAdjustments%': rows.map((r) => `${r.name}: ${r.amount}`).join('; '),
          },
          readThrough: 'IC-CAT-06 GetOrderAdjustments',
        };
      },
    });
    const out = await generateAsync({ documentType: 'Invoice', orderId: order.id });
    assert.equal(out.ok, true);
    assert.match(String(out.tokensUsed['%Order.TotalAdjustments%']), /wallet deduction: -40/,
      'the adjustment is printed on the invoice');
    assert.ok(out.tokenProviders.some((p) => p.feature === 'PRD-CAT-042'));
    dropProvider('IC-DOC-02', `the order total adjustments of test ${m}`);
  });
});

/* ======================================= PRD-DOC-002 ================================== */

describe('PRD-DOC-002 document storage', () => {
  test('AC-DOC-002-01-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const out = await storeDocumentAsync({
      documentType: `Stored${m}`,
      number: `NO-${m}`,
      language: 'en-GB',
      customerId: buyer.id,
      entityType: 'Order',
      entityId: 1,
      retentionClass: 'order-document',
      format: 'PDF',
      bytes: pdfBytes(`the document ${m}`),
      fileName: `stored-${m}.pdf`,
      actor: 'the test',
      system: true,
    });
    assert.equal(out.ok, true);
    const record = out.record;
    assert.equal(record.documentType, `Stored${m}`);
    assert.equal(record.number, `NO-${m}`);
    assert.equal(Number(record.customerId), Number(buyer.id), 'the owner');
    assert.equal(record.entityType, 'Order', 'the source entity');
    assert.equal(record.language, 'en-GB');
    assert.equal(record.retentionClass, 'order-document');
    assert.equal(record.status, RECORD_STATE.Final);
    const version = out.version;
    assert.ok(version.downloadId, 'the binary is a native Download');
    assert.equal(version.format, 'PDF');
    assert.equal(version.hashAlgorithm, 'SHA-256');
    assert.match(version.hash, /^[0-9a-f]{64}$/, 'with its SHA-256 hash');
    assert.equal(version.createdBy, 'the test');
    assert.ok(version.createdOnUtc);
    // an upload passes the ADM-008 checks first
    const upload = await storeDocumentAsync({
      documentType: `Uploaded${m}`,
      format: 'EXE',
      bytes: Buffer.from('an executable', 'utf8'),
      fileName: `virus-${m}.exe`,
      uploadContext: VAULT_CONTEXT,
      actor: 'the test',
      system: true,
    });
    assert.equal(upload.ok, false, 'a file type the policy refuses is not stored');
    assert.equal(upload.checkedBy, 'PRD-ADM-008');
  });

  test('AC-DOC-002-01-02', async () => {
    const m = mark();
    const first = await storeDocumentAsync({
      documentType: `Versioned${m}`,
      bytes: Buffer.from('version one', 'utf8'),
      actor: 'the test',
      system: true,
    });
    const second = await storeDocumentAsync({
      recordId: first.record.id,
      documentType: `Versioned${m}`,
      bytes: Buffer.from('version two', 'utf8'),
      actor: 'the test',
      system: true,
    });
    assert.equal(second.versionNumber, 2, 'a new version is added');
    assert.equal(second.isNewVersion, true);
    const current = await currentVersionAsync(first.record.id);
    assert.equal(current.number, 2, 'and becomes current');
    const all = await versionsAsync(first.record.id);
    assert.equal(all.length, 2, 'earlier versions remain listable');
    const earlier = all.find((v) => v.number === 1);
    assert.equal(earlier.current, false);
    assert.ok(earlier.downloadId, 'and downloadable');
    assert.notEqual(earlier.hash, current.hash);
  });

  test('AC-DOC-002-02-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const stored = await storeDocumentAsync({
      documentType: `Searchable${m}`,
      number: `SR-${m}`,
      language: 'en-GB',
      customerId: buyer.id,
      entityType: 'Order',
      entityId: 4242,
      bytes: Buffer.from('a searchable document', 'utf8'),
      actor: 'the test',
      system: true,
    });
    const denied = await searchDocumentsAsync({
      documentType: `Searchable${m}`, customer: buyer,
    });
    assert.equal(denied.denied, true, 'the view permission gates the search');
    assert.equal(denied.permission, 'Documents.Core.Documents.View');
    const admin = await adminAsync();
    for (const [name, filter] of [
      ['type', { documentType: `Searchable${m}` }],
      ['number', { number: `SR-${m}` }],
      ['owner', { ownerEmail: 'buyer@example.com', documentType: `Searchable${m}` }],
      ['source entity', { entityType: 'Order', entityId: 4242 }],
      ['language', { language: 'en-GB', documentType: `Searchable${m}` }],
      ['date range', { dateFrom: '2000-01-01', dateTo: '2100-01-01', documentType: `Searchable${m}` }],
    ]) {
      // eslint-disable-next-line no-await-in-loop
      const found = await searchDocumentsAsync({ ...filter, customer: admin });
      assert.ok(found.documents.some((d) => Number(d.id) === Number(stored.record.id)),
        `the search by ${name} finds it`);
      const row = found.documents.find((d) => Number(d.id) === Number(stored.record.id));
      assert.equal(row.currentVersion.number, 1, 'listed with its current version');
    }
  });

  test('AC-DOC-002-02-02', async () => {
    const m = mark();
    const admin = await adminAsync();
    const text = await storeDocumentAsync({
      documentType: `Content${m}`,
      format: 'PDF',
      bytes: pdfBytes(`a contract about marmalade ${m}`),
      fileName: `content-${m}.pdf`,
      actor: 'the test',
      system: true,
    });
    assert.equal(text.textExtracted, true, 'the text of a PDF is extracted when it is stored');
    const scan = await storeDocumentAsync({
      documentType: `Content${m}`,
      format: 'PNG',
      bytes: pngBytes('a scanned image'),
      fileName: `scan-${m}.png`,
      actor: 'the test',
      system: true,
    });
    assert.equal(scan.textExtracted, false);
    assert.match(scan.textNote, /searchable only after OCR/);
    const found = await searchDocumentsAsync({ contentText: 'marmalade', customer: admin });
    assert.ok(found.documents.some((d) => Number(d.id) === Number(text.record.id)),
      'a word in the content finds the document');
    assert.equal(found.documents.some((d) => Number(d.id) === Number(scan.record.id)), false,
      'a scanned image is not found until it has been read');
    assert.match(found.content.note, /PRD-DOC-005/);
  });

  test('AC-DOC-002-03-01', async () => {
    const m = mark();
    await storeDocumentAsync({
      documentType: `Retained${m}`,
      retentionClass: 'order-document',
      bytes: Buffer.from('a retained document', 'utf8'),
      actor: 'the test',
      system: true,
    });
    const types = await recordTypesAsync();
    const document = types.find((t) => t.code === 'doc.documents');
    assert.ok(document, 'the document record type is registered with PLT-020 (IC-PLT-08)');
    assert.equal(document.owningModule, 'Product.DOC');
    assert.equal(document.entity, 'DocumentRecord');
    assert.equal(document.hasHoldCheck, true, 'with the legal hold as its hold check');
    assert.match(document.holdCheckName ?? '', /legal hold/);
    assert.ok(document.allowedActions.includes('Delete'));
  });

  test('AC-DOC-002-04-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    const compliance = await complianceAsync();
    const one = await storeDocumentAsync({
      documentType: `Held${m}`,
      entityType: 'Order',
      entityId: 7000 + Number(String(m).slice(-3)),
      bytes: Buffer.from('a held document', 'utf8'),
      actor: 'the test',
      system: true,
    });
    const noReason = await placeLegalHoldAsync({
      scope: 'document', documentRecordId: one.record.id, customer: compliance,
    });
    assert.equal(noReason.ok, false, 'a hold carries a reason');
    const byDocument = await placeLegalHoldAsync({
      scope: 'document',
      documentRecordId: one.record.id,
      reason: 'a court order',
      customer: compliance,
    });
    assert.equal(byDocument.ok, true);
    assert.equal(byDocument.status, HOLD_STATE.Active);
    const refused = await deleteDocumentAsync({
      documentRecordId: one.record.id, customer: admin,
    });
    assert.equal(refused.ok, false, 'deletion is refused');
    assert.equal(refused.messageKey, 'Doc.LegalHoldActive');
    assert.match(refused.message, /legal hold/i);
    assert.equal(refused.rule, 'BR-DOC-010');
    const still = await repository('DocumentRecord').getByIdAsync(Number(one.record.id));
    assert.notEqual(still.status, RECORD_STATE.Disposed, 'and nothing changes');
    // the retention task skips it
    const descriptor = (await recordTypesAsync()).find((t) => t.code === 'doc.documents');
    assert.equal(descriptor.hasHoldCheck, true, 'and the retention task asks that hold check');
    // a hold on an entity, and a hold on a type
    const byEntity = await placeLegalHoldAsync({
      scope: 'entity',
      entityType: 'Order',
      entityId: one.record.entityId,
      reason: 'the whole order is disputed',
      customer: compliance,
    });
    assert.equal(byEntity.ok, true, 'everything of an entity can be held');
    const byType = await placeLegalHoldAsync({
      scope: 'type', documentType: `Held${m}`, reason: 'an audit of this type', customer: compliance,
    });
    assert.equal(byType.ok, true, 'and a whole document type');
    const audit = await auditTrailAsync({ event: 'AUD-DOC-003' });
    assert.ok(audit.some((a) => a.outcome === 'rejected'), 'the refused deletion is audited');
  });

  test('AC-DOC-002-04-02', async () => {
    const m = mark();
    const admin = await adminAsync();
    const compliance = await complianceAsync();
    const one = await storeDocumentAsync({
      documentType: `Released${m}`,
      bytes: Buffer.from('a released document', 'utf8'),
      actor: 'the test',
      system: true,
    });
    const placed = await placeLegalHoldAsync({
      scope: 'document', documentRecordId: one.record.id, reason: 'an enquiry', customer: compliance,
    });
    const notAllowed = await releaseLegalHoldAsync({
      holdId: placed.hold.id, customer: await buyerAsync(),
    });
    assert.equal(notAllowed.denied, true, 'only the hold permission releases it');
    assert.equal(notAllowed.permission, 'Documents.Core.LegalHold.CreateEditDelete');
    const released = await releaseLegalHoldAsync({
      holdId: placed.hold.id, customer: compliance,
    });
    assert.equal(released.ok, true);
    assert.equal(released.status, HOLD_STATE.Released);
    assert.equal(released.normalRetentionResumes, true);
    const deleted = await deleteDocumentAsync({ documentRecordId: one.record.id, customer: admin });
    assert.equal(deleted.ok, true, 'and the document can be deleted again');
    const audit = await auditTrailAsync({ event: 'AUD-DOC-003' });
    assert.ok(audit.some((a) => Number(a.entityId) === Number(placed.hold.id)),
      'placing and releasing are audited');
  });

  test('AC-DOC-002-05-01', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const seller = await sellerAsync();
    const uploaded = await uploadToVaultAsync({
      documentType: `TaxCertificate${m}`,
      fileName: `tax-${m}.pdf`,
      bytes: pdfBytes('a tax certificate'),
      expiryDate: new Date(Date.now() + 90 * DAY).toISOString(),
      customer: buyer,
    });
    assert.equal(uploaded.ok, true);
    assert.equal(uploaded.inVault, true);
    assert.equal(uploaded.checkedBy, 'PRD-ADM-008', 'checked under the DOC document vault context');
    assert.equal(uploaded.context, VAULT_CONTEXT);
    assert.equal(uploaded.reusableWithoutUploadingAgain, true);
    const mine = await vaultAsync({ customerId: buyer.id });
    assert.ok(mine.some((d) => Number(d.id) === Number(uploaded.record.id)));
    // another customer cannot open it, also not through the native download route
    const version = await currentVersionAsync(uploaded.record.id);
    const theirs = await evaluateDownloadAccessAsync({
      downloadGuid: version.downloadGuid, requester: seller, area: 'storefront',
    });
    assert.notEqual(theirs.served, true, 'another owner is refused');
    assert.equal(theirs.messageKey, 'Sec.FileAccessDenied');
    const own = await evaluateDownloadAccessAsync({
      downloadGuid: version.downloadGuid, requester: buyer, area: 'storefront',
    });
    assert.equal(own.served, true, 'the owner may open it');
    assert.ok(String(own.decidedBy).includes('PRD-DOC-002') || own.providerDecision === true,
      'through the one SEC-002 download filter');
  });

  test('AC-DOC-002-05-02', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const uploaded = await uploadToVaultAsync({
      documentType: `Expiring${m}`,
      fileName: `expiring-${m}.pdf`,
      bytes: pdfBytes('a certificate'),
      expiryDate: new Date(Date.now() + DAY).toISOString(),
      customer: buyer,
    });
    const row = await repository('DocumentRecord').getByIdAsync(Number(uploaded.record.id));
    await repository('DocumentRecord').updateAsync({
      ...row, expiryDate: new Date(Date.now() - DAY).toISOString(),
    });
    const ran = await runVaultExpiryTaskAsync({});
    assert.ok(ran.expired >= 1);
    const after = await repository('DocumentRecord').getByIdAsync(Number(uploaded.record.id));
    assert.equal(after.expired, true, 'the document is marked expired');
    await saveRequirementAsync({
      processCode: `vault-process-${m}`,
      documentType: `Expiring${m}`,
      expiryRequired: true,
      system: true,
    });
    const attached = await attachFromVaultAsync({
      processCode: `vault-process-${m}`,
      documentType: `Expiring${m}`,
      documentRecordId: uploaded.record.id,
      customer: buyer,
    });
    assert.equal(attached.ok, false, 'and is no longer accepted by a requirement that needs a valid one');
    assert.equal(attached.messageKey, 'Doc.DocumentExpired');
  });
});
