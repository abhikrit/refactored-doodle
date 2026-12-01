// PRD-RET-007 dispute and issue cases, PRD-RET-008 the service levels and the escalation,
// PRD-RET-009 the retention and the reports, and PRD-RET-011 the buyer-seller mediation.
//
// BR-RET-060: a case closes as Closed only after the customer accepts the remedy; otherwise only
// as ClosedNoResponse, Withdrawn or ClosedExternal.
// BR-RET-061: every step, decision, evidence addition and escalation is in the case log.
// BR-RET-062: HasOpenCase is true while any case of the order is not in a closed state.
// BR-RET-063: only the parties and staff may read or post messages; a hidden message is kept.
// BR-RET-070: the timers come from the SLA component of PRD-CRM-014.
// PRD-RET-007, 008 and 011 are held by WF-ENG (the workflow engine), so the queue, the triage and
// the escalation matrix are built as the chapter proposes and labelled.

import { createHash } from 'node:crypto';
import { repository } from '../../../core/repository.js';
import { getSettingAsync } from '../../../core/settings.js';
import { authorizeAsync } from '../../../core/permissions.js';
import { auditAsync } from '../../../core/audit.js';
import { resource } from '../../../core/messages.js';
import { publishAsync } from '../../../core/events.js';
import { providers, registerProvider } from '../../../core/providers.js';
import { checkUploadAsync } from '../../product-adm/services/uploads.js';
import { RULES_EDIT } from './eligibility.js';
import { CASE_ATTACHMENT_CONTEXT } from './returns.js';

const now = () => new Date().toISOString();
const HOUR = 3600000;
const caseRepo = () => repository('DisputeCase');
const logRepo = () => repository('CaseLogEntry');
const messageRepo = () => repository('CaseMessage');
const evidenceRepo = () => repository('ReturnEvidence');
const issueTypeRepo = () => repository('IssueType');
const slaRepo = () => repository('CaseSlaPolicy');
const triageRepo = () => repository('CaseTriageRule');
const matrixRepo = () => repository('EscalationLevel');
const fileRepo = () => repository('CaseFile');

export const CASES_VIEW = 'Returns.Core.Cases.View';
export const CASES_EDIT = 'Returns.Core.Cases.CreateEditDelete';
export const CASES_MODERATE = 'Returns.Core.Cases.Moderate';
export const CASES_EXTERNAL = 'Returns.Core.Cases.ExternalEscalation';
export const PUBLIC_CASES = 'Returns.Core.PublicStore.Cases';
export const REPORTS_VIEW = 'Returns.Core.Reports.View';

export const WF_LABEL = 'Prototype default - decision WF-ENG pending';
export const T_MISS_LABEL = 'Prototype default - decision T-MISS pending';

/** SM-RET-02 */
export const CASE_STATE = {
  Open: 'Open',
  UnderInvestigation: 'UnderInvestigation',
  RemedyProposed: 'RemedyProposed',
  RemedyAccepted: 'RemedyAccepted',
  Closed: 'Closed',
  ClosedNoResponse: 'ClosedNoResponse',
  Escalated: 'Escalated',
  EscalatedExternal: 'EscalatedExternal',
  ClosedExternal: 'ClosedExternal',
  Withdrawn: 'Withdrawn',
  Breached: 'Breached',
};

export const CLOSED_STATES = [
  CASE_STATE.Closed, CASE_STATE.ClosedNoResponse, CASE_STATE.Withdrawn, CASE_STATE.ClosedExternal,
];

export const CASE_TYPES = ['OrderIssue', 'ReturnDispute', 'BuyerSellerDispute', 'PaymentDispute'];
export const REMEDIES = ['refund', 'replacement', 'repair', 'none'];

const denied = (permission) => ({
  ok: false, denied: true, permission, message: 'You do not have the permission for this.',
});

async function logStepAsync({
  caseId, step, actor, detail = {}, storeId = 1,
}) {
  const entry = await logRepo().insertAsync({
    disputeCaseId: Number(caseId),
    step,
    actor,
    detail,
    at: now(),
    storeId: Number(storeId),
  });
  return entry;
}

/* ================================================ the issue types ====================== */

