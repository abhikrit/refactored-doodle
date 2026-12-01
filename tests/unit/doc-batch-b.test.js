// PRD-DOC batch B: document integrity PRD-DOC-003 (6 ACs), review and the compliance export
// PRD-DOC-004 (4), document requirements and validation PRD-DOC-005 (6) and the export document
// set PRD-DOC-006 (5). One test per AC.

import {
  test, before, after, describe,
} from 'node:test';
import assert from 'node:assert/strict';
import { startAsync } from './helpers/adm.js';
import { repository } from '../../packages/server/src/core/repository.js';
import { setMockHealth } from '../../packages/mocks/src/index.js';
import { registerProvider, providers } from '../../packages/server/src/core/providers.js';
import {
  getSettingAsync, saveSettingAsync, deleteSettingAsync,
} from '../../packages/server/src/core/settings.js';
import { auditTrailAsync } from '../../packages/server/src/core/audit.js';
import {
  saveTemplateAsync, activateTemplateAsync, generateAsync,
} from '../../packages/server/src/plugins/product-doc/services/templates.js';
import {
  storeDocumentAsync, currentVersionAsync, versionsAsync, uploadToVaultAsync, RECORD_STATE,
} from '../../packages/server/src/plugins/product-doc/services/storage.js';
import {
  verifyVersionAsync, runIntegrityTaskAsync, verificationPageAsync, signDocumentAsync,
  verifySignatureAsync, saveWatermarkRuleAsync, downloadWithWatermarkAsync,
  saveServiceCredentialAsync, signingServiceAsync, signingSecretKeyNames,
} from '../../packages/server/src/plugins/product-doc/services/integrity.js';
import {
  submitForReviewAsync, runComplianceExportAsync, runExportExpiryTaskAsync,
  downloadExportAsync, reviewQueueAsync, EXPORT_STATE,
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
  decideAsync,
} from '../../packages/server/src/plugins/product-adm/services/approvals.js';
import {
  isDeclaredSecretKey,
} from '../../packages/server/src/core/pack-loader.js';

let api;
before(async () => { api = await startAsync(); });
after(() => api?.stop());

let n = 0;
const mark = () => `${Date.now().toString().slice(-6)}${(n += 1)}`;
const DAY = 24 * 60 * 60 * 1000;
const byEmail = (email) => repository('Customer').getOneAsync((c) => c.email === email);
const adminAsync = () => byEmail('admin@example.com');
const buyerAsync = () => byEmail('buyer@example.com');
const complianceAsync = () => byEmail('compliance@example.com');

function pdfBytes(text) {
  return Buffer.concat([Buffer.from('%PDF-1.7\n', 'utf8'), Buffer.from(text, 'utf8')]);
}
function pngBytes(text) {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(text, 'utf8'),
  ]);
}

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

async function storedAsync(m, extra = {}) {
  const out = await storeDocumentAsync({
    documentType: `Doc${m}`,
    number: `D-${m}`,
    bytes: pdfBytes(`the document ${m}`),
    fileName: `doc-${m}.pdf`,
    actor: 'the test',
    system: true,
    ...extra,
  });
  assert.equal(out.ok, true, JSON.stringify(out).slice(0, 200));
  return out;
}

/* ======================================= PRD-DOC-003 ================================== */

