// PRD-INT-004 Integration health and retries - the one outbox (IC-INT-09), SM-INT-01.
//
// BR-INT-015 one outbox: every outbound message the product sends to an external system is an
// IntegrationMessage, written by INT or by another module through IC-INT-09 Enqueue, and follows
// the same retry, dead-letter and replay rules. Callers today: IAM-019 (account sync,
// BR-IAM-100), INV-012 (stock sync, BR-INV-090) and INT-003 webhook delivery.
// BR-INT-010 consumers only enqueue: delivery runs in the scheduled task, never in a consumer.
// BR-INT-013 at least once: a retry keeps the message id, and no message is removed before it is
// Delivered or Discarded by a person.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { registerProvider } from '../../../core/providers.js';
import { withLockAsync } from '../../../core/locker.js';
import { sendAsync } from '../../../core/messages.js';

const now = () => new Date().toISOString();
const messageRepo = () => repository('IntegrationMessage');
const sampleRepo = () => repository('IntegrationHealthSample');
const integrationRepo = () => repository('IntegrationHealthState');

export const MESSAGES_VIEW = 'Integrations.Core.Messages.View';
export const MESSAGES_REPLAY = 'Integrations.Core.Messages.Replay';

/** SM-INT-01. Only these transitions are allowed; any other is rejected and logged. */
export const MESSAGE_STATE = {
  queued: 'Queued',
  sending: 'Sending',
  retryWaiting: 'RetryWaiting',
  delivered: 'Delivered',
  deadLettered: 'DeadLettered',
  discarded: 'Discarded',
};

export const DELIVERY_TASK_LOCK = 'int-delivery-task';
export const HEALTH_TASK_LOCK = 'int-health-task';

const ALLOWED = {
  [MESSAGE_STATE.queued]: [MESSAGE_STATE.sending],
  [MESSAGE_STATE.sending]: [
    MESSAGE_STATE.delivered, MESSAGE_STATE.retryWaiting, MESSAGE_STATE.deadLettered,
  ],
  [MESSAGE_STATE.retryWaiting]: [MESSAGE_STATE.sending],
  [MESSAGE_STATE.deadLettered]: [MESSAGE_STATE.queued, MESSAGE_STATE.discarded],
  [MESSAGE_STATE.delivered]: [],
  [MESSAGE_STATE.discarded]: [],
};

export const transitionAllowed = (from, to) => (ALLOWED[from] ?? []).includes(to);

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ------------------------------------------------------------------ the retry policy ------ */

/**
 * AC-INT-004-02-01: the delays and the number of attempts are settings with no default
 * ("settings, defaults not stated"), so a client pack states them and the prototype states
 * nothing of its own.
 */
export async function retryPolicyAsync({ storeId = 1 } = {}) {
  const maxAttempts = await getSettingAsync('int.retry.maxattempts', storeId);
  const delays = await getSettingAsync('int.retry.delayseconds', storeId);
  const timeout = await getSettingAsync('int.webhook.timeoutseconds', storeId);
  return {
    maxAttempts: maxAttempts === undefined || maxAttempts === null ? null : Number(maxAttempts),
    delaySeconds: Array.isArray(delays) ? delays.map(Number) : null,
    timeoutSeconds: timeout === undefined || timeout === null ? null : Number(timeout),
    states: Object.values(MESSAGE_STATE),
    deadLetterEvent: 'Int.Core.MessageDeadLettered',
    permissionToReplay: MESSAGES_REPLAY,
    notStatedInSource: ['int.retry.maxattempts', 'int.retry.delayseconds', 'int.webhook.timeoutseconds'],
  };
}

const delayFor = (attempt, policy) => {
  if (!policy.delaySeconds?.length) return 0;
  const index = Math.min(attempt - 1, policy.delaySeconds.length - 1);
  return Number(policy.delaySeconds[index]);
};

