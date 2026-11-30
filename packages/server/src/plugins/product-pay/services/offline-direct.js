// PAY-036 offline direct payment confirmation: a buyer paid the seller outside the platform, the
// seller says so and uploads the proof, and the buyer confirms it or contests it.
//
// The order record stays honest throughout: the seller's word alone does not mark an order paid.
// The transaction waits at AwaitingConfirmation and the native order PaymentStatus stays Pending
// until the buyer confirms, which is when MarkOrderAsPaidAsync runs (BR-PAY-010). A contested
// payment becomes a dispute case through RET (IC-RET-01), never a payment status change.
//
// The proof itself goes through ADM-008: PAY registers its own upload context at installation and
// checks every file against it before storing anything (BR-ADM-060). PAY keeps no type check of
// its own.
//
// Held by WF-ENG, PO-REC-v8 and PAY-DIRECT / LIC-01, so this is the PRD's Proposed option.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { providers } from '../../../core/providers.js';
import {
  registerUploadContextAsync, checkUploadAsync,
} from '../../product-adm/services/uploads.js';
import { attemptsForOrderAsync, transitionAsync, TX } from './transactions.js';

export const UPLOAD_CONTEXT = 'offline payment proof';

/** The decisions that hold this feature (P-1: the Proposed option is built and labelled). */
export const HOLDS = {
  feature: 'PRD-PAY-036',
  decisions: ['WF-ENG', 'PO-REC-v8', 'PAY-DIRECT / LIC-01'],
  label: 'Prototype default - decisions WF-ENG, PO-REC-v8 and PAY-DIRECT / LIC-01 pending',
  note: 'direct payment between buyer and seller, and the dispute flow behind it, are not settled',
};

/**
 * AC-PAY-036-01-02: the upload context PAY registers with ADM-008 at installation. The extensions
 * and the size limit are the client's to state; nothing is assumed here beyond what a proof of
 * payment usually is, and the pack can narrow it.
 */
export async function registerProofContextAsync() {
  return registerUploadContextAsync({
    code: UPLOAD_CONTEXT,
    owningFeature: 'PRD-PAY-036',
    coveredActions: [],
    ownEndpoint: true,
    allowedExtensions: ['pdf', 'png', 'jpg', 'jpeg'],
    maxSizeKb: 4096,
    scanEnabled: true,
    failMode: 'reject',
  });
}

/* ========================== AC-PAY-036-01-01 / 01-02 the seller's side ================= */

/**
 * The seller marks an order paid and uploads the proof. The file is checked by ADM-008 first: a
 * refused file is not stored and its message key is returned. The proof is kept as an OrderNote
 * with a DownloadId the buyer can open, and the transaction waits for the buyer.
 */
