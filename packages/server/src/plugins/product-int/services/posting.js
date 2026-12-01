// PRD-INT-005 posting to the ERP and PRD-INT-006 the SAGE 200 adapter. SM-INT-03.
//
// BR-INT-010: the consumer of OrderPaidEvent / OrderRefundedEvent only enqueues a posting; the
// posting task sends it. BR-INT-021: a posting is idempotent per external key, and
// GetPostingStatus is called before a re-post (section 12.4). BR-INT-022: a batch is final only
// when the external system acknowledges it, and a period is Reconciled only when no exception is
// open.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { subscribe } from '../../../core/events.js';
import { sendAsync } from '../../../core/messages.js';
import { withLockAsync } from '../../../core/locker.js';
import { connectorAsync, adapterFor, runOperationAsync } from './connectors.js';
import { recordExchangeAsync } from './outbox.js';

const now = () => new Date().toISOString();
const batchRepo = () => repository('PostingBatch');
const lineRepo = () => repository('PostingLine');
const exceptionRepo = () => repository('PostingException');
const queueRepo = () => repository('PostingQueueItem');

export const POSTING_VIEW = 'Integrations.Core.Posting.View';
export const POSTING_EDIT = 'Integrations.Core.Posting.CreateEditDelete';

/** SM-INT-03. */
export const POSTING_STATE = {
  open: 'Open',
  ready: 'Ready',
  posted: 'Posted',
  failed: 'Failed',
  exceptions: 'Exceptions',
  reconciled: 'Reconciled',
};

/** The posting types the chapter names for a sales ledger. */
export const POSTING_TYPES = ['Sales', 'Payments', 'Refunds'];

