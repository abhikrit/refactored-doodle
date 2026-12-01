// PRD-SVC-011 Service-level targets for service orders. Ready (no hold).
//
// BR-SVC-090: each service order line has a response clock (until Confirmed) and a completion
// clock (until Completed). A clock is Met when its stage is reached before the due time, otherwise
// Breached, and the escalation levels are notified in order.
// Section 12.4: the task re-reads the stage before marking Breached, so a stage reached before the
// due time wins over the task.

import { repository } from '../../../core/repository.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { sendEventAsync } from './notify.js';
import { featureEnabledAsync, featureOff } from './pricing.js';
import { POLICIES_MANAGE, denied } from './resources.js';
import { POLICY_TYPE, policyInForceAsync, savePolicyAsync } from './bookings.js';
import { STAGE, stageAsync, stagesAsync } from './stages.js';

const now = () => new Date().toISOString();
const clockRepo = () => repository('SlaClock');
const escalationRepo = () => repository('SlaEscalation');
const itemRepo = () => repository('OrderItem');
const orderRepo = () => repository('Order');
const productRepo = () => repository('Product');
const customerRepo = () => repository('Customer');
const slotRepo = () => repository('BookingSlot');
const bookingRepo = () => repository('Booking');

/** SM-SVC-05. */
export const CLOCK_STATE = {
  Running: 'Running', AtRisk: 'AtRisk', Breached: 'Breached', Met: 'Met',
};
export const CLOCK_TYPE = { Response: 'Response', Completion: 'Completion' };
/** The stage each clock waits for (BR-SVC-090). */
const WAITS_FOR = { Response: STAGE.Confirmed, Completion: STAGE.Completed };
/** Where a clock may start (AC-SVC-011-01-01). */
export const START_POINT = { OrderPlaced: 'OrderPlaced', ScheduledStart: 'ScheduledStart' };

/* ======================================================= the target set ================= */

/**
 * AC-SVC-011-01-01: a target set per service - and optionally per service level chosen as an
 * attribute - with a response target, a completion target and the start point of each clock,
 * versioned with an effective date. Audited (AUD-SVC-003).
 */
export async function saveTargetsAsync({
  productId, serviceLevel = null, responseHours, completionHours,
  responseStartPoint = START_POINT.OrderPlaced, completionStartPoint = START_POINT.OrderPlaced,
  atRiskPercent = null, escalationLevels = [], effectiveFromUtc = null,
  customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(POLICIES_MANAGE, customer)) return denied(POLICIES_MANAGE);
  if (![START_POINT.OrderPlaced, START_POINT.ScheduledStart].includes(responseStartPoint)
    || ![START_POINT.OrderPlaced, START_POINT.ScheduledStart].includes(completionStartPoint)) {
    return { ok: false, message: 'a clock starts when the order is placed or at the scheduled start' };
  }
  return savePolicyAsync({
    productId,
    type: POLICY_TYPE.Sla,
    values: {
      serviceLevel,
      responseHours: Number(responseHours),
      completionHours: Number(completionHours),
      responseStartPoint,
      completionStartPoint,
      // the at-risk threshold and the escalation levels are client values; the PRD states none
      atRiskPercent: atRiskPercent === null ? null : Number(atRiskPercent),
      escalationLevels,
    },
    effectiveFromUtc,
    customer,
    storeId,
  });
}

/**
 * The target set that governs a line: the one in force when the order was placed, and the one for
 * the service level the shopper chose as an attribute where there is one (AC-SVC-011-01-02).
 */