export async function markPaidBySellerAsync({
  orderNumber, vendorId = null, fileName = null, contentType = null, bytes = Buffer.alloc(0),
  reference = null, note = null, actor = 'seller', storeId = 1, antivirus = null,
}) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  if (vendorId !== null && Number(order.vendorId) !== Number(vendorId)) {
    return { ok: false, forbidden: true, message: 'that order belongs to another seller' };
  }
  if (order.paymentStatus === 'Paid') {
    return { ok: false, alreadyPaid: true, message: 'that order is already paid' };
  }

  let download = null;
  if (fileName) {
    const checked = await checkUploadAsync({
      contextCode: UPLOAD_CONTEXT,
      fileName,
      contentType,
      bytes,
      antivirus,
      actor,
    });
    if (checked.ok !== true) {
      // BR-ADM-060: a refused file is not stored and the ADM message is what the seller is told
      return {
        ok: false,
        refusedByUploadCheck: true,
        messageKey: checked.messageKey ?? null,
        message: checked.message ?? 'that file cannot be accepted',
        context: UPLOAD_CONTEXT,
        stored: false,
      };
    }
    download = await repository('Download').insertAsync({
      fileName,
      contentType,
      sizeKb: Math.ceil((bytes?.length ?? 0) / 1024),
      entity: 'OrderNote',
      storedThrough: 'IDownloadService',
      storeId,
      createdOnUtc: new Date().toISOString(),
    });
  }

  const attempts = await attemptsForOrderAsync(order);
  const transaction = attempts[0] ?? null;
  if (!transaction) return { ok: false, message: 'this order has no payment attempt to confirm' };

  const moved = transaction.status === TX.Pending
    ? await transitionAsync({
      transactionId: transaction.id,
      to: TX.AwaitingConfirmation,
      trigger: 'seller marks offline payment paid (PAY-036)',
      reason: note ?? `the seller says the buyer paid them directly${reference ? ` (reference ${reference})` : ''}`,
      actor,
      storeId,
    })
    : { ok: true, transaction };
  if (moved.ok !== true) return moved;

  const orderNote = await repository('OrderNote').insertAsync({
    orderId: order.id,
    orderNumber: order.orderNumber,
    note: `The seller recorded a payment made outside the platform${reference ? ` (reference ${reference})` : ''}.${note ? ` ${note}` : ''}`,
    downloadId: download?.id ?? null,
    // the buyer opens the proof through the native order-note download, which serves it only to
    // the customer of the order
    displayToCustomer: true,
    servedBy: 'native DownloadController.GetOrderNoteFile',
    createdOnUtc: new Date().toISOString(),
  });

  await auditAsync({
    event: 'AUD-PAY-002',
    area: 'PAY',
    feature: 'PRD-PAY-036',
    entity: 'PaymentTransaction',
    entityId: transaction.id,
    actor,
    actorRole: 'Vendors',
    storeId,
    before: { status: transaction.status, paymentStatus: order.paymentStatus },
    after: { status: TX.AwaitingConfirmation, proof: download?.fileName ?? null, reference },
    note: 'a seller recorded a payment made outside the platform',
  });

  const after = await repository('Order').getByIdAsync(order.id);
  return {
    ok: true,
    orderNumber: order.orderNumber,
    transactionStatus: TX.AwaitingConfirmation,
    orderPaymentStatus: after.paymentStatus,
    staysPending: after.paymentStatus === 'Pending',
    orderNoteId: orderNote.id,
    downloadId: download?.id ?? null,
    proofStored: Boolean(download),
    displayToCustomer: true,
    uploadCheckedThrough: 'IC-ADM-08 CheckUpload',
    context: UPLOAD_CONTEXT,
    hold: HOLDS,
  };
}

/* ========================== AC-PAY-036-02-01 / 02-02 the buyer's side ================== */

/** The buyer confirms: now the order is paid, through the order-processing host. */
export async function buyerConfirmsAsync({
  orderNumber, customer = null, storeId = 1,
}) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  if (customer && order.customerId && Number(order.customerId) !== Number(customer.id)) {
    return { ok: false, forbidden: true, message: 'this order belongs to another customer' };
  }
  const attempts = await attemptsForOrderAsync(order);
  const transaction = attempts.find((t) => t.status === TX.AwaitingConfirmation) ?? null;
  if (!transaction) {
    return { ok: false, message: 'no payment on this order is waiting for your confirmation' };
  }
  const moved = await transitionAsync({
    transactionId: transaction.id,
    to: TX.Successful,
    trigger: 'buyer confirms',
    reason: 'the buyer confirmed the payment made outside the platform',
    actor: customer?.email ?? 'buyer',
    storeId,
  });
  if (moved.ok !== true) return moved;
  const after = await repository('Order').getByIdAsync(order.id);
  return {
    ok: true,
    orderNumber: order.orderNumber,
    transactionStatus: TX.Successful,
    orderPaymentStatus: after.paymentStatus,
    through: moved.orders[0]?.through ?? 'IOrderProcessingService.MarkOrderAsPaidAsync',
    hold: HOLDS,
  };
}

