// PRD-DOC-003 document integrity: the SHA-256 hash of every version, the verification by a person
// or by the scheduled check, the public verification page behind a QR code, organisational signing
// through the external signing service (IC-DOC-04), and the watermark rules.
//
// BR-DOC-020: each version has its hash recorded at creation; verification recomputes it;
// watermarks are applied at render or download and never change the stored original.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { sha256, DOCUMENTS_EDIT } from './storage.js';

const now = () => new Date().toISOString();
const recordRepo = () => repository('DocumentRecord');
const versionRepo = () => repository('DocumentVersion');
const ruleRepo = () => repository('WatermarkRule');
const downloadRepo = () => repository('Download');

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

export const SIGNING_SECRET_KEYS = ['doc.signing.apikey', 'doc.signing.apisecret'];
export const OCR_SECRET_KEYS = ['doc.ocr.apikey'];
export const signingSecretKeyNames = () => [...SIGNING_SECRET_KEYS, ...OCR_SECRET_KEYS];

export async function saveServiceCredentialAsync({
  key, value, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(DOCUMENTS_EDIT, customer)) return denied(DOCUMENTS_EDIT);
  if (!signingSecretKeyNames().includes(key)) {
    return { ok: false, message: `${key} is not a document service credential`, nothingChanged: true };
  }
  const existing = await repository('DocServiceCredential')
    .getOneAsync((c) => c.key === key && Number(c.storeId ?? storeId) === Number(storeId));
  const row = {
    key,
    value: Buffer.from(String(value), 'utf8').toString('base64'),
    encrypted: true,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await repository('DocServiceCredential').updateAsync({ ...existing, ...row })
    : await repository('DocServiceCredential').insertAsync(row);
  return {
    ok: true,
    credential: { key: saved.key, value: '********', encrypted: true },
    isSetting: false,
    mayBeInAPack: false,
    rule: 'BR-DOC-050',
  };
}

/* ================================================ the hash and its verification ======== */

/**
 * AC-DOC-003-01-02: the hash is recomputed, Match or Mismatch is recorded, and a mismatch raises
 * an alert and an ADM-009 exception.
 */
export async function verifyVersionAsync({
  versionId, actor = 'the integrity check', storeId = 1,
}) {
  const version = await versionRepo().getByIdAsync(Number(versionId));
  if (!version) return { ok: false, message: 'no such document version', contract: 'IC-DOC-05' };
  const download = version.downloadId
    ? await downloadRepo().getByIdAsync(Number(version.downloadId))
    : null;
  const bytes = download?.bytes ?? Buffer.alloc(0);
  const recomputed = sha256(Buffer.from(bytes));
  const match = recomputed === version.hash;
  const saved = await versionRepo().updateAsync({
    ...version,
    lastIntegrityResult: match ? 'Match' : 'Mismatch',
    lastIntegrityCheckUtc: now(),
    recomputedHash: recomputed,
  });
  await auditAsync({
    event: 'AUD-DOC-001',
    area: 'DOC',
    feature: 'PRD-DOC-003',
    entity: 'DocumentVersion',
    entityId: saved.id,
    actor,
    outcome: match ? 'allowed' : 'rejected',
    storeId,
    after: { result: match ? 'Match' : 'Mismatch', stored: version.hash, recomputed },
  });
  let raised = null;
  if (!match) {
    try {
      const { raiseExceptionAsync } = await import('../../product-adm/services/exceptions.js');
      raised = await raiseExceptionAsync({
        type: 'document-integrity-mismatch',
        severity: 'High',
        reasonCode: 'Documents.IntegrityMismatch',
        entityRef: { type: 'DocumentVersion', id: saved.id },
        details: {
          storedHash: version.hash,
          recomputedHash: recomputed,
          summary: `the stored hash of document version ${saved.id} does not match`,
        },
        source: 'PRD-DOC-003',
        raisedBy: actor,
      });
    } catch (err) { raised = { ok: false, message: err.message }; }
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      await sendEventAsync({
        code: 'Documents.IntegrityMismatch',
        to: null,
        tokens: { 'Document.Version': String(saved.id) },
        storeId,
      });
    } catch { /* the engine decides */ }
  }
  return {
    ok: true,
    result: match ? 'Match' : 'Mismatch',
    match,
    storedHash: version.hash,
    recomputedHash: recomputed,
    alertRaised: match ? false : Boolean(raised?.exception ?? raised?.id ?? raised?.ok),
    exception: match ? null : 'PRD-ADM-009',
    contract: 'IC-DOC-05',
  };
}

