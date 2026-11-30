// PAY-017 chargebacks: a card payment a shopper disputed with their bank, tracked from the day
// the gateway reports it to the day it is won or lost (SM-PAY-05).
//
// A lost case is money going back: the transaction becomes Reversed and the order is refunded
// offline, in full or by the chargeback amount, through the order-processing host (BR-PAY-010).
// A won case changes no payment status at all.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { resource, sendAsync } from '../../../core/messages.js';
import { transitionAsync, ordersOfAsync, TX } from './transactions.js';

const caseRepo = () => repository('Chargeback');

/** SM-PAY-05. */
export const CHARGEBACK_STATE = { Open: 'Open', Won: 'Won', Lost: 'Lost' };

export const SM_PAY_05 = [
  { from: null, trigger: 'gateway reports a chargeback, or staff record one', to: CHARGEBACK_STATE.Open, action: 'case linked to the payment and the order' },
  { from: CHARGEBACK_STATE.Open, trigger: 'outcome recorded: won', to: CHARGEBACK_STATE.Won, action: 'case closed' },
  { from: CHARGEBACK_STATE.Open, trigger: 'outcome recorded: lost', to: CHARGEBACK_STATE.Lost, action: 'transaction Reversed' },
];

const money = (value) => Number(Number(value ?? 0).toFixed(2));

/**
 * The lead time before the response deadline at which finance is told. A client value that
 * neither source states, so the key has no default.
 */
export async function leadTimeAsync(storeId = 1) {
  const days = await getSettingAsync('pay.chargeback.leadtimedays', storeId, null);
  return {
    leadTimeDays: days === null ? null : Number(days),
    key: 'pay.chargeback.leadtimedays',
    notStatedInSource: days === null,
  };
}

/** AC-PAY-017-01-01: the case, linked to the payment and the order. */
export async function openCaseAsync({
  providerRef = null, transactionId = null, reason, amount = null, responseDeadlineUtc = null,
  reference = null, actor = 'gateway', storeId = 1,
}) {
  const transaction = transactionId
    ? await repository('PaymentTransaction').getByIdAsync(Number(transactionId))
    : await repository('PaymentTransaction').getOneAsync((t) => t.providerRef === providerRef);
  if (!transaction) return { ok: false, message: 'no payment transaction for that reference' };
  if (!reason) return { ok: false, message: 'a chargeback carries the reason the bank gave' };
  const orders = await ordersOfAsync(transaction);
  const existing = await caseRepo().getOneAsync(
    (c) => Number(c.transactionId) === Number(transaction.id) && c.status === CHARGEBACK_STATE.Open,
  );
  if (existing) {
    return { ok: true, chargeback: existing, alreadyOpen: true };
  }
  const row = await caseRepo().insertAsync({
    transactionId: transaction.id,
    providerRef: transaction.providerRef,
    orderId: orders[0]?.order?.id ?? null,
    orderNumber: orders[0]?.order?.orderNumber ?? null,
    methodSystemName: transaction.methodSystemName ?? transaction.systemName,
    reference: reference ?? `CB-${transaction.id}`,
    reason,
    amount: money(amount ?? transaction.amount),
    currency: transaction.currency ?? null,
    responseDeadlineUtc,
    status: CHARGEBACK_STATE.Open,
    outcome: null,
    assignedTo: await getSettingAsync('pay.financenotificationemail', storeId, 'finance@example.com'),
    storeId,
    createdOnUtc: new Date().toISOString(),
  });
  await auditAsync({
    event: 'AUD-PAY-004',
    area: 'PAY',
    feature: 'PRD-PAY-017',
    entity: 'Chargeback',
    entityId: row.id,
    actor,
    storeId,
    after: {
      status: CHARGEBACK_STATE.Open, amount: row.amount, reason, providerReference: row.providerRef,
    },
    note: 'a chargeback case was opened',
  });
  return {
    ok: true, chargeback: row, state: CHARGEBACK_STATE.Open, linkedTo: row.orderNumber,
  };
}

/**
 * AC-PAY-017-01-02: the scheduled check that tells the assigned finance staff when a deadline is
 * within the configured lead time.
 */
