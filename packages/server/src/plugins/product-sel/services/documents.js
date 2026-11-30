// SEL-002 seller KYC documents: the papers a business has to show before it may sell, their
// expiry, and the compliance review of each one (SM-SEL-03).
//
// Two boundaries matter here. The file itself is not SEL's to police: ADM-008 owns the upload
// policy for the context "seller document", so a file of the wrong type or size is refused before
// anything is stored and SEL keeps no check of its own (AC-SEL-002-01-05, decision SINGLE-FILTER).
// And the file is not SEL's to store either: SM-SEL-03 says it is held by DOC-002 or as a native
// Download. DOC-002 is not built in this wave, so the prototype keeps the native Download row and
// records that the DOC-002 metadata (vault flag, version) is where it will live.
//
// Required document types come from the seller type and tier, so a client changes what it asks for
// without a release (AC-SEL-002-03-01).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { withLockAsync } from '../../../core/locker.js';
import { registerUploadContextAsync, checkUploadAsync } from '../../product-adm/services/uploads.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { sendSelEventAsync } from './notifications.js';

const typeRepo = () => repository('SellerDocumentType');
const documentRepo = () => repository('SellerDocument');

export const UPLOAD_CONTEXT = 'seller document';

/** SM-SEL-03. */
export const DOCUMENT_STATE = {
  Uploaded: 'Uploaded',
  Accepted: 'Accepted',
  ResubmitRequested: 'ResubmitRequested',
  Rejected: 'Rejected',
  Superseded: 'Superseded',
  ExpiringSoon: 'ExpiringSoon',
  Expired: 'Expired',
};

export const SM_SEL_03 = [
  { from: null, trigger: 'upload', to: DOCUMENT_STATE.Uploaded, action: 'the file is stored (DOC-002 or a native Download)' },
  { from: DOCUMENT_STATE.Uploaded, trigger: 'review', guard: 'a reason for the last two', to: `${DOCUMENT_STATE.Accepted} / ${DOCUMENT_STATE.ResubmitRequested} / ${DOCUMENT_STATE.Rejected}`, action: 'the seller is told; AUD-SEL-002' },
  { from: DOCUMENT_STATE.ResubmitRequested, trigger: 'the seller uploads a new version', to: DOCUMENT_STATE.Superseded, action: 'the new version is created as Uploaded' },
  { from: DOCUMENT_STATE.Accepted, trigger: 'expiry within the alert lead time (task)', to: DOCUMENT_STATE.ExpiringSoon, action: 'the seller and compliance staff are told' },
  { from: `${DOCUMENT_STATE.Accepted} / ${DOCUMENT_STATE.ExpiringSoon}`, trigger: 'the expiry date passes with no accepted renewal (task)', to: DOCUMENT_STATE.Expired, action: 'pause reason DocumentExpired if the setting is on' },
  { from: `${DOCUMENT_STATE.Accepted} / ${DOCUMENT_STATE.ExpiringSoon} / ${DOCUMENT_STATE.Expired}`, trigger: 'a renewal version is Accepted', to: DOCUMENT_STATE.Superseded, action: 'DocumentExpired is cleared if no other document is expired' },
];

/** The pause reason codes of IC-SEL-01, as the contract lists them. */
export const PAUSE_REASON = {
  Vacation: 'Vacation',
  SellerSuspended: 'SellerSuspended',
  SellerBlacklisted: 'SellerBlacklisted',
  DocumentExpired: 'DocumentExpired',
  CommissionOverdue: 'CommissionOverdue',
  PerformanceIntervention: 'PerformanceIntervention',
};

export const documentLockKey = (documentId) => `sel-doc-${documentId}`;

const now = () => new Date().toISOString();
const today = () => now().slice(0, 10);

/** AC-SEL-002-01-05: the upload policy for seller documents is ADM-008's, registered by SEL. */
export async function registerDocumentContextAsync() {
  return registerUploadContextAsync({
    code: UPLOAD_CONTEXT,
    owningFeature: 'PRD-SEL-002',
    coveredActions: [],
    ownEndpoint: true,
    allowedExtensions: ['pdf', 'png', 'jpg', 'jpeg'],
    maxSizeKb: 8192,
    scanEnabled: true,
    failMode: 'reject',
  });
}

