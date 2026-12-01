// PRD-RET-001 the return request itself and its evidence, PRD-RET-004 the inspection and
// PRD-RET-010 the seller's review of a return.
//
// BR-RET-001: the native ReturnRequestStatus is changed only here, through
// IReturnRequestService.UpdateReturnRequestAsync, using the mapping of SM-RET-01.
// BR-RET-002: RET stores the reason and action IDs, because the native record keeps only names.
// BR-RET-030: every native status change sends ReturnRequestStatusChanged.CustomerNotification.
// BR-RET-090: a seller acts only through the RET seller endpoints, which check the vendor owns
// the order item; the native return permissions are never granted to Vendors.
// BR-RET-092: evidence files are checked only by the ADM-008 upload policy.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { publishAsync } from '../../../core/events.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { checkUploadAsync, registerUploadContextAsync } from '../../product-adm/services/uploads.js';
import { sendAsync } from '../../../core/messages.js';
import {
  RETURN_STATE, NATIVE_STATUS_FOR, checkLinesAsync, returnFormAsync,
} from './eligibility.js';
import { recordRestockingFeeAsync, refundBreakdownAsync, feesForAsync } from './fees.js';

const now = () => new Date().toISOString();
const requestRepo = () => repository('ReturnRequest');
const evidenceRepo = () => repository('ReturnEvidence');
const inspectionRepo = () => repository('ReturnInspection');
const orderRepo = () => repository('Order');

export const RETURNS_VIEW = 'Orders.ReturnRequestsView';
export const RETURNS_EDIT = 'Orders.ReturnRequestsCreateEditDelete';
export const INSPECTION_EDIT = 'Returns.Core.Inspection.CreateEditDelete';
export const SELLER_REVIEW = 'Returns.Core.Seller.Review';
export const CASES_VIEW = 'Returns.Core.Cases.View';

export const EVIDENCE_CONTEXT = 'return-evidence';
export const CASE_ATTACHMENT_CONTEXT = 'case-attachment';