export async function targetsForLineAsync({ orderItemId, storeId = 1 }) {
  const item = await itemRepo().getByIdAsync(Number(orderItemId));
  if (!item) return null;
  const order = await orderRepo().getByIdAsync(Number(item.orderId));
  const at = order?.createdOnUtc ?? null;
  const chosen = (item.attributes ?? []).find((a) => /service level/i.test(String(a.name ?? '')))
    ?? null;
  const level = chosen?.value ?? null;
  const all = await repository('ServicePolicy').getAllAsync((p) => p.type === POLICY_TYPE.Sla
    && Number(p.productId ?? 0) === Number(item.productId)
    && Number(p.storeId ?? 1) === Number(storeId)
    && (at === null || new Date(p.effectiveFromUtc) <= new Date(at)));
  // only a line that chose a service level can match a level-specific set; with none chosen the
  // general set applies, and appliedForLevel stays false
  const forLevel = level === null
    ? null
    : all
      .filter((p) => (p.values?.serviceLevel ?? null) === level)
      .sort((a, b) => new Date(b.effectiveFromUtc) - new Date(a.effectiveFromUtc))[0] ?? null;
  const general = all
    .filter((p) => (p.values?.serviceLevel ?? null) === null)
    .sort((a, b) => new Date(b.effectiveFromUtc) - new Date(a.effectiveFromUtc))[0] ?? null;
  const policy = forLevel ?? general;
  if (!policy) return null;
  return {
    ...policy.values,
    policyId: policy.id,
    version: policy.version,
    serviceLevelChosen: level,
    appliedForLevel: forLevel !== null,
  };
}

/* ======================================================= the clocks ==================== */

async function startPointAtAsync({ orderItemId, point }) {
  const item = await itemRepo().getByIdAsync(Number(orderItemId));
  const order = await orderRepo().getByIdAsync(Number(item?.orderId));
  if (point === START_POINT.ScheduledStart) {
    const booking = await bookingRepo().getOneAsync((b) => Number(b.orderItemId ?? 0) === Number(orderItemId));
    const slot = booking ? await slotRepo().getByIdAsync(Number(booking.slotId)) : null;
    if (slot) return slot.start;
  }
  return order?.createdOnUtc ?? now();
}

/**
 * AC-SVC-011-02-01: the clocks start and their due times are stored on the SlaClock (SM-SVC-05).
 */
export async function startClocksAsync({ orderItemId, storeId = 1 }) {
  if (!await featureEnabledAsync('PRD-SVC-011', storeId)) return featureOff('PRD-SVC-011');
  const targets = await targetsForLineAsync({ orderItemId, storeId });
  if (!targets) {
    return {
      ok: true, started: [], noTargets: true, note: 'no target set is in force for that service, so no clock runs',
    };
  }
  const started = [];
  for (const type of [CLOCK_TYPE.Response, CLOCK_TYPE.Completion]) {
    const hours = type === CLOCK_TYPE.Response ? targets.responseHours : targets.completionHours;
    const point = type === CLOCK_TYPE.Response ? targets.responseStartPoint : targets.completionStartPoint;
    // eslint-disable-next-line no-await-in-loop
    const existing = await clockRepo().getOneAsync((c) => Number(c.orderItemId) === Number(orderItemId)
      && c.type === type);
    if (existing) { started.push(existing); continue; }
    // eslint-disable-next-line no-await-in-loop
    const startUtc = await startPointAtAsync({ orderItemId, point });
    const dueUtc = new Date(new Date(startUtc).getTime() + Number(hours) * 3600000).toISOString();
    // eslint-disable-next-line no-await-in-loop
    started.push(await clockRepo().insertAsync({
      orderItemId: Number(orderItemId),
      type,
      targetVersionId: targets.policyId,
      startPoint: point,
      startUtc,
      dueUtc,
      atRiskPercent: targets.atRiskPercent ?? null,
      status: CLOCK_STATE.Running,
      createdOnUtc: now(),
      storeId: Number(storeId),
    }));
  }
  return {
    ok: true,
    clocks: started,
    stateModel: 'SM-SVC-05',
    targetVersion: targets.version,
    rule: 'BR-SVC-090',
  };
}

export const clocksAsync = ({ orderItemId = null, status = null } = {}) => clockRepo()
  .getAllAsync((c) => (orderItemId === null || Number(c.orderItemId) === Number(orderItemId))
    && (status === null || c.status === status));

/**
 * AC-SVC-011-02-04: the stage is reached before the due time, so the clock is Met and nothing is
 * escalated. Called from the stage change, so the clock stops at the moment the stage moves.
 */
