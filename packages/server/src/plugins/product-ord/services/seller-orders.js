// PRD-ORD-005 seller order processing, PRD-ORD-006 partial fulfilment approval,
// PRD-ORD-008 reorder and PRD-ORD-027 sample orders.
//
// BR-ORD-032: the seller's task goes New -> Accepted -> Packed -> HandedOver and the seller acts
// only on its own sub-orders. The task row itself is created by the ORD participant of the
// PRD-CHK-004 placement.
//
// BR-ORD-033: partial supply never edits a paid order without the buyer's acceptance, the
// quantities are reduced by this service and never through the native admin item edit (which
// would return stock), and money comes back only through a PRD-RET-005 refund trigger.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { providers, runProviders } from '../../../core/providers.js';
import { withLockAsync } from '../../../core/locker.js';
import { payOrderLockKey } from '../../product-chk/services/order-processing.js';
import { registerCartCheckProvider, cancelOrderAsync } from '../../product-chk/services/validation.js';
import { TASK_STATE } from './cancellation.js';

const now = () => new Date().toISOString();
const HOUR = 60 * 60 * 1000;
const orderRepo = () => repository('Order');
const taskRepo = () => repository('SellerTask');
const proposalRepo = () => repository('PartialSupplyProposal');
const lineRepo = () => repository('PartialSupplyLine');

const SELLER_PERMISSION = 'Orders.Core.SellerOrders.Process';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

export { TASK_STATE };

/** SM-ORD-03 */
export const PROPOSAL_STATE = { Open: 'Open', Accepted: 'Accepted', Rejected: 'Rejected' };

const stateOf = (task) => task?.state ?? task?.status ?? null;

/* ======================================= PRD-ORD-005 the dashboard ================== */

/**
 * AC-ORD-005-01-01: the seller's own sub-orders with the task status, the stage, the due time and
 * the holds. A vendor user sees only its own.
 */
export async function sellerDashboardAsync({ customer = null, vendorId = null, storeId = 1 }) {
  if (!await authorizeAsync(SELLER_PERMISSION, customer)) return denied(SELLER_PERMISSION);
  const mine = customer?.vendorId ?? vendorId ?? null;
  if (mine === null) return { ok: false, message: 'this user is not a seller' };
  const tasks = await taskRepo().getAllAsync((t) => Number(t.vendorId) === Number(mine)
    && Number(t.storeId ?? storeId) === Number(storeId));
  const { stageModelAsync } = await import('./stages.js');
  const { dueTimeForOrderAsync } = await import('./service-levels.js');
  const model = await stageModelAsync({ storeId });
  const rows = [];
  for (const task of tasks) {
    // eslint-disable-next-line no-await-in-loop
    const order = await orderRepo().getByIdAsync(Number(task.orderId));
    if (!order) continue;
    // eslint-disable-next-line no-await-in-loop
    const [due, holds, items, proposal] = await Promise.all([
      dueTimeForOrderAsync({ order, storeId }).catch(() => null),
      repository('OrderHold').getAllAsync((h) => Number(h.orderId) === Number(order.id)
        && h.status === 'Active'),
      repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id)),
      proposalRepo().getOneAsync((pr) => Number(pr.orderId) === Number(order.id)
        && pr.status === PROPOSAL_STATE.Open),
    ]);
    rows.push({
      taskId: task.id,
      orderId: order.id,
      orderNumber: order.orderNumber,
      taskStatus: stateOf(task),
      stage: order.stage ?? null,
      stageName: model.stageOf(order.stage)?.name ?? order.stage ?? null,
      dueOnUtc: due?.dueOnUtc ?? null,
      overdue: due?.overdue === true,
      holds: holds.map((h) => ({ id: h.id, reason: h.reason })),
      onHold: holds.length > 0,
      items: items.map((i) => ({
        orderItemId: i.id, productName: i.productName, quantity: i.quantity, unitPrice: i.unitPrice,
      })),
      paymentStatus: order.paymentStatus ?? null,
      openProposal: proposal ? proposal.id : null,
    });
  }
  rows.sort((a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    return Number(b.orderId) - Number(a.orderId);
  });
  return {
    ok: true,
    vendorId: Number(mine),
    tasks: rows,
    states: Object.values(TASK_STATE),
    stateMachine: 'SM-ORD-02',
  };
}