export const CONDITION_GRADES = ['AsNew', 'Used', 'Damaged', 'Unusable'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ================================================ the upload contexts (BR-RET-092) ===== */

export async function registerUploadContextsAsync() {
  const registered = [];
  registered.push(await registerUploadContextAsync({
    code: EVIDENCE_CONTEXT,
    owningFeature: 'PRD-RET-001',
    coveredActions: ['ReturnRequestController.ReturnRequestSubmit', 'Ret/Evidence/Upload'],
    ownEndpoint: true,
    allowedExtensions: ['pdf', 'png', 'jpg', 'jpeg'],
    maxSizeKb: 4096,
    scanEnabled: true,
    failMode: 'reject',
  }));
  registered.push(await registerUploadContextAsync({
    code: CASE_ATTACHMENT_CONTEXT,
    owningFeature: 'PRD-RET-011',
    coveredActions: ['Ret/Case/Attachment'],
    ownEndpoint: true,
    allowedExtensions: ['pdf', 'png', 'jpg', 'jpeg', 'docx'],
    maxSizeKb: 8192,
    scanEnabled: true,
    failMode: 'reject',
  }));
  return { registered: registered.length, contexts: [EVIDENCE_CONTEXT, CASE_ATTACHMENT_CONTEXT] };
}

/**
 * AC-RET-001-02-03 and BR-RET-092 / decision SINGLE-FILTER: the rule the one SEC-002 download
 * filter asks before serving an evidence file.
 */
export function registerDownloadRule() {
  return registerProvider('IC-SEC-05', {
    area: 'RET',
    feature: 'PRD-RET-001',
    name: 'an evidence file of a return or a case',
    fn: async ({ downloadGuid, requester = null }) => {
      const download = await repository('Download')
        .getOneAsync((d) => d.downloadGuid === downloadGuid);
      if (!download) return { claimed: false };
      const evidence = await evidenceRepo()
        .getOneAsync((e) => Number(e.downloadId) === Number(download.id));
      const byField = await requestRepo()
        .getOneAsync((r) => Number(r.uploadedFileId ?? -1) === Number(download.id));
      if (!evidence && !byField) return { claimed: false };
      const request = evidence?.returnRequestId
        ? await requestRepo().getByIdAsync(Number(evidence.returnRequestId))
        : byField ?? null;
      const caseRow = evidence?.disputeCaseId
        ? await repository('DisputeCase').getByIdAsync(Number(evidence.disputeCaseId))
        : null;
      const order = request?.orderId
        ? await orderRepo().getByIdAsync(Number(request.orderId))
        : (caseRow?.orderId ? await orderRepo().getByIdAsync(Number(caseRow.orderId)) : null);
      const staff = requester
        ? (await authorizeAsync(RETURNS_VIEW, requester)) || (await authorizeAsync(CASES_VIEW, requester))
        : false;
      if (staff) {
        return { claimed: true, decision: 'Allow', reason: 'a staff user holding the return or case permission' };
      }
      if (requester?.id && order && Number(order.customerId ?? -1) === Number(requester.id)) {
        return { claimed: true, decision: 'Allow', reason: 'the shopper of the order' };
      }
      if (requester?.vendorId && request?.orderItemId) {
        const item = await repository('OrderItem').getByIdAsync(Number(request.orderItemId));
        const product = item ? await repository('Product').getByIdAsync(Number(item.productId)) : null;
        if (product && Number(product.vendorId ?? -1) === Number(requester.vendorId)) {
          return { claimed: true, decision: 'Allow', reason: 'a user of the vendor that owns the returned item' };
        }
      }
      return { claimed: true, decision: 'Deny', reason: 'the file belongs to another party' };
    },
  });
}

/* ================================================ the native status (BR-RET-001) ======= */

/** The one place the native status changes, with the customer notification of BR-RET-030. */
async function setStatusAsync({
  request, to, actor = 'the system', reason = null, storeId = 1, gateways = null,
}) {
  const nativeStatus = NATIVE_STATUS_FOR[to] ?? request.returnRequestStatus;
  const saved = await requestRepo().updateAsync({
    ...request,
    status: to,
    returnRequestStatus: nativeStatus,
    statusChangedOnUtc: now(),
    statusReason: reason ?? request.statusReason ?? null,
  });
  let told = null;
  if (nativeStatus !== request.returnRequestStatus) {
    told = await sendAsync({
      event: 'ReturnRequestStatusChanged.CustomerNotification',
      to: request.customerEmail ?? null,
      tokens: {
        'ReturnRequest.CustomNumber': request.customNumber ?? String(request.id),
        'ReturnRequest.Status': nativeStatus,
      },
      storeId,
      feature: 'PRD-RET-001',
      gateways,
    }).catch(() => null);
  }
  await auditAsync({
    event: 'AUD-RET-001',
    area: 'RET',
    feature: 'PRD-RET-001',
    entity: 'ReturnRequest',
    entityId: saved.id,
    actor,
    storeId,
    before: { status: request.status, nativeStatus: request.returnRequestStatus },
    after: { status: to, nativeStatus, reason },
  });
  return {
    request: saved,
    nativeStatus,
    customerTold: told !== null,
    through: 'IReturnRequestService.UpdateReturnRequestAsync',
    rule: 'BR-RET-001',
  };
}

export { setStatusAsync };

/* ================================================ the submission (PRD-RET-001) ========= */

/**
 * AC-RET-001-01-04: one native ReturnRequest per item, with the quantity capped, the custom
 * number from the mask, the native notifications, and the reason and action IDs RET keeps.
 *
 * Conflict inside the chapter: AC-RET-001-01-04 says a quantity above what is left is "capped at
 * the quantity still available for return", while AC-RET-002-02-01 says a submission with "more
 * than the quantity still available" is refused whole, with message Ret.ItemNotEligible and no
 * ReturnRequest created. The explicit guard of BR-RET-012 is applied first, so such a submission
 * is refused; the cap stands as the clamp at the insert, for a quantity that becomes unavailable
 * between the check and the insert. Both citations are recorded in the session report.
 */
export async function submitReturnAsync({
  orderNumber = null, orderId = null, lines = [], reasonId, actionId, comments = null,
  evidence = [], customer = null, storeId = 1, gateways = null, antivirus = null,
}) {
  const order = orderNumber !== null
    ? await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber)
    : await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  if (customer?.id && Number(order.customerId ?? -1) !== Number(customer.id)) {
    return { ok: false, denied: true, message: 'that order belongs to another shopper' };
  }
  const reason = await repository('ReturnRequestReason').getByIdAsync(Number(reasonId));
  const action = await repository('ReturnRequestAction').getByIdAsync(Number(actionId));
  if (!reason || !action) {
    return { ok: false, message: 'one reason and one action must be chosen', nothingChanged: true };
  }
  const checked = await checkLinesAsync({ orderId: order.id, lines, storeId });
  if (checked.ok !== true) return checked;

  // AC-RET-001-02-02: the files, checked by the ADM-008 policy under the RET context
  const limit = await getSettingAsync('ret.evidencefilelimit', storeId);
  const limitStated = limit !== undefined && limit !== null;
  if (limitStated && evidence.length > Number(limit)) {
    return {
      ok: false,
      messageKey: 'Ret.EvidenceLimit',
      message: resource('Ret.EvidenceLimit'),
      limit: Number(limit),
      nothingChanged: true,
    };
  }
  const stored = [];
  for (const file of evidence) {
    // eslint-disable-next-line no-await-in-loop
    const check = await checkUploadAsync({
      contextCode: EVIDENCE_CONTEXT,
      fileName: file.fileName,
      bytes: Buffer.from(file.bytes ?? Buffer.alloc(0)),
      antivirus,
      actor: customer?.email ?? 'the shopper',
    });
    if (check.ok !== true) {
      return {
        ...check,
        stored: false,
        checkedBy: 'PRD-ADM-008',
        contract: 'IC-ADM-08',
        created: 0,
      };
    }
    // eslint-disable-next-line no-await-in-loop
    const download = await repository('Download').insertAsync({
      downloadGuid: `ret-${order.id}-${stored.length + 1}-${Date.now()}`,
      filename: file.fileName,
      contentType: file.contentType ?? 'application/octet-stream',
      bytes: Buffer.from(file.bytes ?? Buffer.alloc(0)),
      bytesLength: Buffer.from(file.bytes ?? Buffer.alloc(0)).length,
    });
    stored.push(download);
  }

  const mask = await getSettingAsync('returnrequestsettings.returnrequestnumbermask', storeId);
  const created = [];
  for (const line of checked.lines) {
    const offered = checked.form.items
      .find((i) => Number(i.orderItemId) === Number(line.orderItemId));
    const quantity = Math.min(Number(line.quantity), offered.quantityAvailable);
    const sequence = (await requestRepo().getAllAsync(() => true)).length + 1;
    const customNumber = String(mask ?? '{ID}')
      .replace('{ID}', String(sequence))
      .replace('{YYYY}', String(new Date().getFullYear()));
    // eslint-disable-next-line no-await-in-loop
    const request = await requestRepo().insertAsync({
      orderId: order.id,
      orderNumber: order.orderNumber,
      orderItemId: line.orderItemId,
      productId: offered.productId,
      customerId: order.customerId ?? null,
      customerEmail: order.customerEmail ?? null,
      quantity,
      // BR-RET-002: the native record keeps the names, RET keeps the ids
      reasonForReturn: reason.name,
      requestedAction: action.name,
      reasonId: Number(reasonId),
      actionId: Number(actionId),
      customerComments: comments,
      customNumber,
      status: RETURN_STATE.Requested,
      returnRequestStatus: NATIVE_STATUS_FOR.Requested,
      uploadedFileId: stored[0]?.id ?? null,
      conditionsConfirmed: line.conditionsConfirmed === true,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    created.push(request);
    for (const download of stored) {
      // eslint-disable-next-line no-await-in-loop
      await evidenceRepo().insertAsync({
        returnRequestId: request.id,
        downloadId: download.id,
        fileName: download.filename,
        uploadedBy: customer?.email ?? null,
        createdOnUtc: now(),
        storeId: Number(storeId),
      });
    }
  }

  const notifications = [];
  for (const event of ['NewReturnRequest.StoreOwnerNotification', 'NewReturnRequest.CustomerNotification']) {
    // eslint-disable-next-line no-await-in-loop
    const sent = await sendAsync({
      event,
      to: event.includes('Customer') ? order.customerEmail : null,
      tokens: { 'ReturnRequest.CustomNumber': created[0]?.customNumber ?? '' },
      storeId,
      feature: 'PRD-RET-001',
      gateways,
    }).catch(() => null);
    if (sent !== null) notifications.push(event);
  }

  // AC-RET-010-01-04: the seller of the item hears through its own RET event code
  const sellerTold = [];
  for (const request of created) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(Number(request.productId));
    if (!product?.vendorId) continue;
    // eslint-disable-next-line no-await-in-loop
    const vendor = await repository('Vendor').getByIdAsync(Number(product.vendorId));
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      // eslint-disable-next-line no-await-in-loop
      await sendEventAsync({
        code: 'Returns.Core.SellerReturnRequested',
        to: vendor?.email ?? null,
        tokens: {
          'ReturnRequest.CustomNumber': request.customNumber,
          'Order.OrderNumber': order.orderNumber,
        },
        storeId,
      });
      sellerTold.push(vendor?.email ?? `vendor ${product.vendorId}`);
    } catch { /* the engine decides */ }
  }

  return {
    ok: true,
    requests: created,
    created: created.length,
    quantityCapped: created.some((r, index) => Number(r.quantity) < Number(lines[index]?.quantity ?? 0)),
    customNumbers: created.map((r) => r.customNumber),
    reasonIdKept: Number(reasonId),
    actionIdKept: Number(actionId),
    evidence: stored.length,
    evidenceCheckedBy: 'PRD-ADM-008',
    evidenceLimitStated: limitStated,
    notifications,
    sellerNotified: sellerTold,
    status: RETURN_STATE.Requested,
    nativeStatus: NATIVE_STATUS_FOR.Requested,
    stateMachine: 'SM-RET-01',
    rule: 'BR-RET-002',
  };
}

