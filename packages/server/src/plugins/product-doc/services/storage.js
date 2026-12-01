// PRD-DOC-002 document storage: the DocumentRecord and its versions, the search, the text in the
// content, the retention class through PLT-020 (IC-PLT-08), the legal holds (SM-DOC-02) and the
// customer and seller document vault.
//
// BR-DOC-011: the binary of a version is a native Download row; DocumentRecord and DocumentVersion
// hold the metadata, and a customer or vendor can open only their own documents - which is a rule
// provider on the one SEC-002 download filter (IC-SEC-05), never a filter of DOC's own.
// BR-DOC-010: a document under legal hold cannot be deleted by anyone, and retention skips it.
// BR-DOC-060: every upload is checked by ADM-008 under a context DOC registers (IC-ADM-08).

import { createHash, randomUUID } from 'node:crypto';
import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider } from '../../../core/providers.js';
import { checkUploadAsync, registerUploadContextAsync } from '../../product-adm/services/uploads.js';

const now = () => new Date().toISOString();
const recordRepo = () => repository('DocumentRecord');
const versionRepo = () => repository('DocumentVersion');
const holdRepo = () => repository('LegalHold');
const downloadRepo = () => repository('Download');

export const DOCUMENTS_VIEW = 'Documents.Core.Documents.View';
export const DOCUMENTS_EDIT = 'Documents.Core.Documents.CreateEditDelete';
export const LEGAL_HOLD_EDIT = 'Documents.Core.LegalHold.CreateEditDelete';

/** SM-DOC-01 */
export const RECORD_STATE = {
  Draft: 'Draft', InReview: 'InReview', Final: 'Final', Disposed: 'Disposed',
};
/** SM-DOC-02 */
export const HOLD_STATE = { Active: 'Active', Released: 'Released' };

export const VAULT_CONTEXT = 'doc-document-vault';
export const REPOSITORY_CONTEXT = 'doc-repository-upload';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** The text a PDF, DOCX or text document carries, for the content search (AC-DOC-002-02-02). */
function extractText({ bytes, format, fileName = null }) {
  const extension = String(fileName ?? '').split('.').pop()?.toLowerCase() ?? null;
  const searchable = ['PDF', 'DOCX', 'HTML', 'TXT'].includes(String(format ?? '').toUpperCase())
    || ['pdf', 'docx', 'htm', 'html', 'txt', 'csv'].includes(extension);
  if (!searchable) {
    return {
      text: null,
      extracted: false,
      reason: 'a scanned image is searchable only after OCR (PRD-DOC-005 through IC-DOC-06)',
    };
  }
  return { text: Buffer.from(bytes).toString('utf8'), extracted: true };
}

/* ================================================ IC-DOC-03 Store ====================== */

/**
 * AC-DOC-002-01-01: the record and its first version, with the binary as a native Download and
 * the SHA-256 hash of the version. AC-DOC-002-01-02: a later save adds a version and that version
 * becomes the current one.
 */
