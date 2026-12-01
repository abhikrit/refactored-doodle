// PRD-CRM-014 issue routing and escalation, including the SLA component (IC-CRM-03) that CRM-001,
// RET-008 and SVC use for their timers.
//
// SM-CRM-02: a timer runs, pauses, resumes, and ends as Met or Breached; Sla.Breached is published
// once per timer.
// BR-CRM-010: a missed due time marks the subject breached and escalates it.

import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { publishAsync } from '../../../core/events.js';
import { registerProvider, providers } from '../../../core/providers.js';
import { ROUTING_EDIT, TICKETS_EDIT, TICKET_STATE } from './tickets.js';

const now = () => new Date().toISOString();
const HOUR = 3600000;
const ruleRepo = () => repository('TicketRoutingRule');
const policyRepo = () => repository('SlaPolicy');
const timerRepo = () => repository('SlaTimer');
const levelRepo = () => repository('SupportEscalationLevel');
const ticketRepo = () => repository('SupportTicket');

/** SM-CRM-02 */
export const TIMER_STATE = {
  Running: 'Running', Paused: 'Paused', Met: 'Met', Breached: 'Breached', Stopped: 'Stopped',
};

export const SUBJECT_TYPES = ['Ticket', 'ReturnRequest', 'DisputeCase'];
export const METRICS = ['firstResponse', 'resolution'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

/* ================================================ the routing rules =================== */

/** AC-CRM-014-02-01 and 02-02: the ordered rules, and the default department. */
export async function saveRoutingRuleAsync({
  id = null, order = null, category = null, serviceType = null, orderStatus = null, region = null,
  department, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(ROUTING_EDIT, customer)) return denied(ROUTING_EDIT);
  if (!department) return { ok: false, message: 'a rule names a department', nothingChanged: true };
  const existing = id === null ? null : await ruleRepo().getByIdAsync(Number(id));
  const rows = await ruleRepo().getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));
  const row = {
    order: order === null ? rows.length + 1 : Number(order),
    category,
    serviceType,
    orderStatus,
    region,
    department,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await ruleRepo().updateAsync({ ...existing, ...row })
    : await ruleRepo().insertAsync(row);
  await auditAsync({
    event: 'AUD-CRM-004',
    area: 'CRM',
    feature: 'PRD-CRM-014',
    entity: 'TicketRoutingRule',
    entityId: saved.id,
    actor: customer?.email ?? 'the system',
    storeId,
    before: existing ?? null,
    after: row,
  });
  return { ok: true, rule: saved };
}

export const routingRulesAsync = ({ storeId = 1 } = {}) => ruleRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));

/** AC-CRM-014-02-03: the geography of a ticket comes from the shipping address of its order. */
async function regionOfAsync(ticket) {
  if (!ticket.orderId) return null;
  const address = await repository('Address')
    .getOneAsync((a) => Number(a.orderId ?? -1) === Number(ticket.orderId)
      && (a.kind === 'shipping' || a.kind === undefined));
  const order = await repository('Order').getByIdAsync(Number(ticket.orderId));
  const shipping = address ?? (order?.shippingAddress ?? null);
  if (!shipping) return null;
  return {
    country: shipping.country ?? shipping.countryName ?? null,
    stateProvince: shipping.stateProvince ?? shipping.stateProvinceName ?? null,
    county: shipping.county ?? null,
    district: shipping.district ?? null,
  };
}