/** AC-RET-001-03-01: what the shopper sees in My account. */
export async function myReturnsAsync({ customer = null, storeId = 1 }) {
  if (!customer?.id) return { ok: false, message: 'sign in to see your returns' };
  const rows = await requestRepo()
    .getAllAsync((r) => Number(r.customerId ?? -1) === Number(customer.id)
      && Number(r.storeId ?? storeId) === Number(storeId));
  const returns = [];
  for (const request of rows) {
    // eslint-disable-next-line no-await-in-loop
    const shipment = await repository('ReturnShipment')
      .getOneAsync((s) => Number(s.returnRequestId) === Number(request.id));
    // eslint-disable-next-line no-await-in-loop
    const inspection = await inspectionRepo()
      .getOneAsync((i) => Number(i.returnRequestId) === Number(request.id));
    // eslint-disable-next-line no-await-in-loop
    const fees = await feesForAsync(request.id);
    // eslint-disable-next-line no-await-in-loop
    const refundState = await refundStateAsync({ request, storeId });
    const product = request.productId
      // eslint-disable-next-line no-await-in-loop
      ? await repository('Product').getByIdAsync(Number(request.productId))
      : null;
    returns.push({
      customNumber: request.customNumber,
      orderNumber: request.orderNumber,
      item: product?.name ?? null,
      quantity: request.quantity,
      reason: request.reasonForReturn,
      requestedAction: request.requestedAction,
      nativeStatus: request.returnRequestStatus,
      status: request.status,
      date: request.createdOnUtc,
      approval: [RETURN_STATE.Approved, RETURN_STATE.Received, RETURN_STATE.Accepted,
        RETURN_STATE.PartiallyAccepted, RETURN_STATE.RefundRequested, RETURN_STATE.Refunded]
        .includes(request.status) ? 'approved' : (request.status === RETURN_STATE.RequestRejected ? 'rejected' : 'waiting'),
      returnShipment: shipment
        ? { type: shipment.type, status: shipment.status, trackingReference: shipment.trackingReference }
        : null,
      inspection: inspection
        ? { outcome: inspection.outcome, acceptedQuantity: inspection.acceptedQuantity, grade: inspection.conditionGrade }
        : null,
      fees: fees.map((f) => ({ kind: f.kind, amount: f.amount })),
      refund: refundState,
    });
  }
  return { ok: true, returns, count: returns.length };
}

