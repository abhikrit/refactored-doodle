// PRD-SVC-004 Deposits and advance payment for bookings (held by FG-06 and PO-REC-v8).
//
// PaymentStatus in 5.00.1 has no partly-paid state and an order total is paid in one payment, so
// BR-SVC-030: the deposit and the balance are SEPARATE orders linked by the booking, each paid in
// full natively; the booking is fully paid when the paid plan orders sum to the plan total.
// BR-SVC-031: at the confirm step the unit price of every booking line must equal the amount due
// under its plan, because an event consumer's exception is swallowed and the price handler may not
// have run. SVC never changes a payment status: that is IOrderProcessingService's.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource as localeResource } from '../../../core/messages.js';
import { providers } from '../../../core/providers.js';
import { getSettingAsync } from '../../../core/settings.js';
import { withLockAsync } from '../../../core/locker.js';
import { finalPriceAsync } from '../../product-cat/services/pricing.js';
import { sendEventAsync } from './notify.js';
import { featureEnabledAsync, featureOff } from './pricing.js';
import { POLICIES_MANAGE, denied } from './resources.js';
import {
  POLICY_TYPE, policyInForceAsync, savePolicyAsync, bookingLockKey, cancellationQuoteAsync,
  extensionAsync, HELD_LABEL,
} from './bookings.js';

const now = () => new Date().toISOString();
const planRepo = () => repository('BookingPaymentPlan');
const linkRepo = () => repository('BookingCartLink');
const bookingRepo = () => repository('Booking');
const slotRepo = () => repository('BookingSlot');
const orderRepo = () => repository('Order');
const itemRepo = () => repository('OrderItem');
const cartRepo = () => repository('ShoppingCartItem');
const productRepo = () => repository('Product');
const customerRepo = () => repository('Customer');

/** The plan types the PRD names. */
export const PLAN_TYPE = { Full: 'Full', Deposit: 'Deposit', NoUpfront: 'NoUpfront' };
/** SM-SVC-03. */
export const PLAN_STATE = {
  DepositDue: 'DepositDue',
  BalanceDue: 'BalanceDue',
  BalanceOverdue: 'BalanceOverdue',
  FullyPaid: 'FullyPaid',
  DepositRefunded: 'DepositRefunded',
  DepositForfeited: 'DepositForfeited',
  Cancelled: 'Cancelled',
};
/** The part of the plan a cart line pays for. */
export const PART = { Full: 'Full', Deposit: 'Deposit', Balance: 'Balance' };

/* ======================================================= the plan policy ================ */

/**
 * AC-SVC-004-01-01: a Deposit plan with a fixed or percentage deposit and a balance due point is
 * saved as a versioned policy, and a booking keeps the version in force when it was made.
 */
export async function savePaymentPlanAsync({
  productId, planType, depositAmount = null, depositPercent = null,
  balanceDuePoint = 'BeforeStart', overdueAction = null, effectiveFromUtc = null,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(POLICIES_MANAGE, customer)) return denied(POLICIES_MANAGE);
  if (!Object.values(PLAN_TYPE).includes(planType)) {
    return { ok: false, message: `${planType} is not a payment plan (Full, Deposit or NoUpfront)` };
  }
  if (planType === PLAN_TYPE.Deposit && depositAmount === null && depositPercent === null) {
    return { ok: false, message: 'a Deposit plan needs a fixed amount or a percentage' };
  }
  if (!['BeforeStart', 'AtCompletion'].includes(balanceDuePoint)) {
    return { ok: false, message: 'the balance is due before the start or at completion' };
  }
  return savePolicyAsync({
    productId,
    type: POLICY_TYPE.Deposit,
    values: {
      planType,
      depositAmount: depositAmount === null ? null : Number(depositAmount),
      depositPercent: depositPercent === null ? null : Number(depositPercent),
      balanceDuePoint,
      // AC-SVC-004-03-03: the overdue action is a setting whose default the PRD does not state
      overdueAction,
    },
    effectiveFromUtc,
    customer,
    storeId,
  });
}

/** The amount due now under a plan, and the balance that follows it. */
function shareOf(plan, fullUnitPrice) {
  const total = Number(fullUnitPrice);
  if (plan.planType === PLAN_TYPE.Full) return { dueNow: total, balance: 0 };
  if (plan.planType === PLAN_TYPE.NoUpfront) return { dueNow: 0, balance: total };
  const deposit = plan.depositAmount !== null && plan.depositAmount !== undefined
    ? Number(plan.depositAmount)
    : Number((total * (Number(plan.depositPercent ?? 0) / 100)).toFixed(2));
  const capped = Math.min(deposit, total);
  return { dueNow: capped, balance: Number((total - capped).toFixed(2)) };
}