export async function storeDocumentAsync({
  recordId = null, documentType, number = null, language = null, customerId = null,
  vendorId = null, entityType = null, entityId = null, retentionClass = null,
  reviewRequired = false, aiGenerated = false, owner = 'PRD-DOC-002', actor = 'the system',
  format = 'PDF', bytes = Buffer.alloc(0), fileName = null, templateCode = null,
  uploadContext = null, antivirus = null, expiryDate = null, storeId = 1, customer = null,
  system = false, supersedes = null,
}) {
  if (!system && !await authorizeAsync(DOCUMENTS_EDIT, customer)) return denied(DOCUMENTS_EDIT);
  // BR-DOC-060: an upload is checked by ADM-008 first, and DOC keeps no type or size check
  if (uploadContext !== null) {
    const check = await checkUploadAsync({
      contextCode: uploadContext,
      fileName: fileName ?? `document.${String(format).toLowerCase()}`,
      bytes: Buffer.from(bytes),
      antivirus,
      actor: customer?.email ?? actor,
    });
    if (check.ok !== true) {
      return {
        ...check, stored: false, checkedBy: 'PRD-ADM-008', contract: 'IC-ADM-08',
      };
    }
  }
  const existing = recordId !== null ? await recordRepo().getByIdAsync(Number(recordId)) : null;
  if (recordId !== null && !existing) return { ok: false, message: 'no such document' };
  if (existing && existing.status === RECORD_STATE.Final && supersedes !== true) {
    // BR-DOC-030: a Final version is never edited, only superseded by a new version
    // (a new version is exactly how it is superseded, so this is a note, not a refusal)
    supersedes = true;
  }
  const record = existing ?? await recordRepo().insertAsync({
    documentType,
    number,
    language,
    customerId: customerId === null ? null : Number(customerId),
    vendorId: vendorId === null ? null : Number(vendorId),
    entityType,
    entityId: entityId === null ? null : Number(entityId),
    retentionClass,
    reviewRequired: reviewRequired === true,
    aiGenerated: aiGenerated === true,
    status: reviewRequired === true ? RECORD_STATE.Draft : RECORD_STATE.Final,
    owner,
    templateCode,
    expiryDate,
    createdBy: customer?.email ?? actor,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  const buffer = Buffer.from(bytes);
  const download = await downloadRepo().insertAsync({
    downloadGuid: randomUUID(),
    useDownloadUrl: false,
    contentType: format === 'PDF' ? 'application/pdf' : 'application/octet-stream',
    filename: fileName ?? `${documentType}-${record.id}`,
    extension: `.${String(format).toLowerCase()}`,
    bytesLength: buffer.length,
    bytes: buffer,
  });
  const siblings = await versionRepo()
    .getAllAsync((v) => Number(v.documentRecordId) === Number(record.id));
  const hash = sha256(buffer);
  const extracted = extractText({ bytes: buffer, format, fileName });
  for (const older of siblings.filter((v) => v.current === true)) {
    // eslint-disable-next-line no-await-in-loop
    await versionRepo().updateAsync({ ...older, current: false, supersededOnUtc: now() });
  }
  const version = await versionRepo().insertAsync({
    documentRecordId: record.id,
    number: siblings.length + 1,
    downloadId: download.id,
    downloadGuid: download.downloadGuid,
    format,
    hash,
    hashAlgorithm: 'SHA-256',
    extractedText: extracted.text,
    textExtracted: extracted.extracted,
    verificationCode: randomUUID(),
    current: true,
    createdBy: customer?.email ?? actor,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  // AC-DOC-003-01-01: the hash is written to the audit trail as the version is stored
  await auditAsync({
    event: 'AUD-DOC-001',
    area: 'DOC',
    feature: 'PRD-DOC-003',
    entity: 'DocumentVersion',
    entityId: version.id,
    actor: customer?.email ?? actor,
    storeId,
    after: { hash, algorithm: 'SHA-256', version: version.number },
  });
  return {
    ok: true,
    record,
    version,
    versionNumber: version.number,
    isNewVersion: Boolean(existing),
    earlierVersionsKept: siblings.length,
    hash,
    download: { id: download.id, guid: download.downloadGuid },
    textExtracted: extracted.extracted,
    textNote: extracted.reason ?? null,
    status: record.status,
    stateMachine: 'SM-DOC-01',
    contract: 'IC-DOC-03',
  };
}

/** The generated bytes replace the placeholder of a version made before the layout was known. */
export async function replaceVersionContentAsync({
  versionId, bytes, format = 'PDF', actor = 'the system',
}) {
  const version = await versionRepo().getByIdAsync(Number(versionId));
  if (!version) return { ok: false, message: 'no such version' };
  const buffer = Buffer.from(bytes);
  const download = await downloadRepo().getByIdAsync(Number(version.downloadId));
  if (download) {
    await downloadRepo().updateAsync({ ...download, bytes: buffer, bytesLength: buffer.length });
  }
  const hash = sha256(buffer);
  const extracted = extractText({ bytes: buffer, format });
  const saved = await versionRepo().updateAsync({
    ...version,
    hash,
    format,
    extractedText: extracted.text,
    textExtracted: extracted.extracted,
  });
  await auditAsync({
    event: 'AUD-DOC-001',
    area: 'DOC',
    feature: 'PRD-DOC-003',
    entity: 'DocumentVersion',
    entityId: saved.id,
    actor,
    after: { hash, algorithm: 'SHA-256', version: saved.number },
  });
  return { ok: true, version: saved, hash };
}

export const documentsAsync = ({ storeId = 1, customerId = null, vendorId = null } = {}) => recordRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId)
    && (customerId === null || Number(r.customerId ?? -1) === Number(customerId))
    && (vendorId === null || Number(r.vendorId ?? -1) === Number(vendorId)));

export const versionsAsync = (recordId) => versionRepo()
  .getAllAsync((v) => Number(v.documentRecordId) === Number(recordId));

export const currentVersionAsync = (recordId) => versionRepo()
  .getOneAsync((v) => Number(v.documentRecordId) === Number(recordId) && v.current === true);

/**
 * AC-DOC-002-02-01 and 02-02: the search of the repository, by metadata and by a word in the
 * content of what was extracted.
 */
export async function searchDocumentsAsync({
  documentType = null, number = null, ownerEmail = null, customerId = null, vendorId = null,
  entityType = null, entityId = null, language = null, dateFrom = null, dateTo = null,
  contentText = null, status = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(DOCUMENTS_VIEW, customer)) return denied(DOCUMENTS_VIEW);
  let rows = await recordRepo()
    .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));
  const filters = {};
  const keep = (name, value, fn) => {
    if (value === null || value === undefined || value === '') return;
    filters[name] = value;
    rows = rows.filter(fn);
  };
  keep('documentType', documentType, (r) => r.documentType === documentType);
  keep('number', number, (r) => String(r.number ?? '').includes(String(number)));
  keep('customerId', customerId, (r) => Number(r.customerId ?? -1) === Number(customerId));
  keep('vendorId', vendorId, (r) => Number(r.vendorId ?? -1) === Number(vendorId));
  keep('entityType', entityType, (r) => r.entityType === entityType);
  keep('entityId', entityId, (r) => Number(r.entityId ?? -1) === Number(entityId));
  keep('language', language, (r) => r.language === language);
  keep('status', status, (r) => r.status === status);
  keep('dateFrom', dateFrom, (r) => String(r.createdOnUtc ?? '') >= String(dateFrom));
  keep('dateTo', dateTo, (r) => String(r.createdOnUtc ?? '').slice(0, 10) <= String(dateTo).slice(0, 10));
  if (ownerEmail) {
    filters.ownerEmail = ownerEmail;
    const matching = [];
    for (const record of rows) {
      // eslint-disable-next-line no-await-in-loop
      const person = record.customerId
        ? await repository('Customer').getByIdAsync(Number(record.customerId))
        : null;
      // eslint-disable-next-line no-await-in-loop
      const vendor = record.vendorId
        ? await repository('Vendor').getByIdAsync(Number(record.vendorId))
        : null;
      const haystack = [person?.email, vendor?.name, record.createdBy].filter(Boolean).join(' ').toLowerCase();
      if (haystack.includes(String(ownerEmail).toLowerCase())) matching.push(record);
    }
    rows = matching;
  }
  let contentOnly = null;
  if (contentText) {
    filters.contentText = contentText;
    const matching = [];
    const skipped = [];
    for (const record of rows) {
      // eslint-disable-next-line no-await-in-loop
      const versions = await versionsAsync(record.id);
      const hit = versions.some((v) => String(v.extractedText ?? '').toLowerCase()
        .includes(String(contentText).toLowerCase()));
      if (hit) matching.push(record);
      else if (versions.some((v) => v.textExtracted !== true)) skipped.push(record.id);
    }
    contentOnly = {
      searchedInText: true,
      notSearchable: skipped,
      note: 'a scanned image is searchable only after OCR (PRD-DOC-005, PRD-AI-005)',
    };
    rows = matching;
  }
  const withCurrent = [];
  for (const record of rows) {
    // eslint-disable-next-line no-await-in-loop
    const current = await currentVersionAsync(record.id);
    withCurrent.push({
      ...record,
      currentVersion: current
        ? {
          number: current.number, format: current.format, hash: current.hash, createdOnUtc: current.createdOnUtc,
        }
        : null,
    });
  }
  return {
    ok: true,
    documents: withCurrent,
    count: withCurrent.length,
    filters,
    content: contentOnly,
    searchable: ['documentType', 'number', 'ownerEmail', 'entityType', 'entityId', 'language', 'dateFrom', 'dateTo', 'contentText'],
  };
}

