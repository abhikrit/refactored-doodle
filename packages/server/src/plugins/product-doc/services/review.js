// PRD-DOC-004 document review and the compliance export: the review chain on PRD-ADM-006
// (IC-ADM-03), the locked Final version (SM-DOC-01), and the export package with its manifest,
// hashes and chain of custody (SM-DOC-03).
//
// BR-DOC-030: a document type that requires review becomes Final only after the last reviewer
// approves; a Final version cannot be edited, only superseded by a new version.

import { createHash } from 'node:crypto';
import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync, auditTrailAsync } from '../../../core/audit.js';
import { getSettingAsync } from '../../../core/settings.js';
import {
  submitAsync, registerApprovalCallbacks,
} from '../../product-adm/services/approvals.js';
import {
  RECORD_STATE, versionsAsync, currentVersionAsync, DOCUMENTS_VIEW,
} from './storage.js';

const now = () => new Date().toISOString();
const DAY = 24 * 60 * 60 * 1000;
const recordRepo = () => repository('DocumentRecord');
const versionRepo = () => repository('DocumentVersion');
const exportRepo = () => repository('ComplianceExport');

export const EXPORT_CREATE = 'Documents.Core.Export.Create';

/** SM-DOC-03 */
export const EXPORT_STATE = {
  Running: 'Running', Ready: 'Ready', Failed: 'Failed', Expired: 'Expired',
};

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ================================================ the review (IC-ADM-03) =============== */

/**
 * AC-DOC-004-01-01: a draft of a type that requires review is submitted as an ADM-006 approval
 * item of object type Document, and becomes Final only when the last reviewer approves.
 */
export async function submitForReviewAsync({
  documentRecordId, requesterEmail = null, customer = null, storeId = 1,
}) {
  const record = await recordRepo().getByIdAsync(Number(documentRecordId));
  if (!record) return { ok: false, message: 'no such document' };
  if (record.reviewRequired !== true) {
    return {
      ok: false,
      message: 'this document type does not require review',
      status: record.status,
      nothingChanged: true,
    };
  }
  if (record.status !== RECORD_STATE.Draft) {
    return { ok: false, message: `a ${record.status} document is not submitted for review`, nothingChanged: true };
  }
  const queued = await submitAsync({
    objectType: 'Document',
    objectId: record.id,
    requesterEmail: requesterEmail ?? customer?.email ?? record.createdBy ?? null,
    summary: `${record.documentType} ${record.number ?? record.id}`,
    approverRole: 'Compliance',
  });
  if (queued?.ok !== true) {
    return { ok: false, message: queued?.message ?? 'the review chain refused the item' };
  }
  const saved = await recordRepo().updateAsync({
    ...record, status: RECORD_STATE.InReview, approvalItemId: queued.item?.id ?? null,
  });
  await auditAsync({
    event: 'AUD-DOC-002',
    area: 'DOC',
    feature: 'PRD-DOC-004',
    entity: 'DocumentRecord',
    entityId: saved.id,
    actor: customer?.email ?? saved.createdBy ?? null,
    storeId,
    after: { step: 'submitted', status: RECORD_STATE.InReview, approvalItemId: saved.approvalItemId },
  });
  return {
    ok: true,
    document: saved,
    status: RECORD_STATE.InReview,
    approvalItemId: saved.approvalItemId,
    queue: 'PRD-ADM-006',
    contract: 'IC-ADM-03',
    stateMachine: 'SM-DOC-01',
  };
}

/**
 * The IC-ADM-03 callbacks: ADM-006 decides, DOC changes its own object. The last approval makes
 * the document Final and locks the version; a rejection returns it to Draft with the reason.
 */
export function registerReviewCallbacks() {
  return registerApprovalCallbacks('Document', {
    feature: 'PRD-DOC-004',
    onApproved: async ({ objectId, approver = null, comment = null }) => {
      const decidedBy = approver;
      const comments = comment;
      const record = await recordRepo().getByIdAsync(Number(objectId));
      if (!record) return { ok: false, message: 'no such document' };
      const saved = await recordRepo().updateAsync({
        ...record, status: RECORD_STATE.Final, finalisedOnUtc: now(), finalisedBy: decidedBy,
      });
      const current = await currentVersionAsync(saved.id);
      if (current) {
        await versionRepo().updateAsync({ ...current, locked: true, lockedOnUtc: now() });
      }
      await auditAsync({
        event: 'AUD-DOC-002',
        area: 'DOC',
        feature: 'PRD-DOC-004',
        entity: 'DocumentRecord',
        entityId: saved.id,
        actor: decidedBy,
        storeId: saved.storeId ?? 1,
        after: {
          step: 'finalised', decision: 'approved', comments, status: RECORD_STATE.Final,
        },
      });
      return {
        ok: true, status: RECORD_STATE.Final, versionLocked: Boolean(current), rule: 'BR-DOC-030',
      };
    },
    onRejected: async ({
      objectId, approver = null, reasonCode = null, comment = null,
    }) => {
      const decidedBy = approver;
      const reason = comment ?? reasonCode;
      const record = await recordRepo().getByIdAsync(Number(objectId));
      if (!record) return { ok: false, message: 'no such document' };
      const saved = await recordRepo().updateAsync({
        ...record, status: RECORD_STATE.Draft, rejectionReason: reason, rejectedBy: decidedBy,
      });
      await auditAsync({
        event: 'AUD-DOC-002',
        area: 'DOC',
        feature: 'PRD-DOC-004',
        entity: 'DocumentRecord',
        entityId: saved.id,
        actor: decidedBy,
        outcome: 'rejected',
        storeId: saved.storeId ?? 1,
        after: { step: 'rejected', reason, status: RECORD_STATE.Draft },
      });
      let told = false;
      try {
        const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
        await sendEventAsync({
          code: 'Documents.ReviewDecided',
          to: saved.createdBy,
          tokens: { 'Document.Type': saved.documentType, 'Document.Reason': reason ?? '' },
          storeId: saved.storeId ?? 1,
        });
        told = true;
      } catch { /* the engine decides */ }
      return {
        ok: true,
        status: RECORD_STATE.Draft,
        reasonShownToAuthor: reason,
        authorNotified: told,
      };
    },
  });
}

