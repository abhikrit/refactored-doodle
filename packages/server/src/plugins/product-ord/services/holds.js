// PRD-ORD-010 order holds and PRD-ORD-028 recurring and subscription orders.
//
// BR-ORD-050: an active hold blocks shipment creation and the shipment status actions. The check
// is a guard provider of the ORD-010 shipment-guard host (IC-ORD-11, ORD side IC-ORD-02) and an
// order-action guard of the PRD-CHK-003 order-processing owner (IC-CHK-07). It never blocks
// cancellation or payment.
//
// BR-ORD-074: the recurring task processes each cycle at most once, under the lock key of that
// recurring payment, and only for the manual payment type.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { withLockAsync } from '../../../core/locker.js';
import { registerShipmentGuard } from './shipment-guard.js';

const now = () => new Date().toISOString();
const DAY = 24 * 60 * 60 * 1000;
const orderRepo = () => repository('Order');
const holdRepo = () => repository('OrderHold');
const recurringRepo = () => repository('RecurringPayment');
const historyRepo = () => repository('RecurringPaymentHistory');

const HOLD_PERMISSION = 'Orders.Core.Holds.CreateEditDelete';

/** SM-ORD-04 */
export const HOLD_STATE = { Active: 'Active', Released: 'Released', Closed: 'Closed' };

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ======================================= PRD-ORD-010 the holds ====================== */

/** AC-ORD-010-01-01: a hold with its reason, audited as AUD-ORD-005. */
export async function placeHoldAsync({
  orderId = null, orderNumber = null, reason = null, source = 'manual', customer = null,
  actor = null, storeId = 1,
}) {
  if (source === 'manual' && !await authorizeAsync(HOLD_PERMISSION, customer)) {
    return denied(HOLD_PERMISSION);
  }
  if (!reason) return { ok: false, message: 'a hold carries a reason', nothingChanged: true };
  const order = orderId !== null
    ? await orderRepo().getByIdAsync(Number(orderId))
    : await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order', nothingChanged: true };
  const existing = await holdRepo().getOneAsync((h) => Number(h.orderId) === Number(order.id)
    && h.status === HOLD_STATE.Active);
  if (existing) {
    return {
      ok: true, hold: existing, alreadyHeld: true, status: HOLD_STATE.Active,
    };
  }
  const who = actor ?? customer?.email ?? (source === 'manual' ? 'staff' : 'the risk rule');
  const hold = await holdRepo().insertAsync({
    orderId: Number(order.id),
    orderNumber: order.orderNumber,
    reason,
    source,
    status: HOLD_STATE.Active,
    placedBy: who,
    placedOnUtc: now(),
    storeId: Number(storeId),
  });
  await auditAsync({
    event: 'AUD-ORD-005',
    area: 'ORD',
    feature: 'PRD-ORD-010',
    entity: 'OrderHold',
    entityId: hold.id,
    actor: who,
    storeId,
    after: { status: HOLD_STATE.Active, reason, source, orderNumber: order.orderNumber },
  });
  return {
    ok: true,
    hold,
    status: HOLD_STATE.Active,
    shownOn: ['the order page', 'the seller dashboard'],
    stateMachine: 'SM-ORD-04',
    blocks: ['shipment creation', 'ship', 'ready for pickup', 'deliver', 'seller hand-over'],
    doesNotBlock: ['cancellation', 'payment'],
    rule: 'BR-ORD-050',
  };
}

/** AC-ORD-010-02-01: the release, with its reason, audited. */
export async function releaseHoldAsync({
  holdId, reason = null, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync(HOLD_PERMISSION, customer)) return denied(HOLD_PERMISSION);
  if (!reason) return { ok: false, message: 'a release carries a reason', nothingChanged: true };
  const hold = await holdRepo().getByIdAsync(Number(holdId));
  if (!hold) return { ok: false, message: 'no such hold', nothingChanged: true };
  if (hold.status !== HOLD_STATE.Active) {
    return { ok: false, message: `this hold is already ${hold.status}`, nothingChanged: true };
  }
  const who = actor ?? customer?.email ?? 'staff';
  const saved = await holdRepo().updateAsync({
    ...hold,
    status: HOLD_STATE.Released,
    releasedBy: who,
    releasedOnUtc: now(),
    releaseReason: reason,
  });
  await auditAsync({
    event: 'AUD-ORD-005',
    area: 'ORD',
    feature: 'PRD-ORD-010',
    entity: 'OrderHold',
    entityId: hold.id,
    actor: who,
    storeId,
    before: { status: HOLD_STATE.Active },
    after: { status: HOLD_STATE.Released, releaseReason: reason },
  });
  return {
    ok: true, hold: saved, status: HOLD_STATE.Released, fulfilmentAllowedAgain: true,
  };
}

