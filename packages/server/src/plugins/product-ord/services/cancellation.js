// PRD-ORD-004 cancellation rules and PRD-ORD-007 order numbering.
//
// BR-ORD-030: the buyer cancels through an ORD endpoint, never the native one, because the native
// action takes no reason and applies no policy, and the native AllowCustomersCancelOrders stays
// off. Cancellation is allowed only before fulfilment starts and inside the policy window, and it
// goes through the native CancelOrderAsync. ORD raises no refund: PRD-RET-005 is the single owner
// of refund triggers and raises the Cancellation trigger from the native status change.
//
// BR-ORD-031: a seller rejection or a missed deadline carries a reason code, and a configured
// penalty is pushed to PRD-SEL through IC-SEL-05 AddSellerCharge when it is created.
//
// BR-ORD-040: the order number is the native mask with the padded token the override adds.

import { repository } from '../../../core/repository.js';
import { getSettingAsync, saveSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { withLockAsync } from '../../../core/locker.js';
import { payOrderLockKey } from '../../product-chk/services/order-processing.js';
import { cancelOrderAsync } from '../../product-chk/services/validation.js';
import { reasonForAsync } from './interventions.js';

const now = () => new Date().toISOString();
const HOUR = 60 * 60 * 1000;
const orderRepo = () => repository('Order');
const taskRepo = () => repository('SellerTask');
const penaltyRepo = () => repository('SellerPenalty');

const SELLER_PERMISSION = 'Orders.Core.SellerOrders.Process';
const CONFIGURATION_PERMISSION = 'Orders.Core.Configuration.CreateEditDelete';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/** SM-ORD-02: the states of a seller's task. */
export const TASK_STATE = {
  New: 'New', Accepted: 'Accepted', Packed: 'Packed', HandedOver: 'HandedOver', Rejected: 'Rejected',
};

/* ======================================= what may be cancelled ====================== */

/**
 * AC-ORD-004-01-01 and 01-02: whether this order may still be cancelled by the buyer. Fulfilment
 * has started once a shipment exists or the seller's task is Packed or handed over; the window is
 * a client setting with no value stated in source.
 */
export async function cancellationStateAsync({ orderNumber, orderId = null, storeId = 1 }) {
  const order = orderId !== null
    ? await orderRepo().getByIdAsync(Number(orderId))
    : await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const enabled = await getSettingAsync('ord.buyercancellationenabled', storeId);
  const windowHours = await getSettingAsync('ord.cancellationwindowhours', storeId);
  const nativeSelfCancel = await getSettingAsync('ordersettings.allowcustomerscancelorders', storeId);
  const shipments = await repository('Shipment')
    .getAllAsync((s) => Number(s.orderId) === Number(order.id) || s.orderNumber === order.orderNumber);
  const task = await taskRepo().getOneAsync((t) => Number(t.orderId) === Number(order.id));
  const fulfilmentStarted = shipments.length > 0
    || [TASK_STATE.Packed, TASK_STATE.HandedOver].includes(task?.state ?? task?.status ?? '');
  const placedAt = order.createdOnUtc ? new Date(order.createdOnUtc) : new Date();
  const windowStated = windowHours !== undefined && windowHours !== null;
  const windowOpen = windowStated
    ? (Date.now() - placedAt.getTime()) / HOUR <= Number(windowHours)
    : true;
  const alreadyCancelled = order.orderStatus === 'Cancelled';
  const allowed = enabled === true && !fulfilmentStarted && windowOpen && !alreadyCancelled;
  return {
    ok: true,
    allowed,
    offered: allowed,
    enabled: enabled === true,
    enabledStated: enabled !== undefined && enabled !== null,
    setting: 'ord.buyercancellationenabled',
    windowStated,
    windowSetting: 'ord.cancellationwindowhours',
    windowOpen,
    fulfilmentStarted,
    nativeSelfCancelOff: nativeSelfCancel !== true,
    nativeSetting: 'ordersettings.allowcustomerscancelorders',
    messageKey: allowed ? null : 'Ord.CancelNotAllowed',
    message: allowed ? null : resource('Ord.CancelNotAllowed'),
    rule: 'BR-ORD-030',
  };
}

/** AC-ORD-004-01-01: the buyer's own cancellation, with its reason, under the order lock. */
export async function cancelByBuyerAsync({
  orderNumber, orderId = null, reasonCode = null, comment = null, customer = null, storeId = 1,
}) {
  const order = orderId !== null
    ? await orderRepo().getByIdAsync(Number(orderId))
    : await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order', nothingChanged: true };
  if (customer?.id && Number(order.customerId) !== Number(customer.id)) {
    return { ok: false, message: 'that order belongs to another customer', nothingChanged: true };
  }
  const reason = await reasonForAsync({ code: reasonCode, comment, storeId });
  if (reason.ok !== true) return reason;

  const result = await withLockAsync(payOrderLockKey(order.id), async () => {
    const state = await cancellationStateAsync({ orderId: order.id, storeId });
    if (state.allowed !== true) {
      return {
        ok: false,
        messageKey: 'Ord.CancelNotAllowed',
        message: resource('Ord.CancelNotAllowed'),
        reason: state.fulfilmentStarted
          ? 'fulfilment has started'
          : (state.windowOpen ? 'buyer cancellation is not offered for this store' : 'the cancellation window has passed'),
        nothingChanged: true,
        rule: 'BR-ORD-030',
      };
    }
    const cancelled = await cancelOrderAsync({
      orderNumber: order.orderNumber,
      reason: reason.reasonCode.code,
      actor: customer?.email ?? 'the buyer',
      storeId,
    });
    if (cancelled?.ok !== true) return { ...cancelled, nothingChanged: true };
    await auditAsync({
      event: 'AUD-ORD-001',
      area: 'ORD',
      feature: 'PRD-ORD-004',
      entity: 'Order',
      entityId: order.id,
      actor: customer?.email ?? 'the buyer',
      storeId,
      before: { orderStatus: order.orderStatus ?? null, stage: order.stage ?? null },
      after: {
        orderStatus: 'Cancelled',
        reasonCode: reason.reasonCode.code,
        comment: comment ?? null,
        cancelledBy: 'the buyer',
      },
    });
    return {
      ok: true,
      order: cancelled.order,
      reasonCode: reason.reasonCode.code,
      through: 'CancelOrderAsync(order, notifyCustomer: true)',
      customerNotified: true,
      refundRaisedBy: 'PRD-RET-005 from the native order-status change (ORD raises none)',
      rule: 'BR-ORD-030',
    };
  });
  if (result === false || result === null) {
    return {
      ok: false, messageKey: 'Ord.OrderBusy', message: resource('Ord.OrderBusy'), nothingChanged: true,
    };
  }
  return result;
}

/* ======================================= the seller's side =========================== */

/** BR-ORD-031: the penalty record, pushed to PRD-SEL when it is created. */
async function applyPenaltyAsync({
  order, vendorId, reason, storeId,
}) {
  const type = await getSettingAsync('ord.penaltytype', storeId);
  const amountSetting = await getSettingAsync('ord.penaltyamount', storeId);
  const stated = type !== undefined && type !== null
    && amountSetting !== undefined && amountSetting !== null;
  if (!stated) {
    return {
      applied: false,
      stated: false,
      settings: ['ord.penaltytype', 'ord.penaltyamount'],
      note: 'no penalty rule is configured, so none is created',
    };
  }
  const amount = type === 'percent'
    ? Number(((Number(order.total ?? 0) * Number(amountSetting)) / 100).toFixed(2))
    : Number(amountSetting);
  const penalty = await penaltyRepo().insertAsync({
    vendorId: Number(vendorId),
    orderId: Number(order.id),
    orderNumber: order.orderNumber,
    ruleId: `${type}:${amountSetting}`,
    amount,
    reason,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  const { addSellerChargeAsync, CHARGE_SOURCE } = await import('../../product-sel/services/settlements.js');
  const charge = await addSellerChargeAsync({
    vendorId: Number(vendorId),
    sourceModule: 'ORD',
    sourceType: CHARGE_SOURCE.Penalty,
    sourceReference: String(penalty.id),
    amount,
    orderReference: order.orderNumber,
    ruleReference: penalty.ruleId,
    storeId,
  }).catch((err) => ({ ok: false, message: err.message }));
  const saved = await penaltyRepo().updateAsync({
    ...penalty, selChargeId: charge?.charge?.id ?? null, pushedToSel: charge?.ok === true,
  });
  return {
    applied: true,
    stated: true,
    penalty: saved,
    pushedThrough: 'IC-SEL-05 AddSellerCharge',
    deductedBy: 'PRD-SEL-017 in the next settlement',
    charge: charge?.ok === true ? charge.charge : null,
    chargeRefused: charge?.ok === true ? null : charge?.message ?? null,
  };
}

/**
 * AC-ORD-004-02-01 and 02-02: the seller rejects its own sub-order with a reason code. The
 * cancellation goes through the native service, the buyer is told, a penalty is applied where one
 * is configured, and the refund of a paid sub-order follows from PRD-RET-005.
 */
export async function rejectBySellerAsync({
  orderNumber, orderId = null, reasonCode = null, comment = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(SELLER_PERMISSION, customer)) return denied(SELLER_PERMISSION);
  const order = orderId !== null
    ? await orderRepo().getByIdAsync(Number(orderId))
    : await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order', nothingChanged: true };
  if (customer?.vendorId && Number(order.vendorId) !== Number(customer.vendorId)) {
    return { ok: false, message: 'that sub-order belongs to another seller', nothingChanged: true };
  }
  const reason = await reasonForAsync({ code: reasonCode, comment, storeId });
  if (reason.ok !== true) return reason;

  const result = await withLockAsync(payOrderLockKey(order.id), async () => {
    const fresh = await orderRepo().getByIdAsync(Number(order.id));
    if (fresh.orderStatus === 'Cancelled') {
      return { ok: false, message: 'this sub-order is already cancelled', nothingChanged: true };
    }
    const task = await taskRepo().getOneAsync((t) => Number(t.orderId) === Number(fresh.id));
    if (task && [TASK_STATE.Packed, TASK_STATE.HandedOver].includes(task.state ?? task.status)) {
      return {
        ok: false,
        message: 'this sub-order is already packed or handed over, so the partial-supply or returns path applies',
        nothingChanged: true,
      };
    }
    const cancelled = await cancelOrderAsync({
      orderNumber: fresh.orderNumber,
      reason: reason.reasonCode.code,
      actor: customer?.email ?? 'the seller',
      storeId,
    });
    if (cancelled?.ok !== true) return { ...cancelled, nothingChanged: true };
    if (task) {
      await taskRepo().updateAsync({
        ...task,
        state: TASK_STATE.Rejected,
        status: TASK_STATE.Rejected,
        rejectedOnUtc: now(),
        reasonCode: reason.reasonCode.code,
      });
    }
    const penalty = await applyPenaltyAsync({
      order: fresh,
      vendorId: fresh.vendorId ?? customer?.vendorId,
      reason: `the seller rejected the order: ${reason.reasonCode.code}`,
      storeId,
    });
    await auditAsync({
      event: 'AUD-ORD-004',
      area: 'ORD',
      feature: 'PRD-ORD-004',
      entity: 'SellerTask',
      entityId: task?.id ?? fresh.id,
      actor: customer?.email ?? 'the seller',
      storeId,
      before: { state: task?.state ?? task?.status ?? null },
      after: {
        state: TASK_STATE.Rejected, reasonCode: reason.reasonCode.code, penalty: penalty.applied,
      },
    });
    return {
      ok: true,
      order: cancelled.order,
      task: TASK_STATE.Rejected,
      reasonCode: reason.reasonCode.code,
      customerNotified: true,
      penalty,
      refundRaisedBy: 'PRD-RET-005 from the native order-status change',
      rule: 'BR-ORD-031',
    };
  });
  if (result === false || result === null) {
    return {
      ok: false, messageKey: 'Ord.OrderBusy', message: resource('Ord.OrderBusy'), nothingChanged: true,
    };
  }
  return result;
}

/**
 * AC-ORD-004-03-01: the deadline task. It re-checks the state under the order lock and cancels a
 * sub-order whose task is still New when the configured deadline has passed.
 */
export async function runSellerDeadlineTaskAsync({ storeId = 1, at = null } = {}) {
  const hours = await getSettingAsync('ord.selleracceptancedeadlinehours', storeId);
  const stated = hours !== undefined && hours !== null;
  if (!stated) {
    return {
      ok: true,
      cancelled: 0,
      noDeadlineConfigured: true,
      setting: 'ord.selleracceptancedeadlinehours',
      note: 'with no deadline configured nothing is cancelled',
    };
  }
  const from = await getSettingAsync('ord.selleracceptancedeadlinefrom', storeId);
  const when = at ? new Date(at) : new Date();
  const tasks = await taskRepo().getAllAsync((t) => (t.state ?? t.status) === TASK_STATE.New
    && Number(t.storeId ?? storeId) === Number(storeId));
  const cancelled = [];
  const kept = [];
  for (const task of tasks) {
    // eslint-disable-next-line no-await-in-loop
    const order = await orderRepo().getByIdAsync(Number(task.orderId));
    if (!order) continue;
    const since = from === 'payment'
      ? order.paidOnUtc ?? order.createdOnUtc
      : order.createdOnUtc ?? task.createdOnUtc;
    if (!since) continue;
    if ((when - new Date(since)) / HOUR < Number(hours)) continue;
    // eslint-disable-next-line no-await-in-loop
    const done = await withLockAsync(payOrderLockKey(order.id), async () => {
      const fresh = await orderRepo().getByIdAsync(Number(order.id));
      const freshTask = await taskRepo().getByIdAsync(Number(task.id));
      if ((freshTask?.state ?? freshTask?.status) !== TASK_STATE.New) {
        return { skipped: true, reason: 'the seller acted before the task ran' };
      }
      if (fresh.orderStatus === 'Cancelled') return { skipped: true, reason: 'already cancelled' };
      const result = await cancelOrderAsync({
        orderNumber: fresh.orderNumber,
        reason: 'Seller deadline missed',
        actor: 'the seller-deadline task',
        storeId,
      });
      if (result?.ok !== true) return { skipped: true, reason: result?.message };
      await taskRepo().updateAsync({
        ...freshTask,
        state: TASK_STATE.Rejected,
        status: TASK_STATE.Rejected,
        rejectedOnUtc: now(),
        reasonCode: 'Seller deadline missed',
      });
      const penalty = await applyPenaltyAsync({
        order: fresh,
        vendorId: fresh.vendorId ?? freshTask.vendorId,
        reason: 'Seller deadline missed',
        storeId,
      });
      await auditAsync({
        event: 'AUD-ORD-004',
        area: 'ORD',
        feature: 'PRD-ORD-004',
        entity: 'SellerTask',
        entityId: freshTask.id,
        actor: 'the seller-deadline task',
        storeId,
        before: { state: TASK_STATE.New },
        after: { state: TASK_STATE.Rejected, reasonCode: 'Seller deadline missed', penalty: penalty.applied },
      });
      return {
        orderNumber: fresh.orderNumber, penalty, customerNotified: true,
      };
    });
    if (done && !done.skipped) cancelled.push(done);
    else kept.push({ orderId: order.id, reason: done?.reason ?? 'the lock was held' });
  }
  return {
    ok: true,
    cancelled: cancelled.length,
    orders: cancelled,
    kept,
    deadlineHours: Number(hours),
    countedFrom: from ?? 'placement',
    fromStated: from !== undefined && from !== null,
    reason: 'Seller deadline missed',
    refundRaisedBy: 'PRD-RET-005 (Cancellation trigger)',
    rule: 'BR-ORD-031',
  };
}

/**
 * AC-ORD-004-02-03: a seller that cannot supply only some lines uses the partial-supply flow of
 * PRD-ORD-006 instead of rejecting the whole sub-order.
 */
export async function rejectionRouteAsync({
  orderNumber, orderId = null, unavailableLines = [], storeId = 1,
}) {
  const order = orderId !== null
    ? await orderRepo().getByIdAsync(Number(orderId))
    : await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const everyLine = unavailableLines.length > 0
    && unavailableLines.length >= items.length
    && items.every((i) => {
      const line = unavailableLines.find((l) => Number(l.orderItemId) === Number(i.id));
      return line && Number(line.unavailableQuantity ?? line.quantity ?? 0) >= Number(i.quantity);
    });
  if (unavailableLines.length === 0 || everyLine) {
    return {
      ok: true,
      route: 'rejection',
      feature: 'PRD-ORD-004',
      reason: 'nothing of this sub-order can be supplied',
    };
  }
  return {
    ok: true,
    route: 'partial supply',
    feature: 'PRD-ORD-006',
    reason: 'some lines can be supplied, so the buyer decides on the rest',
    lines: unavailableLines.length,
    of: items.length,
  };
}

/**
 * AC-ORD-004-03-03: the native automatic cancellation of unpaid orders is used for no rule of
 * this feature, and the setting stays off.
 */
export async function nativeAutoCancelPositionAsync({ storeId = 1 } = {}) {
  const enabled = await getSettingAsync('ordersettings.autocancelenabled', storeId);
  return {
    ok: true,
    nativeSetting: 'ordersettings.autocancelenabled',
    enabled: enabled === true,
    usedForAnyRule: false,
    staysOff: enabled !== true,
    whatItWouldDo: 'it cancels only orders whose payment status is Pending, after one delay, through CancelOrderAsync',
    whyNot: 'the seller-deadline cancellation, the reasons, the windows and the penalties are PRD-ORD-004 builds',
    unpaidTimeoutOwnedBy: 'PRD-INV-004 (BR-PAY-170)',
  };
}

/* ======================================= PRD-ORD-007 the numbering =================== */

/** BR-ORD-040: the native tokens plus the padded token the override adds. */
export const MASK_TOKENS = ['{ID}', '{YYYY}', '{YY}', '{MM}', '{DD}'];
const PADDED = /\{ID:(\d+|0+)\}/g;

/** AC-ORD-007-01-05: a mask with an unknown token is refused. */
export function validateMask(mask) {
  if (!mask) return { ok: false, messageKey: 'Ord.MaskInvalid', message: resource('Ord.MaskInvalid') };
  const tokens = String(mask).match(/\{[^}]*\}/g) ?? [];
  const unknown = tokens.filter((t) => !MASK_TOKENS.includes(t) && !/^\{ID:(\d+|0+)\}$/.test(t));
  if (unknown.length > 0) {
    return {
      ok: false,
      messageKey: 'Ord.MaskInvalid',
      message: resource('Ord.MaskInvalid'),
      unknown,
      tokens: [...MASK_TOKENS, '{ID:n}'],
    };
  }
  return { ok: true, tokens };
}

export async function saveMaskAsync({
  mask, orderType = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CONFIGURATION_PERMISSION, customer)) return denied(CONFIGURATION_PERMISSION);
  const checked = validateMask(mask);
  if (checked.ok !== true) return { ...checked, nothingChanged: true };
  const key = orderType === null
    ? 'ordersettings.customordernumbermask'
    : `ord.ordernumbermask.${String(orderType).toLowerCase()}`;
  await saveSettingAsync(key, mask, storeId);
  return {
    ok: true, key, mask, storeId, orderType, rule: 'BR-ORD-040',
  };
}

/**
 * AC-ORD-007-01-01 to 01-04: the number of one order. The mask of the order type comes first,
 * then the mask of the store; the padded token is applied here because the native padding is not
 * in the product.
 */
export async function orderNumberForAsync({
  sequence, orderType = null, placedAt = null, storeId = 1,
}) {
  const typeMask = orderType === null
    ? null
    : await getSettingAsync(`ord.ordernumbermask.${String(orderType).toLowerCase()}`, storeId);
  const storeMask = await getSettingAsync('ordersettings.customordernumbermask', storeId);
  const mask = typeMask ?? storeMask ?? null;
  if (!mask) {
    return {
      ok: true,
      number: String(sequence),
      mask: null,
      stated: false,
      setting: 'ordersettings.customordernumbermask',
      note: 'no mask is configured, so the order keeps its own identifier',
    };
  }
  const when = placedAt ? new Date(placedAt) : new Date();
  const number = String(mask)
    .replace(/\{YYYY\}/g, String(when.getUTCFullYear()))
    .replace(/\{YY\}/g, String(when.getUTCFullYear()).slice(-2))
    .replace(/\{MM\}/g, String(when.getUTCMonth() + 1).padStart(2, '0'))
    .replace(/\{DD\}/g, String(when.getUTCDate()).padStart(2, '0'))
    .replace(PADDED, (_, width) => {
      const size = /^0+$/.test(width) ? width.length : Number(width);
      return String(sequence).padStart(size, '0');
    })
    .replace(/\{ID\}/g, String(sequence));
  return {
    ok: true,
    number,
    mask,
    maskFrom: typeMask ? `the mask of the ${orderType} order type` : 'the mask of the store',
    paddedBy: PADDED.test(String(mask)) ? 'the ORD custom-number formatter' : null,
    storeId,
    rule: 'BR-ORD-040',
  };
}