/* ================================================ the legal holds (SM-DOC-02) ========== */

/**
 * AC-DOC-002-04-01: a hold on one document, on everything of an entity, or on a document type.
 */
export async function placeLegalHoldAsync({
  scope = 'document', documentRecordId = null, entityType = null, entityId = null,
  documentType = null, reason, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(LEGAL_HOLD_EDIT, customer)) return denied(LEGAL_HOLD_EDIT);
  if (!reason) return { ok: false, message: 'a legal hold carries a reason', nothingChanged: true };
  if (!['document', 'entity', 'type'].includes(scope)) {
    return { ok: false, message: 'a hold covers a document, an entity or a document type', nothingChanged: true };
  }
  const hold = await holdRepo().insertAsync({
    scope,
    documentRecordId: documentRecordId === null ? null : Number(documentRecordId),
    entityType,
    entityId: entityId === null ? null : Number(entityId),
    documentType,
    reason,
    status: HOLD_STATE.Active,
    placedBy: customer?.email ?? null,
    placedOnUtc: now(),
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-DOC-003',
    area: 'DOC',
    feature: 'PRD-DOC-002',
    entity: 'LegalHold',
    entityId: hold.id,
    actor: customer?.email ?? null,
    storeId,
    after: { scope, reason, documentType, entityType, entityId },
  });
  return {
    ok: true, hold, status: HOLD_STATE.Active, stateMachine: 'SM-DOC-02', rule: 'BR-DOC-010',
  };
}

