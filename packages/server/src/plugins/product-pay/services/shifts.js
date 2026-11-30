// PAY-034 outlet receipt printing and cash-up: the 80 mm receipt a walk-in customer is given at
// a counter, and the shift the money is counted against at the end of the day.
//
// BR-PAY-140: a cash-up records expected and counted cash, and a closed shift cannot be edited.
// A difference that is not zero is flagged for finance and raises Pay.ShiftDifference.
//
// The feature is held by decision PH-INF (whether it stays in P1), so it is built as the PRD's
// Proposed option and labelled.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { resource, sendAsync } from '../../../core/messages.js';
import { getSettingAsync } from '../../../core/settings.js';

const shiftRepo = () => repository('OutletShift');

export const SHIFT_STATE = { Open: 'Open', Closed: 'Closed', Reviewed: 'Reviewed' };

/** AC-PAY-034: the feature is in P1 by inference, which is decision PH-INF. */
export const PHASE_HOLD = {
  feature: 'PRD-PAY-034',
  decision: 'PH-INF',
  label: 'Prototype default - decision PH-INF pending',
  note: 'outlet receipts and cash-up are placed in P1 by inference from the client hardware and FR-112 / FR-131',
};

/** The paper the counter prints on. 80 mm is what the client source names. */
export const RECEIPT_FORMAT = {
  widthMm: 80,
  lines: ['order', 'amount', 'method', 'reference', 'agent'],
  source: 'REQ-MPC-FR-112',
};

export async function openShiftAsync({
  outletId, staffId, staffName = null, storeId = 1,
}) {
  const existing = await openShiftForAsync({ outletId, staffId });
  if (existing) return { ok: true, shift: existing, alreadyOpen: true };
  const shift = await shiftRepo().insertAsync({
    outletId,
    staffId,
    staffName,
    openedOnUtc: new Date().toISOString(),
    closedOnUtc: null,
    expectedCash: 0,
    countedCash: null,
    difference: null,
    status: SHIFT_STATE.Open,
    storeId,
    owner: 'PRD-PAY-034',
  });
  return { ok: true, shift };
}

export async function openShiftForAsync({ outletId, staffId }) {
  return shiftRepo().getOneAsync((s) => s.status === SHIFT_STATE.Open
    && Number(s.outletId) === Number(outletId)
    && String(s.staffId) === String(staffId));
}

/** Adds the cash just taken to the staff member's open shift (AC-PAY-008-02-02). */
export async function addCashAsync({
  outletId, staffId, amount, orderNumber = null, storeId = 1,
}) {
  const shift = await openShiftForAsync({ outletId, staffId });
  if (!shift) {
    return {
      ok: false,
      noOpenShift: true,
      message: 'that staff member has no open shift at this outlet',
      owner: 'PRD-PAY-034',
    };
  }
  const saved = await shiftRepo().updateAsync({
    ...shift,
    expectedCash: Number((Number(shift.expectedCash ?? 0) + Number(amount)).toFixed(2)),
  });
  await repository('OutletShiftLine').insertAsync({
    shiftId: saved.id,
    orderNumber,
    amount: Number(amount),
    takenOnUtc: new Date().toISOString(),
    storeId,
  });
  return { ok: true, shift: saved, expectedCash: saved.expectedCash };
}

/**
 * AC-PAY-034-02-01 and 02-02: the cash-up. Expected cash comes from the shift's own cash
 * payments, counted cash from the drawer; the difference is recorded, the shift locks, and a
 * difference that is not zero is flagged for finance review and told through TRK-005.
 */
export async function closeShiftAsync({
  shiftId, countedCash, actor = 'agent', storeId = 1,
}) {
  const shift = await shiftRepo().getByIdAsync(Number(shiftId));
  if (!shift) return { ok: false, message: 'no such shift' };
  if (shift.status !== SHIFT_STATE.Open) {
    // BR-PAY-140: a closed shift cannot be edited
    return {
      ok: false,
      locked: true,
      message: `that shift is ${shift.status} and cannot be changed`,
      rule: 'BR-PAY-140',
    };
  }
  if (countedCash === undefined || countedCash === null || Number.isNaN(Number(countedCash))) {
    return { ok: false, message: 'enter the cash counted in the drawer' };
  }
  const lines = await shiftLinesAsync(shift.id);
  const expected = Number((lines.reduce((sum, l) => sum + Number(l.amount), 0)).toFixed(2));
  const difference = Number((Number(countedCash) - expected).toFixed(2));
  const saved = await shiftRepo().updateAsync({
    ...shift,
    expectedCash: expected,
    countedCash: Number(countedCash),
    difference,
    flaggedForReview: difference !== 0,
    closedOnUtc: new Date().toISOString(),
    closedBy: actor,
    status: SHIFT_STATE.Closed,
    locked: true,
  });
  await auditAsync({
    event: 'AUD-PAY-002',
    area: 'PAY',
    feature: 'PRD-PAY-034',
    entity: 'OutletShift',
    entityId: saved.id,
    actor,
    storeId,
    before: { status: SHIFT_STATE.Open },
    after: {
      expectedCash: saved.expectedCash, countedCash: saved.countedCash, difference, flaggedForReview: saved.flaggedForReview,
    },
    note: difference === 0 ? 'an outlet shift was closed and the drawer matched' : 'an outlet shift was closed with a difference',
  });
  if (difference !== 0) {
    await sendAsync({
      event: 'Pay.ShiftDifference',
      to: await getSettingAsync('pay.financenotificationemail', storeId, 'finance@example.com'),
      tokens: { shift: saved.id, difference },
      storeId,
    }).catch(() => {});
  }
  return {
    ok: true,
    shift: saved,
    expectedCash: expected,
    difference,
    locked: true,
    flaggedForReview: difference !== 0,
    messageKey: difference === 0 ? null : 'Pay.ShiftDifference',
    message: difference === 0 ? null : resource('Pay.ShiftDifference', { shift: saved.id, difference }),
    rule: 'BR-PAY-140',
    hold: PHASE_HOLD,
  };
}