export async function planForServiceAsync({ productId, at = null, storeId = 1 }) {
  const policy = await policyInForceAsync({
    productId, type: POLICY_TYPE.Deposit, at, storeId,
  });
  if (!policy) {
    return {
      planType: PLAN_TYPE.Full, policyId: null, version: null, stated: false,
    };
  }
  return {
    ...policy.values, policyId: policy.id, version: policy.version, stated: true,
  };
}

/* ======================================================= the cart line price ============ */

/**
 * AC-SVC-004-02-01: the SVC handler of GetShoppingCartItemUnitPriceEvent sets the line unit price
 * to the plan's share of the FULL unit price. The full price comes from
 * IShoppingCartService.GetUnitPriceAsync (the product overload), which runs IPriceCalculationService
 * - the single owner is CAT-042 under OVR-REG - so the CAT price precedence (BR-CAT-020) is kept
 * and SVC never computes a price of its own.
 */
export async function unitPriceForCartLineAsync({
  cartItemId = null, productId, part = PART.Deposit, fullUnitPrice = null,
  customer = null, storeId = 1,
}) {
  const plan = await planForServiceAsync({ productId, storeId });
  let full = fullUnitPrice;
  if (full === null) {
    // the full unit price is the one IShoppingCartService.GetUnitPriceAsync would return, which
    // runs IPriceCalculationService - CAT-042 is its single owner under OVR-REG - so SVC asks that
    // service and never prices a service itself (BR-CAT-020 price precedence)
    const product = await productRepo().getByIdAsync(Number(productId));
    if (!product) return { ok: false, message: 'no such product' };
    const priced = await finalPriceAsync({ product, customer, quantity: 1, storeId });
    full = priced.price === null ? Number(product.price ?? 0) : Number(priced.price);
  }
  const { dueNow, balance } = shareOf(plan, full);
  const unitPrice = part === PART.Balance ? balance : dueNow;
  if (cartItemId !== null) {
    const line = await cartRepo().getByIdAsync(Number(cartItemId));
    if (line) {
      await cartRepo().updateAsync({ ...line, unitPrice });
      const link = await linkRepo().getOneAsync((l) => Number(l.shoppingCartItemId) === Number(cartItemId));
      const row = {
        shoppingCartItemId: Number(cartItemId),
        bookingId: line.bookingId ?? null,
        part,
        expectedUnitPrice: unitPrice,
        storeId: Number(storeId),
      };
      if (link) await linkRepo().updateAsync({ ...link, ...row });
      else await linkRepo().insertAsync({ ...row, createdOnUtc: now() });
    }
  }
  return {
    ok: true,
    planType: plan.planType,
    policyVersion: plan.version ?? null,
    fullUnitPrice: Number(full),
    unitPrice,
    part,
    balance,
    handler: 'GetShoppingCartItemUnitPriceEvent (Misc.RFQ pattern)',
    priceOwner: 'PRD-CAT-042 (IPriceCalculationService, OVR-REG)',
    pricePrecedence: 'BR-CAT-020',
    held: { decision: 'FG-06', label: HELD_LABEL },
  };
}

/**
 * AC-SVC-004-02-02 (BR-SVC-031): the confirm-step check. A consumer exception is swallowed, so if
 * the handler never ran the line price will not match what the plan says is due; then the order is
 * not placed and Svc.PriceCheckFailed is shown.
 */