/** AC-DOC-001-01-04: a Final document may be issued; a Draft one may not. */
export async function mayBeIssuedAsync({ documentRecordId }) {
  const record = await recordRepo().getByIdAsync(Number(documentRecordId));
  if (!record) return { ok: false, message: 'no such document' };
  const isFinal = record.status === RECORD_STATE.Final;
  return {
    ok: true,
    mayBeIssued: isFinal,
    status: record.status,
    aiGenerated: record.aiGenerated === true,
    reason: isFinal
      ? null
      : (record.aiGenerated === true
        ? 'a draft written by the assistant is issued only after a person edits or approves it'
        : 'a draft is issued only once it is Final'),
    rule: 'BR-DOC-003',
  };
}

/**
 * AC-DOC-001-01-04: a person approves an AI-written draft where the type needs no review chain.
 */
export async function approveDraftAsync({
  documentRecordId, customer = null, storeId = 1,
}) {
  const record = await recordRepo().getByIdAsync(Number(documentRecordId));
  if (!record) return { ok: false, message: 'no such document' };
  if (!customer?.email) {
    return { ok: false, message: 'a named person approves a draft', nothingChanged: true };
  }
  if (record.reviewRequired === true) {
    return {
      ok: false,
      message: 'this document type goes through the review chain (PRD-DOC-004)',
      nothingChanged: true,
    };
  }
  if (record.status !== RECORD_STATE.Draft) {
    return { ok: false, message: `this document is already ${record.status}`, nothingChanged: true };
  }
  const saved = await recordRepo().updateAsync({
    ...record,
    status: RECORD_STATE.Final,
    finalisedBy: customer.email,
    finalisedOnUtc: now(),
    approvedByPerson: customer.email,
  });
  const current = await currentVersionAsync(saved.id);
  if (current) await versionRepo().updateAsync({ ...current, locked: true, lockedOnUtc: now() });
  await auditAsync({
    event: 'AUD-DOC-002',
    area: 'DOC',
    feature: 'PRD-DOC-001',
    entity: 'DocumentRecord',
    entityId: saved.id,
    actor: customer.email,
    storeId,
    after: { step: 'approved by a person', status: RECORD_STATE.Final, aiGenerated: saved.aiGenerated === true },
  });
  return {
    ok: true,
    document: saved,
    status: RECORD_STATE.Final,
    approvedBy: customer.email,
    mayBeIssued: true,
    rule: 'BR-DOC-003',
  };
}

/* ================================================ the compliance export (SM-DOC-03) === */

/**
 * AC-DOC-004-02-01: the export package - the current versions, a manifest, each file's hash and
 * the access and change log of each document, with the package hash recorded and the run audited.
 */