describe('PRD-DOC-003 document integrity', () => {
  test('AC-DOC-003-01-01', async () => {
    const m = mark();
    const stored = await storedAsync(m);
    assert.match(stored.version.hash, /^[0-9a-f]{64}$/, 'the SHA-256 hash is stored with the version');
    assert.equal(stored.version.hashAlgorithm, 'SHA-256');
    const audit = await auditTrailAsync({ event: 'AUD-DOC-001' });
    const entry = audit.find((a) => a.entity === 'DocumentVersion'
      && Number(a.entityId) === Number(stored.version.id));
    assert.ok(entry, 'and written to the audit trail');
    assert.equal(entry.after.hash, stored.version.hash);
    assert.equal(entry.after.algorithm, 'SHA-256');
  });

  test('AC-DOC-003-01-02', async () => {
    const m = mark();
    const stored = await storedAsync(m);
    const matched = await verifyVersionAsync({ versionId: stored.version.id, actor: 'the test' });
    assert.equal(matched.result, 'Match');
    assert.equal(matched.storedHash, matched.recomputedHash, 'the hash is recomputed');
    const version = await repository('DocumentVersion').getByIdAsync(Number(stored.version.id));
    assert.equal(version.lastIntegrityResult, 'Match', 'and the result is recorded');
    // the stored file is changed behind the product's back
    const download = await repository('Download').getByIdAsync(Number(stored.version.downloadId));
    await repository('Download').updateAsync({
      ...download, bytes: Buffer.from('tampered', 'utf8'),
    });
    const mismatch = await verifyVersionAsync({ versionId: stored.version.id, actor: 'the test' });
    assert.equal(mismatch.result, 'Mismatch');
    assert.equal(mismatch.alertRaised, true, 'a mismatch raises an alert');
    assert.equal(mismatch.exception, 'PRD-ADM-009', 'and an ADM-009 exception');
    const exceptions = await repository('ExceptionRecord')
      .getAllAsync((e) => e.reasonCode === 'Documents.IntegrityMismatch');
    assert.ok(exceptions.length >= 1, 'the exception is listed for staff to act on');
    const ran = await runIntegrityTaskAsync({});
    assert.ok(ran.checked >= 1, 'the scheduled check verifies the current versions');
    assert.ok(ran.mismatches >= 1);
  });

  test('AC-DOC-003-01-03', async () => {
    const m = mark();
    const buyer = await buyerAsync();
    const stored = await storedAsync(m, { customerId: buyer.id });
    const page = await verificationPageAsync({
      verificationCode: stored.version.verificationCode,
    });
    assert.equal(page.found, true);
    assert.equal(page.documentType, `Doc${m}`, 'the page shows the document type');
    assert.equal(page.number, `D-${m}`, 'the number');
    assert.ok(page.issueDate, 'the issue date');
    assert.equal(page.version, 1, 'the version');
    assert.equal(page.hashMatches, true, 'and whether the stored hash matches');
    assert.equal(page.personalData, false, 'with no personal data');
    assert.deepEqual(page.shown, ['documentType', 'number', 'issueDate', 'version', 'hashMatches']);
    const unknown = await verificationPageAsync({ verificationCode: 'no-such-code' });
    assert.equal(unknown.found, false);
  });

  test('AC-DOC-003-02-01', async () => {
    const m = mark();
    const stored = await storedAsync(m);
    // the credentials of the signing service are secret, so no pack may carry them
    for (const key of signingSecretKeyNames()) {
      assert.equal(isDeclaredSecretKey(key), true, `${key} is declared secret`);
    }
    const notConfigured = await signDocumentAsync({ documentRecordId: stored.record.id });
    assert.equal(notConfigured.ok, false, 'with no credential the document is not signed');
    assert.equal(notConfigured.configured, false);
    const before = await signingServiceAsync({});
    assert.equal(before.configured, false);
    const saved = await saveServiceCredentialAsync({
      key: 'doc.signing.apikey', value: `key-${m}`, system: true,
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.credential.value, '********', 'a credential is never shown');
    assert.equal(saved.mayBeInAPack, false);
    const after = await signingServiceAsync({});
    assert.equal(after.configured, true);
    const signed = await signDocumentAsync({ documentRecordId: stored.record.id });
    assert.equal(signed.ok, true);
    assert.ok(signed.signer, 'the signer is stored');
    assert.ok(signed.version.signedOnUtc, 'the time');
    assert.ok(signed.certificateReference, 'and the certificate reference');
    assert.equal(signed.signedVersionIsCurrent, true, 'the signed file becomes the current version');
    const current = await currentVersionAsync(stored.record.id);
    assert.equal(Number(current.id), Number(signed.version.id));
    assert.equal(current.signed, true);
    const audit = await auditTrailAsync({ event: 'AUD-DOC-001' });
    assert.ok(audit.some((a) => a.after?.signer), 'and the signing is audited');
  });

  test('AC-DOC-003-02-02', async () => {
    const m = mark();
    const stored = await storedAsync(m);
    await saveServiceCredentialAsync({
      key: 'doc.signing.apikey', value: `key-${m}`, system: true,
    });
    const checked = await verifySignatureAsync({ versionId: stored.version.id });
    assert.equal(checked.ok, true);
    assert.equal(checked.result, 'valid', 'the result is shown');
    assert.equal(checked.shown, true);
    const version = await repository('DocumentVersion').getByIdAsync(Number(stored.version.id));
    assert.equal(version.signatureResult, 'valid', 'and stored with the document');
    assert.ok(version.signatureCheckedOnUtc);
    const audit = await auditTrailAsync({ event: 'AUD-DOC-001' });
    assert.ok(audit.some((a) => a.after?.signatureResult === 'valid'));
  });

  test('AC-DOC-003-03-01', async () => {
    const m = mark();
    const type = `Watermark${m}`;
    await saveWatermarkRuleAsync({
      documentType: type, state: 'Draft', at: 'render', text: 'DRAFT', system: true,
    });
    await saveWatermarkRuleAsync({
      documentType: type, state: 'Final', at: 'download', text: 'COPY', system: true,
    });
    const template = await saveTemplateAsync({
      code: `wm-${m}`, documentType: type, body: 'a document under review', system: true,
    });
    await activateTemplateAsync({ templateId: template.template.id, system: true });
    const drafted = await generateAsync({ documentType: type, state: 'Draft' });
    assert.equal(drafted.watermark, 'DRAFT', 'DRAFT is applied at render while it is in review');
    const stored = await storedAsync(m, { documentType: type });
    const hashBefore = stored.version.hash;
    const served = await downloadWithWatermarkAsync({
      versionId: stored.version.id, actor: 'staff@example.com',
    });
    assert.equal(served.watermark, 'COPY', 'COPY is applied when staff download a final document');
    assert.ok(served.servedBytes > served.storedBytes, 'the served file carries it');
    assert.equal(served.storedHashUnchanged, true, 'the stored original is unchanged');
    const after = await repository('DocumentVersion').getByIdAsync(Number(stored.version.id));
    assert.equal(after.hash, hashBefore);
    const custody = await auditTrailAsync({ event: 'AUD-DOC-006' });
    assert.ok(custody.some((a) => a.actor === 'staff@example.com'), 'the download is in the custody log');
  });
});

/* ======================================= PRD-DOC-004 ================================== */

describe('PRD-DOC-004 review and the compliance export', () => {
  test('AC-DOC-004-01-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    const compliance = await complianceAsync();
    const stored = await storedAsync(m, { reviewRequired: true });
    assert.equal(stored.record.status, RECORD_STATE.Draft, 'a type that needs review starts as a draft');
    const submitted = await submitForReviewAsync({
      documentRecordId: stored.record.id, customer: admin,
    });
    assert.equal(submitted.ok, true);
    assert.equal(submitted.status, RECORD_STATE.InReview);
    assert.equal(submitted.queue, 'PRD-ADM-006');
    assert.equal(submitted.contract, 'IC-ADM-03');
    assert.ok(submitted.approvalItemId, 'as an approval item of object type Document');
    const item = await repository('ApprovalItem').getByIdAsync(Number(submitted.approvalItemId));
    assert.equal(item.objectType, 'Document');
    const queue = await reviewQueueAsync({});
    assert.ok(queue.some((d) => Number(d.id) === Number(stored.record.id)));
    const decided = await decideAsync({
      itemId: item.id, decision: 'approve', customer: compliance, comment: 'it reads well',
    });
    assert.equal(decided.ok, true, JSON.stringify(decided).slice(0, 200));
    const record = await repository('DocumentRecord').getByIdAsync(Number(stored.record.id));
    assert.equal(record.status, RECORD_STATE.Final, 'the last approval makes it Final');
    const current = await currentVersionAsync(record.id);
    assert.equal(current.locked, true, 'and the Final version is locked');
    const audit = await auditTrailAsync({ event: 'AUD-DOC-002' });
    assert.ok(audit.some((a) => a.after?.step === 'finalised'));
  });

  test('AC-DOC-004-01-02', async () => {
    const m = mark();
    const admin = await adminAsync();
    const compliance = await complianceAsync();
    const stored = await storedAsync(m, { reviewRequired: true });
    const submitted = await submitForReviewAsync({
      documentRecordId: stored.record.id, customer: admin,
    });
    const reason = await repository('ReasonCode').getOneAsync((r) => r.code);
    const decided = await decideAsync({
      itemId: submitted.approvalItemId,
      decision: 'reject',
      customer: compliance,
      reasonCode: reason?.code ?? null,
      comment: 'the signing officer is missing',
    });
    assert.equal(decided.ok, true, JSON.stringify(decided).slice(0, 200));
    const record = await repository('DocumentRecord').getByIdAsync(Number(stored.record.id));
    assert.equal(record.status, RECORD_STATE.Draft, 'it returns to Draft');
    assert.equal(record.rejectionReason, 'the signing officer is missing',
      'with the reason shown to the author');
    const audit = await auditTrailAsync({ event: 'AUD-DOC-002' });
    assert.ok(audit.some((a) => a.after?.step === 'rejected' && a.outcome === 'rejected'),
      'every reviewer action is audited (AUD-DOC-002)');
  });

  test('AC-DOC-004-02-01', async () => {
    const m = mark();
    const compliance = await complianceAsync();
    const buyer = await buyerAsync();
    const stored = await storedAsync(m, {
      customerId: buyer.id, entityType: 'Order', entityId: 8000 + Number(String(m).slice(-3)),
    });
    const denied = await runComplianceExportAsync({
      documentType: `Doc${m}`, customer: buyer,
    });
    assert.equal(denied.denied, true, 'the export permission is needed');
    assert.equal(denied.permission, 'Documents.Core.Export.Create');
    const out = await withSettingsAsync({ 'doc.export.downloadperioddays': 7 }, () => runComplianceExportAsync({ documentType: `Doc${m}`, customer: compliance }));
    assert.equal(out.ok, true);
    assert.equal(out.status, EXPORT_STATE.Ready);
    assert.equal(out.backgroundJob, true);
    assert.equal(out.documents, 1);
    assert.match(out.export.fileName, /\.zip$/, 'a ZIP is produced');
    assert.match(out.packageHash, /^[0-9a-f]{64}$/, 'and its hash is recorded');
    const entry = out.export.manifest[0];
    assert.equal(entry.documentType, `Doc${m}`, 'the manifest carries the metadata per file');
    assert.ok(entry.hash, 'the SHA-256 hash of each file');
    assert.ok(entry.chainOfCustody.length >= 1, 'and the access and change log of each document');
    assert.deepEqual(out.contents, [
      'the current version of each document',
      'a manifest with the metadata per file',
      'the SHA-256 hash of each file',
      'the access and change log of each document',
    ]);
    const audit = await auditTrailAsync({ event: 'AUD-DOC-004' });
    assert.ok(audit.some((a) => Number(a.entityId) === Number(out.export.id)), 'the run is audited');
  });

  test('AC-DOC-004-02-02', async () => {
    const m = mark();
    const compliance = await complianceAsync();
    await storedAsync(m);
    const out = await withSettingsAsync({ 'doc.export.downloadperioddays': 1 }, () => runComplianceExportAsync({ documentType: `Doc${m}`, customer: compliance }));
    assert.equal(out.downloadPeriodStated, true);
    assert.equal(out.setting, 'doc.export.downloadperioddays');
    const downloaded = await downloadExportAsync({ exportId: out.export.id, customer: compliance });
    assert.equal(downloaded.ok, true, 'while the period runs it can be downloaded');
    const row = await repository('ComplianceExport').getByIdAsync(Number(out.export.id));
    await repository('ComplianceExport').updateAsync({
      ...row, expiresOnUtc: new Date(Date.now() - DAY).toISOString(),
    });
    const ran = await runExportExpiryTaskAsync({});
    assert.ok(ran.expired >= 1);
    assert.ok(ran.packagesDeleted >= 1, 'the package is deleted');
    const after = await repository('ComplianceExport').getByIdAsync(Number(out.export.id));
    assert.equal(after.status, EXPORT_STATE.Expired, 'and the export shows Expired');
    assert.equal(after.manifest, null);
    const late = await downloadExportAsync({ exportId: out.export.id, customer: compliance });
    assert.equal(late.ok, false);
    assert.match(late.message, /download period/);
  });
});

