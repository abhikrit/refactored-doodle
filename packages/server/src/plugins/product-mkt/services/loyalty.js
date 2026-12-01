// PRD-MKT-003 reward points and PRD-MKT-004 gift cards and vouchers.
//
// Both are native in 5.00.1: RewardPointsSettings and RewardPointsHistory, and Product.IsGiftCard
// with GiftCard and GiftCardUsageHistory. What is built here is the native behaviour those
// criteria describe, so the prototype can demonstrate it; MKT adds no rule of its own beyond
// BR-MKT-002 (every redemption is recorded and every change audited).
// GC-CONC: the native placement lock is per customer, so a gift card code shared between
// customers can be over-redeemed; no participant is specified for gift cards.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { sendAsync } from '../../../core/messages.js';

const now = () => new Date().toISOString();
const round = (n) => Number(Number(n ?? 0).toFixed(2));
const pointsRepo = () => repository('RewardPointsHistory');
const giftCardRepo = () => repository('GiftCard');
const giftUsageRepo = () => repository('GiftCardUsageHistory');
const orderRepo = () => repository('Order');

export const GIFT_CARDS_VIEW = 'Orders.GiftCardsView';
export const GIFT_CARDS_EDIT = 'Orders.GiftCardsCreateEditDelete';

export const GIFT_CARD_TYPE = { Virtual: 'Virtual', Physical: 'Physical' };

export const GC_CONC_NOTE = 'decision GC-CONC: the native placement lock is per customer, so a shared gift card code can be over-redeemed; no placement participant is specified for gift cards';

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ===================================== PRD-MKT-003 reward points ======================= */

export async function rewardPointsSettingsAsync({ storeId = 1 } = {}) {
  const keys = [
    'rewardpointssettings.enabled',
    'rewardpointssettings.exchangerate',
    'rewardpointssettings.pointsforpurchases_amount',
    'rewardpointssettings.pointsforpurchases_points',
    'rewardpointssettings.purchasespointsvalidity',
    'rewardpointssettings.minimumrewardpointstouse',
    'rewardpointssettings.maximumrewardpointstouseperorder',
    'rewardpointssettings.maximumredeemedrate',
    'rewardpointssettings.minordertotaltoawardpoints',
    'rewardpointssettings.activationdelay',
  ];
  const out = {};
  const notStated = [];
  for (const key of keys) {
    const value = await getSettingAsync(key, storeId);
    out[key.split('.')[1]] = value === undefined ? null : value;
    if (value === undefined || value === null) notStated.push(key);
  }
  return { ...out, notStatedInSource: notStated };
}

/**
 * AC-MKT-003-01-01: points are awarded when the order becomes Complete, valid until the date the
 * validity gives and usable after the activation delay. The native OrderProcessingService awards
 * them; this is that behaviour.
 */
export async function awardPointsAsync({
  orderId, storeId = 1, at = new Date(),
}) {
  const settings = await rewardPointsSettingsAsync({ storeId });
  if (settings.enabled !== true) return { awarded: false, reason: 'the reward points programme is off' };
  const order = await orderRepo().getByIdAsync(orderId);
  if (!order) return { awarded: false, reason: 'no such order' };
  if (order.orderStatus !== 'Complete') {
    return { awarded: false, reason: `points are awarded when the order is Complete; it is ${order.orderStatus}` };
  }
  const minimum = settings.minordertotaltoawardpoints;
  if (minimum !== null && Number(order.total) < Number(minimum)) {
    return { awarded: false, reason: `the order total is below the minimum of ${minimum}` };
  }
  const already = await pointsRepo().getOneAsync((h) => Number(h.usedWithOrderId) === Number(order.id)
    && Number(h.points) > 0);
  if (already) return { awarded: false, alreadyAwarded: true, history: already };
  const perAmount = Number(settings.pointsforpurchases_amount ?? 0);
  const perPoints = Number(settings.pointsforpurchases_points ?? 0);
  if (!perAmount || !perPoints) {
    return {
      awarded: false,
      reason: 'the earning rate is not configured',
      notStatedInSource: ['rewardpointssettings.pointsforpurchases_amount', 'rewardpointssettings.pointsforpurchases_points'],
    };
  }
  const points = Math.floor(Number(order.total) / perAmount) * perPoints;
  if (points <= 0) return { awarded: false, reason: 'the order total earns no whole point' };
  const validityDays = settings.purchasespointsvalidity;
  const delayHours = Number(settings.activationdelay ?? 0);
  const row = await pointsRepo().insertAsync({
    customerId: order.customerId,
    storeId: Number(storeId),
    points,
    message: `Earned for order ${order.orderNumber}`,
    usedWithOrderId: order.id,
    usedAmount: 0,
    createdOnUtc: now(),
    endDateUtc: validityDays === null || validityDays === undefined
      ? null
      : new Date(at.getTime() + Number(validityDays) * 86400000).toISOString(),
    usableFromUtc: new Date(at.getTime() + delayHours * 3600000).toISOString(),
    validPoints: points,
  });
  return {
    awarded: true, points, history: row, through: 'IRewardPointService.AddRewardPointsHistoryEntryAsync',
  };
}