export async function stopClockAsync({ orderItemId, stage, at = null, storeId = 1 }) {
  const when = at ? new Date(at) : new Date();
  const stopped = [];
  for (const type of Object.keys(WAITS_FOR)) {
    if (WAITS_FOR[type] !== stage) continue;
    // eslint-disable-next-line no-await-in-loop
    const clock = await clockRepo().getOneAsync((c) => Number(c.orderItemId) === Number(orderItemId)
      && c.type === type);
    if (!clock) continue;
    if ([CLOCK_STATE.Met, CLOCK_STATE.Breached].includes(clock.status)) { stopped.push(clock); continue; }
    const met = when <= new Date(clock.dueUtc);
    // eslint-disable-next-line no-await-in-loop
    stopped.push(await clockRepo().updateAsync({
      ...clock,
      status: met ? CLOCK_STATE.Met : CLOCK_STATE.Breached,
      stoppedOnUtc: when.toISOString(),
      actualHours: Number(((when - new Date(clock.startUtc)) / 3600000).toFixed(2)),
    }));
  }
  return {
    ok: true,
    clocks: stopped,
    met: stopped.filter((c) => c.status === CLOCK_STATE.Met).length,
    escalationSent: false,
    rule: 'BR-SVC-090',
  };
}

async function escalateAsync({
  clock, level, recipients, storeId, breached,
}) {
  const item = await itemRepo().getByIdAsync(Number(clock.orderItemId));
  const already = await escalationRepo().getOneAsync((e) => Number(e.clockId) === Number(clock.id)
    && Number(e.level) === Number(level));
  if (already) return { sent: false, why: 'that level was already notified', level };
  const sent = [];
  for (const recipient of recipients) {
    // eslint-disable-next-line no-await-in-loop
    const staff = await customerRepo().getOneAsync((c) => c.email === recipient
      || (c.roles ?? []).includes(recipient));
    // eslint-disable-next-line no-await-in-loop
    sent.push(await sendEventAsync({
      code: breached ? 'Svc.Core.SlaBreached' : 'Svc.Core.SlaAtRisk',
      to: staff?.email ?? (String(recipient).includes('@') ? recipient : null),
      tokens: { Order: String(item?.orderId ?? ''), Target: clock.type, Due: clock.dueUtc },
      storeId,
      feature: 'PRD-SVC-011',
    }));
  }
  const row = await escalationRepo().insertAsync({
    clockId: clock.id,
    level: Number(level),
    recipients,
    notifiedOnUtc: now(),
    breached: breached === true,
    storeId: Number(storeId),
  });
  return {
    sent: true, level: Number(level), escalation: row, notifications: sent,
  };
}

/**
 * AC-SVC-011-02-02: the at-risk threshold is reached before the stage, so the clock becomes AtRisk
 * and the FIRST escalation level is notified.
 * AC-SVC-011-02-03: the due time passes before the stage, so the clock is Breached, each level is
 * notified in turn at its configured interval, and the breach is recorded for the SVC-012 report.
 * Section 12.4: the stage is re-read first, so a stage reached in time wins.
 */
