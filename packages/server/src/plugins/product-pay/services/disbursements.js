// PAY-022 bulk disbursements: paying many recipients at once after a second person has approved
// the batch, through the Payout operation of the connector SDK, with each line's own status,
// reason and retries (SM-PAY-08).
//
// BR-PAY-080: whoever created the batch cannot approve it. Account verification belongs to the
// bank adapter (INT-008, IC-INT-04 VerifyAccount): a mismatch makes the row invalid, and a bank
// that cannot verify leaves the row valid and records that it was not checked.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { auditAsync } from '../../../core/audit.js';
import { providers } from '../../../core/providers.js';
import { payoutConnectors, callAsync } from './connector.js';

const batchRepo = () => repository('DisbursementBatch');
const lineRepo = () => repository('DisbursementLine');

/** SM-PAY-08. */
export const LINE_STATE = {
  Pending: 'Pending', Approved: 'Approved', Sent: 'Sent', Succeeded: 'Succeeded', Failed: 'Failed',
};
export const BATCH_STATE = {
  Draft: 'Draft', Invalid: 'Invalid', Validated: 'Validated', Approved: 'Approved', Sent: 'Sent', Closed: 'Closed',
};

export const SM_PAY_08 = [
  { from: LINE_STATE.Approved, trigger: 'payout sent', guard: 'batch approved by second person', to: LINE_STATE.Sent },
  { from: LINE_STATE.Sent, trigger: 'provider result', to: `${LINE_STATE.Succeeded} / ${LINE_STATE.Failed}`, action: 'retry on transient failure' },
];

const money = (value) => Number(Number(value ?? 0).toFixed(2));

/** How many times a transient payout failure is retried. A client value, not stated in source. */
export async function retryPolicyAsync(storeId = 1) {
  const value = await getSettingAsync('pay.disbursement.retrycount', storeId, null);
  return {
    retryCount: value === null ? null : Number(value),
    key: 'pay.disbursement.retrycount',
    notStatedInSource: value === null,
  };
}

/* ========================================= AC-PAY-022-01-01 / 01-03 the validation ===== */

const REQUIRED = ['recipient', 'account', 'amount'];

/**
 * Validates an uploaded batch row by row: what is missing or malformed is reported, and where the
 * bank can verify an account the holder name is checked as well.
 */
export async function validateRowsAsync({ rows = [], storeId = 1 }) {
  const verifier = providers('IC-INT-04')[0] ?? null;
  const out = [];
  for (const [index, row] of rows.entries()) {
    const problems = [];
    for (const field of REQUIRED) {
      if (row[field] === undefined || row[field] === null || String(row[field]).trim() === '') {
        problems.push(`${field} is missing`);
      }
    }
    if (row.amount !== undefined && row.amount !== null && Number.isNaN(Number(row.amount))) {
      problems.push('the amount is not a number');
    }
    if (Number(row.amount) <= 0) problems.push('the amount must be more than zero');

    let verification = { checked: false, reason: 'no bank adapter can verify an account' };
    if (verifier && problems.length === 0) {
      const answer = await verifier.fn({
        account: row.account, holderName: row.recipient, bank: row.bank ?? null, storeId,
      }).catch(() => null);
      if (!answer || answer.notSupported === true) {
        verification = {
          checked: false,
          notSupported: true,
          reason: 'the bank cannot verify accounts, so the row stands unverified',
        };
      } else if (answer.result === 'Mismatch' || answer.matches === false) {
        verification = { checked: true, result: 'Mismatch', holderName: answer.holderName ?? null };
        problems.push(`the account holder is ${answer.holderName ?? 'someone else'}, not ${row.recipient}`);
      } else {
        verification = { checked: true, result: 'Match', holderName: answer.holderName ?? row.recipient };
      }
    }
    out.push({
      rowNumber: index + 1,
      recipient: row.recipient ?? null,
      account: row.account ?? null,
      bank: row.bank ?? null,
      amount: row.amount === undefined ? null : money(row.amount),
      currency: row.currency ?? null,
      reference: row.reference ?? null,
      valid: problems.length === 0,
      problems,
      verification,
    });
  }
  return out;
}