export const POSTING_MODES = ['per order', 'summarised'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* --------------------------------------------------------------------- the consumers ------ */

/**
 * AC-INT-005-01-01 and 01-02: the consumer enqueues, nothing more. One queue item per order and
 * posting type; its external key makes the posting idempotent (BR-INT-021).
 */
export async function enqueuePostingAsync({
  order, postingType = 'Sales', systemName = null, storeId = 1,
}) {
  const connector = systemName
    ? await connectorAsync(systemName)
    : (await repository('ConnectorConfig').getAllAsync((c) => c.isActive === true
      && ['ERP', 'SAGE200'].includes(c.adapterType)
      && Number(c.storeId) === Number(storeId)))[0] ?? null;
  if (!connector) {
    return { enqueued: false, reason: 'no finance connector is active for this store' };
  }
  if (connector.postingEnabledFor && !connector.postingEnabledFor.includes(postingType)) {
    return { enqueued: false, reason: `posting is not enabled for ${postingType}` };
  }
  const externalKey = `${connector.systemName}:${postingType}:${order.orderNumber ?? order.id}`;
  const already = await queueRepo().getOneAsync((q) => q.externalKey === externalKey);
  if (already) return { enqueued: false, alreadyQueued: true, item: already, rule: 'BR-INT-021' };
  const item = await queueRepo().insertAsync({
    systemName: connector.systemName,
    postingType,
    orderId: Number(order.id),
    orderNumber: order.orderNumber ?? null,
    amount: Number(order.total ?? 0),
    tax: Number(order.taxTotal ?? order.tax ?? 0),
    currency: order.currencyCode ?? null,
    externalKey,
    status: 'Queued',
    enqueuedOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    enqueued: true, item, consumersOnlyEnqueue: true, rule: 'BR-INT-010',
  };
}

export function registerPostingConsumers() {
  subscribe('OrderPaidEvent', {
    area: 'INT',
    feature: 'PRD-INT-005',
    name: 'sales posting consumer',
    fn: async (payload) => {
      const order = payload?.order ?? payload;
      if (!order?.id) return;
      await enqueuePostingAsync({
        order, postingType: 'Sales', storeId: order.storeId ?? 1,
      });
    },
  });
  subscribe('OrderRefundedEvent', {
    area: 'INT',
    feature: 'PRD-INT-005',
    name: 'refund posting consumer',
    fn: async (payload) => {
      const order = payload?.order ?? payload;
      if (!order?.id) return;
      await enqueuePostingAsync({
        order, postingType: 'Refunds', storeId: order.storeId ?? 1,
      });
    },
  });
  return { consumers: 2 };
}

/* ----------------------------------------------------------------------- the batches ------ */

async function batchForAsync({
  systemName, postingType, periodStart, periodEnd, storeId,
}) {
  const existing = await batchRepo().getOneAsync((b) => b.systemName === systemName
    && b.postingType === postingType
    && b.periodStart === periodStart
    && b.periodEnd === periodEnd);
  if (existing) return existing;
  return batchRepo().insertAsync({
    systemName,
    postingType,
    periodStart,
    periodEnd,
    amount: 0,
    status: POSTING_STATE.open,
    externalReference: null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
}

const periodOf = (at, period) => {
  const date = new Date(at);
  if (period === 'day') {
    const day = date.toISOString().slice(0, 10);
    return { periodStart: `${day}T00:00:00.000Z`, periodEnd: `${day}T23:59:59.999Z` };
  }
  if (period === 'week') {
    const start = new Date(date);
    start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
    start.setUTCHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 6);
    end.setUTCHours(23, 59, 59, 999);
    return { periodStart: start.toISOString(), periodEnd: end.toISOString() };
  }
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0, 23, 59, 59, 999));
  return { periodStart: start.toISOString(), periodEnd: end.toISOString() };
};

/**
 * AC-INT-005-01-03 and AC-INT-006-01-01: the posting period closes. In summarised mode one batch
 * per period and posting type is made Ready; in per-order mode one batch per order. The period is
 * a setting with no default, so a connector states it.
 */
export async function closePeriodAsync({
  systemName, at = new Date(), storeId = 1, customer = null, system = false,
}) {
  if (!system && !await authorizeAsync(POSTING_EDIT, customer)) return denied(POSTING_EDIT);
  const connector = await connectorAsync(systemName);
  if (!connector) return { ok: false, message: `no connector is configured as ${systemName}` };
  const mode = connector.postingMode
    ?? await getSettingAsync('int.erp.postingmode', storeId);
  const period = connector.postingPeriod
    ?? await getSettingAsync('int.erp.postingperiod', storeId);
  if (!mode) {
    return {
      ok: false,
      refused: true,
      message: 'the posting mode is not configured (int.erp.postingmode)',
      notStatedInSource: ['int.erp.postingmode'],
      modes: POSTING_MODES,
    };
  }
  if (mode === 'summarised' && !period) {
    return {
      ok: false,
      refused: true,
      message: 'the posting period is not configured (int.erp.postingperiod)',
      notStatedInSource: ['int.erp.postingperiod'],
    };
  }
  const queued = await queueRepo().getAllAsync((q) => q.systemName === systemName
    && q.status === 'Queued');
  const batches = [];
  if (mode === 'summarised') {
    const { periodStart, periodEnd } = periodOf(at, period);
    const byType = new Map();
    for (const item of queued) {
      byType.set(item.postingType, [...(byType.get(item.postingType) ?? []), item]);
    }
    for (const [postingType, items] of byType) {
      const batch = await batchForAsync({
        systemName, postingType, periodStart, periodEnd, storeId,
      });
      for (const item of items) {
        await lineRepo().insertAsync({
          batchId: batch.id,
          orderId: item.orderId,
          orderNumber: item.orderNumber,
          amount: item.amount,
          tax: item.tax,
          summaryKey: `${postingType}:${periodStart.slice(0, 10)}`,
        });
        await queueRepo().updateAsync({ ...item, status: 'Batched', batchId: batch.id });
      }
      const amount = items.reduce((sum, i) => sum + Number(i.amount ?? 0), 0);
      batches.push(await batchRepo().updateAsync({
        ...batch,
        amount,
        lineCount: items.length,
        status: POSTING_STATE.ready,
        readyOnUtc: now(),
      }));
    }
  } else {
    for (const item of queued) {
      const batch = await batchForAsync({
        systemName,
        postingType: item.postingType,
        periodStart: item.enqueuedOnUtc,
        periodEnd: item.enqueuedOnUtc,
        storeId,
      });
      await lineRepo().insertAsync({
        batchId: batch.id,
        orderId: item.orderId,
        orderNumber: item.orderNumber,
        amount: item.amount,
        tax: item.tax,
        summaryKey: null,
      });
      await queueRepo().updateAsync({ ...item, status: 'Batched', batchId: batch.id });
      batches.push(await batchRepo().updateAsync({
        ...batch,
        amount: Number(item.amount ?? 0),
        lineCount: 1,
        status: POSTING_STATE.ready,
        readyOnUtc: now(),
      }));
    }
  }
  return {
    ok: true,
    mode,
    period: mode === 'summarised' ? period : null,
    batches,
    onePerPeriodAndType: mode === 'summarised',
    state: POSTING_STATE.ready,
  };
}

/**
 * The posting task. It sends each Ready batch through IC-INT-03 PostDocument with the batch's
 * idempotency key, stores the external reference and makes the batch Posted; a rejection makes it
 * Failed with the reason, lists it in the posting exceptions and changes no order
 * (AC-INT-005-01-04, AC-INT-006-01-02).
 */
export async function runPostingTaskAsync({
  systemName, at = new Date(), storeId = 1,
}) {
  return withLockAsync(`int-posting-${systemName}`, async () => {
    const connector = await connectorAsync(systemName);
    if (!connector || connector.isActive !== true) {
      return { ok: false, error: 'AdapterInactive', systemName, sent: 0 };
    }
    const adapter = adapterFor(systemName);
    const ready = await batchRepo().getAllAsync((b) => b.systemName === systemName
      && b.status === POSTING_STATE.ready);
    const posted = [];
    const failed = [];
    for (const batch of ready) {
      const lines = await lineRepo().getAllAsync((l) => Number(l.batchId) === Number(batch.id));
      const idempotencyKey = `${systemName}:${batch.postingType}:${batch.periodStart}:${batch.periodEnd}`;
      // BR-INT-021 and section 12.4: ask before a re-post
      if (batch.attempts > 0 && adapter?.fn) {
        const already = await adapter.fn({
          operation: 'GetPostingStatus', payload: { idempotencyKey }, config: connector,
        }).catch(() => null);
        if (already?.status === 'Posted') {
          posted.push(await batchRepo().updateAsync({
            ...batch,
            status: POSTING_STATE.posted,
            externalReference: already.reference ?? batch.externalReference,
            postedOnUtc: now(),
            duplicateAvoided: true,
          }));
          continue;
        }
      }
      const started = Date.now();
      const answer = adapter?.fn
        ? await adapter.fn({
          operation: 'PostDocument',
          payload: {
            postingType: batch.postingType,
            periodStart: batch.periodStart,
            periodEnd: batch.periodEnd,
            amount: batch.amount,
            tax: lines.reduce((sum, l) => sum + Number(l.tax ?? 0), 0),
            lines: lines.map((l) => ({
              orderNumber: l.orderNumber, amount: l.amount, tax: l.tax, summaryKey: l.summaryKey,
            })),
            idempotencyKey,
          },
          config: connector,
        }).catch((err) => ({ ok: false, message: err.message }))
        : { ok: false, message: `no adapter is installed for ${systemName}` };
      await recordExchangeAsync({
        integration: systemName, ok: answer?.ok !== false, latencyMs: Date.now() - started, storeId,
      });
      if (answer?.ok === false || !answer?.reference) {
        const reason = answer?.message ?? 'the posting was not acknowledged';
        const row = await batchRepo().updateAsync({
          ...batch,
          status: POSTING_STATE.failed,
          attempts: Number(batch.attempts ?? 0) + 1,
          lastError: reason,
          failedOnUtc: now(),
        });
        failed.push(row);
        await exceptionRepo().insertAsync({
          batchId: batch.id,
          systemName,
          kind: 'posting rejected',
          difference: null,
          reason,
          note: null,
          resolvedBy: null,
          createdOnUtc: now(),
        });
        await notifyFinanceAsync({
          event: 'Int.Core.PostingFailed',
          tokens: { systemName, postingType: batch.postingType, reason },
          storeId,
        });
        continue;
      }
      posted.push(await batchRepo().updateAsync({
        ...batch,
        status: POSTING_STATE.posted,
        attempts: Number(batch.attempts ?? 0) + 1,
        externalReference: answer.reference,
        postedOnUtc: now(),
        lastError: null,
      }));
    }
    return {
      ok: true,
      systemName,
      posted,
      failed,
      ordersChanged: 0,
      idempotent: true,
      rule: 'BR-INT-021',
    };
  });
}

/** SM-INT-03: a Failed batch is re-posted; a manual re-post is audited (AUD-INT-005). */
export async function rePostAsync({
  batchId, customer = null, byRetryPolicy = false, storeId = 1,
}) {
  if (!byRetryPolicy && !await authorizeAsync(POSTING_EDIT, customer)) return denied(POSTING_EDIT);
  const batch = await batchRepo().getByIdAsync(batchId);
  if (!batch) return { ok: false, message: 'no such batch' };
  if (batch.status !== POSTING_STATE.failed) {
    return {
      ok: false, refused: true, rule: 'SM-INT-03', state: batch.status, message: 'only a failed batch is re-posted',
    };
  }
  const updated = await batchRepo().updateAsync({ ...batch, status: POSTING_STATE.ready });
  if (!byRetryPolicy) {
    await auditAsync({
      event: 'AUD-INT-005',
      area: 'INT',
      feature: 'PRD-INT-006',
      entity: 'PostingBatch',
      entityId: batchId,
      actor: customer?.email ?? null,
      storeId,
      before: { status: batch.status },
      after: { status: POSTING_STATE.ready },
      note: 'posting batch re-posted',
    });
  }
  return {
    ok: true, batch: updated, state: updated.status, audit: byRetryPolicy ? null : 'AUD-INT-005',
  };
}

/* ------------------------------------------------------------------ the reconciliation ---- */

/**
 * AC-INT-006-02-01: platform totals per period and posting type are compared with the totals read
 * back from the external system (or imported from its file); each difference is an exception.
 */
export async function reconcileAsync({
  systemName, totalsFromExternal = null, customer = null, system = false, storeId = 1,
}) {
  if (!system && !await authorizeAsync(POSTING_VIEW, customer)) return denied(POSTING_VIEW);
  const connector = await connectorAsync(systemName);
  const adapter = adapterFor(systemName);
  const batches = await batchRepo().getAllAsync((b) => b.systemName === systemName
    && [POSTING_STATE.posted, POSTING_STATE.exceptions].includes(b.status));
  const rows = [];
  for (const batch of batches) {
    const external = totalsFromExternal
      ? totalsFromExternal.find((t) => t.postingType === batch.postingType
        && t.periodStart === batch.periodStart)
      : await (adapter?.fn
        ? adapter.fn({
          operation: 'GetTotals',
          payload: { postingType: batch.postingType, periodStart: batch.periodStart, periodEnd: batch.periodEnd },
          config: connector,
        }).catch(() => null)
        : null);
    const externalAmount = external?.amount === undefined || external?.amount === null
      ? null
      : Number(external.amount);
    if (externalAmount === null) {
      rows.push({
        batchId: batch.id, postingType: batch.postingType, compared: false, reason: 'no total was read back',
      });
      continue;
    }
    const difference = Number((Number(batch.amount) - externalAmount).toFixed(2));
    if (difference !== 0) {
      const existing = await exceptionRepo().getOneAsync((e) => Number(e.batchId) === Number(batch.id)
        && e.kind === 'total differs'
        && !e.resolvedBy);
      if (!existing) {
        await exceptionRepo().insertAsync({
          batchId: batch.id,
          systemName,
          kind: 'total differs',
          difference,
          platformAmount: Number(batch.amount),
          externalAmount,
          reason: `the platform holds ${batch.amount} and ${systemName} holds ${externalAmount}`,
          note: null,
          resolvedBy: null,
          createdOnUtc: now(),
        });
      }
      await batchRepo().updateAsync({ ...batch, status: POSTING_STATE.exceptions });
      rows.push({
        batchId: batch.id, postingType: batch.postingType, compared: true, difference,
      });
      continue;
    }
    const open = await exceptionRepo().getAllAsync((e) => Number(e.batchId) === Number(batch.id)
      && !e.resolvedBy);
    await batchRepo().updateAsync({
      ...batch,
      status: open.length ? POSTING_STATE.exceptions : POSTING_STATE.reconciled,
      reconciledOnUtc: open.length ? null : now(),
    });
    rows.push({
      batchId: batch.id, postingType: batch.postingType, compared: true, difference: 0,
    });
  }
  const exceptions = await exceptionRepo().getAllAsync((e) => e.systemName === systemName && !e.resolvedBy);
  if (exceptions.length) {
    await notifyFinanceAsync({
      event: 'Int.Core.ReconciliationExceptions',
      tokens: { systemName, exceptions: exceptions.length },
      storeId,
    });
  }
  return {
    ok: true, systemName, compared: rows, exceptions, rule: 'BR-INT-022',
  };
}

/**
 * AC-INT-006-02-02: resolving an exception needs a note, the resolution is audited
 * (AUD-INT-005), and when no exception is open the batch becomes Reconciled.
 */
export async function resolveExceptionAsync({
  exceptionId, note = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(POSTING_EDIT, customer)) return denied(POSTING_EDIT);
  const row = await exceptionRepo().getByIdAsync(exceptionId);
  if (!row) return { ok: false, message: 'no such exception' };
  if (row.resolvedBy) return { ok: false, message: 'that exception is resolved already' };
  if (!String(note ?? '').trim()) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Int.ReasonRequired',
      message: 'Enter a reason before you continue.',
      nothingChanged: true,
    };
  }
  const resolved = await exceptionRepo().updateAsync({
    ...row, note, resolvedBy: customer?.email ?? null, resolvedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-INT-005',
    area: 'INT',
    feature: 'PRD-INT-006',
    entity: 'PostingException',
    entityId: exceptionId,
    actor: customer?.email ?? null,
    storeId,
    after: { note, difference: row.difference, amounts: { platform: row.platformAmount, external: row.externalAmount } },
    note: 'reconciliation exception resolved',
  });
  const batch = await batchRepo().getByIdAsync(row.batchId);
  let batchState = batch?.status ?? null;
  if (batch) {
    const open = await exceptionRepo().getAllAsync((e) => Number(e.batchId) === Number(batch.id)
      && !e.resolvedBy);
    if (!open.length) {
      const updated = await batchRepo().updateAsync({
        ...batch, status: POSTING_STATE.reconciled, reconciledOnUtc: now(),
      });
      batchState = updated.status;
    }
  }
  return {
    ok: true, exception: resolved, batchState, audit: 'AUD-INT-005', rule: 'BR-INT-022',
  };
}