/** AC-ORD-010-01-03: a cancelled order closes its hold; cancellation itself is never blocked. */
export async function closeHoldsForCancelledOrderAsync({ orderId, storeId = 1 }) {
  const active = await holdRepo().getAllAsync((h) => Number(h.orderId) === Number(orderId)
    && h.status === HOLD_STATE.Active);
  const closed = [];
  for (const hold of active) {
    // eslint-disable-next-line no-await-in-loop
    closed.push(await holdRepo().updateAsync({
      ...hold, status: HOLD_STATE.Closed, closedOnUtc: now(), closedBecause: 'the order was cancelled',
    }));
  }
  return {
    ok: true, closed: closed.length, holds: closed, cancellationAllowed: true, storeId,
  };
}

export const holdsAsync = ({ storeId = 1, orderId = null, status = null } = {}) => holdRepo()
  .getAllAsync((h) => Number(h.storeId ?? storeId) === Number(storeId)
    && (orderId === null || Number(h.orderId) === Number(orderId))
    && (status === null || h.status === status));

export async function activeHoldAsync({ orderId, storeId = 1 }) {
  const rows = await holdRepo().getAllAsync((h) => Number(h.orderId) === Number(orderId)
    && h.status === HOLD_STATE.Active
    && Number(h.storeId ?? storeId) === Number(storeId));
  return rows[0] ?? null;
}

/**
 * AC-ORD-010-01-02: the hold check, registered twice - with the shipment-guard host for the
 * insert (IC-ORD-11) and with the order-processing owner for the status actions (IC-CHK-07).
 */
export function registerHoldGuards() {
  const shipment = registerShipmentGuard({
    area: 'ORD',
    feature: 'PRD-ORD-010',
    name: 'the active-hold check',
    order: 10,
    fn: async ({ order }) => {
      const hold = order?.id ? await activeHoldAsync({ orderId: order.id }) : null;
      if (!hold) return { ok: true };
      return {
        ok: false,
        messageKey: 'Ord.OrderOnHold',
        message: resource('Ord.OrderOnHold'),
        holdId: hold.id,
        reason: hold.reason,
        contract: 'IC-ORD-02',
      };
    },
  });
  const action = registerProvider('IC-CHK-07', {
    area: 'ORD',
    feature: 'PRD-ORD-010',
    name: 'the active-hold check on the shipment status actions',
    fn: async ({ order, action: which = null }) => {
      // the hold blocks fulfilment, never cancellation or payment
      if (which !== null && !['ShipAsync', 'ReadyForPickupAsync', 'DeliverAsync', 'Ship', 'ReadyForPickup', 'Deliver'].includes(which)) {
        return { ok: true, notAFulfilmentAction: true };
      }
      const hold = order?.id ? await activeHoldAsync({ orderId: order.id }) : null;
      if (!hold) return { ok: true };
      return {
        ok: false,
        messageKey: 'Ord.OrderOnHold',
        message: resource('Ord.OrderOnHold'),
        holdId: hold.id,
        reason: hold.reason,
        contract: 'IC-CHK-07',
      };
    },
  });
  return { shipment, action, rule: 'BR-ORD-050' };
}

/**
 * AC-ORD-010-03-01: a risk rule of PRD-PAY-018 whose action carries "hold order" creates a hold
 * when it matches at placement. The rule itself is PAY's; this is the entry it calls.
 */
export async function holdFromRiskRuleAsync({
  orderId, ruleName, storeId = 1,
}) {
  return placeHoldAsync({
    orderId,
    reason: `risk rule ${ruleName}`,
    source: 'risk rule',
    actor: 'the risk rules of PRD-PAY-018',
    storeId,
  });
}

export function registerRiskHoldProvider() {
  return registerProvider('PRD-PAY-018 hold action', {
    area: 'ORD',
    feature: 'PRD-ORD-010',
    name: 'the hold a flag rule with the hold option creates',
    fn: async ({ orderId, ruleName, storeId = 1 }) => holdFromRiskRuleAsync({
      orderId, ruleName, storeId,
    }),
  });
}

/* ======================================= PRD-ORD-028 recurring orders =============== */

export const RECURRING_TYPE = { Manual: 'Manual', Automatic: 'Automatic' };
export const CYCLE_PERIOD = {
  Days: 'Days', Weeks: 'Weeks', Months: 'Months', Years: 'Years',
};

const periodMs = {
  Days: DAY, Weeks: 7 * DAY, Months: 30 * DAY, Years: 365 * DAY,
};

/**
 * AC-ORD-028-01-01 and 01-02: the native recurring payment is created with the first order, but
 * only where the payment method supports recurring payments.
 */