/** AC-PAY-022-01-01: the batch cannot be approved until every row is fixed. */
export async function uploadBatchAsync({
  name = null, rows = [], createdBy = 'finance', storeId = 1,
}) {
  const checked = await validateRowsAsync({ rows, storeId });
  const invalid = checked.filter((r) => !r.valid);
  const batch = await batchRepo().insertAsync({
    name: name ?? `batch ${new Date().toISOString().slice(0, 10)}`,
    status: invalid.length ? BATCH_STATE.Invalid : BATCH_STATE.Validated,
    rows: checked.length,
    invalidRows: invalid.length,
    total: money(checked.filter((r) => r.valid).reduce((sum, r) => sum + Number(r.amount ?? 0), 0)),
    createdBy,
    approvedBy: null,
    storeId,
    createdOnUtc: new Date().toISOString(),
  });
  for (const row of checked) {
    await lineRepo().insertAsync({
      batchId: batch.id,
      rowNumber: row.rowNumber,
      recipient: row.recipient,
      account: row.account,
      bank: row.bank,
      amount: row.amount,
      currency: row.currency,
      reference: row.reference,
      status: row.valid ? LINE_STATE.Pending : LINE_STATE.Failed,
      reason: row.valid ? null : row.problems.join('; '),
      verification: row.verification,
      attempts: 0,
      storeId,
      createdOnUtc: new Date().toISOString(),
    });
  }
  await auditAsync({
    event: 'AUD-PAY-002',
    area: 'PAY',
    feature: 'PRD-PAY-022',
    entity: 'DisbursementBatch',
    entityId: batch.id,
    actor: createdBy,
    storeId,
    after: { rows: checked.length, invalidRows: invalid.length, total: batch.total },
    note: 'a disbursement batch was uploaded and validated',
  });
  return {
    ok: true,
    batch,
    rows: checked,
    invalid,
    canBeApproved: invalid.length === 0,
    unverified: checked.filter((r) => r.verification?.checked === false).length,
    rule: 'AC-PAY-022-01-01 / AC-PAY-022-01-03',
  };
}

/** A corrected batch is validated again; it can be approved once nothing is wrong. */
export async function revalidateBatchAsync({
  batchId, rows = null, actor = 'finance', storeId = 1,
}) {
  const batch = await batchRepo().getByIdAsync(Number(batchId));
  if (!batch) return { ok: false, message: 'no such batch' };
  if (batch.status === BATCH_STATE.Approved || batch.status === BATCH_STATE.Sent) {
    return { ok: false, message: `that batch is already ${batch.status}` };
  }
  const existing = await lineRepo().getAllAsync((l) => Number(l.batchId) === Number(batch.id));
  const source = rows ?? existing.map((l) => ({
    recipient: l.recipient, account: l.account, bank: l.bank, amount: l.amount, currency: l.currency, reference: l.reference,
  }));
  for (const line of existing) await lineRepo().deleteAsync(line.id);
  const checked = await validateRowsAsync({ rows: source, storeId });
  for (const row of checked) {
    await lineRepo().insertAsync({
      batchId: batch.id,
      rowNumber: row.rowNumber,
      recipient: row.recipient,
      account: row.account,
      bank: row.bank,
      amount: row.amount,
      currency: row.currency,
      reference: row.reference,
      status: row.valid ? LINE_STATE.Pending : LINE_STATE.Failed,
      reason: row.valid ? null : row.problems.join('; '),
      verification: row.verification,
      attempts: 0,
      storeId,
      createdOnUtc: new Date().toISOString(),
    });
  }
  const invalid = checked.filter((r) => !r.valid);
  const saved = await batchRepo().updateAsync({
    ...batch,
    status: invalid.length ? BATCH_STATE.Invalid : BATCH_STATE.Validated,
    rows: checked.length,
    invalidRows: invalid.length,
    total: money(checked.filter((r) => r.valid).reduce((sum, r) => sum + Number(r.amount ?? 0), 0)),
  });
  return {
    ok: true, batch: saved, rows: checked, invalid, canBeApproved: invalid.length === 0, actor,
  };
}

