// PAY-014 payment reconciliation: the shop's payments matched against the provider's statement,
// the exceptions finance works through, and the daily file for the finance system.
//
// BR-PAY-060 fixes the four classes a line can be put in. Everything that is not a clean match
// is an exception with a reason, and resolving one needs a note and is audited (AUD-PAY-005).

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { callAsync } from './connector.js';
import { applyCallbackAsync, TX } from './transactions.js';
import { verifyReference, transactionByReferenceAsync } from './reference.js';

const runRepo = () => repository('ReconciliationRun');
const lineRepo = () => repository('ReconciliationLine');

/** BR-PAY-060. */
export const RECONCILIATION_CLASS = {
  matched: 'Matched',
  platformOnly: 'Unmatched - platform only',
  providerOnly: 'Unmatched - provider only',
  timing: 'Timing difference',
};

const money = (value) => Number(Number(value ?? 0).toFixed(2));
const sameDay = (a, b) => String(a ?? '').slice(0, 10) === String(b ?? '').slice(0, 10);

/**
 * Classes one provider statement line against the shop's payments (BR-PAY-060, BR-PAY-021): a
 * line is Matched only when its reference and its amount both match.
 */
export async function classifyLineAsync({ line, statementDate = null }) {
  const given = String(line.reference ?? '').trim().toUpperCase();
  const verified = verifyReference(given);
  const found = verified.ok ? await transactionByReferenceAsync(given) : { ok: false };
  const byProviderRef = found.ok
    ? null
    : await repository('PaymentTransaction').getOneAsync((t) => t.providerRef === given);
  const transaction = found.ok ? found.transaction : byProviderRef;

  if (!transaction) {
    return {
      class: RECONCILIATION_CLASS.providerOnly,
      reason: 'no payment of this shop carries that reference',
      transaction: null,
    };
  }
  const amount = money(line.amount);
  if (money(transaction.amount) !== amount) {
    return {
      class: RECONCILIATION_CLASS.providerOnly,
      reason: `the provider reports ${amount} and the shop ${money(transaction.amount)}`,
      transaction,
    };
  }
  // the provider settled it on a later day than the shop recorded it: a timing difference, not a
  // gap - the money is there, the statement simply moved it into the next day
  if (statementDate && transaction.createdOnUtc && !sameDay(statementDate, transaction.createdOnUtc)
    && Date.parse(statementDate) > Date.parse(transaction.createdOnUtc)
    && transaction.status === TX.Pending) {
    return {
      class: RECONCILIATION_CLASS.timing,
      reason: 'the shop recorded the payment on an earlier day than the provider settled it',
      transaction,
    };
  }
  return { class: RECONCILIATION_CLASS.matched, reason: null, transaction };
}

/**
 * AC-PAY-014-01-01 and 01-03: a run over the statement the adapter returns (GetStatement) or the
 * file finance uploaded - the same matching either way.
 */