/**
 * The buyer contests: PAY opens a dispute case through RET and the payment goes back to Pending.
 * The order's payment status does not move, and PAY never changes a return or a case itself.
 */
export async function buyerContestsAsync({
  orderNumber, customer = null, statement = null, storeId = 1,
}) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  if (customer && order.customerId && Number(order.customerId) !== Number(customer.id)) {
    return { ok: false, forbidden: true, message: 'this order belongs to another customer' };
  }
  const attempts = await attemptsForOrderAsync(order);
  const transaction = attempts.find((t) => t.status === TX.AwaitingConfirmation) ?? null;
  if (!transaction) {
    return { ok: false, message: 'no payment on this order is waiting for your confirmation' };
  }

  // IC-RET-01 OpenCase: RET-007 owns the case, PAY only asks for one
  const openers = providers('IC-RET-01');
  let openedCase = null;
  if (!openers.length) {
    await repository('Log').insertAsync({
      level: 'Warning',
      shortMessage: 'No case service answered a contested payment',
      fullMessage: `the buyer contested the payment on ${order.orderNumber}; RET-007 owns dispute cases and is not installed`,
      feature: 'PRD-PAY-036',
      createdOnUtc: new Date().toISOString(),
    });
  } else {
    for (const opener of openers) {
      const result = await opener.fn({
        type: 'PaymentDispute',
        source: 'PRD-PAY-036',
        sourceReference: transaction.providerRef ?? String(transaction.id),
        orderNumber: order.orderNumber,
        customerId: order.customerId ?? null,
        statement,
        storeId,
      });
      openedCase = result?.case ?? result ?? null;
    }
  }

  const moved = await transitionAsync({
    transactionId: transaction.id,
    to: TX.Pending,
    trigger: 'buyer contests',
    reason: statement ?? 'the buyer contested the payment the seller recorded',
    actor: customer?.email ?? 'buyer',
    storeId,
  });
  if (moved.ok !== true) return moved;
  await auditAsync({
    event: 'AUD-PAY-002',
    area: 'PAY',
    feature: 'PRD-PAY-036',
    entity: 'PaymentTransaction',
    entityId: transaction.id,
    actor: customer?.email ?? 'buyer',
    storeId,
    before: { status: TX.AwaitingConfirmation },
    after: { status: TX.Pending, disputeCase: openedCase?.id ?? null },
    note: 'the buyer contested a payment recorded by the seller',
  });
  const after = await repository('Order').getByIdAsync(order.id);
  return {
    ok: true,
    orderNumber: order.orderNumber,
    transactionStatus: TX.Pending,
    orderPaymentStatus: after.paymentStatus,
    staysPending: after.paymentStatus === 'Pending',
    caseOpened: openedCase !== null,
    caseType: 'PaymentDispute',
    caseThrough: 'IC-RET-01 OpenCase (RET-007 owns the case)',
    case: openedCase,
    payChangesNoCase: true,
    hold: HOLDS,
  };
}

/** What the seller's portal and the buyer's order page show about an offline payment. */
export async function offlinePaymentStateAsync({ orderNumber }) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const attempts = await attemptsForOrderAsync(order);
  const transaction = attempts[0] ?? null;
  const notes = (await repository('OrderNote').getAllAsync((n) => Number(n.orderId) === Number(order.id)))
    .filter((n) => n.downloadId || /outside the platform/.test(String(n.note ?? '')));
  return {
    ok: true,
    orderNumber: order.orderNumber,
    orderPaymentStatus: order.paymentStatus,
    transactionStatus: transaction?.status ?? null,
    awaitingBuyer: transaction?.status === TX.AwaitingConfirmation,
    proofs: notes.map((n) => ({
      orderNoteId: n.id,
      note: n.note,
      downloadId: n.downloadId ?? null,
      displayToCustomer: n.displayToCustomer === true,
      servedBy: n.servedBy ?? 'native DownloadController.GetOrderNoteFile',
    })),
    context: UPLOAD_CONTEXT,
    hold: HOLDS,
  };
}