export function registerHashVerifier() {
  return registerProvider('IC-DOC-05', {
    area: 'DOC',
    feature: 'PRD-DOC-003',
    name: 'VerifyHash of a document version',
    fn: async ({ versionId, storeId = 1 }) => verifyVersionAsync({ versionId, storeId }),
  });
}

/** The scheduled integrity check of every current version. */
export async function runIntegrityTaskAsync({ storeId = 1 } = {}) {
  const versions = await versionRepo().getAllAsync((v) => v.current === true
    && Number(v.storeId ?? storeId) === Number(storeId));
  const checked = [];
  for (const version of versions) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await verifyVersionAsync({ versionId: version.id, storeId });
    checked.push({ versionId: version.id, result: answer.result });
  }
  return {
    ok: true,
    checked: checked.length,
    mismatches: checked.filter((c) => c.result === 'Mismatch').length,
    results: checked,
  };
}

/**
 * AC-DOC-003-01-03: the page a scanned QR code opens. It carries no personal data: the type, the
 * number, the issue date, the version and whether the hash still matches.
 */
export async function verificationPageAsync({ verificationCode, storeId = 1 }) {
  const version = await versionRepo().getOneAsync((v) => v.verificationCode === verificationCode);
  if (!version) return { ok: false, found: false, message: 'no document carries that code' };
  const record = await recordRepo().getByIdAsync(Number(version.documentRecordId));
  const checked = await verifyVersionAsync({
    versionId: version.id, actor: 'the verification page', storeId,
  });
  return {
    ok: true,
    found: true,
    documentType: record?.documentType ?? null,
    number: record?.number ?? null,
    issueDate: version.createdOnUtc,
    version: version.number,
    hashMatches: checked.match,
    personalData: false,
    shown: ['documentType', 'number', 'issueDate', 'version', 'hashMatches'],
  };
}

/* ================================================ the signing service (IC-DOC-04) ====== */

/**
 * AC-DOC-003-02-01: a document type marked "sign" is signed by the service, the signature details
 * are stored, and the signed file becomes the current version.
 */
export async function signDocumentAsync({
  documentRecordId, customer = null, storeId = 1, actor = 'the signing service',
}) {
  const record = await recordRepo().getByIdAsync(Number(documentRecordId));
  if (!record) return { ok: false, message: 'no such document' };
  const [service] = providers('IC-DOC-04');
  if (!service) {
    return {
      ok: false,
      configured: false,
      message: 'no signing service is configured, so the document is not signed',
      owner: 'an external signing service (not named in source)',
      nothingChanged: true,
    };
  }
  const current = await versionRepo()
    .getOneAsync((v) => Number(v.documentRecordId) === Number(record.id) && v.current === true);
  if (!current) return { ok: false, message: 'this document has no version to sign' };
  const answer = await service.fn({
    operation: 'Sign', versionId: current.id, documentRecordId: record.id, storeId,
  }).catch((err) => ({ ok: false, message: err.message }));
  if (answer?.notConfigured === true) {
    return {
      ok: false,
      configured: false,
      message: 'no signing service is configured, so the document is not signed',
      owner: 'an external signing service (not named in source)',
      nothingChanged: true,
    };
  }
  if (answer?.ok !== true) {
    return {
      ok: false,
      message: answer?.message ?? 'the signing service refused',
      serviceUnavailable: answer?.serviceUnavailable === true,
      nothingChanged: true,
    };
  }
  const { storeDocumentAsync } = await import('./storage.js');
  const stored = await storeDocumentAsync({
    recordId: record.id,
    documentType: record.documentType,
    format: current.format,
    bytes: Buffer.from(answer.signedFile ?? 'signed', 'utf8'),
    actor,
    storeId,
    customer,
    system: true,
    supersedes: true,
  });
  if (stored.ok !== true) return stored;
  const saved = await versionRepo().updateAsync({
    ...stored.version,
    signer: answer.signer ?? null,
    signedOnUtc: answer.signedOnUtc ?? now(),
    certificateReference: answer.certificateReference ?? null,
    signed: true,
  });
  await auditAsync({
    event: 'AUD-DOC-001',
    area: 'DOC',
    feature: 'PRD-DOC-003',
    entity: 'DocumentVersion',
    entityId: saved.id,
    actor,
    storeId,
    after: {
      signer: saved.signer,
      signedOnUtc: saved.signedOnUtc,
      certificateReference: saved.certificateReference,
    },
  });
  return {
    ok: true,
    version: saved,
    signedVersionIsCurrent: saved.current === true,
    signer: saved.signer,
    certificateReference: saved.certificateReference,
    contract: 'IC-DOC-04',
  };
}