/** AC-MKT-003-01-02: the native ReduceRewardPointsAsync when the order is cancelled. */
export async function reducePointsAsync({ orderId, storeId = 1 }) {
  const order = await orderRepo().getByIdAsync(orderId);
  if (!order) return { reduced: false, reason: 'no such order' };
  const awarded = await pointsRepo().getOneAsync((h) => Number(h.usedWithOrderId) === Number(order.id)
    && Number(h.points) > 0);
  if (!awarded) return { reduced: false, reason: 'no points were awarded for that order' };
  const row = await pointsRepo().insertAsync({
    customerId: order.customerId,
    storeId: Number(storeId),
    points: -Number(awarded.points),
    message: `Reduced because order ${order.orderNumber} was cancelled`,
    usedWithOrderId: order.id,
    usedAmount: 0,
    createdOnUtc: now(),
    endDateUtc: null,
    validPoints: 0,
  });
  return {
    reduced: true, points: -Number(awarded.points), history: row, through: 'IRewardPointService.ReduceRewardPointsAsync',
  };
}

/** AC-MKT-003-01-04: the usable balance - points past their end date do not count. */
export async function pointsBalanceAsync({ customerId, storeId = 1, at = new Date() }) {
  const rows = await pointsRepo().getAllAsync((h) => Number(h.customerId) === Number(customerId)
    && Number(h.storeId) === Number(storeId));
  let usable = 0;
  let expired = 0;
  for (const row of rows) {
    const past = row.endDateUtc && new Date(row.endDateUtc) <= at;
    const notYet = row.usableFromUtc && new Date(row.usableFromUtc) > at;
    if (past) { expired += Math.max(Number(row.points), 0); continue; }
    if (notYet) continue;
    usable += Number(row.points);
  }
  return {
    balance: usable,
    expired,
    history: rows.slice().sort((a, b) => String(b.createdOnUtc).localeCompare(String(a.createdOnUtc))),
  };
}

/**
 * AC-MKT-003-01-03: points up to the per-order maximum and within the maximum redeemed rate are
 * applied at the exchange rate as an amount off the order total.
 */
export async function redeemPointsAsync({
  customerId, orderTotal, points = null, storeId = 1, at = new Date(),
}) {
  const settings = await rewardPointsSettingsAsync({ storeId });
  if (settings.enabled !== true) return { ok: false, reason: 'the reward points programme is off' };
  const { balance } = await pointsBalanceAsync({ customerId, storeId, at });
  const minimum = Number(settings.minimumrewardpointstouse ?? 0);
  if (balance < minimum) {
    return {
      ok: false, applied: 0, balance, reason: `the balance is below the minimum of ${minimum}`,
    };
  }
  const exchangeRate = Number(settings.exchangerate ?? 0);
  if (!exchangeRate) {
    return {
      ok: false, reason: 'the exchange rate is not configured', notStatedInSource: ['rewardpointssettings.exchangerate'],
    };
  }
  let wanted = points === null ? balance : Math.min(Number(points), balance);
  const perOrder = settings.maximumrewardpointstouseperorder;
  if (perOrder !== null && perOrder !== undefined) wanted = Math.min(wanted, Number(perOrder));
  const rate = settings.maximumredeemedrate;
  let amount = round(wanted * exchangeRate);
  if (rate !== null && rate !== undefined) {
    const cap = round(Number(orderTotal) * (Number(rate) / 100));
    if (amount > cap) {
      amount = cap;
      wanted = Math.floor(cap / exchangeRate);
    }
  }
  if (amount > Number(orderTotal)) {
    amount = round(orderTotal);
    wanted = Math.floor(amount / exchangeRate);
  }
  return {
    ok: true,
    points: wanted,
    amount,
    balance,
    exchangeRate,
    maximumPerOrder: perOrder ?? null,
    maximumRedeemedRate: rate ?? null,
  };
}