/* ======================================= PRD-DOC-005 ================================== */

describe('PRD-DOC-005 document requirements and validation', () => {
  test('AC-DOC-005-01-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    const process = `seller-onboarding-${m}`;
    const denied = await saveRequirementAsync({
      processCode: process, documentType: 'TaxCertificate', customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Documents.Core.Requirements.CreateEditDelete');
    const mandatory = await saveRequirementAsync({
      processCode: process,
      documentType: `TaxCertificate${m}`,
      mandatory: true,
      allowedFormats: ['pdf'],
      maxSizeKb: 2048,
      expiryRequired: true,
      customer: admin,
    });
    assert.equal(mandatory.ok, true);
    assert.equal(mandatory.formatsAndSizesOwnedBy, 'PRD-ADM-008',
      'the formats and the size live in the ADM-008 upload context');
    assert.equal(mandatory.contract, 'IC-ADM-08');
    await saveRequirementAsync({
      processCode: process, documentType: `Optional${m}`, mandatory: false, customer: admin,
    });
    const missing = await checkSubmissionAsync({ processCode: process, attached: [] });
    assert.equal(missing.ok, false, 'a submission without a mandatory document is refused');
    assert.equal(missing.messageKey, 'Doc.DocumentMissing');
    assert.match(missing.message, new RegExp(`TaxCertificate${m}`), 'naming it');
    const complete = await checkSubmissionAsync({
      processCode: process, attached: [{ documentType: `TaxCertificate${m}` }],
    });
    assert.equal(complete.ok, true, 'the optional one is not required');
  });

  test('AC-DOC-005-02-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    const buyer = await buyerAsync();
    const process = `application-${m}`;
    await saveRequirementAsync({
      processCode: process,
      documentType: `Licence${m}`,
      allowedFormats: ['pdf'],
      maxSizeKb: 1,
      expiryRequired: true,
      customer: admin,
    });
    const wrongType = await submitRequirementDocumentAsync({
      processCode: process,
      documentType: `Licence${m}`,
      fileName: `licence-${m}.png`,
      bytes: pngBytes('an image'),
      expiryDate: new Date(Date.now() + 90 * DAY).toISOString(),
      customer: buyer,
    });
    assert.equal(wrongType.ok, false, 'the file type is decided by ADM-008');
    assert.equal(wrongType.messageKey, 'Adm.UploadTypeNotAllowed');
    assert.equal(wrongType.checkedBy, 'PRD-ADM-008');
    const tooLarge = await submitRequirementDocumentAsync({
      processCode: process,
      documentType: `Licence${m}`,
      fileName: `licence-${m}.pdf`,
      bytes: pdfBytes('x'.repeat(4096)),
      expiryDate: new Date(Date.now() + 90 * DAY).toISOString(),
      customer: buyer,
    });
    assert.equal(tooLarge.ok, false, 'and so is the size');
    assert.equal(tooLarge.messageKey, 'Adm.UploadTooLarge');
    const expired = await submitRequirementDocumentAsync({
      processCode: process,
      documentType: `Licence${m}`,
      fileName: `licence-${m}.pdf`,
      bytes: pdfBytes('a licence'),
      expiryDate: new Date(Date.now() - DAY).toISOString(),
      customer: buyer,
    });
    assert.equal(expired.ok, false, 'a document that needs an expiry date is refused when expired');
    assert.equal(expired.messageKey, 'Doc.DocumentExpired');
    assert.equal(expired.status, VALIDATION_STATE.Failed);
    const accepted = await submitRequirementDocumentAsync({
      processCode: process,
      documentType: `Licence${m}`,
      fileName: `licence-${m}.pdf`,
      bytes: pdfBytes('a licence'),
      expiryDate: new Date(Date.now() + 90 * DAY).toISOString(),
      customer: buyer,
    });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.checkedBy, 'PRD-ADM-008');
  });

  test('AC-DOC-005-02-02', async () => {
    const m = mark();
    const admin = await adminAsync();
    const buyer = await buyerAsync();
    const process = `signed-${m}`;
    await saveRequirementAsync({
      processCode: process, documentType: `Signed${m}`, customer: admin,
    });
    await saveServiceCredentialAsync({
      key: 'doc.signing.apikey', value: `key-${m}`, system: true,
    });
    const out = await submitRequirementDocumentAsync({
      processCode: process,
      documentType: `Signed${m}`,
      fileName: `signed-${m}.pdf`,
      bytes: pdfBytes('a signed document'),
      customer: buyer,
    });
    assert.equal(out.ok, true);
    assert.ok(out.signature, 'the signature is validated through the signing service');
    assert.equal(out.signature.result, 'valid');
    const version = await currentVersionAsync(out.document.id);
    assert.equal(version.signatureResult, 'valid', 'and stored with the document');
    // an invalid signature sends the document to manual review
    registerProvider('IC-DOC-04', {
      area: 'test',
      feature: 'PRD-DOC-003',
      name: `a refusing signing service ${m}`,
      fn: async () => ({ ok: false, result: 'invalid', valid: false }),
    });
    const list = providers('IC-DOC-04');
    const refusing = list.pop();
    list.unshift(refusing);
    const invalid = await submitRequirementDocumentAsync({
      processCode: process,
      documentType: `Signed${m}`,
      fileName: `invalid-${m}.pdf`,
      bytes: pdfBytes('an unsigned document'),
      customer: buyer,
    });
    assert.equal(invalid.status, VALIDATION_STATE.NeedsReview, 'an invalid signature goes to review');
    assert.ok(invalid.manualReview.reasons.some((r) => /signature/.test(r)));
    dropProvider('IC-DOC-04', `a refusing signing service ${m}`);
  });

  test('AC-DOC-005-03-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    const buyer = await buyerAsync();
    const process = `ocr-${m}`;
    await saveRequirementAsync({
      processCode: process, documentType: `Identity${m}`, customer: admin,
    });
    // the reading service is PRD-AI-005's, registered on IC-DOC-06; the fields come from the
    // document-service mock behind it, because no source names a reading service
    setMockHealth('Ai.DocumentService', 'healthy');
    assert.equal(providers('IC-DOC-06')[0].feature, 'PRD-AI-005');
    const match = await submitRequirementDocumentAsync({
      processCode: process,
      documentType: `Identity${m}`,
      fileName: `clean-${m}.pdf`,
      bytes: pdfBytes('an identity document'),
      profile: { fullName: 'A Person', documentNumber: 'ID-4457821' },
      customer: buyer,
    });
    assert.equal(match.status, VALIDATION_STATE.Passed);
    assert.ok(match.comparison.every((c) => c.result === 'Match'), 'each field is marked Match');
    assert.deepEqual(match.extractedFields, { fullName: 'A Person', documentNumber: 'ID-4457821' },
      'and the extracted fields are stored');
    // a profile the document does not match, and a field the service read nothing for
    const mixed = await submitRequirementDocumentAsync({
      processCode: process,
      documentType: `Identity${m}`,
      fileName: `other-${m}.pdf`,
      bytes: pdfBytes('another identity document'),
      profile: { fullName: 'Someone Else', dateOfIssue: '2020-01-01' },
      customer: buyer,
    });
    assert.equal(mixed.rejectedForAMismatch, false, 'a mismatch never rejects the document');
    assert.equal(mixed.status, VALIDATION_STATE.NeedsReview, 'it goes to manual review');
    assert.equal(mixed.manualReview.queue, 'PRD-ADM-006');
    const results = mixed.comparison.map((c) => c.result);
    assert.ok(results.includes('Mismatch'), 'with the mismatch');
    assert.ok(results.includes('Unreadable'), 'and the unreadable field');
    assert.equal(mixed.rule, 'BR-DOC-040');
  });

  test('AC-DOC-005-03-02', async () => {
    const m = mark();
    const admin = await adminAsync();
    const buyer = await buyerAsync();
    const compliance = await complianceAsync();
    const process = `no-ocr-${m}`;
    await saveRequirementAsync({
      processCode: process, documentType: `Plain${m}`, allowedFormats: ['pdf'], customer: admin,
    });
    // "the AI pack is not installed": the IC-DOC-06 provider is PRD-AI-005's, so the test takes it
    // out for this one case and puts it back afterwards
    const aiReader = providers('IC-DOC-06')[0] ?? null;
    if (aiReader) dropProvider('IC-DOC-06', aiReader.name);
    assert.equal(providers('IC-DOC-06').length, 0, 'the AI pack is not installed');
    const out = await submitRequirementDocumentAsync({
      processCode: process,
      documentType: `Plain${m}`,
      fileName: `plain-${m}.pdf`,
      bytes: pdfBytes('a plain document'),
      customer: buyer,
    });
    assert.equal(out.ok, true, 'the requirement checks still run');
    assert.equal(out.readingService, 'not installed');
    assert.equal(out.status, VALIDATION_STATE.NeedsReview, 'and it is placed in manual review');
    assert.deepEqual(out.extractedFields, null, 'with no extracted fields');
    assert.ok(out.manualReview.reasons.some((r) => /no reading service/.test(r)));
    const item = await repository('ApprovalItem').getByIdAsync(Number(out.validation.approvalItemId));
    assert.equal(item.objectType, 'DocumentValidation');
    const decided = await decideAsync({
      itemId: item.id, decision: 'approve', customer: compliance, comment: 'it is in order',
    });
    assert.equal(decided.ok, true, JSON.stringify(decided).slice(0, 200));
    const validation = await repository('DocumentValidation')
      .getByIdAsync(Number(out.validation.id));
    assert.equal(validation.status, VALIDATION_STATE.Passed, 'the reviewer records Accepted');
    assert.equal(validation.decidedBy, 'compliance@example.com');
    if (aiReader) registerProvider('IC-DOC-06', aiReader);
  });

  test('AC-DOC-005-01-02', async () => {
    const m = mark();
    const admin = await adminAsync();
    const buyer = await buyerAsync();
    const process = `vault-reuse-${m}`;
    await saveRequirementAsync({
      processCode: process, documentType: `VatCertificate${m}`, expiryRequired: true, customer: admin,
    });
    const uploaded = await uploadToVaultAsync({
      documentType: `VatCertificate${m}`,
      fileName: `vat-${m}.pdf`,
      bytes: pdfBytes('a VAT certificate'),
      expiryDate: new Date(Date.now() + 180 * DAY).toISOString(),
      customer: buyer,
    });
    assert.equal(uploaded.ok, true);
    const wrongOwner = await attachFromVaultAsync({
      processCode: process,
      documentType: `VatCertificate${m}`,
      documentRecordId: uploaded.record.id,
      customer: await adminAsync(),
    });
    assert.equal(wrongOwner.ok, false, 'only the applicant may attach their own vault document');
    const attached = await attachFromVaultAsync({
      processCode: process,
      documentType: `VatCertificate${m}`,
      documentRecordId: uploaded.record.id,
      customer: buyer,
    });
    assert.equal(attached.ok, true);
    assert.equal(attached.satisfiedWithoutUpload, true, 'it satisfies the requirement with no new upload');
    assert.equal(attached.status, VALIDATION_STATE.Passed);
    assert.ok(admin.id);
  });
});