/** AC-RET-007-01-01 and 01-03: the issue types, and whether each allows a case without a return. */
export async function saveIssueTypeAsync({
  code, name = null, allowsCaseWithoutReturn = true, customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(RULES_EDIT, customer)) return denied(RULES_EDIT);
  if (!code) return { ok: false, message: 'an issue type needs a code', nothingChanged: true };
  const existing = await issueTypeRepo().getOneAsync((t) => t.code === code
    && Number(t.storeId ?? storeId) === Number(storeId));
  const row = {
    code,
    name: name ?? code,
    allowsCaseWithoutReturn: allowsCaseWithoutReturn === true,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await issueTypeRepo().updateAsync({ ...existing, ...row })
    : await issueTypeRepo().insertAsync(row);
  return { ok: true, issueType: saved };
}

export const issueTypesAsync = ({ storeId = 1 } = {}) => issueTypeRepo()
  .getAllAsync((t) => Number(t.storeId ?? storeId) === Number(storeId));

/* ================================================ opening a case ====================== */

async function numberForAsync(storeId) {
  const count = (await caseRepo().getAllAsync(() => true)).length + 1;
  return `CASE-${new Date().getFullYear()}-${String(count).padStart(5, '0')}`;
}

/**
 * IC-RET-01 OpenCase. AC-RET-007-01-01, 01-02, 01-03, 02-03, 03-01, 06-01 and 07-01.
 */
export async function openCaseAsync({
  type = 'OrderIssue', orderId = null, itemIds = [], issueTypeCode = null, description = null,
  evidenceDownloadIds = [], sourceModule = null, sourceReference = null, raisedBy = null,
  vendorId = null, customer = null, storeId = 1, system = false,
}) {
  if (!CASE_TYPES.includes(type)) {
    return { ok: false, message: `a case is one of ${CASE_TYPES.join(', ')}`, nothingChanged: true };
  }
  if (!system && customer && !await authorizeAsync(PUBLIC_CASES, customer)
    && !await authorizeAsync(CASES_EDIT, customer)) {
    return denied(PUBLIC_CASES);
  }
  const order = orderId === null ? null : await repository('Order').getByIdAsync(Number(orderId));
  if (orderId !== null && !order) return { ok: false, message: 'no such order' };
  if (customer?.id && order && Number(order.customerId ?? -1) !== Number(customer.id)
    && !await authorizeAsync(CASES_EDIT, customer)) {
    return { ok: false, denied: true, message: 'that order belongs to another shopper' };
  }
  // AC-RET-007-01-03: an issue type that needs a return sends the shopper to the return form
  if (issueTypeCode !== null) {
    const issueType = await issueTypeRepo().getOneAsync((t) => t.code === issueTypeCode
      && Number(t.storeId ?? storeId) === Number(storeId));
    if (!issueType) {
      return { ok: false, message: `no issue type ${issueTypeCode} is configured`, nothingChanged: true };
    }
    if (issueType.allowsCaseWithoutReturn !== true) {
      return {
        ok: false,
        caseOpened: false,
        sendToReturnForm: true,
        returnFormPath: order ? `/account/returns/new/${order.orderNumber}` : '/account/orders',
        message: 'this kind of problem is handled as a return',
      };
    }
  }
  const number = await numberForAsync(storeId);
  const row = await caseRepo().insertAsync({
    number,
    type,
    status: CASE_STATE.Open,
    orderId: orderId === null ? null : Number(orderId),
    orderNumber: order?.orderNumber ?? null,
    itemIds,
    issueTypeCode,
    description,
    sourceModule,
    sourceReference,
    vendorId: vendorId === null ? null : Number(vendorId),
    customerId: order?.customerId ?? customer?.id ?? null,
    customerEmail: order?.customerEmail ?? customer?.email ?? null,
    raisedBy: raisedBy ?? customer?.email ?? sourceModule ?? 'the shopper',
    rejections: 0,
    openedOnUtc: now(),
    storeId: Number(storeId),
  });
  await logStepAsync({
    caseId: row.id,
    step: 'opened',
    actor: row.raisedBy,
    detail: { type, sourceModule, sourceReference },
    storeId,
  });
  for (const downloadId of evidenceDownloadIds) {
    // eslint-disable-next-line no-await-in-loop
    await evidenceRepo().insertAsync({
      disputeCaseId: row.id,
      downloadId: Number(downloadId),
      kind: 'Submitted',
      uploadedBy: row.raisedBy,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
  }
  // AC-RET-007-03-01: a proof of delivery already recorded is linked as evidence
  const pod = order
    ? await repository('ProofOfDelivery')
      .getOneAsync((p) => Number(p.orderId ?? -1) === Number(order.id))
    : null;
  if (pod) {
    await evidenceRepo().insertAsync({
      disputeCaseId: row.id,
      proofOfDeliveryId: pod.id,
      kind: 'ProofOfDelivery',
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
  }
  // AC-RET-007-02-03 and AC-RET-008-01-01: the timer of the step, in the SLA component
  const timer = await startTimerAsync({ caseRow: row, step: CASE_STATE.Open, storeId });
  // AC-RET-008-02-01: the triage rule
  const triaged = await applyTriageAsync({ caseRow: row, storeId });
  const topic = await caseTopicAsync({ storeId });
  await publishAsync('DisputeCase.Opened', {
    caseId: row.id,
    number: row.number,
    type,
    orderId: row.orderId,
    sourceReference,
    consumersOnlyEnqueue: true,
  });
  return {
    ok: true,
    case: triaged.case ?? row,
    caseId: row.id,
    number,
    status: CASE_STATE.Open,
    returnCreated: false,
    messageKey: 'Ret.CaseOpened',
    message: resource('Ret.CaseOpened'),
    proofOfDeliveryLinked: Boolean(pod),
    dueTimeUtc: timer.dueTimeUtc,
    slaOwner: 'PRD-CRM-014',
    priority: triaged.priority ?? null,
    queue: triaged.queue ?? null,
    topic,
    stateMachine: 'SM-RET-02',
    label: WF_LABEL,
  };
}

/** IC-RET-01 HasOpenCase and GetCases (BR-RET-062). */
export async function hasOpenCaseAsync({ orderId, storeId = 1 }) {
  const rows = await caseRepo().getAllAsync((c) => Number(c.orderId ?? -1) === Number(orderId)
    && Number(c.storeId ?? storeId) === Number(storeId));
  const open = rows.filter((c) => !CLOSED_STATES.includes(c.status));
  return {
    ok: true,
    hasOpenCase: open.length > 0,
    open: open.map((c) => ({ id: c.id, number: c.number, type: c.type, status: c.status })),
    cases: rows.map((c) => ({
      id: c.id, number: c.number, type: c.type, status: c.status, closed: CLOSED_STATES.includes(c.status),
    })),
    rule: 'BR-RET-062',
  };
}

export function registerCaseContract() {
  return registerProvider('IC-RET-01', {
    area: 'RET',
    feature: 'PRD-RET-007',
    name: 'OpenCase, HasOpenCase and GetCases',
    fn: async (request) => {
      if (request.operation === 'HasOpenCase' || request.operation === 'GetCases') {
        const answer = await hasOpenCaseAsync({
          orderId: request.orderId, storeId: request.storeId ?? 1,
        });
        return { ...answer, open: answer.hasOpenCase };
      }
      return openCaseAsync({ ...request, system: true });
    },
  });
}

async function caseTopicAsync({ storeId }) {
  const systemName = await getSettingAsync('ret.disputeprocesstopicsystemname', storeId);
  if (!systemName) {
    return { systemName: null, link: null, note: 'no dispute-process topic is configured' };
  }
  const topic = await repository('Topic').getOneAsync((t) => t.systemName === systemName);
  return {
    systemName,
    title: topic?.title ?? null,
    link: `/topic/${systemName}`,
    sharedWith: 'PRD-CAT-031 shows the same topic on the product and order pages',
  };
}

/* ================================================ the case view and the decisions ====== */

/** AC-RET-007-02-01: what a case shows. */
export async function caseViewAsync({ caseId, customer = null, storeId = 1 }) {
  const row = await caseRepo().getByIdAsync(Number(caseId));
  if (!row) return { ok: false, message: 'no such case' };
  const staff = customer ? await authorizeAsync(CASES_VIEW, customer) : false;
  const isCustomer = customer?.id && Number(row.customerId ?? -1) === Number(customer.id);
  const isSeller = customer?.vendorId && Number(row.vendorId ?? -1) === Number(customer.vendorId);
  if (!staff && !isCustomer && !isSeller) {
    return { ok: false, denied: true, message: 'this case is not yours' };
  }
  const order = row.orderId ? await repository('Order').getByIdAsync(Number(row.orderId)) : null;
  const returns = row.orderId
    ? await repository('ReturnRequest').getAllAsync((r) => Number(r.orderId) === Number(row.orderId))
    : [];
  const ticket = row.orderId
    ? await repository('SupportTicket').getOneAsync((t) => Number(t.orderId ?? -1) === Number(row.orderId))
    : null;
  const payment = row.orderId
    ? await repository('PaymentTransaction').getOneAsync((p) => Number(p.orderId ?? -1) === Number(row.orderId))
    : null;
  const evidence = await evidenceRepo()
    .getAllAsync((e) => Number(e.disputeCaseId ?? -1) === Number(row.id));
  const log = (await logRepo().getAllAsync((l) => Number(l.disputeCaseId) === Number(row.id)))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const vendor = row.vendorId ? await repository('Vendor').getByIdAsync(Number(row.vendorId)) : null;
  const timer = await repository('CaseTimer')
    .getOneAsync((t) => Number(t.disputeCaseId) === Number(row.id) && t.running === true);
  return {
    ok: true,
    case: row,
    status: row.status,
    type: row.type,
    parties: {
      customer: row.customerEmail ?? null,
      seller: vendor?.name ?? null,
      staff: row.assignee ?? null,
    },
    order: order ? { id: order.id, orderNumber: order.orderNumber } : null,
    returns: returns.map((r) => ({ id: r.id, customNumber: r.customNumber, status: r.status })),
    ticket: ticket ? { id: ticket.id, number: ticket.number ?? null } : null,
    payment: payment ? { id: payment.id, status: payment.status ?? null } : null,
    evidence: evidence.map((e) => ({
      kind: e.kind, downloadId: e.downloadId ?? null, proofOfDeliveryId: e.proofOfDeliveryId ?? null,
    })),
    log: log.map((l) => ({
      step: l.step, actor: l.actor, at: l.at, detail: l.detail,
    })),
    dueTimeUtc: timer?.dueTimeUtc ?? null,
    topic: await caseTopicAsync({ storeId }),
    label: WF_LABEL,
  };
}

export async function takeCaseAsync({ caseId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(CASES_EDIT, customer)) return denied(CASES_EDIT);
  const row = await caseRepo().getByIdAsync(Number(caseId));
  if (!row) return { ok: false, message: 'no such case' };
  if (row.status !== CASE_STATE.Open) {
    return { ok: false, message: `a ${row.status} case is not taken`, nothingChanged: true };
  }
  const saved = await caseRepo().updateAsync({
    ...row, status: CASE_STATE.UnderInvestigation, assignee: customer?.email ?? null,
  });
  await logStepAsync({
    caseId: row.id, step: 'taken', actor: customer?.email ?? null, storeId,
  });
  await startTimerAsync({ caseRow: saved, step: CASE_STATE.UnderInvestigation, storeId });
  return { ok: true, case: saved, status: saved.status };
}

/** AC-RET-007-02-02: the decision with its remedy. */
export async function recordDecisionAsync({
  caseId, outcome, reasons = null, remedy = 'none', amount = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CASES_EDIT, customer)) return denied(CASES_EDIT);
  const row = await caseRepo().getByIdAsync(Number(caseId));
  if (!row) return { ok: false, message: 'no such case' };
  if (![CASE_STATE.UnderInvestigation, CASE_STATE.Escalated, CASE_STATE.Open].includes(row.status)) {
    return {
      ok: false,
      messageKey: 'Ret.StatusChangeNotAllowed',
      message: resource('Ret.StatusChangeNotAllowed'),
      status: row.status,
      nothingChanged: true,
    };
  }
  if (!REMEDIES.includes(remedy)) {
    return { ok: false, message: `a remedy is one of ${REMEDIES.join(', ')}`, nothingChanged: true };
  }
  const saved = await caseRepo().updateAsync({
    ...row,
    status: CASE_STATE.RemedyProposed,
    outcome,
    decisionReasons: reasons,
    remedy,
    remedyAmount: amount === null ? null : Number(amount),
    remedyProposedOnUtc: now(),
    decidedBy: customer?.email ?? null,
  });
  await logStepAsync({
    caseId: row.id,
    step: 'decision',
    actor: customer?.email ?? null,
    detail: {
      outcome, reasons, remedy, amount,
    },
    storeId,
  });
  await auditAsync({
    event: 'AUD-RET-007',
    area: 'RET',
    feature: 'PRD-RET-007',
    entity: 'DisputeCase',
    entityId: row.id,
    actor: customer?.email ?? null,
    storeId,
    after: {
      outcome, remedy, amount, status: CASE_STATE.RemedyProposed,
    },
  });
  let told = false;
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    await sendEventAsync({
      code: 'Returns.Core.CaseUpdated',
      to: row.customerEmail,
      tokens: { 'Case.Number': row.number, 'Case.Remedy': remedy },
      storeId,
    });
    told = true;
  } catch { /* the engine decides */ }
  await startTimerAsync({ caseRow: saved, step: CASE_STATE.RemedyProposed, storeId });
  await publishAsync('DisputeCase.RemedyProposed', {
    caseId: row.id, number: row.number, remedy, consumersOnlyEnqueue: true,
  });
  return {
    ok: true,
    case: saved,
    status: CASE_STATE.RemedyProposed,
    messageKey: 'Ret.RemedyProposed',
    message: resource('Ret.RemedyProposed'),
    customerTold: told,
    inCaseLog: true,
  };
}

/** AC-RET-007-04-01 and 04-02: the shopper accepts or rejects. */
export async function decideRemedyAsync({
  caseId, decision, reason = null, customer = null, storeId = 1,
}) {
  const row = await caseRepo().getByIdAsync(Number(caseId));
  if (!row) return { ok: false, message: 'no such case' };
  if (customer?.id && Number(row.customerId ?? -1) !== Number(customer.id)) {
    return { ok: false, denied: true, message: 'this case is not yours' };
  }
  if (row.status !== CASE_STATE.RemedyProposed) {
    return {
      ok: false,
      messageKey: 'Ret.StatusChangeNotAllowed',
      message: resource('Ret.StatusChangeNotAllowed'),
      status: row.status,
      nothingChanged: true,
    };
  }
  if (decision === 'accept') {
    const accepted = await caseRepo().updateAsync({
      ...row, status: CASE_STATE.RemedyAccepted, remedyAcceptedOnUtc: now(),
    });
    await logStepAsync({
      caseId: row.id, step: 'remedy accepted', actor: customer?.email ?? row.customerEmail, storeId,
    });
    let refund = null;
    if (row.remedy === 'refund') {
      const { raiseTriggerAsync } = await import('./refunds.js');
      const lines = (row.itemIds ?? []).map((orderItemId) => ({
        orderItemId: Number(orderItemId), amount: row.remedyAmount ?? null,
      }));
      refund = await raiseTriggerAsync({
        sourceModule: 'PRD-RET-007',
        sourceType: 'Case',
        sourceId: row.id,
        orderId: row.orderId,
        lines: lines.length > 0 ? lines : [],
        parts: lines.length === 0 && row.remedyAmount
          ? [{ component: 'CaseRemedy', amount: Number(row.remedyAmount) }]
          : [],
        reason: `the remedy of case ${row.number}`,
        storeId,
      });
    }
    const done = row.remedy === 'none' || refund?.ok === true;
    const closed = done
      ? await caseRepo().updateAsync({
        ...accepted, status: CASE_STATE.Closed, closedOnUtc: now(),
      })
      : accepted;
    if (done) {
      await logStepAsync({ caseId: row.id, step: 'closed', actor: 'the system', storeId });
      await stopTimersAsync({ caseId: row.id });
      await publishAsync('DisputeCase.Closed', {
        caseId: row.id, number: row.number, outcome: row.outcome ?? null, consumersOnlyEnqueue: true,
      });
    }
    return {
      ok: true,
      case: closed,
      status: closed.status,
      refund: refund === null ? null : { requested: refund.ok === true, triggerId: refund.trigger?.id ?? null },
      remedyThrough: row.remedy === 'refund' ? 'PRD-RET-005' : null,
    };
  }
  if (decision !== 'reject') {
    return { ok: false, message: 'a remedy is accepted or rejected', nothingChanged: true };
  }
  if (!reason) return { ok: false, message: 'a rejection carries a reason', nothingChanged: true };
  const limit = await getSettingAsync('ret.remedyrejectionlimit', storeId);
  const stated = limit !== undefined && limit !== null;
  const rejections = Number(row.rejections ?? 0) + 1;
  const escalate = stated && rejections >= Number(limit);
  const saved = await caseRepo().updateAsync({
    ...row,
    rejections,
    status: escalate ? CASE_STATE.Escalated : CASE_STATE.UnderInvestigation,
    lastRejectionReason: reason,
  });
  await logStepAsync({
    caseId: row.id,
    step: 'remedy rejected',
    actor: customer?.email ?? row.customerEmail,
    detail: { reason, rejections },
    storeId,
  });
  let level = null;
  if (escalate) level = await escalateAsync({ caseRow: saved, by: 'the rejection limit', storeId });
  return {
    ok: true,
    case: saved,
    status: saved.status,
    rejections,
    limitStated: stated,
    setting: 'ret.remedyrejectionlimit',
    escalatedTo: level?.level ?? null,
  };
}

/** AC-RET-007-04-03: the wait for an answer, and the close staff may record. */
export async function runAcceptanceWaitTaskAsync({ storeId = 1, at = null } = {}) {
  const hours = await getSettingAsync('ret.remedyacceptancewaithours', storeId);
  const stated = hours !== undefined && hours !== null;
  const when = at ? new Date(at) : new Date();
  const flagged = [];
  for (const row of await caseRepo().getAllAsync((c) => c.status === CASE_STATE.RemedyProposed
    && Number(c.storeId ?? storeId) === Number(storeId))) {
    if (!stated) continue;
    const proposed = new Date(row.remedyProposedOnUtc ?? row.openedOnUtc ?? now());
    if (when.getTime() - proposed.getTime() < Number(hours) * HOUR) continue;
    // eslint-disable-next-line no-await-in-loop
    const saved = await caseRepo().updateAsync({
      ...row, waitingFlagged: true, flaggedOnUtc: now(),
    });
    flagged.push(saved.id);
    // eslint-disable-next-line no-await-in-loop
    await logStepAsync({
      caseId: row.id, step: 'flagged for staff: no answer to the remedy', actor: 'the acceptance task', storeId,
    });
  }
  return {
    ok: true,
    flagged: flagged.length,
    cases: flagged,
    closedAutomatically: 0,
    neverClosedAutomatically: true,
    waitStated: stated,
    setting: 'ret.remedyacceptancewaithours',
  };
}

export async function closeNoResponseAsync({
  caseId, reason, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CASES_EDIT, customer)) return denied(CASES_EDIT);
  const row = await caseRepo().getByIdAsync(Number(caseId));
  if (!row) return { ok: false, message: 'no such case' };
  if (!reason) return { ok: false, message: 'a close carries a reason', nothingChanged: true };
  if (row.status !== CASE_STATE.RemedyProposed) {
    return { ok: false, message: 'only a case waiting for an answer closes this way', nothingChanged: true };
  }
  const saved = await caseRepo().updateAsync({
    ...row, status: CASE_STATE.ClosedNoResponse, closeReason: reason, closedOnUtc: now(),
  });
  await logStepAsync({
    caseId: row.id, step: 'closed without an answer', actor: customer?.email ?? null, detail: { reason }, storeId,
  });
  await stopTimersAsync({ caseId: row.id });
  return { ok: true, case: saved, status: CASE_STATE.ClosedNoResponse };
}

export async function withdrawCaseAsync({ caseId, customer = null, storeId = 1 }) {
  const row = await caseRepo().getByIdAsync(Number(caseId));
  if (!row) return { ok: false, message: 'no such case' };
  if (customer?.id && Number(row.customerId ?? -1) !== Number(customer.id)) {
    return { ok: false, denied: true, message: 'this case is not yours' };
  }
  if (![CASE_STATE.Open, CASE_STATE.UnderInvestigation].includes(row.status)) {
    return { ok: false, message: `a ${row.status} case cannot be withdrawn`, nothingChanged: true };
  }
  const saved = await caseRepo().updateAsync({
    ...row, status: CASE_STATE.Withdrawn, closedOnUtc: now(),
  });
  await logStepAsync({
    caseId: row.id, step: 'withdrawn', actor: customer?.email ?? row.customerEmail, storeId,
  });
  await stopTimersAsync({ caseId: row.id });
  return { ok: true, case: saved, status: CASE_STATE.Withdrawn };
}

export const casesAsync = ({ storeId = 1, status = null, type = null } = {}) => caseRepo()
  .getAllAsync((c) => Number(c.storeId ?? storeId) === Number(storeId)
    && (status === null || c.status === status)
    && (type === null || c.type === type));

export const caseLogAsync = (caseId) => logRepo()
  .getAllAsync((l) => Number(l.disputeCaseId) === Number(caseId));

/* ================================================ the deliveries LOG reports =========== */

/** AC-RET-007-01-02: a bad delivery outcome opens a case; the consumer only enqueues. */
export async function enqueueDeliveryOutcomeAsync({
  orderId, shipmentId = null, outcome, storeId = 1,
}) {
  if (!['Lost', 'Damaged', 'ReturnedToSender'].includes(outcome)) {
    return { ok: true, enqueued: false, outcome, reason: 'this outcome opens no case' };
  }
  const job = await repository('CaseJob').insertAsync({
    orderId: Number(orderId),
    shipmentId: shipmentId === null ? null : Number(shipmentId),
    source: 'PRD-LOG-013',
    outcome,
    status: 'Queued',
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return { ok: true, enqueued: true, job };
}

export async function runCaseJobTaskAsync({ storeId = 1 } = {}) {
  const jobs = await repository('CaseJob')
    .getAllAsync((j) => j.status === 'Queued' && Number(j.storeId ?? storeId) === Number(storeId));
  const opened = [];
  const skipped = [];
  for (const job of jobs) {
    // eslint-disable-next-line no-await-in-loop
    const existing = await caseRepo().getOneAsync((c) => Number(c.orderId ?? -1) === Number(job.orderId)
      && c.type === 'OrderIssue'
      && Number(c.shipmentId ?? -1) === Number(job.shipmentId ?? -1)
      && !CLOSED_STATES.includes(c.status));
    if (existing) {
      skipped.push({ orderId: job.orderId, caseId: existing.id, why: 'a case is already open for that shipment' });
      // eslint-disable-next-line no-await-in-loop
      await repository('CaseJob').updateAsync({ ...job, status: 'Skipped', ranOnUtc: now() });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const answer = await openCaseAsync({
      type: 'OrderIssue',
      orderId: job.orderId,
      description: `the delivery outcome of this order was recorded as ${job.outcome}`,
      sourceModule: job.source,
      sourceReference: job.shipmentId === null ? null : `shipment ${job.shipmentId}`,
      raisedBy: job.source,
      storeId,
      system: true,
    });
    if (answer.ok === true) {
      // eslint-disable-next-line no-await-in-loop
      await caseRepo().updateAsync({
        ...(await caseRepo().getByIdAsync(Number(answer.caseId))), shipmentId: job.shipmentId ?? null,
      });
      opened.push({ orderId: job.orderId, caseId: answer.caseId, number: answer.number });
    }
    // eslint-disable-next-line no-await-in-loop
    await repository('CaseJob').updateAsync({
      ...job, status: answer.ok === true ? 'Done' : 'Failed', ranOnUtc: now(),
    });
  }
  return {
    ok: true,
    opened: opened.length,
    cases: opened,
    skipped,
    refundOnlyFromARemedy: true,
    customerMessageKey: 'Ret.CaseOpened',
  };
}

/** AC-RET-007-02-04: a withdrawn listing flags the open cases of the orders that hold it. */
export async function flagWithdrawnListingAsync({ productId, reference = null, storeId = 1 }) {
  const items = await repository('OrderItem')
    .getAllAsync((i) => Number(i.productId) === Number(productId));
  const orderIds = [...new Set(items.map((i) => Number(i.orderId)))];
  const flagged = [];
  for (const row of await caseRepo().getAllAsync((c) => orderIds.includes(Number(c.orderId ?? -1))
    && !CLOSED_STATES.includes(c.status)
    && Number(c.storeId ?? storeId) === Number(storeId))) {
    // eslint-disable-next-line no-await-in-loop
    const saved = await caseRepo().updateAsync({
      ...row, withdrawnListingReference: reference ?? `product ${productId}`, flaggedInQueue: true,
    });
    // eslint-disable-next-line no-await-in-loop
    await logStepAsync({
      caseId: row.id,
      step: 'the listing of an item was withdrawn',
      actor: 'PRD-CAT-024',
      detail: { reference, productId },
      storeId,
    });
    flagged.push({ caseId: saved.id, status: saved.status });
  }
  return {
    ok: true,
    flagged: flagged.length,
    cases: flagged,
    statusChanged: false,
    remedyChanged: false,
    refundChanged: false,
    rule: 'BR-CAT-015',
  };
}

/* ================================================ the timers and the escalation ======== */

/** AC-RET-008-01-01: an SLA policy per case type and category. */
export async function saveSlaPolicyAsync({
  caseType, category = null, metric = 'resolution', hours = null, pauseWhenWaitingForCustomer = false,
  escalationAction = 'notify', customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(RULES_EDIT, customer)) return denied(RULES_EDIT);
  if (!['sellerResponse', 'resolution'].includes(metric)) {
    return { ok: false, message: 'a metric is the seller response or the resolution', nothingChanged: true };
  }
  const existing = await slaRepo().getOneAsync((p) => p.caseType === caseType
    && (p.category ?? null) === (category ?? null)
    && p.metric === metric
    && Number(p.storeId ?? storeId) === Number(storeId));
  const row = {
    caseType,
    category,
    metric,
    hours: hours === null ? null : Number(hours),
    pauseWhenWaitingForCustomer: pauseWhenWaitingForCustomer === true,
    escalationAction,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await slaRepo().updateAsync({ ...existing, ...row })
    : await slaRepo().insertAsync(row);
  return {
    ok: true,
    policy: saved,
    durationsStated: hours !== null && hours !== undefined,
    slaOwner: 'PRD-CRM-014',
    rule: 'BR-RET-070',
  };
}

export const slaPoliciesAsync = ({ storeId = 1 } = {}) => slaRepo()
  .getAllAsync((p) => Number(p.storeId ?? storeId) === Number(storeId));

async function startTimerAsync({ caseRow, step, storeId = 1 }) {
  const policy = (await slaPoliciesAsync({ storeId }))
    .find((p) => p.caseType === caseRow.type
      && (p.category === null || p.category === undefined || p.category === caseRow.issueTypeCode))
    ?? null;
  if (!policy || policy.hours === null || policy.hours === undefined) {
    return {
      dueTimeUtc: null,
      stated: false,
      slaOwner: 'PRD-CRM-014',
      note: 'no SLA policy with a duration is configured for this case type',
    };
  }
  const existing = await repository('CaseTimer')
    .getAllAsync((t) => Number(t.disputeCaseId) === Number(caseRow.id) && t.running === true);
  for (const timer of existing) {
    // eslint-disable-next-line no-await-in-loop
    await repository('CaseTimer').updateAsync({ ...timer, running: false, stoppedOnUtc: now() });
  }
  const timer = await repository('CaseTimer').insertAsync({
    disputeCaseId: Number(caseRow.id),
    step,
    metric: policy.metric,
    policyId: policy.id,
    startedOnUtc: now(),
    dueTimeUtc: new Date(Date.now() + Number(policy.hours) * HOUR).toISOString(),
    running: true,
    paused: false,
    storeId: Number(storeId),
  });
  return {
    dueTimeUtc: timer.dueTimeUtc, stated: true, timer, slaOwner: 'PRD-CRM-014',
  };
}

async function stopTimersAsync({ caseId }) {
  const timers = await repository('CaseTimer')
    .getAllAsync((t) => Number(t.disputeCaseId) === Number(caseId) && t.running === true);
  for (const timer of timers) {
    // eslint-disable-next-line no-await-in-loop
    await repository('CaseTimer').updateAsync({ ...timer, running: false, stoppedOnUtc: now() });
  }
  return { stopped: timers.length };
}

/** AC-RET-008-01-03: the policy may pause the clock while the case waits for the customer. */
export async function pauseForCustomerAsync({ caseId, waiting = true, storeId = 1 }) {
  const row = await caseRepo().getByIdAsync(Number(caseId));
  if (!row) return { ok: false, message: 'no such case' };
  const timer = await repository('CaseTimer')
    .getOneAsync((t) => Number(t.disputeCaseId) === Number(caseId) && t.running === true);
  if (!timer) return { ok: true, paused: false, note: 'this case has no running timer' };
  const policy = timer.policyId ? await slaRepo().getByIdAsync(Number(timer.policyId)) : null;
  if (policy?.pauseWhenWaitingForCustomer !== true) {
    return {
      ok: true, paused: false, policyPauses: false, dueTimeUtc: timer.dueTimeUtc,
    };
  }
  if (waiting) {
    const saved = await repository('CaseTimer').updateAsync({
      ...timer, paused: true, pausedOnUtc: now(),
    });
    return {
      ok: true, paused: true, pausedOnUtc: saved.pausedOnUtc, dueTimeUtc: saved.dueTimeUtc,
    };
  }
  const pausedFor = timer.pausedOnUtc
    ? Date.now() - new Date(timer.pausedOnUtc).getTime()
    : 0;
  const saved = await repository('CaseTimer').updateAsync({
    ...timer,
    paused: false,
    pausedOnUtc: null,
    dueTimeUtc: new Date(new Date(timer.dueTimeUtc).getTime() + pausedFor).toISOString(),
  });
  return {
    ok: true, paused: false, resumed: true, dueTimeUtc: saved.dueTimeUtc, pausedForMs: pausedFor,
  };
}

/** AC-RET-008-04-01: the escalation matrix. */
export async function saveEscalationLevelAsync({
  category = null, level, name, assigneeRole = null, external = false, body = null,
  customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(RULES_EDIT, customer)) return denied(RULES_EDIT);
  const existing = await matrixRepo().getOneAsync((l) => (l.category ?? null) === (category ?? null)
    && Number(l.level) === Number(level)
    && Number(l.storeId ?? storeId) === Number(storeId));
  const row = {
    category,
    level: Number(level),
    name,
    assigneeRole,
    external: external === true,
    body,
    storeId: Number(storeId),
  };
  const saved = existing
    ? await matrixRepo().updateAsync({ ...existing, ...row })
    : await matrixRepo().insertAsync(row);
  return {
    ok: true,
    level: saved,
    malawiPostLevels: 'the Malawi Post levels follow its Complaints and ADR Policy, which is not provided',
    label: T_MISS_LABEL,
  };
}

export const escalationMatrixAsync = ({ storeId = 1 } = {}) => matrixRepo()
  .getAllAsync((l) => Number(l.storeId ?? storeId) === Number(storeId));

async function escalateAsync({ caseRow, by = 'staff', storeId = 1 }) {
  // the levels configured for this category, and only where there are none, the general ones
  const all = await escalationMatrixAsync({ storeId });
  const forCategory = all.filter((l) => (l.category ?? null) === (caseRow.issueTypeCode ?? null)
    && l.category !== null && l.category !== undefined);
  const levels = (forCategory.length > 0
    ? forCategory
    : all.filter((l) => l.category === null || l.category === undefined))
    .sort((a, b) => Number(a.level) - Number(b.level));
  const current = Number(caseRow.escalationLevel ?? 0);
  const next = levels.find((l) => Number(l.level) > current) ?? null;
  const saved = await caseRepo().updateAsync({
    ...caseRow,
    status: CASE_STATE.Escalated,
    escalationLevel: next?.level ?? current,
    escalationLevelName: next?.name ?? caseRow.escalationLevelName ?? null,
    assignee: next?.assigneeRole ?? caseRow.assignee ?? null,
    escalatedOnUtc: now(),
  });
  await logStepAsync({
    caseId: caseRow.id,
    step: 'escalated',
    actor: by,
    detail: { to: next?.name ?? 'no further level is configured', level: next?.level ?? null },
    storeId,
  });
  await auditAsync({
    event: 'AUD-RET-008',
    area: 'RET',
    feature: 'PRD-RET-008',
    entity: 'DisputeCase',
    entityId: caseRow.id,
    actor: by,
    storeId,
    after: { escalatedTo: next?.name ?? null, level: next?.level ?? null },
  });
  let told = false;
  try {
    const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
    await sendEventAsync({
      code: 'Returns.Core.CaseUpdated',
      to: null,
      tokens: { 'Case.Number': caseRow.number, 'Case.Escalation': next?.name ?? '' },
      storeId,
    });
    told = true;
  } catch { /* the engine decides */ }
  return {
    case: saved,
    level: next,
    assigneeAndNextLevelNotified: told,
    matrixConfigured: levels.length > 0,
    label: T_MISS_LABEL,
  };
}

export async function escalateCaseAsync({ caseId, customer = null, storeId = 1 }) {
  if (!await authorizeAsync(CASES_EDIT, customer)) return denied(CASES_EDIT);
  const row = await caseRepo().getByIdAsync(Number(caseId));
  if (!row) return { ok: false, message: 'no such case' };
  if (CLOSED_STATES.includes(row.status)) {
    return { ok: false, message: `a ${row.status} case is not escalated`, nothingChanged: true };
  }
  const answer = await escalateAsync({ caseRow: row, by: customer?.email ?? 'staff', storeId });
  return {
    ok: true,
    case: answer.case,
    status: CASE_STATE.Escalated,
    level: answer.level?.name ?? null,
    label: T_MISS_LABEL,
  };
}

/** AC-RET-008-01-02 and 05-01: the SLA task. */
export async function runSlaTaskAsync({ storeId = 1, at = null } = {}) {
  const when = at ? new Date(at) : new Date();
  const breached = [];
  for (const timer of await repository('CaseTimer')
    .getAllAsync((t) => t.running === true && t.paused !== true
      && Number(t.storeId ?? storeId) === Number(storeId))) {
    if (!timer.dueTimeUtc || new Date(timer.dueTimeUtc) >= when) continue;
    // eslint-disable-next-line no-await-in-loop
    const row = await caseRepo().getByIdAsync(Number(timer.disputeCaseId));
    if (!row || CLOSED_STATES.includes(row.status)) continue;
    // eslint-disable-next-line no-await-in-loop
    const policy = timer.policyId ? await slaRepo().getByIdAsync(Number(timer.policyId)) : null;
    // eslint-disable-next-line no-await-in-loop
    await caseRepo().updateAsync({ ...row, breached: true, breachedOnUtc: now() });
    // eslint-disable-next-line no-await-in-loop
    const escalated = await escalateAsync({
      caseRow: await caseRepo().getByIdAsync(Number(row.id)),
      by: 'the service-level task',
      storeId,
    });
    // eslint-disable-next-line no-await-in-loop
    await repository('CaseTimer').updateAsync({ ...timer, running: false, breached: true });
    breached.push({
      caseId: row.id,
      number: row.number,
      escalatedTo: escalated.level?.name ?? null,
      action: policy?.escalationAction ?? 'notify',
      notified: escalated.assigneeAndNextLevelNotified,
    });
  }
  return {
    ok: true, breached: breached.length, cases: breached, slaOwner: 'PRD-CRM-014',
  };
}

/** AC-RET-008-02-01: the triage rule, written into the case log. */
export async function saveTriageRuleAsync({
  reasonCode = null, issueTypeCode = null, orderValueAbove = null, priority, queue,
  customer = null, storeId = 1, system = false,
}) {
  if (!system && !await authorizeAsync(RULES_EDIT, customer)) return denied(RULES_EDIT);
  const saved = await triageRepo().insertAsync({
    reasonCode,
    issueTypeCode,
    orderValueAbove: orderValueAbove === null ? null : Number(orderValueAbove),
    priority,
    queue,
    storeId: Number(storeId),
  });
  return { ok: true, rule: saved, label: WF_LABEL };
}

export const triageRulesAsync = ({ storeId = 1 } = {}) => triageRepo()
  .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId));

async function applyTriageAsync({ caseRow, storeId }) {
  const rules = await triageRulesAsync({ storeId });
  if (rules.length === 0) return { case: caseRow, priority: null, queue: null };
  const order = caseRow.orderId
    ? await repository('Order').getByIdAsync(Number(caseRow.orderId))
    : null;
  const value = Number(order?.total ?? 0);
  const rule = rules.find((r) => (r.issueTypeCode === null || r.issueTypeCode === undefined
      || r.issueTypeCode === caseRow.issueTypeCode)
    && (r.reasonCode === null || r.reasonCode === undefined || r.reasonCode === caseRow.issueTypeCode)
    && (r.orderValueAbove === null || r.orderValueAbove === undefined
      || value > Number(r.orderValueAbove))) ?? null;
  if (!rule) return { case: caseRow, priority: null, queue: null };
  const saved = await caseRepo().updateAsync({
    ...caseRow, priority: rule.priority, queue: rule.queue, triageRuleId: rule.id,
  });
  await logStepAsync({
    caseId: caseRow.id,
    step: 'triaged',
    actor: 'the triage rules',
    detail: { ruleId: rule.id, priority: rule.priority, queue: rule.queue },
    storeId,
  });
  return { case: saved, priority: rule.priority, queue: rule.queue };
}

/* ================================================ the external escalation ============== */

/** AC-RET-008-03-01 and AC-RET-011-03-04: the case file, with the whole thread. */
export async function escalateExternallyAsync({
  caseId, body = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CASES_EXTERNAL, customer)) return denied(CASES_EXTERNAL);
  const row = await caseRepo().getByIdAsync(Number(caseId));
  if (!row) return { ok: false, message: 'no such case' };
  const allowed = await getSettingAsync('ret.externalescalationcategories', storeId);
  const categories = Array.isArray(allowed) ? allowed : null;
  if (categories !== null && !categories.includes(row.issueTypeCode ?? '')) {
    return {
      ok: false,
      message: 'this case category is not escalated outside the shop',
      categoriesConfigured: categories,
      nothingChanged: true,
    };
  }
  const log = await caseLogAsync(row.id);
  const evidence = await evidenceRepo()
    .getAllAsync((e) => Number(e.disputeCaseId ?? -1) === Number(row.id));
  const messages = await messageRepo()
    .getAllAsync((m) => Number(m.disputeCaseId) === Number(row.id));
  const contents = {
    summary: {
      number: row.number,
      type: row.type,
      status: row.status,
      orderNumber: row.orderNumber,
      outcome: row.outcome ?? null,
      remedy: row.remedy ?? null,
    },
    evidence: evidence.map((e) => ({ kind: e.kind, downloadId: e.downloadId ?? null })),
    log: log.map((l) => ({ step: l.step, actor: l.actor, at: l.at })),
    messages: messages.map((m) => ({
      sender: m.sender,
      at: m.at,
      body: m.body,
      hidden: m.hidden === true,
      moderation: m.moderationReason ?? null,
    })),
  };
  const hash = createHash('sha256').update(JSON.stringify(contents)).digest('hex');
  const file = await fileRepo().insertAsync({
    disputeCaseId: row.id,
    fileName: `case-${row.number}.zip`,
    contents,
    hash,
    exportedBy: customer?.email ?? null,
    exportedOnUtc: now(),
    storeId: Number(storeId),
  });
  const saved = await caseRepo().updateAsync({
    ...row,
    status: CASE_STATE.EscalatedExternal,
    externalBody: body,
    caseFileId: file.id,
    escalatedExternallyOnUtc: now(),
  });
  await logStepAsync({
    caseId: row.id,
    step: 'escalated outside the shop',
    actor: customer?.email ?? null,
    detail: { body, fileHash: hash },
    storeId,
  });
  await auditAsync({
    event: 'AUD-RET-008',
    area: 'RET',
    feature: 'PRD-RET-008',
    entity: 'DisputeCase',
    entityId: row.id,
    actor: customer?.email ?? null,
    storeId,
    after: { externalBody: body, fileName: file.fileName, fileHash: hash },
  });
  return {
    ok: true,
    case: saved,
    status: CASE_STATE.EscalatedExternal,
    caseFile: {
      fileName: file.fileName,
      hash,
      summary: true,
      evidence: contents.evidence.length,
      log: contents.log.length,
      messages: contents.messages.length,
      hiddenMessagesIncluded: contents.messages.some((m) => m.hidden),
    },
    rule: 'BR-RET-071',
  };
}

/** AC-RET-008-03-02: the outcome the external body reports. */
export async function recordExternalOutcomeAsync({
  caseId, outcome, reference = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CASES_EXTERNAL, customer)) return denied(CASES_EXTERNAL);
  const row = await caseRepo().getByIdAsync(Number(caseId));
  if (!row) return { ok: false, message: 'no such case' };
  if (row.status !== CASE_STATE.EscalatedExternal) {
    return { ok: false, message: 'this case is not with an external body', nothingChanged: true };
  }
  const saved = await caseRepo().updateAsync({
    ...row,
    status: CASE_STATE.ClosedExternal,
    externalOutcome: outcome,
    externalReference: reference,
    closedOnUtc: now(),
  });
  await logStepAsync({
    caseId: row.id,
    step: 'the external outcome was recorded',
    actor: customer?.email ?? null,
    detail: { outcome, reference },
    storeId,
  });
  await stopTimersAsync({ caseId: row.id });
  return {
    ok: true, case: saved, status: CASE_STATE.ClosedExternal, outcome, reference,
  };
}

/* ================================================ the messages (PRD-RET-011) =========== */

/** AC-RET-011-01-01, 02-01 and 03-02: a message of a party, held back where pre-moderation is on. */
export async function postMessageAsync({
  caseId, body, attachments = [], customer = null, storeId = 1, antivirus = null,
}) {
  const row = await caseRepo().getByIdAsync(Number(caseId));
  if (!row) return { ok: false, message: 'no such case' };
  const staff = customer ? await authorizeAsync(CASES_VIEW, customer) : false;
  const isCustomer = customer?.id && Number(row.customerId ?? -1) === Number(customer.id);
  const isSeller = customer?.vendorId && Number(row.vendorId ?? -1) === Number(customer.vendorId);
  if (!staff && !isCustomer && !isSeller) {
    return {
      ok: false, denied: true, message: 'only the parties of this case and our staff may write here', rule: 'BR-RET-063',
    };
  }
  if (!body) return { ok: false, message: 'a message carries some text', nothingChanged: true };
  const stored = [];
  for (const file of attachments) {
    // eslint-disable-next-line no-await-in-loop
    const check = await checkUploadAsync({
      contextCode: CASE_ATTACHMENT_CONTEXT,
      fileName: file.fileName,
      bytes: Buffer.from(file.bytes ?? Buffer.alloc(0)),
      antivirus,
      actor: customer?.email ?? 'a party',
    });
    if (check.ok !== true) {
      return {
        ...check, posted: false, checkedBy: 'PRD-ADM-008', contract: 'IC-ADM-08',
      };
    }
    // eslint-disable-next-line no-await-in-loop
    const download = await repository('Download').insertAsync({
      downloadGuid: `case-${row.id}-${stored.length + 1}-${Date.now()}`,
      filename: file.fileName,
      bytes: Buffer.from(file.bytes ?? Buffer.alloc(0)),
      bytesLength: Buffer.from(file.bytes ?? Buffer.alloc(0)).length,
    });
    stored.push(download);
    // eslint-disable-next-line no-await-in-loop
    await evidenceRepo().insertAsync({
      disputeCaseId: row.id,
      downloadId: download.id,
      kind: 'Message',
      uploadedBy: customer?.email ?? null,
      createdOnUtc: now(),
      storeId: Number(storeId),
    });
  }
  const preModeration = await getSettingAsync('ret.casemessagepremoderation', storeId);
  const stated = preModeration !== undefined && preModeration !== null;
  const held = preModeration === true && !staff;
  const message = await messageRepo().insertAsync({
    disputeCaseId: row.id,
    sender: customer?.email ?? 'staff',
    senderRole: staff ? 'staff' : (isSeller ? 'seller' : 'customer'),
    body,
    attachments: stored.map((d) => ({ downloadId: d.id, fileName: d.filename })),
    held,
    released: !held,
    hidden: false,
    at: now(),
    storeId: Number(storeId),
  });
  await logStepAsync({
    caseId: row.id,
    step: held ? 'a message was held for moderation' : 'a message was posted',
    actor: customer?.email ?? 'staff',
    storeId,
  });
  let told = false;
  if (!held) {
    try {
      const { sendEventAsync } = await import('../../product-trk/services/event-codes.js');
      await sendEventAsync({
        code: 'Returns.Core.CaseMessage',
        to: message.senderRole === 'customer' ? null : row.customerEmail,
        tokens: { 'Case.Number': row.number },
        storeId,
      });
      told = true;
    } catch { /* the engine decides */ }
  }
  return {
    ok: true,
    message,
    held,
    preModerationStated: stated,
    setting: 'ret.casemessagepremoderation',
    otherPartyNotified: told,
    attachments: stored.length,
    attachmentsCheckedBy: 'PRD-ADM-008',
  };
}

/** AC-RET-011-02-01: the thread, as each reader may see it. */
export async function caseMessagesAsync({ caseId, customer = null, storeId = 1 }) {
  const row = await caseRepo().getByIdAsync(Number(caseId));
  if (!row) return { ok: false, message: 'no such case' };
  const staff = customer ? await authorizeAsync(CASES_VIEW, customer) : false;
  const isCustomer = customer?.id && Number(row.customerId ?? -1) === Number(customer.id);
  const isSeller = customer?.vendorId && Number(row.vendorId ?? -1) === Number(customer.vendorId);
  if (!staff && !isCustomer && !isSeller) {
    return {
      ok: false, denied: true, message: 'only the parties of this case and our staff may read it', rule: 'BR-RET-063',
    };
  }
  const rows = (await messageRepo()
    .getAllAsync((m) => Number(m.disputeCaseId) === Number(caseId)))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return {
    ok: true,
    messages: rows
      .filter((m) => staff || m.held !== true)
      .map((m) => (m.hidden === true && !staff
        ? {
          sender: m.sender,
          at: m.at,
          hidden: true,
          messageKey: 'Ret.MessageHidden',
          body: resource('Ret.MessageHidden'),
        }
        : {
          sender: m.sender,
          senderRole: m.senderRole,
          at: m.at,
          body: m.body,
          attachments: m.attachments ?? [],
          hidden: m.hidden === true,
          held: m.held === true,
          moderationReason: staff ? m.moderationReason ?? null : undefined,
        })),
    readAsStaff: staff,
  };
}

/** AC-RET-011-03-01 and 03-02: hiding and releasing a message. */
export async function moderateMessageAsync({
  messageId, action, reason = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CASES_MODERATE, customer)) return denied(CASES_MODERATE);
  const message = await messageRepo().getByIdAsync(Number(messageId));
  if (!message) return { ok: false, message: 'no such message' };
  if (!['hide', 'release'].includes(action)) {
    return { ok: false, message: 'a message is hidden or released', nothingChanged: true };
  }
  if (action === 'hide' && !reason) {
    return { ok: false, message: 'hiding a message carries a reason', nothingChanged: true };
  }
  const saved = await messageRepo().updateAsync({
    ...message,
    hidden: action === 'hide',
    held: action === 'release' ? false : message.held,
    released: action === 'release' ? true : message.released,
    moderationReason: action === 'hide' ? reason : message.moderationReason ?? null,
    moderatedBy: customer?.email ?? null,
    moderatedOnUtc: now(),
  });
  await logStepAsync({
    caseId: message.disputeCaseId,
    step: action === 'hide' ? 'a message was hidden' : 'a message was released',
    actor: customer?.email ?? null,
    detail: { reason },
    storeId,
  });
  await auditAsync({
    event: 'AUD-RET-009',
    area: 'RET',
    feature: 'PRD-RET-011',
    entity: 'CaseMessage',
    entityId: message.id,
    actor: customer?.email ?? null,
    storeId,
    after: { action, reason },
  });
  return {
    ok: true,
    message: saved,
    hidden: saved.hidden === true,
    originalKept: true,
    shownToParties: saved.hidden === true ? resource('Ret.MessageHidden') : saved.body,
  };
}

/** AC-RET-011-03-03: staff join as mediator and decide, which follows the remedy flow. */
export async function joinAsMediatorAsync({
  caseId, outcome, reasons = null, remedy = 'none', amount = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(CASES_MODERATE, customer)) return denied(CASES_MODERATE);
  const row = await caseRepo().getByIdAsync(Number(caseId));
  if (!row) return { ok: false, message: 'no such case' };
  await caseRepo().updateAsync({ ...row, mediator: customer?.email ?? null });
  await logStepAsync({
    caseId: row.id, step: 'a mediator joined', actor: customer?.email ?? null, storeId,
  });
  const decided = await recordDecisionAsync({
    caseId, outcome, reasons, remedy, amount, customer, storeId,
  });
  return {
    ...decided, mediator: customer?.email ?? null, followsRemedyFlow: 'PRD-RET-007',
  };
}

/* ================================================ the reports (PRD-RET-009) ============ */

/** AC-RET-009-02-01: the returns and disputes report. */
export async function reportAsync({
  from = null, to = null, customer = null, storeId = 1,
}) {
  if (!await authorizeAsync(REPORTS_VIEW, customer)) return denied(REPORTS_VIEW);
  const inPeriod = (value) => {
    const at = String(value ?? '');
    return (from === null || at >= String(from)) && (to === null || at.slice(0, 10) <= String(to).slice(0, 10));
  };
  const returns = (await repository('ReturnRequest')
    .getAllAsync((r) => Number(r.storeId ?? storeId) === Number(storeId)))
    .filter((r) => inPeriod(r.createdOnUtc));
  const cases = (await casesAsync({ storeId })).filter((c) => inPeriod(c.openedOnUtc));
  const items = (await repository('OrderItem').getAllAsync(() => true));
  const orders = await repository('Order')
    .getAllAsync((o) => Number(o.storeId ?? storeId) === Number(storeId));
  const soldInPeriod = items
    .filter((i) => {
      const order = orders.find((o) => Number(o.id) === Number(i.orderId));
      return order && inPeriod(order.createdOnUtc);
    })
    .reduce((sum, i) => sum + Number(i.quantity ?? 0), 0);
  const returnedItems = returns.reduce((sum, r) => sum + Number(r.quantity ?? 0), 0);
  const byReason = {};
  for (const request of returns) {
    const key = request.reasonForReturn ?? 'not stated';
    byReason[key] = (byReason[key] ?? 0) + 1;
  }
  const caseByReason = {};
  for (const row of cases) {
    const key = row.issueTypeCode ?? row.type;
    caseByReason[key] = (caseByReason[key] ?? 0) + 1;
  }
  const resolutionTimes = cases
    .filter((c) => c.closedOnUtc)
    .map((c) => (new Date(c.closedOnUtc) - new Date(c.openedOnUtc)) / HOUR);
  const outcomes = {};
  for (const row of cases) {
    const key = row.outcome ?? row.status;
    outcomes[key] = (outcomes[key] ?? 0) + 1;
  }
  const rows = [
    ['measure', 'value'],
    ['items sold in the period', soldInPeriod],
    ['items returned in the period', returnedItems],
    ['return rate', soldInPeriod === 0 ? 0 : Math.round((returnedItems / soldInPeriod) * 10000) / 100],
    ...Object.entries(byReason).map(([reason, count]) => [`returns by reason: ${reason}`, count]),
    ...Object.entries(caseByReason).map(([reason, count]) => [`cases by reason: ${reason}`, count]),
    ['average resolution time in hours', resolutionTimes.length === 0 ? 0
      : Math.round((resolutionTimes.reduce((a, b) => a + b, 0) / resolutionTimes.length) * 10) / 10],
    ...Object.entries(outcomes).map(([outcome, count]) => [`outcome: ${outcome}`, count]),
  ];
  return {
    ok: true,
    period: { from, to },
    returnRate: soldInPeriod === 0 ? 0 : Math.round((returnedItems / soldInPeriod) * 10000) / 100,
    returnRateDefinition: 'items returned divided by items sold in the period (Proposed)',
    returnsByReason: byReason,
    casesByReason: caseByReason,
    resolutionTimeHours: resolutionTimes.length === 0 ? null
      : Math.round((resolutionTimes.reduce((a, b) => a + b, 0) / resolutionTimes.length) * 10) / 10,
    outcomes,
    excel: rows.map((r) => r.join(',')).join('\n'),
    exportable: true,
  };
}

/** AC-RET-009-02-02: the scheduled report for the configured period. */
export async function runReportTaskAsync({ storeId = 1 } = {}) {
  const days = await getSettingAsync('ret.reportperioddays', storeId);
  const stated = days !== undefined && days !== null;
  if (!stated) {
    return {
      ok: true,
      generated: false,
      periodStated: false,
      setting: 'ret.reportperioddays',
      note: 'no report period is configured, so nothing is generated',
    };
  }
  const to = new Date();
  const from = new Date(to.getTime() - Number(days) * 24 * HOUR);
  const report = await reportAsync({
    from: from.toISOString(),
    to: to.toISOString(),
    customer: { email: 'the report task', roles: ['Administrators'] },
    storeId,
  });
  const download = await repository('Download').insertAsync({
    downloadGuid: `ret-report-${Date.now()}`,
    filename: `returns-and-disputes-${to.toISOString().slice(0, 10)}.csv`,
    contentType: 'text/csv',
    bytes: Buffer.from(report.excel ?? '', 'utf8'),
  });
  const stored = await repository('ReturnReport').insertAsync({
    from: from.toISOString(),
    to: to.toISOString(),
    downloadId: download.id,
    returnRate: report.returnRate ?? null,
    createdOnUtc: now(),
    storeId: Number(storeId),
  });
  return {
    ok: true,
    generated: true,
    report: stored,
    downloadId: download.id,
    periodStated: true,
    setting: 'ret.reportperioddays',
  };
}

/** AC-RET-009-01-01: the RET record types PLT-020 retains, with the open-case hold check. */
export function registerRetentionRecordTypes() {
  return registerProvider('IC-PLT-08', {
    area: 'RET',
    feature: 'PRD-RET-009',
    name: 'the retention of returns, cases, case messages and evidence',
    fn: async () => [
      {
        code: 'ret.returndata',
        owningModule: 'Product.RET',
        entity: 'ReturnRequest',
        dateField: 'createdOnUtc',
        allowedActions: ['Archive', 'Delete'],
        personalData: true,
        holdCheckName: 'an open return',
        holdCheck: async (row) => {
          if (row?.legalHold === true) return { held: true, reason: 'a legal hold' };
          const open = !['Refunded', 'Cancelled', 'RequestRejected', 'InspectionRejected', 'Repaired']
            .includes(row?.status);
          return open ? { held: true, reason: 'an open return' } : { held: false };
        },
        note: 'the periods are not stated in source',
      },
      {
        code: 'ret.disputecases',
        owningModule: 'Product.RET',
        entity: 'DisputeCase',
        dateField: 'openedOnUtc',
        allowedActions: ['Archive', 'Delete'],
        personalData: true,
        holdCheckName: 'an open case',
        holdCheck: async (row) => {
          if (row?.legalHold === true) return { held: true, reason: 'a legal hold' };
          return CLOSED_STATES.includes(row?.status)
            ? { held: false }
            : { held: true, reason: 'an open case' };
        },
      },
      {
        code: 'ret.casemessages',
        owningModule: 'Product.RET',
        entity: 'CaseMessage',
        dateField: 'at',
        allowedActions: ['Archive', 'Delete'],
        personalData: true,
      },
      {
        code: 'ret.evidencedownloads',
        owningModule: 'Product.RET',
        entity: 'ReturnEvidence',
        dateField: 'createdOnUtc',
        allowedActions: ['Archive', 'Delete'],
        note: 'the evidence Download rows go with the record',
      },
    ],
  });
}
