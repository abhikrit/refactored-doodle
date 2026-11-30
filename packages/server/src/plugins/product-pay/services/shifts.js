// The outlet shift a cash payment is added to.
//
// PAY-034 owns outlet payments and the cash-up (its own batch): the shift entity, the expected
// and counted cash, the difference and the SM-PAY-06 states. What lives here is the part
// AC-PAY-008-02-02 and AC-PAY-008-02-03 need now: a cash payment taken at a counter is added to
// the open shift of the staff member who took it, and closed shifts are what outlet cash
// reconciles against.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';

const shiftRepo = () => repository('OutletShift');

export const SHIFT_STATE = { Open: 'Open', Closed: 'Closed', Reviewed: 'Reviewed' };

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

export async function closeShiftAsync({
  shiftId, countedCash, actor = 'agent', storeId = 1,
}) {
  const shift = await shiftRepo().getByIdAsync(Number(shiftId));
  if (!shift) return { ok: false, message: 'no such shift' };
  const difference = Number((Number(countedCash) - Number(shift.expectedCash ?? 0)).toFixed(2));
  const saved = await shiftRepo().updateAsync({
    ...shift,
    countedCash: Number(countedCash),
    difference,
    closedOnUtc: new Date().toISOString(),
    status: SHIFT_STATE.Closed,
  });
  await auditAsync({
    event: 'AUD-PAY-002',
    area: 'PAY',
    feature: 'PRD-PAY-034',
    entity: 'OutletShift',
    entityId: saved.id,
    actor,
    storeId,
    after: { expectedCash: saved.expectedCash, countedCash: saved.countedCash, difference },
    note: 'an outlet shift was closed',
  });
  return { ok: true, shift: saved, difference };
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