export async function createRecurringPaymentAsync({
  orderId, cycleLength = null, cyclePeriod = null, totalCycles = null, paymentType = null,
  storeId = 1,
}) {
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const items = await repository('OrderItem')
    .getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const products = [];
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(Number(item.productId));
    if (product) products.push(product);
  }
  const recurringProduct = products.find((p) => p.isRecurring === true) ?? null;
  if (!recurringProduct) {
    return { ok: false, message: 'no item of this order is a recurring product' };
  }
  const method = await repository('PaymentMethod')
    .getOneAsync((m) => m.systemName === order.paymentMethodSystemName);
  const supports = method?.supportsRecurring === true
    || method?.recurringPaymentType !== undefined;
  if (!supports) {
    return {
      ok: false,
      message: 'this payment method does not support recurring payments, so the order is not placed',
      nativeError: 'the native recurring validation refuses it',
      methodOfferedForRecurringCarts: false,
      paymentMethod: order.paymentMethodSystemName ?? null,
    };
  }
  const length = cycleLength ?? recurringProduct.recurringCycleLength ?? null;
  const period = cyclePeriod ?? recurringProduct.recurringCyclePeriod ?? null;
  const cycles = totalCycles ?? recurringProduct.recurringTotalCycles ?? null;
  if (length === null || period === null || cycles === null) {
    return {
      ok: false,
      message: 'a recurring product states its cycle length, its period and the number of cycles',
      stated: false,
    };
  }
  const type = paymentType ?? method?.recurringPaymentType ?? RECURRING_TYPE.Manual;
  const saved = await recurringRepo().insertAsync({
    initialOrderId: Number(order.id),
    customerId: order.customerId ?? null,
    cycleLength: Number(length),
    cyclePeriod: period,
    totalCycles: Number(cycles),
    cyclesProcessed: 1,
    paymentType: type,
    isActive: true,
    startDateUtc: now(),
    nextPaymentDateUtc: new Date(Date.now() + Number(length) * (periodMs[period] ?? DAY)).toISOString(),
    storeId: Number(storeId),
  });
  await historyRepo().insertAsync({
    recurringPaymentId: saved.id,
    orderId: Number(order.id),
    cycle: 1,
    createdOnUtc: now(),
  });
  const notice = await nextPaymentNoticeAsync({ recurringPaymentId: saved.id, storeId });
  return {
    ok: true,
    recurringPayment: saved,
    firstOrder: order.orderNumber,
    native: 'RecurringPayment with its first RecurringPaymentHistory row',
    notice,
  };
}

/**
 * AC-ORD-028-01-03: the native next-payment notice, queued the configured number of days before
 * the next payment date; the message itself goes through the one messaging override.
 */