export async function runReconciliationAsync({
  provider = 'Bank.Statements', lines = null, statementDate = null, source = 'upload',
  actor = 'finance', storeId = 1, markMatchedPaid = true,
}) {
  let statementLines = lines;
  let fetched = false;
  if (!statementLines) {
    const call = await callAsync(provider, 'GetStatement', { date: statementDate });
    if (call.notSupported) {
      return {
        ok: false,
        notSupported: true,
        manualPath: call.manualPath,
        message: call.message,
        uploadInstead: true,
      };
    }
    statementLines = call.lines ?? call.echo?.lines ?? [];
    fetched = true;
  }
  const date = statementDate ?? new Date().toISOString().slice(0, 10);
  const run = await runRepo().insertAsync({
    provider,
    statementDate: date,
    source: fetched ? 'API' : 'upload',
    lines: statementLines.length,
    feature: 'PRD-PAY-014',
    actor,
    storeId,
    createdOnUtc: new Date().toISOString(),
  });

  const results = [];
  const seen = [];
  for (const line of statementLines) {
    const verdict = await classifyLineAsync({ line, statementDate: date });
    if (verdict.transaction) seen.push(Number(verdict.transaction.id));
    let markedPaid = false;
    if (verdict.class === RECONCILIATION_CLASS.matched && markMatchedPaid
      && verdict.transaction.status === TX.Pending) {
      const applied = await applyCallbackAsync({
        providerRef: verdict.transaction.providerRef,
        status: 'Paid',
        verified: true,
        reason: `a ${provider} statement line matched the reference and the amount (BR-PAY-021)`,
        storeId,
      });
      markedPaid = (applied.paidOrders ?? []).length > 0;
    }
    const row = await lineRepo().insertAsync({
      runId: run.id,
      provider,
      source: fetched ? 'bank API' : 'statement upload',
      providerReference: String(line.reference ?? '').trim().toUpperCase() || null,
      amount: money(line.amount),
      currency: line.currency ?? null,
      statementDate: line.date ?? date,
      transactionId: verdict.transaction?.id ?? null,
      orderNumber: verdict.transaction?.orderNumber ?? null,
      class: verdict.class,
      reason: verdict.reason,
      resolutionNote: null,
      resolvedBy: null,
      feature: 'PRD-PAY-014',
      storeId,
      createdOnUtc: new Date().toISOString(),
    });
    results.push({
      lineId: row.id,
      class: row.class,
      reason: row.reason,
      matched: row.class === RECONCILIATION_CLASS.matched,
      orderMarkedPaid: markedPaid,
      reference: row.providerReference,
      amount: row.amount,
    });
  }

  // AC-PAY-014-01-01: payments the shop has and the provider's statement does not mention
  const platformOnly = [];
  const payments = await repository('PaymentTransaction').getAllAsync(
    (t) => Number(t.storeId ?? 1) === Number(storeId)
      && [TX.Successful, TX.Pending].includes(t.status)
      && sameDay(t.createdOnUtc, date),
  );
  for (const payment of payments) {
    if (seen.includes(Number(payment.id))) continue;
    const row = await lineRepo().insertAsync({
      runId: run.id,
      provider,
      source: 'the shop',
      providerReference: payment.paymentReference ?? payment.providerRef ?? null,
      amount: money(payment.amount),
      currency: payment.currency ?? null,
      statementDate: date,
      transactionId: payment.id,
      orderNumber: payment.orderNumber ?? null,
      class: RECONCILIATION_CLASS.platformOnly,
      reason: 'the shop recorded this payment and the statement does not mention it',
      feature: 'PRD-PAY-014',
      storeId,
      createdOnUtc: new Date().toISOString(),
    });
    platformOnly.push({ lineId: row.id, transactionId: payment.id, amount: row.amount });
  }

  const classes = {};
  for (const value of Object.values(RECONCILIATION_CLASS)) {
    classes[value] = [...results.filter((r) => r.class === value),
      ...(value === RECONCILIATION_CLASS.platformOnly ? platformOnly : [])].length;
  }
  return {
    ok: true,
    runId: run.id,
    provider,
    statementDate: date,
    source: run.source,
    lines: results,
    platformOnly,
    classes,
    exceptions: [...results.filter((r) => !r.matched), ...platformOnly].length,
    rule: 'BR-PAY-060',
  };
}

/**
 * AC-PAY-014-01-02: an exception is resolved with a note that is required, and the resolution is
 * audited (AUD-PAY-005).
 */
export async function resolveExceptionAsync({
  lineId, note, actor = 'finance', storeId = 1,
}) {
  const line = await lineRepo().getByIdAsync(Number(lineId));
  if (!line) return { ok: false, message: 'no such reconciliation line' };
  if (!note || String(note).trim().length < 3) {
    return { ok: false, noteRequired: true, message: 'A note is needed to resolve an exception.' };
  }
  if (line.class === RECONCILIATION_CLASS.matched) {
    return { ok: false, message: 'that line matched; there is nothing to resolve' };
  }
  const saved = await lineRepo().updateAsync({
    ...line,
    resolutionNote: String(note).trim(),
    resolvedBy: actor,
    resolvedOnUtc: new Date().toISOString(),
  });
  await auditAsync({
    event: 'AUD-PAY-005',
    area: 'PAY',
    feature: 'PRD-PAY-014',
    entity: 'ReconciliationLine',
    entityId: saved.id,
    actor,
    storeId,
    before: { resolved: false },
    after: { class: saved.class, resolutionNote: saved.resolutionNote },
    note: 'a reconciliation exception was resolved',
  });
  return { ok: true, line: saved, audited: 'AUD-PAY-005' };
}

