// PAY-008 cash on delivery and cash at an outlet, with the cheques and payment slips finance
// matches by hand.
//
// BR-PAY-022: cash on delivery is available only if every item and every seller in the cart
// allow it and the delivery address is in an allowed area. The allowed areas, sellers and items
// are client values that neither source states, so each is a setting or a flag with no hidden
// default: COD is offered unless the client states a restriction, and the restriction is what
// the pack carries.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { markOrderAsPaidAsync } from '../../product-chk/services/order-processing.js';
import { attemptsForOrderAsync, transitionAsync, TX } from './transactions.js';
import { issueReferenceAsync, transactionByReferenceAsync } from './reference.js';
import { addCashAsync, shiftsAsync, shiftLinesAsync, SHIFT_STATE } from './shifts.js';

const txRepo = () => repository('PaymentTransaction');

export const COD_SYSTEM_NAME = 'Payments.CashOnDelivery';
export const OUTLET_SYSTEM_NAME = 'Payments.CashAtOutlet';

/** The client values that decide where cash on delivery is offered (section 10.2). */
export async function codRulesAsync({ storeId = 1 } = {}) {
  const areas = await getSettingAsync('pay.cod.allowedareas', storeId, null);
  const excludedAreas = await getSettingAsync('pay.cod.excludedareas', storeId, null);
  return {
    allowedAreas: areas ?? null,
    excludedAreas: excludedAreas ?? null,
    keys: ['pay.cod.allowedareas', 'pay.cod.excludedareas'],
    itemFlag: 'Product.codAllowed',
    sellerFlag: 'Vendor.codAllowed',
    notStatedInSource: areas === null && excludedAreas === null,
    note: 'no list of COD areas is stated in either source; COD is offered unless the client states a restriction',
    rule: 'BR-PAY-022',
  };
}

const areaOf = (address) => (address?.district ?? address?.stateProvince ?? address?.city ?? null);

/**
 * BR-PAY-022 for one cart. Returns why COD cannot be offered, so the payment step can say it.
 */
export async function codAvailabilityAsync({
  cart = [], address = null, storeId = 1,
}) {
  const rules = await codRulesAsync({ storeId });
  const lines = Array.isArray(cart) ? cart : (cart?.items ?? []);
  const refusals = [];

  for (const line of lines) {
    const product = line.product ?? (line.productId
      ? await repository('Product').getByIdAsync(Number(line.productId))
      : null);
    if (product && product.codAllowed === false) {
      refusals.push({ kind: 'item', name: product.name, reason: 'this item cannot be paid for in cash on delivery' });
      continue;
    }
    const vendorId = line.vendorId ?? product?.vendorId ?? null;
    const vendor = vendorId ? await repository('Vendor').getByIdAsync(Number(vendorId)) : null;
    if (vendor && vendor.codAllowed === false) {
      refusals.push({ kind: 'seller', name: vendor.name, reason: 'this seller does not accept cash on delivery' });
    }
  }

  const area = areaOf(address);
  if (Array.isArray(rules.excludedAreas) && area && rules.excludedAreas.includes(area)) {
    refusals.push({ kind: 'area', name: area, reason: 'cash on delivery is not offered in this area' });
  }
  if (Array.isArray(rules.allowedAreas) && rules.allowedAreas.length) {
    if (!area || !rules.allowedAreas.includes(area)) {
      refusals.push({
        kind: 'area',
        name: area ?? 'no delivery area',
        reason: 'cash on delivery is offered only in the areas the client lists',
      });
    }
  }

  return {
    available: refusals.length === 0,
    refusals,
    explanation: refusals.length
      ? refusals[0].reason
      : null,
    rules,
    rule: 'BR-PAY-022',
  };
}