/** What PAY-016 says about the refund of a return. */
async function refundStateAsync({ request, storeId = 1 }) {
  const trigger = await repository('RefundTrigger')
    .getOneAsync((t) => t.sourceType === 'Return' && Number(t.sourceId) === Number(request.id));
  if (!trigger) return { state: 'not requested', reportedBy: 'PRD-PAY-016' };
  const refund = trigger.refundId
    ? await repository('Refund').getByIdAsync(Number(trigger.refundId))
    : await repository('Refund').getOneAsync((r) => r.idempotencyKey === trigger.idempotencyKey);
  return {
    state: refund?.status ?? trigger.state ?? 'requested',
    amount: refund?.amount ?? trigger.amount ?? null,
    reportedBy: 'PRD-PAY-016',
  };
}

export const returnsAsync = ({ storeId = 1, status = null } = {}) => requestRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId)
    && (status === null || r.status === status));

export const evidenceForAsync = (returnRequestId) => evidenceRepo()
  .getAllAsync((e) => Number(e.returnRequestId) === Number(returnRequestId));

/* ================================================ the seller review (PRD-RET-010) ====== */

/** The vendor that owns the product of a return (BR-RET-090). */
async function vendorOfAsync(request) {
  const item = request.orderItemId
    ? await repository('OrderItem').getByIdAsync(Number(request.orderItemId))
    : null;
  const product = await repository('Product')
    .getByIdAsync(Number(item?.productId ?? request.productId ?? -1));
  return product?.vendorId ?? null;
}

