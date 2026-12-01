// PRD-RET-005 the automatic refund trigger: RET-005 is the one owner of refund triggers, so every
// automatic refund outside PAY starts here (BR-RET-042) and reaches PAY-016 through IC-RET-02.
//
// BR-RET-041: a trigger's idempotency key is "RET-{SourceType}-{SourceId}-{OrderItemId}", with the
// component name instead of the item for an order-level part and 0 for a placement failure. A
// second trigger with the same key sends nothing.
// BR-RET-040: the amount of a return line is the unit price times the accepted quantity, minus
// the fees of RET-006, never below zero.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider } from '../../../core/providers.js';
import { requestRefundAsync } from '../../product-pay/services/refunds.js';

const now = () => new Date().toISOString();
const triggerRepo = () => repository('RefundTrigger');
const orderRepo = () => repository('Order');

/**
 * BR-RET-042: the register of refund source types - which module may raise which type, and who
 * computes the amount. A type raised by another module is refused and logged.
 */
export const SOURCE_REGISTER = {
  Return: { module: 'PRD-RET-004', amountBy: 'RET (BR-RET-040)' },
  Cancellation: { module: 'PRD-RET-005', amountBy: 'PAY (BR-PAY-081)' },
  ServiceFailure: { module: 'PRD-SVC-005', amountBy: 'not stated in source' },
  Case: { module: 'PRD-RET-007', amountBy: 'the remedy of the case' },
  BookingCancellation: { module: 'PRD-SVC-003', amountBy: 'SVC' },
  ProviderNoShow: { module: 'PRD-SVC-004', amountBy: 'SVC' },
  DepositRefund: { module: 'PRD-SVC-003', amountBy: 'SVC' },
  PolicyIssueFailed: { module: 'PRD-FIN-003', amountBy: 'FIN' },
  PartnerFulfilmentFailed: { module: 'PRD-FIN-005', amountBy: 'FIN' },
  ApplicationRejected: { module: 'PRD-EGV-002', amountBy: 'EGV' },
  PartialSupply: { module: 'PRD-ORD-006', amountBy: 'ORD' },
  PlacementFailure: { module: 'PRD-CHK-004', amountBy: 'CHK (BR-CHK-007)' },
};

export const keyFor = ({ sourceType, sourceId, orderItemId = null, component = null }) => `RET-${sourceType}-${sourceId}-${component ?? orderItemId ?? 0}`;

/**
 * Whether the caller is the module a source type belongs to. A module names itself by its feature
 * (PRD-ORD-006), by the short form (ORD-006) or by its area (ORD); all three identify the same
 * owner, and a module of another area never does.
 */
export function moduleMatches(caller, owner) {
  const strip = (value) => String(value ?? '').toUpperCase().replace(/^PRD-/, '');
  const callerName = strip(caller);
  const ownerName = strip(owner);
  if (callerName === ownerName) return true;
  const callerArea = callerName.split('-')[0];
  const ownerArea = ownerName.split('-')[0];
  return callerArea === ownerArea && callerName === callerArea;
}

/** What is still refundable on the order, line by line and at order level. */
async function refundableAsync({ orderId, storeId = 1 }) {
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const items = await repository('OrderItem')
    .getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const refunds = await repository('Refund')
    .getAllAsync((r) => Number(r.orderId ?? -1) === Number(order.id)
      && ['Completed', 'Initiated', 'AwaitingApproval'].includes(r.status));
  const perLine = {};
  for (const item of items) {
    const paid = Number(item.priceInclTax ?? item.unitPrice ?? 0);
    const already = refunds
      .flatMap((r) => r.lines ?? [])
      .filter((l) => Number(l.orderItemId) === Number(item.id))
      .reduce((sum, l) => sum + Number(l.amount ?? 0), 0);
    perLine[item.id] = Math.max(0, Math.round((paid - already) * 100) / 100);
  }
  const orderLevelPaid = Number(order.total ?? 0);
  const orderRefunded = Number(order.refundedAmount ?? 0)
    + refunds.reduce((sum, r) => sum + Number(r.amount ?? 0), 0);
  return {
    ok: true,
    order,
    perLine,
    orderLevelRemaining: Math.max(0, Math.round((orderLevelPaid - orderRefunded) * 100) / 100),
  };
}