/**
 * The alert lead time: how long before expiry the seller is warned. Neither client source states
 * it, so the key has no default and a document type may carry its own.
 */
export async function alertLeadDaysAsync({ documentType = null, storeId = 1 } = {}) {
  if (documentType?.alertLeadDays !== null && documentType?.alertLeadDays !== undefined) {
    return { days: Number(documentType.alertLeadDays), from: 'the document type' };
  }
  const value = await getSettingAsync('sel.documents.alertleaddays', storeId, null);
  return {
    days: value === null || value === undefined ? null : Number(value),
    key: 'sel.documents.alertleaddays',
    notStatedInSource: value === null || value === undefined,
    from: 'the client setting',
  };
}

/** Whether an expired document pauses the seller's listings. A client value with no default. */
export async function pauseOnExpiryAsync(storeId = 1) {
  const value = await getSettingAsync('sel.documents.pauseonexpiry', storeId, null);
  return {
    on: value === true,
    key: 'sel.documents.pauseonexpiry',
    notStatedInSource: value === null || value === undefined,
  };
}

/* ============================================== document types (configuration) ========= */

/**
 * AC-SEL-002-03-01: a client administrator adds a document type for a tier and the requirement
 * appears for new applications and in the checklist of the sellers in that tier, with no release.
 */
export async function saveDocumentTypeAsync({
  id = null, name, hasExpiry = true, alertLeadDays = null, requiredForTypes = [], requiredForTiers = [],
  actor = 'administrator', storeId = 1,
}) {
  if (!name) return { ok: false, message: 'a document type needs its name' };
  const existing = id ? await typeRepo().getByIdAsync(Number(id)) : null;
  const row = existing
    ? await typeRepo().updateAsync({
      ...existing, name, hasExpiry, alertLeadDays, requiredForTypes, requiredForTiers,
    })
    : await typeRepo().insertAsync({
      name,
      hasExpiry,
      alertLeadDays,
      requiredForTypes,
      requiredForTiers,
      docRequirementSetId: null,
      storeId: Number(storeId),
      createdOnUtc: now(),
    });
  await auditAsync({
    event: 'AUD-SEL-005',
    area: 'SEL',
    feature: 'PRD-SEL-002',
    entity: 'SellerDocumentType',
    entityId: row.id,
    actor,
    actorRole: 'Administrators',
    storeId,
    before: existing
      ? { name: existing.name, requiredForTiers: existing.requiredForTiers, hasExpiry: existing.hasExpiry }
      : null,
    after: { name, requiredForTypes, requiredForTiers, hasExpiry },
  });
  return { ok: true, documentType: row };
}

export const documentTypesAsync = ({ storeId = null } = {}) => typeRepo()
  .getAllAsync((t) => (storeId === null || Number(t.storeId) === Number(storeId)));

const requiredFor = (type, { sellerTypeId = null, tierId = null }) => {
  const types = type.requiredForTypes ?? [];
  const tiers = type.requiredForTiers ?? [];
  if (!types.length && !tiers.length) return true;
  if (sellerTypeId !== null && types.map(String).includes(String(sellerTypeId))) return true;
  if (tierId !== null && tiers.map(String).includes(String(tierId))) return true;
  return false;
};

/**
 * AC-SEL-002-01-01: the documents the seller's type and tier require, each with its state -
 * Missing until something is uploaded.
 */