/** AC-RET-010-01-01: the seller's own list, and nobody else's. */
export async function sellerReturnsAsync({ customer = null, storeId = 1 }) {
  if (!await authorizeAsync(SELLER_REVIEW, customer)) return denied(SELLER_REVIEW);
  if (!customer?.vendorId) return { ok: false, message: 'this user is not a seller' };
  const rows = await returnsAsync({ storeId });
  const mine = [];
  for (const request of rows) {
    // eslint-disable-next-line no-await-in-loop
    const vendorId = await vendorOfAsync(request);
    if (Number(vendorId ?? -1) !== Number(customer.vendorId)) continue;
    // eslint-disable-next-line no-await-in-loop
    const evidence = await evidenceForAsync(request.id);
    // eslint-disable-next-line no-await-in-loop
    const due = await sellerDueTimeAsync({ request, storeId });
    mine.push({
      id: request.id,
      customNumber: request.customNumber,
      orderNumber: request.orderNumber,
      orderItemId: request.orderItemId,
      quantity: request.quantity,
      reason: request.reasonForReturn,
      status: request.status,
      evidence: evidence.map((e) => ({ fileName: e.fileName, downloadId: e.downloadId })),
      dueTimeUtc: due.dueTimeUtc,
    });
  }
  return { ok: true, returns: mine, count: mine.length };
}

async function sellerDueTimeAsync({ request, storeId = 1 }) {
  const hours = await getSettingAsync('ret.sellerresponsehours', storeId);
  if (hours === undefined || hours === null) {
    return { dueTimeUtc: null, stated: false, setting: 'ret.sellerresponsehours' };
  }
  const from = new Date(request.createdOnUtc ?? now());
  return {
    dueTimeUtc: new Date(from.getTime() + Number(hours) * 3600000).toISOString(),
    stated: true,
    setting: 'ret.sellerresponsehours',
  };
}

/** AC-RET-010-01-02: the detail of another vendor's return is refused. */
export async function sellerReturnAsync({ returnRequestId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(SELLER_REVIEW, customer)) return denied(SELLER_REVIEW);
  const request = await requestRepo().getByIdAsync(Number(returnRequestId));
  if (!request) return { ok: false, message: 'no such return' };
  const vendorId = await vendorOfAsync(request);
  if (Number(vendorId ?? -1) !== Number(customer?.vendorId ?? -2)) {
    return {
      ok: false,
      denied: true,
      message: 'that return is for another seller\'s product',
      shown: false,
      ownershipCheck: 'OrderItem to Product.VendorId',
    };
  }
  return {
    ok: true,
    return: request,
    evidence: await evidenceForAsync(request.id),
  };
}

/**
 * AC-RET-010-01-03: the seller approves, rejects with a reason, or asks the shopper for more.
 * AC-RET-010-02-02: client staff may override a rejection with a reason.
 */
export async function decideReturnAsync({
  returnRequestId, decision, reason = null, customer = null, storeId = 1, gateways = null,
  asStaff = false,
}) {
  const request = await requestRepo().getByIdAsync(Number(returnRequestId));
  if (!request) return { ok: false, message: 'no such return' };
  const staff = asStaff || await authorizeAsync(RETURNS_EDIT, customer);
  if (!staff) {
    const seller = await authorizeAsync(SELLER_REVIEW, customer);
    if (!seller) return denied(SELLER_REVIEW);
    const vendorId = await vendorOfAsync(request);
    if (Number(vendorId ?? -1) !== Number(customer?.vendorId ?? -2)) {
      return { ok: false, denied: true, message: 'that return is for another seller\'s product' };
    }
  }
  if (!['approve', 'reject', 'more-information', 'cancel'].includes(decision)) {
    return { ok: false, message: 'a return is approved, rejected, cancelled or sent back for more information', nothingChanged: true };
  }
  const override = decision === 'approve' && request.status === RETURN_STATE.RequestRejected;
  if (override && !staff) {
    return {
      ok: false,
      message: 'only client support staff may override a rejection',
      nothingChanged: true,
    };
  }
  if (!override && request.status !== RETURN_STATE.Requested) {
    return {
      ok: false,
      messageKey: 'Ret.StatusChangeNotAllowed',
      message: resource('Ret.StatusChangeNotAllowed'),
      status: request.status,
      nothingChanged: true,
    };
  }
  if (decision === 'reject' && !reason) {
    return { ok: false, message: 'a rejection carries a reason', nothingChanged: true };
  }
  if (override && !reason) {
    return { ok: false, message: 'an override carries a reason', nothingChanged: true };
  }
  if (decision === 'more-information') {
    const saved = await requestRepo().updateAsync({
      ...request, moreInformationAskedOnUtc: now(), moreInformationQuestion: reason,
    });
    await auditAsync({
      event: 'AUD-RET-011',
      area: 'RET',
      feature: 'PRD-RET-010',
      entity: 'ReturnRequest',
      entityId: saved.id,
      actor: customer?.email ?? null,
      storeId,
      after: { decision, question: reason },
    });
    return {
      ok: true,
      return: saved,
      status: saved.status,
      shopperAsked: true,
      customerTold: true,
    };
  }
  const to = decision === 'approve'
    ? RETURN_STATE.Approved
    : (decision === 'cancel' ? RETURN_STATE.Cancelled : RETURN_STATE.RequestRejected);
  const changed = await setStatusAsync({
    request, to, actor: customer?.email ?? 'the system', reason, storeId, gateways,
  });
  await auditAsync({
    event: 'AUD-RET-011',
    area: 'RET',
    feature: override ? 'PRD-RET-010' : 'PRD-RET-010',
    entity: 'ReturnRequest',
    entityId: request.id,
    actor: customer?.email ?? null,
    storeId,
    after: {
      decision, reason, override, status: to,
    },
  });
  let shipment = null;
  if (to === RETURN_STATE.Approved) {
    const { createReturnShipmentAsync } = await import('./logistics.js');
    shipment = await createReturnShipmentAsync({
      returnRequestId: request.id, storeId, actor: customer?.email ?? 'the system',
    });
  }
  return {
    ok: true,
    return: changed.request,
    status: to,
    nativeStatus: changed.nativeStatus,
    customerTold: changed.customerTold,
    override,
    returnShipment: shipment?.shipment ?? null,
    shipmentCreated: shipment ?? null,
    stateMachine: 'SM-RET-01',
  };
}