export async function releaseLegalHoldAsync({ holdId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(LEGAL_HOLD_EDIT, customer)) return denied(LEGAL_HOLD_EDIT);
  const hold = await holdRepo().getByIdAsync(Number(holdId));
  if (!hold) return { ok: false, message: 'no such legal hold' };
  if (hold.status !== HOLD_STATE.Active) {
    return { ok: false, message: 'this hold is already released', nothingChanged: true };
  }
  const saved = await holdRepo().updateAsync({
    ...hold, status: HOLD_STATE.Released, releasedBy: customer?.email ?? null, releasedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-DOC-003',
    area: 'DOC',
    feature: 'PRD-DOC-002',
    entity: 'LegalHold',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: { status: HOLD_STATE.Active },
    after: { status: HOLD_STATE.Released },
  });
  return {
    ok: true, hold: saved, status: HOLD_STATE.Released, normalRetentionResumes: true,
  };
}

export const legalHoldsAsync = ({ storeId = 1, status = null } = {}) => holdRepo()
  .getAllAsync((h) => Number(h.storeId ?? storeId) === Number(storeId)
    && (status === null || h.status === status));

/** BR-DOC-010: whether anything holds this document. */
export async function heldByAsync(record) {
  if (!record) return null;
  const holds = await holdRepo().getAllAsync((h) => h.status === HOLD_STATE.Active);
  return holds.find((h) => (h.scope === 'document' && Number(h.documentRecordId) === Number(record.id))
    || (h.scope === 'entity' && h.entityType === record.entityType
      && Number(h.entityId ?? -1) === Number(record.entityId ?? -2))
    || (h.scope === 'type' && h.documentType === record.documentType)) ?? null;
}