export async function requirementsAsync({ vendorId, storeId = 1 }) {
  const application = await repository('SellerApplication')
    .getOneAsync((a) => Number(a.vendorId) === Number(vendorId));
  const types = await documentTypesAsync({ storeId });
  const documents = await documentRepo().getAllAsync((d) => Number(d.vendorId) === Number(vendorId));
  const requirements = [];
  for (const type of types) {
    if (!requiredFor(type, {
      sellerTypeId: application?.sellerTypeId ?? null,
      tierId: application?.tierId ?? null,
    })) continue;
    const mine = documents
      .filter((d) => Number(d.typeId) === Number(type.id) && d.status !== DOCUMENT_STATE.Superseded)
      .sort((a, b) => Number(b.version ?? 1) - Number(a.version ?? 1));
    const current = mine[0] ?? null;
    requirements.push({
      typeId: type.id,
      name: type.name,
      hasExpiry: type.hasExpiry !== false,
      status: current?.status ?? 'Missing',
      documentId: current?.id ?? null,
      expiresOn: current?.expiresOn ?? null,
      reason: current?.reason ?? null,
      version: current?.version ?? null,
    });
  }
  return {
    ok: true,
    vendorId: Number(vendorId),
    requirements,
    outstanding: requirements.filter((r) => r.status !== DOCUMENT_STATE.Accepted).length,
    documents: documents.sort((a, b) => String(b.createdOnUtc).localeCompare(String(a.createdOnUtc))),
    states: SM_SEL_03,
    uploadContext: UPLOAD_CONTEXT,
    fileStore: 'a native Download row; the DOC-002 record and version are kept as references (IC-DOC-03)',
  };
}

/* ============================================== uploading and reviewing =============== */

/**
 * AC-SEL-002-01-01 and AC-SEL-002-01-05: the upload. ADM-008 checks the file first, so a file of
 * the wrong type or size is refused before anything is stored.
 */
