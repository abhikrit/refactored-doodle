// PAY-019 payments operations console: one screen for the payment log, the payments that need
// looking at, and the manual steps finance takes when something is stuck.
//
// BR-PAY-100: every manual intervention needs a reason and is written to the audit trail. The
// console changes an order's payment status only through the order-processing host (BR-PAY-010),
// and the native admin payment buttons are the same flow (BR-PAY-082).
//
// Whether a payment exception is also raised into the ADM-009 exception queue is decision
// PAYEX-ADM; until it is decided the exceptions live here, in the PAY console.

import { repository } from '../../../core/repository.js';
import { auditAsync } from '../../../core/audit.js';
import { markOrderAsPaidAsync, captureAsync, voidOfflineAsync } from '../../product-chk/services/order-processing.js';
import { callAsync } from './connector.js';
import {
  transactionsAsync, transitionAsync, applyCallbackAsync, ordersOfAsync, unlinkedSharesAsync, TX,
} from './transactions.js';
import { waitSettingsAsync } from './mobile-money.js';
import { RECONCILIATION_CLASS } from './reconciliation.js';

const txRepo = () => repository('PaymentTransaction');

/** The open item this feature carries, so the screen can say so plainly. */
export const EXCEPTION_QUEUE_DECISION = {
  decision: 'PAYEX-ADM',
  label: 'Prototype default - decision PAYEX-ADM pending',
  question: 'whether payment exceptions are also raised into the ADM-009 exception queue',
  untilThen: 'an exception is listed in this console only',
};

/** The manual steps the console offers (AC-PAY-019-01-02). */
export const MANUAL_ACTIONS = {
  'requery-status': { needs: 'QueryStatus', note: 'ask the provider what it knows about the payment' },
  'mark-paid': { needs: null, note: 'record a payment taken outside the platform, with the evidence' },
  capture: { needs: null, note: 'capture an authorisation the provider is holding' },
  void: { needs: null, note: 'release an authorisation that will not be captured' },
  'cancel-attempt': { needs: null, note: 'close a failed attempt so the shopper can start again' },
};

const money = (value) => Number(Number(value ?? 0).toFixed(2));

/**
 * AC-PAY-019-01-01: the transaction list, with the filters finance works by.
 */
export async function consoleAsync({
  from = null, to = null, method = null, status = null, orderNumber = null, providerRef = null,
  storeId = 1,
} = {}) {
  const rows = await transactionsAsync({ storeId });
  const since = from ? Date.parse(from) : null;
  const until = to ? Date.parse(to) + 86400000 : null;

  const filtered = [];
  for (const row of rows) {
    const at = Date.parse(row.createdOnUtc ?? 0);
    if (since !== null && at < since) continue;
    if (until !== null && at > until) continue;
    if (method && (row.methodSystemName ?? row.systemName) !== method) continue;
    if (status && row.status !== status) continue;
    if (providerRef && !String(row.providerRef ?? '').includes(providerRef)) continue;
    const orders = await ordersOfAsync(row);
    const numbers = orders.map(({ order }) => order.orderNumber);
    if (orderNumber && !numbers.some((n) => String(n).includes(orderNumber))) continue;
    filtered.push({
      id: row.id,
      createdOnUtc: row.createdOnUtc,
      updatedOnUtc: row.updatedOnUtc ?? null,
      methodSystemName: row.methodSystemName ?? row.systemName,
      status: row.status,
      amount: money(row.amount),
      currency: row.currency ?? null,
      providerRef: row.providerRef ?? null,
      paymentReference: row.paymentReference ?? null,
      checkoutReference: row.checkoutReference ?? null,
      attemptNo: row.attemptNo ?? 1,
      orderNumbers: numbers,
      groupPayment: Boolean(row.checkoutSessionId),
      statusQueries: row.statusQueries ?? 0,
      agentId: row.agentId ?? null,
    });
  }

  return {
    transactions: filtered,
    filters: {
      from, to, method, status, orderNumber, providerRef,
    },
    methods: [...new Set(rows.map((r) => r.methodSystemName ?? r.systemName))].filter(Boolean).sort(),
    statuses: Object.values(TX),
    manualActions: Object.entries(MANUAL_ACTIONS).map(([action, rest]) => ({ action, ...rest })),
    exceptionQueueDecision: EXCEPTION_QUEUE_DECISION,
  };
}

/**
 * AC-PAY-019-01-01, the exceptions view: payments pending beyond the wait time, callbacks that
 * were refused, statement lines nothing matched, and group shares that reached no sub-order.
 */