/** The availability check PAY-001 runs for the COD method (AC-PAY-008-03-01). */
export async function codMethodAvailabilityAsync({
  systemName, cart = [], address = null, storeId = 1,
}) {
  if (systemName !== COD_SYSTEM_NAME) return { available: true };
  const verdict = await codAvailabilityAsync({ cart, address, storeId });
  return {
    available: verdict.available,
    reason: 'cod-rule',
    explanation: verdict.explanation,
    refusals: verdict.refusals,
    citation: 'BR-PAY-022',
  };
}

/* ======================================== AC-PAY-008-02-01 the outlet reference ======== */

/**
 * The secure reference a shopper takes to the counter (BR-PAY-020). It is issued on the payment
 * attempt, so two attempts of one order never share a reference.
 */
export async function issueOutletReferenceAsync({ orderNumber, storeId = 1 }) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const attempts = await attemptsForOrderAsync(order);
  const transaction = attempts[0] ?? null;
  if (!transaction) return { ok: false, message: 'this order has no payment attempt' };
  if (transaction.paymentReference?.startsWith('OC-')) {
    return {
      ok: true, reference: transaction.paymentReference, amount: order.total, currency: order.currency, reissued: false,
    };
  }
  const issued = await issueReferenceAsync({ transactionId: transaction.id, prefix: 'OC', storeId });
  return {
    ok: true,
    reference: issued.reference,
    amount: order.total,
    currency: order.currency,
    checkDigit: issued.checkDigit,
    payAt: 'any outlet of the client',
    rule: 'BR-PAY-020',
  };
}

/**
 * AC-PAY-008-02-02: the shopper presents the reference, staff take the cash and confirm; the
 * transaction becomes Successful, the order is marked paid through the order-processing host, a
 * receipt is printed and the amount is added to the staff member's open shift.
 */
export async function takeCashAtOutletAsync({
  reference, outletId, staffId, staffName = null, amount = null, actor = null, storeId = 1,
}) {
  const found = await transactionByReferenceAsync(reference);
  if (!found.ok) return { ok: false, ...found };
  const transaction = found.transaction;
  const order = transaction.orderId
    ? await repository('Order').getByIdAsync(Number(transaction.orderId))
    : await repository('Order').getOneAsync((o) => o.orderNumber === transaction.orderNumber);
  if (!order) return { ok: false, message: 'that reference has no order' };
  if (order.paymentStatus === 'Paid') {
    return { ok: false, alreadyPaid: true, message: 'that order has already been paid.' };
  }
  const taken = Number(amount ?? order.total);
  if (taken.toFixed(2) !== Number(order.total).toFixed(2)) {
    return {
      ok: false,
      amountDiffers: true,
      expected: order.total,
      taken,
      message: `the amount due is ${order.total}`,
    };
  }

  const moved = await transitionAsync({
    transactionId: transaction.id,
    to: TX.Successful,
    trigger: 'callback / status: success',
    reason: `cash taken at outlet ${outletId} against reference ${found.reference}`,
    actor: actor ?? staffName ?? String(staffId),
    storeId,
  });
  if (moved.ok !== true) return moved;

  const receipt = await repository('PaymentReceipt').insertAsync({
    orderNumber: order.orderNumber,
    reference: found.reference,
    amount: taken,
    currency: order.currency,
    outletId,
    staffId,
    staffName,
    printedOnUtc: new Date().toISOString(),
    owner: 'PRD-PAY-034',
    storeId,
  });
  const shift = await addCashAsync({
    outletId, staffId, amount: taken, orderNumber: order.orderNumber, storeId,
  });
  await auditAsync({
    event: 'AUD-PAY-002',
    area: 'PAY',
    feature: 'PRD-PAY-008',
    entity: 'PaymentTransaction',
    entityId: transaction.id,
    actor: actor ?? staffName ?? String(staffId),
    actorRole: 'Agent',
    storeId,
    after: { amount: taken, reference: found.reference, outletId },
    note: 'cash taken at an outlet against a payment reference',
  });
  return {
    ok: true,
    orderNumber: order.orderNumber,
    amount: taken,
    transactionStatus: TX.Successful,
    markedPaidThrough: moved.orders[0]?.through ?? 'IOrderProcessingService.MarkOrderAsPaidAsync',
    receipt,
    shift: shift.shift ?? null,
    shiftExpectedCash: shift.expectedCash ?? null,
    noOpenShift: shift.noOpenShift === true,
  };
}

