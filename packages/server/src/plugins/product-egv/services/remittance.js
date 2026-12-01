// PRD-EGV-005 Government fee collection.
//
// Spec: docs/prd/modules/PRD-EGV.md section 7.5, SM-EGV-03; BR-EGV-009, BR-EGV-010, BR-EGV-013;
// IC-EGV-01; AUD-EGV-003.
//
// A paid fee line of an agency service becomes a RemittanceLine; batches, remittance references
// and agency confirmations follow SM-EGV-03. Everything is per agency: an agency user never sees
// another agency's lines. Both the refund path and the batching path take ILocker
// 'egv-remit-{VendorId}' and re-read the line status, as section 12.4 requires.

import { repository, plainRepository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { withLockAsync } from '../../../core/locker.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { sendEventAsync } from './notify.js';
import { featureEnabledAsync, featureOff } from './catalogue.js';

const now = () => new Date().toISOString();
const lineRepo = () => repository('RemittanceLine');
const batchRepo = () => repository('RemittanceBatch');
const formatRepo = () => repository('AgencyReportFormat');
const queueRepo = () => plainRepository('EgvFeeNotification');

export const REMITTANCE_VIEW = 'EGov.Remittance.View';
export const REMITTANCE_MANAGE = 'EGov.Remittance.CreateEditDelete';

export const lockKeyFor = (vendorId) => `egv-remit-${vendorId}`;

/** SM-EGV-03. */
export const LINE_STATE = {
  due: 'Due', batched: 'Batched', remitted: 'Remitted', confirmed: 'Confirmed', reversed: 'Reversed',
};
export const LINE_TYPES = ['Fee', 'Recovery'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

const agencyConnector = (systemName = null) => providers('IC-EGV-01')
  .find((p) => (systemName ? p.systemName === systemName : true)) ?? null;

/** IC-EGV-01: one adapter per agency declares the operations it supports. */
export function registerAgencyConnectors(mocks = {}) {
  const registered = [];
  for (const [systemName, adapter] of Object.entries(mocks)) {
    if (adapter?.category !== 'agency') continue;
    registerProvider('IC-EGV-01', {
      owner: 'Product.EGV',
      feature: 'PRD-EGV-005',
      external: true,
      systemName,
      ...adapter,
    });
    registered.push(systemName);
  }
  return registered;
}

/**
 * AC-EGV-005-01-01, BR-EGV-009: one line per paid order line of an agency service, for the fee
 * amount only - delivery fees are not the agency's.
 */
export async function createRemittanceLineAsync({
  applicationId, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-EGV-005', storeId)) return featureOff('PRD-EGV-005');
  const application = await repository('ServiceApplication').getByIdAsync(Number(applicationId));
  if (!application) return { ok: false, message: 'no such application' };
  const existing = await lineRepo().getOneAsync(
    (l) => Number(l.orderItemId) === Number(application.orderItemId) && l.type === 'Fee',
  );
  if (existing) return { ok: true, line: existing, created: false };
  const item = await repository('OrderItem').getByIdAsync(Number(application.orderItemId));
  const amount = Number(application.feeAmount ?? item?.unitPriceInclTax ?? item?.unitPrice ?? 0);
  const line = await lineRepo().insertAsync({
    vendorId: Number(application.vendorId),
    orderItemId: Number(application.orderItemId),
    applicationId: application.id,
    amount,
    type: 'Fee',
    status: LINE_STATE.due,
    batchId: null,
    deliveryFeesExcluded: true,
    createdOnUtc: now(),
  });
  await enqueueFeeNotificationAsync({ lineId: line.id, storeId });
  return {
    ok: true, line, created: true, stateModel: 'SM-EGV-03', rule: 'BR-EGV-009',
  };
}

/**
 * AC-EGV-005-02-01, IC-EGV-01 NotifyFeePaid: the notification is queued when the line becomes Due
 * and sent by the scheduled task; a failure is retried and listed for finance staff.
 */
export async function enqueueFeeNotificationAsync({ lineId, storeId = 1 }) {
  const line = await lineRepo().getByIdAsync(Number(lineId));
  if (!line) return { ok: false, message: 'no such remittance line' };
  const connector = await connectorForAsync(line.vendorId);
  if (!connector) {
    return { ok: true, queued: false, reason: `agency ${line.vendorId} has no active connector` };
  }
  const row = await queueRepo().insertAsync({
    lineId: line.id,
    vendorId: line.vendorId,
    applicationId: line.applicationId,
    amount: line.amount,
    systemName: connector.systemName,
    status: 'Queued',
    attempts: 0,
    createdOnUtc: now(),
  });
  return { ok: true, queued: true, notification: row, contract: 'IC-EGV-01' };
}

async function connectorForAsync(vendorId) {
  const format = await formatRepo().getOneAsync((f) => Number(f.vendorId) === Number(vendorId));
  const systemName = format?.connectorSystemName ?? null;
  if (!systemName) return null;
  const adapter = agencyConnector(systemName);
  return adapter ? { systemName, adapter } : null;
}

export async function runFeeNotificationTaskAsync({ storeId = 1, maxAttempts = null } = {}) {
  if (!await featureEnabledAsync('PRD-EGV-005', storeId)) {
    return { ok: true, skippedStore: storeId, rule: 'BR-EGV-014' };
  }
  const limit = maxAttempts ?? await getSettingAsync('egovsettings.connectorretrycount', storeId, null);
  const queued = await queueRepo().getAllAsync((q) => ['Queued', 'Retrying'].includes(q.status));
  const sent = [];
  const failed = [];
  for (const row of queued) {
    const connector = await connectorForAsync(row.vendorId);
    if (!connector) continue;
    const application = await repository('ServiceApplication').getByIdAsync(Number(row.applicationId));
    let answer = null;
    try {
      // eslint-disable-next-line no-await-in-loop
      answer = await connector.adapter.notifyFeePaidAsync({
        agencyId: row.vendorId,
        serviceId: application?.productId ?? null,
        applicationReference: row.applicationId,
        amount: row.amount,
        currency: 'MWK',
        paidOnUtc: row.createdOnUtc,
      });
    } catch (err) {
      answer = { status: 'failed', error: err.message };
    }
    const attempts = Number(row.attempts ?? 0) + 1;
    if (answer?.status === 'acknowledged' || answer?.status === 'Acknowledged') {
      // eslint-disable-next-line no-await-in-loop
      await queueRepo().updateAsync({
        ...row, status: 'Acknowledged', attempts, acknowledgedOnUtc: now(), reference: answer.reference ?? null,
      });
      sent.push(row.id);
    } else {
      const exhausted = limit !== null && attempts >= Number(limit);
      // eslint-disable-next-line no-await-in-loop
      await queueRepo().updateAsync({
        ...row,
        status: exhausted ? 'Failed' : 'Retrying',
        attempts,
        lastError: answer?.error ?? 'the agency did not acknowledge',
      });
      failed.push({ id: row.id, attempts, exhausted });
      if (exhausted) {
        // eslint-disable-next-line no-await-in-loop
        await sendEventAsync({
          code: 'Egv.Core.FeeNotificationFailed',
          to: 'finance@example.com',
          tokens: { Application: row.applicationId, Agency: row.vendorId, Attempts: attempts },
          storeId,
          feature: 'PRD-EGV-005',
        });
      }
    }
  }
  return {
    ok: true,
    sent: sent.length,
    failed,
    listedForFinance: failed.filter((f) => f.exhausted).length,
    retryCount: limit,
    ...(limit === null
      ? { _notStatedInSource: 'egovsettings.connectorretrycount - PRD-EGV section 10.2 states the retry count is a setting with no default' }
      : {}),
    task: 'EgvFeeNotificationTask',
  };
}

export const feeNotificationsAsync = () => queueRepo().getAllAsync();

/** AC-EGV-005-03-01: the batch. Only Due lines of that agency and period go in. */
export async function createBatchAsync({
  vendorId, periodFrom, periodTo, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-EGV-005', storeId)) return featureOff('PRD-EGV-005');
  if (!await authorizeAsync(REMITTANCE_MANAGE, customer)) return denied(REMITTANCE_MANAGE);
  const result = await withLockAsync(lockKeyFor(vendorId), async () => {
    const due = (await lineRepo().getAllAsync((l) => Number(l.vendorId) === Number(vendorId)))
      .filter((l) => l.status === LINE_STATE.due)
      .filter((l) => (periodFrom ? l.createdOnUtc >= periodFrom : true)
        && (periodTo ? l.createdOnUtc <= periodTo : true));
    if (due.length === 0) return { ok: false, message: 'no Due lines for that agency and period' };
    const total = Number(due.reduce((sum, l) => sum + Number(l.amount), 0).toFixed(2));
    const batch = await batchRepo().insertAsync({
      vendorId: Number(vendorId),
      periodFrom: periodFrom ?? null,
      periodTo: periodTo ?? null,
      total,
      lineCount: due.length,
      paymentReference: null,
      remittedOnUtc: null,
      confirmedOnUtc: null,
      createdBy: customer?.email ?? null,
      createdOnUtc: now(),
    });
    for (const line of due) {
      await lineRepo().updateAsync({ ...line, status: LINE_STATE.batched, batchId: batch.id });
    }
    return {
      ok: true, batch, lines: due.map((l) => l.id), total,
    };
  });
  if (result.ok !== true) return result;
  await auditAsync({
    event: 'AUD-EGV-003',
    area: 'EGV',
    feature: 'PRD-EGV-005',
    entity: 'RemittanceBatch',
    entityId: result.batch.id,
    actor: customer?.email ?? null,
    after: { total: result.total, lines: result.lines.length },
    storeId,
    note: 'remittance batch created',
  });
  return {
    ...result, lockKey: lockKeyFor(vendorId), stateModel: 'SM-EGV-03',
  };
}

/** AC-EGV-005-03-02: the payment reference, then the agency confirmation. */
export async function recordRemittanceAsync({
  batchId, paymentReference, remittedOnUtc = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(REMITTANCE_MANAGE, customer)) return denied(REMITTANCE_MANAGE);
  if (!paymentReference) return { ok: false, message: 'the payment reference is required' };
  const batch = await batchRepo().getByIdAsync(Number(batchId));
  if (!batch) return { ok: false, message: 'no such batch' };
  const saved = await batchRepo().updateAsync({
    ...batch, paymentReference, remittedOnUtc: remittedOnUtc ?? now(),
  });
  const lines = await lineRepo().getAllAsync((l) => Number(l.batchId) === Number(batchId));
  for (const line of lines) {
    if (line.status === LINE_STATE.batched) {
      await lineRepo().updateAsync({ ...line, status: LINE_STATE.remitted });
    }
  }
  await auditAsync({
    event: 'AUD-EGV-003',
    area: 'EGV',
    feature: 'PRD-EGV-005',
    entity: 'RemittanceBatch',
    entityId: batch.id,
    actor: customer?.email ?? null,
    before: { status: 'Batched' },
    after: { paymentReference, status: 'Remitted' },
    storeId,
  });
  return {
    ok: true, batch: saved, lines: lines.map((l) => l.id), lineStatus: LINE_STATE.remitted,
  };
}

export async function recordConfirmationAsync({
  batchId, source = 'manual', signature = null, customer = null, storeId = 1,
}) {
  if (source === 'manual' && !await authorizeAsync(REMITTANCE_MANAGE, customer)) {
    return denied(REMITTANCE_MANAGE);
  }
  const batch = await batchRepo().getByIdAsync(Number(batchId));
  if (!batch) return { ok: false, message: 'no such batch' };
  if (source === 'connector') {
    const connector = await connectorForAsync(batch.vendorId);
    const valid = connector
      ? await connector.adapter.verifyConfirmationAsync({ batchId: batch.id, signature })
      : { valid: false };
    if (valid?.valid !== true) {
      await auditAsync({
        event: 'AUD-EGV-003',
        area: 'EGV',
        feature: 'PRD-EGV-005',
        entity: 'RemittanceBatch',
        entityId: batch.id,
        actor: 'the agency connector',
        outcome: 'rejected',
        after: { signature: 'invalid' },
        storeId,
        note: 'remittance confirmation rejected: the signature is not valid',
      });
      return {
        ok: false, rejected: true, message: 'The confirmation signature is not valid.', audited: true,
      };
    }
  }
  const saved = await batchRepo().updateAsync({ ...batch, confirmedOnUtc: now(), confirmedBy: source });
  const lines = await lineRepo().getAllAsync((l) => Number(l.batchId) === Number(batchId));
  for (const line of lines) {
    if (line.status === LINE_STATE.remitted) {
      await lineRepo().updateAsync({ ...line, status: LINE_STATE.confirmed });
    }
  }
  await auditAsync({
    event: 'AUD-EGV-003',
    area: 'EGV',
    feature: 'PRD-EGV-005',
    entity: 'RemittanceBatch',
    entityId: batch.id,
    actor: customer?.email ?? 'the agency connector',
    after: { status: 'Confirmed', source },
    storeId,
  });
  return {
    ok: true, batch: saved, lineStatus: LINE_STATE.confirmed, source,
  };
}

/**
 * AC-EGV-005-01-02 and 01-03, BR-EGV-009: a refund before batching reverses the line; a refund
 * after remittance leaves it and creates a negative recovery line as Due.
 */
export async function onRefundCompletedAsync({
  orderItemId, amount = null, storeId = 1,
}) {
  const line = await lineRepo().getOneAsync(
    (l) => Number(l.orderItemId) === Number(orderItemId) && l.type === 'Fee',
  );
  if (!line) return { ok: true, handled: false, reason: 'no remittance line for that order line' };
  return withLockAsync(lockKeyFor(line.vendorId), async () => {
    // section 12.4: re-read the status inside the lock
    const current = await lineRepo().getByIdAsync(line.id);
    if (current.status === LINE_STATE.due) {
      const saved = await lineRepo().updateAsync({ ...current, status: LINE_STATE.reversed, reversedOnUtc: now() });
      return {
        ok: true,
        handled: true,
        line: saved,
        reversed: true,
        batched: false,
        lockKey: lockKeyFor(line.vendorId),
        rule: 'BR-EGV-009',
      };
    }
    if ([LINE_STATE.remitted, LINE_STATE.confirmed].includes(current.status)) {
      const recovery = await lineRepo().insertAsync({
        vendorId: current.vendorId,
        orderItemId: current.orderItemId,
        applicationId: current.applicationId,
        amount: -Math.abs(Number(amount ?? current.amount)),
        type: 'Recovery',
        status: LINE_STATE.due,
        batchId: null,
        recoveryOf: current.id,
        createdOnUtc: now(),
      });
      return {
        ok: true,
        handled: true,
        line: current,
        lineUnchanged: current.status,
        recoveryLine: recovery,
        lockKey: lockKeyFor(current.vendorId),
        rule: 'BR-EGV-009',
      };
    }
    return {
      ok: true, handled: false, line: current, reason: `the line is ${current.status}`,
    };
  });
}

/* ---------------------------------------------------------------------- the reports -------- */

export async function saveReportFormatAsync({
  vendorId, columns = [], fileType = 'csv', connectorSystemName = null, customer = null,
}) {
  if (!await authorizeAsync(REMITTANCE_MANAGE, customer)
      && !await authorizeAsync('EGov.AgencyUsers.CreateEditDelete', customer)) {
    return denied(REMITTANCE_MANAGE);
  }
  const existing = await formatRepo().getOneAsync((f) => Number(f.vendorId) === Number(vendorId));
  const row = {
    vendorId: Number(vendorId), columns, fileType, connectorSystemName,
  };
  const saved = existing
    ? await formatRepo().updateAsync({ ...existing, ...row })
    : await formatRepo().insertAsync({ ...row, createdOnUtc: now() });
  return { ok: true, format: saved };
}

export const reportFormatsAsync = () => formatRepo().getAllAsync();

/**
 * AC-EGV-005-04-01 and 04-02: the report, in the configured format, per service and application
 * reference, and only for the own agency when an agency user runs it.
 */
export async function remittanceReportAsync({
  vendorId = null, periodFrom = null, periodTo = null, send = false, customer = null, storeId = 1,
}) {
  if (!await featureEnabledAsync('PRD-EGV-005', storeId)) return featureOff('PRD-EGV-005');
  if (!await authorizeAsync(REMITTANCE_VIEW, customer)) return denied(REMITTANCE_VIEW);
  const agencyUser = Boolean(customer?.vendorId) && !(customer?.roles ?? []).includes('Administrators');
  const scope = agencyUser ? Number(customer.vendorId) : (vendorId === null ? null : Number(vendorId));
  const format = scope !== null ? await formatRepo().getOneAsync((f) => Number(f.vendorId) === scope) : null;
  const lines = (await lineRepo().getAllAsync((l) => (scope === null ? true : Number(l.vendorId) === scope)))
    .filter((l) => (periodFrom ? l.createdOnUtc >= periodFrom : true)
      && (periodTo ? l.createdOnUtc <= periodTo : true));
  const rows = [];
  for (const line of lines) {
    const application = await repository('ServiceApplication').getByIdAsync(Number(line.applicationId));
    const product = application
      ? await repository('Product').getByIdAsync(Number(application.productId))
      : null;
    rows.push({
      agencyId: line.vendorId,
      service: product?.name ?? null,
      applicationReference: line.applicationId,
      amount: Number(line.amount),
      type: line.type,
      status: line.status,
    });
  }
  const sum = (predicate) => Number(rows.filter(predicate).reduce((t, r) => t + r.amount, 0).toFixed(2));
  const totals = {
    collected: sum((r) => r.type === 'Fee' && r.status !== LINE_STATE.reversed),
    refunded: sum((r) => r.status === LINE_STATE.reversed || r.type === 'Recovery'),
    remitted: sum((r) => [LINE_STATE.remitted, LINE_STATE.confirmed].includes(r.status)),
    outstanding: sum((r) => [LINE_STATE.due, LINE_STATE.batched].includes(r.status)),
  };
  const perService = {};
  for (const row of rows) {
    const key = row.service ?? 'unknown';
    perService[key] = perService[key] ?? {
      collected: 0, refunded: 0, remitted: 0, outstanding: 0, applications: [],
    };
    if (row.type === 'Fee' && row.status !== LINE_STATE.reversed) perService[key].collected += row.amount;
    if (row.status === LINE_STATE.reversed || row.type === 'Recovery') perService[key].refunded += row.amount;
    if ([LINE_STATE.remitted, LINE_STATE.confirmed].includes(row.status)) perService[key].remitted += row.amount;
    if ([LINE_STATE.due, LINE_STATE.batched].includes(row.status)) perService[key].outstanding += row.amount;
    perService[key].applications.push(row.applicationReference);
  }
  let sentToAgency = null;
  if (send === true && scope !== null) {
    const connector = await connectorForAsync(scope);
    sentToAgency = connector
      ? await connector.adapter.remittanceReportAsync({
        agencyId: scope, periodFrom, periodTo, lines: rows, format: format?.fileType ?? 'csv',
      })
      : { status: 'no connector' };
  }
  return {
    ok: true,
    scopedToAgency: agencyUser ? scope : null,
    agencyId: scope,
    format: format ? { columns: format.columns, fileType: format.fileType } : null,
    rows,
    perService,
    totals,
    sentToAgency,
    contract: 'IC-EGV-01',
    rule: 'BR-EGV-010',
    ...(format === null && scope !== null
      ? { _notStatedInSource: 'AgencyReportFormat (columns, file type) - PRD-EGV section 9 says the format per agency is not stated in source' }
      : {}),
  };
}

export const linesAsync = (filter = {}) => lineRepo().getAllAsync(
  (l) => (filter.vendorId ? Number(l.vendorId) === Number(filter.vendorId) : true)
    && (filter.status ? l.status === filter.status : true),
);
export const batchesAsync = (filter = {}) => batchRepo().getAllAsync(
  (b) => (filter.vendorId ? Number(b.vendorId) === Number(filter.vendorId) : true),
);
export const lineAsync = (id) => lineRepo().getByIdAsync(Number(id));