/* ======================================== AC-PAY-022-01-02 the second person ========== */

export async function approveBatchAsync({
  batchId, approver, storeId = 1,
}) {
  const batch = await batchRepo().getByIdAsync(Number(batchId));
  if (!batch) return { ok: false, message: 'no such batch' };
  if (batch.status === BATCH_STATE.Invalid) {
    return {
      ok: false,
      invalidRows: batch.invalidRows,
      message: 'the batch cannot be approved while rows are wrong',
      rule: 'AC-PAY-022-01-01',
    };
  }
  if (batch.status !== BATCH_STATE.Validated) {
    return { ok: false, message: `that batch is ${batch.status}` };
  }
  if (String(approver).toLowerCase() === String(batch.createdBy).toLowerCase()) {
    return {
      ok: false,
      refused: true,
      segregationOfDuties: true,
      message: 'the person who created this batch cannot approve it',
      rule: 'BR-PAY-080',
    };
  }
  const lines = await lineRepo().getAllAsync((l) => Number(l.batchId) === Number(batch.id)
    && l.status === LINE_STATE.Pending);
  for (const line of lines) {
    await lineRepo().updateAsync({ ...line, status: LINE_STATE.Approved });
  }
  const saved = await batchRepo().updateAsync({
    ...batch, status: BATCH_STATE.Approved, approvedBy: approver, approvedOnUtc: new Date().toISOString(),
  });
  await auditAsync({
    event: 'AUD-PAY-002',
    area: 'PAY',
    feature: 'PRD-PAY-022',
    entity: 'DisbursementBatch',
    entityId: saved.id,
    actor: approver,
    storeId,
    before: { status: BATCH_STATE.Validated },
    after: { status: BATCH_STATE.Approved, lines: lines.length, total: saved.total },
    note: 'a disbursement batch was approved by a second person',
  });
  return {
    ok: true, batch: saved, approvedLines: lines.length, rule: 'BR-PAY-080',
  };
}

/* ======================================= AC-PAY-022-02-01 sending and retrying ========= */

const TRANSIENT = /timeout|temporar|unavailable|try again|busy/i;

/**
 * Sends the approved lines through the Payout operation of the connector SDK, retrying a line
 * that failed for a transient reason up to the configured number of times.
 */