async function taskForSellerAsync({ taskId, customer, storeId }) {
  const task = await taskRepo().getByIdAsync(Number(taskId));
  if (!task) return { ok: false, message: 'no such task' };
  if (customer?.vendorId && Number(task.vendorId) !== Number(customer.vendorId)) {
    return { ok: false, message: 'that task belongs to another seller' };
  }
  const order = await orderRepo().getByIdAsync(Number(task.orderId));
  if (!order) return { ok: false, message: 'no such order' };
  return { ok: true, task, order, storeId };
}

async function moveTaskAsync({
  task, order, to, actor, storeId, extra = {},
}) {
  const saved = await taskRepo().updateAsync({
    ...task, state: to, status: to, ...extra,
  });
  await auditAsync({
    event: 'AUD-ORD-004',
    area: 'ORD',
    feature: 'PRD-ORD-005',
    entity: 'SellerTask',
    entityId: task.id,
    actor,
    storeId,
    before: { state: stateOf(task) },
    after: { state: to, orderNumber: order.orderNumber },
  });
  return saved;
}

/**
 * AC-ORD-005-01-02: the seller accepts. The guard is the payment: the order is paid or authorised,
 * or its payment method is one of the client's "fulfil before payment" list.
 */
export async function acceptTaskAsync({
  taskId, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync(SELLER_PERMISSION, customer)) return denied(SELLER_PERMISSION);
  const found = await taskForSellerAsync({ taskId, customer, storeId });
  if (found.ok !== true) return { ...found, nothingChanged: true };
  const { task, order } = found;
  if (stateOf(task) !== TASK_STATE.New) {
    return { ok: false, message: `a ${stateOf(task)} task cannot be accepted`, nothingChanged: true };
  }
  const beforePayment = await getSettingAsync('ord.fulfilbeforepaymentmethods', storeId);
  const list = Array.isArray(beforePayment) ? beforePayment : [];
  const paid = ['Paid', 'Authorized'].includes(order.paymentStatus ?? '');
  const allowedBeforePayment = list.includes(order.paymentMethodSystemName ?? '');
  if (!paid && !allowedBeforePayment) {
    return {
      ok: false,
      message: 'this order is not paid or authorised, and its payment method is not one the client fulfils before payment',
      paymentStatus: order.paymentStatus ?? null,
      setting: 'ord.fulfilbeforepaymentmethods',
      stated: beforePayment !== undefined && beforePayment !== null,
      nothingChanged: true,
    };
  }
  const saved = await moveTaskAsync({
    task,
    order,
    to: TASK_STATE.Accepted,
    actor: actor ?? customer?.email ?? 'the seller',
    storeId,
    extra: { acceptedOnUtc: now() },
  });
  return {
    ok: true,
    task: saved,
    state: TASK_STATE.Accepted,
    guard: paid ? 'the order is paid or authorised' : 'the payment method is fulfilled before payment',
    stateMachine: 'SM-ORD-02',
  };
}

/** AC-ORD-005-01-03: the seller marks the parcel packed. */
export async function packTaskAsync({
  taskId, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync(SELLER_PERMISSION, customer)) return denied(SELLER_PERMISSION);
  const found = await taskForSellerAsync({ taskId, customer, storeId });
  if (found.ok !== true) return { ...found, nothingChanged: true };
  const { task, order } = found;
  if (stateOf(task) !== TASK_STATE.Accepted) {
    return { ok: false, message: `a ${stateOf(task)} task cannot be packed`, nothingChanged: true };
  }
  const saved = await moveTaskAsync({
    task,
    order,
    to: TASK_STATE.Packed,
    actor: actor ?? customer?.email ?? 'the seller',
    storeId,
    extra: { packedOnUtc: now() },
  });
  return {
    ok: true, task: saved, state: TASK_STATE.Packed, stateMachine: 'SM-ORD-02',
  };
}

/**
 * AC-ORD-005-01-04 and 01-05: hand over. A hold refuses it with Ord.OrderOnHold through the
 * guards; a seller with its own carrier has the native ship action called for the shipment, and a
 * seller fulfilled through the postal network starts a PRD-LOG-011 pickup or a PRD-LOG-022
 * drop-off, after which only tracking events change the shipment.
 */