/**
 * IC-RET-04 RaiseRefundTrigger. AC-RET-005-01-01, 04-01, 05-01, 05-02, 05-03 and 05-04.
 */
export async function raiseTriggerAsync({
  sourceModule, sourceType, sourceId, orderId = null, lines = [], parts = [], reason = null,
  checkoutSessionId = null, transactionId = null, amount = null, storeId = 1,
}) {
  const registered = SOURCE_REGISTER[sourceType] ?? null;
  if (!registered) {
    await repository('Log').insertAsync({
      level: 'Error',
      shortMessage: 'A refund trigger with an unknown source type was refused',
      fullMessage: `${sourceModule} raised ${sourceType}, which is not in the register of BR-RET-042`,
      feature: 'PRD-RET-005',
      createdOnUtc: now(),
    });
    return {
      ok: false,
      refused: true,
      sourceType,
      message: `${sourceType} is not a registered refund source type`,
      logged: true,
      rule: 'BR-RET-042',
    };
  }
  if (!moduleMatches(sourceModule, registered.module)) {
    await repository('Log').insertAsync({
      level: 'Error',
      shortMessage: 'A refund trigger from the wrong module was refused',
      fullMessage: `${sourceType} belongs to ${registered.module}, and ${sourceModule} raised it`,
      feature: 'PRD-RET-005',
      createdOnUtc: now(),
    });
    return {
      ok: false,
      refused: true,
      sourceType,
      owningModule: registered.module,
      message: `${sourceType} may be raised only by ${registered.module}`,
      logged: true,
      rule: 'BR-RET-042',
    };
  }

  // AC-RET-005-05-04: a placement failure has no order, only the checkout and its payment
  if (sourceType === 'PlacementFailure') {
    const key = keyFor({ sourceType, sourceId, orderItemId: 0 });
    const first = await triggerRepo().getOneAsync((t) => t.idempotencyKey === key);
    if (first) {
      return {
        ok: true, duplicate: true, sentNothing: true, trigger: first, rule: 'BR-RET-041',
      };
    }
    const trigger = await triggerRepo().insertAsync({
      sourceModule,
      sourceType,
      sourceId: String(sourceId),
      idempotencyKey: key,
      orderId: null,
      checkoutSessionId,
      transactionId,
      amount: Number(amount ?? 0),
      reason,
      state: 'Requested',
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    const requested = await requestRefundAsync({
      sourceType,
      sourceId: String(sourceId),
      idempotencyKey: key,
      amount: Number(amount ?? 0),
      reason,
      caller: 'PRD-RET-005',
      checkoutSessionId,
      transactionId,
      storeId,
    });
    const saved = await triggerRepo().updateAsync({
      ...trigger,
      state: requested.ok === true ? 'Sent' : 'Refused',
      refundId: requested.refundId ?? requested.refund?.id ?? null,
      payMessage: requested.ok === true ? null : requested.message ?? null,
    });
    return {
      ok: requested.ok === true,
      trigger: saved,
      state: saved.state,
      pay: requested,
      contract: 'IC-RET-02',
      noOrder: true,
    };
  }

  if (orderId === null) {
    return { ok: false, message: 'a refund trigger names its order', nothingChanged: true };
  }
  const refundable = await refundableAsync({ orderId, storeId });
  if (refundable.ok !== true) return refundable;

  const created = [];
  const duplicates = [];
  const capped = [];
  const sendLines = [];
  for (const line of lines) {
    const key = keyFor({ sourceType, sourceId, orderItemId: line.orderItemId });
    // eslint-disable-next-line no-await-in-loop
    const first = await triggerRepo().getOneAsync((t) => t.idempotencyKey === key);
    if (first) { duplicates.push(key); continue; }
    const remaining = refundable.perLine[line.orderItemId] ?? 0;
    let amountForLine = line.amount === null || line.amount === undefined
      ? remaining
      : Number(line.amount);
    if (amountForLine > remaining) {
      capped.push({ orderItemId: line.orderItemId, asked: amountForLine, remaining });
      amountForLine = remaining;
    }
    // eslint-disable-next-line no-await-in-loop
    const trigger = await triggerRepo().insertAsync({
      sourceModule,
      sourceType,
      sourceId: String(sourceId),
      idempotencyKey: key,
      orderId: Number(orderId),
      orderItemId: line.orderItemId,
      quantity: line.quantity ?? null,
      amount: amountForLine,
      reason,
      state: 'Requested',
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    created.push(trigger);
    sendLines.push({
      orderItemId: line.orderItemId, quantity: line.quantity ?? null, amount: amountForLine,
    });
  }

  // AC-RET-005-05-03: an order-level part is checked against what is left at order level
  const sendParts = [];
  let orderLevelLeft = refundable.orderLevelRemaining
    - sendLines.reduce((sum, l) => sum + Number(l.amount ?? 0), 0);
  for (const part of parts) {
    const key = keyFor({ sourceType, sourceId, component: part.component });
    // eslint-disable-next-line no-await-in-loop
    const first = await triggerRepo().getOneAsync((t) => t.idempotencyKey === key);
    if (first) { duplicates.push(key); continue; }
    let amountForPart = Number(part.amount ?? 0);
    if (amountForPart > orderLevelLeft) {
      capped.push({ component: part.component, asked: amountForPart, remaining: Math.max(0, orderLevelLeft) });
      amountForPart = Math.max(0, orderLevelLeft);
    }
    orderLevelLeft -= amountForPart;
    // eslint-disable-next-line no-await-in-loop
    const trigger = await triggerRepo().insertAsync({
      sourceModule,
      sourceType,
      sourceId: String(sourceId),
      idempotencyKey: key,
      orderId: Number(orderId),
      component: part.component,
      amount: amountForPart,
      reason,
      state: 'Requested',
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    created.push(trigger);
    sendParts.push({ component: part.component, amount: amountForPart });
  }

  if (created.length === 0) {
    return {
      ok: true,
      duplicate: true,
      sentNothing: true,
      duplicates,
      rule: 'BR-RET-041',
    };
  }

  const requested = await requestRefundAsync({
    orderId: Number(orderId),
    orderNumber: refundable.order.orderNumber,
    lines: sendLines,
    parts: sendParts,
    reason,
    sourceType,
    sourceId: String(sourceId),
    idempotencyKey: created[0].idempotencyKey,
    caller: 'PRD-RET-005',
    storeId,
  });
  for (const trigger of created) {
    // eslint-disable-next-line no-await-in-loop
    await triggerRepo().updateAsync({
      ...trigger,
      state: requested.ok === true ? 'Sent' : 'Refused',
      refundId: requested.refundId ?? requested.refund?.id ?? null,
      payMessage: requested.ok === true ? null : requested.message ?? null,
    });
  }
  await auditAsync({
    event: 'AUD-RET-004',
    area: 'RET',
    feature: 'PRD-RET-005',
    entity: 'RefundTrigger',
    entityId: created[0].id,
    actor: sourceModule,
    storeId,
    after: {
      sourceType, sourceId: String(sourceId), lines: sendLines, parts: sendParts,
    },
  });
  return {
    ok: requested.ok === true,
    triggers: created,
    trigger: created[0],
    state: requested.ok === true ? 'Sent' : 'Refused',
    lines: sendLines,
    parts: sendParts,
    duplicates,
    capped,
    pay: requested,
    amountRuleOwner: registered.amountBy,
    contract: 'IC-RET-02',
    rule: 'BR-RET-041',
  };
}

/** IC-RET-04, for the other modules. */
export function registerTriggerContract() {
  return registerProvider('IC-RET-04', {
    area: 'RET',
    feature: 'PRD-RET-005',
    name: 'RaiseRefundTrigger, the one way an automatic refund starts outside PAY',
    fn: async (request) => raiseTriggerAsync(request),
  });
}

/* ============================== the cancellation and service-failure triggers ========== */

/**
 * AC-RET-005-02-01 and 02-02: a cancelled order with money on it enqueues a trigger; a pending
 * one does not. The consumer only enqueues - this is the enqueue.
 */
export async function enqueueCancellationAsync({
  orderId, paymentStatus = null, storeId = 1,
}) {
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const status = paymentStatus ?? order.paymentStatus;
  if (!['Paid', 'PartiallyRefunded'].includes(status)) {
    return {
      ok: true, enqueued: false, paymentStatus: status, reason: 'nothing has been paid on this order',
    };
  }
  const job = await repository('RefundTriggerJob').insertAsync({
    orderId: Number(orderId),
    sourceType: 'Cancellation',
    sourceId: String(orderId),
    status: 'Queued',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    enqueued: true,
    job,
    nativeCancelRefundsNothing: true,
    processedBy: 'the RET refund task',
  };
}

export async function enqueueServiceFailureAsync({
  orderId, orderItemId = null, reason = null, storeId = 1,
}) {
  const job = await repository('RefundTriggerJob').insertAsync({
    orderId: Number(orderId),
    orderItemId: orderItemId === null ? null : Number(orderItemId),
    sourceType: 'ServiceFailure',
    sourceId: `${orderId}-${orderItemId ?? 0}`,
    reason,
    status: 'Queued',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    enqueued: true,
    job,
    amountRule: 'not stated in source - requires confirmation',
  };
}

/** The task that turns the queued jobs into refund requests. */
export async function runRefundTriggerTaskAsync({ storeId = 1 } = {}) {
  const jobs = await repository('RefundTriggerJob')
    .getAllAsync((j) => j.status === 'Queued' && Number(j.storeId ?? storeId) === Number(storeId));
  const sent = [];
  for (const job of jobs) {
    const refundable = await refundableAsync({ orderId: job.orderId, storeId });
    if (refundable.ok !== true) {
      // eslint-disable-next-line no-await-in-loop
      await repository('RefundTriggerJob').updateAsync({ ...job, status: 'Failed', message: refundable.message });
      continue;
    }
    const lines = Object.entries(refundable.perLine)
      .filter(([itemId, amount]) => amount > 0
        && (job.orderItemId === null || job.orderItemId === undefined
          || Number(itemId) === Number(job.orderItemId)))
      .map(([itemId, amount]) => ({ orderItemId: Number(itemId), amount }));
    const parts = [];
    const linesTotal = lines.reduce((sum, l) => sum + Number(l.amount), 0);
    const remainder = Math.round((refundable.orderLevelRemaining - linesTotal) * 100) / 100;
    if (job.sourceType === 'Cancellation' && remainder > 0) {
      parts.push({ component: 'OrderRemainder', amount: remainder });
    }
    // eslint-disable-next-line no-await-in-loop
    const answer = await raiseTriggerAsync({
      sourceModule: job.sourceType === 'ServiceFailure' ? 'PRD-SVC-005' : 'PRD-RET-005',
      sourceType: job.sourceType,
      sourceId: job.sourceId,
      orderId: job.orderId,
      lines,
      parts,
      reason: job.reason ?? `an automatic refund after a ${job.sourceType.toLowerCase()}`,
      storeId,
    });
    // eslint-disable-next-line no-await-in-loop
    await repository('RefundTriggerJob').updateAsync({
      ...job,
      status: answer.ok === true ? 'Done' : (answer.sentNothing === true ? 'Duplicate' : 'Failed'),
      message: answer.ok === true ? null : (answer.message ?? null),
      ranOnUtc: now(),
    });
    sent.push({
      orderId: job.orderId,
      sourceType: job.sourceType,
      sent: answer.ok === true,
      duplicate: answer.sentNothing === true,
    });
  }
  return {
    ok: true, processed: sent.length, jobs: sent,
  };
}

export const triggersAsync = ({ storeId = 1, sourceType = null } = {}) => triggerRepo()
  .getAllAsync((t) => Number(t.storeId ?? storeId) === Number(storeId)
    && (sourceType === null || t.sourceType === sourceType));