export async function confirmStepPriceCheckAsync({
  cartItemIds = [], customerId = null, sessionId = null, storeId = 1,
}) {
  const lines = cartItemIds.length > 0
    ? (await Promise.all(cartItemIds.map((id) => cartRepo().getByIdAsync(Number(id))))).filter(Boolean)
    : await cartRepo().getAllAsync((i) => (customerId !== null
      ? (Number(i.customerId ?? -1) === Number(customerId)
        || (i.sessionId === sessionId && (i.customerId ?? null) === null))
      : i.sessionId === sessionId));
  const checked = [];
  for (const line of lines) {
    // eslint-disable-next-line no-await-in-loop
    const link = await linkRepo().getOneAsync((l) => Number(l.shoppingCartItemId) === Number(line.id));
    if (!link) continue; // not a booking line, so the plan says nothing about it
    // eslint-disable-next-line no-await-in-loop
    const expected = await unitPriceForCartLineAsync({
      productId: line.productId, part: link.part, storeId,
    });
    const matches = Number(line.unitPrice ?? 0).toFixed(2) === Number(expected.unitPrice).toFixed(2);
    checked.push({
      cartItemId: line.id,
      part: link.part,
      lineUnitPrice: Number(line.unitPrice ?? 0),
      amountDueUnderPlan: Number(expected.unitPrice),
      matches,
    });
  }
  const mismatched = checked.filter((c) => c.matches !== true);
  if (mismatched.length > 0) {
    return {
      ok: false,
      refused: true,
      orderPlaced: false,
      messageKey: 'Svc.PriceCheckFailed',
      message: localeResource('Svc.PriceCheckFailed'),
      checked,
      mismatched,
      rule: 'BR-SVC-031',
      filter: 'CheckoutController.ConfirmOrder / OpcConfirmOrder',
      why: 'an event consumer exception is swallowed, so the price handler may not have run',
    };
  }
  return {
    ok: true, orderPlaced: true, checked, bookingLines: checked.length, rule: 'BR-SVC-031',
  };
}

/* ======================================================= the plan record ================ */

export const plansAsync = ({ bookingId = null, status = null } = {}) => planRepo()
  .getAllAsync((p) => (bookingId === null || Number(p.bookingId) === Number(bookingId))
    && (status === null || p.status === status));

export const planAsync = (bookingId) => planRepo()
  .getOneAsync((p) => Number(p.bookingId) === Number(bookingId));

/**
 * SM-SVC-03 first transitions: a booking with plan Full that is paid is FullyPaid; one with plan
 * Deposit or No payment upfront starts at DepositDue.
 * AC-SVC-004-02-03: with plan No payment upfront the line is priced zero, the native zero-total
 * order is placed with PaymentStatus Paid and no payment step, and the whole price is the balance.
 */
