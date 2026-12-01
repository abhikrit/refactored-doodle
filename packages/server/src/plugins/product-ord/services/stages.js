// PRD-ORD-002 the configurable order status model.
//
// The stage model is a plugin entity, never the native OrderStatus enum (BR-ORD-010): each stage
// declares the native statuses it may coexist with, and OrderStatusId is never set here. The model
// itself comes from the configuration pack (the pack row "Order status model and reason codes",
// vertical then client), so a client is onboarded by applying a pack and no stage name is written
// in code.
//
// Only declared transitions are allowed (BR-ORD-011). Auto-advance runs from native events in
// consumers that swallow exceptions, so an undeclared or failed auto-advance is written to a stage
// exceptions list that a scheduled task re-checks (BR-ORD-012).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { publishAsync, subscribe } from '../../../core/events.js';
import { providers, registerProvider, runProviders } from '../../../core/providers.js';
import { withLockAsync } from '../../../core/locker.js';
import { payOrderLockKey } from '../../product-chk/services/order-processing.js';

const now = () => new Date().toISOString();
const orderRepo = () => repository('Order');
const stageRepo = () => repository('OrderStageDefinition');
const transitionRepo = () => repository('OrderStageTransition');
const historyRepo = () => repository('OrderStageHistory');
const exceptionRepo = () => repository('OrderStageException');
const acceptanceRepo = () => repository('OrderAcceptance');

/** The four native values of 5.00.1; the enum is never changed (BR-ORD-010). */
export const NATIVE_STATUSES = ['Pending', 'Processing', 'Complete', 'Cancelled'];

/** The operational codes PRD-ADM-007 groups by (BR-ORD-015). */
export const OPERATIONAL_STAGES = ['AwaitingPickup', 'AwaitingSorting', 'AwaitingDispatch', 'OutForLastMile'];

/**
 * The product event codes ORD registers with PRD-TRK-005 (BR-TRK-023, AC-ORD-002-03-02). The names
 * are the chapter's own list, in its order.
 */
export const ORD_EVENT_CODES = [
  'Ord.Core.StageChanged', 'Ord.Core.Cancelled', 'Ord.Core.SellerDeadlineReminder',
  'Ord.Core.PartialSupplyProposed', 'Ord.Core.SlaEscalation', 'Ord.Core.RfqInvitation',
  'Ord.Core.RfqAnswered', 'Ord.Core.QuoteReceived', 'Ord.Core.CounterOffer',
  'Ord.Core.QuoteDeclined', 'Ord.Core.QuoteExpired', 'Ord.Core.RequisitionDecided',
  'Ord.Core.ContractForReview', 'Ord.Core.ContractForSigning', 'Ord.Core.LetterIssued',
  'Ord.Core.SecurityExpiring', 'Ord.Core.GroupDealOutcome',
];

const CONFIGURATION_PERMISSION = 'Orders.Core.Configuration.CreateEditDelete';
const STATUS_OVERRIDE_PERMISSION = 'Orders.Core.Status.Override';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ======================================= the model =================================== */

/**
 * AC-ORD-002-01-01: the model is accepted only if every stage maps to at least one native value
 * and every transition is between defined stages.
 */
export async function saveStageModelAsync({
  stages = [], confirmationRule = null, acceptanceEnabled = null, acceptanceWindowDays = null,
  snapshotStages = null, scope = 'order', productType = null, customer = null, storeId = 1,
  source = 'the configuration pack', system = false,
}) {
  // the installation path (the pack the platform applied) carries no signed-in user; an
  // administrator editing the model on the configuration screen holds the permission
  if (!system && !await authorizeAsync(CONFIGURATION_PERMISSION, customer)) {
    return denied(CONFIGURATION_PERMISSION);
  }
  if (stages.length === 0) {
    return { ok: false, message: 'a stage model needs at least one stage', nothingChanged: true };
  }
  const codes = stages.map((s) => s.code);
  const problems = [];
  for (const stage of stages) {
    const native = stage.nativeStatuses ?? [];
    if (native.length === 0) {
      problems.push(`the stage ${stage.code} maps to no native order status`);
    }
    for (const value of native) {
      if (!NATIVE_STATUSES.includes(value)) {
        problems.push(`${value} is not one of the four native order statuses`);
      }
    }
    for (const target of stage.transitions ?? []) {
      if (!codes.includes(target)) {
        problems.push(`the stage ${stage.code} declares a move to ${target}, which is not a stage of this model`);
      }
    }
    if (stage.operationalStage && !OPERATIONAL_STAGES.includes(stage.operationalStage)) {
      problems.push(`${stage.operationalStage} is not an operational stage of the operations console`);
    }
  }
  if (problems.length > 0) {
    return {
      ok: false,
      problems,
      nothingChanged: true,
      rule: 'BR-ORD-010',
      nativeEnumChanged: false,
    };
  }

  // the model replaces the one of this scope, so a pack applies cleanly
  for (const row of await stageRepo().getAllAsync((d) => String(d.scope ?? 'order') === String(scope)
    && String(d.productType ?? '') === String(productType ?? '')
    && Number(d.storeId ?? storeId) === Number(storeId))) {
    await stageRepo().deleteAsync(row.id);
  }
  for (const row of await transitionRepo().getAllAsync((t) => String(t.scope ?? 'order') === String(scope)
    && Number(t.storeId ?? storeId) === Number(storeId))) {
    await transitionRepo().deleteAsync(row.id);
  }
  const saved = [];
  for (const [index, stage] of stages.entries()) {
    // eslint-disable-next-line no-await-in-loop
    saved.push(await stageRepo().insertAsync({
      code: stage.code,
      name: stage.name ?? stage.code,
      nativeStatuses: stage.nativeStatuses,
      visibleToCustomer: stage.visibleToCustomer === true,
      notify: stage.notify === true,
      trkEventCode: stage.notify === true ? (stage.trkEventCode ?? 'Ord.Core.StageChanged') : null,
      autoEvent: stage.autoEvent ?? null,
      isSnapshotStage: stage.isSnapshotStage === true
        || (snapshotStages ?? []).includes(stage.code),
      operationalStage: stage.operationalStage ?? null,
      isDeliveryStage: stage.isDeliveryStage === true,
      scope,
      productType,
      sequence: index + 1,
      storeId: Number(storeId),
    }));
    for (const target of stage.transitions ?? []) {
      // eslint-disable-next-line no-await-in-loop
      await transitionRepo().insertAsync({
        from: stage.code, to: target, scope, storeId: Number(storeId),
      });
    }
  }
  if (confirmationRule !== null) await saveStageSettingAsync('ord.confirmationrule', confirmationRule, storeId);
  if (acceptanceEnabled !== null) await saveStageSettingAsync('ord.acceptanceenabled', acceptanceEnabled, storeId);
  if (acceptanceWindowDays !== null) await saveStageSettingAsync('ord.acceptancewindowdays', acceptanceWindowDays, storeId);
  return {
    ok: true,
    stages: saved,
    transitions: await transitionRepo().getAllAsync((t) => String(t.scope ?? 'order') === String(scope)),
    nativeEnumChanged: false,
    source,
    rule: 'BR-ORD-010',
  };
}

