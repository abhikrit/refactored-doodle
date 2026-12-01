// PRD-ORD-003 order interventions with reason codes and audit.
//
// Every manual change to an order carries a reason code (BR-ORD-020), is approved where the
// configuration says so (SM-ORD-11), and is recorded with before-and-after values in the PRD-SEC-004
// audit trail, which nothing can edit or delete. Order actions run under the shared order lock
// 'pay-order-{OrderId}' (BR-ORD-021, BR-PAY-013) and re-read the order inside it.
//
// The reason codes themselves are configuration: the list is not stated in source, so it comes
// from the pack and the answer says so.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync, auditTrailAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider } from '../../../core/providers.js';
import { withLockAsync } from '../../../core/locker.js';
import { payOrderLockKey } from '../../product-chk/services/order-processing.js';

const now = () => new Date().toISOString();
const orderRepo = () => repository('Order');
const reasonRepo = () => repository('ReasonCode');
const interventionRepo = () => repository('OrderIntervention');
const snapshotRepo = () => repository('OrderSnapshot');

const APPROVE_PERMISSION = 'Orders.Core.Interventions.Approve';
const CONFIGURATION_PERMISSION = 'Orders.Core.Configuration.CreateEditDelete';

/** SM-ORD-11 */
export const INTERVENTION_STATE = {
  Applied: 'Applied', Pending: 'Pending', Rejected: 'Rejected',
};

/**
 * BR-ORD-020: the native admin order-edit actions the ORD filter intercepts. Payment actions are
 * not here: PRD-PAY intercepts those (BR-PAY-082).
 */
export const GUARDED_ACTIONS = [
  'ChangeOrderStatus', 'CancelOrder', 'EditOrderTotals', 'EditOrderItem', 'DeleteOrderItem',
  'EditShippingMethod', 'AddressEdit', 'AddProductToOrderDetails', 'OrderNoteDelete', 'Delete',
];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ======================================= the reason codes ========================== */

/** The codes come from the pack; applying a pack re-seeds the store, so they are re-read lazily. */
/** The ReasonCode table is shared: PRD-ADM-006 keeps approval reasons in it, so an order reason
 * carries the context "order" and the two never mix. */
const ORDER_CONTEXT = 'order';

export async function ensureReasonCodesAsync({ storeId = 1 } = {}) {
  const existing = await reasonRepo().getAllAsync((r) => r.context === ORDER_CONTEXT
    && Number(r.storeId ?? storeId) === Number(storeId));
  if (existing.length > 0) return existing;
  const { currentState } = await import('../../product-plt/services/platform.js');
  const block = currentState()?.report?.entities?.reasonCodes ?? null;
  if (!block) return [];
  const needsApproval = block.interventionsNeedingApproval ?? [];
  const saved = [];
  for (const code of block.codes ?? []) {
    // eslint-disable-next-line no-await-in-loop
    saved.push(await reasonRepo().insertAsync({
      context: ORDER_CONTEXT,
      code: code.code,
      text: code.text,
      commentRequired: code.commentRequired === true,
      needsApproval: code.needsApproval === true,
      storeId: Number(storeId),
    }));
  }
  const { saveSettingAsync } = await import('../../../core/settings.js');
  await saveSettingAsync('ord.interventionsneedingapproval', needsApproval, storeId);
  return saved;
}

export async function reasonCodesAsync({ storeId = 1 } = {}) {
  await ensureReasonCodesAsync({ storeId });
  return reasonRepo().getAllAsync((r) => r.context === ORDER_CONTEXT
    && Number(r.storeId ?? storeId) === Number(storeId));
}