/** AC-DOC-002-04-01: deletion is refused while a hold is active. */
export async function deleteDocumentAsync({ documentRecordId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(DOCUMENTS_EDIT, customer)) return denied(DOCUMENTS_EDIT);
  const record = await recordRepo().getByIdAsync(Number(documentRecordId));
  if (!record) return { ok: false, message: 'no such document' };
  const hold = await heldByAsync(record);
  if (hold) {
    await auditAsync({
      event: 'AUD-DOC-003',
      area: 'DOC',
      feature: 'PRD-DOC-002',
      entity: 'DocumentRecord',
      entityId: record.id,
      actor: customer?.email ?? null,
      outcome: 'rejected',
      storeId,
      after: { refused: 'legal hold', holdId: hold.id, scope: hold.scope },
    });
    return {
      ok: false,
      messageKey: 'Doc.LegalHoldActive',
      message: resource('Doc.LegalHoldActive'),
      hold: { id: hold.id, scope: hold.scope, reason: hold.reason },
      nothingChanged: true,
      rule: 'BR-DOC-010',
    };
  }
  const versions = await versionsAsync(record.id);
  for (const version of versions) {
    // eslint-disable-next-line no-await-in-loop
    if (version.downloadId) await downloadRepo().deleteAsync(Number(version.downloadId));
    // eslint-disable-next-line no-await-in-loop
    await versionRepo().deleteAsync(Number(version.id));
  }
  const saved = await recordRepo().updateAsync({
    ...record, status: RECORD_STATE.Disposed, disposedOnUtc: now(),
  });
  return {
    ok: true, document: saved, status: RECORD_STATE.Disposed, versionsRemoved: versions.length,
  };
}

/* ================================ the retention class through PLT-020 (IC-PLT-08) ====== */

/**
 * AC-DOC-002-03-01: a document type's retention class is a PLT-020 record type, and the hold check
 * of that record type is the legal hold.
 */
export function registerRetentionRecordTypes() {
  return registerProvider('IC-PLT-08', {
    area: 'DOC',
    feature: 'PRD-DOC-002',
    name: 'the retention classes of the document types',
    fn: async () => {
      const types = [...new Set((await recordRepo().getAllAsync(() => true))
        .map((r) => r.retentionClass).filter(Boolean))];
      return [
        {
          // the code PRD-PLT-020 already knew, now with the real entity and hold check
          code: 'doc.documents',
          owningModule: 'Product.DOC',
          entity: 'DocumentRecord',
          dateField: 'createdOnUtc',
          allowedActions: ['Archive', 'Anonymise', 'Delete'],
          personalData: true,
          holdCheck: async (row) => {
            const hold = await heldByAsync(row);
            return hold ? { held: true, reason: hold.reason, holdId: hold.id } : { held: false };
          },
          holdCheckName: 'the DOC-002 legal hold (BR-DOC-010)',
          note: `the retention classes in use: ${types.length > 0 ? types.join(', ') : 'none yet'}`,
        },
      ];
    },
  });
}

/* ======================================= the document vault (AC-DOC-002-05-01) ========= */

/** BR-DOC-060: the upload contexts DOC registers with ADM-008. */
export async function registerUploadContextsAsync() {
  const registered = [];
  registered.push(await registerUploadContextAsync({
    code: VAULT_CONTEXT,
    owningFeature: 'PRD-DOC-002',
    coveredActions: ['Doc/Vault/Upload'],
    ownEndpoint: true,
    allowedExtensions: ['pdf', 'png', 'jpg', 'jpeg', 'docx'],
    maxSizeKb: 8192,
    scanEnabled: true,
    failMode: 'reject',
  }));
  registered.push(await registerUploadContextAsync({
    code: REPOSITORY_CONTEXT,
    owningFeature: 'PRD-DOC-002',
    coveredActions: ['Doc/Repository/Upload'],
    ownEndpoint: true,
    allowedExtensions: ['pdf', 'png', 'jpg', 'jpeg', 'docx', 'xlsx', 'txt'],
    maxSizeKb: 16384,
    scanEnabled: true,
    failMode: 'reject',
  }));
  return { registered: registered.length, contexts: [VAULT_CONTEXT, REPOSITORY_CONTEXT] };
}