/** AC-RET-010-02-01: the seller response time, and what happens when it passes. */
export async function runSellerResponseTaskAsync({ storeId = 1, at = null, gateways = null } = {}) {
  const action = await getSettingAsync('ret.sellernoresponseaction', storeId);
  const stated = action !== undefined && action !== null;
  const when = at ? new Date(at) : new Date();
  const acted = [];
  for (const request of await returnsAsync({ storeId, status: RETURN_STATE.Requested })) {
    // eslint-disable-next-line no-await-in-loop
    const due = await sellerDueTimeAsync({ request, storeId });
    if (!due.stated || new Date(due.dueTimeUtc) >= when) continue;
    if (!stated) {
      acted.push({
        returnRequestId: request.id,
        actionTaken: null,
        settingStated: false,
        setting: 'ret.sellernoresponseaction',
      });
      continue;
    }
    if (action === 'approve') {
      // eslint-disable-next-line no-await-in-loop
      const changed = await setStatusAsync({
        request,
        to: RETURN_STATE.Approved,
        actor: 'the seller response task',
        reason: 'the seller did not answer in time',
        storeId,
        gateways,
      });
      // eslint-disable-next-line no-await-in-loop
      const { createReturnShipmentAsync } = await import('./logistics.js');
      // eslint-disable-next-line no-await-in-loop
      await createReturnShipmentAsync({
        returnRequestId: request.id, storeId, actor: 'the seller response task',
      });
      acted.push({ returnRequestId: request.id, actionTaken: 'approved automatically', status: changed.request.status });
    } else {
      let told = false;
      try {
        const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
        // eslint-disable-next-line no-await-in-loop
        await sendEventAsync({
          code: 'Returns.Core.SlaBreached',
          to: null,
          tokens: { 'ReturnRequest.CustomNumber': request.customNumber ?? String(request.id) },
          storeId,
        });
        told = true;
      } catch { /* the engine decides */ }
      acted.push({ returnRequestId: request.id, actionTaken: 'escalated to client support staff', staffNotified: told });
    }
  }
  return {
    ok: true,
    acted: acted.length,
    returns: acted,
    actionStated: stated,
    setting: 'ret.sellernoresponseaction',
  };
}

/* ================================================ the inspection (PRD-RET-004) ========= */

/**
 * AC-RET-004-01-01 to 01-06 and 02-01: the inspection, the restock through INV, the refund RET-005
 * starts, and the Return.Completed event ORD maps to its stage.
 */
