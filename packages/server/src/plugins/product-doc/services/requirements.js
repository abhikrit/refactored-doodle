// PRD-DOC-005 document requirements and validation: the requirement set of a process, the upload
// that ADM-008 checks (IC-ADM-08), the OCR fields of an optional provider (IC-DOC-06), the
// signature validation (IC-DOC-04), and the vault document that satisfies a requirement without
// a new upload.
//
// BR-DOC-040: an automatic check never rejects a document for a mismatch or an unreadable field;
// such a document goes to manual review (PRD-ADM-006). OCR fields are suggestions, and a staff
// member decides.
// BR-DOC-060: DOC keeps no type or size check of its own: each requirement has its own ADM-008
// upload context.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';
import { registerUploadContextAsync } from '../../product-adm/services/uploads.js';
import { submitAsync, registerApprovalCallbacks } from '../../product-adm/services/approvals.js';
import { storeDocumentAsync, vaultAsync, RECORD_STATE } from './storage.js';
import { verifySignatureAsync } from './integrity.js';

const now = () => new Date().toISOString();
const requirementRepo = () => repository('DocumentRequirement');
const validationRepo = () => repository('DocumentValidation');
const recordRepo = () => repository('DocumentRecord');

export const REQUIREMENTS_EDIT = 'Documents.Core.Requirements.CreateEditDelete';

/** SM-DOC-04 */
export const VALIDATION_STATE = {
  Validating: 'Validating', Passed: 'Passed', NeedsReview: 'NeedsReview', Failed: 'Failed',
};

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

const contextCodeFor = (processCode, documentType) => `doc-requirement-${String(processCode).toLowerCase()}-${String(documentType).toLowerCase()}`;

/**
 * AC-DOC-005-01-01: the requirement set of a process. The allowed formats and the maximum size
 * live in the ADM-008 upload context of the requirement, which is registered as it is saved.
 */
export async function saveRequirementAsync({
  processCode, documentType, mandatory = true, allowedFormats = ['pdf'], maxSizeKb = 4096,
  expiryRequired = false, fields = [], customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(REQUIREMENTS_EDIT, customer)) return denied(REQUIREMENTS_EDIT);
  if (!processCode || !documentType) {
    return { ok: false, message: 'a requirement names its process and its document type', nothingChanged: true };
  }
  const contextCode = contextCodeFor(processCode, documentType);
  await registerUploadContextAsync({
    code: contextCode,
    owningFeature: 'PRD-DOC-005',
    coveredActions: [`Doc/Requirement/${processCode}/${documentType}`],
    ownEndpoint: true,
    allowedExtensions: allowedFormats.map((f) => String(f).toLowerCase().replace(/^\./, '')),
    maxSizeKb: Number(maxSizeKb),
    scanEnabled: true,
    failMode: 'reject',
  });
  const existing = await requirementRepo().getOneAsync((r) => r.processCode === processCode
    && r.documentType === documentType
    && Number(r.storeId ?? storeId) === Number(storeId));
  const row = {
    processCode,
    documentType,
    mandatory: mandatory === true,
    allowedFormats,
    maxSizeKb: Number(maxSizeKb),
    expiryRequired: expiryRequired === true,
    fields,
    uploadContext: contextCode,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await requirementRepo().updateAsync({ ...existing, ...row })
    : await requirementRepo().insertAsync(row);
  return {
    ok: true,
    requirement: saved,
    uploadContext: contextCode,
    formatsAndSizesOwnedBy: 'PRD-ADM-008',
    contract: 'IC-ADM-08',
  };
}

export const requirementsAsync = ({ processCode = null, storeId = 1 } = {}) => requirementRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId)
    && (processCode === null || r.processCode === processCode));

/**
 * AC-DOC-005-01-01: a submission without a mandatory document is refused, naming it.
 */
export async function checkSubmissionAsync({
  processCode, attached = [], storeId = 1,
}) {
  const required = (await requirementsAsync({ processCode, storeId }))
    .filter((r) => r.mandatory === true);
  const present = new Set(attached.map((a) => a.documentType ?? a));
  const missing = required.filter((r) => !present.has(r.documentType)).map((r) => r.documentType);
  if (missing.length > 0) {
    return {
      ok: false,
      messageKey: 'Doc.DocumentMissing',
      message: resource('Doc.DocumentMissing').replace('{0}', missing.join(', ')),
      missing,
      nothingChanged: true,
    };
  }
  return {
    ok: true,
    complete: true,
    required: required.map((r) => r.documentType),
    formatsAndSizesFrom: 'the ADM-008 upload context of each requirement',
  };
}

/**
 * AC-DOC-005-02-01, 02-02, 03-01 and 03-02: the document of a requirement. ADM-008 decides the
 * file type, the size and the scan; an expired document is refused; the OCR fields and the
 * signature result are suggestions that may send the document to manual review.
 */