export async function sendBatchAsync({
  batchId, systemName = null, actor = 'finance', storeId = 1, failure = null,
}) {
  const batch = await batchRepo().getByIdAsync(Number(batchId));
  if (!batch) return { ok: false, message: 'no such batch' };
  if (batch.status !== BATCH_STATE.Approved && batch.status !== BATCH_STATE.Sent) {
    return {
      ok: false,
      message: 'only an approved batch is sent',
      rule: 'AC-PAY-022-01-02',
    };
  }
  const payouts = payoutConnectors();
  const adapter = systemName ?? payouts[0]?.systemName ?? null;
  if (!adapter) {
    return {
      ok: false,
      notSupported: true,
      message: 'no adapter in the payout registry can pay out',
      manualPath: 'staff pay out from the provider portal and record it',
    };
  }
  const { retryCount, notStatedInSource } = await retryPolicyAsync(storeId);
  const maximumAttempts = (retryCount === null ? 0 : retryCount) + 1;

  const lines = await lineRepo().getAllAsync((l) => Number(l.batchId) === Number(batch.id)
    && [LINE_STATE.Approved, LINE_STATE.Sent].includes(l.status));
  const results = [];
  for (const line of lines) {
    let attempts = Number(line.attempts ?? 0);
    let status = LINE_STATE.Sent;
    let reason = null;
    let providerRef = null;
    let retried = 0;

    /* eslint-disable no-await-in-loop */
    while (attempts < maximumAttempts) {
      attempts += 1;
      const answer = failure && attempts < maximumAttempts
        ? { ok: false, status: 'Failed', reason: failure }
        : await callAsync(adapter, 'Payout', {
          recipient: line.recipient,
          account: line.account,
          amount: line.amount,
          idempotencyKey: `${batch.id}:${line.rowNumber}:${attempts}`,
        });
      if (answer.notSupported) {
        status = LINE_STATE.Failed;
        reason = answer.message;
        break;
      }
      const failed = answer.ok === false || answer.status === 'Failed';
      if (!failed) {
        status = LINE_STATE.Succeeded;
        providerRef = answer.providerRef ?? null;
        reason = null;
        break;
      }
      status = LINE_STATE.Failed;
      reason = answer.reason ?? 'the provider refused the payout';
      if (!TRANSIENT.test(String(reason))) break;
      if (attempts >= maximumAttempts) break;
      retried += 1;
    }
    /* eslint-enable no-await-in-loop */

    const saved = await lineRepo().updateAsync({
      ...line,
      status,
      reason,
      providerRef,
      attempts,
      retries: retried,
      sentOnUtc: new Date().toISOString(),
      adapter,
    });
    results.push({
      rowNumber: saved.rowNumber,
      recipient: saved.recipient,
      amount: saved.amount,
      status: saved.status,
      reason: saved.reason,
      attempts: saved.attempts,
      retries: retried,
      providerRef: saved.providerRef,
    });
  }

  const succeeded = results.filter((r) => r.status === LINE_STATE.Succeeded).length;
  const saved = await batchRepo().updateAsync({
    ...batch,
    status: results.every((r) => r.status === LINE_STATE.Succeeded) ? BATCH_STATE.Closed : BATCH_STATE.Sent,
    sentBy: actor,
    sentOnUtc: new Date().toISOString(),
    adapter,
  });
  await auditAsync({
    event: 'AUD-PAY-002',
    area: 'PAY',
    feature: 'PRD-PAY-022',
    entity: 'DisbursementBatch',
    entityId: saved.id,
    actor,
    storeId,
    after: { sent: results.length, succeeded, adapter },
    note: 'a disbursement batch was sent through the payout registry',
  });
  return {
    ok: true,
    batch: saved,
    adapter,
    sentThrough: 'the Payout operation of the connector SDK (IC-PAY-01)',
    lines: results,
    succeeded,
    failed: results.length - succeeded,
    retryCount,
    retryCountNotStatedInSource: notStatedInSource,
    stateModel: SM_PAY_08,
  };
}

export async function batchesAsync({ storeId = 1 } = {}) {
  const rows = await batchRepo().getAllAsync((b) => Number(b.storeId ?? 1) === Number(storeId));
  const out = [];
  for (const batch of rows) {
    const lines = await lineRepo().getAllAsync((l) => Number(l.batchId) === Number(batch.id));
    out.push({
      ...batch,
      lines: lines.sort((a, b) => Number(a.rowNumber) - Number(b.rowNumber)),
      succeeded: lines.filter((l) => l.status === LINE_STATE.Succeeded).length,
      failed: lines.filter((l) => l.status === LINE_STATE.Failed).length,
    });
  }
  return out.reverse();
}

export async function disbursementViewAsync({ storeId = 1 } = {}) {
  return {
    batches: await batchesAsync({ storeId }),
    payoutRegistry: payoutConnectors().map((c) => ({ systemName: c.systemName, name: c.name })),
    retry: await retryPolicyAsync(storeId),
    states: Object.values(LINE_STATE),
    stateModel: SM_PAY_08,
    phase: 'P3',
    verificationContract: 'IC-INT-04 VerifyAccount (INT-008)',
  };
}