export async function exceptionsViewAsync({ storeId = 1, now = Date.now() } = {}) {
  const waiting = await waitSettingsAsync(storeId);
  const waitSeconds = Number(waiting.waitSeconds ?? 0);
  const pending = await txRepo().getAllAsync((t) => t.status === TX.Pending
    && Number(t.storeId ?? 1) === Number(storeId));

  const beyondWait = [];
  for (const row of pending) {
    const age = (now - Date.parse(row.createdOnUtc ?? new Date().toISOString())) / 1000;
    if (waitSeconds && age < waitSeconds) continue;
    const orders = await ordersOfAsync(row);
    beyondWait.push({
      kind: 'pending beyond the wait time',
      transactionId: row.id,
      providerRef: row.providerRef,
      amount: money(row.amount),
      ageSeconds: Math.round(age),
      waitSeconds: waitSeconds || null,
      waitTimeNotStatedInSource: waiting.notStatedInSource === true && !waitSeconds,
      orderNumbers: orders.map(({ order }) => order.orderNumber),
      statusQueries: row.statusQueries ?? 0,
    });
  }

  const callbackErrors = (await repository('Log')
    .getAllAsync((l) => l.feature === 'PRD-PAY-024' && l.level === 'Error'))
    .map((l) => ({
      kind: 'callback refused',
      logId: l.id,
      message: l.shortMessage,
      detail: l.fullMessage,
      at: l.createdOnUtc,
    }));

  const unmatched = (await repository('ReconciliationLine')
    .getAllAsync((l) => l.class !== RECONCILIATION_CLASS.matched && !l.resolvedBy))
    .map((l) => ({
      kind: 'unmatched',
      lineId: l.id,
      class: l.class,
      reason: l.reason ?? null,
      reference: l.providerReference ?? null,
      amount: money(l.amount),
      orderNumber: l.orderNumber ?? null,
    }));

  const recorded = (await repository('PaymentException').getAllAsync())
    .map((e) => ({
      kind: e.kind,
      exceptionId: e.id,
      transactionId: e.transactionId ?? null,
      orderNumber: e.orderNumber ?? null,
      checkoutReference: e.checkoutReference ?? null,
      amount: money(e.amount),
      note: e.note ?? null,
    }));

  const unlinked = (await unlinkedSharesAsync()).map((u) => ({ kind: 'unlinked share', ...u }));

  return {
    beyondWait,
    callbackErrors,
    unmatched,
    recorded,
    unlinked,
    total: beyondWait.length + callbackErrors.length + unmatched.length + recorded.length + unlinked.length,
    exceptionQueueDecision: EXCEPTION_QUEUE_DECISION,
  };
}

/**
 * AC-PAY-019-01-02: a manual step. The reason is mandatory, the order's payment status changes
 * only through IOrderProcessingService, and the intervention is audited (AUD-PAY-002).
 */