/** The screen's list: runs, their lines, and the filters finance works with. */
export async function reconciliationViewAsync({
  runId = null, cls = null, onlyOpen = false, storeId = 1,
} = {}) {
  const runs = (await runRepo().getAllAsync((r) => Number(r.storeId ?? 1) === Number(storeId)))
    .slice()
    .reverse();
  const lines = (await lineRepo().getAllAsync())
    .filter((l) => (runId ? Number(l.runId) === Number(runId) : true))
    .filter((l) => (cls ? l.class === cls : true))
    .filter((l) => (onlyOpen ? l.class !== RECONCILIATION_CLASS.matched && !l.resolvedBy : true))
    .slice()
    .reverse();
  return {
    runs,
    lines,
    classes: Object.values(RECONCILIATION_CLASS),
    open: lines.filter((l) => l.class !== RECONCILIATION_CLASS.matched && !l.resolvedBy).length,
    fileFormat: await fileFormatAsync(storeId),
  };
}

/* ======================================= AC-PAY-014-02-01 the daily file ============== */

export async function fileFormatAsync(storeId = 1) {
  const format = await getSettingAsync('pay.reconciliation.fileformat', storeId, null);
  return {
    format,
    key: 'pay.reconciliation.fileformat',
    supported: ['csv', 'json'],
    notStatedInSource: format === null,
  };
}

/**
 * The scheduled task that closes the day: one file in the configured format, kept for download.
 * Who may download it is SEC-002's rule, as for every other download.
 */