export async function runSlaTaskAsync({ storeId = 1, at = null } = {}) {
  if (!await featureEnabledAsync('PRD-SVC-011', storeId)) return featureOff('PRD-SVC-011');
  const when = at ? new Date(at) : new Date();
  // a Breached clock stays in the scan: AC-SVC-011-02-03 notifies each escalation level in turn
  // at its configured interval, so later levels are still due after the breach was recorded
  const live = await clockRepo().getAllAsync((c) => [
    CLOCK_STATE.Running, CLOCK_STATE.AtRisk, CLOCK_STATE.Breached,
  ].includes(c.status) && Number(c.storeId ?? 1) === Number(storeId));
  const atRisk = [];
  const breached = [];
  const met = [];
  for (const clock of live) {
    // the task re-reads the stage: a stage reached before the due time wins over the task
    // eslint-disable-next-line no-await-in-loop
    const record = await stageAsync(clock.orderItemId);
    const waited = WAITS_FOR[clock.type];
    const set = record?.stageSet ?? [];
    const reached = record
      && (record.stage === waited
        || (set.indexOf(record.stage) > set.indexOf(waited) && set.indexOf(waited) >= 0));
    // a clock already Breached does not become Met: only its remaining levels are notified
    if (reached && clock.status !== CLOCK_STATE.Breached) {
      // eslint-disable-next-line no-await-in-loop
      const stop = await stopClockAsync({
        orderItemId: clock.orderItemId, stage: waited, at: when, storeId,
      });
      met.push(...stop.clocks.filter((c) => c.status === CLOCK_STATE.Met));
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const targets = await targetsForLineAsync({ orderItemId: clock.orderItemId, storeId });
    const levels = targets?.escalationLevels ?? [];
    const due = new Date(clock.dueUtc);
    if (when > due) {
      // eslint-disable-next-line no-await-in-loop
      const saved = await clockRepo().updateAsync({
        ...clock, status: CLOCK_STATE.Breached, breachedOnUtc: clock.breachedOnUtc ?? when.toISOString(),
      });
      // each level in turn at its configured interval, counted from the breach
      const sinceBreach = (when - new Date(saved.breachedOnUtc)) / 3600000;
      for (const level of levels) {
        if (Number(level.afterHours ?? 0) > sinceBreach) break;
        // eslint-disable-next-line no-await-in-loop
        const out = await escalateAsync({
          clock: saved, level: level.level, recipients: level.recipients ?? [], storeId, breached: true,
        });
        if (out.sent) breached.push({ clockId: saved.id, ...out });
      }
      // eslint-disable-next-line no-await-in-loop
      await auditAsync({
        event: 'AUD-SVC-001',
        area: 'SVC',
        feature: 'PRD-SVC-011',
        entity: 'SlaClock',
        entityId: saved.id,
        storeId,
        before: { status: clock.status },
        after: { status: CLOCK_STATE.Breached, dueUtc: saved.dueUtc },
      });
      continue;
    }
    const percent = clock.atRiskPercent ?? targets?.atRiskPercent ?? null;
    if (percent === null || clock.status === CLOCK_STATE.AtRisk) continue;
    const span = due - new Date(clock.startUtc);
    const threshold = new Date(new Date(clock.startUtc).getTime() + span * (Number(percent) / 100));
    if (when >= threshold) {
      // eslint-disable-next-line no-await-in-loop
      const saved = await clockRepo().updateAsync({
        ...clock, status: CLOCK_STATE.AtRisk, atRiskOnUtc: when.toISOString(),
      });
      const first = levels.sort((a, b) => Number(a.level) - Number(b.level))[0] ?? null;
      if (first) {
        // eslint-disable-next-line no-await-in-loop
        const out = await escalateAsync({
          clock: saved, level: first.level, recipients: first.recipients ?? [], storeId, breached: false,
        });
        atRisk.push({ clockId: saved.id, ...out });
      } else {
        atRisk.push({ clockId: saved.id, sent: false, why: 'no escalation level is configured' });
      }
    }
  }
  return {
    ok: true,
    ran: true,
    atRisk,
    breached,
    met: met.map((c) => ({ clockId: c.id, type: c.type })),
    reReadsStageFirst: true,
    rule: 'BR-SVC-090',
  };
}

/**
 * AC-SVC-011-03-01: the promised response and completion times, shown on the service and on the
 * order.
 */
export async function promisedTimesAsync({ productId = null, orderItemId = null, storeId = 1 }) {
  if (orderItemId !== null) {
    const targets = await targetsForLineAsync({ orderItemId, storeId });
    const rows = await clocksAsync({ orderItemId });
    return {
      ok: true,
      shown: targets !== null,
      responseHours: targets?.responseHours ?? null,
      completionHours: targets?.completionHours ?? null,
      serviceLevel: targets?.serviceLevelChosen ?? null,
      clocks: rows.map((c) => ({
        type: c.type, dueUtc: c.dueUtc, status: c.status,
      })),
    };
  }
  const policy = await policyInForceAsync({ productId, type: POLICY_TYPE.Sla, storeId });
  return {
    ok: true,
    shown: policy !== null,
    responseHours: policy?.values?.responseHours ?? null,
    completionHours: policy?.values?.completionHours ?? null,
    note: policy === null ? 'no target set is configured for that service' : null,
  };
}

export const escalationsAsync = ({ clockId = null } = {}) => escalationRepo()
  .getAllAsync((e) => (clockId === null || Number(e.clockId) === Number(clockId)));