/**
 * AC-PAY-008-02-03: the outlet cash taken reconciles against the closed shifts (PAY-014 runs the
 * reconciliation proper; PAY-034 owns the shifts).
 */
export async function reconcileOutletCashAsync({ outletId = null, storeId = 1 } = {}) {
  const closed = await shiftsAsync({ outletId, status: SHIFT_STATE.Closed });
  const runs = [];
  for (const shift of closed) {
    const lines = await shiftLinesAsync(shift.id);
    const takenInPay = Number(lines.reduce((sum, l) => sum + Number(l.amount), 0).toFixed(2));
    runs.push({
      shiftId: shift.id,
      outletId: shift.outletId,
      staffId: shift.staffId,
      payments: lines.length,
      takenInPay,
      expectedCash: Number(shift.expectedCash ?? 0),
      countedCash: shift.countedCash === null ? null : Number(shift.countedCash),
      difference: shift.difference === null ? null : Number(shift.difference),
      reconciles: takenInPay.toFixed(2) === Number(shift.expectedCash ?? 0).toFixed(2),
    });
  }
  return {
    ok: true,
    shifts: runs,
    allReconcile: runs.every((r) => r.reconciles),
    storeId,
    owners: { shifts: 'PRD-PAY-034', reconciliation: 'PRD-PAY-014' },
  };
}

/* ========================================= AC-PAY-008-01-01 / 01-02 cash on delivery === */

/** What the confirmation page shows for a COD order: nothing to pay now, cash on the doorstep. */
export async function codInstructionsAsync({ orderNumber }) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  return {
    ok: true,
    orderNumber: order.orderNumber,
    amount: order.total,
    currency: order.currency,
    paymentStatus: order.paymentStatus,
    payOn: 'delivery',
    instruction: 'Have the exact amount ready for the courier.',
  };
}

/**
 * AC-PAY-008-01-02: the courier collected the cash. The amount is the one recorded on the LOG-012
 * proof of delivery; the courier's remittance is reconciled in LOG-014, and PAY keeps no
 * remittance record of its own.
 */
export async function confirmCodCollectionAsync({
  orderNumber, proofOfDeliveryId = null, collectedAmount = null, actor = 'courier', storeId = 1,
}) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const pod = proofOfDeliveryId
    ? await repository('ProofOfDelivery').getByIdAsync(Number(proofOfDeliveryId))
    : await repository('ProofOfDelivery').getOneAsync((p) => p.orderNumber === orderNumber);
  const amount = collectedAmount ?? pod?.collectedCodAmount ?? null;
  if (amount === null || amount === undefined) {
    return {
      ok: false,
      message: 'the collected amount is the one on the LOG-012 proof of delivery, and none was recorded',
      source: 'LOG-012 ProofOfDelivery.CollectedCodAmount',
    };
  }
  if (Number(amount).toFixed(2) !== Number(order.total).toFixed(2)) {
    return {
      ok: false,
      amountDiffers: true,
      expected: order.total,
      collected: Number(amount),
      message: 'the collected amount does not match the order total',
    };
  }
  const attempts = await attemptsForOrderAsync(order);
  const transaction = attempts[0] ?? null;
  if (!transaction) return { ok: false, message: 'this order has no payment attempt' };
  const moved = await transitionAsync({
    transactionId: transaction.id,
    to: TX.Successful,
    trigger: 'callback / status: success',
    reason: 'the courier confirmed delivery with the cash collected',
    actor,
    storeId,
  });
  if (moved.ok !== true) return moved;
  return {
    ok: true,
    orderNumber: order.orderNumber,
    collectedAmount: Number(amount),
    amountSource: 'LOG-012 ProofOfDelivery.CollectedCodAmount',
    markedPaidThrough: moved.orders[0]?.through ?? 'IOrderProcessingService.MarkOrderAsPaidAsync',
    remittanceReconciledIn: 'LOG-014 CodRemittance',
    payKeepsNoRemittanceRecord: true,
  };
}