export async function uploadAsync({
  vendorId, typeId, fileName = null, contentType = null, bytes = Buffer.alloc(0),
  issuedOn = null, expiresOn = null, actor = 'seller', storeId = 1, antivirus = null,
  supersedesId = null,
}) {
  const vendor = await repository('Vendor').getByIdAsync(Number(vendorId));
  if (!vendor) return { ok: false, message: 'no such seller' };
  const type = await typeRepo().getByIdAsync(Number(typeId));
  if (!type) return { ok: false, message: 'no such document type' };
  if (!fileName) return { ok: false, message: 'a document needs its file' };

  const checked = await checkUploadAsync({
    contextCode: UPLOAD_CONTEXT,
    fileName,
    contentType,
    bytes,
    antivirus,
    actor,
  });
  if (checked.ok !== true) {
    return {
      ok: false,
      refusedByUploadCheck: true,
      messageKey: checked.messageKey,
      message: checked.message,
      stored: false,
      owner: 'PRD-ADM-008 (SEL keeps no type or size check of its own)',
      rule: 'BR-ADM-060',
    };
  }

  // the file: a native Download row, which is what SM-SEL-03 allows until DOC-002 is built
  const download = await repository('Download').insertAsync({
    fileName,
    contentType,
    extension: String(fileName).split('.').pop(),
    sizeKb: Math.ceil((bytes?.length ?? 0) / 1024),
    ownerType: 'Vendor',
    ownerId: Number(vendorId),
    context: UPLOAD_CONTEXT,
    createdOnUtc: now(),
  });

  const previous = (await documentRepo().getAllAsync((d) => Number(d.vendorId) === Number(vendorId)
    && Number(d.typeId) === Number(typeId)))
    .sort((a, b) => Number(b.version ?? 1) - Number(a.version ?? 1));
  const supersedes = supersedesId
    ? await documentRepo().getByIdAsync(Number(supersedesId))
    : previous.find((d) => [
      DOCUMENT_STATE.ResubmitRequested,
      DOCUMENT_STATE.Accepted,
      DOCUMENT_STATE.ExpiringSoon,
      DOCUMENT_STATE.Expired,
      DOCUMENT_STATE.Uploaded,
    ].includes(d.status)) ?? null;

  const row = await documentRepo().insertAsync({
    vendorId: Number(vendorId),
    typeId: Number(typeId),
    typeName: type.name,
    downloadId: download.id,
    documentRecordId: null,
    documentVersionId: null,
    issuedOn,
    expiresOn,
    status: DOCUMENT_STATE.Uploaded,
    version: Number(previous[0]?.version ?? 0) + 1,
    supersedesId: supersedes?.id ?? null,
    reviewedBy: null,
    reason: null,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  // AC-SEL-002-02-02: the old version is kept, as Superseded
  if (supersedes) {
    await documentRepo().updateAsync({
      ...supersedes, status: DOCUMENT_STATE.Superseded, supersededById: row.id, supersededOnUtc: now(),
    });
  }
  await auditAsync({
    event: 'AUD-SEL-002',
    area: 'SEL',
    feature: 'PRD-SEL-002',
    entity: 'SellerDocument',
    entityId: row.id,
    actor,
    storeId,
    after: {
      typeId: row.typeId, version: row.version, status: row.status, expiresOn,
    },
    note: 'a seller document was uploaded',
  });
  return {
    ok: true,
    document: row,
    download,
    supersededId: supersedes?.id ?? null,
    storedThrough: 'IC-DOC-03 Store (a native Download row stands in for DOC-002 in this wave)',
    docRecord: {
      type: type.name, owner: `Vendor ${vendorId}`, vaultFlag: null, expiry: expiresOn, pending: 'PRD-DOC-002',
    },
  };
}

/**
 * AC-SEL-002-01-04: a document the seller already holds and that is still valid satisfies the
 * requirement without a new upload. The vault itself is DOC-002's, which is not built in this
 * wave, so an accepted unexpired document of the same type stands in for it.
 */
export async function attachExistingAsync({
  vendorId, typeId, documentId, actor = 'seller', storeId = 1,
}) {
  const document = await documentRepo().getByIdAsync(Number(documentId));
  if (!document) return { ok: false, message: 'no such document' };
  if (Number(document.vendorId) !== Number(vendorId)) {
    return { ok: false, message: 'that document belongs to another seller' };
  }
  if (document.expiresOn && String(document.expiresOn) < today()) {
    return {
      ok: false,
      expired: true,
      message: 'that document has expired, so a renewed one is needed',
      expiresOn: document.expiresOn,
    };
  }
  if (![DOCUMENT_STATE.Accepted, DOCUMENT_STATE.ExpiringSoon].includes(document.status)) {
    return {
      ok: false,
      message: `only an accepted document can be attached; this one is ${document.status}`,
    };
  }
  const type = await typeRepo().getByIdAsync(Number(typeId));
  const row = await documentRepo().insertAsync({
    vendorId: Number(vendorId),
    typeId: Number(typeId),
    typeName: type?.name ?? document.typeName,
    downloadId: document.downloadId,
    documentRecordId: document.documentRecordId,
    documentVersionId: document.documentVersionId,
    issuedOn: document.issuedOn,
    expiresOn: document.expiresOn,
    status: DOCUMENT_STATE.Uploaded,
    version: 1,
    attachedFromId: document.id,
    fromVault: true,
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-SEL-002',
    area: 'SEL',
    feature: 'PRD-SEL-002',
    entity: 'SellerDocument',
    entityId: row.id,
    actor,
    storeId,
    after: { attachedFrom: document.id, typeId: row.typeId, status: row.status },
    note: 'a document the seller already held was attached to the application; no new upload',
  });
  return {
    ok: true,
    document: row,
    noNewUpload: true,
    reviewedAsUsual: true,
    vaultOwner: 'PRD-DOC-002 (not built in this wave: an accepted document of the seller stands in)',
  };
}

/**
 * AC-SEL-002-02-01: compliance accepts the document, asks for a new one, or rejects it. The
 * reason is mandatory for the last two and the seller is told; the decision is audited.
 */
export async function reviewAsync({
  documentId, decision, reason = null, actor = 'compliance', storeId = 1, gateways = null,
}) {
  const document = await documentRepo().getByIdAsync(Number(documentId));
  if (!document) return { ok: false, message: 'no such document' };
  const to = {
    accept: DOCUMENT_STATE.Accepted,
    resubmit: DOCUMENT_STATE.ResubmitRequested,
    reject: DOCUMENT_STATE.Rejected,
  }[decision] ?? decision;
  if (![DOCUMENT_STATE.Accepted, DOCUMENT_STATE.ResubmitRequested, DOCUMENT_STATE.Rejected].includes(to)) {
    return { ok: false, message: `${decision} is not a document decision` };
  }
  if (document.status !== DOCUMENT_STATE.Uploaded) {
    return {
      ok: false,
      refused: true,
      message: `SM-SEL-03 reviews an Uploaded document; this one is ${document.status}`,
    };
  }
  if (to !== DOCUMENT_STATE.Accepted && !reason) {
    return {
      ok: false,
      message: 'asking for a new document or rejecting one carries the reason the seller is shown',
      reasonRequired: true,
    };
  }
  return withLockAsync(documentLockKey(document.id), async () => {
    const saved = await documentRepo().updateAsync({
      ...document, status: to, reviewedBy: actor, reviewedOnUtc: now(), reason,
    });
    await auditAsync({
      event: 'AUD-SEL-002',
      area: 'SEL',
      feature: 'PRD-SEL-002',
      entity: 'SellerDocument',
      entityId: saved.id,
      actor,
      actorRole: 'Compliance',
      reason,
      storeId,
      before: { status: document.status },
      after: { decision: to, reason, version: saved.version },
    });
    // AC-SEL-002-04-02 / SM-SEL-03: an accepted renewal clears the expired state of its predecessor
    let cleared = null;
    if (to === DOCUMENT_STATE.Accepted && document.supersedesId) {
      const predecessor = await documentRepo().getByIdAsync(Number(document.supersedesId));
      if (predecessor && predecessor.status !== DOCUMENT_STATE.Superseded) {
        await documentRepo().updateAsync({
          ...predecessor, status: DOCUMENT_STATE.Superseded, supersededById: saved.id, supersededOnUtc: now(),
        });
      }
      cleared = await clearExpiredPauseAsync({ vendorId: document.vendorId, storeId });
    }
    const vendorOwner = await repository('Customer')
      .getOneAsync((c) => Number(c.vendorId) === Number(document.vendorId));
    const told = to === DOCUMENT_STATE.Accepted
      ? null
      : await sendSelEventAsync({
        code: to === DOCUMENT_STATE.Rejected ? 'Sel.Core.DocumentRejected' : 'Sel.Core.DocumentResubmissionRequested',
        to: vendorOwner?.email ?? null,
        tokens: { document: saved.typeName, reason },
        storeId,
        gateways,
      });
    return {
      ok: true,
      document: saved,
      decision: to,
      reasonShownToSeller: reason,
      sellerTold: told ? told.ok !== false : null,
      pauseCleared: cleared,
    };
  });
}

/* ============================================== IC-SEL-01 pause requests =============== */

/**
 * BR-SEL-005: SEL never sets Product.Published. It asks CAT-022 to pause or resume a seller's
 * listings with a reason code (IC-SEL-01, implemented by the CAT lifecycle service IC-CAT-03).
 * CAT-022 is not built in this wave, so the request is recorded and the answer says so - nothing
 * in SEL touches a product.
 */
/* the IC-CAT-03 providers, if the CAT-022 listing host is installed */
const registeredListingProviders = () => providers('IC-CAT-03');

export async function requestPauseAsync({
  vendorId, reason, actor = 'system', resume = false, storeId = 1, feature = 'PRD-SEL-002',
}) {
  if (!Object.values(PAUSE_REASON).includes(reason)) {
    return { ok: false, message: `${reason} is not an IC-SEL-01 pause reason` };
  }
  const asked = [];
  for (const provider of registeredListingProviders()) {
    try {
      const answer = await provider.fn({
        operation: resume ? 'ResumeListings' : 'PauseListings',
        vendorId: Number(vendorId),
        reason,
        actor,
        storeId,
      });
      asked.push({
        feature: provider.feature,
        listings: answer?.listings ?? null,
        reasonsInForce: answer?.reasonsInForce ?? null,
        stillPaused: answer?.stillPaused === true,
      });
    } catch (err) {
      asked.push({ feature: provider.feature, error: err.message });
    }
  }
  const record = await repository('SellerListingPauseRequest').insertAsync({
    vendorId: Number(vendorId),
    reason,
    operation: resume ? 'ResumeListings' : 'PauseListings',
    actor,
    answeredBy: asked.map((a) => a.feature),
    storeId: Number(storeId),
    createdOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-SEL-006',
    area: 'SEL',
    feature,
    entity: 'SellerListingPauseRequest',
    entityId: record.id,
    actor,
    storeId,
    after: { vendorId, reason, operation: record.operation, answeredBy: record.answeredBy },
    note: 'SEL asked CAT-022 to change the listing state; SEL never sets Product.Published (BR-SEL-005)',
  });
  return {
    ok: true,
    request: record,
    contract: 'IC-SEL-01 (implemented by CAT-022 as IC-CAT-03)',
    answeredBy: asked,
    listings: asked.reduce((total, a) => total + Number(a.listings ?? 0), 0),
    reasonsInForce: asked.find((a) => Array.isArray(a.reasonsInForce))?.reasonsInForce ?? null,
    stillPaused: asked.some((a) => a.stillPaused === true),
    hostInstalled: asked.length > 0,
    note: asked.length
      ? null
      : 'CAT-022 owns the listing lifecycle and is not built in this wave, so the request is recorded only',
    selSetsPublished: false,
    rule: 'BR-SEL-005',
  };
}

export async function clearExpiredPauseAsync({ vendorId, storeId = 1 }) {
  const expired = await documentRepo().getAllAsync((d) => Number(d.vendorId) === Number(vendorId)
    && d.status === DOCUMENT_STATE.Expired);
  if (expired.length) {
    return { cleared: false, stillExpired: expired.length };
  }
  const requested = await requestPauseAsync({
    vendorId, reason: PAUSE_REASON.DocumentExpired, resume: true, actor: 'system', storeId,
  });
  return { cleared: true, resumeRequested: requested.ok };
}

/**
 * AC-SEL-002-04-01 and 04-02: the daily pass. A document inside its alert lead time becomes
 * ExpiringSoon and the seller and compliance staff are told; one past its date with no accepted
 * renewal becomes Expired and, where the client asks for it, the listings are paused.
 */
export async function runExpiryTaskAsync({
  at = null, storeId = 1, gateways = null, actor = 'system',
} = {}) {
  const when = at ?? today();
  const pause = await pauseOnExpiryAsync(storeId);
  const types = await documentTypesAsync({ storeId });
  const candidates = await documentRepo().getAllAsync(
    (d) => [DOCUMENT_STATE.Accepted, DOCUMENT_STATE.ExpiringSoon].includes(d.status) && d.expiresOn,
  );
  const expiringSoon = [];
  const expired = [];
  const paused = [];

  for (const document of candidates) {
    const type = types.find((t) => Number(t.id) === Number(document.typeId)) ?? null;
    const lead = await alertLeadDaysAsync({ documentType: type, storeId });
    await withLockAsync(documentLockKey(document.id), async () => {
      // the renewal may have been accepted while the task was running
      const fresh = await documentRepo().getByIdAsync(Number(document.id));
      if (!fresh || fresh.status === DOCUMENT_STATE.Superseded) return;

      if (String(fresh.expiresOn) <= when) {
        const renewal = await documentRepo().getOneAsync(
          (d) => Number(d.vendorId) === Number(fresh.vendorId)
            && Number(d.typeId) === Number(fresh.typeId)
            && d.status === DOCUMENT_STATE.Accepted
            && Number(d.id) !== Number(fresh.id),
        );
        if (renewal) return;
        const saved = await documentRepo().updateAsync({
          ...fresh, status: DOCUMENT_STATE.Expired, expiredOnUtc: now(),
        });
        expired.push(saved);
        const owner = await repository('Customer')
          .getOneAsync((c) => Number(c.vendorId) === Number(saved.vendorId));
        await sendSelEventAsync({
          code: 'Sel.Core.DocumentExpired',
          to: owner?.email ?? null,
          tokens: { document: saved.typeName },
          storeId,
          gateways,
        });
        if (pause.on) {
          const requested = await requestPauseAsync({
            vendorId: saved.vendorId, reason: PAUSE_REASON.DocumentExpired, actor, storeId,
          });
          paused.push({ vendorId: saved.vendorId, requested: requested.ok, reason: PAUSE_REASON.DocumentExpired });
        }
        return;
      }

      if (lead.days === null) return; // nothing is stated, so no alert is invented
      const alertFrom = new Date(Date.parse(`${fresh.expiresOn}T00:00:00.000Z`) - lead.days * 86400000)
        .toISOString().slice(0, 10);
      if (when >= alertFrom && fresh.status === DOCUMENT_STATE.Accepted) {
        const saved = await documentRepo().updateAsync({
          ...fresh, status: DOCUMENT_STATE.ExpiringSoon, alertedOnUtc: now(),
        });
        expiringSoon.push(saved);
        const owner = await repository('Customer')
          .getOneAsync((c) => Number(c.vendorId) === Number(saved.vendorId));
        await sendSelEventAsync({
          code: 'Sel.DocumentExpiring.SellerNotification',
          to: owner?.email ?? null,
          tokens: { 0: saved.typeName, 1: saved.expiresOn, document: saved.typeName, date: saved.expiresOn },
          storeId,
          gateways,
        });
        // compliance staff hear about it too (section 13)
        await sendSelEventAsync({
          code: 'Sel.DocumentExpiring.SellerNotification',
          to: 'compliance@example.com',
          tokens: { 0: saved.typeName, 1: saved.expiresOn },
          storeId,
          gateways,
          onlyChannels: ['email'],
        });
      }
    });
  }
  return {
    ok: true,
    at: when,
    expiringSoon,
    expired,
    pauseRequested: paused,
    pauseOnExpiry: pause,
  };
}

/* ============================================== who may open the file ================= */

/**
 * AC-SEL-002-01-03: the download ownership filter is SEC-002's single filter on the native
 * download actions; SEL supplies the rule for a seller document and adds no filter of its own
 * (decision SINGLE-FILTER).
 */
export async function downloadRuleAsync({
  downloadId = null, customer = null, document = null,
}) {
  const row = document ?? (downloadId === null
    ? null
    : await documentRepo().getOneAsync((d) => Number(d.downloadId) === Number(downloadId)));
  if (!row) return { applies: false };
  const roles = customer?.roles ?? [];
  const { authorizeAsync } = await import('../../../core/permissions.js');
  const ownsVendor = customer?.vendorId !== null && customer?.vendorId !== undefined
    && Number(customer.vendorId) === Number(row.vendorId);
  const mayReview = await authorizeAsync('Marketplace.Core.Documents.Review', customer)
    || await authorizeAsync('Marketplace.Core.Applications.View', customer);
  const allowed = ownsVendor || mayReview || roles.includes('Administrators');
  if (!allowed) {
    await repository('Log').insertAsync({
      level: 'Warning',
      shortMessage: 'A seller document was requested by someone with no claim to it',
      fullMessage: `download ${row.downloadId} of vendor ${row.vendorId} was requested by ${customer?.email ?? 'an anonymous visitor'}`,
      feature: 'PRD-SEL-002',
      createdOnUtc: now(),
    });
  }
  return {
    applies: true,
    allowed,
    logged: !allowed,
    rule: 'the owning vendor s users, holders of Marketplace.Core.Applications.View or Marketplace.Core.Documents.Review, and administrators',
    owner: 'PRD-SEC-002 (the single filter on the native download actions); SEL supplies the rule',
    decision: 'SINGLE-FILTER',
  };
}

/** SEL registers its download rule with SEC-002 at installation. */
export function registerDownloadRuleProvider() {
  return registerProvider('SEC-002.DownloadOwnership', {
    area: 'SEL',
    feature: 'PRD-SEL-002',
    name: 'seller documents',
    fn: downloadRuleAsync,
  });
}

/** The compliance review queue (section 11.1). */
export async function reviewQueueAsync({ storeId = 1, status = DOCUMENT_STATE.Uploaded } = {}) {
  const documents = (await documentRepo().getAllAsync((d) => (status === null || d.status === status)))
    .sort((a, b) => String(a.createdOnUtc).localeCompare(String(b.createdOnUtc)));
  const vendors = await repository('Vendor').getAllAsync(() => true);
  const types = await documentTypesAsync({ storeId });
  return {
    ok: true,
    documents: documents.map((d) => ({
      ...d,
      vendorName: vendors.find((v) => Number(v.id) === Number(d.vendorId))?.name ?? null,
    })),
    documentTypes: types,
    states: SM_SEL_03,
    uploadContext: UPLOAD_CONTEXT,
    expiryAlert: await alertLeadDaysAsync({ storeId }),
    pauseOnExpiry: await pauseOnExpiryAsync(storeId),
  };
}