/* -------------------------------------------------------------- IC-INT-09 Enqueue -------- */

/**
 * IC-INT-09 Enqueue(channel, event type, entity name and id, payload, correlation id).
 * The message is created Queued (SM-INT-01) with its message id; nothing is sent here.
 */
export async function enqueueAsync({
  channel,
  messageType = null,
  eventType = null,
  payload = null,
  feature = null,
  direction = 'Outbound',
  entityName = null,
  entityId = null,
  correlationId = null,
  subscriptionId = null,
  ownerEmail = null,
  maxAttempts = null,
  idempotencyKey = null,
  storeId = 1,
}) {
  const type = messageType ?? eventType;
  if (!channel) {
    return { ok: false, refused: true, message: 'Unknown channel', contract: 'IC-INT-09 Enqueue' };
  }
  if (idempotencyKey) {
    // BR-INT-021 idempotent per external key: the same key is not enqueued twice
    const already = await messageRepo().getOneAsync((m) => m.idempotencyKey === idempotencyKey);
    if (already) return { ...already, alreadyEnqueued: true };
  }
  const policy = await retryPolicyAsync({ storeId });
  return messageRepo().insertAsync({
    channel,
    messageType: type,
    eventType: type,
    payload,
    feature,
    direction,
    entityName,
    entityId: entityId === null ? null : String(entityId),
    correlationId,
    subscriptionId,
    ownerEmail,
    idempotencyKey,
    status: MESSAGE_STATE.queued,
    attempts: 0,
    maxAttempts: maxAttempts === null ? policy.maxAttempts : Number(maxAttempts),
    nextAttemptOnUtc: null,
    lastError: null,
    rowVersion: 1,
    enqueuedOnUtc: now(),
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
}

/** IC-INT-09 GetStatus(message id). */
export async function messageStatusAsync(messageId) {
  const message = await messageRepo().getByIdAsync(messageId);
  if (!message) return { ok: false, message: 'no such message', contract: 'IC-INT-09 GetStatus' };
  return {
    ok: true,
    messageId: message.id,
    status: message.status,
    attempts: message.attempts,
    nextAttemptOnUtc: message.nextAttemptOnUtc,
    lastError: message.lastError,
    contract: 'IC-INT-09 GetStatus',
  };
}

/* ------------------------------------------------------------------- the transports ------- */

const transports = new Map();

/** A channel's sender. INT-003 registers 'webhook'; each adapter registers its own name. */
export function registerTransport(channel, fn, { owner = 'PRD-INT-004' } = {}) {
  transports.set(channel, { channel, fn, owner });
  return { registered: true, channel, owner };
}

export const transportRegister = () => [...transports.values()]
  .map(({ fn, ...rest }) => rest).sort((a, b) => a.channel.localeCompare(b.channel));

export function resetTransports() { transports.clear(); }

/* ----------------------------------------------------------------- the delivery task ------ */

/**
 * AC-INT-003-01-01, AC-INT-004-02-01 to 02-03: the delivery task. It runs under the named lock
 * (section 12.4: the native ScheduleTaskRunner lock), claims each due message with a row-version
 * check so two nodes never send the same attempt, and records the outcome.
 *
 * `failChannel` and `permanentFailChannel` are the prototype's stand-in for an unavailable
 * receiver; a real transport is registered with registerTransport.
 */
export async function runDeliveryTaskAsync({
  adapter = null, failChannel = null, permanentFailChannel = null, channel = null,
  at = new Date(), storeId = 1,
} = {}) {
  return withLockAsync(DELIVERY_TASK_LOCK, async () => {
    const policy = await retryPolicyAsync({ storeId });
    const due = await messageRepo().getAllAsync((m) => {
      if (channel && m.channel !== channel) return false;
      if (m.status === MESSAGE_STATE.queued) return true;
      if (m.status !== MESSAGE_STATE.retryWaiting) return false;
      return !m.nextAttemptOnUtc || new Date(m.nextAttemptOnUtc).getTime() <= at.getTime();
    });
    const delivered = [];
    const retrying = [];
    const deadLettered = [];
    for (const message of due) {
      const claimed = await claimAsync(message);
      if (!claimed) continue;
      const attempts = claimed.attempts;
      const started = Date.now();
      let ok = true;
      let error = null;
      let permanent = false;
      if (permanentFailChannel && claimed.channel === permanentFailChannel) {
        ok = false; permanent = true; error = 'the receiver rejected the content';
      } else if (failChannel && claimed.channel === failChannel) {
        ok = false; error = 'the adapter refused the message';
      } else {
        const transport = transports.get(claimed.channel);
        const sender = transport?.fn ?? adapter?.publishAsync ?? null;
        if (sender) {
          try {
            const result = await sender(claimed);
            ok = result?.ok !== false;
            permanent = result?.permanent === true;
            error = ok ? null : (result?.message ?? result?.error ?? 'the receiver refused the message');
          } catch (err) { ok = false; error = err.message; }
        }
      }
      const latencyMs = Date.now() - started;
      await recordSampleAsync({
        integration: claimed.channel, ok, latencyMs, storeId: claimed.storeId ?? storeId,
      });
      if (ok) {
        delivered.push(await messageRepo().updateAsync({
          ...claimed,
          status: MESSAGE_STATE.delivered,
          lastError: null,
          latencyMs,
          deliveredOnUtc: now(),
          rowVersion: (claimed.rowVersion ?? 1) + 1,
        }));
        continue;
      }
      const exhausted = claimed.maxAttempts !== null && attempts >= Number(claimed.maxAttempts);
      if (permanent || exhausted) {
        const dead = await messageRepo().updateAsync({
          ...claimed,
          status: MESSAGE_STATE.deadLettered,
          lastError: error,
          permanentError: permanent,
          deadLetteredOnUtc: now(),
          rowVersion: (claimed.rowVersion ?? 1) + 1,
        });
        deadLettered.push(dead);
        await notifyDeadLetterAsync({ message: dead, storeId: dead.storeId ?? storeId });
        continue;
      }
      const seconds = delayFor(attempts, policy);
      retrying.push(await messageRepo().updateAsync({
        ...claimed,
        status: MESSAGE_STATE.retryWaiting,
        lastError: error,
        nextAttemptOnUtc: new Date(at.getTime() + seconds * 1000).toISOString(),
        rowVersion: (claimed.rowVersion ?? 1) + 1,
      }));
    }
    return {
      processed: due.length,
      delivered,
      sent: delivered,
      retrying,
      deadLettered,
      policy,
      lock: DELIVERY_TASK_LOCK,
    };
  });
}

/**
 * Section 12.4: "a message is claimed by a status change Queued -> Sending with a row-version
 * check on the IntegrationMessage plugin table, so it is sent once per attempt".
 */
async function claimAsync(message) {
  const fresh = await messageRepo().getByIdAsync(message.id);
  if (!fresh) return null;
  if (Number(fresh.rowVersion ?? 1) !== Number(message.rowVersion ?? 1)) return null;
  if (!transitionAllowed(fresh.status, MESSAGE_STATE.sending)) return null;
  return messageRepo().updateAsync({
    ...fresh,
    status: MESSAGE_STATE.sending,
    attempts: Number(fresh.attempts ?? 0) + 1,
    rowVersion: Number(fresh.rowVersion ?? 1) + 1,
    lastAttemptOnUtc: now(),
  });
}

/** AC-INT-003-04-03 and AC-INT-004-02-03: the owner and the administrators are notified. */
async function notifyDeadLetterAsync({ message, storeId = 1 }) {
  const recipients = [await alertRecipientsAsync(storeId), message.ownerEmail]
    .flat().filter(Boolean);
  const to = [...new Set(recipients)];
  if (!to.length) return { notified: false, reason: 'no recipient is configured (int.health.alertrecipients)' };
  await sendAsync({
    event: 'Int.Core.MessageDeadLettered',
    to,
    tokens: {
      messageId: message.id,
      channel: message.channel,
      eventType: message.messageType,
      attempts: message.attempts,
      lastError: message.lastError,
    },
    storeId,
    feature: 'PRD-INT-004',
  }).catch(() => null);
  return { notified: true, to };
}

/* ------------------------------------------------------- replay, discard, dead letter ----- */

/**
 * AC-INT-004-02-04: replay or discard needs a reason (Int.ReasonRequired if empty), replay
 * re-queues the same message id, and the action is audited (AUD-INT-003).
 */
export async function decideDeadLetterAsync({
  messageId, action, reason = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(MESSAGES_REPLAY, customer)) return denied(MESSAGES_REPLAY);
  const message = await messageRepo().getByIdAsync(messageId);
  if (!message) return { ok: false, message: 'no such message' };
  if (message.status !== MESSAGE_STATE.deadLettered) {
    return {
      ok: false,
      refused: true,
      state: message.status,
      rule: 'SM-INT-01',
      message: `a message in ${message.status} is not in the dead-letter list`,
      nothingChanged: true,
    };
  }
  if (!String(reason ?? '').trim()) {
    return {
      ok: false,
      refused: true,
      messageKey: 'Int.ReasonRequired',
      message: 'Enter a reason before you continue.',
      nothingChanged: true,
    };
  }
  const to = action === 'discard' ? MESSAGE_STATE.discarded : MESSAGE_STATE.queued;
  if (!transitionAllowed(message.status, to)) {
    return { ok: false, refused: true, rule: 'SM-INT-01', message: `${message.status} to ${to} is not allowed` };
  }
  const updated = await messageRepo().updateAsync({
    ...message,
    status: to,
    decisionReason: reason,
    decidedBy: customer?.email ?? null,
    decidedOnUtc: now(),
    nextAttemptOnUtc: null,
    attempts: to === MESSAGE_STATE.queued ? 0 : message.attempts,
    rowVersion: Number(message.rowVersion ?? 1) + 1,
  });
  await auditAsync({
    event: 'AUD-INT-003',
    area: 'INT',
    feature: 'PRD-INT-004',
    entity: 'IntegrationMessage',
    entityId: message.id,
    actor: customer?.email ?? null,
    note: `${action === 'discard' ? 'discarded' : 'replayed'}: ${reason}`,
  });
  return {
    ok: true,
    message: updated,
    messageId: updated.id,
    sameMessageId: true,
    state: updated.status,
    audit: 'AUD-INT-003',
  };
}

export const replayAsync = (args) => decideDeadLetterAsync({ ...args, action: 'replay' });
export const discardAsync = (args) => decideDeadLetterAsync({ ...args, action: 'discard' });

export async function messagesAsync({
  channel = null, status = null, feature = null, customer = null, storeId = null,
} = {}) {
  if (customer !== null && !await authorizeAsync(MESSAGES_VIEW, customer)) return denied(MESSAGES_VIEW);
  return messageRepo().getAllAsync((m) => (channel ? m.channel === channel : true)
    && (status ? m.status === status : true)
    && (feature ? m.feature === feature : true)
    && (storeId === null ? true : Number(m.storeId) === Number(storeId)));
}

export const deadLetterAsync = () => messageRepo()
  .getAllAsync((m) => m.status === MESSAGE_STATE.deadLettered);

/* ------------------------------------------------------------------------- the health ----- */

export const alertRecipientsAsync = async (storeId = 1) => {
  const configured = await getSettingAsync('int.health.alertrecipients', storeId);
  return Array.isArray(configured) ? configured : [];
};

/** Every exchange leaves a sample, which is what the health view and the alerts read. */
export async function recordSampleAsync({
  integration, ok, latencyMs = null, storeId = 1, at = now(),
}) {
  return sampleRepo().insertAsync({
    integration,
    ok: ok !== false,
    latencyMs: latencyMs === null ? null : Number(latencyMs),
    atUtc: at,
    storeId: Number(storeId),
  });
}

/** AC-INT-004-01-03: success, failure, latency and throughput per integration and period. */
export async function healthAsync({
  minutes = 60, at = new Date(), storeId = 1, customer = null,
} = {}) {
  if (customer !== null && !await authorizeAsync(MESSAGES_VIEW, customer)) return denied(MESSAGES_VIEW);
  const since = new Date(at.getTime() - minutes * 60000).toISOString();
  const samples = await sampleRepo().getAllAsync((s) => s.atUtc >= since
    && Number(s.storeId) === Number(storeId));
  const states = await integrationRepo().getAllAsync(() => true);
  const byIntegration = new Map();
  for (const s of samples) {
    const row = byIntegration.get(s.integration) ?? {
      integration: s.integration, success: 0, failure: 0, latencyTotal: 0, latencyCount: 0,
    };
    if (s.ok) row.success += 1; else row.failure += 1;
    if (s.latencyMs !== null) { row.latencyTotal += Number(s.latencyMs); row.latencyCount += 1; }
    byIntegration.set(s.integration, row);
  }
  for (const state of states) {
    if (!byIntegration.has(state.integration)) {
      byIntegration.set(state.integration, {
        integration: state.integration, success: 0, failure: 0, latencyTotal: 0, latencyCount: 0,
      });
    }
  }
  const rows = [...byIntegration.values()].map((row) => {
    const state = states.find((s) => s.integration === row.integration) ?? null;
    const calls = row.success + row.failure;
    return {
      integration: row.integration,
      success: row.success,
      failure: row.failure,
      errorRate: calls ? row.failure / calls : 0,
      averageLatencyMs: row.latencyCount ? Math.round(row.latencyTotal / row.latencyCount) : null,
      throughputPerMinute: Number((calls / minutes).toFixed(3)),
      lastSuccessOnUtc: state?.lastSuccessOnUtc ?? null,
      up: state?.up !== false,
    };
  }).sort((a, b) => a.integration.localeCompare(b.integration));
  return {
    ok: true, periodMinutes: minutes, integrations: rows, report: 'Integration health',
  };
}

/** The adapters that report in, so AC-INT-004-01-04 can see one that has gone quiet. */
export async function recordExchangeAsync({
  integration, ok = true, latencyMs = null, storeId = 1, at = now(),
}) {
  await recordSampleAsync({
    integration, ok, latencyMs, storeId, at,
  });
  const row = await integrationRepo().getOneAsync((i) => i.integration === integration);
  const patch = {
    integration,
    lastExchangeOnUtc: at,
    lastSuccessOnUtc: ok ? at : (row?.lastSuccessOnUtc ?? null),
    up: true,
    storeId: Number(storeId),
  };
  return row
    ? integrationRepo().updateAsync({ ...row, ...patch })
    : integrationRepo().insertAsync(patch);
}

/**
 * AC-INT-004-01-01, 01-02 and 01-04: the health check. Each threshold is a setting with no
 * default; with none configured the check reports that and raises nothing.
 */
export async function runHealthCheckAsync({ at = new Date(), storeId = 1 } = {}) {
  return withLockAsync(HEALTH_TASK_LOCK, async () => {
    const latencyThreshold = await getSettingAsync('int.health.latencythresholdms', storeId);
    const latencyMinutes = await getSettingAsync('int.health.latencyperiodminutes', storeId);
    const errorRate = await getSettingAsync('int.health.errorratethreshold', storeId);
    const errorMinutes = await getSettingAsync('int.health.errorrateperiodminutes', storeId);
    const expectedInterval = await getSettingAsync('int.health.expectedintervalminutes', storeId);
    const recipients = await alertRecipientsAsync(storeId);
    const alerts = [];
    const notStated = [];
    if (latencyThreshold === undefined || latencyThreshold === null) notStated.push('int.health.latencythresholdms');
    if (errorRate === undefined || errorRate === null) notStated.push('int.health.errorratethreshold');
    if (expectedInterval === undefined || expectedInterval === null) notStated.push('int.health.expectedintervalminutes');

    if (latencyThreshold !== undefined && latencyThreshold !== null) {
      const view = await healthAsync({ minutes: Number(latencyMinutes ?? 60), at, storeId });
      for (const row of view.integrations) {
        if (row.averageLatencyMs !== null && row.averageLatencyMs > Number(latencyThreshold)) {
          alerts.push({
            kind: 'latency',
            integration: row.integration,
            measured: row.averageLatencyMs,
            threshold: Number(latencyThreshold),
            periodMinutes: Number(latencyMinutes ?? 60),
          });
        }
      }
    }
    if (errorRate !== undefined && errorRate !== null) {
      const view = await healthAsync({ minutes: Number(errorMinutes ?? 60), at, storeId });
      for (const row of view.integrations) {
        if (row.failure > 0 && row.errorRate > Number(errorRate)) {
          alerts.push({
            kind: 'error rate',
            integration: row.integration,
            measured: Number(row.errorRate.toFixed(3)),
            threshold: Number(errorRate),
            periodMinutes: Number(errorMinutes ?? 60),
          });
        }
      }
    }
    if (expectedInterval !== undefined && expectedInterval !== null) {
      const states = await integrationRepo().getAllAsync(() => true);
      for (const state of states) {
        const last = state.lastSuccessOnUtc ? new Date(state.lastSuccessOnUtc).getTime() : 0;
        if (at.getTime() - last > Number(expectedInterval) * 60000) {
          await integrationRepo().updateAsync({ ...state, up: false });
          alerts.push({
            kind: 'adapter down',
            integration: state.integration,
            lastSuccessOnUtc: state.lastSuccessOnUtc,
            expectedIntervalMinutes: Number(expectedInterval),
          });
        }
      }
    }
    for (const alert of alerts) {
      if (!recipients.length) continue;
      await sendAsync({
        event: 'Int.Core.HealthAlert',
        to: recipients,
        tokens: {
          integration: alert.integration,
          kind: alert.kind,
          measured: alert.measured ?? null,
          threshold: alert.threshold ?? null,
        },
        storeId,
        feature: 'PRD-INT-004',
      }).catch(() => null);
    }
    return {
      ok: true,
      alerts,
      recipients,
      notified: recipients.length > 0 && alerts.length > 0,
      notStatedInSource: notStated,
    };
  });
}

/* --------------------------------------------------------------------- the contract ------- */

/** IC-INT-09: the one outbox every module enqueues into (BR-INT-015). */
export function registerOutboxContract() {
  return registerProvider('IC-INT-09', {
    area: 'INT',
    feature: 'PRD-INT-004',
    name: 'the one integration outbox',
    operations: ['Enqueue', 'GetStatus'],
    fn: async ({ operation = 'Enqueue', messageId = null, ...args }) => {
      if (operation === 'GetStatus') return messageStatusAsync(messageId);
      const message = await enqueueAsync({
        channel: args.channel,
        messageType: args.messageType ?? args.eventType ?? args.channel,
        payload: args.payload ?? null,
        feature: args.feature ?? null,
        entityName: args.entityName ?? null,
        entityId: args.entityId ?? null,
        correlationId: args.correlationId ?? null,
        idempotencyKey: args.idempotencyKey ?? null,
        storeId: args.storeId ?? 1,
      });
      if (message.ok === false) return message;
      return {
        ok: true, messageId: message.id, status: message.status, message,
      };
    },
  });
}