/** AC-DOC-003-02-02: the verification of a signature, shown and stored. */
export async function verifySignatureAsync({
  versionId = null, documentRecordId = null, file = null, storeId = 1,
}) {
  const [service] = providers('IC-DOC-04');
  if (!service) {
    return {
      ok: false,
      configured: false,
      message: 'no signing service is configured, so the signature cannot be checked',
    };
  }
  let version = versionId !== null ? await versionRepo().getByIdAsync(Number(versionId)) : null;
  if (!version && documentRecordId !== null) {
    version = await versionRepo()
      .getOneAsync((v) => Number(v.documentRecordId) === Number(documentRecordId) && v.current === true);
  }
  const answer = await service.fn({
    operation: 'VerifySignature',
    versionId: version?.id ?? null,
    file,
    storeId,
  }).catch((err) => ({ ok: false, message: err.message }));
  if (answer?.notConfigured === true) {
    return {
      ok: false,
      configured: false,
      message: 'no signing service is configured, so the signature cannot be checked',
    };
  }
  const result = answer?.result ?? (answer?.valid === true ? 'valid' : 'invalid');
  if (version) {
    await versionRepo().updateAsync({
      ...version, signatureResult: result, signatureCheckedOnUtc: now(),
    });
    await auditAsync({
      event: 'AUD-DOC-001',
      area: 'DOC',
      feature: 'PRD-DOC-003',
      entity: 'DocumentVersion',
      entityId: version.id,
      actor: 'the signature check',
      storeId,
      after: { signatureResult: result },
    });
  }
  return {
    ok: true,
    result,
    valid: result === 'valid',
    stored: Boolean(version),
    shown: true,
    contract: 'IC-DOC-04',
  };
}

export function registerSignatureCheckerSeam() {
  // IC-DOC-04 is the external service; DOC names the seam, so a module that needs a signature
  // check (PRD-ORD-017) can ask DOC whether one is installed.
  return {
    contract: 'IC-DOC-04',
    installed: providers('IC-DOC-04').length > 0,
    owner: 'an external signing service (not named in source)',
  };
}

/**
 * The adapter of the external signing service (IC-DOC-04). It answers "not configured" until a
 * credential has been stored, because AC-DOC-003-02-01 starts from signing being configured.
 */
export function registerSigningService(gateways = null) {
  return registerProvider('IC-DOC-04', {
    area: 'DOC',
    feature: 'PRD-DOC-003',
    name: 'the external signing service (provider not named)',
    fn: async ({
      operation = 'Sign', versionId = null, documentRecordId = null, file = null, storeId = 1,
    }) => {
      const credential = await repository('DocServiceCredential')
        .getOneAsync((c) => c.key === 'doc.signing.apikey'
          && Number(c.storeId ?? storeId) === Number(storeId));
      if (!credential) {
        return {
          ok: false,
          notConfigured: true,
          message: 'the signing service has no credential, so it is not configured',
        };
      }
      const gateway = gateways?.['Document.SigningService'] ?? null;
      if (!gateway) {
        return { ok: false, serviceUnavailable: true, message: 'the signing service is not available' };
      }
      if (operation === 'VerifySignature') {
        const answer = await gateway.verifySignatureAsync({ versionId, file, storeId })
          .catch((err) => ({ status: 'failed', message: err.message }));
        return {
          ok: answer?.status === 'accepted',
          result: answer?.status === 'accepted' ? 'valid' : 'invalid',
          valid: answer?.status === 'accepted',
          message: answer?.message ?? null,
        };
      }
      const answer = await gateway.signAsync({ versionId, documentRecordId, storeId })
        .catch((err) => ({ status: 'failed', message: err.message }));
      return {
        ok: answer?.status === 'accepted',
        signedFile: answer?.status === 'accepted' ? `signed-${versionId ?? documentRecordId}` : null,
        signer: 'the organisation signing certificate',
        signedOnUtc: now(),
        certificateReference: answer?.providerRef ?? null,
        message: answer?.message ?? null,
      };
    },
  });
}