export async function manualActionAsync({
  action, transactionId = null, orderNumber = null, reason = null, evidence = null,
  actor = 'finance', storeId = 1,
}) {
  if (!MANUAL_ACTIONS[action]) {
    return { ok: false, message: `${action} is not a manual action of the console` };
  }
  if (!reason || String(reason).trim().length < 3) {
    return {
      ok: false,
      reasonRequired: true,
      message: 'A reason is needed for a manual payment action.',
      rule: 'BR-PAY-100',
    };
  }
  const transaction = transactionId
    ? await txRepo().getByIdAsync(Number(transactionId))
    : null;
  const order = orderNumber
    ? await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber)
    : (transaction ? (await ordersOfAsync(transaction))[0]?.order ?? null : null);

  const audit = async (after, outcome = 'success') => auditAsync({
    event: 'AUD-PAY-002',
    area: 'PAY',
    feature: 'PRD-PAY-019',
    entity: transaction ? 'PaymentTransaction' : 'Order',
    entityId: transaction?.id ?? order?.id ?? null,
    actor,
    actorRole: 'Finance',
    storeId,
    outcome,
    before: { status: transaction?.status ?? null, paymentStatus: order?.paymentStatus ?? null },
    after: { action, evidence, ...after },
    note: reason,
  });

  if (action === 'requery-status') {
    if (!transaction) return { ok: false, message: 'that action needs a payment transaction' };
    const systemName = transaction.methodSystemName ?? transaction.systemName;
    const answer = await callAsync(systemName, 'QueryStatus', { providerRef: transaction.providerRef });
    await txRepo().updateAsync({
      ...(await txRepo().getByIdAsync(transaction.id)),
      statusQueries: Number(transaction.statusQueries ?? 0) + 1,
      lastStatusQueryOnUtc: new Date().toISOString(),
    });
    if (answer.notSupported) {
      await audit({ providerAnswer: 'NotSupported', manualPath: answer.manualPath }, 'failure');
      return {
        ok: false, notSupported: true, manualPath: answer.manualPath, audited: 'AUD-PAY-002',
      };
    }
    let applied = null;
    if (answer.status === 'Paid' || answer.status === 'Successful') {
      applied = await applyCallbackAsync({
        providerRef: transaction.providerRef,
        status: 'Paid',
        verified: true,
        reason: `the console asked the provider: ${reason}`,
        storeId,
      });
    }
    await audit({ providerAnswer: answer.status ?? null, applied: Boolean(applied?.ok) });
    return {
      ok: true,
      providerAnswer: answer.status ?? null,
      applied: applied ?? null,
      through: applied ? 'IOrderProcessingService.MarkOrderAsPaidAsync' : null,
      audited: 'AUD-PAY-002',
    };
  }

  if (action === 'mark-paid') {
    if (!order) return { ok: false, message: 'that action needs an order' };
    if (!evidence) {
      return {
        ok: false,
        evidenceRequired: true,
        message: 'Record what the payment was evidenced by (a reference, a receipt or a statement line).',
      };
    }
    const paid = await markOrderAsPaidAsync({
      orderId: order.id,
      actor,
      storeId,
      feature: 'PRD-PAY-019',
      note: `${reason} (evidence: ${evidence})`,
    });
    if (transaction && [TX.Pending, TX.AwaitingConfirmation].includes(transaction.status)) {
      await transitionAsync({
        transactionId: transaction.id,
        to: TX.Successful,
        trigger: transaction.status === TX.AwaitingConfirmation ? 'buyer confirms' : 'callback / status: success',
        reason,
        actor,
        storeId,
        applyToOrders: false,
      });
    }
    await audit({ paymentStatus: paid.order?.paymentStatus ?? null }, paid.ok ? 'success' : 'failure');
    return {
      ok: paid.ok === true,
      ...paid,
      through: paid.through ?? 'IOrderProcessingService.MarkOrderAsPaidAsync',
      audited: 'AUD-PAY-002',
    };
  }

  if (action === 'capture') {
    if (!order) return { ok: false, message: 'that action needs an order' };
    const captured = await captureAsync({
      orderId: order.id, actor, storeId, feature: 'PRD-PAY-019', note: reason,
    });
    if (captured.ok && transaction?.status === TX.Authorized) {
      await transitionAsync({
        transactionId: transaction.id, to: TX.Successful, trigger: 'capture', reason, actor, storeId, applyToOrders: false,
      });
    }
    await audit({ paymentStatus: captured.order?.paymentStatus ?? null }, captured.ok ? 'success' : 'failure');
    return {
      ok: captured.ok === true, ...captured, through: 'IOrderProcessingService.CaptureAsync', audited: 'AUD-PAY-002',
    };
  }

  if (action === 'void') {
    if (!order) return { ok: false, message: 'that action needs an order' };
    const voided = await voidOfflineAsync({
      orderId: order.id, actor, storeId, feature: 'PRD-PAY-019', note: reason,
    });
    if (voided.ok && transaction?.status === TX.Authorized) {
      await transitionAsync({
        transactionId: transaction.id, to: TX.Voided, trigger: 'void', reason, actor, storeId, applyToOrders: false,
      });
    }
    await audit({ paymentStatus: voided.order?.paymentStatus ?? null }, voided.ok ? 'success' : 'failure');
    return {
      ok: voided.ok === true, ...voided, through: 'IOrderProcessingService.VoidOfflineAsync', audited: 'AUD-PAY-002',
    };
  }

  // cancel-attempt: the attempt is closed so the shopper can start again; the order stays Pending
  if (!transaction) return { ok: false, message: 'that action needs a payment transaction' };
  const moved = await transitionAsync({
    transactionId: transaction.id,
    to: TX.Failed,
    trigger: 'callback / status: failure, shopper rejects',
    reason,
    actor,
    storeId,
  });
  await audit({ status: TX.Failed }, moved.ok ? 'success' : 'failure');
  return {
    ok: moved.ok === true,
    ...moved,
    orderStaysPending: true,
    audited: 'AUD-PAY-002',
  };
}

/** The interventions already taken, for the console's own history panel. */
export async function interventionsAsync({ storeId = 1 } = {}) {
  const { auditTrailAsync } = await import('../../../core/audit.js');
  const trail = await auditTrailAsync({ event: 'AUD-PAY-002' });
  return trail
    .filter((e) => Number(e.storeId ?? 1) === Number(storeId))
    .map((e) => ({
      at: e.createdOnUtc ?? e.at ?? null,
      actor: e.actor,
      action: e.after?.action ?? null,
      entity: e.entity,
      entityId: e.entityId,
      reason: e.note,
      outcome: e.outcome ?? 'success',
      evidence: e.after?.evidence ?? null,
    }));
}