export async function uploadToVaultAsync({
  documentType, fileName, bytes = Buffer.alloc(0), expiryDate = null, customer = null,
  vendorId = null, antivirus = null, storeId = 1,
}) {
  if (!customer?.id && !vendorId) {
    return { ok: false, message: 'a vault document belongs to a buyer or a seller' };
  }
  const stored = await storeDocumentAsync({
    documentType,
    language: null,
    customerId: customer?.id ?? null,
    vendorId: vendorId ?? customer?.vendorId ?? null,
    entityType: 'Vault',
    retentionClass: 'document-vault',
    owner: 'PRD-DOC-002',
    actor: customer?.email ?? 'the vault',
    format: String(fileName ?? '').split('.').pop()?.toUpperCase() ?? 'PDF',
    bytes,
    fileName,
    uploadContext: VAULT_CONTEXT,
    antivirus,
    expiryDate,
    storeId,
    customer,
    system: true,
  });
  if (stored.ok !== true) return stored;
  return {
    ...stored,
    inVault: true,
    checkedBy: 'PRD-ADM-008',
    context: VAULT_CONTEXT,
    reusableWithoutUploadingAgain: true,
    openableByOthers: false,
  };
}

export const vaultAsync = ({ customerId = null, vendorId = null, storeId = 1 }) => recordRepo()
  .getAllAsync((r) => r.entityType === 'Vault'
    && Number(r.storeId ?? storeId) === Number(storeId)
    && ((customerId !== null && Number(r.customerId ?? -1) === Number(customerId))
      || (vendorId !== null && Number(r.vendorId ?? -1) === Number(vendorId))));

/** AC-DOC-002-05-02: a vault document whose expiry date has passed is marked expired. */
export async function runVaultExpiryTaskAsync({ storeId = 1, at = null } = {}) {
  const when = at ? new Date(at) : new Date();
  const expired = [];
  for (const record of await recordRepo().getAllAsync((r) => r.entityType === 'Vault'
    && r.expiryDate && r.expired !== true
    && Number(r.storeId ?? storeId) === Number(storeId))) {
    if (new Date(record.expiryDate) >= when) continue;
    // eslint-disable-next-line no-await-in-loop
    const saved = await recordRepo().updateAsync({ ...record, expired: true, expiredOnUtc: now() });
    expired.push(saved.id);
  }
  return {
    ok: true,
    expired: expired.length,
    documents: expired,
    acceptedByRequirements: false,
  };
}

/**
 * BR-DOC-011 and decision SINGLE-FILTER: the ownership rule on the one SEC-002 download filter.
 * A customer or vendor may open only their own document, also through the native download route.
 */
export function registerDownloadRule() {
  return registerProvider('IC-SEC-05', {
    area: 'DOC',
    feature: 'PRD-DOC-002',
    name: 'a document of the repository or a vault',
    fn: async ({ downloadGuid, requester = null, area = 'storefront' }) => {
      const version = await versionRepo().getOneAsync((v) => v.downloadGuid === downloadGuid);
      if (!version) return { claimed: false };
      const record = await recordRepo().getByIdAsync(Number(version.documentRecordId));
      if (!record) return { claimed: false };
      const staff = requester ? await authorizeAsync(DOCUMENTS_VIEW, requester) : false;
      if (staff) {
        // AUD-DOC-006: the chain of custody of a staff download
        await auditAsync({
          event: 'AUD-DOC-006',
          area: 'DOC',
          feature: 'PRD-DOC-002',
          entity: 'DocumentRecord',
          entityId: record.id,
          actor: requester.email,
          storeId: record.storeId ?? 1,
          after: { version: version.number, surface: area },
        });
        return { claimed: true, decision: 'Allow', reason: 'a staff user holding Documents.Core.Documents.View' };
      }
      const ownCustomer = requester?.id && Number(record.customerId ?? -1) === Number(requester.id);
      const ownVendor = requester?.vendorId && Number(record.vendorId ?? -1) === Number(requester.vendorId);
      if (ownCustomer || ownVendor) {
        return { claimed: true, decision: 'Allow', reason: 'the document belongs to this owner' };
      }
      return {
        claimed: true,
        decision: 'Deny',
        reason: 'the document belongs to another owner',
      };
    },
  });
}