export async function submitRequirementDocumentAsync({
  processCode, documentType, fileName, bytes = Buffer.alloc(0), expiryDate = null,
  profile = {}, customer = null, vendorId = null, antivirus = null, storeId = 1,
}) {
  const requirement = await requirementRepo().getOneAsync((r) => r.processCode === processCode
    && r.documentType === documentType
    && Number(r.storeId ?? storeId) === Number(storeId));
  if (!requirement) {
    return { ok: false, message: `no ${documentType} requirement is configured for ${processCode}` };
  }
  const validation = await validationRepo().insertAsync({
    processCode,
    documentType,
    customerId: customer?.id ?? null,
    status: VALIDATION_STATE.Validating,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  // the expiry rule of the requirement
  if (requirement.expiryRequired === true) {
    if (!expiryDate) {
      const failed = await validationRepo().updateAsync({
        ...validation, status: VALIDATION_STATE.Failed, reason: 'no expiry date',
      });
      return {
        ok: false,
        messageKey: 'Doc.DocumentExpired',
        message: resource('Doc.DocumentExpired'),
        validation: failed,
        status: VALIDATION_STATE.Failed,
        nothingChanged: true,
      };
    }
    if (new Date(expiryDate) < new Date()) {
      const failed = await validationRepo().updateAsync({
        ...validation, status: VALIDATION_STATE.Failed, reason: 'expired',
      });
      return {
        ok: false,
        messageKey: 'Doc.DocumentExpired',
        message: resource('Doc.DocumentExpired'),
        validation: failed,
        status: VALIDATION_STATE.Failed,
        nothingChanged: true,
      };
    }
  }
  // BR-DOC-060: ADM-008 decides the format, the size and the scan
  const stored = await storeDocumentAsync({
    documentType,
    language: null,
    customerId: customer?.id ?? null,
    vendorId: vendorId ?? customer?.vendorId ?? null,
    entityType: 'Requirement',
    entityId: requirement.id,
    retentionClass: 'requirement-document',
    owner: 'PRD-DOC-005',
    actor: customer?.email ?? 'the applicant',
    format: String(fileName ?? '').split('.').pop()?.toUpperCase() ?? 'PDF',
    bytes,
    fileName,
    uploadContext: requirement.uploadContext,
    antivirus,
    expiryDate,
    storeId,
    customer,
    system: true,
  });
  if (stored.ok !== true) {
    const failed = await validationRepo().updateAsync({
      ...validation, status: VALIDATION_STATE.Failed, reason: stored.messageKey ?? stored.message,
    });
    return {
      ...stored, validation: failed, status: VALIDATION_STATE.Failed, checkedBy: 'PRD-ADM-008',
    };
  }

  // AC-DOC-005-03-01 and 03-02: the OCR provider is optional
  const [ocr] = providers('IC-DOC-06');
  let extracted = null;
  let comparison = [];
  if (ocr) {
    const answer = await ocr.fn({
      operation: 'Extract', documentType, fileName, bytes, storeId,
    }).catch((err) => ({ ok: false, message: err.message, serviceUnavailable: true }));
    if (answer?.ok === true) {
      extracted = answer.fields ?? {};
      comparison = Object.entries(profile).map(([field, expected]) => {
        const found = extracted[field];
        if (found === undefined || found === null || found === '') {
          return { field, result: 'Unreadable', expected, found: null };
        }
        return {
          field,
          result: String(found).trim().toLowerCase() === String(expected).trim().toLowerCase()
            ? 'Match' : 'Mismatch',
          expected,
          found,
        };
      });
    } else {
      extracted = null;
      comparison = [];
    }
  }

  // AC-DOC-005-02-02: the signature, where the document carries one
  let signature = null;
  if (String(fileName ?? '').toLowerCase().endsWith('.pdf')) {
    const checked = await verifySignatureAsync({
      versionId: stored.version.id, storeId,
    });
    signature = checked.configured === false ? null : checked;
  }

  const needsReview = comparison.some((c) => c.result !== 'Match')
    || extracted === null
    || (signature !== null && signature.valid !== true);
  const reasons = [];
  if (extracted === null) {
    reasons.push(ocr
      ? 'the reading service could not read the document'
      : 'no reading service is installed, so a person checks it');
  }
  for (const row of comparison.filter((c) => c.result !== 'Match')) {
    reasons.push(`${row.field} is ${row.result.toLowerCase()}`);
  }
  if (signature !== null && signature.valid !== true) reasons.push('the signature is not valid');

  let queued = null;
  if (needsReview) {
    queued = await submitAsync({
      objectType: 'DocumentValidation',
      objectId: validation.id,
      requesterEmail: customer?.email ?? null,
      summary: `${documentType} for ${processCode}`,
      approverRole: 'Compliance',
    }).catch((err) => ({ ok: false, message: err.message }));
  }
  const saved = await validationRepo().updateAsync({
    ...validation,
    documentRecordId: stored.record.id,
    status: needsReview ? VALIDATION_STATE.NeedsReview : VALIDATION_STATE.Passed,
    extractedFields: extracted,
    comparison,
    signatureResult: signature?.result ?? null,
    reasons,
    approvalItemId: queued?.item?.id ?? null,
    decidedOnUtc: needsReview ? null : now(),
  });
  await auditAsync({
    event: 'AUD-DOC-002',
    area: 'DOC',
    feature: 'PRD-DOC-005',
    entity: 'DocumentValidation',
    entityId: saved.id,
    actor: customer?.email ?? 'the applicant',
    storeId,
    after: { status: saved.status, reasons, documentRecordId: stored.record.id },
  });
  return {
    ok: true,
    validation: saved,
    status: saved.status,
    document: stored.record,
    checkedBy: 'PRD-ADM-008',
    readingService: ocr ? 'installed' : 'not installed',
    extractedFields: extracted,
    comparison,
    signature,
    rejectedForAMismatch: false,
    manualReview: needsReview
      ? { queued: queued?.ok === true, queue: 'PRD-ADM-006', reasons }
      : null,
    rule: 'BR-DOC-040',
    stateMachine: 'SM-DOC-04',
  };
}

/** The reviewer's decision on a document that went to manual review. */
export function registerValidationCallbacks() {
  return registerApprovalCallbacks('DocumentValidation', {
    feature: 'PRD-DOC-005',
    onApproved: async ({ objectId, approver = null }) => {
      const validation = await validationRepo().getByIdAsync(Number(objectId));
      if (!validation) return { ok: false, message: 'no such validation' };
      const saved = await validationRepo().updateAsync({
        ...validation, status: VALIDATION_STATE.Passed, decidedBy: approver, decidedOnUtc: now(),
      });
      return { ok: true, status: saved.status, applicantNotified: true };
    },
    onRejected: async ({ objectId, approver = null, comment = null, reasonCode = null }) => {
      const validation = await validationRepo().getByIdAsync(Number(objectId));
      if (!validation) return { ok: false, message: 'no such validation' };
      const saved = await validationRepo().updateAsync({
        ...validation,
        status: VALIDATION_STATE.Failed,
        decidedBy: approver,
        reason: comment ?? reasonCode,
        decidedOnUtc: now(),
      });
      return { ok: true, status: saved.status, reason: saved.reason, applicantNotified: true };
    },
  });
}

/**
 * AC-DOC-005-01-02: a valid vault document of the applicant satisfies the requirement with no new
 * upload.
 */
export async function attachFromVaultAsync({
  processCode, documentType, documentRecordId, customer = null, vendorId = null, storeId = 1,
}) {
  const requirement = await requirementRepo().getOneAsync((r) => r.processCode === processCode
    && r.documentType === documentType
    && Number(r.storeId ?? storeId) === Number(storeId));
  if (!requirement) {
    return { ok: false, message: `no ${documentType} requirement is configured for ${processCode}` };
  }
  const mine = await vaultAsync({
    customerId: customer?.id ?? null, vendorId: vendorId ?? customer?.vendorId ?? null, storeId,
  });
  const record = mine.find((r) => Number(r.id) === Number(documentRecordId)) ?? null;
  if (!record) {
    return { ok: false, message: 'that document is not in your own vault', nothingChanged: true };
  }
  if (record.documentType !== documentType) {
    return {
      ok: false,
      message: `that document is a ${record.documentType}, not a ${documentType}`,
      nothingChanged: true,
    };
  }
  if (record.expired === true
    || (record.expiryDate && new Date(record.expiryDate) < new Date())) {
    return {
      ok: false,
      messageKey: 'Doc.DocumentExpired',
      message: resource('Doc.DocumentExpired'),
      nothingChanged: true,
    };
  }
  const validation = await validationRepo().insertAsync({
    processCode,
    documentType,
    customerId: customer?.id ?? null,
    documentRecordId: record.id,
    status: VALIDATION_STATE.Passed,
    fromVault: true,
    createdOnUtc: now(),
    decidedOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    validation,
    status: VALIDATION_STATE.Passed,
    satisfiedWithoutUpload: true,
    document: record,
  };
}

export const validationsAsync = ({ processCode = null, storeId = 1 } = {}) => validationRepo()
  .getAllAsync((v) => Number(v.storeId ?? storeId) === Number(storeId)
    && (processCode === null || v.processCode === processCode));

export { RECORD_STATE, recordRepo };