/** A closed shift a member of finance has looked at. */
export async function reviewShiftAsync({
  shiftId, note = null, actor = 'finance', storeId = 1,
}) {
  const shift = await shiftRepo().getByIdAsync(Number(shiftId));
  if (!shift) return { ok: false, message: 'no such shift' };
  if (shift.status !== SHIFT_STATE.Closed) {
    return { ok: false, message: `a shift is reviewed once it is closed; this one is ${shift.status}` };
  }
  const saved = await shiftRepo().updateAsync({
    ...shift,
    status: SHIFT_STATE.Reviewed,
    reviewNote: note,
    reviewedBy: actor,
    reviewedOnUtc: new Date().toISOString(),
  });
  await auditAsync({
    event: 'AUD-PAY-002',
    area: 'PAY',
    feature: 'PRD-PAY-034',
    entity: 'OutletShift',
    entityId: saved.id,
    actor,
    actorRole: 'Finance',
    storeId,
    before: { status: SHIFT_STATE.Closed },
    after: { status: SHIFT_STATE.Reviewed, difference: saved.difference },
    note: note ?? 'the shift difference was reviewed',
  });
  return { ok: true, shift: saved };
}

export async function shiftsAsync({ outletId = null, status = null } = {}) {
  const rows = await shiftRepo().getAllAsync();
  return rows
    .filter((s) => (outletId === null ? true : Number(s.outletId) === Number(outletId)))
    .filter((s) => (status === null ? true : s.status === status))
    .slice()
    .reverse();
}

export async function shiftLinesAsync(shiftId) {
  return repository('OutletShiftLine').getAllAsync((l) => Number(l.shiftId) === Number(shiftId));
}

/* ================================ AC-PAY-034-01-01 the 80 mm receipt =================== */

/**
 * The receipt a counter prints for an order it took the payment for: the order, the amount, the
 * method, the payment reference and who served the customer. An assisted order (CHK-013) carries
 * the agent, so the receipt names them.
 */
export async function printReceiptAsync({
  orderNumber, outletId = null, staffId = null, staffName = null, reprint = false, storeId = 1,
}) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const { attemptsForOrderAsync } = await import('./transactions.js');
  const attempts = await attemptsForOrderAsync(order);
  const transaction = attempts[0] ?? null;
  const assisted = await repository('AssistedOrder')
    .getOneAsync((a) => a.orderNumber === order.orderNumber);
  const agentId = transaction?.agentId ?? assisted?.agentCustomerId ?? staffId ?? null;
  const agent = agentId ? await repository('Customer').getByIdAsync(Number(agentId)) : null;

  const receipt = await repository('PaymentReceipt').insertAsync({
    orderNumber: order.orderNumber,
    reference: transaction?.paymentReference ?? transaction?.providerRef ?? null,
    amount: order.total,
    currency: order.currency,
    method: order.paymentMethodSystemName,
    outletId: outletId ?? assisted?.outletId ?? null,
    outlet: assisted?.outlet ?? null,
    staffId: agentId,
    staffName: staffName
      ?? (agent ? `${agent.firstName} ${agent.lastName}`.trim() : null)
      ?? assisted?.agentEmail
      ?? null,
    widthMm: RECEIPT_FORMAT.widthMm,
    reprint: reprint === true,
    printedOnUtc: new Date().toISOString(),
    owner: 'PRD-PAY-034',
    storeId,
  });
  return {
    ok: true,
    receipt,
    widthMm: RECEIPT_FORMAT.widthMm,
    shows: {
      order: receipt.orderNumber,
      amount: receipt.amount,
      method: receipt.method,
      reference: receipt.reference,
      agent: receipt.staffName ?? receipt.staffId,
    },
    agentIdentityOnTransaction: transaction?.agentId ?? null,
    hold: PHASE_HOLD,
  };
}

/** The screen's own view: this outlet's shifts, their receipts and what is still open. */
export async function cashUpViewAsync({ outletId = null, storeId = 1 } = {}) {
  const shifts = await shiftsAsync({ outletId });
  const out = [];
  for (const shift of shifts) {
    const lines = await shiftLinesAsync(shift.id);
    out.push({
      ...shift,
      payments: lines.length,
      takenInPay: Number(lines.reduce((sum, l) => sum + Number(l.amount), 0).toFixed(2)),
    });
  }
  return {
    shifts: out,
    open: out.filter((s) => s.status === SHIFT_STATE.Open).length,
    flagged: out.filter((s) => s.flaggedForReview === true && s.status !== SHIFT_STATE.Reviewed).length,
    states: Object.values(SHIFT_STATE),
    receiptFormat: RECEIPT_FORMAT,
    hold: PHASE_HOLD,
    storeId,
  };
}