export async function generateDailyFileAsync({
  date = null, actor = 'scheduled task', storeId = 1,
}) {
  const day = date ?? new Date().toISOString().slice(0, 10);
  const { format, notStatedInSource } = await fileFormatAsync(storeId);
  const chosen = format ?? 'csv';
  const lines = await lineRepo().getAllAsync((l) => String(l.statementDate ?? '').slice(0, 10) === day
    && Number(l.storeId ?? 1) === Number(storeId));
  const columns = ['statementDate', 'provider', 'providerReference', 'orderNumber', 'amount', 'currency', 'class', 'reason', 'resolutionNote'];
  const content = chosen === 'json'
    ? JSON.stringify(lines.map((l) => Object.fromEntries(columns.map((c) => [c, l[c] ?? null]))), null, 1)
    : [
      columns.join(','),
      ...lines.map((l) => columns.map((c) => {
        const value = l[c] ?? '';
        return /[",\n]/.test(String(value)) ? `"${String(value).replace(/"/g, '""')}"` : String(value);
      }).join(',')),
    ].join('\n');

  const file = await repository('ReconciliationFile').insertAsync({
    statementDate: day,
    format: chosen,
    formatStated: !notStatedInSource,
    lines: lines.length,
    content,
    sizeBytes: Buffer.byteLength(content, 'utf8'),
    downloadThrough: 'PRD-SEC-002 (download access rules)',
    generatedBy: actor,
    storeId,
    createdOnUtc: new Date().toISOString(),
  });
  return {
    ok: true,
    fileId: file.id,
    statementDate: day,
    format: chosen,
    formatNotStatedInSource: notStatedInSource,
    lines: lines.length,
    keptForDownload: true,
    task: 'IScheduleTask: daily reconciliation file',
  };
}

export async function dailyFilesAsync({ storeId = 1 } = {}) {
  const rows = await repository('ReconciliationFile')
    .getAllAsync((f) => Number(f.storeId ?? 1) === Number(storeId));
  return rows
    .map(({ content: _content, ...rest }) => rest)
    .slice()
    .reverse();
}

export async function dailyFileContentAsync(fileId) {
  const file = await repository('ReconciliationFile').getByIdAsync(Number(fileId));
  return file ? { ok: true, file } : { ok: false, message: 'no such file' };
}

/* ================================ AC-PAY-034-02-03 the outlet shift =================== */

/**
 * A closed shift's cash payments, each with the secure reference it was taken against, brought
 * into reconciliation. PAY-034 owns the shift; this is the reconciliation side of it.
 */
export async function runShiftReconciliationAsync({
  shiftId, actor = 'finance', storeId = 1,
}) {
  const shift = await repository('OutletShift').getByIdAsync(Number(shiftId));
  if (!shift) return { ok: false, message: 'no such shift' };
  if (shift.status === 'Open') {
    return {
      ok: false,
      message: 'a shift is reconciled once it is closed',
      rule: 'BR-PAY-140',
    };
  }
  const payments = await repository('OutletShiftLine')
    .getAllAsync((l) => Number(l.shiftId) === Number(shift.id));
  const run = await runRepo().insertAsync({
    provider: 'OutletShift',
    statementDate: String(shift.closedOnUtc ?? new Date().toISOString()).slice(0, 10),
    source: 'the counter',
    lines: payments.length,
    shiftId: shift.id,
    feature: 'PRD-PAY-034',
    actor,
    storeId,
    createdOnUtc: new Date().toISOString(),
  });
  const lines = [];
  for (const payment of payments) {
    const transaction = payment.orderNumber
      ? await repository('PaymentTransaction').getOneAsync((t) => t.orderNumber === payment.orderNumber)
      : null;
    const reference = transaction?.paymentReference ?? payment.reference ?? null;
    lines.push(await lineRepo().insertAsync({
      runId: run.id,
      provider: 'OutletShift',
      source: 'the counter',
      providerReference: reference,
      amount: money(payment.amount),
      currency: null,
      statementDate: run.statementDate,
      transactionId: transaction?.id ?? null,
      orderNumber: payment.orderNumber ?? null,
      shiftId: shift.id,
      class: RECONCILIATION_CLASS.matched,
      reason: null,
      feature: 'PRD-PAY-014',
      storeId,
      createdOnUtc: new Date().toISOString(),
    }));
  }
  const takenInPay = money(payments.reduce((sum, p) => sum + Number(p.amount), 0));
  const difference = money(Number(shift.countedCash ?? 0) - takenInPay);
  return {
    ok: true,
    runId: run.id,
    shiftId: shift.id,
    payments: payments.length,
    lines: lines.map((l) => ({
      lineId: l.id, reference: l.providerReference, amount: l.amount, orderNumber: l.orderNumber, class: l.class,
    })),
    takenInPay,
    countedCash: shift.countedCash === null ? null : Number(shift.countedCash),
    difference,
    agrees: difference === 0,
    owners: { shift: 'PRD-PAY-034', reconciliation: 'PRD-PAY-014' },
  };
}

/* ============================== AC-PAY-014-01-04 the seller settlement batches ======== */

/**
 * The provider-settled amounts compared with the SEL-017 settlement batch totals per seller.
 * SEL-017 owns the batches; PAY only reads them and lists the differences.
 */
export async function compareSettlementBatchesAsync({ storeId = 1 } = {}) {
  const batches = await repository('SettlementBatch').getAllAsync();
  if (!batches.length) {
    return {
      ok: true,
      batches: 0,
      comparisons: [],
      differences: [],
      note: 'no seller settlement batch exists yet; SEL-017 owns them',
    };
  }
  const comparisons = [];
  for (const batch of batches) {
    const splits = await repository('PaymentSplit')
      .getAllAsync((s) => Number(s.settlementBatchId) === Number(batch.id));
    const settledInPay = money(splits.reduce((sum, s) => sum + Number(s.sellerShare ?? 0), 0));
    const difference = money(Number(batch.total ?? 0) - settledInPay);
    comparisons.push({
      batchId: batch.id,
      vendorId: batch.vendorId ?? null,
      batchTotal: money(batch.total ?? 0),
      settledInPay,
      difference,
      agrees: difference === 0,
    });
  }
  const differences = comparisons.filter((c) => !c.agrees);
  for (const row of differences) {
    const already = await lineRepo().getOneAsync((l) => l.class === RECONCILIATION_CLASS.platformOnly
      && Number(l.settlementBatchId ?? 0) === Number(row.batchId));
    if (already) continue;
    await lineRepo().insertAsync({
      provider: 'SEL-017 settlement',
      source: 'settlement batch',
      settlementBatchId: row.batchId,
      amount: row.difference,
      class: RECONCILIATION_CLASS.platformOnly,
      reason: `the settlement batch totals ${row.batchTotal} and the payments settled ${row.settledInPay}`,
      feature: 'PRD-PAY-014',
      storeId,
      createdOnUtc: new Date().toISOString(),
    });
  }
  return {
    ok: true,
    batches: batches.length,
    comparisons,
    differences,
    owner: 'PRD-SEL-017',
  };
}