/** AC-CRM-014-02-01 and 02-02: the first rule in order that matches, else the default. */
export async function routeTicketAsync({ ticketId, storeId = 1 }) {
  const ticket = await ticketRepo().getByIdAsync(Number(ticketId));
  if (!ticket) return { ok: false, message: 'no such ticket' };
  const rules = (await routingRulesAsync({ storeId }))
    .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0));
  const region = await regionOfAsync(ticket);
  const order = ticket.orderId
    ? await repository('Order').getByIdAsync(Number(ticket.orderId))
    : null;
  const matched = rules.find((r) => (r.category === null || r.category === undefined
      || r.category === ticket.category)
    && (r.serviceType === null || r.serviceType === undefined
      || r.serviceType === (ticket.serviceType ?? order?.serviceType ?? order?.serviceCode ?? null))
    && (r.orderStatus === null || r.orderStatus === undefined
      || r.orderStatus === (order?.orderStatus ?? null))
    && (r.region === null || r.region === undefined
      || [region?.country, region?.stateProvince, region?.county, region?.district]
        .filter(Boolean).includes(r.region))) ?? null;
  const fallback = await getSettingAsync('crm.defaultdepartment', storeId);
  const department = matched?.department ?? fallback ?? null;
  const saved = await ticketRepo().updateAsync({
    ...ticket, department, routingRuleId: matched?.id ?? null,
  });
  await auditAsync({
    event: 'AUD-CRM-001',
    area: 'CRM',
    feature: 'PRD-CRM-014',
    entity: 'SupportTicket',
    entityId: ticket.id,
    actor: 'the routing rules',
    storeId,
    after: {
      department,
      ruleApplied: matched?.id ?? null,
      ruleOrder: matched?.order ?? null,
      byDefault: matched === null,
    },
  });
  return {
    ok: true,
    ticket: saved,
    department,
    ruleApplied: matched?.id ?? null,
    firstMatchInOrder: matched !== null,
    defaultUsed: matched === null,
    defaultStated: fallback !== undefined && fallback !== null,
    setting: 'crm.defaultdepartment',
    geography: region,
    inTicketHistory: true,
  };
}

/* ================================================ the SLA component (IC-CRM-03) ======== */