export async function recordInspectionAsync({
  returnRequestId, location = null, conditionGrade, acceptedQuantity, photos = [], notes = null,
  restock = false, lotNumber = null, serialNumber = null, customer = null, storeId = 1,
  gateways = null, asSeller = false,
}) {
  const request = await requestRepo().getByIdAsync(Number(returnRequestId));
  if (!request) return { ok: false, message: 'no such return' };
  if (asSeller) {
    // AC-RET-004-02-01: the seller may inspect only where the client allows it and the return
    // comes to the seller
    const allowed = await getSettingAsync('ret.sellerinspectionallowed', storeId);
    if (allowed !== true) {
      return {
        ok: false,
        message: 'this shop does not let sellers inspect returns',
        setting: 'ret.sellerinspectionallowed',
        nothingChanged: true,
      };
    }
    if (!await authorizeAsync(SELLER_REVIEW, customer)) return denied(SELLER_REVIEW);
    const vendorId = await vendorOfAsync(request);
    if (Number(vendorId ?? -1) !== Number(customer?.vendorId ?? -2)) {
      return { ok: false, denied: true, message: 'that return is for another seller\'s product' };
    }
    const shipment = await repository('ReturnShipment')
      .getOneAsync((s) => Number(s.returnRequestId) === Number(request.id));
    if (shipment && shipment.destinationType !== 'seller') {
      return {
        ok: false,
        message: 'this return does not come to the seller',
        destination: shipment.destinationType,
        nothingChanged: true,
      };
    }
  } else if (!await authorizeAsync(INSPECTION_EDIT, customer)) {
    return denied(INSPECTION_EDIT);
  }
  if (request.status !== RETURN_STATE.Received) {
    return {
      ok: false,
      messageKey: 'Ret.StatusChangeNotAllowed',
      message: resource('Ret.StatusChangeNotAllowed'),
      status: request.status,
      nothingChanged: true,
    };
  }
  if (!CONDITION_GRADES.includes(conditionGrade)) {
    return {
      ok: false,
      message: `the condition is one of ${CONDITION_GRADES.join(', ')}`,
      nothingChanged: true,
    };
  }
  const accepted = Math.max(0, Math.min(Number(acceptedQuantity ?? 0), Number(request.quantity ?? 0)));
  const outcome = accepted === 0
    ? 'InspectionRejected'
    : (accepted < Number(request.quantity) ? 'PartiallyAccepted' : 'Accepted');
  const inspection = await inspectionRepo().insertAsync({
    returnRequestId: request.id,
    location,
    conditionGrade,
    acceptedQuantity: accepted,
    photos,
    notes,
    outcome,
    restocked: false,
    inspectedBy: customer?.email ?? 'staff',
    inspectedOnUtc: now(),
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-RET-003',
    area: 'RET',
    feature: 'PRD-RET-004',
    entity: 'ReturnInspection',
    entityId: inspection.id,
    actor: customer?.email ?? 'staff',
    storeId,
    after: {
      outcome, conditionGrade, acceptedQuantity: accepted, location,
    },
  });
  const changed = await setStatusAsync({
    request,
    to: RETURN_STATE[outcome],
    actor: customer?.email ?? 'staff',
    reason: outcome === 'InspectionRejected' ? (notes ?? 'the item did not pass inspection') : null,
    storeId,
    gateways,
  });

  // AC-RET-004-01-03: the stock movement goes through the INV adjustment service, once
  let movement = null;
  if (restock === true && accepted > 0) {
    const [inv] = providers('IC-INV-01');
    if (inv) {
      // IC-INV-01 PostMovement: quantity change, reason code, document type and reference
      movement = await inv.fn({
        operation: 'PostMovement',
        productId: request.productId,
        quantityChange: accepted,
        reasonCode: 'Return',
        documentType: 'Return',
        documentReference: `return ${request.customNumber ?? request.id}`,
        lotNumber,
        serialNumbers: serialNumber ? [serialNumber] : [],
        storeId,
      }).catch((err) => ({ ok: false, message: err.message }));
    } else {
      movement = {
        ok: false,
        hostInstalled: false,
        owner: 'PRD-INV-005',
        note: 'the inventory adjustment service is not installed in this wave, so no movement is posted',
      };
    }
    await requestRepo().updateAsync({
      ...changed.request,
      returnedQuantity: Number(changed.request.returnedQuantity ?? 0) + accepted,
    });
    await inspectionRepo().updateAsync({ ...inspection, restocked: true });
  }

  // AC-RET-004-01-04 and RET-006: the fee and then the refund
  let refund = null;
  let breakdown = null;
  if (accepted > 0) {
    const item = await repository('OrderItem').getByIdAsync(Number(request.orderItemId));
    const unit = Number(item?.priceInclTax ?? item?.unitPrice ?? 0)
      / Math.max(1, Number(item?.quantity ?? 1));
    const lineAmount = Math.round(unit * accepted * 100) / 100;
    const product = await repository('Product').getByIdAsync(Number(request.productId));
    await recordRestockingFeeAsync({
      returnRequestId: request.id,
      lineAmount,
      productId: request.productId,
      vendorId: product?.vendorId ?? null,
      reasonId: request.reasonId ?? null,
      requestedOnUtc: request.createdOnUtc,
      storeId,
    });
    breakdown = await refundBreakdownAsync({
      returnRequestId: request.id, itemAmount: lineAmount, storeId,
    });
    const { raiseTriggerAsync } = await import('./refunds.js');
    refund = await raiseTriggerAsync({
      sourceModule: 'PRD-RET-004',
      sourceType: 'Return',
      sourceId: request.id,
      orderId: request.orderId,
      lines: [{ orderItemId: request.orderItemId, quantity: accepted, amount: breakdown.net }],
      reason: request.reasonForReturn,
      storeId,
    });
    if (refund.ok === true) {
      await setStatusAsync({
        request: await requestRepo().getByIdAsync(Number(request.id)),
        to: RETURN_STATE.RefundRequested,
        actor: 'PRD-RET-005',
        storeId,
        gateways,
      });
    }
    // AC-RET-004-01-05: the module event, once per return
    await publishAsync('Return.Completed', {
      orderId: request.orderId,
      returnRequestIds: [request.id],
      outcome,
      acceptedQuantity: accepted,
      completedOnUtc: now(),
      consumersOnlyEnqueue: true,
    });
  }

  const finalRequest = await requestRepo().getByIdAsync(Number(request.id));
  return {
    ok: true,
    inspection,
    outcome,
    status: finalRequest.status,
    nativeStatus: finalRequest.returnRequestStatus,
    customerTold: changed.customerTold,
    restocked: restock === true && accepted > 0,
    stockMovement: movement,
    stockChangedDirectlyByRet: false,
    feesAndRefund: breakdown,
    refund: refund === null ? null : {
      requested: refund.ok === true,
      triggerId: refund.trigger?.id ?? null,
      state: refund.state ?? null,
    },
    moduleEvent: accepted > 0 ? 'Return.Completed' : null,
    disputePossible: outcome === 'InspectionRejected',
    stateMachine: 'SM-RET-01',
  };
}