export async function usePointsAsync({
  customerId, orderId, points, amount, storeId = 1,
}) {
  const row = await pointsRepo().insertAsync({
    customerId: Number(customerId),
    storeId: Number(storeId),
    points: -Math.abs(Number(points)),
    usedAmount: round(amount),
    message: `Used with order ${orderId}`,
    usedWithOrderId: orderId,
    createdOnUtc: now(),
    endDateUtc: null,
    validPoints: 0,
  });
  return { ok: true, history: row };
}

/** AC-MKT-003-01-05: what My account shows. */
export async function myPointsAsync({ customer, storeId = 1 }) {
  const settings = await rewardPointsSettingsAsync({ storeId });
  if (settings.enabled !== true) {
    return { shown: false, reason: 'the reward points programme is off for this store' };
  }
  const { balance, history } = await pointsBalanceAsync({ customerId: customer?.id, storeId });
  return {
    shown: true,
    balance,
    history: history.map((h) => ({
      points: h.points,
      message: h.message,
      createdOnUtc: h.createdOnUtc,
      endDateUtc: h.endDateUtc,
    })),
  };
}

/** AC-MKT-003-02-01: a settings change applies to new awards only, and is audited. */
export async function saveRewardPointsSettingsAsync({
  values = {}, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync('Configuration.ManageSettings', customer)) {
    return denied('Configuration.ManageSettings');
  }
  const { saveSettingAsync } = await import('../../../core/settings.js');
  const before = await rewardPointsSettingsAsync({ storeId });
  const changed = {};
  for (const [key, value] of Object.entries(values)) {
    if (!key.startsWith('rewardpointssettings.')) {
      return { ok: false, refused: true, message: `${key} is not a reward points setting` };
    }
    await saveSettingAsync(key, value, storeId);
    changed[key] = value;
  }
  const after = await rewardPointsSettingsAsync({ storeId });
  await auditAsync({
    event: 'AUD-MKT-002',
    area: 'MKT',
    feature: 'PRD-MKT-003',
    entity: 'Setting',
    entityId: 'rewardpointssettings',
    actor: customer?.email ?? null,
    storeId,
    before: { exchangeRate: before.exchangerate, pointsForPurchasesPoints: before.pointsforpurchases_points },
    after: { exchangeRate: after.exchangerate, pointsForPurchasesPoints: after.pointsforpurchases_points },
    note: 'reward points settings changed',
  });
  return {
    ok: true, changed, existingHistoryUnchanged: true, audit: 'AUD-MKT-002',
  };
}

/* ================================== PRD-MKT-004 gift cards ============================ */