export async function postingBatchesAsync({
  systemName = null, customer = null, storeId = null,
} = {}) {
  if (customer !== null && !await authorizeAsync(POSTING_VIEW, customer)) return denied(POSTING_VIEW);
  const rows = await batchRepo().getAllAsync((b) => (systemName === null ? true : b.systemName === systemName)
    && (storeId === null ? true : Number(b.storeId) === Number(storeId)));
  const out = [];
  for (const batch of rows) {
    out.push({
      ...batch,
      lines: await lineRepo().getAllAsync((l) => Number(l.batchId) === Number(batch.id)),
      openExceptions: (await exceptionRepo().getAllAsync((e) => Number(e.batchId) === Number(batch.id)
        && !e.resolvedBy)).length,
    });
  }
  return out;
}

export async function postingExceptionsAsync({
  systemName = null, openOnly = true, customer = null,
} = {}) {
  if (customer !== null && !await authorizeAsync(POSTING_VIEW, customer)) return denied(POSTING_VIEW);
  return exceptionRepo().getAllAsync((e) => (systemName === null ? true : e.systemName === systemName)
    && (openOnly ? !e.resolvedBy : true));
}

async function notifyFinanceAsync({ event, tokens, storeId }) {
  const finance = await repository('Customer').getAllAsync((c) => (c.roles ?? []).includes('Finance')
    && c.active !== false && !c.deleted);
  if (!finance.length) return { notified: false };
  await sendAsync({
    event,
    to: finance.map((c) => c.email),
    tokens,
    storeId,
    feature: 'PRD-INT-006',
  }).catch(() => null);
  return { notified: true, to: finance.map((c) => c.email) };
}

/** The posting and reconciliation report of section 14.1. */
export async function postingReportAsync({ systemName = null, customer = null } = {}) {
  if (customer !== null && !await authorizeAsync(POSTING_VIEW, customer)) return denied(POSTING_VIEW);
  const batches = await postingBatchesAsync({ systemName });
  return {
    ok: true,
    report: 'Posting and reconciliation',
    rows: batches.map((b) => ({
      systemName: b.systemName,
      postingType: b.postingType,
      periodStart: b.periodStart,
      periodEnd: b.periodEnd,
      amount: b.amount,
      status: b.status,
      externalReference: b.externalReference,
      openExceptions: b.openExceptions,
    })),
    states: Object.values(POSTING_STATE),
  };
}

export { runOperationAsync };