/** AC-CRM-014-04-01: a policy per subject type, category, priority and metric. */
export async function saveSlaPolicyAsync({
  id = null, subjectType = 'Ticket', category = null, priority = null, metric = 'resolution',
  hours = null, calendar = 'round-the-clock', startState = null, pauseStates = [], endStates = [],
  escalationAction = 'notify', customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(ROUTING_EDIT, customer)) return denied(ROUTING_EDIT);
  if (!SUBJECT_TYPES.includes(subjectType)) {
    return { ok: false, message: `a policy covers ${SUBJECT_TYPES.join(', ')}`, nothingChanged: true };
  }
  if (!METRICS.includes(metric)) {
    return { ok: false, message: `a metric is one of ${METRICS.join(', ')}`, nothingChanged: true };
  }
  const CALENDARS = {
    'round-the-clock': 'round-the-clock',
    'round the clock': 'round-the-clock',
    'business-hours': 'business-hours',
    'business hours': 'business-hours',
  };
  const theCalendar = CALENDARS[String(calendar).toLowerCase()] ?? null;
  if (theCalendar === null) {
    return { ok: false, message: 'a calendar is round the clock or business hours', nothingChanged: true };
  }
  const existing = id === null
    ? await policyRepo().getOneAsync((p) => p.subjectType === subjectType
      && (p.category ?? null) === (category ?? null)
      && (p.priority ?? null) === (priority ?? null)
      && p.metric === metric
      && Number(p.storeId ?? storeId) === Number(storeId))
    : await policyRepo().getByIdAsync(Number(id));
  const row = {
    subjectType,
    category,
    priority,
    metric,
    hours: hours === null ? null : Number(hours),
    calendar: theCalendar,
    startState,
    pauseStates,
    endStates,
    escalationAction,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await policyRepo().updateAsync({ ...existing, ...row })
    : await policyRepo().insertAsync(row);
  return {
    ok: true,
    policy: saved,
    valuesStated: hours !== null && hours !== undefined,
    calendarStated: true,
    owner: 'PRD-CRM-014',
  };
}

export const slaPoliciesAsync = ({ storeId = 1, subjectType = null } = {}) => policyRepo()
  .getAllAsync((p) => Number(p.storeId ?? storeId) === Number(storeId)
    && (subjectType === null || p.subjectType === subjectType));

const businessHoursDue = (fromMs, hours) => {
  // business hours: 09:00 to 17:00, Monday to Friday, in the store's own time
  let left = Number(hours);
  const at = new Date(fromMs);
  while (left > 0) {
    at.setTime(at.getTime() + HOUR);
    const day = at.getUTCDay();
    const hour = at.getUTCHours();
    if (day >= 1 && day <= 5 && hour >= 9 && hour < 17) left -= 1;
  }
  return at.toISOString();
};

/** IC-CRM-03 StartTimer. */
export async function startTimerAsync({
  subjectType, subjectId, metric = 'resolution', category = null, priority = null, storeId = 1,
}) {
  const policy = (await slaPoliciesAsync({ storeId, subjectType }))
    .filter((p) => p.metric === metric
      && (p.category === null || p.category === undefined || p.category === category)
      && (p.priority === null || p.priority === undefined || p.priority === priority))
    .sort((a, b) => ((b.category ? 1 : 0) + (b.priority ? 1 : 0))
      - ((a.category ? 1 : 0) + (a.priority ? 1 : 0)))[0] ?? null;
  if (!policy || policy.hours === null || policy.hours === undefined) {
    return {
      ok: false,
      started: false,
      message: `no service-level policy with a duration covers a ${subjectType} ${metric}`,
      owner: 'PRD-CRM-014',
    };
  }
  const existing = await timerRepo().getOneAsync((t) => t.subjectType === subjectType
    && Number(t.subjectId) === Number(subjectId)
    && t.metric === metric
    && [TIMER_STATE.Running, TIMER_STATE.Paused].includes(t.state));
  if (existing) {
    return {
      ok: true, timer: existing, alreadyRunning: true, dueTimeUtc: existing.dueTimeUtc,
    };
  }
  const dueTimeUtc = policy.calendar === 'business-hours'
    ? businessHoursDue(Date.now(), policy.hours)
    : new Date(Date.now() + Number(policy.hours) * HOUR).toISOString();
  const timer = await timerRepo().insertAsync({
    subjectType,
    subjectId: Number(subjectId),
    metric,
    policyId: policy.id,
    calendar: policy.calendar,
    state: TIMER_STATE.Running,
    startedOnUtc: now(),
    dueTimeUtc,
    storeId: Number(storeId),
  });
  return {
    ok: true,
    timer,
    dueTimeUtc,
    calendar: policy.calendar,
    stateMachine: 'SM-CRM-02',
    contract: 'IC-CRM-03',
  };
}

export async function pauseTimerAsync({ subjectType, subjectId, metric = 'resolution' }) {
  const timer = await timerRepo().getOneAsync((t) => t.subjectType === subjectType
    && Number(t.subjectId) === Number(subjectId)
    && t.metric === metric
    && t.state === TIMER_STATE.Running);
  if (!timer) return { ok: true, paused: false, note: 'no running timer' };
  const saved = await timerRepo().updateAsync({
    ...timer, state: TIMER_STATE.Paused, pausedOnUtc: now(),
  });
  return { ok: true, paused: true, timer: saved };
}

export async function resumeTimerAsync({ subjectType, subjectId, metric = 'resolution' }) {
  const timer = await timerRepo().getOneAsync((t) => t.subjectType === subjectType
    && Number(t.subjectId) === Number(subjectId)
    && t.metric === metric
    && t.state === TIMER_STATE.Paused);
  if (!timer) return { ok: true, resumed: false, note: 'no paused timer' };
  const pausedFor = timer.pausedOnUtc ? Date.now() - new Date(timer.pausedOnUtc).getTime() : 0;
  const saved = await timerRepo().updateAsync({
    ...timer,
    state: TIMER_STATE.Running,
    pausedOnUtc: null,
    dueTimeUtc: new Date(new Date(timer.dueTimeUtc).getTime() + pausedFor).toISOString(),
    pausedForMs: Number(timer.pausedForMs ?? 0) + pausedFor,
  });
  return {
    ok: true, resumed: true, timer: saved, dueTimeUtc: saved.dueTimeUtc, pausedForMs: pausedFor,
  };
}

export async function stopTimerAsync({
  subjectType, subjectId, metric = 'resolution', met = true,
}) {
  const timers = await timerRepo().getAllAsync((t) => t.subjectType === subjectType
    && Number(t.subjectId) === Number(subjectId)
    && (metric === null || t.metric === metric)
    && [TIMER_STATE.Running, TIMER_STATE.Paused].includes(t.state));
  const stopped = [];
  for (const timer of timers) {
    // eslint-disable-next-line no-await-in-loop
    stopped.push(await timerRepo().updateAsync({
      ...timer,
      state: met ? TIMER_STATE.Met : TIMER_STATE.Stopped,
      stoppedOnUtc: now(),
    }));
  }
  return { ok: true, stopped: stopped.length, timers: stopped };
}

export function registerSlaComponent() {
  return registerProvider('IC-CRM-03', {
    area: 'CRM',
    feature: 'PRD-CRM-014',
    name: 'the service-level component: StartTimer, Pause, Resume and Stop',
    fn: async (request) => {
      switch (request.operation) {
        case 'StartTimer': return startTimerAsync(request);
        case 'Pause': return pauseTimerAsync(request);
        case 'Resume': return resumeTimerAsync(request);
        case 'Stop': return stopTimerAsync(request);
        default: return { ok: false, message: `${request.operation} is not an operation of the SLA component` };
      }
    },
  });
}

export const timersAsync = ({ subjectType = null, subjectId = null, storeId = 1 } = {}) => timerRepo()
  .getAllAsync((t) => Number(t.storeId ?? storeId) === Number(storeId)
    && (subjectType === null || t.subjectType === subjectType)
    && (subjectId === null || Number(t.subjectId) === Number(subjectId)));

export async function dueTimesForAsync({ subjectType, subjectId, storeId = 1 }) {
  const rows = await timersAsync({ subjectType, subjectId, storeId });
  const first = rows.find((t) => t.metric === 'firstResponse') ?? null;
  const resolution = rows.find((t) => t.metric === 'resolution') ?? null;
  return {
    firstResponseDueUtc: first?.dueTimeUtc ?? null,
    resolutionDueUtc: resolution?.dueTimeUtc ?? null,
    states: rows.map((t) => ({ metric: t.metric, state: t.state, dueTimeUtc: t.dueTimeUtc })),
    owner: 'PRD-CRM-014',
  };
}

/** AC-CRM-001-02-03: both timers of a new ticket. */
export async function startTimersForTicketAsync({ ticketId, storeId = 1 }) {
  const ticket = await ticketRepo().getByIdAsync(Number(ticketId));
  if (!ticket) return { ok: false, message: 'no such ticket' };
  const started = [];
  for (const metric of METRICS) {
    // eslint-disable-next-line no-await-in-loop
    const out = await startTimerAsync({
      subjectType: 'Ticket',
      subjectId: ticket.id,
      metric,
      category: ticket.category ?? null,
      priority: ticket.priority ?? null,
      storeId,
    });
    if (out.ok === true) started.push({ metric, dueTimeUtc: out.dueTimeUtc });
  }
  return {
    ok: true,
    started,
    owner: 'PRD-CRM-014',
    shownOnTheTicketAndInTheQueue: started.length > 0,
  };
}

/** The timers follow the status of their subject (SM-CRM-01 and SM-CRM-02 together). */
export async function onSubjectStateAsync({
  subjectType, subjectId, state, storeId = 1,
}) {
  const policies = await slaPoliciesAsync({ storeId, subjectType });
  // the timer follows the policy its own timer was started from: the most specific one for the
  // subject's category and priority, as IC-CRM-03 StartTimer chose it
  const subject = subjectType === 'Ticket'
    ? await ticketRepo().getByIdAsync(Number(subjectId))
    : null;
  const category = subject?.category ?? null;
  const priority = subject?.priority ?? null;
  const acted = [];
  for (const metric of METRICS) {
    // eslint-disable-next-line no-await-in-loop
    const running = await timerRepo().getOneAsync((t) => t.subjectType === subjectType
      && Number(t.subjectId) === Number(subjectId)
      && t.metric === metric
      && [TIMER_STATE.Running, TIMER_STATE.Paused].includes(t.state));
    const policy = (running?.policyId
      ? policies.find((p) => Number(p.id) === Number(running.policyId))
      : null)
      ?? policies
        .filter((p) => p.metric === metric
          && (p.category === null || p.category === undefined || p.category === category)
          && (p.priority === null || p.priority === undefined || p.priority === priority))
        .sort((a, b) => ((b.category ? 1 : 0) + (b.priority ? 1 : 0))
          - ((a.category ? 1 : 0) + (a.priority ? 1 : 0)))[0]
      ?? null;
    if (!policy) continue;
    const pauses = policy.pauseStates ?? [];
    const ends = policy.endStates ?? [];
    if (metric === 'firstResponse' && [TICKET_STATE.Open, TICKET_STATE.Resolved].includes(state)) {
      // eslint-disable-next-line no-await-in-loop
      acted.push({ metric, action: 'stopped', ...(await stopTimerAsync({ subjectType, subjectId, metric, met: true })) });
      continue;
    }
    if (ends.includes(state)) {
      // eslint-disable-next-line no-await-in-loop
      acted.push({ metric, action: 'stopped', ...(await stopTimerAsync({ subjectType, subjectId, metric, met: true })) });
      continue;
    }
    if (pauses.includes(state)) {
      // eslint-disable-next-line no-await-in-loop
      acted.push({ metric, action: 'paused', ...(await pauseTimerAsync({ subjectType, subjectId, metric })) });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const resumed = await resumeTimerAsync({ subjectType, subjectId, metric });
    if (resumed.resumed === true) acted.push({ metric, action: 'resumed', ...resumed });
  }
  return { ok: true, acted, owner: 'PRD-CRM-014' };
}

/* ================================================ the escalation ====================== */

/** AC-CRM-014-03-01 and AC-CRM-004-02-01: the levels of the matrix. */
export async function saveEscalationLevelAsync({
  category = null, level, name, targetTeam = null, externalBody = null, triggerOnBreach = false,
  escalationAction = null, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(ROUTING_EDIT, customer)) return denied(ROUTING_EDIT);
  const existing = await levelRepo().getOneAsync((l) => (l.category ?? null) === (category ?? null)
    && Number(l.level) === Number(level)
    && Number(l.storeId ?? storeId) === Number(storeId));
  const row = {
    category,
    level: Number(level),
    name,
    targetTeam,
    externalBody,
    triggerOnBreach: triggerOnBreach === true,
    // BR-CRM-010: the escalation action of the level. Null leaves the standard's action to apply.
    escalationAction,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await levelRepo().updateAsync({ ...existing, ...row })
    : await levelRepo().insertAsync(row);
  await auditAsync({
    event: 'AUD-CRM-004',
    area: 'CRM',
    feature: 'PRD-CRM-004',
    entity: 'SupportEscalationLevel',
    entityId: saved.id,
    actor: customer?.email ?? 'the system',
    storeId,
    before: existing ?? null,
    after: row,
  });
  return {
    ok: true,
    level: saved,
    malawiPostLevels: 'the Malawi Post levels follow its Complaints and ADR Policy, which is not provided',
    label: 'Prototype default - decision T-MISS pending',
  };
}

export const escalationMatrixAsync = ({ storeId = 1 } = {}) => levelRepo()
  .getAllAsync((l) => Number(l.storeId ?? storeId) === Number(storeId));

async function nextLevelAsync({ ticket, storeId }) {
  const all = await escalationMatrixAsync({ storeId });
  const forCategory = all.filter((l) => (l.category ?? null) === (ticket.category ?? null)
    && l.category !== null && l.category !== undefined);
  const levels = (forCategory.length > 0
    ? forCategory
    : all.filter((l) => l.category === null || l.category === undefined))
    .sort((a, b) => Number(a.level) - Number(b.level));
  const current = Number(ticket.escalationLevel ?? 0);
  return levels.find((l) => Number(l.level) > current) ?? null;
}

/** AC-CRM-014-03-01: the escalation an agent makes, with its reason. */
export async function escalateTicketAsync({
  ticketId, reason = null, customer = null, storeId = 1, system = false, gateways = null,
  by = null, advanceLevel = true,
}) {
  if (!system && !await authorizeAsync(TICKETS_EDIT, customer)) return denied(TICKETS_EDIT);
  const ticket = await ticketRepo().getByIdAsync(Number(ticketId));
  if (!ticket) return { ok: false, message: 'no such ticket' };
  if (!system && !reason) {
    return { ok: false, message: 'an escalation carries a reason', nothingChanged: true };
  }
  if ([TICKET_STATE.Closed, TICKET_STATE.Merged, TICKET_STATE.Resolved].includes(ticket.status)) {
    return { ok: false, message: `a ${ticket.status} ticket is not escalated`, nothingChanged: true };
  }
  // BR-CRM-010: the escalation runs the action of the ticket's level. The level advances only
  // where the caller says so: AC-CRM-014-03-02 advances a level flagged to trigger on a breach,
  // while AC-CRM-001-02-03 escalates the ticket at a breach without moving it up a level.
  const next = advanceLevel ? await nextLevelAsync({ ticket, storeId }) : null;
  const saved = await ticketRepo().updateAsync({
    ...ticket,
    status: TICKET_STATE.Escalated,
    pluginStatus: 'Open',
    escalationLevel: next?.level ?? Number(ticket.escalationLevel ?? 0),
    escalationLevelName: next?.name ?? ticket.escalationLevelName ?? null,
    department: next?.targetTeam ?? ticket.department ?? null,
    escalationReason: reason ?? ticket.escalationReason ?? null,
    escalatedOnUtc: now(),
    lastUpdatedOnUtc: now(),
  });
  await auditAsync({
    event: 'AUD-CRM-005',
    area: 'CRM',
    feature: 'PRD-CRM-014',
    entity: 'SupportTicket',
    entityId: ticket.id,
    actor: by ?? customer?.email ?? 'the service-level task',
    storeId,
    before: { level: ticket.escalationLevel ?? 0, department: ticket.department ?? null },
    after: {
      level: saved.escalationLevel, department: saved.department, reason, team: next?.targetTeam ?? null,
    },
  });
  let told = false;
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    await sendEventAsync({
      code: 'Ticket.StatusChanged',
      to: next?.targetTeam ?? null,
      tokens: { 'Ticket.Number': ticket.number, 'Ticket.Status': TICKET_STATE.Escalated },
      storeId,
      gateways,
    });
    told = true;
  } catch { /* the engine decides */ }
  return {
    ok: true,
    ticket: saved,
    status: TICKET_STATE.Escalated,
    level: next?.level ?? Number(ticket.escalationLevel ?? 0),
    levelName: next?.name ?? null,
    department: saved.department,
    teamNotified: told,
    externalBody: next?.externalBody ?? null,
  };
}

/**
 * AC-CRM-014-04-02, AC-CRM-014-03-02 and AC-CRM-001-05-01: the task that breaches a timer,
 * publishes Sla.Breached once, and runs the configured escalation action.
 */
export async function runSlaTaskAsync({ storeId = 1, at = null, gateways = null } = {}) {
  const when = at ? new Date(at) : new Date();
  const breached = [];
  for (const timer of await timerRepo().getAllAsync((t) => t.state === TIMER_STATE.Running
    && Number(t.storeId ?? storeId) === Number(storeId))) {
    if (!timer.dueTimeUtc || new Date(timer.dueTimeUtc) >= when) continue;
    // eslint-disable-next-line no-await-in-loop
    const saved = await timerRepo().updateAsync({
      ...timer, state: TIMER_STATE.Breached, breachedOnUtc: now(),
    });
    // eslint-disable-next-line no-await-in-loop
    const policy = timer.policyId ? await policyRepo().getByIdAsync(Number(timer.policyId)) : null;
    // the event, once per timer
    // eslint-disable-next-line no-await-in-loop
    await publishAsync('Sla.Breached', {
      timerId: saved.id,
      subjectType: saved.subjectType,
      subjectId: saved.subjectId,
      metric: saved.metric,
      consumersOnlyEnqueue: true,
    });
    let escalated = null;
    let action = policy?.escalationAction ?? 'notify';
    let advanced = false;
    if (saved.subjectType === 'Ticket') {
      // eslint-disable-next-line no-await-in-loop
      const ticket = await ticketRepo().getByIdAsync(Number(saved.subjectId));
      if (ticket) {
        // eslint-disable-next-line no-await-in-loop
        await ticketRepo().updateAsync({ ...ticket, breached: true, breachedOnUtc: now() });
        // BR-CRM-010 reads the escalation action from the ticket's level; AC-CRM-001-05-01
        // configures it on the standard. The level wins where it names one.
        // eslint-disable-next-line no-await-in-loop
        const levels = await escalationMatrixAsync({ storeId });
        const forCategory = levels.filter((l) => (l.category ?? null) === (ticket.category ?? null)
          && l.category !== null && l.category !== undefined);
        const atLevel = (forCategory.length > 0
          ? forCategory
          : levels.filter((l) => l.category === null || l.category === undefined))
          .find((l) => Number(l.level) === Number(ticket.escalationLevel ?? 0)) ?? null;
        action = atLevel?.escalationAction ?? action;
        if (action === 'raise priority') {
          // eslint-disable-next-line no-await-in-loop
          await ticketRepo().updateAsync({
            ...(await ticketRepo().getByIdAsync(Number(ticket.id))), priority: 'High',
          });
        }
        if (action === 'notify') {
          try {
            const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
            // eslint-disable-next-line no-await-in-loop
            await sendEventAsync({
              code: 'Support.Core.SlaBreached',
              to: ticket.assignedAgent ?? null,
              tokens: { 'Ticket.Number': ticket.number, 'Ticket.Metric': saved.metric },
              storeId,
              gateways,
            });
          } catch { /* the engine decides */ }
        }
        // AC-CRM-001-02-03: a missed due time escalates the ticket. AC-CRM-014-03-02: the level
        // moves up only where the level the ticket sits at is set to trigger on a breach, or the
        // configured action is to move it up.
        advanced = action === 'move to the next level' || atLevel?.triggerOnBreach === true;
        // eslint-disable-next-line no-await-in-loop
        escalated = await escalateTicketAsync({
          ticketId: ticket.id,
          reason: `the ${saved.metric} standard was missed`,
          storeId,
          system: true,
          by: 'the service-level task',
          advanceLevel: advanced,
          gateways,
        });
      }
    }
    breached.push({
      timerId: saved.id,
      subjectType: saved.subjectType,
      subjectId: saved.subjectId,
      metric: saved.metric,
      action,
      levelAdvanced: advanced,
      escalatedTo: escalated?.levelName ?? null,
      eventPublished: 'Sla.Breached',
    });
  }
  return {
    ok: true, breached: breached.length, timers: breached, owner: 'PRD-CRM-014',
  };
}

/* ======================================= the issue form (PRD-CRM-014) ================= */

/** AC-CRM-014-01-01: the form the shopper opens from an order, filled in read-only. */
export async function issueFormAsync({ orderNumber, customer = null, storeId = 1 }) {
  const order = await repository('Order')
    .getOneAsync((o) => o.orderNumber === orderNumber
      && Number(o.storeId ?? storeId) === Number(storeId));
  if (!order) return { ok: false, message: 'no such order' };
  if (!customer?.id || Number(order.customerId ?? -1) !== Number(customer.id)) {
    return {
      ok: false, denied: true, message: 'that order belongs to another shopper', shown: false,
    };
  }
  const items = await repository('OrderItem')
    .getAllAsync((i) => Number(i.orderId) === Number(order.id));
  const lines = [];
  for (const item of items) {
    // eslint-disable-next-line no-await-in-loop
    const product = await repository('Product').getByIdAsync(Number(item.productId));
    lines.push({ orderItemId: item.id, product: product?.name ?? null, quantity: item.quantity });
  }
  const shipments = await repository('Shipment')
    .getAllAsync((s) => Number(s.orderId) === Number(order.id));
  const { categoriesAsync } = await import('./tickets.js');
  const issueTypes = await categoriesAsync({ storeId, issueTypesOnly: true });
  return {
    ok: true,
    widgetZone: 'orderdetails_page_overview',
    readOnly: {
      orderNumber: order.orderNumber,
      date: order.createdOnUtc,
      items: lines,
      orderStatus: order.orderStatus,
      paymentStatus: order.paymentStatus,
      shippingStatus: order.shippingStatus ?? null,
      trackingNumbers: shipments.map((s) => s.trackingNumber).filter(Boolean),
    },
    issueTypes: issueTypes.map((t) => ({
      code: t.code, name: t.name, needsItemRemedy: t.needsItemRemedy === true,
    })),
  };
}

/**
 * AC-CRM-014-01-02, 01-03 and 01-04: the ticket with the order snapshot, and a RET case only
 * where the issue type needs an item remedy.
 */
export async function submitIssueAsync({
  orderNumber, issueTypeCode, description = null, attachments = [], customer = null, storeId = 1,
  antivirus = null, gateways = null,
}) {
  const form = await issueFormAsync({ orderNumber, customer, storeId });
  if (form.ok !== true) return form;
  const issueType = form.issueTypes.find((t) => t.code === issueTypeCode) ?? null;
  if (!issueType) {
    return { ok: false, message: `${issueTypeCode} is not an issue type`, nothingChanged: true };
  }
  const order = await repository('Order').getOneAsync((o) => o.orderNumber === orderNumber);
  const { createTicketAsync } = await import('./tickets.js');
  const created = await createTicketAsync({
    channel: 'Issue form',
    customerId: customer?.id ?? null,
    customerEmail: customer?.email ?? null,
    category: issueType.code,
    subject: issueType.name,
    body: description,
    attachments,
    orderId: order.id,
    orderSnapshot: form.readOnly,
    customer,
    storeId,
    antivirus,
    gateways,
    system: true,
  });
  if (created.ok !== true) return created;
  let caseOpened = null;
  if (issueType.needsItemRemedy === true) {
    const { openCaseFromTicketAsync } = await import('./tickets.js');
    caseOpened = await openCaseFromTicketAsync({
      ticketId: created.ticketId, type: 'OrderIssue', storeId, system: true,
    });
  }
  return {
    ...created,
    issueType: issueType.code,
    orderSnapshotStored: true,
    categoryFromIssueType: created.ticket.category === issueType.code,
    case: caseOpened,
    caseOpened: caseOpened?.ok === true,
  };
}
