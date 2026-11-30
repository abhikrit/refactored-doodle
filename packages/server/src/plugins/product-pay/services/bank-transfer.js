// PAY-005 bank transfer: a unique reference on the order, the client's bank details on the
// confirmation, and incoming bank payments matched to orders without staff searching for them.
//
// BR-PAY-021: a bank payment is matched only when the reference and the amount match; anything
// else is a reconciliation exception, and the order is not marked paid. The unpaid-order timeout
// is INV-004's, not PAY's (BR-PAY-013, AC-PAY-005-01-02).

import { mockRegistry } from '@product/mocks';
import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { callAsync } from './connector.js';
import { applyCallbackAsync, attemptsForOrderAsync, TX } from './transactions.js';
import { issueReferenceAsync, verifyReference, transactionByReferenceAsync } from './reference.js';

const txRepo = () => repository('PaymentTransaction');
const lineRepo = () => repository('ReconciliationLine');

/**
 * AC-PAY-005-01-03: a client with several bank accounts sets one per store, and the shopper sees
 * the account of the store they are buying from. No account details are stated in either client
 * source, so the key holds whatever the pack states and nothing is invented here.
 */
export async function bankAccountsAsync({ storeId = 1 } = {}) {
  const perStore = await getSettingAsync('pay.banktransfer.account', storeId, null);
  const shared = await getSettingAsync('pay.banktransfer.account', 0, null);
  return {
    account: perStore ?? shared ?? null,
    key: 'pay.banktransfer.account',
    storeId,
    perStore: perStore !== null && perStore !== undefined,
    notStatedInSource: (perStore ?? shared) === null,
    note: 'the bank accounts of a client are not stated in either source; the pack sets one per store',
  };
}

/**
 * AC-PAY-005-01-01: a unique payment reference is generated when the order is placed and shown
 * with the client's bank details on the confirmation page and in the e-mail.
 */
export async function issueInstructionsAsync({
  orderNumber, storeId = 1,
}) {
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  if (!order) return { ok: false, message: 'no such order' };
  const attempts = await attemptsForOrderAsync(order);
  const transaction = attempts[0] ?? null;
  if (!transaction) return { ok: false, message: 'this order has no payment attempt' };
  const reference = transaction.paymentReference?.startsWith('BT-')
    ? { reference: transaction.paymentReference }
    : await issueReferenceAsync({ transactionId: transaction.id, prefix: 'BT', storeId });
  const bank = await bankAccountsAsync({ storeId });
  return {
    ok: true,
    orderNumber: order.orderNumber,
    reference: reference.reference,
    amount: order.total,
    currency: order.currency,
    bankAccount: bank.account,
    bankAccountNotStated: bank.notStatedInSource,
    shownOn: ['the order confirmation page', 'the order confirmation e-mail'],
    rule: 'BR-PAY-020',
  };
}

/* ========================================== BR-PAY-021 matching a statement line ======= */

async function matchLineAsync({
  line, source, actor, storeId,
}) {
  const given = String(line.reference ?? '').trim().toUpperCase();
  const amount = Number(line.amount);
  const verified = verifyReference(given);
  const found = verified.ok ? await transactionByReferenceAsync(given) : { ok: false };
  const transaction = found.ok ? found.transaction : null;

  const exact = transaction !== null && Number(transaction.amount).toFixed(2) === amount.toFixed(2);
  if (!transaction || !exact) {
    const exception = await lineRepo().insertAsync({
      source,
      providerReference: given || null,
      amount,
      currency: line.currency ?? null,
      statementDate: line.date ?? null,
      transactionId: transaction?.id ?? null,
      orderNumber: transaction?.orderNumber ?? null,
      // BR-PAY-060 classes come with PAY-014; what matters here is that it is an exception
      class: !transaction ? 'unknown-reference' : 'amount-differs',
      resolutionNote: null,
      resolvedBy: null,
      feature: 'PRD-PAY-005',
      listedIn: 'PAY-014 reconciliation exceptions',
      createdOnUtc: new Date().toISOString(),
    });
    return {
      matched: false,
      orderMarkedPaid: false,
      exceptionId: exception.id,
      class: exception.class,
      reference: given || null,
      amount,
      rule: 'BR-PAY-021',
    };
  }

  const applied = await applyCallbackAsync({
    providerRef: transaction.providerRef,
    status: 'Paid',
    verified: true,
    reason: `a ${source} line matched the reference and the amount (BR-PAY-021)`,
    storeId,
  });
  const recorded = await lineRepo().insertAsync({
    source,
    providerReference: given,
    amount,
    currency: line.currency ?? transaction.currency ?? null,
    statementDate: line.date ?? null,
    transactionId: transaction.id,
    orderNumber: transaction.orderNumber ?? null,
    class: 'matched',
    feature: 'PRD-PAY-005',
    createdOnUtc: new Date().toISOString(),
  });
  await auditAsync({
    event: 'AUD-PAY-002',
    area: 'PAY',
    feature: 'PRD-PAY-005',
    entity: 'PaymentTransaction',
    entityId: transaction.id,
    actor: actor ?? source,
    storeId,
    after: { reference: given, amount, matched: true },
    note: `a bank payment was matched from ${source}`,
  });
  return {
    matched: true,
    orderMarkedPaid: (applied.paidOrders ?? []).length > 0 || applied.duplicate === true,
    duplicate: applied.duplicate === true,
    transactionId: transaction.id,
    lineId: recorded.id,
    reference: given,
    amount,
    rule: 'BR-PAY-021',
  };
}