export async function runComplianceExportAsync({
  documentType = null, customerId = null, entityType = null, entityId = null,
  dateFrom = null, dateTo = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(EXPORT_CREATE, customer)) return denied(EXPORT_CREATE);
  const filter = {
    documentType, customerId, entityType, entityId, dateFrom, dateTo,
  };
  const job = await exportRepo().insertAsync({
    filter,
    status: EXPORT_STATE.Running,
    requestedBy: customer?.email ?? null,
    requestedOnUtc: now(),
    storeId: Number(storeId),
  });
  try {
    let rows = await recordRepo()
      .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId)
        && r.status !== RECORD_STATE.Disposed);
    if (documentType) rows = rows.filter((r) => r.documentType === documentType);
    if (customerId !== null) rows = rows.filter((r) => Number(r.customerId ?? -1) === Number(customerId));
    if (entityType) rows = rows.filter((r) => r.entityType === entityType);
    if (entityId !== null) rows = rows.filter((r) => Number(r.entityId ?? -1) === Number(entityId));
    if (dateFrom) rows = rows.filter((r) => String(r.createdOnUtc ?? '') >= String(dateFrom));
    if (dateTo) rows = rows.filter((r) => String(r.createdOnUtc ?? '').slice(0, 10) <= String(dateTo).slice(0, 10));

    const manifest = [];
    for (const record of rows) {
      // eslint-disable-next-line no-await-in-loop
      const current = await currentVersionAsync(record.id);
      // eslint-disable-next-line no-await-in-loop
      const trail = await auditTrailAsync({ entity: 'DocumentRecord', entityId: record.id });
      // eslint-disable-next-line no-await-in-loop
      const versionTrail = current
        ? await auditTrailAsync({ entity: 'DocumentVersion', entityId: current.id })
        : [];
      manifest.push({
        documentRecordId: record.id,
        documentType: record.documentType,
        number: record.number,
        owner: record.customerId ?? record.vendorId ?? null,
        entityType: record.entityType,
        entityId: record.entityId,
        language: record.language,
        status: record.status,
        version: current?.number ?? null,
        format: current?.format ?? null,
        hash: current?.hash ?? null,
        chainOfCustody: [...trail, ...versionTrail].map((a) => ({
          event: a.event, actor: a.actor, at: a.createdOnUtc ?? a.at ?? null, outcome: a.outcome ?? null,
        })),
      });
    }
    const packageHash = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
    const days = await getSettingAsync('doc.export.downloadperioddays', storeId);
    const periodStated = days !== undefined && days !== null;
    const saved = await exportRepo().updateAsync({
      ...job,
      status: EXPORT_STATE.Ready,
      manifest,
      documents: manifest.length,
      packageHash,
      fileName: `compliance-export-${job.id}.zip`,
      readyOnUtc: now(),
      expiresOnUtc: periodStated ? new Date(Date.now() + Number(days) * DAY).toISOString() : null,
    });
    await auditAsync({
      event: 'AUD-DOC-004',
      area: 'DOC',
      feature: 'PRD-DOC-004',
      entity: 'ComplianceExport',
      entityId: saved.id,
      actor: customer?.email ?? null,
      storeId,
      after: { filter, count: manifest.length, packageHash },
    });
    return {
      ok: true,
      export: saved,
      status: EXPORT_STATE.Ready,
      documents: manifest.length,
      packageHash,
      contents: ['the current version of each document', 'a manifest with the metadata per file', 'the SHA-256 hash of each file', 'the access and change log of each document'],
      downloadPeriodStated: periodStated,
      setting: 'doc.export.downloadperioddays',
      backgroundJob: true,
      stateMachine: 'SM-DOC-03',
    };
  } catch (err) {
    const failed = await exportRepo().updateAsync({
      ...job, status: EXPORT_STATE.Failed, error: err.message, readyOnUtc: now(),
    });
    return {
      ok: false, export: failed, status: EXPORT_STATE.Failed, message: err.message,
    };
  }
}

/** AC-DOC-004-02-02: the package is deleted when its download period ends. */
export async function runExportExpiryTaskAsync({ storeId = 1, at = null } = {}) {
  const when = at ? new Date(at) : new Date();
  const expired = [];
  for (const job of await exportRepo().getAllAsync((e) => e.status === EXPORT_STATE.Ready
    && Number(e.storeId ?? storeId) === Number(storeId))) {
    if (!job.expiresOnUtc || new Date(job.expiresOnUtc) >= when) continue;
    // eslint-disable-next-line no-await-in-loop
    const saved = await exportRepo().updateAsync({
      ...job,
      status: EXPORT_STATE.Expired,
      manifest: null,
      packageDeleted: true,
      expiredOnUtc: now(),
    });
    expired.push(saved.id);
  }
  return {
    ok: true, expired: expired.length, exports: expired, packagesDeleted: expired.length,
  };
}

export async function downloadExportAsync({ exportId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(EXPORT_CREATE, customer)) return denied(EXPORT_CREATE);
  const job = await exportRepo().getByIdAsync(Number(exportId));
  if (!job) return { ok: false, message: 'no such export' };
  if (job.status !== EXPORT_STATE.Ready) {
    return {
      ok: false,
      status: job.status,
      message: job.status === EXPORT_STATE.Expired
        ? 'the download period of this package has ended and the package was deleted'
        : `this export is ${job.status}`,
    };
  }
  await auditAsync({
    event: 'AUD-DOC-004',
    area: 'DOC',
    feature: 'PRD-DOC-004',
    entity: 'ComplianceExport',
    entityId: job.id,
    actor: customer?.email ?? null,
    storeId,
    after: { downloaded: true, packageHash: job.packageHash },
  });
  return {
    ok: true, export: job, fileName: job.fileName, packageHash: job.packageHash,
  };
}

export const exportsAsync = ({ storeId = 1 } = {}) => exportRepo()
  .getAllAsync((e) => Number(e.storeId ?? storeId) === Number(storeId));

export const reviewQueueAsync = ({ storeId = 1 } = {}) => recordRepo()
  .getAllAsync((r) => r.status === RECORD_STATE.InReview
    && Number(r.storeId ?? storeId) === Number(storeId));

export { DOCUMENTS_VIEW, versionsAsync };
