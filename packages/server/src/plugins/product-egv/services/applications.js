// PRD-EGV-002 Service applications (and the parts of EGV-004 and EGV-007 that run on them).
//
// Spec: docs/prd/modules/PRD-EGV.md section 7.2, SM-EGV-01, SM-EGV-02; BR-EGV-003 to BR-EGV-006,
// BR-EGV-016; AUD-EGV-001.
//
// EGV owns no override and no action filter: the upload check is ADM-008's under the EGV upload
// context (IC-ADM-08), the file access rule is a provider to the one SEC-002 download filter
// (IC-SEC-05), the shipment guard is a provider to the ORD-010 host (IC-ORD-11) and the order kind
// is a provider to the TRK-005 engine (IC-TRK-05). Messages go out through TRK-005 only.

import { repository, plainRepository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { publishAsync } from '../../../core/events.js';
import { checkUploadAsync, registerUploadContextAsync } from '../../product-adm/services/uploads.js';
import { recordUploadAsync } from '../../product-sec/services/edge.js';
import { registerShipmentGuard } from '../../product-ord/services/shipment-guard.js';
import { registerOrderKindProvider } from '../../product-trk/services/notifications.js';
import { sendEventAsync } from './notify.js';
import { featureEnabledAsync, featureOff, serviceConfigAsync } from './catalogue.js';

const now = () => new Date().toISOString();
const applicationRepo = () => repository('ServiceApplication');
const documentRepo = () => repository('ApplicationDocument');
const orderRepo = () => repository('Order');
const itemRepo = () => repository('OrderItem');
const downloadRepo = () => repository('Download');
const historyRepo = () => plainRepository('ApplicationHistory');
const moduleEventRepo = () => plainRepository('EgvModuleEvent');

export const APPLICATIONS_VIEW = 'EGov.Applications.View';
export const APPLICATIONS_MANAGE = 'EGov.Applications.CreateEditDelete';
export const UPLOAD_CONTEXT = 'egv-application-document';

/** SM-EGV-01. */
export const APPLICATION_STATE = {
  awaitingFee: 'AwaitingFee',
  underReview: 'UnderReview',
  resubmissionRequested: 'ResubmissionRequested',
  approved: 'Approved',
  rejected: 'Rejected',
  issued: 'Issued',
  closed: 'Closed',
  cancelled: 'Cancelled',
};

const ALLOWED = {
  [APPLICATION_STATE.awaitingFee]: [APPLICATION_STATE.underReview, APPLICATION_STATE.cancelled],
  [APPLICATION_STATE.underReview]: [
    APPLICATION_STATE.resubmissionRequested, APPLICATION_STATE.approved, APPLICATION_STATE.rejected,
  ],
  [APPLICATION_STATE.resubmissionRequested]: [APPLICATION_STATE.underReview],
  [APPLICATION_STATE.approved]: [APPLICATION_STATE.issued],
  [APPLICATION_STATE.issued]: [APPLICATION_STATE.closed],
  [APPLICATION_STATE.rejected]: [],
  [APPLICATION_STATE.closed]: [],
  [APPLICATION_STATE.cancelled]: [],
};

/** SM-EGV-02. */
export const DOCUMENT_STATE = {
  uploaded: 'Uploaded', accepted: 'Accepted', rejected: 'Rejected', replaced: 'Replaced',
};

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

const statusKeyOf = (status) => `Egv.Status.${status}`;

/** The EGV upload context, registered with ADM-008 (IC-ADM-08, BR-ADM-060). */
export async function registerUploadContext() {
  return registerUploadContextAsync({
    code: UPLOAD_CONTEXT,
    owningFeature: 'PRD-EGV-002',
    coveredActions: ['Nop.Web ShoppingCartController.UploadFileProductAttribute'],
    resolver: function egvServiceProduct(routeValues) {
      return routeValues?.egvService === true;
    },
    allowedExtensions: ['pdf', 'jpg', 'jpeg', 'png'],
    maxSizeKb: 4096,
    scanEnabled: true,
    failMode: 'reject',
  });
}

/* ------------------------------------------------------------- the application lifecycle --- */

async function historyAsync(applicationId, entry) {
  return historyRepo().insertAsync({
    applicationId: Number(applicationId), ...entry, atUtc: now(),
  });
}

/**
 * AC-EGV-002-01-01 and 01-02, SM-EGV-01 and SM-EGV-02: one ServiceApplication per order line of an
 * e-Government service, status AwaitingFee, one ApplicationDocument per uploaded file, and the
 * module event ServiceRequest.Submitted raised once.
 */
export async function createApplicationsForOrderAsync({
  orderId, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-EGV-002', storeId)) return featureOff('PRD-EGV-002');
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const items = await itemRepo().getAllAsync((i) => Number(i.orderId) === Number(orderId));
  const created = [];
  for (const item of items) {
    const product = await repository('Product').getByIdAsync(Number(item.productId));
    if (!product || product.egvService !== true) continue;
    const already = await applicationRepo().getOneAsync((a) => Number(a.orderItemId) === Number(item.id));
    if (already) { created.push(already); continue; }
    const config = await serviceConfigAsync(product.id);
    const application = await applicationRepo().insertAsync({
      orderId: order.id,
      orderItemId: item.id,
      productId: product.id,
      vendorId: product.vendorId,
      customerId: order.customerId ?? null,
      customerEmail: order.customerEmail ?? null,
      status: APPLICATION_STATE.awaitingFee,
      workflowDefinitionCode: config?.workflowDefinitionCode ?? null,
      workflowVersion: config?.workflowVersion ?? null,
      workflowCaseId: null,
      bookingId: null,
      issuedReference: null,
      identityCheck: null,
      rowVersion: 1,
      feeAmount: Number(item.unitPriceInclTax ?? item.unitPrice ?? product.price ?? 0),
      physicalOutput: product.isShipEnabled === true,
      createdOnUtc: now(),
    });
    await historyAsync(application.id, { status: APPLICATION_STATE.awaitingFee, note: 'application created with the order' });
    for (const upload of item.attributeFiles ?? []) {
      await documentRepo().insertAsync({
        applicationId: application.id,
        productAttributeMappingId: upload.productAttributeMappingId ?? null,
        name: upload.name ?? null,
        downloadId: upload.downloadId ?? null,
        downloadGuid: upload.downloadGuid ?? null,
        version: 1,
        status: DOCUMENT_STATE.uploaded,
        reason: null,
        decidedBy: null,
        decidedOnUtc: null,
        createdOnUtc: now(),
      });
    }
    // AC-EGV-002-01-02: raised once, for INT-003 and any other consumer. The payload is kept so
    // the module event can be read back the way INT-003 delivers it.
    const payload = {
      applicationId: application.id,
      serviceId: product.id,
      agencyId: product.vendorId,
      customerId: order.customerId ?? null,
      atUtc: now(),
    };
    await moduleEventRepo().insertAsync({ event: 'ServiceRequest.Submitted', payload, raisedOnUtc: now() });
    await publishAsync('ServiceRequest.Submitted', payload);
    // the workflow case (IC-ADM-01), held by WF-ENG
    await startCaseAsync({ applicationId: application.id });
    created.push(await applicationRepo().getByIdAsync(application.id));
  }
  return {
    ok: true,
    applications: created.map((a) => ({ id: a.id, status: a.status, orderItemId: a.orderItemId })),
    event: 'ServiceRequest.Submitted',
    stateModel: 'SM-EGV-01',
  };
}

/**
 * AC-EGV-002-05-01, IC-ADM-01 StartCase: the application runs as a case of the assigned
 * definition version, with the application id as business key and idempotency key.
 * Held by WF-ENG.
 */
export async function startCaseAsync({ applicationId }) {
  const application = await applicationRepo().getByIdAsync(Number(applicationId));
  if (!application) return { ok: false, message: 'no such application' };
  if (!application.workflowDefinitionCode) {
    return { ok: true, started: false, reason: 'no workflow definition is assigned to this service' };
  }
  // IC-ADM-01 StartCase. ADM-002 owns the engine; EGV never advances a case itself, and a problem
  // in the engine never stops the application: the request is recorded and the engine runner
  // (BR-ADM-011) picks it up.
  const { startCaseAsync: admStartCaseAsync } = await import('../../product-adm/services/workflow.js');
  let out;
  try {
    out = await admStartCaseAsync({
      definitionCode: application.workflowDefinitionCode,
      businessKey: { type: 'ServiceApplication', id: application.id },
      idempotencyKey: `egv-application-${application.id}`,
      variables: {
        applicationId: application.id,
        serviceId: application.productId,
        agencyId: application.vendorId,
        workflowVersion: application.workflowVersion,
      },
    });
  } catch (err) {
    out = { ok: false, queued: true, message: err.message };
  }
  const caseId = out?.case?.id ?? out?.caseId ?? null;
  if (caseId) {
    await applicationRepo().updateAsync({ ...application, workflowCaseId: caseId });
  }
  return {
    ok: out?.ok !== false,
    started: Boolean(caseId),
    caseId,
    answer: out,
    engine: 'PRD-ADM-002',
    contract: 'IC-ADM-01',
    heldBy: 'WF-ENG',
    label: 'Prototype default - decision WF-ENG pending',
  };
}

/** IC-ADM-01 Signal: EGV tells the case what happened; the engine decides what follows. */
async function signalCaseAsync({ application, signal, payload = {} }) {
  if (!application?.workflowCaseId) return { signalled: false, reason: 'no case' };
  try {
    const { signalCaseAsync: admSignalAsync } = await import('../../product-adm/services/workflow.js');
    // IC-ADM-01 CompleteTask / Signal: the step waiting on this signal is completed by name
    const out = await admSignalAsync({
      caseId: Number(application.workflowCaseId), stepId: signal, outcome: 'done', data: payload,
    });
    return { signalled: out?.ok !== false, answer: out };
  } catch (err) {
    return { signalled: false, reason: err.message };
  }
}

async function transitionAsync({
  application, to, reason = null, actor = null, storeId = 1, extra = {}, auditEvent = 'AUD-EGV-001',
}) {
  const from = application.status;
  const saved = await applicationRepo().updateAsync({
    ...application,
    ...extra,
    status: to,
    rowVersion: Number(application.rowVersion ?? 1) + 1,
  });
  await historyAsync(application.id, {
    status: to, from, reason, by: actor?.email ?? 'system',
  });
  await auditAsync({
    event: auditEvent,
    area: 'EGV',
    feature: 'PRD-EGV-002',
    entity: 'ServiceApplication',
    entityId: application.id,
    actor: actor?.email ?? 'system',
    before: { status: from },
    after: { status: to },
    reason,
    storeId,
  });
  // BR-EGV-016: the citizen is told by TRK-005, never by EGV
  const notified = await sendEventAsync({
    code: statusKeyOf(to),
    to: application.customerEmail,
    tokens: { Application: application.id, Status: to, Reason: reason ?? '' },
    storeId,
    feature: 'PRD-EGV-002',
  });
  return { application: saved, notified };
}

/**
 * AC-EGV-002-01-04, BR-EGV-003: the application leaves AwaitingFee only when the order is Paid.
 * The OrderPaidEvent consumer starts it; the reconciliation task repairs any miss.
 */
export async function onOrderPaidAsync({ orderId, storeId = 1 }) {
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  if (order.paymentStatus !== 'Paid') {
    return { ok: true, moved: 0, reason: `the order payment status is ${order.paymentStatus}` };
  }
  const rows = await applicationRepo().getAllAsync(
    (a) => Number(a.orderId) === Number(orderId) && a.status === APPLICATION_STATE.awaitingFee,
  );
  const moved = [];
  for (const application of rows) {
    const out = await transitionAsync({
      application, to: APPLICATION_STATE.underReview, reason: 'the fee was paid', storeId,
    });
    await signalCaseAsync({ application, signal: 'FeePaid' });
    // the officer queue is told (BR-EGV-016)
    await sendEventAsync({
      code: 'Egv.Core.ApplicationToReview',
      to: 'the agency officers',
      tokens: { Application: application.id, Agency: application.vendorId },
      storeId,
      feature: 'PRD-EGV-002',
    });
    // EGV-005: the fee becomes a remittance line
    const { createRemittanceLineAsync } = await import('./remittance.js');
    await createRemittanceLineAsync({ applicationId: application.id, storeId });
    moved.push(out.application.id);
  }
  return {
    ok: true, moved: moved.length, applications: moved, startedBy: 'the OrderPaidEvent consumer',
  };
}

/** BR-EGV-003: the reconciliation task, because a consumer's exception is swallowed. */
export async function runFeeReconciliationTaskAsync({ storeId = 1 } = {}) {
  const stuck = await applicationRepo().getAllAsync((a) => a.status === APPLICATION_STATE.awaitingFee);
  const repaired = [];
  for (const application of stuck) {
    const order = await orderRepo().getByIdAsync(Number(application.orderId));
    if (order?.paymentStatus !== 'Paid') continue;
    const out = await transitionAsync({
      application, to: APPLICATION_STATE.underReview, reason: 'repaired by the reconciliation task', storeId,
    });
    repaired.push(out.application.id);
  }
  return {
    ok: true, repaired: repaired.length, applications: repaired, task: 'EgvFeeReconciliationTask', rule: 'BR-EGV-003',
  };
}

/** AC-EGV-002-01-05: a cancelled order cancels the application. */
export async function onOrderCancelledAsync({ orderId, storeId = 1 }) {
  const rows = await applicationRepo().getAllAsync(
    (a) => Number(a.orderId) === Number(orderId) && a.status === APPLICATION_STATE.awaitingFee,
  );
  const cancelled = [];
  for (const application of rows) {
    const out = await transitionAsync({
      application, to: APPLICATION_STATE.cancelled, reason: 'the order was cancelled', storeId,
    });
    cancelled.push(out.application.id);
  }
  return { ok: true, cancelled: cancelled.length, applications: cancelled };
}

/* --------------------------------------------------------------------- the documents ------- */

/**
 * AC-EGV-002-02-01 and 02-02: the upload goes through the ADM-008 policy of the EGV context (the
 * stricter of the attribute limits and the context policy), then the file is a native Download
 * whose ownership SEC-002 records, and EGV links the Download to the ApplicationDocument.
 */
export async function uploadDocumentAsync({
  applicationId = null,
  productId = null,
  productAttributeMappingId,
  fileName,
  bytes = Buffer.alloc(0),
  contentType = null,
  customer = null,
  storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-EGV-002', storeId)) return featureOff('PRD-EGV-002');
  const mapping = await repository('ProductAttributeMapping').getByIdAsync(Number(productAttributeMappingId));
  if (!mapping) return { ok: false, message: 'no such product attribute' };
  const check = await checkUploadAsync({
    action: 'Nop.Web ShoppingCartController.UploadFileProductAttribute',
    contextCode: UPLOAD_CONTEXT,
    routeValues: { egvService: true, productId: productId ?? mapping.productId },
    fileName,
    contentType,
    bytes,
    nativeLimit: {
      allowedExtensions: mapping.validationFileAllowedExtensions ?? null,
      maxSizeKb: mapping.validationFileMaximumSize ?? null,
    },
    actor: customer?.email ?? 'citizen',
  });
  if (check.ok !== true) {
    return {
      ...check, storedAnything: false, checkedBy: 'PRD-ADM-008', rule: 'BR-ADM-060 / BR-EGV-004',
    };
  }
  const download = await downloadRepo().insertAsync({
    downloadGuid: `egv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    filename: fileName,
    contentType,
    extension: String(fileName).split('.').pop(),
    isNew: true,
    createdOnUtc: now(),
  });
  const ownership = await recordUploadAsync({
    action: 'Nop.Web ShoppingCartController.UploadFileProductAttribute',
    downloadGuid: download.downloadGuid,
    customerId: customer?.id ?? null,
    productId: productId ?? mapping.productId,
    storeId,
  });
  const existing = applicationId
    ? await documentRepo().getAllAsync((d) => Number(d.applicationId) === Number(applicationId)
      && Number(d.productAttributeMappingId) === Number(productAttributeMappingId))
    : [];
  const version = existing.length === 0
    ? 1
    : Math.max(...existing.map((d) => Number(d.version ?? 1))) + 1;
  for (const old of existing.filter((d) => d.status === DOCUMENT_STATE.rejected)) {
    await documentRepo().updateAsync({ ...old, status: DOCUMENT_STATE.replaced });
  }
  const document = applicationId
    ? await documentRepo().insertAsync({
      applicationId: Number(applicationId),
      productAttributeMappingId: Number(productAttributeMappingId),
      name: mapping.productAttributeName,
      downloadId: download.id,
      downloadGuid: download.downloadGuid,
      version,
      status: DOCUMENT_STATE.uploaded,
      reason: null,
      decidedBy: null,
      decidedOnUtc: null,
      createdOnUtc: now(),
    })
    : null;
  if (applicationId) {
    const application = await applicationRepo().getByIdAsync(Number(applicationId));
    if (application?.status === APPLICATION_STATE.resubmissionRequested) {
      await transitionAsync({
        application,
        to: APPLICATION_STATE.underReview,
        reason: 'a replacement document was uploaded',
        actor: customer,
        storeId,
      });
    }
  }
  return {
    ok: true,
    document,
    download: { id: download.id, downloadGuid: download.downloadGuid, filename: download.filename },
    ownershipRecordedBy: 'PRD-SEC-002',
    ownership: ownership.ownership ?? null,
    checkedBy: 'PRD-ADM-008',
    version,
  };
}

/**
 * AC-EGV-002-02-03, BR-EGV-004: the file access rule, as a provider to the one SEC-002 download
 * filter. Only the uploading citizen, a user of the owning agency and an administrator may open it.
 */
export function registerDownloadRule() {
  return registerProvider('IC-SEC-05', {
    area: 'EGV',
    feature: 'PRD-EGV-002',
    name: 'an e-Government application document',
    fn: async ({ downloadGuid, requester = null, ownership = null }) => {
      const document = await documentRepo().getOneAsync((d) => d.downloadGuid === downloadGuid);
      if (!document) return { claimed: false };
      const application = await applicationRepo().getByIdAsync(Number(document.applicationId));
      if (!application) return { claimed: false };
      const administrator = (requester?.roles ?? []).includes('Administrators');
      const uploader = requester?.id
        && (Number(ownership?.customerId ?? -1) === Number(requester.id)
          || Number(application.customerId ?? -1) === Number(requester.id));
      const ownAgency = requester?.vendorId
        && Number(application.vendorId) === Number(requester.vendorId);
      if (administrator || uploader || ownAgency) {
        return {
          claimed: true,
          decision: 'Allow',
          reason: administrator
            ? 'an administrator'
            : (uploader ? 'the citizen who uploaded it' : 'a user of the owning agency'),
        };
      }
      return {
        claimed: true,
        decision: 'Deny',
        reason: 'an e-Government application document is served only to the citizen who uploaded it, the owning agency and administrators',
      };
    },
  });
}

/** AC-EGV-002-03-01: a document decision. A rejection needs a reason (BR-EGV-006). */
export async function decideDocumentAsync({
  documentId, decision, reason = null, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-EGV-002', storeId)) return featureOff('PRD-EGV-002');
  if (!await authorizeAsync(APPLICATIONS_MANAGE, customer)) return denied(APPLICATIONS_MANAGE);
  const document = await documentRepo().getByIdAsync(Number(documentId));
  if (!document) return { ok: false, message: 'no such document' };
  const application = await applicationRepo().getByIdAsync(Number(document.applicationId));
  if (!application) return { ok: false, message: 'no such application' };
  if (Number(application.vendorId) !== Number(customer?.vendorId)) {
    return {
      ok: false, refused: true, messageKey: 'Egv.NotYourAgency', message: resource('Egv.NotYourAgency'),
    };
  }
  if (![DOCUMENT_STATE.accepted, DOCUMENT_STATE.rejected].includes(decision)) {
    return { ok: false, message: 'a document is Accepted or Rejected' };
  }
  if (decision === DOCUMENT_STATE.rejected && !reason) {
    return { ok: false, message: 'a rejection records a reason (BR-EGV-006)', rule: 'BR-EGV-006' };
  }
  const saved = await documentRepo().updateAsync({
    ...document,
    status: decision,
    reason,
    decidedBy: customer?.email ?? null,
    decidedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-EGV-001',
    area: 'EGV',
    feature: 'PRD-EGV-002',
    entity: 'ApplicationDocument',
    entityId: saved.id,
    actor: customer?.email ?? null,
    before: { status: document.status },
    after: { status: decision },
    reason,
    storeId,
  });
  await signalCaseAsync({ application, signal: `Document${decision}`, payload: { documentId: saved.id } });
  return { ok: true, document: saved, rule: 'BR-EGV-006' };
}

/** AC-EGV-002-03-01: the officer requests resubmission after rejecting a document. */
export async function requestResubmissionAsync({
  applicationId, documentId, reason, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(APPLICATIONS_MANAGE, customer)) return denied(APPLICATIONS_MANAGE);
  if (!reason) return { ok: false, message: 'a resubmission request records a reason (BR-EGV-006)' };
  const application = await applicationRepo().getByIdAsync(Number(applicationId));
  if (!application) return { ok: false, message: 'no such application' };
  if (!(ALLOWED[application.status] ?? []).includes(APPLICATION_STATE.resubmissionRequested)) {
    return {
      ok: false,
      rejected: true,
      from: application.status,
      to: APPLICATION_STATE.resubmissionRequested,
      stateModel: 'SM-EGV-01',
      message: `SM-EGV-01: ${application.status} to ResubmissionRequested is not an allowed transition.`,
    };
  }
  const document = documentId ? await documentRepo().getByIdAsync(Number(documentId)) : null;
  if (!document || document.status !== DOCUMENT_STATE.rejected) {
    return {
      ok: false,
      message: 'a resubmission request follows a document rejected with a reason',
      guard: 'a document Rejected with reason',
    };
  }
  const out = await transitionAsync({
    application, to: APPLICATION_STATE.resubmissionRequested, reason, actor: customer, storeId,
  });
  const notified = await sendEventAsync({
    code: 'Egv.Core.ResubmissionRequested',
    to: application.customerEmail,
    tokens: { Application: application.id, Reason: reason },
    storeId,
    feature: 'PRD-EGV-002',
  });
  return {
    ok: true,
    application: out.application,
    messageKey: 'Egv.ResubmissionRequested',
    message: resource('Egv.ResubmissionRequested'),
    notified,
    documentStaysStored: { id: document.id, status: document.status },
  };
}

/**
 * AC-EGV-002-03-03, BR-EGV-005: approval needs every required document Accepted and every workflow
 * step before approval complete.
 */
export async function approveAsync({
  applicationId, customer = null, storeId = 1, rowVersion = null,
}) {
  if (!await authorizeAsync(APPLICATIONS_MANAGE, customer)) return denied(APPLICATIONS_MANAGE);
  const application = await applicationRepo().getByIdAsync(Number(applicationId));
  if (!application) return { ok: false, message: 'no such application' };
  const concurrency = concurrencyCheck(application, rowVersion);
  if (concurrency) return concurrency;
  if (!(ALLOWED[application.status] ?? []).includes(APPLICATION_STATE.approved)) {
    return {
      ok: false,
      rejected: true,
      from: application.status,
      stateModel: 'SM-EGV-01',
      message: `SM-EGV-01: ${application.status} to Approved is not an allowed transition.`,
    };
  }
  const documents = await documentRepo().getAllAsync((d) => Number(d.applicationId) === application.id);
  const required = await repository('ProductAttributeMapping').getAllAsync(
    (a) => Number(a.productId) === Number(application.productId) && a.isRequired !== false,
  );
  const notAccepted = required.filter((mapping) => {
    const versions = documents.filter(
      (d) => Number(d.productAttributeMappingId) === Number(mapping.id) && d.status !== DOCUMENT_STATE.replaced,
    );
    return versions.length === 0 || !versions.some((d) => d.status === DOCUMENT_STATE.accepted);
  });
  if (notAccepted.length > 0) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Egv.DocumentsNotAccepted',
      message: resource('Egv.DocumentsNotAccepted'),
      notAccepted: notAccepted.map((m) => m.productAttributeName),
      rule: 'BR-EGV-005',
    };
  }
  // BR-EGV-005: the workflow steps before approval
  if (application.workflowCaseId) {
    const { caseAsync } = await import('../../product-adm/services/workflow.js');
    const caseRow = await caseAsync(Number(application.workflowCaseId));
    const stepsBefore = caseRow?.stepsBeforeApprovalComplete;
    if (stepsBefore === false) {
      return {
        ok: false,
        refused: true,
        message: 'The workflow steps before approval are not complete.',
        rule: 'BR-EGV-005',
        heldBy: 'WF-ENG',
      };
    }
  }
  const out = await transitionAsync({
    application, to: APPLICATION_STATE.approved, reason: 'approved', actor: customer, storeId,
  });
  await signalCaseAsync({ application, signal: 'Approved' });
  return { ok: true, application: out.application, rule: 'BR-EGV-005' };
}

const concurrencyCheck = (application, rowVersion) => {
  if (rowVersion === null || rowVersion === undefined) return null;
  if (Number(rowVersion) === Number(application.rowVersion ?? 1)) return null;
  return {
    ok: false,
    conflict: true,
    rowsAffected: 0,
    currentRowVersion: Number(application.rowVersion ?? 1),
    expectedRowVersion: Number(rowVersion),
    currentValues: { ...application },
    message: 'The application was changed after you opened it. Reload it and try again.',
    rule: 'section 12.4',
  };
};

/**
 * AC-EGV-002-03-04: a rejection with a reason, and the refund trigger when
 * EgvServiceConfig.RefundOnRejection is on (IC-RET-04, source type ApplicationRejected).
 */
export async function rejectAsync({
  applicationId, reason, customer = null, storeId = 1, rowVersion = null,
}) {
  if (!await authorizeAsync(APPLICATIONS_MANAGE, customer)) return denied(APPLICATIONS_MANAGE);
  if (!reason) return { ok: false, message: 'a rejection records a reason (BR-EGV-006)' };
  const application = await applicationRepo().getByIdAsync(Number(applicationId));
  if (!application) return { ok: false, message: 'no such application' };
  const concurrency = concurrencyCheck(application, rowVersion);
  if (concurrency) return concurrency;
  if (!(ALLOWED[application.status] ?? []).includes(APPLICATION_STATE.rejected)) {
    return {
      ok: false, rejected: true, from: application.status, stateModel: 'SM-EGV-01', message: `SM-EGV-01: ${application.status} to Rejected is not an allowed transition.`,
    };
  }
  const out = await transitionAsync({
    application, to: APPLICATION_STATE.rejected, reason, actor: customer, storeId,
  });
  const config = await serviceConfigAsync(application.productId);
  let refundTrigger = null;
  if (config?.refundOnRejection === true) {
    const [ret] = providers('IC-RET-04');
    refundTrigger = ret?.fn
      ? await ret.fn({
        // BR-RET-042: the source type belongs to this feature, and RET-005 checks that
        sourceModule: 'PRD-EGV-002',
        sourceType: 'ApplicationRejected',
        sourceId: application.id,
        orderId: application.orderId,
        // EGV computes the amount: what was paid for that service line
        lines: [{ orderItemId: application.orderItemId, amount: Number(application.feeAmount ?? 0) }],
        amount: Number(application.feeAmount ?? 0),
        reason,
        storeId,
      })
      : { ok: false, message: 'RET-005 is not installed' };
  }
  await signalCaseAsync({ application, signal: 'Rejected' });
  return {
    ok: true,
    application: out.application,
    refundOnRejection: config?.refundOnRejection === true,
    refundTrigger,
    contract: 'IC-RET-04',
  };
}

/** AC-EGV-002-03-05: the issued reference; Closed at once without a physical output. */
export async function recordIssueAsync({
  applicationId, issuedReference, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(APPLICATIONS_MANAGE, customer)) return denied(APPLICATIONS_MANAGE);
  if (!issuedReference) return { ok: false, message: 'the issued document reference is required' };
  const application = await applicationRepo().getByIdAsync(Number(applicationId));
  if (!application) return { ok: false, message: 'no such application' };
  if (!(ALLOWED[application.status] ?? []).includes(APPLICATION_STATE.issued)) {
    return {
      ok: false, rejected: true, from: application.status, stateModel: 'SM-EGV-01', message: `SM-EGV-01: ${application.status} to Issued is not an allowed transition.`,
    };
  }
  const out = await transitionAsync({
    application,
    to: APPLICATION_STATE.issued,
    reason: `issued as ${issuedReference}`,
    actor: customer,
    storeId,
    extra: { issuedReference },
  });
  await signalCaseAsync({ application, signal: 'Issued', payload: { issuedReference } });
  if (application.physicalOutput !== true) {
    const closed = await transitionAsync({
      application: out.application, to: APPLICATION_STATE.closed, reason: 'no physical output', actor: customer, storeId,
    });
    return {
      ok: true, application: closed.application, physicalOutput: false, nextStep: 'closed',
    };
  }
  return {
    ok: true, application: out.application, physicalOutput: true, nextStep: 'EGV-004 hand-over for delivery',
  };
}

/* ---------------------------------------------------------------- reads and providers ----- */

export async function applicationAsync({ applicationId, customer = null, storeId = 1 }) {
  const application = await applicationRepo().getByIdAsync(Number(applicationId));
  if (!application) return { ok: false, message: 'no such application' };
  const own = customer?.id && Number(application.customerId) === Number(customer.id);
  const staff = customer ? await authorizeAsync(APPLICATIONS_VIEW, customer) : false;
  if (!own && !staff) return denied(APPLICATIONS_VIEW);
  if (staff && !own && customer?.vendorId && Number(application.vendorId) !== Number(customer.vendorId)
      && !(customer.roles ?? []).includes('Administrators')) {
    return {
      ok: false, refused: true, messageKey: 'Egv.NotYourAgency', message: resource('Egv.NotYourAgency'),
    };
  }
  const documents = await documentRepo().getAllAsync((d) => Number(d.applicationId) === application.id);
  const history = await historyRepo().getAllAsync((h) => Number(h.applicationId) === application.id);
  const shipment = await repository('Shipment').getOneAsync(
    (s) => Number(s.orderId) === Number(application.orderId),
  );
  const booking = application.bookingId
    ? await repository('Booking').getByIdAsync(Number(application.bookingId))
    : null;
  return {
    ok: true,
    application: {
      id: application.id,
      status: application.status,
      statusText: resource(statusKeyOf(application.status)),
      issuedReference: application.issuedReference,
      rowVersion: application.rowVersion,
      feeAmount: application.feeAmount,
      vendorId: application.vendorId,
      productId: application.productId,
      workflowCaseId: application.workflowCaseId,
    },
    documents: documents.map((d) => ({
      id: d.id, name: d.name, version: d.version, status: d.status, reason: d.reason,
    })),
    history: history.map((h) => ({
      status: h.status, from: h.from ?? null, reason: h.reason ?? null, by: h.by ?? null, atUtc: h.atUtc, note: h.note ?? null,
    })),
    appointment: booking
      ? { bookingId: booking.id, slotId: booking.slotId, status: booking.status }
      : null,
    shipment: shipment
      ? { id: shipment.id, trackingNumber: shipment.trackingNumber ?? null, status: shipment.status ?? null }
      : null,
  };
}

export async function myApplicationsAsync({ customer = null, storeId = 1 }) {
  if (!await featureEnabledAsync('PRD-EGV-002', storeId)) return featureOff('PRD-EGV-002');
  if (!customer?.id) return { ok: false, message: 'sign in to see your applications' };
  const rows = await applicationRepo().getAllAsync((a) => Number(a.customerId) === Number(customer.id));
  return {
    ok: true,
    applications: rows.map((a) => ({
      id: a.id, status: a.status, statusText: resource(statusKeyOf(a.status)), productId: a.productId, issuedReference: a.issuedReference,
    })),
  };
}

export async function applicationQueueAsync({ customer = null, status = null, storeId = 1 }) {
  if (!await featureEnabledAsync('PRD-EGV-002', storeId)) return featureOff('PRD-EGV-002');
  if (!await authorizeAsync(APPLICATIONS_VIEW, customer)) return denied(APPLICATIONS_VIEW);
  const administrator = (customer?.roles ?? []).includes('Administrators');
  const rows = await applicationRepo().getAllAsync((a) => (administrator
    ? true : Number(a.vendorId) === Number(customer?.vendorId))
    && (status ? a.status === status : true));
  return {
    ok: true,
    scopedToAgency: administrator ? null : Number(customer?.vendorId ?? 0),
    applications: rows.map((a) => ({
      id: a.id, status: a.status, vendorId: a.vendorId, productId: a.productId, createdOnUtc: a.createdOnUtc,
    })),
  };
}

export const applicationsAsync = (filter = {}) => applicationRepo().getAllAsync(
  (a) => (filter.orderId ? Number(a.orderId) === Number(filter.orderId) : true)
    && (filter.status ? a.status === filter.status : true),
);
export const documentsAsync = (applicationId) => documentRepo()
  .getAllAsync((d) => Number(d.applicationId) === Number(applicationId));
export const applicationHistoryAsync = (applicationId) => historyRepo()
  .getAllAsync((h) => Number(h.applicationId) === Number(applicationId));
export const applicationByItemAsync = (orderItemId) => applicationRepo()
  .getOneAsync((a) => Number(a.orderItemId) === Number(orderItemId));
export const saveApplicationAsync = (row) => applicationRepo().updateAsync(row);
export const recordHistoryAsync = historyAsync;
export const moduleEventsAsync = (event = null) => moduleEventRepo()
  .getAllAsync((e) => (event ? e.event === event : true));
export { transitionAsync, signalCaseAsync };

/**
 * AC-EGV-004-02-02, BR-EGV-008: the shipment guard, as a provider to the ORD-010 host. A shipment
 * for an e-Government order line is allowed only when its application is Issued.
 */
export function registerShipmentGuardProvider() {
  return registerShipmentGuard({
    area: 'EGV',
    feature: 'PRD-EGV-004',
    name: 'an e-Government document is sent only once it is issued',
    order: 150,
    fn: async ({ order }) => {
      const items = await itemRepo().getAllAsync((i) => Number(i.orderId) === Number(order?.id));
      for (const item of items) {
        // eslint-disable-next-line no-await-in-loop
        const application = await applicationByItemAsync(item.id);
        if (!application) continue;
        if (application.status !== APPLICATION_STATE.issued) {
          // the host reads ok === false as a refusal (BR-ORD-055)
          return {
            ok: false,
            messageKey: 'Egv.ShipmentNotAllowed',
            message: resource('Egv.ShipmentNotAllowed'),
            reason: `application ${application.id} is ${application.status}, not Issued`,
            rule: 'BR-EGV-008',
          };
        }
      }
      return { ok: true };
    },
  });
}

/**
 * AC-EGV-002-04-03, IC-TRK-05: the order-kind provider. e-Government when every line is an
 * e-Government service line, none when the order holds any other line. EGV sends nothing itself.
 */
export function registerOrderKind() {
  return registerOrderKindProvider({
    owningModule: 'Product.EGV',
    kind: 'e-Government',
    fn: async (order) => {
      const items = await itemRepo().getAllAsync((i) => Number(i.orderId) === Number(order?.id));
      if (items.length === 0) return null;
      for (const item of items) {
        // eslint-disable-next-line no-await-in-loop
        const product = await repository('Product').getByIdAsync(Number(item.productId));
        if (!product || product.egvService !== true) return null;
      }
      return 'e-Government';
    },
  });
}