/**
 * AC-PAY-005-02-01 and 02-02: a statement is imported or fetched from the bank API; each line is
 * matched on reference and amount, and anything else becomes a reconciliation exception.
 */
export async function importStatementAsync({
  lines = [], source = 'upload', actor = 'finance', storeId = 1,
}) {
  const run = await repository('ReconciliationRun').insertAsync({
    provider: 'Bank.Statements',
    statementDate: new Date().toISOString().slice(0, 10),
    source: source === 'api' ? 'API' : 'upload',
    lines: lines.length,
    feature: 'PRD-PAY-005',
    createdOnUtc: new Date().toISOString(),
  });
  const results = [];
  for (const line of lines) {
    results.push(await matchLineAsync({
      line, source: source === 'api' ? 'bank API' : 'statement upload', actor, storeId,
    }));
  }
  return {
    ok: true,
    runId: run.id,
    matched: results.filter((r) => r.matched).length,
    exceptions: results.filter((r) => !r.matched),
    results,
  };
}

/** The same matching, over the statement the bank adapter returns (INT-008 through IC-PAY-01). */
export async function fetchStatementAsync({
  date = null, actor = 'finance', storeId = 1,
}) {
  const call = await callAsync('Bank.Statements', 'GetStatement', { date });
  if (call.notSupported) {
    return { ok: false, notSupported: true, manualPath: call.manualPath, message: call.message };
  }
  const lines = call.lines ?? call.echo?.lines ?? [];
  const imported = await importStatementAsync({
    lines, source: 'api', actor, storeId,
  });
  return { ...imported, provider: 'Bank.Statements', fetched: lines.length };
}

/**
 * AC-PAY-005-02-03: a bank system registered on the INT-001 API with scope payments.notify posts
 * a notification; PAY matches it exactly like a statement line. The API never marks an order
 * paid itself, and an unmatched notification becomes a reconciliation exception.
 */
export async function bankNotificationAsync({
  reference, amount, scope = null, caller = 'bank', storeId = 1, currency = null,
}) {
  if (scope !== 'payments.notify') {
    return {
      ok: false,
      refused: true,
      reason: 'that API client does not hold the payments.notify scope',
      scopeRequired: 'payments.notify',
      orderMarkedPaid: false,
    };
  }
  const result = await matchLineAsync({
    line: { reference, amount, currency },
    source: 'bank notification (INT-001)',
    actor: caller,
    storeId,
  });
  return {
    ok: true,
    ...result,
    markedPaidByApi: false,
    markedPaidBy: result.matched ? 'PAY, through IOrderProcessingService' : null,
    rule: 'AC-PAY-005-02-03 / BR-PAY-021',
  };
}

/**
 * AC-PAY-005-01-02: what happens to a bank-transfer order that stays unpaid. The window, the
 * action and the cancellation belong to INV-004; PAY takes none of its own (BR-PAY-013).
 */
export async function unpaidTimeoutOwnerAsync({ systemName = 'Payments.BankTransfer', storeId = 1 } = {}) {
  return {
    owner: 'PRD-INV-004',
    payTakesNoAction: true,
    payKeepsNoStockHold: true,
    configuredAction: await getSettingAsync(`inv.paymentwindow.action.${String(systemName).toLowerCase()}`, storeId, null),
    windowKey: `inv.paymentwindow.hours.${String(systemName).toLowerCase()}`,
    actions: ['remind', 'flag', 'cancel'],
    cancelsThrough: 'IOrderProcessingService.CancelOrderAsync (which returns the stock)',
    decision: 'INV-HOLD',
    rule: 'BR-PAY-013',
    notStatedInSource: true,
  };
}

/** The native reminder and auto-cancel settings BR-PAY-170 turns off for a pending-by-design order. */
export async function nativeReminderStateAsync({ storeId = 1 } = {}) {
  return {
    'remindersettings.pendingordersenabled': await getSettingAsync('remindersettings.pendingordersenabled', storeId, null),
    'ordersettings.autocancelenabled': await getSettingAsync('ordersettings.autocancelenabled', storeId, null),
    nativeTemplates: ['Reminders.PendingOrderFollowUp1', 'Reminders.PendingOrderFollowUp2'],
    nativeTasks: ['ProcessPendingOrdersTask', 'AutoCancelOrdersTask'],
    paymentPendingMessageComesFrom: 'Pay.Status.Pending through TRK-005',
    rule: 'BR-PAY-170',
  };
}

export async function reconciliationLinesAsync({ onlyExceptions = false } = {}) {
  const rows = await lineRepo().getAllAsync();
  return rows
    .filter((r) => (onlyExceptions ? r.class !== 'matched' : true))
    .slice()
    .reverse();
}

/** The transactions of this rail that are still waiting for money. */
export async function awaitingFundsAsync({ storeId = 1 } = {}) {
  const rows = await txRepo().getAllAsync((t) => t.status === TX.Pending
    && (t.methodSystemName ?? t.systemName) === 'Payments.BankTransfer'
    && Number(t.storeId ?? 1) === Number(storeId));
  return rows.map((t) => ({
    transactionId: t.id,
    orderNumber: t.orderNumber ?? null,
    reference: t.paymentReference ?? null,
    amount: t.amount,
    currency: t.currency,
    createdOnUtc: t.createdOnUtc,
  }));
}

export const statementProvider = () => ({
  systemName: 'Bank.Statements',
  name: mockRegistry['Bank.Statements']?.name ?? 'Bank statement feed',
  feature: 'PRD-INT-008',
});