/* ======================================= PRD-DOC-006 ================================== */

describe('PRD-DOC-006 the export document set', () => {
  async function exportOrderAsync(m) {
    const buyer = await buyerAsync();
    const order = await repository('Order').insertAsync({
      orderNumber: `EXP-${m}`,
      customerId: buyer.id,
      customerEmail: buyer.email,
      storeId: 1,
      incoterm: 'FOB',
      incotermNamedPlace: 'Mombasa',
      currencyCode: 'USD',
      total: 5000,
      createdOnUtc: new Date().toISOString(),
    });
    const product = await repository('Product').insertAsync({
      name: `Export tea ${m}`,
      sku: `EXP-${m}`,
      published: true,
      price: 500,
      hsCode: '0902.30',
      countryOfOriginName: 'Kenya',
      dutyNote: 'EAC preferential rate',
    });
    await repository('OrderItem').insertAsync({
      orderId: order.id, productId: product.id, quantity: 10, unitPrice: 500,
    });
    return { order, product };
  }

  test('AC-DOC-006-01-01', async () => {
    const m = mark();
    const admin = await adminAsync();
    const { order } = await exportOrderAsync(m);
    const denied = await generateCommercialInvoiceAsync({
      orderId: order.id, customer: await buyerAsync(),
    });
    assert.equal(denied.denied, true);
    assert.equal(denied.permission, 'Documents.Core.ExportSet.CreateEditDelete');
    const out = await generateCommercialInvoiceAsync({ orderId: order.id, customer: admin });
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 300));
    assert.equal(out.incoterm, 'FOB', 'the Incoterm code');
    assert.equal(out.incotermNamedPlace, 'Mombasa', 'and its named place');
    assert.match(out.incotermFrom, /IC-ORD-07/);
    const line = out.lines[0];
    assert.equal(line.hsCode, '0902.30', 'the HS code of each line');
    assert.equal(line.countryOfOrigin, 'Kenya', 'the country of origin');
    assert.equal(line.dutyNote, 'EAC preferential rate', 'and the duty note');
    assert.equal(out.hsCodesFrom, 'PRD-CAT-015');
    assert.equal(out.label, 'Prototype default - decision DOC-LIB pending');
  });

  test('AC-DOC-006-01-02', async () => {
    const m = mark();
    const admin = await adminAsync();
    const { order } = await exportOrderAsync(m);
    const none = await generatePackingListAsync({ orderId: order.id, customer: admin });
    assert.equal(none.ok, false, 'a packing list needs a shipment');
    const shipment = await repository('Shipment').insertAsync({
      orderId: order.id, trackingNumber: `TRK-${m}`, totalWeight: 120, createdOnUtc: new Date().toISOString(),
    });
    await repository('ShipmentItem').insertAsync({
      shipmentId: shipment.id,
      orderItemId: 1,
      quantity: 10,
      netWeight: 100,
      grossWeight: 120,
      dimensions: '120x80x100',
    });
    const out = await generatePackingListAsync({ orderId: order.id, customer: admin });
    assert.equal(out.ok, true);
    const line = out.packages[0];
    assert.equal(line.quantity, 10, 'the quantities');
    assert.equal(line.netWeight, 100, 'the net weight');
    assert.equal(line.grossWeight, 120, 'the gross weight');
    assert.equal(line.dimensions, '120x80x100', 'and the dimensions where they are recorded');
    assert.equal(out.weightsRecorded, true);
  });

  test('AC-DOC-006-01-03', async () => {
    const m = mark();
    const admin = await adminAsync();
    const { order } = await exportOrderAsync(m);
    const fromTemplate = await certificateOfOriginAsync({ orderId: order.id, customer: admin });
    assert.equal(fromTemplate.ok, true, JSON.stringify(fromTemplate).slice(0, 200));
    assert.equal(fromTemplate.fromClientTemplate, true, 'it is generated from the client template');
    const { order: second } = await exportOrderAsync(`${m}b`);
    const incomplete = await certificateOfOriginAsync({
      orderId: second.id, issuedByAuthority: true, reference: `CO-${m}`, customer: admin,
    });
    assert.equal(incomplete.ok, false, 'an authority certificate carries all three fields');
    const recorded = await certificateOfOriginAsync({
      orderId: second.id,
      issuedByAuthority: true,
      reference: `CO-${m}`,
      issuingBody: 'Kenya Chamber of Commerce',
      issueDate: '2026-11-01',
      scan: { fileName: `co-${m}.pdf`, bytes: pdfBytes('the certificate') },
      customer: admin,
    });
    assert.equal(recorded.ok, true);
    assert.deepEqual(recorded.recorded, {
      reference: `CO-${m}`, issuingBody: 'Kenya Chamber of Commerce', issueDate: '2026-11-01',
    }, 'its number, issuing body and date are recorded');
    assert.equal(recorded.scanAttached, true, 'and the scan is attached');
    assert.equal(recorded.issuedByTheProduct, false);
  });

  test('AC-DOC-006-01-04', async () => {
    const m = mark();
    const admin = await adminAsync();
    const { order } = await exportOrderAsync(m);
    const incomplete = await recordPhytosanitaryAsync({
      orderId: order.id, reference: `PH-${m}`, customer: admin,
    });
    assert.equal(incomplete.ok, false);
    const out = await recordPhytosanitaryAsync({
      orderId: order.id,
      reference: `PH-${m}`,
      issuingAuthority: 'Kenya Plant Health Inspectorate Service',
      issueDate: '2026-11-02',
      scan: { fileName: `ph-${m}.pdf`, bytes: pdfBytes('the certificate') },
      customer: admin,
    });
    assert.equal(out.ok, true);
    assert.equal(out.recorded.reference, `PH-${m}`, 'the reference number');
    assert.equal(out.recorded.issuingAuthority, 'Kenya Plant Health Inspectorate Service',
      'the issuing authority');
    assert.equal(out.recorded.issueDate, '2026-11-02', 'and the issue date');
    assert.equal(out.scanAttached, true, 'with the scan attached');
    assert.equal(out.issuedByTheProduct, false, 'the product does not issue the certificate');
  });

  test('AC-DOC-006-01-05', async () => {
    const m = mark();
    const admin = await adminAsync();
    const { order } = await exportOrderAsync(m);
    const empty = await exportSetAsync({ orderId: order.id });
    assert.equal(empty.complete, false);
    assert.deepEqual(empty.missing, SET_DOCUMENTS, 'every one of the four is missing');
    assert.equal(empty.messageKey, 'Doc.ExportSetIncomplete');
    assert.match(empty.message, /missing/i);
    await generateCommercialInvoiceAsync({ orderId: order.id, customer: admin });
    const partly = await exportSetAsync({ orderId: order.id });
    assert.equal(partly.missing.includes('CommercialInvoice'), false, 'what is produced is shown');
    assert.equal(partly.missing.length, 3);
    assert.match(partly.message, /PackingList/);
  });
});