async function saveStageSettingAsync(key, value, storeId) {
  const { saveSettingAsync } = await import('../../../core/settings.js');
  return saveSettingAsync(key, value, storeId);
}

/**
 * AC-ORD-002-01-02: the stage set of the configuration pack. Applying a pack re-seeds the store,
 * so the model is loaded again the first time anything reads it.
 */
export async function ensureStageModelAsync({ storeId = 1 } = {}) {
  const existing = await stageRepo().getAllAsync((d) => String(d.scope ?? 'order') === 'order'
    && Number(d.storeId ?? storeId) === Number(storeId));
  if (existing.length > 0) return existing;
  // the model is the one the applied configuration pack carries, so no stage name is written in
  // code; where no pack has been applied there is no model and nothing moves
  const { currentState } = await import('../../product-plt/services/platform.js');
  const model = currentState()?.report?.entities?.orderStages ?? null;
  if (!model) return [];
  const saved = await saveStageModelAsync({
    system: true,
    stages: model.stages ?? [],
    confirmationRule: model.confirmationRule ?? null,
    acceptanceEnabled: model.acceptanceEnabled ?? null,
    acceptanceWindowDays: model.acceptanceWindowDays ?? null,
    snapshotStages: model.snapshotStages ?? null,
    storeId,
    source: 'the configuration pack',
  });
  return saved.ok === true ? saved.stages : [];
}

export async function stageModelAsync({ storeId = 1, scope = 'order', productType = null } = {}) {
  if (scope === 'order') await ensureStageModelAsync({ storeId });
  const stages = (await stageRepo().getAllAsync((d) => String(d.scope ?? 'order') === String(scope)
    && String(d.productType ?? '') === String(productType ?? '')
    && Number(d.storeId ?? storeId) === Number(storeId)))
    .slice()
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
  const transitions = await transitionRepo().getAllAsync((t) => String(t.scope ?? 'order') === String(scope)
    && Number(t.storeId ?? storeId) === Number(storeId));
  return {
    stages,
    transitions,
    scope,
    productType,
    stageOf: (code) => stages.find((s) => s.code === code) ?? null,
    isDeclared: (from, to) => transitions.some((t) => t.from === from && t.to === to),
  };
}

export async function initialStageAsync({ storeId = 1 } = {}) {
  const model = await stageModelAsync({ storeId });
  const first = model.stages[0] ?? null;
  if (!first) {
    return { stage: null, orderStatus: 'Pending', note: 'no stage model is configured for this store' };
  }
  return {
    stage: first.code,
    stageName: first.name,
    orderStatus: first.nativeStatuses[0],
    fromPack: true,
  };
}

/* ======================================= moving between stages ====================== */

async function writeHistoryAsync({
  order, from, to, actor, reasonCodeId = null, how, storeId,
}) {
  return historyRepo().insertAsync({
    orderId: Number(order.id),
    orderNumber: order.orderNumber,
    from,
    stage: to,
    changedOnUtc: now(),
    changedBy: actor,
    reasonCodeId,
    how,
    storeId: Number(storeId),
  });
}

