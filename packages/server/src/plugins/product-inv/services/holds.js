// PRD-INV-004 Stock reservation and hold.
//
// BR-INV-021: a hold never changes native stock. The stock a customer may take is
// GetTotalStockQuantityAsync minus the active holds of OTHER customers, and the check is an
// IC-CHK-01 cart check provider called by the CHK-003 IShoppingCartService override.
// BR-INV-020: INV-004 owns the unpaid-order timeout, the reminders and the release for every
// payment method; stock is still decremented at order placement, as native does.
// BR-INV-022: at most the configured number of reminders, at the configured interval, and none
// once the order is paid, authorised or cancelled.
// BR-INV-023: the native 5.00 automatic cancellation and pending-order reminders stay off while
// INV-004 owns them, and a pack that switches them on fails validation.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { registerProvider, registerActionFilter, providers } from '../../../core/providers.js';
import { registerPackValidator } from '../../../core/pack-loader.js';
import { subscribe } from '../../../core/events.js';
import { withLockAsync } from '../../../core/locker.js';
import { isEnabledAsync } from '../../product-plt/services/registry.js';
import { STOCK_VIEW, INVENTORY_METHOD, BACKORDER_MODE } from './stock.js';

const now = () => new Date().toISOString();
const MINUTE = 60 * 1000;
const holdRepo = () => repository('InventoryHold');
const watchRepo = () => repository('UnpaidOrderWatch');
const jobRepo = () => repository('HoldReleaseJob');
const productRepo = () => repository('Product');

export const UNPAID_ORDERS_EDIT = 'Inventory.Core.UnpaidOrders.CreateEditDelete';

/** SM-INV-02 */
export const HOLD_STATE = {
  Active: 'Active', Converted: 'Converted', Released: 'Released',
};

/** SM-INV-01 */
export const WATCH_STATE = {
  Watching: 'Watching',
  Closed: 'Closed',
  Cancelled: 'Cancelled',
  Flagged: 'Flagged',
  Expired: 'Expired',
};

/** The expiry actions a client may configure per payment method (BR-INV-020). */
export const EXPIRY_ACTIONS = ['Remind', 'Flag', 'Cancel'];