export async function handOverTaskAsync({
  taskId, shipmentId = null, customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync(SELLER_PERMISSION, customer)) return denied(SELLER_PERMISSION);
  const found = await taskForSellerAsync({ taskId, customer, storeId });
  if (found.ok !== true) return { ...found, nothingChanged: true };
  const { task, order } = found;
  if (stateOf(task) !== TASK_STATE.Packed) {
    return { ok: false, message: `a ${stateOf(task)} task cannot be handed over`, nothingChanged: true };
  }
  const who = actor ?? customer?.email ?? 'the seller';

  const result = await withLockAsync(payOrderLockKey(order.id), async () => {
    // AC-ORD-005-01-05: the hold guard of PRD-ORD-010, through the order-action contract
    const guards = await runProviders('IC-CHK-07', 'firstFail', {
      order, action: 'ShipAsync', actingUser: who, storeId,
    });
    const refused = guards.find((g) => g.result && g.result.ok === false);
    if (refused) {
      return {
        ok: false,
        messageKey: refused.result.messageKey ?? 'Ord.OrderOnHold',
        message: refused.result.message ?? resource('Ord.OrderOnHold'),
        refusedBy: refused.feature,
        nothingChanged: true,
      };
    }
    const shipments = await repository('Shipment').getAllAsync((s) => Number(s.orderId) === Number(order.id)
      || s.orderNumber === order.orderNumber);
    const shipment = shipmentId === null
      ? shipments[0] ?? null
      : shipments.find((s) => Number(s.id) === Number(shipmentId)) ?? null;
    if (!shipment) {
      return {
        ok: false,
        message: 'hand over needs a shipment for the seller’s own items',
        nothingChanged: true,
      };
    }
    // which route this seller is on is PRD-SEL-018's preference and PRD-LOG-008's allocation
    const locations = await repository('SellerLocation')
      .getAllAsync((l) => Number(l.vendorId) === Number(task.vendorId) && l.isActive !== false);
    const preference = locations.find((l) => ['pickup', 'drop-off'].includes(l.preference))?.preference ?? null;
    const optIn = await repository('FulfilmentOptIn')
      .getOneAsync((o) => Number(o.vendorId) === Number(task.vendorId) && o.optedIn === true);
    const throughNetwork = Boolean(optIn) || preference !== null;

    let shipped = null;
    let logistics = null;
    if (!throughNetwork) {
      const { processShipmentActionAsync } = await import('../../product-chk/services/validation.js');
      shipped = await processShipmentActionAsync({
        action: 'Ship', shipmentId: shipment.id, actor: who, storeId,
      });
      if (shipped.ok !== true) {
        return {
          ok: false,
          messageKey: shipped.messageKey ?? null,
          message: shipped.message,
          nothingChanged: true,
        };
      }
    } else if (preference === 'drop-off') {
      const { dropOffListAsync } = await import('../../product-log/services/tasks.js');
      logistics = {
        route: 'drop-off',
        feature: 'PRD-LOG-022',
        list: await dropOffListAsync({ vendorId: task.vendorId, storeId }).catch(() => null),
      };
    } else {
      const { createLegTasksAsync } = await import('../../product-log/services/tasks.js');
      logistics = {
        route: 'seller pickup',
        feature: 'PRD-LOG-011',
        legs: await createLegTasksAsync({
          shipmentId: shipment.id, atSeller: true, storeId,
        }).catch(() => null),
      };
    }
    const saved = await moveTaskAsync({
      task,
      order,
      to: TASK_STATE.HandedOver,
      actor: who,
      storeId,
      extra: { handedOverOnUtc: now(), shipmentId: shipment.id },
    });
    return {
      ok: true,
      task: saved,
      state: TASK_STATE.HandedOver,
      shipment: shipment.id,
      route: throughNetwork ? (logistics?.route ?? 'the postal network') : 'the seller’s own carrier',
      shippedThrough: throughNetwork ? null : 'IOrderProcessingService.ShipAsync',
      logistics,
      shipmentStatusChangedBy: throughNetwork
        ? 'the PRD-TRK-002 tracking events, not ORD'
        : 'the native ship action',
      rule: 'BR-ORD-032',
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
 * AC-ORD-005-02-01: the seller's own notices. The native vendor notifications are the messaging
 * module's; ORD only asks for the deadline reminder when the due time is inside the lead time.
 */
export async function sellerNoticesAsync({
  orderId, event = 'OrderPlaced', storeId = 1,
}) {
  const order = await orderRepo().getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const native = {
    OrderPlaced: 'OrderPlaced.VendorNotification',
    OrderPaid: 'OrderPaid.VendorNotification',
  }[event] ?? null;
  const leadHours = await getSettingAsync('ord.deadlinereminderleadhours', storeId);
  const stated = leadHours !== undefined && leadHours !== null;
  const { dueTimeForOrderAsync } = await import('./service-levels.js');
  const due = await dueTimeForOrderAsync({ order, storeId }).catch(() => null);
  const task = await taskRepo().getOneAsync((t) => Number(t.orderId) === Number(order.id));
  let reminder = null;
  if (stated && due?.dueOnUtc && task && stateOf(task) === TASK_STATE.New) {
    const hoursLeft = (new Date(due.dueOnUtc) - Date.now()) / HOUR;
    if (hoursLeft <= Number(leadHours)) {
      const vendor = await repository('Vendor').getByIdAsync(Number(task.vendorId));
      try {
        const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
        const messages = await sendEventAsync({
          code: 'Ord.Core.SellerDeadlineReminder',
          to: vendor?.email ?? null,
          tokens: {
            'Order.OrderNumber': order.orderNumber,
            'Order.Due': new Date(due.dueOnUtc).toDateString(),
          },
          storeId,
          order,
        });
        reminder = { sent: true, code: 'Ord.Core.SellerDeadlineReminder', messages };
      } catch (err) {
        reminder = { sent: false, reason: err.message };
      }
    }
  }
  return {
    ok: true,
    nativeTemplate: native,
    sentBy: 'PRD-TRK-005, which owns the message engine',
    reminder,
    leadHours: stated ? Number(leadHours) : null,
    leadStated: stated,
    setting: 'ord.deadlinereminderleadhours',
    dueOnUtc: due?.dueOnUtc ?? null,
  };
}

/**
 * AC-ORD-005-03-01: the batch print. The lists themselves are PRD-LOG-009's; ORD passes the
 * selection and nothing else.
 */
export async function batchPrintAsync({
  taskIds = [], customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(SELLER_PERMISSION, customer)) return denied(SELLER_PERMISSION);
  const mine = [];
  for (const id of taskIds) {
    // eslint-disable-next-line no-await-in-loop
    const found = await taskForSellerAsync({ taskId: id, customer, storeId });
    if (found.ok !== true) continue;
    if (![TASK_STATE.Accepted, TASK_STATE.Packed].includes(stateOf(found.task))) continue;
    mine.push(found);
  }
  if (mine.length === 0) {
    return {
      ok: false,
      message: 'choose accepted or packed sub-orders of your own to print',
      nothingChanged: true,
    };
  }
  const { sellerBatchListsAsync } = await import('../../product-log/services/fulfilment.js');
  const lists = await sellerBatchListsAsync({
    vendorId: customer?.vendorId ?? mine[0].task.vendorId,
    orderIds: mine.map((m) => m.order.id),
    customer,
    storeId,
  }).catch((err) => ({ ok: false, message: err.message }));
  return {
    ok: lists?.ok !== false,
    selection: mine.map((m) => m.order.orderNumber),
    lists,
    producedBy: 'PRD-LOG-009',
    ordPassesTheSelectionOnly: true,
  };
}

/* ======================================= PRD-ORD-006 partial supply ================= */

/** AC-ORD-006-02-01 and 02-02: the seller reports what it cannot supply. */
export async function proposePartialSupplyAsync({
  taskId, lines = [], customer = null, actor = null, storeId = 1,
}) {
  if (!await authorizeAsync(SELLER_PERMISSION, customer)) return denied(SELLER_PERMISSION);
  const enabled = await getSettingAsync('ord.partialsupplyenabled', storeId);
  if (enabled !== true) {
    return {
      ok: false,
      message: 'partial supply is not offered for this client, so the sub-order is fulfilled in full or rejected',
      setting: 'ord.partialsupplyenabled',
      stated: enabled !== undefined && enabled !== null,
      alternative: 'PRD-ORD-004 rejection',
      nothingChanged: true,
    };
  }
  const found = await taskForSellerAsync({ taskId, customer, storeId });
  if (found.ok !== true) return { ...found, nothingChanged: true };
  const { task, order } = found;
  if (stateOf(task) !== TASK_STATE.Accepted) {
    return {
      ok: false,
      message: 'partial supply is reported on an accepted task',
      state: stateOf(task),
      nothingChanged: true,
    };
  }
  if (lines.length === 0) return { ok: false, message: 'say which lines cannot be supplied', nothingChanged: true };
  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const decisionHours = await getSettingAsync('ord.partialsupplydecisionhours', storeId);
  const proposal = await proposalRepo().insertAsync({
    orderId: Number(order.id),
    orderNumber: order.orderNumber,
    taskId: Number(task.id),
    status: PROPOSAL_STATE.Open,
    decisionDueUtc: decisionHours === undefined || decisionHours === null
      ? null
      : new Date(Date.now() + Number(decisionHours) * HOUR).toISOString(),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  let affected = 0;
  const saved = [];
  for (const line of lines) {
    const item = items.find((i) => Number(i.id) === Number(line.orderItemId));
    if (!item) continue;
    const quantity = Math.min(Number(line.unavailableQuantity ?? line.quantity ?? 0), Number(item.quantity));
    if (quantity <= 0) continue;
    const amount = Number((Number(item.unitPrice ?? 0) * quantity).toFixed(2));
    affected += amount;
    // eslint-disable-next-line no-await-in-loop
    saved.push(await lineRepo().insertAsync({
      proposalId: proposal.id,
      orderItemId: Number(item.id),
      productName: item.productName,
      unavailableQty: quantity,
      amount,
      storeId: Number(storeId),
    }));
  }
  let notified = null;
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    const buyer = await repository('Customer').getByIdAsync(Number(order.customerId));
    const messages = await sendEventAsync({
      code: 'Ord.Core.PartialSupplyProposed',
      to: buyer?.email ?? order.customerEmail ?? null,
      tokens: {
        'Order.OrderNumber': order.orderNumber,
        'Order.Lines': String(saved.length),
        'Order.Amount': String(affected),
      },
      storeId,
      order,
    });
    notified = { sent: true, code: 'Ord.Core.PartialSupplyProposed', messages };
  } catch (err) {
    notified = { sent: false, reason: err.message };
  }
  return {
    ok: true,
    proposal: { ...proposal, lines: saved },
    lines: saved.length,
    amountAffected: Number(affected.toFixed(2)),
    buyerNotified: notified,
    decisionDueUtc: proposal.decisionDueUtc,
    decisionHoursStated: decisionHours !== undefined && decisionHours !== null,
    setting: 'ord.partialsupplydecisionhours',
    stateMachine: 'SM-ORD-03',
  };
}

export const proposalsAsync = ({ storeId = 1, orderId = null, status = null } = {}) => proposalRepo()
  .getAllAsync((p) => Number(p.storeId ?? storeId) === Number(storeId)
    && (orderId === null || Number(p.orderId) === Number(orderId))
    && (status === null || p.status === status));

export const proposalLinesAsync = (proposalId) => lineRepo()
  .getAllAsync((l) => Number(l.proposalId) === Number(proposalId));

/**
 * AC-ORD-006-01-01: the buyer accepts. The refund trigger is raised before any line changes, the
 * quantities are reduced by this service, and no stock is returned (BR-ORD-033).
 */
export async function decidePartialSupplyAsync({
  proposalId, decision, customer = null, actor = null, storeId = 1, byTask = false,
}) {
  if (!['accept', 'reject'].includes(decision)) {
    return { ok: false, message: 'a proposal is accepted or rejected', nothingChanged: true };
  }
  const proposal = await proposalRepo().getByIdAsync(Number(proposalId));
  if (!proposal) return { ok: false, message: 'no such proposal', nothingChanged: true };
  if (proposal.status !== PROPOSAL_STATE.Open) {
    return { ok: false, message: `this proposal is already ${proposal.status}`, nothingChanged: true };
  }
  const order = await orderRepo().getByIdAsync(Number(proposal.orderId));
  if (!order) return { ok: false, message: 'no such order', nothingChanged: true };
  if (!byTask && customer?.id && Number(order.customerId) !== Number(customer.id)) {
    return { ok: false, message: 'that order belongs to another customer', nothingChanged: true };
  }
  const who = actor ?? customer?.email ?? (byTask ? 'the partial-supply task' : 'the buyer');
  const lines = await proposalLinesAsync(proposal.id);

  // AC-ORD-006-01-01: the refund trigger comes first, before any line changes, and only
  // PRD-RET-005 raises it. It is raised before the order lock is taken, because the refund owner
  // takes the same named lock itself (BR-PAY-013) and a named lock is not re-entrant.
  const paid = decision === 'accept'
    && ['Paid', 'Authorized', 'PartiallyRefunded'].includes(order.paymentStatus ?? '');
  let refund = null;
  if (paid) {
    const [ret] = providers('IC-RET-04');
    if (ret) {
      refund = await ret.fn({
        operation: 'RaiseRefundTrigger',
        sourceModule: 'ORD',
        sourceType: 'PartialSupply',
        sourceId: proposal.id,
        orderId: order.id,
        lines: lines.map((l) => ({
          orderItemId: l.orderItemId, quantity: l.unavailableQty, amount: l.amount,
        })),
        reason: 'the seller could not supply these lines',
        storeId,
      }).catch((err) => ({ ok: false, message: err.message }));
    } else {
      refund = {
        ok: false,
        hostInstalled: false,
        owner: 'PRD-RET-005',
        note: 'the refund-trigger owner is not installed in this wave, so no refund was raised',
      };
    }
  }

  const result = await withLockAsync(payOrderLockKey(order.id), async () => {
    if (decision === 'reject') {
      const cancelled = await cancelOrderAsync({
        orderNumber: order.orderNumber,
        reason: 'the buyer refused the partial supply',
        actor: who,
        storeId,
      });
      const saved = await proposalRepo().updateAsync({
        ...proposal, status: PROPOSAL_STATE.Rejected, decidedOnUtc: now(), decidedBy: who,
      });
      return {
        ok: cancelled?.ok === true,
        proposal: saved,
        cancelled: cancelled?.ok === true,
        route: 'PRD-ORD-004 cancellation',
        refundRaisedBy: 'PRD-RET-005 (Cancellation trigger)',
      };
    }
    const autoTotals = await getSettingAsync('ordersettings.autoupdateordertotalsonediting', storeId);
    const reduced = [];
    for (const line of lines) {
      // eslint-disable-next-line no-await-in-loop
      const item = await repository('OrderItem').getByIdAsync(Number(line.orderItemId));
      if (!item) continue;
      const left = Math.max(0, Number(item.quantity) - Number(line.unavailableQty));
      // eslint-disable-next-line no-await-in-loop
      const savedItem = await repository('OrderItem').updateAsync({
        ...item,
        quantity: left,
        subtotal: Number((Number(item.unitPrice ?? 0) * left).toFixed(2)),
      });
      reduced.push({
        orderItemId: savedItem.id, from: item.quantity, to: left, amount: line.amount,
      });
    }
    const newTotal = (await repository('OrderItem')
      .getAllAsync((i) => Number(i.orderId) === Number(order.id)))
      .reduce((sum, i) => sum + Number(i.subtotal ?? 0), 0);
    const updatedOrder = await orderRepo().updateAsync({
      ...order,
      subtotal: Number(newTotal.toFixed(2)),
      total: Number((newTotal + Number(order.deliveryFee ?? 0) + Number(order.tax ?? 0)).toFixed(2)),
    });
    const saved = await proposalRepo().updateAsync({
      ...proposal, status: PROPOSAL_STATE.Accepted, decidedOnUtc: now(), decidedBy: who,
    });
    await auditAsync({
      event: 'AUD-ORD-001',
      area: 'ORD',
      feature: 'PRD-ORD-006',
      entity: 'Order',
      entityId: order.id,
      actor: who,
      storeId,
      before: { total: order.total, lines: lines.length },
      after: {
        total: updatedOrder.total,
        reduced,
        refundTrigger: refund?.trigger?.id ?? refund?.id ?? null,
      },
    });
    return {
      ok: true,
      proposal: saved,
      reduced,
      order: updatedOrder,
      refund,
      refundRaisedFirst: paid,
      refundThrough: 'IC-RET-04 (source type PartialSupply)',
      totalsUpdatedThrough: autoTotals === true
        ? 'IOrderProcessingService.UpdateOrderTotalsAsync with UpdateOrderParameters'
        : 'IOrderService.UpdateOrderItemAsync and the order totals adjusted here',
      stockReturned: false,
      nativeItemEditUsed: false,
      rule: 'BR-ORD-033',
    };
  });
  if (result === false || result === null) {
    return {
      ok: false, messageKey: 'Ord.OrderBusy', message: resource('Ord.OrderBusy'), nothingChanged: true,
    };
  }
  return result;
}

/** AC-ORD-006-01-03: the task that applies the configured default when the buyer does not answer. */
export async function runPartialSupplyTaskAsync({ storeId = 1, at = null } = {}) {
  const defaultAction = await getSettingAsync('ord.partialsupplydefaultaction', storeId);
  const stated = defaultAction !== undefined && defaultAction !== null;
  if (!stated) {
    return {
      ok: true,
      decided: 0,
      noDefaultConfigured: true,
      setting: 'ord.partialsupplydefaultaction',
      note: 'with no default action a proposal waits for the buyer',
    };
  }
  const when = at ? new Date(at) : new Date();
  const open = await proposalRepo().getAllAsync((p) => p.status === PROPOSAL_STATE.Open
    && Number(p.storeId ?? storeId) === Number(storeId));
  const decided = [];
  for (const proposal of open) {
    if (!proposal.decisionDueUtc) continue;
    if (new Date(proposal.decisionDueUtc) > when) continue;
    // eslint-disable-next-line no-await-in-loop
    const answer = await decidePartialSupplyAsync({
      proposalId: proposal.id,
      decision: defaultAction === 'accept' ? 'accept' : 'reject',
      byTask: true,
      actor: 'the partial-supply task',
      storeId,
    });
    decided.push({
      proposalId: proposal.id,
      orderNumber: proposal.orderNumber,
      applied: defaultAction,
      ok: answer.ok === true,
    });
  }
  return {
    ok: true,
    decided: decided.length,
    proposals: decided,
    defaultAction,
    stated: true,
  };
}

/* ======================================= PRD-ORD-008 reorder ======================== */

/**
 * AC-ORD-008-01-01 and 01-02: re-order. Each item is added to the cart the ordinary way, so
 * current prices and stock apply; an item that cannot be added is skipped with the native warning.
 * A sub-order of a split checkout re-orders only its own items.
 */
export async function reorderAsync({
  orderNumber, customer = null, storeId = 1,
}) {
  const allowed = await getSettingAsync('ordersettings.isreorderallowed', storeId);
  if (allowed !== true) {
    return {
      ok: false,
      message: 'this shop does not offer re-ordering',
      setting: 'ordersettings.isreorderallowed',
      stated: allowed !== undefined && allowed !== null,
    };
  }
  const order = await orderRepo().getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  if (customer?.id && Number(order.customerId) !== Number(customer.id)) {
    return { ok: false, message: 'that order belongs to another customer' };
  }
  const items = await repository('OrderItem')
    .getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const { addToCartAsync } = await import('../../product-chk/services/cart.js');
  const added = [];
  const skipped = [];
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    const result = await addToCartAsync({
      sessionId: customer?.sessionId ?? null,
      customer,
      productId: item.productId,
      quantity: item.quantity,
      storeId,
    }).catch((err) => ({ ok: false, message: err.message }));
    if (result?.ok === true) {
      added.push({
        productId: item.productId,
        productName: item.productName,
        quantity: item.quantity,
        priceNow: result.item?.unitPrice ?? null,
        priceThen: item.unitPrice ?? null,
      });
    } else {
      skipped.push({
        productId: item.productId,
        productName: item.productName,
        reason: result?.message ?? result?.warnings?.[0] ?? 'the item could not be added',
      });
    }
  }
  return {
    ok: added.length > 0,
    added,
    skipped,
    warning: skipped.length > 0 ? 'ShoppingCart.ReorderWarning' : null,
    warningText: skipped.length > 0
      ? 'Some products are no longer available or their details have changed, so they were not added.'
      : null,
    currentPricesApply: true,
    subOrderOnly: order.checkoutReference ? order.orderNumber : null,
    itemsOfThisSubOrder: items.length,
    through: 'the ordinary add-to-cart path, so every cart rule applies',
  };
}

/* ======================================= PRD-ORD-027 samples ======================== */

/** AC-ORD-027-01-01: a sample is a product with its own price, ordered like any other. */
export async function sampleStateAsync({ productId, storeId = 1 }) {
  const product = await repository('Product').getByIdAsync(Number(productId));
  if (!product) return { ok: false, message: 'no such product' };
  const isSample = product.isSample === true
    || (product.specifications ?? {}).Sample === 'yes'
    || String(product.sku ?? '').toUpperCase().startsWith('SAMPLE-');
  return {
    ok: true,
    isSample,
    productId: Number(productId),
    price: product.price ?? null,
    orderedLikeAnyProduct: true,
    storeId,
  };
}

/**
 * AC-ORD-027-02-01: the limit per buyer per period. The check is a cart-check provider of the
 * PRD-CHK-003 shopping-cart owner (IC-CHK-01), so the refusal happens where every other cart rule
 * happens, with message Ord.SampleLimitReached.
 */
export async function sampleLimitCheckAsync({
  customer = null, productId, quantity = 1, storeId = 1,
}) {
  const sample = await sampleStateAsync({ productId, storeId });
  if (sample.ok !== true || sample.isSample !== true) return { ok: true, applies: false };
  const limit = await getSettingAsync('ord.samplelimitperperiod', storeId);
  const days = await getSettingAsync('ord.samplelimitperioddays', storeId);
  const stated = limit !== undefined && limit !== null && days !== undefined && days !== null;
  if (!stated) {
    return {
      ok: true,
      applies: false,
      stated: false,
      settings: ['ord.samplelimitperperiod', 'ord.samplelimitperioddays'],
      note: 'no sample limit is configured, so nothing is refused',
    };
  }
  if (!customer?.id) return { ok: true, applies: false, reason: 'no signed-in buyer' };
  const since = new Date(Date.now() - Number(days) * 24 * HOUR).toISOString();
  const orders = await orderRepo().getAllAsync((o) => Number(o.customerId) === Number(customer.id)
    && String(o.createdOnUtc ?? '') >= since);
  let already = 0;
  for (const order of orders) {
    // eslint-disable-next-line no-await-in-loop
    const items = await repository('OrderItem')
      .getAllAsync((i) => Number(i.orderId) === Number(order.id)
        && Number(i.productId) === Number(productId));
    already += items.reduce((sum, i) => sum + Number(i.quantity ?? 0), 0);
  }
  const wanted = already + Number(quantity);
  if (wanted <= Number(limit)) {
    return {
      ok: true, applies: true, already, limit: Number(limit), periodDays: Number(days),
    };
  }
  return {
    ok: false,
    applies: true,
    messageKey: 'Ord.SampleLimitReached',
    message: resource('Ord.SampleLimitReached'),
    already,
    limit: Number(limit),
    periodDays: Number(days),
    acrossOrders: true,
  };
}

export function registerSampleCartCheck() {
  return registerCartCheckProvider({
    area: 'ORD',
    feature: 'PRD-ORD-027',
    name: 'the sample limit per buyer per period',
    fn: async ({
      customer = null, productId = null, quantity = 1, storeId = 1,
    }) => {
      if (productId === null) return { ok: true };
      const checked = await sampleLimitCheckAsync({
        customer, productId, quantity, storeId,
      });
      if (checked.ok === true) return { ok: true, applies: checked.applies === true };
      return {
        ok: false,
        messageKey: checked.messageKey,
        message: checked.message,
        feature: 'PRD-ORD-027',
      };
    },
  });
}