export async function nextPaymentNoticeAsync({ recurringPaymentId, storeId = 1 }) {
  const row = await recurringRepo().getByIdAsync(Number(recurringPaymentId));
  if (!row) return { ok: false, message: 'no such recurring payment' };
  const days = await getSettingAsync('ordersettings.nextrecurringpaymentnotificationdays', storeId);
  const stated = days !== undefined && days !== null;
  if (!stated || Number(days) <= 0) {
    return {
      ok: true,
      queued: false,
      days: stated ? Number(days) : null,
      stated,
      setting: 'ordersettings.nextrecurringpaymentnotificationdays',
      note: Number(days) === 0 ? 'the client turned the notice off' : 'no value is configured',
    };
  }
  const sendOn = new Date(new Date(row.nextPaymentDateUtc).getTime() - Number(days) * DAY);
  const queued = await repository('QueuedEmail').insertAsync({
    template: 'NextRecurringPaymentNotification.CustomerNotification',
    customerId: row.customerId ?? null,
    sendOnUtc: sendOn.toISOString(),
    recurringPaymentId: row.id,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    queued: true,
    days: Number(days),
    sendOnUtc: queued.sendOnUtc,
    template: 'NextRecurringPaymentNotification.CustomerNotification',
    through: 'the one IWorkflowMessageService override, which is PRD-TRK-005',
  };
}

/**
 * AC-ORD-028-02-01 to 02-03: the task. Each cycle is processed at most once, under the lock key
 * of that recurring payment, and only for the manual payment type; the automatic type is charged
 * by the gateway, whose callback creates the order.
 */
export async function runRecurringTaskAsync({ storeId = 1, at = null } = {}) {
  const when = at ? new Date(at) : new Date();
  const rows = await recurringRepo().getAllAsync((r) => r.isActive === true
    && Number(r.storeId ?? storeId) === Number(storeId));
  const processed = [];
  const skipped = [];
  for (const row of rows) {
    if (row.paymentType === RECURRING_TYPE.Automatic) {
      skipped.push({
        recurringPaymentId: row.id,
        reason: 'the gateway charges an automatic recurring payment and its callback creates the order',
      });
      continue;
    }
    if (new Date(row.nextPaymentDateUtc) > when) continue;
    // eslint-disable-next-line no-await-in-loop
    const done = await withLockAsync(`ord-recurring-${row.id}`, async () => {
      const fresh = await recurringRepo().getByIdAsync(Number(row.id));
      const history = await historyRepo()
        .getAllAsync((h) => Number(h.recurringPaymentId) === Number(fresh.id));
      const cycle = Number(fresh.cyclesProcessed ?? history.length) + 1;
      if (history.some((h) => Number(h.cycle) === cycle)) {
        return { skipped: true, reason: `cycle ${cycle} is already in the history` };
      }
      if (cycle > Number(fresh.totalCycles)) {
        await recurringRepo().updateAsync({ ...fresh, isActive: false, endedOnUtc: now() });
        return { skipped: true, reason: 'every cycle has been processed' };
      }
      const initial = await orderRepo().getByIdAsync(Number(fresh.initialOrderId));
      const method = await repository('PaymentMethod')
        .getOneAsync((m) => m.systemName === initial?.paymentMethodSystemName);
      const failing = method?.health === 'failing';
      if (failing) {
        const cancelAfterFailure = await getSettingAsync('paymentsettings.cancelrecurringpaymentsafterfailedpayment', storeId);
        if (cancelAfterFailure === true) {
          await recurringRepo().updateAsync({
            ...fresh, isActive: false, cancelledOnUtc: now(), cancelledBecause: 'a payment failed',
          });
          return {
            failed: true,
            cancelled: true,
            native: 'the recurring payment is cancelled, as the setting asks',
          };
        }
        await repository('QueuedEmail').insertAsync({
          template: 'RecurringPaymentFailed.StoreOwnerNotification',
          recurringPaymentId: fresh.id,
          createdOnUtc: now(),
          storeId: Number(storeId),
        });
        return {
          failed: true,
          cancelled: false,
          native: 'the native RecurringPaymentFailed notification is sent',
        };
      }
      const { nextOrderNumberAsync } = await import('./orders.js');
      const number = await nextOrderNumberAsync(storeId, 'recurring');
      const items = await repository('OrderItem')
        .getAllAsync((i) => Number(i.orderId) === Number(initial.id));
      const nextOrder = await orderRepo().insertAsync({
        ...initial,
        id: undefined,
        orderNumber: number,
        stage: null,
        orderStatus: 'Pending',
        paymentStatus: 'Pending',
        paidOnUtc: null,
        createdOnUtc: now(),
        recurringPaymentId: fresh.id,
        recurringCycle: cycle,
      });
      for (const item of items) {
        // eslint-disable-next-line no-await-in-loop
        await repository('OrderItem').insertAsync({ ...item, id: undefined, orderId: nextOrder.id });
      }
      const { initialStageAsync, setStageAsync } = await import('./stages.js');
      const first = await initialStageAsync({ storeId });
      if (first.stage) {
        await setStageAsync({
          orderId: nextOrder.id,
          to: first.stage,
          actor: 'the recurring task',
          how: 'a recurring cycle',
          storeId,
        });
      }
      await historyRepo().insertAsync({
        recurringPaymentId: fresh.id,
        orderId: nextOrder.id,
        cycle,
        createdOnUtc: now(),
      });
      const period = fresh.cyclePeriod ?? CYCLE_PERIOD.Months;
      const updated = await recurringRepo().updateAsync({
        ...fresh,
        cyclesProcessed: cycle,
        nextPaymentDateUtc: new Date(when.getTime()
          + Number(fresh.cycleLength) * (periodMs[period] ?? DAY)).toISOString(),
        isActive: cycle < Number(fresh.totalCycles),
      });
      const notice = updated.isActive
        ? await nextPaymentNoticeAsync({ recurringPaymentId: updated.id, storeId })
        : null;
      return {
        orderNumber: nextOrder.orderNumber,
        orderId: nextOrder.id,
        cycle,
        paymentStatus: nextOrder.paymentStatus,
        completedBy: 'PRD-PAY for an asynchronous method',
        notice,
      };
    });
    if (done && done.skipped) skipped.push({ recurringPaymentId: row.id, reason: done.reason });
    else if (done) processed.push({ recurringPaymentId: row.id, ...done });
  }
  return {
    ok: true,
    processed: processed.filter((p) => p.orderNumber).length,
    orders: processed,
    skipped,
    lockKeyPattern: 'ord-recurring-{RecurringPaymentId}',
    manualTypeOnly: true,
    rule: 'BR-ORD-074',
  };
}

export const recurringPaymentsAsync = ({ storeId = 1 } = {}) => recurringRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));

export const recurringHistoryAsync = (recurringPaymentId) => historyRepo()
  .getAllAsync((h) => Number(h.recurringPaymentId) === Number(recurringPaymentId));

export { providers };