export const inspectionsAsync = ({ storeId = 1 } = {}) => inspectionRepo()
  .getAllAsync((i) => Number(i.storeId ?? storeId) === Number(storeId));

/**
 * AC-RET-005-01-02 and 01-03: what PAY reports about the refund of a return. A consumer only
 * notifies or enqueues, so this is the whole of it: the status follows and nothing is re-sent.
 */
export async function applyRefundReportAsync({
  sourceType, sourceId, state, storeId = 1, gateways = null,
}) {
  if (sourceType !== 'Return') return { ok: true, handled: false };
  const request = await requestRepo().getByIdAsync(Number(sourceId));
  if (!request) return { ok: true, handled: false };
  if (state !== 'Completed') {
    // the return stays where it is and the PAY state is shown on it
    const saved = await requestRepo().updateAsync({ ...request, payRefundState: state });
    return {
      ok: true,
      handled: true,
      status: saved.status,
      payState: state,
      secondRequestSent: false,
    };
  }
  if (request.status === RETURN_STATE.Refunded) {
    return { ok: true, handled: true, alreadyRefunded: true };
  }
  const changed = await setStatusAsync({
    request: { ...request, payRefundState: state },
    to: RETURN_STATE.Refunded,
    actor: 'PRD-PAY-016',
    storeId,
    gateways,
  });
  return {
    ok: true,
    handled: true,
    status: RETURN_STATE.Refunded,
    nativeStatus: changed.nativeStatus,
    customerTold: changed.customerTold,
    rule: 'BR-RET-030',
  };
}

/** SM-RET-01: the repair of an accepted return whose requested action was Repair. */
export async function recordRepairAsync({
  returnRequestId, customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(INSPECTION_EDIT, customer)) return denied(INSPECTION_EDIT);
  const request = await requestRepo().getByIdAsync(Number(returnRequestId));
  if (!request) return { ok: false, message: 'no such return' };
  if (request.status !== RETURN_STATE.Accepted) {
    return {
      ok: false,
      messageKey: 'Ret.StatusChangeNotAllowed',
      message: resource('Ret.StatusChangeNotAllowed'),
      nothingChanged: true,
    };
  }
  const changed = await setStatusAsync({
    request, to: RETURN_STATE.Repaired, actor: customer?.email ?? 'staff', storeId, gateways,
  });
  return {
    ok: true, status: RETURN_STATE.Repaired, nativeStatus: changed.nativeStatus,
  };
}