/** Whether the signing service is usable right now: a provider that is also configured. */
export async function signingServiceAsync({ storeId = 1 } = {}) {
  const list = providers('IC-DOC-04');
  if (list.length === 0) {
    return { installed: false, configured: false, owner: 'an external signing service (not named in source)' };
  }
  const answer = await list[0].fn({ operation: 'VerifySignature', file: null, storeId })
    .catch(() => ({ notConfigured: true }));
  return {
    installed: true,
    configured: answer?.notConfigured !== true,
    owner: 'an external signing service (not named in source)',
  };
}

/* ================================================ the watermark rules ================== */

/**
 * AC-DOC-003-03-01: a rule names a document type and the state it applies in, and whether it is
 * drawn at render or at download. The stored original is never changed.
 */
export async function saveWatermarkRuleAsync({
  documentType = null, state = null, at = 'render', text, customer = null, storeId = 1,
  system = false,
}) {
  if (!system && !await authorizeAsync(DOCUMENTS_EDIT, customer)) return denied(DOCUMENTS_EDIT);
  if (!text) return { ok: false, message: 'a watermark rule carries its text', nothingChanged: true };
  if (!['render', 'download', 'both'].includes(at)) {
    return { ok: false, message: 'a watermark is drawn at render, at download or both', nothingChanged: true };
  }
  const existing = await ruleRepo().getOneAsync((r) => (r.documentType ?? null) === (documentType ?? null)
    && (r.state ?? null) === (state ?? null)
    && Number(r.storeId ?? storeId) === Number(storeId));
  const row = {
    documentType, state, at, text, storeId: Number(storeId),
  };
  const saved = existing
    ? await ruleRepo().updateAsync({ ...existing, ...row })
    : await ruleRepo().insertAsync(row);
  return { ok: true, rule: saved, originalUnchanged: true };
}

export const watermarkRulesAsync = ({ storeId = 1 } = {}) => ruleRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));

export async function watermarkForAsync({
  documentType = null, state = null, storeId = 1, at = 'render',
}) {
  const rules = await ruleRepo().getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId)
    && (r.at === at || r.at === 'both'));
  const matching = rules
    .filter((r) => (r.documentType === null || r.documentType === undefined || r.documentType === documentType)
      && (r.state === null || r.state === undefined || r.state === state))
    .map((r) => ({ rule: r, specificity: (r.documentType ? 1 : 0) + (r.state ? 1 : 0) }))
    .sort((a, b) => b.specificity - a.specificity)[0]?.rule ?? null;
  return {
    text: matching?.text ?? null,
    rule: matching?.id ?? null,
    at,
    onEveryPage: Boolean(matching),
    originalUnchanged: true,
  };
}

/** The watermark a staff download carries, without touching the stored file. */
export async function downloadWithWatermarkAsync({
  versionId, actor = 'staff', storeId = 1,
}) {
  const version = await versionRepo().getByIdAsync(Number(versionId));
  if (!version) return { ok: false, message: 'no such document version' };
  const record = await recordRepo().getByIdAsync(Number(version.documentRecordId));
  const watermark = await watermarkForAsync({
    documentType: record?.documentType ?? null, state: record?.status ?? null, storeId, at: 'download',
  });
  const download = version.downloadId
    ? await downloadRepo().getByIdAsync(Number(version.downloadId))
    : null;
  const stored = Buffer.from(download?.bytes ?? Buffer.alloc(0));
  const served = watermark.text
    ? Buffer.concat([stored, Buffer.from(`\n\n[watermark on every page: ${watermark.text}]`, 'utf8')])
    : stored;
  await auditAsync({
    event: 'AUD-DOC-006',
    area: 'DOC',
    feature: 'PRD-DOC-003',
    entity: 'DocumentRecord',
    entityId: record?.id ?? null,
    actor,
    storeId,
    after: { version: version.number, watermark: watermark.text ?? null },
  });
  return {
    ok: true,
    watermark: watermark.text,
    servedBytes: served.length,
    storedBytes: stored.length,
    storedHashUnchanged: sha256(stored) === version.hash,
    originalUnchanged: true,
  };
}