export const HOLD_SOURCES = ['cart', 'checkout'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/** The named lock key the payment side uses, so INV never races PAY (BR-PAY-013). */
export const payOrderLockKey = (orderId) => `pay-order-${orderId}`;

/* ======================================= the hold windows ============================ */

export async function holdSettingsAsync(storeId = 1) {
  const enabled = await getSettingAsync('inv.cartholdenabled', storeId);
  const cartWindow = await getSettingAsync('inv.cartholdwindowminutes', storeId);
  const checkoutWindow = await getSettingAsync('inv.checkoutholdwindowminutes', storeId);
  return {
    cartHoldEnabled: enabled === true,
    cartWindowMinutes: cartWindow === undefined || cartWindow === null ? null : Number(cartWindow),
    checkoutWindowMinutes: checkoutWindow === undefined || checkoutWindow === null
      ? null
      : Number(checkoutWindow),
    windowsStated: cartWindow !== undefined && cartWindow !== null,
    settings: [
      'inv.cartholdenabled', 'inv.cartholdwindowminutes', 'inv.checkoutholdwindowminutes',
    ],
  };
}

/** A product takes a hold only where it manages stock and takes no backorders. */
async function holdableAsync(productId) {
  const product = await productRepo().getByIdAsync(Number(productId));
  if (!product) return { holdable: false, reason: 'no such product' };
  const method = product.manageInventoryMethod ?? INVENTORY_METHOD.DontManageStock;
  if (method === INVENTORY_METHOD.DontManageStock) {
    return { holdable: false, reason: 'the product does not manage stock' };
  }
  if ((product.backorderMode ?? BACKORDER_MODE.NoBackorders) !== BACKORDER_MODE.NoBackorders) {
    return { holdable: false, reason: 'the product allows backorders' };
  }
  return { holdable: true, product };
}

/**
 * AC-INV-004-01-01 and 01-04: the hold a cart line or the start of checkout creates. The stock
 * itself never moves (BR-INV-021).
 */
export async function placeHoldAsync({
  productId, customerId, quantity, source = 'cart', storeId = 1, system = false,
}) {
  const on = await isEnabledAsync('PRD-INV-004', storeId).catch(() => true);
  if (on === false) {
    return {
      ok: true, held: false, featureOff: true, contract: 'IC-PLT-02', created: false,
    };
  }
  const settings = await holdSettingsAsync(storeId);
  if (source === 'cart' && settings.cartHoldEnabled !== true) {
    return {
      ok: true,
      held: false,
      created: false,
      reason: 'the cart hold is not switched on for this client',
      setting: 'inv.cartholdenabled',
    };
  }
  const window = source === 'checkout'
    ? settings.checkoutWindowMinutes ?? settings.cartWindowMinutes
    : settings.cartWindowMinutes;
  if (window === null || window === undefined) {
    return {
      ok: true,
      held: false,
      created: false,
      windowStated: false,
      setting: source === 'checkout' ? 'inv.checkoutholdwindowminutes' : 'inv.cartholdwindowminutes',
      reason: 'no hold window is configured, so nothing is held',
    };
  }
  const can = await holdableAsync(productId);
  if (!can.holdable) {
    return {
      ok: true, held: false, created: false, reason: can.reason,
    };
  }
  const expiry = new Date(Date.now() + Number(window) * MINUTE).toISOString();
  const existing = await holdRepo().getOneAsync((h) => Number(h.productId) === Number(productId)
    && Number(h.customerId) === Number(customerId)
    && h.status === HOLD_STATE.Active
    && Number(h.storeId ?? storeId) === Number(storeId));
  const saved = existing
    ? await holdRepo().updateAsync({
      ...existing,
      quantity: Number(quantity),
      source,
      expiresOnUtc: expiry,
      renewedOnUtc: now(),
    })
    : await holdRepo().insertAsync({
      productId: Number(productId),
      customerId: Number(customerId),
      quantity: Number(quantity),
      source,
      status: HOLD_STATE.Active,
      createdOnUtc: now(),
      expiresOnUtc: expiry,
      storeId: Number(storeId),
    });
  return {
    ok: true,
    held: true,
    created: existing === null || existing === undefined,
    renewed: Boolean(existing),
    hold: saved,
    quantity: Number(quantity),
    expiresOnUtc: expiry,
    windowMinutes: Number(window),
    source,
    stockUnchanged: true,
    rule: 'BR-INV-021',
    stateMachine: 'SM-INV-02',
    system,
  };
}

/** The holds of other customers that count against this one (BR-INV-021). */
export async function heldByOthersAsync({ productId, customerId, storeId = 1 }) {
  const holds = await holdRepo().getAllAsync((h) => Number(h.productId) === Number(productId)
    && h.status === HOLD_STATE.Active
    && Number(h.storeId ?? storeId) === Number(storeId));
  const when = Date.now();
  let total = 0;
  for (const hold of holds) {
    if (new Date(hold.expiresOnUtc).getTime() <= when) continue;
    if (customerId !== null && customerId !== undefined
      && Number(hold.customerId) === Number(customerId)) continue;
    total += Number(hold.quantity ?? 0);
  }
  return total;
}

/**
 * AC-INV-004-01-02, 01-03 and 01-09: the cart check. The native warning is produced first; where
 * holds of other customers lower what is available, INV replaces exactly that warning with
 * Inv.HeldByOthers and the quantity that can be taken now.
 */
export async function cartHoldCheckAsync({
  productId, customerId = null, quantity = 1, nativeWarnings = [], storeId = 1,
}) {
  const on = await isEnabledAsync('PRD-INV-004', storeId).catch(() => true);
  if (on === false) {
    return {
      ok: true, warnings: nativeWarnings, featureOff: true, contract: 'IC-PLT-02',
    };
  }
  const can = await holdableAsync(productId);
  if (!can.holdable) return { ok: true, warnings: nativeWarnings, held: 0 };
  const { getTotalStockQuantityAsync } = await import('../../product-cat/services/products.js');
  const stock = await getTotalStockQuantityAsync({ productId, storeId });
  const held = await heldByOthersAsync({ productId, customerId, storeId });
  const availableNow = Math.max(0, Number(stock.total) - held);
  if (held === 0 || Number(quantity) <= availableNow) {
    return {
      ok: true,
      warnings: nativeWarnings,
      held,
      availableNow,
      refused: nativeWarnings.length > 0,
    };
  }
  // AC-INV-004-01-09: the native stock warnings are replaced, not added to
  const kept = nativeWarnings
    .filter((w) => !['ShoppingCart.OutOfStock', 'ShoppingCart.QuantityExceedsStock'].includes(w));
  return {
    ok: true,
    warnings: [...kept, 'Inv.HeldByOthers'],
    messageKey: 'Inv.HeldByOthers',
    message: resource('Inv.HeldByOthers', { 0: String(availableNow) }),
    availableNow,
    held,
    refused: true,
    replacedNativeWarnings: nativeWarnings
      .filter((w) => ['ShoppingCart.OutOfStock', 'ShoppingCart.QuantityExceedsStock'].includes(w)),
    rule: 'BR-INV-021',
  };
}

/** AC-INV-004-01-05: the release task, which also drops holds whose time has passed. */
export async function runHoldReleaseTaskAsync({ storeId = 1, at = null } = {}) {
  const when = at ? new Date(at).getTime() : Date.now();
  const released = [];
  for (const hold of await holdRepo().getAllAsync((h) => h.status === HOLD_STATE.Active
    && Number(h.storeId ?? storeId) === Number(storeId))) {
    if (new Date(hold.expiresOnUtc).getTime() > when) continue;
    // eslint-disable-next-line no-await-in-loop
    await holdRepo().updateAsync({
      ...hold, status: HOLD_STATE.Released, releasedOnUtc: now(), releaseReason: 'the hold expired',
    });
    released.push({ holdId: hold.id, productId: hold.productId, quantity: hold.quantity });
  }
  // the jobs a withdrawn listing enqueued (AC-INV-004-01-08)
  const jobs = await jobRepo().getAllAsync((j) => j.status === 'Queued'
    && Number(j.storeId ?? storeId) === Number(storeId));
  for (const job of jobs) {
    const holds = await holdRepo().getAllAsync((h) => Number(h.productId) === Number(job.productId)
      && h.status === HOLD_STATE.Active);
    for (const hold of holds) {
      // eslint-disable-next-line no-await-in-loop
      await holdRepo().updateAsync({
        ...hold,
        status: HOLD_STATE.Released,
        releasedOnUtc: now(),
        releaseReason: job.reason ?? 'the listing was withdrawn',
      });
      released.push({ holdId: hold.id, productId: hold.productId, quantity: hold.quantity });
    }
    // eslint-disable-next-line no-await-in-loop
    await jobRepo().updateAsync({ ...job, status: 'Done', doneOnUtc: now() });
  }
  return {
    ok: true,
    released: released.length,
    holds: released,
    jobsRun: jobs.length,
    cartLinesRemoved: false,
    stateMachine: 'SM-INV-02',
  };
}

/** AC-INV-004-01-06: the holds an order converts, from the OrderPlacedEvent consumer. */
export async function convertHoldsAsync({ orderId, storeId = 1 }) {
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const items = await repository('OrderItem')
    .getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const converted = [];
  for (const item of items) {
    const holds = await holdRepo().getAllAsync((h) => Number(h.productId) === Number(item.productId)
      && Number(h.customerId) === Number(order.customerId ?? -1)
      && h.status === HOLD_STATE.Active);
    for (const hold of holds) {
      // eslint-disable-next-line no-await-in-loop
      await holdRepo().updateAsync({
        ...hold, status: HOLD_STATE.Converted, convertedOnUtc: now(), orderId: order.id,
      });
      converted.push(hold.id);
    }
  }
  return {
    ok: true,
    converted: converted.length,
    holdsEndAtExpiryAnyway: true,
    stateMachine: 'SM-INV-02',
    storeId: Number(storeId),
  };
}

/** AC-INV-004-01-08: the consumer of a withdrawn listing only enqueues. */
export async function enqueueReleaseAsync({ productId, reason = null, storeId = 1 }) {
  const job = await jobRepo().insertAsync({
    productId: Number(productId),
    reason,
    status: 'Queued',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true, enqueued: true, job, consumersOnlyEnqueue: true,
  };
}

/** AC-INV-004-05-01: the holds of a product. */
export async function holdsAsync({
  productId = null, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(STOCK_VIEW, customer)) return denied(STOCK_VIEW);
  const rows = await holdRepo().getAllAsync((h) => (productId === null
    || Number(h.productId) === Number(productId))
    && Number(h.storeId ?? storeId) === Number(storeId));
  const out = [];
  for (const hold of rows.filter((h) => h.status === HOLD_STATE.Active)) {
    // eslint-disable-next-line no-await-in-loop
    const person = await repository('Customer').getByIdAsync(Number(hold.customerId));
    out.push({
      holdId: hold.id,
      productId: hold.productId,
      customer: person?.email ?? hold.customerId,
      quantity: hold.quantity,
      source: hold.source,
      expiresOnUtc: hold.expiresOnUtc,
    });
  }
  return { ok: true, holds: out, sources: HOLD_SOURCES };
}

/* ======================================= the unpaid orders =========================== */

/** The window, reminders and action a client sets per payment method (BR-INV-020). */
export async function paymentWindowAsync({ paymentMethodSystemName, storeId = 1 }) {
  const all = await getSettingAsync('inv.paymentwindows', storeId);
  const map = all && typeof all === 'object' ? all : {};
  const row = map[paymentMethodSystemName] ?? null;
  if (!row) {
    return {
      configured: false,
      setting: 'inv.paymentwindows',
      paymentMethodSystemName,
      note: 'no payment window is configured for this method, so the order is ignored',
    };
  }
  return {
    configured: true,
    paymentMethodSystemName,
    windowMinutes: Number(row.windowMinutes),
    reminderCount: Number(row.reminderCount ?? 0),
    reminderIntervalMinutes: Number(row.reminderIntervalMinutes ?? 0),
    expiryAction: row.expiryAction ?? 'Remind',
    setting: 'inv.paymentwindows',
  };
}

/** SM-INV-01: the watch an order starts with when its method has a window. */
export async function startWatchAsync({ orderId, storeId = 1 }) {
  const order = await repository('Order').getByIdAsync(Number(orderId));
  if (!order) return { ok: false, message: 'no such order' };
  const window = await paymentWindowAsync({
    paymentMethodSystemName: order.paymentMethodSystemName, storeId,
  });
  if (!window.configured) {
    return {
      ok: true, watching: false, ignored: true, ...window, rule: 'BR-INV-020',
    };
  }
  const existing = await watchRepo().getOneAsync((w) => Number(w.orderId) === Number(order.id));
  if (existing) return { ok: true, watching: true, watch: existing, alreadyWatching: true };
  const watch = await watchRepo().insertAsync({
    orderId: order.id,
    orderNumber: order.orderNumber,
    paymentMethodSystemName: order.paymentMethodSystemName,
    status: WATCH_STATE.Watching,
    remindersSent: 0,
    windowMinutes: window.windowMinutes,
    reminderCount: window.reminderCount,
    reminderIntervalMinutes: window.reminderIntervalMinutes,
    expiryAction: window.expiryAction,
    startedOnUtc: now(),
    expiresOnUtc: new Date(Date.now() + window.windowMinutes * MINUTE).toISOString(),
    storeId: Number(storeId),
  });
  return {
    ok: true, watching: true, watch, stateMachine: 'SM-INV-01', ...window,
  };
}

/** IC-INV-02: the payment guard PAY answers, asked inside the pay-order lock. */
async function paidAlreadyAsync(orderId) {
  const [pay] = providers('IC-INV-02');
  if (pay) {
    const answer = await pay.fn({ operation: 'HasSuccessfulOrAuthorizedTransaction', orderId })
      .catch(() => null);
    if (answer && answer.has !== undefined) return answer.has === true;
    if (answer && answer.result !== undefined) return answer.result === true;
  }
  const transactions = await repository('PaymentTransaction')
    .getAllAsync((t) => Number(t.orderId) === Number(orderId));
  return transactions.some((t) => ['Successful', 'Authorized'].includes(t.status));
}

/**
 * AC-INV-004-02-01, 03-01 to 03-06: the unpaid-order task. The reminders go out at the configured
 * interval, and at the end of the window the configured action runs under the pay-order lock.
 */
export async function runUnpaidOrderTaskAsync({ storeId = 1, at = null, gateways = null } = {}) {
  const on = await isEnabledAsync('PRD-INV-004', storeId).catch(() => true);
  if (on === false) {
    return {
      ok: true, featureOff: true, contract: 'IC-PLT-02', reminders: [], actions: [],
    };
  }
  const when = at ? new Date(at).getTime() : Date.now();
  const reminders = [];
  const actions = [];
  for (const watch of await watchRepo().getAllAsync((w) => w.status === WATCH_STATE.Watching
    && Number(w.storeId ?? storeId) === Number(storeId))) {
    // eslint-disable-next-line no-await-in-loop
    const order = await repository('Order').getByIdAsync(Number(watch.orderId));
    if (!order) continue;
    // BR-INV-022: nothing more once the order is paid, authorised or cancelled
    if (order.paymentStatus !== 'Pending' || order.orderStatus === 'Cancelled') {
      // eslint-disable-next-line no-await-in-loop
      await closeWatchAsync({
        watch, reason: `the order is ${order.paymentStatus}`, storeId,
      });
      actions.push({ orderNumber: order.orderNumber, action: 'closed' });
      continue;
    }
    const expired = new Date(watch.expiresOnUtc).getTime() <= when;
    if (!expired) {
      // the reminders, at most the configured number, at the configured interval
      const sent = Number(watch.remindersSent ?? 0);
      if (sent >= Number(watch.reminderCount ?? 0)) continue;
      const last = watch.lastReminderOnUtc
        ? new Date(watch.lastReminderOnUtc).getTime()
        : new Date(watch.startedOnUtc).getTime();
      if (when - last < Number(watch.reminderIntervalMinutes ?? 0) * MINUTE) continue;
      // eslint-disable-next-line no-await-in-loop
      const told = await sendReminderAsync({ order, watch, storeId, gateways });
      // eslint-disable-next-line no-await-in-loop
      await watchRepo().updateAsync({
        ...watch, remindersSent: sent + 1, lastReminderOnUtc: new Date(when).toISOString(),
      });
      reminders.push({
        orderNumber: order.orderNumber, remindersSent: sent + 1, sent: told, final: false,
      });
      continue;
    }
    // the window has passed: the configured action
    // eslint-disable-next-line no-await-in-loop
    const out = await applyExpiryActionAsync({
      watch, order, storeId, gateways,
    });
    actions.push(out);
  }
  return {
    ok: true,
    reminders,
    actions,
    lockKey: 'pay-order-{OrderId}',
    stateMachine: 'SM-INV-01',
    rule: 'BR-INV-020',
  };
}

async function sendReminderAsync({
  order, watch, storeId, gateways, final = false,
}) {
  // AC-INV-004-02-01: the reminder goes out through PRD-TRK-005 under the event code INV
  // registers at installation (IC-TRK-04 SendEvent)
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    const out = await sendEventAsync({
      code: 'Inv.UnpaidOrderReminder',
      to: order.customerEmail,
      tokens: {
        'Order.OrderNumber': order.orderNumber,
        'Order.PaymentDueDate': watch.expiresOnUtc,
        'Order.Final': final ? 'final' : '',
      },
      storeId,
      gateways,
    });
    return out?.ok !== false;
  } catch { return false; }
}

async function closeWatchAsync({ watch, reason, storeId }) {
  const saved = await watchRepo().updateAsync({
    ...watch, status: WATCH_STATE.Closed, closedOnUtc: now(), closeReason: reason,
  });
  await auditAsync({
    event: 'AUD-INV-004',
    area: 'INV',
    feature: 'PRD-INV-004',
    entity: 'UnpaidOrderWatch',
    entityId: saved.id,
    actor: 'the unpaid-order task',
    storeId,
    before: { status: watch.status },
    after: { status: WATCH_STATE.Closed, reason },
    note: 'unpaid-order watch closed',
  });
  return saved;
}

/** The action at the end of the window, under the named lock PAY also takes. */
export async function applyExpiryActionAsync({
  watch, order, storeId = 1, gateways = null, actor = 'the unpaid-order task',
}) {
  const action = watch.expiryAction ?? 'Remind';
  if (action === 'Remind') {
    const told = await sendReminderAsync({
      order, watch, storeId, gateways, final: true,
    });
    const saved = await watchRepo().updateAsync({
      ...watch, status: WATCH_STATE.Expired, expiredOnUtc: now(),
    });
    await auditAsync({
      event: 'AUD-INV-004',
      area: 'INV',
      feature: 'PRD-INV-004',
      entity: 'UnpaidOrderWatch',
      entityId: saved.id,
      actor,
      storeId,
      after: { status: WATCH_STATE.Expired, finalReminderSent: told },
      note: 'final reminder sent',
    });
    return {
      orderNumber: order.orderNumber,
      action: 'Remind',
      status: WATCH_STATE.Expired,
      finalReminderSent: told,
      orderCancelled: false,
      staysPayable: true,
    };
  }
  if (action === 'Flag') {
    return flagWatchAsync({
      watch, order, reason: 'the payment window passed', storeId, actor,
    });
  }
  // Cancel: the guard is re-read under the lock (AC-INV-004-03-01 and 03-02)
  return withLockAsync(payOrderLockKey(order.id), async () => {
    const fresh = await repository('Order').getByIdAsync(Number(order.id));
    const paid = await paidAlreadyAsync(order.id);
    if (fresh.paymentStatus !== 'Pending' || paid) {
      await closeWatchAsync({
        watch, reason: paid ? 'a payment is successful or authorised' : `the order is ${fresh.paymentStatus}`, storeId,
      });
      return {
        orderNumber: order.orderNumber,
        action: 'Cancel',
        status: WATCH_STATE.Closed,
        orderCancelled: false,
        guard: 'IC-INV-02',
        nothingElseChanged: true,
      };
    }
    const shipments = await repository('Shipment')
      .getAllAsync((s) => Number(s.orderId) === Number(order.id));
    if (shipments.length > 0) {
      return flagWatchAsync({
        watch, order, reason: 'shipment exists', storeId, actor,
      });
    }
    // the cancellation itself is the PRD-CHK-003 order service's (CancelOrderAsync), and the
    // stock comes back through its participants and the INV stock service
    const { cancelOrderAsync } = await import('../../product-chk/services/validation.js');
    const cancelled = await cancelOrderAsync({
      orderNumber: order.orderNumber,
      reason: 'the payment window passed',
      actor: 'the unpaid-order task',
      storeId,
    }).catch((err) => ({ ok: false, message: err.message }));
    const { orderCancelledAsync } = await import('./stock.js');
    const stock = await orderCancelledAsync({ orderId: order.id, storeId, gateways });
    // CancelOrderAsync(order, notifyCustomer: true): the native template of 5.00.1
    const { sendAsync } = await import('../../../core/messages.js');
    const told = await sendAsync({
      event: 'OrderCancelled.CustomerNotification',
      to: order.customerEmail,
      tokens: { 'Order.OrderNumber': order.orderNumber },
      storeId,
      feature: 'PRD-INV-004',
      gateways,
    }).catch(() => null);
    const customerTold = told !== null;
    const saved = await watchRepo().updateAsync({
      ...watch, status: WATCH_STATE.Cancelled, cancelledOnUtc: now(),
    });
    await auditAsync({
      event: 'AUD-INV-004',
      area: 'INV',
      feature: 'PRD-INV-004',
      entity: 'UnpaidOrderWatch',
      entityId: saved.id,
      actor,
      storeId,
      before: { status: watch.status },
      after: { status: WATCH_STATE.Cancelled, orderNumber: order.orderNumber },
      note: 'unpaid order cancelled',
    });
    return {
      orderNumber: order.orderNumber,
      action: 'Cancel',
      status: WATCH_STATE.Cancelled,
      orderCancelled: cancelled?.ok === true,
      stockReturned: (stock.returned ?? []).length > 0,
      customerNotified: customerTold,
      through: 'IOrderProcessingService.CancelOrderAsync',
      guard: 'IC-INV-02',
    };
  });
}

async function flagWatchAsync({
  watch, order, reason, storeId, actor,
}) {
  const saved = await watchRepo().updateAsync({
    ...watch, status: WATCH_STATE.Flagged, flaggedOnUtc: now(), flagReason: reason,
  });
  await repository('OrderNote').insertAsync({
    orderId: order.id,
    note: `The payment window passed: ${reason}.`,
    displayToCustomer: false,
    createdOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-INV-004',
    area: 'INV',
    feature: 'PRD-INV-004',
    entity: 'UnpaidOrderWatch',
    entityId: saved.id,
    actor,
    storeId,
    after: { status: WATCH_STATE.Flagged, reason },
    note: 'unpaid order flagged',
  });
  return {
    orderNumber: order.orderNumber,
    action: watch.expiryAction ?? 'Flag',
    status: WATCH_STATE.Flagged,
    reason,
    orderNoteAdded: true,
    orderCancelled: false,
    stockUnchanged: true,
    orderStatusUnchanged: true,
  };
}

/** AC-INV-004-04-01: the unpaid-order list and what staff may do with it. */
export async function unpaidOrdersAsync({ customer = null, storeId = 1, system = false }) {
  if (!system && !await authorizeAsync(UNPAID_ORDERS_EDIT, customer)) {
    return denied(UNPAID_ORDERS_EDIT);
  }
  const rows = await watchRepo().getAllAsync((w) => w.status === WATCH_STATE.Flagged
    && Number(w.storeId ?? storeId) === Number(storeId));
  const out = [];
  for (const watch of rows) {
    // eslint-disable-next-line no-await-in-loop
    const order = await repository('Order').getByIdAsync(Number(watch.orderId));
    out.push({
      watchId: watch.id,
      orderNumber: watch.orderNumber,
      paymentMethod: watch.paymentMethodSystemName,
      amount: order?.total ?? null,
      ageHours: order
        ? Math.round((Date.now() - new Date(order.createdOnUtc).getTime()) / 3600000)
        : null,
      remindersSent: watch.remindersSent ?? 0,
      reason: watch.flagReason ?? null,
    });
  }
  return { ok: true, orders: out, count: out.length };
}

/** The release (a cancellation under the same guard) and the dismissal with its reason. */
export async function decideUnpaidOrderAsync({
  watchId, decision, reason = null, customer = null, storeId = 1, gateways = null,
}) {
  if (!await authorizeAsync(UNPAID_ORDERS_EDIT, customer)) return denied(UNPAID_ORDERS_EDIT);
  const watch = await watchRepo().getByIdAsync(Number(watchId));
  if (!watch) return { ok: false, message: 'no such unpaid-order watch' };
  if (watch.status !== WATCH_STATE.Flagged) {
    return { ok: false, message: `a ${watch.status} watch is not decided`, nothingChanged: true };
  }
  const order = await repository('Order').getByIdAsync(Number(watch.orderId));
  if (String(decision).toLowerCase() === 'dismiss') {
    if (!reason) {
      return { ok: false, message: 'a dismissal carries a reason', nothingChanged: true };
    }
    const saved = await closeWatchAsync({ watch, reason, storeId });
    await auditAsync({
      event: 'AUD-INV-004',
      area: 'INV',
      feature: 'PRD-INV-004',
      entity: 'UnpaidOrderWatch',
      entityId: saved.id,
      actor: customer?.email ?? null,
      storeId,
      after: { status: WATCH_STATE.Closed, dismissedWithReason: reason },
      note: 'unpaid-order flag dismissed',
    });
    return {
      ok: true, status: WATCH_STATE.Closed, dismissed: true, reason, orderCancelled: false,
    };
  }
  const out = await applyExpiryActionAsync({
    watch: { ...watch, expiryAction: 'Cancel' },
    order,
    storeId,
    gateways,
    actor: customer?.email ?? null,
  });
  return { ok: true, ...out, released: out.orderCancelled === true };
}

export const watchesAsync = ({ status = null, storeId = 1 } = {}) => watchRepo()
  .getAllAsync((w) => (status === null || w.status === status)
    && Number(w.storeId ?? storeId) === Number(storeId));

/**
 * AC-INV-004-03-07 and 02-02 (BR-INV-023): while INV-004 owns the unpaid-order timeout and the
 * reminders, the native 5.00 functions stay off, and a pack that switches them on fails
 * validation. PLT-003 asks this rule when it validates a pack.
 */
export function registerPackValidation() {
  return registerPackValidator({
    feature: 'PRD-INV-004',
    rule: 'BR-INV-023',
    name: 'the native unpaid-order functions stay off while INV-004 owns them',
    fn: async ({ pack = {}, storeId = 1 } = {}) => {
      const settings = pack.settings ?? {};
      const problems = [];
      // AC-INV-004-02-02 and 03-07 both begin "Given the INV-004 unpaid-order watch / reminder is
      // installed for a client": the rule bites only where INV-004 actually owns the function for
      // that client, which is where a payment window is configured for a payment method
      // (BR-INV-020). Where none is, INV-004 sends and cancels nothing, nobody can receive two
      // reminders, and PRD-PAY's BR-PAY-170 "unless the client pack states otherwise" stands.
      const windowsInPack = settings['inv.paymentwindows'];
      const windowsNow = await getSettingAsync('inv.paymentwindows', storeId);
      const configured = [windowsInPack, windowsNow]
        .some((w) => w && typeof w === 'object' && Object.keys(w).length > 0);
      if (!configured) return problems;
      if (settings['ordersettings.autocancelenabled'] === true) {
        problems.push({
          key: 'ordersettings.autocancelenabled',
          severity: 'refused',
          message: 'PRD-INV-004 owns the unpaid-order timeout for this client, so the native automatic cancellation stays off in every store.',
        });
      }
      if (settings['remindersettings.pendingordersenabled'] === true) {
        problems.push({
          key: 'remindersettings.pendingordersenabled',
          severity: 'refused',
          message: 'PRD-INV-004 owns the unpaid-order reminders for this client, so the native pending-order reminders stay off and a buyer never receives both.',
        });
      }
      return problems;
    },
  });
}

/** The cart check of INV-004 (IC-CHK-01) and the checkout action filter. */
export function registerHoldSeams() {
  registerProvider('IC-CHK-01', {
    area: 'INV',
    feature: 'PRD-INV-004',
    name: 'the stock other customers are holding (Inv.HeldByOthers)',
    replacesNativeWarnings: ['ShoppingCart.OutOfStock', 'ShoppingCart.QuantityExceedsStock'],
    fn: async (request) => cartHoldCheckAsync(request),
  });
  for (const action of ['CheckoutController.Index', 'CheckoutController.OnePageCheckout']) {
    registerActionFilter(action, {
      area: 'INV',
      feature: 'PRD-INV-004',
      name: 'a hold for every cart line that manages stock, renewed at checkout',
      refuses: false,
      fn: async ({ customer = null, cart = [], storeId = 1 }) => {
        const held = [];
        for (const line of cart) {
          // eslint-disable-next-line no-await-in-loop
          const out = await placeHoldAsync({
            productId: line.productId,
            customerId: customer?.id ?? line.customerId,
            quantity: line.quantity,
            source: 'checkout',
            storeId,
            system: true,
          });
          if (out.held) held.push({ productId: line.productId, expiresOnUtc: out.expiresOnUtc });
        }
        return { handled: false, held, source: 'checkout' };
      },
    });
  }
  // the consumers: a cart line makes a hold, an order converts them, a withdrawn listing enqueues
  subscribe('EntityInsertedEvent:ShoppingCartItem', {
    area: 'INV',
    feature: 'PRD-INV-004',
    name: 'a cart line takes a hold',
    fn: async ({ item, storeId = 1 }) => {
      await placeHoldAsync({
        productId: item.productId,
        customerId: item.customerId,
        quantity: item.quantity,
        source: 'cart',
        storeId,
        system: true,
      });
    },
  });
  subscribe('EntityUpdatedEvent:ShoppingCartItem', {
    area: 'INV',
    feature: 'PRD-INV-004',
    name: 'a changed cart line renews its hold',
    fn: async ({ item, storeId = 1 }) => {
      await placeHoldAsync({
        productId: item.productId,
        customerId: item.customerId,
        quantity: item.quantity,
        source: 'cart',
        storeId,
        system: true,
      });
    },
  });
  subscribe('OrderPlacedEvent', {
    area: 'INV',
    feature: 'PRD-INV-004',
    name: 'the holds of the order become Converted',
    fn: async ({ orderId, storeId = 1 }) => { await convertHoldsAsync({ orderId, storeId }); },
  });
  subscribe('Listing.Withdrawn', {
    area: 'INV',
    feature: 'PRD-INV-004',
    name: 'a withdrawn listing enqueues a hold release',
    fn: async ({ productId, reason = null, storeId = 1 }) => {
      await enqueueReleaseAsync({ productId, reason, storeId });
    },
  });
  subscribe('OrderPlacedEvent', {
    area: 'INV',
    feature: 'PRD-INV-004',
    name: 'the unpaid-order watch starts',
    fn: async ({ orderId, storeId = 1 }) => { await startWatchAsync({ orderId, storeId }); },
  });
  return true;
}