const couponCode = () => `GC-${Math.random().toString(36).slice(2, 8).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

/**
 * AC-MKT-004-01-01 and 01-02: one GiftCard per unit of a gift-card product, activated when the
 * order is Complete (or the shipment is sent for a physical card) if the setting says so, else by
 * staff; the recipient receives GiftCard.Notification.
 */
export async function issueForOrderAsync({
  orderId, storeId = 1,
}) {
  const order = await orderRepo().getByIdAsync(orderId);
  if (!order) return { ok: false, message: 'no such order' };
  const items = await repository('OrderItem').getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const issued = [];
  for (const item of items) {
    const product = item.productId ? await repository('Product').getByIdAsync(item.productId) : null;
    if (!product || product.isGiftCard !== true) continue;
    const already = await giftCardRepo().getAllAsync((g) => Number(g.purchasedWithOrderItemId) === Number(item.id));
    if (already.length) { issued.push(...already); continue; }
    for (let unit = 0; unit < Number(item.quantity ?? 1); unit += 1) {
      issued.push(await giftCardRepo().insertAsync({
        giftCardType: product.giftCardType ?? GIFT_CARD_TYPE.Virtual,
        purchasedWithOrderItemId: item.id,
        orderId: order.id,
        amount: round(item.unitPrice ?? product.price ?? 0),
        isGiftCardActivated: false,
        giftCardCouponCode: couponCode(),
        recipientName: item.recipientName ?? order.recipientName ?? null,
        recipientEmail: item.recipientEmail ?? order.customerEmail ?? null,
        senderName: order.customerName ?? null,
        message: item.giftCardMessage ?? null,
        createdOnUtc: now(),
        storeId: Number(storeId),
      }));
    }
  }
  return {
    ok: true, issued, onePerUnit: true, activated: false,
  };
}

export async function activateForOrderAsync({
  orderId, trigger = 'order Complete', storeId = 1, customer = null,
}) {
  const setting = await getSettingAsync('ordersettings.activategiftcardsaftercompletingorder', storeId);
  const cards = await giftCardRepo().getAllAsync((g) => Number(g.orderId) === Number(orderId));
  if (!cards.length) return { ok: true, activated: [], reason: 'that order carries no gift card' };
  if (setting !== true && customer === null) {
    return {
      ok: true,
      activated: [],
      bySetting: false,
      setting: 'ordersettings.activategiftcardsaftercompletingorder',
      message: 'the cards wait for staff to activate them',
    };
  }
  const activated = [];
  for (const card of cards) {
    if (card.isGiftCardActivated === true) continue;
    const saved = await giftCardRepo().updateAsync({
      ...card, isGiftCardActivated: true, activatedOnUtc: now(), activatedBy: customer?.email ?? 'system',
    });
    activated.push(saved);
    if (saved.recipientEmail) {
      await sendAsync({
        event: 'GiftCard.Notification',
        to: [saved.recipientEmail],
        tokens: {
          code: saved.giftCardCouponCode, amount: saved.amount, sender: saved.senderName ?? '',
        },
        storeId,
        feature: 'PRD-MKT-004',
      }).catch(() => null);
    }
  }
  return {
    ok: true, activated, trigger, bySetting: setting === true, template: 'GiftCard.Notification',
  };
}

/** AC-MKT-004-03-01: a voucher staff issue by hand. */
export async function saveGiftCardAsync({
  id = null, amount, giftCardCouponCode = null, recipientEmail = null, recipientName = null,
  giftCardType = GIFT_CARD_TYPE.Virtual, isGiftCardActivated = false, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(GIFT_CARDS_EDIT, customer)) return denied(GIFT_CARDS_EDIT);
  const existing = id === null ? null : await giftCardRepo().getByIdAsync(id);
  const row = {
    giftCardType,
    amount: round(amount),
    giftCardCouponCode: giftCardCouponCode ?? existing?.giftCardCouponCode ?? couponCode(),
    recipientEmail,
    recipientName,
    isGiftCardActivated: isGiftCardActivated === true,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await giftCardRepo().updateAsync({ ...existing, ...row })
    : await giftCardRepo().insertAsync({ ...row, createdOnUtc: now() });
  await auditAsync({
    event: 'AUD-MKT-001',
    area: 'MKT',
    feature: 'PRD-MKT-004',
    entity: 'GiftCard',
    entityId: saved.id,
    actor: customer?.email ?? null,
    storeId,
    before: existing ? { amount: existing.amount, isGiftCardActivated: existing.isGiftCardActivated } : null,
    after: { amount: saved.amount, isGiftCardActivated: saved.isGiftCardActivated },
    note: existing ? 'gift card changed' : 'gift card issued',
  });
  return { ok: true, giftCard: saved, audit: 'AUD-MKT-001' };
}

export async function giftCardsAsync({ customer = null, storeId = null } = {}) {
  if (customer !== null && !await authorizeAsync(GIFT_CARDS_VIEW, customer)) return denied(GIFT_CARDS_VIEW);
  const cards = await giftCardRepo().getAllAsync((g) => (storeId === null
    ? true
    : Number(g.storeId) === Number(storeId)));
  const out = [];
  for (const card of cards) {
    const uses = await giftUsageRepo().getAllAsync((u) => Number(u.giftCardId) === Number(card.id));
    out.push({
      ...card,
      used: round(uses.reduce((sum, u) => sum + Number(u.usedValue ?? 0), 0)),
      remaining: round(Number(card.amount) - uses.reduce((sum, u) => sum + Number(u.usedValue ?? 0), 0)),
      usageHistory: uses,
    });
  }
  return out;
}

/** The remaining amount of a card (native GetGiftCardRemainingAmountAsync). */
export async function remainingAmountAsync(giftCardId) {
  const card = await giftCardRepo().getByIdAsync(giftCardId);
  if (!card) return 0;
  const uses = await giftUsageRepo().getAllAsync((u) => Number(u.giftCardId) === Number(card.id));
  return round(Number(card.amount) - uses.reduce((sum, u) => sum + Number(u.usedValue ?? 0), 0));
}

/**
 * AC-MKT-004-02-01 and 02-02: the gift card box. An inactive card or one with nothing left is not
 * applied and the native message is shown (GiftCardService.IsGiftCardValidAsync).
 */
export async function applyGiftCardAsync({
  sessionId, code, orderTotal = 0, storeId = 1,
}) {
  const shown = await getSettingAsync('shoppingcartsettings.showgiftcardbox', storeId);
  if (shown === false) {
    return {
      ok: false, refused: true, message: 'the gift card box is not shown for this client', setting: 'shoppingcartsettings.showgiftcardbox',
    };
  }
  const nativeMessage = 'ShoppingCart.Code.WrongGiftCard';
  const card = await giftCardRepo().getOneAsync((g) => String(g.giftCardCouponCode ?? '').toLowerCase()
    === String(code ?? '').toLowerCase());
  if (!card) {
    return {
      ok: false, applied: false, messageKey: nativeMessage, message: 'The entered gift card code is invalid', reason: 'unknown',
    };
  }
  if (card.isGiftCardActivated !== true) {
    return {
      ok: false, applied: false, messageKey: nativeMessage, message: 'The entered gift card code is invalid', reason: 'not activated',
    };
  }
  const remaining = await remainingAmountAsync(card.id);
  if (remaining <= 0) {
    return {
      ok: false, applied: false, messageKey: nativeMessage, message: 'The entered gift card code is invalid', reason: 'nothing remains on it',
    };
  }
  const held = await repository('CartGiftCard').getOneAsync((c) => c.sessionId === sessionId
    && Number(c.giftCardId) === Number(card.id));
  if (!held) {
    await repository('CartGiftCard').insertAsync({
      sessionId, giftCardId: card.id, code: card.giftCardCouponCode, createdOnUtc: now(), storeId: Number(storeId),
    });
  }
  return {
    ok: true,
    applied: true,
    deducted: round(Math.min(remaining, Number(orderTotal))),
    remainingOnCard: remaining,
    concurrency: GC_CONC_NOTE,
  };
}

/** The usage row the placement writes (BR-MKT-002). */
export async function recordGiftCardUseAsync({
  giftCardId, orderId, usedValue, storeId = 1,
}) {
  return giftUsageRepo().insertAsync({
    giftCardId: Number(giftCardId),
    orderId: Number(orderId),
    usedValue: round(usedValue),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
}

/**
 * AC-MKT-004-02-03: with DeleteGiftCardUsageHistory on, cancelling the order deletes the usage
 * row and the amount is available again.
 */
export async function cancelGiftCardUseAsync({ orderId, storeId = 1 }) {
  const setting = await getSettingAsync('ordersettings.deletegiftcardusagehistory', storeId);
  const uses = await giftUsageRepo().getAllAsync((u) => Number(u.orderId) === Number(orderId));
  if (setting !== true) {
    return {
      ok: true,
      deleted: 0,
      bySetting: false,
      setting: 'ordersettings.deletegiftcardusagehistory',
      message: 'the usage history is kept, so the amount stays used',
    };
  }
  const freed = [];
  for (const use of uses) {
    freed.push({ giftCardId: use.giftCardId, amount: use.usedValue });
    await giftUsageRepo().deleteAsync(use.id);
  }
  return {
    ok: true, deleted: freed.length, freed, bySetting: true,
  };
}

/** The gift card usage report of section 14.1. */
export async function giftCardReportAsync({ customer = null } = {}) {
  if (customer !== null && !await authorizeAsync(GIFT_CARDS_VIEW, customer)) return denied(GIFT_CARDS_VIEW);
  const cards = await giftCardsAsync({});
  return {
    ok: true,
    report: 'Gift card usage',
    rows: cards.map((c) => ({
      code: c.giftCardCouponCode,
      amount: c.amount,
      used: c.used,
      remaining: c.remaining,
      activated: c.isGiftCardActivated === true,
      orders: (c.usageHistory ?? []).map((u) => ({ orderId: u.orderId, usedValue: u.usedValue })),
    })),
  };
}