/** AC-ORD-003-05-01: the read-only snapshot of a stage configured for one. */
async function snapshotAsync({ order, stage, storeId }) {
  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id));
  return repository('OrderSnapshot').insertAsync({
    orderId: Number(order.id),
    stage,
    json: JSON.stringify({
      orderNumber: order.orderNumber,
      stage,
      total: order.total,
      currency: order.currency ?? null,
      paymentStatus: order.paymentStatus ?? null,
      shippingStatus: order.shippingStatus ?? null,
      orderStatus: order.orderStatus ?? null,
      billingAddress: order.billingAddress ?? null,
      shippingAddress: order.shippingAddress ?? null,
      items: items.map((i) => ({
        orderItemId: i.id, productName: i.productName, quantity: i.quantity, unitPrice: i.unitPrice,
      })),
    }),
    readOnly: true,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
}

/**
 * The one place a stage is written. The transition must be declared; a target stage that needs a
 * different native status is refused unless the move goes through the native service
 * (BR-ORD-011), and every change is audited and may carry a snapshot.
 */
async function applyStageAsync({
  order, to, actor, how, reasonCodeId = null, storeId = 1, nativeCall = null,
}) {
  const model = await stageModelAsync({ storeId });
  const target = model.stageOf(to);
  const from = order.stage ?? null;
  if (!target) {
    return {
      ok: false,
      messageKey: 'Ord.TransitionNotAllowed',
      message: resource('Ord.TransitionNotAllowed'),
      reason: `${to} is not a stage of this model`,
      stage: from,
      nothingChanged: true,
    };
  }
  if (from !== null && !model.isDeclared(from, to)) {
    await auditAsync({
      event: 'AUD-ORD-002',
      area: 'ORD',
      feature: 'PRD-ORD-002',
      entity: 'Order',
      entityId: order.id,
      actor,
      storeId,
      outcome: 'rejected',
      before: { stage: from },
      after: { attemptedStage: to, how },
    });
    return {
      ok: false,
      messageKey: 'Ord.TransitionNotAllowed',
      message: resource('Ord.TransitionNotAllowed'),
      reason: `no move from ${from} to ${to} is declared`,
      stage: from,
      nothingChanged: true,
      logged: true,
      rule: 'BR-ORD-011',
    };
  }
  const current = from === null ? null : model.stageOf(from);
  const nativeNow = order.orderStatus ?? current?.nativeStatuses?.[0] ?? 'Pending';
  const compatible = target.nativeStatuses.includes(nativeNow);
  if (!compatible && nativeCall === null) {
    return {
      ok: false,
      messageKey: 'Ord.TransitionNotAllowed',
      message: resource('Ord.TransitionNotAllowed'),
      reason: `the stage ${to} needs the native status ${target.nativeStatuses.join(' or ')}, which only the native service sets`,
      nativeStatusNow: nativeNow,
      nativeService: target.nativeStatuses.includes('Cancelled') ? 'CancelOrderAsync' : 'the native payment and shipping actions',
      stage: from,
      nothingChanged: true,
      rule: 'BR-ORD-011',
    };
  }
  const saved = await orderRepo().updateAsync({
    ...order,
    stage: to,
    stageName: target.name,
    orderStatus: compatible ? nativeNow : target.nativeStatuses[0],
    stageChangedOnUtc: now(),
  });
  const history = await writeHistoryAsync({
    order: saved, from, to, actor, reasonCodeId, how, storeId,
  });
  await auditAsync({
    event: 'AUD-ORD-001',
    area: 'ORD',
    feature: 'PRD-ORD-002',
    entity: 'Order',
    entityId: order.id,
    actor,
    storeId,
    before: { stage: from, orderStatus: nativeNow },
    after: { stage: to, orderStatus: saved.orderStatus, how },
  });
  let snapshot = null;
  if (target.isSnapshotStage === true) {
    snapshot = await snapshotAsync({ order: saved, stage: to, storeId });
  }
  // AC-ORD-002-03-01: a stage visible to customers raises its event code; TRK-005 decides what is
  // sent, to whom and on which channel. ORD sends nothing itself.
  let notified = null;
  if (target.visibleToCustomer === true && target.notify === true) {
    notified = await raiseStageEventAsync({ order: saved, stage: target, storeId });
  }
  return {
    ok: true,
    order: saved,
    stage: to,
    stageName: target.name,
    from,
    history,
    snapshot,
    notified,
    visibleToCustomer: target.visibleToCustomer === true,
    nativeStatus: saved.orderStatus,
    nativeEnumChanged: false,
  };
}

async function raiseStageEventAsync({ order, stage, storeId }) {
  const code = stage.trkEventCode ?? 'Ord.Core.StageChanged';
  try {
    const { sendEventAsync, isEventCodeRegistered } = await import('../../product-trk/services/event-codes.js');
    if (!isEventCodeRegistered(code)) {
      return { sent: false, reason: `the event code ${code} is not registered with PRD-TRK-005` };
    }
    const messages = await sendEventAsync({
      code,
      to: order.customerEmail ?? null,
      tokens: {
        'Order.OrderNumber': order.orderNumber,
        'Order.Stage': stage.name,
        'Order.StageDate': new Date().toDateString(),
      },
      storeId,
      order,
    });
    return {
      sent: true, code, through: 'PRD-TRK-005', messages,
    };
  } catch (err) {
    return { sent: false, code, reason: err.message };
  }
}

/**
 * AC-ORD-002-02-01 and 02-02: a manual stage change. Every ORD order action runs under the shared
 * order lock (BR-ORD-021), re-reads the order inside it and refuses when the expected state no
 * longer holds (AC-ORD-003-04-01).
 */
export async function changeStageAsync({
  orderNumber, orderId = null, to, reasonCode = null, comment = null, expectedStage = null,
  customer = null, actor = null, storeId = 1,
}) {
  const order = orderId !== null
    ? await orderRepo().getByIdAsync(Number(orderId))
    : await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order', nothingChanged: true };
  const who = actor ?? customer?.email ?? 'staff';
  const { reasonForAsync } = await import('./interventions.js');
  const reason = await reasonForAsync({ code: reasonCode, comment, storeId });
  if (reason.ok !== true) return reason;

  const result = await withLockAsync(payOrderLockKey(order.id), async () => {
    const fresh = await orderRepo().getByIdAsync(Number(order.id));
    if (expectedStage !== null && fresh.stage !== expectedStage) {
      return {
        ok: false,
        messageKey: 'Ord.OrderBusy',
        message: resource('Ord.OrderBusy'),
        stage: fresh.stage,
        nothingChanged: true,
        rule: 'BR-ORD-021',
      };
    }
    const model = await stageModelAsync({ storeId });
    const target = model.stageOf(to);
    // BR-ORD-011: Cancelled is reached through the native service, which ORD calls
    if (target?.nativeStatuses?.includes('Cancelled') && !target.nativeStatuses.includes(fresh.orderStatus ?? 'Pending')) {
      const { cancelOrderAsync } = await import('../../product-chk/services/validation.js');
      const cancelled = await cancelOrderAsync({
        orderNumber: fresh.orderNumber, actor: who, reason: reason.reasonCode.code, storeId,
      }).catch((err) => ({ ok: false, message: err.message }));
      if (cancelled?.ok === false) return { ...cancelled, nothingChanged: true };
      const afterNative = await orderRepo().getByIdAsync(Number(fresh.id));
      if (afterNative.stage === to) {
        // the auto-advance consumer of the native status change moved it already
        return {
          ok: true,
          order: afterNative,
          stage: to,
          stageName: target.name,
          from: fresh.stage,
          through: 'the native cancellation service and the stage consumer',
        };
      }
      return applyStageAsync({
        order: afterNative,
        to,
        actor: who,
        how: 'a manual change through the native cancellation service',
        reasonCodeId: reason.reasonCode.id,
        storeId,
        nativeCall: 'CancelOrderAsync',
      });
    }
    return applyStageAsync({
      order: fresh,
      to,
      actor: who,
      how: 'a manual change',
      reasonCodeId: reason.reasonCode.id,
      storeId,
    });
  });
  if (result === false || result === null) {
    return {
      ok: false,
      messageKey: 'Ord.OrderBusy',
      message: resource('Ord.OrderBusy'),
      nothingChanged: true,
      rule: 'BR-ORD-021',
    };
  }
  return { ...result, reasonCode: reason.reasonCode.code };
}

/**
 * AC-ORD-002-01-03: the auto-advance rules. The caller names the native or module event, never a
 * stage, so the stage names live only in the pack. An undeclared or failed move goes to the stage
 * exceptions list (BR-ORD-012) and the consumer swallows it.
 */
export async function autoAdvanceAsync({
  orderNumber, orderId = null, event, actor = 'the system', storeId = 1,
}) {
  const order = orderId !== null
    ? await orderRepo().getByIdAsync(Number(orderId))
    : await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const model = await stageModelAsync({ storeId });
  const target = model.stages.find((s) => s.autoEvent === event);
  if (!target) {
    return {
      ok: false,
      advanced: false,
      reason: `no stage of this model is linked to ${event}`,
      event,
    };
  }
  if (order.stage === target.code) {
    return {
      ok: true, advanced: false, stage: order.stage, alreadyThere: true,
    };
  }
  const result = await applyStageAsync({
    order,
    to: target.code,
    actor,
    how: `the auto-advance rule of ${event}`,
    storeId,
    // the native status is already what the native event set, so an auto-advance follows it
    nativeCall: event,
  });
  if (result.ok !== true) {
    const row = await exceptionRepo().insertAsync({
      orderId: Number(order.id),
      orderNumber: order.orderNumber,
      event,
      fromStage: order.stage ?? null,
      toStage: target.code,
      reason: result.reason ?? result.message,
      messageKey: result.messageKey ?? null,
      status: 'Open',
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
    return {
      ok: false,
      advanced: false,
      exception: row,
      reason: result.reason ?? result.message,
      rule: 'BR-ORD-012',
      swallowed: true,
    };
  }
  return { ...result, advanced: true, event };
}

/** BR-ORD-012: the task that re-checks what the consumers could not do. */
export async function runStageExceptionTaskAsync({ storeId = 1 } = {}) {
  const open = await exceptionRepo().getAllAsync((e) => e.status === 'Open'
    && Number(e.storeId ?? storeId) === Number(storeId));
  const cleared = [];
  const still = [];
  for (const row of open) {
    // eslint-disable-next-line no-await-in-loop
    const order = await orderRepo().getByIdAsync(Number(row.orderId));
    if (!order) continue;
    // eslint-disable-next-line no-await-in-loop
    const retried = await applyStageAsync({
      order,
      to: row.toStage,
      actor: 'the stage exception task',
      how: `a retry of the auto-advance rule of ${row.event}`,
      storeId,
      nativeCall: row.event,
    });
    if (retried.ok === true) {
      // eslint-disable-next-line no-await-in-loop
      cleared.push(await exceptionRepo().updateAsync({
        ...row, status: 'Cleared', clearedOnUtc: now(),
      }));
    } else {
      still.push({ id: row.id, reason: retried.reason ?? retried.message });
    }
  }
  return {
    ok: true,
    checked: open.length,
    cleared: cleared.length,
    stillOpen: still,
    rule: 'BR-ORD-012',
  };
}

/** The stage codes in the order the model declares them, for "never backwards" checks. */
export async function stageSequenceAsync({ storeId = 1 } = {}) {
  const model = await stageModelAsync({ storeId });
  return model.stages.map((s) => s.code);
}

/** The stage an auto-advance event leads to, where the model links one. */
export async function stageForEventAsync({ event, storeId = 1 }) {
  const model = await stageModelAsync({ storeId });
  return model.stages.find((s) => s.autoEvent === event) ?? null;
}

/**
 * The system path: a stage set by a module that already holds the native state (a shipment action,
 * a payment, the hub). It needs no reason code - only a manual edit does (BR-ORD-020) - but it
 * still follows the declared transitions and is audited.
 */
export async function setStageAsync({
  orderNumber, orderId = null, to, actor = 'the system', how = 'a module action', storeId = 1,
}) {
  const order = orderId !== null
    ? await orderRepo().getByIdAsync(Number(orderId))
    : await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  return applyStageAsync({
    order, to, actor, how, storeId, nativeCall: how,
  });
}

export const stageExceptionsAsync = ({ storeId = 1, status = 'Open' } = {}) => exceptionRepo()
  .getAllAsync((e) => Number(e.storeId ?? storeId) === Number(storeId)
    && (status === null || e.status === status));

export const stageHistoryAsync = (orderId) => historyRepo()
  .getAllAsync((h) => Number(h.orderId) === Number(orderId));

/**
 * AC-ORD-002-02-03: the filter on the native admin order-status change. The native action sets
 * OrderStatusId directly, so it is allowed only with the override permission and a reason, and the
 * stage is then re-aligned to a stage mapped to the new status.
 */
export function registerStatusChangeFilter() {
  return registerProvider('BR-ORD-020 action filter', {
    area: 'ORD',
    feature: 'PRD-ORD-002',
    name: 'the action filter on the native order-status change',
    kind: 'action-filter',
    fn: async ({
      action, orderId = null, orderStatus = null, reasonCode = null, comment = null,
      customer = null, storeId = 1,
    }) => {
      if (action !== 'ChangeOrderStatus') return { allowed: true };
      if (!await authorizeAsync(STATUS_OVERRIDE_PERMISSION, customer)) {
        return {
          allowed: false,
          messageKey: 'Ord.ReasonRequired',
          message: resource('Ord.ReasonRequired'),
          permission: STATUS_OVERRIDE_PERMISSION,
          denied: true,
        };
      }
      const { reasonForAsync } = await import('./interventions.js');
      const reason = await reasonForAsync({ code: reasonCode, comment, storeId });
      if (reason.ok !== true) {
        return {
          allowed: false,
          messageKey: 'Ord.ReasonRequired',
          message: resource('Ord.ReasonRequired'),
          reason: reason.message,
        };
      }
      const order = await orderRepo().getByIdAsync(Number(orderId));
      if (!order) return { allowed: false, message: 'no such order' };
      const model = await stageModelAsync({ storeId });
      const aligned = model.stages.find((s) => (s.nativeStatuses ?? []).includes(orderStatus));
      const saved = await orderRepo().updateAsync({
        ...order,
        orderStatus,
        stage: aligned?.code ?? order.stage,
        stageName: aligned?.name ?? order.stageName,
      });
      if (aligned) {
        await writeHistoryAsync({
          order: saved,
          from: order.stage ?? null,
          to: aligned.code,
          actor: customer?.email ?? 'staff',
          reasonCodeId: reason.reasonCode.id,
          how: 'the native order-status change, re-aligned by the filter',
          storeId,
        });
      }
      await auditAsync({
        event: 'AUD-ORD-001',
        area: 'ORD',
        feature: 'PRD-ORD-002',
        entity: 'Order',
        entityId: order.id,
        actor: customer?.email ?? null,
        storeId,
        before: { orderStatus: order.orderStatus ?? null, stage: order.stage ?? null },
        after: { orderStatus, stage: saved.stage, reasonCode: reason.reasonCode.code },
      });
      return {
        allowed: true,
        realigned: true,
        stage: saved.stage,
        reasonCode: reason.reasonCode.code,
        permission: STATUS_OVERRIDE_PERMISSION,
      };
    },
  });
}

/* ======================================= what the customer sees ===================== */

/** AC-ORD-002-03-01: the localised stage name and its date, for My account. */
export async function customerStageAsync({ orderNumber, storeId = 1 }) {
  const order = await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return null;
  const model = await stageModelAsync({ storeId });
  const stage = model.stageOf(order.stage);
  if (!stage || stage.visibleToCustomer !== true) {
    return { shown: false, reason: 'this stage is not shown to customers' };
  }
  const history = (await stageHistoryAsync(order.id))
    .filter((h) => h.stage === order.stage)
    .sort((a, b) => String(b.changedOnUtc).localeCompare(String(a.changedOnUtc)))[0] ?? null;
  return {
    shown: true,
    code: stage.code,
    name: stage.name,
    changedOnUtc: history?.changedOnUtc ?? order.stageChangedOnUtc ?? null,
  };
}

/** AC-ORD-002-03-02: the event codes ORD registers with PRD-TRK-005 at installation. */
export async function registerOrdEventCodesAsync() {
  const { registerEventCode } = await import('../../product-trk/services/event-codes.js');
  const registered = [];
  for (const code of ORD_EVENT_CODES) {
    registered.push(registerEventCode({
      code,
      owner: 'Product.ORD',
      feature: 'PRD-ORD-002',
      category: 'Order',
      defaultChannels: ['email', 'sms'],
      content: {
        email: 'Order %Order.OrderNumber% is now %Order.Stage%.',
        sms: 'Order %Order.OrderNumber%: %Order.Stage%.',
      },
    }));
  }
  return { ok: true, codes: registered.map((r) => r.code), through: 'IC-TRK-04 RegisterEventCode' };
}

/** A stage cannot be set to notify without a registered event code (AC-ORD-002-03-02). */
export async function stageNotifyCheckAsync({ stage }) {
  const { isEventCodeRegistered } = await import('../../product-trk/services/event-codes.js');
  if (stage.notify !== true) return { ok: true, notify: false };
  const code = stage.trkEventCode ?? 'Ord.Core.StageChanged';
  if (!isEventCodeRegistered(code)) {
    return {
      ok: false,
      message: `the stage ${stage.code} cannot notify until the event code ${code} is registered with PRD-TRK-005`,
    };
  }
  return { ok: true, notify: true, code };
}

/* ======================================= acceptance ================================= */

/**
 * AC-ORD-002-04-01 and 04-03: the buyer accepts a delivered order. The dispute check runs inside
 * the order lock through IC-RET-01, and the event is published once (BR-ORD-013).
 */
export async function recordAcceptanceAsync({
  orderNumber, orderId = null, acceptedBy = 'buyer', deemed = false, customer = null, storeId = 1,
}) {
  const order = orderId !== null
    ? await orderRepo().getByIdAsync(Number(orderId))
    : await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const enabled = await getSettingAsync('ord.acceptanceenabled', storeId);
  if (enabled !== true) {
    return {
      ok: false,
      message: 'order acceptance is not enabled for this store',
      setting: 'ord.acceptanceenabled',
      stated: enabled !== undefined && enabled !== null,
    };
  }
  const already = await acceptanceRepo().getOneAsync((a) => Number(a.orderId) === Number(order.id));
  if (already) {
    // BR-ORD-013: the event is published once per order
    return {
      ok: true, acceptance: already, alreadyAccepted: true, eventPublished: false,
    };
  }
  const model = await stageModelAsync({ storeId });
  const current = model.stageOf(order.stage);
  if (current?.isDeliveryStage !== true) {
    return {
      ok: false,
      message: 'only a delivered order can be accepted',
      stage: order.stage,
      nothingChanged: true,
    };
  }
  const result = await withLockAsync(payOrderLockKey(order.id), async () => {
    // AC-ORD-002-04-03: the open-case check runs inside the lock
    const [ret] = providers('IC-RET-01');
    if (ret) {
      const answer = await ret.fn({ operation: 'HasOpenCase', orderId: order.id, storeId })
        .catch(() => null);
      if (answer?.hasOpenCase === true || answer?.open === true) {
        return {
          ok: false,
          messageKey: 'Ord.AcceptanceBlockedByDispute',
          message: resource('Ord.AcceptanceBlockedByDispute'),
          nothingChanged: true,
        };
      }
    }
    const acceptance = await acceptanceRepo().insertAsync({
      orderId: Number(order.id),
      orderNumber: order.orderNumber,
      acceptedOnUtc: now(),
      acceptedBy,
      deemed: deemed === true,
      storeId: Number(storeId),
    });
    const moved = await applyStageAsync({
      order,
      to: model.stages.find((s) => s.code === 'Accepted')?.code ?? 'Accepted',
      actor: acceptedBy,
      how: deemed ? 'the acceptance-window task' : 'the buyer accepting the order',
      storeId,
    });
    await publishAsync('OrderAcceptedEvent', {
      orderId: Number(order.id),
      acceptedOnUtc: acceptance.acceptedOnUtc,
      acceptedBy,
      deemed: deemed === true,
    });
    await auditAsync({
      event: 'AUD-ORD-003',
      area: 'ORD',
      feature: 'PRD-ORD-002',
      entity: 'Order',
      entityId: order.id,
      actor: customer?.email ?? acceptedBy,
      storeId,
      after: { acceptedBy, deemed: deemed === true, stage: moved.stage ?? null },
    });
    return {
      ok: true,
      acceptance,
      stage: moved.stage ?? order.stage,
      stageMoved: moved.ok === true,
      eventPublished: true,
      event: 'OrderAcceptedEvent',
      contract: 'IC-ORD-01',
      consumedBy: 'PRD-PAY-007, which only enqueues the release',
      rule: 'BR-ORD-013',
    };
  });
  if (result === false || result === null) {
    return {
      ok: false, messageKey: 'Ord.OrderBusy', message: resource('Ord.OrderBusy'), nothingChanged: true,
    };
  }
  return result;
}

/** AC-ORD-002-04-02: deemed acceptance, only where a window is configured. */
export async function runAcceptanceWindowTaskAsync({ storeId = 1, at = null } = {}) {
  const windowDays = await getSettingAsync('ord.acceptancewindowdays', storeId);
  const stated = windowDays !== undefined && windowDays !== null;
  if (!stated) {
    return {
      ok: true,
      accepted: 0,
      noWindowConfigured: true,
      setting: 'ord.acceptancewindowdays',
      note: 'with no window configured there is no deemed acceptance',
    };
  }
  const when = at ? new Date(at) : new Date();
  const model = await stageModelAsync({ storeId });
  const deliveryStages = model.stages.filter((s) => s.isDeliveryStage === true).map((s) => s.code);
  const orders = await orderRepo().getAllAsync((o) => deliveryStages.includes(o.stage)
    && Number(o.storeId ?? storeId) === Number(storeId));
  const accepted = [];
  const held = [];
  for (const order of orders) {
    // eslint-disable-next-line no-await-in-loop
    const existing = await acceptanceRepo().getOneAsync((a) => Number(a.orderId) === Number(order.id));
    if (existing) continue;
    const since = order.stageChangedOnUtc ?? order.createdOnUtc ?? null;
    if (!since) continue;
    const days = (when - new Date(since)) / (24 * 60 * 60 * 1000);
    if (days < Number(windowDays)) continue;
    // eslint-disable-next-line no-await-in-loop
    const recorded = await recordAcceptanceAsync({
      orderId: order.id, acceptedBy: 'system', deemed: true, storeId,
    });
    if (recorded.ok === true) accepted.push(order.orderNumber);
    else held.push({ orderNumber: order.orderNumber, reason: recorded.message });
  }
  return {
    ok: true,
    accepted: accepted.length,
    orders: accepted,
    held,
    windowDays: Number(windowDays),
    deemed: true,
  };
}

/* ======================================= confirmation =============================== */

/**
 * AC-ORD-002-05-01: when an order counts as confirmed. The rule is a client setting with the four
 * options the criterion names; the stage it moves to is the model's Confirmed stage where the pack
 * declares one.
 */
export const CONFIRMATION_RULES = ['at-placement', 'at-payment', 'at-seller-acceptance', 'at-staff-acceptance'];

export async function confirmIfRuleMetAsync({
  orderNumber, orderId = null, trigger, actor = 'the system', storeId = 1,
}) {
  const rule = await getSettingAsync('ord.confirmationrule', storeId);
  const stated = rule !== undefined && rule !== null;
  if (!stated) {
    return {
      ok: true,
      confirmed: false,
      setting: 'ord.confirmationrule',
      stated: false,
      options: CONFIRMATION_RULES,
      note: 'no confirmation rule is configured for this store',
    };
  }
  if (rule !== trigger) {
    return {
      ok: true, confirmed: false, rule, trigger,
    };
  }
  const order = orderId !== null
    ? await orderRepo().getByIdAsync(Number(orderId))
    : await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const model = await stageModelAsync({ storeId });
  const confirmed = model.stages.find((s) => s.code === 'Confirmed')
    ?? model.stages.find((s) => (s.autoEvent ?? '') === 'OrderPaidEvent')
    ?? null;
  if (!confirmed) {
    return {
      ok: true,
      confirmed: false,
      rule,
      note: 'this stage model declares no confirmation stage',
    };
  }
  const moved = await applyStageAsync({
    order,
    to: confirmed.code,
    actor,
    how: `the confirmation rule ${rule}`,
    storeId,
    nativeCall: trigger,
  });
  return {
    ok: moved.ok === true,
    confirmed: moved.ok === true,
    rule,
    stage: moved.stage ?? order.stage,
    notified: moved.notified ?? null,
  };
}

/* ======================================= the operational stage ====================== */

/**
 * BR-ORD-015: the operational stage of an order for PRD-ADM-007. The operational code of the
 * current stage comes first; where the stage has none, LOG's answer for the first open shipment;
 * where LOG is not installed, the native shipment dates.
 */
export async function operationalStageForOrderAsync({ order, storeId = 1 }) {
  const row = typeof order === 'object' ? order : await orderRepo().getByIdAsync(Number(order));
  if (!row) return { stage: null, reason: 'no such order' };
  const model = await stageModelAsync({ storeId });
  const stage = model.stageOf(row.stage);
  if (stage?.operationalStage) {
    return {
      stage: stage.operationalStage,
      from: 'the operational code of the order stage',
      rule: 'BR-ORD-015',
    };
  }
  // the fallbacks of the rule are for an order still being worked: a stage that marks the parcel
  // delivered, or one that only coexists with the native Complete or Cancelled status, is in none
  // of the operational stages, as BR-LOG-170 says of a delivered parcel
  const finished = stage?.isDeliveryStage === true
    || (stage !== null && (stage.nativeStatuses ?? []).every((v) => ['Complete', 'Cancelled'].includes(v)));
  if (finished) {
    return {
      stage: null,
      inNoStage: true,
      from: 'the order is finished, so it is in none of the operational stages',
      rule: 'BR-ORD-015',
    };
  }
  const shipments = await repository('Shipment').getAllAsync((s) => (Number(s.orderId) === Number(row.id)
    || s.orderNumber === row.orderNumber)
    && !(s.deliveryDateUtc ?? s.deliveredDateUtc ?? s.deliveredOnUtc));
  const open = shipments[0] ?? null;
  const [log] = providers('IC-LOG-07');
  if (log && open) {
    const answer = await log.fn({ operation: 'GetOperationalStage', shipment: open, storeId })
      .catch(() => null);
    if (answer?.stage) {
      return {
        stage: answer.stage,
        from: 'the shipment stage PRD-LOG-011 supplies',
        rule: 'BR-ORD-015',
        shipmentId: open.id,
      };
    }
  }
  if (!open) {
    return { stage: 'AwaitingPickup', from: 'no shipment exists', rule: 'BR-ORD-015' };
  }
  if (!(open.shippedDateUtc ?? open.shippedOnUtc)) {
    return {
      stage: 'AwaitingDispatch',
      from: 'a shipment exists and is not shipped',
      rule: 'BR-ORD-015',
      shipmentId: open.id,
    };
  }
  return {
    stage: 'OutForLastMile',
    from: 'the shipment is shipped and not delivered',
    rule: 'BR-ORD-015',
    shipmentId: open.id,
  };
}

/* ======================================= line stage sets =========================== */

/**
 * AC-ORD-002-01-05 and BR-ORD-014: ORD holds the line stage sets and answers transition checks;
 * the per-line state, its history and its event stay with the module of the line type.
 */
export async function validateLineTransitionAsync({
  productType, from = null, to, storeId = 1,
}) {
  const model = await stageModelAsync({ scope: 'line', productType, storeId });
  if (model.stages.length === 0) {
    return {
      ok: false,
      allowed: false,
      reason: `no line stage set is configured for ${productType}`,
      configured: false,
    };
  }
  if (from === null) {
    const first = model.stages[0];
    return {
      ok: true,
      allowed: to === first.code,
      firstStage: first.code,
      reason: to === first.code ? null : `a line starts at ${first.code}`,
      stateKeptBy: 'the module of the line type',
    };
  }
  const allowed = model.isDeclared(from, to);
  return {
    ok: true,
    allowed,
    reason: allowed ? null : `no move from ${from} to ${to} is declared for ${productType}`,
    contract: 'IC-ORD-10',
    stateKeptBy: 'the module of the line type',
    rule: 'BR-ORD-014',
  };
}

export function registerLineStageContract() {
  return registerProvider('IC-ORD-10', {
    area: 'ORD',
    feature: 'PRD-ORD-002',
    name: 'ValidateLineTransition',
    operations: ['ValidateLineTransition'],
    fn: async ({ operation, ...args }) => {
      if (operation && operation !== 'ValidateLineTransition') {
        return { ok: false, message: `IC-ORD-10 has no operation ${operation}` };
      }
      return validateLineTransitionAsync(args);
    },
  });
}

/**
 * AC-ORD-002-01-06: an order with nothing to ship moves only as far as the stage mapped to the
 * native Complete status allows; what happens to the native completion message is PRD-TRK-005's
 * per-client action for the order kind, so ORD sends, suppresses and rewords nothing.
 */
export async function completeWithoutShipmentAsync({
  orderNumber, orderId = null, actor = 'the system', storeId = 1,
}) {
  const order = orderId !== null
    ? await orderRepo().getByIdAsync(Number(orderId))
    : await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  if ((order.shippingStatus ?? null) !== 'ShippingNotRequired') {
    return {
      ok: false,
      message: 'this order has something to ship, so the shipping actions carry it',
      shippingStatus: order.shippingStatus ?? null,
    };
  }
  const model = await stageModelAsync({ storeId });
  const complete = model.stages.find((s) => (s.nativeStatuses ?? []).includes('Complete'));
  if (!complete) {
    return { ok: false, message: 'this stage model has no stage mapped to the native Complete status' };
  }
  const reachable = model.isDeclared(order.stage, complete.code);
  const lineStages = await repository('ServiceOrderStage')
    .getAllAsync((l) => Number(l.orderId) === Number(order.id))
    .catch(() => []);
  if (!reachable) {
    return {
      ok: true,
      advanced: false,
      stage: order.stage,
      furthestStage: complete.code,
      reason: `no move from ${order.stage} to ${complete.code} is declared, so the order stays where it is`,
      lineProgressCarriedBy: 'the line module',
      lineStages: lineStages.length,
      messageDecidedBy: 'PRD-TRK-005 for the order kind (BR-TRK-024)',
    };
  }
  const moved = await applyStageAsync({
    order,
    to: complete.code,
    actor,
    how: 'the native completion of an order with nothing to ship',
    storeId,
    nativeCall: 'CheckOrderStatusAsync',
  });
  return {
    ...moved,
    advanced: moved.ok === true,
    lineProgressCarriedBy: 'the line module',
    lineStages: lineStages.length,
    messageDecidedBy: 'PRD-TRK-005 for the order kind (BR-TRK-024)',
    ordSendsNothing: true,
  };
}

/**
 * AC-ORD-002-01-03 and BR-ORD-012: the auto-advance consumers of the native events. A consumer
 * only moves the stage the model links to its event and writes an exception row when it cannot;
 * nothing blocking is placed here and every error is swallowed by the publisher.
 */
export function registerStageConsumers() {
  const events = [
    'OrderPaidEvent', 'ShipmentSentEvent', 'ShipmentReadyForPickupEvent', 'ShipmentDeliveredEvent',
    'OrderRefundedEvent', 'OrderStatusChangedEvent', 'Return.Completed',
  ];
  const registered = [];
  for (const event of events) {
    subscribe(event, {
      area: 'ORD',
      feature: 'PRD-ORD-002',
      name: `stage auto-advance on ${event}`,
      fn: async (payload) => {
        const order = payload?.order ?? payload?.shipmentOrder ?? null;
        const orderId = order?.id ?? payload?.orderId ?? null;
        const orderNumber = order?.orderNumber ?? payload?.orderNumber ?? null;
        if (orderId === null && orderNumber === null) return;
        const name = event === 'OrderStatusChangedEvent' && payload?.orderStatus
          ? `OrderStatusChangedEvent:${payload.orderStatus}`
          : event;
        await autoAdvanceAsync({
          orderId, orderNumber, event: name, actor: `the ${event} consumer`, storeId: payload?.storeId ?? 1,
        });
      },
    });
    registered.push(event);
  }
  return { ok: true, consumers: registered, rule: 'BR-ORD-012' };
}

export async function stageExceptionForTestAsync(row) {
  return exceptionRepo().insertAsync(row);
}

export { runProviders };