/* ====================================== AC-PAY-008-04-01 cheques and payment slips ===== */

/**
 * Finance records the reference and amount of a banker's cheque or payment slip against an order;
 * the transaction is matched and the intervention audited (AUD-PAY-002).
 */
export async function matchInstrumentAsync({
  orderNumber, instrument = 'cheque', reference, amount, actor = 'finance', storeId = 1,
}) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  if (!reference) return { ok: false, message: 'the instrument reference is needed' };
  if (Number(amount).toFixed(2) !== Number(order.total).toFixed(2)) {
    return {
      ok: false,
      amountDiffers: true,
      expected: order.total,
      given: Number(amount),
      message: 'the amount on the instrument does not match the order total',
    };
  }
  const attempts = await attemptsForOrderAsync(order);
  const transaction = attempts[0] ?? null;
  if (!transaction) return { ok: false, message: 'this order has no payment attempt' };
  const moved = await transitionAsync({
    transactionId: transaction.id,
    to: TX.Successful,
    trigger: 'callback / status: success',
    reason: `${instrument} ${reference} recorded by finance`,
    actor,
    storeId,
  });
  if (moved.ok !== true) return moved;
  await txRepo().updateAsync({
    ...(await txRepo().getByIdAsync(transaction.id)),
    instrument,
    instrumentReference: reference,
  });
  await auditAsync({
    event: 'AUD-PAY-002',
    area: 'PAY',
    feature: 'PRD-PAY-008',
    entity: 'PaymentTransaction',
    entityId: transaction.id,
    actor,
    actorRole: 'Finance',
    storeId,
    after: { instrument, reference, amount: Number(amount) },
    note: `a ${instrument} was matched to ${order.orderNumber}`,
  });
  return {
    ok: true,
    orderNumber: order.orderNumber,
    instrument,
    reference,
    amount: Number(amount),
    markedPaidThrough: moved.orders[0]?.through ?? 'IOrderProcessingService.MarkOrderAsPaidAsync',
    audited: 'AUD-PAY-002',
    localInstrumentsToConfirm: 'the instruments each client accepts are to be confirmed per client',
  };
}

/** The outlet screen's own list: references waiting to be paid at a counter. */
export async function awaitingCashAsync({ storeId = 1 } = {}) {
  const rows = await txRepo().getAllAsync((t) => t.status === TX.Pending
    && [OUTLET_SYSTEM_NAME, COD_SYSTEM_NAME].includes(t.methodSystemName ?? t.systemName)
    && Number(t.storeId ?? 1) === Number(storeId));
  const out = [];
  for (const t of rows) {
    const order = t.orderId
      ? await repository('Order').getByIdAsync(Number(t.orderId))
      : await repository('Order').getOneAsync((o) => o.orderNumber === t.orderNumber);
    out.push({
      transactionId: t.id,
      orderNumber: order?.orderNumber ?? t.orderNumber ?? null,
      customerName: order?.customerName ?? null,
      method: t.methodSystemName ?? t.systemName,
      reference: t.paymentReference ?? null,
      amount: t.amount,
      currency: t.currency,
      createdOnUtc: t.createdOnUtc,
    });
  }
  return out.reverse();
}

export async function receiptsAsync({ outletId = null } = {}) {
  const rows = await repository('PaymentReceipt').getAllAsync();
  return rows
    .filter((r) => (outletId === null ? true : Number(r.outletId) === Number(outletId)))
    .slice()
    .reverse();
}