export async function remindDeadlinesAsync({ now = Date.now(), storeId = 1 } = {}) {
  const { leadTimeDays, notStatedInSource } = await leadTimeAsync(storeId);
  const open = await caseRepo().getAllAsync((c) => c.status === CHARGEBACK_STATE.Open
    && Number(c.storeId ?? 1) === Number(storeId));
  const told = [];
  for (const row of open) {
    if (!row.responseDeadlineUtc) continue;
    const daysLeft = (Date.parse(row.responseDeadlineUtc) - now) / 86400000;
    if (leadTimeDays !== null && daysLeft > leadTimeDays) continue;
    if (leadTimeDays === null) continue;
    if (row.deadlineNoticeSentOnUtc) continue;
    await sendAsync({
      event: 'Pay.ChargebackDeadline',
      to: row.assignedTo,
      tokens: { reference: row.reference },
      storeId,
    }).catch(() => {});
    await caseRepo().updateAsync({ ...row, deadlineNoticeSentOnUtc: new Date().toISOString() });
    told.push({
      chargebackId: row.id,
      reference: row.reference,
      daysLeft: Number(daysLeft.toFixed(2)),
      messageKey: 'Pay.ChargebackDeadline',
      message: resource('Pay.ChargebackDeadline', { reference: row.reference }),
    });
  }
  return {
    ok: true,
    open: open.length,
    notified: told,
    leadTimeDays,
    leadTimeNotStatedInSource: notStatedInSource,
    task: 'IScheduleTask: chargeback deadlines',
  };
}

/**
 * AC-PAY-017-01-03 and 01-04: the outcome. Lost reverses the payment and refunds the order
 * offline by the chargeback amount; won closes the case and changes no payment status.
 */
export async function recordOutcomeAsync({
  chargebackId, outcome, note = null, actor = 'finance', storeId = 1,
}) {
  const row = await caseRepo().getByIdAsync(Number(chargebackId));
  if (!row) return { ok: false, message: 'no such chargeback' };
  if (row.status !== CHARGEBACK_STATE.Open) {
    return { ok: false, message: `that case is already ${row.status}` };
  }
  const to = outcome === 'won' ? CHARGEBACK_STATE.Won : outcome === 'lost' ? CHARGEBACK_STATE.Lost : null;
  if (!to) return { ok: false, message: 'the outcome of a chargeback is won or lost' };

  const transaction = await repository('PaymentTransaction').getByIdAsync(Number(row.transactionId));
  let reversal = null;
  if (to === CHARGEBACK_STATE.Lost) {
    const full = money(row.amount) >= money(transaction?.amount ?? row.amount);
    reversal = await transitionAsync({
      transactionId: row.transactionId,
      to: TX.Reversed,
      trigger: 'provider reversal or lost chargeback',
      reason: note ?? 'the chargeback was lost',
      actor,
      storeId,
      amount: full ? null : row.amount,
    });
  }
  const saved = await caseRepo().updateAsync({
    ...row,
    status: to,
    outcome: to,
    outcomeNote: note,
    decidedBy: actor,
    closedOnUtc: new Date().toISOString(),
  });
  await auditAsync({
    event: 'AUD-PAY-004',
    area: 'PAY',
    feature: 'PRD-PAY-017',
    entity: 'Chargeback',
    entityId: saved.id,
    actor,
    storeId,
    before: { status: CHARGEBACK_STATE.Open },
    after: { status: to, amount: saved.amount, providerReference: saved.providerRef },
    note: note ?? `the chargeback was ${to.toLowerCase()}`,
  });
  return {
    ok: true,
    chargeback: saved,
    state: to,
    caseClosed: true,
    transactionStatus: to === CHARGEBACK_STATE.Lost ? TX.Reversed : transaction?.status ?? null,
    paymentStatusChanged: to === CHARGEBACK_STATE.Lost,
    nativeMethod: reversal?.orders?.[0]?.through ?? null,
    audited: 'AUD-PAY-004',
  };
}

export async function casesAsync({ status = null, storeId = 1 } = {}) {
  const rows = await caseRepo().getAllAsync((c) => Number(c.storeId ?? 1) === Number(storeId));
  return rows
    .filter((c) => (status === null ? true : c.status === status))
    .slice()
    .reverse();
}

export async function chargebackViewAsync({ storeId = 1 } = {}) {
  const rows = await casesAsync({ storeId });
  const lead = await leadTimeAsync(storeId);
  return {
    cases: rows,
    open: rows.filter((c) => c.status === CHARGEBACK_STATE.Open).length,
    states: Object.values(CHARGEBACK_STATE),
    stateModel: SM_PAY_05,
    ...lead,
  };
}