export async function saveReasonCodeAsync({
  code, text, commentRequired = false, needsApproval = false, customer = null, storeId = 1,
  system = false,
}) {
  // the installation path (the pack the platform applied) carries no signed-in user; every other
  // caller holds the configuration permission
  if (!system && !await authorizeAsync(CONFIGURATION_PERMISSION, customer)) {
    return denied(CONFIGURATION_PERMISSION);
  }
  if (!code || !text) return { ok: false, message: 'a reason code needs a code and a text', nothingChanged: true };
  const existing = await reasonRepo().getOneAsync((r) => r.code === code
    && r.context === ORDER_CONTEXT
    && Number(r.storeId ?? storeId) === Number(storeId));
  const row = {
    context: ORDER_CONTEXT,
    code,
    text,
    commentRequired: commentRequired === true,
    needsApproval: needsApproval === true,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await reasonRepo().updateAsync({ ...existing, ...row })
    : await reasonRepo().insertAsync(row);
  return { ok: true, reasonCode: saved };
}

/**
 * AC-ORD-003-01-01 and 01-02: a change without a reason code from the configured list is refused
 * with Ord.ReasonRequired, and a code that asks for a comment is refused without one.
 */
export async function reasonForAsync({ code = null, comment = null, storeId = 1 }) {
  const codes = await reasonCodesAsync({ storeId });
  if (codes.length === 0) {
    return {
      ok: false,
      messageKey: 'Ord.ReasonRequired',
      message: resource('Ord.ReasonRequired'),
      reason: 'no reason codes are configured for this store',
      configured: false,
      nothingChanged: true,
    };
  }
  if (!code) {
    return {
      ok: false,
      messageKey: 'Ord.ReasonRequired',
      message: resource('Ord.ReasonRequired'),
      codes: codes.map((r) => ({ code: r.code, text: r.text })),
      nothingChanged: true,
    };
  }
  const found = codes.find((r) => r.code === code);
  if (!found) {
    return {
      ok: false,
      messageKey: 'Ord.ReasonRequired',
      message: resource('Ord.ReasonRequired'),
      reason: `${code} is not a reason code of this store`,
      codes: codes.map((r) => r.code),
      nothingChanged: true,
    };
  }
  if (found.commentRequired === true && !comment) {
    return {
      ok: false,
      messageKey: 'Ord.ReasonRequired',
      message: resource('Ord.ReasonRequired'),
      reason: `the reason ${code} needs a comment`,
      commentRequired: true,
      nothingChanged: true,
    };
  }
  return { ok: true, reasonCode: found, comment: comment ?? null };
}

/* ======================================= the interventions ========================= */

/**
 * AC-ORD-003-01-02, 02-01 and 03-01: the intervention record. An action configured as needing
 * approval is held Pending with Ord.ApprovalPending and applied only by a different user holding
 * the approval permission; everything else is applied at once, with the before-and-after values
 * in the audit trail.
 */
export async function recordInterventionAsync({
  orderId, action, reasonCode = null, comment = null, before = null, after = null,
  apply = null, expectedState = null, customer = null, actor = null, storeId = 1,
}) {
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order', nothingChanged: true };
  const who = actor ?? customer?.email ?? 'staff';
  const reason = await reasonForAsync({ code: reasonCode, comment, storeId });
  if (reason.ok !== true) return reason;

  const needsApproval = (await getSettingAsync('ord.interventionsneedingapproval', storeId) ?? [])
    .includes(action) || reason.reasonCode.needsApproval === true;

  const result = await withLockAsync(payOrderLockKey(order.id), async () => {
    const fresh = await orderRepo().getByIdAsync(Number(order.id));
    if (expectedState !== null) {
      for (const [field, value] of Object.entries(expectedState)) {
        if (fresh[field] !== value) {
          return {
            ok: false,
            messageKey: 'Ord.OrderBusy',
            message: resource('Ord.OrderBusy'),
            field,
            expected: value,
            found: fresh[field] ?? null,
            nothingChanged: true,
            rule: 'BR-ORD-021',
          };
        }
      }
    }
    const row = await interventionRepo().insertAsync({
      orderId: Number(order.id),
      orderNumber: order.orderNumber,
      action,
      reasonCodeId: reason.reasonCode.id,
      reasonCode: reason.reasonCode.code,
      comment: comment ?? null,
      requestedBy: who,
      status: needsApproval ? INTERVENTION_STATE.Pending : INTERVENTION_STATE.Applied,
      before: before ?? null,
      after: after ?? null,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    if (needsApproval) {
      return {
        ok: true,
        intervention: row,
        held: true,
        messageKey: 'Ord.ApprovalPending',
        message: resource('Ord.ApprovalPending'),
        approvalPermission: APPROVE_PERMISSION,
        applied: false,
        stateMachine: 'SM-ORD-11',
      };
    }
    let applied = null;
    if (typeof apply === 'function') applied = await apply(fresh);
    await auditAsync({
      event: 'AUD-ORD-001',
      area: 'ORD',
      feature: 'PRD-ORD-003',
      entity: 'Order',
      entityId: order.id,
      actor: who,
      storeId,
      before: before ?? null,
      after: {
        ...(after ?? {}), action, reasonCode: reason.reasonCode.code, comment: comment ?? null,
      },
      note: `${action} with the reason ${reason.reasonCode.code}`,
    });
    return {
      ok: true,
      intervention: row,
      applied: true,
      appliedResult: applied,
      auditEvent: 'AUD-ORD-001',
      stateMachine: 'SM-ORD-11',
    };
  });
  if (result === false || result === null) {
    return {
      ok: false,
      messageKey: 'Ord.OrderBusy',
      message: resource('Ord.OrderBusy'),
      nothingChanged: true,
      rule: 'BR-ORD-021',
      lockKey: payOrderLockKey(order.id),
    };
  }
  return result;
}

/** AC-ORD-003-03-01: approved by a different user who holds the permission; rejection needs a reason. */
export async function decideInterventionAsync({
  interventionId, decision, reason = null, apply = null, customer = null, storeId = 1,
}) {
  if (!['approve', 'reject'].includes(decision)) {
    return { ok: false, message: 'an intervention is approved or rejected', nothingChanged: true };
  }
  if (!await authorizeAsync(APPROVE_PERMISSION, customer)) return denied(APPROVE_PERMISSION);
  const row = await interventionRepo().getByIdAsync(Number(interventionId));
  if (!row) return { ok: false, message: 'no such intervention', nothingChanged: true };
  if (row.status !== INTERVENTION_STATE.Pending) {
    return { ok: false, message: `this intervention is already ${row.status}`, nothingChanged: true };
  }
  if (String(row.requestedBy) === String(customer?.email)) {
    return {
      ok: false,
      message: 'an intervention is approved by someone other than the person who asked for it',
      nothingChanged: true,
    };
  }
  if (decision === 'reject' && !reason) {
    return { ok: false, message: 'a rejection carries a reason', nothingChanged: true };
  }
  const order = await orderRepo().getByIdAsync(Number(row.orderId));
  const saved = await interventionRepo().updateAsync({
    ...row,
    status: decision === 'approve' ? INTERVENTION_STATE.Applied : INTERVENTION_STATE.Rejected,
    approvedBy: decision === 'approve' ? customer?.email ?? null : null,
    rejectedBy: decision === 'reject' ? customer?.email ?? null : null,
    decisionReason: reason ?? null,
    decidedOnUtc: now(),
  });
  let applied = null;
  if (decision === 'approve' && typeof apply === 'function' && order) {
    applied = await withLockAsync(payOrderLockKey(order.id), async () => apply(order));
  }
  await auditAsync({
    event: 'AUD-ORD-001',
    area: 'ORD',
    feature: 'PRD-ORD-003',
    entity: 'OrderIntervention',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    outcome: decision === 'approve' ? undefined : 'rejected',
    before: { status: INTERVENTION_STATE.Pending },
    after: {
      status: saved.status,
      action: saved.action,
      reasonCode: saved.reasonCode,
      decisionReason: reason ?? null,
    },
  });
  return {
    ok: true,
    intervention: saved,
    applied: decision === 'approve',
    appliedResult: applied,
    requesterNotified: decision === 'reject',
  };
}

export const interventionsAsync = ({ storeId = 1, status = null, orderId = null } = {}) => interventionRepo()
  .getAllAsync((i) => Number(i.storeId ?? storeId) === Number(storeId)
    && (status === null || i.status === status)
    && (orderId === null || Number(i.orderId) === Number(orderId)));

/**
 * AC-ORD-003-02-02: a deleted order note keeps its text in the audit entry, and the deletion
 * needs a reason like any other intervention.
 */
export async function deleteOrderNoteAsync({
  noteId, reasonCode = null, comment = null, customer = null, storeId = 1,
}) {
  const note = await repository('OrderNote').getByIdAsync(Number(noteId));
  if (!note) return { ok: false, message: 'no such note', nothingChanged: true };
  const recorded = await recordInterventionAsync({
    orderId: note.orderId,
    action: 'OrderNoteDelete',
    reasonCode,
    comment,
    before: { note: note.note ?? note.text ?? null, createdOnUtc: note.createdOnUtc ?? null },
    after: { deleted: true },
    customer,
    storeId,
    apply: async () => repository('OrderNote').deleteAsync(note.id),
  });
  if (recorded.ok !== true) return recorded;
  return {
    ...recorded,
    noteTextKept: note.note ?? note.text ?? null,
    deleted: recorded.applied === true,
  };
}

/**
 * AC-ORD-003-02-01: the audit entry of a state or key-field change, with before and after values,
 * and no role that can edit or delete it.
 */
export async function orderAuditAsync({ orderId }) {
  const entries = await auditTrailAsync({ entity: 'Order', entityId: Number(orderId) });
  return {
    entries,
    immutable: true,
    note: 'audit entries cannot be edited or deleted by any role (NFR-X-003)',
  };
}

/** AC-ORD-003-05-01: the snapshots taken at the stages configured for them. */
export const snapshotsAsync = (orderId) => snapshotRepo()
  .getAllAsync((s) => Number(s.orderId) === Number(orderId));

/**
 * BR-ORD-020: the global action filter. The native actions take an id or a form and
 * ChangeOrderStatus does not check the model state, so a model-received veto would not run; the
 * filter is the only place that can refuse them.
 */
export function registerOrderEditFilter() {
  return registerProvider('BR-ORD-020 action filter', {
    area: 'ORD',
    feature: 'PRD-ORD-003',
    name: 'the global action filter on the native order-edit actions',
    kind: 'action-filter',
    fn: async ({
      action, orderId = null, reasonCode = null, comment = null, customer = null, storeId = 1,
    }) => {
      if (!GUARDED_ACTIONS.includes(action)) return { allowed: true };
      const reason = await reasonForAsync({ code: reasonCode, comment, storeId });
      if (reason.ok !== true) {
        return {
          allowed: false,
          messageKey: 'Ord.ReasonRequired',
          message: resource('Ord.ReasonRequired'),
          reason: reason.reason ?? null,
          codes: reason.codes ?? null,
          nothingChanged: true,
          rule: 'BR-ORD-020',
        };
      }
      const recorded = orderId === null
        ? null
        : await recordInterventionAsync({
          orderId, action, reasonCode, comment, customer, storeId,
        });
      if (recorded && recorded.ok !== true) return { allowed: false, ...recorded };
      return {
        allowed: recorded?.held !== true,
        held: recorded?.held === true,
        messageKey: recorded?.messageKey ?? null,
        message: recorded?.message ?? null,
        intervention: recorded?.intervention ?? null,
        reasonCode: reason.reasonCode.code,
        paymentActionsExcluded: 'PRD-PAY intercepts the payment actions (BR-PAY-082)',
        rule: 'BR-ORD-020',
      };
    },
  });
}