export async function openPlanAsync({
  bookingId, orderId = null, fullTotal = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-SVC-004', storeId)) return featureOff('PRD-SVC-004');
  const booking = await bookingRepo().getByIdAsync(Number(bookingId));
  if (!booking) return { ok: false, message: 'no such booking' };
  const existing = await planAsync(bookingId);
  if (existing) return { ok: true, plan: existing, alreadyOpen: true };
  const plan = await planForServiceAsync({ productId: booking.productId, storeId });
  const product = await productRepo().getByIdAsync(Number(booking.productId));
  const total = fullTotal === null ? Number(product?.price ?? 0) : Number(fullTotal);
  const { dueNow, balance } = shareOf(plan, total);
  const order = orderId === null ? null : await orderRepo().getByIdAsync(Number(orderId));
  const slot = await slotRepo().getByIdAsync(Number(booking.slotId));
  const duePoint = plan.balanceDuePoint === 'AtCompletion'
    ? null
    : (slot ? slot.start : null);

  let status = PLAN_STATE.DepositDue;
  if (plan.planType === PLAN_TYPE.Full) {
    status = order?.paymentStatus === 'Paid' ? PLAN_STATE.FullyPaid : PLAN_STATE.DepositDue;
  } else if (plan.planType === PLAN_TYPE.NoUpfront) {
    // the native zero-total order is Paid with no payment step, so the deposit part is done
    status = PLAN_STATE.BalanceDue;
  } else if (order?.paymentStatus === 'Paid') {
    status = PLAN_STATE.BalanceDue;
  }
  const saved = await planRepo().insertAsync({
    bookingId: Number(bookingId),
    planType: plan.planType,
    policyVersionId: plan.policyId ?? null,
    total,
    depositAmount: dueNow,
    balanceAmount: balance,
    balanceDuePoint: plan.balanceDuePoint ?? 'BeforeStart',
    balanceDueOnUtc: duePoint,
    overdueAction: plan.overdueAction ?? null,
    depositOrderId: orderId === null ? null : Number(orderId),
    balanceOrderId: null,
    status,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    plan: saved,
    stateModel: 'SM-SVC-03',
    // AC-SVC-004-02-03
    zeroTotalOrder: plan.planType === PLAN_TYPE.NoUpfront,
    linePricedZero: plan.planType === PLAN_TYPE.NoUpfront,
    noPaymentStep: plan.planType === PLAN_TYPE.NoUpfront,
    wholePriceIsBalance: plan.planType === PLAN_TYPE.NoUpfront,
    rule: 'BR-SVC-030',
    separateOrders: true,
    held: { decision: 'FG-06', label: HELD_LABEL },
  };
}

/** SM-SVC-03: order 1 Paid moves DepositDue to BalanceDue and stores the due point. */
export async function recordDepositPaidAsync({ bookingId, orderId, storeId = 1 }) {
  const plan = await planAsync(bookingId);
  if (!plan) return { ok: false, message: 'no payment plan for that booking' };
  if (plan.status !== PLAN_STATE.DepositDue) {
    return {
      ok: false, refused: true, from: plan.status, stateModel: 'SM-SVC-03', nothingChanged: true,
    };
  }
  return withLockAsync(bookingLockKey(bookingId), async () => {
    const next = Number(plan.balanceAmount) <= 0 ? PLAN_STATE.FullyPaid : PLAN_STATE.BalanceDue;
    const saved = await planRepo().updateAsync({
      ...plan, depositOrderId: Number(orderId), status: next,
    });
    const booking = await bookingRepo().getByIdAsync(Number(bookingId));
    const shopper = booking?.customerId
      ? await customerRepo().getByIdAsync(Number(booking.customerId)) : null;
    const product = await productRepo().getByIdAsync(Number(booking?.productId));
    const notification = next === PLAN_STATE.BalanceDue
      ? await sendEventAsync({
        code: 'Svc.Core.BalanceDue',
        to: shopper?.email ?? null,
        tokens: {
          Amount: String(plan.balanceAmount),
          Service: product?.name ?? '',
          Date: String(plan.balanceDueOnUtc ?? 'at completion'),
        },
        storeId,
        feature: 'PRD-SVC-004',
      })
      : null;
    return {
      ok: true, plan: saved, status: next, balanceDueOnUtc: saved.balanceDueOnUtc, notification,
    };
  });
}

/**
 * AC-SVC-004-03-01: Pay balance in My account builds a cart with one line for the service priced
 * at the balance (the same handler), the shopper pays it as order 2 and the plan records it; the
 * booking is fully paid when order 2 is Paid.
 */
export async function startBalancePaymentAsync({
  bookingId, customer = null, sessionId = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-SVC-004', storeId)) return featureOff('PRD-SVC-004');
  const plan = await planAsync(bookingId);
  if (!plan) return { ok: false, message: 'no payment plan for that booking' };
  if (![PLAN_STATE.BalanceDue, PLAN_STATE.BalanceOverdue].includes(plan.status)) {
    return {
      ok: false, refused: true, from: plan.status, stateModel: 'SM-SVC-03', nothingChanged: true,
    };
  }
  const booking = await bookingRepo().getByIdAsync(Number(bookingId));
  const line = await cartRepo().insertAsync({
    customerId: customer?.id ?? null,
    sessionId,
    productId: Number(booking.productId),
    quantity: 1,
    cartType: 1,
    shoppingCartTypeId: 1,
    bookingId: Number(bookingId),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  const priced = await unitPriceForCartLineAsync({
    cartItemId: line.id, productId: booking.productId, part: PART.Balance, storeId,
  });
  return {
    ok: true,
    cartItemId: line.id,
    unitPrice: priced.unitPrice,
    part: PART.Balance,
    handler: priced.handler,
    plan,
    nextStep: 'the shopper pays this cart as order 2',
    rule: 'BR-SVC-030',
  };
}

/** SM-SVC-03: the balance order Paid makes the plan FullyPaid when the paid orders sum to total. */
export async function recordBalancePaidAsync({
  bookingId, orderId, paidAtOutlet = false, assistedBy = null, storeId = 1,
}) {
  const plan = await planAsync(bookingId);
  if (!plan) return { ok: false, message: 'no payment plan for that booking' };
  if (![PLAN_STATE.BalanceDue, PLAN_STATE.BalanceOverdue].includes(plan.status)) {
    return {
      ok: false, refused: true, from: plan.status, stateModel: 'SM-SVC-03', nothingChanged: true,
    };
  }
  return withLockAsync(bookingLockKey(bookingId), async () => {
    const depositOrder = plan.depositOrderId
      ? await orderRepo().getByIdAsync(Number(plan.depositOrderId)) : null;
    const balanceOrder = await orderRepo().getByIdAsync(Number(orderId));
    const paidSum = [depositOrder, balanceOrder]
      .filter((o) => o && o.paymentStatus === 'Paid')
      .reduce((sum, o) => sum + Number(o.total ?? o.orderTotal ?? 0), 0);
    const fully = Number(paidSum.toFixed(2)) >= Number(plan.total);
    const saved = await planRepo().updateAsync({
      ...plan,
      balanceOrderId: Number(orderId),
      status: fully ? PLAN_STATE.FullyPaid : plan.status,
      paidAtOutlet: paidAtOutlet === true,
      assistedBy,
    });
    return {
      ok: true,
      plan: saved,
      status: saved.status,
      paidSum: Number(paidSum.toFixed(2)),
      planTotal: Number(plan.total),
      fullyPaid: fully,
      // AC-SVC-004-03-02
      paidAtOutlet: paidAtOutlet === true,
      assistedCheckout: paidAtOutlet === true ? 'PRD-CHK-013' : null,
      counterPayment: paidAtOutlet === true ? 'PRD-PAY-034' : null,
      rule: 'BR-SVC-030',
    };
  });
}

/* ======================================================= the overdue task =============== */

/**
 * AC-SVC-004-03-03: when the due point passes unpaid the plan becomes BalanceOverdue and the
 * action in the plan is applied - remind the shopper, or cancel the booking with the deposit
 * treated under the cancellation policy. The action is a client value with no stated default, so
 * with nothing configured the task reports the gap and changes nothing but the status.
 */
export async function runBalanceOverdueTaskAsync({ storeId = 1, at = null } = {}) {
  if (!await featureEnabledAsync('PRD-SVC-004', storeId)) return featureOff('PRD-SVC-004');
  const when = at ? new Date(at) : new Date();
  const due = await planRepo().getAllAsync((p) => p.status === PLAN_STATE.BalanceDue
    && p.balanceDueOnUtc !== null && new Date(p.balanceDueOnUtc) <= when);
  const configured = await getSettingAsync('servicessettings.balanceoverdueaction', storeId, null);
  const handled = [];
  for (const plan of due) {
    const action = plan.overdueAction ?? configured ?? null;
    // eslint-disable-next-line no-await-in-loop
    const saved = await planRepo().updateAsync({ ...plan, status: PLAN_STATE.BalanceOverdue });
    // eslint-disable-next-line no-await-in-loop
    const booking = await bookingRepo().getByIdAsync(Number(plan.bookingId));
    // eslint-disable-next-line no-await-in-loop
    const shopper = booking?.customerId
      ? await customerRepo().getByIdAsync(Number(booking.customerId)) : null;
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(booking?.productId));
    let applied = { action: null, notConfigured: true, setting: 'servicessettings.balanceoverdueaction' };
    if (action === 'remind') {
      // eslint-disable-next-line no-await-in-loop
      const notification = await sendEventAsync({
        code: 'Svc.Core.BalanceOverdue',
        to: shopper?.email ?? null,
        tokens: { Amount: String(plan.balanceAmount), Service: product?.name ?? '' },
        storeId,
        feature: 'PRD-SVC-004',
      });
      applied = { action: 'remind', notification };
    } else if (action === 'cancel') {
      // the deposit is treated under the cancellation policy (SVC-003)
      // eslint-disable-next-line no-await-in-loop
      const quote = await cancellationQuoteAsync({ bookingId: plan.bookingId, at: when, storeId });
      // eslint-disable-next-line no-await-in-loop
      const refunded = await settleDepositAsync({
        bookingId: plan.bookingId, refundableShare: quote.paid > 0 ? quote.refund / quote.paid : 0, reason: 'balance unpaid past its due point', storeId,
      });
      applied = { action: 'cancel', deposit: refunded, cancellationPolicy: quote.policyVersion };
    }
    handled.push({ planId: saved.id, bookingId: plan.bookingId, status: saved.status, applied });
  }
  return {
    ok: true, ran: true, overdue: handled.length, plans: handled,
  };
}

/**
 * AC-SVC-004-04-01: on cancellation the refundable share of the deposit (from the SVC-003
 * cancellation policy) is refunded through a RET-005 trigger with source DepositRefund and the
 * rest is kept. A part refund is DepositRefunded with the amount recorded; nothing refundable is
 * DepositForfeited.
 */
export async function settleDepositAsync({
  bookingId, refundableShare, reason = 'booking cancelled', storeId = 1,
}) {
  const plan = await planAsync(bookingId);
  if (!plan) return { ok: false, message: 'no payment plan for that booking' };
  const share = Math.max(0, Math.min(1, Number(refundableShare)));
  const amount = Number((Number(plan.depositAmount) * share).toFixed(2));
  const booking = await bookingRepo().getByIdAsync(Number(bookingId));
  const item = booking?.orderItemId ? await itemRepo().getByIdAsync(Number(booking.orderItemId)) : null;
  let refundTrigger = null;
  if (amount > 0) {
    const [ret] = providers('IC-RET-04');
    refundTrigger = ret?.fn
      ? await ret.fn({
        sourceModule: 'PRD-SVC-004',
        sourceType: 'DepositRefund',
        sourceId: plan.id,
        orderId: plan.depositOrderId,
        lines: [{ orderItemId: item?.id ?? null, amount }],
        amount,
        reason,
        storeId,
      })
      : { ok: false, message: 'RET-005 is not installed' };
  }
  const status = amount > 0 ? PLAN_STATE.DepositRefunded : PLAN_STATE.DepositForfeited;
  const saved = await planRepo().updateAsync({
    ...plan, status, depositRefundAmount: amount, depositKeptAmount: Number((Number(plan.depositAmount) - amount).toFixed(2)),
  });
  await auditAsync({
    event: 'AUD-SVC-002',
    area: 'SVC',
    feature: 'PRD-SVC-004',
    entity: 'BookingPaymentPlan',
    entityId: saved.id,
    storeId,
    before: { status: plan.status },
    after: { status, refunded: amount, kept: saved.depositKeptAmount, reason },
  });
  return {
    ok: true,
    plan: saved,
    status,
    refunded: amount,
    kept: saved.depositKeptAmount,
    refundTrigger,
    refundSource: 'DepositRefund',
    refundOwner: 'PRD-RET-005',
    neverCallsPay016: true,
    rule: 'BR-SVC-021',
    held: { decision: 'FG-06', label: HELD_LABEL },
  };
}

/** SM-SVC-03: order 1 cancelled unpaid releases the booking capacity. */
export async function cancelUnpaidPlanAsync({ bookingId, storeId = 1 }) {
  const plan = await planAsync(bookingId);
  if (!plan) return { ok: false, message: 'no payment plan for that booking' };
  if (plan.status !== PLAN_STATE.DepositDue) {
    return {
      ok: false, refused: true, from: plan.status, stateModel: 'SM-SVC-03', nothingChanged: true,
    };
  }
  const saved = await planRepo().updateAsync({ ...plan, status: PLAN_STATE.Cancelled });
  const [cat] = providers('IC-CAT-07');
  const released = cat?.fn
    ? await cat.fn({ operation: 'Release', bookingId: Number(bookingId), reason: 'the deposit order was cancelled unpaid' })
    : { ok: false, message: 'CAT-027 is not installed' };
  return {
    ok: true, plan: saved, status: PLAN_STATE.Cancelled, capacityReleased: released, releasedThrough: 'IC-CAT-07 Release',
  };
}

/** AC-SVC-004-04-01 reported for the admin screen: what is outstanding (section 14.1). */
export async function outstandingAsync({ storeId = 1 } = {}) {
  const plans = await planRepo().getAllAsync((p) => Number(p.storeId ?? 1) === Number(storeId));
  const rows = [];
  for (const plan of plans) {
    // eslint-disable-next-line no-await-in-loop
    const booking = await bookingRepo().getByIdAsync(Number(plan.bookingId));
    // eslint-disable-next-line no-await-in-loop
    const product = await productRepo().getByIdAsync(Number(booking?.productId));
    rows.push({
      planId: plan.id,
      bookingId: plan.bookingId,
      service: product?.name ?? null,
      planType: plan.planType,
      total: Number(plan.total),
      deposit: Number(plan.depositAmount),
      balance: Number(plan.balanceAmount),
      status: plan.status,
      balanceDueOnUtc: plan.balanceDueOnUtc,
      outstanding: [PLAN_STATE.BalanceDue, PLAN_STATE.BalanceOverdue].includes(plan.status)
        ? Number(plan.balanceAmount) : 0,
    });
  }
  return {
    ok: true,
    rows,
    depositsTaken: rows.reduce((s, r) => s + (r.status === PLAN_STATE.DepositDue ? 0 : r.deposit), 0),
    balancesOutstanding: rows.reduce((s, r) => s + r.outstanding, 0),
    report: 'Deposits and balances outstanding',
  };
}
